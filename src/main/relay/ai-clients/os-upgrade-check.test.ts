import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeProtectionAlertState } from '../../../shared/relay/ai-clients'
import type { RelayEdgeInspection } from '../../../shared/relay/edge'
import {
  createOsUpgradeCheckService,
  EDGE_BASELINE_DISCLAIMERS,
  isDarwinReleaseSupported,
  OS_ENVIRONMENT_STAMP_FILE,
  parseSystemVersionPlist
} from './os-upgrade-check'

function makeEdge(overrides: Partial<RelayEdgeInspection> = {}): RelayEdgeInspection {
  return {
    version: 1,
    readOnly: true,
    runtimeVerified: false,
    policySource: 'unconfirmed',
    manualReviewRequired: true,
    edgeInstalled: true,
    policies: [
      { key: 'DnsOverHttpsMode', forced: true, matches: true, valid: true },
      { key: 'NetworkPredictionOptions', forced: true, matches: true, valid: true },
      { key: 'ProxySettings', forced: true, matches: true, valid: true },
      { key: 'WebRtcLocalhostIpHandling', forced: true, matches: true, valid: true }
    ],
    reviewKeys: [],
    status: 'configured',
    canOpenProfile: false,
    revision: 'a'.repeat(64),
    warnings: [...EDGE_BASELINE_DISCLAIMERS],
    ...overrides
  }
}

function makeClaudeAlert(
  overrides: Partial<ClaudeProtectionAlertState> = {}
): ClaudeProtectionAlertState {
  return {
    status: 'ok',
    summary: 'Claude 防直连保护正常',
    detail: '已锁定 http://127.0.0.1:17891，进程树 3 个进程、0 条外网直连。',
    runningProxyServer: 'http://127.0.0.1:17891',
    expectedProxyServer: 'http://127.0.0.1:17891',
    directExternalTcp: 0,
    directExternalUdp: 0,
    directExternalIpv6: 0,
    canRelaunch: false,
    checkedAt: '2026-12-22T01:00:00.000Z',
    ...overrides
  }
}

const tempDirs: string[] = []

function makeTempStateRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-os-upgrade-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('os-upgrade-check', () => {
  it('parses macOS SystemVersion.plist XML and validates supported Darwin majors', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>ProductBuildVersion</key>
  <string>26C91</string>
  <key>ProductVersion</key>
  <string>27.3.1</string>
</dict>
</plist>`
    expect(parseSystemVersionPlist(xml)).toBe('27.3.1')
    expect(isDarwinReleaseSupported('22.6.0')).toBe(true)
    expect(isDarwinReleaseSupported('25.2.0')).toBe(true)
    expect(isDarwinReleaseSupported('26.1.0')).toBe(true)
    expect(isDarwinReleaseSupported('27.3.0')).toBe(true)
    expect(isDarwinReleaseSupported('28.0.0')).toBe(false)
    expect(isDarwinReleaseSupported('21.6.0')).toBe(false)
  })

  it('silently records initial stamp on first run without triggering Edge or Claude checks', async () => {
    const stateRoot = makeTempStateRoot()
    const inspectEdge = vi.fn(async () => makeEdge())
    const checkClaudeProtection = vi.fn(async () => makeClaudeAlert())
    const publish = vi.fn()
    const svc = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge,
      checkClaudeProtection,
      publish,
      now: () => '2026-12-22T02:00:00.000Z'
    })

    const report = await svc.runOnStartup()
    expect(report).toBeNull()
    expect(inspectEdge).not.toHaveBeenCalled()
    expect(checkClaudeProtection).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()

    const stampPath = join(stateRoot, OS_ENVIRONMENT_STAMP_FILE)
    expect(statSync(stampPath).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(stampPath, 'utf8'))).toEqual({
      version: 1,
      productVersion: '27.3.1',
      darwinRelease: '27.3.0',
      checkedAt: '2026-12-22T02:00:00.000Z'
    })
  })

  it('skips re-check when OS version and Darwin release are unchanged', async () => {
    const stateRoot = makeTempStateRoot()
    writeFileSync(
      join(stateRoot, OS_ENVIRONMENT_STAMP_FILE),
      JSON.stringify({
        version: 1,
        productVersion: '27.3.1',
        darwinRelease: '27.3.0',
        checkedAt: '2026-12-21T00:00:00.000Z'
      })
    )
    const inspectEdge = vi.fn(async () => makeEdge())
    const checkClaudeProtection = vi.fn(async () => makeClaudeAlert())
    const svc = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge,
      checkClaudeProtection
    })

    expect(await svc.runOnStartup()).toBeNull()
    expect(inspectEdge).not.toHaveBeenCalled()
    expect(checkClaudeProtection).not.toHaveBeenCalled()
  })

  it('runs local read-only re-check after macOS upgrade and flags Edge hardening gaps and Claude alerts', async () => {
    const stateRoot = makeTempStateRoot()
    writeFileSync(
      join(stateRoot, OS_ENVIRONMENT_STAMP_FILE),
      JSON.stringify({
        version: 1,
        productVersion: '26.6.2',
        darwinRelease: '25.6.0',
        checkedAt: '2026-12-20T00:00:00.000Z'
      })
    )
    const publish = vi.fn()
    const svc = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge: async () =>
        makeEdge({
          warnings: [
            '当前已生效的 Edge 描述文件未包含全部加固项（QuicAllowed=false、BuiltInDnsClientEnabled=false）；如需进一步加固，可在设备管理移除旧描述文件后重新安装新版。'
          ]
        }),
      checkClaudeProtection: async () =>
        makeClaudeAlert({
          status: 'unprotected',
          summary: 'Claude 未经 Relay 保护启动',
          detail: '检测到 Claude 可能从 Dock 启动。',
          canRelaunch: true
        }),
      publish,
      now: () => '2026-12-22T03:00:00.000Z'
    })

    const report = await svc.runOnStartup()
    expect(report).not.toBeNull()
    expect(report?.previousOsVersion).toBe('26.6.2')
    expect(report?.currentOsVersion).toBe('27.3.1')
    expect(report?.hasIssues).toBe(true)
    expect(report?.dismissed).toBe(false)

    const kernelItem = report?.items.find((i) => i.id === 'kernelVerifier')
    if (process.platform === 'darwin') {
      expect(kernelItem?.severity).toBe('ok')
    }
    const edgeItem = report?.items.find((i) => i.id === 'edgePolicy')
    expect(edgeItem?.severity).toBe('warn')
    expect(edgeItem?.summary).toContain('QUIC')
    expect(edgeItem?.detail).toContain('QuicAllowed=false')

    const claudeItem = report?.items.find((i) => i.id === 'claudeProtection')
    expect(claudeItem?.severity).toBe('error')
    expect(claudeItem?.summary).toBe('Claude 未经 Relay 保护启动')
    expect(publish).toHaveBeenCalledWith(report)

    // Stamp must be updated to 27.3.1 so the next launch stays quiet.
    const saved = JSON.parse(readFileSync(join(stateRoot, OS_ENVIRONMENT_STAMP_FILE), 'utf8'))
    expect(saved.productVersion).toBe('27.3.1')
    expect(saved.darwinRelease).toBe('27.3.0')

    // Dismissing marks dismissed=true and publishes.
    const dismissed = svc.dismiss()
    expect(dismissed?.dismissed).toBe(true)
    expect(svc.state()?.dismissed).toBe(true)
  })

  it('flags unsupported future Darwin kernel versions as an error during upgrade re-check', async () => {
    const stateRoot = makeTempStateRoot()
    writeFileSync(
      join(stateRoot, OS_ENVIRONMENT_STAMP_FILE),
      JSON.stringify({
        version: 1,
        productVersion: '27.3.1',
        darwinRelease: '27.3.0',
        checkedAt: '2026-12-22T00:00:00.000Z'
      })
    )
    const svc = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '28.0.0', darwinRelease: '28.0.0' }),
      inspectEdge: async () => makeEdge(),
      checkClaudeProtection: async () => makeClaudeAlert()
    })

    const report = await svc.runOnStartup()
    expect(report).not.toBeNull()
    if (process.platform === 'darwin') {
      const kernelItem = report?.items.find((i) => i.id === 'kernelVerifier')
      expect(kernelItem?.severity).toBe('error')
      expect(report?.hasIssues).toBe(true)
    }
  })

  it('treats healthy 6-key Edge policy with the 4 baseline disclaimers as ok without false warning', async () => {
    const stateRoot = makeTempStateRoot()
    writeFileSync(
      join(stateRoot, OS_ENVIRONMENT_STAMP_FILE),
      JSON.stringify({
        version: 1,
        productVersion: '26.6.2',
        darwinRelease: '25.6.0',
        checkedAt: '2026-12-20T00:00:00.000Z'
      })
    )
    const svc = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge: async () => makeEdge(),
      checkClaudeProtection: async () => makeClaudeAlert()
    })

    const report = await svc.runOnStartup()
    expect(report).not.toBeNull()
    const edgeItem = report?.items.find((i) => i.id === 'edgePolicy')
    expect(edgeItem?.severity).toBe('ok')
    expect(edgeItem?.summary).toContain('完整生效')
    expect(report?.hasIssues).toBe(false)
  })

  it('reports Edge hardening missing alongside baseline disclaimers as warn and forced-enabled conflict as error', async () => {
    const stateRoot = makeTempStateRoot()
    writeFileSync(
      join(stateRoot, OS_ENVIRONMENT_STAMP_FILE),
      JSON.stringify({
        version: 1,
        productVersion: '26.6.2',
        darwinRelease: '25.6.0',
        checkedAt: '2026-12-20T00:00:00.000Z'
      })
    )
    const svcMissing = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge: async () =>
        makeEdge({
          warnings: [
            ...EDGE_BASELINE_DISCLAIMERS,
            '当前已生效的 Edge 描述文件未包含全部加固项（QuicAllowed=false、BuiltInDnsClientEnabled=false）；如需进一步加固，可在设备管理移除旧描述文件后重新安装新版。'
          ]
        }),
      checkClaudeProtection: async () => makeClaudeAlert()
    })
    const missingReport = await svcMissing.runOnStartup()
    expect(missingReport?.items.find((i) => i.id === 'edgePolicy')?.severity).toBe('warn')

    const svcConflict = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge: async () =>
        makeEdge({
          warnings: [
            ...EDGE_BASELINE_DISCLAIMERS,
            '检测到 Edge 策略 QuicAllowed 被强制启用，可能导致 HTTP/3 QUIC 绕过常规 TCP 代理，请核对策略来源。'
          ]
        }),
      checkClaudeProtection: async () => makeClaudeAlert()
    })
    const conflictReport = await svcConflict.recheck()
    const conflictItem = conflictReport.items.find((i) => i.id === 'edgePolicy')
    expect(conflictItem?.severity).toBe('error')
    expect(conflictItem?.summary).toContain('冲突')
  })

  it('fails closed when Claude protection check returns null instead of reporting ok', async () => {
    const stateRoot = makeTempStateRoot()
    writeFileSync(
      join(stateRoot, OS_ENVIRONMENT_STAMP_FILE),
      JSON.stringify({
        version: 1,
        productVersion: '26.6.2',
        darwinRelease: '25.6.0',
        checkedAt: '2026-12-20T00:00:00.000Z'
      })
    )
    const svc = createOsUpgradeCheckService({
      stateRoot,
      getOsVersion: async () => ({ productVersion: '27.3.1', darwinRelease: '27.3.0' }),
      inspectEdge: async () => makeEdge(),
      checkClaudeProtection: async () => null
    })

    const report = await svc.runOnStartup()
    expect(report).not.toBeNull()
    const claudeItem = report?.items.find((i) => i.id === 'claudeProtection')
    expect(claudeItem?.severity).toBe('warn')
    expect(claudeItem?.summary).toContain('未完成')
    expect(report?.hasIssues).toBe(true)
  })
})
