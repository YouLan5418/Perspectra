import { once } from 'node:events'
import { WebSocket } from 'ws'
import { expect, vi } from 'vitest'

export interface CarrierGrant {
  port: number
  instanceId: string
  worldId: string
  branchId: string
  playerId: string
}
type Frame = Record<string, unknown>
export async function carrierClient(
  grant: CarrierGrant,
  token: string,
  settings: {
    headers?: Record<string, string>
    hello?: Frame
    expectDenied?: boolean
    expectHelloDenied?: boolean
  } = {},
) {
  const socket = new WebSocket('ws://127.0.0.1:' + grant.port + '/carrier/v1', {
    handshakeTimeout: 4000,
    headers: {
      Authorization: 'Bearer ' + token,
      'X-Perspectra-Instance': grant.instanceId,
      ...settings.headers,
    },
  })
  const close = once(socket, 'close').then(
    ([code]) => code as number,
    () => -1,
  )
  const frames: Frame[] = []
  socket.on('message', raw => frames.push(JSON.parse(raw.toString()) as Frame))
  // Failed headers should not leave an unhandled EventEmitter error.
  socket.on('error', () => {})
  if (settings.expectDenied) {
    await expect(once(socket, 'open')).rejects.toThrow('403')
    return
  }
  await once(socket, 'open')
  function send(frame: Frame) {
    socket.send(JSON.stringify(frame))
  }
  function wait(type: string, predicate: (frame: Frame) => boolean = () => true) {
    return vi.waitFor(
      () => {
        const frame = frames.find(row => row.type === type && predicate(row))
        expect(frame, 'missing ' + type + '; received ' + frames.map(row => row.type).join(', ')).toBeDefined()
        return frame!
      },
      { interval: 20, timeout: 5500 },
    )
  }
  send({
    type: 'session.hello',
    protocolVersion: 1,
    instanceId: grant.instanceId,
    worldId: grant.worldId,
    branchId: grant.branchId,
    playerId: grant.playerId,
    capabilities: [],
    client: { name: 'carrier-integration', version: '0.1.0' },
    ...settings.hello,
  })
  if (settings.expectHelloDenied) {
    expect(await close).toBe(1008)
    return
  }
  await wait('session.ready')
  return { socket, frames, send, wait, close }
}
