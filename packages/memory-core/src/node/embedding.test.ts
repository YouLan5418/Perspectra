import { afterEach, expect, it, vi } from 'vitest'
import { connectEmbedding, E5, withEmbedding } from './embedding.ts'

const parameters = {
  ollamaEndpoint: 'http://127.0.0.1:11434',
  ollamaModel: 'embeddinggemma-2:latest',
  batchSize: 16,
  e5BatchSize: 8,
  e5TimeoutMs: 120000,
  timeoutMs: 15000,
  probeMs: 1200,
  dimensions: 0,
  queryPrefix: 'task: search result | query: ',
  passagePrefix: 'title: none | text: ',
  queryTokens: 256,
  passageTokens: 220,
  semanticMin: 0.3,
  semanticLiftMin: 0.3,
  keywordCoverageMin: 0.15,
  edgeMin: 0.8,
  attentionThreshold: 0.82,
  attentionMs: 5000,
}
const auto = { provider: 'auto' as const, parameters }
const cloud = {
  provider: { endpoint: 'https://example.test/v1/embeddings', model: 'test', apiKey: 'fixture-key' },
  parameters: { ...parameters, queryPrefix: '', passagePrefix: '' },
}
const signal = new AbortController().signal
const model = 'embeddinggemma-2:latest'
const digest = 'a'.repeat(64)
const local = { name: model, digest, capabilities: ['embedding'] }
afterEach(() => {
  vi.unstubAllGlobals()
})

it('selects only the installed local Gemma 2 and uses its distinct document and search instructions', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ models: [local] }))
    .mockImplementation(async () => Response.json({ model, embeddings: [Array(768).fill(1)] }))
  vi.stubGlobal('fetch', fetcher)
  const client = await connectEmbedding(auto, signal)
  expect(client.identity).toEqual({ embeddingModel: model, revision: expect.stringMatching(/^[a-f0-9]{64}$/) })
  await client.encode(['热茶'], false)
  await client.encode(['饮料'], true)
  expect(fetcher.mock.calls.map(c => c[0])).toEqual(
    ['tags', 'embed', 'embed'].map(path => 'http://127.0.0.1:11434/api/' + path),
  )
  expect(fetcher.mock.calls.slice(1).map(c => JSON.parse(c[1].body).input)).toEqual([
    ['title: none | text: 热茶'],
    ['task: search result | query: 饮料'],
  ])
  for (const [, init] of fetcher.mock.calls) {
    expect(init.redirect).toBe('error')
    expect(init.headers?.authorization).toBeUndefined()
  }
})

it('uses configured batch size, prefixes and dimensions, and stops sending subsequent batches when stale', async () => {
  const fetcher = vi.fn(async () => Response.json({ data: [{ index: 0, embedding: [1, 0] }] }))
  vi.stubGlobal('fetch', fetcher)
  const target = {
    ...cloud,
    parameters: { ...cloud.parameters, batchSize: 1, dimensions: 2, queryPrefix: 'Q ', passagePrefix: 'P ' },
  }
  const client = await connectEmbedding(target, signal)
  expect(client.identity.revision).not.toBe((await connectEmbedding(cloud, signal)).identity.revision)
  await client.encode(['a', 'b'], false)
  await client.encode(['c'], true)
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toMatchObject([
    { input: ['P a'], dimensions: 2 },
    { input: ['P b'], dimensions: 2 },
    { input: ['Q c'], dimensions: 2 },
  ])
  const stale = await connectEmbedding(target, signal, () => fetcher.mock.calls.length < 4)
  await expect(stale.encode(['first', 'revoked'], true)).rejects.toThrow('stale')
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it('never sends text to a missing or remote Ollama model and keeps explicit E5 offline', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ models: [{ ...local, remote_host: 'https://example.test' }] }))
  vi.stubGlobal('fetch', fetcher)
  for (const mode of ['auto', 'e5'] as const)
    expect(
      await withEmbedding(
        { provider: mode, parameters },
        signal,
        async () => [[1]],
        async (_, identity) => identity,
      ),
    ).toEqual(E5)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0]![1].body).toBeUndefined()
})

it('maps OpenAI vectors by index, normalizes and rejects partial batches without mixing models', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(
    Response.json({
      data: [
        { index: 1, embedding: [0, 2] },
        { index: 0, embedding: [2, 0] },
      ],
    }),
  )
  vi.stubGlobal('fetch', fetcher)
  const client = await connectEmbedding(cloud, signal)
  expect(await client.encode(['a', 'b'], false)).toEqual([
    [1, 0],
    [0, 1],
  ])
  expect(fetcher.mock.calls[0]![1]).toMatchObject({
    redirect: 'error',
    headers: { authorization: 'Bearer fixture-key' },
  })
  expect(JSON.stringify(client.identity)).not.toMatch(/example|fixture-key/)
  const batch = Array.from({ length: 17 }, (_, i) => 'passage ' + i)
  fetcher
    .mockResolvedValueOnce(
      Response.json({ data: batch.slice(0, 16).map((_, index) => ({ index, embedding: [1, 0] })) }),
    )
    .mockResolvedValueOnce(Response.json({ data: [] }))
  const fallback = vi.fn(async (texts: readonly string[]) => texts.map(() => [0, 1]))
  const result = await withEmbedding(cloud, signal, fallback, encode => encode(batch, false))
  expect(fallback).toHaveBeenCalledExactlyOnceWith(batch, false)
  expect(result).toEqual(batch.map(() => [0, 1]))
})

it.each([[[0, 0]], [[1, null]], [[1], [0, 1]]])(
  'rejects malformed vectors without copying provider text',
  async (...vectors) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: 'private', data: vectors.map((embedding, index) => ({ index, embedding })) }),
        ),
    )
    const client = await connectEmbedding(cloud, signal)
    await expect(
      client.encode(
        vectors.map(() => 'input'),
        true,
      ),
    ).rejects.toThrow(/^嵌入/)
  },
)

it('does not retry aborted requests or unrelated errors on E5', async () => {
  const controller = new AbortController()
  const fallback = vi.fn()
  await expect(
    withEmbedding(cloud, signal, fallback, async () => {
      throw new Error('scope mismatch')
    }),
  ).rejects.toThrow('scope mismatch')
  vi.stubGlobal('fetch', async () => {
    controller.abort()
    throw new Error('private')
  })
  await expect(withEmbedding(cloud, controller.signal, fallback, encode => encode(['q'], true))).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(fallback).not.toHaveBeenCalled()
})
