import React, { useState, useMemo } from 'react'
import { Icon } from '../common/Icon'
import { YamlEditor } from './YamlEditor'
import { BasicNetworkSection } from './config-sections/BasicNetworkSection'
import { TunSnifferSection } from './config-sections/TunSnifferSection'
import { DnsSection } from './config-sections/DnsSection'
import { ProxyGroupsSection } from './config-sections/ProxyGroupsSection'
import { RulesSection } from './config-sections/RulesSection'
import { RuleProvidersSection } from './config-sections/RuleProvidersSection'
import { ClashConfigObject, dumpClashYaml, parseClashYaml } from './config-sections/types'

interface ConfigVisualEditorProps {
  value: string
  onChange: (nextYaml: string) => void
  providerNames?: string[]
  yamlHeight?: string
  defaultMode?: 'visual' | 'yaml'
}

type SectionKey = 'basic' | 'tun' | 'dns' | 'groups' | 'rules' | 'ruleProviders'

const SECTIONS: { key: SectionKey; label: string; icon: string }[] = [
  { key: 'basic', label: '基础与网络', icon: 'ri-sliders-horizontal-line' },
  { key: 'tun', label: 'TUN 与嗅探', icon: 'ri-shield-check-line' },
  { key: 'dns', label: 'DNS 配置', icon: 'ri-global-line' },
  { key: 'groups', label: '策略组', icon: 'ri-node-tree' },
  { key: 'rules', label: '分流规则', icon: 'ri-route-line' },
  { key: 'ruleProviders', label: '规则集', icon: 'ri-folder-shield-2-line' }
]

export const ConfigVisualEditor: React.FC<ConfigVisualEditorProps> = ({
  value,
  onChange,
  providerNames = [],
  yamlHeight = '64vh',
  defaultMode = 'visual'
}) => {
  const [mode, setMode] = useState<'visual' | 'yaml'>(defaultMode)
  const [activeSection, setActiveSection] = useState<SectionKey>('basic')

  const parsedResult = useMemo(() => parseClashYaml(value), [value])

  const handleUpdateConfig = (patch: ClashConfigObject) => {
    const baseObj = parsedResult.config || {}
    const nextObj: ClashConfigObject = { ...baseObj, ...patch }
    for (const [k, v] of Object.entries(nextObj)) {
      if (v === undefined) delete nextObj[k]
    }
    onChange(dumpClashYaml(nextObj))
  }

  const groupCount = Array.isArray(parsedResult.config?.['proxy-groups'])
    ? parsedResult.config!['proxy-groups'].length
    : 0
  const ruleCount = Array.isArray(parsedResult.config?.rules)
    ? parsedResult.config!.rules.length
    : 0
  const ruleProviderCount =
    parsedResult.config?.['rule-providers'] && typeof parsedResult.config['rule-providers'] === 'object'
      ? Object.keys(parsedResult.config['rule-providers']).length
      : 0

  return (
    <div className="flex flex-col gap-4">
      {/* 顶栏模式切换与概览计数 */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-border">
        <div role="tablist" aria-label="配置文件编辑模式" className="inline-flex items-center p-1 rounded-lg bg-muted/60 border border-border">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'visual'}
            onClick={() => setMode('visual')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center gap-1.5 ${
              mode === 'visual'
                ? 'bg-card text-primary font-semibold border border-card-border'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon name="ri-layout-grid-line" />
            <span>图形化编辑</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'yaml'}
            onClick={() => setMode('yaml')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center gap-1.5 ${
              mode === 'yaml'
                ? 'bg-card text-primary font-semibold border border-card-border'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Icon name="ri-code-s-slash-line" />
            <span>YAML 源码</span>
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono text-muted-foreground">
          <span>策略组 {groupCount}</span>
          <span>规则 {ruleCount}</span>
          <span>规则集 {ruleProviderCount}</span>
        </div>
      </div>

      {mode === 'yaml' ? (
        <YamlEditor value={value} onChange={onChange} height={yamlHeight} />
      ) : parsedResult.error || !parsedResult.config ? (
        <div className="p-6 rounded-xl border border-danger/30 bg-danger/5 flex flex-col gap-3">
          <div className="flex items-center gap-2 text-danger text-sm font-semibold">
            <Icon name="ri-error-warning-line" />
            <span>当前 YAML 存在语法错误，暂时无法进入图形化视图</span>
          </div>
          <p className="text-xs font-mono text-danger/90">{parsedResult.error}</p>
          <div>
            <button
              type="button"
              onClick={() => setMode('yaml')}
              className="px-3 py-1.5 rounded-lg bg-danger text-danger-foreground text-xs font-medium"
            >
              切回 YAML 源码修复
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {/* 横向单行可滚动语义化分区 Tablist */}
          <div
            role="tablist"
            aria-label="配置文件分区"
            className="flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-border"
          >
            {SECTIONS.map(sec => {
              const selected = activeSection === sec.key
              const badge =
                sec.key === 'groups'
                  ? groupCount
                  : sec.key === 'rules'
                  ? ruleCount
                  : sec.key === 'ruleProviders'
                  ? ruleProviderCount
                  : null
              return (
                <button
                  key={sec.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveSection(sec.key)}
                  className={`relative flex-none px-3.5 py-2.5 text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap ${
                    selected
                      ? 'text-primary font-semibold after:content-[""] after:absolute after:inset-x-0 after:bottom-0 after:border-b-2 after:border-primary'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon name={sec.icon} className="text-sm" />
                  <span>{sec.label}</span>
                  {badge !== null && (
                    <span className="px-1.5 py-0.2 rounded-full bg-muted text-muted-foreground font-mono text-xs">
                      {badge}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          {/* 活跃分区内容 */}
          <div role="tabpanel">
            {activeSection === 'basic' && (
              <BasicNetworkSection config={parsedResult.config} onUpdate={handleUpdateConfig} />
            )}
            {activeSection === 'tun' && (
              <TunSnifferSection config={parsedResult.config} onUpdate={handleUpdateConfig} />
            )}
            {activeSection === 'dns' && (
              <DnsSection config={parsedResult.config} onUpdate={handleUpdateConfig} />
            )}
            {activeSection === 'groups' && (
              <ProxyGroupsSection
                config={parsedResult.config}
                providerNames={providerNames}
                onUpdate={handleUpdateConfig}
              />
            )}
            {activeSection === 'rules' && (
              <RulesSection config={parsedResult.config} onUpdate={handleUpdateConfig} />
            )}
            {activeSection === 'ruleProviders' && (
              <RuleProvidersSection config={parsedResult.config} onUpdate={handleUpdateConfig} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
