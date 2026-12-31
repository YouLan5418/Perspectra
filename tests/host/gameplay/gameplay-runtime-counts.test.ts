import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WorldApplication, type GameplayAccess } from '@perspectra/core'
import { defineGameplay, defineOperation, type ActivitySettlementInput, type ActivitySettlement } from '@perspectra/sdk'
import { brandId, MESSAGE_DEFINITION_ID, type RulebookEvent } from '@perspectra/sdk/contracts'
import { GameplayRuntime, type GameplayRuntimeOptions } from '../../../apps/host/src/gameplay/gameplay-runtime.ts'
import { OfferResolver } from '../../../apps/host/src/gameplay/operation-offers.ts'
import { investigationGameplay, searchOperation } from '../../../packages/sdk/src/gameplay.example.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

const player = brandId('character:player', 'CharacterId')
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

// Count actual array slot reads, independent of elapsed time or implementation choice of iterator.
function countRows<T>(input: readonly T[]) {
  let n = 0
  const rows = new Proxy(input, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) n++
      return Reflect.get(target, key, receiver)
    },
  })
  return { rows, reads: () => n }
}

// Count admission visits, including providers rejected before their offer callback.
function traceBindings() {
  const visited: string[] = []
  const original = OfferResolver.prototype.resolve
  const spy = vi.spyOn(OfferResolver.prototype, 'resolve').mockImplementation(function (this: OfferResolver, scope) {
    return original.call(this, {
      ...scope,
      binding: operation => {
        visited.push(operation.definition.id)
        return scope.binding(operation)
      },
    })
  })
  onTestFinished(() => {
    spy.mockRestore()
  })
  return () => visited.splice(0)
}

async function fixture(
  interactions?: readonly string[],
  options: Pick<GameplayRuntimeOptions, 'activityPolicy' | 'messageChannel'> = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'operation-counts-'))
  const app = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  onTestFinished(async () => {
    await app.close()
    rmSync(root, { force: true, recursive: true })
  })
  const world = frozenInteractionWorld()
  app.activate(world)
  const { manifest, genesisEvents } = world
  const address = manifest.address,
    scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({ scope, address })
  const characters = countRows(manifest.characters),
    locations = countRows(manifest.locations)
  let read!: GameplayAccess['read']
  const gameplay = await app.attachGameplay({
    scope,
    address,
    engine,
    create: access => {
      read = access.read
      return new GameplayRuntime({
        ...access,
        ...options,
        scope,
        engine,
        availableServices: ['status', 'activities'],
        manifest: { ...access.manifest, characters: characters.rows, locations: locations.rows },
        projectWorld: () => ({ characterIds: [player, 'character:npc'] }),
      })
    },
  })
  const rules = gameplay.resolver(
    {
      affordances: () => [],
      resolve: () => {
        throw new Error('no base operation')
      },
    },
    interactions === undefined ? {} : { interactions },
  )
  const offers = (events: readonly RulebookEvent[], characterId = player) =>
    rules.affordances({ manifest, characterId, events }).flatMap(row => row.interactions ?? [])
  return {
    gameplay,
    offers,
    manifest,
    genesisEvents,
    read,
    manifestReads: () => characters.reads() + locations.reads(),
  }
}

it('同一菜单内飞讯附件只预检一次，重新查询与切换角色时重新检查', async () => {
  const npc = brandId('character:npc', 'CharacterId')
  const { gameplay, offers, genesisEvents } = await fixture(undefined, {
    messageChannel: {
      contacts: (_, actor) => [actor === player ? npc : player],
      resolve: () => {
        throw new Error('preview must not send a message')
      },
    },
  })
  gameplay.operations.delegate({
    id: MESSAGE_DEFINITION_ID,
    label: '发送消息',
    kind: 'interaction',
    version: 1,
    owner: 'communication',
    ownerVersion: '1',
  })
  let locked = true
  const checks: string[] = []
  const operations = ['letter', 'card'].map(id =>
    defineOperation<Empty>()<Empty, { text: string }>({
      id: 'sample:' + id,
      messageOutcomeField: 'text',
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      offer: ({ actorId }) => [{ id, label: id, targetId: actorId === player ? npc : player, parameters: {} }],
      resolve: () => ({ status: 'accepted', outcome: { text: id }, effects: [] }),
    }),
  )
  gameplay.register(
    {
      ...empty('sample:phone'),
      operations,
      restrictions: [
        {
          id: 'sample:locked',
          operations: [MESSAGE_DEFINITION_ID],
          check: ({ actorId, parameters }) => {
            expect(parameters).toEqual({})
            checks.push(actorId)
            if (locked && actorId === player) return { code: 'LOCKED', message: '未解锁' }
          },
        },
      ],
    },
    {},
  )
  await gameplay.initialize()
  expect(offers(genesisEvents)).toEqual([])
  expect(offers(genesisEvents, npc).map(row => row.label)).toEqual(['letter', 'card'])
  locked = false
  expect(offers(genesisEvents).map(row => row.label)).toEqual(['letter', 'card'])
  expect(checks).toEqual([player, npc, player])
})

it('禁止移动时略过无用的目的地检查，依赖候选的操作仍只得到过滤后的目的地', async () => {
  let move = false
  const interactions: string[] = []
  const { gameplay, manifest, read } = await fixture(undefined, {
    activityPolicy: () => ({ speech: 'free', speechChoices: [], narration: false, move, interactions, operations: [] }),
  })
  const check = vi.fn(({ parameters }: { parameters: { readonly locationId?: unknown } }) =>
    parameters.locationId === 'location:room' ? { code: 'BLOCKED', message: '不可进入' } : undefined,
  )
  const operations = ['look', 'inspect'].map(id =>
    defineOperation<Empty>()<Empty, null>({
      id: 'sample:' + id,
      argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      resultSchema: { type: 'null', nullable: true },
      offer: ({ candidates }) =>
        candidates.flatMap(row =>
          (row.destinations ?? []).map(({ locationId }) => ({
            id: locationId,
            label: id,
            targetId: locationId,
            parameters: {},
          })),
        ),
      resolve: () => ({ status: 'accepted', outcome: null, effects: [] }),
    }),
  )
  gameplay.register(investigationGameplay, { cluePrefix: 'clue:', maxEnergy: 3 })
  gameplay.register(
    {
      ...empty('sample:walk'),
      operations,
      restrictions: [{ id: 'sample:block', operations: ['move'], check }],
    },
    {},
  )
  await gameplay.initialize()
  await gameplay.startActivity('principal:player', investigationGameplay.activities![0]!.key, [
    brandId('character:npc', 'CharacterId'),
  ])
  const events = (await read()).events
  const rules = gameplay.resolver({
    affordances: () => [{ actionType: 'move', actionVersion: 1, destinations: manifest.locations }],
    resolve: () => {
      throw new Error('preview must not move')
    },
  })
  const menu = () => rules.affordances({ manifest, events, characterId: player })
  expect(menu().find(a => a.actionType === 'move')).toBeUndefined()
  expect(check).not.toHaveBeenCalled()
  interactions.push(...operations.map(op => op.id))
  const actions = menu()
  expect(actions.find(a => a.actionType === 'move')).toBeUndefined()
  expect(actions.flatMap(a => a.interactions ?? []).map(row => row.targetRef)).toEqual([
    { kind: 'location', id: 'location:next' },
    { kind: 'location', id: 'location:next' },
  ])
  expect(check).toHaveBeenCalledTimes(2)
  move = true
  expect(menu().find(a => a.actionType === 'move')?.destinations).toEqual([
    { locationId: 'location:next', name: 'Next' },
  ])
  expect(check).toHaveBeenCalledTimes(4)
})

it('多个目标复用已装配的类型索引，仍逐次调用 offer', async () => {
  const { gameplay, offers, genesisEvents, manifestReads } = await fixture()
  let calls = 0
  const look = defineOperation<Empty>()<Empty, null>({
    id: 'sample:look',
    argumentSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    resultSchema: { type: 'null', nullable: true },
    offer: () => {
      calls++
      return ['character:bob', 'location:next', 'entity:cup'].map(targetId => ({
        id: 'look:' + targetId,
        targetId,
        label: '查看',
        parameters: {},
      }))
    },
    resolve: () => ({ status: 'accepted', outcome: null, effects: [] }),
  })
  gameplay.register({ ...empty('sample:views'), operations: [look] }, {})
  await gameplay.initialize()
  const before = manifestReads()
  for (let i = 0; i < 2; i++)
    expect(offers(genesisEvents).map(row => row.targetRef)).toEqual([
      { kind: 'character', id: 'character:bob' },
      { kind: 'entity', id: 'entity:cup' },
      { kind: 'location', id: 'location:next' },
    ])
  expect(calls).toBe(2)
  expect(manifestReads() - before).toBe(0)
})

it('一批未激活的活动操作只折叠一次历史，同长度草稿重新判断', async () => {
  const { gameplay, offers, read } = await fixture()
  const site = investigationGameplay.activities![0]!
  const operations = Array.from({ length: 8 }, (_, i) => ({
    ...searchOperation,
    id: 'sample:seek-' + i,
    activity: { key: site.key, operationId: 'search' },
  }))
  gameplay.register({ ...investigationGameplay, operations }, { cluePrefix: 'clue:', maxEnergy: 3 })
  await gameplay.initialize()
  const history = (await read()).events
  await gameplay.startActivity('principal:player', site.key, [brandId('character:npc', 'CharacterId')])
  const active = (await read()).events.find(event => event.eventType === 'activity.updated')!
  const candidate: RulebookEvent[] = [
    ...history,
    {
      eventType: 'observation.upsert',
      data: { id: 'note', value: { observerId: player, content: { resultDescription: '尚未进入活动。' } } },
    },
  ]
  const counted = countRows(candidate)
  const visits = traceBindings()
  expect(offers(counted.rows)).toEqual([])
  const inactive = visits()
  expect(counted.reads()).toBe(candidate.length)
  candidate[candidate.length - 1] = active
  expect(offers(counted.rows)).toHaveLength(8)
  expect(visits()).toEqual(operations.map(op => op.id))
  expect(inactive).toEqual([])
})

it('只访问前台参与者获 grant 的业务操作，旁观和暂停时跳过整批', async () => {
  const { gameplay, offers, read } = await fixture()
  const operations = Array.from({ length: 8 }, (_, i) => ({
    ...searchOperation,
    id: 'sample:scope-' + i,
    availability: { scope: 'activity' as const, access: 'participant' as const },
  }))
  const grant = {
    id: 'seek',
    operation: { id: operations[3]!.id, version: 1 },
    mode: 'grant' as const,
    requiresTurn: true,
    phases: ['searching'],
  }
  const site = {
    ...investigationGameplay.activities![0]!,
    operations: [],
    bindings: [grant],
    settle: ({ state }: ActivitySettlementInput): ActivitySettlement => ({
      status: 'accepted',
      game: { ...state.game, round: state.game.round + 1 },
      description: '记录调查。',
    }),
  }
  gameplay.register({ ...investigationGameplay, operations, activities: [site] }, { cluePrefix: 'clue:', maxEnergy: 3 })
  await gameplay.initialize()
  const visits = traceBindings()
  expect(offers((await read()).events)).toEqual([])
  const ordinary = visits()
  await gameplay.startActivity('principal:player', site.key, [brandId('character:npc', 'CharacterId')])
  const active = (await read()).events
  expect(offers(active)).toMatchObject([
    {
      definitionRef: grant.operation,
      activityBinding: { id: grant.id, key: site.key, mode: 'grant' },
    },
  ])
  const participant = visits()
  expect(offers(active, brandId('character:bob', 'CharacterId'))).toEqual([])
  const spectator = visits()
  await gameplay.controlActivity('principal:player', site.key, 'suspend')
  expect(offers((await read()).events)).toEqual([])
  expect({ ordinary, participant, spectator, paused: visits() }).toEqual({
    ordinary: [],
    participant: [grant.operation.id],
    spectator: [],
    paused: [],
  })
})

it('反向白名单只访问指定的提供者，准入与候选都维持注册顺序', async () => {
  const operations = Array.from({ length: 8 }, (_, i) => ({ ...searchOperation, id: 'sample:choice-' + i }))
  const first = operations[1]!.id,
    second = operations[6]!.id
  const { gameplay, offers, read } = await fixture([second, first])
  gameplay.register({ ...investigationGameplay, operations }, { cluePrefix: 'clue:', maxEnergy: 3 })
  await gameplay.initialize()
  const visits = traceBindings()
  expect(offers((await read()).events).map(row => row.definitionRef)).toEqual([
    { id: first, version: 1 },
    { id: second, version: 1 },
  ])
  expect(visits()).toEqual([first, second])
})

it('校验草稿只筛一次非状态历史，仍拒绝损坏的状态事件', async () => {
  const { gameplay, read } = await fixture()
  for (let i = 0; i < 6; i++) gameplay.register(empty('sample:quiet-' + i), {})
  gameplay.register(investigationGameplay, { cluePrefix: 'clue:', maxEnergy: 3 })
  await gameplay.initialize()
  const history = (await read()).events
  const counted = countRows(history)
  gameplay.validateCandidate(counted.rows)
  expect(counted.reads()).toBe(history.length)
  expect(() => gameplay.validateCandidate([...history, { eventType: 'status.updated', data: {} }])).toThrow(
    '状态事件损坏',
  )
})

it('无活动节点时不复制历史，正常派发仍按模块排序并响应撤销', async () => {
  const { gameplay, genesisEvents } = await fixture()
  const calls: string[] = []
  const register = (id: string) =>
    gameplay.register(
      {
        ...empty(id),
        afterAction: () => {
          calls.push(id)
          return []
        },
      },
      {},
    )
  const remove = register('sample:z')
  register('sample:a')
  await gameplay.initialize()
  const counted = countRows(genesisEvents)
  expect(gameplay.deriveActivityControl(counted.rows, player, 'start', 'preview', [], { onlyPoints: true })).toEqual([])
  expect(calls).toEqual([])
  expect(counted.reads()).toBe(genesisEvents.length)
  gameplay.deriveActivityControl(genesisEvents, player, 'start', 'first', [])
  remove()
  gameplay.deriveActivityControl(genesisEvents, player, 'start', 'second', [])
  expect(calls).toEqual(['sample:a', 'sample:z', 'sample:a'])
})

it('脚本投影与候选复用相同输入，切换观察者或同长度移动草稿时重新求值', async () => {
  const { Script } = await import('node:vm')
  const { GameplayScript } = await import('@perspectra/providers/activities')
  const { gameplay, offers, genesisEvents } = await fixture()
  const script = new GameplayScript(
    `
    const schema = { type: 'object', properties: {}, required: [], additionalProperties: false }
    module.exports = {
      id: 'sample:local', version: '1', dataVersion: 1, configSchema: schema, requiredServices: [],
      projectState: ({ actorId }) => ({ observer: actorId }),
      operations: [{
        id: 'sample:survey', argumentSchema: schema, resultSchema: { type: 'null' },
        offer: ({ state, locationId }) => [{ id: 'survey', label: state.observer, targetId: locationId, parameters: {} }],
        resolve: () => ({ status: 'accepted', outcome: null, effects: [] })
      }]
    }
    `,
    'survey.js',
    { checkPurity: false },
  )
  onTestFinished(() => script.close())
  gameplay.register(script.definition, {})
  await gameplay.initialize()
  const moved = (characterId: typeof player): RulebookEvent => ({
    eventType: 'character.moved',
    data: { characterId, fromLocationId: 'location:room', toLocationId: 'location:next' },
  })
  const events = [...genesisEvents, moved(brandId('character:npc', 'CharacterId'))]
  const bob = brandId('character:bob', 'CharacterId')
  const original = Script.prototype.runInContext
  let calls = 0
  const vm = vi.spyOn(Script.prototype, 'runInContext').mockImplementation(function (
    this: InstanceType<typeof Script>,
    ...args
  ) {
    // Bootstrap and source loading share the same context. Only the hook invocation has input at call time.
    if (Object.hasOwn(args[0], '__input')) calls++
    return original.apply(this, args)
  })
  try {
    const first = offers(events)
    expect(first).toMatchObject([{ label: player, targetRef: { id: 'location:room' } }])
    expect(calls).toBe(2)
    calls = 0
    expect(offers(events)).toEqual(first)
    const repeated = calls
    expect(offers(events, bob)).toMatchObject([{ label: bob, targetRef: { id: 'location:room' } }])
    events[events.length - 1] = moved(player)
    expect(offers(events)).toMatchObject([{ label: player, targetRef: { id: 'location:next' } }])
    expect(repeated).toBe(0)
  } finally {
    vm.mockRestore()
  }
})
