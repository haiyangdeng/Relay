import { afterEach, expect, it, vi } from 'vitest'
import { corePresentationKey } from './core-presentation'
import { useSidebarStatus, type SidebarStatus } from './use-sidebar-status'

const fixture = vi.hoisted(() => ({
  effects: [] as (() => void | (() => void))[],
  setState: vi.fn(),
  publish: vi.fn()
}))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (value: unknown) => [value, fixture.setState],
  useRef: (value: unknown) => ({ current: value }),
  useCallback: (value: unknown) => value,
  useEffect: (effect: () => void | (() => void)) => fixture.effects.push(effect)
}))
vi.mock('swr', () => ({ mutate: fixture.publish }))

afterEach(() => {
  fixture.effects.length = 0
  fixture.setState.mockReset()
  fixture.publish.mockClear()
  vi.unstubAllGlobals()
})

it.each(['getRuntimeConfig', 'mihomoGroups', 'mihomoVersion'])(
  'recovers on the next sidebar refresh after a single %s failure and caches the complete result',
  async (failedChannel) => {
    const local = {
      owned: true,
      phase: 'running',
      traffic: 'listening',
      pending: false,
      uncertain: false,
      pid: 42,
      instanceId: 'local-session',
      configurationRevision: 'rev'
    }
    let fail = true
    const invoke = vi.fn(async (channel: string) => {
      if (fail && channel === failedChannel) throw new Error('temporary failure')
      if (channel === 'relayLocalProxyState') return local
      if (channel === 'relayRuntimeInfo') return { process: local, memory: 1024 }
      if (channel === 'getRuntimeConfig')
        return { dns: { enable: true }, sniffer: { enable: false }, rules: ['MATCH,DIRECT'] }
      if (channel === 'mihomoGroups') return []
      if (channel === 'mihomoVersion') return { version: 'fixture' }
      return undefined
    })
    vi.stubGlobal('window', { electron: { ipcRenderer: { invoke } } })
    let status: SidebarStatus = {}
    fixture.setState.mockImplementation((update: (prior: SidebarStatus) => SidebarStatus) => {
      status = update(status)
    })
    const sidebar = useSidebarStatus()
    await sidebar.refresh()
    expect(status.memory).toBe(1024)
    if (failedChannel === 'getRuntimeConfig') expect(status.dns).toBeUndefined()
    if (failedChannel === 'mihomoGroups') expect(status.groups).toBeUndefined()
    if (failedChannel === 'mihomoVersion') expect(status.version).toBeUndefined()
    fail = false
    await sidebar.refresh()
    expect(status).toMatchObject({
      dns: true,
      sniff: false,
      groups: 0,
      rules: 1,
      version: 'fixture'
    })
    await sidebar.refresh()
    expect(invoke.mock.calls.filter(([channel]) => channel === failedChannel)).toHaveLength(2)
  }
)

it('publishes both owners at startup and rereads them on TUN changes even off the TUN page', async () => {
  const events = new Map<string, () => void>()
  const local = { owned: false, phase: 'idle', pending: false, uncertain: false }
  let tun: {
    session: { owned: boolean; phase: string; traffic: string; sessionId?: string }
    httpPort?: number
  } = {
    session: { owned: false, phase: 'idle', traffic: 'inactive' },
    httpPort: undefined as number | undefined
  }
  const owner = {
    kind: 'tun-managed',
    instanceId: 'tun-session',
    profileId: 'p',
    mode: 'rule',
    configurationRevision: 'rev'
  }
  const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
    if (channel === 'relayLocalProxyState') return local
    if (channel === 'relayTunStatus') return tun
    if (channel === 'relayProxyPageOwner') return owner
    if (channel === 'mihomoGroups') return ['group']
    return undefined
  })
  vi.stubGlobal('window', {
    electron: {
      ipcRenderer: {
        invoke,
        on: (event: string, listener: () => void) => {
          events.set(event, listener)
          return () => events.delete(event)
        }
      }
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })
  useSidebarStatus()
  const cleanups = fixture.effects.map((effect) => effect())
  try {
    await vi.waitFor(() =>
      expect(fixture.publish).toHaveBeenLastCalledWith(
        corePresentationKey,
        { local, tun },
        { revalidate: false }
      )
    )
    const previousReads = invoke.mock.calls.filter(
      ([channel]) => channel === 'relayTunStatus'
    ).length
    tun = {
      session: { owned: true, phase: 'active', traffic: 'forwarding', sessionId: 'tun-session' },
      httpPort: 19234
    }
    const notify = events.get('relayTunUpdated')
    expect(notify).toBeTypeOf('function')
    notify?.()
    await vi.waitFor(() =>
      expect(fixture.publish).toHaveBeenLastCalledWith(
        corePresentationKey,
        { local, tun },
        { revalidate: false }
      )
    )
    expect(invoke).toHaveBeenCalledWith('mihomoGroups', false, owner)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'relayTunStatus')).toHaveLength(
      previousReads + 1
    )
  } finally {
    for (const cleanup of cleanups) if (cleanup) cleanup()
  }
})
