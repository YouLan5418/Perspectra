import { Context } from '@deepseek-ai/cordis'
import { randomBytes } from 'node:crypto'
import { type CapabilityWorld } from '@perspectra/sdk'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { HostCapabilities } from '../../apps/host/src/host-capabilities.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startStubModel } from './stub-model.ts'

const [packPath, dataDirectory, mode] = process.argv.slice(2)
if (!packPath || !dataDirectory || !process.send) throw new Error('Internal crash fixture needs isolated paths and IPC')
const ctx = new Context()
const capabilities = new HostCapabilities(ctx)
const args = {
  type: 'object',
  properties: { message: { type: 'string' } },
  required: ['message'],
  additionalProperties: false,
}
let source!: CapabilityWorld
const model = await startStubModel()
ctx.effect(() =>
  capabilities.register({
    id: 'demo-device',
    version: '0.1.0',
    methods: {
      queue: { effect: 'external', arguments: args, result: { type: 'object' } },
      confirm: { effect: 'read', arguments: args, result: { type: 'object' } },
    },
    async open(world) {
      source = world
      return {
        async invoke(method, _args, actorId, _signal, actionId) {
          process.send!({ kind: 'invoke', actionId, method })
          if (method === 'confirm') return { completion: 'completed', data: { confirmed: true, actorId } }
          if (mode === 'crash') return new Promise(() => {})
          return { completion: 'rejected', data: null }
        },
        async close() {},
      }
    },
  }),
)
const runtime = await WorldHostRuntime.create({ packPath, dataDirectory, capabilities, models: model.models })
const token = randomBytes(32).toString('hex')
const server = createHostServer(runtime, token)
const port = await listenOnSafePort(server)
process.send({ kind: 'ready', port, token, address: runtime.address, dataDirectory: runtime.dataDirectory })
process.on('message', async (input: { kind: string; actionId: string }) => {
  if (input.kind === 'receipt') {
    try {
      const result = await source.submitActionReceipt!({
        actionId: input.actionId,
        outcome: 'applied',
        text: 'verified by fixture',
      })
      process.send?.({ kind: 'receipt', result })
    } catch (error) {
      process.send?.({ kind: 'receipt-error', error: error instanceof Error ? error.message : 'unknown' })
    }
  }
  if (input.kind === 'stop') {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
    await runtime.close()
    await model.close()
    await ctx.fiber.dispose()
    process.disconnect()
  }
})
