import type { CharacterId, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { MemoryRequest } from '@perspectra/sdk'
import type { MemoryInstance, SeamProvider } from '@perspectra/sdk'
import { CoreMemoryAdapter, type MemoryBuildOptions, type MemoryContextBudget } from './core-memory.ts'
import { assertCoreEnvironment, coreRunnerGroups, type CoreRunner, type MemoryRunners } from './node/worker-client.ts'

import { CORE_MEMORY_ID } from './node-paths.ts'
import type { EmbeddingTarget } from './node/embedding.ts'
export { CORE_MEMORY_ID } from './node-paths.ts'

/** The play settings Core reads. */
export interface CoreMemorySettings {
  readonly memoryTriggerTokens: number
  readonly memoryCompactTokens: number
  readonly memoryRecentTokens: number
  readonly memoryMaxItems: number
  readonly memoryMaxJsonChars: number
}

type MemoryModel = Parameters<ReturnType<typeof coreRunnerGroups>['runnersFor']>[0]

/** Assembled by the entry that holds the model connections, so no plugin ever sees them. */
export interface CoreProviderOptions {
  readonly embedding?: EmbeddingTarget
  readonly models: {
    readonly default: { readonly memory: MemoryModel }
    readonly characters: Readonly<Record<string, { readonly memory: MemoryModel }>>
  }
  readonly settings: CoreMemorySettings
  readonly run?: CoreRunner
  readonly buildRun?: CoreRunner
  /** Starts the Core runners for one memory model; defaults to a lazy Node worker plus isolated builds. */
  readonly runners?: (environment: NodeJS.ProcessEnv) => MemoryRunners
  readonly buildConcurrency?: Omit<MemoryBuildOptions, 'run'>
  readonly contextBudget?: MemoryContextBudget
}

/** Long-term memory that distills each character's authorized experience through the Node Core. */
export function coreMemoryProvider(options: CoreProviderOptions): SeamProvider<MemoryInstance> {
  // The default runners use Node worker threads; injected runners (tests, studies) bring their own. Check
  // fixed E5 assets while assembling, before any save directory exists.
  if (options.runners === undefined && (options.run === undefined || options.buildRun === undefined))
    assertCoreEnvironment()
  return {
    id: CORE_MEMORY_ID,
    version: '1.0.0',
    identity: { memoryContextBudget: (options.contextBudget ?? null) as WorldJsonObject | null },
    open: async world => {
      const { settings } = options
      const groups = coreRunnerGroups(world.instanceDirectory, options.runners, options.embedding)
      const shared =
        options.run === undefined || options.buildRun === undefined
          ? groups.runnersFor(options.models.default.memory)
          : undefined
      const own =
        options.run === undefined
          ? new Map(Object.entries(options.models.characters).map(([id, role]) => [id, groups.runnersFor(role.memory)]))
          : new Map<string, MemoryRunners>()
      let closing = false
      const adapter = new CoreMemoryAdapter(
        world.world,
        world.instanceDirectory,
        world.address,
        options.run ?? shared!.recall,
        options.contextBudget ?? {
          triggerTokens: settings.memoryTriggerTokens,
          compactTokens: settings.memoryCompactTokens,
          minimumRecentTokens: settings.memoryRecentTokens,
        },
        {
          ...options.buildConcurrency,
          run: options.buildRun ?? shared!.build,
          runFor: actor => own.get(actor),
          worldVersion: world.worldVersion,
          versionValid: () => !closing,
        },
        { maxItems: settings.memoryMaxItems, maxJsonChars: settings.memoryMaxJsonChars },
      )
      return {
        project: async (request, signal) =>
          (await adapter.project(request as unknown as MemoryRequest, signal)) as unknown as typeof request,
        observeContext: (request, promptText) =>
          adapter.observeContext(request as unknown as MemoryRequest, promptText),
        recordDecision: (request, response) => adapter.recordDecision(request as unknown as MemoryRequest, response),
        shortTermAfterSeq: (characterId: CharacterId) => adapter.shortTermAfterSeq(characterId),
        startPending: () => adapter.startPending(),
        cancelBackground: () => adapter.cancelBackground(),
        waitForBackground: () => adapter.waitForBackground(),
        backgroundState: () => adapter.backgroundState(),
        startRefresh: characterIds => adapter.startRefresh(characterIds),
        inspect: (characterId, offset, limit) => adapter.inspectArchive(characterId, offset, limit),
        snapshotAliases: characterIds => adapter.snapshotAliases(characterIds),
        snapshotArchives: characterIds => adapter.snapshotArchives(characterIds),
        restoreArchives: (archives, characterIds) => adapter.restoreArchives(archives, characterIds),
        holdInstallation: () => adapter.holdInstallation(),
        releaseInstallation: () => adapter.releaseInstallation(),
        close: async () => {
          closing = true
          await adapter.close()
          await groups.close()
        },
      }
    },
  }
}
