import { testBoundaries, testInput } from './experiment-boundaries.ts'
import { CharacterTurn } from './character-turn.ts'
import { Context } from '@deepseek-ai/cordis'
import {
  WorldError,
  assertProtocolString,
  canonicalizeWorldJson,
  failWorld,
  hashWorldJson,
  resolutionAuthority,
  worldAddressKey,
  type CharacterId,
  type CharacterView,
  type DeliveryId,
  type FaultInjector,
  type InteractionPackageImplementation,
  type InteractionRoundId,
  type WorldAddress,
  type WorldHash,
  type WorldJsonValue,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import {
  FrozenInteractionRulebook,
  WorldBootstrap,
  createCoreRulebookRegistry,
  parsePlayerActionInput,
  readRuntimeManifest,
  requireRuntimeManifest,
  runtimeManifestFromStored,
  type ActionAffordance,
  type CompiledWorldManifest,
  type CompiledWorldSpec,
  type PlayerActionInput,
  type RulebookEvent,
  type RulebookRegistry,
} from '@perspectra/core/kernel'
import { RulebookRegistry as BaseRulebookRegistry, type RulebookResolver } from '@perspectra/core/kernel'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import {
  PluginFaultError,
  createPluginCallContext,
  callPluginForValueAsync,
  type HostCallbackErrors,
  isPluginFault,
  createWorldInstanceScope,
  WorldRuntimeRegistry,
  type BranchComponentFactory,
  type BranchExecutionLane,
  type WorldInstanceScope,
  type WorldInstanceScopeOptions,
} from '@perspectra/core/runtime'
import {
  BranchAdministration,
  BranchQuarantineService,
  CharacterRuntimeAvailabilityService,
  CharacterViewBuilder,
  PLAYER_INPUT_TRANSITIONS,
  PlayerInputJobs,
  RoundInbox,
  SessionDeliveryAdapter,
  SessionOutboxWorker,
  WorldOutbox,
  WorldStore,
  WriterLeaseService,
  type DeadLetterRecord,
  type PlayerInputStatus,
  type UpgradeBranchManifestRequest,
} from '@perspectra/core/store'
import { randomUUID } from 'node:crypto'
import { PlayerInputInterpreter, type PlayerInputInterpretation } from './player-input.ts'
import { preparePlayerSubmission, speechParameterError } from './player-intent-preparation.ts'
import { canActivateCharacter } from './runtime-availability.ts'
import { PlayerIntentWorker, type PlayerIntentProfile } from './player-intent-worker.ts'
import {
  RoundCoordinator,
  parsePlayerRoundResult,
  type AcceptedRoundStep,
  type PlayerRoundResult,
  type SubmitCoordinatedRoundRequest,
} from './round-coordinator.ts'
import { ApplicationRuntimeMetrics } from './runtime-metrics.ts'
import { SceneDecisionService } from './scene-decision.ts'
import { WorldAdministration } from './world-administration.ts'
import type { MountedBranch, WorldBranchAccess } from './world-branch-access.ts'
import { WorldReadQueries } from './world-read-queries.ts'
import { CycleHookFault, WorldExecutionEngine } from './execution-engine.ts'
import {
  advanceLogicalTime,
  beforeObservation,
  executeWorldRound,
  validateWorldRoundEffects,
  type ElapsedDomainSettlement,
  type WorldRoundSnapshot,
  type WorldRoundEffects,
} from './world-round-execution.ts'
import { settleAttention } from './attention.ts'
import { settleHabits } from './habit-execution.ts'
import { settleReflections } from './character-reflection.ts'
import type { ExecutionCycleBudget } from '@perspectra/sdk'

/** Authoritative branch access for the Host factory only. */
export interface GameplayAccess {
  readonly manifest: CompiledWorldManifest
  /** Read-only projection for an already locked direct gameplay command. It cannot resolve or publish. */
  readonly baseAffordances?: RulebookResolver['affordances']
  readonly read: () => Promise<WorldRoundSnapshot>
  readonly execute: (
    owner: string,
    actorId: string | undefined,
    adjudicate: (snapshot: WorldRoundSnapshot) => WorldRoundEffects | undefined,
  ) => Promise<{ readonly afterSeq: number } | undefined>
}

interface GameplayHandle {
  resolver(base: RulebookResolver): RulebookResolver
  projectContext(events: readonly RulebookEvent[], actorId: CharacterId, context: WorldJsonObject): WorldJsonObject
  close(): void
}

function branchServiceBinding(kind: 'execution' | 'gameplay', addressKey: string): string {
  // Cordis normalizes dots in service names. Escape them in the opaque address along with the escape character.
  return `${kind}:${addressKey.replaceAll('%', '%25').replaceAll('.', '%2E')}`
}

/** Every application entrance rechecks the active branch's registered gameplay, including existing player APIs. */
class GameplayRulebooks extends BaseRulebookRegistry {
  constructor(
    readonly owner: object,
    private readonly base: RulebookRegistry,
    private readonly gameplay: (address: WorldAddress) => GameplayHandle | undefined,
  ) {
    super()
  }
  override resolve(id: string, version: number, correlationId: string, address?: WorldAddress): RulebookResolver {
    const base = this.base.resolve(id, version, correlationId, address)
    return {
      // Inherited manifests retain their original address. The execution lane owns the bindings.
      affordances: context =>
        (this.gameplay(address ?? context.manifest.address)?.resolver(base) ?? base).affordances(context),
      resolve: context => (this.gameplay(address ?? context.manifest.address)?.resolver(base) ?? base).resolve(context),
    }
  }
}

function assertCompatibleContentPackVersion(
  existing: { readonly manifest: CompiledWorldManifest } | undefined,
  candidate: CompiledWorldManifest,
): void {
  if (existing === undefined || candidate.contentPack === undefined) return
  const stored = existing.manifest.contentPack
  if (
    stored === undefined ||
    stored.packId !== candidate.contentPack.packId ||
    stored.packVersion !== candidate.contentPack.packVersion ||
    stored.packHash === candidate.contentPack.packHash
  )
    return
  failWorld({
    errorCode: 'PACK_VERSION_DIVERGED',
    category: 'admission',
    message: 'same packId and packVersion resolve to different packHash values',
    retryable: false,
    correlationId: `activate:${worldAddressKey(candidate.address)}`,
    address: candidate.address,
    details: {
      packId: candidate.contentPack.packId,
      packVersion: candidate.contentPack.packVersion,
      existingPackHash: stored.packHash,
      candidatePackHash: candidate.contentPack.packHash,
    },
  })
}

function contextPathFor(options: Pick<WorldApplicationOptions, 'contextPath' | 'memoryPath'>): string | undefined {
  return options.contextPath ?? (options.memoryPath === undefined ? undefined : `${options.memoryPath}.context.sqlite`)
}

export interface WorldApplicationOptions {
  readonly playerIntent?: {
    readonly profile: PlayerIntentProfile
    readonly dispatch: (
      request: WorldJsonValue,
      profile: PlayerIntentProfile,
      signal: AbortSignal,
    ) => Promise<WorldJsonValue>
  }
  readonly worldPath: string
  readonly sessionPath: string
  readonly modelBudgetTokens?: number
  readonly outboxMaxAttempts?: number
  readonly runtimeOwnerId?: string
  readonly leaseTtlMs?: number
  readonly faultInjector?: FaultInjector
  readonly rulebooks?: RulebookRegistry
  /** Trusted packages explicitly installed by the host. Omitted means none; worlds may select only these. */
  readonly interactionPackages?: readonly InteractionPackageImplementation[]
  readonly memoryPath?: string
  readonly contextPath?: string
}

export interface WorldExecutionResources {
  readonly store: WorldStore
  createTurn(
    options: Omit<
      ConstructorParameters<typeof CharacterTurn>[0],
      'address' | 'store' | 'leases' | 'availability' | 'projectGameplayContext' | 'instanceSignal'
    >,
  ): CharacterTurn
}

export interface SubmitTextRequest {
  readonly text: string
  readonly playerTurnId?: WorldHash
  readonly idempotencyKey: string
  readonly principalId: string
  readonly correlationId: string
}

export interface PlayerChatScope {
  readonly address: WorldAddress
  readonly principalId: string
  readonly characterId: CharacterId
}

export type SubmitTextResult =
  | { readonly status: 'service_failed'; readonly reason: string }
  | Extract<PlayerInputInterpretation, { readonly status: 'clarification_required' }>
  | { readonly status: 'submitted'; readonly action: PlayerActionInput; readonly result: PlayerRoundResult }

function validateApplicationManifest(
  manifest: CompiledWorldManifest,
  address: WorldAddress,
  correlationId: string,
  memoryPath: string | undefined,
): { readonly sceneEnabled: boolean; readonly contextEnabled: boolean } {
  const scenePolicy = manifest.plugins.find(plugin => plugin.pluginId === 'builtin:scene-decision')
  const contextPolicy = manifest.plugins.find(plugin => plugin.pluginId === 'builtin:agent-context')
  const unsupported =
    scenePolicy !== undefined && scenePolicy.version !== '2.0.0'
      ? `unsupported Scene decision policy ${scenePolicy.version}`
      : scenePolicy !== undefined && manifest.contentPack?.runtimeCapabilities.sceneDecisionVersion !== 2
        ? `Scene decision policy ${scenePolicy.version} requires runtime capability sceneDecisionVersion 2`
        : contextPolicy !== undefined && contextPolicy.version !== '2.0.0'
          ? `unsupported Agent Context policy ${contextPolicy.version}`
          : contextPolicy !== undefined && scenePolicy === undefined
            ? 'Agent Context v2 requires Scene decision policy selection'
            : contextPolicy !== undefined && memoryPath === undefined
              ? 'memoryPath must be configured for Agent Context v2'
              : undefined
  if (unsupported !== undefined) {
    failWorld({
      errorCode: 'MANIFEST_RUNTIME_UNAVAILABLE',
      category: 'runtime',
      message: unsupported,
      retryable: false,
      correlationId,
      address,
    })
  }
  const contextEnabled = contextPolicy !== undefined
  return { sceneEnabled: scenePolicy !== undefined, contextEnabled }
}

/** Real branch-owned Store aggregate; all handles close with its Cordis Fiber. */
export class BranchStoreComponent {
  readonly store: WorldStore
  readonly inbox: RoundInbox
  readonly leases: WriterLeaseService
  readonly administration: BranchAdministration
  readonly quarantine: BranchQuarantineService
  readonly availability: CharacterRuntimeAvailabilityService
  readonly outbox: WorldOutbox
  readonly session: SessionDeliveryAdapter
  readonly #worker: SessionOutboxWorker

  constructor(
    readonly address: WorldAddress,
    worldPath: string,
    sessionPath: string,
    maxAttempts: number,
    faultInjector?: FaultInjector,
  ) {
    this.store = new WorldStore(worldPath, faultInjector)
    this.inbox = new RoundInbox(worldPath)
    this.leases = new WriterLeaseService(worldPath)
    this.administration = new BranchAdministration(worldPath)
    this.quarantine = new BranchQuarantineService(worldPath)
    this.availability = new CharacterRuntimeAvailabilityService(worldPath)
    this.outbox = new WorldOutbox(worldPath)
    this.session = new SessionDeliveryAdapter(sessionPath, faultInjector)
    this.#worker = new SessionOutboxWorker(this.outbox, this.session, address, maxAttempts)
  }

  async drainCritical(correlationId: string): Promise<number> {
    let delivered = 0
    while (true) {
      const result = await this.#worker.runOnce(correlationId)
      if (result.status === 'idle') return delivered
      if (result.status !== 'delivered') throw new Error(`critical Outbox drain stopped at ${result.status}`)
      delivered += 1
    }
  }

  deadLetters(): DeadLetterRecord[] {
    return this.outbox.deadLetters(this.address)
  }

  retryDeadLetter(deliveryId: DeliveryId, correlationId: string): void {
    this.outbox.retryDeadLetter(this.address, deliveryId, correlationId)
  }

  close(): void {
    const errors: unknown[] = []
    const close = (work: () => void) => {
      try {
        work()
      } catch (error: unknown) {
        errors.push(error)
      }
    }
    close(() => this.session.close())
    close(() => this.outbox.close())
    close(() => this.availability.close())
    close(() => this.quarantine.close())
    close(() => this.administration.close())
    close(() => this.inbox.close())
    close(() => this.leases.close())
    close(() => this.store.close())
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'branch store cleanup failed')
  }
}

/** Branch-owned authorized memory capture used by player commits. */
export class BranchAgentComponent {
  constructor(readonly cognitiveMemory?: AuthorizedSourceStore) {}
  close(): void {
    this.cognitiveMemory?.close()
  }
}

/** Application-owned factory that mounts real stateful components into each Cordis Branch Slot. */
export class WorldBranchComponentFactory implements BranchComponentFactory {
  readonly #runtimeOwnerId: string

  constructor(
    private readonly options: WorldApplicationOptions & {
      readonly rulebooks: RulebookRegistry
    },
  ) {
    const label = options.runtimeOwnerId ?? 'application'
    assertProtocolString(label, 'runtimeOwnerId diagnostic label')
    this.#runtimeOwnerId = WriterLeaseService.localCoordinatorId(`${label}:instance:${randomUUID()}`)
  }

  create(scope: BranchExecutionLane) {
    const store = new BranchStoreComponent(
      scope.address,
      this.options.worldPath,
      this.options.sessionPath,
      this.options.outboxMaxAttempts ?? 12,
      this.options.faultInjector,
    )
    let cognitiveMemory: AuthorizedSourceStore | undefined
    try {
      const manifest = requireRuntimeManifest(store.store, scope.address).manifest
      const policies = validateApplicationManifest(
        manifest,
        scope.address,
        `manifest-runtime:${worldAddressKey(scope.address)}`,
        this.options.memoryPath,
      )
      cognitiveMemory = !policies.contextEnabled
        ? undefined
        : new AuthorizedSourceStore(this.options.memoryPath!, store.store, this.options.faultInjector)
      // Mount (including a restored branch) is the trust boundary, not each transient reader or lease.
      store.store.verifyBranchIntegrity(scope.address)
      store.outbox.verifySession(
        scope.address,
        `session-runtime:${worldAddressKey(scope.address)}`,
        store.session,
        manifest.playerBindings.map(binding => binding.sessionId),
      )
      if (cognitiveMemory) {
        for (const { characterId } of manifest.characters) cognitiveMemory.verifyIntegrity(scope.address, characterId)
      }
      const agents = new BranchAgentComponent(cognitiveMemory)
      const players = new Set(manifest.playerBindings.map(value => value.characterId))
      store.availability.initialize(
        scope.address,
        manifest.characters.map(character => ({
          characterId: character.characterId,
          state: players.has(character.characterId)
            ? manifest.runtimePolicy.playerInitialAvailability
            : manifest.runtimePolicy.npcInitialAvailability,
        })),
      )
      const sceneDecision = policies.sceneEnabled
        ? new SceneDecisionService(store.store, store.availability)
        : undefined
      const kernel = new RoundCoordinator({
        store: store.store,
        inbox: store.inbox,
        leases: store.leases,
        availability: store.availability,
        runtimeLane: scope,
        ownerId: `${this.#runtimeOwnerId}:branch:${hashWorldJson('writer-owner-address', scope.address)}`,
        rulebooks: this.options.rulebooks,
        ...(sceneDecision === undefined ? {} : { sceneDecision }),
        ...(cognitiveMemory === undefined ? {} : { cognitiveMemory }),
        ...(this.options.faultInjector === undefined ? {} : { faultInjector: this.options.faultInjector }),
        ...(this.options.leaseTtlMs === undefined ? {} : { leaseTtlMs: this.options.leaseTtlMs }),
      })
      try {
        kernel.processCognitiveJobs()
      } catch (error: unknown) {
        kernel.close()
        throw error
      }
      return { kernel, store, agents }
    } catch (error: unknown) {
      cognitiveMemory?.close()
      store.close()
      throw error
    }
  }
}

/** One durable player input transition chain, one player Round, or idle. */
export type BranchWorkStep =
  | { readonly status: 'idle' }
  | {
      readonly status: 'player_input'
      readonly inputId: string
      readonly inputStatus: PlayerInputStatus
      readonly round: PlayerRoundResult | null
    }
  | ({ readonly status: 'player_round' } & AcceptedRoundStep)

/** Local composition root and the only production entrypoint into branch-owned state. */
export class WorldApplication {
  readonly #branchWorkTails = new Map<string, Promise<unknown>>()
  readonly #root = new Context()
  // An engine can survive a maintenance remount. Its synchronous admission check must use the current handle.
  readonly #branches = new Map<string, { pending: Promise<MountedBranch>; current?: MountedBranch }>()
  readonly #instanceScopes = new Set<WorldInstanceScope>()
  readonly #baseRulebooks: RulebookRegistry
  readonly #rulebooks: RulebookRegistry
  readonly #gameplay = new Map<string, GameplayHandle>()
  readonly runtimeRegistry: WorldRuntimeRegistry
  readonly runtimeMetrics = new ApplicationRuntimeMetrics()
  #closed = false
  #closePromise: Promise<void> | undefined

  readonly #interactionPackages: readonly InteractionPackageImplementation[]
  /**
   * One frozen path for the whole application: the registry adjudicates through it, and activation uses
   * it to prove a world's selection closes against the Host's declared install. A caller that supplies
   * its own `rulebooks` keeps responsibility for that registry, but activation still validates against
   * the packages declared here, which is why both live on the same instance.
   */
  readonly #frozenInteractions: FrozenInteractionRulebook

  /** Creator, debug and operator reads that do not change world state. */
  readonly read: WorldReadQueries
  /** Operator actions such as backups, forks, archive, maintenance and quarantine recovery. */
  readonly admin: WorldAdministration

  constructor(private readonly options: WorldApplicationOptions) {
    const access: WorldBranchAccess = {
      options,
      assertOpen: () => this.#assertOpen(),
      branch: (address, resumeWriter) => this.#branch(address, resumeWriter),
      release: address => this.release(address),
      integrityGuard: (address, source, operation) => this.#integrityGuard(address, source, operation),
      projectionRead: (address, correlationId, operation) => this.#projectionRead(address, correlationId, operation),
    }
    this.read = new WorldReadQueries({
      ...access,
      branch: address => this.#branch(address, false),
      integrityGuard: (address, source, operation) => this.#integrityGuard(address, source, operation, false),
    })
    this.admin = new WorldAdministration(access)
    this.#interactionPackages = options.interactionPackages ?? []
    this.#frozenInteractions = new FrozenInteractionRulebook(this.#interactionPackages)
    this.#baseRulebooks =
      options.rulebooks ?? createCoreRulebookRegistry({ frozenInteractions: this.#frozenInteractions })
    this.#rulebooks = this.#gameplayRules(this.#baseRulebooks)
    this.runtimeRegistry = new WorldRuntimeRegistry(
      this.#root,
      new WorldBranchComponentFactory({
        ...options,
        rulebooks: this.#rulebooks,
      }),
    )
  }

  async createInstanceScope(options: WorldInstanceScopeOptions = {}): Promise<WorldInstanceScope> {
    this.#assertOpen()
    const scope = await createWorldInstanceScope(this.#root, options)
    this.#instanceScopes.add(scope)
    if (this.#closed) {
      await this.#closeInstanceScope(scope)
      this.#assertOpen()
    }
    return scope
  }

  #gameplayRules(base: RulebookRegistry): RulebookRegistry {
    return base instanceof GameplayRulebooks && base.owner === this
      ? base
      : new GameplayRulebooks(this, base, address => this.#gameplay.get(worldAddressKey(address)))
  }

  /** Reuses this application's real branch resources and binds authoritative turn dependencies. */
  async withExecutionResources<T>(
    input: { readonly scope: WorldInstanceScope; readonly address: WorldAddress; readonly signal?: AbortSignal },
    work: (resources: WorldExecutionResources) => Promise<T>,
  ): Promise<T> {
    this.#assertOpen()
    if (!this.#instanceScopes.has(input.scope)) throw new TypeError('scope belongs to another application')
    input.scope.assertActive(input.signal)
    const address = structuredClone(input.address)
    const branch = await this.#branch(address)
    branch.kernel.yieldWriter()
    input.scope.assertActive(input.signal)
    return work({
      store: branch.store.store,
      createTurn: options => {
        input.scope.assertActive(input.signal)
        return new CharacterTurn({
          ...options,
          instanceSignal: input.scope.signal,
          rulebooks: this.#gameplayRules(options.rulebooks),
          projectGameplayContext: (events, actorId) =>
            this.#gameplay.get(worldAddressKey(address))?.projectContext(events, actorId, {}) ?? {},
          address,
          store: branch.store.store,
          leases: branch.store.leases,
          availability: branch.store.availability,
        })
      },
    })
  }

  /** Mount one synchronous gameplay binding per branch, owned by its execution scope. */
  async attachGameplay<T extends GameplayHandle>(options: {
    readonly scope: WorldInstanceScope
    readonly address: WorldAddress
    readonly engine: WorldExecutionEngine
    readonly create: (access: GameplayAccess, worldPath: string) => T
  }): Promise<T> {
    const { scope, engine, create } = options
    this.#assertOpen()
    if (!this.#instanceScopes.has(scope)) throw new TypeError('scope belongs to another application')
    scope.assertActive()
    const address = structuredClone(options.address)
    const key = worldAddressKey(address)
    if (this.#gameplay.has(key)) throw new TypeError('this branch already has a gameplay runtime')
    if (scope.resolve(branchServiceBinding('execution', key)) !== engine)
      throw new TypeError('gameplay requires this branch execution engine')
    const branch = await this.#branch(address)
    const { manifest, manifestHash } = requireRuntimeManifest(branch.store.store, address)
    branch.kernel.yieldWriter()
    // Another scope may have finished mounting while this one awaited the branch.
    scope.assertActive()
    if (this.#gameplay.has(key)) throw new TypeError('this branch already has a gameplay runtime')
    const access: GameplayAccess = {
      manifest,
      baseAffordances: ({ events, characterId }) => {
        this.#assertOpen()
        scope.assertActive()
        const player = manifest.playerBindings.some(binding => binding.characterId === characterId)
        const rules = this.#baseRulebooks.resolve(
          manifest.rulebook.rulebookId,
          manifest.rulebook.version,
          'gameplay-affordances',
          address,
        )
        return rules.affordances({
          manifest,
          manifestHash,
          events,
          characterId,
          asOfWorldSeq: events.length,
          resolutionAuthority: player
            ? resolutionAuthority('player', 'manual_player_immediate')
            : resolutionAuthority('agent', 'standard'),
        })
      },
      read: async () => {
        this.#assertOpen()
        scope.assertActive()
        // Snapshot reads can run while an NPC is awaiting its model. They must not reclaim its writer lease.
        const { store } = (await this.#branch(address, false)).store
        scope.assertActive()
        return WorldStore.withEventReadCache(async () => {
          const { manifest, manifestHash } = requireRuntimeManifest(store, address)
          const head = store.head(address)
          const events = store.readEventPrefix(address, head.headSeq)
          if (events.length !== head.headSeq || (head.headSeq !== 0 && events.at(-1)?.eventHash !== head.eventHash))
            throw new Error('Gameplay history does not match the captured branch head')
          return {
            head,
            manifest,
            manifestHash,
            events,
            prior: undefined,
          }
        })
      },
      execute: async (owner, actorId, adjudicate) => {
        this.#assertOpen()
        scope.assertActive()
        const current = await this.#branch(address)
        current.kernel.yieldWriter()
        const committed = await executeWorldRound(
          {
            store: current.store.store,
            leases: current.store.leases,
            address,
            owner,
            actorId,
            signal: scope.signal,
            captureCognition: current.agents.cognitiveMemory !== undefined,
          },
          adjudicate,
        )
        if (committed && current.agents.cognitiveMemory) {
          try {
            current.kernel.resumeWriter()
          } finally {
            current.kernel.yieldWriter()
          }
        }
        return committed
      },
    }
    const runtime = create(access, this.options.worldPath)
    const owned = scope.own(branchServiceBinding('gameplay', key), runtime, () => {
      runtime.close()
      if (this.#gameplay.get(key) === runtime) this.#gameplay.delete(key)
    })
    this.#gameplay.set(key, runtime)
    return owned
  }

  /** Binds the public execution entry to an existing application scope and authoritative branch. */
  async createExecutionEngine(options: {
    readonly scope: WorldInstanceScope
    readonly address: WorldAddress
    readonly defaults?: Partial<ExecutionCycleBudget>
    readonly callbacks?: HostCallbackErrors
  }): Promise<WorldExecutionEngine> {
    this.#assertOpen()
    if (!this.#instanceScopes.has(options.scope)) throw new TypeError('scope belongs to another application')
    options.scope.assertActive()
    const address = structuredClone(options.address)
    const branch = await this.#branch(address)
    const manifest = requireRuntimeManifest(branch.store.store, address).manifest
    const players = new Set(manifest.playerBindings.map(row => row.characterId))
    branch.kernel.yieldWriter()
    const hookContext = createPluginCallContext(options.scope, options.callbacks)
    const key = worldAddressKey(address)
    const engine = new WorldExecutionEngine({
      scope: options.scope,
      characters: manifest.characters.filter(row => !players.has(row.characterId)).map(row => row.characterId),
      canActivate: id => {
        const live = this.#branches.get(key)?.current
        return (
          live !== undefined &&
          live.store.store.runtimeGuard(address, options.scope.signal)() &&
          canActivateCharacter(
            live.store.availability.get(address, id)?.state,
            manifest.runtimePolicy.npcInitialAvailability,
          )
        )
      },
      ...(options.defaults === undefined ? {} : { defaults: options.defaults }),
      settle: async (hook, cycleId, signal) => {
        this.#assertOpen()
        options.scope.assertActive(signal)
        // Reacquire the same mounted branch; release/save may have disposed an earlier handle.
        const current = await this.#branch(address)
        current.kernel.yieldWriter()
        const committed = await executeWorldRound(
          {
            store: current.store.store,
            leases: current.store.leases,
            address,
            owner: `cycle:${cycleId}:${randomUUID()}`,
            adjudicatorHandlesAbort: true,
            signal,
            captureCognition: current.agents.cognitiveMemory !== undefined,
          },
          async snapshot => {
            try {
              return await callPluginForValueAsync(
                hookContext,
                hook.pluginId,
                'onCycleEnd',
                signal,
                async hookSignal => {
                  // Store prefixes are recursively frozen. Preserve isolation for all mutable fields.
                  const { events, ...metadata } = snapshot
                  const input = Object.isFrozen(events)
                    ? { ...structuredClone(metadata), events }
                    : structuredClone(snapshot)
                  const effects = await hook.resolve(input, cycleId, hookSignal)
                  if (effects === undefined) return undefined
                  const value = structuredClone(effects)
                  canonicalizeWorldJson(value as unknown as WorldJsonValue)
                  validateWorldRoundEffects(snapshot, value)
                  return value
                },
              )
            } catch (error) {
              if (isPluginFault(error)) throw new CycleHookFault(error.pluginId, hook.hookId)
              throw error
            }
          },
        )
        if (committed && current.agents.cognitiveMemory) {
          try {
            current.kernel.resumeWriter()
          } finally {
            current.kernel.yieldWriter()
          }
        }
        return committed
      },
    })
    return options.scope.own(branchServiceBinding('execution', key), engine, () => engine.close())
  }

  activate(compiled: CompiledWorldSpec) {
    this.#assertOpen()
    const store = new WorldStore(this.options.worldPath)
    try {
      const { address } = compiled.manifest
      const current = readRuntimeManifest(store, address)
      assertCompatibleContentPackVersion(current, compiled.manifest)
      this.#rulebooks.resolve(
        compiled.manifest.rulebook.rulebookId,
        compiled.manifest.rulebook.version,
        `activate:${worldAddressKey(compiled.manifest.address)}`,
        compiled.manifest.address,
      )
      validateApplicationManifest(
        compiled.manifest,
        compiled.manifest.address,
        `activate:${worldAddressKey(compiled.manifest.address)}`,
        this.options.memoryPath,
      )
      if (current && (current.manifestHash === compiled.manifestHash || store.manifestRevisions(address).length > 1)) {
        // 冷升级不会重写 Tick 0。重开时沿用原始激活回执，不能借 activate 回退到旧包。
        if (current.manifestHash !== compiled.manifestHash)
          failWorld({
            errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
            category: 'admission',
            message: 'world branch is already active with another manifest',
            retryable: false,
            address,
            correlationId: 'activate:' + worldAddressKey(address),
          })
        if (
          hashWorldJson('compiled-world-manifest', compiled.manifest) !== compiled.manifestHash ||
          hashWorldJson('world-genesis-plan', compiled.genesisEvents) !== compiled.genesisHash
        )
          throw new TypeError('compiled manifest or Genesis hash is divergent')
        store.verifyBranchIntegrity(address)
        this.#frozenInteractions.adopt(current.manifest, current.manifestHash)
        const first = store.readEventsRange(address, 0, 1)[0]
        const activation = first && store.committedRound(first.address, first.transactionId)
        if (!activation || activation.tick !== 0) throw new Error('missing activation receipt')
        if (store.readManifest(address, 0)?.manifestHash === current.manifestHash) {
          const genesis = activation.events.map(({ eventType, eventVersion, data }) => ({
            eventType,
            eventVersion,
            data,
          }))
          if (hashWorldJson('world-genesis-plan', genesis) !== compiled.genesisHash)
            throw new TypeError('world branch is already active with another Genesis plan')
        }
        return {
          status: 'already_active' as const,
          headSeq: activation.headSeq,
          tick: 0 as const,
          bundleHash: activation.bundleHash,
        }
      }
      return new WorldBootstrap(store, true, this.#frozenInteractions).activate(compiled)
    } finally {
      store.close()
    }
  }

  readManifest(address: WorldAddress, throughSeq?: number) {
    this.#assertOpen()
    const store = new WorldStore({ readOnly: this.options.worldPath })
    try {
      return readRuntimeManifest(store, address, throughSeq)
    } finally {
      store.close()
    }
  }

  manifestRevisions(address: WorldAddress, throughSeq?: number) {
    this.#assertOpen()
    const store = new WorldStore({ readOnly: this.options.worldPath })
    try {
      return store.manifestRevisions(address, throughSeq)
    } finally {
      store.close()
    }
  }

  async upgradeBranchManifest(request: UpgradeBranchManifestRequest) {
    this.#assertOpen()
    const { address } = request
    const branch = await this.#branch(address)
    try {
      const target = runtimeManifestFromStored(request.toManifest)
      if (hashWorldJson('compiled-world-manifest', target) !== request.toManifestHash)
        throw new TypeError('toManifestHash does not match manifest')
      validateApplicationManifest(target, address, request.correlationId, this.options.memoryPath)
      this.#frozenInteractions.adopt(target, request.toManifestHash)
      branch.kernel.refreshWriterLease()
      return branch.store.store.upgradeBranchManifest({
        ...request,
        writerFencingToken: branch.kernel.writerLease.fencingToken,
      })
    } finally {
      await this.release(address)
    }
  }

  async submit(address: WorldAddress, request: SubmitCoordinatedRoundRequest): Promise<PlayerRoundResult> {
    if (this.#intentEnabled(address)) {
      const outcome = await this.#submitIntent(
        address,
        { ...request, text: JSON.stringify(request.action) },
        request.action,
      )
      if (outcome.status === 'submitted') return outcome.result
      failWorld({
        errorCode: 'INVALID_REQUEST',
        category: 'admission',
        retryable: false,
        address,
        correlationId: request.correlationId,
        message: outcome.reason,
      })
    }
    // Resume inside the ordered slot, after any earlier fenced adjudication has released its lease.
    return this.#integrityGuard(address, 'round.submit', branch => branch.kernel.submit(request), 'ordered')
  }

  async submitText(address: WorldAddress, request: SubmitTextRequest): Promise<SubmitTextResult> {
    this.#assertOpen()
    if (this.#intentEnabled(address)) return this.#submitIntent(address, request)
    for (const [name, value] of [
      ['text', request.text],
      ['idempotencyKey', request.idempotencyKey],
      ['principalId', request.principalId],
      ['correlationId', request.correlationId],
    ] as const)
      assertProtocolString(value, name)
    const clarificationInput = { principalId: request.principalId, text: request.text }
    const replay = await this.#durableReadGuard(address, 'round.clarify', () => {
      const clarificationStore = new WorldStore(this.options.worldPath)
      try {
        return clarificationStore.readClarification(
          address,
          request.idempotencyKey,
          clarificationInput,
          request.correlationId,
        )
      } finally {
        clarificationStore.close()
      }
    })
    if (replay !== undefined) {
      return replay as Extract<PlayerInputInterpretation, { readonly status: 'clarification_required' }>
    }
    const interpretation = await this.#durableReadGuard(address, 'round.interpret', () => {
      const store = new WorldStore(this.options.worldPath)
      try {
        const record = requireRuntimeManifest(store, address)
        const manifest = record.manifest
        const binding = manifest.playerBindings.find(value => value.principalId === request.principalId)
        if (binding === undefined) {
          failWorld({
            errorCode: 'UNAUTHORIZED',
            category: 'admission',
            message: 'principal has no PlayerBinding in this world',
            retryable: false,
            correlationId: request.correlationId,
            address,
          })
        }
        const resolver = this.#rulebooks.resolve(
          manifest.rulebook.rulebookId,
          manifest.rulebook.version,
          request.correlationId,
          address,
        )
        const head = store.head(address)
        const events = store.readEventPrefix(address, head.headSeq)
        return new PlayerInputInterpreter().interpret(
          request.text,
          resolver.affordances({
            manifest,
            events,
            characterId: binding.characterId,
            manifestHash: record.manifestHash,
            asOfWorldSeq: head.headSeq,
            resolutionAuthority: resolutionAuthority('player', 'manual_player_immediate'),
          }),
        )
      } finally {
        store.close()
      }
    })
    if (interpretation.status === 'clarification_required') {
      return await this.#durableReadGuard(address, 'round.clarify', () => {
        const store = new WorldStore(this.options.worldPath)
        try {
          return store.recordClarification(
            address,
            request.idempotencyKey,
            clarificationInput,
            interpretation,
            request.correlationId,
          ) as Extract<PlayerInputInterpretation, { readonly status: 'clarification_required' }>
        } finally {
          store.close()
        }
      })
    }
    const result = await this.submit(address, {
      idempotencyKey: request.idempotencyKey,
      principalId: request.principalId,
      correlationId: request.correlationId,
      action: interpretation.action,
      ...(request.playerTurnId !== undefined ? { playerTurnId: request.playerTurnId } : {}),
    })
    return { status: 'submitted', action: interpretation.action, result }
  }

  #intentEnabled(address: WorldAddress): boolean {
    this.#assertOpen()
    const store = new WorldStore(this.options.worldPath)
    try {
      return readRuntimeManifest(store, address)?.manifest.playerInputPolicy?.version === 'player-intent/v1'
    } finally {
      store.close()
    }
  }

  async #submitIntent(
    address: WorldAddress,
    request: SubmitTextRequest,
    action?: PlayerActionInput,
  ): Promise<SubmitTextResult> {
    for (const name of ['text', 'idempotencyKey', 'principalId', 'correlationId'] as const)
      assertProtocolString(request[name], name)
    const store = new WorldStore(this.options.worldPath)
    const jobs = new PlayerInputJobs(this.options.worldPath)
    try {
      const manifest = requireRuntimeManifest(store, address).manifest
      if (!manifest.playerBindings.some(value => value.principalId === request.principalId)) {
        failWorld({
          errorCode: 'UNAUTHORIZED',
          category: 'admission',
          retryable: false,
          address,
          correlationId: request.correlationId,
          message: 'principal has no PlayerBinding in this world',
        })
      }
      if (action !== undefined) {
        const error = speechParameterError(parsePlayerActionInput(action))
        if (error) throw new TypeError(error)
      }
      const received = jobs.receive(
        address,
        request.principalId,
        request.idempotencyKey,
        { text: request.text, ...(action === undefined ? {} : { action }) },
        manifest.roundQueueLimit,
        request.playerTurnId,
      )
      this.options.faultInjector?.hit('player-input.after-received')
      let current = jobs.read(address, received.idempotencyKey)!
      while (PLAYER_INPUT_TRANSITIONS[current.status].length > 0) {
        await this.#queueNextPlayerInput(address, request.correlationId, received.idempotencyKey)
        current = jobs.read(address, received.idempotencyKey)!
      }
      if (current.status === 'failed') {
        const fault = current.records.failed as WorldJsonObject
        if (typeof fault.failureId === 'string' && typeof fault.errorCode === 'string')
          return { status: 'service_failed', reason: 'failed' }
        if (fault.errorCode === 'IDEMPOTENCY_KEY_CONFLICT')
          failWorld({
            errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
            category: 'admission',
            retryable: false,
            address,
            correlationId: request.correlationId,
            message: 'input key was already used by a different Round',
          })
        if (typeof fault.pluginId !== 'string' || typeof fault.operation !== 'string')
          throw new TypeError('failed input diagnostic is malformed')
        throw new PluginFaultError(fault.pluginId, fault.operation, fault.invalidResult === true)
      }
      if (current.status !== 'completed' && current.status !== 'clarification_required') {
        const detail =
          current.status === 'invalid_response'
            ? (current.records.invalid_response as { reason?: string } | undefined)?.reason
            : undefined
        return {
          status: 'service_failed',
          reason: detail === 'candidate_source_order_invalid' ? 'candidate_source_order_invalid' : current.status,
        }
      }
      if (current.status !== 'completed') {
        const reason = (current.records[current.status] as { reason: string }).reason
        if (
          ['player_intent_provider_unavailable', 'invalid_player_intent_profile', 'budget_exhausted'].includes(reason)
        ) {
          return { status: 'service_failed', reason }
        }
        return { status: 'clarification_required' as const, reason, candidates: [] }
      }
      const submission = current.records.validated as unknown as { actions: PlayerActionInput[] }
      return {
        status: 'submitted' as const,
        action: { actionType: submission.actions[0]!.actionType, parameters: submission.actions[0]!.parameters },
        result: parsePlayerRoundResult(current.records.completed!),
      }
    } finally {
      jobs.close()
      store.close()
    }
  }

  #queueBranchWork<T>(address: WorldAddress, work: () => Promise<T>): Promise<T> {
    const key = worldAddressKey(address)
    const previous = this.#branchWorkTails.get(key) ?? Promise.resolve()
    const run = previous.then(work, work)
    this.#branchWorkTails.set(key, run)
    return run.finally(() => {
      if (this.#branchWorkTails.get(key) === run) this.#branchWorkTails.delete(key)
    })
  }

  #queueNextPlayerInput(address: WorldAddress, correlationId: string, waitingFor?: string): Promise<BranchWorkStep> {
    return this.#queueBranchWork(address, () =>
      this.#integrityGuard(address, 'player-input.process', async (branch): Promise<BranchWorkStep> => {
        // A due clock batch hands off the coordinator lease. Drain before the FIFO
        // worker claims an input so completion still uses its original fencing token.
        const pending = beforeObservation({ address, store: branch.store.store, leases: branch.store.leases })
        if (pending) await pending
        const inbox = branch.store.inbox
        if (waitingFor !== undefined) {
          const target = inbox.readPlayerInput(address, waitingFor)
          if (target && PLAYER_INPUT_TRANSITIONS[target.status].length === 0) return { status: 'idle' }
        }
        const earlier = inbox.nextIndependentKey(address)
        if (earlier !== undefined) {
          try {
            const round = await branch.kernel.processNextAcceptedStep(correlationId)
            return round === undefined ? { status: 'idle' } : { ...round, status: 'player_round' }
          } catch (error) {
            // Only the caller awaiting a later, unrelated input may continue past this terminal fault.
            if (
              waitingFor !== undefined &&
              earlier !== waitingFor &&
              isPluginFault(error) &&
              inbox.readStatus(address, { idempotencyKey: earlier })?.status === 'failed'
            )
              return { status: 'idle' }
            throw error
          }
        }
        const control = testBoundaries()
        const worker = this.#playerIntentWorker(branch, address, correlationId)
        const input = control
          ? await testInput(control, branch.kernel, () => worker.processNext())
          : await worker.processNext()
        if (input === undefined) return { status: 'idle' }
        return {
          status: 'player_input',
          inputId: input.inputId,
          inputStatus: input.status,
          round: input.status === 'completed' ? parsePlayerRoundResult(input.records.completed!) : null,
        }
      }),
    )
  }

  #playerIntentWorker(branch: MountedBranch, address: WorldAddress, correlationId: string): PlayerIntentWorker {
    const legacy = this.options.playerIntent
    return new PlayerIntentWorker({
      worldPath: this.options.worldPath,
      contextPath: contextPathFor(this.options) ?? `${this.options.worldPath}.context.sqlite`,
      address,
      // Renew even after an idle Host has yielded its lease.
      renewLease: () => {
        branch.kernel.refreshWriterLease()
        return branch.kernel.writerLease
      },
      prepare: job => {
        const stored = requireRuntimeManifest(branch.store.store, address)
        if (stored.manifestHash !== job.acceptedManifestHash) {
          failWorld({
            errorCode: 'BUNDLE_HASH_MISMATCH',
            category: 'integrity',
            retryable: false,
            address,
            correlationId,
            message: 'player input accepted Manifest no longer matches branch authority',
          })
        }
        const current = stored.manifest
        const history = branch.store.store.readEventPrefix(address, job.acceptedHeadSeq)
        const acceptedHash = history.at(-1)?.eventHash
        if (history.length !== job.acceptedHeadSeq || acceptedHash !== job.acceptedHeadHash) {
          failWorld({
            errorCode: 'BUNDLE_HASH_MISMATCH',
            category: 'integrity',
            retryable: false,
            address,
            correlationId,
            message: 'player input accepted Head no longer matches World Event authority',
          })
        }
        return preparePlayerSubmission(
          job,
          current,
          history,
          this.#rulebooks.resolve(current.rulebook.rulebookId, current.rulebook.version, correlationId, address),
          stored.manifestHash,
          job.acceptedHeadSeq,
        )
      },
      // Only previously prepared inputs can need a legacy provider.
      ...(legacy
        ? {
            dispatch: (input: WorldJsonValue, profile: PlayerIntentProfile, signal: AbortSignal) =>
              legacy.dispatch(input, profile, signal),
          }
        : {}),
      enqueue: job => {
        const manifest = requireRuntimeManifest(branch.store.store, address).manifest
        return branch.store.inbox.enqueue(
          {
            address,
            idempotencyKey: job.idempotencyKey,
            principalId: job.principalId,
            correlationId,
            playerInputId: job.inputId,
            input: { playerInputId: job.inputId },
          },
          manifest.roundQueueLimit,
        ) as unknown as WorldJsonValue
      },
      complete: async job => {
        while (branch.store.inbox.readCompleted(address, job.idempotencyKey) === undefined) {
          try {
            await branch.kernel.processNextAccepted(correlationId)
          } catch (error) {
            if (!isPluginFault(error)) throw error
            const current = branch.store.inbox.readStatus(address, { idempotencyKey: job.idempotencyKey })
            if (current?.status === 'failed') throw error
            if (current?.status !== 'queued' && current?.status !== 'processing')
              throw new Error('input round lost its active queue binding')
            // A different, earlier FIFO item failed. Its diagnostic is already recorded;
            // this independent input has not failed and keeps its own lifecycle.
          }
        }
        return branch.store.inbox.readCompleted(address, job.idempotencyKey)!
      },
      ...(this.options.faultInjector === undefined ? {} : { faultInjector: this.options.faultInjector }),
    })
  }

  async acceptRound(address: WorldAddress, request: SubmitCoordinatedRoundRequest) {
    this.#assertOpen()
    canonicalizeWorldJson(request.action)
    for (const [name, value] of [
      ['idempotencyKey', request.idempotencyKey],
      ['principalId', request.principalId],
      ['correlationId', request.correlationId],
      ['action.actionType', request.action.actionType],
    ] as const)
      assertProtocolString(value, name)
    parsePlayerActionInput(request.action)
    return this.#durableReadGuard(address, 'round.accept', () => {
      const store = new WorldStore(this.options.worldPath)
      const inbox = new RoundInbox(this.options.worldPath)
      try {
        const stored = readRuntimeManifest(store, address)
        if (stored === undefined) throw new Error('world branch has no active Compiled Manifest')
        const manifest = stored.manifest
        this.#rulebooks.resolve(manifest.rulebook.rulebookId, manifest.rulebook.version, request.correlationId, address)
        if (!manifest.playerBindings.some(value => value.principalId === request.principalId)) {
          failWorld({
            errorCode: 'UNAUTHORIZED',
            category: 'admission',
            message: 'principal has no PlayerBinding in this world',
            retryable: false,
            correlationId: request.correlationId,
            address,
          })
        }
        const queued = inbox.enqueue(
          {
            address,
            idempotencyKey: request.idempotencyKey,
            principalId: request.principalId,
            input: request.action,
            correlationId: request.correlationId,
          },
          manifest.roundQueueLimit,
        )
        const durable = inbox.readStatus(address, { idempotencyKey: request.idempotencyKey })!
        return {
          status: durable.status,
          roundId: queued.roundId,
          inboxSeq: queued.inboxSeq,
          idempotencyKey: request.idempotencyKey,
        }
      } finally {
        inbox.close()
        store.close()
      }
    })
  }

  /** Execute one FIFO player input or accepted player Round, else return idle. */
  async processNextBranchWork(address: WorldAddress, correlationId: string): Promise<BranchWorkStep> {
    return this.#queueNextPlayerInput(address, correlationId)
  }

  async processAcceptedRounds(address: WorldAddress, correlationId: string): Promise<number> {
    let processed = 0
    while (true) {
      const step = await this.processNextBranchWork(address, correlationId)
      if (step.status === 'idle') return processed
      if (step.status === 'player_round' || (step.status === 'player_input' && step.round !== null)) processed += 1
    }
  }

  async roundStatus(
    address: WorldAddress,
    lookup: { readonly idempotencyKey?: string; readonly roundId?: InteractionRoundId },
  ) {
    return this.#durableReadGuard(address, 'round.get', () => {
      const inbox = new RoundInbox(this.options.worldPath)
      try {
        return inbox.readStatus(address, lookup)
      } finally {
        inbox.close()
      }
    })
  }

  async cancelQueuedRound(
    address: WorldAddress,
    lookup: { readonly idempotencyKey?: string; readonly roundId?: InteractionRoundId },
    correlationId: string,
  ) {
    return this.#integrityGuard(address, 'round.cancel-queued', branch =>
      branch.store.inbox.cancelQueued(address, lookup, correlationId),
    )
  }

  async roundResult(address: WorldAddress, idempotencyKey: string): Promise<PlayerRoundResult | undefined> {
    return this.#durableReadGuard(address, 'round.get', () => {
      const inbox = new RoundInbox(this.options.worldPath)
      try {
        const result = inbox.readCompleted(address, idempotencyKey)
        return result === undefined ? undefined : parsePlayerRoundResult(result)
      } finally {
        inbox.close()
      }
    })
  }

  async head(address: WorldAddress) {
    return this.#integrityGuard(address, 'world.head', branch => branch.store.store.head(address), false)
  }

  async logicalTime(address: WorldAddress): Promise<number> {
    return this.#integrityGuard(address, 'world.logical-time', branch => branch.store.store.logicalTime(address), false)
  }

  async advanceLogicalTime(
    address: WorldAddress,
    targetTime: number,
    options?: { readonly resolveElapsed?: ElapsedDomainSettlement; readonly signal?: AbortSignal },
  ): Promise<{ readonly fromTime: number; readonly toTime: number; readonly headSeq: number }> {
    if (!Number.isSafeInteger(targetTime) || targetTime < 0) throw new RangeError('invalid logical time')
    const { signal, resolveElapsed } = options ?? {}
    signal?.throwIfAborted()
    // 起止读数与推进一起排队，连续提交的推进请求各自取得对应的时间区间。
    return this.#queueBranchWork(address, () =>
      this.#integrityGuard(
        address,
        'world.advance-logical-time',
        async branch => {
          const { store, leases } = branch.store
          const fromTime = store.logicalTime(address)
          await advanceLogicalTime({ store, address, leases, signal }, targetTime, resolveElapsed)
          const { headSeq } = store.head(address)
          return { fromTime, toTime: store.logicalTime(address, headSeq), headSeq }
        },
        'ordered',
      ),
    )
  }

  /** Current player options use the same Rulebook candidate snapshot as command interpretation. */
  async playerAffordancesForPrincipal(
    address: WorldAddress,
    principalId: string,
    characterId: CharacterId,
    asOfWorldSeq?: number,
  ): Promise<readonly ActionAffordance[]> {
    assertProtocolString(principalId, 'principalId')
    return this.#integrityGuard(
      address,
      'view.affordances',
      branch => {
        const asOf = asOfWorldSeq ?? branch.store.store.head(address).headSeq
        const record = readRuntimeManifest(branch.store.store, address, asOf)
        if (record === undefined) throw new Error('active world has no Manifest')
        const { manifest } = record
        if (
          !manifest.playerBindings.some(
            binding => binding.principalId === principalId && binding.characterId === characterId,
          )
        ) {
          failWorld({
            errorCode: 'UNAUTHORIZED',
            category: 'admission',
            message: 'principal is not bound to the requested affordances',
            retryable: false,
            correlationId: `affordances:${principalId}:${characterId}`,
            address,
          })
        }
        const resolver = this.#rulebooks.resolve(
          manifest.rulebook.rulebookId,
          manifest.rulebook.version,
          `affordances:${principalId}:${characterId}`,
          address,
        )
        return resolver.affordances({
          manifest,
          events: branch.store.store.readEventPrefix(address, asOf),
          characterId,
          manifestHash: record.manifestHash,
          asOfWorldSeq: asOf,
          resolutionAuthority: resolutionAuthority('player', 'manual_player_immediate'),
        })
      },
      false,
    )
  }
  /** Player-facing view access: a principal may read only the Character bound to it by the frozen Manifest. */
  async characterViewForPrincipal(
    address: WorldAddress,
    principalId: string,
    characterId: CharacterId,
    asOfWorldSeq?: number,
  ): Promise<CharacterView> {
    return this.#principalProjection(address, principalId, characterId, asOfWorldSeq, (builder, seq) =>
      builder.rebuildAt(address, characterId, seq),
    )
  }

  /** Host-only fields, with exactly the same principal and integrity guards as full views. */
  playerFieldsForPrincipal(address: WorldAddress, principalId: string, characterId: CharacterId) {
    return this.#principalProjection(address, principalId, characterId, undefined, (builder, seq) =>
      builder.readFieldsAt(address, characterId, seq),
    )
  }

  async #principalProjection<T>(
    address: WorldAddress,
    principalId: string,
    characterId: CharacterId,
    asOfWorldSeq: number | undefined,
    read: (builder: CharacterViewBuilder, seq: number) => T,
  ): Promise<T> {
    assertProtocolString(principalId, 'principalId')
    return this.#integrityGuard(
      address,
      'view.character',
      branch => {
        const asOf = asOfWorldSeq ?? branch.store.store.head(address).headSeq
        const manifest = requireRuntimeManifest(branch.store.store, address, asOf).manifest
        if (
          !manifest.playerBindings.some(
            binding => binding.principalId === principalId && binding.characterId === characterId,
          )
        ) {
          failWorld({
            errorCode: 'UNAUTHORIZED',
            category: 'admission',
            message: 'principal is not bound to the requested CharacterView',
            retryable: false,
            correlationId: `view:${principalId}:${characterId}`,
            address,
          })
        }
        return this.#projectionRead(address, `view:${worldAddressKey(address)}:${characterId}`, () => {
          return read(new CharacterViewBuilder(branch.store.store), asOf)
        })
      },
      false,
    )
  }

  async deliver(address: WorldAddress, correlationId: string): Promise<number> {
    try {
      return await this.#integrityGuard(address, 'outbox.drain', branch => branch.store.drainCritical(correlationId))
    } catch (error: unknown) {
      this.runtimeMetrics.recordSessionDeliveryFailure()
      throw error
    }
  }

  async settleAttention(input: Omit<Parameters<typeof settleAttention>[0], 'store' | 'leases'>) {
    const branch = await this.#branch(input.address, 'ordered')
    return settleAttention({ ...input, store: branch.store.store, leases: branch.store.leases })
  }

  /** Optional background pass, after ordinary opportunities and before the tail anchor. */
  async settleHabits(input: Omit<Parameters<typeof settleHabits>[0], 'store' | 'leases' | 'availability'>) {
    const {
      store: { store, leases, availability },
    } = await this.#branch(input.address)
    return settleHabits({ ...input, store, leases, availability })
  }

  /** Host-only reflection after committed triggers. */
  async settleReflections(input: Omit<Parameters<typeof settleReflections>[0], 'store' | 'leases'>): Promise<number> {
    const branch = await this.#branch(input.address)
    branch.kernel.yieldWriter()
    return settleReflections({ ...input, store: branch.store.store, leases: branch.store.leases })
  }

  /** Yield only the writer lease; the next write operation resumes the same branch components. */
  async yieldWriter(address: WorldAddress): Promise<void> {
    const slot = this.#branches.get(worldAddressKey(address))
    if (slot === undefined) return
    const branch = await slot.pending
    branch.kernel.yieldWriter()
  }

  async release(address: WorldAddress): Promise<void> {
    const key = worldAddressKey(address)
    const slot = this.#branches.get(key)
    if (slot === undefined) return
    this.#branches.delete(key)
    const branch = await slot.pending
    branch.store.store.retireRuntime()
    await branch.lease.dispose()
  }

  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise
    this.#closed = true
    const scopeClosings = [...this.#instanceScopes].map(scope => this.#closeInstanceScope(scope))
    this.#closePromise = this.#finishClose(scopeClosings)
    return this.#closePromise
  }

  async #finishClose(scopeClosings: readonly Promise<void>[]): Promise<void> {
    const pending = [...this.#branches.values()].map(slot => slot.pending)
    await Promise.allSettled(this.#branchWorkTails.values())
    this.#branches.clear()
    const [scopeResults, branchResults] = await Promise.all([
      Promise.allSettled(scopeClosings),
      Promise.allSettled(
        pending.map(branch =>
          branch.then(
            value => value.lease.dispose(),
            () => undefined,
          ),
        ),
      ),
    ])
    const errors = [...scopeResults, ...branchResults].flatMap(result =>
      result.status === 'rejected' ? [result.reason] : [],
    )
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'world application cleanup failed')
  }

  async #closeInstanceScope(scope: WorldInstanceScope): Promise<void> {
    try {
      await scope.close()
    } finally {
      this.#instanceScopes.delete(scope)
    }
  }

  get activeBranchCount(): number {
    return this.runtimeRegistry.activeSlotCount
  }

  async #integrityGuard<T>(
    address: WorldAddress,
    source: string,
    operation: (branch: MountedBranch) => T | Promise<T>,
    resumeWriter: boolean | 'ordered' = true,
  ): Promise<T> {
    const branch = await this.#branch(address, resumeWriter)
    try {
      return await operation(branch)
    } catch (error: unknown) {
      if (!(error instanceof WorldError) || error.envelope.category !== 'integrity') throw error
      try {
        branch.store.quarantine.quarantine({ address, error: error.envelope, source })
      } finally {
        await this.release(address)
      }
      throw error
    }
  }

  async #durableReadGuard<T>(address: WorldAddress, source: string, operation: () => T): Promise<T> {
    try {
      return operation()
    } catch (error: unknown) {
      if (!(error instanceof WorldError) || error.envelope.category !== 'integrity') throw error
      const quarantine = new BranchQuarantineService(this.options.worldPath)
      try {
        quarantine.quarantine({ address, error: error.envelope, source })
      } finally {
        quarantine.close()
        await this.release(address)
      }
      throw error
    }
  }

  #projectionRead<T>(address: WorldAddress, correlationId: string, operation: () => T): T {
    try {
      return operation()
    } catch (error: unknown) {
      if (error instanceof WorldError) throw error
      failWorld({
        errorCode: 'PROJECTION_INVARIANT_FAILED',
        category: 'integrity',
        message: `Projection rebuild failed: ${String(error)}`,
        retryable: false,
        correlationId,
        address,
      })
    }
  }

  async #branch(address: WorldAddress, resumeWriter: boolean | 'ordered' = true): Promise<MountedBranch> {
    this.#assertOpen()
    const key = worldAddressKey(address)
    const existing = this.#branches.get(key)
    const slot = existing ?? { pending: this.#mount(address) }
    if (!existing) this.#branches.set(key, slot)
    const branch = await slot.pending.catch(error => {
      if (this.#branches.get(key) === slot) this.#branches.delete(key)
      throw error
    })
    this.#assertOpen()
    if (this.#branches.get(key) !== slot) throw new Error('branch runtime released')
    slot.current = branch
    if (!resumeWriter) {
      if (!existing) branch.kernel.yieldWriter()
      return branch
    }
    // First writable attachment only. Yield/resume is a lease handoff within
    // this generation, including a player submission waiting in logical order.
    if (branch.writable && !branch.store.store.runtimeGuard(address)()) throw new Error('branch runtime expired')
    try {
      if (!branch.writable) {
        branch.kernel.resumeWriter()
        branch.kernel.takeControl()
        branch.writable = true
      }
      if (resumeWriter === true) branch.kernel.resumeWriter()
    } catch (error) {
      await this.release(address)
      throw error
    }
    return branch
  }

  async #mount(address: WorldAddress): Promise<MountedBranch> {
    const manifestStore = new WorldStore(this.options.worldPath)
    const manifest = manifestStore.readManifest(address)
    manifestStore.close()
    if (manifest === undefined) {
      failWorld({
        errorCode: 'MANIFEST_RUNTIME_UNAVAILABLE',
        category: 'integrity',
        message: 'world branch has no active Compiled Manifest',
        retryable: false,
        correlationId: `application:${worldAddressKey(address)}`,
        address,
      })
    }
    const lease = await this.runtimeRegistry.acquire(address, manifest.manifestHash)
    const components = lease.slot.components
    if (
      !(components.kernel instanceof RoundCoordinator) ||
      !(components.store instanceof BranchStoreComponent) ||
      !(components.agents instanceof BranchAgentComponent)
    ) {
      await lease.dispose()
      throw new Error('Branch Component Factory returned an incompatible component set')
    }
    return {
      lease,
      writable: false,
      kernel: components.kernel,
      store: components.store,
      agents: components.agents,
    }
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('WorldApplication is closed')
  }
}
