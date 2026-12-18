import type { IconType } from 'react-icons'
import {
  IoArchiveOutline,
  IoCloudOutline,
  IoCodeSlashOutline,
  IoCubeOutline,
  IoDocumentTextOutline,
  IoExtensionPuzzleOutline,
  IoFlashOutline,
  IoGitBranchOutline,
  IoGlobeOutline,
  IoLaptopOutline,
  IoLayersOutline,
  IoLinkOutline,
  IoPieChartOutline,
  IoScanOutline,
  IoServerOutline,
  IoSettingsOutline,
  IoShieldCheckmarkOutline,
  IoSwapHorizontalOutline
} from 'react-icons/io5'
import type { RELAY_WORKSPACE_PANELS, RelayWorkspacePanel } from '@renderer/utils/relay-workspace'

type Group = (typeof RELAY_WORKSPACE_PANELS)[RelayWorkspacePanel]['group'] | 'proxies' | 'traffic'
type Accent = 'blue' | 'mint' | 'violet' | 'amber'
const icons: Record<Exclude<Group, 'overview'>, [IconType, Accent]> = {
  sysproxy: [IoGlobeOutline, 'blue'],
  profiles: [IoDocumentTextOutline, 'blue'],
  resources: [IoLayersOutline, 'mint'],
  rules: [IoGitBranchOutline, 'violet'],
  dns: [IoServerOutline, 'blue'],
  sniffer: [IoScanOutline, 'violet'],
  override: [IoExtensionPuzzleOutline, 'violet'],
  substore: [IoCloudOutline, 'blue'],
  tun: [IoCubeOutline, 'violet'],
  core: [IoFlashOutline, 'blue'],
  connections: [IoLinkOutline, 'mint'],
  logs: [IoDocumentTextOutline, 'violet'],
  network: [IoGlobeOutline, 'mint'],
  clients: [IoCodeSlashOutline, 'blue'],
  'desktop-login': [IoLaptopOutline, 'blue'],
  guard: [IoShieldCheckmarkOutline, 'mint'],
  settings: [IoSettingsOutline, 'violet'],
  backup: [IoArchiveOutline, 'amber'],
  proxies: [IoSwapHorizontalOutline, 'blue'],
  traffic: [IoPieChartOutline, 'mint']
}

export function RelayPageTitle({
  group,
  children
}: {
  group: Group
  children: React.ReactNode
}): React.JSX.Element {
  if (group === 'overview') return <>{children}</>
  const [Icon, accent] = icons[group]
  return (
    <span className="relay-page-title">
      <span aria-hidden="true" className="relay-page-icon" data-accent={accent}>
        <Icon />
      </span>
      <span className="truncate">{children}</span>
    </span>
  )
}
