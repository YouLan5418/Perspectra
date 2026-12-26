import { once } from 'node:events'
import { createConnection } from 'node:net'

export const hostApi = '2.13'

const operations = new Set(['align', 'seal'])
const limitedId = value => typeof value === 'string' && /^[!-~]{1,256}$/.test(value)
const maxJobs = 32
const requestTimeout = 2000
const frameBytes = 8192
const validAdmissions = new Set(['accepted', 'duplicate'])
class NotDispatched extends Error {}
class NotReserved extends Error {}

async function openWire(port, token, signal, onReceipt) {
  const socket = createConnection({ host: '127.0.0.1', port })
  const closed = new Promise(resolve => socket.once('close', resolve))
  const pending = new Map()
  const stop = () => socket.destroy()
  let sequence = 0, buffer = ''
  signal.addEventListener('abort', stop, { once: true })
  socket.setEncoding('utf8')
  socket.on('error', stop)
  socket.on('close', () => {
    signal.removeEventListener('abort', stop)
    for (const finish of pending.values()) finish(new Error('Unity reply unavailable after dispatch'))
  })
  socket.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const raw = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (Buffer.byteLength(raw) > frameBytes) return stop()
      let frame
      try { frame = JSON.parse(raw) } catch { return stop() }
      if (frame?.type === 'receipt') onReceipt(frame)
      else if (Number.isSafeInteger(frame?.id)) {
        pending.get(frame.id)?.(
          frame.ok === true ? null : frame.error === 'REQUEST_REFUSED' ? new NotReserved() : new Error('Unconfirmed Unity reply'),
          frame.data,
        )
      }
    }
    if (Buffer.byteLength(buffer) > frameBytes) stop()
  })
  try {
    await once(socket, 'connect', { signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]) })
  } catch (error) {
    stop()
    await closed
    throw error
  }
  return {
    get live() { return !socket.destroyed },
    send(method, fields, cancellation = signal) {
      cancellation.throwIfAborted()
      if (socket.destroyed || pending.size >= 16) return Promise.reject(new NotDispatched())
      const id = ++sequence
      return new Promise((resolve, reject) => {
        const abort = () => finish(new Error('Unity reply unavailable after dispatch'))
        const finish = (error, result) => {
          if (!pending.delete(id)) return
          clearTimeout(timer)
          cancellation.removeEventListener('abort', abort)
          if (error) reject(error)
          else resolve(result)
        }
        const timer = setTimeout(() => {
          finish(new Error('Unity reply unavailable after dispatch'))
          stop()
        }, requestTimeout)
        pending.set(id, finish)
        cancellation.addEventListener('abort', abort, { once: true })
        socket.write(JSON.stringify({ ...fields, id, method, token }) + '\n')
      })
    },
    async close() { stop(); await closed },
  }
}

const argument = {
  type: 'object', additionalProperties: false, required: ['activityId'],
  properties: { activityId: { type: 'string', minLength: 1, maxLength: 256 } },
}
const queued = {
  type: 'object', additionalProperties: false, required: ['queued'], properties: { queued: { const: true } },
}
const progress = {
  type: 'object', additionalProperties: false, required: ['activityId', 'aligned', 'sealed', 'alignActionId', 'sealActionId'],
  properties: {
    activityId: { type: 'string', minLength: 1, maxLength: 256 },
    aligned: { type: 'boolean' }, sealed: { type: 'boolean' },
    alignActionId: { type: 'string', maxLength: 256 }, sealActionId: { type: 'string', maxLength: 256 },
  },
}

function reservation(value) {
  if (!limitedId(value?.actionId) || !limitedId(value.activityId) || !operations.has(value.operation)) return
  const { actionId, activityId, operation } = value
  return { actionId, activityId, operation }
}

export default function unityObservatory(ctx) {
  const portText = process.env.PERSPECTRA_UNITY_ACTIVITY_PORT ?? ''
  const port = Number(portText)
  const token = process.env.PERSPECTRA_UNITY_ACTIVITY_TOKEN ?? ''
  if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535 || !/^[0-9a-f]{64}$/i.test(token))
    throw new TypeError('Unity observatory requires a loopback port and a per-run token')
  ctx.effect(() => ctx.capabilities.register({
    id: 'unity-observatory', version: '0.1.0',
    methods: {
      align: { effect: 'external', arguments: argument, result: queued },
      seal: { effect: 'external', timeoutMs: 3000, arguments: argument, result: queued },
      progress: { effect: 'read', arguments: argument, result: progress },
    },
    async open(world, config) {
      if (!world.isActionQueued || !world.submitActionReceipt)
        throw new Error('Unity observatory requires Host queue authorization and both declared receipt policies')
      const lifetime = new AbortController()
      const { signal } = lifetime
      const { tenantId, worldId, branchId } = world.address
      // worldId derives from the pack, so the selected timeline's persisted worldVersion also distinguishes saves.
      const scope = JSON.stringify([tenantId, worldId, branchId, world.worldVersion])
      const jobs = new Map()
      const reports = new Map()
      let wire, maintenance
      const onReceipt = frame => {
        const value = frame.receipt
        if (signal.aborted || !limitedId(frame.activityId) || !limitedId(value?.actionId) ||
            !['applied', 'not-executed'].includes(value.outcome) || typeof value.text !== 'string' ||
            value.text.length > 512 || !value.text.trim() || typeof value.wakeCharacter !== 'boolean') return
        if (reports.size < maxJobs || reports.has(value.actionId)) {
          const { actionId, outcome, text, wakeCharacter } = value
          const previous = reports.get(actionId)
          // Keep the first terminal report per ID, never replace it with another outcome or cause.
          if (!previous) reports.set(actionId, { activityId: frame.activityId, receipt: { actionId, outcome, text, wakeCharacter } })
        }
      }
      const poll = async () => {
        if (!wire?.live) {
          let next
          try {
            next = await openWire(port, token, signal, onReceipt)
            const data = await next.send('subscribe', { scope })
            if (data?.subscribed !== true) throw new Error('Unity scope not bound')
            wire = next
            for (const source of (Array.isArray(data.reservations) ? data.reservations.slice(0, maxJobs) : [])) {
              const bound = reservation(source)
              if (bound && jobs.size < maxJobs) jobs.set(bound.actionId, bound)
            }
          } catch {
            await next?.close()
            return
          }
        }
        for (const [id, record] of reports) {
          if (signal.aborted || !wire.live) return
          try {
            let receipt = record.receipt
            if (config.receiptV2 === true && receipt.outcome === 'applied') {
              const readback = await wire.send('progress', { activityId: record.activityId })
              if (readback?.activityId !== record.activityId) continue
              if (readback.alignActionId !== receipt.actionId) {
                if (readback.sealActionId !== receipt.actionId || readback.aligned !== true || readback.sealed !== true ||
                    readback.alignActionId === readback.sealActionId ||
                    !world.isActionQueued(readback.alignActionId, 'align', record.activityId, signal)) continue
                receipt = { ...receipt, data: {
                  activityId: record.activityId, aligned: true, sealed: true,
                  alignActionId: readback.alignActionId, sealActionId: receipt.actionId,
                } }
              }
            }
            const result = await world.submitActionReceipt(receipt, signal)
            if (!validAdmissions.has(result.admission)) continue
            await wire.send('record-delivery', { activityId: record.activityId, actionId: id, admission: result.admission })
            reports.delete(id)
          } catch { /* Lost acknowledgement is not a reason to reissue the original queue or effect. */ }
        }
        for (const [id, job] of jobs) {
          if (signal.aborted || !wire.live) return
          try {
            if (!world.isActionQueued(id, job.operation, job.activityId, signal)) continue
            const value = await wire.send('arm', { activityId: job.activityId, actionId: id })
            if (value?.armed === true) jobs.delete(id)
          } catch (error) {
            // An explicit stale reservation may be forgotten. A reconnect only rechecks authorization.
            if (error instanceof NotReserved) jobs.delete(id)
          }
        }
      }
      function advance() {
        if (signal.aborted || maintenance) return
        maintenance = poll().catch(() => {}).finally(() => { maintenance = undefined })
      }
      const timer = setInterval(advance, 150)
      timer.unref()
      advance()
      return {
        async invoke(method, { activityId }, _actor, abort, actionId) {
          const current = wire
          const combined = AbortSignal.any([signal, abort])
          combined.throwIfAborted()
          if (method === 'progress') {
            if (!current?.live) throw new Error('Unity is offline; no room result verified')
            const result = await current.send('progress', { activityId }, combined)
            if (!result || result.activityId !== activityId || typeof result.aligned !== 'boolean' || typeof result.sealed !== 'boolean' ||
                (result.aligned ? !world.isActionQueued(result.alignActionId, 'align', activityId, combined) : result.alignActionId !== '') ||
                (result.sealed ? !result.aligned || result.alignActionId === result.sealActionId ||
                  !world.isActionQueued(result.sealActionId, 'seal', activityId, combined) : result.sealActionId !== ''))
              throw new Error('Unity room result does not match committed authorized actions')
            const { aligned, sealed, alignActionId, sealActionId } = result
            return { completion: 'completed', data: { activityId, aligned, sealed, alignActionId, sealActionId } }
          }
          if (!operations.has(method) || !limitedId(activityId) || !limitedId(actionId)) throw new TypeError('Invalid observatory operation')
          if (!current?.live || jobs.size >= maxJobs) return { completion: 'rejected', data: null }
          const job = { activityId, actionId, operation: method }
          jobs.set(actionId, job)
          try {
            const data = await current.send('queue', job, combined)
            if (data?.queued !== true) throw new Error('Unity did not confirm reservation')
            return { completion: 'queued', data }
          } catch (error) {
            if (error instanceof NotDispatched || error instanceof NotReserved) {
              jobs.delete(actionId)
              return { completion: 'rejected', data: null }
            }
            // If the reservation might have reached Unity, never resend it. Without a commit it cannot be armed.
            throw error
          }
        },
        async close() {
          lifetime.abort()
          clearInterval(timer)
          await wire?.close()
          await maintenance
        },
      }
    },
  }))
}
