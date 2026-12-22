export const RELAY_OS_UPGRADE_CHANNELS = [
  'relayOsUpgradeState',
  'relayOsUpgradeDismiss',
  'relayOsUpgradeRecheck'
] as const

export const RELAY_OS_UPGRADE_EVENT_CHANNEL = 'relayOsUpgradeReport' as const

export type OsUpgradeCheckSeverity = 'ok' | 'warn' | 'error'

export interface OsUpgradeCheckItem {
  id: 'kernelVerifier' | 'edgePolicy' | 'claudeProtection'
  title: string
  severity: OsUpgradeCheckSeverity
  summary: string
  detail?: string
}

export interface OsUpgradeRecheckReport {
  previousOsVersion: string
  previousDarwinRelease: string
  currentOsVersion: string
  currentDarwinRelease: string
  checkedAt: string
  hasIssues: boolean
  dismissed: boolean
  items: OsUpgradeCheckItem[]
}
