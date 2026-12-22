// Local-only macOS upgrade detection and read-only environment re-check.
//
// Persists the last observed macOS ProductVersion + Darwin kernel release in
// `<stateRoot>/os-environment-stamp.json` (mode 0o600). Whenever macOS upgrades
// across launches, Relay runs a strictly local read-only verification pass
// (kernel pcblist_n compatibility, Edge forced proxy/hardening policies, and
// Claude background protection status) with ZERO outbound network requests.
import { existsSync } from 'fs'
import { chmod, readFile, rename, unlink, writeFile } from 'fs/promises'
import { release as osRelease } from 'os'
import { join } from 'path'
import {
  isClaudeProtectionAlert,
  type ClaudeProtectionAlertState
} from '../../../shared/relay/ai-clients'
import type { RelayEdgeInspection } from '../../../shared/relay/edge'
import type {
  OsUpgradeCheckItem,
  OsUpgradeRecheckReport
} from '../../../shared/relay/os-upgrade-check'

export const OS_ENVIRONMENT_STAMP_FILE = 'os-environment-stamp.json'

// Matches RelayChildListenerVerifier.swift and RelayTunOwnedChild.swift.
export const SUPPORTED_DARWIN_MAJORS = new Set([22, 23, 24, 25, 26, 27])

export interface OsEnvironmentStamp {
  version: 1
  productVersion: string
  darwinRelease: string
  checkedAt: string
}

export interface OsVersionInfo {
  productVersion: string
  darwinRelease: string
}

const SYSTEM_VERSION_PLIST = '/System/Library/CoreServices/SystemVersion.plist'

export function parseSystemVersionPlist(xml: string): string | undefined {
  const match = xml.match(
    /<key>\s*ProductVersion\s*<\/key>\s*<string>\s*([^<\s][^<]*?)\s*<\/string>/u
  )
  return match?.[1]?.trim() || undefined
}

export async function readLocalOsVersion(): Promise<OsVersionInfo> {
  const darwinRelease = osRelease()
  if (process.platform === 'darwin' && existsSync(SYSTEM_VERSION_PLIST)) {
    try {
      const xml = await readFile(SYSTEM_VERSION_PLIST, 'utf8')
      const productVersion = parseSystemVersionPlist(xml)
      if (productVersion) return { productVersion, darwinRelease }
    } catch {
      // Fall back to Darwin release if SystemVersion.plist cannot be read.
    }
  }
  return { productVersion: darwinRelease, darwinRelease }
}

export function isDarwinReleaseSupported(darwinRelease: string): boolean {
  const majorText = darwinRelease.split('.')[0]
  if (!majorText || !/^\d+$/u.test(majorText)) return false
  return SUPPORTED_DARWIN_MAJORS.has(Number(majorText))
}

function parseStamp(raw: string): OsEnvironmentStamp | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      typeof parsed.productVersion !== 'string' ||
      !parsed.productVersion.trim() ||
      typeof parsed.darwinRelease !== 'string' ||
      !parsed.darwinRelease.trim()
    ) {
      return null
    }
    return {
      version: 1,
      productVersion: parsed.productVersion.trim(),
      darwinRelease: parsed.darwinRelease.trim(),
      checkedAt: typeof parsed.checkedAt === 'string' ? parsed.checkedAt : ''
    }
  } catch {
    return null
  }
}

async function writeStampAtomic(stampPath: string, stamp: OsEnvironmentStamp): Promise<void> {
  const tempPath = `${stampPath}.tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(tempPath, `${JSON.stringify(stamp, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    await chmod(tempPath, 0o600)
    await rename(tempPath, stampPath)
  } catch (error) {
    await unlink(tempPath).catch(() => {})
    throw error
  }
}

export const EDGE_BASELINE_DISCLAIMERS: ReadonlySet<string> = new Set([
  '只检查当前用户可读到的已知 Edge 策略，不能排除云端、组织或其他来源的策略。',
  '打开前必须在设备管理和 edge://policy 人工核对；不会删除、覆盖或绕过组织管理。',
  '描述文件作用于当前用户全部 Edge 资料。安装后需自行完全退出并重开 Edge，再重新检测；助手不会关闭浏览器。',
  '基础策略匹配不代表运行中的 Edge 已加载、DNS/WebRTC 零泄漏或账号风险已验收。'
])

function evaluateEdgeItem(edge: RelayEdgeInspection): OsUpgradeCheckItem {
  if (!edge.edgeInstalled) {
    return {
      id: 'edgePolicy',
      title: 'Edge 强制代理策略',
      severity: 'ok',
      summary: '未检测到 Microsoft Edge，已跳过 Edge 描述文件核验。'
    }
  }
  const actionableWarnings = edge.warnings.filter((w) => !EDGE_BASELINE_DISCLAIMERS.has(w.trim()))
  if (edge.status === 'blocked') {
    return {
      id: 'edgePolicy',
      title: 'Edge 强制代理策略',
      severity: 'error',
      summary: 'Edge 强制代理策略存在冲突或未完全受管',
      detail:
        actionableWarnings.join('；') ||
        edge.warnings.join('；') ||
        '请前往「桌面登录」检查 Edge 策略并在设备管理中核对描述文件。'
    }
  }
  if (edge.status === 'needsInstall') {
    return {
      id: 'edgePolicy',
      title: 'Edge 强制代理策略',
      severity: 'warn',
      summary: '未检测到生效的 Edge 强制代理描述文件',
      detail: '如需使用 Edge 专用登录保护，请前往「桌面登录」检查并安装描述文件。'
    }
  }
  const conflictWarnings = actionableWarnings.filter(
    (w) =>
      (w.includes('QuicAllowed') || w.includes('BuiltInDnsClientEnabled')) &&
      w.includes('被强制启用')
  )
  if (conflictWarnings.length > 0) {
    return {
      id: 'edgePolicy',
      title: 'Edge 强制代理策略',
      severity: 'error',
      summary: 'Edge 防泄漏加固策略存在冲突（QUIC / 内置 DNS 被强制启用）',
      detail: conflictWarnings.join('；')
    }
  }
  const hardeningWarnings = actionableWarnings.filter(
    (w) => w.includes('QuicAllowed') || w.includes('BuiltInDnsClientEnabled')
  )
  if (hardeningWarnings.length > 0) {
    return {
      id: 'edgePolicy',
      title: 'Edge 强制代理策略',
      severity: 'warn',
      summary: 'Edge 核心强制代理有效，但缺少 QUIC / 内置 DNS 加固项',
      detail: hardeningWarnings.join('；')
    }
  }
  if (actionableWarnings.length > 0) {
    return {
      id: 'edgePolicy',
      title: 'Edge 强制代理策略',
      severity: 'warn',
      summary: 'Edge 强制代理策略有效，但存在待确认提示',
      detail: actionableWarnings.join('；')
    }
  }
  return {
    id: 'edgePolicy',
    title: 'Edge 强制代理策略',
    severity: 'ok',
    summary: 'Edge 强制代理及防泄漏加固策略完整生效。'
  }
}

function evaluateClaudeItem(alert: ClaudeProtectionAlertState | null): OsUpgradeCheckItem {
  if (!alert) {
    return {
      id: 'claudeProtection',
      title: 'Claude 防直连保护',
      severity: 'warn',
      summary: '本次复检未完成，Claude 保护状态待确认',
      detail:
        '后台保护监控当前处于暂停、休眠或尚未完成核验，未能取得实时结果；请点击「重新复检」或在「桌面登录」核对。'
    }
  }
  if (isClaudeProtectionAlert(alert)) {
    return {
      id: 'claudeProtection',
      title: 'Claude 防直连保护',
      severity: alert.status === 'socketLeak' || alert.status === 'unprotected' ? 'error' : 'warn',
      summary: alert.summary,
      detail: alert.detail || undefined
    }
  }
  return {
    id: 'claudeProtection',
    title: 'Claude 防直连保护',
    severity: 'ok',
    summary:
      alert.status === 'ok' ? alert.summary : '已检查，Claude 当前未运行，后台防直连监控正常。',
    detail: alert.detail || undefined
  }
}

export interface OsUpgradeCheckAdapters {
  stateRoot: string
  getOsVersion?: () => Promise<OsVersionInfo>
  inspectEdge: () => Promise<RelayEdgeInspection>
  checkClaudeProtection: () => Promise<ClaudeProtectionAlertState | null>
  publish?: (report: OsUpgradeRecheckReport | null) => void
  now?: () => string
}

export interface OsUpgradeCheckService {
  runOnStartup(): Promise<OsUpgradeRecheckReport | null>
  recheck(): Promise<OsUpgradeRecheckReport>
  state(): OsUpgradeRecheckReport | null
  dismiss(): OsUpgradeRecheckReport | null
  dispose(): void
}

export function createOsUpgradeCheckService(
  adapters: OsUpgradeCheckAdapters
): OsUpgradeCheckService {
  const stampPath = join(adapters.stateRoot, OS_ENVIRONMENT_STAMP_FILE)
  const getOsVersion = adapters.getOsVersion ?? readLocalOsVersion
  const now = adapters.now ?? (() => new Date().toISOString())
  let currentReport: OsUpgradeRecheckReport | null = null
  let disposed = false
  let inFlight: Promise<OsUpgradeRecheckReport> | undefined

  const buildReport = async (
    previous: OsVersionInfo,
    current: OsVersionInfo
  ): Promise<OsUpgradeRecheckReport> => {
    const items: OsUpgradeCheckItem[] = []
    if (process.platform === 'darwin') {
      const supported = isDarwinReleaseSupported(current.darwinRelease)
      items.push(
        supported
          ? {
              id: 'kernelVerifier',
              title: '系统内核监听校验',
              severity: 'ok',
              summary: `当前内核 Darwin ${current.darwinRelease} 已通过监听归属校验适配。`
            }
          : {
              id: 'kernelVerifier',
              title: '系统内核监听校验',
              severity: 'error',
              summary: `当前内核 Darwin ${current.darwinRelease} 超出已验证兼容范围`,
              detail:
                'TUN 与专用端口归属校验可能受影响，建议先检查端口归属状态并升级到最新适配版 Relay。'
            }
      )
    }

    try {
      const edge = await adapters.inspectEdge()
      items.push(evaluateEdgeItem(edge))
    } catch {
      items.push({
        id: 'edgePolicy',
        title: 'Edge 强制代理策略',
        severity: 'warn',
        summary: 'Edge 策略自动复检未完成',
        detail: '可前往「桌面登录」手动点击「检查 Edge 安装条件」确认。'
      })
    }

    try {
      const claude = await adapters.checkClaudeProtection()
      items.push(evaluateClaudeItem(claude))
    } catch {
      items.push({
        id: 'claudeProtection',
        title: 'Claude 防直连保护',
        severity: 'warn',
        summary: 'Claude 保护状态自动复检未完成',
        detail: '请前往「桌面登录」或「Claude 与 Codex」确认专用代理状态。'
      })
    }

    const checkedAt = now()
    const report: OsUpgradeRecheckReport = {
      previousOsVersion: previous.productVersion,
      previousDarwinRelease: previous.darwinRelease,
      currentOsVersion: current.productVersion,
      currentDarwinRelease: current.darwinRelease,
      checkedAt,
      hasIssues: items.some((item) => item.severity !== 'ok'),
      dismissed: false,
      items
    }
    return report
  }

  const persistStamp = async (info: OsVersionInfo, checkedAt: string): Promise<void> => {
    if (!existsSync(adapters.stateRoot)) return
    try {
      await writeStampAtomic(stampPath, {
        version: 1,
        productVersion: info.productVersion,
        darwinRelease: info.darwinRelease,
        checkedAt
      })
    } catch {
      // Never block app startup if stamp persistence fails.
    }
  }

  return {
    async runOnStartup(): Promise<OsUpgradeRecheckReport | null> {
      if (disposed) return null
      // Strictly avoid calling readFile when stamp does not yet exist so bare
      // startup and fresh installs stay zero-read and silent.
      if (!existsSync(stampPath)) {
        if (!existsSync(adapters.stateRoot)) return null
        const current = await getOsVersion()
        if (disposed) return null
        await persistStamp(current, now())
        return null
      }
      let previous: OsEnvironmentStamp | null = null
      try {
        previous = parseStamp(await readFile(stampPath, 'utf8'))
      } catch {
        return null
      }
      const current = await getOsVersion()
      if (disposed) return null
      if (!previous) {
        await persistStamp(current, now())
        return null
      }
      if (
        previous.productVersion === current.productVersion &&
        previous.darwinRelease === current.darwinRelease
      ) {
        return null
      }
      const report = await buildReport(
        { productVersion: previous.productVersion, darwinRelease: previous.darwinRelease },
        current
      )
      if (disposed) return null
      await persistStamp(current, report.checkedAt)
      currentReport = report
      adapters.publish?.(report)
      return report
    },
    async recheck(): Promise<OsUpgradeRecheckReport> {
      if (disposed) throw new Error('系统环境复检已结束。')
      if (inFlight) return inFlight
      inFlight = (async () => {
        const current = await getOsVersion()
        const previous: OsVersionInfo = currentReport
          ? {
              productVersion: currentReport.previousOsVersion,
              darwinRelease: currentReport.previousDarwinRelease
            }
          : current
        const report = await buildReport(previous, current)
        if (!disposed) {
          await persistStamp(current, report.checkedAt)
          currentReport = report
          adapters.publish?.(report)
        }
        return report
      })().finally(() => {
        inFlight = undefined
      })
      return inFlight
    },
    state(): OsUpgradeRecheckReport | null {
      return currentReport ? structuredClone(currentReport) : null
    },
    dismiss(): OsUpgradeRecheckReport | null {
      if (disposed || !currentReport) return null
      currentReport = { ...currentReport, dismissed: true }
      adapters.publish?.(currentReport)
      return structuredClone(currentReport)
    },
    dispose(): void {
      disposed = true
      currentReport = null
    }
  }
}
