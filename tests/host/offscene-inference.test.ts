import { expect, it, vi } from 'vitest'
import { OffsceneInference } from '../../apps/host/src/runtime/offscene-inference.ts'

const reader = (check = () => {}) => ({ check, spend: () => {} })
const call = { messages: [], schema: {}, description: 'decision' }

async function interrupted() {
  const slot = new OffsceneInference()
  const end = slot.beginInput()
  const lateCleanup = slot.track('alice')
  const first = new AbortController()
  const sent = Promise.withResolvers<{ transport: AbortSignal; retry: () => void }>()
  const response = Promise.withResolvers<string>()
  const oldCheck = vi.fn()
  const decision = slot.send(
    'alice',
    'view',
    call,
    first.signal,
    5000,
    reader(oldCheck),
    async (transport, current) => {
      sent.resolve({ transport, retry: current.check })
      return response.promise
    },
  )
  const { transport, retry } = await sent.promise
  slot.interrupt()
  const gapSend = vi.fn(async () => 'invalid')
  await expect(slot.send('alice', 'view', call, first.signal, 5000, reader(), gapSend)).rejects.toThrow(
    'no active reader',
  )
  expect(gapSend).not.toHaveBeenCalled()
  first.abort()
  await expect(decision).rejects.toBe(first.signal.reason)
  end()
  expect(transport.aborted).toBe(false)
  expect(slot.pending('alice')).toBe(false)
  const finish = slot.beginInput()
  expect(slot.pending('alice')).toBe(true)
  return { slot, finish, response, transport, retry, oldCheck, lateCleanup }
}

it('allows no sends in the handoff gap and uses the new authorization on transport retries', async () => {
  const { slot, finish, response, retry, oldCheck, transport, lateCleanup } = await interrupted()
  expect(() => retry()).toThrow('no active reader')
  slot.select('front', true, false)
  expect(transport.aborted).toBe(false)
  const live = vi.fn()
  const duplicate = vi.fn(async () => 'duplicate')
  const decision = slot.send('alice', 'view', call, new AbortController().signal, 5000, reader(live), duplicate)
  lateCleanup(false)
  expect(transport.aborted).toBe(false)
  oldCheck.mockClear()
  live.mockClear()
  retry()
  expect(live).toHaveBeenCalledOnce()
  expect(oldCheck).not.toHaveBeenCalled()
  response.resolve('resumed')
  await expect(decision).resolves.toBe('resumed')
  expect(duplicate).not.toHaveBeenCalled()
  finish()
  expect(transport.aborted).toBe(true)
})

it('releases the single off-scene slot when fairness selects somebody else', async () => {
  const { slot, finish, transport, response } = await interrupted()
  slot.select('bob', false, true)
  expect(transport.aborted).toBe(true)
  expect(slot.pending('alice')).toBe(false)
  response.resolve('too late')
  const next = vi.fn(async () => 'bob')
  await expect(slot.send('bob', 'view', call, new AbortController().signal, 5000, reader(), next)).resolves.toBe('bob')
  expect(next).toHaveBeenCalledOnce()
  finish()
})

it('does not reuse a failed transport when a new input has yet to claim the opportunity', async () => {
  const { slot, finish, transport, response } = await interrupted()
  response.reject(new Error('connection closed during handoff'))
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(slot.pending('alice')).toBe(false)
  expect(transport.aborted).toBe(true)
  const next = vi.fn(async () => 'fresh')
  await expect(slot.send('alice', 'view', call, new AbortController().signal, 5000, reader(), next)).resolves.toBe(
    'fresh',
  )
  expect(next).toHaveBeenCalledOnce()
  finish()
})

it('does not mask a transport failure for the current reader', async () => {
  const { slot, finish, response } = await interrupted()
  const abort = new AbortController()
  const decision = slot.send('alice', 'view', call, abort.signal, 5000, reader(), async () => 'duplicate')
  const failure = new Error('failed after adoption')
  response.reject(failure)
  await expect(decision).rejects.toBe(failure)
  expect(slot.pending('alice')).toBe(false)
  finish()
})

it('discards identical model text when the evidence behind it changed', async () => {
  const { slot, finish, transport, response } = await interrupted()
  response.resolve('old')
  const next = vi.fn(async () => 'fresh')
  await expect(
    slot.send('alice', 'new sources', call, new AbortController().signal, 5000, reader(), next),
  ).resolves.toBe('fresh')
  expect(transport.aborted).toBe(true)
  expect(next).toHaveBeenCalledOnce()
  finish()
})

it('expires the first request on its original deadline while a later input is being prepared', async () => {
  const time = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(time.signal)
  try {
    const { slot, finish, transport, response } = await interrupted()
    time.abort()
    expect(transport.aborted).toBe(true)
    expect(slot.pending('alice')).toBe(false)
    response.resolve('expired')
    await expect(
      slot.send('alice', 'view', call, new AbortController().signal, 5000, reader(), async () => 'fresh'),
    ).resolves.toBe('fresh')
    finish()
  } finally {
    timeout.mockRestore()
  }
})
