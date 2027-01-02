import { expect, it, onTestFinished } from 'vitest'
import { completeTurnTools, createChatProvider, RequestInspector } from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { ChoiceSequence } from '../../packages/providers/src/chat/tool-catalog.ts'
import { sendModel } from '../../apps/host/src/runtime/character-decision.ts'
import { validateAndBind } from '../../apps/host/src/runtime/decision-format.ts'
import { decodeNativeCalls } from '../../packages/providers/src/chat/tool-encoding.ts'
import {
  turnTranscript,
  type ToolProtocolMode,
  type TurnSession,
} from '../../packages/providers/src/chat/turn-proposal.ts'
import type { ChatCall } from '../../packages/providers/src/chat/wire.ts'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'

const search = 'field:search'
const map = {
  name: 'read_map',
  description: '查看地图',
  schema: { type: 'object', properties: {}, additionalProperties: false },
}
function offer(
  id: string,
  name: string | undefined,
  area = 'desk',
  presentation = 'native',
  version = 1,
): WorldJsonObject {
  return {
    definitionRef: { id, version },
    bindingId: 'private-binding-' + area,
    offerId: 'private-offer-' + area,
    targetRef: { kind: 'location', id: 'room' },
    label: '查看' + area,
    arguments: { area },
    argumentSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['area', 'note'],
      properties: {
        area: { type: 'string', const: area },
        note: { type: 'string', minLength: 1 },
      },
    },
    toolProjection: { presentation, ...(name ? { name } : {}), description: '调查可见区域' },
  }
}
function request(rows: WorldJsonObject[], context: WorldJsonObject = {}, mode: ToolProtocolMode = 'native_multi') {
  return {
    canPerform: true,
    continuation: false,
    toolProtocolMode: mode,
    context: {
      character: { characterId: 'actor', locationId: 'room' },
      turnQueries: [map],
      affordances: [{ actionType: 'speak' }, { actionType: 'interact', interactions: rows }],
      ...context,
    },
  }
}
const names = (call: ChatCall) => call.tools?.map(t => t.name) ?? []
const invoke = (name: string, choice: number, id = 'original-id', args: WorldJsonObject = { note: '记下来' }) => ({
  name,
  id,
  arguments: { choice, arguments: args },
})
function proposal(call: ChatCall, ...calls: Parameters<typeof decodeNativeCalls>[0]) {
  const result = validateAndBind(call, decodeNativeCalls(calls, call.catalog))
  return (result as WorldJsonObject).ops as WorldJsonObject[]
}

it('does not route a local control through the same short id as a named gameplay offer', () => {
  const id = 'activity:leave'
  const call = prepareToolCall(
    request(
      [
        { ...offer(id, 'search_room', 'desk', 'auto'), bindingId: 'operation:175c7e33038ed5bca4418bab' },
        { ...offer(id, undefined, 'control', 'interaction'), bindingId: 'activity:session' },
      ],
      { activity: { id: 'activity:session' } },
    ),
  )
  expect(names(call)).toContain('interact')
  expect(names(call)).not.toContain('search_room')
  expect(proposal(call, invoke('interact', 1))[0]).toMatchObject({
    parameters: { bindingId: 'operation:175c7e33038ed5bca4418bab' },
  })
  expect(() => proposal(call, invoke('search_room', 2))).toThrow(TypeError)
  expect(proposal(call, invoke('interact', 2))[0]).toMatchObject({
    kind: 'world_action',
    parameters: { bindingId: 'activity:session' },
  })
})

it('binds a named tool to this room only when unambiguous and checks the author contract', () => {
  const room: WorldJsonObject = {
    ...offer(search, 'search_room'),
    arguments: {},
    argumentSchema: { type: 'object', properties: {}, additionalProperties: false },
  }
  const menu = new ChoiceSequence()
  const call = prepareToolCall(request([room]), menu)
  const invokeRoom = (args: WorldJsonObject) => ({ name: 'search_room', id: 'r', arguments: args })
  const resolved = proposal(call, invokeRoom({ choice: 1, arguments: {} }))
  expect(proposal(call, invokeRoom({}))).toEqual(resolved)
  expect(proposal(call, invokeRoom({ choice: 1 }))).toEqual(resolved)
  expect(resolved[0]).toMatchObject({ callId: 'r', parameters: { bindingId: room.bindingId, arguments: {} } })
  expect(() => proposal(call, invokeRoom({ choice: 8 }))).toThrow(TypeError)
  expect(() => proposal(call, invokeRoom({ arguments: { extra: 'x' } }))).toThrow(TypeError)
  const next = prepareToolCall(request([room, { ...room, bindingId: 'second' }]), menu)
  expect(next.tools).toEqual(call.tools)
  expect(() => proposal(next, invokeRoom({}))).toThrow(TypeError)
  const other = prepareToolCall(request([{ ...room, targetRef: { kind: 'location', id: 'hall' } }]), menu)
  expect(() => proposal(other, invokeRoom({}))).toThrow(TypeError)
  expect(() => proposal(other, invokeRoom({ choice: 1 }))).toThrow(TypeError)
  const input = prepareToolCall(request([offer(search, 'search_room')]))
  expect(() => proposal(input, invokeRoom({}))).toThrow(TypeError)
  expect(proposal(input, invokeRoom({ arguments: { note: '签名' } }))[0]).toMatchObject({
    parameters: { arguments: { area: 'desk', note: '签名' } },
  })
})

it.each([true, false])('keeps move and interact stable across unrelated named offers (frozen=%s)', frozen => {
  const sequence = new ChoiceSequence()
  const move = { actionType: 'move', destinations: [{ name: '大厅', locationId: 'hall' }] }
  const fold = offer('paper:fold', undefined, 'note', 'interaction')
  const prepare = (interactions: WorldJsonObject[]) =>
    prepareToolCall(request([], { affordances: [move, { actionType: 'interact', interactions }] }), sequence, {
      frozen,
      numbered: false,
    })
  const before = prepare([fold])
  const both = prepare([fold, offer(search, 'study')])
  const after = prepare([fold])
  const shared = (call: ChatCall) => call.tools!.filter(t => t.name === 'move' || t.name === 'interact')
  expect(shared(both)).toEqual(shared(before))
  expect(shared(after)).toEqual(shared(before))
  for (const call of [before, both, after]) {
    expect(JSON.stringify(call.messages)).not.toContain('private-binding')
    const go = (locationId: string) => ({ name: 'move', id: 'm', arguments: { locationId } })
    expect(proposal(call, go('hall'))[0]).toMatchObject({ parameters: { locationId: 'hall' } })
    expect(() => proposal(call, go('missing'))).toThrow(TypeError)
    expect(proposal(call, invoke('interact', 2))[0]).toMatchObject({ parameters: { bindingId: fold.bindingId } })
  }
})

it('keeps one stable named operation with separate fixed choices and preserves original call ids', () => {
  const rows = [
    offer(search, 'study'),
    offer(search, 'study', 'window'),
    offer('field:fold', 'fold', 'note', 'interaction'),
  ]
  const original = request(rows)
  const copy = structuredClone(original)
  const call = prepareToolCall(original)
  expect(original).toEqual(copy)
  expect(names(call).filter(name => name === 'study')).toHaveLength(1)
  expect(names(call)).toContain('interact')
  expect(call.catalog?.singleDecision).toBe(false)
  expect(Object.values(call.catalog!.bindings!).map(b => b.tool)).toEqual(['study', 'study', 'interact'])
  expect(call.catalog?.entries.filter(e => e.kind === 'query').map(e => e.name)).toEqual(['read_map'])
  const serialized = JSON.stringify([call.messages, call.tools])
  expect(serialized).not.toMatch(/private-binding|private-offer|toolProjection|turnToolPlan/)
  const prompt = call.rendered!.input.context as Record<string, any>
  expect(prompt.actionRules[0].tool).toBe('study')
  const actions = proposal(structuredClone(call), invoke('study', 2, 'window'), invoke('study', 1, 'desk'))
  expect(actions).toEqual(
    ['window', 'desk'].map(area => ({
      kind: 'world_action',
      actionType: 'interact',
      callId: area,
      parameters: {
        targetRef: { kind: 'location', id: 'room' },
        bindingId: 'private-binding-' + area,
        definitionRef: { id: search, version: 1 },
        arguments: { area, note: '记下来' },
      },
    })),
  )
  expect(proposal(call, invoke('interact', 3))[0]).toMatchObject({
    kind: 'world_action',
    parameters: { definitionRef: { id: 'field:fold' } },
  })
  expect(() => proposal(call, invoke('study', 1, 'wrong', { area: 'window', note: '修改' }))).toThrow('choice')
  expect(() => proposal(call, invoke('study', 1, 'missing', {}))).toThrow('note')
  for (const invalid of [invoke('study', 3), invoke('interact', 2), invoke('study', 0), invoke('unknown', 1)])
    expect(() => proposal(call, invalid)).toThrow(TypeError)
  expect(decodeNativeCalls([{ name: 'read_map', id: 'read', arguments: {} }], call.catalog)).toMatchObject({
    ops: [{ kind: 'query', tool: 'read_map', callId: 'read' }],
  })
})

it('orders named schemas independently of the current menu and rejects a withdrawn number in a new call', () => {
  const menu = new ChoiceSequence()
  const desk = offer(search, 'study'),
    window = offer(search, 'study', 'window'),
    annotate = offer('field:annotate', 'annotate')
  const first = prepareToolCall(request([desk, window, annotate]), menu)
  const next = prepareToolCall(request([annotate, window]), menu)
  expect(names(first).filter(name => ['study', 'annotate'].includes(name))).toEqual(['annotate', 'study'])
  expect(next.tools).toEqual(first.tools)
  expect(JSON.stringify(next.tools)).not.toMatch(/desk|window|private-/)
  expect(names(next)).toContain('interact')
  expect(() => proposal(next, invoke('interact', 2))).toThrow(TypeError)
  expect(proposal(first, invoke('study', 1))[0]).toMatchObject({ parameters: { arguments: { area: 'desk' } } })
  for (const invalid of [invoke('study', 1), invoke('annotate', 2), invoke('study', 3)])
    expect(() => proposal(next, invalid)).toThrow(TypeError)
  expect(proposal(next, invoke('study', 2))[0]).toMatchObject({ parameters: { arguments: { area: 'window' } } })
  const limited = prepareToolCall({ ...request([window]), canPerform: false }, menu)
  expect(limited.catalog?.bindings).toEqual({})
  expect(names(limited)).not.toContain('study')
})

it('reserves query and built-in tool names, and falls back all ambiguous or malformed aliases', () => {
  const reserved = ['move', 'interact', 'express', 'retire_habit', 'abstain', 'submit_actions', 'read_map']
  const rows = [
    ...reserved.map((name, n) => offer('op:' + n, name)),
    offer('a', 'same'),
    offer('b', 'same'),
    offer('v', 'versioned'),
    offer('v', 'versioned', 'desk', 'native', 2),
    offer('bad', 'bad name'),
    offer('long', 'x'.repeat(65)),
    offer('old', 'hidden', 'desk', 'interaction'),
    offer('untitled', undefined, 'desk', 'auto'),
    offer('field:note', undefined),
    offer('auto', 'collect', 'desk', 'auto'),
  ]
  const call = prepareToolCall(request(rows))
  expect(
    call.catalog?.entries.filter(e => e.kind === 'world_action' && e.name !== e.actionType).map(e => e.name),
  ).toEqual(['collect', 'field_note'])
  expect(new Set(names(call)).size).toBe(names(call).length)
  expect(names(call)).toContain('interact')
  expect(names(call)).not.toContain('same')
  expect(names(call)).not.toContain('versioned')
})

it('keeps old calls, fallbacks and prior windows free of private routes', () => {
  const { toolProjection: _hint, ...old } = offer(search, 'study')
  const legacy = prepareToolCall(request([old]))
  expect(legacy.catalog?.bindings).toBeUndefined()
  expect(names(legacy)).toContain('interact')
  for (const mode of ['batch_single', 'legacy_single'] as const) {
    const call = prepareToolCall(request([offer(search, 'study')], {}, mode), new ChoiceSequence())
    expect(call.catalog?.bindings?.[1]?.tool).toBe('interact')
    expect(names(call)).not.toContain('study')
    expect(call.messages.map(m => m.content).join('')).not.toContain('toolProjection')
  }
})

it.each(['native_multi', 'batch_single'] as const)('separates public declarations from activity grants on %s', mode => {
  const cachedQueries = ['recall_observations', 'recall_messages'].map(name => ({ ...map, name }))
  const menu = new ChoiceSequence()
  const options = { frozen: true, cachedQueries }
  const before = prepareToolCall(request([], { turnQueries: cachedQueries }, mode), menu, options)
  const active = prepareToolCall(
    {
      ...request(
        [],
        {
          turnQueries: [],
          activity: { id: 'game', revision: 1 },
          expressionPolicy: { speech: 'none', narration: false },
        },
        mode,
      ),
      canContinueAfterPublish: true,
      canExpressBeforeAction: true,
    },
    menu,
    options,
  )
  expect.soft(active.tools).toEqual(before.tools)
  expect.soft(active.schema).toEqual(before.schema)
  expect.soft(active.catalog!.entries.map(e => e.name)).toEqual(['abstain'])
  expect.soft(active.rendered!.input.context.turnQueries).toBeUndefined()
  expect.soft(active.messages[1]!.content).not.toMatch(/endTurn=false|可先表达再行动|表达后可继续|行动前表达/)
  if (mode === 'native_multi') {
    expect.soft(before.messages[1]!.content).toMatch(/【当前处境】.*recall_observations、recall_messages/s)
    expect.soft(before.messages[1]!.content).not.toContain(map.description)
    for (const [name, args, hint] of [
      ['move', { locationId: 'hall' }, /禁止移动/],
      ['retire_habit', { habitId: 'read' }, /停用习惯/],
      ['recall_observations', {}, /不可查询/],
      ['recall_messages', {}, /不可查询/],
    ] as const)
      expect.soft(() => proposal(active, { name, id: 'x', arguments: args })).toThrow(hint)
  }
})

it('retains explicit native activity tools with private binding and clears numbers on expression-only steps', () => {
  const menu = new ChoiceSequence()
  const input = request([offer(search, 'search_room')], { activity: { id: 'game', revision: 1 } })
  const first = prepareToolCall(input, menu)
  expect.soft(names(first)).toContain('search_room')
  expect(JSON.stringify(first.tools)).not.toMatch(/private-|desk/)
  const aside = prepareToolCall({ ...input, canPerform: false, expressionOnly: true }, menu)
  expect(names(aside)).not.toContain('search_room')
  const next = prepareToolCall(input, menu)
  expect.soft(Object.keys(next.catalog!.bindings!)).toEqual(['2'])
  expect(() => proposal(next, invoke('search_room', 1))).toThrow()
  expect(() => proposal(next, invoke('interact', 2))).toThrow()
  expect(proposal(next, invoke('search_room', 2))[0]).toMatchObject({
    parameters: { bindingId: 'private-binding-desk', arguments: { area: 'desk', note: '记下来' } },
  })
  expect(() => proposal(next, invoke('search_room', 2, 'x', { note: 'test', area: 'window' }))).toThrow()
  expect(() => proposal(next, invoke('search_room', 2), invoke('search_room', 2, 'other'))).toThrow('只能执行一项')
})

function settle(
  call: ChatCall,
  tool: Parameters<typeof decodeNativeCalls>[0][number],
  kind: 'express' | 'world_action',
) {
  expect(proposal(call, tool)).toHaveLength(1)
  const session: TurnSession = {}
  const transcript = turnTranscript(session, 'actor', call)
  expect(transcript.outcome).toBeDefined()
  const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  transcript.append({
    role: 'assistant',
    api: 'openai-completions',
    provider: 'openai',
    model: 'fixture',
    timestamp: 0,
    stopReason: 'toolUse',
    usage: { ...counts, totalTokens: 0, cost: { ...counts, total: 0 } },
    content: [{ type: 'toolCall', ...tool, arguments: tool.arguments as WorldJsonObject }],
  })
  completeTurnTools(session, [{ kind, status: 'accepted', callId: tool.id }])
  return transcript.outcome!.calls
}

it.each(['scene_public', 'private', 'direct', 'self'])('only retains public activity speech for replay (%s)', scope => {
  const call = prepareToolCall(request([], { activity: { id: 'game', revision: 1 } }), new ChoiceSequence())
  const args = {
    scope,
    segments: [{ type: 'speech', text: '收到。' }],
    ...(['private', 'direct'].includes(scope) && { addresseeIds: ['other'] }),
  }
  const result = settle(call, { id: 'reply', name: 'express', arguments: args }, 'express')
  if (scope === 'scene_public') expect(result).toEqual([{ id: 'reply', name: 'express', args }])
  else expect(result).toBeUndefined()
})

it.each(['private arguments', 'activity'] as const)(
  'does not retain accepted plain interact calls across wakes with %s',
  scenario => {
    const activity = scenario === 'activity'
    const row = offer(search, undefined, 'desk', 'interaction')
    const call = prepareToolCall(
      request(
        [activity ? { ...row, argumentSchema: { type: 'object', properties: { area: { const: 'desk' } } } } : row],
        activity ? { activity: { id: 'game', revision: 1 } } : {},
      ),
      new ChoiceSequence(),
    )
    const tool = invoke('interact', 1, 'chosen', activity ? {} : { note: 'PRIVATE_AUTHOR_TEXT' })
    expect(settle(call, tool, 'world_action')).toBeUndefined()
  },
)

it('lists automatic names only in the current menu and scopes identical bindings to the activity revision', () => {
  const sequence = new ChoiceSequence()
  const options = { frozen: true, numbered: false, cachedQueries: [map] }
  const step = (revision: number, rows: WorldJsonObject[]) =>
    prepareToolCall(request(rows, { activity: { id: 'club', revision } }), sequence, options)
  const row = offer(search, 'look_here', 'desk', 'auto')
  const first = step(1, [row])
  const next = step(2, [row])
  const withdrawn = step(3, [])
  expect(first.tools).toEqual(withdrawn.tools)
  expect(first.rendered!.input.context.actionRules).toMatchObject([
    { operationName: 'look_here', operationDescription: '调查可见区域' },
  ])
  expect(JSON.stringify(first.tools)).not.toContain('look_here')
  expect(JSON.stringify(withdrawn.messages)).not.toMatch(/look_here|调查可见区域/)
  expect(proposal(first, invoke('interact', 1))[0]).toMatchObject({ parameters: { arguments: { area: 'desk' } } })
  expect(() => proposal(next, invoke('interact', 1))).toThrow()
  expect(() => proposal(next, invoke('look_here', 2))).toThrow()
  expect(proposal(next, invoke('interact', 2))[0]).toMatchObject({ parameters: { arguments: { area: 'desk' } } })
  expect(() => proposal(withdrawn, invoke('interact', 2))).toThrow()
  const collision = step(4, [offer(search, 'read_map')])
  expect(collision.tools).toEqual(withdrawn.tools)
  expect(() => proposal(collision, invoke('read_map', 3))).toThrow()
  expect(proposal(collision, invoke('interact', 3))).toHaveLength(1)
})

it('never promotes a custom query declaration into an activity or a later grant', () => {
  const sequence = new ChoiceSequence()
  const options = { frozen: true, numbered: false, cachedQueries: [map] }
  const custom = { ...map, name: 'read_log', description: 'CUSTOM_QUERY_DETAIL' }
  const before = prepareToolCall(request([], { turnQueries: [map, custom] }), sequence, options)
  expect(names(before)).toContain(custom.name)
  expect(proposal(before, { id: 'live', name: custom.name, arguments: {} })).toMatchObject([
    { kind: 'query', tool: custom.name },
  ])
  const single = prepareToolCall(
    request([], { turnQueries: [map, custom], activity: { id: 'club', revision: 1 } }),
    sequence,
    options,
  )
  const after = prepareToolCall(request([]), sequence, options)
  const withdrawn = prepareToolCall(request([], { turnQueries: [] }), sequence, options)
  expect(withdrawn.tools).toEqual(after.tools)
  expect(withdrawn.catalog!.entries.some(entry => entry.kind === 'query')).toBe(false)
  expect(() => proposal(withdrawn, { id: 'unavailable', name: map.name, arguments: {} })).toThrow()
  for (const call of [single, after]) {
    expect(names(call)).toContain(map.name)
    expect(JSON.stringify([call.tools, call.messages])).not.toMatch(/read_log|CUSTOM_QUERY_DETAIL/)
    expect(() => proposal(call, { id: 'old', name: custom.name, arguments: {} })).toThrow()
  }
  expect(proposal(after, { id: 'current', name: map.name, arguments: {} })).toMatchObject([
    { kind: 'query', tool: map.name },
  ])
})

it('keeps the cached native declaration independent of the currently allowed activity operations', () => {
  const sequence = new ChoiceSequence()
  const options = { frozen: true, numbered: false, cachedQueries: [map] }
  const ordinary = prepareToolCall(request([]), sequence, options)
  function step(id: string, revision: number, allowed = true) {
    const activity = { id, revision }
    const row = {
      definitionRef: { id: 'activity:guess', version: 1 },
      bindingId: id,
      targetRef: { kind: 'character', id: 'actor' },
      label: '猜数字',
      arguments: { activityId: id, revision },
      argumentSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['activityId', 'revision', 'value'],
        properties: {
          activityId: { type: 'string', const: id },
          revision: { type: 'integer', const: revision },
          value: { type: 'integer', minimum: 1, maximum: 100 },
        },
      },
    }
    return prepareToolCall(
      request(allowed ? [row] : [], {
        activity,
        expressionPolicy: { speech: allowed ? 'choices' : 'none', speechChoices: ['已选好'], narration: false },
      }),
      sequence,
      options,
    )
  }
  const first = step('one', 1)
  const second = step('one', 2)
  const paused = step('child', 1, false)
  const resumed = step('one', 3)
  for (const call of [first, second, paused, resumed, prepareToolCall(request([]), sequence, options)]) {
    expect(call.tools).toEqual(ordinary.tools)
    expect(call.messages[0]).toEqual(ordinary.messages[0])
    expect(JSON.stringify(call.tools)).not.toMatch(/revision|activityId|已选好/)
  }
  const guess = (choice: number, value = 8) => invoke('interact', choice, 'a', { value })
  expect(proposal(first, guess(1))[0]).toMatchObject({
    parameters: { arguments: { activityId: 'one', revision: 1, value: 8 } },
  })
  expect(proposal(second, guess(2))[0]).toMatchObject({
    parameters: { arguments: { activityId: 'one', revision: 2, value: 8 } },
  })
  expect(() => proposal(second, guess(1))).toThrow()
  expect(() => proposal(second, guess(2, 101))).toThrow()
  expect(() => proposal(second, invoke('interact', 2, 'f', { value: 8, revision: 1 }))).toThrow()
  expect(() => proposal(second, guess(2), guess(2))).toThrow()
  expect(() => proposal(resumed, guess(2))).toThrow()
  expect(() => proposal(paused, guess(2))).toThrow()
  const say = (text: string) => ({ name: 'express', id: 's', arguments: { segments: [{ type: 'speech', text }] } })
  expect(() => proposal(first, say('不在候选中'))).toThrow()
  expect(() => proposal(paused, say('已选好'))).toThrow()
  expect(() => proposal(first, say('已选好'), guess(1))).toThrow()
  expect(proposal(first, say('已选好'))).toHaveLength(1)
  expect(JSON.stringify(first.rendered!.input.context.affordances)).not.toMatch(/activityId|revision/)
  for (const [name, args] of [
    ['read_map', {}],
    ['retire_habit', { habitId: 'live' }],
    ['move', { locationId: 'room' }],
  ] as const)
    expect(() => proposal(first, { name, id: 'blocked', arguments: args })).toThrow()
})

it('uses a single native activity decision, with no extra writes, habits or queries', () => {
  const activity = { id: 'club', revision: 3 }
  const row = {
    ...offer(search, 'study', 'desk', 'auto'),
    activityBinding: { key: 'club', id: 'record', mode: 'bind' },
  }
  const call = prepareToolCall(request([row], { activity }), undefined, { cachedQueries: [map] })
  expect(call.catalog?.singleDecision).toBe(true)
  expect(names(call)).not.toContain('study')
  expect(names(call)).toContain('read_map')
  expect(() => proposal(call, { name: 'read_map', id: 'read', arguments: {} })).toThrow('不可查询')
  expect(names(call)).not.toContain('retire_habit')
  expect(proposal(call, invoke('interact', 1))[0]).toMatchObject({ kind: 'world_action', callId: 'original-id' })
  expect(() => proposal(call, invoke('interact', 1, 'first'), invoke('interact', 1, 'second'))).toThrow('只能执行一项')
  const batch = prepareToolCall(request([row], { activity }, 'batch_single'))
  expect(batch.toolProtocolMode).toBe('batch_single')
  expect(batch.catalog?.singleDecision).toBe(true)
})

it.each([
  ['native_multi', false, 'openai'],
  ['native_multi', true, 'openai'],
  ['batch_single', false, 'openai'],
  ['legacy_single', true, 'openai'],
  ['legacy_single', false, 'google'],
] as const)('projects only the authorized wire fields through %s (activity=%s, %s)', async (mode, active, protocol) => {
  const native = mode === 'native_multi'
  const toolName = active ? 'interact' : 'study'
  const raw: string[] = []
  const server = await startFakeProvider(protocol, (_, body) => {
    raw.push(body)
    if (!native) return { tool: mode === 'legacy_single' ? { decision: 'abstain' } : { abstain: true } }
    if (raw.length > 1) return { text: 'abstain' }
    return { calls: [{ name: toolName, args: { choice: 1, arguments: { note: '记录' } } }] }
  })
  onTestFinished(server.close)
  const signal = new AbortController().signal
  const actor = 'actor'
  const target = fakeModels(server.endpoint, protocol).default.decision
  const inspector = new RequestInspector()
  inspector.configure(true)
  const llm = await officialLlmProvider({
    models: { default: { decision: { ...target, toolProtocolMode: mode } }, characters: {} },
    inspector,
    settings: { publicationCharacters: 2000, modelTimeoutSeconds: 10 },
    onCall: () => {},
    onRoleCall: () => {},
  }).open(
    {
      cast: { characterIds: [actor], characterNames: new Map(), locationNames: new Map(), playerName: 'Player' },
    } as never,
    signal,
  )
  const row = {
    ...offer(search, 'study', 'desk', active ? 'auto' : 'native'),
    sourceBinding: 'private-source',
    activityBinding: { id: 'private-activity' },
  }
  const input = request(
    [row],
    active
      ? { activity: { id: 'study-club', revision: 3 }, expressionPolicy: { speech: 'none', narration: false } }
      : {},
    mode,
  )
  const session = {}
  const invoke = async () => {
    const call = (await llm.prepare!(actor, input, signal)) as ChatCall
    return validateAndBind(
      call,
      (await sendModel(
        llm,
        actor,
        call,
        input,
        signal,
        { session, activation: signal, check: () => signal.throwIfAborted(), spend: () => {} },
        true,
      )) as WorldJsonObject,
    )
  }
  const result = await invoke()
  expect(raw[0]).not.toMatch(
    /private-source|private-activity|private-offer|toolProjection|activityBinding|sourceBinding|offerId|turnToolPlan/,
  )
  const evidence = inspector.confirmedTools(actor)
  const transmitted = JSON.parse(raw[0]!).tools as {
    function?: { name: string }
    functionDeclarations?: { name: string }[]
  }[]
  const sent = transmitted.flatMap(tool => tool.functionDeclarations?.map(d => d.name) ?? [tool.function!.name])
  expect(evidence?.tools.map(t => t.name)).toEqual(sent)
  expect(evidence).toMatchObject({ protocol, mode, singleDecision: active || mode === 'legacy_single' })
  expect(JSON.stringify(evidence)).not.toMatch(/desk|private-|parameters|arguments|schema|choice|记录|调查/)
  if (!native) {
    expect(evidence?.tools.every(t => !t.operations)).toBe(true)
    if (mode === 'batch_single') {
      expect(raw[0]).not.toMatch(/private-binding|targetRef|definitionRef/)
      expect(raw[0]).toContain('choice')
      return
    }
    expect(raw[0]).toContain('private-binding-desk')
    expect(raw[0]).toContain('targetRef')
    expect(raw[0]).toContain('definitionRef')
    return
  }
  expect(evidence?.tools.find(t => t.name === toolName)?.operations).toEqual([{ id: search, version: 1 }])
  expect(raw[0]).not.toContain('private-binding')
  expect(result).toMatchObject({
    ops: [
      {
        kind: 'world_action',
        actionType: 'interact',
        callId: 'call_0',
        parameters: { definitionRef: { id: search }, arguments: { area: 'desk', note: '记录' } },
      },
    ],
  })
  const receipt = { status: 'accepted', kind: 'world_action' }
  completeTurnTools(session, [receipt])
  await invoke()
  expect(inspector.confirmedTools(actor)?.recordId).not.toBe(evidence?.recordId)
  const tool = JSON.parse(raw[1]!).messages.find((m: { role: string }) => m.role === 'tool')
  expect(tool.tool_call_id).toBe('call_0')
  expect(JSON.parse(tool.content)).toEqual(active ? { ...receipt, callId: 'call_0' } : receipt)
  expect(receipt).not.toHaveProperty('callId')
  // Withdraw the entire projected tool set, including its menu. Returning should allocate a fresh number.
  await llm.prepare!(actor, request([]), signal)
  const restored = (await llm.prepare!(actor, input, signal)) as ChatCall
  expect(Object.entries(restored.catalog!.bindings!).map(([n, b]) => [n, b.tool])).toEqual([['2', toolName]])
  expect(names(restored)).not.toContain('retire_habit')
  expect(() => proposal(restored, invokeExpired())).toThrow(TypeError)
  function invokeExpired() {
    return { id: 'expired', name: toolName, arguments: { choice: 1, arguments: { note: '记录' } } }
  }
})

it('keeps authored argument keys intact when removing internal fields on an unnumbered fallback', () => {
  const row = {
    ...offer(search, 'study'),
    sourceBinding: 'private-source',
    arguments: { offerId: 'authored', sourceBinding: 'authored' },
  }
  const call = prepareToolCall(request([row], { activity: { id: 'game' } }, 'legacy_single'))
  const options = (call.rendered!.input.context as Record<string, any>).affordances[1].interactions
  expect(options[0]).not.toHaveProperty('sourceBinding')
  expect(options[0].arguments).toEqual(row.arguments)
  const compact = prepareToolCall(request([row], { activity: { id: 'game' } }, 'batch_single'))
  expect(compact.rendered!.input.context.affordances).toMatchObject([
    {},
    { options: [[1, '查看desk', 'room', row.arguments]] },
  ])
  expect(JSON.stringify(compact.messages)).not.toContain('private-source')
})

it.each(['openai', 'google', 'anthropic', 'openai-responses'] as const)(
  'confirms only metadata from the final %s protocol tools',
  async protocol => {
    const inspector = new RequestInspector()
    inspector.configure(true)
    const server = await startFakeProvider(protocol, () => ({ text: 'abstain' }))
    onTestFinished(server.close)
    const target = fakeModels(server.endpoint, protocol).default.decision
    const provider = createChatProvider({ ...target, endpoint: new URL(target.endpoint), inspector })
    const requestCall = prepareToolCall(
      request([
        offer(search, 'study'),
        offer(search, 'study', 'window'),
        offer('paper:fold', 'unused', 'corner', 'interaction'),
        offer('activity:choose-private', 'ignore', 'private', 'interaction'),
      ]),
    )
    const inspection = { characterId: 'actor', continuation: false, asOfWorldSeq: 9, sources: [] }
    await provider.decide({ ...requestCall, inspection }, new AbortController().signal)
    const transmitted = server.calls[0]!.body.tools as {
      name?: string
      function?: { name: string }
      functionDeclarations?: { name: string }[]
    }[]
    const names = transmitted.flatMap(t => t.functionDeclarations?.map(d => d.name) ?? [t.function?.name ?? t.name])
    const record = inspector.confirmedTools('actor')
    expect(record?.tools.map(t => t.name)).toEqual(names)
    expect(record).toMatchObject({ asOfWorldSeq: 9, protocol, mode: 'native_multi', singleDecision: false })
    expect(record?.tools.find(t => t.name === 'study')).toEqual({
      name: 'study',
      operations: [{ id: search, version: 1 }],
    })
    expect(record?.tools.find(t => t.name === 'interact')).toEqual({
      name: 'interact',
      operations: [{ id: 'paper:fold', version: 1 }],
    })
    expect(JSON.stringify(record)).not.toMatch(/private|window|desk|arguments|choice|schema|corner|note|查看/)
  },
)

it('does not bind a withdrawn number after its alias falls back to interact and returns', () => {
  const menu = new ChoiceSequence()
  const row = offer(search, 'study')
  const conflict = offer('field:note', 'express', 'window')
  const prepare = (rows: WorldJsonObject[]) => prepareToolCall(request(rows), menu)
  const first = prepare([row, conflict])
  const removed = prepare([conflict])
  const restored = prepare([conflict, row])
  expect(proposal(first, invoke('study', 1))[0]).toMatchObject({ parameters: { bindingId: 'private-binding-desk' } })
  expect(proposal(removed, invoke('interact', 2))[0]).toMatchObject({
    parameters: { bindingId: 'private-binding-window' },
  })
  expect(proposal(restored, invoke('study', 3))[0]).toMatchObject({ parameters: { bindingId: 'private-binding-desk' } })
  expect(() => proposal(restored, invoke('study', 1))).toThrow(TypeError)
  expect(JSON.stringify([restored.messages, restored.tools])).not.toMatch(/private-binding|private-offer/)
})
