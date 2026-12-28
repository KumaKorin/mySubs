/**
 * HTTP 请求解析、Origin 计算、带超时 fetch 与代理响应头净化工具
 */
import { Context } from 'hono'
import { AppContext } from '../types/env.js'

export interface ClientInfo {
  clientIp: string
  clientCountry: string
  userAgent: string
}

const HOP_BY_HOP_AND_UNSAFE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie'
])

/**
 * 获取请求客户端信息 (IP, 国家, UA)
 */
export function extractClientInfo(c: Context<AppContext>): ClientInfo {
  const req = c.req.raw
  const cf = (req as unknown as { cf?: { country?: string } }).cf
  const clientIp =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-real-ip') ||
    'Unknown'
  const clientCountry = cf?.country || c.req.header('cf-ipcountry') || 'XX'
  const userAgent = c.req.header('user-agent') || 'Unknown'

  return { clientIp, clientCountry, userAgent }
}

/**
 * 解析当前请求对外展示的 Origin 域名
 */
export function getPublicOrigin(c: Context<AppContext>): string {
  const cdnHeaderName = (c.env.CDN_HEADER_NAME || 'x-cdn-request-host').trim()
  const rawCdn = (c.req.header(cdnHeaderName) || '').trim()
  const url = new URL(c.req.url)

  let proto = c.req.header('x-forwarded-proto') || url.protocol.replace(':', '')
  let host = c.req.header('x-forwarded-host') || c.req.header('host') || url.host

  if (rawCdn) {
    const m = rawCdn.match(/^(https?):\/\/([^/]+)/i)
    if (m) {
      proto = m[1]
      host = m[2]
    } else {
      host = rawCdn
    }
  }

  return `${proto}://${host}`
}

/**
 * 带超时保护的 fetch，避免慢或不可达上游长时间挂起 Worker
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`上游请求超时 (${Math.round(timeoutMs / 1000)}s)`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 过滤逐跳头与编码长度头，避免透传压缩/分块响应头导致客户端解析异常
 */
export function filterProxyResponseHeaders(upstreamHeaders: Headers): Headers {
  const cleaned = new Headers()
  for (const [key, value] of upstreamHeaders.entries()) {
    if (!HOP_BY_HOP_AND_UNSAFE_HEADERS.has(key.toLowerCase())) {
      cleaned.set(key, value)
    }
  }
  return cleaned
}
