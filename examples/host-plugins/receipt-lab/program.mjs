import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'

const token = process.env.PERSPECTRA_RECEIPT_LAB_TOKEN ?? ''
const portText = process.env.PERSPECTRA_RECEIPT_LAB_PORT ?? '0'
const port = Number(portText)
if (!/^[a-f0-9]{64}$/i.test(token) || !/^\d{1,5}$/.test(portText) || port > 65535)
  throw new TypeError('Receipt lab requires a hex token and a valid port')

const secret = Buffer.from(token, 'hex')
const limit = 8192
const sockets = new Map(), jobs = new Map()
let appliedCount = 0, queueRequests = 0
const idValid = actionId => typeof actionId === 'string' && /^[!-~]{1,400}$/.test(actionId)
const scopeKey = value => {
  if (typeof value !== 'string' || value.length > 1024) return
  try {
    const address = JSON.parse(value)
    if (Array.isArray(address) && address.length === 3 &&
        address.every(part => typeof part === 'string' && part.trim() === part && part.length > 0 && part.length <= 300))
      return JSON.stringify(address)
  } catch {}
}
const jobKey = (scope, actionId) => JSON.stringify([scope, actionId])
const notify = job => {
  for (const [socket, connection] of sockets) {
    if (connection.scope !== job.scope) continue
    if (socket.writableLength >= 64 * 1024) socket.destroy()
    else socket.write(JSON.stringify({ type: 'receipt', receipt: job.receipt }) + '\n')
  }
}
class Refusal extends Error {}
const refuse = code => { throw new Refusal(code) }

function handle(request, connection) {
  const { token: supplied, method, actionId } = request
  if (typeof supplied !== 'string' || !/^[a-f0-9]{64}$/i.test(supplied) ||
      !timingSafeEqual(secret, Buffer.from(supplied, 'hex'))) refuse('UNAUTHORIZED')
  if (method === 'subscribe') {
    const scope = scopeKey(request.scope)
    if (!scope || (connection.scope && connection.scope !== scope)) refuse('INVALID_SCOPE')
    connection.scope = scope
    return { subscribed: true }
  }
  if (method === 'inspect' && !connection.scope)
    return {
      pid: process.pid, appliedCount, queueRequests,
      jobs: [...jobs.values()].map(({ actionId, phase, executions, deliveries }) =>
        ({ actionId, phase, executions, deliveries })),
    }
  if (!idValid(actionId)) refuse('INVALID_ACTION_ID')
  if (method === 'queue' || method === 'record-delivery') {
    if (!connection.scope) refuse('NOT_SUBSCRIBED')
    const key = jobKey(connection.scope, actionId)
    const existing = jobs.get(key)
    if (method === 'queue') {
      if (queueRequests >= 10000 || (!existing && jobs.size >= 128)) refuse('CAPACITY')
      queueRequests++
      if (!existing) jobs.set(key, { actionId, scope: connection.scope, phase: 'queued', executions: 0, deliveries: [] })
      return { queued: true }
    }
    if (!existing?.receipt) refuse('NO_RECEIPT')
    if (!['accepted', 'duplicate', 'busy', 'unavailable'].includes(request.admission)) refuse('INVALID_ADMISSION')
    if (existing.deliveries.length >= 64) refuse('CAPACITY')
    existing.deliveries.push(request.admission)
    return { recorded: true }
  }
  if (connection.scope || !['settle', 'replay'].includes(method)) refuse('INVALID_METHOD')
  const matches = [...jobs.values()].filter(job => job.actionId === actionId)
  if (matches.length !== 1) refuse(matches.length ? 'AMBIGUOUS_ACTION' : 'UNKNOWN_ACTION')
  const job = matches[0]
  if (method === 'settle') {
    if (job.phase !== 'queued') refuse('ALREADY_SETTLED')
    const { outcome, wakeCharacter = false } = request
    if (!['applied', 'not-executed'].includes(outcome) || typeof wakeCharacter !== 'boolean') refuse('INVALID_OUTCOME')
    job.phase = outcome
    if (outcome === 'applied') { job.executions++; appliedCount++ }
    job.receipt = {
      actionId, outcome, wakeCharacter,
      text: outcome === 'applied' ? 'Receipt lab pulse applied.' : 'Receipt lab pulse did not execute.',
    }
  }
  if (!job.receipt) refuse('NO_RECEIPT')
  notify(job)
  return method === 'settle' ? { settled: true } : { replayed: true }
}

const server = createServer(socket => {
  if (sockets.size >= 16) { socket.destroy(); return }
  const connection = { scope: undefined }
  sockets.set(socket, connection)
  socket.setEncoding('utf8')
  socket.on('error', () => socket.destroy())
  socket.on('close', () => sockets.delete(socket))
  let buffer = ''
  socket.on('data', chunk => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const raw = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (Buffer.byteLength(raw) > limit || socket.writableLength >= 64 * 1024) { socket.destroy(); return }
      let request
      try { request = JSON.parse(raw) } catch { socket.destroy(); return }
      if (!request || !Number.isSafeInteger(request.id) || request.id < 1) { socket.destroy(); return }
      let response
      try { response = { id: request.id, ok: true, data: handle(request, connection) } }
      catch (error) {
        response = { id: request.id, ok: false, error: error instanceof Refusal ? error.message : 'INTERNAL_ERROR' }
      }
      socket.write(JSON.stringify(response) + '\n')
    }
    if (Buffer.byteLength(buffer) > limit) socket.destroy()
  })
})
server.listen(port, '127.0.0.1', () =>
  process.stdout.write(JSON.stringify({ port: server.address().port, pid: process.pid }) + '\n'))
