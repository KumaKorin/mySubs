import yaml from 'js-yaml'
import { Profile, Provider, SystemSettings } from '../types/models.js'

export interface YamlBuildOptions {
  customBaseUrl?: string
  proxyBaseUrl?: string
  mergedBaseUrl?: string
  ghWorkerUrl?: string
  settings?: SystemSettings
  profile?: Profile
}

/**
 * 解析当前 Profile 最终生效的代理配置 (优先使用 Profile 手动配置，否则继承全局系统设置)
 */
export function resolveEffectiveProfileProxy(
  profile?: Profile,
  globalSettings?: SystemSettings
): {
  proxyUrlTemplate: string
  githubProxyMode: 'none' | 'worker' | 'proxy'
} {
  const profileProxy = profile?.settings?.proxySettings
  if (profileProxy && profileProxy.mode === 'custom') {
    return {
      proxyUrlTemplate: profileProxy.proxyUrlTemplate || '',
      githubProxyMode: profileProxy.githubProxyMode || 'none'
    }
  }

  return {
    proxyUrlTemplate: globalSettings?.proxyUrlTemplate || '',
    githubProxyMode: globalSettings?.githubProxyMode || 'none'
  }
}

/**
 * 解析特定 Provider 在特定 Profile 下最终生效的订阅分发模式与请求代理配置
 */
export function resolveEffectiveProviderSettings(
  provider: Provider,
  profile?: Profile
): {
  urlMode: 'direct' | 'proxy' | 'redirect'
  useCustomProxy: boolean
} {
  const override = profile?.settings?.providerOverrides?.[provider.id]

  let urlMode: 'direct' | 'proxy' | 'redirect' = provider.urlMode || 'direct'
  if (override?.urlMode && override.urlMode !== 'default') {
    urlMode = override.urlMode
  }

  let useCustomProxy = Boolean(provider.useCustomProxy)
  if (override?.useCustomProxy === 'true') {
    useCustomProxy = true
  } else if (override?.useCustomProxy === 'false') {
    useCustomProxy = false
  }

  return { urlMode, useCustomProxy }
}

/**
 * 过滤掉已删除或因流量用尽/到期自动停用的 Provider
 */
export function filterActiveProviders(providers: Provider[]): {
  active: Provider[]
  autoDisabled: Provider[]
} {
  const active: Provider[] = []
  const autoDisabled: Provider[] = []

  for (const p of providers || []) {
    if (!p || !p.name || p.isDeleted) continue
    if (p.providerType === 'external' && p.autoDisableOnExhaust && p.autoDisabled) {
      autoDisabled.push(p)
      continue
    }
    active.push(p)
  }

  return { active, autoDisabled }
}

const YAML_RESERVED_SCALARS = new Set([
  'true',
  'false',
  'null',
  'yes',
  'no',
  'on',
  'off',
  'y',
  'n',
  '~'
])

/**
 * 安全格式化 YAML 键名/标量字符串 (含特殊字符、空格、YAML 保留字或纯数字时自动加引号)
 */
function formatYamlScalar(value: string): string {
  const trimmed = String(value ?? '').trim()
  if (
    trimmed &&
    /^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/.test(trimmed) &&
    !YAML_RESERVED_SCALARS.has(trimmed.toLowerCase()) &&
    !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)
  ) {
    return trimmed
  }
  return JSON.stringify(trimmed)
}

/**
 * 计算实际会被写入 proxy-providers 的有效条目与 YAML 文本
 */
function buildProxyProvidersResult(
  providers: Provider[],
  options: YamlBuildOptions = {}
): { yamlText: string; activeNames: Set<string> } {
  const { active } = filterActiveProviders(providers)
  const activeNames = new Set<string>()
  if (active.length === 0) {
    return { yamlText: '', activeNames }
  }

  const { customBaseUrl = '', proxyBaseUrl = '', mergedBaseUrl = '', profile } = options
  const lines = ['proxy-providers:']

  for (const p of active) {
    const interval = p.interval || 36000
    const healthCheckInterval = p.healthCheckInterval || 36000
    const healthCheckEnable = p.healthCheckEnable !== false
    const proxy = p.proxy || 'DIRECT'
    const type = p.type || 'http'

    const { urlMode } = resolveEffectiveProviderSettings(p, profile)

    let targetUrl = p.url
    if (p.providerType === 'custom') {
      if (customBaseUrl) {
        targetUrl = customBaseUrl.includes('{id}')
          ? customBaseUrl.replace('{id}', encodeURIComponent(p.id))
          : `${customBaseUrl}${encodeURIComponent(p.id)}`
      } else {
        targetUrl = ''
      }
    } else if (p.providerType === 'merged') {
      if (mergedBaseUrl) {
        targetUrl = mergedBaseUrl.includes('{id}')
          ? mergedBaseUrl.replace('{id}', encodeURIComponent(p.id))
          : `${mergedBaseUrl}${encodeURIComponent(p.id)}`
      } else {
        targetUrl = ''
      }
    } else if (urlMode === 'proxy' || urlMode === 'redirect') {
      if (proxyBaseUrl) {
        targetUrl = proxyBaseUrl.includes('{id}')
          ? proxyBaseUrl.replace('{id}', encodeURIComponent(p.id))
          : `${proxyBaseUrl}${encodeURIComponent(p.id)}`
      }
    }

    if (!targetUrl) continue

    const cleanName = p.name.trim()
    activeNames.add(cleanName)
    lines.push(`  ${formatYamlScalar(cleanName)}:`)
    lines.push(`    type: ${formatYamlScalar(type)}`)
    lines.push(`    interval: ${interval}`)
    lines.push(`    health-check:`)
    lines.push(`      enable: ${healthCheckEnable}`)
    lines.push(`      interval: ${healthCheckInterval}`)
    lines.push(`    proxy: ${formatYamlScalar(proxy)}`)
    lines.push(`    url: ${JSON.stringify(targetUrl)}`)
  }

  return {
    yamlText: activeNames.size > 0 ? lines.join('\n') : '',
    activeNames
  }
}

/**
 * 将 Provider 实体数组转换为标准 Clash proxy-providers 节点文本
 */
export function buildProxyProvidersYaml(
  providers: Provider[],
  options: YamlBuildOptions = {}
): string {
  return buildProxyProvidersResult(providers, options).yamlText
}

/**
 * 清理 Base YAML 中策略组对已停用/不存在 provider 的 use 引用，并对因此无可用成员的策略组自动兜底 DIRECT，
 * 避免 Clash / Mihomo 因引用缺失 provider 或空策略组而拒绝加载配置。
 */
export function sanitizeProxyGroupProviderUses(
  baseYaml: string,
  activeProviderNames: Set<string>
): string {
  if (!baseYaml || !/\buse\s*:/m.test(baseYaml)) {
    return baseYaml
  }

  try {
    const doc = yaml.load(baseYaml) as Record<string, any> | null
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc['proxy-groups'])) {
      return baseYaml
    }

    let modified = false
    const sanitizedGroups = doc['proxy-groups'].map((group: any) => {
      if (!group || typeof group !== 'object' || !Array.isArray(group.use)) {
        return group
      }

      const filteredUse = group.use.filter((name: unknown) => {
        const clean = typeof name === 'string' ? name.trim() : ''
        return clean && activeProviderNames.has(clean)
      })

      if (filteredUse.length === group.use.length) {
        return group
      }

      modified = true
      const nextGroup = { ...group }
      if (filteredUse.length > 0) {
        nextGroup.use = filteredUse
      } else {
        delete nextGroup.use
      }

      // 检查移除 use 后该策略组是否仍具备至少一个可用成员来源；若完全为空则兜底加入 DIRECT
      const hasIncludeAll = Boolean(
        nextGroup['include-all'] ||
          nextGroup['include-all-proxies'] ||
          nextGroup['include-all-providers']
      )
      const hasRemainingUse = Array.isArray(nextGroup.use) && nextGroup.use.length > 0
      const hasProxies = Array.isArray(nextGroup.proxies) && nextGroup.proxies.length > 0

      if (!hasIncludeAll && !hasRemainingUse && !hasProxies) {
        nextGroup.proxies = ['DIRECT']
      }

      return nextGroup
    })

    if (!modified) {
      return baseYaml
    }

    doc['proxy-groups'] = sanitizedGroups
    delete doc['proxy-providers']
    return yaml.dump(doc, { indent: 2, lineWidth: -1, noRefs: true }).trim()
  } catch {
    return baseYaml
  }
}

/**
 * 转换 Base YAML 中的 GitHub 规则集 URL 实现加速
 */
export function applyGithubProxy(
  yamlContent: string,
  mode: 'none' | 'worker' | 'proxy' = 'none',
  ghWorkerUrl = '',
  proxyUrlTemplate = ''
): string {
  if (!yamlContent || mode === 'none') return yamlContent

  const ghRegex = /https?:\/\/(?:raw\.githubusercontent\.com|github\.com)\/[^\s"'\)]+/g

  if (mode === 'worker' && ghWorkerUrl) {
    return yamlContent.replace(ghRegex, match => {
      const sep = ghWorkerUrl.includes('?') ? '&' : '?'
      return `${ghWorkerUrl}${sep}url=${encodeURIComponent(match)}`
    })
  }

  if (mode === 'proxy' && proxyUrlTemplate && proxyUrlTemplate.includes('{url}')) {
    return yamlContent.replace(ghRegex, match => {
      return proxyUrlTemplate.replace('{url}', encodeURIComponent(match))
    })
  }

  return yamlContent
}

/**
 * 组装 Base YAML 与 Proxy-Providers 生成最终下发的完整配置
 */
export function assembleFinalYaml(
  baseYaml: string,
  providers: Provider[],
  options: YamlBuildOptions = {}
): string {
  const { yamlText: providersYaml, activeNames } = buildProxyProvidersResult(providers, options)
  let cleanBaseYaml = (baseYaml || '').trim()

  const effectiveProxy = resolveEffectiveProfileProxy(options.profile, options.settings)
  const ghMode = effectiveProxy.githubProxyMode
  const proxyTemplate = effectiveProxy.proxyUrlTemplate
  cleanBaseYaml = applyGithubProxy(cleanBaseYaml, ghMode, options.ghWorkerUrl, proxyTemplate)

  // 移除 baseYaml 中已有的 proxy-providers 段落 (兼容多行块与单行 proxy-providers: {} / null)
  const regex = /^proxy-providers:[ \t]*(?:[^\r\n]*)?(?:[\r\n]+(?:[ \t]+.*|[\r\n]+)*)?(?=\r?\n[^\s#]|\s*$)/m
  if (regex.test(cleanBaseYaml)) {
    cleanBaseYaml = cleanBaseYaml.replace(regex, '').trim()
  }

  // 同步清理策略组中对已停用或不存在 provider 的 use 引用，确保配置可被 Clash/Mihomo 正常加载
  cleanBaseYaml = sanitizeProxyGroupProviderUses(cleanBaseYaml, activeNames)

  if (!providersYaml) {
    return `${cleanBaseYaml}\n`
  }

  return `${providersYaml}\n\n${cleanBaseYaml}\n`
}
