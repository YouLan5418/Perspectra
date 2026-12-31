import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openContextDatabase } from '@perspectra/core/agents'
import { brandId, worldAddressKey, type WorldAddress } from '@perspectra/sdk/contracts'
import { WORLD_APPLICATION_ID, WORLD_SCHEMA, WorldStore } from '@perspectra/core/store'

import { hasDueEffects } from '../../packages/core/src/application/world-round-execution.ts'

const HISTORY_ROWS = 10_000
const MAX_EVENT_WINDOW = 128
const MAX_QUERY_MS = 2_000
const directories: string[] = []

function directory(): string {
  const value = mkdtempSync(join(tmpdir(), 'hcw-p8-performance-'))
  directories.push(value)
  return value
}

function address(): WorldAddress {
  return {
    tenantId: brandId('tenant:p8-performance', 'TenantId'),
    worldId: brandId('world:p8-performance', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
}

function planDetails(db: DatabaseSync, sql: string, ...parameters: SQLInputValue[]): string[] {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters) as Array<{ detail: string }>).map(
    row => row.detail,
  )
}

function expectIndexed(details: readonly string[]): void {
  expect(details.some(detail => detail.includes('SEARCH'))).toBe(true)
  expect(details.every(detail => !detail.startsWith('SCAN '))).toBe(true)
}

afterEach(() => {
  for (const value of directories.splice(0)) rmSync(value, { recursive: true, force: true })
})

describe('Phase 8.3 fixed-data performance gates', () => {
  it('reads only the latest Observation window from a 10,000 Event history', () => {
    const path = join(directory(), 'world.sqlite')
    const target = address()
    const key = worldAddressKey(target)
    const setup = new WorldStore(path)
    setup.createBranch(target)
    setup.close()
    const seed = new DatabaseSync(path)
    seed.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE')
    seed
      .prepare(
        `
      INSERT INTO round_commits(
        transaction_id, address_key, request_hash, round_id, base_head_seq, base_tick,
        head_seq, tick, bundle_hash, authority_hash
      ) VALUES ('transaction:p8-performance', ?, 'sha256:request', 'round:p8-performance', 0, 0, ?, 1,
        'sha256:bundle', NULL)
    `,
      )
      .run(key, HISTORY_ROWS)
    const insert = seed.prepare(`
      INSERT INTO events(
        address_key, seq, tick, event_type, event_version, data_json, previous_hash,
        event_hash, transaction_id, event_ordinal
      ) VALUES (?, ?, 1, ?, 1, ?, ?, ?, 'transaction:p8-performance', ?)
    `)
    for (let seq = 1; seq <= HISTORY_ROWS; seq += 1) {
      insert.run(
        key,
        seq,
        seq % 2 === 0 ? 'observation.upsert' : 'fixture.event',
        JSON.stringify({ id: `event:${seq}`, value: seq }),
        seq === 1 ? 'genesis' : `sha256:event:${seq - 1}`,
        `sha256:event:${seq}`,
        seq - 1,
      )
    }
    seed
      .prepare('UPDATE heads SET head_seq = ?, tick = 1, event_hash = ? WHERE address_key = ?')
      .run(HISTORY_ROWS, `sha256:event:${HISTORY_ROWS}`, key)
    seed.exec('COMMIT')
    const store = new WorldStore(path)
    // Exercise the exact production SELECT. A seq-only query can use a covering
    // index even while the full event read scans every other type on the branch.
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    const startedAt = performance.now()
    const events = store.readEventsRange(target, HISTORY_ROWS - MAX_EVENT_WINDOW, HISTORY_ROWS, ['observation.upsert'])
    const elapsedMs = performance.now() - startedAt
    const statements = () => prepare.mock.calls.map(([sql]) => sql).filter(sql => /FROM events\b/i.test(sql))
    const observationSql = statements()
    prepare.mockClear()
    const due = hasDueEffects({ store, address: target })
    const deferredSql = statements()
    prepare.mockClear()
    const initialTime = store.logicalTime(target)
    const clockSql = statements()
    prepare.mockRestore()
    try {
      expect(due).toBe(false)
      expect(initialTime).toBe(0)
      expect(clockSql).toHaveLength(1)
      const clock = 'world.logical-time-advanced'
      const checkpoint = seed.prepare('UPDATE events SET event_type = ?, data_json = ? WHERE seq = ?')
      checkpoint.run(clock, '{"time":42}', 3)
      expect(store.logicalTime(target)).toBe(42)
      checkpoint.run(clock, '{"time":99}', HISTORY_ROWS)
      expect(store.logicalTime(target, 2)).toBe(0)
      expect(store.logicalTime(target, HISTORY_ROWS - 1)).toBe(42)
      expect(store.logicalTime(target)).toBe(99)
      const clockPlan = planDetails(seed, clockSql[0]!, key, clock, 0, HISTORY_ROWS)
      expect(clockPlan).toEqual([
        expect.stringMatching(/SEARCH events USING INDEX events_type_range .*event_type=\? AND seq>/),
      ])
      checkpoint.run(clock, '{"time":-1}', HISTORY_ROWS)
      expect(() => store.logicalTime(target)).toThrow('invalid logical time checkpoint')
      expect(() => store.logicalTime(target, -1)).toThrow('invalid logical time prefix')
      for (const [queries, after, kind] of [
        [observationSql, HISTORY_ROWS - MAX_EVENT_WINDOW, 'observation.upsert'],
        [deferredSql, 0, 'world.deferred-work'],
      ] as const) {
        expect(queries).toHaveLength(1)
        const sql = queries[0]!
        expect(sql).toContain('data_json')
        const plan = planDetails(seed, sql, key, after, HISTORY_ROWS, kind)
        expectIndexed(plan)
        expect.soft(plan, kind).toEqual([expect.stringMatching(/events_type_range .*event_type=\? AND seq>/)])
      }
    } finally {
      store.close()
      seed.close()
    }
    expect(events).toHaveLength(MAX_EVENT_WINDOW / 2)
    expect(events[0]!.seq).toBe(HISTORY_ROWS - MAX_EVENT_WINDOW + 2)
    expect(elapsedMs).toBeLessThan(MAX_QUERY_MS)
  })

  it('keeps typed reads of a pre-index archive read-only', () => {
    // v1 already stored full events. The type index only arrived with v16.
    const path = join(directory(), 'archive.sqlite')
    const target = address()
    const key = worldAddressKey(target)
    const archive = new DatabaseSync(path)
    try {
      archive.exec(`PRAGMA application_id=${WORLD_APPLICATION_ID}; PRAGMA user_version=1; ${WORLD_SCHEMA}`)
      archive
        .prepare('INSERT INTO branches VALUES (?, ?, ?, ?, NULL, NULL)')
        .run(key, target.tenantId, target.worldId, target.branchId)
      archive.prepare("INSERT INTO heads VALUES (?, 2, 1, 'sha256:two')").run(key)
      archive
        .prepare(
          "INSERT INTO round_commits VALUES ('tx:one', ?, 'sha256:input', 'round:one', 0, 0, 2, 1, 'sha256:bundle')",
        )
        .run(key)
      archive
        .prepare(
          "INSERT INTO events VALUES (?, 1, 1, 'observation.upsert', 1, ?, 'genesis', 'sha256:one', 'tx:one', 0)",
        )
        .run(key, JSON.stringify({ id: 'obs:one', value: { text: '在门廊。' } }))
      archive
        .prepare(
          "INSERT INTO events VALUES (?, 2, 1, 'world.logical-time-advanced', 1, ?, 'sha256:one', 'sha256:two', 'tx:one', 1)",
        )
        .run(key, '{"time":8}')
    } finally {
      archive.close()
    }
    const bytes = readFileSync(path)
    const reader = new WorldStore({ readOnly: path })
    try {
      const all = reader.readEventsRange(target, 0, 1)
      expect(all.map(event => event.seq)).toEqual([1])
      expect(reader.readEventsRange(target, 0, 1, ['observation.upsert'])).toEqual(all)
      expect(hasDueEffects({ store: reader, address: target })).toBe(false)
      expect(reader.logicalTime(target, 1)).toBe(0)
      expect(reader.logicalTime(target)).toBe(8)
    } finally {
      reader.close()
    }
    expect(readFileSync(path).equals(bytes)).toBe(true)
  })

  it('locates one Checkpoint by prefix index without scanning 10,000 rows', () => {
    const path = join(directory(), 'context.sqlite')
    const db = openContextDatabase(path)
    db.exec('BEGIN IMMEDIATE')
    const insert = db.prepare(`
      INSERT INTO continuity_checkpoints(
        checkpoint_id, namespace_key, as_of_seq, checkpoint_json, checkpoint_hash
      ) VALUES (?, 'namespace:p8-performance', ?, '{}', 'sha256:checkpoint')
    `)
    for (let seq = 1; seq <= HISTORY_ROWS; seq += 1) insert.run(`checkpoint:${seq}`, seq)
    db.exec('COMMIT')
    const sql = `
      SELECT checkpoint_id FROM continuity_checkpoints
      WHERE namespace_key = ? AND as_of_seq <= ? ORDER BY as_of_seq DESC LIMIT 1
    `
    expectIndexed(planDetails(db, sql, 'namespace:p8-performance', HISTORY_ROWS))
    const startedAt = performance.now()
    const latest = db.prepare(sql).get('namespace:p8-performance', HISTORY_ROWS)
    const elapsedMs = performance.now() - startedAt
    db.close()
    expect(latest).toEqual({ checkpoint_id: `checkpoint:${HISTORY_ROWS}` })
    expect(elapsedMs).toBeLessThan(MAX_QUERY_MS)
  })
})
