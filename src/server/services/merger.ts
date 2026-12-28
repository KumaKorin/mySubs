/**
 * 多订阅源聚合合并引擎
 * - 支持合并相同/相似订阅、节点去重、重名防冲突、跳过耗尽源、总流量汇总
 * - 全程带响应体读取超时保护 (fetchTextWithTimeout)
 * - 重命名或去重后自动同步修正同源节点的 dialer-proxy 链式代理引用
 */
import yaml from 'js-yaml'
import { extractClashProxiesFromPayload } from '../../shared/manual-nodes.js'
import { aggregateTrafficHeaders, evaluateTrafficStatus } from '../../shared/traffic.js'
import { Env } from '../types/env.js'
import { MergeProviderConfig, Profile, Provider, SystemSettings } from '../types/models.js'
import { fetchTextWithTimeout } from '../utils/http.js'
import {
  getMergedCachedEntry,
  MergedCacheEntry,
  setMergedCachedEntry
} from './cache.js'
import { resolveTrafficPolicy, syncProviderTrafficAndAutoState } from './traffic-monitor.js'
import { resolveEffectiveProfileProxy, resolveEffectiveProviderSettings } from './yaml.js'

export interface MergedSourceDetail {
  id: string
  name: string
  providerType: string
  status: 'ok' | 'skipped_exhausted' | 'error'
  nodeCount: number
  trafficInfo: string | null
  message?: string
}

export interface MergedBuildResult {
  yaml: string
  userInfo: string | null
  nodeCount: number
  activeSourceCount: number
  skippedSourceCount: number
  sourceDetails: MergedSourceDetail[]
  fromCache: boolean
}

const DEFAULT_MERGE_CONFIG: MergeProviderConfig = {
  dedupeStrategy: 'server_port_type',
  renameStrategy: 'prefix_on_conflict',
  skipExhaustedSources: true,
  aggregateTraffic: true
}

function getEffectiveMergeConfig(provider: Provider): MergeProviderConfig {
  return {
    ...DEFAULT_MERGE_CONFIG,
    ...(provider.mergeConfig || {})
  }
}

function readCaseInsensitiveHeader(headers: unknown, targetKey: string): string {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return ''
  const lower = targetKey.toLowerCase()
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v.map(String).join(',').trim().toLowerCase() : String(v ?? '').trim().toLowerCase()
    }
  }
  return ''
}

function normalizeListKey(val: unknown): string {
  if (Array.isArray(val)) {
    return val.map(v => String(v ?? '').trim().toLowerCase()).filter(Boolean).join(',')
  }
  return val !== undefined && val !== null ? String(val).trim().toLowerCase() : ''
}

/**
 * 为节点生成去重指纹 (包含传输层 Host/Path/ServiceName 与 SNI/Reality 公钥，避免误合并同入口 CDN/中转节点)
 */
function getProxyDedupeKey(
  proxy: Record<string, any>,
  strategy: MergeProviderConfig['dedupeStrategy']
): string | null {
  if (strategy === 'none') return null
  if (strategy === 'name') {
    return String(proxy.name || '').trim().toLowerCase()
  }
  const type = String(proxy.type || '').toLowerCase()
  const server = String(proxy.server || '').trim().toLowerCase()
  const port = String(proxy.port || '')
  const net = String(proxy.network || 'tcp').toLowerCase()
  const sni = String(proxy.servername || proxy.sni || '').trim().toLowerCase()
  const wsPath = proxy['ws-opts']?.path ? String(proxy['ws-opts'].path) : ''
  const wsHost = readCaseInsensitiveHeader(proxy['ws-opts']?.headers, 'host')
  const grpcSvc = proxy['grpc-opts']?.['grpc-service-name']
    ? String(proxy['grpc-opts']['grpc-service-name'])
    : ''
  const h2Host = normalizeListKey(proxy['h2-opts']?.host)
  const h2Path = proxy['h2-opts']?.path ? String(proxy['h2-opts'].path) : ''
  const httpHost = readCaseInsensitiveHeader(proxy['http-opts']?.headers, 'host')
  const httpPath = normalizeListKey(proxy['http-opts']?.path)
  const realityPbk = proxy['reality-opts']?.['public-key']
    ? String(proxy['reality-opts']['public-key']).trim()
    : ''
  return `${type}|${server}|${port}|${net}|${sni}|${wsPath}|${wsHost}|${grpcSvc}|${h2Host}|${h2Path}|${httpHost}|${httpPath}|${realityPbk}`
}

/**
 * 拉取并合并聚合订阅源的全部子源节点与流量
 */
export async function buildMergedProviderPayload(
  mergedProvider: Provider,
  allProviders: Provider[],
  options: {
    profile?: Profile
    settings: SystemSettings
    env: Env
    userAgent?: string
    forceRefresh?: boolean
    ctx?: { waitUntil(promise: Promise<unknown>): void }
  }
): Promise<MergedBuildResult> {
  const { profile, settings, env, userAgent = 'Clash/1.18.0', forceRefresh = false, ctx } = options
  const cacheKey = `${mergedProvider.id}:${profile?.id || 'global'}`

  if (!forceRefresh) {
    const cached = await getMergedCachedEntry(cacheKey, env)
    if (cached) {
      return {
        yaml: cached.yaml,
        userInfo: cached.userInfo,
        nodeCount: cached.nodeCount,
        activeSourceCount: cached.activeSourceCount,
        skippedSourceCount: cached.skippedSourceCount,
        sourceDetails: [],
        fromCache: true
      }
    }
  }

  const config = getEffectiveMergeConfig(mergedProvider)
  const providerMap = new Map(allProviders.map(p => [p.id, p]))
  const effectiveProfileProxy = resolveEffectiveProfileProxy(profile, settings)

  const sourceProviders: Provider[] = []
  const seenSourceIds = new Set<string>()
  for (const sid of mergedProvider.mergeSourceIds || []) {
    if (!sid || sid === mergedProvider.id || seenSourceIds.has(sid)) continue
    seenSourceIds.add(sid)
    const sub = providerMap.get(sid)
    if (sub && !sub.isDeleted && sub.providerType !== 'merged') {
      sourceProviders.push(sub)
    }
  }

  if (sourceProviders.length === 0) {
    return {
      yaml: 'proxies: []\n',
      userInfo: null,
      nodeCount: 0,
      activeSourceCount: 0,
      skippedSourceCount: 0,
      sourceDetails: [],
      fromCache: false
    }
  }

  // 并发拉取所有子源 (使用 fetchTextWithTimeout 确保响应体读取全程受超时约束)
  const fetchResults = await Promise.all(
    sourceProviders.map(async (sub): Promise<{
      source: Provider
      proxies: Record<string, any>[]
      trafficInfo: string | null
      status: 'ok' | 'skipped_exhausted' | 'error'
      message?: string
    }> => {
      if (sub.providerType === 'custom') {
        const proxies = extractClashProxiesFromPayload(sub.customNodesYaml || '')
        return {
          source: sub,
          proxies,
          trafficInfo: null,
          status: 'ok'
        }
      }

      if (!sub.url) {
        return {
          source: sub,
          proxies: [],
          trafficInfo: sub.lastTrafficInfo || null,
          status: 'error',
          message: '子源缺少订阅链接'
        }
      }

      if (config.skipExhaustedSources !== false && sub.autoDisabled && !forceRefresh) {
        return {
          source: sub,
          proxies: [],
          trafficInfo: sub.lastTrafficInfo || null,
          status: 'skipped_exhausted',
          message: sub.autoDisabledReason === 'expired' ? '订阅已到期，已自动跳过' : '流量已用尽，已自动跳过'
        }
      }

      const effectiveSub = resolveEffectiveProviderSettings(sub, profile)
      let fetchUrl = sub.url
      if (
        effectiveSub.useCustomProxy &&
        effectiveProfileProxy.proxyUrlTemplate &&
        effectiveProfileProxy.proxyUrlTemplate.includes('{url}')
      ) {
        fetchUrl = effectiveProfileProxy.proxyUrlTemplate.replace('{url}', encodeURIComponent(sub.url))
      }

      try {
        const res = await fetchTextWithTimeout(
          fetchUrl,
          {
            method: 'GET',
            headers: {
              'User-Agent': userAgent || 'Clash/1.18.0',
              Accept: '*/*'
            },
            redirect: 'follow'
          },
          15000
        )

        const userInfoHeader = res.headers.get('subscription-userinfo') || null

        // 异步同步该子源的独立运行态 Key 与 D1 行 (互不干扰其他子源)
        const syncTask = syncProviderTrafficAndAutoState(sub, {
          statusCode: res.status,
          userInfoHeader,
          settings,
          env
        })
        if (ctx) {
          ctx.waitUntil(syncTask)
        } else {
          await syncTask
        }

        if (!res.ok) {
          return {
            source: sub,
            proxies: [],
            trafficInfo: userInfoHeader || sub.lastTrafficInfo || null,
            status: 'error',
            message: `上游返回 HTTP ${res.status}`
          }
        }

        if (config.skipExhaustedSources !== false && userInfoHeader) {
          const policy = resolveTrafficPolicy(sub, settings)
          const evalRes = evaluateTrafficStatus(userInfoHeader, policy)
          if (evalRes.shouldDisable) {
            return {
              source: sub,
              proxies: [],
              trafficInfo: userInfoHeader,
              status: 'skipped_exhausted',
              message: evalRes.reason === 'expired' ? '实时检测到已到期，已跳过' : '实时检测到流量用尽，已跳过'
            }
          }
        }

        const proxies = extractClashProxiesFromPayload(res.text)
        return {
          source: sub,
          proxies,
          trafficInfo: userInfoHeader || sub.lastTrafficInfo || null,
          status: 'ok'
        }
      } catch (err) {
        return {
          source: sub,
          proxies: [],
          trafficInfo: sub.lastTrafficInfo || null,
          status: 'error',
          message: err instanceof Error ? err.message : '拉取失败'
        }
      }
    })
  )

  // 汇总节点：执行去重 + 重名冲突消解 + 同步修正同源节点间 dialer-proxy 引用
  const mergedProxies: Record<string, any>[] = []
  const dedupeKeyToFinalName = new Map<string, string>()
  const usedNames = new Set<string>()
  const trafficHeaders: Array<string | null> = []
  const sourceDetails: MergedSourceDetail[] = []
  let activeSourceCount = 0
  let skippedSourceCount = 0

  for (const item of fetchResults) {
    if (item.status === 'skipped_exhausted') {
      skippedSourceCount += 1
      sourceDetails.push({
        id: item.source.id,
        name: item.source.name,
        providerType: item.source.providerType || 'external',
        status: 'skipped_exhausted',
        nodeCount: 0,
        trafficInfo: item.trafficInfo,
        message: item.message
      })
      continue
    }

    if (item.status === 'error') {
      sourceDetails.push({
        id: item.source.id,
        name: item.source.name,
        providerType: item.source.providerType || 'external',
        status: 'error',
        nodeCount: 0,
        trafficInfo: item.trafficInfo,
        message: item.message
      })
      continue
    }

    // 仅汇总当前实际生效子源的流量，避免已过期或拉取失败的旧缓存流量污染剩余额度
    if (item.trafficInfo && config.aggregateTraffic !== false) {
      trafficHeaders.push(item.trafficInfo)
    }

    activeSourceCount += 1
    const sourceProxies: Record<string, any>[] = []
    const sourceRenameMap = new Map<string, string>()
    // 针对 server_port_type 按单源内序号区分共用中转入口的不同节点，避免误删同源节点
    const sourceKeyCounts = new Map<string, number>()

    for (const rawProxy of item.proxies) {
      const originalName = String(rawProxy.name || '未命名节点').trim() || '未命名节点'
      const baseDedupeKey = getProxyDedupeKey(rawProxy, config.dedupeStrategy)
      let dedupeKey = baseDedupeKey
      if (baseDedupeKey && config.dedupeStrategy === 'server_port_type') {
        const occ = sourceKeyCounts.get(baseDedupeKey) || 0
        sourceKeyCounts.set(baseDedupeKey, occ + 1)
        dedupeKey = `${baseDedupeKey}#${occ}`
      }

      if (dedupeKey && dedupeKeyToFinalName.has(dedupeKey)) {
        // 若被去重掉的节点在同源中曾作为前置代理，将其映射到最终保留节点名
        if (!sourceRenameMap.has(originalName)) {
          sourceRenameMap.set(originalName, dedupeKeyToFinalName.get(dedupeKey)!)
        }
        continue
      }

      const proxyCopy = { ...rawProxy }
      let finalName = originalName

      if (config.renameStrategy === 'always_prefix') {
        finalName = `[${item.source.name}] ${originalName}`
      } else if (usedNames.has(finalName)) {
        if (config.renameStrategy === 'prefix_on_conflict') {
          finalName = `[${item.source.name}] ${originalName}`
        } else {
          let seq = 2
          while (usedNames.has(`${originalName} #${seq}`)) {
            seq += 1
          }
          finalName = `${originalName} #${seq}`
        }
      }

      if (usedNames.has(finalName)) {
        let seq = 2
        while (usedNames.has(`${finalName} (${seq})`)) {
          seq += 1
        }
        finalName = `${finalName} (${seq})`
      }

      usedNames.add(finalName)
      if (dedupeKey) {
        dedupeKeyToFinalName.set(dedupeKey, finalName)
      }
      if (!sourceRenameMap.has(originalName)) {
        sourceRenameMap.set(originalName, finalName)
      }

      proxyCopy.name = finalName
      sourceProxies.push(proxyCopy)
    }

    // 同步修正本源内所有链式代理 dialer-proxy 对重命名/去重节点的引用
    for (const proxy of sourceProxies) {
      const dialer = proxy['dialer-proxy']
      if (typeof dialer === 'string' && dialer.trim()) {
        const mapped = sourceRenameMap.get(dialer.trim())
        if (mapped && mapped !== dialer.trim()) {
          proxy['dialer-proxy'] = mapped
        }
      }
    }

    mergedProxies.push(...sourceProxies)

    sourceDetails.push({
      id: item.source.id,
      name: item.source.name,
      providerType: item.source.providerType || 'external',
      status: 'ok',
      nodeCount: sourceProxies.length,
      trafficInfo: item.trafficInfo
    })
  }

  const finalYaml =
    mergedProxies.length > 0
      ? yaml.dump({ proxies: mergedProxies }, { indent: 2, lineWidth: -1, noRefs: true })
      : 'proxies: []\n'

  const aggregatedTraffic =
    config.aggregateTraffic !== false ? aggregateTrafficHeaders(trafficHeaders) : null

  if (activeSourceCount > 0 && mergedProxies.length > 0) {
    const cacheEntry: MergedCacheEntry = {
      yaml: finalYaml,
      userInfo: aggregatedTraffic,
      activeSourceCount,
      skippedSourceCount,
      nodeCount: mergedProxies.length,
      updatedAt: Date.now()
    }
    const writeTask = setMergedCachedEntry(cacheKey, cacheEntry, env, 300)
    if (ctx) {
      ctx.waitUntil(writeTask)
    } else {
      await writeTask
    }
  }

  return {
    yaml: finalYaml,
    userInfo: aggregatedTraffic,
    nodeCount: mergedProxies.length,
    activeSourceCount,
    skippedSourceCount,
    sourceDetails,
    fromCache: false
  }
}
