import React, { useState, useEffect } from 'react'
import { Modal } from '../../components/common/Modal'
import { Button } from '../../components/common/Button'
import { Input } from '../../components/common/Input'
import { Switch } from '../../components/common/Switch'
import { Icon } from '../../components/common/Icon'
import { Select } from '../../components/common/Select'
import { YamlEditor } from '../../components/editor/YamlEditor'
import { useToast } from '../../components/common/Toast'
import {
  ManualNodeConfig,
  ManualNodeProtocol,
  ProxyNetwork,
  DEFAULT_PORTS,
  createDefaultNode,
  nodesListToYaml,
  yamlToNodesList,
  parseProxyUris,
  validateManualNode
} from '../../../shared/manual-nodes'

export { yamlToNodesList }

interface ManualNodeModalProps {
  isOpen: boolean
  onClose: () => void
  initialYaml: string
  providerName: string
  onSave: (yaml: string) => void
}

const PROTOCOL_OPTIONS: { value: ManualNodeProtocol; label: string; icon: string }[] = [
  { value: 'socks5', label: 'SOCKS5', icon: 'ri-shuffle-line' },
  { value: 'http', label: 'HTTP / HTTPS', icon: 'ri-global-line' },
  { value: 'ss', label: 'Shadowsocks', icon: 'ri-shield-keyhole-line' },
  { value: 'vmess', label: 'VMess', icon: 'ri-server-line' },
  { value: 'vless', label: 'VLESS', icon: 'ri-flashlight-line' },
  { value: 'trojan', label: 'Trojan', icon: 'ri-lock-line' },
  { value: 'hysteria2', label: 'Hysteria2', icon: 'ri-rocket-line' },
  { value: 'tuic', label: 'TUIC', icon: 'ri-speed-up-line' }
]

const SS_CIPHER_OPTIONS = [
  { value: 'aes-256-gcm', label: 'aes-256-gcm' },
  { value: 'aes-128-gcm', label: 'aes-128-gcm' },
  { value: 'aes-192-gcm', label: 'aes-192-gcm' },
  { value: 'chacha20-ietf-poly1305', label: 'chacha20-ietf-poly1305' },
  { value: 'xchacha20-ietf-poly1305', label: 'xchacha20-ietf-poly1305' },
  { value: '2022-blake3-aes-128-gcm', label: '2022-blake3-aes-128-gcm' },
  { value: '2022-blake3-aes-256-gcm', label: '2022-blake3-aes-256-gcm' },
  { value: '2022-blake3-chacha20-poly1305', label: '2022-blake3-chacha20-poly1305' },
  { value: 'aes-256-cfb', label: 'aes-256-cfb' },
  { value: 'aes-128-cfb', label: 'aes-128-cfb' },
  { value: 'chacha20-ietf', label: 'chacha20-ietf' },
  { value: 'rc4-md5', label: 'rc4-md5' },
  { value: 'none', label: 'none' }
]

const FINGERPRINT_OPTIONS = [
  { value: '', label: '默认 (跟随全局)' },
  { value: 'chrome', label: 'chrome' },
  { value: 'firefox', label: 'firefox' },
  { value: 'safari', label: 'safari' },
  { value: 'ios', label: 'ios' },
  { value: 'android', label: 'android' },
  { value: 'edge', label: 'edge' },
  { value: '360', label: '360' },
  { value: 'qq', label: 'qq' },
  { value: 'random', label: 'random' },
  { value: 'randomized', label: 'randomized' }
]

const NETWORK_OPTIONS_FULL = [
  { value: 'tcp', label: 'TCP' },
  { value: 'ws', label: 'WebSocket (ws)' },
  { value: 'grpc', label: 'gRPC' },
  { value: 'h2', label: 'HTTP/2 (h2)' },
  { value: 'http', label: 'HTTP' }
]

const NETWORK_OPTIONS_TROJAN = [
  { value: 'tcp', label: 'TCP (标准)' },
  { value: 'ws', label: 'WebSocket (ws)' },
  { value: 'grpc', label: 'gRPC' }
]

export const ManualNodeModal: React.FC<ManualNodeModalProps> = ({
  isOpen,
  onClose,
  initialYaml,
  providerName,
  onSave
}) => {
  const { success, error } = useToast()
  const [activeTab, setActiveTab] = useState<'visual' | 'import' | 'yaml'>('visual')
  const [nodes, setNodes] = useState<ManualNodeConfig[]>([])
  const [yamlText, setYamlText] = useState('')
  const [selectedIndex, setSelectedIndex] = useState<number>(-1)
  const [editingNode, setEditingNode] = useState<ManualNodeConfig>(() => createDefaultNode('socks5', '节点-1'))
  const [isDirtyNode, setIsDirtyNode] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [importText, setImportText] = useState('')

  useEffect(() => {
    if (isOpen) {
      const clean = (initialYaml || '').trim() || 'proxies: []'
      setYamlText(clean)
      const parsed = yamlToNodesList(clean)
      setNodes(parsed)
      setFormError(null)
      setImportText('')
      setActiveTab('visual')
      if (parsed.length > 0) {
        setSelectedIndex(0)
        setEditingNode({ ...parsed[0] })
        setIsDirtyNode(false)
      } else {
        setSelectedIndex(-1)
        setEditingNode(createDefaultNode('socks5', '节点-1'))
        setIsDirtyNode(false)
      }
    }
  }, [isOpen, initialYaml])

  const patchEditing = (partial: Partial<ManualNodeConfig>) => {
    setEditingNode(prev => ({ ...prev, ...partial }))
    setIsDirtyNode(true)
    if (formError) setFormError(null)
  }

  // 将当前编辑区同步进节点列表 (返回更新后的数组；若存在未通过校验的脏编辑则返回 null)
  const commitCurrentEditingIfNeeded = (strict: boolean): ManualNodeConfig[] | null => {
    if (!isDirtyNode && selectedIndex >= 0) {
      return nodes
    }
    if (!isDirtyNode && selectedIndex === -1 && !editingNode.server.trim()) {
      return nodes
    }

    const validationErr = validateManualNode(editingNode)
    if (validationErr) {
      if (strict) {
        setFormError(validationErr)
        error(validationErr)
        return null
      }
      return nodes
    }

    let updated: ManualNodeConfig[]
    if (selectedIndex >= 0 && selectedIndex < nodes.length) {
      updated = [...nodes]
      updated[selectedIndex] = { ...editingNode }
    } else {
      updated = [...nodes, { ...editingNode, id: editingNode.id || crypto.randomUUID() }]
      setSelectedIndex(updated.length - 1)
    }
    setNodes(updated)
    setYamlText(nodesListToYaml(updated))
    setIsDirtyNode(false)
    setFormError(null)
    return updated
  }

  const shouldBlockDirtySwitch =
    isDirtyNode && (selectedIndex >= 0 || Boolean(editingNode.server.trim()) || Boolean(editingNode.rawProtocol))

  const handleTabChange = (tab: 'visual' | 'import' | 'yaml') => {
    if (tab === activeTab) return

    if (activeTab === 'visual') {
      if (shouldBlockDirtySwitch) {
        const committed = commitCurrentEditingIfNeeded(true)
        if (!committed) return
        setYamlText(nodesListToYaml(committed))
      } else {
        setYamlText(nodesListToYaml(nodes))
      }
    } else if (activeTab === 'yaml') {
      const parsed = yamlToNodesList(yamlText)
      setNodes(parsed)
      if (parsed.length > 0) {
        setSelectedIndex(0)
        setEditingNode({ ...parsed[0] })
      } else {
        setSelectedIndex(-1)
        setEditingNode(createDefaultNode('socks5', '节点-1'))
      }
      setIsDirtyNode(false)
    }

    setActiveTab(tab)
  }

  const handleApplyNodeChanges = () => {
    const updated = commitCurrentEditingIfNeeded(true)
    if (updated) {
      success(`已更新节点「${editingNode.name}」`)
    }
  }

  const handleSelectNode = (idx: number) => {
    let sourceList = nodes
    if (shouldBlockDirtySwitch) {
      const committed = commitCurrentEditingIfNeeded(true)
      if (!committed) return
      sourceList = committed
    }
    const target = sourceList[idx]
    if (!target) return
    setSelectedIndex(idx)
    setEditingNode({ ...target })
    setIsDirtyNode(false)
    setFormError(null)
  }

  const handleAddNewNode = () => {
    let baseLen = nodes.length
    if (shouldBlockDirtySwitch) {
      const committed = commitCurrentEditingIfNeeded(true)
      if (!committed) return
      baseLen = committed.length
    }
    const fresh = createDefaultNode('vless', `节点-${baseLen + 1}`)
    setEditingNode(fresh)
    setSelectedIndex(-1)
    setIsDirtyNode(true)
    setFormError(null)
  }

  const handleDuplicateNode = (idx: number) => {
    const src = nodes[idx]
    if (!src) return
    const cloned: ManualNodeConfig = {
      ...src,
      id: crypto.randomUUID(),
      name: `${src.name}-副本`
    }
    const updated = [...nodes, cloned]
    setNodes(updated)
    setYamlText(nodesListToYaml(updated))
    setSelectedIndex(updated.length - 1)
    setEditingNode({ ...cloned })
    setIsDirtyNode(false)
  }

  const handleDeleteNode = (idx: number) => {
    const updated = nodes.filter((_, i) => i !== idx)
    setNodes(updated)
    setYamlText(nodesListToYaml(updated))
    if (selectedIndex === idx) {
      if (updated.length > 0) {
        const nextIdx = Math.min(idx, updated.length - 1)
        setSelectedIndex(nextIdx)
        setEditingNode({ ...updated[nextIdx] })
        setIsDirtyNode(false)
      } else {
        setSelectedIndex(-1)
        setEditingNode(createDefaultNode('socks5', '节点-1'))
        setIsDirtyNode(false)
      }
    } else if (selectedIndex > idx) {
      setSelectedIndex(selectedIndex - 1)
    }
  }

  const handleProtocolChange = (nextType: ManualNodeProtocol) => {
    if (!editingNode.rawProtocol && nextType === editingNode.type) return
    const defaults = createDefaultNode(nextType, editingNode.name)
    setEditingNode(prev => ({
      ...defaults,
      id: prev.id,
      name: prev.name,
      server: prev.server,
      port: prev.port && prev.port !== DEFAULT_PORTS[prev.type] ? prev.port : DEFAULT_PORTS[nextType],
      dialerProxy: prev.dialerProxy,
      interfaceName: prev.interfaceName,
      routingMark: prev.routingMark,
      tfo: prev.tfo,
      mptcp: prev.mptcp,
      customFieldsYaml: prev.customFieldsYaml,
      rawProtocol: undefined,
      rawProxy: undefined
    }))
    setIsDirtyNode(true)
    setFormError(null)
  }

  const handleImportLinks = () => {
    if (!importText.trim()) {
      error('请粘贴至少一条分享链接或节点配置')
      return
    }
    const { nodes: parsedNodes, failedLines } = parseProxyUris(importText)
    if (parsedNodes.length === 0) {
      error('未识别到有效节点链接，请检查格式')
      return
    }

    const updated = [...nodes, ...parsedNodes]
    setNodes(updated)
    setYamlText(nodesListToYaml(updated))
    setSelectedIndex(updated.length - parsedNodes.length)
    setEditingNode({ ...parsedNodes[0] })
    setIsDirtyNode(false)
    setImportText('')
    setActiveTab('visual')

    if (failedLines.length > 0) {
      success(`已导入 ${parsedNodes.length} 个节点，跳过 ${failedLines.length} 行无效内容`)
    } else {
      success(`已成功解析导入 ${parsedNodes.length} 个节点`)
    }
  }

  const handleFinalSave = () => {
    let finalYaml = yamlText
    if (activeTab === 'visual') {
      // 若当前有正在编辑且已填写地址的节点，直接保存前自动校验并合并，避免改动丢失
      if (shouldBlockDirtySwitch) {
        const committed = commitCurrentEditingIfNeeded(true)
        if (!committed) return
        finalYaml = nodesListToYaml(committed)
      } else {
        finalYaml = nodesListToYaml(nodes)
      }
    } else if (activeTab === 'import') {
      finalYaml = nodesListToYaml(nodes)
    }

    onSave(finalYaml)
    onClose()
  }

  const showTransportFields =
    !editingNode.rawProtocol &&
    (editingNode.type === 'vmess' || editingNode.type === 'vless' || editingNode.type === 'trojan')

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2 text-sm">
          <Icon name="ri-cpu-line text-primary" />
          <span>手动节点池：{providerName || '未命名'}</span>
        </div>
      }
      maxWidth="6xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <div role="tablist" aria-label="节点编辑模式" className="flex items-center gap-1">
            {[
              { id: 'visual' as const, label: `可视化 (${nodes.length})`, icon: 'ri-list-check-2' },
              { id: 'import' as const, label: '链接导入', icon: 'ri-link' },
              { id: 'yaml' as const, label: 'YAML 源码', icon: 'ri-code-s-slash-line' }
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => handleTabChange(tab.id)}
                className={`relative px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${
                  activeTab === tab.id
                    ? 'bg-primary/10 text-primary after:content-[""] after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <Icon name={tab.icon} />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button variant="primary" size="sm" icon="ri-save-line" onClick={handleFinalSave}>
              应用并保存节点
            </Button>
          </div>
        </div>
      }
    >
      {activeTab === 'yaml' && (
        <div className="flex flex-col gap-2">
          <YamlEditor value={yamlText} onChange={setYamlText} height="60vh" />
        </div>
      )}

      {activeTab === 'import' && (
        <div className="flex flex-col gap-3 h-[60vh]">
          <div className="flex items-center justify-between">
            <label htmlFor="manual-node-uri-import" className="text-xs font-semibold text-foreground">
              粘贴节点分享链接、Base64 订阅内容或 Clash proxies YAML（支持每行一条批量导入）
            </label>
            <span className="text-xs text-muted-foreground font-mono">
              vless / vmess / ss / trojan / hy2 / tuic / socks5 / http
            </span>
          </div>
          <textarea
            id="manual-node-uri-import"
            value={importText}
            onChange={e => setImportText(e.target.value)}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={`vless://uuid@example.com:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=xxx&sid=1234#Reality节点
hy2://password@example.com:443?sni=example.com&insecure=1#Hy2节点
tuic://uuid:password@example.com:443?congestion_control=bbr&alpn=h3#TUIC节点`}
            className="flex-1 w-full p-3 rounded-lg border border-card-border bg-muted/20 text-foreground font-mono text-xs focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
          />
          <div className="flex justify-end">
            <Button variant="primary" size="sm" icon="ri-download-2-line" onClick={handleImportLinks}>
              解析并添加到节点列表
            </Button>
          </div>
        </div>
      )}

      {activeTab === 'visual' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 h-[62vh]">
          {/* 左侧节点列表 */}
          <div className="lg:col-span-4 border-r border-border pr-4 flex flex-col gap-3 overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">节点列表 ({nodes.length})</span>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="sm" icon="ri-link" onClick={() => handleTabChange('import')}>
                  导入
                </Button>
                <Button variant="secondary" size="sm" icon="ri-add-line" onClick={handleAddNewNode}>
                  新增
                </Button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto flex flex-col gap-1.5 pr-1">
              {nodes.length === 0 ? (
                <div className="text-center py-12 text-xs text-muted-foreground">
                  暂无节点，点击上方新增或粘贴链接导入
                </div>
              ) : (
                nodes.map((n, idx) => (
                  <div
                    key={n.id || idx}
                    onClick={() => handleSelectNode(idx)}
                    className={`group p-2.5 rounded-lg border text-left cursor-pointer transition-colors flex items-center justify-between ${
                      selectedIndex === idx
                        ? 'border-primary bg-primary/10'
                        : 'border-card-border hover:bg-muted/50'
                    }`}
                  >
                    <div className="flex flex-col min-w-0 pr-2">
                      <span className="text-xs font-semibold truncate text-foreground">{n.name}</span>
                      <span className="text-xs font-mono text-muted-foreground truncate">
                        <span className="uppercase text-primary font-semibold mr-1.5">
                          {n.rawProtocol || n.type}
                        </span>
                        {n.server}:{n.port}
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation()
                          handleDuplicateNode(idx)
                        }}
                        className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                        title="复制节点"
                      >
                        <Icon name="ri-file-copy-line" />
                      </button>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation()
                          handleDeleteNode(idx)
                        }}
                        className="p-1 rounded text-muted-foreground hover:text-danger hover:bg-danger/10"
                        title="删除节点"
                      >
                        <Icon name="ri-delete-bin-line" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 右侧节点配置表单 */}
          <div className="lg:col-span-8 flex flex-col gap-4 overflow-y-auto pl-1 pr-2">
            <div className="flex items-center justify-between border-b border-border pb-2">
              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Icon name="ri-edit-line text-primary" />
                {selectedIndex >= 0 ? `编辑节点 #${selectedIndex + 1}` : '新建节点'}
                {isDirtyNode && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 text-xs">未提交</span>
                )}
              </span>
              <Button variant="primary" size="sm" icon="ri-check-line" onClick={handleApplyNodeChanges}>
                {selectedIndex >= 0 ? '更新节点' : '确认添加'}
              </Button>
            </div>

            {formError && (
              <div
                role="alert"
                className="px-3 py-2 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs flex items-center gap-2"
              >
                <Icon name="ri-error-warning-line" />
                <span>{formError}</span>
              </div>
            )}

            {/* 协议切换 */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-muted-foreground">代理协议</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {PROTOCOL_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleProtocolChange(opt.value)}
                    className={`px-2.5 py-2 rounded-lg border text-left text-xs font-medium transition-colors flex items-center gap-2 ${
                      !editingNode.rawProtocol && editingNode.type === opt.value
                        ? 'border-primary bg-primary/10 text-primary font-semibold'
                        : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    <Icon name={opt.icon} className="text-sm shrink-0" />
                    <span className="truncate">{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 基础连接参数 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="节点名称"
                placeholder="例如：US-Reality-01"
                value={editingNode.name}
                onChange={e => patchEditing({ name: e.target.value })}
                required
              />
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <Input
                    label="服务器地址"
                    placeholder="IP 或域名"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={editingNode.server}
                    onChange={e => patchEditing({ server: e.target.value })}
                    required
                  />
                </div>
                <Input
                  label="端口"
                  type="number"
                  min={1}
                  max={65535}
                  value={editingNode.port > 0 ? editingNode.port : ''}
                  onChange={e =>
                    patchEditing({
                      port: e.target.value === '' ? 0 : parseInt(e.target.value, 10) || 0
                    })
                  }
                  required
                />
              </div>
            </div>

            {/* 协议专属配置 */}
            <div className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
              <span className="text-xs font-semibold text-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Icon name="ri-settings-4-line text-primary" />
                {editingNode.rawProtocol || editingNode.type} 参数
              </span>

              {editingNode.rawProtocol && (
                <div className="px-3 py-2.5 rounded-lg bg-primary/5 border border-primary/20 text-xs text-muted-foreground flex items-start gap-2">
                  <Icon name="ri-information-line text-primary text-sm shrink-0 mt-0.5" />
                  <span>
                    当前节点使用扩展协议 <b className="font-mono text-foreground">{editingNode.rawProtocol}</b>，保存时会完整保留原始字段；如需修改协议专属参数，请在下方「附加扩展 YAML 字段」或切换到「YAML 源码」标签页编辑。点击上方内置协议按钮可转换为对应协议。
                  </span>
                </div>
              )}

              {/* SOCKS5 / HTTP */}
              {!editingNode.rawProtocol && (editingNode.type === 'socks5' || editingNode.type === 'http') && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="用户名 (可选)"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.username || ''}
                      onChange={e => patchEditing({ username: e.target.value })}
                    />
                    <Input
                      label="密码 (可选)"
                      type="password"
                      value={editingNode.password || ''}
                      onChange={e => patchEditing({ password: e.target.value })}
                    />
                  </div>
                  {editingNode.tls && (
                    <Input
                      label="SNI 域名 (可选)"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.sni || ''}
                      onChange={e => patchEditing({ sni: e.target.value })}
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <Switch checked={!!editingNode.tls} onChange={c => patchEditing({ tls: c })} label="开启 TLS" />
                    {editingNode.type === 'socks5' && (
                      <Switch checked={editingNode.udp !== false} onChange={c => patchEditing({ udp: c })} label="UDP" />
                    )}
                    {editingNode.tls && (
                      <Switch
                        checked={!!editingNode.skipCertVerify}
                        onChange={c => patchEditing({ skipCertVerify: c })}
                        label="跳过证书校验"
                      />
                    )}
                  </div>
                </div>
              )}

              {/* Shadowsocks */}
              {editingNode.type === 'ss' && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">加密算法 (cipher)</label>
                      <Select
                        value={editingNode.cipher || 'aes-256-gcm'}
                        onChange={val => patchEditing({ cipher: val })}
                        options={SS_CIPHER_OPTIONS}
                        size="sm"
                      />
                    </div>
                    <Input
                      label="密码"
                      type="password"
                      value={editingNode.password || ''}
                      onChange={e => patchEditing({ password: e.target.value })}
                      required
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">插件 (plugin)</label>
                      <Select
                        value={editingNode.plugin || ''}
                        onChange={val => patchEditing({ plugin: val })}
                        options={[
                          { value: '', label: '无插件' },
                          { value: 'obfs', label: 'obfs (simple-obfs)' },
                          { value: 'v2ray-plugin', label: 'v2ray-plugin' },
                          { value: 'shadow-tls', label: 'shadow-tls' },
                          { value: 'restls', label: 'restls' }
                        ]}
                        size="sm"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">TLS 指纹 (client-fingerprint)</label>
                      <Select
                        value={editingNode.clientFingerprint || ''}
                        onChange={val => patchEditing({ clientFingerprint: val })}
                        options={FINGERPRINT_OPTIONS}
                        size="sm"
                      />
                    </div>
                  </div>

                  {editingNode.plugin === 'obfs' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-semibold text-muted-foreground">混淆模式 (mode)</label>
                        <Select
                          value={editingNode.pluginMode || 'http'}
                          onChange={val => patchEditing({ pluginMode: val })}
                          options={[
                            { value: 'http', label: 'http' },
                            { value: 'tls', label: 'tls' }
                          ]}
                          size="sm"
                        />
                      </div>
                      <Input
                        label="混淆域名 (host)"
                        placeholder="bing.com"
                        value={editingNode.pluginHost || ''}
                        onChange={e => patchEditing({ pluginHost: e.target.value })}
                      />
                    </div>
                  )}

                  {editingNode.plugin === 'v2ray-plugin' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        label="Host"
                        value={editingNode.pluginHost || ''}
                        onChange={e => patchEditing({ pluginHost: e.target.value })}
                      />
                      <Input
                        label="Path"
                        placeholder="/"
                        value={editingNode.pluginPath || ''}
                        onChange={e => patchEditing({ pluginPath: e.target.value })}
                      />
                      <Switch
                        checked={!!editingNode.pluginTls}
                        onChange={c => patchEditing({ pluginTls: c })}
                        label="插件开启 TLS"
                      />
                      <Switch
                        checked={!!editingNode.skipCertVerify}
                        onChange={c => patchEditing({ skipCertVerify: c })}
                        label="跳过证书校验"
                      />
                    </div>
                  )}

                  {editingNode.plugin === 'shadow-tls' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <Input
                        label="伪装域名 (host)"
                        value={editingNode.pluginHost || ''}
                        onChange={e => patchEditing({ pluginHost: e.target.value })}
                      />
                      <Input
                        label="Shadow-TLS 密码"
                        type="password"
                        value={editingNode.pluginPassword || ''}
                        onChange={e => patchEditing({ pluginPassword: e.target.value })}
                      />
                      <Input
                        label="协议版本"
                        type="number"
                        placeholder="3"
                        value={editingNode.pluginVersion ?? ''}
                        onChange={e => patchEditing({ pluginVersion: e.target.value })}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <Switch checked={editingNode.udp !== false} onChange={c => patchEditing({ udp: c })} label="UDP" />
                    <Switch
                      checked={!!editingNode.udpOverTcp}
                      onChange={c => patchEditing({ udpOverTcp: c })}
                      label="UDP over TCP"
                    />
                  </div>
                </div>
              )}

              {/* VMess */}
              {editingNode.type === 'vmess' && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div className="sm:col-span-2">
                      <Input
                        label="UUID"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={editingNode.uuid || ''}
                        onChange={e => patchEditing({ uuid: e.target.value })}
                        required
                      />
                    </div>
                    <Input
                      label="AlterId"
                      type="number"
                      value={editingNode.alterId || 0}
                      onChange={e => patchEditing({ alterId: Number(e.target.value) || 0 })}
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">加密方式</label>
                      <Select
                        value={editingNode.cipher || 'auto'}
                        onChange={val => patchEditing({ cipher: val })}
                        options={[
                          { value: 'auto', label: 'auto' },
                          { value: 'aes-128-gcm', label: 'aes-128-gcm' },
                          { value: 'chacha20-poly1305', label: 'chacha20-poly1305' },
                          { value: 'zero', label: 'zero' },
                          { value: 'none', label: 'none' }
                        ]}
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">传输协议 (network)</label>
                      <Select
                        value={editingNode.network || 'tcp'}
                        onChange={val => patchEditing({ network: val as ProxyNetwork })}
                        options={NETWORK_OPTIONS_FULL}
                        size="sm"
                      />
                    </div>
                    <Input
                      label="ServerName / SNI"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.servername || ''}
                      onChange={e => patchEditing({ servername: e.target.value, sni: e.target.value })}
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">TLS 指纹</label>
                      <Select
                        value={editingNode.clientFingerprint || ''}
                        onChange={val => patchEditing({ clientFingerprint: val })}
                        options={FINGERPRINT_OPTIONS}
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="ALPN (逗号分隔)"
                      placeholder="h2,http/1.1"
                      value={editingNode.alpn || ''}
                      onChange={e => patchEditing({ alpn: e.target.value })}
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">Packet Encoding</label>
                      <Select
                        value={editingNode.packetEncoding || ''}
                        onChange={val => patchEditing({ packetEncoding: val })}
                        options={[
                          { value: '', label: '默认' },
                          { value: 'xudp', label: 'xudp' },
                          { value: 'packetaddr', label: 'packetaddr' }
                        ]}
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <Switch checked={!!editingNode.tls} onChange={c => patchEditing({ tls: c })} label="开启 TLS" />
                    <Switch checked={editingNode.udp !== false} onChange={c => patchEditing({ udp: c })} label="UDP" />
                    {editingNode.tls && (
                      <Switch
                        checked={!!editingNode.skipCertVerify}
                        onChange={c => patchEditing({ skipCertVerify: c })}
                        label="跳过证书校验"
                      />
                    )}
                  </div>
                </div>
              )}

              {/* VLESS */}
              {editingNode.type === 'vless' && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="UUID"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.uuid || ''}
                      onChange={e => patchEditing({ uuid: e.target.value })}
                      required
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">流控 (flow)</label>
                      <Select
                        value={editingNode.flow || ''}
                        onChange={val => patchEditing({ flow: val })}
                        options={[
                          { value: '', label: '无' },
                          { value: 'xtls-rprx-vision', label: 'xtls-rprx-vision' }
                        ]}
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">传输协议 (network)</label>
                      <Select
                        value={editingNode.network || 'tcp'}
                        onChange={val => patchEditing({ network: val as ProxyNetwork })}
                        options={NETWORK_OPTIONS_FULL}
                        size="sm"
                      />
                    </div>
                    <Input
                      label="ServerName / SNI"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="例如 www.microsoft.com"
                      value={editingNode.servername || ''}
                      onChange={e => patchEditing({ servername: e.target.value, sni: e.target.value })}
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">TLS 指纹 (Reality 必填)</label>
                      <Select
                        value={editingNode.clientFingerprint || (editingNode.realityPublicKey ? 'chrome' : '')}
                        onChange={val => patchEditing({ clientFingerprint: val })}
                        options={FINGERPRINT_OPTIONS}
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="Reality Public Key (pbk)"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="留空则使用普通 TLS"
                      value={editingNode.realityPublicKey || ''}
                      onChange={e => {
                        const pbk = e.target.value
                        patchEditing({
                          realityPublicKey: pbk,
                          tls: pbk.trim() ? true : editingNode.tls,
                          clientFingerprint: pbk.trim() && !editingNode.clientFingerprint ? 'chrome' : editingNode.clientFingerprint
                        })
                      }}
                    />
                    <Input
                      label="Reality Short ID (sid)"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="例如 01ab23cd"
                      value={editingNode.realityShortId || ''}
                      onChange={e => patchEditing({ realityShortId: e.target.value })}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="ALPN (逗号分隔)"
                      placeholder="h2,http/1.1"
                      value={editingNode.alpn || ''}
                      onChange={e => patchEditing({ alpn: e.target.value })}
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">Packet Encoding</label>
                      <Select
                        value={editingNode.packetEncoding || ''}
                        onChange={val => patchEditing({ packetEncoding: val })}
                        options={[
                          { value: '', label: '默认' },
                          { value: 'xudp', label: 'xudp' },
                          { value: 'packetaddr', label: 'packetaddr' }
                        ]}
                        size="sm"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <Switch
                      checked={Boolean(editingNode.realityPublicKey?.trim()) || editingNode.tls !== false}
                      onChange={c => patchEditing({ tls: c })}
                      label="开启 TLS / Reality"
                    />
                    <Switch checked={editingNode.udp !== false} onChange={c => patchEditing({ udp: c })} label="UDP" />
                    {!editingNode.realityPublicKey?.trim() && editingNode.tls !== false && (
                      <Switch
                        checked={!!editingNode.skipCertVerify}
                        onChange={c => patchEditing({ skipCertVerify: c })}
                        label="跳过证书校验"
                      />
                    )}
                  </div>
                </div>
              )}

              {/* Trojan */}
              {editingNode.type === 'trojan' && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="Trojan 密码"
                      type="password"
                      value={editingNode.password || ''}
                      onChange={e => patchEditing({ password: e.target.value })}
                      required
                    />
                    <Input
                      label="SNI 域名"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.sni || ''}
                      onChange={e => patchEditing({ sni: e.target.value, servername: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">传输协议 (network)</label>
                      <Select
                        value={editingNode.network || 'tcp'}
                        onChange={val => patchEditing({ network: val as ProxyNetwork })}
                        options={NETWORK_OPTIONS_TROJAN}
                        size="sm"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">TLS 指纹</label>
                      <Select
                        value={editingNode.clientFingerprint || ''}
                        onChange={val => patchEditing({ clientFingerprint: val })}
                        options={FINGERPRINT_OPTIONS}
                        size="sm"
                      />
                    </div>
                    <Input
                      label="ALPN (逗号分隔)"
                      placeholder="h2,http/1.1"
                      value={editingNode.alpn || ''}
                      onChange={e => patchEditing({ alpn: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <Switch checked={editingNode.udp !== false} onChange={c => patchEditing({ udp: c })} label="UDP" />
                    <Switch
                      checked={!!editingNode.skipCertVerify}
                      onChange={c => patchEditing({ skipCertVerify: c })}
                      label="跳过证书校验"
                    />
                  </div>
                </div>
              )}

              {/* Hysteria2 */}
              {editingNode.type === 'hysteria2' && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="认证密码 (password)"
                      type="password"
                      value={editingNode.password || ''}
                      onChange={e => patchEditing({ password: e.target.value })}
                      required
                    />
                    <Input
                      label="SNI 域名"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.sni || ''}
                      onChange={e => patchEditing({ sni: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Input
                      label="端口跳跃 (ports)"
                      placeholder="如 20000-30000"
                      value={editingNode.ports || ''}
                      onChange={e => patchEditing({ ports: e.target.value })}
                    />
                    <Input
                      label="上行速率 (up)"
                      placeholder="如 50 Mbps"
                      value={editingNode.up || ''}
                      onChange={e => patchEditing({ up: e.target.value })}
                    />
                    <Input
                      label="下行速率 (down)"
                      placeholder="如 200 Mbps"
                      value={editingNode.down || ''}
                      onChange={e => patchEditing({ down: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">混淆 (obfs)</label>
                      <Select
                        value={editingNode.obfs || ''}
                        onChange={val => patchEditing({ obfs: val })}
                        options={[
                          { value: '', label: '关闭' },
                          { value: 'salamander', label: 'salamander' }
                        ]}
                        size="sm"
                      />
                    </div>
                    {editingNode.obfs === 'salamander' && (
                      <Input
                        label="混淆密码 (obfs-password)"
                        type="password"
                        value={editingNode.obfsPassword || ''}
                        onChange={e => patchEditing({ obfsPassword: e.target.value })}
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="证书指纹 (fingerprint)"
                      value={editingNode.fingerprint || ''}
                      onChange={e => patchEditing({ fingerprint: e.target.value })}
                    />
                    <Input
                      label="ALPN (逗号分隔)"
                      placeholder="h3"
                      value={editingNode.alpn || ''}
                      onChange={e => patchEditing({ alpn: e.target.value })}
                    />
                  </div>
                  <div className="pt-1">
                    <Switch
                      checked={!!editingNode.skipCertVerify}
                      onChange={c => patchEditing({ skipCertVerify: c })}
                      label="跳过证书校验"
                    />
                  </div>
                </div>
              )}

              {/* TUIC */}
              {editingNode.type === 'tuic' && (
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="UUID (TUIC v5)"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.uuid || ''}
                      onChange={e => patchEditing({ uuid: e.target.value })}
                      required
                    />
                    <Input
                      label="Password (TUIC v5)"
                      type="password"
                      value={editingNode.password || ''}
                      onChange={e => patchEditing({ password: e.target.value })}
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Input
                      label="SNI 域名"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={editingNode.sni || ''}
                      onChange={e => patchEditing({ sni: e.target.value })}
                    />
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">拥塞控制</label>
                      <Select
                        value={editingNode.congestionController || 'bbr'}
                        onChange={val => patchEditing({ congestionController: val })}
                        options={[
                          { value: 'bbr', label: 'bbr' },
                          { value: 'cubic', label: 'cubic' },
                          { value: 'new_reno', label: 'new_reno' }
                        ]}
                        size="sm"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-semibold text-muted-foreground">UDP 中继模式</label>
                      <Select
                        value={editingNode.udpRelayMode || 'native'}
                        onChange={val => patchEditing({ udpRelayMode: val })}
                        options={[
                          { value: 'native', label: 'native' },
                          { value: 'quic', label: 'quic' }
                        ]}
                        size="sm"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Input
                      label="ALPN (默认 h3)"
                      placeholder="h3"
                      value={editingNode.alpn ?? ''}
                      onChange={e => patchEditing({ alpn: e.target.value })}
                    />
                    <Input
                      label="Token (仅 TUIC v4 可选)"
                      type="password"
                      value={editingNode.token || ''}
                      onChange={e => patchEditing({ token: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-5 pt-1">
                    <Switch
                      checked={!!editingNode.skipCertVerify}
                      onChange={c => patchEditing({ skipCertVerify: c })}
                      label="跳过证书校验"
                    />
                    <Switch
                      checked={!!editingNode.reduceRtt}
                      onChange={c => patchEditing({ reduceRtt: c })}
                      label="Reduce RTT"
                    />
                    <Switch
                      checked={!!editingNode.disableSni}
                      onChange={c => patchEditing({ disableSni: c })}
                      label="禁用 SNI"
                    />
                  </div>
                </div>
              )}

              {/* 传输层参数区 (WS / gRPC / H2 / HTTP) */}
              {showTransportFields && editingNode.network === 'ws' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/60">
                  <Input
                    label="WebSocket Path"
                    placeholder="/"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={editingNode.wsPath ?? ''}
                    onChange={e => patchEditing({ wsPath: e.target.value })}
                  />
                  <Input
                    label="WebSocket Host 请求头"
                    placeholder="CDN 伪装域名"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={editingNode.wsHost || ''}
                    onChange={e => patchEditing({ wsHost: e.target.value })}
                  />
                </div>
              )}

              {showTransportFields && editingNode.network === 'grpc' && (
                <div className="pt-2 border-t border-border/60">
                  <Input
                    label="gRPC Service Name"
                    placeholder="例如 grpc-service"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={editingNode.grpcServiceName || ''}
                    onChange={e => patchEditing({ grpcServiceName: e.target.value })}
                  />
                </div>
              )}

              {showTransportFields && editingNode.network === 'h2' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/60">
                  <Input
                    label="HTTP/2 Path"
                    placeholder="/"
                    value={editingNode.h2Path ?? ''}
                    onChange={e => patchEditing({ h2Path: e.target.value })}
                  />
                  <Input
                    label="HTTP/2 Host (逗号分隔)"
                    placeholder="example.com"
                    value={editingNode.h2Host || ''}
                    onChange={e => patchEditing({ h2Host: e.target.value })}
                  />
                </div>
              )}

              {showTransportFields && editingNode.network === 'http' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/60">
                  <Input
                    label="HTTP Path (逗号分隔)"
                    placeholder="/"
                    value={editingNode.httpPath ?? ''}
                    onChange={e => patchEditing({ httpPath: e.target.value })}
                  />
                  <Input
                    label="HTTP Host (逗号分隔)"
                    placeholder="example.com"
                    value={editingNode.httpHost || ''}
                    onChange={e => patchEditing({ httpHost: e.target.value })}
                  />
                </div>
              )}
            </div>

            {/* 链式代理与高级扩展 */}
            <div className="p-4 rounded-xl bg-muted/20 border border-border flex flex-col gap-3">
              <span className="text-xs font-semibold text-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Icon name="ri-links-line text-primary" />
                链式代理与高级参数
              </span>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="前置代理 (dialer-proxy)"
                  placeholder="节点名或策略组名"
                  value={editingNode.dialerProxy || ''}
                  onChange={e => patchEditing({ dialerProxy: e.target.value })}
                />
                <Input
                  label="绑定网卡 (interface-name)"
                  placeholder="例如 eth0"
                  value={editingNode.interfaceName || ''}
                  onChange={e => patchEditing({ interfaceName: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <Input
                  label="路由标记 (routing-mark)"
                  placeholder="例如 666"
                  value={editingNode.routingMark !== undefined ? String(editingNode.routingMark) : ''}
                  onChange={e => patchEditing({ routingMark: e.target.value })}
                />
                <div className="flex flex-wrap items-center gap-5 pt-4">
                  <Switch checked={!!editingNode.tfo} onChange={c => patchEditing({ tfo: c })} label="TFO" />
                  <Switch checked={!!editingNode.mptcp} onChange={c => patchEditing({ mptcp: c })} label="MPTCP" />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="node-custom-fields-yaml" className="text-xs font-semibold text-muted-foreground">
                  附加扩展 YAML 字段 (自动深度合并)
                </label>
                <textarea
                  id="node-custom-fields-yaml"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full h-20 p-2.5 rounded-lg border border-card-border bg-card text-foreground font-mono text-xs focus:outline-none focus:ring-2 focus:ring-primary/30 resize-y"
                  placeholder={`smux:\n  enabled: true`}
                  value={editingNode.customFieldsYaml || ''}
                  onChange={e => patchEditing({ customFieldsYaml: e.target.value })}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
