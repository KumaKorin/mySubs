import yaml from 'js-yaml'

export type ClashConfigObject = Record<string, any>

export interface ProxyGroupItem {
  name: string
  type: 'select' | 'url-test' | 'fallback' | 'load-balance' | string
  proxies?: string[]
  use?: string[]
  'include-all'?: boolean
  'include-all-proxies'?: boolean
  'include-all-providers'?: boolean
  url?: string
  interval?: number
  tolerance?: number
  lazy?: boolean
  filter?: string
  'exclude-filter'?: string
  strategy?: string
  [key: string]: any
}

export interface RuleProviderItem {
  type?: string
  behavior?: 'domain' | 'ipcidr' | 'classical' | string
  format?: 'mrs' | 'yaml' | 'text' | string
  url?: string
  interval?: number
  path?: string
  [key: string]: any
}

export function parseClashYaml(yamlText: string): {
  config: ClashConfigObject | null
  error: string | null
} {
  const trimmed = (yamlText || '').trim()
  if (!trimmed) return { config: {}, error: null }
  try {
    const parsed = yaml.load(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { config: null, error: 'YAML 根节点必须是对象映射' }
    }
    return { config: parsed as ClashConfigObject, error: null }
  } catch (err: any) {
    const line = err.mark?.line !== undefined ? `第 ${err.mark.line + 1} 行: ` : ''
    return { config: null, error: `${line}${err.reason || err.message || 'YAML 语法错误'}` }
  }
}

export function dumpClashYaml(config: ClashConfigObject): string {
  const cleanObj: ClashConfigObject = {}
  for (const [k, v] of Object.entries(config)) {
    if (v === undefined) continue
    cleanObj[k] = v
  }
  return yaml.dump(cleanObj, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    quotingType: '"'
  })
}
