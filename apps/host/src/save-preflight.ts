import {
  readPragmaInteger,
  sqliteFilePath,
  WORLD_APPLICATION_ID,
  WORLD_SCHEMA_VERSION,
  supportsNoticeSchema,
} from '@perspectra/core/store'
import { previousActivationPack } from './runtime/pack-content.ts'
import { readPluginSet } from './runtime/plugin-set.ts'
import { currentWorldDirectory } from './tail-storage.ts'
import { existsSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'

export interface SavePreflightResult {
  readonly title: string
  /** The currently selected, independently compiled package. */
  readonly packHash: string
  /** Only present for an exact managed v1 representation change. Saved instances retain this identity. */
  readonly activationPackHash?: string
  readonly kind: 'new' | 'resume'
}

const initializing = '.world-initializing'

/** A provider can create files or even open the empty Store before Genesis. Only a marked,
 * still unactivated save may resume creation. A live world always needs its real compatibility record. */
export function pendingSaveInitialization(directory: string, packId: string): 'new' | 'activated' | undefined {
  const marker = resolve(directory, initializing)
  if (!existsSync(marker)) return
  if (readFileSync(marker, 'utf8') !== packId) throw new Error('存档初始化尚未完成，请选回原世界包。')
  const file = resolve(directory, 'world.sqlite')
  if (!existsSync(file)) return 'new'
  const db = new DatabaseSync(sqliteFilePath(file), { readOnly: true })
  try {
    const application = readPragmaInteger(db, 'application_id')
    const version = readPragmaInteger(db, 'user_version')
    // SQLite persists the WAL header before the first migration commits.
    // Only the matching initialization marker can vouch for this pristine file.
    if (
      application === 0 &&
      version === 0 &&
      db.prepare('PRAGMA schema_version').get()?.schema_version === 0 &&
      !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()
    )
      return 'new'
    const empty =
      application === WORLD_APPLICATION_ID &&
      version === WORLD_SCHEMA_VERSION &&
      !db
        .prepare(
          'SELECT 1 FROM branches UNION ALL SELECT 1 FROM branch_activations UNION ALL SELECT 1 FROM events LIMIT 1',
        )
        .get()
    return empty ? 'new' : 'activated'
  } finally {
    db.close()
  }
}

/** Called only under the storyline owner. Never claim files in an unrelated nonempty directory. */
export function beginSaveInitialization(directory: string, packId: string): void {
  if (readdirSync(directory).every(name => name === '.runtime-owner.json'))
    writeFileSync(resolve(directory, initializing), packId, { flag: 'wx', flush: true })
}

export function finishSaveInitialization(directory: string): void {
  const marker = resolve(directory, initializing)
  if (existsSync(marker)) unlinkSync(marker)
}

/** Read the saved Manifest without opening a writable WorldStore or migrating old data. */
export async function preflightSave(packPath: string, dataDirectory: string): Promise<SavePreflightResult> {
  const pack = (await compileWorldPackSource(resolve(packPath), [])) as CompiledWorldPackV5
  return preflightCompiledSave(pack, dataDirectory, packPath)
}

/** Reuse the pack compiled against the active Host composition when checking a story snapshot. */
export function preflightCompiledSave(
  pack: CompiledWorldPackV5,
  dataDirectory: string,
  packPath?: string,
): SavePreflightResult {
  const directory = currentWorldDirectory(dataDirectory)
  const databasePath = resolve(directory, 'world.sqlite')
  if (pendingSaveInitialization(directory, pack.packId) === 'new')
    return { title: pack.content.world.title, packHash: pack.packHash, kind: 'new' }
  if (!existsSync(databasePath)) {
    if (existsSync(dataDirectory) && readdirSync(dataDirectory).length > 0) {
      throw new Error('所选存档目录已有数据，但没有 world.sqlite；请选择空目录或有效存档。')
    }
    return { title: pack.content.world.title, packHash: pack.packHash, kind: 'new' }
  }
  const database = new DatabaseSync(sqliteFilePath(databasePath), { readOnly: true })
  try {
    if (readPragmaInteger(database, 'application_id') !== WORLD_APPLICATION_ID)
      throw new Error('存档数据库标识不符，请选择 Perspectra 世界存档。')
    const version = readPragmaInteger(database, 'user_version')
    if (version < 1) throw new Error('存档数据库版本无效，请检查存档或恢复备份。')
    if (version > WORLD_SCHEMA_VERSION && !supportsNoticeSchema(database, version))
      throw new Error(
        `该存档来自更新版本的 Perspectra（数据库版本 ${version}，当前支持 ${WORLD_SCHEMA_VERSION}），请升级后再打开。`,
      )
    const branches = database.prepare('SELECT COUNT(*) AS count FROM branches').get() as { count: number }
    if (branches.count !== 1) throw new Error('当前桌面版只支持单分支存档。')
    const rows = database
      .prepare(
        `
      SELECT m.manifest_json FROM branch_activations a
      JOIN world_manifests m ON m.manifest_hash = a.manifest_hash
    `,
      )
      .all() as Array<{ manifest_json: string }>
    if (rows.length !== 1) throw new Error('存档中缺少唯一的已激活世界。')
    const manifest = JSON.parse(rows[0]!.manifest_json) as {
      schemaVersion?: number
      contentPack?: { packHash?: string }
    }
    if (manifest?.schemaVersion !== 10)
      throw new Error(
        typeof manifest?.schemaVersion === 'number' && manifest.schemaVersion > 10
          ? '存档世界清单版本过高，请升级 Perspectra 后再打开。'
          : '存档世界清单版本已退役或无效，请使用原版本打开。',
      )
    if (manifest.contentPack?.packHash !== pack.packHash) {
      if (!packPath || !pack.scripts?.gameplay || !manifest.contentPack?.packHash)
        throw new Error('所选世界包与存档中的世界不一致；请选回原世界包或创建新存档。')
      const activation = previousActivationPack(
        packPath,
        pack,
        readPluginSet(dataDirectory),
        manifest.contentPack.packHash,
      )
      return {
        title: pack.content.world.title,
        packHash: pack.packHash,
        activationPackHash: activation.packHash,
        kind: 'resume',
      }
    }
    return { title: pack.content.world.title, packHash: pack.packHash, kind: 'resume' }
  } finally {
    database.close()
  }
}
