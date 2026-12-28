import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../common/Icon'
import { Button } from '../common/Button'
import { Modal } from '../common/Modal'
import { YamlEditor } from '../editor/YamlEditor'
import { SettingsModal } from './SettingsModal'
import { useTheme } from '../../hooks/useTheme'
import { useAppData } from '../../context/DataContext'
import { apiRequest } from '../../services/api'
import { useToast } from '../common/Toast'

export const Header: React.FC<{ prefix?: string }> = () => {
  const { theme, toggleTheme } = useTheme()
  const { activeProfileId, data } = useAppData()
  const { success, error } = useToast()
  const navigate = useNavigate()

  const [previewOpen, setPreviewOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [previewYaml, setPreviewYaml] = useState('')
  const [previewTitle, setPreviewTitle] = useState('')
  const [autoDisabledNames, setAutoDisabledNames] = useState<string[]>([])
  const [previewLoading, setPreviewLoading] = useState(false)

  const handleLogout = async () => {
    const res = await apiRequest('/api/auth/logout', { method: 'POST' })
    if (res.success) {
      success('已退出登录')
      setTimeout(() => {
        navigate('/login')
      }, 300)
    } else {
      error(res.error || '退出登录失败')
    }
  }

  const handleOpenPreview = async () => {
    setPreviewLoading(true)
    try {
      const query = activeProfileId ? `?profileId=${encodeURIComponent(activeProfileId)}` : ''
      const res = await apiRequest<{
        yaml?: string
        profileName?: string
        providerCount?: number
        autoDisabledNames?: string[]
      }>(`/api/config/preview${query}`)
      const payload = res.data || (res as any)
      if (res.success && payload && typeof payload.yaml === 'string') {
        setPreviewYaml(payload.yaml || '')
        setPreviewTitle(`「${payload.profileName || '默认'}」分发预览 (${payload.providerCount || 0} 个有效源)`)
        setAutoDisabledNames(Array.isArray(payload.autoDisabledNames) ? payload.autoDisabledNames : [])
        setPreviewOpen(true)
      } else {
        error(res.error || '获取预览失败')
      }
    } finally {
      setPreviewLoading(false)
    }
  }

  return (
    <>
      <header className="flex items-center justify-between px-6 h-14 bg-card border-b border-border sticky top-0 z-40">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center text-lg">
            <Icon name="ri-flashlight-fill" />
          </div>
          <span className="font-semibold text-base tracking-tight text-foreground">
            mySubs <span className="text-xs text-primary bg-primary/10 px-1.5 py-0.5 rounded font-mono">v2.1</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {data?.authInfo?.authMethod === 'passport' && (
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 border border-primary/20 text-xs font-medium text-primary"
              title={`Passport (${data.authInfo.subjectType || 'user'}): ${data.authInfo.subjectId || ''}`}
            >
              <Icon name="ri-shield-user-line" />
              <span>Passport</span>
            </span>
          )}

          <Button
            variant="ghost"
            size="sm"
            icon={theme === 'dark' ? 'ri-sun-line' : 'ri-moon-line'}
            onClick={toggleTheme}
            title="切换深浅主题"
            aria-label="切换深浅主题"
          />

          <Button
            variant="secondary"
            size="sm"
            icon="ri-settings-3-line"
            onClick={() => setSettingsOpen(true)}
          >
            系统设置
          </Button>

          <Button
            variant="secondary"
            size="sm"
            icon="ri-eye-line"
            loading={previewLoading}
            onClick={handleOpenPreview}
          >
            预览分发
          </Button>

          <Button variant="danger" size="sm" icon="ri-logout-box-r-line" onClick={handleLogout}>
            退出
          </Button>
        </div>
      </header>

      <SettingsModal isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />

      <Modal
        isOpen={previewOpen}
        onClose={() => setPreviewOpen(false)}
        title={
          <span className="flex items-center gap-2 text-sm">
            <Icon name="ri-file-text-line text-primary" /> {previewTitle}
          </span>
        }
        maxWidth="4xl"
        footer={
          <div className="flex justify-end w-full">
            <Button variant="secondary" size="sm" onClick={() => setPreviewOpen(false)}>
              关闭
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-3">
          {autoDisabledNames.length > 0 && (
            <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-xs text-amber-500 flex items-center gap-2">
              <Icon name="ri-pause-circle-line" />
              <span>已自动排除流量耗尽或到期源：{autoDisabledNames.join('、')}</span>
            </div>
          )}
          <YamlEditor value={previewYaml} readOnly height="60vh" showLintStatus={false} />
        </div>
      </Modal>
    </>
  )
}
