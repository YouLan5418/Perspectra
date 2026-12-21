import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { estimateRequestTokens } from '@perspectra/providers/chat'
import type { CycleModelUsage } from '@perspectra/sdk'
import { expect, it, vi } from 'vitest'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from '../support/fake-provider.ts'

function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const p = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1]!.toFixed(3))
  return { n: values.length, p50: p(0.5), p95: p(0.95) }
}

it('measures a fresh serial conversation through Host, loopback SSE and SQLite', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'perspectra-phase0-'))
  const commits: number[] = [],
    projections: number[] = []
  const turns: number[] = [],
    decisions: number[] = [],
    firstFrames: number[] = [],
    visible: number[] = []
  const curve: object[] = []
  let index = 0,
    start = 0,
    firstVisible = 0,
    bytes = 0,
    tokens = 0,
    contextBytes = 0,
    contextTokens = 0,
    leaked = false
  let sample: CycleModelUsage | undefined
  const reply = () => '收到第' + index + '次问候。'
  const server = createServer(async (request, response) => {
    let body = ''
    request.setEncoding('utf8')
    for await (const chunk of request) body += chunk
    bytes = Buffer.byteLength(body)
    tokens = estimateRequestTokens(body)
    const context = JSON.stringify(JSON.parse(JSON.parse(body).messages.at(-1).content).context)
    contextBytes = Buffer.byteLength(context)
    contextTokens = estimateRequestTokens(context)
    leaked ||= body.includes('decisionId')
    const content = JSON.stringify({ decision: 'publish', segments: [{ type: 'speech', text: reply() }] })
    const frames = [
      { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 20,
          total_tokens: 1020,
          prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 50 },
        },
      },
    ]
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(
      frames.map(frame => 'data: ' + JSON.stringify({ id: 'phase0', ...frame }) + '\n\n').join('') + 'data: [DONE]\n\n',
    )
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1/chat/completions'
  const options: WorldHostOptions = {
    dataDirectory,
    packPath: packFixture('prototype-g1'),
    models: fakeModels(endpoint),
    serialScheduling: true,
    executionBudget: { maxActivations: 1 },
    playerFeed: {
      publish(lines) {
        if (index && !firstVisible && lines.some(line => line.text.includes(reply())))
          firstVisible = performance.now() - start
      },
    },
    plugins: {
      decisions: [
        {
          id: 'measure',
          version: '1.0.0',
          open: async () => ({
            async decide(request, next) {
              const before = performance.now()
              const result = await next(request)
              decisions.push(performance.now() - before)
              return result
            },
          }),
        },
      ],
    },
  }
  const baseFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const before = performance.now()
    const response = await baseFetch(input, init)
    let first = true
    const body = response.body!.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (first) firstFrames.push(performance.now() - before)
          first = false
          controller.enqueue(chunk)
        },
      }),
    )
    return new Response(body, { headers: response.headers, status: response.status })
  })
  const commit = WorldStore.prototype.commitRound
  const project = CharacterViewBuilder.prototype.readFieldsFromEvents
  let runtime: WorldHostRuntime | undefined
  try {
    runtime = await WorldHostRuntime.create(options)
    vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (this: WorldStore, ...args) {
      const before = performance.now()
      const result = await commit.apply(this, args)
      commits.push(performance.now() - before)
      return result
    })
    vi.spyOn(CharacterViewBuilder.prototype, 'readFieldsFromEvents').mockImplementation(function (
      this: CharacterViewBuilder,
      ...args
    ) {
      const before = performance.now()
      const result = project.apply(this, args)
      projections.push(performance.now() - before)
      return result
    })
    let lastProjection = 0
    for (index = 1; index <= 60; index++) {
      firstVisible = 0
      start = performance.now()
      const state = await runtime.submit('今天第' + index + '次见面，最近怎么样？')
      turns.push(performance.now() - start)
      expect(state.error).toBeFalsy()
      expect(firstVisible).toBeGreaterThan(0)
      visible.push(firstVisible)
      const usage = (state.debug.execution as { usage: CycleModelUsage }).usage
      expect(usage).toMatchObject({
        logicalDecisions: 1,
        sends: 1,
        observedHttpAttempts: 1,
        observedHttpRetries: 0,
        inputTokens: 1000,
        uncachedInputTokens: 150,
        cacheReadTokens: 800,
        cacheWriteTokens: 50,
        outputTokens: 20,
        totalTokens: 1020,
      })
      sample = usage
      if (index === 1 || index % 10 === 0) {
        curve.push({
          round: index,
          contextBytes,
          contextTokens,
          bytes,
          tokens,
          projection: distribution(projections.slice(lastProjection)),
        })
        lastProjection = projections.length
      }
    }
    expect(leaked).toBe(false)
    expect(firstFrames).toHaveLength(60)
    expect(decisions).toHaveLength(60)
    expect(commits.length).toBeGreaterThanOrEqual(60)
    console.log(
      JSON.stringify({
        firstFrame: distribution(firstFrames),
        decision: distribution(decisions),
        playerFeed: distribution(visible),
        turn: distribution(turns),
        commitRound: distribution(commits),
        turnsPerSecond: 60000 / turns.reduce((a, b) => a + b, 0),
        curve,
        sample,
      }),
    )
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await runtime?.close()
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}, 120_000)
