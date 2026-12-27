import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { brandId, interactionPackageDescription } from '@perspectra/sdk/contracts'
import {
  adaptCompiledWorldPack,
  assertServiceRequirements,
  compileWorldPackSource,
  type CompiledWorldPackV5,
} from '@perspectra/world-pack'
import { availableGameplayServices } from '../gameplay/required-services.ts'
import { pendingSaveInitialization } from '../save-preflight.ts'
import { loadActivitySource } from './activity-source.ts'
import { preflightGameplay } from './gameplay-preflight.ts'
import { loadAutonomySource, loadCommunicationSource } from './gameplay-source.ts'
import { loadKnowledgeSource } from './knowledge-source.ts'
import { loadPacingSource } from './pacing-source.ts'
import { bindSavedPackContent, loadPackContent } from './pack-content.ts'
import { PackModules } from './pack-modules.ts'
import { readPluginSet } from './plugin-set.ts'
import { loadStatusSource } from './status-source.ts'
import type { WorldHostCoreOptions } from './world-runtime.ts'

export type PreparedWorld = Awaited<ReturnType<typeof prepareWorld>>

/** Resolve the locked content and check any existing prefix before creating a world scope or writing a save. */
export async function prepareWorld({
  dataDirectory,
  logicalDirectory = dataDirectory,
  packPath,
  composition,
  capabilities,
  candidate,
}: Pick<
  WorldHostCoreOptions,
  'dataDirectory' | 'logicalDirectory' | 'packPath' | 'composition' | 'capabilities' | 'candidate'
>) {
  if (!composition?.mechanisms.scheduler || !composition.mechanisms.characterLoop)
    throw new TypeError('世界组合必须明确提供 scheduler 和 characterLoop')
  const { mechanisms } = composition
  if (!mechanisms.llm && !composition.modelChannel) throw new TypeError('世界组合必须明确提供模型通道或模型装配器')
  mkdirSync(resolve(dataDirectory), { recursive: true })
  const pack = (await compileWorldPackSource(
    resolve(packPath),
    composition.interactionPackages.map(interactionPackageDescription),
  )) as CompiledWorldPackV5
  // The model channel can be assembled from a transport. Verify its final identity when it opens.
  assertServiceRequirements(
    { services: Object.fromEntries(Object.entries(pack.services ?? {}).filter(([key]) => key !== 'llm')) },
    Object.fromEntries(
      Object.entries(mechanisms).filter(([, value]) => value && typeof value === 'object' && 'id' in value),
    ) as Record<string, { id: string }>,
  )
  let content = loadPackContent(packPath, pack, mechanisms.content, mechanisms.packPlugins)
  // A failed scope registration can already have scheduled cleanup. Share one release with the caller.
  const close = () => {
    const current = content
    content = undefined
    current?.close()
  }
  try {
    const bound = bindSavedPackContent(content, readPluginSet(logicalDirectory))
    const generated = bound && { ...bound, close }
    const modules = PackModules.load(packPath, pack, capabilities, generated?.statusModules)
    const activitySource = loadActivitySource(packPath, pack, generated?.activities)
    const statusSource = loadStatusSource(packPath, pack, modules?.sources)
    const initializing = !candidate && pendingSaveInitialization(dataDirectory, pack.packId)
    const recovered = await preflightGameplay(
      dataDirectory,
      logicalDirectory,
      generated,
      availableGameplayServices(mechanisms),
      { skipHistory: initializing === 'new' },
    )
    if (
      recovered &&
      generated?.worldEvents?.rules.some(rule => rule.crossesPackTime) &&
      recovered.manifest.contentPack?.packHash !== pack.packHash
    ) {
      throw new TypeError('日历规则需要创建此存档时锁定的世界包。请选回原包或新建存档。')
    }
    const compiled = adaptCompiledWorldPack(pack, {
      address: {
        tenantId: brandId('tenant:web-playtest', 'TenantId'),
        worldId: brandId(`world:web-playtest:${pack.packHash.slice(7, 23)}`, 'WorldId'),
        branchId: brandId('branch:main', 'BranchId'),
      },
      principalId: 'principal:web-playtest',
      sessionId: brandId('session:web-playtest', 'SessionId'),
    })
    const intentEnabled =
      (compiled.manifest as { readonly playerInputPolicy?: { readonly version: string } }).playerInputPolicy
        ?.version === 'player-intent/v1'
    const sources = {
      activitySource,
      statusSource,
      communicationSource: loadCommunicationSource(packPath, pack),
      autonomySource: loadAutonomySource(
        packPath,
        pack,
        generated?.gameplay.flatMap(definition => definition.operations.map(operation => operation.id)) ?? [],
      ),
      knowledgeSource: loadKnowledgeSource(packPath, pack),
      pacingSource: loadPacingSource(packPath, pack),
    }
    return { pack, compiled, generated, modules, sources, initializing, recovered, intentEnabled }
  } catch (error) {
    close()
    throw error
  }
}
