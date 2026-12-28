/**
 * 订阅流量统计、报头解析、耗尽判定与多源汇总工具 (前后端共用)
 */

export interface ParsedTrafficRaw {
  upload: number
  download: number
  total: number
  expire?: number
}

export interface TrafficDisplay {
  usedBytes: number
  totalBytes: number
  remainingBytes: number
  usedStr: string
  totalStr: string
  remainingStr: string
  percent: number
  expireDate: string
  isExpired: boolean
  isExhausted: boolean
  raw: ParsedTrafficRaw
}

export interface TrafficEvaluation {
  hasTrafficData: boolean
  isExhausted: boolean
  isExpired: boolean
  shouldDisable: boolean
  reason: 'traffic_exhausted' | 'expired' | null
  remainingBytes: number
  totalBytes: number
}

export function formatBytes(bytes: number, decimals = 2): string {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '0 B'
  const k = 1024
  const dm = decimals < 0 ? 0 : decimals
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  const idx = Math.max(0, Math.min(i, sizes.length - 1))
  return `${parseFloat((bytes / Math.pow(k, idx)).toFixed(dm))} ${sizes[idx]}`
}

/**
 * 解析 subscription-userinfo 报头
 * 样例: upload=1073741824; download=5368709120; total=107374182400; expire=1893456000
 */
export function parseTrafficInfo(
  headerStr: string | null | undefined,
  thresholdMb = 0
): TrafficDisplay | null {
  if (!headerStr || typeof headerStr !== 'string') return null
  try {
    const parts = headerStr.split(';').map(s => s.trim()).filter(Boolean)
    const info: Record<string, number> = {}
    for (const p of parts) {
      const eqIdx = p.indexOf('=')
      if (eqIdx === -1) continue
      const k = p.slice(0, eqIdx).trim().toLowerCase()
      const v = p.slice(eqIdx + 1).trim()
      const num = Number(v)
      if (k && Number.isFinite(num)) {
        info[k] = num
      }
    }

    if (
      info.upload === undefined &&
      info.download === undefined &&
      info.total === undefined &&
      info.expire === undefined
    ) {
      return null
    }

    const upload = Math.max(0, Math.floor(info.upload || 0))
    const download = Math.max(0, Math.floor(info.download || 0))
    const usedBytes = upload + download
    const totalBytes = Math.max(0, Math.floor(info.total || 0))
    const remainingBytes = Math.max(0, totalBytes - usedBytes)

    let expireDate = '无限制'
    let isExpired = false
    if (info.expire && info.expire > 0) {
      const expTime = info.expire > 1e12 ? info.expire : info.expire * 1000
      expireDate = new Date(expTime).toLocaleDateString()
      isExpired = Date.now() > expTime
    }

    const thresholdBytes = Math.max(0, thresholdMb) * 1024 * 1024
    const isExhausted = totalBytes > 0 && remainingBytes <= thresholdBytes
    const percent =
      totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0

    return {
      usedBytes,
      totalBytes,
      remainingBytes,
      usedStr: formatBytes(usedBytes),
      totalStr: formatBytes(totalBytes),
      remainingStr: formatBytes(remainingBytes),
      percent,
      expireDate,
      isExpired,
      isExhausted,
      raw: {
        upload,
        download,
        total: totalBytes,
        expire: info.expire && info.expire > 0 ? Math.floor(info.expire > 1e12 ? info.expire / 1000 : info.expire) : undefined
      }
    }
  } catch {
    return null
  }
}

/**
 * 评估订阅源是否应因流量用尽或过期自动停用
 */
export function evaluateTrafficStatus(
  headerStr: string | null | undefined,
  options: {
    thresholdMb?: number
    disableOnExpired?: boolean
  } = {}
): TrafficEvaluation {
  const { thresholdMb = 0, disableOnExpired = true } = options
  const parsed = parseTrafficInfo(headerStr, thresholdMb)
  if (!parsed) {
    return {
      hasTrafficData: false,
      isExhausted: false,
      isExpired: false,
      shouldDisable: false,
      reason: null,
      remainingBytes: 0,
      totalBytes: 0
    }
  }

  const isExpired = disableOnExpired && parsed.isExpired
  const isExhausted = parsed.isExhausted
  let reason: 'traffic_exhausted' | 'expired' | null = null
  if (isExhausted) {
    reason = 'traffic_exhausted'
  } else if (isExpired) {
    reason = 'expired'
  }

  return {
    hasTrafficData: true,
    isExhausted,
    isExpired: parsed.isExpired,
    shouldDisable: reason !== null,
    reason,
    remainingBytes: parsed.remainingBytes,
    totalBytes: parsed.totalBytes
  }
}

/**
 * 合并多个订阅源的 subscription-userinfo 报头 (求和 upload/download/total，expire 取最晚有效到期时间)
 */
export function aggregateTrafficHeaders(headers: Array<string | null | undefined>): string | null {
  let upload = 0
  let download = 0
  let total = 0
  let maxExpire = 0
  let hasUnlimitedExpire = false
  let validCount = 0

  for (const h of headers) {
    const parsed = parseTrafficInfo(h)
    if (!parsed) continue
    validCount += 1
    upload += parsed.raw.upload
    download += parsed.raw.download
    total += parsed.raw.total
    if (parsed.raw.expire && parsed.raw.expire > 0) {
      if (parsed.raw.expire > maxExpire) {
        maxExpire = parsed.raw.expire
      }
    } else {
      hasUnlimitedExpire = true
    }
  }

  if (validCount === 0) return null

  const parts = [`upload=${upload}`, `download=${download}`, `total=${total}`]
  if (!hasUnlimitedExpire && maxExpire > 0) {
    parts.push(`expire=${maxExpire}`)
  }
  return parts.join('; ')
}

export function formatRelativeTime(timeStr: string | number | null | undefined): string {
  if (!timeStr) return '暂未拉取'
  try {
    const normalized =
      typeof timeStr === 'string' && !timeStr.includes('T') && !timeStr.includes('Z')
        ? `${timeStr.replace(' ', 'T')}Z`
        : timeStr
    const d = new Date(normalized)
    if (isNaN(d.getTime())) return String(timeStr)
    const diffSec = Math.floor((Date.now() - d.getTime()) / 1000)
    if (diffSec < 60) return '刚刚'
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
    return (
      d.toLocaleDateString() +
      ' ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    )
  } catch {
    return String(timeStr)
  }
}
