import { expect, it, onTestFinished } from 'vitest'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  RequestInspector,
  completeTurnTools,
  type ProviderProtocol,
  type ToolProtocolMode,
} from '@perspectra/providers/chat'
import { officialLlmProvider } from '@perspectra/providers/llm'
import { runDecision } from '../../apps/host/src/runtime/character-decision.ts'
import { fakeModels, startFakeProvider, type FakeAnswer } from '../support/fake-provider.ts'

const expression = { segments: [{ type: 'speech', text: '雨停了。' }] }
const express = { kind: 'express', ...expression }
const secret = 'PRIVATE_REASONING'
const signature = 'cHJpdmF0ZXNpZ25hdHVyZQ=='

async function setup(protocol: ProviderProtocol, mode: ToolProtocolMode, answer: () => FakeAnswer) {
  const server = await startFakeProvider(protocol, answer)
  onTestFinished(server.close)
  const models = fakeModels(server.endpoint, protocol)
  const inspector = new RequestInspector()
  inspector.configure(true)
  const channel = officialLlmProvider({
    models: { default: { decision: { ...models.default.decision, toolProtocolMode: mode } }, characters: {} },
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
