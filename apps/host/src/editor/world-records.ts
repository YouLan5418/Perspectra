import { actorTreeDescriptor } from '../official-pack-metadata.ts'
import { placementKeys } from './item-placement.ts'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, rmSync } from 'node:fs'
import {
  parseWorldPackCharactersSourceV3,
  parseWorldPackCognitionSourceV2,
  parseWorldPackLocationsSource,
  parseWorldPackEntitiesSourceV2,
  parseWorldPackScenesSourceV2,
  parseWorldPackPlayerSlotsSource,
} from '@perspectra/world-pack'
import { acquireSourceLock, locked, writeAtomic } from './source-files.ts'
import { authoringPlugins } from '../authoring-installation.ts'
import { validatePackCandidate } from '../pack-candidate.ts'
import { presetReferences } from './presets.ts'
import { interactionSource } from './interaction-compiler.ts'
import { reflectionReferences } from './reflection.ts'
import {
  accessSource,
  accessValue,
  entityLocations,
  parseEntityDocuments,
  validateEntityDocuments,
  type EntityDocument,
} from './entity-structure.ts'
import { EditConflict, manifest, manifestFile, packPath, readProject } from './project.ts'
import {
  fields,
  kinds,
  openingLocationIssues,
  openScenesByLocation,
  sceneBindingIssues,
  recordKind,
  referenceCandidates,
  referencesTo,
  type RecordKind,
  type Values,
  type WorldRecord,
} from '@perspectra/world-pack/editor-fields'

const layouts = {
  character: {
    files: 'characterFiles',
    list: 'characters',
    id: 'characterId',
    parse: parseWorldPackCharactersSourceV3,
  },
  location: { files: 'locationFiles', list: 'locations', id: 'locationId', parse: parseWorldPackLocationsSource },
  item: { files: 'entityFiles', list: 'entities', id: 'entityId', parse: parseWorldPackEntitiesSourceV2 },
  scene: { files: 'sceneFiles', list: 'scenes', id: 'sceneId', parse: parseWorldPackScenesSourceV2 },
  slot: { files: 'playerSlotFiles', list: 'playerSlots', id: 'slotId', parse: parseWorldPackPlayerSlotsSource },
} as const
type Row = Record<string, unknown>
function read(root: string, file: string): Row {
  return JSON.parse(readFileSync(packPath(root, file), 'utf8')) as Row
}
function value(row: Row, key: string) {
  const [parent, child] = key.split('.')
  return child ? (row[parent!] as Row | undefined)?.[child] : row[key]
}
function toRecord(kind: RecordKind, file: string, row: Row, effectiveLocationId?: string): WorldRecord {
  const id = String(row[layouts[kind].id])
  const values = Object.fromEntries(
    fields[kind].map(f => [f.key, value(row, f.key) ?? (f.many && f.key !== 'exits' ? [] : '')]),
  ) as Values
  if (kind === 'character') {
    values.controllerClass = String(row.controllerClass)
    values.lifecycle = String(row.lifecycle ?? 'active')
  } else if (kind === 'item') {
    const parent = row.parent as Row | undefined
    values.locationId = effectiveLocationId ?? (typeof row.locationId === 'string' ? row.locationId : '')
    values.holderId = parent?.kind === 'character' ? String(parent.id) : ''
    values.containerId = parent?.kind === 'entity' ? String(parent.id) : ''
    values.access = accessValue(row.access)
    values.templateId = String(row.templateId ?? '')
  }
  return { kind, file, id, name: String(row.displayName ?? row.name ?? id), values }
}
function sceneManagementStatus(records: WorldRecord[]): 'managed' | 'manual' {
  if (sceneBindingIssues(records).length || openingLocationIssues(records).length) return 'manual'
  const participants = new Set<string>()
  for (const scene of records) {
    if (scene.kind !== 'scene' || scene.values.lifecycle !== 'active') continue
    if (!scene.values.locationId) return 'manual'
    for (const id of scene.values.participantIds as string[]) {
      if (participants.has(id)) return 'manual'
      participants.add(id)
    }
  }
  return 'managed'
}
export function worldRecords(source: string) {
  const root = realpathSync(source),
    m = manifest(root),
    records: WorldRecord[] = []
  const characterDocuments = m.characterFiles.map(file => ({
    file,
    parsed: parseWorldPackCharactersSourceV3(read(root, file), file),
  }))
  const characters = characterDocuments.flatMap(({ parsed }) => parsed.characters)
  const entityDocuments = m.entityFiles.map(file => ({ file, doc: read(root, file) }))
  const parsedEntities = parseEntityDocuments(entityDocuments, characters)
  const entityPlaces = entityLocations(parsedEntities, characters)
  const templates = parsedEntities.flatMap(({ file, templates: entries }) =>
    entries.map(template => ({
      templateId: String(template.templateId),
      kind: String(template.kind),
      ...(template.name === undefined ? {} : { name: String(template.name) }),
      ...(template.access === undefined ? {} : { access: template.access as { open: boolean; transparent: boolean } }),
      file,
    })),
  )
  for (const kind of kinds) {
    const layout = layouts[kind]
    if (kind === 'character') {
      for (const { file, parsed } of characterDocuments)
        for (const raw of parsed.characters) records.push(toRecord('character', file, raw as unknown as Row))
      continue
    }
    if (kind === 'item') {
      for (const { file, entities } of parsedEntities)
        for (const raw of entities) records.push(toRecord('item', file, raw, entityPlaces.get(String(raw.entityId))))
      continue
    }
    for (const file of m[layout.files]) {
      const doc = read(root, file)
      layout.parse(doc, file)
      for (const raw of doc[layout.list] as Row[]) records.push(toRecord(kind, file, raw))
    }
  }
  for (const r of records) {
    if (r.kind === 'scene')
      r.name = records.find(v => v.kind === 'location' && v.id === r.values.locationId)?.name ?? r.id
    if (r.kind === 'slot')
      r.name = records.find(v => v.kind === 'character' && v.id === r.values.characterId)?.name ?? r.id
  }
  return {
    packId: m.packId,
    title: String(read(root, m.worldFile).title),
    enabledPlugins: Object.keys(m.plugins ?? {}),
    records,
    templates,
    sceneMode: sceneManagementStatus(records),
    sceneBase: createHash('sha256')
      .update(
        JSON.stringify(
          records.flatMap(r => {
            if (r.kind === 'character') return [[r.id, r.values.initialLocationId]]
            if (r.kind === 'location') return [[r.id]]
            if (r.kind === 'scene') return [[r.id, r.values.locationId, r.values.lifecycle, r.values.participantIds]]
            return []
          }),
        ),
      )
      .digest('hex'),
    openingLocationIssues: openingLocationIssues(records),
    sceneBindingIssues: sceneBindingIssues(records),
  }
}
export function queryRecords(root: string, body: Record<string, unknown>) {
  const { records } = worldRecords(root),
    kind = recordKind(body.kind)
  if (body.operation === 'references') return referencesTo(records, kind, String(body.id))
  return referenceCandidates(records, kind, String(body.field))
    .filter(r => body.field !== 'exits' || r.id !== body.id)
    .map(({ id, name }) => ({ id, name }))
}
function valuesObject(input: unknown): Values {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('字段必须是对象')
  return input as Values
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function put(row: Row, k: string, v: string | string[]) {
  const [parent, child] = k.split('.')
  if (child) {
    const nested = { ...(row[parent!] as Row | undefined) }
    if (v === '') delete nested[child]
    else nested[child] = v
    if (Object.keys(nested).length) row[parent!] = nested
    else delete row[parent!]
  } else if (v === '') delete row[k]
  else row[k] = v
}
function atomicJson(root: string, file: string, doc: Row) {
  writeAtomic(root, file, JSON.stringify(doc, null, 2) + '\n')
}
type PlayerEdit = { file: string; text: string }
/** Promote the new player before changing the slot, then release the previous manual roles. */
function planPlayerSelection(
  root: string,
  records: WorldRecord[],
  slotFile: string,
  slotDoc: Row,
  playerId: string,
  changed: boolean,
) {
  const actors = records.filter(r => r.kind === 'character')
  const player = actors.find(r => r.id === playerId)
  if (!player) throw new TypeError('请选择已有角色')
  const promote = player.values.controllerClass !== 'manual'
  if (changed || promote) {
    const { plugins, scripts, cognitionFiles } = manifest(root)
    for (const file of cognitionFiles) {
      const { characters } = parseWorldPackCognitionSourceV2(read(root, file), file)
      if (characters.some(row => row.characterId === playerId && row.initialAttention?.length))
        throw new TypeError('请先移除' + player.name + '的 NPC 初始注意力：' + file)
    }
    const responding = new Set(
      Object.entries(scripts?.gameplay.responders ?? {}).flatMap(([id, roles]) =>
        roles.includes(playerId) ? [id] : [],
      ),
    )
    for (const action of interactionSource(root).activeDraft?.interactions ?? [])
      if (Array.isArray(action.responders) && action.responders.includes(playerId)) responding.add(action.id)
    if (responding.size)
      throw new TypeError('请先在日常交互中移除' + player.name + '的回应配置：' + [...responding].join('、'))
    const actorTrees = plugins?.[actorTreeDescriptor.id]
    if (actorTrees) {
      const config = read(root, actorTrees.config ?? actorTreeDescriptor.configFile)
      if (Array.isArray(config.characters) && config.characters.some(r => r?.characterId === playerId))
        throw new TypeError('请先在行为树中移除将由玩家控制的角色：' + player.name)
    }
    const autonomy = plugins?.['official-autonomy']
    if (autonomy) {
      const config = read(root, autonomy.config ?? 'autonomy.json')
      if (Array.isArray(config.characters) && config.characters.some(r => r?.characterId === playerId))
        throw new TypeError('请先在角色自主机会中移除将由玩家控制的角色：' + player.name)
    }
    const trpg = plugins?.['official-trpg']
    if (trpg) {
      const config = read(root, trpg.config ?? 'trpg.json')
      const bindings = []
      if (config.characters && typeof config.characters === 'object' && Object.hasOwn(config.characters, playerId))
        bindings.push('AI 角色卡')
      if (Array.isArray(config.hosts) && config.hosts.includes(playerId)) bindings.push('主持人')
      if (bindings.length) throw new TypeError('请先在 TRPG 中移除' + player.name + '的' + bindings.join('和') + '设置')
    }
    const cards = plugins?.['official-cards']
    if (cards) {
      const config = read(root, cards.config ?? 'cards.json')
      if (Array.isArray(config.npcIds) && config.npcIds.includes(playerId))
        throw new TypeError('请先在卡牌与竞价中替换牌桌对手：' + player.name)
    }
    const project = readProject(root)
    for (const event of project.rules.events)
      if (event.wakeCharacters?.includes(playerId))
        throw new TypeError('请先在事件「' + event.id + '」中移除唤醒角色：' + player.name)
    for (const graph of project.graphs) {
      if (graph.graphVersion !== 2) continue
      if (graph.npcIds?.includes(playerId))
        throw new TypeError('请先在活动「' + graph.title + '」中移除固定参与者：' + player.name)
      if (
        changed &&
        project.playerId &&
        (graph.privateInitial?.some(r => r.characterId === project.playerId) ||
          graph.nodes.some(
            n =>
              (n.kind === 'effect' || n.kind === 'auto') &&
              (n.moves?.some(r => r.characterId === project.playerId) ||
                n.privateNotes?.some(r => r.characterId === project.playerId)),
          ))
      )
        throw new TypeError('请先调整活动「' + graph.title + '」中原玩家的个人初值、个人记录或移动')
    }
    const triggers = reflectionReferences(root, 'character', playerId)
    if (triggers.length) throw new TypeError('请先移除角色的反思触发引用：' + triggers.map(t => t.label).join('、'))
    const refs = presetReferences(root, playerId)
    if (refs.length) throw new TypeError('请先移除角色的随包预设引用：' + refs.map(r => r.label).join('、'))
  }
  const pending: PlayerEdit[] = []
  const documents = new Map<string, Row>()
  function write(file: string, doc: Row) {
    documents.set(file, doc)
    pending.push({ file, text: JSON.stringify(doc, null, 2) + '\n' })
  }
  function setRoles(file: string, ids: Set<string>, role: 'manual' | 'scripted') {
    const doc = documents.get(file) ?? read(root, file)
    for (const row of doc.characters as Row[]) if (ids.has(String(row.characterId))) row.controllerClass = role
    layouts.character.parse(doc, file)
    write(file, doc)
  }
  if (promote) setRoles(player.file, new Set([playerId]), 'manual')
  if (changed) write(slotFile, slotDoc)
  const demote = actors.filter(r => r.id !== playerId && r.values.controllerClass === 'manual')
  for (const file of new Set(demote.map(r => r.file))) {
    setRoles(file, new Set(demote.filter(r => r.file === file).map(r => r.id)), 'scripted')
  }
  return pending
}

function publishPlayerSelection(root: string, pending: PlayerEdit[]) {
  const written: { file: string; previous: Buffer }[] = []
  try {
    for (const { file, text } of pending) {
      const previous = readFileSync(packPath(root, file))
      writeAtomic(root, file, text)
      written.push({ file, previous })
    }
  } catch (error) {
    for (const { file, previous } of written.reverse()) writeAtomic(root, file, previous)
    throw error
  }
}

/** Lock across files so reference and player eligibility checks see the same author edits. */
export function saveRecord(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => saveRecordLocked(root, body))
}
/** Both the UI and assistant must check the resulting role assignment against installed gameplay. */
export async function saveEditorRecord(source: string, body: Record<string, unknown>) {
  if (body.kind !== 'slot') return saveRecord(source, body)
  const root = realpathSync(source)
  const release = acquireSourceLock(root)
  try {
    const pending: PlayerEdit[] = []
    const result = saveRecordLocked(root, body, pending)
    if (pending.length) {
      const { verifySource } = await validatePackCandidate(root, authoringPlugins(), () => pending)
      verifySource()
      publishPlayerSelection(root, pending)
    }
    return result
  } finally {
    release()
  }
}

export function saveLocationOpening(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source)
  return locked(root, () => {
    const { locationId, sceneId, participantIds } = body
    const { records } = worldRecords(root)
    if (typeof locationId !== 'string' || !records.some(r => r.kind === 'location' && r.id === locationId))
      throw new TypeError('请选择已有地点')
    if (!Array.isArray(participantIds) || participantIds.some(id => typeof id !== 'string'))
      throw new TypeError('请从角色列表中选择开局参与角色')
    const scenes = openScenesByLocation(records).get(locationId) ?? []
    if (scenes.length > 1)
      throw new TypeError('此地点绑定多个未关闭场景，请先修正场景配置：' + scenes.map(s => s.id).join('、'))
    const scene = scenes[0]
    if (sceneId !== (scene?.id ?? null))
      throw new EditConflict('地点的互动场景', sceneId, scene?.id ?? null, participantIds)
    if (scene) {
      const base = valuesObject(body.base)
      for (const key of ['locationId', 'lifecycle', 'participantIds']) {
        if (!same(base[key], scene.values[key]))
          throw new EditConflict(scene.id + '/' + key, base[key], scene.values[key], participantIds)
      }
    } else if (body.base !== null) throw new TypeError('新场景的 base 必须为 null')
    if (!participantIds.length && scene?.values.lifecycle !== 'active') return { scene: scene ?? null }
    const result = saveRecordLocked(root, {
      kind: 'scene',
      id: scene?.id,
      base: scene?.values ?? null,
      values: { locationId, participantIds, lifecycle: participantIds.length ? 'active' : 'created' },
    })
    return { scene: result.saved }
  })
}
// The optimistic token covers both ends of a drag and the complete set of opening participants.
function editOpening(source: string, body: Row, place: boolean) {
  const root = realpathSync(source)
  return locked(root, () => {
    const { records, sceneMode, sceneBase } = worldRecords(root)
    if (sceneMode !== 'managed')
      throw new TypeError('当前为自定义场景，请先修复多场景绑定、开局地点或重复参与角色后再托管')
    if (body.base !== sceneBase) throw new EditConflict('开局地图', body.base, sceneBase, body)
    const { locationId, characterId, active } = body
    if (
      typeof locationId !== 'string' ||
      (!(place && locationId === '') && !records.some(r => r.kind === 'location' && r.id === locationId))
    )
      throw new TypeError('请选择已有地点')
    const scenes = openScenesByLocation(records)
    const target = scenes.get(locationId)?.[0]
    const originals = new Map<string, Buffer>()
    function save(kind: 'scene' | 'character', record: WorldRecord | undefined, values: Values) {
      const file = record?.file ?? manifest(root).sceneFiles[0]
      if (!file) throw new TypeError('源清单没有场景文档')
      if (!originals.has(file)) originals.set(file, readFileSync(packPath(root, file)))
      saveRecordLocked(root, { kind, id: record?.id, base: record?.values ?? null, values })
    }
    try {
      if (place) {
        const actor = records.find(r => r.kind === 'character' && r.id === characterId)
        if (!actor) throw new TypeError('请选择已有角色')
        const old = scenes.get(String(actor.values.initialLocationId))?.[0]
        if (old && old !== target && old.values.participantIds!.includes(actor.id)) {
          const ids = (old.values.participantIds as string[]).filter(id => id !== actor.id)
          save('scene', old, {
            participantIds: ids,
            ...(!ids.length && old.values.lifecycle === 'active' ? { lifecycle: 'created' } : {}),
          })
        }
        if (actor.values.initialLocationId !== locationId) save('character', actor, { initialLocationId: locationId })
        if (target?.values.lifecycle === 'active' && !target.values.participantIds!.includes(actor.id))
          save('scene', target, { participantIds: [...(target.values.participantIds as string[]), actor.id] })
      } else {
        if (typeof active !== 'boolean') throw new TypeError('请选择是否激活开局场景')
        if (active) {
          const ids = records
            .filter(r => r.kind === 'character' && r.values.initialLocationId === locationId)
            .map(r => r.id)
          if (!ids.length) throw new TypeError('请先向该地点放置至少一名角色再激活开局场景')
          save('scene', target, { locationId, lifecycle: 'active', participantIds: ids })
        } else if (target?.values.lifecycle === 'active')
          save('scene', target, { lifecycle: 'created', participantIds: [] })
      }
      const result = worldRecords(root)
      if (result.sceneMode !== 'managed') throw new TypeError('开局地点与场景不一致')
      return result
    } catch (error) {
      for (const [file, previous] of [...originals].reverse())
        if (!readFileSync(packPath(root, file)).equals(previous)) writeAtomic(root, file, previous)
      throw error
    }
  })
}
export function placeCharacter(source: string, body: Row) {
  return editOpening(source, body, true)
}
export function setLocationOpeningActive(source: string, body: Row) {
  return editOpening(source, body, false)
}
type Placement = { locationId: string; holderId: string; containerId: string }
function itemPlacement(record: WorldRecord | undefined): Placement {
  return {
    locationId: String(record?.values.locationId ?? ''),
    holderId: String(record?.values.holderId ?? ''),
    containerId: String(record?.values.containerId ?? ''),
  }
}
function parentLocation(records: readonly WorldRecord[], placement: Placement): string {
  if (placement.holderId)
    return String(
      records.find(record => record.kind === 'character' && record.id === placement.holderId)?.values
        .initialLocationId ?? '',
    )
  if (placement.containerId)
    return String(
      records.find(record => record.kind === 'item' && record.id === placement.containerId)?.values.locationId ?? '',
    )
  return ''
}

function saveRecordLocked(root: string, body: Record<string, unknown>, pending?: PlayerEdit[]) {
  const kind = recordKind(body.kind),
    layout = layouts[kind]
  const create = body.base === null,
    base = create ? null : valuesObject(body.base),
    values = { ...valuesObject(body.values) }
  const prefix = kind === 'item' ? 'entity' : kind
  const id = body.id ?? (create ? prefix + ':' + randomUUID() : undefined)
  if (typeof id !== 'string' || !id.trim()) throw new TypeError('缺少记录标识')
  if (kind === 'character' && Object.hasOwn(values, 'controllerClass')) {
    // Round-tripping a previously read record may include this read-only source value.
    if (values.controllerClass !== (create ? 'scripted' : base?.controllerClass))
      throw new TypeError('请在「玩家开局」选择玩家角色')
    delete values.controllerClass
  }
  if (Object.keys(values).some(k => !fields[kind].some(f => f.key === k))) throw new TypeError('包含不可编辑的字段')
  try {
    const m = manifest(root),
      { records } = worldRecords(root),
      current = records.find(r => r.kind === kind && r.id === id)
    if (create === !!current) throw new EditConflict(id, base, current?.values ?? null, values)
    if (create && kind === 'slot') throw new TypeError('每个包只有一个玩家开局，请修改已有玩家槽')
    const existingFile = current?.file ?? m[layout.files][0]
    if (!existingFile && kind !== 'item') throw new TypeError('源清单没有对应文档')
    const file = existingFile ?? 'entities-' + randomUUID() + '.json'
    const doc = existingFile ? read(root, file) : { schemaVersion: 'worldpack-entities/v2', entities: [] }
    const rows = doc[layout.list] as Row[]
    const row = current
      ? rows.find(x => x[layout.id] === id)!
      : { [layout.id]: id, ...(kind === 'character' ? { controllerClass: 'scripted' } : {}) }
    const updates = { ...values }
    const changes: { field: string; before: string | string[] | null; after: string | string[] }[] = []
    for (const [key, next] of Object.entries(updates)) {
      const field = fields[kind].find(f => f.key === key)!
      if (kind === 'location' && key === 'exits' && next === '') continue
      if (field.many ? !Array.isArray(next) || next.some(v => typeof v !== 'string') : typeof next !== 'string')
        throw new TypeError('请检查' + field.label)
      if (kind === 'item' && key === 'access' && !field.choices?.includes(next as string))
        throw new TypeError('容器状态无效：' + String(next))
    }
    let placementEdited = false
    if (kind === 'item') {
      const before = itemPlacement(current)
      const basePlacement: Placement = create
        ? { locationId: '', holderId: '', containerId: '' }
        : {
            locationId: String(base!.locationId ?? before.locationId),
            holderId: String(base!.holderId ?? before.holderId),
            containerId: String(base!.containerId ?? before.containerId),
          }
      const desired = { ...basePlacement }
      if (!create) {
        for (const key of placementKeys) {
          if (!Object.hasOwn(values, key)) continue
          if (!Object.hasOwn(base!, key) && values[key] !== before[key]) throw new TypeError('缺少编辑前的值：' + key)
          if (!same(base![key], values[key])) desired[key] = String(values[key])
        }
        placementEdited = placementKeys.some(
          key =>
            Object.hasOwn(values, key) &&
            (Object.hasOwn(base!, key) ? !same(base![key], values[key]) : values[key] !== before[key]),
        )
        if (
          placementEdited &&
          (!Object.hasOwn(base!, 'holderId') || !Object.hasOwn(base!, 'containerId')) &&
          (before.holderId || before.containerId)
        )
          throw new EditConflict(id + '/placement', basePlacement, before, desired)
      } else {
        for (const key of placementKeys) desired[key] = String(values[key] ?? '')
        placementEdited = true
      }
      if (placementEdited) {
        if (desired.holderId && desired.containerId) {
          const changedHolder = create || !same(basePlacement.holderId, desired.holderId)
          const changedContainer = create || !same(basePlacement.containerId, desired.containerId)
          if (changedHolder && !changedContainer) desired.containerId = ''
          else if (changedContainer && !changedHolder) desired.holderId = ''
          else throw new TypeError('物品不能同时由角色和容器保管')
        }
        const changedLocation = desired.locationId !== before.locationId
        if (desired.holderId || desired.containerId) {
          const expected = parentLocation(records, desired)
          if (expected) {
            if (changedLocation && desired.locationId !== expected)
              throw new TypeError('物品地点必须与所选保管人或容器所在地点一致')
            desired.locationId = expected
          } else if (!desired.locationId) {
            throw new TypeError('保管人没有开局地点时，请保留或选择物品的起始地点')
          }
        }
        const availableLocations = new Set(
          records.filter(record => record.kind === 'location').map(record => record.id),
        )
        if (!desired.locationId || !availableLocations.has(desired.locationId))
          throw new TypeError('物品起始地点引用无效，请选择已有地点')
        if (!create) {
          for (const key of placementKeys) {
            if (!same(before[key], basePlacement[key]) && !same(before[key], desired[key]))
              throw new EditConflict(id + '/placement', basePlacement, before, desired)
          }
        }
        for (const key of placementKeys) updates[key] = desired[key]
      }
    }
    for (const [key, next] of Object.entries(updates)) {
      const field = fields[kind].find(f => f.key === key)!
      if (
        !create &&
        !Object.hasOwn(base!, key) &&
        !(kind === 'item' && placementKeys.some(k => k === key) && same(current?.values[key] ?? '', next))
      )
        throw new TypeError('缺少编辑前的值：' + field.label)
      if (!create && same(base![key], next)) continue
      const now = current?.values[key] ?? null
      if (kind !== 'item' || !placementKeys.some(k => k === key))
        if (!create && !same(now, base![key]) && !same(now, next))
          throw new EditConflict(id + '/' + key, base![key], now, next)
      if (same(now, next)) continue
      if (field.reference) {
        const allowed = new Set(referenceCandidates(records, kind, key).map(v => v.id))
        for (const ref of Array.isArray(next) ? next : next ? [next] : [])
          if (!allowed.has(ref)) throw new TypeError(field.label + '：不适用的引用 ' + ref)
      }
      if (kind === 'item' && key === 'access') {
        const access = accessSource(String(next))
        if (access) row.access = access
        else delete row.access
      } else if (kind !== 'item' || (key !== 'holderId' && key !== 'containerId')) put(row, key, next)
      changes.push({ field: key, before: now, after: next })
    }
    if (kind === 'item' && placementEdited) {
      const placement = updates as Values & Placement
      // The source may have omitted a location or retained a fallback from an earlier parent.
      row.locationId = placement.locationId
      if (placement.holderId) row.parent = { kind: 'character', id: placement.holderId }
      else if (placement.containerId) row.parent = { kind: 'entity', id: placement.containerId }
      else if ((row.parent as Row | undefined)?.kind === 'location')
        row.parent = { kind: 'location', id: placement.locationId }
      else delete row.parent
    }
    if (kind === 'character' && current?.values.initialLocationId && !row.initialLocationId) {
      const held = records.filter(r => r.kind === 'item' && r.values.holderId === id)
      for (const file of new Set(held.map(r => r.file))) {
        const dependent = (read(root, file).entities as Row[]).find(r => {
          const parent = r.parent as Row | undefined
          return r.locationId === undefined && parent?.kind === 'character' && parent.id === id
        })
        if (dependent)
          throw new TypeError(
            '物品「' + (dependent.name ?? dependent.entityId) + '」依赖此角色的起始地点，请先更改物品归属。',
          )
      }
    }
    if (create) rows.push(row)
    if (kind === 'scene' && row.lifecycle === 'active') {
      const other = records.find(
        r =>
          r.kind === 'scene' &&
          r.id !== id &&
          r.values.lifecycle === 'active' &&
          (r.values.participantIds as string[]).some(
            x => Array.isArray(row.participantIds) && row.participantIds.includes(x),
          ),
      )
      if (other) throw new TypeError('角色已在另一个启用的场景中：' + other.name)
    }
    if (kind === 'item') {
      const allEntityDocuments: EntityDocument[] = m.entityFiles.map(entityFile => ({
        file: entityFile,
        doc: entityFile === file ? doc : read(root, entityFile),
      }))
      if (!existingFile) allEntityDocuments.push({ file, doc })
      const allCharacters = records
        .filter(r => r.kind === 'character')
        .map(r => ({
          characterId: r.id,
          initialLocationId: String(r.values.initialLocationId || '') || null,
        }))
      const locations = new Set(records.filter(record => record.kind === 'location').map(record => record.id))
      validateEntityDocuments(allEntityDocuments, allCharacters, locations, placementEdited ? id : undefined)
    } else layout.parse(doc, file)
    if (kind === 'slot') {
      const changesToWrite = planPlayerSelection(root, records, file, doc, String(row.characterId), changes.length > 0)
      if (pending) pending.push(...changesToWrite)
      else publishPlayerSelection(root, changesToWrite)
    } else if (changes.length || create) atomicJson(root, file, doc)
    if (!existingFile) {
      try {
        const sourceManifest = read(root, manifestFile)
        sourceManifest[layout.files] = [file]
        atomicJson(root, manifestFile, sourceManifest)
      } catch (err) {
        rmSync(packPath(root, file), { force: true })
        throw err
      }
    }
    const saved = toRecord(
      kind,
      file,
      row,
      kind === 'item' ? String(placementEdited ? updates.locationId : current?.values.locationId) : undefined,
    )
    const undo =
      body.withUndo === true && current
        ? {
            kind,
            id,
            base: saved.values,
            values: Object.fromEntries(changes.map(c => [c.field, current.values[c.field]!])),
          }
        : undefined
    return { saved, changes, undo }
  } catch (error) {
    if (error instanceof EditConflict && base) error.recordCandidate = { base, values }
    throw error
  }
}
