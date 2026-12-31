import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { MessageChannel } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { hasCoreAssets } from '../node-paths.ts'
import { retain } from './episodes.ts'
import { coreRunnerGroups } from './worker-client.ts'
import { localTextClient, localTextService, sharedE5, type E5Request } from './shared-e5.ts'

const { open } = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('./e5-client.ts', () => ({ createE5Worker: open }))

function fixture() {
  const { port1, port2 } = new MessageChannel()
  const serve = localTextService('.', new URL(import.meta.url))
  const send = (id: number, signal = new AbortController().signal) => {
    const client = localTextClient(port1)
    return client.encode([String(id)], false, signal).finally(client.close)
  }
  const receive = async () => {
    const [request] = (await once(port2, 'message')) as [E5Request]
    expect(Object.keys(request).sort()).toEqual(['reply', 'type'])
    serve(request.reply)
    await once(request.reply, 'message')
    return request.reply
  }
  return {
    send,
    receive,
    async close() {
      port1.close()
      port2.close()
    },
  }
}

const echo = async (texts: string[]) => ({ vectors: texts.map(text => [Number(text)]) })

it('opens one private channel per serial operation and closes it before the next one', async () => {
  const { port1, port2 } = new MessageChannel()
  const client = localTextClient(port1)
  const signal = new AbortController().signal
  const connect = vi.fn(({ reply }: E5Request) => {
    reply.on('message', ({ value }: { value: string }) => reply.postMessage(value.length))
  })
  port2.on('message', connect)
  try {
    expect(await client.count('车站', 'passage', signal)).toBe(2)
    expect(await client.count('约定时间', 'query', signal)).toBe(4)
    expect(connect).toHaveBeenCalledTimes(1)
    const disconnected = once(connect.mock.calls[0]![0].reply, 'close')
    client.close()
    await disconnected
    expect(await client.count('下一局', 'query', signal)).toBe(3)
    expect(connect).toHaveBeenCalledTimes(2)
  } finally {
    client.close()
    port1.close()
    port2.close()
  }
})

it('shares one native session, drops cancelled queued work and routes each vector to its own caller', async () => {
  const gate = Promise.withResolvers<void>()
  const encode = vi.fn(echo).mockImplementationOnce(async rows => {
    await gate.promise
    return echo(rows)
  })
  const close = vi.fn()
  open.mockReset().mockReturnValue({ encode, close })
  const pool = fixture()
  try {
    const first = pool.send(11)
    await pool.receive()
    const controller = new AbortController()
    const second = pool.send(22, controller.signal)
    const cancelled = once(await pool.receive(), 'close')
    const third = pool.send(33)
    await pool.receive()
    expect(encode).toHaveBeenCalledTimes(1)
    controller.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    await cancelled
    gate.resolve()
    await expect(first).resolves.toEqual([[11]])
    await expect(third).resolves.toEqual([[33]])
    expect(encode).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledTimes(1)
  } finally {
    gate.resolve()
    await pool.close()
  }
  expect(close).not.toHaveBeenCalled()
})

it.each(['abort', 'failure'])('replaces only the failed encoder on %s without replaying a request', async mode => {
  const started = Promise.withResolvers<void>()
  const encode = vi.fn(async (_: string[], _query: boolean, signal: AbortSignal) => {
    started.resolve()
    if (mode === 'abort') await once(signal, 'abort')
    throw new Error('private encoder error')
  })
  const close = vi.fn()
  const next = vi.fn(echo)
  open.mockReset().mockReturnValueOnce({ encode, close }).mockReturnValueOnce({ encode: next, close: vi.fn() })
  const pool = fixture()
  try {
    const controller = new AbortController()
    const first = pool.send(55, controller.signal)
    await pool.receive()
    await started.promise
    if (mode === 'abort') {
      controller.abort()
      await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    } else await expect(first).rejects.toThrow('Local E5 request failed')
    const second = pool.send(66)
    await pool.receive()
    await expect(second).resolves.toEqual([[66]])
    expect(close).toHaveBeenCalledTimes(1)
    expect(encode).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(2)
  } finally {
    await pool.close()
  }
})

it('disconnects in-flight and late calls on world close', async () => {
  const { port1, port2 } = new MessageChannel()
  const hub = sharedE5()
  const local = localTextClient(port1)
  const signal = AbortSignal.timeout(10_000)
  port2.on('message', hub.accept)
  try {
    const task = local.count('星期四的月亮', 'passage', signal)
    await once(port2, 'message')
    const stopping = hub.close()
    await expect(task).rejects.toThrow()
    local.close()
    await stopping
    await expect(local.count('晚到的消息', 'query', signal)).rejects.toThrow()
  } finally {
    local.close()
    await hub.close()
    port1.close()
    port2.close()
  }
})

// Real Core and E5 threads load their own modules outside the test's native mock.
it.runIf(hasCoreAssets())(
  'keeps concurrent model groups and role indexes separate with real local E5',
  async () => {
    const groups = coreRunnerGroups(tmpdir())
    async function build(id: string, quote: string) {
      const role = groups.runnersFor({
        protocol: 'openai',
        endpoint: 'http://127.0.0.1:9/v1/chat/completions',
        model: id,
      })
      const scope = {
        worldAddress: { tenantId: 'tenant', worldId: 'world', branchId: 'branch' },
        characterId: 'character:' + id,
        asOfWorldSeq: 1,
      }
      const sources = [
        {
          sourceId: 'event:1',
          sourceHash: 'hash:' + id,
          worldSeq: 1,
          knownTick: 1,
          characterId: scope.characterId,
          worldAddress: scope.worldAddress,
          epistemicKind: 'reported_speech',
          text: 'character:player said: ' + quote,
        },
      ]
      const retained = await retain({ scope, sources }, async () => ({ atoms: [] }))
      const result = await role.build(
        {
          operation: 'build',
          scope,
          sources,
          retainedPrefix: { ...retained, episodes: [], observations: [] },
          aliasHistory: [],
        },
        AbortSignal.timeout(30_000),
      )
      expect(result.index).toMatchObject({ scope, sources, vectors: [expect.any(Array)] })
      return result.index
    }
    try {
      const a = () => build('friend', '星期四一起去喝茶。')
      const b = () => build('neighbour', '周末要去博物馆。')
      const [first, second] = await Promise.all([a(), b()])
      expect(JSON.stringify(first)).not.toContain('博物馆')
      expect(JSON.stringify(second)).not.toContain('喝茶')
      expect(await Promise.all([b(), a()])).toEqual([second, first])
    } finally {
      await groups.close()
    }
  },
  40_000,
)
