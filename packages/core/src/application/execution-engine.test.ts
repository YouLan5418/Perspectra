import { Context } from '@deepseek-ai/cordis'
import { getEventListeners } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { createWorldInstanceScope } from '@perspectra/core/runtime'
import { WorldExecutionEngine, type ExecutionCycleControl } from './execution-engine.ts'
import {
  recordExecutionModelSend,
  recordExecutionModelObservation,
  withoutExecutionObservation,
} from './execution-observation.ts'

const npc = brandId('character:npc', 'CharacterId')
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanups.splice(0).reverse()) await close()
})
const abstain = () =>
  Promise.resolve({
    status: 'abstained' as const,
    calls: 0,
    controlledCommitted: false,
    publicationCommitted: false,
    lastDecision: { decision: 'abstain' as const },
  })
async function fixture(limits = {}) {
  const scope = await createWorldInstanceScope(new Context())
  const settle = vi.fn(async () => undefined)
  const engine = new WorldExecutionEngine({ scope, characters: [npc], defaults: limits, settle })
  cleanups.push(() => scope.close())
  cleanups.push(async () => engine.close())
  const request = engine.beginRequest()
  return { engine, request, scope, settle }
}

it('bounds parent links to live requests and forwards the first cancellation reason to descendants', async () => {
  const { scope, engine, request } = await fixture()
  request.close()
  const caller = new AbortController()
  const any = vi.spyOn(AbortSignal, 'any')
  try {
    const activation = engine.beginRequest()
    await activation.runCycle(async control => {
      await control.activate(npc, async signal => {
        expect(await scope.invoke(inner => inner, signal)).toBe(signal)
        return abstain()
      })
    })
    activation.close()
    for (let i = 0; i < 1000; i++) {
      const current = engine.beginRequest({ signal: caller.signal })
      const nested = await scope.invoke(signal => scope.invoke(inner => inner, signal), current.signal)
      expect(nested).toBe(current.signal)
      current.close()
      expect(nested.aborted).toBe(true)
    }
    expect(getEventListeners(scope.signal, 'abort')).toHaveLength(0)
    expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0)
    expect(any.mock.calls.some(([signals]) => signals.includes(scope.signal))).toBe(false)
  } finally {
    any.mockRestore()
  }
  const active = engine.beginRequest({ signal: caller.signal })
  const descendant = AbortSignal.any([active.signal, new AbortController().signal])
  const reason = new Error('cancel request')
  caller.abort(reason)
  expect(getEventListeners(scope.signal, 'abort')).toHaveLength(0)
  expect(descendant.reason).toBe(reason)
  expect(engine.beginRequest({ signal: caller.signal }).signal.reason).toBe(reason)
  const sibling = engine.beginRequest()
  await scope.close()
  expect(sibling.signal.reason).toBe(scope.signal.reason)
  expect(active.signal.reason).toBe(reason)
})

it('does not transfer request ownership to another instance or lose cancellation at an activation', async () => {
  const { scope, request } = await fixture()
  const peer = await createWorldInstanceScope(new Context())
  cleanups.push(() => peer.close())
  const cycle = request.openCycle()
  const entered = Promise.withResolvers<AbortSignal>()
  const activation = cycle.control.activate(npc, async signal => {
    const foreign = await peer.invoke(child => child, signal)
    expect(foreign).not.toBe(signal)
    await peer.close()
    expect(foreign.reason).toBe(peer.signal.reason)
    expect(signal.aborted).toBe(false)
    entered.resolve(AbortSignal.any([signal, new AbortController().signal]))
    return new Promise<never>(() => {})
  })
  const downstream = await entered.promise
  await scope.context.fiber.dispose()
  expect(downstream.reason).toBe(scope.signal.reason)
  expect((await activation).status).toBe('interrupted')
})

it('atomically admits only the last available slot and keeps quota across cycle boundaries', async () => {
  const { request } = await fixture({ maxActivations: 1 })
  const cycle = request.openCycle()
  const run = vi.fn(abstain)
  const results = await Promise.all([cycle.control.activate(npc, run), cycle.control.activate(npc, run)])
  expect(results.map(row => row.status)).toEqual(['abstained', 'budget_exhausted'])
  expect(run).toHaveBeenCalledOnce()
  expect((await cycle.complete()).status).toBe('budget_exhausted')
  const next = await request.runCycle(async control => {
    expect((await control.activate(npc, run)).status).toBe('budget_exhausted')
  })
  expect(next.status).toBe('budget_exhausted')
  expect(run).toHaveBeenCalledOnce()
  expect(Object.isFrozen(request.limits)).toBe(true)
})

it('holds concurrency until the real runner settles even when cancellation is ignored', async () => {
  const { request } = await fixture({ maxConcurrentActivations: 1 })
  const cycle = request.openCycle()
  let entered!: () => void, finish!: () => void
  const ready = new Promise<void>(resolve => {
    entered = resolve
  })
  const pending = cycle.control.activate(npc, async () => {
    entered()
    await new Promise<void>(resolve => {
      finish = resolve
    })
    return abstain()
  })
  await ready
  const run = vi.fn(abstain)
  expect((await cycle.control.activate(npc, run)).status).toBe('budget_exhausted')
  await cycle.complete()
  expect((await pending).status).toBe('interrupted')
  expect(request.snapshot().runningActivations).toBe(1)
  finish()
  await vi.waitFor(() => expect(request.snapshot().runningActivations).toBe(0))
  expect(run).not.toHaveBeenCalled()
})

it('uses one hard deadline across cycles and refuses a new runner after same-tick cancellation', async () => {
  vi.useFakeTimers()
  const { request, settle, engine } = await fixture({ deadlineMs: 30 })
  engine.registerCoreCycleEndHook({ pluginId: 'test', hookId: 'settle', resolve: () => undefined })
  await request.runCycle(async control => {
    await control.activate(npc, abstain)
  })
  await vi.advanceTimersByTimeAsync(31)
  const run = vi.fn(abstain)
  const result = await request.runCycle(async control => {
    await control.activate(npc, run)
  })
  expect(result.status).toBe('budget_exhausted')
  expect(settle).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
  const next = engine.beginRequest()
  const cycle = next.openCycle()
  const pending = cycle.control.activate(npc, run)
  next.close()
  expect((await pending).status).toBe('interrupted')
  await cycle.complete()
  expect(run).not.toHaveBeenCalled()
})

it('settles only an explicitly registered call-limit resolver after an ordinary call cap', async () => {
  const { engine, request, settle } = await fixture()
  const resolve = () => undefined,
    clock = () => undefined
  for (const [order, hookId] of [
    [-20, 'status'],
    [-15, 'hard'],
    [-10, 'pacing'],
  ] as const) {
    engine.registerCoreCycleEndHook({
      pluginId: 'host',
      hookId,
      order,
      resolve,
      ...(hookId === 'hard' ? { resolveOnCallLimit: clock } : {}),
    })
  }
  const cycle = request.openCycle()
  cycle.control.observe('call_limit')
  const afterSettlement = vi.fn()
  expect((await cycle.complete(afterSettlement)).status).toBe('budget_exhausted')
  expect(settle).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ hookId: 'hard', resolve: clock }),
    cycle.cycleId,
    request.signal,
  )
  expect(afterSettlement).not.toHaveBeenCalled()
  for (const reason of [
    'budget_exhausted',
    'wave_limit',
    'character_limit',
    'opportunity_limit',
    'stale',
    'interrupted',
    'plugin_failed',
  ]) {
    for (const reasons of [
      [reason, 'call_limit'],
      ['call_limit', reason],
    ]) {
      settle.mockClear()
      await request.runCycle(async control => {
        for (const r of reasons) control.observe(r)
      })
      expect(settle, reasons.join(',')).not.toHaveBeenCalled()
    }
  }
  await request.openCycle().complete()
  expect(settle).toHaveBeenCalledTimes(3)
  for (const [i, hookId] of ['status', 'hard', 'pacing'].entries()) {
    expect(settle).toHaveBeenNthCalledWith(
      i + 1,
      expect.objectContaining({ hookId, resolve }),
      expect.any(String),
      request.signal,
    )
  }
})

it('preserves actual commit progress when a later publication hangs and the request is cancelled', async () => {
  const { request } = await fixture()
  const cycle = request.openCycle()
  let ready!: () => void
  const entered = new Promise<void>(resolve => {
    ready = resolve
  })
  const operation = cycle.control.activate(npc, async (_signal, progress) => {
    progress({
      calls: 2,
      controlledCommitted: true,
      publicationCommitted: false,
      performResult: { status: 'accepted', secret: 'private' },
      lastDecision: { decision: 'perform', status: 'accepted', controlledCommitted: true, publicationRejected: false },
    })
    ready()
    return new Promise(() => {})
  })
  await entered
  request.close()
  expect(await operation).toMatchObject({
    status: 'interrupted',
    controlledCommitted: true,
    publicationCommitted: false,
    calls: 2,
    performResult: { secret: 'private' },
  })
  const result = await cycle.complete()
  expect(result.activations[0]?.lastDecision?.decision).toBe('perform')
})

it('does not hide a real runner error merely because cancellation happened concurrently', async () => {
  const { request } = await fixture()
  const error = new Error('core failure')
  const cycle = request.openCycle()
  const result = cycle.control.activate(npc, async () => {
    request.close()
    throw error
  })
  await expect(result).rejects.toBe(error)
  const request2 = request.engine.beginRequest()
  await expect(
    request2.runCycle(async () => {
      request2.close()
      throw error
    }),
  ).rejects.toBe(error)
  await expect(cycle.complete()).rejects.toBe(error)
})

it('revokes old cycle controls, validates actors and skips settlement after actual failure', async () => {
  const { engine, request, scope, settle } = await fixture()
  engine.registerCoreCycleEndHook({ pluginId: 'test', hookId: 'settle', resolve: () => undefined })
  let saved!: ExecutionCycleControl
  const result = await request.runCycle(async control => {
    saved = control
    await control.activate(npc, async () => ({ ...(await abstain()), status: 'failed' }))
    control.observe('quiescent')
  })
  expect(result.status).toBe('failed')
  expect(settle).not.toHaveBeenCalled()
  await expect(saved.activate(npc, abstain)).rejects.toThrow('ended')
  expect(() => saved.observe('completed')).toThrow('ended')
  const next = request.openCycle()
  expect(() => next.control.activate(brandId('player', 'CharacterId'), abstain)).toThrow('NPC')
  await next.complete()
  await scope.close()
  expect(() => engine.beginRequest()).toThrow('closed')
})

it('counts real sends separately from decisions, retries, opaque calls and unknown usage', async () => {
  const { request } = await fixture()
  const result = await request.runCycle(async control => {
    await control.activate(npc, async () => {
      recordExecutionModelSend()
      recordExecutionModelObservation({ httpAttempts: 2, usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } })
      recordExecutionModelSend()
      recordExecutionModelObservation({ httpAttempts: 1 })
      recordExecutionModelSend()
      withoutExecutionObservation(() => recordExecutionModelSend())
      return { ...(await abstain()), calls: 4 }
    })
  })
  expect(result.calls).toBe(4)
  expect(result.usage).toEqual({
    logicalDecisions: 0,
    invalidUsageReports: 0,
    sends: 3,
    observedHttpAttempts: 3,
    observedHttpRetries: 1,
    opaqueTransportCalls: 1,
    usageReported: 1,
    usageMissing: 2,
    inputTokens: 4,
    outputTokens: 2,
    totalTokens: 6,
  })
})

it('revokes unfinished post-settlement activations before returning a cycle result', async () => {
  const { scope } = await fixture()
  const engine = new WorldExecutionEngine({ scope, characters: [npc], settle: async () => ({ afterSeq: 0 }) })
  cleanups.push(async () => engine.close())
  engine.registerCoreCycleEndHook({ pluginId: 'core-test', hookId: 'end', resolve: () => undefined })
  const request = engine.beginRequest(),
    cycle = request.openCycle()
  let activation!: Promise<unknown>
  const result = await cycle.complete(async control => {
    activation = control.activate(npc, async () => new Promise(() => {}))
    await Promise.resolve()
  })
  expect(result.status).toBe('failed')
  expect(await activation).toMatchObject({ status: 'interrupted' })
})

it('settles after a stale attempt is successfully replanned, while respecting a final scheduler interruption', async () => {
  const { request, engine, settle } = await fixture()
  engine.registerCoreCycleEndHook({ pluginId: 'core-test', hookId: 'end', resolve: () => undefined })
  const result = await request.runCycle(async control => {
    await control.activate(npc, async () => ({ ...(await abstain()), status: 'stale' }))
    await control.activate(npc, abstain)
    control.observe('quiescent')
  })
  expect(result.status).toBe('completed')
  expect(result.activations.map(activation => activation.status)).toEqual(['stale', 'abstained'])
  expect(settle).toHaveBeenCalledOnce()
  const interrupted = await request.runCycle(async control => {
    await control.activate(npc, async () => ({ ...(await abstain()), status: 'stale' }))
    control.observe('interrupted')
  })
  expect(interrupted.status).toBe('interrupted')
  expect(settle).toHaveBeenCalledOnce()
})
