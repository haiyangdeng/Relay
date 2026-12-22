import { mkdtemp, mkdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import type {
  ClaudeDesktopProtectionStatus,
  ClaudeProtectionAlertState
} from '../../../shared/relay/ai-clients'
import {
  createClaudeProtectionMonitor,
  evaluateClaudeProtectionAlert,
  hasCommittedClaudeCodeBackup
} from './claude-monitor'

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
