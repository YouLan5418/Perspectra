import { expect, it } from 'vitest'
import {
  brandId,
  hashWorldJson,
  type StoredWorldEvent,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import {
  interactionHostSnapshot,
  MAX_CONTAINER_DIRECT_CHILDREN,
  MAX_CONTEXT_VISIBLE_ITEMS,
  MAX_CREATED_ENTITIES_PER_ACTION,
  MAX_LIVE_ENTITIES,
  SpeakMoveRulebook,
  worldFactIndex,
  worldFactOverlay,
} from '@perspectra/core/kernel'
import { frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { extendCommitted } from '../store/event-read-scope.ts'
import { characterVisibleItems } from './character-visible-items.ts'
import { actorTransfer, adjudicateItemChanges, assertPhysicalEffects, deterministicEntityId } from './item-effects.ts'
import { bindPlayerProvisional, provisionalReactionView } from './player-provisional.ts'
import { sceneAccess } from './scene-access.ts'

const world = frozenInteractionWorld()
const actor = brandId('character:player', 'CharacterId')
const npc = brandId('character:npc', 'CharacterId')
const room = { kind: 'location', id: 'location:room' }
const away = { kind: 'location', id: 'location:next' }
const held = { kind: 'character', id: actor }
const inside = (id: string) => ({ kind: 'entity', id })
const open = { open: true, transparent: false }
const closed = { open: false, transparent: false }
const glass = { open: false, transparent: true }
const manifest = {
  ...world.manifest,
  entities: [],
  entityTemplates: [
    { templateId: 'box', kind: '箱', access: open },
    { templateId: 'letter', kind: '信' },
  ],
}
const draft = (eventType: string, data: WorldJsonObject): WorldEventDraft => ({ eventType, eventVersion: 1, data })
const initial = [actor, npc].map(characterId => draft('character.created', { characterId, locationId: room.id }))
const create = (entityId: string, parent = room, access?: typeof open) =>
  draft('entity.created', {
    entityId,
    parent,
    templateId: access ? 'box' : 'letter',
    kind: access ? '箱' : '信',
    name: entityId + '名称',
    ...(access && { access }),
  })
const move = (entityId: string, fromParent: typeof room, toParent: typeof room, characterId: string = actor) =>
  draft('entity.reparented', { entityId, fromParent, toParent, characterId, interactionId: 'take' })
const toggle = (entityId: string, fromOpen = true) =>
  draft('entity.access-changed', { entityId, fromOpen, toOpen: !fromOpen })
const remove = (entityId: string, fromParent = room) => draft('entity.removed', { entityId, fromParent })
const validate = (
  events: readonly WorldEventDraft[],
  drafts: WorldEventDraft[],
  writeAuthority?: NonNullable<Parameters<typeof assertPhysicalEffects>[0]['writeAuthority']>,
) => assertPhysicalEffects({ manifest, events, drafts, ...(writeAuthority && { writeAuthority }) })
const read = (events: readonly WorldEventDraft[]) => characterVisibleItems(manifest, events, actor, [actor, npc])
const boxes = [
  create('a', room, open),
  create('b', inside('a'), open),
  create('c', inside('b'), open),
  create('d', inside('c'), open),
]
const key = create('key', inside('d'))

it('四层容器能装普通物品，禁止第五层、环、悬空、伪造来源与整棵子树超深', () => {
  validate(initial, [...boxes, key])
  const history = [...initial, ...boxes, key, create('extra', room, open)]
  expect(worldFactIndex(history).effectiveCustody('key')?.depth).toBe(4)
  for (const [event, error] of [
    [create('fifth', inside('d'), open), 'depth'],
    [move('a', room, inside('extra')), 'depth'],
    [move('a', room, inside('b')), 'cycle'],
    [move('b', inside('a'), inside('b')), 'cycle'],
    [move('key', room, held), 'fromParent'],
    [move('key', inside('d'), inside('missing')), 'live container'],
    [move('key', inside('d'), room, 'missing'), 'undeclared character'],
    [create('e', inside('key')), 'live container'],
    [create('e', { kind: 'location', id: 'unknown' }), 'undeclared location'],
    [create('e', { kind: 'character', id: 'unknown' }), 'undeclared character'],
    [draft('entity.upsert', { entityId: 'key', kind: '旧信', parent: inside('a') }), 'cannot move'],
    [
      draft('entity.transferred', {
        entityId: 'key',
        fromHolderId: null,
        fromLocationId: null,
        toHolderId: actor,
        toLocationId: null,
        interactionId: 'take',
        characterId: actor,
      }),
      'custody',
    ],
  ] as const)
    expect(() => validate(history, [event])).toThrow(error)
})

it('只移动根节点，直接持有与有效归属分离，子项跟随持有者移动', () => {
  const history = [...initial, ...boxes, key]
  const drafts = adjudicateItemChanges({
    events: history,
    actorId: actor,
    interactionId: 'take',
    sceneIds: [actor],
    entityIds: ['a'],
    value: [{ entityId: 'a', to: { holderId: actor } }],
  })
  expect(drafts).toHaveLength(1)
  expect(drafts[0]?.data).toMatchObject({ entityId: 'a', toHolderId: actor })
  const walk = draft('character.moved', { characterId: actor, fromLocationId: room.id, toLocationId: away.id })
  validate(history, [...drafts, walk])
  const facts = worldFactIndex([...history, ...drafts, walk])
  expect(facts.object('key')).toMatchObject({ parent: inside('d'), holderId: null, locationId: null })
  expect(facts.effectiveCustody('key')).toMatchObject({ holderId: actor, locationId: away.id })
  expect(facts.object('a')).toMatchObject({ access: open, templateId: 'box', name: 'a名称' })
  expect(facts.isObjectReachableBy(npc, 'key', [actor])).toBe(false)
  const take = adjudicateItemChanges({
    events: history,
    actorId: actor,
    interactionId: 'take',
    sceneIds: [actor],
    entityIds: ['key'],
    value: [{ entityId: 'key', to: { holderId: actor } }],
  })
  expect(take).toEqual([move('key', inside('d'), held)])
  validate(history, take)
})

it.each([
  [open, true, true],
  [glass, true, false],
  [closed, false, false],
] as const)('盒子 %j 的可见、可达与冻结交互授权分别计算', (access, visible, reachable) => {
  const events = [...initial, create('box', room, access), create('letter', inside('box'))]
  const facts = worldFactIndex(events)
  expect(facts.isObjectVisibleTo(actor, 'letter', [])).toBe(visible)
  expect(facts.isObjectReachableBy(actor, 'letter', [])).toBe(reachable)
  expect(facts.visibleChildrenOf(actor, 'box', []).length).toBe(Number(visible))
  const snapshot = interactionHostSnapshot(manifest, events, actor)
  expect(snapshot.authorizedTargets.some(target => target.id === 'letter')).toBe(reachable)
  expect(snapshot.authorizedTargets).toContainEqual(inside('box'))
  if (visible)
    expect(read(events).current).toContainEqual(
      expect.objectContaining({ entityId: 'letter', parent: inside('box'), reachable }),
    )
  else expect(JSON.stringify(read(events))).not.toContain('letter')
})

it('关箱或离场立即降级；暗改、移动、销毁与分叉都不刷新失权快照', () => {
  const base = [
    ...initial,
    create('cabinet', room, open),
    create('box', inside('cabinet'), glass),
    create('letter', inside('box')),
  ]
  const closedHistory = [...base, toggle('cabinet')]
  const hidden = read(closedHistory)
  expect(hidden.lastObserved).toContainEqual(
    expect.objectContaining({ entityId: 'letter', kind: '信', reachable: false, name: 'letter名称' }),
  )
  expect(hidden.current).toHaveLength(1)
  const changes = [
    draft('entity.upsert', { entityId: 'letter', kind: '机密', name: '秘密', parent: inside('box') }),
    move('letter', inside('box'), away),
    remove('letter', away),
  ]
  for (let i = 1; i <= changes.length; i++) expect(read([...closedHistory, ...changes.slice(0, i)])).toEqual(hidden)
  const leave = draft('character.moved', { characterId: actor, fromLocationId: room.id, toLocationId: away.id })
  expect(read([...base, leave]).lastObserved).toHaveLength(3)
  expect(read([...base, leave, changes[0]!])).toEqual(read([...base, leave]))
  const prefix = extendCommitted([], base.map(stored))
  expect(read(prefix).current).toHaveLength(3)
  const shut = extendCommitted(prefix, [stored(toggle('cabinet'), prefix.length)])
  expect(read(shut)).toEqual(hidden)
  expect(read(extendCommitted(shut, [stored(changes[0]!, shut.length)]))).toEqual(hidden)
  expect(read(extendCommitted(shut, [stored(toggle('cabinet', false), shut.length)]))).toEqual(read(base))
  expect(read(prefix)).toEqual(read(base))
})

it('伪造见证不能暴露关箱的子项，已授权动态交接离场后不因远处销毁而消失', () => {
  const transfer = {
    entityId: 'letter',
    characterId: npc,
    interactionId: 'take',
    fromLocationId: room.id,
    fromHolderId: null,
    toLocationId: null,
    toHolderId: npc,
  }
  const grant = draft('observation.upsert', {
    id: 'seen',
    value: { observerId: actor, content: { status: 'accepted', interaction: transfer } },
  })
  const hidden = [...initial, create('box', room, closed), create('letter', inside('box'))]
  expect(read([...hidden, grant])).toEqual(read(hidden))
  const history = [...initial, create('letter'), draft('entity.transferred', transfer), grant]
  expect(read(history).current).toHaveLength(1)
  const leave = draft('character.moved', { characterId: npc, fromLocationId: room.id, toLocationId: away.id })
  const departed = [...history, leave]
  expect(read(departed).lastObserved).toMatchObject([{ entityId: 'letter', holderId: npc }])
  expect(read([...departed, remove('letter', { kind: 'character', id: npc })])).toEqual(read(departed))
})

it('空箱可销毁，墓碑禁止重复创建和静态复活，写权依赖模板或实例而非外观', () => {
  const box = create('box1', room, open)
  const history = [...initial, box]
  const put = create('letter', inside('box1'))
  const destroy = remove('box1')
  expect(() => validate(history, [box])).toThrow('already exists')
  expect(() => validate(history, [put, destroy])).toThrow('non-empty')
  expect(() => validate(history, [remove('box1', away)])).toThrow('fromParent')
  expect(() => validate(history, [destroy, box])).toThrow('tombstone')
  expect(() =>
    worldFactOverlay([...history, destroy]).step(
      draft('entity.upsert', { entityId: 'box1', kind: '箱', locationId: room.id }),
    ),
  ).toThrow('tombstone')
  expect(() => validate(history, [put], {})).toThrow('create template authority')
  expect(() => validate(history, [toggle('box1')], { containers: new Set(['箱']) })).toThrow('container authority')
  expect(() => validate(history, [toggle('box1', false)])).toThrow('fromOpen')
  expect(() => validate(history, [put, toggle('letter')])).toThrow('container')
  expect(() => validate(history, [destroy], {})).toThrow('remove authority')
  expect(() =>
    validate(history, [
      draft('entity.created', { entityId: 'other', templateId: 'unknown', parent: room, kind: '信' }),
    ]),
  ).toThrow('undeclared entity template')
  validate(history, [toggle('box1'), destroy], { containers: new Set(['box1']), removeTemplates: new Set(['box']) })
  validate(history, [toggle('box1'), destroy], { containers: new Set(['box']), removeEntities: new Set(['box1']) })
  validate(history, [put], { createTemplates: new Set(['letter']) })
})

it('每批最多创建八件，单箱六十四件，存活五百一十二件；移出和销毁立即释放容量', () => {
  const batch = Array.from({ length: MAX_CREATED_ENTITIES_PER_ACTION }, (_, i) => create('item' + i))
  validate(initial, batch)
  expect(() => validate(initial, [...batch, create('extra')])).toThrow('per action')
  const full = [
    create('box', room, open),
    ...Array.from({ length: MAX_CONTAINER_DIRECT_CHILDREN }, (_, i) => create('item' + i, inside('box'))),
  ]
  expect(() => validate(full, [create('extra', inside('box'))])).toThrow('children')
  expect(() => validate(full, [create('extra'), move('extra', room, inside('box'))])).toThrow('children')
  validate(full, [move('item0', inside('box'), room), create('extra', inside('box'))])
  const all = Array.from({ length: MAX_LIVE_ENTITIES }, (_, i) => create('item' + i))
  expect(() => validate(all, [create('extra')])).toThrow('live entity limit')
  validate(all, [remove('item0'), create('extra')])
})

it('组件写入和揭示只引用本批精确前缀内存活的目标和已声明观察者', () => {
  const update = (target: typeof room, observerId: string = actor, revealOnly = false) => {
    const change = { target, key: 'seal', value: true }
    return draft('component.updated', {
      source: { kind: 'initial' },
      changes: revealOnly ? [] : [change],
      reveals: [{ ...change, observerId }],
    })
  }
  const item = create('letter')
  const write = update(inside('letter'))
  validate(initial, [item, write, update(room)])
  expect(() => validate(initial, [write, item])).toThrow('live entity')
  expect(() => validate(initial, [item, remove('letter'), write])).toThrow('live entity')
  expect(() => validate(initial, [update(inside('absent'), actor, true)])).toThrow('live entity')
  expect(() => validate(initial, [update({ kind: 'location', id: 'absent' })])).toThrow('undeclared location')
  expect(() => validate(initial, [update(room, 'absent')])).toThrow('undeclared character')
})

it('不透明实例编号只取决于创建源和局部序位', () => {
  const input = { actionId: 'private-character:secret-template', ordinal: 123456789, sourceModuleId: 'module:secret' }
  const id = deterministicEntityId(input)
  expect(id).toBe('entity:' + hashWorldJson('v2-dynamic-entity-id/v1', input).slice(7, 23))
  expect(id).toMatch(/^entity:[a-f0-9]{16}$/)
  expect(id).not.toMatch(/private|secret|123456789/)
  expect(deterministicEntityId({ ...input, ordinal: 0 })).not.toBe(id)
  expect(deterministicEntityId({ ...input, sourceModuleId: 'different' })).not.toBe(id)
})

it('未声明出口仍全连通；有限出口为有向边，空列表无路可走', () => {
  const rules = new SpeakMoveRulebook()
  const third = { locationId: 'location:third', name: 'Third' }
  const map = {
    ...manifest,
    locations: [{ ...manifest.locations[0]!, exits: [away.id] }, { ...manifest.locations[1]!, exits: [] }, third],
  }
  const request = (locationId: string) => ({ actionType: 'move', parameters: { locationId } })
  expect(rules.destinations({ ...manifest, locations: [...manifest.locations, third] }, initial, actor)).toHaveLength(2)
  expect(rules.destinations(map, initial, actor)).toEqual([manifest.locations[1]])
  expect(rules.resolve(map, initial, actor, request(third.locationId))).toMatchObject({
    status: 'rejected',
    reason: 'LOCATION_EXIT_UNREACHABLE',
  })
  const result = rules.resolve(map, initial, actor, request(away.id))
  expect(result.status).toBe('accepted')
  const arrived = [...initial, ...result.events]
  expect(rules.destinations(map, arrived, actor)).toEqual([])
  expect(rules.resolve(map, arrived, actor, request(room.id)).status).toBe('rejected')
})

it('只对可见物排序并截断，隐藏物不占位也不增加数量', () => {
  const visible = Array.from({ length: 35 }, (_, i) => create('v' + (99 - i)))
  const hidden = Array.from({ length: 40 }, (_, i) => create('a' + i, inside('box')))
  const history = [...initial, create('box', room, closed)]
  const before = read([...history, ...visible])
  expect(before.current).toHaveLength(MAX_CONTEXT_VISIBLE_ITEMS)
  expect(before.truncatedCount).toBe(4)
  expect(read([...history, ...hidden, ...visible.reverse()])).toEqual(before)
})

it('临时反应隐藏容器子项和规则搬运，局部并发校验遇到容器或组件退回串行', () => {
  const action = { actionId: 'action:local', actorId: actor, actionType: 'interact', actionVersion: 1, parameters: {} }
  const transfer = (entityId: string, interactionId = 'take') =>
    draft('entity.transferred', {
      characterId: actor,
      entityId,
      interactionId,
      fromLocationId: room.id,
      fromHolderId: null,
      toHolderId: actor,
      toLocationId: null,
    })
  const secret = move('secret', inside('box'), held)
  const events = [
    create('secret', inside('box')),
    secret,
    toggle('box'),
    remove('secret', held),
    draft('component.updated', { changes: [], reveals: [], source: { kind: 'initial' } }),
  ]
  const rule = transfer('secret-rule', action.actionId)
  expect(actorTransfer(action.actionId, [rule, secret])).toEqual(secret)
  const provisional = bindPlayerProvisional(manifest.address, 0, 'genesis', action, {
    status: 'accepted',
    events: [...events, rule, transfer('secret'), transfer('box')],
  })
  const view = provisionalReactionView({ visibility: 'full', provisional })
  expect(JSON.stringify(view)).not.toContain('secret')
  expect(view).toMatchObject({
    observation: { effects: [{ eventType: 'entity.transferred', data: { entityId: 'box' } }] },
  })
  const context = {
    affordances: [],
    items: read([...initial, create('box', room, open), create('secret', inside('box')), create('ordinary')]),
  }
  const local = sceneAccess({}, actor, room.id, [actor], context, () => true)!
  const permits = (event: WorldEventDraft) => local.contains({ status: 'accepted', events: [event] })
  expect(permits(transfer('ordinary'))).toBe(true)
  for (const event of [...events, transfer('box'), transfer('secret')]) expect(permits(event)).toBe(false)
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

it.each([100, 500])('%i 件动态物品的冷折叠、热前缀命中与增量折叠', count => {
  const rows = Array.from({ length: count }, (_, i) => stored(create('item' + i), i))
  const prefix = extendCommitted([], rows)
  const cached = worldFactIndex(prefix)
  expect(cached.liveObjectCount()).toBe(count)
  const change = stored(move('item0', room, held), count)
  function micros(n: number, run: () => number) {
    let total = 0
    const start = performance.now()
    for (let i = 0; i < n; i++) total += run()
    const elapsed = performance.now() - start
    expect(total).toBe(n * count)
    return ((elapsed * 1000) / n).toFixed(3)
  }
  const cold = micros(100, () => worldFactIndex([...rows]).liveObjectCount())
  const hot = micros(10000, () => worldFactIndex(prefix).liveObjectCount())
  const delta = micros(100, () => worldFactIndex(extendCommitted(prefix, [change])).liveObjectCount())
  expect(worldFactIndex(prefix)).toBe(cached)
  expect(cached.directCustody('item0')).toEqual(room)
  expect(worldFactIndex(extendCommitted(prefix, [change])).directCustody('item0')).toEqual(held)
  console.info(`实体 ${count} 件，平均耗时 μs：冷折叠 ${cold}，热命中 ${hot}，单次换父增量 ${delta}`)
})
