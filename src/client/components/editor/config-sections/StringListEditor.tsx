import React, { useState } from 'react'
import { Icon } from '../../common/Icon'
import { Button } from '../../common/Button'

export const StringListEditor: React.FC<{
  label: string
  values: string[]
  onChange: (next: string[]) => void
  placeholder?: string
  suggestions?: string[]
  splitDelimiters?: boolean
  commitOnBlur?: boolean
}> = ({
  label,
  values,
  onChange,
  placeholder = '输入后回车添加',
  suggestions,
  splitDelimiters = false,
  commitOnBlur = false
}) => {
  const [draft, setDraft] = useState('')

  const handleAdd = (val?: string) => {
    const raw = (val ?? draft).trim()
    if (!raw) return
    const items = splitDelimiters
      ? raw.split(/[,;\r\n]+/).map(s => s.trim()).filter(Boolean)
      : [raw]
    if (items.length > 0) {
      const next = [...values]
      let changed = false
      for (const item of items) {
        if (!next.includes(item)) {
          next.push(item)
          changed = true
        }
      }
      if (changed) onChange(next)
    }
    if (val === undefined) setDraft('')
  }

  const handleRemove = (index: number) => {
    onChange(values.filter((_, i) => i !== index))
  }

  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-semibold text-muted-foreground">{label}</label>
      <div className="flex items-center gap-2">
        <input
          type="text"
          aria-label={label}
          value={draft}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={e => setDraft(e.target.value)}
          onBlur={() => {
            if (commitOnBlur && draft.trim()) {
              handleAdd()
            }
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              handleAdd()
            }
          }}
          placeholder={placeholder}
          className="flex-1 bg-card border border-card-border rounded-lg px-3 py-1.5 text-xs font-mono text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40"
        />
        <Button type="button" variant="secondary" size="sm" icon="ri-add-line" onClick={() => handleAdd()}>
          添加
        </Button>
      </div>

      {suggestions && suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions
            .filter(s => !values.includes(s))
            .map(s => (
              <button
                key={s}
                type="button"
                onClick={() => handleAdd(s)}
                className="px-2 py-0.5 rounded-md border border-border bg-muted/40 hover:bg-muted text-xs font-mono text-muted-foreground hover:text-foreground transition-colors"
              >
                + {s}
              </button>
            ))}
        </div>
      )}

      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {values.map((item, idx) => (
            <span
              key={`${item}-${idx}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-muted/60 border border-border text-xs font-mono text-foreground"
            >
              <span className="break-all">{item}</span>
              <button
                type="button"
                onClick={() => handleRemove(idx)}
                className="text-muted-foreground hover:text-danger transition-colors"
                aria-label={`移除 ${item}`}
              >
                <Icon name="ri-close-line" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
