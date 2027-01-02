import { packRecord, unpackRecord, parseWorldJson } from './sqlite.ts'
import type { DatabaseSync } from 'node:sqlite'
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
import { PACK_UPGRADED_EVENT } from './runtime-events.ts'
import { rollbackAndThrow, worldJsonText } from './sqlite.ts'
import { ACTIVE_INPUT_PREDICATE } from './player-input-schema.ts'
import type { WriterLease } from './writer-lease.ts'

export function assertPlayerTurnId(value: unknown): asserts value is WorldHash {
  if (typeof value !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(value)) throw new TypeError('invalid playerTurnId')
}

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
  /** Host grouping only. Preserved by the job state hash across recovery. */
  readonly playerTurnId?: WorldHash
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
  const job = JSON.parse(unpackRecord(row.job_json)) as PlayerInputJob
  // Hashing the complete state also validates World JSON before any field is used.
  const stateHash = hashWorldJson('player-input-state/v1', job)
  if (job.playerTurnId !== undefined) assertPlayerTurnId(job.playerTurnId)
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

/** Full audit only. Admission validates the live FIFO and explicit idempotency reads. */
export function verifyPlayerInputs(db: DatabaseSync, key: string): void {
  const rows = db.prepare('SELECT * FROM player_input_jobs WHERE address_key = ? ORDER BY input_seq')
  let expected = 1
  for (const row of rows.iterate(key)) {
    const job = readPlayerInputRow(row as unknown as PlayerInputRow)
    if (job.inputSeq !== expected++) {
      failWorld({
        errorCode: 'BUNDLE_HASH_MISMATCH',
        category: 'integrity',
        retryable: false,
        message: 'player input sequence is inconsistent',
        correlationId: 'player-input:audit',
      })
    }
  }
}

/** All three admission paths reserve the same branch-local key, in the caller's write transaction. */
export function assertUnusedPlayerKey(
  db: DatabaseSync,
  address: WorldAddress,
  idempotencyKey: string,
  correlationId: string,
) {
  const key = worldAddressKey(address)
  const existing = db
    .prepare(
      `
    SELECT 1 FROM player_input_jobs WHERE address_key = ? AND idempotency_key = ?
    UNION ALL SELECT 1 FROM round_inbox WHERE address_key = ? AND idempotency_key = ?
    UNION ALL SELECT 1 FROM round_clarifications WHERE address_key = ? AND idempotency_key = ?
    LIMIT 1`,
    )
    .get(key, idempotencyKey, key, idempotencyKey, key, idempotencyKey)
  if (existing)
    failWorld({
      errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
      category: 'admission',
      retryable: false,
      address,
      correlationId,
      message: 'idempotencyKey is already bound to another player input',
    })
}

export interface InputRoundIdentity {
  readonly idempotency_key: string
  readonly principal_id: string
  readonly input_hash: WorldHash
}

export function roundBindsInput(job: PlayerInputJob | undefined, row: InputRoundIdentity): boolean {
  return (
    job !== undefined &&
    (job.status === 'validated' || job.status === 'round_enqueued') &&
    job.idempotencyKey === row.idempotency_key &&
    job.principalId === row.principal_id &&
    row.input_hash ===
      hashWorldJson('player-round-input', { principalId: job.principalId, input: { playerInputId: job.inputId } })
  )
}

/** The Inbox and its job share a transaction for non-commit outcomes. Committed work is replayed from proof. */
function endInput(
  db: DatabaseSync,
  job: PlayerInputJob,
  status: 'failed' | 'cancelled',
  evidence: WorldJsonValue,
): PlayerInputJob {
  const next = { ...job, status, records: { ...job.records, [status]: evidence } }
  const updated = db
    .prepare(
      `
    UPDATE player_input_jobs SET status = ?, job_json = ?, state_hash = ?
    WHERE address_key = ? AND input_seq = ? AND state_hash = ?
  `,
    )
    .run(
      status,
      packRecord(worldJsonText(next)),
      hashWorldJson('player-input-state/v1', next),
      worldAddressKey(job.address),
      job.inputSeq,
      hashWorldJson('player-input-state/v1', job),
    )
  if (updated.changes !== 1) throw new Error('stale bound player input')
  return next
}

export function endBoundInput(
  db: DatabaseSync,
  key: string,
  round: InputRoundIdentity,
  status: 'failed' | 'cancelled',
  evidence: WorldJsonValue,
) {
  const row = db
    .prepare(
      `SELECT * FROM player_input_jobs WHERE address_key = ? AND idempotency_key = ?
    AND status IN ('validated','round_enqueued')`,
    )
    .get(key, round.idempotency_key) as PlayerInputRow | undefined
  if (!row) return
  const job = readPlayerInputRow(row)
  if (roundBindsInput(job, round)) endInput(db, job, status, evidence)
}

/** Older stores may have persisted only the Inbox half of a cancellation or failure. */
function reconcileInput(db: DatabaseSync, job: PlayerInputJob): PlayerInputJob | undefined {
  if (job.status !== 'validated' && job.status !== 'round_enqueued' && job.status !== 'received') return
  const row = db
    .prepare(
      `SELECT idempotency_key, principal_id, input_hash, input_json, status, result_hash, result_json, commit_transaction_id
    FROM round_inbox WHERE address_key = ? AND idempotency_key = ?`,
    )
    .get(worldAddressKey(job.address), job.idempotencyKey) as
    | (InputRoundIdentity & {
        input_json: string
        status: string
        result_json: string | null
        result_hash: string | null
        commit_transaction_id: string | null
      })
    | undefined
  if (!row) return
  if (!roundBindsInput(job, row)) {
    // Old admission could accept an unrelated job with a direct Round's key. Never complete it with that Round.
    const input = parseWorldJson(row.input_json)
    if (
      job.status !== 'round_enqueued' &&
      input !== null &&
      typeof input === 'object' &&
      Object.hasOwn(input, 'actionType') &&
      hashWorldJson('player-round-input', { principalId: row.principal_id, input }) === row.input_hash
    )
      return endInput(db, job, 'failed', { errorCode: 'IDEMPOTENCY_KEY_CONFLICT' })
  } else {
    if (row.status !== 'failed' && row.status !== 'cancelled') return
    if (row.commit_transaction_id === null && row.result_json !== null) {
      const result = parseWorldJson(row.result_json)
      if (hashWorldJson('player-round-result', result) === row.result_hash) return endInput(db, job, row.status, result)
    }
  }
  failWorld({
    errorCode: 'BUNDLE_HASH_MISMATCH',
    category: 'integrity',
    retryable: false,
    address: job.address,
    correlationId: 'player-input:reconcile',
    message: 'player input and Round binding diverged',
  })
}

export const ACTIVE_INPUT_QUERY =
  'SELECT * FROM player_input_jobs INDEXED BY player_input_jobs_active WHERE address_key = ? AND ' +
  ACTIVE_INPUT_PREDICATE +
  ' ORDER BY input_seq'

/** Validate all active rows, including those behind the first claimant. */
export function scanPlayerInputs(db: DatabaseSync, key: string) {
  const rows = db.prepare(ACTIVE_INPUT_QUERY).all(key) as unknown as PlayerInputRow[]
  let first: PlayerInputJob | undefined
  for (const row of rows) {
    const job = readPlayerInputRow(row)
    first ??= job
  }
  return { first, pending: rows.length }
}

/** World-authoritative input FIFO. Network calls never run inside its transactions. */
export class PlayerInputJobs {
  readonly #db: DatabaseSync
  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.#db = openWorldDatabase(path)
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
    playerTurnId?: WorldHash,
  ): PlayerInputJob {
    assertProtocolString(principalId, 'principalId')
    assertProtocolString(idempotencyKey, 'idempotencyKey')
    if (playerTurnId !== undefined) assertPlayerTurnId(playerTurnId)
    if (!Number.isSafeInteger(queueLimit) || queueLimit < 1) throw new TypeError('input queueLimit must be positive')
    const key = worldAddressKey(address)
    const inputHash = hashWorldJson('player-input/v1', { principalId, input })
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const old = this.read(address, idempotencyKey)
      if (old !== undefined) {
        if (old.inputHash !== inputHash || (old.playerTurnId !== undefined && old.playerTurnId !== playerTurnId))
          this.#fail('IDEMPOTENCY_KEY_CONFLICT', address, 'input key has different content')
        this.#db.exec('COMMIT')
        return old
      }
      assertUnusedPlayerKey(this.#db, address, idempotencyKey, 'player-input')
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
      let activeManifestHash = accepted.manifest_hash
      // 按分支谱系与 fork_seq 截断解析当前生效修订，确保冷升级后的玩家输入绑定最新权威清单。
      let currentKey: string | null = key
      let effectiveThrough = accepted.head_seq
      while (currentKey !== null && effectiveThrough > 0) {
        const branch = this.#db
          .prepare('SELECT parent_address_key, fork_seq FROM branches WHERE address_key = ?')
          .get(currentKey) as { parent_address_key: string | null; fork_seq: number | null } | undefined
        if (!branch) break
        const afterSeq = branch.fork_seq ?? 0
        if (effectiveThrough > afterSeq) {
          const upgraded = this.#db
            .prepare(
              'SELECT data_json FROM events WHERE address_key = ? AND event_type = ? AND seq > ? AND seq <= ? ORDER BY seq DESC LIMIT 1',
            )
            .get(currentKey, PACK_UPGRADED_EVENT, afterSeq, effectiveThrough) as { data_json: string } | undefined
          if (upgraded) {
            const payload = parseWorldJson(upgraded.data_json)
            const nextHash =
              payload !== null && typeof payload === 'object' && !Array.isArray(payload)
                ? (payload as WorldJsonObject).toManifestHash
                : undefined
            if (
              typeof nextHash !== 'string' ||
              !this.#db.prepare('SELECT 1 FROM world_manifests WHERE manifest_hash = ?').get(nextHash)
            )
              this.#fail('BRANCH_DRAINING', address, 'player input branch active Manifest revision is missing')
            activeManifestHash = nextHash as WorldHash
            break
          }
        }
        if (branch.parent_address_key === null) break
        effectiveThrough = Math.min(effectiveThrough, branch.fork_seq ?? 0)
        currentKey = branch.parent_address_key
      }
      const queue = scanPlayerInputs(this.#db, key)
      // Only the FIFO head can have crossed from validated into the Inbox. Its slot is already counted.
      const rounds = this.#db
        .prepare(
          `
        SELECT idempotency_key, principal_id, input_hash FROM round_inbox INDEXED BY round_inbox_active
        WHERE address_key = ? AND status IN ('pending','claimed')`,
        )
        .all(key) as unknown as InputRoundIdentity[]
      const occupied = queue.pending + rounds.filter(round => !roundBindsInput(queue.first, round)).length
      if (occupied >= queueLimit) this.#fail('ROUND_QUEUE_FULL', address, 'player input queue is full')
      const last = this.#db
        .prepare('SELECT input_seq FROM player_input_jobs WHERE address_key = ? ORDER BY input_seq DESC LIMIT 1')
        .get(key)
      const inputSeq = Number(last?.input_seq ?? 0) + 1
      const job: PlayerInputJob = {
        version: 'player-input-job/v1',
        inputId: deterministicId('player-input', { address, inputSeq, inputHash }),
        ...(playerTurnId !== undefined ? { playerTurnId } : {}),
        address,
        inputSeq,
        idempotencyKey,
        principalId,
        input,
        inputHash,
        acceptedManifestHash: activeManifestHash,
        acceptedHeadSeq: accepted.head_seq,
        acceptedHeadHash: accepted.event_hash,
        status: 'received',
        records: {},
      }
      const serialized = worldJsonText(job)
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
          serialized,
          hashWorldJson('player-input-state/v1', job),
        )
      this.#db.exec('COMMIT')
      return JSON.parse(serialized) as PlayerInputJob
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
      const next = scanPlayerInputs(this.#db, worldAddressKey(address)).first
      const terminal = next && reconcileInput(this.#db, next)
      if (terminal) {
        this.#db.exec('COMMIT')
        return terminal
      }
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
      const serialized = worldJsonText(next)
      const result = this.#db
        .prepare(
          'UPDATE player_input_jobs SET status = ?, job_json = ?, state_hash = ? WHERE address_key = ? AND input_seq = ? AND claim_owner_id = ? AND claim_fencing_token = ?',
        )
        .run(
          status,
          PLAYER_INPUT_TRANSITIONS[status].length === 0 ? packRecord(serialized) : serialized,
          hashWorldJson('player-input-state/v1', next),
          key,
          job.inputSeq,
          lease.ownerId,
          lease.fencingToken,
        )
      if (result.changes !== 1)
        this.#fail('WRITER_LEASE_LOST', job.address, 'player input was not claimed by this writer')
      this.#db.exec('COMMIT')
      return JSON.parse(serialized) as PlayerInputJob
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
