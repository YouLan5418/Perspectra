import { boardCommand, type BoardOperation } from './notice-commission.ts'
import type { NoticeRegistration } from './notice-registration.ts'
import { readPacingPreference } from './pacing-preference.ts'
import { Context } from '@deepseek-ai/cordis'
import { RuntimeDirector, directorHash, type DirectorPublicationResult } from './runtime-director.ts'
import type { GroundScope } from './director-actions.ts'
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
} from './http-server.ts'
import type { WorldHostOptions, WorldHostCore } from './world-runtime.ts'
import { ExternalTurnNotAdmitted, type ExternalCharacterControl } from './external-character-control.ts'
import type { RuntimeModel, RuntimeRole } from '../model-connections.ts'
import type { ActivityRequest } from '@perspectra/sdk/contracts'

type Factory = (options: WorldHostOptions) => Promise<WorldHostCore>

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
  #busy = false
  #interrupting = false
  #closed = false
  #escaping = false
  #candidate: WorldHostCore | undefined
  #cancelled = false
  #regenerating = false
  #done: Promise<void> = Promise.resolve()
  #finish: (() => void) | undefined
  #notice = ''
  #closePromise: Promise<void> | undefined
  #requests = new Map<string, { target: string; result?: Promise<HostState> }>()
  #directorContext: Context | undefined
  #director: RuntimeDirector | undefined
  #directorPublishing = false
  #directorLoad: DirectorPublicationResult | undefined
  #directorFallbackView: HostState | undefined
  #presentationGeneration = randomUUID()

  get #directorReloadFailed() {
    return this.#directorLoad?.status === 'load-failed'
  }

  /** Internal view/connection fencing, not a save identity or a client wire field. */
  get presentationGeneration() {
    return this.#presentationGeneration
  }

  directorPresentation(view: import('@perspectra/frontend').PlayerView) {
    return this.carrierAvailable ? this.#runtime.directorPresentation(view) : []
  }

  get carrierAvailable() {
    return !this.#closed && !this.#directorLoad
  }

  /** Local Agent interface; intentionally not forwarded by the public player HTTP server. */
  get director() {
    if (!this.options.runtimeCreation || !this.#noticeHost().hasRuntimeCreation)
      throw new TypeError('此故事线未开启运行时创造')
    if (!this.#director) {
      this.#directorContext = new Context()
      this.#director = new RuntimeDirector(
        this.#directorContext,
        () => this.#noticeHost().directorInspection(),
        proposal => this.#noticeHost().directorPreview(proposal),
      )
    }
    return this.#director
  }

  directorAgentInspection(scope: GroundScope) {
    if (!this.options.runtimeCreation) throw new TypeError('此故事线未开启运行时创造')
    return this.#noticeHost().directorInspection(scope)
  }

  directorReview() {
    if (this.#closed) throw new TypeError('当前会话已关闭')
    if (this.#directorLoad) return { pending: [], publication: { ...this.#directorLoad } }
    return { pending: RuntimeDirector.reviews(this.director), publication: null }
  }

  withdrawDirector(ticket: string): boolean {
    return RuntimeDirector.withdraw(this.director, ticket)
  }

  /** Authoritative read-back is available to the owner even if the new mount failed. */
  directorPublicationStatus(requestId: string): DirectorPublicationResult | undefined {
    if (!this.options.runtimeCreation || this.#closed) throw new TypeError('当前宿主未授权运行时创作')
    if (this.#directorLoad?.requestId === requestId) return { ...this.#directorLoad }
    const receipt = this.#runtime.directorPublicationReceipt(requestId)
    return receipt && { ...receipt, status: 'loaded' }
  }

  /** Trusted owner confirmation. Never hand to the proposing Agent. */
  async confirmDirector(ticket: string): Promise<DirectorPublicationResult> {
    const director = this.director
    const request = RuntimeDirector.take(director, ticket)
    this.#begin()
    this.#directorPublishing = true
    const previous = this.#runtime
    try {
      const fallback = await previous.state()
      let publication
      try {
        publication = await previous.publishDirector(request)
      } catch (error) {
        const committed = previous.directorPublicationReceipt(request.proposal.id)
        if (!committed || committed.proposalHash !== directorHash(request.proposal)) throw error
        publication = { receipt: committed, reload: true }
      }
      RuntimeDirector.finish(director, ticket)
      const receipt = publication.receipt
      if (!publication.reload) return { ...receipt, status: 'loaded' }
      // From this point the old mount is no longer served for input, device work or fresh projections.
      const { directorPortrait: _oldPortrait, ...safeView } = fallback
      this.#directorFallbackView = safeView
      this.#directorLoad = { ...receipt, status: 'committed-pending-load' }
      const feed = this.#candidateFeed()
      try {
        await previous.close()
        if (this.#closed) return { ...this.#directorLoad }
        if (this.#selection.tail) this.#write({ ...this.#selection, tail: null })
        this.#requests.clear()
        this.#runtime = await this.factory({
          ...this.options,
          ...feed.options,
          dataDirectory: this.dataDirectory,
          logicalDirectory: this.options.dataDirectory,
          // The same anchored save must preserve deviceScope and terminal deduplication.
          worldVersion: this.#selection.version,
        })
        this.#presentationGeneration = this.#runtime.generation
        this.#directorLoad = undefined
        feed.open()
        // A failing subscriber does not undo a successfully loaded, authoritative mount.
        try {
          this.#runtime.publishPlayerFeed()
        } catch {
          console.warn('[director] player feed refresh failed')
        }
        this.#directorFallbackView = undefined
        this.#notice = '创作内容已加入当前故事线。'
        return { ...receipt, status: 'loaded' }
      } catch {
        this.#directorLoad = { ...receipt, status: 'load-failed' }
        return { ...this.#directorLoad }
      }
    } finally {
      this.#directorPublishing = false
      this.#end()
    }
  }

  #allowsTailRestore() {
    return !this.#runtime.hasRuntimeCreation && this.#runtime.supportsHistoryRestore()
  }
  protected constructor(
    readonly options: WorldHostOptions,
    readonly factory: Factory,
    runtime: WorldHostCore,
    selection: TailSelection,
    readonly releaseOwner: () => void,
  ) {
    this.#runtime = runtime
    this.#selection = selection
  }
  static async open(options: WorldHostOptions, factory: Factory): Promise<TailRoundRuntime> {
    const root = resolve(options.dataDirectory),
      release = ownStoryline(root)
    try {
      const saved = readTailSelection(root)
      const selection = saved ?? { directory: '.', version: randomUUID(), tail: null }
      const runtime = await factory({
        ...options,
        dataDirectory: resolve(root, selection.directory),
        logicalDirectory: root,
        worldVersion: selection.version,
      })
      const owner = new TailRoundRuntime({ ...options, dataDirectory: root }, factory, runtime, selection, release)
      try {
        owner.#startingEnvironment = await owner.#environment()
        // Opt-in Director sessions pin the scope before a device can observe or execute any work.
        if (options.runtimeCreation && !saved) owner.#write(selection)
        else if (runtime.hasRuntimeCreation && selection.tail) owner.#write({ ...selection, tail: null })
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
    const live = () => this.carrierAvailable && this.#runtime === mounted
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
    const live = () => this.carrierAvailable && this.#runtime === mounted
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
    if (
      this.#directorReloadFailed ||
      this.#busy ||
      this.#closed ||
      this.#escaping ||
      this.#regenerating ||
      this.#interrupting
    )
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
  async #applyBoardAction(occurrenceId: string, operation: BoardOperation, onCommitted?: () => void) {
    const host = this.#noticeHost(),
      previous = this.#selection
    this.#begin()
    host.holdCognition()
    try {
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
      host.releaseCognition()
      this.#end()
    }
  }

  requestInspection(enabled?: boolean) {
    if (this.#directorLoad || this.#directorPublishing || this.#closed || this.#regenerating || this.#interrupting)
      throw new HostBusyError('请等待世界切换完成。')
    return this.#runtime.requestInspection(enabled)
  }
  creatorRecords(query: import('./creator-records.ts').CreatorRecordsQuery = {}) {
    if (this.#directorLoad || this.#directorPublishing || this.#closed || this.#regenerating || this.#interrupting)
      throw new HostBusyError('请等待世界切换完成。')
    return this.#runtime.creatorRecords(query)
  }
  creatorHistory(query: import('./creator-history.ts').CreatorHistoryQuery = {}) {
    if (this.#directorLoad || this.#directorPublishing || this.#closed || this.#regenerating || this.#interrupting)
      throw new HostBusyError('请等待世界切换完成。')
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
    if (this.#directorLoad || this.#directorPublishing || this.#closed || this.#regenerating || this.#interrupting)
      throw new HostBusyError('请等待世界切换完成。')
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
    if (this.#directorLoad || this.#directorPublishing || this.#closed || this.#regenerating || this.#interrupting)
      throw new HostBusyError('请等待世界切换完成。')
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
    const current = this.#runtime
    let state = this.#directorFallbackView ?? (await current.state())
    if (current !== this.#runtime && !this.#directorFallbackView) state = await this.#runtime.state()
    if (this.#directorFallbackView) {
      const message = this.#directorReloadFailed
        ? '创作内容已发布，待重新打开同一存档恢复。'
        : '创作内容已保存，正在加载。'
      return {
        ...this.#directorFallbackView,
        availableActions: [],
        boardChoices: [],
        canWait: false,
        canInterrupt: false,
        background: false,
        responders: [],
        busy: true,
        error: false,
        phaseLabel: message,
        notice: message,
        playerFeedback: { phase: message, message },
        tailRound: { id: null, worldVersion: this.#selection.version, canRegenerate: false, regenerating: false },
      }
    }
    const canInterrupt =
      state.canInterrupt === true &&
      !this.#directorPublishing &&
      !this.#interrupting &&
      !this.#regenerating &&
      !this.#closed &&
      !this.#escaping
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
              this.#allowsTailRestore() && !this.#busy && !this.#closed && !this.#escaping && !state.paused,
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
  #begin(): void {
    if (this.#directorReloadFailed) throw new HostBusyError('创作内容已发布，请重新打开同一存档恢复。')
    if (this.#busy || this.#closed || this.#escaping) throw new HostBusyError('请等待当前行动完成。')
    this.#busy = true
    this.#notice = ''
    this.#done = new Promise<void>(done => {
      this.#finish = done
    })
  }
  #end(): void {
    this.#busy = false
    this.#finish?.()
    this.#finish = undefined
  }
  #write(selection: TailSelection): void {
    durableJson(join(this.options.dataDirectory, 'current-world.json'), selection)
    this.#selection = selection
    this.#retryBase = undefined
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
  async #run(input: TailRecord['input'], idempotencyKey?: string, onCommitted?: () => void): Promise<HostState> {
    this.#begin()
    this.#runtime.holdCognition()
    const roundId = randomUUID(),
      base = randomUUID()
    const previous = this.#selection.tail ?? this.#retryBase
    let unused: Awaited<ReturnType<WorldHostCore['snapshotRound']>> | undefined
    try {
      if ((await this.#runtime.state()).paused) throw new HostBusyError('请先恢复 NPC。')
      // The executor's loaded pack/config is immutable. Recheck disk/code only at replay boundaries.
      const environment = this.#startingEnvironment
      // Old eligibility is invalidated durably BEFORE the next world operation.
      this.#write({ ...this.#selection, tail: null })
      const snapshot = this.#allowsTailRestore()
        ? await this.#runtime.snapshotRound(join(this.options.dataDirectory, '.tail', 'bases', base))
        : undefined
      unused = snapshot
      const before = snapshot ?? (await this.#runtime.settleRound())
      const committed = () => {
        unused = undefined
        onCommitted?.()
      }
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
      const head = await this.#runtime.settleRound()
      if (snapshot && this.#allowsTailRestore() && (head.headSeq > before.headSeq || 'activity' in input)) {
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
          retireTailBase(this.options.dataDirectory, previous, this.#selection, this.address)
      }
      return result
    } finally {
      if (unused && !this.#closed && !this.#escaping && !this.#selection.tail) {
        const discarded = retireTailBase(this.options.dataDirectory, { ...unused, base }, this.#selection, this.address)
        if (discarded && previous?.baseDigest && previous.headSeq === unused.headSeq && previous.tick === unused.tick) {
          const { baseDigest, headSeq, tick } = previous
          this.#retryBase = { base: previous.base, baseDigest, headSeq, tick }
        }
      }
      this.#runtime.releaseCognition()
      this.#end()
    }
  }
  /** A new player input or action cancels unfinished NPC work; committed results stay. */
  async #interruptIfBusy(): Promise<void> {
    if (this.#directorLoad || this.#directorPublishing) throw new HostBusyError('请等待当前世界加载完成。')
    if (this.#interrupting) throw new HostBusyError('正在受理新的输入，请稍候。')
    if (!this.#busy) return
    this.#interrupting = true
    try {
      const state = await this.#runtime.state()
      if (!state.canInterrupt || this.#regenerating || this.#closed || this.#escaping)
        throw new HostBusyError('请等待当前操作完成。')
      this.#runtime.abortWork()
      await this.#done
    } finally {
      this.#interrupting = false
    }
  }
  /** System work has its own normal execution request and invalidates the old replay candidate. */
  async processStimulus(afterSeq?: number): Promise<HostState> {
    this.#begin()
    this.#runtime.holdCognition()
    try {
      this.#write({ ...this.#selection, tail: null })
      await this.#runtime.settleRound()
      this.#runtime.beginRoundRandom()
      await this.#runtime.processStimulus(afterSeq)
      await this.#runtime.settleRound()
    } finally {
      this.#runtime.releaseCognition()
      this.#end()
    }
    return this.state()
  }

  async submit(text: string, idempotencyKey?: string, onCommitted?: () => void): Promise<HostState> {
    if (this.#busy || this.#interrupting) await this.#interruptIfBusy()
    await this.#run({ text }, idempotencyKey, onCommitted)
    return this.state()
  }
  /** A `line` said with an in-world action makes one turn with it, recorded and regenerated as one round. */
  async perform(
    action: HostAction,
    line?: PlayerLine,
    idempotencyKey?: string,
    onCommitted?: () => void,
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
      if (this.#busy || this.#interrupting) await this.#interruptIfBusy()
      const say = '/act speak ' + JSON.stringify(line.speech),
        act = actionText(action)
      await this.#run({ texts: line.order === 'after' ? [act, say] : [say, act] }, idempotencyKey, onCommitted)
      return this.state()
    }
    if (this.#busy || this.#interrupting) await this.#interruptIfBusy()
    // Waiting is a turn without input, recorded and regenerated like any other.
    if (isWait(action)) {
      await this.#run({ texts: [] }, idempotencyKey, onCommitted)
      return this.state()
    }
    if (
      action.actionType === 'interact' &&
      (action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'host:activity-quick'
    ) {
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
          requestId: randomUUID(),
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
          requestId: randomUUID(),
        },
        onCommitted,
      )
    }
    return this.submit(actionText(action), idempotencyKey, onCommitted)
  }
  async activityAction(activity: ActivityRequest, onCommitted?: () => void): Promise<HostState> {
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
    if (!this.#allowsTailRestore()) throw new TypeError('当前能力或运行时创造模式不支持末轮重新生成。')
    const tail = this.#selection.tail
    if (!tail || tail.id !== tailId) throw new TypeError('只能重新生成当前世界线的末端回合。')
    this.#begin()
    this.#regenerating = true
    this.#cancelled = false
    const previous = this.#selection,
      version = randomUUID(),
      directory = '.tail/results/' + version
    let oldClosed = false,
      selected = false
    this.#runtime.holdCognition()
    try {
      if ((await this.#runtime.state()).paused) throw new HostBusyError('请先恢复 NPC。')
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
        pacingEnabled: tail.pacing !== false,
      }
      this.#candidate = await this.factory(candidateOptions)
      this.#candidate.holdCognition()
      this.#candidate.beginRoundRandom(tail.activityRandom)
      if (this.#cancelled || this.#closed) throw new TypeError('重新生成已取消，原结果保留。')
      const result =
        'text' in tail.input
          ? await this.#candidate.submit(tail.input.text)
          : 'texts' in tail.input
            ? await this.#candidate.turn(tail.input.texts)
            : await this.#candidate.activityAction(tail.input.activity as ActivityRequest)
      if (this.#cancelled || this.#closed) throw new TypeError('重新生成已取消，原结果保留。')
      if (result.error) throw new TypeError('候选角色处理未完成，原结果保留。')
      const end = await this.#candidate.settleRound()
      // The candidate replayed the record as its prefix; keep any fresh draws after it, so a later regeneration
      // replays them instead of re-rolling.
      const drawn = this.#candidate.roundRandom()
      if (tail.environment !== (await this.#environment())) throw new TypeError('生成期间环境已改变，原结果保留。')
      if (this.#cancelled || this.#closed) throw new TypeError('重新生成已取消，原结果保留。')
      // Close/checkpoint all candidate writers, then validate a fresh runtime before the atomic selection.
      await this.#candidate.close()
      this.#candidate = undefined
      this.#candidate = await this.factory(candidateOptions)
      this.#candidate.holdCognition()
      await this.#candidate.settleRound()
      this.#candidate.validateCognition()
      assertSettled(resolve(this.options.dataDirectory, directory), this.address)
      flushTailData(resolve(this.options.dataDirectory, directory))
      if (this.#cancelled || this.#closed) throw new TypeError('重新生成已取消，原结果保留。')
      await this.#runtime.close()
      oldClosed = true
      if (this.#cancelled || this.#closed) throw new TypeError('重新生成已取消，原结果保留。')
      const candidateId = randomUUID()
      this.#write({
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
      })
      selected = true // no awaits between the durable commit point and installing the matching runtime
      this.#runtime = this.#candidate
      this.#candidate = undefined
      await this.#keepPacingChoice()
      this.#runtime.selectWorldEventBranch()
      feed.open()
      this.#runtime.publishPlayerFeed()
      this.#regenerating = false
      this.#runtime.releaseCognition()
      this.#notice = '已生成新候选，原结果仍可切换。'
    } catch (error) {
      if (!selected && oldClosed && !this.#closed)
        this.#runtime = await this.factory({
          ...this.options,
          dataDirectory: resolve(this.options.dataDirectory, previous.directory),
          logicalDirectory: this.options.dataDirectory,
          worldVersion: previous.version,
        })
      this.#notice = error instanceof Error ? error.message : '重新生成失败，原结果保留。'
      throw error
    } finally {
      await this.#candidate?.close()
      this.#candidate = undefined
      this.#runtime.releaseCognition()
      this.#regenerating = false
      this.#end()
    }
    return this.state()
  }
  selectCandidate(tailId: string, candidateId: string, requestId: string): Promise<HostState> {
    return this.#request(requestId, 'select:' + tailId + ':' + candidateId, '同一请求不能改变目标候选。', () =>
      this.#selectCandidate(tailId, candidateId),
    )
  }
  async #selectCandidate(tailId: string, candidateId: string): Promise<HostState> {
    if (!this.#allowsTailRestore()) throw new TypeError('当前能力或运行时创造模式不支持候选切换。')
    const tail = this.#selection.tail,
      candidates = this.#candidates()
    const target = candidates.find(candidate => candidate.id === candidateId)
    if (!tail || tail.id !== tailId || !target) throw new TypeError('只能切换当前末端回合的候选。')
    if (target.id === (tail.selected ?? tail.id)) {
      this.#begin()
      this.#end()
      return this.state()
    }
    this.#begin()
    this.#regenerating = true
    this.#cancelled = false
    const previous = this.#selection,
      version = randomUUID()
    let oldClosed = false
    this.#runtime.holdCognition()
    try {
      if ((await this.#runtime.state()).paused) throw new HostBusyError('请先恢复 NPC。')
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
      await this.#runtime.close()
      oldClosed = true
      flushTailData(this.dataDirectory)
      const feed = this.#candidateFeed()
      this.#candidate = await this.factory({
        candidate: true,
        ...this.options,
        ...feed.options,
        dataDirectory: path,
        logicalDirectory: this.options.dataDirectory,
        worldVersion: version,
        storyNodes: false,
      })
      this.#candidate.holdCognition()
      const opened = await this.#candidate.settleRound()
      if (opened.headSeq !== head.headSeq || opened.tick !== head.tick)
        throw new TypeError('候选恢复改变了世界，拒绝切换。')
      this.#candidate.validateCognition()
      if (tail.environment !== (await this.#environment())) throw new TypeError('切换期间环境已改变。')
      flushTailData(path)
      if (this.#cancelled || this.#closed) throw new TypeError('候选切换已取消，原结果保留。')
      this.#write({
        directory: target.directory,
        version,
        tail: { ...tail, id: randomUUID(), selected: target.id, candidates, ...head },
      })
      this.#runtime = this.#candidate
      this.#candidate = undefined
      this.#runtime.selectWorldEventBranch()
      feed.open()
      this.#runtime.publishPlayerFeed()
      this.#regenerating = false
      this.#notice = '已切换回合候选。'
    } catch (error) {
      if (oldClosed && !this.#closed)
        this.#runtime = await this.factory({
          ...this.options,
          dataDirectory: resolve(this.options.dataDirectory, previous.directory),
          logicalDirectory: this.options.dataDirectory,
          worldVersion: previous.version,
        })
      this.#notice = error instanceof Error ? error.message : '候选切换失败，原结果保留。'
      throw error
    } finally {
      await this.#candidate?.close()
      this.#candidate = undefined
      this.#runtime.releaseCognition()
      this.#regenerating = false
      this.#end()
    }
    return this.state()
  }
  async cancelRegeneration(): Promise<HostState> {
    if (this.#regenerating) {
      this.#cancelled = true
      this.#candidate?.abortWork()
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
    if (this.#directorLoad || this.#directorPublishing || this.#regenerating || this.#closed)
      throw new HostBusyError('请等待当前世界加载完成。')
    return this.#runtime.refreshMemory()
  }
  async cancelMemory(): Promise<HostState> {
    if (this.#directorLoad || this.#regenerating || this.#busy) throw new HostBusyError('请等待当前回合完成。')
    return this.#runtime.cancelMemory()
  }
  async waitForMemory(): Promise<void> {
    await this.#runtime.waitForMemory()
  }
  async escape(): Promise<HostState> {
    if (this.#directorLoad || this.#directorPublishing || this.#closed || this.#escaping)
      throw new HostBusyError('正在结束操作。')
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
    if (this.#directorLoad || this.#directorPublishing || this.#regenerating)
      throw new HostBusyError('请先取消重新生成或重新打开世界。')
    return this.#runtime.pause()
  }
  async resume(): Promise<HostState> {
    if (this.#directorReloadFailed || this.#busy || this.#closed || this.#escaping)
      throw new HostBusyError('请等待当前行动完成。')
    return this.#runtime.resume()
  }
  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise
    this.#closed = true
    this.#cancelled = true
    this.#candidate?.abortWork()
    this.#runtime.abortWork()
    this.#closePromise = (async () => {
      await this.#done
      try {
        await this.#runtime.close()
      } finally {
        try {
          await this.#directorContext?.fiber.dispose()
        } finally {
          this.releaseOwner()
        }
      }
    })()
    return this.#closePromise
  }
}
