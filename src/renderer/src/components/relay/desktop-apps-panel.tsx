import { useCallback, useEffect, useRef, useState } from 'react'
import { IoRefreshOutline } from 'react-icons/io5'
import {
  hasDirectExternalSocket,
  RELAY_CLAUDE_AUTO_RECOVER_EVENT_CHANNEL,
  type ClaudeAutoRecoverState,
  type ClaudeDesktopLaunchResult,
  type ClaudeExitIpResult
} from '../../../../shared/relay/ai-clients'
import type { RelayDesktopAction, RelayDesktopState } from '../../../../shared/relay/desktop'
import type {
  AntigravityLaunchResult,
  RelayDesktopAppsStatus
} from '../../../../shared/relay/desktop-apps'

type AppId = 'claude' | 'antigravity'

function portOf(server: string | null): string | undefined {
  return server?.match(/:(\d{4,5})$/)?.[1]
}

function appPresentation(id: AppId, apps?: RelayDesktopAppsStatus) {
  const info = apps?.[id]
  if (!apps || !info)
    return { tone: 'idle', detail: '待检测', available: false, canRelaunch: false }
  const state = 'desktopState' in info ? info.desktopState : info.appState
  const live = id === 'claude' ? apps.claudeProxyLive : apps.antigravityProxyLive
  const expected = portOf(info.expectedProxyServer)
  const running = portOf(info.runningProxyServer)
  const socketAudit = 'socketAudit' in info ? info.socketAudit : undefined
  const socketLeak = id === 'claude' && hasDirectExternalSocket(socketAudit)
  if (!info.installed || state === 'notInstalled')
    return { tone: 'idle', detail: '未安装', available: false, canRelaunch: false }
  if (socketLeak) {
    return {
      tone: 'warn',
      detail: '检测到进程树存在外网直连，请立即安全重启',
      available: false,
      canRelaunch: live === true
    }
  }
  if (state === 'unprotected' || state === 'unconfirmed') {
    const reason = state === 'unprotected' ? '未绑定代理' : '代理参数未确认'
    return {
      tone: 'warn',
      detail:
        id === 'claude' && live === true
          ? `${reason}，可一键安全重启`
          : `${reason}，请先按 ⌘Q 退出应用`,
      available: false,
      canRelaunch: id === 'claude' && live === true
    }
  }
  if (live !== true || !expected)
    return {
      tone: 'idle',
      detail: id === 'claude' ? '请先开启 AI 专用监听' : '请先启动本地代理',
      available: false,
      canRelaunch: false
    }
  if (state === 'protected' && (!info.matchesExpectedProxy || !running)) {
    const reason =
      running && running !== expected ? `端口 ${running} 与 ${expected} 不符` : '代理不匹配'
    return {
      tone: 'warn',
      detail: id === 'claude' ? `${reason}，可一键安全重启` : `${reason}，请先按 ⌘Q 退出应用`,
      available: false,
      canRelaunch: id === 'claude'
    }
  }
  if (
    id === 'claude' &&
    state === 'protected' &&
    socketAudit &&
    (!socketAudit.inspected || socketAudit.processCount <= 0)
  ) {
    return {
      tone: 'warn',
      detail: '连接审计未完成，无法确认零直连',
      available: false,
      canRelaunch: true
    }
  }
  const proxy = id === 'claude' ? '专用代理' : 'HTTP 代理'
  const auditSuffix =
    id === 'claude' &&
    state === 'protected' &&
    socketAudit?.inspected &&
    socketAudit.processCount > 0
      ? ' · 0 外网直连'
      : ''
  return {
    tone: state === 'protected' ? 'ok' : 'idle',
    detail:
      state === 'protected' ? `代理运行中 · ${running}${auditSuffix}` : `${proxy} · ${expected}`,
    available: true,
    canRelaunch: false
  }
}

function loginPresentation(state?: RelayDesktopState):
  | {
      label: string
      detail: string
      tone: 'active' | 'warn'
      action: RelayDesktopAction
      disabled?: boolean
      canCancel?: boolean
    }
  | undefined {
  const phase = state?.snapshot?.phase
  const running = state?.host === 'running'
  const needsConsent = state?.snapshot?.requiresRecoveryConsent
  if (state?.pending || phase === 'starting' || phase === 'restoring') {
    return {
      label: '处理中…',
      detail: phase === 'restoring' ? '正在恢复默认浏览器…' : '正在处理专用登录…',
      tone: 'active',
      action: 'start',
      disabled: true,
      canCancel: !needsConsent && (running || state?.pending)
    }
  }
  if (phase === 'recoveryNeeded' || needsConsent || state?.uncertain)
    return { label: '确认恢复…', detail: '待恢复默认浏览器', tone: 'warn', action: 'restore' }
  if (running && phase === 'active')
    return {
      label: '完成并恢复',
      detail: 'Edge 登录中',
      tone: 'active',
      action: 'finish',
      canCancel: true
    }
  if (running)
    return {
      label: '确认恢复…',
      detail: '请核对登录会话',
      tone: 'warn',
      action: 'restore',
      canCancel: true
    }
  return undefined
}

function formatAutoRecoverTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export interface DesktopAppsPanelFetchResult {
  apps: RelayDesktopAppsStatus | undefined
  readFailed: boolean
  autoRecover: ClaudeAutoRecoverState | undefined
  autoRecoverReadFailed: boolean
}

export function createDesktopAppsRefreshTracker() {
  let appsSequence = 0
  let autoRecoverSequence = 0
  return {
    beginRefresh(): { appsToken: number; recoverToken: number } {
      return { appsToken: ++appsSequence, recoverToken: ++autoRecoverSequence }
    },
    invalidateAll(): void {
      ++appsSequence
      ++autoRecoverSequence
    },
    markAutoRecoverUpdated(): number {
      return ++autoRecoverSequence
    },
    isAppsCurrent(token: number): boolean {
      return token === appsSequence
    },
    isAutoRecoverCurrent(token: number): boolean {
      return token === autoRecoverSequence
    }
  }
}

export function isAutoRecoverFailureNewer(state?: ClaudeAutoRecoverState): boolean {
  if (!state?.lastFailureReason) return false
  if (!state.lastRecoveredAt) return true
  if (!state.lastFailureAt) return true
  const failMs = Date.parse(state.lastFailureAt)
  const recoverMs = Date.parse(state.lastRecoveredAt)
  if (Number.isNaN(failMs) || Number.isNaN(recoverMs)) {
    return state.lastFailureAt >= state.lastRecoveredAt
  }
  return failMs >= recoverMs
}

export async function fetchDesktopAppsPanelState(
  invoke: (channel: string) => Promise<unknown>
): Promise<DesktopAppsPanelFetchResult> {
  const [appsResult, recoverResult] = await Promise.allSettled([
    invoke('relayDesktopAppsStatus') as Promise<RelayDesktopAppsStatus>,
    invoke('relayClaudeAutoRecoverRead') as Promise<ClaudeAutoRecoverState>
  ])
  return {
    apps: appsResult.status === 'fulfilled' ? appsResult.value : undefined,
    readFailed: appsResult.status === 'rejected',
    autoRecover: recoverResult.status === 'fulfilled' ? recoverResult.value : undefined,
    autoRecoverReadFailed: recoverResult.status === 'rejected'
  }
}

export function RelayDesktopAppsPanel({
  active,
  ready,
  busy,
  desktopState,
  refreshKey,
  initialApps,
  initialAutoRecover,
  initialAutoRecoverReadFailed,
  onDesktopAction
}: {
  active: boolean
  ready: boolean
  busy: boolean
  desktopState?: RelayDesktopState
  refreshKey?: string
  initialApps?: RelayDesktopAppsStatus
  initialAutoRecover?: ClaudeAutoRecoverState
  initialAutoRecoverReadFailed?: boolean
  onDesktopAction(action: RelayDesktopAction): void
}): React.JSX.Element {
  const [apps, setApps] = useState(initialApps)
  const [autoRecover, setAutoRecover] = useState<ClaudeAutoRecoverState | undefined>(
    initialAutoRecover
  )
  const [autoRecoverReadFailed, setAutoRecoverReadFailed] = useState(
    initialAutoRecoverReadFailed === true
  )
  const [savingAutoRecover, setSavingAutoRecover] = useState(false)
  const [loading, setLoading] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const [launching, setLaunching] = useState<AppId | null>(null)
  const [checkingExitIp, setCheckingExitIp] = useState(false)
  const [exitIp, setExitIp] = useState<ClaudeExitIpResult>()
  const [notice, setNotice] = useState('')
  const refreshTracker = useRef(createDesktopAppsRefreshTracker())

  const refresh = useCallback(async (): Promise<void> => {
    if (!ready || !active) return
    const { appsToken, recoverToken } = refreshTracker.current.beginRefresh()
    setLoading(true)
    try {
      const fetched = await fetchDesktopAppsPanelState((channel) =>
        window.electron.ipcRenderer.invoke(channel)
      )
      if (!refreshTracker.current.isAppsCurrent(appsToken)) return
      setApps(fetched.apps)
      if (fetched.apps?.claudeProxyLive !== true) setExitIp(undefined)
      setReadFailed(fetched.readFailed)
      if (refreshTracker.current.isAutoRecoverCurrent(recoverToken)) {
        setAutoRecover(fetched.autoRecover)
        setAutoRecoverReadFailed(fetched.autoRecoverReadFailed)
      }
    } finally {
      if (refreshTracker.current.isAppsCurrent(appsToken)) setLoading(false)
    }
  }, [active, ready])

  useEffect(() => {
    if (!active || !ready) {
      refreshTracker.current.invalidateAll()
      return
    }
    void refresh()
    const onFocus = (): void => {
      setNotice('')
      void refresh()
    }
    const onAutoRecoverUpdated = (_event: unknown, next: unknown): void => {
      if (next && typeof next === 'object') {
        const state = next as ClaudeAutoRecoverState
        refreshTracker.current.markAutoRecoverUpdated()
        setAutoRecover(state)
        setAutoRecoverReadFailed(false)
        if (!state.inProgress) void refresh()
      }
    }
    window.addEventListener('focus', onFocus)
    const unsubscribe = window.electron?.ipcRenderer?.on?.(
      RELAY_CLAUDE_AUTO_RECOVER_EVENT_CHANNEL,
      onAutoRecoverUpdated
    )
    return () => {
      window.removeEventListener('focus', onFocus)
      if (typeof unsubscribe === 'function') {
        unsubscribe()
      } else {
        window.electron?.ipcRenderer?.removeListener?.(
          RELAY_CLAUDE_AUTO_RECOVER_EVENT_CHANNEL,
          onAutoRecoverUpdated
        )
      }
    }
  }, [active, ready, refreshKey, refresh])

  const autoRecoverBusy = autoRecover?.inProgress === true

  const toggleAutoRecover = async (enabled: boolean): Promise<void> => {
    if (savingAutoRecover || !ready || autoRecoverReadFailed || !autoRecover) return
    setSavingAutoRecover(true)
    setNotice('')
    const token = refreshTracker.current.markAutoRecoverUpdated()
    try {
      const next = (await window.electron.ipcRenderer.invoke('relayClaudeAutoRecoverSet', {
        enabled
      })) as ClaudeAutoRecoverState
      if (refreshTracker.current.isAutoRecoverCurrent(token)) {
        setAutoRecover(next)
        setAutoRecoverReadFailed(false)
      }
      setNotice(
        next.enabled
          ? '已开启：检测到 Claude 自动更新自重启或裸启且专用监听在线时，将自动优雅重启恢复防直连保护。'
          : '已关闭 Claude 未受保护时自动安全重启；后续仅告警提示并由你手动点击重启。'
      )
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message.replace(
              /^Error invoking remote method 'relayClaudeAutoRecoverSet': (?:Error: )?/,
              ''
            )
          : ''
      setNotice(detail || '保存 Claude 自动安全重启设置失败。')
    } finally {
      setSavingAutoRecover(false)
    }
  }

  const launch = async (id: AppId, relaunch = false): Promise<void> => {
    const presentation = appPresentation(id, apps)
    const allowed = relaunch ? id === 'claude' && presentation.canRelaunch : presentation.available
    if (launching || busy || loading || !ready || !allowed || (id === 'claude' && autoRecoverBusy))
      return
    setLaunching(id)
    setNotice('')
    try {
      const channel =
        id === 'claude'
          ? relaunch
            ? 'relayClaudeDesktopRelaunch'
            : 'relayClaudeDesktopLaunch'
          : 'relayAntigravityLaunch'
      const result = (await window.electron.ipcRenderer.invoke(channel)) as
        ClaudeDesktopLaunchResult | AntigravityLaunchResult
      const action =
        result.status === 'activated'
          ? '已切换到'
          : result.status === 'relaunched'
            ? '已安全重启'
            : result.status === 'skipped'
              ? '已跳过重启'
              : '已启动'
      setNotice(
        result.warnings.join(' ') || `${action} ${apps?.[id].appName}（${result.proxyServer}）。`
      )
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message.replace(
              /^Error invoking remote method 'relay(?:ClaudeDesktop(?:Launch|Relaunch)|AntigravityLaunch)': (?:Error: )?/,
              ''
            )
          : ''
      setNotice(detail || '未能确认启动结果，请刷新并核对应用状态。')
    } finally {
      await refresh()
      setLaunching(null)
    }
  }

  const checkExitIp = async (confirmBaseline?: { ip: string; route: string }): Promise<void> => {
    if (checkingExitIp || busy || !ready || apps?.claudeProxyLive !== true) return
    setCheckingExitIp(true)
    setExitIp(undefined)
    setNotice('')
    try {
      const result = (await window.electron.ipcRenderer.invoke(
        'relayClaudeExitIpCheck',
        confirmBaseline
          ? {
              acceptBaselineIp: confirmBaseline.ip,
              acceptBaselineRoute: confirmBaseline.route
            }
          : undefined
      )) as ClaudeExitIpResult
      setExitIp(result)
      if (confirmBaseline) {
        setNotice(`已更新固定节点「${result.nodeRoute}」出口 IP 基线。`)
      }
    } catch (error) {
      setExitIp(undefined)
      const detail =
        error instanceof Error
          ? error.message.replace(
              /^Error invoking remote method 'relayClaudeExitIpCheck': (?:Error: )?/,
              ''
            )
          : ''
      setNotice(detail || '核验专用节点出口 IP 失败，请确认固定节点已连通。')
    } finally {
      setCheckingExitIp(false)
    }
  }

  const login = loginPresentation(desktopState)
  const locked = !ready || busy || !!launching
  const autoRecoverHasNewerFailure =
    !!autoRecover && !autoRecover.inProgress && isAutoRecoverFailureNewer(autoRecover)
  const autoRecoverMeta = autoRecoverReadFailed
    ? '未能读取自动恢复开关状态，当前状态未知，请点击「刷新」重试。'
    : !autoRecover
      ? '自动恢复开关状态待读取…'
      : autoRecover.inProgress
        ? '正在自动安全重启 Claude…'
        : autoRecover.pausedByFailures
          ? `自动恢复已暂停：${autoRecover.lastFailureReason ?? '请手动点击安全重启'}`
          : autoRecoverHasNewerFailure
            ? `上次自动恢复失败：${autoRecover.lastFailureReason}${autoRecover.lastRecoveredAt ? `（更早恢复：${formatAutoRecoverTime(autoRecover.lastRecoveredAt)}）` : ''}`
            : autoRecover.lastRecoveredAt
              ? `最近自动恢复：${formatAutoRecoverTime(autoRecover.lastRecoveredAt)}${autoRecover.lastRecoveredProxy ? ` · ${autoRecover.lastRecoveredProxy}` : ''}${autoRecover.lastRecoveredLeakSummary ? `（恢复前曾发现外网直连：${autoRecover.lastRecoveredLeakSummary}）` : ''}`
              : autoRecover.lastFailureReason
                ? `上次自动恢复失败：${autoRecover.lastFailureReason}`
                : ''
  return (
    <section className="relay-panel relay-desktop-apps" aria-label="桌面应用快捷启动">
      <div className="relay-desktop-apps-header">
        <h2>应用启动</h2>
        <div className="relay-desktop-apps-toolbar">
          <button
            type="button"
            disabled={!ready || busy || checkingExitIp || apps?.claudeProxyLive !== true}
            title="仅在手动点击时经由固定节点专用代理核验实际出口 IP"
            onClick={() => void checkExitIp(undefined)}
          >
            {checkingExitIp ? '核验出口中…' : '核验出口 IP'}
          </button>
          <button
            type="button"
            className="relay-desktop-apps-refresh"
            disabled={!ready || loading || !!launching}
            onClick={() => {
              setNotice('')
              void refresh()
            }}
          >
            <IoRefreshOutline size={15} aria-hidden="true" />
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
      </div>
      <div className="relay-desktop-apps-grid">
        {(['claude', 'antigravity'] as const).map((id) => {
          const isClaude = id === 'claude'
          const info = apps?.[id]
          const name = info?.appName || (isClaude ? 'Claude' : 'Antigravity')
          const session = isClaude ? login : undefined
          const status = appPresentation(id, apps)
          const running = isClaude
            ? apps?.claude.desktopState === 'protected'
            : apps?.antigravity.appState === 'protected'
          const detail = session?.detail ?? (readFailed ? '状态未知' : status.detail)
          const cardLocked = locked || (isClaude && autoRecoverBusy)
          return (
            <div className="relay-app-card" key={id} role="group" aria-label={name}>
              <div className="relay-app-summary">
                {info?.iconDataUrl ? (
                  <img
                    className="relay-app-icon"
                    src={info.iconDataUrl}
                    alt=""
                    width={46}
                    height={46}
                  />
                ) : (
                  <span className={`relay-app-icon is-${id}`} aria-hidden="true">
                    {name[0]}
                  </span>
                )}
                <div className="relay-app-meta">
                  <strong>{name}</strong>
                  <span className={`relay-app-status is-${session?.tone ?? status.tone}`}>
                    {detail}
                  </span>
                </div>
              </div>
              <div className="relay-app-actions">
                {session?.canCancel && (
                  <button
                    type="button"
                    disabled={!ready || !!launching || (busy && !desktopState?.pending)}
                    onClick={() => onDesktopAction('cancel')}
                  >
                    取消并恢复
                  </button>
                )}
                {isClaude && (session || info?.installed) && (
                  <button
                    type="button"
                    className={session ? 'is-primary' : undefined}
                    disabled={cardLocked || session?.disabled || (!session && loading)}
                    title={session ? undefined : '登录期间会临时将 Edge 设为默认浏览器'}
                    onClick={() => onDesktopAction(session?.action ?? 'start')}
                  >
                    {session?.label ?? 'Edge 登录…'}
                  </button>
                )}
                {!session && status.canRelaunch && (
                  <button
                    type="button"
                    className="is-primary"
                    disabled={cardLocked || loading}
                    onClick={() => void launch(id, true)}
                  >
                    {launching === id ? '重启中…' : '安全重启'}
                  </button>
                )}
                {!session && !status.canRelaunch && (
                  <button
                    type="button"
                    className="is-primary"
                    disabled={cardLocked || loading || !status.available}
                    onClick={() => void launch(id, false)}
                  >
                    {launching === id
                      ? '处理中…'
                      : running && status.available
                        ? '切到前台'
                        : '代理启动'}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <div
        className={`relay-auto-recover-bar ${autoRecover?.pausedByFailures || autoRecoverReadFailed || autoRecoverHasNewerFailure ? 'is-warn' : ''}`}
      >
        <label className="relay-auto-recover-toggle">
          <input
            type="checkbox"
            checked={autoRecover?.enabled === true}
            disabled={!ready || savingAutoRecover || autoRecoverReadFailed || !autoRecover}
            onChange={(event) => void toggleAutoRecover(event.target.checked)}
          />
          <div>
            <strong>未受保护启动时自动安全重启 Claude</strong>
            <span>
              检测到 Claude 夜间静默自动更新自重启或裸启且 AI
              专用监听在线时，短暂确认后自动优雅重启并重新锁定专用代理（不干扰运行中进程树直连告警）
            </span>
          </div>
        </label>
        {autoRecoverMeta && (
          <div
            className="relay-auto-recover-meta"
            role={autoRecoverReadFailed ? 'alert' : 'status'}
          >
            {autoRecoverMeta}
          </div>
        )}
      </div>
      {exitIp && (
        <div
          className={`relay-exit-ip-bar ${exitIp.baselineStatus === 'changed' ? 'is-warn' : ''}`}
          role="status"
        >
          <div>
            <strong>
              固定节点「{exitIp.nodeRoute}」出口：{exitIp.ip}（IPv{exitIp.ipVersion}
              {exitIp.country ? ` · ${exitIp.country}` : ''}
              {exitIp.organization ? ` · ${exitIp.organization}` : ''}）
            </strong>
            <span>
              {exitIp.baselineStatus === 'initialized'
                ? '已建立本地出口 IP 基线'
                : exitIp.baselineStatus === 'matched'
                  ? '与本地基线一致'
                  : `出口 IP 已相对基线变化（原基线：${exitIp.baselineIp ?? '未知'}${exitIp.baselineCountry ? ` · ${exitIp.baselineCountry}` : ''}）`}
            </span>
          </div>
          {exitIp.baselineStatus === 'changed' && (
            <button
              type="button"
              disabled={checkingExitIp || busy}
              onClick={() => void checkExitIp({ ip: exitIp.ip, route: exitIp.nodeRoute })}
            >
              确认为新基线
            </button>
          )}
        </div>
      )}
      {readFailed && (
        <p className="relay-desktop-apps-notice" role="alert">
          读取应用状态失败，请刷新重试。
        </p>
      )}
      {notice && (
        <p className="relay-desktop-apps-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  )
}
