import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProxyGroupChannel } from './proxy-groups'

const binding = {
  sessionId: '11111111-1111-4111-8111-111111111111',
  evidenceSHA256: 'e'.repeat(64),
  runtimeConfigurationSHA256: 'a'.repeat(64)
}
const hash = 'c'.repeat(64),
  revision = 'b'.repeat(64)
const hello = {
  ...binding,
  version: 4,
  kind: 'hello',
  capability: 'proxy-groups-v1',
  launchClientSHA256: hash,
  installationRevision: revision
}

function lane() {
  const input = new PassThrough(),
    output = new PassThrough()
  const channel = createProxyGroupChannel(input, output, binding, hash, revision)
  input.on('data', (chunk: Buffer) => {
    const request = JSON.parse(chunk.toString())
    output.write(
      JSON.stringify({
        ...binding,
        version: 4,
        id: request.id,
        action: request.action,
        status: 'groups',
        groupsBase64: Buffer.from(JSON.stringify({ GLOBAL: { now: 'A' } })).toString('base64')
      }) + '\n'
    )
  })
  return { channel, output }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('TUN proxy group channel handshake', () => {
  it('waits for the hello frame instead of failing a read issued right after start', async () => {
    const { channel, output } = lane()
    const pending = channel({ action: 'groups' })
    setTimeout(() => output.write(JSON.stringify(hello) + '\n'), 20)
    await expect(pending).resolves.toEqual({ GLOBAL: { now: 'A' } })
  })

  it('still rejects when the handshake never arrives', async () => {
    vi.useFakeTimers()
    const { channel } = lane()
    const pending = channel({ action: 'groups' })
    const assertion = expect(pending).rejects.toThrow(/代理组/)
    await vi.advanceTimersByTimeAsync(5001)
    await assertion
  })

  it('rejects waiting reads when the hello is bound to another session', async () => {
    const { channel, output } = lane()
    const pending = channel({ action: 'groups' })
    output.write(JSON.stringify({ ...hello, sessionId: 'other' }) + '\n')
    await expect(pending).rejects.toThrow(/代理组/)
    await expect(channel({ action: 'groups' })).rejects.toThrow(/代理组/)
  })
})
