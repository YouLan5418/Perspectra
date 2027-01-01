import { useDecisionInputs } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { createRuntimeWithCore } from '../support/core-memory-options.ts'
import { type Server } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { actionHandles } from '../../packages/core/src/application/deferred-work.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { brandId, resolutionAuthority } from '@perspectra/sdk/contracts'
import { WorldBranchComponentFactory } from '@perspectra/core'
import { compileWorldPackSource } from '@perspectra/world-pack'
import {
  createCoreRulebookRegistry,
  currentLocation,
  currentSceneDecisionStates,
  type CompiledWorldManifest,
} from '@perspectra/core/kernel'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { frontendActionRequest } from '../../packages/frontend/src/player-view.ts'
import { projectPlayerView, FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { ActivityRuntime, activityFromSource, readActivityWorld } from '../support/activity-runtime.ts'
import { loadActivities, type ActivitiesRuntime } from '../support/activity-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import type { CoreRunner } from '../../packages/memory-core/src/node/worker-client.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFor = useDecisionInputs()
const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = [],
  catalogs: ActivitiesRuntime[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const catalog of catalogs.splice(0)) catalog.close()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
})
async function fixture(
  secondHook = '',
  dynamic?: { min: number; max: number; candidates?: string[] },
  extras: { firstHook?: string; thirdHook?: string; gameplay?: string; status?: string } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'multi-activity-'))
  roots.push(root)
  const pack = join(root, 'pack'),
    data = join(root, 'data')
  cpSync(packFixture('launcher-demo'), pack, { recursive: true })
  mkdirSync(join(pack, 'scripts/activities'))
  const original = readFileSync(join(pack, 'scripts/activity.js'), 'utf8').replace(
    'const answer = 1 + Math.floor(Math.random() * 100);',
    'const answer = 73;',
  )
  const keys = extras.thirdHook !== undefined ? ['guess', 'other', 'third'] : ['guess', 'other']
  for (const key of keys)
    writeFileSync(
      join(pack, 'scripts/activities', key + '.js'),
      original
        .replace("title: '轮流猜数字'", "title: '" + key + "'")
        .replace('internal: { answer }', "internal: { answer, secret:'" + key + "-internal-secret' }")
        .replace(
          'private: { [playerId]: {}, [npcId]: {} }',
          "private: { [playerId]: {}, [npcId]: { secret:'" + key + "-npc-secret' } }",
        ) + (key === 'other' ? secondHook : key === 'guess' ? (extras.firstHook ?? '') : (extras.thirdHook ?? '')),
    )
  if (dynamic) {
    const file = join(pack, 'scripts/activities/other.js')
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        "npcIds: ['character:companion']",
        'participants: ' + JSON.stringify({ mode: 'player-select', ...dynamic }),
      ),
    )
  }
  const manifest = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8'))
  manifest.assetFiles = keys.map(key => 'scripts/activities/' + key + '.js')
  if (extras.gameplay) {
    writeFileSync(join(pack, 'scripts/gameplay.cjs'), extras.gameplay)
    manifest.assetFiles.push('scripts/gameplay.cjs')
  } else delete manifest.scripts
  if (extras.status) {
    writeFileSync(join(pack, 'scripts/status.js'), extras.status)
    manifest.assetFiles.push('scripts/status.js')
  }
  writeFileSync(join(pack, 'worldpack.source.json'), JSON.stringify(manifest))
  const inputs: WorldJsonObject[] = []
  const hooks: { onModel?: () => Promise<void> } = {}
  const server = createChatServer((request, response) => {
    let body = ''
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', async () => {
      const input = inputFor({ body: JSON.parse(body) })
      inputs.push(input)
      await hooks.onModel?.()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  { function: { name: 'submit_actions', arguments: JSON.stringify({ decision: 'abstain' }) } },
                ],
              },
            },
          ],
        }),
      )
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port
  const options = {
    packPath: pack,
    models: fakeModels('http://127.0.0.1:' + port + '/v1/chat/completions', 'openai', 'fixture'),
    timeoutMs: 5000,
  }
  const memoryRun: CoreRunner = async input =>
    input.operation === 'build'
      ? {
          archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
          index: { scope: input.scope!, units: [], vectors: [] },
        }
      : { delivery: [], deliveryTrace: { delivered: [], activityCoverage: [] } }
  const create = async (directory = data) => {
    const runtime = await createRuntimeWithCore({
      ...options,
      dataDirectory: directory,
      ...(directory === data ? {} : { memoryCore: true, memoryCoreRun: memoryRun, memoryCoreBuildRun: memoryRun }),
    })
    runtimes.push(runtime)
    return runtime
  }
  const runtime = await create()
  const events = () => {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return { runtime, root, pack, data, inputs, hooks, create, events }
}
function activityHandles(runtime: WorldHostRuntime) {
  const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
  try {
    return actionHandles({ store, address: runtime.address })
  } finally {
    store.close()
  }
}
function progress(state: HostState, key: string): WorldJsonObject {
  return state.activities!.find(activity => activity.activityKey === key)!
}
function request(state: HostState, key: string, operation: string, parameters: WorldJsonObject = {}) {
  const activity = progress(state, key)
  return {
    activityKey: key,
    activityId: operation === 'start' ? null : (activity.id as string),
    revision: operation === 'start' ? 0 : Number(activity.revision),
    operation,
    parameters,
    requestId: randomUUID(),
  }
}
async function choose(runtime: WorldHostRuntime, label: string) {
  const action = projectPlayerView(await runtime.state()).actions.find(action => action.label === label)!
  expect(action).toBeDefined()
  return runtime.perform(action.action)
}

it('keeps the mounted application through activity handoffs and tail backups', async () => {
  const f = await fixture(),
    creates = vi.spyOn(WorldBranchComponentFactory.prototype, 'create')
  const started = await choose(f.runtime, '开始 guess')
  await f.runtime.activityAction(request(started, 'guess', 'guess', { value: 1 }))
  expect(creates).not.toHaveBeenCalled()
})

const rehearsal = `
  activityScript.definition.handoff = { phase: 'playing', enter: 'pass', target: 'guess', label: '听林遥试奏' };
  const previousResolve = activityScript.resolve;
  activityScript.resolve = (state, actor, op, ...rest) => {
    if (op !== 'pass') return previousResolve(state, actor, op, ...rest);
    return { game: { ...state.game, phase: 'after-solo', round: state.game.round + 1 }, description: '合排来到中场。', audience: 'self' };
  };
`
const automaticRehearsal = rehearsal + 'activityScript.definition.handoff.autoEnter = true;'

const lessonPoint = `
  activityScript.definition.points = ['lesson-settled'];
  const settle = activityScript.resolve;
  activityScript.resolve = (...args) => {
    const result = settle(...args);
    return args[2] === 'pass' ? {...result, points: [{id:'lesson-settled',data:{course:'algebra'}}]} : result;
  };
`

const pointGameplay = (fail = false) => `
  const subscriptions = [
    ['other','lifecycle.start'], ['other','phase.leave'], ['other','phase.enter'],
    ['other','day-started'], ['other','lesson-settled'], ['other','draw-settled'],
    ['other','lifecycle.suspend'], ['guess','lifecycle.start'],
    ['guess','lifecycle.finish'], ['other','lifecycle.resume']
  ];
  function observe(input) {
    if (/-npc-secret|-internal-secret|HIDDEN-NPC-CARD/.test(JSON.stringify(input)))
      throw new Error('unauthorized activity data');
    if (${fail} && input.point === 'lesson-settled') throw new Error('lesson hook failed');
    return [{kind:'event',event:{eventType:'observation.upsert',eventVersion:1,data:{
      value:{observerId:'character:player',content:{hookPoint:input.point,activity:input.activityKey,
        cause:input.cause,phase:input.toPhase, ...input.data}}
    }}}];
  }
  module.exports={id:'test-activity-points',version:'1',dataVersion:1,requiredServices:[],
    configSchema:{type:'object',properties:{},required:[],additionalProperties:false},operations:[],
    activityHooks:subscriptions.map(([activityKey,point])=>({activityKey,point,derive:observe}))};
`

it('derives lifecycle and custom point effects across a nested publication and return', async () => {
  const f = await fixture(rehearsal + lessonPoint, undefined, {
    gameplay: pointGameplay(),
    firstHook: `
      const initialize = activityScript.initialize;
      activityScript.initialize = input => ({...initialize(input),turn:input.npcIds[0]});
      activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'试奏结束了。'}]});
      activityScript.onPublished = state => ({...state.game,active:false,turn:null,phase:'finished'});
    `,
  })
  await choose(f.runtime, '开始 other')
  const returned = await choose(f.runtime, '听林遥试奏')
  expect(returned.activity).toMatchObject({ activityKey: 'other', game: { phase: 'after-solo', active: true } })
  const observations = f.events().flatMap(event => {
    if (event.eventType !== 'observation.upsert') return []
    const content = ((event.data as WorldJsonObject).value as WorldJsonObject).content as WorldJsonObject
    return content?.hookPoint ? [content] : []
  })
  expect(observations.map(event => event.hookPoint)).toEqual([
    'lifecycle.start',
    'phase.enter',
    'phase.leave',
    'phase.enter',
    'lesson-settled',
    'lifecycle.suspend',
    'lifecycle.start',
    'lifecycle.finish',
    'lifecycle.resume',
  ])
  expect(observations[4]).toMatchObject({ activity: 'other', course: 'algebra' })
  expect(observations.slice(5).map(event => event.cause)).toEqual(['nested', 'nested', 'operation', 'nested'])
})

it.each([true, false])('checks activity start hook world views and declared automatic movers (%s)', async declared => {
  const f = await fixture('activityScript.autoStart = (_truth, _world, previous) => ({when:[!previous]});', undefined, {
    gameplay: `
      module.exports={id:'test-start-movement',version:'1',dataVersion:1,requiredServices:[],
        configSchema:{type:'object',properties:{},required:[],additionalProperties:false},operations:[],
        physicalEffects:{characters:${JSON.stringify(declared ? ['character:friend'] : [])},entities:[]},
        afterAction({operationId}) { if(operationId==='activity:start') throw new Error('unexpected afterAction'); return []; },
        activityHooks:[{
          activityKey:'other',point:'lifecycle.start',
          derive({beforeWorld,candidateWorld}) {
            const fromLocationId = candidateWorld.characters['character:friend'].locationId;
            if (fromLocationId !== beforeWorld.characters['character:friend'].locationId ||
                candidateWorld.characters['character:friend'].lifecycle !== 'active') throw new Error('bad world views');
            return [{kind:'event',event:{eventType:'character.moved',eventVersion:1,data:{
              characterId:'character:friend',fromLocationId,toLocationId:'location:back-room'
            }}}];
          }
        }]};
    `,
  })
  const after = await f.runtime.submit('开始今天的排练吧。')
  expect(after.error).toBe(!declared)
  expect(currentLocation(f.events(), 'character:friend')).toBe(declared ? 'location:back-room' : 'location:front-room')
  expect(f.events().some(event => event.eventType === 'activity.updated')).toBe(declared)
})

it('rolls back the activity update and other proposals when a point hook fails', async () => {
  const f = await fixture(rehearsal + lessonPoint, undefined, { gameplay: pointGameplay(true) })
  const before = await choose(f.runtime, '开始 other')
  const after = await choose(f.runtime, '听林遥试奏').catch(() => f.runtime.state())
  expect(after.activity).toEqual(before.activity)
  expect(f.events().filter(event => event.eventType === 'activity.updated')).toHaveLength(1)
  expect(f.events().some(event => JSON.stringify(event.data).includes('lesson-settled'))).toBe(false)
})

it.each(['manual', 'automatic'])(
  'runs a %s day opening, waits for the nested story, then settles the evening once',
  async start => {
    const f = await fixture(
      `
    activityScript.definition.steps = ['start-day', 'attend-class', 'run-evening'];
    activityScript.definition.points = ['day-started', 'lesson-settled'];
    activityScript.definition.handoff = {phase:'after-class',target:'guess',autoEnter:true};
    ${start === 'automatic' ? 'activityScript.autoStart = (_truth, _world, previous) => ({when:[!previous]});' : ''}
    const initialize = activityScript.initialize;
    activityScript.initialize = input => ({...initialize(input),phase:'morning',public:{agenda:[]}});
    activityScript.advance = state => {
      const step = {
        morning:['start-day', 'class', '阿布的便条', 'day-started'],
        class:['attend-class', 'after-class', '代数课结束', 'lesson-settled'],
        'after-class':['run-evening', 'free', '晚间安排结束']
      }[state.game.phase];
      if (!step) return null;
      const [id, phase, description, point] = step;
      const game = {...state.game,phase,public:{agenda:[...state.game.public.agenda,id]}};
      return {step:id,result:{game,description,audience:'self',
        ...(point ? {points:[{id:point,data:{date:'03/28'}}]} : {}),
        ...(id === 'attend-class' ? {status:{changes:[{holderId:null,key:'lessoncount',value:1}],reveals:[]}} : {}),
        ...(id === 'run-evening' ? {moves:[{characterId:state.participants[0],locationId:'location:back-room'}]} : {})}};
    };
  `,
      undefined,
      {
        gameplay: pointGameplay(),
        status: `globalThis.statusScript = {
        definition: {statuses:[{key:'lessoncount',label:'课时',type:'number',owner:'public',activities:['other']}],operations:[]},
        initialize: ids => ({public:{lessoncount:0},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
        policy: () => ({operations:[]}),
        resolve: () => ({rejectReason:'没有状态操作'}),
      };`,
      },
    )
    const child = start === 'manual' ? await choose(f.runtime, '开始 other') : await f.runtime.submit('今天是周四。')
    expect(child.activity).toMatchObject({ activityKey: 'guess', game: { active: true } })
    expect(progress(child, 'other')).toMatchObject({ suspended: true, game: { phase: 'after-class' } })
    const finish = request(child, 'guess', 'quit')
    const returned = await f.runtime.activityAction(finish)
    expect(returned.activity).toMatchObject({
      activityKey: 'other',
      game: { phase: 'free', public: { agenda: ['start-day', 'attend-class', 'run-evening'] } },
    })
    await f.runtime.activityAction(finish)
    const updates = f
      .events()
      .filter(event => event.eventType === 'activity.updated')
      .map(event => event.data as WorldJsonObject)
    const steps = updates.filter(data => String(data.operation).startsWith('step:'))
    expect(steps.map(data => data.operation)).toEqual(['step:start-day', 'step:attend-class', 'step:run-evening'])
    for (const step of steps) {
      expect(step.source).toMatchObject({ kind: 'cycle' })
      expect(step).not.toHaveProperty('actorId')
    }
    expect(updates.map(data => data.operation).slice(-3)).toEqual(['quit', 'resume', 'step:run-evening'])
    expect(f.events().findLast(event => event.eventType === 'status.updated')?.data).toMatchObject({
      source: { ...(steps[1]!.source as WorldJsonObject), activityKey: 'other' },
      changes: [{ key: 'lessoncount', value: 1 }],
    })
    const movement = f.events().findLast(event => event.eventType === 'character.moved')?.data as WorldJsonObject
    expect(movement).toMatchObject({
      characterId: 'character:player',
      toLocationId: 'location:back-room',
      movementSource: { cycleId: (steps[2]!.source as WorldJsonObject).cycleId, operation: 'step:run-evening' },
    })
    expect(movement.movementSource).not.toHaveProperty('actorId')
  },
)

it('draws once per seat and turn, and stops before the next draw while awaiting a card response', async () => {
  const f = await fixture(
    `
    activityScript.definition.steps = ['draw'];
    activityScript.definition.points = ['draw-settled'];
    const schema = {type:'object',properties:{},additionalProperties:false};
    activityScript.definition.operations = [
      {id:'play',label:'出牌',requiresTurn:true,schema},
      {id:'respond',label:'应答',requiresTurn:true,schema},
    ];
    const initialize = activityScript.initialize;
    activityScript.initialize = input => {
      const game = initialize(input);
      game.phase = 'draw';
      game.internal.deck = ['PLAYER-CARD-ONE','HIDDEN-NPC-CARD','PLAYER-CARD-TWO','PLAYER-BONUS-CARD'];
      for (const hand of Object.values(game.private)) hand.hand = [];
      return game;
    };
    const policy = activityScript.policy;
    activityScript.policy = (state,actor) => ({
      ...policy(),operations:state.game.turn !== actor ? []
        : state.game.phase === 'play' ? ['play'] : state.game.phase === 'response' ? ['respond'] : [],
    });
    activityScript.advance = state => {
      const game = state.game;
      if (game.phase !== 'draw') return null;
      const count = game.round === 2 && game.turn === state.participants[0] ? 2 : 1;
      game.private[game.turn].hand.push(...game.internal.deck.splice(0,count));
      game.phase = 'play';
      return {step:'draw',result:{game,description:'摸牌完毕。',audience:'self',
        points:[{id:'draw-settled',data:{seat:game.turn,round:game.round,count}}]}};
    };
    activityScript.resolve = (state,actor,operation) => {
      const [player,npc] = state.participants;
      const game = state.game;
      if (operation === 'respond') { game.phase = 'draw'; game.turn = player; game.round++; }
      else if (actor === player) { game.phase = 'draw'; game.turn = npc; }
      else { game.phase = 'response'; game.turn = player; }
      return {game,description:operation === 'respond' ? '已应答。' : '已出牌。',audience:'participants'};
    };
    activityScript.simulate = ({context}) => {
      const activity = context.activity, actor = context.character.characterId;
      return {decision:'perform',actionType:'interact',parameters:{
        targetRef:{kind:'character',id:actor},bindingId:activity.id,definitionRef:{id:'activity:play',version:1},
        arguments:{activityId:activity.id,revision:activity.revision},
      }};
    };
  `,
    undefined,
    { gameplay: pointGameplay() },
  )
  const draws = () =>
    f.events().flatMap(event => {
      if (event.eventType !== 'observation.upsert') return []
      const content = ((event.data as WorldJsonObject).value as WorldJsonObject).content as WorldJsonObject
      return content?.hookPoint === 'draw-settled' ? [content] : []
    })
  const playing = await choose(f.runtime, '开始 other')
  expect(playing.activity).toMatchObject({ game: { phase: 'play' } })
  await expect(f.runtime.activityAction(request(playing, 'other', 'step:draw'))).rejects.toThrow()
  const play = request(playing, 'other', 'play')
  const waiting = await f.runtime.activityAction(play)
  expect(waiting.activity).toMatchObject({ game: { phase: 'response' } })
  expect(draws().map(({ seat, round }) => [seat, round])).toEqual([
    ['character:player', 1],
    ['character:companion', 1],
  ])
  expect(JSON.stringify(projectPlayerView(waiting))).not.toContain('HIDDEN-NPC-CARD')
  expect((await f.runtime.activityAction(play)).activity).toMatchObject({ game: { phase: 'response' } })
  expect(draws()).toHaveLength(2)
  const resumed = await f.runtime.activityAction(request(waiting, 'other', 'respond'))
  expect(resumed.activity).toMatchObject({ game: { phase: 'play' } })
  expect(draws().map(({ seat, round }) => [seat, round])).toEqual([
    ['character:player', 1],
    ['character:companion', 1],
    ['character:player', 2],
  ])
  expect(draws().map(draw => draw.count)).toEqual([1, 1, 2])
  for (const draw of draws()) {
    expect(draw.source).toMatchObject({ kind: 'cycle' })
    expect(draw).not.toHaveProperty('actorId')
  }
})

it('preserves the automatic step boundary across a node save, reopen and branch restore', async () => {
  const f = await fixture(`
    activityScript.definition.steps = ['tick'];
    activityScript.advance = state => state.game.round >= 19 ? null : ({
      step:'tick',result:{game:{...state.game,round:state.game.round+1},description:'',audience:'self'},
    });
  `)
  const pending = async (host: WorldHostRuntime) => {
    const state = await host.state()
    expect(state.activity).toMatchObject({ game: { round: 17, turn: 'character:player' } })
    expect.soft(projectPlayerView(state).actions.filter(row => row.label === '继续日程')).toHaveLength(1)
  }
  await choose(f.runtime, '开始 other')
  await pending(f.runtime)
  const before = f.events().length
  const node = await f.runtime.saveNode('进度断点')
  expect(f.events()).toHaveLength(before)
  await pending(f.runtime)
  await f.runtime.close()
  const restored = join(f.root, 'fork')
  restoreStoryNode(f.data, node.id, restored, node.packHash)
  for (const root of [f.data, restored]) {
    const host = await f.create(root)
    await pending(host)
    const finished = await choose(host, '继续日程')
    expect(finished.activity?.game).toMatchObject({ round: 19 })
    expect(projectPlayerView(finished).actions.some(row => row.label === '继续日程')).toBe(false)
    await host.close()
    const reopened = await f.create(root)
    expect((await reopened.state()).activityStepLimit).toBeUndefined()
  }
}, 60000)

it('does not invent a continue action when exactly sixteen automatic steps reach a player turn', async () => {
  const f = await fixture(`
    activityScript.definition.steps = ['tick'];
    activityScript.advance = state => state.game.round >= 17 ? null : ({
      step:'tick',result:{game:{...state.game,round:state.game.round+1},description:'',audience:'self'},
    });
  `)
  const state = await choose(f.runtime, '开始 other')
  expect(state.activity?.game).toMatchObject({ round: 17 })
  expect(state.activityStepLimit).toBeUndefined()
  await f.runtime.close()
  const reopened = await f.create()
  const after = await reopened.state()
  expect(after.activityStepLimit).toBeUndefined()
  expect(projectPlayerView(after).actions.some(row => row.label === '继续日程')).toBe(false)
}, 60_000)

it('pauses a long automatic flow at its commit limit and continues from the saved step', async () => {
  const f = await fixture(`
    activityScript.definition.steps = ['tick'];
    activityScript.advance = state => state.game.round >= 19 ? null : ({
      step:'tick',result:{game:{...state.game,round:state.game.round+1},description:'',audience:'self'},
    });
  `)
  const paused = await choose(f.runtime, '开始 other')
  expect(paused).toMatchObject({
    error: false,
    activityStepLimit: true,
    activity: { activityKey: 'other', game: { round: 17 } },
  })
  const finished = await choose(f.runtime, '继续日程')
  expect(finished).toMatchObject({ error: false, activity: { activityKey: 'other', game: { round: 19 } } })
  expect(finished.activityStepLimit).toBeUndefined()
  const steps = f
    .events()
    .filter(
      event => event.eventType === 'activity.updated' && (event.data as WorldJsonObject).operation === 'step:tick',
    )
  expect(steps).toHaveLength(18)
})

it('can enter a deeper phase after a newly opened child actually advances in the same cycle', async () => {
  const f = await fixture(automaticRehearsal, undefined, {
    firstHook: `
    activityScript.definition.handoff = {phase:'checkpoint',target:'third',autoEnter:true};
    const init = activityScript.initialize;
    activityScript.initialize = input => ({...init(input),turn:input.npcIds[0]});
    activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'听听这一段。'}]});
    activityScript.onPublished = state => ({...state.game,phase:'checkpoint',round:2,turn:state.participants[0]});
  `,
    thirdHook: '',
  })
  await choose(f.runtime, '开始 other')
  const child = await choose(f.runtime, '主动让出回合')
  expect(child.activity?.activityKey).toBe('third')
  const middle = await choose(f.runtime, '按玩法退出')
  expect(middle.activity).toMatchObject({ activityKey: 'guess', game: { round: 2, phase: 'checkpoint' } })
  const parent = await choose(f.runtime, '按玩法退出')
  expect(parent.activity).toMatchObject({ activityKey: 'other', game: { round: 2, phase: 'after-solo' } })
})

it('opens a phase reached between two consecutive NPC turns before the second speaker advances it', async () => {
  const f = await fixture(
    automaticRehearsal.replace("phase: 'after-solo'", "phase: 'after-solo', turn:state.participants[1]") +
      `
    activityScript.definition.handoff = {phase:'checkpoint',target:'guess',autoEnter:true};
    activityScript.definition.npcIds.push('character:friend');
    const init = activityScript.initialize;
    activityScript.initialize = input => {const game=init(input);game.private['character:friend']={};return game};
    activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'到你了。'}]});
    activityScript.onPublished = state => state.game.phase === 'after-solo'
      ? {...state.game,phase:'checkpoint',round:3,turn:state.participants[2]}
      : {...state.game,phase:'after-checkpoint',round:4,turn:state.participants[0]};
    activityScript.onOutcome = (_result,view) => activityScript.schedule(view);
  `,
  )
  await choose(f.runtime, '开始 other')
  const child = await choose(f.runtime, '主动让出回合')
  expect(child.activity?.activityKey).toBe('guess')
  expect(progress(child, 'other').game).toMatchObject({ phase: 'checkpoint', round: 3 })
  const back = await choose(f.runtime, '按玩法退出')
  expect(back.activity).toMatchObject({ activityKey: 'other', game: { phase: 'after-checkpoint', round: 4 } })
})

it.each(['operation', 'phase', 'ineligible'])('preserves the NPC turn at the automatic %s checkpoint', async mode => {
  const parent =
    automaticRehearsal.replace("phase: 'after-solo'", "phase: 'after-solo', turn:state.participants[1]") +
    `
    activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'现在轮到我了。'}]});
    activityScript.onPublished = state => ({...state.game,phase:'after-npc',round:3,turn:state.participants[0]});
  `
  const f = await fixture(
    mode === 'phase'
      ? parent + "activityScript.definition.handoff={phase:'after-solo',target:'guess',autoEnter:true};"
      : parent,
    undefined,
    { firstHook: mode === 'ineligible' ? 'activityScript.canStart = () => false;' : '' },
  )
  await choose(f.runtime, '开始 other')
  const after = await choose(f.runtime, '主动让出回合')
  if (mode === 'ineligible') {
    expect(after.activity).toMatchObject({ activityKey: 'other', game: { phase: 'after-npc', round: 3 } })
    return
  }
  expect(after.activity?.activityKey).toBe('guess')
  expect(progress(after, 'other').game).toMatchObject({ phase: 'after-solo', round: 2 })
  expect(
    f
      .events()
      .filter(e => e.eventType === 'activity.updated')
      .map(e => (e.data as WorldJsonObject).operation),
  ).not.toContain('published')
  expect((await choose(f.runtime, '按玩法退出')).activity).toMatchObject({
    activityKey: 'other',
    game: { phase: 'after-npc', round: 3 },
  })
})

it.each(['panel', 'player menu'])('automatically enters after the accepted parent operation through %s', async path => {
  const f = await fixture(automaticRehearsal)
  const start = await choose(f.runtime, '开始 other')
  expect(projectPlayerView(start).actions.some(action => action.label === '听林遥试奏')).toBe(false)
  await expect(f.runtime.activityAction(request(start, 'other', 'host:handoff'))).rejects.toThrow()
  const count = f.events().length
  const pass = request(start, 'other', 'pass')
  const child = path === 'panel' ? await f.runtime.activityAction(pass) : await choose(f.runtime, '主动让出回合')
  expect(child.activity?.activityKey).toBe('guess')
  expect(progress(child, 'other').game).toMatchObject({ active: false, phase: 'after-solo', round: 2 })
  if (path === 'panel') expect((await f.runtime.activityAction(pass)).activity).toEqual(child.activity)
  const tail = f.events().slice(count)
  expect(tail.filter(e => e.eventType === 'activity.updated').map(e => (e.data as WorldJsonObject).operation)).toEqual([
    'pass',
    'suspend',
    'start',
  ])
  expect(
    tail.filter(e => e.eventType === 'action.resolved' && (e.data as WorldJsonObject).actorId === 'character:player'),
  ).toHaveLength(1)
  const returned = await choose(f.runtime, '按玩法退出')
  expect(returned.activity).toMatchObject({
    activityKey: 'other',
    game: { active: true, phase: 'after-solo', round: 2 },
  })
})

it('opens once on arriving at an automatic phase, preserves the read position and re-arms on another visit', async () => {
  const f = await fixture(
    rehearsal +
      `
    activityScript.definition.handoff = {phase:'after-solo',target:'guess',autoEnter:true};
    const advance = activityScript.resolve;
    activityScript.resolve = (state,actor,op,...rest) => state.game.phase === 'after-solo' && op === 'guess'
      ? {game:{...state.game,phase:'playing'},description:'回到广场入口。',audience:'self'}
      : advance(state,actor,op,...rest);
  `,
  )
  await choose(f.runtime, '开始 other')
  let child = await choose(f.runtime, '主动让出回合')
  expect(child.activity?.activityKey).toBe('guess')
  await f.runtime.close()
  const runtime = await f.create()
  const back = await choose(runtime, '按玩法退出')
  expect(back.activity).toMatchObject({ activityKey: 'other', game: { phase: 'after-solo', round: 2 } })
  const stillHere = await choose(runtime, '主动让出回合')
  expect(stillHere.activity?.activityKey).toBe('other')
  await runtime.activityAction(request(stillHere, 'other', 'guess', { value: 1 }))
  child = await choose(runtime, '主动让出回合')
  expect(child.activity?.activityKey).toBe('guess')
})

it('keeps the completed parent action when the child has not qualified, even when its manual start is allowed', async () => {
  const f = await fixture(automaticRehearsal, undefined, {
    firstHook: `
    activityScript.canStart = () => true;
    activityScript.autoStart = () => ({when:[false]});
    activityScript.initialize = () => { throw new Error('ineligible child initialized') };
  `,
  })
  await choose(f.runtime, '开始 other')
  expect((await choose(f.runtime, '主动让出回合')).activity).toMatchObject({
    activityKey: 'other',
    game: { active: true, phase: 'after-solo', round: 2 },
  })
  expect(
    f
      .events()
      .filter(e => e.eventType === 'activity.updated')
      .map(e => (e.data as WorldJsonObject).operation),
  ).toEqual(['start', 'pass'])
})
it('plays a nested scene from the player menu, then returns once to the saved rehearsal turn after reopening', async () => {
  const f = await fixture(rehearsal)
  const before = await choose(f.runtime, '开始 other')
  const enter = request(before, 'other', 'host:handoff')
  let state = await choose(f.runtime, '听林遥试奏')
  const parent = progress(state, 'other')
  expect(parent).toMatchObject({ id: progress(before, 'other').id, suspended: true, waitingForChild: true })
  const nested = activityHandles(f.runtime)
  expect(nested).toMatchObject([
    {
      activityKey: 'other',
      instanceId: parent.id,
      revision: parent.revision,
      status: 'waiting',
      waitingFor: { key: 'guess', id: state.activity!.id },
    },
    {
      activityKey: 'guess',
      instanceId: state.activity!.id,
      status: 'running',
      parent: { key: 'other', id: parent.id },
    },
  ])
  expect(parent.game).toMatchObject({ phase: 'after-solo', active: false, round: 2 })
  expect(state.activity).toMatchObject({ activityKey: 'guess', game: { active: true } })
  await expect(f.runtime.activityAction(enter)).rejects.toThrow()
  await f.runtime.close()
  const runtime = await f.create()
  state = await runtime.state()
  expect(state.activity?.activityKey).toBe('guess')
  expect(activityHandles(runtime)).toEqual(nested)
  const finish = request(state, 'guess', 'guess', { value: 73 })
  state = await runtime.activityAction(finish)
  expect(state.activity).toMatchObject({
    id: parent.id,
    activityKey: 'other',
    suspended: false,
    game: { active: true, phase: 'after-solo', turn: 'character:player', round: 2 },
  })
  expect(progress(state, 'guess').game).toMatchObject({ active: false, phase: 'finished' })
  const resumed = activityHandles(runtime)
  expect(resumed).toMatchObject([
    { id: nested[0]!.id, status: 'running', revision: state.activity!.revision },
    { id: nested[1]!.id, status: 'completed', revision: progress(state, 'guess').revision },
  ])
  expect(resumed[0]).not.toHaveProperty('waitingFor')
  expect(resumed[1]).not.toHaveProperty('parent')
  expect((await runtime.activityAction(finish)).activity).toEqual(state.activity)
  const transitions = f.events().filter(e => e.eventType === 'activity.updated')
  expect(transitions.slice(-2).map(e => (e.data as WorldJsonObject).operation)).toEqual(['guess', 'resume'])
  expect(JSON.stringify(projectPlayerView(state))).not.toContain('guess-npc-secret')
})

it('rolls back the parent transition when a nested scene cannot initialize', async () => {
  const f = await fixture(rehearsal, undefined, {
    firstHook: "activityScript.initialize = () => { throw new Error('bad opening') }",
  })
  const before = await choose(f.runtime, '开始 other')
  await expect(choose(f.runtime, '听林遥试奏')).rejects.toThrow()
  expect((await f.runtime.state()).activity).toEqual(before.activity)
  expect(f.events().filter(e => e.eventType === 'activity.updated')).toHaveLength(1)
})

it.each(['enter', 'finish'] as const)('returns through a child that uses a further %s handoff', async mode => {
  const next =
    mode === 'enter'
      ? rehearsal.replace("target: 'guess'", "target: 'third'").replace('听林遥试奏', '进入第三场')
      : "activityScript.definition.handoff = {phase:'playing',finish:'quit',target:'third',label:'进入第三场'};"
  const f = await fixture(rehearsal, undefined, { firstHook: next, thirdHook: '' })
  await choose(f.runtime, '开始 other')
  await choose(f.runtime, '听林遥试奏')
  const third = await choose(f.runtime, '进入第三场')
  expect(third.activity?.activityKey).toBe('third')
  let after = await f.runtime.activityAction(request(third, 'third', 'quit'))
  if (mode === 'enter') {
    expect(after.activity).toMatchObject({ activityKey: 'guess', game: { active: true, phase: 'after-solo' } })
    after = await f.runtime.activityAction(request(after, 'guess', 'quit'))
  }
  expect(after.activity).toMatchObject({ activityKey: 'other', game: { active: true, phase: 'after-solo' } })
})

it.each([1, 2])('continues the saved NPC turn after %i nested scenes finish by publication', async depth => {
  const saveNpcTurn = rehearsal.replace("phase: 'after-solo'", "phase: 'after-solo', turn:state.participants[1]")
  const parent =
    saveNpcTurn +
    `
    activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'我们接着排。'}]});
    activityScript.onPublished = state => ({...state.game,phase:'parent-continued',turn:state.participants[0]});
  `
  const finishOnPublication = `
    activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'这是最后一段。'}]});
    activityScript.onPublished = state => ({...state.game,active:false,turn:null,phase:'finished'});
  `
  const innermost =
    finishOnPublication +
    `
    const init = activityScript.initialize;
    activityScript.initialize = input => ({...init(input), turn:input.npcIds[0]});
  `
  const middle = saveNpcTurn.replace("target: 'guess'", "target: 'third'").replace('听林遥试奏', '去听尾声')
  const f = await fixture(
    parent,
    undefined,
    depth === 1 ? { firstHook: innermost } : { firstHook: middle + finishOnPublication, thirdHook: innermost },
  )
  await choose(f.runtime, '开始 other')
  let after = await choose(f.runtime, '听林遥试奏')
  if (depth === 2) after = await choose(f.runtime, '去听尾声')
  expect(progress(after, 'guess').game).toMatchObject({ active: false, phase: 'finished' })
  expect(after.activity).toMatchObject({
    activityKey: 'other',
    game: { active: true, phase: 'parent-continued', turn: 'character:player' },
  })
  const events = f.events()
  const resumes = events.filter(
    e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'resume',
  )
  const actionIds = new Set(resumes.map(e => (e.data as WorldJsonObject).actionId))
  expect(resumes).toHaveLength(depth)
  expect(actionIds.size).toBe(depth)
  const observations = events.filter(e => {
    if (e.eventType !== 'observation.upsert') return false
    const witness = (e.data as WorldJsonObject).value as WorldJsonObject
    return witness.observerId === 'character:player' && actionIds.has(witness.actionId)
  })
  expect(new Set(observations.map(e => (e.data as WorldJsonObject).id)).size).toBe(depth)
})

it.each(['activity panel', 'player action'])(
  'updates witnesses when a parent-only participant moves on return via %s',
  async entry => {
    const f = await fixture(
      rehearsal +
        `
    activityScript.definition.npcIds.push('character:friend');
    const init = activityScript.initialize;
    activityScript.initialize = input => { const game = init(input); game.private['character:friend'] = {}; return game; };
  `,
      undefined,
      {
        firstHook:
          entry === 'activity panel'
            ? ''
            : `
    delete activityScript.definition.npcIds;
    activityScript.definition.participants={mode:'player-select',min:1,max:1,candidates:['character:companion']};
  `,
        gameplay: `
    module.exports={id:'test-return-mover',version:'1',dataVersion:1,requiredServices:[],
      configSchema:{type:'object',properties:{},required:[],additionalProperties:false},
      operations:[],physicalEffects:{characters:['character:friend'],entities:[]},
      afterAction:({operationId,candidateWorld}) => operationId === 'activity:resume'
        ? [{kind:'event',event:{eventType:'character.moved',eventVersion:1,data:{characterId:'character:friend',
             fromLocationId:candidateWorld.characters['character:friend'].locationId,toLocationId:'location:back-room'}}}] : []};
  `,
      },
    )
    await choose(f.runtime, '开始 other')
    const child = await choose(f.runtime, '听林遥试奏')
    expect(child.activity?.participants).toEqual(['character:player', 'character:companion'])
    const after =
      entry === 'activity panel'
        ? await f.runtime.activityAction(request(child, 'guess', 'quit'))
        : await choose(f.runtime, '按玩法退出')
    expect(after.activity).toMatchObject({ activityKey: 'other', game: { active: true } })
    const events = f.events()
    const ending = events.findLast(
      event => event.eventType === 'activity.updated' && (event.data as WorldJsonObject).operation === 'quit',
    )
    const returned = events.findLast(
      event => event.eventType === 'activity.updated' && (event.data as WorldJsonObject).operation === 'resume',
    )
    expect(ending).toBeDefined()
    expect(returned?.transactionId).toBe(ending?.transactionId)
    expect(currentLocation(events, 'character:friend')).toBe('location:back-room')
    const scenes = currentSceneDecisionStates(events)
    expect(scenes.find(s => s.locationId === 'location:front-room')?.participantIds).not.toContain('character:friend')
    expect(scenes.find(s => s.locationId === 'location:back-room')?.participantIds).toContain('character:friend')
    const witnesses = events
      .filter(e => e.eventType === 'observation.upsert')
      .map(e => (e.data as WorldJsonObject).value)
    expect(witnesses).toContainEqual(
      expect.objectContaining({
        observerId: 'character:player',
        content: expect.objectContaining({ actorId: 'character:friend', actionType: 'moved' }),
      }),
    )
  },
)

it('keeps a paused child resumable and leaves its parent paused after a host escape', async () => {
  const f = await fixture(rehearsal)
  await choose(f.runtime, '开始 other')
  const child = await choose(f.runtime, '听林遥试奏')
  const paused = await f.runtime.activityAction(request(child, 'guess', 'suspend'))
  expect(activityHandles(f.runtime)).toMatchObject([{ status: 'waiting' }, { status: 'suspended' }])
  expect(projectPlayerView(paused).actions.some(a => a.label === '继续 other')).toBe(false)
  for (const op of ['resume', 'abandon'])
    await expect(f.runtime.activityAction(request(paused, 'other', op))).rejects.toThrow('请先结束子活动')
  await choose(f.runtime, '继续 guess')
  const escaped = await f.runtime.escape()
  expect(activityHandles(f.runtime)).toMatchObject([
    { activityKey: 'other', status: 'suspended', revision: progress(escaped, 'other').revision },
    { activityKey: 'guess', status: 'cancelled', revision: progress(escaped, 'guess').revision },
  ])
  expect(progress(escaped, 'other')).toMatchObject({ suspended: true, game: { active: false } })
  expect((await choose(f.runtime, '继续 other')).activity?.game).toMatchObject({ active: true, phase: 'after-solo' })
})

it('commits the child ending and leaves the parent resumable when its current resume condition rejects', async () => {
  const f = await fixture(rehearsal + "activityScript.resume = () => ({ rejectReason: '合排场地已关闭' })")
  await choose(f.runtime, '开始 other')
  const child = await choose(f.runtime, '听林遥试奏')
  const after = await f.runtime.activityAction(request(child, 'guess', 'quit'))
  expect(progress(after, 'guess').game).toMatchObject({ active: false })
  expect(progress(after, 'other')).toMatchObject({ suspended: true, game: { active: false } })
  expect(progress(after, 'other')).not.toHaveProperty('waitingForChild')
  await expect(choose(f.runtime, '继续 other')).rejects.toThrow('合排场地已关闭')
})

it('lets only listeners answer a standalone line while the activity waits for the same player choice', async () => {
  const f = await fixture(`activityScript.simulate = () => { throw new Error('只有正式演出才使用脚本'); };`)
  const started = await choose(f.runtime, '开始 other')
  const before = progress(started, 'other')
  const options = (state: HostState) => projectPlayerView(state).actions.map(action => action.label)
  for (const [scope, listener] of [
    ['private', 'character:friend'],
    ['direct', 'character:companion'],
  ] as const) {
    const line = '/act speak ' + JSON.stringify({ text: '我该认什么信号？', scope, addresseeIds: [listener] })
    const key = randomUUID()
    const previousCalls = f.inputs.length
    const answered = await f.runtime.submit(line, key)
    const calls = f.inputs.slice(previousCalls)
    expect(calls).toHaveLength(1)
    const context = calls[0]!.context as WorldJsonObject
    expect(context.character).toMatchObject({ characterId: listener })
    expect(JSON.stringify(context)).toContain('我该认什么信号？')
    expect(JSON.stringify(context)).not.toContain('other-internal-secret')
    expect(JSON.stringify(context).includes('other-npc-secret')).toBe(listener === 'character:companion')
    expect((context.affordances as WorldJsonObject[]).every(offer => offer.actionType === 'speak')).toBe(true)
    expect(calls[0]!.turnInstructions).toContain('本步不能 perform')
    expect(progress(answered, 'other')).toEqual(before)
    expect(options(answered)).toEqual(options(started))
    await f.runtime.submit(line, key)
    expect(f.inputs.length).toBe(previousCalls + 1)
  }
  const calls = f.inputs.length
  await f.runtime.submit('/act speak {"text":"我自己想想。","scope":"self"}')
  expect(f.inputs).toHaveLength(calls)
  const finished = await f.runtime.activityAction(request(await f.runtime.state(), 'other', 'guess', { value: 73 }))
  expect(progress(finished, 'other').game).toMatchObject({ active: false, phase: 'finished' })
})

it('keeps fixed dialogue choices and narration out of the free conversation round', async () => {
  const f = await fixture(`
    const policy = activityScript.policy;
    activityScript.policy = (...args) => ({...policy(...args), speech:'choices', speechChoices:['同意'], narration:true});
  `)
  const started = await choose(f.runtime, '开始 other')
  const said = await f.runtime.submit('同意')
  expect(progress(said, 'other')).toEqual(progress(started, 'other'))
  const narrated = await f.runtime.submit('/act speak {"text":"","narration":"点了点头","scope":"scene_public"}')
  expect(progress(narrated, 'other')).toEqual(progress(started, 'other'))
  expect(f.inputs).toHaveLength(0)
})

it('delivers plain speech to the scene when a waiting activity has only the player', async () => {
  const f = await fixture(`
    activityScript.definition.npcIds = [];
    const initialize = activityScript.initialize;
    activityScript.initialize = input => ({...initialize(input), private:{[input.playerId]:{}}});
    const policy = activityScript.policy;
    activityScript.policy = (...args) => ({...policy(...args), narration:true});
  `)
  const started = await choose(f.runtime, '开始 other')
  await f.runtime.submit('/act speak {"text":"","narration":"看向水面。","scope":"scene_public"}')
  expect(f.inputs).toHaveLength(0)
  const after = await f.runtime.submit('应该认什么灯号？')
  expect(f.inputs.length).toBeGreaterThan(0)
  expect(f.inputs.every(call => JSON.stringify(call.context).includes('应该认什么灯号？'))).toBe(true)
  expect(progress(after, 'other')).toEqual(progress(started, 'other'))
})

it('keeps an authored publication step on the activity schedule', async () => {
  const f = await fixture(`
    activityScript.onPublished = state => ({ ...state.game, phase:'answered' });
  `)
  const started = await choose(f.runtime, '开始 other')
  const after = await f.runtime.submit('我的答案是七。')
  expect(progress(after, 'other').game).toMatchObject({ phase: 'answered' })
  expect(Number(after.activity!.revision)).toBe(Number(started.activity!.revision) + 1)
  expect(f.inputs).toHaveLength(0)
})

it('restores the parent before nominating a due parent participant after an NPC ends the child', async () => {
  const f = await fixture(
    rehearsal +
      `
      activityScript.definition.npcIds.push('character:friend');
      const initialize = activityScript.initialize;
      activityScript.initialize = input => {
        const game = initialize(input);
        game.private['character:friend'] = {};
        return game;
      };
    `,
    undefined,
    {
      firstHook: `
        activityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'试奏告一段落。'}]});
        activityScript.onPublished = (state, actor) => actor === state.participants[0]
          ? {...state.game,turn:state.participants[1]}
          : {...state.game,active:false,turn:null,phase:'finished'};
      `,
    },
  )
  const file = join(f.pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.plugins['official-autonomy'] = {}
  manifest.assetFiles.push('autonomy.json')
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(
    join(f.pack, 'autonomy.json'),
    JSON.stringify({
      characters: [
        {
          characterId: 'character:friend',
          triggers: [{ actionType: 'speak' }],
          everyPlayerTurns: 1,
          opportunities: 1,
          interactions: [],
          locationIds: ['location:front-room'],
          waitForDecision: true,
        },
      ],
    }),
  )
  const runtime = await f.create(join(f.root, 'return-before-autonomy'))
  await choose(runtime, '开始 other')
  await choose(runtime, '听林遥试奏')
  const result = await runtime.submit('请弹完最后一句。')
  expect(result.activity).toMatchObject({ activityKey: 'other', game: { active: true, phase: 'after-solo' } })
  expect(f.inputs).toHaveLength(0)
})

it('counts a private answer toward the same listener’s autonomous opportunity', async () => {
  const f = await fixture()
  const file = join(f.pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.plugins['official-autonomy'] = {}
  manifest.assetFiles.push('autonomy.json')
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(
    join(f.pack, 'autonomy.json'),
    JSON.stringify({
      characters: [
        {
          characterId: 'character:friend',
          triggers: [{ actionType: 'speak' }],
          everyPlayerTurns: 1,
          opportunities: 1,
          interactions: [],
          locationIds: ['location:front-room'],
        },
      ],
    }),
  )
  const runtime = await f.create(join(f.root, 'autonomous-world'))
  await choose(runtime, '开始 other')
  await runtime.submit('/act speak {"text":"你听见了吗？","scope":"private","addresseeIds":["character:friend"]}')
  expect(f.inputs).toHaveLength(1)
  expect(f.inputs[0]!.turnInstructions).toContain('本步不能 perform')
})

it('shows the player operation in the activity panel while the next participant is still deciding', async () => {
  const f = await fixture()
  const started = await choose(f.runtime, '开始 guess')
  let during: WorldJsonObject | undefined
  f.hooks.onModel = async () => {
    during ??= progress(await f.runtime.state(), 'guess')
  }
  await f.runtime.activityAction(request(started, 'guess', 'guess', { value: 1 }))
  expect(during).toBeDefined()
  expect((during!.game as WorldJsonObject).public).toMatchObject({ guesses: 1 })
})

it('does not load world history for fixed-roster menus or absent automatic-start hooks', async () => {
  const f = await fixture(),
    pack = await compileWorldPackSource(f.pack, []),
    catalog = loadActivities(
      f.pack,
      pack,
      join(f.data, 'world.sqlite'),
      f.runtime.address,
      'character:player',
      undefined,
      createCoreRulebookRegistry({ interactionPackages: [] }),
    )!
  try {
    const reads = vi.spyOn(WorldStore.prototype, 'readEvents')
    expect(catalog.view('character:player')!.manualStart).not.toBe(false)
    expect(catalog.views('character:player')).toHaveLength(2)
    expect(await catalog.autoStart()).toBe(false)
    expect(reads).not.toHaveBeenCalled()
  } finally {
    catalog.close()
  }
})

it('rejects a quick start with a fixed NPC before it can be offered', async () => {
  await expect(
    fixture("activityScript.definition.operations.find(op => op.id === 'pass').quick = true;"),
  ).rejects.toThrow('快捷操作只适用于仅玩家参与')
})

it('reuses the projected roster, refreshes a stale loan, and denies an old start after leaving the scene', async () => {
  const f = await fixture()
  const path = join(f.data, 'world.sqlite')
  const player = 'character:player'
  const world = () => readActivityWorld(path, f.runtime.address)
  const catalog = loadActivities(
    f.pack,
    await compileWorldPackSource(f.pack, []),
    path,
    f.runtime.address,
    player,
    undefined,
    createCoreRulebookRegistry({ interactionPackages: [] }),
  )!
  catalogs.push(catalog)
  const here = world()
  const start = projectPlayerView(await f.runtime.state()).actions.find(a => a.label === '开始 guess')!
  expect(start).toBeDefined()
  const reads = vi.spyOn(WorldStore.prototype, 'readEvents')
  const prefixes = vi.spyOn(WorldStore.prototype, 'readEventPrefix')
  const ranges = vi.spyOn(WorldStore.prototype, 'readEventsRange')
  expect(catalog.view(player)!.manualStart).not.toBe(false)
  expect(catalog.views(player)).toHaveLength(2)
  expect(catalog.view(player, here)!.manualStart).not.toBe(false)
  expect(catalog.views(player, here).every(v => v.manualStart !== false)).toBe(true)
  expect(reads).not.toHaveBeenCalled()
  expect(prefixes).not.toHaveBeenCalled()
  expect(ranges).not.toHaveBeenCalled()

  await f.runtime.submit('/act move {"locationId":"location:back-room"}')
  expect(projectPlayerView(await f.runtime.state()).actions.some(a => a.label === '开始 guess')).toBe(false)
  const away = world()
  expect(catalog.view(player, here)!.manualStart).toBe(false)
  expect(catalog.views(player, here).map(v => v.manualStart)).toEqual([false, false])
  const before = f.events()
  await expect(f.runtime.perform(start.action)).rejects.toThrow('同一场景')
  expect(f.events()).toEqual(before)
  await f.runtime.submit('/act move {"locationId":"location:front-room"}')
  expect(catalog.view(player, away)!.manualStart).not.toBe(false)
  expect(catalog.views(player, away).every(v => v.manualStart !== false)).toBe(true)
}, 30_000)

it('shares committed activity state, reads only the new prefix, and closes its retained connection', async () => {
  const f = await fixture(),
    active = await choose(f.runtime, '开始 guess'),
    pack = await compileWorldPackSource(f.pack, []),
    catalog = loadActivities(
      f.pack,
      pack,
      join(f.data, 'world.sqlite'),
      f.runtime.address,
      'character:player',
      undefined,
      createCoreRulebookRegistry({ interactionPackages: [] }),
    )!
  const beforeSeq = Number(active.debug.headSeq)
  try {
    const original = catalog.current()!,
      copy = catalog.current()!,
      reads = vi.spyOn(WorldStore.prototype, 'readEventsRange'),
      closes = vi.spyOn(WorldStore.prototype, 'close')
    copy.game.active = false
    Object.assign(copy.game.private, { 'character:companion': { secret: 'overwritten' } })
    expect(catalog.current()).toEqual(original)
    expect((catalog.view('character:player')!.game as WorldJsonObject).private).toEqual({})
    expect(reads).not.toHaveBeenCalled()
    expect(closes).not.toHaveBeenCalled()
    const paused = await f.runtime.activityAction(request(active, 'guess', 'suspend'))
    reads.mockClear()
    closes.mockClear()
    expect(catalog.current()!.game.active).toBe(false)
    expect(catalog.current()!.revision).toBe(paused.activity!.revision)
    expect(reads).toHaveBeenCalledExactlyOnceWith(f.runtime.address, beforeSeq, Number(paused.debug.headSeq), [
      'activity.updated',
    ])
    expect(closes).not.toHaveBeenCalled()
    reads.mockClear()
    expect(catalog.current()!.game.active).toBe(false)
    expect(reads).not.toHaveBeenCalled()
    catalog.close()
    expect(closes).toHaveBeenCalledTimes(1)
    expect(() => catalog.current()).toThrow('Activity catalog is closed')
  } finally {
    catalog.close()
  }
})

it('selects independent activities, pauses both, isolates secrets, rejects old actions, and restores all progress from a story node', async () => {
  const f = await fixture(),
    initial = await f.runtime.state()
  expect(initial.activities).toHaveLength(2)
  let state = await choose(f.runtime, '开始 guess')
  const firstId = state.activity!.id
  const oldOption = projectPlayerView(state).actions.find(action => action.label === '主动让出回合')!.action
  await expect(f.runtime.activityAction(request(state, 'other', 'start'))).rejects.toThrow('已有活动')
  state = await f.runtime.activityAction(request(await f.runtime.state(), 'guess', 'guess', { value: 1 }))
  expect(f.inputs.length).toBeGreaterThan(0)
  expect(JSON.stringify(f.inputs)).toContain('guess-npc-secret')
  expect(JSON.stringify(f.inputs)).not.toContain('other-npc-secret')
  expect(JSON.stringify(f.inputs)).not.toContain('internal-secret')
  const debug = f.runtime.creatorInspection()
  expect(JSON.stringify(debug.activities)).toContain('guess-internal-secret')
  expect(JSON.stringify(debug.activities)).toContain('guess-npc-secret')
  expect(JSON.stringify(projectPlayerView(state))).not.toContain('guess-internal-secret')
  const game = structuredClone(state.activity!.game as WorldJsonObject)
  const committedGame = structuredClone(
    (
      (
        f
          .events()
          .findLast(
            event => event.eventType === 'activity.updated' && (event.data as WorldJsonObject).activityKey === 'guess',
          )!.data as WorldJsonObject
      ).state as WorldJsonObject
    ).game,
  )
  const pause = request(state, 'guess', 'suspend')
  state = await f.runtime.activityAction(pause)
  const pauseObservation = f.events().findLast(event => event.eventType === 'observation.upsert')!
    .data as WorldJsonObject
  expect(
    (((pauseObservation.value as WorldJsonObject).content as WorldJsonObject).resultMetadata as WorldJsonObject)
      .activity,
  ).toMatchObject({ lifecycle: 'suspended', active: false })
  const eventCount = f.events().length
  await f.runtime.activityAction(pause)
  expect(f.events()).toHaveLength(eventCount)
  expect(state.activity!.suspended).toBe(true)
  expect(state.availableActions?.some(action => action.actionType === 'move')).toBe(true)
  state = await choose(f.runtime, '开始 other')
  await expect(f.runtime.perform(oldOption)).rejects.toThrow()
  const latest = await f.runtime.state()
  state = await f.runtime.activityAction(request(latest, 'other', 'pass'))
  const otherInputs = f.inputs.filter(
    input => (input.context as WorldJsonObject).activity && (input.context as WorldJsonObject).activity !== undefined,
  )
  expect(JSON.stringify(otherInputs.at(-1))).toContain('other-npc-secret')
  expect(JSON.stringify(otherInputs.at(-1))).not.toContain('guess-npc-secret')
  state = await choose(f.runtime, '暂停 other')
  expect(state.activities!.every(activity => activity.suspended === true)).toBe(true)
  expect(JSON.stringify(projectPlayerView(state))).not.toContain('secret')
  const saved = structuredClone(state.activities)
  const node = await f.runtime.saveNode('两场活动暂停')
  state = await choose(f.runtime, '继续 guess')
  expect(state.activity!.id).toBe(firstId)
  expect((state.activity!.game as WorldJsonObject).public).toEqual(game.public)
  expect((state.activity!.game as WorldJsonObject).turn).toEqual(game.turn)
  const resumeEvent = f
    .events()
    .findLast(
      event => event.eventType === 'activity.updated' && (event.data as WorldJsonObject).operation === 'resume',
    )!
  expect(((resumeEvent.data as WorldJsonObject).state as WorldJsonObject).game).toEqual(committedGame)
  expect(progress(state, 'other').suspended).toBe(true)
  await f.runtime.escape()
  await f.runtime.close()
  const childData = join(f.root, 'child')
  restoreStoryNode(f.data, node.id, childData, node.packHash)
  const child = await f.create(childData)
  expect((await child.state()).activities).toEqual(saved)
  const resumed = await choose(child, '继续 other')
  expect(progress(resumed, 'guess').suspended).toBe(true)
  expect((resumed.activity!.game as WorldJsonObject).active).toBe(true)
}, 120_000)

it('checks current world conditions on resume and preserves paused progress when a hook rejects', async () => {
  const f = await fixture(
    "\nactivityScript.resume = (view, world) => world.locationId === 'location:back-room' ? {rejectReason:'请回前室继续'} : null;",
  )
  await choose(f.runtime, '开始 guess')
  await choose(f.runtime, '暂停 guess')
  await choose(f.runtime, '开始 other')
  await choose(f.runtime, '暂停 other')
  await f.runtime.submit('/act move {"locationId":"location:back-room"}')
  const paused = await f.runtime.state(),
    before = f.events()
  await expect(f.runtime.activityAction(request(paused, 'guess', 'resume'))).rejects.toThrow('同一场景')
  await expect(f.runtime.activityAction(request(await f.runtime.state(), 'other', 'resume'))).rejects.toThrow(
    '请回前室继续',
  )
  expect(f.events()).toEqual(before)
  expect((await f.runtime.state()).activities).toEqual(paused.activities)
  const abandoned = await choose(f.runtime, '放弃 other')
  expect(progress(abandoned, 'other').suspended).toBe(false)
  expect(progress(abandoned, 'guess').suspended).toBe(true)
  await f.runtime.submit('/act move {"locationId":"location:front-room"}')
  await choose(f.runtime, '开始 other')
  await choose(f.runtime, '暂停 other')
  const resumed = await choose(f.runtime, '继续 other')
  expect((resumed.activity!.game as WorldJsonObject).active).toBe(true)
}, 90_000)

it('rolls back a failed pause commit and retains active permissions and revision', async () => {
  const f = await fixture(),
    active = await choose(f.runtime, '开始 guess'),
    before = f.events()
  const commit = vi.spyOn(WorldStore.prototype, 'commitRound').mockRejectedValueOnce(new Error('pause commit failed'))
  await expect(f.runtime.activityAction(request(active, 'guess', 'suspend'))).rejects.toThrow('pause commit failed')
  commit.mockRestore()
  expect(f.events()).toEqual(before)
  const current = await f.runtime.state()
  expect(current.activity).toEqual(active.activity)
  expect(current.availableActions?.some(action => action.actionType === 'move')).toBe(false)
}, 60_000)

it('selects a visible partner, isolates the bystander, and retains the selected roster on pause and resume', async () => {
  const f = await fixture('', { min: 1, max: 1 }),
    initial = await f.runtime.state(),
    before = f.events().length
  const start = projectPlayerView(initial).actions.find(action => action.label === '开始 other')!
  expect(start.participantSelection?.candidates).toEqual([
    { id: 'character:companion', name: '同行者' },
    { id: 'character:friend', name: '留守者' },
  ])
  for (const npcIds of [
    [],
    ['character:player'],
    ['character:missing'],
    ['character:friend', 'character:friend'],
    ['character:friend', 'character:companion'],
  ]) {
    await expect(f.runtime.activityAction(request(initial, 'other', 'start', { npcIds }))).rejects.toThrow()
    expect(f.events()).toHaveLength(before)
  }
  const frontend = new FrontendActions(f.runtime)
  await frontend.perform(
    frontendActionRequest({
      requestId: 'selection:request',
      actionId: 'selection:action',
      operation: 'perform',
      payload: { optionId: start.id, npcIds: ['character:friend'] },
    }),
  )
  let state = await f.runtime.state()
  expect(state.activity!.participants).toEqual(['character:player', 'character:friend'])
  const newObservations = () =>
    f
      .events()
      .slice(before)
      .filter(event => event.eventType === 'observation.upsert')
      .map(event => (event.data as WorldJsonObject).value as WorldJsonObject)
  expect(newObservations().map(value => value.observerId)).not.toContain('character:companion')
  state = await f.runtime.activityAction(request(state, 'other', 'guess', { value: 1 }))
  expect(f.inputs.length).toBeGreaterThan(0)
  expect(JSON.stringify(f.inputs)).toContain('other-npc-secret')
  expect(JSON.stringify(f.inputs)).not.toContain('internal-secret')
  expect(newObservations().map(value => value.observerId)).not.toContain('character:companion')
  const source = readFileSync(join(f.pack, 'scripts/activities/other.js'), 'utf8')
  const activity = activityFromSource(
    source,
    join(f.data, 'world.sqlite'),
    f.runtime.address,
    'character:player',
    'other',
    undefined,
    createCoreRulebookRegistry({ interactionPackages: [] }),
  )
  const context = { character: { characterId: 'character:companion' }, affordances: [] }
  expect(activity.projectContext(context, true)).toEqual(context)
  expect(() => activity.scoped(activity.current()!, 'character:companion')).toThrow('不是活动参与者')
  const store = new WorldStore(join(f.data, 'world.sqlite'))
  try {
    const record = store.readManifest(f.runtime.address)!,
      resolver = activity.rulebooks().resolve('builtin:speak-move', 2, 'outsider', f.runtime.address)
    const snapshot = activity.current()!
    expect(() =>
      resolver.resolve({
        manifest: record.manifest as CompiledWorldManifest,
        manifestHash: record.manifestHash,
        events: f.events(),
        characterId: brandId('character:companion', 'CharacterId'),
        resolutionAuthority: resolutionAuthority('agent', 'standard'),
        asOfWorldSeq: store.head(f.runtime.address).headSeq,
        action: {
          actionType: 'interact',
          parameters: {
            targetRef: { kind: 'character', id: 'character:companion' },
            bindingId: snapshot.id,
            definitionRef: { id: 'activity:quit', version: 1 },
            arguments: { activityId: snapshot.id, revision: snapshot.revision },
          },
        },
      }),
    ).toThrow('请求已失效')
  } finally {
    store.close()
  }
  const outsiderView = activity.view('character:companion')
  expect(outsiderView.id).toBeNull()
  expect(outsiderView.game).toBeUndefined()
  expect(outsiderView.participantSelection).toBeUndefined()
  const malicious = activityFromSource(
    source + "\nactivityScript.schedule=()=>({kind:'activate',characterId:'character:companion'});",
    join(f.data, 'world.sqlite'),
    f.runtime.address,
    'character:player',
    'other',
    undefined,
    createCoreRulebookRegistry({ interactionPackages: [] }),
  )
  expect(() => malicious.schedule()).toThrow('未授权角色')
  const publicStart = f.events().length
  await f.runtime.submit('/act speak {"text":"PUBLIC_MARKER","scope":"scene_public"}')
  expect(
    f
      .events()
      .slice(publicStart)
      .filter(event => event.eventType === 'observation.upsert')
      .map(event => (event.data as WorldJsonObject).value as WorldJsonObject)
      .some(value => value.observerId === 'character:companion' && JSON.stringify(value).includes('PUBLIC_MARKER')),
  ).toBe(true)
  const privateStart = f.events().length
  await f.runtime.submit('/act speak {"text":"PRIVATE_MARKER","scope":"private","addresseeIds":["character:friend"]}')
  const bystander = f
    .events()
    .slice(privateStart)
    .filter(event => event.eventType === 'observation.upsert')
    .map(event => (event.data as WorldJsonObject).value as WorldJsonObject)
    .find(value => value.observerId === 'character:companion')!
  expect(bystander.content).toMatchObject({ contentVisibility: 'occurrence_only' })
  expect(JSON.stringify(bystander)).not.toContain('PRIVATE_MARKER')
  const directStart = f.events().length
  await f.runtime.submit('DIRECT_MARKER')
  expect(
    f
      .events()
      .slice(directStart)
      .filter(event => event.eventType === 'observation.upsert')
      .map(event => (event.data as WorldJsonObject).value as WorldJsonObject)
      .some(value => value.observerId === 'character:companion'),
  ).toBe(false)
  state = await choose(f.runtime, '暂停 other')
  expect(activity.view('character:companion').suspended).toBe(false)
  const saved = state.activity!.participants
  state = await choose(f.runtime, '继续 other')
  expect(state.activity!.participants).toEqual(saved)
  await f.runtime.escape()
  await f.runtime.submit('/act move {"locationId":"location:back-room"}')
  const remote = await f.runtime.state(),
    remoteEvents = f.events()
  expect((progress(remote, 'other').participantSelection as WorldJsonObject).candidates).toEqual([])
  await expect(
    f.runtime.activityAction(request(remote, 'other', 'start', { npcIds: ['character:friend'] })),
  ).rejects.toThrow('同一场景')
  expect(f.events()).toEqual(remoteEvents)
}, 120_000)

it('enforces an author candidate list and rejects changing a fixed activity roster', async () => {
  const f = await fixture('', { min: 1, max: 1, candidates: ['character:friend'] }),
    initial = await f.runtime.state()
  expect(
    ((progress(initial, 'other').participantSelection as WorldJsonObject).candidates as WorldJsonObject[]).map(
      candidate => candidate.id,
    ),
  ).toEqual(['character:friend'])
  const before = f.events()
  await expect(
    f.runtime.activityAction(request(initial, 'other', 'start', { npcIds: ['character:companion'] })),
  ).rejects.toThrow('候选限制')
  await expect(
    f.runtime.activityAction(request(initial, 'guess', 'start', { npcIds: ['character:friend'] })),
  ).rejects.toThrow('没有参数')
  expect(f.events()).toEqual(before)
}, 60_000)

it('lets only the selected invitee accept or decline and keeps invitation acceptance separate from movement', async () => {
  const f = await fixture(readFileSync(packFixture('multiple-activities', 'scripts/activities/invite.js'), 'utf8'))
  const state = await f.runtime.activityAction(
    request(await f.runtime.state(), 'other', 'start', { npcIds: ['character:friend'] }),
  )
  expect((state.activity!.game as WorldJsonObject).phase).toBe('invited')
  await expect(f.runtime.activityAction(request(state, 'other', 'respond', { choice: '接受' }))).rejects.toThrow(
    '未被允许',
  )
  const source = readFileSync(join(f.pack, 'scripts/activities/other.js'), 'utf8')
  const activity = activityFromSource(
    source,
    join(f.data, 'world.sqlite'),
    f.runtime.address,
    'character:player',
    'other',
    undefined,
    createCoreRulebookRegistry({ interactionPackages: [] }),
  )
  const store = new WorldStore(join(f.data, 'world.sqlite'))
  try {
    const record = store.readManifest(f.runtime.address)!,
      snapshot = activity.current()!,
      resolver = activity.rulebooks().resolve('builtin:speak-move', 2, 'invite-test', f.runtime.address)
    for (const [choice, phase] of [
      ['接受', 'date'],
      ['拒绝', 'declined'],
    ]) {
      const result = resolver.resolve({
        manifest: record.manifest as CompiledWorldManifest,
        manifestHash: record.manifestHash,
        events: f.events(),
        characterId: brandId('character:friend', 'CharacterId'),
        resolutionAuthority: resolutionAuthority('agent', 'standard'),
        asOfWorldSeq: store.head(f.runtime.address).headSeq,
        action: {
          actionType: 'interact',
          parameters: {
            targetRef: { kind: 'character', id: 'character:friend' },
            bindingId: snapshot.id,
            definitionRef: { id: 'activity:respond', version: 1 },
            arguments: { activityId: snapshot.id, revision: snapshot.revision, choice: choice! },
          },
        },
      })
      const next = (result.events.find(event => event.eventType === 'activity.updated')!.data as WorldJsonObject)
        .state as WorldJsonObject
      expect(next.game).toMatchObject({ phase, active: choice === '接受' })
      expect(result.events.some(event => event.eventType === 'character.moved')).toBe(false)
      expect(result.observationScope?.recipientIds).toEqual(['character:player', 'character:friend'])
    }
  } finally {
    store.close()
  }
}, 60_000)

it('skips other activities’ start checks while one runs and offers the same start choices once it ends', async () => {
  const f = await fixture('', { min: 1, max: 1 })
  const idle = projectPlayerView(await f.runtime.state()).actions.find(action => action.label === '开始 other')!
  let state = await choose(f.runtime, '开始 guess')
  // While guess runs, no surface lists other's start, so its candidates and start conditions are not computed.
  const checks = vi.spyOn(ActivityRuntime.prototype, 'autoStartCandidate')
  state = await f.runtime.activityAction(request(state, 'guess', 'guess', { value: 1 }))
  expect(checks).not.toHaveBeenCalled()
  expect(progress(state, 'other').participantSelection).toBeUndefined()
  expect(projectPlayerView(state).actions.some(action => action.label === '开始 other')).toBe(false)
  checks.mockRestore()
  state = await f.runtime.activityAction(request(await f.runtime.state(), 'guess', 'quit'))
  expect(state.activity?.game).toMatchObject({ active: false })
  const after = projectPlayerView(state).actions.find(action => action.label === '开始 other')!
  expect(after.participantSelection).toEqual(idle.participantSelection)
})

/** The `other` activity with an autoStart hook, read through a standalone catalog over the fixture world. */
async function autoStartCatalog(hook: string) {
  const f = await fixture('\nactivityScript.autoStart = ' + hook + ';\n'),
    pack = await compileWorldPackSource(f.pack, []),
    catalog = loadActivities(
      f.pack,
      pack,
      join(f.data, 'world.sqlite'),
      f.runtime.address,
      'character:player',
      undefined,
      createCoreRulebookRegistry({ interactionPackages: [] }),
    )!
  catalogs.push(catalog)
  return { f, catalog }
}

it('starts on labelled when entries like booleans and reports each labelled check', async () => {
  const { f, catalog } = await autoStartCatalog("() => ({ when: [['时段是深夜', true], ['玩家在厨房', true]] })")
  await f.runtime.close() // The standalone catalog commits the start, so the runtime releases its writer lease.
  expect(await catalog.autoStart()).toBe(true)
  expect(catalog.lastAutoStart()).toEqual([
    {
      activityKey: 'other',
      title: 'other',
      checks: [
        { label: '时段是深夜', met: true },
        { label: '玩家在厨房', met: true },
      ],
      started: true,
    },
  ])
  expect(catalog.current()?.game.active).toBe(true)
})

it('mixes labelled and bare entries and starts only when all hold', async () => {
  const { catalog } = await autoStartCatalog("() => ({ when: [['A', true], false] })")
  expect(await catalog.autoStart()).toBe(false)
  expect(catalog.lastAutoStart()).toEqual([
    {
      activityKey: 'other',
      title: 'other',
      checks: [
        { label: 'A', met: true },
        { label: null, met: false },
      ],
      started: false,
    },
  ])
})

it('rejects bad label shapes', async () => {
  const f = await fixture(),
    worldPath = join(f.data, 'world.sqlite'),
    source = readFileSync(join(f.pack, 'scripts/activities/other.js'), 'utf8'),
    world = readActivityWorld(worldPath, f.runtime.address)
  for (const when of [[['', true]], [['A']], [['A', 1]], [['长'.repeat(81), true]]]) {
    const activity = activityFromSource(
      source + '\nactivityScript.autoStart = () => ({ when: ' + JSON.stringify(when) + ' });\n',
      worldPath,
      f.runtime.address,
      'character:player',
      'other',
      undefined,
      createCoreRulebookRegistry({ interactionPackages: [] }),
    )
    expect(() => activity.autoStartCandidate(world)).toThrow('自动开始条件必须是 1–32 个布尔值或 [标签, 布尔值]')
  }
  const longest = activityFromSource(
    source + "\nactivityScript.autoStart = () => ({ when: [['" + '长'.repeat(80) + "', true]] });\n",
    worldPath,
    f.runtime.address,
    'character:player',
    'other',
    undefined,
    createCoreRulebookRegistry({ interactionPackages: [] }),
  )
  expect(longest.autoStartCandidate(world)?.checks).toEqual([{ label: '长'.repeat(80), met: true }])
})

it('evaluates automatic starts from committed state without committing', async () => {
  const { f, catalog } = await autoStartCatalog("() => ({ when: [['总是', true]] })")
  const before = f.events().length
  expect(catalog.evaluateAutoStart()).toEqual([
    { activityKey: 'other', title: 'other', checks: [{ label: '总是', met: true }], started: false },
  ])
  expect(f.events()).toHaveLength(before)
  expect(catalog.current()).toBeUndefined()
  expect(catalog.lastAutoStart()).toEqual([])
})

it('says why an evaluation has no checks', async () => {
  const quiet = await autoStartCatalog('() => null')
  expect(quiet.catalog.evaluateAutoStart()).toEqual([
    { activityKey: 'other', title: 'other', checks: null, started: false, skipped: 'none' },
  ])
  const { f, catalog } = await autoStartCatalog("() => ({ when: [['总是', true]] })")
  await f.runtime.close()
  expect(await catalog.autoStart()).toBe(true)
  expect(catalog.evaluateAutoStart()).toEqual([
    { activityKey: 'other', title: 'other', checks: null, started: false, skipped: 'running' },
  ])
})

it('reports a throwing autoStart hook in evaluation and still throws in a round', async () => {
  const { f, catalog } = await autoStartCatalog("() => { throw new Error('坏了') }")
  const before = f.events().length
  expect(catalog.evaluateAutoStart()).toEqual([
    { activityKey: 'other', title: 'other', checks: null, started: false, error: '包内活动脚本执行失败或超时' },
  ])
  await expect(catalog.autoStart()).rejects.toThrow('包内活动脚本执行失败或超时')
  expect(catalog.lastAutoStart()).toEqual([
    { activityKey: 'other', title: 'other', checks: null, started: false, error: '包内活动脚本执行失败或超时' },
  ])
  expect(f.events()).toHaveLength(before)
})
