import {
  ChatTransportError,
  RequestInspector,
  createChatProvider,
  testTextCall,
  type ChatCallObservation,
  type ChatProviderOptions,
  type ProviderProtocol,
} from '@perspectra/providers/chat'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startFakeProvider, streamingFetch, type FakeAnswer, type FakeProviderCall } from '../support/fake-provider.ts'

const call = {
  messages: [
    { role: 'system', content: 'portray exactly one character' },
    { role: 'user', content: '{"context":{"scene":"tavern"}}' },
  ],
  schema: { type: 'object', additionalProperties: false, properties: { decision: { type: 'string' } } },
  description: 'Decide whether to respond.',
  inspection: {
    characterId: 'character:a',
    continuation: false,
    sources: [
      { source: 'core', name: '角色契约' },
      { source: 'context', name: '授权上下文' },
    ],
  },
}
const proposal = { decision: 'abstain' }
const protocols = ['openai', 'openai-responses', 'anthropic', 'google'] as const
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  while (closers.length) await closers.pop()!()
})

async function provider(
  protocol: ProviderProtocol,
  answer: (call: FakeProviderCall) => FakeAnswer,
  options: Partial<ChatProviderOptions> = {},
) {
  const server = await startFakeProvider(protocol, answer)
  closers.push(server.close)
  const observations: ChatCallObservation[] = []
  const chat = createChatProvider({
    protocol,
    endpoint: new URL(server.endpoint),
    model: 'fixture',
    maxOutputTokens: 512,
    onCall: o => observations.push(o),
    ...options,
  })
  return { chat, server, observations }
}
const decide = (chat: { decide: (c: typeof call, s: AbortSignal) => Promise<unknown> }) =>
  chat.decide(call, new AbortController().signal)

describe('the pi-ai adapter on the wire', () => {
  for (const protocol of protocols)
    it(`${protocol}: carries an OpenCode Go session header across calls without putting it in the prompt`, async () => {
      const { chat, server } = await provider(protocol, () => ({ tool: proposal }), {
        cacheMode: 'opencode-go',
        apiKey: 'offline-fixture',
      })
      await decide(chat)
      await decide(chat)
      const key = server.calls[0]!.headers['x-opencode-session']
      expect(key).toMatch(/^[a-f0-9-]{36}$/)
      expect(server.calls[1]!.headers['x-opencode-session']).toBe(key)
      expect(server.calls[0]!.headers['user-agent']).toBe('Perspectra')
      expect(JSON.stringify(server.calls[0]!.body)).not.toContain(key!)
      expect(JSON.stringify(server.calls[0]!.body)).not.toContain('cache_control')
    })

  for (const protocol of ['openai', 'anthropic'] as const)
    it(`${protocol}: uses OpenRouter's own session field and a stable prefix for canonical Claude models`, async () => {
      const { chat, server } = await provider(protocol, () => ({ tool: proposal }), {
        cacheMode: 'openrouter',
        model: 'anthropic/claude-sonnet-4.6',
      })
      await decide(chat)
      await decide(chat)
      const key = (index: number) =>
        protocol === 'openai' ? server.calls[index]!.body.session_id : server.calls[index]!.headers['x-session-id']
      expect(key(0)).toMatch(/^[a-f0-9-]{36}$/)
      expect(key(1)).toBe(key(0))
      expect(JSON.stringify(server.calls[0]!.body)).toContain('cache_control')
      expect(server.calls[0]!.body).not.toHaveProperty('prompt_cache_key')
      const userMessages = (server.calls[0]!.body.messages as { role: string }[]).filter(m => m.role === 'user')
      expect(JSON.stringify(userMessages)).not.toContain('cache_control')
    })

  it('does not invent cache markers for an OpenRouter model alias with no declared explicit-cache behavior', async () => {
    const { chat, server } = await provider('openai', () => ({ tool: proposal }), {
      cacheMode: 'openrouter',
      model: 'custom-alias',
    })
    await decide(chat)
    expect(server.calls[0]!.body.session_id).toMatch(/^[a-f0-9-]{36}$/)
    expect(JSON.stringify(server.calls[0]!.body)).not.toContain('cache_control')
  })

  it('leaves a checked official endpoint passive when explicitly requested', async () => {
    let body: Record<string, unknown> | undefined
    const chat = createChatProvider({
      endpoint: new URL('https://api.deepseek.com/chat/completions'),
      model: 'deepseek-flash',
      cacheMode: 'passive',
      apiKey: 'offline-fixture',
      fetch: streamingFetch(async (_url, init) => {
        body = JSON.parse(String(init!.body))
        return new Response(JSON.stringify({ message: { content: JSON.stringify(proposal) } }))
      }),
    })
    await decide(chat)
    expect(body).not.toHaveProperty('user_id')
    expect(body).not.toHaveProperty('prompt_cache_key')
  })

  for (const protocol of ['openai', 'anthropic'] as const)
    it(`${protocol}: caches only the leading system prefix without changing authorized messages`, async () => {
      const inspector = new RequestInspector()
      inspector.configure(true)
      const { chat, server } = await provider(protocol, () => ({ tool: proposal }), { cacheMode: 'prefix', inspector })
      await decide(chat)
      const body = server.calls[0]!.body
      const messages = body.messages as { role: string; content: unknown }[]
      expect(messages.findLast(m => m.role === 'user')!.content).toEqual(call.messages[1]!.content)
      const system = protocol === 'anthropic' ? body.system : messages[0]!.content
      expect(JSON.stringify(system)).toContain('"cache_control":{"type":"ephemeral"}')
      expect(JSON.stringify(messages.filter(m => m.role === 'user'))).not.toContain('cache_control')
      expect(inspector.snapshot().requests[0]!.messages.map(m => ({ role: m.role, content: m.content }))).toEqual(
        call.messages,
      )
      expect(inspector.snapshot().requests[0]!.cacheMode).toBe('prefix')
    })

  for (const protocol of ['openai', 'anthropic'] as const)
    it(`${protocol}: sends the DeepSeek isolation field without opting into Claude cache writes`, async () => {
      const bodies: Record<string, unknown>[] = []
      const chat = createChatProvider({
        protocol,
        endpoint: new URL(
          protocol === 'openai'
            ? 'https://api.deepseek.com/chat/completions'
            : 'https://api.deepseek.com/anthropic/v1/messages',
        ),
        model: 'deepseek-flash',
        cacheMode: 'deepseek-user',
        apiKey: 'offline-fixture',
        fetch: streamingFetch(async (_url, init) => {
          bodies.push(JSON.parse(String(init!.body)))
          return new Response(
            JSON.stringify(
              protocol === 'openai'
                ? { message: { content: JSON.stringify(proposal) } }
                : { content: [{ type: 'tool_use', id: 'tool_fixture', name: 'submit_actions', input: proposal }] },
            ),
          )
        }),
      })
      await decide(chat)
      await decide(chat)
      const key = (body: Record<string, unknown>) =>
        protocol === 'openai' ? body.user_id : (body.metadata as Record<string, unknown>).user_id
      expect(key(bodies[0]!)).toMatch(/^[a-f0-9-]{36}$/)
      expect(key(bodies[1]!)).toBe(key(bodies[0]!))
      expect(JSON.stringify(bodies)).not.toContain('cache_control')
      expect(JSON.stringify(bodies[0]!.messages)).not.toContain(key(bodies[0]!) as string)
    })

  it('keeps SDK cache counts and total input even with private request capture disabled', async () => {
    const inspector = new RequestInspector()
    let observation: ChatCallObservation | undefined
    const base = { id: 'cached', object: 'chat.completion.chunk', created: 0, model: 'fixture' }
    const chunks = [
      {
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify(proposal) }, finish_reason: 'stop' }],
      },
      {
        ...base,
        choices: [],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 20,
          total_tokens: 1020,
          prompt_cache_hit_tokens: 800,
          prompt_tokens_details: { cache_write_tokens: 50 },
        },
      },
    ]
    const chat = createChatProvider({
      endpoint: new URL('https://offline.example/v1/chat/completions'),
      model: 'fixture',
      inspector,
      onCall: value => {
        observation = value
      },
      fetch: async () =>
        new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
    })
    const usage = {
      inputTokens: 1000,
      uncachedInputTokens: 150,
      cacheReadTokens: 800,
      cacheWriteTokens: 50,
      outputTokens: 20,
      totalTokens: 1020,
      source: 'sdk',
    }
    await decide(chat)
    expect(observation!.usage).toEqual(usage)
    expect(inspector.snapshot().requests).toEqual([])
    inspector.configure(true)
    await decide(chat)
    expect(inspector.snapshot().requests[0]!.usage).toEqual(usage)
  })

  it('openai forces the decision tool and carries the key only in its header', async () => {
    const { chat, server } = await provider('openai', () => ({ tool: proposal }), { apiKey: 'secret-value' })
    expect(await decide(chat)).toEqual(proposal)
    const { body, headers } = server.calls[0]!
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'submit_actions' } })
    expect((body.tools as { function: { parameters: unknown } }[])[0]!.function.parameters).toEqual(call.schema)
    expect(body.max_tokens).toBe(512)
    expect((body.messages as { role: string }[]).map(m => m.role)).toEqual(['system', 'user'])
    expect(headers.authorization).toBe('Bearer secret-value')
    expect(JSON.stringify(body)).not.toContain('secret-value')
  })

  for (const protocol of ['openai', 'openai-responses', 'anthropic'] as const)
    it(`${protocol}: a keyless connection sends no auth header`, async () => {
      const { chat, server } = await provider(protocol, () => ({ tool: proposal }))
      expect(await decide(chat)).toEqual(proposal)
      const { headers } = server.calls[0]!
      expect([headers.authorization, headers['x-api-key'], headers['x-goog-api-key']]).toEqual([
        undefined,
        undefined,
        undefined,
      ])
    })

  for (const protocol of protocols)
    it(`${protocol}: unset thinking sends no thinking fields`, async () => {
      const { chat, server } = await provider(protocol, () => ({ tool: proposal }), { apiKey: 'k' })
      await decide(chat)
      const body = server.calls[0]!.body
      expect(body.thinking).toBeUndefined()
      expect(body.reasoning_effort).toBeUndefined()
      expect(body.reasoning).toBeUndefined()
      expect(body.enable_thinking).toBeUndefined()
      expect((body.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig).toBeUndefined()
    })

  it('explicit off sends the protocol’s own disable', async () => {
    const { chat, server } = await provider('anthropic', () => ({ tool: proposal }), { thinkingLevel: 'off' })
    await decide(chat)
    expect((server.calls[0]!.body.thinking as { type: string }).type).toBe('disabled')
  })

  it('sends a stateless Responses request with a flat function, preserves preset order and reports cached usage', async () => {
    const inspector = new RequestInspector()
    inspector.configure(true)
    const { chat, server, observations } = await provider('openai-responses', () => ({ tool: proposal }), {
      inspector,
      apiKey: 'test-only',
      cacheMode: 'prompt-key',
      preset: { topP: 0.7, temperature: 0.4 },
      thinkingLevel: 'off',
    })
    const messages = [...call.messages, { role: 'system', content: 'after user' }, { role: 'user', content: 'go' }]
    expect(await chat.decide({ ...call, messages }, new AbortController().signal)).toEqual(proposal)
    const { body, headers, path } = server.calls[0]!
    expect(path).toBe('/v1/responses')
    expect(headers.authorization).toBe('Bearer test-only')
    expect(body).toMatchObject({
      stream: true,
      store: false,
      max_output_tokens: 512,
      tool_choice: { type: 'function', name: 'submit_actions' },
      parallel_tool_calls: false,
      tools: [{ type: 'function', name: 'submit_actions', strict: false, parameters: call.schema }],
      reasoning: { effort: 'none' },
      temperature: 0.4,
      top_p: 0.7,
      prompt_cache_key: expect.any(String),
    })
    expect((body.input as { role: string }[]).map(m => m.role)).toEqual(['developer', 'user', 'developer', 'user'])
    for (const key of ['messages', 'max_tokens', 'stream_options', 'previous_response_id', 'conversation'])
      expect(body).not.toHaveProperty(key)
    expect(observations[0]).toMatchObject({
      usageReported: true,
      httpAttempts: 1,
      usage: { inputTokens: 11, uncachedInputTokens: 7, cacheReadTokens: 4, outputTokens: 7, totalTokens: 18 },
    })
    expect(inspector.snapshot().requests[0]?.usage).toEqual(observations[0]?.usage)
    expect(JSON.stringify([body, inspector.snapshot(), observations])).not.toContain('test-only')
  })

  it('keeps tools at the top level on catalog Responses models and separates intent from character settings', async () => {
    const server = await startFakeProvider('openai-responses', () => ({ tool: proposal }))
    closers.push(server.close)
    const chat = createChatProvider({
      protocol: 'openai-responses',
      endpoint: new URL('https://api.openai.com/v1/responses'),
      model: 'gpt-5.4',
      preset: { temperature: 0.8, topP: 0.9 },
      thinkingLevel: 'low',
      fetch: (url, init) => {
        expect(String(url)).toBe('https://api.openai.com/v1/responses')
        expect(init?.redirect).toBe('error')
        return fetch(server.endpoint, init)
      },
    })
    await decide(chat)
    const body = server.calls[0]!.body
    expect(body).toMatchObject({
      reasoning: { effort: 'low' },
      include: ['reasoning.encrypted_content'],
      max_output_tokens: 8192,
      tools: [{ type: 'function', name: 'submit_actions', strict: false }],
      prompt_cache_key: expect.any(String),
    })
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('top_p')
    expect(JSON.stringify(body.input)).not.toContain('additional_tools')
    await chat.dispatch(
      { sourceText: 'hello', responseSchema: call.schema },
      { modelId: 'gpt-4.1', timeoutMs: 5000 },
      new AbortController().signal,
    )
    const intent = server.calls[1]!.body
    expect(intent).toMatchObject({ model: 'gpt-4.1', max_output_tokens: 1024, store: false })
    for (const key of ['prompt_cache_key', 'reasoning', 'temperature', 'top_p']) expect(intent).not.toHaveProperty(key)
  })

  it('rejects unsupported Responses preset fields before sending', async () => {
    for (const preset of [{ presencePenalty: 0.2 }, { frequencyPenalty: 0.1 }, { stop: ['END'] }]) {
      const { chat, server } = await provider('openai-responses', () => ({ tool: proposal }), { preset })
      await expect(decide(chat)).rejects.toThrow('OpenAI Responses')
      expect(server.calls).toHaveLength(0)
    }
  })

  it('explicit off sends reasoning_effort none for an unknown OpenAI-compatible model', async () => {
    const { chat, server } = await provider('openai', () => ({ tool: proposal }), { thinkingLevel: 'off' })
    await decide(chat)
    expect(server.calls[0]!.body.reasoning_effort).toBe('none')
  })

  it('OpenRouter leaves thinking unset unless the player explicitly switches it off', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetch = streamingFetch(async (_url, init) => {
      bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>)
      return new Response(JSON.stringify({ message: { content: JSON.stringify(proposal) } }))
    })
    for (const level of [undefined, 'off'] as const) {
      const chat = createChatProvider({
        endpoint: new URL('https://openrouter.ai/api/v1/chat/completions'),
        model: 'fixture',
        fetch,
        ...(level === undefined ? {} : { thinkingLevel: level }),
      })
      await decide(chat)
    }
    expect(bodies[0]!.reasoning).toBeUndefined()
    expect(bodies[1]!.reasoning).toEqual({ effort: 'none' })
    expect(bodies[1]!.reasoning_effort).toBeUndefined()
  })

  it('a thinking level raises the output ceiling to its floor', async () => {
    const { chat, server } = await provider('openai', () => ({ tool: proposal }), { thinkingLevel: 'low' })
    await decide(chat)
    expect(server.calls[0]!.body.max_tokens).toBeGreaterThanOrEqual(8192)
  })

  it('anthropic keeps auto tool choice; google keeps ANY with the tool name', async () => {
    const anthropic = await provider('anthropic', () => ({ tool: proposal }))
    await decide(anthropic.chat)
    expect((anthropic.server.calls[0]!.body.tool_choice as { type: string }).type).toBe('auto')
    const google = await provider('google', () => ({ tool: proposal }), { apiKey: 'k' })
    await decide(google.chat)
    expect((google.server.calls[0]!.body.toolConfig as Record<string, unknown>).functionCallingConfig).toEqual({
      mode: 'ANY',
      allowedFunctionNames: ['submit_actions'],
    })
  })

  it('carries preset sampling on each protocol and refuses Anthropic penalties', async () => {
    const preset = { topP: 0.9, frequencyPenalty: 0.1, presencePenalty: 0.2, stop: ['END'] }
    const openai = await provider('openai', () => ({ tool: proposal }), { preset })
    await decide(openai.chat)
    expect(openai.server.calls[0]!.body).toMatchObject({
      top_p: 0.9,
      frequency_penalty: 0.1,
      presence_penalty: 0.2,
      stop: ['END'],
    })
    const anthropic = await provider('anthropic', () => ({ tool: proposal }), { preset: { topP: 0.9, stop: ['END'] } })
    await decide(anthropic.chat)
    expect(anthropic.server.calls[0]!.body).toMatchObject({ top_p: 0.9, stop_sequences: ['END'] })
    const refused = await provider('anthropic', () => ({ tool: proposal }), { preset })
    await expect(decide(refused.chat)).rejects.toThrow('Anthropic 不支持 frequencyPenalty / presencePenalty')
    const google = await provider('google', () => ({ tool: proposal }), {
      apiKey: 'k',
      preset: { topP: 0.9, stop: ['END'] },
    })
    await decide(google.chat)
    expect(google.server.calls[0]!.body.generationConfig).toMatchObject({ topP: 0.9, stopSequences: ['END'] })
  })

  it('anthropic drops temperature and top_p while thinking', async () => {
    const { chat, server } = await provider('anthropic', () => ({ tool: proposal }), {
      thinkingLevel: 'low',
      preset: { temperature: 0.7, topP: 0.9 },
    })
    await decide(chat)
    expect(server.calls[0]!.body.temperature).toBeUndefined()
    expect(server.calls[0]!.body.top_p).toBeUndefined()
  })

  for (const protocol of protocols) {
    it(`${protocol}: prose is returned as the model stated it`, async () => {
      const { chat } = await provider(protocol, () => ({ text: 'I would rather not.' }), { apiKey: 'k' })
      expect(await decide(chat)).toBe('I would rather not.')
    })
    it(`${protocol}: JSON text is parsed`, async () => {
      const { chat } = await provider(protocol, () => ({ text: JSON.stringify(proposal) }), { apiKey: 'k' })
      expect(await decide(chat)).toEqual(proposal)
    })
    it(`${protocol}: a truncated answer fails`, async () => {
      const { chat } = await provider(protocol, () => ({ tool: proposal, stop: 'length' }), { apiKey: 'k' })
      await expect(decide(chat)).rejects.toThrow('模型输出超过 token 上限。')
    })
    it(`${protocol}: an empty answer fails`, async () => {
      const { chat } = await provider(protocol, () => ({ text: '' }), { apiKey: 'k' })
      await expect(decide(chat)).rejects.toThrow('模型接口未返回有效文本。')
    })
  }

  for (const protocol of ['openai', 'openai-responses', 'anthropic'] as const) {
    it(`${protocol}: a non-streaming answer names streaming`, async () => {
      const { chat } = await provider(protocol, () => ({ tool: proposal, plainJson: true }))
      await expect(decide(chat)).rejects.toThrow('流式')
    })
    it(`${protocol}: a refusal reports its HTTP status and follows the protocol's disclosure rules`, async () => {
      const { chat, observations } = await provider(protocol, () => ({ status: 401 }))
      const failure = await decide(chat).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ChatTransportError)
      expect(String((failure as Error).message)).toContain('401')
      if (protocol === 'openai-responses')
        expect(String((failure as Error).message)).not.toContain('fake provider refused')
      else expect(String((failure as Error).message)).toContain('fake provider refused')
      expect(observations.at(-1)).toMatchObject({ status: 'failed', httpStatus: 401 })
    })
  }

  it('a cancelled call is recorded as cancelled', async () => {
    const inspector = new RequestInspector()
    inspector.configure(true)
    const { chat } = await provider('openai', () => new Promise<FakeAnswer>(() => {}) as never, { inspector })
    const controller = new AbortController()
    const pending = chat.decide(call, controller.signal)
    setTimeout(() => controller.abort(), 50)
    await expect(pending).rejects.toBeInstanceOf(Error)
    expect(inspector.snapshot().requests[0]?.failure).toBe('cancelled')
  })

  it('the inspector keeps the final payload and the pre-conversion messages', async () => {
    const inspector = new RequestInspector()
    inspector.configure(true)
    const { chat } = await provider('anthropic', () => ({ tool: proposal }), { inspector })
    await decide(chat)
    const record = inspector.snapshot().requests[0]!
    expect(record.body?.tools).toBeDefined()
    expect(record.messages.map(m => [m.role, m.source.name])).toEqual([
      ['system', '角色契约'],
      ['user', '授权上下文'],
    ])
    expect(record.status).toBe('ok')
    expect(record.usage?.inputTokens).toBe(11)
    expect(record.response?.toolCalls[0]?.name).toBe('submit_actions')
  })

  for (const protocol of protocols)
    it(`${protocol}: the connection test returns the model's text`, async () => {
      const server = await startFakeProvider(protocol, () => ({ text: 'OK' }))
      closers.push(server.close)
      expect(
        await testTextCall(
          { protocol, endpoint: new URL(server.endpoint), model: 'fixture' },
          'k',
          new AbortController().signal,
        ),
      ).toBe('OK')
    })

  it('sends an OpenCode Go session on the connection test, which Go otherwise rejects with 400', async () => {
    let headers: Headers | undefined
    vi.stubGlobal(
      'fetch',
      streamingFetch(async (_url, init) => {
        headers = new Headers(init?.headers)
        return new Response(JSON.stringify({ message: { content: 'OK' } }))
      }),
    )
    try {
      await testTextCall(
        { protocol: 'openai', endpoint: new URL('https://opencode.ai/zen/go/v1/chat/completions'), model: 'fixture' },
        'offline-fixture',
        new AbortController().signal,
      )
    } finally {
      vi.unstubAllGlobals()
    }
    expect(headers?.get('x-opencode-session')).toMatch(/^[a-f0-9-]{36}$/)
  })
})

describe('review fixes', () => {
  it('refuses to follow a redirect, so the key never reaches another host', async () => {
    const elsewhere = await startFakeProvider('anthropic', () => ({ tool: proposal }))
    closers.push(elsewhere.close)
    const { createServer } = await import('node:http')
    const redirector = createServer((_request, response) => {
      response.writeHead(307, { location: elsewhere.endpoint })
      response.end()
    })
    await new Promise<void>(done => redirector.listen(0, '127.0.0.1', done))
    closers.push(() => new Promise<void>(done => redirector.close(() => done())))
    const port = (redirector.address() as { port: number }).port
    const chat = createChatProvider({
      protocol: 'anthropic',
      endpoint: new URL(`http://127.0.0.1:${port}/v1/messages`),
      model: 'fixture',
      apiKey: 'SECRET_KEY',
    })
    await expect(decide(chat)).rejects.toBeInstanceOf(Error)
    expect(elsewhere.calls).toHaveLength(0)
  })

  it.each(['openai', 'openai-responses'] as const)(
    '%s returns the model’s own text when its tool arguments are not JSON',
    async protocol => {
      const inspector = new RequestInspector()
      inspector.configure(true)
      const rawArguments = '{"decision": "publish", oops'
      const { chat } = await provider(protocol, () => ({ tool: {}, rawArguments }), { inspector })
      expect(await decide(chat)).toBe(rawArguments)
      expect(inspector.snapshot().requests[0]!.response?.toolCalls[0]?.arguments).toBe(rawArguments)
    },
  )

  it('names streaming when a gateway refuses stream_options', async () => {
    const { chat } = await provider('openai', () => ({
      status: 400,
      body: 'Unrecognized request argument supplied: stream_options',
    }))
    await expect(decide(chat)).rejects.toThrow('流式')
  })

  it('keeps later system messages in place on the DeepSeek official endpoint', async () => {
    const bodies: Record<string, unknown>[] = []
    const chat = createChatProvider({
      protocol: 'openai',
      endpoint: new URL('https://api.deepseek.com/chat/completions'),
      model: 'deepseek-flash',
      apiKey: 'k',
      fetch: streamingFetch(async (_url, init) => {
        bodies.push(JSON.parse(String(init!.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ message: { content: JSON.stringify(proposal) } }))
      }),
    })
    await chat.decide(
      {
        ...call,
        messages: [...call.messages, { role: 'system', content: 'after context' }, { role: 'user', content: 'go' }],
      },
      new AbortController().signal,
    )
    expect((bodies[0]!.messages as { role: string }[]).map(m => m.role)).toEqual(['system', 'user', 'system', 'user'])
  })
})
