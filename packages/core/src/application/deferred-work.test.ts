import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { deferredHistory } from '../store/world-store.ts'
import { brandId, type FaultInjector, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import {
  advanceLogicalTime,
  beforeObservation,
  executeWorldRound,
  hasDueEffects,
  registerDueEffect,
  type ClockInput,
} from './world-round-execution.ts'
import {
  actionHandles,
  claimWake,
  deliverDueWakes,
  finishAction,
  observationSource,
  scheduleWake,
  startAction,
  wakeEnvelopes,
} from './deferred-work.ts'

const characterId = 'character:npc'
const alarm = (key: string, dueAt = 5) => ({ key, characterId, dueAt })
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})
function fixture(fault?: FaultInjector) {
  const root = mkdtempSync(join(tmpdir(), 'deferred-'))
  const path = join(root, 'world.sqlite')
  const leases = new WriterLeaseService(path)
  cleanup.push(() => {
    leases.close()
    rmSync(root, { recursive: true, force: true })
  })
  const stores = new Set<WorldStore>()
  cleanup.push(() => {
    for (const store of stores) store.close()
  })
  function open(previous?: WorldStore) {
    if (previous) {
      previous.close()
      stores.delete(previous)
    }
    const store = new WorldStore(path, fault)
    stores.add(store)
    return store
  }
  const store = open()
  const compiled = frozenInteractionWorld()
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(compiled)
  const address = compiled.manifest.address
  store.takeControl(address)
  return { store, address, leases, open }
}
async function publish(input: ClockInput, ...events: WorldEventDraft[]) {
  const owner = 'test:' + input.store.head(input.address).headSeq
  await executeWorldRound({ ...input, owner }, () => ({ events, authority: { source: 'test' } }))
}
const remove = (id: string) => ({ eventType: 'observation.remove', eventVersion: 1, data: { id } })
async function evidence(input: ClockInput) {
  await publish(
    input,
    ...['a', 'b'].map(id => ({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id, value: { observerId: characterId, content: { text: 'private ' + id } } },
    })),
  )
  const [a, b] = input.store.readEvents(input.address).slice(-3, -1).map(observationSource)
  return [
    { source: a!, ruleId: 'first' },
    { source: b!, ruleId: 'second' },
    { source: b!, ruleId: 'shared' },
  ]
}

it('shares one empty or sparse due check across 100 observers per prefix and respects fork cutoffs', async () => {
  const root = fixture()
  const { store, address } = root
  await publish(
    root,
    ...Array.from({ length: 512 }, (_, i) => ({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: { id: 'window:' + i, value: { observerId: characterId, content: { text: 'scene ' + i } } },
    })),
  )
  const reads = vi.spyOn(store, deferredHistory)
  const sweep = async (input: ClockInput, first: number | undefined) => {
    reads.mockClear()
    // The same committed prefix can be visited from a cold scope and an active operation.
    for (const cached of [false, true]) {
      const check = async () => {
        for (let observer = 0; observer < 50; observer++) {
          const time = observer % 12
          expect(hasDueEffects(input, time)).toBe(first !== undefined && time >= first)
        }
      }
      await (cached ? WorldStore.withEventReadCache(check) : check())
    }
    expect.soft(reads.mock.calls.length).toBeLessThanOrEqual(1)
  }
  await sweep(root, undefined)
  const cancel = registerDueEffect(root, { dueAt: 4, resolve: () => [] })
  expect(hasDueEffects(root, 4)).toBe(true)
  cancel()
  expect(hasDueEffects(root, 4)).toBe(false)
  const id = await scheduleWake(root, { ...alarm('shared', 5), expiresAt: 8 })
  const cut = store.head(address)
  const action = await startAction(root, alarm('parent-only', 2))
  const child = { ...root, address: { ...address, branchId: brandId('branch:sparse', 'BranchId') } }
  store.forkBranch(address, child.address, cut.headSeq)
  await sweep(root, 2)
  await sweep(child, 5)
  await finishAction(root, action, 'cancelled')
  await sweep(root, 5)
  await advanceLogicalTime(child, 5)
  await sweep(child, 9)
  const claim = await claimWake(child, id)
  expect(claim).toBeDefined()
  await sweep(child, 9)
  await claim!.complete()
  await sweep(child, undefined)
  await sweep(root, 5)
  reads.mockRestore()
})

it('drops a cached alarm when its last source is withdrawn and sees overdue work at this clock', async () => {
  const input = fixture()
  const matches = await evidence(input)
  await scheduleWake(input, { ...alarm('withdrawn'), matches: [matches[0]!] })
  expect(hasDueEffects(input, 5)).toBe(true)
  await publish(input, remove('a'))
  expect(hasDueEffects(input, 5)).toBe(false)
  await advanceLogicalTime(input, 8)
  expect(hasDueEffects(input)).toBe(false)
  await scheduleWake(input, alarm('late'))
  expect(hasDueEffects(input)).toBe(true)
  await beforeObservation(input)
  expect(hasDueEffects(input)).toBe(false)
})

it('orders mixed durable work by time then creation seq after reopen and across historical cutoffs', async () => {
  const f = fixture()
  const first = await scheduleWake(f, alarm('first'))
  const action = await startAction(f, alarm('second'))
  const cut = f.store.head(f.address)
  const early = await startAction(f, alarm('early', 2))
  expect(await startAction(f, alarm('early', 2))).toBe(early)
  await expect(startAction(f, alarm('early', 4))).rejects.toThrow('reused')
  const store = f.open(f.store)
  store.takeControl(f.address)
  const parent = { ...f, store }
  const before = store.head(f.address)
  await advanceLogicalTime(parent, 5)
  const batch = store.readEvents(f.address).slice(before.headSeq)
  expect(new Set(batch.map(row => row.transactionId)).size).toBe(1)
  expect(
    batch.filter(row => row.eventType === 'world.deferred-work').map(row => (row.data as WorldJsonObject).id),
  ).toEqual([early, first, action])
  expect(actionHandles(parent).map(a => a.status)).toEqual(['completed', 'completed'])
  expect(wakeEnvelopes(parent).map(w => w.kind)).toEqual(['callback', 'schedule_wake', 'callback'])
  const child = { ...parent, address: { ...f.address, branchId: brandId('branch:child', 'BranchId') } }
  store.forkBranch(f.address, child.address, cut.headSeq)
  expect(actionHandles(child)).toMatchObject([{ id: action, status: 'running' }])
  expect(wakeEnvelopes(child)).toMatchObject([{ id: first, status: 'scheduled' }])
  expect(await finishAction(child, action, 'cancelled')).toBe(true)
  await advanceLogicalTime(child, 5)
  expect(wakeEnvelopes(child)).toMatchObject([{ id: first, status: 'pending' }])
  expect(await finishAction(parent, action, 'cancelled')).toBe(false)
  const claim = await claimWake(parent, first)
  expect(await claimWake(parent, first)).toBeUndefined()
  expect(await claim!.complete()).toBe(true)
  expect(await claim!.complete()).toBe(false)
  const head = store.head(f.address)
  await advanceLogicalTime(parent, 5)
  expect(store.head(f.address)).toEqual(head)
  const reopened = f.open(store)
  expect(wakeEnvelopes({ ...parent, store: reopened }).find(w => w.id === first)?.status).toBe('completed')
  for (const { address } of [parent, child]) reopened.verifyBranchIntegrity(address)
})

it.each(['direct', 'dispatch'] as const)(
  'retains the exact wake claim when the acknowledgment is interrupted (%s)',
  async mode => {
    let armed = false,
      cuts = 0
    const input = fixture({
      hit(point) {
        if (armed && point === 'store.after-commit') {
          armed = false
          cuts++
          throw new Error('lost claim acknowledgment')
        }
      },
    })
    const id = await scheduleWake(input, alarm('interrupted'))
    await advanceLogicalTime(input, 5)
    const head = input.store.head(input.address)
    armed = true
    const seen: string[] = []
    if (mode === 'direct') {
      const claim = await claimWake(input, id)
      expect(claim?.read()).toMatchObject({ id, status: 'claimed' })
      expect(await claimWake(input, id)).toBeUndefined()
      seen.push(claim!.read()!.id)
      expect(await claim!.complete()).toBe(true)
      expect(await claim!.complete()).toBe(false)
    } else {
      expect(
        await deliverDueWakes(input, async wake => {
          seen.push(wake.id)
        }),
      ).toEqual([])
    }
    expect(cuts).toBe(1)
    expect(
      await deliverDueWakes(input, async wake => {
        seen.push(wake.id)
      }),
    ).toEqual([])
    expect(seen).toEqual([id])
    expect(wakeEnvelopes(input)).toMatchObject([{ id, status: 'completed', claim: null }])
    const events = input.store.readEventsRange(input.address, head.headSeq, input.store.head(input.address).headSeq)
    expect(events.map(event => (event.data as WorldJsonObject).op).filter(Boolean)).toEqual(['claim', 'complete'])
    input.store.verifyBranchIntegrity(input.address)
  },
)

it('propagates pre-commit failures and does not misread a completion as a claim acknowledgement', async () => {
  let fault: string | undefined
  const input = fixture({
    hit(point) {
      if (point === fault) {
        fault = undefined
        throw new Error('interrupted ' + point)
      }
    },
  })
  const id = await scheduleWake(input, alarm('control'))
  await advanceLogicalTime(input, 5)
  const head = input.store.head(input.address)
  fault = 'store.before-commit'
  await expect(claimWake(input, id)).rejects.toThrow('interrupted store.before-commit')
  expect(input.store.head(input.address)).toEqual(head)
  expect(wakeEnvelopes(input)).toMatchObject([{ id, status: 'pending', claim: null }])
  const claim = await claimWake(input, id)
  expect(claim?.read()?.id).toBe(id)
  fault = 'store.after-commit'
  await expect(claim!.complete()).rejects.toThrow('interrupted store.after-commit')
  expect(wakeEnvelopes(input)).toMatchObject([{ id, status: 'completed', claim: null }])
  expect(await claimWake(input, id)).toBeUndefined()
  input.store.verifyBranchIntegrity(input.address)
})

it('recovers an overdue alarm before observation and fences claims on takeover and fork', async () => {
  const f = fixture()
  await advanceLogicalTime(f, 8)
  const id = await scheduleWake(f, alarm('late'))
  const head = f.store.head(f.address)
  await beforeObservation(f)
  expect(f.store.head(f.address).tick).toBe(head.tick + 1)
  expect(f.store.logicalTime(f.address)).toBe(8)
  const old = await claimWake(f, id)
  expect(old!.read()?.status).toBe('claimed')
  const peer = { ...f, store: f.open() }
  expect(wakeEnvelopes(peer)[0]?.status).toBe('claimed')
  const child = { ...peer, address: { ...f.address, branchId: brandId('branch:claim', 'BranchId') } }
  peer.store.forkBranch(f.address, child.address, f.store.head(f.address).headSeq)
  expect(await (await claimWake(child, id))!.complete()).toBe(true)
  peer.store.takeControl(peer.address)
  expect(old!.read()).toBeUndefined()
  expect(await old!.complete()).toBe(false)
  await expect(startAction(f, alarm('stale'))).rejects.toThrow('expired')
  expect(await (await claimWake(peer, id))!.complete()).toBe(true)
})

it('withdraws just the rules of a removed grant, invalidates stale dispatch and never revives a reused id', async () => {
  const f = fixture()
  const matches = await evidence(f)
  const id = await scheduleWake(f, { ...alarm('merged'), matches })
  await scheduleWake(f, { ...alarm('future', 8), matches })
  await advanceLogicalTime(f, 5)
  const stale = await claimWake(f, id)
  await publish(f, remove('a'))
  expect(stale!.read()).toBeUndefined()
  expect(await stale!.complete()).toBe(false)
  const live = await claimWake(f, id)
  expect(live!.read()?.matches).toEqual(matches.slice(1))
  expect(await live!.complete()).toBe(true)
  await publish(f, remove('b'))
  await evidence(f)
  await advanceLogicalTime(f, 8)
  expect(wakeEnvelopes(f)).toMatchObject([
    { status: 'completed', matches: [] },
    { status: 'cancelled', matches: [] },
  ])
  await expect(scheduleWake(f, { ...alarm('revoked'), matches })).rejects.toThrow('unauthorized')
})

it.each(['claim', 'execute'])(
  'isolates %s failure by wake id and expires a live task in the checkpoint transaction',
  async phase => {
    let armed = false
    const failure = new Error('timeout')
    const f = fixture({
      hit: point => {
        if (armed && point === 'store.before-commit') {
          armed = false
          throw failure
        }
      },
    })
    const first = await scheduleWake(f, { ...alarm('one'), expiresAt: 6 })
    const second = await scheduleWake(f, alarm('two'))
    await advanceLogicalTime(f, 5)
    armed = phase === 'claim'
    const seen: string[] = []
    expect(
      await deliverDueWakes(f, async wake => {
        if (wake.id === first) throw failure
        seen.push(wake.id)
      }),
    ).toEqual([{ id: first, error: failure }])
    expect(seen).toEqual([second])
    const claim = await claimWake(f, first)
    await advanceLogicalTime(f, 6)
    expect(claim!.read()?.status).toBe('claimed')
    await advanceLogicalTime(f, 7)
    expect(await claim!.complete()).toBe(false)
    expect(wakeEnvelopes(f)).toMatchObject([
      { status: 'expired', claim: null },
      { status: 'completed', claim: null },
    ])
    const batch = f.store.readEvents(f.address).slice(-3)
    expect(batch).toMatchObject([
      { data: { op: 'expire', id: first } },
      { data: { time: 7 } },
      { eventType: 'world.tick-advanced' },
    ])
    expect(new Set(batch.map(event => event.transactionId)).size).toBe(1)
  },
)

it('bounds an unresponsive local wake, ignores a late result and continues with the same recipient', async () => {
  const f = fixture()
  const first = await scheduleWake(f, alarm('hang'))
  const second = await scheduleWake(f, alarm('next'))
  await advanceLogicalTime(f, 5)
  const late = Promise.withResolvers<void>()
  const seen: string[] = []
  const failures = await deliverDueWakes(
    f,
    async wake => {
      seen.push(wake.id)
      if (wake.id === first) await late.promise
    },
    10,
  )
  expect(failures).toMatchObject([{ id: first, error: { name: 'TimeoutError' } }])
  expect(seen).toEqual([first, second])
  late.resolve()
  await late.promise
  expect(wakeEnvelopes(f)).toMatchObject([{ status: 'pending', claim: null }, { status: 'completed' }])
})

it.each(['store.before-commit', 'store.after-commit'])(
  'recovers exactly one callback and alarm after %s',
  async point => {
    let armed = false
    const f = fixture({
      hit: where => {
        if (armed && where === point) throw new Error('fault')
      },
    })
    const action = await startAction(f, alarm('work'))
    const wake = await scheduleWake(f, alarm('bell'))
    armed = true
    await expect(advanceLogicalTime(f, 5)).rejects.toThrow('fault')
    armed = false
    const recovered = { ...f, store: f.open(f.store) }
    recovered.store.takeControl(f.address)
    await advanceLogicalTime(recovered, 5)
    expect(wakeEnvelopes(recovered)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'callback', actionId: action }),
        expect.objectContaining({ id: wake, status: 'pending' }),
      ]),
    )
    expect(wakeEnvelopes(recovered)).toHaveLength(2)
    expect(recovered.store.head(f.address).tick).toBe(3)
    recovered.store.verifyBranchIntegrity(f.address)
  },
)

it('serializes conflicting terminal decisions, including a simultaneous checkpoint', async () => {
  const f = fixture()
  const cancelled = await startAction(f, alarm('cancel'))
  const failed = await startAction(f, alarm('fail'))
  const done = await startAction(f, alarm('done'))
  expect(await Promise.all([finishAction(f, cancelled, 'cancelled'), finishAction(f, cancelled, 'completed')])).toEqual(
    [true, false],
  )
  expect(await finishAction(f, failed, 'failed')).toBe(true)
  expect(await Promise.all([advanceLogicalTime(f, 5), finishAction(f, done, 'cancelled')])).toEqual([undefined, false])
  expect(await finishAction(f, failed, 'completed')).toBe(false)
  expect(actionHandles(f).map(a => a.status)).toEqual(['cancelled', 'failed', 'completed'])
  expect(wakeEnvelopes(f).map(w => w.actionId)).toEqual([failed, done])
})

it('seals private callbacks, cancels unfinished work and preserves committed facts on withdrawal', async () => {
  const f = fixture()
  const matches = await evidence(f)
  const sources = matches.slice(0, 2).map(match => match.source)
  await expect(startAction(f, { ...alarm('wrong'), characterId: 'character:bob', sources })).rejects.toThrow(
    'unauthorized',
  )
  await expect(
    startAction(f, { ...alarm('hash'), sources: [{ ...sources[0]!, sourceHash: sources[1]!.sourceHash }] }),
  ).rejects.toThrow('unauthorized')
  const fact = {
    eventType: 'entity.upsert',
    eventVersion: 1,
    data: { entityId: 'entity:cup', kind: 'clean cup', locationId: 'location:room' },
  }
  await publish(f, fact)
  const running = await startAction(f, { ...alarm('later'), sources })
  const done = await startAction(f, { ...alarm('done'), sources })
  await finishAction(f, done, 'completed')
  const claim = await claimWake(f, wakeEnvelopes(f)[0]!.id)
  await publish(f, remove('a'))
  expect(await claim!.complete()).toBe(false)
  expect(await finishAction(f, running, 'completed')).toBe(false)
  await advanceLogicalTime(f, 10)
  expect(actionHandles(f)).toMatchObject([
    { id: running, status: 'cancelled', sources: [] },
    { id: done, status: 'completed', sources: [] },
  ])
  expect(wakeEnvelopes(f)).toMatchObject([{ actionId: done, status: 'cancelled', matches: [], claim: null }])
  expect(f.store.readEvents(f.address).findLast(row => row.eventType === 'entity.upsert')).toMatchObject(fact)
})

it('honors a preceding withdrawal within the same atomic due batch', async () => {
  const f = fixture()
  const source = (await evidence(f))[0]!.source
  await startAction(f, { ...alarm('later'), sources: [source] })
  registerDueEffect(f, { dueAt: 3, resolve: () => [remove('a')] })
  await advanceLogicalTime(f, 5)
  expect(actionHandles(f)[0]?.status).toBe('cancelled')
  expect(wakeEnvelopes(f)).toEqual([])
})

it('joins the current activity with independent work without exposing game data or writing a second handle', async () => {
  const f = fixture()
  const state = {
    id: 'activity:game',
    revision: 3,
    participants: [characterId],
    game: {
      active: true,
      phase: 'play',
      turn: characterId,
      round: 1,
      public: {},
      private: { [characterId]: { secret: 42 } },
      internal: {},
    },
  }
  await publish(f, { eventType: 'activity.updated', eventVersion: 1, data: { activityKey: 'game', state } })
  const [activity] = actionHandles(f)
  expect(activity).toMatchObject({
    kind: 'activity',
    activityKey: 'game',
    instanceId: state.id,
    status: 'running',
    revision: 3,
  })
  expect(activity).not.toHaveProperty('game')
  const id = await startAction(f, alarm('later'))
  const head = f.store.head(f.address)
  expect(await finishAction(f, activity!.id, 'cancelled')).toBe(false)
  expect(actionHandles(f)).toEqual([expect.objectContaining({ id, status: 'running' }), activity])
  expect(f.store.head(f.address)).toEqual(head)
})

it('keeps the registry strict and rejects forged transitions including transient proposals', async () => {
  const f = fixture()
  const forged = { eventType: 'world.deferred-work', eventVersion: 1, data: { op: 'complete', id: 'fake' } }
  await expect(publish(f, forged)).rejects.toThrow('owned by the core')
  registerDueEffect(f, { dueAt: 1, resolve: () => [forged] })
  await expect(advanceLogicalTime(f, 1)).rejects.toThrow('owned by the core')
  await expect(
    f.store.commitRound({
      address: f.address,
      events: [{ ...forged, eventVersion: 2 }],
      expectedHeadSeq: f.store.head(f.address).headSeq,
      expectedTick: 0,
      nextTick: 1,
      outbox: [],
      transactionId: brandId('invalid', 'TransactionId'),
      roundId: brandId('invalid', 'InteractionRoundId'),
      correlationId: 'invalid',
    }),
  ).rejects.toThrow('is not locked by the Compiled Manifest')
  expect(f.store.head(f.address).tick).toBe(0)
})
