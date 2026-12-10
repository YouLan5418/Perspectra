import { Context } from '@deepseek-ai/cordis'
import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brandId } from '@perspectra/sdk/contracts'
import { expect, it, vi } from 'vitest'
import { HostCapabilities } from '../../apps/host/src/host-capabilities.ts'

it('distinguishes Unity transport capacity before sending from a lost reply after sending', async () => {
  const frames: { id: number; method: string; actionId?: string }[] = []
  let socket: Socket | undefined
  const bridge = createServer(peer => {
    socket = peer
    const lines = createInterface({ input: peer })
    lines.on('line', line => {
      const frame = JSON.parse(line) as (typeof frames)[number]
      if (frame.method === 'subscribe') {
        peer.write(JSON.stringify({ id: frame.id, ok: true, data: { subscribed: true } }) + '\n')
      } else frames.push(frame)
    })
    peer.on('close', () => lines.close())
  })
  bridge.listen(0, '127.0.0.1')
  await once(bridge, 'listening')
  const address = bridge.address() as { port: number }
  vi.stubEnv('PERSPECTRA_UNITY_LAB_PORT', String(address.port))
  vi.stubEnv('PERSPECTRA_UNITY_LAB_TOKEN', 'a'.repeat(64))
  const context = new Context()
  const capabilities = new HostCapabilities(context)
  try {
    const module = await import(pathToFileURL(resolve('examples/host-plugins/unity-bridge-lab.mjs')).href)
    await context.plugin(module.default)
    const role = 'character:test'
    const session = await capabilities.attach(
      {
        address: {
          tenantId: brandId('tenant:test', 'TenantId'),
          worldId: brandId('world:test', 'WorldId'),
          branchId: brandId('branch:main', 'BranchId'),
        },
        worldVersion: 'mock-version',
        requestCharacter: async () => ({}),
      },
      [{ id: 'unity-bridge-lab', version: '0.1.0', characters: [role], required: true, config: {} }],
    )
    const invoke = (id: string) => session.invoke('unity-bridge-lab', 'queue', { message: 'lamp' }, role, undefined, id)
    try {
      const pending = Array.from({ length: 16 }, (_, i) => invoke('accepted-' + i))
      try {
        await vi.waitFor(() => expect(frames).toHaveLength(16), { timeout: 1000, interval: 10 })
        await expect(invoke('not-sent')).resolves.toEqual({ completion: 'rejected', data: null })
        expect(frames).toHaveLength(16)
      } finally {
        for (const frame of frames)
          socket!.write(JSON.stringify({ id: frame.id, ok: true, data: { queued: true } }) + '\n')
        expect((await Promise.all(pending)).map(outcome => outcome.completion)).toEqual(Array(16).fill('queued'))
      }
      const uncertain = invoke('sent-but-unconfirmed').catch(error => error)
      await vi.waitFor(() => expect(frames.at(-1)?.actionId).toBe('sent-but-unconfirmed'), {
        timeout: 1000,
        interval: 10,
      })
      socket!.destroy()
      expect(await uncertain).toBeInstanceOf(Error)
      // The transport is closed. Host persistence decides whether this capability can be called again.
      await expect(invoke('not-repeated')).resolves.toEqual({ completion: 'rejected', data: null })
      expect(frames).toHaveLength(17)
    } finally {
      await session.close()
    }
  } finally {
    socket?.destroy()
    await context.fiber.dispose()
    await new Promise<void>(done => bridge.close(() => done()))
    vi.unstubAllEnvs()
  }
}, 10_000)
