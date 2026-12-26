import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { listenOnSafePort } from '../safe-port.ts'
import {
  ExternalTurnNotAdmitted,
  type ExternalCharacterControl,
  type ExternalCharacterResult,
  type ExternalTurnBlock,
} from './external-character-control.ts'

const operations = ['capabilities', 'request-character', 'read-result'] as const
type Operation = (typeof operations)[number]
// A request ID must round-trip as one URL path segment in the native client.
const requestIdPattern = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,96}$/
const rolePattern = /^[A-Za-z0-9._:-]{1,128}$/
const tokenPattern = /^[0-9a-f]{64}$/
const maxBody = 2048
const maxRequests = 512

export interface ExternalInterfaceSettings {
  readonly token: string
  readonly characterIds: readonly string[]
  readonly operations: readonly Operation[]
}

/** Set only by a trusted operator launching the Host, never from a pack, plugin config or player request. */
export function takeExternalInterfaceSettings(env: NodeJS.ProcessEnv): ExternalInterfaceSettings | undefined {
  const raw = env.PERSPECTRA_EXTERNAL_SCOPE
  const token = env.PERSPECTRA_EXTERNAL_TOKEN
  delete env.PERSPECTRA_EXTERNAL_SCOPE
  delete env.PERSPECTRA_EXTERNAL_TOKEN
  if (raw === undefined && token === undefined) return
  const invalid = () =>
    new TypeError('Invalid external-interface settings: supply an independent token and explicit role/operation scope')
  if (!token || !tokenPattern.test(token) || !raw || raw.length > 8192) throw invalid()
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw invalid()
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const scope = value as Record<string, unknown>
  const roles = scope.characterIds
  const verbs = scope.operations
  if (
    Object.keys(scope).some(key => key !== 'characterIds' && key !== 'operations') ||
    !Array.isArray(roles) ||
    roles.length < 1 ||
    roles.length > 32 ||
    !roles.every(id => typeof id === 'string' && rolePattern.test(id)) ||
    new Set(roles).size !== roles.length ||
    !Array.isArray(verbs) ||
    !verbs.length ||
    !verbs.every(verb => operations.includes(verb)) ||
    new Set(verbs).size !== verbs.length
  )
    throw invalid()
  return { token, characterIds: roles as string[], operations: verbs as Operation[] }
}

type RequestState =
  | { state: 'pending' }
  | { state: 'completed'; result: ExternalCharacterResult }
  | { state: 'not-admitted'; reason: ExternalTurnBlock }
  | { state: 'unknown' }
type Entry = { characterId: string; state: RequestState }
type Reply = (status: number, body: object) => void
type Job = {
  readonly requestId: string
  readonly characterId: string
}
class InvalidInput extends Error {}

function onlineAuth(request: IncomingMessage, token: Buffer): boolean {
  const provided = request.headers.authorization
  if (!provided || !/^Bearer [0-9a-f]{64}$/.test(provided)) return false
  return timingSafeEqual(token, Buffer.from(provided.slice(7), 'hex'))
}

async function readJob(request: IncomingMessage): Promise<Job> {
  if (request.headers['content-type']?.split(';', 1)[0] !== 'application/json') throw new InvalidInput()
  const buffers: Buffer[] = []
  let size = 0
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    const buffer = part as Buffer
    size += buffer.length
    if (size > maxBody) throw new InvalidInput()
    buffers.push(buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(buffers).toString('utf8'))
  } catch {
    throw new InvalidInput()
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidInput()
  const { requestId, characterId } = value as Record<string, unknown>
  if (
    Object.keys(value).length !== 2 ||
    typeof requestId !== 'string' ||
    !requestIdPattern.test(requestId) ||
    typeof characterId !== 'string' ||
    !rolePattern.test(characterId)
  )
    throw new InvalidInput()
  return { requestId, characterId }
}

function reply(response: ServerResponse): Reply {
  return (status, body) => {
    if (response.destroyed || response.writableEnded) return
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      connection: 'close',
    })
    response.end(JSON.stringify(body))
  }
}

const requestsPath = '/external/v1/characters/requests'

/** One native-client grant per Host launch. This is intentionally not a player/creator/frontend route. */
export async function startExternalInterface(settings: ExternalInterfaceSettings, control: ExternalCharacterControl) {
  const instanceId = randomUUID()
  const key = Buffer.from(settings.token, 'hex')
  const granted = new Set(settings.operations)
  const allowed = new Set(settings.characterIds)
  // No eviction or re-use within this instance. A new process or selection cannot accept an old instance ID.
  const entries = new Map<string, Entry>()
  const lifetime = new AbortController()
  let inFlight: Promise<void> | undefined
  let port = 0

  const scopeLive = () => !lifetime.signal.aborted && control.live()
  const admissionBlock = () =>
    inFlight ? 'host-busy' : entries.size >= maxRequests ? 'session-request-limit' : undefined
  const route = async (request: IncomingMessage, send: Reply): Promise<void> => {
    if (
      request.socket.remoteAddress !== '127.0.0.1' ||
      request.headers.host !== '127.0.0.1:' + port ||
      request.headers.origin !== undefined ||
      !onlineAuth(request, key)
    )
      return send(401, { error: 'unauthorized' })

    if (!scopeLive()) return send(410, { error: 'instance-ended' })
    if (request.headers['x-perspectra-instance'] !== instanceId) return send(410, { error: 'instance-mismatch' })
    const path = request.url
    if (request.method === 'GET' && path === '/external/v1/capabilities') {
      if (!granted.has('capabilities')) return send(403, { error: 'not-granted' })
      const availability = control.inspect()
      const blocked =
        admissionBlock() ?? availability.blocked ?? (!availability.characterIds.length ? 'role-inactive' : null)
      return send(200, {
        version: 1,
        instanceId,
        world: control.address,
        operations: settings.operations,
        characterIds: availability.characterIds,
        requestCharacter: !granted.has('request-character')
          ? { available: false, reason: 'not-granted' }
          : blocked
            ? { available: false, reason: blocked }
            : { available: true },
      })
    }
    const isSubmit = request.method === 'POST' && path === requestsPath
    const id =
      request.method === 'GET' && path?.startsWith(requestsPath + '/') ? path.slice(requestsPath.length + 1) : undefined
    if (!isSubmit && (id === undefined || !requestIdPattern.test(id))) return send(404, { error: 'not-found' })
    if (!granted.has(isSubmit ? 'request-character' : 'read-result')) return send(403, { error: 'not-granted' })
    if (id !== undefined) {
      const entry = entries.get(id)
      return entry ? send(200, { requestId: id, ...entry.state }) : send(404, { error: 'request-not-found' })
    }

    const job = await readJob(request)
    if (!scopeLive()) return send(410, { error: 'instance-ended' })
    if (!allowed.has(job.characterId)) return send(403, { error: 'role-not-granted' })
    const prior = entries.get(job.requestId)
    if (prior) {
      return prior.characterId === job.characterId
        ? send(200, { requestId: job.requestId, receipt: 'duplicate' })
        : send(409, { error: 'request-id-conflict' })
    }
    const blocked = admissionBlock()
    if (blocked) return send(blocked === 'host-busy' ? 409 : 429, { error: blocked, admitted: false })
    const entry: Entry = { characterId: job.characterId, state: { state: 'pending' } }
    entries.set(job.requestId, entry)
    // Connection lifetime is not turn lifetime. Reserve the ID before any invocation, even if the reply is lost.
    inFlight = Promise.resolve()
      .then(() => control.request(job.characterId, lifetime.signal))
      .then(
        result => {
          entry.state =
            result.status === 'failed' || result.status === 'interrupted'
              ? { state: 'unknown' }
              : { state: 'completed', result }
        },
        error => {
          entry.state =
            error instanceof ExternalTurnNotAdmitted
              ? { state: 'not-admitted', reason: error.reason }
              : { state: 'unknown' }
        },
      )
      .finally(() => {
        inFlight = undefined
      })
    send(202, { requestId: job.requestId, receipt: 'accepted' })
  }

  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 },
    (request, response) => {
      const send = reply(response)
      void route(request, send).catch(error => {
        if (error instanceof InvalidInput) send(400, { error: 'invalid-input' })
        else send(503, { error: 'unavailable' })
      })
    },
  )
  server.maxConnections = 16
  server.setTimeout(8000, socket => socket.destroy())
  port = await listenOnSafePort(server, '127.0.0.1')
  return {
    port,
    instanceId,
    async close(): Promise<void> {
      lifetime.abort()
      await new Promise<void>(done => {
        server.close(() => done())
        server.closeAllConnections()
      })
      await inFlight
    },
  }
}
