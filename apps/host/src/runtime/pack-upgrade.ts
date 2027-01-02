import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { WorldRoundSnapshot } from '@perspectra/core'
import {
  readStoredBranchIdentity,
  sqliteFilePath,
  WorldStore,
  WriterLeaseService,
  type ComponentChange,
  type ManifestUpgradeIssue,
} from '@perspectra/core/store'
import {
  brandId,
  interactionPackageDescription,
  type StatusDefinition,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { assertServiceRequirements, compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { ComponentState } from '../gameplay/component-state.ts'
import { OperationRegistry } from '../gameplay/operation-registry.ts'
import { assertGameplayServices, availableGameplayServices } from '../gameplay/required-services.ts'
import { prepareOperationDeclarations } from './world-gameplay.ts'
import { loadCommunicationSource } from './gameplay-source.ts'
import { StatusState, statusData } from '../gameplay/status-state.ts'
import type { CapabilityCatalog } from '../host-capabilities.ts'
import type { WorldComposition } from '../official-bundle.ts'
import { readActivityDefinition } from '../official-pack-metadata.ts'
import { pendingSaveInitialization, planCompiledUpgrade, readSaveIdentity } from '../save-preflight.ts'
import { assertSettled, currentWorldDirectory, invalidateTailSelection, ownStoryline } from '../tail-storage.ts'
import { loadActivitySource } from './activity-source.ts'
import { assertOwnedData, preflightStatus, validateGameplaySnapshot } from './gameplay-preflight.ts'
import { assertSavedOperationBindings, collectOperationBindings } from './operation-binding-recovery.ts'
import { assertSavedPackContent, bindSavedPackContent, loadPackContent, type PackContent } from './pack-content.ts'
import { PackModules } from './pack-modules.ts'
import { readPluginSet, writePluginSet, type PluginSetRecord } from './plugin-set.ts'
import type { RevisionStore } from './revision-store.ts'
import { loadStatusSource } from './status-source.ts'

export interface PackUpgradeOptions {
  readonly packPath: string
  readonly dataDirectory: string
  readonly logicalDirectory?: string
  readonly composition: WorldComposition
  readonly layers?: readonly string[]
  readonly capabilities?: CapabilityCatalog
}
export interface UpgradeWorldSaveOptions extends PackUpgradeOptions {
  readonly previousPackPath?: string
  readonly revisionStore?: RevisionStore
}

export function assertPackServices(pack: CompiledWorldPackV5, { mechanisms }: WorldComposition) {
  // The model channel can be assembled from a transport. Verify its final identity when it opens.
  assertServiceRequirements(
    { services: Object.fromEntries(Object.entries(pack.services ?? {}).filter(([key]) => key !== 'llm')) },
    Object.fromEntries(
      Object.entries(mechanisms).filter(([, value]) => value && typeof value === 'object' && 'id' in value),
    ) as Record<string, { id: string }>,
  )
}

function selectedDirectory(options: PackUpgradeOptions) {
  const { logicalDirectory, dataDirectory } = options
  if (!logicalDirectory || resolve(logicalDirectory) === resolve(dataDirectory))
    return currentWorldDirectory(dataDirectory)
  const directory = resolve(dataDirectory)
  if (existsSync(join(logicalDirectory, 'current-world.json')) && directory !== currentWorldDirectory(logicalDirectory))
    throw new Error('所选存档目录与当前故事线不一致。')
  return directory
}

function readPlan(directory: string, pack: CompiledWorldPackV5) {
  if (pendingSaveInitialization(directory, pack.packId)) throw new Error('初始化中的世界须使用创建时的世界包。')
  const db = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  try {
    db.exec('BEGIN')
    const identity = readSaveIdentity(db)
    return { identity, ...planCompiledUpgrade(db, identity, pack) }
  } finally {
    db.close()
  }
}

function validateComponents(snapshot: WorldRoundSnapshot, content: PackContent | undefined) {
  const owners = new Map(
    (content?.gameplay ?? []).map(module => [module.id, new ComponentState(module.components ?? [])]),
  )
  const locationIds = new Set<string>(snapshot.manifest.locations.map(row => row.locationId))
  const entities = new Map<string, { readonly templateId?: string }>()
  for (const event of snapshot.events) {
    if (event.eventType === 'entity.upsert' || event.eventType === 'entity.created') {
      const entity = event.data as { entityId: string; templateId?: string }
      entities.set(entity.entityId, entity)
    }
    if (event.eventType !== 'component.updated') continue
    const { source, changes } = event.data as { source: { moduleId: string }; changes: ComponentChange[] }
    const owner = owners.get(source.moduleId)
    if (!owner) throw new Error('不能删除已有组件的玩法模块 ' + source.moduleId)
    // Validate historical writes at their original target, even if the object was subsequently removed.
    owner.validateEvent([], { changes }, [], { locationIds, object: id => entities.get(id) })
  }
}

function validateHistory(snapshot: WorldRoundSnapshot, statuses: readonly StatusDefinition[], activities: Set<string>) {
  const declarations = new Map(statuses.map(row => [row.key, row]))
  const existing = new Map<string, Set<string | null>>()
  for (const event of snapshot.events) {
    if (event.eventType === 'activity.updated') {
      const key = String((event.data as WorldJsonObject).activityKey ?? 'default')
      if (!activities.has(key)) throw new Error('不能删除已有活动 ' + key)
    }
    if (event.eventType !== 'status.updated') continue
    for (const { holderId, key, value } of statusData(event).changes) {
      const declaration = declarations.get(key)
      const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
      if (
        !declaration ||
        declaration.owner !== (holderId === null ? 'public' : 'character') ||
        declaration.type !== type
      )
        throw new Error('不能删除已有状态或更改其归属与类型 ' + key)
      const holders = existing.get(key) ?? new Set<string | null>()
      holders.add(holderId)
      existing.set(key, holders)
    }
  }
  return existing
}

async function inspectGameplay(
  options: PackUpgradeOptions,
  directory: string,
  pack: CompiledWorldPackV5,
  { compiled, plan, snapshot }: ReturnType<typeof readPlan>,
  content: PackContent | undefined,
) {
  const { composition, packPath } = options
  const { mechanisms } = composition
  const saved = readPluginSet(options.logicalDirectory ?? options.dataDirectory)
  if (!saved) throw new Error('已有世界缺少 plugin-set.json 插件数据兼容记录。')
  assertSavedPackContent(saved, content?.compatibility ?? {})
  assertOwnedData(snapshot, saved, content)
  const services = availableGameplayServices(mechanisms)
  const definitions = content?.gameplay ?? []
  for (const module of definitions) assertGameplayServices(module, services)
  const modules = PackModules.load(packPath, pack, options.capabilities, content?.statusModules, options.layers)
  const source = loadStatusSource(packPath, pack, modules?.sources, options.layers)
  const activitySource = loadActivitySource(packPath, pack, content?.activities, options.layers)
  if (activitySource && !mechanisms.activities) throw new Error('世界声明的 activities 需要对应机制')
  const communication = loadCommunicationSource(packPath, pack, options.layers)
  if (communication && !mechanisms.communication) throw new Error('世界声明的 communication 需要对应机制')
  const activities =
    activitySource?.entries.map(entry =>
      'activity' in entry
        ? {
            key: entry.key,
            definition: entry.activity.definition,
            ...(entry.activity.phases && { phases: entry.activity.phases }),
          }
        : { key: entry.key, definition: readActivityDefinition(entry) },
    ) ?? []
  const bindings = collectOperationBindings(definitions, activities)
  assertSavedOperationBindings(saved.operationBindings, bindings)
  const { manifest, manifestHash } = compiled
  validateComponents(snapshot, content)
  const characterIds = manifest.characters.map(row => row.characterId)
  const locationIds = manifest.locations.map(row => row.locationId)
  const additionalInitialEvents: WorldEventDraft[] = []
  const candidate = (): WorldRoundSnapshot => {
    const drafts = [...plan.initialEvents, ...additionalInitialEvents]
    const tick = snapshot.head.tick + 1
    const headSeq = snapshot.head.headSeq + 1
    return {
      ...snapshot,
      manifest,
      manifestHash,
      head: { ...snapshot.head, tick, headSeq: headSeq + drafts.length },
      events: [
        ...snapshot.events,
        ...drafts.map((event, i) => ({ ...event, seq: headSeq + i + 1, tick })),
      ] as WorldRoundSnapshot['events'],
    }
  }
  const prepare = (legacy?: StatusState, initialize?: () => unknown) => {
    const operations = new OperationRegistry(manifest)
    try {
      prepareOperationDeclarations(
        operations,
        pack,
        content,
        legacy,
        manifest.playerBindings[0]!.characterId,
        !!communication,
        activitySource,
        activities,
      )
      operations.preflightBindings(bindings, definitions)
    } finally {
      operations.dispose()
    }
    const native = definitions.flatMap(def => def.states ?? [])
    const keys = new Set([
      ...activities.map(row => row.key),
      ...definitions.flatMap(def => def.activities?.map(row => row.key) ?? []),
    ])
    const existing = validateHistory(snapshot, [...native, ...(legacy?.statuses ?? [])], keys)
    // Filter changes and their evidence together. Never replay defaults or grant new knowledge for old slots.
    const fill = (state: StatusState, initial: () => unknown) => {
      const missing = (row: { key: string; holderId: string | null }) => !existing.get(row.key)?.has(row.holderId)
      if (
        state.statuses.some(({ key, owner }) =>
          (owner === 'public' ? [null] : characterIds).some(holderId => missing({ key, holderId })),
        )
      ) {
        const draft = state.initialEvent(initial())
        const data = statusData(draft)
        const changes = data.changes.filter(missing)
        const reveals = data.reveals.filter(missing)
        for (const { key, holderId } of changes) {
          const holders = existing.get(key) ?? new Set<string | null>()
          holders.add(holderId)
          existing.set(key, holders)
        }
        additionalInitialEvents.push({ ...draft, data: { ...data, changes, reveals } as unknown as WorldJsonObject })
      }
    }
    for (const module of definitions) {
      if (!module.states?.length) continue
      const state = new StatusState(
        { statuses: module.states, operations: module.statusPolicy?.operations ?? [] },
        characterIds,
        manifest.entities,
        locationIds,
      )
      fill(state, () =>
        module.initializeState!({
          playerId: manifest.playerBindings[0]!.characterId,
          characterIds,
          config: structuredClone(content!.configs.get(module) ?? {}),
        }),
      )
    }
    if (legacy && initialize) {
      fill(legacy, initialize)
      legacy.validateSnapshot(candidate().events)
    }
  }
  if (source) await preflightStatus(candidate(), source, mechanisms.status, directory, prepare)
  else prepare()
  await validateGameplaySnapshot(candidate(), content, services)
  const { operationBindings: _oldBindings, gameplayData: _oldData, ...metadata } = saved
  // Reading a supported dataVersion never proves that a plugin migrated its old values.
  const bound = bindSavedPackContent(content, saved)
  const pluginSet: PluginSetRecord = {
    ...metadata,
    ...(bindings.length && { operationBindings: bindings }),
    ...(bound && { gameplayData: bound.gameplayData }),
  }
  return { additionalInitialEvents, pluginSet }
}

function compile(packPath: string, composition: WorldComposition, layers?: readonly string[]) {
  return compileWorldPackSource(
    resolve(packPath),
    composition.interactionPackages.map(interactionPackageDescription),
    layers ? { layers } : undefined,
  )
}

async function inspect(options: PackUpgradeOptions, pack: CompiledWorldPackV5) {
  const directory = selectedDirectory(options)
  const current = readPlan(directory, pack)
  const { identity, compiled, plan } = current
  const gameplayIssues: ManifestUpgradeIssue[] = []
  let content: PackContent | undefined
  let candidate: Awaited<ReturnType<typeof inspectGameplay>> | undefined
  try {
    assertPackServices(pack, options.composition)
    const { mechanisms } = options.composition
    content = loadPackContent(options.packPath, pack, mechanisms.content, mechanisms.packPlugins, options.layers)
    candidate = await inspectGameplay(options, directory, pack, current, content)
  } catch (error) {
    gameplayIssues.push({
      code: 'GAMEPLAY_INCOMPATIBLE',
      path: 'gameplay',
      message: error instanceof Error ? error.message : String(error),
    })
  } finally {
    content?.close()
  }
  const issues = [...plan.issues, ...gameplayIssues]
  return {
    report: { identity, pack, compiled, plan, compatible: !issues.length, issues, gameplayIssues },
    candidate,
    directory,
  }
}

export async function inspectPackUpgrade(options: PackUpgradeOptions) {
  return (await inspect(options, await compile(options.packPath, options.composition, options.layers))).report
}

export async function archivePack(
  store: RevisionStore,
  packPath: string,
  pack: CompiledWorldPackV5,
  manifestHash: string,
  layers?: readonly string[],
) {
  if (store.has(pack.packHash)) return
  const extraFiles: Record<string, Buffer> = {}
  // Keep ordered source trees separate. Layers can use the same source filenames as the base.
  for (const [index, root] of (layers ?? []).entries()) {
    const collect = (path: string, prefix: string) => {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const file = join(path, entry.name)
        if (entry.isDirectory()) collect(file, prefix + entry.name + '/')
        else if (entry.isFile()) extraFiles[prefix + entry.name] = readFileSync(file)
      }
    }
    collect(root, '.layers/' + index + '/')
  }
  await store.storePack(packPath, { ...pack, manifestHash, extraFiles })
}

export async function upgradeWorldSave(options: UpgradeWorldSaveOptions) {
  const root = options.logicalDirectory ?? options.dataDirectory
  if (!existsSync(join(selectedDirectory(options), 'world.sqlite'))) throw new Error('未找到可升级的存档。')
  const release = ownStoryline(root)
  try {
    return await upgradeOwnedWorldSave(options)
  } finally {
    release()
  }
}

/** TailRoundRuntime already owns the logical storyline throughout an automatic cold open. */
export async function upgradeOwnedWorldSave(options: UpgradeWorldSaveOptions, selected?: CompiledWorldPackV5) {
  const root = options.logicalDirectory ?? options.dataDirectory
  const selectedPath = selectedDirectory(options)
  const before = readStoredBranchIdentity(join(selectedPath, 'world.sqlite'))
  const unsettled = '世界尚未静止，请完成当前输入与角色反应后再升级。'
  assertSettled(selectedPath, before.address, unsettled)
  const pack = selected ?? (await compile(options.packPath, options.composition, options.layers))
  const { report, candidate, directory } = await inspect(options, pack)
  const { identity, compiled, plan, issues } = report
  if (selectedPath !== directory || identity.activeManifestHash !== before.activeManifestHash)
    throw new Error('升级期间当前存档已改变，请重新检查。')
  if (identity.packId !== pack.packId) throw new Error('所选世界包与存档中的世界不一致；不同世界包不能升级同一存档。')
  if (!report.compatible || !candidate)
    throw new Error('世界包升级不兼容，' + issues[0]!.path + ' ' + issues[0]!.message)
  if (plan.kind === 'unchanged') throw new Error('所选世界包已是当前生效修订，无需升级。')
  const { revisionStore, previousPackPath } = options
  if (revisionStore) {
    if (previousPackPath && !revisionStore.has(identity.activePackHash)) {
      const previous = await compile(previousPackPath, options.composition)
      if (previous.packHash !== identity.activePackHash) throw new Error('原世界包与存档当前修订不一致。')
      await archivePack(revisionStore, previousPackPath, previous, identity.activeManifestHash)
    }
    await archivePack(revisionStore, options.packPath, pack, compiled.manifestHash, options.layers)
  }
  const { additionalInitialEvents, pluginSet } = candidate
  assertSettled(directory, identity.address, unsettled)
  const { headSeq, tick, upgradeKind, revisionId } = commitUpgrade(
    join(directory, 'world.sqlite'),
    report,
    additionalInitialEvents,
  )
  const invalidatedTail = invalidateTailSelection(root)
  writePluginSet(root, pluginSet)
  return {
    upgraded: true as const,
    fromPackHash: identity.activePackHash,
    toPackHash: pack.packHash,
    fromManifestHash: identity.activeManifestHash,
    toManifestHash: compiled.manifestHash,
    revisionId,
    upgradeKind,
    headSeq,
    tick,
    invalidatedTail,
  }
}

function commitUpgrade(
  path: string,
  { identity, compiled, pack }: Awaited<ReturnType<typeof inspectPackUpgrade>>,
  additionalInitialEvents: readonly WorldEventDraft[],
) {
  const leases = new WriterLeaseService(path)
  try {
    const lease = leases.acquire(identity.address, 'pack-upgrade:' + randomUUID())
    try {
      const store = new WorldStore(path)
      try {
        return store.upgradeBranchManifest({
          address: identity.address,
          writerFencingToken: lease.fencingToken,
          expectedHeadSeq: identity.headSeq,
          expectedTick: identity.tick,
          fromManifestHash: identity.activeManifestHash,
          toManifest: compiled.manifest,
          toManifestHash: compiled.manifestHash,
          transactionId: brandId('pack-upgrade:' + randomUUID(), 'TransactionId'),
          roundId: brandId('pack-upgrade:' + randomUUID(), 'InteractionRoundId'),
          correlationId: 'host:pack-upgrade',
          ...(pack.composedLayers?.length && { layers: pack.composedLayers }),
          ...(additionalInitialEvents.length && { additionalInitialEvents }),
        })
      } finally {
        store.close()
      }
    } finally {
      leases.release(identity.address, lease.ownerId, lease.fencingToken)
    }
  } finally {
    leases.close()
  }
}
