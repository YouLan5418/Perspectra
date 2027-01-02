import { bindDebugView, type PluginDebugView } from '../plugin-views.ts'
import { officialPackPlugins, openPackScript, assertScriptIdentity } from '../official-pack-metadata.ts'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { gameplayFile, interactionModuleId } from '../managed/interactions.ts'
import { defaultStatus, statusFile } from '../managed/rule-declarations.ts'
import { previousInteractionSource } from './managed-state-recovery.ts'
import { canonicalizeWorldJson, type WorldJsonValue } from '@perspectra/sdk/contracts'
import {
  parseEventBook,
  type EventBook,
  resolveSupportedDataVersions,
  type ContentGenerator,
  type GeneratedActivity,
  type GeneratedStatusModule,
  type RulesInstance,
  type SeamProvider,
  type StatusModuleSource,
  type ContentGameplay,
} from '@perspectra/sdk'
import {
  verifyCompiledWorldPackV5,
  packContentFacts,
  generatePackContent,
  validatePackComposition,
  type PackPluginDescriptor,
  type CompiledWorldPackV5,
} from '@perspectra/world-pack'
import { lockedPackAsset } from './pack-modules.ts'
import type {
  PluginSetRecord,
  SavedPluginDataActivity,
  SavedPluginDataRecord,
  SavedPluginDataState,
} from './plugin-set.ts'

export interface LoadedPluginDataCompatibility {
  readonly record: SavedPluginDataRecord
  readonly supportedDataVersions: readonly number[]
  readonly previousManagedRecord?: () => PreviousManagedPack | undefined
}

/** 玩法插件为当前包构造的原生状态模块、原生活动、规则层与持久数据兼容声明。 */
export interface PackContent {
  readonly responders?: Readonly<Record<string, readonly string[]>>
  readonly worldEvents?: EventBook
  readonly worldEventGenerator?: string
  readonly scriptDefinitions: ReadonlySet<ContentGameplay>
  readonly debugViews: PluginDebugView[]
  /** A gameplay definition can have a different id from the generator that contributed it. */
  readonly gameplayGenerators: ReadonlyMap<ContentGameplay, string>
  readonly configs: ReadonlyMap<ContentGameplay, import('@perspectra/sdk/contracts').WorldJsonObject>
  close(): void
  readonly gameplay: readonly ContentGameplay[]
  /** 每个状态模块标记来源插件 id，用于重名诊断。 */
  readonly statusModules: readonly (GeneratedStatusModule & { readonly generator: string })[]
  /** 每个活动标记来源插件 id，用于重名诊断。 */
  readonly activities: readonly (GeneratedActivity & { readonly generator: string })[]
  /** 按插件顺序排列的规则层。 */
  readonly rules: readonly SeamProvider<RulesInstance>[]
  /** 按插件 id 记录的持久数据兼容声明与当前元信息。 */
  readonly compatibility: Readonly<Record<string, LoadedPluginDataCompatibility>>
  /** Only for serializing an exact pre-link save. Runtime queries must keep using the active declarations. */
  readonly savedGameplayData?: Readonly<Record<string, SavedPluginDataRecord>>
  /** Active ownership metadata and ordinary save records. */
  readonly gameplayData: Readonly<Record<string, SavedPluginDataRecord>>
  /** 按插件 id 汇总的配置与实现标识摘要，供诊断与尾部重生成候选比较使用。 */
  readonly hashes: Readonly<Record<string, string>>
}

// An official generator can expose the same hooks in both APIs. Store one declaration for
// identical mirrors, plus every product found only in one API. Conflicting contracts are ambiguous.
function productIndex<T extends { readonly key: string }>(
  id: string,
  products: readonly T[],
  same: (a: T, b: T) => boolean,
): T[] {
  const keys = new Map<string, T>()
  for (const product of products) {
    const first = keys.get(product.key)
    if (!first) keys.set(product.key, product)
    else if (!same(first, product)) throw new TypeError(`${id} 插件生成的 ${product.key} 存在不兼容的持久数据声明`)
  }
  return [...keys.values()]
}

function samePhases(a: SavedPluginDataActivity, b: SavedPluginDataActivity) {
  const left = new Set(a.phases),
    right = new Set(b.phases)
  return left.size === right.size && [...left].every(phase => right.has(phase))
}

function scriptIdentity(source: string) {
  return `sha256:${createHash('sha256').update(source).digest('hex')}` as const
}

function dataRecord(
  generator: Pick<ContentGenerator, 'id' | 'version' | 'identity' | 'dataVersion'>,
  config: unknown,
  statuses: readonly SavedPluginDataState[],
  activityRecords: readonly SavedPluginDataActivity[],
): SavedPluginDataRecord {
  const digest =
    'sha256:' +
    createHash('sha256')
      .update(
        canonicalizeWorldJson({
          plugin: {
            id: generator.id,
            version: generator.version,
            ...(generator.identity === undefined ? {} : { identity: generator.identity }),
          },
          dataVersion: generator.dataVersion,
          config: config as WorldJsonValue,
          statuses: statuses as unknown as WorldJsonValue,
          activities: activityRecords as unknown as WorldJsonValue,
        }),
      )
      .digest('hex')

  return {
    pluginVersion: generator.version,
    dataVersion: generator.dataVersion,
    statuses,
    activities: activityRecords,
    digest,
  }
}

interface PreviousManagedPack {
  readonly record: SavedPluginDataRecord
  readonly assets: CompiledWorldPackV5['assets']
  readonly emptyAdapter: boolean
}

/** Only selected, hash-checked assets can prove a change of representation. No plugins run here. */
function previousReader(packPath: string, pack: CompiledWorldPackV5) {
  const selected = pack.scripts?.gameplay
  if (
    !selected ||
    selected.entry !== gameplayFile ||
    Object.keys(selected.config ?? {}).length ||
    !pack.plugins?.['pack-scripts'] ||
    !pack.assets.some(asset => asset.path === statusFile)
  )
    return
  let evaluated = false
  let old: PreviousManagedPack | undefined
  return () => {
    if (!evaluated) {
      const prior = previousInteractionSource(
        lockedPackAsset(packPath, pack, selected.entry),
        lockedPackAsset(packPath, pack, statusFile),
        selected.responders,
      )
      if (prior) {
        const generator = {
          id: interactionModuleId,
          version: '1',
          dataVersion: 1,
          identity: scriptIdentity(prior.source),
        }
        old = {
          record: dataRecord(generator, {}, prior.statuses, []),
          emptyAdapter: prior.rules === defaultStatus,
          assets: pack.assets.map(asset => {
            const source =
              asset.path === gameplayFile ? prior.source : asset.path === statusFile ? prior.rules : undefined
            return source === undefined
              ? asset
              : { ...asset, contentHash: scriptIdentity(source), size: Buffer.byteLength(source) }
          }),
        }
      }
      evaluated = true
    }
    return old
  }
}

// A v1 draft with no remaining rule-owned states might never have emitted a status asset.
// Enumerate only the exact compiler layouts. The original envelope digest decides which one existed.
function* priorEnvelopes(pack: CompiledWorldPackV5, prior: PreviousManagedPack) {
  yield { ...pack, assets: prior.assets }
  if (!prior.emptyAdapter) return
  const assets = prior.assets.filter(asset => asset.path !== statusFile)
  yield { ...pack, assets }
  const { plugins, ...rest } = pack
  if (!plugins?.['pack-scripts'] || Object.keys(plugins['pack-scripts']).length) return
  // Other pack scripts may have required the selection even before the added adapter.
  if (
    assets.some(
      ({ path }) => path === 'plugins.json' || path === 'scripts/activity.js' || path.startsWith('scripts/activities/'),
    )
  )
    return
  const { 'pack-scripts': _adapter, ...others } = plugins
  yield { ...rest, assets, plugins: others }
  if (!Object.keys(others).length) yield { ...rest, assets }
}

/** Verify the entire original envelope. Never apply the saved hash to the loaded scripts or skip Genesis. */
export function previousActivationPack(
  packPath: string,
  pack: CompiledWorldPackV5,
  saved: PluginSetRecord | undefined,
  hash: string | undefined,
  read = previousReader(packPath, pack),
) {
  const before = saved?.gameplayData?.[interactionModuleId]
  if (before && hash) {
    const prior = read?.()
    if (prior && isDeepStrictEqual(prior.record, before)) {
      let cause: unknown
      for (const candidate of priorEnvelopes(pack, prior)) {
        try {
          return verifyCompiledWorldPackV5({ ...candidate, packHash: hash })
        } catch (error) {
          cause ??= error
        }
      }
      throw new TypeError('所选世界包与存档中的世界不一致，请选回原世界包。', { cause })
    }
  }
  throw new TypeError('所选世界包与存档中的世界不一致，请选回原世界包。')
}

/** 解析包内声明的玩法配置文件，构造原生状态、活动和规则层，并生成持久数据兼容声明与摘要。 */
export function loadPackContent(
  packPath: string,
  pack: CompiledWorldPackV5,
  generators: readonly ContentGenerator[] = [],
  installed: readonly PackPluginDescriptor[] = [],
  layerPaths?: readonly string[],
): PackContent | undefined {
  const catalog = new Map<string, PackPluginDescriptor>(
    officialPackPlugins.filter(plugin => !('generate' in plugin)).map(plugin => [plugin.id, plugin]),
  )
  for (const plugin of [...installed, ...generators]) catalog.set(plugin.id, plugin)
  validatePackComposition(pack, [...catalog.values()], file => lockedPackAsset(packPath, pack, file, layerPaths))
  const results = generatePackContent(pack, generators, file => lockedPackAsset(packPath, pack, file, layerPaths))
  return assembleGeneratedContent(packPath, pack, results, layerPaths)
}

/** Authoring may already have validated this exact compiled asset snapshot and generated its products.
 * The script VM belongs to this projection and is never shared with another request. */
export function assembleGeneratedContent(
  packPath: string,
  pack: CompiledWorldPackV5,
  generated: ReturnType<typeof generatePackContent<ContentGenerator>>,
  layerPaths?: readonly string[],
): PackContent | undefined {
  const results = [...generated]
  if (!pack.scripts?.gameplay) return collectPackContent(packPath, pack, results, undefined, layerPaths)
  const { entry, config = {} } = pack.scripts.gameplay
  const source = lockedPackAsset(packPath, pack, entry, layerPaths)
  const script = openPackScript(source, config, pack)
  try {
    const definition = script.definition
    assertScriptIdentity(definition.id, results)
    results.push({
      generator: {
        id: definition.id,
        version: definition.version,
        configFile: entry,
        dataVersion: definition.dataVersion,
        ...(definition.supportedDataVersions ? { supportedDataVersions: definition.supportedDataVersions } : {}),
        identity: scriptIdentity(source),
        generate: () => ({ gameplay: [definition] }),
      },
      config,
      generated: { gameplay: [definition] },
    })
    return collectPackContent(packPath, pack, results, script, layerPaths)
  } catch (error) {
    script.close()
    throw error
  }
}

function collectPackContent(
  packPath: string,
  pack: CompiledWorldPackV5,
  results: ReturnType<typeof generatePackContent<ContentGenerator>>,
  script?: ReturnType<typeof openPackScript>,
  layerPaths?: readonly string[],
): PackContent | undefined {
  if (!results.length) return undefined
  const scriptDefinitions = new Set<ContentGameplay>(script ? [script.definition] : [])
  const debugViews: PluginDebugView[] = []
  const gameplayGenerators = new Map<ContentGameplay, string>()
  const configs = new Map<ContentGameplay, import('@perspectra/sdk/contracts').WorldJsonObject>()
  const statusModules: (GeneratedStatusModule & { generator: string })[] = []
  const activities: (GeneratedActivity & { generator: string })[] = []
  const rules: SeamProvider<RulesInstance>[] = []
  const gameplay: ContentGameplay[] = []
  const compatibility: Record<string, LoadedPluginDataCompatibility> = {}
  const gameplayData: Record<string, SavedPluginDataRecord> = {}
  const hashes: Record<string, string> = {}
  const moduleBy = new Map<string, string>(),
    activityBy = new Map<string, string>()

  let worldEvents: EventBook | undefined, worldEventGenerator: string | undefined
  for (const { generator, config, generated } of results) {
    if (generated.worldEventRules !== undefined) {
      if (worldEvents || (pack.plugins?.[generator.id]?.config ?? generator.configFile) !== 'world-events.json')
        throw new TypeError('world-events requires one selected producer for world-events.json')
      const book = parseEventBook(
        JSON.parse(lockedPackAsset(packPath, pack, 'world-events.json', layerPaths)),
        packContentFacts(pack),
      )
      if (!Array.isArray(generated.worldEventRules) || generated.worldEventRules.length > book.rules.length)
        throw new TypeError('world-events: invalid candidate rule IDs')
      const ids = new Set(generated.worldEventRules)
      if ([...ids].some(id => !book.rules.some(rule => rule.id === id)))
        throw new TypeError('undeclared world event rule')
      worldEventGenerator = generator.id
      worldEvents = {
        rules: book.rules.filter(rule => ids.has(rule.id)),
        grants: book.grants.filter(grant => Object.hasOwn(pack.plugins ?? {}, grant.plugin)),
      }
    }
    gameplay.push(...(generated.gameplay ?? []))
    for (const definition of generated.gameplay ?? [])
      if (!configs.has(definition)) {
        gameplayGenerators.set(definition, generator.id)
        configs.set(
          definition,
          generated.gameplayConfig ?? (config as import('@perspectra/sdk/contracts').WorldJsonObject),
        )
      }
    const supportedDataVersions = resolveSupportedDataVersions(generator, generator.id)
    const modules = generated.statusModules ?? [],
      made = generated.activities ?? []
    for (const module of modules) {
      const other = moduleBy.get(module.declaration.id)
      if (other !== undefined)
        throw new TypeError(`${generator.id} 插件生成的模块 ${module.declaration.id} 与 ${other} 插件生成的重名`)
      moduleBy.set(module.declaration.id, generator.id)
      statusModules.push({ ...module, generator: generator.id })
    }
    for (const activity of made) {
      const other = activityBy.get(activity.key)
      if (other !== undefined)
        throw new TypeError(`${generator.id} 插件生成的活动 ${activity.key} 与 ${other} 插件生成的重名`)
      activityBy.set(activity.key, generator.id)
      activities.push({ ...activity, generator: generator.id })
    }
    if (generated.rules) rules.push(generated.rules)

    const statuses = productIndex<SavedPluginDataState>(
      generator.id,
      [
        ...(generated.gameplay ?? []).flatMap(def =>
          (def.states ?? []).map(({ key, type, owner }) => ({ key, type, owner })),
        ),
        ...modules.flatMap(entry =>
          entry.module.definition.statuses.map(status => ({
            key: String(status.key),
            type: String(status.type),
            owner: String(status.owner),
          })),
        ),
      ],
      (left, right) => left.type === right.type && left.owner === right.owner,
    )
    if (!script || !generated.gameplay?.includes(script.definition)) {
      const descriptor = officialPackPlugins.find(p => p.id === generator.id) ?? generator
      const debug = bindDebugView(descriptor, statuses)
      if (debug) debugViews.push(debug)
    }
    const activityRecords = productIndex<SavedPluginDataActivity>(
      generator.id,
      [
        ...(generated.gameplay ?? []).flatMap(def =>
          (def.activities ?? []).map(activity => ({
            key: activity.key,
            ...(activity.behavior?.phases ? { phases: [...activity.behavior.phases] } : {}),
          })),
        ),
        ...made.map(entry => ({
          key: entry.key,
          ...(entry.activity.phases ? { phases: [...entry.activity.phases] } : {}),
        })),
      ],
      samePhases,
    )

    const record = dataRecord(generator, config, statuses, activityRecords)
    const previousManagedRecord =
      script &&
      generated.gameplay?.includes(script.definition) &&
      script.definition.stateReferences?.length &&
      generator.id === interactionModuleId &&
      generator.version === '1' &&
      generator.dataVersion === 1
        ? previousReader(packPath, pack)
        : undefined
    compatibility[generator.id] = {
      record,
      supportedDataVersions,
      ...(previousManagedRecord ? { previousManagedRecord } : {}),
    }
    gameplayData[generator.id] = record
    hashes[generator.id] = record.digest
  }
  return {
    ...(worldEvents && worldEventGenerator ? { worldEvents, worldEventGenerator } : {}),
    gameplay,
    statusModules,
    activities,
    rules,
    compatibility,
    gameplayData,
    hashes,
    ...(pack.scripts?.gameplay.responders && { responders: pack.scripts.gameplay.responders }),
    scriptDefinitions,
    gameplayGenerators,
    debugViews,
    configs,
    close: () => script?.close(),
  }
}

/** 将玩法插件构造的原生状态模块转为状态机制输入（供分享预检等不经 PackModules 的调用方使用）。 */
export function generatedStatusModuleSources(content: PackContent): StatusModuleSource[] {
  return content.statusModules.map(({ declaration, module }) => ({
    id: declaration.id,
    module,
    characters: [...declaration.characters],
    unavailableCapabilities: [],
  }))
}

/**
 * 普通读档与分享节点导入预检的持久数据兼容检查：
 * 校验插件存在、supportedDataVersions 覆盖、持久状态键与归属／类型一致、活动标识与阶段覆盖；
 * 文案、标签与兼容逻辑或数值修复不会仅因摘要变化导致存档失效。
 */
export function assertSavedPackContent(
  saved: Pick<PluginSetRecord, 'gameplayData' | 'generatedContent'> | undefined,
  current: Readonly<Record<string, LoadedPluginDataCompatibility>>,
): void {
  checkSavedRecords(saved, current)
}

function checkSavedRecords(
  saved: Pick<PluginSetRecord, 'gameplayData' | 'generatedContent'> | undefined,
  current: Readonly<Record<string, LoadedPluginDataCompatibility>>,
) {
  const retained: Record<string, SavedPluginDataRecord> = {}
  if (saved?.generatedContent && Object.keys(saved.generatedContent).length > 0 && !saved.gameplayData) {
    throw new Error(
      '存档记录使用旧版生成脚本摘要（generatedContent），缺少插件数据兼容版本声明；当前版本不自动迁移旧实验存档',
    )
  }
  for (const [id, before] of Object.entries(saved?.gameplayData ?? {})) {
    const after = Object.hasOwn(current, id) ? current[id] : undefined
    if (!after) {
      throw new Error(
        `${id} 插件未启用或当前包不再声明其配置，无法打开依赖该插件数据（dataVersion ${before.dataVersion}）的存档`,
      )
    }
    if (!after.supportedDataVersions.includes(before.dataVersion)) {
      throw new Error(
        `${id} 插件的数据版本与存档不兼容（存档 dataVersion ${before.dataVersion}，当前支持 ${after.supportedDataVersions.join(', ')}）`,
      )
    }
    for (const savedStatus of before.statuses) {
      const nowStatus = after.record.statuses.find(item => item.key === savedStatus.key)
      if (!nowStatus) {
        // This comparison includes the complete v1 declaration, script digest, config and order.
        // A same-named world key, a hand-edited script or even another v1 source is insufficient.
        const previous = after.previousManagedRecord?.()
        if (!previous || !isDeepStrictEqual(previous.record, before))
          throw new Error(`${id} 插件缺少存档所需的状态标识 ${savedStatus.key}`)
        retained[id] = before
        break
      }
      if (nowStatus.type !== savedStatus.type || nowStatus.owner !== savedStatus.owner) {
        throw new Error(
          `${id} 插件的状态 ${savedStatus.key} 含义与存档不兼容（存档 ${savedStatus.owner}/${savedStatus.type}，当前 ${nowStatus.owner}/${nowStatus.type}）`,
        )
      }
    }
    for (const savedActivity of before.activities) {
      const nowActivity = after.record.activities.find(item => item.key === savedActivity.key)
      if (!nowActivity) throw new Error(`${id} 插件缺少存档所需的活动标识 ${savedActivity.key}`)
      if (savedActivity.phases?.length) {
        const nowPhases = nowActivity.phases ?? []
        const missingPhase = savedActivity.phases.find(phase => !nowPhases.includes(phase))
        if (missingPhase !== undefined) {
          throw new Error(`${id} 插件的活动 ${savedActivity.key} 缺少存档所需的阶段标识 ${missingPhase}`)
        }
      }
    }
  }
  return retained
}

/** Compatibility grants access to the existing format. Only a migration may advance it.
 * Keep the active reader's digest for change notices and tail generation. */
export function bindSavedPackContent(
  content: PackContent | undefined,
  saved: PluginSetRecord | undefined,
): PackContent | undefined {
  const retained = checkSavedRecords(saved, content?.compatibility ?? {})
  if (!content || !saved?.gameplayData) return content
  const gameplayData = { ...content.gameplayData }
  for (const [id, original] of Object.entries(saved.gameplayData)) {
    const current = gameplayData[id]!
    if (current.dataVersion !== original.dataVersion)
      gameplayData[id] = { ...current, dataVersion: original.dataVersion }
  }
  // Do not claim a migration: reopen with the very same compatibility evidence next time.
  return {
    ...content,
    gameplayData,
    ...(Object.keys(retained).length ? { savedGameplayData: { ...gameplayData, ...retained } } : {}),
  }
}
