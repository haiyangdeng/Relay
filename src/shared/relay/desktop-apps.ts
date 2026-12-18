import {
  validateClaudeSocketAudit,
  type ClaudeDesktopState,
  type ClaudeSocketAudit
} from './ai-clients'

export type DesktopAppRunState = ClaudeDesktopState

export interface DesktopClaudeAppInfo {
  installed: boolean
  appName: string
  iconDataUrl: string | null
  desktopState: DesktopAppRunState
  runningProxyServer: string | null
  expectedProxyServer: string | null
  matchesExpectedProxy: boolean
  socketAudit?: ClaudeSocketAudit
  warnings: string[]
}

export interface DesktopAntigravityAppInfo {
  installed: boolean
  appName: string
  iconDataUrl: string | null
  appState: DesktopAppRunState
  runningProxyServer: string | null
  expectedProxyServer: string | null
  matchesExpectedProxy: boolean
  arguments: string[]
  warnings: string[]
}

export interface RelayDesktopAppsStatus {
  claude: DesktopClaudeAppInfo
  antigravity: DesktopAntigravityAppInfo
  antigravityProxyLive?: boolean
  claudeProxyLive?: boolean
}

export interface AntigravityLaunchResult {
  status: 'launched' | 'activated'
  proxyServer: string
  httpPort: number
  arguments: string[]
  warnings: string[]
}

const APP_STATES = new Set<DesktopAppRunState>([
  'notInstalled',
  'closed',
  'protected',
  'unprotected',
  'unconfirmed'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new Error(`${label}字段无效。`)
  return value as string[]
}

function optionalString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error(`${label}字段无效。`)
  return value
}

export function validateIconDataUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || value.length > 96_000) return null
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u.test(value)) return null
  return value
}

export function validateDesktopAppsStatus(raw: unknown): RelayDesktopAppsStatus {
  if (!isRecord(raw) || !isRecord(raw.claude) || !isRecord(raw.antigravity))
    throw new Error('桌面应用状态回执无效。')
  const claude = raw.claude
  const agy = raw.antigravity
  if (
    typeof claude.installed !== 'boolean' ||
    typeof claude.appName !== 'string' ||
    typeof claude.desktopState !== 'string' ||
    !APP_STATES.has(claude.desktopState as DesktopAppRunState) ||
    typeof claude.matchesExpectedProxy !== 'boolean'
  )
    throw new Error('Claude 应用状态字段无效。')
  if (
    typeof agy.installed !== 'boolean' ||
    typeof agy.appName !== 'string' ||
    typeof agy.appState !== 'string' ||
    !APP_STATES.has(agy.appState as DesktopAppRunState) ||
    typeof agy.matchesExpectedProxy !== 'boolean'
  )
    throw new Error('Antigravity 应用状态字段无效。')
  return {
    claude: {
      installed: claude.installed,
      appName: claude.appName.slice(0, 60),
      iconDataUrl: validateIconDataUrl(claude.iconDataUrl),
      desktopState: claude.desktopState as DesktopAppRunState,
      runningProxyServer: optionalString(claude.runningProxyServer, 'Claude 运行代理'),
      expectedProxyServer: optionalString(claude.expectedProxyServer, 'Claude 预期代理'),
      matchesExpectedProxy: claude.matchesExpectedProxy,
      ...(claude.socketAudit !== undefined
        ? { socketAudit: validateClaudeSocketAudit(claude.socketAudit) }
        : {}),
      warnings: stringList(claude.warnings, 'Claude 状态提示')
    },
    antigravity: {
      installed: agy.installed,
      appName: agy.appName.slice(0, 60),
      iconDataUrl: validateIconDataUrl(agy.iconDataUrl),
      appState: agy.appState as DesktopAppRunState,
      runningProxyServer: optionalString(agy.runningProxyServer, 'Antigravity 运行代理'),
      expectedProxyServer: optionalString(agy.expectedProxyServer, 'Antigravity 预期代理'),
      matchesExpectedProxy: agy.matchesExpectedProxy,
      arguments: stringList(agy.arguments, 'Antigravity 启动参数'),
      warnings: stringList(agy.warnings, 'Antigravity 状态提示')
    }
  }
}

export function validateAntigravityLaunchResult(raw: unknown): AntigravityLaunchResult {
  if (!isRecord(raw)) throw new Error('Antigravity 启动回执无效。')
  if (
    (raw.status !== 'launched' && raw.status !== 'activated') ||
    typeof raw.proxyServer !== 'string' ||
    typeof raw.httpPort !== 'number' ||
    !Number.isInteger(raw.httpPort) ||
    raw.httpPort < 1024 ||
    raw.httpPort > 65535
  )
    throw new Error('Antigravity 启动回执字段无效。')
  return {
    status: raw.status,
    proxyServer: raw.proxyServer,
    httpPort: raw.httpPort,
    arguments: stringList(raw.arguments, 'Antigravity 启动参数'),
    warnings: stringList(raw.warnings, 'Antigravity 启动提示')
  }
}
