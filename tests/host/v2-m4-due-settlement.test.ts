import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { deterministicEntityId, WorldApplication } from '@perspectra/core'
import { worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService, type ComponentChange } from '@perspectra/core/store'
import { playerViewPatch, type PlayerView } from '@perspectra/frontend'
import { defineGameplay, type GameplayEffect } from '@perspectra/sdk'
import { deterministicId, hashWorldJson, STATUS_VALUE_LIMIT, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { GameplayRuntime } from '../../apps/host/src/gameplay/gameplay-runtime.ts'
import { projectLogicalTime } from '../../apps/host/src/runtime/gameplay-projection.ts'
import { advanceLogicalTime, registerDueEffect } from '../../packages/core/src/application/world-round-execution.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})
const player = 'character:player'
const field = { kind: 'location', id: 'location:room' } as const
const shed = { kind: 'location', id: 'location:next' } as const
const chest = 'entity:cup'
const backpackItem = 'entity:other'
const templateId = 'fruit'
const rights = { characters: [], entities: [], createTemplates: [templateId] }
const externalRef = { capability: 'farm', externalId: 'tree:1/fruit:1' }
const create = { kind: 'object', op: 'create', templateId, parent: field, externalRef } as const
const crop = {
  key: 'crop-stage',
  label: '作物阶段',
  type: 'string',
  scope: 'location',
  alwaysKnown: true,
  schema: { type: 'string', enum: ['seed', 'growing', 'ripe'] },
} as const
const stage = (value: string): GameplayEffect => ({
  kind: 'component',
  changes: [{ target: field, key: crop.key, value }],
})
const update = (key: string, value: number): GameplayEffect => ({
  kind: 'status',
  changes: [{ key, holderId: null, value }],
  reveals: [],
})
type Empty = Record<string, never>
const rule = (id: string) =>
  defineGameplay<Empty, Empty, null>()({
    id,
    version: '1',
    dataVersion: 1,
    requiredServices: ['status'],
    operations: [],
    configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  })
const counter = (key: string, initial: number) => ({
  ...rule(key),
  states: [
    {
      key,
      label: key,
      type: 'number',
      owner: 'public',
      schema: { type: 'number', minimum: 0 },
      alwaysKnown: false,
      playerTruth: false,
      bar: false,
    },
  ] as const,
  initializeState: ({ characterIds }: { characterIds: readonly string[] }) => ({
    public: { [key]: initial },
    characters: Object.fromEntries(characterIds.map(id => [id, {}])),
  }),
})

async function fixture(root = mkdtempSync(join(tmpdir(), 'm4-elapsed-'))) {
  const world = frozenInteractionWorld()
  const manifest = {
    ...world.manifest,
    locations: world.manifest.locations.map(row => (row.locationId === field.id ? { ...row, name: '农田' } : row)),
    entities: world.manifest.entities.map(row =>
      row.entityId === chest
        ? { ...row, access: { open: false, transparent: false } }
        : { ...row, parent: { kind: 'character' as const, id: player } },
    ),
    entityTemplates: [{ templateId, kind: '可采摘的果实' }],
  }
  const manifestHash = hashWorldJson('compiled-world-manifest', manifest)
  const genesisEvents = world.genesisEvents.map(event => {
    const row = event.data as WorldJsonObject
    if (event.eventType === 'world.manifest-locked') return { ...event, data: { ...row, manifestHash } }
    if (event.eventType === 'entity.upsert')
      return { ...event, data: manifest.entities.find(entity => entity.entityId === row.entityId)! }
    if (event.eventType === 'location.upsert' && row.locationId === field.id)
      return { ...event, data: { ...row, name: '农田' } }
    return event
  })
  const worldPath = join(root, 'world.sqlite')
  const app = new WorldApplication({
    worldPath,
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  let closed = false
  const store = new WorldStore(worldPath)
  const leases = new WriterLeaseService(worldPath)
  const close = async () => {
    if (closed) return
    closed = true
    leases.close()
    store.close()
    await app.close()
  }
  cleanup.push(async () => {
    await close()
    rmSync(root, { recursive: true, force: true })
  })
  app.activate({
    ...world,
    manifest,
    manifestHash,
    genesisEvents,
    genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
  })
  const { address } = manifest
  const scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({ scope, address })
  const runtime = await app.attachGameplay({
    scope,
    address,
    engine,
    create: access => new GameplayRuntime({ ...access, scope, engine, availableServices: ['status', 'activities'] }),
  })
  const clock = { store, leases, address }
  const events = () => store.readEvents(address)
  const snapshot = () => ({ manifest, manifestHash, head: store.head(address), events: events() })
  const advance = (to: number) =>
    advanceLogicalTime(clock, to, (prefix, from, time) => runtime.settleElapsedTime(prefix, from, time))
  const reject = async (to: number, error: string | RegExp) => {
    const before = snapshot()
    const time = store.logicalTime(address)
    await expect(advance(to)).rejects.toThrow(error)
    expect(store.logicalTime(address)).toBe(time)
    expect(snapshot().head).toEqual(before.head)
    expect(events()).toEqual(before.events)
  }
  return { root, close, runtime, clock, events, snapshot, advance, reject }
}

function plant(runtime: GameplayRuntime) {
  runtime.register(
    {
      ...rule('orchard'),
      components: [crop],
      physicalEffects: rights,
      onTimeElapsed: ({ world, toTime }) => {
        const current = (world.components as ComponentChange[])[0]?.value
        if (!current) return [stage('seed')]
        if (current === 'seed' && toTime >= 3) return [stage('growing')]
        if (current === 'growing' && toTime >= 6) return [stage('ripe'), create]
        return []
      },
    },
    {},
  )
}

it('农田作物由种子长成并结果，重启后相同前缀生成相同草稿，不重复结果', async () => {
  const f = await fixture()
  plant(f.runtime)
  await f.runtime.initialize()
  await f.advance(1)
  expect(f.runtime.componentTruth(f.events())).toEqual([{ target: field, key: crop.key, value: 'seed' }])
  await f.advance(3)
  expect(f.runtime.componentTruth(f.events())[0]?.value).toBe('growing')
  const snapshot = f.snapshot()
  const preview = f.runtime.settleElapsedTime(snapshot, 3, 6)
  const actionId = deterministicId('elapsed', {
    headHash: snapshot.head.eventHash,
    fromTime: 3,
    toTime: 6,
    moduleId: 'orchard',
  })
  const entityId = deterministicEntityId({ actionId, ordinal: 0, sourceModuleId: 'orchard' })
  expect(preview?.events).toMatchObject([
    { eventType: 'component.updated', data: { source: { kind: 'cycle', moduleId: 'orchard', cycleId: actionId } } },
    {
      eventType: 'entity.created',
      data: { entityId, templateId, externalRef, parent: field, sourceModuleId: 'orchard', interactionId: actionId },
    },
  ])
  expect(preview?.events[1]?.data).not.toHaveProperty('characterId')
  await f.close()
  const reopened = await fixture(f.root)
  plant(reopened.runtime)
  await reopened.runtime.initialize()
  expect(reopened.runtime.settleElapsedTime(reopened.snapshot(), 3, 6)).toEqual(preview)
  await reopened.advance(6)
  const batch = reopened.events().slice(snapshot.events.length)
  expect(batch.map(e => e.eventType)).toEqual([
    'component.updated',
    'entity.created',
    'world.logical-time-advanced',
    'world.tick-advanced',
  ])
  expect(new Set(batch.map(e => e.transactionId)).size).toBe(1)
  expect(reopened.runtime.componentTruth(reopened.events())[0]?.value).toBe('ripe')
  expect(worldFactIndex(reopened.events()).objectByExternalRef('farm', externalRef.externalId)).toMatchObject({
    entityId,
    parent: field,
  })
  await reopened.advance(9)
  expect(reopened.events().filter(e => e.eventType === 'entity.created')).toHaveLength(1)
})

it('制作倒计时先于日程结算，后注册模块只看到已审的物理变化和自己的状态与组件', async () => {
  const f = await fixture()
  const seen: WorldJsonObject[] = []
  f.runtime.register(
    {
      ...counter('work', 5),
      physicalEffects: rights,
      components: [crop],
      onTimeElapsed: ({ state, elapsed }) => {
        const remaining = Number(state.public.work) - elapsed
        return [update('work', remaining), stage('growing'), ...(remaining === 0 ? [create] : [])]
      },
    },
    {},
  )
  f.runtime.register(
    {
      ...counter('agenda', 0),
      physicalEffects: { characters: [], entities: [], containers: [chest] },
      onTimeElapsed: ({ world, state, fromTime, toTime, activities }) => {
        seen.push({
          world,
          state: state.public,
          fromTime,
          toTime,
          frozen: Object.isFrozen(world.entities) && Object.isFrozen(state.public) && Object.isFrozen(activities),
        })
        return (world.entities as WorldJsonObject[]).some(e => e.templateId === templateId)
          ? [update('agenda', 1), { kind: 'object', op: 'set-access', entityId: chest, open: true }]
          : []
      },
    },
    {},
  )
  await f.runtime.initialize()
  await f.advance(2)
  expect(f.runtime.truth(f.events()).public).toEqual({ work: 3, agenda: 0 })
  const before = f.events().length
  await f.advance(5)
  expect(seen[1]).toMatchObject({
    state: { agenda: 0 },
    fromTime: 2,
    toTime: 5,
    frozen: true,
    world: {
      components: [],
      locations: expect.arrayContaining([{ locationId: field.id, name: '农田' }]),
      entities: expect.arrayContaining([expect.objectContaining({ parent: field, templateId, externalRef })]),
    },
  })
  expect(seen[1]?.state).not.toHaveProperty('work')
  expect(f.runtime.truth(f.events()).public).toEqual({ work: 0, agenda: 1 })
  const batch = f.events().slice(before)
  expect(batch.map(e => e.eventType)).toEqual([
    'status.updated',
    'component.updated',
    'entity.created',
    'status.updated',
    'entity.access-changed',
    'world.logical-time-advanced',
    'world.tick-advanced',
  ])
  expect(batch[0]?.data).toMatchObject({ source: { kind: 'cycle', cycleId: expect.any(String) } })
  expect(batch[4]?.data).not.toHaveProperty('characterId')
})

it('拒绝借用其他模块写权，撤销同批已审草稿与时钟，保留先前排队的工作', async () => {
  const f = await fixture()
  let proposal: GameplayEffect[] = []
  f.runtime.register(
    {
      ...counter('owner', 0),
      components: [crop],
      physicalEffects: { ...rights, containers: [chest], entities: [backpackItem], removeEntities: [backpackItem] },
      onTimeElapsed: () => [update('owner', 1), stage('seed'), create],
    },
    {},
  )
  f.runtime.register(
    {
      ...rule('other'),
      components: [{ ...crop, key: 'other-stage' }],
      onTimeElapsed: () => proposal,
    },
    {},
  )
  await f.runtime.initialize()
  registerDueEffect(f.clock, {
    dueAt: 2,
    resolve: () => [{ eventType: 'player-turn.recorded', eventVersion: 1, data: { round: 1 } }],
  })
  const createdId = deterministicEntityId({
    actionId: deterministicId('elapsed', {
      headHash: f.snapshot().head.eventHash,
      fromTime: 0,
      toTime: 2,
      moduleId: 'owner',
    }),
    ordinal: 0,
    sourceModuleId: 'owner',
  })
  const denied: [GameplayEffect, string][] = [
    [create, 'GAMEPLAY_CREATE_NOT_DECLARED'],
    [{ kind: 'object', op: 'set-access', entityId: chest, open: true }, 'GAMEPLAY_ACCESS_NOT_DECLARED'],
    [{ kind: 'object', op: 'reparent', entityId: backpackItem, toParent: field }, 'GAMEPLAY_ENTITY_NOT_DECLARED'],
    [{ kind: 'object', op: 'set-kind', entityId: backpackItem, appearance: '杯子' }, 'GAMEPLAY_ENTITY_NOT_DECLARED'],
    [{ kind: 'object', op: 'set-kind', entityId: createdId, appearance: '苹果' }, 'GAMEPLAY_ENTITY_NOT_DECLARED'],
    [{ kind: 'object', op: 'remove', entityId: backpackItem }, 'GAMEPLAY_REMOVE_NOT_DECLARED'],
    [update('owner', 2), 'GAMEPLAY_STATE_NOT_OWNED'],
    [stage('ripe'), 'GAMEPLAY_COMPONENT_NOT_OWNED'],
    [
      { kind: 'event', event: { eventType: 'character.moved', eventVersion: 1, data: {} } },
      'GAMEPLAY_ELAPSED_EFFECT_UNSUPPORTED',
    ],
  ]
  for (const [effect, error] of denied) {
    proposal = [effect]
    await f.reject(2, error)
  }
  proposal = []
  await f.advance(2)
  expect(f.events().filter(event => event.eventType === 'player-turn.recorded')).toHaveLength(1)
  expect(worldFactIndex(f.events()).object(backpackItem)?.parent).toEqual({ kind: 'character', id: player })
  expect(f.runtime.truth(f.events()).public).toEqual({ owner: 1 })
})

it('按状态和组件声明检查值、目标存活与模板，揭示须有真实且可见的观察者', async () => {
  const f = await fixture()
  let effect: GameplayEffect = update('count', -1)
  f.runtime.register(
    {
      ...counter('count', 0),
      components: [crop, { key: 'color', label: '颜色', type: 'string', scope: 'entity', templateIds: [templateId] }],
      onTimeElapsed: () => [effect],
    },
    {},
  )
  await f.runtime.initialize()
  await f.reject(1, /schema/)
  effect = stage('unknown')
  await f.reject(1, 'GAMEPLAY_COMPONENT_VALUE_INVALID')
  for (const id of [chest, 'entity:missing']) {
    effect = { kind: 'component', changes: [{ target: { kind: 'entity', id }, key: 'color', value: '红' }] }
    await f.reject(1, 'GAMEPLAY_COMPONENT_ENTITY_INVALID')
  }
  const tell = (observerId: string, target: typeof field | typeof shed): GameplayEffect => ({
    kind: 'component',
    changes: [{ target, key: crop.key, value: 'seed' }],
    reveals: [{ target, key: crop.key, observerId }],
  })
  effect = tell('character:missing', field)
  await f.reject(1, 'GAMEPLAY_COMPONENT_AUDIENCE_INVALID')
  effect = tell(player, shed)
  await f.reject(1, 'GAMEPLAY_COMPONENT_AUDIENCE_INVALID')
  effect = tell(player, field)
  await f.advance(1)
  expect(f.events().find(event => event.eventType === 'component.updated')?.data).toMatchObject({
    reveals: [{ observerId: player, target: field, key: crop.key, value: 'seed' }],
  })
})

it('外部引用严格校验并在同批、跨批和销毁后去重，系统只可改写本次新建实体', async () => {
  const f = await fixture()
  let effects: GameplayEffect[] = []
  f.runtime.register(
    {
      ...rule('harvest'),
      physicalEffects: { ...rights, removeTemplates: [templateId] },
      components: [{ key: 'color', label: '颜色', type: 'string', scope: 'entity', templateIds: [templateId] }],
      onTimeElapsed: () => effects,
    },
    {},
  )
  await f.runtime.initialize()
  for (const ref of [
    { ...externalRef, capability: '' },
    { ...externalRef, externalId: '  ' },
    { ...externalRef, capability: 'c'.repeat(129) },
    { ...externalRef, externalId: 'a'.repeat(257) },
    { ...externalRef, extra: true },
  ]) {
    effects = [{ ...create, externalRef: ref }]
    await f.reject(1, /externalRef|EXTERNAL_REF|字段/)
  }
  effects = [create, create]
  await f.reject(1, 'GAMEPLAY_EXTERNAL_REF_DUPLICATE')
  const actionId = deterministicId('elapsed', {
    headHash: f.snapshot().head.eventHash,
    fromTime: 0,
    toTime: 1,
    moduleId: 'harvest',
  })
  const entityId = deterministicEntityId({ actionId, ordinal: 0, sourceModuleId: 'harvest' })
  const change = { kind: 'object', op: 'set-kind', entityId, appearance: '红苹果' } as const
  const color = (value: string): GameplayEffect => ({
    kind: 'component',
    changes: [{ key: 'color', target: { kind: 'entity', id: entityId }, value }],
  })
  effects = [create, change, color('a'.repeat(STATUS_VALUE_LIMIT))]
  await f.reject(1, 'GAMEPLAY_COMPONENT_VALUE_INVALID')
  effects = [create, change, color('红')]
  await f.advance(1)
  expect(worldFactIndex(f.events()).object(entityId)).toMatchObject({ kind: '红苹果', externalRef })
  effects = [change]
  await f.reject(2, 'GAMEPLAY_ENTITY_NOT_DECLARED')
  effects = [create]
  await f.reject(2, 'GAMEPLAY_EXTERNAL_REF_DUPLICATE')
  effects = [{ kind: 'object', op: 'remove', entityId }]
  await f.advance(2)
  expect(worldFactIndex(f.events()).object(entityId)).toBeUndefined()
  effects = [create]
  await f.reject(3, 'GAMEPLAY_EXTERNAL_REF_DUPLICATE')
})

it('拒绝非函数钩子和无效时间，无钩子或零增量不读事件，时钟补丁只传变化值', async () => {
  const f = await fixture()
  expect(() => f.runtime.register({ ...rule('invalid'), onTimeElapsed: 1 as never }, {})).toThrow(TypeError)
  const dispose = f.runtime.register({ ...rule('transient'), onTimeElapsed: () => [create] }, {})
  dispose()
  await f.runtime.initialize()
  const snapshot = {
    ...f.snapshot(),
    get events(): never {
      throw new Error('意外读取事件')
    },
  }
  for (const [from, to] of [
    [-1, 0],
    [1, 0],
    [1, 1.5],
    [0, Number.MAX_SAFE_INTEGER + 1],
  ] as const)
    expect(() => f.runtime.settleElapsedTime(snapshot, from, to)).toThrow(RangeError)
  expect(f.runtime.settleElapsedTime(snapshot, 1, 1)).toBeUndefined()
  expect(f.runtime.settleElapsedTime(snapshot, 1, 2)).toBeUndefined()
  const view = (): PlayerView => {
    const logicalTime = projectLogicalTime(f.events())
    return {
      game: { title: '农场' },
      player: { name: '玩家' },
      scene: null,
      status: 'ready',
      history: [],
      actions: [],
      ...(logicalTime === undefined ? {} : { logicalTime }),
    }
  }
  const initial = view()
  expect(initial).not.toHaveProperty('logicalTime')
  expect(playerViewPatch(initial, view())).toBeNull()
  await f.advance(2)
  const first = view()
  expect(playerViewPatch(initial, first)).toEqual({ logicalTime: 2 })
  await f.advance(7)
  expect(playerViewPatch(first, view())).toEqual({ logicalTime: 7 })
  expect(playerViewPatch(view(), initial)).toEqual({ logicalTime: null })
})

it('系统到期结算可执行无角色 entity.reparented（仅限本批新建或声明写权实体）', async () => {
  const f = await fixture()
  f.runtime.register(
    {
      ...rule('packer'),
      physicalEffects: { ...rights, containers: [chest], entities: [backpackItem] },
      onTimeElapsed: ({ fromTime, toTime }) => {
        const actionId = deterministicId('elapsed', {
          headHash: f.snapshot().head.eventHash,
          fromTime,
          toTime,
          moduleId: 'packer',
        })
        const fruitId = deterministicEntityId({ actionId, ordinal: 0, sourceModuleId: 'packer' })
        return [
          { kind: 'object', op: 'set-access', entityId: chest, open: true },
          create,
          { kind: 'object', op: 'reparent', entityId: fruitId, toParent: { kind: 'entity', id: chest } },
          { kind: 'object', op: 'reparent', entityId: backpackItem, toParent: shed },
        ]
      },
    },
    {},
  )
  await f.runtime.initialize()
  await f.advance(4)
  const index = worldFactIndex(f.events())
  const fruit = index.objectByExternalRef('farm', externalRef.externalId)
  expect(fruit).toBeDefined()
  expect(fruit?.parent).toEqual({ kind: 'entity', id: chest })
  expect(index.object(backpackItem)?.parent).toEqual(shed)
  const reparents = f.events().filter(event => event.eventType === 'entity.reparented')
  expect(reparents).toHaveLength(2)
  for (const row of reparents) {
    expect(row.data).not.toHaveProperty('characterId')
    expect(row.data).toMatchObject({ sourceModuleId: 'packer' })
  }
})
