import type { DatabaseSync } from 'node:sqlite'
import { assertProtocolString, failWorld, worldAddressKey, type WorldAddress } from '@perspectra/sdk/contracts'
import { openWorldDatabase } from './world-schema.ts'
import { rollbackAndThrow } from './sqlite.ts'

// Opaque or older leases keep their normal TTL. Only a new local application coordinator can
// replace a lease for which the operating system confirms the original process no longer exists.
const localCoordinator = 'core-local-coordinator/v1:'
function abandonedCoordinator(held: string, incoming: string): boolean {
  if (!incoming.startsWith(localCoordinator + process.pid + ':') || !held.startsWith(localCoordinator)) return false
  const match = /^([1-9]\d*):.+:instance:[0-9a-f-]{36}:branch:sha256:[0-9a-f]{64}$/.exec(
    held.slice(localCoordinator.length),
  )
  if (!match) return false
  const pid = Number(match[1])
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

export interface WriterLease {
  readonly ownerId: string
  readonly fencingToken: number
  readonly expiresAtMs: number
}

/** Internal coordinator heartbeat. Public renewals always extend to the requested deadline. */
export const writerHeartbeat = Symbol('writerHeartbeat')
export const writerLeaseRemaining = Symbol('writerLeaseRemaining')

/** Durable database lease with monotonically increasing fencing tokens. */
export class WriterLeaseService {
  static localCoordinatorId(instanceId: string): string {
    return localCoordinator + process.pid + ':' + instanceId
  }
  readonly #db: DatabaseSync

  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.#db = openWorldDatabase(path)
  }

  /** Scheduling hint only. Never use an in-memory deadline as write authorization. */
  [writerLeaseRemaining](lease: WriterLease): number {
    return lease.expiresAtMs - this.now()
  }

  acquire(address: WorldAddress, ownerId: string, ttlMs = 30_000): WriterLease {
    this.#validate(ownerId, ttlMs)
    const key = worldAddressKey(address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const now = this.now()
      this.#requireWritableBranch(address, key)
      this.#db
        .prepare(
          `
        INSERT INTO writer_lease_counters(address_key, next_fencing_token) VALUES (?, 1)
        ON CONFLICT(address_key) DO NOTHING
      `,
        )
        .run(key)
      const current = this.#db
        .prepare(
          `
        SELECT owner_id, fencing_token, expires_at_ms FROM writer_leases WHERE address_key = ?
      `,
        )
        .get(key) as { owner_id: string; fencing_token: number; expires_at_ms: number } | undefined
      if (current !== undefined && current.expires_at_ms > now && !abandonedCoordinator(current.owner_id, ownerId)) {
        if (current.owner_id !== ownerId) {
          failWorld({
            errorCode: 'WORLDSTORE_BUSY',
            category: 'persistence',
            message: 'another writer owns the branch lease',
            retryable: true,
            correlationId: `lease:${key}`,
            address,
            details: { expiresAtMs: current.expires_at_ms },
          })
        }
        this.#db.exec('COMMIT')
        return { ownerId, fencingToken: current.fencing_token, expiresAtMs: current.expires_at_ms }
      }
      const counter = this.#db
        .prepare(
          `
        SELECT next_fencing_token FROM writer_lease_counters WHERE address_key = ?
      `,
        )
        .get(key) as { next_fencing_token: number }
      const fencingToken = counter.next_fencing_token
      const expiresAtMs = now + ttlMs
      this.#db
        .prepare(`UPDATE writer_lease_counters SET next_fencing_token = ? WHERE address_key = ?`)
        .run(fencingToken + 1, key)
      this.#db
        .prepare(
          `
        INSERT INTO writer_leases(address_key, owner_id, fencing_token, expires_at_ms) VALUES (?, ?, ?, ?)
        ON CONFLICT(address_key) DO UPDATE SET owner_id = excluded.owner_id,
          fencing_token = excluded.fencing_token, expires_at_ms = excluded.expires_at_ms
      `,
        )
        .run(key, ownerId, fencingToken, expiresAtMs)
      this.#db.exec('COMMIT')
      return { ownerId, fencingToken, expiresAtMs }
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  renew(address: WorldAddress, ownerId: string, fencingToken: number, ttlMs = 30_000): WriterLease {
    return this.#renew(address, ownerId, fencingToken, ttlMs, false)
  }

  [writerHeartbeat](address: WorldAddress, ownerId: string, fencingToken: number, ttlMs: number): WriterLease {
    return this.#renew(address, ownerId, fencingToken, ttlMs, true)
  }

  #renew(address: WorldAddress, ownerId: string, fencingToken: number, ttlMs: number, heartbeat: boolean): WriterLease {
    this.#validate(ownerId, ttlMs)
    const key = worldAddressKey(address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      // A lock wait counts against the old lease. Check ownership even on consecutive heartbeats.
      const now = this.now()
      const expiresAtMs = now + ttlMs
      if (heartbeat) {
        const row = this.#db
          .prepare(
            'SELECT expires_at_ms FROM writer_leases WHERE address_key = ? AND owner_id = ? AND fencing_token = ?',
          )
          .get(key, ownerId, fencingToken) as { expires_at_ms: number } | undefined
        if (!row || row.expires_at_ms <= now) this.#lost(address, key)
        const extension = expiresAtMs - row.expires_at_ms
        if (extension >= 0 && extension < Math.min(250, Math.floor(ttlMs / 100))) {
          this.#db.exec('COMMIT')
          return { ownerId, fencingToken, expiresAtMs: row.expires_at_ms }
        }
      }
      const result = this.#db
        .prepare(
          `
        UPDATE writer_leases SET expires_at_ms = ?
        WHERE address_key = ? AND owner_id = ? AND fencing_token = ? AND expires_at_ms > ?
      `,
        )
        .run(expiresAtMs, key, ownerId, fencingToken, now)
      if (result.changes !== 1) this.#lost(address, key)
      this.#db.exec('COMMIT')
      return { ownerId, fencingToken, expiresAtMs }
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  release(address: WorldAddress, ownerId: string, fencingToken: number): boolean {
    const result = this.#db
      .prepare(
        `
      DELETE FROM writer_leases WHERE address_key = ? AND owner_id = ? AND fencing_token = ?
    `,
      )
      .run(worldAddressKey(address), ownerId, fencingToken)
    return result.changes === 1
  }

  close(): void {
    this.#db.close()
  }

  #validate(ownerId: string, ttlMs: number): void {
    assertProtocolString(ownerId, 'ownerId')
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('ttlMs must be a positive safe integer')
  }

  #requireWritableBranch(address: WorldAddress, key: string): void {
    const control = this.#db
      .prepare(
        `
      SELECT runtime_phase FROM branch_controls WHERE address_key = ?
    `,
      )
      .get(key) as { runtime_phase: 'active' | 'maintenance' | 'quarantined' | 'archived' } | undefined
    if (control === undefined) {
      throw new Error(`unknown world branch ${key}`)
    }
    if (control.runtime_phase !== 'active') {
      failWorld({
        errorCode: control.runtime_phase === 'quarantined' ? 'BRANCH_QUARANTINED' : 'BRANCH_DRAINING',
        category: 'admin',
        message: `branch runtime phase is ${control.runtime_phase}`,
        retryable: false,
        correlationId: `lease:${key}`,
        address,
      })
    }
  }

  #lost(address: WorldAddress, key: string): never {
    failWorld({
      errorCode: 'WRITER_LEASE_LOST',
      category: 'runtime',
      message: 'writer lease cannot be renewed because it expired or was fenced',
      retryable: true,
      correlationId: `lease:${key}`,
      address,
    })
  }
}
