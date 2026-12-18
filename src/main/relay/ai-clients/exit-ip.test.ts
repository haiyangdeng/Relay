import { mkdtempSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClaudeExitIpService } from './exit-ip'

const createdDirs: string[] = []

function makeTempStateRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-exit-ip-test-'))
  createdDirs.push(dir)
  return dir
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('createClaudeExitIpService', () => {
  it('refuses to run when Relay dedicated HTTP listener is not live (never falls back to direct)', async () => {
    const request = vi.fn()
    const service = createClaudeExitIpService({
      stateRoot: makeTempStateRoot(),
      liveDedicated: async () => undefined,
      request
    })
    await expect(service.check()).rejects.toThrow('拒绝在无代理保护下核验出口 IP')
    expect(request).not.toHaveBeenCalled()
  })

  it('connects strictly through the dedicated proxy, initializes baseline privately (0600), detects drift, and supports explicit baseline update', async () => {
    const stateRoot = makeTempStateRoot()
    let currentIp = '203.0.113.10'
    let currentCountry = 'United States'
    let currentRoute = 'US-Fixed'
    const request = vi.fn(async (_url, opts) => {
      expect(opts.proxy).toEqual({ host: '127.0.0.1', port: 17891 })
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          ip: currentIp,
          country: currentCountry,
          country_code: 'US',
          region: 'California',
          city: 'San Jose',
          asn: 64512,
          asn_organization: 'Example Transit'
        })
      }
    })
    const service = createClaudeExitIpService({
      stateRoot,
      liveDedicated: async () => ({ httpPort: 17891, socksPort: 17890, route: currentRoute }),
      request,
      now: () => new Date('2026-12-17T03:00:00.000Z')
    })

    // First run initializes baseline
    const first = await service.check()
    expect(first.ip).toBe('203.0.113.10')
    expect(first.ipVersion).toBe(4)
    expect(first.provider).toBe('ip.sb')
    expect(first.nodeRoute).toBe('US-Fixed')
    expect(first.baselineStatus).toBe('initialized')
    const mode = statSync(join(stateRoot, 'claude-exit-ip-baseline.json')).mode & 0o777
    expect(mode).toBe(0o600)

    // Second run with same IP matches
    const second = await service.check()
    expect(second.baselineStatus).toBe('matched')
    expect(second.baselineIp).toBe('203.0.113.10')

    // Third run with changed IP reports drift without overwriting baseline
    currentIp = '198.51.100.77'
    currentCountry = 'Japan'
    const drifted = await service.check()
    expect(drifted.baselineStatus).toBe('changed')
    expect(drifted.ip).toBe('198.51.100.77')
    expect(drifted.baselineIp).toBe('203.0.113.10')
    expect(drifted.baselineCountry).toBe('United States')

    // Rejects baseline confirmation if live IP shifted again to an unreviewed IP
    currentIp = '198.51.100.99'
    await expect(
      service.check({ acceptBaselineIp: '198.51.100.77', acceptBaselineRoute: 'US-Fixed' })
    ).rejects.toThrow('未保存未确认的新基线')

    // Rejects baseline confirmation if node route switched to another node sharing the same exit IP
    currentIp = '198.51.100.77'
    currentRoute = 'JP-Alt'
    await expect(
      service.check({ acceptBaselineIp: '198.51.100.77', acceptBaselineRoute: 'US-Fixed' })
    ).rejects.toThrow('不一致；未更新基线')

    // Verify original baseline 203.0.113.10 for US-Fixed remained intact
    currentRoute = 'US-Fixed'
    currentIp = '203.0.113.10'
    expect((await service.check()).baselineStatus).toBe('matched')

    // Explicit acceptBaselineIp + acceptBaselineRoute matching live node & IP updates stored baseline
    currentIp = '198.51.100.77'
    const updated = await service.check({
      acceptBaselineIp: '198.51.100.77',
      acceptBaselineRoute: 'US-Fixed'
    })
    expect(updated.baselineStatus).toBe('matched')
    expect(updated.baselineIp).toBe('198.51.100.77')
  })

  it('falls back to ipwho.is over the SAME dedicated proxy when ip.sb fails', async () => {
    const request = vi.fn(async (url: string, opts) => {
      expect(opts.proxy).toEqual({ host: '127.0.0.1', port: 17891 })
      if (url.includes('ip.sb')) {
        throw new Error('upstream timeout')
      }
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          success: true,
          ip: '2001:db8::42',
          country: 'Singapore',
          country_code: 'SG',
          connection: { asn: 64513, org: 'SG Net' }
        })
      }
    })
    const service = createClaudeExitIpService({
      stateRoot: makeTempStateRoot(),
      liveDedicated: async () => ({ httpPort: 17891, route: 'SG-Fixed' }),
      request
    })
    const result = await service.check()
    expect(result.provider).toBe('ipwho.is')
    expect(result.ip).toBe('2001:db8::42')
    expect(result.ipVersion).toBe(6)
    expect(result.countryCode).toBe('SG')
  })
})
