import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandId, playerRoundNumber, type FaultInjector, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { inOrder, orderProjection, reserveOrder } from './logical-order.ts'
import {
  advanceLogicalTime,
  registerDueEffect,
  executeWorldRound,
  type WorldRoundEffects,
} from './world-round-execution.ts'

const roots: { root: string; store: WorldStore; leases: WriterLeaseService }[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const { root, store, leases } of roots.splice(0)) {
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
function fixture(faultInjector?: FaultInjector) {
  const root = mkdtempSync(join(tmpdir(), 'world-round-'))
  const path = join(root, 'world.sqlite'),
    store = new WorldStore(path, faultInjector),
    leases = new WriterLeaseService(path)
  roots.push({ root, store, leases })
  const compiled = frozenInteractionWorld()
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(compiled)
  const input = { store, leases, address: compiled.manifest.address, owner: 'round:probe', actorId: 'character:player' }
  const before = store.head(input.address)
  const effects: WorldRoundEffects = {
    authority: { actorId: input.actorId, status: 'accepted' },
    events: [
      {
        eventType: 'entity.upsert',
        eventVersion: 1,
        data: { entityId: 'entity:cup', kind: 'clean cup', locationId: 'location:room' },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'observation:probe',
          value: { observerId: 'character:player', content: { text: 'Cleaned the cup.' } },
        },
      },
    ],
  }
  return { path, ...input, input, before, effects }
}

it('keeps one writer through an async local commit, including when the committing actor is cancelled', async () => {
  const { input } = fixture()
  const turn = {}
  const stop = new AbortController()
  const first = reserveOrder(input)
  first.thinking({ turn, resources: new Set(['place:front']) })
  const second = reserveOrder(input, stop.signal)
  const finish = Promise.withResolvers<void>()
  const order: string[] = []
  const writing = second.run(
    async early => {
      order.push(early ? 'early' : 'late')
      await finish.promise
      order.push('committed')
    },
    { turn, resources: new Set(['place:back']) },
  )
  expect(order).toEqual(['early'])
  stop.abort()
  const resumed = first.run(async () => {
    order.push('first')
  })
  const clock = inOrder(input, async () => {
    order.push('clock')
  })
  await Promise.resolve()
  expect(order).toEqual(['early'])
  finish.resolve()
  await writing
  await resumed
  first.release()
  await clock
  expect(order).toEqual(['early', 'committed', 'first', 'clock'])
})

it.each(['place:hall', 'person:witness', 'item:key', 'another turn', 'system', 'projection'])(
  'preserves dispatch priority at a %s boundary',
  async boundary => {
    const { input } = fixture()
    const turn = {}
    const first = reserveOrder(input)
    const resources = new Set(['place:hall', 'person:witness', 'item:key'])
    if (boundary !== 'system') first.thinking({ turn, resources })
    const second = reserveOrder(input)
    const steps: string[] = []
    const projection =
      boundary === 'projection'
        ? orderProjection(input, { current: () => true, flush: async () => {} }, async () => {
            steps.push('projection')
          })
        : undefined
    const pending = second.run(
      async early => {
        steps.push(early ? 'early' : 'second')
      },
      { turn: boundary === 'another turn' ? {} : turn, resources: new Set([boundary]) },
    )
    await Promise.resolve()
    expect(steps).toEqual([])
    await first.run(async () => {
      steps.push('first')
    })
    first.release()
    await pending
    second.release()
    await projection
    expect(steps).toEqual(boundary === 'projection' ? ['first', 'second', 'projection'] : ['first', 'second'])
  },
)

it('wakes the next independent proposal when an older conflicting waiter is cancelled', async () => {
  const { input } = fixture()
  const turn = {}
  const busy = { turn, resources: new Set(['place:busy']) }
  const first = reserveOrder(input)
  first.thinking(busy)
  const stop = new AbortController()
  const blocked = reserveOrder(input, stop.signal)
  const pending = blocked.run(async () => {
    throw new Error('must not write')
  }, busy)
  const free = reserveOrder(input)
  const local = free.run(async early => early, { turn, resources: new Set(['place:quiet']) })
  stop.abort()
  await expect(pending).rejects.toBe(stop.signal.reason)
  await expect(local).resolves.toBe(true)
  free.release()
  first.release()
})

it('commits facts, observations and authority together, and gives a retry its existing authority', async () => {
  const f = fixture()
  expect(
    await executeWorldRound(f.input, snapshot => {
      expect(snapshot.head).toEqual(f.before)
      expect(snapshot.prior).toBeUndefined()
      return f.effects
    }),
  ).toEqual({ afterSeq: f.before.headSeq })
  const after = f.store.head(f.address)
  expect(after.tick).toBe(f.before.tick + 1)
  expect(f.store.readEventsRange(f.address, f.before.headSeq, after.headSeq).map(row => row.eventType)).toEqual([
    'entity.upsert',
    'observation.upsert',
    'world.tick-advanced',
  ])
  expect(
    await executeWorldRound(f.input, snapshot => {
      expect(snapshot.prior?.authority).toEqual(f.effects.authority)
      return undefined
    }),
  ).toBeUndefined()
  expect(f.store.head(f.address)).toEqual(after)
})

it('rejects an unbound player, forged actor or unknown observation recipient without changing facts', async () => {
  const f = fixture(),
    calculate = vi.fn(() => f.effects)
  await expect(executeWorldRound({ ...f.input, actorId: 'character:npc' }, calculate)).rejects.toThrow('bound player')
  expect(calculate).not.toHaveBeenCalled()
  await expect(
    executeWorldRound(f.input, () => ({ ...f.effects, authority: { actorId: 'character:npc' } })),
  ).rejects.toThrow('authority actor')
  const bad = structuredClone(f.effects)
  Object.assign((bad.events[1]!.data as WorldJsonObject).value as WorldJsonObject, { observerId: 'character:unknown' })
  await expect(executeWorldRound(f.input, () => bad)).rejects.toThrow('observation recipient')
  expect(f.store.head(f.address)).toEqual(f.before)
})

it('does not publish a result that returns after cancellation and releases its writer lease', async () => {
  const f = fixture(),
    controller = new AbortController()
  let finish!: (effects: WorldRoundEffects) => void
  const work = executeWorldRound(
    { ...f.input, signal: controller.signal },
    () =>
      new Promise(resolve => {
        finish = resolve
      }),
  )
  controller.abort(new Error('world closed'))
  finish(f.effects)
  await expect(work).rejects.toThrow('world closed')
  expect(f.store.head(f.address)).toEqual(f.before)
  const lease = f.leases.acquire(f.address, 'next-writer')
  expect(f.leases.release(f.address, 'next-writer', lease.fencingToken)).toBe(true)
})

it('refuses a stale prefix after asynchronous preparation instead of retrying external work', async () => {
  const f = fixture(),
    build = vi.fn(async () => {
      const lease = f.leases.acquire(f.address, f.owner)
      await f.store.commitRound({
        address: f.address,
        transactionId: brandId('transaction:intervening', 'TransactionId'),
        roundId: brandId('round:intervening', 'InteractionRoundId'),
        expectedHeadSeq: f.before.headSeq,
        expectedTick: f.before.tick,
        nextTick: f.before.tick + 1,
        events: [{ eventType: 'world.tick-advanced', eventVersion: 1, data: { tick: f.before.tick + 1 } }],
        writerFencingToken: lease.fencingToken,
        outbox: [],
        correlationId: 'intervening',
      })
      return f.effects
    })
  await expect(executeWorldRound(f.input, build)).rejects.toThrow('branch head changed before Round commit')
  expect(build).toHaveBeenCalledTimes(1)
  expect(f.store.head(f.address).headSeq).toBe(f.before.headSeq + 1)
  expect(f.store.readRoundAuthority(f.address, brandId(f.owner, 'TransactionId'))).toBeUndefined()
})

it('refuses a fenced writer even if the authoritative head has not changed', async () => {
  const f = fixture()
  await expect(
    executeWorldRound(f.input, async () => {
      const previous = f.leases.acquire(f.address, f.owner)
      f.leases.release(f.address, f.owner, previous.fencingToken)
      f.leases.acquire(f.address, 'replacement-writer')
      return f.effects
    }),
  ).rejects.toThrow('database writer lease is missing, expired, or fenced')
  expect(f.store.head(f.address)).toEqual(f.before)
  expect(() => f.leases.acquire(f.address, 'unrelated-writer')).toThrow('another writer')
})

it('rolls back all effects and authority on a storage fault and allows a clean retry', async () => {
  let armed = false
  const f = fixture({
    hit: point => {
      if (armed && point === 'store.before-commit') throw new Error('storage fault')
    },
  })
  armed = true
  await expect(executeWorldRound(f.input, () => f.effects)).rejects.toThrow('storage fault')
  expect(f.store.head(f.address)).toEqual(f.before)
  expect(f.store.readRoundAuthority(f.address, brandId(f.owner, 'TransactionId'))).toBeUndefined()
  armed = false
  await expect(executeWorldRound(f.input, () => f.effects)).resolves.toEqual({ afterSeq: f.before.headSeq })
})

it('seeks checkpoints through fork cutoffs and reopens with independent player, storage and logical clocks', async () => {
  const f = fixture()
  const child = { ...f.address, branchId: brandId('branch:past', 'BranchId') }
  expect(f.store.logicalTime(f.address)).toBe(0)
  await WorldStore.withEventReadCache(async () => {
    const prefix = vi.spyOn(f.store, 'readEventPrefix')
    await advanceLogicalTime(f, 10)
    expect(prefix).not.toHaveBeenCalled()
    const cut = f.store.head(f.address)
    await advanceLogicalTime(f, 10)
    expect(f.store.head(f.address)).toEqual(cut)
    await advanceLogicalTime(f, 30)
    for (const invalid of [29, -1, 30.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
      await expect(advanceLogicalTime(f, invalid)).rejects.toThrow('monotonic')
    expect(f.store.logicalTime(f.address, cut.headSeq)).toBe(10)
    f.store.forkBranch(f.address, child, cut.headSeq)
    expect(f.store.logicalTime(child)).toBe(10)
    await advanceLogicalTime({ ...f, address: child }, 11)
    const grandchild = { ...child, branchId: brandId('branch:third', 'BranchId') }
    f.store.forkBranch(child, grandchild, f.store.head(child).headSeq)
    expect(f.store.logicalTime(grandchild, cut.headSeq)).toBe(10)
    expect(f.store.logicalTime(grandchild)).toBe(11)
    await advanceLogicalTime({ ...f, address: grandchild }, 12)
    expect(f.store.logicalTime(grandchild)).toBe(12)
    expect(f.store.head(f.address).tick).toBe(2)
    expect(playerRoundNumber(f.store.readEvents(f.address), 0, false).round).toBe(0)
  })
  f.store.close()
  const reopened = new WorldStore(f.path)
  roots.at(-1)!.store = reopened
  expect(reopened.logicalTime(f.address)).toBe(30)
  expect(reopened.logicalTime(child)).toBe(11)
  for (const address of [f.address, child]) {
    reopened.verifyBranchIntegrity(address)
    await expect(
      executeWorldRound({ ...f.input, store: reopened, address }, () => ({
        ...f.effects,
        events: [{ eventType: 'world.logical-time-advanced', eventVersion: 1, data: { time: 100 } }],
      })),
    ).rejects.toThrow('owned by the core')
  }
})

it('settles overdue and tied proposals in one atomic prefix before observing T across stores', async () => {
  const f = fixture()
  const peer = new WorldStore(f.path)
  try {
    const calls: string[] = []
    const add = (dueAt: number, id: string) =>
      registerDueEffect(f, {
        dueAt,
        resolve: prefix => {
          const prior = prefix
            .filter(row => row.eventType === 'observation.upsert')
            .map(row => (row.data as WorldJsonObject).id)
          expect(prior).toEqual(calls)
          calls.push(id)
          return [
            {
              eventType: 'observation.upsert',
              eventVersion: 1,
              data: { id, value: { observerId: f.actorId, content: { text: id } } },
            },
          ]
        },
      })
    add(5, 'first')
    add(6, 'future')
    add(3, 'early')
    add(5, 'second')
    await advanceLogicalTime({ ...f, store: peer }, 5)
    expect(calls).toEqual(['early', 'first', 'second'])
    const batch = f.store.readEvents(f.address).slice(f.before.headSeq)
    expect(new Set(batch.map(row => row.transactionId)).size).toBe(1)
    expect(batch.map(row => row.eventType)).toEqual([
      'observation.upsert',
      'observation.upsert',
      'observation.upsert',
      'world.logical-time-advanced',
      'world.tick-advanced',
    ])
    add(4, 'late')
    await executeWorldRound({ ...f.input, store: peer }, snapshot => {
      expect(calls).toEqual(['early', 'first', 'second', 'late'])
      expect(snapshot.events.at(-2)?.data).toMatchObject({ id: 'late' })
      return undefined
    })
    expect(peer.logicalTime(f.address)).toBe(5)
    await advanceLogicalTime(f, 6)
    expect(calls).toEqual(['early', 'first', 'second', 'late', 'future'])
  } finally {
    peer.close()
  }
})

it.each(['store.before-commit', 'store.after-commit'])('never loses or repeats a due batch on %s', async point => {
  let armed = false
  const f = fixture({
    hit: where => {
      if (armed && where === point) throw new Error('fault')
    },
  })
  registerDueEffect(f, { dueAt: 2, resolve: () => f.effects.events })
  armed = true
  await expect(advanceLogicalTime(f, 2)).rejects.toThrow('fault')
  expect(f.store.logicalTime(f.address)).toBe(point === 'store.before-commit' ? 0 : 2)
  armed = false
  await advanceLogicalTime(f, 2)
  expect(f.store.head(f.address).tick).toBe(1)
  expect(f.store.readEvents(f.address).filter(row => row.eventType === 'observation.upsert')).toHaveLength(1)
})

it('fences even an empty asynchronous result and never releases the replacement owner', async () => {
  const f = fixture()
  const peer = new WriterLeaseService(f.path)
  try {
    const done = Promise.withResolvers<void>()
    const pending = executeWorldRound(f.input, async () => {
      expect(WorldStore.externalActionWriter(f.address)).toBe(f.store)
      await done.promise
      return undefined
    })
    const lease = peer.acquire(f.address, f.owner)
    peer.release(f.address, f.owner, lease.fencingToken)
    const next = peer.acquire(f.address, 'next')
    done.resolve()
    await expect(pending).rejects.toThrow('missing, expired, or fenced')
    expect(peer.release(f.address, 'next', next.fencingToken)).toBe(true)
    expect(f.store.head(f.address)).toEqual(f.before)
  } finally {
    peer.close()
  }
})

it('releases an aborted async preparation before its callback returns and revokes its external fence', async () => {
  const f = fixture()
  const cancel = new AbortController()
  const finish = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  const first = executeWorldRound({ ...f.input, signal: cancel.signal }, async () => {
    await finish.promise
    expect(() => WorldStore.externalActionWriter(f.address)).toThrow('EXTERNAL_ACTION_REQUIRES_FENCED_ROUND')
    late.resolve()
    return f.effects
  })
  const second = executeWorldRound({ ...f.input, owner: 'world:second' }, () => f.effects)
  cancel.abort(new Error('cancelled'))
  await expect(first).rejects.toThrow('cancelled')
  await second
  finish.resolve()
  await late.promise
  expect(f.store.head(f.address).tick).toBe(1)
})
