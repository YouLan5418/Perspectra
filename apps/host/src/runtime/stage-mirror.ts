import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import type { PlayerView } from '@perspectra/frontend'
import { listenOnSafePort } from '../safe-port.ts'

const path = '/stage-mirror/v1/view'
const lifetimeMs = 5 * 60_000
type Stage = PlayerView['activityStage']
interface Unit {
  readonly name: string
  readonly team: 'party' | 'enemy'
  readonly hp: number
  readonly maxHp: number
}
export interface StageMirrorFrame {
  readonly version: 1
  readonly activityId: string
  readonly revision: number
  readonly round: number
  readonly units: readonly Unit[]
}

function number(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 1_000_000
}

/** Reduce an already-player-authorized view again. Never export arbitrary module payloads. */
export function projectRpgStageMirror(stage: Stage): StageMirrorFrame | undefined {
  if (!stage || stage.moduleId !== 'official-rpg' || stage.renderer !== 'official-rpg.battle') return
  const { activityId, revision, payload } = stage
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(activityId) || !number(revision)) return
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
  if (
    payload.kind !== 'official-rpg-battle' ||
    payload.activityId !== activityId ||
    payload.revision !== revision ||
    !number(payload.round) ||
    payload.round < 1 ||
    !Array.isArray(payload.units) ||
    !payload.units.length ||
    payload.units.length > 24
  )
    return
  const units: Unit[] = []
  for (const row of payload.units) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const { name, team, hp, maxHp } = row
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > 80 ||
      (team !== 'party' && team !== 'enemy') ||
      !number(hp) ||
      !number(maxHp) ||
      !maxHp ||
      hp > maxHp
    )
      return
    units.push({ name, team, hp, maxHp })
  }
  return { version: 1, activityId, revision, round: payload.round, units }
}

function send(response: ServerResponse, status: number, data: object) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'close',
  })
  response.end(JSON.stringify(data))
}

/** Opt-in trusted owner function. One live Host reader, one mounted activity, one short-lived native client grant. */
export async function openRpgStageMirror(read: () => Promise<Stage>, ttlMs = lifetimeMs) {
  if (!Number.isInteger(ttlMs) || ttlMs < 50 || ttlMs > lifetimeMs) throw new RangeError('Invalid mirror lifetime')
  const initial = projectRpgStageMirror(await read())
  if (!initial) throw new TypeError('没有可授权的官方 RPG 战斗舞台。')
  const activityId = initial.activityId
  const token = randomBytes(32)
  let retired: 'revoked' | 'expired' | 'stage-left' | undefined
  let reading: Promise<Stage> | undefined
  let port = 0
  let expiresAt = 0
  let close: Promise<void> | undefined
  const live = () => {
    if (!retired && Date.now() >= expiresAt) retired = 'expired'
    return retired === undefined
  }
  const server = createServer(
    { requestTimeout: 4000, headersTimeout: 4000, maxHeaderSize: 4096 },
    (request, response) => {
      const run = async () => {
        const header = request.headers.authorization
        if (
          request.socket.remoteAddress !== '127.0.0.1' ||
          request.headers.host !== '127.0.0.1:' + port ||
          request.headers.origin !== undefined ||
          !header ||
          !/^Bearer [0-9a-f]{64}$/.test(header) ||
          !timingSafeEqual(token, Buffer.from(header.slice(7), 'hex'))
        )
          return send(response, 401, { error: 'unauthorized' })
        if (request.url !== path) return send(response, 404, { error: 'not-found' })
        if (request.method !== 'GET') return send(response, 405, { error: 'read-only' })
        if (request.headers['x-perspectra-stage-activity'] !== activityId)
          return send(response, 403, { error: 'wrong-activity' })
        if (!live()) return send(response, 410, { error: retired! })
        reading ??= Promise.resolve()
          .then(read)
          .finally(() => {
            reading = undefined
          })
        const current = await reading
        if (!live()) return send(response, 410, { error: retired! })
        const frame = projectRpgStageMirror(current)
        if (!frame || frame.activityId !== activityId) {
          retired = 'stage-left'
          return send(response, 410, { error: retired })
        }
        send(response, 200, frame)
      }
      void run().catch(() => send(response, 503, { error: 'stage-unavailable' }))
    },
  )
  server.maxConnections = 8
  server.setTimeout(5000, socket => socket.destroy())
  port = await listenOnSafePort(server, '127.0.0.1')
  expiresAt = Date.now() + ttlMs
  return {
    endpoint: `http://127.0.0.1:${port}${path}`,
    activityId,
    token: token.toString('hex'),
    expiresAt,
    revoke() {
      retired ??= 'revoked'
    },
    close() {
      retired ??= 'revoked'
      close ??= new Promise<void>(done => {
        server.close(() => done())
        server.closeAllConnections()
      })
      return close
    },
  }
}
