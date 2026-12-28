import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../../components/common/Icon'
import { Button } from '../../components/common/Button'
import { Input } from '../../components/common/Input'
import { apiRequest, getEntrancePrefix } from '../../services/api'
import { useToast } from '../../components/common/Toast'

interface PassportNotice {
  code: string
  subjectId?: string
}

interface AuthMethods {
  adminTokenEnabled: boolean
  passportEnabled: boolean
  passportNotice?: PassportNotice
}

const PASSPORT_ERROR_MESSAGES: Record<string, string> = {
  disabled: 'Passport 登录未配置或已禁用',
  config_error: '服务端 Passport 配置不完整（请检查 APP_SECRET、SUBS_KV 与 Passport 密钥）',
  oauth_failed: 'Passport 授权验证失败，请稍后重试',
  csrf_failed: '授权回调校验失败或已过期，请重新发起登录',
  whitelist_empty:
    '尚未配置管理员白名单，请先通过环境变量 PASSPORT_WHITELIST 或使用 ADMIN_TOKEN 登录后在系统设置中添加',
  account_inactive: '该 Passport 账号当前状态不可用',
  not_whitelisted: '该 Passport 账号不在管理员白名单内，无权访问控制台'
}

export const LoginPage: React.FC = () => {
  const [token, setToken] = useState('')
  const [loading, setLoading] = useState(false)
  const [methodsLoading, setMethodsLoading] = useState(true)
  const [methods, setMethods] = useState<AuthMethods>({
    adminTokenEnabled: false,
    passportEnabled: false
  })
  const [passportError, setPassportError] = useState<string | null>(null)
  const [rejectedSubjectId, setRejectedSubjectId] = useState<string | null>(null)
  const [showFallbackLogin, setShowFallbackLogin] = useState(false)
  const navigate = useNavigate()
  const { success, error } = useToast()

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const codeParam = params.get('passport_code')
    if (codeParam && Object.prototype.hasOwnProperty.call(PASSPORT_ERROR_MESSAGES, codeParam)) {
      setPassportError(PASSPORT_ERROR_MESSAGES[codeParam])
    }
    if (codeParam || params.has('passport_error') || params.has('passport_subject_id') || params.has('passport_subject_name')) {
      params.delete('passport_code')
      params.delete('passport_error')
      params.delete('passport_subject_id')
      params.delete('passport_subject_name')
      const nextSearch = params.toString()
      const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
      window.history.replaceState({}, '', cleanUrl)
    }

    let cancelled = false
    apiRequest<AuthMethods>('/api/auth/methods')
      .then(res => {
        if (cancelled) return
        if (res.success && res.data) {
          setMethods({
            adminTokenEnabled: Boolean(res.data.adminTokenEnabled),
            passportEnabled: Boolean(res.data.passportEnabled)
          })
          // 仅信任服务端签名的 HttpOnly Notice Cookie 内容展示被拒账号标识，防 URL 社工伪造
          const notice = res.data.passportNotice
          if (notice && typeof notice.code === 'string') {
            if (Object.prototype.hasOwnProperty.call(PASSPORT_ERROR_MESSAGES, notice.code)) {
              setPassportError(PASSPORT_ERROR_MESSAGES[notice.code])
            }
            if (notice.subjectId) setRejectedSubjectId(notice.subjectId)
          }
        } else {
          error(res.error || '获取登录方式失败，请刷新重试')
        }
      })
      .finally(() => {
        if (!cancelled) setMethodsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [error])

  const handleCopy = async (label: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val)
      success(`已复制${label}`)
    } catch {
      error(`复制${label}失败，请手动复制`)
    }
  }

  const handlePassportLogin = () => {
    window.location.href = `${getEntrancePrefix()}/api/auth/passport/login`
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!token.trim()) return

    setLoading(true)
    try {
      const res = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim() })
      })

      if (res.success) {
        success('登录成功，正在进入控制台...')
        setTimeout(() => {
          navigate('/profiles')
        }, 300)
      } else {
        error(res.error || 'Token 验证失败')
      }
    } finally {
      setLoading(false)
    }
  }

  const hasAnyMethod = methods.passportEnabled || methods.adminTokenEnabled

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <div className="w-full max-w-md bg-card border border-card-border rounded-2xl p-8 shadow-xl">
        <div className="flex flex-col items-center text-center mb-8">
          <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center text-2xl font-bold mb-3">
            <Icon name="ri-flashlight-fill" />
          </div>
          <h1 className="text-xl font-bold text-foreground">Clash 订阅分发控制台</h1>
          <p className="text-xs text-muted-foreground mt-1">
            {methods.passportEnabled
              ? '使用 MIAOMC Passport 账号授权登录'
              : '请输入管理员 ADMIN_TOKEN 访问后台'}
          </p>
        </div>

        {passportError && (
          <div
            role="alert"
            className="mb-5 p-3.5 rounded-xl bg-danger/10 border border-danger/30 text-danger text-xs flex flex-col gap-2"
          >
            <div className="flex items-start gap-2">
              <Icon name="ri-error-warning-line text-sm shrink-0 mt-0.5" />
              <span className="leading-relaxed">{passportError}</span>
            </div>
            {rejectedSubjectId && (
              <div className="pt-2 border-t border-danger/20 flex flex-col gap-1.5 text-foreground">
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="truncate">Subject ID: {rejectedSubjectId}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy('Subject ID', rejectedSubjectId)}
                    className="text-primary hover:underline shrink-0"
                  >
                    复制
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {methodsLoading ? (
          <div className="py-8 text-center text-xs text-muted-foreground">正在检测可用登录方式...</div>
        ) : !hasAnyMethod ? (
          <div className="p-4 rounded-xl bg-muted/40 border border-border text-xs text-muted-foreground text-center leading-relaxed">
            当前未启用任何登录方式，请在 Worker 中配置 <code className="font-mono text-foreground">APP_SECRET</code> 与{' '}
            <code className="font-mono text-foreground">ADMIN_TOKEN</code> 或 MIAOMC Passport（需绑定 KV）。
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {methods.passportEnabled && (
              <Button
                type="button"
                variant="primary"
                icon="ri-shield-user-line"
                className="w-full"
                onClick={handlePassportLogin}
              >
                使用 MIAOMC Passport 登录
              </Button>
            )}

            {methods.passportEnabled && methods.adminTokenEnabled && (
              <div className="flex flex-col items-center gap-3 pt-1">
                <button
                  type="button"
                  aria-expanded={showFallbackLogin}
                  onClick={() => setShowFallbackLogin(prev => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
                >
                  <Icon name={showFallbackLogin ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'} />
                  <span>{showFallbackLogin ? '收起管理员密钥登录' : '使用管理员密钥降级登录'}</span>
                </button>
              </div>
            )}

            {methods.adminTokenEnabled && (!methods.passportEnabled || showFallbackLogin) && (
              <form
                onSubmit={handleSubmit}
                className={`flex flex-col gap-4 ${
                  methods.passportEnabled ? 'pt-3 border-t border-border/60' : ''
                }`}
              >
                <Input
                  type="password"
                  label="管理员密钥 (ADMIN_TOKEN)"
                  placeholder="输入管理员密码..."
                  value={token}
                  onChange={e => setToken(e.target.value)}
                  autoFocus={!methods.passportEnabled || showFallbackLogin}
                  required
                />

                <Button
                  type="submit"
                  variant={methods.passportEnabled ? 'secondary' : 'primary'}
                  loading={loading}
                  icon="ri-login-box-line"
                  className="w-full"
                >
                  安全登录
                </Button>
              </form>
            )}
          </div>
        )}

        <div className="mt-8 pt-4 border-t border-border/50 text-center">
          <span className="text-[11px] font-mono text-muted-foreground">
            mySubs v2.1 • Cloudflare Serverless Architecture
          </span>
        </div>
      </div>
    </div>
  )
}
