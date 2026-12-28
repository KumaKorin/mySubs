import React, { useState, useMemo } from 'react'
import { Input } from '../../common/Input'
import { Select } from '../../common/Select'
import { Button } from '../../common/Button'
import { Icon } from '../../common/Icon'
import { ClashConfigObject, RuleProviderItem } from './types'

interface RuleProvidersSectionProps {
  config: ClashConfigObject
  onUpdate: (patch: ClashConfigObject) => void
}

export const RuleProvidersSection: React.FC<RuleProvidersSectionProps> = ({ config, onUpdate }) => {
  const providersObj: Record<string, RuleProviderItem> =
    config['rule-providers'] && typeof config['rule-providers'] === 'object'
      ? config['rule-providers']
      : {}

  const [search, setSearch] = useState('')
  const [newName, setNewName] = useState('')
  const [newBehavior, setNewBehavior] = useState('domain')
  const [newFormat, setNewFormat] = useState('mrs')
  const [newUrl, setNewUrl] = useState('')

  const entries = useMemo(() => {
    const q = search.trim().toLowerCase()
    return Object.entries(providersObj).filter(
      ([name, item]) =>
        !q ||
        name.toLowerCase().includes(q) ||
        String(item?.url || '').toLowerCase().includes(q)
    )
  }, [providersObj, search])

  const updateProvider = (name: string, partial: Partial<RuleProviderItem>) => {
    onUpdate({
      'rule-providers': {
        ...providersObj,
        [name]: {
          ...providersObj[name],
          ...partial
        }
      }
    })
  }

  const handleAdd = () => {
    const cleanName = newName.trim()
    if (!cleanName || !newUrl.trim()) return
    onUpdate({
      'rule-providers': {
        ...providersObj,
        [cleanName]: {
          type: 'http',
          behavior: newBehavior,
          format: newFormat,
          interval: 86400,
          url: newUrl.trim()
        }
      }
    })
    setNewName('')
    setNewUrl('')
  }

  const handleDelete = (name: string) => {
    const next = { ...providersObj }
    delete next[name]
    onUpdate({ 'rule-providers': next })
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 新增规则集 */}
      <div className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
        <span className="text-xs font-semibold text-foreground">新增规则集 (rule-providers)</span>
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <div className="sm:col-span-3">
            <Input
              label="规则集标识名"
              placeholder="例如 openai_domain"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={newName}
              onChange={e => setNewName(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2 flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">类型 (behavior)</label>
            <Select
              value={newBehavior}
              onChange={setNewBehavior}
              options={[
                { value: 'domain', label: 'domain' },
                { value: 'ipcidr', label: 'ipcidr' },
                { value: 'classical', label: 'classical' }
              ]}
              size="sm"
            />
          </div>
          <div className="sm:col-span-2 flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">格式 (format)</label>
            <Select
              value={newFormat}
              onChange={setNewFormat}
              options={[
                { value: 'mrs', label: 'mrs' },
                { value: 'yaml', label: 'yaml' },
                { value: 'text', label: 'text' }
              ]}
              size="sm"
            />
          </div>
          <div className="sm:col-span-3">
            <Input
              label="规则集 URL"
              placeholder="https://raw.githubusercontent.com/..."
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={newUrl}
              onChange={e => setNewUrl(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon="ri-add-line"
              className="w-full"
              onClick={handleAdd}
            >
              添加
            </Button>
          </div>
        </div>
      </div>

      {/* 搜索 */}
      <div className="flex items-center justify-between gap-2">
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="搜索规则集名称或 URL..."
          className="w-full sm:w-72 bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
        />
        <span className="text-xs font-mono text-muted-foreground">共 {entries.length} 个规则集</span>
      </div>

      {/* 列表 */}
      <div className="flex flex-col gap-2 max-h-[460px] overflow-y-auto pr-1">
        {entries.length === 0 ? (
          <div className="text-center py-12 text-xs text-muted-foreground">暂无规则集</div>
        ) : (
          entries.map(([name, item]) => (
            <div
              key={name}
              className="p-3 rounded-lg bg-card border border-card-border flex flex-col gap-2.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono font-semibold text-primary">{name}</span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-xs font-mono text-muted-foreground">
                    {item.behavior || 'domain'}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-muted text-xs font-mono text-muted-foreground">
                    {item.format || 'yaml'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(name)}
                  className="p-1 rounded text-muted-foreground hover:text-danger hover:bg-danger/10"
                  title={`删除规则集 ${name}`}
                >
                  <Icon name="ri-delete-bin-line" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <div className="sm:col-span-6">
                  <input
                    type="text"
                    value={item.url || ''}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={e => updateProvider(name, { url: e.target.value })}
                    className="w-full bg-muted/30 border border-border rounded-lg px-2.5 py-1.5 text-xs font-mono text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div className="sm:col-span-2">
                  <Select
                    value={item.behavior || 'domain'}
                    onChange={val => updateProvider(name, { behavior: val })}
                    options={[
                      { value: 'domain', label: 'domain' },
                      { value: 'ipcidr', label: 'ipcidr' },
                      { value: 'classical', label: 'classical' }
                    ]}
                    size="sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <Select
                    value={item.format || 'mrs'}
                    onChange={val => updateProvider(name, { format: val })}
                    options={[
                      { value: 'mrs', label: 'mrs' },
                      { value: 'yaml', label: 'yaml' },
                      { value: 'text', label: 'text' }
                    ]}
                    size="sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <input
                    type="number"
                    value={item.interval ?? 86400}
                    onChange={e => updateProvider(name, { interval: parseInt(e.target.value, 10) || 86400 })}
                    title="更新间隔 (秒)"
                    className="w-full bg-muted/30 border border-border rounded-lg px-2.5 py-1.5 text-xs font-mono text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
