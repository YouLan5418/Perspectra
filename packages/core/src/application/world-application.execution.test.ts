import { reflectionPolicy } from '@perspectra/providers/mind'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { createCoreRulebookRegistry } from '@perspectra/core/kernel'
import type { ExecutionSchedulerRound } from './scheduler-round.ts'
import type { SchedulerRound, SchedulerResult } from '@perspectra/sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { HostCallbackErrors, hostCallback } from '@perspectra/core/runtime'
import { WorldApplication } from './world-application.ts'
import { brandId } from '@perspectra/sdk/contracts'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { createSchedulerRound } from './scheduler-round.ts'
import { CharacterViewBuilder, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { executeWorldRound, advanceLogicalTime, registerDueEffect } from './world-round-execution.ts'
import { frozenInteractionWorld, basicInteractionPackage } from '../../../../tests/fixtures/frozen-interaction-world.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})
async function fixture(callbacks?: HostCallbackErrors) {
  const root = mkdtempSync(join(tmpdir(), 'public-execution-'))
  const app = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  cleanup.push(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  app.activate(world)
  const scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({
    scope,
    address: world.manifest.address,
    ...(callbacks ? { callbacks } : {}),
  })
  const request = engine.beginRequest()
  return { root, app, scope, engine, request, address: world.manifest.address }
}

it('runs a system cycle with no player input and commits hooks in stable order, then reacts within the same grant', async () => {
  const { app, engine, request, address } = await fixture()
  const before = await app.head(address)
  const order: string[] = []
  const hook = (pluginId: string) => ({
    pluginId,
    hookId: 'end',
    resolve: () => {
      order.push(pluginId)
      return { events: [], authority: { pluginId } }
    },
  })
  engine.registerCoreCycleEndHook(hook('z'))
  engine.registerCoreCycleEndHook(hook('a'))
  const cycle = request.openCycle()
  const react = vi.fn(async (control: import('./execution-engine.ts').ExecutionCycleControl) => {
    const result = await control.activate(brandId('character:npc', 'CharacterId'), async () => ({
      status: 'abstained',
      calls: 0,
      controlledCommitted: false,
      publicationCommitted: false,
    }))
    expect(result.status).toBe('abstained')
  })
  expect((await cycle.complete(react)).status).toBe('completed')
  expect(order).toEqual(['a', 'z'])
  expect((await app.head(address)).tick).toBe(before.tick + 2)
  expect(react).toHaveBeenCalledOnce()
  expect(request.snapshot().usedActivations).toBe(1)
})

it('preserves earlier atomic settlements and safely reports a failing or invalid later hook', async () => {
  const { app, engine, request, address } = await fixture()
  const before = await app.head(address)
  engine.registerCoreCycleEndHook({
    pluginId: 'a',
    hookId: 'end',
    resolve: () => ({ events: [], authority: { ok: true } }),
  })
  const remove = engine.registerCoreCycleEndHook({
    pluginId: 'b',
    hookId: 'end',
    resolve: () => {
      throw new Error('PRIVATE_NATIVE_CONTEXT')
    },
  })
  const later = vi.fn(() => undefined)
  engine.registerCoreCycleEndHook({ pluginId: 'c', hookId: 'end', resolve: later })
  const result = await request.runCycle(async () => {})
  expect(result).toMatchObject({
    status: 'failed',
    failure: { origin: 'plugin', pluginId: 'b', operation: 'onCycleEnd' },
  })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_NATIVE_CONTEXT')
  expect((await app.head(address)).tick).toBe(before.tick + 1)
  expect(later).not.toHaveBeenCalled()
  remove()
  engine.registerCoreCycleEndHook({
    pluginId: 'b',
    hookId: 'end',
    resolve: () => ({
      events: [{ eventType: 'world.tick-advanced', eventVersion: 1, data: { tick: 999 } }],
      authority: {},
    }),
  })
  const invalid = await request.runCycle(async () => {})
  expect(invalid.status).toBe('failed')
  expect(invalid.failure).toMatchObject({ pluginId: 'b' })
  expect((await app.head(address)).tick).toBe(before.tick + 2)
})

it('propagates commit failures as the original core error and closes grants with the owning scope', async () => {
  const { app, engine, request, address, scope } = await fixture()
  const before = await app.head(address)
  const failure = new Error('core storage failed')
  engine.registerCoreCycleEndHook({ pluginId: 'test', hookId: 'end', resolve: () => ({ events: [], authority: {} }) })
  vi.spyOn(WorldStore.prototype, 'commitRound').mockRejectedValueOnce(failure)
  await expect(request.runCycle(async () => {})).rejects.toBe(failure)
  expect(await app.head(address)).toEqual(before)
  await scope.close()
  expect(request.signal.aborted).toBe(true)
  expect(() => engine.beginRequest()).toThrow('closed')
})

it('discards limited settlement effects when the request is cancelled during adjudication', async () => {
  const { app, engine, address } = await fixture()
  const controller = new AbortController()
  const request = engine.beginRequest({ signal: controller.signal })
  const before = await app.head(address)
  const limited = vi.fn(() => {
    controller.abort()
    return { events: [], authority: { earned: true } }
  })
  engine.registerCoreCycleEndHook({
    pluginId: 'test',
    hookId: 'clock',
    resolve: () => undefined,
    resolveOnCallLimit: limited,
  })
  const cycle = request.openCycle()
  cycle.control.observe('call_limit')
  await cycle.complete()
  expect(limited).toHaveBeenCalledOnce()
  expect(await app.head(address)).toEqual(before)
})

it('rejects a foreign application scope before mounting a world', async () => {
  const { app, address } = await fixture()
  const other = new WorldApplication({ worldPath: 'unused-world', sessionPath: 'unused-session' })
  cleanup.push(() => other.close())
  const scope = await other.createInstanceScope()
  await expect(app.createExecutionEngine({ scope, address })).rejects.toThrow('another application')
})

it.each(['disabled', 'offline', 'provisioning'] as const)(
  'blocks %s participants before activation or model work',
  async state => {
    const { app, address, scope, request } = await fixture()
    await app.admin.setCharacterAvailability(address, npc, state, 'manual')
    const before = await app.head(address)
    const decide = vi.fn(async () => ({ decision: 'publish', segments: [{ type: 'speech', text: '不应出现' }] }))
    await app.withExecutionResources({ address, scope }, async ({ createTurn }) => {
      const turn = createTurn({
        loop: officialCharacterLoop,
        rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
        decide,
      })
      expect.soft(await turn.run(npc)).toMatchObject({ status: 'inactive', calls: 0, publicationCommitted: false })
      const run = vi.fn(async () => turn.run(npc))
      const cycle = request.openCycle()
      expect.soft(await cycle.control.activate(npc, run)).toMatchObject({ status: 'inactive', calls: 0 })
      await cycle.complete()
      expect(run).not.toHaveBeenCalled()
      expect(request.snapshot().usedActivations).toBe(0)
    })
    expect(decide).not.toHaveBeenCalled()
    expect(await app.head(address)).toEqual(before)
  },
)

it('respects an administrator disabling a character while the model is deciding, then allows explicit reactivation', async () => {
  const { app, address, scope } = await fixture()
  const before = await app.head(address)
  await app.withExecutionResources({ address, scope }, async ({ createTurn }) => {
    const decide = vi
      .fn(async () => ({ decision: 'publish', segments: [{ type: 'speech', text: '再次尝试' }] }))
      .mockImplementationOnce(async () => {
        await app.admin.setCharacterAvailability(address, npc, 'disabled', 'manual')
        await app.yieldWriter(address)
        return { decision: 'publish', segments: [{ type: 'speech', text: '禁止发布' }] }
      })
    const turn = createTurn({
      loop: officialCharacterLoop,
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
      decide,
    })
    expect(await turn.run(npc)).toMatchObject({ status: 'inactive', publicationCommitted: false })
    expect(await app.head(address)).toEqual(before)
    await app.admin.setCharacterAvailability(address, npc, 'ready', null)
    await app.yieldWriter(address)
    expect(await turn.run(npc)).toMatchObject({ status: 'published', publicationCommitted: true })
  })
})

it.each(['scene', 'opportunity'] as const)(
  'enforces the %s roster at both custom scheduler entry points',
  async phase => {
    const { app, address, scope, request } = await fixture()
    const other = brandId('character:bob', 'CharacterId')
    const run = vi.fn(async () => ({
      status: 'abstained' as const,
      calls: 0,
      controlledCommitted: false,
      publicationCommitted: false,
    }))
    const options = { stimulusSeqs: [], maxCalls: 1 as const, signal: request.signal }
    await app.withExecutionResources({ address, scope }, async ({ store }) => {
      const round = createSchedulerRound({
        store,
        address,
        phase,
        turn: { run },
        characterIds: [npc],
        afterSeq: 0,
        signal: request.signal,
        allowConcurrent: false,
        limits: { maximumWaves: 2, maximumNpcCalls: 4, maximumCallsPerCharacter: 2 },
        world: {
          readEvents: () => [],
          characterObservations: () => [],
          head: () => store.head(address),
          eventTicks: () => [],
          authorizedSources: () => [],
        },
      })
      expect.soft(() => round.validateTurn(other, options)).toThrow(/round/)
      await expect(round.turn(other, options)).rejects.toThrow(/round/)
      expect(run).not.toHaveBeenCalled()
      await round.turn(npc, options)
      expect(run).toHaveBeenCalledOnce()
    })
  },
)

it('retains an explicit administrative block through failed and successful cognitive catch-up', async () => {
  const { app: initial, root, address } = await fixture()
  await initial.admin.setCharacterAvailability(address, npc, 'disabled', 'manual')
  await initial.close()
  let failing = false
  const app = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
    faultInjector: {
      hit(point) {
        if (failing && point === 'memory.after-catchup-commit') throw new Error('temporary memory failure')
      },
    },
  })
  cleanup.push(() => app.close())
  await app.head(address)
  const store = new WorldStore(join(root, 'world.sqlite'))
  cleanup.push(async () => store.close())
  failing = true
  await app.submitText(address, {
    text: '检查记忆',
    principalId: 'principal:player',
    idempotencyKey: 'memory',
    correlationId: 'memory',
  })
  expect(store.readCognitiveJobs(address).length).toBeGreaterThan(0)
  expect(await app.read.characterAvailability(address, npc)).toMatchObject({ state: 'disabled', reason: 'manual' })
  failing = false
  await app.yieldWriter(address)
  await app.deliver(address, 'retry')
  expect(store.readCognitiveJobs(address)).toHaveLength(0)
  expect(await app.read.characterAvailability(address, npc)).toMatchObject({ state: 'disabled', reason: 'manual' })
})

it('rechecks the current mount when an execution engine spans maintenance and explicit reactivation', async () => {
  const { app, address, engine, scope } = await fixture()
  await app.admin.enterMaintenance(address, 'checkpoint', 'maint')
  await app.admin.exitMaintenance(address, 'done', 'resume')
  const run = vi.fn(async () => ({
    status: 'abstained' as const,
    calls: 0,
    publicationCommitted: false,
    controlledCommitted: false,
  }))
  for (const state of ['offline', 'ready'] as const) {
    await app.admin.setCharacterAvailability(address, npc, state, null)
    await app.withExecutionResources({ address, scope }, async () => {
      const request = engine.beginRequest()
      const cycle = request.openCycle()
      try {
        expect((await cycle.control.activate(npc, run)).status).toBe(state === 'ready' ? 'abstained' : 'inactive')
        expect(request.snapshot().usedActivations).toBe(state === 'ready' ? 1 : 0)
      } finally {
        await cycle.complete()
        request.close()
      }
    })
  }
  expect(run).toHaveBeenCalledOnce()
})

it('drives real bound CharacterTurns with an installed scheduler through the public headless cycle entry', async () => {
  const { app, engine, scope, address } = await fixture()
  const request = engine.beginRequest({ budget: { maxActivations: 1 } })
  try {
    const result = await app.withExecutionResources({ scope, address }, async resources => {
      const turn = resources.createTurn({
        loop: {
          async run(a) {
            a.prepare({ canPerform: true, continuation: false })
            await a.submit({ decision: 'abstain' })
            return 'abstained'
          },
        },
        decide: async () => {
          throw new Error('no model expected')
        },
        rulebooks: (await import('@perspectra/core/kernel')).createCoreRulebookRegistry({
          interactionPackages: [basicInteractionPackage],
        }),
      })
      const round = createSchedulerRound({
        store: resources.store,
        address,
        turn,
        afterSeq: 0,
        characterIds: [brandId('character:npc', 'CharacterId')],
        signal: request.signal,
        limits: { maximumWaves: 2, maximumNpcCalls: 4, maximumCallsPerCharacter: 2 },
        allowConcurrent: true,
        world: {
          readEvents: () => [],
          characterObservations: () => [],
          head: () => resources.store.head(address),
          eventTicks: () => [],
          authorizedSources: () => [],
        },
      })
      return request.runScheduledCycle({
        pluginId: 'headless-test',
        rounds: [round, round],
        scheduler: {
          async run(capabilities) {
            const result = await capabilities.turn(brandId('character:npc', 'CharacterId'), {
              signal: capabilities.signal,
              stimulusSeqs: [],
              maxCalls: 2,
            })
            return {
              calls: result.calls,
              wave: 1,
              terminalReason: 'quiescent',
              activations: [{ characterId: brandId('character:npc', 'CharacterId'), result }],
            }
          },
        },
      })
    })
    expect(result.status).toBe('budget_exhausted')
    expect(result.activations).toMatchObject([
      { status: 'abstained', lastDecision: { decision: 'abstain' }, controlledCommitted: false },
      { status: 'budget_exhausted' },
    ])
    expect(request.snapshot().usedActivations).toBe(1)
  } finally {
    request.close()
  }
})

it('captures committed cycle observations through the existing durable cognitive path', async () => {
  const { app, engine, request, root, address } = await fixture()
  const npc = brandId('character:npc', 'CharacterId')
  engine.registerCoreCycleEndHook({
    pluginId: 'core-test',
    hookId: 'observe',
    resolve: () => ({
      authority: { kind: 'test-observation' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'cycle-observation',
            value: { observerId: npc, content: { status: 'accepted', text: '听到一声钟响。' } },
          },
        },
      ],
    }),
  })
  expect((await request.runCycle(async () => {})).status).toBe('completed')
  const store = new WorldStore(join(root, 'world.sqlite')),
    memory = new AuthorizedSourceStore(join(root, 'memory.sqlite'), store)
  try {
    expect(memory.watermark(address, npc)?.capturedThroughSeq).toBe((await app.head(address)).headSeq)
  } finally {
    memory.close()
    store.close()
  }
})

it.each(['direct', 'cycle'] as const)('preserves a real turn commit error racing cancellation (%s)', async mode => {
  const { app, scope, engine, address } = await fixture()
  const controller = new AbortController()
  const request = engine.beginRequest({ signal: controller.signal })
  const failure = new Error('core commit failure')
  const before = await app.head(address)
  try {
    await app.withExecutionResources({ scope, address }, async resources => {
      const turn = resources.createTurn({
        loop: {
          async run(activation) {
            activation.prepare({ canPerform: false, continuation: false })
            await activation.submit({ decision: 'publish', segments: [{ type: 'speech', text: '未提交的发言' }] })
            return 'published'
          },
        },
        decide: async () => {
          throw new Error('no model expected')
        },
        rulebooks: (await import('@perspectra/core/kernel')).createCoreRulebookRegistry({
          interactionPackages: [basicInteractionPackage],
        }),
      })
      vi.spyOn(resources.store, 'commitRound').mockImplementationOnce(async () => {
        controller.abort()
        throw failure
      })
      const npc = brandId('character:npc', 'CharacterId')
      const operation =
        mode === 'direct'
          ? turn.run(npc, { signal: request.signal })
          : request.runCycle(async control => {
              await control.activate(npc, (signal, onProgress) => turn.run(npc, { signal, onProgress }))
            })
      await expect(operation).rejects.toBe(failure)
    })
    expect(await app.head(address)).toEqual(before)
  } finally {
    request.close()
  }
})

it.each([false, true])(
  'drives settlement observations through the public cycle with one shared grant (factory=%s)',
  async fresh => {
    const { app, scope, engine, address } = await fixture()
    const request = engine.beginRequest({ budget: { maxActivations: 1 } })
    const npc = brandId('character:npc', 'CharacterId')
    const settle = vi.fn(() => ({
      authority: { kind: 'test-observation' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'settlement-driver-observation',
            value: { observerId: npc, content: { status: 'accepted', text: '钟响了。' } },
          },
        },
      ],
    }))
    engine.registerCoreCycleEndHook({ pluginId: 'core-test', hookId: 'observe', resolve: settle })
    try {
      await app.withExecutionResources({ scope, address }, async ({ store, createTurn }) => {
        const before = store.head(address).headSeq
        const observed: number[] = []
        const turn = createTurn({
          loop: {
            async run(activation) {
              activation.prepare({ canPerform: false, continuation: false })
              await activation.submit({ decision: 'abstain' })
              return 'abstained'
            },
          },
          decide: async () => {
            throw new Error('no model expected')
          },
          rulebooks: (await import('@perspectra/core/kernel')).createCoreRulebookRegistry({
            interactionPackages: [basicInteractionPackage],
          }),
        })
        const roundAt = (afterSeq: number) =>
          createSchedulerRound({
            store,
            address,
            turn,
            afterSeq,
            characterIds: [npc],
            signal: request.signal,
            limits: { maximumWaves: 2, maximumNpcCalls: 4, maximumCallsPerCharacter: 2 },
            allowConcurrent: true,
            world: {
              readEvents: () => [],
              characterObservations: () => [],
              head: () => store.head(address),
              eventTicks: () => [],
              authorizedSources: () => [],
            },
          })
        let runs = 0
        const result = await request.runScheduledCycle({
          pluginId: 'test-scheduler',
          rounds: fresh ? [] : [roundAt(before)],
          ...(fresh
            ? {
                settlementRounds: (afterSeq: number) => {
                  expect(afterSeq).toBe(before)
                  return [roundAt(afterSeq)]
                },
              }
            : {}),
          scheduler: {
            async run(round) {
              runs++
              const seqs = round.observationSeqs(npc, round.afterSeq, round.headSeq())
              observed.push(...seqs)
              if (seqs.length) await round.turn(npc, { signal: round.signal, stimulusSeqs: seqs, maxCalls: 2 })
              return { calls: 0, wave: 1, terminalReason: 'quiescent', activations: [] }
            },
          },
        })
        const observation = store
          .readEvents(address)
          .find(
            event =>
              event.eventType === 'observation.upsert' &&
              (event.data as { id?: string }).id === 'settlement-driver-observation',
          )
        expect(observation).toBeDefined()
        expect(observed).toContain(observation!.seq)
        expect(result.status).toBe('completed')
        expect(result.activations).toMatchObject([{ characterId: npc, status: 'abstained' }])
        expect(request.snapshot()).toMatchObject({ usedActivations: 1, remainingActivations: 0, runningActivations: 0 })
        expect(settle).toHaveBeenCalledOnce()
        expect(runs).toBe(fresh ? 1 : 2)
      })
    } finally {
      request.close()
    }
  },
)

it.each(['factory', 'iterator', 'deadline', 'aware'] as const)(
  'ends waiting for settlement preparation on cancellation or deadline (%s)',
  async mode => {
    const { app, engine, address } = await fixture()
    const request = engine.beginRequest({ budget: { deadlineMs: mode === 'deadline' ? 250 : 270_000 } })
    engine.registerCoreCycleEndHook({
      pluginId: 'core-test',
      hookId: 'end',
      resolve: () => ({ events: [], authority: {} }),
    })
    const before = await app.head(address)
    let ready!: () => void, release!: () => void
    const entered = new Promise<void>(done => {
      ready = done
    })
    const blocked = new Promise<void>(done => {
      release = done
    })
    const operation = request.runScheduledCycle({
      pluginId: 'test-scheduler',
      rounds: [],
      scheduler: {
        async run() {
          return { calls: 0, wave: 0, terminalReason: 'quiescent', activations: [] }
        },
      },
      settlementRounds:
        mode === 'iterator'
          ? () => ({
              async *[Symbol.asyncIterator]() {
                ready()
                await blocked
              },
            })
          : async (_afterSeq, signal) => {
              ready()
              if (mode === 'aware') {
                request.close()
                signal.throwIfAborted()
              }
              await blocked
              return []
            },
    })
    try {
      await entered
      if (mode === 'deadline') {
        if (!request.signal.aborted)
          await new Promise<void>(done => request.signal.addEventListener('abort', () => done(), { once: true }))
      } else request.close()
      const result = await Promise.race([operation, delay(100).then(() => undefined)])
      expect(result?.status).toBe(mode === 'deadline' ? 'budget_exhausted' : 'interrupted')
      expect((await app.head(address)).tick).toBe(before.tick + 1)
      expect(request.snapshot().usedActivations).toBe(0)
    } finally {
      release()
      await operation
      request.close()
    }
  },
)

it('preserves an observed core callback failure when cycle settlement also cancels', async () => {
  const callbacks = new HostCallbackErrors()
  const f = await fixture(callbacks)
  const controller = new AbortController()
  const request = f.engine.beginRequest({ signal: controller.signal })
  const failure = new Error('SQLite commit failed')
  const before = await f.app.head(f.address)
  f.engine.registerCoreCycleEndHook({
    pluginId: 'a',
    hookId: 'end',
    resolve: () => {
      controller.abort()
      return hostCallback(callbacks, () => {
        throw failure
      })
    },
  })
  const later = vi.fn(() => undefined)
  f.engine.registerCoreCycleEndHook({ pluginId: 'b', hookId: 'end', resolve: later })
  try {
    await expect(request.runCycle(async () => {})).rejects.toBe(failure)
  } finally {
    request.close()
  }
  expect(await f.app.head(f.address)).toEqual(before)
  expect(later).not.toHaveBeenCalled()
})

function idleSchedulerRound(signal: AbortSignal): ExecutionSchedulerRound {
  const round: ExecutionSchedulerRound = {
    phase: 'scene',
    characterIds: [brandId('character:npc', 'CharacterId')],
    afterSeq: 0,
    signal,
    limits: { maximumWaves: 2, maximumNpcCalls: 4, maximumCallsPerCharacter: 2 },
    initialCounts: new Map([[brandId('character:npc', 'CharacterId'), 1]]),
    opportunityLimits: {
      maximumNpcCalls: 2,
      deadlineSeconds: 10,
      reactionLimits: { maximumWaves: 1, maximumNpcCalls: 2, maximumCallsPerCharacter: 1 },
    },
    allowConcurrent: false,
    headSeq: () => 0,
    observationsSince: () => [],
    observationSeqs: () => [],
    presentCharacterIds: () => [],
    locationOf: () => null,
    world: {
      readEvents: () => [],
      characterObservations: () => [],
      head: () => ({ headSeq: 0, tick: 0 }),
      eventTicks: () => [],
      authorizedSources: () => [],
    },
    validateTurn: () => {},
    forReactions: () => round,
    turn: async () => {
      throw new Error('unexpected activation')
    },
  }
  return round
}

it('detaches mutable scheduler configuration for both current and delayed callbacks', async () => {
  const { request } = await fixture()
  const round = idleSchedulerRound(request.signal)
  const before = structuredClone({
    ids: round.characterIds,
    limits: round.limits,
    counts: round.initialCounts,
    opportunity: round.opportunityLimits,
  })
  let exposed!: SchedulerRound
  const result = await request.runScheduledCycle({
    pluginId: 'mutating-scheduler',
    rounds: [round],
    scheduler: {
      async run(input) {
        exposed = input
        ;(input.characterIds as unknown as string[]).reverse()
        ;(input.limits as { maximumNpcCalls: number }).maximumNpcCalls = 999
        ;(input.initialCounts as unknown as Map<string, number>).clear()
        ;(input.opportunityLimits!.reactionLimits as { maximumWaves: number }).maximumWaves = 999
        return { calls: 0, wave: 0, activations: [], terminalReason: 'quiescent' }
      },
    },
  })
  expect(result.status).toBe('completed')
  ;(exposed.characterIds as unknown as string[]).push('character:extra')
  ;(exposed.opportunityLimits as { maximumNpcCalls: number }).maximumNpcCalls = 1000
  expect({
    ids: round.characterIds,
    limits: round.limits,
    counts: round.initialCounts,
    opportunity: round.opportunityLimits,
  }).toEqual(before)
})

it.each([
  { activations: [{ characterId: 'character:npc', result: { status: new String('abstained'), calls: 0 } }] },
  {
    activations: [
      { characterId: 'character:npc', result: { status: 'failed', calls: 0, failure: new String('provider_failed') } },
    ],
  },
  {
    activations: [
      { characterId: 'character:npc', result: { status: 'abstained', calls: 0, performResult: new Map() } },
    ],
  },
  {
    activations: [
      { characterId: 'character:npc', result: { status: 'abstained', calls: 0, performResult: { amount: 1n } } },
    ],
  },
  // Deliberate hole: Array.every must not silently skip a missing activation.
  // eslint-disable-next-line unicorn/no-new-array
  { activations: new Array(1) },
  { calls: -1 },
  { wave: -2 },
  { activations: [{ characterId: 'character:npc', result: {} }] },
  { activations: [{ characterId: 'character:npc', result: { status: 'abstained', calls: -1 } }] },
  { autonomy: {} },
  {
    autonomy: {
      activations: [],
      autonomousCalls: 0,
      reactionCalls: 0,
      terminalReason: 'quiescent',
      reactions: { calls: 0 },
    },
  },
])('rejects malformed scheduler output without granting settlement (case %#)', async invalid => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { request, engine } = await fixture()
  const settle = vi.fn(() => ({ events: [], authority: {} }))
  engine.registerCoreCycleEndHook({ pluginId: 'settlement', hookId: 'end', resolve: settle })
  const result = await request.runScheduledCycle({
    pluginId: 'bad-scheduler',
    rounds: [idleSchedulerRound(request.signal)],
    scheduler: {
      async run() {
        return { calls: 0, wave: 0, terminalReason: 'quiescent', activations: [], ...invalid } as SchedulerResult
      },
    },
  })
  expect(result.status).toBe('failed')
  expect(settle).not.toHaveBeenCalled()
})

it('reuses only immutable gameplay history while another writer owns the branch', async () => {
  const { root, app, scope, engine, address } = await fixture()
  const { read } = await app.attachGameplay({
    scope,
    engine,
    address,
    create: ({ read }) => ({ read, resolver: vi.fn(), projectContext: vi.fn(), close: vi.fn() }),
  })
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  try {
    const first = await read()
    const lease = leases.acquire(address, 'npc')
    const [a, b] = await Promise.all([read(), read()])
    expect(a.events).toBe(first.events)
    expect(b.events).toBe(first.events)
    expect(Object.isFrozen(a.events)).toBe(true)
    expect(Object.isFrozen(a.events[0]!.data)).toBe(true)
    expect(a.head).not.toBe(b.head)
    expect(a.manifest).not.toBe(b.manifest)
    expect(leases.release(address, lease.ownerId, lease.fencingToken)).toBe(true)

    await advanceLogicalTime({ store, address, leases }, 7)
    const next = await read()
    expect(next.events[0]).toBe(first.events[0])
    expect(next.events.length).toBeGreaterThan(first.events.length)
    expect(next.events.at(-1)!.eventHash).toBe(next.head.eventHash)
    expect(first.events).toHaveLength(first.head.headSeq)
  } finally {
    leases.close()
    store.close()
  }
})

it('fails closed on a different gameplay prefix or disposal during branch lookup', async () => {
  const { app, scope, engine, address } = await fixture()
  const { read } = await app.attachGameplay({
    scope,
    engine,
    address,
    create: ({ read }) => ({ read, resolver: vi.fn(), projectContext: vi.fn(), close: vi.fn() }),
  })
  const { events } = await read()
  const prefix = vi.spyOn(WorldStore.prototype, 'readEventPrefix')
  prefix.mockReturnValueOnce(events.slice(1))
  await expect(read()).rejects.toThrow('captured branch head')
  prefix.mockReturnValueOnce([...events.slice(0, -1), { ...events.at(-1)!, eventHash: 'sha256:replaced' }])
  await expect(read()).rejects.toThrow('captured branch head')
  prefix.mockClear()
  const pending = read()
  const closing = scope.close()
  await expect(pending).rejects.toThrow('WorldInstanceScope is closed')
  expect(prefix).not.toHaveBeenCalled()
  await closing
})

it('only constructs one gameplay binding for concurrent mounts and releases it with the owning scope', async () => {
  const { app, scope, engine, address } = await fixture()
  const otherScope = await app.createInstanceScope()
  const otherEngine = await app.createExecutionEngine({ scope: otherScope, address })
  const close = vi.fn()
  const create = vi.fn(() => ({ resolver: vi.fn(), projectContext: vi.fn(), close }))
  const first = { scope, engine, address, create }
  const second = { scope: otherScope, engine: otherEngine, address, create }
  await expect(app.attachGameplay({ ...first, engine: otherEngine })).rejects.toThrow('this branch execution engine')
  const results = await Promise.allSettled([app.attachGameplay(first), app.attachGameplay(second)])
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(results.find(result => result.status === 'rejected')?.reason).toMatchObject({
    message: 'this branch already has a gameplay runtime',
  })
  expect(create).toHaveBeenCalledOnce()
  const [owner, next] = results[0].status === 'fulfilled' ? [first, second] : [second, first]
  await owner.scope.close()
  expect(close).toHaveBeenCalledOnce()
  await app.attachGameplay(next)
  expect(create).toHaveBeenCalledTimes(2)
})

async function branchBindingFixture() {
  const { root, app, scope, address } = await fixture()
  const branches = {
    dotted: { ...address, branchId: brandId('branch:a.b', 'BranchId') },
    colon: { ...address, branchId: brandId('branch:a:b', 'BranchId') },
    escaped: { ...address, branchId: brandId('branch:a%2Eb', 'BranchId') },
  }
  const store = new WorldStore(join(root, 'world.sqlite'))
  try {
    const forkSeq = store.head(address).headSeq
    for (const child of Object.values(branches)) store.forkBranch(address, child, forkSeq)
  } finally {
    store.close()
  }
  return { app, scope, branches }
}

it('rejects a gameplay mount with an execution engine for a similarly named branch in the same scope', async () => {
  const { app, scope, branches } = await branchBindingFixture()
  const engine = await app.createExecutionEngine({ scope, address: branches.dotted })
  const create = vi.fn(() => ({ resolver: vi.fn(), projectContext: vi.fn(), close: vi.fn() }))
  await expect(app.attachGameplay({ scope, engine, address: branches.colon, create })).rejects.toThrow(
    'gameplay requires this branch execution engine',
  )
  expect(create).not.toHaveBeenCalled()
})

it('independently mounts and cleans up similarly named branch bindings in the same scope', async () => {
  const { app, scope, branches } = await branchBindingFixture()
  const mounted = []
  for (const address of Object.values(branches)) {
    const engine = await app.createExecutionEngine({ scope, address })
    const closeEngine = vi.spyOn(engine, 'close')
    const request = engine.beginRequest()
    const gameplay = { resolver: vi.fn(), projectContext: vi.fn(), close: vi.fn() }
    await expect(app.attachGameplay({ scope, engine, address, create: () => gameplay })).resolves.toBe(gameplay)
    mounted.push({ closeEngine, request, gameplay })
  }

  await expect(scope.close()).resolves.toMatchObject({ failed: [], timedOut: [] })
  for (const { closeEngine, request, gameplay } of mounted) {
    expect(closeEngine).toHaveBeenCalledOnce()
    expect(gameplay.close).toHaveBeenCalledOnce()
    expect(request.signal.aborted).toBe(true)
  }
})

it('queues a mounted player submission behind an asynchronous world round on another connection', async () => {
  const { root, app, address } = await fixture()
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const gate = Promise.withResolvers<void>()
  const world = executeWorldRound({ store, address, leases, owner: 'async:world' }, async () => {
    await gate.promise
    return { events: [], authority: { source: 'system' } }
  })
  try {
    const submitted = app.submit(address, {
      principalId: 'principal:player',
      idempotencyKey: 'queued:player',
      correlationId: 'queued:player',
      action: { actionType: 'speak', parameters: { text: 'hello' } },
    })
    const checked = expect(submitted).resolves.toMatchObject({ status: 'accepted', tick: 2 })
    gate.resolve()
    await world
    await checked
    expect(app.activeBranchCount).toBe(1)
  } finally {
    leases.close()
    store.close()
  }
})

it('settles the current instant before NPC context and before player adjudication without advancing it', async () => {
  const { root, app, address, scope } = await fixture()
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const npc = brandId('character:npc', 'CharacterId')
  try {
    const clock = { store, address, leases }
    await advanceLogicalTime(clock, 12)
    const add = (text: string) =>
      registerDueEffect(clock, {
        dueAt: 12,
        resolve: () => [
          {
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: { id: text, value: { observerId: npc, content: { text } } },
          },
        ],
      })
    add('due-before-npc')
    await app.withExecutionResources({ scope, address }, async resources => {
      const turn = resources.createTurn({
        loop: {
          async run(a) {
            const request = a.prepare({ canPerform: false, continuation: false })
            expect(JSON.stringify(request.context.observations)).toContain('due-before-npc')
            await a.submit(await a.decide())
            return 'published'
          },
        },
        decide: async () => ({ decision: 'publish', segments: [{ type: 'speech', text: 'hello' }] }),
        rulebooks: (await import('@perspectra/core/kernel')).createCoreRulebookRegistry({
          interactionPackages: [basicInteractionPackage],
        }),
      })
      expect((await turn.run(npc)).status).toBe('published')
    })
    add('due-before-player')
    await app.submit(address, {
      principalId: 'principal:player',
      idempotencyKey: 'player:now',
      correlationId: 'player:now',
      action: { actionType: 'speak', parameters: { text: 'hello' } },
    })
    expect(store.logicalTime(address)).toBe(12)
    const events = store.readEvents(address)
    expect(events.filter(row => row.eventType === 'action.resolved').map(row => row.tick)).toEqual([3, 5])
    expect(events.find(row => JSON.stringify(row.data).includes('due-before-player'))?.tick).toBe(4)
  } finally {
    leases.close()
    store.close()
  }
})

const npc = brandId('character:npc', 'CharacterId')
async function observationFixture() {
  const world = await fixture()
  const { root, address } = world
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const memory = new AuthorizedSourceStore(join(root, 'memory.sqlite'), store)
  cleanup.push(async () => {
    memory.close()
    leases.close()
    store.close()
  })
  const value = {
    observerId: npc,
    content: {
      actorId: 'character:player',
      status: 'accepted',
      actionType: 'speak',
      speech: { characterId: 'character:player', text: 'REVOKED_PRIVATE' },
    },
  }
  const commit = async (remove: boolean) => {
    const head = store.head(address)
    const owner = 'observation:' + head.headSeq
    const lease = leases.acquire(address, owner, 10000)
    try {
      await store.commitRound({
        address,
        transactionId: brandId(owner, 'TransactionId'),
        roundId: brandId(owner, 'InteractionRoundId'),
        expectedHeadSeq: head.headSeq,
        expectedTick: head.tick,
        nextTick: head.tick + 1,
        outbox: [],
        writerFencingToken: lease.fencingToken,
        correlationId: owner,
        events: [
          {
            eventType: remove ? 'observation.remove' : 'observation.upsert',
            eventVersion: 1,
            data: { id: 'private', ...(remove ? {} : { value }) },
          },
        ],
      })
      return head.headSeq + 1
    } finally {
      leases.release(address, owner, lease.fencingToken)
    }
  }
  const seq = await commit(false)
  return { ...world, store, leases, seq, value, memory, revoke: () => commit(true) }
}

it('keeps the resolved action, new location and status when withdrawing a prior observation', async () => {
  const { app, store, leases, address, revoke } = await observationFixture()
  const player = brandId('character:player', 'CharacterId')
  const result = await app.submit(address, {
    principalId: 'principal:player',
    idempotencyKey: 'prior:move',
    correlationId: 'prior:move',
    action: { actionType: 'move', parameters: { locationId: 'location:next' } },
  })
  expect(result.status).toBe('accepted')
  await app.yieldWriter(address)
  await executeWorldRound({ store, address, leases, owner: 'prior:status' }, () => ({
    authority: { source: 'system' },
    events: [
      {
        eventType: 'status.updated',
        eventVersion: 1,
        data: { changes: [{ holderId: player, key: 'energy', value: 7 }], reveals: [], source: { kind: 'initial' } },
      },
    ],
  }))
  const facts = () =>
    store.readEventsRange(address, 0, store.head(address).headSeq, [
      'action.resolved',
      'character.moved',
      'status.updated',
    ])
  const before = facts()
  expect(new Set(before.map(row => row.eventType))).toEqual(
    new Set(['action.resolved', 'character.moved', 'status.updated']),
  )
  const head = await revoke()
  expect(facts()).toEqual(before)
  expect(new CharacterViewBuilder(store).rebuildAt(address, player, head).locationId).toBe('location:next')
})

it('invalidates cached nominations, stimulus and captured sources even for a stale read cutoff', async () => {
  const { store, seq, address, memory, revoke, request } = await observationFixture()
  const run = vi.fn()
  const round = createSchedulerRound({
    store,
    address,
    afterSeq: 0,
    characterIds: [npc],
    turn: { run },
    signal: request.signal,
    limits: { maximumWaves: 2, maximumNpcCalls: 4, maximumCallsPerCharacter: 2 },
    allowConcurrent: true,
    world: {} as never,
    wakeupSources: [
      {
        id: 'observed',
        nominate: ({ observations }) =>
          observations.map(row => ({ characterId: row.characterId, stimulusSeqs: [row.seq] })),
      },
    ],
  })
  memory.synchronize(address, npc, seq, 'capture')
  expect(memory.sources(address, npc, seq)).toHaveLength(1)
  expect(round.observationsSince(0, seq)).toHaveLength(1)
  expect(round.wakeups!()).toHaveLength(1)
  const head = await revoke()
  expect(round.observationsSince(0, seq)).toEqual([])
  expect(round.observationSeqs(npc, 0, seq)).toEqual([])
  expect(round.wakeups!()).toEqual([])
  await expect(round.turn(npc, { stimulusSeqs: [seq], signal: request.signal, maxCalls: 1 })).rejects.toThrow()
  expect(run).not.toHaveBeenCalled()
  expect(memory.sources(address, npc, seq)).toEqual([])
  memory.synchronize(address, npc, head, 'revoke')
  expect(memory.sources(address, npc, head)).toEqual([])
  expect(store.readEvents(address).find(e => e.seq === seq)?.eventType).toBe('observation.upsert')
})

async function takeOver(world: Awaited<ReturnType<typeof fixture>>) {
  const { root, address } = world
  const next = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  cleanup.push(() => next.close())
  const scope = await next.createInstanceScope()
  await next.createExecutionEngine({ scope, address })
  return next
}

it.each(['prepare', 'dispatch', 'submit', 'takeover', 'late', 'release', 'scope'] as const)(
  'rejects a stale decision at %s',
  async stage => {
    const world = await observationFixture()
    const { app, scope, address, store, seq, value, revoke } = world
    const send = vi.fn(() => ({ decision: 'publish', segments: [{ type: 'speech', text: 'LATE' }] }))
    const before = store.head(address)
    const epoch = store.runtimeEpoch(address)!
    await app.withExecutionResources({ scope, address }, async ({ createTurn }) => {
      const turn = createTurn({
        allowUnrelatedCommits: true,
        loop: {
          async run(activation) {
            activation.prepare({ canPerform: false, continuation: false })
            if (stage === 'prepare') await revoke()
            if (stage === 'release') await app.release(address)
            if (stage === 'scope') await scope.close()
            if (stage === 'takeover') await takeOver(world)
            const raw = await activation.decide()
            if (stage === 'late') await takeOver(world)
            if (stage === 'submit') await revoke()
            await activation.submit(raw)
            return 'published'
          },
        },
        decide: async (_request, _signal, _retry, beforeCall) => {
          if (stage === 'dispatch') await revoke()
          beforeCall!()
          return send()
        },
        rulebooks: (await import('@perspectra/core/kernel')).createCoreRulebookRegistry({
          interactionPackages: [basicInteractionPackage],
        }),
      })
      expect(await turn.run(npc, { stimulus: [value], stimulusSeqs: [seq] })).toMatchObject({
        status: 'stale',
        publicationCommitted: false,
      })
      if (stage === 'prepare') {
        expect((await turn.run(npc, { focusObservationSeq: seq })).status).toBe('stale')
        expect((await turn.run(npc, { stimulus: [value] })).status).toBe('stale')
      }
    })
    expect(send).toHaveBeenCalledTimes(stage === 'submit' || stage === 'late' ? 1 : 0)
    expect(store.head(address).headSeq).toBe(before.headSeq + Number(['prepare', 'dispatch', 'submit'].includes(stage)))
    expect(store.runtimeEpoch(address)).toBe(epoch + Number(stage === 'takeover' || stage === 'late'))
  },
)

it.each(['before', 'activate', 'reply', 'takeover', 'committed'] as const)(
  'checks reflection evidence at %s',
  async stage => {
    const world = await observationFixture()
    const { app, request, address, store, seq, memory, revoke } = world
    const cycle = request.openCycle()
    const control = cycle.control
    const send = vi.fn(async () => {
      if (stage === 'reply') await revoke()
      if (stage === 'takeover') await takeOver(world)
      return { updates: [{ kind: 'character-goal', status: 'active', evidenceSeq: seq, text: 'PRIVATE_GOAL' }] }
    })
    if (stage === 'before') await revoke()
    const pending = new Map()
    if (stage === 'before') pending.set(npc, { triggerSeq: seq, afterSeq: 0, anchors: [seq] })
    await app.settleReflections({
      address,
      afterSeq: 0,
      pending,
      lastAttempted: new Map(),
      remainingActivations: 1,
      policy: reflectionPolicy({
        triggers: [{ kind: 'conversation', actors: [npc], minimumObservations: 1 }],
        maxCallsPerCycle: 1,
      }),
      send,
      control: {
        cycleId: control.cycleId,
        signal: control.signal,
        observe: reason => control.observe(reason),
        activate: async (id, run) => {
          if (stage === 'activate') await revoke()
          return control.activate(id, run)
        },
      },
    })
    expect(send).toHaveBeenCalledTimes(['before', 'activate'].includes(stage) ? 0 : 1)
    const events = store.readEvents(address)
    expect(events.filter(row => row.eventType === 'character.reflect')).toHaveLength(stage === 'committed' ? 1 : 0)
    if (stage === 'committed') {
      memory.synchronize(address, npc, store.head(address).headSeq, 'capture')
      expect(JSON.stringify(memory.sources(address, npc, store.head(address).headSeq))).toContain('PRIVATE_GOAL')
      const end = await revoke()
      expect(memory.sources(address, npc, end)).toEqual([])
      const { CognitionProjectionRebuilder } = await import('@perspectra/core/store')
      expect(new CognitionProjectionRebuilder(store).characterFields(address, npc, end).goals).toEqual([])
    }
    request.close()
  },
)

it('keeps independent fork and reader lifetimes, and fences a stale store even with a fresh lease', async () => {
  const world = await observationFixture()
  const { store, app, address, scope, root } = world
  const child = { ...address, branchId: brandId('branch:independent', 'BranchId') }
  const head = store.head(address)
  const epoch = store.runtimeEpoch(address)!
  store.forkBranch(address, child, head.headSeq)
  const childScope = await app.createInstanceScope()
  await app.createExecutionEngine({ scope: childScope, address: child })
  expect(store.runtimeEpoch(address)).toBe(epoch)
  const other = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  cleanup.push(() => other.close())
  expect(await other.head(address)).toEqual(head)
  expect(store.runtimeEpoch(address)).toBe(epoch)
  const old = await app.withExecutionResources({ scope, address }, async ({ store }) => store)
  await other.createExecutionEngine({ scope: await other.createInstanceScope(), address })
  expect(store.runtimeEpoch(address)).toBe(epoch + 1)
  const leases = new WriterLeaseService(join(root, 'world.sqlite'))
  const lease = leases.acquire(address, 'late')
  try {
    await expect(
      old.commitRound({
        address,
        transactionId: brandId('late', 'TransactionId'),
        roundId: brandId('late', 'InteractionRoundId'),
        expectedHeadSeq: head.headSeq,
        expectedTick: head.tick,
        nextTick: head.tick + 1,
        events: [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'private' } }],
        outbox: [],
        writerFencingToken: lease.fencingToken,
        correlationId: 'late',
      }),
    ).rejects.toThrow('runtime expired')
  } finally {
    leases.release(address, 'late', lease.fencingToken)
    leases.close()
  }
  expect(store.head(address)).toEqual(head)
  expect(
    await app.withExecutionResources({ scope: childScope, address: child }, async ({ store }) =>
      store.runtimeGuard(child)(),
    ),
  ).toBe(true)
})
