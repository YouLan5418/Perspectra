import type { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import {
  assertProtocolString,
  deterministicId,
  failWorld,
  hashWorldJson,
  worldAddressKey,
  type WorldAddress,
  type WorldHash,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { openWorldDatabase } from './world-schema.ts'
import { rollbackAndThrow, worldJsonText } from './sqlite.ts'
import { jsonColumn, jsonText, sameJson } from './sqlite-json.ts'
import type { WriterLease } from './writer-lease.ts'
import { eventReadScope } from './event-read-scope.ts'

export const PLAYER_INPUT_TRANSITIONS = {
  received: ['prepared', 'validated', 'clarification_required', 'cancelled', 'failed'],
  prepared: ['dispatch_started', 'clarification_required', 'cancelled', 'failed'],
  dispatch_started: [
    'response_received',
    'timed_out',
    'timed_out_ambiguous',
    'invalid_response',
    'cancelled',
    'failed',
  ],
  response_received: [
    'validated',
    'clarification_required',
    'invalid_response',
    'timed_out_ambiguous',
    'cancelled',
    'failed',
  ],
  validated: ['round_enqueued', 'failed'],
  round_enqueued: ['completed', 'failed'],
  completed: [],
  clarification_required: [],
  invalid_response: [],
  timed_out: [],
  timed_out_ambiguous: [],
  cancelled: [],
  failed: [],
} as const
export type PlayerInputStatus = keyof typeof PLAYER_INPUT_TRANSITIONS
export interface PlayerInputJob extends WorldJsonObject {
  readonly version: 'player-input-job/v1'
  readonly inputId: string
  readonly address: WorldAddress
  readonly inputSeq: number
  readonly idempotencyKey: string
  readonly principalId: string
  readonly input: WorldJsonValue
  readonly inputHash: WorldHash
  /** Exact World authority accepted before interpretation; retries never move this prefix. */
  readonly acceptedManifestHash: WorldHash
  readonly acceptedHeadSeq: number
  readonly acceptedHeadHash: WorldHash | 'genesis'
  readonly status: PlayerInputStatus
  /** Append-only state evidence; original input is never overwritten. */
  readonly records: WorldJsonObject
}
export interface PlayerInputRow {
  readonly address_key: string
  readonly input_seq: number
  readonly idempotency_key: string
  readonly input_hash: WorldHash
  readonly status: PlayerInputStatus
  readonly job_json: string
  readonly state_hash: WorldHash
}

export function readPlayerInputRow(row: PlayerInputRow): PlayerInputJob {
  const job = JSON.parse(row.job_json) as PlayerInputJob
  // Hashing the complete state also validates World JSON before any field is used.
  const stateHash = hashWorldJson('player-input-state/v1', job)
  if (
    job.version !== 'player-input-job/v1' ||
    worldAddressKey(job.address) !== row.address_key ||
    job.inputSeq !== row.input_seq ||
    job.idempotencyKey !== row.idempotency_key ||
    job.status !== row.status ||
    !Object.hasOwn(PLAYER_INPUT_TRANSITIONS, job.status) ||
    stateHash !== row.state_hash ||
    hashWorldJson('player-input/v1', { principalId: job.principalId, input: job.input }) !== row.input_hash ||
    job.inputHash !== row.input_hash ||
    !/^sha256:[0-9a-f]{64}$/u.test(job.acceptedManifestHash) ||
    !Number.isSafeInteger(job.acceptedHeadSeq) ||
    job.acceptedHeadSeq < 1 ||
    (job.acceptedHeadHash !== 'genesis' && !/^sha256:[0-9a-f]{64}$/u.test(job.acceptedHeadHash)) ||
    job.inputId !==
      deterministicId('player-input', { address: job.address, inputSeq: job.inputSeq, inputHash: job.inputHash })
  ) {
    failWorld({
      errorCode: 'BUNDLE_HASH_MISMATCH',
      category: 'integrity',
      retryable: false,
      message: 'player input authority is inconsistent',
      correlationId: 'player-input:read',
    })
  }
  return job
}

export interface ScannedInputRow extends Omit<PlayerInputRow, 'job_json'> {
  readonly job_json: string | Uint8Array
  readonly claim_owner_id: string | null
  readonly claim_fencing_token: number | null
}

/** Each transaction reads the entire FIFO, including rows after the first pending input.
 * Only identical, already verified terminal rows can avoid decoding again. */
export function scanPlayerInputs(db: DatabaseSync, file: string, key: string) {
  const rows = db
    .prepare(
      `
      SELECT address_key, input_seq, idempotency_key, input_hash, status, ${jsonColumn(db, 'job_json')},
             state_hash, claim_owner_id, claim_fencing_token
      FROM player_input_jobs WHERE address_key = ? ORDER BY input_seq`,
    )
    .all(key) as unknown as ScannedInputRow[]
  const scope = file === ':memory:' ? undefined : eventReadScope.getStore()
  const verified = scope?.active ? scope.terminalInputs : undefined
  let first: PlayerInputJob | undefined
  let pending = 0
  for (const row of rows) {
    const prior = verified?.get(row.input_seq)
    if (prior && prior.file === file) {
      const old = prior.row
      if (
        old.address_key === row.address_key &&
        old.idempotency_key === row.idempotency_key &&
        old.input_hash === row.input_hash &&
        old.status === row.status &&
        old.state_hash === row.state_hash &&
        old.claim_owner_id === row.claim_owner_id &&
        old.claim_fencing_token === row.claim_fencing_token &&
        sameJson(old.job_json, row.job_json)
      )
        continue
    }
    const job = readPlayerInputRow({ ...row, job_json: jsonText(row.job_json) })
    if (PLAYER_INPUT_TRANSITIONS[job.status].length) {
      first ??= job
      pending++
    } else if (scope && verified && !prior && verified.size < 2048) {
      // Count byte payloads and allow two bytes per retained JS code unit. Never cache parsed jobs.
      const bytes =
        (typeof row.job_json === 'string' ? row.job_json.length * 2 : row.job_json.byteLength) +
        2 *
          (row.idempotency_key.length +
            row.address_key.length +
            (row.claim_owner_id?.length ?? 0) +
            row.input_hash.length +
            row.state_hash.length +
            row.status.length)
      if (bytes <= scope.remainingInputBytes) {
        scope.remainingInputBytes -= bytes
        verified.set(row.input_seq, { file, row: Object.freeze(row) })
      }
    }
  }
  return { first, pending, lastSeq: rows.at(-1)?.input_seq ?? 0 }
}

/** World-authoritative input FIFO. Network calls never run inside its transactions. */
export class PlayerInputJobs {
  readonly #db: DatabaseSync
  readonly #file: string
  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.#db = openWorldDatabase(path)
    this.#file = path === ':memory:' ? path : resolve(path)
  }
  close(): void {
    this.#db.close()
  }

  read(address: WorldAddress, idempotencyKey: string): PlayerInputJob | undefined {
    const row = this.#db
      .prepare('SELECT * FROM player_input_jobs WHERE address_key = ? AND idempotency_key = ?')
      .get(worldAddressKey(address), idempotencyKey) as PlayerInputRow | undefined
    return row === undefined ? undefined : readPlayerInputRow(row)
  }

  receive(
    address: WorldAddress,
    principalId: string,
    idempotencyKey: string,
    input: WorldJsonValue,
    queueLimit: number,
  ): PlayerInputJob {
    assertProtocolString(principalId, 'principalId')
    assertProtocolString(idempotencyKey, 'idempotencyKey')
    if (!Number.isSafeInteger(queueLimit) || queueLimit < 1) throw new TypeError('input queueLimit must be positive')
    const key = worldAddressKey(address)
    const inputHash = hashWorldJson('player-input/v1', { principalId, input })
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const old = this.read(address, idempotencyKey)
      if (old !== undefined) {
        if (old.inputHash !== inputHash)
          this.#fail('IDEMPOTENCY_KEY_CONFLICT', address, 'input key has different content')
        this.#db.exec('COMMIT')
        return old
      }
      const control = this.#db
        .prepare('SELECT admission_state, runtime_phase, lifecycle_state FROM branch_controls WHERE address_key = ?')
        .get(key) as { admission_state: string; runtime_phase: string; lifecycle_state: string } | undefined
      if (
        control === undefined ||
        control.admission_state !== 'open' ||
        control.runtime_phase !== 'active' ||
        control.lifecycle_state !== 'active'
      ) {
        this.#fail('BRANCH_DRAINING', address, 'player input admission is not open')
      }
      const accepted = this.#db
        .prepare(
          `
        WITH RECURSIVE lineage(address_key,parent_address_key,depth) AS (
          SELECT address_key,parent_address_key,0 FROM branches WHERE address_key = ?
          UNION ALL
          SELECT b.address_key,b.parent_address_key,lineage.depth + 1 FROM branches b
          JOIN lineage ON b.address_key = lineage.parent_address_key
        )
        SELECT a.manifest_hash,h.head_seq,h.event_hash FROM lineage
        JOIN branch_activations a ON a.address_key = lineage.address_key
        JOIN heads h ON h.address_key = ? ORDER BY lineage.depth LIMIT 1
      `,
        )
        .get(key, key) as { manifest_hash: WorldHash; head_seq: number; event_hash: WorldHash | 'genesis' } | undefined
      if (accepted === undefined)
        this.#fail('BRANCH_DRAINING', address, 'player input branch has no active Manifest or Head')
      const queue = scanPlayerInputs(this.#db, this.#file, key)
      if (queue.pending >= queueLimit) this.#fail('ROUND_QUEUE_FULL', address, 'player input queue is full')
      const inputSeq = queue.lastSeq + 1
      const job: PlayerInputJob = {
        version: 'player-input-job/v1',
        inputId: deterministicId('player-input', { address, inputSeq, inputHash }),
        address,
        inputSeq,
        idempotencyKey,
        principalId,
        input,
        inputHash,
        acceptedManifestHash: accepted.manifest_hash,
        acceptedHeadSeq: accepted.head_seq,
        acceptedHeadHash: accepted.event_hash,
        status: 'received',
        records: {},
      }
      this.#db
        .prepare(
          'INSERT INTO player_input_jobs(address_key,input_seq,idempotency_key,input_hash,status,job_json,state_hash) VALUES (?,?,?,?,?,?,?)',
        )
        .run(
          key,
          inputSeq,
          idempotencyKey,
          inputHash,
          job.status,
          worldJsonText(job),
          hashWorldJson('player-input-state/v1', job),
        )
      this.#db.exec('COMMIT')
      return this.read(address, idempotencyKey)!
    } catch (error) {
      rollbackAndThrow(this.#db, error)
    }
  }

  /** Discover active Branch FIFOs whose exact accepted input evidence still needs work. */
  unfinishedAddresses(): WorldAddress[] {
    return (
      this.#db
        .prepare(
          `
      SELECT DISTINCT b.tenant_id,b.world_id,b.branch_id FROM player_input_jobs i
      JOIN branches b ON b.address_key = i.address_key
      JOIN branch_controls c ON c.address_key = i.address_key
      WHERE i.status IN ('received','prepared','dispatch_started','response_received','validated','round_enqueued')
        AND c.runtime_phase = 'active'
      ORDER BY b.tenant_id,b.world_id,b.branch_id
    `,
        )
        .all() as Array<{ tenant_id: string; world_id: string; branch_id: string }>
    ).map(row => ({
      tenantId: row.tenant_id as WorldAddress['tenantId'],
      worldId: row.world_id as WorldAddress['worldId'],
      branchId: row.branch_id as WorldAddress['branchId'],
    }))
  }

  /** Returns the earliest unfinished item; another input cannot overtake it. */
  claim(address: WorldAddress, lease: WriterLease): PlayerInputJob | undefined {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#lease(address, lease)
      const next = scanPlayerInputs(this.#db, this.#file, worldAddressKey(address)).first
      if (next !== undefined)
        this.#db
          .prepare(
            'UPDATE player_input_jobs SET claim_owner_id = ?, claim_fencing_token = ? WHERE address_key = ? AND input_seq = ?',
          )
          .run(lease.ownerId, lease.fencingToken, worldAddressKey(address), next.inputSeq)
      this.#db.exec('COMMIT')
      return next
    } catch (error) {
      rollbackAndThrow(this.#db, error)
    }
  }

  advance(
    job: PlayerInputJob,
    lease: WriterLease,
    status: PlayerInputStatus,
    evidence: WorldJsonValue,
  ): PlayerInputJob {
    const key = worldAddressKey(job.address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#lease(job.address, lease)
      const current = this.read(job.address, job.idempotencyKey)
      if (current === undefined) throw new TypeError('player input job is missing')
      const evidenceHash = hashWorldJson('player-input-evidence/v1', evidence)
      if (
        current.status === status &&
        hashWorldJson('player-input-evidence/v1', current.records[status]!) === evidenceHash
      ) {
        this.#db.exec('COMMIT')
        return current
      }
      if (
        hashWorldJson('player-input-state/v1', current) !== hashWorldJson('player-input-state/v1', job) ||
        !(PLAYER_INPUT_TRANSITIONS[current.status] as readonly string[]).includes(status)
      )
        throw new TypeError('player input transition is invalid or stale')
      const next: PlayerInputJob = { ...current, status, records: { ...current.records, [status]: evidence } }
      const result = this.#db
        .prepare(
          'UPDATE player_input_jobs SET status = ?, job_json = ?, state_hash = ? WHERE address_key = ? AND input_seq = ? AND claim_owner_id = ? AND claim_fencing_token = ?',
        )
        .run(
          status,
          worldJsonText(next),
          hashWorldJson('player-input-state/v1', next),
          key,
          job.inputSeq,
          lease.ownerId,
          lease.fencingToken,
        )
      if (result.changes !== 1)
        this.#fail('WRITER_LEASE_LOST', job.address, 'player input was not claimed by this writer')
      this.#db.exec('COMMIT')
      return this.read(job.address, job.idempotencyKey)!
    } catch (error) {
      rollbackAndThrow(this.#db, error)
    }
  }

  #lease(address: WorldAddress, lease: WriterLease): void {
    const row = this.#db
      .prepare('SELECT owner_id, fencing_token, expires_at_ms FROM writer_leases WHERE address_key = ?')
      .get(worldAddressKey(address)) as { owner_id: string; fencing_token: number; expires_at_ms: number } | undefined
    if (
      row === undefined ||
      row.owner_id !== lease.ownerId ||
      row.fencing_token !== lease.fencingToken ||
      row.expires_at_ms <= this.now()
    ) {
      this.#fail('WRITER_LEASE_LOST', address, 'player input writer lease lost')
    }
  }
  #fail(
    errorCode: 'IDEMPOTENCY_KEY_CONFLICT' | 'BRANCH_DRAINING' | 'ROUND_QUEUE_FULL' | 'WRITER_LEASE_LOST',
    address: WorldAddress,
    message: string,
  ): never {
    failWorld({ errorCode, address, message, category: 'admission', retryable: false, correlationId: 'player-input' })
  }
}
