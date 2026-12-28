/**
 * Cloudflare D1 客户端初始化与表结构自愈迁移
 */

let tablesInitPromise: Promise<void> | null = null

const PROVIDER_MIGRATION_COLUMNS = [
  "ALTER TABLE providers ADD COLUMN provider_type TEXT DEFAULT 'external'",
  "ALTER TABLE providers ADD COLUMN custom_nodes_yaml TEXT DEFAULT ''",
  "ALTER TABLE providers ADD COLUMN url_mode TEXT DEFAULT 'direct'",
  'ALTER TABLE providers ADD COLUMN use_custom_proxy INTEGER DEFAULT 0',
  'ALTER TABLE providers ADD COLUMN auto_disable_on_exhaust INTEGER DEFAULT 0',
  'ALTER TABLE providers ADD COLUMN traffic_threshold_mb INTEGER DEFAULT 0',
  'ALTER TABLE providers ADD COLUMN auto_disabled INTEGER DEFAULT 0',
  "ALTER TABLE providers ADD COLUMN auto_disabled_reason TEXT DEFAULT ''",
  'ALTER TABLE providers ADD COLUMN auto_disabled_at TIMESTAMP',
  "ALTER TABLE providers ADD COLUMN merge_source_ids TEXT DEFAULT '[]'",
  "ALTER TABLE providers ADD COLUMN merge_config_json TEXT DEFAULT '{}'"
]

export async function initD1Tables(db: D1Database): Promise<void> {
  if (!db) return
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS global_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider_type TEXT DEFAULT 'external',
        url_mode TEXT DEFAULT 'direct',
        use_custom_proxy INTEGER DEFAULT 0,
        type TEXT DEFAULT 'http',
        proxy TEXT DEFAULT 'DIRECT',
        url_encrypted TEXT NOT NULL,
        custom_nodes_yaml TEXT DEFAULT '',
        interval INTEGER DEFAULT 36000,
        health_check_enable INTEGER DEFAULT 1,
        health_check_interval INTEGER DEFAULT 36000,
        auto_disable_on_exhaust INTEGER DEFAULT 0,
        traffic_threshold_mb INTEGER DEFAULT 0,
        auto_disabled INTEGER DEFAULT 0,
        auto_disabled_reason TEXT DEFAULT '',
        auto_disabled_at TIMESTAMP,
        merge_source_ids TEXT DEFAULT '[]',
        merge_config_json TEXT DEFAULT '{}',
        last_status INTEGER,
        last_traffic_info TEXT,
        last_fetched_at TIMESTAMP,
        is_deleted INTEGER DEFAULT 0,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        use_global_yaml INTEGER DEFAULT 1,
        custom_base_yaml TEXT DEFAULT '',
        enabled_provider_ids TEXT DEFAULT '[]',
        settings_json TEXT DEFAULT '{}',
        is_deleted INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_profiles_token ON profiles(token);`),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS pull_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        request_type TEXT NOT NULL,
        profile_id TEXT,
        profile_name TEXT,
        target_id TEXT,
        target_name TEXT,
        client_ip TEXT,
        client_country TEXT,
        user_agent TEXT,
        status_code INTEGER NOT NULL,
        duration_ms INTEGER,
        error_message TEXT,
        user_info TEXT
      );
    `),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_logs_created ON pull_logs(created_at DESC);`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_logs_type ON pull_logs(request_type);`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_logs_profile ON pull_logs(profile_id);`)
  ])
}

export async function ensureD1Tables(db: D1Database): Promise<void> {
  if (!db) return
  if (!tablesInitPromise) {
    tablesInitPromise = (async () => {
      try {
        await initD1Tables(db)
        // 检查缺失列，仅对实际不存在的列执行 ALTER TABLE，减少无谓 SQL 异常
        const tableInfo = await db.prepare('PRAGMA table_info(providers)').all<{ name: string }>()
        const existingCols = new Set((tableInfo.results || []).map(r => r.name))
        for (const sql of PROVIDER_MIGRATION_COLUMNS) {
          const match = sql.match(/ADD COLUMN\s+([a-zA-Z0-9_]+)/i)
          const colName = match?.[1]
          if (colName && existingCols.has(colName)) continue
          try {
            await db.prepare(sql).run()
          } catch (alterErr) {
            const msg = alterErr instanceof Error ? alterErr.message : String(alterErr)
            if (!/duplicate column name/i.test(msg)) {
              throw alterErr
            }
          }
        }
      } catch (err) {
        console.error('Failed to init D1 tables:', err)
        tablesInitPromise = null
      }
    })()
  }
  await tablesInitPromise
}
