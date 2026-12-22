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
import { access, readdir, readFile } from 'fs/promises'
import { join } from 'path'
import {
  hasDirectExternalSocket,
  isClaudeProtectionAlert,
  type ClaudeDesktopProtectionStatus,
  type ClaudeProtectionAlertState
} from '../../../shared/relay/ai-clients'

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

export function createClaudeProtectionMonitor(adapters: {
  intervalMs?: number
  isPaused(): boolean
  liveDedicated(): Promise<LiveDedicatedTarget | undefined>
  plannedDedicated(): Promise<PlannedDedicatedTarget | undefined>
  inspectClaude(ports: PlannedDedicatedTarget): Promise<ClaudeDesktopProtectionStatus>
  hasManagedClaudeCodeConfig?(): Promise<boolean>
  publish(state: ClaudeProtectionAlertState): void
  notify(state: ClaudeProtectionAlertState): void
  now?: () => Date
}) {
  const intervalMs = adapters.intervalMs ?? 8000
  const now = adapters.now ?? (() => new Date())
  let timer: ReturnType<typeof setInterval> | undefined
  let disposed = false
  let suspended = false
  let inFlightPromise: Promise<ClaudeProtectionAlertState | undefined> | undefined
  let sawClaudeCodeConfig = false
  let latest: ClaudeProtectionAlertState | undefined
  let lastNotifiedSignature: string | undefined

  const commit = (
    next: ClaudeProtectionAlertState,
    status?: ClaudeDesktopProtectionStatus
  ): ClaudeProtectionAlertState => {
    const changed = stateChanged(latest, next)
    latest = next
    if (changed) adapters.publish(next)
    if (isClaudeProtectionAlert(next)) {
      const signature = alertSignature(next, status)
      if (signature !== lastNotifiedSignature) {
        lastNotifiedSignature = signature
        adapters.notify(next)
      }
    } else {
      lastNotifiedSignature = undefined
    }
    return latest
  }

  const runOnce = (): Promise<ClaudeProtectionAlertState | undefined> => {
    if (inFlightPromise) return inFlightPromise
    if (disposed || suspended || adapters.isPaused()) return Promise.resolve(undefined)
    const run = (async (): Promise<ClaudeProtectionAlertState | undefined> => {
      try {
        const live = await adapters.liveDedicated().catch(() => undefined)
        const target = live ?? (await adapters.plannedDedicated().catch(() => undefined))
        const status = await adapters.inspectClaude({
          ...(target?.httpPort ? { httpPort: target.httpPort } : {}),
          ...(target?.socksPort ? { socksPort: target.socksPort } : {})
        })
        if (disposed) return undefined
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
        return commit(next, status)
      } catch {
        if (disposed) return undefined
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
        void runOnce()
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
    },
    resume(): void {
      suspended = false
      if (!disposed) void runOnce()
    },
    checkNow(): Promise<ClaudeProtectionAlertState | undefined> {
      return runOnce()
    },
    state(): ClaudeProtectionAlertState | undefined {
      return latest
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
