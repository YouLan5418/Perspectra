import type { WorldEventDraft } from '@perspectra/sdk/contracts'
import { interactionFacts, currentCharacterLifecycle, currentEntityState, currentLocation } from '../kernel/rulebook.ts'
import { foldEvents, withDrafts } from './event-read-scope.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import * as sqlite from './sqlite.ts'
import {
  brandId,
  hashWorldJson,
  worldAddressKey,
  type RulebookEvent,
  type WorldAddress,
} from '@perspectra/sdk/contracts'
import { candidatePrefixHash } from '../kernel/interaction-prefix.ts'
import { WorldStore } from './world-store.ts'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'world-event-cache-')),
    path = join(root, 'world.sqlite'),
    address: WorldAddress = {
      tenantId: brandId('tenant:cache', 'TenantId'),
      worldId: brandId('world:cache', 'WorldId'),
      branchId: brandId('branch:main', 'BranchId'),
    },
    store = new WorldStore(path)
  roots.push(root)
  store.createBranch(address)
  return { path, address, store }
}

async function append(store: WorldStore, address: WorldAddress, value: number, count = 1) {
  const head = store.head(address)
  return store.commitRound({
    address,
    transactionId: brandId(`transaction:cache:${value}`, 'TransactionId'),
    roundId: brandId(`round:cache:${value}`, 'InteractionRoundId'),
    expectedHeadSeq: head.headSeq,
    expectedTick: head.tick,
    nextTick: head.tick + 1,
    events: Array.from({ length: count }, (_, index) => ({
      eventType: 'fixture.value',
      eventVersion: 1,
      data: { value: value + index },
    })),
    outbox: [],
    correlationId: `cache:${value}`,
  })
}

function check(events: readonly RulebookEvent[]) {
  const expected = hashWorldJson(
    'interaction-candidate-prefix/v1',
    events.map(event => ({ eventType: event.eventType, eventVersion: event.eventVersion ?? 1, data: event.data })),
  )
  expect(candidatePrefixHash(events)).toBe(expected)
  return expected
}

it('shares only successful frozen prefixes across operations and rechecks same-height edits on audit', async () => {
  const { store, address, path } = fixture()
  const raw = new DatabaseSync(path)
  try {
    await append(store, address, 1)
    const validated = vi.spyOn(sqlite, 'parseWorldJson')
    const open = () =>
      WorldStore.withEventReadCache(async () => {
        const rows = store.readEvents(address)
        return { rows, digest: check(rows) }
      })
    await expect(
      WorldStore.withEventReadCache(async () => {
        check(store.readEvents(address))
        throw new Error('aborted')
      }),
    ).rejects.toThrow('aborted')
    validated.mockClear()
    const first = await open()
    expect(validated).toHaveBeenCalledWith('{"value":1}')
    validated.mockClear()
    const again = await open()
    expect(again).toStrictEqual(first)
    expect(again.rows).not.toBe(first.rows)
    expect(again.rows[0]).toBe(first.rows[0])
    expect(Object.isFrozen(again.rows[0]!.data)).toBe(true)
    again.rows.pop()
    expect(first.rows).toHaveLength(1)
    expect(validated).not.toHaveBeenCalled()
    await append(store, address, 2)
    validated.mockClear()
    const advanced = await open()
    expect(validated).not.toHaveBeenCalledWith('{"value":1}')
    expect(validated).toHaveBeenCalledWith('{"value":2}')
    expect(advanced.digest).not.toBe(first.digest)
    raw.exec('UPDATE events SET event_version = 2 WHERE seq = 1')
    expect((await open()).digest).toBe(advanced.digest)
    expect(() => store.verifyBranchIntegrity(address)).toThrow('divergent')
    raw.exec('UPDATE events SET event_version = 1 WHERE seq = 1')
    const update = raw.prepare('UPDATE events SET data_json = ? WHERE seq = 1')
    update.run('{"value":3}')
    expect(store.readEvents(address)[0]!.data).toEqual({ value: 3 })
    expect(() => store.verifyBranchIntegrity(address)).toThrow('divergent')
    update.run('{"value":-0}')
    await WorldStore.withEventReadCache(async () => {
      expect(() => store.verifyBranchIntegrity(address)).toThrow('negative zero')
    })
    expect(() => store.verifyBranchIntegrity(address)).toThrow('negative zero')
    update.run('{"value":1}')
    expect(store.verifyBranchIntegrity(address).headSeq).toBe(2)
    await append(store, address, 3)
    raw.exec("UPDATE events SET data_json='-0' WHERE seq=3")
    await expect(open()).rejects.toThrow('negative zero')
    raw.prepare('UPDATE events SET data_json=? WHERE seq=3').run('{"value":3}')
    expect((await open()).rows[2]!.data).toEqual({ value: 3 })
  } finally {
    raw.close()
    store.close()
  }
})

it('reuses rows past 4096 and audits even the last historical event', async () => {
  const { store, address, path } = fixture()
  const raw = new DatabaseSync(path)
  try {
    await append(store, address, 1, 4097)
    const read = (through?: number) =>
      WorldStore.withEventReadCache(async () => check(store.readEvents(address, through)))
    const full = await read()
    const validated = vi.spyOn(sqlite, 'parseWorldJson')
    expect(await read()).toBe(full)
    expect(validated).not.toHaveBeenCalled()
    raw.prepare('UPDATE events SET data_json = ? WHERE seq = 4097').run('{"value":"new"}')
    expect(() => store.verifyBranchIntegrity(address)).toThrow('divergent')
    raw.prepare('UPDATE events SET data_json = ? WHERE seq = 4097').run('{"value":"\\ud800"}')
    expect(() => store.verifyBranchIntegrity(address)).toThrow('unpaired')
    expect(await read(4096)).not.toBe(full)
    expect(await read(5)).not.toBe(full)
  } finally {
    raw.close()
    store.close()
  }
})

it('preserves the v1 digest across exact reads, staged actions, extensions and same-height forks', async () => {
  const { store, address } = fixture()
  const child = { ...address, branchId: brandId('branch:child', 'BranchId') }
  try {
    await append(store, address, 1)
    store.forkBranch(address, child, 1)
    await WorldStore.withEventReadCache(async () => {
      check([])
      const initial = store.readEvents(address)
      const original = check(initial)
      expect(check([...initial])).toBe(original)
      const draft = Object.freeze({ eventType: 'draft', data: { text: '雪🌠\n"quoted"' } })
      const first = check([...initial, draft])
      draft.data.text = 'changed'
      expect(check([...initial, draft])).not.toBe(first)
      for (const invalid of [-0, '\ud800']) {
        expect(() => candidatePrefixHash([...initial, { eventType: 'invalid', data: invalid }])).toThrow(TypeError)
      }
      expect(check(initial)).toBe(original)
      await append(store, address, 2)
      await append(store, address, 3)
      await append(store, child, 4)
      await append(store, child, 5)
      const rows = store.readEvents(address)
      const digest = check(rows)
      expect(check(store.readEvents(child))).not.toBe(digest)
      expect(check(initial)).toBe(original)
      expect(check([rows[0]!, rows[2]!, rows[1]!])).not.toBe(digest)
      expect(check([rows[0]!, { ...rows[1]!, data: 9 }, rows[2]!])).not.toBe(digest)
      expect(check(structuredClone(rows))).toBe(digest)
      check([...rows, draft, { eventType: 'other', eventVersion: 2, data: null }])
      for (const index of [0, 1, 2, 3]) {
        const sparse = [...rows, draft]
        Reflect.deleteProperty(sparse, index)
        expect(() => candidatePrefixHash(sparse)).toThrow('holes')
      }
      expect(check(rows)).toBe(digest)
    })
  } finally {
    store.close()
  }
})

it('shares parsed prefixes across connections and awaited phases, then reads only new committed events', async () => {
  const f = fixture(),
    other = new WorldStore(f.path)
  try {
    await append(f.store, f.address, 1)
    await WorldStore.withEventReadCache(async () => {
      const parse = vi.spyOn(JSON, 'parse'),
        first = f.store.readEvents(f.address)
      expect(parse).toHaveBeenCalledTimes(1)
      await Promise.resolve()
      const same = other.readEventsRange(f.address, 0, 1, ['fixture.value'])
      expect(same[0]).toBe(first[0])
      expect(parse).toHaveBeenCalledTimes(1)
      expect(Reflect.set(first[0]!.data as object, 'value', 999)).toBe(false)
      same.pop()
      expect(other.readEvents(f.address)).toHaveLength(1)
      await append(other, f.address, 2)
      parse.mockClear()
      const advanced = f.store.readEvents(f.address)
      expect(parse).toHaveBeenCalledTimes(1)
      expect(advanced.map(e => e.data)).toEqual([{ value: 1 }, { value: 2 }])
      expect(advanced[0]).toBe(first[0])
      expect(other.readEvents(f.address, 1)).toEqual(first)
      expect(other.readEventsRange(f.address, 0, 2, ['missing'])).toEqual([])
      parse.mockRestore()
    })
    expect(Object.isFrozen(f.store.readEvents(f.address)[0]!.data)).toBe(false)
  } finally {
    other.close()
    f.store.close()
  }
})

it('keeps fork prefixes and different databases separate', async () => {
  const f = fixture(),
    other = fixture(),
    child = { ...f.address, branchId: brandId('branch:child', 'BranchId') }
  try {
    await append(f.store, f.address, 1)
    f.store.forkBranch(f.address, child, 1)
    await append(f.store, f.address, 2)
    await append(other.store, other.address, 9)
    await WorldStore.withEventReadCache(async () => {
      expect(f.store.readEvents(f.address).map(e => e.data)).toEqual([{ value: 1 }, { value: 2 }])
      expect(f.store.readEvents(child).map(e => e.data)).toEqual([{ value: 1 }])
      expect(other.store.readEvents(other.address).map(e => e.data)).toEqual([{ value: 9 }])
    })
  } finally {
    f.store.close()
    other.store.close()
  }
})

it('always verifies current storage and discards the snapshot after an operation fails', async () => {
  const f = fixture(),
    raw = new DatabaseSync(f.path)
  try {
    await append(f.store, f.address, 1)
    await expect(
      WorldStore.withEventReadCache(async () => {
        f.store.readEvents(f.address)
        raw
          .prepare('UPDATE events SET data_json = ? WHERE address_key = ?')
          .run('{"value":999}', worldAddressKey(f.address))
        expect(() => f.store.verifyBranchIntegrity(f.address)).toThrow('Event chain is divergent')
        throw new Error('operation failed')
      }),
    ).rejects.toThrow('operation failed')
    await WorldStore.withEventReadCache(async () => {
      expect(f.store.readEvents(f.address)[0]!.data).toEqual({ value: 999 })
    })
    raw
      .prepare('UPDATE events SET data_json = ? WHERE address_key = ?')
      .run('{"value":1.5}', worldAddressKey(f.address))
    expect(() => f.store.verifyBranchIntegrity(f.address)).toThrow('safe integers')
    expect(() => f.store.readEvents(f.address)).toThrow('safe integers')
  } finally {
    raw.close()
    f.store.close()
  }
})

it('isolates concurrent operations on the same database', async () => {
  const f = fixture()
  try {
    await append(f.store, f.address, 1)
    const values = await Promise.all(
      [0, 1].map(() =>
        WorldStore.withEventReadCache(async () => {
          const first = f.store.readEvents(f.address)[0]
          await Promise.resolve()
          expect(f.store.readEvents(f.address)[0]).toBe(first)
          return first
        }),
      ),
    )
    expect(values[0]).not.toBe(values[1])
  } finally {
    f.store.close()
  }
})

it('disables the snapshot for background work that outlives its originating operation', async () => {
  const f = fixture()
  let continueWork!: () => void
  const gate = new Promise<void>(resolve => {
    continueWork = resolve
  })
  try {
    await append(f.store, f.address, 1)
    let background!: Promise<boolean>
    await WorldStore.withEventReadCache(async () => {
      const snapshot = f.store.readEvents(f.address)[0]
      background = (async () => {
        await gate
        return f.store.readEvents(f.address)[0] === snapshot
      })()
    })
    continueWork()
    expect(await background).toBe(false)
  } finally {
    f.store.close()
  }
})

it('extends store-owned checkpoints only for appended rows and never retains a draft', async () => {
  const { store, address } = fixture()
  const starts: number[] = []
  const count = foldEvents<number>((previous, events, start) => {
    starts.push(start)
    return (previous ?? 0) + events.length - start
  })
  try {
    await append(store, address, 1, 3)
    await WorldStore.withEventReadCache(async () => {
      const rows = store.readEventPrefix(address)
      expect(Object.isFrozen(rows)).toBe(true)
      expect(count(rows)).toBe(3)
      check(rows)
    })
    await append(store, address, 4)
    await WorldStore.withEventReadCache(async () => {
      const rows = store.readEventPrefix(address)
      expect(count(rows)).toBe(4)
      check(rows)
      const draft = { eventType: 'draft', data: { value: 1 } }
      const staged = withDrafts(rows, [draft])
      expect(count(staged)).toBe(5)
      const hash = check(staged)
      draft.data.value++
      expect(check(staged)).not.toBe(hash)
      expect(count(rows)).toBe(4)
      expect(starts).toEqual([0, 3, 4])
    })
  } finally {
    store.close()
  }
})

it('folds locations, lifecycle and custody like full replay across append, fork and reopen', async () => {
  const { store, address, path } = fixture()
  const fork = { ...address, branchId: brandId('branch:other', 'BranchId') }
  const verify = (db: WorldStore, at: WorldAddress) =>
    WorldStore.withEventReadCache(async () => {
      const rows = db.readEventPrefix(at)
      const facts = interactionFacts(rows)
      expect(facts.location('p')).toBe(currentLocation(rows, 'p'))
      expect(facts.lifecycle('p')).toBe(currentCharacterLifecycle(rows, 'p'))
      expect(facts.entity('e')).toEqual(currentEntityState(rows, 'e'))
      check(rows)
    })
  try {
    for (const [i, event] of [
      { eventType: 'character.created', data: { characterId: 'p', locationId: 'a' } },
      { eventType: 'entity.upsert', data: { entityId: 'e', kind: 'book', locationId: 'a' } },
      { eventType: 'entity.taken', data: { entityId: 'e', characterId: 'p', fromLocationId: 'a' } },
      { eventType: 'character.moved', data: { characterId: 'p', toLocationId: 'b' } },
      { eventType: 'character.lifecycle-changed', data: { characterId: 'p', lifecycleState: 'dead' } },
    ].entries()) {
      await store.commitRound({
        address,
        transactionId: brandId(`transaction:test:${i}`, 'TransactionId'),
        roundId: brandId(`round:test:${i}`, 'InteractionRoundId'),
        expectedHeadSeq: i,
        expectedTick: i,
        nextTick: i + 1,
        events: [{ ...event, eventVersion: 1 } as unknown as WorldEventDraft],
        outbox: [],
        correlationId: 'test',
      })
      await verify(store, address)
    }
    store.forkBranch(address, fork, 2)
    await verify(store, fork)
    await verify(store, address)
  } finally {
    store.close()
  }
  const reopened = new WorldStore(path)
  try {
    await verify(reopened, address)
  } finally {
    reopened.close()
  }
})
