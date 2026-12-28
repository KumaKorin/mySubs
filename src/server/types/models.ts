/**
 * mySubs v2.1 核心业务实体模型定义
 */
import type { ManualNodeConfig, ManualNodeProtocol, ProxyNetwork } from '../../shared/manual-nodes.js'

export type { ManualNodeConfig, ManualNodeProtocol, ProxyNetwork }

export type ProviderType = 'external' | 'custom' | 'merged'

export interface MergeProviderConfig {
  dedupeStrategy: 'server_port_type' | 'name' | 'none'
  renameStrategy: 'prefix_on_conflict' | 'always_prefix' | 'suffix_index'
  skipExhaustedSources?: boolean
  aggregateTraffic?: boolean
}

export interface SystemSettings {
  proxyUrlTemplate?: string // e.g. https://proxy.example.com/secret?url={url}
  githubProxyMode?: 'none' | 'worker' | 'proxy'
  // 流量耗尽自动巡检与停用设置
  autoTrafficCheckEnabled?: boolean
  defaultTrafficThresholdMb?: number
  disableOnExpired?: boolean
  // 日志自动清理保留天数 (0 表示不自动清理，默认 30)
  logRetentionDays?: number
  // MIAOMC Passport 登录与管理员白名单
  passportLoginEnabled?: boolean
  passportWhitelist?: string[]
}

export interface ProfileProxySettings {
  mode: 'inherit' | 'custom'
  proxyUrlTemplate?: string
  githubProxyMode?: 'none' | 'worker' | 'proxy'
}

export interface ProfileProviderOverride {
  urlMode?: 'default' | 'direct' | 'proxy' | 'redirect'
  useCustomProxy?: 'default' | 'true' | 'false'
}

export interface ProfileSettings {
  proxySettings?: ProfileProxySettings
  providerOverrides?: Record<string, ProfileProviderOverride>
  [key: string]: unknown
}

export interface Profile {
  id: string
  name: string
  token: string
  useGlobalYaml: boolean
  customBaseYaml?: string
  enabledProviderIds: string[]
  settings?: ProfileSettings
  createdAt?: number | string
  updatedAt?: number | string
  isDeleted?: boolean | number
}

export interface Provider {
  id: string
  name: string
  providerType?: ProviderType
  urlMode?: 'direct' | 'proxy' | 'redirect'
  useCustomProxy?: boolean
  type?: string
  proxy?: string
  url: string
  customNodesYaml?: string
  interval?: number
  healthCheckEnable?: boolean
  healthCheckInterval?: number
  // 流量耗尽自动启停配置与实时状态
  autoDisableOnExhaust?: boolean
  trafficThresholdMb?: number
  autoDisabled?: boolean
  autoDisabledReason?: 'traffic_exhausted' | 'expired' | null
  autoDisabledAt?: string | null
  // 聚合合并订阅配置 (providerType === 'merged')
  mergeSourceIds?: string[]
  mergeConfig?: MergeProviderConfig
  // 上游健康与流量追踪
  lastStatus?: number | null
  lastTrafficInfo?: string | null
  lastFetchedAt?: string | number | null
  isDeleted?: boolean | number
  updatedAt?: string | number
}

export interface PullLog {
  id?: number
  created_at?: string
  request_type:
    | 'sub'
    | 'provider'
    | 'provider-proxy'
    | 'provider-merged'
    | 'gh-proxy'
    | 'cron-traffic'
    | 'auth'
    | string
  profile_id?: string | null
  profile_name?: string | null
  target_id?: string | null
  target_name?: string | null
  client_ip?: string | null
  client_country?: string | null
  user_agent?: string | null
  status_code: number
  duration_ms?: number | null
  error_message?: string | null
  user_info?: string | null
}

export interface SystemStats {
  totalRequests: number
  todayRequests: number
  todayErrors: number
  todayTypeBreakdown: Record<string, number>
  hasD1?: boolean
}

export interface TrafficCheckItemResult {
  id: string
  name: string
  status: number | null
  lastTrafficInfo: string | null
  autoDisabled: boolean
  autoDisabledReason: 'traffic_exhausted' | 'expired' | null
  changed: boolean
  action: 'disabled' | 'restored' | 'unchanged' | 'error'
  error?: string
}

export interface AuthInfo {
  authMethod: 'admin_token' | 'passport'
  subjectId?: string
  subjectType?: string
  passportConfigured: boolean
  passportCallbackUrl: string
  passportEnvWhitelist: string[]
}

export interface AppData {
  globalBaseYaml: string
  providersPool: Provider[]
  profiles: Profile[]
  settings?: SystemSettings
  authInfo?: AuthInfo
  publicOrigin: string
  prefix: string
  hasD1: boolean
}
