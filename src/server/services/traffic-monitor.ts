/**
 * 订阅源流量巡检与自动启停引擎 (支持定时 Cron 巡检、手动一键巡检与实时代理拉取同步)
 * - 每个源仅原子写入自身 D1 行与独立运行态 KV Key，绝不回写整池旧配置快照
 * - 定时日志清理与流量巡检开关完全解耦
 */
import { evaluateTrafficStatus } from '../../shared/traffic.js'
import { dbClearLogs, dbUpdateProviderTrafficAndStatus, logRequest } from '../db/queries.js'
import { Env } from '../types/env.js'
import { Provider, SystemSettings, TrafficCheckItemResult } from '../types/models.js'
import { fetchHeadersWithTimeout } from '../utils/http.js'
import {
  getProvidersPool,
  getSystemSettings,
  invalidateSubCache,
  patchProviderRuntimeInCache
} from './cache.js'

/**
 * 计算单个外部 Provider 的有效阈值与过期策略
 */
export function resolveTrafficPolicy(
  provider: Provider,
  settings: SystemSettings
): { thresholdMb: number; disableOnExpired: boolean } {
  const thresholdMb =
    provider.trafficThresholdMb && provider.trafficThresholdMb > 0
      ? provider.trafficThresholdMb
      : Math.max(0, Number(settings.defaultTrafficThresholdMb) || 0)
  const disableOnExpired = settings.disableOnExpired !== false
  return { thresholdMb, disableOnExpired }
}

/**
 * 根据已知最新流量报头同步单个 Provider 的运行态与自动启停状态
 */
export async function syncProviderTrafficAndAutoState(
  provider: Provider,
  params: {
    statusCode: number | null
    userInfoHeader: string | null
    settings: SystemSettings
    env: Env
    skipSubInvalidation?: boolean
  }
): Promise<{
  autoDisabled: boolean
  autoDisabledReason: 'traffic_exhausted' | 'expired' | null
  autoDisabledAt: string | null
  changed: boolean
  action: 'disabled' | 'restored' | 'unchanged'
}> {
  const { statusCode, userInfoHeader, settings, env, skipSubInvalidation = false } = params
  const effectiveHeader = userInfoHeader ?? provider.lastTrafficInfo ?? null
  let autoDisabled = Boolean(provider.autoDisabled)
  let autoDisabledReason: 'traffic_exhausted' | 'expired' | null = provider.autoDisabledReason || null
  let autoDisabledAt: string | null = provider.autoDisabledAt || null
  let action: 'disabled' | 'restored' | 'unchanged' = 'unchanged'

  if (provider.providerType === 'external' && provider.autoDisableOnExhaust) {
    const policy = resolveTrafficPolicy(provider, settings)
    const evalResult = evaluateTrafficStatus(effectiveHeader, policy)

    if (evalResult.hasTrafficData) {
      if (evalResult.shouldDisable) {
        if (!autoDisabled || autoDisabledReason !== evalResult.reason) {
          action = autoDisabled ? 'unchanged' : 'disabled'
          autoDisabled = true
          autoDisabledReason = evalResult.reason
          autoDisabledAt = autoDisabledAt || new Date().toISOString()
        }
      } else if (autoDisabled) {
        autoDisabled = false
        autoDisabledReason = null
        autoDisabledAt = null
        action = 'restored'
      }
    }
  } else if (autoDisabled) {
    autoDisabled = false
    autoDisabledReason = null
    autoDisabledAt = null
    action = 'restored'
  }

  const changed = action === 'disabled' || action === 'restored'
  const nowIso = new Date().toISOString()

  if (env.DB) {
    await dbUpdateProviderTrafficAndStatus(env.DB, provider.id, {
      statusCode: statusCode ?? undefined,
      trafficInfo: userInfoHeader,
      autoDisabled,
      autoDisabledReason,
      autoDisabledAt
    })
  }

  await patchProviderRuntimeInCache(
    provider.id,
    {
      lastStatus: statusCode ?? provider.lastStatus ?? null,
      lastTrafficInfo: userInfoHeader ?? provider.lastTrafficInfo ?? null,
      lastFetchedAt: nowIso,
      autoDisabled,
      autoDisabledReason,
      autoDisabledAt
    },
    env,
    { invalidateSub: changed && !skipSubInvalidation }
  )

  return {
    autoDisabled,
    autoDisabledReason,
    autoDisabledAt,
    changed,
    action
  }
}

/**
 * 向上游探测单个外部订阅源的流量报头 (全程受超时保护，读头后立即 cancel body)
 */
export async function probeProviderTraffic(
  provider: Provider,
  settings: SystemSettings,
  env: Env,
  options: { skipSubInvalidation?: boolean } = {}
): Promise<TrafficCheckItemResult> {
  if (!provider.url) {
    return {
      id: provider.id,
      name: provider.name,
      status: null,
      lastTrafficInfo: provider.lastTrafficInfo || null,
      autoDisabled: Boolean(provider.autoDisabled),
      autoDisabledReason: provider.autoDisabledReason || null,
      changed: false,
      action: 'error',
      error: '订阅链接为空'
    }
  }

  let fetchUrl = provider.url
  if (provider.useCustomProxy && settings.proxyUrlTemplate && settings.proxyUrlTemplate.includes('{url}')) {
    fetchUrl = settings.proxyUrlTemplate.replace('{url}', encodeURIComponent(provider.url))
  }

  const startTime = Date.now()
  try {
    const res = await fetchHeadersWithTimeout(
      fetchUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': 'Clash/1.18.0',
          Accept: '*/*'
        },
        redirect: 'follow'
      },
      12000
    )

    const userInfoHeader = res.headers.get('subscription-userinfo') || null
    const statusCode = res.status

    const syncResult = await syncProviderTrafficAndAutoState(provider, {
      statusCode,
      userInfoHeader,
      settings,
      env,
      skipSubInvalidation: options.skipSubInvalidation
    })

    return {
      id: provider.id,
      name: provider.name,
      status: statusCode,
      lastTrafficInfo: userInfoHeader ?? provider.lastTrafficInfo ?? null,
      autoDisabled: syncResult.autoDisabled,
      autoDisabledReason: syncResult.autoDisabledReason,
      changed: syncResult.changed,
      action: syncResult.action
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '网络请求失败'
    if (env.DB) {
      await logRequest(env.DB, {
        request_type: 'cron-traffic',
        target_id: provider.id,
        target_name: provider.name,
        status_code: 502,
        duration_ms: Date.now() - startTime,
        error_message: errMsg
      })
    }
    return {
      id: provider.id,
      name: provider.name,
      status: null,
      lastTrafficInfo: provider.lastTrafficInfo || null,
      autoDisabled: Boolean(provider.autoDisabled),
      autoDisabledReason: provider.autoDisabledReason || null,
      changed: false,
      action: 'error',
      error: errMsg
    }
  }
}

/**
 * 批量巡检外部订阅源流量并执行自动停用 / 自动恢复
 * - 关闭 autoTrafficCheckEnabled 时仅跳过流量探测，Cron 的审计日志保留清理仍独立执行
 * - 巡检过程仅更新各源独立运行态 Key 与 D1 行，绝不回写整池旧配置快照
 */
export async function runTrafficSweep(
  env: Env,
  options: {
    onlyAutoEnabled?: boolean
    providerIds?: string[]
    triggerSource?: 'cron' | 'manual'
  } = {}
): Promise<{
  checkedCount: number
  disabledCount: number
  restoredCount: number
  errorCount: number
  results: TrafficCheckItemResult[]
}> {
  const { onlyAutoEnabled = false, providerIds, triggerSource = 'manual' } = options
  const settings = await getSystemSettings(env)

  const shouldProbeTraffic =
    triggerSource !== 'cron' || settings.autoTrafficCheckEnabled !== false

  const results: TrafficCheckItemResult[] = []
  let anyStateChanged = false
  let disabledCount = 0
  let restoredCount = 0
  let errorCount = 0

  if (shouldProbeTraffic) {
    const pool = await getProvidersPool(env)

    // 收集被聚合源引用的子源 ID
    const referencedByMerged = new Set<string>()
    for (const p of pool) {
      if (p.providerType === 'merged' && !p.isDeleted && p.mergeConfig?.skipExhaustedSources !== false) {
        for (const sid of p.mergeSourceIds || []) referencedByMerged.add(sid)
      }
    }

    const targetIdSet = providerIds ? new Set(providerIds) : null
    const targets = pool.filter(p => {
      if (p.isDeleted || p.providerType === 'custom' || p.providerType === 'merged' || !p.url) return false
      if (targetIdSet && !targetIdSet.has(p.id)) return false
      if (onlyAutoEnabled) {
        return Boolean(p.autoDisableOnExhaust) || referencedByMerged.has(p.id)
      }
      return true
    })

    const batchSize = 4
    for (let i = 0; i < targets.length; i += batchSize) {
      const chunk = targets.slice(i, i + batchSize)
      const chunkResults = await Promise.all(
        chunk.map(p => probeProviderTraffic(p, settings, env, { skipSubInvalidation: true }))
      )
      results.push(...chunkResults)
    }

    for (const r of results) {
      if (r.action === 'disabled') {
        disabledCount += 1
        anyStateChanged = true
      } else if (r.action === 'restored') {
        restoredCount += 1
        anyStateChanged = true
      } else if (r.action === 'error') {
        errorCount += 1
      }
    }

    // 批量巡检结束后仅在确实发生启停状态变更时，一次性失效 /sub 缓存版本号
    if (anyStateChanged) {
      await invalidateSubCache(env)
    }
  }

  if (env.DB) {
    for (const r of results) {
      if (r.changed) {
        await logRequest(env.DB, {
          request_type: 'cron-traffic',
          target_id: r.id,
          target_name: r.name,
          status_code: r.status || 200,
          user_info: r.lastTrafficInfo,
          error_message:
            r.action === 'disabled'
              ? `自动停用 (${r.autoDisabledReason === 'expired' ? '订阅已到期' : '流量已用尽'})`
              : '检测到流量恢复，已自动重新启用'
        })
      }
    }

    // 独立执行 Cron 审计日志保留天数清理，不受流量巡检开关影响
    if (triggerSource === 'cron') {
      const retentionDays = settings.logRetentionDays === undefined ? 30 : Number(settings.logRetentionDays)
      if (Number.isFinite(retentionDays) && retentionDays > 0) {
        await dbClearLogs(env.DB, { beforeDays: retentionDays })
      }
    }
  }

  return {
    checkedCount: results.length,
    disabledCount,
    restoredCount,
    errorCount,
    results
  }
}
