/**
 * 手动节点多协议序列化 / 反序列化 / 分享链接解析引擎 (前后端共用)
 * 完整遵循 Clash / Mihomo (Clash Meta) 规范，支持全部 8 种主流协议:
 * socks5, http, ss, vmess, vless, trojan, hysteria2, tuic
 */
import yaml from 'js-yaml'

export type ManualNodeProtocol =
  | 'socks5'
  | 'http'
  | 'ss'
  | 'vmess'
  | 'vless'
  | 'trojan'
  | 'hysteria2'
  | 'tuic'

export type ProxyNetwork = 'tcp' | 'ws' | 'grpc' | 'h2' | 'http'

export interface ManualNodeConfig {
  id: string
  name: string
  type: ManualNodeProtocol
  server: string
  port: number
  // SOCKS5 & HTTP
  username?: string
  password?: string
  tls?: boolean
  skipCertVerify?: boolean
  udp?: boolean
  // Shadowsocks
  cipher?: string
  udpOverTcp?: boolean
  plugin?: string
  pluginMode?: string
  pluginHost?: string
  pluginPath?: string
  pluginTls?: boolean
  pluginPassword?: string
  pluginVersion?: number | string
  pluginOptsExtra?: Record<string, unknown>
  // VMess / VLESS / TUIC
  uuid?: string
  alterId?: number
  network?: ProxyNetwork
  flow?: string
  realityPublicKey?: string
  realityShortId?: string
  clientFingerprint?: string
  alpn?: string // 逗号分隔，序列化为数组，例如 "h2,http/1.1" 或 "h3"
  packetEncoding?: string
  // Trojan / Hysteria2 / Common TLS
  sni?: string
  servername?: string
  // Hysteria2
  up?: string
  down?: string
  ports?: string
  obfs?: string
  obfsPassword?: string
  fingerprint?: string
  // TUIC
  token?: string
  congestionController?: string
  udpRelayMode?: 'native' | 'quic' | string
  reduceRtt?: boolean
  disableSni?: boolean
  // WS / gRPC / H2 / HTTP 传输层配置
  wsPath?: string
  wsHost?: string
  wsHeaders?: Record<string, string>
  grpcServiceName?: string
  h2Host?: string // 逗号分隔
  h2Path?: string
  httpPath?: string
  httpHost?: string
  // Clash / Mihomo 高级与链式代理扩展
  dialerProxy?: string
  interfaceName?: string
  routingMark?: number | string
  tfo?: boolean
  mptcp?: boolean
  customFieldsYaml?: string
  // 非内置 8 协议的原始透传信息，避免在可视化视图切换/保存时被静默改写为 socks5
  rawProtocol?: string
  rawProxy?: Record<string, unknown>
}

export const SUPPORTED_PROTOCOLS: ManualNodeProtocol[] = [
  'socks5',
  'http',
  'ss',
  'vmess',
  'vless',
  'trojan',
  'hysteria2',
  'tuic'
]

export const DEFAULT_PORTS: Record<ManualNodeProtocol, number> = {
  socks5: 1080,
  http: 8080,
  ss: 8388,
  vmess: 443,
  vless: 443,
  trojan: 443,
  hysteria2: 443,
  tuic: 443
}

/**
 * 创建指定协议的标准默认节点对象，避免跨协议脏字段或未初始化布尔值导致生成非法 YAML
 */
export function createDefaultNode(
  type: ManualNodeProtocol = 'socks5',
  name?: string
): ManualNodeConfig {
  const base: ManualNodeConfig = {
    id: generateNodeId(),
    name: name || `节点-${type.toUpperCase()}`,
    type,
    server: '',
    port: DEFAULT_PORTS[type] || 443,
    udp: true
  }

  switch (type) {
    case 'socks5':
      return { ...base, tls: false, skipCertVerify: false }
    case 'http':
      return { ...base, tls: false, skipCertVerify: false, udp: false }
    case 'ss':
      return { ...base, cipher: 'aes-256-gcm', password: '', udp: true, plugin: '' }
    case 'vmess':
      return {
        ...base,
        uuid: '',
        alterId: 0,
        cipher: 'auto',
        network: 'ws',
        wsPath: '/',
        tls: true,
        skipCertVerify: false,
        udp: true
      }
    case 'vless':
      return {
        ...base,
        uuid: '',
        network: 'tcp',
        tls: true,
        skipCertVerify: false,
        clientFingerprint: 'chrome',
        flow: '',
        udp: true
      }
    case 'trojan':
      return {
        ...base,
        password: '',
        network: 'tcp',
        skipCertVerify: false,
        udp: true
      }
    case 'hysteria2':
      return {
        ...base,
        password: '',
        skipCertVerify: false
      }
    case 'tuic':
      return {
        ...base,
        uuid: '',
        password: '',
        congestionController: 'bbr',
        udpRelayMode: 'native',
        alpn: 'h3',
        skipCertVerify: false,
        reduceRtt: true
      }
  }
}

function generateNodeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `node-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function normalizeAlpn(alpn?: string | string[]): string[] | undefined {
  if (!alpn) return undefined
  const arr = Array.isArray(alpn)
    ? alpn.map(s => String(s).trim()).filter(Boolean)
    : String(alpn)
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
  return arr.length > 0 ? arr : undefined
}

function normalizeCsvList(val?: string | string[]): string[] | undefined {
  return normalizeAlpn(val)
}

function ensureString(val: unknown): string {
  if (val === undefined || val === null) return ''
  return String(val)
}

function buildTransportOpts(
  p: Record<string, unknown>,
  node: ManualNodeConfig,
  network: ProxyNetwork
): void {
  if (network === 'ws') {
    const wsOpts: Record<string, unknown> = {
      path: (node.wsPath || '/').trim() || '/'
    }
    const headers: Record<string, string> = { ...(node.wsHeaders || {}) }
    if (node.wsHost && node.wsHost.trim()) {
      headers.Host = node.wsHost.trim()
    }
    if (Object.keys(headers).length > 0) {
      wsOpts.headers = headers
    }
    p['ws-opts'] = wsOpts
  } else if (network === 'grpc') {
    const serviceName = (node.grpcServiceName || '').trim()
    p['grpc-opts'] = {
      'grpc-service-name': serviceName
    }
  } else if (network === 'h2') {
    const h2Opts: Record<string, unknown> = {
      path: (node.h2Path || '/').trim() || '/'
    }
    const hosts = normalizeCsvList(node.h2Host)
    if (hosts) h2Opts.host = hosts
    p['h2-opts'] = h2Opts
  } else if (network === 'http') {
    const httpOpts: Record<string, unknown> = {
      path: normalizeCsvList(node.httpPath) || ['/']
    }
    const hosts = normalizeCsvList(node.httpHost)
    if (hosts) {
      httpOpts.headers = { Host: hosts }
    }
    p['http-opts'] = httpOpts
  }
}

/**
 * 校验节点在对应协议下是否缺少必需字段，返回可读错误提示；合法返回 null
 */
export function validateManualNode(node: ManualNodeConfig): string | null {
  if (!node.name?.trim()) return '请填写节点名称'
  if (node.rawProtocol) {
    return null
  }
  if (!node.server?.trim()) return '请填写服务器地址 (IP 或域名)'
  const port = Number(node.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return '端口必须是 1 到 65535 之间的整数'
  }

  switch (node.type) {
    case 'ss':
      if (!node.cipher?.trim()) return 'Shadowsocks 节点必须选择加密算法 (cipher)'
      if (!ensureString(node.password).trim()) return 'Shadowsocks 节点必须填写密码'
      break
    case 'vmess':
      if (!ensureString(node.uuid).trim()) return 'VMess 节点必须填写 UUID'
      break
    case 'vless':
      if (!ensureString(node.uuid).trim()) return 'VLESS 节点必须填写 UUID'
      break
    case 'trojan':
      if (!ensureString(node.password).trim()) return 'Trojan 节点必须填写密码'
      break
    case 'hysteria2':
      if (!ensureString(node.password).trim()) return 'Hysteria2 节点必须填写认证密码'
      break
    case 'tuic':
      if (!ensureString(node.uuid).trim() && !ensureString(node.token).trim()) {
        return 'TUIC 节点必须填写 UUID (v5) 或 Token (v4)'
      }
      break
    case 'socks5':
    case 'http':
      break
  }
  return null
}

/**
 * 将可视化 ManualNodeConfig 转换为严格符合 Clash / Mihomo 规范的代理字典
 */
export function configToClashProxy(node: ManualNodeConfig): Record<string, unknown> {
  if (node.rawProtocol) {
    const rawOut: Record<string, unknown> = {
      ...(node.rawProxy || {}),
      name: node.name.trim() || '未命名节点',
      type: node.rawProtocol
    }
    if (node.server?.trim()) rawOut.server = node.server.trim()
    if (Number(node.port) > 0) rawOut.port = Number(node.port)
    if (node.customFieldsYaml && node.customFieldsYaml.trim()) {
      try {
        const extraObj = yaml.load(node.customFieldsYaml)
        if (isPlainObject(extraObj)) {
          return deepMergeRecords(rawOut, extraObj)
        }
      } catch {
        // 忽略尚未写完的草稿扩展字段
      }
    }
    return rawOut
  }

  const p: Record<string, unknown> = {
    name: node.name.trim() || '未命名节点',
    type: node.type,
    server: node.server.trim(),
    port: Number(node.port) || DEFAULT_PORTS[node.type]
  }

  if (node.type === 'socks5' || node.type === 'http') {
    if (node.username) p.username = ensureString(node.username)
    if (node.password) p.password = ensureString(node.password)
    if (node.tls) {
      p.tls = true
      const sni = (node.sni || node.servername || '').trim()
      if (sni) p.sni = sni
      if (node.skipCertVerify) p['skip-cert-verify'] = true
    }
    if (node.type === 'socks5') {
      p.udp = node.udp !== false
    }
  } else if (node.type === 'ss') {
    p.cipher = (node.cipher || 'aes-256-gcm').trim()
    p.password = ensureString(node.password)
    p.udp = node.udp !== false
    if (node.udpOverTcp) p['udp-over-tcp'] = true
    if (node.clientFingerprint?.trim()) {
      p['client-fingerprint'] = node.clientFingerprint.trim()
    }
    const plugin = (node.plugin || '').trim()
    if (plugin && plugin !== 'none') {
      p.plugin = plugin
      const opts: Record<string, unknown> = { ...(node.pluginOptsExtra || {}) }
      if (plugin === 'obfs') {
        opts.mode = (node.pluginMode || 'http').trim()
        if (node.pluginHost?.trim()) opts.host = node.pluginHost.trim()
      } else if (plugin === 'v2ray-plugin') {
        opts.mode = (node.pluginMode || 'websocket').trim()
        if (node.pluginTls) opts.tls = true
        if (node.pluginHost?.trim()) opts.host = node.pluginHost.trim()
        if (node.pluginPath?.trim()) opts.path = node.pluginPath.trim()
        if (node.skipCertVerify) opts['skip-cert-verify'] = true
      } else if (plugin === 'shadow-tls') {
        if (node.pluginHost?.trim()) opts.host = node.pluginHost.trim()
        if (node.pluginPassword) opts.password = ensureString(node.pluginPassword)
        if (node.pluginVersion) opts.version = Number(node.pluginVersion) || 3
      } else {
        if (node.pluginHost?.trim()) opts.host = node.pluginHost.trim()
        if (node.pluginPath?.trim()) opts.path = node.pluginPath.trim()
      }
      if (Object.keys(opts).length > 0) {
        p['plugin-opts'] = opts
      }
    }
  } else if (node.type === 'vmess') {
    p.uuid = ensureString(node.uuid).trim()
    p.alterId = Number(node.alterId) || 0
    p.cipher = (node.cipher || 'auto').trim()
    p.udp = node.udp !== false
    p.tls = Boolean(node.tls)
    if (p.tls) {
      if (node.skipCertVerify) p['skip-cert-verify'] = true
      const servername = (node.servername || node.sni || '').trim()
      if (servername) p.servername = servername
      const alpn = normalizeAlpn(node.alpn)
      if (alpn) p.alpn = alpn
      if (node.clientFingerprint?.trim()) {
        p['client-fingerprint'] = node.clientFingerprint.trim()
      }
    }
    const network: ProxyNetwork = node.network || 'tcp'
    if (network !== 'tcp') {
      p.network = network
      buildTransportOpts(p, node, network)
    }
    if (node.packetEncoding?.trim()) {
      p['packet-encoding'] = node.packetEncoding.trim()
    }
  } else if (node.type === 'vless') {
    p.uuid = ensureString(node.uuid).trim()
    p.udp = node.udp !== false
    const hasReality = Boolean(node.realityPublicKey?.trim())
    const tlsEnabled = hasReality ? true : node.tls !== false
    p.tls = tlsEnabled

    const network: ProxyNetwork = node.network || 'tcp'
    p.network = network

    if (node.flow && node.flow !== 'none') {
      p.flow = node.flow.trim()
    }

    const servername = (node.servername || node.sni || '').trim()
    if (servername) {
      p.servername = servername
    }

    if (tlsEnabled && !hasReality && node.skipCertVerify) {
      p['skip-cert-verify'] = true
    }

    const alpn = normalizeAlpn(node.alpn)
    if (alpn) p.alpn = alpn

    if (hasReality) {
      const realityOpts: Record<string, string> = {
        'public-key': node.realityPublicKey!.trim()
      }
      if (node.realityShortId !== undefined && ensureString(node.realityShortId).trim() !== '') {
        realityOpts['short-id'] = ensureString(node.realityShortId).trim()
      }
      p['reality-opts'] = realityOpts
      // Mihomo 要求 Reality 必须配置 client-fingerprint，未指定时自动补全 chrome
      p['client-fingerprint'] = (node.clientFingerprint || 'chrome').trim()
    } else if (node.clientFingerprint?.trim()) {
      p['client-fingerprint'] = node.clientFingerprint.trim()
    }

    if (network !== 'tcp') {
      buildTransportOpts(p, node, network)
    }

    if (node.packetEncoding?.trim()) {
      p['packet-encoding'] = node.packetEncoding.trim()
    }
  } else if (node.type === 'trojan') {
    p.password = ensureString(node.password)
    p.udp = node.udp !== false
    const sni = (node.sni || node.servername || '').trim()
    if (sni) p.sni = sni
    if (node.skipCertVerify) p['skip-cert-verify'] = true
    const alpn = normalizeAlpn(node.alpn)
    if (alpn) p.alpn = alpn
    if (node.clientFingerprint?.trim()) {
      p['client-fingerprint'] = node.clientFingerprint.trim()
    }
    const network: ProxyNetwork = node.network || 'tcp'
    if (network !== 'tcp') {
      p.network = network
      buildTransportOpts(p, node, network)
    }
  } else if (node.type === 'hysteria2') {
    p.password = ensureString(node.password)
    if (node.ports?.trim()) p.ports = ensureString(node.ports).trim()
    const sni = (node.sni || node.servername || '').trim()
    if (sni) p.sni = sni
    if (node.skipCertVerify) p['skip-cert-verify'] = true
    if (node.up?.trim()) p.up = node.up.trim()
    if (node.down?.trim()) p.down = node.down.trim()
    if (node.obfs?.trim() && node.obfs !== 'none') {
      p.obfs = node.obfs.trim()
      if (node.obfsPassword) {
        p['obfs-password'] = ensureString(node.obfsPassword)
      }
    }
    const alpn = normalizeAlpn(node.alpn)
    if (alpn) p.alpn = alpn
    if (node.fingerprint?.trim()) p.fingerprint = node.fingerprint.trim()
  } else if (node.type === 'tuic') {
    if (node.uuid?.trim()) p.uuid = ensureString(node.uuid).trim()
    if (node.password !== undefined && ensureString(node.password) !== '') {
      p.password = ensureString(node.password)
    }
    if (node.token?.trim()) p.token = ensureString(node.token).trim()
    const sni = (node.sni || node.servername || '').trim()
    if (sni) p.sni = sni
    if (node.disableSni) p['disable-sni'] = true
    if (node.skipCertVerify) p['skip-cert-verify'] = true
    p['congestion-controller'] = (node.congestionController || 'bbr').trim()
    p['udp-relay-mode'] = (node.udpRelayMode || 'native').trim()
    const alpn = normalizeAlpn(node.alpn) || ['h3']
    p.alpn = alpn
    if (node.reduceRtt) p['reduce-rtt'] = true
  }

  // 链式代理与 Clash / Mihomo 通用扩展参数
  if (node.dialerProxy && node.dialerProxy.trim()) {
    p['dialer-proxy'] = node.dialerProxy.trim()
  }
  if (node.interfaceName && node.interfaceName.trim()) {
    p['interface-name'] = node.interfaceName.trim()
  }
  if (node.routingMark !== undefined && ensureString(node.routingMark).trim() !== '') {
    const numMark = Number(node.routingMark)
    p['routing-mark'] = Number.isFinite(numMark) ? numMark : ensureString(node.routingMark).trim()
  }
  if (node.tfo) p.tfo = true
  if (node.mptcp) p.mptcp = true

  // 合并自定义扩展 YAML 字段 (递归深度保留用户高级参数与嵌套 headers)
  if (node.customFieldsYaml && node.customFieldsYaml.trim()) {
    try {
      const extraObj = yaml.load(node.customFieldsYaml)
      if (isPlainObject(extraObj)) {
        const merged = deepMergeRecords(p, extraObj)
        Object.assign(p, merged)
      }
    } catch {
      // 忽略语法尚未写完的草稿扩展字段
    }
  }

  return p
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val))
}

function deepMergeRecords(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...target }
  for (const [k, v] of Object.entries(source)) {
    if (isPlainObject(v) && isPlainObject(result[k])) {
      result[k] = deepMergeRecords(result[k] as Record<string, unknown>, v)
    } else {
      result[k] = v
    }
  }
  return result
}

function parseHostPort(hostPort: string, defaultPort: number): { server: string; port: number } | null {
  const trimmed = hostPort.trim().replace(/\/+$/, '')
  if (!trimmed) return null

  // IPv6 字面量: [2001:db8::1]:80 或 [2001:db8::1]
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']')
    if (closeIdx === -1) return null
    const server = trimmed.slice(1, closeIdx)
    const rest = trimmed.slice(closeIdx + 1)
    if (rest.startsWith(':')) {
      const explicit = Number(rest.slice(1))
      if (Number.isInteger(explicit) && explicit >= 1 && explicit <= 65535) {
        return { server, port: explicit }
      }
      return null
    }
    return { server, port: defaultPort }
  }

  // IPv4 或域名: host:port 或 host
  const lastColon = trimmed.lastIndexOf(':')
  if (lastColon > 0) {
    const portStr = trimmed.slice(lastColon + 1)
    if (/^\d+$/.test(portStr)) {
      const explicit = Number(portStr)
      if (explicit >= 1 && explicit <= 65535) {
        return { server: trimmed.slice(0, lastColon), port: explicit }
      }
      return null
    }
  }

  return { server: trimmed, port: defaultPort }
}

/**
 * 从原始 URI 的 authority 段精确提取显式端口，避免 new URL('http://...') 将显式 :80 归一化为空
 */
function extractExplicitPortFromUri(uri: string): number | null {
  const schemeSep = uri.indexOf('://')
  if (schemeSep === -1) return null
  let rest = uri.slice(schemeSep + 3)
  const endMatch = rest.search(/[/?#]/)
  if (endMatch >= 0) rest = rest.slice(0, endMatch)

  const atIdx = rest.lastIndexOf('@')
  const hostPort = atIdx >= 0 ? rest.slice(atIdx + 1) : rest
  if (!hostPort) return null

  if (hostPort.startsWith('[')) {
    const closeIdx = hostPort.indexOf(']')
    if (closeIdx === -1) return null
    const portPart = hostPort.slice(closeIdx + 1)
    if (portPart.startsWith(':') && /^\d+$/.test(portPart.slice(1))) {
      const n = Number(portPart.slice(1))
      return n >= 1 && n <= 65535 ? n : null
    }
    return null
  }

  const colonIdx = hostPort.lastIndexOf(':')
  if (colonIdx > 0) {
    const portStr = hostPort.slice(colonIdx + 1)
    if (/^\d+$/.test(portStr)) {
      const n = Number(portStr)
      return n >= 1 && n <= 65535 ? n : null
    }
  }
  return null
}

function getUriDefaultPort(scheme: string): number {
  switch (scheme) {
    case 'http':
      return 80
    case 'https':
      return 443
    case 'socks5':
    case 'socks':
      return 1080
    case 'ss':
      return 8388
    default:
      return 443
  }
}

/**
 * 将节点配置数组转为完整 Clash YAML 字符串
 */
export function nodesListToYaml(nodes: ManualNodeConfig[]): string {
  if (!nodes || nodes.length === 0) return 'proxies: []\n'
  const proxies = nodes.map(configToClashProxy)
  return yaml.dump({ proxies }, { indent: 2, lineWidth: -1, noRefs: true })
}

/**
 * 规范化任意手动节点 YAML 文本，确保根节点为 proxies: 数组 (解决首行含注释导致包错层的问题)
 */
export function normalizeProxiesYaml(rawYaml: string): string {
  const trimmed = (rawYaml || '').trim()
  if (!trimmed) return 'proxies: []\n'

  try {
    const parsed = yaml.load(trimmed)
    if (Array.isArray(parsed)) {
      return yaml.dump({ proxies: parsed }, { indent: 2, lineWidth: -1, noRefs: true })
    }
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).proxies)) {
      return trimmed
    }
  } catch {
    // 若无法完整解析，尝试检查是否已有 proxies: 根键行
  }

  if (/^\s*proxies\s*:/m.test(trimmed)) {
    return trimmed
  }

  const indented = trimmed
    .split('\n')
    .map(line => `  ${line}`)
    .join('\n')
  return `proxies:\n${indented}\n`
}

const KNOWN_TOP_PROPS = new Set([
  'name',
  'type',
  'server',
  'port',
  'username',
  'password',
  'tls',
  'skip-cert-verify',
  'udp',
  'udp-over-tcp',
  'cipher',
  'plugin',
  'plugin-opts',
  'uuid',
  'alterId',
  'network',
  'flow',
  'reality-opts',
  'client-fingerprint',
  'alpn',
  'packet-encoding',
  'sni',
  'servername',
  'up',
  'down',
  'ports',
  'obfs',
  'obfs-password',
  'fingerprint',
  'token',
  'congestion-controller',
  'udp-relay-mode',
  'reduce-rtt',
  'disable-sni',
  'ws-opts',
  'grpc-opts',
  'h2-opts',
  'http-opts',
  'dialer-proxy',
  'interface-name',
  'routing-mark',
  'tfo',
  'mptcp'
])

/**
 * 将 Clash 代理节点字典反向解析为可视化 ManualNodeConfig (不丢字段、不污染 network / servername / tls)
 */
export function clashProxyToConfig(rawProxy: Record<string, any>, fallbackIdx = 0): ManualNodeConfig {
  const rawType = String(rawProxy.type || 'socks5').toLowerCase()
  const isKnownProtocol =
    rawType === 'hy2' || SUPPORTED_PROTOCOLS.includes(rawType as ManualNodeProtocol)
  const normalizedType: ManualNodeProtocol =
    rawType === 'hy2'
      ? 'hysteria2'
      : isKnownProtocol
      ? (rawType as ManualNodeProtocol)
      : 'socks5'

  if (!isKnownProtocol) {
    const extraOnly: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rawProxy)) {
      if (k !== 'name' && k !== 'type' && k !== 'server' && k !== 'port') {
        extraOnly[k] = v
      }
    }
    let customFieldsYaml = ''
    if (Object.keys(extraOnly).length > 0) {
      try {
        customFieldsYaml = yaml.dump(extraOnly, { indent: 2, lineWidth: -1, noRefs: true }).trim()
      } catch {}
    }
    return {
      id: generateNodeId(),
      name: ensureString(rawProxy.name) || `节点-${fallbackIdx + 1}`,
      type: 'socks5',
      server: ensureString(rawProxy.server),
      port: Number(rawProxy.port) || 0,
      customFieldsYaml,
      rawProtocol: rawType,
      rawProxy: { ...rawProxy }
    }
  }

  const remaining: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rawProxy)) {
    if (!KNOWN_TOP_PROPS.has(k)) {
      remaining[k] = v
    }
  }

  // 保留 ws-opts / reality-opts / grpc-opts / plugin-opts 中未被表单直接覆盖的额外子属性
  const wsOpts = rawProxy['ws-opts'] && typeof rawProxy['ws-opts'] === 'object' ? rawProxy['ws-opts'] : undefined
  let wsHost = ''
  let wsHeaders: Record<string, string> | undefined
  if (wsOpts) {
    const rawHeaders = wsOpts.headers && typeof wsOpts.headers === 'object' ? wsOpts.headers : undefined
    if (rawHeaders) {
      const extraHeaders: Record<string, string> = {}
      for (const [hk, hv] of Object.entries(rawHeaders)) {
        if (hk.toLowerCase() === 'host') {
          wsHost = ensureString(hv)
        } else {
          extraHeaders[hk] = ensureString(hv)
        }
      }
      if (Object.keys(extraHeaders).length > 0) wsHeaders = extraHeaders
    }
    const extraWs: Record<string, unknown> = {}
    for (const [wk, wv] of Object.entries(wsOpts)) {
      if (wk !== 'path' && wk !== 'headers') extraWs[wk] = wv
    }
    if (Object.keys(extraWs).length > 0) remaining['ws-opts'] = extraWs
  }

  const realityOpts =
    rawProxy['reality-opts'] && typeof rawProxy['reality-opts'] === 'object'
      ? rawProxy['reality-opts']
      : undefined
  if (realityOpts) {
    const extraReality: Record<string, unknown> = {}
    for (const [rk, rv] of Object.entries(realityOpts)) {
      if (rk !== 'public-key' && rk !== 'short-id') extraReality[rk] = rv
    }
    if (Object.keys(extraReality).length > 0) remaining['reality-opts'] = extraReality
  }

  const pluginOpts =
    rawProxy['plugin-opts'] && typeof rawProxy['plugin-opts'] === 'object'
      ? rawProxy['plugin-opts']
      : undefined
  let pluginOptsExtra: Record<string, unknown> | undefined
  if (pluginOpts) {
    const extraPlugin: Record<string, unknown> = {}
    for (const [pk, pv] of Object.entries(pluginOpts)) {
      if (!['mode', 'host', 'path', 'tls', 'password', 'version', 'skip-cert-verify'].includes(pk)) {
        extraPlugin[pk] = pv
      }
    }
    if (Object.keys(extraPlugin).length > 0) pluginOptsExtra = extraPlugin
  }

  const h2Opts = rawProxy['h2-opts'] && typeof rawProxy['h2-opts'] === 'object' ? rawProxy['h2-opts'] : undefined
  if (h2Opts) {
    const extraH2: Record<string, unknown> = {}
    for (const [hk, hv] of Object.entries(h2Opts)) {
      if (hk !== 'host' && hk !== 'path') extraH2[hk] = hv
    }
    if (Object.keys(extraH2).length > 0) remaining['h2-opts'] = extraH2
  }

  const grpcOpts =
    rawProxy['grpc-opts'] && typeof rawProxy['grpc-opts'] === 'object' ? rawProxy['grpc-opts'] : undefined
  if (grpcOpts) {
    const extraGrpc: Record<string, unknown> = {}
    for (const [gk, gv] of Object.entries(grpcOpts)) {
      if (gk !== 'grpc-service-name') extraGrpc[gk] = gv
    }
    if (Object.keys(extraGrpc).length > 0) remaining['grpc-opts'] = extraGrpc
  }

  const httpOpts = rawProxy['http-opts'] && typeof rawProxy['http-opts'] === 'object' ? rawProxy['http-opts'] : undefined
  let httpHostVal = ''
  if (httpOpts) {
    const extraHttp: Record<string, unknown> = {}
    for (const [hk, hv] of Object.entries(httpOpts)) {
      if (hk === 'path') continue
      if (hk === 'headers' && hv && typeof hv === 'object' && !Array.isArray(hv)) {
        const extraHttpHeaders: Record<string, unknown> = {}
        for (const [headerKey, headerVal] of Object.entries(hv as Record<string, unknown>)) {
          if (headerKey.toLowerCase() === 'host') {
            httpHostVal = Array.isArray(headerVal) ? headerVal.map(String).join(',') : ensureString(headerVal)
          } else {
            extraHttpHeaders[headerKey] = headerVal
          }
        }
        if (Object.keys(extraHttpHeaders).length > 0) {
          extraHttp.headers = extraHttpHeaders
        }
      } else {
        extraHttp[hk] = hv
      }
    }
    if (Object.keys(extraHttp).length > 0) remaining['http-opts'] = extraHttp
  }

  let customFieldsYaml = ''
  if (Object.keys(remaining).length > 0) {
    try {
      customFieldsYaml = yaml.dump(remaining, { indent: 2, lineWidth: -1, noRefs: true }).trim()
    } catch {}
  }

  const defaultNetwork: ProxyNetwork = 'tcp'
  const rawNetwork = rawProxy.network ? String(rawProxy.network).toLowerCase() : defaultNetwork
  const network: ProxyNetwork = ['tcp', 'ws', 'grpc', 'h2', 'http'].includes(rawNetwork)
    ? (rawNetwork as ProxyNetwork)
    : 'tcp'

  const sniOrServername = ensureString(rawProxy.sni || rawProxy.servername)
  const servernameVal = ensureString(rawProxy.servername || rawProxy.sni)

  const alpnStr = Array.isArray(rawProxy.alpn)
    ? rawProxy.alpn.map((x: unknown) => String(x)).join(',')
    : ensureString(rawProxy.alpn)

  return {
    id: generateNodeId(),
    name: ensureString(rawProxy.name) || `节点-${fallbackIdx + 1}`,
    type: normalizedType,
    server: ensureString(rawProxy.server),
    port: Number(rawProxy.port) || DEFAULT_PORTS[normalizedType] || 443,
    username: ensureString(rawProxy.username),
    password: ensureString(rawProxy.password),
    tls:
      normalizedType === 'vless'
        ? rawProxy.tls !== undefined
          ? Boolean(rawProxy.tls)
          : Boolean(realityOpts)
        : Boolean(rawProxy.tls),
    skipCertVerify: Boolean(rawProxy['skip-cert-verify'] ?? pluginOpts?.['skip-cert-verify']),
    udp: rawProxy.udp !== false,
    udpOverTcp: Boolean(rawProxy['udp-over-tcp']),
    cipher: ensureString(rawProxy.cipher),
    plugin: ensureString(rawProxy.plugin),
    pluginMode: ensureString(pluginOpts?.mode),
    pluginHost: ensureString(pluginOpts?.host),
    pluginPath: ensureString(pluginOpts?.path),
    pluginTls: Boolean(pluginOpts?.tls),
    pluginPassword: ensureString(pluginOpts?.password),
    pluginVersion: pluginOpts?.version !== undefined ? String(pluginOpts.version) : '',
    pluginOptsExtra,
    uuid: ensureString(rawProxy.uuid),
    alterId: Number(rawProxy.alterId) || 0,
    network,
    flow: ensureString(rawProxy.flow),
    realityPublicKey: ensureString(realityOpts?.['public-key']),
    realityShortId: ensureString(realityOpts?.['short-id']),
    clientFingerprint: ensureString(rawProxy['client-fingerprint']),
    alpn: alpnStr,
    packetEncoding: ensureString(rawProxy['packet-encoding']),
    sni: sniOrServername,
    servername: servernameVal,
    up: ensureString(rawProxy.up),
    down: ensureString(rawProxy.down),
    ports: ensureString(rawProxy.ports),
    obfs: ensureString(rawProxy.obfs),
    obfsPassword: ensureString(rawProxy['obfs-password']),
    fingerprint: ensureString(rawProxy.fingerprint),
    token: ensureString(rawProxy.token),
    congestionController: ensureString(rawProxy['congestion-controller']),
    udpRelayMode: ensureString(rawProxy['udp-relay-mode']),
    reduceRtt: Boolean(rawProxy['reduce-rtt']),
    disableSni: Boolean(rawProxy['disable-sni']),
    wsPath: ensureString(wsOpts?.path) || '/',
    wsHost,
    wsHeaders,
    grpcServiceName: ensureString(rawProxy['grpc-opts']?.['grpc-service-name']),
    h2Host: Array.isArray(h2Opts?.host) ? h2Opts.host.join(',') : ensureString(h2Opts?.host),
    h2Path: ensureString(h2Opts?.path),
    httpPath: Array.isArray(httpOpts?.path) ? httpOpts.path.join(',') : ensureString(httpOpts?.path),
    httpHost: httpHostVal,
    dialerProxy: ensureString(rawProxy['dialer-proxy']),
    interfaceName: ensureString(rawProxy['interface-name']),
    routingMark: rawProxy['routing-mark'] ?? '',
    tfo: Boolean(rawProxy.tfo),
    mptcp: Boolean(rawProxy.mptcp),
    customFieldsYaml
  }
}

/**
 * 从 YAML 文本反向解析为节点列表
 */
export function yamlToNodesList(yamlText: string): ManualNodeConfig[] {
  if (!yamlText || !yamlText.trim()) return []
  try {
    let raw = yaml.load(yamlText) as any
    if (Array.isArray(raw)) {
      raw = { proxies: raw }
    }
    if (!raw || !Array.isArray(raw.proxies)) return []

    return raw.proxies
      .filter((item: unknown): item is Record<string, any> => Boolean(item && typeof item === 'object'))
      .map((p: Record<string, any>, idx: number) => clashProxyToConfig(p, idx))
  } catch {
    return []
  }
}

// ==========================================
// 分享链接解析引擎 (Worker & Browser 通用，零 Node Buffer 依赖)
// ==========================================

export function decodeBase64Utf8(input: string): string {
  const cleaned = input.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const padded = cleaned + '='.repeat((4 - (cleaned.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

function safeDecodeURIComponent(str: string): string {
  try {
    return decodeURIComponent(str)
  } catch {
    return str
  }
}

function isTruthyParam(val: string | null): boolean {
  if (!val) return false
  const lower = val.toLowerCase()
  return lower === '1' || lower === 'true' || lower === 'yes'
}

/**
 * 解析单条分享链接为 ManualNodeConfig
 * 支持: vless://, vmess://, ss://, trojan://, hy2://, hysteria2://, tuic://, socks5://, socks://, http://, https://
 */
export function parseProxyUri(rawUri: string): ManualNodeConfig | null {
  const line = rawUri.trim()
  if (!line || !line.includes('://')) return null

  const schemeEnd = line.indexOf('://')
  const scheme = line.slice(0, schemeEnd).toLowerCase()

  try {
    if (scheme === 'vmess') {
      const payload = line.slice(schemeEnd + 3).trim()
      const jsonStr = decodeBase64Utf8(payload)
      const data = JSON.parse(jsonStr) as Record<string, any>
      const rawNet = String(data.net || 'tcp').toLowerCase()
      const network: ProxyNetwork = ['tcp', 'ws', 'grpc', 'h2', 'http'].includes(rawNet)
        ? (rawNet as ProxyNetwork)
        : 'tcp'
      const tls = data.tls === 'tls' || data.tls === true || data.tls === '1'
      const node = createDefaultNode('vmess', data.ps || `${data.add}:${data.port}`)
      node.server = ensureString(data.add).trim()
      node.port = Number(data.port) || 443
      node.uuid = ensureString(data.id).trim()
      node.alterId = Number(data.aid) || 0
      node.cipher = ensureString(data.scy || 'auto').trim() || 'auto'
      node.network = network
      node.tls = tls
      node.servername = ensureString(data.sni || data.host).trim()
      node.sni = node.servername
      node.alpn = ensureString(data.alpn)
      node.clientFingerprint = ensureString(data.fp)
      node.skipCertVerify = isTruthyParam(ensureString(data.allowInsecure || data.skipCertVerify))
      if (network === 'ws') {
        node.wsPath = ensureString(data.path || '/').trim() || '/'
        node.wsHost = ensureString(data.host).trim()
      } else if (network === 'grpc') {
        node.grpcServiceName = ensureString(data.path || data.serviceName).trim()
      } else if (network === 'h2') {
        node.h2Path = ensureString(data.path || '/').trim() || '/'
        node.h2Host = ensureString(data.host).trim()
      } else if (network === 'http') {
        node.httpPath = ensureString(data.path || '/').trim() || '/'
        node.httpHost = ensureString(data.host).trim()
      }
      return node.server ? node : null
    }

    if (scheme === 'ss') {
      const withoutScheme = line.slice(schemeEnd + 3)
      const hashIdx = withoutScheme.indexOf('#')
      const rawName = hashIdx >= 0 ? safeDecodeURIComponent(withoutScheme.slice(hashIdx + 1)) : ''
      const beforeHash = hashIdx >= 0 ? withoutScheme.slice(0, hashIdx) : withoutScheme
      const queryIdx = beforeHash.indexOf('?')
      const queryStr = queryIdx >= 0 ? beforeHash.slice(queryIdx + 1) : ''
      const mainPart = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash

      let cipher = ''
      let password = ''
      let server = ''
      let port = 8388

      if (mainPart.includes('@')) {
        // SIP002: base64(method:password)@host:port 或 method:password@host:port
        const atIdx = mainPart.lastIndexOf('@')
        const userInfoRaw = mainPart.slice(0, atIdx)
        const hostPort = mainPart.slice(atIdx + 1)

        const decodedUserInfo = userInfoRaw.includes(':')
          ? safeDecodeURIComponent(userInfoRaw)
          : decodeBase64Utf8(userInfoRaw)
        const colonIdx = decodedUserInfo.indexOf(':')
        if (colonIdx === -1) return null
        cipher = decodedUserInfo.slice(0, colonIdx)
        password = decodedUserInfo.slice(colonIdx + 1)

        const parsedHost = parseHostPort(hostPort, 8388)
        if (!parsedHost) return null
        server = parsedHost.server
        port = parsedHost.port
      } else {
        // Legacy: base64(method:password@host:port)
        const decoded = decodeBase64Utf8(mainPart)
        const atIdx = decoded.lastIndexOf('@')
        if (atIdx === -1) return null
        const userInfo = decoded.slice(0, atIdx)
        const hostPort = decoded.slice(atIdx + 1)
        const colonIdx = userInfo.indexOf(':')
        if (colonIdx === -1) return null
        cipher = userInfo.slice(0, colonIdx)
        password = userInfo.slice(colonIdx + 1)
        const parsedHost = parseHostPort(hostPort, 8388)
        if (!parsedHost) return null
        server = parsedHost.server
        port = parsedHost.port
      }

      const node = createDefaultNode('ss', rawName || `SS-${server}:${port}`)
      node.server = server
      node.port = port
      node.cipher = cipher
      node.password = password

      if (queryStr) {
        const params = new URLSearchParams(queryStr)
        const pluginParam = params.get('plugin')
        if (pluginParam) {
          const segments = pluginParam.split(';')
          const rawPluginName = segments[0].trim()
          node.plugin = rawPluginName === 'obfs-local' || rawPluginName === 'simple-obfs' ? 'obfs' : rawPluginName
          for (const seg of segments.slice(1)) {
            const eqIdx = seg.indexOf('=')
            const pk = eqIdx >= 0 ? seg.slice(0, eqIdx) : seg
            const pv = eqIdx >= 0 ? seg.slice(eqIdx + 1) : undefined
            if (!pk) continue
            const key = pk.trim()
            const val = pv !== undefined ? pv.trim() : 'true'
            if (key === 'obfs' || key === 'mode') node.pluginMode = val
            else if (key === 'obfs-host' || key === 'host') node.pluginHost = val
            else if (key === 'path') node.pluginPath = val
            else if (key === 'tls') node.pluginTls = val !== 'false' && val !== '0'
            else if (key === 'password') node.pluginPassword = val
            else if (key === 'version') node.pluginVersion = val
          }
        }
        if (params.get('uot') === '1') node.udpOverTcp = true
      }

      return node.server ? node : null
    }

    // URL 标准格式: vless, trojan, hy2/hysteria2, tuic, socks5/socks, http/https
    const normalizedScheme = scheme === 'hy2' ? 'hysteria2' : scheme === 'socks' ? 'socks5' : scheme
    const explicitPort = extractExplicitPortFromUri(line)
    const url = new URL(line.replace(/^[a-zA-Z0-9+.-]+:\/\//, 'http://'))
    const server = url.hostname.replace(/^\[|\]$/g, '')
    const port = explicitPort ?? getUriDefaultPort(scheme)
    const name = url.hash ? safeDecodeURIComponent(url.hash.slice(1)) : `${normalizedScheme.toUpperCase()}-${server}:${port}`
    const params = url.searchParams

    if (normalizedScheme === 'vless') {
      const node = createDefaultNode('vless', name)
      node.server = server
      node.port = port
      node.uuid = safeDecodeURIComponent(url.username)
      const security = (params.get('security') || '').toLowerCase()
      const pbk = params.get('pbk') || params.get('publicKey') || ''
      node.tls = security === 'tls' || security === 'reality' || Boolean(pbk)
      node.flow = params.get('flow') || ''
      node.servername = params.get('sni') || params.get('servername') || params.get('peer') || ''
      node.sni = node.servername
      node.realityPublicKey = pbk
      node.realityShortId = params.get('sid') || params.get('shortId') || ''
      node.clientFingerprint = params.get('fp') || (pbk ? 'chrome' : '')
      node.alpn = params.get('alpn') || ''
      node.skipCertVerify = isTruthyParam(params.get('allowInsecure') || params.get('insecure'))
      node.packetEncoding = params.get('packetEncoding') || ''

      const rawType = (params.get('type') || 'tcp').toLowerCase()
      node.network = ['tcp', 'ws', 'grpc', 'h2', 'http'].includes(rawType)
        ? (rawType as ProxyNetwork)
        : 'tcp'
      if (node.network === 'ws') {
        node.wsPath = params.get('path') || '/'
        node.wsHost = params.get('host') || ''
      } else if (node.network === 'grpc') {
        node.grpcServiceName = params.get('serviceName') || params.get('path') || ''
      } else if (node.network === 'h2') {
        node.h2Path = params.get('path') || '/'
        node.h2Host = params.get('host') || ''
      } else if (node.network === 'http') {
        node.httpPath = params.get('path') || '/'
        node.httpHost = params.get('host') || ''
      }
      return node.server && node.uuid ? node : null
    }

    if (normalizedScheme === 'trojan') {
      const node = createDefaultNode('trojan', name)
      node.server = server
      node.port = port
      node.password = url.password
        ? `${safeDecodeURIComponent(url.username)}:${safeDecodeURIComponent(url.password)}`
        : safeDecodeURIComponent(url.username)
      node.sni = params.get('sni') || params.get('peer') || ''
      node.servername = node.sni
      node.skipCertVerify = isTruthyParam(params.get('allowInsecure') || params.get('insecure'))
      node.alpn = params.get('alpn') || ''
      node.clientFingerprint = params.get('fp') || ''

      const rawType = (params.get('type') || 'tcp').toLowerCase()
      node.network = ['tcp', 'ws', 'grpc'].includes(rawType) ? (rawType as ProxyNetwork) : 'tcp'
      if (node.network === 'ws') {
        node.wsPath = params.get('path') || '/'
        node.wsHost = params.get('host') || ''
      } else if (node.network === 'grpc') {
        node.grpcServiceName = params.get('serviceName') || params.get('path') || ''
      }
      return node.server && node.password ? node : null
    }

    if (normalizedScheme === 'hysteria2') {
      const node = createDefaultNode('hysteria2', name)
      node.server = server
      node.port = port
      // hy2://auth@host:port 或 hy2://user:pass@host:port
      node.password = url.password
        ? `${safeDecodeURIComponent(url.username)}:${safeDecodeURIComponent(url.password)}`
        : safeDecodeURIComponent(url.username)
      node.sni = params.get('sni') || params.get('peer') || ''
      node.servername = node.sni
      node.skipCertVerify = isTruthyParam(params.get('insecure') || params.get('allowInsecure'))
      node.obfs = params.get('obfs') || ''
      node.obfsPassword = params.get('obfs-password') || ''
      node.ports = params.get('mport') || params.get('ports') || ''
      node.fingerprint = params.get('pinSHA256') || params.get('fingerprint') || ''
      node.alpn = params.get('alpn') || ''
      return node.server && node.password ? node : null
    }

    if (normalizedScheme === 'tuic') {
      const node = createDefaultNode('tuic', name)
      node.server = server
      node.port = port
      node.uuid = safeDecodeURIComponent(url.username)
      node.password = safeDecodeURIComponent(url.password)
      node.sni = params.get('sni') || ''
      node.servername = node.sni
      node.congestionController = params.get('congestion_control') || 'bbr'
      node.udpRelayMode = params.get('udp_relay_mode') || 'native'
      node.alpn = params.get('alpn') || 'h3'
      node.skipCertVerify = isTruthyParam(params.get('allow_insecure') || params.get('insecure'))
      node.disableSni = isTruthyParam(params.get('disable_sni'))
      node.reduceRtt = isTruthyParam(params.get('reduce_rtt'))
      return node.server && node.uuid ? node : null
    }

    if (normalizedScheme === 'socks5' || normalizedScheme === 'http' || normalizedScheme === 'https') {
      const proto: ManualNodeProtocol = normalizedScheme === 'socks5' ? 'socks5' : 'http'
      const node = createDefaultNode(proto, name)
      node.server = server
      node.port = port
      // 兼容 socks5://base64(user:pass)@host:port 形式
      let user = safeDecodeURIComponent(url.username)
      let pass = safeDecodeURIComponent(url.password)
      if (user && !pass && !user.includes(':')) {
        try {
          const decoded = decodeBase64Utf8(user)
          if (decoded.includes(':')) {
            const idx = decoded.indexOf(':')
            user = decoded.slice(0, idx)
            pass = decoded.slice(idx + 1)
          }
        } catch {}
      }
      node.username = user
      node.password = pass
      node.tls = normalizedScheme === 'https' || isTruthyParam(params.get('tls'))
      node.skipCertVerify = isTruthyParam(params.get('allowInsecure') || params.get('insecure'))
      return node.server ? node : null
    }

    return null
  } catch {
    return null
  }
}

/**
 * 批量解析多行分享链接 / Base64 节点列表 / Clash YAML 文本为 ManualNodeConfig 数组
 */
export function parseProxyUris(rawInput: string): { nodes: ManualNodeConfig[]; failedLines: string[] } {
  const trimmed = (rawInput || '').trim()
  if (!trimmed) return { nodes: [], failedLines: [] }

  // 1. 若本身为 Clash YAML (含 proxies:) 直接解析
  if (/^\s*proxies\s*:/m.test(trimmed) || /^\s*-\s+name\s*:/m.test(trimmed)) {
    const yamlNodes = yamlToNodesList(trimmed)
    if (yamlNodes.length > 0) {
      return { nodes: yamlNodes, failedLines: [] }
    }
  }

  // 2. 若整段是 Base64 编码的订阅内容，先解码
  let textToParse = trimmed
  if (!trimmed.includes('://') && /^[A-Za-z0-9+/=_\-\r\n\s]+$/.test(trimmed)) {
    try {
      const decoded = decodeBase64Utf8(trimmed)
      if (decoded.includes('://') || /^\s*proxies\s*:/m.test(decoded)) {
        textToParse = decoded
      }
    } catch {}
  }

  if (/^\s*proxies\s*:/m.test(textToParse)) {
    const yamlNodes = yamlToNodesList(textToParse)
    if (yamlNodes.length > 0) {
      return { nodes: yamlNodes, failedLines: [] }
    }
  }

  const lines = textToParse
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))

  const nodes: ManualNodeConfig[] = []
  const failedLines: string[] = []

  for (const line of lines) {
    const parsed = parseProxyUri(line)
    if (parsed) {
      nodes.push(parsed)
    } else {
      failedLines.push(line)
    }
  }

  return { nodes, failedLines }
}

/**
 * 从任意上游订阅响应体 (Clash YAML / Base64 / 分享链接列表) 提取 Clash 代理字典数组
 * 用于聚合合并多个订阅源时无损保留所有上游字段
 */
export function extractClashProxiesFromPayload(payload: string): Record<string, any>[] {
  const trimmed = (payload || '').trim()
  if (!trimmed) return []

  // 1. 优先尝试直接解析 Clash YAML (完整保留所有上游扩展字段，不做有损字段裁剪)
  try {
    const doc = yaml.load(trimmed) as any
    if (doc && typeof doc === 'object') {
      if (Array.isArray(doc.proxies)) {
        return doc.proxies.filter((item: unknown): item is Record<string, any> =>
          Boolean(item && typeof item === 'object' && (item as any).name && (item as any).type)
        )
      }
      if (Array.isArray(doc)) {
        const valid = doc.filter((item: unknown): item is Record<string, any> =>
          Boolean(item && typeof item === 'object' && (item as any).name && (item as any).type)
        )
        if (valid.length > 0) return valid
      }
    }
  } catch {
    // 非 YAML 格式，继续按 Base64 / URI 列表解析
  }

  // 2. 按 Base64 或多行分享链接解析并转为 Clash 代理对象
  const { nodes } = parseProxyUris(trimmed)
  return nodes.map(configToClashProxy)
}
