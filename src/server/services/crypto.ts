/**
 * Web Crypto AES-256-GCM 与 HMAC-SHA256 密码学工具服务 (带密钥派生内存缓存)
 */

const aesKeyCache = new Map<string, Promise<CryptoKey>>()
const hmacKeyCache = new Map<string, Promise<CryptoKey>>()
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function strToU8(str: string): Uint8Array {
  return textEncoder.encode(str)
}

function u8ToStr(u8: Uint8Array): string {
  return textDecoder.decode(u8)
}

function bufferToBase64(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)))
  }
  return btoa(chunks.join(''))
}

function base64ToBuffer(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function getAesKey(rawSecret: string): Promise<CryptoKey> {
  const cached = aesKeyCache.get(rawSecret)
  if (cached) return cached

  const keyPromise = (async () => {
    const hashBuffer = await crypto.subtle.digest('SHA-256', strToU8(rawSecret) as unknown as BufferSource)
    return crypto.subtle.importKey('raw', hashBuffer, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  })().catch(err => {
    if (aesKeyCache.get(rawSecret) === keyPromise) {
      aesKeyCache.delete(rawSecret)
    }
    throw err
  })

  if (aesKeyCache.size > 8) aesKeyCache.clear()
  aesKeyCache.set(rawSecret, keyPromise)
  return keyPromise
}

function getHmacKey(rawSecret: string): Promise<CryptoKey> {
  const cached = hmacKeyCache.get(rawSecret)
  if (cached) return cached

  const keyPromise = crypto.subtle
    .importKey(
      'raw',
      strToU8(rawSecret) as unknown as BufferSource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    )
    .catch(err => {
      if (hmacKeyCache.get(rawSecret) === keyPromise) {
        hmacKeyCache.delete(rawSecret)
      }
      throw err
    })

  if (hmacKeyCache.size > 8) hmacKeyCache.clear()
  hmacKeyCache.set(rawSecret, keyPromise)
  return keyPromise
}

/**
 * AES-256-GCM 对称加密
 */
export async function encryptAesGcm(plainText: string, secretKey: string): Promise<string> {
  if (!secretKey) return plainText
  if (typeof plainText !== 'string') {
    plainText = JSON.stringify(plainText)
  }
  const key = await getAesKey(secretKey)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    key,
    strToU8(plainText) as unknown as BufferSource
  )

  return `${bufferToBase64(iv)}:${bufferToBase64(encrypted)}`
}

/**
 * AES-256-GCM 对称解密
 */
export async function decryptAesGcm(encryptedString: string, secretKey: string): Promise<string> {
  if (!secretKey) return encryptedString
  if (!encryptedString || !encryptedString.includes(':')) {
    return encryptedString
  }
  try {
    const colonIdx = encryptedString.indexOf(':')
    const ivBase64 = encryptedString.slice(0, colonIdx)
    const dataBase64 = encryptedString.slice(colonIdx + 1)
    const iv = base64ToBuffer(ivBase64)
    const data = base64ToBuffer(dataBase64)
    const key = await getAesKey(secretKey)

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      key,
      data as unknown as BufferSource
    )

    return u8ToStr(new Uint8Array(decrypted))
  } catch {
    return encryptedString
  }
}

/**
 * AES-256-GCM 严格对称解密 (密钥为空、格式非法或解密失败时返回 null，绝不返回原始密文)
 */
export async function decryptAesGcmStrict(
  encryptedString: string,
  secretKey: string
): Promise<string | null> {
  if (!secretKey || !secretKey.trim()) return null
  if (!encryptedString || !encryptedString.includes(':')) {
    return null
  }
  try {
    const colonIdx = encryptedString.indexOf(':')
    const ivBase64 = encryptedString.slice(0, colonIdx)
    const dataBase64 = encryptedString.slice(colonIdx + 1)
    if (!ivBase64 || !dataBase64) return null
    const iv = base64ToBuffer(ivBase64)
    const data = base64ToBuffer(dataBase64)
    const key = await getAesKey(secretKey)

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      key,
      data as unknown as BufferSource
    )

    return u8ToStr(new Uint8Array(decrypted))
  } catch {
    return null
  }
}

/**
 * HMAC-SHA256 数据签名
 */
export async function hmacSign(message: string, secretKey: string): Promise<string> {
  if (!secretKey || !secretKey.trim()) {
    throw new Error('APP_SECRET is not configured')
  }
  const key = await getHmacKey(secretKey)
  const signature = await crypto.subtle.sign('HMAC', key, strToU8(message) as unknown as BufferSource)
  return bufferToBase64(signature)
}

/**
 * HMAC-SHA256 签名验证 (常数时间比对)
 */
export async function hmacVerify(message: string, signatureBase64: string, secretKey: string): Promise<boolean> {
  if (!secretKey || !secretKey.trim() || !signatureBase64) return false
  try {
    const expectedSig = await hmacSign(message, secretKey)
    return timingSafeEqual(expectedSig, signatureBase64)
  } catch {
    return false
  }
}

/**
 * 生成安全的随机十六进制 Token
 */
export function generateRandomHexToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * 常数时间字符串比对
 */
export function timingSafeEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  let diff = a.length ^ b.length
  const maxLen = Math.max(a.length, b.length)
  for (let i = 0; i < maxLen; i++) {
    const charA = i < a.length ? a.charCodeAt(i) : 0
    const charB = i < b.length ? b.charCodeAt(i) : 0
    diff |= charA ^ charB
  }
  return diff === 0
}
