import React, { useState, useMemo } from 'react'
import { Select } from '../../common/Select'
import { Button } from '../../common/Button'
import { Icon } from '../../common/Icon'
import { Switch } from '../../common/Switch'
import {
  ClashConfigObject,
  parseClashRule,
  serializeClashRule
} from './types'

interface RulesSectionProps {
  config: ClashConfigObject
  onUpdate: (patch: ClashConfigObject) => void
}

const RULE_TYPES = [
  'RULE-SET',
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'GEOIP',
  'GEOSITE',
  'DST-PORT',
  'SRC-PORT',
  'PROCESS-NAME',
  'AND',
  'OR',
  'NOT',
  'MATCH'
]

const PAGE_SIZE = 30

export const RulesSection: React.FC<RulesSectionProps> = ({ config, onUpdate }) => {
  const rules: string[] = Array.isArray(config.rules) ? config.rules.map(String) : []
  const groupNames: string[] = Array.isArray(config['proxy-groups'])
    ? config['proxy-groups'].map((g: any) => g?.name).filter(Boolean)
    : []
  const ruleProviderNames: string[] =
    config['rule-providers'] && typeof config['rule-providers'] === 'object'
      ? Object.keys(config['rule-providers'])
      : []

  const targetOptions = useMemo(() => {
    const set = new Set<string>([...groupNames, 'DIRECT', 'REJECT'])
    return Array.from(set).map(v => ({ value: v, label: v }))
  }, [groupNames])

  const [search, setSearch] = useState('')
  const [filterTarget, setFilterTarget] = useState('all')
  const [page, setPage] = useState(1)

  const [newType, setNewType] = useState('DOMAIN-SUFFIX')
  const [newValue, setNewValue] = useState('')
  const [newTarget, setNewTarget] = useState(groupNames[0] || 'DIRECT')
  const [newNoResolve, setNewNoResolve] = useState(false)
  const [insertAtTop, setInsertAtTop] = useState(true)

  const isRuleSetDropdown = newType === 'RULE-SET' && ruleProviderNames.length > 0
  // 派生出与下拉框视觉显示 100% 一致的提交值，彻底消除显示值与提交值不同步问题
  const effectiveNewValue = isRuleSetDropdown
    ? ruleProviderNames.includes(newValue)
      ? newValue
      : ruleProviderNames[0]
    : newValue

  const parsedList = useMemo(
    () => rules.map((r, idx) => ({ idx, parsed: parseClashRule(r) })),
    [rules]
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return parsedList.filter(({ parsed }) => {
      if (filterTarget !== 'all' && parsed.target !== filterTarget) return false
      if (q && !parsed.raw.toLowerCase().includes(q)) return false
      return true
    })
  }, [parsedList, search, filterTarget])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageItems = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const handleAddRule = () => {
    if (newType !== 'MATCH' && !effectiveNewValue.trim()) return
    const ruleLine = serializeClashRule({
      type: newType,
      value: effectiveNewValue,
      target: newTarget || 'DIRECT',
      noResolve: newNoResolve
    })
    const next = insertAtTop ? [ruleLine, ...rules] : [...rules, ruleLine]
    onUpdate({ rules: next })
    if (!isRuleSetDropdown) {
      setNewValue('')
    }
  }

  const handleUpdateRule = (originalIdx: number, nextLine: string) => {
    const next = [...rules]
    next[originalIdx] = nextLine
    onUpdate({ rules: next })
  }

  const handleDeleteRule = (originalIdx: number) => {
    onUpdate({ rules: rules.filter((_, i) => i !== originalIdx) })
  }

  const handleMoveRule = (originalIdx: number, targetIdx: number) => {
    if (targetIdx < 0 || targetIdx >= rules.length || targetIdx === originalIdx) return
    const next = [...rules]
    const [item] = next.splice(originalIdx, 1)
    next.splice(targetIdx, 0, item)
    onUpdate({ rules: next })
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 新增规则条 */}
      <div className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <span className="text-xs font-semibold text-foreground">新增分流规则</span>
          <div className="flex items-center gap-4">
            <Switch
              checked={insertAtTop}
              onChange={setInsertAtTop}
              label="插入到顶部 (高优先级)"
            />
            {newType !== 'MATCH' && (
              <Switch checked={newNoResolve} onChange={setNewNoResolve} label="no-resolve" />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
          <div className="sm:col-span-3">
            <Select
              value={newType}
              onChange={val => {
                setNewType(val)
                if (val === 'RULE-SET' && ruleProviderNames.length > 0) {
                  setNewValue(ruleProviderNames.includes(newValue) ? newValue : ruleProviderNames[0])
                } else if (newType === 'RULE-SET' && val !== 'RULE-SET') {
                  setNewValue('')
                }
              }}
              options={RULE_TYPES.map(t => ({ value: t, label: t }))}
              size="sm"
            />
          </div>

          <div className="sm:col-span-4">
            {newType === 'MATCH' ? (
              <input
                type="text"
                disabled
                value="兜底匹配全部流量"
                className="w-full bg-muted/50 border border-border rounded-lg px-3 py-1.5 text-xs text-muted-foreground"
              />
            ) : isRuleSetDropdown ? (
              <Select
                value={effectiveNewValue}
                onChange={setNewValue}
                options={ruleProviderNames.map(n => ({ value: n, label: n }))}
                size="sm"
              />
            ) : (
              <input
                type="text"
                value={newValue}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={e => setNewValue(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    handleAddRule()
                  }
                }}
                placeholder={
                  newType === 'AND' || newType === 'OR' || newType === 'NOT'
                    ? '例如 ((DOMAIN,a.com),(DST-PORT,443))'
                    : newType === 'IP-CIDR'
                    ? '例如 192.168.0.0/16'
                    : '匹配域名 / 端口 / 进程名'
                }
                className="w-full bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            )}
          </div>

          <div className="sm:col-span-3">
            <Select value={newTarget} onChange={setNewTarget} options={targetOptions} size="sm" />
          </div>

          <div className="sm:col-span-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon="ri-add-line"
              className="w-full"
              onClick={handleAddRule}
            >
              添加
            </Button>
          </div>
        </div>
      </div>

      {/* 筛选栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap flex-1">
          <input
            type="search"
            value={search}
            onChange={e => {
              setSearch(e.target.value)
              setPage(1)
            }}
            placeholder="搜索规则关键词..."
            className="w-full sm:w-64 bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <Select
            value={filterTarget}
            onChange={val => {
              setFilterTarget(val)
              setPage(1)
            }}
            options={[{ value: 'all', label: '全部目标策略' }, ...targetOptions]}
            size="sm"
            width="w-[180px]"
          />
        </div>
        <span className="text-xs font-mono text-muted-foreground">
          共 {filtered.length} / {rules.length} 条规则
        </span>
      </div>

      {/* 规则列表 (采用稳定索引 key，编辑文本不触发卸载失焦) */}
      <div className="flex flex-col gap-1.5 max-h-[460px] overflow-y-auto pr-1">
        {pageItems.length === 0 ? (
          <div className="text-center py-12 text-xs text-muted-foreground">暂无匹配的分流规则</div>
        ) : (
          pageItems.map(({ idx, parsed }) => {
            const isSubRule = parsed.type === 'SUB-RULE'

            return (
              <div
                key={`rule-row-${idx}`}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center px-3 py-2 rounded-lg bg-card border border-card-border text-xs"
              >
                <div className="sm:col-span-2 flex items-center gap-1.5">
                  <span className="font-mono text-muted-foreground w-6 text-right shrink-0">{idx + 1}</span>
                  <span className="px-2 py-0.5 rounded bg-primary/10 text-primary font-mono font-semibold truncate">
                    {parsed.type}
                  </span>
                </div>

                {isSubRule ? (
                  <div className="sm:col-span-7">
                    <input
                      type="text"
                      value={parsed.raw}
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={e => handleUpdateRule(idx, e.target.value)}
                      className="w-full bg-muted/30 border border-border rounded px-2 py-1 font-mono text-xs text-foreground focus:outline-none focus:border-primary"
                    />
                  </div>
                ) : (
                  <>
                    <div className="sm:col-span-4">
                      {parsed.type === 'MATCH' ? (
                        <span className="text-muted-foreground font-mono">全部剩余流量</span>
                      ) : (
                        <input
                          type="text"
                          value={parsed.value}
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          onChange={e =>
                            handleUpdateRule(
                              idx,
                              serializeClashRule({ ...parsed, value: e.target.value })
                            )
                          }
                          className="w-full bg-muted/30 border border-border rounded px-2 py-1 font-mono text-xs text-foreground focus:outline-none focus:border-primary"
                        />
                      )}
                    </div>

                    <div className="sm:col-span-3">
                      <Select
                        value={parsed.target}
                        onChange={val =>
                          handleUpdateRule(idx, serializeClashRule({ ...parsed, target: val }))
                        }
                        options={
                          targetOptions.some(o => o.value === parsed.target)
                            ? targetOptions
                            : [{ value: parsed.target, label: parsed.target }, ...targetOptions]
                        }
                        size="sm"
                      />
                    </div>
                  </>
                )}

                <div className="sm:col-span-3 flex items-center justify-end gap-1">
                  {!isSubRule && parsed.type !== 'MATCH' && (
                    <button
                      type="button"
                      onClick={() =>
                        handleUpdateRule(
                          idx,
                          serializeClashRule({ ...parsed, noResolve: !parsed.noResolve })
                        )
                      }
                      className={`px-1.5 py-0.5 rounded text-xs font-mono border transition-colors ${
                        parsed.noResolve
                          ? 'border-primary bg-primary/15 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                      title="切换 no-resolve"
                    >
                      NR
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleMoveRule(idx, 0)}
                    disabled={idx === 0}
                    className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                    title="置顶"
                  >
                    <Icon name="ri-skip-up-line" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMoveRule(idx, idx - 1)}
                    disabled={idx === 0}
                    className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                    title="上移"
                  >
                    <Icon name="ri-arrow-up-s-line" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMoveRule(idx, idx + 1)}
                    disabled={idx === rules.length - 1}
                    className="p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-30"
                    title="下移"
                  >
                    <Icon name="ri-arrow-down-s-line" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteRule(idx)}
                    className="p-1 rounded text-muted-foreground hover:text-danger"
                    title="删除"
                  >
                    <Icon name="ri-delete-bin-line" />
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* 分页 */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2 border-t border-border text-xs text-muted-foreground">
          <span>
            第 {currentPage} / {totalPages} 页
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setPage(p => Math.max(1, p - 1))}
            >
              上一页
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            >
              下一页
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
