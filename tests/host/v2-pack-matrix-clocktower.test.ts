import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { frontendActionRequest } from '@perspectra/frontend'
import { brandId, isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { createCharacterWorldQueries } from '../../apps/host/src/runtime/character-world-queries.ts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { upgradeWorldSave } from '../../apps/host/src/runtime/pack-upgrade.ts'
import { RevisionStore } from '../../apps/host/src/runtime/revision-store.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { useModelInput } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider, type FakeProviderCall } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

const player = 'character:player'
const partner = 'character:lin'
const witnesses = ['character:wu', 'character:su', 'character:mo'] as const
const notice = '钟楼底层招募夜间巡查员'
const outage = '大厅停电，吊灯熄灭。'
const dial = '寅七刻'
const seal = '蓝蜡完好'

// 两版共用同一空间和日历。密室起初为空，修订时才加入钥匙、齿纹和解谜规则。
function clocktower(pack: string, upgraded: boolean) {
  if (!upgraded) writeFixture(pack, 'rpg-pack')
  const write = (name: string, value: unknown) =>
    writeFileSync(join(pack, name), typeof value === 'string' ? value : JSON.stringify(value))
  const read = (name: string) => JSON.parse(readFileSync(join(pack, name), 'utf8'))
  const rooms = [
    ['hall', '大厅', ['base']],
    ['base', '钟楼底层', ['hall', 'archive', 'loft']],
    ['archive', '档案室', ['base']],
    ['loft', '机关阁楼', ['base', 'vault']],
    ['vault', '密室', ['loft']],
  ] as const
  const locations = rooms.map(([id, name, links]) => ({
    locationId: 'location:' + id,
    name,
    exits: links.map(link => 'location:' + link),
  }))
  const cast = [
    [player, '探员', 'hall', '负责勘查钟楼。'],
    [partner, '林澈', 'hall', '同行的钟表匠，重视核实实物与封条的细节。'],
    [witnesses[0], '吴伯', 'base', '负责底层的夜班，值班牌是紫鹭。'],
    [witnesses[1], '苏晴', 'archive', '负责档案，值班牌是白枫。'],
    [witnesses[2], '莫远', 'loft', '负责阁楼，值班牌是赤帆。'],
  ] as const
  const characters = cast.map(([characterId, displayName, room, summary]) => ({
    characterId,
    displayName,
    initialLocationId: 'location:' + room,
    controllerClass: characterId === player ? 'manual' : 'scripted',
    pronouns: 'ta',
    portrayal: { summary, speakingStyle: '言简意赅。' },
  }))
  write('worldpack.source.json', {
    ...read('worldpack.source.json'),
    packId: 'pack:clocktower',
    plugins: { 'pack-scripts': {}, 'official-world-events': {} },
    assetFiles: ['scripts/status.js', 'scripts/gameplay.cjs', 'world-events.json'],
    scripts: { gameplay: { entry: 'scripts/gameplay.cjs' } },
  })
  write('world.json', { ...read('world.json'), title: '钟楼秘案', description: '旧钟楼的报时突然错乱，探员受邀调查。' })
  write('locations.json', { schemaVersion: 'worldpack-locations/v1', locations })
  write('characters.json', { schemaVersion: 'worldpack-characters/v3', characters })
  write('scenes.json', {
    schemaVersion: 'worldpack-scenes/v2',
    scenes: locations.map(({ locationId }) => {
      const participantIds = characters
        .filter(c => c.initialLocationId === locationId)
        .map(c => c.characterId)
        .sort()
      return {
        sceneId: locationId.replace('location:', 'scene:'),
        locationId,
        participantIds,
        lifecycle: participantIds.length ? 'active' : 'created',
      }
    }),
  })
  write('memory.json', {
    schemaVersion: 'worldpack-memory/v2',
    characters: characters.map(({ characterId }) => ({ characterId, profile: 'standard', attentionTopics: [] })),
  })
  write('cognition.json', {
    schemaVersion: 'worldpack-cognition/v2',
    characters: characters.map(({ characterId }) => ({ characterId, observations: [], goals: [] })),
  })
  const template = { templateId: 'brass-key', kind: '密室钥匙', name: '密室钥匙' }
  write('entities.json', {
    schemaVersion: 'worldpack-entities/v2',
    templates: upgraded ? [template] : [],
    entities: [
      {
        entityId: 'entity:case',
        kind: '上锁木柜',
        name: '上锁木柜',
        locationId: 'location:hall',
        access: { open: false, transparent: false },
      },
      {
        entityId: 'entity:box',
        kind: '水晶盒',
        name: '水晶盒',
        locationId: 'location:hall',
        parent: { kind: 'entity', id: 'entity:case' },
        access: { open: false, transparent: true },
      },
      {
        entityId: 'entity:watch',
        kind: '加密怀表',
        name: '加密怀表',
        locationId: 'location:hall',
        parent: { kind: 'entity', id: 'entity:box' },
      },
      ...(upgraded ? [{ ...template, entityId: 'entity:key', locationId: 'location:vault' }] : []),
    ],
  })
  const when = {
    crossesPackTime: { dayKey: 'day', slotKey: 'slot', slots: ['午后', '傍晚', '深夜'], at: { day: 1, slot: '傍晚' } },
  }
  write('world-events.json', {
    rules: [
      {
        id: 'blackout',
        type: 'power.outage@1',
        when,
        location: 'location:hall',
        observation: outage,
        set: { key: 'power', value: false },
      },
      {
        id: 'patrol',
        type: 'patrol.start@1',
        when: { crossesPackTime: { ...when.crossesPackTime, at: { day: 1, slot: '深夜' } } },
        location: 'location:base',
        observation: '巡夜开始。',
        set: { key: 'patrolling', value: true },
      },
    ],
  })
  write(
    'scripts/status.js',
    `
globalThis.statusScript={
  definition:{
    statuses:[['day','number'],['slot','string'],['power','boolean'],['patrolling','boolean']].map(([key,type])=>({
      key,label:key,type,owner:'public',...(key==='power'?{alwaysKnown:true,locations:['location:hall']}:{})
    })),
    operations:[{id:'dusk',label:'等到傍晚',actors:'player',schema:{type:'object',additionalProperties:false,properties:{}}}]
  },
  initialize:ids=>({
    public:{day:1,slot:'午后',power:true,patrolling:false},
    characters:Object.fromEntries(ids.map(id=>[id,{}]))
  }),
  resolve:()=>({changes:[{key:'slot',holderId:null,value:'傍晚'}],reveals:[],description:'日落了。',audience:'scene'})
}`,
  )
  write('scripts/gameplay.cjs', gameplay(upgraded))
}

function gameplay(upgraded: boolean) {
  const flags = upgraded ? ['opened', 'tested', 'decoded', 'unlocked'] : ['opened', 'tested']
  return `
const schema = { type:'object',properties:{},required:[],additionalProperties:false }
const hall = { kind:'location', id:'location:hall' }
const watch = { kind:'entity', id:'entity:watch' }
const status = (key,value) => ({kind:'status',changes:[{key,value,holderId:null}],reveals:[]})
const mark = (target,values,observers) => ({
  kind:'component',
  changes:Object.entries(values).map(([key,value])=>({target,key,value})),
  reveals:observers.flatMap(observerId=>Object.keys(values).map(key=>({observerId,target,key})))
})
const accepted = effects => ({status:'accepted',outcome:{},effects})
function action(id,label,targetId,available,resolve,extra={}) {
  return {
    id:'clock:'+id, argumentSchema:schema, resultSchema:schema,
    offer:ctx=>available(ctx)?[{id,label,targetId,parameters:{}}]:[],
    resolve,
    ui:{label,group:'调查',targetKind:targetId.startsWith('location:')?'location':'entity'},
    ...extra
  }
}
const local = ctx=>ctx.locationId===hall.id
const both = ['${player}','${partner}']
const flags = ${JSON.stringify(flags)}
module.exports = {
  id:'clocktower',version:'1',dataVersion:1,requiredServices:['status'],configSchema:schema,
  states:flags.map(key=>({
    key,label:key,type:'boolean',owner:'public',alwaysKnown:true,
    locations:key==='decoded'?['location:vault',hall.id]:[hall.id]
  })),
  initializeState:({characterIds})=>({
    public:Object.fromEntries(flags.map(key=>[key,false])),
    characters:Object.fromEntries(characterIds.map(id=>[id,{}]))
  }),
  stateReferences:[{scope:'world',key:'power',type:'boolean',version:1,access:'read'}],
  // 只授权开关容器。显式授权移动怀表会使规则拥有额外移动权限。
  physicalEffects:{containers:['entity:case','entity:box']},
  components:[
    {key:'dial-reading',label:'表盘读数',scope:'entity',type:'string',entityIds:[watch.id]},
    {key:'seal-state',label:'封蜡',scope:'entity',type:'string',entityIds:[watch.id]},
    {key:'power-state',label:'供电',scope:'location',type:'string',locationIds:[hall.id]},
    ${upgraded ? "{key:'key-cut',label:'钥匙齿纹',scope:'entity',type:'string',entityIds:['entity:key']}," : ''}
  ],
  operations:[
    action('open','用馆长钥匙开木柜','entity:case',c=>local(c)&&!c.state.opened,()=>accepted([
      {kind:'object',op:'set-access',entityId:'entity:case',open:true},status('opened',true),
      mark(watch,{'dial-reading':'${dial}','seal-state':'${seal}'},both),
      mark(hall,{'power-state':'通电'},both)
    ])),
    action('test','停电后用电笔实测大厅电源',hall.id,
      c=>local(c)&&c.state.opened&&c.state.power===false&&!c.state.tested,()=>accepted([
      status('tested',true),mark(hall,{'power-state':'断电'},both)
    ]),{npc:{whenToUse:'停电后用电笔实测大厅电源',formatResult:()=>'测电完成。'}}),
    action('take','取出怀表',watch.id,c=>local(c)&&c.state.opened,({actorId})=>accepted([
      {kind:'object',op:'reparent',entityId:watch.id,toParent:{kind:'character',id:actorId}}
    ])),
    ${
      upgraded
        ? `
    action('decode','按表盘读数配对钥匙','entity:key',c=>c.locationId==='location:vault'&&!c.state.decoded,
      ({actorId,parameters})=>parameters.reading!=='${dial}'
        ? {status:'rejected',rejection:{code:'WRONG_DIAL',message:'刻度不符。'}}
        : accepted([
            mark({kind:'entity',id:'entity:key'},{'key-cut':'七齿'},[actorId]),
            {kind:'object',op:'reparent',entityId:'entity:key',toParent:{kind:'character',id:actorId}},
            status('decoded',true)
          ]),
      {argumentSchema:{...schema,properties:{reading:{type:'string',title:'表盘读数'}},required:['reading']}}
    ),
    action('unlock','用七齿钥匙打开水晶盒','entity:box',c=>local(c)&&c.state.decoded&&!c.state.unlocked,()=>accepted([
      {kind:'object',op:'set-access',entityId:'entity:box',open:true},status('unlocked',true)
    ])),`
        : ''
    }
  ]
}`
}

function history(runtime: WorldHostRuntime) {
  const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  try {
    const { address } = runtime
    store.verifyBranchIntegrity(address)
    const events = store.readEvents(address)
    const manifest = store.readManifest(address)!.manifest
    if (!isJsonObject(manifest)) throw new TypeError('无效的世界清单')
    return {
      events,
      facts: worldFactIndex(events),
      hashes: store.manifestRevisions(address).map(row => row.packHash),
      templates: manifest.entityTemplates ?? [],
    }
  } finally {
    store.close()
  }
}

// 即使猜中对象 ID，异地角色也不能读到清单或已向同行者披露的组件。
async function checkRemoteReads(runtime: WorldHostRuntime) {
  const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  try {
    const { address } = runtime
    const queries = createCharacterWorldQueries(store, address)
    const head = store.head(address).headSeq
    for (const actor of witnesses) {
      const input = {
        actorId: brandId(actor, 'CharacterId'),
        branchId: address.branchId,
        asOfWorldSeq: head,
        runtimeEpoch: store.runtimeEpoch(address)!,
        signal: new AbortController().signal,
      }
      for (const [tool, args] of [
        ['inspect_container', { entityId: 'entity:box' }],
        ['inspect_target', { targetKind: 'entity', targetId: 'entity:watch' }],
        ['inspect_target', { targetKind: 'location', targetId: 'location:hall' }],
      ] as const) {
        expect(await queries.get(tool)!.read({ ...input, args })).toEqual({ value: { items: [] }, sourceRefs: [] })
      }
    }
    expect(store.head(address).headSeq).toBe(head)
  } finally {
    store.close()
  }
}

function messages(call: FakeProviderCall) {
  return call.body.messages as {
    role: string
    content: string
    tool_call_id?: string
    tool_calls?: { id: string; function: { name: string } }[]
  }[]
}

it('钟楼秘案：OpenAI 分步查验、停电告示、跨房间隔离、冷升级解谜与旧修订分叉', async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'w1-clocktower-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = join(root, 'pack'),
    dataDirectory = join(root, 'save'),
    revisionStoreDirectory = join(root, 'revisions')
  const revisionStore = new RevisionStore(revisionStoreDirectory)
  clocktower(packPath, false)
  const rev1 = await compileWorldPackSource(packPath, [])

  // 让本地 HTTP 服务按实际收到的工具回执续答。测电使用本轮绑定的选项编号。
  let phase: 'idle' | 'inspect' | 'measure' = 'idle'
  const wires = new Map<string, FakeProviderCall[]>()
  const provider = await startFakeProvider('openai', call => {
    const input = inputFromWire(call.body)
    if (Array.isArray(input.evidence)) return { tool: { updates: [] } }
    const ctx = input.context
    const actor = ctx.character.characterId as string
    const calls = wires.get(actor) ?? []
    calls.push(call)
    wires.set(actor, calls)
    if (actor !== partner || phase === 'idle') return { text: 'abstain' }
    if (input.continuation) {
      const text = phase === 'inspect' ? '盒盖未开，隔盒取不出。' : '电笔确认断电。'
      return { calls: [{ name: 'express', args: { segments: [{ type: 'speech', text }], endTurn: true } }] }
    }
    if (phase === 'inspect')
      return {
        calls: [
          { name: 'inspect_container', args: { entityId: 'entity:box' } },
          { name: 'inspect_target', args: { targetKind: 'entity', targetId: 'entity:watch' } },
        ],
      }
    const rule = ctx.actionRules.findIndex((row: WorldJsonObject) => row.definition === 'clock:test') + 1
    const choice = ctx.affordances.find((row: WorldJsonObject) => row.rule === rule)?.options?.[0]?.[0]
    return { calls: [{ name: 'interact', args: { choice } }] }
  })
  onTestFinished(provider.close)
  const model = 'opencode-go/deepseek-v4.1-flash'
  const base = fakeModels(provider.endpoint, 'openai', model, 'fixture-key', 'official')
  const open = async (packPath: string, dataDirectory: string, cacheMode: 'auto' | 'opencode-go') => {
    const decision = {
      ...base.default.decision,
      toolProtocolMode: 'native_multi' as const,
      thinkingLevel: 'off' as const,
      cacheMode,
    }
    return WorldHostRuntime.create({
      packPath,
      dataDirectory,
      models: { ...base, default: { ...base.default, decision } },
      serialScheduling: true,
      storyNodes: true,
      revisionStoreDirectory,
    })
  }
  let runtime = await open(packPath, dataDirectory, 'auto')
  onTestFinished(() => runtime.close())
  const view = async () => projectPlayerView(await runtime.state())
  let seq = 0
  async function act(label: string, args?: WorldJsonObject) {
    const option = (await view()).actions.find(a => a.label === label)
    expect(option, label).toBeDefined()
    return new FrontendActions(runtime).perform(
      frontendActionRequest({
        operation: 'perform',
        requestId: 'clock-r' + ++seq,
        actionId: 'clock-a' + seq,
        payload: { optionId: option!.id, ...(args ? { arguments: args } : {}) },
      }),
    )
  }
  async function move(room: string) {
    const locationId = 'location:' + room
    await runtime.submit('/act move ' + JSON.stringify({ locationId }))
    expect(history(runtime).facts.location(player)).toBe(locationId)
  }
  // 告示报名只在显式启用实验表的一次性存档中执行。
  const db = new DatabaseSync(join(runtime.dataDirectory, 'world.sqlite'))
  try {
    db.exec(readFileSync('experiments/director-registration/schema.sql', 'utf8'))
  } finally {
    db.close()
  }
  runtime.registerPendingNotice({
    expected: runtime.pendingNoticeCatalog().target,
    requestId: 'night',
    proposal: { text: notice, day: 1, slot: '傍晚', calendarRule: 'patrol', commission: 'signup' },
  })

  const initial = await view()
  expect(initial.items?.map(item => item.id)).toEqual(['entity:case'])
  expect(initial.actions.filter(a => a.kind === 'move').map(a => a.label)).toEqual(['前往 钟楼底层'])
  const opened = await act('用馆长钥匙开木柜')
  expect(opened.items?.find(item => item.id === 'entity:watch')).toMatchObject({
    parent: { kind: 'entity', id: 'entity:box' },
    reachable: false,
  })
  expect(opened.components).toContainEqual(
    expect.objectContaining({ key: 'power-state', value: '通电', current: true }),
  )
  await checkRemoteReads(runtime)
  phase = 'inspect'
  const inspected = await runtime.submit('林澈，请查验水晶盒和里面怀表的表盘、封蜡。')
  phase = 'idle'
  expect(inspected.transcript.some(line => line.text.includes('隔盒取不出'))).toBe(true)
  const continuation = messages(wires.get(partner)!.at(-1)!)
  const reads = continuation.filter(m => m.role === 'tool').slice(-2)
  const requested = continuation.findLast(m => m.role === 'assistant')!.tool_calls!
  expect(requested.map(c => c.function.name)).toEqual(['inspect_container', 'inspect_target'])
  expect(reads.map(m => m.tool_call_id)).toEqual(requested.map(c => c.id))
  expect(reads.map(m => JSON.parse(m.content))).toMatchObject([
    {
      status: 'accepted',
      value: { open: false, transparent: true, reachable: false, items: [{ entityId: 'entity:watch' }] },
    },
    {
      status: 'accepted',
      value: {
        items: [
          { key: 'dial-reading', value: dial, current: true },
          { key: 'seal-state', value: seal, current: true },
        ],
      },
    },
  ])
  const before = history(runtime)
  await expect(act('取出怀表')).rejects.toMatchObject({ pluginId: 'clocktower', operation: 'validateEffect' })
  const blocked = history(runtime)
  expect(blocked.events).toEqual(before.events)
  expect(blocked.facts.object('entity:watch')?.parent).toEqual({ kind: 'entity', id: 'entity:box' })

  // 日历跨过傍晚时，大厅停电，底层同时张贴招募告示。
  await act('等到傍晚')
  expect(runtime.creatorInspection().statusTruth!.public.power).toBe(false)
  expect(
    runtime
      .creatorInspection()
      .worldEvents.filter(e => e.occurrence)
      .map(e => e.rule.id),
  ).toEqual(['blackout'])
  expect(runtime.knownNotices()).toEqual([])
  expect(runtime.boardNotices()).toEqual([])
  phase = 'measure'
  const measured = await runtime.submit('林澈，能用电笔实测一下大厅电源吗？')
  phase = 'idle'
  expect(measured.transcript.some(line => line.text.includes('电笔确认断电'))).toBe(true)
  const receipt = messages(wires.get(partner)!.at(-1)!).findLast(m => m.role === 'tool')!
  expect(JSON.parse(receipt.content)).toMatchObject({ kind: 'world_action', status: 'accepted' })
  expect((await view()).components).toContainEqual(
    expect.objectContaining({ key: 'power-state', value: '断电', current: true }),
  )
  expect(history(runtime).events).toContainEqual(
    expect.objectContaining({
      eventType: 'action.resolved',
      data: expect.objectContaining({ actorId: partner, actionType: 'interact', accepted: true }),
    }),
  )
  await move('base')
  const ids = runtime.boardNotices()
  expect(ids).toHaveLength(1)
  expect(runtime.knownNotices()).toEqual([])
  const learned = await runtime.readPostedNotice(ids[0]!)
  expect(learned).toMatchObject({ text: notice, witnessedAt: null, readAt: expect.any(Number) })
  const enrolled = await act('报名：' + notice)
  expect(enrolled.actions.map(a => a.label)).toContain('已报名，放弃：' + notice)
  await runtime.submit('吴伯，你在这里亲眼看见什么？')
  await move('archive')
  await runtime.submit('苏晴，你在这里亲眼看见什么？')
  await move('base')
  await move('loft')
  await runtime.submit('莫远，你在这里亲眼看见什么？')
  await move('vault')
  const badges = ['紫鹭', '白枫', '赤帆']
  for (const [i, id] of witnesses.entries()) {
    const wire = JSON.stringify(wires.get(id)!.map(call => call.body.messages))
    expect(wire).toContain(badges[i])
    for (const marker of [
      dial,
      seal,
      outage,
      'entity:watch',
      'entity:box',
      'power-state',
      ...badges.filter((_, j) => j !== i),
    ])
      expect(wire).not.toContain(marker)
    expect(wire.includes(notice)).toBe(i === 0)
  }
  const local = JSON.stringify(wires.get(partner)!.map(call => call.body.messages))
  expect(local).toContain(outage)
  expect(local).not.toContain(notice)
  const node = await runtime.saveNode('密室门内')
  expect(node.packHash).toBe(rev1.packHash)
  const old = history(runtime)
  await runtime.close()

  // 冷升级须把新增实体和状态初值与修订记录放在同一事务内。
  clocktower(packPath, true)
  const rev2 = await compileWorldPackSource(packPath, [])
  const result = await upgradeWorldSave({ packPath, dataDirectory, composition: assembleRoleplay(), revisionStore })
  expect(result).toMatchObject({ upgradeKind: 'additive', fromPackHash: rev1.packHash, toPackHash: rev2.packHash })
  runtime = await open(packPath, dataDirectory, 'opencode-go')
  expect(runtime.address.worldId).toBe(node.worldId)
  const upgraded = history(runtime)
  expect(upgraded.hashes).toEqual([rev1.packHash, rev2.packHash])
  expect(upgraded.templates).toMatchObject([{ templateId: 'brass-key' }])
  expect(upgraded.events.slice(0, old.events.length)).toEqual(old.events)
  const added = upgraded.events.slice(old.events.length)
  expect(added.map(e => e.eventType)).toEqual(['pack.upgraded', 'entity.upsert', 'status.updated'])
  expect(new Set(added.map(e => e.transactionId)).size).toBe(1)
  expect(runtime.knownNotices()).toEqual([learned])
  const decode = '按表盘读数配对钥匙'
  await act(decode)
  expect(history(runtime).events.findLast(e => e.eventType === 'action.resolved')?.data).toMatchObject({
    accepted: false,
    rejection: { code: 'GAMEPLAY_ARGUMENTS_INVALID' },
  })
  await act(decode, { reading: '子三刻' })
  const wrong = history(runtime)
  expect(wrong.events.findLast(e => e.eventType === 'action.resolved')?.data).toMatchObject({
    accepted: false,
    rejection: { code: 'WRONG_DIAL' },
  })
  expect(wrong.facts.object('entity:key')?.parent.id).toBe('location:vault')
  const clue = opened.components?.find(c => c.key === 'dial-reading')?.value
  expect(clue).toBe(dial)
  const decoded = await act(decode, { reading: clue! })
  expect(decoded.components).toContainEqual(expect.objectContaining({ key: 'key-cut', value: '七齿', current: true }))
  expect(history(runtime).facts.object('entity:key')?.parent).toEqual({ kind: 'character', id: player })
  await move('loft')
  await move('base')
  await move('hall')
  const priorCalls = provider.calls.length
  const unlocked = await act('用七齿钥匙打开水晶盒')
  expect(unlocked.items?.find(item => item.id === 'entity:watch')?.reachable).toBe(true)
  await act('取出怀表')
  expect(history(runtime).facts.object('entity:watch')?.parent).toEqual({ kind: 'character', id: player })
  expect(provider.calls.length).toBeGreaterThan(priorCalls)
  for (const [index, call] of provider.calls.entries()) {
    expect(call.path).toBe('/v1/chat/completions')
    expect(call.body).toMatchObject({ model, stream: true, reasoning_effort: 'none' })
    expect(call.body.tools).toEqual(provider.calls[0]!.body.tools)
    expect(Boolean(call.headers['x-opencode-session'])).toBe(index >= priorCalls)
  }
  expect((provider.calls[0]!.body.tools as { function: { name: string } }[]).map(t => t.function.name)).toEqual(
    expect.arrayContaining(['inspect_container', 'inspect_target', 'interact', 'express']),
  )
  await runtime.close()

  // 从旧节点按归档包恢复，不能混入当前工作目录的模板、组件或行动。
  const fork = join(root, 'fork')
  restoreStoryNode(dataDirectory, node.id, fork, rev2.packHash, { allowRevisionRestore: true })
  runtime = await open(revisionStore.resolvePackDirectory(node.packHash)!, fork, 'auto')
  const restored = history(runtime)
  expect(restored.hashes).toEqual([rev1.packHash])
  expect(restored.templates).toEqual([])
  expect(restored.events).toEqual(old.events)
  expect(restored.facts.object('entity:key')).toBeUndefined()
  expect(restored.facts.object('entity:watch')?.parent).toEqual({ kind: 'entity', id: 'entity:box' })
  expect(restored.facts.object('entity:box')?.access?.open).toBe(false)
  expect(runtime.knownNotices()).toEqual([learned])
  const forkView = await view()
  expect(forkView.actions.map(a => a.label)).not.toContain(decode)
  expect(forkView.components?.some(c => c.key === 'key-cut')).toBe(false)
  await move('loft')
  await move('base')
  expect((await view()).actions.map(a => a.label)).toContain('已报名，放弃：' + notice)
}, 30000)
