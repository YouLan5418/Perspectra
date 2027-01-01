import { expect, it, onTestFinished, vi } from 'vitest'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  ChatTransportError,
  RequestInspector,
  completeTurnTools,
  createChatProvider,
  estimateRequestTokens,
  piModel,
  presetCall,
  type ChatCall,
  type ChatCallObservation,
  type ChatProviderOptions,
  type ProviderProtocol,
} from '@perspectra/providers/chat'
import { ChoiceSequence } from '../../packages/providers/src/chat/tool-catalog.ts'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'
import { startFakeProvider, type FakeAnswer } from '../support/fake-provider.ts'

function prepare(extra: WorldJsonObject = {}, menu?: ChoiceSequence) {
  const request = {
    context: { character: { characterId: 'npc' }, cognition: { asOfWorldSeq: 1 }, ...extra },
    continuation: false,
    toolProtocolMode: 'native_multi' as const,
  }
  return presetCall(prepareToolCall(request, menu), {}, request, 'player')
}

async function fixture(
  protocol: ProviderProtocol,
  options: Partial<ChatProviderOptions> = {},
  replies: FakeAnswer[] = [],
) {
  const wire: string[] = []
  const server = await startFakeProvider(protocol, (_call, raw) => {
    wire.push(raw)
    return replies.shift() ?? { text: 'abstain' }
  })
  onTestFinished(server.close)
  const inspector = new RequestInspector()
  inspector.configure(true)
  const observations: ChatCallObservation[] = []
  const measured: [number, number | undefined][] = []
  const target = { model: options.model ?? 'fixture', endpoint: new URL(server.endpoint), protocol }
  const provider = createChatProvider({
    ...target,
    inspector,
    apiKey: 'fixture',
    onCall: entry => observations.push(entry),
    ...options,
  })
  const send = (call: ChatCall, signal = new AbortController().signal, observe?: () => void, session = {}) =>
    provider.decide(call, signal, {
      session,
      activation: signal,
      check: () => signal.throwIfAborted(),
      spend: () => {},
      observeInput: (input, capacity) => {
        measured.push([input, capacity])
        observe?.()
      },
    })
  return { send, wire, measured, observations, inspector, model: piModel(target) }
}

it.each(['openai', 'anthropic', 'google'] as const)(
  'measures the complete %s repair, leaving signed history out of diagnostics',
  async protocol => {
    const secret = 'PRIVATE_REASONING'.repeat(200)
    const signature = Buffer.from('opaque signature'.repeat(120)).toString('base64')
    const f = await fixture(protocol, { preset: { prompt: '表现预设'.repeat(50) } }, [
      { thinking: secret, calls: [{ name: 'express', args: {}, signature }] },
    ])
    const signal = new AbortController().signal
    const call = prepare()
    const session = {}
    await f.send(call, signal, undefined, session)
    completeTurnTools(session, [], false, true)
    await f.send(
      { ...call, formatRepair: true, messages: [...call.messages, { role: 'user', content: '本步未执行，请修正。' }] },
      signal,
      undefined,
      session,
    )
    const requests = f.inspector.snapshot().requests
    expect(f.wire).toHaveLength(2)
    expect(f.wire[1]).toContain('format_error')
    if (protocol === 'openai') expect(f.wire[1]).toContain(secret)
    if (protocol === 'google') expect(f.wire[1]).toContain(signature)
    for (const value of [secret, signature, 'format_error']) expect(JSON.stringify(requests)).not.toContain(value)
    const expected = f.wire.map(raw => estimateRequestTokens(raw))
    console.info('request estimates', protocol, {
      expected,
      inspected: requests.map(r => r.estimatedBodyTokens),
      observed: f.measured.map(([n]) => n),
    })
    expect.soft(f.measured).toEqual(expected.map(n => [n, undefined]))
    expect(requests.map(r => r.estimatedBodyTokens)).toEqual(expected)
    expect(requests.map(r => r.estimatedToolTokens)).toEqual(
      f.wire.map(raw => estimateRequestTokens(JSON.stringify(JSON.parse(raw).tools))),
    )
  },
)

it.each(['openai', 'openai-responses', 'anthropic', 'google'] as const)(
  'uses the final frozen %s window after dropping optional history, even without inspection',
  async protocol => {
    const f = await fixture(protocol, {
      model: 'gpt-4',
      epoch: {
        softLimitTokens: 6000,
        read: () => ({
          scope: 'scene',
          sources: [{ sourceSeq: 1 } as ContextSourceRef],
          changes: [],
          activeHabits: [],
          activeSentinels: [],
          invalidated: false,
          valid: () => true,
        }),
      },
    })
    f.inspector.configure(false)
    const history = '旧'.repeat(10000)
    const call = prepare(
      {
        observations: [{ sourceSeq: 1, value: { content: { text: history } } }],
        stimulus: [{ content: { text: '必需刺激' } }],
      },
      new ChoiceSequence(),
    )
    expect(call.messages[1]!.content).toContain(history)
    await f.send(call)
    expect(f.wire[0]).not.toContain(history)
    expect(f.wire[0]).toContain('必需刺激')
    const tokens = estimateRequestTokens(f.wire[0]!)
    expect(tokens).toBeLessThanOrEqual(6000)
    expect(f.observations[0]!.segments?.requestTokens).toBe(tokens)
    const body = JSON.parse(f.wire[0]!)
    const output =
      protocol === 'google' ? body.generationConfig.maxOutputTokens : (body.max_output_tokens ?? body.max_tokens)
    expect(output).toBe(2048)
    expect(f.measured).toEqual([[tokens, f.model.contextWindow - output]])
    expect(f.inspector.snapshot().requests).toEqual([])
  },
)

it('allows equality and stops one estimated input token over capacity before any HTTP attempt', async () => {
  const f = await fixture('openai', { model: 'gpt-4', maxOutputTokens: 1 })
  await f.send(prepare({ note: '' }))
  const capacity = f.model.contextWindow - 1
  const fill = capacity - estimateRequestTokens(f.wire[0]!)
  expect(fill).toBeGreaterThan(0)
  await f.send(prepare({ note: '界'.repeat(fill) }))
  expect(estimateRequestTokens(f.wire[1]!)).toBe(capacity)
  const failed = f.send(prepare({ note: '界'.repeat(fill + 1) }))
  await expect(failed).rejects.toThrow(/估算.*上下文/)
  await expect(failed).rejects.toBeInstanceOf(ChatTransportError)
  await expect(failed).rejects.toMatchObject({ limit: 'context' })
  expect(f.measured.slice(1)).toEqual([
    [capacity, capacity],
    [capacity + 1, capacity],
  ])
  expect(f.wire).toHaveLength(2)
  expect(f.observations.at(-1)).toMatchObject({ status: 'failed', httpAttempts: 0, preflightLimit: 'context' })
  expect(f.inspector.snapshot().requests).toHaveLength(2)
})

it('counts the tool result even when the next logical window is small', async () => {
  const f = await fixture('openai', { model: 'gpt-4', maxOutputTokens: 1 }, [{ calls: [{ name: 'lookup', args: {} }] }])
  const signal = new AbortController().signal
  const call = prepare({
    turnQueries: [{ name: 'lookup', description: '查询', schema: { type: 'object', properties: {} } }],
  })
  const session = {}
  await f.send(call, signal, undefined, session)
  completeTurnTools(session, [{ callId: 'call_0', status: 'accepted', value: '历史结果'.repeat(2500) }])
  await expect(f.send(call, signal, undefined, session)).rejects.toThrow(/估算.*上下文/)
  expect(f.measured[1]![0]).toBeGreaterThan(f.model.contextWindow)
  expect(f.wire).toHaveLength(1)
  expect(f.observations.at(-1)).toMatchObject({ status: 'failed', httpAttempts: 0 })
})

it('never treats SDK defaults for an alias as catalog limits', async () => {
  const alias = await fixture('openai', { model: 'fixture', maxOutputTokens: 128001 })
  await alias.send(prepare())
  expect(alias.wire).toHaveLength(1)
  expect(alias.measured).toEqual([[estimateRequestTokens(alias.wire[0]!), undefined]])
})

it('rejects an excessive output reservation before HTTP and honors the prepared override', async () => {
  const f = await fixture('openai', { model: 'gpt-4-turbo', maxOutputTokens: 4097 })
  expect(f.model.maxTokens).toBe(4096)
  await expect(f.send(prepare())).rejects.toThrow(/输出.*上限/)
  expect(f.wire).toHaveLength(0)
  expect(f.observations.at(-1)).toMatchObject({ status: 'failed', httpAttempts: 0, preflightLimit: 'output' })
  await f.send({ ...prepare(), maxOutputTokens: 2048 })
  expect(f.wire).toHaveLength(1)
  expect(f.measured.at(-1)?.[1]).toBe(f.model.contextWindow - 2048)
})

it('retains caller cancellation during measurement and never dispatches a stopped request', async () => {
  const f = await fixture('openai')
  const owner = new AbortController()
  const stopped = new Error('cancelled during measurement')
  await expect(f.send(prepare(), owner.signal, () => owner.abort(stopped))).rejects.toBe(stopped)
  await expect(f.send(prepare(), owner.signal)).rejects.toBe(stopped)
  expect(f.measured).toHaveLength(1)
  expect(f.observations.every(row => !('preflightLimit' in row))).toBe(true)
  expect(f.wire).toHaveLength(0)
  expect(f.inspector.snapshot().requests).toHaveLength(0)
})

// Inspect the SDK's own preflight argument. A successful HTTP assertion alone cannot
// distinguish reassembly from writing through the SDK's nested message references.
const probe = vi.hoisted(() => {
  const snapshots: boolean[] = []
  function instrument<T extends Record<string, () => import('@earendil-works/pi-ai').ProviderStreams>>(sdk: T) {
    return Object.fromEntries(
      Object.entries(sdk).map(([name, create]) => [
        name,
        () => {
          const streams = create()
          const streamSimple: typeof streams.streamSimple = (model, ctx, options) => {
            const hook = options?.onPayload
            return streams.streamSimple(model, ctx, {
              ...options,
              onPayload: async (raw, target) => {
                const body = raw as Record<string, unknown>
                const original = () => JSON.stringify(body.messages ?? body.input ?? body.contents)
                const before = original()
                try {
                  return await hook?.(raw, target)
                } finally {
                  snapshots.push(before === original())
                }
              },
            })
          }
          return { ...streams, streamSimple }
        },
      ]),
    )
  }
  return { snapshots, instrument }
})
vi.mock('@earendil-works/pi-ai/api/openai-completions.lazy', async load =>
  probe.instrument(await load<Parameters<typeof probe.instrument>[0]>()),
)
vi.mock('@earendil-works/pi-ai/api/openai-responses.lazy', async load =>
  probe.instrument(await load<Parameters<typeof probe.instrument>[0]>()),
)
vi.mock('@earendil-works/pi-ai/api/anthropic-messages.lazy', async load =>
  probe.instrument(await load<Parameters<typeof probe.instrument>[0]>()),
)
vi.mock('@earendil-works/pi-ai/api/google-generative-ai.lazy', async load =>
  probe.instrument(await load<Parameters<typeof probe.instrument>[0]>()),
)

it.each([false, true])('D3 native contract on the final wire, numbered=%s', async numbered => {
  const f = await fixture('openai')
  await f.send(
    prepare(
      {
        mindPolicies: { activeHabits: [{ habitId: 'morning', version: 1 }] },
        affordances: [{ actionType: 'move', destinations: [{ locationId: 'hall', name: '前厅' }] }],
      },
      numbered ? new ChoiceSequence() : undefined,
    ),
  )
  const { messages, tools } = JSON.parse(f.wire[0]!)
  const system = messages[0].content as string
  const count = system.match(/\p{Script=Han}/gu)?.length ?? 0
  console.info('native system', { numbered, count, characters: system.length })
  expect(count).toBeGreaterThanOrEqual(400)
  expect.soft(count).toBeLessThanOrEqual(650)
  expect.soft(system.length).toBeLessThanOrEqual(650)
  expect(tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(
    expect.arrayContaining(['express', 'retire_habit', 'move']),
  )
  const visible = JSON.stringify([messages, tools])
  expect
    .soft(visible.match(/\b(?:publish|perform|ops|replaceState|priorDeltas|deltas|decision=retire_habit)\b/g))
    .toBeNull()
  if (!numbered) expect(visible.match(/\b(?:actionIndex|choice)\b/g)).toBeNull()
})

it.each(['openai', 'openai-responses', 'anthropic', 'google'] as const)(
  'D3 immutable %s windows preflight before the only send',
  async protocol => {
    const f = await fixture(protocol, {
      model: 'gpt-4',
      maxOutputTokens: 1,
      epoch: {
        softLimitTokens: 5200,
        read: () => ({
          scope: 'same',
          sources: [{ sourceSeq: 1 } as ContextSourceRef],
          changes: [],
          activeHabits: [],
          activeSentinels: [],
          invalidated: false,
          valid: () => true,
        }),
      },
    })
    probe.snapshots.length = 0
    for (const [i, size] of [10, 9000, 10].entries()) {
      const call = prepare(
        {
          observations: [{ sourceSeq: 1, value: { content: { text: '旧'.repeat(size) } } }],
          stimulus: [{ content: { text: '保留🧭\n"\\' + (i === 2 ? '必'.repeat(9000) : '') } }],
        },
        new ChoiceSequence(),
      )
      const original = structuredClone(call.messages)
      const send = f.send(call)
      if (i === 2) await expect(send).rejects.toMatchObject({ limit: 'context' })
      else await send
      expect(call.messages).toEqual(original)
      expect(f.wire).toHaveLength(Math.min(i + 1, 2))
    }
    expect(f.wire[0]).toContain('旧'.repeat(10))
    expect(f.wire[1]).not.toContain('旧'.repeat(10))
    for (const [i, raw] of f.wire.entries()) {
      expect(raw).toContain('保留🧭')
      expect(f.measured[i]![0]).toBe(estimateRequestTokens(raw))
      expect(f.observations[i]!.segments!.requestTokens).toBe(estimateRequestTokens(raw))
    }
    expect(f.measured).toHaveLength(3)
    expect(f.inspector.snapshot().requests).toHaveLength(2)
    expect(probe.snapshots.length).toBeGreaterThanOrEqual(3)
    expect(probe.snapshots.every(Boolean)).toBe(true)
  },
)
