import { expect, it } from 'vitest'
import { prepareToolCall } from './character-turn-call.ts'
import { turnToolDeclarations } from './turn-proposal.ts'
import { ChoiceSequence } from './tool-catalog.ts'
import { singleToolSchema, createChatProvider, type ChatProviderOptions } from './provider.ts'

async function decide(
  calls: Array<[string, string]>,
  options: Partial<ChatProviderOptions> = {},
  numbered = true,
  custom = false,
  withHabit = false,
) {
  const bodies: Array<{ tool_choice: string; thinking?: object; tools: { function: { name: string } }[] }> = []
  const provider = createChatProvider({
    endpoint: new URL('https://api.deepseek.com/chat/completions'),
    model: 'deepseek-flash',
    apiKey: 'fixture',
    ...options,
    fetch: async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      const tool_calls = calls.map(([name, args], index) => ({
        index,
        id: 'call_' + index,
        type: 'function',
        function: { name, arguments: args },
      }))
      const chunk = {
        id: 'fixture',
        choices: [{ index: 0, delta: { role: 'assistant', tool_calls }, finish_reason: 'tool_calls' }],
      }
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  const context = {
    character: { characterId: 'actor' },
    affordances: [],
    ...(withHabit ? { mindPolicies: { activeHabits: [{ habitId: 'fixture', version: 1 }] } } : {}),
    ...(custom
      ? { turnQueries: [{ name: 'abstain', schema: { type: 'object', properties: {} }, description: 'custom' }] }
      : {}),
  }
  const call = prepareToolCall(
    { continuation: false, toolProtocolMode: 'native_multi', context },
    numbered ? new ChoiceSequence() : undefined,
  )
  const payload = await provider.decide(call, new AbortController().signal)
  expect(bodies).toHaveLength(1)
  const body = bodies[0]!
  return { body, names: body.tools.map(t => t.function.name), payload }
}

it('allows an official non-thinking DeepSeek decision to stay silent with a required native tool', async () => {
  for (const thinkingLevel of [undefined, 'off'] as const) {
    const { body, names, payload } = await decide([['abstain', '{}']], thinkingLevel ? { thinkingLevel } : {})
    expect(body).toMatchObject({ tool_choice: 'required', thinking: { type: 'disabled' } })
    expect(names).toContain('express')
    expect(names).toContain('abstain')
    expect(payload).toEqual({ abstain: true, ops: [] })
  }
})

it('declines the whole proposal if silence includes data or is mixed with other calls', async () => {
  expect((await decide([['abstain', '{"text":"hi"}']])).payload).toBeNull()
  expect(
    (
      await decide([
        ['express', '{}'],
        ['abstain', '{}'],
      ])
    ).payload,
  ).toBeNull()
})

it('keeps auto choice for other endpoints, thinking, ordinary requests and custom queries named abstain', async () => {
  for (const result of [
    await decide([['move', '{}']], { endpoint: new URL('https://example.invalid/v1/chat/completions') }),
    await decide([['move', '{}']], { thinkingLevel: 'high' }),
    await decide([['move', '{}']], {}, false),
  ]) {
    expect(result.body.tool_choice).toBe('auto')
    expect(result.names).not.toContain('abstain')
  }
  const custom = await decide([['abstain', '{}']], {}, true, true)
  expect(custom.body.tool_choice).toBe('auto')
  expect(custom.names.filter(n => n === 'abstain')).toHaveLength(1)
  expect(custom.payload).toEqual({
    abstain: false,
    ops: [{ kind: 'query', callId: 'call_0', tool: 'abstain', args: {} }],
  })
})

it('lists exactly the native tools in an actual request with optional tools enabled', async () => {
  const { names } = await decide([['abstain', '{}']], {}, true, false, true)
  const registered = turnToolDeclarations()
    .map(t => t.name)
    .filter(name => name !== 'submit_actions')
  expect(names.toSorted()).toEqual(registered.toSorted())
})

it('projects Gemini limits only on the envelope and preserves nested business fields', () => {
  const author = {
    type: 'object',
    properties: {
      ops: { type: 'array', maxItems: 5, items: { type: 'object' } },
      segments: { type: 'array', maxItems: 8 },
    },
  }
  const items = {
    type: 'object',
    properties: {
      segments: { type: 'array', maxItems: 2000 },
      parameters: { type: 'object', properties: { arguments: author } },
    },
  }
  const schema = { type: 'object', properties: { ops: { type: 'array', maxItems: 16, items } } }
  const original = structuredClone(schema)
  const wire = singleToolSchema(schema, true)
  expect(wire).not.toHaveProperty('properties.ops.maxItems')
  expect(wire).not.toHaveProperty('properties.ops.items.properties.segments.maxItems')
  expect(wire).toHaveProperty(
    'properties.ops.items.properties.parameters.properties.arguments',
    original.properties.ops.items.properties.parameters.properties.arguments,
  )
  expect(schema).toEqual(original)
  const activity = structuredClone(schema)
  activity.properties.ops.maxItems = 1
  expect(singleToolSchema(activity, true)).toHaveProperty('properties.ops.maxItems', 1)
})
