import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmInstance, MemoryInstance, SeamProvider, WorldReader } from '@perspectra/sdk'
import { CORE_MEMORY_ID } from '../../apps/host/src/official-bundle.ts'
import { TailSnapshotCache } from '../../apps/host/src/tail-storage.ts'
import { WorldStore } from '@perspectra/core/store'
import { expect, it, vi } from 'vitest'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

async function runHost(
  work: (host: WorldHostRuntime) => Promise<void>,
  plugins: { memory?: SeamProvider<MemoryInstance>; llm?: SeamProvider<LlmInstance> } = {},
) {
  const data = mkdtempSync(join(tmpdir(), 'tail-lifecycle-'))
  const opened = vi.spyOn(WorldHostCore, 'create')
  try {
    const host = await WorldHostRuntime.create({
      packPath: packFixture('dynamic-scheduling'),
      dataDirectory: data,
      models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
      plugins: {
        llm: {
          id: 'local-stub',
          version: '1.0.0',
          open: async () => ({ send: async () => ({ decision: 'abstain' }) }),
        },
        ...plugins,
      },
    })
    await work(host)
    await host.close()
  } finally {
    // If the owner's gate is stranded, still dispose every SQLite handle in the isolated fixture.
    for (const result of opened.mock.settledResults) if (result.type === 'fulfilled') await result.value.close()
    vi.restoreAllMocks()
    rmSync(data, { recursive: true, force: true })
  }
}

function memory(open: SeamProvider<MemoryInstance>['open']): SeamProvider<MemoryInstance> {
  return { id: 'strict-holds', version: '1.0.0', open }
}

it('refuses memory reads during shutdown while the Fiber still waits for snapshot preparation', async () => {
  const preparing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const closing = Promise.withResolvers<void>()
  const close = WorldHostCore.prototype.close
  vi.spyOn(TailSnapshotCache.prototype, 'prepare').mockImplementationOnce(async () => {
    preparing.resolve()
    await release.promise
  })
  vi.spyOn(WorldHostCore.prototype, 'close').mockImplementationOnce(function (this: WorldHostCore) {
    const result = close.call(this)
    closing.resolve()
    return result
  })
  let reader!: WorldReader
  await runHost(
    async host => {
      try {
        await host.submit('打开备份。')
        await preparing.promise
        expect(reader.head().headSeq).toBeGreaterThan(0)
        const done = host.close()
        await closing.promise
        expect(() => reader.head()).toThrow('branch runtime expired')
        release.resolve()
        await done
        expect(() => reader.head()).toThrow('closed')
      } finally {
        release.resolve()
      }
    },
    {
      memory: {
        id: CORE_MEMORY_ID,
        version: '1.0.0',
        open: async services => {
          reader = services.world
          return { project: async request => request }
        },
      },
    },
  )
})

it('binds each retained memory reader to its own live runtime across a tail switch', async () => {
  const readers: WorldReader[] = []
  await runHost(
    async host => {
      const first = await host.submit('切换故事。')
      const original = readers[0]!
      const borrowed = vi.spyOn(WorldStore.prototype, 'isInTransaction', 'get')
      expect(original.head().headSeq).toBe(first.debug.headSeq)
      original.head()
      expect(borrowed.mock.contexts).toHaveLength(2)
      expect(borrowed.mock.contexts[0]).toBe(borrowed.mock.contexts[1])
      const next = await host.regenerate(first.tailRound!.id!, randomUUID())
      expect(() => original.head()).toThrow(/closed|expired/)
      const replacement = readers.at(-1)!
      expect(replacement).not.toBe(original)
      expect(replacement.head().headSeq).toBe(next.debug.headSeq)
      const peer = new WorldStore(join(host.dataDirectory, 'world.sqlite'))
      try {
        peer.takeControl(host.address)
        expect(() => replacement.head()).toThrow('branch runtime expired')
      } finally {
        peer.close()
      }
    },
    {
      memory: {
        id: CORE_MEMORY_ID,
        version: '1.0.0',
        open: async services => {
          readers.push(services.world)
          return { project: async request => request }
        },
      },
    },
  )
})

it.each(['holdInstallation', 'beginPlayerInput', 'finishInput', 'releaseInstallation'] as const)(
  'releases the turn gate and all acquired holds when %s throws',
  async fault => {
    let fail = true
    let held = 0
    const failOnce = (step: string) => {
      if (fail && step === fault) {
        fail = false
        throw new Error(step)
      }
    }
    const begin = WorldHostCore.prototype.beginPlayerInput
    vi.spyOn(WorldHostCore.prototype, 'beginPlayerInput').mockImplementationOnce(function (this: WorldHostCore) {
      failOnce('beginPlayerInput')
      const finish = begin.call(this)
      return () => {
        finish()
        failOnce('finishInput')
      }
    })
    await runHost(
      async host => {
        await expect(host.submit('第一回。')).rejects.toThrow(fault)
        expect.soft(held).toBe(0)
        expect.soft(host.externalCharacterControl(['character:friend']).inspect().blocked).toBeNull()
        expect((await host.state()).busy).toBe(false)
        const next = await host.submit('继续。')
        expect(next.transcript.some(line => line.text === '继续。')).toBe(true)
        expect(held).toBe(0)
      },
      {
        memory: memory(async () => ({
          project: async request => request,
          holdInstallation() {
            failOnce('holdInstallation')
            held++
          },
          releaseInstallation() {
            held--
            failOnce('releaseInstallation')
          },
        })),
      },
    )
  },
)

it.each(['stimulus', 'notice', 'regenerate', 'select'] as const)(
  'releases the %s gate when acquiring a hold fails',
  async operation => {
    let fail = false
    await runHost(
      async host => {
        const first = await host.submit('岔路口。')
        const second = operation === 'select' ? await host.regenerate(first.tailRound!.id!, randomUUID()) : first
        const tail = second.tailRound!
        fail = true
        const result = {
          stimulus: () => host.processStimulus(),
          notice: () => host.readPostedNotice('unavailable'),
          regenerate: () => host.regenerate(tail.id!, randomUUID()),
          select: () => host.selectCandidate(tail.id!, tail.candidateIds![0]!, randomUUID()),
        }[operation]()
        await expect(result).rejects.toMatchObject({ operation: 'holdInstallation' })
        expect(await host.state()).toMatchObject({ busy: false, tailRound: { id: tail.id, regenerating: false } })
        expect(host.externalCharacterControl(['character:friend']).inspect().blocked).toBeNull()
      },
      {
        memory: memory(async () => ({
          project: async request => request,
          holdInstallation() {
            if (fail) throw new Error('unable to hold')
          },
        })),
      },
    )
  },
)

it('balances each memory instance across regeneration, failed validation and selection', async () => {
  const instances: { held: number; closed: boolean }[] = []
  const check = () => {
    expect(instances.filter(instance => !instance.closed)).toHaveLength(1)
    expect(instances.map(instance => instance.held)).toEqual(instances.map(() => 0))
  }
  await runHost(
    async host => {
      const first = await host.submit('重新生成。')
      const second = await host.regenerate(first.tailRound!.id!, randomUUID())
      check()
      const select = () => host.selectCandidate(second.tailRound!.id!, first.tailRound!.id!, randomUUID())
      vi.spyOn(WorldHostCore.prototype, 'validateCognition').mockImplementationOnce(() => {
        throw new Error('validation failed')
      })
      await expect(select()).rejects.toThrow('validation failed')
      check()
      await select()
      check()
    },
    {
      memory: memory(async () => {
        const instance = { held: 0, closed: false }
        instances.push(instance)
        return {
          project: async request => request,
          holdInstallation: () => void instance.held++,
          releaseInstallation() {
            if (!instance.held) throw new Error('unpaired release')
            instance.held--
          },
          close: () => void (instance.closed = true),
        }
      }),
    },
  )
  expect(instances.every(instance => instance.closed)).toBe(true)
}, 30_000)

async function bounded<T>(promise: Promise<T>, label: string) {
  const deadline = Promise.withResolvers<never>()
  const timer = setTimeout(() => deadline.reject(new Error(label + ' did not settle')), 3000)
  try {
    return await Promise.race([promise, deadline.promise])
  } finally {
    clearTimeout(timer)
  }
}

it.each(['close', 'cancelRegeneration', 'cancelOpening', 'cancelSelection'] as const)(
  '%s interrupts a blocked display before waiting for the turn to finish',
  async operation => {
    let armed = operation !== 'cancelSelection'
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await runHost(
      async host => {
        const first = operation !== 'close' ? await host.submit('原候选。') : undefined
        const current =
          operation === 'cancelSelection' ? await host.regenerate(first!.tailRound!.id!, randomUUID()) : first
        armed = true
        const turn =
          operation === 'cancelSelection'
            ? host.selectCandidate(current!.tailRound!.id!, first!.tailRound!.id!, randomUUID())
            : first
              ? host.regenerate(first.tailRound!.id!, randomUUID())
              : host.submit('展示中。')
        const result = Promise.allSettled([turn])
        try {
          await bounded(entered.promise, 'display entry')
          if (operation === 'cancelSelection') {
            await expect.soft(host.submit('切换时不能抢写。')).rejects.toThrow('等待')
            const displayed = await bounded(host.state(), 'state during selection')
            expect(displayed).toMatchObject({
              busy: true,
              tailRound: { id: current!.tailRound!.id, regenerating: true },
            })
            expect(displayed.transcript).toEqual(current!.transcript)
          }
          if (first) {
            await host.cancelRegeneration()
            const [cancelled] = await bounded(result, 'regeneration')
            expect(cancelled.status).toBe('rejected')
            expect(await host.state()).toMatchObject({ busy: false, tailRound: { id: current!.tailRound!.id } })
          } else {
            const closing = host.close()
            expect(host.close()).toBe(closing)
            await bounded(Promise.all([closing, result]), 'close')
          }
        } finally {
          release.resolve()
          await result
          await host.close()
        }
      },
      {
        llm: {
          id: 'blocking-display',
          version: '1.0.0',
          open: async world => {
            let sent = false
            return {
              send: async () => {
                sent = true
                return { decision: 'abstain' }
              },
              display: async view => {
                if (
                  (sent && operation === 'close') ||
                  (armed &&
                    world.candidate &&
                    (sent || operation === 'cancelOpening' || operation === 'cancelSelection'))
                ) {
                  entered.resolve()
                  await release.promise
                }
                return view
              },
            }
          },
        },
      },
    )
  },
  15_000,
)

it('close interrupts the first display while reopening the previous world after failed selection', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let blockReopen = false
  await runHost(
    async host => {
      const first = await host.submit('原候选。')
      const second = await host.regenerate(first.tailRound!.id!, randomUUID())
      vi.spyOn(WorldHostCore.prototype, 'validateCognition').mockImplementationOnce(() => {
        blockReopen = true
        throw new Error('selection validation failed')
      })
      const result = Promise.allSettled([
        host.selectCandidate(second.tailRound!.id!, first.tailRound!.id!, randomUUID()),
      ])
      try {
        await bounded(entered.promise, 'rollback display entry')
        const closing = host.close()
        const [, [selection]] = await bounded(Promise.all([closing, result]), 'close during rollback')
        expect(selection.status).toBe('rejected')
      } finally {
        release.resolve()
        await result
        await host.close()
      }
    },
    {
      llm: {
        id: 'blocking-rollback-display',
        version: '1.0.0',
        open: async world => ({
          send: async () => ({ decision: 'abstain' }),
          display: async view => {
            if (blockReopen && !world.candidate) {
              entered.resolve()
              await release.promise
            }
            return view
          },
        }),
      },
    },
  )
}, 20_000)
