import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { frontendActionRequest, playerViewPatch, type PlayerView } from '@perspectra/frontend'
import { listenOnSafePort } from '../safe-port.ts'
import { HostBusyError } from './http-server.ts'
import type { FrontendActions } from './frontend-adapter.ts'
import type { CapabilityListing } from '@perspectra/sdk'
import { carrierDefinitions, type CarrierDeviceScope, type CarrierDevices } from './carrier-capabilities.ts'

import { archetypeId, type DirectorVisual } from './runtime-director.ts'

const path = '/carrier/v1'
const maxMessage = 256 * 1024
const maxQueued = 2 * maxMessage
const handshakeMilliseconds = 5_000
const wireId = /^[A-Za-z0-9:-]{1,60}$/
const tokenPattern = /^[a-f0-9]{64}$/
const permissionNames = ['view', 'player-input', 'capabilities', 'capability-context'] as const
type Permission = (typeof permissionNames)[number]
type JsonObject = Record<string, unknown>
export type CarrierScope = Readonly<{ worldId: string; branchId: string; playerId: string }> &
  Partial<Pick<CarrierDeviceScope, 'tenantId' | 'worldVersion'> & { generation: string; available: boolean }>
export interface CarrierSettings {
  readonly token: string
  readonly permissions: readonly Permission[]
  readonly capabilities?: readonly CapabilityListing[]
}

function object(input: unknown): input is JsonObject {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
}
function sameKeys(value: JsonObject, fields: readonly string[]) {
  return Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key))
}
function isId(value: unknown): value is string {
  return typeof value === 'string' && wireId.test(value)
}

/** These are operator-only controls; consume both before runtime/plugin composition. */
export function takeCarrierSettings(env: NodeJS.ProcessEnv): CarrierSettings | undefined {
  const { PERSPECTRA_CARRIER_TOKEN: token, PERSPECTRA_CARRIER_SCOPE: raw } = env
  delete env.PERSPECTRA_CARRIER_TOKEN
  delete env.PERSPECTRA_CARRIER_SCOPE
  if (token === undefined && raw === undefined) return
  const invalid = () =>
    new TypeError('Invalid Carrier Bridge settings: supply an independent token and explicit supported permissions')
  if (!token || !tokenPattern.test(token) || !raw || raw.length > 48 * 1024) throw invalid()
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw invalid()
  }
  if (
    !object(value) ||
    Object.keys(value).some(key => key !== 'permissions' && key !== 'capabilities') ||
    !Array.isArray(value.permissions)
  )
    throw invalid()
  const { permissions } = value
  if (
    !permissions.length ||
    new Set(permissions).size !== permissions.length ||
    !permissions.every(p => permissionNames.includes(p))
  )
    throw invalid()
  const withDevices = permissions.includes('capabilities') || permissions.includes('capability-context')
  if (withDevices !== Object.hasOwn(value, 'capabilities')) throw invalid()
  try {
    return { token, permissions, ...(withDevices ? { capabilities: carrierDefinitions(value.capabilities) } : {}) }
  } catch {
    throw invalid()
  }
}

type Connection = {
  socket: WebSocket
  alive: boolean
  ready: boolean
  connectionEpoch: string
  generation: string | undefined
  viewEpoch: string
  version: number
  reading: boolean
  resync: boolean
  view?: PlayerView
  presentation?: { archetypes: ReadonlySet<string>; sent?: string }
  admitting: boolean
  pending: number
  lifetime: AbortController
  device?: ReturnType<CarrierDevices['bind']>
}

function projectCarrierView(view: PlayerView): PlayerView {
  // A finite history window is a snapshot, not a durable event replay. Long histories never prevent reconnect.
  const { directorPortrait: _webPortrait, ...legacy } = view
  const base = { ...legacy, actions: view.actions.filter(action => action.kind !== 'manage'), history: [] }
  if (Buffer.byteLength(JSON.stringify(base)) > maxMessage - 1024)
    throw new RangeError('Carrier view exceeds its message limit')
  let lower = 0
  let upper = Math.min(256, view.history.length)
  while (lower < upper) {
    const mid = Math.ceil((lower + upper) / 2)
    if (Buffer.byteLength(JSON.stringify({ ...base, history: view.history.slice(-mid) })) <= maxMessage - 1024)
      lower = mid
    else upper = mid - 1
  }
  return { ...base, history: lower ? view.history.slice(-lower) : [] }
}

/** Transport only: the bound player's existing FrontendActions owns projection, action admission and outcomes. */
export async function startCarrierGateway(
  settings: CarrierSettings,
  currentScope: () => CarrierScope,
  frontend: FrontendActions,
  devices?: CarrierDevices,
  projectPresentation?: (view: PlayerView) => readonly DirectorVisual[],
) {
  const instanceId = randomUUID()
  const initial = currentScope()
  const { tenantId, worldId, branchId, playerId, worldVersion } = initial
  let generation = initial.generation
  const bound = { worldId, branchId, playerId }
  const secret = Buffer.from(settings.token, 'hex')
  const permissions = [...settings.permissions]
  const withView = permissions.includes('view')
  const withInput = permissions.includes('player-input')
  const executionAllowed = permissions.includes('capabilities')
  const contextAllowed = permissions.includes('capability-context')
  const withDevices = executionAllowed || contextAllowed
  if (withDevices !== (devices !== undefined) || (withDevices && (!tenantId || !worldVersion)))
    throw new TypeError('Carrier device registration or mounted game identity is not configured')
  function currentDeviceScope(): CarrierDeviceScope | undefined {
    if (!live()) return
    const { worldVersion, tenantId, worldId, branchId } = currentScope()
    if (tenantId && worldVersion) return { tenantId, worldId, branchId, worldVersion }
  }
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxMessage,
    perMessageDeflate: false,
    autoPong: true,
  })
  const peers = new Set<Connection>()
  let port = 0
  let active: Connection | undefined
  let revoked = false
  let closePromise: Promise<void> | undefined
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 5_000 }, (_request, response) => {
    response.writeHead(404, { Connection: 'close' }).end()
  })
  server.maxConnections = 12
  server.setTimeout(handshakeMilliseconds, socket => socket.destroy())

  function disconnectPeers() {
    active = undefined
    for (const peer of peers) {
      peer.lifetime.abort()
      peer.socket.terminate()
    }
  }
  function revoke() {
    revoked = true
    disconnectPeers()
  }
  function live(): boolean {
    if (revoked) return false
    const now = currentScope()
    if (
      (withDevices && now.worldVersion !== worldVersion) ||
      now.tenantId !== tenantId ||
      now.worldId !== bound.worldId ||
      now.branchId !== bound.branchId ||
      now.playerId !== bound.playerId
    ) {
      revoke()
      return false
    }
    // Remounting content on the same save invalidates sockets and transient context, not the operator's
    // same-save grant or the stable device identity. A new native handshake must bind the new Core.
    if (generation !== now.generation || now.available === false) {
      generation = now.generation
      disconnectPeers()
    }
    return now.available !== false
  }
  function stillBound(peer: Connection) {
    return live() && peer.generation === generation
  }
  function allowed(peer: Connection) {
    return stillBound(peer) && active === peer && peer.socket.readyState === WebSocket.OPEN
  }
  function send(peer: Connection, frame: object) {
    if (!allowed(peer)) return false
    const encoded = JSON.stringify(frame)
    if (
      Buffer.byteLength(encoded) > maxMessage ||
      peer.socket.bufferedAmount + Buffer.byteLength(encoded) > maxQueued
    ) {
      peer.socket.terminate()
      return false
    }
    peer.socket.send(encoded, error => {
      if (error) peer.socket.terminate()
    })
    return true
  }

  function refreshPresentation(peer: Connection) {
    if (!peer.presentation || !peer.view || !withView || !projectPresentation) return
    const stamp = peer.viewEpoch + ':' + peer.version
    if (peer.presentation.sent === stamp) return
    const visible = peer.view.scene
    const characters = new Set(visible?.recipients.map(row => row.id))
    // Keep this a separate, small bounded message. Existing snapshots retain their entire independent budget.
    const entities = projectPresentation(peer.view)
      .filter(row => (row.kind === 'location' ? row.entityId === visible?.locationId : characters.has(row.entityId)))
      .slice(0, 32)
      .map(({ entityId, kind, visualArchetypeId }) => ({
        entityId,
        kind,
        visualArchetypeId,
        fallback: !peer.presentation!.archetypes.has(visualArchetypeId),
      }))
    if (
      send(peer, {
        type: 'presentation.snapshot',
        version: 1,
        viewEpoch: peer.viewEpoch,
        viewVersion: peer.version,
        entities,
      })
    )
      peer.presentation.sent = stamp
  }

  async function refresh(peer: Connection) {
    if (!withView || !allowed(peer) || peer.reading) return
    peer.reading = true
    try {
      const next = projectCarrierView(await frontend.view())
      if (!allowed(peer)) return
      const before = peer.view
      const changedTimeline = before?.tailRound?.worldVersion !== next.tailRound?.worldVersion
      const patch = before && playerViewPatch(before, next)
      if (peer.resync || !before || changedTimeline) {
        const viewEpoch = !before && !peer.resync ? peer.viewEpoch : randomUUID()
        if (send(peer, { type: 'view.snapshot', viewEpoch, version: 1, view: next })) {
          peer.viewEpoch = viewEpoch
          peer.version = 1
          peer.view = next
          peer.resync = false
        }
      } else if (patch) {
        const toVersion = peer.version + 1
        if (
          send(peer, {
            type: 'view.patch',
            viewEpoch: peer.viewEpoch,
            fromVersion: peer.version,
            toVersion,
            patch,
          })
        ) {
          peer.version = toVersion
          peer.view = next
        }
      }
      refreshPresentation(peer)
    } catch {
      if (allowed(peer)) {
        send(peer, { type: 'protocol.error', code: 'view-unavailable' })
        peer.socket.close(1011)
      }
    } finally {
      peer.reading = false
    }
  }

  // FrontendActions' existing shared map is the only running-Host input journal. The random namespace separates
  // this grant from user/chosen HTTP action IDs; only a same-Host reconnect can resolve the original wire input ID.
  const internalId = (inputId: string) => 'c:' + instanceId + ':' + inputId
  function outcome(inputId: string) {
    const result = frontend.actionResult(internalId(inputId))
    switch (result.state) {
      case 'complete':
        return { state: result.state, committed: result.committed, reply: { status: result.reply.status } }
      case 'failed':
        return { state: result.state, committed: result.committed, failure: { retryable: result.failure.retryable } }
      default:
        return result
    }
  }

  async function admit(peer: Connection, frame: JsonObject) {
    const { id, inputId, kind, payload } = frame
    if (!isId(id) || !isId(inputId)) {
      send(peer, { type: 'protocol.error', code: 'invalid-input' })
      return
    }
    const ack = (status: 'received' | 'rejected' | 'busy', code?: string) =>
      send(peer, { type: 'player.ack', id, inputId, status, ...(code ? { code } : {}) })
    if (!withInput) {
      ack('rejected', 'permission')
      return
    }
    if (!sameKeys(frame, ['type', 'id', 'inputId', 'kind', 'payload']) || (kind !== 'speak' && kind !== 'perform')) {
      ack('rejected', 'invalid-input')
      return
    }
    if (peer.admitting || peer.pending >= 8) {
      ack('busy', 'capacity')
      return
    }
    peer.admitting = true
    let work: Promise<PlayerView>
    try {
      const current = await frontend.view()
      if (!allowed(peer)) return
      const request = frontendActionRequest(
        { requestId: id, actionId: internalId(inputId), operation: kind, payload },
        current.settings?.inputCharacters ?? 2000,
      )
      const prior = outcome(inputId)
      if (prior.state === 'missing') {
        if (current.status === 'paused' || (current.status === 'busy' && !current.canInterrupt)) {
          ack('busy', 'host-busy')
          return
        }
        if (kind === 'perform') {
          const option = current.actions.find(choice => choice.id === request.payload.optionId)
          if (!option || option.kind === 'manage') {
            ack('rejected', 'invalid-option')
            return
          }
        }
      }
      // The formal action layer revalidates the *fresh* option after any intervening change.
      work = frontend.perform(request, { storyOnly: true, stillBound: () => stillBound(peer) })
      peer.pending++
      ack('received')
    } catch (error) {
      ack(error instanceof HostBusyError ? 'busy' : 'rejected', 'invalid-or-conflicting-input')
      return
    } finally {
      peer.admitting = false
    }
    try {
      await work
    } catch {
      // An admitted request is not a commitment. Read the actual evidence, not the thrown value.
    } finally {
      peer.pending--
      if (allowed(peer)) {
        send(peer, { type: 'player.result', id, inputId, ...outcome(inputId) })
        void refresh(peer)
      }
    }
  }

  function receive(peer: Connection, message: RawData, binary: boolean) {
    if (!stillBound(peer) || (peer.ready && !allowed(peer))) return
    if (binary) {
      peer.socket.close(1003)
      return
    }
    let frame: unknown
    try {
      frame = JSON.parse(message.toString())
    } catch {
      peer.socket.close(1007)
      return
    }
    if (!object(frame)) {
      peer.socket.close(1008)
      return
    }
    if (!peer.ready) {
      if (
        !sameKeys(frame, [
          'type',
          'protocolVersion',
          'instanceId',
          'worldId',
          'branchId',
          'playerId',
          'capabilities',
          'client',
        ]) ||
        frame.type !== 'session.hello' ||
        frame.protocolVersion !== 1 ||
        frame.instanceId !== instanceId ||
        frame.worldId !== bound.worldId ||
        frame.branchId !== bound.branchId ||
        frame.playerId !== bound.playerId ||
        !Array.isArray(frame.capabilities) ||
        (devices ? !devices.accepts(frame.capabilities) : frame.capabilities.length !== 0) ||
        !object(frame.client) ||
        !sameKeys(frame.client, ['name', 'version']) ||
        ![frame.client.name, frame.client.version].every(
          value => typeof value === 'string' && value.length > 0 && value.length <= 80,
        )
      ) {
        peer.socket.close(1008)
        return
      }
      const previous = active
      active = peer
      if (previous && previous !== peer) {
        previous.lifetime.abort()
        previous.socket.terminate()
      }
      peer.ready = true
      if (devices) {
        peer.device = devices.bind(
          frame.capabilities as string[],
          currentDeviceScope,
          peer.lifetime.signal,
          update => send(peer, update),
          executionAllowed,
          contextAllowed,
        )
      }
      send(peer, {
        type: 'session.ready',
        protocolVersion: 1,
        instanceId,
        ...bound,
        connectionEpoch: peer.connectionEpoch,
        viewEpoch: peer.viewEpoch,
        permissions,
        ...(peer.device ? { capabilities: peer.device.ready } : {}),
      })
      void refresh(peer)
      return
    }
    if (peer.device?.receive(frame)) return
    if (frame.type === 'player.input') {
      void admit(peer, frame)
      return
    }
    if (
      frame.type === 'player.query' &&
      sameKeys(frame, ['type', 'id', 'inputId']) &&
      isId(frame.id) &&
      isId(frame.inputId)
    ) {
      if (withInput)
        send(peer, { type: 'player.status', id: frame.id, inputId: frame.inputId, ...outcome(frame.inputId) })
      else send(peer, { type: 'protocol.error', id: frame.id, code: 'permission' })
      return
    }
    if (frame.type === 'presentation.subscribe' && sameKeys(frame, ['type', 'version', 'archetypes'])) {
      if (
        !withView ||
        !projectPresentation ||
        frame.version !== 1 ||
        !Array.isArray(frame.archetypes) ||
        frame.archetypes.length > 16 ||
        new Set(frame.archetypes).size !== frame.archetypes.length ||
        !frame.archetypes.every(id => typeof id === 'string' && archetypeId.test(id))
      ) {
        send(peer, { type: 'presentation.unavailable', version: 1 })
        return
      }
      peer.presentation = { archetypes: new Set<string>(frame.archetypes) }
      send(peer, { type: 'presentation.ready', version: 1 })
      refreshPresentation(peer)
      return
    }
    if (frame.type === 'view.resync' && sameKeys(frame, ['type']) && withView) {
      peer.resync = true
      void refresh(peer)
      return
    }
    send(peer, { type: 'protocol.error', code: 'unsupported-message' })
  }

  server.on('upgrade', (request, socket, head) => {
    const authorization = request.headers.authorization
    if (
      request.url !== path ||
      request.method !== 'GET' ||
      request.socket.remoteAddress !== '127.0.0.1' ||
      request.headers.host !== '127.0.0.1:' + port ||
      request.headers.origin !== undefined ||
      request.headers['x-perspectra-instance'] !== instanceId ||
      !authorization ||
      !/^Bearer [a-f0-9]{64}$/.test(authorization) ||
      !timingSafeEqual(secret, Buffer.from(authorization.slice(7), 'hex')) ||
      peers.size >= 4 ||
      !live()
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    wss.handleUpgrade(request, socket, head, ws => {
      const peer: Connection = {
        socket: ws,
        alive: true,
        ready: false,
        connectionEpoch: randomUUID(),
        generation,
        viewEpoch: randomUUID(),
        version: 0,
        reading: false,
        resync: false,
        admitting: false,
        pending: 0,
        lifetime: new AbortController(),
      }
      peers.add(peer)
      const handshake = setTimeout(() => {
        if (!peer.ready) ws.terminate()
      }, handshakeMilliseconds)
      handshake.unref()
      ws.on('error', () => ws.terminate())
      ws.on('pong', () => (peer.alive = true))
      ws.on('message', (data, binary) => receive(peer, data, binary))
      ws.once('close', () => {
        clearTimeout(handshake)
        peer.lifetime.abort()
        peers.delete(peer)
        if (active === peer) active = undefined
      })
    })
  })
  port = await listenOnSafePort(server, '127.0.0.1')
  const projection = setInterval(() => {
    const peer = active
    if (peer && allowed(peer)) {
      peer.device?.sweep()
      void refresh(peer)
    }
  }, 200)
  const heartbeat = setInterval(() => {
    for (const peer of peers) {
      if (!peer.alive) peer.socket.terminate()
      else if (peer.socket.readyState === WebSocket.OPEN) {
        peer.alive = false
        peer.socket.ping()
      }
    }
  }, 15_000)
  projection.unref()
  heartbeat.unref()
  return {
    port,
    instanceId,
    ...bound,
    revoke,
    close(): Promise<void> {
      if (closePromise) return closePromise
      clearInterval(projection)
      clearInterval(heartbeat)
      revoke()
      wss.close()
      closePromise = new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())))
      server.closeAllConnections()
      return closePromise
    },
  }
}
