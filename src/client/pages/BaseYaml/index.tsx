import React, { useState, useMemo } from 'react'
import { useAppData } from '../../context/DataContext'
import { Icon } from '../../components/common/Icon'
import { Button } from '../../components/common/Button'
import { ConfigVisualEditor } from '../../components/editor/ConfigVisualEditor'
import { apiRequest } from '../../services/api'
import { useToast } from '../../components/common/Toast'
import { useDialog } from '../../context/DialogContext'
import yamlParser from 'js-yaml'

export const BaseYamlPage: React.FC = () => {
  const { data, setGlobalBaseYaml } = useAppData()
  const { success, error } = useToast()
  const { confirm } = useDialog()

  const [yamlContent, setYamlContent] = useState(data?.globalBaseYaml || '')
  const [saving, setSaving] = useState(false)

  React.useEffect(() => {
    if (data?.globalBaseYaml && !yamlContent) {
      setYamlContent(data.globalBaseYaml)
    }
  }, [data?.globalBaseYaml])

  const providerNames = useMemo(
    () => (data?.providersPool || []).map(p => p.name).filter(Boolean),
    [data?.providersPool]
  )

  const handleSave = async () => {
    if (yamlContent.trim()) {
      try {
        yamlParser.load(yamlContent)
      } catch (err: any) {
        const line = err.mark?.line !== undefined ? ` (第 ${err.mark.line + 1} 行)` : ''
        const ok = await confirm({
          title: 'YAML 语法异常',
          message: `全局配置存在语法错误${line}：\n${err.reason || err.message}\n\n确定仍要保存吗？`,
          variant: 'danger',
          confirmText: '强制保存',
          cancelText: '返回修改'
        })
        if (!ok) return
      }
    }

    setSaving(true)
    try {
      const res = await apiRequest('/api/config/global-base-yaml', {
        method: 'POST',
        body: JSON.stringify({ yaml: yamlContent })
      })

      if (res.success) {
        setGlobalBaseYaml(yamlContent)
        success('全局配置文件已保存')
      } else {
        error(res.error || '保存失败')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl bg-card border border-card-border">
        <div className="flex items-center gap-2">
          <Icon name="ri-file-code-line text-primary text-lg" />
          <h2 className="font-semibold text-base text-foreground">全局配置文件</h2>
        </div>

        <Button variant="primary" size="md" icon="ri-save-line" loading={saving} onClick={handleSave}>
          保存配置
        </Button>
      </div>

      <div className="rounded-xl bg-card border border-card-border p-4">
        <ConfigVisualEditor
          value={yamlContent}
          onChange={setYamlContent}
          providerNames={providerNames}
          yamlHeight="66vh"
        />
      </div>
    </div>
  )
}
