import type { CoreLifecycleState, OwnedCoreObservation } from '../../../shared/relay/lifecycle'
import type { LocalProxyState } from '../../../shared/relay/local-proxy'

// Bind recovery before the delay or wake probes. The original process may have
// been cleaned up or replaced by the time the proxy service becomes idle.
export function captureExitedProxyRecovery(
  proxy: {
    state(): Pick<
      LocalProxyState,
      'instanceId' | 'owned' | 'lifetime' | 'phase' | 'traffic' | 'pending' | 'uncertain'
    >
    whenIdle(): Promise<void>
  },
  allowed: () => boolean,
  restart: (instanceId: string) => Promise<boolean>
): () => Promise<boolean> {
  const { instanceId } = proxy.state()
  return async () => {
    if (!instanceId || !allowed()) return false
    await proxy.whenIdle()
    const state = proxy.state()
    if (
      !allowed() ||
      state.instanceId !== instanceId ||
      !state.owned ||
      state.lifetime !== 'main' ||
      state.pending ||
      state.uncertain ||
      state.phase !== 'failed' ||
      state.traffic !== 'inactive'
    )
      return false
    return restart(instanceId)
  }
}

export function createCoreLifecycle(adapters: {
  invalidate(): void
  pauseScheduling(): Promise<void>
  resumeScheduling(): void
  observeCore(): Promise<OwnedCoreObservation>
  observeProxy(): Promise<OwnedCoreObservation>
  proxyInstanceId?(): string | undefined
  settleAfterResume?(): Promise<void>
  onAwakeHealthy?(sameInstance: boolean): Promise<void>
  captureAwakeRecovery?(): () => Promise<boolean>
  notify(): void
}) {
  let state: CoreLifecycleState = {
    phase: 'awake',
    generation: 0,
    core: 'none',
    localProxy: 'none',
    automaticRestartEnabled: false,
    observed: false,
    warnings: []
  }
  let tail: Promise<void> = Promise.resolve(),
    closed = false
  let suspendedInstanceId: string | undefined
  const snapshot = (): CoreLifecycleState => structuredClone(state)
  const publish = (): void => {
    adapters.notify()
  }
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    tail = tail.then(operation, operation).catch(() => {
      if (!closed) {
        state = {
          ...state,
          phase: 'attention',
          warnings: ['唤醒后未能确认核心状态，请重新复核。未切换直连。']
        }
        publish()
      }
    })
    return tail
  }
  const verify = (fromResume = false): Promise<void> => {
    const generation = ++state.generation
    state = {
      ...state,
      phase: 'checking',
      observed: false,
      warnings: ['正在复核本次持有的核心与私有接口。']
    }
    publish()
    return enqueue(async () => {
      if (closed || state.generation !== generation) return
      await adapters.pauseScheduling()
      if (closed || state.generation !== generation) return
      if (fromResume && adapters.settleAfterResume) {
        await adapters.settleAfterResume()
        if (closed || state.generation !== generation) return
      }
      const recover = fromResume ? adapters.captureAwakeRecovery?.() : undefined
      const observations = await Promise.allSettled([
        adapters.observeCore(),
        adapters.observeProxy()
      ])
      if (closed || state.generation !== generation) return
      const values = observations.map<OwnedCoreObservation>((result) =>
        result.status === 'fulfilled' ? result.value : 'unconfirmed'
      )
      // A temporary private API read failure is not evidence of a process exit.
      if (recover && values[1] === 'unconfirmed') {
        values[1] = await adapters.observeProxy().catch(() => 'unconfirmed' as const)
        if (closed || state.generation !== generation) return
      }
      if (recover && values[1] === 'unexpectedExit') {
        try {
          if (await recover()) values[1] = 'running'
        } catch {
          // Recovery failed; keep attention state below.
        }
        if (closed || state.generation !== generation) return
      }
      if (fromResume && values[1] === 'running' && adapters.onAwakeHealthy) {
        try {
          // A replacement started during probing or recovery has no pre-sleep connections.
          await adapters.onAwakeHealthy(
            !!suspendedInstanceId && adapters.proxyInstanceId?.() === suspendedInstanceId
          )
        } catch {
          // Best-effort post-wake flush/refresh; do not poison healthy core status.
        }
        if (closed || state.generation !== generation) return
      }
      const attention = values.some(
        (value) => value === 'unexpectedExit' || value === 'unconfirmed'
      )
      state = {
        ...state,
        observed: true,
        core: values[0],
        localProxy: values[1],
        phase: attention ? 'attention' : 'awake',
        warnings: attention
          ? ['核心已退出或状态未确认。调度保持暂停，未切换直连，请复核核心状态。']
          : ['本次核心状态已读取；若从挂起恢复，调度从新的完整周期开始，不补发睡眠期间的请求。']
      }
      if (!attention) adapters.resumeScheduling()
      publish()
    })
  }
  return {
    state: snapshot,
    whenIdle: (): Promise<void> => tail,
    suspend(): Promise<void> {
      if (closed) return tail
      if (state.phase !== 'asleep') suspendedInstanceId = adapters.proxyInstanceId?.()
      ++state.generation
      state = {
        ...state,
        phase: 'asleep',
        observed: false,
        warnings: ['系统挂起：未提交凭据已失效，本次订阅调度暂停；在用核心保持原状。']
      }
      adapters.invalidate()
      publish()
      return enqueue(() => adapters.pauseScheduling())
    },
    resume(): Promise<void> {
      if (closed || state.phase !== 'asleep') return tail
      return verify(true)
    },
    recheck(): Promise<void> {
      if (closed || state.phase === 'checking' || state.phase === 'asleep') return tail
      return verify(false)
    },
    cancelClose(): void {
      if (!closed) return
      closed = false
      ++state.generation
      state = {
        ...state,
        phase: state.phase === 'asleep' ? 'asleep' : 'attention',
        core: 'unconfirmed',
        localProxy: 'unconfirmed',
        observed: false,
        warnings: ['退出已取消；请重新核对核心状态，调度未自动恢复。']
      }
      adapters.invalidate()
      publish()
    },
    async close(): Promise<void> {
      closed = true
      ++state.generation
      adapters.invalidate()
      await tail
    }
  }
}
