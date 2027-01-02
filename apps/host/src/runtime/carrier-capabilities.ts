import { createHash, randomUUID } from 'node:crypto'
import type {
  CapabilityActionReceipt,
  CapabilityContextProof,
  CapabilityListing,
  CapabilityMethod,
  CapabilityObservation,
  CapabilityOutcome,
  CapabilityProvider,
  CapabilityWorld,
} from '@perspectra/sdk'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { CarrierContext } from './carrier-context.ts'
import { checkpointDigest, validConflictResources } from '../host-capabilities.ts'

type RecordValue = Record<string, unknown>
export type CarrierDeviceScope = Readonly<{ tenantId: string; worldId: string; branchId: string; worldVersion: string }>
type Pair = BoundDevice & { context?: CarrierContext; contextGeneration?: string | null }
type BoundDevice = { definition: CapabilityListing; world: CapabilityWorld; deviceScope: string; life: AbortController }
type Connection = {
  readonly life: AbortSignal
  readonly currentScope: () => CarrierDeviceScope | undefined
  readonly send: (message: object) => boolean
  readonly pairs: ReadonlyMap<string, Pair>
  readonly executionAllowed: boolean
  readonly contextAllowed: boolean
  inbound: number
}
type Pending = {
  readonly device: BoundDevice
  readonly connection: Connection
  finish(error: Error | undefined, result?: CapabilityOutcome): void
}
const capabilityName = /^[a-z][a-z0-9-]{0,40}$/u
const versionName = /^[a-z0-9][a-zA-Z0-9.+-]{0,79}$/u
const requestId = /^[a-zA-Z0-9:-]{1,60}$/
const boundedId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 256
function object(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function keys(row: RecordValue, allowed: readonly string[]) {
  return Object.keys(row).every(key => allowed.includes(key))
}

/** Operator JSON only; the existing Cordis registry compiles and validates these concrete method schemas. */
export function carrierDefinitions(value: unknown): readonly CapabilityListing[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) throw new TypeError('Invalid Carrier definitions')
  const ids = new Set<string>()
  return value.map(entry => {
    if (
      !object(entry) ||
      !keys(entry, ['id', 'version', 'methods', 'supportsCheckpoint']) ||
      (entry.supportsCheckpoint !== undefined && typeof entry.supportsCheckpoint !== 'boolean') ||
      typeof entry.id !== 'string' ||
      !capabilityName.test(entry.id) ||
      ids.has(entry.id) ||
      typeof entry.version !== 'string' ||
      !versionName.test(entry.version) ||
      !object(entry.methods) ||
      !Object.keys(entry.methods).length ||
      Object.keys(entry.methods).length > 16
    )
      throw new TypeError('Invalid Carrier provider definition')
    ids.add(entry.id)
    const methods = Object.fromEntries(
      Object.entries(entry.methods).map(([name, spec]) => {
        if (
          !capabilityName.test(name) ||
          !object(spec) ||
          !keys(spec, ['effect', 'arguments', 'result', 'timeoutMs', 'conflictResources']) ||
          !validConflictResources(spec.effect, spec.conflictResources) ||
          (spec.effect !== 'read' && spec.effect !== 'external') ||
          !object(spec.arguments) ||
          spec.arguments.type !== 'object' ||
          !object(spec.result) ||
          (spec.timeoutMs !== undefined &&
            (typeof spec.timeoutMs !== 'number' ||
              !Number.isSafeInteger(spec.timeoutMs) ||
              spec.timeoutMs < 100 ||
              spec.timeoutMs > 20000))
        )
          throw new TypeError('Invalid Carrier method definition')
        return [name, structuredClone(spec) as unknown as CapabilityMethod]
      }),
    )
    return {
      id: entry.id,
      version: entry.version,
      methods,
      ...(entry.supportsCheckpoint === true ? { supportsCheckpoint: true } : {}),
    }
  })
}
const identity = ({ id, version }: CapabilityListing) => id + '@' + version
const deviceToken = (scope: CarrierDeviceScope, definition: CapabilityListing) =>
  createHash('sha256')
    .update(JSON.stringify([scope.tenantId, scope.worldId, scope.branchId, scope.worldVersion, identity(definition)]))
    .digest('hex')
const notDispatched: CapabilityOutcome = { completion: 'rejected', data: null }
const uncertain = () => new Error('Carrier reply unavailable after dispatch; do not resend')

/** A thin Cordis provider and per-connection request router. No game effects or receipt journal live here. */
export class CarrierDevices {
  readonly #definitions: Map<string, CapabilityListing>
  readonly #bindings = new Map<string, Set<BoundDevice>>()
  readonly #pending = new Map<string, Pending>()
  readonly #checkpoints = new Map<string, { connection: Connection; finish(frame?: RecordValue): void }>()
  #connection: Connection | undefined

  constructor(definitions: readonly CapabilityListing[]) {
    this.#definitions = new Map(definitions.map(row => [identity(row), structuredClone(row)]))
  }

  providers(): readonly CapabilityProvider[] {
    return [...this.#definitions.values()].map(definition => ({
      ...structuredClone(definition),
      open: async world => {
        const deviceScope = deviceToken({ ...world.address, worldVersion: world.worldVersion }, definition)
        const device = { definition, world, deviceScope, life: new AbortController() }
        const bindings = this.#bindings.get(deviceScope) ?? new Set<BoundDevice>()
        bindings.add(device)
        this.#bindings.set(deviceScope, bindings)
        const connected = () => this.#checkpointConnection(device) !== undefined
        return {
          ...(definition.supportsCheckpoint
            ? {
                checkpoint: {
                  // 世界先挂载、设备后配对，连接状态仅影响检查点就绪性。
                  get available() {
                    return connected()
                  },
                  capture: async (checkpointId: string, signal: AbortSignal) => {
                    const frame = await this.#checkpoint(device, checkpointId, signal)
                    if (
                      typeof frame.token !== 'string' ||
                      (frame.digest !== undefined && (typeof frame.digest !== 'string' || !frame.digest.trim()))
                    )
                      throw new TypeError('Invalid Carrier checkpoint')
                    return {
                      token: frame.token,
                      digest: checkpointDigest(definition.id, definition.version, checkpointId, frame.token),
                    }
                  },
                  restore: async (checkpointId: string, token: string, digest: string, signal: AbortSignal) => {
                    if (digest !== checkpointDigest(definition.id, definition.version, checkpointId, token))
                      throw new TypeError('Invalid Carrier checkpoint digest')
                    await this.#checkpoint(device, checkpointId, signal, token)
                  },
                },
              }
            : {}),
          invoke: (method, args, actorId, signal, actionId, expectedContext) =>
            this.#invoke(device, method, args, actorId, signal, actionId, expectedContext),
          readContext: (key, actorId, activityId) => {
            const connection = this.#connection
            const pair = connection?.pairs.get(identity(definition))
            if (connection && pair?.world === world && this.#usable(connection, pair))
              return pair.context?.read(key, actorId, activityId)
          },
          close: async () => {
            device.life.abort()
            bindings.delete(device)
            if (!bindings.size) this.#bindings.delete(deviceScope)
          },
        }
      },
    }))
  }

  accepts(claims: unknown[]): claims is string[] {
    return (
      claims.length <= this.#definitions.size &&
      new Set(claims).size === claims.length &&
      claims.every(claim => typeof claim === 'string' && this.#definitions.has(claim))
    )
  }

  bind(
    claims: readonly string[],
    currentScope: Connection['currentScope'],
    life: AbortSignal,
    send: Connection['send'],
    executionAllowed: boolean,
    contextAllowed: boolean,
  ) {
    const paired = new Map<string, Pair>()
    const scope = currentScope()
    const ready = claims.map(key => {
      const definition = this.#definitions.get(key)!
      const { id, version } = definition
      const deviceScope = scope ? deviceToken(scope, definition) : undefined
      const bound = deviceScope ? this.#bindings.get(deviceScope) : undefined
      const device = bound?.size === 1 ? [...bound][0] : undefined
      const context =
        device && contextAllowed && device.world.contextSlots?.length ? new CarrierContext(device.world) : undefined
      const menu = context ? { contextGeneration: context.contextGeneration } : {}
      if (device) paired.set(key, { ...device, ...(context ? { context, ...menu } : {}) })
      return { id, version, registered: true, online: !!device, ...(device ? { deviceScope } : {}), ...menu }
    })
    const connection = { life, currentScope, send, pairs: paired, inbound: 0, executionAllowed, contextAllowed }
    for (const pending of this.#checkpoints.values()) pending.finish()
    this.#connection = connection
    life.addEventListener(
      'abort',
      () => {
        if (this.#connection === connection) this.#connection = undefined
      },
      { once: true },
    )
    return {
      ready,
      receive: (frame: RecordValue) => this.#receive(connection, frame),
      sweep: () => {
        for (const pair of paired.values()) {
          if (!pair.context || !this.#usable(connection, pair)) continue
          // Reads and incoming frames may already have observed a switch. Compare to the last advertised token.
          const contextGeneration = pair.context.contextGeneration
          if (contextGeneration === pair.contextGeneration) continue
          const notice = {
            type: 'capability.context_scope',
            id: randomUUID(),
            capabilityId: pair.definition.id,
            version: pair.definition.version,
            deviceScope: pair.deviceScope,
            contextGeneration,
          }
          if (send(notice)) pair.contextGeneration = contextGeneration
        }
      },
    }
  }

  #usable(connection: Connection, device: BoundDevice): boolean {
    if (this.#connection !== connection || connection.life.aborted || device.life.signal.aborted) return false
    const scope = connection.currentScope()
    return (
      !!scope &&
      device.deviceScope === deviceToken(scope, device.definition) &&
      this.#bindings.get(device.deviceScope)?.size === 1
    )
  }

  #checkpointConnection(device: BoundDevice) {
    const connection = this.#connection
    return connection?.executionAllowed &&
      connection.pairs.get(identity(device.definition))?.life === device.life &&
      this.#usable(connection, device)
      ? connection
      : undefined
  }

  async #checkpoint(device: BoundDevice, checkpointId: string, signal: AbortSignal, token?: string) {
    const connection = this.#checkpointConnection(device)
    if (!connection || this.#checkpoints.size >= 32 || !checkpointId.trim())
      throw new Error('Carrier checkpoint unavailable')
    const { id: capabilityId, version } = device.definition
    const id = randomUUID()
    const type = token === undefined ? 'capability.checkpoint_capture' : 'capability.checkpoint_restore'
    const abort = AbortSignal.any([signal, connection.life, device.life.signal, AbortSignal.timeout(10_000)])
    abort.throwIfAborted()
    return new Promise<RecordValue>((resolve, reject) => {
      const onAbort = () => finish()
      const finish = (frame?: RecordValue) => {
        if (!this.#checkpoints.delete(id)) return
        abort.removeEventListener('abort', onAbort)
        if (
          !frame ||
          this.#checkpointConnection(device) !== connection ||
          frame.type !== type + 'd' ||
          frame.capabilityId !== capabilityId ||
          frame.version !== version ||
          frame.deviceScope !== device.deviceScope ||
          (frame.checkpointId !== undefined && frame.checkpointId !== checkpointId) ||
          !keys(frame, [
            'type',
            'id',
            'capabilityId',
            'version',
            'deviceScope',
            'checkpointId',
            ...(token === undefined ? ['token', 'digest'] : ['ok']),
          ]) ||
          (token !== undefined && frame.ok !== true)
        )
          reject(new Error('Carrier checkpoint failed'))
        else resolve(frame)
      }
      this.#checkpoints.set(id, { connection, finish })
      abort.addEventListener('abort', onAbort, { once: true })
      try {
        if (
          !connection.send({
            type,
            id,
            capabilityId,
            version,
            deviceScope: device.deviceScope,
            checkpointId,
            ...(token === undefined ? {} : { token }),
          })
        )
          finish()
      } catch {
        finish()
      }
    })
  }

  #invoke(
    device: BoundDevice,
    method: string,
    args: WorldJsonObject,
    actorId: string,
    signal: AbortSignal,
    actionId?: string,
    expectedContext?: readonly CapabilityContextProof[],
  ): Promise<CapabilityOutcome> {
    const connection = this.#connection
    const paired = connection?.pairs.get(identity(device.definition))
    if (
      !connection?.executionAllowed ||
      paired?.world !== device.world ||
      !this.#usable(connection, device) ||
      this.#pending.size >= 32 ||
      signal.aborted
    )
      return Promise.resolve(notDispatched)
    const expected = expectedContext?.map(({ generation, activityEpoch, ...proof }) => ({
      ...proof,
      contextGeneration: paired.contextGeneration,
      validForMs: paired.context?.remaining({ ...proof, generation, activityEpoch }) ?? 0,
    }))
    if (expected?.some(row => row.validForMs <= 0)) return Promise.resolve(notDispatched)
    const { id: capabilityId, version } = device.definition
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const abort = AbortSignal.any([signal, connection.life, device.life.signal])
      const onAbort = () => finish(uncertain())
      const finish: Pending['finish'] = (error, result) => {
        if (!this.#pending.delete(id)) return
        abort.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(result!)
      }
      this.#pending.set(id, { device, connection, finish })
      abort.addEventListener('abort', onAbort, { once: true })
      try {
        const wrote = connection.send({
          type: 'capability.invoke',
          id,
          capabilityId,
          version,
          deviceScope: device.deviceScope,
          method,
          actorId,
          actionId,
          arguments: args,
          ...(expected?.length ? { expectedContext: expected } : {}),
        })
        if (!wrote) finish(undefined, notDispatched)
      } catch {
        // A transport error after entering send cannot prove that no bytes reached the device.
        finish(uncertain())
      }
    })
  }

  #queued(pair: Pair, actionId: string, method: string, activityId: string, signal: AbortSignal) {
    try {
      return pair.world.isActionQueued?.(actionId, method, activityId, signal) === true
    } catch {
      return false
    }
  }

  #receive(connection: Connection, frame: RecordValue): boolean {
    const { type, id, capabilityId, version, deviceScope } = frame
    const checkpoint = typeof id === 'string' ? this.#checkpoints.get(id) : undefined
    if (checkpoint?.connection === connection) {
      checkpoint.finish(frame)
      return true
    }
    if (type === 'capability.checkpoint_captured' || type === 'capability.checkpoint_restored') return true
    if (
      ![
        'capability.result',
        'capability.queued_check',
        'capability.receipt',
        'world.observe',
        'capability.context',
      ].includes(String(type))
    )
      return false
    const pair =
      typeof capabilityId === 'string' && typeof version === 'string'
        ? connection.pairs.get(capabilityId + '@' + version)
        : undefined
    if (
      typeof id !== 'string' ||
      !requestId.test(id) ||
      !pair ||
      pair.deviceScope !== deviceScope ||
      !this.#usable(connection, pair)
    ) {
      connection.send({
        type: 'protocol.error',
        ...(typeof id === 'string' && requestId.test(id) ? { id } : {}),
        code: 'device-not-bound',
      })
      return true
    }
    const header = { id, capabilityId, version, deviceScope }
    if (type === 'capability.context') {
      let admission: 'accepted' | 'stale' | 'unavailable' = 'unavailable'
      try {
        if (connection.contextAllowed) admission = pair.context?.put(frame) ?? 'unavailable'
      } catch {
        /* Invalid proposed menu must never reach logs or storage. */
      }
      connection.send({ type: 'capability.context_ack', ...header, admission })
      return true
    }
    if (!connection.executionAllowed) {
      connection.send({ type: 'protocol.error', id, code: 'permission' })
      return true
    }
    if (type === 'capability.result') {
      const pending = this.#pending.get(id)
      if (
        pending?.connection !== connection ||
        pending.device.world !== pair.world ||
        pending.device.definition !== pair.definition
      )
        return true
      const { completion, data } = frame
      if (
        !keys(frame, ['type', 'id', 'capabilityId', 'version', 'deviceScope', 'completion', 'data']) ||
        !Object.hasOwn(frame, 'data') ||
        (completion !== 'completed' && completion !== 'queued' && completion !== 'rejected') ||
        (completion === 'rejected' && data !== null)
      )
        pending.finish(uncertain())
      else if (completion === 'rejected') pending.finish(undefined, notDispatched)
      else pending.finish(undefined, { completion, data: data as WorldJsonValue })
      return true
    }
    if (type === 'capability.queued_check') {
      const { actionId, method, activityId } = frame
      const queued =
        keys(frame, ['type', 'id', 'capabilityId', 'version', 'deviceScope', 'actionId', 'method', 'activityId']) &&
        boundedId(actionId) &&
        boundedId(activityId) &&
        typeof method === 'string' &&
        Object.hasOwn(pair.definition.methods, method) &&
        pair.definition.methods[method]?.effect === 'external' &&
        this.#queued(pair, actionId, method, activityId, connection.life)
      connection.send({ type: 'capability.queued_result', ...header, queued })
      return true
    }

    const receipt = type === 'capability.receipt'
    const reply = (value: object) => {
      if (this.#usable(connection, pair))
        connection.send({ type: receipt ? 'capability.receipt_ack' : 'world.observe_ack', ...header, ...value })
    }
    if (connection.inbound >= 8) {
      reply({ admission: 'busy' })
      return true
    }
    connection.inbound++
    void (async () => {
      try {
        if (receipt) {
          const input = frame.receipt
          if (
            !keys(frame, ['type', 'id', 'capabilityId', 'version', 'deviceScope', 'receipt']) ||
            !object(input) ||
            !keys(input, ['actionId', 'outcome', 'text', 'wakeCharacter', 'data']) ||
            !boundedId(input.actionId) ||
            (input.outcome !== 'applied' && input.outcome !== 'not-executed')
          )
            return reply({ admission: 'unavailable' })
          return reply(
            (await pair.world.submitActionReceipt?.(input as unknown as CapabilityActionReceipt, connection.life)) ?? {
              admission: 'unavailable',
            },
          )
        }
        const input = frame.observation
        if (
          !keys(frame, ['type', 'id', 'capabilityId', 'version', 'deviceScope', 'observation']) ||
          !object(input) ||
          !keys(input, ['id', 'type', 'text', 'stimulateCharacterIds', 'privateRecipientId'])
        )
          return reply({ admission: 'unavailable' })
        return reply(
          (await pair.world.submitObservation?.(input as unknown as CapabilityObservation, connection.life)) ?? {
            admission: 'unavailable',
          },
        )
      } catch {
        // Data validation failures are local; never relay model/ledger/internal exception details to the device.
        reply({ admission: 'unavailable' })
      } finally {
        connection.inbound--
      }
    })()
    return true
  }
}
