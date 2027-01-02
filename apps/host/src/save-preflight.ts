import {
  readPragmaInteger,
  readStoredBranchIdentity,
  classifyManifestUpgrade,
  type StoredBranchIdentity,
  type ManifestUpgradeKind,
  type ManifestUpgradeIssue,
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
import { readGameplaySnapshot } from './runtime/gameplay-preflight.ts'
import { adaptCompiledWorldPack, compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'

export interface SavePreflightUpgradeSummary {
  readonly kind: ManifestUpgradeKind
  readonly compatible: boolean
  readonly fromPackHash: string
  readonly toPackHash: string
  readonly fromManifestHash: string
  readonly toManifestHash: string
  readonly revisionId: string
  readonly issues: readonly ManifestUpgradeIssue[]
}
interface PreflightOptions {
  readonly allowUpgrade?: boolean
  readonly layers?: readonly string[]
}
export interface SavePreflightResult {
  readonly title: string
  /** The currently selected, independently compiled package. */
  readonly packHash: string
  /** Only present for an exact managed v1 representation change. Saved instances retain this identity. */
  readonly activationPackHash?: string
  readonly kind: 'new' | 'resume'
  readonly worldId?: string
  readonly activePackHash?: string
  readonly activeManifestHash?: string
  readonly revisionCount?: number
  readonly upgrade?: SavePreflightUpgradeSummary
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
export async function preflightSave(
  packPath: string,
  dataDirectory: string,
  options?: PreflightOptions,
): Promise<SavePreflightResult> {
  const pack = await compileWorldPackSource(resolve(packPath), [], options)
  const result = preflightCompiledSave(pack, dataDirectory, packPath, options)
  if (result.upgrade) {
    const { assembleRoleplay } = await import('./official-bundle.ts')
    const { inspectPackUpgrade } = await import('./runtime/pack-upgrade.ts')
    const report = await inspectPackUpgrade({
      packPath,
      dataDirectory,
      composition: assembleRoleplay(),
      ...(options?.layers && { layers: options.layers }),
    })
    if (!report.compatible) throw new Error('世界包升级不兼容，' + report.issues[0]!.message)
    if (
      report.compiled.manifestHash !== result.upgrade.toManifestHash ||
      report.identity.activeManifestHash !== result.activeManifestHash
    )
      throw new Error('预检期间世界包或存档已改变，请重新检查。')
  }
  return result
}

export function readSaveIdentity(database: DatabaseSync) {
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
  return readStoredBranchIdentity(database)
}

export function planCompiledUpgrade(database: DatabaseSync, identity: StoredBranchIdentity, pack: CompiledWorldPackV5) {
  const snapshot = readGameplaySnapshot(database, identity)
  const binding = snapshot.manifest.playerBindings[0]
  if (!binding) throw new Error('存档缺少玩家绑定。')
  const compiled = adaptCompiledWorldPack(pack, {
    address: identity.address,
    principalId: binding.principalId,
    sessionId: binding.sessionId,
  })
  const plan = classifyManifestUpgrade(snapshot.manifest, compiled.manifest, snapshot.events)
  return { snapshot, compiled, plan }
}

/** Only an exact reconstruction can keep a managed v1 world on its original revision. */
export function managedActivation(
  packPath: string,
  pack: CompiledWorldPackV5,
  directory: string,
  identity: StoredBranchIdentity,
) {
  if (identity.revisionCount !== 1 || !pack.scripts?.gameplay || identity.packId !== pack.packId) return
  const saved = readPluginSet(directory)
  try {
    return previousActivationPack(packPath, pack, saved, identity.activePackHash)
  } catch (error) {
    if (!(error instanceof TypeError && error.message.startsWith('所选世界包与存档中的世界不一致'))) throw error
    return
  }
}

/** Reuse the pack compiled against the active Host composition when checking a story snapshot. */
export function preflightCompiledSave(
  pack: CompiledWorldPackV5,
  dataDirectory: string,
  packPath?: string,
  options?: PreflightOptions,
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
    database.exec('BEGIN')
    const identity = readSaveIdentity(database)
    const { activePackHash, activeManifestHash, revisionCount } = identity
    const resume = {
      title: pack.content.world.title,
      packHash: pack.packHash,
      kind: 'resume' as const,
      worldId: identity.address.worldId,
      activePackHash,
      activeManifestHash,
      revisionCount,
    }
    if (activePackHash === pack.packHash) return resume
    const activation = packPath && managedActivation(packPath, pack, dataDirectory, identity)
    if (activation) return { ...resume, activationPackHash: activation.packHash }
    if (options?.allowUpgrade !== true) throw new Error('所选世界包与存档中的世界不一致；请选回原世界包或创建新存档。')
    if (identity.packId !== pack.packId) throw new Error('所选世界包与存档中的世界不一致；不同世界包不能升级同一存档。')
    if (pendingSaveInitialization(directory, pack.packId)) throw new Error('初始化中的世界须使用创建时的世界包。')
    const { plan } = planCompiledUpgrade(database, identity, pack)
    const { kind, compatible, fromPackHash, toPackHash, fromManifestHash, toManifestHash, revisionId, issues } = plan
    if (!compatible) throw new Error('世界包升级不兼容，' + issues[0]!.path + ' ' + issues[0]!.message)
    return {
      ...resume,
      upgrade: { kind, compatible, fromPackHash, toPackHash, fromManifestHash, toManifestHash, revisionId, issues },
    }
  } finally {
    database.close()
  }
}
