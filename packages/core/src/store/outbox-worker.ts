import { randomUUID } from 'node:crypto'
import { localProcessExited } from './local-process.ts'
import { readOutboxPayload } from './outbox-payload.ts'
import type { DatabaseSync } from 'node:sqlite'
import {
  assertProtocolString,
  failWorld,
  WorldError,
  type AppendDeliveryRequest,
  type AppendDeliveryResult,
  type DeliveryId,
  type ErrorEnvelope,
  type FaultInjector,
  type SessionId,
  type WorldAddress,
  type WorldHash,
  type WorldJsonObject,
  type WorldJsonValue,
  worldAddressKey,
} from '@perspectra/sdk/contracts'
import { applyBranchQuarantine, type QuarantineResult } from './quarantine.ts'
import type { SessionDeliveryAdapter } from './session-delivery.ts'
import { openWorldDatabase } from './world-schema.ts'
import { parseWorldJson, rollbackAndThrow, worldJsonText } from './sqlite.ts'

export interface ClaimedOutboxDelivery {
  readonly address: WorldAddress
  readonly deliveryId: DeliveryId
  readonly sessionId: SessionId
  readonly sessionDeliverySeq: number
  readonly payloadHash: WorldHash
  readonly payload: WorldJsonValue
  readonly critical: boolean
  readonly attemptCount: number
  readonly firstAttemptAtMs: number
  readonly claimOwnerId: string
  readonly claimToken: string
  readonly claimExpiresAtMs: number
}

export interface DeadLetterRecord
  extends Omit<ClaimedOutboxDelivery, 'claimOwnerId' | 'claimToken' | 'claimExpiresAtMs'> {
  readonly lastError: string
}

export interface WorldDeliveryLedgerRecord extends WorldJsonObject {
  readonly deliveryId: DeliveryId
  readonly sessionId: SessionId
  readonly sessionDeliverySeq: number | null
  readonly payloadHash: WorldHash
  readonly status: 'pending' | 'inflight' | 'delivered' | 'dead_letter'
  readonly receiptRecorded: boolean
}

export interface WorldOutboxOptions {
  readonly workerId?: string
  readonly claimTtlMs?: number
  readonly now?: () => number
  readonly createClaimToken?: () => string
}

export interface SessionDeliveryPort {
  appendIfAbsent(request: AppendDeliveryRequest): Promise<AppendDeliveryResult>
}

/** Sender-side durable Outbox state and Receipt owner. */
export class WorldOutbox {
  readonly #db: DatabaseSync
  readonly #workerId: string
  readonly #claimTtlMs: number
  readonly #now: () => number
  readonly #createClaimToken: () => string

  constructor(
    path: string,
    private readonly faultInjector?: FaultInjector,
    options: WorldOutboxOptions = {},
  ) {
    this.#workerId = options.workerId ?? `outbox-worker:local-v1:${process.pid}:${randomUUID()}`
    this.#claimTtlMs = options.claimTtlMs ?? 30_000
    this.#now = options.now ?? Date.now
    this.#createClaimToken = options.createClaimToken ?? randomUUID
    assertProtocolString(this.#workerId, 'workerId')
    if (!Number.isSafeInteger(this.#claimTtlMs) || this.#claimTtlMs <= 0) {
      throw new RangeError('claimTtlMs must be a positive safe integer')
    }
    this.#db = openWorldDatabase(path)
    // Evaluate only unexpired in-flight candidates of the default local worker. Custom owners keep their TTL.
    const local = options.workerId === undefined
    this.#db.function('outbox_worker_exited', { directOnly: true }, owner => {
      if (!local || typeof owner !== 'string') return 0
      const match = /^outbox-worker:local-v1:([1-9]\d*):[0-9a-f-]{36}$/.exec(owner)
      return localProcessExited(match?.[1]) ? 1 : 0
    })
  }

  claimNext(address: WorldAddress): ClaimedOutboxDelivery | undefined {
    const now = this.#now()
    const addressKey = worldAddressKey(address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.#db
        .prepare(
          `
        SELECT o.delivery_id, o.session_id, o.payload_hash, o.payload_json, o.critical,
          o.attempt_count, o.session_delivery_seq, o.first_attempt_at_ms, o.claim_token
        FROM outbox o
        WHERE o.address_key = ? AND o.delivery_status IN ('pending', 'inflight')
          AND ((o.delivery_status = 'pending' AND o.next_attempt_at_ms <= ?)
          OR (o.delivery_status = 'inflight' AND (o.claim_token IS NULL OR o.claim_expires_at_ms <= ? OR outbox_worker_exited(o.claim_owner_id))))
          AND NOT EXISTS (
            SELECT 1 FROM outbox earlier
            WHERE earlier.address_key = o.address_key AND earlier.session_id = o.session_id
              AND (earlier.world_seq, earlier.delivery_id) < (o.world_seq, o.delivery_id)
              AND earlier.delivery_status IN ('pending', 'inflight', 'dead_letter')
          )
          AND NOT EXISTS (
            SELECT 1 FROM outbox assigned
            WHERE assigned.session_id = o.session_id
              AND assigned.session_delivery_seq IS NOT NULL
              AND assigned.delivery_status IN ('pending', 'inflight', 'dead_letter')
              AND (o.session_delivery_seq IS NULL OR assigned.session_delivery_seq < o.session_delivery_seq)
          )
        ORDER BY o.world_seq, o.delivery_id LIMIT 1
      `,
        )
        .get(addressKey, now, now) as
        | {
            delivery_id: DeliveryId
            session_id: SessionId
            payload_hash: WorldHash
            payload_json: string
            critical: number
            attempt_count: number
            session_delivery_seq: number | null
            first_attempt_at_ms: number | null
            claim_token: string | null
          }
        | undefined
      if (row === undefined) {
        this.#db.exec('COMMIT')
        return undefined
      }
      const payload = readOutboxPayload(row, address, 'outbox-claim:' + row.delivery_id)
      let sequence = row.session_delivery_seq
      if (sequence === null) {
        this.#db
          .prepare(
            `
          INSERT INTO outbox_session_counters(session_id, next_delivery_seq) VALUES (?, 1)
          ON CONFLICT(session_id) DO NOTHING
        `,
          )
          .run(row.session_id)
        const counter = this.#db
          .prepare(
            `
          SELECT next_delivery_seq FROM outbox_session_counters WHERE session_id = ?
        `,
          )
          .get(row.session_id) as { next_delivery_seq: number }
        sequence = counter.next_delivery_seq
        this.#db
          .prepare(`UPDATE outbox_session_counters SET next_delivery_seq = ? WHERE session_id = ?`)
          .run(sequence + 1, row.session_id)
      }
      const attemptCount = row.attempt_count + 1
      const firstAttemptAtMs = row.first_attempt_at_ms ?? now
      const claimToken = `outbox-claim:${this.#createClaimToken()}`
      const claimExpiresAtMs = now + this.#claimTtlMs
      // The IMMEDIATE transaction selected an eligible row. Replace the exact previous claim only.
      const updated = this.#db
        .prepare(
          `
        UPDATE outbox SET delivery_status = 'inflight', attempt_count = ?, first_attempt_at_ms = ?,
          session_delivery_seq = ?, last_error = NULL,
          claim_owner_id = ?, claim_token = ?, claim_expires_at_ms = ?
        WHERE address_key = ? AND delivery_id = ? AND ((delivery_status = 'pending' AND next_attempt_at_ms <= ?)
          OR (delivery_status = 'inflight' AND claim_token IS ?))
      `,
        )
        .run(
          attemptCount,
          firstAttemptAtMs,
          sequence,
          this.#workerId,
          claimToken,
          claimExpiresAtMs,
          addressKey,
          row.delivery_id,
          now,
          row.claim_token,
        )
      if (updated.changes !== 1) throw new Error('Outbox claim changed before it could be replaced')
      this.#db.exec('COMMIT')
      return {
        address,
        deliveryId: row.delivery_id,
        sessionId: row.session_id,
        sessionDeliverySeq: sequence,
        payloadHash: row.payload_hash,
        payload,
        critical: row.critical === 1,
        attemptCount,
        firstAttemptAtMs,
        claimOwnerId: this.#workerId,
        claimToken,
        claimExpiresAtMs,
      }
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  async recordDelivered(delivery: ClaimedOutboxDelivery): Promise<void> {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.#db
        .prepare(
          `
        UPDATE outbox SET delivery_status = 'delivered', last_error = NULL, next_attempt_at_ms = 0,
          claim_owner_id = NULL, claim_token = NULL, claim_expires_at_ms = NULL
        WHERE address_key = ? AND delivery_id = ? AND session_id = ? AND session_delivery_seq = ? AND payload_hash = ?
          AND delivery_status = 'inflight' AND attempt_count = ? AND claim_owner_id = ? AND claim_token = ?
      `,
        )
        .run(
          worldAddressKey(delivery.address),
          delivery.deliveryId,
          delivery.sessionId,
          delivery.sessionDeliverySeq,
          delivery.payloadHash,
          delivery.attemptCount,
          delivery.claimOwnerId,
          delivery.claimToken,
        )
      if (result.changes !== 1) throw new Error('Outbox delivery claim is stale or does not match the claimed item')
      this.#db
        .prepare(
          `
        INSERT INTO outbox_delivery_receipts(delivery_id, session_id, session_delivery_seq, payload_hash)
        VALUES (?, ?, ?, ?)
      `,
        )
        .run(delivery.deliveryId, delivery.sessionId, delivery.sessionDeliverySeq, delivery.payloadHash)
      this.faultInjector?.hit('outbox.before-receipt-commit')
      this.#db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
    this.faultInjector?.hit('outbox.after-receipt-commit')
  }

  recordFailed(
    delivery: ClaimedOutboxDelivery,
    message: string,
    maxAttempts: number,
    maxAgeMs = 600_000,
  ): 'retry_scheduled' | 'dead_letter' {
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0)
      throw new RangeError('maxAttempts must be a positive safe integer')
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0)
      throw new RangeError('maxAgeMs must be a positive safe integer')
    const now = this.#now()
    const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const
    const retryDelayMs = delays[Math.min(delivery.attemptCount - 1, delays.length - 1)]!
    const exhausted =
      delivery.attemptCount >= maxAttempts ||
      now >= delivery.firstAttemptAtMs + maxAgeMs ||
      now + retryDelayMs > delivery.firstAttemptAtMs + maxAgeMs
    const status = exhausted ? 'dead_letter' : 'pending'
    const nextAttemptAtMs = status === 'pending' ? now + retryDelayMs : 0
    const addressKey = worldAddressKey(delivery.address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.#db
        .prepare(
          `
        UPDATE outbox SET delivery_status = ?, last_error = ?, next_attempt_at_ms = ?,
          claim_owner_id = NULL, claim_token = NULL, claim_expires_at_ms = NULL
        WHERE address_key = ? AND delivery_id = ? AND delivery_status = 'inflight' AND attempt_count = ?
          AND claim_owner_id = ? AND claim_token = ?
      `,
        )
        .run(
          status,
          message,
          nextAttemptAtMs,
          addressKey,
          delivery.deliveryId,
          delivery.attemptCount,
          delivery.claimOwnerId,
          delivery.claimToken,
        )
      if (result.changes !== 1) throw new Error('Outbox delivery claim is stale')
      if (status === 'dead_letter') {
        this.#db
          .prepare(
            `
          INSERT INTO branch_audit_events(address_key, operation, correlation_id, details_json, operational_time_ms)
          VALUES (?, 'outbox.dead-lettered', ?, ?, ?)
        `,
          )
          .run(
            addressKey,
            `outbox:${delivery.deliveryId}`,
            worldJsonText({
              deliveryId: delivery.deliveryId,
              sessionId: delivery.sessionId,
              attemptCount: delivery.attemptCount,
              message,
            }),
            now,
          )
      }
      this.#db.exec('COMMIT')
      return status === 'dead_letter' ? 'dead_letter' : 'retry_scheduled'
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  recordIntegrityFailure(delivery: ClaimedOutboxDelivery, error: ErrorEnvelope, source: string): QuarantineResult {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.#db
        .prepare(
          `
        UPDATE outbox SET delivery_status = 'dead_letter', last_error = ?, next_attempt_at_ms = 0,
          claim_owner_id = NULL, claim_token = NULL, claim_expires_at_ms = NULL
        WHERE address_key = ? AND delivery_id = ? AND delivery_status = 'inflight' AND attempt_count = ?
          AND claim_owner_id = ? AND claim_token = ?
      `,
        )
        .run(
          error.message,
          worldAddressKey(delivery.address),
          delivery.deliveryId,
          delivery.attemptCount,
          delivery.claimOwnerId,
          delivery.claimToken,
        )
      if (result.changes !== 1) throw new Error('Outbox delivery claim is stale')
      const quarantine = applyBranchQuarantine(this.#db, { address: delivery.address, error, source }, this.#now())
      this.faultInjector?.hit('quarantine.before-commit')
      this.#db.exec('COMMIT')
      this.faultInjector?.hit('quarantine.after-commit')
      return quarantine
    } catch (caught: unknown) {
      rollbackAndThrow(this.#db, caught)
    }
  }

  deadLetters(address: WorldAddress): DeadLetterRecord[] {
    const rows = this.#db
      .prepare(
        `
      SELECT delivery_id, session_id, session_delivery_seq, payload_hash, payload_json, critical, attempt_count,
        first_attempt_at_ms, last_error
      FROM outbox WHERE address_key = ? AND delivery_status = 'dead_letter' ORDER BY world_seq, delivery_id
    `,
      )
      .all(worldAddressKey(address)) as Array<{
      delivery_id: DeliveryId
      session_id: SessionId
      session_delivery_seq: number
      payload_hash: WorldHash
      payload_json: string
      critical: number
      attempt_count: number
      first_attempt_at_ms: number
      last_error: string
    }>
    return rows.map(row => ({
      address,
      deliveryId: row.delivery_id,
      sessionId: row.session_id,
      sessionDeliverySeq: row.session_delivery_seq,
      payloadHash: row.payload_hash,
      payload: parseWorldJson(row.payload_json),
      critical: row.critical === 1,
      attemptCount: row.attempt_count,
      firstAttemptAtMs: row.first_attempt_at_ms,
      lastError: row.last_error,
    }))
  }

  /** Sequence numbers belong to a Session, not a branch. Check all its producers at mount and recovery. */
  verifySession(
    address: WorldAddress,
    correlationId: string,
    session: SessionDeliveryAdapter,
    playerSessions: readonly SessionId[],
  ) {
    const report = session.verifyIntegrity(address, correlationId)
    const sessions = new Set(playerSessions)
    const local = this.#db
      .prepare('SELECT DISTINCT session_id FROM outbox WHERE address_key = ?')
      .all(worldAddressKey(address)) as { session_id: SessionId }[]
    for (const row of local) sessions.add(row.session_id)
    const bindings = new Map(session.deliveryBindings().map(binding => [binding.deliveryId, binding]))
    const assigned = new Map<SessionId, number>()
    const divergent = (message: string) =>
      failWorld({
        errorCode: 'SESSION_DELIVERY_DIVERGED',
        category: 'integrity',
        message,
        retryable: false,
        correlationId,
        address,
      })
    const ids = JSON.stringify([...sessions])
    for (const delivery of this.#readLedger(address, correlationId, ids)) {
      const { deliveryId, sessionId, sessionDeliverySeq: seq } = delivery
      if (seq !== null) {
        if (seq !== (assigned.get(sessionId) ?? 0) + 1) divergent('World Outbox Session sequence is divergent')
        assigned.set(sessionId, seq)
      } else if (delivery.status !== 'pending') divergent('World Outbox delivery has no assigned sequence')
      const binding = bindings.get(deliveryId)
      // A committed receiver row may precede acknowledgement on the World side.
      if (
        binding
          ? binding.sessionId !== sessionId ||
            binding.sessionDeliverySeq !== seq ||
            binding.payloadHash !== delivery.payloadHash
          : delivery.status === 'delivered'
      )
        divergent('World Outbox and Session delivery bindings are divergent')
      bindings.delete(deliveryId)
    }
    for (const row of bindings.values())
      if (sessions.has(row.sessionId))
        divergent('Session contains a delivery that is absent from the restored World Outbox')
    const counters = this.#db
      .prepare(
        'SELECT session_id,next_delivery_seq FROM outbox_session_counters WHERE session_id IN (SELECT value FROM json_each(?))',
      )
      .all(ids) as { session_id: SessionId; next_delivery_seq: number }[]
    for (const row of counters) {
      if (row.next_delivery_seq !== (assigned.get(row.session_id) ?? 0) + 1)
        divergent('World Outbox Session counter is divergent')
      assigned.delete(row.session_id)
    }
    if (assigned.size) divergent('World Outbox Session counter is missing')
    return report
  }

  deliveryLedger(address: WorldAddress, correlationId: string): WorldDeliveryLedgerRecord[] {
    return this.#readLedger(address, correlationId)
  }

  #readLedger(address: WorldAddress, correlationId: string, sessionIds?: string): WorldDeliveryLedgerRecord[] {
    const scope =
      sessionIds === undefined
        ? 'o.address_key = ? ORDER BY o.world_seq, o.delivery_id'
        : 'o.session_id IN (SELECT value FROM json_each(?)) ORDER BY o.session_id, o.session_delivery_seq'
    const rows = this.#db
      .prepare(
        `
      SELECT o.delivery_id, o.session_id, o.session_delivery_seq, o.payload_hash, o.payload_json, o.delivery_status,
        r.delivery_id AS receipt_delivery_id, r.session_id AS receipt_session_id,
        r.session_delivery_seq AS receipt_delivery_seq, r.payload_hash AS receipt_payload_hash
      FROM outbox o LEFT JOIN outbox_delivery_receipts r ON r.delivery_id = o.delivery_id
      WHERE ${scope}
    `,
      )
      .all(sessionIds ?? worldAddressKey(address)) as Array<{
      delivery_id: DeliveryId
      session_id: SessionId
      session_delivery_seq: number | null
      payload_hash: WorldHash
      payload_json: string
      delivery_status: 'pending' | 'inflight' | 'delivered' | 'dead_letter'
      receipt_delivery_id: DeliveryId | null
      receipt_session_id: SessionId | null
      receipt_delivery_seq: number | null
      receipt_payload_hash: WorldHash | null
    }>
    return rows.map(row => {
      readOutboxPayload(row, address, correlationId)
      const receiptRecorded = row.receipt_delivery_id !== null
      const receiptMatches =
        row.receipt_delivery_id === row.delivery_id &&
        row.receipt_session_id === row.session_id &&
        row.receipt_delivery_seq === row.session_delivery_seq &&
        row.receipt_payload_hash === row.payload_hash
      if (row.delivery_status === 'delivered' ? !receiptMatches : receiptRecorded) {
        failWorld({
          errorCode: 'BUNDLE_HASH_MISMATCH',
          category: 'integrity',
          message: 'World Outbox payload or delivery receipt is divergent',
          retryable: false,
          correlationId,
          address,
        })
      }
      return {
        deliveryId: row.delivery_id,
        sessionId: row.session_id,
        sessionDeliverySeq: row.session_delivery_seq,
        payloadHash: row.payload_hash,
        status: row.delivery_status,
        receiptRecorded,
      }
    })
  }

  retryDeadLetter(address: WorldAddress, deliveryId: DeliveryId, correlationId: string): void {
    const addressKey = worldAddressKey(address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.#db
        .prepare(
          `
        UPDATE outbox SET delivery_status = 'pending', attempt_count = 0, first_attempt_at_ms = NULL,
          next_attempt_at_ms = 0, last_error = NULL,
          claim_owner_id = NULL, claim_token = NULL, claim_expires_at_ms = NULL
        WHERE address_key = ? AND delivery_id = ? AND delivery_status = 'dead_letter'
      `,
        )
        .run(addressKey, deliveryId)
      if (result.changes !== 1) throw new Error('Outbox item is not a dead letter for this branch')
      this.#db
        .prepare(
          `
        INSERT INTO branch_audit_events(address_key, operation, correlation_id, details_json, operational_time_ms)
        VALUES (?, 'outbox.dead-letter.retried', ?, ?, ?)
      `,
        )
        .run(addressKey, correlationId, worldJsonText({ deliveryId }), this.#now())
      this.#db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  hasReceipt(deliveryId: DeliveryId): boolean {
    return (
      this.#db.prepare(`SELECT 1 AS present FROM outbox_delivery_receipts WHERE delivery_id = ?`).get(deliveryId) !==
      undefined
    )
  }

  close(): void {
    this.#db.close()
  }
}

export type OutboxWorkerResult =
  | { readonly status: 'idle' }
  | { readonly status: 'delivered'; readonly deliveryId: DeliveryId }
  | { readonly status: 'retry_scheduled' | 'dead_letter'; readonly deliveryId: DeliveryId }

/** One-step worker; the host controls scheduling and parallelism across Sessions. */
export class SessionOutboxWorker {
  constructor(
    private readonly outbox: WorldOutbox,
    private readonly session: SessionDeliveryPort,
    private readonly address: WorldAddress,
    private readonly maxAttempts = 12,
    private readonly maxAgeMs = 600_000,
  ) {}

  async runOnce(correlationId = 'outbox-worker'): Promise<OutboxWorkerResult> {
    const delivery = this.outbox.claimNext(this.address)
    if (delivery === undefined) return { status: 'idle' }
    try {
      await this.session.appendIfAbsent({
        sessionId: delivery.sessionId,
        sessionDeliverySeq: delivery.sessionDeliverySeq,
        deliveryId: delivery.deliveryId,
        payloadHash: delivery.payloadHash,
        observationEvent: delivery.payload,
        correlationId,
      })
    } catch (error: unknown) {
      if (error instanceof WorldError && error.envelope.category === 'integrity') {
        this.outbox.recordIntegrityFailure(delivery, error.envelope, 'session-delivery')
        throw error
      }
      const message = error instanceof Error ? error.message : 'unknown Session delivery failure'
      const status = this.outbox.recordFailed(delivery, message, this.maxAttempts, this.maxAgeMs)
      return { status, deliveryId: delivery.deliveryId }
    }
    await this.outbox.recordDelivered(delivery)
    return { status: 'delivered', deliveryId: delivery.deliveryId }
  }
}
