/**
 * 身份认证 API 控制器 (/api/auth) — 支持 ADMIN_TOKEN 与 MIAOMC Passport OAuth + 白名单
 */
import { Context, Hono } from 'hono'
import { setCookie, deleteCookie, getCookie } from 'hono/cookie'
import { AppContext } from '../../types/env.js'
import { encryptAesGcm, hmacSign, hmacVerify, timingSafeEqual } from '../../services/crypto.js'
import { getKv, getSystemSettings } from '../../services/cache.js'
import {
  createPassportClient,
  evaluatePassportWhitelist,
  getEffectivePassportWhitelist,
  isPassportConfigured
} from '../../services/passport.js'
import { logRequest } from '../../db/queries.js'
import { extractClientInfo, getPublicOrigin } from '../../utils/http.js'
import {
  AuthSessionRecord,
  COOKIE_NAME,
  createAdminSessionId,
  createPassportSessionId,
  SESSION_TTL_SECONDS,
  verifyAuthSession
} from '../../middlewares/auth.js'

const OAUTH_TICKET_COOKIE = 'passport_oauth_ticket'
const OAUTH_TICKET_TTL_SECONDS = 600
const PASSPORT_NOTICE_COOKIE = 'passport_login_notice'
const PASSPORT_NOTICE_TTL_SECONDS = 120

export type PassportNoticeCode =
  | 'disabled'
  | 'config_error'
  | 'oauth_failed'
  | 'csrf_failed'
  | 'whitelist_empty'
  | 'account_inactive'
  | 'not_whitelisted'

interface PassportNoticePayload {
  code: PassportNoticeCode
  subjectId?: string
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const authApi = new Hono<AppContext>()

function isHttpsRequest(url: string, forwardedProto?: string): boolean {
  return url.startsWith('https://') || forwardedProto === 'https'
}

function getAuthCookiePath(prefix: string): string {
  return prefix ? `${prefix}/` : '/'
}

function resolveCallbackUrl(c: Context<AppContext>): string {
  const prefix = c.get('entrancePrefix') || ''
  const publicOrigin = getPublicOrigin(c)
  return (
    c.env.PASSPORT_CALLBACK_URL?.trim() || `${publicOrigin}${prefix}/api/auth/passport/callback`
  )
}

function resolveTicketCookiePath(c: Context<AppContext>, callbackUrl?: string): string {
  const prefix = c.get('entrancePrefix') || ''
  const fallback = `${prefix}/api/auth/passport/callback`
  if (!callbackUrl) return fallback
  try {
    return new URL(callbackUrl).pathname || fallback
  } catch {
    return fallback
  }
}

function isAllowedRedirectUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'https:') return true
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function toBase64Url(str: string): string {
  const bytes = textEncoder.encode(str)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(input: string): string | null {
  try {
    const base64 = input.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return textDecoder.decode(bytes)
  } catch {
    return null
  }
}

async function setSignedPassportNotice(
  c: Context<AppContext>,
  payload: PassportNoticePayload
): Promise<void> {
  const appSecret = c.env.APP_SECRET?.trim()
  if (!appSecret) return
  const prefix = c.get('entrancePrefix') || ''
  const isHttps = isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto'))
  const encoded = toBase64Url(JSON.stringify(payload))
  const sig = await hmacSign(encoded, appSecret)
  setCookie(c, PASSPORT_NOTICE_COOKIE, `${encoded}.${sig}`, {
    path: getAuthCookiePath(prefix),
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax',
    maxAge: PASSPORT_NOTICE_TTL_SECONDS
  })
}

async function consumeSignedPassportNotice(
  c: Context<AppContext>
): Promise<PassportNoticePayload | null> {
  const raw = getCookie(c, PASSPORT_NOTICE_COOKIE)
  if (!raw) return null

  const prefix = c.get('entrancePrefix') || ''
  const isHttps = isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto'))
  deleteCookie(c, PASSPORT_NOTICE_COOKIE, {
    path: getAuthCookiePath(prefix),
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax'
  })

  const appSecret = c.env.APP_SECRET?.trim()
  if (!appSecret || !raw.includes('.')) return null
  const dotIdx = raw.indexOf('.')
  const encoded = raw.slice(0, dotIdx)
  const sig = raw.slice(dotIdx + 1)
  if (!(await hmacVerify(encoded, sig, appSecret))) return null
  const json = fromBase64Url(encoded)
  if (!json) return null
  try {
    const parsed = JSON.parse(json) as PassportNoticePayload
    if (!parsed || typeof parsed.code !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

function buildLoginCodeRedirect(prefix: string, code: PassportNoticeCode): string {
  return `${prefix}/login?passport_code=${encodeURIComponent(code)}`
}

/**
 * 查询当前可用的登录方式，并一次性读取并清除服务端签名的 Passport 失败通知 Cookie
 */
authApi.get('/methods', async (c) => {
  const [settings, passportNotice] = await Promise.all([
    getSystemSettings(c.env),
    consumeSignedPassportNotice(c)
  ])
  const hasAppSecret = Boolean(c.env.APP_SECRET?.trim())
  const adminTokenEnabled = Boolean(c.env.ADMIN_TOKEN?.trim()) && hasAppSecret
  const passportEnabled =
    isPassportConfigured(c.env) &&
    Boolean(getKv(c.env)) &&
    hasAppSecret &&
    settings.passportLoginEnabled !== false

  return c.json({
    success: true,
    data: {
      adminTokenEnabled,
      passportEnabled,
      ...(passportNotice ? { passportNotice } : {})
    }
  })
})

/**
 * ADMIN_TOKEN 登录
 */
authApi.post('/login', async (c) => {
  const startTime = Date.now()
  const { clientIp, clientCountry, userAgent } = extractClientInfo(c)

  if (!c.env.ADMIN_TOKEN?.trim()) {
    return c.json({ success: false, error: 'Admin token login is disabled' }, 403)
  }

  const appSecret = c.env.APP_SECRET?.trim()
  if (!appSecret) {
    return c.json({ success: false, error: 'APP_SECRET is not configured' }, 500)
  }

  const body = (await c.req.json().catch(() => ({}))) as { token?: string }
  const tokenInput = body.token || ''

  if (!timingSafeEqual(tokenInput, c.env.ADMIN_TOKEN)) {
    c.executionCtx?.waitUntil(
      logRequest(c.env.DB, {
        request_type: 'auth',
        target_name: 'ADMIN_TOKEN',
        client_ip: clientIp,
        client_country: clientCountry,
        user_agent: userAgent,
        status_code: 401,
        duration_ms: Date.now() - startTime,
        error_message: 'ADMIN_TOKEN 验证失败'
      })
    )
    return c.json({ success: false, error: 'Invalid admin token' }, 401)
  }

  const sessionId = createAdminSessionId(SESSION_TTL_SECONDS)
  const signature = await hmacSign(sessionId, appSecret)
  const signedCookieValue = `${sessionId}.${signature}`
  const kv = getKv(c.env)

  if (kv) {
    const record: AuthSessionRecord = {
      authMethod: 'admin_token',
      createdAt: Date.now()
    }
    await kv.put(`session:${sessionId}`, JSON.stringify(record), {
      expirationTtl: SESSION_TTL_SECONDS
    })
  }

  const prefix = c.get('entrancePrefix') || ''
  const isHttps = isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto'))
  setCookie(c, COOKIE_NAME, signedCookieValue, {
    path: getAuthCookiePath(prefix),
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax',
    maxAge: SESSION_TTL_SECONDS
  })

  c.executionCtx?.waitUntil(
    logRequest(c.env.DB, {
      request_type: 'auth',
      target_name: 'ADMIN_TOKEN',
      client_ip: clientIp,
      client_country: clientCountry,
      user_agent: userAgent,
      status_code: 200,
      duration_ms: Date.now() - startTime
    })
  )

  return c.json({ success: true })
})

/**
 * 发起 MIAOMC Passport OAuth 登录 (generateTicket -> 设置 CSRF Cookie -> 302 跳转授权页)
 */
authApi.get('/passport/login', async (c) => {
  const prefix = c.get('entrancePrefix') || ''
  const appSecret = c.env.APP_SECRET?.trim()
  const kv = getKv(c.env)
  if (!appSecret || !kv) {
    return c.redirect(buildLoginCodeRedirect(prefix, 'config_error'), 302)
  }

  const settings = await getSystemSettings(c.env)
  if (!isPassportConfigured(c.env) || settings.passportLoginEnabled === false) {
    await setSignedPassportNotice(c, { code: 'disabled' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'disabled'), 302)
  }

  const client = createPassportClient(c.env)
  if (!client) {
    await setSignedPassportNotice(c, { code: 'config_error' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'config_error'), 302)
  }

  const callbackUrl = resolveCallbackUrl(c)

  try {
    const ticketRes = await client.generateTicket(callbackUrl)
    if (
      !ticketRes.status ||
      !ticketRes.data?.ticket ||
      !ticketRes.data?.redirect_to ||
      !isAllowedRedirectUrl(ticketRes.data.redirect_to)
    ) {
      await setSignedPassportNotice(c, { code: 'oauth_failed' })
      return c.redirect(buildLoginCodeRedirect(prefix, 'oauth_failed'), 302)
    }

    const ticket = ticketRes.data.ticket
    const ticketSig = await hmacSign(ticket, appSecret)
    const isHttps = isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto'))

    setCookie(c, OAUTH_TICKET_COOKIE, `${ticket}.${ticketSig}`, {
      path: resolveTicketCookiePath(c, callbackUrl),
      httpOnly: true,
      secure: isHttps,
      sameSite: 'Lax',
      maxAge: OAUTH_TICKET_TTL_SECONDS
    })

    return c.redirect(ticketRes.data.redirect_to, 302)
  } catch {
    await setSignedPassportNotice(c, { code: 'oauth_failed' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'oauth_failed'), 302)
  }
})

/**
 * MIAOMC Passport OAuth 回调 (验证 CSRF Cookie -> redeemTicket -> redeemIntrospect -> 白名单校验)
 */
authApi.get('/passport/callback', async (c) => {
  const startTime = Date.now()
  const prefix = c.get('entrancePrefix') || ''
  const { clientIp, clientCountry, userAgent } = extractClientInfo(c)
  const isHttps = isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto'))
  const callbackUrl = resolveCallbackUrl(c)
  const ticketCookiePath = resolveTicketCookiePath(c, callbackUrl)

  const ticket = c.req.query('passport-ticket')?.trim() || ''
  const cookieRaw = getCookie(c, OAUTH_TICKET_COOKIE) || ''

  // 立即消费并清理一次性 OAuth Ticket Cookie，防重放
  deleteCookie(c, OAUTH_TICKET_COOKIE, {
    path: ticketCookiePath,
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax'
  })

  const appSecret = c.env.APP_SECRET?.trim()
  const kv = getKv(c.env)
  if (!appSecret || !kv) {
    return c.redirect(buildLoginCodeRedirect(prefix, 'config_error'), 302)
  }

  if (!ticket || !cookieRaw.includes('.')) {
    await setSignedPassportNotice(c, { code: 'csrf_failed' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'csrf_failed'), 302)
  }

  const dotIdx = cookieRaw.indexOf('.')
  const cookieTicket = cookieRaw.slice(0, dotIdx)
  const cookieSig = cookieRaw.slice(dotIdx + 1)
  const isValidTicketSig = await hmacVerify(cookieTicket, cookieSig, appSecret)
  if (!isValidTicketSig || !timingSafeEqual(cookieTicket, ticket)) {
    c.executionCtx?.waitUntil(
      logRequest(c.env.DB, {
        request_type: 'auth',
        target_name: 'Passport',
        client_ip: clientIp,
        client_country: clientCountry,
        user_agent: userAgent,
        status_code: 403,
        duration_ms: Date.now() - startTime,
        error_message: 'Passport CSRF Ticket 校验失败'
      })
    )
    await setSignedPassportNotice(c, { code: 'csrf_failed' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'csrf_failed'), 302)
  }

  const settings = await getSystemSettings(c.env)
  if (!isPassportConfigured(c.env) || settings.passportLoginEnabled === false) {
    await setSignedPassportNotice(c, { code: 'disabled' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'disabled'), 302)
  }

  const client = createPassportClient(c.env)
  if (!client) {
    await setSignedPassportNotice(c, { code: 'config_error' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'config_error'), 302)
  }

  try {
    const redeemRes = await client.redeemTicket(ticket)
    if (!redeemRes.status || !redeemRes.data?.introspect_token) {
      await setSignedPassportNotice(c, { code: 'oauth_failed' })
      return c.redirect(buildLoginCodeRedirect(prefix, 'oauth_failed'), 302)
    }

    const introspectToken = redeemRes.data.introspect_token
    const introspectRes = await client.redeemIntrospect(introspectToken)
    if (!introspectRes.status || !introspectRes.data?.introspect_data) {
      await setSignedPassportNotice(c, { code: 'oauth_failed' })
      return c.redirect(buildLoginCodeRedirect(prefix, 'oauth_failed'), 302)
    }

    const expectedAppId = c.env.PASSPORT_APP_ID?.trim()
    if (expectedAppId && introspectRes.data.introspect_data.app_id !== expectedAppId) {
      await setSignedPassportNotice(c, { code: 'oauth_failed' })
      return c.redirect(buildLoginCodeRedirect(prefix, 'oauth_failed'), 302)
    }

    const whitelist = getEffectivePassportWhitelist(c.env, settings)
    const evalRes = evaluatePassportWhitelist(introspectRes.data, whitelist.allEntries)

    if (!evalRes.allowed) {
      const code: PassportNoticeCode =
        evalRes.reason === 'whitelist_empty'
          ? 'whitelist_empty'
          : evalRes.reason === 'account_inactive'
          ? 'account_inactive'
          : 'not_whitelisted'

      c.executionCtx?.waitUntil(
        logRequest(c.env.DB, {
          request_type: 'auth',
          target_id: evalRes.identity.subjectId,
          target_name: `Passport:${evalRes.identity.subjectId}`,
          client_ip: clientIp,
          client_country: clientCountry,
          user_agent: userAgent,
          status_code: 403,
          duration_ms: Date.now() - startTime,
          error_message: `Passport 登录被拒绝 (${evalRes.reason})`
        })
      )

      await setSignedPassportNotice(c, {
        code,
        subjectId: evalRes.identity.subjectId
      })

      return c.redirect(buildLoginCodeRedirect(prefix, code), 302)
    }

    const sessionId = createPassportSessionId(SESSION_TTL_SECONDS)
    const signature = await hmacSign(sessionId, appSecret)
    const signedCookieValue = `${sessionId}.${signature}`
    const now = Date.now()
    const rawExp = introspectRes.data.introspect_data.meta_data?.expired_at
    const introspectExpiresAt =
      rawExp && Number.isFinite(rawExp) && rawExp > 0
        ? rawExp > 1e12
          ? rawExp
          : rawExp * 1000
        : undefined

    const record: AuthSessionRecord = {
      authMethod: 'passport',
      createdAt: now,
      introspectTokenEncrypted: await encryptAesGcm(introspectToken, appSecret),
      introspectExpiresAt,
      subjectType: evalRes.identity.subjectType,
      subjectId: evalRes.identity.subjectId,
      lastVerifiedAt: now
    }
    await kv.put(`session:${sessionId}`, JSON.stringify(record), {
      expirationTtl: SESSION_TTL_SECONDS
    })

    setCookie(c, COOKIE_NAME, signedCookieValue, {
      path: getAuthCookiePath(prefix),
      httpOnly: true,
      secure: isHttps,
      sameSite: 'Lax',
      maxAge: SESSION_TTL_SECONDS
    })

    c.executionCtx?.waitUntil(
      logRequest(c.env.DB, {
        request_type: 'auth',
        target_id: evalRes.identity.subjectId,
        target_name: `Passport:${evalRes.identity.subjectId}`,
        client_ip: clientIp,
        client_country: clientCountry,
        user_agent: userAgent,
        status_code: 200,
        duration_ms: Date.now() - startTime,
        user_info: evalRes.matchedRule ? `whitelist=${evalRes.matchedRule}` : undefined
      })
    )

    return c.redirect(`${prefix}/profiles`, 302)
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Passport 登录处理异常'
    c.executionCtx?.waitUntil(
      logRequest(c.env.DB, {
        request_type: 'auth',
        target_name: 'Passport',
        client_ip: clientIp,
        client_country: clientCountry,
        user_agent: userAgent,
        status_code: 502,
        duration_ms: Date.now() - startTime,
        error_message: msg
      })
    )
    await setSignedPassportNotice(c, { code: 'oauth_failed' })
    return c.redirect(buildLoginCodeRedirect(prefix, 'oauth_failed'), 302)
  }
})

/**
 * 登出 (仅在签名校验通过后才删除 KV 会话，防止未鉴权请求消耗 KV 删除配额)
 */
authApi.post('/logout', async (c) => {
  const cookieVal = getCookie(c, COOKIE_NAME)
  const kv = getKv(c.env)
  const appSecret = c.env.APP_SECRET?.trim() || ''

  if (kv && appSecret && cookieVal && cookieVal.includes('.')) {
    const dotIdx = cookieVal.indexOf('.')
    const sessionId = cookieVal.slice(0, dotIdx)
    const signature = cookieVal.slice(dotIdx + 1)
    if (sessionId && signature && (await hmacVerify(sessionId, signature, appSecret))) {
      await kv.delete(`session:${sessionId}`)
    }
  }

  const prefix = c.get('entrancePrefix') || ''
  const isHttps = isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto'))
  deleteCookie(c, COOKIE_NAME, {
    path: getAuthCookiePath(prefix),
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax'
  })

  return c.json({ success: true })
})

/**
 * 检查当前登录状态
 */
authApi.get('/me', async (c) => {
  const result = await verifyAuthSession(c)
  if (!result.ok) {
    if (result.statusCode && result.statusCode >= 500) {
      return c.json({ authenticated: false, error: result.error }, result.statusCode)
    }
    return c.json({ authenticated: false })
  }

  return c.json({
    authenticated: true,
    authMethod: result.authUser.authMethod,
    user: result.authUser
  })
})
