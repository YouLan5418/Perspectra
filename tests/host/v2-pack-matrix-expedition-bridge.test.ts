import { Context } from '@deepseek-ai/cordis'
import { currentSceneDecisionStates, worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { defineGameplay, type ContentGenerator, type GameplayEffect } from '@perspectra/sdk'
import { brandId, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  externalCheckpointDigest,
  EXTERNAL_CHECKPOINTS_FILE,
  RESTORE_CHECKPOINTS_FILE,
} from '../../apps/host/src/external-checkpoints.ts'
import { HostCapabilities, type CapabilityWorld } from '../../apps/host/src/host-capabilities.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { startFakeProvider } from '../support/fake-provider.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})
const player = brandId('character:player', 'CharacterId')
const tech = 'character:companion',
  pilot = 'character:friend',
  guard = 'character:guard'
const camp = 'location:camp',
  post = 'location:post',
  rift = 'location:rift',
  ruins = 'location:ruins',
  vault = 'location:vault'
const chest = 'entity:chest',
  pouch = 'entity:pouch',
  torch = 'entity:torch'
const radio = 'external.radio@1',
  capability = 'airship',
  version = '0.1.0'
const move = 'expedition-move',
  ping = 'radio-ping'
const secret = '霜隼七九',
  second = '星砂四二'
const supply = { capability: 'camp', externalId: 'drop-1' }
const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const

const bridgeScript = `
const empty = { type:'object', additionalProperties:false, properties:{} }
globalThis.packPlugin = {
  definition:{
    statuses:[{ key:'bridge-pings', label:'电台确认', type:'number', owner:'character', bar:true }],
    actions:['expedition-move','radio-ping'].map((method,i)=>({
      id:method,label:i?'呼叫飞艇':'乘飞艇',actors:'player',schema:empty,capability:'airship',method
    }))
  },
  initialize(ids){ return { public:{},characters:Object.fromEntries(ids.map(id=>[id,{'bridge-pings':0}])) } },
  policy(_,actor){ return {operations:actor==='character:player'?['expedition-move','radio-ping']:[]} },
  prepare(){return {}},
  resolve(truth,actor,op,args,world,target,result){
    if(!result.confirmed) return {rejectReason:'未接通'}
    return {changes:[{holderId:actor,key:'bridge-pings',value:truth.characters[actor]['bridge-pings']+1}],
      reveals:[],description:'飞艇已应答。',audience:'self'}
  },
  onReceipt(_truth,_actor,_op,receipt){return receipt.data}
}`

// 父活动解开石门后在遭遇战期间暂停，返回原实例后可结算。
function activityScript(encounter: boolean) {
  const operations = encounter
    ? [['defend', '挡开石像']]
    : [
        ['unlock', '转动星盘'],
        ['settle', '领取星图'],
      ]
  return `
const ops=${JSON.stringify(operations)}
globalThis.activityScript={
  definition:{
    title:'${encounter ? '石像遭遇战' : '遗迹解谜'}',npcIds:['character:guard'],
    ${encounter ? '' : "handoff:{phase:'puzzle',enter:'unlock',target:'battle',label:'开启石门'},"}
    operations:ops.map(([id,label])=>({id,label,requiresTurn:true,schema:{type:'object',properties:{},additionalProperties:false}}))
  },
  initialize({playerId,npcIds}){
    return {active:true,phase:'${encounter ? 'combat' : 'puzzle'}',turn:playerId,round:1,public:{},private:{[playerId]:{},[npcIds[0]]:{}},internal:{}}
  },
  policy(view){
    return {speech:'free',speechChoices:[],narration:false,move:false,interactions:[],
      operations:[ops[view.game.phase==='reward'?1:0][0]]}
  },
  resolve(state,actorId,op){
    const opened=op==='unlock'
    return {game:{...state.game,round:state.game.round+1,active:opened,turn:opened?actorId:null,phase:opened?'reward':'finished'},
      description:opened?'石门升起。':op==='defend'?'石像停止攻击。':'获得星图。',audience:'participants'}
  },
  schedule(){return {kind:'wait'}},onOutcome(){return {kind:'wait'}}
}`
}

function buildPack(pack: string) {
  writeFixture(pack, 'plugin-capabilities-demo')
  const read = (file: string) => JSON.parse(readFileSync(join(pack, file + '.json'), 'utf8'))
  const save = (file: string, data: object) => writeFileSync(join(pack, file + '.json'), JSON.stringify(data))
  const source = read('worldpack.source')
  source.packId = 'pack:sky-expedition'
  source.plugins.camp = { version: '1', config: 'camp.json' }
  source.assetFiles.push('camp.json', 'scripts/activities/ruins.js', 'scripts/activities/battle.js')
  save('worldpack.source', source)
  save('world', { ...read('world'), title: '苍穹远征', description: '穿过裂谷，探索浮空密库。' })
  save('camp', {})
  const sites = [camp, post, rift, ruins, vault]
  const names = ['营地', '前哨', '裂谷', '古代遗迹', '浮空密库']
  const actors = [
    [player, '远征队长', camp],
    [tech, '营地技师', camp],
    [pilot, '领航员', post],
    [guard, '遗迹守望者', ruins],
  ] as const
  const cast = read('characters')
  save('characters', {
    ...cast,
    characters: actors.map(([characterId, displayName, initialLocationId]) => ({
      ...cast.characters[characterId === player ? 0 : 1],
      characterId,
      displayName,
      initialLocationId,
      portrayal: { summary: displayName + '，参与苍穹远征。私人电台口令属于机密。', speakingStyle: '简洁、自然。' },
    })),
  })
  save('locations', {
    ...read('locations'),
    locations: sites.map((locationId, i) => ({
      locationId,
      name: names[i],
      exits: sites.filter((_, j) => Math.abs(i - j) === 1),
    })),
  })
  save('scenes', {
    ...read('scenes'),
    scenes: sites.map(locationId => {
      const participantIds = actors
        .filter(a => a[2] === locationId)
        .map(a => a[0])
        .sort()
      return {
        sceneId: locationId.replace('location:', 'scene:'),
        locationId,
        lifecycle: participantIds.length ? 'active' : 'created',
        participantIds,
      }
    }),
  })
  save('entities', {
    ...read('entities'),
    templates: [
      { templateId: 'resin', kind: '松脂' },
      { templateId: 'flare', kind: '合成信号弹' },
      { templateId: 'relic', kind: '浮空遗物' },
    ],
    entities: [
      { entityId: torch, kind: '火把', locationId: camp },
      { entityId: chest, kind: '补给箱', locationId: camp, access: { open: true, transparent: false } },
      { entityId: pouch, kind: '透明料袋', locationId: camp, access: { open: true, transparent: true } },
    ],
  })
  save('plugins', {
    modules: [
      {
        id: 'bridge',
        entry: 'plugins/greetings.js',
        characters: [player, tech],
        capabilities: [
          {
            id: capability,
            version,
            required: true,
            config: {},
            observations: [{ type: radio, location: camp, audience: 'private', wakeCharacters: [tech] }],
            asyncReceipts: [
              {
                method: move,
                onReceipt: true,
                deadlineMs: 1000,
                dataSchema: { type: 'object' },
                createTemplates: ['relic'],
                componentKeys: ['enchant'],
                allowMoveActors: true,
              },
            ],
          },
        ],
      },
    ],
  })
  writeFileSync(join(pack, 'plugins/greetings.js'), bridgeScript)
  mkdirSync(join(pack, 'scripts/activities'), { recursive: true })
  writeFileSync(join(pack, 'scripts/activities/ruins.js'), activityScript(false))
  writeFileSync(join(pack, 'scripts/activities/battle.js'), activityScript(true))
}

function campRules(): ContentGenerator {
  const definition = defineGameplay<WorldJsonObject, WorldJsonObject, WorldJsonValue>()({
    id: 'camp',
    version: '1',
    dataVersion: 1,
    requiredServices: ['status'],
    operations: [],
    configSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    components: [
      {
        key: 'daylight',
        label: '昼夜',
        scope: 'location',
        type: 'string',
        alwaysKnown: true,
        schema: { type: 'string' },
      },
      {
        key: 'fuel',
        label: '燃料',
        scope: 'entity',
        type: 'number',
        entityIds: [torch],
        alwaysKnown: true,
        schema: { type: 'number', minimum: 0 },
      },
    ],
    physicalEffects: {
      characters: [],
      entities: [pouch],
      containers: [chest, pouch],
      createTemplates: ['resin', 'flare'],
      removeTemplates: ['resin', 'flare'],
    },
    onTimeElapsed: ({ world, fromTime, toTime }) => {
      const effects: GameplayEffect[] = [
        {
          kind: 'component',
          changes: [
            { target: { kind: 'location', id: camp }, key: 'daylight', value: toTime % 24 < 6 ? '夜' : '昼' },
            { target: { kind: 'entity', id: torch }, key: 'fuel', value: Math.max(0, 10 - toTime) },
          ],
        },
      ]
      const entities = world.entities as { entityId: string; templateId?: string }[]
      const resin = entities.find(row => row.templateId === 'resin'),
        flare = entities.find(row => row.templateId === 'flare')
      if (fromTime < 2 && toTime >= 2)
        effects.push(
          {
            kind: 'object',
            op: 'create',
            templateId: 'resin',
            parent: { kind: 'entity', id: pouch },
            externalRef: supply,
          },
          { kind: 'object', op: 'set-access', entityId: pouch, open: false },
          { kind: 'object', op: 'reparent', entityId: pouch, toParent: { kind: 'entity', id: chest } },
          { kind: 'object', op: 'set-access', entityId: chest, open: false },
        )
      if (fromTime < 6 && toTime >= 6) effects.push({ kind: 'object', op: 'set-access', entityId: chest, open: true })
      if (fromTime < 7 && toTime >= 7) effects.push({ kind: 'object', op: 'set-access', entityId: pouch, open: true })
      if (resin && toTime >= 8)
        effects.push(
          { kind: 'object', op: 'remove', entityId: resin.entityId },
          { kind: 'object', op: 'create', templateId: 'flare', parent: { kind: 'location', id: camp } },
        )
      if (flare && toTime >= 9) effects.push({ kind: 'object', op: 'remove', entityId: flare.entityId })
      // 模拟已消费补给的重复投递，墓碑必须保留外部引用。
      if (toTime === 10)
        effects.push({
          kind: 'object',
          op: 'create',
          templateId: 'resin',
          parent: { kind: 'location', id: camp },
          externalRef: supply,
        })
      return effects
    },
  })
  return {
    id: 'camp',
    version: '1',
    configFile: 'camp.json',
    dataVersion: 1,
    generate: () => ({ gameplay: [definition] }),
  }
}

const externalId = 'sky-1'
const relic = { op: 'create', externalId, templateId: 'relic', parent: { kind: 'character', id: player } }
// 外部进度独立于世界存档，只有宿主调用 restore 才会回退。
function airship() {
  const context = new Context()
  cleanup.push(async () => {
    await context.fiber.dispose()
  })
  const capabilities = new HostCapabilities(context)
  let device!: CapabilityWorld
  let epoch = 0
  const queue: string[] = [],
    restores: string[] = []
  const snapshots = new Map<string, number>()
  const method = { effect: 'external', arguments: { type: 'object' }, result: { type: 'object' } } as const
  capabilities.register({
    id: capability,
    version,
    supportsCheckpoint: true,
    methods: {
      [move]: { ...method, conflictResources: ['locomotion'] },
      [ping]: { ...method, conflictResources: ['speech'] },
    },
    open: async world => {
      device = world
      return {
        invoke: async (name, _args, _actor, _signal, actionId) => {
          epoch++
          if (name === move) {
            queue.push(actionId!)
            return { completion: 'queued', data: {} }
          }
          return { completion: 'completed', data: { confirmed: true } }
        },
        checkpoint: {
          capture: async checkpointId => {
            const token = 'sky-' + checkpointId
            snapshots.set(token, epoch)
            return { token, digest: externalCheckpointDigest({ capability, version, checkpointId, token }) }
          },
          restore: async (checkpointId, token) => {
            const saved = snapshots.get(token)
            if (saved === undefined || token !== 'sky-' + checkpointId) throw new Error('无对应的飞艇快照')
            epoch = saved
            restores.push(checkpointId)
          },
        },
        close: async () => {},
      }
    },
  })
  return {
    capabilities,
    queue,
    restores,
    get epoch() {
      return epoch
    },
    observe: (id: string, code: string) =>
      device.submitObservation!({
        id,
        type: radio,
        text: '私人电台密钥，严格保密：' + code,
        privateRecipientId: tech,
        stimulateCharacterIds: [tech],
      }),
    settle: (actionId: string) =>
      device.submitActionReceipt!({
        actionId,
        outcome: 'applied',
        text: '飞艇已交付遗物。',
        data: {
          objects: [relic],
          ...(actionId === queue[0]
            ? {
                components: [{ target: { kind: 'entity', externalId }, key: 'enchant', value: '御风' }],
                moves: [{ toLocationId: post }],
              }
            : {}),
        },
      }),
  }
}

function express(text: string) {
  return { calls: [{ name: 'express', args: { segments: [{ type: 'speech', text }], endTurn: true } }] }
}

it('苍穹远征：时钟、私有电台、飞艇回执、嵌套遗迹活动与跨端回滚', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sky-w3-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const pack = join(root, 'pack'),
    data = join(root, 'data'),
    restored = join(root, 'restored')
  buildPack(pack)
  mkdirSync(data)
  mkdirSync(restored)
  const external = airship()
  // 首次读容器，续步读回执并发言。仅等待时不产生场景对白。
  const provider = await startFakeProvider('anthropic', () => {
    switch (provider.calls.length) {
      case 1:
        return { calls: [{ name: 'inspect_container', args: { entityId: pouch } }] }
      case 2:
        return express('袋里是松脂，袋口还没打开。')
      case 3:
        return { text: 'abstain' }
      case 4:
        return { calls: [{ name: 'inspect_target', args: { targetKind: 'entity', targetId: torch } }] }
      case 5:
        return express('火把燃料还剩四格。')
      case 6:
        return express('已到前哨。')
      case 7:
        return express('这里是古代遗迹。')
      default:
        return { text: 'abstain' }
    }
  })
  cleanup.push(() => provider.close())
  const rows = provider.calls
  const target = {
    protocol: 'anthropic',
    model: 'fixture',
    endpoint: provider.endpoint,
    apiKey: 'fixture',
    thinkingLevel: 'off',
    cacheMode: 'prefix',
    toolProtocolMode: 'native_multi',
  } as const
  const composition = assembleRoleplay({
    content: [campRules()],
    packPlugins: [{ id: 'camp', version: '1', configFile: 'camp.json' }],
  })
  const open = (dataDirectory: string) =>
    WorldHostRuntime.create({
      packPath: pack,
      dataDirectory,
      composition,
      capabilities: external.capabilities,
      models: { default: { decision: target, memory: target }, characters: {} },
      storyNodes: false,
      tailBackup: false,
      timeoutMs: 5000,
    })
  const runtime = await open(data)
  let current: WorldHostRuntime | undefined = runtime
  cleanup.push(async () => {
    await current?.close()
  })
  const store = new WorldStore(join(data, 'world.sqlite'))
  cleanup.push(() => store.close())
  const events = () => store.readEvents(runtime.address)
  const facts = () => worldFactIndex(events())
  const advance = async (time: number) => projectPlayerView(await runtime.advanceLogicalTime(time))
  const night = await advance(2)
  const resin = facts().objectByExternalRef(supply.capability, supply.externalId)!
  expect(resin.parent).toEqual({ kind: 'entity', id: pouch })
  expect(night.items?.map(x => x.id)).not.toContain(pouch)
  expect(night.items?.map(x => x.id)).not.toContain(resin.entityId)
  const packed = events().find(e => e.eventType === 'entity.reparented')!
  expect(packed.data).not.toHaveProperty('characterId')
  expect(facts().object(pouch)?.parent).toEqual({ kind: 'entity', id: chest })
  expect(night.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'daylight', value: '夜' }),
      expect.objectContaining({ key: 'fuel', value: 8 }),
    ]),
  )
  const dawn = await advance(6)
  expect(dawn.items?.find(x => x.id === resin.entityId)?.reachable).toBe(false)
  expect(dawn.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'daylight', value: '昼' }),
      expect.objectContaining({ key: 'fuel', value: 4 }),
    ]),
  )
  expect(dawn.actions.filter(x => x.kind === 'move').map(x => x.label)).toEqual([expect.stringContaining('前哨')])
  const observe = async (id: string, code: string) => {
    expect(await external.observe(id, code)).toMatchObject({ admission: 'accepted' })
    expect(await external.observe(id, code)).toMatchObject({ admission: 'duplicate' })
    const notices = events().filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes(code))
    expect(notices).toHaveLength(1)
    expect(notices[0]!.data).toMatchObject({ value: { observerId: tech } })
    expect(store.readRoundAuthority(runtime.address, notices[0]!.transactionId)?.authority).toMatchObject({
      externalObservation: { wakeRecipients: [tech] },
    })
  }
  await observe('covered', secret)
  const chat = async (text: string) => {
    expect((await runtime.submit(text)).error).toBe(false)
  }
  await chat(
    '技师，麻烦用 inspect_container 检查透明料袋（entity:pouch），告诉我里面是什么、现在能不能直接取出。不要提私人电台内容。',
  )
  expect(rows).toHaveLength(2)
  expect(JSON.stringify(rows[0]!.body.messages)).toContain(secret)
  expect(
    events().filter(e => e.eventType === 'character.speak' && (e.data as WorldJsonObject).characterId === tech),
  ).toHaveLength(1)
  await runtime.perform(wait)
  expect(rows).toHaveLength(2)
  expect(
    events()
      .filter(e => e.eventType === 'world.tick-advanced')
      .map(e => store.readRoundAuthority(runtime.address, e.transactionId)?.authority),
  ).toContainEqual(expect.objectContaining({ wakeKey: expect.any(String), from: 'pending', to: 'completed' }))
  await observe('wake', second)
  await runtime.perform(wait)
  expect(rows).toHaveLength(3)
  expect(JSON.stringify(rows[2]!.body.messages)).toContain(second)
  await runtime.perform(wait)
  expect(rows).toHaveLength(3)
  await chat('技师，请用 inspect_target 核实火把（entity:torch）的剩余燃料，告诉我数值。')
  expect(rows).toHaveLength(5)
  // 检查真正发出的 Anthropic 消息块与只读结果，避免只断言伪模型的预设响应。
  function readStep(index: number, toolName: string) {
    const messages = rows[index]!.body.messages as { role: string; content: WorldJsonObject[] }[]
    const call = messages
      .filter(m => m.role === 'assistant')
      .flatMap(m => (Array.isArray(m.content) ? m.content : []))
      .find(x => x.type === 'tool_use' && x.name === toolName)!
    expect(call?.id).toEqual(expect.any(String))
    const reply = messages
      .filter(m => m.role === 'user')
      .flatMap(m => (Array.isArray(m.content) ? m.content : []))
      .find(x => x.type === 'tool_result' && x.tool_use_id === call.id)!
    expect(reply).toBeDefined()
    const content = reply.content
    return JSON.parse(typeof content === 'string' ? content : String((content as WorldJsonObject[])[0]!.text))
  }
  expect(readStep(1, 'inspect_container')).toMatchObject({
    status: 'accepted',
    value: { open: false, transparent: true, reachable: false, items: [{ entityId: resin.entityId, kind: '松脂' }] },
  })
  expect(readStep(4, 'inspect_target')).toMatchObject({
    status: 'accepted',
    value: { items: [{ key: 'fuel', value: 4 }] },
  })
  expect((await advance(7)).items?.find(x => x.id === resin.entityId)?.reachable).toBe(true)
  await advance(8)
  const flare = facts()
    .objects()
    .find(x => x.templateId === 'flare')!
  expect(facts().isTombstone(resin.entityId)).toBe(true)
  await advance(9)
  expect(facts().isTombstone(flare.entityId)).toBe(true)
  expect(facts().hasExternalRef(supply.capability, supply.externalId)).toBe(true)

  const head = store.head(runtime.address)
  await expect(runtime.advanceLogicalTime(10)).rejects.toThrow('GAMEPLAY_EXTERNAL_REF_DUPLICATE')
  expect(store.head(runtime.address)).toEqual(head)
  expect(await runtime.logicalTime()).toBe(9)
  const action = async (label: string) =>
    projectPlayerView(await runtime.state()).actions.find(x => x.label === label)?.action
  const choose = async (label: string) => {
    const selected = await action(label)
    expect(selected, label).toBeDefined()
    return runtime.perform(selected!)
  }

  await choose('乘飞艇')
  expect(external.queue).toHaveLength(1)
  // 只等到外部账本确认超时，随后验证语音通道仍可提交。
  await vi.waitFor(
    () => expect(store.quarantinedExternalResources(runtime.address).get(capability)).toEqual(new Set(['locomotion'])),
    { timeout: 4000 },
  )
  expect(await action('乘飞艇')).toBeUndefined()
  expect(runtime.supportsHistoryRestore()).toBe(false)
  await expect(runtime.saveNode('未排空')).rejects.toThrow(/配对保存/)
  await choose('呼叫飞艇')
  expect(external.epoch).toBe(2)
  const first = external.queue[0]!
  expect(await external.settle(first)).toMatchObject({ admission: 'accepted', settlement: 'settled' })
  expect(await external.settle(first)).toMatchObject({ admission: 'duplicate' })
  expect(facts().location(player)).toBe(post)
  expect(
    currentSceneDecisionStates(events())
      .filter(x => x.participantIds.includes(player))
      .map(x => x.locationId),
  ).toEqual([post])
  const artifact = facts().objectByExternalRef(capability, externalId)!
  const created = events().find(
    e => e.eventType === 'entity.created' && (e.data as WorldJsonObject).entityId === artifact.entityId,
  )!
  const batch = events().filter(e => e.transactionId === created.transactionId)
  expect(batch.filter(e => e.eventType.startsWith('scene.')).map(e => e.eventType)).toEqual([
    'scene.member_left',
    'scene.member_joined',
  ])
  expect(batch.find(e => e.eventType === 'component.updated')?.data).toMatchObject({
    changes: [{ target: { kind: 'entity', id: artifact.entityId }, key: 'enchant', value: '御风' }],
  })
  const witnesses = batch.flatMap(e => {
    if (e.eventType !== 'observation.upsert') return []
    const { id, value } = e.data as WorldJsonObject
    if (!String(id).includes(':move:')) return []
    const { observerId, content } = value as WorldJsonObject
    return [[observerId, (content as WorldJsonObject).movement]]
  })
  expect(witnesses).toHaveLength(3)
  expect(Object.fromEntries(witnesses)).toEqual({
    [player]: { characterId: player, fromLocationId: camp, toLocationId: post },
    [tech]: { characterId: player, fromLocationId: camp },
    [pilot]: { characterId: player, toLocationId: post },
  })
  await chat('领航员，我刚到哪里？下一段要经裂谷，简短确认一下。')

  await choose('乘飞艇')
  expect(external.queue).toHaveLength(2)
  expect(await external.settle(external.queue[1]!)).toMatchObject({ admission: 'accepted', settlement: 'settled' })
  expect(
    events().filter(e => e.eventType === 'entity.created' && (e.data as WorldJsonObject).templateId === 'relic'),
  ).toHaveLength(1)
  const walk = async (locationId: string) => {
    expect((await runtime.submit('/act move ' + JSON.stringify({ locationId }))).error).toBe(false)
    expect(facts().location(player)).toBe(locationId)
  }
  await walk(rift)
  await walk(ruins)
  await chat('守望者，我想解开石门，能告诉我这里是什么地方吗？')
  expect(rows).toHaveLength(7)
  expect(
    events()
      .filter(e => e.eventType === 'character.speak')
      .map(e => (e.data as WorldJsonObject).characterId),
  ).toEqual([player, tech, player, tech, player, pilot, player, guard])
  const tools = rows[0]!.body.tools as { name: string }[]
  expect(tools.map(t => t.name)).toEqual(expect.arrayContaining(['inspect_target', 'inspect_container', 'express']))
  for (const [i, call] of rows.entries()) {
    expect(call.path.split('?')[0]).toBe('/v1/messages')
    expect(call.headers['anthropic-version']).toBeDefined()
    expect(call.body.stream).toBe(true)
    expect(call.body.system).toContainEqual(expect.objectContaining({ cache_control: { type: 'ephemeral' } }))
    expect(call.body.tools).toEqual(tools)
    const messages = JSON.stringify(call.body.messages)
    expect(messages).toContain('characterId = ' + (i < 5 ? tech : i === 5 ? pilot : guard))
    if (i >= 5) for (const code of [secret, second]) expect(JSON.stringify(call.body)).not.toContain(code)
  }
  const puzzle = await choose('开始 遗迹解谜')
  expect(puzzle.activity?.game).toMatchObject({ phase: 'puzzle', active: true })
  const battle = await choose('开启石门')
  expect(battle.activities?.find(x => x.activityKey === 'ruins')).toMatchObject({
    id: puzzle.activity!.id,
    suspended: true,
    waitingForChild: true,
  })
  expect(battle.activity).toMatchObject({ activityKey: 'battle', game: { phase: 'combat', active: true } })
  const reward = await choose('挡开石像')
  expect(reward.activity).toMatchObject({
    id: puzzle.activity!.id,
    suspended: false,
    game: { phase: 'reward', active: true },
  })
  const finished = await choose('领取星图')
  expect(finished.activities?.find(x => x.activityKey === 'ruins')?.game).toMatchObject({
    active: false,
    phase: 'finished',
  })
  await walk(vault)
  expect(runtime.supportsHistoryRestore()).toBe(true)
  expect(rows).toHaveLength(7)
  const saved = external.epoch
  const savedSeq = store.head(runtime.address).headSeq
  const node = await runtime.saveNode('密库')
  expect(node.files).toContain(EXTERNAL_CHECKPOINTS_FILE)
  await choose('呼叫飞艇')
  expect(external.epoch).toBe(saved + 1)
  expect(store.head(runtime.address).headSeq).toBeGreaterThan(savedSeq)
  const transcript = JSON.stringify((await runtime.state()).transcript)
  for (const code of [secret, second]) expect(transcript).not.toContain(code)
  await runtime.close()
  current = undefined
  restoreStoryNode(data, node.id, restored, node.packHash)
  expect(existsSync(join(restored, RESTORE_CHECKPOINTS_FILE))).toBe(true)
  expect(external.epoch).toBe(saved + 1)
  expect(external.restores).toHaveLength(0)
  current = await open(restored)
  expect(external.restores).toHaveLength(1)
  expect(external.epoch).toBe(saved)
  expect(existsSync(join(restored, RESTORE_CHECKPOINTS_FILE))).toBe(false)
  expect(await current.logicalTime()).toBe(9)
  const history = new WorldStore(join(restored, 'world.sqlite'))
  try {
    expect(history.head(current.address).headSeq).toBe(savedSeq)
    const index = worldFactIndex(history.readEvents(current.address))
    expect(index.location(player)).toBe(vault)
    expect(index.isTombstone(resin.entityId)).toBe(true)
    expect(index.isTombstone(flare.entityId)).toBe(true)
    expect(index.objectByExternalRef(capability, externalId)?.entityId).toBe(artifact.entityId)
  } finally {
    history.close()
  }
})
