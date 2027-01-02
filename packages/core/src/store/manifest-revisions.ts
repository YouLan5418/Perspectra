import { DatabaseSync } from 'node:sqlite'
import {
  BASIC_VOCABULARY_LOCKS,
  RUNTIME_REGISTRY_LOCKS,
  compareWorldText,
  hashWorldJson,
  isJsonObject,
  jsonArrayAt,
  jsonHashAt,
  jsonKeysAt,
  jsonObjectAt,
  jsonTextAt,
  jsonUniqueAt,
  type CompiledWorldManifestV10,
  type EntitySpec,
  type InteractionRef,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldEventDraft,
  type WorldHash,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { initialAttentionEvents } from './initial-attention.ts'
import { isRuntimeEvent, PACK_UPGRADED_EVENT } from './runtime-events.ts'
import { parseWorldJson, sqliteFilePath, worldJsonText } from './sqlite.ts'
import type {
  ManifestUpgradeIssue,
  ManifestUpgradePlan,
  PackLayerIdentity,
  StoredBranchIdentity,
} from './revision-types.ts'

type Manifest = CompiledWorldManifestV10
type LiveEvent = Pick<StoredWorldEvent, 'eventType' | 'data'>
type Report = (code: string, path: string, message: string) => void

function same(a: WorldJsonValue | undefined, b: WorldJsonValue | undefined) {
  return a === b || (a !== undefined && b !== undefined && worldJsonText(a) === worldJsonText(b))
}

function strings(value: unknown, path: string) {
  const values = jsonArrayAt(value, path).map(id => jsonTextAt(id, path))
  jsonUniqueAt(values, path)
  return values
}

function indexBy<T extends WorldJsonObject>(rows: readonly T[], field: string) {
  const result = new Map<string, T>()
  for (const row of jsonArrayAt(rows, field)) {
    const id = jsonTextAt(jsonObjectAt(row, field)[field], field)
    if (result.has(id)) throw new TypeError(`duplicate ${field}: ${id}`)
    result.set(id, row as T)
  }
  return result
}

function refKey(ref: InteractionRef) {
  jsonKeysAt(ref, 'ref', ['id', 'version'])
  jsonTextAt(ref.id, 'interaction.id')
  if (!Number.isSafeInteger(ref.version) || ref.version < 1) throw new TypeError('invalid interaction version')
  return `${ref.id}@${ref.version}`
}

function audiences(rows: readonly WorldJsonValue[], field: 'factId' | 'documentId') {
  const map = new Map<string, { actors: Set<string>; scope: string }>()
  for (const value of jsonArrayAt(rows, field)) {
    const row = jsonObjectAt(value, field)
    const id = jsonTextAt(row[field], field)
    if (map.has(id)) throw new TypeError(`duplicate ${field}: ${id}`)
    // 当前编译器的文档以 characterIds 记录受众，不能只检查事实的 initialAudience。
    const audience = new Set<string>()
    if (field === 'factId' || row.initialAudience !== undefined)
      for (const actor of strings(row.initialAudience, 'initialAudience')) audience.add(actor)
    if (field === 'documentId' && row.characterIds !== undefined)
      for (const actor of strings(row.characterIds, 'characterIds')) audience.add(actor)
    const scope =
      field === 'documentId' && row.audience !== undefined ? jsonTextAt(row.audience, 'audience') : 'character_private'
    map.set(id, { actors: audience, scope })
  }
  return map
}

// Store 只依赖 SDK 的冻结契约。结构错误直接拒绝，引用与历史冲突在分类时逐项报告。
function inspect(value: WorldJsonValue) {
  const manifestHash = hashWorldJson('compiled-world-manifest', value)
  const root = jsonObjectAt(value, 'Manifest')
  if (root.schemaVersion !== 10 || root.canonicalVersion !== 'world-json/v1' || root.hashVersion !== 'sha256/v1')
    throw new TypeError('cold upgrade requires Manifest v10')
  const m = value as Manifest
  jsonHashAt(m.specHash, 'specHash')
  jsonHashAt(m.genesisPlanHash, 'genesisPlanHash')
  for (const field of ['tenantId', 'worldId', 'branchId'])
    jsonTextAt(jsonObjectAt(root.address, 'address')[field], field)
  for (const field of [
    'metadata',
    'rulebook',
    'registries',
    'runtimePolicy',
    'actionGroupPolicy',
    'manifestationPolicy',
    'reactionPolicy',
  ])
    jsonObjectAt(root[field], field)
  jsonTextAt(m.timeMode, 'timeMode')
  for (const field of ['goals', 'claims', 'observations', 'plugins', 'playerBindings']) jsonArrayAt(root[field], field)
  for (const binding of m.playerBindings)
    for (const field of ['sessionId', 'principalId', 'characterId']) jsonTextAt(binding[field], field)
  if (
    typeof m.metadata.title !== 'string' ||
    typeof m.metadata.description !== 'string' ||
    !Number.isSafeInteger(m.roundQueueLimit) ||
    m.roundQueueLimit < 1
  )
    throw new TypeError('invalid Manifest metadata or roundQueueLimit')
  const pack = jsonObjectAt(root.contentPack, 'contentPack')
  jsonKeysAt(
    pack,
    'contentPack',
    [
      'schemaVersion',
      'packId',
      'packVersion',
      'packHash',
      'compiler',
      'pluginLocks',
      'registryLocks',
      'vocabularyLocks',
      'runtimeCapabilities',
      'presentation',
      'memory',
      'markdown',
      'initialFacts',
      'documents',
    ],
    { optional: ['composedLayers'] },
  )
  if (pack.schemaVersion !== 2) throw new TypeError('invalid contentPack schemaVersion')
  jsonTextAt(pack.packId, 'contentPack.packId')
  jsonTextAt(pack.packVersion, 'contentPack.packVersion')
  jsonHashAt(pack.packHash, 'contentPack.packHash')
  for (const field of ['compiler', 'presentation', 'runtimeCapabilities']) jsonObjectAt(pack[field], field)
  for (const field of ['memory', 'markdown', 'pluginLocks', 'registryLocks', 'vocabularyLocks'])
    jsonArrayAt(pack[field], field)
  jsonKeysAt(m.contentPack.compiler, 'm.contentPack.compiler', [
    'id',
    'version',
    'contractVersion',
    'canonicalJsonVersion',
    'limitsProfile',
  ])
  const { compiler, runtimeCapabilities } = m.contentPack
  for (const field of ['id', 'version', 'contractVersion', 'limitsProfile'])
    jsonTextAt(compiler[field], 'compiler.' + field)
  if (
    compiler.canonicalJsonVersion !== 'world-json/v1' ||
    !same(m.contentPack.registryLocks, RUNTIME_REGISTRY_LOCKS) ||
    !same(m.contentPack.vocabularyLocks, BASIC_VOCABULARY_LOCKS) ||
    !same(runtimeCapabilities, {
      publicSpeechObservationVersion: 1,
      cognitionProjectionVersion: 1,
      sceneDecisionVersion: 2,
      cognitiveMemoryVersion: 2,
      agentContextVersion: 2,
    })
  )
    throw new TypeError('unsupported contentPack runtime locks')
  for (const lock of indexBy(m.contentPack.pluginLocks, 'kind').values()) {
    jsonKeysAt(lock, 'lock', ['kind', 'id', 'version', 'pluginHash'])
    jsonTextAt(lock.id, 'plugin.id')
    jsonTextAt(lock.version, 'plugin.version')
    jsonHashAt(lock.pluginHash, 'pluginHash')
  }
  const presentation = jsonObjectAt(pack.presentation, 'presentation')
  jsonKeysAt(presentation, 'presentation', ['schemaVersion', 'locale', 'style'])
  if (
    presentation.schemaVersion !== 'worldpack-presentation/v1' ||
    (presentation.locale !== 'zh-CN' && presentation.locale !== 'en') ||
    presentation.style !== 'plain'
  )
    throw new TypeError('unsupported presentation')
  if (pack.composedLayers !== undefined) {
    const layers = jsonArrayAt(pack.composedLayers, 'composedLayers')
    if (layers.length > 32) throw new TypeError('too many composed layers')
    for (const value of layers) {
      const row = jsonObjectAt(value, 'composedLayers')
      jsonKeysAt(row, 'composedLayers', ['packId', 'packVersion', 'packHash'])
      jsonTextAt(row.packId, 'packId')
      jsonTextAt(row.packVersion, 'packVersion')
      jsonHashAt(row.packHash, 'packHash')
    }
  }
  const locations = indexBy(m.locations, 'locationId')
  const characters = indexBy(m.characters, 'characterId')
  const scenes = indexBy(m.scenes, 'sceneId')
  const entities = indexBy(m.entities, 'entityId')
  const templates = indexBy(m.entityTemplates === undefined ? [] : m.entityTemplates, 'templateId')
  if (templates.size > 128) throw new TypeError('too many entity templates')
  for (const item of templates.values()) {
    jsonKeysAt(item, 'entityTemplate', ['templateId', 'kind'], { optional: ['name', 'access'] })
    if (item.name !== undefined) jsonTextAt(item.name, 'entityTemplate.name')
  }
  for (const location of locations.values()) {
    jsonTextAt(location.name, 'location.name')
    if (location.exits !== undefined) strings(location.exits, 'exits')
  }
  for (const actor of characters.values()) {
    jsonTextAt(actor.name, 'character.name')
    jsonTextAt(actor.controllerClass, 'controllerClass')
    if (!['active', 'incapacitated', 'dead', 'departed'].includes(actor.lifecycle))
      throw new TypeError('invalid character lifecycle')
  }
  for (const scene of scenes.values()) {
    strings(scene.participantIds, 'participantIds')
    if (!['created', 'active', 'closed'].includes(scene.lifecycle)) throw new TypeError('invalid scene lifecycle')
  }
  for (const row of [...entities.values(), ...templates.values()]) {
    jsonTextAt(row.kind, 'kind')
    if (row.access !== undefined) {
      const access = jsonObjectAt(row.access, 'access')
      jsonKeysAt(access, 'access', ['open', 'transparent'])
      if (typeof access.open !== 'boolean' || typeof access.transparent !== 'boolean')
        throw new TypeError('invalid access')
    }
  }
  for (const entity of entities.values()) {
    jsonTextAt(entity.locationId, 'locationId')
    if (entity.templateId !== undefined) jsonTextAt(entity.templateId, 'templateId')
    if (entity.parent !== undefined) {
      jsonKeysAt(jsonObjectAt(entity.parent, 'parent'), 'parent', ['kind', 'id'])
      jsonTextAt(entity.parent.id, 'parent.id')
    }
  }
  const catalog = m.interactionCatalog
  if (catalog?.version !== 'interaction-catalog/v3') throw new TypeError('invalid interactionCatalog')
  jsonKeysAt(catalog, 'interactionCatalog', ['version', 'packages', 'definitions', 'bindings'])
  jsonArrayAt(catalog.packages, 'packages')
  jsonUniqueAt(
    catalog.packages.map(lock => {
      jsonKeysAt(lock, 'lock', ['ref', 'implementationHash', 'dependencies'])
      jsonHashAt(lock.implementationHash, 'implementationHash')
      jsonUniqueAt(lock.dependencies.map(refKey), 'dependencies')
      return refKey(lock.ref)
    }),
    'packages',
  )
  jsonArrayAt(catalog.definitions, 'definitions')
  const definitions = new Set<string>()
  for (const definition of catalog.definitions) {
    jsonKeysAt(definition, 'definition', ['ref', 'definitionHash', 'implementationHash'])
    const key = refKey(definition.ref)
    if (definitions.has(key)) throw new TypeError('duplicate interaction definition')
    definitions.add(key)
    jsonHashAt(definition.definitionHash, 'definitionHash')
    jsonHashAt(definition.implementationHash, 'implementationHash')
  }
  const bindings = indexBy(catalog.bindings, 'bindingId')
  for (const binding of bindings.values()) {
    jsonKeysAt(binding, 'binding', ['bindingId', 'targetRef', 'definitionRef', 'config'])
    jsonObjectAt(binding.config, 'binding.config')
    jsonKeysAt(binding.targetRef, 'binding.targetRef', ['kind', 'id'])
    jsonTextAt(binding.targetRef.id, 'binding.targetRef.id')
  }
  if (!catalog.packages.length && definitions.size) throw new TypeError('interaction definitions require a package')
  if (catalog.packages.length > 32 || definitions.size > 128 || bindings.size > 4096)
    throw new TypeError('interactionCatalog exceeds limits')
  return {
    m,
    manifestHash,
    locations,
    characters,
    scenes,
    entities,
    templates,
    definitions,
    bindings,
    facts: audiences(m.contentPack.initialFacts, 'factId'),
    documents: audiences(m.contentPack.documents, 'documentId'),
  }
}
type Selection = ReturnType<typeof inspect>

// 来源清单冻结的规则须可运行。目标对这些字段的改写由 validateChanges 逐项报告。
function assertFrozenRules(m: Manifest) {
  const reaction = m.reactionPolicy
  if (
    m.timeMode !== 'TURN_DRIVEN' ||
    m.rulebook.rulebookId !== 'builtin:speak-move' ||
    m.rulebook.version !== 2 ||
    m.runtimePolicy.playerInitialAvailability !== 'ready' ||
    !['ready', 'provisioning'].includes(m.runtimePolicy.npcInitialAvailability) ||
    m.actionGroupPolicy.version !== 'bounded-action-group/v2' ||
    m.manifestationPolicy.mode !== 'enabled' ||
    m.manifestationPolicy.version !== 'manifestation-policy/v1' ||
    reaction.version !== 'reaction-policy/v1' ||
    !(
      reaction.mode === 'disabled' ||
      (reaction.mode === 'responsive' && ['responsive/v1', 'responsive/v2'].includes(reaction.profile))
    ) ||
    (m.playerInputPolicy !== undefined &&
      !['legacy-speech/v1', 'player-intent/v1'].includes(m.playerInputPolicy.version))
  )
    throw new TypeError('unsupported Manifest v10 rules')
  for (const field of ['events', 'actions', 'projections', 'rules'] as const) {
    const registry = m.registries[field]
    jsonHashAt(registry.registryHash, field + '.registryHash')
    jsonArrayAt(registry.definitions, field + '.definitions')
  }
}

function structure(m: Manifest) {
  const omit = (row: WorldJsonObject, keys: string[]) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)))
  const labels = (row: WorldJsonObject) => omit(row, ['name', 'description', 'kind', 'portrayal', 'pronouns'])
  return {
    ...omit(m, ['specHash', 'genesisPlanHash']),
    metadata: omit(m.metadata, ['title', 'description']),
    locations: m.locations.map(labels),
    entities: m.entities.map(labels),
    characters: m.characters.map(labels),
    contentPack: omit(m.contentPack, ['presentation', 'markdown', 'packHash', 'packVersion']),
  }
}

function validateChanges(from: Selection, to: Selection, report: Report) {
  for (const key of [
    'address',
    'timeMode',
    'rulebook',
    'registries',
    'runtimePolicy',
    'actionGroupPolicy',
    'manifestationPolicy',
    'reactionPolicy',
    'playerInputPolicy',
    'playerBindings',
  ])
    if (!same(from.m[key], to.m[key])) report('LOCK_CHANGED', key, `不可更改 ${key}`)
  if (from.m.contentPack.packId !== to.m.contentPack.packId)
    report('PACK_CHANGED', 'contentPack.packId', '不可切换世界包')
  for (const key of ['locations', 'characters', 'entities', 'templates', 'scenes', 'bindings'] as const) {
    const path = key === 'templates' ? 'entityTemplates' : key === 'bindings' ? 'interactionCatalog.bindings' : key
    for (const id of from[key].keys()) if (!to[key].has(id)) report('REMOVED', `${path}.${id}`, '不能删除已有条目')
  }
  for (const [id, location] of to.locations) {
    const exits = new Set(location.exits)
    for (const exit of from.locations.get(id)?.exits ?? [])
      if (!exits.has(exit)) report('EXIT_REMOVED', `locations.${id}.exits`, `不能删除已有出口 ${exit}`)
    for (const exit of exits)
      if (id === exit || !to.locations.has(exit)) report('INVALID_EXIT', `locations.${id}.exits`, `无效出口 ${exit}`)
  }
  for (const [id, actor] of to.characters) {
    const old = from.characters.get(id)
    if (
      !['manual', 'scripted', 'rule', 'noop'].includes(actor.controllerClass) ||
      (old && old.controllerClass !== actor.controllerClass)
    )
      report('CONTROLLER_CHANGED', `characters.${id}.controllerClass`, '角色控制器不可更改')
    if (actor.locationId !== null && !to.locations.has(actor.locationId))
      report('UNKNOWN_LOCATION', `characters.${id}.locationId`, '未知地点')
  }
  for (const [id, scene] of to.scenes) {
    const old = from.scenes.get(id)
    if (old && old.locationId !== scene.locationId) report('SCENE_MOVED', `scenes.${id}.locationId`, '场景地点不可更改')
    if (
      (scene.locationId !== null && !to.locations.has(scene.locationId)) ||
      scene.participantIds.some(actor => !to.characters.has(actor))
    )
      report('INVALID_SCENE', `scenes.${id}`, '场景地点或参与者不存在')
  }
  for (const [id, entity] of to.entities) {
    const old = from.entities.get(id)
    if (old) {
      for (const key of ['templateId', 'parent', 'locationId'])
        if (!same(old[key], entity[key])) report('ENTITY_CHANGED', `entities.${id}.${key}`, `已有实体不可更改 ${key}`)
      if (old.access && !entity.access) report('CONTAINER_REMOVED', `entities.${id}.access`, '不能移除容器能力')
    }
    if (!to.locations.has(entity.locationId)) report('UNKNOWN_LOCATION', `entities.${id}.locationId`, '未知地点')
    if (entity.templateId && !to.templates.has(entity.templateId))
      report('UNKNOWN_TEMPLATE', `entities.${id}.templateId`, '未知模板')
    const parent = entity.parent
    if (
      parent &&
      !(
        parent.kind === 'entity' ||
        (parent.kind === 'character' && to.characters.has(parent.id)) ||
        (parent.kind === 'location' && parent.id === entity.locationId)
      )
    )
      report('INVALID_PARENT', `entities.${id}.parent`, '未知或不匹配的父节点')
  }
  for (const [id, template] of to.templates) {
    const old = from.templates.get(id)
    if (old && old.access?.transparent !== template.access?.transparent)
      report('TEMPLATE_CHANGED', `entityTemplates.${id}.access`, '模板的容器身份和透明性不可更改')
  }
  for (const key of ['facts', 'documents'] as const) {
    for (const [id, audience] of from[key]) {
      const next = to[key].get(id)
      if (key === 'facts' && !next) report('FACT_REMOVED', `contentPack.initialFacts.${id}`, '不能删除已有事实')
      if (
        next &&
        audience.scope !== 'public' &&
        ((next.scope !== audience.scope && next.scope !== 'author_only') ||
          [...next.actors].some(actor => !audience.actors.has(actor)))
      )
        report(
          'AUDIENCE_EXPANDED',
          `contentPack.${key === 'facts' ? 'initialFacts' : key}.${id}.initialAudience`,
          '不能扩大私密受众',
        )
    }
  }
  for (const [id, binding] of to.bindings) {
    const old = from.bindings.get(id)
    const { kind, id: target } = binding.targetRef
    if (
      !to.definitions.has(refKey(binding.definitionRef)) ||
      (old && (!same(old.definitionRef, binding.definitionRef) || !same(old.targetRef, binding.targetRef))) ||
      !(kind === 'entity'
        ? to.entities.has(target)
        : kind === 'character'
          ? to.characters.has(target)
          : kind === 'relation' && to.m.interactionCatalog.definitions.some(d => d.ref.id === target))
    )
      report('INVALID_BINDING', `interactionCatalog.bindings.${id}`, '交互绑定的定义或目标已变更或不存在')
  }
}

type Node = { parent: string | undefined; container: boolean }
function staticGraph(entities: Map<string, EntitySpec>) {
  const graph = new Map<string, Node>()
  for (const [id, entity] of entities)
    graph.set(id, {
      parent: entity.parent?.kind === 'entity' ? entity.parent.id : undefined,
      container: entity.access !== undefined,
    })
  return graph
}

function validateGraph(graph: Map<string, Node>, ids: Iterable<string>, report: Report) {
  const counts = new Map<string, number>()
  for (const { parent } of graph.values()) if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1)
  for (const id of ids) {
    const path = `entities.${id}.parent`
    let parent = graph.get(id)?.parent
    if (parent && (counts.get(parent) ?? 0) > 64) report('CHILD_LIMIT', path, `容器 ${parent} 的直接子项超过 64`)
    for (let depth = 1; parent; depth++) {
      const node = graph.get(parent)
      if (!node?.container) {
        report('INVALID_PARENT', path, `父节点 ${parent} 不存在或不是容器`)
        break
      }
      if (parent === id || depth > 4) {
        report('NESTING_LIMIT', path, '容器成环或嵌套深度超过 4')
        break
      }
      parent = node.parent
    }
  }
}

function validateLiveGraph(
  from: Selection,
  to: Selection,
  added: string[],
  events: readonly LiveEvent[],
  report: Report,
) {
  if (!added.length) return
  const graph = staticGraph(from.entities)
  const reserved = new Set<string>()
  for (const { eventType, data } of events) {
    if (!eventType.startsWith('entity.') || !isJsonObject(data) || typeof data.entityId !== 'string') continue
    const id = data.entityId
    const previous = graph.get(id)
    const parent = eventType === 'entity.reparented' ? data.toParent : data.parent
    const target =
      isJsonObject(parent) && parent.kind === 'entity' && typeof parent.id === 'string' ? parent.id : undefined
    if (eventType === 'entity.created' || eventType === 'entity.upsert') {
      reserved.add(id)
      graph.set(id, { parent: target, container: data.access !== undefined || !!previous?.container })
    } else if (eventType === 'entity.removed') graph.delete(id)
    else if (previous && eventType === 'entity.reparented') previous.parent = target
    else if (previous && (eventType === 'entity.transferred' || eventType === 'entity.taken'))
      previous.parent = undefined
  }
  const target = staticGraph(to.entities)
  for (const id of added) {
    if (reserved.has(id)) report('ENTITY_ID_CONFLICT', `entities.${id}`, '实体标识已被历史事件使用')
    graph.set(id, target.get(id)!)
  }
  validateGraph(graph, added, report)
}

function additions<T>(before: Map<string, T>, after: Map<string, T>) {
  return [...after.keys()].filter(id => !before.has(id)).sort(compareWorldText)
}

// 仅在父节点已就绪的候选中按原始 UTF-16 字典序选择。
function orderedEntities(entities: Map<string, EntitySpec>, added: string[]) {
  const pending = new Set(added)
  const children = new Map<string, string[]>()
  const ready: string[] = []
  for (const id of added) {
    const parent = entities.get(id)!.parent
    if (parent?.kind !== 'entity' || !pending.has(parent.id)) ready.push(id)
    else {
      const group = children.get(parent.id) ?? []
      group.push(id)
      children.set(parent.id, group)
    }
  }
  const ordered: EntitySpec[] = []
  ready.reverse()
  while (ready.length) {
    const id = ready.pop()!
    ordered.push(entities.get(id)!)
    const group = children.get(id)
    if (group) {
      ready.push(...group)
      ready.sort((a, b) => compareWorldText(b, a))
    }
  }
  if (ordered.length !== added.length) throw new TypeError('cyclic entity parent')
  return ordered
}

export function classifyManifestUpgrade(
  fromManifest: WorldJsonValue,
  toManifest: WorldJsonValue,
  liveEvents?: readonly LiveEvent[],
): ManifestUpgradePlan {
  const from = inspect(fromManifest)
  assertFrozenRules(from.m)
  const to = inspect(toManifest)
  const addedLocationIds = additions(from.locations, to.locations)
  const addedCharacterIds = additions(from.characters, to.characters)
  const addedEntityIds = additions(from.entities, to.entities)
  const addedTemplateIds = additions(from.templates, to.templates)
  const issues: ManifestUpgradeIssue[] = []
  const initialEvents: WorldEventDraft[] = []
  const plan = {
    fromManifestHash: from.manifestHash,
    toManifestHash: to.manifestHash,
    fromPackHash: from.m.contentPack.packHash,
    toPackHash: to.m.contentPack.packHash,
    revisionId: 'rev:' + to.manifestHash.slice(7, 23),
    addedLocationIds,
    addedCharacterIds,
    addedEntityIds,
    addedTemplateIds,
    issues,
    initialEvents,
  }
  const report: Report = (code, path, message) => issues.push({ code, path, message })
  if (from.manifestHash === to.manifestHash) return { ...plan, kind: 'unchanged', compatible: true }
  validateChanges(from, to, report)
  validateGraph(staticGraph(to.entities), to.entities.keys(), report)
  if (!issues.length && liveEvents) validateLiveGraph(from, to, addedEntityIds, liveEvents, report)
  if (issues.length) return { ...plan, kind: 'breaking', compatible: false }
  if (same(structure(from.m), structure(to.m))) return { ...plan, kind: 'cosmetic', compatible: true }
  const emit = (eventType: string, data: WorldJsonValue) => initialEvents.push({ eventType, eventVersion: 1, data })
  for (const id of addedLocationIds) emit('location.upsert', to.locations.get(id)!)
  for (const characterId of addedCharacterIds) {
    const character = to.characters.get(characterId)!
    emit('character.created', { ...character, lifecycleState: 'active' })
    if (character.lifecycle !== 'active')
      emit('character.lifecycle-changed', {
        characterId,
        lifecycleState: character.lifecycle,
        transition: 'world-pack-genesis/v2',
      })
  }
  const actors = new Set(addedCharacterIds)
  for (const event of initialAttentionEvents(to.m)) {
    if (isJsonObject(event.data) && typeof event.data.actorId === 'string' && actors.has(event.data.actorId))
      initialEvents.push(event)
  }
  for (const entity of orderedEntities(to.entities, addedEntityIds)) emit('entity.upsert', entity)
  for (const sceneId of additions(from.scenes, to.scenes)) {
    const { lifecycle, locationId, participantIds } = to.scenes.get(sceneId)!
    emit('scene.upsert', { sceneId, value: { lifecycle, locationId, participantIds } })
  }
  return { ...plan, kind: 'additive', compatible: true }
}

export function upgradeData(event: WorldEventDraft) {
  if (event.eventType !== PACK_UPGRADED_EVENT || !isRuntimeEvent(event)) throw new TypeError('expected pack.upgraded@1')
  return event.data as {
    fromManifestHash: WorldHash
    toManifestHash: WorldHash
    fromPackHash: WorldHash
    toPackHash: WorldHash
    revisionId: string
    upgradeKind: 'cosmetic' | 'additive'
    layers?: readonly PackLayerIdentity[]
  }
}

export function readStoredBranchIdentity(databasePathOrDb: string | DatabaseSync): StoredBranchIdentity {
  const db =
    typeof databasePathOrDb === 'string'
      ? new DatabaseSync(sqliteFilePath(databasePathOrDb), { readOnly: true })
      : databasePathOrDb
  try {
    const rows = db
      .prepare(
        `SELECT b.address_key,b.tenant_id,b.world_id,b.branch_id,h.head_seq,h.tick,a.manifest_hash
      FROM branches b LEFT JOIN heads h USING(address_key) LEFT JOIN branch_activations a USING(address_key) LIMIT 2`,
      )
      .all()
    const row = rows[0]
    if (rows.length !== 1 || !row || typeof row.head_seq !== 'number' || typeof row.tick !== 'number')
      throw new TypeError('expected a single activated branch')
    const address = { tenantId: row.tenant_id, worldId: row.world_id, branchId: row.branch_id } as WorldAddress
    const genesisManifestHash = jsonHashAt(row.manifest_hash, 'genesisManifestHash')
    let activeManifestHash = genesisManifestHash
    let packHash: WorldHash | undefined
    let revisionCount = 1
    for (const event of db
      .prepare(
        'SELECT event_version,data_json FROM events WHERE address_key=? AND event_type=? AND seq<=? ORDER BY seq',
      )
      .iterate(row.address_key!, PACK_UPGRADED_EVENT, row.head_seq)) {
      const data = upgradeData({
        eventType: PACK_UPGRADED_EVENT,
        eventVersion: Number(event.event_version),
        data: parseWorldJson(String(event.data_json)),
      })
      if (data.fromManifestHash !== activeManifestHash || (packHash && data.fromPackHash !== packHash))
        throw new Error('manifest revision chain is divergent')
      activeManifestHash = data.toManifestHash
      packHash = data.toPackHash
      revisionCount++
    }
    const stored = db.prepare('SELECT manifest_json FROM world_manifests WHERE manifest_hash=?').get(activeManifestHash)
    if (!stored) throw new Error('active manifest is missing')
    const { m, manifestHash } = inspect(parseWorldJson(String(stored.manifest_json)))
    if (manifestHash !== activeManifestHash || (packHash && m.contentPack.packHash !== packHash))
      throw new Error('active manifest is divergent')
    return {
      address,
      headSeq: row.head_seq,
      tick: row.tick,
      genesisManifestHash,
      activeManifestHash,
      activePackHash: m.contentPack.packHash,
      packId: m.contentPack.packId,
      revisionCount,
    }
  } finally {
    if (typeof databasePathOrDb === 'string') db.close()
  }
}
