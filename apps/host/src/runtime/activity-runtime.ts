import { ActionRefusal } from '../gameplay/refusal.ts'
import { delegatedPrefix, isActivityControl } from '../gameplay/activity-bindings.ts'
import { rejectionReasonText } from '@perspectra/providers/chat'
import { ordinaryActivityKey, quickActivityKeys } from './player-input.ts'
import { characterExecutionResult } from './execution-feedback.ts'
import { receiptActivityRevision } from './external-action-receipts.ts'
import { randomUUID } from 'node:crypto'
import {
  brandId,
  checkExpressionPolicy,
  mergeKnownStatus,
  parseExpressionSegments,
  publicationSegments,
  resolutionAuthority,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
  type WorldEventDraft,
  type StoredWorldEvent,
  type ActivityState,
  type ActivityPolicy as Policy,
  type ActivityRequest,
  type AutoStartCheck,
} from '@perspectra/sdk/contracts'
import type { ActivityInstance, ActivityPoint, DiceInstance, DiceRoll } from '@perspectra/sdk'
import { WorldStore, WriterLeaseService, CharacterRuntimeAvailabilityService } from '@perspectra/core/store'
import {
  SceneDecisionService,
  executeWorldRound,
  type CharacterTurnRequest,
  type WorldRoundSnapshot,
  activityProgress,
  waitingForLiveChild,
  activityObject as object,
  immediateActionDrafts,
  ruledItemChanges,
  moveEffects,
  movedAlongWith,
  otherMoverObservations,
} from '@perspectra/core'
import {
  ActivityStateRules,
  pendingActivityReturn,
  activityExact as exact,
  activityStrings as strings,
  activityJson as json,
  parseActivityAutoStart,
} from '../gameplay/activity-state.ts'
import { type ActivityDerivation } from '../gameplay/gameplay-runtime.ts'
import {
  attachActivityPoints,
  abandonedActivity,
  activityOutcomeObservations,
  activityNoteObservations,
  sceneEventObservations,
  activityResultMetadata,
  activityUpdatedEvent,
  activityUpdateIndex,
  checkActivityRequest,
  escapedActivity,
  resumedActivity,
  startedActivity,
  suspendedActivity,
} from '../gameplay/activity-lifecycle.ts'
import {
  activityOperationOptions,
  checkActivityExpression,
  filterActivityAffordances,
  parseActivityOperationResult,
  parseActivityPlan,
  validateActivityDecision,
} from '../gameplay/activity-projection.ts'
import {
  actorWorldView,
  readActivityWorld,
  activityWorldFromEvents,
  type ActivityWorld,
} from '../gameplay/world-view.ts'
import {
  RulebookRegistry,
  currentEntityState,
  currentLocation,
  type RulebookEvent,
  type RulebookResolver,
  type RulebookResolutionContext,
  type ActionAffordance,
  type CompiledWorldManifest,
} from '@perspectra/core/kernel'
import type { StatusRuntime } from './status-runtime.ts'
import { StatusOperationRefusal } from '../host-capabilities.ts'

/** Native gameplay modules (`afterAction` / handlers) have already validated their declared `physicalEffects.characters`. */
function gameplayMovers(events: readonly WorldEventDraft[]): string[] {
  return events.flatMap(event => {
    if (event.eventType !== 'character.moved') return []
    const data = object(event.data)
    const source = data.movementSource
    return source &&
      typeof source === 'object' &&
      !Array.isArray(source) &&
      (source as WorldJsonObject).kind === 'gameplay'
      ? [String(data.characterId)]
      : []
  })
}
/** What the catalog lends each activity: one round's random sequence, the live committed prefix, its lifetime, and
 * the dice that roll from that sequence while resolve runs. */
export interface ActivityBindings {
  readonly scenes?: SceneDecisionService
  readonly witnessed?: (actor: string, through: number) => string[]
  readonly native?: import('../gameplay/gameplay-runtime.ts').GameplayRuntime
  readonly randomSource: () => number
  readonly dice?: DiceInstance
  readonly lookup?: (key: string) => ActivityRuntime | undefined
  readonly readCurrent: () => ActivityState | undefined
  readonly signal?: AbortSignal
}
/** Authorizes activity inputs and checks proposals before the existing core execution path. */
export class ActivityRuntime {
  readonly #mechanism: ActivityInstance
  readonly #rules: ActivityStateRules
  resolveAction:
    | ((
        context: RulebookResolutionContext,
        resolve: () => import('@perspectra/core/kernel').RulebookResolution,
      ) => Promise<import('@perspectra/core/kernel').RulebookResolution>)
    | undefined
  get title() {
    return this.#rules.title
  }
  get opening() {
    return this.#rules.opening
  }
  get npcIds() {
    return this.#rules.npcIds
  }
  get hasAutoStart() {
    return this.#mechanism.hasAutoStart
  }
  get hasNestedActivity() {
    return this.#rules.handoffs.some(entry => entry.nested)
  }
  get automaticEntries() {
    return this.#rules.handoffs.filter(entry => entry.autoEnter)
  }
  get hasAutomaticSteps(): boolean {
    return this.#rules.steps.length > 0
  }
  get participantSelection() {
    return this.#rules.participantSelection
  }
  /** The player-facing operations, by id and label, for authoring tools. */
  get operationLabels(): readonly { readonly id: string; readonly label: string }[] {
    return this.#rules.operations.map(op => ({ id: op.id, label: op.label }))
  }
  readonly #bindings: ActivityBindings
  get signal(): AbortSignal | undefined {
    return this.#bindings.signal
  }
  constructor(
    mechanism: ActivityInstance,
    readonly worldPath: string,
    readonly address: WorldAddress,
    readonly playerId: string,
    readonly key: string,
    readonly status: StatusRuntime | undefined,
    readonly coreRules: RulebookRegistry,
    bindings: ActivityBindings,
  ) {
    this.#mechanism = mechanism
    this.#bindings = bindings
    this.#rules = new ActivityStateRules(mechanism.definition, playerId, key, mechanism.phases)
    if (this.hasAutomaticSteps !== (mechanism.advance !== undefined))
      throw new TypeError('活动自动步骤须同时声明 steps 与 advance')
  }
  state(events: readonly RulebookEvent[]) {
    return this.#rules.state(events)
  }
  #initialize(input: WorldJsonObject): unknown {
    let active = true
    try {
      return this.#mechanism.initialize(input, () => {
        if (!active) throw new Error('Activity random capability has ended')
        return this.#bindings.randomSource()
      })
    } finally {
      active = false
    }
  }
  /** Dice drawn from the round record, valid only during this one synchronous resolve. */
  #resolveOperation(
    ...args: [
      state: ActivityState,
      actorId: string,
      operation: string,
      parameters: WorldJsonObject,
      world: WorldJsonObject,
      truth: Parameters<ActivityInstance['resolve']>[5],
    ]
  ): unknown {
    const dice = this.#bindings.dice
    let active = true
    const random = () => {
      if (!active) throw new Error('Activity random capability has ended')
      return this.#bindings.randomSource()
    }
    const roll = (expression: string): DiceRoll => {
      if (!active) throw new TypeError('掷骰只能在处理操作时进行')
      if (!dice) throw new TypeError('当前组合没有骰子机制')
      return structuredClone(dice.roll(expression, random))
    }
    try {
      return this.#mechanism.resolve(...args, roll)
    } finally {
      active = false
    }
  }
  current(): ActivityState | undefined {
    // Callers and creator hooks must not mutate the cached committed state.
    return structuredClone(this.#bindings.readCurrent())
  }
  scoped(state: ActivityState, actorId: string): WorldJsonObject {
    return this.#rules.scoped(state, actorId)
  }
  #projectView(state: ActivityState, actorId: string) {
    const scoped = this.scoped(state, actorId)
    return this.#bindings.native?.projectActivityView(this.key, actorId, scoped) ?? scoped
  }
  policy(
    state: ActivityState,
    actorId: string,
    readWorld?: () => WorldJsonObject,
    events?: readonly RulebookEvent[],
    throughSeq?: number,
  ): Policy {
    let snapshot: ActivityWorld | undefined
    const read = () => (snapshot ??= readActivityWorld(this.worldPath, this.address))
    const input = this.#rules.policyInput(state, actorId, readWorld ?? (() => read().worldView(actorId)), () =>
      Object.fromEntries(
        mergeKnownStatus(
          this.status?.known(events ?? read().events, actorId) ?? [],
          this.#bindings.native?.known(events ?? read().events, actorId) ?? [],
        )
          .filter(row => row.holderId === null)
          .map(row => [row.key, row.value]),
      ),
    )
    const view = this.#bindings.witnessed
      ? { ...input, witnessedEvents: this.#bindings.witnessed(actorId, throughSeq ?? read().headSeq) }
      : input
    const policy = this.#rules.policy(this.#mechanism.policy(view, actorId), state, actorId)
    const registry = this.#bindings.native?.operations
    if (!registry) return policy
    return {
      ...policy,
      operations: policy.operations.filter(id => registry.granted(actorId, 'activity:' + this.key + ':' + id)),
      interactions: policy.interactions.filter(id => registry.granted(actorId, id)),
    }
  }
  // The stage and quick actions do not pass through GameplayRuntime's rulebook offer filter.
  // The selected activity and the catalog share one snapshot during a player refresh.
  readonly #visibility = new WeakMap<ActivityWorld, Map<string, boolean>>()
  #visibleOperation(actorId: string, operation: string, read: () => ActivityWorld, control = false) {
    const native = this.#bindings.native
    if (!native) return true
    const id = control ? 'activity:' + operation : 'activity:' + this.key + ':' + operation
    if (!native.operations.restrictions(id).length) return control || native.operations.granted(actorId, id)
    const snapshot = read()
    let results = this.#visibility.get(snapshot)
    if (!results) {
      results = new Map()
      this.#visibility.set(snapshot, results)
    }
    const key = JSON.stringify([actorId, id])
    const cached = results.get(key)
    if (cached !== undefined) return cached
    const visible = control
      ? !native.activityControlRejection(snapshot.events, actorId, operation, this.key, true)
      : !native.operationRejection(snapshot.events, actorId, id, {}, true)
    results.set(key, visible)
    return visible
  }
  #stagePolicy(state: ActivityState, actorId: string, readWorld?: () => ActivityWorld) {
    let snapshot: ActivityWorld | undefined
    const read = () => (snapshot ??= readWorld?.() ?? readActivityWorld(this.worldPath, this.address))
    const policy = this.policy(
      state,
      actorId,
      () => read().worldView(actorId),
      this.#rules.readsStatus ? read().events : undefined,
      this.#bindings.witnessed ? read().headSeq : undefined,
    )
    return { ...policy, operations: policy.operations.filter(id => this.#visibleOperation(actorId, id, read)) }
  }
  options(state: ActivityState, actorId: string): WorldJsonObject[] {
    return activityOperationOptions(state, this.#stagePolicy(state, actorId), this.#rules.operations, actorId)
  }
  /**
   * `shared.state` is this activity's committed state from a prefix the caller already read. `shared.world` lends
   * one snapshot to every activity in a pass. `shared.foreground` says another activity runs, so start choices,
   * which no surface shows then, are not computed.
   */
  view(
    actorId: string,
    shared: {
      state?: ActivityState | undefined
      world?: ActivityWorld
      readWorld?: () => ActivityWorld
      foreground?: boolean
      checkFixedParty?: boolean
    } = {},
  ): WorldJsonObject {
    const state = 'state' in shared ? shared.state : this.current()
    const starting = !shared.foreground || state?.game.active === true
    let snapshot = shared.world
    const read = () => (snapshot ??= shared.readWorld?.() ?? readActivityWorld(this.worldPath, this.address))
    let selection: WorldJsonObject | undefined
    if (starting && this.participantSelection && actorId === this.playerId) {
      const manifest = read().manifest
      const world = read().worldView(actorId)
      const candidates = manifest.characters
        .filter(
          character =>
            character.characterId !== actorId &&
            !manifest.playerBindings.some(binding => binding.characterId === character.characterId) &&
            (world.characterIds as string[]).includes(character.characterId) &&
            (!this.participantSelection!.candidates ||
              this.participantSelection!.candidates.includes(character.characterId)),
        )
        .map(character => ({ id: character.characterId, name: character.name }))
      selection = { min: this.participantSelection.min, max: this.participantSelection.max, candidates }
    }
    const member = state?.participants.includes(actorId) === true
    const controls = state?.game.active ? ['suspend'] : state?.suspendedTurn !== undefined ? ['resume', 'abandon'] : []
    const blockedControls =
      this.#bindings.native &&
      starting &&
      actorId === this.playerId &&
      member &&
      !(state?.waitingFor && waitingForLiveChild(state, activityProgress(read().events)))
        ? controls.filter(operation => !this.#visibleOperation(actorId, operation, read, true))
        : []
    const quick =
      actorId === this.playerId && !state?.game.active && state?.suspendedTurn === undefined
        ? this.#rules.operations
            .filter(op => op.quick && this.#visibleOperation(actorId, op.id, read))
            .map(op => ({ id: op.id, label: op.label }))
        : []
    let handoffLabel: string | undefined
    const handoff = this.#rules.handoffs.find(entry => !entry.autoEnter && entry.phase === state?.game.phase)
    if (
      actorId === this.playerId &&
      state?.game.active &&
      handoff &&
      !handoff.autoEnter &&
      this.#visibleOperation(actorId, handoff.operation, read)
    ) {
      try {
        handoffLabel = this.#handoffChoice(state, read()).label
      } catch {
        // A broken optional destination must still leave the ordinary ending usable.
      }
    }
    const policy = state?.game.active && member ? this.#stagePolicy(state, actorId, read) : null
    return {
      title: this.title,
      ...(handoffLabel ? { handoffLabel } : {}),
      activityKey: this.key,
      suspended: member && state?.suspendedTurn !== undefined,
      ...(blockedControls.length ? { blockedControls } : {}),
      available: actorId === this.playerId,
      // A running or paused activity has no new start to offer.
      ...(starting &&
      actorId === this.playerId &&
      !state?.game.active &&
      state?.suspendedTurn === undefined &&
      (((this.#mechanism.canStart !== undefined || this.hasAutoStart) && !this.#manualStartAllowed(read())) ||
        (this.npcIds.length > 0 &&
          (shared.checkFixedParty || snapshot !== undefined) &&
          this.fixedPartyAbsent(read())) ||
        !this.#visibleOperation(actorId, 'start', read, true))
        ? { manualStart: false }
        : {}),
      ...(quick.length ? { quickOperations: quick } : {}),
      ...(selection ? { participantSelection: selection } : {}),
      ...(state && member
        ? {
            ...this.#projectView(state, actorId),
            policy,
            options: policy ? activityOperationOptions(state, policy, this.#rules.operations, actorId) : [],
          }
        : { id: null, revision: 0 }),
    }
  }
  projectContext(context: WorldJsonObject, canPerform: boolean): WorldJsonObject {
    const state = this.current(),
      actorId = String(object(context.character).characterId)
    if (!state?.game.active || !state.participants.includes(actorId)) return context
    const policy = this.policy(state, actorId)
    // A read projection cannot regrant an operation removed by an outer role rule.
    const key = (option: WorldJsonObject) =>
      json({
        bindingId: option.bindingId ?? null,
        definitionRef: option.definitionRef ?? null,
        targetRef: option.targetRef ?? null,
        arguments: option.arguments ?? {},
      })
    const allowed = new Map(
      (context.affordances as unknown as ActionAffordance[])
        .flatMap(offer => offer.interactions ?? [])
        .map(option => [key(option), option]),
    )
    const projected = this.filterAffordances(
      context.affordances as unknown as ActionAffordance[],
      state,
      actorId,
      canPerform,
      policy,
    ).map(offer =>
      offer.actionType !== 'interact'
        ? offer
        : {
            ...offer,
            interactions: (offer.interactions ?? []).flatMap(option => {
              const original = allowed.get(key(option))
              return original ? [original] : []
            }),
          },
    )
    return {
      ...context,
      activity: this.#projectView(state, actorId),
      expressionPolicy: {
        speech: policy.speech,
        speechChoices: policy.speechChoices,
        narration: policy.narration,
      },
      affordances: projected as unknown as WorldJsonObject[],
    }
  }
  /** Optional response source, with only the current character's authorized request.
   * Includes the final continuation of an activity-ending operation, never later ordinary turns.
   * This does not execute or commit anything; the host retains all decision validation.
   */
  simulate(request: CharacterTurnRequest): WorldJsonValue | undefined {
    const actor = String(object(request.context.character).characterId),
      state = this.current()
    if (!state || actor === this.playerId || !state.participants.includes(actor)) return undefined
    const anchor = request.context.activity
    const metadata = request.result?.observationMetadata as WorldJsonObject | undefined
    const ended = metadata?.activity as WorldJsonObject | undefined
    if (anchor === undefined) {
      if (!request.continuation || state.game.active || ended?.id !== state.id || ended.lifecycle !== 'ended')
        return undefined
    } else checkActivityRequest(state, object(anchor).id, object(anchor).revision, actor)
    const output = this.#mechanism.simulate(request)
    return output === null ? undefined : (output as WorldJsonValue)
  }
  filterAffordances(
    base: readonly ActionAffordance[],
    state: ActivityState,
    actorId: string,
    canPerform = true,
    policy = this.#stagePolicy(state, actorId),
  ): ActionAffordance[] {
    return filterActivityAffordances(
      base,
      policy,
      canPerform ? activityOperationOptions(state, policy, this.#rules.operations, actorId) : [],
      canPerform,
    )
  }
  validateDecision(decision: WorldJsonObject, request: CharacterTurnRequest): void {
    const anchor = request.context.activity
    if (anchor === undefined) return
    const actor = String(object(request.context.character).characterId),
      snapshot = object(anchor),
      state = this.current()
    checkActivityRequest(state, snapshot.id, snapshot.revision, actor)
    validateActivityDecision(decision, this.policy(state, actor), Number(request.context.publicationCharacters ?? 2000))
  }
  rulebooks(external?: RulebookResolver, includeGameplay = true): RulebookRegistry {
    const core = external ?? this.coreRules.resolve('builtin:speak-move', 2, 'activity', this.address)
    // The host's own player actions get the same status operations as the runtime chain.
    const base = external ?? this.status?.resolver(core, this.worldPath, this.address, this.playerId) ?? core
    const native = includeGameplay ? this.#bindings.native : undefined
    // Bind policy to this exact event prefix. Native proposals must honor it even when they never delegate to #resolve.
    const rulesFor = (context: Parameters<RulebookResolver['affordances']>[0]) => {
      const state = this.state(context.events)
      const actor = String(context.characterId)
      const policy =
        state?.game.active && state.participants.includes(actor)
          ? this.policy(
              state,
              actor,
              () => this.#worldView(context.manifest, context.events, actor, context.asOfWorldSeq),
              context.events,
              context.asOfWorldSeq,
            )
          : undefined
      const resolver: RulebookResolver = {
        affordances: input => {
          const values = base.affordances(input)
          return state && policy ? this.filterAffordances(values, state, actor, true, policy) : values
        },
        resolve: input => this.#resolve(input, base, state, policy),
      }
      return native?.resolver(resolver, policy ? { interactions: policy.interactions } : {}) ?? resolver
    }
    const registry = new RulebookRegistry()
    registry.register('builtin:speak-move', 2, {
      affordances: context => rulesFor(context).affordances(context),
      resolve: context => rulesFor(context).resolve(context),
    })
    return registry
  }
  #resolve(
    context: RulebookResolutionContext,
    base: RulebookResolver,
    state: ActivityState | undefined,
    policy: Policy | undefined,
  ) {
    const actor = String(context.characterId),
      action = context.action
    const p = object(action.parameters),
      definition = typeof p.definitionRef === 'object' ? object(p.definitionRef) : undefined
    if (typeof definition?.id === 'string' && isActivityControl(definition.id, p.bindingId)) {
      if (action.actionType !== 'interact') throw new TypeError('游戏操作必须使用 interact')
      exact(p, ['targetRef', 'bindingId', 'definitionRef', 'arguments'])
      exact(definition, ['id', 'version'])
      const args = object(p.arguments),
        target = object(p.targetRef)
      checkActivityRequest(state, args.activityId, args.revision, actor)
      if (
        p.bindingId !== state.id ||
        json(target) !== json({ kind: 'character', id: actor }) ||
        definition.version !== 1
      )
        throw new TypeError('活动绑定无效')
      const operation = definition.id.slice(9),
        op = this.#rules.operations.find(v => v.id === operation)
      if (!op || !policy || !policy.operations.includes(operation) || (op.requiresTurn && state.game.turn !== actor))
        throw new TypeError('尚未轮到你或操作未被允许')
      const { activityId: _id, revision: _revision, ...parameters } = args
      if (!this.#rules.validArguments(operation, parameters)) throw new TypeError('游戏操作参数无效')
      const world = this.#worldView(context.manifest, context.events, actor, context.asOfWorldSeq)
      // Trusted resolution needs present participants' actual custody, even when the actor missed a transfer.
      const present = strings(world.characterIds)
      const participantHeldItems = context.manifest.entities.flatMap(({ entityId }) => {
        const holderId = currentEntityState(context.events, entityId)?.holderId
        return holderId != null &&
          state.participants.includes(holderId) &&
          (holderId === actor || present.includes(holderId))
          ? [{ entityId, holderId }]
          : []
      })
      const resolved = parseActivityOperationResult(
        this.#resolveOperation(
          state,
          actor,
          operation,
          parameters,
          {
            ...world,
            participantHeldItems,
            ...(this.#bindings.witnessed
              ? {
                  witnessedEvents:
                    context.asOfWorldSeq === undefined ? [] : this.#bindings.witnessed(actor, context.asOfWorldSeq),
                }
              : {}),
          },
          this.status?.truth(context.events) ?? this.#bindings.native?.truth(context.events) ?? null,
        ),
        this.#rules,
        state,
      )
      return this.#operationResult(context, state, operation, resolved, world, { context, base, policy })
    }
    if (policy) {
      if (action.actionType === 'speak') {
        const expression = {
          ...(Object.hasOwn(p, 'text') && p.text !== '' ? { speech: p.text } : {}),
          ...(Object.hasOwn(p, 'narration') && p.narration !== '' ? { narration: p.narration } : {}),
        }
        if (p.segments !== undefined)
          checkExpressionPolicy(parseExpressionSegments(p.segments, context.publicationCharacters ?? 2000), policy)
        else checkActivityExpression(policy, expression)
      } else if (action.actionType === 'move') {
        if (!policy.move) throw new TypeError('活动期间禁止移动')
      } else if (action.actionType !== 'interact' || !policy.interactions.includes(String(definition?.id))) {
        throw new TypeError('活动期间禁止此交互')
      }
    }
    const result = base.resolve(context)
    if (
      state?.game.active &&
      state.participants.includes(actor) &&
      action.actionType === 'speak' &&
      result.status === 'accepted' &&
      !this.#bindings.native?.ownsActivity(this.key)
    ) {
      const published = result.events.find(e => e.eventType === 'character.speak')
      const game = this.#mechanism.published(state, actor, published?.data ?? null)
      if (game !== null) {
        const next = { ...state, revision: state.revision + 1, game: this.#rules.game(game, state.participants) }
        return {
          ...result,
          events: [...result.events, this.#event(next, '', actor, context.actionId ?? '', 'published')],
        }
      }
    }
    return result
  }
  #operationResult(
    context: Pick<RulebookResolutionContext, 'manifest' | 'events' | 'actionId' | 'asOfWorldSeq' | 'characterId'> & {
      cycleId?: string
    },
    state: ActivityState,
    operation: string,
    resolved: ReturnType<typeof parseActivityOperationResult>,
    world: WorldJsonObject,
    script?: { context: RulebookResolutionContext; base: RulebookResolver; policy: Policy },
  ) {
    const actor = String(context.characterId)
    if ('rejected' in resolved) throw new TypeError(resolved.rejected)
    const { next } = resolved
    const update = this.#event(next, resolved.description, actor, context.actionId ?? '', operation)
    // Status changes commit with the activity update or not at all; reveals reach only the actor's scene.
    const status: WorldEventDraft[] = []
    if (Object.hasOwn(resolved, 'status')) {
      if (!this.status) throw new TypeError('本包没有状态脚本，活动不能改变状态')
      status.push(
        this.status.activityEvent(
          context.events,
          this.key,
          actor,
          resolved.status,
          [...new Set([actor, ...(world.characterIds as string[])])],
          context.cycleId,
        ),
      )
    }
    // Moves and items commit with the update too. They are the author's rule results, so no reach check applies;
    // each mover's scene change and what witnesses see are added where the round commits.
    const physical: WorldEventDraft[] = []
    for (const move of resolved.moves ?? []) {
      if (!context.manifest.locations.some(row => row.locationId === move.locationId))
        throw new TypeError('活动移动的目的地不是包内地点：' + move.locationId)
      const from = currentLocation([...context.events, ...physical] as RulebookEvent[], move.characterId) ?? null
      // A participant already there, say at home when the party is sent home, stays put.
      if (from === move.locationId) continue
      physical.push({
        eventType: 'character.moved',
        eventVersion: 1,
        data: {
          characterId: move.characterId,
          fromLocationId: from,
          toLocationId: move.locationId,
          movementSource: {
            kind: 'activity',
            activityKey: this.key,
            operation,
            phase: next.game.phase,
            ...(context.cycleId === undefined ? { actorId: actor } : { cycleId: context.cycleId }),
            ...(context.actionId ? { actionId: context.actionId } : {}),
          },
        },
      })
    }
    if (resolved.items !== undefined)
      physical.push(
        ...ruledItemChanges({
          manifest: context.manifest,
          events: [...context.events, ...physical] as RulebookEvent[],
          actorId: actor,
          interactionId: context.actionId ?? '',
          value: resolved.items,
        }),
      )
    // Each note reaches only its participant, as part of this round of the activity.
    const notes =
      resolved.privateNotes === undefined
        ? []
        : activityNoteObservations({
            state: next,
            notes: resolved.privateNotes,
            actorId: actor,
            actionId: context.actionId ?? '',
            operation,
          })
    const scripted: WorldEventDraft[] = []
    if (Object.hasOwn(resolved, 'playerExpression')) {
      if (!script || actor !== this.playerId) throw new TypeError('只有玩家活动操作可以提交脚本玩家表达')
      const { base, policy } = script
      // `narration` describes what happens around the player instead of putting words in their mouth.
      const expression = object(resolved.playerExpression),
        field = Object.hasOwn(expression, 'narration') ? 'narration' : 'text',
        hasAddressees = Object.hasOwn(expression, 'addresseeIds')
      exact(expression, hasAddressees ? [field, 'addresseeIds'] : [field])
      const content = expression[field]
      if (typeof content !== 'string' || !content.trim() || content.length > 2000)
        throw new TypeError('脚本玩家表达无效')
      const rawAddressees = hasAddressees ? expression.addresseeIds : undefined
      if (
        rawAddressees !== undefined &&
        (!Array.isArray(rawAddressees) ||
          rawAddressees.length === 0 ||
          rawAddressees.length > 8 ||
          rawAddressees.some(id => typeof id !== 'string' || !id.trim()))
      )
        throw new TypeError('脚本玩家表达的指定回应者无效')
      const addresseeIds = rawAddressees ? [...new Set(rawAddressees as string[])] : undefined
      checkActivityExpression(policy, field === 'text' ? { speech: content } : { narration: content })
      const actionId = (context.actionId ?? '') + ':scripted-player'
      const speech = base.resolve({
        ...script.context,
        actionId,
        action: {
          actionType: 'speak',
          parameters: {
            ...(field === 'text' ? { text: content } : { text: '', narration: content }),
            scope: 'scene_public',
          },
        },
      })
      if (speech.status !== 'accepted') throw new TypeError('脚本玩家表达没有通过规则裁定')
      const source = { script: 'scripts/activity.js', operation, activityId: state.id, revision: state.revision }
      const sourcedUpdate = {
        ...update,
        data: {
          ...object(update.data),
          scriptedPlayerExpression: { [field]: content, source, ...(addresseeIds ? { addresseeIds } : {}) },
        },
      }
      scripted.push(
        ...speech.events,
        ...this.#speechObservations(context.events, actor, actionId, speech.events, context.asOfWorldSeq),
        {
          eventType: 'action.resolved',
          eventVersion: 1,
          data: { actorId: actor, actionId, actionType: 'speak', accepted: true, sourceRole: 'player' },
        },
      )
      return {
        status: 'accepted' as const,
        events: [attachActivityPoints(sourcedUpdate, resolved.points), ...status, ...physical, ...notes, ...scripted],
        observationScope: {
          scope: 'direct' as const,
          recipientIds: resolved.audience === 'self' ? [actor] : state.participants,
        },
      }
    }
    return {
      status: 'accepted' as const,
      events: [attachActivityPoints(update, resolved.points), ...status, ...physical, ...notes],
      observationScope: {
        scope: 'direct' as const,
        recipientIds: resolved.audience === 'self' ? [actor] : state.participants,
      },
    }
  }

  /** A receipt authorizes only this instance and the explicitly declared point, not raw game state. */
  prepareReceiptPoint(
    snapshot: WorldRoundSnapshot,
    expected: ActivityState,
    actorId: string,
    externalActionId: string,
    originalActivityRevision: number | undefined,
    point: string,
    data: WorldJsonObject,
    prior: readonly WorldEventDraft[],
  ) {
    const state = this.state(snapshot.events)
    if (
      !state?.game.active ||
      state.id !== expected.id ||
      state.revision !== expected.revision ||
      !state.participants.includes(actorId) ||
      !this.#rules.points.includes(point)
    )
      throw new TypeError('EXTERNAL_RECEIPT_ACTIVITY_POINT_STALE')
    const events = [...snapshot.events, ...prior] as RulebookEvent[]
    const { manifest, head } = snapshot
    const characterId = brandId(actorId, 'CharacterId')
    const operation = 'receipt:' + point
    const actionId = externalActionId + ':settlement'
    this.#bindings.native?.admitActivityControl(events, actorId, operation, this.key)
    const world = {
      ...this.#worldView(manifest, events, actorId, head.headSeq),
      activityId: state.id,
      ...receiptActivityRevision(state.revision, originalActivityRevision),
    }
    const resolved = parseActivityOperationResult(
      this.#resolveOperation(
        state,
        actorId,
        operation,
        data,
        world,
        this.status?.truth(events) ?? this.#bindings.native?.truth(events) ?? null,
      ),
      this.#rules,
      state,
    )
    if ('rejected' in resolved || !resolved.points?.some(emission => emission.id === point))
      throw new TypeError('EXTERNAL_RECEIPT_ACTIVITY_POINT_REJECTED')
    const main = this.#operationResult(
      { manifest, events, characterId, actionId, asOfWorldSeq: head.headSeq },
      state,
      operation,
      resolved,
      world,
    ).events
    const derived = this.#bindings.native?.deriveActivityControl(events, characterId, operation, actionId, main) ?? []
    // 回执按原始行动者校验，原生规则已授权的随行角色也须交给 Core 终审。
    return {
      events: [...main, ...derived],
      allowedMovers: [...new Set([...state.participants, ...gameplayMovers(derived)])],
    }
  }

  prepareAutomaticStep(
    snapshot: WorldRoundSnapshot,
    expected: Pick<ActivityState, 'id' | 'revision'>,
    cycleId: string,
    limitReached: boolean,
  ) {
    if (!this.hasAutomaticSteps) return undefined
    const state = this.state(snapshot.events)
    if (!state?.game.active || state.id !== expected.id || state.revision !== expected.revision) return undefined
    const { manifest, events, head } = snapshot
    const actor = this.playerId
    const characterId = brandId(actor, 'CharacterId')
    const world = this.#worldView(manifest, events, actor, head.headSeq)
    const value = this.#mechanism.advance!(
      state,
      world,
      this.status?.truth(events) ?? this.#bindings.native?.truth(events) ?? null,
    )
    if (value === null) return undefined
    const proposal = object(value)
    exact(proposal, ['step', 'result'])
    if (typeof proposal.step !== 'string' || !this.#rules.steps.includes(proposal.step))
      throw new TypeError('活动未声明此自动步骤')
    const operation = 'step:' + proposal.step
    const actionId = 'activity-step:' + state.id + ':' + state.revision
    this.#bindings.native?.admitActivityControl(events, actor, operation, this.key)
    const resolved = parseActivityOperationResult(proposal.result, this.#rules, state)
    if ('rejected' in resolved) throw new TypeError(resolved.rejected)
    if (limitReached) return false as const
    const result = this.#operationResult(
      { manifest, events, characterId, actionId, asOfWorldSeq: head.headSeq, cycleId },
      state,
      operation,
      resolved,
      world,
    )
    const main = [...result.events]
    const derived =
      this.#bindings.native?.deriveActivityControl(events, characterId, operation, actionId, main, {
        cause: 'automatic',
        cycleId,
      }) ?? []
    const [activity, ...other] = main
    const { actorId: _actor, ...update } = object(activity!.data)
    const observations = resolved.description
      ? this.#observations(
          resolved.next,
          resolved.description,
          actor,
          actionId,
          result.observationScope.recipientIds,
          operation,
        )
      : []
    const drafts = [
      { ...activity!, data: { ...update, source: { kind: 'cycle', cycleId } } },
      ...other,
      ...observations,
    ].map(event => {
      if (event.eventType !== 'observation.upsert') return event
      const data = object(event.data)
      const value = object(data.value)
      const { actorId: _actor, ...content } = object(value.content)
      return {
        ...event,
        data: { ...data, value: { ...value, content: { ...content, source: { kind: 'cycle', cycleId } } } },
      }
    })
    drafts.push(...derived)
    this.#appendMoveObservations(events, head.headSeq, drafts, actionId)
    return {
      events: drafts,
      authority: { source: 'activity-step', activityKey: this.key, step: proposal.step, cycleId },
    }
  }

  #event(
    state: ActivityState,
    description: string,
    actorId: string,
    actionId: string,
    operation: string,
  ): WorldEventDraft {
    return activityUpdatedEvent({ key: this.key, state, description, actorId, actionId, operation })
  }
  #worldView(
    manifest: CompiledWorldManifest,
    events: readonly RulebookEvent[],
    actorId: string,
    asOfWorldSeq: number | undefined,
  ): WorldJsonObject {
    return actorWorldView(
      this.#bindings.scenes ?? this.worldPath,
      this.address,
      manifest,
      events,
      actorId,
      asOfWorldSeq,
    )
  }
  #speechObservations(
    events: readonly RulebookEvent[],
    actorId: string,
    actionId: string,
    drafts: readonly WorldEventDraft[],
    asOfWorldSeq: number | undefined,
  ): WorldEventDraft[] {
    if (asOfWorldSeq === undefined) throw new TypeError('活动世界视图缺少提交前缀')
    const store = new WorldStore(this.worldPath),
      availability = new CharacterRuntimeAvailabilityService(this.worldPath)
    try {
      const audience = new SceneDecisionService(store, availability).audienceForAction(
        this.address,
        brandId(actorId, 'CharacterId'),
        events,
        asOfWorldSeq,
        { scope: 'scene_public' },
      )
      const speech = drafts.find(e => e.eventType === 'character.speak')
      if (!speech) throw new TypeError('表达裁定未生成发言事件')
      return [...new Set([...audience.fullContentCharacterIds, actorId])].map(observerId => ({
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: actionId + ':' + observerId,
          value: {
            observerId,
            actionId,
            content: { actorId, actionType: 'speak', status: 'accepted', speech: speech.data },
          },
        },
      }))
    } finally {
      availability.close()
      store.close()
    }
  }
  executionResult = (input: Parameters<typeof characterExecutionResult>[0]) => {
    const parameters = object(input.action.parameters)
    if (
      isActivityControl(String(object(parameters.definitionRef ?? {}).id), parameters.bindingId) &&
      input.status === 'accepted'
    ) {
      const latest = input.events.findLast(e => e.eventType === 'activity.updated')
      if (latest) {
        const data = object(latest.data)
        return {
          status: 'accepted' as const,
          description: String(data.description),
          observationMetadata: activityResultMetadata(this.state([latest])!, String(data.operation)),
        }
      }
    }
    return characterExecutionResult(input)
  }
  #plan(value: unknown): string | undefined {
    return parseActivityPlan(value, this.current(), this.playerId)
  }
  // Scheduling sees the whole committed state, internal included: a game may keep whose hidden turn it is
  // out of every participant's view and still decide whom to activate. Only an activation leaves the script.
  schedule(): string | undefined {
    const state = this.current()
    if (!state?.game.active) return undefined
    return this.#plan(this.#mechanism.schedule(state))
  }
  outcome(result: WorldJsonObject): string | undefined {
    const state = this.current()
    if (!state?.game.active) return undefined
    return this.#plan(this.#mechanism.outcome(result, state))
  }
  #observations(
    state: ActivityState,
    description: string,
    actor: string,
    actionId: string,
    observerIds = state.participants,
    operation = state.revision === 1 ? 'start' : 'result',
  ): readonly WorldEventDraft[] {
    return activityOutcomeObservations({ state, description, actorId: actor, actionId, observerIds, operation })
  }
  /** The author's start condition after a player round. Only reads truth and the player's authorized facts;
   * undefined when this script declares no condition, already runs, or holds paused progress for the player. */
  autoStartCandidate(snapshot?: ActivityWorld):
    | {
        conditions: number
        met: boolean
        checks: AutoStartCheck[]
        parameters: WorldJsonObject
        notice?: string
        sceneNotice?: string
      }
    | undefined {
    if (!this.hasAutoStart) return undefined
    snapshot ??= readActivityWorld(this.worldPath, this.address)
    const current = this.state(snapshot.events)
    if (current?.game.active || current?.suspendedTurn !== undefined) return undefined
    const truth = snapshot.truth(this.status) ?? this.#bindings.native?.truth(snapshot.events) ?? null
    const world = snapshot.worldView(this.playerId)
    if (this.#mechanism.canStart && !this.#mechanism.canStart(world)) return undefined
    const previous = current ? this.scoped(structuredClone(current), this.playerId) : null
    const output = this.#mechanism.autoStart(truth, world, previous)
    return parseActivityAutoStart(output, this.participantSelection)
  }

  /** Only a valid fixed roster can be deferred. An undeclared NPC must still fail on submission. */
  fixedPartyAbsent(snapshot: ActivityWorld) {
    return this.npcIds.length > 0 && this.#partyWorld(snapshot, this.npcIds) === 'absent'
  }

  #partyWorld(snapshot: ActivityWorld, npcIds: readonly string[]) {
    if (
      npcIds.some(
        id =>
          !snapshot.manifest.characters.some(row => row.characterId === id) ||
          snapshot.manifest.playerBindings.some(row => row.characterId === id),
      )
    )
      return 'undeclared'
    const world = snapshot.worldView(this.playerId)
    return npcIds.some(id => !(world.characterIds as readonly string[]).includes(id)) ? 'absent' : world
  }

  #startMembers(snapshot: ActivityWorld, parameters: WorldJsonObject, manual: boolean, releasingId?: string) {
    const result = this.#startEligibility(snapshot, parameters, manual, releasingId)
    if (typeof result === 'string') throw new TypeError(result)
    return result
  }
  #startEligibility(snapshot: ActivityWorld, parameters: WorldJsonObject, manual: boolean, releasingId?: string) {
    const rejection = this.#bindings.native?.activityControlRejection(snapshot.events, this.playerId, 'start', this.key)
    if (rejection) return rejection.message
    const current = this.state(snapshot.events)
    if (
      [...activityProgress(snapshot.events).values()].some(state => state.game.active && state.id !== releasingId) ||
      current?.suspendedTurn !== undefined
    )
      return '已有活动或存在暂停进度'
    if (!this.#startAllowed(snapshot, manual)) return '这场活动的开始条件尚未满足'
    if (this.participantSelection) exact(parameters, ['npcIds'])
    else if (Object.keys(parameters).length) throw new TypeError('开始操作没有参数')
    const npcIds = this.participantSelection ? strings(parameters.npcIds) : this.npcIds
    if (!this.#rules.validParticipants([this.playerId, ...npcIds])) return '选择的活动参与者不符合人数或候选限制'
    const world = this.#partyWorld(snapshot, npcIds)
    if (world === 'undeclared') throw new TypeError('活动 NPC 未声明')
    if (world === 'absent') return '需要与游戏参与者在同一场景'
    return { npcIds, world, current }
  }
  #startState(snapshot: ActivityWorld, parameters: WorldJsonObject, manual: boolean, id = 'activity:' + randomUUID()) {
    const { npcIds, world, current } = this.#startMembers(snapshot, parameters, manual)
    const participants = [this.playerId, ...npcIds],
      truth = snapshot.truth(this.status) ?? this.#bindings.native?.truth(snapshot.events) ?? null
    return startedActivity({
      id,
      participants,
      game: this.#rules.game(
        this.#initialize({
          playerId: this.playerId,
          npcIds,
          world,
          previous: current ? this.scoped(current, this.playerId) : null,
          truth: truth
            ? {
                public: truth.public,
                characters: Object.fromEntries(participants.map(id => [id, truth.characters[id] ?? {}])),
              }
            : null,
        }),
        participants,
      ),
    })
  }

  #handoffChoice(source: ActivityState, snapshot: ActivityWorld) {
    const config = this.#rules.handoffs.find(entry => entry.phase === source.game.phase)
    if (
      !config ||
      config.autoEnter ||
      !source.game.active ||
      source.game.turn !== this.playerId ||
      !this.policy(source, this.playerId, () => snapshot.worldView(this.playerId), snapshot.events).operations.includes(
        config.operation,
      )
    )
      throw new TypeError('活动交接选项已失效，请查看当前活动')
    const target = this.#bindings.lookup?.(config.target)
    if (!target) throw new TypeError('目标活动不可用，可继续当前活动')
    const npcIds = source.participants.filter(id => id !== this.playerId)
    if (
      !config.nested &&
      !target.participantSelection &&
      (npcIds.length !== target.npcIds.length || target.npcIds.some(id => !npcIds.includes(id)))
    )
      throw new TypeError('参与角色与后续活动不匹配，仍可正常结束')
    const parameters = target.#handoffParameters(npcIds, config.nested)
    target.#startMembers(snapshot, parameters, true, source.id)
    if (config.nested) this.#bindings.native?.admitActivityControl(snapshot.events, this.playerId, 'suspend', this.key)
    return { target, parameters, operation: config.operation, nested: config.nested, label: config.label }
  }

  #handoffParameters(npcIds: string[], nested: boolean): WorldJsonObject {
    const candidates = nested ? this.participantSelection?.candidates : undefined
    return this.participantSelection
      ? { npcIds: candidates ? npcIds.filter(id => candidates.includes(id)) : npcIds }
      : {}
  }
  matchingAutomaticEntries(parent: ActivityState, events: readonly StoredWorldEvent[], afterSeq: number) {
    return this.automaticEntries.filter(entry => this.#matchesAutomaticEntry(entry, parent, events, afterSeq))
  }

  /** An operation uses its committed source phase. A phase-only entry can fire once per visit to that phase. */
  #matchesAutomaticEntry(
    entry: ActivityRuntime['automaticEntries'][number],
    parent: ActivityState,
    events: readonly StoredWorldEvent[],
    afterSeq: number,
  ): boolean {
    if (!entry.operation && parent.game.phase !== entry.phase) return false
    let previous: ActivityState | undefined
    let triggered = false,
      visited = false,
      awaitingProgress = false
    for (const event of events) {
      if (event.eventType !== 'activity.updated') continue
      const data = object(event.data),
        state = data.state as ActivityState
      // Let a freshly opened nested scene have the foreground before considering another automatic opening.
      if (event.seq > afterSeq && state.waitingFor?.id === parent.id && data.operation === 'suspend')
        awaitingProgress = true
      if (state.id !== parent.id) continue
      if (state.game.phase !== entry.phase) visited = false
      if (state.waitingFor?.key === entry.target) visited = true
      if (event.seq > afterSeq) {
        if (data.operation === 'resume' || data.operation === 'nested-return-deferred') awaitingProgress = true
        else if (data.operation !== 'start') awaitingProgress = false
        triggered = Boolean(
          entry.operation &&
            data.operation === entry.operation &&
            data.actorId === this.playerId &&
            previous?.game.active &&
            previous.game.phase === entry.phase,
        )
      }
      previous = state
    }
    return !awaitingProgress && (entry.operation ? triggered : !visited)
  }
  prepareAutomaticEntry(
    world: ActivityWorld,
    parent: ActivityState,
    cycleId: string,
    entry: ActivityRuntime['automaticEntries'][number],
  ) {
    const target = this.#bindings.lookup?.(entry.target)
    if (!target) throw new TypeError('自动进入的目标活动不存在：' + entry.target)
    if (this.#bindings.native?.activityControlRejection(world.events, this.playerId, 'suspend', this.key))
      return undefined
    const roster = target.#handoffParameters(parent.participants.slice(1), true)
    const eligible = (snapshot: ActivityWorld) => {
      const nomination = target.hasAutoStart ? target.autoStartCandidate(snapshot) : undefined
      if (target.hasAutoStart && !nomination?.met) return undefined
      const parameters = nomination?.parameters ?? roster
      return typeof target.#startEligibility(snapshot, parameters, false, parent.id) === 'string'
        ? undefined
        : parameters
    }
    let parameters = eligible(world)
    if (!parameters) return undefined
    const childId = 'activity:' + randomUUID(),
      actionId = 'nested-entry:' + parent.id + ':' + parent.revision
    const drafts = this.#nestedPause(world.events, world.headSeq, parent, target.key, childId, actionId + ':suspend')
    const pausedWorld = activityWorldFromEvents(
      this.worldPath,
      this.address,
      world.headSeq + drafts.length,
      [...world.events, ...drafts],
      world.manifest,
    )
    parameters = eligible(pausedWorld)
    if (!parameters) return undefined
    drafts.push(...target.#handoffStart(pausedWorld, parameters, actionId, childId, cycleId, 'nested'))
    this.#bindings.native?.validateCandidate([...world.events, ...drafts])
    return { events: drafts, authority: { source: 'nested-activity-entry', cycleId, activityKey: this.key } }
  }
  #nestedPause(
    events: readonly RulebookEvent[],
    headSeq: number,
    parent: ActivityState,
    childKey: string,
    childId: string,
    actionId: string,
  ) {
    const paused = { ...suspendedActivity(parent), waitingFor: { key: childKey, id: childId } }
    const pause = this.#event(paused, '', this.playerId, actionId, 'suspend')
    return [pause, ...this.#controlEffects(events, headSeq, 'suspend', actionId, [pause], { cause: 'nested' })]
  }
  #handoffStart(
    snapshot: ActivityWorld,
    parameters: WorldJsonObject,
    actionId: string,
    id: string,
    cycleId?: string,
    cause: ActivityPoint['cause'] = 'operation',
  ) {
    let state: ActivityState
    try {
      state = this.#startState(snapshot, parameters, cycleId === undefined, id)
    } catch (cause) {
      throw new TypeError('目标活动未通过开局检查或初始化失败，已保留当前进度。', { cause })
    }
    if (!state.game.active) throw new TypeError('目标活动未能开始，已保留当前进度')
    const description = this.title + '开始。'
    const update = this.#event(state, description, this.playerId, actionId, 'start')
    const start =
      cycleId === undefined
        ? update
        : { ...update, data: { ...object(update.data), source: { kind: 'cycle', cycleId } } }
    return [
      start,
      ...this.#controlEffects(snapshot.events, snapshot.headSeq, 'start', actionId, [start], { cause }),
      ...this.#observations(state, this.opening ?? description, this.playerId, actionId, [this.playerId], 'start'),
      ...this.#observations(
        state,
        description,
        this.playerId,
        actionId,
        state.participants.filter(id => id !== this.playerId),
        'start',
      ),
    ]
  }

  /** Pure automatic-start proposal, sharing initialization and authority checks with manual starts. */
  prepareAutoStart(
    snapshot: ActivityWorld,
    parameters: WorldJsonObject,
    cycleId: string,
    auto: { notice?: string; sceneNotice?: string },
  ) {
    const state = this.#startState(snapshot, parameters, false),
      actionId = cycleId + ':activity:' + this.key
    const description = this.title + '开始。',
      notice = auto.notice ?? this.opening ?? auto.sceneNotice
    const event = this.#event(state, description, this.playerId, actionId, 'start')
    const { actorId: _actor, ...data } = object(event.data)
    const observations = [
      ...(notice === undefined
        ? this.#observations(state, description, this.playerId, actionId, state.participants, 'start')
        : [
            ...this.#observations(state, notice, this.playerId, actionId, [this.playerId], 'start'),
            ...this.#observations(
              state,
              description,
              this.playerId,
              actionId,
              state.participants.filter(id => id !== this.playerId),
              'start',
            ),
          ]),
      ...sceneEventObservations({
        actionId,
        observerIds:
          auto.sceneNotice === undefined
            ? []
            : [
                ...new Set([...state.participants, ...(snapshot.worldView(this.playerId).characterIds as string[])]),
              ].filter(id => id !== this.playerId),
        text: auto.sceneNotice ?? '',
      }),
    ].map(observation => {
      const value = object(object(observation.data).value),
        content = object(value.content)
      const { actorId: _actorId, ...details } = content
      return {
        ...observation,
        data: {
          ...object(observation.data),
          value: { ...value, content: { ...details, source: { kind: 'cycle', cycleId } } },
        } as WorldJsonObject,
      }
    })
    const start = { ...event, data: { ...data, source: { kind: 'cycle', cycleId } } as WorldJsonObject }
    const effects = {
      events: [
        start,
        ...this.#controlEffects(snapshot.events, snapshot.headSeq, 'start', actionId, [start], {
          cause: 'automatic',
          onlyPoints: true,
          cycleId,
          cycle: true,
          cycleMoves: true,
        }),
        ...observations,
      ],
      authority: { source: 'activity-cycle-start', cycleId, activityKey: this.key },
    }
    this.#bindings.native?.validateCandidate([...snapshot.events, ...effects.events])
    return effects
  }

  #startAllowed(snapshot: ActivityWorld, manual: boolean): boolean {
    if (this.#mechanism.canStart) return this.#mechanism.canStart(snapshot.worldView(this.playerId))
    // Older scripts used the nomination conditions for manual starts too.
    return !manual || this.autoStartCandidate(snapshot)?.met !== false
  }
  #resumeRejection(state: ActivityState, world: WorldJsonObject): string | undefined {
    const rejection = this.#mechanism.resume(this.scoped(state, this.playerId), world)
    if (rejection !== null) {
      const result = object(rejection)
      exact(result, ['rejectReason'])
      if (typeof result.rejectReason !== 'string' || !result.rejectReason.trim() || result.rejectReason.length > 2000)
        throw new TypeError('活动恢复条件返回无效')
      return result.rejectReason
    }
    if (
      !this.#mechanism.hasResume() &&
      state.participants.slice(1).some(id => !(world.characterIds as string[]).includes(id))
    )
      return '恢复活动需要与参与者在同一场景'
    this.#rules.game(state.game, state.participants)
    return undefined
  }

  #appendMoveObservations(
    events: readonly RulebookEvent[],
    headSeq: number,
    drafts: WorldEventDraft[],
    actionId: string,
  ) {
    if (!drafts.some(event => event.eventType === 'character.moved')) return
    const store = new WorldStore(this.worldPath)
    const availability = new CharacterRuntimeAvailabilityService(this.worldPath)
    try {
      const scene = new SceneDecisionService(store, availability)
      const moves = moveEffects({ scene, address: this.address, events, headSeq, drafts })
      drafts.push(...moves.transitions)
      drafts.push(
        ...otherMoverObservations({
          scene,
          address: this.address,
          roundId: brandId(actionId, 'InteractionRoundId'),
          actionId,
          actorId: undefined,
          moved: moves.moved,
          before: { events, asOfSeq: headSeq },
          after: { events: [...events, ...drafts], asOfSeq: headSeq + drafts.length },
          playerBindings: [],
          observationId: (mover, observer) => `${actionId}:moved:${mover}:${observer}`,
        }).events,
      )
    } finally {
      availability.close()
      store.close()
    }
  }

  #controlEffects(
    events: readonly RulebookEvent[],
    headSeq: number,
    operation: string,
    actionId: string,
    main: WorldEventDraft[],
    options?: ActivityDerivation,
  ) {
    const derived =
      this.#bindings.native?.deriveActivityControl(
        events,
        brandId(this.playerId, 'CharacterId'),
        operation,
        actionId,
        main,
        options,
      ) ?? []
    this.#appendMoveObservations([...events, ...main], headSeq + main.length, derived, actionId)
    return derived
  }

  /** Called only for the exact paused parent of a normally completed child, on the post-child world. */
  nestedReturn(snapshot: ActivityWorld, parent: ActivityState, actionId: string): WorldEventDraft[] {
    const actor = this.playerId
    const resumed = resumedActivity(parent)
    const reason =
      this.#bindings.native?.activityControlRejection(snapshot.events, actor, 'resume', this.key)?.message ??
      this.#resumeRejection(resumed, snapshot.worldView(actor))
    const { waitingFor: _child, ...paused } = parent
    const state = reason ? { ...paused, revision: parent.revision + 1 } : resumed
    const description = reason ? this.title + '暂时无法继续：' + reason : this.title + '继续。'
    const operation = reason ? 'nested-return-deferred' : 'resume'
    const update = this.#event(state, description, actor, actionId, operation)
    const drafts = [
      update,
      ...(!reason
        ? this.#controlEffects(snapshot.events, snapshot.headSeq, 'resume', actionId, [update], { cause: 'nested' })
        : []),
      ...this.#observations(state, description, actor, actionId, [actor], operation),
    ]
    this.#bindings.native?.validateCandidate([...snapshot.events, ...drafts])
    return drafts
  }

  #manualStartAllowed(snapshot: ActivityWorld): boolean {
    try {
      return this.#startAllowed(snapshot, true)
    } catch {
      // A broken hook hides the entry; apply re-runs it and reports the error, as automatic starts do.
      return false
    }
  }
  /** `quiet` marks the start a quick operation makes on the player's behalf: it writes no opening line. */
  async apply(
    request: ActivityRequest,
    auto?: { notice?: string; sceneNotice?: string },
    quiet = false,
    onQuickStart?: () => void,
  ): Promise<boolean> {
    if (request.activityId === null && this.#rules.operations.some(op => op.quick && op.id === request.operation)) {
      // Two ordinary commits: a management start, then the counted operation. A retry reuses both request IDs.
      // The player made one action, so only the operation's own result is shown.
      const store = new WorldStore(this.worldPath)
      try {
        const { start, operation, completed } = this.#quickKeys(store, request)
        if (completed) {
          onQuickStart?.()
          return false
        }
        const startedNow = await this.#commit(
          { ...request, operation: 'start', requestId: start },
          undefined,
          true,
          request.operation,
        )
        onQuickStart?.()
        const update = store
          .readEventsRange(this.address, 0, store.head(this.address).headSeq, ['activity.updated'])
          .findLast(e => object(e.data).requestId === start)
        if (!update) throw new TypeError('快捷操作的活动没有开始')
        const started = object(update.data).state as unknown as ActivityState
        return (
          (await this.#commit({
            ...request,
            requestId: operation,
            activityId: started.id,
            revision: started.revision,
          })) || startedNow
        )
      } finally {
        store.close()
      }
    }
    return this.#commit({ ...request, requestId: ordinaryActivityKey(request.requestId) }, auto, quiet)
  }

  isQuickReplay(store: WorldStore, request: ActivityRequest) {
    return (
      request.activityId === null &&
      this.#rules.operations.some(op => op.quick && op.id === request.operation) &&
      this.#quickKeys(store, request).completed
    )
  }

  #quickKeys(store: WorldStore, request: ActivityRequest) {
    if (request.revision !== 0 || Object.keys(request.parameters).length) throw new TypeError('快捷操作请求已失效')
    const operation = request.requestId
    const keys = quickActivityKeys(operation)
    const head = store.head(this.address).headSeq
    const updates = store.readEventsRange(this.address, 0, head, ['activity.updated'])
    const find = (id: string) => updates.findLast(event => object(event.data).requestId === id)
    const reserved = find(keys.start)
    const ordinary = ordinaryActivityKey(operation)
    const raw = find(ordinary)
    const legacy = ordinary === operation ? find(operation + ':start') : undefined
    // Older shortcuts have no flag. A manual start always published an opening
    // for its actor in the same transaction, whereas an interrupted shortcut did not.
    const quiet = (row: StoredWorldEvent) => {
      const data = object(row.data)
      if (data.operation !== 'start' || data.source === 'auto') return false
      if (typeof data.quickStart === 'boolean') return data.quickStart
      const opening = String(data.actionId) + ':' + this.playerId
      return !store
        .readEventsRange(this.address, row.seq, head, ['observation.upsert'])
        .some(e => e.transactionId === row.transactionId && object(e.data).id === opening)
    }
    const paired =
      legacy &&
      raw &&
      object(legacy.data).operation === 'start' &&
      object(legacy.data).quickStart !== false &&
      object(raw.data).operation !== 'start' &&
      object(object(legacy.data).state).id === object(object(raw.data).state).id
    const prior = reserved ?? (legacy && (paired || quiet(legacy)) ? legacy : undefined)
    if (!prior) {
      if (raw && !quiet(raw)) throw new TypeError('同一请求 ID 不能改变内容')
      return { ...keys, completed: false }
    }
    const ids = reserved ? keys : { operation, start: operation + ':start' }
    const data = object(prior.data)
    const original = { ...request, actorId: this.playerId }
    if (
      data.activityKey !== this.key ||
      json(object(data.input)) !== json({ ...original, requestId: ids.start, operation: 'start' }) ||
      (data.quickOperation !== undefined && data.quickOperation !== request.operation)
    )
      throw new TypeError('同一请求 ID 不能改变内容')
    const started = object(data.state)
    if (typeof started.id !== 'string' || typeof started.revision !== 'number')
      throw new TypeError('快捷操作起点记录损坏')
    const result = find(ids.operation)
    if (result) {
      const expected = { ...original, requestId: ids.operation, activityId: started.id, revision: started.revision }
      if (json(object(object(result.data).input)) !== json(expected)) throw new TypeError('同一请求 ID 不能改变内容')
    } else {
      if (data.quickOperation === undefined && this.#rules.operations.filter(op => op.quick).length !== 1)
        throw new TypeError('无法确定原快捷操作，请在当前活动中继续。')
      const later = store.readEventsRange(this.address, prior.seq, head, [
        'action.resolved',
        'status.updated',
        'player-turn.recorded',
      ])
      if (
        later.some(
          e =>
            e.transactionId !== prior.transactionId &&
            (e.eventType === 'action.resolved'
              ? object(e.data).sourceRole === 'player'
              : e.eventType === 'player-turn.recorded' || object(object(e.data).source).kind === 'round'),
        )
      )
        throw new TypeError('快捷操作所在的玩家回合已结束。')
    }
    return { ...ids, completed: !!result }
  }

  async #commit(
    request: ActivityRequest,
    auto?: { notice?: string; sceneNotice?: string },
    quiet = false,
    quickOperation?: string,
  ): Promise<boolean> {
    const store = new WorldStore(this.worldPath),
      leases = new WriterLeaseService(this.worldPath),
      owner = 'activity:' + request.requestId
    const availability = new CharacterRuntimeAvailabilityService(this.worldPath)
    let retry = false
    try {
      const committed = await executeWorldRound(
        { store, leases, address: this.address, owner, actorId: this.playerId, signal: this.signal },
        ({ head, events, manifest, manifestHash }) => {
          const current = this.state(events)
          const foreground = [...activityProgress(events).values()].find(state => state.game.active)
          if (request.activityKey !== undefined && request.activityKey !== this.key)
            throw new TypeError('活动标识不匹配')
          const input = { ...request, actorId: this.playerId }
          const prior = events.findLast(
            e => e.eventType === 'activity.updated' && object(e.data).requestId === request.requestId,
          )
          if (prior) {
            if (json(object(object(prior.data).input)) !== json(input)) throw new TypeError('同一请求 ID 不能改变内容')
            return undefined
          }
          // A quick action starts and then acts in separate commits. Refuse an already blocked
          // operation before opening its activity. The second step rechecks against the new state.
          if (quickOperation) {
            const rejection = this.#bindings.native?.operationRejection(
              events,
              this.playerId,
              'activity:' + this.key + ':' + quickOperation,
              {},
            )
            if (rejection) throw new TypeError(rejection.message)
          }
          let operation = request.operation
          let handoff:
            | { target: ActivityRuntime; parameters: WorldJsonObject; operation: string; nested: boolean }
            | undefined
          if (operation === 'host:handoff') {
            checkActivityRequest(current, request.activityId, request.revision, this.playerId)
            if (foreground?.id !== current.id || Object.keys(request.parameters).length)
              throw new TypeError('收尾接力请求无效')
            handoff = this.#handoffChoice(
              current,
              activityWorldFromEvents(this.worldPath, this.address, head.headSeq, events, manifest),
            )
            operation = handoff.operation
          }
          const actionId = owner + ':action'
          if (['suspend', 'resume', 'abandon', 'escape'].includes(operation))
            this.#bindings.native?.admitActivityControl(events, this.playerId, operation, this.key)
          let state: ActivityState, description: string, drafts: WorldEventDraft[], observerIds: string[]
          let updateIndex = 0
          let allowedMovers: readonly string[] | undefined
          if (operation === 'start') {
            if (
              foreground ||
              current?.suspendedTurn !== undefined ||
              request.activityId !== null ||
              request.revision !== 0
            )
              throw new TypeError('已有活动、存在暂停进度或开始请求失效')
            state = this.#startState(
              activityWorldFromEvents(this.worldPath, this.address, head.headSeq, events, manifest),
              request.parameters,
              auto === undefined,
            )
            description = this.title + '开始。'
            observerIds = state.participants
            drafts = [this.#event(state, description, this.playerId, actionId, 'start')]
          } else if (['suspend', 'resume', 'abandon'].includes(operation)) {
            if (
              !current ||
              current.id !== request.activityId ||
              current.revision !== request.revision ||
              Object.keys(request.parameters).length
            )
              throw new TypeError('活动控制请求已失效')
            if (operation === 'suspend') {
              checkActivityRequest(current, request.activityId, request.revision, this.playerId)
              state = suspendedActivity(current)
              description = this.title + '已暂停，进度保留，恢复自由互动。'
            } else if (operation === 'abandon') {
              if (waitingForLiveChild(current, activityProgress(events))) throw new TypeError('请先结束子活动')
              state = abandonedActivity(current)
              description = this.title + '的暂停进度已放弃，已提交的经历仍保留。'
            } else {
              if (foreground || current.suspendedTurn === undefined)
                throw new TypeError('请先暂停当前活动，或选择有暂停进度的活动')
              if (waitingForLiveChild(current, activityProgress(events))) throw new TypeError('请先结束子活动')
              state = resumedActivity(current)
              const world = this.#worldView(manifest, events, this.playerId, head.headSeq)
              const rejection = this.#resumeRejection(state, world)
              if (rejection) throw new TypeError(rejection)
              description = this.title + '已恢复，继续此前进度。'
            }
            observerIds = [this.playerId]
            drafts = [this.#event(state, description, this.playerId, actionId, operation)]
          } else {
            checkActivityRequest(current, request.activityId, request.revision, this.playerId)
            if (operation === 'retry') {
              if (Object.keys(request.parameters).length) throw new TypeError('重试没有参数')
              retry = true
              return undefined
            }
            if (!this.#rules.validArguments(operation, request.parameters)) throw new TypeError('游戏操作参数无效')
            const rules = this.rulebooks().resolve('builtin:speak-move', 2, owner, this.address)
            const resolution = rules.resolve({
              manifest,
              manifestHash,
              events,
              characterId: this.playerId,
              actionId,
              asOfWorldSeq: head.headSeq,
              resolutionAuthority: resolutionAuthority('player', 'standard'),
              action: {
                actionType: 'interact',
                parameters: {
                  targetRef: { kind: 'character', id: this.playerId },
                  bindingId: current.id,
                  definitionRef: { id: 'activity:' + operation, version: 1 },
                  arguments: { activityId: current.id, revision: current.revision, ...request.parameters },
                },
              },
            })
            if (resolution.status !== 'accepted')
              throw new ActionRefusal(
                resolution.rejection?.message ?? resolution.reason?.replace(/^plugin:/u, '') ?? '活动操作未通过裁定',
                resolution,
              )
            observerIds = [...(resolution.observationScope?.recipientIds ?? current.participants)]
            drafts = [...resolution.events]
            // The result may send participants elsewhere: each gets a scene change and is seen leaving and arriving.
            this.#appendMoveObservations(events, head.headSeq, drafts, actionId)
            allowedMovers = [...new Set([...current.participants, ...gameplayMovers(resolution.events)])]
            updateIndex = activityUpdateIndex(drafts, this.key, current.id, actionId)
            state = object(drafts[updateIndex]!.data).state as ActivityState
            description = String(object(drafts[updateIndex]!.data).description)
          }
          const lifecycleStart = drafts.length
          if (['start', 'suspend', 'resume', 'abandon'].includes(operation)) {
            drafts.push(
              ...this.#controlEffects(
                events,
                head.headSeq,
                operation,
                actionId,
                drafts,
                auto === undefined ? undefined : { cause: 'automatic', onlyPoints: true },
              ),
            )
          } else if (operation !== 'escape') this.#bindings.native?.validateCandidate([...events, ...drafts])
          if (auto && operation !== 'start') throw new TypeError('只有开始可以由宿主自动发出')
          drafts[updateIndex] = {
            ...drafts[updateIndex]!,
            data: {
              ...object(drafts[updateIndex]!.data),
              requestId: request.requestId,
              input,
              ...(auto ? { source: 'auto' } : {}),
              ...(operation === 'start' ? { quickStart: quiet } : {}),
              ...(quickOperation !== undefined ? { quickOperation } : {}),
            },
          }
          // An author's opening (the automatic notice first, then the declared opening) replaces the fixed line for
          // the player alone; it is written from the player's side, so participants keep the fixed line.
          const sceneNotice = operation === 'start' ? auto?.sceneNotice : undefined
          const notice = operation === 'start' ? (auto?.notice ?? this.opening ?? sceneNotice) : undefined
          // Everyone else present learns what happened, apart from the activity's own result line.
          const witnesses =
            sceneNotice === undefined
              ? []
              : [
                  ...new Set([
                    ...observerIds,
                    ...new SceneDecisionService(store, availability).audienceForAction(
                      this.address,
                      brandId(this.playerId, 'CharacterId'),
                      events,
                      head.headSeq,
                      { scope: 'scene_public' },
                    ).fullContentCharacterIds,
                  ]),
                ].filter(id => id !== this.playerId)
          drafts.push(
            ...(quiet
              ? []
              : notice === undefined
                ? this.#observations(state, description, this.playerId, actionId, observerIds, operation)
                : [
                    ...this.#observations(state, notice, this.playerId, actionId, [this.playerId], operation),
                    ...this.#observations(
                      state,
                      description,
                      this.playerId,
                      actionId,
                      observerIds.filter(id => id !== this.playerId),
                      operation,
                    ),
                  ]),
            ...sceneEventObservations({ actionId, observerIds: witnesses, text: sceneNotice ?? '' }),
            // A host-initiated start is direction, not a player action, so it never counts as a player round.
            {
              eventType: 'action.resolved',
              eventVersion: 1,
              data: {
                actorId: this.playerId,
                actionId,
                actionType: 'interact',
                accepted: true,
                sourceRole: auto ? 'director' : 'player',
              },
            },
          )
          if (handoff) {
            const childId = 'activity:' + randomUUID()
            if (handoff.nested) {
              if (!state.game.active) throw new TypeError('进入子活动的操作须保留父活动的返回阶段和轮次')
              this.#bindings.native?.admitActivityControl([...events, ...drafts], this.playerId, 'suspend', this.key)
              drafts.push(
                ...this.#nestedPause(
                  [...events, ...drafts],
                  head.headSeq + drafts.length,
                  state,
                  handoff.target.key,
                  childId,
                  actionId + ':suspend',
                ),
              )
            } else {
              if (state.game.active || state.game.phase === 'host-aborted' || state.suspendedTurn !== undefined)
                throw new TypeError('剧情尚未正常结束，无法接力')
              // Carry a nested child's return address through an ordinary end-to-start handoff.
              for (const [key, parent] of activityProgress(events)) {
                if (parent.waitingFor?.id !== state.id) continue
                drafts.push(
                  activityUpdatedEvent({
                    key,
                    state: {
                      ...parent,
                      revision: parent.revision + 1,
                      waitingFor: { key: handoff.target.key, id: childId },
                    },
                    description: '',
                    actorId: this.playerId,
                    actionId: actionId + ':forward',
                    operation: 'nested-handoff',
                  }),
                )
              }
            }
            // Recheck manual admission against the source's staged settlement (including moves and items).
            const prefix = [...events, ...drafts]
            const world = activityWorldFromEvents(
              this.worldPath,
              this.address,
              head.headSeq + drafts.length,
              prefix,
              manifest,
            )
            drafts.push(
              ...handoff.target.#handoffStart(
                world,
                handoff.parameters,
                actionId + ':handoff',
                childId,
                undefined,
                handoff.nested ? 'nested' : 'operation',
              ),
            )
            this.#bindings.native?.validateCandidate([...events, ...drafts])
          } else if (!state.game.active && state.suspendedTurn === undefined && state.game.phase !== 'host-aborted') {
            drafts.push(...this.#returnAfterEnding(events, drafts, manifest, head.headSeq, actionId))
          }
          // Lifecycle hooks have already checked their own declared movers in GameplayRuntime.
          const lifecycleMovers = drafts
            .slice(lifecycleStart)
            .filter(e => e.eventType === 'character.moved')
            .map(e => String(object(e.data).characterId))
          return {
            events: drafts,
            authority: { actorId: this.playerId, request: input, status: 'accepted' },
            allowedMovers: [...(allowedMovers ?? []), ...lifecycleMovers],
          }
        },
      )
      return retry || committed !== undefined
    } finally {
      availability.close()
      leases.close()
      store.close()
    }
  }
  /** Host override: deliberately never invokes creator policy, resolve, schedule or onOutcome. */
  async escape(): Promise<void> {
    const store = new WorldStore(this.worldPath),
      leases = new WriterLeaseService(this.worldPath),
      owner = 'escape:' + randomUUID()
    try {
      await executeWorldRound(
        { store, leases, address: this.address, owner, actorId: this.playerId, signal: this.signal },
        ({ events }) => {
          const state = this.state(events)
          if (!state?.game.active) return
          const next = escapedActivity(state)
          const description = '玩家使用宿主逃生按钮中止活动，已解除本活动的交互限制与调度。'
          return {
            events: [
              this.#event(next, description, this.playerId, owner, 'host-escape'),
              ...this.#observations(next, description, this.playerId, owner),
            ],
            authority: { actorId: this.playerId, source: 'host-escape', status: 'accepted' },
          }
        },
      )
    } finally {
      leases.close()
      store.close()
    }
  }
  async speak(text: string, requestId: string, signal?: AbortSignal, playerTurnId?: string) {
    const addresseeIds = this.current()?.participants.slice(1) ?? []
    return this.worldAction(
      {
        actionType: 'speak',
        parameters: { text, scope: addresseeIds.length ? 'direct' : 'scene_public', addresseeIds },
      },
      requestId,
      signal,
      playerTurnId,
    )
  }
  #returnAfterEnding(
    events: readonly RulebookEvent[],
    drafts: readonly WorldEventDraft[],
    manifest: CompiledWorldManifest,
    headSeq: number,
    actionId: string,
  ): WorldEventDraft[] {
    const prefix = [...events, ...drafts]
    const pending = pendingActivityReturn(activityProgress(prefix))
    if (!pending) return []
    const parent = this.#bindings.lookup?.(pending[0])
    if (!parent) throw new TypeError('父活动不可用：' + pending[0])
    const world = activityWorldFromEvents(this.worldPath, this.address, headSeq + drafts.length, prefix, manifest)
    const returned = parent.nestedReturn(world, pending[1], actionId + ':return')
    this.#bindings.native?.validateCandidate([...prefix, ...returned])
    return returned
  }
  async worldAction(
    action: { actionType: string; parameters: WorldJsonObject },
    requestId: string,
    signal?: AbortSignal,
    playerTurnId?: string,
    freshStatus?: 'text',
  ): Promise<string[]> {
    const store = new WorldStore(this.worldPath),
      leases = new WriterLeaseService(this.worldPath),
      owner = 'activity-world:' + requestId
    const availability = new CharacterRuntimeAvailabilityService(this.worldPath)
    let listeners: string[] = []
    try {
      const committed = await executeWorldRound(
        {
          store,
          leases,
          address: this.address,
          owner,
          actorId: this.playerId,
          signal: AbortSignal.any([...(this.signal ? [this.signal] : []), ...(signal ? [signal] : [])]),
          leaseTtlMs: 30_000,
        },
        async ({ head, events, prior }) => {
          if (prior) {
            if (json(object(prior.authority.action)) !== json(action)) throw new TypeError('同一请求不能改变内容')
            return
          }
          const state = this.state(events)
          if (!state?.game.active) throw new TypeError('活动已结束')
          // A text command has no snapshot identity. Bind once after durable replay checks against the locked state.
          // Explicit /act submissions must retain their original envelope, including stale ones.
          let adjudicated = action
          if (freshStatus === 'text') {
            const ref = object(action.parameters.definitionRef)
            const selected = this.#bindings.native?.operations.select(
              [this.key, state],
              this.playerId,
              String(ref.id),
              Number(ref.version),
            )
            if (selected && selected.binding.mode !== 'allow')
              adjudicated = {
                ...action,
                parameters: { ...action.parameters, bindingId: delegatedPrefix(selected, this.playerId) + 'status' },
              }
          }
          let freeSpeech = false
          if (action.actionType === 'speak') {
            const policy = this.policy(state, this.playerId, undefined, events)
            freeSpeech = policy.speech === 'free'
            checkActivityExpression(policy, {
              ...(action.parameters.text ? { speech: action.parameters.text } : {}),
              ...(action.parameters.narration ? { narration: action.parameters.narration } : {}),
            })
          }
          const manifest = store.readManifest(this.address)!,
            rules = this.rulebooks().resolve('builtin:speak-move', 2, owner, this.address)
          const context = {
            manifest: manifest.manifest as CompiledWorldManifest,
            manifestHash: manifest.manifestHash,
            events,
            characterId: this.playerId,
            actionId: owner,
            asOfWorldSeq: head.headSeq,
            resolutionAuthority: resolutionAuthority('player', 'standard'),
            action: adjudicated,
          }
          const result = this.resolveAction
            ? await this.resolveAction(context, () => rules.resolve(context))
            : rules.resolve(context)
          // A rejected status operation and a plugin's rule tell the player their own reason; others stay generic.
          if (result.status !== 'accepted') {
            const reason = this.status?.rejectionReason(result.events, this.playerId, result.reason)
            if (reason !== undefined) throw new StatusOperationRefusal(reason)
            throw new ActionRefusal(
              (result.reason?.startsWith('plugin:') ? rejectionReasonText(result.reason) : undefined) ??
                '这次操作未被规则接受',
              result,
            )
          }
          const outcome = {
            manifest: manifest.manifest as CompiledWorldManifest,
            events: [...events, ...result.events],
            actorId: brandId(this.playerId, 'CharacterId'),
            action,
            status: result.status,
            reason: null,
          }
          const description = (this.status?.executionResult(outcome) ?? this.executionResult(outcome)).description
          const drafts = immediateActionDrafts({
            ...(playerTurnId !== undefined ? { playerTurnId } : {}),
            scene: new SceneDecisionService(store, availability),
            address: this.address,
            manifest: manifest.manifest as CompiledWorldManifest,
            events,
            headSeq: head.headSeq,
            actorId: brandId(this.playerId, 'CharacterId'),
            actionId: owner,
            action,
            result,
            description: String(description),
          })
          const operation = isActivityControl(
            String(object(object(action.parameters).definitionRef ?? {}).id),
            action.parameters.bindingId,
          )
          const exprAddressees = result.events
            .filter(event => event.eventType === 'activity.updated')
            .flatMap(event => {
              const expr = object(event.data).scriptedPlayerExpression
              if (!expr || typeof expr !== 'object' || Array.isArray(expr)) return []
              const ids = (expr as WorldJsonObject).addresseeIds
              return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
            })
          // 活动内操作（如赠礼）显式指定回应目标时，只唤醒在场目击到该刺激的目标同伴回应一轮；自由发言则沿用场景广播监听者
          if (
            exprAddressees.length > 0 ||
            (freeSpeech && !result.events.some(event => event.eventType === 'activity.updated'))
          ) {
            const targetActionId = exprAddressees.length > 0 ? owner + ':scripted-player' : owner
            listeners = [
              ...new Set(
                drafts.flatMap(draft => {
                  if (draft.eventType !== 'observation.upsert') return []
                  const value = object(object(draft.data).value)
                  const content = value.content as WorldJsonObject | undefined
                  if (
                    value.actionId !== targetActionId ||
                    content?.actorId !== this.playerId ||
                    value.observerId === this.playerId ||
                    typeof value.observerId !== 'string'
                  )
                    return []
                  if (exprAddressees.length > 0)
                    return exprAddressees.includes(value.observerId) ? [value.observerId] : []
                  const speech = content.speech as WorldJsonObject | undefined
                  return speech &&
                    publicationSegments(speech).some(segment => segment.type === 'speech' && segment.text.trim())
                    ? [value.observerId]
                    : []
                }),
              ),
            ]
          }
          // An activity operation sent as a world action may move the participants its result names; the player's own
          // move may bring along whoever the rules walk with her, such as a party; registered gameplay modules
          // (`afterAction` / handlers) may also relocate their declared `physicalEffects.characters`.
          const returned = result.events.some(event => event.eventType === 'activity.updated')
            ? this.#returnAfterEnding(events, drafts, context.manifest, head.headSeq, owner)
            : []
          drafts.push(...returned)
          const declaredMovers = gameplayMovers([...result.events, ...returned])
          const actionMovers = operation
            ? state.participants
            : action.actionType === 'move'
              ? movedAlongWith(result.events, this.playerId)
              : []
          const allowedMovers = [...new Set([...actionMovers, ...declaredMovers])]
          return {
            events: drafts,
            authority: { actorId: this.playerId, action, status: 'accepted' },
            ...(allowedMovers.length ? { allowedMovers } : {}),
          }
        },
      )
      return committed ? listeners : []
    } finally {
      availability.close()
      leases.close()
      store.close()
    }
  }
}
