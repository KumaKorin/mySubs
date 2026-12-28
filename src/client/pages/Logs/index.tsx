import React, { useState, useEffect, useCallback, useRef } from 'react'
import { PullLog, SystemStats } from '../../types'
import { Icon } from '../../components/common/Icon'
import { Button } from '../../components/common/Button'
import { Select } from '../../components/common/Select'
import { apiRequest } from '../../services/api'
import { useToast } from '../../components/common/Toast'
import { useDialog } from '../../context/DialogContext'

export const LogsPage: React.FC = () => {
  const [logs, setLogs] = useState<PullLog[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize] = useState(25)
  const [typeFilter, setTypeFilter] = useState('all')
  const [errorOnly, setErrorOnly] = useState(false)
  const [loading, setLoading] = useState(false)
  const [stats, setStats] = useState<SystemStats | null>(null)
  const { success, error } = useToast()
  const { confirm } = useDialog()

  const pageRef = useRef(page)
  pageRef.current = page

  const loadStats = useCallback(async () => {
    const res = await apiRequest<SystemStats>('/api/stats')
    if (res.success && res.data) {
      setStats(res.data)
    }
  }, [])

  const loadLogs = useCallback(
    async (targetPage: number, silent = false) => {
      if (!silent) setLoading(true)
      const offset = (targetPage - 1) * pageSize
      try {
        const res = await apiRequest<{ logs?: PullLog[]; total?: number; hasD1?: boolean }>(
          `/api/logs?limit=${pageSize}&offset=${offset}&type=${encodeURIComponent(typeFilter)}&errorOnly=${
            errorOnly ? '1' : '0'
          }`
        )
        if (res.success && res.data) {
          setLogs(res.data.logs || [])
          setTotal(res.data.total || 0)
          setPage(targetPage)
        } else if (!silent) {
          error(res.error || '获取日志失败')
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [pageSize, typeFilter, errorOnly, error]
  )

  useEffect(() => {
    loadStats()
    loadLogs(1)
  }, [typeFilter, errorOnly, loadStats, loadLogs])

  // 后台定时静默刷新当前页，且隐藏标签页时不轮询，避免切页被强行拉回第 1 页
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      loadStats()
      loadLogs(pageRef.current, true)
    }, 15000)
    return () => clearInterval(timer)
  }, [loadStats, loadLogs])

  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  const handleClearLogs = async () => {
    const confirmed = await confirm({
      title: '清空审计日志',
      message: '确定清空全部历史请求日志吗？清空后不可恢复。',
      variant: 'danger',
      confirmText: '确认清空',
      cancelText: '取消'
    })
    if (!confirmed) return

    const res = await apiRequest('/api/logs/clear', { method: 'POST' })
    if (res.success) {
      success('日志已清空')
      loadStats()
      loadLogs(1)
    } else {
      error(res.error || '清空失败')
    }
  }

  const formatTime = (timeStr?: string) => {
    if (!timeStr) return '-'
    try {
      const normalized =
        !timeStr.includes('T') && !timeStr.includes('Z') ? `${timeStr.replace(' ', 'T')}Z` : timeStr
      const d = new Date(normalized)
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      const hh = String(d.getHours()).padStart(2, '0')
      const mm = String(d.getMinutes()).padStart(2, '0')
      const ss = String(d.getSeconds()).padStart(2, '0')
      return `${y}-${m}-${day} ${hh}:${mm}:${ss}`
    } catch {
      return timeStr
    }
  }

  const getTypeInfo = (log: PullLog) => {
    const reqType = (log.request_type || '').toLowerCase()
    if (reqType === 'sub') {
      return {
        label: '分发',
        colorClass: 'bg-primary/10 text-primary border border-primary/25'
      }
    }
    if (reqType === 'provider') {
      return {
        label: '订阅',
        colorClass: 'bg-success/10 text-success border border-success/25'
      }
    }
    if (reqType === 'provider-proxy') {
      return {
        label: '代理订阅',
        colorClass: 'bg-purple-500/10 text-purple-500 border border-purple-500/25'
      }
    }
    if (reqType === 'provider-merged') {
      return {
        label: '聚合订阅',
        colorClass: 'bg-emerald-500/10 text-emerald-500 border border-emerald-500/25'
      }
    }
    if (reqType === 'cron-traffic') {
      return {
        label: '流量巡检',
        colorClass: 'bg-cyan-500/10 text-cyan-500 border border-cyan-500/25'
      }
    }
    if (reqType === 'gh-proxy') {
      return {
        label: 'GH 代理',
        colorClass: 'bg-amber-500/10 text-amber-500 border border-amber-500/25'
      }
    }
    if (reqType === 'auth') {
      return {
        label: '认证登录',
        colorClass: 'bg-indigo-500/10 text-indigo-500 border border-indigo-500/25'
      }
    }
    return {
      label: log.request_type,
      colorClass: 'bg-muted text-muted-foreground border border-border'
    }
  }

  const parseTrafficBadge = (userInfo?: string | null) => {
    if (!userInfo || !userInfo.includes('total=')) return null
    try {
      const parts = Object.fromEntries(userInfo.split(';').map(kv => kv.trim().split('=')))
      const upload = Number(parts.upload || 0)
      const download = Number(parts.download || 0)
      const totalBytes = Number(parts.total || 0)
      if (!totalBytes) return null
      const usedGb = ((upload + download) / 1024 / 1024 / 1024).toFixed(1)
      const totalGb = (totalBytes / 1024 / 1024 / 1024).toFixed(0)
      return `${usedGb}G / ${totalGb}G`
    } catch {
      return null
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* 指标卡片 */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">今日请求量</span>
          <span className="text-xl font-bold font-mono text-foreground">{stats?.todayRequests ?? 0}</span>
        </div>

        <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">今日异常</span>
          <span className="text-xl font-bold font-mono text-danger">{stats?.todayErrors ?? 0}</span>
        </div>

        <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">今日分发 (/sub)</span>
          <span className="text-xl font-bold font-mono text-foreground">
            {stats?.todayTypeBreakdown?.sub ?? 0}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">累计日志</span>
          <span className="text-xl font-bold font-mono text-foreground">{stats?.totalRequests ?? 0}</span>
        </div>
      </div>

      {/* 列表 */}
      <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Icon name="ri-history-line text-primary text-base" />
            <span className="font-semibold text-sm text-foreground">请求审计流水</span>
            <span className="text-xs font-mono text-muted-foreground">({total})</span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <Select
              value={typeFilter}
              onChange={setTypeFilter}
              options={[
                { value: 'all', label: '全部类型' },
                { value: 'sub', label: '分发 (/sub)' },
                { value: 'provider', label: '订阅' },
                { value: 'provider-proxy', label: '代理订阅' },
                { value: 'provider-merged', label: '聚合订阅' },
                { value: 'cron-traffic', label: '流量巡检' },
                { value: 'gh-proxy', label: 'GH 代理' },
                { value: 'auth', label: '认证登录' }
              ]}
              size="sm"
              width="w-[140px]"
            />

            <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={errorOnly}
                onChange={e => setErrorOnly(e.target.checked)}
              />
              <span>仅看异常</span>
            </label>

            <Button
              variant="secondary"
              size="sm"
              icon="ri-refresh-line"
              loading={loading}
              onClick={() => {
                loadStats()
                loadLogs(page)
              }}
            >
              刷新
            </Button>

            <Button variant="danger" size="sm" icon="ri-delete-bin-line" onClick={handleClearLogs}>
              清空
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted-foreground font-semibold">
                <th className="py-2 px-3">时间</th>
                <th className="py-2 px-3">类型</th>
                <th className="py-2 px-3">状态</th>
                <th className="py-2 px-3">耗时</th>
                <th className="py-2 px-3">目标</th>
                <th className="py-2 px-3">客户端</th>
                <th className="py-2 px-3">详情 / UA</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-muted-foreground">
                    {loading ? '加载中...' : '暂无记录'}
                  </td>
                </tr>
              ) : (
                logs.map((log, i) => {
                  const isErr = log.status_code >= 400
                  const typeInfo = getTypeInfo(log)
                  const traffic = parseTrafficBadge(log.user_info)

                  return (
                    <tr key={log.id || i} className="hover:bg-muted/30 transition-colors">
                      <td className="py-2.5 px-3 font-mono text-muted-foreground whitespace-nowrap">
                        {formatTime(log.created_at)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${typeInfo.colorClass}`}>
                          {typeInfo.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-mono font-semibold ${
                            isErr ? 'bg-danger/10 text-danger' : 'bg-success/10 text-success'
                          }`}
                        >
                          {log.status_code}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap text-foreground">
                        {log.duration_ms !== null && log.duration_ms !== undefined ? `${log.duration_ms} ms` : '-'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-medium text-foreground">
                        <div className="flex items-center gap-1.5">
                          <span>{log.profile_name || log.target_name || '-'}</span>
                          {traffic && (
                            <span className="px-1.5 py-0.5 rounded text-xs font-mono bg-muted text-muted-foreground">
                              {traffic}
                            </span>
                          )}
                          {log.request_type === 'auth' && log.user_info && (
                            <span className="px-1.5 py-0.5 rounded text-xs font-mono bg-muted text-muted-foreground">
                              {log.user_info}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap font-mono text-muted-foreground">
                        {log.client_country ? `${log.client_country} ` : ''}
                        {log.client_ip || '-'}
                      </td>
                      <td
                        className="py-2.5 px-3 max-w-xs truncate text-muted-foreground"
                        title={log.error_message || log.user_info || log.user_agent || ''}
                      >
                        {log.error_message ||
                          (log.request_type === 'auth'
                            ? [log.user_info, log.user_agent].filter(Boolean).join(' · ')
                            : log.user_agent) ||
                          '-'}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-border text-xs text-muted-foreground">
          <span>
            第 <b className="text-foreground">{page}</b> / {totalPages} 页
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => loadLogs(page - 1)}
            >
              上一页
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => loadLogs(page + 1)}
            >
              下一页
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
