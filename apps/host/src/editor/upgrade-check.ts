import { copyFileSync, existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { readStoredBranchIdentity, WorldStore } from '@perspectra/core/store'
import { entityHistoryReader } from '../runtime/creator-history.ts'
import { pendingExternalActions } from '../runtime/creator-queries.ts'
import { assembleRoleplay } from '../official-bundle.ts'
import { inspectPackUpgrade } from '../runtime/pack-upgrade.ts'
import { PLUGIN_SET_FILE } from '../runtime/plugin-set.ts'
import { preflightSave } from '../save-preflight.ts'
import { currentWorldDirectory } from '../tail-storage.ts'

// Core paths contain author-defined identifiers, including private facts. Keep only the schema prefix.
function issuePath(path: string) {
  const [section, collection] = path.split('.', 2)
  if (section === 'contentPack' && ['initialFacts', 'documents', 'packId'].includes(collection ?? ''))
    return section + '.' + collection
  return section && /^[a-zA-Z]+$/u.test(section) ? section : 'manifest'
}

function stamp(file: string) {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile()) throw new Error('存档文件无效。')
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
}

class UpgradeCheckError extends Error {}

async function withSaveCopy<T>(saveDirectory: string, failure: string, read: (directory: string) => Promise<T> | T) {
  try {
    const directory = currentWorldDirectory(saveDirectory)
    const database = join(directory, 'world.sqlite')
    if (!existsSync(database)) throw new UpgradeCheckError('未找到可升级的存档，请选择已有的故事线目录。')
    // Even a read-only SQLite open can create WAL sidecars. Stage only the selected database,
    // its committed WAL and the logical storyline's compatibility record, never memory or other saves.
    const files = [database, database + '-wal', join(saveDirectory, PLUGIN_SET_FILE)]
    const before = files.map(stamp)
    function assertStable() {
      if (
        existsSync(database + '-journal') ||
        existsSync(join(directory, '.world-initializing')) ||
        currentWorldDirectory(saveDirectory) !== directory ||
        files.some((file, index) => stamp(file) !== before[index])
      )
        throw new UpgradeCheckError('存档尚未初始化完成或正在变化，请关闭游戏后重试。')
    }
    assertStable()
    const dataDirectory = mkdtempSync(join(tmpdir(), 'perspectra-upgrade-check-'))
    try {
      files.forEach((file, index) => {
        if (before[index]) copyFileSync(file, join(dataDirectory, basename(file)))
      })
      assertStable()
      const result = await read(dataDirectory)
      assertStable()
      return result
    } finally {
      rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 })
    }
  } catch (error) {
    if (error instanceof UpgradeCheckError) throw error
    throw new Error(failure)
  }
}

export function inspectSavedActions(saveDirectory: string, entityId?: string) {
  return withSaveCopy(saveDirectory, '读取存档失败，请检查故事线目录是否完整。', directory => {
    const path = join(directory, 'world.sqlite')
    const { address } = readStoredBranchIdentity(path)
    const store = new WorldStore(path)
    try {
      const { headSeq } = store.head(address)
      const pending = pendingExternalActions(store, address)
      if (!entityId) return { headSeq, pendingExternalActions: pending }
      const read = entityHistoryReader(entityId)
      const history = store.readEvents(address, headSeq).flatMap(event => {
        const change = read(event)
        return change ? [{ seq: event.seq, eventType: event.eventType, ...change }] : []
      })
      if (!history.length) throw new UpgradeCheckError('未找到该物品的流转记录。')
      return { headSeq, pendingExternalActions: pending, entityId, history }
    } finally {
      store.close()
    }
  })
}

export function checkSaveUpgrade(packPath: string, saveDirectory: string, layers: readonly string[]) {
  return withSaveCopy(saveDirectory, '升级预检失败，请检查世界包、扩展层和存档是否完整。', async dataDirectory => {
    const options = { packPath: resolve(packPath), dataDirectory, layers: layers.map(layer => resolve(layer)) }
    const { compatible, plan, issues } = await inspectPackUpgrade({ ...options, composition: assembleRoleplay() })
    const { kind, fromPackHash, toPackHash, fromManifestHash, toManifestHash, revisionId } = plan
    if (compatible) {
      const result = await preflightSave(options.packPath, dataDirectory, {
        allowUpgrade: true,
        layers: options.layers,
      })
      if (result.activePackHash !== fromPackHash || result.packHash !== toPackHash)
        throw new UpgradeCheckError('预检期间世界包或存档已改变，请重新检查。')
    }
    return {
      compatible,
      kind,
      fromPackHash,
      toPackHash,
      fromManifestHash,
      toManifestHash,
      revisionId,
      ...(compatible && kind === 'unchanged' && { message: '当前已是相同修订，无需升级。' }),
      issues: issues.map(({ code, path }) => ({ code, path: issuePath(path) })),
    }
  })
}
