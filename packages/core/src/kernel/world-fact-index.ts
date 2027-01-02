import type { RulebookEvent, WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { foldEvents } from '../store/event-read-scope.ts'

export const MAX_CONTAINER_DEPTH = 4
export const MAX_CONTAINER_DIRECT_CHILDREN = 64
export const MAX_LIVE_ENTITIES = 512
export const MAX_CREATED_ENTITIES_PER_ACTION = 8
export const MAX_CONTEXT_VISIBLE_ITEMS = 32

export interface ObjectParent {
  readonly kind: 'location' | 'character' | 'entity'
  readonly id: string
}

export interface ObjectAccess {
  readonly open: boolean
  readonly transparent: boolean
}

export interface ObjectFact {
  readonly entityId: string
  readonly kind: string
  readonly parent: ObjectParent
  readonly holderId: string | null
  readonly locationId: string | null
  readonly templateId?: string
  readonly name?: string
  readonly access?: ObjectAccess
  readonly externalRef?: { readonly capability: string; readonly externalId: string }
}

export interface ActorFact {
  readonly characterId: string
  readonly locationId: string | undefined
  readonly lifecycle: 'active' | 'incapacitated' | 'dead' | 'departed' | undefined
}

export interface EffectiveCustody {
  readonly holderId: string | null
  readonly locationId: string | null
  readonly depth: number
  readonly ancestorEntityIds: readonly string[]
}

export function worldJsonObject(value: WorldJsonValue): Record<string, WorldJsonValue> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, WorldJsonValue>)
    : undefined
}

// 兼容字段只描述直接父节点，容器内的物品不继承外层角色的持有见证。
export function objectFact(
  entityId: string,
  kind: string,
  parent: ObjectParent,
  access?: ObjectAccess,
  metadata?: Pick<ObjectFact, 'templateId' | 'name' | 'externalRef'>,
): ObjectFact {
  return Object.freeze({
    entityId,
    kind,
    parent: Object.freeze({ ...parent }),
    holderId: parent.kind === 'character' ? parent.id : null,
    locationId: parent.kind === 'location' ? parent.id : null,
    ...(metadata?.name !== undefined && { name: metadata.name }),
    ...(metadata?.templateId !== undefined && { templateId: metadata.templateId }),
    ...(metadata?.externalRef !== undefined && { externalRef: Object.freeze({ ...metadata.externalRef }) }),
    ...(access && { access: Object.freeze({ ...access }) }),
  })
}

function actorAfter(previous: ActorFact | undefined, characterId: string, type: string, data: WorldJsonObject) {
  let locationId = previous?.locationId
  let lifecycle = previous?.lifecycle
  if (type === 'character.upsert' || type === 'character.created') {
    if (typeof data.locationId === 'string') locationId = data.locationId
    lifecycle ??= 'active'
  } else if (type === 'character.moved' && typeof data.toLocationId === 'string') {
    locationId = data.toLocationId
  } else if (type === 'character.lifecycle-changed') {
    const value = data.lifecycleState
    if (value === 'active' || value === 'incapacitated' || value === 'dead' || value === 'departed') lifecycle = value
  }
  if (locationId === previous?.locationId && lifecycle === previous?.lifecycle) return undefined
  return Object.freeze({ characterId, locationId, lifecycle })
}

function parentOf(value: WorldJsonValue | undefined): ObjectParent | undefined {
  const row = value && worldJsonObject(value)
  if (!row || typeof row.id !== 'string' || !row.id.trim()) return
  const { kind, id } = row
  if (kind === 'entity' || kind === 'character' || kind === 'location') return { kind, id }
}

function sameParent(a: ObjectParent, b: ObjectParent | undefined) {
  return a.kind === b?.kind && a.id === b.id
}

function objectAfter(
  state: ObjectFact | undefined,
  entityId: string,
  type: string,
  data: WorldJsonObject,
): ObjectFact | string | null {
  const malformed = `${type} for ${entityId} is malformed`
  const invalid = `${type} for ${entityId} violates the entity event prefix`
  if (type === 'entity.upsert' || type === 'entity.created') {
    if (type === 'entity.created' && state) return `entity already exists: ${entityId}`
    let parent = parentOf(data.parent)
    if (type === 'entity.upsert' && data.parent === undefined) {
      if (typeof data.holderId === 'string' && data.locationId === null)
        parent = { kind: 'character', id: data.holderId }
      else if (data.holderId == null && typeof data.locationId === 'string')
        parent = { kind: 'location', id: data.locationId }
    }
    if (!parent || typeof data.kind !== 'string') return malformed
    if (state && !sameParent(state.parent, parent))
      return `effect on ${entityId} contradicts committed custody: an upsert cannot move it`
    const templateId = data.templateId === undefined ? state?.templateId : data.templateId
    const name = data.name === undefined ? state?.name : data.name
    if (
      (type === 'entity.created' && !templateId) ||
      (templateId !== undefined && typeof templateId !== 'string') ||
      (name !== undefined && typeof name !== 'string')
    )
      return malformed
    if (state && templateId !== state.templateId) return 'entity.upsert cannot change templateId'
    let access = state?.access
    if (data.access !== undefined) {
      const row = worldJsonObject(data.access)
      if (typeof row?.open !== 'boolean' || typeof row.transparent !== 'boolean') return malformed
      if (state && (access?.open !== row.open || access.transparent !== row.transparent))
        return 'entity.upsert cannot change access'
      access = { open: row.open, transparent: row.transparent }
    }
    let externalRef = state?.externalRef
    if (data.externalRef !== undefined) {
      if (type !== 'entity.created') return 'only entity.created may declare externalRef'
      const ref = worldJsonObject(data.externalRef)
      if (
        typeof ref?.capability !== 'string' ||
        !ref.capability.trim() ||
        typeof ref.externalId !== 'string' ||
        !ref.externalId.trim()
      )
        return malformed
      externalRef = { capability: ref.capability, externalId: ref.externalId }
    }
    return objectFact(entityId, data.kind, parent, access, {
      ...(templateId !== undefined && { templateId }),
      ...(name !== undefined && { name }),
      ...(externalRef !== undefined && { externalRef }),
    })
  }
  if (!state) return invalid
  const move = (parent: ObjectParent) => objectFact(entityId, state.kind, parent, state.access, state)
  if (type === 'entity.reparented' || type === 'entity.removed') {
    if (!sameParent(state.parent, parentOf(data.fromParent))) return `${invalid}: fromParent mismatch`
    if (type === 'entity.removed') return null
    const parent = parentOf(data.toParent)
    const hasActorOrModule =
      (typeof data.characterId === 'string' && data.characterId.trim().length > 0) ||
      (typeof data.sourceModuleId === 'string' && data.sourceModuleId.trim().length > 0)
    return parent && hasActorOrModule && typeof data.interactionId === 'string' ? move(parent) : malformed
  }
  if (type === 'entity.access-changed') {
    if (
      !state.access ||
      state.access.open !== data.fromOpen ||
      typeof data.toOpen !== 'boolean' ||
      data.toOpen === data.fromOpen
    )
      return `${invalid}: invalid container or fromOpen`
    return objectFact(
      entityId,
      state.kind,
      state.parent,
      { open: data.toOpen, transparent: state.access.transparent },
      state,
    )
  }
  if (
    type === 'entity.transferred' &&
    state.parent.kind !== 'entity' &&
    state.locationId === data.fromLocationId &&
    state.holderId === data.fromHolderId &&
    typeof data.characterId === 'string' &&
    typeof data.interactionId === 'string'
  ) {
    if (typeof data.toLocationId === 'string' && data.toHolderId === null)
      return move({ kind: 'location', id: data.toLocationId })
    if (data.toLocationId === null && typeof data.toHolderId === 'string')
      return move({ kind: 'character', id: data.toHolderId })
  }
  if (
    type === 'entity.taken' &&
    typeof data.characterId === 'string' &&
    typeof data.fromLocationId === 'string' &&
    state.holderId === null &&
    state.locationId === data.fromLocationId
  )
    return move({ kind: 'character', id: data.characterId })
  return invalid
}

type Lookup = (entityId: string) => ObjectFact | undefined
type Location = (characterId: string) => string | undefined

/** 父链只沿实体向上，缺失父节点、成环、超深均不授予视野或接触权限。 */
export function objectPerception(object: Lookup, location: Location) {
  const directCustody = (id: string) => object(id)?.parent
  function trace(entityId: string, mode: 'custody' | 'visible' | 'reachable'): EffectiveCustody | undefined {
    let parent = directCustody(entityId)
    if (!parent) return undefined
    const ancestorEntityIds: string[] = []
    while (parent.kind === 'entity') {
      if (
        ancestorEntityIds.length >= MAX_CONTAINER_DEPTH ||
        parent.id === entityId ||
        ancestorEntityIds.includes(parent.id)
      )
        return undefined
      const container = object(parent.id)
      if (!container) return undefined
      const open = container.access?.open === true
      if (mode === 'reachable' && !open) return undefined
      if (mode === 'visible' && !open && container.access?.transparent !== true) return undefined
      ancestorEntityIds.push(parent.id)
      parent = container.parent
    }
    return {
      holderId: parent.kind === 'character' ? parent.id : null,
      locationId: parent.kind === 'location' ? parent.id : (location(parent.id) ?? null),
      depth: ancestorEntityIds.length,
      ancestorEntityIds,
    }
  }

  function isObjectVisibleTo(
    actorId: string,
    entityId: string,
    presentCharacterIds: readonly string[],
    options?: { readonly witnessedHolderId?: string | null },
  ) {
    const root = trace(entityId, 'visible')
    if (!root) return false
    if (root.holderId === actorId) return true
    if (root.locationId !== location(actorId)) return false
    return (
      root.holderId === null ||
      (root.holderId === options?.witnessedHolderId && presentCharacterIds.includes(root.holderId))
    )
  }

  function isObjectReachableBy(actorId: string, entityId: string, presentCharacterIds: readonly string[]) {
    const root = trace(entityId, 'reachable')
    if (!root) return false
    if (root.holderId === null) return root.locationId === location(actorId)
    // 旧物理裁定信任调用方给出的同场名单；该授权仅限直接持有，不向观察视图提供见证。
    return root.holderId === actorId || (root.depth === 0 && presentCharacterIds.includes(root.holderId))
  }
  return {
    directCustody,
    effectiveCustody: (id: string) => trace(id, 'custody'),
    isObjectVisibleTo,
    isObjectReachableBy,
  }
}

export interface WorldFactIndex extends Readonly<ReturnType<typeof objectPerception>> {
  readonly actor: (characterId: string) => ActorFact | undefined
  readonly location: Location
  readonly lifecycle: (characterId: string) => ActorFact['lifecycle']
  readonly object: Lookup
  readonly objects: () => readonly ObjectFact[]
  readonly assertValid: () => void
  readonly isTombstone: (entityId: string) => boolean
  readonly liveObjectCount: () => number
  readonly objectByExternalRef: (capability: string, externalId: string) => ObjectFact | undefined
  readonly hasExternalRef: (capability: string, externalId: string) => boolean
  readonly childrenOf: (parent: ObjectParent) => readonly ObjectFact[]
  readonly visibleChildrenOf: (
    actorId: string,
    containerEntityId: string,
    presentCharacterIds: readonly string[],
    options?: { readonly witnessedHolderId?: string | null },
  ) => readonly ObjectFact[]
}

interface Snapshot {
  actors: Map<string, ActorFact>
  objects: Map<string, ObjectFact | string>
  children: Map<string, Set<string>>
  tombstones: Set<string>
  externalRefs: Map<string, string>
  firstError?: string
}

function externalRefKey(capability: string, externalId: string) {
  return capability + '\u001f' + externalId
}

function parentKey(parent: ObjectParent) {
  return parent.kind + ':' + parent.id
}

// 只复制本批首次触碰的父节点集合，兄弟分支和已提交的旧前缀始终只读。
function editChildren(state: Snapshot, previous: Snapshot | undefined, parent: ObjectParent) {
  const key = parentKey(parent)
  if (state.children === previous?.children) state.children = new Map(state.children)
  let ids = state.children.get(key)
  if (!ids || ids === previous?.children.get(key)) {
    ids = new Set(ids)
    state.children.set(key, ids)
  }
  return ids
}

function placementError(state: Snapshot, next: ObjectFact) {
  let parent = next.parent
  if (parent.kind !== 'entity') return
  if ((state.children.get(parentKey(parent))?.size ?? 0) >= MAX_CONTAINER_DIRECT_CHILDREN)
    return 'container direct children limit exceeded'
  let depth = 0
  while (parent.kind === 'entity') {
    if (parent.id === next.entityId) return 'container cycle'
    const ancestor = state.objects.get(parent.id)
    if (!ancestor || typeof ancestor === 'string' || !ancestor.access) return 'parent is not a live container'
    if (++depth > MAX_CONTAINER_DEPTH) return 'container depth limit exceeded'
    parent = ancestor.parent
  }
  // 深度计容器层数，第四层仍允许放入普通物品。换父时必须连同整棵子树一起检查。
  function fits(node: ObjectFact, ancestors: number): boolean {
    if (!node.access) return true
    if (ancestors >= MAX_CONTAINER_DEPTH) return false
    const children = state.children.get('entity:' + node.entityId)
    if (children)
      for (const id of children) {
        const child = state.objects.get(id)
        if (!child || typeof child === 'string' || !fits(child, ancestors + 1)) return false
      }
    return true
  }
  if (!fits(next, depth)) return 'container depth limit exceeded'
}

const objectEvents = new Set([
  'entity.upsert',
  'entity.transferred',
  'entity.taken',
  'entity.created',
  'entity.removed',
  'entity.reparented',
  'entity.access-changed',
])

function step(state: Snapshot, event: RulebookEvent, previous?: Snapshot, candidate = false) {
  const data = worldJsonObject(event.data)
  const type = event.eventType
  if (type.startsWith('character.') && typeof data?.characterId === 'string') {
    const { characterId } = data
    const next = actorAfter(state.actors.get(characterId), characterId, type, data)
    if (!next) return
    if (state.actors === previous?.actors) state.actors = new Map(state.actors)
    state.actors.set(characterId, next)
    return
  }
  if (!objectEvents.has(type)) return
  if (typeof data?.entityId !== 'string') throw new TypeError(`${type} requires entityId`)
  const { entityId } = data
  const current = state.objects.get(entityId)
  if (typeof current === 'string') {
    if (candidate) throw new TypeError(current)
    return
  }
  let next = state.tombstones.has(entityId)
    ? `cannot reuse tombstoned entity: ${entityId}`
    : objectAfter(current, entityId, type, data)
  if (next === null && state.children.get('entity:' + entityId)?.size) next = 'cannot remove a non-empty container'
  if (next && typeof next !== 'string' && type === 'entity.created' && next.externalRef) {
    const refKey = externalRefKey(next.externalRef.capability, next.externalRef.externalId)
    if (state.externalRefs.has(refKey))
      next = `duplicate external object ref: ${next.externalRef.capability}/${next.externalRef.externalId}`
  }
  if (next && typeof next !== 'string' && !sameParent(next.parent, current?.parent)) {
    if (!current && state.objects.size >= MAX_LIVE_ENTITIES) next = 'live entity limit exceeded'
    else next = placementError(state, next) ?? next
  }
  // 单点读取只报告该实体的首个错误，全量快照按事件顺序拒绝整个损坏前缀。
  if (typeof next === 'string') {
    if (candidate) throw new TypeError(next)
    state.firstError ??= next
  } else {
    if (!current || !next || !sameParent(current.parent, next.parent)) {
      if (current) editChildren(state, previous, current.parent).delete(entityId)
      if (next) editChildren(state, previous, next.parent).add(entityId)
    }
    if (next && type === 'entity.created' && next.externalRef) {
      if (state.externalRefs === previous?.externalRefs) state.externalRefs = new Map(state.externalRefs)
      state.externalRefs.set(externalRefKey(next.externalRef.capability, next.externalRef.externalId), entityId)
    }
  }
  if (state.objects === previous?.objects) state.objects = new Map(state.objects)
  if (next === null) {
    state.objects.delete(entityId)
    state.children.delete('entity:' + entityId)
    if (state.tombstones === previous?.tombstones) state.tombstones = new Set(state.tombstones)
    state.tombstones.add(entityId)
  } else state.objects.set(entityId, next)
}

function readIndex(state: Snapshot): WorldFactIndex {
  const actor = (id: string) => state.actors.get(id)
  const location = (id: string) => actor(id)?.locationId
  const object = (id: string) => {
    const value = state.objects.get(id)
    if (typeof value === 'string') throw new TypeError(value)
    return value
  }
  const assertValid = () => {
    if (state.firstError !== undefined) throw new TypeError(state.firstError)
  }
  const perception = objectPerception(object, location)
  const childrenOf = (parent: ObjectParent) =>
    Array.from(state.children.get(parentKey(parent)) ?? [], id => object(id)!)
  return Object.freeze({
    actor,
    location,
    lifecycle: (id: string) => actor(id)?.lifecycle,
    object,
    assertValid,
    objects: () => {
      assertValid()
      return Array.from(state.objects.values()) as ObjectFact[]
    },
    isTombstone: (id: string) => state.tombstones.has(id),
    liveObjectCount: () => state.objects.size,
    objectByExternalRef: (capability: string, externalId: string) => {
      const entityId = state.externalRefs.get(externalRefKey(capability, externalId))
      return entityId === undefined ? undefined : object(entityId)
    },
    hasExternalRef: (capability: string, externalId: string) =>
      state.externalRefs.has(externalRefKey(capability, externalId)),
    childrenOf,
    visibleChildrenOf(
      actorId: string,
      id: string,
      present: readonly string[],
      options?: { readonly witnessedHolderId?: string | null },
    ) {
      const access = object(id)?.access
      if (!(access?.open || access?.transparent) || !perception.isObjectVisibleTo(actorId, id, present, options))
        return []
      return childrenOf({ kind: 'entity', id })
    },
    ...perception,
  })
}

const fold = foldEvents<{ state: Snapshot; index: WorldFactIndex }>((previous, events, start) => {
  const state: Snapshot = previous
    ? { ...previous.state }
    : { actors: new Map(), objects: new Map(), children: new Map(), tombstones: new Set(), externalRefs: new Map() }
  for (let i = start; i < events.length; i++) step(state, events[i]!, previous?.state)
  return { state, index: readIndex(state) }
})

export function worldFactIndex(events: readonly RulebookEvent[]): WorldFactIndex {
  return fold(events).index
}

interface FactOverlay extends WorldFactIndex {
  step(draft: RulebookEvent): void
  fork(): FactOverlay
}

function overlay(previous: Snapshot): FactOverlay {
  const state = { ...previous }
  return {
    ...readIndex(state),
    step: (draft: RulebookEvent) => step(state, draft, previous, true),
    fork() {
      // 分叉后的两个候选均在首次写入时复制，观察检查点不会串入后续变化。
      previous = { ...state }
      return overlay(previous)
    },
  }
}

/** 候选与已提交前缀共享只读表，首次写入才复制，失败时直接丢弃。 */
export function worldFactOverlay(events: readonly RulebookEvent[]) {
  return overlay(fold(events).state)
}
