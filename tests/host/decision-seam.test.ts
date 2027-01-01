import { packFixture } from '../support/pack-fixture.ts'
import { officialContextOrder } from '../../apps/host/src/official-bundle.ts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { DecisionInstance, RulesInstance, SeamProvider, WorldServices } from '@perspectra/sdk'
import { readTailSelection, restoreTail } from '../../apps/host/src/tail-storage.ts'
import { WorldStore } from '@perspectra/core/store'
import { afterEach, expect, it, vi } from 'vitest'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { createChatServer, fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { useDecisionInputs } from '../support/decision-inputs.ts'
import { movementAttention, watchMovement } from '../support/watch-movement.ts'

const inputFor = useDecisionInputs()
const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const MOVE = '/act move {"locationId":"location:front-room"}'
const speech = (text: string) => ({ decision: 'publish', segments: [{ type: 'speech', text }] })

function provider(instance: DecisionInstance, id = 'test-decision'): SeamProvider<DecisionInstance> {
  return { id, version: '1.0.0', open: async () => instance }
}

async function start(decisions: readonly SeamProvider<DecisionInstance>[], extra: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'perspectra-decision-seam-'))
  roots.push(root)
  const contexts: Record<string, unknown>[] = []
  const timing = { active: 0, peak: 0 }
  const server = createChatServer((request, response) => {
    let body = ''
    timing.active++
    timing.peak = Math.max(timing.peak, timing.active)
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', () => {
      contexts.push(inputFor({ body: JSON.parse(body) }).context)
      setTimeout(() => {
        timing.active--
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ message: { content: JSON.stringify(speech('模型说的。')) } }))
      }, 20)
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const runtime = await WorldHostRuntime.create({
    dataDirectory: root,
    packPath: packFixture('dynamic-scheduling'),
    models: fakeModels('http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1/chat/completions'),
    timeoutMs: 5000,
    ...extra,
    plugins: { decisions, ...(extra.plugins as object) },
  })
  runtimes.push(runtime)
  return { runtime, contexts, root, timing }
}

it('adds to the context a character decides on, in load order', async () => {
  let seen: unknown
  const { runtime, contexts } = await start([
    provider({ context: async request => ({ ...request, context: { ...request.context, weather: '下雨' } }) }, 'a'),
    provider(
      {
        context: async request => {
          seen = request.context.weather
          return { ...request, context: { ...request.context, mood: '安静' } }
        },
      },
      'b',
    ),
  ])
  await runtime.submit('有人在吗？')
  expect(seen).toBe('下雨')
  expect(contexts[0]).toMatchObject({ weather: '下雨', mood: '安静' })
})

it('detaches mutating third-party inputs and retained results on both sides of the official context steps', async () => {
  const before = { value: 'before' }
  const after = { value: 'after' }
  const observed: string[] = []
  const first = provider(
    {
      context: async request => {
        before.value = 'before'
        Object.assign(request.context, { before })
        return request
      },
    },
    'before',
  )
  const last = provider(
    {
      context: async request => {
        before.value = 'retained-before'
        observed.push(JSON.stringify(request.context.before))
        Object.assign(request.context.before!, { value: 'updated-by-last' })
        after.value = 'after'
        Object.assign(request.context, { after })
        return request
      },
      decide: async (request, next) => {
        after.value = 'retained-after'
        return next(request)
      },
    },
    'after',
  )
  const { runtime, contexts } = await start([first, last], {
    serialScheduling: true,
    plugins: { decisionOrder: [first.id, ...officialContextOrder, last.id] },
  })
  await runtime.submit('你好')
  expect(contexts.length).toBeGreaterThan(0)
  expect(observed).toEqual(contexts.map(() => JSON.stringify({ value: 'before' })))
  expect(before.value).toBe('retained-before')
  expect(after.value).toBe('retained-after')
  for (const context of contexts)
    expect(context).toMatchObject({ before: { value: 'updated-by-last' }, after: { value: 'after' } })
})

it('wraps the decision and can decide again with a revised request', async () => {
  const { runtime, contexts } = await start(
    [
      provider({
        decide: async (request, next) => {
          await next(request)
          return next({ ...request, context: { ...request.context, revised: true } })
        },
      }),
    ],
    { serialScheduling: true },
  )
  const state = await runtime.submit('你好')
  expect(contexts.length).toBeGreaterThan(1)
  expect(contexts[1]).toMatchObject({ revised: true })
  expect(state.debug.execution).toMatchObject({
    usage: {
      logicalDecisions: contexts.length / 2,
      sends: contexts.length,
      observedHttpAttempts: contexts.length,
      uncachedInputTokens: 11 * contexts.length,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  })
  expect(state.transcript.some(line => line.text.includes('模型说的'))).toBe(true)
})

it('can answer without calling the model, and the turn still validates the answer', async () => {
  const good = await start([provider({ decide: async () => speech('插件替角色说的。') })], { serialScheduling: true })
  const state = await good.runtime.submit('你好')
  expect(good.contexts).toHaveLength(0)
  expect(state.transcript.some(line => line.text.includes('插件替角色说的'))).toBe(true)

  const bad = await start(
    [
      provider({
        decide: async () => ({
          decision: 'perform',
          actionType: 'move',
          parameters: { locationId: 'location:nowhere' },
        }),
      }),
    ],
    { serialScheduling: true },
  )
  await bad.runtime.submit('你好')
  const store = new WorldStore(join(bad.root, 'world.sqlite'))
  const moves = store
    .readEvents(bad.runtime.address)
    .filter(event => JSON.stringify(event.data).includes('location:nowhere') && event.eventType !== 'action.rejected')
  store.close()
  expect(moves.filter(event => (event.data as { status?: string }).status === 'accepted')).toEqual([])
  expect(moves.filter(event => event.eventType === 'character.moved')).toEqual([])
})

it('fails the round when a decision implementation throws, and keeps the input', async () => {
  let fail = true
  const { runtime } = await start([
    provider({
      context: async request => {
        if (fail) throw new Error('decision bug')
        return request
      },
    }),
  ])
  const failed = await runtime.submit('有人在吗？')
  expect(failed.error).toBe(true)
  expect(failed.transcript.some(line => line.player)).toBe(true)
  fail = false
  expect((await runtime.submit('你好')).error).toBe(false)
})

it('closes the instances already open when a later one cannot open', async () => {
  const close = vi.fn()
  await expect(
    start([
      provider({ close }, 'first'),
      {
        id: 'broken-decision',
        version: '1.0.0',
        open: async () => {
          throw new Error('cannot open')
        },
      },
    ]),
  ).rejects.toThrow('broken-decision')
  expect(close).toHaveBeenCalledTimes(1)
})

it('opens and closes implementations for each regeneration candidate', async () => {
  let opened = 0,
    closed = 0
  const { runtime } = await start([
    {
      id: 'counting',
      version: '1.0.0',
      open: async () => {
        opened++
        return { close: () => void closed++ }
      },
    },
  ])
  const state = await runtime.submit(MOVE)
  const before = opened
  await runtime.regenerate(state.tailRound!.id!, 'decision-seam-regeneration')
  expect(opened).toBeGreaterThan(before)
  await runtime.close()
  runtimes.length = 0
  expect(closed).toBe(opened)
})

it('schedules serially while an implementation declares serial', async () => {
  const free = await start([provider({})], { attention: movementAttention })
  await watchMovement(free.runtime, ['character:companion', 'character:friend'])
  await free.runtime.submit(MOVE)
  expect(free.timing.peak).toBeGreaterThan(1)
  const serial = await start([provider({ serial: true })], { attention: movementAttention })
  await watchMovement(serial.runtime, ['character:companion', 'character:friend'])
  await serial.runtime.submit(MOVE)
  expect(serial.timing.peak).toBe(1)
})

it('reports commits and debug state', async () => {
  const heads: number[] = []
  const { runtime } = await start([
    provider({ committed: head => void heads.push(head), debug: () => ({ testDecision: { heads: heads.length } }) }),
  ])
  await runtime.submit(MOVE)
  expect(heads.length).toBeGreaterThan(0)
  expect(heads).toEqual([...heads].sort((a, b) => a - b))
  expect((await runtime.state()).debug.testDecision).toMatchObject({ heads: heads.length })
})

it('names the implementation and logs when it fails, but not for a failure inside next', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { runtime } = await start(
    [
      provider(
        {
          decide: async () => {
            throw new Error('decide bug')
          },
        },
        'buggy-decision',
      ),
    ],
    { serialScheduling: true },
  )
  const state = await runtime.submit('你好')
  expect(state.notice).toContain('buggy-decision')
  expect(log.mock.calls.flat().map(String).join(' ')).toContain('buggy-decision')
  expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('decide bug')
})

it('replaces one official step while projecting memory exactly once per decision', async () => {
  let projections = 0
  const { runtime, contexts } = await start(
    [
      provider(
        { context: async request => ({ ...request, context: { ...request.context, expressions: ['custom'] } }) },
        'official-context-expressions',
      ),
    ],
    {
      serialScheduling: true,
      stageExpressions: { 'character:friend': ['original'] },
      plugins: {
        memory: {
          id: 'counted-memory',
          version: '1.0.0',
          open: async () => ({
            project: async <T extends import('@perspectra/sdk').MemoryRequest>(request: T) => {
              projections++
              return { ...request, context: { ...request.context, recalled: true } }
            },
          }),
        },
      },
    },
  )
  await runtime.submit('你好')
  expect(contexts.length).toBeGreaterThan(0)
  expect(projections).toBe(contexts.length)
  expect(contexts.every(context => context.recalled && JSON.stringify(context.expressions) === '["custom"]')).toBe(true)
})

it('keeps an explicit shortened context order from reusing a step that was just disabled', async () => {
  const order = [...officialContextOrder]
  const { runtime } = await start([], { serialScheduling: true, plugins: { decisionOrder: order } })
  const state = await runtime.submit('你好')
  order.pop()
  await expect(runtime.regenerate(state.tailRound!.id!, 'disabled-step')).rejects.toThrow('环境')
})

it('does not restore an omitted official step and rejects a changed order for old candidates', async () => {
  const order = officialContextOrder.filter(id => id !== 'official-context-expressions')
  const { runtime, contexts } = await start([], {
    serialScheduling: true,
    stageExpressions: { 'character:friend': ['original'] },
    plugins: { decisionOrder: order },
  })
  const state = await runtime.submit('你好')
  expect(contexts.length).toBeGreaterThan(0)
  expect(contexts.every(context => context.expressions === undefined)).toBe(true)
  order.reverse()
  await expect(runtime.regenerate(state.tailRound!.id!, 'changed-order')).rejects.toThrow('环境')
})

it('runs the knowledge replacement example after authorized status without disclosing other purses', async () => {
  const packRoot = mkdtempSync(join(tmpdir(), 'perspectra-knowledge-replacement-'))
  roots.push(packRoot)
  const packPath = join(packRoot, 'pack')
  cpSync(packFixture('status-market'), packPath, { recursive: true })
  const file = join(packPath, 'knowledge.json')
  const knowledge = JSON.parse(readFileSync(file, 'utf8'))
  knowledge.entries[0].when = {
    type: 'object',
    required: ['self'],
    properties: {
      self: { type: 'object', required: ['money'], properties: { money: { const: 100 } } },
    },
  }
  writeFileSync(file, JSON.stringify(knowledge))
  const baseline = await start([], { packPath, serialScheduling: true })
  await baseline.runtime.submit('今天集市有什么安排？')
  expect(baseline.contexts.some(context => (context.knowledge as { entries: unknown[] }).entries.length > 0)).toBe(true)
  const plugins = await loadHostPlugins([
    {
      id: 'focused-knowledge',
      path: resolve('examples/host-plugins/focused-knowledge.mjs'),
      enabled: true,
      nativeAllowed: true,
      config: { maximumEntries: 0 },
    },
  ])
  try {
    expect(plugins.skipped).toEqual([])
    const { runtime, contexts } = await start(plugins.seams.decisions ?? [], {
      serialScheduling: true,
      packPath,
    })
    await runtime.submit('今天集市有什么安排？')
    expect(contexts.length).toBeGreaterThan(0)
    for (const context of contexts) {
      const actor = (context.character as { characterId: string }).characterId
      const known = context.knownStatus as { key: string; holderId: string | null }[]
      expect(known.filter(entry => entry.key === 'money').length).toBeGreaterThan(0)
      expect(known.filter(entry => entry.key === 'money').every(entry => entry.holderId === actor)).toBe(true)
      expect((context.knowledge as { entries: unknown[] }).entries).toEqual([])
    }
  } finally {
    await plugins.close()
  }
})

it.each(['neither', 'one', 'both'])(
  'B11 validates cross-service directory ownership before opening providers (%s sharing)',
  async mode => {
    const seen: string[] = []
    const decision: SeamProvider<DecisionInstance> = {
      ...provider({}, 'shared-provider'),
      ...(mode === 'both' ? { sharedDataDirectory: true as const } : {}),
      async open(services) {
        seen.push(services.dataDirectory)
        return {}
      },
    }
    const rules: SeamProvider<RulesInstance> = {
      id: 'shared-provider',
      version: '1',
      ...(mode !== 'neither' ? { sharedDataDirectory: true as const } : {}),
      async open(services) {
        seen.push(services.dataDirectory)
        return {
          resolve: (context, next) => next(context),
          affordances: (context, next) => next(context),
        }
      },
    }
    const open = start([decision], { plugins: { rules: [rules] } })
    if (mode !== 'both') {
      const failure = await open.then(
        () => undefined,
        (error: Error) => error,
      )
      expect.soft(failure?.message ?? '').toContain('shared-provider')
      expect(seen).toEqual([])
      return
    }
    const { root } = await open
    expect(seen).toEqual([join(root, 'plugins', 'shared-provider'), join(root, 'plugins', 'shared-provider')])
  },
)

it('B11 snapshots every durable byte but skips an explicitly disposable plugin cache', async () => {
  let service: WorldServices | undefined
  const { runtime, root } = await start([
    {
      id: 'cache-demo',
      version: '1',
      async open(world) {
        service = world
        return {}
      },
    },
  ])
  const persistent = service!.dataDirectory
  // On an older Host this disposable artifact has to live with the other plugin files.
  const cache = service!.cacheDirectory ?? join(persistent, 'cache')
  expect(persistent).toBe(join(root, 'plugins', 'cache-demo'))
  expect.soft(cache).toBe(join(root, 'plugin-cache', 'cache-demo'))
  const temporary = Buffer.alloc(1024 * 1024 + 3, 42),
    durable = Buffer.from('must survive')
  for (const [path, bytes] of [
    [persistent, durable],
    [cache, temporary],
  ] as const) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'same-name.bin'), bytes)
  }
  await runtime.submit('记录插件数据。')
  const base = join(root, '.tail', 'bases', readTailSelection(root)!.tail!.base)
  const manifest = JSON.parse(readFileSync(join(base, 'snapshot.json'), 'utf8'))
  const matches = manifest.files.filter((row: { name: string }) => row.name.endsWith('same-name.bin'))
  expect(matches).toEqual([expect.objectContaining({ name: 'plugins/cache-demo/same-name.bin' })])
  const restored = join(root, 'test-restored')
  await restoreTail(base, restored)
  expect(readFileSync(join(restored, 'plugins', 'cache-demo', 'same-name.bin'))).toEqual(durable)
  expect(existsSync(join(restored, 'plugin-cache', 'cache-demo', 'same-name.bin'))).toBe(false)
  expect(readFileSync(join(cache, 'same-name.bin')).length).toBe(temporary.length)
}, 30000)

it.each(['serial', 'parallel', 'replaced', 'ambiguous'] as const)(
  'candidate history: selects only A across two next calls (%s)',
  async mode => {
    const server = await startFakeProvider('openai', call => {
      const variant = inputFor(call).context.variant
      const tag = variant === 'CANDIDATE_A' ? 'A' : variant === 'CANDIDATE_B' ? 'B' : undefined
      return tag
        ? {
            calls: [{ name: 'recall_observations', args: { keyword: 'SEARCH_' + (mode === 'ambiguous' ? 'A' : tag) } }],
          }
        : { text: 'abstain' }
    })
    const base = fakeModels(server.endpoint).default
    let decided = false
    const answers: unknown[] = []
    try {
      const { runtime } = await start(
        [
          provider({
            decide: async (request, next) => {
              if (decided) return next(request)
              decided = true
              const ask = (tag: string) =>
                next({ ...request, context: { ...request.context, variant: 'CANDIDATE_' + tag } })
              const a = ask('A')
              if (mode !== 'parallel') await a
              const b = ask('B')
              answers.push(...structuredClone(await Promise.all([a, b])))
              if (mode === 'replaced')
                return {
                  ops: [{ kind: 'query', tool: 'recall_observations', args: { keyword: 'third' }, callId: 'call_0' }],
                }
              return a
            },
          }),
        ],
        {
          serialScheduling: true,
          executionBudget: { maxActivations: 1 },
          models: {
            default: { ...base, decision: { ...base.decision, toolProtocolMode: 'native_multi' } },
            characters: {},
          },
        },
      )
      const state = await runtime.submit('你好')
      expect(answers).toMatchObject(
        ['A', mode === 'ambiguous' ? 'A' : 'B'].map(tag => ({ ops: [{ args: { keyword: 'SEARCH_' + tag } }] })),
      )
      expect(state.debug.execution).toMatchObject({ usage: { logicalDecisions: 2, sends: 3, observedHttpAttempts: 3 } })
      expect(server.calls).toHaveLength(3)
      const wire = server.calls.map(c => JSON.stringify(c.body.messages))
      expect(
        wire
          .slice(0, 2)
          .map(row => row.match(/CANDIDATE_[AB]/g))
          .sort(),
      ).toEqual([['CANDIDATE_A'], ['CANDIDATE_B']])
      expect(wire[2]).not.toContain('SEARCH_B')
      if (mode === 'replaced' || mode === 'ambiguous')
        expect(server.calls[2]!.body.messages).not.toEqual(
          expect.arrayContaining([expect.objectContaining({ role: 'assistant', tool_calls: expect.anything() })]),
        )
      else expect(wire[2]).toContain('SEARCH_A')
    } finally {
      await server.close()
    }
  },
)
