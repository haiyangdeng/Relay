// User-initiated fixed-node exit IP & baseline drift checker for Claude.
//
// Strictly follows Relay's zero-unsolicited-network invariant: only invoked on
// explicit user click, connects ONLY via Relay's live owned dedicated HTTP
// listener (never falls back to direct internet), requires pinning confirmation
// to the exact user-reviewed IP address (`acceptBaselineIp`), and persists the
// per-route baseline privately (0600) without logging user IP addresses.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { isIP } from 'net'
import { join } from 'path'
import { probeEndpoints } from '../../../shared/relay/isolated-probes'
import type { ClaudeExitIpResult } from '../../../shared/relay/ai-clients'
import { requestOnce } from '../../resolve/plugin/http-client'
import { providerIP } from '../network-info/probe-ip'

interface ExitIpBaselineEntry {
  ip: string
  country?: string
  countryCode?: string
  organization?: string
  updatedAt: string
}

interface ExitIpBaselineStore {
  version: 1
  routes: Record<string, ExitIpBaselineEntry>
}

const MAX_STORED_ROUTES = 64
const BASELINE_FILE = 'claude-exit-ip-baseline.json'
const EXIT_IP_PROVIDERS = ['ip.sb', 'ipwho.is'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readBaselineStore(filePath: string): ExitIpBaselineStore {
  try {
    const stat = lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) {
      return { version: 1, routes: {} }
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.routes)) {
      return { version: 1, routes: {} }
    }
    const routes: Record<string, ExitIpBaselineEntry> = {}
    for (const [route, raw] of Object.entries(parsed.routes)) {
      if (Object.keys(routes).length >= MAX_STORED_ROUTES) break
      if (!isRecord(raw) || typeof raw.ip !== 'string' || !isIP(raw.ip)) continue
      if (typeof raw.updatedAt !== 'string' || !raw.updatedAt) continue
      routes[route] = {
        ip: raw.ip,
        ...(typeof raw.country === 'string' ? { country: raw.country } : {}),
        ...(typeof raw.countryCode === 'string' ? { countryCode: raw.countryCode } : {}),
        ...(typeof raw.organization === 'string' ? { organization: raw.organization } : {}),
        updatedAt: raw.updatedAt
      }
    }
    return { version: 1, routes }
  } catch {
    return { version: 1, routes: {} }
  }
}

function writeBaselineStore(stateRoot: string, filePath: string, store: ExitIpBaselineStore): void {
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 })
  const entries = Object.entries(store.routes)
  const boundedRoutes =
    entries.length <= MAX_STORED_ROUTES
      ? store.routes
      : Object.fromEntries(entries.slice(entries.length - MAX_STORED_ROUTES))
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tempPath, JSON.stringify({ version: 1, routes: boundedRoutes }, null, 2), {
    encoding: 'utf8',
    mode: 0o600
  })
  renameSync(tempPath, filePath)
}

export function createClaudeExitIpService(adapters: {
  stateRoot: string
  liveDedicated(): Promise<{ httpPort: number; socksPort?: number; route?: string } | undefined>
  request?: typeof requestOnce
  now?: () => Date
}) {
  const request = adapters.request ?? requestOnce
  const now = adapters.now ?? (() => new Date())
  const baselinePath = join(adapters.stateRoot, BASELINE_FILE)

  return {
    async check(options?: {
      acceptBaselineIp?: string
      acceptBaselineRoute?: string
    }): Promise<ClaudeExitIpResult> {
      let expectedAcceptIp: string | undefined
      let expectedAcceptRoute: string | undefined
      if (options?.acceptBaselineIp !== undefined || options?.acceptBaselineRoute !== undefined) {
        const trimmedIp = options.acceptBaselineIp?.trim() ?? ''
        const trimmedRoute = options.acceptBaselineRoute?.trim() ?? ''
        if (!trimmedIp || !isIP(trimmedIp)) {
          throw new Error('待确认的出口 IP 格式无效。')
        }
        if (!trimmedRoute) {
          throw new Error('确认出口基线必须指定对应的固定节点名称。')
        }
        expectedAcceptIp = trimmedIp
        expectedAcceptRoute = trimmedRoute
      }

      const live = await adapters.liveDedicated()
      if (!live?.httpPort || !Number.isInteger(live.httpPort) || live.httpPort < 1024) {
        throw new Error('Relay 固定节点专用 HTTP 监听未运行，拒绝在无代理保护下核验出口 IP。')
      }
      const nodeRoute = live.route?.trim() || `dedicated:${live.httpPort}`
      if (expectedAcceptRoute !== undefined && nodeRoute !== expectedAcceptRoute) {
        throw new Error(
          `当前固定节点为「${nodeRoute}」，与待确认基线的节点「${expectedAcceptRoute}」不一致；未更新基线，请重新核验。`
        )
      }
      let parsed: ReturnType<typeof providerIP> | undefined
      let usedProvider: 'ip.sb' | 'ipwho.is' = 'ip.sb'

      for (const provider of EXIT_IP_PROVIDERS) {
        try {
          const response = await request(probeEndpoints[provider], {
            method: 'GET',
            proxy: { host: '127.0.0.1', port: live.httpPort },
            timeout: 6000,
            maxBytes: 16384,
            headers: {
              Accept: 'application/json',
              'User-Agent': 'Relay-Exit-Check/1.0'
            }
          })
          if (response.status !== 200) continue
          const json = JSON.parse(response.body) as unknown
          if (provider === 'ipwho.is' && isRecord(json) && json.success === false) continue
          parsed = providerIP(provider, json)
          usedProvider = provider
          break
        } catch {
          // Try next provider over the same dedicated proxy; never fall back to direct.
        }
      }

      if (!parsed) {
        throw new Error('经由固定节点专用代理核验出口 IP 失败，请确认当前节点可正常连通。')
      }

      const after = await adapters.liveDedicated()
      const afterRoute = after ? after.route?.trim() || `dedicated:${after.httpPort}` : undefined
      if (!after || after.httpPort !== live.httpPort || afterRoute !== nodeRoute) {
        throw new Error('核验期间专用监听实例或固定节点已变化，请重新核验出口 IP。')
      }

      if (expectedAcceptRoute !== undefined && afterRoute !== expectedAcceptRoute) {
        throw new Error(
          `确认期间固定节点已切换为「${afterRoute}」（与待确认节点「${expectedAcceptRoute}」不一致），未更新基线，请重新核验。`
        )
      }

      if (expectedAcceptIp !== undefined && parsed.ip !== expectedAcceptIp) {
        throw new Error(
          `确认期间实时出口 IP 已变化为 ${parsed.ip}（与你刚才核对的 ${expectedAcceptIp} 不一致），未保存未确认的新基线，请重新核验。`
        )
      }

      const checkedAt = now().toISOString()
      const ipVersion: 4 | 6 = isIP(parsed.ip) === 6 ? 6 : 4
      const store = readBaselineStore(baselinePath)
      const previous = store.routes[nodeRoute]
      const entry: ExitIpBaselineEntry = {
        ip: parsed.ip,
        ...(parsed.country ? { country: parsed.country } : {}),
        ...(parsed.countryCode ? { countryCode: parsed.countryCode } : {}),
        ...(parsed.organization ? { organization: parsed.organization } : {}),
        updatedAt: checkedAt
      }

      let baselineStatus: ClaudeExitIpResult['baselineStatus']
      let baselineIp: string | undefined
      let baselineCountry: string | undefined
      let baselineUpdatedAt: string | undefined

      if (!previous) {
        store.routes[nodeRoute] = entry
        writeBaselineStore(adapters.stateRoot, baselinePath, store)
        baselineStatus = 'initialized'
        baselineIp = entry.ip
        baselineCountry = entry.country
        baselineUpdatedAt = entry.updatedAt
      } else if (previous.ip === parsed.ip) {
        baselineStatus = 'matched'
        baselineIp = previous.ip
        baselineCountry = previous.country
        baselineUpdatedAt = previous.updatedAt
      } else if (expectedAcceptIp === parsed.ip && expectedAcceptRoute === nodeRoute) {
        store.routes[nodeRoute] = entry
        writeBaselineStore(adapters.stateRoot, baselinePath, store)
        baselineStatus = 'matched'
        baselineIp = entry.ip
        baselineCountry = entry.country
        baselineUpdatedAt = entry.updatedAt
      } else {
        baselineStatus = 'changed'
        baselineIp = previous.ip
        baselineCountry = previous.country
        baselineUpdatedAt = previous.updatedAt
      }

      return {
        ip: parsed.ip,
        ipVersion,
        ...(parsed.country ? { country: parsed.country } : {}),
        ...(parsed.countryCode ? { countryCode: parsed.countryCode } : {}),
        ...(parsed.region ? { region: parsed.region } : {}),
        ...(parsed.city ? { city: parsed.city } : {}),
        ...(parsed.asn ? { asn: parsed.asn } : {}),
        ...(parsed.organization ? { organization: parsed.organization } : {}),
        provider: usedProvider,
        nodeRoute,
        proxyPort: live.httpPort,
        checkedAt,
        baselineStatus,
        ...(baselineIp ? { baselineIp } : {}),
        ...(baselineCountry ? { baselineCountry } : {}),
        ...(baselineUpdatedAt ? { baselineUpdatedAt } : {})
      }
    }
  }
}
