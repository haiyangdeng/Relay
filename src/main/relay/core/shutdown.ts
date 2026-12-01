async function within(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

// Only a handle held from this launch is accepted, never a PID from storage.
// Give normal localProxy instances a polite SIGTERM window before SIGKILL so
// exits/reboots/handoffs do not leave orphan cores, while preserving polite-only
// close when Smart learning persistence requires an uncorrupted shutdown.
export async function stopOwnedChild(
  child: { kill(signal: 'SIGTERM' | 'SIGKILL'): boolean },
  closed: Promise<void>,
  kind: 'inert' | 'localProxy',
  allowForce = true
): Promise<void> {
  child.kill('SIGTERM')
  if (await within(closed, 3000)) return
  if (kind === 'localProxy' && !allowForce)
    throw new Error('本次代理仍未退出，保留实例和记录；未强制结束。')
  child.kill('SIGKILL')
  if (!(await within(closed, 1500)))
    throw new Error(
      kind === 'localProxy'
        ? '本次代理退出未确认，保留实例和记录。'
        : '隔离子进程退出未确认，保留目录。'
    )
}
