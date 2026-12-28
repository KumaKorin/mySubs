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

/**
 * 安全格式化 YAML 键名 (含特殊字符或空格时自动加引号)
 */
function formatYamlKey(name: string): string {
  const trimmed = name.trim()
  if (/^[a-zA-Z0-9_\-\u4e00-\u9fa5]+$/.test(trimmed)) {
    return trimmed
  }
  return JSON.stringify(trimmed)
}

/**
 * 将 Provider 实体数组转换为标准 Clash proxy-providers 节点文本
 */
export function buildProxyProvidersYaml(
  providers: Provider[],
  options: YamlBuildOptions = {}
): string {
  const { active } = filterActiveProviders(providers)
  if (active.length === 0) {
    return ''
  }

  const { customBaseUrl = '', proxyBaseUrl = '', mergedBaseUrl = '', profile } = options
  const lines = ['proxy-providers:']
  let addedCount = 0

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

    lines.push(`  ${formatYamlKey(p.name)}:`)
    lines.push(`    type: ${type}`)
    lines.push(`    interval: ${interval}`)
    lines.push(`    health-check:`)
    lines.push(`      enable: ${healthCheckEnable}`)
    lines.push(`      interval: ${healthCheckInterval}`)
    lines.push(`    proxy: ${proxy}`)
    lines.push(`    url: ${JSON.stringify(targetUrl)}`)
    addedCount += 1
  }

  return addedCount > 0 ? lines.join('\n') : ''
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
  const providersYaml = buildProxyProvidersYaml(providers, options)
  let cleanBaseYaml = (baseYaml || '').trim()

  const effectiveProxy = resolveEffectiveProfileProxy(options.profile, options.settings)
  const ghMode = effectiveProxy.githubProxyMode
  const proxyTemplate = effectiveProxy.proxyUrlTemplate
  cleanBaseYaml = applyGithubProxy(cleanBaseYaml, ghMode, options.ghWorkerUrl, proxyTemplate)

  // 如果 baseYaml 已经存在 proxy-providers 段落，先移除旧段落再注入最新有效源
  const regex = /^proxy-providers:\s*[\r\n]+(?:(?:\s+.*|[\r\n]+)*)(?=\r?\n[^\s#]|\s*$)/m
  if (regex.test(cleanBaseYaml)) {
    cleanBaseYaml = cleanBaseYaml.replace(regex, '').trim()
  }

  if (!providersYaml) {
    return `${cleanBaseYaml}\n`
  }

  return `${providersYaml}\n\n${cleanBaseYaml}\n`
}
