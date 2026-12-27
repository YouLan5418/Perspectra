import Ajv from 'ajv'
import { WorldStore, type ExternalActionEntry } from '@perspectra/core/store'
import { hashWorldJson, type WorldAddress, type WorldEventDraft } from '@perspectra/sdk/contracts'
import { PACK_CONFIG_BYTE_LIMIT } from '@perspectra/world-pack'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { canonicalizeWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RulebookResolution, RulebookResolutionContext } from '@perspectra/core/kernel'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { parseEventWitnesses, worldEventType } from '@perspectra/sdk'
import {
  CAPABILITY_PENDING,
  MissingCapabilityError,
  type AsyncReceiptPolicy,
  type CapabilityCatalog,
  type CapabilityOutcome,
  type CapabilityRequirement,
  type CapabilitySession,
  type InboundObservationPolicy,
} from '../host-capabilities.ts'
import { activityProgress } from '@perspectra/core'
import { actorWorldView } from '../gameplay/world-view.ts'
import type { ActivitiesRuntime } from './activities-runtime.ts'
import type { CapabilityContextPolicy, CapabilityContextProof } from '@perspectra/sdk'
import type { WorldRoundSnapshot } from '@perspectra/core'
import type { StatusRuntime, ContextAdmission } from './status-runtime.ts'
import { knownStatusView } from '@perspectra/sdk/contracts'
import {
  currentReceiptActivity,
  externalActionReceiptType,
  receiptActivityRevision,
} from './external-action-receipts.ts'

const object = (value: unknown): WorldJsonObject => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected pack module object')
  return value as WorldJsonObject
}
const name = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,40}$/u.test(value)
function contextPolicies(value: unknown, allowedActors: readonly string[]): readonly CapabilityContextPolicy[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) throw new TypeError('Invalid capability contexts')
  const seen = new Set<string>()
  const ajv = new Ajv({ strict: true })
  return value.map(entry => {
    const row = object(entry)
    const { key, scope, maxAgeMs } = row
    const characters = row.characters ?? (scope === 'public' ? [...allowedActors] : undefined)
    const schema = object(row.schema)
    if (
      Object.keys(row).some(key => !['key', 'scope', 'characters', 'maxAgeMs', 'schema'].includes(key)) ||
      typeof key !== 'string' ||
      !name(key) ||
      seen.has(key) ||
      (scope !== 'public' && scope !== 'character') ||
      !Array.isArray(characters) ||
      !characters.length ||
      characters.length > 16 ||
      new Set(characters).size !== characters.length ||
      !characters.every(id => typeof id === 'string' && allowedActors.includes(id)) ||
      typeof maxAgeMs !== 'number' ||
      !Number.isSafeInteger(maxAgeMs) ||
      maxAgeMs < 100 ||
      maxAgeMs > 60000 ||
      schema.type !== 'object'
    )
      throw new TypeError('Invalid context slot or module audience')
    ajv.compile(schema)
    seen.add(key)
    return { key, scope, maxAgeMs, characters: characters as string[], schema }
  })
}
function mergeContexts(a: readonly CapabilityContextPolicy[] = [], b: readonly CapabilityContextPolicy[] = []) {
  const combined = new Map(a.map(row => [row.key, row]))
  for (const row of b) {
    const previous = combined.get(row.key)
    if (
      previous &&
      (previous.scope !== row.scope ||
        previous.maxAgeMs !== row.maxAgeMs ||
        hashWorldJson('context-slot', previous.schema) !== hashWorldJson('context-slot', row.schema))
    )
      throw new TypeError('Conflicting capability context slot')
    combined.set(
      row.key,
      previous ? { ...row, characters: [...new Set([...previous.characters, ...row.characters])] } : row,
    )
  }
  if (combined.size > 8) throw new TypeError('Too many capability context slots')
  return [...combined.values()]
}
function observationPolicies(value: unknown, pack: CompiledWorldPackV5): readonly InboundObservationPolicy[] {
  if (!Array.isArray(value) || !value.length || value.length > 16)
    throw new TypeError('Expected 1–16 external observation policies')
  const types = new Set<string>()
  return value.map(entry => {
    const policy = object(entry),
      type = worldEventType(policy.type)
    const wakeCharacters = policy.wakeCharacters === undefined ? [] : policy.wakeCharacters
    if (
      Object.keys(policy).some(key => !['type', 'location', 'audience', 'wakeCharacters', 'idleWake'].includes(key)) ||
      typeof policy.location !== 'string' ||
      !pack.content.locations.some(location => location.locationId === policy.location) ||
      !Array.isArray(wakeCharacters) ||
      wakeCharacters.length > 8 ||
      new Set(wakeCharacters).size !== wakeCharacters.length ||
      !wakeCharacters.every(id => typeof id === 'string' && pack.content.characters.some(c => c.characterId === id)) ||
      types.has(type) ||
      (policy.idleWake !== undefined &&
        (typeof policy.idleWake !== 'boolean' || (policy.idleWake && !wakeCharacters.length))) ||
      type === externalActionReceiptType
    )
      throw new TypeError('Invalid or duplicate external observation policy: ' + type)
    types.add(type)
    return {
      type,
      location: policy.location,
      witnesses: parseEventWitnesses(
        policy.audience === undefined ? 'scene' : policy.audience,
        pack.content.entities.map(entity => entity.entityId),
      ),
      wakeCharacters: wakeCharacters as string[],
      ...(policy.idleWake === true ? { idleWake: true } : {}),
    }
  })
}
function asyncReceiptPolicies(value: unknown): readonly AsyncReceiptPolicy[] {
  if (!Array.isArray(value) || !value.length || value.length > 16)
    throw new TypeError('Expected 1–16 async receipt policies')
  const methods = new Set<string>()
  return value
    .map(entry => {
      const row = object(entry),
        method = row.method
      if (
        Object.keys(row).some(
          key =>
            !['method', 'wakeCharacter', 'idleWake', 'deadlineMs', 'dataSchema', 'onReceipt', 'activityPoint'].includes(
              key,
            ),
        ) ||
        typeof method !== 'string' ||
        !name(method) ||
        methods.has(method) ||
        (row.wakeCharacter !== undefined && typeof row.wakeCharacter !== 'boolean') ||
        (row.idleWake !== undefined && (typeof row.idleWake !== 'boolean' || (row.idleWake && !row.wakeCharacter))) ||
        (row.onReceipt !== undefined && typeof row.onReceipt !== 'boolean') ||
        (row.activityPoint !== undefined && (!name(row.activityPoint) || row.onReceipt !== true)) ||
        (row.onReceipt === true && row.dataSchema === undefined) ||
        (row.deadlineMs !== undefined &&
          (typeof row.deadlineMs !== 'number' ||
            !Number.isSafeInteger(row.deadlineMs) ||
            row.deadlineMs < 1000 ||
            row.deadlineMs > 3_600_000))
      )
        throw new TypeError('Invalid or duplicate async receipt method')
      methods.add(method)
      const dataSchema = row.dataSchema === undefined ? undefined : object(row.dataSchema)
      if (dataSchema) new Ajv({ strict: true }).compile(dataSchema)
      return {
        method,
        wakeCharacter: row.wakeCharacter === true,
        ...(row.idleWake === true ? { idleWake: true } : {}),
        ...(row.onReceipt === true ? { onReceipt: true } : {}),
        ...(typeof row.activityPoint === 'string' ? { activityPoint: row.activityPoint } : {}),
        ...(row.deadlineMs === undefined ? {} : { deadlineMs: row.deadlineMs as number }),
        ...(dataSchema === undefined ? {} : { dataSchema }),
      }
    })
    .sort((a, b) => a.method.localeCompare(b.method))
}

/** Host-only proof attached to the status event for the original external dispatch. */
interface ExternalDispatchStamp extends WorldJsonObject {
  readonly actionId: string
  readonly branchId: string
  readonly activityId?: string
  readonly capability: string
  readonly version: string
  readonly method: string
}
export interface ExternalQueueStamp extends ExternalDispatchStamp {
  readonly kind: 'host.queued-external-action/v1'
  readonly allowWake: boolean
}
export type StagedCapabilityOutcome = CapabilityOutcome & {
  readonly queueStamp?: ExternalQueueStamp
  readonly completionStamp?: ExternalDispatchStamp & { readonly kind: 'host.completed-external-action/v1' }
  readonly scopeAdmission?: ContextAdmission
}
export type ModuleContext = {
  readonly view: WorldJsonObject
  readonly proofs: readonly Readonly<{ capability: string; proof: CapabilityContextProof }>[]
}

type ModuleImplementation =
  | { readonly source: string }
  | { readonly module: import('@perspectra/sdk').StatusModuleHooks }
interface Module {
  id: string
  implementation: ModuleImplementation
  characters: string[]
  requirements: CapabilityRequirement[]
  definition: WorldJsonObject
  statusKeys: Set<string>
}
type GeneratedModule = import('@perspectra/sdk').GeneratedStatusModule & { readonly generator: string }
interface ExternalAction {
  module: Module
  action: WorldJsonObject
  localId: string
}
export interface ExternalStatusInput {
  operation: string
  actorId: string
  parameters: WorldJsonObject
  asOfWorldSeq: number | undefined
  bindingId?: string
}

/** Pack modules compose existing status rules; native code and asynchronous execution stay in the host. */
export class PackModules {
  readonly requirements: CapabilityRequirement[] = []
  readonly characters = new Set<string>()
  private readonly modules: Module[] = []
  private readonly external = new Map<string, ExternalAction>()
  private staged: (ExternalStatusInput & { outcome: StagedCapabilityOutcome }) | undefined
  private session: CapabilitySession | undefined
  private status: StatusRuntime | undefined
  private catalog: CapabilityCatalog | undefined

  /** 包内 plugins.json 模块，加上玩法插件直接注册的原生状态模块（无落盘脚本）。 */
  static load(
    packPath: string,
    pack: CompiledWorldPackV5,
    catalog?: CapabilityCatalog,
    generated: readonly GeneratedModule[] = [],
  ): PackModules | undefined {
    const modules = PackModules.read(packPath, pack, generated, catalog)
    for (const requirement of modules?.requirements ?? []) {
      if (
        requirement.required &&
        !catalog?.list().some(p => p.id === requirement.id && p.version === requirement.version)
      )
        throw new MissingCapabilityError(requirement.id + '@' + requirement.version)
    }
    return modules
  }

  /** All declared operations count, including those whose host capability has not yet been selected. */
  static authoringSources(packPath: string, pack: CompiledWorldPackV5, generated: readonly GeneratedModule[]) {
    return PackModules.authoringModules(packPath, pack, generated)?.sources
  }

  /** Read declarations even when an external capability is unavailable. Never attach a session. */
  static authoringModules(packPath: string, pack: CompiledWorldPackV5, generated: readonly GeneratedModule[]) {
    return PackModules.read(packPath, pack, generated)
  }

  private static read(
    packPath: string,
    pack: CompiledWorldPackV5,
    generated: readonly GeneratedModule[],
    catalog?: CapabilityCatalog,
  ): PackModules | undefined {
    const declared = !!pack.plugins?.['pack-scripts'] && pack.assets.some(asset => asset.path === 'plugins.json')
    if (!declared && !generated.length) return undefined
    const items: {
      value: unknown
      native?: import('@perspectra/sdk').StatusModuleHooks
      generator?: string
    }[] = []
    if (declared) {
      const declaration = object(JSON.parse(lockedPackAsset(packPath, pack, 'plugins.json')))
      if (
        Object.keys(declaration).join() !== 'modules' ||
        !Array.isArray(declaration.modules) ||
        declaration.modules.length > 16
      )
        throw new TypeError('Expected at most 16 pack modules')
      items.push(...declaration.modules.map(value => ({ value })))
    }
    for (const entry of generated) {
      items.push({
        value: {
          id: entry.declaration.id,
          characters: [...entry.declaration.characters],
          capabilities: [...(entry.declaration.capabilities ?? [])],
        },
        native: entry.module,
        generator: entry.generator,
      })
    }
    const result = new PackModules(),
      ids = new Set<string>(),
      requirements = new Map<string, CapabilityRequirement>()
    result.catalog = catalog
    for (const { value, native, generator } of items) {
      const item = object(value)
      const validKeys =
        native !== undefined
          ? Object.keys(item).sort().join() === 'capabilities,characters,id'
          : Object.keys(item).sort().join() === 'capabilities,characters,entry,id' &&
            typeof item.entry === 'string' &&
            item.entry.startsWith('plugins/') &&
            item.entry.endsWith('.js')
      if (
        !validKeys ||
        !name(item.id) ||
        !Array.isArray(item.characters) ||
        item.characters.some(
          id => typeof id !== 'string' || !pack.content.characters.some(character => character.characterId === id),
        ) ||
        new Set(item.characters).size !== item.characters.length ||
        !Array.isArray(item.capabilities)
      )
        throw new TypeError('Invalid pack module declaration')
      if (ids.has(String(item.id)))
        throw new TypeError(
          generator === undefined
            ? 'Duplicate pack module: ' + item.id
            : `${generator} 插件生成的模块 ${item.id} 与包内 plugins.json 的模块重名`,
        )
      ids.add(String(item.id))
      const module: Module = {
        id: String(item.id),
        implementation:
          native !== undefined ? { module: native } : { source: lockedPackAsset(packPath, pack, String(item.entry)) },
        characters: item.characters as string[],
        requirements: [],
        definition: {},
        statusKeys: new Set(),
      }
      for (const value of item.capabilities) {
        const requirement = object(value)
        if (
          Object.keys(requirement)
            .filter(key => key !== 'observations' && key !== 'asyncReceipts' && key !== 'contexts')
            .sort()
            .join() !== 'config,id,required,version' ||
          !name(requirement.id) ||
          typeof requirement.version !== 'string' ||
          typeof requirement.required !== 'boolean'
        )
          throw new TypeError('Invalid module capability requirement')
        const typed: CapabilityRequirement = {
            id: String(requirement.id),
            version: requirement.version,
            required: requirement.required,
            config: object(requirement.config),
            ...(requirement.contexts === undefined
              ? {}
              : { contexts: contextPolicies(requirement.contexts, module.characters) }),
            ...(requirement.observations === undefined
              ? {}
              : { observations: observationPolicies(requirement.observations, pack) }),
            ...(requirement.asyncReceipts === undefined
              ? {}
              : { asyncReceipts: asyncReceiptPolicies(requirement.asyncReceipts) }),
          },
          prior = requirements.get(typed.id)
        if (
          prior &&
          (prior.version !== typed.version ||
            prior.required !== typed.required ||
            !Buffer.from(canonicalizeWorldJson(prior.config)).equals(
              Buffer.from(canonicalizeWorldJson(typed.config)),
            ) ||
            JSON.stringify(prior.observations) !== JSON.stringify(typed.observations) ||
            JSON.stringify(prior.asyncReceipts) !== JSON.stringify(typed.asyncReceipts))
        )
          throw new TypeError('Conflicting module capability requirement: ' + typed.id)
        const contexts = mergeContexts(prior?.contexts, typed.contexts)
        requirements.set(typed.id, { ...typed, ...(contexts.length ? { contexts } : {}) })
        module.requirements.push(typed)
      }
      module.characters.forEach(id => result.characters.add(id))
      result.modules.push(module)
    }
    result.requirements.push(
      ...[...requirements.values()].map(requirement => ({
        ...requirement,
        characters: [
          ...new Set(
            result.modules
              .filter(module => module.requirements.some(r => r.id === requirement.id))
              .flatMap(module => module.characters),
          ),
        ],
      })),
    )
    return result
  }

  /** 已锁定的脚本模块或原生状态模块及其外部能力可用性。 */
  get sources(): readonly import('@perspectra/sdk').StatusModuleSource[] {
    return this.modules.map(module => {
      const unavailableCapabilities = module.requirements
        .filter(
          requirement =>
            !this.catalog
              ?.list()
              .some(provider => provider.id === requirement.id && provider.version === requirement.version),
        )
        .map(requirement => requirement.id)
      return 'module' in module.implementation
        ? {
            id: module.id,
            module: module.implementation.module,
            characters: [...module.characters],
            unavailableCapabilities,
          }
        : {
            id: module.id,
            source: module.implementation.source,
            characters: [...module.characters],
            unavailableCapabilities,
          }
    })
  }
  describe(status: StatusRuntime): void {
    for (const module of this.modules) {
      module.definition = object(status.moduleDefinitions.find(row => row.id === module.id)?.definition)
      const statuses = module.definition.statuses,
        actions = module.definition.actions
      if (
        Object.keys(module.definition).sort().join() !== 'actions,statuses' ||
        !Array.isArray(statuses) ||
        !Array.isArray(actions)
      )
        throw new TypeError('Pack modules declare statuses and actions')
      module.statusKeys.clear()
      for (const status of statuses) {
        const key = object(status).key
        if (typeof key !== 'string' || !key.startsWith(module.id + '-'))
          throw new TypeError('Module statuses require their module namespace')
        module.statusKeys.add(key)
      }
      for (const value of actions) {
        const action = object(value),
          id = String(action.id),
          operation = module.id + '-' + id
        if (!name(action.id) || !name(operation)) throw new TypeError('Invalid module action ID')
        if ((action.capability === undefined) !== (action.method === undefined))
          throw new TypeError('Capability and method must be declared together')
        if (action.capability !== undefined) {
          const requirement = module.requirements.find(requirement => requirement.id === action.capability)
          if (!requirement || typeof action.method !== 'string')
            throw new TypeError('Module action uses an undeclared capability')
          const installed = this.catalog
            ?.list()
            .find(provider => provider.id === requirement.id && provider.version === requirement.version)
          if (installed && !installed.methods[action.method])
            throw new TypeError('Module action uses an undeclared capability method')
          if (
            requirement.asyncReceipts?.find(row => row.method === action.method)?.onReceipt &&
            !status.hasReceiptModule(module.id)
          )
            throw new TypeError('Author enabled onReceipt but bounded script hook is unavailable: ' + module.id)
          this.external.set(operation, { module, action, localId: id })
        }
      }
    }
    this.status = status
  }
  bind(status: StatusRuntime, session: CapabilitySession): void {
    if (this.status !== status) this.describe(status)
    this.session = session
  }
  allows(operation: string, actorId: string): boolean {
    const row = this.external.get(operation)
    return !row || this.session?.allows(String(row.action.capability), String(row.action.method), actorId) === true
  }
  /** Host-only live ledger query. Consumers receive no action IDs, actor IDs, receipt text, or payloads. */
  readQuarantinedCapabilities?: () => ReadonlySet<string>
  blockedWrites(actorId: string): { operations: ReadonlySet<string>; capabilities: ReadonlySet<string> } {
    const operations = new Set<string>(),
      capabilities = new Set<string>()
    const quarantined = this.readQuarantinedCapabilities?.()
    if (!quarantined?.size || !this.session) return { operations, capabilities }
    for (const [operation, entry] of this.external) {
      const capability = String(entry.action.capability)
      if (
        !quarantined.has(capability) ||
        !entry.module.characters.includes(actorId) ||
        this.session.method(capability, String(entry.action.method))?.spec.effect !== 'external'
      )
        continue
      operations.add(operation)
      capabilities.add(capability)
    }
    return { operations, capabilities }
  }
  get hasContexts() {
    return this.modules.some(module => module.requirements.some(row => row.contexts?.length))
  }
  contextualOperation(operation: string): string | undefined {
    const entry = this.external.get(operation)
    return entry?.module.requirements.some(row => row.contexts?.length) ? entry.module.id : undefined
  }
  contextMatchesProvider(operation: string, context: ModuleContext): boolean {
    const entry = this.external.get(operation)
    // The trusted device may verify only revisions it supplied. V1 does not authorize an operation
    // from a combination of several devices' volatile menus.
    return context.proofs.length > 0 && context.proofs.every(row => row.capability === entry?.action.capability)
  }
  capturedContexts(
    events: readonly import('@perspectra/core/kernel').RulebookEvent[],
    actor: string,
  ): Readonly<Record<string, ModuleContext>> {
    const activity = [...activityProgress(events)].find(
      ([, state]) => state.game.active && state.participants.includes(actor),
    )
    const output: Record<string, ModuleContext> = Object.create(null)
    if (!activity) return output
    for (const module of this.modules) {
      if (!module.characters.includes(actor)) continue
      const view: Record<string, Record<string, WorldJsonObject>> = Object.create(null)
      const proofs: { capability: string; proof: CapabilityContextProof }[] = []
      for (const requirement of module.requirements) {
        for (const slot of requirement.contexts ?? []) {
          if (!slot.characters.includes(actor)) continue
          const snapshot = this.session?.readContext(requirement.id, slot.key, actor, activity[1].id)
          if (!snapshot) continue
          ;(view[requirement.id] ??= Object.create(null))[slot.key] = snapshot.value
          proofs.push({ capability: requirement.id, proof: snapshot.proof })
        }
      }
      if (proofs.length) output[module.id] = { view, proofs }
    }
    return output
  }
  contextStillCurrent(context: ModuleContext, actor: string): boolean {
    return context.proofs.every(({ capability, proof }) => {
      const latest = this.session?.readContext(capability, proof.key, actor, proof.activityId)?.proof
      return (
        latest?.generation === proof.generation &&
        latest.activityEpoch === proof.activityEpoch &&
        latest.revision === proof.revision
      )
    })
  }
  has(operation: string): boolean {
    return this.external.has(operation)
  }
  receiptPolicy(entry: ExternalActionEntry): AsyncReceiptPolicy | undefined {
    const action = this.external.get(entry.operation)
    if (
      action?.action.capability !== entry.capability ||
      action.action.method !== entry.method ||
      !action.module.characters.includes(entry.actorId)
    )
      return undefined
    return action.module.requirements
      .find(policy => policy.id === entry.capability && policy.version === entry.version)
      ?.asyncReceipts?.find(row => row.method === entry.method)
  }
  receiptEffects(
    snapshot: WorldRoundSnapshot,
    address: WorldAddress,
    path: string,
    entry: ExternalActionEntry,
    receipt: WorldJsonObject,
    providerPolicy: AsyncReceiptPolicy,
    activities?: ActivitiesRuntime,
  ): { events: WorldEventDraft[]; allowedMovers?: readonly string[] } {
    if (!providerPolicy.onReceipt) return { events: [] }
    const action = this.external.get(entry.operation)
    const policy = this.receiptPolicy(entry)
    if (!policy?.onReceipt || !this.status || !action) throw new TypeError('EXTERNAL_RECEIPT_HOOK_NOT_BOUND')
    const actorId = entry.actorId
    const activity = currentReceiptActivity(snapshot, entry)
    const world = actorWorldView(path, address, snapshot.manifest, snapshot.events, actorId, snapshot.head.headSeq)
    const evaluated = this.status.receiptModule(
      action.module.id,
      this.status.truth(snapshot.events),
      actorId,
      action.localId,
      receipt,
      activity
        ? {
            ...world,
            activityId: activity[1].id,
            ...receiptActivityRevision(activity[1].revision, entry.activityRevision),
          }
        : world,
    )
    if (evaluated?.status === 'timeout') throw new TypeError('EXTERNAL_RECEIPT_HOOK_TIMEOUT')
    if (evaluated?.status !== 'evaluated') throw new TypeError('EXTERNAL_RECEIPT_HOOK_INVALID')
    if (evaluated.draft === null) return { events: [] }
    // Even status-only changes could otherwise apply a reward from a closed/replaced activity.
    if (entry.activityId !== undefined && !activity) throw new TypeError('EXTERNAL_RECEIPT_ACTIVITY_STALE')
    const result = object(evaluated.draft)
    if (Object.keys(result).some(key => key !== 'status' && key !== 'activity'))
      throw new TypeError('EXTERNAL_RECEIPT_INVALID_DRAFT')
    const events =
      result.status === undefined
        ? []
        : [
            this.status.receiptEvent(
              snapshot.events,
              action.module.statusKeys,
              entry.operation,
              actorId,
              result.status,
              activity?.[0],
            ),
          ]
    if (result.activity === undefined) return { events }
    const next = object(result.activity)
    if (
      !activity ||
      !activities ||
      !policy.activityPoint ||
      next.point !== policy.activityPoint ||
      Object.keys(next).some(key => key !== 'point' && key !== 'data')
    )
      throw new TypeError('EXTERNAL_RECEIPT_POINT_NOT_DECLARED')
    const adjudicated = activities.prepareReceiptPoint(
      activity[0],
      snapshot,
      activity[1],
      actorId,
      entry.actionId,
      entry.activityRevision,
      policy.activityPoint,
      next.data === undefined ? {} : object(next.data),
      events,
    )
    return { events: [...events, ...adjudicated.events], allowedMovers: adjudicated.allowedMovers }
  }
  outcome(input: ExternalStatusInput): StagedCapabilityOutcome | undefined {
    return this.staged &&
      this.staged.operation === input.operation &&
      this.staged.actorId === input.actorId &&
      this.staged.asOfWorldSeq === input.asOfWorldSeq &&
      this.staged.bindingId === input.bindingId &&
      JSON.stringify(this.staged.parameters) === JSON.stringify(input.parameters)
      ? this.staged.outcome
      : undefined
  }
  async execute<T>(
    input: ExternalStatusInput,
    context: RulebookResolutionContext,
    worldPath: string,
    address: import('@perspectra/sdk/contracts').WorldAddress,
    signal: AbortSignal | undefined,
    resolve: () => T,
  ): Promise<T> {
    const entry = this.external.get(input.operation)
    if (!entry || !entry.module.characters.includes(input.actorId) || !this.session || !this.status)
      throw new TypeError('Module action unavailable')
    const world = actorWorldView(
      worldPath,
      address,
      context.manifest,
      context.events,
      input.actorId,
      context.asOfWorldSeq,
    )
    const known = knownStatusView(this.status.known(context.events, input.actorId), input.actorId)
    // Scope an external table to the admitted activity instance, including after a retry starts a new game.
    const activityKeys = entry.action.activities
    const activity = Array.isArray(activityKeys)
      ? [...activityProgress(context.events)].find(
          ([key, state]) =>
            activityKeys.includes(key) && state.game.active && state.participants.includes(input.actorId),
        )
      : undefined
    const contextual = this.contextualOperation(input.operation)
    const target = contextual ? object((context.action.parameters as WorldJsonObject).targetRef) : undefined
    const scopeAdmission = contextual
      ? this.status.contextAdmission(
          context.events,
          input.actorId,
          input.operation,
          input.parameters,
          input.bindingId,
          target?.kind === 'entity' ? String(target.id) : undefined,
        )
      : undefined
    let args: WorldJsonObject
    try {
      args = object(
        this.status.prepareModule(
          entry.module.id,
          known as unknown as WorldJsonObject,
          input.actorId,
          entry.localId,
          input.parameters,
          activity ? { ...world, activityId: activity[1].id } : world,
          scopeAdmission?.context.view,
        ),
      )
    } catch (error) {
      if (scopeAdmission) throw new TypeError('上下文状态操作参数无效。')
      throw error
    }
    const capability = String(entry.action.capability),
      method = String(entry.action.method)
    const asyncReceipt = this.session.receiptPolicy(capability, method)
    const installed = this.session.method(capability, method)
    const external = installed?.spec.effect === 'external'
    const actionId = context.actionId
    if (external && (!actionId || input.asOfWorldSeq === undefined))
      throw new TypeError('External capability action requires its Core action ID and prefix')
    if (Array.isArray(activityKeys) && !activity)
      throw new TypeError('External capability action needs its declared active activity')
    const ledger = external ? WorldStore.externalActionWriter(address) : undefined
    let reserved = false
    if (scopeAdmission && !this.contextStillCurrent(scopeAdmission.context, input.actorId))
      throw new TypeError('外部菜单已更新，请重新选择。')
    const expectedContext = scopeAdmission?.context.proofs
      .filter(row => row.capability === capability)
      .map(row => row.proof)
    const outcome = await this.session.invoke(
      capability,
      method,
      args,
      input.actorId,
      signal,
      actionId,
      ledger
        ? () => {
            reserved = ledger.reserveExternalAction(address, {
              actionId: actionId!,
              capability,
              method,
              version: installed!.version,
              actorId: input.actorId,
              operation: input.operation,
              baseSeq: input.asOfWorldSeq!,
              ...(activity ? { activityId: activity[1].id, activityRevision: activity[1].revision } : {}),
              argumentsHash: hashWorldJson('external-action-arguments', args),
              deadlineMs: Date.now() + (asyncReceipt?.policy.deadlineMs ?? 120_000),
              asyncReceipt: asyncReceipt !== undefined,
            })
            if (!reserved) throw new TypeError('外部执行结果尚未确认，该能力暂不能执行写操作，可继续其他游戏操作。')
            return true
          }
        : undefined,
      expectedContext,
    )
    // A reservation can be the entire external write. Preserve its queued presentation, including
    // the ban on calling resolve, but don't wait for an execution receipt that will never exist.
    const awaitingReceipt = outcome.completion === 'queued' && !installed?.spec.reservationOnly
    if (ledger && reserved && !awaitingReceipt) {
      const refused = outcome.completion === 'rejected'
      const terminal = {
        actionId: actionId!,
        outcome: refused ? 'not-executed' : 'applied',
      }
      ledger.acceptExternalTerminal(
        address,
        actionId!,
        terminal,
        hashWorldJson('external-action-terminal', terminal),
        'invoke',
        refused ? 'none' : 'pending',
      )
    }
    // Construct both proofs here. Provider extras never become Host commit metadata.
    const stamp =
      ledger && reserved && installed && actionId
        ? {
            capability,
            method,
            actionId,
            branchId: address.branchId,
            version: installed.version,
            ...(activity ? { activityId: activity[1].id } : {}),
          }
        : undefined
    this.staged = {
      ...input,
      outcome:
        outcome.completion === 'rejected'
          ? { completion: 'rejected', data: null }
          : {
              completion: outcome.completion,
              data: outcome.data,
              ...(stamp && awaitingReceipt
                ? {
                    queueStamp: {
                      ...stamp,
                      kind: 'host.queued-external-action/v1' as const,
                      allowWake: asyncReceipt?.policy.wakeCharacter === true,
                    },
                  }
                : {}),
              ...(stamp && !awaitingReceipt
                ? {
                    completionStamp: { ...stamp, kind: 'host.completed-external-action/v1' as const },
                  }
                : {}),
            },
    }
    if (scopeAdmission) this.staged.outcome = { ...this.staged.outcome, scopeAdmission }
    try {
      return resolve()
    } finally {
      this.staged = undefined
    }
  }
  async resolveAction(
    context: RulebookResolutionContext,
    worldPath: string,
    address: import('@perspectra/sdk/contracts').WorldAddress,
    signal: AbortSignal,
    resolve: () => RulebookResolution,
  ): Promise<RulebookResolution> {
    const initial = resolve()
    if (initial.reason !== CAPABILITY_PENDING) return initial
    const parameters = object(context.action.parameters),
      definition = object(parameters.definitionRef)
    return this.execute(
      {
        operation: String(definition.id).slice('status:'.length),
        actorId: String(context.characterId),
        parameters: object(parameters.arguments),
        asOfWorldSeq: context.asOfWorldSeq,
        ...(this.contextualOperation(String(definition.id).slice('status:'.length))
          ? { bindingId: String(parameters.bindingId) }
          : {}),
      },
      context,
      worldPath,
      address,
      signal,
      resolve,
    )
  }
}

export function lockedPackAsset(packPath: string, pack: CompiledWorldPackV5, entry: string): string {
  const lock = pack.assets.find(asset => asset.path === entry)
  if (!lock) throw new TypeError('Pack plugin asset is not declared: ' + entry)
  const file = resolve(packPath, entry)
  if (!lstatSync(file).isFile() || relative(realpathSync(packPath), realpathSync(file)).replaceAll('\\', '/') !== entry)
    throw new TypeError('Pack plugin asset must be inside the pack')
  const bytes = readFileSync(file)
  if (
    bytes.length > PACK_CONFIG_BYTE_LIMIT ||
    bytes.length !== lock.size ||
    'sha256:' + createHash('sha256').update(bytes).digest('hex') !== lock.contentHash
  )
    throw new TypeError('Pack plugin asset differs from the compiled asset')
  return bytes.toString('utf8')
}
