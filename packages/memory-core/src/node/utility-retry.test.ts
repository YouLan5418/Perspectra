import { expect, it, onTestFinished, vi } from 'vitest'
import { createUtility, utilityRequest, type MemoryModel, type UtilityTraceRecord } from './utility.ts'
import { coreRunnerGroups, createCoreWorker } from './worker-client.ts'

const target = (protocol = 'openai', model = 'fixture'): MemoryModel => ({
  protocol,
  model,
  endpoint:
    'https://gateway.example' +
    (protocol === 'google'
      ? '/v1beta/models/old:generateContent'
      : protocol === 'anthropic'
        ? '/v1/messages'
        : '/v1/chat/completions'),
})
function success(protocol = 'openai') {
  const text = '{"atoms":[]}'
  if (protocol === 'google')
    return Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] })
  if (protocol === 'anthropic') return Response.json({ content: [{ type: 'text', text }], stop_reason: 'end_turn' })
  return Response.json({ choices: [{ message: { content: text }, finish_reason: 'stop' }] })
}
function fixture(send: typeof fetch, model = target(), onWait?: (signal: AbortSignal) => void) {
  const controller = new AbortController()
  const trace: UtilityTraceRecord[] = []
  const waits: number[] = []
  const run = createUtility(model, controller.signal, send, {
    onTrace: row => trace.push(row),
    sleep: async (ms, signal) => {
      waits.push(ms)
      onWait?.(signal)
      signal.throwIfAborted()
    },
  })
  return { call: () => run('retain', 'source text', 64), controller, trace, waits }
}

it('separates Go from ordinary runner groups and forwards only the required mode to a worker', async () => {
  // A model-free worker just echoes the mode from its actual runtime configuration.
  const entry = new URL(
    'data:text/javascript,' +
      encodeURIComponent(`
    import { parentPort, workerData } from 'node:worker_threads'
    parentPort.on('message', ({type, id}) => {
      if (type === 'run') parentPort.postMessage({type: 'result', id, result: {mode: workerData.runtimeConfig.model.cacheMode ?? null}})
      if (type === 'close') { parentPort.postMessage({type:'closed'}); parentPort.close() }
    })
  `),
  )
  const groups = coreRunnerGroups('.', environment => {
    const worker = createCoreWorker(environment, { entry })
    return { recall: worker.run, build: worker.run, close: worker.close }
  })
  onTestFinished(() => groups.close())
  const withMode = (cacheMode: string) => ({ ...target(), cacheMode })
  const plain = groups.runnersFor(target())
  const go = groups.runnersFor(withMode('opencode-go'))
  expect(go).not.toBe(plain)
  expect(groups.runnersFor(withMode('opencode-go'))).toBe(go)
  expect(groups.runnersFor(withMode('prefix'))).toBe(plain)
  const signal = AbortSignal.timeout(5000)
  await expect(go.build({ operation: 'build' }, signal)).resolves.toEqual({ mode: 'opencode-go' })
  await expect(plain.build({ operation: 'build' }, signal)).resolves.toEqual({ mode: null })
})

it.each(['openai', 'anthropic', 'google'])(
  'keeps a Go session only across the retries of one %s call',
  async protocol => {
    const requests: RequestInit[] = []
    const model = { ...target(protocol), cacheMode: 'opencode-go' }
    const { call, trace, waits } = fixture(async (_url, init) => {
      requests.push(init!)
      return requests.length === 1 ? new Response(null, { status: 429 }) : success(protocol)
    }, model)
    await expect(call()).resolves.toEqual({ atoms: [] })
    await expect(call()).resolves.toEqual({ atoms: [] })
    expect(waits).toEqual([2000])
    const sessions = requests.map(request => {
      const headers = new Headers(request.headers)
      expect(headers.get('user-agent')).toBe('Perspectra')
      return headers.get('x-opencode-session')
    })
    expect(sessions).toHaveLength(3)
    expect(sessions[0]).toMatch(/^[a-f0-9-]{36}$/)
    expect(sessions[0]).toBe(sessions[1])
    expect(sessions[2]).not.toBe(sessions[0])
    expect(requests[1]!.body).toBe(requests[0]!.body)
    expect(JSON.stringify([requests.map(r => r.body), trace])).not.toContain(sessions[0])
    const other = { ...model, cacheMode: 'prefix' }
    const headers = new Headers(utilityRequest(other, 's', 'u', 64).headers)
    expect(headers.has('x-opencode-session')).toBe(false)
    expect(headers.has('user-agent')).toBe(false)
  },
)

it.each([400, 401, 403, 404, 422])('stops immediately on HTTP %i without replaying the evidence', async status => {
  const send = vi.fn(async () => new Response('provider detail', { status }))
  const { call, trace, waits } = fixture(send)
  await expect(call()).rejects.toThrow('Memory model HTTP failure')
  expect(send).toHaveBeenCalledTimes(1)
  expect(waits).toEqual([])
  expect(trace.at(-1)).toMatchObject({
    event: 'finished',
    status: 'failed',
    errorType: 'HttpError',
    httpStatus: status,
    willRetry: false,
  })
  expect(JSON.stringify(trace)).not.toContain('provider detail')
})

it.each([408, 429, 503])('bounds retries of a temporary HTTP %i response', async status => {
  const send = vi.fn(async () => new Response(null, { status }))
  const { call, trace, waits } = fixture(send)
  await expect(call()).rejects.toThrow('Memory model HTTP failure')
  expect(send).toHaveBeenCalledTimes(3)
  expect(waits).toEqual([2000, 4000])
  expect(trace.filter(row => row.event === 'finished').map(row => row.willRetry)).toEqual([true, true, false])
})

it('does not switch Gemini thinking mode or retry on HTTP 429 through the OpenAI gateway', async () => {
  const send = vi.fn(async () => new Response(null, { status: 429 }))
  const { call, waits } = fixture(send, target('openai', 'gemini-test'))
  await expect(call()).rejects.toThrow('Memory model HTTP failure')
  expect(send).toHaveBeenCalledTimes(1)
  expect(waits).toEqual([])
})

function interruptedBody(interrupt: () => void) {
  return new Response(
    new ReadableStream({
      pull(stream) {
        interrupt()
        stream.error(new TypeError('response interrupted'))
      },
    }),
  )
}

it('distinguishes a Gemini timeout while reading HTTP 200 from invalid response JSON', async () => {
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  onTestFinished(() => {
    timeout.mockRestore()
  })
  const bodies: unknown[] = []
  const { call, trace, waits } = fixture(
    async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return bodies.length === 1 ? interruptedBody(() => deadline.abort()) : success()
    },
    target('openai', 'gemini-test'),
  )
  await expect(call()).resolves.toEqual({ atoms: [] })
  expect(waits).toEqual([2000])
  expect(trace[1]).toMatchObject({ httpStatus: 200, timedOut: true, willRetry: true })
  expect(trace[1]!.errorType).not.toBe('InvalidResponse')
  expect(bodies[0]).toHaveProperty('reasoning_effort', 'low')
  expect(bodies[1]).toHaveProperty('thinking.type', 'disabled')
  expect(bodies[1]).not.toHaveProperty('reasoning_effort')
})

it('retries a dropped response body as a transport failure', async () => {
  const send = vi.fn(async () => success()).mockResolvedValueOnce(interruptedBody(() => {}))
  const { call, trace, waits } = fixture(send)
  await expect(call()).resolves.toEqual({ atoms: [] })
  expect(waits).toEqual([2000])
  expect(trace[1]).toMatchObject({ httpStatus: 200, timedOut: false, errorType: 'TransportError', willRetry: true })
})

it.each([
  ['malformed outer JSON', () => new Response('{')],
  ['non-object envelope', () => Response.json([])],
  ['invalid utility JSON', () => Response.json({ choices: [{ message: { content: '[]' } }] })],
  ['truncated output', () => Response.json({ choices: [{ message: { content: '{}' }, finish_reason: 'length' }] })],
] as const)('does not replay %s', async (_label, response) => {
  const send = vi.fn(async () => response())
  const { call, waits } = fixture(send)
  await expect(call()).rejects.toThrow(/invalid|exceeded/i)
  expect(waits).toEqual([])
  expect(send).toHaveBeenCalledTimes(1)
})

it('gives caller cancellation priority while reading the body', async () => {
  const { call, controller, trace, waits } = fixture(async () => interruptedBody(() => controller.abort()))
  await expect(call()).rejects.toThrow('cancelled')
  expect(waits).toEqual([])
  expect(trace.at(-1)).toMatchObject({ status: 'cancelled', willRetry: false })
})

it('stops when cancelled in the retry wait', async () => {
  const send = vi.fn(async () => new Response(null, { status: 503 }))
  let waited: AbortSignal | undefined
  const { call, controller, waits } = fixture(send, target(), signal => {
    waited = signal
    controller.abort()
  })
  await expect(call()).rejects.toThrow('cancelled')
  expect(waited).toBe(controller.signal)
  expect(waits).toEqual([2000])
  expect(send).toHaveBeenCalledTimes(1)
})
