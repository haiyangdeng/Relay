import type { ReactNode } from 'react'
import { IoChevronBack, IoChevronDown } from 'react-icons/io5'
import { Link } from 'react-router-dom'
import {
  RELAY_WORKSPACE_PANELS,
  relayWorkspaceLink,
  type RelayWorkspacePanel
} from '@renderer/utils/relay-workspace'

// Keep drafts and in-flight operations mounted while only the selected module
// participates in layout, focus navigation and the accessibility tree.
export function RelayWorkspaceSection({
  panels,
  active,
  children
}: {
  panels: readonly RelayWorkspacePanel[]
  active: RelayWorkspacePanel
  children: ReactNode
}): React.JSX.Element {
  return (
    <div data-relay-panel={panels.join(' ')} hidden={!panels.includes(active)}>
      {children}
    </div>
  )
}

export function RelayWorkspaceTabs({
  active
}: {
  active: RelayWorkspacePanel
}): React.JSX.Element | null {
  const group = RELAY_WORKSPACE_PANELS[active].group
  const siblings = (Object.keys(RELAY_WORKSPACE_PANELS) as RelayWorkspacePanel[]).filter(
    (panel) => RELAY_WORKSPACE_PANELS[panel].group === group
  )
  if (siblings.length < 2) return null
  const primary = siblings[0]
  return (
    <nav className="relay-module-tabs app-nodrag" aria-label="当前模块页面">
      {active !== primary && (
        <Link to={relayWorkspaceLink(primary)}>
          <IoChevronBack aria-hidden="true" />
          返回{RELAY_WORKSPACE_PANELS[primary].title}
        </Link>
      )}
      <details
        className="relay-module-more"
        key={active}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) currentTarget.open = false
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || (!event.currentTarget.open && !event.repeat)) return
          // Keep this press, including key repeats, away from the window-close shortcut.
          event.stopPropagation()
          event.preventDefault()
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }}
      >
        <summary>
          更多功能
          <IoChevronDown aria-hidden="true" />
        </summary>
        <div role="group" aria-label="更多模块页面">
          {siblings
            .filter((panel) => panel !== active)
            .map((panel) => (
              <Link
                key={panel}
                to={relayWorkspaceLink(panel)}
                aria-current={active === panel ? 'page' : undefined}
              >
                {RELAY_WORKSPACE_PANELS[panel].title}
              </Link>
            ))}
        </div>
      </details>
    </nav>
  )
}
