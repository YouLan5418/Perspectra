import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  unlinkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { canonicalizeWorldJson, failWorld, type WorldHash, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { sqliteFilePath, readPragmaInteger, rollbackAndThrow, WORLD_APPLICATION_ID } from './sqlite.ts'
import { noticeCursorAt, noticeStorageEnabled } from './notice-prefix.ts'
import { openWorldDatabase, WORLD_SCHEMA_VERSION } from './world-schema.ts'
import { OperationalAuditLog } from './operational-audit.ts'

export interface WorldBackupArtifact extends WorldJsonObject {
  readonly format: 'world-sqlite-backup/v1'
  readonly byteLength: number
  readonly fileHash: WorldHash
  readonly schemaVersion: number
}

interface PortableWorldExport extends WorldJsonObject {
  readonly format: 'world-portable-export/v1'
  readonly backup: WorldBackupArtifact
  readonly sqliteBase64: string
}

function hashBytes(bytes: Uint8Array): WorldHash {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/** Creates exact local SQLite backups and canonical portable exports without overwriting targets. */
export class WorldArchiveService {
  constructor(private readonly sourcePath: string) {}

  async backup(targetPath: string, correlationId: string): Promise<WorldBackupArtifact> {
    this.#audit('archive.backup.requested', correlationId, { targetPath })
    this.#guardNewTarget(targetPath, correlationId)
    const source = openWorldDatabase(this.sourcePath)
    try {
      await backup(source, sqliteFilePath(targetPath))
      const artifact = this.#inspect(targetPath, correlationId, 'BACKUP_INVALID')
      this.#audit('archive.backup.completed', correlationId, { targetPath, artifact })
      return artifact
    } catch (error: unknown) {
      rmSync(targetPath, { force: true })
      failWorld({
        errorCode: 'BACKUP_INVALID',
        category: 'persistence',
        message: `backup failed: ${String(error)}`,
        retryable: false,
        correlationId,
      })
    } finally {
      source.close()
    }
  }

  restore(backupPath: string, targetPath: string, expectedHash: WorldHash, correlationId: string): WorldBackupArtifact {
    this.#audit('archive.restore.requested', correlationId, { backupPath, targetPath, expectedHash })
    this.#guardNewTarget(targetPath, correlationId)
    return this.#publishRecoveryTarget(
      targetPath,
      correlationId,
      { backupPath: resolve(backupPath), expectedHash },
      staged => {
        try {
          copyFileSync(backupPath, staged, constants.COPYFILE_EXCL)
        } catch (error: unknown) {
          failWorld({
            errorCode: 'RESTORE_VALIDATION_FAILED',
            category: 'persistence',
            message: `archive copy failed: ${String(error)}`,
            retryable: false,
            correlationId,
          })
        }
        const artifact = this.#inspect(staged, correlationId, 'RESTORE_VALIDATION_FAILED')
        if (artifact.fileHash !== expectedHash) {
          failWorld({
            errorCode: 'RESTORE_VALIDATION_FAILED',
            category: 'integrity',
            message: 'backup hash does not match restore request',
            retryable: false,
            correlationId,
          })
        }
      },
    )
  }

  async exportPortable(exportPath: string, correlationId: string): Promise<WorldBackupArtifact> {
    this.#audit('archive.export.requested', correlationId, { exportPath })
    this.#guardNewTarget(exportPath, correlationId)
    const temporary = `${exportPath}.sqlite-tmp`
    this.#guardNewTarget(temporary, correlationId)
    try {
      const artifact = await this.backup(temporary, correlationId)
      const envelope: PortableWorldExport = {
        format: 'world-portable-export/v1',
        backup: artifact,
        sqliteBase64: readFileSync(temporary).toString('base64'),
      }
      writeFileSync(exportPath, canonicalizeWorldJson(envelope), { flag: 'wx' })
      this.#audit('archive.export.completed', correlationId, { exportPath, artifact })
      return artifact
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  importPortable(exportPath: string, targetPath: string, correlationId: string): WorldBackupArtifact {
    this.#audit('archive.import.requested', correlationId, { exportPath, targetPath })
    this.#guardNewTarget(targetPath, correlationId)
    let envelope: PortableWorldExport
    try {
      envelope = JSON.parse(readFileSync(exportPath, 'utf8')) as PortableWorldExport
      canonicalizeWorldJson(envelope)
    } catch (error: unknown) {
      failWorld({
        errorCode: 'BACKUP_INVALID',
        category: 'integrity',
        message: `portable export is invalid: ${String(error)}`,
        retryable: false,
        correlationId,
      })
    }
    if (envelope.format !== 'world-portable-export/v1' || envelope.backup.format !== 'world-sqlite-backup/v1') {
      failWorld({
        errorCode: 'BACKUP_INVALID',
        category: 'integrity',
        message: 'portable export format is unsupported',
        retryable: false,
        correlationId,
      })
    }
    const bytes = Buffer.from(envelope.sqliteBase64, 'base64')
    if (bytes.byteLength !== envelope.backup.byteLength || hashBytes(bytes) !== envelope.backup.fileHash) {
      failWorld({
        errorCode: 'BACKUP_INVALID',
        category: 'integrity',
        message: 'portable export payload hash is invalid',
        retryable: false,
        correlationId,
      })
    }
    return this.#publishRecoveryTarget(targetPath, correlationId, { exportPath: resolve(exportPath) }, staged => {
      writeFileSync(staged, bytes, { flag: 'wx' })
      const verified = this.#inspect(staged, correlationId, 'BACKUP_INVALID')
      if (verified.schemaVersion !== envelope.backup.schemaVersion) {
        failWorld({
          errorCode: 'BACKUP_INVALID',
          category: 'integrity',
          message: 'portable export schema version does not match SQLite',
          retryable: false,
          correlationId,
        })
      }
    })
  }

  /** Prepare a private sibling database. The final name appears only after validation, without overwriting a concurrent target. */
  #publishRecoveryTarget(
    targetPath: string,
    correlationId: string,
    origin: { backupPath: string; expectedHash: WorldHash } | { exportPath: string },
    stage: (path: string) => void,
  ) {
    const temporary = mkdtempSync(join(dirname(targetPath), '.world-restore-'))
    try {
      const staged = join(temporary, 'world.sqlite')
      stage(staged)
      this.#prepareRecoveryTarget(staged)
      const restore = 'backupPath' in origin
      const artifact = this.#inspect(staged, correlationId, restore ? 'RESTORE_VALIDATION_FAILED' : 'BACKUP_INVALID')
      const operation = restore ? 'archive.restore.completed' : 'archive.import.completed'
      linkSync(staged, targetPath)
      try {
        this.#auditAt(targetPath, operation, correlationId, {
          sourcePath: resolve(this.sourcePath),
          ...origin,
          recoveryMode: 'redeliver-outbox',
          artifact,
        })
        this.#audit(operation, correlationId, { targetPath, artifact })
        return artifact
      } catch (error) {
        // Undo only our unchanged link. Leave a competing replacement or a newly opened World alone.
        const original = lstatSync(staged, { bigint: true })
        const target = lstatSync(targetPath, { bigint: true, throwIfNoEntry: false })
        if (
          target &&
          original.dev === target.dev &&
          original.ino === target.ino &&
          !['-wal', '-shm', '-journal'].some(suffix => existsSync(targetPath + suffix)) &&
          hashBytes(readFileSync(staged)) === artifact.fileHash
        )
          unlinkSync(targetPath)
        throw error
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  }

  #guardNewTarget(targetPath: string, correlationId: string): void {
    if (resolve(targetPath) === resolve(this.sourcePath) || existsSync(targetPath)) {
      failWorld({
        errorCode: 'IMPORT_ID_CONFLICT',
        category: 'admin',
        message: 'archive target already exists or aliases the source',
        retryable: false,
        correlationId,
      })
    }
  }

  #audit(operation: string, correlationId: string, details: WorldJsonObject): void {
    this.#auditAt(this.sourcePath, operation, correlationId, details)
  }

  #auditAt(databasePath: string, operation: string, correlationId: string, details: WorldJsonObject): void {
    const audit = new OperationalAuditLog(`${databasePath}.audit.sqlite`)
    try {
      audit.record(resolve(databasePath), operation, correlationId, details)
    } finally {
      audit.close()
    }
  }

  #prepareRecoveryTarget(path: string): void {
    const db = openWorldDatabase(path)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        UPDATE outbox SET delivery_status = 'pending', attempt_count = 0,
          first_attempt_at_ms = NULL, next_attempt_at_ms = 0,
          last_error = NULL, claim_owner_id = NULL, claim_token = NULL, claim_expires_at_ms = NULL;
        DELETE FROM outbox_delivery_receipts;
      `)
      db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(db, error)
    } finally {
      db.close()
    }
  }

  #inspect(
    path: string,
    correlationId: string,
    errorCode: 'BACKUP_INVALID' | 'RESTORE_VALIDATION_FAILED',
  ): WorldBackupArtifact {
    try {
      const bytes = readFileSync(path)
      const db = new DatabaseSync(sqliteFilePath(path), { readOnly: true })
      try {
        const applicationId = readPragmaInteger(db, 'application_id')
        const schemaVersion = readPragmaInteger(db, 'user_version')
        const extended = noticeStorageEnabled(db)
        const quickCheck = db.prepare('PRAGMA quick_check').get() as { quick_check?: string }
        if (
          applicationId !== WORLD_APPLICATION_ID ||
          (schemaVersion !== WORLD_SCHEMA_VERSION && !extended) ||
          quickCheck.quick_check !== 'ok'
        )
          throw new Error('SQLite identity, schema, or integrity check failed')
        if (extended) {
          for (const row of db.prepare('SELECT address_key, head_seq FROM heads').all())
            noticeCursorAt(db, String(row.address_key), Number(row.head_seq))
        }
        return {
          format: 'world-sqlite-backup/v1',
          byteLength: bytes.byteLength,
          fileHash: hashBytes(bytes),
          schemaVersion,
        }
      } finally {
        db.close()
      }
    } catch (error: unknown) {
      failWorld({
        errorCode,
        category: 'integrity',
        message: `archive validation failed: ${String(error)}`,
        retryable: false,
        correlationId,
      })
    }
  }
}
