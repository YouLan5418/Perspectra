import { once } from 'node:events'
import { createConnection } from 'node:net'

export const hostApi = '2.13'

const frameLimit = 8192
const timeoutMs = 2500
const disconnected = () => new Error('Receipt lab connection closed; do not automatically reissue a command')

async function connect(port, token, onReceipt) {
  const socket = createConnection({ host: '127.0.0.1', port })
  const closed = new Promise(resolve => socket.once('close', resolve))
  const pending = new Map()
  let counter = 0, buffer = ''
  socket.setEncoding('utf8')
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    for (const item of pending.values()) item.finish(disconnected())
  })
  socket.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const frame = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (Buffer.byteLength(frame) > frameLimit) { socket.destroy(); return }
      let message
      try { message = JSON.parse(frame) } catch { socket.destroy(); return }
      if (message?.type === 'receipt' && message.receipt && typeof message.receipt === 'object') {
        onReceipt(message.receipt)
        continue
      }
      const item = pending.get(message?.id)
      if (!item) continue // A timed-out reply cannot resurrect its request.
      if (message.ok === true) item.finish(null, message.data)
      else item.finish(new Error('Receipt lab rejected the request'))
    }
    if (Buffer.byteLength(buffer) > frameLimit) socket.destroy()
  })
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    socket.destroy()
    await closed
    throw error
  }
  return {
    request(method, fields = {}, signal) {
      signal?.throwIfAborted()
      if (socket.destroyed) return Promise.reject(disconnected())
      if (pending.size >= 16) return Promise.reject(new Error('Receipt lab is busy'))
      const id = ++counter
      return new Promise((resolve, reject) => {
        const abort = () => finish(signal.reason)
        const finish = (error, data) => {
          if (!pending.delete(id)) return
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          if (error) reject(error)
          else resolve(data)
        }
        const timer = setTimeout(() => finish(new Error('Receipt lab reply timed out; do not reissue a command')), timeoutMs)
        pending.set(id, { finish })
        signal?.addEventListener('abort', abort, { once: true })
        socket.write(JSON.stringify({ ...fields, id, token, method }) + '\n')
      })
    },
    async close() {
      socket.destroy()
      await closed
    },
  }
}

const args = {
  type: 'object', additionalProperties: false, required: ['message'],
  properties: { message: { type: 'string', maxLength: 80 } },
}
const result = {
  type: 'object', additionalProperties: false, required: ['queued'],
  properties: { queued: { const: true } },
}

/** A native test adapter; the independent device owns the queue, pulse count and terminal messages. */
export default function receiptLab(ctx) {
  const portText = process.env.PERSPECTRA_RECEIPT_LAB_PORT ?? ''
  const port = Number(portText)
  const token = process.env.PERSPECTRA_RECEIPT_LAB_TOKEN ?? ''
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/i.test(token))
    throw new TypeError('Receipt lab requires a local port and a hex token')

  ctx.effect(() => ctx.capabilities.register({
    id: 'receipt-lab',
    version: '0.1.0',
    methods: { queue: { arguments: args, result, effect: 'external' } },
    async open(world) {
      const controller = new AbortController()
      const deliveries = new Set()
      const { tenantId, worldId, branchId } = world.address
      const link = await connect(port, token, receipt => {
        if (controller.signal.aborted || deliveries.size >= 16) return
        const task = Promise.resolve().then(async () => {
          const accepted = await world.submitActionReceipt?.(receipt, controller.signal)
          await link.request('record-delivery', {
            actionId: receipt.actionId, admission: accepted?.admission ?? 'unavailable',
          }, controller.signal)
        }).catch(() => {
          // Replaying the device's saved receipt can recover a failed delivery; never resend queue here.
        }).finally(() => deliveries.delete(task))
        deliveries.add(task)
      })
      try {
        const response = await link.request('subscribe', { scope: JSON.stringify([tenantId, worldId, branchId]) }, controller.signal)
        if (response?.subscribed !== true) throw new Error('Receipt lab did not bind the world')
      } catch (error) {
        controller.abort()
        await link.close()
        throw error
      }

      return {
        async invoke(method, _args, _actor, signal, actionId) {
          if (method !== 'queue' || typeof actionId !== 'string') throw new TypeError('Receipt lab queue requires an action ID')
          const data = await link.request('queue', { actionId }, AbortSignal.any([signal, controller.signal]))
          if (data?.queued !== true) throw new Error('Receipt lab did not acknowledge queueing')
          return { completion: 'queued', data }
        },
        async close() {
          controller.abort()
          await link.close()
          await Promise.allSettled([...deliveries])
        },
      }
    },
  }))
}
