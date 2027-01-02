import { useDecisionInputs } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { type Server } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId, playerRoundNumber, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  currentEntityState,
  currentLocation,
  createCoreRulebookRegistry,
  type CompiledWorldManifest,
} from '@perspectra/core/kernel'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { upsertHabit, upsertSentinel } from '../../packages/core/src/application/mind-policy.ts'
import { executeWorldRound } from '../../packages/core/src/application/world-round-execution.ts'
import { WriterLeaseService, WorldStore } from '@perspectra/core/store'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { loadAutonomy, parseAutonomy } from '../support/autonomy-runtime.ts'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WAIT_ACTION } from '../../apps/host/src/runtime/http-server.ts'
import type { PlaySettings } from '../../apps/host/src/play-settings.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFor = useDecisionInputs()
const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = [],
  releases: (() => void)[] = []
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})
const object = (value: unknown) => value as WorldJsonObject
const context = (input: WorldJsonObject) => object(input.context)
const actor = (input: WorldJsonObject) => String(object(context(input).character).characterId)
const move = (locationId: string) => ({ decision: 'perform', actionType: 'move', parameters: { locationId } })
const publish = (text: string) => ({ decision: 'publish', segments: [{ type: 'speech', text }] })
const take = () => ({
  decision: 'perform',
  actionType: 'interact',
  parameters: {
    targetRef: { kind: 'entity', id: 'entity:brass-key' },
    bindingId: 'status',
    definitionRef: { id: 'status:take', version: 1 },
    arguments: {},
  },
})
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  releases.push(resolve)
  return { promise, resolve }
}
async function fixture(
  change?: (
    role: { -readonly [K in keyof WorldJsonObject]: WorldJsonObject[K] },
    pack: string,
    config: { characters: WorldJsonObject[] },
  ) => void,
  settings: Partial<PlaySettings> = {},
  controls: Pick<
    WorldHostOptions,
    'stagedAutonomy' | 'serialScheduling' | 'stageExpressions' | 'habitExecution' | 'attention'
  > = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'character-autonomy-'))
  roots.push(root)
  const pack = join(root, 'pack'),
    data = join(root, 'data')
  cpSync(packFixture('character-autonomy'), pack, { recursive: true })
  const config = JSON.parse(readFileSync(join(pack, 'autonomy.json'), 'utf8'))
  change?.(config.characters[0], pack, config)
  writeFileSync(join(pack, 'autonomy.json'), JSON.stringify(config))
  const requests: WorldJsonObject[] = []
  let decision: (input: WorldJsonObject) => unknown | Promise<unknown> = () => ({ decision: 'abstain' })
  const server = createChatServer((request, response) => {
    let body = ''
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', () => {
      void (async () => {
        try {
          const input = inputFor({ body: JSON.parse(body) })
          requests.push(input)
          const output = await decision(input)
          if (!response.destroyed) {
            response.writeHead(200, { 'content-type': 'application/json' })
            response.end(JSON.stringify({ message: { content: JSON.stringify(output) } }))
          }
        } catch {
          if (!response.destroyed) {
            response.writeHead(503)
            response.end('fixture failed')
          }
        }
      })()
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const options = {
    packPath: pack,
    dataDirectory: data,
    models: fakeModels(
      'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/chat',
      'openai',
      'fixture',
    ),
    timeoutMs: 5000,
    playSettings: playSettings(settings),
    ...controls,
  }
  const create = async () => {
    const runtime = await WorldHostRuntime.create(options)
    runtimes.push(runtime)
    return runtime
  }
  const runtime = await create()
  const events = (r = runtime) => {
    const store = new WorldStore(join(r.dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(r.address)
    } finally {
      store.close()
    }
  }
  return {
    runtime,
    create,
    pack,
    requests,
    events,
    setDecision: (fn: typeof decision) => {
      decision = fn
    },
  }
}
const autonomous = (requests: WorldJsonObject[]) => requests.filter(input => context(input).autonomy !== undefined)

it('offers a private attention stimulus before scheduling and isolates the tail replay without long-term memory', async () => {
  const decide = vi.fn(async () => ({ ruleIds: ['PRIVATE_RULE'] }))
  const f = await fixture(
    role => {
      role.everyPlayerTurns = 10
    },
    {},
    { attention: { reviewer: { decide }, e5Directory: join(tmpdir(), randomUUID()) } },
  )
  const { address, dataDirectory } = f.runtime
  const path = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const actorId = brandId('character:friend', 'CharacterId')
  try {
    const input = { store, address, leases }
    const observe = (id: string, text: string) =>
      executeWorldRound({ ...input, owner: id }, () => ({
        events: [
          {
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: { id, value: { observerId: actorId, content: { text } } },
          },
        ],
        authority: { source: 'test' },
      }))
    await observe('basis', 'PRIVATE_BASIS')
    await upsertSentinel(input, {
      actorId,
      sentinelId: 'PRIVATE_RULE',
      version: 1,
      summary: 'PRIVATE_SUMMARY',
      keywords: [],
      queryText: 'weather',
      sourceRefs: [observationSource(store.readEvents(address).at(-2)!)],
    })
    await observe('new', 'weather PRIVATE_OBSERVATION')
    const state = await f.runtime.submit('大家好。')
    expect(state.error, JSON.stringify(state.notice)).toBe(false)
    expect(state.debug.memoryMode).toBe('none')
    expect(decide).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(state.transcript)).not.toContain('PRIVATE_')
    expect(JSON.stringify(f.requests)).not.toMatch(/PRIVATE_RULE|PRIVATE_SUMMARY/)
    const owner = f.requests.filter(r => actor(r) === actorId)
    expect(owner).toHaveLength(1)
    expect(JSON.stringify(context(owner[0]!).stimulus)).toContain('PRIVATE_OBSERVATION')
    expect(JSON.stringify(f.requests.filter(r => actor(r) !== actorId))).not.toContain('PRIVATE_')
    expect(state.tailRound?.id).toBeTruthy()
    const replay = await f.runtime.regenerate(state.tailRound!.id!, randomUUID())
    expect(replay.tailRound?.candidateIds).toHaveLength(2)
    expect(decide).toHaveBeenCalledTimes(2)
    expect(f.events().filter(row => row.eventType === 'character.mind-policy')).toMatchObject([
      { data: { op: 'upsert_sentinel' } },
      { data: { op: 'attention' } },
    ])
  } finally {
    leases.close()
    store.close()
  }
})

it('wakes an off-scene role with its own goal and no private player stimulus, then commits movement and reacts locally', async () => {
  const f = await fixture()
  f.setDecision(input =>
    context(input).autonomy
      ? input.continuation
        ? publish('我来讨论今天的安排。')
        : input.canPerform && context(input).locationId !== 'location:front-room'
          ? move('location:front-room')
          : { decision: 'abstain' }
      : actor(input) === 'character:companion' &&
          context(input).history &&
          JSON.stringify(context(input).history).includes('今天的安排')
        ? publish('我们一起商量。')
        : { decision: 'abstain' },
  )
  const state = await f.runtime.submit(
    '/act speak {"text":"私语暗号青竹","scope":"private","addresseeIds":["character:companion"]}',
  )
  expect(state.error, JSON.stringify({ notice: state.notice, debug: state.debug })).toBe(false)
  const calls = autonomous(f.requests)
  // A later ordinary reaction can still include the role's own goal. Count the
  // off-scene decision and its result-aware continuation, not that projection.
  const goalCalls = calls.filter(input => context(input).locationId !== 'location:front-room' || input.continuation)
  expect(goalCalls).toHaveLength(2)
  expect(context(goalCalls[0]!).stimulus).toEqual([])
  expect(JSON.stringify(goalCalls[0])).toContain('想清楚今天自己的安排')
  expect(JSON.stringify(calls)).not.toContain('私语暗号青竹')
  expect(goalCalls[1]!.result).toMatchObject({ status: 'accepted' })
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:front-room')
  expect(state.transcript.some(line => line.text.includes('我们一起商量'))).toBe(true)
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2 })
}, 60_000)

it('counts matching player turns rather than ticks, does not count rejected actions or retries, and restores frequency on reopen/replay', async () => {
  const f = await fixture(role => {
    role.everyPlayerTurns = 2
  })
  await f.runtime.submit('第一回合', 'first')
  await f.runtime.submit('第一回合', 'first')
  expect(autonomous(f.requests)).toHaveLength(0)
  await f.runtime.submit('/act move {"locationId":"location:missing"}')
  expect(autonomous(f.requests)).toHaveLength(0)
  await f.runtime.close()
  const reopened = await f.create()
  const second = await reopened.submit('第二回合')
  expect(autonomous(f.requests)).toHaveLength(1)
  f.requests.length = 0
  await reopened.regenerate(second.tailRound!.id!, randomUUID())
  expect(autonomous(f.requests)).toHaveLength(1)
  f.requests.length = 0
  await reopened.submit('第三回合')
  expect(autonomous(f.requests)).toHaveLength(0)
}, 90_000)

it.each([
  { opportunities: 1, turns: 3 },
  { opportunities: 4, turns: 1 },
])(
  'continues an isolated goal with $opportunities opportunities and no external observations',
  async ({ opportunities, turns }) => {
    const f = await fixture(
      (role, pack) => {
        role.opportunities = 4
        role.interactions = ['status:take', 'status:drop']
        role.targetIds = ['entity:brass-key']
        const entities = JSON.parse(readFileSync(join(pack, 'entities.json'), 'utf8'))
        entities.entities[0].locationId = 'location:back-room'
        writeFileSync(join(pack, 'entities.json'), JSON.stringify(entities))
      },
      { autonomyOpportunities: opportunities, autonomyNpcCalls: 10, autonomyReactionWaves: 0 },
    )
    f.setDecision(input => {
      expect(context(input).autonomy).toBeDefined()
      if (input.continuation) return { decision: 'abstain' }
      const item = (object(context(input).items).current as WorldJsonObject[]).find(
        item => item.entityId === 'entity:brass-key',
      )!
      if (item.holderId === null && item.locationId === 'location:front-room') return { decision: 'abstain' }
      if (item.holderId === 'character:friend' && context(input).locationId !== 'location:front-room')
        return move('location:front-room')
      if (item.holderId === null) return take()
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'entity', id: 'entity:brass-key' },
          bindingId: 'status',
          definitionRef: { id: 'status:drop', version: 1 },
          arguments: {},
        },
      }
    })
    for (let index = 0; index < turns; index++) {
      const state = await f.runtime.submit(
        '/act speak ' + JSON.stringify({ text: '我只记下自己的笔记。', scope: 'self', addresseeIds: [] }),
      )
      expect(state.error).toBe(false)
    }
    expect(f.requests.every(input => actor(input) === 'character:friend')).toBe(true)
    expect(currentEntityState(f.events(), 'entity:brass-key')).toMatchObject({
      holderId: null,
      locationId: 'location:front-room',
    })
    const resolved = f
      .events()
      .filter(event => event.eventType === 'action.resolved' && object(event.data).actorId === 'character:friend')
    expect(resolved.map(event => object(event.data).actionType)).toEqual(['interact', 'move', 'interact'])
    const external = f
      .events()
      .filter(
        event =>
          event.eventType === 'observation.upsert' &&
          object(object(event.data).value).observerId === 'character:friend' &&
          typeof object(object(object(event.data).value).content).actorId === 'string' &&
          object(object(object(event.data).value).content).actorId !== 'character:friend',
      )
    expect(external).toHaveLength(0)
  },
  60000,
)

it('matches specific committed interactions and leaves ordinary speech uncounted', async () => {
  const f = await fixture(role => {
    role.triggers = [{ actionType: 'interact', definitionId: 'status:take' }]
  })
  await f.runtime.submit('随便聊聊')
  expect(autonomous(f.requests)).toHaveLength(0)
  await f.runtime.submit('/status take@entity:brass-key {}')
  expect(autonomous(f.requests)).toHaveLength(1)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:player')
}, 60_000)

it('wakes an off-scene NPC at an authorized clock crossing, while chat and pause alone leave them alone', async () => {
  const f = await fixture((role, pack) => {
    role.triggers = [
      { statusKey: 'slot', from: '白天', to: '傍晚' },
      { statusKey: 'sealed-chapter', to: true },
    ]
    delete role.everyPlayerTurns
    writeFileSync(
      join(pack, 'scripts/status.js'),
      `
      globalThis.statusScript = {
        definition: { statuses: [
          {key:'slot',label:'时段',owner:'public',type:'string',alwaysKnown:true,locations:['location:back-room']},
          {key:'round-count',label:'回合',owner:'public',type:'number'},
          {key:'sealed-chapter',label:'私密章节',owner:'public',type:'boolean',locations:['location:front-room']},
        ], operations: [] },
        initialize: ids => ({public:{slot:'白天','round-count':0,'sealed-chapter':false},
          characters:Object.fromEntries(ids.map(id => [id,{}]))}),
        onRoundEnd(truth) {
          const count = truth.public['round-count'] + 1
          return {changes:[
            {holderId:null,key:'round-count',value:count},
            {holderId:null,key:'slot',value:count >= 3 ? '傍晚' : '白天'},
            {holderId:null,key:'sealed-chapter',value:count >= 1},
          ],reveals:[]}
        },
      }
    `,
    )
  })
  const remote = () => f.requests.filter(input => actor(input) === 'character:friend')
  f.setDecision(input =>
    actor(input) === 'character:friend' && input.canPerform && !input.continuation
      ? move('location:front-room')
      : { decision: 'abstain' },
  )
  await f.runtime.submit('我们白天先各做各的。')
  await f.runtime.perform(WAIT_ACTION)
  expect(remote()).toHaveLength(0)
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:back-room')

  await f.runtime.submit('在前室看看。')
  expect(remote()[0]).toBeDefined()
  expect(context(remote()[0]!).statusChanges).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: 'slot', from: '白天', to: '傍晚' })]),
  )
  expect(JSON.stringify(remote()[0])).not.toContain('sealed-chapter')
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:front-room')

  const previous = remote().length
  await f.runtime.perform(WAIT_ACTION)
  expect(remote()).toHaveLength(previous)
  const resolved = f
    .events()
    .filter(event => event.eventType === 'character.moved' && object(event.data).characterId === 'character:friend')
  expect(resolved).toHaveLength(1)
})

function dayToEvening(pack: string, alwaysKnown = false) {
  writeFileSync(
    join(pack, 'scripts/status.js'),
    `
      globalThis.statusScript = {
        definition: {statuses:[{key:'slot',label:'时段',type:'string',owner:'public',alwaysKnown:${alwaysKnown}}],
          operations:[{id:'set-slot',label:'进到傍晚',schema:{type:'object',additionalProperties:false}}]},
        initialize: ids => ({public:{slot:'白天'},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
        resolve: () => ({changes:[{holderId:null,key:'slot',value:'傍晚'}],reveals:[],description:'进到傍晚了。',audience:'self'}),
      }
    `,
  )
}

function changeDuringSettlement(pack: string) {
  writeFileSync(
    join(pack, 'scripts/status.js'),
    `
    globalThis.statusScript = {
      definition: { statuses:[{ key:'alarm', label:'警报', owner:'public', type:'boolean', alwaysKnown:true }], operations:[] },
      initialize: ids => ({public:{alarm:false}, characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
      onRoundEnd() { return { changes:[{holderId:null,key:'alarm',value:true}], reveals:[] } }
    }
  `,
  )
}

it('retains a free status candidate when another candidate in the same batch is playing', async () => {
  const f = await fixture(
    (role, pack, config) => {
      changeDuringSettlement(pack)
      role.triggers = [{ statusKey: 'alarm', from: false, to: true }]
      role.locationIds = ['location:back-room', 'location:front-room']
      role.interactions = []
      role.opportunities = 1
      config.characters.push({ ...role, characterId: 'character:companion' })
      const manifest = join(pack, 'worldpack.source.json')
      const files = JSON.parse(readFileSync(manifest, 'utf8'))
      files.assetFiles.push('scripts/activity.js')
      writeFileSync(manifest, JSON.stringify(files))
      writeFileSync(
        join(pack, 'scripts/activity.js'),
        readFileSync('tests/fixtures/status-duel.js', 'utf8').replace(
          "interactions: ['status:drink-potion']",
          'interactions: []',
        ),
      )
    },
    { autonomyOpportunities: 1, autonomyNpcCalls: 4 },
  )
  const state = await f.runtime.activityAction({
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: randomUUID(),
  })
  expect(state.activity?.game).toMatchObject({ active: true })
  expect(
    f.events().some(row => row.eventType === 'status.updated' && JSON.stringify(row.data).includes('"value":true')),
  ).toBe(true)
  expect(f.requests.map(actor)).toEqual(['character:friend'])
  expect(state.notice).not.toContain('未能提供额外处理机会')
}, 60000)

it.each([false, true])(
  'counts ordinary absorption once and allows genuinely new late opportunities (serial=%s)',
  async serialScheduling => {
    for (const nominated of [true, false]) {
      const f = await fixture(
        (role, pack) => {
          changeDuringSettlement(pack)
          role.characterId = 'character:companion'
          role.triggers = [
            ...(nominated ? [{ actionType: 'speak' }] : []),
            { statusKey: 'alarm', from: false, to: true },
          ]
          role.locationIds = ['location:front-room']
          role.interactions = []
          role.everyPlayerTurns = 1
          role.opportunities = 1
        },
        { autonomyOpportunities: 1, autonomyNpcCalls: 4, maximumCallsPerCharacter: 1 },
        { serialScheduling },
      )
      const state = await f.runtime.submit('我们一起听。')
      expect(state.error).toBe(false)
      expect(
        f.events().some(row => row.eventType === 'status.updated' && JSON.stringify(row.data).includes('"value":true')),
      ).toBe(true)
      const asked = f.requests.filter(request => actor(request) === 'character:companion')
      expect(asked, 'first ordinary response should consume only an already nominated opportunity').toHaveLength(
        nominated ? 1 : 2,
      )
    }
  },
  60000,
)

it('reuses exact autonomy action metadata only on a matching committed prefix', async () => {
  const prepare = (_role: WorldJsonObject, pack: string) => {
    dayToEvening(pack, true)
    const path = join(pack, 'scripts/status.js')
    writeFileSync(
      path,
      readFileSync(path, 'utf8') +
        `
      statusScript.definition.operations.push({ ...statusScript.definition.operations[0], id:'set-other', label:'另一个操作' })
    `,
    )
  }
  const f = await fixture(prepare)
  const compiled = await compileWorldPackSource(f.pack, [])
  const policy = (definitionId?: string) =>
    parseAutonomy(
      {
        characters: [
          {
            characterId: 'character:friend',
            triggers: [{ actionType: 'interact', ...(definitionId ? { definitionId } : {}) }],
            opportunities: 1,
            everyPlayerTurns: 2,
            interactions: [],
            locationIds: ['location:back-room'],
          },
        ],
      },
      compiled,
      'character:player',
    )
  const exact = policy('status:set-slot'),
    broad = policy()
  const marks = [(await f.runtime.state()).debug.headSeq as number]
  for (let i = 0; i < 4; i++) {
    const state = await f.runtime.submit('/status set-slot {}')
    marks.push(state.debug.headSeq as number)
  }
  const store = new WorldStore(join(f.runtime.dataDirectory, 'world.sqlite'))
  try {
    const reads = vi.spyOn(store, 'readRoundAuthority')
    const due = (mode: typeof exact, index: number) =>
      mode
        .due(store, f.runtime.address, 'character:player', marks[index - 1]!, marks[index]!)
        .map(role => role.characterId)
    expect(due(broad, 4)).toEqual(['character:friend'])
    expect(reads).not.toHaveBeenCalled()
    expect(due(exact, 3)).toEqual([])
    reads.mockClear()
    expect(due(exact, 4)).toEqual(['character:friend'])
    expect(reads.mock.calls.length).toBeLessThanOrEqual(1)
    reads.mockClear()
    expect(due(exact, 4)).toEqual(['character:friend'])
    expect(reads).not.toHaveBeenCalled()
    expect(due(exact, 1)).toEqual([])
    expect(due(exact, 2)).toEqual(['character:friend'])
    // Same compiled pack, address and height, but the second interaction on the alternate history is different.
    const other = await fixture(prepare)
    const first = await other.runtime.submit('/status set-slot {}')
    const second = await other.runtime.submit('/status set-other {}')
    const alternate = new WorldStore(join(other.runtime.dataDirectory, 'world.sqlite'))
    try {
      expect(other.runtime.address).toEqual(f.runtime.address)
      expect(second.debug.headSeq).toBe(marks[2])
      expect(
        exact.due(
          alternate,
          other.runtime.address,
          'character:player',
          Number(first.debug.headSeq),
          Number(second.debug.headSeq),
        ),
      ).toEqual([])
      expect(due(exact, 2)).toEqual(['character:friend'])
    } finally {
      alternate.close()
    }
  } finally {
    store.close()
  }
}, 60_000)

it('keeps exact definitions local to the mounted store when equal event prefixes have distinct adjudications', async () => {
  const f = await fixture()
  const { address, dataDirectory } = f.runtime
  const config = {
    characters: [
      {
        characterId: 'character:friend',
        triggers: [{ actionType: 'interact', definitionId: 'status:take' }],
        opportunities: 1,
        everyPlayerTurns: 1,
        interactions: [],
        locationIds: ['location:back-room'],
      },
    ],
  }
  const policy = parseAutonomy(config, await compileWorldPackSource(f.pack, []), 'character:player')
  await f.runtime.close()
  const seed = join(dataDirectory, 'world.sqlite')
  const candidate = join(dataDirectory, 'sibling.sqlite')
  cpSync(seed, candidate)
  const run = async (path: string, operation: string) => {
    const store = new WorldStore(path),
      leases = new WriterLeaseService(path)
    try {
      const before = store.head(address)
      const actorId = 'character:player',
        owner = 'local:operation'
      // Round authority is stored separately. The action summary in the event log does not name the definition.
      await executeWorldRound({ store, leases, address, owner, actorId }, () => ({
        events: [
          {
            eventType: 'action.resolved',
            eventVersion: 1,
            data: {
              actorId,
              actionId: owner + ':action',
              sourceRole: 'player',
              actionType: 'interact',
              accepted: true,
            },
          },
        ],
        authority: { actorId, status: 'accepted', request: { operation, parameters: {} } },
      }))
      const head = store.head(address)
      const due = policy.due(store, address, actorId, before.headSeq, head.headSeq).map(role => role.characterId)
      return { head, due }
    } finally {
      leases.close()
      store.close()
    }
  }
  const a = await run(seed, 'take')
  const b = await run(candidate, 'drop')
  expect(b.head).toEqual(a.head)
  expect(a.due).toEqual(['character:friend'])
  expect(b.due).toEqual([])
})

it('shares one autonomous call budget between player-action and late status triggers', async () => {
  const f = await fixture(
    (role, pack) => {
      role.triggers = [
        { actionType: 'interact', definitionId: 'status:set-slot' },
        { statusKey: 'slot', to: '傍晚' },
      ]
      role.opportunities = 2
      dayToEvening(pack)
    },
    { autonomyOpportunities: 2, autonomyNpcCalls: 2 },
  )
  await f.runtime.submit('/status set-slot {}')
  const remote = f.requests.filter(input => actor(input) === 'character:friend')
  expect(remote).toHaveLength(1)
  expect(
    f.events().some(event => event.eventType === 'status.updated' && JSON.stringify(event.data).includes('傍晚')),
  ).toBe(true)
})

it('lets a round pass on wait: the round is recorded, every autonomous role gets its turn, nothing is said', async () => {
  const f = await fixture(role => {
    // Waiting is the player's turn whatever the triggers say.
    role.triggers = [{ actionType: 'interact', definitionId: 'status:take' }]
  })
  f.setDecision(input => (context(input).autonomy ? publish('我先去后屋看看。') : { decision: 'abstain' }))
  const before = await f.runtime.state()
  expect(before.canWait).toBe(true)
  expect(projectPlayerView(before).actions.find(option => option.id === 'wait')?.action).toEqual(WAIT_ACTION)
  const state = await f.runtime.perform(WAIT_ACTION)
  const expectTurn = (snapshot: typeof state, round: number, playerLines: number) => {
    expect(snapshot.error).toBe(false)
    const events = f.events()
    const markers = events.filter(e => e.eventType === 'player-turn.recorded')
    expect(markers.map(e => e.data)).toEqual([{ round: 1, pause: true }])
    expect(
      events.filter(e => e.eventType === 'status.updated' && object(object(e.data).source).kind === 'round'),
    ).toEqual([])
    expect(playerRoundNumber(events, events.at(-1)!.seq, false)).toEqual({ round, turnCommits: 0 })
    expect(
      events.filter(e => e.eventType === 'character.speak' && object(e.data).characterId === 'character:player'),
    ).toHaveLength(playerLines)
    expect(snapshot.transcript.filter(line => line.pause)).toEqual([
      expect.objectContaining({ seq: markers[0]!.seq, text: '', player: true, pause: true }),
    ])
  }
  expectTurn(state, 1, 0)
  const calls = autonomous(f.requests)
  expect(calls).toHaveLength(1)
  expect(context(calls[0]!).stimulus).toEqual([])
  expect(projectPlayerView(state).history.find(line => line.pause)).toMatchObject({ pause: true, text: '' })
  // The next spoken round counts after the wait, and regenerating the wait replays it as a wait.
  f.requests.length = 0
  const replay = await f.runtime.regenerate(state.tailRound!.id!, randomUUID())
  expectTurn(replay, 1, 0)
  expect(replay.tailRound?.candidateIds).toHaveLength(2)
  expect(autonomous(f.requests)).toHaveLength(1)
  const next = await f.runtime.submit('随便聊聊')
  expectTurn(next, 2, 1)
}, 60_000)

it('gives the declared expressions to that character alone and carries its pick to the transcript', async () => {
  const f = await fixture(undefined, {}, { stageExpressions: { 'character:companion': ['smile', 'shy'] } })
  f.setDecision(input =>
    actor(input) === 'character:companion'
      ? { decision: 'publish', segments: [{ type: 'speech', text: '早上好。', expression: 'shy' }] }
      : { decision: 'abstain' },
  )
  const state = await f.runtime.submit('早上好。')
  const companion = f.requests.find(input => actor(input) === 'character:companion')!
  expect(context(companion).expressions).toEqual(['smile', 'shy'])
  expect(
    f.requests
      .filter(input => actor(input) !== 'character:companion')
      .every(input => context(input).expressions === undefined),
  ).toBe(true)
  expect(state.transcript.find(line => line.text === '早上好。' && !line.player)?.segments).toEqual([
    { type: 'speech', text: '早上好。', expression: 'shy' },
  ])
})

it('merges a present role ordinary response into its autonomous opportunity and caps author requests', async () => {
  const f = await fixture(role => {
    role.opportunities = 5
  })
  f.setDecision(input =>
    context(input).autonomy && !input.continuation ? move('location:front-room') : { decision: 'abstain' },
  )
  await f.runtime.submit('先准备一下')
  f.requests.length = 0
  f.setDecision(() => ({ decision: 'abstain' }))
  await f.runtime.submit('现在同场交谈')
  expect(f.requests.filter(input => actor(input) === 'character:friend')).toHaveLength(1)
  expect(autonomous(f.requests)).toHaveLength(1)
}, 60_000)

it.each(['location', 'interaction', 'target'])(
  'enforces the autonomous %s restriction even for a direct model proposal',
  async restriction => {
    const f = await fixture(role => {
      if (restriction === 'location') role.locationIds = ['location:back-room']
      if (restriction === 'target') {
        role.interactions = ['status:take']
        role.targetIds = ['character:companion']
      }
    })
    f.setDecision(input =>
      !context(input).autonomy
        ? { decision: 'abstain' }
        : input.continuation
          ? publish('这次没有执行。')
          : restriction === 'location'
            ? move('location:front-room')
            : take(),
    )
    const state = await f.runtime.submit('请继续做你自己的事')
    if (restriction === 'location') {
      expect(state.error).toBe(false)
      expect(autonomous(f.requests)[1]!.result).toMatchObject({ status: 'rejected' })
    } else {
      // No legal interact branch exists: strict format validation now stops this proposal before execution.
      expect(state.error).toBe(true)
      expect(autonomous(f.requests)).toHaveLength(2)
      expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2 })
      expect(
        f
          .events()
          .filter(event => event.eventType === 'action.resolved' && object(event.data).actorId === 'character:friend'),
      ).toHaveLength(0)
    }
    // Keep independently checking execution authority, even when the model boundary rejects first.
    const compiled = await compileWorldPackSource(f.pack, [])
    const policy = loadAutonomy(f.pack, compiled, 'character:player')!
    const base = createCoreRulebookRegistry({ interactionPackages: [] })
    const rules = policy
      .rulebooks(base.resolve('builtin:speak-move', 2, 'test', f.runtime.address))
      .resolve('builtin:speak-move', 2, 'test', f.runtime.address)
    const store = new WorldStore(join(f.runtime.dataDirectory, 'world.sqlite'))
    try {
      const proposal = restriction === 'location' ? move('location:front-room') : take()
      expect(
        rules.resolve({
          manifest: store.readManifest(f.runtime.address)!.manifest as CompiledWorldManifest,
          events: store.readEvents(f.runtime.address),
          characterId: 'character:friend',
          action: { actionType: proposal.actionType, actionVersion: 1, parameters: proposal.parameters },
        }),
      ).toMatchObject({ status: 'rejected', events: [] })
    } finally {
      store.close()
    }
    expect(currentLocation(f.events(), 'character:friend')).toBe('location:back-room')
    expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe(null)
    expect(JSON.stringify(context(autonomous(f.requests)[0]!).affordances)).not.toContain(
      restriction === 'location' ? 'location:front-room' : 'status',
    )
  },
  60_000,
)

it('with two calls still reserves the result-aware continuation', async () => {
  const f = await fixture(undefined, { autonomyNpcCalls: 2 })
  f.setDecision(input =>
    !context(input).autonomy
      ? { decision: 'abstain' }
      : input.continuation
        ? publish('行动结果已确认。')
        : move('location:front-room'),
  )
  const state = await f.runtime.submit('继续安排')
  expect(state.error).toBe(false)
  expect(autonomous(f.requests)).toHaveLength(2)
  expect(autonomous(f.requests)[1]!.result).toMatchObject({ status: 'accepted' })
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2 })
}, 60_000)

it('nominates the ending operation exactly once when its transaction also starts a successor', async () => {
  const f = await fixture((role, pack) => {
    role.triggers = [{ activityKey: 'source', operation: 'quit' }]
    role.everyPlayerTurns = 1
    role.opportunities = 1
    const script = readFileSync(packFixture('launcher-demo', 'scripts/activity.js'), 'utf8').replace(
      '1 + Math.floor(Math.random() * 100)',
      '73',
    )
    mkdirSync(join(pack, 'scripts/activities'), { recursive: true })
    const manifestPath = join(pack, 'worldpack.source.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const key of ['source', 'target']) {
      const file = 'scripts/activities/' + key + '.js'
      manifest.assetFiles.push(file)
      writeFileSync(
        join(pack, file),
        script +
          (key === 'source'
            ? "\nactivityScript.definition.handoff={phase:'playing',finish:'quit',target:'target',label:'进入下一场'};"
            : ''),
      )
    }
    writeFileSync(manifestPath, JSON.stringify(manifest))
  })
  const start = await f.runtime.activityAction({
    activityKey: 'source',
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: randomUUID(),
  })
  expect(autonomous(f.requests)).toHaveLength(0)
  const enter = {
    activityKey: 'source',
    activityId: String(start.activity!.id),
    revision: Number(start.activity!.revision),
    operation: 'host:handoff',
    parameters: {},
    requestId: randomUUID(),
  }
  const state = await f.runtime.activityAction(enter)
  expect(state.activity?.activityKey).toBe('target')
  const transitions = f
    .events()
    .filter(e => e.eventType === 'activity.updated')
    .slice(-2)
  expect(transitions.map(e => object(e.data).operation)).toEqual(['quit', 'start'])
  expect(new Set(transitions.map(e => e.transactionId)).size).toBe(1)
  expect(autonomous(f.requests).map(actor)).toEqual(['character:friend'])
  await f.runtime.activityAction(enter)
  expect(autonomous(f.requests).map(actor)).toEqual(['character:friend'])
}, 60000)

it('counts declared activity operations across starts without waking the role on management actions', async () => {
  const f = await fixture((role, pack) => {
    role.triggers = [{ activityKey: 'default', operation: 'quit' }]
    role.everyPlayerTurns = 2
    mkdirSync(join(pack, 'scripts'), { recursive: true })
    writeFileSync(
      join(pack, 'scripts/activity.js'),
      readFileSync(packFixture('ai-girls-awaken-v10', 'scripts/activity.js'), 'utf8').replaceAll(
        'character:gpt',
        'character:companion',
      ),
    )
    const manifest = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8'))
    manifest.assetFiles.push('scripts/activity.js')
    writeFileSync(join(pack, 'worldpack.source.json'), JSON.stringify(manifest))
  })
  for (let index = 0; index < 2; index++) {
    const start = await f.runtime.activityAction({
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: randomUUID(),
    })
    expect(autonomous(f.requests)).toHaveLength(0)
    await f.runtime.activityAction({
      activityId: String(start.activity!.id),
      revision: Number(start.activity!.revision),
      operation: 'quit',
      parameters: {},
      requestId: randomUUID(),
    })
    expect(autonomous(f.requests)).toHaveLength(index)
  }
}, 60_000)

it('can disable autonomous waking without disabling normal responses', async () => {
  const f = await fixture(undefined, { autonomyOpportunities: 0 })
  await f.runtime.submit('普通交流')
  expect(autonomous(f.requests)).toHaveLength(0)
  expect(f.requests.some(input => actor(input) === 'character:companion')).toBe(true)
  expect(f.requests.some(input => actor(input) === 'character:friend')).toBe(false)
}, 60_000)

it('keeps autonomous opportunity independent when an ordinary observer provider fails', async () => {
  const f = await fixture()
  f.setDecision(input => {
    if (!context(input).autonomy) throw new Error('ordinary provider unavailable')
    return { decision: 'abstain' }
  })
  const state = await f.runtime.submit('继续安排自己的事')
  expect(state.error).toBe(true)
  expect(autonomous(f.requests)).toHaveLength(1)
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 1 })
}, 60_000)

const privateGreeting = '/act speak {"text":"前室私语青岚","scope":"private","addresseeIds":["character:companion"]}'
const independentSettings = { maximumNpcCalls: 2, autonomyNpcCalls: 2, autonomyReactionWaves: 0 }

function backRoomKey(role: Record<string, unknown>, pack: string) {
  role.interactions = ['status:take']
  role.targetIds = ['entity:brass-key']
  const entities = JSON.parse(readFileSync(join(pack, 'entities.json'), 'utf8'))
  entities.entities[0].locationId = 'location:back-room'
  writeFileSync(join(pack, 'entities.json'), JSON.stringify(entities))
}

function keepCompanionInFront(config: { characters: WorldJsonObject[] }) {
  // The companion is free to reply or stay silent but cannot enter the back room.
  config.characters.push({
    ...config.characters[0],
    characterId: 'character:companion',
    locationIds: ['location:front-room'],
    triggers: [{ actionType: 'move' }],
  })
}

it('settles an independent local transfer before a slow foreground reply and preserves it across interruption', async () => {
  const f = await fixture((role, pack, config) => {
    keepCompanionInFront(config)
    backRoomKey(role, pack)
  }, independentSettings)
  const front = deferred(),
    release = deferred()
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') return input.continuation ? { decision: 'abstain' } : take()
    front.resolve()
    await release.promise
    return publish('被打断的前室回应')
  })
  const first = f.runtime.submit(privateGreeting)
  await front.promise
  await vi.waitFor(
    () => {
      expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
      expect(f.requests.filter(input => actor(input) === 'character:friend')).toHaveLength(2)
    },
    { timeout: 2500 },
  )
  expect(JSON.stringify(f.requests.filter(input => actor(input) === 'character:friend'))).not.toContain('青岚')
  f.setDecision(() => ({ decision: 'abstain' }))
  const next = await f.runtime.submit('我换个问题。')
  release.resolve()
  const interrupted = await first
  expect(interrupted.error).toBe(false)
  expect(interrupted.notice).not.toMatch(/失败|超时/)
  expect(next.error).toBe(false)
  expect(JSON.stringify(f.events())).not.toContain('被打断的前室回应')
  expect(f.events().filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
}, 60000)

it('returns a transfer with an extra author effect to its original order without any partial writes', async () => {
  const f = await fixture((role, pack, config) => {
    keepCompanionInFront(config)
    backRoomKey(role, pack)
    const script = join(pack, 'scripts/status.js')
    const source = readFileSync(script, 'utf8')
    writeFileSync(script, source.replace('entityId: targetId, to', "entityId: targetId, kind: 'marked-key', to"))
  }, independentSettings)
  const release = deferred()
  f.setDecision(async input => {
    if (actor(input) === 'character:friend') return input.continuation ? { decision: 'abstain' } : take()
    await release.promise
    return publish('前室先答复')
  })
  const pending = f.runtime.submit(privateGreeting)
  try {
    await vi.waitFor(async () => expect((await f.runtime.state()).debug.providerCalls).toBeGreaterThan(0), {
      timeout: 3000,
    })
    expect(currentEntityState(f.events(), 'entity:brass-key')).toMatchObject({ holderId: null, kind: 'key' })
    expect(
      f
        .events()
        .filter(e => e.eventType === 'status.updated')
        .map(e => object(object(e.data).source).kind),
    ).toEqual(['initial'])
  } finally {
    release.resolve()
    await pending
  }
  const events = f.events()
  const speech = events.find(
    e => e.eventType === 'character.speak' && object(e.data).characterId === 'character:companion',
  )
  const marking = events.filter(e => e.eventType === 'entity.upsert' && object(e.data).kind === 'marked-key')
  const transfers = events.filter(e => e.eventType === 'entity.transferred')
  const operations = events.filter(
    e => e.eventType === 'status.updated' && object(object(e.data).source).kind === 'operation',
  )
  expect(speech).toBeDefined()
  expect(marking).toHaveLength(1)
  expect(transfers).toHaveLength(1)
  expect(operations).toHaveLength(1)
  expect(operations[0]!.transactionId).toBe(marking[0]!.transactionId)
  expect(marking[0]!.seq).toBeGreaterThan(speech!.seq)
  expect(transfers[0]!.transactionId).toBe(marking[0]!.transactionId)
  expect(currentEntityState(events, 'entity:brass-key')?.holderId).toBe('character:friend')
  expect(f.requests.filter(input => actor(input) === 'character:friend' && !input.continuation)).toHaveLength(1)
}, 60000)

it('keeps one autonomous inference across unrelated inputs even without a new trigger', async () => {
  const f = await fixture((role, pack) => {
    backRoomKey(role, pack)
    role.triggers = [{ actionType: 'speak' }]
    role.everyPlayerTurns = 2
  }, independentSettings)
  const started = deferred(),
    finish = deferred()
  let calls = 0
  f.setDecision(async input => {
    if (!context(input).autonomy || input.continuation) return { decision: 'abstain' }
    calls++
    started.resolve()
    await finish.promise
    return take()
  })
  await f.runtime.submit('第一次。')
  const first = f.runtime.submit(privateGreeting)
  await started.promise
  const next = f.runtime.submit('再说一句。')
  await vi.waitFor(
    async () => {
      expect((await f.runtime.state()).transcript.some(line => line.player && line.text.includes('再说一句'))).toBe(
        true,
      )
    },
    { timeout: 2500 },
  )
  const interrupted = await first
  finish.resolve()
  const state = await next
  expect(interrupted.error).toBe(false)
  expect(state.error).toBe(false)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
  expect(f.events().filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(calls).toBe(1)
  expect(JSON.stringify(autonomous(f.requests))).not.toMatch(/青岚|再说一句/)
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2 })
}, 60000)

it('preserves one inference across repeated interruptions, merging fresh opportunities', async () => {
  const f = await fixture(backRoomKey, independentSettings)
  const started = deferred(),
    release = deferred()
  f.setDecision(async input => {
    if (!context(input).autonomy || input.continuation) return { decision: 'abstain' }
    started.resolve()
    await release.promise
    return take()
  })
  let previous = f.runtime.submit(privateGreeting)
  await started.promise
  for (const line of ['插话甲', '插话乙', '插话丙']) {
    const next = f.runtime.submit(line)
    await previous
    previous = next
    await vi.waitFor(
      async () => {
        const state = await f.runtime.state()
        expect(state.transcript.some(row => row.player && row.text.includes(line))).toBe(true)
        expect(state.background).toBe(true)
      },
      { timeout: 2500 },
    )
  }
  release.resolve()
  const state = await previous
  expect(state.error).toBe(false)
  expect(autonomous(f.requests).filter(turn => !turn.continuation)).toHaveLength(1)
  expect(autonomous(f.requests).filter(turn => turn.continuation)).toHaveLength(1)
  expect(f.events().filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
  expect(f.events().some(e => e.eventType === 'world.logical-time-advanced')).toBe(false)
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2 })
  expect(state.debug.execution).toMatchObject({ usage: { sends: 2 } })
}, 60000)

it.each([true, false])(
  'rechecks a pending decision when the time of day changes off-scene (known to actor: %s)',
  async known => {
    const f = await fixture((role, pack) => {
      dayToEvening(pack, known)
      role.triggers = [{ actionType: 'speak' }, { actionType: 'interact', definitionId: 'status:set-slot' }]
    }, independentSettings)
    const started = deferred(),
      finish = deferred()
    f.setDecision(async input => {
      if (!context(input).autonomy) return { decision: 'abstain' }
      if (JSON.stringify(context(input).knownStatus).includes('傍晚')) return publish('天色暗了。')
      started.resolve()
      await finish.promise
      return publish('再看一页。')
    })
    const first = f.runtime.submit(privateGreeting)
    await started.promise
    const next = f.runtime.submit('/status set-slot {}')
    try {
      await vi.waitFor(
        () =>
          expect(
            f.events().some(e => e.eventType === 'status.updated' && JSON.stringify(e.data).includes('傍晚')),
          ).toBe(true),
        { timeout: 2500 },
      )
    } finally {
      finish.resolve()
    }
    await first
    expect((await next).error).toBe(false)
    const remote = autonomous(f.requests)
    expect(JSON.stringify(remote)).not.toContain('青岚')
    if (!known) {
      expect(remote).toHaveLength(1)
      expect(JSON.stringify(remote)).not.toMatch(/白天|傍晚/)
      expect(JSON.stringify(f.events())).toContain('再看一页')
      return
    }
    expect(remote).toHaveLength(2)
    expect(JSON.stringify(context(remote[0]!).knownStatus)).toContain('白天')
    expect(JSON.stringify(context(remote[1]!).knownStatus)).toContain('傍晚')
    expect(JSON.stringify(f.events())).toContain('天色暗了')
    expect(JSON.stringify(f.events())).not.toContain('再看一页')
  },
  60000,
)

it.each(['pause', 'save'])(
  'cancels off-scene inference on %s and starts afresh on the next input',
  async boundary => {
    const f = await fixture(backRoomKey, independentSettings)
    const started = deferred(),
      finish = deferred()
    f.setDecision(async input => {
      if (!context(input).autonomy) return { decision: 'abstain' }
      started.resolve()
      await finish.promise
      return take()
    })
    const first = f.runtime.submit(privateGreeting)
    await started.promise
    await vi.waitFor(async () => expect((await f.runtime.state()).background).toBe(true), { timeout: 2500 })
    if (boundary === 'pause') await f.runtime.pause()
    else await f.runtime.saveNode('未取钥匙')
    await first
    finish.resolve()
    if (boundary === 'pause') await f.runtime.resume()
    f.setDecision(() => ({ decision: 'abstain' }))
    const result = await f.runtime.submit('再聊聊。')
    expect(result.error).toBe(false)
    expect(autonomous(f.requests)).toHaveLength(2)
    expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBeNull()
  },
  60000,
)

it('revokes the pending solo decision when the player enters the room, including on regeneration', async () => {
  const f = await fixture(backRoomKey, independentSettings)
  const started = deferred(),
    finish = deferred()
  f.setDecision(async input => {
    if (!context(input).autonomy) return { decision: 'abstain' }
    started.resolve()
    await finish.promise
    return take()
  })
  const first = f.runtime.submit(privateGreeting)
  await started.promise
  f.setDecision(() => ({ decision: 'abstain' }))
  const next = await f.runtime.submit('/act move {"locationId":"location:back-room"}')
  finish.resolve()
  await first
  expect(next.error).toBe(false)
  expect(autonomous(f.requests).length).toBeGreaterThan(1)
  expect(JSON.stringify(context(autonomous(f.requests)[1]!).scene)).toContain('character:player')
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBeNull()
  const replay = await f.runtime.regenerate(next.tailRound!.id!, randomUUID())
  expect(replay.tailRound?.candidateIds).toHaveLength(2)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBeNull()
  expect(JSON.stringify(autonomous(f.requests))).not.toContain('青岚')
}, 60000)

it.each(['character:companion', 'character:friend'])(
  'preserves arrival and witness order when %s is slower',
  async slow => {
    const f = await fixture(undefined, { ...independentSettings, autonomyNpcCalls: 4 })
    const started = deferred(),
      release = deferred()
    f.setDecision(async input => {
      if (input.continuation) return { decision: 'abstain' }
      if (actor(input) === slow) {
        started.resolve()
        await release.promise
      } else await started.promise
      if (!context(input).autonomy) return move('location:back-room')
      const company = JSON.stringify(object(context(input).scene).people).includes('character:companion')
      return publish(company ? '欢迎进来。' : '独处才说的话')
    })
    const pending = f.runtime.submit(privateGreeting)
    try {
      await started.promise
      await vi.waitFor(async () => expect((await f.runtime.state()).debug.providerCalls).toBeGreaterThan(0), {
        timeout: 3000,
      })
    } finally {
      release.resolve()
      await pending
    }
    const facts = f.events()
    expect(currentLocation(facts, 'character:companion')).toBe('location:back-room')
    expect(JSON.stringify(facts)).not.toContain('独处才说的话')
    expect(JSON.stringify(facts)).toContain('欢迎进来')
    expect(autonomous(f.requests).filter(input => !input.continuation)).toHaveLength(2)
    expect(JSON.stringify(autonomous(f.requests))).not.toContain('青岚')
  },
  60000,
)

it('rechecks a returned answer interrupted behind a possible arrival, without another initial send', async () => {
  const f = await fixture((role, pack) => {
    backRoomKey(role, pack)
    role.everyPlayerTurns = 2
  }, independentSettings)
  await f.runtime.submit('第一句。')
  const calls = (await f.runtime.state()).debug.providerCalls
  if (typeof calls !== 'number') throw new TypeError('expected a numeric provider call count')
  const waiting = deferred(),
    finish = deferred()
  f.setDecision(async input => {
    if (context(input).autonomy) return input.continuation ? { decision: 'abstain' } : take()
    waiting.resolve()
    await finish.promise
    return move('location:back-room')
  })
  const first = f.runtime.submit(privateGreeting)
  try {
    await waiting.promise
    await vi.waitFor(async () => expect((await f.runtime.state()).debug.providerCalls).toBeGreaterThan(calls), {
      timeout: 3000,
    })
    expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBeNull()
    f.setDecision(() => ({ decision: 'abstain' }))
    const next = await f.runtime.submit('继续在前室等。')
    expect(next.error).toBe(false)
  } finally {
    finish.resolve()
    await first
  }
  expect(currentLocation(f.events(), 'character:companion')).toBe('location:front-room')
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
  expect(autonomous(f.requests).filter(input => !input.continuation)).toHaveLength(1)
  expect(f.events().filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
}, 60000)

it('publishes a second foreground reaction before a still thinking remote character', async () => {
  const f = await fixture(
    (role, pack) => {
      role.locationIds = ['location:back-room']
      const cast = JSON.parse(readFileSync(join(pack, 'characters.json'), 'utf8'))
      cast.characters.push({
        ...cast.characters[1],
        characterId: 'character:witness',
        displayName: '目击者',
        interactionBindings: [],
      })
      writeFileSync(join(pack, 'characters.json'), JSON.stringify(cast))
      const scenes = JSON.parse(readFileSync(join(pack, 'scenes.json'), 'utf8'))
      scenes.scenes[0].participantIds.push('character:witness')
      writeFileSync(join(pack, 'scenes.json'), JSON.stringify(scenes))
    },
    { ...independentSettings, maximumNpcCalls: 5 },
  )
  const started = deferred(),
    finish = deferred()
  let count = 0
  f.setDecision(async input => {
    if (context(input).autonomy) {
      started.resolve()
      await finish.promise
      return publish('后室私密内容')
    }
    await started.promise
    return ++count <= 2 ? publish('前台第' + count + '句') : { decision: 'abstain' }
  })
  const pending = f.runtime.submit('前室的大家好。')
  try {
    await vi.waitFor(
      async () => {
        const interim = await f.runtime.state()
        expect(interim.transcript.some(row => row.text.includes('前台第2句'))).toBe(true)
      },
      { timeout: 2500 },
    )
  } finally {
    finish.resolve()
    await pending
  }
  expect(JSON.stringify((await f.runtime.state()).transcript)).not.toContain('后室私密内容')
}, 60000)

it.each(['character:companion', 'character:friend'])(
  'keeps dispatch priority for the last shared ticket when %s is slower',
  async slow => {
    const f = await fixture((role, pack) => {
      role.interactions = ['status:claim']
      writeFileSync(
        join(pack, 'scripts/status.js'),
        `
      globalThis.statusScript = {
        definition:{statuses:[{key:'owner',label:'票主',owner:'public',type:'string'}],
          operations:[{id:'claim',label:'领取最后一张票',schema:{type:'object',properties:{},additionalProperties:false}}]},
        initialize: ids => ({public:{owner:'none'},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
        resolve: (truth,id) => truth.public.owner === 'none'
          ? {changes:[{holderId:null,key:'owner',value:id}],reveals:[],description:'已领票',audience:'self'}
          : {rejectReason:'票已领完'}
      }
    `,
      )
    }, independentSettings)
    const started = deferred(),
      fast = deferred(),
      finish = deferred()
    f.setDecision(async input => {
      if (input.continuation) return { decision: 'abstain' }
      const id = actor(input)
      if (id === slow) {
        started.resolve()
        await finish.promise
      } else {
        await started.promise
        fast.resolve()
      }
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          bindingId: 'status',
          targetRef: { kind: 'character', id },
          definitionRef: { id: 'status:claim', version: 1 },
          arguments: {},
        },
      }
    })
    const pending = f.runtime.submit(privateGreeting)
    await fast.promise
    if (slow === 'character:friend')
      await vi.waitFor(() =>
        expect(
          f.events().some(e => e.eventType === 'action.resolved' && object(e.data).actorId === 'character:companion'),
        ).toBe(true),
      )
    finish.resolve()
    const result = await pending
    expect(result.error).toBe(false)
    const claims = f
      .events()
      .filter(e => e.eventType === 'action.resolved' && object(e.data).actionType === 'interact')
      .map(e => object(e.data))
    expect(claims).toMatchObject([
      { actorId: 'character:companion', accepted: true },
      { actorId: 'character:friend', accepted: false },
    ])
    expect(autonomous(f.requests).some(input => object(input.result ?? {}).status === 'rejected')).toBe(true)
  },
  60000,
)

it('shares dynamic slots with a foreground response, isolates private stimuli, and charges perform/continuation only to autonomy', async () => {
  const f = await fixture(
    (role, pack) => {
      role.interactions = ['status:take']
      role.targetIds = ['entity:brass-key']
      const entities = JSON.parse(readFileSync(join(pack, 'entities.json'), 'utf8'))
      entities.entities[0].locationId = 'location:back-room'
      writeFileSync(join(pack, 'entities.json'), JSON.stringify(entities))
    },
    { maximumNpcCalls: 2, autonomyNpcCalls: 2, autonomyReactionWaves: 0 },
  )
  const foreground = deferred(),
    autonomousStarted = deferred(),
    autonomousContinuation = deferred(),
    releaseForeground = deferred(),
    releaseAutonomous = deferred()
  f.setDecision(async input => {
    if (!context(input).autonomy) {
      foreground.resolve()
      await releaseForeground.promise
      return publish('前台回复已经提交')
    }
    if (input.continuation) {
      autonomousContinuation.resolve()
      await releaseAutonomous.promise
      return { decision: 'abstain' }
    }
    autonomousStarted.resolve()
    return take()
  })
  const pending = f.runtime.submit(
    '/act speak {"text":"私语暗号霜叶","scope":"private","addresseeIds":["character:companion"]}',
  )
  // Both calls must start together. The later controlled action cannot commit ahead of the
  // foreground decision, so its result-aware continuation is only possible after that reply.
  await Promise.all([foreground.promise, autonomousStarted.promise])
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).not.toBe('character:friend')
  releaseForeground.resolve()
  await autonomousContinuation.promise
  const commits = f.events().filter(event => event.eventType === 'action.resolved')
  expect(commits.slice(-2).map(event => object(event.data).actorId)).toEqual([
    'character:companion',
    'character:friend',
  ])
  await vi.waitFor(async () => {
    const state = await f.runtime.state()
    expect(state.canInterrupt).toBe(true)
    expect(state.transcript.some(line => line.text.includes('前台回复已经提交'))).toBe(true)
  })
  expect(autonomous(f.requests)).toHaveLength(2)
  expect(JSON.stringify(autonomous(f.requests))).not.toContain('私语暗号霜叶')
  expect(context(autonomous(f.requests)[0]!).stimulus).toEqual([])
  releaseAutonomous.resolve()
  const state = await pending
  expect(state.error).toBe(false)
  expect(state.debug.activationCycle).toMatchObject({ calls: 1 })
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2, reactionCalls: 0, terminalReason: 'quiescent' })
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
}, 60000)

it('serializes co-located ordinary and autonomous roles while keeping each autonomous opportunity single-flight', async () => {
  const f = await fixture(
    (role, pack) => {
      role.opportunities = 2
      const characters = JSON.parse(readFileSync(join(pack, 'characters.json'), 'utf8'))
      characters.characters.find(
        (entry: { characterId: string }) => entry.characterId === 'character:friend',
      ).initialLocationId = 'location:front-room'
      writeFileSync(join(pack, 'characters.json'), JSON.stringify(characters))
      const scenes = JSON.parse(readFileSync(join(pack, 'scenes.json'), 'utf8'))
      scenes.scenes[0].participantIds.push('character:friend')
      scenes.scenes[1].participantIds = []
      scenes.scenes[1].lifecycle = 'created'
      writeFileSync(join(pack, 'scenes.json'), JSON.stringify(scenes))
    },
    { autonomyOpportunities: 2, autonomyNpcCalls: 4, autonomyReactionWaves: 0 },
  )
  let active = 0,
    peak = 0
  f.setDecision(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise(done => setTimeout(done, 20))
    active--
    return { decision: 'abstain' }
  })
  const state = await f.runtime.submit('同场各自安排')
  expect(state.error).toBe(false)
  expect(peak).toBe(1)
  expect(autonomous(f.requests)).toHaveLength(2)
  expect(f.requests.filter(input => actor(input) === 'character:friend')).toHaveLength(2)
  expect(f.requests.filter(input => actor(input) === 'character:companion')).toHaveLength(1)
}, 60000)

it('reserves the shared autonomous budget before dispatching multiple due roles', async () => {
  const f = await fixture(
    (role, _pack, config) => {
      config.characters.push({ ...role, characterId: 'character:companion' })
    },
    { autonomyNpcCalls: 3, autonomyReactionWaves: 0 },
  )
  f.setDecision(input => (input.continuation ? { decision: 'abstain' } : move('location:back-room')))
  const state = await f.runtime.submit('/act speak {"text":"自行安排","scope":"self"}')
  expect(state.error).toBe(false)
  expect(state.debug.autonomy).toMatchObject({ autonomousCalls: 2, terminalReason: 'call_limit' })
  expect(f.requests.map(actor)).toEqual(['character:companion', 'character:companion'])
  expect(currentLocation(f.events(), 'character:companion')).toBe('location:back-room')
}, 60000)

it('replans an autonomous move after an ordinary actor arrives, without duplicating the opportunity or leaking private speech', async () => {
  const f = await fixture(undefined, { autonomyNpcCalls: 4, autonomyReactionWaves: 0 })
  const autonomousStarted = deferred(),
    releaseOldPlan = deferred()
  let plans = 0,
    sawArrival = false
  f.setDecision(async input => {
    if (input.continuation) return { decision: 'abstain' }
    if (!context(input).autonomy) {
      await autonomousStarted.promise
      return move('location:back-room')
    }
    if (++plans === 1) {
      autonomousStarted.resolve()
      await releaseOldPlan.promise
    } else sawArrival = JSON.stringify(object(context(input).scene).people).includes('character:companion')
    return move('location:front-room')
  })
  const pending = f.runtime.submit(
    '/act speak {"text":"私语暗号霜叶","scope":"private","addresseeIds":["character:companion"]}',
  )
  await autonomousStarted.promise
  await vi.waitFor(() => expect(currentLocation(f.events(), 'character:companion')).toBe('location:back-room'))
  releaseOldPlan.resolve()
  const state = await pending
  expect(state.error).toBe(false)
  expect(plans).toBe(2)
  expect(sawArrival).toBe(true)
  expect(JSON.stringify(autonomous(f.requests))).not.toContain('私语暗号霜叶')
  expect(state.debug.autonomy).toMatchObject({
    autonomousCalls: 3,
  })
  expect(
    f.runtime.creatorInspection().characters.find(character => character.id === 'character:friend')?.processing
      .lastActivation,
  ).toMatchObject({ status: 'abstained' })
  const moves = f
    .events()
    .filter(event => event.eventType === 'action.resolved' && object(event.data).actionType === 'move')
  expect(moves.map(event => object(event.data).actorId)).toEqual(['character:companion', 'character:friend'])
  expect(currentLocation(f.events(), 'character:friend')).toBe('location:front-room')
}, 60000)

it('cancels both in-flight modes on player interruption and keeps the committed autonomous action', async () => {
  const f = await fixture(
    (role, pack) => {
      // The first foreground decision precedes the autonomous action. A second foreground
      // participant can be in flight alongside its continuation without waiting for a timeout.
      const cast = JSON.parse(readFileSync(join(pack, 'characters.json'), 'utf8'))
      cast.characters.push({
        ...cast.characters[1],
        characterId: 'character:witness',
        displayName: '目击者',
        interactionBindings: [],
      })
      writeFileSync(join(pack, 'characters.json'), JSON.stringify(cast))
      const scenes = JSON.parse(readFileSync(join(pack, 'scenes.json'), 'utf8'))
      scenes.scenes[0].participantIds.push('character:witness')
      writeFileSync(join(pack, 'scenes.json'), JSON.stringify(scenes))
      role.interactions = ['status:take']
      role.targetIds = ['entity:brass-key']
      const entities = JSON.parse(readFileSync(join(pack, 'entities.json'), 'utf8'))
      entities.entities[0].locationId = 'location:back-room'
      writeFileSync(join(pack, 'entities.json'), JSON.stringify(entities))
    },
    { autonomyReactionWaves: 0 },
  )
  let first = true
  const foreground = deferred(),
    autonomousContinuation = deferred(),
    releaseOld = deferred()
  f.setDecision(async input => {
    if (!context(input).autonomy) {
      if (first) {
        first = false
        return { decision: 'abstain' }
      }
      foreground.resolve()
      await releaseOld.promise
      return publish('迟到回复不得提交')
    }
    if (!input.continuation) return take()
    autonomousContinuation.resolve()
    await releaseOld.promise
    return publish('迟到自主续写不得提交')
  })
  const old = f.runtime.submit('开始安排')
  await Promise.all([foreground.promise, autonomousContinuation.promise])
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
  f.setDecision(() => ({ decision: 'abstain' }))
  const state = await f.runtime.submit('/act speak {"text":"我继续自己的笔记。","scope":"self","addresseeIds":[]}')
  releaseOld.resolve()
  await old
  expect(state.error).toBe(false)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:friend')
  const actions = f
    .events()
    .filter(
      event =>
        event.eventType === 'action.resolved' &&
        object(event.data).actorId === 'character:friend' &&
        object(event.data).actionType === 'interact',
    )
  expect(actions).toHaveLength(1)
  expect(JSON.stringify(f.events())).not.toContain('迟到回复不得提交')
  expect(JSON.stringify(f.events())).not.toContain('迟到自主续写不得提交')
}, 60000)

it('retains the staged-autonomy measurement control while ordinary dispatch stays dynamic', async () => {
  const f = await fixture(undefined, {}, { stagedAutonomy: true }),
    foreground = deferred(),
    releaseForeground = deferred()
  f.setDecision(async input => {
    if (!context(input).autonomy) {
      foreground.resolve()
      await releaseForeground.promise
    }
    return { decision: 'abstain' }
  })
  const pending = f.runtime.submit('先处理前台')
  await foreground.promise
  expect(autonomous(f.requests)).toHaveLength(0)
  releaseForeground.resolve()
  await pending
  expect(autonomous(f.requests)).toHaveLength(1)
}, 60000)

it('rejects invalid creator declarations and ignores an unregistered local autonomy file', async () => {
  const packPath = packFixture('character-autonomy')
  const pack = await compileWorldPackSource(packPath, [])
  const value = JSON.parse(readFileSync(join(packPath, 'autonomy.json'), 'utf8'))
  for (const patch of [
    { characterId: 'character:player' },
    { everyPlayerTurns: 0 },
    { locationIds: ['missing'] },
    { interactions: ['missing'] },
    { targetIds: ['missing'] },
    { unknown: 1 },
  ]) {
    expect(() =>
      parseAutonomy({ characters: [{ ...value.characters[0], ...patch }] }, pack, 'character:player'),
    ).toThrow()
  }
  expect(loadAutonomy(packPath, { ...pack, assets: [] }, 'character:player')).toBeUndefined()
})

it.each(['allowed', 'blocked', 'fallback'])(
  'settles L0 after normal L2 opportunities with autonomous permissions: %s',
  async mode => {
    const allowed = mode !== 'blocked'
    const grant = { bindingId: 'status', definitionId: 'status:take', version: 1, entityId: 'entity:thermos' }
    const f = await fixture(
      role => {
        if (!allowed) role.locationIds = ['location:back-room']
        if (mode === 'fallback') role.interactions = ['status:take']
      },
      {},
      { habitExecution: { lowRiskInteractions: [grant] } },
    )
    const { address, dataDirectory } = f.runtime
    const path = join(dataDirectory, 'world.sqlite')
    const store = new WorldStore(path),
      leases = new WriterLeaseService(path)
    const actorId = brandId('character:friend', 'CharacterId')
    try {
      const input = { store, address, leases }
      await executeWorldRound({ ...input, owner: 'evidence' }, () => ({
        events: [
          {
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: { id: 'walk', value: { observerId: actorId, content: { text: 'PRIVATE_WALK' } } },
          },
        ],
        authority: { source: 'test' },
      }))
      await upsertHabit(input, {
        actorId,
        habitId: 'walk',
        version: 1,
        summary: 'PRIVATE_ROUTINE',
        trigger: { period: 1 },
        actionTemplate:
          mode === 'fallback'
            ? {
                kind: 'avoid_place_fallback',
                avoidLocationId: 'location:back-room',
                fallbackLocationId: 'location:front-room',
                interaction: { kind: 'interact', ...grant },
              }
            : { kind: 'move', locationId: 'location:front-room' },
        sourceRefs: [observationSource(store.readEvents(address).at(-2)!)],
      })
      const state = await f.runtime.submit('大家好。')
      expect(state.error, JSON.stringify(state.notice)).toBe(false)
      expect(state.tailRound?.id).toBeTruthy()
      expect(JSON.stringify(state.transcript)).not.toContain('PRIVATE_')
      expect(autonomous(f.requests).length).toBeGreaterThan(0)
      if (mode === 'fallback') expect(currentEntityState(f.events(), grant.entityId)?.holderId).toBe(actorId)
      expect(currentLocation(f.events(), actorId)).toBe(allowed ? 'location:front-room' : 'location:back-room')
      expect(f.events().filter(row => row.eventType === 'character.mind-policy')).toMatchObject([
        { data: { op: 'upsert_habit' } },
        { data: { op: 'habit_result', outcome: allowed ? 'completed' : 'blocked' } },
      ])
      if (mode === 'fallback') {
        const replay = await f.runtime.regenerate(state.tailRound!.id!, randomUUID())
        expect(replay.tailRound?.candidateIds).toHaveLength(2)
        expect(currentEntityState(f.events(), grant.entityId)?.holderId).toBe(actorId)
        expect(f.events().filter(row => row.eventType === 'entity.transferred')).toHaveLength(1)
      }
    } finally {
      leases.close()
      store.close()
    }
  },
)
