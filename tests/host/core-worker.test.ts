import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, basename, sep } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Worker } from 'node:worker_threads'
import { hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { CoreMemoryAdapter } from '../../packages/memory-core/src/core-memory.ts'
import { coreRunnerGroups, createCoreWorker } from '../../packages/memory-core/src/node/worker-client.ts'

const roots: string[] = []
const workers: ReturnType<typeof createCoreWorker>[] = []
afterEach(async () => {
  for (const worker of workers.splice(0)) await worker.close()
  for (const root of roots.splice(0)) {
    if (!resolve(root).startsWith(resolve(tmpdir()) + sep) || !basename(root).startsWith('core-worker-test-'))
      throw new Error('unexpected root')
    rmSync(root, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

function fixture(options: { recallTimeoutMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'core-worker-test-'))
  roots.push(root)
  const path = join(root, 'worker.mjs')
  writeFileSync(
    path,
    `import { parentPort, threadId, workerData } from 'node:worker_threads';
let count=0;
parentPort.on('message', async message => {
 if(message.type==='close'){parentPort.postMessage({type:'closed'});parentPort.close();return;}
 if(message.type!=='run') return;
 count++;
 if(message.input.operation==='exit') process.exit(0);
 if(message.input.operation==='slow') await new Promise(done=>setTimeout(done,250));
 if(message.input.operation==='reject') parentPort.postMessage({type:'result',id:message.id,error:{message:'Core fixture rejected'}});
 else parentPort.postMessage({type:'result',id:message.id,result:{threadId,count,scope:message.input.scope??null,config:workerData.runtimeConfig,secret:process.env.CORE_WORKER_TEST_SECRET??null}});
});`,
  )
  const worker = createCoreWorker(
    {
      HCW_LOCAL_MODEL: 'fixture',
      HCW_LOCAL_ENDPOINT: 'http://127.0.0.1:9/v1/chat/completions',
      HCW_MODEL_PROTOCOL: 'openai',
      HCW_LOCAL_API_KEY: 'MEMORY_KEY_BASE',
      HCW_HINDSIGHT_ONNX_DIR: root,
      UNRELATED_SECRET: 'MUST_NOT_CROSS',
    },
    { entry: path, ...options },
  )
  workers.push(worker)
  return worker
}

it('sends each validated archive once across alternating roles and reloads a restored prefix', async () => {
  const root = mkdtempSync(join(tmpdir(), 'core-worker-test-'))
  roots.push(root)
  // Empty authorized views exercise the real worker's low-information recall without invoking an encoder.
  const worker = createCoreWorker({ HCW_HINDSIGHT_ONNX_DIR: root })
  workers.push(worker)
  const address = { tenantId: 'tenant:test', worldId: 'world:fixture', branchId: 'branch:main' }
  const actors = ['character:a', 'character:b']
  const archives = Object.fromEntries(
    actors.map(characterId => {
      const scope = { worldAddress: address, characterId, asOfWorldSeq: 7 }
      return [
        characterId,
        {
          archive: { scope, sources: [], facts: [], episodes: [], observations: [] },
          index: { scope, sources: [], units: [], vectors: [], links: [], stats: {} },
        },
      ]
    }),
  )
  const replies: WorldJsonObject[] = []
  const adapter = new CoreMemoryAdapter(
    {
      head: () => ({ headSeq: 7, tick: 1 }),
      authorizedSources: () => [],
      eventTicks: () => [],
    } as never,
    root,
    address as never,
    async (input, signal) => {
      const result = await worker.run(input, signal)
      replies.push(result)
      return result
    },
  )
  const send = vi.spyOn(Worker.prototype, 'postMessage')
  try {
    adapter.restoreArchives(archives, actors)
    const project = (characterId: string) =>
      adapter.project(
        { context: { character: { characterId }, scene: { people: [] } }, continuation: false },
        AbortSignal.timeout(10000),
      )
    for (const actor of [...actors, ...actors]) expect((await project(actor)).context.memories).toEqual([])
    adapter.restoreArchives({ [actors[0]!]: archives[actors[0]!]! }, [actors[0]!])
    await project(actors[0]!)
    const inputs = send.mock.calls
      .map(([frame]) => frame)
      .filter(frame => frame.type === 'run')
      .map(frame => frame.input)
    expect(inputs.map(input => !!input.archive && !!input.index)).toEqual([true, true, false, false, true])
    expect(inputs[2]).not.toHaveProperty('archive')
    expect(inputs[2]).not.toHaveProperty('index')
    expect(
      replies.every(reply => reply.deliveryTrace && !('baselineRetrieval' in reply) && !('admission' in reply)),
    ).toBe(true)
    for (const reply of replies) {
      expect(reply.query).toEqual({
        mode: 'skip',
        semanticQuery: '',
        tokenCount: 0,
        truncated: false,
        originalHash: hashWorldJson('core-memory/query', ''),
      })
    }
    // A failed replacement must not displace the second role in just one of the processes.
    const selected = archives[actors[0]!]!
    const invalid = { ...selected, index: { ...selected.index, links: [['missing', 'other', 'semantic', 1, null]] } }
    adapter.restoreArchives({ [actors[0]!]: invalid }, [actors[0]!])
    await expect(project(actors[0]!)).rejects.toThrow('Invalid or foreign graph edge')
    expect((await project(actors[1]!)).context.memories).toEqual([])
    expect(send.mock.calls.at(-1)![0].input).not.toHaveProperty('index')
    const thread = send.mock.contexts[send.mock.calls.findIndex(([frame]) => frame.type === 'run')] as Worker
    await thread.terminate()
    expect((await project(actors[1]!)).context.memories).toEqual([])
    expect(send.mock.calls.filter(([frame]) => frame.type === 'run').at(-1)![0].input).toHaveProperty('index')
  } finally {
    send.mockRestore()
    await adapter.close()
  }
})

it('reuses one thread for role-scoped requests and transfers only the selected model config', async () => {
  vi.stubEnv('CORE_WORKER_TEST_SECRET', 'PARENT_ENV_SECRET')
  const worker = fixture(),
    a = await worker.run({ operation: 'build', scope: { characterId: 'character:a' } }, AbortSignal.timeout(5000)),
    b = await worker.run({ operation: 'recall', scope: { characterId: 'character:b' } }, AbortSignal.timeout(5000))
  expect(b.threadId).toBe(a.threadId)
  expect(b.count).toBe(2)
  expect(b.scope).toEqual({ characterId: 'character:b' })
  expect(b.secret).toBeNull()
  expect(b.config).toMatchObject({
    model: {
      protocol: 'openai',
      model: 'fixture',
      apiKey: 'MEMORY_KEY_BASE',
    },
    assetDirectory: expect.any(String),
  })
  expect(JSON.stringify(b.config)).not.toContain('MUST_NOT_CROSS')
  await worker.close()
})

it('loads source TypeScript workers with transform-types enabled', async () => {
  const worker = createCoreWorker()
  workers.push(worker)
  await expect(worker.run({ operation: 'reproject', archive: {} }, AbortSignal.timeout(5000))).rejects.toThrow(
    'Invalid memory object',
  )
})

it('rejects concurrent work and a failed operation without corrupting the reusable worker', async () => {
  const worker = fixture(),
    pending = worker.run({ operation: 'slow' }, AbortSignal.timeout(5000))
  await expect(worker.run({ operation: 'recall' }, AbortSignal.timeout(5000))).rejects.toThrow('等待')
  await expect(worker.run({ operation: 'reject' }, AbortSignal.timeout(5000))).rejects.toThrow('等待')
  // The first operation is still active; after it settles, a failure response leaves the thread usable.
  await pending
  await expect(worker.run({ operation: 'reject' }, AbortSignal.timeout(5000))).rejects.toThrow('fixture rejected')
  const next = await worker.run({ operation: 'recall' }, AbortSignal.timeout(5000))
  expect(next.count).toBe(3)
})

it('cancels and reaps an active thread before starting a clean worker on the next request', async () => {
  const worker = fixture(),
    first = await worker.run({ operation: 'recall' }, AbortSignal.timeout(5000)),
    cancel = new AbortController(),
    pending = worker.run({ operation: 'slow' }, cancel.signal)
  await expect(worker.run({ operation: 'recall' }, AbortSignal.timeout(5000))).rejects.toThrow('等待')
  cancel.abort()
  await expect(pending).rejects.toThrow('已取消')
  const restarted = await Promise.allSettled([
    worker.run({ operation: 'recall' }, AbortSignal.timeout(5000)),
    worker.run({ operation: 'recall' }, AbortSignal.timeout(5000)),
  ])
  expect(restarted.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(restarted.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(restarted.find(result => result.status === 'rejected')).toMatchObject({
    reason: expect.objectContaining({ message: expect.stringContaining('等待') }),
  })
  const next = restarted.find(
    (result): result is PromiseFulfilledResult<import('@perspectra/sdk/contracts').WorldJsonObject> =>
      result.status === 'fulfilled',
  )!.value
  expect(next.threadId).not.toBe(first.threadId)
  expect(next.count).toBe(1)
})

it('rejects a request immediately when its worker exits cleanly before replying', async () => {
  const worker = fixture()
  await expect(worker.run({ operation: 'exit' }, AbortSignal.timeout(5000))).rejects.toThrow('意外退出')
  const next = await worker.run({ operation: 'recall' }, AbortSignal.timeout(5000))
  expect(next.count).toBe(1)
})

it('enforces operation timeouts and close rejects in-flight and future requests', async () => {
  const worker = fixture({ recallTimeoutMs: 25 }),
    timed = worker.run({ operation: 'slow' }, AbortSignal.timeout(10000))
  await expect(timed).rejects.toThrow('超时')
  const pending = worker.run({ operation: 'slow' }, AbortSignal.timeout(5000)),
    rejected = expect(pending).rejects.toThrow('已关闭')
  await worker.close()
  await rejected
  await expect(worker.run({ operation: 'recall' }, AbortSignal.timeout(5000))).rejects.toThrow('已关闭')
})

it('serializes same-model recalls on the real single-flight worker without mixing role snapshots', async () => {
  const worker = fixture()
  const groups = coreRunnerGroups('D:/memory-data', () => ({
    recall: worker.run,
    build: async () => ({}),
    close: worker.close,
  }))
  const model = { protocol: 'openai', endpoint: 'http://127.0.0.1', model: 'fixture' }
  const signal = AbortSignal.timeout(5000)
  try {
    const a = groups.runnersFor(model)
    const b = groups.runnersFor({ ...model })
    const [first, second] = await Promise.all([
      a.recall({ operation: 'slow', scope: { characterId: 'character:a' } }, signal),
      b.recall({ operation: 'recall', scope: { characterId: 'character:b' } }, signal),
    ])
    expect(first).toMatchObject({ count: 1, scope: { characterId: 'character:a' } })
    expect(second).toMatchObject({ threadId: first.threadId, count: 2, scope: { characterId: 'character:b' } })
    const failed = a.recall({ operation: 'reject' }, signal)
    const next = b.recall({ operation: 'recall' }, signal)
    await Promise.all([
      expect(failed).rejects.toThrow('fixture rejected'),
      expect(next).resolves.toMatchObject({ count: 4 }),
    ])
  } finally {
    await groups.close()
  }
})

it('bounds the wait, frees a cancelled slot immediately and leaves other models and builds independent', async () => {
  const gate = Promise.withResolvers<void>()
  const seen: string[] = []
  const groups = coreRunnerGroups('D:/memory-data', () => ({
    recall: async input => {
      seen.push(String(input.actor))
      if (input.actor === 'a') await gate.promise
      return { actor: input.actor! }
    },
    build: async () => ({ built: true }),
  }))
  const model = { protocol: 'openai', endpoint: 'http://127.0.0.1', model: 'fixture' }
  const shared = groups.runnersFor(model)
  const other = groups.runnersFor({ ...model, model: 'other' })
  const signal = AbortSignal.timeout(5000)
  const cancel = new AbortController()
  const active = shared.recall({ actor: 'a' }, signal)
  try {
    const removed = shared.recall({ actor: 'b' }, cancel.signal)
    cancel.abort()
    await expect(removed).rejects.toMatchObject({ name: 'AbortError' })
    const next = shared.recall({ actor: 'c' }, signal)
    await expect(shared.recall({ actor: 'overflow' }, signal)).rejects.toThrow('队列已满')
    await expect(other.recall({ actor: 'd' }, signal)).resolves.toEqual({ actor: 'd' })
    await expect(shared.build({}, signal)).resolves.toEqual({ built: true })
    expect(seen).toEqual(['a', 'd'])
    gate.resolve()
    await expect(Promise.all([active, next])).resolves.toEqual([{ actor: 'a' }, { actor: 'c' }])
    expect(seen).toEqual(['a', 'd', 'c'])
  } finally {
    gate.resolve()
    await active
    await groups.close()
  }
})

it('closes both active and waiting recalls and rejects calls through a previously acquired group', async () => {
  const worker = fixture()
  const groups = coreRunnerGroups('D:/memory-data', () => ({
    recall: worker.run,
    build: async () => ({}),
    close: worker.close,
  }))
  const shared = groups.runnersFor({ protocol: 'openai', endpoint: 'http://127.0.0.1', model: 'fixture' })
  const signal = AbortSignal.timeout(5000)
  const pending = Promise.allSettled([
    shared.recall({ operation: 'slow' }, signal),
    shared.recall({ operation: 'recall' }, signal),
  ])
  await groups.close()
  for (const result of await pending)
    expect(result).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ message: expect.stringContaining('已关闭') }),
    })
  await expect(shared.recall({ operation: 'recall' }, signal)).rejects.toThrow('已关闭')
})

it('makes runner groups terminal after close and closes each model group once', async () => {
  const started: NodeJS.ProcessEnv[] = []
  let closes = 0
  const groups = coreRunnerGroups('D:/memory-data', environment => {
      started.push(environment)
      return {
        recall: async () => ({}),
        build: async () => ({}),
        close: async () => {
          closes++
        },
      }
    }),
    model = { protocol: 'openai', endpoint: 'http://127.0.0.1', model: 'fixture' }
  groups.runnersFor(model)
  await Promise.all([groups.close(), groups.close()])
  expect(started).toHaveLength(1)
  expect(closes).toBe(1)
  expect(() => groups.runnersFor({ ...model, model: 'later' })).toThrow('closed')
})
