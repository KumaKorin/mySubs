/**
 * 系统配置与 YAML 维护 API 控制器 (/api/config)
 */
import { Hono } from 'hono'
import { AppContext } from '../../types/env.js'
import {
  getGlobalBaseYaml,
  saveGlobalBaseYaml,
  getProvidersPool,
  getProfiles,
  getProvidersByIds,
  getSystemSettings,
  saveSystemSettings,
  warmUpAllToKv,
  getKv
} from '../../services/cache.js'
import { assembleFinalYaml, filterActiveProviders } from '../../services/yaml.js'
import {
  getEffectivePassportWhitelist,
  isIdentityAllowedByWhitelist,
  isPassportConfigured,
  parseWhitelistEntries
} from '../../services/passport.js'
import { parseSessionRecord } from '../../middlewares/auth.js'
import { fetchWithTimeout, getPublicOrigin } from '../../utils/http.js'
import { AuthInfo, SystemSettings } from '../../types/models.js'

export const configApi = new Hono<AppContext>()

/**
 * 获取全量后台数据 (SPA 初始化)
 * 优化: 移除每次加载页面全量刷 KV 并清空 /sub 缓存的逻辑，改为纯只读加载
 */
configApi.get('/data', async (c) => {
  const [globalBaseYaml, providersPool, profiles, settings] = await Promise.all([
    getGlobalBaseYaml(c.env),
    getProvidersPool(c.env),
    getProfiles(c.env),
    getSystemSettings(c.env)
  ])

  const publicOrigin = getPublicOrigin(c)
  const prefix = c.get('entrancePrefix') || ''
  const authUser = c.get('authUser')
  const authInfo: AuthInfo = {
    authMethod: authUser?.authMethod || 'admin_token',
    subjectId: authUser?.subjectId,
    subjectType: authUser?.subjectType,
    passportConfigured: isPassportConfigured(c.env),
    passportCallbackUrl:
      c.env.PASSPORT_CALLBACK_URL?.trim() || `${publicOrigin}${prefix}/api/auth/passport/callback`,
    passportEnvWhitelist: parseWhitelistEntries(c.env.PASSPORT_WHITELIST)
  }

  return c.json({
    success: true,
    data: {
      globalBaseYaml,
      providersPool,
      profiles,
      settings,
      authInfo,
      publicOrigin,
      prefix,
      hasD1: !!c.env.DB
    }
  })
})

/**
 * 手动强制将 D1 数据全量刷入 KV 边缘缓存
 */
configApi.post('/sync-kv', async (c) => {
  const result = await warmUpAllToKv(c.env)
  return c.json({
    success: true,
    message: '已将 D1 数据库全量数据同步预热至 KV 边缘缓存',
    data: result
  })
})

/**
 * 获取与保存系统全局设置 (请求代理、GitHub 加速、流量自动巡检、日志保留)
 */
configApi.get('/settings', async (c) => {
  const settings = await getSystemSettings(c.env)
  return c.json({ success: true, data: settings })
})

configApi.post('/settings', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Partial<SystemSettings>
  const existing = await getSystemSettings(c.env)

  // 仅合并显式允许的设置字段，避免任意键注入
  const nextSettings: SystemSettings = { ...existing }
  if (typeof body.proxyUrlTemplate === 'string') {
    nextSettings.proxyUrlTemplate = body.proxyUrlTemplate.trim()
  }
  if (
    body.githubProxyMode === 'none' ||
    body.githubProxyMode === 'worker' ||
    body.githubProxyMode === 'proxy'
  ) {
    nextSettings.githubProxyMode = body.githubProxyMode
  }
  if (typeof body.autoTrafficCheckEnabled === 'boolean') {
    nextSettings.autoTrafficCheckEnabled = body.autoTrafficCheckEnabled
  }
  if (body.defaultTrafficThresholdMb !== undefined) {
    const n = Number(body.defaultTrafficThresholdMb)
    nextSettings.defaultTrafficThresholdMb = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
  }
  if (typeof body.disableOnExpired === 'boolean') {
    nextSettings.disableOnExpired = body.disableOnExpired
  }
  if (body.logRetentionDays !== undefined) {
    const n = Number(body.logRetentionDays)
    nextSettings.logRetentionDays = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 30
  }
  if (typeof body.passportLoginEnabled === 'boolean') {
    nextSettings.passportLoginEnabled = body.passportLoginEnabled
  }
  if (body.passportWhitelist !== undefined) {
    nextSettings.passportWhitelist = parseWhitelistEntries(body.passportWhitelist)
  }

  // 防自锁保护：未配置 ADMIN_TOKEN 时，禁止关闭 Passport 登录或将当前 Passport 会话自身移出白名单
  if (!c.env.ADMIN_TOKEN?.trim()) {
    if (nextSettings.passportLoginEnabled === false) {
      return c.json(
        {
          success: false,
          error: '未配置 ADMIN_TOKEN 时禁止关闭 Passport 登录，避免后台锁死'
        },
        400
      )
    }

    const authUser = c.get('authUser')
    const sessionId = c.get('sessionId')
    const kv = getKv(c.env)
    if (authUser?.authMethod === 'passport' && sessionId && kv) {
      const rawSession = await kv.get(`session:${sessionId}`)
      const session = rawSession ? parseSessionRecord(rawSession) : null
      if (session?.subjectId) {
        const effectiveWhitelist = getEffectivePassportWhitelist(c.env, nextSettings)
        const check = isIdentityAllowedByWhitelist(
          {
            subjectType: session.subjectType,
            subjectId: session.subjectId
          },
          effectiveWhitelist.allEntries
        )
        if (!check.allowed) {
          return c.json(
            {
              success: false,
              error: '未配置 ADMIN_TOKEN 时禁止将当前登录账号移出管理员白名单，避免后台锁死'
            },
            400
          )
        }
      }
    }
  }

  await saveSystemSettings(nextSettings, c.env)
  return c.json({ success: true, data: nextSettings })
})

/**
 * 测试请求代理连通性
 */
configApi.post('/test-proxy', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { proxyUrlTemplate?: string }
  const template = body.proxyUrlTemplate?.trim()
  if (!template || !template.includes('{url}')) {
    return c.json({ success: false, error: '代理模板必须包含 {url} 占位符' }, 400)
  }

  const testTarget = 'https://httpbin.org/ip'
  const testUrl = template.replace('{url}', encodeURIComponent(testTarget))
  const startTime = Date.now()

  try {
    const res = await fetchWithTimeout(
      testUrl,
      {
        headers: { 'User-Agent': 'Clash/1.18.0' }
      },
      10000
    )
    try {
      await res.body?.cancel()
    } catch {}
    const durationMs = Date.now() - startTime
    if (res.ok) {
      return c.json({ success: true, data: { status: res.status, durationMs } })
    } else {
      return c.json({ success: false, error: `代理服务返回状态码: ${res.status}` }, 400)
    }
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : '网络连接异常'
    return c.json({ success: false, error: `代理连接失败: ${errMsg}` }, 502)
  }
})

/**
 * 保存全局通用 Base YAML
 */
configApi.post('/global-base-yaml', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { yaml?: string }
  const yaml = body.yaml
  if (typeof yaml !== 'string') {
    return c.json({ success: false, error: 'Invalid YAML content' }, 400)
  }

  await saveGlobalBaseYaml(yaml, c.env)
  return c.json({ success: true })
})

/**
 * 预览当前 Profile 拼接后的最终 Clash YAML
 */
configApi.get('/preview', async (c) => {
  const profileId = c.req.query('profileId')
  const [profiles, settings] = await Promise.all([
    getProfiles(c.env),
    getSystemSettings(c.env)
  ])
  const targetProfile = profiles.find(p => p.id === profileId) || profiles[0]

  if (!targetProfile) {
    return c.json({ success: false, error: 'No profile found' }, 404)
  }

  let baseYaml = ''
  if (targetProfile.useGlobalYaml !== false) {
    baseYaml = await getGlobalBaseYaml(c.env)
  } else {
    baseYaml = targetProfile.customBaseYaml || (await getGlobalBaseYaml(c.env))
  }

  const boundProviders = await getProvidersByIds(targetProfile.enabledProviderIds || [], c.env)
  const { active, autoDisabled } = filterActiveProviders(boundProviders)
  const publicOrigin = getPublicOrigin(c)
  const prefix = c.get('entrancePrefix') || ''
  const tokenParam = encodeURIComponent(targetProfile.token || '')

  const finalYaml = assembleFinalYaml(baseYaml, boundProviders, {
    customBaseUrl: `${publicOrigin}${prefix}/provider/custom/{id}?token=${tokenParam}`,
    proxyBaseUrl: `${publicOrigin}${prefix}/provider/proxy/{id}?token=${tokenParam}`,
    mergedBaseUrl: `${publicOrigin}${prefix}/provider/merged/{id}?token=${tokenParam}`,
    ghWorkerUrl: `${publicOrigin}${prefix}/gh-proxy?token=${tokenParam}`,
    settings,
    profile: targetProfile
  })

  return c.json({
    success: true,
    data: {
      yaml: finalYaml,
      profileName: targetProfile.name,
      providerCount: active.length,
      autoDisabledNames: autoDisabled.map(p => p.name)
    },
    yaml: finalYaml,
    profileName: targetProfile.name,
    providerCount: active.length
  })
})
