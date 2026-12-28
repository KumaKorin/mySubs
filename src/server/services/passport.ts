/**
 * MIAOMC Passport OAuth 客户端与白名单校验服务 (Workers 原生 Web Crypto 实现)
 * 严格遵循 MIAOMC-Server/passport-node-sdk v1.1.0+ (/oauth/*) 契约
 */
import { Env } from '../types/env.js'
import { SystemSettings } from '../types/models.js'
import { fetchTextWithTimeout } from '../utils/http.js'

export const DEFAULT_PASSPORT_BASE_URL = 'https://passport.miaomc.cn/api/v1'
const DEFAULT_EXPIRES_SECONDS = 30
const DEFAULT_FETCH_TIMEOUT_MS = 10000

const textEncoder = new TextEncoder()

// ─── SDK 契约类型 (与 @miaomc/passport-node-sdk v1.1.0 对齐) ───

export type PassportApiResponse<T = unknown> = {
  status: boolean
  code: number
  message: string
  data: T | null
}

export type OAuthSubjectType = 'user' | 'profile'
export type UserStatus = 'active' | 'inactive' | 'suspended' | 'banned'
export type ProfileStatus = 'active' | 'inactive' | 'suspended' | 'banned'
export type UserGlobalRole = 'member' | 'moderator' | 'staff' | 'owner'
export type PlayerRole = 'member' | 'moderator' | 'staff' | 'owner'
export type OAuthRequireClaimType = 'email' | 'real_id'

export type OAuthTicketGenerateResponse = {
  ticket: string
  redirect_to: string
}

export type OAuthTicketRedeemResponse = {
  introspect_token: string
}

export type IntrospectMetaData = {
  pairwised: boolean
  is_rotate: boolean
  rotated_at: number | null
  created_at: number
  expired_at: number
}

export type RequiredUserBasicData = {
  display_name: string
  email?: string
}

export type RequiredUserProfilePlayer = {
  uuid: string
  name: string
  role: PlayerRole
}

export type RequiredUserProfileItem = {
  status: ProfileStatus
  is_primary: boolean
  player: RequiredUserProfilePlayer
}

export type RequiredUserFullData = {
  status: UserStatus
  display_name: string
  role: UserGlobalRole
  username: string
  email: string
  profiles: RequiredUserProfileItem[]
}

export type RequiredProfileBasicData = {
  player: {
    uuid: string
    name: string
  }
}

export type RequiredProfileFullData = {
  status: ProfileStatus
  is_primary: boolean
  player: RequiredUserProfilePlayer
}

export type IntrospectRequiredData =
  | RequiredUserBasicData
  | RequiredUserFullData
  | RequiredProfileBasicData
  | RequiredProfileFullData
  | null

export type IntrospectData<TRequired extends IntrospectRequiredData = IntrospectRequiredData> = {
  app_id: string
  subject_type: OAuthSubjectType
  subject_id: string
  subject_name: string
  need_rotate: boolean
  meta_data: IntrospectMetaData
  required_data?: TRequired
}

export type OAuthIntrospectRedeemResponse<
  TRequired extends IntrospectRequiredData = IntrospectRequiredData
> = {
  introspect_data: IntrospectData<TRequired>
  required_data: TRequired
}

export type OAuthIntrospectRequireEmailResponse = {
  email: string
}

export type OAuthIntrospectRequireRealIdResponse = {
  real_id: string
}

export type OAuthIntrospectRequireResponseMap = {
  email: OAuthIntrospectRequireEmailResponse
  real_id: OAuthIntrospectRequireRealIdResponse
}

export type OAuthIntrospectRotateResponse = {
  introspect_token: string
}

// ─── 环境变量与签名工具 ───

export function isPassportConfigured(env: Env): boolean {
  return Boolean(env.PASSPORT_APP_ID?.trim() && env.PASSPORT_APP_SECRET?.trim())
}

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let hex = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

const passportHmacKeyCache = new Map<string, Promise<CryptoKey>>()

function getPassportHmacKey(appSecret: string): Promise<CryptoKey> {
  const cached = passportHmacKeyCache.get(appSecret)
  if (cached) return cached

  const keyPromise = crypto.subtle
    .importKey(
      'raw',
      textEncoder.encode(appSecret) as unknown as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    )
    .catch(err => {
      if (passportHmacKeyCache.get(appSecret) === keyPromise) {
        passportHmacKeyCache.delete(appSecret)
      }
      throw err
    })

  if (passportHmacKeyCache.size > 8) passportHmacKeyCache.clear()
  passportHmacKeyCache.set(appSecret, keyPromise)
  return keyPromise
}

/**
 * 计算与 SignatureService.generateSignature 完全一致的 HMAC-SHA256 小写 hex 签名
 * dataToSign = `${appId}:${nonce}:${expiredAt}:${rawBody}`
 */
export async function signPassportPayload(
  appId: string,
  appSecret: string,
  rawBody: string,
  nonce: string,
  expiredAt: number
): Promise<string> {
  const key = await getPassportHmacKey(appSecret)
  const dataToSign = `${appId}:${nonce}:${expiredAt}:${rawBody}`
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    textEncoder.encode(dataToSign) as unknown as BufferSource
  )
  return bufferToHex(sig)
}

// ─── Passport API 客户端 ───

export interface PassportClientConfig {
  appId: string
  appSecret: string
  baseUrl?: string
  timeoutMs?: number
}

export class PassportClient {
  private readonly appId: string
  private readonly appSecret: string
  private readonly baseUrl: string
  private readonly timeoutMs: number

  constructor(config: PassportClientConfig) {
    this.appId = config.appId.trim()
    this.appSecret = config.appSecret.trim()
    this.baseUrl = (config.baseUrl?.trim() || DEFAULT_PASSPORT_BASE_URL).replace(/\/+$/, '')
    this.timeoutMs = config.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  }

  private async sendRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    options?: {
      body?: Record<string, unknown>
      introspectToken?: string
      expiresSeconds?: number
    }
  ): Promise<PassportApiResponse<T>> {
    const cleanPath = path.startsWith('/') ? path : `/${path}`
    const url = `${this.baseUrl}${cleanPath}`
    const nonce = crypto.randomUUID()
    const expiredAt = Math.floor(Date.now() / 1000) + (options?.expiresSeconds ?? DEFAULT_EXPIRES_SECONDS)

    const hasBody = method === 'POST' && options?.body !== undefined
    const rawBody = hasBody ? JSON.stringify(options.body) : ''
    const signature = await signPassportPayload(this.appId, this.appSecret, rawBody, nonce, expiredAt)

    const headers: Record<string, string> = {
      'x-miaomc-app-id': this.appId,
      'x-miaomc-app-nonce': nonce,
      'x-miaomc-signature': signature,
      'x-miaomc-signature-expired-at': String(expiredAt),
      Accept: 'application/json'
    }

    if (hasBody) {
      headers['Content-Type'] = 'application/json'
    }
    if (options?.introspectToken) {
      headers['x-miaomc-introspect'] = options.introspectToken
    }

    const res = await fetchTextWithTimeout(
      url,
      {
        method,
        headers,
        body: hasBody ? rawBody : undefined
      },
      this.timeoutMs
    )

    try {
      const parsed = JSON.parse(res.text) as PassportApiResponse<T>
      if (parsed && typeof parsed === 'object' && typeof parsed.status === 'boolean') {
        return parsed
      }
    } catch {
      // 非 JSON 响应回退为统一错误对象
    }

    return {
      status: false,
      code: res.status || 502,
      message: res.text?.slice(0, 200) || `Passport API HTTP ${res.status}`,
      data: null
    }
  }

  async generateTicket(redirectUrl: string): Promise<PassportApiResponse<OAuthTicketGenerateResponse>> {
    return this.sendRequest<OAuthTicketGenerateResponse>('POST', '/oauth/ticket/generate', {
      body: { redirect_url: redirectUrl }
    })
  }

  async redeemTicket(ticket: string): Promise<PassportApiResponse<OAuthTicketRedeemResponse>> {
    return this.sendRequest<OAuthTicketRedeemResponse>('POST', '/oauth/ticket/redeem', {
      body: { ticket }
    })
  }

  async redeemIntrospect<TRequired extends IntrospectRequiredData = IntrospectRequiredData>(
    introspectToken: string
  ): Promise<PassportApiResponse<OAuthIntrospectRedeemResponse<TRequired>>> {
    return this.sendRequest<OAuthIntrospectRedeemResponse<TRequired>>('GET', '/oauth/introspect/redeem', {
      introspectToken
    })
  }

  async requireIntrospect<TClaim extends OAuthRequireClaimType>(
    required: TClaim,
    introspectToken: string
  ): Promise<PassportApiResponse<OAuthIntrospectRequireResponseMap[TClaim]>> {
    return this.sendRequest<OAuthIntrospectRequireResponseMap[TClaim]>('POST', '/oauth/introspect/require', {
      body: { required },
      introspectToken
    })
  }

  async rotateIntrospect(introspectToken: string): Promise<PassportApiResponse<OAuthIntrospectRotateResponse>> {
    return this.sendRequest<OAuthIntrospectRotateResponse>('GET', '/oauth/introspect/rotate', {
      introspectToken
    })
  }
}

export function createPassportClient(env: Env): PassportClient | null {
  if (!isPassportConfigured(env)) return null
  return new PassportClient({
    appId: env.PASSPORT_APP_ID!,
    appSecret: env.PASSPORT_APP_SECRET!,
    baseUrl: env.PASSPORT_BASE_URL
  })
}

// ─── 白名单解析与身份匹配 ───

export interface PassportIdentity {
  subjectType?: OAuthSubjectType
  subjectId: string
  accountStatus?: string
}

export interface WhitelistCheckResult {
  allowed: boolean
  matchedRule?: string
  reason?: 'whitelist_empty' | 'account_inactive' | 'not_whitelisted'
}

export function parseWhitelistEntries(raw?: string | string[] | null): string[] {
  if (!raw) return []
  const items = Array.isArray(raw) ? raw : String(raw).split(/[,;\r\n]+/)
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of items) {
    const clean = String(item ?? '').trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    result.push(clean)
  }
  return result
}

export function getEffectivePassportWhitelist(
  env: Env,
  settings?: SystemSettings
): {
  envEntries: string[]
  settingsEntries: string[]
  allEntries: string[]
} {
  const envEntries = parseWhitelistEntries(env.PASSPORT_WHITELIST)
  const settingsEntries = parseWhitelistEntries(settings?.passportWhitelist)
  const allEntries = parseWhitelistEntries([...envEntries, ...settingsEntries])
  return { envEntries, settingsEntries, allEntries }
}

/**
 * 纯同步白名单判定 (仅精确匹配 subject_id，可用于登录及每次请求会话校验)
 * 默认 fail-closed：白名单为空时拒绝所有 Passport 用户。
 */
export function isIdentityAllowedByWhitelist(
  identity: PassportIdentity,
  whitelistEntries: string[]
): WhitelistCheckResult {
  if (!whitelistEntries || whitelistEntries.length === 0) {
    return { allowed: false, reason: 'whitelist_empty' }
  }
  if (identity.accountStatus && identity.accountStatus !== 'active') {
    return { allowed: false, reason: 'account_inactive' }
  }

  const subjectId = identity.subjectId?.trim() || ''
  if (!subjectId) {
    return { allowed: false, reason: 'not_whitelisted' }
  }

  for (const rule of whitelistEntries) {
    if (rule === subjectId) {
      return { allowed: true, matchedRule: rule }
    }
  }
  return { allowed: false, reason: 'not_whitelisted' }
}

/**
 * 从 redeemIntrospect 响应提取 subject_id 与账户状态
 */
export function extractPassportIdentity(
  result: OAuthIntrospectRedeemResponse
): PassportIdentity {
  const { introspect_data, required_data } = result
  const identity: PassportIdentity = {
    subjectType: introspect_data.subject_type,
    subjectId: introspect_data.subject_id
  }

  const req = (required_data ?? introspect_data.required_data ?? null) as Record<string, any> | null
  if (req && typeof req === 'object' && typeof req.status === 'string') {
    identity.accountStatus = req.status
  }

  return identity
}

/**
 * 同步评估 Passport introspect 结果是否命中 subject_id 白名单
 */
export function evaluatePassportWhitelist(
  introspectResult: OAuthIntrospectRedeemResponse,
  whitelistEntries: string[]
): WhitelistCheckResult & { identity: PassportIdentity } {
  const identity = extractPassportIdentity(introspectResult)
  const check = isIdentityAllowedByWhitelist(identity, whitelistEntries)
  return { ...check, identity }
}
