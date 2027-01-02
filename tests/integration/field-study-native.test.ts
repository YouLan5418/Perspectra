import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { AutonomyPolicy } from '@perspectra/providers/scheduler'
import { AutonomyRuntime } from '../../apps/host/src/runtime/autonomy-runtime.ts'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { useDecisionInputs } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider, type FakeProviderCall } from '../support/fake-provider.ts'

const cheng = 'character:cheng',
  player = 'character:player',
  search = 'investigation:search'
const toolNames = (call: FakeProviderCall) =>
  (call.body.tools as { function: { name: string } }[]).map(t => t.function.name)
const activityTools = ['express', 'move', 'interact', 'retire_habit', 'recall_observations', 'recall_messages']
const inputFor = useDecisionInputs()
const wireContext = (call: FakeProviderCall) =>
  inputFor(call).context as {
    activity?: unknown
    autonomy?: unknown
    locationId?: string
    actionRules: WorldJsonObject[]
    affordances: { rule?: number; interactions?: WorldJsonObject[]; options?: number[][] }[]
  }
const begin = {
  activityKey: 'field-study',
  operation: 'start',
  parameters: {},
  requestId: 'open',
  activityId: null,
  revision: 0,
}
async function fixture(
  mode: 'ordinary' | 'study' | 'multiple' | 'unassigned' | 'exhausted' | 'legacy_single' | 'batch_single',
  options: {
    inspectMenu?: boolean
    autonomy?: readonly string[]
    rename?: string
    direct?: boolean
    auto?: boolean
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'study-native-')),
    pack = join(root, 'pack'),
    dataDirectory = join(root, 'world')
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  if (options.auto) {
    const script = join(pack, 'scripts/gameplay.cjs')
    writeFileSync(script, readFileSync(script, 'utf8').replace("presentation: 'native'", "presentation: 'auto'"))
  }
  if (options.rename) {
    for (const file of ['worldpack.source.json', 'scripts/gameplay.cjs', 'scripts/activities/field-study.js']) {
      const path = join(pack, file)
      writeFileSync(path, readFileSync(path, 'utf8').replaceAll(search, options.rename))
    }
  }
  if (mode === 'unassigned' || mode === 'exhausted') {
    const path = join(pack, 'worldpack.source.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    if (mode === 'unassigned') delete manifest.operationGrants.characters[cheng]
    else manifest.scripts.gameplay.config.energy = 1
    writeFileSync(path, JSON.stringify(manifest))
  }
  if (options.autonomy) {
    const read = (file: string) => JSON.parse(readFileSync(join(pack, file), 'utf8'))
    const write = (file: string, value: unknown) => writeFileSync(join(pack, file), JSON.stringify(value))
    const manifest = read('worldpack.source.json')
    manifest.plugins['official-autonomy'] = {}
    manifest.assetFiles.push('autonomy.json')
    write('worldpack.source.json', manifest)
    const roster = read('characters.json')
    const scenes = read('scenes.json')
    roster.characters.find((row: WorldJsonObject) => row.characterId === cheng).initialLocationId = 'location:library'
    scenes.scenes.find((row: WorldJsonObject) => row.sceneId === 'scene:start').participantIds = [player]
    scenes.scenes.find((row: WorldJsonObject) => row.sceneId === 'scene:library').participantIds = [cheng]
    write('characters.json', roster)
    write('scenes.json', scenes)
    write('autonomy.json', {
      characters: [
        {
          characterId: cheng,
          triggers: [{ actionType: 'speak' }],
          everyPlayerTurns: 1,
          opportunities: 1,
          interactions: options.autonomy,
          locationIds: ['location:library'],
          waitForDecision: true,
        },
      ],
    })
  }
  let selected = 0
  const stub = await startFakeProvider('openai', call => {
    const names = toolNames(call)
    const context = wireContext(call)
    const rule = context.actionRules?.findIndex(row => row.definition === (options.rename ?? search)) + 1
    const choice = context.affordances.find(entry => entry.rule === rule)?.options?.[0]?.[0]
    if (names.includes('submit_actions')) {
      if (!selected && context.activity && mode === 'batch_single' && choice) {
        selected++
        return { tool: { ops: [{ kind: 'world_action', actionType: 'interact', parameters: { choice } }] } }
      }
      if (!selected && context.activity && mode === 'legacy_single') {
        const option = context.affordances
          .flatMap((row: { interactions?: WorldJsonObject[] }) => row.interactions ?? [])
          .find((row: WorldJsonObject) => (row.definitionRef as WorldJsonObject).id === search)
        if (option) {
          const { targetRef, bindingId, definitionRef, arguments: args } = option
          selected++
          const action = {
            actionType: 'interact',
            parameters: { targetRef, bindingId, definitionRef, arguments: args },
          }
          return { tool: { decision: 'perform', ...action } }
        }
      }
      return { tool: mode === 'batch_single' ? { abstain: true } : { decision: 'abstain' } }
    }
    if (options.inspectMenu || selected >= (mode === 'exhausted' ? 2 : 1) || !choice) return { text: 'abstain' }
    selected++
    const operation = { name: options.auto ? 'interact' : 'search_room', args: options.direct ? {} : { choice } }
    return { calls: mode === 'multiple' ? [operation, operation] : [operation] }
  })
  onTestFinished(stub.close)
  const base = fakeModels(stub.endpoint).default
  const toolProtocolMode = mode === 'legacy_single' || mode === 'batch_single' ? mode : 'native_multi'
  const runtime = await WorldHostRuntime.create({
    packPath: pack,
    dataDirectory,
    timeoutMs: 5000,
    serialScheduling: true,
    models: { default: { ...base, decision: { ...base.decision, toolProtocolMode } }, characters: {} },
  })
  onTestFinished(() => runtime.close())
  const events = () => {
    const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return { runtime, events, dataDirectory, calls: stub.calls, selected: () => selected }
}
it('accepts search_room({}) for the only authorized room and commits its effect exactly once', async () => {
  const { runtime, events, selected } = await fixture('study', { direct: true })
  const before = events().length
  await runtime.submit('澄，看看门廊里的线索。', 'say')
  expect(selected()).toBe(1)
  expect(
    events()
      .slice(before)
      .filter(event => event.eventType === 'status.updated'),
  ).toHaveLength(1)
})

it.each(['exhausted', 'unassigned'] as const)(
  'lets the player reclaim the book without a second settlement when Cheng is %s',
  async mode => {
    const { runtime, events, calls } = await fixture(mode)
    const start = await runtime.activityAction(begin)
    const reclaim = (state: typeof start) => projectPlayerView(state).actions.find(row => row.label === '收回勘查簿')
    const pass = (revision: number) =>
      runtime.activityAction({
        ...begin,
        operation: 'pass-book',
        activityId: String(start.activity!.id),
        revision,
        requestId: 'pass-' + revision,
      })
    expect(reclaim(start)).toBeUndefined()
    const first = await pass(Number(start.activity!.revision))
    const records = mode === 'exhausted' ? 1 : 0
    if (records) {
      expect(first.activity).toMatchObject({ game: { turn: player, public: { records } } })
      expect(reclaim(first)).toBeUndefined()
    }
    const waiting = records ? await pass(Number(first.activity!.revision)) : first
    expect(waiting.activity).toMatchObject({ game: { active: true, turn: cheng, public: { records } } })
    if (records)
      expect(events()).toContainEqual(
        expect.objectContaining({
          eventType: 'action.resolved',
          data: expect.objectContaining({
            actorId: cheng,
            accepted: false,
            rejection: expect.objectContaining({ code: 'INSUFFICIENT_ENERGY' }),
          }),
        }),
      )
    expect(JSON.stringify(calls.map(call => call.body))).not.toContain('activity:reclaim-book')
    const take = reclaim(waiting)
    expect(take?.kind).toBe('activity')
    const at = events().length
    const callsBefore = calls.length
    const recovered = await runtime.perform(take!.action, undefined, 'take-back')
    expect(recovered.activity).toMatchObject({
      revision: Number(waiting.activity!.revision) + 1,
      game: { active: true, turn: player, round: records + 1, public: { records } },
    })
    expect(reclaim(recovered)).toBeUndefined()
    expect(projectPlayerView(recovered).history.at(-1)).toMatchObject({
      speaker: '活动结果',
      sceneNotice: true,
      text: '你收回了勘查簿。',
    })
    expect(projectPlayerView(recovered).actions.map(row => row.label)).toEqual(
      expect.arrayContaining(['搜查房间', '合上勘查簿']),
    )
    const committed = events()
    const delta = committed.slice(at)
    expect(delta.filter(e => e.eventType === 'status.updated')).toHaveLength(0)
    expect(delta.filter(e => e.eventType === 'activity.updated')).toMatchObject([
      { data: { operation: 'reclaim-book' } },
    ])
    await runtime.perform(take!.action, undefined, 'take-back')
    await expect(runtime.perform(take!.action, undefined, 'stale-take-back')).rejects.toThrow()
    expect(calls).toHaveLength(callsBefore)
    expect(events()).toEqual(committed)
  },
  30000,
)

it.each(['ordinary', 'bound', 'inspect'] as const)(
  'preserves a world operation with an activity namespace during %s',
  async path => {
    const ref = { id: 'activity:inspect', version: 1 }
    const { runtime, events, calls } = await fixture('study', {
      rename: ref.id,
      inspectMenu: path === 'inspect',
      auto: path !== 'ordinary',
    })
    const view = (characterId: string) => runtime.creatorInspection({ characterId }).character!.operationProjection!
    expect(view(player).candidates?.operations).toContainEqual(ref)
    runtime.requestInspection(true)
    const start = path === 'ordinary' ? undefined : await runtime.activityAction(begin)
    const before = events().length
    const current = view(player).candidates?.operations
    if (start)
      await runtime.activityAction({
        ...begin,
        operation: 'pass-book',
        activityId: String(start.activity!.id),
        revision: Number(start.activity!.revision),
        requestId: 'pass',
      })
    else await runtime.submit('澄，看看门廊里的线索。', 'say')
    expect(calls.some(c => toolNames(c).includes('search_room'))).toBe(path === 'ordinary')
    if (start) expect(toolNames(calls[0]!)).toEqual(activityTools)
    const delta = events().slice(before)
    const effects = delta.filter(e => e.eventType === 'status.updated')
    const receipts = delta.filter(
      e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'record',
    )
    if (path === 'inspect') {
      expect(effects).toHaveLength(0)
      const data = view(cheng)
      expect.soft(current).toContainEqual(ref)
      expect.soft(data.candidates?.operations).toContainEqual(ref)
      expect(data.confirmedTools?.tools).toContainEqual({ name: 'interact', operations: [ref] })
    } else {
      expect(effects).toHaveLength(1)
      expect(receipts).toHaveLength(Number(path === 'bound'))
      if (path === 'bound') {
        expect(receipts[0]!.transactionId).toBe(effects[0]!.transactionId)
        expect(receipts[0]!.data).toMatchObject({ operationRef: ref })
      }
    }
  },
  30000,
)

it('keeps a real activity control separate from a bound operation with the same short id', async () => {
  const id = 'activity:leave'
  const { runtime, events, dataDirectory } = await fixture('study', { rename: id, inspectMenu: true })
  const started = await runtime.activityAction(begin)
  const options = projectPlayerView(started).actions.filter(
    action => (action.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === id,
  )
  expect(options.map(row => row.kind).sort()).toEqual(['activity', 'interact'])
  const operations = runtime.creatorInspection({ characterId: player }).character!.operationProjection!.candidates!
    .operations
  expect(operations).toContainEqual({ id, version: 1 })
  expect(operations).toContainEqual({ id: 'activity:field-study:leave', version: 1 })
  const before = events().length
  await runtime.perform(options.find(row => row.kind === 'activity')!.action, undefined, 'leave-local')
  const delta = events().slice(before)
  expect(delta.filter(e => e.eventType === 'status.updated')).toEqual([])
  expect(delta.filter(e => e.eventType === 'activity.updated').map(e => (e.data as WorldJsonObject).operation)).toEqual(
    ['leave'],
  )
  expect((await runtime.state()).activity).toMatchObject({ game: { active: false, public: { records: 0 } } })
  const local = 'activity:field-study:leave'
  const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
  try {
    const due = (definitionId: string) => {
      const config = {
        characters: [
          {
            characterId: cheng,
            everyPlayerTurns: 1,
            opportunities: 1,
            locationIds: ['location:start'],
            interactions: [],
            triggers: [{ actionType: 'interact', definitionId }],
          },
        ],
      }
      const source = {
        config,
        characterIds: [player, cheng],
        locationIds: ['location:start'],
        targetIds: [],
        definitionIds: [id, local],
      }
      const scheduler = new AutonomyRuntime(AutonomyPolicy.parse(config, source, player), source, player)
      return scheduler.due(store, runtime.address, player, before, delta.at(-1)!.seq).map(role => role.characterId)
    }
    expect(due(local)).toEqual([cheng])
    expect(due(id)).toEqual([])
  } finally {
    store.close()
  }
}, 30000)

it.each(['allowed', 'unassigned', 'out-of-scope'] as const)(
  'projects an off-scene autonomous search only through the intersection of permissions in %s',
  async access => {
    const { runtime, calls, events, selected } = await fixture(access === 'unassigned' ? 'unassigned' : 'ordinary', {
      autonomy: access === 'out-of-scope' ? [] : [search],
    })
    const offset = events().length
    const turn = await runtime.submit('门廊里的暗号是青樱。', 'porch')
    expect(turn.error).toBe(false)
    expect(Number((turn.debug.autonomy as WorldJsonObject).autonomousCalls)).toBeGreaterThan(0)
    const autonomous = calls.filter(call => wireContext(call)?.autonomy)
    expect(autonomous.length).toBeGreaterThan(0)
    expect(wireContext(autonomous[0]!).locationId).toBe('location:library')
    expect(JSON.stringify(autonomous.map(call => call.body))).not.toContain('青樱')
    expect(toolNames(autonomous[0]!).includes('search_room')).toBe(access === 'allowed')
    const expected = Number(access === 'allowed')
    expect(selected()).toBe(expected)
    const after = events()
    const effects = after.slice(offset).filter(e => e.eventType === 'status.updated')
    expect(effects).toHaveLength(expected)
    if (expected)
      expect(effects[0]!.data).toMatchObject({
        changes: [
          { holderId: cheng, key: 'energy', value: 2 },
          { holderId: cheng, key: 'clues', value: ['clue:letter'] },
        ],
      })
    const count = calls.length
    await runtime.submit('门廊里的暗号是青樱。', 'porch')
    expect(calls).toHaveLength(count)
    expect(events()).toEqual(after)
  },
  30000,
)

it.each(['study', 'unassigned'] as const)(
  'separates grants, scoped offers and actual provider tools for an inspected %s actor',
  async mode => {
    const { runtime, calls, events } = await fixture(mode, { inspectMenu: true, auto: true })
    function projection(characterId = cheng) {
      return runtime.creatorInspection({ characterId }).character!.operationProjection!
    }
    const ref = { id: search, version: 1 }
    expect(runtime.creatorInspection()).not.toHaveProperty('character')
    const before = projection()
    expect(before.registered).toContainEqual(
      expect.objectContaining({ ...ref, scope: 'world', access: 'assigned', granted: mode === 'study' }),
    )
    expect(before.candidates).toBeNull()
    expect(before.confirmedTools).toBeNull()
    expect(projection(player).candidates?.operations).toContainEqual(ref)
    runtime.requestInspection(true)
    const start = await runtime.activityAction(begin)
    const catalog = projection(player)
    expect(catalog.candidates?.operations).toContainEqual({ id: 'activity:field-study:leave', version: 1 })
    expect(catalog.candidates?.operations).not.toContainEqual({ id: 'activity:field-study:record', version: 1 })
    const offset = calls.length
    const end = await runtime.activityAction({
      ...begin,
      operation: 'pass-book',
      activityId: String(start.activity!.id),
      revision: Number(start.activity!.revision),
      requestId: 'inspect-turn',
    })
    const count = events().length
    const n = calls.length
    const data = projection()
    expect(data.sealed).toBe(true)
    expect(data.candidates).toMatchObject({ source: 'decision', asOfWorldSeq: expect.any(Number) })
    const wire = data.confirmedTools!
    expect(wire).toMatchObject({
      protocol: 'openai',
      mode: 'native_multi',
      singleDecision: true,
      recordId: expect.any(String),
    })
    expect(wire.tools.map(t => t.name)).toEqual(toolNames(calls.slice(offset).at(-1)!))
    expect(wire.asOfWorldSeq).toBe(data.candidates?.asOfWorldSeq)
    expect(wire.decisionId).toBe(data.candidates?.decisionId)
    expect(wire.asOfWorldSeq).toBeLessThanOrEqual(Number(end.debug.headSeq))
    expect(n - offset).toBe(1)
    expect(wire.tools.map(t => t.name)).toEqual(activityTools)
    if (mode === 'study') {
      expect(data.candidates!.operations).toContainEqual(ref)
      expect(wire.tools).toContainEqual({ name: 'interact', operations: [ref] })
    } else {
      expect(data.candidates!.operations).not.toContainEqual(ref)
      expect(wire.tools.flatMap(t => t.operations ?? [])).not.toContainEqual(ref)
      expect(wire.tools.map(t => t.name)).not.toContain('search_room')
    }
    expect(JSON.stringify(data)).not.toMatch(
      /clue:letter|bindingId|offerId|arguments|private|targetRef|schema|apiKey|parameters|(?<!recall_)messages/,
    )
    expect(JSON.stringify(end)).not.toMatch(/operationProjection|confirmedTools|trial-choice/)
    expect(projection(player).confirmedTools).toBeNull()
    expect(projection()).toEqual(data)
    expect(events()).toHaveLength(count)
    expect(calls).toHaveLength(n)
    runtime.requestInspection(false)
    expect(projection().confirmedTools).toBeNull()
    expect(projection().candidates).toBeNull()
    expect(projection(player).candidates?.source).toBe('player')
  },
  30000,
)

it.each([true, false])(
  'withdraws a settled activity choice on the newer prefix (auto=%s)',
  async auto => {
    const { runtime, calls } = await fixture('study', { auto })
    runtime.requestInspection(true)
    const start = await runtime.activityAction(begin)
    const offset = calls.length
    await runtime.activityAction({
      ...begin,
      operation: 'pass-book',
      activityId: String(start.activity!.id),
      revision: Number(start.activity!.revision),
      requestId: 'inspect-two-calls',
    })
    const requests = runtime.requestInspection().requests.filter(r => r.characterId === cheng)
    const detail = runtime.creatorInspection({ characterId: cheng }).character!.operationProjection!
    expect(calls.slice(offset).map(toolNames)).toEqual([
      auto ? activityTools : [...activityTools, 'search_room'],
      activityTools,
    ])
    if (auto) expect(calls[offset]!.body.tools).toEqual(calls[offset + 1]!.body.tools)
    expect(wireContext(calls[offset]!).actionRules).toContainEqual(
      expect.objectContaining({
        definition: search,
        ...(auto
          ? { operationName: 'search_room', operationDescription: '搜查当前房间，消耗一点精力。' }
          : { tool: 'search_room' }),
      }),
    )
    expect(wireContext(calls[offset + 1]!).actionRules).toEqual([])
    expect(requests).toHaveLength(2)
    expect(requests[0]!.asOfWorldSeq).toBeLessThan(requests[1]!.asOfWorldSeq!)
    expect(detail.confirmedTools).toMatchObject({
      recordId: requests[1]!.recordId,
      mode: 'native_multi',
      singleDecision: true,
      tools: activityTools.map(name => ({ name })),
    })
    expect(detail.candidates).toMatchObject({ asOfWorldSeq: requests[1]!.asOfWorldSeq, operations: [] })
  },
  30000,
)

it.each(['ordinary', 'study', 'multiple', 'unassigned', 'legacy_single', 'batch_single'] as const)(
  'projects real activity and world calls through the same operation under %s',
  async mode => {
    const { runtime, events, calls, selected } = await fixture(mode, { auto: mode === 'study' || mode === 'multiple' })
    const ordinary = mode === 'ordinary'
    const start = ordinary ? undefined : await runtime.activityAction(begin)
    const before = events().length,
      offset = calls.length
    const state = ordinary
      ? await runtime.submit('澄，看看门廊里的线索。', 'say')
      : await runtime.activityAction({
          ...begin,
          operation: 'pass-book',
          activityId: String(start!.activity!.id),
          revision: Number(start!.activity!.revision),
          requestId: 'pass',
        })
    const requests = calls.slice(offset)
    expect(requests.length).toBeGreaterThan(0)
    const delta = events().slice(before)
    const applied = ordinary || mode === 'study' || mode === 'legacy_single' || mode === 'batch_single'
    const charges = delta.filter(e => e.eventType === 'status.updated' && JSON.stringify(e.data).includes('"energy"'))
    const settlements = delta.filter(
      e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'record',
    )
    expect(requests.some(call => toolNames(call).includes('search_room'))).toBe(ordinary)
    expect(selected()).toBe(Number(applied || mode === 'multiple'))
    expect(charges).toHaveLength(Number(applied))
    expect(settlements).toHaveLength(Number(applied && !ordinary))
    if (applied) {
      const visible = projectPlayerView(state).history.filter(row => !row.player)
      expect(visible.map(row => [row.speaker, row.text])).toEqual([
        ...(ordinary
          ? []
          : [
              ['旁白', '澄把台灯移到桌边，翻开一册空白的勘查簿。'],
              ['活动结果', '你把勘查簿交给澄。'],
            ]),
        ['活动结果', '在房间里翻找。'],
      ])
      expect(visible.at(-1)).toMatchObject({ sceneNotice: true })
      expect(visible.at(-1)).not.toHaveProperty('speakerId')
      expect(charges[0]!.data).toMatchObject({
        changes: [
          { holderId: cheng, key: 'energy', value: 2 },
          { holderId: cheng, key: 'clues', value: ['clue:letter'] },
        ],
      })
    }
    if (ordinary || mode === 'study' || mode === 'multiple' || mode === 'batch_single') {
      expect(JSON.stringify(requests[0]!.body)).not.toMatch(
        /clue:letter|toolProjection|offerId|sourceBinding|activityBinding|turnToolPlan/,
      )
      const rule = wireContext(requests[0]!).actionRules.find(row => row.definition === search)
      expect(rule).toBeDefined()
      expect(rule!.tool).toBe(ordinary ? 'search_room' : undefined)
    }
    if (ordinary) {
      const continuation = requests
        .slice(1)
        .flatMap(call => (call.body.messages as WorldJsonObject[]).filter(message => message.role === 'tool'))
      expect(continuation).toHaveLength(1)
      expect(continuation[0]!.tool_call_id).toBe('call_0')
      expect(JSON.parse(String(continuation[0]!.content))).toMatchObject({
        callId: 'call_0',
        kind: 'world_action',
        status: 'accepted',
      })
    }
    if (applied && !ordinary) {
      expect(settlements[0]!.transactionId).toBe(charges[0]!.transactionId)
      expect(state.activity).toMatchObject({ revision: 3, game: { turn: player, public: { records: 1 } } })
      if (mode === 'study') expect(toolNames(requests[0]!)).toEqual(activityTools)
    }
    if (mode === 'unassigned') expect(JSON.stringify(requests.map(call => call.body))).not.toContain(search)
    if (mode === 'legacy_single' || mode === 'batch_single') {
      expect(toolNames(requests[0]!)).toEqual(['submit_actions'])
      if (mode === 'batch_single')
        expect(requests[0]!.body.tools).toHaveProperty('0.function.parameters.properties.ops.maxItems', 16)
      else expect(requests[0]!.body.tools).not.toHaveProperty('0.function.parameters.properties.ops')
      expect(JSON.stringify(requests.map(call => call.body))).not.toMatch(
        /toolProjection|offerId|sourceBinding|activityBinding|turnToolPlan/,
      )
    }
    if (mode === 'multiple') {
      expect(requests).toHaveLength(1)
      expect(state.activity).toMatchObject({ revision: 2, game: { public: { records: 0 } } })
    }
  },
)
