import { useModelInput } from '../support/decision-inputs.ts'
import { expect, it, onTestFinished } from 'vitest'
import { brandId, type ActivityPolicy, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  RequestInspector,
  completeTurnTools,
  type ProviderProtocol,
  type ToolProtocolMode,
} from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { turnProposal } from '../../packages/core/src/application/turn-proposal.ts'
import { validateActivityDecision } from '../../apps/host/src/gameplay/activity-projection.ts'
import { runDecision } from '../../apps/host/src/runtime/character-decision.ts'
import { validateAndBind } from '../../apps/host/src/runtime/decision-format.ts'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'
import { ChoiceSequence } from '../../packages/providers/src/chat/tool-catalog.ts'
import { fakeModels, startFakeProvider, type FakeAnswer, type FakeProviderCall } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()
const expression = { segments: [{ type: 'speech', text: '雨停了。' }] }
const express = { kind: 'express', ...expression }
const secret = 'PRIVATE_REASONING'
const signature = 'cHJpdmF0ZXNpZ25hdHVyZQ=='

async function setup(
  protocol: ProviderProtocol,
  mode: ToolProtocolMode | undefined,
  answer: (call: FakeProviderCall) => FakeAnswer | Promise<FakeAnswer>,
  model?: string,
  frozen = false,
  automatic = false,
  cachedQueries?: (typeof recall)[],
) {
  const raw: string[] = []
  const server = await startFakeProvider(protocol, (call, body) => {
    raw.push(body)
    return answer(call)
  })
  onTestFinished(server.close)
  const models = fakeModels(server.endpoint, protocol, model)
  const { toolProtocolMode: _fixture, ...target } = models.default.decision
  const inspector = new RequestInspector()
  inspector.configure(true)
  const channel = officialLlmProvider({
    models: { default: { decision: mode ? { ...target, toolProtocolMode: mode } : target }, characters: {} },
    inspector,
    ...(cachedQueries && { cachedQueries }),
    ...(frozen
      ? {
          epoch: {
            softLimitTokens: 40000,
            ...(automatic ? { automatic: () => true } : {}),
            read: () => ({
              scope: 'scene',
              sources: [],
              changes: [],
              activeHabits: [],
              activeSentinels: [],
              invalidated: false,
              valid: () => true,
            }),
          },
        }
      : {}),
    settings: { publicationCharacters: 2000, modelTimeoutSeconds: 30 },
    onCall: () => {},
    onRoleCall: () => {},
  })
  const signal = new AbortController().signal
  const actor = brandId('npc', 'CharacterId')
  const llm = await channel.open(
    {
      cast: { characterIds: [actor], characterNames: new Map(), locationNames: new Map(), playerName: 'Player' },
    } as never,
    signal,
  )
  const session = {}
  const recorded: unknown[] = []
  let spent = 0
  const decide = (continuation = false, extra: WorldJsonObject = {}, retry = true, owner = signal, history = session) =>
    runDecision(
      {
        llm,
        memory: {
          project: async r => r,
          recordDecision: (...args) => recorded.push(args),
          observeContext: (...args) => recorded.push(args),
        },
        presetsPrepare: true,
        simulate: () => undefined,
        spendCall: () => spent++,
        trace: (...args) => recorded.push(args),
      },
      { context: { character: { characterId: actor }, ...extra }, canExpressBeforeAction: true, continuation },
      owner,
      () => retry,
      history,
    )
  return {
    session,
    decide,
    raw,
    calls: server.calls,
    spent: () => spent,
    diagnostics: () => JSON.stringify([inspector.snapshot(), recorded]),
  }
}

// Read the actual serialized HTTP body. The last user message can be a repair,
// a tool result or a resume prompt, and the inspector omits signed history.
function windows(raw: string) {
  const { messages, contents, input } = JSON.parse(raw)
  const texts: string[] = []
  for (const message of messages ?? contents ?? input) {
    if (message.role !== 'user') continue
    if (typeof message.content === 'string') texts.push(message.content)
    else for (const part of message.parts ?? message.content) if (part.text) texts.push(part.text)
  }
  return texts
    .filter(text => text.startsWith('【角色档案】') || text.startsWith('【新增经历】'))
    .map(content =>
      inputFromWire({ messages: content.startsWith('【新增经历】') ? messages : [{ role: 'user', content }] }),
    )
}

function sharedBytes(a: string, b: string) {
  const first = Buffer.from(a)
  const next = Buffer.from(b)
  let i = 0
  while (i < first.length && first[i] === next[i]) i++
  return i
}

function wireSample(raw: string[]) {
  return raw.map((body, i) => ({
    bytes: Buffer.byteLength(body),
    windows: windows(body).length,
    prefix: i ? sharedBytes(raw[i - 1]!, body) : 0,
  }))
}

it.each([
  ['openai', 'native_multi', false],
  ['openai-responses', 'native_multi', false],
  ['openai-responses', 'batch_single', false],
  ['openai-responses', 'legacy_single', false],
  ['openai', 'batch_single', false],
  ['openai', 'native_multi', true],
  ['google', 'legacy_single', false],
] as const)('keeps every move on the %s %s wire with one explanation (frozen=%s)', async (protocol, mode, frozen) => {
  const destinations = Array.from({ length: 195 }, (_, i) => ({
    locationId: 'location:room-' + String(i + 1).padStart(3, '0'),
    name: i % 2 ? '东侧走廊' : '大厅',
  }))
  let count = 1
  const f = await setup(
    protocol,
    mode,
    () => {
      const parameters = frozen ? { choice: count } : { locationId: destinations[count - 1]!.locationId }
      if (mode === 'native_multi') return { calls: [{ name: 'move', args: parameters }] }
      if (mode === 'batch_single') return { tool: { ops: [{ kind: 'world_action', actionType: 'move', parameters }] } }
      return { tool: { decision: 'perform', actionType: 'move', parameters } }
    },
    undefined,
    frozen,
  )

  for (count of [1, destinations.length]) {
    const offered = destinations.slice(0, count)
    const move = { actionType: 'move', parameters: { locationId: offered.at(-1)!.locationId } }
    const output = await f.decide(false, {
      character: { characterId: 'npc', locationId: 'location:home' },
      cognition: { asOfWorldSeq: 1 },
      scene: { name: '起点' },
      affordances: [{ actionType: 'move', destinations: offered }],
    })
    expect(output).toMatchObject(mode === 'legacy_single' ? move : { ops: [move] })
    completeTurnTools(f.session, [], true)
    const view = windows(f.raw.at(-1)!)[0]!.context
    expect(view.affordances[0].destinations).toEqual(
      frozen ? offered.map((d, i) => [i + 1, d.name, d.locationId]) : offered,
    )
  }
  const sample = wireSample(f.raw)
  console.info('move wire', protocol, mode, frozen, sample)
  expect(sample.map(s => s.windows)).toEqual([1, 1])
  if (mode !== 'legacy_single') {
    expect(f.calls[0]!.body.tools).toEqual(f.calls[1]!.body.tools)
    expect(sample[1]!.prefix).toBeGreaterThan(0)
  }
  const context = windows(f.raw[1]!)[0]!.context
  if (frozen) expect(context.actionExplanations).toBeUndefined()
  else {
    expect(context.actionExplanations).toHaveLength(1)
    const explanation = JSON.stringify(context.actionExplanations)
    expect(explanation).toContain('locationId')
    expect(explanation).toContain('同行')
    expect(explanation).not.toContain('location:room-')
  }
})

const lookup = {
  name: 'inspect_view',
  description: '读取可见线索。',
  schema: { type: 'object', properties: { clue: { type: 'string' } }, required: ['clue'], additionalProperties: false },
}

it('carries only completed native decisions between wakes with the same scene and menu', async () => {
  const f = await setup(
    'openai',
    'native_multi',
    () => ({
      thinking: secret,
      calls: [{ name: 'move', args: { choice: 1 }, signature }],
    }),
    undefined,
    true,
  )
  const wake = async (label: string, person = 'neighbour') => {
    const controller = new AbortController()
    const history = {}
    const answer = (await f.decide(
      false,
      {
        character: { characterId: 'npc', locationId: 'location:home' },
        cognition: { asOfWorldSeq: 1 },
        scene: { locationId: 'location:home', people: [{ characterId: person }] },
        stimulus: [{ content: { eventNotice: label } }],
        affordances: [{ actionType: 'move', destinations: [{ locationId: 'location:park', name: '公园' }] }],
      },
      true,
      controller.signal,
      history,
    )) as { ops: { callId: string }[] }
    const receipt = {
      callId: answer.ops[0]!.callId,
      kind: 'world_action',
      status: 'accepted',
      result: 'PRIVATE_RESULT',
    }
    const wire = f.raw.at(-1)!
    expect(wire).not.toContain(secret)
    expect(wire).not.toContain(signature)
    expect(wire).not.toContain('PRIVATE_RESULT')
    return { controller, receipt, wire, history }
  }
  for (const mode of ['cancelled', 'unsettled', 'rejected', 'mismatched', 'invalidated', 'format', 'accepted']) {
    const { controller, receipt, wire, history } = await wake(mode)
    expect(windows(wire)).toHaveLength(1)
    if (mode === 'cancelled') controller.abort()
    if (mode === 'unsettled') continue
    if (mode === 'rejected') receipt.status = 'rejected'
    if (mode === 'mismatched') receipt.callId = 'different'
    completeTurnTools(history, [receipt], mode === 'invalidated', mode === 'format')
  }
  const next = await wake('after')
  expect(windows(next.wire)).toHaveLength(2)
  expect(next.wire).toContain('tool_calls')
  completeTurnTools(next.history, [next.receipt])
  const changed = await wake('alone', 'visitor')
  expect(windows(changed.wire)).toHaveLength(1)
  expect(changed.wire).not.toContain('neighbour')
  expect(changed.wire).not.toContain('tool_calls')
})
const signs = [signature, Buffer.from('second signature').toString('base64')]
const query = (i: number) => ({ name: lookup.name, args: { clue: 'ASK_' + i }, signature: signs[i]! })
const step = (i: number, operationReceipts?: WorldJsonObject[]) => ({
  character: { characterId: 'npc', profile: '角色经历'.repeat(500) },
  cognition: { asOfWorldSeq: 1 },
  turnQueries: [lookup],
  remainingReadSteps: 2 - i,
  stimulus: [{ content: { text: 'LIVE_' + i } }],
  ...(operationReceipts ? { operationReceipts } : {}),
})

it.each([
  ['openai', 'native_multi', false],
  ['openai-responses', 'native_multi', false],
  ['openai-responses', 'native_multi', true],
  ['openai-responses', 'batch_single', false],
  ['openai-responses', 'batch_single', true],
  ['anthropic', 'native_multi', false],
  ['google', 'native_multi', false],
  ['openai', 'batch_single', false],
  ['openai', 'native_multi', true],
  ['openai', 'batch_single', true],
] as const)(
  'keeps one current window and pairs each %s %s result with its original call (frozen=%s)',
  async (protocol, mode, frozen) => {
    const native = mode === 'native_multi'
    let n = 0
    const f = await setup(
      protocol,
      mode,
      () => {
        if (n === 2) return native ? { text: 'abstain' } : { tool: { abstain: true } }
        const call = query(n++)
        if (native) return { thinking: secret, calls: [call] }
        return { tool: { ops: [{ kind: 'query', tool: call.name, args: call.args, callId: 'same' }] } }
      },
      undefined,
      frozen,
    )
    let receipts: WorldJsonObject[] | undefined
    for (let i = 0; i < 2; i++) {
      const result = (await f.decide(i > 0, step(i, receipts))) as { ops: { callId: string }[] }
      expect(result).toMatchObject({ ops: [{ kind: 'query', callId: expect.any(String) }] })
      receipts = [{ status: 'accepted', value: 'FOUND_' + i, callId: result.ops[0]!.callId }]
      completeTurnTools(f.session, structuredClone(receipts))
    }
    expect(await f.decide(true, step(2, receipts))).toEqual({ abstain: true, ops: [] })
    const sample = wireSample(f.raw)
    console.info('query wire', protocol, mode, frozen, sample)
    expect(f.spent()).toBe(3)
    const first = f.raw[0]!
    const boundary = first.indexOf(frozen ? '【当前处境】' : '【角色档案】')
    expect(boundary).toBeGreaterThan(0)
    for (const item of sample.slice(1))
      expect(item.prefix).toBeGreaterThanOrEqual(Buffer.byteLength(first.slice(0, boundary)))
    for (const [i, raw] of f.raw.entries()) {
      const { messages, contents, input } = JSON.parse(raw)
      expect(f.calls[i]!.body.tools).toEqual(f.calls[0]!.body.tools)
      expect(raw).toContain('LIVE_' + i)
      expect(raw).not.toContain('No result provided')
      // The local fixture reuses an id across steps. Check adjacent pairs in order.
      let pairs = 0
      const rows = messages ?? contents ?? input
      for (const [index, row] of rows.entries()) {
        if (row.role !== 'assistant' && row.role !== 'model' && row.type !== 'function_call') continue
        const next = rows[index + 1]
        expect(JSON.stringify(row)).toContain('ASK_' + pairs)
        expect(JSON.stringify(next)).toContain('FOUND_' + pairs)
        if (protocol === 'openai') {
          expect(next).toMatchObject({ role: 'tool', tool_call_id: row.tool_calls[0].id })
          if (native) expect(row.reasoning_content).toBe(secret)
        } else if (protocol === 'openai-responses') {
          expect(row).toMatchObject({ type: 'function_call', call_id: 'call_' + (pairs + 1) + '_0' })
          expect(next).toMatchObject({ type: 'function_call_output', call_id: row.call_id })
          if (native) expect(rows[index - 1]).toMatchObject({ type: 'reasoning', encrypted_content: secret })
        } else if (protocol === 'anthropic') {
          expect(next.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: row.content[0].id })
        } else {
          expect(row.parts[0].thoughtSignature).toBe(signs[pairs])
          expect(next.parts[0].functionResponse.name).toBe(row.parts[0].functionCall.name)
        }
        pairs++
      }
      expect(pairs).toBe(i)
      if (!frozen && i) expect(raw.lastIndexOf('FOUND_' + (i - 1))).toBeLessThan(raw.indexOf('LIVE_' + i))
    }
    for (const token of [secret, ...signs]) expect(f.diagnostics()).not.toContain(token)
    expect(sample.map(s => s.windows)).toEqual([1, 1, 1])
    for (const [i, raw] of f.raw.entries()) {
      for (let previous = 0; previous < i; previous++) {
        expect(raw).not.toContain('LIVE_' + previous)
        expect(raw.split('FOUND_' + previous)).toHaveLength(2)
      }
    }
  },
)

it.each(['unclosed', 'revoked', 'partial', 'changed', 'wrong id', 'closed'])(
  'keeps current receipts unless both native responses actually cover them (%s)',
  async state => {
    let n = 0
    const f = await setup('openai', 'native_multi', () => (n++ ? { text: 'abstain' } : { calls: [query(0), query(1)] }))
    await f.decide(false, step(0))
    const receipts: WorldJsonObject[] = [
      { callId: 'call_0', status: 'accepted', value: 'PRIVATE_RESULT' },
      { callId: state === 'wrong id' ? 'call_other' : 'call_1', status: 'rejected', reason: 'query_failed' },
    ]
    if (state !== 'unclosed')
      completeTurnTools(f.session, state === 'partial' ? receipts.slice(0, 1) : receipts, state === 'revoked')
    const current =
      state === 'revoked' ? receipts.map(({ status }) => ({ status: status! })) : structuredClone(receipts)
    if (state === 'changed') current[1] = { callId: 'call_1', status: 'skipped' }
    await f.decide(true, step(1, current))
    const raw = f.raw[1]!
    expect(windows(raw).at(-1)!.context.operationReceipts).toEqual(state === 'closed' ? undefined : current)
    if (state === 'revoked' || state === 'unclosed') expect(raw).not.toContain('tool_call_id')
    if (state === 'revoked') expect(raw).not.toContain('PRIVATE_RESULT')
  },
)

it('preserves next-window receipts after a text-only batch without any tool result', async () => {
  let n = 0
  const f = await setup('openai', 'batch_single', () =>
    n++
      ? { tool: { abstain: true } }
      : { text: JSON.stringify({ ops: [{ kind: 'query', tool: lookup.name, args: query(0).args }] }) },
  )
  await f.decide(false, step(0))
  const receipts = [{ status: 'accepted', value: 'ONLY_IN_CONTEXT' }]
  completeTurnTools(f.session, receipts)
  await f.decide(true, step(1, receipts))
  expect(windows(f.raw[1]!).at(-1)!.context.operationReceipts).toEqual(receipts)
  expect(f.raw[1]).not.toContain('tool_call_id')
})

it('keeps the current window through a format repair without repeating a prior closed result', async () => {
  const replies = [
    { calls: [query(0)] },
    { calls: [{ name: lookup.name, args: {} }] },
    { calls: [query(1)] },
    { text: 'abstain' },
  ]
  const f = await setup('openai', 'native_multi', () => replies.shift()!)
  const receipt = (i: number) => [{ status: 'accepted', callId: 'call_0', value: 'FOUND_' + i }]
  await f.decide(false, step(0))
  completeTurnTools(f.session, receipt(0))
  await f.decide(true, step(1, receipt(0)))
  completeTurnTools(f.session, receipt(1))
  await f.decide(true, step(2, receipt(1)))
  expect(f.spent()).toBe(4)
  const retry = f.raw[2]!
  expect(retry).toContain('LIVE_1')
  expect(retry).toContain('format_error')
  expect(retry).toContain('上次整批未执行')
  expect(windows(retry)).toHaveLength(1)
  expect(retry.split('FOUND_0')).toHaveLength(2)
  expect(windows(f.raw[3]!)).toHaveLength(1)
  expect(f.raw[3]).not.toContain('LIVE_1')
  expect(f.raw[3]!.split('FOUND_1')).toHaveLength(2)
})

it.each(['accepted', 'rejected', 'withdrawn', 'private args'] as const)(
  'only replays a still granted, argument-free named action across wakes (%s)',
  async scenario => {
    const f = await setup(
      'openai',
      'native_multi',
      () => ({
        calls: [
          { name: 'search_room', args: scenario === 'private args' ? { arguments: { note: 'PRIVATE_ARGS' } } : {} },
        ],
      }),
      undefined,
      true,
      true,
    )
    const wake = async (bindingId: string) => {
      const history = {}
      const result = await f.decide(
        false,
        {
          character: { characterId: 'npc', locationId: 'room' },
          cognition: { asOfWorldSeq: 1 },
          scene: { locationId: 'room' },
          affordances: [
            {
              actionType: 'interact',
              interactions: [
                {
                  definitionRef: { id: 'field:search', version: 1 },
                  targetRef: { kind: 'location', id: 'room' },
                  label: '搜查',
                  bindingId,
                  arguments: {},
                  argumentSchema: {
                    type: 'object',
                    properties: { note: { type: 'string' } },
                    additionalProperties: false,
                  },
                  toolProjection: { presentation: 'native', name: 'search_room' },
                },
              ],
            },
          ],
        },
        true,
        new AbortController().signal,
        history,
      )
      expect(result).toMatchObject({ ops: [{ callId: 'call_0', parameters: { bindingId } }] })
      completeTurnTools(history, [
        {
          callId: 'call_0',
          kind: 'world_action',
          status: scenario === 'rejected' ? 'rejected' : 'accepted',
          result: 'PRIVATE_RESULT',
        },
      ])
    }
    await wake('initial')
    await wake(scenario === 'withdrawn' ? 'different' : 'initial')
    const body = f.calls[1]!.body
    const roles = (body.messages as WorldJsonObject[]).map(m => m.role)
    expect(roles).toEqual(
      scenario === 'accepted' ? ['system', 'user', 'assistant', 'tool', 'user'] : ['system', 'user'],
    )
    expect(f.raw[1]).not.toMatch(/PRIVATE_RESULT|PRIVATE_ARGS/)
  },
)

it.each(['legacy_single', 'batch_single'] as const)(
  'keeps forced %s schemas small on the wire and on repair',
  async mode => {
    let first = true
    const f = await setup('openai', mode, () => {
      const segments = first ? [] : expression.segments
      first = false
      return {
        tool: mode === 'legacy_single' ? { decision: 'publish', segments } : { ops: [{ kind: 'express', segments }] },
      }
    })
    await f.decide(false, { publicationCharacters: 3000 })
    expect(f.calls).toHaveLength(2)
    for (const { body } of f.calls) {
      expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'submit_actions' } })
      const root = '0.function.parameters.properties.'
      const fields = mode === 'batch_single' ? root + 'ops.items.properties.' : root
      expect(body.tools).toHaveProperty(fields + 'segments.items.properties.text.maxLength', 3000)
      expect(body.tools).toHaveProperty(fields + 'segments.minItems', 1)
      expect(JSON.stringify(body.tools)).not.toContain('"maxItems":3000')
      if (mode === 'batch_single') {
        expect(body.tools).toHaveProperty(root + 'ops.maxItems', 16)
        for (const key of ['decision', 'before', 'segments', 'parameters'])
          expect(body.tools).not.toHaveProperty(root + key)
      }
    }
    if (mode === 'legacy_single') {
      expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.before.properties.segments')
      expect(f.calls[1]!.body.tools).toHaveProperty('0.function.parameters.properties.decision', {
        type: 'string',
        enum: ['publish'],
      })
    }
  },
)

it('keeps the 16-operation limit in the Host when Gemini needs an unbounded array on the wire', async () => {
  const ops = Array.from({ length: 16 }, () => express)
  let n = 0
  const f = await setup(
    'openai',
    'batch_single',
    () => ({ tool: { ops: ++n === 1 ? [...ops, express] : ops } }),
    'google-vertex/gemini-3.8-flash',
  )
  const proposal = await f.decide(false, {
    mindPolicies: { activeHabits: [{ habitId: 'patrol' }] },
    turnQueries: [{ name: 'recall_observations', schema: { type: 'object' } }],
  })
  expect(f.calls).toHaveLength(2)
  expect(f.calls[1]!.userText).toContain('1 至 16 项')
  expect(proposal).toEqual({ abstain: false, ops })
  for (const { body } of f.calls) {
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'submit_actions' } })
    const batch = '0.function.parameters.properties.ops'
    expect(body.tools).not.toHaveProperty(batch + '.maxItems')
    expect(body.tools).toHaveProperty(batch + '.items.required', ['kind'])
    const fields = batch + '.items.properties.'
    expect(body.tools).toHaveProperty(fields + 'parameters.properties.locationId')
    expect(body.tools).toHaveProperty(fields + 'parameters.properties.choice.type', 'integer')
    expect(body.tools).toHaveProperty(fields + 'parameters.properties.arguments.type', 'object')
    expect(body.tools).not.toHaveProperty(fields + 'parameters.properties.targetRef')
    expect(body.tools).not.toHaveProperty(fields + 'parameters.properties.definitionRef')
    expect(body.tools).toHaveProperty(fields + 'tool.enum', ['recall_observations'])
    expect(body.tools).toHaveProperty(fields + 'op.enum', ['retire_habit'])
  }
})

const fixedDialogue = { speech: 'choices' as const, speechChoices: ['是'], narration: false }
const activityPolicy: ActivityPolicy = { ...fixedDialogue, move: false, interactions: [], operations: [] }
const activitySpeech = { decision: 'publish', segments: [{ type: 'speech', text: '是' }] }

const recall = { name: 'recall_observations', description: '查阅经历', schema: { type: 'object', properties: {} } }
function activityStep(revision: number, expressionPolicy: WorldJsonObject = fixedDialogue) {
  const common = {
    cognition: { asOfWorldSeq: 1 },
    knowledge: { entries: [{ documentId: 'file', content: '这份资料始终可见。' }] },
    mindPolicies: { activeHabits: [{ habitId: 'read' }] },
  }
  if (!revision)
    return {
      ...common,
      turnQueries: [recall],
      affordances: [{ actionType: 'move', destinations: [{ locationId: 'hall' }] }],
    }
  const operation = (id: string, withText: boolean) => ({
    label: id,
    targetRef: { kind: 'character', id: 'npc' },
    bindingId: 'activity:book',
    definitionRef: { id: 'activity:' + id, version: 1 },
    arguments: { activityId: 'activity:book', revision },
    argumentSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['activityId', 'revision', ...(withText ? ['text'] : [])],
      properties: {
        activityId: { type: 'string', const: 'activity:book' },
        revision: { type: 'integer', const: revision },
        ...(withText && { text: { type: 'string', minLength: 1 } }),
      },
    },
    ...(withText && { toolProjection: { presentation: 'auto', name: 'write_note' } }),
  })
  return {
    ...common,
    activity: { id: 'activity:book', revision },
    expressionPolicy,
    affordances: [{ actionType: 'interact', interactions: [operation('open', false), operation('write', true)] }],
  }
}

it.each([
  ['openai', 'native_multi', true],
  ['openai', 'batch_single', true],
  ['openai', 'batch_single', false],
  ['openai-responses', 'native_multi', false],
  ['anthropic', 'native_multi', false],
  ['google', 'native_multi', false],
] as const)(
  'keeps the S0–S3 wire prefix across activity revisions and exit on %s %s (frozen=%s)',
  async (protocol, mode, frozen) => {
    const f = await setup(
      protocol,
      mode,
      () => (mode === 'native_multi' ? { text: 'abstain' } : { tool: { abstain: true } }),
      mode === 'batch_single' ? 'gemini-3.8-flash' : undefined,
      frozen,
      frozen,
      [recall],
    )
    for (const step of [
      activityStep(0),
      activityStep(1),
      activityStep(2, { ...fixedDialogue, speechChoices: ['稍等。'], narration: true }),
      activityStep(3, { speech: 'none', narration: false }),
      activityStep(0),
    ])
      await f.decide(false, step, true, new AbortController().signal, {})
    expect(f.calls).toHaveLength(5)
    const tools = f.calls.map(c => JSON.stringify(c.body.tools))
    expect.soft(new Set(tools).size).toBe(1)
    expect.soft(tools.join('').match(/revision|activityId|write_note|稍等。/u)?.[0]).toBeUndefined()
    const systems = f.raw.map(raw => {
      const { system, systemInstruction, instructions, messages, input } = JSON.parse(raw)
      return JSON.stringify(
        system ??
          systemInstruction ??
          instructions ??
          (messages ?? input).filter((m: { role: string }) => ['system', 'developer'].includes(m.role)),
      )
    })
    expect(new Set(systems).size).toBe(1)
    const prefixes = f.calls.map(c => c.userText.split('【当前处境】')[0]!)
    expect(prefixes[0]).toContain('这份资料始终可见。')
    expect(new Set(prefixes).size).toBe(1)
    expect(f.calls[2]!.userText.split('【当前处境】')[1]).toMatch(/稍等。/u)
    expect(f.calls[2]!.userText.split('【当前处境】')[1]).toContain('activity:write')
    expect(f.calls[4]!.userText).not.toContain('activity:write')
  },
)

it.each(['native_multi', 'batch_single'] as const)(
  'binds a private activity revision for %s and never recycles a withdrawn choice',
  mode => {
    const menu = new ChoiceSequence()
    const window = (n: number) =>
      prepareToolCall({ context: activityStep(n), continuation: false, toolProtocolMode: mode }, menu, {
        frozen: true,
        numbered: false,
        cachedQueries: [recall],
      })
    const first = window(0),
      active = window(1),
      next = window(2),
      last = window(0)
    const numbers = [first, active, next, last].map(call => Object.keys(call.catalog!.bindings ?? {}))
    expect(numbers).toEqual([['1'], ['2', '3'], ['4', '5'], ['6']])
    expect(JSON.stringify([active.tools, active.schema])).not.toMatch(/revision|activityId|write_note/u)
    const bind = (choice: number, args?: WorldJsonObject) =>
      validateAndBind(active, {
        ops: [
          { kind: 'world_action', actionType: 'interact', parameters: { choice, ...(args && { arguments: args }) } },
        ],
      })
    expect(bind(2)).toMatchObject({
      ops: [
        {
          parameters: {
            targetRef: { kind: 'character', id: 'npc' },
            definitionRef: { id: 'activity:open', version: 1 },
            bindingId: 'activity:book',
            arguments: { activityId: 'activity:book', revision: 1 },
          },
        },
      ],
    })
    expect(bind(3, { text: '蓝色' })).toMatchObject({
      ops: [{ parameters: { arguments: { text: '蓝色', revision: 1 } } }],
    })
    for (const invalid of [
      () => bind(4),
      () => bind(3),
      () => bind(2, { revision: 2 }),
      () => bind(2, { activityId: 'other' }),
    ])
      expect(invalid).toThrow(TypeError)
  },
)

it.each(['native_multi', 'batch_single'] as const)(
  'enforces activity permissions independently of the %s shell',
  mode => {
    const prepare = (policy: WorldJsonObject) =>
      prepareToolCall(
        { context: activityStep(1, policy), continuation: false, toolProtocolMode: mode },
        new ChoiceSequence(),
        { cachedQueries: [recall] },
      )
    const call = prepare(fixedDialogue)
    expect
      .soft(call.tools?.map(t => t.name))
      .toEqual(['express', 'move', 'interact', 'retire_habit', 'recall_observations'])
    const instructions = call.messages.at(-1)!.content.split('本步许可').at(-1)!
    for (const word of ['移动', 'retire_habit', '查询', '原样']) expect.soft(instructions).toContain(word)
    const speech = { type: 'speech', text: '是' },
      narration = { type: 'narration', text: '她点头。' }
    const publish = (...segments: WorldJsonObject[]) => ({ kind: 'express', segments })
    for (const ops of [
      [{ kind: 'query', tool: recall.name, args: {} }],
      [{ kind: 'mind_op', op: 'retire_habit', habitId: 'read' }],
      [publish(speech), publish(speech)],
    ]) {
      expect(() => validateAndBind(call, { ops })).toThrow(TypeError)
      expect(() => turnProposal({ ops }, true, true)).toThrow(TypeError)
    }
    expect(() =>
      validateAndBind(call, { ops: [{ kind: 'world_action', actionType: 'move', parameters: { choice: 1 } }] }),
    ).toThrow(TypeError)
    expect
      .soft(() =>
        validateActivityDecision(
          { decision: 'perform', actionType: 'move', parameters: { locationId: 'hall' } },
          activityPolicy,
          2000,
        ),
      )
      .toThrow(/移动/u)
    for (const [policy, op, hint] of [
      [{ ...activityPolicy, speech: 'none' }, publish(speech), /禁止/u],
      [activityPolicy, publish(narration), /禁止/u],
      [activityPolicy, publish({ ...speech, text: '是。' }), /对白/u],
      [{ ...activityPolicy, narration: true }, publish(speech, narration, speech), /最多/u],
    ] as const) {
      const raw = { ops: [op] }
      expect.soft(() => validateAndBind(prepare(policy), raw)).toThrow(hint)
      expect(() => validateActivityDecision(raw, policy, 2000)).toThrow(hint)
    }
    expect(validateAndBind(call, { ops: [publish(speech)] })).toMatchObject({ ops: [publish(speech)] })
    expect(validateAndBind(prepare({ speech: 'none', narration: true }), { ops: [publish(narration)] })).toMatchObject({
      ops: [publish(narration)],
    })
  },
)

it.each(['native_multi', 'batch_single'] as const)(
  'repairs one invalid activity expression on %s without replaying a mixed batch',
  async mode => {
    let attempts = 0
    const f = await setup('openai', mode, () => {
      const args = attempts++ ? { segments: activitySpeech.segments } : expression
      return mode === 'native_multi'
        ? { calls: [{ name: 'express', args }] }
        : { tool: { ops: [{ kind: 'express', ...args }] } }
    })
    expect(await f.decide(false, activityStep(1))).toMatchObject({
      ops: [{ kind: 'express', segments: activitySpeech.segments }],
    })
    expect(f.spent()).toBe(2)
    expect(f.calls[1]!.userText).toContain('对白')
    expect(f.calls[1]!.body.tools).toEqual(f.calls[0]!.body.tools)
  },
)

it.each([
  ['move', { locationId: 'hall' }, '禁止移动'],
  ['retire_habit', { habitId: 'read' }, '停用习惯'],
  ['recall_observations', {}, '不可查询'],
] as const)('rejects an advertised but unavailable %s without retrying the activity', async (name, args, issue) => {
  const f = await setup('openai', 'native_multi', () => ({ calls: [{ name, args }] }), undefined, true, true, [recall])
  await expect(f.decide(false, activityStep(1))).rejects.toThrow(issue)
  expect(f.spent()).toBe(1)
  expect(f.calls[0]!.body.tools).toContainEqual(
    expect.objectContaining({ function: expect.objectContaining({ name }) }),
  )
})

it.each(['native_multi', 'batch_single'] as const)(
  'repairs a single forbidden expression on %s without granting express',
  async mode => {
    let attempts = 0
    const f = await setup('openai', mode, () => {
      if (attempts++) return mode === 'native_multi' ? { text: 'abstain' } : { tool: { abstain: true } }
      return mode === 'native_multi' ? { calls: [{ name: 'express', args: expression }] } : { tool: { ops: [express] } }
    })
    expect(await f.decide(false, activityStep(1, { speech: 'none', narration: false }))).toEqual({
      abstain: true,
      ops: [],
    })
    expect(f.spent()).toBe(2)
    expect(f.calls[1]!.userText).toContain('本步禁止表达，请勿调用 express。')
    expect(f.calls[1]!.body.tools).toEqual(f.calls[0]!.body.tools)
  },
)

it.each([false, true])('accepts an activity publication with endTurn=%s through final validation', async endTurn => {
  const args = { segments: activitySpeech.segments, endTurn }
  const proposal = { abstain: false, ops: [{ kind: 'express', ...args, callId: 'call_0' }] }
  const f = await setup('openai', undefined, () => ({ calls: [{ name: 'express', args }] }))
  const decision = await f.decide(false, { activity: {}, expressionPolicy: fixedDialogue })
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.endTurn.type', 'boolean')
  expect(f.spent()).toBe(1)
  expect(decision).toEqual(proposal)
  expect(() => validateActivityDecision(decision as WorldJsonObject, activityPolicy, 2000)).not.toThrow()
})

it('keeps activity expression policy and the single decision boundary when accepting endTurn', () => {
  const validate = (fields: WorldJsonObject) =>
    validateActivityDecision({ ...activitySpeech, ...fields }, activityPolicy, 2000)
  expect(() => validate({})).not.toThrow()
  expect(() => validate({ endTurn: 'false' })).toThrow(TypeError)
  expect(() => validate({ endTurn: false, actionType: 'move' })).toThrow(TypeError)
  expect(() => validate({ endTurn: true, segments: expression.segments })).toThrow(TypeError)
})

it('preserves the one-segment fixed dialogue limit on an activity', async () => {
  const f = await setup('openai', undefined, () => ({
    calls: [{ name: 'express', args: { segments: [...activitySpeech.segments, ...activitySpeech.segments] } }],
  }))
  await expect(
    f.decide(false, {
      activity: {},
      expressionPolicy: { speech: 'choices', speechChoices: ['是'], narration: false },
    }),
  ).rejects.toThrow('最多选择一项')
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.segments.maxItems', 2000)
  expect(f.calls).toHaveLength(2)
})

const unsupported = { status: 400, body: 'multiple tools are not supported' }
it('uses native calls by default and falls back to an ordinary Gemini batch on explicit rejection', async () => {
  let n = 0
  const f = await setup(
    'openai',
    undefined,
    () => (++n === 1 ? unsupported : { tool: { ops: [express] } }),
    'gemini-3.8-flash',
  )
  expect(await f.decide()).toMatchObject({ ops: [express] })
  expect(f.calls[0]!.body.tool_choice).toBe('auto')
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.name', 'express')
  expect(f.calls[1]!.body.tools).toHaveProperty('0.function.parameters.properties.ops')
  expect(f.calls[1]!.body.tools).not.toHaveProperty('0.function.parameters.properties.ops.maxItems')
  expect(f.spent()).toBe(2)
})

it.each(['openai', 'openai-responses'] as const)(
  '%s rebuilds each rejected protocol once and remembers the fallback for this role',
  async protocol => {
    let n = 0
    const path = protocol === 'openai' ? '0.function' : '0'
    const f = await setup(protocol, undefined, () =>
      ++n <= 2 ? unsupported : { tool: { decision: 'publish', ...expression } },
    )
    expect(await f.decide(false, { turnLimits: { readSteps: 2 }, turnQueries: [] })).toMatchObject({
      decision: 'publish',
    })
    expect(await f.decide()).toMatchObject({ decision: 'publish' })
    expect(f.spent()).toBe(4)
    expect(f.calls[0]!.body.tools).toHaveProperty(path + '.name', 'express')
    expect(f.calls[1]!.body.tools).toHaveProperty(path + '.parameters.properties.ops')
    for (const { body } of f.calls.slice(2)) {
      expect(JSON.stringify(body.messages ?? body.input)).not.toContain('turnQueries')
      expect(body.tools).toHaveProperty(path + '.name', 'submit_actions')
      expect(body.tools).not.toHaveProperty(path + '.parameters.properties.ops')
    }
  },
)

it.each([
  'invalid tool schema',
  'Invalid schema for function "move": unsupported property',
  'Only one tool is allowed',
  'unknown parameter: tool_choice',
  '{"error":{"code":"unsupported_parameter","param":"parallel_tool_calls"}}',
] as const)('probes a compatible protocol for an explicit 422 rejection (%s)', async body => {
  let n = 0
  const f = await setup('openai', undefined, () => (n++ ? { tool: { abstain: true } } : { status: 422, body }))
  expect(await f.decide()).toMatchObject({ abstain: true })
  expect(f.spent()).toBe(2)
  expect(f.calls[1]!.body.tools).toHaveProperty('0.function.parameters.properties.ops')
})

it.each([
  ['explicit parameter', { code: 'unsupported_parameter', param: 'parallel_tool_calls' }, true],
  ['explicit schema', { message: 'invalid tool schema' }, true],
  ['ordinary arguments', { message: 'invalid tool arguments' }, false],
  ['ordinary capacity', { message: 'invalid context length for messages and tools' }, false],
] as const)('classifies a long 422 JSON envelope before clipping diagnostics (%s)', async (_, error, retry) => {
  const marker = 'TRAILING_PROVIDER_DETAIL'
  const trace = 'x'.repeat(600)
  const body = JSON.stringify(
    'code' in error ? { error, trace, marker } : { trace, error, note: 'tools not supported', marker },
  )
  let n = 0
  const f = await setup('openai', undefined, () => (n++ ? { tool: { abstain: true } } : { status: 422, body }))
  if (retry) {
    await expect(f.decide()).resolves.toMatchObject({ abstain: true })
    expect(f.calls[1]!.body.tools).toHaveProperty('0.function.parameters.properties.ops')
  } else {
    await expect(f.decide()).rejects.toMatchObject({
      message: 'chat endpoint returned HTTP 422: ' + body.slice(0, 512),
    })
  }
  expect(f.spent()).toBe(retry ? 2 : 1)
  expect(f.diagnostics()).not.toContain(marker)
})

it.each(['transport', 'format', 'cancel', 'legacy'] as const)(
  'does not remember an unsuccessful fallback after %s failure',
  async kind => {
    const owner = new AbortController()
    let n = 0
    const f = await setup('openai', undefined, call => {
      n++
      if (n === 1 || (kind === 'legacy' && n === 2)) return unsupported
      if (kind === 'format' && n <= 3) return { tool: { ops: [] } }
      if (kind === 'cancel' && n === 2) owner.abort(new Error('stop trial'))
      if ((kind === 'transport' && n === 2) || (kind === 'legacy' && n === 3))
        return { status: 503, body: 'retry later' }
      return call.body.tool_choice === 'auto' ? { text: 'abstain' } : { tool: { decision: 'abstain' } }
    })
    await expect(f.decide(false, {}, true, owner.signal)).rejects.toThrow(
      kind === 'cancel' ? 'stop trial' : kind === 'format' ? '角色输出无效' : 'HTTP 503',
    )
    const spent = kind === 'format' || kind === 'legacy' ? 3 : 2
    expect(f.spent()).toBe(spent)
    await f.decide()
    expect(f.calls[spent]!.body.tool_choice).toBe('auto')
    expect(f.spent()).toBe(spent + 1)
  },
)

it('keeps a fallback local to its decision until a valid repaired answer succeeds', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let n = 0
  const f = await setup('openai', undefined, async () => {
    if (++n === 1) return unsupported
    if (n === 2) return { tool: { ops: [] } }
    if (n === 3) {
      started.resolve()
      await release.promise
      return { tool: { abstain: true } }
    }
    return { text: '{"abstain":true}' }
  })
  const first = f.decide()
  try {
    await Promise.race([started.promise, first])
    await f.decide(false, {}, true, new AbortController().signal)
  } finally {
    release.resolve()
  }
  await first
  await f.decide(false, {}, true, new AbortController().signal)
  expect(f.calls[3]!.body.tool_choice).toBe('auto')
  expect(f.calls[4]!.body.tools).toHaveProperty('0.function.parameters.properties.ops')
  expect(f.spent()).toBe(5)
})

it.each(['openai', 'openai-responses'] as const)(
  '%s never probes a different protocol when native is pinned',
  async protocol => {
    const f = await setup(protocol, 'native_multi', () => unsupported)
    for (const n of [1, 2]) {
      await expect(f.decide(false, { turnLimits: { readSteps: 2 }, turnQueries: [] })).rejects.toThrow('HTTP 400')
      expect(f.spent()).toBe(n)
      expect(f.calls[n - 1]!.body.tools).toHaveProperty(protocol === 'openai' ? '0.function.name' : '0.name', 'express')
    }
  },
)

it('respects an explicitly configured Gemini batch without an ops array bound', async () => {
  const f = await setup('openai', 'batch_single', () => ({ tool: { ops: [express] } }), 'gemini-3.8-flash')
  expect(await f.decide()).toMatchObject({ ops: [express] })
  expect(f.spent()).toBe(1)
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.ops')
  expect(f.calls[0]!.body.tools).not.toHaveProperty('0.function.parameters.properties.ops.maxItems')
})

it.each([
  'invalid tool schema',
  'Invalid schema for function "move": unsupported property',
  'Only one tool is allowed',
  'unknown parameter: tool_choice',
  '{"error":{"code":"unsupported_parameter","param":"parallel_tool_calls"}}',
  'invalid tool arguments',
  'invalid context length for messages and tools',
])('clips long 422 diagnostics without probing another protocol (%s)', async message => {
  const marker = 'TRAILING_PROVIDER_DETAIL'
  const body = JSON.stringify({ error: { message }, trace: 'x'.repeat(600), marker })
  const f = await setup('openai', 'native_multi', () => ({ status: 422, body }))
  await expect(f.decide()).rejects.toMatchObject({ message: 'chat endpoint returned HTTP 422: ' + body.slice(0, 512) })
  expect(f.spent()).toBe(1)
  expect(f.diagnostics()).not.toContain(marker)
})

it.each([
  [undefined, true, 429, 'tools not supported'],
  [undefined, true, 400, 'invalid context length for messages and tools'],
  [undefined, true, 400, 'too many input tokens including tools'],
  [undefined, true, 422, 'invalid tool arguments'],
  [undefined, true, 400, 'unknown tool call id'],
  [undefined, true, 400, '{"error":{"message":"invalid temperature","param":"tools"}}'],
  [undefined, true, 400, 'invalid model'],
  [undefined, true, 400, '{"type":"invalid_request_error","message":"context overflow with tools"}'],
  [undefined, false, 400, unsupported.body],
  ['native_multi', true, 400, unsupported.body],
  ['batch_single', true, 422, 'invalid tool schema'],
] as const)(
  'does not retry unrelated, unbudgeted or pinned requests (%s, %s, %s)',
  async (mode, retry, status, body) => {
    const f = await setup('openai', mode, () => ({ status, body }))
    await expect(f.decide(false, {}, retry)).rejects.toThrow('HTTP ' + status)
    expect(f.spent()).toBe(1)
  },
)

const roomMove = { affordances: [{ actionType: 'move', destinations: [{ locationId: 'room' }] }] }
it('repairs a premature endTurn before any operation and preserves a valid choice', async () => {
  let first = true
  const f = await setup('openai', 'native_multi', () => {
    const calls = [{ name: 'express', args: { ...expression, endTurn: true } }]
    if (!first) return { calls }
    first = false
    return { calls: [...calls, { name: 'move', args: { locationId: 'room' } }] }
  })
  expect(await f.decide(false, roomMove)).toMatchObject({ ops: [{ kind: 'express', endTurn: true }] })
  expect(f.calls).toHaveLength(2)
  expect(JSON.stringify(f.calls[1]!.body.messages)).toContain('最后一项')
})

it.each(['openai', 'openai-responses', 'anthropic', 'google'] as const)(
  'closes every native call and keeps %s transcript private',
  async protocol => {
    let first = true
    const f = await setup(protocol, 'native_multi', () => {
      if (!first) return { text: 'abstain' }
      first = false
      return {
        thinking: secret,
        calls: [
          { name: 'express', args: expression, signature },
          { name: 'move', args: { locationId: 'room' } },
        ],
      }
    })
    const proposal = await f.decide(false, roomMove)
    expect(proposal).toMatchObject({
      abstain: false,
      ops: [
        { ...express, callId: expect.any(String) },
        { kind: 'world_action', actionType: 'move' },
      ],
    })
    completeTurnTools(f.session, [{ status: 'accepted' }, { status: 'skipped', reason: 'test_skip' }])
    expect(await f.decide(true)).toEqual({ abstain: true, ops: [] })
    const body = f.calls[1]!.body
    const json = JSON.stringify(body)
    expect(json).toContain('test_skip')
    expect(json).not.toContain('No result provided')
    expect(body.tools).toEqual(f.calls[0]!.body.tools)
    if (protocol === 'openai') {
      expect(body.tool_choice).toBe('auto')
      expect(body.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: 'assistant', reasoning_content: secret }),
          expect.objectContaining({ role: 'tool', tool_call_id: 'call_0' }),
          expect.objectContaining({ role: 'tool', tool_call_id: 'call_1' }),
        ]),
      )
    } else if (protocol === 'openai-responses') {
      expect(body.tool_choice).toBe('auto')
      expect(body.parallel_tool_calls).not.toBe(false)
      expect(body).not.toHaveProperty('previous_response_id')
      expect(body.store).toBe(false)
      expect(body.input).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'reasoning', encrypted_content: secret }),
          expect.objectContaining({ type: 'function_call', name: 'express', id: 'fc_1_0', call_id: 'call_1_0' }),
          expect.objectContaining({ type: 'function_call', name: 'move', id: 'fc_1_1', call_id: 'call_1_1' }),
          expect.objectContaining({
            type: 'function_call_output',
            call_id: 'call_1_0',
            output: expect.stringContaining('accepted'),
          }),
          expect.objectContaining({
            type: 'function_call_output',
            call_id: 'call_1_1',
            output: expect.stringContaining('skipped'),
          }),
        ]),
      )
    } else if (protocol === 'anthropic') {
      expect(body.tool_choice).toEqual({ type: 'auto' })
      expect(json).not.toContain('不要执行其他工具')
      const results = (body.messages as { role: string; content: WorldJsonObject[] }[]).find(
        m => m.content[0]?.type === 'tool_result',
      )
      expect(results?.role).toBe('user')
      expect(results?.content.slice(0, 2)).toMatchObject([{ tool_use_id: 'toolu_0' }, { tool_use_id: 'toolu_1' }])
    } else {
      expect(json).toContain(signature)
      expect(json.match(/"functionResponse"/g)).toHaveLength(2)
      expect(json).toContain('AUTO')
    }
    for (const privateData of [secret, signature]) expect(f.diagnostics()).not.toContain(privateData)
    completeTurnTools(f.session, [], true)
    await f.decide(true)
    expect(JSON.stringify(f.calls[2]!.body)).not.toMatch(
      /test_skip|PRIVATE_REASONING|functionResponse|tool_use_id|tool_call_id|function_call_output|encrypted_content/,
    )
  },
)

it.each(['native_multi', 'batch_single'] as const)(
  'repairs the whole %s batch once, with explicit error results',
  async mode => {
    let first = true
    const f = await setup('openai', mode, () => {
      const args = first ? { segments: [{ type: 'speech', text: 123 }] } : expression
      first = false
      return mode === 'native_multi'
        ? {
            calls: [
              { name: 'express', args: expression },
              { name: 'express', args },
            ],
          }
        : { tool: { ops: [express, { kind: 'express', ...args }] } }
    })
    expect(await f.decide()).toMatchObject({ ops: [express, express] })
    expect(f.spent()).toBe(2)
    expect(f.calls[1]!.userText).toContain('ops[1]')
    expect(f.calls[1]!.userText).toContain('/segments/0/text')
    if (mode === 'native_multi') expect(f.calls[1]!.userText).toContain('call_1')
    const messages = f.calls[1]!.body.messages as WorldJsonObject[]
    expect(messages.filter(m => m.role === 'tool' && String(m.content).includes('format_error'))).toHaveLength(
      mode === 'native_multi' ? 2 : 1,
    )
    completeTurnTools(f.session, [{ status: 'accepted' }, { status: 'rejected' }])
    await f.decide(true)
    const results = (f.calls[2]!.body.messages as WorldJsonObject[]).filter(m => m.role === 'tool')
    if (mode === 'batch_single')
      expect(JSON.parse(String(results.at(-1)?.content))).toEqual({
        receipts: [{ status: 'accepted' }, { status: 'rejected' }],
      })
  },
)

it.each(['openai', 'openai-responses', 'anthropic', 'google'] as const)(
  'rejects an empty native %s stop without inventing a decision or retrying',
  async protocol => {
    const f = await setup(protocol, 'native_multi', () => ({ text: '' }))
    await expect(f.decide()).rejects.toThrow('模型接口未返回有效文本')
    expect(f.spent()).toBe(1)
    expect(f.calls).toHaveLength(1)
  },
)

it('does not interpret private reasoning and whitespace as a silent decision', async () => {
  const f = await setup('openai', 'native_multi', () => ({ thinking: secret, text: ' \n\t ' }))
  await expect(f.decide()).rejects.toThrow('模型接口未返回有效文本')
  expect(f.spent()).toBe(1)
  expect(f.diagnostics()).not.toContain(secret)
})

it.each(['abstain', '"abstain"', '{"abstain": true}'])('keeps explicit native silence %s', async text => {
  const f = await setup('openai', 'native_multi', () => ({ text }))
  await expect(f.decide()).resolves.toEqual({ abstain: true, ops: [] })
  expect(f.spent()).toBe(1)
})

it('refuses a truncated native response even if its text looks like explicit silence', async () => {
  const f = await setup('openai', 'native_multi', () => ({ text: 'abstain', stop: 'length' }))
  await expect(f.decide()).rejects.toThrow('模型输出超过 token 上限')
  expect(f.spent()).toBe(1)
})

it.each([{ text: '我已经到家了。' }, { calls: [{ name: 'other', args: {} }] }])(
  'never publishes or silently accepts invalid auto output',
  async answer => {
    const f = await setup('openai', 'native_multi', () => answer)
    await expect(f.decide()).rejects.toThrow('角色输出无效')
    expect(f.spent()).toBe(2)
  },
)
it('limits activities to one batch operation and accepts legacy decisions on batch gateways', async () => {
  const f = await setup('openai', 'batch_single', () => ({ tool: { decision: 'abstain' } }))
  expect(await f.decide(false, { activity: {} })).toEqual({ decision: 'abstain' })
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.ops.maxItems', 16)
  expect(f.calls[0]!.userText).toContain('本步只作一次决定')
  const mixed = await setup('openai', 'batch_single', () => ({ tool: { ops: [express, express] } }))
  await expect(mixed.decide(false, { activity: {} })).rejects.toThrow('只能执行一项')
  expect(mixed.calls).toHaveLength(1)
  expect(await f.decide()).toEqual({ decision: 'abstain' })
  expect(JSON.stringify(f.calls[1]!.body.tools)).toContain('"ops"')
})

it.each(['legacy_single', 'batch_single', 'native_multi'] as const)(
  'preserves the custom transport envelope and schema mode (%s)',
  async mode => {
    const signal = new AbortController().signal
    const actor = brandId('npc', 'CharacterId')
    let seen: WorldJsonObject | undefined
    const channel = officialLlmProvider({
      models: {
        default: {
          decision: {
            protocol: 'openai',
            endpoint: 'http://invalid.invalid',
            model: 'fixture',
            toolProtocolMode: mode,
          },
        },
        characters: {},
      },
      settings: { publicationCharacters: 2000, modelTimeoutSeconds: 5 },
      inspector: new RequestInspector(),
      onCall: () => {},
      onRoleCall: () => {},
      transport: {
        id: 'custom',
        failure: () => {},
        instance: {
          model: 'custom',
          schemaMode: 'native',
          send: async (_, call) => {
            expect(Object.keys(call).sort()).toEqual(['generation', 'messages', 'schema'])
            seen = call.schema
            return { value: mode === 'batch_single' ? { ops: [express, express] } : { decision: 'abstain' } }
          },
        },
      },
    })
    const llm = await channel.open(
      {
        cast: { characterIds: [actor], characterNames: new Map(), locationNames: new Map(), playerName: 'Player' },
      } as never,
      signal,
    )
    const result = await runDecision(
      { llm, presetsPrepare: true, simulate: () => undefined, spendCall: () => {}, trace: () => {} },
      { context: { character: { characterId: actor } }, continuation: false },
      signal,
    )
    if (mode === 'batch_single') {
      expect(seen).toHaveProperty('properties.ops')
      expect(result).toEqual({ abstain: false, ops: [express, express] })
    } else {
      expect(seen).toHaveProperty('oneOf')
      expect(result).toEqual({ decision: 'abstain' })
    }
  },
)

it.each(['native_multi', 'batch_single', 'legacy_single'] as const)(
  'catalog binds nested author keys identically on %s',
  async mode => {
    const args = { choice: '作者选项', arguments: { choice: 7 }, fixed: 'desk' }
    const parameters = {
      bindingId: 'private-binding',
      definitionRef: { id: 'field:pick', version: 1 },
      targetRef: { kind: 'location', id: 'room' },
      arguments: args,
    }
    const row = {
      ...parameters,
      arguments: { fixed: 'desk' },
      toolProjection: { presentation: 'native', name: 'pick' },
      argumentSchema: {
        type: 'object',
        required: ['choice', 'arguments', 'fixed'],
        additionalProperties: false,
        properties: {
          choice: { type: 'string' },
          arguments: { type: 'object', required: ['choice'], properties: { choice: { type: 'integer' } } },
          fixed: { type: 'string', const: 'desk' },
        },
      },
    }
    const op = { kind: 'world_action', actionType: 'interact', parameters }
    const selected = { choice: 2, arguments: { choice: args.choice, arguments: args.arguments } }
    const f = await setup(
      'openai',
      mode,
      () =>
        mode === 'native_multi'
          ? { calls: [{ name: 'pick', args: selected }] }
          : {
              tool:
                mode === 'batch_single'
                  ? { ops: [{ ...op, parameters: selected, callId: 'call_0' }] }
                  : { decision: 'perform', actionType: 'interact', parameters: selected },
            },
      undefined,
      true,
    )
    const result = await f.decide(false, {
      cognition: { asOfWorldSeq: 1 },
      scene: { name: '大厅' },
      affordances: [
        { actionType: 'move', destinations: [{ name: '大厅', locationId: 'hall' }] },
        { actionType: 'interact', interactions: [row] },
      ],
    })
    const actual = turnProposal(result as WorldJsonObject, false)
    expect(actual).toEqual({
      abstain: false,
      ops: [{ ...op, ...(mode === 'legacy_single' ? {} : { callId: 'call_0' }) }],
    })
    expect(f.raw[0]).not.toContain('private-binding')
    if (mode === 'native_multi') {
      const tools = (
        f.calls[0]!.body.tools as { function: { name: string; parameters: { properties: object } } }[]
      ).map(t => t.function)
      expect(Object.keys(tools.find(t => t.name === 'pick')!.parameters.properties)).toEqual(['choice', 'arguments'])
      expect(Object.keys(tools.find(t => t.name === 'move')!.parameters.properties)).toEqual(['choice'])
    }
  },
)
it.each(['openai', 'openai-responses', 'anthropic', 'google'] as const)(
  'catalog rejects a mixed query on the final %s wire',
  async protocol => {
    const f = await setup(protocol, 'native_multi', () => ({
      calls: [query(0), { name: 'express', args: expression }],
    }))
    await expect(f.decide(false, { turnQueries: [lookup] }, false)).rejects.toThrow('查询必须独立成批')
    expect(f.calls).toHaveLength(1)
    const tools = JSON.stringify(f.calls[0]!.body.tools)
    expect(tools).toContain(lookup.name)
    expect(tools).toContain('express')
    expect(f.diagnostics()).not.toContain(signature)
  },
)
it('catalog rejects duplicate ids before a batch can execute', async () => {
  const f = await setup('openai', 'batch_single', () => ({
    tool: { ops: [1, 2].map(() => ({ ...express, callId: 'same' })) },
  }))
  await expect(f.decide(false, {}, false)).rejects.toThrow('callId 缺失或重复')
  expect(f.calls).toHaveLength(1)
})

it.each([400, 422])('HTTP %i rejects once and the next decision still uses pinned native tools', async status => {
  const f = await setup('openai', 'native_multi', call => {
    if (f.calls.length === 1) return { status, body: 'multiple tools not supported' }
    return call.body.tool_choice === 'auto' ? { text: 'abstain' } : { tool: { abstain: true } }
  })
  const first = await f.decide().then(
    () => 'resolved',
    error => String(error),
  )
  const sends = f.spent()
  await f.decide()
  expect({ first, sends, total: f.spent(), wire: f.calls.map(c => c.body.tool_choice) }).toEqual({
    first: expect.stringContaining('HTTP ' + status),
    sends: 1,
    total: 2,
    wire: ['auto', 'auto'],
  })
})

it.each(['openai', 'openai-responses', 'anthropic', 'google'] as const)(
  'keeps the authorized context prefix before continuation tool receipts in automatic frozen mode on %s',
  async protocol => {
    let step = 0
    const f = await setup(
      protocol,
      'native_multi',
      () => {
        step++
        if (step === 1) return { thinking: secret, calls: [{ name: 'move', args: { locationId: 'room' }, signature }] }
        if (step === 2) return { calls: [{ name: 'express', args: {} }] }
        return { calls: [{ name: 'express', args: expression }] }
      },
      undefined,
      true,
      true,
    )
    const character = {
      characterId: 'npc',
      displayName: '阿林',
      portrayal: { summary: '稳定前缀档案：' + '门廊青石苔痕。'.repeat(40) },
    }
    const extra: WorldJsonObject = {
      character,
      cognition: { asOfWorldSeq: 0 },
      scene: { name: '门廊' },
      affordances: [{ actionType: 'move', destinations: [{ name: '书房', locationId: 'room' }] }],
    }
    await f.decide(false, extra)
    completeTurnTools(f.session, [{ status: 'accepted' }])
    expect(await f.decide(true, { ...extra, scene: { name: '书房' } })).toMatchObject({
      abstain: false,
      ops: [express],
    })
    expect(f.calls).toHaveLength(3)
    const firstUserOf = (body: Record<string, unknown>) => {
      if (protocol === 'openai') {
        const list = body.messages as WorldJsonObject[]
        const firstUser = list.find(m => m.role === 'user')
        return typeof firstUser?.content === 'string' ? firstUser.content : ''
      }
      if (protocol === 'openai-responses') {
        const list = body.input as WorldJsonObject[]
        const firstUser = list.find(m => m.role === 'user')
        const content = firstUser?.content
        return typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? String((content[0] as WorldJsonObject)?.text ?? '')
            : ''
      }
      if (protocol === 'anthropic') {
        const list = body.messages as WorldJsonObject[]
        expect(list[0]?.role).toBe('user')
        if (list.length > 1) {
          expect(list[1]?.role).toBe('assistant')
          const blocks = list[2]?.content as WorldJsonObject[] | undefined
          expect(blocks?.[0]?.type).toBe('tool_result')
        }
        const content = list[0]?.content
        return typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? String((content[0] as WorldJsonObject)?.text ?? '')
            : ''
      }
      const list = body.contents as WorldJsonObject[]
      const windowIndex = list.findIndex(
        item =>
          item.role === 'user' &&
          Array.isArray(item.parts) &&
          item.parts.some(
            p =>
              typeof (p as WorldJsonObject).text === 'string' &&
              String((p as WorldJsonObject).text).startsWith('【角色档案】'),
          ),
      )
      const firstToolIndex = list.findIndex(
        item =>
          Array.isArray(item.parts) &&
          item.parts.some(
            p => 'functionCall' in (p as WorldJsonObject) || 'functionResponse' in (p as WorldJsonObject),
          ),
      )
      if (firstToolIndex >= 0) expect(windowIndex).toBeLessThan(firstToolIndex)
      const parts = list[windowIndex]?.parts as WorldJsonObject[] | undefined
      return String(parts?.find(p => typeof p.text === 'string')?.text ?? '')
    }
    const step1Prefix = firstUserOf(f.calls[0]!.body)
    const step2Prefix = firstUserOf(f.calls[1]!.body)
    const step2RepairPrefix = firstUserOf(f.calls[2]!.body)
    expect(step1Prefix.startsWith('【角色档案】')).toBe(true)
    expect(step2Prefix.startsWith('【角色档案】')).toBe(true)
    expect(step2RepairPrefix.startsWith('【角色档案】')).toBe(true)
    // Shared S1-S3 prefix up to 【当前处境】 must survive intact on continuation & repair calls.
    const stableBoundary = step1Prefix.indexOf('\n【当前处境】')
    expect(stableBoundary).toBeGreaterThan(200)
    expect(step2Prefix.slice(0, stableBoundary)).toBe(step1Prefix.slice(0, stableBoundary))
    expect(step2RepairPrefix.slice(0, stableBoundary)).toBe(step1Prefix.slice(0, stableBoundary))
    expect(JSON.stringify(f.calls[1]!.body)).not.toContain('此前步骤的工具调用与回执，已处理。')
    expect(JSON.stringify(f.calls[1]!.body)).toContain('以上是本次唤醒中已经处理的工具调用与回执')
    for (const privateData of [secret, signature]) expect(f.diagnostics()).not.toContain(privateData)
  },
)
