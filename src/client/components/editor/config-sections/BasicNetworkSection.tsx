import React from 'react'
import { Input } from '../../common/Input'
import { Switch } from '../../common/Switch'
import { Select } from '../../common/Select'
import { ClashConfigObject } from './types'

interface BasicNetworkSectionProps {
  config: ClashConfigObject
  onUpdate: (patch: ClashConfigObject) => void
}

export const BasicNetworkSection: React.FC<BasicNetworkSectionProps> = ({ config, onUpdate }) => {
  const profileCfg = config.profile && typeof config.profile === 'object' ? config.profile : {}

  const updatePort = (key: string, raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) {
      onUpdate({ [key]: undefined })
      return
    }
    const num = parseInt(trimmed, 10)
    if (Number.isFinite(num)) {
      onUpdate({ [key]: num })
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* 端口配置 */}
      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
        <h3 className="text-sm font-semibold text-foreground">代理监听端口</h3>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <Input
            label="Mixed 混合端口"
            type="number"
            placeholder="7893"
            value={config['mixed-port'] ?? ''}
            onChange={e => updatePort('mixed-port', e.target.value)}
          />
          <Input
            label="HTTP 端口"
            type="number"
            placeholder="7890"
            value={config.port ?? ''}
            onChange={e => updatePort('port', e.target.value)}
          />
          <Input
            label="SOCKS5 端口"
            type="number"
            placeholder="7891"
            value={config['socks-port'] ?? ''}
            onChange={e => updatePort('socks-port', e.target.value)}
          />
          <Input
            label="Redir 端口"
            type="number"
            placeholder="7892"
            value={config['redir-port'] ?? ''}
            onChange={e => updatePort('redir-port', e.target.value)}
          />
          <Input
            label="TProxy 端口"
            type="number"
            placeholder="7894"
            value={config['tproxy-port'] ?? ''}
            onChange={e => updatePort('tproxy-port', e.target.value)}
          />
        </div>
      </section>

      {/* 核心网络与连接策略 */}
      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-4">
        <h3 className="text-sm font-semibold text-foreground">核心运行参数</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">运行模式 (mode)</label>
            <Select
              value={config.mode || 'rule'}
              onChange={val => onUpdate({ mode: val })}
              options={[
                { value: 'rule', label: 'rule (规则分流)' },
                { value: 'global', label: 'global (全局代理)' },
                { value: 'direct', label: 'direct (全局直连)' }
              ]}
              size="sm"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">日志级别 (log-level)</label>
            <Select
              value={config['log-level'] || 'info'}
              onChange={val => onUpdate({ 'log-level': val })}
              options={[
                { value: 'silent', label: 'silent' },
                { value: 'error', label: 'error' },
                { value: 'warning', label: 'warning' },
                { value: 'info', label: 'info' },
                { value: 'debug', label: 'debug' }
              ]}
              size="sm"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">进程匹配 (find-process-mode)</label>
            <Select
              value={config['find-process-mode'] || 'strict'}
              onChange={val => onUpdate({ 'find-process-mode': val })}
              options={[
                { value: 'strict', label: 'strict' },
                { value: 'always', label: 'always' },
                { value: 'off', label: 'off' }
              ]}
              size="sm"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">全局 TLS 指纹</label>
            <Select
              value={config['global-client-fingerprint'] || ''}
              onChange={val => onUpdate({ 'global-client-fingerprint': val || undefined })}
              options={[
                { value: '', label: '未指定' },
                { value: 'chrome', label: 'chrome' },
                { value: 'firefox', label: 'firefox' },
                { value: 'safari', label: 'safari' },
                { value: 'ios', label: 'ios' },
                { value: 'edge', label: 'edge' },
                { value: 'random', label: 'random' },
                { value: 'randomized', label: 'randomized' }
              ]}
              size="sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="全局订阅下载 UA (global-ua)"
            placeholder="clash.meta"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={config['global-ua'] || ''}
            onChange={e => onUpdate({ 'global-ua': e.target.value || undefined })}
          />
          <Input
            label="Keep-Alive Idle (秒)"
            type="number"
            placeholder="600"
            value={config['keep-alive-idle'] ?? ''}
            onChange={e => updatePort('keep-alive-idle', e.target.value)}
          />
          <Input
            label="Keep-Alive Interval (秒)"
            type="number"
            placeholder="30"
            value={config['keep-alive-interval'] ?? ''}
            onChange={e => updatePort('keep-alive-interval', e.target.value)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-6 pt-1">
          <Switch
            checked={Boolean(config['allow-lan'])}
            onChange={val => onUpdate({ 'allow-lan': val })}
            label="允许局域网连接 (allow-lan)"
          />
          <Switch
            checked={Boolean(config.ipv6)}
            onChange={val => onUpdate({ ipv6: val })}
            label="启用 IPv6"
          />
          <Switch
            checked={Boolean(config['unified-delay'])}
            onChange={val => onUpdate({ 'unified-delay': val })}
            label="统一延迟测速 (unified-delay)"
          />
          <Switch
            checked={Boolean(config['tcp-concurrent'])}
            onChange={val => onUpdate({ 'tcp-concurrent': val })}
            label="TCP 并发连接 (tcp-concurrent)"
          />
        </div>
      </section>

      {/* 控制面板与持久化 */}
      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-4">
        <h3 className="text-sm font-semibold text-foreground">控制面板与本地缓存</h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Input
            label="控制面板地址 (external-controller)"
            placeholder="0.0.0.0:9090"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={config['external-controller'] || ''}
            onChange={e => onUpdate({ 'external-controller': e.target.value || undefined })}
          />
          <Input
            label="控制面板密钥 (secret)"
            type="password"
            placeholder="留空不设密码"
            value={config.secret ?? ''}
            onChange={e => onUpdate({ secret: e.target.value })}
          />
          <Input
            label="面板静态目录 (external-ui)"
            placeholder="ui"
            value={config['external-ui'] || ''}
            onChange={e => onUpdate({ 'external-ui': e.target.value || undefined })}
          />
        </div>

        <div className="flex flex-wrap items-center gap-6 pt-1">
          <Switch
            checked={Boolean(profileCfg['store-selected'])}
            onChange={val =>
              onUpdate({
                profile: { ...profileCfg, 'store-selected': val }
              })
            }
            label="记住策略组选择 (store-selected)"
          />
          <Switch
            checked={Boolean(profileCfg['store-fake-ip'])}
            onChange={val =>
              onUpdate({
                profile: { ...profileCfg, 'store-fake-ip': val }
              })
            }
            label="持久化 Fake-IP 映射 (store-fake-ip)"
          />
          <Switch
            checked={Boolean(config['geo-auto-update'])}
            onChange={val => onUpdate({ 'geo-auto-update': val })}
            label="自动更新 GeoData"
          />
          <Switch
            checked={Boolean(config['geodata-mode'])}
            onChange={val => onUpdate({ 'geodata-mode': val })}
            label="启用 GeoData 模式"
          />
        </div>
      </section>
    </div>
  )
}
