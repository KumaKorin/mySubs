import React, { useState } from 'react'
import { Input } from '../../common/Input'
import { Switch } from '../../common/Switch'
import { Select } from '../../common/Select'
import { Button } from '../../common/Button'
import { Icon } from '../../common/Icon'
import { ClashConfigObject } from './types'
import { StringListEditor } from './StringListEditor'

interface DnsSectionProps {
  config: ClashConfigObject
  onUpdate: (patch: ClashConfigObject) => void
}

export const DnsSection: React.FC<DnsSectionProps> = ({ config, onUpdate }) => {
  const dns = config.dns && typeof config.dns === 'object' ? config.dns : {}
  const policyObj: Record<string, string | string[]> =
    dns['nameserver-policy'] && typeof dns['nameserver-policy'] === 'object'
      ? dns['nameserver-policy']
      : {}

  const [newPolicyKey, setNewPolicyKey] = useState('')
  const [newPolicyVal, setNewPolicyVal] = useState('')

  const updateDns = (partial: Record<string, any>) => {
    onUpdate({ dns: { ...dns, ...partial } })
  }

  const handleAddPolicy = () => {
    const key = newPolicyKey.trim()
    const vals = newPolicyVal
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    if (!key || vals.length === 0) return
    updateDns({
      'nameserver-policy': {
        ...policyObj,
        [key]: vals.length === 1 ? vals[0] : vals
      }
    })
    setNewPolicyKey('')
    setNewPolicyVal('')
  }

  const handleRemovePolicy = (key: string) => {
    const next = { ...policyObj }
    delete next[key]
    updateDns({
      'nameserver-policy': Object.keys(next).length > 0 ? next : undefined
    })
  }

  return (
    <div className="flex flex-col gap-5">
      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">DNS 基础设置</h3>
          <Switch
            checked={Boolean(dns.enable)}
            onChange={val => updateDns({ enable: val })}
            label="启用内置 DNS"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Input
            label="监听地址 (listen)"
            placeholder="0.0.0.0:1053"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={dns.listen || ''}
            onChange={e => updateDns({ listen: e.target.value || undefined })}
          />

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">增强模式 (enhanced-mode)</label>
            <Select
              value={dns['enhanced-mode'] || 'fake-ip'}
              onChange={val => updateDns({ 'enhanced-mode': val })}
              options={[
                { value: 'fake-ip', label: 'fake-ip' },
                { value: 'redir-host', label: 'redir-host' }
              ]}
              size="sm"
            />
          </div>

          <Input
            label="Fake-IP 网段 (fake-ip-range)"
            placeholder="198.18.0.1/16"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={dns['fake-ip-range'] || ''}
            onChange={e => updateDns({ 'fake-ip-range': e.target.value || undefined })}
          />

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">Fake-IP 过滤模式</label>
            <Select
              value={dns['fake-ip-filter-mode'] || 'blacklist'}
              onChange={val => updateDns({ 'fake-ip-filter-mode': val })}
              options={[
                { value: 'blacklist', label: 'blacklist (黑名单)' },
                { value: 'whitelist', label: 'whitelist (白名单)' }
              ]}
              size="sm"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6">
          <Switch
            checked={Boolean(dns.ipv6)}
            onChange={val => updateDns({ ipv6: val })}
            label="解析 IPv6 (dns.ipv6)"
          />
          <Switch
            checked={Boolean(dns['respect-rules'])}
            onChange={val => updateDns({ 'respect-rules': val })}
            label="遵循分流规则 (respect-rules)"
          />
        </div>
      </section>

      <section className="p-4 rounded-xl bg-muted/20 border border-border grid grid-cols-1 md:grid-cols-2 gap-4">
        <StringListEditor
          label="默认上游 DNS (default-nameserver)"
          values={Array.isArray(dns['default-nameserver']) ? dns['default-nameserver'].map(String) : []}
          onChange={list => updateDns({ 'default-nameserver': list })}
          placeholder="仅填纯 IP，如 223.5.5.5"
          suggestions={['223.5.5.5', '119.29.29.29', '1.1.1.1']}
        />

        <StringListEditor
          label="代理节点域名解析 (proxy-server-nameserver)"
          values={
            Array.isArray(dns['proxy-server-nameserver']) ? dns['proxy-server-nameserver'].map(String) : []
          }
          onChange={list => updateDns({ 'proxy-server-nameserver': list })}
          placeholder="如 223.5.5.5"
          suggestions={['223.5.5.5', '119.29.29.29']}
        />

        <StringListEditor
          label="主解析 DNS (nameserver)"
          values={Array.isArray(dns.nameserver) ? dns.nameserver.map(String) : []}
          onChange={list => updateDns({ nameserver: list })}
          placeholder="支持 DoH / DoT / IP"
          suggestions={[
            '223.5.5.5',
            '119.29.29.29',
            'https://dns.alidns.com/dns-query',
            'https://doh.pub/dns-query'
          ]}
        />

        <StringListEditor
          label="回退 DNS (fallback)"
          values={Array.isArray(dns.fallback) ? dns.fallback.map(String) : []}
          onChange={list => updateDns({ fallback: list.length > 0 ? list : undefined })}
          placeholder="如 https://dns.cloudflare.com/dns-query"
          suggestions={[
            'https://dns.cloudflare.com/dns-query',
            'https://dns.google/dns-query'
          ]}
        />
      </section>

      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-4">
        <StringListEditor
          label="Fake-IP 过滤列表 (fake-ip-filter)"
          values={Array.isArray(dns['fake-ip-filter']) ? dns['fake-ip-filter'].map(String) : []}
          onChange={list => updateDns({ 'fake-ip-filter': list })}
          placeholder="如 +.lan 或 geosite:cn"
          suggestions={['+.lan', '+.local', 'geosite:private', 'geosite:cn']}
        />

        <div className="flex flex-col gap-2 pt-2 border-t border-border/60">
          <span className="text-xs font-semibold text-muted-foreground">域名分流解析策略 (nameserver-policy)</span>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <div className="sm:col-span-5">
              <input
                type="text"
                value={newPolicyKey}
                onChange={e => setNewPolicyKey(e.target.value)}
                placeholder="匹配键，如 rule-set:geolocation-!cn"
                className="w-full bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div className="sm:col-span-5">
              <input
                type="text"
                value={newPolicyVal}
                onChange={e => setNewPolicyVal(e.target.value)}
                placeholder="DNS 列表 (逗号分隔)，如 https://dns.cloudflare.com/dns-query"
                className="w-full bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div className="sm:col-span-2">
              <Button type="button" variant="secondary" size="sm" icon="ri-add-line" className="w-full" onClick={handleAddPolicy}>
                添加策略
              </Button>
            </div>
          </div>

          {Object.keys(policyObj).length > 0 && (
            <div className="flex flex-col gap-1.5 pt-1">
              {Object.entries(policyObj).map(([k, v]) => (
                <div
                  key={k}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-card border border-card-border text-xs font-mono"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 min-w-0">
                    <span className="font-semibold text-primary break-all">{k}</span>
                    <span className="text-muted-foreground break-all">
                      {Array.isArray(v) ? v.join(', ') : String(v)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemovePolicy(k)}
                    className="p-1 rounded text-muted-foreground hover:text-danger hover:bg-danger/10 shrink-0"
                    aria-label={`删除策略 ${k}`}
                  >
                    <Icon name="ri-delete-bin-line" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
