import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RelayDesktopAppsStatus } from '../../../../shared/relay/desktop-apps'
import {
  createDesktopAppsRefreshTracker,
  fetchDesktopAppsPanelState,
  isAutoRecoverFailureNewer,
  RelayDesktopAppsPanel
} from './desktop-apps-panel'

const apps: RelayDesktopAppsStatus = {
  claude: {
    installed: true,
    appName: 'Claude',
    iconDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    desktopState: 'closed',
    runningProxyServer: null,
    expectedProxyServer: 'socks5://127.0.0.1:17890',
    matchesExpectedProxy: false,
    warnings: []
  },
  antigravity: {
    installed: true,
    appName: 'Antigravity',
    iconDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    appState: 'protected',
    runningProxyServer: 'http://127.0.0.1:7890',
    expectedProxyServer: 'http://127.0.0.1:7890',
    matchesExpectedProxy: true,
    arguments: [
      '--proxy-server=http://127.0.0.1:7890',
      '--proxy-bypass-list=localhost;127.0.0.1;[::1]'
    ],
    warnings: []
  },
  claudeProxyLive: true,
  antigravityProxyLive: true
}

describe('RelayDesktopAppsPanel', () => {
  it('renders short app names with icons and live proxy states', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: apps,
        onDesktopAction: vi.fn()
      })
    )
    expect(markup).toContain('>Claude<')
    expect(markup).toContain('>Antigravity<')
    expect(markup).toContain('data:image/png;base64,iVBORw0KGgo=')
    expect(markup).toContain('专用代理 · 17890')
    expect(markup).toContain('代理运行中 · 7890')
    expect(markup).toContain('Edge 登录…')
    expect(markup).toContain('代理启动')
    expect(markup).toContain('切到前台')
    expect(markup).not.toContain('启动Antigravity.command')
  })

  it('does not show a saved proxy as live when listeners are down', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: { ...apps, claudeProxyLive: false, antigravityProxyLive: false }
      })
    )
    expect(markup).toContain('请先开启 AI 专用监听')
    expect(markup).toContain('请先启动本地代理')
    expect(markup).not.toContain('代理运行中')
    expect(markup.match(/<button[^>]*disabled[^>]*>代理启动/g)).toHaveLength(2)
  })

  it('explains a stale port and an unverified Claude process without offering foreground activation', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: {
          ...apps,
          claude: { ...apps.claude, desktopState: 'unconfirmed' },
          antigravity: {
            ...apps.antigravity,
            expectedProxyServer: 'http://127.0.0.1:7892',
            matchesExpectedProxy: false
          }
        }
      })
    )
    expect(markup).toContain('端口 7890 与 7892 不符')
    expect(markup).toContain('代理参数未确认')
    expect(markup).toContain('安全重启')
    expect(markup).not.toContain('切到前台')
  })

  it('shows live zero-direct-socket status and flags socket leaks with one-click safe relaunch', () => {
    const cleanMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: {
          ...apps,
          claude: {
            ...apps.claude,
            desktopState: 'protected',
            runningProxyServer: 'socks5://127.0.0.1:17890',
            matchesExpectedProxy: true,
            socketAudit: {
              inspected: true,
              processCount: 5,
              proxiedCount: 2,
              loopbackCount: 3,
              directExternalTcp: 0,
              directExternalUdp: 0,
              directExternalIpv6: 0
            }
          }
        }
      })
    )
    expect(cleanMarkup).toContain('代理运行中 · 17890 · 0 外网直连')
    expect(cleanMarkup).toContain('核验出口 IP')

    const leakMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: {
          ...apps,
          claude: {
            ...apps.claude,
            desktopState: 'protected',
            runningProxyServer: 'socks5://127.0.0.1:17890',
            matchesExpectedProxy: true,
            socketAudit: {
              inspected: true,
              processCount: 6,
              proxiedCount: 1,
              loopbackCount: 2,
              directExternalTcp: 1,
              directExternalUdp: 0,
              directExternalIpv6: 1
            }
          }
        }
      })
    )
    const claudeCard = leakMarkup.split('aria-label="Antigravity"')[0]
    expect(claudeCard).toContain('检测到进程树存在外网直连')
    expect(claudeCard).toContain('安全重启')
    expect(claudeCard).not.toContain('切到前台')

    const uninspectedMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: {
          ...apps,
          claude: {
            ...apps.claude,
            desktopState: 'protected',
            runningProxyServer: 'socks5://127.0.0.1:17890',
            matchesExpectedProxy: true,
            socketAudit: {
              inspected: false,
              processCount: 4,
              proxiedCount: 0,
              loopbackCount: 0,
              directExternalTcp: 0,
              directExternalUdp: 0,
              directExternalIpv6: 0
            }
          }
        }
      })
    )
    const uninspectedClaudeCard = uninspectedMarkup.split('aria-label="Antigravity"')[0]
    expect(uninspectedClaudeCard).toContain('连接审计未完成，无法确认零直连')
    expect(uninspectedClaudeCard).toContain('安全重启')
    expect(uninspectedClaudeCard).not.toContain('代理运行中')

    const zeroProcMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        initialApps: {
          ...apps,
          claude: {
            ...apps.claude,
            desktopState: 'protected',
            runningProxyServer: 'socks5://127.0.0.1:17890',
            matchesExpectedProxy: true,
            socketAudit: {
              inspected: true,
              processCount: 0,
              proxiedCount: 0,
              loopbackCount: 0,
              directExternalTcp: 0,
              directExternalUdp: 0,
              directExternalIpv6: 0
            }
          }
        }
      })
    )
    const zeroProcClaudeCard = zeroProcMarkup.split('aria-label="Antigravity"')[0]
    expect(zeroProcClaudeCard).toContain('连接审计未完成，无法确认零直连')
    expect(zeroProcClaudeCard).not.toContain('代理运行中')
  })

  it('keeps recovery available even if app inspection has not returned', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        onDesktopAction: vi.fn(),
        desktopState: { host: 'lost', pending: false, uncertain: true }
      })
    )
    expect(markup).toMatch(/<button type="button" class="is-primary">确认恢复…/)
    expect(markup).not.toContain('取消并恢复')
  })

  it('switches Claude tile into restore and cancel controls while login session is active', () => {
    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        desktopState: {
          host: 'running',
          pending: false,
          uncertain: false,
          snapshot: {
            phase: 'active',
            busy: false,
            hasRecord: true,
            source: 'relay',
            canClose: false,
            requiresRecoveryConsent: false,
            warnings: []
          }
        },
        onDesktopAction: vi.fn()
      })
    )
    expect(markup).toContain('完成并恢复')
    expect(markup).toContain('取消并恢复')
    expect(markup).not.toContain('Edge 登录…')
  })

  it('renders the unprotected Claude auto-recovery toggle, leak summary, and failure metadata', () => {
    const recoveredMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: apps,
        initialAutoRecover: {
          enabled: true,
          inProgress: false,
          pausedByFailures: false,
          consecutiveFailures: 0,
          attemptCount: 1,
          lastRecoveredAt: '2026-12-25T03:32:44.000Z',
          lastRecoveredProxy: 'socks5://127.0.0.1:17890',
          lastRecoveredLeakSummary: 'TCP 2 条'
        },
        onDesktopAction: vi.fn()
      })
    )
    expect(recoveredMarkup).toContain('未受保护启动时自动安全重启 Claude')
    expect(recoveredMarkup).toContain('checked=""')
    expect(recoveredMarkup).toContain('最近自动恢复：')
    expect(recoveredMarkup).toContain('socks5://127.0.0.1:17890')
    expect(recoveredMarkup).toContain('恢复前曾发现外网直连：TCP 2 条')

    const pausedMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: apps,
        initialAutoRecover: {
          enabled: true,
          inProgress: false,
          pausedByFailures: true,
          consecutiveFailures: 2,
          attemptCount: 2,
          lastFailureReason: 'Claude 未在 5 秒内完成退出'
        },
        onDesktopAction: vi.fn()
      })
    )
    expect(pausedMarkup).toContain('自动恢复已暂停：Claude 未在 5 秒内完成退出')
  })

  it('fetches apps status and auto-recover state independently so partial failures never corrupt the toggle', async () => {
    const appsFailed = await fetchDesktopAppsPanelState(async (channel) => {
      if (channel === 'relayDesktopAppsStatus') throw new Error('apps status failed')
      return {
        enabled: true,
        inProgress: false,
        pausedByFailures: false,
        consecutiveFailures: 0,
        attemptCount: 0
      }
    })
    expect(appsFailed.readFailed).toBe(true)
    expect(appsFailed.apps).toBeUndefined()
    expect(appsFailed.autoRecoverReadFailed).toBe(false)
    expect(appsFailed.autoRecover?.enabled).toBe(true)

    const preservedMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: appsFailed.apps,
        initialAutoRecover: appsFailed.autoRecover,
        initialAutoRecoverReadFailed: appsFailed.autoRecoverReadFailed,
        onDesktopAction: vi.fn()
      })
    )
    const preservedToggle = preservedMarkup.match(/<input[^>]*checkbox[^>]*>/)?.[0] ?? ''
    expect(preservedToggle).toContain('checked=""')
    expect(preservedToggle).not.toContain('disabled')

    const recoverFailed = await fetchDesktopAppsPanelState(async (channel) => {
      if (channel === 'relayClaudeAutoRecoverRead') throw new Error('recover read failed')
      return apps
    })
    expect(recoverFailed.readFailed).toBe(false)
    expect(recoverFailed.apps).toEqual(apps)
    expect(recoverFailed.autoRecoverReadFailed).toBe(true)
    expect(recoverFailed.autoRecover).toBeUndefined()

    const failedToggleMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: recoverFailed.apps,
        initialAutoRecover: recoverFailed.autoRecover,
        initialAutoRecoverReadFailed: recoverFailed.autoRecoverReadFailed,
        onDesktopAction: vi.fn()
      })
    )
    const failedToggle = failedToggleMarkup.match(/<input[^>]*checkbox[^>]*>/)?.[0] ?? ''
    expect(failedToggle).toContain('disabled=""')
    expect(failedToggleMarkup).toContain('未能读取自动恢复开关状态')

    const unloadedMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: apps,
        onDesktopAction: vi.fn()
      })
    )
    const unloadedToggle = unloadedMarkup.match(/<input[^>]*checkbox[^>]*>/)?.[0] ?? ''
    expect(unloadedToggle).toContain('disabled=""')
    expect(unloadedMarkup).toContain('自动恢复开关状态待读取')
  })

  it('disables manual Claude relaunch and Edge login buttons while auto-recovery is in progress', () => {
    const busyMarkup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: {
          ...apps,
          claude: {
            ...apps.claude,
            desktopState: 'unprotected'
          }
        },
        initialAutoRecover: {
          enabled: true,
          inProgress: true,
          pausedByFailures: false,
          consecutiveFailures: 0,
          attemptCount: 1
        },
        onDesktopAction: vi.fn()
      })
    )
    expect(busyMarkup).toContain('正在自动安全重启 Claude…')
    expect(busyMarkup).not.toMatch(/<button(?![^>]*disabled)[^>]*>安全重启<\/button>/)
    expect(busyMarkup).not.toMatch(/<button(?![^>]*disabled)[^>]*>Edge 登录…<\/button>/)
    // Antigravity remains interactive while only Claude auto-recovers.
    expect(busyMarkup).toMatch(/<button(?![^>]*disabled)[^>]*>切到前台<\/button>/)
  })

  it('shows a newer auto-recovery failure instead of hiding it behind an older success timestamp', () => {
    const newerFailure = {
      enabled: true,
      inProgress: false,
      pausedByFailures: false,
      consecutiveFailures: 1,
      attemptCount: 2,
      lastRecoveredAt: '2026-12-25T00:00:00.000Z',
      lastRecoveredProxy: 'socks5://127.0.0.1:17890',
      lastFailureAt: '2026-12-25T00:05:00.000Z',
      lastFailureReason: '启动后检测到外网直连（TCP 1）'
    }
    expect(isAutoRecoverFailureNewer(newerFailure)).toBe(true)

    const markup = renderToStaticMarkup(
      createElement(RelayDesktopAppsPanel, {
        active: true,
        ready: true,
        busy: false,
        initialApps: apps,
        initialAutoRecover: newerFailure,
        onDesktopAction: vi.fn()
      })
    )
    expect(markup).toContain('上次自动恢复失败：启动后检测到外网直连（TCP 1）')
    expect(markup).toContain('relay-auto-recover-bar is-warn')

    // Once a newer recovery timestamp arrives, normal recovered status takes precedence again.
    expect(
      isAutoRecoverFailureNewer({
        ...newerFailure,
        lastRecoveredAt: '2026-12-25T00:10:00.000Z'
      })
    ).toBe(false)
  })

  it('drops stale refresh auto-recover responses when a newer push update arrives while refresh is in flight', async () => {
    let resolveApps!: (value: RelayDesktopAppsStatus) => void
    const appsGate = new Promise<RelayDesktopAppsStatus>((resolve) => {
      resolveApps = resolve
    })
    const staleState = {
      enabled: true,
      inProgress: false,
      pausedByFailures: false,
      consecutiveFailures: 0,
      attemptCount: 1
    }
    const pushedState = {
      ...staleState,
      inProgress: true
    }

    const tracker = createDesktopAppsRefreshTracker()
    let currentApps: RelayDesktopAppsStatus | undefined
    let currentAutoRecover = staleState

    // Begin refresh (still awaiting apps status while autoRecoverRead already resolved to stale false).
    const { appsToken, recoverToken } = tracker.beginRefresh()
    const pendingRefresh = fetchDesktopAppsPanelState(async (channel) =>
      channel === 'relayDesktopAppsStatus' ? appsGate : staleState
    ).then((fetched) => {
      if (!tracker.isAppsCurrent(appsToken)) return
      currentApps = fetched.apps
      if (tracker.isAutoRecoverCurrent(recoverToken)) {
        currentAutoRecover = fetched.autoRecover ?? currentAutoRecover
      }
    })

    // While refresh is still in flight, push event announces inProgress: true.
    tracker.markAutoRecoverUpdated()
    currentAutoRecover = pushedState
    expect(currentAutoRecover.inProgress).toBe(true)

    // Older refresh now resolves; apps updates, but stale inProgress: false MUST NOT overwrite true.
    resolveApps(apps)
    await pendingRefresh
    expect(currentApps).toEqual(apps)
    expect(currentAutoRecover.inProgress).toBe(true)
  })
})
