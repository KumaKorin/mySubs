/**
 * KV 边缘极速缓存与 D1 同步服务 (v2.1 聚合缓存优化版)
 * - 将 Provider 池与 Profile 列表聚合为单 Key 缓存，消除 N+1 次 KV 读写放大
 * - /sub 边缘缓存保存完整元信息，命中缓存不丢失文件名与审计 profile 信息
 * - 流量状态更新增量写回聚合缓存，仅在启停状态变化时失效 /sub 缓存
 */
import { encryptAesGcm, decryptAesGcm, generateRandomHexToken } from './crypto.js'
import { DEFAULT_TEMPLATE } from '../constants/default-template.js'
import {
  dbGetGlobalBaseYaml,
  dbSaveGlobalBaseYaml,
  dbGetProvidersPool,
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
export const KEY_PROFILES_LIST_V2 = 'data:profiles:list_v2'
export const KEY_SUB_CACHE_VERSION = 'data:sub:cache_version'
export const PREFIX_SUB_YAML = 'data:cache:sub:'
export const PREFIX_MERGED_CACHE = 'data:cache:merged:'

// 兼容旧版 KV Key (只读回退用)
const LEGACY_KEY_PROVIDER_MAP = 'data:meta:provider:map'
const LEGACY_PREFIX_PROVIDER_ENCRYPTED = 'data:encrypted:provider:'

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
// 3. Provider 资源池聚合缓存 (单 Key 读写，彻底消除 N+1)
// ==========================================

export async function syncProvidersPoolToKv(providersArray: Provider[], env: Env): Promise<void> {
  const kv = getKv(env)
  if (!kv || !Array.isArray(providersArray)) return

  const encrypted = await encryptAesGcm(JSON.stringify(providersArray), env.APP_SECRET || '')
  await kv.put(KEY_PROVIDERS_POOL_V2, encrypted)
}

export async function getProvidersPool(env: Env): Promise<Provider[]> {
  const kv = getKv(env)

  // 1. 优先从聚合单 Key 读取 (1 次 KV 读 + 1 次解密)
  if (kv) {
    const encryptedPool = await kv.get(KEY_PROVIDERS_POOL_V2)
    if (encryptedPool) {
      try {
        const decrypted = await decryptAesGcm(encryptedPool, env.APP_SECRET || '')
        const list = JSON.parse(decrypted)
        if (Array.isArray(list)) {
          return list as Provider[]
        }
      } catch (err) {
        console.error('Failed to decrypt aggregated providers pool:', err)
      }
    }
  }

  // 2. D1 回源并写入聚合单 Key
  if (env.DB) {
    const list = await dbGetProvidersPool(env.DB, env.APP_SECRET || '')
    if (kv) {
      await syncProvidersPoolToKv(list, env)
    }
    return list
  }

  // 3. 纯 KV 模式向后兼容旧版分散 Key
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
  const pool = await getProvidersPool(env)
  return pool.find(p => p.id === id) || null
}

export async function getProvidersByIds(ids: string[], env: Env): Promise<Provider[]> {
  if (!Array.isArray(ids) || ids.length === 0) return []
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
 * 增量更新单个 Provider 在 KV 中的运行态字段 (流量 / 状态 / 自动停用标记)
 * 避免删除整池缓存引发 D1 穿透，且仅在启停状态变化时才使 /sub 缓存失效
 */
export async function patchProviderRuntimeInCache(
  providerId: string,
  patch: Partial<
    Pick<
      Provider,
      'lastStatus' | 'lastTrafficInfo' | 'lastFetchedAt' | 'autoDisabled' | 'autoDisabledReason' | 'autoDisabledAt'
    >
  >,
  env: Env,
  options: { invalidateSub?: boolean } = {}
): Promise<Provider | null> {
  const pool = await getProvidersPool(env)
  let updatedItem: Provider | null = null
  const nextPool = pool.map(p => {
    if (p.id !== providerId) return p
    updatedItem = { ...p, ...patch }
    return updatedItem
  })

  if (updatedItem) {
    await syncProvidersPoolToKv(nextPool, env)
    if (options.invalidateSub) {
      await invalidateSubCache(env)
    }
  }
  return updatedItem
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function saveProvidersPool(providersArray: Provider[], env: Env): Promise<void> {
  if (!Array.isArray(providersArray)) return

  // 1. 统一确保所有 provider id 为标准 UUID，并保留既有运行态流量字段避免覆盖清空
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
    const prev = existingMap.get(p.id)
    if (prev) {
      if (p.lastStatus === undefined) p.lastStatus = prev.lastStatus
      if (p.lastTrafficInfo === undefined) p.lastTrafficInfo = prev.lastTrafficInfo
      if (p.lastFetchedAt === undefined) p.lastFetchedAt = prev.lastFetchedAt
    }
    if (p.providerType !== 'external' || !p.autoDisableOnExhaust) {
      p.autoDisabled = false
      p.autoDisabledReason = null
      p.autoDisabledAt = null
    }
    return p
  })

  // 同步修正 merged 源中的引用 ID
  if (idMigrationMap.size > 0) {
    for (const p of normalizedList) {
      if (Array.isArray(p.mergeSourceIds)) {
        p.mergeSourceIds = p.mergeSourceIds.map(id => idMigrationMap.get(id) || id)
      }
    }

    // 级联同步 Profile 中的引用 ID
    try {
      const profiles = await getProfiles(env)
      let profileUpdated = false
      for (const prof of profiles) {
        if (Array.isArray(prof.enabledProviderIds)) {
          let changed = false
          const newIds = prof.enabledProviderIds.map(id => {
            if (idMigrationMap.has(id)) {
              changed = true
              return idMigrationMap.get(id)!
            }
            return id
          })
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
        }
      }
      if (profileUpdated) {
        await saveProfiles(profiles, env)
      }
    } catch (e) {
      console.warn('Failed to cascade migrate provider IDs in profiles:', e)
    }
  }

  // 2. 写入 D1 主库
  if (env.DB) {
    await dbSaveProvidersPool(env.DB, normalizedList, env.APP_SECRET || '')
  }

  // 3. 写入单 Key KV 聚合缓存并刷新版本号
  await syncProvidersPoolToKv(normalizedList, env)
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

export async function getSubCachedEntry(token: string, env: Env): Promise<SubCacheEntry | null> {
  const kv = getKv(env)
  if (!kv || !token) return null
  try {
    const version = await getCacheVersion(kv)
    const raw = await kv.get(`${PREFIX_SUB_YAML}${token}:${version}`)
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

export async function setSubCachedEntry(token: string, entry: SubCacheEntry, env: Env): Promise<void> {
  const kv = getKv(env)
  if (!kv || !token || !entry.yaml) return
  try {
    const version = await getCacheVersion(kv)
    await kv.put(`${PREFIX_SUB_YAML}${token}:${version}`, JSON.stringify(entry), {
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
