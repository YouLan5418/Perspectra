import { readStoredBranchIdentity, sqliteFilePath, type StoredBranchIdentity } from '@perspectra/core/store'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { brandId, hashWorldJson, interactionPackageDescription, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { adaptCompiledWorldPack, compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { availableGameplayServices } from '../gameplay/required-services.ts'
import { interactionModuleId } from '../managed/interactions.ts'
import { archivePack, assertPackServices, upgradeOwnedWorldSave, upgradeWorldSave } from './pack-upgrade.ts'
import { RevisionStore } from './revision-store.ts'
import { managedActivation, pendingSaveInitialization } from '../save-preflight.ts'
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

function manifestWithoutPackHash(manifest: WorldJsonObject): string {
  const { specHash: _spec, genesisPlanHash: _genesis, contentPack, ...rest } = manifest
  const normalizedPack =
    contentPack && typeof contentPack === 'object' && !Array.isArray(contentPack)
      ? (() => {
          const { packHash: _hash, ...packRest } = contentPack as WorldJsonObject
          return packRest
        })()
      : contentPack
  return hashWorldJson('world-manifest-without-pack-hash', {
    ...rest,
    ...(normalizedPack === undefined ? {} : { contentPack: normalizedPack }),
  })
}

/** 仅插件配置资产（如 rpg.json 文案/兼容配置）变化且世界本体清单逐字段一致时，自动走兼容 cosmetic 升级。 */
function isPluginConfigOnlyCosmeticChange(
  database: string,
  logicalDirectory: string,
  pack: CompiledWorldPackV5,
  identity: StoredBranchIdentity,
): boolean {
  if (identity.packId !== pack.packId || pack.scripts?.gameplay) return false
  if (!Object.keys(pack.plugins ?? {}).some(id => id !== 'pack-scripts')) return false
  const saved = readPluginSet(logicalDirectory)
  if (!saved?.gameplayData || Object.hasOwn(saved.gameplayData, interactionModuleId)) return false
  const db = new DatabaseSync(sqliteFilePath(database), { readOnly: true })
  try {
    const row = db
      .prepare('SELECT manifest_json FROM world_manifests WHERE manifest_hash=?')
      .get(identity.activeManifestHash) as { manifest_json: string } | undefined
    if (!row) return false
    const active = JSON.parse(row.manifest_json) as WorldJsonObject & {
      playerBindings?: { principalId: string; sessionId: string }[]
    }
    const binding = active.playerBindings?.[0]
    if (!binding) return false
    const candidate = adaptCompiledWorldPack(pack, {
      address: identity.address,
      principalId: binding.principalId,
      sessionId: brandId(binding.sessionId, 'SessionId'),
    })
    return manifestWithoutPackHash(active) === manifestWithoutPackHash(candidate.manifest as unknown as WorldJsonObject)
  } finally {
    db.close()
  }
}

/** Resolve the locked content and check any existing prefix before creating a world scope or writing a save. */
export async function prepareWorld({
  dataDirectory,
  logicalDirectory: ownerDirectory,
  packPath,
  composition,
  capabilities,
  candidate,
  worldId,
  layerPaths,
  revisionStoreDirectory,
  allowPackUpgrade,
}: Pick<
  WorldHostCoreOptions,
  | 'dataDirectory'
  | 'logicalDirectory'
  | 'packPath'
  | 'composition'
  | 'capabilities'
  | 'candidate'
  | 'worldId'
  | 'layerPaths'
  | 'revisionStoreDirectory'
  | 'allowPackUpgrade'
>) {
  if (!composition?.mechanisms.scheduler || !composition.mechanisms.characterLoop)
    throw new TypeError('世界组合必须明确提供 scheduler 和 characterLoop')
  const logicalDirectory = ownerDirectory ?? dataDirectory
  const { mechanisms } = composition
  if (!mechanisms.llm && !composition.modelChannel) throw new TypeError('世界组合必须明确提供模型通道或模型装配器')
  mkdirSync(resolve(dataDirectory), { recursive: true })
  const pack = (await compileWorldPackSource(
    resolve(packPath),
    composition.interactionPackages.map(interactionPackageDescription),
    layerPaths?.length ? { layers: layerPaths } : undefined,
  )) as CompiledWorldPackV5
  assertPackServices(pack, composition)
  const initializing = !candidate && pendingSaveInitialization(dataDirectory, pack.packId)
  const database = resolve(dataDirectory, 'world.sqlite')
  const revisionStore = !candidate && revisionStoreDirectory ? new RevisionStore(revisionStoreDirectory) : undefined
  let activation = pack
  if (initializing !== 'new' && existsSync(database)) {
    const identity = readStoredBranchIdentity(database)
    if (identity.activePackHash !== pack.packHash) {
      if (initializing) throw new Error('初始化中的世界须使用创建时的世界包。')
      const managed = managedActivation(packPath, pack, logicalDirectory, identity)
      if (managed) activation = managed
      else if (
        !candidate &&
        (allowPackUpgrade === true || isPluginConfigOnlyCosmeticChange(database, logicalDirectory, pack, identity))
      ) {
        const options = {
          packPath,
          dataDirectory,
          logicalDirectory,
          composition,
          ...(layerPaths && { layers: layerPaths }),
          ...(capabilities && { capabilities }),
          ...(revisionStore && { revisionStore }),
        }
        if (ownerDirectory) await upgradeOwnedWorldSave(options, pack)
        else await upgradeWorldSave(options)
      }
    }
  }
  let content = loadPackContent(packPath, pack, mechanisms.content, mechanisms.packPlugins, layerPaths)
  // A failed scope registration can already have scheduled cleanup. Share one release with the caller.
  const close = () => {
    const current = content
    content = undefined
    current?.close()
  }
  try {
    const saved = readPluginSet(logicalDirectory)
    const bound = bindSavedPackContent(content, saved)
    const generated = bound && { ...bound, close }
    const modules = PackModules.load(packPath, pack, capabilities, generated?.statusModules, layerPaths)
    const activitySource = loadActivitySource(packPath, pack, generated?.activities, layerPaths)
    const statusSource = loadStatusSource(packPath, pack, modules?.sources, layerPaths)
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
      recovered.manifest.contentPack?.packHash !== activation.packHash
    ) {
      throw new TypeError('日历规则需要创建此存档时锁定的世界包。请选回原包或新建存档。')
    }
    // The pack hash determines the world address. A changed script must not create
    // a second world in an existing save, even for packs without managed gameplay data.
    if (recovered && activation.packHash !== recovered.manifest.contentPack?.packHash)
      throw new TypeError('所选世界包与存档中的世界不一致，请选回原世界包。')
    const binding = recovered?.manifest.playerBindings[0]
    if (recovered && !binding) throw new Error('存档缺少玩家绑定。')
    const compiled = adaptCompiledWorldPack(activation, {
      address: recovered?.manifest.address ?? {
        tenantId: brandId('tenant:web-playtest', 'TenantId'),
        worldId: worldId ?? brandId(`world:web-playtest:${activation.packHash.slice(7, 23)}`, 'WorldId'),
        branchId: brandId('branch:main', 'BranchId'),
      },
      principalId: binding?.principalId ?? 'principal:web-playtest',
      sessionId: binding?.sessionId ?? brandId('session:web-playtest', 'SessionId'),
    })
    if (recovered && compiled.manifestHash !== recovered.manifestHash)
      throw new TypeError('重编世界包与存档中的世界清单不一致，请选回原世界包。')
    const intentEnabled =
      (compiled.manifest as { readonly playerInputPolicy?: { readonly version: string } }).playerInputPolicy
        ?.version === 'player-intent/v1'
    const sources = {
      activitySource,
      statusSource,
      communicationSource: loadCommunicationSource(packPath, pack, layerPaths),
      autonomySource: loadAutonomySource(
        packPath,
        pack,
        generated?.gameplay.flatMap(definition => definition.operations.map(operation => operation.id)) ?? [],
        layerPaths,
      ),
      knowledgeSource: loadKnowledgeSource(packPath, pack, layerPaths),
      pacingSource: loadPacingSource(packPath, pack, layerPaths),
    }
    const archive =
      revisionStore && activation === pack
        ? () => archivePack(revisionStore, packPath, pack, compiled.manifestHash, layerPaths)
        : undefined
    return { archive, pack, compiled, generated, modules, sources, initializing, recovered, intentEnabled, saved }
  } catch (error) {
    close()
    throw error
  }
}
