import { describe, expect, it, vi } from 'vitest'
import type { OwnedCoreObservation } from '../../../shared/relay/lifecycle'
import { captureExitedProxyRecovery, createCoreLifecycle } from './lifecycle'

function fixture(captureAwakeRecovery?: () => () => Promise<boolean>) {
  const adapters = {
    invalidate: vi.fn(),
    pauseScheduling: vi.fn(async () => {}),
    resumeScheduling: vi.fn(),
    observeCore: vi.fn(async (): Promise<OwnedCoreObservation> => 'none'),
    observeProxy: vi.fn(async (): Promise<OwnedCoreObservation> => 'running'),
    proxyInstanceId: vi.fn((): string | undefined => 'A'),
    captureAwakeRecovery,
    onAwakeHealthy: vi.fn(async (_sameInstance: boolean) => {}),
    notify: vi.fn()
  }
  return { adapters, manager: createCoreLifecycle(adapters) }
}
describe('Recovery of an exited ordinary proxy', () => {
  const exited = {
    instanceId: 'A',
    lifetime: 'main',
    phase: 'failed',
    owned: true,
    pending: false,
    uncertain: false,
    traffic: 'inactive'
  } as const
  it.each([
    { ...exited, instanceId: 'B', phase: 'running', traffic: 'listening' },
    { ...exited, instanceId: 'B' },
    { ...exited, instanceId: undefined, owned: false, phase: 'idle' },
    { ...exited, lifetime: 'persistent' },
    { ...exited, uncertain: true },
    { ...exited, pending: true },
    { ...exited, traffic: 'unconfirmed' }
  ] as const)('discards stale or unsafe delayed recovery for %o', async (after) => {
    vi.useFakeTimers()
    try {
      let state: typeof exited | typeof after = exited
      const proxy = { state: () => state, whenIdle: async () => {} }
      const restart = vi.fn(async () => true)
      setTimeout(
        captureExitedProxyRecovery(proxy, () => true, restart),
        1500
      )
      state = after
      await vi.advanceTimersByTimeAsync(1500)
      expect(restart).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
  it('checks the owner and recovery permission again after awaiting ongoing work', async () => {
    let allowed = true
    let instanceId = 'A'
    const proxy = {
      state: () => ({ ...exited, instanceId }),
      whenIdle: vi.fn(async () => {})
    }
    const restart = vi.fn(async () => true)
    const capture = () => captureExitedProxyRecovery(proxy, () => allowed, restart)
    proxy.whenIdle.mockImplementationOnce(async () => {
      instanceId = 'B'
    })
    expect(await capture()()).toBe(false)
    proxy.whenIdle.mockImplementationOnce(async () => {
      allowed = false
    })
    expect(await capture()()).toBe(false)
    expect(restart).not.toHaveBeenCalled()
  })
  it('rechecks a transient wake timeout and resumes the healthy proxy without stopping it', async () => {
    const restart = vi.fn(async () => true)
    const f = fixture(() => restart)
    f.adapters.observeProxy.mockRejectedValueOnce(new Error('rules timed out'))
    await f.manager.suspend()
    await f.manager.resume()
    expect(f.adapters.observeProxy).toHaveBeenCalledTimes(2)
    expect(restart).not.toHaveBeenCalled()
    expect(f.adapters.onAwakeHealthy).toHaveBeenCalledExactlyOnceWith(true)
    expect(f.adapters.resumeScheduling).toHaveBeenCalledOnce()
  })
  it('refreshes status without flushing connections of a replacement seen on the wake retry', async () => {
    const restart = vi.fn(async () => true)
    const f = fixture(() => restart)
    f.adapters.observeProxy.mockImplementationOnce(async () => {
      f.adapters.proxyInstanceId.mockReturnValue('B')
      throw new Error('owner changed')
    })
    await f.manager.suspend()
    await f.manager.resume()
    expect(f.adapters.observeProxy).toHaveBeenCalledTimes(2)
    expect(restart).not.toHaveBeenCalled()
    expect(f.adapters.onAwakeHealthy).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.adapters.resumeScheduling).toHaveBeenCalledOnce()
  })
  it('keeps the original pre-sleep identity when sleep notifications repeat', async () => {
    const f = fixture()
    await f.manager.suspend()
    f.adapters.proxyInstanceId.mockReturnValue('B')
    await f.manager.suspend()
    await f.manager.resume()
    expect(f.adapters.onAwakeHealthy).toHaveBeenCalledExactlyOnceWith(false)
  })
  it('keeps an unconfirmed owner after a second failed wake probe', async () => {
    const restart = vi.fn(async () => true)
    const f = fixture(() => restart)
    f.adapters.observeProxy.mockRejectedValue(new Error('private API unavailable'))
    await f.manager.suspend()
    await f.manager.resume()
    expect(f.manager.state()).toMatchObject({ phase: 'attention', localProxy: 'unconfirmed' })
    expect(f.adapters.observeProxy).toHaveBeenCalledTimes(2)
    expect(restart).not.toHaveBeenCalled()
    expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
  })
  it('still recovers a confirmed ordinary proxy exit on wake', async () => {
    let instanceId = 'A'
    const proxy = { state: () => ({ ...exited, instanceId }), whenIdle: async () => {} }
    const restart = vi.fn(async (_instanceId: string) => {
      instanceId = 'B'
      return true
    })
    const f = fixture(() => captureExitedProxyRecovery(proxy, () => true, restart))
    f.adapters.proxyInstanceId.mockImplementation(() => instanceId)
    f.adapters.observeProxy.mockResolvedValue('unexpectedExit')
    await f.manager.suspend()
    await f.manager.resume()
    expect(restart).toHaveBeenCalledExactlyOnceWith('A')
    expect(f.adapters.onAwakeHealthy).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.manager.state()).toMatchObject({ phase: 'awake', localProxy: 'running' })
    expect(f.adapters.resumeScheduling).toHaveBeenCalledOnce()
  })
})
describe('Owned power lifecycle with observation-only resume', () => {
  it('pauses live scheduling before a manual failed recheck instead of merely reporting it paused', async () => {
    const f = fixture()
    f.adapters.observeProxy.mockImplementationOnce(async () => {
      expect(f.adapters.pauseScheduling).toHaveBeenCalledOnce()
      return 'unexpectedExit'
    })
    await f.manager.recheck()
    expect(f.manager.state().phase).toBe('attention')
    expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
  })
  it('allows an explicit fresh recheck after attention without replaying or restarting a core', async () => {
    const f = fixture()
    f.adapters.observeProxy.mockResolvedValueOnce('unconfirmed')
    await f.manager.suspend()
    await f.manager.resume()
    expect(f.manager.state().phase).toBe('attention')
    expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
    await f.manager.recheck()
    expect(f.manager.state()).toMatchObject({
      phase: 'awake',
      observed: true,
      localProxy: 'running',
      automaticRestartEnabled: false
    })
    expect(f.adapters.resumeScheduling).toHaveBeenCalledOnce()
  })
  it('performs no startup IO and resumes only after paused scheduling and private observations complete', async () => {
    const f = fixture()
    expect(f.adapters.observeCore).not.toHaveBeenCalled()
    expect(f.adapters.pauseScheduling).not.toHaveBeenCalled()
    await f.manager.suspend()
    expect(f.adapters.invalidate).toHaveBeenCalledOnce()
    expect(f.manager.state().phase).toBe('asleep')
    await f.manager.resume()
    expect(f.manager.state()).toMatchObject({
      phase: 'awake',
      localProxy: 'running',
      core: 'none',
      automaticRestartEnabled: false
    })
    expect(f.adapters.observeCore).toHaveBeenCalledOnce()
    expect(f.adapters.observeProxy).toHaveBeenCalledOnce()
    expect(f.adapters.resumeScheduling).toHaveBeenCalledOnce()
  })
  it.each(['unexpectedExit', 'unconfirmed'] as const)(
    'keeps scheduling paused for %s without changing core ownership or restarting',
    async (status) => {
      const f = fixture()
      f.adapters.observeProxy.mockResolvedValue(status)
      await f.manager.suspend()
      await f.manager.resume()
      expect(f.manager.state()).toMatchObject({
        phase: 'attention',
        localProxy: status,
        automaticRestartEnabled: false
      })
      expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
    }
  )
  it('drops a previous wake observation after a newer sleep and does not restart scheduling', async () => {
    const f = fixture()
    let observed: (value: OwnedCoreObservation) => void = () => {}
    f.adapters.observeProxy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          observed = resolve
        })
    )
    await f.manager.suspend()
    const waking = f.manager.resume()
    await vi.waitFor(() => expect(f.adapters.observeProxy).toHaveBeenCalledOnce())
    const sleeping = f.manager.suspend()
    observed('running')
    await waking
    await sleeping
    expect(f.manager.state().phase).toBe('asleep')
    expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
    await f.manager.resume()
    expect(f.manager.state().phase).toBe('awake')
    expect(f.adapters.resumeScheduling).toHaveBeenCalledOnce()
  })
  it('serializes duplicate notifications, handles failed private reads, and cannot revive work after close', async () => {
    const f = fixture()
    f.adapters.observeCore.mockRejectedValue(new Error('private API unavailable'))
    await f.manager.suspend()
    await Promise.all([f.manager.resume(), f.manager.resume()])
    expect(f.adapters.observeProxy).toHaveBeenCalledOnce()
    expect(f.manager.state().core).toBe('unconfirmed')
    await f.manager.close()
    await f.manager.suspend()
    await f.manager.resume()
    expect(f.adapters.observeCore).toHaveBeenCalledOnce()
    expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
  })
})

describe('Cancelled final quit resumes observation without renewing scheduling', () => {
  it('allows a fresh explicit recheck after close without auto observing, restarting or scheduling', async () => {
    const f = fixture()
    await f.manager.recheck()
    await f.manager.close()
    f.adapters.observeCore.mockClear()
    f.adapters.observeProxy.mockClear()
    f.adapters.resumeScheduling.mockClear()
    f.manager.cancelClose()
    expect(f.manager.state().observed).toBe(false)
    expect(f.adapters.observeCore).not.toHaveBeenCalled()
    expect(f.adapters.resumeScheduling).not.toHaveBeenCalled()
    await f.manager.recheck()
    expect(f.adapters.observeCore).toHaveBeenCalledOnce()
    expect(f.adapters.observeProxy).toHaveBeenCalledOnce()
    expect(f.manager.state().observed).toBe(true)
  })
})

it('does not leave a cancelled close stuck in the checking state', async () => {
  const f = fixture()
  let finish: (value: OwnedCoreObservation) => void = () => {
    throw new Error('barrier not started')
  }
  f.adapters.observeCore.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const checking = f.manager.recheck()
  await vi.waitFor(() => expect(f.adapters.observeCore).toHaveBeenCalledOnce())
  const closing = f.manager.close()
  finish('none')
  await Promise.all([checking, closing])
  f.manager.cancelClose()
  expect(f.manager.state()).toMatchObject({ phase: 'attention', observed: false })
  await f.manager.recheck()
  expect(f.manager.state()).toMatchObject({ phase: 'awake', observed: true })
})
