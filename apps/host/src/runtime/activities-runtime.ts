import { isActivityControl } from '../gameplay/activity-bindings.ts'
import { characterExecutionResult } from './execution-feedback.ts'
import type {
  StoredWorldEvent,
  WorldAddress,
  WorldHash,
  WorldJsonObject,
  ActivityRequest,
  ActivityState,
  AutoStartEvaluation,
  ActivityDefinitionView,
} from '@perspectra/sdk/contracts'
import { isPluginFault, PluginFaultError } from './plugin-runtime.ts'
import type { ActivitiesInstance, DiceInstance } from '@perspectra/sdk'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { RulebookRegistry, type RulebookEvent, type RulebookResolver } from '@perspectra/core/kernel'
import {
  activityProgress,
  waitingForLiveChild,
  executeWorldRound,
  type SceneDecisionService,
  type WorldRoundSnapshot,
} from '@perspectra/core'
import { pendingActivityReturn } from '../gameplay/activity-state.ts'
import { activityWorldFromEvents, readActivityWorld, type ActivityWorld } from '../gameplay/world-view.ts'
import { ActivityRuntime } from './activity-runtime.ts'
import type { StatusRuntime } from './status-runtime.ts'

const MAX_AUTOMATIC_STEPS = 16

/** An activity whose author conditions all hold, ready to start. */
export type AutoStartCandidate = NonNullable<ReturnType<ActivityRuntime['autoStartCandidate']>> & {
  readonly key: string
  readonly entry: ActivityRuntime
}
/** One foreground activity, with independent progress in the existing world event log. */
export class ActivitiesRuntime {
  readonly #entries = new Map<string, ActivityRuntime>()
  #store: WorldStore | undefined
  #closed = false
  readonly #lifetime = new AbortController()
  get signal(): AbortSignal {
    return this.#lifetime.signal
  }
  #snapshot: { headSeq: number; eventHash: WorldHash | 'genesis'; events: readonly StoredWorldEvent[] } | undefined
  #selection:
    | {
        events: readonly RulebookEvent[]
        entry: ActivityRuntime | undefined
        states: ReadonlyMap<string, ActivityState>
      }
    | undefined
  private constructor(
    readonly worldPath: string,
    readonly address: WorldAddress,
    readonly playerId: string,
    readonly coreRules: RulebookRegistry,
    readonly mechanism: ActivitiesInstance,
    private readonly ownerId: string,
    private readonly isCoreError: (error: unknown) => boolean,
    private readonly drawRandom: () => number,
    private readonly scenes: SceneDecisionService | string,
  ) {}
  static open(
    mechanism: ActivitiesInstance,
    worldPath: string,
    address: WorldAddress,
    playerId: string,
    status: StatusRuntime | undefined,
    coreRules: RulebookRegistry,
    /** Absent in a composition without a dice mechanism; then rollDice fails and nothing commits. */
    dice?: DiceInstance,
    ownerId = 'official-activities',
    isCoreError: (error: unknown) => boolean = () => false,
    native?: import('../gameplay/gameplay-runtime.ts').GameplayRuntime,
    eventReader?: (key: string) => ((actor: string, through: number) => string[]) | undefined,
    drawRandom: () => number = () => Math.random(),
    scenes?: SceneDecisionService,
  ): ActivitiesRuntime | undefined {
    if (!mechanism.entries.length) return undefined
    const catalog = new ActivitiesRuntime(
      worldPath,
      address,
      playerId,
      coreRules,
      mechanism,
      ownerId,
      isCoreError,
      drawRandom,
      scenes ?? worldPath,
    )
    for (const entry of mechanism.entries) {
      if (catalog.#entries.has(entry.key)) throw new TypeError('重复的活动标识：' + entry.key)
      const witnessed = eventReader?.(entry.key)
      const activity = new ActivityRuntime(entry, worldPath, address, playerId, entry.key, status, coreRules, {
        ...(witnessed ? { witnessed } : {}),
        ...(native ? { native } : {}),
        ...(scenes ? { scenes } : {}),
        randomSource: drawRandom,
        readCurrent: () => catalog.#current(entry.key),
        lookup: key => catalog.#entries.get(key),
        signal: catalog.signal,
        ...(dice ? { dice } : {}),
      })
      catalog.#entries.set(entry.key, activity)
    }
    try {
      catalog.#selected() // Validate stored activities and the single-foreground invariant on open.
      return catalog
    } catch (error) {
      catalog.close()
      throw error
    }
  }
  #readStore(): WorldStore {
    if (this.#closed) throw new Error('Activity catalog is closed')
    return (this.#store ??= new WorldStore(this.worldPath))
  }
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#lifetime.abort(new Error('Activity catalog is closed'))
    this.#store?.close()
    this.#store = undefined
    this.#snapshot = undefined
    this.#selection = undefined
  }
  #events(): readonly RulebookEvent[] {
    const store = this.#readStore(),
      { headSeq, eventHash } = store.head(this.address),
      previous = this.#snapshot
    if (previous?.headSeq === headSeq && previous.eventHash === eventHash) return previous.events
    // Each update contains a complete state. Keep the latest event per key, not the entire activity history.
    const afterSeq = previous && headSeq > previous.headSeq ? previous.headSeq : 0
    const latest = new Map<string, StoredWorldEvent>()
    for (const event of [
      ...(afterSeq > 0 ? previous!.events : []),
      ...store.readEventsRange(this.address, afterSeq, headSeq, ['activity.updated']),
    ]) {
      const key = (event.data as WorldJsonObject).activityKey ?? 'default'
      if (typeof key !== 'string') throw new TypeError('活动标识损坏')
      // Updating insertion order also preserves the latest activity when none occupies the foreground.
      latest.delete(key)
      latest.set(key, event)
    }
    const events = [...latest.values()]
    this.#snapshot = { headSeq, eventHash, events }
    return events
  }
  #selected(events = this.#events()): ActivityRuntime | undefined {
    if (this.#selection?.events === events) return this.#selection.entry
    const progress = activityProgress(events)
    let foreground: ActivityRuntime | undefined
    for (const [key, state] of progress) {
      const entry = this.#entries.get(key)
      if (!entry) throw new TypeError('存档活动未安装：' + key)
      entry.state(events)
      if (state.game.active) foreground = entry
    }
    const latest = events.findLast(event => event.eventType === 'activity.updated')
    const key = this.mechanism.select(
      [...progress].map(([key, state]) => ({ key, active: state.game.active })),
      latest ? String((latest.data as WorldJsonObject).activityKey ?? 'default') : undefined,
    )
    const entry = key === undefined ? undefined : this.#entries.get(key)
    if ((key !== undefined && !entry) || (foreground && foreground !== entry))
      throw new TypeError('活动选择必须保持已提交的前台活动')
    this.#selection = { events, entry, states: progress }
    return entry
  }
  #current(key: string): ActivityState | undefined {
    this.#selected()
    return this.#selection!.states.get(key)
  }
  current() {
    const entry = this.#selected()
    return structuredClone(entry ? this.#selection!.states.get(entry.key) : undefined)
  }
  operationPolicy(
    key: string,
    state: ActivityState,
    actorId: string,
    events: readonly RulebookEvent[],
    manifest: ActivityWorld['manifest'],
  ) {
    const entry = this.#entries.get(key)
    if (!entry) return
    return entry.policy(
      state,
      actorId,
      () => activityWorldFromEvents(this.scenes, this.address, events.length, events, manifest).worldView(actorId),
      events,
      events.length,
    )
  }
  get hasNestedActivities() {
    return [...this.#entries.values()].some(entry => entry.hasNestedActivity)
  }
  get hasAutomaticEntries() {
    return [...this.#entries.values()].some(entry => entry.automaticEntries.length > 0)
  }
  get hasAutomaticSteps() {
    return [...this.#entries.values()].some(entry => entry.hasAutomaticSteps)
  }
  /** A node only contains committed facts. A full step allowance alone is insufficient:
   * the last permitted step may have reached an ordinary participant's turn. */
  hasPendingStepAtLimit(): boolean {
    if (!this.hasAutomaticSteps) return false
    const entry = this.#selected()
    const state = entry?.hasAutomaticSteps ? this.#selection!.states.get(entry.key) : undefined
    if (!entry || !state?.game.active) return false
    const latest = this.#snapshot!.events.findLast(
      event => String((event.data as WorldJsonObject).activityKey ?? 'default') === entry.key,
    )
    const source = (latest?.data as WorldJsonObject | undefined)?.source as WorldJsonObject | undefined
    if (source?.kind !== 'cycle' || typeof source.cycleId !== 'string') return false
    const store = this.#readStore()
    const head = store.head(this.address)
    const events = store.readEventPrefix(this.address, head.headSeq)
    let steps = 0
    for (let i = events.length - 1; i >= 0 && steps < MAX_AUTOMATIC_STEPS; i--) {
      const event = events[i]!
      if (event.eventType !== 'activity.updated') continue
      const data = event.data as WorldJsonObject
      const origin = data.source as WorldJsonObject | undefined
      if (origin?.kind !== 'cycle' || origin.cycleId !== source.cycleId) break
      if (typeof data.operation === 'string' && data.operation.startsWith('step:')) steps++
    }
    if (steps < MAX_AUTOMATIC_STEPS) return false
    const { manifest, manifestHash } = store.readManifest(this.address)!
    return (
      entry.prepareAutomaticStep(
        { head, events, manifest: manifest as WorldRoundSnapshot['manifest'], manifestHash, prior: undefined },
        state,
        source.cycleId,
        true,
      ) === false
    )
  }

  /** Drive committed deterministic progress until the activity needs a participant. */
  async advanceBeforeReactions(
    afterSeq: number | undefined,
    cycleId: string,
    signal: AbortSignal,
    yieldWriter: () => Promise<void>,
  ): Promise<'changed' | 'waiting' | 'limit'> {
    // A manual-only catalog has no work that can outlive this check.
    signal.throwIfAborted()
    this.signal.throwIfAborted()
    if (
      !this.hasNestedActivities &&
      !this.hasAutomaticSteps &&
      (afterSeq === undefined || !this.#selected()?.automaticEntries.length)
    )
      return 'waiting'
    signal = AbortSignal.any([signal, this.signal])
    let changed = false
    let steps = 0
    while (true) {
      signal.throwIfAborted()
      if (await this.recoverNestedReturn(yieldWriter, cycleId, signal)) changed = true
      if (afterSeq !== undefined && (await this.enterBeforeReactions(afterSeq, cycleId, signal))) changed = true
      if (!this.hasAutomaticSteps) return changed ? 'changed' : 'waiting'
      const entry = this.#selected()
      const state = entry?.hasAutomaticSteps ? this.#current(entry.key) : undefined
      if (!entry || !state?.game.active) return changed ? 'changed' : 'waiting'
      // A retry can continue a saved phase without a fresh player-round window.
      if (afterSeq === undefined && (await this.enterBeforeReactions(this.#snapshot!.headSeq, cycleId, signal))) {
        changed = true
        continue
      }
      const owner = 'activity-step:' + state.id + ':' + state.revision
      const leases = new WriterLeaseService(this.worldPath)
      try {
        let limited = false
        const advanced = await executeWorldRound(
          { store: this.#readStore(), leases, address: this.address, owner, signal },
          snapshot => {
            const next = entry.prepareAutomaticStep(snapshot, state, cycleId, steps >= MAX_AUTOMATIC_STEPS)
            limited = next === false
            return next === false ? undefined : next
          },
        )
        if (limited) return 'limit'
        if (!advanced) return changed ? 'changed' : 'waiting'
      } finally {
        leases.close()
      }
      changed = true
      steps++
    }
  }
  /** Preserve the committed parent turn before its next character can advance the scene. */
  async enterBeforeReactions(afterSeq: number, cycleId: string, signal: AbortSignal) {
    if (!this.#selected()?.automaticEntries.length) return false
    const owner = cycleId + ':nested-entry:' + this.#snapshot!.headSeq
    const leases = new WriterLeaseService(this.worldPath)
    try {
      const entered = await executeWorldRound(
        { store: this.#readStore(), leases, address: this.address, owner, signal },
        snapshot => this.prepareAutomaticEntry(snapshot, afterSeq, cycleId),
      )
      return entered !== undefined
    } finally {
      leases.close()
    }
  }
  prepareAutomaticEntry(snapshot: WorldRoundSnapshot, afterSeq: number, cycleId: string) {
    for (const [key, state] of activityProgress(snapshot.events)) {
      const entry = this.#entries.get(key)
      if (!state.game.active || !entry) continue
      const matches = entry.matchingAutomaticEntries(state, snapshot.events, afterSeq)
      if (!matches.length) continue
      const world = activityWorldFromEvents(
        this.scenes,
        this.address,
        snapshot.head.headSeq,
        snapshot.events,
        snapshot.manifest,
      )
      for (const match of matches) {
        const prepared = entry.prepareAutomaticEntry(world, state, cycleId, match)
        if (prepared) return prepared
      }
    }
    return undefined
  }
  /** A character's publication or native operation can finish a child outside a host player command. */
  prepareNestedReturn(snapshot: WorldRoundSnapshot, cycleId?: string) {
    const pending = pendingActivityReturn(activityProgress(snapshot.events))
    if (!pending) return undefined
    const parent = this.#entries.get(pending[0])
    if (!parent) throw new TypeError('父活动不可用：' + pending[0])
    const world = activityWorldFromEvents(
      this.scenes,
      this.address,
      snapshot.head.headSeq,
      snapshot.events,
      snapshot.manifest,
    )
    const parentState = pending[1]
    const actionId = 'nested-return:' + parentState.id + ':' + parentState.revision
    const events = parent.nestedReturn(world, parentState, actionId)
    if (cycleId !== undefined) {
      const returned = events[0]!
      events[0] = {
        ...returned,
        data: { ...(returned.data as WorldJsonObject), source: { kind: 'cycle', cycleId } },
      }
    }
    return { events, authority: { source: 'nested-activity-return', activityKey: parent.key } }
  }
  /** Resume after a committed child ending, either within its cycle or when recovering the world. */
  async recoverNestedReturn(yieldWriter: () => Promise<void>, cycleId?: string, signal = this.signal) {
    if (!this.hasNestedActivities) return undefined
    const pending = pendingActivityReturn(activityProgress(this.#events()))
    if (!pending) return undefined
    await yieldWriter()
    const owner = 'nested-return:' + pending[1].id + ':' + pending[1].revision
    const leases = new WriterLeaseService(this.worldPath)
    try {
      return await executeWorldRound(
        { store: this.#readStore(), leases, address: this.address, owner, signal },
        snapshot => this.prepareNestedReturn(snapshot, cycleId),
      )
    } finally {
      leases.close()
    }
  }
  prepareReceiptPoint(key: string, ...args: Parameters<ActivityRuntime['prepareReceiptPoint']>) {
    const entry = this.#selected(args[0].events)
    if (!entry || entry.key !== key) throw new TypeError('EXTERNAL_RECEIPT_ACTIVITY_NOT_FOREGROUND')
    return entry.prepareReceiptPoint(...args)
  }
  setActionResolver(resolve: NonNullable<ActivityRuntime['resolveAction']>): void {
    for (const activity of this.#entries.values()) activity.resolveAction = resolve
  }
  debugStates(events: readonly RulebookEvent[]): WorldJsonObject[] {
    return [...this.#entries.entries()].map(([activityKey, entry]) => ({
      activityKey,
      state: structuredClone(entry.state(events)) ?? null,
    }))
  }
  /**
   * Menus lend a world to check the fixed party. Even a stale loan must be refreshed for that check.
   * A bare request lookup needs identity and quick controls only. Starting always validates the current scene.
   */
  view(actorId: string, world?: ActivityWorld) {
    const entry = this.#selected()
    return entry?.view(actorId, {
      state: structuredClone(this.#selection!.states.get(entry.key)),
      checkFixedParty: world !== undefined,
      ...(world && world.headSeq === this.#snapshot?.headSeq ? { world } : {}),
    })
  }
  /**
   * Every activity's view from one committed prefix. While one runs in the foreground the others' start choices
   * are hidden everywhere, so their conditions are not evaluated; otherwise they share one world snapshot.
   */
  views(actorId: string, sharedWorld?: ActivityWorld): WorldJsonObject[] {
    const events = this.#events()
    const selected = this.#selected(events)
    const states = this.#selection!.states
    const foreground = selected !== undefined && states.get(selected.key)?.game.active === true
    let world = sharedWorld?.headSeq === this.#snapshot?.headSeq ? sharedWorld : undefined
    return [...this.#entries.values()].map(entry => ({
      ...entry.view(actorId, {
        // Hooks may touch what they are given; the cached prefix stays untouched.
        state: structuredClone(states.get(entry.key)),
        foreground,
        checkFixedParty: sharedWorld !== undefined,
        readWorld: () => (world ??= readActivityWorld(this.worldPath, this.address)),
      }),
      ...(states.get(entry.key)?.participants.includes(actorId) && waitingForLiveChild(states.get(entry.key)!, states)
        ? { waitingForChild: true }
        : {}),
    }))
  }
  /** After a player round, lend only eligible candidates to the selection mechanism and start at most one.
   * Random draws stay in the existing round record. Returns whether a start was committed. */
  async autoStart(): Promise<boolean> {
    const met = this.autoStartCandidates()
    return met.length ? this.startChosen(met) : false
  }
  /** The activities whose author conditions all hold now. A failing hook throws after recording its evaluation. */
  autoStartCandidates(snapshot?: ActivityWorld, onWarning?: (error: Error) => void): readonly AutoStartCandidate[] {
    this.#preparedAutoStart = undefined
    const { evaluations, met, error } = this.#evaluateAutoStart(snapshot)
    this.#lastAutoStart = evaluations
    if (error) {
      if (!onWarning) throw error
      onWarning(error)
    }
    return met
  }
  /** The activity mechanism's own choice among these. */
  async startChosen(met: readonly AutoStartCandidate[]): Promise<boolean> {
    return this.startAuto(this.chooseAutoStart(met))
  }
  chooseAutoStart(met: readonly AutoStartCandidate[]): AutoStartCandidate {
    let active = true
    let key: string | undefined
    try {
      key = this.mechanism.chooseAutoStart(
        met.map(candidate => ({ key: candidate.key, conditions: candidate.conditions })),
        () => {
          if (!active) throw new Error('Activity random capability has ended')
          return this.drawRandom()
        },
      )
    } finally {
      active = false
    }
    const chosen = met.find(candidate => candidate.key === key)
    if (!chosen) throw new TypeError('自动开始选择了条件未满足的活动')
    return chosen
  }
  prepareAutoStart(chosen: AutoStartCandidate, snapshot: ActivityWorld, cycleId: string) {
    try {
      const effects = chosen.entry.prepareAutoStart(snapshot, chosen.parameters, cycleId, {
        ...(chosen.notice === undefined ? {} : { notice: chosen.notice }),
        ...(chosen.sceneNotice === undefined ? {} : { sceneNotice: chosen.sceneNotice }),
      })
      this.#preparedAutoStart = {
        key: chosen.key,
        actionId: cycleId + ':activity:' + chosen.key,
        afterSeq: snapshot.headSeq,
      }
      return effects
    } catch (error) {
      if (this.isCoreError(error) || isPluginFault(error)) throw error
      throw new PluginFaultError(this.ownerId, 'initialize', true)
    }
  }
  async startAuto(chosen: AutoStartCandidate): Promise<boolean> {
    const store = new WorldStore(this.worldPath)
    let headSeq: number
    try {
      headSeq = store.head(this.address).headSeq
    } finally {
      store.close()
    }
    // Derived from the committed prefix, so a repeated check of the same round cannot start twice.
    const started = await chosen.entry.apply(
      {
        activityKey: chosen.key,
        activityId: null,
        revision: 0,
        operation: 'start',
        parameters: chosen.parameters,
        requestId: 'auto-start:' + chosen.key + ':' + headSeq,
      },
      {
        ...(chosen.notice === undefined ? {} : { notice: chosen.notice }),
        ...(chosen.sceneNotice === undefined ? {} : { sceneNotice: chosen.sceneNotice }),
      },
    )
    this.#lastAutoStart = this.#lastAutoStart.map(item =>
      item.activityKey === chosen.key ? { ...item, started } : item,
    )
    return started
  }
  #lastAutoStart: readonly AutoStartEvaluation[] = []
  #preparedAutoStart: { readonly key: string; readonly actionId: string; readonly afterSeq: number } | undefined
  /** Each autoStart activity's checks from the most recent round's autoStart(). */
  lastAutoStart(): readonly AutoStartEvaluation[] {
    const prepared = this.#preparedAutoStart
    if (
      prepared &&
      this.#readStore()
        .readEventsRange(this.address, prepared.afterSeq, this.#readStore().head(this.address).headSeq, [
          'activity.updated',
        ])
        .some(event => {
          const data = event.data as WorldJsonObject
          return (
            event.eventType === 'activity.updated' && data.actionId === prepared.actionId && data.operation === 'start'
          )
        })
    ) {
      this.#lastAutoStart = this.#lastAutoStart.map(item =>
        item.activityKey === prepared.key ? { ...item, started: true } : item,
      )
      this.#preparedAutoStart = undefined
    }
    return this.#lastAutoStart
  }
  /** The author's activity declarations, read from the already loaded scripts. */
  definitions(): readonly ActivityDefinitionView[] {
    return [...this.#entries].map(([activityKey, entry]) => ({
      activityKey,
      title: entry.title,
      opening: entry.opening,
      npcIds: [...entry.npcIds],
      participantSelection: entry.participantSelection && structuredClone(entry.participantSelection),
      hasAutoStart: entry.hasAutoStart,
      operations: entry.operationLabels,
    }))
  }
  /** Read-only: the same checks against the committed state now; starts nothing and reports hook errors per item. */
  evaluateAutoStart(): readonly AutoStartEvaluation[] {
    return this.#evaluateAutoStart().evaluations
  }
  /** Script and validation errors stay with their item; storage faults still throw. */
  #evaluateAutoStart(snapshot?: ActivityWorld) {
    const entries = [...this.#entries].filter(([, entry]) => entry.hasAutoStart)
    const evaluations: AutoStartEvaluation[] = [],
      met: AutoStartCandidate[] = []
    let error: Error | undefined
    // A running foreground activity skips every start check, as rounds always have.
    const running = snapshot
      ? [...activityProgress(snapshot.events).values()].some(state => state.game.active)
      : this.current()?.game.active === true
    const skipped = entries.length === 0 || running
    const world = skipped ? undefined : (snapshot ?? readActivityWorld(this.worldPath, this.address))
    for (const [key, entry] of entries) {
      const item = { activityKey: key, title: entry.title, started: false }
      if (!world) {
        evaluations.push({ ...item, checks: null, skipped: 'running' })
        continue
      }
      try {
        const candidate = entry.autoStartCandidate(world)
        // Eligibility gates must not change the author's condition count or take part in the tie-break.
        if (candidate?.met && entry.fixedPartyAbsent(world)) {
          evaluations.push({ ...item, checks: [...candidate.checks, { label: '固定参与者同场', met: false }] })
          continue
        }
        if (candidate) evaluations.push({ ...item, checks: candidate.checks })
        else {
          const state = entry.state(world.events)
          const skipped = state?.game.active ? 'running' : state?.suspendedTurn !== undefined ? 'paused' : 'none'
          evaluations.push({ ...item, checks: null, skipped })
        }
        if (candidate?.met) met.push({ key, entry, ...candidate })
      } catch (cause: unknown) {
        if (this.isCoreError(cause)) throw cause
        if (!(cause instanceof TypeError) && !(cause instanceof RangeError) && !isPluginFault(cause)) throw cause
        error ??= cause
        evaluations.push({ ...item, checks: null, error: cause.message })
      }
    }
    return { evaluations, met, error }
  }
  #entry(request: ActivityRequest) {
    const entry =
      request.activityKey !== undefined
        ? this.#entries.get(request.activityKey)
        : request.activityId !== null
          ? [...this.#entries.values()].find(value => value.current()?.id === request.activityId)
          : this.#entries.size === 1
            ? this.#entries.values().next().value
            : undefined
    if (!entry) throw new TypeError('请选择已声明的活动')
    return entry
  }
  isQuickReplay(store: WorldStore, request: ActivityRequest) {
    return request.activityId === null && this.#entry(request).isQuickReplay(store, request)
  }
  async apply(request: ActivityRequest, onQuickStart?: () => void): Promise<boolean> {
    return this.#entry(request).apply(request, undefined, false, onQuickStart)
  }
  async escape(): Promise<void> {
    await this.#selected()?.escape()
  }
  async speak(...args: Parameters<ActivityRuntime['speak']>) {
    const entry = this.#selected()
    if (!entry) throw new TypeError('没有运行中的活动')
    return entry.speak(...args)
  }
  async worldAction(...args: Parameters<ActivityRuntime['worldAction']>) {
    const entry = this.#selected()
    if (!entry) throw new TypeError('没有运行中的活动')
    return entry.worldAction(...args)
  }
  projectContext(...args: Parameters<ActivityRuntime['projectContext']>) {
    return this.#selected()?.projectContext(...args) ?? args[0]
  }
  validateDecision(...args: Parameters<ActivityRuntime['validateDecision']>): void {
    this.#selected()?.validateDecision(...args)
  }
  simulate(...args: Parameters<ActivityRuntime['simulate']>) {
    return this.#selected()?.simulate(...args)
  }
  filterAffordances(...args: Parameters<ActivityRuntime['filterAffordances']>) {
    return this.#selected()?.filterAffordances(...args) ?? [...args[0]]
  }
  schedule() {
    return this.#selected()?.schedule()
  }
  outcome(...args: Parameters<ActivityRuntime['outcome']>) {
    return this.#selected()?.outcome(...args)
  }
  executionResult = (...args: Parameters<typeof characterExecutionResult>) =>
    this.#selected()?.executionResult(...args) ?? characterExecutionResult(...args)
  rulebooks(external?: RulebookResolver, includeGameplay = true, ordinary?: RulebookResolver): RulebookRegistry {
    // A running activity binds gameplay with its own policy. Outside it use the ordinary gameplay resolver.
    const base = ordinary ?? external ?? this.coreRules.resolve('builtin:speak-move', 2, 'activities', this.address)
    const resolverFor = (events: readonly RulebookEvent[]) => {
      const entry = this.#selected(events)
      return entry?.state(events)?.game.active
        ? entry.rulebooks(external, includeGameplay).resolve('builtin:speak-move', 2, 'activities', this.address)
        : base
    }
    const resolver: RulebookResolver = {
      affordances: context => resolverFor(context.events).affordances(context),
      resolve: context => {
        const parameters = context.action.parameters as WorldJsonObject
        const definition = parameters.definitionRef as WorldJsonObject | undefined
        if (
          typeof definition?.id === 'string' &&
          isActivityControl(definition.id, parameters.bindingId) &&
          !this.#selected(context.events)?.state(context.events)?.game.active
        )
          throw new TypeError('没有运行中的活动，旧操作已失效')
        return resolverFor(context.events).resolve(context)
      },
    }
    const registry = new RulebookRegistry()
    registry.register('builtin:speak-move', 2, resolver)
    return registry
  }
}
