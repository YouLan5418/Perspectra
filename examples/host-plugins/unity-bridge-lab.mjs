import { once } from 'node:events'
import { createConnection } from 'node:net'

export const hostApi = '2.13'

const frameBytes = 8192
const requestTimeout = 2500
const maxPending = 16
class UnityNotDispatched extends Error {}

async function connect(port, token, receive) {
  const socket = createConnection({ host: '127.0.0.1', port })
  const closed = new Promise(resolve => socket.once('close', resolve))
  const pending = new Map()
  let next = 0, buffer = ''
  socket.setEncoding('utf8')
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    for (const finish of pending.values()) finish(new Error('Unity bridge disconnected; verify before reissuing a command'))
  })
  socket.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const frame = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (Buffer.byteLength(frame) > frameBytes) { socket.destroy(); return }
      let value
      try { value = JSON.parse(frame) } catch { socket.destroy(); return }
      if (value?.type === 'observation' || value?.type === 'receipt') {
        receive(value)
        continue
      }
      pending.get(value?.id)?.(value.ok === true ? null : new Error('Unity bridge command was not confirmed'), value.data)
    }
    if (Buffer.byteLength(buffer) > frameBytes) socket.destroy()
  })
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(requestTimeout) })
  } catch (error) {
    socket.destroy()
    await closed
    throw error
  }
  return {
    request(method, fields, signal) {
      signal.throwIfAborted()
      // These branches are before socket.write, unlike timeout, cancellation or a racing close.
      if (socket.destroyed || pending.size >= maxPending) return Promise.reject(new UnityNotDispatched('Unity bridge is not available'))
      const id = ++next
      return new Promise((resolve, reject) => {
        const abort = () => finish(new Error('Unity bridge request cancelled'))
        const finish = (error, result) => {
          if (!pending.delete(id)) return
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          if (error) reject(error)
          else resolve(result)
        }
        const timer = setTimeout(() => finish(new Error('Unity bridge timed out; verify before reissuing a command')), requestTimeout)
        pending.set(id, finish)
        signal.addEventListener('abort', abort, { once: true })
        socket.write(JSON.stringify({ ...fields, id, token, method }) + '\n')
      })
    },
    async close() {
      socket.destroy()
      await closed
    },
  }
}

const argumentsSchema = {
  type: 'object', additionalProperties: false, required: ['message'],
  properties: { message: { type: 'string', maxLength: 80 } },
}
const queuedSchema = {
  type: 'object', additionalProperties: false, required: ['queued'],
  properties: { queued: { const: true } },
}

export default function unityBridgeLab(ctx) {
  const portText = process.env.PERSPECTRA_UNITY_LAB_PORT ?? ''
  const port = Number(portText)
  const token = process.env.PERSPECTRA_UNITY_LAB_TOKEN ?? ''
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/i.test(token))
    throw new TypeError('Unity bridge lab requires a loopback port and a per-run token')

  ctx.effect(() => ctx.capabilities.register({
    id: 'unity-bridge-lab',
    version: '0.1.0',
    methods: { queue: { effect: 'external', arguments: argumentsSchema, result: queuedSchema } },
    async open(world) {
      const { tenantId, worldId, branchId } = world.address
      const controller = new AbortController()
      const signal = controller.signal
      const deliveries = new Set()
      const transport = await connect(port, token, envelope => {
        if (signal.aborted || deliveries.size >= maxPending) return
        const job = Promise.resolve().then(async () => {
          if (envelope.type === 'receipt' && typeof envelope.receipt?.actionId === 'string') {
            const admission = await world.submitActionReceipt?.(envelope.receipt, signal)
            await transport.request('record-delivery', {
              actionId: envelope.receipt.actionId, admission: admission?.admission ?? 'unavailable',
            }, signal)
          } else if (envelope.type === 'observation' && typeof envelope.observation?.id === 'string') {
            const admission = await world.submitObservation?.(envelope.observation, signal)
            await transport.request('record-observation', {
              observationId: envelope.observation.id, admission: admission?.admission ?? 'unavailable',
            }, signal)
          }
        }).catch(() => {
          // No acknowledgement means no confirmed delivery. Unity can replay the report, never the original action.
        }).finally(() => deliveries.delete(job))
        deliveries.add(job)
      })

      try {
        const data = await transport.request('subscribe', { scope: JSON.stringify([tenantId, worldId, branchId]) }, signal)
        if (data?.subscribed !== true) throw new Error('Unity bridge did not bind this world')
      } catch (error) {
        controller.abort()
        await transport.close()
        throw error
      }
      return {
        async invoke(method, _args, _actor, abort, actionId) {
          if (method !== 'queue' || typeof actionId !== 'string') throw new TypeError('Unity bridge queue requires an action ID')
          try {
            const data = await transport.request('queue', { actionId }, AbortSignal.any([signal, abort]))
            if (data?.queued !== true) throw new Error('Unity bridge did not acknowledge queueing')
            return { completion: 'queued', data }
          } catch (error) {
            if (error instanceof UnityNotDispatched) return { completion: 'rejected', data: null }
            throw error
          }
        },
        async close() {
          controller.abort()
          await transport.close()
          await Promise.allSettled(deliveries)
        },
      }
    },
  }))
}
