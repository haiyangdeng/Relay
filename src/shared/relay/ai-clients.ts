import type { DedicatedListenerSummary } from './dedicated-listeners'

export interface AiClientAssociation {
  owned: {
    instanceId: string | undefined
    configurationRevision: string | undefined
    running: boolean
    pid: number | undefined
    httpPort: number | undefined
    dedicated: DedicatedListenerSummary | undefined
    httpLive: boolean
    socksLive: boolean
  }
  claudeCode: {
    // The port the caller intends to write into ~/.claude/settings.json env.
    requestedPort: number | undefined
    // True only for a live fixed-node dedicated HTTP listener. False => Code configuration must be
    // refused (no live owned entry to associate with).
    listenerLive: boolean
    refusesIfNotLive: true
  }
  codex: {
    configPath: string
    exists: boolean
    neverWrites: true
  }
  browserProxy: {
    httpPort: number | undefined
    ownedLive: boolean
    note: string
  }
  loopbackDirect: {
    // Login callbacks to 127.0.0.1 stay direct: the client env NO_PROXY merge
    // always contains loopback; the dedicated listeners never capture loopback
    // because the OS routes 127.0.0.1 connections directly.
    containsLoopback: true
    regression: string
  }
  warnings: string[]
}

export type ClaudeDesktopState =
  'notInstalled' | 'closed' | 'protected' | 'unprotected' | 'unconfirmed'

export interface ClaudeSocketAudit {
  inspected: boolean
  processCount: number
  proxiedCount: number
  loopbackCount: number
  directExternalTcp: number
  directExternalUdp: number
  directExternalIpv6: number
}

export const EMPTY_CLAUDE_SOCKET_AUDIT: ClaudeSocketAudit = {
  inspected: false,
  processCount: 0,
  proxiedCount: 0,
  loopbackCount: 0,
  directExternalTcp: 0,
  directExternalUdp: 0,
  directExternalIpv6: 0
}

export function hasDirectExternalSocket(audit?: ClaudeSocketAudit | null): boolean {
  if (!audit?.inspected) return false
  return audit.directExternalTcp > 0 || audit.directExternalUdp > 0 || audit.directExternalIpv6 > 0
}

export interface ClaudeCodeProtectionAudit {
  exists: boolean
  configuredProxy: string | null
  allFourMatch: boolean
  pinnedToDedicated: boolean
  noProxySafe: boolean
  allProxySafe: boolean
  browserPinned: boolean
}

export interface ClaudeDesktopProtectionStatus {
  installed: boolean
  desktopState: ClaudeDesktopState
  runningProxyServer: string | null
  expectedProxyServer: string | null
  matchesExpectedProxy: boolean
  failClosedArguments: string[]
  claudeCode: ClaudeCodeProtectionAudit
  socketAudit: ClaudeSocketAudit
  warnings: string[]
}

export interface ClaudeDesktopLaunchResult {
  status: 'launched' | 'activated' | 'relaunched' | 'skipped'
  proxyServer: string
  httpPort: number
  socksPort?: number
  arguments: string[]
  warnings: string[]
  preLaunchSocketAudit?: ClaudeSocketAudit
}

export const RELAY_CLAUDE_AUTO_RECOVER_CHANNELS = [
  'relayClaudeAutoRecoverRead',
  'relayClaudeAutoRecoverSet'
] as const

export const RELAY_CLAUDE_AUTO_RECOVER_EVENT_CHANNEL = 'relayClaudeAutoRecoverUpdated' as const

export interface ClaudeAutoRecoverState {
  enabled: boolean
  inProgress: boolean
  pausedByFailures: boolean
  consecutiveFailures: number
  attemptCount: number
  lastRecoveredAt?: string
  lastRecoveredProxy?: string
  lastRecoveredLeakSummary?: string
  lastFailureAt?: string
  lastFailureReason?: string
}

export function validateClaudeAutoRecoverToggleInput(raw: unknown): { enabled: boolean } {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => key !== 'enabled') ||
    typeof (raw as { enabled?: unknown }).enabled !== 'boolean'
  ) {
    throw new Error('Claude 自动安全重启开关参数无效。')
  }
  return { enabled: (raw as { enabled: boolean }).enabled }
}

export type ClaudeProtectionAlertStatus =
  | 'ok'
  | 'inactive'
  | 'unprotected'
  | 'portMismatch'
  | 'socketLeak'
  | 'proxyDown'
  | 'configTampered'
  | 'unconfirmed'

export interface ClaudeProtectionAlertState {
  status: ClaudeProtectionAlertStatus
  summary: string
  detail: string
  runningProxyServer: string | null
  expectedProxyServer: string | null
  directExternalTcp: number
  directExternalUdp: number
  directExternalIpv6: number
  canRelaunch: boolean
  checkedAt: string
}

export function isClaudeProtectionAlert(
  state: ClaudeProtectionAlertState | null | undefined
): boolean {
  return !!state && state.status !== 'ok' && state.status !== 'inactive'
}

export interface ClaudeExitIpResult {
  ip: string
  ipVersion: 4 | 6
  country?: string
  countryCode?: string
  region?: string
  city?: string
  asn?: string
  organization?: string
  provider: 'ip.sb' | 'ipwho.is'
  nodeRoute: string
  proxyPort: number
  checkedAt: string
  baselineStatus: 'initialized' | 'matched' | 'changed'
  baselineIp?: string
  baselineCountry?: string
  baselineUpdatedAt?: string
}

const DESKTOP_STATES = new Set<ClaudeDesktopState>([
  'notInstalled',
  'closed',
  'protected',
  'unprotected',
  'unconfirmed'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new Error('Claude 防直连状态字段无效。')
  return value as string[]
}

function nonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    throw new Error(`${label}字段无效。`)
  return value
}

export function validateClaudeSocketAudit(raw: unknown): ClaudeSocketAudit {
  if (!isRecord(raw) || typeof raw.inspected !== 'boolean')
    throw new Error('Claude 连接审计字段无效。')
  return {
    inspected: raw.inspected,
    processCount: nonNegativeInt(raw.processCount, 'Claude 进程计数'),
    proxiedCount: nonNegativeInt(raw.proxiedCount, 'Claude 代理连接计数'),
    loopbackCount: nonNegativeInt(raw.loopbackCount, 'Claude 回环连接计数'),
    directExternalTcp: nonNegativeInt(raw.directExternalTcp, 'Claude 直连 TCP 计数'),
    directExternalUdp: nonNegativeInt(raw.directExternalUdp, 'Claude 直连 UDP 计数'),
    directExternalIpv6: nonNegativeInt(raw.directExternalIpv6, 'Claude 直连 IPv6 计数')
  }
}

export function validateClaudeDesktopStatus(raw: unknown): ClaudeDesktopProtectionStatus {
  if (!isRecord(raw) || !isRecord(raw.claudeCode)) throw new Error('Claude 防直连状态无效。')
  const state = raw.desktopState
  if (typeof state !== 'string' || !DESKTOP_STATES.has(state as ClaudeDesktopState))
    throw new Error('Claude 桌面端状态无效。')
  if (
    typeof raw.installed !== 'boolean' ||
    typeof raw.matchesExpectedProxy !== 'boolean' ||
    (raw.runningProxyServer !== null &&
      raw.runningProxyServer !== undefined &&
      typeof raw.runningProxyServer !== 'string') ||
    (raw.expectedProxyServer !== null &&
      raw.expectedProxyServer !== undefined &&
      typeof raw.expectedProxyServer !== 'string')
  )
    throw new Error('Claude 桌面端代理状态无效。')
  const code = raw.claudeCode
  if (
    typeof code.exists !== 'boolean' ||
    (code.configuredProxy !== null &&
      code.configuredProxy !== undefined &&
      typeof code.configuredProxy !== 'string') ||
    typeof code.allFourMatch !== 'boolean' ||
    typeof code.pinnedToDedicated !== 'boolean' ||
    typeof code.noProxySafe !== 'boolean' ||
    (code.allProxySafe !== undefined && typeof code.allProxySafe !== 'boolean') ||
    (code.browserPinned !== undefined && typeof code.browserPinned !== 'boolean')
  )
    throw new Error('Claude Code 审计状态无效。')
  const socketAudit =
    raw.socketAudit === undefined
      ? { ...EMPTY_CLAUDE_SOCKET_AUDIT }
      : validateClaudeSocketAudit(raw.socketAudit)
  return {
    installed: raw.installed,
    desktopState: state as ClaudeDesktopState,
    runningProxyServer: (raw.runningProxyServer as string | null | undefined) ?? null,
    expectedProxyServer: (raw.expectedProxyServer as string | null | undefined) ?? null,
    matchesExpectedProxy: raw.matchesExpectedProxy,
    failClosedArguments: stringList(raw.failClosedArguments),
    claudeCode: {
      exists: code.exists,
      configuredProxy: (code.configuredProxy as string | null | undefined) ?? null,
      allFourMatch: code.allFourMatch,
      pinnedToDedicated: code.pinnedToDedicated,
      noProxySafe: code.noProxySafe,
      allProxySafe: code.allProxySafe ?? true,
      browserPinned: code.browserPinned ?? false
    },
    socketAudit,
    warnings: stringList(raw.warnings)
  }
}

export function validateClaudeDesktopLaunchResult(raw: unknown): ClaudeDesktopLaunchResult {
  if (!isRecord(raw)) throw new Error('Claude 安全启动回执无效。')
  if (
    (raw.status !== 'launched' &&
      raw.status !== 'activated' &&
      raw.status !== 'relaunched' &&
      raw.status !== 'skipped') ||
    typeof raw.proxyServer !== 'string' ||
    typeof raw.httpPort !== 'number' ||
    !Number.isInteger(raw.httpPort) ||
    raw.httpPort < 1024 ||
    raw.httpPort > 65535 ||
    (raw.socksPort !== undefined &&
      raw.socksPort !== null &&
      (typeof raw.socksPort !== 'number' ||
        !Number.isInteger(raw.socksPort) ||
        raw.socksPort < 1024 ||
        raw.socksPort > 65535))
  )
    throw new Error('Claude 安全启动回执字段无效。')
  const preLaunchSocketAudit =
    raw.preLaunchSocketAudit === undefined || raw.preLaunchSocketAudit === null
      ? undefined
      : validateClaudeSocketAudit(raw.preLaunchSocketAudit)
  return {
    status: raw.status,
    proxyServer: raw.proxyServer,
    httpPort: raw.httpPort,
    ...(typeof raw.socksPort === 'number' ? { socksPort: raw.socksPort } : {}),
    arguments: stringList(raw.arguments),
    warnings: stringList(raw.warnings),
    ...(preLaunchSocketAudit ? { preLaunchSocketAudit } : {})
  }
}
