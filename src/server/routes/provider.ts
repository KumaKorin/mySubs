/**
 * Provider 下发控制器:
 * - /provider/custom/:id  伪装手动节点源 (修复带注释 YAML 破坏格式问题)
 * - /provider/proxy/:id   外部订阅代理与 302 防扫描跳转 (带超时、响应头净化、流量自动启停同步)
 * - /provider/merged/:id  多订阅聚合合并源 (去重、重名防冲突、自动跳过耗尽源、总流量合并)
 */
import { Hono } from 'hono'
import { normalizeProxiesYaml } from '../../shared/manual-nodes.js'
import { AppContext } from '../types/env.js'
import {
  getProfileByToken,
  getProviderById,
  getProvidersPool,
  getSystemSettings,
  patchProviderRuntimeInCache
} from '../services/cache.js'
import { buildMergedProviderPayload } from '../services/merger.js'
import { syncProviderTrafficAndAutoState } from '../services/traffic-monitor.js'
import { resolveEffectiveProfileProxy, resolveEffectiveProviderSettings } from '../services/yaml.js'
import { dbUpdateProviderTrafficAndStatus, logRequest } from '../db/queries.js'
import { extractClientInfo, fetchWithTimeout, filterProxyResponseHeaders } from '../utils/http.js'

export const customProviderRoute = new Hono<AppContext>()

/**
 * 1. 伪装手动节点源下发 (/provider/custom/:id)
 */
customProviderRoute.get('/custom/:id', async (c) => {
  const reqStartTime = Date.now()
  const { clientIp, clientCountry, userAgent } = extractClientInfo(c)
  const providerId = c.req.param('id')
  const queryToken = c.req.query('token')

  if (!providerId || !queryToken) {
    return c.text('Missing provider id or token parameter', 400)
  }

  const targetProfile = await getProfileByToken(queryToken, c.env)
  if (!targetProfile || targetProfile.isDeleted) {
    return c.text('Invalid subscription token or profile deleted', 403)
  }

  if (!targetProfile.enabledProviderIds?.includes(providerId)) {
    return c.text('Provider not enabled in this profile', 403)
  }

  const targetProvider = await getProviderById(providerId, c.env)
  if (!targetProvider || targetProvider.isDeleted) {
    return c.text('Provider not found', 404)
  }

  const nodesYaml = normalizeProxiesYaml(targetProvider.customNodesYaml || '')

  const durationMs = Date.now() - reqStartTime
  c.executionCtx?.waitUntil(
    logRequest(c.env.DB, {
      request_type: 'provider',
      profile_id: targetProfile.id,
      profile_name: targetProfile.name,
      target_id: targetProvider.id,
      target_name: targetProvider.name,
      client_ip: clientIp,
      client_country: clientCountry,
      user_agent: userAgent,
      status_code: 200,
      duration_ms: durationMs,
      user_info: 'upload=1073741824; download=5368709120; total=107374182400; expire=1893456000'
    })
  )

  const fileName = `${targetProvider.name || 'custom_provider'}.yaml`
  return new Response(nodesYaml, {
    status: 200,
    headers: {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Content-Disposition': `inline; filename="${encodeURIComponent(fileName)}"`,
      'Profile-Update-Interval': '24',
      'subscription-userinfo': 'upload=1073741824; download=5368709120; total=107374182400; expire=1893456000'
    }
  })
})

/**
 * 2. 隐藏真实机场订阅 URL 下发路由 (/provider/proxy/:id)
 */
customProviderRoute.get('/proxy/:id', async (c) => {
  const reqStartTime = Date.now()
  const { clientIp, clientCountry, userAgent } = extractClientInfo(c)
  const providerId = c.req.param('id')
  const queryToken = c.req.query('token')

  if (!providerId || !queryToken) {
    return c.text('Missing provider id or token parameter', 400)
  }

  const targetProfile = await getProfileByToken(queryToken, c.env)
  if (!targetProfile || targetProfile.isDeleted) {
    return c.text('Invalid subscription token or profile deleted', 403)
  }

  if (!targetProfile.enabledProviderIds?.includes(providerId)) {
    return c.text('Provider not enabled in this profile', 403)
  }

  const targetProvider = await getProviderById(providerId, c.env)
  if (!targetProvider || targetProvider.isDeleted || !targetProvider.url) {
    return c.text('Provider not found or invalid URL', 404)
  }

  const settings = await getSystemSettings(c.env)
  const effectiveProvider = resolveEffectiveProviderSettings(targetProvider, targetProfile)
  const effectiveProfileProxy = resolveEffectiveProfileProxy(targetProfile, settings)

  // 1. 302 跳转模式
  if (effectiveProvider.urlMode === 'redirect') {
    const ua = (userAgent || '').toLowerCase()
    const isProxyClient = /clash|mihomo|stash|meta|shadowrocket|sing-box|surge|quantumult|v2ray|ss|flclash|verge/.test(ua)

    if (!isProxyClient) {
      c.executionCtx?.waitUntil(
        logRequest(c.env.DB, {
          request_type: 'provider',
          profile_id: targetProfile.id,
          profile_name: targetProfile.name,
          target_id: targetProvider.id,
          target_name: targetProvider.name,
          client_ip: clientIp,
          client_country: clientCountry,
          user_agent: userAgent,
          status_code: 200,
          duration_ms: Date.now() - reqStartTime,
          error_message: 'Redirect mode: Non-client UA blocked with Hello World'
        })
      )
      return new Response('Hello World', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      })
    }

    c.executionCtx?.waitUntil(
      logRequest(c.env.DB, {
        request_type: 'provider',
        profile_id: targetProfile.id,
        profile_name: targetProfile.name,
        target_id: targetProvider.id,
        target_name: targetProvider.name,
        client_ip: clientIp,
        client_country: clientCountry,
        user_agent: userAgent,
        status_code: 302,
        duration_ms: Date.now() - reqStartTime
      })
    )
    return Response.redirect(targetProvider.url, 302)
  }

  // 2. 代理中转模式
  let fetchUrl = targetProvider.url
  let isViaCustomProxy = false

  if (effectiveProvider.useCustomProxy) {
    if (effectiveProfileProxy.proxyUrlTemplate && effectiveProfileProxy.proxyUrlTemplate.includes('{url}')) {
      fetchUrl = effectiveProfileProxy.proxyUrlTemplate.replace('{url}', encodeURIComponent(targetProvider.url))
      isViaCustomProxy = true
    }
  }

  try {
    const forwardHeaders = new Headers()
    for (const [key, val] of c.req.raw.headers.entries()) {
      const lk = key.toLowerCase()
      if (
        lk !== 'host' &&
        lk !== 'cookie' &&
        !lk.startsWith('cf-') &&
        lk !== 'x-real-ip' &&
        lk !== 'accept-encoding'
      ) {
        forwardHeaders.set(key, val)
      }
    }
    if (!forwardHeaders.get('User-Agent')) {
      forwardHeaders.set('User-Agent', userAgent || 'Clash/1.18.0')
    }

    const upstreamRes = await fetchWithTimeout(
      fetchUrl,
      {
        headers: forwardHeaders,
        redirect: 'follow'
      },
      15000
    )

    const userInfoHeader = upstreamRes.headers.get('subscription-userinfo') || null
    const responseHeaders = filterProxyResponseHeaders(upstreamRes.headers)
    responseHeaders.set('Access-Control-Allow-Origin', '*')
    if (!responseHeaders.get('Content-Type')) {
      responseHeaders.set('Content-Type', 'text/yaml; charset=utf-8')
    }

    const durationMs = Date.now() - reqStartTime

    // 同步日志、D1 流量状态以及 KV 聚合缓存 (如触发流量耗尽/恢复，自动切换启停状态)
    c.executionCtx?.waitUntil(
      Promise.all([
        logRequest(c.env.DB, {
          request_type: isViaCustomProxy ? 'provider-proxy' : 'provider',
          profile_id: targetProfile.id,
          profile_name: targetProfile.name,
          target_id: targetProvider.id,
          target_name: targetProvider.name,
          client_ip: clientIp,
          client_country: clientCountry,
          user_agent: userAgent,
          status_code: upstreamRes.status,
          duration_ms: durationMs,
          user_info: userInfoHeader
        }),
        syncProviderTrafficAndAutoState(targetProvider, {
          statusCode: upstreamRes.status,
          userInfoHeader,
          settings,
          env: c.env
        })
      ])
    )

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: responseHeaders
    })
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : 'Failed to fetch upstream provider'
    const durationMs = Date.now() - reqStartTime
    const nowIso = new Date().toISOString()
    c.executionCtx?.waitUntil(
      Promise.all([
        logRequest(c.env.DB, {
          request_type: isViaCustomProxy ? 'provider-proxy' : 'provider',
          profile_id: targetProfile.id,
          profile_name: targetProfile.name,
          target_id: targetProvider.id,
          target_name: targetProvider.name,
          client_ip: clientIp,
          client_country: clientCountry,
          user_agent: userAgent,
          status_code: 502,
          duration_ms: durationMs,
          error_message: errMsg
        }),
        c.env.DB
          ? dbUpdateProviderTrafficAndStatus(c.env.DB, targetProvider.id, { statusCode: 502 })
          : Promise.resolve(),
        patchProviderRuntimeInCache(
          targetProvider.id,
          { lastStatus: 502, lastFetchedAt: nowIso },
          c.env
        )
      ])
    )
    return c.text(`Failed to proxy provider: ${errMsg}`, 502)
  }
})

/**
 * 3. 多订阅聚合合并下发路由 (/provider/merged/:id)
 */
customProviderRoute.get('/merged/:id', async (c) => {
  const reqStartTime = Date.now()
  const { clientIp, clientCountry, userAgent } = extractClientInfo(c)
  const providerId = c.req.param('id')
  const queryToken = c.req.query('token')
  const forceRefresh = c.req.query('refresh') === '1'

  if (!providerId || !queryToken) {
    return c.text('Missing provider id or token parameter', 400)
  }

  const targetProfile = await getProfileByToken(queryToken, c.env)
  if (!targetProfile || targetProfile.isDeleted) {
    return c.text('Invalid subscription token or profile deleted', 403)
  }

  if (!targetProfile.enabledProviderIds?.includes(providerId)) {
    return c.text('Provider not enabled in this profile', 403)
  }

  const [allProviders, settings] = await Promise.all([
    getProvidersPool(c.env),
    getSystemSettings(c.env)
  ])
  const mergedProvider = allProviders.find(p => p.id === providerId && !p.isDeleted)
  if (!mergedProvider || mergedProvider.providerType !== 'merged') {
    return c.text('Merged provider not found', 404)
  }

  try {
    const mergedResult = await buildMergedProviderPayload(mergedProvider, allProviders, {
      profile: targetProfile,
      settings,
      env: c.env,
      userAgent,
      forceRefresh,
      ctx: c.executionCtx
    })

    const durationMs = Date.now() - reqStartTime
    const nowIso = new Date().toISOString()

    c.executionCtx?.waitUntil(
      Promise.all([
        logRequest(c.env.DB, {
          request_type: 'provider-merged',
          profile_id: targetProfile.id,
          profile_name: targetProfile.name,
          target_id: mergedProvider.id,
          target_name: mergedProvider.name,
          client_ip: clientIp,
          client_country: clientCountry,
          user_agent: userAgent,
          status_code: 200,
          duration_ms: durationMs,
          user_info: mergedResult.userInfo || `nodes=${mergedResult.nodeCount}; sources=${mergedResult.activeSourceCount}`
        }),
        c.env.DB
          ? dbUpdateProviderTrafficAndStatus(c.env.DB, mergedProvider.id, {
              statusCode: 200,
              trafficInfo: mergedResult.userInfo
            })
          : Promise.resolve(),
        patchProviderRuntimeInCache(
          mergedProvider.id,
          {
            lastStatus: 200,
            lastTrafficInfo: mergedResult.userInfo ?? mergedProvider.lastTrafficInfo,
            lastFetchedAt: nowIso
          },
          c.env
        )
      ])
    )

    const headers = new Headers({
      'Content-Type': 'text/yaml; charset=utf-8',
      'Content-Disposition': `inline; filename="${encodeURIComponent(`${mergedProvider.name || 'merged'}.yaml`)}"`,
      'Profile-Update-Interval': '24',
      'Access-Control-Allow-Origin': '*',
      'X-Merged-Nodes': String(mergedResult.nodeCount),
      'X-Merged-Sources': String(mergedResult.activeSourceCount),
      'X-Cache': mergedResult.fromCache ? 'HIT' : 'MISS'
    })

    if (mergedResult.userInfo) {
      headers.set('subscription-userinfo', mergedResult.userInfo)
    }

    return new Response(mergedResult.yaml, {
      status: 200,
      headers
    })
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : 'Failed to build merged provider'
    const durationMs = Date.now() - reqStartTime
    const nowIso = new Date().toISOString()
    c.executionCtx?.waitUntil(
      Promise.all([
        logRequest(c.env.DB, {
          request_type: 'provider-merged',
          profile_id: targetProfile.id,
          profile_name: targetProfile.name,
          target_id: mergedProvider.id,
          target_name: mergedProvider.name,
          client_ip: clientIp,
          client_country: clientCountry,
          user_agent: userAgent,
          status_code: 502,
          duration_ms: durationMs,
          error_message: errMsg
        }),
        c.env.DB
          ? dbUpdateProviderTrafficAndStatus(c.env.DB, mergedProvider.id, { statusCode: 502 })
          : Promise.resolve(),
        patchProviderRuntimeInCache(
          mergedProvider.id,
          { lastStatus: 502, lastFetchedAt: nowIso },
          c.env
        )
      ])
    )
    return c.text(`Failed to build merged provider: ${errMsg}`, 502)
  }
})
