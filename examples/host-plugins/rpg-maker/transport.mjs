import { createServer } from 'node:net'
import { timingSafeEqual } from 'node:crypto'

// Older peers and arbitrary engine exceptions have no definitive receipt.
export class RpgMakerPreflightRejection extends Error {}
const commandRefusals = new Set(['INVALID_ACTOR', 'ACTOR_NOT_IN_PARTY', 'EVENT_NOT_ALLOWED', 'GAME_BUSY'])

/** Connection skeleton only. Remote results are not committed Perspectra facts. */
export async function createRpgMakerBridge({ port = 0, token, timeoutMs = 5000 }) {
  if (!/^[a-f0-9]{64}$/i.test(token ?? '') || !Number.isInteger(port) || port < 0 || port > 65535 ||
    !Number.isInteger(timeoutMs) || timeoutMs < 20 || timeoutMs > 30000)
    throw new TypeError('RPG Maker bridge requires a loopback port, a 32-byte hex token and a bounded timeout')
  const pending = new Map(), sockets = new Set()
  let peer, counter = 0, closed = false, requester, decision
  const cancelDecision = (notify = false) => {
    if (notify && decision && peer === decision.socket)
      peer.write(JSON.stringify({ type: 'character-result', id: decision.id, ok: false, error: 'CHARACTER_UNAVAILABLE' }) + '\n')
    decision?.controller.abort(); decision = undefined
  }
  const rejectPending = () => {
    for (const work of pending.values()) { clearTimeout(work.timer); work.reject(new Error('RPG Maker connection closed; inspect the game before retrying a command')) }
    pending.clear()
  }
  const release = socket => {
    if (peer !== socket) return
    peer = undefined; rejectPending(); cancelDecision()
  }
  const server = createServer(socket => {
    if (closed || peer) { socket.destroy(); return }
    sockets.add(socket)
    let buffer = '', authenticated = false
    socket.setEncoding('utf8')
    const handshake = setTimeout(() => socket.destroy(), timeoutMs)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      clearTimeout(handshake); sockets.delete(socket)
      release(socket)
    })
    socket.on('data', chunk => {
      if (closed || (authenticated && peer !== socket)) return
      buffer += chunk
      if (Buffer.byteLength(buffer) > 65536) { socket.destroy(); return }
      let newline
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
        let message
        try { message = JSON.parse(line) } catch { socket.destroy(); return }
        if (!message || typeof message !== 'object' || Array.isArray(message)) { socket.destroy(); return }
        if (!authenticated) {
          if (peer || message.type !== 'hello' || message.engine !== 'RPG Maker MZ' || typeof message.token !== 'string' ||
            !/^[a-f0-9]{64}$/i.test(message.token) || !timingSafeEqual(Buffer.from(message.token), Buffer.from(token))) {
            socket.destroy(); return
          }
          authenticated = true; peer = socket; clearTimeout(handshake)
          socket.write('{"type":"ready"}\n'); continue
        }
        if (message.type === 'request-character') {
          if (!Number.isSafeInteger(message.id) || message.id < 1 || !Number.isSafeInteger(message.actorId) || message.actorId < 1) { socket.destroy(); return }
          if (!requester || decision) {
            socket.write(JSON.stringify({ type: 'character-result', id: message.id, ok: false, error: 'CHARACTER_UNAVAILABLE' }) + '\n'); continue
          }
          const work = { controller: new AbortController(), socket, id: message.id }, bound = requester
          decision = work
          void Promise.resolve().then(() => bound(message.actorId, work.controller.signal)).then(result => {
            if (decision === work && peer === socket && !work.controller.signal.aborted)
              socket.write(JSON.stringify({ type: 'character-result', id: message.id, ok: true, result }) + '\n')
          }, () => {
            if (decision === work && peer === socket && !work.controller.signal.aborted)
              socket.write(JSON.stringify({ type: 'character-result', id: message.id, ok: false, error: 'CHARACTER_REQUEST_FAILED' }) + '\n')
          }).finally(() => { if (decision === work) decision = undefined })
          continue
        }
        const work = pending.get(message.id)
        if (!work || typeof message.ok !== 'boolean') { socket.destroy(); return }
        pending.delete(message.id); clearTimeout(work.timer)
        if (message.ok) work.resolve(message.result)
        else {
          const code = typeof message.error === 'string' && /^[A-Z_]{1,60}$/.test(message.error) ? message.error : 'INVALID_RESPONSE'
          const Reason = work.method === 'common-event' && message.completion === 'rejected' && commandRefusals.has(code)
            ? RpgMakerPreflightRejection : Error
          if (code === 'ENGINE_REQUEST_FAILED')
            work.reject(Object.assign(new Error('ENGINE_REQUEST_FAILED'), { publicCode: 'ENGINE_REQUEST_FAILED' }))
          else work.reject(new Reason('RPG Maker rejected the request: ' + code))
        }
      }
    })
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); done() })
  })
  const request = (method, params) => {
    // These branches are before allocation and socket.write; no external effect is possible.
    if (closed || !peer) return Promise.reject(new RpgMakerPreflightRejection('RPG Maker is not connected'))
    if (pending.size >= 16) return Promise.reject(new RpgMakerPreflightRejection('RPG Maker bridge request limit reached'))
    const socket = peer, id = ++counter
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        release(socket)
        socket.destroy()
      }, timeoutMs)
      pending.set(id, { method, resolve, reject, timer })
      socket.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }
  return {
    port: server.address().port,
    get connected() { return !!peer && !closed },
    observe: actorId => request('observe', { actorId }),
    async queueCommonEvent(actorId, eventId) {
      const result = await request('common-event', { actorId, eventId })
      if (result?.queued !== true || result.eventId !== eventId)
        throw new Error('Unconfirmed RPG Maker reservation; inspect the game before retrying')
      return result
    },
    bindCharacterRequester: callback => {
      if (closed || requester) throw new Error('RPG Maker is already bound to a world')
      requester = callback
      return () => { if (requester === callback) { requester = undefined; cancelDecision(true) } }
    },
    close: async () => {
      if (closed) return
      closed = true
      requester = undefined
      if (peer) release(peer)
      for (const socket of sockets) socket.destroy()
      await new Promise((done, reject) => server.close(error => error ? reject(error) : done()))
    },
  }
}
