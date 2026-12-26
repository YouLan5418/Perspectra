import { zstdCompressSync, zstdDecompressSync, constants } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { mkdirSync, closeSync, fsyncSync, openSync, existsSync, unlinkSync, linkSync } from 'node:fs'
import { dirname, resolve, toNamespacedPath } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { canonicalizeWorldJson, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'

/** SQLite's Windows VFS opens the database and its sidecars separately. Keep
 * the extended path local to SQLite. Preserve regular paths for file identity. */
export function sqliteFilePath(path: string): string {
  if (process.platform !== 'win32' || path === '' || path === ':memory:' || path.startsWith('file:')) return path
  const absolute = resolve(path)
  // MAX_PATH includes the terminating NUL. A backup can create a rollback journal.
  return absolute.length + '-journal'.length >= 260 ? toNamespacedPath(absolute) : path
}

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

// 在写事务前备份已提交的 WAL 和主库，取得写锁后再检查源库是否发生变化。
function backupBeforeMigration(db: DatabaseSync, path: string, target: number) {
  const base = path + '.pre-v' + target + '.bak'
  const temp = base + '.' + randomUUID() + '.tmp'
  try {
    db.prepare('VACUUM INTO ?').run(sqliteFilePath(temp))
    const fd = openSync(temp, 'r+')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // 迁移失败后重试也不覆盖前一次备份。
    linkSync(temp, existsSync(base) ? base + '.' + randomUUID() : base)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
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
  const db = new DatabaseSync(sqliteFilePath(path))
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
    const needsBackup = path !== ':memory:' && existingVersion > 0 && existingVersion < targetVersion
    const sourceVersion = () => db.prepare('PRAGMA data_version').get()!.data_version
    const before = needsBackup ? sourceVersion() : undefined
    if (needsBackup) backupBeforeMigration(db, path, targetVersion)
    db.exec('BEGIN IMMEDIATE')
    try {
      if (needsBackup) {
        if (sourceVersion() !== before || readPragmaInteger(db, 'user_version') !== existingVersion)
          throw new Error('数据库版本已变化，请重新打开。')
        if (
          applicationId === WORLD_APPLICATION_ID &&
          existingVersion < 20 &&
          targetVersion >= 20 &&
          db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='world_reaction_cycles'").get() &&
          db.prepare('SELECT 1 FROM world_reaction_cycles LIMIT 1').get()
        )
          throw new Error('存档含已退役的角色反应周期，无法安全迁移。已备份并保留原库，请使用原版本打开。')
      }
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
