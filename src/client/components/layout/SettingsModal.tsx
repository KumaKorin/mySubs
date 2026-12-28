import React, { useState, useEffect } from 'react'
import { Modal } from '../common/Modal'
import { Button } from '../common/Button'
import { Input } from '../common/Input'
import { Switch } from '../common/Switch'
import { Icon } from '../common/Icon'
import { StringListEditor } from '../editor/config-sections/StringListEditor'
import { apiRequest } from '../../services/api'
import { useToast } from '../common/Toast'
import { useAppData } from '../../context/DataContext'
import { SystemSettings } from '../../types'

interface SettingsModalProps {
  isOpen: boolean
  onClose: () => void
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose }) => {
  const { data, setSettings } = useAppData()
  const { success, error } = useToast()

  const [proxyUrlTemplate, setProxyUrlTemplate] = useState('')
  const [githubProxyMode, setGithubProxyMode] = useState<'none' | 'worker' | 'proxy'>('none')
  const [autoTrafficCheckEnabled, setAutoTrafficCheckEnabled] = useState(true)
  const [defaultTrafficThresholdMb, setDefaultTrafficThresholdMb] = useState(0)
  const [disableOnExpired, setDisableOnExpired] = useState(true)
  const [logRetentionDays, setLogRetentionDays] = useState(30)
  const [passportLoginEnabled, setPassportLoginEnabled] = useState(true)
  const [passportWhitelist, setPassportWhitelist] = useState<string[]>([])

  const [testing, setTesting] = useState(false)
  const [syncingKv, setSyncingKv] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testResult, setTestResult] = useState<{ success: boolean; msg: string } | null>(null)

  useEffect(() => {
    if (isOpen) {
      const s = data?.settings
      setProxyUrlTemplate(s?.proxyUrlTemplate || '')
      setGithubProxyMode(s?.githubProxyMode || 'none')
      setAutoTrafficCheckEnabled(s?.autoTrafficCheckEnabled !== false)
      setDefaultTrafficThresholdMb(Number(s?.defaultTrafficThresholdMb) || 0)
      setDisableOnExpired(s?.disableOnExpired !== false)
      setLogRetentionDays(s?.logRetentionDays === undefined ? 30 : Number(s.logRetentionDays))
      setPassportLoginEnabled(s?.passportLoginEnabled !== false)
      setPassportWhitelist(Array.isArray(s?.passportWhitelist) ? s.passportWhitelist : [])
      setTestResult(null)
    }
  }, [isOpen, data?.settings])

  const hasProxyConfigured = !!proxyUrlTemplate.trim() && proxyUrlTemplate.includes('{url}')

  const handleTestProxy = async () => {
    if (!hasProxyConfigured) {
      error('代理模板必须包含 {url} 占位符')
      return
    }

    setTesting(true)
    setTestResult(null)
    try {
      const res = await apiRequest<{ status: number; durationMs: number }>('/api/config/test-proxy', {
        method: 'POST',
        body: JSON.stringify({ proxyUrlTemplate: proxyUrlTemplate.trim() })
      })
      if (res.success && res.data) {
        setTestResult({
          success: true,
          msg: `连通正常，HTTP ${res.data.status}，耗时 ${res.data.durationMs}ms`
        })
        success('代理连通性测试通过')
      } else {
        setTestResult({ success: false, msg: res.error || '代理测试失败' })
        error(res.error || '代理测试失败')
      }
    } finally {
      setTesting(false)
    }
  }

  const handleSyncKv = async () => {
    setSyncingKv(true)
    try {
      const res = await apiRequest<{ providersCount: number; profilesCount: number }>('/api/config/sync-kv', {
        method: 'POST'
      })
      if (res.success && res.data) {
        success(`缓存已刷新：${res.data.providersCount} 个源，${res.data.profilesCount} 个配置`)
      } else {
        error(res.error || '同步失败')
      }
    } finally {
      setSyncingKv(false)
    }
  }

  const handleSave = async () => {
    if (githubProxyMode === 'proxy' && !hasProxyConfigured) {
      error('请先填写有效的请求代理模板')
      return
    }

    setSaving(true)
    try {
      const newSettings: SystemSettings = {
        proxyUrlTemplate: proxyUrlTemplate.trim(),
        githubProxyMode,
        autoTrafficCheckEnabled,
        defaultTrafficThresholdMb: Math.max(0, Number(defaultTrafficThresholdMb) || 0),
        disableOnExpired,
        logRetentionDays: Math.max(0, Number(logRetentionDays) || 0),
        passportLoginEnabled,
        passportWhitelist
      }
      const res = await apiRequest<SystemSettings>('/api/config/settings', {
        method: 'POST',
        body: JSON.stringify(newSettings)
      })
      if (res.success) {
        setSettings(res.data || newSettings)
        success('系统设置已保存')
        onClose()
      } else {
        error(res.error || '保存设置失败')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2 text-sm">
          <Icon name="ri-settings-line text-primary" />
          <span>系统设置</span>
        </div>
      }
      maxWidth="2xl"
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <Button
            variant="ghost"
            size="sm"
            icon="ri-database-2-line"
            loading={syncingKv}
            onClick={handleSyncKv}
          >
            同步 D1 至 KV 缓存
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button variant="primary" size="sm" icon="ri-save-line" loading={saving} onClick={handleSave}>
              保存设置
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4 py-1">
        {/* 1. 请求代理配置 */}
        <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Icon name="ri-server-line text-primary" /> 请求代理模板 (包含 {'{url}'})
          </span>

          <div className="flex items-center gap-2">
            <div className="flex-1">
              <Input
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://proxy.example.com/secret?url={url}"
                value={proxyUrlTemplate}
                onChange={e => {
                  setProxyUrlTemplate(e.target.value)
                  setTestResult(null)
                }}
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon="ri-pulse-line"
              loading={testing}
              disabled={!hasProxyConfigured}
              onClick={handleTestProxy}
            >
              测试连通
            </Button>
          </div>

          {testResult && (
            <div
              className={`px-3 py-2 rounded-lg text-xs font-mono flex items-center gap-2 ${
                testResult.success
                  ? 'bg-success/10 text-success border border-success/25'
                  : 'bg-danger/10 text-danger border border-danger/25'
              }`}
            >
              <Icon name={testResult.success ? 'ri-checkbox-circle-line' : 'ri-error-warning-line'} />
              <span>{testResult.msg}</span>
            </div>
          )}
        </section>

        {/* 2. GitHub 规则集加速 */}
        <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Icon name="ri-github-line text-primary" /> GitHub 规则集加速模式
          </span>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {[
              { value: 'none' as const, label: '关闭加速', disabled: false },
              { value: 'worker' as const, label: 'Worker 中转', disabled: false },
              { value: 'proxy' as const, label: '请求代理模板', disabled: !hasProxyConfigured }
            ].map(opt => (
              <button
                key={opt.value}
                type="button"
                disabled={opt.disabled}
                onClick={() => !opt.disabled && setGithubProxyMode(opt.value)}
                className={`px-3 py-2.5 rounded-lg border text-left text-xs font-medium transition-colors ${
                  opt.disabled
                    ? 'opacity-40 cursor-not-allowed border-border text-muted-foreground'
                    : githubProxyMode === opt.value
                    ? 'border-primary bg-primary/10 text-primary font-semibold'
                    : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </section>

        {/* 3. 流量巡检与自动启停策略 */}
        <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
            <Icon name="ri-radar-line text-primary" /> 流量自动巡检与停用 (Cron 每小时执行)
          </span>

          <div className="flex flex-wrap items-center gap-6">
            <Switch
              checked={autoTrafficCheckEnabled}
              onChange={setAutoTrafficCheckEnabled}
              label="启用定时流量巡检"
            />
            <Switch
              checked={disableOnExpired}
              onChange={setDisableOnExpired}
              label="订阅到期时自动停用"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <Input
              type="number"
              min={0}
              label="默认保留流量阈值 (MB)"
              value={defaultTrafficThresholdMb}
              onChange={e => setDefaultTrafficThresholdMb(Math.max(0, parseInt(e.target.value, 10) || 0))}
            />
            <Input
              type="number"
              min={0}
              label="审计日志保留天数 (0 表示永久保留)"
              value={logRetentionDays}
              onChange={e => setLogRetentionDays(Math.max(0, parseInt(e.target.value, 10) || 0))}
            />
          </div>
        </section>

        {/* 4. MIAOMC Passport 登录与管理员白名单 */}
        <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Icon name="ri-shield-user-line text-primary" /> MIAOMC Passport 登录与管理员白名单
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                data?.authInfo?.passportConfigured
                  ? 'bg-success/10 text-success border-success/25'
                  : 'bg-muted text-muted-foreground border-border'
              }`}
            >
              {data?.authInfo?.passportConfigured ? '已配置密钥' : '未配置密钥'}
            </span>
          </div>

          <Switch
            checked={passportLoginEnabled}
            onChange={setPassportLoginEnabled}
            label="启用 MIAOMC Passport 登录"
          />

          {data?.authInfo?.passportCallbackUrl && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">
                开放平台回调地址 (callback_urls)
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label="开放平台回调地址"
                  value={data.authInfo.passportCallbackUrl}
                  className="flex-1 bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs font-mono text-muted-foreground select-all"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon="ri-file-copy-line"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(data.authInfo!.passportCallbackUrl)
                      success('回调地址已复制')
                    } catch {
                      error('复制回调地址失败，请手动复制')
                    }
                  }}
                >
                  复制
                </Button>
              </div>
            </div>
          )}

          {data?.authInfo?.passportEnvWhitelist && data.authInfo.passportEnvWhitelist.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">
                环境变量白名单 (PASSPORT_WHITELIST，只读合并生效)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {data.authInfo.passportEnvWhitelist.map(entry => (
                  <span
                    key={entry}
                    className="px-2 py-0.5 rounded-md bg-primary/10 border border-primary/25 text-xs font-mono text-primary"
                  >
                    {entry}
                  </span>
                ))}
              </div>
            </div>
          )}

          <StringListEditor
            label="后台动态管理员白名单 (仅匹配 subject_id；默认 fail-closed，为空将拒绝所有 Passport 登录)"
            values={passportWhitelist}
            onChange={setPassportWhitelist}
            splitDelimiters
            commitOnBlur
            placeholder="输入允许登录的 Passport subject_id（多个可用逗号或换行分隔）"
          />
        </section>
      </div>
    </Modal>
  )
}
