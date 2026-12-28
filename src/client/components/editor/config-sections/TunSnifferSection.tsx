import React, { useState, useEffect } from 'react'
import { Input } from '../../common/Input'
import { Switch } from '../../common/Switch'
import { Select } from '../../common/Select'
import { ClashConfigObject } from './types'
import { StringListEditor } from './StringListEditor'

interface TunSnifferSectionProps {
  config: ClashConfigObject
  onUpdate: (patch: ClashConfigObject) => void
}

function formatPortsList(ports: unknown): string {
  if (!Array.isArray(ports)) return ''
  return ports.map(String).join(', ')
}

export const TunSnifferSection: React.FC<TunSnifferSectionProps> = ({ config, onUpdate }) => {
  const tun = config.tun && typeof config.tun === 'object' ? config.tun : {}
  const sniffer = config.sniffer && typeof config.sniffer === 'object' ? config.sniffer : {}
  const sniffProtocols = sniffer.sniff && typeof sniffer.sniff === 'object' ? sniffer.sniff : {}

  const httpPortsStr = formatPortsList(sniffProtocols.HTTP?.ports)
  const tlsPortsStr = formatPortsList(sniffProtocols.TLS?.ports)
  const quicPortsStr = formatPortsList(sniffProtocols.QUIC?.ports)

  // 独立维护端口原始输入草稿，支持自由输入 "443, 8443" 而在失焦或回车时解析回配置数组
  const [portDrafts, setPortDrafts] = useState({
    HTTP: httpPortsStr,
    TLS: tlsPortsStr,
    QUIC: quicPortsStr
  })

  useEffect(() => {
    setPortDrafts({
      HTTP: httpPortsStr,
      TLS: tlsPortsStr,
      QUIC: quicPortsStr
    })
  }, [httpPortsStr, tlsPortsStr, quicPortsStr])

  const updateTun = (partial: Record<string, any>) => {
    onUpdate({ tun: { ...tun, ...partial } })
  }

  const updateSniffer = (partial: Record<string, any>) => {
    onUpdate({ sniffer: { ...sniffer, ...partial } })
  }

  const commitSniffPorts = (proto: 'HTTP' | 'TLS' | 'QUIC', raw: string) => {
    const list = raw
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => (/^\d+$/.test(s) ? Number(s) : s))
    const currentProto =
      sniffProtocols[proto] && typeof sniffProtocols[proto] === 'object' ? sniffProtocols[proto] : {}
    updateSniffer({
      sniff: {
        ...sniffProtocols,
        [proto]: {
          ...currentProto,
          ports: list
        }
      }
    })
  }

  return (
    <div className="flex flex-col gap-5">
      {/* TUN 虚拟网卡配置 */}
      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">TUN 虚拟网卡</h3>
          <Switch
            checked={Boolean(tun.enable)}
            onChange={val => updateTun({ enable: val })}
            label="启用 TUN"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-muted-foreground">网络协议栈 (stack)</label>
            <Select
              value={tun.stack || 'mixed'}
              onChange={val => updateTun({ stack: val })}
              options={[
                { value: 'mixed', label: 'mixed (推荐)' },
                { value: 'system', label: 'system' },
                { value: 'gvisor', label: 'gvisor' }
              ]}
              size="sm"
            />
          </div>
          <Input
            label="MTU"
            type="number"
            placeholder="1500"
            value={tun.mtu ?? ''}
            onChange={e => updateTun({ mtu: parseInt(e.target.value, 10) || undefined })}
          />
          <Input
            label="设备名 (device，可选)"
            placeholder="utun"
            value={tun.device || ''}
            onChange={e => updateTun({ device: e.target.value || undefined })}
          />
        </div>

        <div className="flex flex-wrap items-center gap-6">
          <Switch
            checked={Boolean(tun['auto-route'])}
            onChange={val => updateTun({ 'auto-route': val })}
            label="auto-route"
          />
          <Switch
            checked={Boolean(tun['auto-redirect'])}
            onChange={val => updateTun({ 'auto-redirect': val })}
            label="auto-redirect"
          />
          <Switch
            checked={Boolean(tun['auto-detect-interface'])}
            onChange={val => updateTun({ 'auto-detect-interface': val })}
            label="auto-detect-interface"
          />
          <Switch
            checked={Boolean(tun['strict-route'])}
            onChange={val => updateTun({ 'strict-route': val })}
            label="strict-route"
          />
        </div>

        <StringListEditor
          label="DNS 劫持列表 (dns-hijack)"
          values={Array.isArray(tun['dns-hijack']) ? tun['dns-hijack'].map(String) : []}
          onChange={list => updateTun({ 'dns-hijack': list })}
          placeholder="例如 any:53"
          suggestions={['any:53', 'tcp://any:53']}
        />
      </section>

      {/* Sniffer 流量嗅探 */}
      <section className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-foreground">流量嗅探 (Sniffer)</h3>
          <Switch
            checked={Boolean(sniffer.enable)}
            onChange={val => updateSniffer({ enable: val })}
            label="启用嗅探"
          />
        </div>

        <div className="flex flex-wrap items-center gap-6">
          <Switch
            checked={Boolean(sniffer['override-destination'])}
            onChange={val => updateSniffer({ 'override-destination': val })}
            label="覆盖目标地址 (override-destination)"
          />
          <Switch
            checked={Boolean(sniffer['parse-pure-ip'])}
            onChange={val => updateSniffer({ 'parse-pure-ip': val })}
            label="解析纯 IP 流量 (parse-pure-ip)"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(['HTTP', 'TLS', 'QUIC'] as const).map(proto => (
            <Input
              key={proto}
              label={`${proto} 嗅探端口 (逗号分隔，失焦生效)`}
              placeholder={proto === 'HTTP' ? '80, 8080-8880' : '443, 8443'}
              value={portDrafts[proto]}
              onChange={e => setPortDrafts(prev => ({ ...prev, [proto]: e.target.value }))}
              onBlur={e => commitSniffPorts(proto, e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  commitSniffPorts(proto, portDrafts[proto])
                }
              }}
            />
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <StringListEditor
            label="强制嗅探域名 (force-domain)"
            values={Array.isArray(sniffer['force-domain']) ? sniffer['force-domain'].map(String) : []}
            onChange={list => updateSniffer({ 'force-domain': list })}
            placeholder="例如 +.v2ex.com"
          />
          <StringListEditor
            label="跳过嗅探域名 (skip-domain)"
            values={Array.isArray(sniffer['skip-domain']) ? sniffer['skip-domain'].map(String) : []}
            onChange={list => updateSniffer({ 'skip-domain': list })}
            placeholder="例如 +.apple.com"
          />
        </div>
      </section>
    </div>
  )
}
