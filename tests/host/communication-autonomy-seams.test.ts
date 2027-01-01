import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { AutonomyRuntime } from '../../apps/host/src/runtime/autonomy-runtime.ts'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CommunicationPolicy } from '@perspectra/providers/communication'
import { AutonomyPolicy } from '@perspectra/providers/scheduler'
import { officialStatusProvider } from '@perspectra/providers/status'
import type { AutonomySource, AutonomyInstance, CommunicationInstance, SeamProvider } from '@perspectra/sdk'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { movementAttention, watchMovement } from '../support/watch-movement.ts'
import { currentLocation, type RulebookResolver, type CompiledWorldManifest } from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { inspectMind, retireSentinel } from '@perspectra/core'
import { brandId, hashWorldJson } from '@perspectra/sdk/contracts'
import type { HostSeams } from '../../apps/host/src/official-bundle.ts'
import { loadHostPlugins, type HostPlugins } from '../../apps/host/src/host-plugins.ts'
import { PluginFaultError } from '../../apps/host/src/runtime/plugin-runtime.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startFakeProvider, fakeModels } from '../support/fake-provider.ts'
import { playSettings } from '../../apps/host/src/play-settings.ts'

const inputFromWire = useModelInput()

const roots: string[] = [],
  runtimes: WorldHostRuntime[] = [],
  sessions: HostPlugins[] = [],
  servers: Awaited<ReturnType<typeof startFakeProvider>>[] = []

function countingCyclePack() {
  const sourcePath = pack()
  const file = join(sourcePath, 'scripts/status.js')
  writeFileSync(
    file,
    readFileSync(file, 'utf8') +
      `
statusScript.definition.statuses.push({key:'counter',label:'周期计数',type:'number',owner:'public',alwaysKnown:true});
const initial = statusScript.initialize;
statusScript.initialize=ids=>{const state=initial(ids);state.public.counter=0;return state};
statusScript.onRoundEnd=truth=>({changes:[{holderId:null,key:'counter',value:truth.public.counter+1}],reveals:[]});
`,
  )
  return sourcePath
}

it.each([true, false])('does not settle an opportunity budget stop (serial=%s)', async serialScheduling => {
  const sourcePath = countingCyclePack(),
    file = join(sourcePath, 'autonomy.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  config.characters[0].opportunities = 2
  writeFileSync(file, JSON.stringify(config))
  const f = await start({}, sourcePath, {
    serialScheduling,
    playSettings: playSettings({ autonomyOpportunities: 2, autonomyNpcCalls: 2, autonomyReactionWaves: 0 }),
  })
  const state = await f.runtime.submit('/act speak ' + JSON.stringify({ text: '本轮输入', scope: 'scene_public' }))
  expect(state.debug.execution).toMatchObject({ status: 'budget_exhausted' })
  expect(state.notice).toContain('自主行动或后续反应达到预算上限')
  expect(
    f
      .events()
      .filter(
        event =>
          event.eventType === 'status.updated' &&
          ((event.data as WorldJsonObject).source as WorldJsonObject).kind === 'round',
      ),
  ).toEqual([])
})

it('replays a message without resending or settling and refuses changed content for the same key', async () => {
  const sourcePath = countingCyclePack(),
    file = join(sourcePath, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.assetFiles = manifest.assetFiles.filter((name: string) => name !== 'autonomy.json')
  if (!manifest.assetFiles.includes('autonomy.json')) delete manifest.plugins['official-autonomy']
  writeFileSync(file, JSON.stringify(manifest))
  let blocked = false
  const prepare = vi.fn()
  const f = await start(
    {
      communication: communication(instance => {
        instance.contacts = input => (blocked ? [] : input.recipientIds)
        const original = instance.prepare.bind(instance)
        instance.prepare = input => {
          prepare()
          return original(input)
        }
      }),
    },
    sourcePath,
  )
  const message = (text: string) => '/message ' + JSON.stringify({ recipientId: 'character:friend', text })
  await f.runtime.submit(message('同一条消息'), 'message-replay')
  const before = f.events(),
    calls = f.requests.length
  expect(prepare).toHaveBeenCalledOnce()
  expect(
    before.filter(event => event.eventType === 'character.speak' && (event.data as WorldJsonObject).medium === '短信'),
  ).toHaveLength(1)
  expect(
    before.filter(
      event =>
        event.eventType === 'status.updated' &&
        ((event.data as WorldJsonObject).source as WorldJsonObject).kind === 'round',
    ),
  ).toHaveLength(1)
  blocked = true
  await f.runtime.submit(message('同一条消息'), 'message-replay')
  expect(f.events()).toEqual(before)
  expect(f.requests).toHaveLength(calls)
  expect(prepare).toHaveBeenCalledOnce()
  await expect(f.runtime.submit(message('改过的消息'), 'message-replay')).rejects.toThrow('同一请求不能改变内容')
  expect(f.events()).toEqual(before)
})

it('settles a normal cycle once and does not renominate autonomy while handling its new observations', async () => {
  const sourcePath = pack()
  const scriptPath = join(sourcePath, 'scripts/status.js')
  writeFileSync(
    scriptPath,
    readFileSync(scriptPath, 'utf8') +
      `
statusScript.definition.statuses.push({key:'counter',label:'计数',type:'number',owner:'public',alwaysKnown:true});
const initialCycleState = statusScript.initialize;
statusScript.initialize = ids => { const state = initialCycleState(ids); state.public.counter = 0; return state };
statusScript.onRoundEnd = truth => ({changes:[{holderId:null,key:'counter',value:truth.public.counter+1}],reveals:[]});
`,
  )
  const settled = vi.fn(),
    nominated = vi.fn()
  const f = await start(
    {
      status: {
        id: 'counted-status',
        version: '1.0.0',
        open: async (world, signal) => {
          const instance = await officialStatusProvider.open(world, signal),
            original = instance.endRound.bind(instance)
          instance.endRound = (truth, round) => {
            settled()
            return original(truth, round)
          }
          return instance
        },
      },
      autonomy: autonomy(instance => {
        const original = instance.due.bind(instance)
        instance.due = input => {
          nominated()
          return original(input)
        }
      }),
    },
    sourcePath,
  )
  const state = await f.runtime.submit('本轮正式输入。')
  expect(state.error).toBe(false)
  expect(settled).toHaveBeenCalledOnce()
  expect(nominated).toHaveBeenCalledOnce()
  const inputCount = f
    .events()
    .filter(
      event => event.eventType === 'action.resolved' && (event.data as WorldJsonObject).sourceRole === 'player',
    ).length
  await f.runtime.processStimulus(f.events().at(-1)!.seq)
  expect(settled).toHaveBeenCalledTimes(2)
  expect(
    f
      .events()
      .filter(
        event => event.eventType === 'action.resolved' && (event.data as WorldJsonObject).sourceRole === 'player',
      ),
  ).toHaveLength(inputCount)
  expect(
    (
      f
        .events()
        .filter(event => event.eventType === 'status.updated')
        .at(-1)!.data as WorldJsonObject
    ).source,
  ).toMatchObject({ kind: 'cycle' })
})

it('narrows communication contacts from authorized current state and rechecks both sending paths', async () => {
  const sourcePath = pack(),
    scriptPath = join(sourcePath, 'scripts/status.js')
  writeFileSync(
    scriptPath,
    readFileSync(scriptPath, 'utf8') +
      `
statusScript.definition.statuses.push({key:'blocked',label:'屏蔽',type:'boolean',owner:'character'});
statusScript.definition.operations.push({id:'block-contact',label:'屏蔽联系人',schema:{type:'object',properties:{},additionalProperties:false}});
const initialContactState=statusScript.initialize, contactPolicy=statusScript.policy, resolveContact=statusScript.resolve;
statusScript.initialize=ids=>{const state=initialContactState(ids);for(const id of ids)state.characters[id].blocked=id!=='character:player';return state};
statusScript.policy=(...args)=>{const result=contactPolicy(...args);return {...result,operations:[...new Set([...result.operations,'block-contact'])]}};
statusScript.resolve=(truth,actor,operation,...rest)=>operation==='block-contact'?{changes:[{holderId:actor,key:'blocked',value:true}],reveals:[],description:'已屏蔽',audience:'self'}:resolveContact(truth,actor,operation,...rest);
`,
  )
  const known: WorldJsonObject[] = []
  const f = await start(
    {
      communication: communication(instance => {
        instance.contacts = input => {
          if (input.actorId === 'character:player') known.push(input.knownState)
          return (input.knownState.self as WorldJsonObject)?.blocked ? [] : input.recipientIds
        }
      }),
    },
    sourcePath,
  )
  await f.message()
  const delivered = () =>
    f
      .events()
      .filter(event => event.eventType === 'character.speak' && (event.data as WorldJsonObject).medium === '短信')
  expect(delivered()).toHaveLength(1)
  await f.runtime.submit('/status block-contact {}')
  await expect(f.message()).rejects.toThrow('不能给这个人发')
  await f.runtime.submit(
    '/act interact ' +
      JSON.stringify({
        targetRef: { kind: 'character', id: 'character:friend' },
        bindingId: 'experiment:message',
        definitionRef: { id: 'experiment:message', version: 1 },
        arguments: { text: '已被条件拒绝的消息' },
      }),
  )
  expect(delivered()).toHaveLength(1)
  expect(known.some(state => (state.self as WorldJsonObject)?.blocked === true)).toBe(true)
  expect(known.every(state => !Object.hasOwn((state.characters as WorldJsonObject) ?? {}, 'character:friend'))).toBe(
    true,
  )
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const session of sessions.splice(0)) await session.close()
  for (const server of servers.splice(0)) await server.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fresh() {
  const root = mkdtempSync(join(tmpdir(), 'm5-seams-'))
  roots.push(root)
  return root
}
function pack(enabled = true) {
  const path = join(fresh(), 'pack')
  cpSync(packFixture('character-autonomy'), path, { recursive: true })
  const file = join(path, 'worldpack.source.json'),
    manifest = JSON.parse(readFileSync(file, 'utf8'))
  if (enabled) {
    manifest.assetFiles.push('communication.json')
    manifest.plugins['official-communication'] = {}
    writeFileSync(
      join(path, 'communication.json'),
      JSON.stringify({
        medium: '短信',
        contacts: { 'character:player': ['character:friend'], 'character:friend': ['character:player'] },
      }),
    )
  } else manifest.assetFiles = manifest.assetFiles.filter((name: string) => name !== 'autonomy.json')
  if (!manifest.assetFiles.includes('autonomy.json')) delete manifest.plugins['official-autonomy']
  writeFileSync(file, JSON.stringify(manifest))
  return path
}
function conversationPack(channels?: readonly string[]) {
  const path = pack()
  const file = join(path, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.assetFiles = manifest.assetFiles.filter((name: string) => name !== 'autonomy.json')
  delete manifest.plugins['official-autonomy']
  manifest.assetFiles.push('cognition-reflection.json')
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(
    join(path, 'cognition-reflection.json'),
    JSON.stringify({
      triggers: [
        {
          kind: 'conversation',
          minimumObservations: 2,
          actors: 'witnesses',
          ...(channels === undefined ? {} : { channels }),
        },
      ],
    }),
  )
  return path
}
async function start(
  plugins: Partial<HostSeams> = {},
  packPath = pack(),
  options: Pick<Parameters<typeof WorldHostRuntime.create>[0], 'serialScheduling' | 'playSettings' | 'attention'> = {},
  decide: (input: WorldJsonObject) => unknown = input =>
    Array.isArray(input.evidence) ? { updates: [] } : { decision: 'abstain' },
) {
  const requests: WorldJsonObject[] = []
  const server = await startFakeProvider('openai', input => {
    const request = inputFromWire(input.body) as WorldJsonObject
    requests.push(request)
    return { tool: decide(request) }
  })
  servers.push(server)
  const runtime = await WorldHostRuntime.create({
    packPath,
    dataDirectory: fresh(),
    plugins,
    models: fakeModels(server.endpoint),
    serialScheduling: true,
    ...options,
  })
  runtimes.push(runtime)
  const events = () => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return {
    runtime,
    events,
    requests,
    message: () =>
      runtime.submit('/message ' + JSON.stringify({ recipientId: 'character:friend', text: '门外的传闻' })),
  }
}

function initialAttentionPack(id: string, interests: string[]) {
  const path = pack(false)
  const file = join(path, 'cognition.json')
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.characters.find((c: { characterId: string }) => c.characterId === id).initialAttention = interests
  writeFileSync(file, JSON.stringify(data))
  return path
}

it('rejects player attention before starting a world', async () => {
  await expect(start({}, initialAttentionPack('character:player', ['不应安装']))).rejects.toThrow(/NPC/)
})

it('starts with private attention, preserves ordinary movement and never reseeds a retired interest', async () => {
  const actor = brandId('character:companion', 'CharacterId')
  const summary = '私人关注：location:front-room'
  const packPath = initialAttentionPack(actor, [summary, '保密暗号白芍'])
  const f = await start({}, packPath)
  const file = join(f.runtime.dataDirectory, 'world.sqlite')
  const store = new WorldStore(file)
  const leases = new WriterLeaseService(file)
  const input = { store, leases, address: f.runtime.address }
  const read = () => inspectMind(input, store.readEvents(input.address), actor)
  try {
    const rules = read().sentinels
    expect(rules.map(r => r.summary)).toEqual([summary, '保密暗号白芍'])
    expect(
      f
        .events()
        .filter(e => e.eventType === 'character.mind-policy')
        .map(e => e.tick),
    ).toEqual([0, 0])
    const locked = store.readManifest(input.address)!
    const forged = store
      .readEvents(input.address)
      .filter(e => e.eventType === 'character.mind-policy')
      .map(({ eventType, eventVersion, data }) => ({
        eventType,
        eventVersion,
        data: { ...(data as WorldJsonObject), summary: '替换后的内容' },
      }))
    expect(() =>
      store.activateBranch({
        ...locked,
        address: input.address,
        transactionId: brandId('tampered', 'TransactionId'),
        roundId: brandId('tampered', 'InteractionRoundId'),
        correlationId: 'tampered',
        genesisEvents: forged,
        genesisHash: hashWorldJson('world-genesis-plan', forged),
      }),
    ).toThrow('owned by the core')
    await retireSentinel(input, actor, rules[1]!.sentinelId, 1)
    await f.runtime.close()
    const server = await startFakeProvider('openai', input => {
      f.requests.push(inputFromWire(input.body))
      return { tool: { decision: 'abstain' } }
    })
    servers.push(server)
    const runtime = await WorldHostRuntime.create({
      dataDirectory: f.runtime.dataDirectory,
      packPath,
      models: fakeModels(server.endpoint),
    })
    runtimes.push(runtime)
    expect(read().sentinels.map(r => r.retired)).toEqual([false, true])
    expect(f.events().filter(e => e.eventType === 'character.mind-policy')).toHaveLength(3)
    const result = await runtime.submit('/act move {"locationId":"location:back-room"}')
    expect(result.error).toBe(false)
    expect(f.requests).toHaveLength(1)
    expect(f.requests[0]?.context).toMatchObject({
      character: { characterId: actor },
      mindPolicies: { activeSentinels: [{ summary }] },
    })
    expect(JSON.stringify(f.requests)).not.toContain('保密暗号白芍')
    expect(JSON.stringify(result.transcript)).not.toContain('私人关注')
    await runtime.submit('有人吗？')
    expect(f.requests.at(-1)?.context).toMatchObject({ character: { characterId: 'character:friend' } })
    expect(JSON.stringify(f.requests.at(-1))).not.toContain('私人关注')
    store.verifyBranchIntegrity(input.address)
  } finally {
    leases.close()
    store.close()
  }
})

it('records both sides of a player move without a scene-wide reaction', async () => {
  const f = await start({}, pack(false))
  expect((await f.runtime.submit('/act move {"locationId":"location:back-room"}')).error).toBe(false)
  expect(f.requests).toHaveLength(0)
  const movement = (id: string) => {
    const event = f
      .events()
      .findLast(
        e =>
          e.eventType === 'observation.upsert' &&
          ((e.data as WorldJsonObject).value as WorldJsonObject).observerId === id,
      )!
    const data = event.data as WorldJsonObject
    expect(data.sceneReaction).toBe(false)
    return ((data.value as WorldJsonObject).content as WorldJsonObject).movement
  }
  expect(movement('character:companion')).toEqual({
    characterId: 'character:player',
    fromLocationId: 'location:front-room',
  })
  expect(movement('character:friend')).toEqual({ characterId: 'character:player', toLocationId: 'location:back-room' })
  await f.runtime.submit('刚才看见我了吗？')
  expect(f.requests[0]?.context).toMatchObject({ character: { characterId: 'character:friend' } })
})

it.each([true, false])(
  'keeps player moves observable and wakes only matching watchers (serial=%s)',
  async serialScheduling => {
    const f = await start({}, pack(false), {
      serialScheduling,
      attention: movementAttention,
    })
    const move = (id: string) => f.runtime.submit('/act move ' + JSON.stringify({ locationId: id }))
    const companion = 'character:companion'
    // Both watch the front room. Only the witness there can see that endpoint.
    await watchMovement(f.runtime, [companion, 'character:friend'], 'location:front-room')
    for (const [dest, endpoint] of [
      ['location:back-room', 'fromLocationId'],
      ['location:front-room', 'toLocationId'],
    ] as const) {
      const count = f.requests.length
      expect((await move(dest)).error).toBe(false)
      expect(f.requests).toHaveLength(count + 1)
      expect(f.requests.at(-1)?.context).toMatchObject({
        character: { characterId: companion },
        stimulus: [
          expect.objectContaining({
            content: expect.objectContaining({
              movement: { characterId: 'character:player', [endpoint]: 'location:front-room' },
            }),
          }),
        ],
      })
    }
  },
)

it.each([false, true])('counts committed player messages only when enabled (enabled=%s)', async enabled => {
  const f = await start({}, conversationPack(enabled ? ['message'] : undefined), {}, request => {
    if (!Array.isArray(request.evidence)) return { decision: 'abstain' }
    const source = request.evidence.find(row => JSON.stringify(row).includes('带上那封信。')) as WorldJsonObject
    return { updates: [{ kind: 'open-loop', status: 'open', text: '明早带信去后门。', evidenceSeq: source.seq }] }
  })
  const reflect = () => f.requests.filter(request => Array.isArray(request.evidence))
  const send = (text: string, key: string) =>
    f.runtime.submit('/message ' + JSON.stringify({ recipientId: 'character:friend', text }), key)
  await send('私下约定明早去后门。', 'first-private-msg')
  await send('私下约定明早去后门。', 'first-private-msg')
  expect(reflect()).toHaveLength(0)
  await send('请带上那封信。', 'second-private-msg')
  expect(reflect().map(request => request.character)).toEqual(enabled ? ['留守者'] : [])
  if (enabled) {
    expect(JSON.stringify(reflect()[0])).toContain('私下约定明早去后门。')
    expect(JSON.stringify(reflect()[0])).toContain('请带上那封信。')
  }
  const written = f.events().filter(event => event.eventType === 'character.reflect')
  expect(written.map(event => (event.data as WorldJsonObject).actorId)).toEqual(enabled ? ['character:friend'] : [])
})

it.each([false, true])(
  'uses both NPC sides of a private message and counts speech only in mixed mode (mixed=%s)',
  async mixed => {
    const path = conversationPack(mixed ? ['speech', 'message'] : ['message'])
    const file = join(path, 'communication.json')
    const communication = JSON.parse(readFileSync(file, 'utf8'))
    communication.contacts['character:companion'] = ['character:friend']
    writeFileSync(file, JSON.stringify(communication))
    let sent = 0
    const f = await start({}, path, {}, request => {
      if (Array.isArray(request.evidence)) return { updates: [] }
      const context = request.context as WorldJsonObject | undefined
      if (
        (context?.character as WorldJsonObject | undefined)?.characterId !== 'character:companion' ||
        request.canPerform !== true ||
        request.continuation
      )
        return { decision: 'abstain' }
      sent++
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: 'character:friend' },
          bindingId: 'experiment:message',
          definitionRef: { id: 'experiment:message', version: 1 },
          arguments: { text: '飞讯私下交接，第' + sent + '条' },
        },
      }
    })
    const reflect = () => f.requests.filter(request => Array.isArray(request.evidence))
    await f.runtime.submit('请联系留守者，告诉他我们的打算。')
    expect(sent).toBe(1)
    expect(reflect().map(request => request.character)).toEqual(mixed ? ['同行者'] : [])
    await f.runtime.submit('还有一件事，请再联系留守者。')
    expect(sent).toBe(2)
    expect(
      reflect()
        .map(request => request.character)
        .sort(),
    ).toEqual(mixed ? ['同行者', '同行者', '留守者'] : ['同行者', '留守者'])
    const recipient = reflect().find(request => request.character === '留守者')
    expect(JSON.stringify(recipient)).toContain('飞讯私下交接，第1条')
    expect(JSON.stringify(recipient)).toContain('飞讯私下交接，第2条')
    expect(JSON.stringify(recipient)).not.toContain('请联系留守者，告诉他我们的打算。')
  },
)
function communication(change: (instance: CommunicationPolicy) => void): SeamProvider<CommunicationInstance> {
  return {
    id: 'custom-communication',
    version: '1.0.0',
    open: async world => {
      const instance = new CommunicationPolicy(world.communicationSource)
      change(instance)
      return instance
    },
  }
}
function autonomy(change: (instance: AutonomyPolicy) => void): SeamProvider<AutonomyInstance> {
  return {
    id: 'custom-autonomy',
    version: '1.0.0',
    open: async world => {
      const instance = world.autonomySource
        ? AutonomyPolicy.parse(world.autonomySource.config, world.autonomySource, world.cast.playerId)
        : new AutonomyPolicy([])
      change(instance)
      return instance
    },
  }
}

it('loads actual Cordis communication and autonomy replacements, preserving sender and recipient authority', async () => {
  const path = join(fresh(), 'mechanisms.mjs')
  writeFileSync(
    path,
    `export const hostApi='2.8';export default ctx=>{
    const parameters=(id,text)=>({targetRef:{kind:'character',id},bindingId:'experiment:message',definitionRef:{id:'experiment:message',version:1},arguments:{text}});
    ctx.effect(()=>ctx.communication.register({id:'external-communication',version:'1.0.0',open:async world=>({definition:world.communicationSource?.config,instruction:'外部短信规则',parameters,
      options:input=>input.recipientIds.map(id=>({...parameters(id,''),medium:'短信',argumentSchema:{type:'object',additionalProperties:false,required:['text'],properties:{text:{type:'string',minLength:1,maxLength:input.publicationCharacters}}}})),
      prepare:input=>({text:input.text+'（外部机制）',description:'发送者的陈述'}),describeDelivery:()=> '已投递'})}));
    ctx.effect(()=>ctx.autonomy.register({id:'external-autonomy',version:'1.0.0',open:async world=>{
      const roles=world.autonomySource?.config.characters??[];
      return {roles,instruction:'外部自主指引',due:input=>input.actions.some(action=>action.seq>input.afterSeq)?roles.map(role=>role.characterId):[],permits:()=>true};
    }}));
  }`,
  )
  writeFileSync(
    path.replace('.mjs', '.plugin.json'),
    JSON.stringify({
      id: 'external-mechanisms',
      name: '通信与自主',
      version: '1.0.0',
      services: ['communication', 'autonomy'],
    }),
  )
  const session = await loadHostPlugins([{ id: 'external-mechanisms', path, enabled: true, nativeAllowed: true }])
  sessions.push(session)
  expect(session.skipped).toEqual([])
  const f = await start(session.seams)
  await f.message()
  const speech = f
    .events()
    .filter(event => event.eventType === 'character.speak')
    .find(event => (event.data as WorldJsonObject).medium === '短信')!
  expect(speech.data).toMatchObject({
    characterId: 'character:player',
    addresseeIds: ['character:friend'],
    text: '门外的传闻（外部机制）',
    scope: 'direct',
  })
  const receivers = f
    .events()
    .filter(
      event =>
        event.eventType === 'observation.upsert' && JSON.stringify(event.data).includes('门外的传闻（外部机制）'),
    )
    .map(event => ((event.data as WorldJsonObject).value as WorldJsonObject).observerId)
  expect(new Set(receivers)).toEqual(new Set(['character:friend', 'character:player']))
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:back-room')
  expect(
    f.requests.some(
      request => ((request.context as WorldJsonObject)?.autonomy as WorldJsonObject)?.instruction === '外部自主指引',
    ),
  ).toBe(true)
})

it.each(['communication', 'autonomy'] as const)(
  'does not fall back after a selected %s provider fails to open',
  async seam => {
    const broken = {
      id: 'broken-' + seam,
      version: '1.0.0',
      open: async () => {
        throw new Error('broken')
      },
    }
    const failure = await start({ [seam]: broken }).then(
      () => undefined,
      error => error,
    )
    expect(failure).toBeInstanceOf(PluginFaultError)
    if (!(failure instanceof PluginFaultError)) return
    expect(failure).toMatchObject({
      origin: 'plugin',
      pluginId: 'broken-' + seam,
      operation: 'open',
      invalidResult: false,
    })
    expect(failure.message).toBe(`插件 broken-${seam} 的 open 操作失败。`)
  },
)

it.each(['recipientId', 'characterId', 'events'] as const)(
  'rejects forged %s fields in a delivery proposal before committing',
  async field => {
    const f = await start({
      communication: communication(instance => {
        instance.prepare = input => ({
          text: input.text,
          description: 'candidate',
          [field]: field === 'events' ? [] : 'character:companion',
        })
      }),
    })
    const before = f.events()
    await expect(f.message()).rejects.toMatchObject({
      origin: 'plugin',
      pluginId: 'custom-communication',
      operation: 'prepare',
      invalidResult: true,
    })
    expect(f.events()).toEqual(before)
  },
)

it('computes messages from a narrow copy and attributes failures without partial delivery', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let received = false
  const f = await start({
    communication: communication(instance => {
      instance.prepare = input => {
        expect(Object.keys(input).sort()).toEqual(['actorId', 'publicationCharacters', 'recipientId', 'text'])
        received = true
        throw new TypeError('calculation failed')
      }
    }),
  })
  const before = f.events()
  const failure = await f.message().then(
    () => undefined,
    error => error,
  )
  expect(failure).toBeInstanceOf(PluginFaultError)
  if (!(failure instanceof PluginFaultError)) return
  expect(failure).toMatchObject({
    origin: 'plugin',
    pluginId: 'custom-communication',
    operation: 'prepare',
    invalidResult: false,
  })
  expect(failure.message).toBe('插件 custom-communication 的 prepare 操作失败。')
  expect(received).toBe(true)
  expect(f.events()).toEqual(before)
})

it('rejects unauthorized contact options during initial projection', async () => {
  const directory = fresh()
  const server = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  servers.push(server)
  await expect(
    WorldHostRuntime.create({
      dataDirectory: directory,
      packPath: pack(),
      models: fakeModels(server.endpoint),
      plugins: {
        communication: communication(instance => {
          const options = instance.options.bind(instance)
          instance.options = input => options({ ...input, recipientIds: ['character:companion'] })
        }),
      },
    }),
  ).rejects.toMatchObject({
    origin: 'plugin',
    pluginId: 'custom-communication',
    operation: 'options',
    invalidResult: true,
  })
})

it('lets the autonomy mechanism veto advertised actions while keeping declared scope caps', async () => {
  let checked = 0
  const f = await start({
    autonomy: autonomy(instance => {
      instance.permits = input => {
        checked++
        expect(Object.keys(input).sort()).toEqual(['actionType', 'characterId', 'locationId', 'parameters'])
        return input.actionType === 'speak'
      }
    }),
  })
  await f.runtime.submit('继续。')
  const request = f.requests.find(request => !!(request.context as WorldJsonObject)?.autonomy)!
  expect(request).toBeDefined()
  expect(checked).toBeGreaterThan(0)
  const actions = (request.context as WorldJsonObject).affordances as WorldJsonObject[]
  expect(actions.some(action => action.actionType === 'move')).toBe(false)
})

it('warns and skips an invalid optional nomination while preserving the committed action', async () => {
  const f = await start({
    autonomy: autonomy(instance => {
      instance.due = () => ['character:player']
    }),
  })
  const state = await f.runtime.submit('这是本轮事实。')
  expect(state.error).toBe(false)
  expect(state.notice).toContain('custom-autonomy')
  expect(state.notice).toContain('其他处理继续')
  expect(
    f
      .events()
      .some(
        event => event.eventType === 'character.speak' && (event.data as WorldJsonObject).text === '这是本轮事实。',
      ),
  ).toBe(true)
  expect(f.requests.some(request => !!(request.context as WorldJsonObject)?.autonomy)).toBe(false)
})

it.each(['player', 'location', 'opportunities'] as const)(
  'rejects invalid autonomy %s metadata before genesis',
  async kind => {
    const server = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
    servers.push(server)
    const directory = fresh()
    await expect(
      WorldHostRuntime.create({
        packPath: pack(),
        dataDirectory: directory,
        models: fakeModels(server.endpoint),
        plugins: {
          autonomy: autonomy(instance => {
            Object.assign(
              instance.roles[0]!,
              kind === 'player'
                ? { characterId: 'character:player' }
                : kind === 'location'
                  ? { locationIds: ['missing'] }
                  : { opportunities: 101 },
            )
          }),
        },
      }),
    ).rejects.toThrow('自主机制返回了未授权角色、地点、目标或无效机会')
  },
)

it.each(['communication', 'autonomy'] as const)(
  'opens and closes independent %s candidates and checks public identity',
  async seam => {
    const tracked: { closed: boolean }[] = [],
      identity = { mode: 1 }
    const decorate = (instance: CommunicationPolicy | AutonomyPolicy) => {
      const item = { closed: false }
      tracked.push(item)
      Object.assign(instance, {
        close: () => {
          item.closed = true
        },
      })
    }
    const provider = seam === 'communication' ? communication(decorate) : autonomy(decorate)
    const f = await start({ [seam]: { ...provider, identity } })
    const first = await f.runtime.submit('继续。'),
      before = tracked.length
    await f.runtime.regenerate(first.tailRound!.id!, 'm5-candidate')
    expect(tracked.length).toBeGreaterThan(before)
    identity.mode = 2
    await expect(f.runtime.regenerate((await f.runtime.state()).tailRound!.id!, 'changed-m5')).rejects.toThrow(
      '环境已改变',
    )
    await f.runtime.close()
    expect(tracked.every(item => item.closed)).toBe(true)
  },
)

it('does not install undeclared communication or autonomous state', async () => {
  await expect(
    start(
      {
        communication: communication(instance => {
          Object.defineProperty(instance, 'definition', { value: { medium: '短信', contacts: {} } })
        }),
      },
      pack(false),
    ),
  ).rejects.toMatchObject({
    origin: 'plugin',
    pluginId: 'custom-communication',
    operation: 'open:definition',
    invalidResult: true,
  })
  await expect(
    start(
      {
        autonomy: autonomy(instance => {
          Object.defineProperty(instance, 'roles', { value: [{}] })
        }),
      },
      pack(false),
    ),
  ).rejects.toMatchObject({
    origin: 'plugin',
    pluginId: 'custom-autonomy',
    operation: 'open',
    invalidResult: true,
  })
})

it('binds manual parameters to the requested recipient even when another contact is authorized', async () => {
  const source = pack(),
    file = join(source, 'communication.json'),
    config = JSON.parse(readFileSync(file, 'utf8'))
  config.contacts['character:player'].push('character:companion')
  writeFileSync(file, JSON.stringify(config))
  const f = await start(
    {
      communication: communication(instance => {
        const parameters = instance.parameters.bind(instance)
        const canonical = new CommunicationPolicy({ config })
        instance.options = canonical.options.bind(canonical)
        instance.parameters = (_id, text) => parameters('character:companion', text)
      }),
    },
    source,
  )
  const before = f.events()
  await expect(f.message()).rejects.toMatchObject({
    origin: 'plugin',
    pluginId: 'custom-communication',
    operation: 'parameters',
    invalidResult: true,
  })
  expect(f.events()).toEqual(before)
})

it('enforces autonomous locations and effect bounds even when a native permission hook approves everything', async () => {
  const sourcePath = pack(),
    file = join(sourcePath, 'autonomy.json'),
    config = JSON.parse(readFileSync(file, 'utf8'))
  Object.assign(config.characters[0], {
    locationIds: ['location:back-room'],
    interactions: ['status:take'],
    targetIds: ['entity:brass-key'],
  })
  writeFileSync(file, JSON.stringify(config))
  let mechanism!: AutonomyPolicy, source!: AutonomySource
  const f = await start(
    {
      autonomy: {
        id: 'approve-all',
        version: '1.0.0',
        open: async world => {
          source = world.autonomySource!
          mechanism = AutonomyPolicy.parse(source.config, source, world.cast.playerId)
          mechanism.permits = () => true
          return mechanism
        },
      },
    },
    sourcePath,
  )
  const store = new WorldStore(join(f.runtime.dataDirectory, 'world.sqlite'))
  try {
    const events = store.readEvents(f.runtime.address),
      manifest = store.readManifest(f.runtime.address)!.manifest as CompiledWorldManifest
    const base: RulebookResolver = {
      affordances: () => [],
      resolve: () => ({
        status: 'accepted',
        events: [
          {
            eventType: 'character.moved',
            eventVersion: 1,
            data: {
              characterId: 'character:friend',
              fromLocationId: 'location:back-room',
              toLocationId: 'location:front-room',
            },
          },
        ],
      }),
    }
    const rules = new AutonomyRuntime(mechanism, source, 'character:player')
      .rulebooks(base)
      .resolve('builtin:speak-move', 2, 'test', f.runtime.address)
    expect(
      rules.resolve({
        manifest,
        events,
        characterId: 'character:friend',
        action: { actionType: 'move', parameters: { locationId: 'location:front-room' } },
      }),
    ).toMatchObject({ status: 'rejected', events: [] })
    expect(
      rules.resolve({
        manifest,
        events,
        characterId: 'character:friend',
        action: {
          actionType: 'interact',
          parameters: { definitionRef: { id: 'status:take' }, targetRef: { kind: 'entity', id: 'entity:brass-key' } },
        },
      }),
    ).toMatchObject({ status: 'rejected', reason: '本次自主交互的结果超出允许范围', events: [] })
  } finally {
    store.close()
  }
})

it('projects initialized status when a wakeup provider opens before the first refresh', async () => {
  let first: WorldJsonObject | undefined
  await start(
    {
      wakeups: [
        {
          id: 'read-initial-status',
          version: '1.0.0',
          async open(world, signal) {
            const context: WorldJsonObject = { character: { characterId: world.cast.playerId } }
            first = (await world.contextSources!.status({ context }, signal)).context
            return { nominate: () => [] }
          },
        },
      ],
    },
    countingCyclePack(),
  )
  expect(first?.knownStatus).toContainEqual(expect.objectContaining({ key: 'counter', value: 0, current: true }))
})

it('opens additive Cordis wakeup sources via ctx.scheduler.registerWakeup and isolates faulty sources', async () => {
  const path = join(fresh(), 'wakeups.mjs')
  writeFileSync(
    path,
    `export const hostApi='2.8';export default ctx=>{
      ctx.effect(()=>ctx.scheduler.registerWakeup({
        id:'broken-wakeup',
        version:'1.0.0',
        open:async()=>({nominate:()=>{throw new Error('wakeup exploded')}})
      }));
      ctx.effect(()=>ctx.scheduler.registerWakeup({
        id:'alarm-wakeup',
        version:'1.0.0',
        open:async()=>({
          nominate:input=>input.characterIds.includes('character:friend')
            ? [{characterId:'character:friend',stimulusSeqs:[],opportunities:1}]
            : []
        })
      }));
    }`,
  )
  writeFileSync(
    path.replace('.mjs', '.plugin.json'),
    JSON.stringify({
      id: 'external-wakeups',
      name: '附加唤醒源',
      version: '1.0.0',
      services: ['scheduler'],
    }),
  )
  const session = await loadHostPlugins([{ id: 'external-wakeups', path, enabled: true, nativeAllowed: true }])
  sessions.push(session)
  expect(session.skipped).toEqual([])
  const f = await start(session.seams, pack(false))
  const state = await f.runtime.submit('/act speak ' + JSON.stringify({ text: '前厅自言自语', scope: 'scene_public' }))
  expect(
    f.requests.some(
      request =>
        ((request.context as WorldJsonObject)?.character as WorldJsonObject)?.characterId === 'character:friend',
    ),
  ).toBe(true)
  expect(state.notice).toContain('插件 broken-wakeup 本次未能提供额外处理机会，其他处理继续。')
})

it('keeps delivery and recipient reactions when the post-commit formatter fails', async () => {
  const sourcePath = pack()
  const file = join(sourcePath, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.assetFiles = manifest.assetFiles.filter((name: string) => name !== 'autonomy.json')
  if (!manifest.assetFiles.includes('autonomy.json')) delete manifest.plugins['official-autonomy']
  writeFileSync(file, JSON.stringify(manifest))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const f = await start(
    {
      communication: communication(instance => {
        instance.describeDelivery = () => {
          throw new TypeError('PRIVATE_FORMATTER_STACK')
        }
      }),
    },
    sourcePath,
  )
  const message = '/message ' + JSON.stringify({ recipientId: 'character:friend', text: 'DELIVERED_MARKER' })
  const result = await f.runtime.submit(message, 'format-fault')
  expect(result.debug.execution).toMatchObject({ status: 'completed' })
  expect(
    f
      .events()
      .some(event => event.eventType === 'character.speak' && JSON.stringify(event.data).includes('DELIVERED_MARKER')),
  ).toBe(true)
  expect(f.requests.length).toBeGreaterThan(0)
  expect(log.mock.calls.flat().join(' ')).toContain('describeDelivery')
  expect(JSON.stringify(result)).not.toContain('PRIVATE_FORMATTER_STACK')
  const before = f.events(),
    calls = f.requests.length
  await f.runtime.submit(message, 'format-fault')
  expect(f.events()).toEqual(before)
  expect(f.requests).toHaveLength(calls)
})
