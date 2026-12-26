import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { brandId, createErrorEnvelope, type FaultPoint, type WorldAddress } from '@perspectra/sdk/contracts'
import { ThrowingFaultInjector } from '@perspectra/testkit'
import { BranchQuarantineService } from './quarantine.ts'
import { SessionDeliveryAdapter } from './session-delivery.ts'
import {
  SessionOutboxWorker,
  WorldOutbox,
  type ClaimedOutboxDelivery,
  type SessionDeliveryPort,
} from './outbox-worker.ts'
import { WorldStore } from './world-store.ts'

const directories: string[] = []

function paths(name: string): { world: string; session: string } {
  const directory = mkdtempSync(join(tmpdir(), 'hcw-outbox-'))
  directories.push(directory)
  return { world: join(directory, `${name}-world.sqlite`), session: join(directory, `${name}-session.sqlite`) }
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function address(): WorldAddress {
  return {
    tenantId: brandId('tenant:outbox', 'TenantId'),
    worldId: brandId('world:outbox', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
}

async function seed(
  path: string,
  deliveries: readonly { id: string; session: string; critical: boolean }[],
  target: WorldAddress = address(),
): Promise<void> {
  const store = new WorldStore(path)
  store.createBranch(target)
  await store.commitRound({
    address: target,
    transactionId: brandId(`transaction:${deliveries.map(value => value.id).join(':')}`, 'TransactionId'),
    roundId: brandId('round:outbox', 'InteractionRoundId'),
    expectedHeadSeq: 0,
    expectedTick: 0,
    nextTick: 1,
    events: [{ eventType: 'fixture.event', eventVersion: 1, data: {} }],
    outbox: deliveries.map(value => ({
      deliveryId: brandId(value.id, 'DeliveryId'),
      sessionId: brandId(value.session, 'SessionId'),
      payload: { delivery: value.id },
      critical: value.critical,
    })),
    correlationId: 'seed-outbox',
  })
  store.close()
}

describe('SessionOutboxWorker', () => {
  it('claims, lists, retries, and completes deliveries only inside its Branch address', async () => {
    const path = paths('branch-scope')
    const other = { ...address(), branchId: brandId('branch:other', 'BranchId') }
    await seed(path.world, [{ id: 'delivery:main', session: 'session:shared', critical: true }])
    await seed(
      path.world,
      [
        { id: 'delivery:other', session: 'session:shared', critical: true },
        { id: 'delivery:other-local', session: 'session:local', critical: true },
      ],
      other,
    )
    const outbox = new WorldOutbox(path.world)
    const session = new SessionDeliveryAdapter(path.session)
    try {
      const failing: SessionDeliveryPort = {
        appendIfAbsent: async () => {
          throw new Error('main unavailable')
        },
      }
      const mainWorker = new SessionOutboxWorker(outbox, failing, address(), 1)
      await expect(mainWorker.runOnce('branch:main-failure')).resolves.toEqual({
        status: 'dead_letter',
        deliveryId: 'delivery:main',
      })
      expect(outbox.deadLetters(other)).toEqual([])
      // Only this Session must wait for its missing sequence. Another Session can still progress.
      const otherWorker = new SessionOutboxWorker(outbox, session, other)
      await expect(otherWorker.runOnce()).resolves.toEqual({ status: 'delivered', deliveryId: 'delivery:other-local' })
      expect(outbox.claimNext(other)).toBeUndefined()
      expect(outbox.deadLetters(address())).toMatchObject([{ deliveryId: 'delivery:main' }])
      expect(() => outbox.retryDeadLetter(other, brandId('delivery:main', 'DeliveryId'), 'wrong-branch')).toThrow(
        'for this branch',
      )
      outbox.retryDeadLetter(address(), brandId('delivery:main', 'DeliveryId'), 'retry')
      await expect(new SessionOutboxWorker(outbox, session, address()).runOnce()).resolves.toEqual({
        status: 'delivered',
        deliveryId: 'delivery:main',
      })
      const claimed = outbox.claimNext(other)!
      expect(claimed).toMatchObject({ address: other, deliveryId: 'delivery:other', sessionDeliverySeq: 2 })
      await session.appendIfAbsent({ ...claimed, observationEvent: claimed.payload, correlationId: 'other' })
      await outbox.recordDelivered(claimed)
      expect(session.cursor(brandId('session:shared', 'SessionId'))).toBe(2)
    } finally {
      session.close()
      outbox.close()
    }
  })

  it('delivers FIFO per Session, records receipts, and runs Sessions independently', async () => {
    const path = paths('fifo')
    await seed(path.world, [
      { id: 'delivery:01', session: 'session:a', critical: true },
      { id: 'delivery:02', session: 'session:a', critical: true },
      { id: 'delivery:03', session: 'session:b', critical: false },
    ])
    const outbox = new WorldOutbox(path.world)
    const session = new SessionDeliveryAdapter(path.session)
    const worker = new SessionOutboxWorker(outbox, session, address())
    await expect(worker.runOnce()).resolves.toEqual({ status: 'delivered', deliveryId: 'delivery:01' })
    await expect(worker.runOnce('second')).resolves.toEqual({ status: 'delivered', deliveryId: 'delivery:02' })
    await expect(worker.runOnce()).resolves.toEqual({ status: 'delivered', deliveryId: 'delivery:03' })
    await expect(worker.runOnce()).resolves.toEqual({ status: 'idle' })
    expect(session.cursor(brandId('session:a', 'SessionId'))).toBe(2)
    expect(session.cursor(brandId('session:b', 'SessionId'))).toBe(1)
    expect(outbox.hasReceipt(brandId('delivery:01', 'DeliveryId'))).toBe(true)
    expect(outbox.hasReceipt(brandId('missing', 'DeliveryId'))).toBe(false)
    session.close()
    outbox.close()
  })

  it.each(['audit', 'claim'] as const)(
    'checks a well-formed payload replacement before %s without advancing delivery',
    async operation => {
      const path = paths('payload-' + operation)
      await seed(path.world, [{ id: 'delivery:changed', session: 'session:changed', critical: true }])
      const outbox = new WorldOutbox(path.world)
      const store = new WorldStore(path.world)
      const db = new DatabaseSync(path.world)
      try {
        db.prepare('UPDATE outbox SET payload_json=?').run(JSON.stringify({ delivery: 'wrong' }))
        expect(() =>
          operation === 'audit' ? store.verifyBranchIntegrity(address()) : outbox.claimNext(address()),
        ).toThrow(/payload/i)
        expect(db.prepare('SELECT session_delivery_seq,delivery_status,attempt_count FROM outbox').get()).toMatchObject(
          { session_delivery_seq: null, delivery_status: 'pending', attempt_count: 0 },
        )
        expect(db.prepare('SELECT count(*) AS n FROM outbox_session_counters').get()?.n).toBe(0)
      } finally {
        db.close()
        store.close()
        outbox.close()
      }
    },
  )

  it('verifies Outbox payload and receipt authority for recovery', async () => {
    const path = paths('delivery-ledger')
    await seed(path.world, [{ id: 'delivery:ledger', session: 'session:ledger', critical: true }])
    const outbox = new WorldOutbox(path.world)
    expect(outbox.deliveryLedger(address(), 'ledger:pending')).toMatchObject([
      {
        deliveryId: 'delivery:ledger',
        sessionDeliverySeq: null,
        status: 'pending',
        receiptRecorded: false,
      },
    ])
    const delivery = outbox.claimNext(address()) as ClaimedOutboxDelivery
    expect(outbox.deliveryLedger(address(), 'ledger:inflight')).toMatchObject([
      {
        sessionDeliverySeq: 1,
        status: 'inflight',
        receiptRecorded: false,
      },
    ])
    await outbox.recordDelivered(delivery)
    expect(outbox.deliveryLedger(address(), 'ledger:delivered')).toMatchObject([
      {
        status: 'delivered',
        receiptRecorded: true,
      },
    ])
    const raw = new DatabaseSync(path.world)
    raw.prepare(`UPDATE outbox SET payload_json = '{"forged":true}' WHERE delivery_id = ?`).run(delivery.deliveryId)
    raw.close()
    expect(() => outbox.deliveryLedger(address(), 'ledger:payload-corrupt')).toThrow('payload or delivery receipt')
    outbox.close()

    const receiptPath = paths('delivery-ledger-receipt')
    await seed(receiptPath.world, [{ id: 'delivery:receipt', session: 'session:receipt', critical: true }])
    const receiptOutbox = new WorldOutbox(receiptPath.world)
    const receiptDelivery = receiptOutbox.claimNext(address()) as ClaimedOutboxDelivery
    await receiptOutbox.recordDelivered(receiptDelivery)
    const missingReceipt = new DatabaseSync(receiptPath.world)
    missingReceipt.prepare(`DELETE FROM outbox_delivery_receipts WHERE delivery_id = ?`).run(receiptDelivery.deliveryId)
    missingReceipt.close()
    expect(() => receiptOutbox.deliveryLedger(address(), 'ledger:missing-receipt')).toThrow('delivery receipt')
    receiptOutbox.close()

    const strayPath = paths('delivery-ledger-stray-receipt')
    await seed(strayPath.world, [{ id: 'delivery:stray', session: 'session:stray', critical: true }])
    const stray = new DatabaseSync(strayPath.world)
    stray.prepare(`UPDATE outbox SET session_delivery_seq = 1 WHERE delivery_id = 'delivery:stray'`).run()
    stray
      .prepare(
        `
      INSERT INTO outbox_delivery_receipts(delivery_id, session_id, session_delivery_seq, payload_hash)
      SELECT delivery_id, session_id, session_delivery_seq, payload_hash FROM outbox WHERE delivery_id = 'delivery:stray'
    `,
      )
      .run()
    stray.close()
    const strayOutbox = new WorldOutbox(strayPath.world)
    expect(() => strayOutbox.deliveryLedger(address(), 'ledger:stray-receipt')).toThrow('delivery receipt')
    strayOutbox.close()
  })

  it('blocks a Session behind a critical dead letter and resumes after explicit retry', async () => {
    const path = paths('dead-letter')
    await seed(path.world, [
      { id: 'delivery:critical', session: 'session:blocked', critical: true },
      { id: 'delivery:later', session: 'session:blocked', critical: true },
    ])
    const outbox = new WorldOutbox(path.world)
    const failing: SessionDeliveryPort = {
      appendIfAbsent: async () => {
        throw new Error('session offline')
      },
    }
    const worker = new SessionOutboxWorker(outbox, failing, address(), 1)
    await expect(worker.runOnce()).resolves.toEqual({ status: 'dead_letter', deliveryId: 'delivery:critical' })
    await expect(worker.runOnce()).resolves.toEqual({ status: 'idle' })
    expect(outbox.deadLetters(address())).toMatchObject([
      {
        deliveryId: 'delivery:critical',
        critical: true,
        attemptCount: 1,
        lastError: 'session offline',
        sessionDeliverySeq: 1,
      },
    ])
    expect(() => outbox.retryDeadLetter(address(), brandId('delivery:later', 'DeliveryId'), 'retry:missing')).toThrow(
      'not a dead letter',
    )
    outbox.retryDeadLetter(address(), brandId('delivery:critical', 'DeliveryId'), 'retry:critical')
    const session = new SessionDeliveryAdapter(path.session)
    const recovered = new SessionOutboxWorker(outbox, session, address(), 2)
    await expect(recovered.runOnce()).resolves.toMatchObject({ status: 'delivered', deliveryId: 'delivery:critical' })
    await expect(recovered.runOnce()).resolves.toMatchObject({ status: 'delivered', deliveryId: 'delivery:later' })
    expect(session.cursor(brandId('session:blocked', 'SessionId'))).toBe(2)
    session.close()
    outbox.close()
  })

  it('preserves Session sequence continuity behind a non-critical dead letter', async () => {
    const path = paths('non-critical-dead-letter')
    await seed(path.world, [
      { id: 'delivery:optional-first', session: 'session:optional', critical: false },
      { id: 'delivery:optional-later', session: 'session:optional', critical: false },
    ])
    const outbox = new WorldOutbox(path.world)
    const failing: SessionDeliveryPort = {
      appendIfAbsent: async () => {
        throw new Error('optional delivery unavailable')
      },
    }
    const worker = new SessionOutboxWorker(outbox, failing, address(), 1)
    await expect(worker.runOnce()).resolves.toEqual({
      status: 'dead_letter',
      deliveryId: 'delivery:optional-first',
    })
    await expect(worker.runOnce()).resolves.toEqual({ status: 'idle' })
    expect(outbox.deadLetters(address())).toMatchObject([
      {
        deliveryId: 'delivery:optional-first',
        critical: false,
        sessionDeliverySeq: 1,
      },
    ])

    const raw = new DatabaseSync(path.world)
    expect(
      raw
        .prepare(
          `
      SELECT delivery_status, attempt_count, session_delivery_seq FROM outbox WHERE delivery_id = ?
    `,
        )
        .get('delivery:optional-later'),
    ).toEqual({
      delivery_status: 'pending',
      attempt_count: 0,
      session_delivery_seq: null,
    })
    raw.close()

    outbox.retryDeadLetter(address(), brandId('delivery:optional-first', 'DeliveryId'), 'retry:optional')
    const session = new SessionDeliveryAdapter(path.session)
    const recovered = new SessionOutboxWorker(outbox, session, address(), 2)
    await expect(recovered.runOnce()).resolves.toMatchObject({
      status: 'delivered',
      deliveryId: 'delivery:optional-first',
    })
    await expect(recovered.runOnce()).resolves.toMatchObject({
      status: 'delivered',
      deliveryId: 'delivery:optional-later',
    })
    expect(session.cursor(brandId('session:optional', 'SessionId'))).toBe(2)
    session.close()
    outbox.close()
  })

  it('retries consumer commit ambiguity without duplicating a Session Observation', async () => {
    const path = paths('consumer-ambiguity')
    await seed(path.world, [{ id: 'delivery:ambiguous', session: 'session:ambiguous', critical: true }])
    let now = 1_000
    const outbox = new WorldOutbox(path.world, undefined, { now: () => now })
    const afterCommit = new SessionDeliveryAdapter(path.session, {
      hit(point: FaultPoint) {
        if (point === 'session-delivery.after-commit') throw new Error('caller lost COMMIT result')
      },
    })
    const first = new SessionOutboxWorker(outbox, afterCommit, address(), 2)
    await expect(first.runOnce()).resolves.toEqual({ status: 'retry_scheduled', deliveryId: 'delivery:ambiguous' })
    afterCommit.close()
    now = 2_000
    const recoveredSession = new SessionDeliveryAdapter(path.session)
    const recovered = new SessionOutboxWorker(outbox, recoveredSession, address(), 2)
    await expect(recovered.runOnce()).resolves.toEqual({ status: 'delivered', deliveryId: 'delivery:ambiguous' })
    expect(recoveredSession.cursor(brandId('session:ambiguous', 'SessionId'))).toBe(1)
    expect(recoveredSession.readEvent(brandId('session:ambiguous', 'SessionId'), 2)).toBeUndefined()
    recoveredSession.close()
    outbox.close()
  })

  it('persists the bounded retry schedule and enforces max attempts and max age', async () => {
    const path = paths('retry-schedule')
    await seed(path.world, [{ id: 'delivery:backoff', session: 'session:backoff', critical: false }])
    let now = 10_000
    const outbox = new WorldOutbox(path.world, undefined, {
      now: () => now,
      workerId: 'worker:backoff',
      createClaimToken: () => String(now),
    })
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      const claimed = outbox.claimNext(address()) as ClaimedOutboxDelivery
      expect(outbox.recordFailed(claimed, 'temporary', 12)).toBe('retry_scheduled')
      expect(outbox.claimNext(address())).toBeUndefined()
      now += delay - 1
      expect(outbox.claimNext(address())).toBeUndefined()
      now += 1
    }
    const final = outbox.claimNext(address()) as ClaimedOutboxDelivery
    expect(outbox.recordFailed(final, 'attempts exhausted', 8)).toBe('dead_letter')
    outbox.retryDeadLetter(address(), final.deliveryId, 'retry:manual-reset')
    const reset = outbox.claimNext(address()) as ClaimedOutboxDelivery
    expect(reset).toMatchObject({ attemptCount: 1, firstAttemptAtMs: now })
    expect(() => outbox.recordFailed(reset, 'invalid age', 12, 0)).toThrow(RangeError)
    expect(outbox.recordFailed(reset, 'age exhausted', 12, 500)).toBe('dead_letter')
    outbox.close()
  })

  it('atomically dead-letters Session divergence and quarantines the Branch', async () => {
    const path = paths('session-divergence')
    await seed(path.world, [{ id: 'delivery:authoritative', session: 'session:divergent', critical: true }])
    const session = new SessionDeliveryAdapter(path.session)
    await session.appendIfAbsent({
      sessionId: brandId('session:divergent', 'SessionId'),
      sessionDeliverySeq: 1,
      deliveryId: brandId('delivery:foreign', 'DeliveryId'),
      payloadHash: 'sha256:foreign',
      observationEvent: { foreign: true },
      correlationId: 'session:foreign',
    })
    const outbox = new WorldOutbox(path.world, undefined, {
      workerId: 'worker:divergence',
      now: () => 2_000,
      createClaimToken: () => 'divergence',
    })
    const worker = new SessionOutboxWorker(outbox, session, address())
    await expect(worker.runOnce('session:divergence')).rejects.toMatchObject({
      envelope: { errorCode: 'SESSION_DELIVERY_DIVERGED', category: 'integrity' },
    })
    expect(outbox.deadLetters(address())).toMatchObject([
      {
        deliveryId: 'delivery:authoritative',
        critical: true,
        lastError: 'the delivery sequence already contains different content',
      },
    ])
    expect(outbox.claimNext(address())).toBeUndefined()
    const quarantine = new BranchQuarantineService(path.world)
    expect(quarantine.explain(address())).toMatchObject({
      admissionState: 'draining',
      runtimePhase: 'quarantined',
      failures: [{ source: 'session-delivery', error: { errorCode: 'SESSION_DELIVERY_DIVERGED' } }],
    })
    quarantine.close()
    outbox.close()
    session.close()
  })

  it.each([
    ['quarantine.before-commit', 'inflight', 'active'],
    ['quarantine.after-commit', 'dead_letter', 'quarantined'],
  ] as const)('preserves atomic Outbox quarantine state at %s', async (point, deliveryStatus, runtimePhase) => {
    const path = paths(`outbox-quarantine-${point}`)
    await seed(path.world, [{ id: `delivery:${point}`, session: `session:${point}`, critical: true }])
    const outbox = new WorldOutbox(path.world, new ThrowingFaultInjector(point), {
      workerId: `worker:${point}`,
      now: () => 5_000,
      createClaimToken: () => point,
    })
    const delivery = outbox.claimNext(address()) as ClaimedOutboxDelivery
    const error = createErrorEnvelope({
      errorCode: 'SESSION_DELIVERY_DIVERGED',
      category: 'integrity',
      message: `failure ${point}`,
      retryable: false,
      correlationId: `fault:${point}`,
      address: address(),
    })
    expect(() => outbox.recordIntegrityFailure(delivery, error, 'fault:test')).toThrow(`simulated fault at ${point}`)
    const raw = new DatabaseSync(path.world, { readOnly: true })
    expect(
      (raw.prepare(`SELECT delivery_status FROM outbox`).get() as { delivery_status: string }).delivery_status,
    ).toBe(deliveryStatus)
    expect(
      (raw.prepare(`SELECT runtime_phase FROM branch_controls`).get() as { runtime_phase: string }).runtime_phase,
    ).toBe(runtimePhase)
    raw.close()
    outbox.close()
  })

  it('rolls back or preserves sender receipts at the exact COMMIT boundary', async () => {
    for (const [suffix, point, receiptAfter] of [
      ['before', 'outbox.before-receipt-commit', false],
      ['after', 'outbox.after-receipt-commit', true],
    ] as const) {
      const path = paths(`receipt-${suffix}`)
      const deliveryId = brandId(`delivery:${suffix}`, 'DeliveryId')
      await seed(path.world, [{ id: deliveryId, session: `session:${suffix}`, critical: true }])
      let now = 1_000
      const faulting = new WorldOutbox(
        path.world,
        {
          hit(hitPoint) {
            if (hitPoint === point) throw new Error(`fault ${suffix}`)
          },
        },
        { workerId: `worker:${suffix}`, claimTtlMs: 100, now: () => now },
      )
      const delivery = faulting.claimNext(address()) as ClaimedOutboxDelivery
      await expect(faulting.recordDelivered(delivery)).rejects.toThrow(`fault ${suffix}`)
      expect(faulting.hasReceipt(deliveryId)).toBe(receiptAfter)
      faulting.close()
      now = delivery.claimExpiresAtMs
      const recovered = new WorldOutbox(path.world, undefined, {
        workerId: `worker:${suffix}:recovered`,
        now: () => now,
      })
      expect(recovered.claimNext(address()) === undefined).toBe(receiptAfter)
      recovered.close()
    }
  })

  it('validates sender state and records retryable unknown failures', async () => {
    const path = paths('validation')
    await seed(path.world, [{ id: 'delivery:validation', session: 'session:validation', critical: false }])
    let now = 1_000
    const outbox = new WorldOutbox(path.world, undefined, { now: () => now })
    const delivery = outbox.claimNext(address()) as ClaimedOutboxDelivery
    expect(() => outbox.recordFailed(delivery, 'bad', 0)).toThrow(RangeError)
    await expect(outbox.recordDelivered({ ...delivery, payloadHash: 'sha256:mismatch' })).rejects.toThrow(
      'does not match',
    )
    expect(outbox.recordFailed(delivery, 'retry after mismatch', 2)).toBe('retry_scheduled')
    now = 2_000
    const unknownFailure: SessionDeliveryPort = { appendIfAbsent: async () => Promise.reject('not-an-error') }
    const worker = new SessionOutboxWorker(outbox, unknownFailure, address(), 1)
    await expect(worker.runOnce()).resolves.toEqual({ status: 'dead_letter', deliveryId: 'delivery:validation' })
    expect(outbox.deadLetters(address())).toMatchObject([
      { critical: false, lastError: 'unknown Session delivery failure' },
    ])
    outbox.close()

    const corruptPath = paths('corrupt-payload')
    await seed(corruptPath.world, [{ id: 'delivery:corrupt', session: 'session:corrupt', critical: true }])
    const raw = new DatabaseSync(corruptPath.world)
    raw.prepare(`UPDATE outbox SET payload_json = 'not-json' WHERE delivery_id = 'delivery:corrupt'`).run()
    raw.close()
    const corrupted = new WorldOutbox(corruptPath.world)
    expect(() => corrupted.claimNext(address())).toThrow(SyntaxError)
    corrupted.close()
  })

  it('leases claims and rejects stale worker completion or failure writes', async () => {
    const path = paths('claim-lease')
    await seed(path.world, [{ id: 'delivery:leased', session: 'session:leased', critical: true }])
    let now = 1_000
    let token = 0
    const options = (workerId: string) => ({
      workerId,
      claimTtlMs: 100,
      now: () => now,
      createClaimToken: () => `${workerId}:${(token += 1)}`,
    })
    const firstWorker = new WorldOutbox(path.world, undefined, options('worker:first'))
    const secondWorker = new WorldOutbox(path.world, undefined, options('worker:second'))
    const firstClaim = firstWorker.claimNext(address()) as ClaimedOutboxDelivery
    expect(firstClaim).toMatchObject({ claimOwnerId: 'worker:first', claimExpiresAtMs: 1_100, attemptCount: 1 })
    expect(secondWorker.claimNext(address())).toBeUndefined()

    now = firstClaim.claimExpiresAtMs
    const replacement = secondWorker.claimNext(address()) as ClaimedOutboxDelivery
    expect(replacement).toMatchObject({ claimOwnerId: 'worker:second', attemptCount: 2 })
    expect(replacement.claimToken).not.toBe(firstClaim.claimToken)
    await secondWorker.recordDelivered(replacement)
    expect(() => firstWorker.recordFailed(firstClaim, 'late failure', 1)).toThrow('stale')
    expect(() =>
      firstWorker.recordIntegrityFailure(
        firstClaim,
        createErrorEnvelope({
          errorCode: 'SESSION_DELIVERY_DIVERGED',
          category: 'integrity',
          message: 'late integrity result',
          retryable: false,
          correlationId: 'outbox:late-integrity',
          address: address(),
        }),
        'session-delivery',
      ),
    ).toThrow('stale')
    await expect(firstWorker.recordDelivered(firstClaim)).rejects.toThrow('stale')
    expect(secondWorker.hasReceipt(replacement.deliveryId)).toBe(true)
    firstWorker.close()
    secondWorker.close()

    expect(() => new WorldOutbox(path.world, undefined, { workerId: '' })).toThrow(TypeError)
    expect(() => new WorldOutbox(path.world, undefined, { claimTtlMs: 0 })).toThrow(RangeError)
  })
})
