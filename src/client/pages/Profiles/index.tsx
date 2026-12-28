import React, { useState, useEffect, useMemo } from 'react'
import { useAppData } from '../../context/DataContext'
import { Profile, ProfileProxySettings, ProfileProviderOverride } from '../../types'
import { Icon } from '../../components/common/Icon'
import { Button } from '../../components/common/Button'
import { Switch } from '../../components/common/Switch'
import { Select } from '../../components/common/Select'
import { ConfigVisualEditor } from '../../components/editor/ConfigVisualEditor'
import { apiRequest } from '../../services/api'
import { useToast } from '../../components/common/Toast'
import { useDialog } from '../../context/DialogContext'
import { Modal } from '../../components/common/Modal'
import { Link } from 'react-router-dom'

function generateHexToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

export const ProfilesPage: React.FC = () => {
  const { data, setProfiles, activeProfileId, setActiveProfileId } = useAppData()
  const { success, error } = useToast()
  const { confirm, prompt, alert } = useDialog()

  const profiles = data?.profiles || []
  const providersPool = data?.providersPool || []
  const publicOrigin = data?.publicOrigin || window.location.origin
  const prefix = data?.prefix || ''
  const globalSettings = data?.settings || {}

  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const [credentialModalOpen, setCredentialModalOpen] = useState(false)

  const currentProfile = profiles.find(p => p.id === activeProfileId) || profiles[0] || null

  useEffect(() => {
    if ((!activeProfileId || !profiles.some(p => p.id === activeProfileId)) && profiles.length > 0) {
      setActiveProfileId(profiles[0].id)
    }
  }, [profiles, activeProfileId, setActiveProfileId])

  const providerNames = useMemo(
    () => providersPool.map(p => p.name).filter(Boolean),
    [providersPool]
  )

  const validProviderIds = useMemo(
    () => new Set(providersPool.map(p => p.id)),
    [providersPool]
  )

  const updateCurrentProfile = (fields: Partial<Profile>) => {
    if (!currentProfile) return
    const updated = profiles.map(p => (p.id === currentProfile.id ? { ...p, ...fields } : p))
    setProfiles(updated)
  }

  const updateProxySettings = (partial: Partial<ProfileProxySettings>) => {
    if (!currentProfile) return
    const currentSettings = currentProfile.settings || {}
    const currentProxy = currentSettings.proxySettings || { mode: 'inherit' }
    updateCurrentProfile({
      settings: {
        ...currentSettings,
        proxySettings: {
          ...currentProxy,
          ...partial
        }
      }
    })
  }

  const updateProviderOverride = (providerId: string, partial: Partial<ProfileProviderOverride>) => {
    if (!currentProfile) return
    const currentSettings = currentProfile.settings || {}
    const currentOverrides = currentSettings.providerOverrides || {}
    const existing = currentOverrides[providerId] || {}
    updateCurrentProfile({
      settings: {
        ...currentSettings,
        providerOverrides: {
          ...currentOverrides,
          [providerId]: {
            ...existing,
            ...partial
          }
        }
      }
    })
  }

  const realSubUrl = currentProfile
    ? `${publicOrigin}${prefix}/sub?token=${encodeURIComponent(currentProfile.token || '')}`
    : ''

  const handleCopySubUrl = async () => {
    if (!realSubUrl) return
    await navigator.clipboard.writeText(realSubUrl)
    setCopied(true)
    success('订阅链接已复制')
    setTimeout(() => setCopied(false), 2000)
  }

  const handleRegenToken = async () => {
    const confirmed = await confirm({
      title: '重置订阅 Token',
      message: '重置后旧订阅链接立即失效，客户端需要更新为新链接。确定重置吗？',
      variant: 'danger',
      confirmText: '确认重置'
    })
    if (!confirmed) return

    updateCurrentProfile({ token: generateHexToken(32) })
    success('已生成新 Token，点击保存后生效')
  }

  const handleCreateProfile = async () => {
    const name = await prompt({
      title: '新建 Profile',
      message: '输入新 Profile 名称：',
      defaultValue: `Profile_${profiles.length + 1}`,
      placeholder: '例如：手机订阅'
    })

    if (!name || !name.trim()) return

    const newP: Profile = {
      id: crypto.randomUUID(),
      name: name.trim(),
      token: generateHexToken(32),
      useGlobalYaml: true,
      customBaseYaml: '',
      enabledProviderIds: providersPool.map(p => p.id),
      settings: {},
      createdAt: Date.now()
    }

    const updated = [...profiles, newP]
    setProfiles(updated)
    setActiveProfileId(newP.id)
    success(`已创建「${newP.name}」，点击保存提交`)
  }

  const handleDeleteProfile = async () => {
    if (!currentProfile) return
    if (profiles.length <= 1) {
      await alert('至少保留一个 Profile 配置', '无法删除')
      return
    }

    const confirmed = await confirm({
      title: '删除 Profile',
      message: `确定删除「${currentProfile.name}」吗？删除后对应订阅链接立即失效。`,
      variant: 'danger',
      confirmText: '确认删除'
    })

    if (confirmed) {
      const remaining = profiles.filter(p => p.id !== currentProfile.id)
      setProfiles(remaining)
      setActiveProfileId(remaining[0].id)
      success(`已删除「${currentProfile.name}」，点击保存提交`)
    }
  }

  const toggleProvider = (providerId: string, enabled: boolean) => {
    if (!currentProfile) return
    let ids = (currentProfile.enabledProviderIds || []).filter(id => validProviderIds.has(id))
    if (enabled) {
      if (!ids.includes(providerId)) ids.push(providerId)
    } else {
      ids = ids.filter(id => id !== providerId)
    }
    updateCurrentProfile({ enabledProviderIds: ids })
  }

  const handleSave = async () => {
    const proxySettings = currentProfile?.settings?.proxySettings
    if (proxySettings?.mode === 'custom' && proxySettings.githubProxyMode === 'proxy') {
      if (!proxySettings.proxyUrlTemplate || !proxySettings.proxyUrlTemplate.includes('{url}')) {
        await alert('请先填写包含 {url} 占位符的代理模板', '配置校验失败')
        return
      }
    }

    const sanitizedProfiles = profiles.map(p => ({
      ...p,
      enabledProviderIds: (p.enabledProviderIds || []).filter(id => validProviderIds.has(id))
    }))

    setSaving(true)
    try {
      const res = await apiRequest('/api/profiles', {
        method: 'POST',
        body: JSON.stringify({ profiles: sanitizedProfiles })
      })

      if (res.success) {
        setProfiles(sanitizedProfiles)
        success('Profile 配置已保存')
      } else {
        error(res.error || '保存失败')
      }
    } finally {
      setSaving(false)
    }
  }

  if (!currentProfile) {
    return (
      <div className="text-center py-20 text-muted-foreground">
        <p className="text-sm">暂无 Profile 配置</p>
        <Button variant="primary" className="mt-4" onClick={handleCreateProfile}>
          新建 Profile
        </Button>
      </div>
    )
  }

  // 仅统计资源池中仍然存在的有效 Provider，避免已删除源继续留在计数器中
  const enabledSet = new Set(
    (currentProfile.enabledProviderIds || []).filter(id => validProviderIds.has(id))
  )

  return (
    <div className="flex flex-col gap-5">
      {/* 顶部操作与切换栏 */}
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-card border border-card-border">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Select
            value={currentProfile.id}
            onChange={val => setActiveProfileId(val)}
            options={profiles.map(p => ({
              value: p.id,
              label: p.name || '未命名 Profile',
              icon: 'ri-user-settings-line'
            }))}
            width="w-[200px]"
            size="sm"
          />
          <Button variant="secondary" size="sm" icon="ri-add-line" onClick={handleCreateProfile}>
            新建
          </Button>
          <Button variant="danger" size="sm" icon="ri-delete-bin-line" onClick={handleDeleteProfile}>
            删除
          </Button>
        </div>

        <Button variant="primary" size="md" icon="ri-save-line" loading={saving} onClick={handleSave}>
          保存配置
        </Button>
      </div>

      {/* 名称与订阅快捷操作 */}
      <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex-1 w-full sm:max-w-md flex flex-col gap-1.5">
          <label htmlFor="profile-name-input" className="text-xs font-semibold text-muted-foreground">
            Profile 名称
          </label>
          <input
            id="profile-name-input"
            type="text"
            value={currentProfile.name || ''}
            onChange={e => updateCurrentProfile({ name: e.target.value })}
            placeholder="输入配置名称"
            className="w-full bg-muted/40 border border-border rounded-lg px-3 py-2 text-sm font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto justify-end flex-wrap">
          <Button
            variant="primary"
            size="md"
            icon={copied ? 'ri-check-line' : 'ri-file-copy-line'}
            onClick={handleCopySubUrl}
          >
            {copied ? '已复制' : '复制订阅'}
          </Button>
          <Button variant="secondary" size="md" icon="ri-refresh-line" onClick={handleRegenToken}>
            重置 Token
          </Button>
          <button
            type="button"
            onClick={() => setCredentialModalOpen(true)}
            className="p-2 rounded-lg border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            title="查看订阅凭证"
            aria-label="查看订阅凭证"
          >
            <Icon name="ri-eye-line" className="text-base" />
          </button>
        </div>
      </div>

      {/* 凭证 Modal */}
      <Modal
        isOpen={credentialModalOpen}
        onClose={() => setCredentialModalOpen(false)}
        title={
          <div className="flex items-center gap-2 text-sm">
            <Icon name="ri-shield-keyhole-line text-primary" />
            <span>「{currentProfile.name}」订阅凭证</span>
          </div>
        }
        maxWidth="2xl"
        footer={
          <div className="flex justify-end w-full">
            <Button variant="secondary" size="sm" onClick={() => setCredentialModalOpen(false)}>
              关闭
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4 py-1">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-foreground">
              <span>订阅链接</span>
              <button type="button" onClick={handleCopySubUrl} className="text-primary hover:underline">
                复制链接
              </button>
            </div>
            <textarea
              readOnly
              rows={3}
              value={realSubUrl}
              className="w-full bg-muted/50 border border-border rounded-lg p-2.5 text-xs font-mono text-foreground select-all"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-foreground">
              <span>Token</span>
              <button
                type="button"
                onClick={async () => {
                  if (currentProfile.token) {
                    await navigator.clipboard.writeText(currentProfile.token)
                    success('Token 已复制')
                  }
                }}
                className="text-primary hover:underline"
              >
                复制 Token
              </button>
            </div>
            <input
              type="text"
              readOnly
              value={currentProfile.token || ''}
              className="w-full bg-muted/50 border border-border rounded-lg px-3 py-2 text-xs font-mono text-muted-foreground select-all"
            />
          </div>
        </div>
      </Modal>

      {/* Profile 代理与加速覆盖 */}
      <div className="p-4 rounded-xl bg-card border border-card-border flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Icon name="ri-git-merge-line text-primary text-base" />
            <h3 className="font-semibold text-sm text-foreground">代理与 GitHub 规则加速</h3>
          </div>

          <div className="flex items-center gap-1 bg-muted p-1 rounded-lg self-start sm:self-auto">
            <button
              type="button"
              onClick={() => updateProxySettings({ mode: 'inherit' })}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                (currentProfile.settings?.proxySettings?.mode || 'inherit') === 'inherit'
                  ? 'bg-card text-foreground border border-card-border'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              继承全局
            </button>
            <button
              type="button"
              onClick={() => updateProxySettings({ mode: 'custom' })}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                currentProfile.settings?.proxySettings?.mode === 'custom'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              独立覆盖
            </button>
          </div>
        </div>

        {(currentProfile.settings?.proxySettings?.mode || 'inherit') === 'inherit' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 rounded-lg bg-muted/30 border border-border text-xs">
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">请求代理模板</span>
              <span className="font-mono text-foreground break-all">
                {globalSettings.proxyUrlTemplate || '未配置'}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">GitHub 加速</span>
              <span className="font-medium text-foreground">
                {globalSettings.githubProxyMode === 'worker'
                  ? 'Worker 代理'
                  : globalSettings.githubProxyMode === 'proxy'
                  ? '自定义请求代理'
                  : '直连'}
              </span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-muted-foreground">
                请求代理模板 (包含 {'{url}'})
              </label>
              <input
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={currentProfile.settings?.proxySettings?.proxyUrlTemplate || ''}
                onChange={e => updateProxySettings({ proxyUrlTemplate: e.target.value })}
                placeholder="https://proxy.example.com/secret?url={url}"
                className="w-full bg-muted/40 border border-border rounded-lg px-3 py-2 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {[
                { value: 'none' as const, label: '直连 GitHub' },
                { value: 'worker' as const, label: 'Worker 中转' },
                { value: 'proxy' as const, label: '请求代理中转' }
              ].map(opt => {
                const active = (currentProfile.settings?.proxySettings?.githubProxyMode || 'none') === opt.value
                return (
                  <label
                    key={opt.value}
                    className={`flex items-center gap-2 p-2.5 rounded-lg border cursor-pointer text-xs font-medium transition-colors ${
                      active ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-muted/20 text-foreground'
                    }`}
                  >
                    <input
                      type="radio"
                      name="profileGhProxyMode"
                      checked={active}
                      onChange={() => updateProxySettings({ githubProxyMode: opt.value })}
                    />
                    <span>{opt.label}</span>
                  </label>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* 主配置区 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* 左侧：Base 配置文件 (支持图形化编辑) */}
        <div className="lg:col-span-7 flex flex-col gap-4 p-4 rounded-xl bg-card border border-card-border">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Icon name="ri-file-code-line text-primary text-base" />
              <span className="font-semibold text-sm text-foreground">Base 配置文件</span>
            </div>
            <Switch
              checked={currentProfile.useGlobalYaml !== false}
              onChange={checked => updateCurrentProfile({ useGlobalYaml: checked })}
              label="继承全局配置"
            />
          </div>

          {currentProfile.useGlobalYaml !== false ? (
            <div className="flex flex-col items-center justify-center py-14 px-6 text-center border border-dashed border-border rounded-xl bg-muted/20 gap-3">
              <Icon name="ri-global-line text-primary text-2xl" />
              <span className="text-sm font-medium text-foreground">当前继承全局配置文件</span>
              <Link to="/base-yaml">
                <Button variant="secondary" size="sm" icon="ri-edit-line">
                  编辑全局配置
                </Button>
              </Link>
            </div>
          ) : (
            <ConfigVisualEditor
              key={currentProfile.id}
              value={currentProfile.customBaseYaml || data?.globalBaseYaml || ''}
              onChange={val => updateCurrentProfile({ customBaseYaml: val })}
              providerNames={providerNames}
              yamlHeight="520px"
            />
          )}
        </div>

        {/* 右侧：挂载 Provider 列表 */}
        <div className="lg:col-span-5 flex flex-col gap-4 p-4 rounded-xl bg-card border border-card-border">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Icon name="ri-plug-line text-primary text-base" />
              <span className="font-semibold text-sm text-foreground">
                启用的订阅源 ({enabledSet.size}/{providersPool.length})
              </span>
            </div>
            <Link to="/providers">
              <Button variant="ghost" size="sm" icon="ri-settings-line">
                管理资源池
              </Button>
            </Link>
          </div>

          {providersPool.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground border border-dashed border-border rounded-xl">
              <p className="text-xs">暂无订阅源</p>
              <Link to="/providers">
                <Button variant="secondary" size="sm" className="mt-3">
                  前往添加
                </Button>
              </Link>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 max-h-[600px] overflow-y-auto pr-1">
              {providersPool.map(p => {
                const isEnabled = enabledSet.has(p.id)
                const pType = p.providerType || 'external'
                const isExternal = pType === 'external'
                const override = currentProfile.settings?.providerOverrides?.[p.id]

                const effectiveUrlMode =
                  override?.urlMode && override.urlMode !== 'default'
                    ? override.urlMode
                    : p.urlMode || 'direct'

                return (
                  <div
                    key={p.id}
                    className={`flex flex-col p-3 rounded-lg border transition-colors gap-2.5 ${
                      isEnabled
                        ? 'bg-primary/5 border-primary/30'
                        : 'bg-muted/20 border-border opacity-70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-col gap-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-semibold text-foreground truncate">
                            {p.name || '未命名源'}
                          </span>
                          {p.autoDisabled && (
                            <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-danger/15 text-danger border border-danger/30">
                              {p.autoDisabledReason === 'expired' ? '已到期停用' : '流量耗尽停用'}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`px-1.5 py-0.5 rounded text-xs font-medium border ${
                              pType === 'custom'
                                ? 'bg-purple-500/10 text-purple-500 border-purple-500/25'
                                : pType === 'merged'
                                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/25'
                                : 'bg-primary/10 text-primary border-primary/25'
                            }`}
                          >
                            {pType === 'custom'
                              ? '手动节点'
                              : pType === 'merged'
                              ? `聚合合并 (${p.mergeSourceIds?.length || 0} 源)`
                              : '外部订阅'}
                          </span>
                          <span className="text-xs text-muted-foreground font-mono">
                            {p.proxy || 'DIRECT'}
                          </span>
                        </div>
                      </div>
                      <Switch checked={isEnabled} onChange={checked => toggleProvider(p.id, checked)} />
                    </div>

                    {isEnabled && isExternal && (
                      <div className="pt-2 border-t border-border/50 flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-muted-foreground shrink-0">分发模式</span>
                          <Select
                            value={override?.urlMode || 'default'}
                            onChange={val => updateProviderOverride(p.id, { urlMode: val as any })}
                            options={[
                              {
                                value: 'default',
                                label: `继承源 (${p.urlMode === 'proxy' ? 'Worker代理' : p.urlMode === 'redirect' ? '302跳转' : '直连'})`
                              },
                              { value: 'direct', label: '直连' },
                              { value: 'proxy', label: 'Worker代理' },
                              { value: 'redirect', label: '302跳转' }
                            ]}
                            size="sm"
                            width="w-[175px]"
                          />
                        </div>

                        {effectiveUrlMode === 'proxy' && (
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-muted-foreground shrink-0">代理通道</span>
                            <Select
                              value={override?.useCustomProxy || 'default'}
                              onChange={val => updateProviderOverride(p.id, { useCustomProxy: val as any })}
                              options={[
                                {
                                  value: 'default',
                                  label: `继承源 (${p.useCustomProxy ? '请求代理' : 'Worker直连'})`
                                },
                                { value: 'true', label: '请求代理模板' },
                                { value: 'false', label: 'Worker 直连' }
                              ]}
                              size="sm"
                              width="w-[175px]"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
