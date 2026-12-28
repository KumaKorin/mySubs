/**
 * Cloudflare Worker 后端主入口 (Hono + TypeScript + Scheduled Cron)
 */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { AppContext, Env } from './types/env.js'
import { authMiddleware } from './middlewares/auth.js'
import { subRoute } from './routes/sub.js'
import { customProviderRoute } from './routes/provider.js'
import { ghRoute } from './routes/gh.js'
import { authApi } from './routes/api/auth.js'
import { configApi } from './routes/api/config.js'
import { profilesApi } from './routes/api/profiles.js'
import { providersApi } from './routes/api/providers.js'
import { logsApi } from './routes/api/logs.js'
import { statsApi } from './routes/api/stats.js'
import { runTrafficSweep } from './services/traffic-monitor.js'
import { getPublicOrigin } from './utils/http.js'

/**
 * 规范化 SECURE_ENTRANCE 前缀，将 "/" 归一为 "" 以防产生 //login 等协议相对跳转
 */
export function normalizeEntrancePrefix(raw?: string): string {
  const trimmed = raw?.trim() || ''
  if (!trimmed) return ''
  let prefix = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  prefix = prefix.replace(/\/+$/, '')
  return prefix === '/' ? '' : prefix
}

const app = new Hono<AppContext>()

// 1. 全局中间件
app.use('*', logger())
app.use(
  '*',
  cors({
    // 仅允许同源携带凭证跨域，阻止兄弟子域借助 SameSite=Lax 发起跨源敏感 API 调用
    origin: (origin, c) => {
      if (!origin) return ''
      try {
        const reqOrigin = new URL(c.req.url).origin
        const pubOrigin = getPublicOrigin(c)
        if (origin === reqOrigin || origin === pubOrigin) {
          return origin
        }
      } catch {}
      return ''
    },
    credentials: true
  })
)

app.use('*', async (c, next) => {
  const prefix = normalizeEntrancePrefix(c.env.SECURE_ENTRANCE)
  c.set('entrancePrefix', prefix)
  await next()
})

// 2. 核心订阅分发路由 (公开接口，Token 校验)
app.route('/sub', subRoute)

// 3. 伪装手动节点 / 外部代理中转 / 聚合合并订阅路由
app.route('/provider', customProviderRoute)

// 4. GitHub 规则集加速代理路由
app.route('/gh-proxy', ghRoute)

// 5. 认证相关 API
app.route('/api/auth', authApi)

// 6. 受保护的后台管理 API
const protectedApi = new Hono<AppContext>()
protectedApi.use('*', authMiddleware)
protectedApi.route('/config', configApi)
protectedApi.route('/profiles', profilesApi)
protectedApi.route('/providers', providersApi)
protectedApi.route('/logs', logsApi)
protectedApi.route('/stats', statsApi)

// 兼容老路径
protectedApi.route('/', configApi)

app.route('/api', protectedApi)

// 7. 静态资源与前端 SPA 托管 (Cloudflare Workers Assets)
app.get('*', async (c) => {
  if (c.env.ASSETS) {
    const res = await c.env.ASSETS.fetch(c.req.raw)
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('text/html')) {
      const html = await res.text()
      const prefix = c.get('entrancePrefix') || ''
      const injectedHtml = html.replace(
        '<head>',
        `<head><script>window.__ENTRANCE_PREFIX__ = ${JSON.stringify(prefix)};</script>`
      )
      return new Response(injectedHtml, {
        status: res.status,
        headers: res.headers
      })
    }
    return res
  }
  return c.text('Not Found', 404)
})

// 全局异常捕获
app.onError((err, c) => {
  console.error('Unhandled Worker Error:', err)
  return c.json(
    {
      success: false,
      error: err instanceof Error ? err.message : 'Internal Server Error'
    },
    500
  )
})

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const prefix = normalizeEntrancePrefix(env.SECURE_ENTRANCE)

    if (prefix) {
      if (url.pathname === prefix) {
        return Response.redirect(`${url.origin}${prefix}/${url.search}`, 301)
      }

      if (!url.pathname.startsWith(`${prefix}/`)) {
        return new Response('Hello World', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        })
      }

      const strippedPath = url.pathname.slice(prefix.length) || '/'
      url.pathname = strippedPath
      request = new Request(url.toString(), request)
    }

    return app.fetch(request, env, ctx)
  },

  /**
   * Cloudflare Workers Cron 定时任务：自动巡检流量耗尽/恢复状态，并按保留策略清理过期审计日志
   */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runTrafficSweep(env, {
        onlyAutoEnabled: true,
        triggerSource: 'cron'
      }).catch(err => {
        console.error('Scheduled traffic sweep error:', err)
      })
    )
  }
}
