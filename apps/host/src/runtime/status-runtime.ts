import { characterExecutionResult } from './execution-feedback.ts'
import { randomUUID } from 'node:crypto'
import {
  brandId,
  canonicalizeWorldJson,
  hashWorldJson,
  playerRoundNumber,
  knownStatusView,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonObject,
  type StatusEventData,
  type StatusChange,
  type StatusTruth,
} from '@perspectra/sdk/contracts'
import type { StatusInstance } from '@perspectra/sdk'
import {
  currentEntityState,
  currentLocation,
  rejectRulebookResolution,
  type ActionAffordance,
  type CompiledWorldManifest,
  type RulebookEvent,
  type RulebookResolution,
  type RulebookResolver,
  type RulebookResolutionContext,
} from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import {
  MAX_STATUS_OPERATIONS,
  StatusState,
  statusObject as object,
  statusExact as exact,
  statusData,
} from '../gameplay/status-state.ts'
import {
  admitStatusOperation,
  parseStatusOffers,
  parseStatusOperationResult,
  statusObservationScope,
  statusOperationChoices,
  type StatusOffers,
} from '../gameplay/status-operations.ts'
import {
  executeWorldRound,
  itemIsReachable,
  adjudicateItemChanges,
  immediateActionDrafts,
  type WorldRoundSnapshot,
  type WorldRoundEffects,
} from '@perspectra/core'
import { actorWorldView, statusPlaceView, withSceneDecisions } from '../gameplay/world-view.ts'
import { activityProgress } from '@perspectra/core'
import { CAPABILITY_PENDING, StatusOperationRefusal } from '../host-capabilities.ts'
import { privateRequestText } from './external-action-reference.ts'
import { queuedAction } from './external-action-receipts.ts'
import type { ExternalStatusInput, ModuleContext, StagedCapabilityOutcome } from './pack-modules.ts'
export type ContextAdmission = { readonly offers: StatusOffers; readonly context: ModuleContext }
const PREFIX = 'status:',
  REJECTED = 'STATUS_OPERATION_REJECTED'
const record = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
/** One status operation's outcome. A rejection names the actor's own mistake or the author's
 * `rejectReason`; it commits nothing and reveals no value. Author or host faults throw instead. */
export type Adjudication =
  | { status: 'rejected'; reason: string }
  | {
      status: 'accepted'
      /** 操作状态后紧跟可选的外部入账记录，再按顺序应用物品变化。 */
      events: WorldEventDraft[]
      description: string
      sceneReaction?: false
      observationScope: NonNullable<RulebookResolution['observationScope']>
      /** The actor and the characters in its authorized scene: who a `scene` audience reaches. */
      sceneIds: readonly string[]
    }

/** Host adapter for state facts, authorized operation inputs and execution; never a script interpreter. */
export class StatusRuntime {
  native: import('../gameplay/gameplay-runtime.ts').GameplayRuntime | undefined
  validateRecovered(events: readonly RulebookEvent[]): void {
    this.#state.validateSnapshot(events)
  }
  externalActions:
    | {
        has(operation: string): boolean
        allows?(operation: string, actor: string): boolean
        blockedWrites?(actor: string): { operations: ReadonlySet<string> }
        readonly hasContexts?: boolean
        contextualOperation?(operation: string): string | undefined
        contextMatchesProvider?(operation: string, context: ModuleContext): boolean
        capturedContexts?(events: readonly RulebookEvent[], actor: string): Readonly<Record<string, ModuleContext>>
        outcome(input: ExternalStatusInput): StagedCapabilityOutcome | undefined
        execute<T>(
          input: ExternalStatusInput,
          context: RulebookResolutionContext,
          worldPath: string,
          address: WorldAddress,
          signal: AbortSignal | undefined,
          resolve: () => T,
        ): Promise<T>
      }
    | undefined

  readonly #mechanism: StatusInstance
  readonly #state: StatusState
  readonly #characterIds: readonly string[]
  readonly #entityNames: ReadonlyMap<string, string>
  readonly #policyErrors = new Map<string, string>()
  constructor(
    mechanism: StatusInstance,
    characterIds: readonly string[],
    entities: readonly { entityId: string; name?: string }[],
    locationIds?: readonly string[],
  ) {
    this.#mechanism = mechanism
    this.#characterIds = [...characterIds]
    this.#entityNames = new Map(entities.map(e => [e.entityId, e.name ?? e.entityId]))
    this.#state = new StatusState(mechanism.definition, characterIds, entities, locationIds)
  }
  get statuses() {
    return this.#state.statuses
  }
  get operations() {
    return this.#state.operations
  }
  /** Compare the loaded declarations with the last refreshed player projection without running a policy. */
  inspectOperations(available: readonly ActionAffordance[]) {
    const offered = new Set(
      available.flatMap(action =>
        (action.interactions ?? []).map(option => (option.definitionRef as WorldJsonObject | undefined)?.id),
      ),
    )
    return {
      limit: MAX_STATUS_OPERATIONS,
      operations: this.operations.map(({ id, label, actors }) => ({
        id: PREFIX + id,
        label,
        actors,
        offeredToPlayer: offered.has(PREFIX + id),
      })),
      policyErrors: this.policyErrors,
    }
  }
  get hasRoundHook() {
    return this.#mechanism.hasRoundHook
  }
  get policyErrors() {
    return Object.fromEntries(this.#policyErrors)
  }
  get moduleDefinitions() {
    return this.#mechanism.moduleDefinitions
  }
  hasReceiptModule(moduleId: string): boolean {
    return this.#mechanism.hasReceiptModule?.(moduleId) === true && this.#mechanism.receiptModule !== undefined
  }
  receiptModule(...args: Parameters<NonNullable<StatusInstance['receiptModule']>>) {
    return this.#mechanism.receiptModule?.(...args)
  }
  /** Receipt drafts may write only this authored module's variables, through normal status validation. */
  receiptEvent(
    events: readonly RulebookEvent[],
    statusKeys: ReadonlySet<string>,
    operation: string,
    actorId: string,
    value: unknown,
    activityKey?: string,
  ): WorldEventDraft {
    const parsed = parseStatusOperationResult(value)
    if ('rejected' in parsed || parsed.items !== undefined || parsed.audience !== 'self')
      throw new TypeError('EXTERNAL_RECEIPT_INVALID_STATUS')
    const changes = parsed.changes as StatusChange[]
    const outsideModule = (row: unknown) => {
      const key = (row as WorldJsonObject | null)?.key
      return typeof key !== 'string' || !statusKeys.has(key)
    }
    if (changes.some(outsideModule) || parsed.reveals.some(outsideModule))
      throw new TypeError('EXTERNAL_RECEIPT_STATUS_SCOPE')
    const data: StatusEventData = {
      source: { kind: 'operation', operation, actorId, ...(activityKey ? { activityKey } : {}) },
      changes,
      reveals: this.#state.reveals(events, changes, parsed.reveals, actorId),
      description: parsed.description,
    }
    this.validate(events, data, [actorId])
    return { eventType: 'status.updated', eventVersion: 1, data: data as unknown as WorldJsonObject }
  }
  prepareModule(...args: Parameters<StatusInstance['prepareModule']>) {
    return this.#mechanism.prepareModule(...args)
  }
  truth(...args: Parameters<StatusState['truth']>) {
    return this.#state.truth(...args)
  }
  known(...args: Parameters<StatusState['known']>) {
    return this.#state.known(...args)
  }
  playerTruth(...args: Parameters<StatusState['playerTruth']>) {
    return this.#state.playerTruth(...args)
  }
  validateValue(...args: Parameters<StatusState['validateValue']>) {
    return this.#state.validateValue(...args)
  }
  propose(...args: Parameters<StatusState['propose']>) {
    return this.#state.propose(...args)
  }
  validate(...args: Parameters<StatusState['validate']>) {
    return this.#state.validate(...args)
  }
  initialEvent() {
    return this.#state.initialEvent(this.#mechanism.initialize(this.#characterIds))
  }
  /** Reuse this foreground snapshot for original status scoping and explicit operation grants. */
  #foreground(events: readonly RulebookEvent[], actorId: string) {
    for (const entry of activityProgress(events))
      if (entry[1].game.active && entry[1].participants.includes(actorId)) return entry
  }

  #operationInputs(events: readonly RulebookEvent[], actorId: string) {
    return {
      known: knownStatusView(this.known(events, actorId), actorId),
      place: this.#place(events, actorId),
      contexts: this.externalActions?.capturedContexts?.(events, actorId),
    }
  }
  #allowedOperations(
    events: readonly RulebookEvent[],
    actorId: string,
    inputs = this.#operationInputs(events, actorId),
  ) {
    const { known, place, contexts } = inputs
    const policy = this.#policy(known, actorId, place, contexts)
    if (!this.externalActions?.hasContexts) return { offers: policy, contexts }
    const bindings: Record<string, string> = Object.create(null)
    const operations = policy.operations.filter(operation => {
      const moduleId = this.externalActions?.contextualOperation?.(operation)
      if (!moduleId) return true
      const context = contexts?.[moduleId]
      if (!context?.proofs.length || !this.externalActions?.contextMatchesProvider?.(operation, context)) return false
      bindings[operation] =
        'statusctx:' +
        hashWorldJson('module-menu-admission', {
          operation,
          actorId,
          proofs: context.proofs,
          choices: policy.argumentChoices?.[operation] ?? null,
          targets: policy.targets?.[operation] ?? null,
        } as unknown as WorldJsonObject).replace(/^sha256:/, '')
      return true
    })
    return { offers: { ...policy, operations, bindings }, contexts }
  }

  contextAdmission(
    events: readonly RulebookEvent[],
    actorId: string,
    operation: string,
    parameters: WorldJsonObject,
    bindingId?: string,
    targetId?: string,
  ): ContextAdmission {
    const { offers, contexts } = this.#allowedOperations(events, actorId)
    const moduleId = this.externalActions?.contextualOperation?.(operation)
    const context = moduleId ? contexts?.[moduleId] : undefined
    const narrowed = offers.argumentChoices?.[operation] ?? {}
    const targets = offers.targets?.[operation]
    if (
      !context ||
      !bindingId ||
      bindingId !== offers.bindings?.[operation] ||
      !offers.operations.includes(operation) ||
      Object.entries(narrowed).some(([field, choices]) => !choices.includes(parameters[field] as string)) ||
      (targets && (!targetId || !targets.includes(targetId)))
    )
      throw new TypeError('外部菜单已更新，请重新选择。')
    return { context, offers }
  }

  /** What the actor can see and lay hands on: its location, and every item it holds or that lies there, such as
   * a cooker a recipe needs. Never an item someone else holds, which the actor may not know about. */
  #place(events: readonly RulebookEvent[], actorId: string): WorldJsonObject {
    return statusPlaceView(events, actorId, [...this.#entityNames.keys()])
  }

  #policy(
    view: ReturnType<typeof knownStatusView>,
    actorId: string,
    place: WorldJsonObject,
    contexts?: Readonly<Record<string, ModuleContext>>,
  ): StatusOffers {
    try {
      return parseStatusOffers(
        this.#mechanism.policy(
          view as unknown as WorldJsonObject,
          actorId,
          place,
          contexts && Object.keys(contexts).length
            ? Object.fromEntries(Object.entries(contexts).map(([id, row]) => [id, row.view]))
            : undefined,
        ),
        this.operations,
      )
    } catch (error) {
      // A contextual policy may have interpolated raw provider values into its thrown error.
      if (this.externalActions?.hasContexts) throw new TypeError('上下文状态操作许可无效。')
      throw error
    }
  }

  activityEvent(...args: Parameters<StatusState['activityEvent']>): WorldEventDraft {
    return this.#state.activityEvent(...args)
  }

  /** Host adjudication of one status operation on a commit prefix. NPC rulebook turns and player
   * operations share it; the caller commits the returned event, or nothing when this throws. */
  #adjudicate(input: {
    readonly worldPath: string
    readonly address: WorldAddress
    readonly playerId: string
    readonly manifest: CompiledWorldManifest
    readonly events: readonly RulebookEvent[]
    readonly asOfWorldSeq: number | undefined
    readonly actorId: string
    readonly operationId: string
    readonly parameters: unknown
    readonly bindingId?: string
    readonly targetId?: string
  }): Adjudication {
    const { events, actorId } = input
    if (this.native && !this.native.operations.granted(actorId, PREFIX + input.operationId))
      return { status: 'rejected', reason: '当前角色不能使用此操作。' }
    let world: WorldJsonObject | undefined
    const declared = this.operations.find(o => o.id === input.operationId)
    const scopedActivity = declared?.activities ? this.#foreground(events, actorId)?.[0] : undefined
    const contextual = this.externalActions?.contextualOperation?.(input.operationId)
    const external = this.externalActions?.has(input.operationId)
      ? this.externalActions.outcome({
          operation: input.operationId,
          actorId,
          parameters: input.parameters as WorldJsonObject,
          asOfWorldSeq: input.asOfWorldSeq,
          ...(contextual && input.bindingId !== undefined ? { bindingId: input.bindingId } : {}),
        })
      : undefined
    const admission = admitStatusOperation({
      operations: this.operations,
      operationId: input.operationId,
      targetId: input.targetId,
      parameters: input.parameters,
      actorId,
      playerId: input.playerId,
      activityKey: scopedActivity,
      characterIds: this.#characterIds,
      validArguments: (id, parameters) => this.#state.validArguments(id, parameters),
      offers: () => {
        const offers = external?.scopeAdmission?.offers ?? this.#allowedOperations(events, actorId).offers
        if (contextual && (!input.bindingId || input.bindingId !== offers.bindings?.[input.operationId]))
          return { operations: [] }
        return offers
      },
      sceneIds: () => {
        world = actorWorldView(input.worldPath, input.address, input.manifest, events, actorId, input.asOfWorldSeq)
        return [...new Set([actorId, ...(world.characterIds as string[])])]
      },
      isReachable: (id, present) => itemIsReachable(events, actorId, id, present),
    })
    if ('rejected' in admission) return { status: 'rejected', reason: admission.rejected }
    if (this.native?.ownsOperation('status:' + input.operationId)) {
      const result = this.native.adjudicate(
        events,
        brandId(actorId, 'CharacterId'),
        'status:' + input.operationId,
        input.parameters,
        undefined,
        input.targetId,
      )
      return result.status === 'accepted'
        ? {
            status: 'accepted',
            events: [...result.events],
            description: String(
              (result.events.find(event => event.eventType === 'status.updated')?.data as WorldJsonObject | undefined)
                ?.description ?? '',
            ),
            ...(result.sceneReaction === false ? { sceneReaction: false } : {}),
            observationScope: result.observationScope ?? { scope: 'self' },
            sceneIds: admission.sceneIds,
          }
        : { status: 'rejected', reason: result.rejection?.message ?? result.reason ?? '操作被拒绝' }
    }
    const { op, sceneIds } = admission
    const activityKey = scopedActivity
    const parameters = input.parameters as Record<string, unknown>
    if (this.externalActions?.has(op.id) && !external) return { status: 'rejected', reason: CAPABILITY_PENDING }
    if (external?.completion === 'rejected') return { status: 'rejected', reason: '外部程序已拒绝该操作。' }
    const result = parseStatusOperationResult(
      external?.completion === 'queued'
        ? {
            changes: [],
            reveals: [],
            description: '外部请求已排队，尚未确认执行；没有提交所请求的世界状态变化。',
            audience: 'self',
          }
        : this.#mechanism.resolve({
            truth: this.truth(events),
            actorId,
            operation: op.id,
            parameters: parameters as WorldJsonObject,
            world: world!,
            targetId: input.targetId ?? null,
            external: external?.data ?? null,
          }),
      actorId === input.playerId,
    )
    if ('rejected' in result) return { status: 'rejected', reason: result.rejected }
    const changes = result.changes as StatusChange[]
    const data: StatusEventData = {
      source: { kind: 'operation', operation: op.id, actorId, ...(activityKey ? { activityKey } : {}) },
      changes,
      reveals: this.#state.reveals(events, changes, result.reveals, actorId),
      description: result.description,
    }
    this.validate(events, data, sceneIds)
    const observationScope = statusObservationScope(result.audience, actorId, sceneIds)
    const items = Object.hasOwn(result, 'items')
      ? adjudicateItemChanges({
          events,
          actorId,
          interactionId: PREFIX + op.id,
          sceneIds,
          entityIds: [...this.#entityNames.keys()],
          value: result.items,
        })
      : []
    const stamp = external?.queueStamp ?? external?.completionStamp
    const drafts: WorldEventDraft[] = [
      { eventType: 'status.updated', eventVersion: 1, data: data as unknown as WorldJsonObject },
    ]
    if (stamp)
      drafts.push({
        eventType: 'external-action.recorded',
        eventVersion: 1,
        data: { ...stamp, kind: external?.queueStamp ? 'queued' : 'completed', actorId, operation: op.id },
      })
    return {
      status: 'accepted',
      events: [...drafts, ...items],
      description: result.description,
      ...(result.sceneReaction === false ? { sceneReaction: false } : {}),
      observationScope,
      sceneIds,
    }
  }

  /** Adds the status operations this actor may currently perform to its affordances: the actors rule and
   * activity scoping with the participant check. A running activity's policy filter is applied by its caller. */
  withOperations(
    values: readonly ActionAffordance[],
    events: readonly RulebookEvent[],
    actor: string,
    playerId: string,
    filterQuarantined = true,
    source: 'standalone' | 'contextual' | 'rulebook' = 'standalone',
  ): ActionAffordance[] {
    const foreground = this.#foreground(events, actor)
    const activityKey = foreground?.[0]
    const registry = this.native?.operations
    let allowed: StatusOffers
    // Integrity errors from the committed prefix stay outside the author policy error boundary.
    const inputs = this.#operationInputs(events, actor)
    // A failing author policy only hides this actor's status operations; executing one still throws.
    try {
      allowed = this.#allowedOperations(events, actor, inputs).offers
      this.#policyErrors.delete(actor)
    } catch (cause) {
      this.#policyErrors.set(actor, cause instanceof Error ? cause.message : String(cause))
      return [...values]
    }
    const blocked = filterQuarantined ? this.externalActions?.blockedWrites?.(actor).operations : undefined
    const choices = statusOperationChoices({
      operations: this.operations.filter(
        op =>
          !blocked?.has(op.id) &&
          this.externalActions?.allows?.(op.id, actor) !== false &&
          (source !== 'contextual' || this.externalActions?.contextualOperation?.(op.id) !== undefined) &&
          (!registry || registry.inScope(PREFIX + op.id, registry.select(foreground, actor, PREFIX + op.id, 1))) &&
          // GameplayRuntime already filters the rulebook's offers on the actor's known snapshot.
          (source === 'rulebook'
            ? this.native?.operations.granted(actor, PREFIX + op.id) !== false
            : !this.native ||
              (allowed.operations.includes(op.id) &&
                !this.native.operationRejection(events, actor, PREFIX + op.id, {}, true))),
      ),

      offers: allowed,
      activityKey,
      actorId: actor,
      playerId,
      isReachable: id => itemIsReachable(events, actor, id, []),
      entityName: id => this.#entityNames.get(id),
    })
    if (!choices.length) return [...values]
    // One interact entry: wire builders select a single affordance per action type.
    const interact = values.find(a => a.actionType === 'interact')
    const merged: ActionAffordance = {
      ...(interact ?? { actionType: 'interact', actionVersion: 2 }),
      interactions: [...(interact?.interactions ?? []), ...choices],
    }
    return [...values.filter(a => a.actionType !== 'interact'), merged]
  }

  /** Wraps a rulebook: offers this actor's status operations and adjudicates `status:` interactions. */
  resolver(base: RulebookResolver, worldPath: string, address: WorldAddress, playerId: string): RulebookResolver {
    return {
      affordances: context =>
        this.withOperations(
          base.affordances(context),
          context.events,
          String(context.characterId),
          playerId,
          true,
          'rulebook',
        ),
      resolve: context => {
        const p = record(context.action.parameters) ?? {},
          definition = record(p.definitionRef)
        if (typeof definition?.id !== 'string' || !definition.id.startsWith(PREFIX)) return base.resolve(context)
        if (context.action.actionType !== 'interact') throw new TypeError('状态操作必须使用 interact')
        exact(p, ['targetRef', 'bindingId', 'definitionRef', 'arguments'])
        exact(definition, ['id', 'version'])
        const actorId = String(context.characterId),
          target = object(p.targetRef, '状态操作目标')
        exact(target, ['kind', 'id'])
        if (
          (p.bindingId !== 'status' &&
            (typeof p.bindingId !== 'string' ||
              !p.bindingId.startsWith('statusctx:') ||
              !this.externalActions?.contextualOperation?.(definition.id.slice(PREFIX.length)))) ||
          definition.version !== 1 ||
          !(target.kind === 'entity'
            ? typeof target.id === 'string'
            : target.kind === 'character' && target.id === actorId)
        ) {
          throw new TypeError('状态操作绑定无效')
        }
        const result = this.#adjudicate({
          worldPath,
          address,
          playerId,
          manifest: context.manifest,
          events: context.events,
          asOfWorldSeq: context.asOfWorldSeq,
          actorId,
          operationId: definition.id.slice(PREFIX.length),
          parameters: p.arguments,
          bindingId: p.bindingId as string,
          ...(target.kind === 'entity' ? { targetId: target.id as string } : {}),
        })
        if (result.status === 'accepted')
          return {
            status: 'accepted',
            events: result.events,
            observationScope: result.observationScope,
            ...(result.sceneReaction === false ? { sceneReaction: false } : {}),
          }
        if (result.reason === CAPABILITY_PENDING) return { status: 'rejected', events: [], reason: CAPABILITY_PENDING }
        // The actor's own attempt failed: it learns why, and nothing about any status value.
        const rejected = rejectRulebookResolution(actorId, 'interact', REJECTED)
        return {
          ...rejected,
          events: rejected.events.map(e => ({ ...e, data: { ...object(e.data), description: result.reason } })),
          observationScope: { scope: 'direct', recipientIds: [actorId] },
        }
      },
    }
  }

  /** The actor-facing reason of this actor's latest status rejection, when `reason` is the status rejection code. */
  rejectionReason(
    events: readonly RulebookEvent[],
    actorId: string,
    reason: string | null | undefined,
  ): string | undefined {
    if (reason !== REJECTED) return undefined
    const latest = events.findLast(
      e =>
        e.eventType === 'action.rejected' &&
        record(e.data)?.characterId === actorId &&
        record(e.data)?.reason === REJECTED,
    )
    const description = latest === undefined ? undefined : object(latest.data).description
    return typeof description === 'string' ? description : undefined
  }

  /** Result text for `status:` operations only; anything else is left to the next handler. */
  executionResult = (
    input: Parameters<typeof characterExecutionResult>[0],
  ): ReturnType<typeof characterExecutionResult> | undefined => {
    const id = record(record(input.action.parameters)?.definitionRef)?.id
    if (typeof id !== 'string' || !id.startsWith(PREFIX)) return undefined
    if (input.status !== 'accepted') {
      const reason = this.rejectionReason(input.events, input.actorId, input.reason)
      if (reason === undefined) return characterExecutionResult(input)
      // The author says why; the host adds where the item still is, so a refused handover is not narrated as done.
      // Only what the actor sees anyway: in its own hands or where it stands.
      const target = record(record(input.action.parameters)?.targetRef)
      const item = target?.kind === 'entity' ? currentEntityState(input.events, String(target.id)) : undefined
      const name = item && (input.manifest.entities.find(e => e.entityId === item.entityId)?.name ?? item.entityId)
      const still =
        item?.holderId === input.actorId
          ? `${name}仍在你手里。`
          : item?.holderId === null && item.locationId === currentLocation(input.events, input.actorId)
            ? `${name}仍在原处。`
            : undefined
      if (still === undefined) return { status: input.status, description: reason }
      const sentence = /[。！？.!?]$/u.test(reason) ? reason : reason + '。'
      return { status: input.status, description: `${sentence}这次没有执行，${still}` }
    }
    const operation = this.native?.ownsOperation(id) ? id : id.slice(PREFIX.length)
    const index = input.events.findLastIndex(e => {
      if (e.eventType !== 'status.updated') return false
      const source = statusData(e).source
      return source.kind === 'operation' && source.actorId === input.actorId && source.operation === operation
    })
    const latest = input.events[index]
    if (!latest) return characterExecutionResult(input)
    const { description } = object(latest.data)
    if (typeof description !== 'string') return characterExecutionResult(input)
    // 草稿尚无事务号，只认紧随本次操作的记录，避免复用同一操作上一次的排队编号。
    const next = input.events[index + 1]
    const stamp =
      next?.eventType === 'external-action.recorded' && record(next)?.transactionId === record(latest)?.transactionId
        ? queuedAction(next)
        : queuedAction(latest)
    return {
      status: 'accepted',
      description:
        stamp?.actorId === input.actorId && stamp.operation === operation && typeof stamp.actionId === 'string'
          ? privateRequestText(input.manifest, input.actorId, stamp.actionId, description)
          : description,
    }
  }

  /** Adjudication returns effects; the core owns fencing, freshness and the atomic round. */
  async #commitRound(
    worldPath: string,
    address: WorldAddress,
    owner: string,
    build: (
      snapshot: WorldRoundSnapshot,
    ) =>
      | { events: WorldEventDraft[]; authority: WorldJsonObject }
      | undefined
      | Promise<{ events: WorldEventDraft[]; authority: WorldJsonObject } | undefined>,
    actorId?: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const store = new WorldStore(worldPath),
      leases = new WriterLeaseService(worldPath)
    try {
      const committed = await executeWorldRound(
        { store, leases, address, owner, actorId, signal, leaseTtlMs: 30_000 },
        build,
      )
      return committed !== undefined
    } finally {
      leases.close()
      store.close()
    }
  }

  beatResult(
    events: readonly RulebookEvent[],
    beatId: string,
    changes: readonly StatusChange[],
    reveals: readonly unknown[],
  ): StatusEventData {
    return this.#state.beatResult(events, beatId, changes, reveals)
  }
  /** A pacing beat is a system round: no actor, built by the caller from the snapshot. */
  commitBeat(
    worldPath: string,
    address: WorldAddress,
    owner: string,
    build: (snapshot: WorldRoundSnapshot) => { events: WorldEventDraft[]; authority: WorldJsonObject } | undefined,
  ): Promise<boolean> {
    return this.#commitRound(worldPath, address, owner, build)
  }

  /** Commits the initial values once, as their own round, when the world has no status event yet. */
  async ensureInitial(
    worldPath: string,
    address: WorldAddress,
    playerId: string,
    nativeKeys: readonly string[] = [],
  ): Promise<void> {
    await this.#commitRound(
      worldPath,
      address,
      'status-initial:' + randomUUID(),
      ({ events }) => {
        if (events.some(event => event.eventType === 'status.updated')) {
          const truth = this.#state.truth(events)
          const base = this.#state.statuses.filter(status => !nativeKeys.includes(status.key))
          const basePresent = base.some(status =>
            status.owner === 'public'
              ? Object.hasOwn(truth.public, status.key)
              : Object.values(truth.characters).some(own => Object.hasOwn(own, status.key)),
          )
          if (nativeKeys.length && base.length && !basePresent) {
            const initial = this.initialEvent(),
              data = statusData(initial)
            const filtered = {
              ...initial,
              data: {
                ...data,
                changes: data.changes.filter(change => !nativeKeys.includes(change.key)),
                reveals: data.reveals.filter(reveal => !nativeKeys.includes(reveal.key)),
              } as unknown as WorldJsonObject,
            }
            this.#state.validateSnapshot([...events, filtered])
            return {
              events: [filtered],
              authority: { actorId: playerId, source: 'status-initial', status: 'accepted' },
            }
          }
          this.#state.validateSnapshot(events)
          return undefined
        }
        return {
          events: [this.initialEvent()],
          authority: { actorId: playerId, source: 'status-initial', status: 'accepted' },
        }
      },
      playerId,
    )
  }

  /** The player's own status operation, adjudicated like an NPC's and committed as its own round with its
   * result observations. A rejection throws with the reason and commits nothing. Resolves to false when the
   * request was already committed, so a retry neither runs the operation nor ends another round. */
  apply(
    worldPath: string,
    address: WorldAddress,
    playerId: string,
    operation: string,
    parameters: WorldJsonObject,
    requestId: string,
    targetId?: string,
    signal?: AbortSignal,
    playerTurnId?: string,
  ): Promise<boolean> {
    const owner = 'status:' + requestId,
      actionId = owner + ':action',
      request = { operation, parameters, ...(targetId === undefined ? {} : { targetId }) }
    return this.#commitRound(
      worldPath,
      address,
      owner,
      async ({ head, prior, events, manifest }) => {
        if (prior) {
          const same = (value: unknown) => Buffer.from(canonicalizeWorldJson(value as WorldJsonObject)).toString('utf8')
          if (same(prior.authority.request) !== same(request)) throw new TypeError('同一请求不能改变内容')
          return undefined
        }
        const input = {
          worldPath,
          address,
          playerId,
          manifest,
          events,
          asOfWorldSeq: head.headSeq,
          actorId: playerId,
          operationId: operation,
          parameters,
          ...(targetId === undefined ? {} : { targetId }),
        }
        // /status enters directly. Check delegated restrictions once, before any external dispatch.
        // Native status handlers already run these checks during adjudication.
        if (this.native && !this.native.ownsOperation(PREFIX + operation)) {
          const rejection = this.native.operationRejection(events, playerId, PREFIX + operation, parameters)
          if (rejection) throw new StatusOperationRefusal(rejection.message)
        }
        let result = this.#adjudicate(input)
        if (result.status === 'rejected' && result.reason === CAPABILITY_PENDING) {
          const context: RulebookResolutionContext = {
            manifest,
            events,
            characterId: playerId,
            actionId,
            asOfWorldSeq: head.headSeq,
            action: {
              actionType: 'interact',
              parameters: {
                targetRef: { kind: 'character', id: playerId },
                bindingId: 'status',
                definitionRef: { id: PREFIX + operation, version: 1 },
                arguments: parameters,
              },
            },
          }
          result = await this.externalActions!.execute(
            { operation, actorId: playerId, parameters, asOfWorldSeq: head.headSeq },
            context,
            worldPath,
            address,
            signal,
            () => this.#adjudicate(input),
          )
        }
        if (result.status === 'rejected') throw new StatusOperationRefusal(result.reason)
        const accepted = result
        return {
          authority: { actorId: playerId, request, status: 'accepted' },
          events: withSceneDecisions(worldPath, scene =>
            immediateActionDrafts({
              ...(playerTurnId !== undefined ? { playerTurnId } : {}),
              scene,
              address,
              manifest,
              events,
              headSeq: head.headSeq,
              actorId: brandId(playerId, 'CharacterId'),
              actionId,
              action: { actionType: 'interact', parameters },
              result: accepted,
              description: accepted.description,
            }),
          ),
        }
      },
      playerId,
      signal,
    )
  }

  /** Pure legacy-provider adapter; the public engine owns the single final commit. */
  cycleEffects(input: {
    readonly events: readonly RulebookEvent[]
    readonly truth: StatusTruth
    readonly round: number
    readonly turnCommits: number
    readonly cycleId: string
    readonly playerTurn: boolean
  }): WorldRoundEffects | undefined {
    let data = this.#state.roundResult(input.events, this.#mechanism.endRound(input.truth, input.round), input.round)
    if (input.playerTurn && input.turnCommits > 1 && !data?.changes.length && !data?.reveals.length)
      return {
        events: [
          { eventType: 'player-turn.recorded', eventVersion: 1, data: { round: input.round, cycleId: input.cycleId } },
        ],
        authority: { source: 'status-cycle', cycleId: input.cycleId },
      }
    if (!data) return undefined
    if (!input.playerTurn) data = { ...data, source: { kind: 'cycle', cycleId: input.cycleId } }
    return {
      events: [{ eventType: 'status.updated', eventVersion: 1, data: data as unknown as WorldJsonObject }],
      authority: { source: 'status-cycle', cycleId: input.cycleId },
    }
  }

  /** Runs the optional `onRoundEnd` hook once after an accepted player input and commits its result as the
   * round's last status event. A failing hook commits nothing and is not retried; storage faults still throw.
   * A `pause` round has no input: it always records itself, marked, so it counts as the player's turn. */
  async endRound(
    worldPath: string,
    address: WorldAddress,
    turnStartSeq: number,
    pause = false,
    transactionId = 'status-round:' + randomUUID(),
  ): Promise<{ ok: boolean; error?: string; replayed?: boolean }> {
    let error: string | undefined
    let replayed = false
    await this.#commitRound(worldPath, address, transactionId, ({ events, prior }) => {
      if (prior) {
        if (
          !pause ||
          prior.authority.source !== 'status-round' ||
          prior.authority.pause !== true ||
          prior.authority.status !== 'accepted'
        )
          throw new TypeError('同一请求不能改变内容')
        replayed = true
        return undefined
      }
      const { round, turnCommits } = playerRoundNumber(events, turnStartSeq, pause)
      // Folding stored events stays outside the catch: corrupt history must surface, not read as a hook failure.
      const truth = this.truth(events)
      let data: StatusEventData | undefined
      try {
        data = this.#state.roundResult(events, this.#mechanism.endRound(truth, round), round)
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
      }
      if (!data && !pause && turnCommits < 2) return undefined
      const authority = { source: 'status-round', round, status: 'accepted', ...(pause && { pause: true }) }
      if (!data || ((pause || turnCommits > 1) && !data.changes.length && !data.reveals.length))
        return {
          events: [
            { eventType: 'player-turn.recorded', eventVersion: 1, data: { round, ...(pause && { pause: true }) } },
          ],
          authority,
        }
      if (pause) data = { ...data, source: { kind: 'round', round, pause: true } }
      return {
        events: [{ eventType: 'status.updated', eventVersion: 1, data: data as unknown as WorldJsonObject }],
        authority,
      }
    })
    return error === undefined ? { ok: true, ...(replayed ? { replayed: true } : {}) } : { ok: false, error }
  }
}
