/**
 * Cloudflare Worker 环境变量与绑定接口
 */
export interface Env {
  // Cloudflare D1 关系型数据库绑定
  DB: D1Database

  // Cloudflare KV 边缘缓存命名空间绑定 (支持 SUBS_KV 与 my_subs 双命名兼容)
  SUBS_KV?: KVNamespace
  my_subs?: KVNamespace

  // 静态前端资源绑定 (Cloudflare Workers Assets)
  ASSETS?: Fetcher

  // 生产环境安全密钥与配置
  ADMIN_TOKEN?: string
  APP_SECRET?: string
  SECURE_ENTRANCE?: string
  CDN_HEADER_NAME?: string

  // MIAOMC Passport OAuth 配置 (参考 MIAOMC-Server/passport-node-sdk v1.1.0+)
  PASSPORT_APP_ID?: string
  PASSPORT_APP_SECRET?: string
  PASSPORT_BASE_URL?: string
  PASSPORT_CALLBACK_URL?: string
  PASSPORT_WHITELIST?: string
}

/**
 * 当前已认证管理员信息
 */
export interface AuthUser {
  authMethod: 'admin_token' | 'passport'
  subjectId?: string
  subjectType?: string
}

/**
 * Hono App 上下文类型变量绑定
 */
export type AppVariables = {
  sessionId?: string
  entrancePrefix?: string
  authUser?: AuthUser
}

export type AppContext = {
  Bindings: Env
  Variables: AppVariables
}
