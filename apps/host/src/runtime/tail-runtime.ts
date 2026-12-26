import { boardCommand, type BoardOperation } from './notice-commission.ts'
import type { NoticeRegistration } from './notice-registration.ts'
import { readPacingPreference } from './pacing-preference.ts'
import { tailRuntimeIdentity } from '../tail-runtime-identity.ts'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import {
  assertSettled,
  durableJson,
  flushTailData,
  ownStoryline,
  readTailSelection,
  retireTailBase,
  retireTailResults,
  restoreTail,
  type TailBase,
  type TailRecord,
  type TailSelection,
} from '../tail-storage.ts'
import { canonicalizeWorldJson, interactionPackageDescription, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { SeamProvider } from '@perspectra/sdk'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { loadPackContent } from './pack-content.ts'
import {
  handoffRequest,
  actionText,
  HostBusyError,
  isWait,
  type HostAction,
  type HostState,
  type PlayerLine,
  type PlayerInputProgress,
} from './http-server.ts'
import type { WorldHostOptions, WorldHostCore } from './world-runtime.ts'
import { ExternalTurnNotAdmitted, type ExternalCharacterControl } from './external-character-control.ts'
import type { RuntimeModel, RuntimeRole } from '../model-connections.ts'
import type { ActivityRequest } from '@perspectra/sdk/contracts'

type Factory = (options: WorldHostOptions, persistInitialSelection?: () => void) => Promise<WorldHostCore>

// Bump when executable rules/context interpretation change incompatibly. Pack lock already covers declared script bytes.
const runtimeRevision = 'tail-round-2026-10-08/v1'
const loadedRuntimeIdentity = tailRuntimeIdentity()

/** Small session owner around the existing executor; candidate databases are never served before selection. */
export class TailRoundRuntime {
  #startingEnvironment = ''
  #runtime: WorldHostCore
  #selection: TailSelection
  // A rejected input revokes replay, but a successful retry can still retire the same predecessor.
  #retryBase: TailBase | undefined
  #retirement: { immediate: NodeJS.Immediate; run: () => void } | undefined
  #busy = false
  #interrupting = false
  readonly #shutdown = new AbortController()
  #escaping = false
  #candidate: WorldHostCore | undefined
  #candidateAbort: AbortController | undefined
  /** Until a candidate is installed, readers still see the last durably selected view. */
  #detached: HostState | undefined
  readonly #holds = new Set<WorldHostCore>()
  #regenerating = false
  #done: Promise<void> = Promise.resolve()
  #finish: (() => void) | undefined
  #notice = ''
  #closePromise: Promise<void> | undefined
  #requests = new Map<string, { target: string; result?: Promise<HostState> }>()
  protected constructor(
    readonly options: WorldHostOptions,
    readonly factory: Factory,
    runtime: WorldHostCore,
    selection: TailSelection,
    readonly releaseOwner: () => void,
  ) {
    this.#runtime = runtime
    this.#selection = selection
    runtime.setTailAnchored(!!selection.tail)
  }
  static async open(options: WorldHostOptions, factory: Factory): Promise<TailRoundRuntime> {
    const root = resolve(options.dataDirectory),
      release = ownStoryline(root)
    try {
      const previous = readTailSelection(root)
      const selection = previous ?? { directory: '.', version: randomUUID(), tail: null }
      const runtime = await factory(
        {
          ...options,
          dataDirectory: resolve(root, selection.directory),
          logicalDirectory: root,
          worldVersion: selection.version,
        },
        previous ? undefined : () => durableJson(join(root, 'current-world.json'), selection),
      )
      const owner = new TailRoundRuntime({ ...options, dataDirectory: root }, factory, runtime, selection, release)
      try {
        owner.#startingEnvironment = await owner.#environment()
      } catch (error) {
        await runtime.close()
        throw error
      }
      return owner
    } catch (error) {
      release()
      throw error
    }
  }
  get #closed(): boolean {
    return this.#shutdown.signal.aborted
  }
  get address() {
    return this.#runtime.address
  }
  get playerId() {
    return this.#runtime.playerId
  }
  get worldVersion() {
    return this.#selection.version
  }
  externalDiagnosticsControl(registered: () => readonly { id: string; version: string }[]) {
    const mounted = this.#runtime
    const live = () => !this.#closed && this.#runtime === mounted
    return {
      live,
      read: () =>
        live() && !this.#regenerating && !this.#interrupting && !this.#escaping
          ? {
              version: 1,
              registered: registered().map(({ id, version }) => ({ id, version })),
              ...mounted.externalDiagnostics(),
            }
          : undefined,
    }
  }

  /** The loopback grant belongs to the currently selected branch and runtime, never later candidates. */
  externalCharacterControl(allowedIds: readonly string[]): ExternalCharacterControl {
    const mounted = this.#runtime
    mounted.validateExternalCharacters(allowedIds)
    const roles = [...allowedIds]
    const live = () => !this.#closed && this.#runtime === mounted
    const swapping = () => this.#busy || this.#escaping || this.#regenerating || this.#interrupting
    return {
      address: structuredClone(mounted.address),
      live,
      inspect: () => {
        if (!live()) return { characterIds: [], blocked: 'host-not-ready' }
        const status = mounted.externalCharacterStatus(roles)
        return swapping() ? { ...status, blocked: 'host-busy' } : status
      },
      request: async (characterId, signal) => {
        if (!live()) throw new ExternalTurnNotAdmitted('host-not-ready')
        if (swapping()) throw new ExternalTurnNotAdmitted('host-busy')
        if (!roles.includes(characterId)) throw new ExternalTurnNotAdmitted('role-inactive')
        this.#begin()
        try {
          const result = await mounted.requestExternalCharacter(characterId, signal, () => {
            // The prior player's replay candidate no longer includes this sanctioned external turn.
            if (this.#selection.tail) this.#write({ ...this.#selection, tail: null })
          })
          return {
            status: result.status,
            calls: result.calls,
            expressions: result.expressions.map(({ speaker, speakerId, text }) => ({ speaker, speakerId, text })),
          }
        } finally {
          this.#end()
        }
      },
    }
  }
  get dataDirectory(): string {
    return resolve(this.options.dataDirectory, this.#selection.directory)
  }
  #noticeHost() {
    if (this.#busy || this.#closed || this.#escaping || this.#regenerating || this.#interrupting)
      throw new HostBusyError('请等待世界切换完成。')
    return this.#runtime
  }
  pendingNoticeCatalog() {
    return this.#noticeHost().pendingNoticeCatalog()
  }
  registerPendingNotice(request: NoticeRegistration) {
    return this.#noticeHost().registerPendingNotice(request)
  }
  // Internal player command. The bound character comes from the mounted Host.
  boardNotices() {
    return this.#noticeHost().boardNotices()
  }
  knownNotices() {
    return this.#noticeHost().knownNotices()
  }
  async readPostedNotice(occurrenceId: string) {
    await this.#applyBoardAction(occurrenceId, 'read')
    return this.knownNotices().find(post => post.occurrenceId === occurrenceId)!
  }
  async #applyBoardAction(occurrenceId: string, operation: BoardOperation, onCommitted?: PlayerInputProgress) {
    const host = this.#noticeHost(),
      previous = this.#selection
    this.#begin()
    try {
      this.#hold(host)
      await host.applyBoardAction(
        occurrenceId,
        operation,
        () => this.#write({ ...this.#selection, tail: null }),
        onCommitted,
      )
      this.#notice = ''
    } catch (error) {
      // A failed write can keep the old regeneration candidate only if its settled game head still matches.
      if (previous.tail && this.#selection !== previous) {
        const head = assertSettled(this.dataDirectory, host.address)
        if (head.headSeq === previous.tail.headSeq && head.tick === previous.tail.tick) this.#write(previous)
      }
      throw error
    } finally {
      this.#end()
    }
  }

  requestInspection(enabled?: boolean) {
    if (this.#closed || this.#regenerating || this.#interrupting) throw new HostBusyError('请等待世界切换完成。')
    return this.#runtime.requestInspection(enabled)
  }
  creatorRecords(query: import('./creator-records.ts').CreatorRecordsQuery = {}) {
    if (this.#closed || this.#regenerating || this.#interrupting) throw new HostBusyError('请等待世界切换完成。')
    return this.#runtime.creatorRecords(query)
  }
  creatorHistory(query: import('./creator-history.ts').CreatorHistoryQuery = {}) {
    if (this.#closed || this.#regenerating || this.#interrupting) throw new HostBusyError('请等待世界切换完成。')
    return {
      ...this.#runtime.creatorHistory(query),
      selection: {
        worldVersion: this.#selection.version,
        tailId: this.#selection.tail?.id ?? null,
        candidateId: this.#selection.tail?.selected ?? null,
        candidateIds: this.#candidates().map(candidate => candidate.id),
      },
    }
  }
  creatorInspection(query: import('./creator-inspection.ts').CreatorInspectionQuery = {}) {
    if (this.#closed || this.#regenerating || this.#interrupting) throw new HostBusyError('请等待世界切换完成。')
    return this.#runtime.creatorInspection(query)
  }
  /** A candidate stays silent until it is installed, so subscribers never read an unselected tail. */
  #candidateFeed(): { options: Pick<WorldHostOptions, 'playerFeed'>; open(): void } {
    const target = this.options.playerFeed
    if (!target) return { options: {}, open: () => {} }
    let installed = false
    return {
      options: { playerFeed: { publish: transcript => installed && target.publish(transcript) } },
      open: () => {
        installed = true
      },
    }
  }
  supportsHistoryRestore(): boolean {
    return this.#runtime.supportsHistoryRestore()
  }
  pacingDecision() {
    return this.#runtime.pacingDecision()
  }
  async setPacing(enabled: boolean): Promise<HostState> {
    if (this.#closed || this.#regenerating || this.#interrupting) throw new HostBusyError('请等待世界切换完成。')
    await this.#runtime.setPacing(enabled)
    return this.state()
  }
  /** A replayed candidate ran with its round's recorded switch; once installed, the player's choice applies again. */
  async #keepPacingChoice(): Promise<void> {
    if (this.#runtime.pacingEnabled === readPacingPreference(this.options.dataDirectory)) return
    try {
      await this.#runtime.setPacing(readPacingPreference(this.options.dataDirectory), false)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
    }
  }
  autoStartEvaluations(mode: 'last' | 'now') {
    return this.#runtime.autoStartEvaluations(mode)
  }
  /** Trusted in-process Host operations; no player or provider endpoint exposes them. */
  externalActionLedger() {
    return this.#runtime.externalActionLedger()
  }
  reconcileExternalAction(receipt: import('@perspectra/sdk').CapabilityActionReceipt) {
    return this.#operatorExternal(() => this.#runtime.reconcileExternalAction(receipt))
  }
  retryExternalSettlement(actionId: string) {
    return this.#operatorExternal(() => this.#runtime.retryExternalSettlement(actionId))
  }
  acknowledgeUnsettledInlineAction(actionId: string) {
    return this.#operatorExternal(() => this.#runtime.acknowledgeUnsettledInlineAction(actionId))
  }
  async #operatorExternal<T>(work: () => Promise<T>): Promise<T> {
    this.#begin()
    try {
      return await work()
    } finally {
      this.#end()
    }
  }
  statusDefinition() {
    return this.#runtime.statusDefinition()
  }
  activityDefinitions() {
    return this.#runtime.activityDefinitions()
  }
  characterAffordances(characterId: string) {
    return this.#runtime.characterAffordances(characterId)
  }
  async state(): Promise<HostState> {
    if (this.#detached && !this.#regenerating) throw new HostBusyError('故事线无法恢复，请重新打开。')
    const state = this.#detached ? structuredClone(this.#detached) : await this.#runtime.state()
    const canInterrupt =
      state.canInterrupt === true && !this.#interrupting && !this.#regenerating && !this.#closed && !this.#escaping
    return {
      ...state,
      canInterrupt,
      background: state.background === true && canInterrupt,
      ...(state.playerFeedback
        ? {
            playerFeedback: {
              phase: this.#regenerating
                ? '正在重新生成末端回合'
                : this.#busy && !state.busy
                  ? '正在整理本轮进度'
                  : state.playerFeedback.phase,
              message: [...new Set([this.#notice, state.playerFeedback.message].filter(Boolean))].join(' '),
            },
          }
        : {}),
      busy: this.#busy || state.busy,
      phaseLabel: this.#regenerating ? '正在重新生成末端回合' : state.phaseLabel,
      notice: [...new Set([this.#notice, state.notice].filter(Boolean))].join(' '),
      tailRound: this.#selection.tail
        ? {
            id: this.#selection.tail.id,
            worldVersion: this.#selection.version,
            candidateIds: this.#candidates().map(candidate => candidate.id),
            candidateIndex:
              this.#candidates().findIndex(
                candidate => candidate.id === (this.#selection.tail!.selected ?? this.#selection.tail!.id),
              ) + 1,
            canRegenerate:
              this.#runtime.supportsHistoryRestore() &&
              !this.#busy &&
              !this.#closed &&
              !this.#escaping &&
              !state.paused,
            regenerating: this.#regenerating,
          }
        : { id: null, worldVersion: this.#selection.version, canRegenerate: false, regenerating: this.#regenerating },
    }
  }
  #candidates() {
    const tail = this.#selection.tail
    return (
      tail?.candidates ??
      (tail ? [{ id: tail.id, directory: this.#selection.directory, headSeq: tail.headSeq, tick: tail.tick }] : [])
    )
  }
  // Hold the original selection until verification. A new operation or close drains pending work
  // before it can invalidate the selection or release exclusive ownership.
  #deferRetirement(run: () => void) {
    this.#retirement = { run, immediate: setImmediate(() => this.#drainRetirement()) }
  }
  #drainRetirement() {
    const pending = this.#retirement
    if (!pending) return
    this.#retirement = undefined
    clearImmediate(pending.immediate)
    pending.run()
  }

  #begin(): void {
    if (this.#detached) throw new HostBusyError('故事线尚未就绪，请等待切换完成或重新打开。')
    if (this.#busy || this.#closed || this.#escaping) throw new HostBusyError('请等待当前行动完成。')
    this.#drainRetirement()
    this.#busy = true
    this.#notice = ''
    this.#done = new Promise<void>(done => {
      this.#finish = done
    })
  }
  // A replacement can hold two distinct instances. Only the one that acquired a hold may release it.
  #hold(host: WorldHostCore): void {
    host.holdCognition()
    this.#holds.add(host)
  }
  #release(host: WorldHostCore): void {
    if (this.#holds.delete(host)) host.releaseCognition()
  }
  #end(): void {
    try {
      this.#release(this.#runtime)
    } finally {
      this.#busy = false
      this.#finish?.()
      this.#finish = undefined
    }
  }
  #write(selection: TailSelection): void {
    this.#drainRetirement()
    durableJson(join(this.options.dataDirectory, 'current-world.json'), selection)
    // A candidate is already sealed before validation. Only a durable invalidation
    // may admit new clock, reservation or reflection commits to the live line.
    if (!this.#candidate) this.#runtime.setTailAnchored(!!selection.tail)
    this.#selection = selection
    this.#retryBase = undefined
  }
  #installCandidate(selection: TailSelection, feed: { open(): void }): void {
    const candidate = this.#candidate
    if (!candidate) throw new Error('缺少待切换的候选实例。')
    // Keep the durable decision, mounted instance and its feed together before any fallible post-commit work.
    this.#write(selection)
    this.#runtime = candidate
    this.#candidate = undefined
    this.#candidateAbort = undefined
    this.#detached = undefined
    feed.open()
  }
  async #discardCandidate(): Promise<void> {
    const candidate = this.#candidate
    if (!candidate) return
    this.#candidate = undefined
    try {
      this.#release(candidate)
    } finally {
      await candidate.close()
    }
  }
  async #detachRuntime(state: HostState): Promise<void> {
    this.#release(this.#runtime)
    this.#detached = state
    await this.#runtime.close()
  }
  async #changeCandidate(work: (signal: AbortSignal) => Promise<void>): Promise<HostState> {
    const previous = this.#selection
    this.#begin()
    try {
      this.#regenerating = true
      const controller = (this.#candidateAbort = new AbortController())
      this.#hold(this.#runtime)
      try {
        await work(controller.signal)
      } finally {
        try {
          await this.#discardCandidate()
        } finally {
          this.#release(this.#runtime)
        }
      }
    } catch (error) {
      await this.#candidateFailure(previous, error)
    } finally {
      this.#candidateAbort = undefined
      this.#regenerating = false
      this.#end()
    }
    return this.state()
  }
  async #candidateFailure(previous: TailSelection, error: unknown): Promise<never> {
    if (this.#selection !== previous) {
      this.#notice = '已切换回合候选，但后续处理未完成。请重新打开故事线。'
      throw new TypeError(this.#notice, { cause: error })
    }
    if (this.#detached && !this.#closed) {
      this.#runtime = await this.factory({
        ...this.options,
        dataDirectory: resolve(this.options.dataDirectory, previous.directory),
        logicalDirectory: this.options.dataDirectory,
        worldVersion: previous.version,
        // A cancelled replacement must not cancel rollback. Only shutdown can interrupt this first display.
        candidateDisplaySignal: this.#shutdown.signal,
      })
      this.#detached = undefined
      this.#runtime.setTailAnchored(!!previous.tail)
    }
    this.#notice = error instanceof Error ? error.message : '候选处理失败，原结果保留。'
    throw error
  }
  async #environment(): Promise<string> {
    const pack = await compileWorldPackSource(
      resolve(this.options.packPath),
      this.options.composition!.interactionPackages.map(interactionPackageDescription),
    )
    if (pack.packHash !== this.#runtime.packHash) throw new TypeError('世界包环境已改变，请结束并重新启动。')
    if (tailRuntimeIdentity() !== loadedRuntimeIdentity) throw new TypeError('运行代码已改变，请结束并重新启动。')
    // Call targets without their keys: a key change is not an environment change, a target change is.
    const target = ({ apiKey: _key, ...rest }: RuntimeModel) => rest
    const role = (r: RuntimeRole) => ({ decision: target(r.decision), memory: target(r.memory) })
    const provider = (value: SeamProvider<unknown> | undefined) =>
      value
        ? {
            id: value.id,
            version: value.version,
            identity:
              value.identity === undefined ? null : Buffer.from(canonicalizeWorldJson(value.identity)).toString('utf8'),
          }
        : null
    const content = loadPackContent(
      resolve(this.options.packPath),
      pack as CompiledWorldPackV5,
      this.options.composition!.mechanisms.content,
      this.options.composition!.mechanisms.packPlugins,
    )
    const gameplayDigests = content?.hashes ?? null
    content?.close()
    return JSON.stringify({
      runtimeRevision,
      executable: loadedRuntimeIdentity,
      packHash: pack.packHash,
      assets: pack.assets,
      interaction: this.options.composition!.interactionPackages.map(interactionPackageDescription),
      models: {
        default: role(this.options.models.default),
        characters: Object.fromEntries(Object.entries(this.options.models.characters).map(([id, r]) => [id, role(r)])),
      },
      preset: this.options.preset ?? {},
      presetMapping: this.options.presetMapping ?? {},
      serialScheduling: !!this.options.serialScheduling,
      stagedAutonomy: !!this.options.stagedAutonomy,
      ...(this.options.habitExecution ? { habitExecution: this.options.habitExecution.lowRiskInteractions ?? [] } : {}),
      continueAfterPublish: !!this.options.continueAfterPublish,
      beforeActionExpression: !!this.options.beforeActionExpression,
      ...(this.options.recentExecutionEvidence ? { recentExecutionEvidence: true } : {}),
      playSettings: this.options.playSettings ?? null,
      tuning: this.options.tuning ?? null,
      schedulerProvider: provider(this.options.plugins?.scheduler),
      knowledgeProvider: provider(this.options.plugins?.knowledge),
      statusProvider: provider(this.options.plugins?.status),
      activitiesProvider: provider(this.options.plugins?.activities),
      communicationProvider: provider(this.options.plugins?.communication),
      autonomyProvider: provider(this.options.plugins?.autonomy),
      pacingProvider: provider(this.options.plugins?.pacing),
      diceProvider: provider(this.options.plugins?.dice),
      characterLoopProvider: provider(this.options.plugins?.characterLoop),
      memoryProvider: provider(this.options.plugins?.memory),
      llmProvider: provider(this.options.plugins?.llm),
      llmTransportProvider: provider(this.options.plugins?.llmTransport),
      decisionOrder: this.options.plugins?.decisionOrder ?? null,
      decisionProviders: (this.options.plugins?.decisions ?? []).map(provider),
      ruleProviders: (this.options.plugins?.rules ?? []).map(provider),
      gameplayDigests,
    })
  }
  async #run(
    input: TailRecord['input'],
    idempotencyKey?: string,
    onCommitted?: PlayerInputProgress,
  ): Promise<HostState> {
    this.#begin()
    try {
      this.#hold(this.#runtime)
      const finishInput = this.#runtime.beginPlayerInput()
      try {
        return await this.#runInput(input, idempotencyKey, onCommitted)
      } finally {
        finishInput()
      }
    } finally {
      this.#end()
    }
  }
  async #runInput(
    input: TailRecord['input'],
    idempotencyKey?: string,
    onCommitted?: PlayerInputProgress,
  ): Promise<HostState> {
    const roundId = randomUUID(),
      base = randomUUID()
    const previousTail = this.#selection.tail
    const previous = previousTail ?? this.#retryBase
    let unused: Awaited<ReturnType<WorldHostCore['snapshotRound']>> | undefined
    try {
      if ((await this.#runtime.state()).paused) throw new HostBusyError('请先恢复 NPC。')
      // The executor's loaded pack/config is immutable. Recheck disk/code only at replay boundaries.
      const environment = this.#startingEnvironment
      // Old eligibility is invalidated durably BEFORE the next world operation.
      this.#write({ ...this.#selection, tail: null })
      const snapshot = this.supportsHistoryRestore()
        ? await this.#runtime.snapshotRound(join(this.options.dataDirectory, '.tail', 'bases', base))
        : undefined
      unused = snapshot
      const before = snapshot ?? (await this.#runtime.settleRound())
      const committed: PlayerInputProgress = () => {
        unused = undefined
        onCommitted?.()
      }
      if (onCommitted?.step) committed.step = onCommitted.step
      this.#runtime.beginRoundRandom()
      const pacingOff = !this.#runtime.pacingEnabled
      const result =
        'text' in input
          ? await this.#runtime.submit(input.text, idempotencyKey, committed)
          : 'texts' in input
            ? await this.#runtime.turn(input.texts, idempotencyKey, committed)
            : await this.#runtime.activityAction(input.activity as ActivityRequest, committed)
      if (result.paused || this.#escaping) {
        unused = undefined
        return result
      }
      // Seal before sampling the final head, including the await before publishing it.
      if (snapshot) this.#runtime.setTailAnchored(true)
      const head = await this.#runtime.settleRound()
      if (snapshot && this.supportsHistoryRestore() && (head.headSeq > before.headSeq || 'activity' in input)) {
        this.#write({
          ...this.#selection,
          tail: {
            id: roundId,
            base,
            baseDigest: snapshot.baseDigest,
            input: structuredClone(input),
            environment,
            ...head,
            activityRandom: this.#runtime.roundRandom(),
            ...(pacingOff ? { pacing: false as const } : {}),
            selected: roundId,
            candidates: [{ id: roundId, directory: this.#selection.directory, ...head }],
          },
        })
        unused = undefined
        if (
          previous &&
          !result.error &&
          !this.#closed &&
          head.headSeq > before.headSeq &&
          previous.headSeq === before.headSeq &&
          previous.tick === before.tick
        )
          this.#deferRetirement(() => {
            if (retireTailBase(this.options.dataDirectory, previous, this.#selection, this.address) && previousTail)
              retireTailResults(this.options.dataDirectory, previousTail, this.#selection, this.address)
          })
        if (!result.error && !this.#closed) this.#runtime.prepareNextRound()
      }
      return result
    } finally {
      if (!this.#selection.tail) this.#runtime.setTailAnchored(false)
      if (unused && !this.#closed && !this.#escaping && !this.#selection.tail) {
        const attempt = { ...unused, base }
        this.#deferRetirement(() => {
          const discarded = retireTailBase(this.options.dataDirectory, attempt, this.#selection, this.address)
          if (
            discarded &&
            previous?.baseDigest &&
            previous.headSeq === attempt.headSeq &&
            previous.tick === attempt.tick
          ) {
            const { baseDigest, headSeq, tick } = previous
            this.#retryBase = { base: previous.base, baseDigest, headSeq, tick }
          }
        })
      }
    }
  }
  /** Always revoke the old turn. Only a new input can inherit an off-scene inference. */
  async #interruptIfBusy(nextPlayerInput = false): Promise<void> {
    if (this.#interrupting) throw new HostBusyError('正在受理新的输入，请稍候。')
    if (!this.#busy) return
    if (this.#regenerating) throw new HostBusyError('请等待当前操作完成。')
    this.#interrupting = true
    try {
      const state = await this.#runtime.state()
      if (!state.canInterrupt || this.#regenerating || this.#closed || this.#escaping)
        throw new HostBusyError('请等待当前操作完成。')
      this.#runtime.abortWork(nextPlayerInput)
      await this.#done
    } finally {
      this.#interrupting = false
    }
  }
  /** System work has its own normal execution request and invalidates the old replay candidate. */
  async processStimulus(afterSeq?: number): Promise<HostState> {
    this.#begin()
    try {
      this.#hold(this.#runtime)
      this.#write({ ...this.#selection, tail: null })
      await this.#runtime.settleRound()
      this.#runtime.beginRoundRandom()
      await this.#runtime.processStimulus(afterSeq)
      await this.#runtime.settleRound()
    } finally {
      this.#end()
    }
    return this.state()
  }

  async submit(text: string, idempotencyKey?: string, onCommitted?: PlayerInputProgress): Promise<HostState> {
    if (this.#busy || this.#interrupting) await this.#interruptIfBusy(true)
    await this.#run({ text }, idempotencyKey, onCommitted)
    return this.state()
  }
  /** A `line` said with an in-world action makes one turn with it, recorded and regenerated as one round. */
  async perform(
    action: HostAction,
    line?: PlayerLine,
    idempotencyKey?: string,
    onCommitted?: PlayerInputProgress,
  ): Promise<HostState> {
    const board = boardCommand(action, line)
    if (board) {
      await this.#applyBoardAction(board.occurrenceId, board.operation, onCommitted)
      return this.state()
    }
    const handoff = handoffRequest(action, idempotencyKey)
    if (handoff) {
      if (line) throw new TypeError('接力不能附带发言')
      return this.activityAction(handoff, onCommitted)
    }
    if (line !== undefined) {
      const id = String((action.parameters.definitionRef as WorldJsonObject | undefined)?.id ?? '')
      if (id.startsWith('host:')) throw new TypeError('活动管理操作不能附带发言')
      const say = '/act speak ' + JSON.stringify(line.speech),
        act = actionText(action)
      if (this.#busy || this.#interrupting) await this.#interruptIfBusy(true)
      await this.#run({ texts: line.order === 'after' ? [act, say] : [say, act] }, idempotencyKey, onCommitted)
      return this.state()
    }
    // Waiting is a turn without input, recorded and regenerated like any other.
    if (isWait(action)) {
      if (this.#busy || this.#interrupting) await this.#interruptIfBusy(true)
      await this.#run({ texts: [] }, idempotencyKey, onCommitted)
      return this.state()
    }
    if (
      action.actionType === 'interact' &&
      (action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'host:activity-quick'
    ) {
      if (this.#busy || this.#interrupting) await this.#interruptIfBusy()
      const operation = String(action.parameters.operation)
      const current = (await this.state()).activities?.find(view => view.activityKey === action.parameters.activityKey)
      if (!current || !(current.quickOperations as WorldJsonObject[] | undefined)?.some(op => op.id === operation))
        throw new TypeError('活动入口已失效，请刷新')
      return this.activityAction(
        {
          activityKey: String(current.activityKey),
          activityId: null,
          revision: 0,
          operation,
          parameters: {},
          requestId: idempotencyKey ?? randomUUID(),
        },
        onCommitted,
      )
    }
    if (
      action.actionType === 'interact' &&
      [
        'host:activity-start',
        'host:activity-retry',
        'host:activity-suspend',
        'host:activity-resume',
        'host:activity-abandon',
      ].includes(String((action.parameters.definitionRef as WorldJsonObject | undefined)?.id))
    ) {
      if (this.#busy || this.#interrupting) await this.#interruptIfBusy()
      const state = await this.state()
      const current =
        action.parameters.activityKey === undefined
          ? state.activity
          : state.activities?.find(view => view.activityKey === action.parameters.activityKey)
      if (
        !current ||
        (current.id ?? null) !== action.parameters.previousId ||
        (current.revision ?? 0) !== action.parameters.previousRevision
      )
        throw new TypeError('活动入口已失效，请刷新')
      const operation = String((action.parameters.definitionRef as WorldJsonObject).id).slice('host:activity-'.length)
      if (operation !== 'start' && action.parameters.startParameters !== undefined)
        throw new TypeError('只有开始活动可选择参与者')
      const startParameters = action.parameters.startParameters
      if (
        startParameters !== undefined &&
        (!startParameters || typeof startParameters !== 'object' || Array.isArray(startParameters))
      )
        throw new TypeError('开始参数无效')
      return this.activityAction(
        {
          ...(current.activityKey === undefined ? {} : { activityKey: String(current.activityKey) }),
          activityId: operation === 'start' ? null : String(current.id),
          revision: operation === 'start' ? 0 : Number(current.revision),
          operation,
          parameters: (startParameters as WorldJsonObject | undefined) ?? {},
          requestId: idempotencyKey ?? randomUUID(),
        },
        onCommitted,
      )
    }
    return this.submit(actionText(action), idempotencyKey, onCommitted)
  }
  async activityAction(activity: ActivityRequest, onCommitted?: PlayerInputProgress): Promise<HostState> {
    await this.#run({ activity: structuredClone(activity) }, undefined, onCommitted)
    return this.state()
  }
  #request(requestId: string, target: string, conflict: string, start: () => Promise<HostState>): Promise<HostState> {
    const prior = this.#requests.get(requestId)
    if (prior) {
      if (prior.target !== target) throw new TypeError(conflict)
      return (prior.result ?? Promise.resolve()).then(() => this.state())
    }
    if (this.#requests.size >= 4096) throw new RangeError('本会话请求过多，请重新启动。')
    const result = start().then(state => {
      // Retain the target for deduplication, not a snapshot of a possibly replaced world.
      this.#requests.set(requestId, { target })
      return state
    })
    this.#requests.set(requestId, { target, result })
    return result
  }
  regenerate(tailId: string, requestId: string): Promise<HostState> {
    return this.#request(requestId, tailId, '同一请求不能改变目标回合。', () => this.#regenerate(tailId))
  }
  async #regenerate(tailId: string): Promise<HostState> {
    if (!this.#runtime.supportsHistoryRestore()) throw new TypeError('当前外部能力不支持回退或重新生成。')
    const tail = this.#selection.tail
    if (!tail || tail.id !== tailId) throw new TypeError('只能重新生成当前世界线的末端回合。')
    return this.#changeCandidate(async signal => {
      const version = randomUUID(),
        directory = '.tail/results/' + version
      const selectedState = await this.#runtime.state()
      if (selectedState.paused) throw new HostBusyError('请先恢复 NPC。')
      if (tail.environment !== (await this.#environment()))
        throw new TypeError('世界包、脚本、规则或模型环境已改变，拒绝重新生成。')
      const head = await this.#runtime.settleRound()
      if (head.headSeq !== tail.headSeq || head.tick !== tail.tick)
        throw new TypeError('末端回合之后已有新的世界变化。')
      await restoreTail(
        join(this.options.dataDirectory, '.tail', 'bases', tail.base),
        resolve(this.options.dataDirectory, directory),
        tail.baseDigest,
      )
      durableJson(join(this.options.dataDirectory, directory, '.managed-result.json'), { version })
      this.#runtime.inheritCreatorBase(tail.base, directory)
      const feed = this.#candidateFeed()
      const candidateOptions = {
        ...this.options,
        ...feed.options,
        dataDirectory: resolve(this.options.dataDirectory, directory),
        logicalDirectory: this.options.dataDirectory,
        worldVersion: version,
        storyNodes: false,
        candidate: true,
        candidateDisplaySignal: signal,
        pacingEnabled: tail.pacing !== false,
      }
      signal.throwIfAborted()
      this.#candidate = await this.factory(candidateOptions)
      this.#hold(this.#candidate)
      this.#candidate.beginRoundRandom(tail.activityRandom)
      signal.throwIfAborted()
      const result =
        'text' in tail.input
          ? await this.#candidate.submit(tail.input.text)
          : 'texts' in tail.input
            ? await this.#candidate.turn(tail.input.texts)
            : await this.#candidate.activityAction(tail.input.activity as ActivityRequest)
      signal.throwIfAborted()
      if (result.error) throw new TypeError('候选角色处理未完成，原结果保留。')
      this.#candidate.setTailAnchored(true)
      const end = await this.#candidate.settleRound()
      // The candidate replayed the record as its prefix; keep any fresh draws after it, so a later regeneration
      // replays them instead of re-rolling.
      const drawn = this.#candidate.roundRandom()
      if (tail.environment !== (await this.#environment())) throw new TypeError('生成期间环境已改变，原结果保留。')
      signal.throwIfAborted()
      // Close/checkpoint all candidate writers, then validate a fresh runtime before the atomic selection.
      await this.#discardCandidate()
      signal.throwIfAborted()
      this.#candidate = await this.factory(candidateOptions)
      this.#hold(this.#candidate)
      this.#candidate.setTailAnchored(true)
      await this.#candidate.settleRound()
      this.#candidate.validateCognition()
      const restored = assertSettled(resolve(this.options.dataDirectory, directory), this.address)
      if (restored.headSeq !== end.headSeq || restored.tick !== end.tick)
        throw new TypeError('候选恢复改变了世界，拒绝重新生成。')
      flushTailData(resolve(this.options.dataDirectory, directory))
      signal.throwIfAborted()
      await this.#detachRuntime(selectedState)
      signal.throwIfAborted()
      const candidateId = randomUUID()
      this.#installCandidate(
        {
          directory,
          version,
          tail: {
            ...tail,
            activityRandom: drawn.length > tail.activityRandom.length ? drawn : tail.activityRandom,
            id: candidateId,
            selected: candidateId,
            ...end,
            candidates: [...this.#candidates(), { id: candidateId, directory, ...end }],
          },
        },
        feed,
      )
      await this.#keepPacingChoice()
      this.#runtime.selectWorldEventBranch()
      this.#runtime.publishPlayerFeed()
      this.#notice = '已生成新候选，原结果仍可切换。'
    })
  }
  selectCandidate(tailId: string, candidateId: string, requestId: string): Promise<HostState> {
    return this.#request(requestId, 'select:' + tailId + ':' + candidateId, '同一请求不能改变目标候选。', () =>
      this.#selectCandidate(tailId, candidateId),
    )
  }
  async #selectCandidate(tailId: string, candidateId: string): Promise<HostState> {
    if (!this.#runtime.supportsHistoryRestore()) throw new TypeError('当前外部能力不支持候选切换。')
    const tail = this.#selection.tail,
      candidates = this.#candidates()
    const target = candidates.find(candidate => candidate.id === candidateId)
    if (!tail || tail.id !== tailId || !target) throw new TypeError('只能切换当前末端回合的候选。')
    if (target.id === (tail.selected ?? tail.id)) {
      this.#begin()
      this.#end()
      return this.state()
    }
    return this.#changeCandidate(async signal => {
      const version = randomUUID()
      const selectedState = await this.#runtime.state()
      if (selectedState.paused) throw new HostBusyError('请先恢复 NPC。')
      if (tail.environment !== (await this.#environment())) throw new TypeError('环境已改变，拒绝切换候选。')
      const current = await this.#runtime.settleRound()
      if (current.headSeq !== tail.headSeq || current.tick !== tail.tick)
        throw new TypeError('末端回合之后已有新的世界变化。')
      const path = resolve(this.options.dataDirectory, target.directory)
      if (realpathSync(path) !== path) throw new TypeError('候选目录不能使用链接。')
      const head = assertSettled(path, this.address)
      if (head.headSeq !== target.headSeq || head.tick !== target.tick)
        throw new TypeError('候选世界已改变，拒绝切换。')
      // Finish the old world's jobs before opening an existing candidate with a fresh task version.
      signal.throwIfAborted()
      await this.#detachRuntime(selectedState)
      signal.throwIfAborted()
      flushTailData(this.dataDirectory)
      const feed = this.#candidateFeed()
      this.#candidate = await this.factory({
        ...this.options,
        ...feed.options,
        candidate: true,
        candidateDisplaySignal: signal,
        dataDirectory: path,
        logicalDirectory: this.options.dataDirectory,
        worldVersion: version,
        storyNodes: false,
      })
      this.#hold(this.#candidate)
      this.#candidate.setTailAnchored(true)
      const opened = await this.#candidate.settleRound()
      if (opened.headSeq !== head.headSeq || opened.tick !== head.tick)
        throw new TypeError('候选恢复改变了世界，拒绝切换。')
      this.#candidate.validateCognition()
      if (tail.environment !== (await this.#environment())) throw new TypeError('切换期间环境已改变。')
      flushTailData(path)
      signal.throwIfAborted()
      this.#installCandidate(
        {
          directory: target.directory,
          version,
          tail: { ...tail, id: randomUUID(), selected: target.id, candidates, ...head },
        },
        feed,
      )
      this.#runtime.selectWorldEventBranch()
      this.#runtime.publishPlayerFeed()
      this.#notice = '已切换回合候选。'
    })
  }
  #cancelCandidate(): void {
    this.#candidateAbort?.abort(new TypeError('候选操作已取消，原结果保留。'))
    this.#candidate?.abortForClose()
  }
  async cancelRegeneration(): Promise<HostState> {
    this.#cancelCandidate()
    // Selection closes the current world first. Read it again only after rollback has restored a live instance.
    if (this.#detached) {
      await this.#done
      if (this.#detached) throw new HostBusyError('故事线已关闭或无法恢复，请重新打开。')
    }
    return this.state()
  }
  async saveNode(title: string) {
    // Off-scene work is presented as idle; saving cancels it instead of rejecting the player.
    if (this.#busy && (await this.state()).background) await this.#interruptIfBusy()
    this.#begin()
    try {
      return await this.#runtime.saveNode(title)
    } finally {
      this.#end()
    }
  }
  async refreshMemory(): Promise<HostState> {
    if (this.#regenerating || this.#closed) throw new HostBusyError('请等待重新生成完成。')
    return this.#runtime.refreshMemory()
  }
  async cancelMemory(): Promise<HostState> {
    if (this.#regenerating || this.#busy) throw new HostBusyError('请等待当前回合完成。')
    return this.#runtime.cancelMemory()
  }
  async waitForMemory(): Promise<void> {
    await this.#runtime.waitForMemory()
  }
  async escape(): Promise<HostState> {
    if (this.#closed || this.#escaping) throw new HostBusyError('正在结束操作。')
    this.#escaping = true
    try {
      if (this.#regenerating) {
        await this.cancelRegeneration()
        await this.#done
      }
      const escaping = this.#runtime.escape()
      await this.#done
      const state = await escaping
      this.#write({ ...this.#selection, tail: null })
      return state
    } finally {
      this.#escaping = false
    }
  }
  async pause(): Promise<HostState> {
    if (this.#regenerating) throw new HostBusyError('请先取消重新生成。')
    return this.#runtime.pause()
  }
  async resume(): Promise<HostState> {
    if (this.#busy || this.#closed || this.#escaping) throw new HostBusyError('请等待当前行动完成。')
    return this.#runtime.resume()
  }
  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise
    // Publish one close promise before synchronous abort callbacks can re-enter close().
    this.#closePromise = Promise.resolve().then(async () => {
      await this.#done
      try {
        this.#drainRetirement()
      } finally {
        try {
          await this.#runtime.close()
        } finally {
          this.releaseOwner()
        }
      }
    })
    this.#shutdown.abort()
    this.#cancelCandidate()
    this.#runtime.abortForClose()
    return this.#closePromise
  }
}
