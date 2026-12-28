/**
 * D1 数据库领域持久化查询操作
 */
import { ensureD1Tables } from './client.js'
import { encryptAesGcm, decryptAesGcm, generateRandomHexToken } from '../services/crypto.js'
import {
  MergeProviderConfig,
  Profile,
  Provider,
  ProviderType,
  PullLog,
  SystemSettings,
  SystemStats
} from '../types/models.js'

// ==========================================
// 1. 全局配置 (Global Settings)
// ==========================================

export async function dbGetSystemSettings(db: D1Database): Promise<SystemSettings> {
  if (!db) return {}
  await ensureD1Tables(db)
  try {
    const row = await db
      .prepare('SELECT value FROM global_settings WHERE key = ?')
      .bind('system_settings')
      .first<{ value: string }>()
    if (row?.value) {
      return JSON.parse(row.value)
    }
    return {}
  } catch (err) {
    console.error('dbGetSystemSettings error:', err)
    return {}
  }
}

export async function dbSaveSystemSettings(db: D1Database, settings: SystemSettings): Promise<void> {
  if (!db) return
  await ensureD1Tables(db)
  try {
    await db
      .prepare('INSERT OR REPLACE INTO global_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
      .bind('system_settings', JSON.stringify(settings))
      .run()
  } catch (err) {
    console.error('dbSaveSystemSettings error:', err)
    throw err
  }
}

export async function dbGetGlobalBaseYaml(db: D1Database): Promise<string | null> {
  if (!db) return null
  await ensureD1Tables(db)
  try {
    const row = await db
      .prepare('SELECT value FROM global_settings WHERE key = ?')
      .bind('global_base_yaml')
      .first<{ value: string }>()
    return row?.value || null
  } catch (err) {
    console.error('dbGetGlobalBaseYaml error:', err)
    return null
  }
}

export async function dbSaveGlobalBaseYaml(db: D1Database, yamlString: string): Promise<void> {
  if (!db) return
  await ensureD1Tables(db)
  try {
    await db
      .prepare('INSERT OR REPLACE INTO global_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
      .bind('global_base_yaml', yamlString)
      .run()
  } catch (err) {
    console.error('dbSaveGlobalBaseYaml error:', err)
    throw err
  }
}

// ==========================================
// 2. 节点源资源池 (Providers)
// ==========================================

interface ProviderRow {
  id: string
  name: string
  provider_type?: string
  url_mode?: string
  use_custom_proxy?: number
  type?: string
  proxy?: string
  url_encrypted: string
  custom_nodes_yaml?: string
  interval?: number
  health_check_enable?: number
  health_check_interval?: number
  auto_disable_on_exhaust?: number
  traffic_threshold_mb?: number
  auto_disabled?: number
  auto_disabled_reason?: string | null
  auto_disabled_at?: string | null
  merge_source_ids?: string | null
  merge_config_json?: string | null
  last_status?: number | null
  last_traffic_info?: string | null
  last_fetched_at?: string | null
  is_deleted?: number
  updated_at?: string
}

function normalizeProviderType(raw?: string): ProviderType {
  if (raw === 'custom' || raw === 'merged') return raw
  return 'external'
}

async function mapRowToProvider(row: ProviderRow, appSecret: string): Promise<Provider> {
  let url = ''
  if (row.url_encrypted) {
    try {
      url = await decryptAesGcm(row.url_encrypted, appSecret)
    } catch {
      url = ''
    }
  }

  let mergeSourceIds: string[] = []
  if (row.merge_source_ids) {
    try {
      const parsed = JSON.parse(row.merge_source_ids)
      if (Array.isArray(parsed)) mergeSourceIds = parsed.filter(x => typeof x === 'string')
    } catch {}
  }

  let mergeConfig: MergeProviderConfig | undefined
  if (row.merge_config_json) {
    try {
      const parsed = JSON.parse(row.merge_config_json)
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
        mergeConfig = parsed
      }
    } catch {}
  }

  const autoDisabledReason =
    row.auto_disabled_reason === 'traffic_exhausted' || row.auto_disabled_reason === 'expired'
      ? row.auto_disabled_reason
      : null

  return {
    id: row.id,
    name: row.name,
    providerType: normalizeProviderType(row.provider_type),
    urlMode: (row.url_mode as Provider['urlMode']) || 'direct',
    useCustomProxy: row.use_custom_proxy === 1,
    type: row.type || 'http',
    proxy: row.proxy || 'DIRECT',
    url,
    customNodesYaml: row.custom_nodes_yaml || '',
    interval: row.interval || 36000,
    healthCheckEnable: row.health_check_enable !== 0,
    healthCheckInterval: row.health_check_interval || 36000,
    autoDisableOnExhaust: row.auto_disable_on_exhaust === 1,
    trafficThresholdMb: Number(row.traffic_threshold_mb) || 0,
    autoDisabled: row.auto_disabled === 1,
    autoDisabledReason,
    autoDisabledAt: row.auto_disabled_at || null,
    mergeSourceIds,
    mergeConfig,
    lastStatus: row.last_status,
    lastTrafficInfo: row.last_traffic_info,
    lastFetchedAt: row.last_fetched_at,
    isDeleted: !!row.is_deleted,
    updatedAt: row.updated_at
  }
}

export async function dbGetProvidersPool(db: D1Database, appSecret: string): Promise<Provider[]> {
  if (!db) return []
  await ensureD1Tables(db)
  try {
    const { results } = await db
      .prepare('SELECT * FROM providers WHERE is_deleted = 0 OR is_deleted IS NULL ORDER BY updated_at ASC')
      .all<ProviderRow>()

    if (!results || results.length === 0) return []
    return await Promise.all(results.map(row => mapRowToProvider(row, appSecret)))
  } catch (err) {
    console.error('dbGetProvidersPool error:', err)
    return []
  }
}

export async function dbSaveProvidersPool(db: D1Database, providersList: Provider[], appSecret: string): Promise<void> {
  if (!db || !Array.isArray(providersList)) return
  await ensureD1Tables(db)

  try {
    const activeIds = providersList.map(p => p.id)
    const statements: D1PreparedStatement[] = []

    if (activeIds.length > 0) {
      const placeholders = activeIds.map(() => '?').join(',')
      statements.push(
        db
          .prepare(`UPDATE providers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id NOT IN (${placeholders})`)
          .bind(...activeIds)
      )
    } else {
      statements.push(db.prepare('UPDATE providers SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP'))
    }

    for (const p of providersList) {
      const encryptedUrl = await encryptAesGcm(p.url || '', appSecret)
      const providerType = normalizeProviderType(p.providerType)
      const autoDisableEnabled = providerType === 'external' && Boolean(p.autoDisableOnExhaust)

      // 配置保存不以客户端旧草稿覆盖服务端最新自动停用状态；
      // 仅当用户切换为非外部源或主动关闭 autoDisableOnExhaust 策略时自动清零停用状态。
      statements.push(
        db
          .prepare(`
          INSERT INTO providers (
            id, name, provider_type, url_mode, use_custom_proxy, type, proxy, url_encrypted, custom_nodes_yaml, interval,
            health_check_enable, health_check_interval,
            auto_disable_on_exhaust, traffic_threshold_mb, auto_disabled, auto_disabled_reason, auto_disabled_at,
            merge_source_ids, merge_config_json,
            is_deleted, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', NULL, ?, ?, 0, CURRENT_TIMESTAMP)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            provider_type = excluded.provider_type,
            url_mode = excluded.url_mode,
            use_custom_proxy = excluded.use_custom_proxy,
            type = excluded.type,
            proxy = excluded.proxy,
            url_encrypted = excluded.url_encrypted,
            custom_nodes_yaml = excluded.custom_nodes_yaml,
            interval = excluded.interval,
            health_check_enable = excluded.health_check_enable,
            health_check_interval = excluded.health_check_interval,
            auto_disable_on_exhaust = excluded.auto_disable_on_exhaust,
            traffic_threshold_mb = excluded.traffic_threshold_mb,
            auto_disabled = CASE
              WHEN excluded.provider_type = 'external' AND excluded.auto_disable_on_exhaust = 1
              THEN providers.auto_disabled
              ELSE 0
            END,
            auto_disabled_reason = CASE
              WHEN excluded.provider_type = 'external' AND excluded.auto_disable_on_exhaust = 1
              THEN providers.auto_disabled_reason
              ELSE ''
            END,
            auto_disabled_at = CASE
              WHEN excluded.provider_type = 'external' AND excluded.auto_disable_on_exhaust = 1
              THEN providers.auto_disabled_at
              ELSE NULL
            END,
            merge_source_ids = excluded.merge_source_ids,
            merge_config_json = excluded.merge_config_json,
            is_deleted = 0,
            updated_at = CURRENT_TIMESTAMP
        `)
          .bind(
            p.id,
            p.name,
            providerType,
            p.urlMode || 'direct',
            p.useCustomProxy ? 1 : 0,
            p.type || 'http',
            p.proxy || 'DIRECT',
            encryptedUrl,
            p.customNodesYaml || '',
            p.interval || 36000,
            p.healthCheckEnable !== false ? 1 : 0,
            p.healthCheckInterval || 36000,
            autoDisableEnabled ? 1 : 0,
            Math.max(0, Number(p.trafficThresholdMb) || 0),
            JSON.stringify(Array.isArray(p.mergeSourceIds) ? p.mergeSourceIds : []),
            JSON.stringify(p.mergeConfig || {})
          )
      )
    }

    await db.batch(statements)
  } catch (err) {
    console.error('dbSaveProvidersPool error:', err)
    throw err
  }
}

export async function dbGetProvidersByIds(
  db: D1Database,
  providerIds: string[],
  appSecret: string
): Promise<Provider[]> {
  if (!db || !providerIds || providerIds.length === 0) return []
  await ensureD1Tables(db)

  try {
    const placeholders = providerIds.map(() => '?').join(',')
    const { results } = await db
      .prepare(`SELECT * FROM providers WHERE id IN (${placeholders}) AND (is_deleted = 0 OR is_deleted IS NULL)`)
      .bind(...providerIds)
      .all<ProviderRow>()

    if (!results || results.length === 0) return []
    return await Promise.all(results.map(row => mapRowToProvider(row, appSecret)))
  } catch (err) {
    console.error('dbGetProvidersByIds error:', err)
    return []
  }
}

export async function dbGetProviderById(
  db: D1Database,
  providerId: string,
  appSecret: string
): Promise<Provider | null> {
  const list = await dbGetProvidersByIds(db, [providerId], appSecret)
  return list[0] || null
}

/**
 * 同步更新 Provider 的健康状态、流量报头以及流量耗尽自动停用状态
 */
export async function dbUpdateProviderTrafficAndStatus(
  db: D1Database,
  id: string,
  payload: {
    statusCode?: number | null
    trafficInfo?: string | null
    autoDisabled?: boolean
    autoDisabledReason?: 'traffic_exhausted' | 'expired' | null
    autoDisabledAt?: string | null
  }
): Promise<void> {
  if (!db || !id) return
  await ensureD1Tables(db)
  try {
    const updates: string[] = ['last_fetched_at = CURRENT_TIMESTAMP']
    const binds: Array<string | number | null> = []

    if (payload.statusCode !== undefined) {
      updates.push('last_status = ?')
      binds.push(payload.statusCode)
    }
    if (payload.trafficInfo !== undefined && payload.trafficInfo !== null) {
      updates.push('last_traffic_info = ?')
      binds.push(payload.trafficInfo)
    }
    if (payload.autoDisabled !== undefined) {
      updates.push('auto_disabled = ?')
      binds.push(payload.autoDisabled ? 1 : 0)
    }
    if (payload.autoDisabledReason !== undefined) {
      updates.push('auto_disabled_reason = ?')
      binds.push(payload.autoDisabledReason || '')
    }
    if (payload.autoDisabledAt !== undefined) {
      updates.push('auto_disabled_at = ?')
      binds.push(payload.autoDisabledAt)
    }

    binds.push(id)
    await db.prepare(`UPDATE providers SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run()
  } catch (err) {
    console.error('dbUpdateProviderTrafficAndStatus error:', err)
  }
}

export async function dbUpdateProviderTraffic(
  db: D1Database,
  id: string,
  statusCode: number,
  trafficInfo: string | null
): Promise<void> {
  await dbUpdateProviderTrafficAndStatus(db, id, { statusCode, trafficInfo })
}

// ==========================================
// 3. Profile 订阅配置
// ==========================================

interface ProfileRow {
  id: string
  name: string
  token: string
  use_global_yaml?: number
  custom_base_yaml?: string
  enabled_provider_ids?: string
  settings_json?: string
  is_deleted?: number
  created_at?: string
  updated_at?: string
}

function mapRowToProfile(row: ProfileRow): Profile {
  let enabledIds: string[] = []
  try {
    enabledIds = JSON.parse(row.enabled_provider_ids || '[]')
  } catch {}

  let settings = {}
  try {
    settings = JSON.parse(row.settings_json || '{}')
  } catch {}

  return {
    id: row.id,
    name: row.name,
    token: row.token,
    useGlobalYaml: row.use_global_yaml === 1,
    customBaseYaml: row.custom_base_yaml || '',
    enabledProviderIds: enabledIds,
    settings,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isDeleted: !!row.is_deleted
  }
}

export async function dbGetProfiles(db: D1Database): Promise<Profile[]> {
  if (!db) return []
  await ensureD1Tables(db)

  try {
    const { results } = await db
      .prepare('SELECT * FROM profiles WHERE is_deleted = 0 OR is_deleted IS NULL ORDER BY created_at ASC')
      .all<ProfileRow>()

    if (!results || results.length === 0) return []
    return results.map(mapRowToProfile)
  } catch (err) {
    console.error('dbGetProfiles error:', err)
    return []
  }
}

export async function dbSaveProfiles(db: D1Database, profilesList: Profile[]): Promise<void> {
  if (!db || !Array.isArray(profilesList)) return
  await ensureD1Tables(db)

  try {
    const activeIds = profilesList.map(p => p.id)
    const statements: D1PreparedStatement[] = []

    if (activeIds.length > 0) {
      const placeholders = activeIds.map(() => '?').join(',')
      statements.push(
        db
          .prepare(`UPDATE profiles SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP WHERE id NOT IN (${placeholders})`)
          .bind(...activeIds)
      )
    } else {
      statements.push(db.prepare('UPDATE profiles SET is_deleted = 1, updated_at = CURRENT_TIMESTAMP'))
    }

    for (const p of profilesList) {
      const enabledJson = JSON.stringify(p.enabledProviderIds || [])
      const settingsJson = JSON.stringify(p.settings || {})
      statements.push(
        db
          .prepare(`
          INSERT INTO profiles (
            id, name, token, use_global_yaml, custom_base_yaml,
            enabled_provider_ids, settings_json, is_deleted, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, CURRENT_TIMESTAMP)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            token = excluded.token,
            use_global_yaml = excluded.use_global_yaml,
            custom_base_yaml = excluded.custom_base_yaml,
            enabled_provider_ids = excluded.enabled_provider_ids,
            settings_json = excluded.settings_json,
            is_deleted = 0,
            updated_at = CURRENT_TIMESTAMP
        `)
          .bind(
            p.id,
            p.name,
            p.token || generateRandomHexToken(32),
            p.useGlobalYaml !== false ? 1 : 0,
            p.customBaseYaml || '',
            enabledJson,
            settingsJson
          )
      )
    }

    await db.batch(statements)
  } catch (err) {
    console.error('dbSaveProfiles error:', err)
    throw err
  }
}

export async function dbGetProfileByToken(db: D1Database, token: string): Promise<Profile | null> {
  if (!db || !token) return null
  await ensureD1Tables(db)

  try {
    const row = await db
      .prepare('SELECT * FROM profiles WHERE token = ? AND (is_deleted = 0 OR is_deleted IS NULL)')
      .bind(token)
      .first<ProfileRow>()

    return row ? mapRowToProfile(row) : null
  } catch (err) {
    console.error('dbGetProfileByToken error:', err)
    return null
  }
}

// ==========================================
// 4. 请求审计流水与分析 (Logs & Stats)
// ==========================================

export async function logRequest(db: D1Database | undefined, logEntry: PullLog): Promise<void> {
  if (!db) return
  try {
    await ensureD1Tables(db)

    await db
      .prepare(`
      INSERT INTO pull_logs (
        request_type, profile_id, profile_name, target_id, target_name,
        client_ip, client_country, user_agent, status_code,
        duration_ms, error_message, user_info, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `)
      .bind(
        logEntry.request_type,
        logEntry.profile_id || null,
        logEntry.profile_name || null,
        logEntry.target_id || null,
        logEntry.target_name || null,
        logEntry.client_ip || null,
        logEntry.client_country || null,
        logEntry.user_agent || null,
        logEntry.status_code,
        logEntry.duration_ms ?? null,
        logEntry.error_message || null,
        logEntry.user_info || null
      )
      .run()

    if (
      logEntry.target_id &&
      (logEntry.request_type === 'provider' ||
        logEntry.request_type === 'provider-proxy' ||
        logEntry.request_type === 'provider-merged')
    ) {
      const updates: string[] = ['last_fetched_at = CURRENT_TIMESTAMP', 'last_status = ?']
      const binds: Array<string | number> = [logEntry.status_code]
      if (logEntry.user_info) {
        updates.push('last_traffic_info = ?')
        binds.push(logEntry.user_info)
      }
      binds.push(logEntry.target_id)
      await db.prepare(`UPDATE providers SET ${updates.join(', ')} WHERE id = ?`).bind(...binds).run()
    }
  } catch (err) {
    console.error('logRequest error:', err)
  }
}

export interface GetLogsOptions {
  limit?: number
  offset?: number
  type?: string
  statusOnlyError?: boolean
}

export async function dbGetLogs(
  db: D1Database,
  { limit = 50, offset = 0, type = 'all', statusOnlyError = false }: GetLogsOptions = {}
): Promise<{ logs: PullLog[]; total: number }> {
  if (!db) return { logs: [], total: 0 }
  await ensureD1Tables(db)

  try {
    const conditions: string[] = []
    const binds: Array<string | number> = []

    if (type && type !== 'all') {
      conditions.push('request_type = ?')
      binds.push(type)
    }

    if (statusOnlyError) {
      conditions.push('status_code >= 400')
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    const totalRow = await db
      .prepare(`SELECT COUNT(*) as count FROM pull_logs ${whereClause}`)
      .bind(...binds)
      .first<{ count: number }>()
    const total = totalRow ? totalRow.count : 0

    const query = `
      SELECT * FROM pull_logs
      ${whereClause}
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?
    `
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)))
    const safeOffset = Math.max(0, Math.floor(offset))
    const { results } = await db
      .prepare(query)
      .bind(...binds, safeLimit, safeOffset)
      .all<PullLog>()

    return {
      logs: results || [],
      total
    }
  } catch (err) {
    console.error('dbGetLogs error:', err)
    return { logs: [], total: 0 }
  }
}

export async function dbClearLogs(
  db: D1Database,
  { beforeDays = null }: { beforeDays?: number | null } = {}
): Promise<void> {
  if (!db) return
  await ensureD1Tables(db)
  try {
    if (beforeDays && Number.isFinite(beforeDays) && beforeDays > 0) {
      const safeDays = Math.floor(beforeDays)
      await db
        .prepare("DELETE FROM pull_logs WHERE created_at < datetime('now', ?)")
        .bind(`-${safeDays} days`)
        .run()
    } else {
      await db.prepare('DELETE FROM pull_logs').run()
    }
  } catch (err) {
    console.error('dbClearLogs error:', err)
  }
}

export async function dbGetStats(db: D1Database): Promise<SystemStats> {
  if (!db) return { todayRequests: 0, todayErrors: 0, totalRequests: 0, todayTypeBreakdown: {} }
  await ensureD1Tables(db)

  try {
    const [totalRow, todayRow, errorRow, typeStatsResult] = await Promise.all([
      db.prepare('SELECT COUNT(*) as count FROM pull_logs').first<{ count: number }>(),
      db.prepare("SELECT COUNT(*) as count FROM pull_logs WHERE created_at >= date('now')").first<{ count: number }>(),
      db
        .prepare("SELECT COUNT(*) as count FROM pull_logs WHERE status_code >= 400 AND created_at >= date('now')")
        .first<{ count: number }>(),
      db
        .prepare("SELECT request_type, COUNT(*) as count FROM pull_logs WHERE created_at >= date('now') GROUP BY request_type")
        .all<{ request_type: string; count: number }>()
    ])

    const todayTypeBreakdown: Record<string, number> = {}
    if (typeStatsResult.results) {
      for (const row of typeStatsResult.results) {
        todayTypeBreakdown[row.request_type] = row.count
      }
    }

    return {
      totalRequests: totalRow?.count || 0,
      todayRequests: todayRow?.count || 0,
      todayErrors: errorRow?.count || 0,
      todayTypeBreakdown
    }
  } catch (err) {
    console.error('dbGetStats error:', err)
    return { totalRequests: 0, todayRequests: 0, todayErrors: 0, todayTypeBreakdown: {} }
  }
}
