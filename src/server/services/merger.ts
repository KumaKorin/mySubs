/**
 * 多订阅源聚合合并引擎 (支持合并相同/相似订阅、节点去重、重名防冲突、跳过耗尽源、总流量汇总)
 */
import yaml from 'js-yaml'
import { extractClashProxiesFromPayload } from '../../shared/manual-nodes.js'
import { aggregateTrafficHeaders, evaluateTrafficStatus } from '../../shared/traffic.js'
import { Env } from '../types/env.js'
import { MergeProviderConfig, Profile, Provider, SystemSettings } from '../types/models.js'
import { fetchWithTimeout } from '../utils/http.js'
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

/**
 * 为节点生成去重指纹
 */
function getProxyDedupeKey(proxy: Record<string, any>, strategy: MergeProviderConfig['dedupeStrategy']): string | null {
  if (strategy === 'none') return null
  if (strategy === 'name') {
    return String(proxy.name || '').trim().toLowerCase()
  }
  // server_port_type: 同协议 + 同服务器 + 同端口 + 关键传输参数视为同一节点
  const type = String(proxy.type || '').toLowerCase()
  const server = String(proxy.server || '').trim().toLowerCase()
  const port = String(proxy.port || '')
  const net = String(proxy.network || 'tcp').toLowerCase()
  const wsPath = proxy['ws-opts']?.path ? String(proxy['ws-opts'].path) : ''
  const grpcSvc = proxy['grpc-opts']?.['grpc-service-name'] ? String(proxy['grpc-opts']['grpc-service-name']) : ''
  return `${type}|${server}|${port}|${net}|${wsPath}|${grpcSvc}`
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

  // 按配置顺序获取合法子源 (禁止递归引用 merged 源)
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

  // 并发拉取所有子源
  const fetchResults = await Promise.all(
    sourceProviders.map(async (sub): Promise<{
      source: Provider
      proxies: Record<string, any>[]
      trafficInfo: string | null
      status: 'ok' | 'skipped_exhausted' | 'error'
      message?: string
    }> => {
      // 手动节点源直接本地解析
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

      // 若开启跳过耗尽源且已处于自动停用状态 (且非强制刷新)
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
        const res = await fetchWithTimeout(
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
        const bodyText = await res.text()

        // 异步回写子源最新流量与自动启停状态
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

        // 实时检查最新流量报头是否用尽或过期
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

        const proxies = extractClashProxiesFromPayload(bodyText)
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

  // 汇总节点：执行去重 + 重名冲突消解 (确保输出绝无重复节点名)
  const mergedProxies: Record<string, any>[] = []
  const seenDedupeKeys = new Set<string>()
  const usedNames = new Set<string>()
  const trafficHeaders: Array<string | null> = []
  const sourceDetails: MergedSourceDetail[] = []
  let activeSourceCount = 0
  let skippedSourceCount = 0

  for (const item of fetchResults) {
    if (item.trafficInfo && config.aggregateTraffic !== false) {
      trafficHeaders.push(item.trafficInfo)
    }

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

    activeSourceCount += 1
    let keptFromThisSource = 0

    for (const rawProxy of item.proxies) {
      const dedupeKey = getProxyDedupeKey(rawProxy, config.dedupeStrategy)
      if (dedupeKey && seenDedupeKeys.has(dedupeKey)) {
        continue
      }
      if (dedupeKey) {
        seenDedupeKeys.add(dedupeKey)
      }

      const proxyCopy = { ...rawProxy }
      const originalName = String(proxyCopy.name || '未命名节点').trim() || '未命名节点'
      let finalName = originalName

      if (config.renameStrategy === 'always_prefix') {
        finalName = `[${item.source.name}] ${originalName}`
      } else if (usedNames.has(finalName)) {
        if (config.renameStrategy === 'prefix_on_conflict') {
          finalName = `[${item.source.name}] ${originalName}`
        } else {
          finalName = `${originalName} #2`
        }
      }

      // 兜底确保名称绝对唯一 (防同一源内部本身就有重复名或加前缀后依然撞名)
      if (usedNames.has(finalName)) {
        let seq = 2
        while (usedNames.has(`${finalName} (${seq})`)) {
          seq += 1
        }
        finalName = `${finalName} (${seq})`
      }

      usedNames.add(finalName)
      proxyCopy.name = finalName
      mergedProxies.push(proxyCopy)
      keptFromThisSource += 1
    }

    sourceDetails.push({
      id: item.source.id,
      name: item.source.name,
      providerType: item.source.providerType || 'external',
      status: 'ok',
      nodeCount: keptFromThisSource,
      trafficInfo: item.trafficInfo
    })
  }

  const finalYaml =
    mergedProxies.length > 0
      ? yaml.dump({ proxies: mergedProxies }, { indent: 2, lineWidth: -1, noRefs: true })
      : 'proxies: []\n'

  const aggregatedTraffic =
    config.aggregateTraffic !== false ? aggregateTrafficHeaders(trafficHeaders) : null

  // 仅当有成功拉取到有效节点时写入短时缓存 (5 分钟)，避免把临时上游故障缓存起来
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
