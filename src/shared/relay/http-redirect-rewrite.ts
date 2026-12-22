// Plain-HTTP navigation 302->200 JS redirect rewrite whitelist contract.
//
// Strictly limited to explicit user-configured plain `http://` URL prefixes
// (never `https://`, no MITM/certificates, never credentials or wildcards).
// Only browser document navigations (`GET`, `Accept: text/html`, and when
// present `Sec-Fetch-Mode: navigate` / `Sec-Fetch-Dest: document|iframe`) are
// eligible so XHR/fetch/API/script requests are never altered.

export const DEFAULT_HTTP_REDIRECT_BRIDGE_PORT = 17899
export const MAX_HTTP_REDIRECT_RULES = 64

export const RELAY_HTTP_REDIRECT_CHANNELS = [
  'relayHttpRedirectState',
  'relayHttpRedirectSave'
] as const

export interface HttpRedirectRewriteConfig {
  enabled: boolean
  rules: string[]
}

export interface HttpRedirectRewriteStatus extends HttpRedirectRewriteConfig {
  active: boolean
  listenPort: number | null
  upstreamPort: number | null
  rewrittenCount: number
  lastError: string | null
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'])

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function normalizedOrigin(url: URL): string {
  const host = url.hostname.toLowerCase()
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  const port = url.port && url.port !== '80' ? `:${url.port}` : ''
  return `http://${formattedHost}${port}`
}

function normalizedPathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/'
  return pathname.endsWith('/') ? pathname.slice(0, -1) || '/' : pathname
}

/**
 * Validates and normalizes a single plain-HTTP whitelist URL prefix.
 * Strips `?query` and `#fragment` so pasted full login URLs never persist
 * per-user query parameters (such as userId/token).
 */
export function normalizeHttpRedirectRule(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('白名单规则必须是字符串。')
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('白名单地址不能为空。')
  if (trimmed.length > 512 || hasControlChar(trimmed)) {
    throw new Error('白名单地址过长或包含非法控制字符。')
  }
  if (/\s/u.test(trimmed)) {
    throw new Error('单条白名单地址不能包含空白字符。')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`白名单地址格式无效：${trimmed}`)
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('仅支持明文 http:// 白名单地址，不对 HTTPS 做解密改写。')
  }
  if (parsed.username || parsed.password) {
    throw new Error('白名单地址不能包含账号或密码凭据。')
  }
  const host = parsed.hostname.toLowerCase()
  if (!host || host.includes('*') || parsed.pathname.includes('*')) {
    throw new Error('白名单地址不支持通配符，请填写明确的主机与路径前缀。')
  }
  if (LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost')) {
    throw new Error('不支持将本机回环地址加入 302 改写白名单。')
  }
  if (parsed.port) {
    const portNum = Number(parsed.port)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('白名单地址端口号无效。')
    }
  }
  const path = normalizedPathname(parsed.pathname)
  return path === '/' ? `${normalizedOrigin(parsed)}/` : `${normalizedOrigin(parsed)}${path}`
}

export function validateHttpRedirectConfig(raw: unknown): HttpRedirectRewriteConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('HTTP 302 改写配置格式无效。')
  }
  const record = raw as Record<string, unknown>
  const keys = Object.keys(record).sort()
  if (keys.join(',') !== 'enabled,rules') {
    throw new Error('HTTP 302 改写配置字段不完整或包含未知项。')
  }
  if (typeof record.enabled !== 'boolean') {
    throw new Error('enabled 必须是布尔值。')
  }
  if (!Array.isArray(record.rules)) {
    throw new Error('rules 必须是白名单地址数组。')
  }
  if (record.rules.length > MAX_HTTP_REDIRECT_RULES) {
    throw new Error(`白名单规则数量不能超过 ${MAX_HTTP_REDIRECT_RULES} 条。`)
  }
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const item of record.rules) {
    const normalized = normalizeHttpRedirectRule(item)
    if (!seen.has(normalized)) {
      seen.add(normalized)
      deduped.push(normalized)
    }
  }
  return { enabled: record.enabled, rules: deduped }
}

export function matchesHttpRedirectRule(requestUrl: string, rules: readonly string[]): boolean {
  if (rules.length === 0) return false
  let parsed: URL
  try {
    parsed = new URL(requestUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password) return false
  const reqOrigin = normalizedOrigin(parsed)
  const reqPath = normalizedPathname(parsed.pathname)

  for (const rule of rules) {
    let parsedRule: URL
    try {
      parsedRule = new URL(rule)
    } catch {
      continue
    }
    if (parsedRule.protocol !== 'http:') continue
    if (normalizedOrigin(parsedRule) !== reqOrigin) continue
    const rulePath = normalizedPathname(parsedRule.pathname)
    if (rulePath === '/') return true
    if (reqPath === rulePath || reqPath.startsWith(`${rulePath}/`)) return true
  }
  return false
}

function headerText(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.join(', ')
  return typeof value === 'string' ? value : ''
}

export function isRedirectStatusCode(statusCode: number | undefined): boolean {
  return typeof statusCode === 'number' && REDIRECT_STATUSES.has(statusCode)
}

/**
 * Returns true iff the incoming plain-HTTP request is a browser document
 * navigation (`GET` + `Accept` containing `text/html`, and when present
 * `Sec-Fetch-Mode: navigate` / `Sec-Fetch-Dest: document|iframe`) targeting
 * an explicitly whitelisted plain-HTTP URL prefix.
 */
export function shouldRewriteHttpNavigation(
  method: string | undefined,
  headers: Record<string, string | string[] | undefined>,
  requestUrl: string,
  rules: readonly string[]
): boolean {
  if (!method || method.toUpperCase() !== 'GET') return false
  const accept = headerText(headers['accept']).toLowerCase()
  if (!accept.includes('text/html')) return false
  const secFetchMode = headerText(headers['sec-fetch-mode']).trim().toLowerCase()
  if (secFetchMode && secFetchMode !== 'navigate') return false
  const secFetchDest = headerText(headers['sec-fetch-dest']).trim().toLowerCase()
  if (secFetchDest && secFetchDest !== 'document' && secFetchDest !== 'iframe') return false
  return matchesHttpRedirectRule(requestUrl, rules)
}

/**
 * Resolves `Location` against the original request URL and renders a minimal
 * XSS-safe `window.location.replace(...)` HTML page. Returns `null` if the
 * resolved target is not `http:` or `https:` (e.g. `javascript:` / `data:`).
 */
export function buildSafeRedirectHtml(rawLocation: string, baseRequestUrl: string): string | null {
  const trimmed = rawLocation.trim()
  if (!trimmed || hasControlChar(trimmed)) return null
  let resolved: URL
  try {
    resolved = new URL(trimmed, baseRequestUrl)
  } catch {
    return null
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return null
  }
  const safeJsLiteral = JSON.stringify(resolved.toString())
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
  return `<!doctype html><meta charset="utf-8"><script>window.location.replace(${safeJsLiteral});</script>`
}
