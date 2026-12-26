import { expect, it, onTestFinished } from 'vitest'
import { brandId, type ActivityPolicy, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  RequestInspector,
  completeTurnTools,
  type ProviderProtocol,
  type ToolProtocolMode,
} from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { validateActivityDecision } from '../../apps/host/src/gameplay/activity-projection.ts'
import { runDecision } from '../../apps/host/src/runtime/character-decision.ts'
import { fakeModels, startFakeProvider, type FakeAnswer } from '../support/fake-provider.ts'

const expression = { segments: [{ type: 'speech', text: '雨停了。' }] }
const express = { kind: 'express', ...expression }
const secret = 'PRIVATE_REASONING'
const signature = 'cHJpdmF0ZXNpZ25hdHVyZQ=='

async function setup(
  protocol: ProviderProtocol,
  mode: ToolProtocolMode | undefined,
  answer: () => FakeAnswer,
  model?: string,
) {
  const server = await startFakeProvider(protocol, answer)
  onTestFinished(server.close)
  const models = fakeModels(server.endpoint, protocol, model)
  const { toolProtocolMode: _fixture, ...target } = models.default.decision
  const inspector = new RequestInspector()
  inspector.configure(true)
  const channel = officialLlmProvider({
    models: { default: { decision: mode ? { ...target, toolProtocolMode: mode } : target }, characters: {} },
    inspector,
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
  const recorded: unknown[] = []
  let spent = 0
  const decide = (continuation = false, extra: WorldJsonObject = {}, retry = true) =>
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
      signal,
      () => retry,
    )
  return {
    signal,
    decide,
    calls: server.calls,
    spent: () => spent,
    diagnostics: () => JSON.stringify([inspector.snapshot(), recorded]),
  }
}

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
      expect(body.tools).toHaveProperty(root + 'segments.items.properties.text.maxLength', 3000)
      expect(body.tools).toHaveProperty(root + 'segments.minItems', 1)
      expect(JSON.stringify(body.tools)).not.toContain('"maxItems":3000')
      if (mode === 'batch_single') expect(body.tools).toHaveProperty(root + 'ops.maxItems', 16)
    }
    expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.before.properties.segments')
    if (mode === 'legacy_single')
      expect(f.calls[1]!.body.tools).toHaveProperty('0.function.parameters.properties.decision', {
        type: 'string',
        enum: ['publish'],
      })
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
    expect(body.tools).toHaveProperty(fields + 'parameters.properties.targetRef.required', ['kind', 'id'])
    expect(body.tools).toHaveProperty(fields + 'parameters.properties.definitionRef.required', ['id', 'version'])
    expect(body.tools).toHaveProperty(fields + 'tool.enum', ['recall_observations'])
    expect(body.tools).toHaveProperty(fields + 'op.enum', ['retire_habit'])
  }
})

const fixedDialogue = { speech: 'choices' as const, speechChoices: ['是'], narration: false }
const activityPolicy: ActivityPolicy = { ...fixedDialogue, move: false, interactions: [], operations: [] }
const activitySpeech = { decision: 'publish', segments: [{ type: 'speech', text: '是' }] }

it.each([false, true])('accepts an activity publication with endTurn=%s through final validation', async endTurn => {
  const proposal = { ...activitySpeech, endTurn }
  const f = await setup('openai', undefined, () => ({ tool: proposal }))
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
  const f = await setup('openai', undefined, () => ({ tool: { decision: 'abstain' } }))
  await f.decide(false, {
    activity: {},
    expressionPolicy: { speech: 'choices', speechChoices: ['是'], narration: false },
  })
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.parameters.properties.segments.maxItems', 1)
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

it('rebuilds each rejected protocol once and remembers the fallback for this role', async () => {
  let n = 0
  const f = await setup('openai', undefined, () =>
    ++n <= 2 ? unsupported : { tool: { decision: 'publish', ...expression } },
  )
  expect(await f.decide(false, { turnLimits: { readSteps: 2 }, turnQueries: [] })).toMatchObject({
    decision: 'publish',
  })
  expect(await f.decide()).toMatchObject({ decision: 'publish' })
  expect(f.spent()).toBe(4)
  expect(f.calls[0]!.body.tools).toHaveProperty('0.function.name', 'express')
  expect(f.calls[1]!.body.tools).toHaveProperty('0.function.parameters.properties.ops')
  for (const { body } of f.calls.slice(2)) {
    expect(JSON.stringify(body.messages)).not.toContain('turnQueries')
    expect(body.tools).toHaveProperty('0.function.name', 'submit_actions')
    expect(body.tools).not.toHaveProperty('0.function.parameters.properties.ops')
  }
})

it.each([
  [undefined, true, 429, 'tools not supported'],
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

it('repairs a premature endTurn before any operation and preserves a valid choice', async () => {
  let first = true
  const f = await setup('openai', 'native_multi', () => {
    const calls = [{ name: 'express', args: { ...expression, endTurn: true } }]
    if (!first) return { calls }
    first = false
    return { calls: [...calls, { name: 'move', args: { locationId: 'room' } }] }
  })
  expect(await f.decide()).toMatchObject({ ops: [{ kind: 'express', endTurn: true }] })
  expect(f.calls).toHaveLength(2)
  expect(JSON.stringify(f.calls[1]!.body.messages)).toContain('最后一项')
})

it.each(['openai', 'anthropic', 'google'] as const)(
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
    const proposal = await f.decide()
    expect(proposal).toMatchObject({
      abstain: false,
      ops: [
        { ...express, callId: expect.any(String) },
        { kind: 'world_action', actionType: 'move' },
      ],
    })
    completeTurnTools(f.signal, [{ status: 'accepted' }, { status: 'skipped', reason: 'test_skip' }])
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
    completeTurnTools(f.signal, [], true)
    await f.decide(true)
    expect(JSON.stringify(f.calls[2]!.body)).not.toMatch(
      /test_skip|PRIVATE_REASONING|functionResponse|tool_use_id|tool_call_id/,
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
    completeTurnTools(f.signal, [{ status: 'accepted' }, { status: 'rejected' }])
    await f.decide(true)
    const results = (f.calls[2]!.body.messages as WorldJsonObject[]).filter(m => m.role === 'tool')
    if (mode === 'batch_single')
      expect(JSON.parse(String(results.at(-1)?.content))).toEqual({
        receipts: [{ status: 'accepted' }, { status: 'rejected' }],
      })
  },
)

it.each(['openai', 'anthropic', 'google'] as const)(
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
it('keeps activities on the single tool and accepts legacy decisions on batch gateways', async () => {
  const f = await setup('openai', 'batch_single', () => ({ tool: { decision: 'abstain' } }))
  expect(await f.decide(false, { activity: {} })).toEqual({ decision: 'abstain' })
  expect(JSON.stringify(f.calls[0]!.body.tools)).not.toContain('"ops"')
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
