/**
 * Provider 节点资源池管理 API 控制器 (/api/providers)
 */
import { Hono } from 'hono'
import { AppContext } from '../../types/env.js'
import {
  getProvidersPool,
  getProviderById,
  getSystemSettings,
  saveProvidersPool,
  patchProviderRuntimeInCache
} from '../../services/cache.js'
import { dbUpdateProviderTrafficAndStatus } from '../../db/queries.js'
import { buildMergedProviderPayload } from '../../services/merger.js'
import { probeProviderTraffic, runTrafficSweep } from '../../services/traffic-monitor.js'
import { Provider } from '../../types/models.js'

export const providersApi = new Hono<AppContext>()

providersApi.get('/', async (c) => {
  const providers = await getProvidersPool(c.env)
  return c.json({ success: true, data: providers })
})

providersApi.post('/', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { providers?: Provider[] }
  const providers = body.providers

  if (!Array.isArray(providers)) {
    return c.json({ success: false, error: 'Invalid providers array' }, 400)
  }

  await saveProvidersPool(providers, c.env)
  const updated = await getProvidersPool(c.env)
  return c.json({ success: true, data: updated })
})

/**
 * 批量巡检流量并执行自动停用 / 恢复 (支持全部或指定 ID)
 */
providersApi.post('/check-traffic', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    onlyAutoEnabled?: boolean
    providerIds?: string[]
  }

  const summary = await runTrafficSweep(c.env, {
    onlyAutoEnabled: Boolean(body.onlyAutoEnabled),
    providerIds: Array.isArray(body.providerIds) ? body.providerIds : undefined,
    triggerSource: 'manual'
  })

  const updatedPool = await getProvidersPool(c.env)
  return c.json({
    success: true,
    data: {
      ...summary,
      providers: updatedPool
    }
  })
})

/**
 * 单个 Provider 实时拉取最新状态与订阅流量 (同时评估并同步自动停用/恢复状态)
 */
providersApi.post('/:id/refresh-traffic', async (c) => {
  const providerId = c.req.param('id')
  if (!providerId) {
    return c.json({ success: false, error: 'Missing provider id' }, 400)
  }

  const [allProviders, settings] = await Promise.all([
    getProvidersPool(c.env),
    getSystemSettings(c.env)
  ])
  const provider = allProviders.find(p => p.id === providerId && !p.isDeleted)
  if (!provider) {
    return c.json({ success: false, error: 'Provider not found' }, 404)
  }

  if (provider.providerType === 'custom') {
    return c.json({
      success: true,
      data: {
        id: providerId,
        status: 200,
        lastTrafficInfo: null,
        lastFetchedAt: new Date().toISOString(),
        autoDisabled: false,
        autoDisabledReason: null,
        action: 'unchanged'
      }
    })
  }

  if (provider.providerType === 'merged') {
    const mergedResult = await buildMergedProviderPayload(provider, allProviders, {
      settings,
      env: c.env,
      forceRefresh: true,
      ctx: c.executionCtx
    })

    const nowIso = new Date().toISOString()
    if (c.env.DB) {
      await dbUpdateProviderTrafficAndStatus(c.env.DB, provider.id, {
        statusCode: 200,
        trafficInfo: mergedResult.userInfo
      })
    }
    await patchProviderRuntimeInCache(
      provider.id,
      {
        lastStatus: 200,
        lastTrafficInfo: mergedResult.userInfo,
        lastFetchedAt: nowIso
      },
      c.env
    )

    return c.json({
      success: true,
      data: {
        id: providerId,
        status: 200,
        lastTrafficInfo: mergedResult.userInfo,
        lastFetchedAt: nowIso,
        autoDisabled: false,
        autoDisabledReason: null,
        action: 'unchanged',
        nodeCount: mergedResult.nodeCount,
        activeSourceCount: mergedResult.activeSourceCount,
        skippedSourceCount: mergedResult.skippedSourceCount,
        sourceDetails: mergedResult.sourceDetails
      }
    })
  }

  if (!provider.url) {
    return c.json({ success: false, error: 'Provider has no URL' }, 400)
  }

  const probeResult = await probeProviderTraffic(provider, settings, c.env)
  if (probeResult.action === 'error') {
    return c.json(
      {
        success: false,
        error: `拉取失败: ${probeResult.error || '网络连接超时或无法访问'}`
      },
      502
    )
  }

  return c.json({
    success: true,
    data: {
      id: providerId,
      status: probeResult.status,
      lastTrafficInfo: probeResult.lastTrafficInfo,
      lastFetchedAt: new Date().toISOString(),
      autoDisabled: probeResult.autoDisabled,
      autoDisabledReason: probeResult.autoDisabledReason,
      action: probeResult.action,
      changed: probeResult.changed
    }
  })
})

/**
 * 手动解除单个 Provider 的自动停用状态
 */
providersApi.post('/:id/restore', async (c) => {
  const providerId = c.req.param('id')
  const provider = await getProviderById(providerId, c.env)
  if (!provider || provider.isDeleted) {
    return c.json({ success: false, error: 'Provider not found' }, 404)
  }

  if (c.env.DB) {
    await dbUpdateProviderTrafficAndStatus(c.env.DB, providerId, {
      autoDisabled: false,
      autoDisabledReason: null,
      autoDisabledAt: null
    })
  }

  await patchProviderRuntimeInCache(
    providerId,
    {
      autoDisabled: false,
      autoDisabledReason: null,
      autoDisabledAt: null
    },
    c.env,
    { invalidateSub: true }
  )

  return c.json({ success: true })
})

/**
 * 在线预览聚合合并订阅源的实际合并节点与各子源详情
 */
providersApi.get('/:id/merged-preview', async (c) => {
  const providerId = c.req.param('id')
  const forceRefresh = c.req.query('refresh') !== '0'
  const [allProviders, settings] = await Promise.all([
    getProvidersPool(c.env),
    getSystemSettings(c.env)
  ])

  const target = allProviders.find(p => p.id === providerId && !p.isDeleted)
  if (!target || target.providerType !== 'merged') {
    return c.json({ success: false, error: '未找到聚合订阅源 (请先保存资源池后再预览)' }, 404)
  }

  const result = await buildMergedProviderPayload(target, allProviders, {
    settings,
    env: c.env,
    forceRefresh,
    ctx: c.executionCtx
  })

  return c.json({
    success: true,
    data: result
  })
})
