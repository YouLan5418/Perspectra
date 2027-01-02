import Ajv, { type ValidateFunction } from 'ajv'
import { Service, type Context } from '@deepseek-ai/cordis'
import { peripheralRegistration } from './peripheral-registration.ts'
import { hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type {
  CapabilitiesApi,
  CapabilityActionReceipt,
  CapabilityContextPolicy,
  CapabilityContextProof,
  CapabilityContextSnapshot,
  CapabilityListing,
  CapabilityMethod,
  CapabilityObservation,
  CapabilityObservationReceipt,
  CapabilityOutcome,
  CapabilityProvider,
  CapabilityService,
  CapabilitySubmissionReceipt,
  CapabilityWorld,
  Witness,
} from '@perspectra/sdk'

// The plugin-facing shapes live in the SDK so the host cannot drift from what plugin authors are promised.
export type { CapabilityMethod, CapabilityOutcome, CapabilityProvider, CapabilityWorld }

export const CAPABILITY_PENDING = 'HOST_CAPABILITY_PENDING'

export function validConflictResources(effect: unknown, resources: unknown): boolean {
  return (
    resources === undefined ||
    (effect === 'external' &&
      Array.isArray(resources) &&
      resources.length >= 1 &&
      resources.length <= 8 &&
      new Set(resources).size === resources.length &&
      [...resources].every(id => typeof id === 'string' && /^[a-z][a-z0-9:_-]{0,40}$/u.test(id)))
  )
}

interface CheckpointRecord {
  readonly capability: string
  readonly version: string
  readonly checkpointId: string
  readonly token: string
  readonly digest: string
}

export function checkpointDigest(capability: string, version: string, checkpointId: string, token: string) {
  if (
    typeof checkpointId !== 'string' ||
    !checkpointId.trim() ||
    typeof token !== 'string' ||
    !token.trim() ||
    Buffer.byteLength(token) > 4096
  )
    throw new TypeError('Invalid external checkpoint')
  return hashWorldJson('external-checkpoint/v1', { capability, version, checkpointId, token })
}

/** A pack's required capability has no installed provider; the world must not open. */
export class MissingCapabilityError extends TypeError {
  constructor(readonly capability: string) {
    super('Required capability unavailable: ' + capability)
  }
}

export interface InboundObservationPolicy {
  readonly type: string
  readonly location: string
  readonly witnesses: readonly Witness[]
  readonly privateRecipients?: readonly string[]
  readonly wakeCharacters: readonly string[]
  readonly idleWake?: boolean
}
export interface AsyncReceiptPolicy {
  readonly method: string
  readonly wakeCharacter: boolean
  readonly idleWake?: boolean
  readonly deadlineMs?: number
  readonly dataSchema?: WorldJsonObject
  readonly onReceipt?: boolean
  readonly activityPoint?: string
  readonly createTemplates?: readonly string[]
  readonly containers?: readonly string[]
  readonly removeTemplates?: readonly string[]
  readonly allowMoveActors?: boolean
  readonly componentKeys?: readonly string[]
}
export interface BoundReceiptSource {
  readonly id: string
  readonly version: string
  readonly methods: ReadonlyMap<string, AsyncReceiptPolicy>
  readonly characters: readonly string[]
}
export type CapabilityHostWorld = Omit<
  CapabilityWorld,
  'submitObservation' | 'submitActionReceipt' | 'isActionQueued' | 'contextSlots'
> & {
  readonly isCommittedExternalAction?: (source: BoundReceiptSource, actionId: string, activityId: string) => boolean
  readonly submitExternalObservation?: (
    source: { readonly id: string; readonly version: string; readonly characters?: readonly string[] },
    policy: InboundObservationPolicy,
    observation: CapabilityObservation,
    signal: AbortSignal,
  ) => Promise<CapabilityObservationReceipt>
  readonly submitExternalActionReceipt?: (
    source: BoundReceiptSource,
    receipt: CapabilityActionReceipt,
    signal: AbortSignal,
  ) => Promise<CapabilitySubmissionReceipt>
}
export interface CapabilityRequirement {
  readonly id: string
  readonly version: string
  readonly required: boolean
  readonly config: WorldJsonObject
  readonly characters?: readonly string[]
  readonly observations?: readonly InboundObservationPolicy[]
  readonly asyncReceipts?: readonly AsyncReceiptPolicy[]
  readonly contexts?: readonly CapabilityContextPolicy[]
}
export interface CapabilityCatalog {
  list(): readonly CapabilityListing[]
  attach(world: CapabilityHostWorld, requirements: readonly CapabilityRequirement[]): Promise<CapabilitySession>
}

// Key by the Host's copies: replacement providers and new worlds may reuse names with different schemas.
const methodChecks = new WeakMap<CapabilityMethod, { args: ValidateFunction; result: ValidateFunction }>()
const receiptChecks = new WeakMap<AsyncReceiptPolicy, ValidateFunction>()

function methodValidators(method: CapabilityMethod, compiler?: Ajv) {
  const cached = methodChecks.get(method)
  if (cached) return cached
  const ajv = compiler ?? new Ajv({ strict: true })
  const checks = { args: ajv.compile(method.arguments), result: ajv.compile(method.result) }
  methodChecks.set(method, checks)
  return checks
}

function receiptValidator(policy: AsyncReceiptPolicy) {
  if (!policy.dataSchema) return
  const cached = receiptChecks.get(policy)
  if (cached) return cached
  const check = new Ajv({ strict: true }).compile(policy.dataSchema)
  receiptChecks.set(policy, check)
  return check
}

/** Replay may supply a policy without opening a live provider. */
export function validateReceiptData(policy: AsyncReceiptPolicy, data: unknown): boolean {
  return receiptValidator(policy)?.(data) === true
}

// FrontendActions retains validation messages. Never allow a native probe error to masquerade as player input.
function probe<T>(id: string, operation: string, read: () => T): T {
  try {
    return read()
  } catch (cause) {
    throw new Error('外部能力 ' + id + ' 的 ' + operation + ' 操作失败。', { cause })
  }
}

/** A rule has explicitly supplied a reason for its own actor. Provider exceptions
 * and status validation failures never acquire this marker. */
export class StatusOperationRefusal extends TypeError {}

/** A direct Host caller can explain a local rule failure after an acknowledged
 * execution. Player transports always receive the fixed settlement diagnostic. */
export class ExternalResultUnknownError extends Error {
  readonly publicMessage: string

  constructor(error?: unknown, applied = false) {
    const code = error instanceof Error && Object.getOwnPropertyDescriptor(error, 'publicCode')?.value
    const detail = code === 'ENGINE_REQUEST_FAILED' || code === 'MCP_BRIDGE_RESULT_UNKNOWN' ? ' ' + code : ''
    const publicMessage = applied
      ? '外部操作已执行，本地结算尚未确认，请先核对，勿自动重试。'
      : 'EXTERNAL_RESULT_UNKNOWN' + detail + '：外部执行结果尚未确认，请先核对，勿自动重试。'
    super(applied && error instanceof StatusOperationRefusal ? publicMessage + ' ' + error.message : publicMessage, {
      cause: error,
    })
    this.publicMessage = publicMessage
  }
}

/** Native providers are trusted. Their game sessions still receive only explicitly bound host operations. */
export class HostCapabilities extends Service implements CapabilityCatalog, CapabilitiesApi {
  private readonly providers = new Map<string, CapabilityProvider>()
  private readonly sessions = new Set<CapabilitySession>()
  private closed = false
  constructor(ctx: Context) {
    super(ctx, 'capabilities')
    ctx.effect(() => async () => {
      this.closed = true
      this.providers.clear()
      await Promise.all([...this.sessions].map(session => session.close()))
    })
  }
  get register() {
    return peripheralRegistration(this.ctx, this.addProvider)
  }
  private readonly addProvider = (provider: CapabilityProvider): (() => Promise<void>) => {
    if (this.closed) throw new Error('Capability catalog is closed')
    if (
      !/^[a-z][a-z0-9-]{0,40}$/u.test(provider.id) ||
      !provider.version ||
      provider.version.length > 80 ||
      typeof provider.open !== 'function' ||
      (provider.supportsCheckpoint !== undefined && typeof provider.supportsCheckpoint !== 'boolean') ||
      !Object.keys(provider.methods).length
    )
      throw new TypeError('Invalid capability provider')
    if (this.providers.has(provider.id)) throw new TypeError('Duplicate capability provider: ' + provider.id)
    const installed = { ...provider, methods: structuredClone(provider.methods) }
    const ajv = new Ajv({ strict: true })
    for (const [name, method] of Object.entries(installed.methods)) {
      if (
        !/^[a-z][a-z0-9-]{0,40}$/u.test(name) ||
        !['read', 'external'].includes(method.effect) ||
        !validConflictResources(method.effect, method.conflictResources) ||
        (method.reservationOnly !== undefined && (method.effect !== 'external' || method.reservationOnly !== true)) ||
        method.arguments.type !== 'object' ||
        (method.timeoutMs !== undefined &&
          (!Number.isSafeInteger(method.timeoutMs) || method.timeoutMs < 100 || method.timeoutMs > 20_000))
      )
        throw new TypeError('Invalid capability method')
      methodValidators(method, ajv)
    }
    this.providers.set(provider.id, installed)
    return async () => {
      if (this.providers.get(provider.id) !== installed) return
      this.providers.delete(provider.id)
      await Promise.all([...this.sessions].map(session => session.cancelProvider(provider.id)))
    }
  }
  readonly list = () =>
    [...this.providers.values()].map(({ id, version, methods, supportsCheckpoint }) => ({
      id,
      version,
      methods: structuredClone(methods),
      ...(supportsCheckpoint === true ? { supportsCheckpoint } : {}),
    }))
  readonly attach = async (
    world: CapabilityHostWorld,
    requirements: readonly CapabilityRequirement[],
  ): Promise<CapabilitySession> => {
    if (this.closed) throw new Error('Capability catalog is closed')
    const session = await CapabilitySession.open(
      world,
      requirements,
      this.providers,
      current => this.sessions.delete(current),
      current => this.sessions.add(current),
    )
    if (this.closed) {
      await session.close()
      throw new Error('Capability catalog is closed')
    }
    return session
  }
}

// Match the Host plugin lifecycle limits. Method timeoutMs is a separate dispatch budget.
async function awaitLifecycle(work: Promise<void>, phase: 'open' | 'close', signal?: AbortSignal) {
  const interrupted = Promise.withResolvers<never>()
  const cancel = () => interrupted.reject(new Error('Capability was unloaded during initialization'))
  const timer = setTimeout(
    () => interrupted.reject(new Error('Capability ' + phase + ' timed out')),
    phase === 'open' ? 10_000 : 2_000,
  )
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    if (signal?.aborted) cancel()
    await Promise.race([work, interrupted.promise])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

async function closeService(service: CapabilityService) {
  // The async boundary also isolates a synchronous throw from a misbehaving close.
  await awaitLifecycle(service.close(), 'close')
}

export class CapabilitySession {
  private readonly bindings = new Map<
    string,
    {
      provider: CapabilityProvider
      service: CapabilityService
      required: boolean
      lifetime: AbortController
      characters: readonly string[]
      receiptPolicies: ReadonlyMap<string, AsyncReceiptPolicy>
    }
  >()
  private readonly lifetime = new AbortController()
  private closed = false
  // 卸载设备后仍保留其外部写历史，不能因绑定消失而误判可恢复。
  private readonly external = new Set<string>()
  private readonly active = new Set<AbortController>()
  private opening: string | undefined
  private closing?: Promise<void>
  private constructor(private readonly disposed: (session: CapabilitySession) => void) {}
  static async open(
    world: CapabilityHostWorld,
    requirements: readonly CapabilityRequirement[],
    providers: ReadonlyMap<string, CapabilityProvider>,
    disposed: (session: CapabilitySession) => void,
    track?: (session: CapabilitySession) => void,
  ) {
    const session = new CapabilitySession(disposed)
    track?.(session)
    try {
      for (const requirement of requirements) {
        const provider = providers.get(requirement.id)
        if (!provider || provider.version !== requirement.version) {
          if (requirement.required) throw new MissingCapabilityError(requirement.id + '@' + requirement.version)
          continue
        }
        const lifetime = new AbortController()
        const submit = world.submitExternalObservation
        const policies = new Map(requirement.observations?.map(policy => [policy.type, structuredClone(policy)]))
        const submitReceipt = world.submitExternalActionReceipt
        const receiptPolicies = new Map(
          requirement.asyncReceipts?.map(policy => [policy.method, structuredClone(policy)]),
        )
        if (
          [...receiptPolicies.keys()].some(
            method => !Object.hasOwn(provider.methods, method) || provider.methods[method]?.effect !== 'external',
          )
        )
          throw new TypeError('Async receipts require a declared external method: ' + provider.id)
        for (const policy of receiptPolicies.values()) {
          if (provider.methods[policy.method]?.reservationOnly)
            throw new TypeError('A reservation-only method cannot also accept async receipts: ' + provider.id)
          receiptValidator(policy)
        }
        const characters = [...(requirement.characters ?? [])]
        const receiptSource = { id: provider.id, version: provider.version, methods: receiptPolicies, characters }
        const isCommitted = world.isCommittedExternalAction
        const boundWorld: CapabilityWorld = {
          worldVersion: world.worldVersion,
          ...(world.capabilityScope ? { capabilityScope: Object.freeze({ ...world.capabilityScope }) } : {}),
          address: structuredClone(world.address),
          ...(requirement.contexts?.length && world.contextActivity
            ? {
                contextSlots: structuredClone(requirement.contexts),
                contextActivity: () =>
                  session.closed || lifetime.signal.aborted ? undefined : world.contextActivity?.(),
              }
            : {}),
          ...(submit && policies.size
            ? {
                submitObservation: async (observation: CapabilityObservation, signal?: AbortSignal) => {
                  if (session.closed || lifetime.signal.aborted) return { admission: 'unavailable' as const }
                  const policy = policies.get(observation?.type)
                  if (!policy) throw new TypeError('Observation type is not bound to this capability')
                  return submit(
                    { id: requirement.id, version: requirement.version, characters },
                    policy,
                    observation,
                    AbortSignal.any([session.lifetime.signal, lifetime.signal, ...(signal ? [signal] : [])]),
                  )
                },
              }
            : {}),
          ...(isCommitted && receiptPolicies.size
            ? {
                isActionQueued: (actionId: string, method: string, activityId: string, signal?: AbortSignal) => {
                  if (session.closed || lifetime.signal.aborted || signal?.aborted) return false
                  if ([actionId, activityId].some(id => typeof id !== 'string' || !id.trim() || id.length > 256))
                    return false
                  const policy = receiptPolicies.get(method)
                  return (
                    policy !== undefined &&
                    isCommitted({ ...receiptSource, methods: new Map([[method, policy]]) }, actionId, activityId)
                  )
                },
              }
            : {}),
          ...(submitReceipt && receiptPolicies.size
            ? {
                submitActionReceipt: async (receipt: CapabilityActionReceipt, signal?: AbortSignal) => {
                  if (session.closed || lifetime.signal.aborted) return { admission: 'unavailable' as const }
                  return submitReceipt(
                    receiptSource,
                    receipt,
                    AbortSignal.any([session.lifetime.signal, lifetime.signal, ...(signal ? [signal] : [])]),
                  )
                },
              }
            : {}),
          requestCharacter: (characterId, signal) => {
            if (session.closed || lifetime.signal.aborted)
              return Promise.reject(new Error('Capability session is closed'))
            if (!requirement.characters?.includes(characterId))
              return Promise.reject(new TypeError('Character is not bound to this capability'))
            return world.requestCharacter(
              characterId,
              AbortSignal.any([session.lifetime.signal, lifetime.signal, ...(signal ? [signal] : [])]),
            )
          },
        }
        session.opening = requirement.id
        const opening = Promise.resolve(provider.open(boundWorld, structuredClone(requirement.config))).then(
          service => {
            // An open that ignored cancellation must never resurrect its session.
            if (session.closed) {
              void closeService(service).catch(() =>
                console.error('[外部能力 ' + provider.id + '] 迟到的服务清理失败。'),
              )
              return
            }
            session.bindings.set(requirement.id, {
              provider,
              service,
              required: requirement.required,
              lifetime,
              characters,
              receiptPolicies,
            })
            if (providers.get(requirement.id) !== provider)
              throw new Error('Capability was unloaded during initialization')
            const offline = probe(provider.id, 'availability', () => service.availability?.()) === 'offline'
            if (requirement.required && offline)
              throw new MissingCapabilityError(requirement.id + '@' + requirement.version)
          },
        )
        await awaitLifecycle(opening, 'open', session.lifetime.signal)
        session.lifetime.signal.throwIfAborted()
        session.opening = undefined
        // An offline write provider does not make its past external state rewindable.
        if (policies.size > 0 || Object.values(provider.methods).some(method => method.effect === 'external'))
          session.external.add(provider.id)
      }
      return session
    } catch (error) {
      await session.close()
      throw error
    }
  }
  get externalEffects(): boolean {
    return this.external.size > 0
  }
  methodConflictResources(id: string, method: string): readonly string[] | undefined {
    return this.method(id, method)?.spec.conflictResources
  }
  private checkpointBinding(id: string) {
    const binding = this.bindings.get(id)
    if (this.closed || !binding || binding.lifetime.signal.aborted || binding.provider.supportsCheckpoint !== true)
      return
    const { service, provider, lifetime } = binding
    const checkpoint = service.checkpoint
    if (
      !checkpoint ||
      typeof checkpoint.capture !== 'function' ||
      typeof checkpoint.restore !== 'function' ||
      service.availability?.() === 'offline' ||
      ('available' in checkpoint && checkpoint.available === false)
    )
      return
    return { capability: id, version: provider.version, checkpoint, lifetime }
  }
  /** 无外部写设备时为真。任一写设备（含入站观察）卸载、离线或缺少钩子时禁止协同恢复。 */
  get allExternalCheckpointCapable(): boolean {
    return [...this.external].every(id => !!this.checkpointBinding(id))
  }
  private checkpointBindings(signal?: AbortSignal) {
    if (this.closed) throw new Error('Capability session is closed')
    signal?.throwIfAborted()
    return [...this.external].sort().map(id => {
      const binding = this.checkpointBinding(id)
      if (!binding) throw new Error('External checkpoint unavailable: ' + id)
      const abort = AbortSignal.any([this.lifetime.signal, binding.lifetime.signal, ...(signal ? [signal] : [])])
      return { ...binding, abort }
    })
  }
  async captureCheckpoints(checkpointId: string, signal?: AbortSignal) {
    if (typeof checkpointId !== 'string' || !checkpointId.trim()) throw new TypeError('Invalid external checkpoint')
    const records = []
    for (const { capability, version, checkpoint, abort } of this.checkpointBindings(signal)) {
      abort.throwIfAborted()
      const { token, digest } = await checkpoint.capture(checkpointId, abort)
      abort.throwIfAborted()
      if (digest !== undefined && (typeof digest !== 'string' || !digest.trim()))
        throw new TypeError('Invalid provider checkpoint digest')
      records.push({
        capability,
        version,
        checkpointId,
        token,
        digest: checkpointDigest(capability, version, checkpointId, token),
        capturedAt: new Date().toISOString(),
      })
    }
    if (!this.allExternalCheckpointCapable) throw new Error('External checkpoint unavailable')
    return records
  }
  async restoreCheckpoints(records: readonly CheckpointRecord[], signal?: AbortSignal) {
    const bindings = this.checkpointBindings(signal)
    if (records.length !== bindings.length) throw new TypeError('External checkpoint set mismatch')
    const byId = new Map(records.map(record => [record.capability, record]))
    // 所有记录先完整核验，避免遇到坏记录时前面的设备已经回退。
    const plan = bindings.map(({ capability, version, checkpoint, abort }) => {
      const record = byId.get(capability)
      if (
        !record ||
        record.version !== version ||
        record.checkpointId !== records[0]?.checkpointId ||
        record.digest !== checkpointDigest(capability, version, record.checkpointId, record.token)
      )
        throw new TypeError('External checkpoint mismatch')
      return { checkpoint, abort, checkpointId: record.checkpointId, token: record.token, digest: record.digest }
    })
    for (const { checkpoint, abort, checkpointId, token, digest } of plan) {
      abort.throwIfAborted()
      await checkpoint.restore(checkpointId, token, digest, abort)
      abort.throwIfAborted()
    }
    if (!this.allExternalCheckpointCapable) throw new Error('External checkpoint unavailable')
  }
  receiptPolicy(id: string, method: string): { version: string; policy: AsyncReceiptPolicy } | undefined {
    const binding = this.bindings.get(id),
      policy = binding?.receiptPolicies.get(method)
    return binding && policy ? { version: binding.provider.version, policy } : undefined
  }
  method(id: string, method: string): { version: string; spec: CapabilityMethod } | undefined {
    const binding = this.bindings.get(id)
    const spec = binding?.provider.methods[method]
    return binding && spec ? { version: binding.provider.version, spec } : undefined
  }
  /** Creator-facing bindings contain no operator methods or role grants and never probe a device. */
  creatorBindings() {
    if (this.closed) return []
    return [...this.bindings.values()].flatMap(({ provider, lifetime }) =>
      lifetime.signal.aborted ? [] : [{ id: provider.id, version: provider.version }],
    )
  }
  operatorMethods() {
    return [...this.bindings.values()].map(({ provider, service, receiptPolicies }) => ({
      id: provider.id,
      version: provider.version,
      availability: probe(provider.id, 'availability', () => service.availability?.()) ?? 'not-observed',
      methods: Object.entries(provider.methods).map(([name, method]) => ({
        name,
        effect: method.effect,
        timeoutMs: method.timeoutMs ?? 10_000,
        asyncReceipt: receiptPolicies.has(name),
      })),
    }))
  }
  allows(id: string, method: string, actorId: string): boolean {
    const binding = this.bindings.get(id)
    return (
      this.has(id, method) &&
      !!binding?.characters.includes(actorId) &&
      probe(id, 'availability', () => binding.service.availability?.()) !== 'offline' &&
      probe(id, 'permitsActor', () => binding.service.permitsActor?.(method, actorId)) !== false
    )
  }
  readContext(id: string, key: string, actorId: string, activityId: string): CapabilityContextSnapshot | undefined {
    const binding = this.bindings.get(id)
    if (this.closed || !binding || binding.lifetime.signal.aborted || !binding.characters.includes(actorId)) return
    return probe(id, 'readContext', () => binding.service.readContext?.(key, actorId, activityId))
  }
  cancelPending(): void {
    for (const controller of this.active) controller.abort()
  }
  has(id: string, method: string): boolean {
    return (
      !this.closed &&
      !!this.bindings.get(id)?.provider.methods[method] &&
      !this.bindings.get(id)!.lifetime.signal.aborted
    )
  }
  async cancelProvider(id: string): Promise<void> {
    const binding = this.bindings.get(id)
    if (this.opening === id || (this.opening && binding?.required)) return this.close()
    if (!binding) return
    this.bindings.delete(id)
    binding.lifetime.abort()
    await closeService(binding.service)
  }
  async invoke(
    id: string,
    method: string,
    args: WorldJsonObject,
    actorId: string,
    signal?: AbortSignal,
    actionId?: string,
    beforeDispatch?: () => boolean,
    expectedContext?: readonly CapabilityContextProof[],
  ): Promise<CapabilityOutcome> {
    const binding = this.bindings.get(id),
      spec = binding?.provider.methods[method]
    if (!binding || !spec || !this.has(id, method))
      throw new TypeError('Capability method unavailable: ' + id + '/' + method)
    if (!binding.characters.includes(actorId)) throw new TypeError('Actor is not bound to this capability session')
    if (!this.allows(id, method, actorId)) return { completion: 'rejected', data: null }
    const checks = methodValidators(spec)
    if (!checks.args(args)) throw new TypeError('Capability arguments do not match the declared schema')
    const controller = new AbortController()
    const abort = AbortSignal.any([
      controller.signal,
      this.lifetime.signal,
      binding.lifetime.signal,
      ...(signal ? [signal] : []),
      AbortSignal.timeout(spec.timeoutMs ?? 10_000),
    ])
    abort.throwIfAborted()
    if (spec.effect === 'external' && beforeDispatch && !beforeDispatch()) return { completion: 'rejected', data: null }
    this.active.add(controller)
    let onAbort!: () => void
    try {
      const outcome = await Promise.race([
        binding.service.invoke(method, structuredClone(args), actorId, abort, actionId, expectedContext),
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(abort.reason)
          abort.addEventListener('abort', onAbort, { once: true })
          if (abort.aborted) onAbort()
        }),
      ])
      abort.throwIfAborted()
      if (
        outcome &&
        ['completed', 'queued', 'rejected'].includes(outcome.completion) &&
        !(spec.reservationOnly && outcome.completion === 'completed') &&
        (outcome.completion === 'rejected' ? outcome.data === null : checks.result(outcome.data)) &&
        Buffer.byteLength(JSON.stringify(outcome), 'utf8') <= 65_536
      )
        return structuredClone(outcome)
    } catch (error) {
      // Reservation errors are outside this block. Once dispatched, only an explicit refusal proves no effect.
      if (spec.effect === 'external') throw new ExternalResultUnknownError(error)
      if (abort.aborted) throw new Error('Capability request cancelled')
      throw new Error('外部能力 ' + id + ' 的 ' + method + ' 操作失败。', { cause: error })
    } finally {
      this.active.delete(controller)
      if (onAbort) abort.removeEventListener('abort', onAbort)
    }
    if (spec.effect === 'external') throw new ExternalResultUnknownError()
    throw new TypeError('Capability returned an invalid outcome')
  }
  close(): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    const bindings = [...this.bindings.values()]
    this.bindings.clear()
    this.closing = Promise.resolve().then(async () => {
      const results = await Promise.allSettled(bindings.map(binding => closeService(binding.service)))
      this.disposed(this)
      for (const result of results) if (result.status === 'rejected') throw result.reason
    })
    this.lifetime.abort()
    return this.closing
  }
}
