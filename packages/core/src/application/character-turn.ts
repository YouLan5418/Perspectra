import {
  observeTest,
  testBoundaries,
  testWrite,
  type DecisionOrigin,
  type TestBoundaries,
} from './experiment-boundaries.ts'
import { combineExecutionSignals } from '../runtime/instance-scope.ts'
import { keys, turnProposal, refusals, queryStep, type Receipt, type TurnQuery as BaseQuery } from './turn-proposal.ts'
import { assertObservationSources } from './deferred-work.ts'
import { branchScope } from '../store/world-store.ts'
import { reserveOrder } from './logical-order.ts'
import { sceneAccess } from './scene-access.ts'
import { mindContext, retirement } from './mind-policy.ts'
import { commitMindPolicy, beforeObservation, hasDueEffects, settleDueEffects } from './world-round-execution.ts'
import { characterActionEffects } from './character-action-effects.ts'
import { recordExecutionModelObservation } from './execution-observation.ts'
import type {
  CharacterLoopActivation,
  CharacterLoopInstance,
  CharacterLoopPreparation,
  CharacterLoopSubmission,
  LastDecisionOutcome,
} from '@perspectra/sdk'
import { characterVisibleItems } from './character-visible-items.ts'
import { canActivateCharacter } from './runtime-availability.ts'
import { randomUUID } from 'node:crypto'
import {
  hashWorldJson,
  brandId,
  canonicalizeWorldJson,
  deterministicId,
  parseExpressionSegments,
  resolutionAuthority,
  type CharacterId,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  currentCharacterLifecycle,
  worldFactIndex,
  type CompiledWorldManifest,
  type RulebookRegistry,
  type RulebookResolution,
  type RulebookResolutionContext,
  type RulebookEvent,
} from '@perspectra/core/kernel'
import {
  CognitionProjectionRebuilder,
  CharacterViewBuilder,
  CharacterRuntimeAvailabilityService,
  WorldStore,
  WriterLeaseService,
} from '@perspectra/core/store'
import { SceneDecisionService } from './scene-decision.ts'
import { statusOnly, type ExecutionResult } from './execution-facts.ts'

export type TurnQueryResult = Awaited<ReturnType<BaseQuery['read']>> & {
  readonly physicalProof?: {
    readonly kind: 'visible-container' | 'known-component'
    readonly targetKind: 'entity' | 'location'
    readonly targetId: string
    readonly asOfWorldSeq: number
  }
}

export interface TurnQuery extends BaseQuery {
  readonly trust?: 'authorized-sources' | 'core-physical'
  read(input: Parameters<BaseQuery['read']>[0]): Promise<TurnQueryResult>
}

/** A returned payload failed format validation, rather than a transport failure. */
export class InvalidCharacterOutputError extends TypeError {}
export class CharacterPresetError extends Error {}
export class CharacterLoopError extends Error {}

export interface CharacterTurnRequest {
  /** Host diagnostic correlation only; not included in model-visible context. */
  readonly decisionId?: string
  readonly context: WorldJsonObject
  readonly continuation: boolean
  readonly canPerform?: boolean
  /** A separate conversation opportunity, outside any scripted activity turn. */
  readonly expressionOnly?: boolean
  readonly result?: WorldJsonObject
  readonly canContinueAfterPublish?: boolean
  readonly afterPublication?: boolean
  readonly canExpressBeforeAction?: boolean
}

/** Optional experiment observation; never becomes part of the Character request or World Event. */
export interface CharacterTurnResult {
  readonly mindOpsCommitted?: number
  readonly status: 'published' | 'abstained' | 'budget_exhausted' | 'interrupted' | 'inactive' | 'stale' | 'failed'
  readonly calls: number
  readonly controlledCommitted: boolean
  readonly publicationCommitted: boolean
  readonly lastDecision?: LastDecisionOutcome
  /** Last prefix actually read by the model; scheduling must not consume later observations. */
  readonly asOfWorldSeq?: number
  readonly performResult?: WorldJsonObject
  readonly failure?: 'provider_failed' | 'invalid_output' | 'preset_failed'
}

const activeCharacters = new WeakMap<object, Set<CharacterId>>()

class ActivationStopped extends Error {
  constructor(readonly status: 'stale' | 'inactive' | 'budget_exhausted') {
    super(status)
  }
}

function object(value: unknown): WorldJsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('expected object')
  return value as WorldJsonObject
}

const privateAudienceHint =
  '这句话只对你说。若你决定回应，受众由你选择。想只让对方听到，将 scope 设为 private 或 direct，并把对方放进 addresseeIds。省略 scope 且不填 addresseeIds 时，你的回应全场可闻。同一次表达的所有片段共用一个受众，叙述里写“压低声音”不会改变实际受众。'

/** Marks speech addressed only to this character, so the reply audience is a conscious choice; never chooses it. */
function withAudienceHints(
  stimulus: readonly WorldJsonObject[],
  characterId: CharacterId,
  compact: boolean,
): WorldJsonObject[] {
  const asObject = (value: WorldJsonValue | undefined): WorldJsonObject | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as WorldJsonObject) : undefined
  return stimulus.map(item => {
    const speech = asObject(asObject(item.content)?.speech)
    if (speech === undefined) return item
    const addressed =
      (speech.scope === 'private' || speech.scope === 'direct') &&
      speech.characterId !== characterId &&
      Array.isArray(speech.addresseeIds) &&
      speech.addresseeIds.includes(characterId)
    if (!addressed) return item
    return {
      ...item,
      audienceHint: compact
        ? '这句话只对你说。回应受众自选。私下回复用 direct/private 并填 addresseeIds。两项都省略会公开，写低声无效。'
        : privateAudienceHint,
    }
  })
}

interface RunOptions {
  readonly signal?: AbortSignal
  readonly maxCalls?: 1 | 2 | 3
  /** Strict decision-call ceiling, including result-aware follow-ups. */
  readonly maxModelCalls?: number
  /** An aside during an activity can publish or abstain while the scripted choice stays open. */
  readonly expressionOnly?: boolean
  /** Stronger idle mode: no controlled operations, even sceneConversation choices. */
  readonly publicationOnly?: boolean
  readonly beforeModelCall?: () => void
  readonly onCommitted?: (asOfWorldSeq: number, headSeq: number) => void
  readonly onProgress?: (
    value: Pick<
      CharacterTurnResult,
      'calls' | 'controlledCommitted' | 'publicationCommitted' | 'performResult' | 'lastDecision'
    >,
  ) => void
  /** Focus one committed observation from this actor's own view, even outside the recent window. */
  readonly focusObservationSeq?: number
  readonly stimulusSeqs?: readonly number[]
  readonly stimulus?: readonly WorldJsonObject[]
  readonly continuationOf?: {
    readonly actionId: string
    readonly afterSeq?: number
    readonly action: { readonly actionType: string; readonly parameters: WorldJsonValue }
  }
}

interface DecisionHistory {
  settle(receipts: readonly WorldJsonObject[], invalidate: boolean, submitted?: unknown): void
}

export interface DecisionInvocation {
  readonly history: DecisionHistory | undefined
  readonly asOfWorldSeq: number
  readonly request: CharacterTurnRequest
  readonly signal: AbortSignal
  readonly reserveFormatRetry: (reason?: 'protocol') => boolean
  readonly beforeModelCall: () => void
  readonly checkPrepared: () => void
  /** Private equality token, never part of the model request. */
  readonly authorizedView: string | undefined
  readonly onActivityScript?: () => void
}

type Terminal = Pick<Parameters<NonNullable<TestBoundaries['decisionSettled']>>[0], 'status' | 'reason'>
type Action = { actionType: string; parameters: WorldJsonValue }
type Write = { action: Action } | { change: ReturnType<typeof retirement> }
type Proposal = ReturnType<typeof turnProposal>

interface Activation {
  readonly characterId: CharacterId
  readonly ownerId: string
  readonly options: RunOptions
  readonly control: TestBoundaries | undefined
  readonly signal: AbortSignal
  readonly budget: TurnBudget
  order?: ReturnType<typeof reserveOrder>
  readonly history: DecisionHistory | undefined
  pendingDecision?: { origin: DecisionOrigin; receipts?: Receipt[]; submitted?: unknown }
  attempt: number
  decisionId: string | null
  asOfWorldSeq?: number
  mindOpsCommitted: number
  controlledAttempts: number
  publicationCommitted: boolean
  performResult?: WorldJsonObject
  lastDecision?: LastDecisionOutcome
  publicationFailure?: WorldJsonObject | undefined
  previousReceipts?: readonly WorldJsonObject[] | undefined
  physicalReadSeq?: number
  checkContinuation?: (() => boolean) | undefined
  modelFailure?: CharacterTurnResult['failure']
}

interface PreparedActivation {
  readonly request: CharacterTurnRequest
  readonly attemptId: number
  readonly prefix: ReturnType<WorldStore['head']>
  readonly history: readonly StoredWorldEvent[]
  readonly observerIds: readonly CharacterId[]
  readonly rules: ReturnType<RulebookRegistry['resolve']>
  readonly policies: ReturnType<typeof mindContext>
  readonly conversationChoices: readonly WorldJsonObject[]
  readonly batchEnabled: boolean
  readonly remainingActions: number
  readonly authorizedView: string | undefined
  readonly local: ReturnType<typeof sceneAccess>
  readonly isCurrent: () => boolean
  readonly checkPrepared: () => void
  readonly stillAuthorized: (physicalReadSeq?: number) => boolean
}

interface Submission {
  readonly origin: DecisionOrigin
  readonly decision: WorldJsonObject
  readonly batch: boolean
  readonly proposal: Proposal
  readonly receipts: Receipt[]
  readonly canObserveResult: boolean
  readonly priorMind: number
  readonly priorAttempts: number
  readonly record: (receipt: Receipt) => void
  ownPrefix?: number
  rejectedPublication?: WorldJsonObject
  reset: boolean
}

/** Logical reservations are reported separately. Several sends can belong to one decision. */
class TurnBudget {
  #calls = 0
  #sends = 0
  #readSteps = 0

  constructor(
    readonly maxModelCalls: number,
    readonly maxReadSteps: number,
  ) {}

  get calls() {
    return this.#calls
  }
  get spent() {
    return Math.max(this.#calls, this.#sends)
  }
  get exhausted() {
    return this.spent >= this.maxModelCalls
  }
  get remainingReads() {
    return this.maxReadSteps - this.#readSteps
  }

  reserveCall(allow?: () => boolean) {
    if (this.exhausted || allow?.() === false) return false
    this.#calls++
    return true
  }

  beforeSend(checkPrepared: () => void, beforeModelCall?: () => void) {
    checkPrepared()
    // A logical reservation already pays for its first physical send.
    if (this.#sends >= this.maxModelCalls) throw new ActivationStopped('budget_exhausted')
    beforeModelCall?.()
    checkPrepared()
    this.#sends++
  }

  canObserveResult(last: LastDecisionOutcome | undefined, maxCalls = 2) {
    // Recovery has a finite feedback window even without an explicit model ceiling.
    if (this.maxModelCalls === Infinity && last && last.decision !== 'abstain' && last.publicationRejected)
      return this.spent < maxCalls
    return !this.exhausted
  }

  reserveRead() {
    if (this.remainingReads <= 0 || this.exhausted) return false
    this.#readSteps++
    return true
  }
}

/** One isolated activation, not a scheduler.
 * Uses the existing Rulebook, atomic WorldStore commit, scene audiences and character observations.
 * Intermediate model work is ephemeral; a committed operation is never rolled back for a failed reply.
 */
export class CharacterTurn {
  readonly #current: ReturnType<WorldStore['runtimeGuard']>
  readonly #manifest: CompiledWorldManifest
  readonly #manifestHash
  readonly #scene: SceneDecisionService
  readonly #view: CharacterViewBuilder

  constructor(
    private readonly options: {
      readonly batchEnabled?: (characterId: CharacterId) => boolean
      readonly lastMoveConflicts?: ReadonlyMap<CharacterId, readonly number[]>
      readonly queries?: ReadonlyMap<string, TurnQuery>
      readonly maxReadSteps?: number
      /** Capture the exact authorized prefix outside the model payload. */
      readonly createDecisionHistory?: () => DecisionHistory
      readonly onReceipts?: (signal: AbortSignal, receipts: readonly WorldJsonObject[], invalidate: boolean) => void
      readonly instanceSignal?: AbortSignal
      readonly loop: CharacterLoopInstance & { readonly directSubmissionSource?: 'actor_tree' }
      readonly onLoopFailure?: (characterId: CharacterId, error: unknown) => void
      readonly address: WorldAddress
      readonly store: WorldStore
      readonly leases: WriterLeaseService
      readonly availability: CharacterRuntimeAvailabilityService
      readonly rulebooks: RulebookRegistry
      readonly decide: (invocation: DecisionInvocation) => Promise<unknown>
      /** Preserve a failure from a Host-owned dependency while the decision account is active. */
      readonly propagateDecisionError?: (error: unknown) => boolean
      readonly projectContext?: (context: WorldJsonObject, canPerform: boolean) => WorldJsonObject
      /** Core-bound native gameplay projection, also included in decision freshness checks. */
      readonly projectGameplayContext?: (events: readonly RulebookEvent[], actorId: CharacterId) => WorldJsonObject
      /** Optional host executor. No SQLite transaction is open while it awaits external work. */
      readonly resolveAction?: (
        context: RulebookResolutionContext,
        signal: AbortSignal,
        resolve: () => RulebookResolution,
      ) => Promise<RulebookResolution>
      readonly validateDecision?: (decision: WorldJsonObject, request: CharacterTurnRequest) => void
      readonly executionResult?: ExecutionResult
      readonly executionInstruction?: (publicationFailed: boolean, canPerform: boolean) => string
      readonly onTrace?: (
        kind: 'action' | 'turn',
        characterId: string,
        decisionId: string | null,
        data: WorldJsonObject,
      ) => void
      /** Host projection runs after the complete action transaction, never on model output. */
      readonly onCommitted?: () => Promise<void>
      readonly onActionFailure?: () => void
      /** With Core, preserve the authorized tail after its successfully archived prefix. */
      readonly shortTermAfterSeq?: (characterId: CharacterId) => number | undefined
      /** Keep unreported evidence even when a burst exceeds the ordinary recent window. */
      readonly appendAfterSeq?: (characterId: CharacterId) => number | undefined
      readonly publicationCharacters?: number
      readonly activationTimeoutMs?: number
      readonly recentObservations?: number
      readonly recentSelfObservations?: number
      /** Only the ordinary, locally adjudicated path permits reusing an unchanged authorized view. */
      readonly allowUnrelatedCommits?: boolean
      /** Supplied only when the Host can bound the resolver's dependencies to the scene. */
      readonly localItemOffer?: (bindingId: string, definitionId: string) => boolean
      /** Experimental, bounded extra decision after the first pre-action publication. */
      readonly continueAfterPublish?: boolean
      readonly beforeActionExpression?: boolean
    },
  ) {
    if (
      options.activationTimeoutMs !== undefined &&
      (!Number.isSafeInteger(options.activationTimeoutMs) ||
        options.activationTimeoutMs < 1000 ||
        options.activationTimeoutMs > 600000)
    )
      throw new RangeError('invalid activation timeout')
    if (options.maxReadSteps !== undefined && (!Number.isSafeInteger(options.maxReadSteps) || options.maxReadSteps < 0))
      throw new RangeError('invalid read step limit')
    for (const name of options.queries?.keys() ?? [])
      if (
        !/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(name) ||
        ['express', 'move', 'interact', 'retire_habit'].includes(name)
      )
        throw new TypeError('invalid query name')
    parseExpressionSegments([{ type: 'speech', text: 'x' }], options.publicationCharacters ?? 2000)
    const stored = options.store.readManifest(options.address)
    if (stored === undefined || (stored.manifest as WorldJsonObject).schemaVersion !== 10) {
      throw new TypeError('a single-turn activation requires an activated v10 world')
    }
    this.#current = options.store.runtimeGuard(options.address, options.instanceSignal)
    this.#manifest = stored.manifest as CompiledWorldManifest
    this.#manifestHash = stored.manifestHash
    this.#scene = new SceneDecisionService(options.store, options.availability)
    this.#view = new CharacterViewBuilder(options.store)
  }

  // Keep the authoritative log intact. Feedback and inventory projections also
  // inspect transfers inside observations, including on result continuations.
  #authorizedHistory(history: readonly StoredWorldEvent[]) {
    const revoked = this.options.store.revokedSources(this.options.address)
    return revoked.size ? history.filter(event => !revoked.has(event.seq)) : history
  }

  #ruleContext(characterId: CharacterId, history: readonly StoredWorldEvent[], asOfWorldSeq: number) {
    return {
      manifest: this.#manifest,
      manifestHash: this.#manifestHash,
      events: history,
      characterId,
      asOfWorldSeq,
      publicationCharacters: this.options.publicationCharacters ?? 2000,
      resolutionAuthority: resolutionAuthority('agent', 'standard'),
    }
  }

  #visibleState(
    characterId: CharacterId,
    asOfWorldSeq: number,
    canPerform: boolean,
    prepared?: {
      readonly history: readonly StoredWorldEvent[]
      readonly view: ReturnType<CharacterViewBuilder['readFieldsFromEvents']>
    },
  ) {
    const history = prepared?.history ?? this.options.store.readEventPrefix(this.options.address, asOfWorldSeq)
    const { asOfWorldSeq: _viewSeq, ...view } =
      prepared?.view ?? this.#view.readFieldsFromEvents(this.options.address, characterId, asOfWorldSeq, history)
    const fields = new CognitionProjectionRebuilder(this.options.store).characterFields(
      this.options.address,
      characterId,
      asOfWorldSeq,
    )
    const { asOfWorldSeq: _cognitionSeq, ...cognition } = fields
    const scene = this.#scene.decideFromEvents(this.options.address, characterId, history, asOfWorldSeq)
    const rules = this.options.rulebooks.resolve(
      this.#manifest.rulebook.rulebookId,
      this.#manifest.rulebook.version,
      'turn-view',
      this.options.address,
    )
    const offered = rules.affordances(this.#ruleContext(characterId, history, asOfWorldSeq))
    const affordances = offered.filter(value => canPerform || value.actionType === 'speak')
    const policies = mindContext(this.options, history, characterId)
    const items = characterVisibleItems(this.#manifest, history, characterId, scene.observerIds)
    const gameplayContext = this.options.projectGameplayContext?.(history, characterId)
    const hash = hashWorldJson('turn-visible-state', {
      logicalTime: this.options.store.logicalTime(this.options.address, asOfWorldSeq),
      view,
      cognition,
      ...policies,
      people: scene.observerIds,
      affordances,
      items,
      gameplayContext: gameplayContext ?? null,
    } as unknown as WorldJsonObject)
    return { hash, fields, scene, items, offered, policies, gameplayContext }
  }

  async run(characterId: CharacterId, options: RunOptions = {}): Promise<CharacterTurnResult> {
    if (!this.#current()) return { status: 'stale', calls: 0, controlledCommitted: false, publicationCommitted: false }
    const scope = this.options.store[branchScope](this.options.address)
    const active = activeCharacters.get(scope) ?? new Set<CharacterId>()
    activeCharacters.set(scope, active)
    if (active.has(characterId)) throw new Error('character turn is busy')
    if (
      !this.#manifest.characters.some(character => character.characterId === characterId) ||
      this.#manifest.playerBindings.some(binding => binding.characterId === characterId)
    ) {
      throw new TypeError('activation requires a declared NPC')
    }
    active.add(characterId)
    const ownerId = `character-turn:${randomUUID()}`
    const control = testBoundaries()
    const lifetime = new AbortController()
    const timeoutMs = this.options.activationTimeoutMs ?? 120_000
    const signal = combineExecutionSignals([
      lifetime.signal,
      control?.timeout(timeoutMs, lifetime.signal) ?? AbortSignal.timeout(timeoutMs),
      ...(options.signal ? [options.signal] : []),
    ])

    const budget = new TurnBudget(options.maxModelCalls ?? Infinity, this.options.maxReadSteps ?? 2)
    const state: Activation = {
      characterId,
      options,
      ownerId,
      control,
      signal,
      budget,
      history: this.options.createDecisionHistory?.(),
      attempt: 0,
      decisionId: null,
      mindOpsCommitted: 0,
      controlledAttempts: 0,
      publicationCommitted: false,
    }
    let exit: Terminal = { status: 'failed' }
    const done = (status: CharacterTurnResult['status']): CharacterTurnResult => {
      const { modelFailure, decisionId, mindOpsCommitted, asOfWorldSeq } = state
      exit = {
        status:
          status === 'failed' && modelFailure === 'invalid_output'
            ? 'invalid_output'
            : status === 'published'
              ? 'answered'
              : status,
        reason: status === 'failed' ? (modelFailure ?? status) : status,
      }
      this.options.onTrace?.('turn', characterId, decisionId, {
        status,
        calls: budget.calls,
        ...(status !== 'failed' || modelFailure === undefined ? {} : { failure: modelFailure }),
      })

      return {
        status,
        ...this.#progress(state),
        ...(mindOpsCommitted ? { mindOpsCommitted } : {}),
        ...(status !== 'failed' || modelFailure === undefined ? {} : { failure: modelFailure }),
        ...(asOfWorldSeq === undefined ? {} : { asOfWorldSeq }),
      }
    }
    let closed = false
    let busy = false
    let pendingOperation: Promise<unknown> | undefined
    let prepared: PreparedActivation | undefined
    const assertLive = () => {
      if (closed) throw new Error('character activation has ended')
      this.#assertLive(state)
    }
    const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
      assertLive()
      if (busy) throw new Error('character activation operation is busy')
      busy = true
      const pending = (async () => {
        try {
          return await work()
        } finally {
          busy = false
        }
      })()
      pendingOperation = pending
      // The host also awaits abandoned work before releasing its store handles.
      void pending.catch(() => undefined)
      return pending
    }
    try {
      assertLive()
      const settlement = beforeObservation({ ...this.options, signal })
      if (settlement) await settlement

      if (options.continuationOf && !this.#resume(state, options.continuationOf)) return done('failed')
      const activation: CharacterLoopActivation = {
        characterId,
        signal,
        maxCalls: options.maxCalls ?? 2,
        maxModelCalls: budget.maxModelCalls,
        continuation: options.continuationOf !== undefined,
        continueAfterPublish:
          this.options.continueAfterPublish === true && !options.expressionOnly && !options.publicationOnly,
        get calls() {
          return budget.spent
        },
        get performResult() {
          return state.performResult === undefined ? undefined : structuredClone(state.performResult)
        },
        prepare: settings => {
          assertLive()
          if (busy) throw new Error('character activation operation is busy')
          prepared = undefined
          prepared = this.#prepare(state, settings)
          return structuredClone(prepared.request)
        },
        decide: reserveFormatRetry =>
          exclusive(async () => {
            if (!prepared) throw new Error('prepare a character request before deciding')
            return this.#decide(state, prepared, reserveFormatRetry)
          }),
        submit: raw =>
          exclusive(async () => {
            if (!prepared) throw new Error('prepare a character request before submitting')
            const current = prepared
            prepared = undefined
            const result = await this.#submit(state, current, raw)
            const pause = control?.afterSubmit()
            if (pause) await pause
            return result
          }),
      }
      const status = await this.options.loop.run(activation)
      if (busy) throw new CharacterLoopError('character loop returned with unfinished work')
      assertLive()
      if (
        !['published', 'abstained', 'budget_exhausted', 'failed'].includes(status) ||
        (status === 'published' && !state.publicationCommitted)
      )
        throw new CharacterLoopError('character loop returned an unsupported or uncommitted result')
      return done(status)
    } catch (error) {
      this.options.onActionFailure?.()
      const classifiedDecisionError =
        error instanceof ActivationStopped ||
        error instanceof CharacterLoopError ||
        error instanceof InvalidCharacterOutputError ||
        error instanceof CharacterPresetError
      if (
        state.modelFailure !== undefined &&
        !classifiedDecisionError &&
        this.options.propagateDecisionError?.(error) === true
      )
        throw error
      // Cancellation may race a failed commit or another core callback. Only the actual
      // cancellation reason may replace such an error; an aborted signal alone proves nothing.
      if (state.modelFailure === undefined && !classifiedDecisionError && error !== signal.reason) throw error
      if (signal.aborted) return done('interrupted')
      if (error instanceof ActivationStopped) return done(error.status)
      if (error instanceof CharacterLoopError) {
        state.modelFailure = undefined
        this.options.onLoopFailure?.(characterId, error.cause ?? error)
        return done('failed')
      }
      if (error instanceof InvalidCharacterOutputError) state.modelFailure = 'invalid_output'
      if (error instanceof CharacterPresetError) state.modelFailure = 'preset_failed'
      // Storage, lease, context and Rulebook faults remain visible to the caller.
      if (state.modelFailure === undefined) throw error
      return { ...done('failed'), failure: state.modelFailure }
    } finally {
      state.order?.release()
      closed = true
      const ended = new Error('character activation has ended')
      try {
        // Abort abandoned work before waiting. Otherwise deliver the committed prefix
        // before the activation's abort listener discards the tool transcript.
        if (busy) {
          lifetime.abort(ended)
          await pendingOperation?.catch(() => undefined)
        }
        this.#settleDecision(state, exit)
      } finally {
        lifetime.abort(ended)
        active.delete(characterId)
        if (active.size === 0) activeCharacters.delete(scope)
      }
    }
  }

  #assertLive({ signal, characterId }: Activation) {
    signal.throwIfAborted()
    if (!this.#current()) throw new ActivationStopped('stale')
    if (
      !canActivateCharacter(
        this.options.availability.get(this.options.address, characterId)?.state,
        this.#manifest.runtimePolicy.npcInitialAvailability,
      )
    )
      throw new ActivationStopped('inactive')
  }

  #order(state: Activation) {
    return (state.order ??= reserveOrder(this.options, state.signal))
  }

  #progress(state: Activation) {
    return {
      calls: state.budget.calls,
      controlledCommitted: state.controlledAttempts > 0,
      publicationCommitted: state.publicationCommitted,
      ...(state.performResult === undefined ? {} : { performResult: state.performResult }),
      ...(state.lastDecision === undefined ? {} : { lastDecision: state.lastDecision }),
    }
  }

  #settleDecision(state: Activation, terminal: Terminal, reset?: boolean) {
    const { pendingDecision, control, signal } = state
    if (!pendingDecision) return
    const { origin, receipts } = pendingDecision
    delete state.pendingDecision
    if (control?.decisionSettled)
      observeTest(control.decisionSettled, { ...origin, ...terminal, submitted: receipts !== undefined })
    // An interrupted prefix is evidence only. Never reuse it as complete tool history.
    state.history?.settle(receipts ?? [], reset ?? true, pendingDecision.submitted)
    if (receipts && (reset !== undefined || receipts.length)) this.options.onReceipts?.(signal, receipts, reset ?? true)
  }

  #resume(state: Activation, priorAction: NonNullable<RunOptions['continuationOf']>) {
    const { characterId } = state
    const prior = this.options.store
      .readEventPrefix(this.options.address)
      .findLast(
        event =>
          event.eventType === 'action.resolved' &&
          event.seq > (priorAction.afterSeq ?? 0) &&
          object(event.data).actionId === priorAction.actionId &&
          object(event.data).actorId === characterId &&
          object(event.data).actionType === priorAction.action.actionType,
      )
    if (prior === undefined) return false
    const resolved = object(prior.data)
    state.performResult = {
      operationId: priorAction.actionId,
      action: priorAction.action,
      status: resolved.accepted === true ? 'accepted' : 'rejected',
      reason: resolved.reason ?? null,
      ...(resolved.rejection === undefined ? {} : { rejection: resolved.rejection }),
      eventRefs: [prior.seq],
    }

    return true
  }

  #prepare(state: Activation, settings: CharacterLoopPreparation): PreparedActivation {
    const {
      characterId,
      options,
      signal,
      ownerId,
      budget,
      mindOpsCommitted,
      controlledAttempts,
      publicationFailure,
      performResult,
    } = state
    this.#settleDecision(state, { status: 'stale', reason: 'superseded' })
    state.modelFailure = undefined
    const { canContinueAfterPublish, afterPublication } = settings
    const remainingActions = Math.max(1, (options.maxCalls ?? 2) - 1) - controlledAttempts
    const mayPerform = settings.canPerform && options.continuationOf === undefined && remainingActions > 0
    const attemptId = state.attempt++
    const prefix = this.options.store.head(this.options.address)
    state.asOfWorldSeq = prefix.headSeq
    const history = this.options.store.readEventPrefix(this.options.address, prefix.headSeq)
    const initialView = this.options.allowUnrelatedCommits
      ? this.#view.readFieldsFromEvents(this.options.address, characterId, prefix.headSeq, history)
      : undefined
    const projection =
      initialView === undefined
        ? undefined
        : this.#visibleState(characterId, prefix.headSeq, mayPerform, { history, view: initialView })
    const viewHash = projection?.hash
    const isCurrent = () => {
      if (!this.#current(prefix)) return false
      const current = this.options.store.head(this.options.address).headSeq
      return (
        current === prefix.headSeq ||
        (viewHash !== undefined && viewHash === this.#visibleState(characterId, current, mayPerform).hash)
      )
    }
    if (currentCharacterLifecycle(history, characterId) !== 'active') throw new ActivationStopped('inactive')
    const rules = this.options.rulebooks.resolve(
      this.#manifest.rulebook.rulebookId,
      this.#manifest.rulebook.version,
      ownerId,
      this.options.address,
    )
    const view =
      initialView ?? this.#view.readFieldsFromEvents(this.options.address, characterId, prefix.headSeq, history)
    const scene =
      projection?.scene ?? this.#scene.decideFromEvents(this.options.address, characterId, history, prefix.headSeq)
    const { store, address } = this.options
    if (state.checkContinuation && !state.checkContinuation()) {
      state.previousReceipts = undefined
      delete state.physicalReadSeq
      state.checkContinuation = undefined
      state.history?.settle([], true)
      this.options.onReceipts?.(signal, [], true)
    }
    const offered = projection?.offered ?? rules.affordances(this.#ruleContext(characterId, history, prefix.headSeq))
    const expressionOnly = options.expressionOnly || options.publicationOnly
    const conversationChoices =
      options.expressionOnly && !options.publicationOnly && mayPerform
        ? offered
            .flatMap(offer => offer.interactions ?? [])
            .filter(choice => {
              const target = object(choice.targetRef)
              return (
                choice.sceneConversation === true &&
                target.kind === 'character' &&
                typeof target.id === 'string' &&
                scene.observerIds.some(id => id === target.id && id !== characterId)
              )
            })
        : []
    const canPerform = !options.publicationOnly && mayPerform && (!expressionOnly || conversationChoices.length > 0)
    const character = this.#manifest.characters.find(value => value.characterId === characterId)!
    const archive = this.options.shortTermAfterSeq?.(characterId)
    const cursor = this.options.appendAfterSeq?.(characterId)
    const afterSeq = archive === undefined || cursor === undefined ? archive : Math.min(archive, cursor)
    const recent = <T extends { sourceSeq: number }>(rows: readonly T[], limit: number) => {
      if (afterSeq !== undefined) return rows.filter(record => record.sourceSeq > afterSeq)
      if (cursor === undefined) return limit ? rows.slice(-limit) : []
      return rows.filter((row, index) => index >= rows.length - limit || row.sourceSeq > cursor)
    }
    // An accepted speech of one's own already appears in selfObservations; the actor's copy of its action
    // result would repeat the same words and crowd others' events out of the recent window.
    const ordered = view.observations
      .filter(record => {
        const value = record.value as { content?: { actorId?: unknown; actionType?: unknown; status?: unknown } }
        const content = value?.content
        return !(content?.actorId === characterId && content.actionType === 'speak' && content.status === 'accepted')
      })
      .toSorted((left, right) => left.sourceSeq - right.sourceSeq)
    const recentObservations = recent(ordered, this.options.recentObservations ?? 16)
    const focused =
      options.focusObservationSeq === undefined
        ? undefined
        : view.observations.find(record => record.sourceSeq === options.focusObservationSeq)
    if (options.focusObservationSeq !== undefined && !focused) throw new ActivationStopped('stale')
    // Bind scheduler values back to this actor's live grant, including passive
    // notices outside the recent window. Direct callers may omit the sequence.
    for (const [index, stimulus] of (options.stimulus ?? []).entries()) {
      const { sourceSeq, ...value } = stimulus
      const seq = options.stimulusSeqs?.[index] ?? sourceSeq
      const hash = hashWorldJson('turn-stimulus', value)
      if (
        !view.observations.some(
          row => (seq === undefined || seq === row.sourceSeq) && hashWorldJson('turn-stimulus', row.value) === hash,
        )
      )
        throw new ActivationStopped('stale')
    }
    const authorizedHistory = this.#authorizedHistory(history)
    const recentSelfObservations = recent(view.selfObservations, this.options.recentSelfObservations ?? 8)
    // Do not copy scene member records or other characters' anchors into a model request.
    let context: WorldJsonObject = {
      publicationCharacters: this.options.publicationCharacters ?? 2000,
      character: { ...character, locationId: view.locationId },
      stimulus: withAudienceHints(
        focused
          ? [{ ...(focused.value as WorldJsonObject), sourceSeq: focused.sourceSeq }]
          : (options.stimulus ?? []).map((item, index) => {
              // The scheduler sequence was checked against this actor's grant above. Keep it
              // through preset processing so the frozen renderer can refer to the exact event.
              const seq = this.options.appendAfterSeq && options.stimulusSeqs?.[index]
              return seq === undefined ? item : { ...item, sourceSeq: seq }
            }),
        characterId,
        !!this.options.appendAfterSeq,
      ),
      ...(focused ? { focusObservationSeq: focused.sourceSeq } : {}),
      cognition:
        projection?.fields ??
        new CognitionProjectionRebuilder(this.options.store).characterFields(
          this.options.address,
          characterId,
          prefix.headSeq,
        ),
      scene: {
        locationId: view.locationId,
        name:
          this.#manifest.locations.find(location => location.locationId === view.locationId)?.name ??
          view.locationId ??
          '当前位置',
        people: scene.observerIds.map(id => ({
          characterId: id,
          name: this.#manifest.characters.find(value => value.characterId === id)?.name ?? id,
        })),
      },
      observations: recentObservations.map(record => {
        const value = object(record.value)
        if (value.content === null || typeof value.content !== 'object' || Array.isArray(value.content)) return record
        const content = object(value.content)
        if (typeof content.reason !== 'string') return record
        const { reason, ...rest } = content
        const feedback = (this.options.executionResult ?? statusOnly)({
          manifest: this.#manifest,
          events: authorizedHistory,
          actorId: characterId,
          action: { actionType: String(content.actionType), parameters: {} },
          status: String(content.status),
          reason,
        })
        return {
          ...record,
          value: {
            ...value,
            content: {
              ...rest,
              ...(feedback.description === undefined ? {} : { resultDescription: feedback.description }),
            },
          },
        }
      }),
      selfObservations: recentSelfObservations,
      claims: view.claims,
      goals: view.goals,
      items: projection?.items ?? characterVisibleItems(this.#manifest, history, characterId, scene.observerIds),
      affordances: (expressionOnly
        ? [
            ...offered.filter(value => value.actionType === 'speak'),
            ...(conversationChoices.length ? [{ actionType: 'interact', interactions: conversationChoices }] : []),
          ]
        : offered.filter(value => canPerform || value.actionType === 'speak')
      ).map(value => ({
        actionType: value.actionType,
        ...(!('destinations' in value) || value.destinations === undefined ? {} : { destinations: value.destinations }),
        ...(value.interactions === undefined ? {} : { interactions: value.interactions }),
      })),
    }
    context = this.options.projectContext?.(context, canPerform) ?? context
    if (this.options.projectGameplayContext)
      context = {
        ...context,
        ...(projection?.gameplayContext ?? this.options.projectGameplayContext(history, characterId)),
      }
    const policies = projection?.policies ?? mindContext(this.options, history, characterId)
    if (policies.mindPolicies) context = { ...context, ...policies }
    const batchEnabled = context.activity === undefined && this.options.batchEnabled?.(characterId) === true
    if (batchEnabled) {
      context = {
        ...context,
        turnLimits: {
          worldActions: canPerform ? remainingActions : 0,
          mindOps: 4 - mindOpsCommitted,
          readSteps: budget.remainingReads,
        },
      }
    }
    const queries = this.options.queries
    if (queries?.size && context.activity === undefined && (this.options.batchEnabled === undefined || batchEnabled)) {
      context = {
        ...context,
        turnQueries: [...queries].map(([name, { description, schema }]) => ({ name, description, schema })),
        remainingReadSteps: budget.remainingReads,
      }
    }
    if (state.previousReceipts) context = { ...context, operationReceipts: state.previousReceipts }
    const latestResult = publicationFailure ?? performResult
    const resultEventRefs = latestResult?.eventRefs
    const resultSeq = Array.isArray(resultEventRefs) ? resultEventRefs.at(-1) : undefined
    // A continuation describes its own committed action, even if another actor has since committed
    // a private result. Its scene/context above still uses the latest authorized world prefix.
    const visibleResult =
      latestResult === undefined
        ? undefined
        : (this.options.executionResult ?? statusOnly)({
            manifest: this.#manifest,
            events:
              typeof resultSeq === 'number'
                ? authorizedHistory.filter(event => event.seq <= resultSeq)
                : authorizedHistory,
            actorId: characterId,
            action: object(latestResult.action) as { actionType: string; parameters: WorldJsonValue },
            status: String(latestResult.status),
            reason: typeof latestResult.reason === 'string' ? latestResult.reason : null,
          })
    const request: CharacterTurnRequest = {
      context,
      continuation: settings.continuation || options.continuationOf !== undefined || publicationFailure !== undefined,
      canPerform,
      ...(expressionOnly ? { expressionOnly: true } : {}),
      // Not tied to canPerform, so the offered tool stays the same across steps; `before` still needs a perform,
      // and perform is refused once canPerform is false.
      canExpressBeforeAction: this.options.beforeActionExpression === true && context.activity === undefined,
      ...(canContinueAfterPublish === undefined ? {} : { canContinueAfterPublish }),
      ...(afterPublication ? { afterPublication: true } : {}),
      ...(visibleResult === undefined
        ? {}
        : {
            result: {
              ...visibleResult,
              ...(this.options.executionInstruction
                ? { instruction: this.options.executionInstruction(publicationFailure !== undefined, canPerform) }
                : {}),
              action: latestResult!.action!,
            },
          }),
    }
    const authorizedView = !batchEnabled && !this.options.resolveAction ? viewHash : undefined
    const local =
      authorizedView !== undefined && this.options.localItemOffer
        ? sceneAccess(this, characterId, view.locationId, scene.observerIds, context, this.options.localItemOffer)
        : undefined
    const checkPrepared = () => {
      this.#assertLive(state)
      if (!isCurrent() || (state.checkContinuation && !state.checkContinuation())) throw new ActivationStopped('stale')
    }
    const audience = JSON.stringify([scene.sceneId, scene.observerIds])
    const authorizedSources = view.observations.map(row => row.sourceSeq)
    const stillAuthorized = (physicalReadSeq?: number) => {
      if (!this.#current(prefix)) return false
      const seq = store.head(address).headSeq
      if (physicalReadSeq !== undefined && seq !== physicalReadSeq) return false
      const events = store.readEventPrefix(address, seq)
      const revoked = store.revokedSources(address)
      const now = this.#scene.decideFromEvents(address, characterId, events, seq)
      return (
        currentCharacterLifecycle(events, characterId) === 'active' &&
        !authorizedSources.some(seq => revoked.has(seq)) &&
        audience === JSON.stringify([now.sceneId, now.observerIds]) &&
        !events.slice(prefix.headSeq).some(event => event.eventType === 'activity.updated')
      )
    }

    return {
      request,
      attemptId,
      prefix,
      history,
      observerIds: scene.observerIds,
      rules,
      policies,
      conversationChoices,
      batchEnabled,
      remainingActions,
      authorizedView,
      local,
      isCurrent,
      checkPrepared,
      stillAuthorized,
    }
  }

  async #decide(state: Activation, prepared: PreparedActivation, reserveFormatRetry?: () => boolean) {
    const { characterId, signal, budget, control, options } = state
    const { checkPrepared, local, authorizedView } = prepared
    checkPrepared()
    const request = structuredClone(prepared.request)
    if (!budget.reserveCall()) throw new CharacterLoopError('model budget exhausted')
    const reserved = this.#order(state)
    this.#settleDecision(state, { status: 'stale', reason: 'superseded' })
    const decisionId = randomUUID()
    state.decisionId = decisionId
    recordExecutionModelObservation({ logicalDecision: true })
    let repaired = false
    let protocolRetries = 0
    options.onProgress?.(this.#progress(state))
    state.modelFailure = 'provider_failed'
    checkPrepared()
    reserved.thinking(local?.thinking)
    try {
      state.pendingDecision = { origin: { actorId: characterId, decisionId, source: 'decision' } }
      if (control?.decisionPrepared)
        observeTest(control.decisionPrepared, { actorId: characterId, decisionId, activation: signal })
      const raw = await this.options.decide({
        request: { ...request, decisionId },
        signal,
        history: state.history,
        asOfWorldSeq: prepared.prefix.headSeq,
        reserveFormatRetry: reason => {
          this.#assertLive(state)
          if (repaired || (reason === 'protocol' && protocolRetries >= 2) || !budget.reserveCall(reserveFormatRetry))
            return false
          if (reason === 'protocol') protocolRetries++
          else repaired = true
          options.onProgress?.(this.#progress(state))
          return true
        },
        beforeModelCall: () => budget.beforeSend(checkPrepared, options.beforeModelCall),
        checkPrepared,
        authorizedView,
        ...(control
          ? {
              onActivityScript: () => {
                if (state.pendingDecision)
                  state.pendingDecision.origin = { ...state.pendingDecision.origin, source: 'activity_script' }
              },
            }
          : {}),
      })
      state.modelFailure = undefined
      checkPrepared()
      return raw
    } finally {
      reserved.thinking(undefined)
    }
  }

  async #submit(state: Activation, prepared: PreparedActivation, raw: unknown): Promise<CharacterLoopSubmission> {
    const { characterId, control, budget } = state
    const { request } = prepared
    const canObserveResult = budget.canObserveResult(state.lastDecision, state.options.maxCalls)
    // A repair or middleware send can exhaust the feedback window after preparation.
    const feedbackExhausted = state.pendingDecision && request.canPerform && !canObserveResult
    state.pendingDecision ??= {
      origin: { actorId: characterId, source: this.options.loop.directSubmissionSource ?? 'other' },
    }
    const { origin } = state.pendingDecision
    const receipts: Receipt[] = []
    prepared.checkPrepared()
    state.modelFailure = 'invalid_output'
    let submission: Submission
    let writes: Write[]
    try {
      const decision = object(structuredClone(raw))
      const activity = request.context.activity !== undefined
      const batch = !activity && Array.isArray(decision.ops)
      const offers = request.context.affordances
      const activityMove =
        activity && Array.isArray(offers) && offers.some(offer => object(offer).actionType === 'move')
      const proposal = turnProposal(decision, request.canExpressBeforeAction === true, activity, activityMove)
      // A single decision has no per-operation refusal step, regardless of its wire protocol.
      if (feedbackExhausted && !batch && proposal.ops.some(op => op.kind === 'world_action'))
        throw new ActivationStopped('budget_exhausted')
      state.pendingDecision.receipts = receipts
      state.pendingDecision.submitted = decision
      this.options.validateDecision?.(decision, request)
      const record = (receipt: Receipt) => {
        const opIndex = receipts.length
        const op = proposal.ops[opIndex]!
        receipts.push(op.callId ? { ...receipt, callId: op.callId } : receipt)
        if (control?.operationOutcome)
          observeTest(control.operationOutcome, {
            ...origin,
            opIndex,
            opKind: op.kind,
            status: receipt.status,
            ...(op.callId && { callId: op.callId }),
            ...(typeof receipt.reason === 'string' && { reason: receipt.reason }),
          })
      }

      submission = {
        origin,
        decision,
        proposal,
        batch,
        receipts,
        record,
        canObserveResult,
        priorMind: state.mindOpsCommitted,
        priorAttempts: state.controlledAttempts,
        reset: false,
      }
      const silent = {
        decision: 'abstain',
        status: 'accepted',
        controlledCommitted: false,
        publicationRejected: false,
      } as const
      if (proposal.abstain) {
        state.lastDecision = { decision: 'abstain' }
        state.options.onProgress?.(this.#progress(state))
        state.modelFailure = undefined
        return this.#finish(state, prepared, submission, silent)
      }
      if (proposal.ops[0]?.kind === 'query') {
        const read = await this.#read(state, prepared, submission)
        return this.#finish(state, prepared, submission, { ...silent, ...read })
      }
      writes = this.#writes(characterId, prepared, proposal)
    } catch (error) {
      if (error instanceof TypeError || (error instanceof DOMException && error.name === 'DataCloneError'))
        throw new InvalidCharacterOutputError('invalid character decision', { cause: error })
      throw error
    }
    state.modelFailure = undefined
    const summary = await this.#commit(state, prepared, submission, writes)
    return this.#finish(state, prepared, submission, summary)
  }

  async #read(state: Activation, prepared: PreparedActivation, submission: Submission) {
    const { store, address, queries } = this.options
    const { characterId, signal, budget } = state
    const { prefix, history, stillAuthorized } = prepared
    const { proposal, record } = submission
    const epoch = store.runtimeEpoch(address)
    const readSignal = AbortSignal.any([signal, ...(this.options.instanceSignal ? [this.options.instanceSignal] : [])])
    const reads = proposal.ops.map(op => {
      const handler = queries?.get(String(op.tool))
      if (!handler || epoch === undefined) throw new TypeError('query unavailable')
      return async () => {
        const answer = await handler.read({
          actorId: characterId,
          branchId: address.branchId,
          asOfWorldSeq: prefix.headSeq,
          runtimeEpoch: epoch,
          args: handler.trust === 'core-physical' ? structuredClone(object(op.args)) : object(op.args),
          signal: readSignal,
        })
        this.#assertLive(state)
        const isEmptyHit = (value: WorldJsonValue) => {
          if (value === null) return true
          if (Array.isArray(value)) return value.length === 0
          if (typeof value === 'object') {
            const entries = Object.entries(value)
            return (
              entries.length === 1 &&
              entries[0]![0] === 'items' &&
              Array.isArray(entries[0]![1]) &&
              entries[0]![1].length === 0
            )
          }
          return false
        }
        const proof = handler.trust === 'core-physical' ? answer.physicalProof : undefined
        if (proof) {
          const { kind, targetKind, targetId, asOfWorldSeq } = proof
          const args = object(op.args)
          const facts = worldFactIndex(history)
          const visible =
            targetKind === 'entity'
              ? facts.isObjectVisibleTo(characterId, targetId, prepared.observerIds)
              : targetKind === 'location' && facts.location(characterId) === targetId
          if (!visible || asOfWorldSeq !== prefix.headSeq || typeof targetId !== 'string' || !targetId)
            throw new Error('invalid physical query proof')
          if (kind === 'visible-container') {
            const access = facts.object(targetId)?.access
            if (targetKind !== 'entity' || args.entityId !== targetId || !(access?.open || access?.transparent))
              throw new Error('invalid container proof')
          } else if (kind !== 'known-component' || args.targetKind !== targetKind || args.targetId !== targetId)
            throw new Error('invalid component proof')
        }
        if (!answer.sourceRefs.length) {
          if (!proof && !isEmptyHit(answer.value)) throw new Error('query requires authorized sources')
        } else {
          assertObservationSources(history, store.revokedSources(address), characterId, answer.sourceRefs)
        }
        canonicalizeWorldJson(answer.value)
        if (proof) state.physicalReadSeq = prefix.headSeq
        return structuredClone(answer.value)
      }
    })
    state.modelFailure = undefined
    state.order?.release()
    delete state.order
    const exhausted = !budget.reserveRead()
    if (exhausted) for (const _op of reads) record({ status: 'rejected', reason: 'budget_exceeded' })
    else {
      let answers: Receipt[]
      try {
        answers = await queryStep(reads, readSignal)
      } catch (error) {
        if (readSignal.aborted && error === readSignal.reason) this.#assertLive(state)
        throw error
      }
      this.#assertLive(state)
      if (!stillAuthorized(state.physicalReadSeq)) throw new ActivationStopped('stale')
      answers.forEach(record)
    }

    return { readStep: true, exhausted }
  }

  #writes(characterId: CharacterId, prepared: PreparedActivation, proposal: Proposal): Write[] {
    const {
      request: { context, expressionOnly, canPerform },
      policies,
      conversationChoices,
    } = prepared
    const publication = (expression: WorldJsonObject) => {
      keys(expression, ['segments', 'scope', 'addresseeIds'])
      const segments = parseExpressionSegments(expression.segments, this.options.publicationCharacters ?? 2000)
      const addresseeIds = expression.addresseeIds ?? []
      if (
        !Array.isArray(addresseeIds) ||
        new Set(addresseeIds).size !== addresseeIds.length ||
        addresseeIds.some(
          id =>
            typeof id !== 'string' ||
            id === characterId ||
            !this.#manifest.characters.some(character => character.characterId === id),
        )
      ) {
        throw new TypeError('addressee must be another declared character')
      }
      const scope = expression.scope ?? (addresseeIds.length === 0 ? 'scene_public' : 'direct')
      if (
        typeof scope !== 'string' ||
        !['scene_public', 'direct', 'private', 'self'].includes(scope) ||
        (scope === 'direct' || scope === 'private' ? addresseeIds.length === 0 : addresseeIds.length !== 0)
      ) {
        throw new TypeError('publication scope and addressees do not match')
      }
      return { actionType: 'speak', parameters: { segments, scope, addresseeIds } }
    }
    return proposal.ops.map((op): Write => {
      const { kind, callId: _id, ...fields } = op
      if (kind === 'mind_op') {
        if (expressionOnly || context.activity !== undefined) throw new TypeError('habit retirement unavailable')
        return { change: retirement(characterId, policies, fields) }
      }
      if (kind === 'express') {
        const { endTurn: _end, ...expression } = fields
        return { action: publication(expression) }
      }
      if (op.kind !== 'world_action' || !canPerform)
        throw new TypeError('operation budget exhausted; publish or abstain only')
      const { parameters, actionType } = op
      if (
        expressionOnly &&
        (actionType !== 'interact' ||
          !conversationChoices.some(
            choice =>
              choice.bindingId === parameters.bindingId &&
              object(choice.definitionRef).id === object(parameters.definitionRef).id &&
              object(choice.targetRef).id === object(parameters.targetRef).id,
          ))
      )
        throw new TypeError('operation not offered in this conversation')
      keys(
        parameters,
        actionType === 'move' ? ['locationId'] : ['targetRef', 'bindingId', 'definitionRef', 'arguments'],
      )
      return { action: { actionType, parameters } }
    })
  }

  #currentWrite(prepared: PreparedActivation, submission: Submission) {
    const { store, address } = this.options
    return submission.ownPrefix === undefined
      ? prepared.isCurrent()
      : this.#current(prepared.prefix) && store.head(address).headSeq === submission.ownPrefix
  }

  async #commit(
    state: Activation,
    prepared: PreparedActivation,
    submission: Submission,
    writes: Write[],
  ): Promise<CharacterLoopSubmission> {
    const { store, address } = this.options
    const { signal, characterId, control, options } = state
    const { local, remainingActions, stillAuthorized } = prepared
    const { proposal, batch, receipts, origin, record, priorMind, priorAttempts, canObserveResult } = submission
    const denied = refusals(proposal, !canObserveResult && batch ? 0 : remainingActions, 4 - state.mindOpsCommitted)
    let stop: string | undefined
    const apply = async (early: boolean) => {
      if (hasDueEffects(this.options)) {
        if (early) return false
        await settleDueEffects({ ...this.options, signal })
      }
      for (const [index, write] of writes.entries()) {
        const refusal = denied[index]
        // Both sides of a preflight conflict are refused. Later dependent writes
        // observe the same stop as a rejection from the rulebook.
        if (refusal && (!stop || stop === refusal)) {
          stop = refusal
          record({ status: 'rejected', reason: refusal })
          continue
        }
        if (stop) {
          record({ status: 'skipped', reason: stop })
          continue
        }
        this.#assertLive(state)
        if (!this.#currentWrite(prepared, submission)) throw new ActivationStopped('stale')
        if ('change' in write) {
          await commitMindPolicy(
            { store, address, leases: this.options.leases, signal },
            snapshot => {
              this.#assertLive(state)
              if (!this.#currentWrite(prepared, submission)) throw new ActivationStopped('stale')
              const change = retirement(
                characterId,
                mindContext(this.options, snapshot.events, characterId),
                write.change,
              )
              return { ...change, retiredAtLogicalTime: store.logicalTime(address, snapshot.head.headSeq) }
            },
            control?.operationCommitIntent ? { ...origin, opIndex: index, opKind: 'mind_op' } : undefined,
            () => {
              state.mindOpsCommitted++
              record({ status: 'accepted', kind: 'mind_op' })
            },
          )
          submission.ownPrefix = store.head(address).headSeq
          if (
            state.controlledAttempts === priorAttempts &&
            !receipts.some(row => row.status === 'accepted' && row.kind === 'express')
          )
            state.lastDecision = { decision: 'abstain', mindOpsCommitted: state.mindOpsCommitted - priorMind }
          options.onProgress?.(this.#progress(state))
          await this.options.onCommitted?.()
          options.onCommitted?.(prepared.prefix.headSeq, submission.ownPrefix)
        } else {
          const receipt = control
            ? await testWrite(control, () =>
                this.#commitAction(state, prepared, submission, write.action, index, early),
              )
            : await this.#commitAction(state, prepared, submission, write.action, index, early)
          if (!receipt) return false
          if (receipt.status === 'rejected') stop = receipt.reason ?? 'prior_rejected'
          else if (write.action.actionType === 'move') stop = 'scene_changed'
        }
        if (index + 1 < writes.length && !stillAuthorized()) {
          submission.reset = true
          stop ??= 'context_changed'
        }
      }
      return true
    }
    if (denied.every(Boolean)) for (const reason of denied) record({ status: 'rejected', reason: reason! })
    else {
      const write = writes.length === 1 ? writes[0] : undefined
      const access = write && 'action' in write && local?.permits(write.action) ? local.access : undefined
      // A wider-than-advertised proposal has not committed anything. Retry under its original priority.
      if (!(await this.#order(state).run(apply, access))) await this.#order(state).run(apply)
    }

    const controlledCommitted = state.controlledAttempts > priorAttempts
    const { rejectedPublication } = submission
    state.publicationFailure = controlledCommitted ? undefined : rejectedPublication
    const last = receipts.findLast(row => row.status !== 'skipped' && row.kind !== 'mind_op')
    return {
      decision: controlledCommitted ? 'perform' : receipts.some(row => row.kind === 'express') ? 'publish' : 'abstain',
      status: last?.status === 'rejected' ? 'rejected' : 'accepted',
      controlledCommitted,
      publicationRejected: rejectedPublication !== undefined,
      ...(batch
        ? {
            needsDecision: !!stop || denied.some(Boolean),
            ...(!canObserveResult && denied.includes('budget_exceeded') ? { exhausted: true } : {}),
          }
        : {}),
    }
  }

  async #commitAction(
    state: Activation,
    prepared: PreparedActivation,
    submission: Submission,
    action: Action,
    index: number,
    early: boolean,
  ) {
    const { ownerId, characterId, control, signal, options, decisionId } = state
    const { request, attemptId, rules, local, prefix } = prepared
    const { origin, decision, proposal, record } = submission
    const { store, address } = this.options
    const lease = this.options.leases.acquire(address, ownerId, 30_000)
    try {
      this.#assertLive(state)
      const head = store.head(address)
      const history =
        head.headSeq === prefix.headSeq && head.eventHash === prefix.eventHash
          ? prepared.history
          : store.readEventPrefix(address, head.headSeq)
      if (!this.#currentWrite(prepared, submission)) throw new ActivationStopped('stale')
      // Revalidate and resolve on the leased head, including any earlier writes in this batch.
      const ruleContext = this.#ruleContext(characterId, history, head.headSeq)
      this.options.validateDecision?.(decision, request)
      // The next event position is unique within a branch. A public action ID must
      // not fingerprint private arguments, a hidden actor or the hash of a private prefix.
      const participantId = deterministicId('character-turn', {
        address,
        nextSeq: head.headSeq + 1,
      })
      const roundId = brandId(
        `${participantId}:${attemptId}${decision.before !== undefined && index === 0 ? ':before' : ''}`,
        'InteractionRoundId',
      )
      // An interrupted external dispatch can leave an intent without advancing the head.
      // Never associate a new resolution at that position with the old receipt.
      let actionId = `${roundId}:action`
      if (action.actionType === 'interact') {
        let dispatch = 0
        while (store.externalAction(address, actionId)) actionId = `${roundId}:action:${++dispatch}`
      }
      const actionStartedAt = new Date().toISOString(),
        actionStarted = performance.now()
      const actionContext = { ...ruleContext, action, roundId, actionId }
      const resolve = () => rules.resolve(actionContext)
      const resolution = this.options.resolveAction
        ? await store.withExternalActionFence(
            address,
            lease.fencingToken,
            () => this.options.resolveAction!(actionContext, signal, resolve),
            signal,
          )
        : resolve()
      this.#assertLive(state)
      if (store.head(address).headSeq !== head.headSeq)
        throw new Error('World changed while awaiting an external action; do not repeat the external effect')
      if (early && !local?.contains(resolution)) return undefined
      if (action.actionType === 'speak' && resolution.reason === 'SPEECH_RECIPIENT_UNREACHABLE') {
        submission.rejectedPublication = { action, status: resolution.status, reason: resolution.reason }
      }
      const { events, outbox } = characterActionEffects({
        scene: this.#scene,
        address,
        manifest: this.#manifest,
        history,
        headSeq: head.headSeq,
        characterId,
        roundId,
        actionId,
        participantId,
        action,
        resolution,
        executionResult: this.options.executionResult,
      })
      events.push({
        eventType: 'world.tick-advanced',
        eventVersion: 1,
        data: { tick: head.tick + 1, roundId },
      })
      this.#assertLive(state)
      control?.beforeCommit()
      const transactionId = brandId(`${roundId}:commit`, 'TransactionId')
      if (control?.operationCommitIntent)
        observeTest(control.operationCommitIntent, {
          ...origin,
          transactionId,
          opIndex: index,
          opKind: action.actionType === 'speak' ? 'express' : 'world_action',
        })
      await store.commitRound({
        address,
        transactionId,
        roundId,
        expectedHeadSeq: head.headSeq,
        expectedTick: head.tick,
        nextTick: head.tick + 1,
        events,
        outbox,
        writerFencingToken: lease.fencingToken,
        correlationId: ownerId,
        // This experiment does not fabricate a legacy batch Authority or provider-replay receipt.
        authority: {
          actorId: characterId,
          actionId,
          action,
          status: resolution.status,
          reason: resolution.reason ?? null,
          resolutionAuthority: ruleContext.resolutionAuthority,
        },
      })
      record({
        kind: proposal.ops[index]!.kind,
        status: resolution.status,
        ...(resolution.reason ? { reason: resolution.reason } : {}),
      })
      if (action.actionType !== 'speak') {
        state.controlledAttempts++
        state.performResult = {
          operationId: actionId,
          action,
          status: resolution.status,
          reason: resolution.reason ?? null,
          eventRefs: resolution.events.map((_, index) => head.headSeq + index + 1),
          ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
        }
      }
      if (action.actionType === 'speak' && resolution.status === 'accepted') state.publicationCommitted = true
      state.lastDecision = {
        decision: action.actionType === 'speak' ? 'publish' : 'perform',
        status: resolution.status,
        controlledCommitted: state.controlledAttempts > submission.priorAttempts,
        publicationRejected: submission.rejectedPublication !== undefined,
      }
      options.onProgress?.(this.#progress(state))
      submission.ownPrefix = store.head(address).headSeq
      this.options.onTrace?.('action', characterId, decisionId, {
        actionId,
        action,
        status: resolution.status,
        reason: resolution.reason ?? null,
        afterSeq: head.headSeq,
        ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
        headSeq: submission.ownPrefix,
        startedAt: actionStartedAt,
        durationMs: Math.round(performance.now() - actionStarted),
        eventRefs: events.map((_, index) => head.headSeq + index + 1),
      })
      await this.options.onCommitted?.()
      options.onCommitted?.(prefix.headSeq, submission.ownPrefix)
      return resolution
    } finally {
      this.options.leases.release(address, ownerId, lease.fencingToken)
    }
  }

  #finish(
    state: Activation,
    prepared: PreparedActivation,
    submission: Submission,
    summary: CharacterLoopSubmission,
  ): CharacterLoopSubmission {
    const { batch, proposal, receipts, priorMind, priorAttempts } = submission
    const { batchEnabled, stillAuthorized } = prepared
    const { mindOpsCommitted, controlledAttempts } = state
    const tracked = batch || batchEnabled
    // 工具历史可能跨过多次只读续步。前缀推进后整段失效，下一次准备重新计算候选。
    const checkContinuation = () => stillAuthorized(state.physicalReadSeq)
    const reset = submission.reset || (tracked && !checkContinuation())
    if (reset) delete state.physicalReadSeq
    state.previousReceipts = tracked
      ? reset
        ? receipts.map(({ status }) => ({ status }))
        : structuredClone(receipts)
      : undefined
    state.checkContinuation = tracked && !reset ? checkContinuation : undefined
    const status = proposal.abstain
      ? 'abstained'
      : summary.status === 'rejected' || !receipts.some(row => row.status === 'accepted')
        ? 'rejected'
        : 'answered'
    this.#settleDecision(state, { status }, reset)
    return {
      ...summary,
      // Only a successful publication can waive a discretionary follow-up.
      // Never put this private choice into speech, observations or receipts.
      ...(summary.decision === 'publish' &&
      summary.status === 'accepted' &&
      receipts.at(-1)?.status === 'accepted' &&
      proposal.ops.at(-1)?.endTurn === true
        ? { endTurn: true }
        : {}),
      ...(mindOpsCommitted > priorMind ? { mindOpsCommitted: mindOpsCommitted - priorMind } : {}),
      ...(batch ? { receipts, controlledAttempts: controlledAttempts - priorAttempts } : {}),
    }
  }
}
