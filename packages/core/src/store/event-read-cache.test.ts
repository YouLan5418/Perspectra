import type { WorldEventDraft } from '@perspectra/sdk/contracts'
import { interactionFacts, currentCharacterLifecycle, currentEntityState, currentLocation } from '../kernel/rulebook.ts'
import { eventReadScope, foldEvents, withDrafts } from './event-read-scope.ts'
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
import { branchScope, WorldStore } from './world-store.ts'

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

it('lets a short-lived round reader extend a published prefix but never share an in-flight suffix', async () => {
  const { store, address, path } = fixture()
  const read = (db: WorldStore) => WorldStore.withEventReadCache(async () => db.readEventPrefix(address))
  const peer = new WorldStore(path)
  try {
    await append(store, address, 1)
    const prior = await read(store)
    check(prior)
    await append(store, address, 2)
    const other = await WorldStore.withEventReadCache(async () => {
      const rows = peer.readEventPrefix(address)
      expect(rows[0]).toBe(prior[0])
      expect(rows).toHaveLength(2)
      check(rows)
      return rows
    })
    expect(await read(store)).toBe(other)
    await append(store, address, 3)
    let rejected: unknown
    await expect(
      WorldStore.withEventReadCache(async () => {
        rejected = peer.readEventPrefix(address)[2]
        throw new Error('discard')
      }),
    ).rejects.toThrow('discard')
    const next = await read(store)
    expect(next[2]).not.toBe(rejected)
    expect(next[1]).toBe(other[1])
    check(next)
  } finally {
    peer.close()
    store.close()
  }
})

it('rejects a changed lineage at the same height and on a historical read after an advance', async () => {
  const { store, address, path } = fixture()
  const raw = new DatabaseSync(path)
  const peer = new WorldStore({ readOnly: path })
  const read = () => WorldStore.withEventReadCache(async () => peer.readEventPrefix(address, 1))
  try {
    await append(store, address, 1)
    const original = await WorldStore.withEventReadCache(async () => store.readEventPrefix(address))
    const replace = (value: number) => {
      raw
        .prepare('UPDATE events SET event_hash=?, data_json=? WHERE seq=1')
        .run('sha256:' + value, JSON.stringify({ value }))
      raw.prepare('UPDATE heads SET event_hash=?').run('sha256:' + value)
    }
    replace(2)
    const replaced = await read()
    expect(replaced[0]!.data).toEqual({ value: 2 })
    expect(check(replaced)).not.toBe(check(original))
    replace(3)
    await append(store, address, 4)
    expect((await read())[0]!.data).toEqual({ value: 3 })
    expect(() => store.verifyBranchIntegrity(address)).toThrow('divergent')
  } finally {
    peer.close()
    raw.close()
    store.close()
  }
})

it('preserves the newest successful prefix across reversed completions and releases the last handle', async () => {
  const { store, address, path } = fixture()
  const peer = new WorldStore(path)
  const gate = Promise.withResolvers<void>()
  let storeClosed = false,
    peerClosed = false
  const read = () => WorldStore.withEventReadCache(async () => peer.readEventPrefix(address))
  try {
    await append(store, address, 1)
    const slow = WorldStore.withEventReadCache(async () => {
      store[branchScope](address)
      store.readEventPrefix(address)
      const [database] = eventReadScope.getStore()!.prefixes.keys()
      await gate.promise
      return database
    })
    await append(peer, address, 2)
    const latest = await read()
    gate.resolve()
    const database = await slow
    expect(await read()).toBe(latest)
    expect(database).toMatchObject({ handles: 2, previousRead: { prefix: { throughSeq: 2 } } })
    expect(Reflect.get(database!, 'branches').size).toBe(1)
    store.close()
    storeClosed = true
    expect(await read()).toBe(latest)
    peer.close()
    peerClosed = true
    expect(database).not.toHaveProperty('previousRead')
    expect(Reflect.get(database!, 'branches').size).toBe(0)
    const reopened = new WorldStore(path)
    try {
      const fresh = await WorldStore.withEventReadCache(async () => reopened.readEventPrefix(address))
      expect(fresh[0]).not.toBe(latest[0])
    } finally {
      reopened.close()
    }
  } finally {
    gate.resolve()
    if (storeClosed === false) store.close()
    if (peerClosed === false) peer.close()
  }
})

it('discards stale pending rows without deleting a replacement published by a peer', async () => {
  const { store, address, path } = fixture()
  const peer = new WorldStore(path)
  const raw = new DatabaseSync(path)
  const gate = Promise.withResolvers<void>()
  const read = () => WorldStore.withEventReadCache(async () => peer.readEventPrefix(address))
  try {
    await append(store, address, 1)
    await read()
    const slow = WorldStore.withEventReadCache(async () => {
      store.readEventPrefix(address)
      peer.readEventPrefix(address)
      await gate.promise
      expect(store.readEventPrefix(address)[0]?.data).toEqual({ value: 2 })
      expect(eventReadScope.getStore()!.pendingRows.has(peer)).toBe(false)
      throw new Error('discard old scope')
    })
    raw.exec(
      "BEGIN; DELETE FROM events; DELETE FROM round_commits; UPDATE heads SET head_seq=0,tick=0,event_hash='genesis'; COMMIT",
    )
    await append(peer, address, 2, 2)
    const latest = await read()
    gate.resolve()
    await expect(slow).rejects.toThrow('discard old scope')
    expect(await read()).toBe(latest)
  } finally {
    gate.resolve()
    raw.close()
    peer.close()
    store.close()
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

it('does not publish a rolled-back prefix or reuse a different chain at the same height', async () => {
  const { store, path, address } = fixture()
  const raw = new DatabaseSync(path)
  const read = () => WorldStore.withEventReadCache(async () => store.readEventPrefix(address))
  const writer = new WorldStore(path, {
    hit(point) {
      if (point !== 'store.before-commit') return
      expect(writer.readEventPrefix(address).at(-1)!.data).toEqual({ value: 2 })
      throw new Error('rollback')
    },
  })
  try {
    await append(store, address, 1)
    const first = await read()
    await WorldStore.withEventReadCache(async () => {
      expect(store.readEventPrefix(address)).toBe(first)
      await expect(append(writer, address, 2)).rejects.toThrow('rollback')
      expect(store.readEventPrefix(address)).toBe(first)
    })
    await append(store, address, 3)
    const old = await read()
    expect(old.at(-1)!.data).toEqual({ value: 3 })
    // Restore the previous head and append a different suffix before the next read.
    raw.exec('BEGIN; DELETE FROM events WHERE seq=2')
    raw.prepare('UPDATE heads SET head_seq=1, tick=1, event_hash=?').run(first[0]!.eventHash)
    raw.exec('COMMIT')
    await append(store, address, 4)
    const replaced = await read()
    expect(replaced).toHaveLength(old.length)
    expect(replaced.at(-1)!.data).toEqual({ value: 4 })
    expect(replaced.at(-1)!.eventHash).toBe(store.head(address).eventHash)
    expect(old.at(-1)!.data).toEqual({ value: 3 })
  } finally {
    writer.close()
    raw.close()
    store.close()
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
