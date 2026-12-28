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

export interface ParsedClashRule {
  raw: string
  type: string
  value: string
  target: string
  noResolve: boolean
  extraOptions: string[]
  isLogical: boolean
  isComplex: boolean
}

const LOGICAL_RULE_TYPES = new Set(['AND', 'OR', 'NOT'])

/**
 * 按顶层逗号分割 Clash 规则，忽略圆括号 (...) 内部的逗号，正确处理 AND/OR/NOT/SUB-RULE 等逻辑规则
 */
export function splitTopLevelCommas(rule: string): string[] {
  const parts: string[] = []
  let current = ''
  let parenDepth = 0
  let inSingleQuote = false
  let inDoubleQuote = false

  for (let i = 0; i < rule.length; i++) {
    const ch = rule[i]
    if (ch === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      current += ch
    } else if (ch === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      current += ch
    } else if (!inSingleQuote && !inDoubleQuote) {
      if (ch === '(') {
        parenDepth += 1
        current += ch
      } else if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1)
        current += ch
      } else if (ch === ',' && parenDepth === 0) {
        parts.push(current.trim())
        current = ''
      } else {
        current += ch
      }
    } else {
      current += ch
    }
  }

  parts.push(current.trim())
  return parts
}

/**
 * 解析单条 Clash 规则，保留嵌套条件表达式与所有附加选项
 */
export function parseClashRule(raw: string): ParsedClashRule {
  const text = String(raw || '').trim()
  const parts = splitTopLevelCommas(text)
  const type = (parts[0] || '').toUpperCase()

  if (type === 'MATCH') {
    return {
      raw: text,
      type: 'MATCH',
      value: '',
      target: parts[1] || 'DIRECT',
      noResolve: false,
      extraOptions: parts.slice(2).filter(Boolean),
      isLogical: false,
      isComplex: false
    }
  }

  // SUB-RULE,(condition),sub-rule-name -> 第 3 段是子规则集名而非策略组目标
  if (type === 'SUB-RULE') {
    return {
      raw: text,
      type: 'SUB-RULE',
      value: parts[1] || '',
      target: parts[2] || '',
      noResolve: false,
      extraOptions: parts.slice(3).filter(Boolean),
      isLogical: true,
      isComplex: true
    }
  }

  const isLogical = LOGICAL_RULE_TYPES.has(type)
  const value = parts[1] || ''
  const target = parts[2] || 'DIRECT'
  const restOptions = parts.slice(3).filter(Boolean)
  const noResolve = restOptions.some(opt => opt.toLowerCase() === 'no-resolve')
  const extraOptions = restOptions.filter(opt => opt.toLowerCase() !== 'no-resolve')

  return {
    raw: text,
    type: type || 'DOMAIN-SUFFIX',
    value,
    target,
    noResolve,
    extraOptions,
    isLogical,
    isComplex: isLogical || parts.length < 3
  }
}

/**
 * 将解析后的规则序列化回标准 Clash 规则行，完整保留附加选项
 */
export function serializeClashRule(
  rule: Pick<ParsedClashRule, 'type' | 'value' | 'target' | 'noResolve'> & { extraOptions?: string[] }
): string {
  const extra = (rule.extraOptions || []).filter(Boolean)
  if (rule.type === 'MATCH') {
    return ['MATCH', rule.target, ...extra].join(',')
  }
  const segs = [rule.type, rule.value.trim(), rule.target]
  if (rule.noResolve) segs.push('no-resolve')
  if (extra.length > 0) segs.push(...extra)
  return segs.join(',')
}

/**
 * 判断规则是否引用了目标策略组 (支持 MATCH、常规规则与 AND/OR/NOT 逻辑规则)
 */
export function isRuleReferencingTarget(rawRule: string, targetName: string): boolean {
  if (!targetName) return false
  const parsed = parseClashRule(rawRule)
  if (parsed.type === 'SUB-RULE') return false
  return parsed.target === targetName
}

/**
 * 替换单条规则的目标策略组，保留嵌套条件与所有附加选项
 */
export function replaceClashRuleTarget(rawRule: string, oldTarget: string, newTarget: string): string {
  if (!oldTarget || !newTarget || oldTarget === newTarget) return rawRule
  const parsed = parseClashRule(rawRule)
  if (parsed.type === 'SUB-RULE') return rawRule
  if (parsed.target !== oldTarget) return rawRule
  return serializeClashRule({
    ...parsed,
    target: newTarget
  })
}

/**
 * 判断规则是否引用了指定的 rule-provider (包括 RULE-SET 直接引用或逻辑规则内部嵌套 (RULE-SET,name))
 */
export function isRuleReferencingRuleSet(rawRule: string, ruleSetName: string): boolean {
  if (!ruleSetName) return false
  const parsed = parseClashRule(rawRule)
  if (parsed.type === 'RULE-SET' && parsed.value === ruleSetName) {
    return true
  }
  if (parsed.isLogical) {
    const escaped = ruleSetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`\\(\\s*RULE-SET\\s*,\\s*${escaped}\\s*(?:,|\\))`, 'i').test(parsed.value)
  }
  return false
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
