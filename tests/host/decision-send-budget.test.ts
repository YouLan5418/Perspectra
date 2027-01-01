import { Context } from '@deepseek-ai/cordis'
import { createPluginCallContext, createWorldInstanceScope } from '@perspectra/core/runtime'
import {
  createChatProvider,
  type ChatCall,
  type ModelDispatch,
  type ChatCallObservation,
} from '@perspectra/providers/chat'
import type { LlmInstance } from '@perspectra/sdk'
import { expect, it, onTestFinished, vi } from 'vitest'
import { guardedLlm, runDecision, type DecisionParts } from '../../apps/host/src/runtime/character-decision.ts'
import { OffsceneInference } from '../../apps/host/src/runtime/offscene-inference.ts'
import { streamingFetch } from '../support/fake-provider.ts'

const silent = { decision: 'abstain' }
const accepted = () => Response.json({ message: { content: JSON.stringify(silent) } })
const limited = () => new Response('retry', { status: 429, headers: { 'retry-after-ms': '1' } })

async function fixture(send: (...args: [...Parameters<LlmInstance['send']>, ModelDispatch?]) => Promise<unknown>) {
  const scope = await createWorldInstanceScope(new Context())
  onTestFinished(async () => {
    await scope.close()
  })
  const report = vi.fn()
  const llm = guardedLlm({ send }, 'fixture', createPluginCallContext(scope), report)
  const decide = (spendCall: () => void, signal = new AbortController().signal, extras: Partial<DecisionParts> = {}) =>
    runDecision(
      { llm, spendCall, simulate: () => undefined, presetsPrepare: true, trace: () => {}, ...extras },
      { context: { character: { characterId: 'alice' } }, continuation: false },
      signal,
      () => true,
    )
  return { decide, report }
}

async function channel(first: () => Promise<Response>) {
  const attempts: number[] = []
  const observed: ChatCallObservation[] = []
  const fetch = vi.fn(async () => accepted()).mockImplementationOnce(first)
  const provider = createChatProvider({
    endpoint: new URL('http://localhost/v1/chat/completions'),
    model: 'fixture',
    maxRetries: 1,
    fetch: streamingFetch(fetch),
    onAttempt: ordinal => {
      attempts.push(ordinal)
    },
    onCall: call => observed.push(call),
  })
  const host = await fixture((_id, call, _request, signal, dispatch) =>
    provider.decide(call as ChatCall, signal, dispatch),
  )
  return { ...host, attempts, observed, fetch }
}

it('does not spend a send cancelled before the guarded channel starts', async () => {
  const send = vi.fn(async () => silent)
  const { decide, report } = await fixture(send)
  const controller = new AbortController()
  const spend = vi.fn()
  const answer = decide(spend, controller.signal)
  controller.abort()
  await expect(answer).rejects.toBe(controller.signal.reason)
  expect(send).not.toHaveBeenCalled()
  expect(spend).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
})

it('reserves exactly one send per format attempt and none for a simulated decision', async () => {
  const send = vi.fn().mockResolvedValueOnce('not a decision').mockResolvedValueOnce(silent)
  const { decide } = await fixture(send)
  const spend = vi.fn()
  await expect(decide(spend)).resolves.toEqual(silent)
  await expect(decide(spend, undefined, { simulate: () => silent })).resolves.toEqual(silent)
  expect(send).toHaveBeenCalledTimes(2)
  expect(spend).toHaveBeenCalledTimes(2)
})

it('spends once for the initial send and once for each visible transport retry', async () => {
  const f = await channel(async () => limited())
  const spend = vi.fn()
  await expect(f.decide(spend)).resolves.toEqual(silent)
  expect(f.attempts).toEqual([1, 2])
  expect(f.fetch).toHaveBeenCalledTimes(2)
  expect(f.observed).toMatchObject([{ httpAttempts: 2, status: 'ok' }])
  expect(spend).toHaveBeenCalledTimes(2)
})

it.each([0, 1])('keeps the original budget stop after %i sends without charging a rejected attempt', async limit => {
  const f = await channel(async () => limited())
  const reason = new Error('decision budget exhausted')
  let spent = 0
  await expect(
    f.decide(() => {
      if (spent === limit) throw reason
      spent++
    }),
  ).rejects.toBe(reason)
  expect(f.fetch).toHaveBeenCalledTimes(limit)
  expect(f.attempts).toEqual(limit ? [1] : [])
  expect(f.report).not.toHaveBeenCalled()
  if (limit) expect(f.observed).toMatchObject([{ httpAttempts: 1, status: 'failed' }])
})

it('marks legacy repairs and never reuses a rejected first answer after off-scene interruption', async () => {
  const slot = new OffsceneInference()
  const repairing = Promise.withResolvers<AbortSignal>()
  const calls: ChatCall[] = []
  const { decide } = await fixture(async (_id, call, _request, signal) => {
    calls.push(call as ChatCall)
    if (calls.length === 1) return { decision: 'invalid' }
    if (calls.length === 2) {
      repairing.resolve(signal)
      return new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      )
    }
    return silent
  })
  const read = (signal: AbortSignal) =>
    decide(() => {}, signal, {
      offsceneSend: (call, reader, dispatch) => slot.send('alice', 'same view', call, signal, 5000, reader, dispatch),
    })
  const old = new AbortController()
  const finish = slot.beginInput()
  const cleanup = slot.track('alice')
  const pending = read(old.signal)
  const repairSignal = await repairing.promise
  slot.interrupt()
  old.abort()
  await expect(pending).rejects.toBe(old.signal.reason)
  cleanup(true)
  finish()
  const close = slot.beginInput()
  try {
    expect(repairSignal.aborted).toBe(true)
    const parked = slot.pending('alice')
    await expect(read(new AbortController().signal)).resolves.toEqual(silent)
    expect({ parked, repairs: calls.map(call => !!call.formatRepair) }).toEqual({
      parked: false,
      repairs: [false, true, false],
    })
    expect(calls[2]!.messages).toEqual(calls[0]!.messages)
  } finally {
    close()
  }
})

it.each([false, true])('charges an adopting reader only for a new HTTP attempt (retry=%s)', async retry => {
  const response = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const f = await channel(() => {
    started.resolve()
    return response.promise
  })
  const slot = new OffsceneInference()
  const read = (signal: AbortSignal, spend: () => void) => {
    const check = () => signal.throwIfAborted()
    return f.decide(spend, signal, {
      checkPrepared: check,
      offsceneSend: (call, reader, dispatch) => slot.send('alice', 'view', call, signal, 5000, reader, dispatch),
    })
  }
  const first = new AbortController()
  const oldSpend = vi.fn(() => first.signal.throwIfAborted())
  const end = slot.beginInput()
  const pending = read(first.signal, oldSpend)
  await started.promise
  slot.interrupt()
  first.abort()
  await expect(pending).rejects.toBe(first.signal.reason)
  end()

  const finish = slot.beginInput()
  const newSpend = vi.fn()
  const adopted = read(new AbortController().signal, newSpend)
  const chargedBeforeResponse = newSpend.mock.calls.length
  response.resolve(retry ? limited() : accepted())
  await expect(adopted).resolves.toEqual(silent)
  expect(chargedBeforeResponse).toBe(0)
  expect(oldSpend).toHaveBeenCalledOnce()
  expect(newSpend).toHaveBeenCalledTimes(retry ? 1 : 0)
  expect(f.attempts).toEqual(retry ? [1, 2] : [1])
  expect(f.fetch).toHaveBeenCalledTimes(retry ? 2 : 1)
  finish()
})

it('D1: separately charges a transient network failure and its successful retry', async () => {
  const f = await channel(async () => {
    throw new TypeError('fetch failed')
  })
  const spend = vi.fn()
  await expect(f.decide(spend)).resolves.toEqual(silent)
  expect(f.attempts).toEqual([1, 2])
  expect(spend).toHaveBeenCalledTimes(2)
})
it('Reader: refuses a real HTTP retry while there is no authorized reader', async () => {
  const response = Promise.withResolvers<Response>(),
    started = Promise.withResolvers<void>(),
    done = Promise.withResolvers<void>()
  const f = await channel(() => {
    started.resolve()
    return response.promise
  })
  const slot = new OffsceneInference(),
    first = new AbortController(),
    spend = vi.fn()
  const end = slot.beginInput()
  const pending = f.decide(spend, first.signal, {
    offsceneSend: (call, reader, dispatch) =>
      slot.send('alice', 'view', call, first.signal, 5000, reader, (signal, current) =>
        dispatch(signal, current).finally(done.resolve),
      ),
  })
  await started.promise
  slot.interrupt()
  first.abort()
  await expect(pending).rejects.toBe(first.signal.reason)
  end()
  response.resolve(limited())
  await done.promise
  expect(f.fetch).toHaveBeenCalledOnce()
  expect(spend).toHaveBeenCalledOnce()
  slot.clear()
})
