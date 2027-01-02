import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { WorldStore, type ComponentTarget } from '@perspectra/core/store'
import { defineGameplay, defineOperation, type GameplayEffect, type GameplayComputation } from '@perspectra/sdk'
import { brandId, hashWorldJson, STATUS_VALUE_LIMIT, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { investigationGameplay } from '../../../packages/sdk/src/gameplay.example.ts'
import { GameplayRuntime } from '../../../apps/host/src/gameplay/gameplay-runtime.ts'
import { ComponentState } from '../../../apps/host/src/gameplay/component-state.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})
const actor = 'character:player'
const room = { kind: 'location', id: 'location:room' } as const
const box = { kind: 'entity', id: 'entity:cup' } as const
const templateId = 'secret-gift'
const owner = 'test:owner'
const rights = {
  characters: [],
  entities: [],
  containers: [box.id],
  createTemplates: [templateId],
  removeTemplates: [templateId],
  removeEntities: [box.id],
}
const components = [
  {
    key: 'heat',
    label: '热度',
    type: 'number',
    scope: 'entity',
    templateIds: [templateId],
    alwaysKnown: true,
    schema: { type: 'number', minimum: 0 },
  },
  {
    key: 'weather',
    label: '天气',
    type: 'string',
    scope: 'location',
    locationIds: [room.id],
    alwaysKnown: true,
    playerTruth: true,
  },
  { key: 'locked', label: '锁定', type: 'boolean', scope: 'entity', entityIds: [box.id] },
] as const
type Empty = Record<string, never>
const empty = (id: string) =>
  defineGameplay<Empty, Empty, null>()({
    id,
    version: '1',
    dataVersion: 1,
    requiredServices: [],
    operations: [],
    configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  })
const operation = (id: string, effects: (compute: GameplayComputation) => readonly GameplayEffect[]) =>
  defineOperation<Empty>()<Empty, null>({
    id,
    argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    resultSchema: { type: 'null', nullable: true },
    resolve: ({ compute }) => ({ status: 'accepted', outcome: null, effects: effects(compute) }),
  })
const write = (target: ComponentTarget, key: string, value: number | string | boolean): GameplayEffect => ({
  kind: 'component',
  changes: [{ target, key, value }],
})
const create = { kind: 'object', op: 'create', templateId, parent: room } as const
const access = (open: boolean): GameplayEffect => ({ kind: 'object', op: 'set-access', entityId: box.id, open })
const remove = (entityId: string): GameplayEffect => ({ kind: 'object', op: 'remove', entityId })

async function fixture() {
  const world = frozenInteractionWorld()
  const manifest = {
    ...world.manifest,
    entities: world.manifest.entities.map(row =>
      row.entityId === box.id ? { ...row, access: { open: true, transparent: false } } : row,
    ),
    entityTemplates: [{ templateId, kind: '礼物' }],
  }
  const manifestHash = hashWorldJson('compiled-world-manifest', manifest)
  const genesisEvents = world.genesisEvents.map(event => {
    const row = event.data as WorldJsonObject
    if (event.eventType === 'world.manifest-locked') return { ...event, data: { ...row, manifestHash } }
    if (event.eventType === 'entity.upsert' && row.entityId === box.id) return { ...event, data: manifest.entities[0]! }
    return event
  })
  const root = mkdtempSync(join(tmpdir(), 'm2-gameplay-'))
  const worldPath = join(root, 'world.sqlite')
  const app = new WorldApplication({
    worldPath,
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  cleanup.push(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  app.activate({
    ...world,
    manifest,
    manifestHash,
    genesisEvents,
    genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
  })
  const address = manifest.address
  const scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({ scope, address })
  // 测试从执行器捕获本次行动 ID，验证确定性引用，不改写执行器的提交与校验。
  let actionId = ''
  const runtime = await app.attachGameplay({
    scope,
    address,
    engine,
    create: access =>
      new GameplayRuntime({
        ...access,
        scope,
        engine,
        availableServices: ['status', 'activities'],
        execute(id, actorId, adjudicate) {
          actionId = id
          return access.execute(id, actorId, adjudicate)
        },
      }),
  })
  const events = () => {
    const store = new WorldStore(worldPath)
    try {
      return store.readEvents(address)
    } finally {
      store.close()
    }
  }
  const run = () => runtime.executePlayer('principal:player', 'test:act', {})
  const rejected = async (pluginId: string) => {
    const before = events()
    await expect(run()).rejects.toMatchObject({ pluginId, operation: 'validateEffect' })
    expect(events()).toEqual(before)
  }
  const createdId = () =>
    'entity:' + hashWorldJson('v2-dynamic-entity-id/v1', { actionId, ordinal: 0, sourceModuleId: owner }).slice(7, 23)
  return { runtime, events, run, rejected, createdId }
}

it('同批创建、写组件、入箱、关箱，失权后隐藏变更，重新开箱取出并销毁', async () => {
  const f = await fixture()
  let gift: ComponentTarget
  let effects: () => GameplayEffect[] = () => {
    gift = { kind: 'entity', id: f.createdId() }
    return [
      create,
      {
        kind: 'component',
        changes: [
          { target: gift, key: 'heat', value: 5 },
          { target: room, key: 'weather', value: '晴' },
        ],
        reveals: [{ target: gift, key: 'heat', observerId: actor }],
      },
      { kind: 'object', op: 'reparent', entityId: gift.id, toParent: box },
      access(false),
    ]
  }
  f.runtime.register(
    { ...empty(owner), components, physicalEffects: rights, operations: [operation('test:act', () => effects())] },
    {},
  )
  await f.runtime.initialize()
  const before = f.events().length
  expect(await f.run()).toMatchObject({ status: 'accepted' })
  const id = f.createdId()
  expect(f.events().slice(before, before + 4)).toMatchObject([
    { eventType: 'entity.created', data: { entityId: id, templateId, sourceModuleId: owner } },
    {
      eventType: 'component.updated',
      data: { source: { moduleId: owner }, reveals: [{ value: 5, observerId: actor }] },
    },
    { eventType: 'entity.reparented', data: { entityId: id, fromParent: room, toParent: box, sourceModuleId: owner } },
    { eventType: 'entity.access-changed', data: { fromOpen: true, toOpen: false, sourceModuleId: owner } },
  ])
  const known = (observer = actor) => f.runtime.knownComponents(f.events(), observer)
  const hidden = known()
  expect(hidden).toMatchObject([
    { key: 'heat', value: 5, current: false },
    { key: 'weather', value: '晴', current: true },
  ])
  expect(known('character:npc')).toMatchObject([{ key: 'weather' }])
  effects = () => [
    {
      kind: 'component',
      changes: [{ target: gift, key: 'heat', value: 7 }],
      reveals: [{ target: gift, key: 'heat', observerId: actor }],
    },
  ]
  await f.rejected(owner)
  effects = () => [write(gift, 'heat', 8)]
  await f.run()
  expect(known()).toEqual(hidden)
  expect(f.runtime.projectContext(f.events(), brandId(actor, 'CharacterId'), {})).toMatchObject({
    gameplay: [{ moduleId: owner, knownComponents: hidden }],
  })
  expect(f.runtime.componentTruth(f.events())).toMatchObject([
    { key: 'heat', value: 8 },
    { key: 'weather', value: '晴' },
  ])
  effects = () => [remove(box.id)]
  await f.rejected(owner)
  effects = () => [{ kind: 'object', op: 'reparent', entityId: id, toParent: room }]
  await f.rejected(owner)
  effects = () => [access(true)]
  await f.run()
  expect(known()).toMatchObject([
    { key: 'heat', value: 8, current: true },
    { key: 'weather', current: true },
  ])
  effects = () => [access(false)]
  await f.run()
  effects = () => [access(true), { kind: 'object', op: 'reparent', entityId: id, toParent: room }, remove(box.id)]
  await f.run()
  effects = () => [remove(id), write(gift, 'heat', 0)]
  await f.rejected(owner)
  effects = () => [remove(id)]
  await f.run()
  expect(f.runtime.componentTruth(f.events())).toEqual([{ target: room, key: 'weather', value: '晴' }])
  expect(known()).toEqual(hidden)
  effects = () => [write(gift, 'heat', 1)]
  await f.rejected(owner)
})

it.each(['compute', 'afterAction', 'afterAction.compute'])('%s 使用实际来源写权，任一非法效果回滚整批', async path => {
  const f = await fixture()
  let effect: GameplayEffect = access(false)
  const method = operation('bad:method', () => [effect])
  const computed = (compute: GameplayComputation) => {
    const result = compute(method, {})
    if (result.status !== 'accepted') throw new Error('方法未执行')
    return result.effects
  }
  const main = operation('test:act', compute => [
    write(room, 'weather', '晴'),
    access(false),
    ...(path === 'compute' ? computed(compute) : []),
  ])
  f.runtime.register(
    {
      ...empty(owner),
      components,
      physicalEffects: rights,
      operations: [main],
      ...(path === 'afterAction.compute'
        ? { afterAction: ({ compute }: { compute: GameplayComputation }) => computed(compute) }
        : {}),
    },
    {},
  )
  f.runtime.register(
    { ...empty('bad:module'), methods: [method], ...(path === 'afterAction' ? { afterAction: () => [effect] } : {}) },
    {},
  )
  await f.runtime.initialize()
  for (const bad of [access(true), create, remove(box.id), write(room, 'weather', '雨')]) {
    effect = Object.assign({}, bad, { sourceModuleId: owner })
    await f.rejected('bad:module')
  }
})

it('活动启动钩子不能借活动所有者的容器写权，拒收时活动也未启动', async () => {
  const f = await fixture()
  f.runtime.register({ ...investigationGameplay, physicalEffects: rights }, { cluePrefix: 'clue:', maxEnergy: 3 })
  f.runtime.register(
    {
      ...empty('bad:hook'),
      activityHooks: [
        {
          activityKey: 'investigation-site',
          point: 'lifecycle.start',
          derive: () => [access(false)],
        },
      ],
    },
    {},
  )
  await f.runtime.initialize()
  const before = f.events()
  await expect(
    f.runtime.startActivity('principal:player', 'investigation-site', [brandId('character:npc', 'CharacterId')]),
  ).rejects.toMatchObject({ pluginId: 'bad:hook', operation: 'validateEffect' })
  expect(f.events()).toEqual(before)
})

it('授权方法可以在另一模块的派生钩子中写入，事件归属方法所有者', async () => {
  const f = await fixture()
  const method = operation('owner:close', () => [access(false), write(room, 'weather', '雨')])
  f.runtime.register({ ...empty(owner), components, physicalEffects: rights, methods: [method] }, {})
  f.runtime.register(
    {
      ...empty('test:caller'),
      operations: [operation('test:act', () => [])],
      afterAction: ({ compute }) => {
        const result = compute(method, {})
        return result.status === 'accepted' ? result.effects : []
      },
    },
    {},
  )
  await f.runtime.initialize()
  await f.run()
  expect(f.events().find(row => row.eventType === 'entity.access-changed')?.data).toMatchObject({
    sourceModuleId: owner,
    toOpen: false,
  })
  expect(f.events().find(row => row.eventType === 'component.updated')?.data).toMatchObject({
    source: { moduleId: owner, operation: 'owner:close' },
  })
})

it('拒绝不匹配的目标、值、虚假揭示与场外接收者，外观变化不改变父节点', async () => {
  const f = await fixture()
  let effect: GameplayEffect = write(box, 'locked', false)
  f.runtime.register({ ...empty(owner), components, operations: [operation('test:act', () => [effect])] }, {})
  expect(() => f.runtime.register({ ...empty('other:module'), components }, {})).toThrow('GAMEPLAY_DUPLICATE_COMPONENT')
  await f.runtime.initialize()
  await f.run()
  const change = { target: box, key: 'locked', value: true }
  const cases: GameplayEffect[] = [
    write(box, 'heat', 3),
    write({ kind: 'entity', id: 'entity:other' }, 'locked', false),
    write({ kind: 'location', id: 'location:next' }, 'weather', '雨'),
    write(room, 'weather', 2),
    { kind: 'component', changes: [change], reveals: [{ ...change, observerId: actor, value: false }] },
    { kind: 'component', changes: [change], reveals: [{ ...change, observerId: 'stranger' }] },
  ]
  for (const invalid of cases) {
    effect = invalid
    await f.rejected(owner)
  }
  effect = { kind: 'object', op: 'set-kind', entityId: box.id, appearance: '旧箱' }
  await f.run()
  expect(f.events().findLast(row => row.eventType === 'entity.upsert')?.data).toEqual({
    entityId: box.id,
    locationId: room.id,
    kind: '旧箱',
  })
})

it('声明、Schema、字节数和每实体累计组件数均受限，玩家真值独立投影', () => {
  const definitions = Array.from({ length: 65 }, (_, i) => ({ ...components[2], key: 'key-' + i }))
  expect(() => new ComponentState(definitions)).toThrow('GAMEPLAY_COMPONENT_LIMIT')
  expect(() => new ComponentState([components[0], components[0]])).toThrow('GAMEPLAY_DUPLICATE_COMPONENT')
  expect(() => new ComponentState([{ ...components[0], key: 'BAD' }])).toThrow('GAMEPLAY_COMPONENT_DEFINITION_INVALID')
  const state = new ComponentState([...definitions.slice(0, 17), ...components])
  const context = { locationIds: new Set([room.id]), object: () => ({ templateId }) }
  const changes = definitions.slice(0, 16).map(({ key }) => ({ target: box, key, value: false }))
  const weather = { target: room, key: 'weather', value: '晴' }
  const events = [{ eventType: 'component.updated', data: { changes: [...changes, weather], reveals: [] } }]
  expect(state.playerTruth(events)).toEqual([{ ...weather, label: '天气' }])
  expect(state.known(events, actor, () => false)).toEqual([])
  expect(() =>
    state.validateEvent(events, { changes: [{ target: box, key: 'key-16', value: false }] }, [], context),
  ).toThrow('GAMEPLAY_ENTITY_COMPONENT_LIMIT')
  expect(() => state.validateEvent([], { changes: [{ target: box, key: 'heat', value: -1 }] }, [], context)).toThrow(
    'GAMEPLAY_COMPONENT_VALUE_INVALID',
  )
  expect(() =>
    state.validateEvent([], { changes: [{ ...weather, value: '雨'.repeat(STATUS_VALUE_LIMIT / 2) }] }, [], context),
  ).toThrow('GAMEPLAY_COMPONENT_VALUE_INVALID')
})
