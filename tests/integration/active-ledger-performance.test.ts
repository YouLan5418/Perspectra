import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId, worldAddressKey } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { WorldOutbox } from '../../packages/core/src/store/outbox-worker.ts'
import {
  quarantinedExternalCapabilities,
  quarantinedExternalResources,
  readExternalActionSummary,
  reserveExternalAction,
} from '../../packages/core/src/store/external-action-ledger.ts'
import { assertSettled } from '../../apps/host/src/tail-storage.ts'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'active-ledger-'))
  const path = join(dir, 'world.sqlite')
  const address = {
    tenantId: brandId('tenant:active', 'TenantId'),
    worldId: brandId('world:active', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
  const store = new WorldStore(path)
  store.createBranch(address)
  store.createBranch({ ...address, branchId: brandId('branch:other', 'BranchId') })
  const db = new DatabaseSync(path)
  onTestFinished(() => {
    db.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { store, db, path, dir, address, key: worldAddressKey(address) }
}

// Capture the exact SQL used by the application, not a cheaper projection of it.
function plans(db: DatabaseSync) {
  const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
  onTestFinished(() => {
    prepare.mockRestore()
  })
  return (pattern: RegExp, ...bindings: SQLInputValue[]) => {
    const at = prepare.mock.calls.findIndex(([sql]) => !sql.startsWith('EXPLAIN') && pattern.test(sql))
    expect(at, pattern.source).toBeGreaterThanOrEqual(0)
    const sql = prepare.mock.calls[at]![0]
    // Keep the worker's registered outbox_worker_exited function when explaining a claim.
    // Some other checks close their one-shot reader before returning.
    const source = prepare.mock.contexts[at]
    const connection = source instanceof DatabaseSync && source.isOpen ? source : db
    return connection
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(...bindings)
      .map(row => row.detail)
      .join('\n')
  }
}

it('upgrades just the lookup indexes when a current world created before the optimization reopens', () => {
  const { db, path, address, store } = fixture()
  const before = store.head(address)
  const schema = () => db.prepare('PRAGMA user_version').get()
  const version = schema()
  const indexes = [
    'external_action_active',
    'external_action_history',
    'outbox_claimable',
    'outbox_unsettled_session',
    'outbox_session_active',
    'outbox_unsettled_critical',
  ]
  for (const name of indexes) db.exec('DROP INDEX IF EXISTS ' + name)
  const opened = new WorldStore(path)
  try {
    const installed = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='index'")
      .all()
      .map(row => row.name)
    expect(installed).toEqual(expect.arrayContaining(indexes))
    expect(schema()).toEqual(version)
    expect(opened.head(address)).toEqual(before)
  } finally {
    opened.close()
  }
})

it('seeks active external intents for reservations, quarantine and operator summaries at the exact deadline', () => {
  const { db, key, path, address } = fixture()
  const intent = (id: string, capability: string) => ({
    actionId: id,
    capability,
    version: '1',
    method: 'apply',
    actorId: 'npc',
    operation: 'pick',
    argumentsHash: 'hash',
    baseSeq: 0,
    deadlineMs: 100,
    asyncReceipt: true,
  })
  const add = (id: string, capability: string) => reserveExternalAction(db, key, intent(id, capability), 50)
  expect(add('past', 'busy')).toBe(true)
  db.exec("UPDATE external_action_intents SET dispatch='terminal',terminal_source='provider',settlement='settled'")
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
    INSERT INTO external_action_intents(address_key,action_id,capability,version,method,actor_id,operation,arguments_hash,base_seq,deadline_ms,async_receipt,dispatch,terminal_source,settlement)
    SELECT address_key,'done-'||i,capability,version,method,actor_id,operation,arguments_hash,base_seq,deadline_ms,async_receipt,dispatch,terminal_source,settlement
    FROM external_action_intents,n WHERE action_id='past'`)
  const plan = plans(db)
  expect(add('new', 'busy')).toBe(true)
  expect(add('blocked', 'busy')).toBe(false)
  expect(reserveExternalAction(db, key, { ...intent('later', 'timed'), conflictResources: ['hands'] }, 50)).toBe(true)
  db.exec("UPDATE external_action_intents SET dispatch='queued' WHERE action_id='later'")
  expect(add('pending', 'inline')).toBe(true)
  db.exec(
    "UPDATE external_action_intents SET dispatch='terminal',terminal_source='invoke',settlement='pending' WHERE action_id='pending'",
  )
  expect(quarantinedExternalCapabilities(db, key, 99)).toEqual(['busy', 'inline'])
  expect(quarantinedExternalCapabilities(db, key, 100)).toEqual(['busy', 'inline', 'timed'])
  expect(quarantinedExternalResources(db, key, 99).has('timed')).toBe(false)
  expect(quarantinedExternalResources(db, key, 100)).toEqual(
    new Map([
      ['busy', new Set(['*'])],
      ['inline', new Set(['*'])],
      ['timed', new Set(['hands'])],
    ]),
  )
  expect(reserveExternalAction(db, key, intent('timed-too', 'timed'), 100)).toBe(false)
  const summary = readExternalActionSummary(path, address)
  expect(summary.recent).toHaveLength(50)
  expect(summary.recent[0]).toMatchObject({ actionId: 'pending' })
  expect(summary.quarantine).toEqual([
    { capability: 'busy', reason: 'intent' },
    { capability: 'inline', reason: 'inline-pending' },
    { capability: 'timed', reason: 'deadline-expired' },
  ])
  expect.soft(plan(/WHERE address_key=\? AND capability=\?/, key, 'timed', 100)).toContain('external_action_active')
  expect.soft(plan(/SELECT DISTINCT capability FROM/, key, 100)).toContain('external_action_active')
  expect.soft(plan(/SELECT capability, conflict_resources_json FROM/, key, 100)).toContain('external_action_active')
  expect.soft(plan(/SELECT DISTINCT capability,/, key, 100)).toContain('external_action_active')
  expect.soft(plan(/ORDER BY rowid DESC LIMIT 50/, 100, key)).not.toContain('TEMP B-TREE')
})

it('limits Outbox work to claimable rows, live session predecessors and outstanding critical deliveries', async () => {
  const { store, db, key, path, dir, address } = fixture()
  await store.commitRound({
    address,
    transactionId: brandId('transaction:active', 'TransactionId'),
    roundId: brandId('round:active', 'InteractionRoundId'),
    expectedHeadSeq: 0,
    expectedTick: 0,
    nextTick: 1,
    events: [{ eventType: 'fixture.event', eventVersion: 1, data: {} }],
    correlationId: 'ledger',
    outbox: ['past', 'a', 'b', 'c'].map(id => ({
      deliveryId: brandId('delivery:' + id, 'DeliveryId'),
      sessionId: brandId(id === 'c' ? 'session:other' : 'session:test', 'SessionId'),
      payload: { id },
      critical: id !== 'c',
    })),
  })
  db.exec("UPDATE outbox SET delivery_status='delivered' WHERE delivery_id='delivery:past'")
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
    INSERT INTO outbox(delivery_id,address_key,session_id,world_seq,payload_hash,payload_json,critical,transaction_id,delivery_status)
    SELECT 'archive-'||i,address_key,session_id,world_seq,payload_hash,payload_json,critical,transaction_id,delivery_status FROM outbox,n WHERE delivery_id='delivery:past'`)
  db.exec("UPDATE outbox SET next_attempt_at_ms=100 WHERE delivery_id='delivery:a'")
  let now = 99
  const worker = new WorldOutbox(path, undefined, { now: () => now, claimTtlMs: 10 })
  onTestFinished(() => worker.close())
  const plan = plans(db)
  expect(worker.claimNext(address)?.deliveryId).toBe('delivery:c')
  expect(worker.claimNext(address)).toBeUndefined()
  expect(() => assertSettled(dir, address)).toThrow('必要投递')
  now = 100
  expect(worker.claimNext(address)?.deliveryId).toBe('delivery:a')
  now = 109
  expect(worker.claimNext(address)?.deliveryId).toBe('delivery:c')
  expect(worker.claimNext(address)).toBeUndefined()
  now = 110
  expect(worker.claimNext(address)?.deliveryId).toBe('delivery:a')
  db.exec("UPDATE outbox SET delivery_status='dead_letter' WHERE delivery_id='delivery:a'")
  expect(worker.claimNext(address)).toBeUndefined()
  db.exec("UPDATE outbox SET delivery_status='delivered' WHERE critical=1")
  expect(assertSettled(dir, address).headSeq).toBe(1)
  const claim = plan(/FROM outbox o\b/, key, now, now)
  expect.soft(claim).toContain('outbox_claimable')
  expect.soft(claim).toContain('outbox_session_active')
  expect(claim).toContain('outbox_unsettled_session')
  expect.soft(claim).not.toContain('TEMP B-TREE')
  expect.soft(plan(/UNION ALL SELECT 1 FROM outbox/, key, key, key, key, now)).toContain('outbox_unsettled_critical')
})
