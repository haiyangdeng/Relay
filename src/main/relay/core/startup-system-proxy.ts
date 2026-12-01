import { systemProxyInboundPort } from '../../../shared/relay/system-proxy'
import type {
  SystemProxyReport,
  SystemProxySettings,
  SystemProxyPreparation,
  SystemProxyResult
} from '../../../shared/relay/system-proxy'
import type { LocalProxyState } from '../../../shared/relay/local-proxy'

export async function applyStartupSystemProxy(
  adapters: {
    enabled(): Promise<boolean>
    local(): LocalProxyState
    inspect(): Promise<SystemProxyReport>
    draft(): Promise<Omit<SystemProxySettings, 'serviceIDs' | 'port'>>
    prepare(input: SystemProxySettings): Promise<SystemProxyPreparation>
    execute(input: { evidenceId: string }): Promise<SystemProxyResult>
    cancel(input: { evidenceId: string }): void
  },
  current: () => void
): Promise<void> {
  if (!(await adapters.enabled())) return
  const local = adapters.local()
  const ready = (): boolean => {
    current()
    const live = adapters.local()
    return (
      !!local.instanceId &&
      !!local.httpPort &&
      live.instanceId === local.instanceId &&
      live.httpPort === local.httpPort &&
      live.owned &&
      !live.pending &&
      !live.uncertain &&
      live.phase === 'running' &&
      live.traffic === 'listening'
    )
  }
  const available = (report: SystemProxyReport): boolean =>
    ['inactive', 'restored'].includes(report.status) &&
    !report.recordID &&
    !report.services.some(
      (s) => s.enabled && (s.http || s.https || s.socks || s.pac || s.discovery !== false)
    )
  if (!ready()) return
  let observed = await adapters.inspect()
  if (!ready()) return
  let serviceIDs = observed.services.filter((s) => s.enabled).map((s) => s.id)
  for (let waitAttempt = 0; !serviceIDs.length && waitAttempt < 3; waitAttempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    if (!ready()) return
    observed = await adapters.inspect()
    if (!ready()) return
    serviceIDs = observed.services.filter((s) => s.enabled).map((s) => s.id)
  }
  if (!serviceIDs.length) return
  const draft = await adapters.draft()
  if (!ready() || !['127.0.0.1', 'localhost', '::1'].includes(draft.host)) return
  const port = systemProxyInboundPort(local.httpPort, local.ports?.mixed, draft)
  const cleanNetwork =
    available(observed) &&
    observed.currentProxyPorts?.length === 0 &&
    observed.currentPacURLHashes?.length === 0
  // Recover Relay's own stale record left by an unclean shutdown/reboot:
  // - PAC mode points to a dead ephemeral PAC port from the previous launch;
  // - manual mode points to a different port than the newly started core;
  // - detached Relay record can be safely retired before applying.
  const staleOwnedActive =
    !!observed.recordID &&
    observed.status === 'active' &&
    (draft.mode === 'pac' ||
      (observed.currentLoopbackProxyPorts !== undefined &&
        !observed.currentLoopbackProxyPorts.includes(port)))
  const retiringDetached = !!observed.recordID && observed.canRetireDetached === true
  if (!cleanNetwork && !staleOwnedActive && !retiringDetached) return
  const plan = await adapters.prepare({ ...draft, port, serviceIDs })
  const request = { evidenceId: plan.evidenceId }
  try {
    const planEligible = cleanNetwork
      ? available(plan.report) && plan.report.canApply
      : staleOwnedActive
        ? plan.report.status === 'active' && plan.report.canApply
        : plan.report.canRetireDetached === true
    if (
      !ready() ||
      plan.action !== 'apply' ||
      !planEligible ||
      plan.report.revision !== observed.revision
    )
      return
    if ((await adapters.execute(request)).status !== 'applied')
      throw new Error('启动时系统代理未能启用。')
  } finally {
    adapters.cancel(request)
  }
}
