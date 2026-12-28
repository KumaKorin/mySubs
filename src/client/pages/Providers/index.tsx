import React, { useState, useMemo } from 'react'
import { useAppData } from '../../context/DataContext'
import { MergeProviderConfig, Provider, ProviderType, TrafficCheckItemResult } from '../../types'
import { Icon } from '../../components/common/Icon'
import { Button } from '../../components/common/Button'
import { Input } from '../../components/common/Input'
import { Switch } from '../../components/common/Switch'
import { Select } from '../../components/common/Select'
import { Modal } from '../../components/common/Modal'
import { YamlEditor } from '../../components/editor/YamlEditor'
import { ManualNodeModal, yamlToNodesList } from './ManualNodeModal'
import { apiRequest } from '../../services/api'
import { useToast } from '../../components/common/Toast'
import { useDialog } from '../../context/DialogContext'
import { parseTrafficInfo, formatRelativeTime } from '../../utils/traffic'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function getProtocolBadgeClass(type: string): string {
  switch (type?.toLowerCase()) {
    case 'socks5':
      return 'bg-blue-500/15 text-blue-500 border border-blue-500/30'
    case 'http':
      return 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30'
    case 'ss':
      return 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
    case 'vmess':
      return 'bg-purple-500/15 text-purple-500 border border-purple-500/30'
    case 'vless':
      return 'bg-cyan-500/15 text-cyan-500 border border-cyan-500/30'
    case 'trojan':
      return 'bg-rose-500/15 text-rose-500 border border-rose-500/30'
    case 'hysteria2':
      return 'bg-pink-500/15 text-pink-500 border border-pink-500/30'
    case 'tuic':
      return 'bg-violet-500/15 text-violet-500 border border-violet-500/30'
    default:
      return 'bg-muted text-muted-foreground border border-border'
  }
}

const DEFAULT_MANUAL_NODES_TEMPLATE = `proxies:
  - name: "示例 SOCKS5 节点"
    type: socks5
    server: 1.1.1.1
    port: 1080
    udp: true
`

const DEFAULT_MERGE_CONFIG: MergeProviderConfig = {
  dedupeStrategy: 'server_port_type',
  renameStrategy: 'prefix_on_conflict',
  skipExhaustedSources: true,
  aggregateTraffic: true
}

interface MergedPreviewData {
  yaml: string
  userInfo: string | null
  nodeCount: number
  activeSourceCount: number
  skippedSourceCount: number
  sourceDetails: Array<{
    id: string
    name: string
    providerType: string
    status: 'ok' | 'skipped_exhausted' | 'error'
    nodeCount: number
    trafficInfo: string | null
    message?: string
  }>
}

export const ProvidersPage: React.FC = () => {
  const { data, setProvidersPool, refreshData } = useAppData()
  const { success, error } = useToast()
  const { confirm } = useDialog()

  const providers = data?.providersPool || []
  const hasGlobalProxy = !!data?.settings?.proxyUrlTemplate
  const defaultThresholdMb = Number(data?.settings?.defaultTrafficThresholdMb) || 0

  const [saving, setSaving] = useState(false)
  const [sweeping, setSweeping] = useState(false)
  const [activeModalProviderId, setActiveModalProviderId] = useState<string | null>(null)
  const [refreshingIds, setRefreshingIds] = useState<Record<string, boolean>>({})
  const [mergedPreview, setMergedPreview] = useState<{ title: string; data: MergedPreviewData } | null>(null)
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null)
  const [needsProfileSync, setNeedsProfileSync] = useState(false)

  const activeModalProvider = providers.find(p => p.id === activeModalProviderId) || null

  // 缓存每个自定义节点源的 YAML 解析结果，避免输入其他字段时重复解析
  const parsedCustomNodesMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof yamlToNodesList>>()
    for (const p of providers) {
      if (p.providerType === 'custom') {
        map.set(p.id, yamlToNodesList(p.customNodesYaml || ''))
      }
    }
    return map
  }, [providers])

  // 可被聚合合并源引用的子源 (全部外部源与手动源)
  const mergeableSources = useMemo(
    () => providers.filter(p => (p.providerType || 'external') !== 'merged'),
    [providers]
  )

  const handleRefreshTraffic = async (id: string) => {
    setRefreshingIds(prev => ({ ...prev, [id]: true }))
    try {
      const res = await apiRequest<{
        id: string
        status: number
        lastTrafficInfo: string | null
        lastFetchedAt: string
        autoDisabled?: boolean
        autoDisabledReason?: 'traffic_exhausted' | 'expired' | null
        action?: string
        nodeCount?: number
      }>(`/api/providers/${id}/refresh-traffic`, { method: 'POST' })

      if (res.success && res.data) {
        const d = res.data
        setProvidersPool(prev =>
          prev.map(p =>
            p.id === id
              ? {
                  ...p,
                  lastStatus: d.status,
                  lastTrafficInfo: d.lastTrafficInfo,
                  lastFetchedAt: d.lastFetchedAt,
                  autoDisabled: d.autoDisabled ?? p.autoDisabled,
                  autoDisabledReason: d.autoDisabledReason ?? null
                }
              : p
          )
        )

        if (d.action === 'disabled') {
          success('已更新流量，检测到耗尽或到期并自动停用')
        } else if (d.action === 'restored') {
          success('检测到流量恢复，已自动重新启用')
        } else if (d.nodeCount !== undefined) {
          success(`聚合源已刷新，合并有效节点 ${d.nodeCount} 个`)
        } else if (d.lastTrafficInfo) {
          success('流量与状态已更新')
        } else {
          success(`状态正常 (${d.status})，上游未返回流量报头`)
        }
      } else {
        error(res.error || '刷新失败')
      }
    } catch (err: any) {
      error(err.message || '网络请求失败')
    } finally {
      setRefreshingIds(prev => ({ ...prev, [id]: false }))
    }
  }

  const handleSweepAllTraffic = async () => {
    setSweeping(true)
    try {
      const res = await apiRequest<{
        checkedCount: number
        disabledCount: number
        restoredCount: number
        errorCount: number
        results: TrafficCheckItemResult[]
        providers: Provider[]
      }>('/api/providers/check-traffic', {
        method: 'POST',
        body: JSON.stringify({ onlyAutoEnabled: false })
      })

      if (res.success && res.data) {
        // 仅增量合并巡检返回的运行态字段，完整保留用户在本页尚未保存的配置修改与新增/删除草稿
        const serverMap = new Map((res.data.providers || []).map(sp => [sp.id, sp]))
        const resultMap = new Map((res.data.results || []).map(r => [r.id, r]))
        const nowIso = new Date().toISOString()

        setProvidersPool(prev =>
          prev.map(local => {
            const sp = serverMap.get(local.id)
            const r = resultMap.get(local.id)
            if (!sp && !r) return local
            return {
              ...local,
              lastStatus: r?.status ?? sp?.lastStatus ?? local.lastStatus,
              lastTrafficInfo: r?.lastTrafficInfo ?? sp?.lastTrafficInfo ?? local.lastTrafficInfo,
              lastFetchedAt: sp?.lastFetchedAt ?? (r ? nowIso : local.lastFetchedAt),
              autoDisabled: r ? r.autoDisabled : sp?.autoDisabled ?? local.autoDisabled,
              autoDisabledReason: r ? r.autoDisabledReason : sp?.autoDisabledReason ?? local.autoDisabledReason,
              autoDisabledAt: sp?.autoDisabledAt ?? local.autoDisabledAt
            }
          })
        )
        const { checkedCount, disabledCount, restoredCount, errorCount } = res.data
        success(
          `巡检完成：检测 ${checkedCount} 个源，自动停用 ${disabledCount} 个，自动恢复 ${restoredCount} 个${
            errorCount > 0 ? `，失败 ${errorCount} 个` : ''
          }`
        )
      } else {
        error(res.error || '批量巡检失败')
      }
    } finally {
      setSweeping(false)
    }
  }

  const handleManualRestore = async (id: string) => {
    const res = await apiRequest(`/api/providers/${id}/restore`, { method: 'POST' })
    if (res.success) {
      setProvidersPool(prev =>
        prev.map(p =>
          p.id === id ? { ...p, autoDisabled: false, autoDisabledReason: null, autoDisabledAt: null } : p
        )
      )
      success('已恢复该订阅源下发')
    } else {
      error(res.error || '恢复失败')
    }
  }

  const handlePreviewMerged = async (provider: Provider) => {
    setPreviewLoadingId(provider.id)
    try {
      const res = await apiRequest<MergedPreviewData>(
        `/api/providers/${provider.id}/merged-preview?refresh=1`
      )
      if (res.success && res.data) {
        setMergedPreview({ title: provider.name, data: res.data })
      } else {
        error(res.error || '预览失败，请先保存资源池')
      }
    } finally {
      setPreviewLoadingId(null)
    }
  }

  const handleAddProvider = (providerType: ProviderType = 'external') => {
    const baseName =
      providerType === 'custom'
        ? `手动节点_${providers.length + 1}`
        : providerType === 'merged'
        ? `聚合订阅_${providers.length + 1}`
        : `订阅源_${providers.length + 1}`

    const defaultSources =
      providerType === 'merged'
        ? mergeableSources.filter(s => (s.providerType || 'external') === 'external').slice(0, 2).map(s => s.id)
        : []

    const newProv: Provider = {
      id: crypto.randomUUID(),
      name: baseName,
      providerType,
      urlMode: 'direct',
      useCustomProxy: false,
      type: 'http',
      proxy: 'DIRECT',
      url: '',
      customNodesYaml: providerType === 'custom' ? DEFAULT_MANUAL_NODES_TEMPLATE : '',
      interval: 36000,
      healthCheckEnable: true,
      healthCheckInterval: 36000,
      autoDisableOnExhaust: providerType === 'external',
      trafficThresholdMb: 0,
      mergeSourceIds: defaultSources,
      mergeConfig: providerType === 'merged' ? { ...DEFAULT_MERGE_CONFIG } : undefined
    }

    setProvidersPool(prev => [...prev, newProv])
    success(`已新增「${baseName}」，完善后点击保存`)
  }

  const handleRemoveProvider = async (id: string, name: string) => {
    const confirmed = await confirm({
      title: '删除订阅源',
      message: `确定从资源池移除「${name}」吗？`,
      variant: 'danger',
      confirmText: '确认移除'
    })

    if (confirmed) {
      setProvidersPool(prev =>
        prev
          .filter(p => p.id !== id)
          .map(p =>
            p.providerType === 'merged' && Array.isArray(p.mergeSourceIds)
              ? { ...p, mergeSourceIds: p.mergeSourceIds.filter(sid => sid !== id) }
              : p
          )
      )
      setNeedsProfileSync(true)
      success(`已移除「${name}」`)
    }
  }

  const handleUpdateProvider = (id: string, fields: Partial<Provider>) => {
    setProvidersPool(prev => prev.map(p => (p.id === id ? { ...p, ...fields } : p)))
  }

  const toggleMergeSource = (mergedId: string, sourceId: string) => {
    setProvidersPool(prev =>
      prev.map(p => {
        if (p.id !== mergedId) return p
        const current = Array.isArray(p.mergeSourceIds) ? [...p.mergeSourceIds] : []
        const next = current.includes(sourceId)
          ? current.filter(x => x !== sourceId)
          : [...current, sourceId]
        return { ...p, mergeSourceIds: next }
      })
    )
  }

  const updateMergeConfig = (mergedId: string, partial: Partial<MergeProviderConfig>) => {
    setProvidersPool(prev =>
      prev.map(p => {
        if (p.id !== mergedId) return p
        return {
          ...p,
          mergeConfig: {
            ...DEFAULT_MERGE_CONFIG,
            ...(p.mergeConfig || {}),
            ...partial
          }
        }
      })
    )
  }

  const handleSave = async () => {
    // 保留旧的非 UUID ID 交由后端统一执行 idMigrationMap，以确保 mergeSourceIds 与 profiles 级联迁移
    const hadLegacyIds = providers.some(p => !p.id || !UUID_REGEX.test(p.id))

    setSaving(true)
    try {
      const res = await apiRequest<Provider[]>('/api/providers', {
        method: 'POST',
        body: JSON.stringify({ providers })
      })

      if (res.success) {
        if (hadLegacyIds || needsProfileSync) {
          await refreshData()
          setNeedsProfileSync(false)
        } else if (res.data) {
          setProvidersPool(res.data)
        }
        success('资源池配置已保存')
      } else {
        error(res.error || '保存失败')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* 顶部操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-card border border-card-border">
        <div className="flex items-center gap-2">
          <Icon name="ri-archive-line text-primary text-lg" />
          <h2 className="font-semibold text-base text-foreground">
            Provider 资源池 ({providers.length})
          </h2>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="secondary"
            size="sm"
            icon={sweeping ? 'ri-loader-4-line animate-spin' : 'ri-radar-line'}
            loading={sweeping}
            onClick={handleSweepAllTraffic}
          >
            巡检流量
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon="ri-add-line"
            onClick={() => handleAddProvider('external')}
          >
            外部订阅
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon="ri-git-merge-line"
            onClick={() => handleAddProvider('merged')}
          >
            聚合合并订阅
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon="ri-shield-user-line"
            onClick={() => handleAddProvider('custom')}
          >
            手动节点源
          </Button>
          <Button variant="primary" size="md" icon="ri-save-line" loading={saving} onClick={handleSave}>
            保存资源池
          </Button>
        </div>
      </div>

      {/* 列表区 */}
      {providers.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 px-4 text-center bg-card border border-dashed border-border rounded-xl gap-4">
          <Icon name="ri-plug-line text-primary text-2xl" />
          <span className="text-sm font-medium text-foreground">资源池为空</span>
          <div className="flex items-center gap-2 flex-wrap justify-center">
            <Button variant="primary" size="sm" onClick={() => handleAddProvider('external')}>
              添加外部订阅
            </Button>
            <Button variant="secondary" size="sm" onClick={() => handleAddProvider('merged')}>
              创建聚合合并订阅
            </Button>
            <Button variant="secondary" size="sm" onClick={() => handleAddProvider('custom')}>
              创建手动节点源
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {providers.map((p, idx) => {
            const pType: ProviderType = p.providerType || 'external'
            const isCustom = pType === 'custom'
            const isMerged = pType === 'merged'
            const effectiveThreshold =
              p.trafficThresholdMb && p.trafficThresholdMb > 0 ? p.trafficThresholdMb : defaultThresholdMb
            const traffic = parseTrafficInfo(p.lastTrafficInfo, effectiveThreshold)

            return (
              <div
                key={p.id}
                className={`flex flex-col gap-4 p-4 rounded-xl bg-card border ${
                  p.autoDisabled ? 'border-danger/50' : 'border-card-border'
                }`}
              >
                {/* 头部 */}
                <div className="flex items-center justify-between border-b border-border pb-3 flex-wrap gap-2">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="px-2 py-0.5 rounded bg-muted text-muted-foreground text-xs font-mono font-semibold">
                      #{idx + 1}
                    </span>
                    <span className="font-semibold text-sm text-foreground">
                      {p.name || '未命名'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${
                        isCustom
                          ? 'bg-purple-500/10 text-purple-500 border-purple-500/25'
                          : isMerged
                          ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/25'
                          : 'bg-primary/10 text-primary border-primary/25'
                      }`}
                    >
                      <Icon
                        name={
                          isCustom
                            ? 'ri-shield-user-line'
                            : isMerged
                            ? 'ri-git-merge-line'
                            : 'ri-flight-takeoff-line'
                        }
                      />
                      <span>{isCustom ? '手动节点' : isMerged ? '聚合合并' : '外部订阅'}</span>
                    </span>

                    {p.autoDisabled && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-danger/15 text-danger border border-danger/30">
                        <Icon name="ri-pause-circle-line" />
                        <span>{p.autoDisabledReason === 'expired' ? '已到期自动停用' : '流量用尽自动停用'}</span>
                        <button
                          type="button"
                          onClick={() => handleManualRestore(p.id)}
                          className="underline ml-1 hover:opacity-80"
                        >
                          恢复
                        </button>
                      </span>
                    )}

                    {p.lastStatus ? (
                      p.lastStatus >= 200 && p.lastStatus < 300 ? (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-mono bg-success/10 text-success border border-success/25"
                          title={`上次拉取: ${formatRelativeTime(p.lastFetchedAt)}`}
                        >
                          {p.lastStatus} OK
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-mono bg-danger/10 text-danger border border-danger/25"
                          title={`上次拉取: ${formatRelativeTime(p.lastFetchedAt)}`}
                        >
                          {p.lastStatus} Err
                        </span>
                      )
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2">
                    <Select
                      value={pType}
                      onChange={val => {
                        const nextType = val as ProviderType
                        handleUpdateProvider(p.id, {
                          providerType: nextType,
                          customNodesYaml:
                            nextType === 'custom' && !p.customNodesYaml
                              ? DEFAULT_MANUAL_NODES_TEMPLATE
                              : p.customNodesYaml,
                          mergeConfig:
                            nextType === 'merged' && !p.mergeConfig
                              ? { ...DEFAULT_MERGE_CONFIG }
                              : p.mergeConfig
                        })
                      }}
                      options={[
                        { value: 'external', label: '外部订阅', icon: 'ri-flight-takeoff-line' },
                        { value: 'merged', label: '聚合合并', icon: 'ri-git-merge-line' },
                        { value: 'custom', label: '手动节点', icon: 'ri-shield-user-line' }
                      ]}
                      size="sm"
                      width="w-[140px]"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="ri-delete-bin-line text-danger"
                      onClick={() => handleRemoveProvider(p.id, p.name)}
                    >
                      <span className="text-xs text-danger">删除</span>
                    </Button>
                  </div>
                </div>

                {/* 流量进度区 (外部源与聚合源均展示) */}
                {!isCustom && (
                  traffic ? (
                    <div className="p-3 rounded-lg border border-border bg-muted/20 flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-muted-foreground">
                            已用 <b className="text-foreground font-mono">{traffic.usedStr}</b> /{' '}
                            <span className="font-mono">{traffic.totalStr}</span>
                          </span>
                          <span
                            className={`font-mono font-semibold ${
                              traffic.isExhausted ? 'text-danger' : 'text-success'
                            }`}
                          >
                            剩余 {traffic.remainingStr}
                          </span>
                        </div>

                        <div className="flex items-center gap-3">
                          <span
                            className={`text-xs ${
                              traffic.isExpired ? 'text-danger font-semibold' : 'text-muted-foreground'
                            }`}
                          >
                            到期 {traffic.expireDate}
                            {traffic.isExpired ? ' (已过期)' : ''}
                          </span>
                          <button
                            type="button"
                            disabled={refreshingIds[p.id]}
                            onClick={() => handleRefreshTraffic(p.id)}
                            className="px-2 py-0.5 rounded text-xs text-primary hover:bg-primary/10 transition-colors flex items-center gap-1 disabled:opacity-50"
                          >
                            <Icon
                              name={refreshingIds[p.id] ? 'ri-loader-4-line animate-spin' : 'ri-refresh-line'}
                            />
                            <span>{refreshingIds[p.id] ? '刷新中' : '刷新'}</span>
                          </button>
                        </div>
                      </div>

                      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            traffic.isExhausted || traffic.percent >= 95
                              ? 'bg-danger'
                              : traffic.percent >= 80
                              ? 'bg-amber-500'
                              : 'bg-primary'
                          }`}
                          style={{ width: `${traffic.percent}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="px-3 py-2 rounded-lg border border-dashed border-border bg-muted/10 flex items-center justify-between flex-wrap gap-2 text-xs text-muted-foreground">
                      <span>
                        {p.lastFetchedAt
                          ? `上次同步 ${formatRelativeTime(p.lastFetchedAt)}，未返回流量报头`
                          : '尚未获取流量信息'}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={refreshingIds[p.id] ? 'ri-loader-4-line animate-spin' : 'ri-refresh-line'}
                        onClick={() => handleRefreshTraffic(p.id)}
                        disabled={refreshingIds[p.id] || (!isMerged && !p.url)}
                      >
                        {refreshingIds[p.id] ? '检测中' : '检测流量'}
                      </Button>
                    </div>
                  )
                )}

                {/* 基础标识字段 */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Input
                    label="标识名称 (Clash 引用名)"
                    value={p.name || ''}
                    placeholder="例如 Airport_Main"
                    onChange={e => handleUpdateProvider(p.id, { name: e.target.value })}
                  />
                  <Input
                    label="拉取代理策略 (proxy)"
                    value={p.proxy || 'DIRECT'}
                    placeholder="DIRECT"
                    onChange={e => handleUpdateProvider(p.id, { proxy: e.target.value })}
                  />
                </div>

                {/* 类型专属配置区 */}
                {isCustom ? (
                  (() => {
                    const nodes = parsedCustomNodesMap.get(p.id) || []
                    return (
                      <div className="flex flex-col gap-3 p-3.5 rounded-xl border border-purple-500/25 bg-purple-500/5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            手动节点 ({nodes.length})
                          </span>
                          <Button
                            variant="primary"
                            size="sm"
                            icon="ri-settings-4-line"
                            onClick={() => setActiveModalProviderId(p.id)}
                          >
                            配置节点
                          </Button>
                        </div>

                        {nodes.length === 0 ? (
                          <button
                            type="button"
                            onClick={() => setActiveModalProviderId(p.id)}
                            className="py-6 rounded-lg border border-dashed border-purple-500/30 text-xs text-muted-foreground hover:bg-purple-500/10 transition-colors"
                          >
                            点击添加节点或粘贴分享链接导入
                          </button>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {nodes.map(node => (
                              <div
                                key={node.id}
                                onClick={() => setActiveModalProviderId(p.id)}
                                className="p-2.5 rounded-lg border border-border bg-card hover:border-primary/50 transition-colors cursor-pointer flex flex-col gap-1.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-semibold text-foreground truncate">
                                    {node.name || '未命名'}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-xs font-mono uppercase shrink-0 ${getProtocolBadgeClass(
                                      node.rawProtocol || node.type
                                    )}`}
                                  >
                                    {node.rawProtocol || node.type}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between text-xs text-muted-foreground font-mono">
                                  <span className="truncate">
                                    {node.server}:{node.port}
                                  </span>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {node.realityPublicKey && (
                                      <span className="text-cyan-500 font-sans">Reality</span>
                                    )}
                                    {!node.realityPublicKey && node.tls && (
                                      <span className="text-success font-sans">TLS</span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })()
                ) : isMerged ? (
                  (() => {
                    const mergeCfg: MergeProviderConfig = {
                      ...DEFAULT_MERGE_CONFIG,
                      ...(p.mergeConfig || {})
                    }
                    const selectedSourceIds = new Set(p.mergeSourceIds || [])

                    return (
                      <div className="flex flex-col gap-4 p-4 rounded-xl border border-emerald-500/25 bg-emerald-500/5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            选择要合并的子订阅源 (已选 {selectedSourceIds.size} 个)
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            icon="ri-eye-line"
                            loading={previewLoadingId === p.id}
                            onClick={() => handlePreviewMerged(p)}
                          >
                            预览合并结果
                          </Button>
                        </div>

                        {mergeableSources.length === 0 ? (
                          <div className="text-xs text-muted-foreground py-3">
                            请先添加至少两个外部订阅或手动节点源
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {mergeableSources.map(src => {
                              const checked = selectedSourceIds.has(src.id)
                              const srcTraffic = parseTrafficInfo(src.lastTrafficInfo)
                              return (
                                <label
                                  key={src.id}
                                  className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                                    checked
                                      ? 'border-primary bg-primary/10'
                                      : 'border-border bg-card hover:bg-muted/40'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleMergeSource(p.id, src.id)}
                                    className="mt-0.5"
                                  />
                                  <div className="flex flex-col min-w-0 gap-0.5">
                                    <span className="text-xs font-semibold text-foreground truncate">
                                      {src.name}
                                    </span>
                                    <span className="text-xs font-mono text-muted-foreground truncate">
                                      {src.autoDisabled
                                        ? '流量耗尽已停用'
                                        : srcTraffic
                                        ? `剩余 ${srcTraffic.remainingStr}`
                                        : src.providerType === 'custom'
                                        ? '手动节点'
                                        : '外部订阅'}
                                    </span>
                                  </div>
                                </label>
                              )
                            })}
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div className="flex flex-col gap-1.5">
                            <label className="text-xs font-semibold text-muted-foreground">节点去重策略</label>
                            <Select
                              value={mergeCfg.dedupeStrategy}
                              onChange={val =>
                                updateMergeConfig(p.id, {
                                  dedupeStrategy: val as MergeProviderConfig['dedupeStrategy']
                                })
                              }
                              options={[
                                { value: 'server_port_type', label: '按协议与地址端口去重 (推荐合并相同订阅)' },
                                { value: 'name', label: '按节点名称去重' },
                                { value: 'none', label: '保留全部节点 (不合并去重)' }
                              ]}
                              size="sm"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-xs font-semibold text-muted-foreground">重名处理方式</label>
                            <Select
                              value={mergeCfg.renameStrategy}
                              onChange={val =>
                                updateMergeConfig(p.id, {
                                  renameStrategy: val as MergeProviderConfig['renameStrategy']
                                })
                              }
                              options={[
                                { value: 'prefix_on_conflict', label: '仅重名时添加来源前缀' },
                                { value: 'always_prefix', label: '所有节点添加来源前缀' },
                                { value: 'suffix_index', label: '重名时添加数字序号' }
                              ]}
                              size="sm"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-6">
                          <Switch
                            checked={mergeCfg.skipExhaustedSources !== false}
                            onChange={val => updateMergeConfig(p.id, { skipExhaustedSources: val })}
                            label="自动跳过流量耗尽或已到期子源"
                          />
                          <Switch
                            checked={mergeCfg.aggregateTraffic !== false}
                            onChange={val => updateMergeConfig(p.id, { aggregateTraffic: val })}
                            label="汇总子源总流量至响应头"
                          />
                        </div>
                      </div>
                    )
                  })()
                ) : (
                  <div className="flex flex-col gap-3.5 p-3.5 rounded-xl border border-border bg-muted/10">
                    <Input
                      label="订阅直链 (URL)"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={p.url || ''}
                      placeholder="https://example.com/api/v1/client/subscribe?token=xxx"
                      onChange={e => handleUpdateProvider(p.id, { url: e.target.value })}
                    />

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-semibold text-muted-foreground">分发模式</label>
                        <Select
                          value={p.urlMode || 'direct'}
                          onChange={val =>
                            handleUpdateProvider(p.id, {
                              urlMode: val as 'direct' | 'proxy' | 'redirect'
                            })
                          }
                          options={[
                            { value: 'direct', label: '直连暴露原始 URL' },
                            { value: 'proxy', label: 'Worker 代理中转' },
                            { value: 'redirect', label: '302 跳转伪装' }
                          ]}
                          size="sm"
                        />
                      </div>

                      {p.urlMode === 'proxy' && (
                        <div className="flex items-center px-3 py-2 rounded-lg bg-card border border-card-border">
                          <Switch
                            checked={!!p.useCustomProxy}
                            onChange={c => handleUpdateProvider(p.id, { useCustomProxy: c })}
                            label={hasGlobalProxy ? '走自定义请求代理模板' : '走请求代理模板 (未配置将直连)'}
                          />
                        </div>
                      )}
                    </div>

                    {/* 流量耗尽自动停用与恢复配置 */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-border/60 items-center">
                      <Switch
                        checked={Boolean(p.autoDisableOnExhaust)}
                        onChange={c =>
                          handleUpdateProvider(p.id, {
                            autoDisableOnExhaust: c,
                            autoDisabled: c ? p.autoDisabled : false,
                            autoDisabledReason: c ? p.autoDisabledReason : null
                          })
                        }
                        label="流量用尽自动关闭，恢复后自动打开"
                      />

                      {p.autoDisableOnExhaust && (
                        <Input
                          type="number"
                          min={0}
                          label="保留流量阈值 (MB，0 表示沿用全局)"
                          value={p.trafficThresholdMb ?? 0}
                          onChange={e =>
                            handleUpdateProvider(p.id, {
                              trafficThresholdMb: Math.max(0, parseInt(e.target.value, 10) || 0)
                            })
                          }
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* 间隔与健康检查 */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <Input
                    type="number"
                    label="客户端更新间隔 (秒)"
                    value={p.interval || 36000}
                    onChange={e =>
                      handleUpdateProvider(p.id, {
                        interval: parseInt(e.target.value, 10) || 36000
                      })
                    }
                  />
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-semibold text-muted-foreground">健康检查</label>
                    <Select
                      value={p.healthCheckEnable !== false ? 'true' : 'false'}
                      onChange={val =>
                        handleUpdateProvider(p.id, { healthCheckEnable: val === 'true' })
                      }
                      options={[
                        { value: 'true', label: '启用' },
                        { value: 'false', label: '禁用' }
                      ]}
                      size="sm"
                    />
                  </div>
                  <Input
                    type="number"
                    label="检查间隔 (秒)"
                    value={p.healthCheckInterval || 36000}
                    onChange={e =>
                      handleUpdateProvider(p.id, {
                        healthCheckInterval: parseInt(e.target.value, 10) || 36000
                      })
                    }
                  />
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 手动节点可视化配置弹窗 */}
      {activeModalProvider && (
        <ManualNodeModal
          isOpen={!!activeModalProvider}
          onClose={() => setActiveModalProviderId(null)}
          providerName={activeModalProvider.name}
          initialYaml={activeModalProvider.customNodesYaml || ''}
          onSave={yaml => {
            handleUpdateProvider(activeModalProvider.id, { customNodesYaml: yaml })
            success(`已更新「${activeModalProvider.name}」节点，记得点击「保存资源池」持久化`)
          }}
        />
      )}

      {/* 聚合合并结果预览弹窗 */}
      <Modal
        isOpen={!!mergedPreview}
        onClose={() => setMergedPreview(null)}
        title={
          <div className="flex items-center gap-2 text-sm">
            <Icon name="ri-git-merge-line text-primary" />
            <span>聚合结果预览：{mergedPreview?.title}</span>
          </div>
        }
        maxWidth="4xl"
        footer={
          <div className="flex items-center justify-between w-full">
            <span className="text-xs font-mono text-muted-foreground">
              有效源 {mergedPreview?.data.activeSourceCount || 0} 个，跳过{' '}
              {mergedPreview?.data.skippedSourceCount || 0} 个，合并后共{' '}
              {mergedPreview?.data.nodeCount || 0} 个节点
            </span>
            <Button variant="secondary" size="sm" onClick={() => setMergedPreview(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {mergedPreview && (
          <div className="flex flex-col gap-4">
            {mergedPreview.data.sourceDetails.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {mergedPreview.data.sourceDetails.map(sd => (
                  <div
                    key={sd.id}
                    className="p-2.5 rounded-lg border border-border bg-muted/20 flex items-center justify-between text-xs"
                  >
                    <span className="font-semibold text-foreground truncate">{sd.name}</span>
                    <span
                      className={`font-mono ${
                        sd.status === 'ok'
                          ? 'text-success'
                          : sd.status === 'skipped_exhausted'
                          ? 'text-amber-500'
                          : 'text-danger'
                      }`}
                    >
                      {sd.status === 'ok' ? `${sd.nodeCount} 节点` : sd.message || sd.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <YamlEditor value={mergedPreview.data.yaml} readOnly height="54vh" showLintStatus={false} />
          </div>
        )}
      </Modal>
    </div>
  )
}
