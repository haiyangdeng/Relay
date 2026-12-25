import { mkdtemp, mkdir, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import {
  validateClaudeAutoRecoverToggleInput,
  validateClaudeDesktopLaunchResult,
  type ClaudeAutoRecoverState,
  type ClaudeDesktopLaunchResult,
  type ClaudeDesktopProtectionStatus,
  type ClaudeProtectionAlertState
} from '../../../shared/relay/ai-clients'
import {
  CLAUDE_AUTO_RECOVER_FILE,
  createClaudeLaunchCoordinator,
  createClaudeProtectionMonitor,
  evaluateClaudeProtectionAlert,
  hasCommittedClaudeCodeBackup,
  readClaudeAutoRecoverSetting,
  writeClaudeAutoRecoverSetting
} from './claude-monitor'
import { createOsUpgradeCheckService } from './os-upgrade-check'

function makeStatus(
  overrides: Partial<ClaudeDesktopProtectionStatus> = {}
): ClaudeDesktopProtectionStatus {
  return {
    installed: true,
    desktopState: 'protected',
    runningProxyServer: 'socks5://127.0.0.1:17890',
    expectedProxyServer: 'socks5://127.0.0.1:17890',
    matchesExpectedProxy: true,
    failClosedArguments: [
      '--proxy-server=socks5://127.0.0.1:17890',
      '--proxy-bypass-list=127.0.0.1;localhost;[::1]',
      '--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
    ],
    claudeCode: {
      exists: true,
      configuredProxy: 'http://127.0.0.1:17891',
      allFourMatch: true,
      pinnedToDedicated: true,
      noProxySafe: true,
      allProxySafe: true,
      browserPinned: true
    },
    socketAudit: {
      inspected: true,
      processCount: 6,
      proxiedCount: 2,
      loopbackCount: 4,
      directExternalTcp: 0,
      directExternalUdp: 0,
      directExternalIpv6: 0
    },
    warnings: [],
    ...overrides
  }
}

const LIVE = { httpPort: 17891, socksPort: 17890, route: 'US-Fixed' }
const NOW = '2026-12-17T03:00:00.000Z'

describe('evaluateClaudeProtectionAlert', () => {
  it('returns ok when protected, matched, zero external sockets, and Claude Code pinned', () => {
    const result = evaluateClaudeProtectionAlert(makeStatus(), LIVE, NOW)
    expect(result.status).toBe('ok')
    expect(result.canRelaunch).toBe(false)
    expect(result.detail).toContain('0 条外网直连')
  })

  it('prioritizes socketLeak over other states when direct external IPv4/IPv6 sockets exist', () => {
    const result = evaluateClaudeProtectionAlert(
      makeStatus({
        socketAudit: {
          inspected: true,
          processCount: 8,
          proxiedCount: 1,
          loopbackCount: 2,
          directExternalTcp: 2,
          directExternalUdp: 1,
          directExternalIpv6: 1
        }
      }),
      LIVE,
      NOW
    )
    expect(result.status).toBe('socketLeak')
    expect(result.directExternalTcp).toBe(2)
    expect(result.directExternalUdp).toBe(1)
    expect(result.directExternalIpv6).toBe(1)
    expect(result.canRelaunch).toBe(true)
    expect(result.detail).toContain('IPv6 1 条')
  })

  it('flags unprotected Dock/Finder or auto-update launch and allows relaunch when proxy is live', () => {
    const result = evaluateClaudeProtectionAlert(
      makeStatus({
        desktopState: 'unprotected',
        runningProxyServer: null,
        matchesExpectedProxy: false
      }),
      LIVE,
      NOW
    )
    expect(result.status).toBe('unprotected')
    expect(result.canRelaunch).toBe(true)
  })

  it('flags portMismatch when locked proxy differs from current expected port', () => {
    const result = evaluateClaudeProtectionAlert(
      makeStatus({
        runningProxyServer: 'socks5://127.0.0.1:17888',
        expectedProxyServer: 'socks5://127.0.0.1:17890',
        matchesExpectedProxy: false
      }),
      LIVE,
      NOW
    )
    expect(result.status).toBe('portMismatch')
    expect(result.canRelaunch).toBe(true)
  })

  it('flags proxyDown when Claude is protected but Relay dedicated listener is stopped', () => {
    const result = evaluateClaudeProtectionAlert(makeStatus(), undefined, NOW)
    expect(result.status).toBe('proxyDown')
    expect(result.canRelaunch).toBe(false)
  })

  it('flags configTampered and redacts credentials in configuredProxy before notifications', () => {
    const result = evaluateClaudeProtectionAlert(
      makeStatus({
        desktopState: 'closed',
        runningProxyServer: null,
        matchesExpectedProxy: false,
        claudeCode: {
          exists: true,
          configuredProxy: 'http://alice:TopSecretPass99@proxy.corp:7890?token=secret',
          allFourMatch: true,
          pinnedToDedicated: false,
          noProxySafe: false,
          allProxySafe: false,
          browserPinned: false
        }
      }),
      LIVE,
      NOW
    )
    expect(result.status).toBe('configTampered')
    expect(result.detail).toContain('NO_PROXY')
    expect(result.detail).toContain('ALL_PROXY')
    expect(result.detail).toContain('7890')
    expect(result.detail).not.toContain('TopSecretPass99')
    expect(result.detail).not.toContain('alice')
    expect(result.detail).not.toContain('token=secret')
  })

  it('never reports ok when socketAudit.inspected is false or processCount is 0 on a protected process', () => {
    const uninspected = evaluateClaudeProtectionAlert(
      makeStatus({
        socketAudit: {
          inspected: false,
          processCount: 4,
          proxiedCount: 0,
          loopbackCount: 0,
          directExternalTcp: 0,
          directExternalUdp: 0,
          directExternalIpv6: 0
        }
      }),
      LIVE,
      NOW
    )
    expect(uninspected.status).toBe('unconfirmed')
    expect(uninspected.summary).toContain('连接审计未完成')
    expect(uninspected.canRelaunch).toBe(true)

    const zeroProcesses = evaluateClaudeProtectionAlert(
      makeStatus({
        socketAudit: {
          inspected: true,
          processCount: 0,
          proxiedCount: 0,
          loopbackCount: 0,
          directExternalTcp: 0,
          directExternalUdp: 0,
          directExternalIpv6: 0
        }
      }),
      LIVE,
      NOW
    )
    expect(zeroProcesses.status).toBe('unconfirmed')
    expect(zeroProcesses.detail).toContain('未发现任何 Claude 进程')
  })

  it('flags configTampered when previously managed ~/.claude/settings.json is deleted', () => {
    const deleted = evaluateClaudeProtectionAlert(
      makeStatus({
        claudeCode: {
          exists: false,
          configuredProxy: null,
          allFourMatch: false,
          pinnedToDedicated: false,
          noProxySafe: true,
          allProxySafe: true,
          browserPinned: false
        }
      }),
      LIVE,
      NOW,
      { expectedClaudeCodeConfig: true }
    )
    expect(deleted.status).toBe('configTampered')
    expect(deleted.summary).toContain('已被删除')
  })
})

describe('createClaudeProtectionMonitor', () => {
  it('deduplicates notifications per incident and clears once recovered', async () => {
    const published: ClaudeProtectionAlertState[] = []
    const notified: ClaudeProtectionAlertState[] = []
    let currentStatus = makeStatus({
      desktopState: 'unprotected',
      runningProxyServer: null,
      matchesExpectedProxy: false
    })
    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () => currentStatus,
      publish: (state) => published.push(state),
      notify: (state) => notified.push(state),
      now: () => new Date(NOW)
    })

    await monitor.checkNow()
    await monitor.checkNow()
    expect(notified).toHaveLength(1)
    expect(published).toHaveLength(1)
    expect(notified[0].status).toBe('unprotected')

    // Recover -> clears banner, no new alert notification
    currentStatus = makeStatus()
    await monitor.checkNow()
    expect(notified).toHaveLength(1)
    expect(published).toHaveLength(2)
    expect(published[1].status).toBe('ok')

    // New incident later -> notifies again
    currentStatus = makeStatus({
      desktopState: 'unprotected',
      runningProxyServer: null,
      matchesExpectedProxy: false
    })
    await monitor.checkNow()
    expect(notified).toHaveLength(2)
    monitor.dispose()
  })

  it('skips checks while paused or suspended', async () => {
    const inspectClaude = vi.fn(async () => makeStatus())
    let paused = true
    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => paused,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude,
      publish: vi.fn(),
      notify: vi.fn()
    })

    await monitor.checkNow()
    expect(inspectClaude).not.toHaveBeenCalled()

    paused = false
    monitor.suspend()
    await monitor.checkNow()
    expect(inspectClaude).not.toHaveBeenCalled()

    monitor.resume()
    await vi.waitFor(() => expect(inspectClaude).toHaveBeenCalledTimes(1))
    monitor.dispose()
  })

  it('shares the in-flight inspection across concurrent checkNow calls instead of returning stale state', async () => {
    let release!: (value: ClaudeDesktopProtectionStatus) => void
    let callCount = 0
    const inspectClaude = vi.fn(async () => {
      callCount += 1
      if (callCount === 1) return makeStatus()
      return new Promise<ClaudeDesktopProtectionStatus>((resolve) => {
        release = resolve
      })
    })
    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude,
      publish: vi.fn(),
      notify: vi.fn(),
      now: () => new Date(NOW)
    })

    // Seed initial healthy state.
    const initial = await monitor.checkNow()
    expect(initial?.status).toBe('ok')

    // Start two concurrent checks while second inspection is still pending.
    const first = monitor.checkNow()
    const second = monitor.checkNow()
    await vi.waitFor(() => expect(inspectClaude).toHaveBeenCalledTimes(2))

    // Finish the in-flight inspection with an alert; BOTH callers must receive it.
    release(
      makeStatus({
        desktopState: 'unprotected',
        runningProxyServer: null,
        matchesExpectedProxy: false
      })
    )
    const [res1, res2] = await Promise.all([first, second])
    expect(inspectClaude).toHaveBeenCalledTimes(2)
    expect(res1?.status).toBe('unprotected')
    expect(res2?.status).toBe('unprotected')
    monitor.dispose()
  })

  it('returns undefined when checkNow is called while paused or suspended even after a prior ok check', async () => {
    let paused = false
    const inspectClaude = vi.fn(async () => makeStatus())
    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => paused,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude,
      publish: vi.fn(),
      notify: vi.fn(),
      now: () => new Date(NOW)
    })

    expect((await monitor.checkNow())?.status).toBe('ok')
    expect(monitor.state()?.status).toBe('ok')

    paused = true
    expect(await monitor.checkNow()).toBeUndefined()
    // Cached state() remains readable, while checkNow() refuses to impersonate a fresh check.
    expect(monitor.state()?.status).toBe('ok')

    paused = false
    monitor.suspend()
    expect(await monitor.checkNow()).toBeUndefined()
    expect(inspectClaude).toHaveBeenCalledTimes(1)
    monitor.dispose()
  })

  it('transitions from ok to unconfirmed alert instead of keeping stale ok when inspectClaude throws', async () => {
    const published: ClaudeProtectionAlertState[] = []
    const notified: ClaudeProtectionAlertState[] = []
    let shouldFail = false
    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () => {
        if (shouldFail) throw new Error('libproc denied')
        return makeStatus()
      },
      publish: (state) => published.push(state),
      notify: (state) => notified.push(state),
      now: () => new Date(NOW)
    })

    await monitor.checkNow()
    expect(monitor.state()?.status).toBe('ok')
    expect(notified).toHaveLength(0)

    shouldFail = true
    await monitor.checkNow()
    expect(monitor.state()?.status).toBe('unconfirmed')
    expect(monitor.state()?.summary).toContain('审计失败')
    expect(published.at(-1)?.status).toBe('unconfirmed')
    expect(notified).toHaveLength(1)
    monitor.dispose()
  })

  it('alerts immediately when ~/.claude/settings.json disappears after being observed', async () => {
    const notified: ClaudeProtectionAlertState[] = []
    let exists = true
    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          claudeCode: {
            exists,
            configuredProxy: exists ? 'http://127.0.0.1:17891' : null,
            allFourMatch: exists,
            pinnedToDedicated: exists,
            noProxySafe: true,
            allProxySafe: true,
            browserPinned: exists
          }
        }),
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      now: () => new Date(NOW)
    })

    await monitor.checkNow()
    expect(monitor.state()?.status).toBe('ok')
    expect(notified).toHaveLength(0)

    exists = false
    await monitor.checkNow()
    expect(monitor.state()?.status).toBe('configTampered')
    expect(monitor.state()?.summary).toContain('已被删除')
    expect(notified).toHaveLength(1)
    monitor.dispose()
  })

  it('alerts on restart even when the committed Claude Code backup is older than the latest 16 backups', async () => {
    const stateRoot = await mkdtemp(join(tmpdir(), 'relay-claude-backups-'))
    try {
      const backupsDir = join(stateRoot, 'Backups')
      await mkdir(backupsDir, { recursive: true })
      // Entry #1: older committed Claude Code backup (outside any 16-entry cap)
      const claudeDir = join(backupsDir, '2026-01-01T00-00-01Z-claude')
      await mkdir(claudeDir, { recursive: true })
      await writeFile(
        join(claudeDir, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 1,
          createdAt: '2026-01-01T00:00:01Z',
          phase: 'committed',
          entries: [{ path: '/Users/tester/.claude/settings.json' }]
        })
      )
      // Entries #2..#25: 24 newer unrelated backups + a lock file + malformed dir
      await writeFile(join(backupsDir, '.transaction.lock'), '')
      const badDir = join(backupsDir, '2026-02-01T00-00-00Z-corrupt')
      await mkdir(badDir, { recursive: true })
      await writeFile(join(badDir, 'manifest.json'), '{not-json')
      for (let i = 2; i <= 25; i++) {
        const dir = join(backupsDir, `2026-01-${String(i).padStart(2, '0')}T00-00-00Z-codex`)
        await mkdir(dir, { recursive: true })
        await writeFile(
          join(dir, 'manifest.json'),
          JSON.stringify({
            version: 2,
            order: i,
            createdAt: `2026-01-${String(i).padStart(2, '0')}T00:00:00Z`,
            phase: 'committed',
            entries: [{ path: '/Users/tester/.codex/config.toml' }]
          })
        )
      }

      expect(await hasCommittedClaudeCodeBackup(stateRoot)).toBe(true)

      const notified: ClaudeProtectionAlertState[] = []
      const monitor = createClaudeProtectionMonitor({
        intervalMs: 60_000,
        isPaused: () => false,
        liveDedicated: async () => LIVE,
        plannedDedicated: async () => LIVE,
        hasManagedClaudeCodeConfig: () => hasCommittedClaudeCodeBackup(stateRoot),
        inspectClaude: async () =>
          makeStatus({
            claudeCode: {
              exists: false,
              configuredProxy: null,
              allFourMatch: false,
              pinnedToDedicated: false,
              noProxySafe: true,
              allProxySafe: true,
              browserPinned: false
            }
          }),
        publish: vi.fn(),
        notify: (state) => notified.push(state),
        now: () => new Date(NOW)
      })
      await monitor.checkNow()
      expect(monitor.state()?.status).toBe('configTampered')
      expect(monitor.state()?.summary).toContain('已被删除')
      expect(notified).toHaveLength(1)
      monitor.dispose()

      // A newer restored Claude Code backup supersedes the older committed one
      const restoredDir = join(backupsDir, '2026-03-01T00-00-00Z-claude-restored')
      await mkdir(restoredDir, { recursive: true })
      await writeFile(
        join(restoredDir, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 26,
          createdAt: '2026-03-01T00:00:00Z',
          phase: 'restored',
          entries: [{ path: '/Users/tester/.claude/settings.json', originalExists: false }]
        })
      )
      expect(await hasCommittedClaudeCodeBackup(stateRoot)).toBe(false)
    } finally {
      await rm(stateRoot, { recursive: true, force: true })
    }
  })

  it('keeps alerting after restart when a newer update rolled back or unwound to an earlier committed config', async () => {
    const stateRoot = await mkdtemp(join(tmpdir(), 'relay-claude-rollback-'))
    try {
      const backupsDir = join(stateRoot, 'Backups')
      await mkdir(backupsDir, { recursive: true })

      // Frame 1: initial committed Relay-managed Claude Code config
      const b1 = join(backupsDir, '1-initial-committed')
      await mkdir(b1, { recursive: true })
      await writeFile(
        join(b1, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 1,
          createdAt: '2026-01-01T00:00:01Z',
          phase: 'committed',
          entries: [
            {
              path: '/Users/tester/.claude/settings.json',
              originalExists: false,
              installedDigest: 'digest-relay-v1'
            }
          ]
        })
      )

      // Frame 2: later config update failed and rolled back to Frame 1
      const b2 = join(backupsDir, '2-failed-update-rolledback')
      await mkdir(b2, { recursive: true })
      await writeFile(
        join(b2, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 2,
          createdAt: '2026-01-02T00:00:00Z',
          phase: 'rolledBack',
          entries: [
            {
              path: '/Users/tester/.claude/settings.json',
              originalExists: true,
              originalDigest: 'digest-relay-v1',
              installedDigest: 'digest-relay-v2'
            }
          ]
        })
      )

      // Rolled-back frame must NOT shadow Frame 1 (committed)
      expect(await hasCommittedClaudeCodeBackup(stateRoot)).toBe(true)

      const monitor = createClaudeProtectionMonitor({
        intervalMs: 60_000,
        isPaused: () => false,
        liveDedicated: async () => LIVE,
        plannedDedicated: async () => LIVE,
        hasManagedClaudeCodeConfig: () => hasCommittedClaudeCodeBackup(stateRoot),
        inspectClaude: async () =>
          makeStatus({
            claudeCode: {
              exists: false,
              configuredProxy: null,
              allFourMatch: false,
              pinnedToDedicated: false,
              noProxySafe: true,
              allProxySafe: true,
              browserPinned: false
            }
          }),
        publish: vi.fn(),
        notify: vi.fn(),
        now: () => new Date(NOW)
      })
      await monitor.checkNow()
      expect(monitor.state()?.status).toBe('configTampered')
      expect(monitor.state()?.summary).toContain('已被删除')
      monitor.dispose()

      // Frame 3: partial LIFO restore of a second committed update back to Frame 1's digest
      const b3 = join(backupsDir, '3-restored-to-v1')
      await mkdir(b3, { recursive: true })
      await writeFile(
        join(b3, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 3,
          createdAt: '2026-01-03T00:00:00Z',
          phase: 'restored',
          entries: [
            {
              path: '/Users/tester/.claude/settings.json',
              originalExists: true,
              originalDigest: 'digest-relay-v1',
              installedDigest: 'digest-relay-v3'
            }
          ]
        })
      )
      expect(await hasCommittedClaudeCodeBackup(stateRoot)).toBe(true)

      // Once Frame 1 itself is also restored back to pre-Relay state, no active managed backup remains
      await writeFile(
        join(b1, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 1,
          createdAt: '2026-01-01T00:00:01Z',
          phase: 'restored',
          entries: [
            {
              path: '/Users/tester/.claude/settings.json',
              originalExists: false,
              installedDigest: 'digest-relay-v1'
            }
          ]
        })
      )
      expect(await hasCommittedClaudeCodeBackup(stateRoot)).toBe(false)
    } finally {
      await rm(stateRoot, { recursive: true, force: true })
    }
  })

  it('returns false when only rolledBack backups exist (first-ever apply failed)', async () => {
    const stateRoot = await mkdtemp(join(tmpdir(), 'relay-claude-only-rollback-'))
    try {
      const backupsDir = join(stateRoot, 'Backups')
      const b1 = join(backupsDir, '1-only-rolledback')
      await mkdir(b1, { recursive: true })
      await writeFile(
        join(b1, 'manifest.json'),
        JSON.stringify({
          version: 2,
          order: 1,
          createdAt: '2026-01-01T00:00:01Z',
          phase: 'rolledBack',
          entries: [{ path: '/Users/tester/.claude/settings.json', originalExists: false }]
        })
      )
      expect(await hasCommittedClaudeCodeBackup(stateRoot)).toBe(false)
    } finally {
      await rm(stateRoot, { recursive: true, force: true })
    }
  })
})

describe('Claude unprotected auto-recovery', () => {
  it('persists claude-auto-recover.json with 0600 permissions and validates IPC toggle input', async () => {
    expect(validateClaudeAutoRecoverToggleInput({ enabled: true })).toEqual({ enabled: true })
    expect(validateClaudeAutoRecoverToggleInput({ enabled: false })).toEqual({ enabled: false })
    expect(() => validateClaudeAutoRecoverToggleInput(null)).toThrow()
    expect(() => validateClaudeAutoRecoverToggleInput({ enabled: 'yes' })).toThrow()
    expect(() => validateClaudeAutoRecoverToggleInput({ enabled: true, extra: 1 })).toThrow()

    const stateRoot = await mkdtemp(join(tmpdir(), 'relay-claude-autorecover-'))
    try {
      expect(await readClaudeAutoRecoverSetting(stateRoot)).toBe(false)
      await writeClaudeAutoRecoverSetting(stateRoot, true, '2026-12-25T00:00:00.000Z')
      expect(await readClaudeAutoRecoverSetting(stateRoot)).toBe(true)
      const mode = (await stat(join(stateRoot, CLAUDE_AUTO_RECOVER_FILE))).mode & 0o777
      expect(mode).toBe(0o600)
      await writeClaudeAutoRecoverSetting(stateRoot, false, '2026-12-25T00:01:00.000Z')
      expect(await readClaudeAutoRecoverSetting(stateRoot)).toBe(false)
    } finally {
      await rm(stateRoot, { recursive: true, force: true })
    }
  })

  it('waits 2 consecutive background poll ticks before gracefully auto-relaunching and clears alerts', async () => {
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    let tickMs = Date.parse('2026-12-25T03:32:38.000Z')
    const published: ClaudeProtectionAlertState[] = []
    const notified: ClaudeProtectionAlertState[] = []
    const recoverStates: ClaudeAutoRecoverState[] = []
    const recoveredNotices: {
      proxyServer: string
      recoveredAt: string
      priorDirectLeak?: string
    }[] = []
    const relaunch = vi.fn(async () => {
      desktopState = 'protected'
      return { proxyServer: 'socks5://127.0.0.1:17890', status: 'relaunched' }
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      publish: (state) => published.push(state),
      notify: (state) => notified.push(state),
      autoRecover: {
        loadEnabled: async () => true,
        relaunch,
        confirmTicks: 2,
        cooldownMs: 60_000,
        maxConsecutiveFailures: 2,
        publishState: (state) => recoverStates.push(state),
        notifyRecovered: (info) => recoveredNotices.push(info)
      },
      now: () => new Date(tickMs)
    })

    // Tick 1: stabilization wait — no relaunch yet and no premature OS alarm.
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(0)
    expect(notified).toHaveLength(0)
    expect(monitor.state()?.status).toBe('unprotected')

    // Tick 2: still unprotected -> auto-relaunch executes and verifies clean 'ok' state.
    tickMs += 8000
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(monitor.state()?.status).toBe('ok')
    expect(notified).toHaveLength(0)
    expect(recoveredNotices).toHaveLength(1)
    expect(recoveredNotices[0]?.proxyServer).toBe('socks5://127.0.0.1:17890')
    expect(recoveredNotices[0]?.priorDirectLeak).toBeUndefined()

    const finalRecover = await monitor.autoRecoverState()
    expect(finalRecover.enabled).toBe(true)
    expect(finalRecover.inProgress).toBe(false)
    expect(finalRecover.pausedByFailures).toBe(false)
    expect(finalRecover.attemptCount).toBe(1)
    expect(finalRecover.lastRecoveredProxy).toBe('socks5://127.0.0.1:17890')
    expect(finalRecover.lastRecoveredLeakSummary).toBeUndefined()
    expect(recoverStates.some((s) => s.inProgress)).toBe(true)
    monitor.dispose()
  })

  it('read-only checkNow and OS upgrade recheck NEVER advance streak or trigger auto-relaunch; only background timer does', async () => {
    vi.useFakeTimers()
    const stateRoot = await mkdtemp(join(tmpdir(), 'relay-readonly-recheck-'))
    try {
      let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
      const relaunch = vi.fn(async () => {
        desktopState = 'protected'
        return { proxyServer: 'socks5://127.0.0.1:17890', status: 'relaunched' }
      })

      const monitor = createClaudeProtectionMonitor({
        intervalMs: 8000,
        isPaused: () => false,
        liveDedicated: async () => LIVE,
        plannedDedicated: async () => LIVE,
        inspectClaude: async () =>
          makeStatus({
            desktopState,
            runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
            matchesExpectedProxy: desktopState === 'protected'
          }),
        publish: vi.fn(),
        notify: vi.fn(),
        autoRecover: {
          initialEnabled: true,
          relaunch,
          confirmTicks: 2
        },
        now: () => new Date(NOW)
      })

      const upgradeCheck = createOsUpgradeCheckService({
        stateRoot,
        getOsVersion: async () => ({ productVersion: '15.5', darwinRelease: '24.5.0' }),
        inspectEdge: async () => ({
          edgeInstalled: false,
          status: 'ready',
          warnings: [],
          profileInstalled: false,
          managedPolicies: [],
          expectedProxyServer: null
        }),
        checkClaudeProtection: async () => (await monitor.checkNow()) ?? null
      })

      // Repeated read-only status queries + OS upgrade recheck must NOT launch Claude.
      await monitor.checkNow()
      const report = await upgradeCheck.recheck()
      await monitor.checkNow()
      expect(relaunch).toHaveBeenCalledTimes(0)
      expect(report.items.find((i) => i.id === 'claudeProtection')?.severity).toBe('error')

      // Background timer ticks still confirm (2 ticks) and execute auto-recovery.
      monitor.start()
      await vi.advanceTimersByTimeAsync(8000)
      expect(relaunch).toHaveBeenCalledTimes(0)
      await vi.advanceTimersByTimeAsync(8000)
      expect(relaunch).toHaveBeenCalledTimes(1)
      expect(monitor.state()?.status).toBe('ok')

      monitor.dispose()
      upgradeCheck.dispose()
    } finally {
      vi.useRealTimers()
      await rm(stateRoot, { recursive: true, force: true })
    }
  })

  it('clears canRelaunch while auto-recovery is in progress and shares in-flight promise across overlapping checks', async () => {
    let releaseRelaunch!: (value: { proxyServer: string; status: string }) => void
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const relaunch = vi.fn(
      () =>
        new Promise<{ proxyServer: string; status: string }>((resolve) => {
          releaseRelaunch = (result) => {
            desktopState = 'protected'
            resolve(result)
          }
        })
    )

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      publish: vi.fn(),
      notify: vi.fn(),
      autoRecover: {
        initialEnabled: true,
        relaunch,
        confirmTicks: 1
      },
      now: () => new Date(NOW)
    })

    const running = monitor.pollOnce()
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1))

    // While auto-relaunch is active, canRelaunch MUST be false and inProgress MUST be true.
    expect(monitor.state()?.canRelaunch).toBe(false)
    expect((await monitor.autoRecoverState()).inProgress).toBe(true)

    // Overlapping polls share the in-flight run without launching a second time.
    const overlapping = monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(1)

    releaseRelaunch({ proxyServer: 'socks5://127.0.0.1:17890', status: 'relaunched' })
    const [firstResult, secondResult] = await Promise.all([running, overlapping])
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(firstResult?.status).toBe('ok')
    expect(secondResult?.status).toBe('ok')
    expect((await monitor.autoRecoverState()).inProgress).toBe(false)
    monitor.dispose()
  })

  it('does not auto-relaunch if a transient unprotected process closes before tick 2', async () => {
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const relaunch = vi.fn(async () => ({
      proxyServer: 'socks5://127.0.0.1:17890',
      status: 'relaunched'
    }))

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: null,
          matchesExpectedProxy: false
        }),
      publish: vi.fn(),
      notify: vi.fn(),
      autoRecover: {
        initialEnabled: true,
        relaunch,
        confirmTicks: 2
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()

    // User quits Claude before tick 2.
    desktopState = 'closed'
    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()
    expect(monitor.state()?.status).toBe('inactive')

    // Re-entering unprotected starts streak back at 1.
    desktopState = 'unprotected'
    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()
    monitor.dispose()
  })

  it.each(['closed', 'protected', 'login'] as const)(
    'cleanly aborts without failure or cooldown penalty when pre-flight relaunch returns skipped (%s)',
    async (transition) => {
      let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
      let blocked = false
      const relaunch = vi.fn(async () => {
        if (transition === 'closed') desktopState = 'closed'
        else if (transition === 'protected') desktopState = 'protected'
        else blocked = true
        return { proxyServer: '', status: 'skipped' }
      })

      const monitor = createClaudeProtectionMonitor({
        intervalMs: 60_000,
        isPaused: () => false,
        liveDedicated: async () => LIVE,
        plannedDedicated: async () => LIVE,
        inspectClaude: async () =>
          makeStatus({
            desktopState,
            runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
            matchesExpectedProxy: desktopState === 'protected'
          }),
        publish: vi.fn(),
        notify: vi.fn(),
        autoRecover: {
          initialEnabled: true,
          isBlocked: () => blocked,
          relaunch,
          confirmTicks: 2,
          cooldownMs: 60_000
        },
        now: () => new Date(NOW)
      })

      await monitor.pollOnce()
      await monitor.pollOnce()
      expect(relaunch).toHaveBeenCalledTimes(1)

      const recoverState = await monitor.autoRecoverState()
      expect(recoverState.inProgress).toBe(false)
      expect(recoverState.consecutiveFailures).toBe(0)
      expect(recoverState.pausedByFailures).toBe(false)
      expect(recoverState.attemptCount).toBe(0)
      if (transition === 'closed') expect(monitor.state()?.status).toBe('inactive')
      if (transition === 'protected') expect(monitor.state()?.status).toBe('ok')
      if (transition === 'login') expect(monitor.state()?.status).toBe('unprotected')
      monitor.dispose()
    }
  )

  it('NEVER auto-restarts a protected Claude process when child tools trigger socketLeak', async () => {
    const relaunch = vi.fn(async () => ({
      proxyServer: 'socks5://127.0.0.1:17890',
      status: 'relaunched'
    }))
    const notified: ClaudeProtectionAlertState[] = []

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState: 'protected',
          socketAudit: {
            inspected: true,
            processCount: 12,
            proxiedCount: 4,
            loopbackCount: 6,
            directExternalTcp: 5,
            directExternalUdp: 0,
            directExternalIpv6: 0
          }
        }),
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      autoRecover: {
        initialEnabled: true,
        relaunch,
        confirmTicks: 1
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()
    expect(monitor.state()?.status).toBe('socketLeak')
    expect(notified).toHaveLength(1)
    monitor.dispose()
  })

  it('keeps direct external socket leaks visible in alerts AND recovery notice when unprotected process recovers', async () => {
    let unprotected = true
    const notified: ClaudeProtectionAlertState[] = []
    const recoveredNotices: {
      proxyServer: string
      recoveredAt: string
      priorDirectLeak?: string
    }[] = []
    const relaunch = vi.fn(async () => {
      unprotected = false
      return { proxyServer: 'socks5://127.0.0.1:17890', status: 'relaunched' }
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState: unprotected ? 'unprotected' : 'protected',
          runningProxyServer: unprotected ? null : 'socks5://127.0.0.1:17890',
          matchesExpectedProxy: !unprotected,
          socketAudit: {
            inspected: true,
            processCount: 6,
            proxiedCount: unprotected ? 0 : 3,
            loopbackCount: 2,
            directExternalTcp: unprotected ? 2 : 0,
            directExternalUdp: 0,
            directExternalIpv6: 0
          }
        }),
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      autoRecover: {
        initialEnabled: true,
        relaunch,
        confirmTicks: 2,
        notifyRecovered: (info) => recoveredNotices.push(info)
      },
      now: () => new Date(NOW)
    })

    // Tick 1 MUST immediately surface the direct-socket leak alert (never suppressed).
    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()
    expect(notified).toHaveLength(1)
    expect(notified[0]?.status).toBe('socketLeak')
    expect(`${notified[0]?.summary} ${notified[0]?.detail}`).toMatch(/存在外网直连|发现外网直连/)

    // Tick 2 recovers cleanly AND preserves the prior leak incident in recovery metadata & notice.
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(monitor.state()?.status).toBe('ok')
    expect(recoveredNotices).toHaveLength(1)
    expect(recoveredNotices[0]?.priorDirectLeak).toBe('TCP 2 条')
    expect((await monitor.autoRecoverState()).lastRecoveredLeakSummary).toBe('TCP 2 条')
    monitor.dispose()
  })

  it('re-audits live state immediately when relaunch throws due to post-launch direct traffic', async () => {
    let postLaunchLeak = false
    const notified: ClaudeProtectionAlertState[] = []
    const relaunch = vi.fn(async () => {
      postLaunchLeak = true
      throw new Error('启动后检测到 Claude 进程树仍存在外网直连（TCP 1 / UDP 0），未确认保护成功。')
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState: postLaunchLeak ? 'protected' : 'unprotected',
          runningProxyServer: postLaunchLeak ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: postLaunchLeak,
          socketAudit: {
            inspected: true,
            processCount: 6,
            proxiedCount: postLaunchLeak ? 2 : 0,
            loopbackCount: 2,
            directExternalTcp: postLaunchLeak ? 1 : 0,
            directExternalUdp: 0,
            directExternalIpv6: 0
          }
        }),
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      autoRecover: {
        initialEnabled: true,
        relaunch,
        confirmTicks: 2,
        maxConsecutiveFailures: 2
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    await monitor.pollOnce()

    // Even on the 1st failure, monitor MUST reflect live 'socketLeak' and include the failure reason.
    expect(monitor.state()?.status).toBe('socketLeak')
    expect(monitor.state()?.detail).toContain('本次自动安全重启失败')
    expect(monitor.state()?.detail).toContain('TCP 1')
    expect(notified.some((n) => n.status === 'socketLeak')).toBe(true)
    const recoverState = await monitor.autoRecoverState()
    expect(recoverState.consecutiveFailures).toBe(1)
    expect(recoverState.pausedByFailures).toBe(false)
    expect(recoverState.lastFailureReason).toContain('TCP 1')
    monitor.dispose()
  })

  it('respects disabled state, blocked login/manual flow, cooldown, and pauses after repeated failures', async () => {
    let tickMs = Date.parse('2026-12-25T03:32:00.000Z')
    let blocked = true
    const notified: ClaudeProtectionAlertState[] = []
    const saveEnabled = vi.fn(async () => {})
    const relaunch = vi.fn(async () => {
      throw new Error('Claude 未在 5 秒内完成退出（可能有未保存内容或弹窗）')
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState: 'unprotected',
          runningProxyServer: null,
          matchesExpectedProxy: false
        }),
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      autoRecover: {
        initialEnabled: false,
        saveEnabled,
        isBlocked: () => blocked,
        relaunch,
        confirmTicks: 1,
        cooldownMs: 60_000,
        maxConsecutiveFailures: 2
      },
      now: () => new Date(tickMs)
    })

    // Disabled -> does not relaunch.
    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()

    // Enable while blocked -> saves true, still does not relaunch while blocked.
    await monitor.setAutoRecoverEnabled(true)
    expect(saveEnabled).toHaveBeenCalledWith(true)
    await monitor.pollOnce()
    expect(relaunch).not.toHaveBeenCalled()

    // Unblock -> 1st failure at t=0 surfaces error immediately.
    blocked = false
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(1)
    let st = await monitor.autoRecoverState()
    expect(st.consecutiveFailures).toBe(1)
    expect(st.pausedByFailures).toBe(false)
    expect(monitor.state()?.detail).toContain('本次自动安全重启失败')

    // Within 60s cooldown -> skipped.
    tickMs += 20_000
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(1)

    // After 60s cooldown -> 2nd failure pauses auto-recovery and surfaces reason.
    tickMs += 45_000
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(2)
    st = await monitor.autoRecoverState()
    expect(st.consecutiveFailures).toBe(2)
    expect(st.pausedByFailures).toBe(true)
    expect(st.lastFailureReason).toContain('未在 5 秒内完成退出')
    expect(monitor.state()?.detail).toContain('自动恢复已暂停')

    // Subsequent ticks remain paused even after cooldown.
    tickMs += 120_000
    await monitor.pollOnce()
    expect(relaunch).toHaveBeenCalledTimes(2)

    // Manual recovery reset clears pause.
    monitor.resetAutoRecoverFailures()
    st = await monitor.autoRecoverState()
    expect(st.pausedByFailures).toBe(false)
    expect(st.consecutiveFailures).toBe(0)
    monitor.dispose()
  })

  it('prevents auto and manual relaunches from overlapping via shared launch coordinator', async () => {
    let releaseNative!: (value: ClaudeDesktopLaunchResult) => void
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const launchCalls: { replaceUnprotected?: boolean; onlyIfUnprotected?: boolean }[] = []

    const coordinator = createClaudeLaunchCoordinator({
      isQuitting: () => false,
      isLoginActive: () => false,
      liveDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      launchNative: (opts) => {
        launchCalls.push({
          replaceUnprotected: opts.replaceUnprotected,
          onlyIfUnprotected: opts.onlyIfUnprotected
        })
        return new Promise<ClaudeDesktopLaunchResult>((resolve) => {
          releaseNative = (res) => {
            desktopState = 'protected'
            resolve(res)
          }
        })
      }
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      publish: vi.fn(),
      notify: vi.fn(),
      autoRecover: {
        initialEnabled: true,
        isBlocked: () => coordinator.isAutoRecoverBlocked(),
        relaunch: () => coordinator.autoRecoverRelaunch(),
        confirmTicks: 1
      },
      now: () => new Date(NOW)
    })

    const autoRun = monitor.pollOnce()
    await vi.waitFor(() => expect(launchCalls).toHaveLength(1))
    expect(launchCalls[0]).toEqual({ replaceUnprotected: true, onlyIfUnprotected: true })
    expect(monitor.state()?.canRelaunch).toBe(false)

    // Manual relaunch and manual launch MUST reject instead of spawning a second native call.
    await expect(coordinator.manualRelaunch()).rejects.toThrow('正在自动安全重启')
    await expect(coordinator.manualLaunch()).rejects.toThrow('正在自动安全重启')
    expect(launchCalls).toHaveLength(1)

    releaseNative({
      status: 'relaunched',
      proxyServer: 'socks5://127.0.0.1:17890',
      httpPort: 17891,
      socksPort: 17890,
      arguments: [],
      warnings: []
    })
    await autoRun
    expect(launchCalls).toHaveLength(1)
    expect(monitor.state()?.status).toBe('ok')
    monitor.dispose()
  })

  it.each(['quit', 'login', 'protected'] as const)(
    'aborts pending auto-relaunch before native call when state transitions to %s during liveDedicated check',
    async (transition) => {
      let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
      let loginActive = false
      let liveCall = 0
      const launchNative = vi.fn(async () => ({
        status: 'relaunched' as const,
        proxyServer: 'socks5://127.0.0.1:17890',
        httpPort: 17891,
        socksPort: 17890,
        arguments: [],
        warnings: []
      }))

      const coordinator = createClaudeLaunchCoordinator({
        isQuitting: () => false,
        isLoginActive: () => loginActive,
        liveDedicated: async () => {
          liveCall += 1
          // Mutate state during the coordinator's liveDedicated re-check right before native launch.
          if (liveCall === 3) {
            if (transition === 'quit') desktopState = 'closed'
            else if (transition === 'login') loginActive = true
            else desktopState = 'protected'
          }
          return LIVE
        },
        inspectClaude: async () =>
          makeStatus({
            desktopState,
            runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
            matchesExpectedProxy: desktopState === 'protected'
          }),
        launchNative
      })

      const monitor = createClaudeProtectionMonitor({
        intervalMs: 60_000,
        isPaused: () => false,
        liveDedicated: async () => {
          liveCall += 1
          return LIVE
        },
        plannedDedicated: async () => LIVE,
        inspectClaude: async () =>
          makeStatus({
            desktopState,
            runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
            matchesExpectedProxy: desktopState === 'protected'
          }),
        publish: vi.fn(),
        notify: vi.fn(),
        autoRecover: {
          initialEnabled: true,
          isBlocked: () => coordinator.isAutoRecoverBlocked(),
          relaunch: () => coordinator.autoRecoverRelaunch(),
          confirmTicks: 2
        },
        now: () => new Date(NOW)
      })

      await monitor.pollOnce()
      await monitor.pollOnce()
      expect(launchNative).toHaveBeenCalledTimes(0)
      const st = await monitor.autoRecoverState()
      expect(st.inProgress).toBe(false)
      expect(st.consecutiveFailures).toBe(0)
      monitor.dispose()
    }
  )

  it('accepts skipped status in validateClaudeDesktopLaunchResult', () => {
    const parsed = validateClaudeDesktopLaunchResult({
      status: 'skipped',
      proxyServer: 'socks5://127.0.0.1:17890',
      httpPort: 17891,
      socksPort: 17890,
      arguments: [],
      warnings: ['Claude 当前已非未受保护运行状态，已取消自动安全重启。']
    })
    expect(parsed.status).toBe('skipped')
  })

  it('propagates a late direct leak detected only during pre-launch inspection into recovery notice and state', async () => {
    let inspectCount = 0
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const recoveredNotices: {
      proxyServer: string
      recoveredAt: string
      priorDirectLeak?: string
    }[] = []

    const inspectClaude = async (): Promise<ClaudeDesktopProtectionStatus> => {
      inspectCount += 1
      const directExternalTcp = inspectCount === 3 ? 1 : 0
      return makeStatus({
        desktopState,
        runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
        matchesExpectedProxy: desktopState === 'protected',
        socketAudit: {
          ...makeStatus().socketAudit,
          directExternalTcp
        }
      })
    }

    const coordinator = createClaudeLaunchCoordinator({
      isQuitting: () => false,
      isLoginActive: () => false,
      liveDedicated: async () => LIVE,
      inspectClaude,
      launchNative: async () => {
        desktopState = 'protected'
        return {
          status: 'relaunched',
          proxyServer: 'socks5://127.0.0.1:17890',
          httpPort: 17891,
          socksPort: 17890,
          arguments: [],
          warnings: []
        }
      }
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude,
      publish: vi.fn(),
      notify: vi.fn(),
      autoRecover: {
        initialEnabled: true,
        isBlocked: () => coordinator.isAutoRecoverBlocked(),
        relaunch: () => coordinator.autoRecoverRelaunch(),
        confirmTicks: 2,
        notifyRecovered: (info) => recoveredNotices.push(info)
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    await monitor.pollOnce()
    expect(inspectCount).toBe(4)
    expect(monitor.state()?.status).toBe('ok')
    expect(recoveredNotices).toHaveLength(1)
    expect(recoveredNotices[0]?.priorDirectLeak).toBe('TCP 1 条')
    expect((await monitor.autoRecoverState()).lastRecoveredLeakSummary).toBe('TCP 1 条')
    monitor.dispose()
  })

  it('notifies and retains failure evidence when native launch detects a transient direct leak that vanishes before re-audit', async () => {
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const notified: ClaudeProtectionAlertState[] = []

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      autoRecover: {
        initialEnabled: true,
        relaunch: async () => {
          desktopState = 'protected'
          throw new Error('启动后检测到 Claude 进程树仍存在外网直连（TCP 1）。')
        },
        confirmTicks: 2
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    await monitor.pollOnce()

    // Even though re-audit saw 'ok', the transient direct-leak failure MUST trigger a notification.
    expect(monitor.state()?.status).toBe('ok')
    expect(
      notified.some((n) => /外网直连/.test(`${n.summary} ${n.detail}`) && n.status === 'socketLeak')
    ).toBe(true)
    const afterFail = await monitor.autoRecoverState()
    expect(afterFail.lastFailureReason).toContain('外网直连（TCP 1）')

    // Subsequent healthy poll unpauses consecutiveFailures while retaining lastFailureReason.
    await monitor.pollOnce()
    const afterHealthyPoll = await monitor.autoRecoverState()
    expect(afterHealthyPoll.consecutiveFailures).toBe(0)
    expect(afterHealthyPoll.pausedByFailures).toBe(false)
    expect(afterHealthyPoll.lastFailureReason).toContain('外网直连（TCP 1）')
    monitor.dispose()
  })

  it('aborts pending auto-relaunch before native dispatch when user disables toggle during pre-flight validation', async () => {
    let resumeGate!: () => void
    let enterGate!: () => void
    const gateReady = new Promise<void>((resolve) => {
      enterGate = resolve
    })
    const gateWait = new Promise<void>((resolve) => {
      resumeGate = resolve
    })
    let liveChecks = 0
    const launchNative = vi.fn(async () => ({
      status: 'relaunched' as const,
      proxyServer: 'socks5://127.0.0.1:17890',
      httpPort: 17891,
      socksPort: 17890,
      arguments: [],
      warnings: []
    }))

    let isEnabled = (): boolean => true
    const coordinator = createClaudeLaunchCoordinator({
      isQuitting: () => false,
      isLoginActive: () => false,
      isEnabled: () => isEnabled(),
      liveDedicated: async () => {
        liveChecks += 1
        if (liveChecks === 3) {
          enterGate()
          await gateWait
        }
        return LIVE
      },
      inspectClaude: async () =>
        makeStatus({
          desktopState: 'unprotected',
          runningProxyServer: null,
          matchesExpectedProxy: false
        }),
      launchNative
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => {
        liveChecks += 1
        return LIVE
      },
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState: 'unprotected',
          runningProxyServer: null,
          matchesExpectedProxy: false
        }),
      publish: vi.fn(),
      notify: vi.fn(),
      autoRecover: {
        initialEnabled: true,
        saveEnabled: async () => {},
        isBlocked: () => coordinator.isAutoRecoverBlocked(),
        relaunch: () => coordinator.autoRecoverRelaunch(),
        confirmTicks: 2
      },
      now: () => new Date(NOW)
    })
    isEnabled = () => monitor.isAutoRecoverEnabled()

    await monitor.pollOnce()
    const pending = monitor.pollOnce()
    await gateReady
    expect(launchNative).toHaveBeenCalledTimes(0)

    const disabledState = await monitor.setAutoRecoverEnabled(false)
    expect(disabledState.enabled).toBe(false)

    resumeGate()
    await pending
    expect(launchNative).toHaveBeenCalledTimes(0)
    const finalState = await monitor.autoRecoverState()
    expect(finalState.enabled).toBe(false)
    expect(finalState.inProgress).toBe(false)
    expect(finalState.attemptCount).toBe(0)
    monitor.dispose()
  })

  it('distinguishes incomplete post-launch audit from confirmed direct external leaks and ordinary failures', async () => {
    const runFailureCase = async (errorMessage: string): Promise<ClaudeProtectionAlertState[]> => {
      let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
      const notified: ClaudeProtectionAlertState[] = []
      const monitor = createClaudeProtectionMonitor({
        intervalMs: 60_000,
        isPaused: () => false,
        liveDedicated: async () => LIVE,
        plannedDedicated: async () => LIVE,
        inspectClaude: async () =>
          makeStatus({
            desktopState,
            runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
            matchesExpectedProxy: desktopState === 'protected'
          }),
        publish: vi.fn(),
        notify: (state) => notified.push(state),
        autoRecover: {
          initialEnabled: true,
          relaunch: async () => {
            desktopState = 'protected'
            throw new Error(errorMessage)
          },
          confirmTicks: 2
        },
        now: () => new Date(NOW)
      })
      await monitor.pollOnce()
      await monitor.pollOnce()
      monitor.dispose()
      return notified
    }

    const leakPattern = /曾发现外网直连|发现外网直连|存在外网直连|存在直连外网|曾存在短暂外网直连/

    // Incomplete audit ("未确认零外网直连") MUST NOT falsely claim direct external leak.
    const auditIncompleteNotices = await runFailureCase(
      '启动后未能完成 Claude 进程树实时连接审计，未确认零外网直连，请核查权限并刷新状态。'
    )
    expect(auditIncompleteNotices).toHaveLength(1)
    expect(auditIncompleteNotices[0]?.status).toBe('unconfirmed')
    expect(auditIncompleteNotices[0]?.summary).toBe('Claude 自动安全重启后连接审计未完成')
    expect(
      leakPattern.test(`${auditIncompleteNotices[0]?.summary} ${auditIncompleteNotices[0]?.detail}`)
    ).toBe(false)

    // Ordinary launch failure MUST report failure, not direct leak.
    const ordinaryNotices = await runFailureCase(
      '启动后未能确认 Claude 使用防直连专用代理，请刷新状态核查。'
    )
    expect(ordinaryNotices).toHaveLength(1)
    expect(ordinaryNotices[0]?.status).toBe('unconfirmed')
    expect(ordinaryNotices[0]?.summary).toBe('Claude 自动安全重启失败')
    expect(leakPattern.test(`${ordinaryNotices[0]?.summary} ${ordinaryNotices[0]?.detail}`)).toBe(
      false
    )

    // Confirmed direct leak MUST still emit socketLeak warning.
    const confirmedLeakNotices = await runFailureCase(
      '启动后检测到 Claude 进程树仍存在外网直连（TCP 1 / UDP 0），未确认保护成功，请核查子进程或 MCP 代理设置。'
    )
    expect(confirmedLeakNotices).toHaveLength(1)
    expect(confirmedLeakNotices[0]?.status).toBe('socketLeak')
    expect(confirmedLeakNotices[0]?.summary).toBe('Claude 自动安全重启期间发现外网直连')
  })

  it('propagates a pre-launch direct leak returned only in the native launch receipt', async () => {
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const recoveredNotices: {
      proxyServer: string
      recoveredAt: string
      priorDirectLeak?: string
    }[] = []

    const coordinator = createClaudeLaunchCoordinator({
      isQuitting: () => false,
      isLoginActive: () => false,
      liveDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      launchNative: async () => {
        desktopState = 'protected'
        return validateClaudeDesktopLaunchResult({
          status: 'relaunched',
          proxyServer: 'socks5://127.0.0.1:17890',
          httpPort: 17891,
          socksPort: 17890,
          arguments: [],
          warnings: [],
          preLaunchSocketAudit: {
            inspected: true,
            processCount: 4,
            proxiedCount: 0,
            loopbackCount: 2,
            directExternalTcp: 1,
            directExternalUdp: 0,
            directExternalIpv6: 0
          }
        })
      }
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude: async () =>
        makeStatus({
          desktopState,
          runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
          matchesExpectedProxy: desktopState === 'protected'
        }),
      publish: vi.fn(),
      notify: vi.fn(),
      autoRecover: {
        initialEnabled: true,
        isBlocked: () => coordinator.isAutoRecoverBlocked(),
        relaunch: () => coordinator.autoRecoverRelaunch(),
        confirmTicks: 2,
        notifyRecovered: (info) => recoveredNotices.push(info)
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    await monitor.pollOnce()
    expect(monitor.state()?.status).toBe('ok')
    expect(recoveredNotices).toHaveLength(1)
    expect(recoveredNotices[0]?.priorDirectLeak).toBe('TCP 1 条')
    expect((await monitor.autoRecoverState()).lastRecoveredLeakSummary).toBe('TCP 1 条')
    monitor.dispose()
  })

  it('preserves prior direct leak notification even when post-recovery audit finds Claude Code configTampered', async () => {
    let inspectCount = 0
    let desktopState: ClaudeDesktopProtectionStatus['desktopState'] = 'unprotected'
    const notified: ClaudeProtectionAlertState[] = []
    const recoveredNotices: {
      proxyServer: string
      recoveredAt: string
      priorDirectLeak?: string
    }[] = []

    const inspectClaude = async (): Promise<ClaudeDesktopProtectionStatus> => {
      inspectCount += 1
      const directExternalTcp = inspectCount === 3 ? 1 : 0
      const badConfig = inspectCount >= 4
      return makeStatus({
        desktopState,
        runningProxyServer: desktopState === 'protected' ? 'socks5://127.0.0.1:17890' : null,
        matchesExpectedProxy: desktopState === 'protected',
        socketAudit: {
          ...makeStatus().socketAudit,
          directExternalTcp
        },
        claudeCode: {
          ...makeStatus().claudeCode,
          configuredProxy: badConfig ? 'http://127.0.0.1:7890' : 'http://127.0.0.1:17891',
          pinnedToDedicated: !badConfig
        }
      })
    }

    const coordinator = createClaudeLaunchCoordinator({
      isQuitting: () => false,
      isLoginActive: () => false,
      liveDedicated: async () => LIVE,
      inspectClaude,
      launchNative: async () => {
        desktopState = 'protected'
        return {
          status: 'relaunched',
          proxyServer: 'socks5://127.0.0.1:17890',
          httpPort: 17891,
          socksPort: 17890,
          arguments: [],
          warnings: []
        }
      }
    })

    const monitor = createClaudeProtectionMonitor({
      intervalMs: 60_000,
      isPaused: () => false,
      liveDedicated: async () => LIVE,
      plannedDedicated: async () => LIVE,
      inspectClaude,
      publish: vi.fn(),
      notify: (state) => notified.push(state),
      autoRecover: {
        initialEnabled: true,
        isBlocked: () => coordinator.isAutoRecoverBlocked(),
        relaunch: () => coordinator.autoRecoverRelaunch(),
        confirmTicks: 2,
        notifyRecovered: (info) => recoveredNotices.push(info)
      },
      now: () => new Date(NOW)
    })

    await monitor.pollOnce()
    await monitor.pollOnce()
    expect(inspectCount).toBe(4)
    expect(monitor.state()?.status).toBe('configTampered')
    expect(notified.some((n) => n.status === 'configTampered')).toBe(true)
    expect(recoveredNotices).toHaveLength(1)
    expect(recoveredNotices[0]?.priorDirectLeak).toBe('TCP 1 条')
    expect((await monitor.autoRecoverState()).lastRecoveredLeakSummary).toBe('TCP 1 条')
    monitor.dispose()
  })
})
