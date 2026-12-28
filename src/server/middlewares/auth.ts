/**
 * 管理员后台 HMAC Cookie 鉴权中间件 (支持 ADMIN_TOKEN 与 MIAOMC Passport 双模式、白名单实时撤权、防并发轮换竞态与瞬态故障保护)
 */
import { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { decryptAesGcmStrict, encryptAesGcm, hmacVerify } from '../services/crypto.js'
import { getKv, getSystemSettings } from '../services/cache.js'
import {
  createPassportClient,
  evaluatePassportWhitelist,
  getEffectivePassportWhitelist,
  isIdentityAllowedByWhitelist,
  isPassportConfigured,
  OAuthSubjectType,
  PassportIdentity
} from '../services/passport.js'
import { AppContext, AuthUser } from '../types/env.js'

export const COOKIE_NAME = 'auth_session'
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7 // 7 天过期
export const PASSPORT_REVERIFY_INTERVAL_MS = 180_000 // 3 分钟回到 Passport 校验一次

export interface AuthSessionRecord {
  authMethod: 'admin_token' | 'passport'
  createdAt: number
  introspectTokenEncrypted?: string
  introspectExpiresAt?: number
  subjectType?: OAuthSubjectType
  subjectId?: string
  lastVerifiedAt?: number
}

export type SessionVerifyResult =
  | { ok: true; sessionId: string; authUser: AuthUser; sessionIdentity?: PassportIdentity }
  | { ok: false; error: string; statusCode?: 401 | 500 | 503 }

// 同 isolate 内按 sessionId 合并并发 Passport 复核/轮换请求，避免触发 Passport 重复轮换告警与旧 Token 回写覆盖
const inFlightPassportReverify = new Map<string, Promise<SessionVerifyResult>>()

function buildTypedSessionId(kind: 'at' | 'pp', expiresAtSec: number): string {
  return `${kind}_${Math.floor(expiresAtSec)}_${crypto.randomUUID()}`
}

export function createAdminSessionId(ttlSeconds = SESSION_TTL_SECONDS): string {
  return buildTypedSessionId('at', Math.floor(Date.now() / 1000) + ttlSeconds)
}

export function createPassportSessionId(ttlSeconds = SESSION_TTL_SECONDS): string {
  return buildTypedSessionId('pp', Math.floor(Date.now() / 1000) + ttlSeconds)
}

function parseSessionIdMeta(sessionId: string): { kind: 'at' | 'pp' | 'legacy'; expSec?: number } {
  const match = sessionId.match(/^(at|pp)_(\d+)_(.+)$/)
  if (!match) return { kind: 'legacy' }
  const expSec = Number(match[2])
  return {
    kind: match[1] as 'at' | 'pp',
    expSec: Number.isFinite(expSec) ? expSec : undefined
  }
}

export function parseSessionRecord(raw: string): AuthSessionRecord | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AuthSessionRecord>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      authMethod: parsed.authMethod === 'passport' ? 'passport' : 'admin_token',
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
      introspectTokenEncrypted: parsed.introspectTokenEncrypted,
      introspectExpiresAt:
        typeof parsed.introspectExpiresAt === 'number' ? parsed.introspectExpiresAt : undefined,
      subjectType: parsed.subjectType,
      subjectId: parsed.subjectId,
      lastVerifiedAt: typeof parsed.lastVerifiedAt === 'number' ? parsed.lastVerifiedAt : undefined
    }
  } catch {
    return null
  }
}

function toPassportIdentity(session: AuthSessionRecord): PassportIdentity {
  return {
    subjectType: session.subjectType,
    subjectId: session.subjectId || ''
  }
}

function normalizeExpireMs(rawExpire: number | undefined): number | undefined {
  if (!rawExpire || !Number.isFinite(rawExpire) || rawExpire <= 0) return undefined
  return rawExpire > 1e12 ? rawExpire : rawExpire * 1000
}

function isTransientStatusCode(code: number | undefined): boolean {
  if (!code) return false
  return code === 429 || code >= 500
}

async function performPassportReverify(
  c: Context<AppContext>,
  kv: KVNamespace,
  sessionKey: string,
  sessionId: string,
  session: AuthSessionRecord,
  whitelistEntries: string[],
  appSecret: string
): Promise<SessionVerifyResult> {
  const now = Date.now()
  const expiresAtMs = session.createdAt + SESSION_TTL_SECONDS * 1000
  if (expiresAtMs <= now) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Session Expired', statusCode: 401 }
  }

  const client = createPassportClient(c.env)
  if (!client) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Passport client unavailable', statusCode: 401 }
  }

  let introspectToken = await decryptAesGcmStrict(session.introspectTokenEncrypted || '', appSecret)
  if (!introspectToken) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Passport session decryption failed', statusCode: 401 }
  }

  let introspectRes
  try {
    introspectRes = await client.redeemIntrospect(introspectToken)
  } catch {
    // 上游超时或网络波动：保留 KV 会话，返回 503 允许重试
    return { ok: false, error: 'Passport service temporarily unavailable', statusCode: 503 }
  }

  if (!introspectRes.status || !introspectRes.data?.introspect_data) {
    if (isTransientStatusCode(introspectRes.code)) {
      return { ok: false, error: 'Passport service temporarily unavailable', statusCode: 503 }
    }

    // 删除前二次检查 KV：若其他 isolate 已并发完成轮换，则采用新记录而不是误删有效会话
    const latestRaw = await kv.get(sessionKey)
    if (latestRaw) {
      const latest = parseSessionRecord(latestRaw)
      if (
        latest &&
        latest.authMethod === 'passport' &&
        (latest.introspectTokenEncrypted !== session.introspectTokenEncrypted ||
          (latest.lastVerifiedAt || 0) > (session.lastVerifiedAt || 0))
      ) {
        const latestIdentity = toPassportIdentity(latest)
        const latestCheck = isIdentityAllowedByWhitelist(latestIdentity, whitelistEntries)
        if (latestCheck.allowed) {
          return {
            ok: true,
            sessionId,
            authUser: {
              authMethod: 'passport',
              subjectId: latest.subjectId,
              subjectType: latest.subjectType
            },
            sessionIdentity: latestIdentity
          }
        }
      }
    }

    await kv.delete(sessionKey)
    return { ok: false, error: 'Passport session revoked or expired', statusCode: 401 }
  }

  const expectedAppId = c.env.PASSPORT_APP_ID?.trim()
  if (expectedAppId && introspectRes.data.introspect_data.app_id !== expectedAppId) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Passport app_id mismatch', statusCode: 401 }
  }

  const evalRes = evaluatePassportWhitelist(introspectRes.data, whitelistEntries)
  if (!evalRes.allowed) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'User no longer allowed by whitelist', statusCode: 401 }
  }

  let rotated = false
  if (introspectRes.data.introspect_data.need_rotate) {
    try {
      const rotateRes = await client.rotateIntrospect(introspectToken)
      if (rotateRes.status && rotateRes.data?.introspect_token) {
        introspectToken = rotateRes.data.introspect_token
        rotated = true
      }
    } catch {
      // 轮换请求网络失败时暂保留旧 token，若已被其他 isolate 轮换则下方 CAS 检查会保留新 token
    }
  }

  const encryptedNextToken = await encryptAesGcm(introspectToken, appSecret)
  const introspectExpiresAt = rotated
    ? undefined
    : normalizeExpireMs(introspectRes.data.introspect_data.meta_data?.expired_at)

  // 写入前二次读取 KV，避免跨 isolate 并发时用旧 Token 覆盖另一 isolate 刚轮换的新 Token
  const currentRaw = await kv.get(sessionKey)
  if (!currentRaw) {
    return { ok: false, error: 'Session Expired', statusCode: 401 }
  }
  const currentRecord = parseSessionRecord(currentRaw)
  if (
    currentRecord &&
    currentRecord.authMethod === 'passport' &&
    currentRecord.introspectTokenEncrypted !== session.introspectTokenEncrypted
  ) {
    const currentIdentity = toPassportIdentity(currentRecord)
    const currentCheck = isIdentityAllowedByWhitelist(currentIdentity, whitelistEntries)
    if (!currentCheck.allowed) {
      await kv.delete(sessionKey)
      return { ok: false, error: 'User removed from whitelist', statusCode: 401 }
    }
    return {
      ok: true,
      sessionId,
      authUser: {
        authMethod: 'passport',
        subjectId: currentRecord.subjectId,
        subjectType: currentRecord.subjectType
      },
      sessionIdentity: currentIdentity
    }
  }

  const nextRecord: AuthSessionRecord = {
    authMethod: 'passport',
    createdAt: session.createdAt,
    introspectTokenEncrypted: encryptedNextToken,
    introspectExpiresAt,
    subjectType: evalRes.identity.subjectType,
    subjectId: evalRes.identity.subjectId,
    lastVerifiedAt: now
  }

  const remainingTtl = Math.max(60, Math.floor((expiresAtMs - now) / 1000))
  await kv.put(sessionKey, JSON.stringify(nextRecord), { expirationTtl: remainingTtl })

  return {
    ok: true,
    sessionId,
    authUser: {
      authMethod: 'passport',
      subjectId: nextRecord.subjectId,
      subjectType: nextRecord.subjectType
    },
    sessionIdentity: toPassportIdentity(nextRecord)
  }
}

export async function verifyAuthSession(c: Context<AppContext>): Promise<SessionVerifyResult> {
  const appSecret = c.env.APP_SECRET?.trim() || ''
  if (!appSecret) {
    return { ok: false, error: 'APP_SECRET is not configured', statusCode: 500 }
  }

  const cookieVal = getCookie(c, COOKIE_NAME)
  if (!cookieVal || !cookieVal.includes('.')) {
    return { ok: false, error: 'Unauthorized', statusCode: 401 }
  }

  const dotIdx = cookieVal.indexOf('.')
  const sessionId = cookieVal.slice(0, dotIdx)
  const signature = cookieVal.slice(dotIdx + 1)
  if (!sessionId || !signature) {
    return { ok: false, error: 'Unauthorized', statusCode: 401 }
  }

  const isValidSig = await hmacVerify(sessionId, signature, appSecret)
  if (!isValidSig) {
    return { ok: false, error: 'Invalid Session Signature', statusCode: 401 }
  }

  const sidMeta = parseSessionIdMeta(sessionId)
  const kv = getKv(c.env)
  if (!kv) {
    // 无 KV 绑定时绝不允许 Passport 会话或永不过期的旧版 Cookie 放行
    if (sidMeta.kind !== 'at' || !sidMeta.expSec || sidMeta.expSec * 1000 <= Date.now()) {
      return { ok: false, error: 'Session Expired or KV Required', statusCode: 401 }
    }
    return {
      ok: true,
      sessionId,
      authUser: { authMethod: 'admin_token' }
    }
  }

  const sessionKey = `session:${sessionId}`
  const rawSession = await kv.get(sessionKey)
  if (!rawSession) {
    return { ok: false, error: 'Session Expired', statusCode: 401 }
  }

  const session = parseSessionRecord(rawSession)
  if (!session) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Invalid Session Data', statusCode: 401 }
  }

  if (session.authMethod !== 'passport') {
    if (session.createdAt + SESSION_TTL_SECONDS * 1000 <= Date.now()) {
      await kv.delete(sessionKey)
      return { ok: false, error: 'Session Expired', statusCode: 401 }
    }
    return {
      ok: true,
      sessionId,
      authUser: { authMethod: 'admin_token' }
    }
  }

  // Passport 会话实时校验：配置开关、白名单即时撤权与定期回到 Passport 核验/轮换 Token
  if (!isPassportConfigured(c.env) || !session.introspectTokenEncrypted || !session.subjectId) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Passport session invalid', statusCode: 401 }
  }

  const settings = await getSystemSettings(c.env)
  if (settings.passportLoginEnabled === false) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'Passport login is disabled', statusCode: 401 }
  }

  const whitelist = getEffectivePassportWhitelist(c.env, settings)
  const cachedIdentity = toPassportIdentity(session)

  const immediateCheck = isIdentityAllowedByWhitelist(cachedIdentity, whitelist.allEntries)
  if (!immediateCheck.allowed) {
    await kv.delete(sessionKey)
    return { ok: false, error: 'User removed from whitelist', statusCode: 401 }
  }

  const now = Date.now()
  const needsReverify =
    now - (session.lastVerifiedAt || 0) >= PASSPORT_REVERIFY_INTERVAL_MS ||
    Boolean(session.introspectExpiresAt && now >= session.introspectExpiresAt)

  if (needsReverify) {
    const existingInFlight = inFlightPassportReverify.get(sessionId)
    if (existingInFlight) {
      return await existingInFlight
    }

    const promise = performPassportReverify(
      c,
      kv,
      sessionKey,
      sessionId,
      session,
      whitelist.allEntries,
      appSecret
    ).finally(() => {
      if (inFlightPassportReverify.get(sessionId) === promise) {
        inFlightPassportReverify.delete(sessionId)
      }
    })
    inFlightPassportReverify.set(sessionId, promise)
    return await promise
  }

  return {
    ok: true,
    sessionId,
    authUser: {
      authMethod: 'passport',
      subjectId: session.subjectId,
      subjectType: session.subjectType
    },
    sessionIdentity: cachedIdentity
  }
}

export const authMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const result = await verifyAuthSession(c)
  if (!result.ok) {
    return c.json({ success: false, error: result.error }, result.statusCode || 401)
  }

  c.set('sessionId', result.sessionId)
  c.set('authUser', result.authUser)
  return await next()
}
