import { Context } from '@deepseek-ai/cordis'
import { deterministicEntityId } from '@perspectra/core'
import { currentSceneDecisionStates, worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { brandId, hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HostCapabilities, type CapabilityWorld } from '../../apps/host/src/host-capabilities.ts'
import { CarrierDevices, carrierDefinitions } from '../../apps/host/src/runtime/carrier-capabilities.ts'
import { PackModules } from '../../apps/host/src/runtime/pack-modules.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})
const player = brandId('character:player', 'CharacterId'),
  ally = 'character:companion',
  friend = 'character:friend'
const front = 'location:front-room',
  back = 'location:back-room',
  far = 'location:far'
const capability = 'demo-device',
  version = '0.1.0',
  type = 'external.notice@1'
const method = { effect: 'external', arguments: { type: 'object' }, result: { type: 'object' } } as const
const methods = {
  queue: { ...method, conflictResources: ['locomotion'] },
  confirm: { ...method, conflictResources: ['speech'] },
  wildcard: method,
}
const parent = { kind: 'character', id: player }
const gift = { op: 'create', externalId: 'gift-42', templateId: 'gift', parent }
const policy = {
  createTemplates: ['gift'],
  removeTemplates: ['gift'],
  containers: ['gift'],
  componentKeys: ['seal'],
  allowMoveActors: true,
}

function catalog() {
  const ctx = new Context()
  cleanup.push(async () => {
    await ctx.fiber.dispose()
  })
  return new HostCapabilities(ctx)
}

async function fixture(permissions: object = policy) {
  const root = mkdtempSync(join(tmpdir(), 'reality-bridge-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const packPath = join(root, 'pack')
  cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
  const read = (file: string) => JSON.parse(readFileSync(join(packPath, file + '.json'), 'utf8'))
  const save = (file: string, data: object) => writeFileSync(join(packPath, file + '.json'), JSON.stringify(data))
  const plugins = read('plugins')
  Object.assign(plugins.modules[0].capabilities[0], {
    observations: [
      { type, location: front, audience: 'private', wakeCharacters: [ally] },
      { type: 'external.mixed@1', location: front, audience: 'scene', privateRecipients: [ally, player] },
    ],
    asyncReceipts: [{ method: 'queue', onReceipt: true, dataSchema: { type: 'object' }, ...permissions }],
  })
  save('plugins', plugins)
  const script = join(packPath, 'plugins/greetings.js')
  if ('activityPoint' in permissions) {
    const manifest = read('worldpack.source')
    manifest.assetFiles.push('scripts/activities/device.js')
    save('worldpack.source', manifest)
    mkdirSync(join(packPath, 'scripts/activities'), { recursive: true })
    writeFileSync(
      join(packPath, 'scripts/activities/device.js'),
      readFileSync('tests/fixtures/status-duel.js', 'utf8')
        .replace('status:drink-potion', 'status:greetings-queue')
        .replace("title: '决斗'", "title: '决斗', points: ['return']")
        .replace(
          'game.round += 1',
          `if (operation === 'receipt:return' && actorId === 'character:player')
          return { game: {...game, active:false, turn:null, phase:'ended'}, description:'同行者回去。',
            audience:'participants', points:[{id:'return'}], moves:[{characterId:target,locationId:'location:back-room'}] }
          game.round += 1`,
        ),
    )
    writeFileSync(
      script,
      readFileSync(script, 'utf8').replace("method: 'queue'", "method: 'queue',activities:['device']"),
    )
  }
  writeFileSync(
    script,
    readFileSync(script, 'utf8')
      .replace(
        'globalThis.packPlugin = {',
        'globalThis.packPlugin = { onReceipt(_truth, _actor, _op, receipt) { return receipt.data },',
      )
      .replace(
        'actions: [',
        "actions: [{id:'wildcard',label:'设备独占',schema:empty, capability:'demo-device',method:'wildcard'},",
      ),
  )
  const entities = read('entities')
  entities.templates = [
    { templateId: 'gift', kind: '礼盒', access: { open: true, transparent: false } },
    { templateId: 'denied', kind: '未授权' },
  ]
  entities.entities.push({
    entityId: 'entity:box',
    locationId: front,
    kind: '柜子',
    access: { open: true, transparent: false },
  })
  save('entities', entities)
  const locations = read('locations')
  locations.locations[0].exits = [back]
  locations.locations.push({ locationId: far, name: '远处' })
  save('locations', locations)
  const characters = read('characters')
  const scenes = read('scenes')
  for (const [id, location] of [
    ['arrival', back],
    ['distant', far],
  ] as const) {
    const characterId = 'character:' + id
    characters.characters.push({
      ...characters.characters[1],
      characterId,
      displayName: id,
      initialLocationId: location,
    })
    if (location === far) scenes.scenes.push({ sceneId: 'scene:far', locationId: far, participantIds: [] })
    const scene = scenes.scenes.at(-1)
    scene.lifecycle = 'active'
    scene.participantIds.push(characterId)
  }
  save('characters', characters)
  save('scenes', scenes)
  const capabilities = catalog()
  let device!: CapabilityWorld
  const ids: string[] = []
  capabilities.register({
    id: capability,
    version,
    methods,
    open: async world => {
      device = world
      return {
        invoke: async (_method, _args, _actor, _signal, id) => {
          ids.push(id!)
          return { completion: 'queued', data: {} }
        },
        close: async () => {},
      }
    },
  })
  const model = await startDecisionStub()
  cleanup.push(() => model.close())
  model.decide = () => ({ decision: 'abstain' })
  const bind = vi.spyOn(PackModules.prototype, 'bind')
  const runtime = await WorldHostRuntime.create({
    packPath,
    dataDirectory: join(root, 'data'),
    capabilities,
    models: model.models,
  })
  cleanup.push(() => runtime.close())
  const modules = bind.mock.instances.at(-1)
  if (!(modules instanceof PackModules)) throw new Error('世界未绑定设备模块')
  const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  cleanup.push(() => store.close())
  const events = () => store.readEvents(runtime.address)
  const queue = async () => {
    const count = ids.length
    await runtime.perform({
      actionType: 'interact',
      parameters: {
        bindingId: 'status',
        definitionRef: { id: 'status:greetings-queue', version: 1 },
        targetRef: { kind: 'character', id: player },
        arguments: {},
      },
    })
    expect(ids).toHaveLength(count + 1)
    return ids.at(-1)!
  }
  const submit = (actionId: string, data: WorldJsonObject) =>
    device.submitActionReceipt!({ actionId, outcome: 'applied', data })
  return { modules, store, runtime, model, events, queue, submit, observe: device.submitObservation! }
}

it('仅私有接收者收到观察并在同一事务获得显式唤醒，定向通道不会退化为广播', async () => {
  const { observe, store, runtime, events } = await fixture()
  const input = {
    id: 'secret',
    type,
    text: '只给同行者的提示',
    privateRecipientId: ally,
    stimulateCharacterIds: [ally],
  }
  await expect(observe(input)).resolves.toMatchObject({ admission: 'accepted' })
  await expect(observe(input)).resolves.toMatchObject({ admission: 'duplicate' })
  const rows = events().filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes(input.text))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.data).toMatchObject({ value: { observerId: ally } })
  expect(store.readRoundAuthority(runtime.address, rows[0]!.transactionId)?.authority).toMatchObject({
    externalObservation: { wakeRecipients: [ally] },
  })
  expect(JSON.stringify((await runtime.state()).transcript)).not.toContain(input.text)
  await expect(observe({ ...input, id: 'bad', privateRecipientId: friend, stimulateCharacterIds: [] })).rejects.toThrow(
    TypeError,
  )
  await expect(observe({ ...input, id: 'cross', stimulateCharacterIds: [ally, friend] })).rejects.toThrow(TypeError)
  await expect(observe({ id: 'missing', type, text: '不应广播' })).rejects.toThrow('requires privateRecipientId')
  const silent = { id: 'silent', type: 'external.mixed@1', text: '静默投递', privateRecipientId: ally }
  await expect(observe(silent)).resolves.toMatchObject({ admission: 'accepted' })
  await expect(observe({ ...silent, privateRecipientId: player })).rejects.toThrow('Conflicting')
  const last = events().at(-1)!
  expect(store.readRoundAuthority(runtime.address, last.transactionId)?.authority).toMatchObject({
    externalObservation: { wakeRecipients: [] },
  })
})

it('按资源交集拦截，能力通配与旧查询仍隔离所有外写，预留账本携带资源', async () => {
  const { modules, queue } = await fixture()
  const reserve = vi.spyOn(WorldStore.prototype, 'reserveExternalAction')
  await queue()
  expect(reserve.mock.calls[0]?.[1].conflictResources).toEqual(['locomotion'])
  const all = new Set(['greetings-queue', 'greetings-confirm', 'greetings-wildcard'])
  const liveResources = modules.readQuarantinedResources
  delete modules.readQuarantinedResources
  modules.readQuarantinedCapabilities = () => new Set([capability])
  expect(modules.blockedWrites(player).operations).toEqual(all)
  const blocked = new Set(['locomotion'])
  modules.readQuarantinedResources = () => new Map([[capability, blocked]])
  expect(modules.blockedWrites(player)).toEqual({
    operations: new Set(['greetings-queue', 'greetings-wildcard']),
    capabilities: new Set([capability]),
  })
  expect(modules.blockedWrites(friend).operations.size).toBe(0)
  blocked.add('*')
  expect(modules.blockedWrites(player).operations).toEqual(all)
  if (liveResources) modules.readQuarantinedResources = liveResources
})

it('跨回执与墓碑去重，组件解析同批对象，离场、到场和本人各自只看到可见路段', async () => {
  const { events, queue, submit } = await fixture()
  const id = await queue()
  const data = {
    objects: [gift, gift],
    components: [
      { target: { kind: 'entity', externalId: gift.externalId }, key: 'seal', value: '封存', reveals: [ally] },
    ],
    moves: [{ toLocationId: back }],
  }
  await expect(submit(id, data)).resolves.toMatchObject({ admission: 'accepted', settlement: 'settled' })
  const entityId = deterministicEntityId({
    actionId: `${id}:ext:${capability}:${gift.externalId}`,
    ordinal: 0,
    sourceModuleId: 'greetings',
  })
  const all = events()
  const created = all.find(e => e.eventType === 'entity.created')!
  expect(created.data).toMatchObject({
    entityId,
    externalRef: { capability, externalId: gift.externalId },
    interactionId: id,
  })
  const batch = all.filter(e => e.transactionId === created.transactionId)
  // Core 在迁移时提交成员增量，整场 upsert 只用于初始化。
  expect(batch.filter(e => e.eventType.startsWith('scene.')).map(e => e.eventType)).toEqual([
    'scene.member_left',
    'scene.member_joined',
  ])
  const move = batch.findIndex(e => e.eventType === 'character.moved')
  expect(move).toBeGreaterThan(-1)
  expect(batch[move + 1]?.eventType).toBe('scene.member_left')
  expect(
    currentSceneDecisionStates(all)
      .filter(scene => scene.participantIds.includes(player))
      .map(scene => scene.locationId),
  ).toEqual([back])
  const change = { target: { kind: 'entity', id: entityId }, key: 'seal', value: '封存' }
  expect(batch.find(e => e.eventType === 'component.updated')?.data).toEqual({
    source: { kind: 'receipt', actorId: player, operation: 'greetings-queue', moduleId: 'greetings', actionId: id },
    changes: [change],
    reveals: [{ ...change, observerId: ally }],
  })
  const routes = batch.flatMap(e => {
    if (e.eventType !== 'observation.upsert') return []
    const { value, id } = e.data as WorldJsonObject
    if (!String(id).includes(':move:')) return []
    const { observerId, content } = value as WorldJsonObject
    return [[observerId, (content as WorldJsonObject).movement]]
  })
  expect(Object.fromEntries(routes)).toEqual({
    [player]: { characterId: player, fromLocationId: front, toLocationId: back },
    [ally]: { characterId: player, fromLocationId: front },
    [friend]: { characterId: player, fromLocationId: front },
    'character:arrival': { characterId: player, toLocationId: back },
  })
  await expect(submit(id, data)).resolves.toMatchObject({ admission: 'duplicate' })
  expect(events()).toHaveLength(all.length)
  const settle = async (data: WorldJsonObject) =>
    expect(submit(await queue(), data)).resolves.toMatchObject({ settlement: 'settled' })
  await settle({
    objects: [
      gift,
      { op: 'reparent', externalId: gift.externalId, parent: { kind: 'location', id: back } },
      { op: 'set-access', entityId, open: false },
    ],
    moves: [{ toLocationId: back }],
  })
  expect(worldFactIndex(events()).object(entityId)).toMatchObject({ locationId: back, access: { open: false } })
  await settle({ objects: [{ op: 'remove', externalId: gift.externalId }] })
  await settle({ objects: [gift] })
  expect(events().filter(e => e.eventType === 'entity.created')).toHaveLength(1)
  const facts = worldFactIndex(events())
  expect(facts.isTombstone(entityId)).toBe(true)
  expect(facts.hasExternalRef(capability, gift.externalId)).toBe(true)
  expect(facts.objectByExternalRef(capability, gift.externalId)).toBeUndefined()
})

it.each([
  ['模板', { objects: [gift, { ...gift, externalId: 'other', templateId: 'denied' }] }],
  ['容器', { objects: [gift, { op: 'set-access', entityId: 'entity:box', open: false }] }],
  ['组件', { objects: [gift], components: [{ target: { kind: 'location', id: front }, key: 'other', value: 1 }] }],
  ['移动', { objects: [gift], moves: [{ toLocationId: back }] }],
  ['跨角色', { objects: [gift], moves: [{ characterId: friend, toLocationId: back }] }],
  ['有限出口', { objects: [gift], moves: [{ toLocationId: far }] }],
] as const)('拒绝未授权的%s且无部分提交', async (label, data) => {
  const { queue, submit, events } = await fixture({ ...policy, allowMoveActors: label !== '移动' })
  const id = await queue()
  const before = events()
  await expect(submit(id, data)).resolves.toMatchObject({ settlement: 'failed' })
  expect(events()).toEqual(before)
})

it('活动回执结算点以原始行动者执行，参与者移动只迁移一次并向到场者发观察', async () => {
  const { runtime, queue, submit, events } = await fixture({ activityPoint: 'return' })
  await runtime.activityAction({
    activityKey: 'device',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: 'start-device',
  })
  const id = await queue()
  await expect(submit(id, { activity: { point: 'return' } })).resolves.toMatchObject({ settlement: 'settled' })
  const all = events()
  const move = all.find(e => e.eventType === 'character.moved')!
  expect(move.data).toMatchObject({
    characterId: ally,
    fromLocationId: front,
    toLocationId: back,
    movementSource: { actorId: player, operation: 'receipt:return' },
  })
  const batch = all.filter(e => e.transactionId === move.transactionId)
  expect(batch.filter(e => e.eventType.startsWith('scene.')).map(e => e.eventType)).toEqual([
    'scene.member_left',
    'scene.member_joined',
  ])
  expect(
    batch.filter(
      e =>
        e.eventType === 'observation.upsert' &&
        String((e.data as WorldJsonObject).id).endsWith(':move:' + ally + ':character:arrival'),
    ),
  ).toHaveLength(1)
})

const address = {
  tenantId: brandId('tenant:test', 'TenantId'),
  worldId: brandId('world:test', 'WorldId'),
  branchId: brandId('branch:test', 'BranchId'),
}
const world = { address, worldVersion: 'mounted', requestCharacter: async () => ({}) }
const requirement = {
  id: capability,
  version,
  required: true,
  config: {},
  characters: [ally],
  observations: [{ type, location: front, witnesses: [], wakeCharacters: [ally], privateRecipients: [ally] }],
}

it('Carrier 透传私有投递，检查点严格匹配设备、记录和连接，拒绝与断线均失败', async () => {
  const definitions = carrierDefinitions([{ id: capability, version, methods, supportsCheckpoint: true }])
  const devices = new CarrierDevices(definitions)
  const host = catalog()
  host.register(devices.providers()[0]!)
  expect(host.list()).toEqual([{ id: capability, version, methods, supportsCheckpoint: true }])
  const observe = vi.fn(async () => ({ admission: 'accepted', processing: 'recorded' }) as const)
  const session = await host.attach({ ...world, submitExternalObservation: observe }, [requirement])
  expect(session.allExternalCheckpointCapable).toBe(false)
  const life = new AbortController()
  const frames: Record<string, unknown>[] = []
  const { ready, receive } = devices.bind(
    [capability + '@' + version],
    () => ({ ...address, worldVersion: world.worldVersion }),
    life.signal,
    message => {
      frames.push({ ...message })
      return true
    },
    true,
    false,
  )
  const header = { capabilityId: capability, version, deviceScope: ready[0]!.deviceScope }
  expect(session.allExternalCheckpointCapable).toBe(true)
  const observation = { id: 'private', type, text: '只有本人可见', privateRecipientId: ally }
  receive({ type: 'world.observe', id: 'inbound', ...header, observation })
  expect(observe).toHaveBeenCalledWith(
    { id: capability, version, characters: [ally] },
    requirement.observations[0],
    observation,
    expect.any(AbortSignal),
  )
  const checkpointId = 'node-1',
    token = 'opaque-token'
  const capture = session.captureCheckpoints(checkpointId)
  const request = frames.at(-1)!
  expect(request).toEqual({ ...header, type: 'capability.checkpoint_capture', id: expect.any(String), checkpointId })
  receive({ ...request, type: 'capability.checkpoint_captured', token })
  const records = await capture
  const fields = { capability, version, checkpointId, token }
  expect(records).toEqual([
    { ...fields, digest: hashWorldJson('external-checkpoint/v1', fields), capturedAt: expect.any(String) },
  ])
  const restore = session.restoreCheckpoints(records)
  const restoreFrame = frames.at(-1)!
  expect(restoreFrame).toEqual({
    ...header,
    type: 'capability.checkpoint_restore',
    id: expect.any(String),
    checkpointId,
    token,
  })
  receive({ ...header, id: restoreFrame.id, type: 'capability.checkpoint_restored', ok: true })
  await restore
  const bad = session.restoreCheckpoints(records)
  receive({ ...header, id: frames.at(-1)!.id, type: 'capability.checkpoint_restored', ok: false })
  await expect(bad).rejects.toThrow()
  const invalid = session.captureCheckpoints(checkpointId)
  receive({ ...header, id: frames.at(-1)!.id, type: 'capability.checkpoint_captured', token: '字'.repeat(1500) })
  await expect(invalid).rejects.toThrow()
  const disconnected = session.captureCheckpoints(checkpointId)
  life.abort()
  await expect(disconnected).rejects.toThrow()
  expect(session.allExternalCheckpointCapable).toBe(false)
  await expect(session.restoreCheckpoints(records)).rejects.toThrow()
})

it('恢复前完整核验所有记录，纯入站设备同样受检查点约束', async () => {
  const host = catalog()
  const restore = vi.fn(async () => {})
  let online = true
  for (const id of [capability, 'observer']) {
    host.register({
      id,
      version,
      methods: id === capability ? methods : { read: { ...method, effect: 'read' } },
      supportsCheckpoint: true,
      open: async () => ({
        invoke: async () => ({ completion: 'rejected', data: null }),
        close: async () => {},
        availability: () => (online ? 'online' : 'offline'),
        checkpoint: { capture: async checkpointId => ({ token: id + checkpointId, digest: 'device' }), restore },
      }),
    })
  }
  const session = await host.attach(world, [{ ...requirement, id: 'observer' }, requirement])
  const records = await session.captureCheckpoints('node')
  expect(records.map(row => row.capability)).toEqual([capability, 'observer'])
  for (const invalid of [
    records.slice(1),
    [records[0]!, records[0]!],
    [records[0]!, { ...records[1]!, token: 'changed' }],
    [records[0]!, { ...records[1]!, version: 'changed' }],
  ]) {
    await expect(session.restoreCheckpoints(invalid)).rejects.toThrow()
  }
  expect(restore).not.toHaveBeenCalled()
  await session.restoreCheckpoints(records)
  expect(restore).toHaveBeenCalledTimes(2)
  online = false
  expect(session.allExternalCheckpointCapable).toBe(false)
  await expect(session.captureCheckpoints('node')).rejects.toThrow()
  await session.close()
  expect(session.allExternalCheckpointCapable).toBe(false)
})

it('能力目录和 Carrier 一致拒绝冲突资源声明错误，缺少检查点钩子时禁止保存', async () => {
  const host = catalog()
  const provider = {
    id: capability,
    version,
    methods,
    open: async () => ({
      invoke: async () => ({ completion: 'rejected', data: null }) as const,
      close: async () => {},
    }),
  }
  for (const spec of [
    { ...method, effect: 'read' as const, conflictResources: ['speech'] },
    ...[[], ['bad id'], ['speech', 'speech'], Array.from({ length: 9 }, (_, i) => 'r' + i)].map(conflictResources => ({
      ...method,
      conflictResources,
    })),
  ]) {
    const row = { id: capability, version, methods: { queue: spec } }
    expect(() => carrierDefinitions([row])).toThrow()
    expect(() => host.register({ ...provider, ...row })).toThrow()
  }
  expect(() => carrierDefinitions([{ id: capability, version, methods, supportsCheckpoint: 1 }])).toThrow()
  host.register({ ...provider, supportsCheckpoint: false })
  expect(host.list()[0]).not.toHaveProperty('supportsCheckpoint')
  const session = await host.attach(world, [requirement])
  expect(session.allExternalCheckpointCapable).toBe(false)
  await expect(session.captureCheckpoints('missing')).rejects.toThrow()
})

it('正常场景对话已覆盖更早的外部观察唤醒时自动消化，不再同周期重复唤醒', async () => {
  const waitAction = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
  const f1 = await fixture()
  const calls1: { actor: string; sawSecret: boolean }[] = []
  f1.model.decide = (actor, input) => {
    calls1.push({ actor, sawSecret: JSON.stringify(input.context).includes('密报口令') })
    if (actor !== ally) return { decision: 'abstain' }
    return {
      decision: 'publish',
      segments: [{ type: 'speech', text: '收到密报了。' }],
    }
  }
  await expect(
    f1.observe({
      id: 'covered-by-chat',
      type,
      text: '密报口令：青松',
      privateRecipientId: ally,
      stimulateCharacterIds: [ally],
    }),
  ).resolves.toMatchObject({ admission: 'accepted' })
  // 玩家立即在同场景发话，ally 在正常场景反应中已读到该观察并回复，不应被 event-wake 再叫醒第二次
  await f1.runtime.submit('阿岚，你耳麦刚响了吗？')
  expect(calls1.filter(c => c.actor === ally)).toEqual([{ actor: ally, sawSecret: true }])
  // 后续 wait 也不会重新触发已被覆盖消化的 wake
  await f1.runtime.perform(waitAction)
  expect(calls1.filter(c => c.actor === ally)).toHaveLength(1)
  const wakeAuthority = f1
    .events()
    .filter(e => e.eventType === 'world.tick-advanced')
    .map(e => f1.store.readRoundAuthority(f1.runtime.address, e.transactionId)?.authority)
    .find(a => typeof a?.wakeKey === 'string' && a.from === 'pending' && a.to === 'completed')
  expect(wakeAuthority).toMatchObject({ from: 'pending', to: 'completed' })
})

it('玩家仅 wait 且无场景反应覆盖时，外部私有观察仍照常通过 event-wake 唤醒一次', async () => {
  const waitAction = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
  const f2 = await fixture()
  const calls2: string[] = []
  f2.model.decide = actor => {
    calls2.push(actor)
    return { decision: 'abstain' }
  }
  await expect(
    f2.observe({
      id: 'woken-on-wait',
      type,
      text: '仅等待时触发',
      privateRecipientId: ally,
      stimulateCharacterIds: [ally],
    }),
  ).resolves.toMatchObject({ admission: 'accepted' })
  await f2.runtime.perform(waitAction)
  expect(calls2).toEqual([ally])
})
