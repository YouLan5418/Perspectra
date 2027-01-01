import {
  observeTest,
  testBoundaries,
  testWrite,
  type DecisionOrigin,
  type TestBoundaries,
} from './experiment-boundaries.ts'
import { combineExecutionSignals } from '../runtime/instance-scope.ts'
import { keys, turnProposal, refusals, queryStep, type Receipt, type TurnQuery } from './turn-proposal.ts'
export type { TurnQuery } from './turn-proposal.ts'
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
  '这句话是只对你说的（不是公开发言）。若你决定回应，受众由你选择：想只让对方听到，publish 时设 scope 为 private 或 direct，并把对方放进 addresseeIds；省略 scope 且不填 addresseeIds 时，你的回应全场可闻。同一次 publish 的所有片段共用一个受众，叙述里写“压低声音”不会改变实际受众。'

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
      readonly onPreparedPrefix?: (signal: AbortSignal, headSeq: number, decisionId: string) => void
      readonly onReceipts?: (signal: AbortSignal, receipts: readonly WorldJsonObject[], invalidate: boolean) => void
      readonly instanceSignal?: AbortSignal
      readonly loop: CharacterLoopInstance & { readonly directSubmissionSource?: 'actor_tree' }
      readonly onLoopFailure?: (characterId: CharacterId, error: unknown) => void
      readonly address: WorldAddress
      readonly store: WorldStore
      readonly leases: WriterLeaseService
      readonly availability: CharacterRuntimeAvailabilityService
      readonly rulebooks: RulebookRegistry
      readonly decide: (
        request: CharacterTurnRequest,
        signal: AbortSignal,
        reserveFormatRetry?: (reason?: 'protocol') => boolean,
        beforeModelCall?: () => void,
        checkPrepared?: () => void,
        /** Private equality token, never part of the model request. */
        authorizedView?: string,
        onActivityScript?: () => void,
      ) => Promise<unknown>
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
    const offered = rules.affordances({
      manifest: this.#manifest,
      manifestHash: this.#manifestHash,
      events: history,
      characterId,
      asOfWorldSeq,
      publicationCharacters: this.options.publicationCharacters ?? 2000,
      resolutionAuthority: resolutionAuthority('agent', 'standard'),
    })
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

  async run(
    characterId: CharacterId,
    options: {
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
    } = {},
  ): Promise<CharacterTurnResult> {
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
    let pendingDecision: { origin: DecisionOrigin; receipts?: Receipt[] } | undefined
    const lifetime = new AbortController()
    const timeoutMs = this.options.activationTimeoutMs ?? 120_000
    const signal = combineExecutionSignals([
      lifetime.signal,
      control?.timeout(timeoutMs, lifetime.signal) ?? AbortSignal.timeout(timeoutMs),
      ...(options.signal ? [options.signal] : []),
    ])
    let lease: ReturnType<WriterLeaseService['acquire']> | undefined
    // Keep continuations of the same activation together. No lease is held during a model call.
    let order: ReturnType<typeof reserveOrder> | undefined
    const decisionOrder = () => (order ??= reserveOrder(this.options, signal))
    // Keep logical reservations for progress and diagnostics. Middleware may issue
    // several sends per decision, or resolve it locally without sending anything.
    let calls = 0,
      sends = 0
    const limit = options.maxModelCalls ?? Infinity
    const spent = () => (limit === Infinity ? calls : Math.max(calls, sends))
    let performResult: WorldJsonObject | undefined
    let mindOpsCommitted = 0
    let controlledAttempts = 0,
      readSteps = 0
    const maxReadSteps = this.options.maxReadSteps ?? 2
    let previousReceipts: readonly WorldJsonObject[] | undefined
    let checkContinuation: (() => boolean) | undefined
    let controlledCommittedEver = false
    let publicationCommittedEver = false
    let lastDecision: LastDecisionOutcome | undefined
    let publicationFailure: WorldJsonObject | undefined
    let modelFailure: CharacterTurnResult['failure']
    let asOfWorldSeq: number | undefined
    let attempt = 0
    let decisionId: string | null = null
    const progress = () =>
      options.onProgress?.({
        calls,
        controlledCommitted: controlledCommittedEver,
        publicationCommitted: publicationCommittedEver,
        ...(performResult === undefined ? {} : { performResult }),
        ...(lastDecision === undefined ? {} : { lastDecision }),
      })
    type Terminal = Pick<Parameters<NonNullable<TestBoundaries['decisionSettled']>>[0], 'status' | 'reason'>
    const settleDecision = (terminal: Terminal, reset?: boolean) => {
      if (!pendingDecision) return
      const { origin, receipts } = pendingDecision
      pendingDecision = undefined
      if (control?.decisionSettled)
        observeTest(control.decisionSettled, { ...origin, ...terminal, submitted: receipts !== undefined })
      // An interrupted prefix is evidence only. Never reuse it as complete tool history.
      if (receipts && (reset !== undefined || receipts.length))
        this.options.onReceipts?.(signal, receipts, reset ?? true)
    }
    let exit: Terminal = { status: 'failed' }
    const done = (status: CharacterTurnResult['status']): CharacterTurnResult => {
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
        calls,
        ...(status !== 'failed' || modelFailure === undefined ? {} : { failure: modelFailure }),
      })
      return {
        status,
        calls,
        ...(mindOpsCommitted ? { mindOpsCommitted } : {}),
        controlledCommitted: controlledCommittedEver,
        publicationCommitted: publicationCommittedEver,
        ...(status !== 'failed' || modelFailure === undefined ? {} : { failure: modelFailure }),
        ...(lastDecision === undefined ? {} : { lastDecision }),
        ...(asOfWorldSeq === undefined ? {} : { asOfWorldSeq }),
        ...(performResult === undefined ? {} : { performResult }),
      }
    }
    let closed = false
    let busy = false
    let pendingOperation: Promise<unknown> | undefined
    let checkPrepared: () => void
    let local: ReturnType<typeof sceneAccess>
    let authorizedView: string | undefined
    let pendingRequest: CharacterTurnRequest | undefined
    let pendingSubmit: ((raw: unknown) => Promise<CharacterLoopSubmission>) | undefined
    let published = false
    const assertLive = () => {
      signal.throwIfAborted()
      if (closed) throw new Error('character activation has ended')
      if (!this.#current()) throw new ActivationStopped('stale')
      if (
        !canActivateCharacter(
          this.options.availability.get(this.options.address, characterId)?.state,
          this.#manifest.runtimePolicy.npcInitialAvailability,
        )
      )
        throw new ActivationStopped('inactive')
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
      if (options.continuationOf !== undefined) {
        const prior = this.options.store
          .readEventPrefix(this.options.address)
          .findLast(
            event =>
              event.eventType === 'action.resolved' &&
              event.seq > (options.continuationOf!.afterSeq ?? 0) &&
              object(event.data).actionId === options.continuationOf!.actionId &&
              object(event.data).actorId === characterId &&
              object(event.data).actionType === options.continuationOf!.action.actionType,
          )
        if (prior === undefined) return done('failed')
        const resolved = object(prior.data)
        performResult = {
          operationId: options.continuationOf.actionId,
          action: options.continuationOf.action,
          status: resolved.accepted === true ? 'accepted' : 'rejected',
          reason: resolved.reason ?? null,
          ...(resolved.rejection === undefined ? {} : { rejection: resolved.rejection }),
          eventRefs: [prior.seq],
        }
      }
      const prepare = (settings: CharacterLoopPreparation): CharacterTurnRequest => {
        assertLive()
        if (busy) throw new Error('character activation operation is busy')
        settleDecision({ status: 'stale', reason: 'superseded' })
        modelFailure = undefined
        const { canContinueAfterPublish, afterPublication } = settings
        const mayPerform = settings.canPerform && options.continuationOf === undefined
        const attemptId = attempt++
        let head = this.options.store.head(this.options.address)
        asOfWorldSeq = head.headSeq
        let history = this.options.store.readEventPrefix(this.options.address, head.headSeq)
        const initialView = this.options.allowUnrelatedCommits
          ? this.#view.readFieldsFromEvents(this.options.address, characterId, head.headSeq, history)
          : undefined
        const projection =
          initialView === undefined
            ? undefined
            : this.#visibleState(characterId, head.headSeq, mayPerform, { history, view: initialView })
        const state = projection?.hash
        const prefix = head
        const isCurrent = () => {
          if (!this.#current(prefix)) return false
          const current = this.options.store.head(this.options.address).headSeq
          return (
            current === prefix.headSeq ||
            (state !== undefined && state === this.#visibleState(characterId, current, mayPerform).hash)
          )
        }
        if (currentCharacterLifecycle(history, characterId) !== 'active') throw new ActivationStopped('inactive')
        const rules = this.options.rulebooks.resolve(
          this.#manifest.rulebook.rulebookId,
          this.#manifest.rulebook.version,
          ownerId,
          this.options.address,
        )
        let ruleContext = {
          publicationCharacters: this.options.publicationCharacters ?? 2000,
          manifest: this.#manifest,
          manifestHash: this.#manifestHash,
          events: history,
          characterId,
          asOfWorldSeq: head.headSeq,
          resolutionAuthority: resolutionAuthority('agent', 'standard'),
        }
        const view =
          initialView ?? this.#view.readFieldsFromEvents(this.options.address, characterId, head.headSeq, history)
        let scene =
          projection?.scene ?? this.#scene.decideFromEvents(this.options.address, characterId, history, head.headSeq)
        const { store, address } = this.options
        if (checkContinuation && !checkContinuation()) {
          previousReceipts = undefined
          checkContinuation = undefined
          this.options.onReceipts?.(signal, [], true)
        }
        const offered = projection?.offered ?? rules.affordances(ruleContext)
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
            return !(
              content?.actorId === characterId &&
              content.actionType === 'speak' &&
              content.status === 'accepted'
            )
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
              head.headSeq,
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
            if (value.content === null || typeof value.content !== 'object' || Array.isArray(value.content))
              return record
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
            ...(!('destinations' in value) || value.destinations === undefined
              ? {}
              : { destinations: value.destinations }),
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
        const remainingActions = Math.max(1, (options.maxCalls ?? 2) - 1) - controlledAttempts
        if (batchEnabled) {
          context = {
            ...context,
            turnLimits: {
              worldActions: canPerform ? remainingActions : 0,
              mindOps: 4 - mindOpsCommitted,
              readSteps: Math.max(0, maxReadSteps - readSteps),
            },
          }
        }
        const queries = this.options.queries
        if (
          queries?.size &&
          context.activity === undefined &&
          (this.options.batchEnabled === undefined || batchEnabled)
        ) {
          context = {
            ...context,
            turnQueries: [...queries].map(([name, { description, schema }]) => ({ name, description, schema })),
            remainingReadSteps: Math.max(0, maxReadSteps - readSteps),
          }
        }
        if (previousReceipts) context = { ...context, operationReceipts: previousReceipts }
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
          continuation:
            settings.continuation || options.continuationOf !== undefined || publicationFailure !== undefined,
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
        authorizedView = !batchEnabled && !this.options.resolveAction ? state : undefined
        local =
          authorizedView !== undefined && this.options.localItemOffer
            ? sceneAccess(this, characterId, view.locationId, scene.observerIds, context, this.options.localItemOffer)
            : undefined
        checkPrepared = () => {
          assertLive()
          if (!isCurrent() || (checkContinuation && !checkContinuation())) throw new ActivationStopped('stale')
        }
        pendingRequest = request
        pendingSubmit = async (raw: unknown): Promise<CharacterLoopSubmission> => {
          pendingDecision ??= {
            origin: { actorId: characterId, source: this.options.loop.directSubmissionSource ?? 'other' },
          }
          const { origin } = pendingDecision
          const receipts: Receipt[] = []
          pendingDecision.receipts = receipts
          checkPrepared()
          modelFailure = 'invalid_output'
          let controlledCommitted = false
          let rejectedPublication: WorldJsonObject | undefined
          let decision: WorldJsonObject
          let proposal: ReturnType<typeof turnProposal>
          type Action = { actionType: string; parameters: WorldJsonValue }
          type Write = { action: Action } | { change: ReturnType<typeof retirement> }
          let writes: Write[]
          const silent = {
            decision: 'abstain',
            status: 'accepted',
            controlledCommitted: false,
            publicationRejected: false,
          } as const
          const priorMind = mindOpsCommitted
          const priorAttempts = controlledAttempts
          let reset = false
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
          const audience = JSON.stringify([scene.sceneId, scene.observerIds])
          const authorizedSources = view.observations.map(row => row.sourceSeq)
          const stillAuthorized = () => {
            if (!this.#current(prefix)) return false
            const seq = store.head(address).headSeq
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
          const finish = (summary: CharacterLoopSubmission, extra: WorldJsonObject = {}): CharacterLoopSubmission => {
            const batch = decision.decision === undefined
            const tracked = batch || batchEnabled
            if (tracked && !reset && !stillAuthorized()) reset = true
            previousReceipts = tracked
              ? reset
                ? receipts.map(({ status }) => ({ status }))
                : structuredClone(receipts)
              : undefined
            checkContinuation = tracked && !reset ? stillAuthorized : undefined
            const status = proposal.abstain
              ? 'abstained'
              : summary.status === 'rejected' || !receipts.some(row => row.status === 'accepted')
                ? 'rejected'
                : 'answered'
            settleDecision({ status }, reset)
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
              ...(batch ? { receipts, controlledAttempts: controlledAttempts - priorAttempts, ...extra } : {}),
            }
          }
          try {
            decision = object(structuredClone(raw))
            const batch = decision.decision === undefined
            if (batch && context.activity !== undefined) throw new TypeError('activity requires a single decision')
            proposal = turnProposal(decision, request.canExpressBeforeAction === true)
            this.options.validateDecision?.(decision, request)
            if (proposal.abstain) {
              lastDecision = { decision: 'abstain' }
              progress()
              modelFailure = undefined
              return finish(silent)
            }
            if (proposal.ops[0]?.kind === 'query') {
              const epoch = store.runtimeEpoch(address)
              const readSignal = AbortSignal.any([
                signal,
                ...(this.options.instanceSignal ? [this.options.instanceSignal] : []),
              ])
              const reads = proposal.ops.map(op => {
                const handler = queries?.get(String(op.tool))
                if (!handler || epoch === undefined) throw new TypeError('query unavailable')
                return async () => {
                  const answer = await handler.read({
                    actorId: characterId,
                    branchId: address.branchId,
                    asOfWorldSeq: prefix.headSeq,
                    runtimeEpoch: epoch,
                    args: object(op.args),
                    signal: readSignal,
                  })
                  assertLive()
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
                  if (!answer.sourceRefs.length) {
                    if (!isEmptyHit(answer.value)) throw new Error('query requires authorized sources')
                  } else {
                    assertObservationSources(history, store.revokedSources(address), characterId, answer.sourceRefs)
                  }
                  canonicalizeWorldJson(answer.value)
                  return structuredClone(answer.value)
                }
              })
              modelFailure = undefined
              order?.release()
              order = undefined
              const exhausted = readSteps >= maxReadSteps || spent() >= limit
              if (exhausted) for (const _op of reads) record({ status: 'rejected', reason: 'budget_exceeded' })
              else {
                readSteps++
                let answers: Receipt[]
                try {
                  answers = await queryStep(reads, readSignal)
                } catch (error) {
                  if (readSignal.aborted && error === readSignal.reason) assertLive()
                  throw error
                }
                assertLive()
                if (!stillAuthorized()) throw new ActivationStopped('stale')
                answers.forEach(record)
              }
              return finish(silent, { readStep: true, exhausted })
            }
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
            writes = proposal.ops.map((op): Write => {
              const { kind, callId: _id, ...fields } = op
              if (kind === 'mind_op') {
                if (expressionOnly || context.activity !== undefined)
                  throw new TypeError('habit retirement unavailable')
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
          } catch (error) {
            if (error instanceof TypeError || (error instanceof DOMException && error.name === 'DataCloneError'))
              throw new InvalidCharacterOutputError('invalid character decision', { cause: error })
            throw error
          }
          modelFailure = undefined
          // A repair can spend the last model call after canPerform was prepared.
          const canObserveResult = spent() < limit
          const denied = refusals(
            proposal,
            canObserveResult || decision.decision !== undefined ? remainingActions : 0,
            4 - mindOpsCommitted,
          )
          let ownPrefix: number | undefined
          const currentWrite = () =>
            ownPrefix === undefined ? isCurrent() : this.#current(prefix) && store.head(address).headSeq === ownPrefix
          const commitAction = async (action: Action, index: number, early: boolean) => {
            lease = this.options.leases.acquire(address, ownerId, 30_000)
            try {
              assertLive()
              // Resolve and grant audiences at the latest prefix, never at a speculative model prefix.
              const latest = this.options.store.head(this.options.address)
              if (latest.headSeq !== head.headSeq || latest.eventHash !== head.eventHash)
                history = this.options.store.readEventPrefix(this.options.address, latest.headSeq)
              head = latest
              // The head may advance between the earlier freshness check and acquiring the lease.
              // Recheck while holding the lease before using the latest prefix to resolve this output.
              if (!currentWrite()) throw new ActivationStopped('stale')
              ruleContext = { ...ruleContext, events: history, asOfWorldSeq: head.headSeq }
              scene = this.#scene.decideFromEvents(this.options.address, characterId, history, head.headSeq)
              this.options.validateDecision?.(decision, request)
              // The next event position is unique within a branch. A public action ID must
              // not fingerprint private arguments, a hidden actor or the hash of a private prefix.
              const participantId = deterministicId('character-turn', {
                address: this.options.address,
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
                while (this.options.store.externalAction(this.options.address, actionId))
                  actionId = `${roundId}:action:${++dispatch}`
              }
              const actionStartedAt = new Date().toISOString(),
                actionStarted = performance.now()
              const actionContext = { ...ruleContext, action, roundId, actionId }
              const resolve = () => rules.resolve(actionContext)
              const resolution = this.options.resolveAction
                ? await this.options.store.withExternalActionFence(
                    this.options.address,
                    lease.fencingToken,
                    () => this.options.resolveAction!(actionContext, signal, resolve),
                    signal,
                  )
                : resolve()
              assertLive()
              if (this.options.store.head(this.options.address).headSeq !== head.headSeq)
                throw new Error('World changed while awaiting an external action; do not repeat the external effect')
              if (early && !local?.contains(resolution)) return undefined
              if (action.actionType === 'speak' && resolution.reason === 'SPEECH_RECIPIENT_UNREACHABLE') {
                rejectedPublication = { action, status: resolution.status, reason: resolution.reason }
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
              assertLive()
              control?.beforeCommit()
              const transactionId = brandId(`${roundId}:commit`, 'TransactionId')
              if (control?.operationCommitIntent)
                observeTest(control.operationCommitIntent, {
                  ...origin,
                  transactionId,
                  opIndex: index,
                  opKind: action.actionType === 'speak' ? 'express' : 'world_action',
                })
              await this.options.store.commitRound({
                address: this.options.address,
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
                controlledAttempts++
                controlledCommitted = true
                controlledCommittedEver = true
                performResult = {
                  operationId: actionId,
                  action,
                  status: resolution.status,
                  reason: resolution.reason ?? null,
                  eventRefs: resolution.events.map((_, index) => head.headSeq + index + 1),
                  ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
                }
              }
              if (action.actionType === 'speak' && resolution.status === 'accepted') publicationCommittedEver = true
              lastDecision = {
                decision: action.actionType === 'speak' ? 'publish' : 'perform',
                status: resolution.status,
                controlledCommitted,
                publicationRejected: rejectedPublication !== undefined,
              }
              progress()
              ownPrefix = this.options.store.head(this.options.address).headSeq
              this.options.onTrace?.('action', characterId, decisionId, {
                actionId,
                action: action as unknown as WorldJsonObject,
                status: resolution.status,
                reason: resolution.reason ?? null,
                afterSeq: head.headSeq,
                ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
                headSeq: ownPrefix,
                startedAt: actionStartedAt,
                durationMs: Math.round(performance.now() - actionStarted),
                eventRefs: events.map((_, index) => head.headSeq + index + 1),
              })
              await this.options.onCommitted?.()
              options.onCommitted?.(asOfWorldSeq!, ownPrefix)
              if (action.actionType === 'speak' && resolution.status === 'accepted') published = true
              return resolution
            } finally {
              this.options.leases.release(address, ownerId, lease.fencingToken)
              lease = undefined
            }
          }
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
              assertLive()
              if (!currentWrite()) throw new ActivationStopped('stale')
              if ('change' in write) {
                await commitMindPolicy(
                  { store, address, leases: this.options.leases, signal },
                  snapshot => {
                    assertLive()
                    if (!currentWrite()) throw new ActivationStopped('stale')
                    const change = retirement(
                      characterId,
                      mindContext(this.options, snapshot.events, characterId),
                      write.change,
                    )
                    return { ...change, retiredAtLogicalTime: store.logicalTime(address, snapshot.head.headSeq) }
                  },
                  control?.operationCommitIntent ? { ...origin, opIndex: index, opKind: 'mind_op' } : undefined,
                  () => {
                    mindOpsCommitted++
                    record({ status: 'accepted', kind: 'mind_op' })
                  },
                )
                ownPrefix = store.head(address).headSeq
                if (!controlledCommitted && !receipts.some(row => row.status === 'accepted' && row.kind === 'express'))
                  lastDecision = { decision: 'abstain', mindOpsCommitted: mindOpsCommitted - priorMind }
                progress()
                await this.options.onCommitted?.()
                options.onCommitted?.(asOfWorldSeq!, ownPrefix)
              } else {
                const receipt = control
                  ? await testWrite(control, () => commitAction(write.action, index, early))
                  : await commitAction(write.action, index, early)
                if (!receipt) return false
                if (receipt.status === 'rejected') stop = receipt.reason ?? 'prior_rejected'
                else if (write.action.actionType === 'move') stop = 'scene_changed'
              }
              if (index + 1 < writes.length && !stillAuthorized()) {
                reset = true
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
            if (!(await decisionOrder().run(apply, access))) await decisionOrder().run(apply)
          }
          publicationFailure = controlledCommitted ? undefined : rejectedPublication
          const last = receipts.findLast(row => row.status !== 'skipped' && row.kind !== 'mind_op')
          const summary: CharacterLoopSubmission = {
            decision: controlledCommitted
              ? 'perform'
              : receipts.some(row => row.kind === 'express')
                ? 'publish'
                : 'abstain',
            status: last?.status === 'rejected' ? 'rejected' : 'accepted',
            controlledCommitted,
            publicationRejected: rejectedPublication !== undefined,
          }
          return finish(summary, {
            needsDecision: !!stop || denied.some(Boolean),
            ...(!canObserveResult && denied.includes('budget_exceeded') ? { exhausted: true } : {}),
          })
        }
        return structuredClone(request)
      }
      const activation: CharacterLoopActivation = {
        characterId,
        signal,
        maxCalls: options.maxCalls ?? 2,
        maxModelCalls: limit,
        continuation: options.continuationOf !== undefined,
        continueAfterPublish:
          this.options.continueAfterPublish === true && !options.expressionOnly && !options.publicationOnly,
        get calls() {
          return spent()
        },
        get performResult() {
          return performResult === undefined ? undefined : structuredClone(performResult)
        },
        prepare,
        decide: reserveFormatRetry =>
          exclusive(async () => {
            if (!pendingRequest) throw new Error('prepare a character request before deciding')
            checkPrepared()
            if (spent() >= limit) throw new CharacterLoopError('model budget exhausted')
            const request = structuredClone(pendingRequest)
            const reserved = decisionOrder()
            settleDecision({ status: 'stale', reason: 'superseded' })
            decisionId = randomUUID()
            recordExecutionModelObservation({ logicalDecision: true })
            let repaired = false
            let fallbacks = 0
            calls += 1
            progress()
            modelFailure = 'provider_failed'
            checkPrepared()
            reserved.thinking(local?.thinking)
            this.options.onPreparedPrefix?.(signal, asOfWorldSeq!, decisionId)
            pendingDecision = { origin: { actorId: characterId, decisionId, source: 'decision' } }
            if (control?.decisionPrepared)
              observeTest(control.decisionPrepared, { actorId: characterId, decisionId, activation: signal })
            const raw = await this.options
              .decide(
                { ...request, decisionId },
                signal,
                reason => {
                  assertLive()
                  if (
                    repaired ||
                    (reason === 'protocol' && fallbacks >= 2) ||
                    spent() >= limit ||
                    reserveFormatRetry?.() === false
                  )
                    return false
                  if (reason === 'protocol') fallbacks++
                  else repaired = true
                  calls += 1
                  progress()
                  return true
                },
                () => {
                  checkPrepared()
                  if (sends >= limit) throw new ActivationStopped('budget_exhausted')
                  options.beforeModelCall?.()
                  checkPrepared()
                  sends++
                },
                checkPrepared,
                authorizedView,
                control
                  ? () => {
                      if (pendingDecision)
                        pendingDecision.origin = { ...pendingDecision.origin, source: 'activity_script' }
                    }
                  : undefined,
              )
              .finally(() => reserved.thinking(undefined))
            modelFailure = undefined
            checkPrepared()
            return raw
          }),
        submit: raw =>
          exclusive(async () => {
            if (!pendingSubmit) throw new Error('prepare a character request before submitting')
            const submit = pendingSubmit
            pendingSubmit = undefined
            pendingRequest = undefined
            if (!control) return submit(raw)
            const result = await submit(raw)
            const pause = control.afterSubmit()
            if (pause) await pause
            return result
          }),
      }
      const status = await this.options.loop.run(activation)
      if (busy) throw new CharacterLoopError('character loop returned with unfinished work')
      assertLive()
      if (
        !['published', 'abstained', 'budget_exhausted', 'failed'].includes(status) ||
        (status === 'published' && !published)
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
        modelFailure !== undefined &&
        !classifiedDecisionError &&
        this.options.propagateDecisionError?.(error) === true
      )
        throw error
      // Cancellation may race a failed commit or another core callback. Only the actual
      // cancellation reason may replace such an error; an aborted signal alone proves nothing.
      if (modelFailure === undefined && !classifiedDecisionError && error !== signal.reason) throw error
      if (signal.aborted) return done('interrupted')
      if (error instanceof ActivationStopped) return done(error.status)
      if (error instanceof CharacterLoopError) {
        modelFailure = undefined
        this.options.onLoopFailure?.(characterId, error.cause ?? error)
        return done('failed')
      }
      if (error instanceof InvalidCharacterOutputError) modelFailure = 'invalid_output'
      if (error instanceof CharacterPresetError) modelFailure = 'preset_failed'
      // Storage, lease, context and Rulebook faults remain visible to the caller.
      if (modelFailure === undefined) throw error
      return { ...done('failed'), failure: modelFailure }
    } finally {
      order?.release()
      closed = true
      const ended = new Error('character activation has ended')
      try {
        // Abort abandoned work before waiting. Otherwise deliver the committed prefix
        // before the activation's abort listener discards the tool transcript.
        if (busy) {
          lifetime.abort(ended)
          await pendingOperation?.catch(() => undefined)
        }
        settleDecision(exit)
      } finally {
        lifetime.abort(ended)
        if (lease !== undefined) this.options.leases.release(this.options.address, ownerId, lease.fencingToken)
        active.delete(characterId)
        if (active.size === 0) activeCharacters.delete(scope)
      }
    }
  }
}
