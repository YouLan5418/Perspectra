import type { RulebookEvent, WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { foldEvents } from '../store/event-read-scope.ts'

export const MAX_CONTAINER_DEPTH = 4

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
  readonly access?: ObjectAccess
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
export function objectFact(entityId: string, kind: string, parent: ObjectParent, access?: ObjectAccess): ObjectFact {
  return Object.freeze({
    entityId,
    kind,
    parent: Object.freeze({ ...parent }),
    holderId: parent.kind === 'character' ? parent.id : null,
    locationId: parent.kind === 'location' ? parent.id : null,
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

function objectAfter(
  state: ObjectFact | undefined,
  entityId: string,
  type: string,
  data: WorldJsonObject,
): ObjectFact | string {
  if (type === 'entity.upsert') {
    const held = typeof data.holderId === 'string'
    if (typeof data.kind !== 'string' || (held ? data.locationId !== null : typeof data.locationId !== 'string'))
      return `entity.upsert for ${entityId} is malformed`
    return objectFact(
      entityId,
      data.kind,
      held ? { kind: 'character', id: data.holderId as string } : { kind: 'location', id: data.locationId as string },
    )
  }
  if (
    type === 'entity.transferred' &&
    state &&
    state.locationId === data.fromLocationId &&
    state.holderId === data.fromHolderId &&
    typeof data.characterId === 'string' &&
    typeof data.interactionId === 'string'
  ) {
    if (typeof data.toLocationId === 'string' && data.toHolderId === null)
      return objectFact(entityId, state.kind, { kind: 'location', id: data.toLocationId })
    if (data.toLocationId === null && typeof data.toHolderId === 'string')
      return objectFact(entityId, state.kind, { kind: 'character', id: data.toHolderId })
  }
  if (
    type === 'entity.taken' &&
    state &&
    typeof data.characterId === 'string' &&
    typeof data.fromLocationId === 'string' &&
    state.holderId === null &&
    state.locationId === data.fromLocationId
  )
    return objectFact(entityId, state.kind, { kind: 'character', id: data.characterId })
  return `${type} for ${entityId} violates the entity event prefix`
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
}

interface Snapshot {
  actors: Map<string, ActorFact>
  objects: Map<string, ObjectFact | string>
  firstError?: string
}

// 已提交前缀只在首次修改时复制对应的表。候选批次使用空表，按需回查只读基线。
function step(state: Snapshot, event: RulebookEvent, previous?: Snapshot, base?: WorldFactIndex) {
  const data = worldJsonObject(event.data)
  if (!data) return
  const { characterId, entityId } = data
  const type = event.eventType
  if (typeof characterId === 'string' && type.startsWith('character.')) {
    const next = actorAfter(state.actors.get(characterId) ?? base?.actor(characterId), characterId, type, data)
    if (!next) return
    if (state.actors === previous?.actors) state.actors = new Map(state.actors)
    state.actors.set(characterId, next)
  } else if (
    typeof entityId === 'string' &&
    (type === 'entity.upsert' || type === 'entity.transferred' || type === 'entity.taken')
  ) {
    const current = state.objects.get(entityId) ?? base?.object(entityId)
    if (typeof current === 'string') return
    const next = objectAfter(current, entityId, type, data)
    // 单点读取只报告该实体的首个错误，全量交互快照仍按事件顺序拒绝整个损坏前缀。
    if (typeof next === 'string') {
      if (base) throw new TypeError(next)
      state.firstError ??= next
    }
    if (state.objects === previous?.objects) state.objects = new Map(state.objects)
    state.objects.set(entityId, next)
  }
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
    ...objectPerception(object, location),
  })
}

const fold = foldEvents<{ state: Snapshot; index: WorldFactIndex }>((previous, events, start) => {
  const state: Snapshot = previous ? { ...previous.state } : { actors: new Map(), objects: new Map() }
  for (let i = start; i < events.length; i++) step(state, events[i]!, previous?.state)
  return { state, index: readIndex(state) }
})

export function worldFactIndex(events: readonly RulebookEvent[]): WorldFactIndex {
  return fold(events).index
}

/** 一批候选独享稀疏变更表，失败直接丢弃，不写回历史前缀。 */
export function worldFactOverlay(events: readonly RulebookEvent[]) {
  const base = worldFactIndex(events)
  const state: Snapshot = { actors: new Map(), objects: new Map() }
  const location = (id: string) => (state.actors.get(id) ?? base.actor(id))?.locationId
  const object = (id: string) => {
    const value = state.objects.get(id)
    return typeof value === 'object' ? value : base.object(id)
  }
  return {
    location,
    object,
    ...objectPerception(object, location),
    step: (draft: RulebookEvent) => step(state, draft, undefined, base),
  }
}
