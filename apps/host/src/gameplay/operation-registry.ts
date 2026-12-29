import {
  bindingSource,
  operationBindings,
  eligible,
  type BindingSource,
  type SettlementHandler,
  type SelectedBinding,
} from './activity-bindings.ts'
import type { ActivityStateRules } from './activity-state.ts'
import type { ActivityState } from '@perspectra/sdk/contracts'
import { checkBindingReference } from './operation-binding-policy.ts'
import { OperationGrantResolver, type OperationGrants } from './operation-grants.ts'
import type { ContentGameplay, OperationBinding } from '@perspectra/sdk'
import type { CompiledWorldManifest } from '@perspectra/core/kernel'
import type { CompiledOperationContract } from './gameplay-contract.ts'
import {
  MESSAGE_DEFINITION_ID,
  type WorldJsonObject,
  type WorldJsonValue,
  type InteractionCatalogV3,
} from '@perspectra/sdk/contracts'
import { gameplayDescriptor, delegatedAvailability, type OperationDescriptor } from './operation-descriptor.ts'
import type { StatusState } from './status-state.ts'

export interface RegisteredModule {
  readonly definition: ContentGameplay
  readonly config: WorldJsonObject
  readonly state: StatusState
  readonly keys: ReadonlySet<string>
}

export interface RegisteredOperation {
  readonly module: RegisteredModule
  readonly definition: ContentGameplay['operations'][number]
  readonly contract: CompiledOperationContract<WorldJsonObject, WorldJsonValue>
}

interface Restriction {
  readonly module: RegisteredModule
  readonly rule: NonNullable<ContentGameplay['restrictions']>[number]
}

interface RegisteredActivity {
  readonly module: RegisteredModule
  readonly definition: NonNullable<ContentGameplay['activities']>[number]
}

export interface WorldOperation extends Omit<OperationDescriptor, 'signature'> {
  readonly signature?: string
  readonly route: 'gameplay' | 'rulebook'
  readonly owner: string
  readonly ownerVersion: string
}

const controls = new Set([
  'move',
  'speak',
  'interact',
  'activity:start',
  'activity:suspend',
  'activity:resume',
  'activity:abandon',
  'activity:escape',
])

/** Shared by all actors for this assembly. Only potentially visible sources are visited during a turn. */
function indexOffers(operations: Iterable<RegisteredOperation>) {
  const world: RegisteredOperation[] = []
  const messages: RegisteredOperation[] = []
  const controls = new Map<string, RegisteredOperation[]>()
  const order = new Map<RegisteredOperation, number>()
  for (const op of operations) {
    const { offer, activity, availability, messageOutcomeField } = op.definition
    if (!offer) continue
    order.set(op, order.size)
    if (activity) {
      const list = controls.get(activity.key) ?? []
      list.push(op)
      controls.set(activity.key, list)
    }
    // The existing message restriction runs before both the activity and the role allowlists.
    if (messageOutcomeField) messages.push(op)
    if (messageOutcomeField || (!activity && availability?.scope !== 'activity')) world.push(op)
  }
  return { world, messages, controls, order }
}

/** One generation of an installed world's rules. Descriptions can be inspected without obtaining the handlers.
 * The host owns the lifecycle. Only a world assembly can install definitions; actor changes do not edit them. */
export class OperationRegistry {
  readonly #gameplay = new Map<string, RegisteredOperation>()
  #providers: ReturnType<typeof indexOffers> | undefined
  readonly #byActor = new Map<string, readonly RegisteredOperation[]>()
  readonly #rules = new Map<string, Set<Restriction>>()
  readonly #byOperation = new Map<string, readonly Restriction[]>()
  #generation = 0

  get generation() {
    return this.#generation
  }

  #invalidate() {
    this.#generation++
    this.#byActor.clear()
    this.#providers = undefined
    this.#byOperation.clear()
    this.#catalog = undefined
  }
  /** Cache static eligibility only. A shortlist never replaces the actor's current binding and rule checks. */
  offerSources(actorId: string, activities: readonly string[] = [], only?: readonly string[]) {
    const index = (this.#providers ??= indexOffers(this.#gameplay.values()))
    const permitted = (op: RegisteredOperation) => this.granted(actorId, op.definition.id)
    const foreground = activities[0]
    const bindings = foreground ? this.#bindings.get(foreground)?.entries : undefined
    const sources = new Set<RegisteredOperation>()
    const add = (op: RegisteredOperation) => {
      if (permitted(op)) sources.add(op)
    }
    if (only !== undefined) {
      for (const op of index.messages) add(op)
      for (const id of only) {
        const op = this.#gameplay.get(id)
        if (!op?.definition.offer || op.definition.activity) continue
        if (op.definition.availability?.scope === 'activity' && !bindings?.get(id)?.some(b => b.mode === 'grant'))
          continue
        add(op)
      }
    } else {
      let world = this.#byActor.get(actorId)
      if (!world) {
        world = Object.freeze(index.world.filter(permitted))
        this.#byActor.set(actorId, world)
      }
      if (!foreground) return world
      for (const op of world) sources.add(op)
      if (bindings)
        for (const [id, group] of bindings) {
          if (!group.some(b => b.mode === 'grant')) continue
          const op = this.#gameplay.get(id)
          if (op?.definition.offer) add(op)
        }
    }
    for (const key of activities) for (const op of index.controls.get(key) ?? []) add(op)
    return Object.freeze([...sources].sort((a, b) => index.order.get(a)! - index.order.get(b)!))
  }
  restrictions(id: string) {
    const key = this.#rules.has(id) || id === 'move' || id === 'speak' ? id : 'interact'
    let rules = this.#byOperation.get(key)
    if (!rules) {
      const targets = new Set(this.#rules.get(key))
      if (key !== 'move' && key !== 'speak') for (const entry of this.#rules.get('interact') ?? []) targets.add(entry)
      rules = Object.freeze([...targets].sort((a, b) => a.rule.id.localeCompare(b.rule.id, 'en')))
      this.#byOperation.set(key, rules)
    }
    return rules
  }
  readonly #descriptions = new Map<string, Map<number, WorldOperation>>()
  readonly #activities = new Map<string, RegisteredActivity>()
  readonly #bindings = new Map<string, BindingSource>()
  readonly #external = new Set<string>()

  markExternal(id: string) {
    this.#assembling()
    this.#external.add(id)
  }
  mountActivity(key: string, rules: ActivityStateRules, settle?: SettlementHandler) {
    this.#assembling()
    if (this.#bindings.has(key)) throw new TypeError('GAMEPLAY_BINDING_AMBIGUOUS: ' + key)
    this.#bindings.set(key, bindingSource(key, rules.bindings, settle, rules))
    this.#invalidate()
  }
  get hasBindings() {
    return this.#bindings.size > 0
  }
  bindings(key: string) {
    return this.#bindings.get(key)
  }
  /** No foreground means ordinary world access. False means a foreground restriction without fallback. */
  select(
    foreground: readonly [string, ActivityState] | undefined,
    actorId: string,
    id: string,
    version: number,
  ): SelectedBinding | false | undefined {
    if (!foreground) return
    const [key, state] = foreground
    if (!state.game.active || !state.participants.includes(actorId)) return
    const owner = this.#bindings.get(key),
      group = owner?.entries.get(id)
    if (!owner || !group) return
    const binding = group.find(b => version === b.operation.version && eligible(b, state, actorId))
    if (!binding) return false
    return { owner, binding, state }
  }
  /** Activity-only business actions require an eligible grant. Legacy activity controls
   * already have their own participant and turn checks and cannot be re-bound. */
  inScope(id: string, selected: SelectedBinding | false | undefined) {
    if (selected === false) return false
    const definition = this.#gameplay.get(id)?.definition
    return definition?.availability?.scope !== 'activity' || !!definition.activity || selected?.binding.mode === 'grant'
  }
  /** Host preflight runs after delegated providers describe operations, before device attachment and Genesis.
   * Native definitions are still pending. Inspect just the referenced declarations without installing handlers. */
  preflightBindings(
    bindings: readonly OperationBinding[],
    modules: readonly ContentGameplay[],
    source: 'mounted' | 'snapshot' = 'mounted',
  ) {
    if (!bindings.length) return
    const native = new Map(modules.flatMap(module => module.operations.map(op => [op.id, op] as const)))
    for (const binding of bindings) {
      const { id } = binding.operation
      const definition = native.get(id)
      // A read-only story snapshot has neither live status delegates nor communication providers.
      // Generated status operations are already available here and must still pass the same checks.
      if (
        source === 'snapshot' &&
        !definition &&
        !this.known(id) &&
        (id === MESSAGE_DEFINITION_ID || id.startsWith('status:'))
      )
        continue
      this.#checkBinding(binding, definition)
    }
  }

  #checkBinding(binding: OperationBinding, native?: RegisteredOperation['definition']) {
    const { id, version } = binding.operation
    const op = native ? gameplayDescriptor(native) : this.describe(id, version)
    checkBindingReference(
      binding,
      op,
      this.#external.has(id) || !!(native ?? this.get(id)?.definition)?.messageOutcomeField,
    )
  }
  #validateBindings(pending?: (id: string) => boolean) {
    for (const { entries } of this.#bindings.values())
      for (const group of entries.values())
        for (const binding of group) {
          const { id, version } = binding.operation
          if (pending?.(id) && !this.describe(id, version)) continue
          this.#checkBinding(binding)
        }
  }
  #catalog: readonly WorldOperation[] | undefined
  #grants = new OperationGrantResolver()
  #configured = false
  configureGrants(source: OperationGrants) {
    this.#assembling()
    if (this.#configured) throw new TypeError('GAMEPLAY_GRANTS_ALREADY_INSTALLED')
    this.#grants = new OperationGrantResolver(source)
    this.#configured = true
    this.#invalidate()
  }
  get hasGrants() {
    return this.#configured
  }
  validateGrants(pending: ReadonlySet<string>) {
    this.#grants.validate(id => this.#descriptions.has(id) || pending.has(id))
  }
  granted(actorId: string, id: string) {
    if (!this.#grants.allows(actorId, id, this.describe(id)?.availability.access ?? 'everyone')) return false
    return (
      !this.get(id)?.definition.messageOutcomeField || this.#grants.allows(actorId, MESSAGE_DEFINITION_ID, 'everyone')
    )
  }
  validateRestrictions(definition: ContentGameplay, pending?: (id: string) => boolean) {
    for (const rule of definition.restrictions ?? [])
      if (rule.operations.some(id => !this.known(id) && !pending?.(id)))
        throw new TypeError('GAMEPLAY_RESTRICTION_TARGET_MISSING: ' + rule.id)
  }
  #sealed = false
  #closed = false

  constructor(manifest: CompiledWorldManifest) {
    const catalog = manifest.interactionCatalog as InteractionCatalogV3 | undefined
    for (const { ref } of catalog?.definitions ?? [])
      this.delegate({
        id: ref.id,
        version: ref.version,
        label: ref.id,
        kind: 'interaction',
        owner: 'core',
        ownerVersion: String(ref.version),
      })
  }

  get sealed() {
    return this.#sealed
  }

  list() {
    return (this.#catalog ??= Object.freeze(
      [...this.#descriptions.values()].flatMap(versions =>
        [...versions.values()].sort((a, b) => a.version - b.version),
      ),
    ))
  }

  describe(id: string, version?: number) {
    const versions = this.#descriptions.get(id)
    if (!versions) return
    if (version !== undefined) return versions.get(version)
    if (versions.size === 1) return versions.values().next().value
  }
  /** A declared computation is never reachable by looking up a public operation. */
  get(id: string) {
    return this.#gameplay.get(id)
  }
  has(id: string) {
    return this.#gameplay.has(id)
  }
  values() {
    return this.#gameplay.values()
  }
  activity(key: string) {
    return this.#activities.get(key)
  }
  known(id: string) {
    return controls.has(id) || this.#descriptions.has(id)
  }

  #assembling() {
    if (this.#closed || this.#sealed) throw new Error('gameplay assembly has completed')
  }

  // Core, status and legacy activity definitions keep their existing selected rulebook as the executor.
  delegate(entry: Pick<WorldOperation, 'id' | 'version' | 'kind' | 'label' | 'owner' | 'ownerVersion'>) {
    this.#assembling()
    const versions = this.#descriptions.get(entry.id) ?? new Map<number, WorldOperation>()
    if (controls.has(entry.id) || this.has(entry.id) || versions.has(entry.version))
      throw new TypeError('GAMEPLAY_DUPLICATE_OPERATION: ' + entry.id)
    const availability = delegatedAvailability(entry.kind)
    versions.set(entry.version, Object.freeze({ ...entry, route: 'rulebook' as const, availability }))
    this.#descriptions.set(entry.id, versions)
    this.#invalidate()
  }

  register(module: RegisteredModule, operations: readonly RegisteredOperation[]) {
    this.#assembling()
    const rows = operations.map(op =>
      Object.freeze({
        ...gameplayDescriptor(op.definition),
        route: 'gameplay' as const,
        owner: module.definition.id,
        ownerVersion: module.definition.version,
      }),
    )
    const ids = new Set<string>()
    for (const entry of rows) {
      if (ids.has(entry.id) || this.known(entry.id)) throw new TypeError('GAMEPLAY_DUPLICATE_OPERATION: ' + entry.id)
      ids.add(entry.id)
    }
    const activities = module.definition.activities ?? []
    const sources: BindingSource[] = []
    for (const activity of activities) {
      const { key } = activity
      if (this.#activities.has(key) || this.#bindings.has(key))
        throw new TypeError('GAMEPLAY_DUPLICATE_ACTIVITY: ' + key)
      const bindings = operationBindings(activity.bindings, activity.operations, activity.behavior?.phases)
      if (bindings.length) sources.push(bindingSource(key, bindings, activity.settle))
    }
    for (const source of sources) this.#bindings.set(source.key, source)
    for (const [index, op] of operations.entries()) {
      const descriptor = rows[index]!
      this.#descriptions.set(descriptor.id, new Map([[descriptor.version, descriptor]]))
      this.#gameplay.set(descriptor.id, op)
    }
    const restricted = (module.definition.restrictions ?? []).map(rule => ({ rule, module }))
    for (const entry of restricted)
      for (const id of entry.rule.operations) {
        const rules = this.#rules.get(id) ?? new Set<Restriction>()
        rules.add(entry)
        this.#rules.set(id, rules)
      }
    for (const definition of activities) this.#activities.set(definition.key, { module, definition })
    this.#invalidate()
    return () => {
      for (const op of operations) {
        if (this.#gameplay.get(op.definition.id) !== op) continue
        this.#descriptions.delete(op.definition.id)
        this.#gameplay.delete(op.definition.id)
      }
      for (const entry of restricted)
        for (const id of entry.rule.operations) {
          const rules = this.#rules.get(id)
          rules?.delete(entry)
          if (!rules?.size) this.#rules.delete(id)
        }
      for (const { key } of activities)
        if (this.#activities.get(key)?.module === module) {
          this.#activities.delete(key)
          this.#bindings.delete(key)
        }
      this.#invalidate()
    }
  }

  seal(pending?: (id: string) => boolean) {
    // A recovered world may validate its existing committed state more than once.
    if (this.#sealed && !this.#closed) return
    this.#assembling()
    this.#grants.validate(id => this.#descriptions.has(id))
    this.#validateBindings(pending)
    this.#sealed = true
  }
  dispose() {
    if (this.#closed) return
    this.#closed = true
    this.#descriptions.clear()
    this.#gameplay.clear()
    this.#rules.clear()
    this.#activities.clear()
    this.#bindings.clear()
    this.#external.clear()
    this.#invalidate()
  }
}
