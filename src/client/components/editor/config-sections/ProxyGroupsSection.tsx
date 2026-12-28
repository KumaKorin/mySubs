import React, { useState, useMemo } from 'react'
import { Input } from '../../common/Input'
import { Switch } from '../../common/Switch'
import { Select } from '../../common/Select'
import { Button } from '../../common/Button'
import { Icon } from '../../common/Icon'
import { ClashConfigObject, ProxyGroupItem } from './types'

interface ProxyGroupsSectionProps {
  config: ClashConfigObject
  providerNames: string[]
  onUpdate: (patch: ClashConfigObject) => void
}

const GROUP_TYPES = [
  { value: 'select', label: 'select (手动选择)' },
  { value: 'url-test', label: 'url-test (自动测速)' },
  { value: 'fallback', label: 'fallback (故障转移)' },
  { value: 'load-balance', label: 'load-balance (负载均衡)' }
]

export const ProxyGroupsSection: React.FC<ProxyGroupsSectionProps> = ({
  config,
  providerNames,
  onUpdate
}) => {
  const groups: ProxyGroupItem[] = Array.isArray(config['proxy-groups']) ? config['proxy-groups'] : []
  const staticProxyNames: string[] = Array.isArray(config.proxies)
    ? config.proxies.map((p: any) => p?.name).filter(Boolean)
    : []

  const [selectedIdx, setSelectedIdx] = useState<number>(0)
  const [search, setSearch] = useState('')
  const [customProxyDraft, setCustomProxyDraft] = useState('')

  const safeIdx = groups.length > 0 ? Math.min(selectedIdx, groups.length - 1) : -1
  const currentGroup = safeIdx >= 0 ? groups[safeIdx] : null

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase()
    return groups
      .map((g, idx) => ({ group: g, idx }))
      .filter(({ group }) => !q || String(group.name || '').toLowerCase().includes(q))
  }, [groups, search])

  // 所有可供当前策略组引用的候选节点/策略组名
  const candidateTargets = useMemo(() => {
    const set = new Set<string>(['DIRECT', 'REJECT', ...staticProxyNames])
    for (const g of groups) {
      if (g.name && g.name !== currentGroup?.name) {
        set.add(g.name)
      }
    }
    return Array.from(set)
  }, [groups, staticProxyNames, currentGroup?.name])

  const commitGroups = (nextGroups: ProxyGroupItem[], extraPatch: ClashConfigObject = {}) => {
    onUpdate({
      'proxy-groups': nextGroups,
      ...extraPatch
    })
  }

  const updateCurrentGroup = (partial: Partial<ProxyGroupItem>) => {
    if (safeIdx < 0 || !currentGroup) return
    const next = [...groups]
    const updated = { ...currentGroup, ...partial }
    // 清理未启用或空数组字段，保持 YAML 整洁
    if (Array.isArray(updated.proxies) && updated.proxies.length === 0) delete updated.proxies
    if (Array.isArray(updated.use) && updated.use.length === 0) delete updated.use
    if (!updated.filter) delete updated.filter
    if (!updated['exclude-filter']) delete updated['exclude-filter']
    next[safeIdx] = updated
    commitGroups(next)
  }

  // 修改策略组名称并级联同步 rules 与其他策略组对该策略组名的引用
  const handleRenameGroup = (newName: string) => {
    if (safeIdx < 0 || !currentGroup) return
    const oldName = currentGroup.name
    const nextGroups = groups.map((g, i) => {
      if (i === safeIdx) return { ...g, name: newName }
      if (oldName && Array.isArray(g.proxies) && g.proxies.includes(oldName)) {
        return {
          ...g,
          proxies: g.proxies.map(p => (p === oldName ? newName : p))
        }
      }
      return g
    })

    const extraPatch: ClashConfigObject = {}
    if (oldName && newName && oldName !== newName && Array.isArray(config.rules)) {
      extraPatch.rules = config.rules.map((rule: unknown) => {
        if (typeof rule !== 'string') return rule
        const parts = rule.split(',')
        if (parts.length >= 2) {
          // MATCH,目标 或 TYPE,VALUE,目标(,no-resolve)
          const targetPos = parts[0].trim().toUpperCase() === 'MATCH' ? 1 : 2
          if (parts[targetPos] && parts[targetPos].trim() === oldName) {
            parts[targetPos] = newName
            return parts.join(',')
          }
        }
        return rule
      })
    }
    commitGroups(nextGroups, extraPatch)
  }

  const handleAddGroup = () => {
    const newGroup: ProxyGroupItem = {
      name: `策略组_${groups.length + 1}`,
      type: 'select',
      'include-all': true
    }
    const next = [...groups, newGroup]
    commitGroups(next)
    setSelectedIdx(next.length - 1)
  }

  const handleDuplicateGroup = (idx: number) => {
    const src = groups[idx]
    if (!src) return
    const copy: ProxyGroupItem = {
      ...src,
      name: `${src.name}_副本`,
      proxies: src.proxies ? [...src.proxies] : undefined,
      use: src.use ? [...src.use] : undefined
    }
    const next = [...groups]
    next.splice(idx + 1, 0, copy)
    commitGroups(next)
    setSelectedIdx(idx + 1)
  }

  const handleDeleteGroup = (idx: number) => {
    const next = groups.filter((_, i) => i !== idx)
    commitGroups(next)
    if (selectedIdx >= next.length) {
      setSelectedIdx(Math.max(0, next.length - 1))
    }
  }

  const handleMoveGroup = (idx: number, delta: -1 | 1) => {
    const target = idx + delta
    if (target < 0 || target >= groups.length) return
    const next = [...groups]
    const [item] = next.splice(idx, 1)
    next.splice(target, 0, item)
    commitGroups(next)
    if (selectedIdx === idx) setSelectedIdx(target)
  }

  const toggleProxyMember = (memberName: string) => {
    if (!currentGroup) return
    const list = Array.isArray(currentGroup.proxies) ? [...currentGroup.proxies] : []
    const exists = list.includes(memberName)
    const nextList = exists ? list.filter(x => x !== memberName) : [...list, memberName]
    updateCurrentGroup({ proxies: nextList })
  }

  const moveProxyMember = (memberIdx: number, delta: -1 | 1) => {
    if (!currentGroup || !Array.isArray(currentGroup.proxies)) return
    const target = memberIdx + delta
    if (target < 0 || target >= currentGroup.proxies.length) return
    const nextList = [...currentGroup.proxies]
    const [item] = nextList.splice(memberIdx, 1)
    nextList.splice(target, 0, item)
    updateCurrentGroup({ proxies: nextList })
  }

  const toggleUseProvider = (provName: string) => {
    if (!currentGroup) return
    const list = Array.isArray(currentGroup.use) ? [...currentGroup.use] : []
    const nextList = list.includes(provName)
      ? list.filter(x => x !== provName)
      : [...list, provName]
    updateCurrentGroup({ use: nextList })
  }

  const isAutoTestType =
    currentGroup?.type === 'url-test' ||
    currentGroup?.type === 'fallback' ||
    currentGroup?.type === 'load-balance'

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 min-h-[520px]">
      {/* 左侧列表 */}
      <div className="lg:col-span-4 border-r border-border pr-4 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="搜索策略组..."
            className="flex-1 bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <Button type="button" variant="secondary" size="sm" icon="ri-add-line" onClick={handleAddGroup}>
            新增
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto max-h-[540px] flex flex-col gap-1.5 pr-1">
          {filteredEntries.length === 0 ? (
            <div className="text-center py-10 text-xs text-muted-foreground">暂无匹配策略组</div>
          ) : (
            filteredEntries.map(({ group, idx }) => (
              <div
                key={`${group.name}-${idx}`}
                onClick={() => setSelectedIdx(idx)}
                className={`group p-2.5 rounded-lg border cursor-pointer transition-colors flex items-center justify-between gap-2 ${
                  safeIdx === idx
                    ? 'border-primary bg-primary/10'
                    : 'border-card-border bg-card hover:bg-muted/40'
                }`}
              >
                <div className="min-w-0 flex flex-col gap-0.5">
                  <span className="text-xs font-semibold text-foreground truncate">{group.name || '未命名'}</span>
                  <span className="text-xs font-mono text-muted-foreground">
                    {group.type}
                    {group['include-all'] ? ' | 全部节点' : ''}
                    {Array.isArray(group.proxies) && group.proxies.length > 0
                      ? ` | ${group.proxies.length} 项`
                      : ''}
                  </span>
                </div>

                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      handleMoveGroup(idx, -1)
                    }}
                    disabled={idx === 0}
                    className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                    title="上移"
                  >
                    <Icon name="ri-arrow-up-s-line" />
                  </button>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      handleMoveGroup(idx, 1)
                    }}
                    disabled={idx === groups.length - 1}
                    className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                    title="下移"
                  >
                    <Icon name="ri-arrow-down-s-line" />
                  </button>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      handleDuplicateGroup(idx)
                    }}
                    className="p-1 rounded text-muted-foreground hover:text-foreground"
                    title="复制"
                  >
                    <Icon name="ri-file-copy-line" />
                  </button>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      handleDeleteGroup(idx)
                    }}
                    className="p-1 rounded text-muted-foreground hover:text-danger"
                    title="删除"
                  >
                    <Icon name="ri-delete-bin-line" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 右侧编辑详情 */}
      <div className="lg:col-span-8 flex flex-col gap-4 overflow-y-auto max-h-[600px] pr-1">
        {!currentGroup ? (
          <div className="text-center py-16 text-xs text-muted-foreground">
            选择左侧策略组或点击新增开始编辑
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="策略组名称 (修改将自动同步规则引用)"
                value={currentGroup.name || ''}
                onChange={e => handleRenameGroup(e.target.value)}
              />
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-semibold text-muted-foreground">策略组类型</label>
                <Select
                  value={currentGroup.type || 'select'}
                  onChange={val => {
                    const patch: Partial<ProxyGroupItem> = { type: val }
                    if (val === 'url-test' || val === 'fallback') {
                      if (!currentGroup.url) patch.url = 'https://www.gstatic.com/generate_204'
                      if (!currentGroup.interval) patch.interval = 300
                      if (val === 'url-test' && currentGroup.tolerance === undefined) patch.tolerance = 50
                    }
                    updateCurrentGroup(patch)
                  }}
                  options={GROUP_TYPES}
                  size="sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 p-3 rounded-lg bg-muted/20 border border-border">
              <Switch
                checked={Boolean(currentGroup['include-all'])}
                onChange={val => updateCurrentGroup({ 'include-all': val || undefined })}
                label="包含全部节点与订阅源 (include-all)"
              />
              <Switch
                checked={Boolean(currentGroup.lazy)}
                onChange={val => updateCurrentGroup({ lazy: val || undefined })}
                label="懒测速 (lazy)"
              />
            </div>

            {/* 节点筛选正则 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="节点包含正则 (filter)"
                placeholder="例如 (?i)港|hk|hongkong"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={currentGroup.filter || ''}
                onChange={e => updateCurrentGroup({ filter: e.target.value })}
              />
              <Input
                label="节点排除正则 (exclude-filter)"
                placeholder="例如 官网|流量|到期"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={currentGroup['exclude-filter'] || ''}
                onChange={e => updateCurrentGroup({ 'exclude-filter': e.target.value })}
              />
            </div>

            {/* 测速与负载均衡专属参数 */}
            {isAutoTestType && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-muted/20 border border-border">
                <div className="sm:col-span-2">
                  <Input
                    label="测速地址 (url)"
                    placeholder="https://www.gstatic.com/generate_204"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={currentGroup.url || ''}
                    onChange={e => updateCurrentGroup({ url: e.target.value || undefined })}
                  />
                </div>
                <Input
                  label="测速间隔 (秒)"
                  type="number"
                  placeholder="300"
                  value={currentGroup.interval ?? ''}
                  onChange={e => updateCurrentGroup({ interval: parseInt(e.target.value, 10) || undefined })}
                />
                {currentGroup.type === 'load-balance' ? (
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-semibold text-muted-foreground">均衡算法</label>
                    <Select
                      value={currentGroup.strategy || 'consistent-hashing'}
                      onChange={val => updateCurrentGroup({ strategy: val })}
                      options={[
                        { value: 'consistent-hashing', label: 'consistent-hashing' },
                        { value: 'round-robin', label: 'round-robin' }
                      ]}
                      size="sm"
                    />
                  </div>
                ) : (
                  <Input
                    label="延迟容差 (ms)"
                    type="number"
                    placeholder="50"
                    value={currentGroup.tolerance ?? ''}
                    onChange={e => updateCurrentGroup({ tolerance: parseInt(e.target.value, 10) || undefined })}
                  />
                )}
              </div>
            )}

            {/* 引用 Provider (use) */}
            {providerNames.length > 0 && (
              <div className="flex flex-col gap-2 p-3.5 rounded-xl bg-muted/20 border border-border">
                <span className="text-xs font-semibold text-muted-foreground">指定订阅源 (use，开启 include-all 时可留空)</span>
                <div className="flex flex-wrap gap-1.5">
                  {providerNames.map(pName => {
                    const active = Array.isArray(currentGroup.use) && currentGroup.use.includes(pName)
                    return (
                      <button
                        key={pName}
                        type="button"
                        onClick={() => toggleUseProvider(pName)}
                        className={`px-2.5 py-1 rounded-md border text-xs font-medium transition-colors ${
                          active
                            ? 'border-primary bg-primary/15 text-primary'
                            : 'border-border bg-card text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {active ? '✓ ' : '+ '}
                        {pName}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* 成员列表 (proxies) */}
            <div className="flex flex-col gap-3 p-3.5 rounded-xl bg-muted/20 border border-border">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  成员策略与节点顺序 (proxies，共 {currentGroup.proxies?.length || 0} 项)
                </span>
              </div>

              {/* 已选成员排序列表 */}
              {Array.isArray(currentGroup.proxies) && currentGroup.proxies.length > 0 && (
                <div className="flex flex-col gap-1">
                  {currentGroup.proxies.map((member, mIdx) => (
                    <div
                      key={`${member}-${mIdx}`}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-card border border-card-border text-xs"
                    >
                      <span className="font-medium text-foreground truncate">{member}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveProxyMember(mIdx, -1)}
                          disabled={mIdx === 0}
                          className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                        >
                          <Icon name="ri-arrow-up-s-line" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveProxyMember(mIdx, 1)}
                          disabled={mIdx === currentGroup.proxies!.length - 1}
                          className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                        >
                          <Icon name="ri-arrow-down-s-line" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleProxyMember(member)}
                          className="p-1 rounded text-muted-foreground hover:text-danger"
                        >
                          <Icon name="ri-close-line" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* 手动输入自定义节点名 */}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={customProxyDraft}
                  onChange={e => setCustomProxyDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && customProxyDraft.trim()) {
                      e.preventDefault()
                      toggleProxyMember(customProxyDraft.trim())
                      setCustomProxyDraft('')
                    }
                  }}
                  placeholder="输入自定义节点名或策略组名回车追加"
                  className="flex-1 bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (!customProxyDraft.trim()) return
                    toggleProxyMember(customProxyDraft.trim())
                    setCustomProxyDraft('')
                  }}
                >
                  添加
                </Button>
              </div>

              {/* 点选快捷追加已有策略组 */}
              <div className="flex flex-wrap gap-1.5">
                {candidateTargets
                  .filter(name => !(currentGroup.proxies || []).includes(name))
                  .map(name => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => toggleProxyMember(name)}
                      className="px-2 py-1 rounded-md border border-border bg-card hover:bg-muted text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                      + {name}
                    </button>
                  ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
