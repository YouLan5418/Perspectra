import { settlementRefusal } from './refusal.ts'
import { admitCandidate, candidateBinding, identifiesOffer } from './operation-admission.ts'
import { proposeSettlement, assertNoAdditionalProgress } from './activity-settlement.ts'
import {
  bindingEnvelope,
  bindingProjection,
  delegatedPrefix,
  isActivityControl,
  type SelectedBinding,
} from './activity-bindings.ts'
import type { ActivityPolicy, ActivityState } from '@perspectra/sdk/contracts'
import { OfferResolver } from './operation-offers.ts'
import type { GameplayPlayerView } from '@perspectra/sdk'
import { assertGameplayServices, type GameplayService } from './required-services.ts'
import Ajv, { type ValidateFunction } from 'ajv'
import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import {
  brandId,
  knownStatusView,
  type BusinessRejection,
  type ActionAffordance,
  canonicalizeWorldJson,
  deterministicId,
  hashWorldJson,
  jsonTextAt,
  MESSAGE_DEFINITION_ID,
  messageParameters,
  type CharacterId,
  type KnownStatus,
  type StatusChange,
  type StatusEventData,
  type StatusTruth,
  type WorldEventDraft,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  resolveSupportedDataVersions,
  type ActivityPoint,
  type GameplayComputation,
  type GameplayDefinition,
  type GameplayEffect,
  type OperationDefinition,
  type OperationResolution,
  type DiceRoll,
  type ActivityHooks,
} from '@perspectra/sdk'
import {
  callPluginSync,
  createPluginCallContext,
  invalidPluginResult,
  isPluginFault,
  type PluginFaultError,
  type WorldInstanceScope,
} from '@perspectra/core/runtime'
import {
  currentLocation,
  MAX_CONTAINER_DEPTH,
  MAX_CONTAINER_DIRECT_CHILDREN,
  MAX_CREATED_ENTITIES_PER_ACTION,
  MAX_LIVE_ENTITIES,
  worldFactIndex,
  type ObjectParent,
  type RulebookEvent,
  type RulebookResolution,
  type RulebookResolver,
} from '@perspectra/core/kernel'
import { withDrafts, type ComponentTarget } from '@perspectra/core/store'
import { ComponentState } from './component-state.ts'
import {
  StatusState,
  statusObject,
  statusExact,
  statusStrings,
  statusData,
  statusSnapshot,
  type StatusSource,
} from './status-state.ts'
import { componentVisibility, statusPlaceView } from './world-view.ts'
import {
  bindStateReferences,
  unlinkStateReferences,
  parseStateReferences,
  projectStateReferences,
  proposeImportedState,
  checkDerivedWrites,
  checkImportedWrites,
  statusSlot,
  type StatusPort,
} from './state-bindings.ts'
import {
  sceneTransitionsForMove,
  activityProgress,
  waitingForLiveChild,
  assertPhysicalEffects,
  deterministicEntityId,
  itemIsReachable,
  adjudicateItemChanges,
  ruledItemChanges,
  type ElapsedDomainSnapshot,
  type PhysicalWriteAuthority,
  type WorldRoundEffects,
  type WorldExecutionEngine,
  type GameplayAccess,
} from '@perspectra/core'
import {
  ActivityStateRules,
  activityPointEmissions,
  activityPointIds,
  isActivityPointId,
  parseActivityAutoStart,
} from './activity-state.ts'
import {
  activityUpdatedEvent,
  activityTransitionPoints,
  attachActivityPoints,
  collectActivityPoints,
  suspendedActivity,
  resumedActivity,
  abandonedActivity,
  escapedActivity,
  activityNoteObservations,
} from './activity-lifecycle.ts'
import { parseActivityOperationResult, checkActivityExpression } from './activity-projection.ts'
import {
  admitStatusOperation,
  parseStatusOffers,
  parseStatusOperationResult,
  statusObservationScope,
} from './status-operations.ts'
import { compileOperationContract, GameplayContractError, gameplayReceiptId } from './gameplay-contract.ts'

import {
  OperationRegistry,
  type RegisteredModule as Module,
  type RegisteredOperation as Operation,
} from './operation-registry.ts'

type RuntimeDefinition = Module['definition']
type Identity = { readonly id: string }
interface Proposal {
  readonly module: Module
  readonly effect: GameplayEffect
  readonly operation: string
  readonly hook: 'handler' | 'afterAction' | 'activityHook'
}
interface Computation {
  readonly actorId: CharacterId
  readonly events: readonly RulebookEvent[]
  readonly operationId: string
  readonly actionId: string
  readonly sourceCycleId?: string
  readonly recipients: readonly string[]
  readonly provenance: WeakMap<object, Proposal>
  creations?: number
  readonly activityKey?: string
  readonly targetId?: string
  presentation?: {
    sceneReaction?: false
    description: string
    scope: NonNullable<RulebookResolution['observationScope']>
  }
  readonly resolveSpeech?: (parameters: WorldJsonObject) => readonly WorldEventDraft[]
}

export interface ActivityDerivation {
  readonly cause?: ActivityPoint['cause']
  readonly onlyPoints?: boolean
  readonly cycleId?: string
  readonly cycle?: boolean
  readonly cycleMoves?: boolean
}

export interface GameplayRuntimeOptions extends GameplayAccess {
  readonly validatePresentation?: (view: GameplayPlayerView) => GameplayPlayerView
  readonly messageChannel?: {
    readonly contacts: (events: readonly RulebookEvent[], actorId: string) => readonly string[]
    readonly resolve: RulebookResolver['resolve']
  }
  readonly activityPolicy?: (
    key: string,
    state: ActivityState,
    actorId: CharacterId,
    events: readonly RulebookEvent[],
  ) => ActivityPolicy | undefined
  readonly operations?: OperationRegistry
  /** Bound status owner for explicit references. The legacy projection below lacks freshness evidence. */
  readonly sharedStatus?: StatusPort
  readonly scope: WorldInstanceScope
  readonly engine: WorldExecutionEngine
  readonly availableServices: readonly GameplayService[]
  readonly projectWorld?: (events: readonly RulebookEvent[], actorId: string) => WorldJsonObject
  /** Full actor-authorized status for a shared status provider; authored state projections remain owned. */
  readonly projectKnownStatus?: (events: readonly RulebookEvent[], actorId: string) => WorldJsonObject
  readonly drawRandom?: () => number
  readonly rollDice?: (expression: string) => DiceRoll
}

function copy<T>(value: T): T {
  canonicalizeWorldJson(value as WorldJsonValue)
  return structuredClone(value)
}
function readonlyData<T>(value: T): T {
  const cloned = copy(value)
  const freeze = (part: unknown): void => {
    if (part && typeof part === 'object') {
      for (const child of Object.values(part)) freeze(child)
      Object.freeze(part)
    }
  }
  freeze(cloned)
  return cloned
}
function stableId(value: string): void {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9.:-]{0,159}$/u.test(value))
    throw new TypeError('GAMEPLAY_ID_INVALID: expected a stable identifier')
}

interface AffordanceViews {
  project(module: Module): WorldJsonObject
  world(): WorldJsonObject
  candidates(value: readonly ActionAffordance[]): readonly ActionAffordance[]
  location(): string | null
}

/** Core-owned registration, projections and synchronous adjudication. It never evaluates script text. */
export class GameplayRuntime {
  readonly #modules = new Map<string, Module>()
  readonly #components = new Map<Module, ComponentState>()
  #stateLinks: ReturnType<typeof bindStateReferences> = new Map()
  readonly #writeOrigins = new WeakMap<WorldEventDraft, ReadonlyMap<string, string>>()
  readonly #characterIds: ReadonlySet<string>
  readonly #locationIds: ReadonlySet<string>
  #afterActions: readonly Module[] = []
  #elapsedModules: readonly Module[] = []
  #withPoints: readonly Module[] = []
  readonly operations: OperationRegistry
  readonly #offerResolver: OfferResolver
  readonly #methods = new Map<object, Operation>()
  readonly #activityValidators = new Map<string, ValidateFunction<WorldJsonValue>>()
  readonly #context
  readonly #disposers: (() => void)[] = []
  #initialized = false
  #closed = false
  readonly #completed = new WeakSet<object>()
  readonly #boundRules = new WeakSet<RulebookResolver>()

  constructor(private readonly options: GameplayRuntimeOptions) {
    this.#context = createPluginCallContext(options.scope)
    this.#characterIds = new Set(options.manifest.characters.map(row => row.characterId))
    this.#locationIds = new Set(options.manifest.locations.map(row => row.locationId))
    this.operations = options.operations ?? new OperationRegistry(options.manifest)
    this.#offerResolver = new OfferResolver(this.operations)
  }
  // Registration and Fiber disposal replace these lists. An in-flight derivation keeps its original order.
  #indexHooks() {
    // 到期模块按注册顺序串联，独立于行动派生钩子的 ID 排序。
    this.#elapsedModules = [...this.#modules.values()].filter(m => m.definition.onTimeElapsed)
    const modules = [...this.#modules.values()]
      .filter(m => m.definition.afterAction || m.definition.activityHooks?.length)
      .sort((a, b) => a.definition.id.localeCompare(b.definition.id, 'en'))
    this.#afterActions = modules.filter(m => m.definition.afterAction)
    this.#withPoints = modules.some(m => m.definition.activityHooks?.length) ? modules : []
  }
  #active(): void {
    this.options.scope.assertActive()
    if (this.#closed) throw new Error('gameplay runtime is closed')
  }
  #world(events: readonly RulebookEvent[], actorId: CharacterId, known = false): WorldJsonObject {
    const world = this.options.projectWorld?.(events, actorId) ?? {
      locationId: currentLocation(events, actorId) ?? null,
    }
    if (known && world.characters) {
      const present = new Set([actorId, ...(Array.isArray(world.characterIds) ? (world.characterIds as string[]) : [])])
      return {
        ...world,
        characters: Object.fromEntries(
          Object.entries(statusObject(world.characters)).filter(([id]) => present.has(id)),
        ) as WorldJsonObject,
      }
    }
    return world
  }
  ownsActivity(key: string): boolean {
    return [...this.#modules.values()].some(module =>
      module.definition.activities?.some(activity => activity.key === key),
    )
  }
  /** Host lifecycle adapters use the same atomic single-layer derivation as public engine calls. */
  deriveActivityControl(
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    operation: string,
    actionId: string,
    main: readonly WorldEventDraft[],
    options: ActivityDerivation = {},
  ): WorldEventDraft[] {
    this.#ready()
    if (operation === 'escape') return []
    if (
      !['start', 'suspend', 'resume', 'abandon'].includes(operation) &&
      !(operation.startsWith('step:') && isActivityPointId(operation.slice(5))) &&
      !(operation.startsWith('receipt:') && isActivityPointId(operation.slice(8)))
    )
      throw new TypeError('invalid lifecycle operation')
    return this.#derive(
      {
        actorId,
        events,
        operationId: 'activity:' + operation,
        actionId,
        recipients: this.#scene(events, actorId),
        provenance: new WeakMap(),
        ...this.#activityScope(events, actorId),
      },
      main,
      null,
      options,
    )
  }
  ownsOperation(id: string): boolean {
    return this.operations.has(id)
  }
  /** Project only registered metadata and the last player offers. No policy, handler or view callback runs. */
  inspectOperations(available: readonly ActionAffordance[]) {
    const offered = new Set(
      available.flatMap(action =>
        (action.interactions ?? []).map(option => (option.definitionRef as WorldJsonObject | undefined)?.id),
      ),
    )
    return [...this.operations.values()]
      .filter(({ definition }) => !definition.activity && !definition.status)
      .map(({ definition, module }) => ({
        id: definition.id,
        label: definition.ui?.label ?? definition.id,
        moduleId: module.definition.id,
        offeredToPlayer: offered.has(definition.id),
      }))
  }
  admitActivityControl(
    events: readonly RulebookEvent[],
    actorId: string,
    operation: string,
    activityKey: string,
  ): void {
    const rejected = this.activityControlRejection(events, actorId, operation, activityKey)
    if (rejected) throw new TypeError(rejected.message)
  }
  activityControlRejection(
    events: readonly RulebookEvent[],
    actorId: string,
    operation: string,
    activityKey: string,
    known = false,
  ) {
    this.#ready()
    if (operation === 'escape') return undefined
    return this.#restrict(events, brandId(actorId, 'CharacterId'), 'activity:' + operation, { activityKey }, known)
  }
  /** Projection/lifecycle adapters invoke the same registered definition and plugin boundary. */
  activityHooks(key: string): ActivityHooks {
    const { module, definition } = this.#activity(key)
    const behavior = definition.behavior
    if (!behavior) throw new TypeError('GAMEPLAY_ACTIVITY_BEHAVIOR_MISSING')
    const wrap = <T>(name: string, work: () => T) => this.#call(module, 'activity.' + name, work)
    const owned = (truth: StatusTruth | null) =>
      truth === null
        ? null
        : {
            public: Object.fromEntries(Object.entries(truth.public).filter(([key]) => module.keys.has(key))),
            characters: Object.fromEntries(
              Object.entries(truth.characters).map(([id, value]) => [
                id,
                Object.fromEntries(Object.entries(value).filter(([key]) => module.keys.has(key))),
              ]),
            ),
          }
    return {
      ...behavior,
      initialize: (input, random) =>
        wrap('initialize', () =>
          behavior.initialize(
            {
              ...copy(input),
              ...(input.truth
                ? { truth: owned(input.truth as unknown as StatusTruth) as unknown as WorldJsonValue }
                : {}),
            },
            random,
          ),
        ),
      policy: (state, actor) => wrap('policy', () => behavior.policy(copy(state), actor)),
      resolve: () => {
        throw new Error('registered activity operations require GameplayRuntime.adjudicate')
      },
      onPublished: () => null,
      ...(behavior.advance
        ? {
            advance: (state, world, truth) =>
              wrap('advance', () => behavior.advance!(copy(state), copy(world), owned(copy(truth)))),
          }
        : {}),
      schedule: state => wrap('schedule', () => behavior.schedule(copy(state))),
      onOutcome: (result, state) => wrap('onOutcome', () => behavior.onOutcome(copy(result), copy(state))),
      ...(behavior.simulate
        ? {
            simulate: (request: Parameters<NonNullable<ActivityHooks['simulate']>>[0]) =>
              wrap('simulate', () => behavior.simulate!(copy(request))),
          }
        : {}),
      ...(behavior.autoStart
        ? {
            autoStart: (truth, world, previous) =>
              wrap('autoStart', () => behavior.autoStart!(owned(copy(truth)), copy(world), copy(previous))),
          }
        : {}),
      ...(behavior.resume
        ? { resume: (state, world) => wrap('resume', () => behavior.resume!(copy(state), copy(world))) }
        : {}),
    }
  }
  #call<T>(module: Module, operation: string, work: () => T): T {
    this.#active()
    return callPluginSync(this.#context, module.definition.id, operation, () => {
      const result = work()
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof Reflect.get(result, 'then') === 'function'
      ) {
        // Native adjudication is synchronous. Observe a rejected async result without accepting it.
        void Promise.resolve(result).catch(() => {})
        throw invalidPluginResult(this.#context, module.definition.id, operation)
      }
      return result
    })
  }

  register<
    TState extends WorldJsonObject,
    const TOperations extends readonly Identity[],
    TConfig extends WorldJsonObject,
    TOutcome extends WorldJsonValue,
    const TMethods extends readonly Identity[] = readonly [],
  >(
    definition: GameplayDefinition<TState, TOperations, TConfig, TOutcome, TMethods>,
    config: TConfig,
    context: Context = this.options.scope.context,
  ): () => void {
    this.#active()
    if (this.operations.sealed) throw new Error('gameplay assembly has completed')
    const filter: unknown = Reflect.get(this.options.scope.context, Context.filter)
    if (typeof filter !== 'function' || !filter(context) || context.fiber.uid === null)
      throw new TypeError('registration context belongs to another world instance')
    stableId(definition.id)
    resolveSupportedDataVersions(definition, definition.id)
    if (this.#modules.has(definition.id)) throw new TypeError('GAMEPLAY_DUPLICATE_MODULE: ' + definition.id)
    const ajv = new Ajv({ strict: true, coerceTypes: false, removeAdditional: false })
    if (!ajv.compile(definition.configSchema)(config)) throw new TypeError('GAMEPLAY_CONFIG_INVALID: ' + definition.id)
    assertGameplayServices(definition, this.options.availableServices)
    // Heterogeneous callbacks are erased only at this checked registration boundary. Author tuples remain typed.
    const raw = definition as unknown as RuntimeDefinition
    for (const activity of raw.activities ?? []) {
      const authored = activity.behavior?.definition.bindings
      if (
        authored !== undefined &&
        hashWorldJson('activity-bindings', authored) !==
          hashWorldJson('activity-bindings', (activity.bindings ?? []) as unknown as WorldJsonValue)
      )
        throw new TypeError('GAMEPLAY_BINDING_MISMATCH: ' + activity.key)
    }
    const data: RuntimeDefinition = {
      ...raw,
      ...(raw.components !== undefined ? { components: readonlyData(raw.components) } : {}),
      states: copy(raw.states ?? []),
      ...(raw.stateReferences === undefined
        ? {}
        : { stateReferences: parseStateReferences(raw.id, raw.stateReferences) }),
      activities: (raw.activities ?? []).map(activity => ({
        ...activity,
        points: activityPointIds(activity.points),
        operations: copy(activity.operations),
        ...(activity.bindings ? { bindings: copy(activity.bindings) } : {}),
        resultSchema: copy(activity.resultSchema),
        ...(activity.behavior
          ? {
              behavior: {
                ...activity.behavior,
                definition: copy({
                  ...activity.behavior.definition,
                  ...(activity.bindings ? { bindings: activity.bindings as unknown as WorldJsonValue } : {}),
                }),
                ...(activity.behavior.phases ? { phases: copy(activity.behavior.phases) } : {}),
              },
            }
          : {}),
      })),
      activityHooks: (raw.activityHooks ?? []).map(hook => {
        stableId(hook.activityKey)
        if (
          !(isActivityPointId(hook.point) || activityTransitionPoints.includes(hook.point)) ||
          typeof hook.derive !== 'function'
        )
          throw new TypeError('GAMEPLAY_ACTIVITY_HOOK_INVALID: ' + raw.id)
        return { ...hook }
      }),
      ...(raw.physicalEffects ? { physicalEffects: readonlyData(raw.physicalEffects) } : {}),
      ...(raw.statusPolicy
        ? {
            statusPolicy: {
              ...raw.statusPolicy,
              characterIds: copy(raw.statusPolicy.characterIds),
              operations: copy(raw.statusPolicy.operations),
            },
          }
        : {}),
      operations: raw.operations.map(operation => ({
        ...operation,
        argumentSchema: copy(operation.argumentSchema),
        resultSchema: copy(operation.resultSchema),
        ...(operation.npc ? { npc: { ...operation.npc } } : {}),
        ...(operation.availability !== undefined ? { availability: readonlyData(operation.availability) } : {}),
        ...(operation.tool !== undefined ? { tool: readonlyData(operation.tool) } : {}),
        ...(operation.ui ? { ui: readonlyData(operation.ui) } : {}),
        ...(operation.activity ? { activity: readonlyData(operation.activity) } : {}),
        ...(operation.status ? { status: copy(operation.status) } : {}),
      })),
      methods: raw.methods ?? [],
      restrictions: (raw.restrictions ?? []).map(rule => ({ ...rule, operations: copy(rule.operations) })),
      wakeupSources: (raw.wakeupSources ?? []).map(source => ({ id: source.id, nominate: source.nominate })),
    }
    if (data.onTimeElapsed !== undefined && typeof data.onTimeElapsed !== 'function')
      throw new TypeError('GAMEPLAY_ON_TIME_ELAPSED_INVALID: ' + data.id)
    const components = data.components !== undefined ? new ComponentState(data.components) : undefined
    if (components && data.components!.some(({ key }) => [...this.#components.values()].some(state => state.has(key))))
      throw new TypeError('GAMEPLAY_DUPLICATE_COMPONENT')
    if (data.physicalEffects) {
      for (const [name, ids] of Object.entries(data.physicalEffects)) statusStrings(ids, name)
    }
    const module: Module = {
      definition: data,
      config: copy(config),
      state: new StatusState(
        { statuses: data.states, operations: data.statusPolicy?.operations ?? [] },
        this.options.manifest.characters.map(row => row.characterId),
        this.options.manifest.entities,
        this.options.manifest.locations.map(row => row.locationId),
      ),
      keys: new Set(data.states!.map(state => state.key)),
    }
    if (module.keys.size && !data.initializeState) throw new TypeError('GAMEPLAY_INITIALIZER_MISSING: ' + data.id)
    const priorKeys = new Set([...this.#modules.values()].flatMap(value => [...value.keys]))
    if (
      data.statusPolicy?.characterIds.some(id => !this.options.manifest.characters.some(row => row.characterId === id))
    )
      throw new TypeError('GAMEPLAY_STATUS_ACTOR_MISSING')
    for (const operation of data.operations)
      if (operation.status && !module.state.operations.some(value => value.id === operation.status!.operationId))
        throw new TypeError('GAMEPLAY_STATUS_OPERATION_MISSING')
    if ([...module.keys].some(key => priorKeys.has(key))) throw new TypeError('GAMEPLAY_DUPLICATE_STATE')
    const oldActivities = new Set(
      [...this.#modules.values()].flatMap(value => (value.definition.activities ?? []).map(activity => activity.key)),
    )
    const activityKeys = (data.activities ?? []).map(activity => activity.key)
    if (new Set(activityKeys).size !== activityKeys.length || activityKeys.some(key => oldActivities.has(key)))
      throw new TypeError('GAMEPLAY_DUPLICATE_ACTIVITY')
    const activityValidators = (data.activities ?? []).map(
      activity => [activity.key, ajv.compile<WorldJsonValue>(activity.resultSchema)] as const,
    )
    const oldRules = new Set(
      [...this.#modules.values()].flatMap(value => (value.definition.restrictions ?? []).map(rule => rule.id)),
    )
    const rules = (data.restrictions ?? []).map(rule => rule.id)
    if (new Set(rules).size !== rules.length || rules.some(id => oldRules.has(id)))
      throw new TypeError('GAMEPLAY_DUPLICATE_RESTRICTION')
    for (const rule of data.restrictions ?? []) stableId(rule.id)
    const existingWakeups = new Set(this.options.engine.wakeupSources().map(source => source.id))
    const wakeupIds = (data.wakeupSources ?? []).map(source => source.id)
    for (const source of data.wakeupSources ?? []) {
      stableId(source.id)
      if (typeof source.nominate !== 'function') throw new TypeError('GAMEPLAY_WAKEUP_INVALID: ' + source.id)
    }
    if (new Set(wakeupIds).size !== wakeupIds.length || wakeupIds.some(id => existingWakeups.has(id)))
      throw new TypeError('GAMEPLAY_DUPLICATE_WAKEUP_SOURCE')
    const ids = [...data.operations, ...(data.methods ?? [])].map(operation => operation.id)
    if (ids.some(id => typeof id !== 'string' || !/[.:]/u.test(id)))
      throw new TypeError('GAMEPLAY_OPERATION_ID_INVALID: expected a namespace')
    if (
      new Set(ids).size !== ids.length ||
      ids.some(id => this.operations.known(id)) ||
      ids.some(id => [...this.#methods.values()].some(method => method.definition.id === id))
    )
      throw new TypeError('GAMEPLAY_DUPLICATE_OPERATION')
    const operations = data.operations.map(operation => {
      stableId(operation.id)
      if (
        typeof operation.resolve !== 'function' ||
        (operation.offer !== undefined && typeof operation.offer !== 'function')
      )
        throw new TypeError('GAMEPLAY_OPERATION_HANDLER_MISSING: ' + operation.id)
      return { module, definition: operation, contract: compileOperationContract(operation) }
    })
    const methods = (raw.methods ?? []).map(operation => {
      stableId(operation.id)
      return [
        operation,
        { module, definition: { ...operation }, contract: compileOperationContract(operation) },
      ] as const
    })
    const issues = this.#call(
      module,
      'validateConfig',
      () =>
        data.validateConfig?.({
          config: readonlyData(module.config),
          entities: [
            ...this.options.manifest.characters.map(row => ({ id: row.characterId, kind: 'character' })),
            ...this.options.manifest.locations.map(row => ({ id: row.locationId, kind: 'location' })),
            ...this.options.manifest.entities.map(row => ({ id: row.entityId, kind: 'entity' })),
          ],
        }) ?? [],
    )
    if (!Array.isArray(issues) || issues.length) throw new TypeError('GAMEPLAY_CONFIG_REJECTED: ' + data.id)
    const unregister = this.operations.register(module, operations)
    this.#modules.set(data.id, module)
    if (components) this.#components.set(module, components)
    const derives = data.afterAction || data.activityHooks?.length || data.onTimeElapsed
    if (derives) this.#indexHooks()
    for (const [key, validate] of activityValidators) this.#activityValidators.set(key, validate)
    for (const [reference, method] of methods) this.#methods.set(reference, method)
    const hooks: (() => void)[] = []
    let active = true
    const dispose = () => {
      if (!active) return
      active = false
      for (const remove of hooks.reverse()) remove()
      this.#modules.delete(data.id)
      this.#components.delete(module)
      unlinkStateReferences(this.#stateLinks, module)
      if (derives) this.#indexHooks()
      for (const key of activityKeys) this.#activityValidators.delete(key)
      unregister()
      for (const [reference] of methods) this.#methods.delete(reference)
    }
    try {
      if (data.onCycleEnd)
        hooks.push(
          this.options.engine.registerCoreCycleEndHook({
            pluginId: data.id,
            hookId: 'gameplay',
            resolve: (snapshot, cycleId) => {
              this.#ready()
              // The engine may already have captured its hook list before this registration was revoked.
              if (this.#modules.get(data.id) !== module) return undefined
              // The cycle has one immutable module snapshot. Imported facts still
              // depend on the observer and must never be put into this shared input.
              const owned = readonlyData(this.#truth(module, snapshot.events))
              const imports = this.#stateLinks.get(module)?.readers.size
              const effects = this.#call(module, 'onCycleEnd', () =>
                data.onCycleEnd!({
                  cycleId,
                  state: owned,
                  activities: readonlyData(this.#ownedActivities(module, snapshot.events)),
                  actors: readonlyData(
                    Object.fromEntries(
                      this.options.manifest.characters.map(row => [
                        row.characterId,
                        imports
                          ? this.#project(module, snapshot.events, row.characterId)
                          : this.#projectState(module, row.characterId, owned),
                      ]),
                    ),
                  ),
                }),
              )
              const computation: Computation = {
                actorId: this.#player(),
                events: snapshot.events,
                operationId: 'cycle:end',
                actionId: cycleId,
                recipients: this.options.manifest.characters.map(row => row.characterId),
                provenance: new WeakMap(),
              }
              const events = this.#effects(this.#proposals(module, effects, computation), computation, true)
              const after = this.#derive(computation, events, null, {
                cause: 'automatic',
                onlyPoints: true,
                cycleId,
                cycle: true,
              })
              this.#invariants(withDrafts(snapshot.events, [...events, ...after]))
              return events.length
                ? { events: [...events, ...after], authority: { source: 'gameplay-cycle', pluginId: data.id, cycleId } }
                : undefined
            },
          }),
        )
      for (const source of data.wakeupSources ?? [])
        hooks.push(
          this.options.engine.registerWakeupSource({
            id: source.id,
            nominate: input => {
              this.#ready()
              if (this.#modules.get(data.id) !== module) return []
              return this.#call(module, 'wakeup:' + source.id, () => source.nominate(readonlyData(input)))
            },
          }),
        )

      context.effect(() => dispose)
      this.#disposers.push(dispose)
      return dispose
    } catch (error) {
      dispose()
      throw error
    }
  }

  #player(): CharacterId {
    const player = this.options.manifest.playerBindings[0]?.characterId
    if (!player) throw new TypeError('GAMEPLAY_PLAYER_BINDING_MISSING')
    return player
  }
  #truth(module: Module, source: StatusSource): StatusTruth {
    const truth: StatusTruth = module.keys.size ? module.state.truth(source) : { public: {}, characters: {} }
    for (const character of this.options.manifest.characters) truth.characters[character.characterId] ??= {}
    return truth
  }
  /** StatusState.known restricts results to this module's declared keys and this observer's evidence.
   * It also needs the original movement facts to evaluate location-scoped definitions. */
  known(events: readonly RulebookEvent[], observerId: string): KnownStatus[] {
    this.#ready()
    return [...this.#modules.values()].flatMap(module => module.state.known(events, observerId))
  }
  #visibility(events: readonly RulebookEvent[], observerId: string) {
    const facts = worldFactIndex(events)
    return componentVisibility(id => facts.object(id), observerId, facts.location(observerId))
  }
  // 规则只读取自己声明且行动者获知的组件，派生钩子共享的基础世界视图保持不变。
  #componentWorld(module: Module, events: readonly RulebookEvent[], actorId: CharacterId, world: WorldJsonObject) {
    const state = this.#components.get(module)
    if (!state) return world
    const knownComponents = state.known(events, actorId, this.#visibility(events, actorId))
    return knownComponents.length ? readonlyData({ ...world, knownComponents }) : world
  }
  knownComponents(
    events: readonly RulebookEvent[],
    observerId: string,
    isTargetVisible?: (target: ComponentTarget) => boolean,
  ) {
    this.#ready()
    if (!this.#components.size) return []
    const visible = isTargetVisible ?? this.#visibility(events, observerId)
    return [...this.#components.values()].flatMap(state => state.known(events, observerId, visible))
  }
  componentTruth(events: readonly RulebookEvent[]) {
    this.#ready()
    return [...this.#components.values()].flatMap(state => state.truth(events))
  }
  /** Read-only merged status truth across mounted gameplay modules (never exposed to character prompts). */
  truth(events: readonly RulebookEvent[]): StatusTruth {
    this.#ready()
    const merged: StatusTruth = { public: {}, characters: {} }
    for (const character of this.options.manifest.characters) merged.characters[character.characterId] = {}
    const snapshot = statusSnapshot(events)
    for (const module of this.#modules.values()) {
      const part = this.#truth(module, snapshot)
      Object.assign(merged.public, part.public)
      for (const [id, own] of Object.entries(part.characters)) {
        Object.assign((merged.characters[id] ??= {}), own)
      }
    }
    return merged
  }
  #ownedActivities(module: Module, events: readonly RulebookEvent[]) {
    const keys = new Set((module.definition.activities ?? []).map(definition => definition.key))
    return Object.fromEntries([...activityProgress(events)].filter(([key]) => keys.has(key)))
  }
  #project(module: Module, events: readonly RulebookEvent[], actorId: CharacterId, known = false): WorldJsonObject {
    let truth: StatusTruth
    if (known) {
      truth = { public: {}, characters: { [actorId]: {} } }
      for (const entry of module.state.known(events, actorId)) {
        if (entry.holderId === null) truth.public[entry.key] = entry.value
        else (truth.characters[entry.holderId] ??= {})[entry.key] = entry.value
      }
    } else truth = this.#truth(module, events)
    const links = this.#stateLinks.get(module)
    if (links) projectStateReferences(links, events, actorId, truth)
    return this.#projectState(module, actorId, module.definition.projectState ? readonlyData(truth) : truth)
  }
  #projectState(module: Module, actorId: CharacterId, truth: StatusTruth): WorldJsonObject {
    return this.#call(module, 'projectState', () =>
      copy(
        module.definition.projectState
          ? module.definition.projectState({ actorId, state: truth })
          : { ...truth.public, ...truth.characters[actorId] },
      ),
    )
  }
  #scene(events: readonly RulebookEvent[], actorId: CharacterId): string[] {
    const visible = this.#world(events, actorId).characterIds
    const authorized = Array.isArray(visible) ? new Set([actorId, ...visible]) : undefined
    const location = authorized ? undefined : currentLocation(events, actorId)
    return this.options.manifest.characters
      .filter(
        row =>
          row.characterId === actorId ||
          (authorized
            ? authorized.has(row.characterId)
            : location !== undefined && currentLocation(events, row.characterId) === location),
      )
      .map(row => row.characterId)
  }
  #invariants(events: readonly RulebookEvent[], source: StatusSource = events): void {
    for (const module of this.#modules.values())
      this.#call(module, 'validateState', () =>
        module.definition.validateState?.(
          readonlyData(this.#truth(module, source)),
          readonlyData(this.#ownedActivities(module, events)),
        ),
      )
  }
  validateCandidate(events: readonly RulebookEvent[]): void {
    this.#active()
    if (!this.#modules.size) return
    const snapshot = statusSnapshot(events)
    for (const module of this.#modules.values()) {
      module.state.validateSnapshot(snapshot)
      for (const activity of module.definition.activities ?? []) {
        if (activity.behavior) this.#rulesFor(activity).state(events)
      }
    }
    this.#invariants(events, snapshot)
  }

  /** The read-only save inspector runs before delegated providers open. Never enable a turn here. */
  async preflightRecovery() {
    await this.#initialize(true)
  }

  async initialize(): Promise<void> {
    await this.#initialize(false)
  }

  async #initialize(preflight: boolean): Promise<void> {
    this.#active()
    const pending = preflight
      ? (id: string) => id === MESSAGE_DEFINITION_ID || id.startsWith('status:') || id.startsWith('activity:')
      : undefined
    for (const module of this.#modules.values()) {
      this.operations.validateRestrictions(module.definition, pending)
      for (const operation of [...module.definition.operations, ...(module.definition.methods ?? [])])
        if (operation.activity) {
          const binding = this.#activity(operation.activity.key)
          if (
            binding.module !== module ||
            !binding.definition.operations.some(item => item.id === operation.activity!.operationId)
          )
            throw new TypeError('GAMEPLAY_ACTIVITY_OPERATION_OWNER_MISMATCH')
        }
    }
    if (!preflight) this.#stateLinks = bindStateReferences([...this.#modules.values()], this.options.sharedStatus)
    this.operations.seal(pending)
    await this.options.execute('gameplay-initial:' + randomUUID(), undefined, snapshot => {
      const events: WorldEventDraft[] = []
      const existingState = statusSnapshot(snapshot.events)
      for (const module of this.#modules.values()) {
        if (!module.keys.size) continue
        const truth = this.#truth(module, existingState)
        const existing =
          Object.keys(truth.public).length +
          Object.values(truth.characters).reduce((sum, own) => sum + Object.keys(own).length, 0)
        const expected = module.state.statuses.reduce(
          (sum, status) => sum + (status.owner === 'public' ? 1 : this.options.manifest.characters.length),
          0,
        )
        if (existing && existing !== expected)
          throw new TypeError('GAMEPLAY_STATE_INCOMPLETE: committed values cannot be reinitialized')
        if (!existing)
          events.push(
            this.#call(module, 'initializeState', () =>
              module.state.initialEvent(
                module.definition.initializeState!({
                  playerId: this.#player(),
                  characterIds: this.options.manifest.characters.map(row => row.characterId),
                  config: readonlyData(module.config),
                }),
              ),
            ),
          )
      }
      const candidate = withDrafts(snapshot.events, events)
      const recovered = statusSnapshot(candidate)
      for (const module of this.#modules.values())
        this.#call(module, 'validateRecoveredState', () => module.state.validateSnapshot(recovered))
      this.#invariants(candidate, recovered)
      this.validateCandidate(candidate)
      return events.length ? { events, authority: { source: 'native-gameplay-initial' } } : undefined
    })
    if (!preflight) this.#initialized = true
  }

  #ready(): void {
    this.#active()
    if (!this.#initialized) throw new Error('gameplay initialization has not completed')
  }
  #principal(principalId: string): CharacterId {
    this.#ready()
    const player = this.options.manifest.playerBindings.find(
      binding => binding.principalId === principalId,
    )?.characterId
    if (!player) throw new TypeError('principal is not bound to this world')
    return player
  }
  /** A compiled validator belongs to the installed definition. Never cache policy answers or mutable drafts. */
  readonly #validators = new WeakMap<object, ActivityStateRules>()
  #rulesFor(definition: NonNullable<RuntimeDefinition['activities']>[number]) {
    const behavior = definition.behavior!
    let rules = this.#validators.get(behavior)
    if (!rules) {
      rules = new ActivityStateRules(behavior.definition, this.#player(), definition.key, behavior.phases)
      this.#validators.set(behavior, rules)
    }
    return rules
  }
  #stateRules(definition: NonNullable<RuntimeDefinition['activities']>[number], state: ActivityState) {
    if (definition.behavior) return this.#rulesFor(definition)
    return new ActivityStateRules(
      {
        title: definition.title,
        npcIds: state.participants.slice(1),
        operations: definition.operations,
        ...(definition.points ? { points: definition.points } : {}),
        ...(definition.opening ? { opening: definition.opening } : {}),
        ...(definition.bindings ? { bindings: definition.bindings } : {}),
      },
      this.#player(),
      definition.key,
    )
  }
  #foreground(events: readonly RulebookEvent[], actorId: string, progress = activityProgress(events)) {
    for (const entry of progress) if (entry[1].game.active && entry[1].participants.includes(actorId)) return entry
  }

  #activityPolicy(active: [string, ActivityState] | undefined, events: readonly RulebookEvent[], actorId: CharacterId) {
    if (!active) return
    const [key, state] = active
    const mounted = this.options.activityPolicy?.(key, state, actorId, events)
    if (mounted) return mounted
    const owner = this.operations.activity(key)
    if (!owner?.definition.behavior) return
    const rules = this.#rulesFor(owner.definition)
    const policy = this.#call(owner.module, 'activity.policy', () =>
      owner.definition.behavior!.policy(this.#policyInput(rules, state, events, actorId, owner.module), actorId),
    )
    return rules.policy(policy, state, actorId)
  }
  #findActivity(key: string) {
    return this.operations.activity(key)
  }
  #activity(key: string) {
    const entry = this.#findActivity(key)
    if (!entry) throw new TypeError('GAMEPLAY_ACTIVITY_MISSING: ' + key)
    return entry
  }
  /** Apply the registered read projection only after the actor's private slice has been selected. */
  projectActivityView(key: string, actorId: string, scoped: WorldJsonObject): WorldJsonObject {
    const entry = this.#findActivity(key)
    const projectScoped = entry?.definition.projectScoped
    if (!entry || !projectScoped) return scoped
    const game = scoped.game as WorldJsonObject
    const fields = this.#call(entry.module, 'projectScoped', () =>
      projectScoped({
        actorId,
        public: copy(game.public as WorldJsonObject),
        private: copy(game.private as WorldJsonObject),
      }),
    )
    const pub = statusObject(fields.public),
      own = statusObject(fields.private)
    return { ...scoped, game: { ...game, public: copy(pub) as WorldJsonObject, private: copy(own) as WorldJsonObject } }
  }
  #policyInput(
    rules: ActivityStateRules,
    state: Parameters<ActivityStateRules['policyInput']>[0],
    events: readonly RulebookEvent[],
    actor: CharacterId,
    module: Module,
  ) {
    return rules.policyInput(
      state,
      actor,
      () => this.#world(events, actor),
      () =>
        statusObject(
          (
            this.options.projectKnownStatus?.(events, actor) ??
            knownStatusView(module.state.known(events, actor), actor)
          ).public,
        ) as WorldJsonObject,
    )
  }
  #activityAdmission(
    operation: Operation,
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    progress?: ReadonlyMap<string, ActivityState>,
  ): string | undefined {
    const binding = operation.definition.activity
    if (!binding) return undefined
    const { definition, module } = this.#activity(binding.key)
    const declared = definition.operations.find(item => item.id === binding.operationId)
    if (!declared) throw new TypeError('GAMEPLAY_ACTIVITY_OPERATION_MISSING')
    const state = (progress ?? activityProgress(events)).get(binding.key)
    if (
      !state?.game.active ||
      !state.participants.includes(actorId) ||
      (declared.requiresTurn && state.game.turn !== actorId)
    )
      return '尚未轮到你或操作未被允许'
    if (definition.behavior) {
      const rules = this.#rulesFor(definition)
      const policy = rules.policy(
        this.#call(this.#activity(binding.key).module, 'activity.policy', () =>
          definition.behavior!.policy(this.#policyInput(rules, state, events, actorId, module), actorId),
        ),
        state,
        actorId,
      )
      if (!policy.operations.includes(binding.operationId)) return '尚未轮到你或操作未被允许'
    }
    return undefined
  }
  #statusAdmission(
    operation: Operation,
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    parameters: WorldJsonObject,
    targetId?: string,
  ): string | undefined {
    const binding = operation.definition.status
    if (!binding) return undefined
    const { module } = operation
    const policy = module.definition.statusPolicy
    if (!policy?.characterIds.includes(actorId)) return '你不能进行这个操作，什么都没有发生。'
    const known = readonlyData({
      ...(this.options.projectKnownStatus?.(events, actorId) ??
        knownStatusView(module.state.known(events, actorId), actorId)),
    })
    const world = readonlyData(
      statusPlaceView(
        events,
        actorId,
        this.options.manifest.entities.map(row => row.entityId),
      ),
    )
    const admission = admitStatusOperation({
      operations: module.state.operations,
      operationId: binding.operationId,
      targetId,
      parameters,
      actorId,
      playerId: this.#player(),
      activityKey: this.#activityScope(events, actorId).activityKey,
      characterIds: this.options.manifest.characters.map(row => row.characterId),
      validArguments: (id, args) => module.state.validArguments(id, args),
      offers: () =>
        this.#call(module, 'status.policy', () =>
          parseStatusOffers(policy.policy(known, actorId, world), module.state.operations),
        ),
      sceneIds: () => this.#scene(events, actorId),
      isReachable: (entityId, sceneIds) => itemIsReachable(events, actorId, entityId, sceneIds),
    })
    return 'rejected' in admission ? admission.rejected : undefined
  }

  #binding(
    operation: Operation,
    events: readonly RulebookEvent[],
    progress?: ReadonlyMap<string, ActivityState>,
  ): string {
    const activity = operation.definition.activity
    if (!activity) return 'gameplay'
    const state = (progress ?? activityProgress(events)).get(activity.key)
    return JSON.stringify([activity.key, state?.id, state?.revision])
  }

  #offers(
    operation: Operation,
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    candidates: readonly ActionAffordance[] | (() => readonly ActionAffordance[]),
    views?: AffordanceViews,
  ) {
    const offers = this.#call(operation.module, 'offer:' + operation.definition.id, () => {
      // A direct command may never read delegated candidates. Do not invoke unrelated rules for it.
      let pending = typeof candidates === 'function' ? candidates : undefined
      let projected =
        typeof candidates === 'function' ? undefined : views ? views.candidates(candidates) : readonlyData(candidates)
      try {
        return (
          operation.definition.offer?.({
            actorId,
            state: views
              ? views.project(operation.module)
              : readonlyData(this.#project(operation.module, events, actorId, true)),
            get candidates() {
              if (projected) return projected
              if (!pending) throw new Error('GAMEPLAY_OFFER_CLOSED')
              return (projected = readonlyData(pending()))
            },
            locationId: views ? views.location() : (currentLocation(events, actorId) ?? null),
          }) ?? []
        )
      } finally {
        pending = undefined
      }
    })
    return this.#call(operation.module, 'validateOffers:' + operation.definition.id, () => {
      if (!Array.isArray(offers)) throw new TypeError('GAMEPLAY_OFFERS_INVALID')
      return offers
        .filter(
          offer =>
            !operation.definition.messageOutcomeField ||
            (offer.targetId && this.options.messageChannel?.contacts(events, actorId).includes(offer.targetId)),
        )
        .map(offer => {
          if (
            (offer.id !== undefined && (typeof offer.id !== 'string' || !offer.id.trim())) ||
            typeof offer.label !== 'string' ||
            (offer.targetId !== undefined && (typeof offer.targetId !== 'string' || !offer.targetId))
          )
            throw new TypeError('GAMEPLAY_OFFER_INVALID')
          const targetRef = this.#target(actorId, offer.targetId)
          return {
            ...(offer.id === undefined ? {} : { id: offer.id }),
            label: offer.label,
            targetRef,
            parameters: operation.contract.parseOfferParameters(offer.parameters) as WorldJsonObject,
          }
        })
    })
  }

  async executePlayer(
    principalId: string,
    operationId: string,
    parameters: unknown,
    targetId?: string,
  ): Promise<Pick<RulebookResolution, 'status' | 'reason' | 'rejection'>> {
    const actorId = this.#principal(principalId),
      actionId = 'gameplay-action:' + randomUUID()
    let resolution: RulebookResolution | undefined
    await this.options.execute(actionId, actorId, snapshot => {
      resolution = this.adjudicate(snapshot.events, actorId, operationId, parameters, actionId, targetId)
      if (resolution.status === 'rejected') return undefined
      return {
        events: [
          ...resolution.events,
          {
            eventType: 'action.resolved',
            eventVersion: 1,
            data: { actorId, actionId, actionType: 'interact', accepted: true, sourceRole: 'player' },
          },
        ],
        authority: { actorId, operationId, source: 'native-gameplay' },
        allowedMovers: resolution.events
          .filter(event => event.eventType === 'character.moved')
          .map(event => String(statusObject(event.data).characterId)),
      }
    })
    return {
      status: resolution!.status,
      ...(resolution!.reason ? { reason: resolution!.reason } : {}),
      ...(resolution!.rejection ? { rejection: resolution!.rejection } : {}),
    }
  }

  operationRejection(
    events: readonly RulebookEvent[],
    actorId: string,
    id: string,
    parameters: WorldJsonObject,
    known = false,
  ): BusinessRejection | undefined {
    this.#ready()
    if (!this.operations.granted(actorId, id)) return this.#denied()
    return this.#restrict(events, brandId(actorId, 'CharacterId'), id, parameters, known)
  }
  #denied() {
    return { code: 'GAMEPLAY_OPERATION_NOT_GRANTED', message: '当前角色不能使用此操作。' }
  }
  #notGranted() {
    return this.#reject(this.#denied())
  }

  #reject(rejection: BusinessRejection): RulebookResolution {
    return {
      status: 'rejected',
      events: [],
      reason: 'plugin:' + rejection.message,
      rejection: copy(rejection),
      observationScope: { scope: 'self' },
    }
  }

  async startActivity(
    principalId: string,
    key: string,
    participantIds: readonly CharacterId[],
  ): Promise<Pick<RulebookResolution, 'status' | 'reason' | 'rejection'>> {
    const actorId = this.#principal(principalId),
      actionId = 'gameplay-activity:' + randomUUID()
    const { module, definition } = this.#activity(key)
    let rejection: BusinessRejection | undefined
    await this.options.execute(actionId, actorId, snapshot => {
      rejection = this.#restrict(snapshot.events, actorId, 'activity:start', { activityKey: key, participantIds })
      if (rejection) return undefined
      const scene = this.#scene(snapshot.events, actorId)
      if (
        new Set(participantIds).size !== participantIds.length ||
        participantIds.includes(actorId) ||
        participantIds.length > 8 ||
        participantIds.some(id => !scene.includes(id))
      )
        throw new TypeError('GAMEPLAY_ACTIVITY_PARTICIPANTS_INVALID')
      if ([...activityProgress(snapshot.events).values()].some(state => state.game.active))
        throw new TypeError('GAMEPLAY_ACTIVITY_ALREADY_ACTIVE')
      if (activityProgress(snapshot.events).get(key)?.suspendedTurn !== undefined)
        throw new TypeError('GAMEPLAY_ACTIVITY_SUSPENDED: resume or abandon progress first')
      const randomValues: number[] = []
      const world = readonlyData(this.#world(snapshot.events, actorId))
      const truth = readonlyData(this.#truth(module, snapshot.events))
      const previousState = activityProgress(snapshot.events).get(key)
      const previous =
        previousState && definition.behavior ? this.#rulesFor(definition).scoped(previousState, actorId) : null
      if (definition.behavior?.autoStart) {
        const rules = this.#rulesFor(definition)
        const candidate = this.#call(module, 'activity.autoStart', () =>
          parseActivityAutoStart(definition.behavior!.autoStart!(truth, world, previous), rules.participantSelection),
        )
        if (candidate?.met === false) {
          rejection = { code: 'GAMEPLAY_ACTIVITY_START_UNAVAILABLE', message: '这场活动的开始条件尚未满足' }
          return undefined
        }
      }
      let active = true
      const state = this.#call(module, 'initializeActivity', () => {
        try {
          return copy(
            definition.initialize({
              playerId: actorId,
              participantIds: copy(participantIds),
              activityId: 'activity:' + randomUUID(),
              world,
              truth,
              previous,
              random: () => {
                if (!active) throw new Error('activity random capability has ended')
                const value = this.options.drawRandom?.() ?? Math.random()
                randomValues.push(value)
                return value
              },
            }),
          )
        } finally {
          active = false
        }
      })
      if (JSON.stringify(state.participants) !== JSON.stringify([actorId, ...participantIds]))
        throw new TypeError('GAMEPLAY_ACTIVITY_INITIAL_PARTICIPANTS_CHANGED')
      const computation: Computation = {
        actorId,
        events: snapshot.events,
        operationId: 'activity:start',
        actionId,
        recipients: scene,
        provenance: new WeakMap(),
      }
      const events = this.#effects(
        [
          {
            module,
            operation: computation.operationId,
            hook: 'handler',
            effect: { kind: 'activity', activityKey: key, state, description: definition.opening ?? definition.title },
          },
        ],
        computation,
      )
      const derived = this.#derive(computation, events, null)
      return {
        events: [...events, ...derived],
        authority: {
          actorId,
          activityKey: key,
          source: 'native-activity-start',
          randomValues: randomValues.map(value => value.toString()),
        },
      }
    })
    return rejection ? this.#reject(rejection) : { status: 'accepted' }
  }

  async controlActivity(
    principalId: string,
    key: string,
    operation: 'suspend' | 'resume' | 'abandon' | 'escape',
  ): Promise<Pick<RulebookResolution, 'status' | 'reason' | 'rejection'>> {
    const actorId = this.#principal(principalId),
      actionId = 'gameplay-activity:' + randomUUID()
    const { module, definition } = this.#activity(key)
    let rejection: BusinessRejection | undefined
    await this.options.execute(actionId, actorId, snapshot => {
      if (operation !== 'escape') {
        rejection = this.#restrict(snapshot.events, actorId, 'activity:' + operation, { activityKey: key })
        if (rejection) return undefined
      }
      const progress = activityProgress(snapshot.events)
      const previous = progress.get(key)
      if (!previous?.participants.includes(actorId)) throw new TypeError('GAMEPLAY_ACTIVITY_CONTROL_UNAVAILABLE')
      if (waitingForLiveChild(previous, progress)) throw new TypeError('请先结束子活动')
      const state =
        operation === 'resume'
          ? resumedActivity(previous)
          : operation === 'abandon'
            ? abandonedActivity(previous)
            : operation === 'escape'
              ? escapedActivity(previous)
              : previous.game.active
                ? suspendedActivity(previous)
                : undefined
      if (!state) throw new TypeError('GAMEPLAY_ACTIVITY_NOT_ACTIVE')
      if (operation === 'resume') {
        if ([...activityProgress(snapshot.events).values()].some(value => value.game.active))
          throw new TypeError('GAMEPLAY_ACTIVITY_ALREADY_ACTIVE')
        const world = readonlyData(this.#world(snapshot.events, actorId))
        if (definition.behavior?.resume) {
          const rules = this.#rulesFor(definition)
          const result = this.#call(module, 'activity.resume', () =>
            definition.behavior!.resume!(rules.scoped(state, actorId), world),
          )
          if (result !== null) {
            const value = statusObject(result)
            statusExact(value, ['rejectReason'])
            if (
              typeof value.rejectReason !== 'string' ||
              !value.rejectReason.trim() ||
              value.rejectReason.length > 2000
            )
              throw new TypeError('GAMEPLAY_ACTIVITY_RESUME_RESULT_INVALID')
            rejection = { code: 'GAMEPLAY_ACTIVITY_RESUME_REJECTED', message: value.rejectReason }
            return undefined
          }
        } else if (state.participants.slice(1).some(id => !this.#scene(snapshot.events, actorId).includes(id)))
          throw new TypeError('恢复活动需要与参与者在同一场景')
      }
      const computation: Computation = {
        actorId,
        events: snapshot.events,
        operationId: 'activity:' + operation,
        actionId,
        recipients: this.#scene(snapshot.events, actorId),
        provenance: new WeakMap(),
      }
      const events = this.#effects(
        [
          {
            module,
            operation: computation.operationId,
            hook: 'handler',
            effect: { kind: 'activity', activityKey: key, state, description: '活动状态已更新。' },
          },
        ],
        computation,
      )
      // Forced escape remains unconditional; ordinary lifecycle actions share the single derivation layer.
      const derived = operation === 'escape' ? [] : this.#derive(computation, events, null)
      return {
        events: [...events, ...derived],
        authority: { actorId, source: 'native-activity-control', operation },
      }
    })
    return rejection ? this.#reject(rejection) : { status: 'accepted' }
  }

  async playerView(principalId: string, onFault?: (fault: PluginFaultError) => void) {
    const playerId = this.#principal(principalId),
      snapshot = await this.options.read()
    this.#ready()
    return [...this.#modules.values()].map(module => {
      try {
        const view = this.#call(module, 'playerView', () => {
          const activities: WorldJsonObject[] = (module.definition.activities ?? []).flatMap(definition => {
            const state = activityProgress(snapshot.events).get(definition.key)
            if (!state || !state.game.active || !state.participants.includes(playerId)) return []
            return [
              {
                ...this.projectActivityView(
                  definition.key,
                  playerId,
                  this.#stateRules(definition, state).scoped(state, playerId),
                ),
                presentParticipants: state.participants.filter(
                  id => id === playerId || this.#scene(snapshot.events, playerId).includes(id),
                ),
              },
            ]
          })
          if (!this.options.validatePresentation) throw new TypeError('GAMEPLAY_PRESENTATION_UNAVAILABLE')
          const projected = this.options.validatePresentation(
            module.definition.playerView?.({
              playerId,
              activities: readonlyData(activities),
              state: readonlyData(this.#project(module, snapshot.events, playerId, true)),
            }) ?? {},
          )
          if (
            projected.stage &&
            !activities.some(
              activity =>
                activity.activityKey === projected.stage!.activityKey &&
                activity.id === projected.stage!.activityId &&
                activity.revision === projected.stage!.revision,
            )
          )
            throw new TypeError('GAMEPLAY_STAGE_ACTIVITY_INVALID')
          for (const control of projected.controls ?? []) {
            const operation = this.operations.get(control.operation.id)
            if (
              operation?.module !== module ||
              !Object.hasOwn(operation.definition.argumentSchema.properties ?? {}, control.operation.argument)
            )
              throw new TypeError('GAMEPLAY_CONTROL_OPERATION_INVALID')
          }
          return projected.controls
            ? {
                ...projected,
                controls: projected.controls.filter(control => this.operations.granted(playerId, control.operation.id)),
              }
            : projected
        })
        return { moduleId: module.definition.id, view }
      } catch (error) {
        if (!onFault || !isPluginFault(error)) throw error
        onFault(error)
        return { moduleId: module.definition.id, view: {} }
      }
    })
  }

  /** Author and default decision adapters consume only this actor's already-authorized gameplay material. */
  projectContext(events: readonly RulebookEvent[], actorId: CharacterId, context: WorldJsonObject): WorldJsonObject {
    this.#ready()
    if (!this.options.manifest.characters.some(character => character.characterId === actorId))
      throw new TypeError('GAMEPLAY_CONTEXT_ACTOR_MISSING')
    const visible = this.#components.size ? this.#visibility(events, actorId) : undefined
    const modules = [...this.#modules.values()].map(module => ({
      moduleId: module.definition.id,
      known: module.state.known(events, actorId),
      ...(this.#components.has(module)
        ? { knownComponents: this.#components.get(module)!.known(events, actorId, visible) }
        : {}),
      ...(module.definition.projectState ? { state: this.#project(module, events, actorId, true) } : {}),
    }))
    const active = [...activityProgress(events)].find(
      ([key, state]) =>
        state.game.active &&
        state.participants.includes(actorId) &&
        [...this.#modules.values()].some(module =>
          module.definition.activities?.some(definition => definition.key === key),
        ),
    )
    let activity: WorldJsonObject | undefined
    if (active) {
      const [key, state] = active,
        { definition } = this.#activity(key)
      const rules = this.#stateRules(definition, state)
      activity = this.projectActivityView(key, actorId, rules.scoped(state, actorId))
    }
    return copy({ ...context, gameplay: modules as unknown as WorldJsonValue, ...(activity ? { activity } : {}) })
  }

  #restrict(
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    operationId: string,
    parameters: WorldJsonObject,
    known = false,
    views?: AffordanceViews,
  ) {
    const rules = this.operations.restrictions(operationId)
    for (const { module, rule } of rules) {
      if (known && rule.showBlocked) continue
      const state = views ? views.project(module) : readonlyData(this.#project(module, events, actorId, known))
      const world = views ? views.world() : readonlyData(this.#world(events, actorId, known))
      const rejection = this.#call(module, 'restriction:' + rule.id, () => {
        const result = rule.check({
          actorId,
          operationId,
          parameters: readonlyData(parameters),
          state,
          world,
        })
        if (result !== undefined && (!result || typeof result.code !== 'string' || typeof result.message !== 'string'))
          throw new TypeError('GAMEPLAY_RESTRICTION_RESULT_INVALID')
        return result === undefined ? undefined : copy(result)
      })
      if (rejection !== undefined) {
        return rejection
      }
    }
    return undefined
  }
  #proposals(
    module: Module,
    effects: readonly GameplayEffect[],
    computation: Computation,
    operation = computation.operationId,
    hook: Proposal['hook'] = 'handler',
  ): Proposal[] {
    return this.#call(module, 'acceptEffects', () => {
      if (!Array.isArray(effects)) throw new TypeError('GAMEPLAY_EFFECTS_INVALID: expected an array')
      return effects.map(
        effect => computation.provenance.get(effect) ?? { module, effect: copy(effect), operation, hook },
      )
    })
  }
  #compute(computation: Computation): GameplayComputation {
    let open = true
    const call: GameplayComputation = <
      TParams extends WorldJsonObject,
      TState extends WorldJsonObject,
      TOutcome extends WorldJsonValue,
    >(
      reference: OperationDefinition<TParams, TState, TOutcome>,
      parameters: TParams,
    ): OperationResolution<TOutcome> => {
      this.#active()
      if (!open) throw new Error('gameplay computation has ended')
      const operation = this.#methods.get(reference)
      if (!operation) throw new TypeError('GAMEPLAY_METHOD_NOT_REGISTERED')
      const activityRejection = this.#activityAdmission(operation, computation.events, computation.actorId)
      if (activityRejection)
        return {
          status: 'rejected',
          rejection: { code: 'GAMEPLAY_ACTIVITY_NOT_AVAILABLE', message: activityRejection },
        }
      const resolution = this.#resolve(operation, parameters, computation)
      if (resolution.status === 'rejected') return resolution
      return {
        ...resolution,
        // The registered reference and its compiled result Schema establish this erased generic link.
        outcome: resolution.outcome as TOutcome,
        effects: this.#proposals(operation.module, resolution.effects, computation, operation.definition.id).map(
          proposal => {
            const effect = readonlyData(proposal.effect)
            computation.provenance.set(effect, { ...proposal, effect })
            return effect
          },
        ),
      }
    }
    // The caller explicitly expires this capability immediately after the synchronous callback.
    return Object.assign(call, {
      close: () => {
        open = false
      },
    })
  }
  #resolve(
    operation: Operation,
    parameters: unknown,
    computation: Computation,
    allowPoints = false,
  ): OperationResolution<WorldJsonValue> {
    const { module, definition } = operation
    const activityKey = definition.activity?.key
    const activity = activityKey ? activityProgress(computation.events).get(activityKey) : undefined
    const state = readonlyData(this.#project(module, computation.events, computation.actorId))
    const world = this.#componentWorld(
      module,
      computation.events,
      computation.actorId,
      readonlyData(this.#world(computation.events, computation.actorId)),
    )
    const truth = readonlyData(this.#truth(module, computation.events))
    const compute = this.#compute(computation)
    let capabilityActive = true
    try {
      return this.#call(module, 'resolve:' + definition.id, () => {
        const result = definition.resolve({
          actorId: computation.actorId,
          parameters: operation.contract.parseParameters(parameters),
          state,
          locationId: currentLocation(computation.events, computation.actorId) ?? null,
          compute,
          world,
          truth,
          ...(computation.targetId === undefined ? {} : { targetId: computation.targetId }),
          ...(this.options.rollDice
            ? {
                rollDice: (expression: string) => {
                  if (!capabilityActive) throw new TypeError('GAMEPLAY_DICE_CALL_ENDED')
                  this.#active()
                  return this.options.rollDice!(expression)
                },
              }
            : {}),
          ...(activity ? { activity: readonlyData(activity) } : {}),
        })
        if (result?.status === 'rejected') {
          if (
            !result.rejection ||
            typeof result.rejection.code !== 'string' ||
            typeof result.rejection.message !== 'string'
          )
            throw new TypeError('GAMEPLAY_REJECTION_INVALID')
          return { status: 'rejected', rejection: copy(result.rejection) }
        }
        if (result?.status !== 'accepted' || !Array.isArray(result.effects))
          throw new TypeError('GAMEPLAY_OPERATION_RESULT_INVALID')
        const declared = module.definition.activities?.find(value => value.key === activityKey)?.points ?? []
        const points = activityPointEmissions(result.points, allowPoints ? declared : [])
        return {
          status: 'accepted',
          outcome: operation.contract.parseOutcome(result.outcome),
          effects: result.effects,
          ...(points.length ? { points } : {}),
        }
      })
    } finally {
      capabilityActive = false
      ;(compute as GameplayComputation & { close(): void }).close()
    }
  }

  /** 只生成领域草稿。时钟、其他到期工作和本次结算由 Core 在同一事务中提交。 */
  settleElapsedTime(
    snapshot: ElapsedDomainSnapshot,
    fromTime: number,
    toTime: number,
  ): Pick<WorldRoundEffects, 'events' | 'writeAuthority'> | undefined {
    this.#ready()
    if (!Number.isSafeInteger(fromTime) || !Number.isSafeInteger(toTime) || fromTime < 0 || toTime < fromTime)
      throw new RangeError('GAMEPLAY_ELAPSED_TIME_INVALID')
    if (fromTime === toTime || !this.#elapsedModules.length) return

    const events: WorldEventDraft[] = []
    const recipients = [...this.#characterIds]
    const authority = (rights?: RuntimeDefinition['physicalEffects']) =>
      ({
        createTemplates: new Set(rights?.createTemplates),
        containers: new Set(rights?.containers),
        removeEntities: new Set(rights?.removeEntities),
        removeTemplates: new Set(rights?.removeTemplates),
      }) satisfies PhysicalWriteAuthority
    const writeAuthority = authority()
    for (const module of this.#elapsedModules) {
      const prefix = withDrafts(snapshot.events, events)
      const { id: moduleId, onTimeElapsed, physicalEffects } = module.definition
      const actionId = deterministicId('elapsed', { headHash: snapshot.head.eventHash, fromTime, toTime, moduleId })
      const input = readonlyData({
        fromTime,
        toTime,
        elapsed: toTime - fromTime,
        state: this.#truth(module, prefix),
        world: {
          locations: snapshot.manifest.locations.map(({ locationId, name }) => ({ locationId, name })),
          entities: worldFactIndex(prefix)
            .objects()
            .map(({ parent, access, ...entity }) => ({
              ...entity,
              parent: { ...parent },
              ...(access && { access: { ...access } }),
            })),
          components: this.#components.get(module)?.truth(prefix) ?? [],
        },
        activities: this.#ownedActivities(module, prefix),
      })
      const effects = this.#call(module, 'onTimeElapsed', () => onTimeElapsed!(input))
      if (!Array.isArray(effects)) throw new TypeError('GAMEPLAY_ELAPSED_EFFECTS_INVALID')
      if (!effects.length) continue
      const computation = { actorId: undefined, actionId, created: new Set<string>() }
      const source = { kind: 'cycle', cycleId: actionId } as const
      const drafts: WorldEventDraft[] = []
      // 隔离返回值，后续模块无法通过保留的对象引用更改已审草稿。
      for (const effect of copy<readonly GameplayEffect[]>(effects)) {
        const candidate = drafts.length ? withDrafts(prefix, drafts) : prefix
        if (effect.kind === 'object') {
          const draft = this.#objectEffect(module, effect, computation, candidate)
          if (draft.eventType === 'entity.created')
            computation.created.add((draft.data as { entityId: string }).entityId)
          drafts.push(draft)
        } else if (effect.kind === 'component') {
          drafts.push(this.#componentEffect(module, effect, candidate, recipients, { ...source, moduleId }))
        } else if (effect.kind === 'status') {
          if (!Array.isArray(effect.changes) || !Array.isArray(effect.reveals))
            throw new TypeError('GAMEPLAY_STATE_EFFECT_INVALID')
          for (const change of effect.changes)
            if (!module.keys.has(change.key)) throw new TypeError('GAMEPLAY_STATE_NOT_OWNED')
          for (const reveal of effect.reveals)
            if (!module.keys.has(reveal.key) || reveal.observerId !== reveal.holderId)
              throw new TypeError('GAMEPLAY_CYCLE_REVEAL_NOT_OWNED')
          const data = {
            source,
            changes: [...effect.changes],
            reveals: [...effect.reveals],
            ...(effect.description === undefined ? {} : { description: effect.description }),
          }
          module.state.validate(candidate, data, recipients)
          drafts.push({ eventType: 'status.updated', eventVersion: 1, data })
        } else throw new TypeError('GAMEPLAY_ELAPSED_EFFECT_UNSUPPORTED: ' + effect.kind)
      }
      // 必须先按单模块写权终审，再把已通过的前缀和写权并入整批。
      const own = authority(physicalEffects)
      assertPhysicalEffects({ manifest: snapshot.manifest, events: prefix, drafts, writeAuthority: own })
      for (const key of Object.keys(own) as (keyof PhysicalWriteAuthority)[])
        for (const id of own[key]) writeAuthority[key].add(id)
      events.push(...drafts)
    }
    if (!events.length) return
    this.validateCandidate(withDrafts(snapshot.events, events))
    return { events, writeAuthority }
  }

  #componentEffect(
    module: Module,
    effect: Extract<GameplayEffect, { kind: 'component' }>,
    prefix: readonly RulebookEvent[],
    recipients: readonly string[],
    source: WorldJsonObject,
  ): WorldEventDraft {
    const state = this.#components.get(module)
    if (!state) throw new TypeError('GAMEPLAY_COMPONENT_NOT_OWNED')
    const facts = worldFactIndex(prefix)
    const object = (id: string) => facts.object(id)
    const reveals = state.validateEvent(prefix, effect, recipients, {
      locationIds: this.#locationIds,
      object,
      visibleTo: (id, target) => componentVisibility(object, id, facts.location(id))(target),
    })
    return {
      eventType: 'component.updated',
      eventVersion: 1,
      data: {
        source,
        changes: effect.changes,
        reveals,
        ...(effect.description === undefined ? {} : { description: effect.description }),
      },
    }
  }

  #objectEffect(
    module: Module,
    effect: Extract<GameplayEffect, { kind: 'object' }>,
    computation: Computation | { actorId: undefined; actionId: string; created: Set<string>; creations?: number },
    prefix: readonly RulebookEvent[],
  ): WorldEventDraft {
    const { actorId, actionId } = computation
    const { id: sourceModuleId, physicalEffects: rights } = module.definition
    const source = {
      ...(actorId === undefined ? {} : { characterId: actorId }),
      interactionId: actionId,
      sourceModuleId,
    }
    const facts = worldFactIndex(prefix)
    // 系统结算没有可借用的角色视野或背包权限。
    const reachable =
      actorId === undefined
        ? undefined
        : componentVisibility(id => facts.object(id), actorId, facts.location(actorId), 'reachable')
    const canMove = (id: string) =>
      rights?.entities?.includes(id) ||
      (computation.actorId === undefined ? computation.created.has(id) : reachable!({ kind: 'entity', id }))
    const parentFor = (parent: ObjectParent, moving?: string) => {
      statusExact(statusObject(parent), ['kind', 'id'])
      const { kind, id } = parent
      jsonTextAt(id, 'parent.id')
      if (kind === 'location') {
        if (!this.#locationIds.has(id)) throw new TypeError('GAMEPLAY_PARENT_LOCATION_INVALID')
      } else if (kind === 'character') {
        if (!this.#characterIds.has(id) || (id !== actorId && !rights?.characters?.includes(id)))
          throw new TypeError('GAMEPLAY_PARENT_CHARACTER_INVALID')
      } else if (kind === 'entity') {
        const container = facts.object(id)
        const canUseContainer =
          canMove(id) ||
          rights?.containers?.includes(id) ||
          (container?.templateId !== undefined && rights?.containers?.includes(container.templateId))
        if (!container?.access?.open || !canUseContainer) throw new TypeError('GAMEPLAY_CONTAINER_NOT_REACHABLE')
        if (facts.childrenOf({ kind: 'entity', id }).length >= MAX_CONTAINER_DIRECT_CHILDREN)
          throw new RangeError('GAMEPLAY_CONTAINER_FULL')
        // 移动子树时，最深的后代也必须在深度限制内。
        const checkDepth = (cursor: ObjectParent) => {
          for (let depth = 0; cursor.kind === 'entity'; depth++) {
            const ancestor = facts.object(cursor.id)
            if (!ancestor?.access || depth >= MAX_CONTAINER_DEPTH) throw new TypeError('GAMEPLAY_CONTAINER_DEPTH')
            cursor = cursor.id === moving ? parent : ancestor.parent
          }
        }
        checkDepth(parent)
        if (moving && facts.object(moving)?.access) for (const item of facts.objects()) checkDepth(item.parent)
      } else throw new TypeError('GAMEPLAY_PARENT_INVALID')
      return { kind, id }
    }
    const appearance = (kind: string) => {
      if (typeof kind !== 'string' || !kind.trim() || kind.length > 500)
        throw new TypeError('GAMEPLAY_APPEARANCE_INVALID')
      return kind
    }
    if (effect.op === 'create') {
      const { templateId } = effect
      const template = this.options.manifest.entityTemplates?.find(row => row.templateId === templateId)
      if (!template || !rights?.createTemplates?.includes(templateId))
        throw new TypeError('GAMEPLAY_CREATE_NOT_DECLARED')
      const ordinal = computation.creations ?? 0
      if (ordinal >= MAX_CREATED_ENTITIES_PER_ACTION || facts.liveObjectCount() >= MAX_LIVE_ENTITIES)
        throw new RangeError('GAMEPLAY_CREATE_LIMIT')
      computation.creations = ordinal + 1
      const entityId = deterministicEntityId({ actionId, ordinal, sourceModuleId })
      if (facts.object(entityId) || facts.isTombstone(entityId)) throw new TypeError('GAMEPLAY_ENTITY_ID_REUSED')
      const { externalRef } = effect
      if (externalRef !== undefined) {
        statusExact(statusObject(externalRef), ['capability', 'externalId'])
        const capability = jsonTextAt(externalRef.capability, 'externalRef.capability')
        const externalId = jsonTextAt(externalRef.externalId, 'externalRef.externalId')
        if (capability.length > 128 || externalId.length > 256) throw new TypeError('GAMEPLAY_EXTERNAL_REF_INVALID')
        if (facts.hasExternalRef(capability, externalId)) throw new TypeError('GAMEPLAY_EXTERNAL_REF_DUPLICATE')
      }
      const name = effect.name ?? template.name
      const access = effect.access ?? template.access
      if (access !== undefined) {
        statusExact(statusObject(access), ['open', 'transparent'])
        if (typeof access.open !== 'boolean' || typeof access.transparent !== 'boolean')
          throw new TypeError('GAMEPLAY_ACCESS_INVALID')
      }
      return {
        eventType: 'entity.created',
        eventVersion: 1,
        data: {
          ...source,
          entityId,
          templateId,
          kind: appearance(effect.appearance ?? template.kind),
          parent: parentFor(effect.parent),
          ...(externalRef === undefined ? {} : { externalRef }),
          ...(name === undefined ? {} : { name: jsonTextAt(name, 'entity.name') }),
          ...(access && { access }),
        },
      }
    }
    const { entityId } = effect
    const entity = facts.object(entityId)
    if (!entity) throw new TypeError('GAMEPLAY_ENTITY_NOT_LIVE')
    const { parent, templateId, access } = entity
    const fromParent = { ...parent }
    if (effect.op === 'set-access') {
      if (
        !access ||
        !(rights?.containers?.includes(entityId) || (templateId && rights?.containers?.includes(templateId)))
      )
        throw new TypeError('GAMEPLAY_ACCESS_NOT_DECLARED')
      if (typeof effect.open !== 'boolean' || effect.open === access.open)
        throw new TypeError('GAMEPLAY_ACCESS_INVALID')
      return {
        eventType: 'entity.access-changed',
        eventVersion: 1,
        data: { ...source, entityId, fromOpen: access.open, toOpen: effect.open },
      }
    }
    if (effect.op === 'remove') {
      if (
        !(rights?.removeEntities?.includes(entityId) || (templateId && rights?.removeTemplates?.includes(templateId)))
      )
        throw new TypeError('GAMEPLAY_REMOVE_NOT_DECLARED')
      if (facts.childrenOf({ kind: 'entity', id: entityId }).length > 0)
        throw new TypeError('GAMEPLAY_CONTAINER_NOT_EMPTY')
      return { eventType: 'entity.removed', eventVersion: 1, data: { ...source, entityId, fromParent } }
    }
    if (!canMove(entityId))
      throw new TypeError(actorId === undefined ? 'GAMEPLAY_ENTITY_NOT_DECLARED' : 'GAMEPLAY_ITEM_NOT_REACHABLE')
    if (effect.op === 'reparent') {
      const toParent = parentFor(effect.toParent, entityId)
      if (toParent.kind === parent.kind && toParent.id === parent.id) throw new TypeError('GAMEPLAY_PARENT_UNCHANGED')
      return { eventType: 'entity.reparented', eventVersion: 1, data: { ...source, entityId, fromParent, toParent } }
    }
    if (effect.op !== 'set-kind') throw new TypeError('GAMEPLAY_OBJECT_OPERATION_INVALID')
    return {
      eventType: 'entity.upsert',
      eventVersion: 1,
      data: {
        ...(actorId === undefined ? source : {}),
        entityId,
        kind: appearance(effect.appearance),
        locationId: parent.kind === 'location' ? parent.id : null,
        ...(parent.kind === 'character' ? { holderId: parent.id } : {}),
        ...(parent.kind === 'entity' ? { parent: fromParent } : {}),
      },
    }
  }

  #effects(
    proposals: readonly Proposal[],
    computation: Computation,
    cycle = false,
    cycleMoves = false,
  ): WorldEventDraft[] {
    const events: WorldEventDraft[] = []
    const sourceCycleId = computation.sourceCycleId ?? (cycle ? computation.actionId : undefined)
    const allowedMovers = new Set<string>([computation.actorId])
    const delegated: StatusChange[] = []
    const imports = new Map<string, string>()
    const statuses = new Map<
      Module,
      {
        changes: StatusChange[]
        reveals: import('@perspectra/sdk/contracts').StatusReveal[]
        description?: string
        activityKey?: string
        revealRequests?: { observerId: string; holderId: string | null; key: string }[]
      }
    >()
    const queueStatus = (module: Module, data: StatusEventData) => {
      const group = statuses.get(module) ?? { changes: [], reveals: [] }
      group.changes.push(...data.changes)
      group.revealRequests ??= []
      group.revealRequests.push(...data.reveals.map(({ observerId, holderId, key }) => ({ observerId, holderId, key })))
      if (data.description !== undefined) group.description = data.description
      if (data.source.kind === 'activity') group.activityKey = data.source.activityKey
      statuses.set(module, group)
    }
    const activities = new Set<string>()
    for (const { module, effect, operation, hook } of proposals)
      this.#call(module, 'validateEffect', () => {
        if (effect.kind === 'object') {
          events.push(this.#objectEffect(module, effect, computation, withDrafts(computation.events, events)))
        } else if (effect.kind === 'component') {
          const prefix = withDrafts(computation.events, events)
          const scene = effect.reveals?.length ? this.#scene(prefix, computation.actorId) : []
          const recipients = computation.recipients.filter(id => scene.includes(id))
          const source =
            sourceCycleId !== undefined
              ? { kind: 'cycle', cycleId: sourceCycleId }
              : { kind: 'operation', operation, actorId: computation.actorId }
          events.push(
            this.#componentEffect(module, effect, prefix, recipients, {
              ...source,
              moduleId: module.definition.id,
              ...(computation.activityKey ? { activityKey: computation.activityKey } : {}),
            }),
          )
        } else if (effect.kind === 'status-result') {
          if (cycle) throw new TypeError('GAMEPLAY_OPERATION_RESULT_OUTSIDE_OPERATION')
          const result = parseStatusOperationResult(
            effect.result,
            this.operations.get(computation.operationId)?.definition.status !== undefined &&
              computation.actorId === this.options.manifest.playerBindings[0]?.characterId,
          )
          if ('rejected' in result) throw new TypeError('rejections must be returned by the Handler')
          const data: StatusEventData = {
            source: {
              kind: 'operation',
              operation: computation.operationId,
              actorId: computation.actorId,
            },
            changes: result.changes as StatusChange[],
            reveals: module.state.reveals(
              computation.events,
              result.changes as StatusChange[],
              result.reveals,
              computation.actorId,
            ),
            description: result.description,
          }
          module.state.validate(computation.events, data, computation.recipients)
          queueStatus(module, data)
          if (result.items !== undefined)
            events.push(
              ...adjudicateItemChanges({
                events: computation.events,
                actorId: computation.actorId,
                interactionId: computation.actionId,
                sceneIds: this.#scene(computation.events, computation.actorId),
                entityIds: this.options.manifest.entities.map(row => row.entityId),
                value: result.items,
              }),
            )
          computation.presentation = {
            ...(result.sceneReaction === false ? { sceneReaction: false } : {}),
            description: result.description,
            scope: statusObservationScope(
              result.audience,
              computation.actorId,
              this.#scene(computation.events, computation.actorId),
            ),
          }
        } else if (effect.kind === 'activity-result') {
          const activity = module.definition.activities?.find(value => value.key === effect.activityKey)
          if (!activity?.behavior || cycle) throw new TypeError('GAMEPLAY_ACTIVITY_EFFECT_NOT_OWNED')
          if (activities.has(activity.key)) throw new TypeError('GAMEPLAY_ACTIVITY_EFFECT_NOT_OWNED_OR_CONFLICTING')
          activities.add(activity.key)
          const state = activityProgress(computation.events).get(effect.activityKey)
          if (!state) throw new TypeError('GAMEPLAY_ACTIVITY_MISSING')
          const rules = this.#rulesFor(activity)
          const result = parseActivityOperationResult(effect.result, rules, state)
          if ('rejected' in result) throw new TypeError('rejections must be returned by the Handler')
          if (result.points?.length) throw new TypeError('activity points must be returned by the Handler')
          events.push(
            activityUpdatedEvent({
              key: activity.key,
              state: result.next,
              description: result.description,
              actorId: computation.actorId,
              actionId: computation.actionId,
              operation: computation.operationId.split(':').at(-1)!,
            }),
          )
          if (result.status !== undefined)
            queueStatus(
              module,
              statusData(
                module.state.activityEvent(
                  computation.events,
                  activity.key,
                  computation.actorId,
                  result.status,
                  this.#scene(computation.events, computation.actorId),
                ),
              ),
            )
          for (const move of result.moves ?? []) {
            if (!module.definition.physicalEffects?.characters.includes(move.characterId))
              throw new TypeError('GAMEPLAY_MOVER_NOT_DECLARED')
            allowedMovers.add(move.characterId)
            const fromLocationId = currentLocation(computation.events, move.characterId) ?? null
            if (fromLocationId !== move.locationId)
              events.push({
                eventType: 'character.moved',
                eventVersion: 1,
                data: {
                  characterId: move.characterId,
                  fromLocationId,
                  toLocationId: move.locationId,
                  movementSource: {
                    kind: 'activity',
                    moduleId: module.definition.id,
                    activityKey: activity.key,
                    operation,
                    phase: result.next.game.phase,
                    ...(sourceCycleId === undefined ? { actorId: computation.actorId } : { cycleId: sourceCycleId }),
                    actionId: computation.actionId,
                  },
                },
              })
          }
          if (result.items !== undefined) {
            for (const item of result.items)
              if (!module.definition.physicalEffects?.entities.includes(String(statusObject(item).entityId)))
                throw new TypeError('GAMEPLAY_ITEM_NOT_DECLARED')
            events.push(
              ...ruledItemChanges({
                manifest: this.options.manifest,
                events: [...computation.events, ...events],
                actorId: computation.actorId,
                interactionId: computation.actionId,
                value: result.items,
              }),
            )
          }
          if (result.privateNotes)
            events.push(
              ...activityNoteObservations({
                state: result.next,
                notes: result.privateNotes,
                actorId: computation.actorId,
                actionId: computation.actionId,
                operation: computation.operationId.split(':').at(-1)!,
              }),
            )
          if (result.playerExpression !== undefined) {
            if (computation.actorId !== this.#player() || !computation.resolveSpeech)
              throw new TypeError('GAMEPLAY_PLAYER_EXPRESSION_REQUIRES_CORE_RESOLUTION')
            const expression = statusObject(result.playerExpression),
              field = Object.hasOwn(expression, 'narration') ? 'narration' : 'text'
            statusExact(expression, [field])
            if (
              typeof expression[field] !== 'string' ||
              !String(expression[field]).trim() ||
              String(expression[field]).length > 2000
            )
              throw new TypeError('GAMEPLAY_PLAYER_EXPRESSION_INVALID')
            const policy = rules.policy(
              this.#call(module, 'activity.policy', () =>
                activity.behavior!.policy(
                  this.#policyInput(rules, state, computation.events, computation.actorId, module),
                  computation.actorId,
                ),
              ),
              state,
              computation.actorId,
            )
            checkActivityExpression(
              policy,
              field === 'text' ? { speech: expression[field]! } : { narration: expression[field]! },
            )
            events.push(
              ...computation.resolveSpeech({
                text: field === 'text' ? expression[field]! : '',
                ...(field === 'narration' ? { narration: expression[field]! } : {}),
                scope: 'scene_public',
              }),
            )
          }
          computation.presentation = {
            description: result.description,
            scope: {
              scope: 'direct',
              recipientIds: result.audience === 'self' ? [computation.actorId] : state.participants,
            },
          }
        } else if (effect.kind === 'status') {
          if (!Array.isArray(effect.changes) || !Array.isArray(effect.reveals))
            throw new TypeError('GAMEPLAY_STATE_EFFECT_INVALID')
          const group = statuses.get(module) ?? { changes: [], reveals: [] }
          for (const change of effect.changes) {
            statusExact(statusObject(change), ['holderId', 'key', 'value'])
            if (module.keys.has(change.key)) group.changes.push(copy(change))
            else {
              const { owner, proposal } = proposeImportedState(
                this.#stateLinks.get(module),
                computation.actorId,
                change,
              )
              const slot = statusSlot(proposal)
              const from = module.definition.id + ' / ' + operation + ' / ' + hook
              const target = owner?.definition.id ?? 'status'
              imports.set(slot, (imports.has(slot) ? imports.get(slot) + ' + ' : '') + from + ' → ' + target)
              if (owner) {
                const owned = statuses.get(owner) ?? { changes: [], reveals: [] }
                owned.changes.push(proposal)
                statuses.set(owner, owned)
              } else delegated.push(proposal)
            }
          }
          for (const reveal of effect.reveals) {
            if (!module.keys.has(reveal.key)) throw new TypeError('GAMEPLAY_STATE_REVEAL_NOT_OWNED')
            if (cycle && reveal.observerId !== reveal.holderId) throw new TypeError('GAMEPLAY_CYCLE_REVEAL_NOT_OWNED')
            group.reveals.push(copy(reveal))
          }
          if (group.changes.length || group.reveals.length || !effect.changes.length) statuses.set(module, group)
        } else if (effect.kind === 'activity') {
          const definition = module.definition.activities?.find(activity => activity.key === effect.activityKey)
          if (!definition || activities.has(definition.key))
            throw new TypeError('GAMEPLAY_ACTIVITY_EFFECT_NOT_OWNED_OR_CONFLICTING')
          activities.add(definition.key)
          const state = copy(effect.state)
          const previous = activityProgress(computation.events).get(definition.key)
          if (
            !Array.isArray(state.participants) ||
            state.participants[0] !== this.#player() ||
            state.participants.some(id => !this.options.manifest.characters.some(row => row.characterId === id))
          )
            throw new TypeError('GAMEPLAY_ACTIVITY_PARTICIPANTS_INVALID')
          if (previous?.id === state.id) {
            if (
              state.revision !== previous.revision + 1 ||
              JSON.stringify(state.participants) !== JSON.stringify(previous.participants)
            )
              throw new TypeError('GAMEPLAY_ACTIVITY_REVISION_OR_PARTICIPANTS_STALE')
          } else if (state.revision !== 1 || previous?.game.active)
            throw new TypeError('GAMEPLAY_ACTIVITY_INITIAL_REVISION_INVALID')
          const rules = this.#stateRules(definition, state)
          let event = activityUpdatedEvent({
            key: definition.key,
            state,
            description: effect.description,
            actorId: computation.actorId,
            actionId: computation.actionId,
            operation: computation.operationId,
          })
          if (sourceCycleId !== undefined) {
            const { actorId: _actorId, ...data } = statusObject(event.data)
            event = {
              ...event,
              data: {
                ...data,
                source: { kind: 'cycle', cycleId: sourceCycleId },
              } as WorldJsonObject,
            }
          }
          rules.state([...computation.events, event])
          activityProgress([...computation.events, ...events, event])
          events.push(event)
        } else if (effect.kind === 'event') {
          const event = copy(effect.event)
          if (event.eventVersion !== 1) throw new TypeError('GAMEPLAY_EVENT_VERSION_INVALID')
          const data = statusObject(event.data)
          if (event.eventType === 'observation.upsert') {
            const value = statusObject(data.value),
              observerId = String(value.observerId)
            if (!computation.recipients.includes(observerId))
              throw new TypeError('GAMEPLAY_OBSERVATION_AUDIENCE_INVALID')
            const { actorId: _actorId, ...content } = copy(statusObject(value.content))
            events.push({
              eventType: event.eventType,
              eventVersion: 1,
              data: {
                // The candidate prefix includes the main effects when deriving afterAction.
                id:
                  computation.actionId + ':' + module.definition.id + ':' + (computation.events.length + events.length),
                value: {
                  observerId,
                  content: {
                    ...content,
                    ...(sourceCycleId !== undefined
                      ? { source: { kind: 'cycle', cycleId: sourceCycleId } }
                      : { actorId: computation.actorId }),
                    status: 'accepted',
                  },
                },
              } as WorldJsonObject,
            })
          } else {
            if (
              (cycle && !(cycleMoves && event.eventType === 'character.moved')) ||
              !['character.moved', 'entity.transferred', 'entity.taken', 'entity.upsert'].includes(event.eventType)
            )
              throw new TypeError('GAMEPLAY_EVENT_NOT_ALLOWED')
            // 旧外观事件不得夹带容器、模板或父节点写入。
            if (
              event.eventType === 'entity.upsert' &&
              ['access', 'parent', 'templateId'].some(key => Object.hasOwn(data, key))
            )
              throw new TypeError('GAMEPLAY_EVENT_NOT_ALLOWED')
            if (
              cycle &&
              cycleMoves &&
              !module.definition.physicalEffects?.characters.includes(String(data.characterId))
            )
              throw new TypeError('GAMEPLAY_MOVER_NOT_DECLARED')
            if (event.eventType !== 'entity.upsert' && data.characterId !== computation.actorId) {
              if (
                event.eventType !== 'character.moved' ||
                !module.definition.physicalEffects?.characters.includes(String(data.characterId))
              )
                throw new TypeError('GAMEPLAY_PHYSICAL_ACTOR_MISMATCH')
              allowedMovers.add(String(data.characterId))
            }
            if (
              typeof data.entityId === 'string' &&
              !itemIsReachable(
                computation.events,
                computation.actorId,
                data.entityId,
                this.#scene(computation.events, computation.actorId),
              )
            )
              throw new TypeError('GAMEPLAY_ITEM_NOT_REACHABLE')
            assertPhysicalEffects({
              manifest: this.options.manifest,
              events: computation.events,
              drafts: [...events, event],
              actorId: computation.actorId,
              allowedMovers: [...allowedMovers],
            })
            if (event.eventType === 'character.moved') {
              const { movementRule, ...route } = event.data as WorldJsonObject
              events.push({
                ...event,
                data: {
                  ...route,
                  movementSource: {
                    kind: 'gameplay',
                    moduleId: module.definition.id,
                    operation,
                    hook,
                    ...(sourceCycleId === undefined ? { actorId: computation.actorId } : { cycleId: sourceCycleId }),
                    actionId: computation.actionId,
                    ...(typeof movementRule === 'string' ? { rule: movementRule } : {}),
                  },
                },
              })
            } else events.push(event)
          }
        } else throw new TypeError('GAMEPLAY_EFFECT_KIND_UNKNOWN')
      })
    if (imports.size) checkImportedWrites(imports, [delegated, ...[...statuses.values()].map(g => g.changes)])
    const sourceFor = (activityKey: string | undefined): StatusEventData['source'] =>
      sourceCycleId !== undefined
        ? { kind: 'cycle', cycleId: sourceCycleId, ...(activityKey === undefined ? {} : { activityKey }) }
        : {
            kind: 'operation',
            operation: computation.operationId,
            actorId: computation.actorId,
            ...(activityKey ? { activityKey } : {}),
          }
    const appendStatus = (data: StatusEventData) => {
      const event: WorldEventDraft = {
        eventType: 'status.updated',
        eventVersion: 1,
        data: data as unknown as WorldJsonObject,
      }
      if (imports.size && data.changes.some(change => imports.has(statusSlot(change))))
        this.#writeOrigins.set(event, imports)
      events.push(event)
    }
    if (delegated.length) {
      const data: StatusEventData = { source: sourceFor(computation.activityKey), changes: delegated, reveals: [] }
      this.options.sharedStatus!.validate(computation.events, data, computation.recipients)
      appendStatus(data)
    }
    for (const [module, group] of statuses)
      this.#call(module, 'validateStateEffects', () => {
        const byAddress = new Map<string, StatusChange[]>()
        for (const change of group.changes) {
          const key = statusSlot(change)
          const same = byAddress.get(key) ?? []
          same.push(change)
          byAddress.set(key, same)
        }
        const truth = this.#truth(module, computation.events)
        const conflict = [...byAddress.values()].some(same => same.length > 1)
        if (conflict && !module.definition.combineChanges)
          throw new TypeError('GAMEPLAY_STATE_CONFLICT: owner merge is required')
        const changes = conflict
          ? copy(
              module.definition.combineChanges!({ state: readonlyData(truth), changes: readonlyData(group.changes) }),
            )
          : group.changes
        if (
          !Array.isArray(changes) ||
          changes.some(change => !module.keys.has(change.key)) ||
          new Set(changes.map(statusSlot)).size !== changes.length
        )
          throw new TypeError('GAMEPLAY_OWNER_MERGE_INVALID')
        const requests = [
          ...new Map(
            (group.revealRequests ?? []).map(value => [
              JSON.stringify([value.observerId, value.holderId, value.key]),
              value,
            ]),
          ).values(),
        ]
        const reveals = [
          ...group.reveals,
          ...(group.revealRequests
            ? module.state.reveals(computation.events, changes, requests, computation.actorId)
            : []),
        ]
        if (!cycle)
          for (const change of changes) {
            if (
              change.holderId === computation.actorId &&
              (!imports.size || !imports.has(statusSlot(change))) &&
              !reveals.some(
                reveal =>
                  reveal.observerId === computation.actorId &&
                  reveal.holderId === change.holderId &&
                  reveal.key === change.key,
              )
            )
              reveals.push({ ...change, observerId: computation.actorId })
          }
        const activityKey = group.activityKey ?? computation.activityKey
        const data: StatusEventData = {
          source: sourceFor(activityKey),
          changes,
          reveals,
          ...(group.description === undefined ? {} : { description: group.description }),
        }
        if (group.activityKey !== undefined && sourceCycleId === undefined)
          data.source = { kind: 'activity', activityKey: group.activityKey, actorId: computation.actorId }
        module.state.validate(computation.events, data, computation.recipients)
        appendStatus(data)
      })
    // Empty derivations still validate activity exclusivity, but have no physical drafts to replay.
    activityProgress(events.length ? withDrafts(computation.events, events) : computation.events)
    if (!events.length) return events
    assertPhysicalEffects({
      manifest: this.options.manifest,
      events: computation.events,
      drafts: events,
      actorId: computation.actorId,
      allowedMovers: [...allowedMovers],
    })
    return events
  }

  #settle(
    selected: SelectedBinding | undefined,
    computation: Computation,
    main: WorldEventDraft[],
    target: { kind: string; id: string },
    parameters: WorldJsonObject,
    outcome: WorldJsonValue,
  ) {
    if (!selected || selected.binding.mode === 'allow') return
    const { owner, state, binding } = selected
    assertNoAdditionalProgress(owner.key, main)
    const native = this.operations.activity(owner.key)
    const rules = owner.rules ?? this.#stateRules(this.#activity(owner.key).definition, state)
    const propose = () =>
      proposeSettlement(
        selected,
        rules,
        {
          state,
          actorId: computation.actorId,
          bindingId: binding.id,
          operation: binding.operation,
          targetRef: target,
          parameters,
          outcome,
        },
        computation.actionId,
      )
    const result = native ? this.#call(native.module, 'activity.settle:' + binding.id, propose) : propose()
    if ('rejected' in result) return settlementRefusal(this.#reject(result.rejected))
    main.push(result.event, ...result.observations)
  }

  #target(actorId: CharacterId, targetId?: string) {
    const id = targetId ?? actorId
    const kind =
      id === actorId || this.#characterIds.has(id) ? 'character' : this.#locationIds.has(id) ? 'location' : 'entity'
    return { kind, id }
  }
  adjudicate(
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    operationId: string,
    parameters: unknown,
    actionId: string = randomUUID(),
    targetId?: string,
    resolveSpeech?: Computation['resolveSpeech'],
  ): RulebookResolution {
    return this.#adjudicate(events, actorId, operationId, parameters, actionId, undefined, targetId, resolveSpeech)
  }

  #adjudicate(
    events: readonly RulebookEvent[],
    actorId: CharacterId,
    operationId: string,
    parameters: unknown,
    actionId: string = randomUUID(),
    verifyTarget?: (limits: readonly string[] | undefined) => boolean,
    targetId?: string,
    resolveSpeech?: Computation['resolveSpeech'],
    sendMessage?: (text: string) => RulebookResolution,
  ): RulebookResolution {
    this.#ready()
    const operation = this.operations.get(operationId)
    if (!operation) throw new TypeError('GAMEPLAY_OPERATION_NOT_REGISTERED')
    if (!this.options.manifest.characters.some(character => character.characterId === actorId))
      throw new TypeError('GAMEPLAY_ACTOR_NOT_BOUND')
    if (!this.operations.granted(actorId, operationId)) return this.#notGranted()
    const foreground = this.#foreground(events, actorId)
    const selected = this.operations.select(foreground, actorId, operationId, 1)
    if (selected === false)
      return this.#reject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION', message: '当前阶段或回合不允许此操作。' })
    if (!this.operations.inScope(operationId, selected)) return this.#notGranted()
    const activityRejection = this.#activityAdmission(operation, events, actorId)
    if (activityRejection) return this.#reject({ code: 'GAMEPLAY_ACTIVITY_NOT_AVAILABLE', message: activityRejection })
    const interactions = operation.definition.activity
      ? undefined
      : this.#activityPolicy(foreground, events, actorId)?.interactions
    if (interactions && !interactions.includes(operationId))
      return this.#reject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION', message: '活动期间禁止此交互' })
    const params = operation.contract.parseParameters(parameters)
    if (!verifyTarget && operation.definition.offer && !operation.definition.status && !operation.definition.activity) {
      const base = this.options.baseAffordances
      const candidates = () =>
        base
          ? this.#baseOffers(
              { affordances: base },
              { manifest: this.options.manifest, characterId: actorId, events },
              interactions,
            )
          : []
      const match = admitCandidate(
        this.#offers(operation, events, actorId, candidates),
        params,
        targetId === undefined ? undefined : { id: targetId },
      )
      if (!match) {
        // Legacy direct commands supplied only business parameters. Preserve their authored refusal
        // (e.g. duplicate contact) without accepting an absent offer or running its handler.
        if (targetId === undefined && !selected && !identifiesOffer(operation, 'gameplay')) {
          const refused = this.#restrict(events, actorId, operationId, params)
          if (refused) return this.#reject(refused)
        }
        return this.#reject({ code: 'GAMEPLAY_OPERATION_TARGET_UNAVAILABLE', message: '当前目标不可执行该操作。' })
      }
      targetId = match.targetRef.id
    }
    if (verifyTarget && !verifyTarget(interactions))
      return this.#reject({ code: 'GAMEPLAY_OPERATION_TARGET_UNAVAILABLE', message: '当前目标不可执行该操作。' })
    const statusRejection = this.#statusAdmission(operation, events, actorId, params, targetId)
    if (statusRejection) return this.#reject({ code: 'GAMEPLAY_STATUS_NOT_AVAILABLE', message: statusRejection })
    const rejection = this.#restrict(events, actorId, operationId, params)
    if (rejection) return this.#reject(rejection)
    const participants = operation.definition.activity
      ? activityProgress(events).get(operation.definition.activity.key)!.participants
      : []
    const messageField = operation.definition.messageOutcomeField
    if (messageField && (!targetId || !sendMessage))
      return this.#reject({ code: 'GAMEPLAY_CONTACT_UNAVAILABLE', message: '请通过当前可用的联系人发送。' })
    const computation: Computation = {
      actorId,
      events,
      operationId,
      actionId,
      recipients: messageField
        ? [actorId, targetId!]
        : [...new Set([...this.#scene(events, actorId), ...participants])],
      provenance: new WeakMap(),
      ...this.#activityScope(events, actorId),
      ...(targetId === undefined ? {} : { targetId }),
      ...(resolveSpeech ? { resolveSpeech } : {}),
    }
    const resolution = this.#resolve(operation, params, computation, true)
    if (resolution.status === 'rejected') return this.#reject(resolution.rejection)
    let delivery: RulebookResolution | undefined
    if (messageField) {
      const text = statusObject(resolution.outcome)[messageField]
      if (typeof text !== 'string') throw new TypeError('GAMEPLAY_MESSAGE_TEXT_INVALID')
      delivery = sendMessage!(text)
      if (delivery.status === 'rejected') return delivery
      if (
        !delivery.events.some(event => {
          if (event.eventType !== 'character.speak') return false
          const speech = statusObject(event.data)
          return (
            speech.characterId === actorId &&
            speech.scope === 'direct' &&
            Array.isArray(speech.addresseeIds) &&
            speech.addresseeIds.length === 1 &&
            speech.addresseeIds[0] === targetId
          )
        })
      )
        return this.#reject({ code: 'GAMEPLAY_CONTACT_UNAVAILABLE', message: '短信未投递。' })
    }
    const main = this.#effects(this.#proposals(operation.module, resolution.effects, computation), computation)
    if (resolution.points?.length) {
      const update = main.find(
        event =>
          event.eventType === 'activity.updated' &&
          statusObject(event.data).activityKey === operation.definition.activity?.key,
      )
      if (!update) throw new TypeError('GAMEPLAY_ACTIVITY_POINT_REQUIRES_UPDATE')
      attachActivityPoints(update, resolution.points)
    }
    const refused = this.#settle(
      selected,
      computation,
      main,
      this.#target(actorId, targetId),
      params,
      resolution.outcome,
    )
    if (refused) return refused
    const after = this.#derive(computation, main, resolution.outcome)
    if (selected && selected.binding.mode !== 'allow') assertNoAdditionalProgress(selected.owner.key, after)
    if (delivery) {
      const addressedSpeech = (raw: unknown): raw is WorldJsonObject => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
        const speech = statusObject(raw)
        return (
          speech.characterId === actorId &&
          speech.scope === 'direct' &&
          Array.isArray(speech.addresseeIds) &&
          speech.addresseeIds.length === 1 &&
          speech.addresseeIds[0] === targetId
        )
      }
      const delivered = delivery.events.map(event => {
        if (event.eventType !== 'observation.upsert' && event.eventType !== 'character.speak') return event
        const data = statusObject(event.data) as WorldJsonObject
        if (event.eventType === 'character.speak' && addressedSpeech(data))
          return { ...event, data: { ...data, messageAttachment: operationId } }
        if (event.eventType !== 'observation.upsert') return event
        const value = statusObject(data.value) as WorldJsonObject,
          content = statusObject(value.content) as WorldJsonObject
        if (value.observerId !== targetId || !addressedSpeech(content.speech)) return event
        return {
          ...event,
          data: {
            ...data,
            value: { ...value, content: { ...content, speech: { ...content.speech, messageAttachment: operationId } } },
          },
        }
      })
      return { ...delivery, events: [...delivered, ...main, ...after], sceneReaction: false }
    }
    const textEvents: WorldEventDraft[] = []
    for (const recipient of computation.presentation ? [] : computation.recipients) {
      let text =
        recipient === actorId ? '这次操作已完成。' : '目击了一次' + (operation.definition.ui?.label ?? '操作') + '。'
      const npc = operation.definition.npc
      if (npc) {
        try {
          const input = {
            actorId,
            recipientId: brandId(recipient, 'CharacterId'),
            outcome: readonlyData(resolution.outcome),
          }
          const projection = npc.projectResult
            ? this.#call(operation.module, 'projectResult', () => npc.projectResult!(input))
            : recipient === actorId
              ? resolution.outcome
              : undefined
          if (projection !== undefined)
            text = this.#call(operation.module, 'formatResult', () => {
              const result = npc.formatResult({ ...input, outcome: operation.contract.parseOutcome(projection) })
              if (typeof result !== 'string' || result.length > 2000)
                throw new TypeError('GAMEPLAY_RESULT_TEXT_INVALID')
              return result
            })
        } catch {
          /* Presentation is optional; call boundary already retained a safe plugin diagnostic. */
        }
      } else if (operation.definition.activity) {
        const { key } = operation.definition.activity,
          { definition } = this.#activity(key)
        const state = activityProgress(events).get(key)!
        const recipientId = brandId(recipient, 'CharacterId')
        try {
          const input = {
            activityId: state.id,
            operationId,
            actorId,
            recipientId,
            outcome: readonlyData(resolution.outcome),
          }
          const projected = definition.projectResult
            ? this.#call(operation.module, 'activity.projectResult', () => definition.projectResult!(input))
            : recipient === actorId
              ? resolution.outcome
              : undefined
          if (projected !== undefined)
            text = this.#call(operation.module, 'activity.formatResult', () => {
              const outcome = copy(projected)
              if (!this.#activityValidators.get(key)!(outcome))
                throw new TypeError('activity result projection failed its Schema')
              const value = definition.formatResult({ activityId: state.id, actorId, recipientId, outcome })
              if (typeof value !== 'string' || value.length > 2000) throw new TypeError('invalid activity result text')
              return value
            })
        } catch {
          /* Optional presentation failure already has a safe diagnostic. */
        }
      }
      textEvents.push({
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: gameplayReceiptId(actionId, recipient),
          value: {
            observerId: recipient,
            content: { status: 'accepted', actorId, operationId, resultDescription: text },
          },
        },
      })
    }
    return {
      status: 'accepted',
      events: [...main, ...after, ...textEvents],
      ...(computation.presentation?.sceneReaction === false ? { sceneReaction: false } : {}),
      observationScope: computation.presentation?.scope ?? { scope: 'scene_public' },
      ...(computation.presentation ? { description: computation.presentation.description } : {}),
    }
  }

  /** The player readout may append status controls after the Core projection. Keep both presentations identical. */
  projectDelegated(offers: readonly ActionAffordance[], events: readonly RulebookEvent[], actorId: CharacterId) {
    if (!this.operations.hasBindings) return offers
    const active = this.#foreground(events, actorId)
    if (!active || !this.operations.bindings(active[0])) return offers
    return offers.map(offer =>
      !offer.interactions
        ? offer
        : {
            ...offer,
            interactions: offer.interactions.flatMap(option => {
              if (option.activityBinding !== undefined || !option.definitionRef) return [option]
              const ref = statusObject(option.definitionRef)
              const id = String(ref.id)
              if (this.operations.has(id) && !this.operations.get(id)?.definition.status) return [option]
              const selected = this.operations.select(active, actorId, id, Number(ref.version))
              if (selected === false) return []
              if (!selected) return [option]
              if (selected.binding.mode === 'allow')
                return [
                  {
                    ...option,
                    ...(selected.binding.label ? { label: selected.binding.label } : {}),
                    activityBinding: bindingProjection(selected),
                  },
                ]
              if (typeof option.bindingId !== 'string') throw new TypeError('GAMEPLAY_DELEGATED_BINDING_INVALID')
              return [
                {
                  ...option,
                  bindingId: delegatedPrefix(selected, actorId) + option.bindingId,
                  activityBinding: {
                    ...bindingProjection(selected),
                    sourceBinding: option.bindingId,
                  },
                  ...(selected.binding.label ? { label: selected.binding.label } : {}),
                },
              ]
            }),
          },
    )
  }
  #moveOffer(offer: ActionAffordance, events: readonly RulebookEvent[], actorId: CharacterId, views?: AffordanceViews) {
    if (offer.actionType !== 'move' || !offer.destinations) return offer
    return {
      ...offer,
      destinations: offer.destinations.filter(
        destination => !this.#restrict(events, actorId, 'move', { locationId: destination.locationId }, true, views),
      ),
    }
  }
  #baseOffers(
    base: Pick<RulebookResolver, 'affordances'>,
    context: Parameters<RulebookResolver['affordances']>[0],
    limits: readonly string[] | undefined,
    views?: AffordanceViews,
    deferMoves = false,
  ) {
    const actorId = brandId(String(context.characterId), 'CharacterId')
    let activity: string | undefined
    const offers = base.affordances(context).flatMap(offer => {
      if (offer.actionType === 'move' && offer.destinations)
        return [deferMoves ? offer : this.#moveOffer(offer, context.events, actorId, views)]
      if (offer.actionType === 'interact') {
        const interactions: WorldJsonObject[] = []
        for (const option of offer.interactions ?? []) {
          const ref = statusObject(option.definitionRef)
          const id = String(ref.id)
          const args = statusObject(option.arguments ?? {}) as WorldJsonObject
          const local =
            isActivityControl(id, option.bindingId) &&
            (activity ??= this.#activityScope(context.events, actorId).activityKey)
          const operation = local ? 'activity:' + local + ':' + id.slice(9) : id
          if ((!local && limits && !limits.includes(id)) || !this.operations.granted(actorId, operation)) continue
          let parameters = args
          if (local) {
            const { activityId: _id, revision: _rev, ...rest } = args
            parameters = rest
          }
          if (this.#restrict(context.events, actorId, operation, parameters, true, views)) continue
          // A local control keeps its revision-bound envelope. Only the presentation hint
          // comes from the full, activity-qualified operation reference.
          const tool = this.operations.describe(operation, Number(ref.version))?.tool
          interactions.push(tool ? { ...option, toolProjection: { ...tool } } : option)
        }
        return [{ ...offer, interactions }]
      }
      return this.#restrict(context.events, actorId, offer.actionType, {}, true, views) ? [] : [offer]
    })
    return this.projectDelegated(offers, context.events, actorId)
  }

  resolver(
    base: RulebookResolver,
    options: {
      readonly permissions?: (resolver: RulebookResolver) => RulebookResolver
      readonly interactions?: readonly string[]
    } = {},
  ): RulebookResolver {
    // Core binds gameplay again at createTurn. Preserve this instance's complete Host chain, including role limits.
    const bound = this.#boundRules.has(base)
    if (bound && options.interactions === undefined && !options.permissions) return base
    // An activity's own controls have separate turn, operation and revision checks in #activityAdmission.
    const allowed = (operation: Operation | undefined) =>
      !operation ||
      operation.definition.activity !== undefined ||
      options.interactions === undefined ||
      options.interactions.includes(operation.definition.id)
    const resolver: RulebookResolver = {
      affordances: context => {
        this.#ready()
        const actorId = brandId(String(context.characterId), 'CharacterId')
        // A stricter explicit binding can only remove existing choices, never regenerate them.
        if (bound) {
          return base.affordances(context).flatMap((offer): ActionAffordance[] => {
            if (offer.actionType !== 'interact') return [offer]
            const interactions = (offer.interactions ?? []).filter(option => {
              const id = String(statusObject(option.definitionRef).id)
              return isActivityControl(id, option.bindingId) || allowed(this.operations.get(id))
            })
            return interactions.length ? [{ ...offer, interactions }] : []
          })
        }
        // All offers in this query share the same event snapshot and observer.
        const progress = activityProgress(context.events)
        const active = this.#foreground(context.events, actorId, progress)
        const policy = this.#activityPolicy(active, context.events, actorId)
        const limits = policy?.interactions
        const hideMoves = policy?.move === false
        const projections = new Map<Module, WorldJsonObject>()
        let world: WorldJsonObject | undefined
        let candidates: readonly ActionAffordance[] | undefined
        let location: string | null | undefined
        const views: AffordanceViews = {
          project: module => {
            const existing = projections.get(module)
            if (existing !== undefined) return existing
            const state = readonlyData(this.#project(module, context.events, actorId, true))
            projections.set(module, state)
            return state
          },
          world: () => (world ??= readonlyData(this.#world(context.events, actorId, true))),
          // A hidden move is still an input to authored offers. Check its destinations
          // only if there is such an offer, and before the candidate list leaves the Host.
          candidates: value =>
            (candidates ??= readonlyData(
              hideMoves ? value.map(offer => this.#moveOffer(offer, context.events, actorId, views)) : value,
            )),
          location: () =>
            location === undefined ? (location = currentLocation(context.events, actorId) ?? null) : location,
        }
        const baseOffers = this.#baseOffers(base, context, limits, views, hideMoves)
        const activities = active
          ? progress.size === 1
            ? [active[0]]
            : [...progress].flatMap(([key, state]) =>
                state.game.active && state.participants.includes(actorId) ? [key] : [],
              )
          : []
        let only = limits ?? options.interactions
        if (limits && options.interactions) {
          const allowedIds = new Set(options.interactions)
          only = limits.filter(id => allowedIds.has(id))
        }
        // Every attachment uses the same empty-parameter channel check in this query.
        // Delivery rechecks the actual recipient and text at submission.
        let messageBlocked: boolean | undefined
        return this.#offerResolver.resolve({
          actorId,
          activities,
          only,
          base: hideMoves ? baseOffers.filter(offer => offer.actionType !== 'move') : baseOffers,
          binding: operation => {
            if (
              operation.definition.messageOutcomeField &&
              (messageBlocked ??= Boolean(
                this.#restrict(context.events, actorId, MESSAGE_DEFINITION_ID, {}, true, views),
              ))
            )
              return
            if (!allowed(operation) || this.#activityAdmission(operation, context.events, actorId, progress)) return
            if (!operation.definition.activity && limits && !limits.includes(operation.definition.id)) return
            const selected = this.operations.select(active, actorId, operation.definition.id, 1)
            if (selected === false || !this.operations.inScope(operation.definition.id, selected)) return
            return {
              id: selected ? bindingEnvelope(selected) : this.#binding(operation, context.events, progress),
              ...(selected ? { activity: bindingProjection(selected), label: selected.binding.label } : {}),
            }
          },
          enumerate: operation => this.#offers(operation, context.events, actorId, baseOffers, views),
          restricted: (id, parameters) => Boolean(this.#restrict(context.events, actorId, id, parameters, true, views)),
        })
      },
      resolve: context => {
        this.#ready()
        let parameters = statusObject(context.action.parameters)
        const reference =
          parameters.definitionRef !== undefined && parameters.definitionRef !== null
            ? statusObject(parameters.definitionRef)
            : undefined
        const operationId =
          context.action.actionType === 'interact' && typeof reference?.id === 'string'
            ? reference.id
            : context.action.actionType
        const actorId = brandId(String(context.characterId), 'CharacterId')
        // Existing Host controls translate their envelope into the registered Handler. No legacy Handler is called.
        const active = this.#foreground(context.events, actorId)
        const local = isActivityControl(operationId, parameters.bindingId)
        const alias = local && active ? 'activity:' + active[0] + ':' + operationId.slice(9) : operationId
        const control = this.operations.get(alias)
        if (!this.operations.granted(actorId, alias)) return this.#notGranted()
        if (!allowed(control))
          return this.#reject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION', message: '活动期间禁止此交互' })
        if (bound) return base.resolve(context)
        if (reference && !control && !local) {
          const limits = this.#activityPolicy(active, context.events, actorId)?.interactions
          if (limits && !limits.includes(operationId))
            return this.#reject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION', message: '活动期间禁止此交互' })
        }
        const delegated =
          !local && reference && (!control || control.definition.status)
            ? this.operations.select(active, actorId, operationId, Number(reference.version))
            : undefined
        if (delegated === false)
          return this.#reject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION', message: '当前阶段或回合不允许此操作。' })
        if (delegated && delegated.binding.mode !== 'allow') {
          const prefix = delegatedPrefix(delegated, actorId)
          if (typeof parameters.bindingId !== 'string' || !parameters.bindingId.startsWith(prefix))
            return this.#reject({ code: 'GAMEPLAY_OPERATION_BINDING_INVALID', message: '当前操作绑定无效或已过期。' })
          parameters = { ...parameters, bindingId: parameters.bindingId.slice(prefix.length) }
          context = { ...context, action: { ...context.action, parameters: parameters as WorldJsonObject } }
        } else if (typeof parameters.bindingId === 'string' && parameters.bindingId.startsWith('activity-operation:'))
          return this.#reject({ code: 'GAMEPLAY_OPERATION_BINDING_INVALID', message: '当前操作绑定无效或已过期。' })
        // Only a declared control can use its Host envelope. Ordinary operations must recheck the exact offered target.
        const statusControl =
          control?.definition.status !== undefined && alias === operationId && parameters.bindingId === 'status'
        const binding = control?.definition.activity
        const activityControl =
          active !== undefined &&
          binding !== undefined &&
          binding.key === active[0] &&
          operationId === 'activity:' + binding.operationId &&
          parameters.bindingId === active[1].id
        if (context.action.actionType === 'interact' && (statusControl || activityControl)) {
          const target = statusObject(parameters.targetRef),
            args = statusObject(parameters.arguments)
          if (
            reference?.version !== 1 ||
            (!(statusControl && target.kind === 'entity') && !(target.kind === 'character' && target.id === actorId))
          )
            return this.#reject({ code: 'GAMEPLAY_OPERATION_BINDING_INVALID', message: '当前操作绑定无效或已过期。' })
          const { activityId, revision, ...activityArgs } = args
          if (activityControl && (activityId !== active[1].id || revision !== active[1].revision))
            return this.#reject({ code: 'GAMEPLAY_ACTIVITY_NOT_AVAILABLE', message: '活动请求已失效，请刷新。' })
          const resolveSpeech = (speech: WorldJsonObject) => {
            const actionId = (context.actionId ?? randomUUID()) + ':scripted-player'
            const result = base.resolve({ ...context, actionId, action: { actionType: 'speak', parameters: speech } })
            if (result.status !== 'accepted') throw new TypeError('GAMEPLAY_PLAYER_EXPRESSION_REJECTED')
            const said = result.events.find(event => event.eventType === 'character.speak')
            return [
              ...result.events,
              ...(said
                ? this.#scene(context.events, actorId).map(observerId => ({
                    eventType: 'observation.upsert',
                    eventVersion: 1,
                    data: {
                      id: actionId + ':' + observerId,
                      value: {
                        observerId,
                        content: { actorId, actionType: 'speak', status: 'accepted', speech: said.data },
                      },
                    } as WorldJsonObject,
                  }))
                : []),
            ]
          }
          const result = this.#adjudicate(
            context.events,
            actorId,
            alias,
            activityControl ? activityArgs : args,
            context.actionId,
            undefined,
            target.kind === 'entity' ? String(target.id) : undefined,
            resolveSpeech,
          )
          this.#completed.add(result)
          return result
        }
        if (!local && this.operations.has(operationId)) {
          const operation = this.operations.get(operationId)!
          const rawTarget = parameters.targetRef
          const validTarget =
            rawTarget !== null &&
            typeof rawTarget === 'object' &&
            !Array.isArray(rawTarget) &&
            Object.keys(rawTarget).length === 2 &&
            typeof (rawTarget as { kind?: unknown }).kind === 'string' &&
            Boolean((rawTarget as { kind: string }).kind) &&
            typeof (rawTarget as { id?: unknown }).id === 'string' &&
            Boolean((rawTarget as { id: string }).id)
          const selected = this.operations.select(active, actorId, operationId, 1)
          if (selected === false)
            return this.#reject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION', message: '当前阶段或回合不允许此操作。' })
          const bindingId = selected ? bindingEnvelope(selected) : this.#binding(operation, context.events)
          if (
            !validTarget ||
            typeof parameters.bindingId !== 'string' ||
            (!identifiesOffer(operation, bindingId) && parameters.bindingId !== bindingId) ||
            reference?.version !== 1
          )
            return this.#reject({ code: 'GAMEPLAY_OPERATION_BINDING_INVALID', message: '当前操作绑定无效或已过期。' })
          const target = rawTarget as { readonly kind: string; readonly id: string }
          let parsedArguments: WorldJsonObject
          try {
            parsedArguments = operation.contract.parseParameters(parameters.arguments)
          } catch (error) {
            if (error instanceof GameplayContractError && error.code === 'GAMEPLAY_ARGUMENTS_INVALID')
              return this.#reject({ code: 'GAMEPLAY_ARGUMENTS_INVALID', message: '操作参数不符合声明结构。' })
            throw error
          }
          return this.#adjudicate(
            context.events,
            actorId,
            operationId,
            parsedArguments,
            context.actionId,
            limits =>
              operation.definition.offer
                ? !!admitCandidate(
                    this.#offers(operation, context.events, actorId, this.#baseOffers(base, context, limits)),
                    parsedArguments,
                    target,
                    offer => candidateBinding(operation, actorId, bindingId, offer) === parameters.bindingId,
                  )
                : target.kind === 'character' && target.id === actorId,
            target.id,
            undefined,
            text => {
              const sms = messageParameters(target.id, text)
              const blocked = this.#restrict(context.events, actorId, MESSAGE_DEFINITION_ID, sms)
              return blocked
                ? this.#reject(blocked)
                : (this.options.messageChannel?.resolve({
                    ...context,
                    action: { ...context.action, parameters: sms },
                  }) ?? this.#reject({ code: 'GAMEPLAY_CONTACT_UNAVAILABLE', message: '短信未投递。' }))
            },
          )
        }
        let argumentsForRestriction = parameters as WorldJsonObject
        // Core interaction bindings and targets are envelope fields. The restriction sees the
        // same business arguments as the offer, while Core still adjudicates the full action.
        if (context.action.actionType === 'interact' && reference && operationId !== MESSAGE_DEFINITION_ID) {
          const args = statusObject(parameters.arguments ?? {}) as WorldJsonObject
          if (alias === operationId) argumentsForRestriction = args
          else {
            const { activityId: _id, revision: _rev, ...rest } = args
            argumentsForRestriction = rest
          }
        }
        const rejection = this.#restrict(context.events, actorId, alias, argumentsForRestriction)
        if (rejection) return this.#reject(rejection)
        const result = base.resolve(context)
        if (this.#completed.has(result)) return result
        if (result.status !== 'accepted') return result
        const computation: Computation = {
          actorId,
          events: context.events,
          operationId,
          actionId: context.actionId ?? randomUUID(),
          recipients: this.#scene(context.events, actorId),
          provenance: new WeakMap(),
          ...this.#activityScope(context.events, actorId),
        }
        const main = [...result.events]
        if (context.action.actionType === 'speak' && active) {
          for (const module of this.#modules.values()) {
            const activity = module.definition.activities?.find(value => value.key === active[0])
            if (!activity?.behavior?.onPublished) continue
            const game = this.#call(module, 'activity.onPublished', () =>
              activity.behavior!.onPublished!(
                copy(active[1]),
                actorId,
                main.find(event => event.eventType === 'character.speak')?.data ?? null,
              ),
            )
            if (game !== null) {
              const rules = this.#rulesFor(activity)
              const next = {
                ...active[1],
                revision: active[1].revision + 1,
                game: rules.game(game, active[1].participants),
              }
              main.push(
                activityUpdatedEvent({
                  key: activity.key,
                  state: next,
                  description: '',
                  actorId,
                  actionId: computation.actionId,
                  operation: 'published',
                }),
              )
            }
          }
        }
        if (delegated && delegated.binding.mode !== 'allow') {
          const target = statusObject(parameters.targetRef)
          const refused = this.#settle(
            delegated,
            computation,
            main,
            { kind: String(target.kind), id: String(target.id) },
            statusObject(parameters.arguments ?? {}) as WorldJsonObject,
            null,
          )
          if (refused) return refused
        }
        const after = this.#derive(computation, main, null)
        if (delegated && delegated.binding.mode !== 'allow') assertNoAdditionalProgress(delegated.owner.key, after)
        const completed = { ...result, events: [...main, ...after] }
        this.#completed.add(completed)
        return completed
      },
    }
    const result = options.permissions?.(resolver) ?? resolver
    this.#boundRules.add(result)
    return result
  }

  #derive(
    computation: Computation,
    main: readonly WorldEventDraft[],
    outcome: WorldJsonValue,
    { cause = 'operation', onlyPoints = false, cycleId, cycle = false, cycleMoves = false }: ActivityDerivation = {},
  ): WorldEventDraft[] {
    const points = this.#withPoints.length ? collectActivityPoints(computation.events, main, cause) : []
    if (onlyPoints && !points.length) return []
    const candidate = withDrafts(computation.events, main)
    // The enclosing round commits scene membership after adjudication. Preview the same transition for arrival hooks.
    const move =
      computation.operationId === 'move' &&
      main.find(
        event => event.eventType === 'character.moved' && statusObject(event.data).characterId === computation.actorId,
      )
    const arrival = move
      ? [
          ...candidate,
          ...sceneTransitionsForMove(
            computation.events,
            computation.actorId,
            String(statusObject(move.data).toLocationId),
          ),
        ]
      : candidate
    const derived: Proposal[] = []
    let worldViews: { beforeWorld: WorldJsonObject; candidateWorld: WorldJsonObject } | undefined
    const sources = points.length ? this.#withPoints : this.#afterActions
    for (const module of sources) {
      const { afterAction, activityHooks } = module.definition
      const hooks = points.flatMap(point =>
        (activityHooks ?? [])
          .filter(hook => hook.activityKey === point.activityKey && hook.point === point.point)
          .map(hook => ({ point, derive: hook.derive })),
      )
      if ((onlyPoints || !afterAction) && !hooks.length) continue
      worldViews ??= {
        beforeWorld: readonlyData(this.#world(computation.events, computation.actorId)),
        candidateWorld: readonlyData(this.#world(arrival, computation.actorId)),
      }
      const beforeWorld = this.#componentWorld(module, computation.events, computation.actorId, worldViews.beforeWorld)
      const candidateWorld = this.#componentWorld(module, arrival, computation.actorId, worldViews.candidateWorld)
      const before = readonlyData(this.#project(module, computation.events, computation.actorId))
      const candidateState = readonlyData(this.#project(module, candidate, computation.actorId))
      for (const { point, derive } of hooks)
        derived.push(
          ...this.#call(module, 'activityHook:' + point.point, () =>
            this.#proposals(
              module,
              derive(
                readonlyData({
                  ...point,
                  actorId: computation.actorId,
                  operationId: computation.operationId,
                  before,
                  candidate: candidateState,
                  beforeWorld,
                  candidateWorld,
                }),
              ),
              computation,
              computation.operationId,
              'activityHook',
            ),
          ),
        )
      if (onlyPoints || !afterAction) continue
      const beforeActivities = readonlyData(this.#ownedActivities(module, computation.events))
      const candidateActivities = readonlyData(this.#ownedActivities(module, candidate))
      const compute = this.#compute({ ...computation, events: candidate })
      try {
        derived.push(
          ...this.#call(module, 'afterAction', () =>
            this.#proposals(
              module,
              afterAction({
                operationId: computation.operationId,
                actorId: computation.actorId,
                outcome: readonlyData(outcome),
                before,
                candidate: candidateState,
                beforeActivities,
                candidateActivities,
                beforeWorld,
                candidateWorld,
                compute,
              }),
              computation,
              computation.operationId,
              'afterAction',
            ),
          ),
        )
      } finally {
        ;(compute as GameplayComputation & { close(): void }).close()
      }
    }
    // An arrival can be observed at the destination; departure observations still belong to the old scene.
    const recipients =
      derived.length && move
        ? [...new Set([...computation.recipients, ...this.#scene(arrival, computation.actorId)])]
        : computation.recipients
    // An opening has no active predecessor. Use its sole candidate activity for scoped status effects.
    const pointActivity = points[0]?.activityKey
    const activityKey =
      computation.activityKey ??
      (points.every(point => point.activityKey === pointActivity) ? pointActivity : undefined)
    const after = this.#effects(
      derived,
      {
        ...computation,
        events: candidate,
        recipients,
        ...(activityKey === undefined ? {} : { activityKey }),
        ...(cycleId === undefined ? {} : { sourceCycleId: cycleId }),
      },
      cycle,
      cycleMoves,
    )
    if (this.#stateLinks.size) checkDerivedWrites(this.#writeOrigins, main, after)
    this.validateCandidate(after.length ? withDrafts(computation.events, [...main, ...after]) : candidate)
    return after
  }

  #activityScope(events: readonly RulebookEvent[], actorId: CharacterId): { readonly activityKey?: string } {
    const active = this.#foreground(events, actorId)
    return active ? { activityKey: active[0] } : {}
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#stateLinks.clear()
    for (const dispose of this.#disposers.splice(0).reverse()) dispose()
    this.operations.dispose()
  }
}
