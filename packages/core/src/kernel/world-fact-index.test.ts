import { expect, it } from 'vitest'
import { brandId, type StoredWorldEvent, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import {
  adjudicateItemChanges,
  assertPhysicalEffects,
  itemIsReachable,
  ruledItemChanges,
} from '../application/item-effects.ts'
import { extendCommitted, withDrafts } from '../store/event-read-scope.ts'
import { currentCharacterLifecycle, currentEntityState, currentLocation, interactionFacts } from './rulebook.ts'
import {
  MAX_CONTAINER_DEPTH,
  objectFact,
  objectPerception,
  worldFactIndex,
  worldFactOverlay,
  type ObjectFact,
} from './world-fact-index.ts'

const { manifest } = frozenInteractionWorld()
const actorId = 'character:player'
const peer = 'character:npc'
const room = 'location:room'
const next = 'location:next'
const entityId = 'entity:cup'
const interactionId = 'take'
const draft = (eventType: string, data: WorldJsonObject): WorldEventDraft => ({ eventType, eventVersion: 1, data })
const ground = { entityId, kind: 'cup', locationId: room, holderId: null }
const initial = [
  draft('character.created', { characterId: actorId, locationId: room }),
  draft('character.upsert', { characterId: peer, locationId: room }),
  draft('entity.upsert', ground),
]
const take = draft('entity.taken', { entityId, characterId: actorId, fromLocationId: room })
const give = draft('entity.transferred', {
  entityId,
  characterId: actorId,
  interactionId,
  fromLocationId: null,
  fromHolderId: actorId,
  toLocationId: null,
  toHolderId: peer,
})
const move = draft('character.moved', { characterId: actorId, fromLocationId: room, toLocationId: next })

it('按每个事件前缀还原角色与物品，旧入口只返回直接归属', () => {
  const events = [...initial]
  const held = { ...ground, holderId: actorId, locationId: null }
  const check = (expected: typeof ground | typeof held, locationId: string, lifecycle: string) => {
    const index = worldFactIndex(events)
    const legacy = interactionFacts(events)
    expect(index.actor(actorId)).toEqual({ characterId: actorId, locationId, lifecycle })
    expect(legacy.location(actorId)).toBe(locationId)
    expect(legacy.lifecycle(actorId)).toBe(lifecycle)
    expect(currentLocation(events, actorId)).toBe(locationId)
    expect(currentCharacterLifecycle(events, actorId)).toBe(lifecycle)
    expect(index.object(entityId)).toMatchObject(expected)
    expect(legacy.entity(entityId)).toStrictEqual(expected)
    expect(currentEntityState(events, entityId)).toStrictEqual(expected)
  }
  check(ground, room, 'active')
  events.push(take)
  check(held, room, 'active')
  events.push(move)
  check(held, next, 'active')
  expect(worldFactIndex(events).effectiveCustody(entityId)).toEqual({
    holderId: actorId,
    locationId: next,
    depth: 0,
    ancestorEntityIds: [],
  })
  events.push(draft('character.lifecycle-changed', { characterId: actorId, lifecycleState: 'dead' }))
  check(held, next, 'dead')
  events.push(give)
  check({ ...held, holderId: peer }, next, 'dead')
  expect(worldFactIndex(events).directCustody(entityId)).toEqual({ kind: 'character', id: peer })
})

it('可见需要同地见证，直接接触仍接受物理裁定提供的同场名单', () => {
  const local = worldFactIndex(initial)
  expect(local.isObjectVisibleTo(actorId, entityId, [])).toBe(true)
  expect(local.isObjectReachableBy(actorId, entityId, [])).toBe(true)
  expect(local.isObjectReachableBy('missing', entityId, [])).toBe(false)
  expect(local.isObjectVisibleTo(actorId, 'missing', [])).toBe(false)
  const events = [...initial, take, give]
  const facts = worldFactIndex(events)
  const witness = { witnessedHolderId: peer }
  expect(facts.isObjectVisibleTo(peer, entityId, [])).toBe(true)
  expect(facts.isObjectVisibleTo(actorId, entityId, [peer])).toBe(false)
  expect(facts.isObjectVisibleTo(actorId, entityId, [], witness)).toBe(false)
  expect(facts.isObjectVisibleTo(actorId, entityId, [peer], witness)).toBe(true)
  expect(facts.isObjectReachableBy(actorId, entityId, [])).toBe(false)
  expect(facts.isObjectReachableBy(actorId, entityId, [peer])).toBe(true)
  events.push(move)
  expect(worldFactIndex(events).isObjectVisibleTo(actorId, entityId, [peer], witness)).toBe(false)
  expect(itemIsReachable(events, actorId, entityId, [peer])).toBe(true)
})

const open = { open: true, transparent: false }
const nested = (id: string, parent: string) => objectFact(id, 'box', { kind: 'entity', id: parent }, open)
function perception(...rows: ObjectFact[]) {
  const objects = new Map(rows.map(row => [row.entityId, row]))
  return objectPerception(
    id => objects.get(id),
    () => room,
  )
}

it.each([
  [true, false, true, true],
  [false, true, true, false],
  [false, false, false, false],
])('逐层限制视野和接触，外箱开启 %s、透明 %s', (isOpen, transparent, visible, reachable) => {
  const key = objectFact('key', 'key', { kind: 'entity', id: 'inner' })
  const box = objectFact('outer', 'box', { kind: 'character', id: actorId }, { open: isOpen, transparent })
  const view = perception(key, nested('inner', 'outer'), box)
  expect(key).toMatchObject({ holderId: null, locationId: null })
  expect(view.directCustody('key')).toEqual({ kind: 'entity', id: 'inner' })
  expect(view.effectiveCustody('key')).toEqual({
    holderId: actorId,
    locationId: room,
    depth: 2,
    ancestorEntityIds: ['inner', 'outer'],
  })
  expect(view.isObjectVisibleTo(actorId, 'key', [])).toBe(visible)
  expect(view.isObjectReachableBy(actorId, 'key', [])).toBe(reachable)
  expect(view.isObjectReachableBy(peer, 'key', [actorId])).toBe(false)
})

it('允许四层容器，拒绝第五层、循环和悬空父节点', () => {
  const rows = [nested('key', '1'), nested('1', '2'), nested('2', '3'), nested('3', '4')]
  const root = (id: string) => objectFact(id, 'box', { kind: 'location', id: room }, open)
  const limit = perception(...rows, root('4'))
  expect(MAX_CONTAINER_DEPTH).toBe(4)
  expect(limit.effectiveCustody('key')?.depth).toBe(4)
  expect(limit.isObjectReachableBy(actorId, 'key', [])).toBe(true)
  for (const view of [
    perception(...rows, nested('4', '5'), root('5')),
    perception(...rows, nested('4', '2')),
    perception(nested('key', 'key')),
    perception(...rows),
  ]) {
    expect(view.effectiveCustody('key')).toBeUndefined()
    expect(view.isObjectVisibleTo(actorId, 'key', [])).toBe(false)
    expect(view.isObjectReachableBy(actorId, 'key', [])).toBe(false)
  }
})

function stored(event: WorldEventDraft, ordinal: number): StoredWorldEvent {
  return {
    ...event,
    address: manifest.address,
    seq: ordinal + 1,
    tick: 0,
    previousHash: 'genesis',
    eventHash: 'sha256:fixture',
    transactionId: brandId('transaction:fixture', 'TransactionId'),
    eventOrdinal: ordinal,
  }
}

it('错误与实体绑定，单查不被其他损坏事件阻断，完整快照拒绝首个错误', () => {
  const bad = draft('entity.taken', { characterId: actorId, entityId: 'bad', fromLocationId: room })
  const history = [
    ...initial,
    bad,
    draft('entity.upsert', { ...ground, entityId: 'bad' }),
    draft('entity.upsert', { entityId: 'other' }),
  ]
  for (const events of [history, extendCommitted([], history.map(stored))]) {
    expect(currentLocation(events, actorId)).toBe(room)
    expect(currentEntityState(events, entityId)).toEqual(ground)
    expect(() => currentEntityState(events, 'bad')).toThrow('entity.taken for bad violates the entity event prefix')
    expect(() => currentEntityState(events, 'other')).toThrow('entity.upsert for other is malformed')
    expect(() => interactionFacts(events)).toThrow('entity.taken for bad')
    expect(() => worldFactIndex(events).objects()).toThrow('entity.taken for bad')
  }
})

it('已提交前缀只读一次，扩展和草稿重算不污染基线或兄弟分支', () => {
  let reads = 0
  const history = extendCommitted(
    [],
    initial.map((event, i) =>
      Object.freeze({
        ...stored(event, i),
        get data() {
          reads++
          return event.data
        },
      }),
    ),
  )
  const index = worldFactIndex(history)
  expect(Reflect.set(index.actor(actorId)!, 'locationId', next)).toBe(false)
  expect(Reflect.set(index.objects()[0]!, 'holderId', peer)).toBe(false)
  expect(Reflect.set(index.directCustody(entityId)!, 'id', next)).toBe(false)
  expect(Reflect.set(currentEntityState(history, entityId)!, 'holderId', peer)).toBe(true)
  const held = extendCommitted(history, [stored(take, history.length)])
  const sibling = extendCommitted(history, [stored(move, history.length)])
  expect(worldFactIndex(held).object(entityId)?.holderId).toBe(actorId)
  expect(worldFactIndex(sibling).location(actorId)).toBe(next)
  expect(worldFactIndex(sibling).object(entityId)?.locationId).toBe(room)
  const data = { characterId: actorId, toLocationId: next }
  const staged = withDrafts(held, [draft('character.moved', data)])
  const first = worldFactIndex(staged)
  data.toLocationId = room
  expect(worldFactIndex(staged).effectiveCustody(entityId)?.locationId).toBe(room)
  expect(first.effectiveCustody(entityId)?.locationId).toBe(next)
  const item = { ...ground, kind: 'empty' }
  const changed = withDrafts(history, [draft('entity.upsert', item)])
  const empty = worldFactIndex(changed)
  item.kind = 'full'
  expect(worldFactIndex(changed).object(entityId)?.kind).toBe('full')
  expect(empty.object(entityId)?.kind).toBe('empty')
  expect(worldFactIndex(history)).toBe(index)
  expect(index.location(actorId)).toBe(room)
  expect(index.object(entityId)).toMatchObject(ground)
  expect(reads).toBe(initial.length)
})

it('候选逐步校验移动、连续交接、改外观，冲突报告最近一次保管人', () => {
  const input = { manifest, actorId, events: initial }
  const verify = (...drafts: WorldEventDraft[]) => assertPhysicalEffects({ ...input, drafts })
  const back = draft('character.moved', { characterId: actorId, fromLocationId: next, toLocationId: room })
  const changed = draft('entity.upsert', { entityId, kind: 'empty', locationId: null, holderId: peer })
  expect(() => verify(move, back, take, give, changed)).not.toThrow()
  expect(() => verify(move, move)).toThrow('character.moved does not start from the current location')
  expect(() => verify(take, give, give)).toThrow(
    'effect on entity:cup contradicts committed custody: it is at character:npc',
  )
  expect(() => verify(take, changed)).toThrow(
    'effect on entity:cup contradicts committed custody: an upsert cannot move it',
  )
  expect(() => verify(take)).not.toThrow()
})

it('三条批量路径各只读取一次普通数组历史，后续变化沿用最新归属', () => {
  let reads = 0
  const events = initial.map(event => ({
    ...event,
    get data() {
      reads++
      return event.data
    },
  }))
  const input = { manifest, events, actorId, interactionId, entityIds: [entityId], sceneIds: [actorId, peer] }
  const value = [
    { entityId, to: { holderId: peer } },
    { entityId, kind: 'empty' },
  ]
  const changes = adjudicateItemChanges({ ...input, value })
  expect(changes[1]?.data).toEqual({ entityId, kind: 'empty', holderId: peer, locationId: null })
  expect(reads).toBe(initial.length)
  const drafts = ruledItemChanges({ ...input, value: [...value, { entityId, to: { locationId: next } }] })
  expect(drafts[2]?.data).toMatchObject({ fromHolderId: peer, toLocationId: next })
  expect(reads).toBe(initial.length * 2)
  assertPhysicalEffects({ ...input, drafts })
  expect(reads).toBe(initial.length * 3)
})

it('创世容器与旧式外观事件共用父指针，不能改模板、开箱或偷移', () => {
  const parent = { kind: 'character', id: actorId } as const
  const box = { entityId: 'box', kind: 'wood', parent, templateId: 'crate', name: '木箱', access: open }
  const events = [...initial, draft('entity.upsert', box)]
  const overlay = worldFactOverlay(events)
  overlay.step(draft('entity.upsert', { entityId: 'box', kind: 'painted', holderId: actorId, locationId: null }))
  expect(overlay.object('box')).toMatchObject({ ...box, kind: 'painted', holderId: actorId, locationId: null })
  expect(Object.isFrozen(overlay.object('box')?.access)).toBe(true)
  for (const override of [
    { templateId: 'other' },
    { access: { ...open, open: false } },
    { parent: { kind: 'character', id: peer } },
  ]) {
    const event = draft('entity.upsert', { ...box, ...override })
    expect(() => overlay.step(event)).toThrow()
    expect(() => worldFactIndex([...events, event]).assertValid()).toThrow()
  }
  expect(overlay.childrenOf(parent)).toEqual([overlay.object('box')])
})

it('候选与已提交分叉的子项索引及墓碑互不污染', () => {
  const parent = { kind: 'location', id: room } as const
  const box = { kind: 'entity', id: 'box' } as const
  const create = draft('entity.created', { entityId: box.id, kind: 'wood', templateId: 'crate', parent, access: open })
  const put = draft('entity.reparented', {
    entityId,
    characterId: actorId,
    interactionId,
    fromParent: parent,
    toParent: box,
  })
  const remove = draft('entity.removed', { entityId: box.id, fromParent: parent })
  const history = extendCommitted([], [...initial, create].map(stored))
  const base = worldFactIndex(history)
  const staged = worldFactOverlay(history)
  const sibling = staged.fork()
  sibling.step(remove)
  staged.step(put)
  expect(staged.childrenOf(box)).toEqual([staged.object(entityId)])
  expect(staged.visibleChildrenOf(actorId, box.id, [])).toEqual([staged.object(entityId)])
  expect(staged.visibleChildrenOf('missing', box.id, [])).toEqual([])
  expect(staged.liveObjectCount()).toBe(2)
  expect(sibling.object(box.id)).toBeUndefined()
  expect(sibling.isTombstone(box.id)).toBe(true)
  expect(sibling.liveObjectCount()).toBe(1)
  expect(() => sibling.step(create)).toThrow('tombstone')
  const deleted = worldFactIndex(extendCommitted(history, [stored(remove, history.length)]))
  const loaded = worldFactIndex(extendCommitted(history, [stored(put, history.length)]))
  expect(deleted.childrenOf(parent)).toEqual([base.object(entityId)])
  expect(loaded.childrenOf(box)).toEqual(staged.childrenOf(box))
  expect(base.childrenOf(parent)).toHaveLength(2)
  expect(base.childrenOf(box)).toEqual([])
  expect(base.isTombstone(box.id)).toBe(false)
})
