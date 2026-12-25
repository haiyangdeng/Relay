// Local-only background protection monitor for Claude Desktop & Claude Code.
//
// Runs strictly locally (Darwin libproc argv/socket inspection + local owned
// listener checks) with ZERO outbound internet requests. Detects:
//   1. Live direct external TCP/UDP/IPv6 sockets from Claude or child/MCP processes
//   2. Unprotected or unconfirmed launches (Dock/Finder/Spotlight or Squirrel self-relaunch)
//   3. Failed or incomplete process-tree socket audits (never silently reports "ok")
//   4. Stale/mismatched locked proxy ports
//   5. Relay dedicated listener down while Claude stays fail-closed offline
//   6. External tampering/reset of ~/.claude/settings.json (wrong port, unsafe NO_PROXY, ALL_PROXY)
import { access, chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import {
  hasDirectExternalSocket,
  isClaudeProtectionAlert,
  type ClaudeAutoRecoverState,
  type ClaudeDesktopLaunchResult,
  type ClaudeDesktopProtectionStatus,
  type ClaudeProtectionAlertState,
  type ClaudeSocketAudit
} from '../../../shared/relay/ai-clients'

export const CLAUDE_AUTO_RECOVER_FILE = 'claude-auto-recover.json'

export async function readClaudeAutoRecoverSetting(stateRoot: string): Promise<boolean> {
  try {
    const raw = await readFile(join(stateRoot, CLAUDE_AUTO_RECOVER_FILE), 'utf8')
    const parsed = JSON.parse(raw) as { enabled?: unknown }
    return parsed?.enabled === true
  } catch {
    return false
  }
}

export async function writeClaudeAutoRecoverSetting(
  stateRoot: string,
  enabled: boolean,
  updatedAt = new Date().toISOString()
): Promise<void> {
  await mkdir(stateRoot, { recursive: true, mode: 0o700 })
  const targetPath = join(stateRoot, CLAUDE_AUTO_RECOVER_FILE)
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  const payload = `${JSON.stringify({ version: 1, enabled: !!enabled, updatedAt }, null, 2)}\n`
  try {
    await writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 })
    await chmod(tempPath, 0o600)
    await rename(tempPath, targetPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

interface ClaudeBackupRecord {
  dirName: string
  order: number | null
  createdAt: string
  phase: string
  originalExists: boolean | null
  originalDigest: string | null
  installedDigest: string | null
  hasRestoredMarker: boolean
}

function compareBackupRecordsDesc(a: ClaudeBackupRecord, b: ClaudeBackupRecord): number {
  if (a.order !== null && b.order !== null && a.order !== b.order) {
    return b.order - a.order
  }
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
    return b.createdAt > a.createdAt ? 1 : -1
  }
  if (a.order !== null && b.order === null) return -1
  if (a.order === null && b.order !== null) return 1
  return b.dirName > a.dirName ? 1 : b.dirName < a.dirName ? -1 : 0
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Scans ALL backup manifests under `<stateRoot>/Backups` (with no arbitrary count
 * cap) and walks the Claude Code (`/.claude/settings.json`) transaction stack
 * from newest to oldest to determine whether Relay still manages it:
 *   - Non-terminal / rolled-back phases (`rolledBack`, `prepared`, `recoveryNeeded`,
 *     `restoring`) never revoke an earlier `committed` backup and are skipped.
 *   - A `committed` backup (without a restore/uninstall marker) proves active
 *     management -> returns `true`.
 *   - A `restored` backup (or legacy `restored.txt` / `.automatic-uninstall.json`
 *     marker) unwinds its own frame: if it restored back to an earlier Relay
 *     backup's `installedDigest`, continue walking older frames; otherwise it
 *     restored to a pre-Relay or absent state -> returns `false`.
 */
export async function hasCommittedClaudeCodeBackup(stateRoot: string): Promise<boolean> {
  const backupsDir = join(stateRoot, 'Backups')
  let dirEntries
  try {
    dirEntries = await readdir(backupsDir, { withFileTypes: true })
  } catch {
    return false
  }
  const matching: ClaudeBackupRecord[] = []
  for (const entry of dirEntries) {
    if (!entry.isDirectory()) continue
    try {
      const dirPath = join(backupsDir, entry.name)
      const raw = JSON.parse(await readFile(join(dirPath, 'manifest.json'), 'utf8')) as {
        phase?: unknown
        order?: unknown
        createdAt?: unknown
        entries?: {
          path?: unknown
          originalExists?: unknown
          originalDigest?: unknown
          installedDigest?: unknown
        }[]
      }
      if (!Array.isArray(raw?.entries)) continue
      const claudeEntry = raw.entries.find(
        (item) => typeof item?.path === 'string' && item.path.endsWith('/.claude/settings.json')
      )
      if (!claudeEntry) continue
      const hasRestoredMarker =
        (await fileExists(join(dirPath, 'restored.txt'))) ||
        (await fileExists(join(dirPath, '.automatic-uninstall.json')))
      matching.push({
        dirName: entry.name,
        order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : null,
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
        phase: typeof raw.phase === 'string' ? raw.phase : '',
        originalExists:
          typeof claudeEntry.originalExists === 'boolean' ? claudeEntry.originalExists : null,
        originalDigest:
          typeof claudeEntry.originalDigest === 'string' && claudeEntry.originalDigest.length > 0
            ? claudeEntry.originalDigest
            : null,
        installedDigest:
          typeof claudeEntry.installedDigest === 'string' && claudeEntry.installedDigest.length > 0
            ? claudeEntry.installedDigest
            : null,
        hasRestoredMarker
      })
    } catch {
      // Ignore malformed or unrelated backup directory entries.
    }
  }
  if (matching.length === 0) return false
  matching.sort(compareBackupRecordsDesc)

  for (let i = 0; i < matching.length; i++) {
    const rec = matching[i]
    if (
      rec.phase === 'rolledBack' ||
      rec.phase === 'prepared' ||
      rec.phase === 'recoveryNeeded' ||
      rec.phase === 'restoring'
    ) {
      continue
    }
    if (rec.phase === 'restored' || rec.hasRestoredMarker) {
      // If restoring this frame reverted to an earlier Relay-installed digest,
      // keep unwinding the stack to check whether an older frame is still active.
      if (
        rec.originalExists === true &&
        rec.originalDigest !== null &&
        matching
          .slice(i + 1)
          .some(
            (older) =>
              older.installedDigest !== null && older.installedDigest === rec.originalDigest
          )
      ) {
        continue
      }
      return false
    }
    if (rec.phase === 'committed') {
      return true
    }
  }
  return false
}

export interface LiveDedicatedTarget {
  httpPort: number
  socksPort?: number
  route?: string
}

export interface PlannedDedicatedTarget {
  httpPort?: number
  socksPort?: number
}

export { isClaudeProtectionAlert }

export function redactProxyForDisplay(raw: string | null | undefined): string {
  if (!raw) return '未设置'
  const trimmed = raw.trim()
  if (!trimmed) return '未设置'
  try {
    const url = new URL(trimmed)
    const hadCreds = !!(url.username || url.password)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    const origin = url.port
      ? `${url.protocol}//${url.hostname}:${url.port}`
      : `${url.protocol}//${url.hostname}`
    return hadCreds ? `${origin}（已隐藏凭据）` : origin
  } catch {
    if (trimmed.includes('@')) {
      const stripped = trimmed.replace(/(^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/, '$1***@')
      return stripped !== trimmed ? stripped : '[已隐藏含认证信息的代理地址]'
    }
    return trimmed
  }
}

export function evaluateClaudeProtectionAlert(
  status: ClaudeDesktopProtectionStatus,
  live: LiveDedicatedTarget | undefined,
  checkedAt: string,
  options?: { expectedClaudeCodeConfig?: boolean }
): ClaudeProtectionAlertState {
  const socket = status.socketAudit
  const base = {
    runningProxyServer: status.runningProxyServer,
    expectedProxyServer: status.expectedProxyServer,
    directExternalTcp:
      socket.inspected || socket.directExternalTcp > 0 ? socket.directExternalTcp : 0,
    directExternalUdp:
      socket.inspected || socket.directExternalUdp > 0 ? socket.directExternalUdp : 0,
    directExternalIpv6:
      socket.inspected || socket.directExternalIpv6 > 0 ? socket.directExternalIpv6 : 0,
    checkedAt
  }

  if (
    hasDirectExternalSocket(socket) ||
    socket.directExternalTcp > 0 ||
    socket.directExternalUdp > 0 ||
    socket.directExternalIpv6 > 0
  ) {
    const parts: string[] = []
    if (socket.directExternalTcp > 0) parts.push(`TCP ${socket.directExternalTcp} 条`)
    if (socket.directExternalUdp > 0) parts.push(`UDP ${socket.directExternalUdp} 条`)
    if (socket.directExternalIpv6 > 0) parts.push(`其中 IPv6 ${socket.directExternalIpv6} 条`)
    return {
      ...base,
      status: 'socketLeak',
      summary: '检测到 Claude 进程树存在外网直连',
      detail: `实时连接审计发现外网直连（${parts.join('，')}）。${
        live && status.installed
          ? '请立即点击「安全重启 Claude」重建受保护会话。'
          : '请先退出 Claude 并检查代理配置。'
      }`,
      canRelaunch: !!live && status.installed
    }
  }

  if (status.desktopState === 'unprotected' || status.desktopState === 'unconfirmed') {
    const isUnprotected = status.desktopState === 'unprotected'
    return {
      ...base,
      status: status.desktopState,
      summary: isUnprotected ? 'Claude 未经 Relay 保护启动' : 'Claude 代理锁定参数未能确认',
      detail: `${
        isUnprotected
          ? '检测到 Claude 可能从 Dock / Finder 或自动更新后自行启动，未锁定专用代理，代理断网时可能直连公网。'
          : '未能确认当前 Claude 进程的代理锁定参数，无法保证断网防直连生效。'
      }${
        live && status.installed
          ? '可点击「安全重启 Claude」一键切换为受保护模式。'
          : '请先退出 Claude，并确认 Relay AI 专用监听已运行。'
      }`,
      canRelaunch: !!live && status.installed
    }
  }

  if (
    status.desktopState === 'protected' &&
    status.expectedProxyServer &&
    !status.matchesExpectedProxy
  ) {
    return {
      ...base,
      status: 'portMismatch',
      summary: 'Claude 锁定端口与当前专用监听不一致',
      detail: `当前 Claude 锁定为 ${redactProxyForDisplay(status.runningProxyServer)}，而 Relay 当前预期为 ${redactProxyForDisplay(status.expectedProxyServer)}。${
        live && status.installed
          ? '请点击「安全重启 Claude」切换到当前专用监听。'
          : '请退出 Claude 并重新安全启动。'
      }`,
      canRelaunch: !!live && status.installed
    }
  }

  if (status.desktopState === 'protected' && (!socket.inspected || socket.processCount <= 0)) {
    return {
      ...base,
      status: 'unconfirmed',
      summary: 'Claude 进程树连接审计未完成',
      detail:
        socket.processCount <= 0
          ? `虽检测到代理启动参数（${redactProxyForDisplay(status.runningProxyServer)}），但连接审计未发现任何 Claude 进程，当前无法确认零外网直连。`
          : `虽检测到代理启动参数（${redactProxyForDisplay(status.runningProxyServer)}），但未能完成全进程树连接审计，当前无法确认零外网直连。`,
      canRelaunch: !!live && status.installed
    }
  }

  if (status.desktopState === 'protected' && !live) {
    return {
      ...base,
      status: 'proxyDown',
      summary: 'AI 专用监听未运行（Claude 已保持断网防直连）',
      detail:
        'Claude 桌面端已锁定专用代理，不会回退到本地直连；但 Relay 固定节点专用监听当前未运行，请启动本地代理或 TUN 核心以恢复连通。',
      canRelaunch: false
    }
  }

  if (!status.claudeCode.exists && options?.expectedClaudeCodeConfig && live) {
    return {
      ...base,
      status: 'configTampered',
      summary: 'Claude Code 代理配置文件已被删除',
      detail:
        '检测到 ~/.claude/settings.json 已丢失或被外部删除，Claude Code CLI 将不再锁定专用代理；请前往「Claude 与 Codex」重新应用配置。',
      canRelaunch: false
    }
  }

  if (
    status.claudeCode.exists &&
    live &&
    (!status.claudeCode.pinnedToDedicated ||
      !status.claudeCode.noProxySafe ||
      !status.claudeCode.allProxySafe)
  ) {
    const reasons: string[] = []
    if (!status.claudeCode.noProxySafe)
      reasons.push('NO_PROXY 包含放行 Claude / Anthropic 域名的规则')
    if (!status.claudeCode.allProxySafe) reasons.push('ALL_PROXY 指向非专用端口')
    if (!status.claudeCode.pinnedToDedicated) {
      reasons.push(
        `HTTP(S)_PROXY 当前为 ${redactProxyForDisplay(status.claudeCode.configuredProxy)}（预期 http://127.0.0.1:${live.httpPort}）`
      )
    }
    return {
      ...base,
      status: 'configTampered',
      summary: 'Claude Code 代理配置偏离专用监听',
      detail: `检测到 ~/.claude/settings.json 可能被外部修改：${reasons.join('；')}。请前往「Claude 与 Codex」核验并重新应用专用代理。`,
      canRelaunch: false
    }
  }

  if (status.desktopState === 'protected') {
    return {
      ...base,
      status: 'ok',
      summary: 'Claude 防直连保护正常',
      detail: `已锁定 ${redactProxyForDisplay(status.runningProxyServer)}，进程树 ${socket.processCount} 个进程、0 条外网直连。`,
      canRelaunch: false
    }
  }

  return {
    ...base,
    status: 'inactive',
    summary: 'Claude 未运行',
    detail: '',
    canRelaunch: false
  }
}

function alertSignature(
  state: ClaudeProtectionAlertState,
  status?: ClaudeDesktopProtectionStatus
): string {
  return [
    state.status,
    state.summary,
    state.runningProxyServer ?? '',
    state.expectedProxyServer ?? '',
    state.directExternalTcp > 0 ? '1' : '0',
    state.directExternalUdp > 0 ? '1' : '0',
    state.directExternalIpv6 > 0 ? '1' : '0',
    redactProxyForDisplay(status?.claudeCode.configuredProxy),
    status?.claudeCode.noProxySafe ? '1' : '0',
    status?.claudeCode.allProxySafe ? '1' : '0'
  ].join('|')
}

function stateChanged(
  previous: ClaudeProtectionAlertState | undefined,
  next: ClaudeProtectionAlertState
): boolean {
  if (!previous) return true
  return (
    previous.status !== next.status ||
    previous.summary !== next.summary ||
    previous.detail !== next.detail ||
    previous.runningProxyServer !== next.runningProxyServer ||
    previous.expectedProxyServer !== next.expectedProxyServer ||
    previous.directExternalTcp !== next.directExternalTcp ||
    previous.directExternalUdp !== next.directExternalUdp ||
    previous.directExternalIpv6 !== next.directExternalIpv6 ||
    previous.canRelaunch !== next.canRelaunch
  )
}

export interface ClaudeAutoRecoverRelaunchResult {
  proxyServer: string
  status: string
  observedDirectLeak?: string
  observedDirectLeakCounts?: DirectLeakCounts
}

export interface ClaudeAutoRecoverAdapters {
  initialEnabled?: boolean
  loadEnabled?(): Promise<boolean>
  saveEnabled?(enabled: boolean): Promise<void>
  isBlocked?(): boolean
  relaunch(): Promise<ClaudeAutoRecoverRelaunchResult>
  confirmTicks?: number
  cooldownMs?: number
  maxConsecutiveFailures?: number
  publishState?(state: ClaudeAutoRecoverState): void
  notifyRecovered?(info: {
    proxyServer: string
    recoveredAt: string
    priorDirectLeak?: string
  }): void
}

interface DirectLeakCounts {
  tcp: number
  udp: number
  ipv6: number
}

function mergeDirectLeakCounts(
  a?: DirectLeakCounts,
  b?: DirectLeakCounts | null
): DirectLeakCounts | undefined {
  if (!b) return a
  return {
    tcp: Math.max(a?.tcp ?? 0, b.tcp),
    udp: Math.max(a?.udp ?? 0, b.udp),
    ipv6: Math.max(a?.ipv6 ?? 0, b.ipv6)
  }
}

function directLeakCountsFromAudit(socket?: ClaudeSocketAudit | null): DirectLeakCounts | null {
  if (!socket) return null
  if (
    !hasDirectExternalSocket(socket) &&
    socket.directExternalTcp <= 0 &&
    socket.directExternalUdp <= 0 &&
    socket.directExternalIpv6 <= 0
  ) {
    return null
  }
  return {
    tcp: socket.directExternalTcp,
    udp: socket.directExternalUdp,
    ipv6: socket.directExternalIpv6
  }
}

function directLeakCounts(status: ClaudeDesktopProtectionStatus): DirectLeakCounts | null {
  return directLeakCountsFromAudit(status.socketAudit)
}

type AutoRecoverFailureKind = 'directLeak' | 'auditIncomplete' | 'failure'

function classifyAutoRecoverFailure(
  reason: string,
  hasConfirmedLeakEvidence: boolean
): AutoRecoverFailureKind {
  if (hasConfirmedLeakEvidence) return 'directLeak'
  if (/(?:仍存在|存在|发现)外网直连|(?:仍存在|存在|发现)直连外网/.test(reason)) {
    return 'directLeak'
  }
  if (/未能完成.*连接审计|未确认零外网直连|无法确认零外网直连/.test(reason)) {
    return 'auditIncomplete'
  }
  return 'failure'
}

function formatDirectLeakSummary(counts: DirectLeakCounts): string {
  const parts: string[] = []
  if (counts.tcp > 0) parts.push(`TCP ${counts.tcp} 条`)
  if (counts.udp > 0) parts.push(`UDP ${counts.udp} 条`)
  if (counts.ipv6 > 0) parts.push(`其中 IPv6 ${counts.ipv6} 条`)
  return parts.join('，')
}

function sanitizeAutoRecoverError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .replace(/(^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/|\s[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/g, '$1***@')
    .trim()
  if (!cleaned) return '自动安全重启 Claude 失败，请手动点击「安全重启 Claude」。'
  return cleaned.length > 200 ? `${cleaned.slice(0, 197)}…` : cleaned
}

export interface ClaudeLaunchCoordinatorAdapters {
  isQuitting(): boolean
  isLoginActive(): boolean
  isEnabled?(): boolean
  liveDedicated(): Promise<LiveDedicatedTarget | undefined>
  inspectClaude(live: LiveDedicatedTarget): Promise<ClaudeDesktopProtectionStatus>
  launchNative(
    live: LiveDedicatedTarget & { replaceUnprotected?: boolean; onlyIfUnprotected?: boolean }
  ): Promise<ClaudeDesktopLaunchResult>
  onManualComplete?(): void
}

export function createClaudeLaunchCoordinator(adapters: ClaudeLaunchCoordinatorAdapters) {
  let inFlight: 'manual' | 'auto' | null = null

  const isAutoBlocked = (): boolean =>
    adapters.isQuitting() ||
    adapters.isLoginActive() ||
    (adapters.isEnabled ? !adapters.isEnabled() : false)

  const assertManualIdle = (): void => {
    if (inFlight) {
      throw new Error(
        inFlight === 'auto'
          ? 'Relay 正在自动安全重启 Claude，请稍候完成。'
          : 'Claude 正在启动或重启中，请勿重复操作。'
      )
    }
  }

  return {
    isBusy(): boolean {
      return inFlight !== null
    },
    isAutoRecoverBlocked(): boolean {
      return inFlight !== null || isAutoBlocked()
    },
    async manualLaunch(): Promise<ClaudeDesktopLaunchResult> {
      if (adapters.isQuitting()) throw new Error('Relay 正在退出，未启动 Claude。')
      assertManualIdle()
      inFlight = 'manual'
      try {
        const live = await adapters.liveDedicated()
        if (adapters.isQuitting()) throw new Error('Relay 正在退出，未启动 Claude。')
        if (!live) {
          throw new Error(
            'Relay 固定节点专用监听未运行；请先在“本地代理”开启 AI 专用监听并启动核心（普通或 TUN 模式均可），再安全启动 Claude（断网不直连）。'
          )
        }
        const result = await adapters.launchNative(live)
        adapters.onManualComplete?.()
        return result
      } finally {
        inFlight = null
      }
    },
    async manualRelaunch(): Promise<ClaudeDesktopLaunchResult> {
      if (adapters.isQuitting()) throw new Error('Relay 正在退出，未重启 Claude。')
      assertManualIdle()
      inFlight = 'manual'
      try {
        const live = await adapters.liveDedicated()
        if (adapters.isQuitting()) throw new Error('Relay 正在退出，未重启 Claude。')
        if (!live) {
          throw new Error(
            'Relay 固定节点专用监听未运行；请先在“本地代理”开启 AI 专用监听并启动核心，再安全重启 Claude。'
          )
        }
        const result = await adapters.launchNative({
          ...live,
          replaceUnprotected: true
        })
        adapters.onManualComplete?.()
        return result
      } finally {
        inFlight = null
      }
    },
    async autoRecoverRelaunch(): Promise<ClaudeAutoRecoverRelaunchResult> {
      if (inFlight || isAutoBlocked()) {
        return { proxyServer: '', status: 'skipped' }
      }
      inFlight = 'auto'
      try {
        const live = await adapters.liveDedicated()
        if (!live || isAutoBlocked()) {
          return { proxyServer: '', status: 'skipped' }
        }
        const fresh = await adapters.inspectClaude(live)
        const lateLeak = directLeakCounts(fresh)
        const observedDirectLeak = lateLeak ? formatDirectLeakSummary(lateLeak) : undefined
        if (isAutoBlocked() || !fresh.installed || fresh.desktopState !== 'unprotected') {
          return {
            proxyServer: '',
            status: 'skipped',
            ...(observedDirectLeak ? { observedDirectLeak } : {}),
            ...(lateLeak ? { observedDirectLeakCounts: lateLeak } : {})
          }
        }
        try {
          const launched = await adapters.launchNative({
            ...live,
            replaceUnprotected: true,
            onlyIfUnprotected: true
          })
          const nativePreLaunchLeak = directLeakCountsFromAudit(launched.preLaunchSocketAudit)
          const mergedLeakCounts = mergeDirectLeakCounts(lateLeak ?? undefined, nativePreLaunchLeak)
          const mergedLeakSummary = mergedLeakCounts
            ? formatDirectLeakSummary(mergedLeakCounts)
            : undefined
          return {
            ...launched,
            ...(mergedLeakSummary ? { observedDirectLeak: mergedLeakSummary } : {}),
            ...(mergedLeakCounts ? { observedDirectLeakCounts: mergedLeakCounts } : {})
          }
        } catch (err) {
          if (observedDirectLeak) {
            const message = err instanceof Error ? err.message : String(err)
            if (classifyAutoRecoverFailure(message, false) !== 'directLeak') {
              throw new Error(`${message}（重启前复核曾发现外网直连：${observedDirectLeak}）`)
            }
          }
          throw err
        }
      } finally {
        inFlight = null
      }
    }
  }
}

export function createClaudeProtectionMonitor(adapters: {
  intervalMs?: number
  isPaused(): boolean
  liveDedicated(): Promise<LiveDedicatedTarget | undefined>
  plannedDedicated(): Promise<PlannedDedicatedTarget | undefined>
  inspectClaude(ports: PlannedDedicatedTarget): Promise<ClaudeDesktopProtectionStatus>
  hasManagedClaudeCodeConfig?(): Promise<boolean>
  publish(state: ClaudeProtectionAlertState): void
  notify(state: ClaudeProtectionAlertState): void
  autoRecover?: ClaudeAutoRecoverAdapters
  now?: () => Date
}) {
  const intervalMs = adapters.intervalMs ?? 8000
  const now = adapters.now ?? (() => new Date())
  const autoRecover = adapters.autoRecover
  const confirmTicks = Math.max(1, autoRecover?.confirmTicks ?? 2)
  const cooldownMs = Math.max(0, autoRecover?.cooldownMs ?? 60_000)
  const maxConsecutiveFailures = Math.max(1, autoRecover?.maxConsecutiveFailures ?? 2)

  let timer: ReturnType<typeof setInterval> | undefined
  let disposed = false
  let suspended = false
  let inFlightPromise: Promise<ClaudeProtectionAlertState | undefined> | undefined
  let sawClaudeCodeConfig = false
  let latest: ClaudeProtectionAlertState | undefined
  let lastNotifiedSignature: string | undefined

  let autoRecoverEnabled = autoRecover?.initialEnabled === true
  let autoRecoverDisablePending = false
  let autoRecoverLoaded = !autoRecover?.loadEnabled
  let autoRecoverLoadPromise: Promise<void> | undefined
  let autoRecoverInProgress = false
  let unprotectedStreak = 0
  let streakDirectLeak: DirectLeakCounts | undefined
  let consecutiveFailures = 0
  let pausedByFailures = false
  let attemptCount = 0
  let lastAttemptMs: number | undefined
  let lastRecoveredAt: string | undefined
  let lastRecoveredProxy: string | undefined
  let lastRecoveredLeakSummary: string | undefined
  let lastFailureAt: string | undefined
  let lastFailureReason: string | undefined

  const ensureAutoRecoverLoaded = async (): Promise<void> => {
    if (autoRecoverLoaded || !autoRecover?.loadEnabled) {
      autoRecoverLoaded = true
      return
    }
    if (!autoRecoverLoadPromise) {
      autoRecoverLoadPromise = autoRecover
        .loadEnabled()
        .then((loaded) => {
          if (!autoRecoverLoaded) {
            autoRecoverEnabled = loaded === true
            autoRecoverLoaded = true
          }
        })
        .catch(() => {
          autoRecoverLoaded = true
        })
        .finally(() => {
          autoRecoverLoadPromise = undefined
        })
    }
    await autoRecoverLoadPromise
  }

  const snapshotAutoRecoverState = (): ClaudeAutoRecoverState => ({
    enabled: autoRecoverEnabled,
    inProgress: autoRecoverInProgress,
    pausedByFailures,
    consecutiveFailures,
    attemptCount,
    ...(lastRecoveredAt ? { lastRecoveredAt } : {}),
    ...(lastRecoveredProxy ? { lastRecoveredProxy } : {}),
    ...(lastRecoveredLeakSummary ? { lastRecoveredLeakSummary } : {}),
    ...(lastFailureAt ? { lastFailureAt } : {}),
    ...(lastFailureReason ? { lastFailureReason } : {})
  })

  const publishAutoRecoverState = (): void => {
    if (disposed) return
    autoRecover?.publishState?.(snapshotAutoRecoverState())
  }

  const commit = (
    next: ClaudeProtectionAlertState,
    status?: ClaudeDesktopProtectionStatus,
    options?: { suppressNotify?: boolean }
  ): ClaudeProtectionAlertState => {
    const changed = stateChanged(latest, next)
    latest = next
    if (changed) adapters.publish(next)
    if (isClaudeProtectionAlert(next)) {
      if (!options?.suppressNotify) {
        const signature = alertSignature(next, status)
        if (signature !== lastNotifiedSignature) {
          lastNotifiedSignature = signature
          adapters.notify(next)
        }
      }
    } else {
      lastNotifiedSignature = undefined
    }
    return latest
  }

  const inspectAndEvaluate = async (): Promise<{
    live: LiveDedicatedTarget | undefined
    status: ClaudeDesktopProtectionStatus
    next: ClaudeProtectionAlertState
  }> => {
    const live = await adapters.liveDedicated().catch(() => undefined)
    const target = live ?? (await adapters.plannedDedicated().catch(() => undefined))
    const status = await adapters.inspectClaude({
      ...(target?.httpPort ? { httpPort: target.httpPort } : {}),
      ...(target?.socksPort ? { socksPort: target.socksPort } : {})
    })
    if (status.claudeCode.exists) {
      sawClaudeCodeConfig = true
    }
    const expectedClaudeCodeConfig =
      sawClaudeCodeConfig ||
      (!status.claudeCode.exists &&
        ((await adapters.hasManagedClaudeCodeConfig?.().catch(() => false)) ?? false))
    const next = evaluateClaudeProtectionAlert(status, live, now().toISOString(), {
      expectedClaudeCodeConfig
    })
    return { live, status, next }
  }

  const runOnce = (options?: {
    allowAutoRecover?: boolean
  }): Promise<ClaudeProtectionAlertState | undefined> => {
    const allowAutoRecover = options?.allowAutoRecover === true
    if (inFlightPromise) return inFlightPromise
    if (disposed || suspended || adapters.isPaused()) return Promise.resolve(undefined)
    const run = (async (): Promise<ClaudeProtectionAlertState | undefined> => {
      try {
        await ensureAutoRecoverLoaded()
        if (disposed) return undefined
        const { live, status, next } = await inspectAndEvaluate()
        if (disposed) return undefined

        // Reset failure pause whenever Claude returns to healthy/closed state,
        // while preserving lastFailureAt / lastFailureReason as historical evidence
        // until a newer recovery succeeds or the user explicitly resets/relaunches.
        if (next.status === 'ok' || next.status === 'inactive') {
          unprotectedStreak = 0
          streakDirectLeak = undefined
          if (consecutiveFailures > 0 || pausedByFailures) {
            consecutiveFailures = 0
            pausedByFailures = false
            publishAutoRecoverState()
          }
          return commit(next, status)
        }

        if (status.desktopState !== 'unprotected') {
          unprotectedStreak = 0
          streakDirectLeak = undefined
          return commit(next, status)
        }

        const currentLeak = directLeakCounts(status)

        // Read-only checks (status queries, OS upgrade recheck, unlock check,
        // manual launch refresh, toggle save) must NEVER advance streaks or
        // execute side-effect auto-recovery relaunches.
        if (!allowAutoRecover) {
          return commit(next, status)
        }

        // Auto-recovery ONLY targets unprotected bare/update launches
        // (status.desktopState === 'unprotected'), NEVER protected processes
        // whose child processes triggered a socketLeak or portMismatch.
        const eligibleForAutoRecover =
          !!autoRecover &&
          autoRecoverEnabled &&
          !pausedByFailures &&
          !autoRecoverInProgress &&
          status.installed &&
          !!live &&
          !(autoRecover.isBlocked?.() ?? false)

        if (!eligibleForAutoRecover) {
          unprotectedStreak = 0
          streakDirectLeak = undefined
          return commit(next, status)
        }

        if (currentLeak) {
          streakDirectLeak = mergeDirectLeakCounts(streakDirectLeak, currentLeak)
        }

        unprotectedStreak += 1
        const nowMs = now().getTime()
        const cooldownReady = lastAttemptMs === undefined || nowMs - lastAttemptMs >= cooldownMs

        // Wait for consecutive background ticks (stabilization after Squirrel update / brief open).
        // Never suppress OS notifications if direct external sockets have already been observed.
        if (unprotectedStreak < confirmTicks || !cooldownReady) {
          return commit(next, status, {
            suppressNotify: unprotectedStreak < confirmTicks && !currentLeak
          })
        }

        // Trigger guarded graceful auto-relaunch.
        const previousLastAttemptMs = lastAttemptMs
        autoRecoverInProgress = true
        attemptCount += 1
        lastAttemptMs = nowMs
        publishAutoRecoverState()
        commit({ ...next, canRelaunch: false }, status, { suppressNotify: !currentLeak })

        try {
          const relaunched = await autoRecover.relaunch()
          if (disposed) return undefined
          const combinedLeakCounts = mergeDirectLeakCounts(
            streakDirectLeak,
            relaunched.observedDirectLeakCounts
          )
          const observedLeakSummary = combinedLeakCounts
            ? formatDirectLeakSummary(combinedLeakCounts)
            : relaunched.observedDirectLeak

          if (relaunched.status === 'skipped') {
            unprotectedStreak = 0
            streakDirectLeak = undefined
            autoRecoverInProgress = false
            attemptCount = Math.max(0, attemptCount - 1)
            lastAttemptMs = previousLastAttemptMs
            publishAutoRecoverState()
            const afterSkip = await inspectAndEvaluate()
            if (disposed) return undefined
            if (
              observedLeakSummary &&
              (afterSkip.next.status === 'ok' || afterSkip.next.status === 'inactive')
            ) {
              adapters.notify({
                ...afterSkip.next,
                status: 'socketLeak',
                summary: '检测到 Claude 进程树曾存在短暂外网直连',
                detail: `复核期间发现外网直连（${observedLeakSummary}）；复查时连接已结束（当前状态：${afterSkip.next.summary}），建议核查近期会话。`,
                canRelaunch: false
              })
            }
            return commit(afterSkip.next, afterSkip.status)
          }

          const after = await inspectAndEvaluate()
          if (disposed) return undefined

          if (after.status.desktopState === 'protected' && after.next.status === 'ok') {
            const recoveredAt = now().toISOString()
            const proxyLabel = redactProxyForDisplay(
              after.status.runningProxyServer ?? relaunched.proxyServer
            )
            const priorDirectLeak = observedLeakSummary
            unprotectedStreak = 0
            streakDirectLeak = undefined
            consecutiveFailures = 0
            pausedByFailures = false
            lastFailureAt = undefined
            lastFailureReason = undefined
            lastRecoveredAt = recoveredAt
            lastRecoveredProxy = proxyLabel
            lastRecoveredLeakSummary = priorDirectLeak
            autoRecoverInProgress = false
            publishAutoRecoverState()
            const committed = commit(after.next, after.status)
            autoRecover.notifyRecovered?.({
              proxyServer: proxyLabel,
              recoveredAt,
              ...(priorDirectLeak ? { priorDirectLeak } : {})
            })
            return committed
          }

          // Relaunch returned without achieving clean ok state (e.g. still unprotected,
          // socketLeak, or Desktop recovered while Claude Code config is tampered).
          const desktopRecovered =
            after.status.desktopState === 'protected' &&
            after.status.matchesExpectedProxy &&
            !directLeakCounts(after.status)
          unprotectedStreak = 0
          streakDirectLeak = undefined
          if (desktopRecovered) {
            const recoveredAt = now().toISOString()
            const proxyLabel = redactProxyForDisplay(
              after.status.runningProxyServer ?? relaunched.proxyServer
            )
            consecutiveFailures = 0
            pausedByFailures = false
            lastFailureAt = undefined
            lastFailureReason = undefined
            lastRecoveredAt = recoveredAt
            lastRecoveredProxy = proxyLabel
            lastRecoveredLeakSummary = observedLeakSummary
          } else if (after.status.desktopState === 'unprotected') {
            consecutiveFailures += 1
            lastFailureAt = now().toISOString()
            lastFailureReason =
              '自动安全重启后仍未确认 Claude 锁定专用代理，请手动点击「安全重启 Claude」。'
            pausedByFailures = consecutiveFailures >= maxConsecutiveFailures
          }
          autoRecoverInProgress = false
          publishAutoRecoverState()

          if (observedLeakSummary && after.next.status !== 'socketLeak') {
            if (desktopRecovered) {
              const recoveredAt = lastRecoveredAt ?? now().toISOString()
              const proxyLabel =
                lastRecoveredProxy ??
                redactProxyForDisplay(after.status.runningProxyServer ?? relaunched.proxyServer)
              autoRecover.notifyRecovered?.({
                proxyServer: proxyLabel,
                recoveredAt,
                priorDirectLeak: observedLeakSummary
              })
            } else {
              adapters.notify({
                ...after.next,
                status: 'socketLeak',
                summary: '重启前曾发现 Claude 进程树存在外网直连',
                detail: `自动安全重启前曾发现外网直连（${observedLeakSummary}）；当前状态：${after.next.summary}。`,
                canRelaunch: after.next.canRelaunch
              })
            }
          }
          return commit(after.next, after.status)
        } catch (err) {
          if (disposed) return undefined
          const failureReason = sanitizeAutoRecoverError(err)
          const priorStreakLeak = streakDirectLeak
            ? formatDirectLeakSummary(streakDirectLeak)
            : undefined
          unprotectedStreak = 0
          streakDirectLeak = undefined
          consecutiveFailures += 1
          lastFailureAt = now().toISOString()
          lastFailureReason = failureReason
          pausedByFailures = consecutiveFailures >= maxConsecutiveFailures
          autoRecoverInProgress = false
          publishAutoRecoverState()

          let latestCheck:
            | {
                live: LiveDedicatedTarget | undefined
                status: ClaudeDesktopProtectionStatus
                next: ClaudeProtectionAlertState
              }
            | undefined
          try {
            latestCheck = await inspectAndEvaluate()
          } catch {
            latestCheck = undefined
          }
          if (disposed) return undefined

          const baseAlert = latestCheck?.next ?? next
          const baseStatus = latestCheck?.status ?? status
          if (baseAlert.status === 'ok' || baseAlert.status === 'inactive') {
            const failureKind = classifyAutoRecoverFailure(failureReason, !!priorStreakLeak)
            const leakNote = priorStreakLeak ? `（重启前亦发现外网直连：${priorStreakLeak}）` : ''
            const summary =
              failureKind === 'directLeak'
                ? 'Claude 自动安全重启期间发现外网直连'
                : failureKind === 'auditIncomplete'
                  ? 'Claude 自动安全重启后连接审计未完成'
                  : 'Claude 自动安全重启失败'
            adapters.notify({
              ...baseAlert,
              status: failureKind === 'directLeak' ? 'socketLeak' : 'unconfirmed',
              summary,
              detail: `${failureReason}${leakNote} 复查时当前状态为「${baseAlert.summary}」，已保留本次异常记录，建议核查近期连接与子进程代理配置。`,
              canRelaunch: false
            })
            return commit(baseAlert, baseStatus)
          }
          const failureSuffix = pausedByFailures
            ? `自动恢复已暂停：${failureReason}`
            : `本次自动安全重启失败：${failureReason}`
          const alerted: ClaudeProtectionAlertState = {
            ...baseAlert,
            detail: baseAlert.detail ? `${baseAlert.detail} ${failureSuffix}` : failureSuffix
          }
          lastNotifiedSignature = undefined
          return commit(alerted, baseStatus)
        }
      } catch {
        if (disposed) return undefined
        unprotectedStreak = 0
        streakDirectLeak = undefined
        // Fail closed: never retain a stale "ok / 0 direct" status when audit throws.
        const failed: ClaudeProtectionAlertState = {
          status: 'unconfirmed',
          summary: 'Claude 保护状态审计失败',
          detail:
            '未能读取或核验当前 Claude 进程与连接审计状态；已清除上次正常结论，请检查权限或刷新核查。',
          runningProxyServer: null,
          expectedProxyServer: null,
          directExternalTcp: 0,
          directExternalUdp: 0,
          directExternalIpv6: 0,
          canRelaunch: false,
          checkedAt: now().toISOString()
        }
        return commit(failed)
      } finally {
        inFlightPromise = undefined
      }
    })()
    inFlightPromise = run
    return run
  }

  return {
    start(): void {
      if (disposed || timer) return
      timer = setInterval(() => {
        void runOnce({ allowAutoRecover: true })
      }, intervalMs)
      timer.unref?.()
    },
    stop(): void {
      if (!timer) return
      clearInterval(timer)
      timer = undefined
    },
    suspend(): void {
      suspended = true
      unprotectedStreak = 0
      streakDirectLeak = undefined
    },
    resume(): void {
      suspended = false
      unprotectedStreak = 0
      streakDirectLeak = undefined
      if (!disposed) void runOnce({ allowAutoRecover: false })
    },
    checkNow(options?: {
      allowAutoRecover?: boolean
    }): Promise<ClaudeProtectionAlertState | undefined> {
      return runOnce(options)
    },
    pollOnce(): Promise<ClaudeProtectionAlertState | undefined> {
      return runOnce({ allowAutoRecover: true })
    },
    state(): ClaudeProtectionAlertState | undefined {
      return latest
    },
    isAutoRecoverEnabled(): boolean {
      return autoRecoverEnabled && !autoRecoverDisablePending
    },
    isAutoRecoverInProgress(): boolean {
      return autoRecoverInProgress
    },
    async autoRecoverState(): Promise<ClaudeAutoRecoverState> {
      await ensureAutoRecoverLoaded()
      return snapshotAutoRecoverState()
    },
    async setAutoRecoverEnabled(enabled: boolean): Promise<ClaudeAutoRecoverState> {
      if (disposed) return snapshotAutoRecoverState()
      const nextEnabled = !!enabled
      if (!nextEnabled) autoRecoverDisablePending = true
      try {
        if (autoRecover?.saveEnabled) {
          await autoRecover.saveEnabled(nextEnabled)
        }
      } finally {
        if (!nextEnabled) autoRecoverDisablePending = false
      }
      if (disposed) return snapshotAutoRecoverState()
      autoRecoverLoaded = true
      autoRecoverEnabled = nextEnabled
      unprotectedStreak = 0
      streakDirectLeak = undefined
      consecutiveFailures = 0
      pausedByFailures = false
      if (nextEnabled) {
        lastFailureAt = undefined
        lastFailureReason = undefined
      }
      const state = snapshotAutoRecoverState()
      publishAutoRecoverState()
      if (nextEnabled && !suspended && !adapters.isPaused()) {
        void runOnce({ allowAutoRecover: false })
      }
      return state
    },
    resetAutoRecoverFailures(): void {
      unprotectedStreak = 0
      streakDirectLeak = undefined
      if (consecutiveFailures > 0 || pausedByFailures || lastFailureReason) {
        consecutiveFailures = 0
        pausedByFailures = false
        lastFailureAt = undefined
        lastFailureReason = undefined
        publishAutoRecoverState()
      }
    },
    dispose(): void {
      disposed = true
      if (timer) {
        clearInterval(timer)
        timer = undefined
      }
    }
  }
}
