import { expect, it } from 'vitest'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { RequestInspector } from '../../packages/providers/src/chat/request-inspector.ts'
import { createChatProvider } from '../../packages/providers/src/chat/provider.ts'
import { renderRequest } from '../../packages/providers/src/chat/wire.ts'
import { presetCall } from '../../packages/providers/src/chat/preset-runtime.ts'
import { createHostServer, type HostRuntime } from '../../apps/host/src/runtime/http-server.ts'
import { startFakeProvider } from '../support/fake-provider.ts'
const info = { characterId: 'npc:a', continuation: false, sources: [{ source: 'core', name: 'Core' }] }
const body = { model: 'test', messages: [{ role: 'system', content: '契约' }] }
it('is opt-in, bounded, detached, and clears private requests on disable', () => {
  const inspector = new RequestInspector()
  expect(inspector.begin(body, info)).toBeUndefined()
  inspector.configure(true)
  for (let i = 0; i < 6; i++) inspector.begin(body, info)
  const snapshot = inspector.snapshot()
  expect(snapshot.requests.map(r => r.id)).toEqual([3, 4, 5, 6])
  snapshot.requests[0]!.messages[0]!.content = 'changed'
  expect(inspector.snapshot().requests[0]!.messages[0]!.content).toBe('契约')
  expect(inspector.configure(false)).toEqual({ enabled: false, requests: [] })
  inspector.finish(6, 'ok', 1, { usage: { prompt_tokens: 10 } })
  expect(inspector.snapshot().requests).toEqual([])
})
it('captures exact requests, preset sources and returned model content, without headers or credentials', async () => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  const server = await startFakeProvider('openai', () => ({
    tool: { decision: 'abstain' },
    text: 'RESPONSE_PRIVATE',
  }))
  const provider = createChatProvider({
    endpoint: new URL(server.endpoint),
    model: 'm',
    apiKey: 'TEST_SECRET',
    inspector,
    preset: { prompt: '附加规则', temperature: 0.8, maxOutputTokens: 333 },
  })
  const { content, rendered } = renderRequest({
    context: { character: { characterId: 'npc:a' }, memories: ['PRIVATE_MEMORY'] },
  })
  const call = presetCall(
    {
      rendered,
      messages: [
        { role: 'system', content: '契约' },
        {
          role: 'user',
          content,
        },
      ],
      schema: { type: 'object' },
      description: '决策',
    },
    {
      nodes: [
        {
          id: 'style',
          name: '文风',
          enabled: true,
          role: 'assistant',
          position: 'afterContext',
          content: '{{char}}简洁',
        },
      ],
    },
    { context: { character: { characterId: 'npc:a' } }, continuation: true },
    '玩家',
  )
  await expect(provider.decide(call, new AbortController().signal)).resolves.toEqual({ decision: 'abstain' })
  await server.close()
  const capture = inspector.snapshot().requests[0]!
  expect(capture.body).toEqual(server.calls[0]!.body)
  expect(capture.body).toMatchObject({ temperature: 0.8, max_tokens: 333 })
  expect(capture.messages.map(m => m.source.name)).toEqual([
    'Core 固定契约',
    '附加角色提示',
    '当前角色授权上下文',
    '文风',
  ])
  expect(capture.messages.at(-1)).toMatchObject({
    role: 'assistant',
    content: 'npc:a简洁',
    source: { original: '{{char}}简洁', macroExpanded: true },
  })
  expect(capture.contextParts.find(p => p.name === 'memories')?.content).toBe('["PRIVATE_MEMORY"]')
  expect(capture).toMatchObject({
    continuation: true,
    status: 'ok',
    usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
  })
  expect(JSON.stringify(capture)).not.toContain('TEST_SECRET')
  expect(capture.response).toMatchObject({ content: ['RESPONSE_PRIVATE'], thinkingStatus: 'not_provided' })
  expect(capture.preset?.value).toMatchObject({ prompt: '附加规则', temperature: 0.8 })
  expect(capture.messages.at(-1)?.source).toMatchObject({ nodeId: 'style', position: 'afterContext' })
})
it('records transport failure without copying the endpoint error body', async () => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  const server = await startFakeProvider('openai', () => ({ status: 500 }))
  const provider = createChatProvider({ endpoint: new URL(server.endpoint), model: 'm', inspector })
  await expect(
    provider.decide(
      { messages: [...body.messages, { role: 'user', content: '{}' }], schema: {}, description: 'x', inspection: info },
      new AbortController().signal,
    ),
  ).rejects.toThrow('500')
  await server.close()
  expect(inspector.snapshot().requests[0]?.status).toBe('failed')
  expect(JSON.stringify(inspector.snapshot())).not.toContain('fake provider refused')
})
it('omits oversized bodies explicitly', () => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  inspector.begin({ ...body, messages: [{ role: 'user', content: 'x'.repeat(1_000_001) }] }, info)
  expect(inspector.snapshot().requests[0]).toMatchObject({ body: null, messages: [], omitted: expect.any(String) })
})
it('retains returned thinking for invalid envelopes without persisting opaque response fields', async () => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  const server = await startFakeProvider('openai', () => ({ text: '', thinking: 'RETURNED_THOUGHT' }))
  const provider = createChatProvider({
    endpoint: new URL(server.endpoint),
    model: 'm',
    apiKey: 'OPAQUE_SECRET',
    inspector,
  })
  await expect(
    provider.decide(
      { messages: [...body.messages, { role: 'user', content: '{}' }], schema: {}, description: 'x', inspection: info },
      new AbortController().signal,
    ),
  ).rejects.toThrow('模型接口未返回有效文本。')
  await server.close()
  expect(inspector.snapshot().requests[0]).toMatchObject({
    status: 'failed',
    httpStatus: 200,
    failure: 'invalid_envelope',
    response: { thinkingStatus: 'provided', thinking: [{ kind: 'text', text: 'RETURNED_THOUGHT' }] },
  })
  expect(JSON.stringify(inspector.snapshot())).not.toContain('OPAQUE_SECRET')
})
it('requires the host token and exposes no Inspector in Frontend API', async () => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  inspector.begin(body, info)
  const runtime = {
    requestInspection: (enabled?: boolean) =>
      enabled === undefined ? inspector.snapshot() : inspector.configure(enabled),
  } as HostRuntime
  const token = 'a'.repeat(64),
    server = createHostServer(runtime, token)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  try {
    expect((await fetch(url + '/api/request-inspector')).status).toBe(401)
    expect(
      (await fetch(url + '/api/request-inspector', { headers: { 'x-playtest-token': token, origin: 'null' } })).status,
    ).toBe(403)
    expect(
      (await fetch(url + '/frontend-api/v1/request-inspector', { headers: { 'x-playtest-token': token } })).status,
    ).toBe(404)
    const response = await fetch(url + '/api/request-inspector', { headers: { 'x-playtest-token': token } })
    expect(await response.json()).toMatchObject({ enabled: true, requests: [{ characterId: 'npc:a' }] })
    const cleared = await fetch(url + '/api/request-inspector', {
      method: 'POST',
      headers: { 'x-playtest-token': token, 'content-type': 'application/json' },
      body: '{"enabled":false}',
    })
    expect(await cleared.json()).toEqual({ enabled: false, requests: [] })
  } finally {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
})

it('correlates successful tool evidence only with the newest active request without recording it', () => {
  const archive: unknown[] = []
  const inspector = new RequestInspector(r => archive.push(r))
  const actor = info.characterId
  const evidence = {
    protocol: 'openai' as const,
    mode: 'native_multi' as const,
    singleDecision: true,
    tools: [{ name: 'inspect_note', operations: [{ id: 'diary:inspect', version: 1 }] }],
  }
  const ok = (id: number | undefined) => inspector.finish(id, 'ok', 1, undefined, { httpStatus: 200 }, evidence)
  expect(inspector.confirmedTools(actor)).toBeNull()
  inspector.configure(true)
  const first = inspector.begin(body, info)
  const next = inspector.begin(body, { ...info, decisionId: 'next', asOfWorldSeq: 4 })
  ok(first)
  expect(inspector.confirmedTools(actor)).toBeNull()
  ok(next)
  const result = inspector.confirmedTools(actor)!
  expect(result).toEqual({
    ...evidence,
    recordId: inspector.latest(actor)?.recordId,
    decisionId: 'next',
    asOfWorldSeq: 4,
  })
  expect(JSON.stringify([archive, inspector.snapshot(), inspector.latest(actor)])).not.toMatch(
    /inspect_note|diary:inspect/,
  )
  expect(inspector.confirmedTools('npc:b')).toBeNull()
  expect(inspector.confirmedTools(actor)?.tools).not.toBe(result.tools)
  const failed = inspector.begin(body, info)
  expect(inspector.confirmedTools(actor)).toBeNull()
  inspector.finish(failed, 'failed', 1, undefined, { httpStatus: 400 }, evidence)
  expect(inspector.confirmedTools(actor)).toBeNull()
  const stale = inspector.begin(body, info)
  inspector.clearConfirmedTools(actor)
  ok(stale)
  expect(inspector.confirmedTools(actor)).toBeNull()
  ok(inspector.begin(body, info))
  expect(inspector.confirmedTools(actor)).not.toBeNull()
  inspector.configure(false)
  expect(inspector.confirmedTools(actor)).toBeNull()
  expect(new RequestInspector().confirmedTools(actor)).toBeNull()
})

it('non-JSON: inspects the actual context slices without treating user prose as a context', () => {
  const inspector = new RequestInspector()
  inspector.configure(true)
  const content = '开头 雨停了。 结尾'
  const sources = [{ source: 'context', name: 'context' }]
  const rendered = { sections: [{ name: 'scene', start: 3, end: 7 }] }
  const metadata = { ...info, sources, rendered }
  inspector.begin({ messages: [{ role: 'user', content }] }, structuredClone(metadata))
  expect(inspector.latest(info.characterId)?.contextParts).toEqual([
    { name: 'scene', content: '雨停了。', estimatedTokens: 4 },
  ])
  inspector.begin(
    { messages: [{ role: 'user', content: JSON.stringify({ context: { scene: '假' } }) }] },
    { ...info, sources },
  )
  expect(inspector.latest(info.characterId)?.contextParts).toEqual([])
})

it('non-JSON: the HTTP stub accepts a real wire request and never interprets user text as a request', async () => {
  const { startStubModel } = await import('../support/stub-model.ts')
  const stub = await startStubModel()
  try {
    const messages = [{ role: 'user', content: '普通文本' }]
    const response = await fetch(stub.models.default.decision.endpoint, {
      method: 'POST',
      body: JSON.stringify({ model: 'lens-stub', messages }),
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('abstain')
  } finally {
    await stub.close()
  }
})
