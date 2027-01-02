import { expect, it, onTestFinished } from 'vitest'
import { useModelInput } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { worldFactIndex } from '@perspectra/core/kernel'
import { WorldStore, type ComponentChange } from '@perspectra/core/store'
import { defineGameplay, type ContentGenerator, type GameplayEffect } from '@perspectra/sdk'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { writeFixture } from '../fixtures/world-source.ts'

const player = 'character:player'
const captain = 'character:captain'
const hall = 'location:hall'
const seal = '青鸾封签7391'
const cipher = '白鹭潮汐8426'

function guildPack(pack: string) {
  writeFixture(pack, 'private-roles')
  mkdirSync(join(pack, 'scripts/activities'), { recursive: true })
  const save = (key: string, data: object) => writeFileSync(join(pack, key + '.json'), JSON.stringify(data))
  const read = (key: string) => JSON.parse(readFileSync(join(pack, key + '.json'), 'utf8'))
  const rooms = [
    [hall, '商会正厅'],
    ['location:vault', '鉴宝密室'],
    ['location:depot', '商队仓库'],
    ['location:pier', '港口栈桥'],
  ] as const
  const cast = [
    [player, '竞买人', hall, '参加大祭竞拍。'],
    ['character:auctioneer', '拍卖师', hall, '主持大祭的密封暗标拍卖。底价公开，竞买人的出价和封签保密。'],
    ['character:expert', '鉴宝师', 'location:vault', '熟悉古青瓷，参加两轮鉴宝对赌，每轮可用鉴真或判伪操作下注。'],
    ['character:rival', '竞争对手', 'location:depot', '在仓库盘点商队补给，关注竞拍行情。'],
    [captain, '船长', 'location:pier', '负责港口船运与封签交接。'],
  ] as const
  save('world', { ...read('world'), title: '商会双线大祭', description: '拍卖与补给日程在大祭期间交错展开。' })
  save('characters', {
    schemaVersion: 'worldpack-characters/v3',
    characters: cast.map(([characterId, displayName, initialLocationId, summary]) => ({
      characterId,
      displayName,
      initialLocationId,
      controllerClass: characterId === player ? 'manual' : 'scripted',
      pronouns: '你',
      portrayal: { summary, speakingStyle: '简短自然，重视商会信义。' },
    })),
  })
  save('locations', {
    schemaVersion: 'worldpack-locations/v1',
    locations: rooms.map(([locationId, name], i) => ({
      locationId,
      name,
      exits: rooms.filter((_, j) => Math.abs(i - j) === 1).map(([id]) => id),
    })),
  })
  save('scenes', {
    schemaVersion: 'worldpack-scenes/v2',
    scenes: rooms.map(([locationId]) => ({
      sceneId: locationId.replace('location:', 'scene:'),
      locationId,
      lifecycle: 'active',
      participantIds: cast
        .filter(([, , room]) => room === locationId)
        .map(([id]) => id)
        .sort(),
    })),
  })
  save('entities', {
    schemaVersion: 'worldpack-entities/v2',
    entities: [],
    templates: [{ templateId: 'vase', kind: '青瓷拍品' }],
  })
  save('memory', {
    schemaVersion: 'worldpack-memory/v2',
    characters: cast.map(([characterId]) => ({ characterId, profile: 'standard', attentionTopics: [] })),
  })
  save('cognition', {
    schemaVersion: 'worldpack-cognition/v2',
    characters: cast.map(([characterId]) => ({ characterId, observations: [], goals: [] })),
  })
  save('communication', { medium: '密信', contacts: { [player]: [captain], [captain]: [player] } })
  save('autonomy', {
    characters: [
      {
        characterId: 'character:rival',
        triggers: [{ actionType: 'speak' }],
        everyPlayerTurns: 1,
        opportunities: 1,
        interactions: [],
        locationIds: ['location:depot'],
        waitForDecision: true,
      },
    ],
  })
  save('cargo', { enabled: true })
  const assets = ['communication.json', 'autonomy.json', 'cargo.json']
  function script(name: string, code: string) {
    const path = 'scripts/' + name + '.js'
    assets.push(path)
    writeFileSync(join(pack, path), code)
  }
  script(
    'pacing',
    `globalThis.pacingScript={
    definition:{cycleRounds:16,chance:1,cooldownRounds:{low:8,medium:8,high:8},recoveryRounds:0,beats:{bell:{intensity:'low'}}},
    beats:{bell:{when:()=>[['大祭开市',true]],apply:()=>({notice:'大祭的钟声从正厅传来。'})}}
  }`,
  )
  const common = `
    const operation=(id,label)=>({id,label,requiresTurn:true,schema:{type:'object',properties:{},additionalProperties:false}})
    const policy=operations=>({speech:'free',speechChoices:[],narration:false,move:false,interactions:[],operations})
    const wait=()=>({kind:'wait'})
  `
  script(
    'activities/auction',
    common +
      `
    globalThis.activityScript={
      definition:{title:'商会拍卖会',npcIds:['character:auctioneer'],
        operations:[operation('open','开标并入密室'),operation('settle','落槌结算')],
        handoff:{phase:'prepare',enter:'open',target:'duel',autoEnter:true}},
      initialize({playerId,npcIds}){
        return {active:true,phase:'prepare',turn:playerId,round:1,public:{floor:320,lot:'青瓷瓶',method:'密封暗标，出价保密'},
          private:{[playerId]:{bid:7391,seal:'${seal}'},[npcIds[0]]:{}},internal:{}}
      },
      policy(view){return policy(view.game.phase==='prepare'?['open']:['settle'])},
      resolve({game},actor,op){
        if(op==='open') return {game:{...game,phase:'bidding',round:2},
          description:'竞价开始，竞买人入密室验看青瓷。',audience:'participants',
          moves:[{characterId:actor,locationId:'location:vault'}]}
        return {game:{...game,active:false,phase:'settled',turn:null,public:{...game.public,
          sold:game.private[actor].bid>=game.public.floor}},description:'暗标达到底价，落槌成交。',audience:'participants'}
      },schedule:wait,onOutcome:wait
    }`,
  )
  script(
    'activities/duel',
    common +
      `
    globalThis.activityScript={
      definition:{title:'密室鉴宝对赌',npcIds:['character:expert'],operations:[
        operation('stake','押真并请鉴宝师下注'),operation('authentic','鉴真'),operation('forged','判伪'),operation('leave','携鉴定书回正厅')]},
      initialize({playerId,npcIds}){
        return {active:true,phase:'wager',round:1,turn:playerId,public:{results:[],clue:'第一件釉面莹润，足底有老窑痕。'},
          private:{[playerId]:{},[npcIds[0]]:{}},internal:{answers:['authentic','forged']}}
      },
      policy(view,actor){
        if(view.game.turn!==actor) return policy([])
        return policy(actor===view.participants[0] ? [view.game.phase==='scored'?'leave':'stake']:['authentic','forged'])
      },
      resolve({game,participants},actor,op){
        if(op==='leave') return {game:{...game,active:false,phase:'finished',turn:null},description:'鉴定书交付，竞买人回到正厅。',
          audience:'participants',moves:[{characterId:actor,locationId:'location:hall'}]}
        if(op==='stake') return {game:{...game,turn:participants[1]},description:'竞买人押真。轮到鉴宝师，选择鉴真或判伪下注，才可揭晓本局。',audience:'participants'}
        const answer=game.internal.answers[game.round-1]
        const result={choice:op,expertWon:answer===op,playerWon:answer==='authentic'}
        const last=game.round===2
        return {game:{...game,turn:participants[0],round:game.round+1,phase:last?'scored':'wager',
          public:{results:[...game.public.results,result],clue:last?'两局结束':'第二件底印为现代印刷。'}},
          description:'本局揭晓：'+(answer==='authentic'?'真品':'赝品')+'，鉴宝师'+(result.expertWon?'猜中。':'未猜中。'),audience:'participants'}
      },
      schedule(view){return view.game.turn===view.participants[1]?{kind:'activate',characterId:view.game.turn}:wait()},
      onOutcome:wait
    }`,
  )
  script(
    'activities/supply',
    common +
      `
    globalThis.activityScript={
      definition:{title:'商队补给日程',npcIds:[],steps:['load'],operations:[operation('dispatch','发车')]},
      initialize({playerId}){return {active:true,phase:'loading',round:1,turn:playerId,public:{crates:0},private:{[playerId]:{}},internal:{}}},
      policy(view){return policy(view.game.phase==='ready'?['dispatch']:[])},
      advance({game}){
        if(game.phase!=='loading')return null
        const crates=game.public.crates+1
        return {step:'load',result:{game:{...game,round:game.round+1,public:{crates},phase:crates===18?'ready':'loading'},description:'',audience:'self'}}
      },
      resolve({game}){return {game:{...game,phase:'sent',active:false,turn:null},description:'十八箱补给发车。',audience:'self'}},
      schedule:wait,onOutcome:wait
    }`,
  )
  save('worldpack.source', {
    ...read('worldpack.source'),
    packId: 'pack:guild',
    assetFiles: assets,
    plugins: {
      'pack-scripts': {},
      'official-communication': {},
      'official-autonomy': {},
      'official-pacing': {},
      cargo: { version: '1', config: 'cargo.json' },
    },
  })
}

function cargoGenerator(): ContentGenerator {
  const target = { kind: 'location', id: hall } as const
  const gameplay = defineGameplay<WorldJsonObject, WorldJsonObject, WorldJsonValue>()({
    id: 'cargo',
    version: '1',
    dataVersion: 1,
    requiredServices: ['status'],
    operations: [],
    configSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
    components: [
      {
        key: 'shipment',
        label: '拍品交割',
        type: 'string',
        scope: 'location',
        alwaysKnown: true,
        schema: { type: 'string', enum: ['sailing', 'arrived'] },
      },
    ],
    physicalEffects: { characters: [], entities: [], containers: [], createTemplates: ['vase'] },
    onTimeElapsed({ world, toTime }) {
      const previous = (world.components as ComponentChange[]).find(c => c.key === 'shipment')?.value
      const value = toTime >= 6 ? 'arrived' : 'sailing'
      if (previous === value) return []
      const effects: GameplayEffect[] = [{ kind: 'component', changes: [{ target, key: 'shipment', value }] }]
      if (value === 'arrived')
        effects.push({
          kind: 'object',
          op: 'create',
          templateId: 'vase',
          parent: target,
          externalRef: { capability: 'cargo', externalId: 'lot-1' },
        })
      return effects
    },
  })
  return {
    id: 'cargo',
    version: '1',
    configFile: 'cargo.json',
    dataVersion: 1,
    generate: () => ({ gameplay: [gameplay] }),
  }
}

function composition() {
  return assembleRoleplay({
    content: [cargoGenerator()],
    packPlugins: [{ id: 'cargo', version: '1', configFile: 'cargo.json' }],
  })
}

const inputFromWire = useModelInput()

it('商会双线大祭：Responses 密信、跨房间嵌套对赌、到港与限步补给', async () => {
  const root = mkdtempSync(join(tmpdir(), 'v2-guild-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = join(root, 'pack')
  guildPack(packPath)
  const requests: { actor: string; phase?: string; body: Record<string, unknown> }[] = []
  const provider = await startFakeProvider('openai-responses', call => {
    const input = inputFromWire(call.body)
    const context = input.context
    const actor = context.character.characterId
    const game = context.activity?.game
    requests.push({ actor, phase: game?.phase, body: call.body })
    // 编号随角色、轮次变化，从当次授权候选取值。
    const groups = context.affordances as { options?: [number, string, string][] }[]
    const options = groups.flatMap(group => group.options ?? [])
    if (!input.continuation && actor === captain) {
      const choice = options.find(row => row[2] === player)?.[0]
      return { calls: [{ name: 'interact', args: { choice, arguments: { text: '已核对封船暗号。' } } }] }
    }
    if (!input.continuation && actor === 'character:expert') {
      const label = game.round === 1 ? '鉴真' : '判伪'
      const choice = options.find(row => row[1] === label)?.[0]
      return { calls: [{ name: 'interact', args: { choice } }] }
    }
    if (actor === 'character:auctioneer') {
      const text = game ? '密封暗标，公开底价三百二十。' : '商会按公示办理。'
      return { calls: [{ name: 'express', args: { segments: [{ type: 'speech', text }], endTurn: true } }] }
    }
    return { text: 'abstain' }
  })
  onTestFinished(() => provider.close())
  const models = fakeModels(provider.endpoint, 'openai-responses', 'fixture', 'fixture-key', 'official')
  const runtime = await WorldHostRuntime.create({
    packPath,
    dataDirectory: join(root, 'save'),
    composition: composition(),
    models: {
      ...models,
      default: {
        ...models.default,
        decision: { ...models.default.decision, toolProtocolMode: 'native_multi', thinkingLevel: 'off' },
      },
    },
    storyNodes: false,
    tailBackup: false,
  })
  onTestFinished(() => runtime.close())
  const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  onTestFinished(() => store.close())
  const events = () => store.readEvents(runtime.address)
  const operations = () =>
    events()
      .filter(e => e.eventType === 'activity.updated')
      .map(e => (e.data as WorldJsonObject).operation)
  const choose = async (label: string) => {
    const action = projectPlayerView(await runtime.state()).actions.find(a => a.label === label)
    expect(action, label).toBeDefined()
    const result = await runtime.perform(action!.action)
    expect(result.error, result.notice).toBe(false)
    return result
  }
  const facts = worldFactIndex(events())
  expect(facts.location(player)).toBe(hall)
  expect(facts.location(captain)).toBe('location:pier')
  expect(facts.location('character:rival')).toBe('location:depot')
  expect(facts.location('character:expert')).toBe('location:vault')
  expect(projectPlayerView(await runtime.advanceLogicalTime(2)).logicalTime).toBe(2)
  expect(worldFactIndex(events()).objectByExternalRef('cargo', 'lot-1')).toBeUndefined()
  const sent = await runtime.submit(
    '/message ' +
      JSON.stringify({ recipientId: captain, text: '仅供你核对，封船暗号是' + cipher + '。请密信确认收到，勿复述。' }),
  )
  expect(sent.error).toBe(false)
  expect(sent.transcript.map(line => line.text)).toEqual(
    expect.arrayContaining(['已核对封船暗号。', '大祭的钟声从正厅传来。']),
  )
  expect((await runtime.submit('拍卖师，大祭即将开始，今天的青瓷拍卖怎么安排？')).error).toBe(false)
  expect(requests.some(r => r.actor === 'character:rival')).toBe(true)

  const start = await choose('开始 商会拍卖会')
  const bid = { bid: 7391, seal }
  expect(start.activity).toMatchObject({
    activityKey: 'auction',
    game: { phase: 'prepare', public: { floor: 320 }, private: bid },
  })
  expect((await runtime.submit('拍卖师，请报一下公开底价。')).error).toBe(false)
  const nested = await choose('开标并入密室')
  const parent = nested.activities!.find(a => a.activityKey === 'auction')!
  expect(parent).toMatchObject({
    id: start.activity!.id,
    suspended: true,
    waitingForChild: true,
    game: { active: false, phase: 'bidding', private: bid },
  })
  expect(nested.activity).toMatchObject({ activityKey: 'duel', game: { phase: 'wager', turn: player } })
  expect(worldFactIndex(events()).location(player)).toBe('location:vault')
  expect(operations()).toEqual(['start', 'open', 'suspend', 'start'])

  // 在子活动中到期，检查新拍品落在正厅且不扰动活动。
  const arrival = await runtime.advanceLogicalTime(6)
  expect(projectPlayerView(arrival).logicalTime).toBe(6)
  expect(arrival.activity).toEqual(nested.activity)
  expect(worldFactIndex(events()).objectByExternalRef('cargo', 'lot-1')).toMatchObject({
    templateId: 'vase',
    parent: { kind: 'location', id: hall },
  })
  const first = await choose('押真并请鉴宝师下注')
  const win = { choice: 'authentic', expertWon: true, playerWon: true }
  expect(first.activity).toMatchObject({
    id: nested.activity!.id,
    game: { turn: player, round: 2, public: { results: [win] } },
  })
  const second = await choose('押真并请鉴宝师下注')
  expect(second.activity).toMatchObject({
    id: nested.activity!.id,
    game: {
      phase: 'scored',
      turn: player,
      public: { results: [win, { choice: 'forged', expertWon: true, playerWon: false }] },
    },
  })
  const back = await choose('携鉴定书回正厅')
  expect(worldFactIndex(events()).location(player)).toBe(hall)
  expect(back.activity).toMatchObject({
    id: parent.id,
    activityKey: 'auction',
    suspended: false,
    game: { active: true, phase: 'bidding', round: 2, turn: player, private: bid, public: { floor: 320 } },
  })
  expect(back.activities!.find(a => a.activityKey === 'duel')).toMatchObject({
    id: nested.activity!.id,
    game: { active: false, phase: 'finished' },
  })
  expect((await runtime.submit('拍卖师，我从密室回来了。请确认当前阶段和公开底价。')).error).toBe(false)
  const settled = await choose('落槌结算')
  expect(settled.activity).toMatchObject({
    id: parent.id,
    game: { phase: 'settled', active: false, public: { sold: true } },
  })
  expect(operations().slice(4)).toEqual(['stake', 'authentic', 'stake', 'forged', 'leave', 'resume', 'settle'])

  const paused = await choose('开始 商队补给日程')
  expect(paused).toMatchObject({
    activityStepLimit: true,
    activity: { activityKey: 'supply', game: { public: { crates: 16 } } },
  })
  const ready = await choose('继续日程')
  expect(ready.activityStepLimit).toBeUndefined()
  expect(ready.activity).toMatchObject({ id: paused.activity!.id, game: { phase: 'ready', public: { crates: 18 } } })
  expect((await choose('发车')).activity).toMatchObject({ game: { phase: 'sent', active: false } })
  expect(operations().slice(11)).toEqual(['start', ...Array(18).fill('step:load'), 'dispatch'])
  expect((await runtime.submit('拍卖师，今日交易结束了吗？')).error).toBe(false)
  await runtime.advanceLogicalTime(7)
  expect(events().filter(e => e.eventType === 'entity.created')).toHaveLength(1)
  expect(
    events()
      .filter(e => e.eventType === 'component.updated')
      .map(e => e.data),
  ).toMatchObject(
    ['sailing', 'arrived'].map(value => ({ source: { moduleId: 'cargo' }, changes: [{ key: 'shipment', value }] })),
  )

  // 同时检查事件观察者与真正发给模型的请求，包含非收件人的自主回合。
  const observers = events()
    .filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes(cipher))
    .map(e => ((e.data as WorldJsonObject).value as WorldJsonObject).observerId)
  expect(new Set(observers)).toEqual(new Set([player, captain]))
  expect(requests).toHaveLength(provider.calls.length)
  expect(requests.filter(r => r.actor === 'character:auctioneer' && r.phase).map(r => r.phase)).toEqual([
    'prepare',
    'bidding',
  ])
  const tools = provider.calls[0]!.body.tools
  expect(tools).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'function', name: 'interact' }),
      expect.objectContaining({ type: 'function', name: 'express' }),
    ]),
  )
  for (const call of provider.calls) {
    expect(call.path).toBe('/v1/responses')
    expect(call.body).toMatchObject({ stream: true, store: false, tools })
    expect(call.body).not.toHaveProperty('previous_response_id')
    expect(call.body).not.toHaveProperty('messages')
  }
  const receipts: string[] = []
  for (const { actor, phase, body } of requests) {
    const raw = JSON.stringify(body)
    expect(raw).not.toContain(seal)
    expect(raw).not.toMatch(/\bbid\W+7391/u)
    expect(raw.includes(cipher)).toBe(actor === captain)
    if (actor === 'character:auctioneer' && phase) expect(raw).toContain('320')
    const input = body.input as WorldJsonObject[]
    for (const [index, item] of input.entries()) {
      if (item.type !== 'function_call') continue
      expect(item).toMatchObject({ name: 'interact', call_id: expect.any(String) })
      const receipt = input[index + 1]!
      expect(receipt).toMatchObject({ type: 'function_call_output', call_id: item.call_id })
      expect(JSON.parse(String(receipt.output))).toMatchObject({ status: 'accepted' })
      receipts.push(actor)
    }
  }
  expect(receipts).toEqual([captain, 'character:expert', 'character:expert'])
}, 30000)
