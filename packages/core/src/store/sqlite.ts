import { zstdCompressSync, zstdDecompressSync, constants } from 'node:zlib'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { canonicalizeWorldJson, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'

// Store large object rows as JSON strings so JSON1 path predicates still work.
const limit = 64 * 1024 * 1024
export function packRecord(text: string) {
  if (text.length < 1024 || Buffer.byteLength(text) > limit) return text
  const frame = zstdCompressSync(text, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
  const encoded = JSON.stringify('zstd:' + frame.toString('base64'))
  return encoded.length < Buffer.byteLength(text) ? encoded : text
}
export function unpackRecord(text: string) {
  if (!text.startsWith('"zstd:')) return text
  const frame = Buffer.from(text.slice(6, -1), 'base64')
  if (JSON.stringify('zstd:' + frame.toString('base64')) !== text) throw new TypeError('invalid compressed record')
  return new TextDecoder('utf8', { fatal: true }).decode(zstdDecompressSync(frame, { maxOutputLength: limit }))
}
export const WORLD_APPLICATION_ID = 0x48435757
export const SESSION_APPLICATION_ID = 0x48435753
export const PROJECTION_APPLICATION_ID = 0x48435750
export const SCHEMA_VERSION = 1

export interface SqliteMigration {
  readonly version: number
  readonly sql: string
}

export function readPragmaInteger(db: DatabaseSync, name: 'application_id' | 'user_version'): number {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>
  const value = row[name]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`PRAGMA ${name} is not an integer`)
  return value
}

/** Open one owned SQLite database with the locked V0 durability configuration. */
export function openOwnedDatabase(path: string, applicationId: number, schema: string): DatabaseSync {
  return openMigratedDatabase(path, applicationId, [{ version: SCHEMA_VERSION, sql: schema }])
}

/** Open an owned database and apply a contiguous, forward-only migration sequence atomically. */
export function openMigratedDatabase(
  path: string,
  applicationId: number,
  migrations: readonly SqliteMigration[],
  acceptsExtendedVersion?: (db: DatabaseSync, version: number) => boolean,
): DatabaseSync {
  if (migrations.length === 0 || migrations.some((migration, index) => migration.version !== index + 1)) {
    throw new TypeError('SQLite migrations must be contiguous and start at version 1')
  }
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const existingApplicationId = readPragmaInteger(db, 'application_id')
    const existingVersion = readPragmaInteger(db, 'user_version')
    if (existingApplicationId !== 0 && existingApplicationId !== applicationId) {
      throw new Error(`SQLite application_id mismatch: expected ${applicationId}, got ${existingApplicationId}`)
    }
    // A tagged extension can be opened at its exact existing version. Never install it during migration.
    const extended =
      existingVersion > migrations.length &&
      existingApplicationId === applicationId &&
      acceptsExtendedVersion?.(db, existingVersion)
    const targetVersion = extended ? existingVersion : migrations.length
    if (existingVersion > targetVersion) {
      throw new Error(`SQLite user_version mismatch: expected at most ${targetVersion}, got ${existingVersion}`)
    }
    // WAL persists in the database; the other settings belong to each connection.
    const journal = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
    if (journal.journal_mode !== 'wal') db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = FULL')
    db.exec('PRAGMA foreign_keys = ON')
    // Opening an already initialized database does not need the writer lock or a commit.
    if (existingApplicationId === applicationId && existingVersion === targetVersion) return db
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`PRAGMA application_id = ${applicationId}`)
      for (const migration of migrations) {
        if (migration.version <= existingVersion) continue
        db.exec(migration.sql)
        db.exec(`PRAGMA user_version = ${migration.version}`)
      }
      db.exec('COMMIT')
    } catch (error: unknown) {
      db.exec('ROLLBACK')
      throw error
    }
    return db
  } catch (error: unknown) {
    db.close()
    throw error
  }
}

/** Serialize already validated World JSON for a TEXT column. */
export function worldJsonText(value: WorldJsonValue): string {
  return Buffer.from(canonicalizeWorldJson(value)).toString('utf8')
}

/** Only for fresh JSON.parse results. JSON already excludes cycles, accessors, array holes and symbols. */
function validateWorldJson(value: WorldJsonValue): void {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0))
      throw new TypeError('WorldJson numbers must be safe integers and cannot be negative zero')
  } else if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new TypeError('WorldJson string contains an unpaired surrogate')
  } else if (Array.isArray(value)) {
    for (const item of value) validateWorldJson(item)
  } else if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (!key.isWellFormed()) throw new TypeError('WorldJson key contains an unpaired surrogate')
      validateWorldJson((value as WorldJsonObject)[key]!)
    }
  }
}

/** Parse and revalidate durable data without constructing a second, sorted UTF-8 representation. */
export function parseWorldJson(text: string): WorldJsonValue {
  const value = JSON.parse(text) as WorldJsonValue
  validateWorldJson(value)
  return value
}

/** Roll back an active transaction without hiding the original error. */
export function rollbackAndThrow(db: DatabaseSync, error: unknown): never {
  try {
    db.exec('ROLLBACK')
  } catch {
    // A failed COMMIT can leave no active transaction; the original failure owns the operation.
  }
  throw error
}
