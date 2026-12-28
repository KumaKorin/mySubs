/**
 * KV 边缘极速缓存与 D1 同步服务 (v2.1 配置与运行态分离版)
 * - 配置层与运行态层彻底分离：
 *   - 配置层使用单 Key 加密存储 (KEY_PROVIDERS_POOL_V2)，仅在管理员保存配置时写入
 *   - 运行态层按 providerId 独立单 Key 存储 (PREFIX_PROVIDER_RUNTIME + id，24h TTL)，
 *     彻底根除并发更新相互覆盖以及耗时巡检用旧快照覆盖新配置或复活已删除源的问题
 * - 配置保存时保留服务端最新运行态，不让浏览器旧表单覆写 Cron 触发的自动停用/恢复状态
 */
import { encryptAesGcm, decryptAesGcm, generateRandomHexToken } from './crypto.js'
import { DEFAULT_TEMPLATE } from '../constants/default-template.js'
import {
  dbGetGlobalBaseYaml,
  dbSaveGlobalBaseYaml,
  dbGetProvidersPool,
  dbGetProviderById,
  dbGetProvidersByIds,
  dbSaveProvidersPool,
  dbGetProfiles,
  dbGetProfileByToken,
  dbSaveProfiles,
  dbGetSystemSettings,
  dbSaveSystemSettings
} from '../db/queries.js'
import { Env } from '../types/env.js'
import { Profile, Provider, SystemSettings } from '../types/models.js'

// KV 缓存 Key 定义
export const KEY_GLOBAL_BASE_YAML = 'data:yaml:global_base'
export const KEY_SYSTEM_SETTINGS = 'data:settings:system'
export const KEY_PROVIDERS_POOL_V2 = 'data:encrypted:providers_pool_v2'
export const PREFIX_PROVIDER_RUNTIME = 'data:runtime:provider:'
export const KEY_PROFILES_LIST_V2 = 'data:profiles:list_v2'
export const KEY_SUB_CACHE_VERSION = 'data:sub:cache_version'
export const PREFIX_SUB_YAML = 'data:cache:sub:'
export const PREFIX_MERGED_CACHE = 'data:cache:merged:'

const PROVIDER_RUNTIME_TTL_SECONDS = 86400 // 运行态缓存 24 小时 TTL，过期后自动回源 D1 自愈

// 兼容旧版 KV Key (只读回退用)
const LEGACY_KEY_PROVIDER_MAP = 'data:meta:provider:map'
const LEGACY_PREFIX_PROVIDER_ENCRYPTED = 'data:encrypted:provider:'

export interface ProviderRuntimeState {
  lastStatus?: number | null
  lastTrafficInfo?: string | null
  lastFetchedAt?: string | number | null
  autoDisabled?: boolean
  autoDisabledReason?: 'traffic_exhausted' | 'expired' | null
  autoDisabledAt?: string | null
  updatedAtMs?: number
}

export interface SubCacheEntry {
  yaml: string
  profileId?: string
  profileName?: string
}

export interface MergedCacheEntry {
  yaml: string
  userInfo: string | null
  activeSourceCount: number
  skippedSourceCount: number
  nodeCount: number
  updatedAt: number
}

/**
 * 健壮获取 KVNamespace (兼容 SUBS_KV 与 my_subs 命名)
 */
export function getKv(env: Env): KVNamespace | undefined {
  return env.SUBS_KV || env.my_subs
}

// ==========================================
// 1. 全局系统设置缓存
// ==========================================

export async function getSystemSettings(env: Env): Promise<SystemSettings> {
  const kv = getKv(env)
  if (kv) {
    const cached = await kv.get(KEY_SYSTEM_SETTINGS)
    if (cached) {
      try {
        return JSON.parse(cached)
      } catch {}
    }
  }

  if (env.DB) {
    const settings = await dbGetSystemSettings(env.DB)
    if (settings && Object.keys(settings).length > 0) {
      if (kv) {
        await kv.put(KEY_SYSTEM_SETTINGS, JSON.stringify(settings))
      }
      return settings
    }
  }

  return {}
}

export async function saveSystemSettings(settings: SystemSettings, env: Env): Promise<void> {
  const kv = getKv(env)
  if (env.DB) {
    await dbSaveSystemSettings(env.DB, settings)
  }
  if (kv) {
    await kv.put(KEY_SYSTEM_SETTINGS, JSON.stringify(settings))
    await invalidateSubCache(env)
  }
}

// ==========================================
// 2. 全局通用 Base YAML 缓存
// ==========================================

export async function getGlobalBaseYaml(env: Env): Promise<string> {
  const kv = getKv(env)
  if (kv) {
    const cached = await kv.get(KEY_GLOBAL_BASE_YAML)
    if (cached) return cached
  }

  if (env.DB) {
    const yaml = await dbGetGlobalBaseYaml(env.DB)
    if (yaml) {
      if (kv) {
        await kv.put(KEY_GLOBAL_BASE_YAML, yaml)
      }
      return yaml
    }
  }

  if (kv) {
    await kv.put(KEY_GLOBAL_BASE_YAML, DEFAULT_TEMPLATE)
  }
  return DEFAULT_TEMPLATE
}

export async function saveGlobalBaseYaml(yamlString: string, env: Env): Promise<void> {
  const kv = getKv(env)
  if (env.DB) {
    await dbSaveGlobalBaseYaml(env.DB, yamlString)
  }
  if (kv) {
    await kv.put(KEY_GLOBAL_BASE_YAML, yamlString)
    await invalidateSubCache(env)
  }
}

// ==========================================
// 3. Provider 配置层 + 独立单源运行态层
// ==========================================

function extractRuntimeState(p: Provider): ProviderRuntimeState {
  return {
    lastStatus: p.lastStatus ?? null,
    lastTrafficInfo: p.lastTrafficInfo ?? null,
    lastFetchedAt: p.lastFetchedAt ?? null,
    autoDisabled: Boolean(p.autoDisabled),
    autoDisabledReason: p.autoDisabledReason ?? null,
    autoDisabledAt: p.autoDisabledAt ?? null,
    updatedAtMs: Date.now()
  }
}

function stripRuntimeFromConfig(p: Provider): Provider {
  const {
    lastStatus: _ls,
    lastTrafficInfo: _lt,
    lastFetchedAt: _lf,
    autoDisabled: _ad,
    autoDisabledReason: _adr,
    autoDisabledAt: _ada,
    ...configOnly
  } = p
  return configOnly as Provider
}

function mergeConfigAndRuntime(config: Provider, runtime: ProviderRuntimeState | null): Provider {
  const autoDisableAllowed = config.providerType === 'external' && Boolean(config.autoDisableOnExhaust)
  const rawAutoDisabled = runtime ? Boolean(runtime.autoDisabled) : Boolean(config.autoDisabled)
  const effectiveAutoDisabled = autoDisableAllowed && rawAutoDisabled

  return {
    ...config,
    lastStatus: runtime ? runtime.lastStatus ?? null : config.lastStatus ?? null,
    lastTrafficInfo: runtime ? runtime.lastTrafficInfo ?? null : config.lastTrafficInfo ?? null,
    lastFetchedAt: runtime ? runtime.lastFetchedAt ?? null : config.lastFetchedAt ?? null,
    autoDisabled: effectiveAutoDisabled,
    autoDisabledReason: effectiveAutoDisabled
      ? (runtime ? runtime.autoDisabledReason : config.autoDisabledReason) || null
      : null,
    autoDisabledAt: effectiveAutoDisabled
      ? (runtime ? runtime.autoDisabledAt : config.autoDisabledAt) || null
      : null
  }
}

async function readProviderRuntimeFromKv(
  kv: KVNamespace,
  providerId: string
): Promise<ProviderRuntimeState | null> {
  const raw = await kv.get(`${PREFIX_PROVIDER_RUNTIME}${providerId}`)
  if (!raw) return null
  try {
    return JSON.parse(raw) as ProviderRuntimeState
  } catch {
    return null
  }
}

async function writeProviderRuntimeToKv(
  kv: KVNamespace,
  providerId: string,
  runtime: ProviderRuntimeState,
  env?: Env
): Promise<void> {
  const payload = JSON.stringify({ ...runtime, updatedAtMs: Date.now() })
  if (env && !env.DB) {
    // 纯 KV 模式（无 D1 主库）下不设置 TTL，避免停用状态与流量数据 24 小时后过期丢失
    await kv.put(`${PREFIX_PROVIDER_RUNTIME}${providerId}`, payload)
  } else {
    await kv.put(`${PREFIX_PROVIDER_RUNTIME}${providerId}`, payload, {
      expirationTtl: PROVIDER_RUNTIME_TTL_SECONDS
    })
  }
}

async function readProvidersConfigFromKv(
  kv: KVNamespace,
  appSecret: string
): Promise<Provider[] | null> {
  const encryptedPool = await kv.get(KEY_PROVIDERS_POOL_V2)
  if (!encryptedPool) return null
  try {
    const decrypted = await decryptAesGcm(encryptedPool, appSecret)
    const configList = JSON.parse(decrypted)
    if (Array.isArray(configList)) {
      return configList as Provider[]
    }
  } catch (err) {
    console.error('Failed to decrypt aggregated providers pool:', err)
  }
  return null
}

/**
 * 将 Provider 配置层写入聚合单 Key (不包含易变运行态，防止与并发巡检/拉取冲突)
 */
export async function syncProvidersConfigToKv(providersArray: Provider[], env: Env): Promise<void> {
  const kv = getKv(env)
  if (!kv || !Array.isArray(providersArray)) return

  const configOnlyList = providersArray.map(stripRuntimeFromConfig)
  const encrypted = await encryptAesGcm(JSON.stringify(configOnlyList), env.APP_SECRET || '')
  await kv.put(KEY_PROVIDERS_POOL_V2, encrypted)
}

/**
 * 全量同步配置层 + 各单源运行态 Key 至 KV (仅供全量预热/冷启动回填使用)
 */
export async function syncProvidersPoolToKv(providersArray: Provider[], env: Env): Promise<void> {
  const kv = getKv(env)
  if (!kv || !Array.isArray(providersArray)) return

  await Promise.all([
    syncProvidersConfigToKv(providersArray, env),
    ...providersArray.map(p => writeProviderRuntimeToKv(kv, p.id, extractRuntimeState(p), env))
  ])
}

/**
 * 读取全部 Provider (配置单 Key + 各单源运行态独立 Key 合并，未命中时回源 D1)
 */
export async function getProvidersPool(env: Env): Promise<Provider[]> {
  const kv = getKv(env)

  if (kv) {
    const configList = await readProvidersConfigFromKv(kv, env.APP_SECRET || '')
    if (configList) {
      const runtimes = await Promise.all(
        configList.map((p: Provider) => readProviderRuntimeFromKv(kv, p.id))
      )

      // 若存在运行态 TTL 过期未命中且绑定了 D1，从 D1 补齐缺失运行态并回填
      const hasMissingRuntime = runtimes.some(r => r === null)
      if (hasMissingRuntime && env.DB && configList.length > 0) {
        const dbList = await dbGetProvidersPool(env.DB, env.APP_SECRET || '')
        const dbMap = new Map(dbList.map(p => [p.id, p]))
        const backfillTasks: Promise<void>[] = []

        const merged = configList.map((cfg: Provider, idx: number) => {
          let rt = runtimes[idx]
          if (!rt) {
            const dbRow = dbMap.get(cfg.id)
            if (dbRow) {
              rt = extractRuntimeState(dbRow)
              backfillTasks.push(writeProviderRuntimeToKv(kv, cfg.id, rt, env))
            }
          }
          return mergeConfigAndRuntime(cfg, rt)
        })

        if (backfillTasks.length > 0) {
          await Promise.all(backfillTasks)
        }
        return merged
      }

      return configList.map((cfg: Provider, idx: number) =>
        mergeConfigAndRuntime(cfg, runtimes[idx])
      )
    }
  }

  // D1 回源并分别回填配置层与各独立运行态 Key
  if (env.DB) {
    const list = await dbGetProvidersPool(env.DB, env.APP_SECRET || '')
    if (kv) {
      await syncProvidersPoolToKv(list, env)
    }
    return list
  }

  // 纯 KV 模式向后兼容旧版分散 Key
  if (kv) {
    const legacyMapRaw = await kv.get(LEGACY_KEY_PROVIDER_MAP)
    if (legacyMapRaw) {
      try {
        const ids: string[] = JSON.parse(legacyMapRaw)
        if (Array.isArray(ids) && ids.length > 0) {
          const items = await Promise.all(
            ids.map(async id => {
              const raw = await kv.get(`${LEGACY_PREFIX_PROVIDER_ENCRYPTED}${id}`)
              if (!raw) return null
              try {
                return JSON.parse(await decryptAesGcm(raw, env.APP_SECRET || '')) as Provider
              } catch {
                return null
              }
            })
          )
          const valid = items.filter((p): p is Provider => p !== null)
          await syncProvidersPoolToKv(valid, env)
          return valid
        }
      } catch {}
    }
  }

  return []
}

export async function getProviderById(id: string, env: Env): Promise<Provider | null> {
  if (!id) return null
  const kv = getKv(env)

  if (kv) {
    const configList = await readProvidersConfigFromKv(kv, env.APP_SECRET || '')
    if (configList) {
      const cfg = configList.find(p => p.id === id)
      if (!cfg) return null
      let rt = await readProviderRuntimeFromKv(kv, id)
      if (!rt && env.DB) {
        const dbRow = await dbGetProviderById(env.DB, id, env.APP_SECRET || '')
        if (dbRow) {
          rt = extractRuntimeState(dbRow)
          await writeProviderRuntimeToKv(kv, id, rt, env)
        }
      }
      return mergeConfigAndRuntime(cfg, rt)
    }
  }

  const pool = await getProvidersPool(env)
  return pool.find(p => p.id === id) || null
}

export async function getProvidersByIds(ids: string[], env: Env): Promise<Provider[]> {
  if (!Array.isArray(ids) || ids.length === 0) return []
  const kv = getKv(env)

  if (kv) {
    const configList = await readProvidersConfigFromKv(kv, env.APP_SECRET || '')
    if (configList) {
      const cfgMap = new Map(configList.map(p => [p.id, p]))
      const matchedConfigs: Provider[] = []
      for (const id of ids) {
        const hit = cfgMap.get(id)
        if (hit && !hit.isDeleted) {
          matchedConfigs.push(hit)
        }
      }
      if (matchedConfigs.length === 0) return []

      const uniqueIds = Array.from(new Set(matchedConfigs.map(p => p.id)))
      const runtimes = await Promise.all(
        uniqueIds.map(id => readProviderRuntimeFromKv(kv, id))
      )
      const runtimeMap = new Map<string, ProviderRuntimeState | null>()
      const missingIds: string[] = []
      uniqueIds.forEach((id, idx) => {
        runtimeMap.set(id, runtimes[idx])
        if (runtimes[idx] === null) missingIds.push(id)
      })

      if (missingIds.length > 0 && env.DB) {
        const dbRows = await dbGetProvidersByIds(env.DB, missingIds, env.APP_SECRET || '')
        const backfillTasks: Promise<void>[] = []
        for (const row of dbRows) {
          const rt = extractRuntimeState(row)
          runtimeMap.set(row.id, rt)
          backfillTasks.push(writeProviderRuntimeToKv(kv, row.id, rt, env))
        }
        if (backfillTasks.length > 0) {
          await Promise.all(backfillTasks)
        }
      }

      return matchedConfigs.map(cfg => mergeConfigAndRuntime(cfg, runtimeMap.get(cfg.id) ?? null))
    }
  }

  const pool = await getProvidersPool(env)
  const map = new Map(pool.map(p => [p.id, p]))
  const ordered: Provider[] = []
  for (const id of ids) {
    const hit = map.get(id)
    if (hit && !hit.isDeleted) {
      ordered.push(hit)
    }
  }
  return ordered
}

/**
 * 原子更新单个 Provider 的独立运行态 Key (零整池读改写，并发更新其他源互不干扰，不触碰配置快照)
 * 若运行态 Key 已因 TTL 过期而缺失且绑定了 D1，则先回源 D1 补齐完整运行态基线后再合并补丁，
 * 避免局部更新静默清空 autoDisabled 或 lastTrafficInfo 等其他运行态字段。
 */
export async function patchProviderRuntimeInCache(
  providerId: string,
  patch: Partial<ProviderRuntimeState>,
  env: Env,
  options: { invalidateSub?: boolean } = {}
): Promise<ProviderRuntimeState | null> {
  const kv = getKv(env)
  if (!kv || !providerId) return null

  let existing = await readProviderRuntimeFromKv(kv, providerId)
  if (!existing && env.DB) {
    const dbRow = await dbGetProviderById(env.DB, providerId, env.APP_SECRET || '')
    if (dbRow) {
      existing = extractRuntimeState(dbRow)
    }
  }

  const nextState: ProviderRuntimeState = {
    ...(existing || {}),
    ...patch,
    updatedAtMs: Date.now()
  }

  await writeProviderRuntimeToKv(kv, providerId, nextState, env)
  if (options.invalidateSub) {
    await invalidateSubCache(env)
  }
  return nextState
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function saveProvidersPool(providersArray: Provider[], env: Env): Promise<void> {
  if (!Array.isArray(providersArray)) return

  const existingPool = await getProvidersPool(env).catch(() => [] as Provider[])
  const existingMap = new Map(existingPool.map(p => [p.id, p]))

  const idMigrationMap = new Map<string, string>()
  const normalizedList: Provider[] = providersArray.map(item => {
    const p = { ...item }
    if (!p.id || !UUID_REGEX.test(p.id)) {
      const oldId = p.id
      p.id = crypto.randomUUID()
      if (oldId) idMigrationMap.set(oldId, p.id)
    }

    // 保留服务端最新运行态，禁止浏览器旧草稿覆盖 Cron 刚更新的流量或自动停用状态
    const prev = existingMap.get(p.id)
    const allowAutoDisable = p.providerType === 'external' && Boolean(p.autoDisableOnExhaust)

    if (prev) {
      p.lastStatus = prev.lastStatus ?? null
      p.lastTrafficInfo = prev.lastTrafficInfo ?? null
      p.lastFetchedAt = prev.lastFetchedAt ?? null
      if (allowAutoDisable) {
        p.autoDisabled = Boolean(prev.autoDisabled)
        p.autoDisabledReason = prev.autoDisabled ? prev.autoDisabledReason || null : null
        p.autoDisabledAt = prev.autoDisabled ? prev.autoDisabledAt || null : null
      } else {
        p.autoDisabled = false
        p.autoDisabledReason = null
        p.autoDisabledAt = null
      }
    } else {
      p.autoDisabled = false
      p.autoDisabledReason = null
      p.autoDisabledAt = null
    }

    return p
  })

  // 同步修正 merged 源中的引用 ID 并级联清理已删除/迁移的 Provider ID
  const activeIdSet = new Set(normalizedList.map(p => p.id))
  for (const p of normalizedList) {
    if (Array.isArray(p.mergeSourceIds)) {
      p.mergeSourceIds = p.mergeSourceIds
        .map(id => idMigrationMap.get(id) || id)
        .filter(id => activeIdSet.has(id))
    }
  }

  const hasDeletedProviders = existingPool.some(oldP => !activeIdSet.has(oldP.id))

  if (idMigrationMap.size > 0 || hasDeletedProviders) {
    try {
      const profiles = await getProfiles(env)
      let profileUpdated = false
      for (const prof of profiles) {
        if (Array.isArray(prof.enabledProviderIds)) {
          const newIds = prof.enabledProviderIds
            .map(id => idMigrationMap.get(id) || id)
            .filter(id => activeIdSet.has(id))
          const changed =
            newIds.length !== prof.enabledProviderIds.length ||
            newIds.some((id, idx) => id !== prof.enabledProviderIds[idx])
          if (changed) {
            prof.enabledProviderIds = newIds
            profileUpdated = true
          }
        }
        if (prof.settings?.providerOverrides) {
          for (const [oldId, newId] of idMigrationMap.entries()) {
            if (prof.settings.providerOverrides[oldId]) {
              prof.settings.providerOverrides[newId] = prof.settings.providerOverrides[oldId]
              delete prof.settings.providerOverrides[oldId]
              profileUpdated = true
            }
          }
          for (const existingOverrideId of Object.keys(prof.settings.providerOverrides)) {
            if (!activeIdSet.has(existingOverrideId)) {
              delete prof.settings.providerOverrides[existingOverrideId]
              profileUpdated = true
            }
          }
        }
      }
      if (profileUpdated) {
        await saveProfiles(profiles, env)
      }
    } catch (e) {
      console.warn('Failed to cascade migrate/prune provider IDs in profiles:', e)
    }
  }

  // 1. 写入 D1 主库 (SQL 层面亦保护服务端已有 auto_disabled 状态)
  if (env.DB) {
    await dbSaveProvidersPool(env.DB, normalizedList, env.APP_SECRET || '')
  }

  // 2. 写入配置层单 Key；仅对被删除源清理运行态 Key，对主动关闭自动停用的源清零停用标志
  const kv = getKv(env)
  if (kv) {
    const newIdSet = new Set(normalizedList.map(p => p.id))
    const runtimeTasks: Promise<void>[] = [syncProvidersConfigToKv(normalizedList, env)]

    for (const oldP of existingPool) {
      if (!newIdSet.has(oldP.id)) {
        runtimeTasks.push(kv.delete(`${PREFIX_PROVIDER_RUNTIME}${oldP.id}`))
      }
    }

    for (const p of normalizedList) {
      const prev = existingMap.get(p.id)
      if (!prev) {
        // 新建源预写初始运行态 Key，避免首次 getProvidersPool 触发整表 D1 回源
        runtimeTasks.push(writeProviderRuntimeToKv(kv, p.id, extractRuntimeState(p), env))
        continue
      }
      const turnedOffAutoDisable =
        prev.autoDisabled && (p.providerType !== 'external' || !p.autoDisableOnExhaust)
      if (turnedOffAutoDisable) {
        runtimeTasks.push(
          patchProviderRuntimeInCache(
            p.id,
            { autoDisabled: false, autoDisabledReason: null, autoDisabledAt: null },
            env
          ).then(() => undefined)
        )
      }
    }

    await Promise.all(runtimeTasks)
  }

  await invalidateSubCache(env)
}

// ==========================================
// 4. Profile 列表聚合缓存
// ==========================================

export async function syncProfilesToKv(profilesArray: Profile[], env: Env): Promise<void> {
  const kv = getKv(env)
  if (!kv || !Array.isArray(profilesArray)) return
  await kv.put(KEY_PROFILES_LIST_V2, JSON.stringify(profilesArray))
}

export async function getProfiles(env: Env): Promise<Profile[]> {
  const kv = getKv(env)

  if (kv) {
    const raw = await kv.get(KEY_PROFILES_LIST_V2)
    if (raw) {
      try {
        const list = JSON.parse(raw)
        if (Array.isArray(list) && list.length > 0) {
          return list as Profile[]
        }
      } catch (err) {
        console.error('Failed to parse aggregated profiles cache:', err)
      }
    }
  }

  if (env.DB) {
    const profiles = await dbGetProfiles(env.DB)
    if (profiles && profiles.length > 0) {
      if (kv) {
        await syncProfilesToKv(profiles, env)
      }
      return profiles
    }
  }

  const defaultProfile: Profile = {
    id: crypto.randomUUID(),
    name: '默认订阅配置',
    token: generateRandomHexToken(32),
    useGlobalYaml: true,
    customBaseYaml: '',
    enabledProviderIds: [],
    settings: {}
  }

  const initialProfiles = [defaultProfile]
  await saveProfiles(initialProfiles, env)
  return initialProfiles
}

export async function saveProfiles(profilesArray: Profile[], env: Env): Promise<void> {
  if (!Array.isArray(profilesArray)) return

  const normalized = profilesArray.map(item => ({
    ...item,
    id: item.id || crypto.randomUUID(),
    token: item.token || generateRandomHexToken(32),
    enabledProviderIds: Array.isArray(item.enabledProviderIds) ? item.enabledProviderIds : [],
    useGlobalYaml: item.useGlobalYaml !== false,
    customBaseYaml: typeof item.customBaseYaml === 'string' ? item.customBaseYaml : '',
    settings: item.settings && typeof item.settings === 'object' ? item.settings : {}
  }))

  if (env.DB) {
    await dbSaveProfiles(env.DB, normalized)
  }

  await syncProfilesToKv(normalized, env)
  await invalidateSubCache(env)
}

/**
 * 根据 Token 查找 Profile (单次 KV 聚合读，0 DB 读)
 */
export async function getProfileByToken(token: string, env: Env): Promise<Profile | null> {
  if (!token) return null
  const kv = getKv(env)

  if (kv) {
    const raw = await kv.get(KEY_PROFILES_LIST_V2)
    if (raw) {
      try {
        const list = JSON.parse(raw) as Profile[]
        const found = list.find(p => p.token === token && !p.isDeleted)
        if (found) return found
      } catch {}
    }
  }

  if (env.DB) {
    const profiles = await dbGetProfiles(env.DB)
    if (profiles.length > 0 && kv) {
      await syncProfilesToKv(profiles, env)
    }
    const found = profiles.find(p => p.token === token && !p.isDeleted)
    if (found) return found
    return await dbGetProfileByToken(env.DB, token)
  }

  return null
}

// ==========================================
// 5. /sub 与 /provider/merged 边缘编译产物缓存
// ==========================================

async function getCacheVersion(kv: KVNamespace): Promise<string> {
  return (await kv.get(KEY_SUB_CACHE_VERSION)) || '1'
}

function buildSubCacheKey(token: string, origin: string, version: string): string {
  const originKey = encodeURIComponent((origin || 'default').toLowerCase())
  return `${PREFIX_SUB_YAML}${token}:${originKey}:${version}`
}

export async function getSubCachedEntry(
  token: string,
  origin: string,
  env: Env
): Promise<SubCacheEntry | null> {
  const kv = getKv(env)
  if (!kv || !token) return null
  try {
    const version = await getCacheVersion(kv)
    const raw = await kv.get(buildSubCacheKey(token, origin, version))
    if (!raw) return null
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as SubCacheEntry
        if (typeof parsed.yaml === 'string') return parsed
      } catch {}
    }
    return { yaml: raw }
  } catch {
    return null
  }
}

export async function setSubCachedEntry(
  token: string,
  origin: string,
  entry: SubCacheEntry,
  env: Env
): Promise<void> {
  const kv = getKv(env)
  if (!kv || !token || !entry.yaml) return
  try {
    const version = await getCacheVersion(kv)
    await kv.put(buildSubCacheKey(token, origin, version), JSON.stringify(entry), {
      expirationTtl: 3600
    })
  } catch {}
}

export async function getMergedCachedEntry(cacheKey: string, env: Env): Promise<MergedCacheEntry | null> {
  const kv = getKv(env)
  if (!kv || !cacheKey) return null
  try {
    const version = await getCacheVersion(kv)
    const raw = await kv.get(`${PREFIX_MERGED_CACHE}${cacheKey}:${version}`)
    if (!raw) return null
    return JSON.parse(raw) as MergedCacheEntry
  } catch {
    return null
  }
}

export async function setMergedCachedEntry(
  cacheKey: string,
  entry: MergedCacheEntry,
  env: Env,
  ttlSeconds = 300
): Promise<void> {
  const kv = getKv(env)
  if (!kv || !cacheKey || !entry.yaml) return
  try {
    const version = await getCacheVersion(kv)
    await kv.put(`${PREFIX_MERGED_CACHE}${cacheKey}:${version}`, JSON.stringify(entry), {
      expirationTtl: ttlSeconds
    })
  } catch {}
}

export async function invalidateSubCache(env: Env): Promise<void> {
  const kv = getKv(env)
  if (!kv) return
  try {
    await kv.put(KEY_SUB_CACHE_VERSION, String(Date.now()))
  } catch {}
}

// ==========================================
// 6. 全量手动预热 (供 /api/config/sync-kv 显式触发)
// ==========================================

export async function warmUpAllToKv(env: Env): Promise<{
  providersCount: number
  profilesCount: number
}> {
  const kv = getKv(env)
  if (!kv || !env.DB) return { providersCount: 0, profilesCount: 0 }

  const [settings, yaml, providers, profiles] = await Promise.all([
    dbGetSystemSettings(env.DB),
    dbGetGlobalBaseYaml(env.DB),
    dbGetProvidersPool(env.DB, env.APP_SECRET || ''),
    dbGetProfiles(env.DB)
  ])

  const tasks: Promise<void>[] = []

  if (settings && Object.keys(settings).length > 0) {
    tasks.push(kv.put(KEY_SYSTEM_SETTINGS, JSON.stringify(settings)))
  }
  if (yaml) {
    tasks.push(kv.put(KEY_GLOBAL_BASE_YAML, yaml))
  }
  tasks.push(syncProvidersPoolToKv(providers || [], env))
  if (profiles && profiles.length > 0) {
    tasks.push(syncProfilesToKv(profiles, env))
  }
  tasks.push(invalidateSubCache(env))

  await Promise.all(tasks)

  return {
    providersCount: providers?.length || 0,
    profilesCount: profiles?.length || 0
  }
}
