import { useEffect, useState } from 'react'
import BasePage from '@renderer/components/base/base-page'
import { RelayPageTitle } from '@renderer/components/relay/page-title'
import { RelaySystemProxyPanel } from '@renderer/components/relay/system-proxy-panel'
import type { LocalProxyState } from '../../../shared/relay/local-proxy'
import './relay-workspace.css'

export default function RelaySystemProxyPage(): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [ports, setPorts] = useState<{ port?: number; mixedPort?: number }>({})
  useEffect(() => {
    let active = true
    const load = async (): Promise<void> => {
      try {
        const local = (await window.electron.ipcRenderer.invoke('relayLocalProxyState')) as
          LocalProxyState | undefined
        if (!active || !local) return
        setPorts({
          port: local.httpPort,
          mixedPort: local.ports?.mixed || undefined
        })
      } catch {
        // Leave fallback port when localProxy state is unavailable.
      }
    }
    void load()
    const unsub = window.electron.ipcRenderer.on('controledMihomoConfigUpdated', () => void load())
    return () => {
      active = false
      unsub()
    }
  }, [])
  return (
    <BasePage title={<RelayPageTitle group="sysproxy">系统代理</RelayPageTitle>}>
      <main className="relay-workspace">
        <RelaySystemProxyPanel busy={busy} onBusy={setBusy} defaultSettings={ports} />
      </main>
    </BasePage>
  )
}
