import { linkActorTrees } from '../actor-trees.ts'
import { lockedPackAsset } from './pack-modules.ts'
import { initializeGameplay, mountActivitiesAndPacing, prepareGameplayAdapters } from './world-gameplay.ts'
import type { ReflectionConfig } from '@perspectra/providers/mind'
import { createCharacterRecallQueries } from './character-recall-queries.ts'
import { characterExecutionResult } from './execution-feedback.ts'
import { boardCommand, type BoardOperation } from './notice-commission.ts'
import { prepareWorld, type PreparedWorld } from './world-preparation.ts'
import { createWorldCast } from './world-cast.ts'
import { beginSaveInitialization, finishSaveInitialization } from '../save-preflight.ts'
import {
  openWorldProviders,
  openWorldModel,
  openCharacterLoop,
  type OpenWorldProvider,
  type OpenedMechanisms,
} from './world-providers.ts'
import type { ExecutionCycleBudget, ExecutionCycleResult, KnowledgeInstance } from '@perspectra/sdk'
import type { PackContent } from './pack-content.ts'
import { loadReflectionConfig } from './reflection-source.ts'
import { readPacingPreference, writePacingPreference } from './pacing-preference.ts'
import {
  addressPriority,
  roleLoopProvider,
  assembleRoleplay,
  composeModelChannel,
  isContextForwarder,
  officialPolicies,
  type WorldComposition,
} from '../official-bundle.ts'
import { RequestInspector, type ChatCallObservation, type ChatProvider } from '@perspectra/providers/chat'
import { CreatorRecords, type CreatorRecordsQuery } from './creator-records.ts'
import { type CreatorHistoryQuery } from './creator-history.ts'
import {
  type DecisionMetrics,
  type CreatorInspectionQuery,
  type CreatorInspectionSnapshot,
} from './creator-inspection.ts'
import {
  currentLocation,
  currentCharacterLifecycle,
  RulebookRegistry,
  type ActionAffordance,
  type CompiledWorldManifest,
} from '@perspectra/core/kernel'
import {
  playSettings,
  DEFAULT_READING,
  DEFAULT_AUDIO,
  type PlaySettings,
  type ReadingPreferences,
  type AudioPreferences,
} from '../play-settings.ts'
import type { RuntimeRoleModels } from '../model-connections.ts'
import { readNoticeCatalog, registerNotice, type NoticeRegistration } from './notice-registration.ts'
import { TailRoundRuntime } from './tail-runtime.ts'
import { HostRound, observeExperiment, type HostRoundKind } from './host-round.ts'
import { tailEnvironmentIdentity } from './tail-environment-identity.ts'
import { recoverAcceptedPlayerWork, restoreStoryMemory } from './world-recovery.ts'
import { assertSettled, snapshotTail, TailSnapshotCache } from '../tail-storage.ts'
import { hasUnsettledExternalActions, unpairedExternalHistory } from '../external-history.ts'
import {
  clearPendingRestoreCheckpoints,
  readExternalCheckpoints,
  RESTORE_CHECKPOINTS_FILE,
  type ExternalCheckpointRecord,
} from '../external-checkpoints.ts'
import {
  CharacterTurn,
  ExecutionModelAccount,
  withDecisionObservation,
  canActivateCharacter,
  mindProjection,
  characterVisibleItems,
  recentExecutionContext,
  createSchedulerRound,
  SceneDecisionService,
  WorldApplication,
  type ActivationTurn,
  type WorldExecutionEngine,
  type ExecutionCycleControl,
  type ExecutionSchedulerRound,
  type ExecutionRoundRunner,
  type ReflectionCandidate,
  type WorldExecutionResources,
  executeWorldRound,
  executeSchedulerRound,
  recordExecutionModelObservation,
  recordExecutionModelAttempt,
  withoutExecutionObservation,
  type DecisionInvocation,
  type CharacterTurnResult,
  type TurnQuery,
} from '@perspectra/core'
import { saveStoryNode, readStoryNodes } from '../story-nodes.ts'
import { activityWorldFromEvents, type ActivityWorld } from '../gameplay/world-view.ts'
import type { ActivityPolicy, ActivityRequest, ActivityState } from '@perspectra/sdk/contracts'
import {
  guardedDecision,
  guardedMemory,
  DecisionHistory,
  sendModel,
  type DecisionParts,
  type ReportPluginFailure,
} from './character-decision.ts'
import { OffsceneInference } from './offscene-inference.ts'
import { guardedRules, layeredCoreRules } from './rule-layers.ts'
import { WorldAdapters } from './world-adapters.ts'
import type { ActivitiesRuntime } from './activities-runtime.ts'
import { pluginSetChanges, readPluginSet, writePluginSet } from './plugin-set.ts'
import {
  assertSavedOperationBindings,
  collectOperationBindings,
  type SavedOperationBinding,
} from './operation-binding-recovery.ts'
import { decisionCandidates, inspectOperations, type CandidateSnapshot } from './creator-operations.ts'
import { mountedCapabilities, runtimeCapabilities, type RuntimeCapability } from './creator-capabilities.ts'
import { creatorHistorySnapshot, creatorInspectionSnapshot, type CreatorQueryHost } from './creator-queries.ts'
import {
  activityEntry,
  ordinaryActivityKey,
  playerInputKey,
  quickActivityKeys,
  routeGameplayInput,
} from './player-input.ts'
import { projectLogicalTime, projectStatus, withMessageActions } from './gameplay-projection.ts'
import { createActivityRound } from './activity-round.ts'
import { createAutonomyRound, autonomyWakeupSource } from './autonomy-round.ts'
import {
  activityNotice,
  autonomyNotice,
  playerResolutionNotice,
  reactionNotice,
  type RoundStatus,
} from './round-notices.ts'
export { providerFailureNotice } from './round-notices.ts'
import type { ActivityDefinitionView, AutoStartEvaluation } from '@perspectra/sdk/contracts'
import { pauseRounds } from '../gameplay/status-state.ts'
import type { StatusDefinition, StatusOperation, StatusTruth } from '@perspectra/sdk/contracts'
import type { AutonomousRole } from '@perspectra/sdk/contracts'
import { readFileSync, realpathSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { resolve, relative, basename } from 'node:path'
import {
  brandId,
  MESSAGE_DEFINITION_ID,
  hashWorldJson,
  resolutionAuthority,
  type CharacterId,
  type CharacterView,
  type StoredWorldEvent,
  playerRoundNumber,
  type WorldJsonObject,
  type WorldAddress,
  type WorldId,
} from '@perspectra/sdk/contracts'
import {
  CharacterViewBuilder,
  CharacterRuntimeAvailabilityService,
  PlayerInputJobs,
  readExternalActionSummary,
  WriterLeaseService,
  WorldStore,
} from '@perspectra/core/store'
import {
  handoffRequest,
  actionText,
  HostBusyError,
  isWait,
  type HostAction,
  type HostRuntime,
  type HostState,
  type PlayerLine,
  type PlayerInputProgress,
} from './http-server.ts'
import { PlayerReadout } from './player-readout.ts'
import { modelCharacters, playerMessages, playerTranscript } from './player-transcript.ts'
import { DEFAULT_RUNTIME_TUNING, type RuntimeTuning } from './runtime-tuning.ts'
import { type EventWake, eventWakeupsPerWindow, WorldEventRuntime } from './world-events.ts'
import { activateEventWake } from './world-event-wake.ts'
import { pluginDirectories, PluginStorageOwners } from './plugin-storage.ts'
import {
  CapabilitySession,
  ExternalResultUnknownError,
  type CapabilityCatalog,
  type CapabilityHostWorld,
} from '../host-capabilities.ts'
import { ExternalTurnNotAdmitted, type ExternalTurnBlock } from './external-character-control.ts'
import { CORE_MEMORY_ID, llmTimeoutMs, type HostSeams, type ModelOptions } from '../official-bundle.ts'
import { playerSchedulerSummary } from './scheduler-result.ts'
import { createWorldReader } from './world-reader.ts'
import { combineExecutionSignals, type WorldInstanceScope } from '@perspectra/core/runtime'
import {
  callPluginOpen,
  callPluginSync,
  createPluginCallContext,
  HostCallbackErrors,
  hostCallback,
  hostCallbackAsync,
  invalidPluginResult,
  isPluginFault,
  publicPluginFailure,
  PluginFaultError,
  requirePluginObject,
  type PluginCallContext,
} from './plugin-runtime.ts'
import type {
  DecisionInstance,
  LlmInstance,
  LlmTransportInstance,
  MemoryInstance,
  RulesInstance,
  SchedulerInstance,
  SchedulerResult,
  WakeupSource,
  WorldServices,
} from '@perspectra/sdk'

/** Per-host only. Resource deadlines, leases and authentication keep their real clocks. */
export interface ExperimentSource {
  readonly onFormatFailure?: (event: import('./decision-format.ts').FormatFailure) => void
  readonly reflection?: (
    actorId: string,
    call: import('@perspectra/sdk').LlmCall,
    signal: AbortSignal,
    asOfWorldSeq: number,
    locations: ReadonlyMap<string, string>,
    context: WorldJsonObject,
  ) => Promise<unknown>
  readonly habitMoves?: boolean
  /** Identifiers only. The script's exception, inputs and stack remain private. */
  readonly pluginFailure?: (plugin: string, operation: string, actor?: string) => void
  readonly treeVisit?: (entry: import('../official-pack-metadata.ts').ActorVisit) => void
  readonly opportunities?: ReadonlyMap<CharacterId, number>
  readonly activeNow?: () => number
  readonly resume?: {
    last: number
    due: number | null
    cooldowns: [string, number][]
    opportunities?: [CharacterId, number][]
    mind?: 'reflect' | 'move-habits'
    reflections?: { through: number; pending: [CharacterId, ReflectionCandidate][]; attempts: [CharacterId, number][] }
    contacts?: { pending: [CharacterId, number[]][]; seen: number[]; conflicts: [CharacterId, readonly number[]][] }
  }
  random(source: string): number
  now(): number
  wakeAt(timestamp: number): number
}

export interface WorldHostOptions extends Omit<ModelOptions, 'models' | 'playSettings'> {
  /** Isolated workspaces may omit the automatic regeneration copy. */
  readonly tailBackup?: boolean
  readonly onCycleOpened?: (kind: HostRoundKind) => void
  /** Opened as a regeneration candidate; told to plugins through WorldServices. */
  readonly candidate?: boolean
  readonly experiment?: ExperimentSource
  /** A candidate may be awaiting its first display before the owner has the instance. */
  readonly candidateDisplaySignal?: AbortSignal
  readonly models: RuntimeRoleModels
  readonly playSettings?: PlaySettings
  readonly capabilities?: CapabilityCatalog
  /** The implementation in force for each replaceable seam; defaults to the official bundle. */
  readonly plugins?: Partial<HostSeams>
  /** Complete entry selection; omitted optional mechanisms stay disabled. Do not combine with plugins. */
  readonly composition?: WorldComposition
  /** Receives the player's transcript after each projection; read-only, it cannot affect the world. */
  readonly playerFeed?: { publish(transcript: HostState['transcript']): void }
  readonly dataDirectory: string
  /** The v5 Pack directory: the world the author wrote, compiled here with the Host's installed packages. */
  readonly packPath: string
  /** Only used at Genesis. Existing saves always supply their own address. */
  readonly worldId?: WorldId
  readonly layerPaths?: readonly string[]
  readonly revisionStoreDirectory?: string
  readonly allowPackUpgrade?: boolean
  readonly reading?: ReadingPreferences
  readonly appearance?: 'system' | 'light' | 'dark'
  /** Expression names each character may pick per segment, from the pack's stage.json. */
  readonly stageExpressions?: Readonly<Record<string, readonly string[]>>
  readonly audio?: AudioPreferences
  readonly tuning?: RuntimeTuning
  readonly storyNodes?: boolean
  readonly storyParentNodeId?: string
  readonly worldVersion?: string
  readonly logicalDirectory?: string
  /** Replays a round with the pacing switch it was played with; otherwise the player's kept choice. */
  readonly pacingEnabled?: boolean
  /** Experiment control for comparing the former wave scheduler with dynamic dispatch. */
  readonly serialScheduling?: boolean
  /** Per-resource cleanup bound for this world instance; primarily used by lifecycle tests. */
  readonly executionBudget?: Partial<ExecutionCycleBudget>
  readonly providerCleanupTimeoutMs?: number
  /** Measurement control: ordinary work stays dynamic, autonomy waits for it to finish. */
  readonly stagedAutonomy?: boolean
  /** Explicit compact profile with numbered choices. Native OpenAI Chat otherwise keeps the original tools. */
  readonly frozenContext?: { readonly softLimitTokens: number }
  /** Private, explicitly selected reviewer. Independent of the long-term memory provider. */
  readonly attention?: import('../memory-composition.ts').AttentionConfig
  /** Opt in to the local settlement pass. No interaction is implicitly trusted. */
  readonly habitExecution?: Pick<Parameters<WorldApplication['settleHabits']>[0], 'lowRiskInteractions'>
  /** Experiment only: one bounded decision after a pre-action publication; default off. */
  readonly continueAfterPublish?: boolean
  readonly beforeActionExpression?: boolean
  /** Read-only recent execution presentation; no planning calls or persistent strategy. */
  readonly recentExecutionEvidence?: boolean
  /** Optional read-only queries merged with the built-in self-recall queries for batch/native_multi turns. */
  readonly queries?: ReadonlyMap<string, TurnQuery>
  /** Maximum concurrent read steps per activation (defaults to CharacterTurn's limit). */
  readonly maxReadSteps?: number
}

export type WorldHostCoreOptions = WorldHostOptions & { readonly composition: WorldComposition }

/** Whether a Pack directory is a v5 source, which is the one this runtime plays. */
export function isV5SourcePackDirectory(packPath: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(resolve(packPath, 'worldpack.source.json'), 'utf8')) as {
      readonly sourceSchemaVersion?: string
    }
    return manifest.sourceSchemaVersion === 'worldpack-source/v5'
  } catch {
    return false
  }
}

/** A scoped operation can limit only responses to its own committed observations. */
interface ResponseLimit {
  readonly afterSeq: number
  readonly throughSeq: number
  readonly allowed: readonly string[]
}

type ScopedReactions =
  | { readonly speechListeners: readonly string[] }
  | { readonly operationResponders: readonly ResponseLimit[] }

/** What one committed player input means for its turn: whether to go on, and whether anyone reacts. */
interface InputOutcome {
  readonly accepted: boolean
  readonly react: boolean
  readonly speechListeners?: readonly string[]
  readonly notice?: string
}

function waitForWorkOrAbort(work: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort)
      resolve()
    }
    signal.addEventListener('abort', abort, { once: true })
    void work.then(
      () => {
        signal.removeEventListener('abort', abort)
        resolve()
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

export class WorldHostCore implements HostRuntime {
  readonly #worldVersion: string
  readonly #options: WorldHostCoreOptions & { readonly plugins: HostSeams }
  readonly #records: CreatorRecords
  readonly #inspector: RequestInspector
  readonly #lastCandidates = new Map<string, CandidateSnapshot>()
  #playerOfferSeq: number | null = null
  // A device can change its menu without a world event. Inspection reuses the most
  // recently published, filtered menu without asking the device for another read.
  #lastPlayerMenu: HostState['availableActions']
  requestInspection(enabled?: boolean) {
    if (enabled === undefined) return this.#inspector.snapshot()
    this.#records.configure(enabled)
    this.#lastCandidates.clear()
    return this.#inspector.configure(enabled)
  }
  creatorRecords(query: CreatorRecordsQuery = {}) {
    return this.#records.query(query, this.#inspector.enabled)
  }
  inheritCreatorBase(baseId: string, branchId: string): void {
    this.#records.inheritBase(baseId, branchId)
  }
  /** Read fresh for each query, so that it sees the world as it is now. */
  #creatorQueryHost(): CreatorQueryHost {
    const actions = this.#lastPlayerMenu ?? this.#availableActions
    return {
      closing: this.#closing,
      names: this.#names,
      dataDirectory: this.#dataDirectory,
      address: this.#address,
      locationNames: this.#locationNames,
      inspector: this.#inspector,
      decisions: this.#decisionMetrics,
      activationCycle: this.#activationCycle,
      executionResult: this.#lastExecutionResult,
      pluginDebugViews: () => this.#generated?.debugViews ?? [],
      runtimeCapabilities: activities =>
        runtimeCapabilities({
          mounted: this.#mountedCapabilities,
          modules: this.#modulesInForce,
          bound: this.#capabilities?.creatorBindings() ?? [],
          queries: this.#options.queries?.keys() ?? [],
          actions,
          activityViews: this.#activityViews ?? [],
          activities,
          content: this.#generated,
          playerFeed: !!this.#options.playerFeed,
          worldEvents: !!this.#worldEvents,
        }),
      operationProjection: id =>
        inspectOperations(
          this.#gameplay.operations,
          this.#mountedCapabilities,
          id,
          this.#inspector,
          this.#lastCandidates.get(id),
          id === this.#playerId
            ? { actions, views: this.#activityViews ?? [], asOfWorldSeq: this.#playerOfferSeq }
            : undefined,
        ),
      gameplayOperations: () => this.#gameplay.native?.inspectOperations(actions) ?? [],
      statusOperations: () => this.#gameplay.status?.inspectOperations(actions) ?? null,
      hasGameplayStatus: (pluginId, key) =>
        this.#generated?.gameplayData[pluginId]?.statuses.some(status => status.key === key) ?? false,
      statusTruth: events => {
        const legacy = this.#gameplay.status?.truth(events)
        const native =
          legacy || this.#generated?.gameplay.some(d => d.states?.length)
            ? this.#gameplay.native?.truth(events)
            : undefined
        if (!legacy && !native) return undefined
        const merged: StatusTruth = { public: { ...legacy?.public, ...native?.public }, characters: {} }
        for (const part of [legacy, native]) {
          if (!part) continue
          for (const [id, own] of Object.entries(part.characters)) {
            if (Object.keys(own).length) merged.characters[id] = { ...merged.characters[id], ...own }
          }
        }
        return merged
      },
      activityStates: events => this.#gameplay.activity?.debugStates(events) ?? [],
      pacing: () => this.#gameplay.pacing?.lastDecision ?? null,
      pacingDiagnostics: () => this.#gameplay.pacing?.inspect(this.#pacingEnabled) ?? null,
      worldEvents: through => this.#worldEvents?.inspect(through) ?? [],
      worldVersion: this.#worldVersion,
      title: this.#title,
      packHash: this.#packHash,
      storyParentNodeId: this.#storyParentNodeId,
      busy: this.#busy,
      paused: this.#paused,
      memory: this.#memory,
      memoryIsCore: this.#memoryIsCore,
      records: this.#records,
    }
  }
  creatorHistory(input: CreatorHistoryQuery = {}) {
    return creatorHistorySnapshot(this.#creatorQueryHost(), input)
  }
  creatorInspection(input: CreatorInspectionQuery = {}): CreatorInspectionSnapshot {
    return creatorInspectionSnapshot(this.#creatorQueryHost(), input)
  }
  readonly #application: WorldApplication
  #scope!: WorldInstanceScope
  #runtimeCurrent!: () => boolean
  #settlementBoundary!: (sealed: boolean) => void

  /** The durable tail owner opens the next settlement window only after invalidating replay. */
  setTailAnchored(anchored: boolean): void {
    this.#settlementBoundary(anchored)
  }
  #refreshStore!: WorldStore
  #refreshAvailability!: CharacterRuntimeAvailabilityService
  #refreshScenes!: SceneDecisionService
  readonly #callbackErrors = new HostCallbackErrors()
  readonly #address
  readonly #principalId: string
  readonly #playerId: CharacterId
  readonly #names: ReadonlyMap<string, string>
  /** Author-declared Entity labels. Entities without `name` are absent and fall back to entityId at the projection. */
  readonly #entityNames: ReadonlyMap<string, string>
  readonly #entities: PreparedWorld['compiled']['manifest']
  #items: NonNullable<HostState['items']> = []
  #actionLabels: Readonly<Record<string, string>> = {}
  readonly #title: string
  readonly #playerName: string
  readonly #npcNames: readonly string[]
  readonly #locationNames: ReadonlyMap<string, string>
  #model: string
  readonly #intentModel: string
  readonly #characterIds: readonly CharacterId[]
  readonly #epochSettings?: { softLimitTokens: number; automatic?: (id: string) => boolean }
  readonly #policies: typeof officialPolicies
  #reflectionConfig: ReflectionConfig = { triggers: [], maxCallsPerCycle: 4 }
  readonly #pendingReflections = new Map<CharacterId, ReflectionCandidate>()
  readonly #lastReflectionAttempts = new Map<CharacterId, number>()
  #reflectionThrough: number | undefined
  #knowledge!: KnowledgeInstance
  #llm!: LlmInstance
  readonly #displayAbort = new AbortController()
  /** The modules actually in force, which can differ from what was asked for when a scheduler falls back. */
  readonly #modulesInForce: Record<string, { id: string; version: string }[]> = {}
  #worldEvents: WorldEventRuntime | undefined
  #externalIdleTimer: ReturnType<typeof setTimeout> | undefined
  #externalIdleDueAt: number | undefined
  #lastExternalIdle = 0
  readonly #externalRoleCooldowns = new Map<string, number>()
  selectWorldEventBranch(): void {
    this.#worldEvents?.select()
    this.#scheduleExternalIdle()
  }
  #idleExternalAllowed(): boolean {
    return (
      this.#pluginsReady &&
      !this.#busy &&
      !this.#closing &&
      !this.#escaping &&
      !this.#paused &&
      !this.#savingNode &&
      this.#roundHolds === 0 &&
      !this.#gameplay.activity?.current()?.game.active
    )
  }
  // A pending observation is still valid, but an idle timer cannot reduce the same
  // oversized prompt. Allow a new decision after player input, refresh or remount.
  readonly #capacityBlocked = new Set<string>()
  #wakeReady(wake: EventWake): boolean {
    return (
      !this.#capacityBlocked.has(wake.recipient) &&
      canActivateCharacter(
        this.#refreshAvailability.get(this.#address, brandId(wake.recipient, 'CharacterId'))?.state,
        this.#entities.runtimePolicy.npcInitialAvailability,
      )
    )
  }
  #scheduleExternalIdle(): void {
    if (!this.#idleExternalAllowed()) return
    const eligible = this.#worldEvents?.eligibleIdleWakes().filter(wake => this.#wakeReady(wake))
    if (!eligible?.length) return
    const now = this.#options.experiment?.now() ?? Date.now()
    const earliestRole = eligible.reduce(
      (due, wake) => Math.min(due, this.#externalRoleCooldowns.get(wake.recipient) ?? 0),
      Infinity,
    )
    const dueAt = Math.max(now + 250, this.#lastExternalIdle + 2000, earliestRole)
    if (this.#externalIdleDueAt !== undefined && this.#externalIdleDueAt <= dueAt) return
    clearTimeout(this.#externalIdleTimer)
    this.#externalIdleDueAt = dueAt
    if (this.#options.experiment) return
    this.#externalIdleTimer = setTimeout(() => {
      this.#externalIdleTimer = undefined
      this.#externalIdleDueAt = undefined
      void WorldStore.withEventReadCache(() => this.#runExternalIdle()).catch(error =>
        console.warn('[external idle] paused this cycle:', error instanceof Error ? error.name : 'error'),
      )
    }, dueAt - now)
    this.#externalIdleTimer.unref()
  }
  /** Scripted worlds cannot wake behind a paused editor. Advance only the real idle queue. */
  async drainExperimentTimers() {
    const clock = this.#options.experiment
    if (!clock) return
    while (this.#externalIdleDueAt !== undefined && this.#idleExternalAllowed()) {
      const due = this.#externalIdleDueAt
      this.#externalIdleDueAt = undefined
      clock.wakeAt(due)
      await WorldStore.withEventReadCache(() => this.#runExternalIdle())
    }
  }
  experimentCycle() {
    if (!this.#options.experiment || !this.#lastExecutionResult) return
    const { cycleId, status, activations, failure } = this.#lastExecutionResult
    // A rejected final model output also ends its Host cycle as failed. Expose
    // only the actor IDs needed to check it against the isolated peer's receipts.
    if (status === 'failed' && !failure) {
      const failed = activations.filter(a => a.status === 'failed')
      if (failed.length && failed.every(a => a.failure === 'invalid_output'))
        return { cycleId, status, invalidOutputs: failed.map(a => a.characterId) }
    }
    return { cycleId, status }
  }
  experimentQueue() {
    if (!this.#options.experiment) return
    return {
      last: this.#lastExternalIdle,
      cooldowns: [...this.#externalRoleCooldowns],
      opportunities: [...(this.#options.experiment.opportunities ?? [])],
      ...(this.#options.experiment.reflection
        ? { mind: this.#options.experiment.habitMoves ? ('move-habits' as const) : ('reflect' as const) }
        : {}),
      ...(this.#reflectionThrough === undefined
        ? {}
        : {
            reflections: {
              through: this.#reflectionThrough,
              pending: structuredClone([...this.#pendingReflections]),
              attempts: [...this.#lastReflectionAttempts],
            },
          }),
      ...(this.#habitContacts
        ? {
            contacts: {
              pending: Array.from(this.#habitContacts.pending, ([id, seqs]): [CharacterId, number[]] => [
                id,
                [...seqs],
              ]),
              seen: [...this.#habitContacts.seen],
              conflicts: structuredClone([...this.#habitContacts.conflicts]),
            },
          }
        : {}),
      due: this.#externalIdleDueAt ?? null,
    }
  }
  get #idleRound(): HostRound | undefined {
    return this.#round?.kind === 'idle' ? this.#round : undefined
  }
  async #preemptExternalIdle(): Promise<void> {
    if (!this.#idleRound) return
    this.#idleRound.abort()
    await this.#workDone
  }
  async #runExternalIdle(): Promise<void> {
    const service = this.#worldEvents
    if (!service || !this.#idleExternalAllowed()) return
    const now = this.#options.experiment?.now() ?? Date.now()
    const wake =
      this.#lastExternalIdle + 2000 <= now
        ? service
            .eligibleIdleWakes()
            .find(w => (this.#externalRoleCooldowns.get(w.recipient) ?? 0) <= now && this.#wakeReady(w))
        : undefined
    if (!wake) return this.#scheduleExternalIdle()

    // A player can preempt idle work. It drains its own activation without running settlement.
    const round = this.#beginWork('idle')
    try {
      this.#lastExternalIdle = this.#options.experiment?.now() ?? Date.now()
      this.#externalRoleCooldowns.set(wake.recipient, this.#lastExternalIdle + 10_000)
      await this.#application.yieldWriter(this.#address)
      await this.#runWakeDecisions(round, round.cycle.control, service, [wake])
    } finally {
      try {
        await round.cycle.completeWithoutSettlement()
        if (!this.#closing) await this.#refresh()
      } finally {
        this.#releaseHost()
      }
    }
  }
  /** Generated by the composition's content generators from the pack's config files; their rules layers sit inside
   * the chosen rule plugins. */
  #generated: PackContent | undefined
  #operationBindings: readonly SavedOperationBinding[] = []
  #mountedCapabilities: readonly RuntimeCapability[] = []
  readonly #gameplay: WorldAdapters
  #decisions: DecisionInstance[] = []
  #ruleLayers: RulesInstance[] = []
  readonly #coreRegistry: RulebookRegistry
  #memory: MemoryInstance | undefined
  #memoryIsCore = false
  #memoryId = ''
  #capabilities: CapabilitySession | undefined
  #unpairedHistory = false
  #pluginsReady = false
  #roundHolds = 0
  #tailCache: TailSnapshotCache | undefined
  #prepareTimer: ReturnType<typeof setTimeout> | undefined
  #preparing: Promise<void> | undefined
  /** Hand the current player transcript to subscribers; tail candidates call this once installed. */
  publishPlayerFeed(): void {
    this.#options.playerFeed?.publish(this.#transcript)
  }
  supportsHistoryRestore(): boolean {
    if (this.#capabilities?.externalEffects) {
      if (!this.#capabilities.allExternalCheckpointCapable) return false
      return !hasUnsettledExternalActions(this.#dataDirectory)
    }
    return !this.#unpairedHistory
  }
  /** Native capabilities can request a declared role's normal turn; no raw Context or model key crosses this API. */
  async requestCharacter(characterId: string, signal?: AbortSignal): Promise<WorldJsonObject> {
    return WorldStore.withEventReadCache(() => this.#requestCharacter(characterId, signal))
  }
  /** Live, operator-scoped discovery; not the pack's full role roster or the authoring catalog. */
  externalCharacterStatus(allowedIds: readonly string[]): {
    characterIds: readonly string[]
    blocked: ExternalTurnBlock | null
  } {
    if (!this.#pluginsReady || this.#closing) return { characterIds: [], blocked: 'host-not-ready' }
    const store = new WorldStore(resolve(this.#dataDirectory, 'world.sqlite'))
    let characterIds: string[]
    try {
      const history = store.readEventsRange(this.#address, 0, store.head(this.#address).headSeq, [
        'character.upsert',
        'character.created',
        'character.lifecycle-changed',
      ])
      const players = new Set(this.#entities.playerBindings.map(binding => binding.characterId))
      characterIds = this.#characterIds.filter(
        id => allowedIds.includes(id) && !players.has(id) && currentCharacterLifecycle(history, id) === 'active',
      )
    } finally {
      store.close()
    }
    const blocked =
      this.#busy || this.#escaping || this.#paused || this.#savingNode || this.#roundHolds > 0
        ? 'host-busy'
        : this.#gameplay.activity?.current()?.game.active
          ? 'activity-in-progress'
          : null
    return { characterIds, blocked }
  }
  validateExternalCharacters(allowedIds: readonly string[]): void {
    const players = new Set<string>(this.#entities.playerBindings.map(binding => binding.characterId))
    if (allowedIds.some(id => players.has(id) || !this.#characterIds.some(known => known === id)))
      throw new TypeError('External interface scope must name declared model-controlled NPCs')
  }
  /** Same execution budget, arbitration and player transcript as a trusted provider's NPC request. */
  requestExternalCharacter(characterId: string, signal: AbortSignal, onAdmitted: () => void) {
    return WorldStore.withEventReadCache(() => this.#requestCharacter(characterId, signal, onAdmitted))
  }
  readonly #submitExternalObservation: NonNullable<CapabilityHostWorld['submitExternalObservation']> = (
    source,
    policy,
    observation,
    signal,
  ) =>
    this.#admitExternalIntake(signal, (world, path) =>
      world.submitExternalObservation(path, source, policy, observation, signal),
    )

  readonly #submitExternalActionReceipt: NonNullable<CapabilityHostWorld['submitExternalActionReceipt']> = (
    source,
    receipt,
    signal,
  ) =>
    this.#admitExternalIntake(signal, (world, path) => world.submitExternalActionReceipt(path, source, receipt, signal))

  /** Only consumed by the separate, generation-bound read-only operator transport. */
  externalDiagnostics() {
    return {
      scope: { address: this.#address, worldVersion: this.#worldVersion },
      bound: this.#capabilities?.operatorMethods() ?? [],
      ...readExternalActionSummary(resolve(this.#dataDirectory, 'world.sqlite'), this.#address),
    }
  }

  /** Operator-only APIs, used by a trusted local Host controller (never granted to an adapter or player HTTP). */
  externalActionLedger() {
    if (this.#worldEvents) return this.#worldEvents.externalActions()
    const store = new WorldStore(resolve(this.#dataDirectory, 'world.sqlite'))
    try {
      return store.externalActions(this.#address)
    } finally {
      store.close()
    }
  }
  reconcileExternalAction(receipt: import('@perspectra/sdk').CapabilityActionReceipt) {
    const signal = AbortSignal.timeout(5000)
    return this.#admitExternalIntake(signal, (world, path) => world.reconcileExternalAction(path, receipt, signal))
  }
  acknowledgeUnsettledInlineAction(actionId: string) {
    const signal = AbortSignal.timeout(5000)
    return this.#admitExternalIntake(signal, (world, path) =>
      world.acknowledgeUnsettledInlineAction(path, actionId, signal),
    )
  }
  retryExternalSettlement(actionId: string) {
    const signal = AbortSignal.timeout(5000)
    return this.#admitExternalIntake(signal, (world, path) => world.retryExternalSettlement(path, actionId, signal))
  }
  #admitExternalIntake(
    signal: AbortSignal,
    record: (world: WorldEventRuntime, path: string) => ReturnType<WorldEventRuntime['submitExternalObservation']>,
  ): ReturnType<WorldEventRuntime['submitExternalObservation']> {
    return WorldStore.withEventReadCache(async () => {
      if (!this.#pluginsReady || !this.#worldEvents || this.#closing || signal.aborted)
        return { admission: 'unavailable' }
      if (this.#busy || this.#escaping || this.#paused || this.#roundHolds > 0) return { admission: 'busy' }

      // Admit synchronously before acquiring the fenced writer. Do not open scheduler, activity or clock hooks.
      this.#occupyHost()
      try {
        await this.#application.yieldWriter(this.#address)
        const receipt = await record(this.#worldEvents, resolve(this.#dataDirectory, 'world.sqlite'))
        if (receipt.admission === 'accepted') {
          try {
            // An operator may have confirmed the last unresolved action was never executed.
            if (this.#unpairedHistory) this.#unpairedHistory = unpairedExternalHistory(this.#dataDirectory)
            await this.#refresh()
          } catch (error) {
            // Acceptance is durable even if the projections need their normal next refresh.
            console.warn(
              '[external intake] committed; player projection refresh failed',
              error instanceof Error ? error.name : '',
            )
          }
        }
        return receipt
      } finally {
        this.#releaseHost()
      }
    })
  }

  /** Processes already committed stimuli through the normal engine; no player text or wait action is fabricated. */
  async processStimulus(afterSeq?: number): Promise<HostState> {
    return WorldStore.withEventReadCache(async () => {
      if (this.#busy || this.#escaping || this.#closing || this.#paused)
        throw new HostBusyError('当前实例不能启动系统周期。')
      const head = await this.#application.head(this.#address)
      const from = afterSeq ?? head.headSeq
      if (!Number.isSafeInteger(from) || from < 0 || from > head.headSeq)
        throw new TypeError('invalid system stimulus prefix')
      const round = this.#beginWork()
      round.settlement = 'normal'
      this.#error = false
      try {
        round.clockAfterSeq = head.headSeq
        round.inputAfterSeq = from
        await this.#activateCharacters(round)
        await this.#refresh()
      } catch (error) {
        round.cycle.control.observe('failed')
        throw error
      } finally {
        await this.#endWork(round)
      }
      return this.state()
    })
  }

  async #requestCharacter(characterId: string, signal?: AbortSignal, onAdmitted?: () => void) {
    if (onAdmitted) {
      if (signal?.aborted) throw new ExternalTurnNotAdmitted('host-not-ready')
      const availability = this.externalCharacterStatus([characterId])
      if (availability.blocked) throw new ExternalTurnNotAdmitted(availability.blocked)
      if (!availability.characterIds.includes(characterId)) throw new ExternalTurnNotAdmitted('role-inactive')
      onAdmitted()
    } else {
      if (
        !this.#pluginsReady ||
        this.#closing ||
        !this.#gameplay.modules?.characters.has(characterId) ||
        characterId === this.#playerId
      )
        throw new TypeError('Character is not bound to this plugin session')
      if (this.#busy || this.#escaping || this.#paused || this.#roundHolds > 0)
        throw new HostBusyError('当前实例不能处理新的角色请求。')
    }
    const round = this.#beginWork('character', signal)
    try {
      const before = (await this.#application.head(this.#address)).headSeq
      round.inputAfterSeq = before
      round.clockAfterSeq = before
      const result = await this.#activateCharacters(round, 'scene', brandId(characterId, 'CharacterId'))
      await this.#refresh()
      const expressions = this.#transcript
        .filter(line => line.seq > before && line.speakerId === characterId)
        .map(line => ({
          speaker: line.speaker,
          speakerId: characterId,
          text: line.text,
          ...(line.segments ? { segments: line.segments } : {}),
        }))
      return {
        status: result?.status ?? 'inactive',
        calls: result?.calls ?? 0,
        expressions,
      }
    } catch (error) {
      round.cycle.control.observe('failed')
      throw error
    } finally {
      await this.#endWork(round)
    }
  }
  /** The pack's SMS contacts; the rule wraps the core resolver anew for every resolver chain. */
  #autonomyCycle: Record<string, unknown> | undefined
  #attention?: ReturnType<typeof import('../memory-composition.ts').assembleAttention>
  #activityStepLimit = false
  /** The round's notice and error flag, for the code that runs rounds outside this class. */
  readonly #roundStatus: RoundStatus = {
    set: (notice, error) => {
      if (notice !== undefined) this.#notice = notice
      if (error !== undefined) this.#error = error
    },
  }
  #activityView: WorldJsonObject | undefined
  #activityViews: WorldJsonObject[] | undefined
  /** Whether the last refresh allowed a wait; polling must not reopen the store to ask. */
  #waitable = false
  #workDone: Promise<void> = Promise.resolve()
  #finishWork: (() => void) | undefined
  #escaping: Promise<HostState> | undefined
  #statusRoundError: string | undefined
  #activationCycle: SchedulerResult | undefined
  #scheduler!: SchedulerInstance
  #schedulerContext!: PluginCallContext
  #characterLoop!: import('@perspectra/sdk').CharacterLoopInstance & { readonly directSubmissionSource?: 'actor_tree' }
  readonly #manifestVersion: number
  readonly #intentEnabled: boolean
  readonly #dataDirectory: string
  #packHash = ''
  #activationPackHash = ''
  #storyParentNodeId: string | null = null
  #savingNode = false
  #closing = false
  readonly #offscene = new OffsceneInference()
  #closePromise: Promise<void> | undefined
  readonly #playSettings: PlaySettings
  readonly #tuning: RuntimeTuning
  readonly #readout = new PlayerReadout()
  #transcript: HostState['transcript'] = []
  #messages: NonNullable<HostState['messages']> = []
  #boardChoices: NonNullable<HostState['boardChoices']> = []
  #availableActions: NonNullable<HostState['availableActions']> = []
  #statusBar: HostState['statusBar']
  #statusTruth: HostState['statusTruth']
  #components: HostState['components']
  #logicalTime: number | undefined
  #scene: ReturnType<PlayerReadout['scene']> | undefined
  #debug: Record<string, unknown> = {}
  #busy = false
  #pacingEnabled = true
  #presentationWarning = ''
  /** Roles whose scheduled activation is running; only the host status reads it. */
  readonly #running = new Map<string, number>()
  #paused = false
  #notice = ''
  #error = false
  #phaseLabel = '可以输入'
  #providerCalls = 0
  readonly #decisionMetrics = new Map<string, DecisionMetrics>()
  #lastCall: ChatCallObservation | null = null
  readonly #roleCalls = new Map<string, ChatCallObservation>()
  /** Which plugin failed each character's latest decision, for the player's notice. */
  readonly #pluginFailures = new Map<string, string>()
  readonly #pluginFailureCauses = new Map<string, unknown>()
  readonly #reportPlugin: ReportPluginFailure = (pluginId, characterId, error) => {
    // Preserve the source of this exception through context wrappers, but allow a new outer failure to replace it.
    if (this.#pluginFailures.has(characterId) && this.#pluginFailureCauses.get(characterId) === error) return
    this.#pluginFailureCauses.set(characterId, error)
    const sourceId = isPluginFault(error) ? error.pluginId : pluginId
    if (isPluginFault(error))
      observeExperiment(() => this.#options.experiment?.pluginFailure?.(sourceId, error.operation, characterId))
    const publicFailure = publicPluginFailure(error)
    console.error(`[插件 ${sourceId}] 角色决策失败${publicFailure === undefined ? '。' : `：${publicFailure}`}`)
    this.#pluginFailures.set(characterId, sourceId)
  }
  #lastPlayerIntent: string | null = null
  readonly #habitContacts?: Omit<NonNullable<Parameters<WorldApplication['settleHabits']>[0]['foreground']>, 'afterSeq'>
  #execution!: WorldExecutionEngine
  #round: HostRound | undefined
  #lastExecutionResult: ExecutionCycleResult | undefined

  private constructor(options: WorldHostCoreOptions, compiled: PreparedWorld['compiled'], intentEnabled: boolean) {
    this.#policies = options.composition.policies ?? officialPolicies
    this.#options = { ...options, plugins: options.composition.mechanisms }
    const resume = options.experiment?.resume
    if (resume) {
      this.#lastExternalIdle = resume.last
      this.#externalIdleDueAt = resume.due ?? undefined
      for (const [role, at] of resume.cooldowns) this.#externalRoleCooldowns.set(role, at)
      for (const [role, candidate] of resume.reflections?.pending ?? [])
        this.#pendingReflections.set(role, structuredClone(candidate))
      for (const [role, seq] of resume.reflections?.attempts ?? []) this.#lastReflectionAttempts.set(role, seq)
    }
    this.#coreRegistry = layeredCoreRules(() => this.#ruleLayers, options.composition.interactionPackages)
    this.#worldVersion = options.worldVersion ?? randomUUID()
    this.#address = compiled.manifest.address
    this.#dataDirectory = options.dataDirectory
    const logicalRoot = options.logicalDirectory ?? options.dataDirectory
    this.#records = new CreatorRecords(logicalRoot, {
      address: this.#address,
      worldVersion: this.#worldVersion,
      branchId: relative(logicalRoot, options.dataDirectory).replaceAll('\\', '/') || '.',
      runId: randomUUID(),
    })
    this.#inspector = new RequestInspector(request => this.#records.save(request))
    this.#inspector.configure(this.#records.captureEnabled())
    this.#playSettings = playSettings(options.playSettings ?? {})
    const settings = this.#playSettings
    this.#tuning = options.tuning ?? {
      ...DEFAULT_RUNTIME_TUNING,
      maximumWaves: settings.maximumWaves,
      maximumNpcCalls: settings.maximumNpcCalls,
      maximumCallsPerCharacter: settings.maximumCallsPerCharacter,
      reactionDeadlineSeconds: settings.reactionDeadlineSeconds,
    }
    this.#manifestVersion = compiled.manifest.schemaVersion
    this.#intentEnabled = intentEnabled
    const binding = compiled.manifest.playerBindings[0]
    if (binding === undefined) throw new TypeError('world Pack has no PlayerBinding')
    this.#principalId = binding.principalId
    this.#playerId = binding.characterId
    this.#gameplay = new WorldAdapters({
      manifest: compiled.manifest,
      address: this.#address,
      playerId: this.#playerId,
      worldPath: resolve(options.dataDirectory, 'world.sqlite'),
      statusHistory: () => this.#refreshStore.readEventPrefix(this.#address),
      coreRules: () => this.#coreRules(),
    })
    this.#names = new Map(compiled.manifest.characters.map(character => [character.characterId, character.name]))
    if (options.habitExecution) {
      this.#habitContacts = {
        pending: new Map(resume?.contacts?.pending.map(([id, seqs]) => [id, new Set(seqs)])),
        seen: new Set(resume?.contacts?.seen),
        conflicts: new Map(resume?.contacts?.conflicts),
        priority: addressPriority({ playerId: this.#playerId, characterNames: this.#names }),
      }
    }
    this.#locationNames = new Map(compiled.manifest.locations.map(location => [location.locationId, location.name]))
    this.#entityNames = new Map(
      compiled.manifest.entities.flatMap(entity =>
        typeof (entity as { name?: unknown }).name === 'string'
          ? [[entity.entityId, (entity as { name: string }).name]]
          : [],
      ),
    )
    this.#title = compiled.manifest.metadata.title
    this.#entities = compiled.manifest
    this.#playerName = this.#names.get(this.#playerId) ?? this.#playerId
    const characters = modelCharacters(compiled.manifest, this.#playerId)
    this.#model = options.models.default.decision.model
    this.#intentModel = this.#model
    const timeoutMs = llmTimeoutMs(options, settings)
    this.#characterIds = characters.map(character => character.actorId)
    // Preserve explicit numbered menus. On the standard native channel enable
    // the frozen window without changing any existing action parameters.
    if (options.frozenContext) this.#epochSettings = options.frozenContext
    else if (
      !this.#options.plugins?.llm &&
      !this.#options.plugins?.llmTransport &&
      options.composition?.modelChannel === composeModelChannel
    ) {
      const automatic = (id: string) => {
        const connection = options.models.characters[id]?.decision ?? options.models.default.decision
        return (connection.toolProtocolMode ?? 'native_multi') === 'native_multi' && connection.cacheMode !== 'passive'
      }
      if (this.#characterIds.some(automatic))
        this.#epochSettings = {
          softLimitTokens: this.#playSettings.memoryTriggerTokens + this.#playSettings.memoryRecentTokens,
          automatic,
        }
    }
    this.#npcNames = characters.map(character => character.name)
    // The Host's interpretation profile is a contract with the world, and its deadline ceiling is part of
    // it: a longer call deadline is the adapter's business, not something to state in the profile.
    const intentProfile = {
      version: 'player-intent-profile/v1' as const,
      providerId: 'chat-completions',
      modelId: this.#intentModel,
      maxOutputTokens: 1_024,
      timeoutMs: Math.min(timeoutMs, 60_000),
    }
    this.#application = new WorldApplication({
      interactionPackages: options.composition.interactionPackages,
      rulebooks: this.#coreRegistry,
      worldPath: resolve(options.dataDirectory, 'world.sqlite'),
      sessionPath: resolve(options.dataDirectory, 'session.sqlite'),
      memoryPath: resolve(options.dataDirectory, 'memory.sqlite'),
      contextPath: resolve(options.dataDirectory, 'context.sqlite'),
      // The world's model budget has to cover the interpreter's own output ceiling, or the Host refuses to
      // dispatch an interpretation at all: the profile states the ceiling, this is what pays for it.
      modelBudgetTokens: 8_192,
      leaseTtlMs: 180_000,
      // The interpreter is the Host's; whether the world wants it is the world's own declaration, and a
      // world that declared the legacy route simply keeps reading free text as speech.
      playerIntent: {
        profile: intentProfile,
        dispatch: async (request, profile, signal) => {
          if (!this.#llm.dispatch) throw new Error('当前模型通道不支持玩家意图解释。')
          return (await this.#llm.dispatch(request, profile as unknown as WorldJsonObject, signal)) as Awaited<
            ReturnType<ChatProvider['dispatch']>
          >
        },
      },
    })
  }

  /** One character decision: authorized context projection, preset, model call, format retry and optional audit. */
  async #decide(
    round: HostRound,
    {
      request,
      signal,
      reserveFormatRetry,
      history,
      asOfWorldSeq,
      beforeModelCall,
      checkPrepared,
      authorizedView,
      onActivityScript,
    }: DecisionInvocation,
  ): Promise<unknown> {
    const characterId = String((request.context.character as WorldJsonObject).characterId)
    const location = (request.context.scene as WorldJsonObject | undefined)?.locationId
    const present = this.#scene?.present.some(id => id === characterId)
    const independent =
      authorizedView !== undefined &&
      typeof location === 'string' &&
      this.#scene?.locationId != null &&
      location !== this.#scene.locationId &&
      !this.#options.plugins.llm &&
      !this.#options.plugins.llmTransport &&
      !this.#options.frozenContext &&
      !this.#options.stagedAutonomy &&
      round.interruptible &&
      !request.continuation &&
      !request.afterPublication &&
      !request.expressionOnly &&
      request.context.activity === undefined &&
      Array.isArray(request.context.stimulus) &&
      !request.context.stimulus.length &&
      present === false &&
      this.#gameplay.autonomy?.roles.some(role => role.characterId === characterId && !role.waitForDecision)
    this.#offscene.select(characterId, present === true, !!independent)
    const useActivitySimulation = !request.expressionOnly
    this.#roleCalls.delete(characterId)
    this.#inspector.clearConfirmedTools(characterId)
    this.#lastCandidates.delete(characterId)
    if (this.#inspector.enabled) {
      this.#lastCandidates.set(characterId, decisionCandidates(request, this.#gameplay.operations.generation))
      if (this.#lastCandidates.size > 32) this.#lastCandidates.delete(this.#lastCandidates.keys().next().value!)
    }
    this.#pluginFailures.delete(characterId)
    this.#pluginFailureCauses.delete(characterId)
    for (const decision of this.#decisions)
      if (decision.context) {
        checkPrepared()
        request = await decision.context(request, signal)
      }
    checkPrepared()
    const parts: DecisionParts = {
      onFormatFailure: this.#options.experiment?.onFormatFailure,
      llm: this.#llm,
      asOfWorldSeq,
      memory: this.#memory,
      presetsPrepare: this.#options.plugins.llm === undefined,
      simulate: visible => {
        const simulated = useActivitySimulation ? this.#gameplay.activity?.simulate(visible) : undefined
        if (simulated !== undefined) onActivityScript?.()
        return simulated
      },
      checkPrepared,
      ...(independent
        ? {
            offsceneSend: (call, reader, dispatch) =>
              this.#offscene.send(
                characterId,
                authorizedView,
                call,
                signal,
                Math.min(this.#playSettings.activationTimeoutSeconds, this.#playSettings.autonomyDeadlineSeconds) *
                  1000,
                reader,
                dispatch,
              ),
          }
        : {}),
      spendCall: beforeModelCall,
      trace: (id, visible, source, raw) => {
        if (this.#inspector.enabled)
          this.#records.trace('decision', id, visible.decisionId ?? null, { source, value: raw as WorldJsonObject })
      },
    }
    if (!(history instanceof DecisionHistory)) throw new TypeError('Missing decision history')
    const account = new ExecutionModelAccount()
    try {
      const raw = await withDecisionObservation(account, () =>
        history.decide(this.#decisions, parts, request, signal, reserveFormatRetry),
      )
      if (this.#closing || this.#round !== round || round.interruption) throw new Error('角色任务世界版本已失效。')
      return raw
    } finally {
      const call = this.#roleCalls.get(characterId)
      this.#decisionMetrics.set(characterId, {
        usage: account.snapshot(),
        segments: call?.segments,
        cacheMode: call?.cacheMode,
      })
    }
  }

  static async create(options: WorldHostCoreOptions, persistInitialSelection?: () => void): Promise<WorldHostCore> {
    const prepared = await prepareWorld(options)
    const { generated } = prepared
    const firstOpen = !options.candidate && !prepared.recovered
    let runtime: WorldHostCore | undefined
    try {
      runtime = new WorldHostCore(options, prepared.compiled, prepared.intentEnabled)
      runtime.#scope = await runtime.#application.createInstanceScope(
        options.providerCleanupTimeoutMs === undefined ? {} : { cleanupTimeoutMs: options.providerCleanupTimeoutMs },
      )
      if (generated) runtime.#generated = runtime.#scope.own('pack:gameplay', generated, () => generated.close())
      const opened = await runtime.#openProviders(prepared)
      await runtime.#prepareGameplay(prepared, opened)
      await runtime.#activateWorld(prepared.compiled, firstOpen)
      await prepared.archive?.()
      await runtime.#initializeGameplay(prepared, opened, firstOpen)
      await runtime.#mountWorldServices(prepared, opened)
      await runtime.#restoreWorld(Boolean(prepared.recovered), firstOpen)
      await runtime.#enablePlugins(persistInitialSelection)
      runtime.#mountedCapabilities = mountedCapabilities(
        prepared.pack,
        generated,
        options.composition.mechanisms.packPlugins ?? [],
        runtime.#gameplay,
        opened.pacing?.worldEvents ?? [],
      )
      return runtime
    } catch (error) {
      // Before scope.own succeeds, the caller of prepareWorld still owns the generated content.
      if (!runtime || !runtime.#generated) generated?.close()
      await runtime?.close().catch(cleanupError => {
        const publicFailure = publicPluginFailure(cleanupError)
        console.error(`[世界实例] 打开失败后的清理未完成${publicFailure === undefined ? '。' : `：${publicFailure}`}`)
      })
      throw error
    }
  }

  readonly #openProvider: OpenWorldProvider = async (binding, provider, source) => {
    const context = createPluginCallContext(this.#scope, this.#callbackErrors)
    const services = this.#services(provider.id, context, isContextForwarder(provider))
    const opened = await callPluginOpen(
      context,
      binding,
      provider.id,
      provider,
      source ? { ...services, ...source() } : services,
      AbortSignal.timeout(30_000),
    )
    return { opened: requirePluginObject(context, provider.id, 'open', opened), context }
  }

  async #openProviders(prepared: PreparedWorld) {
    const { pack, generated, recovered, initializing } = prepared
    const options = this.#options
    this.#reflectionConfig = loadReflectionConfig(
      options.packPath,
      pack,
      this.#policies.parseReflectionConfig,
      options.layerPaths,
    )
    const storage = new PluginStorageOwners(options.dataDirectory, options.composition.mechanisms, generated?.rules)
    if (!options.candidate && !recovered && !initializing) beginSaveInitialization(options.dataDirectory, pack.packId)
    const opened = await openWorldProviders(
      options.composition.mechanisms,
      prepared,
      {
        open: this.#openProvider,
        playerId: String(this.#playerId),
        report: this.#reportPlugin,
        inForce: (name, id, version) => {
          this.#modulesInForce[name] = [{ id, version }]
        },
        knowledgeReady: instance => {
          this.#knowledge = instance
        },
      },
      {
        llm: () => this.#openLlm(storage, pack.services?.llm),
        rules: () => this.#openRules(),
        memory: () => this.#openMemory(),
        decisions: () => this.#openDecisions(),
        scheduler: () => this.#openScheduler(),
        characterLoop: () => this.#openCharacterLoop(prepared),
      },
    )
    this.#packHash = pack.packHash
    this.#activationPackHash = prepared.compiled.manifest.contentPack?.packHash ?? pack.packHash
    this.#actionLabels = Object.fromEntries(
      [...pack.content.entities, ...pack.content.characters].flatMap(target =>
        (target.interactionBindings ?? []).flatMap(binding =>
          binding.label === undefined ? [] : [[binding.bindingId, binding.label]],
        ),
      ),
    )
    this.#storyParentNodeId = options.storyParentNodeId ?? null
    return opened
  }

  async #prepareGameplay(prepared: PreparedWorld, opened: OpenedMechanisms) {
    const options = this.#options
    const { modules } = prepared
    const status = prepareGameplayAdapters(this.#gameplay, prepared, opened, this.#reflectionConfig)
    const definitions = prepared.generated?.gameplay ?? []
    this.#operationBindings = collectOperationBindings(definitions, opened.activities?.entries)
    assertSavedOperationBindings(prepared.saved?.operationBindings, this.#operationBindings)
    this.#gameplay.operations.preflightBindings(this.#operationBindings, definitions)
    if (modules) {
      const scope: CapabilityHostWorld = {
        address: this.#address,
        worldVersion: this.#worldVersion,
        capabilityScope: {
          packHash: this.#activationPackHash,
          saveScope: createHash('sha256')
            .update('perspectra-local-save-v1\0')
            .update(realpathSync(this.#dataDirectory))
            .digest('hex'),
        },
        ...(modules.hasContexts ? { contextActivity: this.#contextActivity } : {}),
        submitExternalObservation: this.#submitExternalObservation,
        submitExternalActionReceipt: this.#submitExternalActionReceipt,
        isCommittedExternalAction: (source, id, activityId) =>
          this.#pluginsReady &&
          !this.#closing &&
          this.#worldEvents?.isCommittedExternalAction(source, id, activityId) === true,
        requestCharacter: (characterId: string, signal?: AbortSignal) => this.requestCharacter(characterId, signal),
      }
      const capabilities = options.capabilities
        ? await options.capabilities.attach(scope, modules.requirements)
        : await CapabilitySession.open(scope, modules.requirements, new Map(), () => {})
      this.#capabilities = this.#scope.own('instance:capabilities', capabilities, () => capabilities.close())
    }
    // A provider can request status as soon as this adapter is visible, including during wakeup.open.
    const refreshStore = new WorldStore(this.#gameplay.world.worldPath)
    this.#refreshStore = this.#scope.own('host:refreshStore', refreshStore, () => refreshStore.close())
    this.#gameplay.status = status
    if (modules) {
      modules.bind(status!, this.#capabilities!)
      status!.externalActions = modules
    }
  }

  async #activateWorld(compiled: PreparedWorld['compiled'], firstOpen: boolean) {
    const options = this.#options
    // Persist the exact data owners before Genesis, after required devices have opened.
    if (firstOpen) writePluginSet(options.logicalDirectory ?? options.dataDirectory, this.#pluginSet())
    this.#application.activate(compiled)
    this.#execution = await this.#application.createExecutionEngine({
      scope: this.#scope,
      address: this.#address,
      callbacks: this.#callbackErrors,
    })
    this.#runtimeCurrent = await this.#application.withExecutionResources(
      { scope: this.#scope, address: this.#address },
      async ({ store }) => {
        this.#settlementBoundary = store.settlementBoundary(this.#address)
        return store.runtimeGuard(this.#address, this.#scope.signal)
      },
    )
  }

  async #initializeGameplay({ generated, initializing }: PreparedWorld, opened: OpenedMechanisms, firstOpen: boolean) {
    const availability = new CharacterRuntimeAvailabilityService(this.#gameplay.world.worldPath)
    this.#refreshAvailability = this.#scope.own('host:refreshAvailability', availability, () => availability.close())
    this.#refreshScenes = new SceneDecisionService(this.#refreshStore, this.#refreshAvailability)
    await initializeGameplay(this.#gameplay, generated, opened, {
      application: this.#application,
      scenes: this.#refreshScenes,
      validatePresentation: this.#policies.gameplayPresentation,
      scope: this.#scope,
      engine: this.#execution,
      drawRandom: this.#drawRandom,
      ...(this.#options.experiment
        ? { initializationRandom: () => this.#options.experiment!.random('initialization') }
        : {}),
    })
    if (initializing || firstOpen) finishSaveInitialization(this.#dataDirectory)
  }

  async #mountWorldServices({ pack, compiled, generated, modules, sources }: PreparedWorld, opened: OpenedMechanisms) {
    const options = this.#options
    const status = this.#gameplay.status
    mountActivitiesAndPacing(this.#gameplay, opened, {
      scope: this.#scope,
      scenes: this.#refreshScenes,
      activitiesId: options.plugins.activities?.id,
      isCoreError: error => this.#callbackErrors.has(error),
      eventTables: sources.activitySource?.eventTables,
      witnessedRules: (actor, through) => this.#worldEvents?.witnessedRules(actor, through) ?? [],
      drawRandom: this.#drawRandom,
    })
    if (this.#gameplay.pacing)
      this.#pacingEnabled =
        options.pacingEnabled ?? readPacingPreference(options.logicalDirectory ?? options.dataDirectory)
    if (options.attention || pack.content.cognition.some(row => row.initialAttention?.length)) {
      const { assembleAttention } = await import('../memory-composition.ts')
      const attention = assembleAttention(options.attention ?? { e5Directory: false })
      this.#attention = this.#scope.own('host:attention', attention, () => attention.close())
    }
    await this.#openWakeups()
    if (generated?.worldEvents || modules?.requirements.length) {
      const store = new WorldStore(resolve(this.#dataDirectory, 'world.sqlite'))
      try {
        store.bindRuntime(this.#runtimeCurrent)
        const excluded = new Set((generated?.gameplay ?? []).flatMap(g => g.states?.map(s => s.key) ?? []))
        for (const module of status?.moduleDefinitions ?? [])
          for (const row of (module.definition.statuses ?? []) as WorldJsonObject[]) excluded.add(String(row.key))
        const service = new WorldEventRuntime(
          store,
          this.#address,
          pack.packId,
          generated?.worldEvents ?? { rules: [], grants: [] },
          options.composition.mechanisms.worldEventConsumers ?? [],
          status,
          excluded,
          compiled.manifest.plugins.some(plugin => plugin.pluginId === 'builtin:agent-context'),
        )
        if (modules) {
          modules.readQuarantinedCapabilities = () => service.quarantinedCapabilities()
          modules.readQuarantinedResources = () => service.quarantinedResources()
          service.receiptHooks = {
            policy: entry => modules.receiptPolicy(entry),
            effects: (snapshot, path, entry, receipt, policy) =>
              modules.receiptEffects(snapshot, this.#address, path, entry, receipt, policy, this.#gameplay.activity),
          }
        }
        if (!options.candidate) service.select()
        this.#worldEvents = this.#scope.own('host:worldEvents', service, () => service.close())
      } catch (error) {
        store.close()
        throw error
      }
    }
    // Bound writers already prohibit history. With no writer the ledger can only shrink
    // through explicit reconciliation, so ordinary projections need no extra SQL scan.
    if (!this.#capabilities?.externalEffects) this.#unpairedHistory = unpairedExternalHistory(this.#dataDirectory)
    this.#installCycleHooks()
  }

  async #restoreWorld(recovered: boolean, firstOpen: boolean) {
    const options = this.#options
    const pendingRestore = readExternalCheckpoints(this.#dataDirectory, RESTORE_CHECKPOINTS_FILE)
    if (pendingRestore) {
      if (!this.#capabilities?.allExternalCheckpointCapable)
        throw new TypeError('外部设备未就绪或不支持协同检查点恢复，已阻止打开历史状态。')
      await this.#capabilities.restoreCheckpoints(pendingRestore.records, AbortSignal.timeout(15_000))
      clearPendingRestoreCheckpoints(this.#dataDirectory)
    }
    if (recovered) await recoverAcceptedPlayerWork(options, this.#application, this.#address, this.#refreshStore)
    await this.#refresh()
    await restoreStoryMemory(options.dataDirectory, this.#application, this.#address, {
      packHash: this.#activationPackHash,
      memory: this.#memory,
      memoryId: this.#memoryId,
      characterIds: this.#characterIds,
    })
    if (await this.#gameplay.activity?.recoverNestedReturn(() => this.#application.yieldWriter(this.#address)))
      await this.#refresh()
    this.#activityStepLimit = this.#gameplay.activity?.hasPendingStepAtLimit() ?? false
    if (
      options.storyNodes &&
      this.supportsHistoryRestore() &&
      readStoryNodes(options.logicalDirectory ?? options.dataDirectory).length === 0
    )
      await this.saveNode('首次保存节点')
    this.#notePluginSet(firstOpen)
  }

  async #enablePlugins(persistInitialSelection?: () => void) {
    // A device may act on an NPC turn before the first player input. The world must already
    // exist on disk, and the version must survive reopening before any such turn can start.
    persistInitialSelection?.()
    this.#pluginsReady = true
    this.#scheduleExternalIdle()
    if (this.#reflectionConfig.triggers.length || this.#decisions.some(decision => decision.committed)) {
      const { headSeq } = await this.#application.head(this.#address)
      if (this.#reflectionConfig.triggers.length)
        this.#reflectionThrough = this.#options.experiment?.resume?.reflections?.through ?? headSeq
      for (const decision of this.#decisions) decision.committed?.(headSeq)
    }
  }

  /** The world this session serves, so a caller can read it back without re-deriving the address. */
  get packHash(): string {
    return this.#packHash
  }
  /** Bind the starting replay identity to the content that actually mounted, without running generators again. */
  mountedEnvironment(pack: PreparedWorld['pack'], executable: string): string {
    return tailEnvironmentIdentity(this.#options, pack, this.#generated, executable)
  }
  validateCognition(): void {
    this.#memory?.snapshotAliases?.(this.#characterIds)
  }
  get address(): WorldAddress {
    return this.#address
  }
  get playerId(): CharacterId {
    return this.#playerId
  }

  #contextProjectionEvents: readonly import('@perspectra/core/kernel').RulebookEvent[] | undefined
  #contextActivityId: string | undefined
  #contextActivityEpoch = 0
  #contextActivity = () => {
    const activity = this.#gameplay.activity?.current()
    const active = activity?.game.active ? activity : undefined
    if (active?.id !== this.#contextActivityId) {
      this.#contextActivityId = active?.id
      this.#contextActivityEpoch++
    }
    if (active) return { id: active.id, epoch: this.#contextActivityEpoch, participants: active.participants }
  }
  // The panel and action list must use the same visible options for the selected revision.
  #playerActivityPolicy(state: ActivityState): ActivityPolicy | undefined {
    const view = this.#activityView
    if (view?.id === state.id && view.revision === state.revision && view.policy) return view.policy as ActivityPolicy
  }
  #liveContextActions(): readonly import('@perspectra/core/kernel').ActionAffordance[] {
    const { modules, status, activity } = this.#gameplay
    const events = this.#contextProjectionEvents
    if (!modules?.hasContexts || !events || !status) return this.#availableActions
    const isContextual = (option: WorldJsonObject) => {
      const id = (option.definitionRef as WorldJsonObject | undefined)?.id
      return typeof id === 'string' && id.startsWith('status:') && !!modules.contextualOperation(id.slice(7))
    }
    const base = this.#availableActions.flatMap(action => {
      if (!action.interactions?.length) return [action]
      const interactions = action.interactions.filter(option => !isContextual(option))
      return interactions.length ? [{ ...action, interactions }] : []
    })
    const current = activity?.current()
    if (!current?.game.active || !current.participants.includes(this.#playerId)) return base
    const fresh = status.withOperations([], events, this.#playerId, this.#playerId, true, 'contextual')
    const filtered = activity!.filterAffordances(
      fresh,
      current,
      this.#playerId,
      true,
      this.#playerActivityPolicy(current),
    )
    const projected = this.#gameplay.native?.projectDelegated(filtered, events, this.#playerId) ?? filtered
    const choices = projected.flatMap(offer => (offer.interactions ?? []).filter(isContextual))
    return choices.length ? [...base, { actionType: 'interact', actionVersion: 2, interactions: choices }] : base
  }

  async state(): Promise<HostState> {
    const canInterrupt =
      this.#round?.interruptible === true &&
      !this.#round.interruption &&
      !this.#paused &&
      !this.#escaping &&
      !this.#closing
    // The player waits only for roles in their own scene. Off-scene work never names its role.
    const scene = this.#scene
    const present = new Set<string>(scene?.present)
    const running = [...this.#running.keys()]
    const responders = running.filter(id => present.has(id)).map(id => this.#names.get(id) ?? id)
    const warnings: string[] = []
    const gameplay =
      (await this.#gameplay.native?.playerView(this.#principalId, fault => warnings.push(fault.message))) ?? []
    const warning = warnings.join(' ')
    const quarantined = this.#gameplay.modules?.blockedWrites(this.#playerId)
    const liveActions = this.#liveContextActions()
    const availableActions = !this.#gameplay.modules
      ? liveActions
      : liveActions.flatMap(action => {
          if (!action.interactions?.length) return [action]
          const interactions = action.interactions.filter(option => {
            const id = (option.definitionRef as WorldJsonObject | undefined)?.id
            return (
              typeof id !== 'string' ||
              !id.startsWith('status:') ||
              (!quarantined?.operations.has(id.slice(7)) && this.#gameplay.modules!.allows(id.slice(7), this.#playerId))
            )
          })
          return interactions.length ? [{ ...action, interactions }] : []
        })
    if (this.#gameplay.modules) this.#lastPlayerMenu = availableActions
    const externalNotice = quarantined?.capabilities.size
      ? '外部能力待核对：' +
        [...quarantined.capabilities].sort().join('、') +
        '。已暂停这些能力的写操作，其他操作可继续。'
      : ''
    if (warning && warning !== this.#presentationWarning) console.error(warning)
    this.#presentationWarning = warning
    return {
      gameplay,
      ...(externalNotice ? { externalCapabilityNotice: externalNotice } : {}),
      ...(warnings.length ? { gameplayIncomplete: true as const } : {}),
      playerFeedback: {
        phase: this.#phaseLabel,
        message: [this.#notice, externalNotice, warning].filter(Boolean).join(' '),
      },
      busy: this.#busy && !this.#idleRound,
      canInterrupt,
      background: canInterrupt && running.length > 0 && responders.length === 0,
      responders,
      paused: this.#paused,
      phaseLabel: this.#phaseLabel,
      notice: [this.#notice, externalNotice].filter(Boolean).join(' '),
      error: this.#error,
      transcript: this.#transcript,
      messages: this.#messages,
      items: this.#items,
      ...(this.#components?.length ? { components: structuredClone(this.#components) } : {}),
      ...(this.#logicalTime !== undefined && this.#logicalTime > 0 ? { logicalTime: this.#logicalTime } : {}),
      ...(this.#waitable ? { canWait: true } : {}),
      ...(this.#gameplay.pacing ? { pacing: { enabled: this.#pacingEnabled } } : {}),
      playerSettings: {
        inputCharacters: this.#playSettings.playerInputCharacters,
        reading: this.#options.reading ?? DEFAULT_READING,
        audio: { ...(this.#options.audio ?? DEFAULT_AUDIO) },
        ...(this.#options.appearance ? { appearance: this.#options.appearance } : {}),
      },
      ...(!this.#paused && !this.#busy && this.#boardChoices.length ? { boardChoices: this.#boardChoices } : {}),
      availableActions,
      actionLabels: this.#actionLabels,
      actionNames: Object.fromEntries(
        availableActions.flatMap(a =>
          (a.interactions ?? []).flatMap(option => {
            const recipient = (option.arguments as WorldJsonObject | undefined)?.recipientId
            const target = (option.targetRef as WorldJsonObject | undefined)?.id
            return [recipient, target]
              .filter(
                (id): id is string => typeof id === 'string' && (this.#names.has(id) || this.#entityNames.has(id)),
              )
              .map(id => [id, this.#names.get(id) ?? this.#entityNames.get(id)!])
          }),
        ),
      ),
      ...(this.#gameplay.status
        ? {
            characterArguments: Object.fromEntries(
              this.#gameplay.status.operations
                .filter(op => op.characterParameters.length)
                .map(op => ['status:' + op.id, [...op.characterParameters]]),
            ),
          }
        : {}),
      ...(this.#memory?.backgroundState ? { memoryMaintenance: this.#memory.backgroundState() } : {}),
      ...(this.#activityView ? { activity: structuredClone(this.#activityView) } : {}),
      ...(this.#activityStepLimit ? { activityStepLimit: true } : {}),
      ...(this.#activityViews ? { activities: structuredClone(this.#activityViews) } : {}),
      ...(this.#statusBar ? { statusBar: structuredClone(this.#statusBar) } : {}),
      ...(this.#statusTruth?.length ? { statusTruth: structuredClone(this.#statusTruth) } : {}),
      world: {
        title: this.#title,
        playerName: this.#playerName,
        npcNames: this.#npcNames,
        ...(scene === undefined ? {} : { currentScene: scene.display }),
      },
      debug: {
        ...this.#debug,
        worldVersion: this.#worldVersion,
        provider: this.#options.models.default.decision.protocol,
        model: this.#model,
        intentModel: this.#intentModel,
        providerCalls: this.#providerCalls,
        paused: this.#paused,
        lastPlayerIntent: this.#lastPlayerIntent,
        playerInputMode: this.#intentEnabled ? 'command-controlled' : 'legacy-speech',
        lastProviderCall: this.#lastCall,
        ...(this.#statusRoundError === undefined ? {} : { statusRoundError: this.#statusRoundError }),
        ...(this.#gameplay.status && Object.keys(this.#gameplay.status.policyErrors).length
          ? { statusPolicyError: this.#gameplay.status.policyErrors }
          : {}),
        ...Object.assign({}, ...this.#decisions.map(decision => decision.debug?.())),
      },
    }
  }

  /**
   * One player turn. A caller that is retrying an input the world already recorded passes that input's own
   * key: the store is idempotent by key, so the retry completes the queued input instead of adding another.
   */
  async submit(text: string, idempotencyKey?: string, onCommitted?: PlayerInputProgress): Promise<HostState> {
    return this.turn([text], idempotencyKey, onCommitted)
  }

  /**
   * One player turn of several inputs, such as a line and an action. Each input is adjudicated and committed
   * on its own path; the characters react once, to all of them. An input that is not accepted drops the
   * inputs after it, so a line meant to follow a refused action is never said; what the earlier inputs
   * committed still gets its reactions. No inputs is waiting: the round passes, then those who act on their
   * own get their turn.
   */
  async turn(
    inputs: readonly string[],
    idempotencyKey?: string,
    onCommitted?: PlayerInputProgress,
  ): Promise<HostState> {
    return WorldStore.withEventReadCache(() => this.#turn(inputs, idempotencyKey, onCommitted))
  }
  async #turn(
    inputs: readonly string[],
    idempotencyKey?: string,
    onCommitted?: PlayerInputProgress,
  ): Promise<HostState> {
    if (this.#idleRound) await this.#preemptExternalIdle()
    if (this.#busy || this.#escaping || this.#closing) throw new HostBusyError('请等待当前行动完成。')
    if (this.#paused) {
      this.#notice = 'NPC 已暂停：这次输入没有提交。恢复后再试。'
      return this.state()
    }
    const inActivity = this.#gameplay.activity?.current()?.game.active === true
    if (!inputs.length && !this.#canWait()) throw new TypeError('现在不能静观。')
    for (const text of inputs) {
      if (
        inActivity &&
        text.startsWith('/') &&
        !['/act ', '/status ', '/message '].some(prefix => text.startsWith(prefix))
      )
        throw new TypeError('活动期间禁止变量调试与未声明命令。')
      if (text.startsWith('/status ') && !this.#gameplay.status) throw new TypeError('本包没有状态脚本')
    }
    const round = this.#beginWork()
    this.#error = false
    this.#notice = ''
    this.#activationCycle = undefined
    this.#capacityBlocked.clear()
    const base = idempotencyKey ?? (inActivity ? randomUUID() : `web-playtest:${randomUUID()}`)
    const playerTurnId = inputs.length > 1 ? hashWorldJson('player-turn/v1', [base, inputs.length]) : undefined
    let compositePending = false
    let failed = false
    try {
      round.inputAfterSeq = (await this.#application.head(this.#address)).headSeq
      compositePending = inputs.length > 1
      let react = false
      const speechListeners = new Set<string>()
      const operationResponders: ResponseLimit[] = []
      const notices: string[] = []
      let committed = false
      let stepHead = round.inputAfterSeq
      const recordHead = () => {
        stepHead = this.#refreshStore.head(this.#address).headSeq
        if (!committed && stepHead > round.inputAfterSeq) {
          committed = true
          onCommitted?.()
        }
      }
      if (!inputs.length) {
        const tx = brandId('status-round:wait:' + hashWorldJson('player-wait/v1', base), 'TransactionId')
        onCommitted?.step?.(0, 'unknown')
        try {
          react = await this.#commitWait(round, tx)
        } catch (error) {
          // A throwing hook still records the pause. A lost acknowledgement
          // may also follow a successful commit. Check only this wait's proof.
          const proof = this.#refreshStore.readRoundAuthority(this.#address, tx)?.authority
          if (proof?.source === 'status-round' && proof.pause === true && proof.status === 'accepted') {
            onCommitted?.step?.(0, 'committed')
            recordHead()
          }
          throw error
        }
        onCommitted?.step?.(0, 'committed')
        if (react) {
          recordHead()
          round.clockAfterSeq = round.inputAfterSeq
        } else this.#notice = '已返回原提交结果，没有再次执行。'
      }
      for (const [index, text] of inputs.entries()) {
        const key = playerInputKey(base, index, inputs.length)
        let outcome: InputOutcome
        onCommitted?.step?.(index, 'unknown')
        try {
          outcome = await this.#commitInput(round, text, key, inActivity, playerTurnId)
        } catch (error: unknown) {
          const refused = error instanceof TypeError || error instanceof RangeError
          const actual = await this.#committedInput(key, text, inActivity, stepHead)
          if (actual === 'unknown' || actual === 'applied') {
            onCommitted?.step?.(index, 'unknown')
            if (error instanceof ExternalResultUnknownError) throw error
            throw new ExternalResultUnknownError(error, actual === 'applied')
          }
          const status = actual ?? (refused ? 'rejected' : 'unknown')
          onCommitted?.step?.(index, status)
          if (actual === 'committed' || actual === 'rejected') recordHead()
          if (status === 'committed' || (committed && !refused))
            this.#notice = '本轮已有步骤提交，请查看结果，不要整次重发。'
          // A rule refusal can stop a composite turn. Never hide a failure after a commit.
          if (index === 0 || !refused || actual !== undefined) throw error
          notices.push(error.message)
          break
        }
        const afterSeq = stepHead
        onCommitted?.step?.(index, outcome.accepted ? 'committed' : 'rejected')
        recordHead()
        if (outcome.accepted) round.clockAfterSeq = round.inputAfterSeq
        react ||= outcome.react
        if (outcome.react && this.#generated?.responders && text.startsWith('/act interact ')) {
          const id = JSON.parse(text.slice('/act interact '.length))?.definitionRef?.id
          if (typeof id === 'string' && Object.hasOwn(this.#generated.responders, id))
            operationResponders.push({
              afterSeq,
              throughSeq: stepHead,
              allowed: outcome.accepted ? this.#generated.responders[id]! : [],
            })
        }
        for (const id of outcome.speechListeners ?? []) speechListeners.add(id)
        if (outcome.notice !== undefined) notices.push(outcome.notice)
        if (!outcome.accepted) break
      }
      if (compositePending && !this.#gameplay.status) {
        // Without a status hook, world events and pacing must already see one turn.
        await this.#recordCompositeTurn(round)
        compositePending = false
      }
      if (committed) round.settlement = 'normal'
      if (react) {
        await this.#refresh()
        await this.#activateCharacters(
          round,
          speechListeners.size
            ? { speechListeners: [...speechListeners] }
            : operationResponders.length
              ? { operationResponders }
              : inActivity
                ? 'activity'
                : 'scene',
        )
      }
      if (committed) round.playerTurn = true
      if (notices.length) this.#notice = [...notices, this.#notice].filter(Boolean).join(' ')
    } catch (error: unknown) {
      failed = true
      round.cycle.control.observe('failed')
      throw error
    } finally {
      // Keep the first failure by identity, even if both cleanup steps hit the same broken store.
      const cleanupFailed = (step: string, error: unknown) => {
        if (!failed) {
          failed = true
          throw error
        }
        console.error(`[世界实例] 回合失败后，${step}时再次出错。`)
      }
      try {
        await this.#refresh().catch(error => cleanupFailed('刷新视图', error))
      } finally {
        await this.#endWork(round, compositePending).catch(error => cleanupFailed('结束回合', error))
      }
    }
    return this.state()
  }

  /** An exception can follow the SQLite commit but precede completion of the inbox job.
   * Match this exact transaction or player round, never an unrelated advance of the world head. */
  async #committedInput(key: string, text: string, inActivity: boolean, afterSeq: number) {
    const store = this.#refreshStore
    const head = store.head(this.#address).headSeq
    const route = text.startsWith('/message ')
      ? 'message:'
      : inActivity
        ? 'activity-world:'
        : text.startsWith('/status ')
          ? 'status:'
          : undefined
    if (route) {
      const tx = brandId(route + key, 'TransactionId')
      const record = head > afterSeq ? store.committedRound(this.#address, tx) : undefined
      if (!record || record.headSeq <= afterSeq) {
        // The device can have completed before an authored resolution rejects the
        // response. An unsettled write is not evidence that nothing happened.
        if (route !== 'message:') {
          const action = store.externalAction(this.#address, route === 'status:' ? tx + ':action' : tx)
          if (action?.dispatch === 'intent') return 'unknown'
          if (action?.terminalSource === 'invoke' && action.settlement === 'pending') return 'applied'
        }
        return
      }
      const status = store.readRoundAuthority(this.#address, tx)?.authority.status
      return status === 'accepted' ? 'committed' : status === 'rejected' ? 'rejected' : undefined
    }
    if (head <= afterSeq) return
    const round = await this.#application.roundStatus(this.#address, { idempotencyKey: key })
    if (!round) return
    for (const event of store.readEventsRange(this.#address, afterSeq, head, ['action.resolved'])) {
      const data = event.data as WorldJsonObject
      if (data.roundId === round.roundId && data.actorId === this.#playerId && data.sourceRole === 'player')
        return data.accepted === true ? 'committed' : 'rejected'
    }
    return undefined
  }

  /** Commits one input without letting anyone react. `accepted` is false when the world refused or never took it. */
  async #commitInput(
    round: HostRound,
    text: string,
    key: string,
    inActivity: boolean,
    playerTurnId?: ReturnType<typeof hashWorldJson>,
  ): Promise<InputOutcome> {
    await this.#application.yieldWriter(this.#address)
    const routed = await round.cycle.run(() =>
      routeGameplayInput({
        gameplay: this.#gameplay,
        status: this.#roundStatus,
        worldPath: resolve(this.#dataDirectory, 'world.sqlite'),
        address: this.#address,
        playerId: this.#playerId,
        manifest: this.#entities,
        publicationCharacters: this.#playSettings.publicationCharacters,
        signal: round.signal,
        text,
        key,
        inActivity,
        ...(playerTurnId !== undefined ? { playerTurnId } : {}),
      }),
    )
    if (routed) return routed
    this.#phaseLabel = text.startsWith('/') ? '正在执行命令' : '正在提交发言'
    this.#lastPlayerIntent = text.startsWith('/') ? 'command' : 'natural-language'
    try {
      const result = await round.cycle.run(() =>
        this.#application.submitText(this.#address, {
          text,
          idempotencyKey: key,
          ...(playerTurnId !== undefined ? { playerTurnId } : {}),
          principalId: this.#principalId,
          correlationId: key,
        }),
      )
      // A clarification is a durable answer, not a failure: nothing was spent and the world did not move.
      if (result.status === 'service_failed') {
        this.#error = true
        if (result.reason === 'candidate_source_order_invalid') {
          this.#notice =
            '模型把你的动作按与原文不符的顺序排列，这次输入没有提交。原文已保留；可以拆成“先表现、再移动”两句重试。'
          this.#lastPlayerIntent = 'model-output-invalid'
        } else if (result.reason === 'invalid_response') {
          this.#notice = '模型返回的输入解释格式无效，这次输入没有提交。原文已保留；可以重试或拆成两句。'
          this.#lastPlayerIntent = 'model-output-invalid'
        } else {
          this.#notice = '模型服务暂时无法完成请求，这次输入没有提交。请检查服务可用性后重试；无需改写输入。'
          this.#lastPlayerIntent = 'service-failed'
        }
        return { accepted: false, react: false }
      }
      if (result.status === 'clarification_required') {
        this.#notice = `${result.reason}（这次命令没有提交；请检查命令参数，或用 /act 指定完整交互。）`
        this.#lastPlayerIntent = 'clarification'
        return { accepted: false, react: false }
      }
      const notice = this.#intentEnabled
        ? playerResolutionNotice(
            resolve(this.#dataDirectory, 'world.sqlite'),
            this.#address,
            key,
            result.result.headSeq,
          )
        : undefined
      return {
        accepted: result.result.status === 'accepted',
        react: true,
        ...(notice === undefined ? {} : { notice }),
      }
    } catch (error: unknown) {
      this.#error = true
      this.#notice = await this.#whatBecameOf(key)
      console.error('Game host turn failed:', error instanceof Error ? error.message : 'unknown error')
      throw error
    }
  }

  #beginWork(kind: HostRoundKind = 'interaction', signal?: AbortSignal): HostRound {
    if (this.#busy || this.#closing) throw new HostBusyError('请等待当前行动完成。')
    const round = new HostRound(this.#execution, kind, this.#playSettings, {
      gameplay: this.#gameplay,
      pacingEnabled: this.#pacingEnabled,
      hasWakeRules: kind === 'interaction' && this.#worldEvents?.hasWakeRules === true,
      executionBudget: this.#options.executionBudget,
      onCycleOpened: this.#options.onCycleOpened,
      signal,
    })
    this.#round = round
    this.#occupyHost()
    if (kind === 'idle') return round
    this.#autonomyCycle = undefined
    this.#statusRoundError = undefined
    if (kind !== 'maintenance') this.#activityStepLimit = false
    const contacts = this.#habitContacts
    // Some roles can finish before an interrupted cycle skips settlement.
    if (contacts?.seen.size) {
      for (const [id, seqs] of contacts.pending) {
        for (const seq of seqs) if (contacts.seen.has(seq)) seqs.delete(seq)
        if (!seqs.size) contacts.pending.delete(id)
      }
      contacts.seen.clear()
    }
    return round
  }
  #occupyHost(): void {
    // Without a durable candidate the host slot itself owns the settlement
    // window. This also covers board actions and idle work during drain.
    if (this.#options.tailBackup === false) this.setTailAnchored(false)
    this.#busy = true
    this.#phaseLabel = '正在提交操作'
    this.#workDone = new Promise<void>(done => {
      this.#finishWork = done
    })
  }
  /** Group the actual player transactions while their request boundary is known.
   * Successful status hooks already record this round. They may fail or be absent. */
  async #recordCompositeTurn(round: HostRound): Promise<void> {
    const start = round.inputAfterSeq
    const cycleId = round.cycle.cycleId
    const address = this.#address
    const rows = this.#refreshStore.readEventsRange(address, start, this.#refreshStore.head(address).headSeq, [
      'action.resolved',
      'status.updated',
      'player-turn.recorded',
    ])
    const transactions = new Set<string>()
    for (const row of rows) {
      const data = row.data as WorldJsonObject
      if (
        row.eventType === 'player-turn.recorded' ||
        (row.eventType === 'status.updated' && (data.source as WorldJsonObject).kind === 'round')
      )
        return
      if (row.eventType === 'action.resolved' && data.sourceRole === 'player') transactions.add(row.transactionId)
    }
    if (transactions.size < 2) return
    await this.#application.withExecutionResources({ scope: this.#scope, address }, async ({ store }) => {
      const leases = new WriterLeaseService(resolve(this.#dataDirectory, 'world.sqlite'))
      try {
        await executeWorldRound(
          { store, leases, address, owner: 'player-turn:' + cycleId, signal: this.#scope.signal },
          snapshot => {
            const { round, turnCommits } = playerRoundNumber(snapshot.events, start, false)
            if (turnCommits < 2) return undefined
            return {
              events: [
                {
                  eventType: 'player-turn.recorded',
                  eventVersion: 1,
                  data: { round, cycleId },
                },
              ],
              authority: { source: 'player-turn', cycleId, transactions: [...transactions] },
            }
          },
        )
      } finally {
        leases.close()
      }
    })
  }

  async #endWork(round: HostRound, compositePending = false): Promise<void> {
    try {
      const { cycle } = round
      if (round.kind === 'maintenance') cycle.control.observe('interrupted')
      const reflectionStart = this.#reflectionThrough
      const settle = round.settlement === 'normal'
      const habits = settle && !this.#activityStepLimit && this.#options.habitExecution
      const statusAutonomy = round.statusAutonomyWindow && round.settlement !== 'none'
      const wakeEvents = !this.#activityStepLimit && round.eventWakeWindow && round.settlement !== 'none'
      let wakeDelivery: Promise<void> | undefined
      const settled = cycle.completeScheduled(
        { scheduler: this.#scheduler, pluginId: this.#options.plugins.scheduler!.id, context: this.#schedulerContext },
        async (afterSeq, runRound) => {
          const priorNotice = this.#notice,
            priorAutonomy = this.#autonomyCycle
          await this.#activateCharacters(round, 'scene', undefined, { afterSeq, runRound })
          // A resumed NPC can finish the enclosing scene too. Let each returned turn use the same cycle budget.
          while (cycle.canSettle && !this.#closing && !this.#escaping && !round.interruption) {
            const resumed = await this.#gameplay.activity?.recoverNestedReturn(
              () => this.#application.yieldWriter(this.#address),
              cycle.cycleId,
            )
            if (!resumed) break
            await this.#activateCharacters(round, 'activity', undefined, { afterSeq: resumed.afterSeq, runRound })
          }
          if (this.#round !== round) return
          await this.#refresh()
          if (this.#round !== round) return
          this.#notice = [...new Set([priorNotice, this.#notice].filter(Boolean))].join(' ')
          this.#autonomyCycle = priorAutonomy
        },
        wakeEvents || statusAutonomy || habits || (reflectionStart !== undefined && settle)
          ? async control => {
              if (wakeEvents) {
                wakeDelivery = this.#deliverWorldEventWakes(round, control)
                await wakeDelivery
              }
              if (statusAutonomy) await this.#runStatusAutonomy(round, control)
              if (habits && this.#runtimeCurrent() && !control.signal.aborted) {
                const committed = await this.#application.settleHabits({
                  ...habits,
                  ...(this.#habitContacts && { foreground: { ...this.#habitContacts, afterSeq: round.inputAfterSeq } }),
                  evaluateHabit: this.#policies.evaluateHabit,
                  executionResult: characterExecutionResult,
                  address: this.#address,
                  signal: control.signal,
                  rulebooks: this.#gameplay.rulebooks(resolve(this.#dataDirectory, 'world.sqlite')),
                  knownStatus: (events, id) => this.#gameplay.known(events, id),
                  externalOperation: id => this.#gameplay.modules?.has(id) ?? false,
                })
                if (committed && this.#round === round) await this.#refresh()
              }
              if (reflectionStart === undefined || !settle) return
              const through = await this.#application.settleReflections({
                address: this.#address,
                afterSeq: reflectionStart,
                policy: this.#policies.reflectionPolicy(this.#reflectionConfig),
                automaticHabits: this.#options.habitExecution !== undefined,
                pending: this.#pendingReflections,
                lastAttempted: this.#lastReflectionAttempts,
                remainingActivations: this.#activityStepLimit ? 0 : cycle.request.snapshot().remainingActivations,
                knownStatus: (events, id) => this.#gameplay.known(events, id),
                ...(this.#worldEvents
                  ? { occurrences: through => this.#worldEvents!.reflectionOccurrences(through) }
                  : {}),
                control,
                send: async (id, call, signal, check, asOfWorldSeq, context) => {
                  const reflect = this.#options.experiment?.reflection
                  if (!reflect)
                    return sendModel(
                      this.#llm,
                      id,
                      call,
                      { context: {} },
                      signal,
                      { session: {}, activation: signal, check, spend: () => {} },
                      !this.#options.plugins.llm,
                    )
                  check()
                  const output = await reflect(id, call, signal, asOfWorldSeq, this.#locationNames, context)
                  check()
                  return output
                },
              })
              if (round === this.#round && !control.signal.aborted && this.#runtimeCurrent())
                this.#reflectionThrough = through
            }
          : undefined,
      )
      // Drain any preempted claim before updating the view, even if its actor threw.
      const result = await settled
        .finally(() => wakeDelivery)
        .finally(async () => {
          if (this.#closing || this.#escaping || !this.#runtimeCurrent()) return
          // An earlier hook can commit even when a later one fails before the normal refresh.
          try {
            if (compositePending) await this.#recordCompositeTurn(round)
          } finally {
            if (this.#debug.headSeq !== this.#refreshStore.head(this.#address).headSeq) await this.#refresh()
          }
        })
      if (result.status === 'failed' && !this.#error) {
        this.#error = true
        this.#notice = '本次执行周期失败；已提交事实保留，未完成的操作和后续处理已停止。'
      }
      if (result.failure) {
        const failure = result.failure
        this.#error = true
        if (typeof failure === 'object') {
          observeExperiment(() => this.#options.experiment?.pluginFailure?.(failure.pluginId, failure.operation))
          console.error(`[插件 ${failure.pluginId}] ${failure.operation}：${failure.message}`)
          this.#notice = `插件 ${failure.pluginId} 的周期结算失败；已提交事实保留，未提交结算已停止。`
        }
      }
      if (
        !this.#closing &&
        !this.#escaping &&
        (await this.#gameplay.activity?.recoverNestedReturn(() => this.#application.yieldWriter(this.#address)))
      )
        await this.#refresh()
      this.#lastExecutionResult = result
      this.#debug.execution = {
        status: result.status,
        calls: result.calls,
        usage: result.usage,
        ...cycle.request.snapshot(),
      }
      if (round.warnings.length) this.#notice = [this.#notice, ...new Set(round.warnings)].filter(Boolean).join(' ')
    } finally {
      try {
        this.#worldEvents?.flushLive()
      } catch {
        this.#error = true
        this.#notice = '无法核实当前分支的世界事件记录，请检查存档。'
      }
      this.#releaseHost()
    }
  }
  #releaseHost(): void {
    if (this.#options.tailBackup === false) this.setTailAnchored(true)
    // Board and observation writes take the host slot without a Core execution request.
    this.#round?.cycle.request.close()
    this.#round = undefined
    this.#busy = false
    this.#phaseLabel = this.#paused ? 'NPC 已暂停' : '可以输入'
    this.#finishWork?.()
    this.#finishWork = undefined
    this.#scheduleExternalIdle()
  }
  isQuickReplay(request: ActivityRequest) {
    return this.#gameplay.activity?.isQuickReplay(this.#refreshStore, request) === true
  }
  async activityAction(request: ActivityRequest, onCommitted?: PlayerInputProgress): Promise<HostState> {
    return WorldStore.withEventReadCache(() => this.#activityAction(request, onCommitted))
  }
  async #activityAction(request: ActivityRequest, onCommitted?: PlayerInputProgress): Promise<HostState> {
    if (this.#idleRound) await this.#preemptExternalIdle()
    if (this.#busy || this.#escaping || this.#closing) throw new HostBusyError('请等待当前处理完成，或使用逃生按钮。')
    if (this.#paused) throw new TypeError('请先恢复 NPC，或使用逃生按钮。')
    if (!this.#gameplay.activity) throw new TypeError('本包没有安装游戏脚本。')
    const round = this.#beginWork()
    this.#error = false
    try {
      round.inputAfterSeq = (await this.#application.head(this.#address)).headSeq
      await this.#application.yieldWriter(this.#address)
      let index = 0
      onCommitted?.step?.(index, 'unknown')
      let changed: boolean
      try {
        changed = await this.#gameplay.activity.apply(request, () => {
          onCommitted?.step?.(index, 'committed')
          index++
          onCommitted?.step?.(index, 'unknown')
        })
      } catch (error) {
        const updates = this.#refreshStore.readEventsRange(
          this.#address,
          round.inputAfterSeq,
          this.#refreshStore.head(this.#address).headSeq,
          ['activity.updated'],
        )
        const has = (id: string) => updates.some(event => (event.data as WorldJsonObject).requestId === id)
        const quick = quickActivityKeys(request.requestId)
        const started = has(quick.start)
        const applied = has(ordinaryActivityKey(request.requestId)) || has(quick.operation)
        if (started) onCommitted?.step?.(0, 'committed')
        if (applied) onCommitted?.step?.(index, 'committed')
        else if ((!started || index > 0) && (error instanceof TypeError || error instanceof RangeError))
          onCommitted?.step?.(index, 'rejected')
        if (started || applied) {
          onCommitted?.()
          this.#notice = '已有游戏操作提交，请查看结果，不要整次重发。'
        }
        throw error
      }
      const committed = (await this.#application.head(this.#address)).headSeq > round.inputAfterSeq
      if (changed && committed) round.settlement = 'normal'
      else if (changed && request.operation === 'retry') round.settlement = 'retryClock'
      onCommitted?.step?.(index, 'committed')
      if (committed) onCommitted?.()
      this.#notice = changed ? '游戏操作已提交。' : '已返回原提交结果，没有再次执行。'
      if (changed) {
        round.clockAfterSeq = round.inputAfterSeq
        // Show the operation's result before the next participant spends its model call.
        await this.#projectCommitted(round, this.#refreshStore)
        await this.#activateCharacters(round, 'activity')
        if (committed) round.playerTurn = true
      }
    } catch (error) {
      round.cycle.control.observe('failed')
      throw error
    } finally {
      try {
        await this.#refresh()
      } finally {
        await this.#endWork(round)
      }
    }
    return this.state()
  }
  /** A replay returns its durable receipt without running another hook or reaction. */
  async #commitWait(round: HostRound, transactionId: string): Promise<boolean> {
    if (!this.#gameplay.status || this.#escaping || this.#closing) throw new HostBusyError('静观未开始。')
    await this.#application.yieldWriter(this.#address)
    const result = await this.#gameplay.status.endRound(
      resolve(this.#dataDirectory, 'world.sqlite'),
      this.#address,
      round.inputAfterSeq,
      true,
      transactionId,
    )
    if (result.replayed) return false
    this.#statusRoundError = result.ok ? undefined : result.error
    round.statusSettled = true
    round.playerTurn = true
    if (!result.ok) throw new PluginFaultError(this.#options.plugins.status!.id, 'onCycleEnd', false)
    return true
  }

  #installCycleHooks(): void {
    // Hooks live for the world lifetime. Only the matching request can supply settlement inputs.
    const owner = (cycleId: string) => (this.#round?.cycle.cycleId === cycleId ? this.#round : undefined)
    const coreRead = <T>(work: () => T): T => hostCallback(this.#callbackErrors, work)
    const activities = this.#gameplay.activity
    if (activities?.hasNestedActivities)
      this.#scope.context.effect(() =>
        this.#execution.registerCoreCycleEndHook({
          pluginId: this.#options.plugins.activities!.id,
          hookId: 'nested-activity-return',
          order: -25,
          resolve: (snapshot, cycleId) => coreRead(() => activities.prepareNestedReturn(snapshot, cycleId)),
          resolveOnCallLimit: (snapshot, cycleId) => coreRead(() => activities.prepareNestedReturn(snapshot, cycleId)),
        }),
      )
    if (activities?.hasAutomaticEntries)
      this.#scope.context.effect(() =>
        this.#execution.registerCoreCycleEndHook({
          pluginId: this.#options.plugins.activities!.id,
          hookId: 'nested-activity-entry',
          order: -12,
          resolve: (snapshot, cycleId) => {
            const round = owner(cycleId)
            const start = round?.clockAfterSeq
            if (round?.settlement !== 'normal' || start === undefined) return
            return coreRead(() => activities.prepareAutomaticEntry(snapshot, start, cycleId))
          },
        }),
      )
    if (this.#gameplay.status)
      this.#scope.context.effect(() =>
        this.#execution.registerCoreCycleEndHook({
          pluginId: this.#options.plugins.status!.id,
          hookId: 'status-cycle',
          order: -20,
          resolve: (snapshot, cycleId) => {
            const round = owner(cycleId)
            if (round?.settlement !== 'normal' || round.statusSettled) return
            const status = this.#gameplay.status!
            const truth = coreRead(() => status.truth(snapshot.events))
            const count = coreRead(() =>
              playerRoundNumber(snapshot.events as readonly StoredWorldEvent[], round.inputAfterSeq, false),
            )
            return status.cycleEffects({
              events: snapshot.events,
              truth,
              ...count,
              cycleId,
              playerTurn: round.playerTurn,
            })
          },
        }),
      )
    if (this.#worldEvents)
      this.#scope.context.effect(() =>
        this.#execution.registerCoreCycleEndHook({
          pluginId: 'host-world-events',
          hookId: 'settle',
          order: -15,
          resolveOnCallLimit: (snapshot, cycleId) => {
            const start = owner(cycleId)?.clockAfterSeq
            if (start !== undefined) return this.#worldEvents!.settleCurrentClock(snapshot, cycleId, start)
          },
          resolve: (snapshot, cycleId) => {
            const round = owner(cycleId)
            if (!round || round.settlement === 'none') return
            return this.#worldEvents!.settle(snapshot, cycleId, round.inputAfterSeq, round.settlement === 'retryClock')
          },
        }),
      )
    if (this.#gameplay.pacing || this.#gameplay.activity)
      this.#scope.context.effect(() =>
        this.#execution.registerCoreCycleEndHook({
          pluginId: this.#gameplay.pacing ? this.#options.plugins.pacing!.id : this.#options.plugins.activities!.id,
          hookId: 'pacing-cycle',
          order: -10,
          resolve: (snapshot, cycleId) => {
            const round = owner(cycleId)
            if (round?.settlement !== 'normal') return
            if (this.#gameplay.pacing && this.#pacingEnabled)
              return this.#gameplay.pacing.prepareCycle(
                snapshot,
                round.inputAfterSeq,
                cycleId,
                coreRead,
                (kind, error) =>
                  this.#reportWakeupWarning(
                    round,
                    isPluginFault(error)
                      ? error
                      : invalidPluginResult(
                          createPluginCallContext(this.#scope),
                          kind === 'activity' ? this.#options.plugins.activities!.id : this.#options.plugins.pacing!.id,
                          'nominate',
                        ),
                  ),
                this.#worldEvents,
              )
            const world = activityWorldFromEvents(
              this.#refreshScenes,
              this.#address,
              snapshot.head.headSeq,
              snapshot.events,
              snapshot.manifest,
            )
            const scoped = {
              ...world,
              truth: (status: Parameters<typeof world.truth>[0]) => coreRead(() => world.truth(status)),
              worldView: (actor: string) => coreRead(() => world.worldView(actor)),
            }
            const ready =
              this.#gameplay.activity?.autoStartCandidates(scoped, error =>
                this.#reportWakeupWarning(
                  round,
                  isPluginFault(error)
                    ? error
                    : invalidPluginResult(
                        createPluginCallContext(this.#scope),
                        this.#options.plugins.activities!.id,
                        'nominate',
                      ),
                ),
              ) ?? []
            return ready.length
              ? this.#gameplay.activity!.prepareAutoStart(
                  this.#gameplay.activity!.chooseAutoStart(ready),
                  scoped,
                  cycleId,
                )
              : undefined
          },
        }),
      )
  }
  /** Rounds are kept by the status script, and a running activity has its own turns. */
  #canWait(): boolean {
    return this.#gameplay.status !== undefined && this.#gameplay.activity?.current()?.game.active !== true
  }
  async logicalTime(): Promise<number> {
    return this.#application.logicalTime(this.#address)
  }
  async advanceLogicalTime(targetTime: number): Promise<HostState> {
    if (this.#busy || this.#escaping || this.#closing || this.#paused || this.#savingNode || this.#roundHolds > 0)
      throw new HostBusyError('当前实例不能推进逻辑时间。')
    const round = this.#beginWork('maintenance')
    try {
      await this.#application.yieldWriter(this.#address)
      const native = this.#gameplay.native
      await this.#application.advanceLogicalTime(
        this.#address,
        targetTime,
        native
          ? { resolveElapsed: (snapshot, fromTime, toTime) => native.settleElapsedTime(snapshot, fromTime, toTime) }
          : undefined,
      )
      await this.#refresh()
      return await this.state()
    } finally {
      await this.#endWork(round)
    }
  }
  async saveNode(title: string) {
    if (!this.supportsHistoryRestore()) throw new TypeError('当前宿主能力尚不支持外部状态配对保存。')
    if (this.#busy || this.#escaping || this.#closing || this.#paused)
      throw new HostBusyError('请等待当前行动完成并恢复 NPC 后保存节点。')
    const round = this.#beginWork('maintenance')
    this.#savingNode = true
    try {
      this.#memory?.cancelBackground?.()
      await this.#memory?.waitForBackground?.()
      await this.#application.deliver(this.#address, 'story-node:deliver')
      await this.#application.yieldWriter(this.#address)
      let externalCheckpoints: readonly ExternalCheckpointRecord[] | undefined
      if (this.#capabilities?.externalEffects) {
        if (hasUnsettledExternalActions(this.#dataDirectory))
          throw new TypeError('存在尚未结清的外部行动，不能保存故事节点。')
        externalCheckpoints = await this.#capabilities.captureCheckpoints(randomUUID(), AbortSignal.timeout(15_000))
      }
      const aliases = this.#memory?.snapshotAliases?.(this.#characterIds) ?? {}
      const saved = await saveStoryNode(
        this.#dataDirectory,
        this.#address,
        this.#activationPackHash,
        title,
        aliases,
        this.#storyParentNodeId,
        this.#options.logicalDirectory,
        this.#memory?.snapshotArchives?.(this.#characterIds) ?? {},
        this.#memoryId,
        this.#pluginSet(),
        externalCheckpoints,
      )
      if (this.#unpairedHistory) this.#unpairedHistory = unpairedExternalHistory(this.#dataDirectory)
      return saved
    } finally {
      try {
        await this.#endWork(round)
      } finally {
        this.#savingNode = false
      }
    }
  }
  /** Automatic-start checks for authoring tools: the last round's, or recomputed now without starting anything. */
  autoStartEvaluations(mode: 'last' | 'now'): readonly AutoStartEvaluation[] {
    return (
      (mode === 'last' ? this.#gameplay.activity?.lastAutoStart() : this.#gameplay.activity?.evaluateAutoStart()) ?? []
    )
  }
  // The test fixture supplies the storage experiment. Neither method is an HTTP or plugin capability.
  #noticeScope() {
    if (this.#closing || this.#busy || this.#savingNode || this.#escaping) throw new HostBusyError('世界正在处理行动。')
    return {
      directory: this.#dataDirectory,
      address: this.#address,
      worldVersion: this.#worldVersion,
      rules: this.#generated?.worldEvents,
    }
  }
  pendingNoticeCatalog() {
    return readNoticeCatalog(this.#noticeScope())
  }
  registerPendingNotice(request: NoticeRegistration) {
    return registerNotice(this.#noticeScope(), request)
  }
  boardNotices() {
    if (this.#paused || this.#gameplay.activity?.current()?.game.active) return []
    return this.#worldEvents?.boardNotices(this.#playerId) ?? []
  }
  knownNotices() {
    return this.#worldEvents?.knownNotices(this.#playerId) ?? []
  }
  async applyBoardAction(
    occurrenceId: string,
    operation: BoardOperation,
    beforeCommit?: () => void,
    onCommitted?: PlayerInputProgress,
  ) {
    if (this.#idleRound) await this.#preemptExternalIdle()
    if (this.#busy || this.#closing || this.#paused || this.#savingNode || this.#escaping)
      throw new HostBusyError('请等待当前行动完成。')
    if (!this.#worldEvents || this.#gameplay.activity?.current()?.game.active)
      throw new TypeError(operation === 'read' ? '当前无法查看这张告示。' : '当前无法办理这项告示操作。')
    // Board commands reserve the same host slot as a turn, without opening a game cycle.
    this.#occupyHost()
    try {
      await this.#application.yieldWriter(this.#address)
      onCommitted?.step?.(0, 'unknown')
      const owner = 'notice-board:' + randomUUID()
      const accepted = () => {
        onCommitted?.step?.(0, 'committed')
        onCommitted?.()
      }
      try {
        await this.#worldEvents.applyBoardAction(
          resolve(this.#dataDirectory, 'world.sqlite'),
          this.#playerId,
          occurrenceId,
          operation,
          owner,
          beforeCommit,
        )
      } catch (error) {
        // This command can commit without a player action event. Only its own
        // committed round proves that the board advanced before the exception.
        if (this.#refreshStore.committedRound(this.#address, brandId(owner, 'TransactionId'))) {
          accepted()
          this.#error = true
          this.#notice = '告示操作已提交，请查看当前结果，不要重复提交。'
          await this.#refresh()
        } else if (error instanceof TypeError || error instanceof RangeError) onCommitted?.step?.(0, 'rejected')
        throw error
      }
      accepted()
      this.#error = false
      this.#notice = operation === 'read' ? '已查看告示。' : operation === 'enroll' ? '已报名。' : '已放弃报名。'
      await this.#refresh()
    } finally {
      this.#releaseHost()
    }
  }

  /** Read-only inspection of the same observer projection used by the actor loop.
   * No history or model context is inferred from a later world state. */
  knownStatusAt(events: readonly import('@perspectra/core/kernel').RulebookEvent[], observerId: string) {
    return this.#gameplay.known(events, observerId)
  }
  /** The author's status definition (statuses and operations) from the loaded status script, for authoring tools. */
  statusDefinition(): {
    readonly statuses: readonly StatusDefinition[]
    readonly operations: readonly StatusOperation[]
    readonly hasRoundHook: boolean
  } {
    return {
      statuses: this.#gameplay.status?.statuses ?? [],
      operations: this.#gameplay.status?.operations ?? [],
      hasRoundHook: this.#gameplay.status?.hasRoundHook ?? false,
    }
  }
  activityDefinitions(): readonly ActivityDefinitionView[] {
    return this.#gameplay.activity?.definitions() ?? []
  }
  /**
   * What a non-player character would be offered right now, for authoring tools: the same resolver chain and context
   * her turn request uses (core, communication, status policy, running activity), narrowed by her autonomy
   * whitelist when she is an autonomous role. Reads committed events only; nothing is resolved or written.
   */
  characterAffordances(characterId: string): readonly ActionAffordance[] {
    const path = resolve(this.#dataDirectory, 'world.sqlite')
    const store = new WorldStore(path)
    try {
      const stored = store.readManifest(this.#address)
      if (!stored) throw new Error('世界尚未初始化')
      const manifest = stored.manifest as CompiledWorldManifest
      const { rulebookId, version } = manifest.rulebook
      const rules = this.#gameplay.rulebooks(path)
      return rules.resolve(rulebookId, version, 'lens', this.#address).affordances({
        manifest,
        manifestHash: stored.manifestHash,
        events: store.readEvents(this.#address),
        characterId,
        asOfWorldSeq: store.head(this.#address).headSeq,
        publicationCharacters: this.#playSettings.publicationCharacters,
        resolutionAuthority: resolutionAuthority('agent', 'standard'),
      })
    } finally {
      store.close()
    }
  }
  // Native operations, activity initialization and pacing share one ordered sequence of draws,
  // even when the pack declares no foreground activities.
  #draws: number[] = []
  #replay: readonly number[] = []
  readonly #drawRandom = () => {
    const value = this.#replay[this.#draws.length] ?? this.#options.experiment?.random('host') ?? Math.random()
    this.#draws.push(value)
    return value
  }
  beginRoundRandom(values?: readonly number[]): void {
    this.#draws = []
    this.#replay = values ?? []
  }
  get pacingEnabled(): boolean {
    return this.#pacingEnabled
  }
  /** The player's switch. It applies from the next round's end, never to one in progress. `keep` is false when a
   * replay or a reopened candidate takes the choice from its record rather than the player. */
  async setPacing(enabled: boolean, keep = true): Promise<HostState> {
    if (!this.#gameplay.pacing) throw new TypeError('当前世界没有剧情节奏可开关')
    if (keep && (this.#busy || this.#escaping)) throw new HostBusyError('请等待本轮结束后再切换剧情节奏。')
    this.#pacingEnabled = enabled
    if (keep) writePacingPreference(this.#options.logicalDirectory ?? this.#options.dataDirectory, enabled)
    return this.state()
  }
  /** Why the last round did or did not bring an event; for the creator's tools only. */
  pacingDecision() {
    return this.#gameplay.pacing?.lastDecision ?? null
  }
  roundRandom(): number[] {
    return [...this.#draws]
  }
  holdCognition(): void {
    clearTimeout(this.#prepareTimer)
    this.#roundHolds++
    this.#idleRound?.abort()
    try {
      this.#memory?.holdInstallation?.()
    } catch (error) {
      this.#roundHolds--
      this.#scheduleExternalIdle()
      throw error
    }
  }
  releaseCognition(): void {
    this.#roundHolds = Math.max(0, this.#roundHolds - 1)
    try {
      this.#memory?.releaseInstallation?.()
    } finally {
      this.#scheduleExternalIdle()
    }
  }
  #track(turn: ActivationTurn): ActivationTurn {
    return {
      run: async (characterId, options) => {
        const id = String(characterId)
        this.#running.set(id, (this.#running.get(id) ?? 0) + 1)
        const complete = this.#offscene.track(id)
        let interruptedBeforeWrite = false
        try {
          const result = await turn.run(characterId, options)
          interruptedBeforeWrite =
            result.status === 'interrupted' &&
            !result.controlledCommitted &&
            !result.publicationCommitted &&
            !result.mindOpsCommitted
          return result
        } finally {
          complete(interruptedBeforeWrite)
          const left = (this.#running.get(id) ?? 1) - 1
          if (left > 0) this.#running.set(id, left)
          else this.#running.delete(id)
        }
      },
    }
  }
  beginPlayerInput() {
    return this.#offscene.beginInput()
  }
  /** Only permanent close or discarding a candidate may interrupt display across turns. */
  abortForClose(): void {
    this.#displayAbort.abort()
    this.abortWork()
  }
  abortWork(nextPlayerInput = false): void {
    if (nextPlayerInput) this.#offscene.interrupt()
    else this.#offscene.clear()
    this.#capabilities?.cancelPending()
    this.#round?.abort(nextPlayerInput ? 'nextInput' : 'stop')
  }
  /** Debounce consecutive inputs. No player work, lease or selection is reserved by precomputation. */
  prepareNextRound(): void {
    clearTimeout(this.#prepareTimer)
    const cache = this.#tailCache
    if (!cache || this.#closing) return
    this.#prepareTimer = setTimeout(() => {
      this.#prepareTimer = undefined
      if (
        this.#closing ||
        this.#busy ||
        this.#paused ||
        this.#escaping ||
        this.#savingNode ||
        this.#roundHolds ||
        this.#preparing
      )
        return
      this.#preparing = cache
        .prepare()
        .catch(() => {
          process.emitWarning('未能预制回合起点，下次行动将按需备份。')
        })
        .finally(() => {
          this.#preparing = undefined
        })
    }, 350)
    this.#prepareTimer.unref()
  }

  #requireRoundIdle(): void {
    if (this.#busy || this.#escaping || this.#paused) throw new HostBusyError('当前玩家回合尚未完成。')
    if (!this.#runtimeCurrent()) throw new Error('branch runtime expired')
  }
  async settleRound(snapshotTarget: string): ReturnType<typeof snapshotTail>
  async settleRound(): Promise<ReturnType<typeof assertSettled>>
  async settleRound(snapshotTarget?: string) {
    // TailRoundRuntime reserves player work before entering #turn. Let idle teardown drain here too.
    if (this.#idleRound) await this.#preemptExternalIdle()
    clearTimeout(this.#prepareTimer)
    if (this.#preparing) await this.#preparing
    this.#requireRoundIdle()
    // Avoid a new lease transaction undoing an idle backup of the already drained World.
    if (snapshotTarget === undefined || !this.#tailCache?.stillSettled()) {
      await this.#application.deliver(this.#address, 'tail-round:deliver')
      await this.#application.yieldWriter(this.#address)
    }
    this.#requireRoundIdle()
    if (snapshotTarget === undefined)
      return (
        this.#tailCache?.settled(this.#address) ?? assertSettled(this.#dataDirectory, this.#address, undefined, 'live')
      )
    this.#tailCache ??= new TailSnapshotCache(this.#dataDirectory)
    const aliases = this.#memory?.snapshotAliases?.(this.#characterIds) ?? {}
    const snapshot = await snapshotTail(this.#dataDirectory, snapshotTarget, this.#address, aliases, this.#tailCache)
    this.#records.snapshotBase(basename(snapshotTarget))
    return snapshot
  }
  async snapshotRound(target: string) {
    return this.settleRound(target)
  }
  async refreshMemory(): Promise<HostState> {
    if (this.#savingNode || this.#closing) throw new HostBusyError('正在保存节点。')
    if (!this.#memory?.startRefresh) throw new TypeError('本次运行没有开启 Core 记忆。')
    this.#memory.startRefresh(this.#characterIds)
    if (this.#capacityBlocked.size && this.#memory.waitForBackground) {
      void this.#memory
        .waitForBackground()
        .then(() => {
          if (this.#closing) return
          this.#capacityBlocked.clear()
          this.#scheduleExternalIdle()
        })
        .catch(error =>
          console.warn(
            '[external idle] memory refresh did not resume wakeups:',
            error instanceof Error ? error.name : 'error',
          ),
        )
    }
    this.#notice = '长期记忆已开始后台整理，可以继续游玩。'
    return this.state()
  }
  async cancelMemory(): Promise<HostState> {
    this.#memory?.cancelBackground?.()
    this.#notice = '已取消未完成的后台整理；已安装档案和近期经历保留。'
    return this.state()
  }
  async waitForMemory(): Promise<void> {
    await this.#memory?.waitForBackground?.()
  }
  async escape(): Promise<HostState> {
    if (this.#savingNode || this.#closing) throw new HostBusyError('正在保存节点。')
    if (this.#escaping) return this.#escaping
    // Set the override before awaiting anything. Late model outputs are cancelled,
    // and the host waits for the in-flight writer to release its lease.
    this.#offscene.clear()
    this.#capabilities?.cancelPending()
    this.#round?.abort()
    this.#escaping = (async () => {
      await this.#workDone
      await this.#application.yieldWriter(this.#address)
      await this.#gameplay.activity?.escape()
      this.#paused = false
      this.#error = false
      this.#phaseLabel = '可以输入'
      this.#notice = '已逃离活动，恢复原本合法的交互能力；已经提交的经历保留。'
      await this.#refresh()
      return this.state()
    })()
    try {
      return await this.#escaping
    } finally {
      this.#escaping = undefined
    }
  }

  /** Structured UI choices remain proposals and follow the same Rulebook path as /act. */
  async perform(
    action: HostAction,
    _line?: PlayerLine,
    idempotencyKey?: string,
    onCommitted?: PlayerInputProgress,
  ): Promise<HostState> {
    const board = boardCommand(action, _line)
    if (board) {
      this.holdCognition()
      try {
        await this.applyBoardAction(board.occurrenceId, board.operation, undefined, onCommitted)
        return await this.state()
      } finally {
        this.releaseCognition()
      }
    }
    const handoff = handoffRequest(action, idempotencyKey)
    if (handoff) {
      if (_line) throw new TypeError('接力不能附带发言')
      return this.activityAction(handoff, onCommitted)
    }
    if (isWait(action)) return this.turn([], idempotencyKey, onCommitted)
    const entry = activityEntry(action, idempotencyKey)
    if (entry) {
      const current = entry.useForeground
        ? this.#gameplay.activity?.view(this.#playerId)
        : this.#gameplay.activity
            ?.views(this.#playerId)
            .find(view => view.activityKey === action.parameters.activityKey)
      return this.activityAction(entry.request(current), onCommitted)
    }
    return this.submit(actionText(action), idempotencyKey, onCommitted)
  }
  /**
   * What actually became of an input whose turn failed.
   *
   * A turn can fail after the input was durably recorded - a Host that lost its writer lease while the page
   * sat idle, an interrupted process - and the durable input queue completes it later. Telling the player
   * to say it another way then invites a second submission, and the world does the same thing twice; so the
   * player is told the state instead. An input the world never received is the case where retrying is right.
   */
  async #whatBecameOf(idempotencyKey: string): Promise<string> {
    const jobs = new PlayerInputJobs(resolve(this.#dataDirectory, 'world.sqlite'))
    try {
      const job = jobs.read(this.#address, idempotencyKey)
      if (job === undefined) return '本轮失败，这条输入没有被世界受理；可以重新说一次。'
      if (job.status === 'failed')
        return '这条输入因插件故障结束，尚未提交的操作已终止。此前已提交结果保留；请修复插件后重新操作。'
      return job.status === 'completed'
        ? '这一轮其实已经完成了，请看转录。'
        : `你的输入已被世界记录（状态 ${job.status}），它会在世界能写入时完成——请不要重发。`
    } catch {
      return '本轮失败，详情只保留在本机终端。'
    } finally {
      jobs.close()
    }
  }

  async pause(): Promise<HostState> {
    this.#paused = true
    this.#offscene.clear()
    this.#capabilities?.cancelPending()
    this.#round?.abort()
    this.#notice = 'NPC 已暂停：暂停期间的输入不会推进世界。'
    return this.state()
  }

  async resume(): Promise<HostState> {
    this.#paused = false
    this.#notice = '已恢复。'
    this.#phaseLabel = '可以输入'
    await this.#refresh().catch(() => {})
    this.#scheduleExternalIdle()
    return this.state()
  }

  close(): Promise<void> {
    return (this.#closePromise ??= this.#close())
  }

  async #close(): Promise<void> {
    this.#closing = true
    this.#displayAbort.abort()
    this.#offscene.clear()
    clearTimeout(this.#prepareTimer)
    if (this.#preparing) await this.#preparing
    this.#tailCache?.close()
    this.#tailCache = undefined
    clearTimeout(this.#externalIdleTimer)
    this.#idleRound?.abort()
    // A board write is local and has no execution cycle to abort. Drain it before disposing the store.
    if (this.#busy && !this.#round) await this.#workDone
    this.#pluginsReady = false
    this.#inspector.configure(false)
    this.#lastCandidates.clear()
    const scope = this.#scope
    const closingScope = scope?.close()
    this.#round?.abort()
    this.#capabilities?.cancelPending()
    if (scope) await waitForWorkOrAbort(this.#workDone, scope.signal)

    let scopeFailed = false
    if (closingScope) {
      try {
        const report = await closingScope
        for (const { resource } of report.failed) console.error(`[世界实例] 资源 ${resource} 清理失败。`)
        for (const resource of report.timedOut) console.error(`[世界实例] 资源 ${resource} 清理超时。`)
      } catch {
        scopeFailed = true
      }
    }

    let applicationSettled = false
    let applicationFailure: unknown
    try {
      await this.#application.close()
      applicationSettled = true
    } catch (error) {
      applicationFailure = error
    }
    if (!applicationSettled) throw applicationFailure
    if (scopeFailed) console.error('[世界实例] scope 清理未完成。')
  }

  #coreRules(): RulebookRegistry {
    return this.#coreRegistry
  }

  #reportWakeupWarning(round: HostRound, fault: { readonly pluginId: string; readonly message: string }): void {
    console.error(`[插件 ${fault.pluginId}] ${fault.message}`)
    round.warnings.push(`插件 ${fault.pluginId} 本次未能提供额外处理机会，其他处理继续。`)
  }

  #dueCandidates(round: HostRound, store: WorldStore): AutonomousRole[] {
    try {
      return (
        this.#gameplay.autonomy?.due(
          store,
          this.#address,
          this.#playerId,
          round.inputAfterSeq,
          store.head(this.#address).headSeq,
          id => this.#offscene.pending(id) && this.#scene?.present.some(person => person === id) === false,
        ) ?? []
      )
    } catch (error) {
      if (!isPluginFault(error)) throw error
      this.#reportWakeupWarning(round, error)
      return []
    }
  }

  async #activateCharacters(
    round: HostRound,
    source: 'scene' | 'activity' | ScopedReactions = 'scene',
    requestedCharacter?: CharacterId,
    followUp?: { afterSeq: number; runRound: ExecutionRoundRunner },
  ): Promise<CharacterTurnResult | undefined> {
    await this.#application.yieldWriter(this.#address)
    if (this.#escaping || this.#closing || this.#round !== round || round.interruption || this.#activityStepLimit)
      return
    const path = resolve(this.#dataDirectory, 'world.sqlite')
    const { cycle, signal } = round
    const afterSeq = followUp?.afterSeq ?? round.inputAfterSeq
    const runRound: ExecutionRoundRunner = followUp?.runRound ?? (input => this.#scheduleRound(cycle.control, input))
    const catalog = this.#gameplay.activity
    const clockWindowStart = round.settlement === 'normal' ? round.clockAfterSeq : undefined
    const entryAfterSeq = followUp && catalog?.hasAutomaticSteps ? afterSeq : clockWindowStart
    const yieldWriter = () => this.#application.yieldWriter(this.#address)
    const advanceActivity = async (afterSeq: number | undefined, signal: AbortSignal) => {
      const result = await catalog?.advanceBeforeReactions(afterSeq, cycle.cycleId, signal, yieldWriter)
      if (result === 'limit' && this.#round === round) {
        this.#activityStepLimit = true
        this.#notice = '日程已推进一段。选择「继续日程」从当前进度继续。'
      }
      return result ?? 'waiting'
    }
    if (!requestedCharacter && !this.#paused) {
      await advanceActivity(followUp && !catalog?.hasAutomaticSteps ? undefined : entryAfterSeq, signal)
      if (this.#activityStepLimit) return
    }
    return this.#application.withExecutionResources(
      { scope: this.#scope, address: this.#address, signal },
      async ({ store, createTurn: bindTurn }) => {
        try {
          if (this.#paused) return
          const createTurn = this.#turnFactory(round, path, store, bindTurn)
          const turn = createTurn()
          if (requestedCharacter)
            return await cycle.control.activate(requestedCharacter, (signal, onProgress) =>
              this.#track(turn).run(requestedCharacter, {
                onProgress,
                signal,
                maxCalls: 2,
                maxModelCalls: this.#playSettings.maximumNpcCalls,
              }),
            )
          this.#phaseLabel = '角色正在处理场景与行动结果'
          const scheduledActivity = catalog?.current()
          const newActivity = Boolean(
            followUp &&
              scheduledActivity?.game.active &&
              store
                .readEventsRange(this.#address, afterSeq, store.head(this.#address).headSeq, ['activity.updated'])
                .some(event => {
                  const data = event.data as WorldJsonObject,
                    source = data.source as WorldJsonObject | undefined
                  return (
                    (data.operation === 'start' || data.operation === 'resume') &&
                    (data.state as WorldJsonObject | undefined)?.id === scheduledActivity.id &&
                    source?.kind === 'cycle' &&
                    source.cycleId === cycle.cycleId
                  )
                }),
          )
          let activityTurns = 0
          const trackedActivityTurn = this.#track(turn)
          const activity = createActivityRound({
            activity: catalog,
            ...(catalog && (catalog.hasNestedActivities || catalog.hasAutomaticSteps)
              ? {
                  enterAfterTurn: (signal: AbortSignal) => advanceActivity(entryAfterSeq, signal),
                }
              : {}),
            settings: this.#playSettings,
            address: this.#address,
            signal,
            store,
            turn: {
              run: (id, options) => {
                activityTurns++
                return trackedActivityTurn.run(id, options)
              },
            },
            world: this.#worldReader(),
            resultUnknown: () => false,
          })
          if (activity && (!followUp || newActivity)) {
            const result = await runRound(activity)
            if (this.#round !== round || this.#activityStepLimit) return
            activityNotice(this.#roundStatus, result)
            if (
              activityTurns === 0 &&
              activity.activity?.next() !== undefined &&
              !signal.aborted &&
              !['plugin_failed', 'plugin_invalid', 'interrupted', 'result_unknown'].includes(result.terminalReason)
            ) {
              this.#notice = '当前调度器本次未安排活动角色处理，活动停留在当前轮次；可再次请求处理或更换调度器。'
              return
            }
            if (['plugin_failed', 'plugin_invalid'].includes(result.terminalReason)) return
          }
          const active = catalog?.current()
          const due =
            followUp || this.#playSettings.autonomyOpportunities === 0
              ? []
              : this.#dueCandidates(round, store).filter(
                  role => !active?.game.active || !active.participants.includes(role.characterId),
                )
          round.interruptible =
            !this.#gameplay.activity?.current()?.game.active && !due.some(role => role.waitForDecision)
          const extraWakeups = followUp ? [] : [...this.#execution.wakeupSources()]
          if (!followUp && this.#attention && round.settlement === 'normal') {
            const attention = await this.#application.settleAttention({
              address: this.#address,
              signal,
              characterIds: this.#characterIds.filter(id => !active?.game.active || !active.participants.includes(id)),
              evaluate: this.#attention.evaluate,
            })
            if (attention) extraWakeups.push(attention.source)
          }
          if (source !== 'scene' || (!followUp && due.length > 0 && this.#onlyPassiveResults(store, afterSeq))) {
            const counts = new Map<CharacterId, number>()
            const beforeReactions = store.head(this.#address).headSeq
            if (typeof source === 'object' && !activity) {
              if (!('speechListeners' in source) || active?.game.active) {
                const replies = await this.#runSceneReactions(
                  round,
                  afterSeq,
                  store,
                  turn,
                  [],
                  [],
                  active,
                  runRound,
                  source,
                )
                round.recordAbsorption(due, replies)
                for (const { characterId } of replies) counts.set(characterId, (counts.get(characterId) ?? 0) + 1)
              }
            }
            const beforeAutonomy = store.head(this.#address).headSeq
            await this.#autonomousRound(round, store, createTurn, due, extraWakeups, counts, runRound)
            // A scene NPC can change facts used by the foreground activity's automatic steps.
            if (
              active?.game.active &&
              catalog?.hasAutomaticSteps &&
              !this.#paused &&
              !signal.aborted &&
              store.head(this.#address).headSeq > beforeReactions
            ) {
              const sceneInteraction =
                typeof source === 'object' &&
                'speechListeners' in source &&
                store
                  .readEventsRange(this.#address, beforeReactions, beforeAutonomy, ['action.resolved'])
                  .some(event => {
                    const result = event.data as WorldJsonObject
                    return result.sourceRole === 'agent' && result.actionType === 'interact' && result.accepted === true
                  })
              const changedAfter = sceneInteraction ? beforeReactions : beforeAutonomy
              if (store.head(this.#address).headSeq > changedAfter) await advanceActivity(changedAfter, signal)
            }
            return
          }
          await this.#runSceneReactions(
            round,
            afterSeq,
            store,
            turn,
            due,
            extraWakeups,
            followUp && !newActivity ? undefined : active,
            runRound,
          )
        } finally {
          round.interruptible = false
          if (this.#round === round && !this.#paused && !this.#escaping)
            withoutExecutionObservation(() => this.#memory?.startPending?.())
        }
      },
    )
  }

  // With only passive results there is no scene wave. Give the author's due roles their
  // ordinary opportunity round, including its original order and per-role reservation.
  #onlyPassiveResults(store: WorldStore, afterSeq: number): boolean {
    const rows = store.readEventsRange(this.#address, afterSeq, store.head(this.#address).headSeq, [
      'observation.upsert',
    ])
    if (!rows.length) return false
    const revoked = store.revokedSources(this.#address)
    const active = rows.filter(row => !revoked.has(row.seq))
    return active.length > 0 && active.every(row => (row.data as WorldJsonObject).sceneReaction === false)
  }

  /** A separate bounded allowance in the same execution cycle. Pending promises come only
   * from committed facts on the selected branch, including a previous incomplete settlement. */
  async #deliverWorldEventWakes(round: HostRound, control: ExecutionCycleControl): Promise<void> {
    if (this.#activityStepLimit) return
    const service = this.#worldEvents!
    const pending = service.pendingWakes()
    if (!pending.length || this.#paused || this.#closing || this.#escaping) return
    await this.#runWakeDecisions(round, control, service, pending)
    if (!control.signal.aborted) await this.#refresh()
  }

  async #runWakeDecisions(
    round: HostRound,
    control: ExecutionCycleControl,
    service: WorldEventRuntime,
    pending: readonly EventWake[],
  ): Promise<void> {
    const path = resolve(this.#dataDirectory, 'world.sqlite')
    await this.#application.withExecutionResources(
      { scope: this.#scope, address: this.#address, signal: control.signal },
      async ({ store, createTurn }) => {
        const turn = this.#turnFactory(round, path, store, createTurn)
        let reserved = 0
        for (const wake of pending) {
          if (reserved >= eventWakeupsPerWindow || control.signal.aborted) break
          // Idle already selected a single eligible recipient with its own cooldown.
          // In a foreground batch each preceding decision may have changed who is available.
          if (round.kind !== 'idle') {
            const coveredBySeq = wake.external ? round.sceneRespondedThrough.get(wake.recipient) : undefined
            if (coveredBySeq !== undefined && coveredBySeq >= wake.observationSeq) {
              await this.#application.yieldWriter(this.#address)
              await service.dismissWake(path, wake.key, control.signal, coveredBySeq)
              continue
            }
            const id = brandId(wake.recipient, 'CharacterId')
            const active = this.#gameplay.activity?.current()
            if (active?.game.active && active.participants.includes(id)) continue
            if (!this.#wakeReady(wake) || currentCharacterLifecycle(store.readEvents(this.#address), id) !== 'active')
              continue
          }
          reserved++
          const activation = await activateEventWake(control, wake, {
            service,
            path,
            publicationOnly: round.kind === 'idle',
            createTurn: () => this.#track(turn()),
            yieldWriter: () => this.#application.yieldWriter(this.#address),
            blockCapacity: () => this.#capacityBlocked.add(wake.recipient),
          })
          if (
            activation.status === 'failed' ||
            activation.status === 'interrupted' ||
            activation.status === 'budget_exhausted'
          )
            break
        }
      },
    )
  }

  /** Every opportunity uses the same rules, context projection and bound CharacterTurn. */
  #turnFactory(
    round: HostRound,
    path: string,
    store: WorldStore,
    bindTurn: WorldExecutionResources['createTurn'],
  ): () => CharacterTurn {
    const idle = round.kind === 'idle'
    const contextWindow = this.#decisions.find(decision => decision.shortTermAfterSeq)?.shortTermAfterSeq
    const mergedQueries = (() => {
      const defaults = createCharacterRecallQueries(store, this.#address, this.#worldQueryOptions())
      if (!this.#options.queries?.size) return defaults
      return new Map<string, TurnQuery>([...defaults, ...this.#options.queries])
    })()
    return () => {
      const base = this.#gameplay.rulebooks(path)
      const dynamic =
        !this.#options.serialScheduling && !this.#gameplay.activity?.current()?.game.active && !this.#serialDecisions
      const local =
        dynamic &&
        !idle &&
        !this.#ruleLayers.length &&
        !this.#worldEvents &&
        !this.#gameplay.pacing &&
        !this.#gameplay.modules &&
        !this.#gameplay.status?.hasRoundHook &&
        !this.#gameplay.status?.statuses.length &&
        !this.#entities.entityTemplates?.length &&
        !this.#entities.entities.some(entity => entity.access !== undefined || entity.parent !== undefined) &&
        !this.#generated?.gameplay.some(
          definition =>
            definition.onCycleEnd ||
            definition.onTimeElapsed ||
            definition.physicalEffects ||
            definition.components?.length ||
            definition.states?.some(state => state.owner === 'public'),
        )
      return bindTurn({
        loop: this.#characterLoop,
        createDecisionHistory: () => new DecisionHistory(),
        queries: mergedQueries,
        ...(this.#options.maxReadSteps === undefined ? {} : { maxReadSteps: this.#options.maxReadSteps }),
        batchEnabled: id => {
          const { models } = this.#options
          const mode = (models.characters[id] ?? models.default).decision.toolProtocolMode
          return (
            mode === 'batch_single' ||
            mode === 'native_multi' ||
            (mode === undefined && !this.#options.plugins.llm && !this.#options.plugins.llmTransport)
          )
        },
        onLoopFailure: (characterId, error) =>
          this.#reportPlugin(this.#options.plugins.characterLoop!.id, characterId, error),
        publicationCharacters: this.#playSettings.publicationCharacters,
        activationTimeoutMs: this.#playSettings.activationTimeoutSeconds * 1000,
        rulebooks: base,
        decide: invocation => this.#decide(round, invocation),
        propagateDecisionError: error => !isPluginFault(error) && this.#callbackErrors.has(error),
        onTrace: (kind, characterId, decisionId, data) => {
          if (this.#inspector.enabled) this.#records.trace(kind, characterId, decisionId, data)
        },
        continueAfterPublish:
          !idle &&
          (this.#options.continueAfterPublish === true || this.#playSettings.continueAfterPublish === 1) &&
          !this.#gameplay.activity?.current()?.game.active &&
          !this.#serialDecisions,
        beforeActionExpression:
          !idle &&
          this.#options.beforeActionExpression === true &&
          !this.#gameplay.activity?.current()?.game.active &&
          !this.#serialDecisions,
        onCommitted: async () => {
          await this.#projectCommitted(round, store)
        },
        allowUnrelatedCommits: dynamic,
        ...(local
          ? {
              localItemOffer: (bindingId: string, id: string) =>
                bindingId === 'status' &&
                id.startsWith('status:') &&
                !this.#gameplay.native?.ownsOperation(id) &&
                this.#gameplay.status?.operations.some(operation => 'status:' + operation.id === id) === true,
            }
          : {}),
        projectContext: (context: WorldJsonObject, canPerform: boolean) =>
          this.#gameplay.projectContext(context, canPerform),
        ...(this.#habitContacts && { lastMoveConflicts: this.#habitContacts.conflicts }),
        ...this.#gameplay.turnOptions(path),
        ...(contextWindow === undefined ? {} : { shortTermAfterSeq: contextWindow }),
        ...(this.#epochSettings
          ? {
              appendAfterSeq: id => this.#decisionMetrics.get(id)?.segments?.throughSeq,
            }
          : {}),
        recentObservations: this.#tuning.recentObservations,
        recentSelfObservations: this.#tuning.recentSelfObservations,
      })
    }
  }

  /** One bounded wave cycle for everyone who observed the committed input, then any autonomy left due. */
  async #runSceneReactions(
    round: HostRound,
    afterSeq: number,
    store: WorldStore,
    turn: CharacterTurn,
    due: AutonomousRole[],
    extraWakeups: readonly WakeupSource[],
    active: ReturnType<ActivitiesRuntime['current']> | undefined,
    runRound: ExecutionRoundRunner,
    scope?: ScopedReactions,
  ) {
    const listeners = scope && 'speechListeners' in scope ? scope.speechListeners : undefined
    let eligible = listeners
    const dynamic =
      !this.#options.serialScheduling && !this.#gameplay.activity?.current()?.game.active && !this.#serialDecisions
    const wakeupSources: WakeupSource[] = [
      ...(due.length > 0
        ? [autonomyWakeupSource(this.#options.plugins.autonomy!.id, due, this.#playSettings.autonomyOpportunities)]
        : []),
      ...extraWakeups,
    ]
    const started = this.#options.experiment?.activeNow?.() ?? performance.now()
    const sceneTurn: ActivationTurn = {
      run: async (id, options) => {
        const observedThrough = store.head(this.#address).headSeq
        const result = await turn.run(id, listeners ? { ...options, expressionOnly: true } : options)
        if (result.status === 'published' || result.controlledCommitted || result.status === 'abstained')
          round.recordSceneResponse(id, observedThrough)
        return result
      },
    }
    const scene = createSchedulerRound({
      store,
      address: this.#address,
      turn: this.#track(sceneTurn),
      ...(scope && {
        validateTurn: (id: CharacterId) => {
          if (!eligible?.includes(id)) throw new TypeError('这名角色不在本次交互的回应范围内')
        },
      }),
      afterSeq,
      ...(this.#habitContacts && { contacts: this.#habitContacts }),
      characterIds: this.#characterIds.filter(id =>
        listeners ? listeners.includes(id) : !active?.game.active || !active.participants.includes(id),
      ),
      signal: round.signal,
      presentCharacterIds: () => this.#scene?.present ?? [],
      allowConcurrent: dynamic,
      locationId: (id: CharacterId) => currentLocation(store.readEvents(this.#address), id) ?? null,
      ...(wakeupSources.length > 0
        ? {
            wakeupSources,
            onWakeupWarning: fault => this.#reportWakeupWarning(round, fault),
            isCoreError: error => this.#callbackErrors.has(error),
            opportunityLimits: {
              staged: this.#options.stagedAutonomy === true,
              maximumNpcCalls: this.#playSettings.autonomyNpcCalls,
              deadlineSeconds: this.#playSettings.autonomyDeadlineSeconds,
              reactionLimits: {
                maximumWaves: this.#playSettings.autonomyReactionWaves,
                maximumNpcCalls: this.#playSettings.autonomyReactionCalls,
                maximumCallsPerCharacter: this.#playSettings.maximumCallsPerCharacter,
                reactionDeadlineSeconds: this.#playSettings.autonomyDeadlineSeconds,
              },
            },
          }
        : {}),
      limits: this.#tuning,
      world: this.#worldReader(),
    })
    let scheduled = scene
    if (scope && 'operationResponders' in scope) {
      // Only the operation's own observations are scoped. A separate line in either
      // order still reaches its actual listeners, and later reactions keep their own audience.
      const observationsSince: ExecutionSchedulerRound['observationsSince'] = (from, to) =>
        scene
          .observationsSince(from, to)
          .filter(row =>
            scope.operationResponders.every(
              limit =>
                row.seq <= limit.afterSeq || row.seq > limit.throughSeq || limit.allowed.includes(row.characterId),
            ),
          )
      const seen = new Set(observationsSince(scene.afterSeq, scene.headSeq()).map(row => row.characterId))
      const characterIds = scene.characterIds.filter(id => seen.has(id))
      if (!characterIds.length) return []
      eligible = characterIds
      scheduled = { ...scene, characterIds, observationsSince }
    }
    const { autonomy, ...cycle } = await runRound(scheduled)
    if (this.#round !== round) return []
    round.recordAbsorption(due, cycle.activations)
    this.#activationCycle = cycle
    this.#autonomyCycle = autonomy
    if (autonomy?.autonomousCalls) round.autonomyStartedAt ??= started
    if (!this.#superseded(round, cycle.terminalReason)) {
      reactionNotice(this.#roundStatus, cycle, this.#roleCalls, this.#pluginFailures)
      if (autonomy) autonomyNotice(this.#roundStatus, autonomy.terminalReason)
    }
    return cycle.activations
  }

  // Preserve the interruption in execution diagnostics, but a new player input
  // is an ordinary transition. Keep real failures and deadline errors visible.
  #superseded(round: HostRound, reason: string): boolean {
    if (reason !== 'interrupted' || round.interruption !== 'nextInput') return false
    if (!this.#error) this.#notice = '已收到新输入，本轮已提交的行动和对白保留。'
    return true
  }

  #services(id: string, pluginContext: PluginCallContext, forwardContext: boolean): WorldServices {
    // The scope owns refreshStore. Resolve it afresh inside each synchronous memory read,
    // including worker callbacks after an await. No handle crosses the service boundary.
    const reader = this.#worldReader(
      id === CORE_MEMORY_ID
        ? () => {
            if (this.#closing || this.#runtimeCurrent?.() === false) throw new Error('branch runtime expired')
            // Restore can read before plugins are enabled. Only borrow after initialization.
            return this.#pluginsReady ? this.#refreshStore : undefined
          }
        : undefined,
    )
    const callback = <T>(work: () => T, copy: (value: T) => T = structuredClone): T =>
      hostCallback(pluginContext.callbacks, () => {
        pluginContext.scope.assertActive()
        return copy(work())
      })
    // A built-in context step just forwards this same request. Actual memory and knowledge
    // implementations still receive isolated copies from guardedMemory and guardedKnowledge.
    const copyRequest = <T>(value: T): T => (forwardContext ? value : structuredClone(value))
    const contextAsync = <T>(signal: AbortSignal, work: (signal: AbortSignal) => T | PromiseLike<T>): Promise<T> =>
      hostCallbackAsync(pluginContext, signal, async operationSignal => copyRequest(await work(operationSignal)))
    return {
      address: structuredClone(this.#address),
      worldVersion: this.#worldVersion,
      ...pluginDirectories(this.#dataDirectory, id),
      instanceDirectory: resolve(this.#dataDirectory),
      candidate: this.#options.candidate === true,
      cast: structuredClone(createWorldCast(this.#entities, String(this.#playerId), this.#characterIds)),
      world: {
        readEvents: (afterSeq, throughSeq, types) =>
          callback(() => reader.readEvents(afterSeq, throughSeq, structuredClone(types))),
        characterObservations: (characterId, throughSeq) =>
          callback(() => reader.characterObservations(characterId, throughSeq)),
        head: () => callback(() => reader.head()),
        eventTicks: throughSeq => callback(() => reader.eventTicks(throughSeq)),
        ...(id === CORE_MEMORY_ID
          ? {
              sourceStatus: (...args: Parameters<typeof reader.sourceStatus>) =>
                callback(() => reader.sourceStatus(...args)),
              sourceDelta: (...args: Parameters<typeof reader.sourceDelta>) =>
                callback(() => reader.sourceDelta(...args)),
            }
          : {}),
        authorizedSources: (characterId, throughSeq, options) =>
          callback(() => reader.authorizedSources(characterId, throughSeq, structuredClone(options))),
      },
      contextSources: {
        memory: (request, signal) =>
          contextAsync(signal, async operationSignal => {
            if (!this.#memory) return copyRequest(request)
            return this.#memory.project(copyRequest(request), operationSignal)
          }),
        memoryAfterSeq: actor => callback(() => this.#memory?.shortTermAfterSeq?.(actor)),
        recentExecution: (request, signal) =>
          contextAsync(signal, async () => {
            const copy = copyRequest(request)
            return this.#options.recentExecutionEvidence === true
              ? { ...copy, context: recentExecutionContext(copy.context) }
              : copy
          }),
        status: async request =>
          callback(
            () =>
              this.#gameplay.statusContext(
                copyRequest(request),
                String((request.context.character as WorldJsonObject).characterId),
              ),
            copyRequest,
          ),
        knowledge: async (request, signal) => {
          pluginContext.scope.assertActive(signal)
          const copy = copyRequest(request)
          const selected = this.#knowledge?.select(copy.context)
          return selected === undefined ? copy : { ...copy, context: { ...copy.context, knowledge: selected } }
        },
        expressions: async request =>
          callback(() => {
            const copy = copyRequest(request),
              characterId = String((copy.context.character as WorldJsonObject).characterId),
              expressions = this.#options.stageExpressions?.[characterId]
            return expressions?.length ? { ...copy, context: { ...copy.context, expressions: [...expressions] } } : copy
          }, copyRequest),
      },
    }
  }

  #pluginSet() {
    return {
      seams: this.#modulesInForce,
      ...(this.#operationBindings.length ? { operationBindings: this.#operationBindings } : {}),
      ...(this.#generated ? { gameplayData: this.#generated.savedGameplayData ?? this.#generated.gameplayData } : {}),
    }
  }

  /** Tells the player when this save's modules changed since it last ran. A candidate is not the save itself. */
  #notePluginSet(firstOpen: boolean): void {
    if (this.#options.candidate) return
    const directory = this.#options.logicalDirectory ?? this.#dataDirectory
    const current = this.#pluginSet()
    const changes = pluginSetChanges(firstOpen ? undefined : readPluginSet(directory), current)
    if (changes.length)
      this.#notice = [this.#notice, `这个存档使用的模块变了：${changes.join('；')}。世界事实不受影响。`]
        .filter(Boolean)
        .join(' ')
    if (this.#memory?.shortTermAfterSeq && !this.#decisions.some(decision => decision.shortTermAfterSeq))
      this.#notice = [this.#notice, '记忆扩充已被替换或停用，当前使用近期观察窗口；长期记忆交付由所选扩充实现负责。']
        .filter(Boolean)
        .join(' ')
    // Wakeup sources are registered against the execution engine after activation.
    if (!firstOpen || this.#modulesInForce.wakeups) writePluginSet(directory, current)
  }

  #worldQueryOptions() {
    return {
      manifest: this.#entities,
      ...(this.#generated?.gameplay ? { gameplay: this.#generated.gameplay } : {}),
      readKnownComponents: ({
        history,
        actorId,
        targetKind,
        targetId,
      }: {
        readonly history: readonly StoredWorldEvent[]
        readonly actorId: CharacterId
        readonly targetKind: 'entity' | 'location'
        readonly targetId: string
      }) =>
        this.#gameplay
          .knownComponents(history, actorId)
          .filter(entry => entry.target.kind === targetKind && entry.target.id === targetId)
          .map(({ key, label, value, current }) => ({ key, label, value, current })),
    }
  }

  /** A player's story must not silently go to a different model, so a channel that cannot open stops the world. */
  async #openLlm(storage: PluginStorageOwners, requiredLlmId: string | undefined): Promise<void> {
    const adapter = this.#options.plugins.llmTransport
    const compose = (transport: LlmTransportInstance | undefined) =>
      this.#options.composition.modelChannel!({
        ...this.#options,
        settings: this.#playSettings,
        inspector: this.#inspector,
        // Only public built-ins may survive a change of grant. Never pass their readers
        // or a declaration shadowed by a plugin into the static tool list.
        cachedQueries: [
          ...createCharacterRecallQueries(this.#refreshStore, this.#address, this.#worldQueryOptions()),
        ].flatMap(([name, { description, schema }]) =>
          this.#options.queries?.has(name) ? [] : [{ name, description, schema }],
        ),
        ...(this.#epochSettings
          ? {
              epoch: {
                ...this.#epochSettings,
                read: (id, through, after) => {
                  if (!this.#runtimeCurrent()) throw new Error('branch runtime expired')
                  const store = this.#refreshStore,
                    address = this.#address
                  const actor = brandId(id, 'CharacterId')
                  const events = store.readEventPrefix(address, through)
                  const view = new CharacterViewBuilder(store).contextSources(address, actor, events)
                  const mind = mindProjection({ store, address }, events, actor, after)
                  const revoked = store.revokedSources(address)
                  return {
                    ...mind,
                    scope: JSON.stringify([this.#worldVersion, address, actor]),
                    shortTermAfterSeq: this.#memory?.shortTermAfterSeq?.(actor),
                    sources: [...view.sources, ...mind.sources],
                    valid: refs =>
                      refs.every(
                        ref => !revoked.has(ref.sourceSeq) && events[ref.sourceSeq - 1]?.eventHash === ref.sourceHash,
                      ),
                  }
                },
              },
            }
          : {}),
        ...(adapter && transport
          ? {
              transport: {
                id: adapter.id,
                instance: transport,
                combineSignals: combineExecutionSignals,
                failure: (characterId: string, error: unknown) => this.#reportPlugin(adapter.id, characterId, error),
              },
            }
          : {}),
        onAttempt: recordExecutionModelAttempt,
        onCall: observation => {
          recordExecutionModelObservation({
            ...(observation.invalidUsage ? { invalidUsage: true } : {}),
            ...(observation.httpAttempts === 0 ? { httpAttempts: 0 } : {}),
            ...(!adapter && this.#options.composition.modelChannel === composeModelChannel && observation.preflightLimit
              ? { capacityRejected: true }
              : {}),
            ...(observation.usageReported && observation.usage ? { usage: observation.usage } : {}),
          })
          this.#providerCalls++
          const { segments: _private, ...publicCall } = observation
          this.#lastCall = publicCall
        },
        onRoleCall: (characterId, observation) => {
          this.#roleCalls.set(characterId, observation)
        },
      })
    const { channel, model, inForce } = await openWorldModel(this.#options.plugins, {
      open: this.#openProvider,
      storage,
      requiredLlmId,
      report: this.#reportPlugin,
      displaySignals: [
        this.#displayAbort.signal,
        ...(this.#options.candidateDisplaySignal ? [this.#options.candidateDisplaySignal] : []),
      ],
      compose,
    })
    this.#modulesInForce.llm = inForce
    this.#llm = channel
    if (model !== undefined) this.#model = model
  }

  /** A rule the player chose must hold, so one that cannot open stops the world. */
  async #openRules(): Promise<void> {
    const providers = [...(this.#options.plugins.rules ?? []), ...(this.#generated?.rules ?? [])]
    for (const [index, provider] of providers.entries()) {
      const { opened, context } = await this.#openProvider(`rules:${index}`, provider)
      this.#ruleLayers.push(guardedRules(opened, provider.id, context, this.#reportPlugin))
      ;(this.#modulesInForce.rules ??= []).push({ id: provider.id, version: provider.version })
    }
  }

  /** Whoever asked to take part in decisions expects to, so one that cannot open stops the world. */
  async #openDecisions(): Promise<void> {
    for (const [index, provider] of (this.#options.plugins.decisions ?? []).entries()) {
      const { opened, context } = await this.#openProvider(`decisions:${index}`, provider)
      if (
        opened.shortTermAfterSeq &&
        ((!opened.context && !opened.decide) || this.#decisions.some(decision => decision.shortTermAfterSeq))
      ) {
        throw new TypeError('a memory cutoff requires a single delivery implementation')
      }
      this.#decisions.push(guardedDecision(opened, provider, context, this.#reportPlugin))
      ;(this.#modulesInForce.decisions ??= []).push({ id: provider.id, version: provider.version })
    }
  }

  get #serialDecisions(): boolean {
    return this.#decisions.some(decision => decision.serial)
  }

  async #openMemory(): Promise<void> {
    const provider = this.#options.plugins.memory
    if (!provider) return
    this.#memoryIsCore = provider.id === CORE_MEMORY_ID
    this.#memoryId = provider.id
    const { opened, context } = await this.#openProvider('memory', provider)
    this.#memory = guardedMemory(
      opened,
      provider.id,
      context,
      this.#reportPlugin,
      this.#memoryIsCore
        ? () =>
            this.#round?.warnings.push(
              '本轮长期记忆召回超时或服务中断，角色将根据近期经历继续。若反复出现，请重启游戏或在设置中开启轻量模式。',
            )
        : undefined,
    )
    this.#modulesInForce.memory = [{ id: provider.id, version: provider.version }]
  }

  /** Each world instance gets its own selected scheduler; opening never switches implementation. */
  async #openScheduler(): Promise<void> {
    const provider = this.#options.plugins.scheduler!
    const { opened, context } = await this.#openProvider('scheduler', provider)
    if (typeof opened.run !== 'function') throw invalidPluginResult(context, provider.id, 'open:run')
    this.#scheduler = opened
    this.#schedulerContext = context
    this.#modulesInForce.scheduler = [{ id: provider.id, version: provider.version }]
  }

  async #openWakeups(): Promise<void> {
    for (const [index, provider] of (this.#options.plugins.wakeups ?? []).entries()) {
      if (provider.id === this.#options.plugins.autonomy?.id)
        throw new Error(`唤醒来源 ${provider.id} 与自主策略标识冲突`)
      const { opened, context } = await this.#openProvider(`wakeup:${index}`, provider)
      if ((opened.id !== undefined && opened.id !== provider.id) || typeof opened.nominate !== 'function')
        throw invalidPluginResult(context, provider.id, 'open')
      const dispose = this.#execution.registerWakeupSource({
        id: provider.id,
        nominate: input => callPluginSync(context, provider.id, 'nominate', () => opened.nominate(input)),
      })
      this.#scope.context.effect(() => dispose)
      ;(this.#modulesInForce.wakeups ??= []).push({ id: provider.id, version: provider.version })
    }
  }

  async #openCharacterLoop({ pack, generated }: PreparedWorld): Promise<void> {
    const trees = linkActorTrees(
      pack,
      file => lockedPackAsset(this.#options.packPath, pack, file, this.#options.layerPaths),
      generated?.gameplay ?? [],
    )
    const visit = this.#options.experiment?.treeVisit
    const provider = roleLoopProvider(
      this.#options.plugins.characterLoop!,
      trees,
      visit ? entry => observeExperiment(() => visit(entry)) : undefined,
    )
    const loop = await openCharacterLoop(this.#openProvider, provider)
    // roleLoopProvider admits trees only on the official loop. Its direct
    // submit bypasses decide, unlike a model fallback on the same tree.
    this.#characterLoop = trees?.characters.length ? { ...loop, directSubmissionSource: 'actor_tree' } : loop
    this.#modulesInForce.characterLoop = [{ id: provider.id, version: provider.version }]
  }

  #worldReader(borrow?: () => WorldStore | undefined) {
    return createWorldReader(resolve(this.#dataDirectory, 'world.sqlite'), this.#address, borrow)
  }

  async #scheduleRound(control: ExecutionCycleControl, round: ExecutionSchedulerRound): Promise<SchedulerResult> {
    return executeSchedulerRound({
      round,
      control,
      scheduler: this.#scheduler,
      pluginId: this.#options.plugins.scheduler!.id,
      context: this.#schedulerContext,
    })
  }

  async #runStatusAutonomy(round: HostRound, control: ExecutionCycleControl): Promise<void> {
    const autonomy = this.#gameplay.autonomy
    if (
      (!this.#gameplay.status && !this.#gameplay.native) ||
      !autonomy ||
      this.#paused ||
      this.#activityStepLimit ||
      round.interruption ||
      control.signal.aborted
    )
      return
    const prior = this.#autonomyCycle
    const usedCalls = Number(prior?.autonomousCalls ?? prior?.calls ?? 0)
    const usedReactions = Number(prior?.reactionCalls ?? 0)
    const settings = this.#playSettings
    const remaining = settings.autonomyNpcCalls - usedCalls
    const remainingSeconds =
      round.autonomyStartedAt === undefined
        ? settings.autonomyDeadlineSeconds
        : Math.floor(
            settings.autonomyDeadlineSeconds -
              ((this.#options.experiment?.activeNow?.() ?? performance.now()) - round.autonomyStartedAt) / 1000,
          )
    if (remaining < 2 || remainingSeconds < 1) return
    const counts = new Map(round.absorbedOpportunities)
    const previous = (prior?.activations ?? []) as SchedulerResult['activations']
    // A controller can resolve a real operation without making a model call.
    // Its receipt spends this opportunity, never the model-call budget.
    for (const { characterId, result } of previous)
      if (result.calls > 0 || ('controlledCommitted' in result && result.controlledCommitted === true))
        counts.set(characterId, (counts.get(characterId) ?? 0) + 1)
    const reactionCalls = Math.max(0, settings.autonomyReactionCalls - usedReactions)
    await this.#application.yieldWriter(this.#address)
    await this.#application.withExecutionResources(
      { scope: this.#scope, address: this.#address, signal: control.signal },
      async ({ store, createTurn }) => {
        let due: AutonomousRole[]
        try {
          due = autonomy.dueForStatus(store, this.#address, round.inputAfterSeq, this.#gameplay)
        } catch (error) {
          if (!isPluginFault(error)) throw error
          this.#reportWakeupWarning(round, error)
          return
        }
        if (!due.length) return
        const bindTurn = this.#turnFactory(round, resolve(this.#dataDirectory, 'world.sqlite'), store, createTurn)
        await this.#autonomousRound(
          round,
          store,
          bindTurn,
          due,
          [],
          counts,
          input => this.#scheduleRound(control, input),
          {
            ...settings,
            autonomyNpcCalls: remaining,
            autonomyReactionWaves: reactionCalls ? settings.autonomyReactionWaves : 0,
            autonomyReactionCalls: reactionCalls,
            autonomyDeadlineSeconds: remainingSeconds,
          },
        )
        if (this.#round !== round) return
        const latest = this.#autonomyCycle
        if (prior && latest && latest !== prior)
          this.#autonomyCycle = {
            ...latest,
            autonomousCalls: usedCalls + Number(latest.autonomousCalls ?? latest.calls ?? 0),
            reactionCalls: usedReactions + Number(latest.reactionCalls ?? 0),
            activations: [...previous, ...((latest.activations ?? []) as SchedulerResult['activations'])],
          }
      },
    )
  }

  /** Each due character's own opportunities, then what the round left for the player to read. */
  async #autonomousRound(
    round: HostRound,
    store: WorldStore,
    createTurn: () => CharacterTurn,
    due: AutonomousRole[],
    extraWakeups: readonly WakeupSource[],
    counts: Map<CharacterId, number>,
    runRound: ExecutionRoundRunner,
    settings = this.#playSettings,
  ): Promise<void> {
    if ((!due.length && !extraWakeups.length) || this.#paused || round.interruption || this.#round !== round) return
    round.autonomyStartedAt ??= this.#options.experiment?.activeNow?.() ?? performance.now()
    const active = this.#gameplay.activity?.current()
    const result = await runRound(
      createAutonomyRound({
        settings,
        address: this.#address,
        signal: round.signal,
        store,
        world: this.#worldReader(),
        turn: this.#track(createTurn()),
        due,
        ...(this.#options.plugins.autonomy ? { autonomySourceId: this.#options.plugins.autonomy.id } : {}),
        extraWakeupSources: extraWakeups,
        onWakeupWarning: fault => this.#reportWakeupWarning(round, fault),
        isCoreError: error => this.#callbackErrors.has(error),
        counts,
        rootBeforeSeq: round.inputAfterSeq,
        characterIds: this.#characterIds,
        activeParticipants: active?.game.active ? active.participants : [],
        allowConcurrent: !this.#options.serialScheduling && !active?.game.active && !this.#serialDecisions,
        recipients: () => this.#scene?.present ?? [],
      }),
    )
    if (this.#round !== round) return
    this.#autonomyCycle = result.autonomy ?? { ...result }
    if (!this.#superseded(round, result.terminalReason)) autonomyNotice(this.#roundStatus, result.terminalReason)
  }

  /** What the player can see of the items now, as a character would: in hand, on the ground here, or in the
   * hands of someone present since a handover the player saw. Never who holds something the player cannot see. */
  #visibleItems(
    events: readonly StoredWorldEvent[],
    observerIds: readonly CharacterId[],
  ): NonNullable<HostState['items']> {
    const { current } = characterVisibleItems(this.#entities, events, this.#playerId, observerIds) as {
      current: WorldJsonObject[]
    }
    return current.map(item => {
      const id = String(item.entityId),
        holderId = item.holderId as string | null,
        parent = item.parent as { kind: 'location' | 'character' | 'entity'; id: string } | undefined,
        access = item.access as { open: boolean; transparent: boolean } | undefined,
        reachable = typeof item.reachable === 'boolean' ? item.reachable : undefined,
        itemName = typeof item.name === 'string' ? item.name : undefined
      return {
        id,
        name: this.#entityNames.get(id) ?? itemName ?? id,
        kind: String(item.kind),
        where:
          holderId === this.#playerId ? ('held' as const) : holderId === null ? ('here' as const) : ('with' as const),
        ...(holderId === null || holderId === this.#playerId
          ? {}
          : { holderId, holderName: this.#names.get(holderId) ?? holderId }),
        ...(parent === undefined ? {} : { parent }),
        ...(access === undefined ? {} : { access }),
        ...(reachable === undefined ? {} : { reachable }),
      }
    })
  }

  #projectPlayerComponents(events: readonly StoredWorldEvent[]): HostState['components'] {
    const known = this.#gameplay.knownComponents(events, this.#playerId)
    return known.length
      ? known.map(({ target, key, label, value, current }) => ({
          target: { kind: target.kind, id: target.id },
          key,
          label,
          value,
          current,
        }))
      : undefined
  }

  #projectPlayerReadout(
    view: Pick<CharacterView, 'observations' | 'characterId'>,
    events: readonly StoredWorldEvent[],
    observers: readonly CharacterId[],
  ): void {
    const items = this.#visibleItems(events, observers)
    const update = this.#readout.prepare(view, events, !this.#llm.display)
    const transcript = playerTranscript(
      update.view,
      this.#names,
      this.#playerId,
      {
        entityNames: this.#entityNames,
        locationNames: this.#locationNames,
        ...update.labels,
      },
      update.onCustodyLine,
    )
    const lines = this.#withPauses(transcript, update.tail)
    this.#messages = this.#gameplay.communication
      ? playerMessages(
          update.view,
          this.#names,
          this.#playerId,
          update.tail,
          update.append ? this.#messages : undefined,
        )
      : []
    this.#transcript = update.publish(this.#transcript, lines)
    this.#items = items.map(item => {
      const pickupResultSeq = item.where === 'held' ? update.pickupResultSeq(item.id) : undefined
      return pickupResultSeq === undefined ? item : { ...item, pickupResultSeq }
    })
  }

  /** The player's own waits, in order, as empty entries a frontend may show however it likes. */
  #withPauses(transcript: HostState['transcript'], events: readonly StoredWorldEvent[]): HostState['transcript'] {
    const pauses = this.#gameplay.status ? pauseRounds(events) : []
    if (!pauses.length) return transcript
    const name = this.#names.get(this.#playerId) ?? this.#playerId
    return [
      ...transcript,
      ...pauses.map(({ seq }) => ({
        seq,
        speaker: name,
        speakerId: this.#playerId,
        text: '',
        player: true,
        pause: true as const,
      })),
    ].sort((left, right) => left.seq - right.seq)
  }

  /** The active NPC owns the writer lease. Project its committed prefix without remounting the app. */
  async #projectCommitted(round: HostRound, store: WorldStore): Promise<void> {
    if (this.#round !== round) return
    const head = store.head(this.#address)
    const events = store.readEventPrefix(this.#address, head.headSeq)
    const builder = new CharacterViewBuilder(store)
    const view = this.#llm.display
      ? builder.rebuildFromEvents(this.#address, this.#playerId, head.headSeq, events)
      : builder.readFieldsFromEvents(this.#address, this.#playerId, head.headSeq, events)
    const scene = new SceneDecisionService(store, this.#refreshAvailability).decideFromEvents(
      this.#address,
      this.#playerId,
      events,
      head.headSeq,
    )
    const displayView = this.#llm.display ? await this.#llm.display(view) : view
    if (this.#round !== round) return
    this.#projectPlayerReadout(displayView, events, scene.observerIds)
    this.#components = this.#projectPlayerComponents(events)
    this.#logicalTime = projectLogicalTime(events)
    if (this.#gameplay.activity)
      this.#projectActivity(
        activityWorldFromEvents(this.#refreshScenes, this.#address, head.headSeq, events, this.#entities),
      )
    this.#scene = this.#readout.scene(view, scene.observerIds, events, this.#names, this.#locationNames)
    this.#debug = {
      ...this.#debug,
      headSeq: head.headSeq,
      tick: head.tick,
      worldVersion: this.#worldVersion,
      visibleSceneIds: view.scenes.map(scene => scene.sceneId),
    }
    this.publishPlayerFeed()
  }

  /** The activity panel follows every commit in a round, e.g. the enemy's HP right after the player's attack. */
  #projectActivity(world: ActivityWorld | undefined): void {
    if (this.#gameplay.modules?.hasContexts) this.#contextActivity()
    this.#activityView = this.#gameplay.activity?.view(this.#playerId, world)
    this.#activityViews = this.#gameplay.activity?.views(this.#playerId, world)
  }

  async #refresh(): Promise<void> {
    const owner = this.#round
    const [view, head] = await Promise.all([
      this.#llm.display
        ? this.#application.characterViewForPrincipal(this.#address, this.#principalId, this.#playerId)
        : this.#application.playerFieldsForPrincipal(this.#address, this.#principalId, this.#playerId),
      this.#application.head(this.#address),
    ])
    const displayView = this.#llm.display ? await this.#llm.display(view) : view
    const availableActions = await this.#application.playerAffordancesForPrincipal(
      this.#address,
      this.#principalId,
      this.#playerId,
      view.asOfWorldSeq,
    )
    // A cancelled follow-up can finish its async reads after the next round has already published.
    if (this.#round !== owner) return
    this.#availableActions = availableActions

    const world = this.#refreshStore
    let activityWorld: ActivityWorld | undefined
    const events = world.readEventPrefix(this.#address, view.asOfWorldSeq)
    if (this.#gameplay.modules?.hasContexts) this.#contextProjectionEvents = events
    this.#boardChoices = this.#worldEvents?.boardChoices(this.#playerId, events, view.asOfWorldSeq) ?? []
    if (this.#gameplay.activity)
      activityWorld = activityWorldFromEvents(
        this.#refreshScenes,
        this.#address,
        view.asOfWorldSeq,
        events,
        this.#entities,
      )
    const scene = this.#refreshScenes.decideFromEvents(this.#address, this.#playerId, events, view.asOfWorldSeq)
    if (this.#gameplay.status) {
      const projected = projectStatus(
        this.#gameplay.status,
        this.#availableActions,
        events,
        this.#playerId,
        this.#names,
        new Map([...this.#locationNames, ...this.#entityNames, ...this.#names]),
      )
      this.#availableActions = projected.availableActions
      this.#statusBar = projected.statusBar
      this.#statusTruth = projected.statusTruth
    }
    this.#projectPlayerReadout(displayView, events, scene.observerIds)
    this.#components = this.#projectPlayerComponents(events)
    this.#logicalTime = projectLogicalTime(events)
    this.#scene = this.#readout.scene(view, scene.observerIds, events, this.#names, this.#locationNames)
    if (
      this.#gameplay.communication &&
      !this.#gameplay.native?.operationRejection(events, this.#playerId, MESSAGE_DEFINITION_ID, {}, true)
    )
      this.#availableActions = withMessageActions(
        this.#gameplay.communication,
        this.#availableActions,
        events,
        this.#playerId,
        this.#playSettings.publicationCharacters,
        this.#names,
      )
    // Like transcript and affordances, serve the last refreshed committed projection.
    // Polling must not open a migrating writer while tail snapshots copy the database.
    this.#projectActivity(activityWorld)
    const activityState = this.#gameplay.activity?.current()
    this.#waitable = this.#gameplay.status !== undefined && activityState?.game.active !== true
    if (activityState?.game.active && activityState.participants.includes(this.#playerId)) {
      this.#availableActions = this.#gameplay.activity!.filterAffordances(
        this.#availableActions,
        activityState,
        this.#playerId,
        true,
        this.#playerActivityPolicy(activityState),
      )
      if (this.#gameplay.native)
        this.#availableActions = this.#gameplay.native.projectDelegated(this.#availableActions, events, this.#playerId)
    }
    this.#lastPlayerMenu = undefined
    this.#playerOfferSeq = view.asOfWorldSeq
    this.#debug = {
      // A projection refresh for external intake or idle delivery has no new foreground result.
      ...((!this.#round || this.#idleRound) && this.#debug.execution !== undefined
        ? { execution: this.#debug.execution }
        : {}),
      headSeq: head.headSeq,
      tick: head.tick,
      worldVersion: this.#worldVersion,
      manifestVersion: this.#manifestVersion,
      outputProtocol: 'perform/publish(segments)/abstain',
      memoryMode: this.#memoryIsCore ? 'core' : 'none',
      activationCycle: playerSchedulerSummary(this.#activationCycle),
      autonomy: playerSchedulerSummary(this.#autonomyCycle),
      visibleSceneIds: view.scenes.map(scene => scene.sceneId),
    }
    if (this.#pluginsReady) for (const decision of this.#decisions) decision.committed?.(head.headSeq)
    this.publishPlayerFeed()
  }
}

/** Public runtime owns one logical storyline and its replaceable tail. */
export class WorldHostRuntime extends TailRoundRuntime {
  static async create({ plugins, ...options }: WorldHostOptions): Promise<WorldHostRuntime> {
    if (options.composition && plugins) throw new TypeError('请在 composition 内选择机制，不要同时传 plugins')
    const composition = options.composition ?? assembleRoleplay(plugins)
    return TailRoundRuntime.open({ ...options, composition }, (value, persistInitialSelection) =>
      WorldHostCore.create({ ...value, composition: value.composition! }, persistInitialSelection),
    )
  }
}
