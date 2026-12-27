import { expect, it } from 'vitest'
import { createChatProvider, type ChatCallObservation } from './provider.ts'
import { RequestInspector } from './request-inspector.ts'

function response(usage?: object): Response {
  const frames = [
    { id: 'test', choices: [{ index: 0, delta: { content: '{"decision":"abstain"}' }, finish_reason: null }] },
    { id: 'test', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ...(usage === undefined ? [] : [{ id: 'test', choices: [], usage }]),
  ]
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
}
const call = {
  messages: [{ role: 'user' as const, content: 'test' }],
  schema: { type: 'object', properties: { decision: { type: 'string' } } },
  description: 'test',
}

function responsesProvider(frames: object[], observations: ChatCallObservation[] = [], inspector?: RequestInspector) {
  return createChatProvider({
    protocol: 'openai-responses',
    endpoint: new URL('https://local.test/v1/responses'),
    ...(inspector ? { inspector } : {}),
    model: 'fixture',
    fetch: async () =>
      new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      }),
    onCall: value => observations.push(value),
  })
}
const completedCall = {
  type: 'response.output_item.done',
  output_index: 0,
  item: {
    type: 'function_call',
    id: 'fc_a',
    call_id: 'call_a',
    name: 'submit_actions',
    arguments: '{"decision":"abstain"}',
    status: 'completed',
  },
}
const completed = { type: 'response.completed', response: { status: 'completed', output: [completedCall.item] } }
const refused = {
  type: 'message',
  role: 'assistant',
  id: 'msg_refused',
  content: [{ type: 'refusal', refusal: 'HIDDEN_DETAIL' }],
}

it('validates Responses cache counts before the SDK clamps them', async () => {
  const observations: ChatCallObservation[] = []
  const usage = { input_tokens: 3, input_tokens_details: { cached_tokens: 4 }, output_tokens: 1, total_tokens: 4 }
  const provider = responsesProvider(
    [completedCall, { ...completed, response: { ...completed.response, usage } }],
    observations,
  )
  expect(await provider.decide(call, new AbortController().signal)).toEqual({ decision: 'abstain' })
  expect(observations).toMatchObject([{ usageReported: true, invalidUsage: true }])
  expect(observations[0]).not.toHaveProperty('usage')
})

it.each([
  ['no terminal event', [completedCall]],
  [
    'failed',
    [completedCall, { type: 'response.failed', response: { status: 'failed', error: { message: 'HIDDEN_DETAIL' } } }],
  ],
  ['refusal', [completedCall, { type: 'response.output_item.done', output_index: 1, item: refused }, completed]],
  [
    'refusal in the final response',
    [completedCall, { ...completed, response: { status: 'completed', output: [completedCall.item, refused] } }],
  ],
  [
    'changed call identity',
    [
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...completedCall.item, status: 'in_progress', call_id: 'call_other', arguments: '' },
      },
      completedCall,
      completed,
    ],
  ],
  ['still in progress', [completedCall, { ...completed, response: { ...completed.response, status: 'in_progress' } }]],
  ['missing call id', [{ ...completedCall, item: { ...completedCall.item, call_id: '' } }, completed]],
  [
    'ambiguous call ids',
    [completedCall, { ...completedCall, output_index: 1, item: { ...completedCall.item, id: 'fc_b' } }, completed],
  ],
] as const)('does not accept a partial Responses proposal or relay private details (%s)', async (_reason, frames) => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  const provider = responsesProvider([...frames], [], inspector)
  const pending = provider.decide(
    {
      ...call,
      toolProtocolMode: 'native_multi',
      tools: [{ name: 'submit_actions', schema: call.schema, description: 'test' }],
    },
    new AbortController().signal,
  )
  await expect(pending).rejects.toThrow()
  await expect(pending).rejects.not.toThrow('HIDDEN_DETAIL')
  expect(inspector.snapshot().requests[0]?.response).toBeUndefined()
})

it('distinguishes absent usage from an endpoint explicitly reporting zero tokens', async () => {
  for (const usage of [undefined, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }]) {
    const observations: ChatCallObservation[] = []
    const provider = createChatProvider({
      endpoint: new URL('http://localhost/v1/chat/completions'),
      model: 'fixture',
      fetch: async () => response(usage),
      onCall: value => observations.push(value),
    })
    expect(await provider.decide(call, new AbortController().signal)).toEqual({ decision: 'abstain' })
    expect(observations).toHaveLength(1)
    expect(observations[0]).toMatchObject({ httpAttempts: 1, usageReported: usage !== undefined })
  }
})

it.each(['openai', 'openai-responses'] as const)(
  '%s passes the interrupting caller’s own reason back through a cancelled model stream',
  async protocol => {
    const controller = new AbortController()
    const sent = Promise.withResolvers<void>()
    const provider = createChatProvider({
      protocol,
      endpoint: new URL('http://localhost/v1/' + (protocol === 'openai' ? 'chat/completions' : 'responses')),
      model: 'fixture',
      fetch: async () => {
        sent.resolve()
        return new Promise<Response>((_, reject) =>
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }),
        )
      },
    })
    const pending = provider.decide(call, controller.signal)
    await sent.promise
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
  },
)

it('counts each visible HTTP retry without inventing another business decision call', async () => {
  const observations: ChatCallObservation[] = []
  let attempts = 0
  const provider = createChatProvider({
    endpoint: new URL('http://localhost/v1/chat/completions'),
    model: 'fixture',
    maxRetries: 1,
    fetch: async () =>
      ++attempts === 1
        ? new Response('retry', { status: 429, headers: { 'retry-after-ms': '1' } })
        : response({
            prompt_tokens: 4,
            prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 },
            completion_tokens: 2,
            total_tokens: 6,
          }),
    onCall: value => observations.push(value),
  })
  await provider.decide(call, new AbortController().signal)
  expect(attempts).toBe(2)
  expect(observations).toHaveLength(1)
  expect(observations[0]).toMatchObject({
    httpAttempts: 2,
    usageReported: true,
    usage: {
      inputTokens: 4,
      uncachedInputTokens: 1,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
      outputTokens: 2,
      totalTokens: 6,
    },
  })
})

it.each([
  { prompt_cache_hit_tokens: 5 },
  { cached_tokens: -1 },
  { prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 2 } },
  { prompt_tokens_details: { cache_write_tokens: 5 } },
  { total_tokens: -1 },
])('flags malformed wire counts before SDK normalization without losing the decision: %j', async fields => {
  const observations: ChatCallObservation[] = []
  const provider = createChatProvider({
    endpoint: new URL('http://localhost/v1/chat/completions'),
    model: 'fixture',
    fetch: async () => response({ prompt_tokens: 4, completion_tokens: 2, total_tokens: 6, ...fields }),
    onCall: value => observations.push(value),
  })
  expect(await provider.decide(call, new AbortController().signal)).toEqual({ decision: 'abstain' })
  expect(observations).toMatchObject([{ usageReported: true, invalidUsage: true, status: 'ok' }])
  expect(observations[0]).not.toHaveProperty('usage')
})

it('does not misflag partial frames without prompt_tokens as invalid usage', async () => {
  const observations: ChatCallObservation[] = []
  const provider = createChatProvider({
    endpoint: new URL('http://localhost/v1/chat/completions'),
    model: 'fixture',
    fetch: async () =>
      new Response(
        'data: ' +
          JSON.stringify({ choices: [{ delta: { content: '{"decision":"abstain"}' } }] }) +
          '\n\n' +
          'data: ' +
          JSON.stringify({
            choices: [],
            usage: { prompt_tokens_details: { cached_tokens: 2 }, completion_tokens: 0 },
          }) +
          '\n\n' +
          'data: ' +
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: 4,
              prompt_tokens_details: { cached_tokens: 2 },
              completion_tokens: 2,
              total_tokens: 6,
            },
          }) +
          '\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    onCall: value => observations.push(value),
  })
  expect(await provider.decide(call, new AbortController().signal)).toEqual({ decision: 'abstain' })
  expect(observations[0]).toMatchObject({
    status: 'ok',
    usageReported: true,
    usage: { inputTokens: 4, uncachedInputTokens: 2, cacheReadTokens: 2, cacheWriteTokens: 0, outputTokens: 2 },
  })
  expect(observations[0]?.invalidUsage).toBeUndefined()
})

it('counts a failing fetch attempt and leaves usage missing', async () => {
  const observations: ChatCallObservation[] = []
  const provider = createChatProvider({
    endpoint: new URL('http://localhost/v1/chat/completions'),
    model: 'fixture',
    fetch: async () => {
      throw new Error('offline')
    },
    onCall: value => observations.push(value),
  })
  await expect(provider.decide(call, new AbortController().signal)).rejects.toThrow()
  expect(observations[0]).toMatchObject({ status: 'failed', httpAttempts: 1, usageReported: false })
})
