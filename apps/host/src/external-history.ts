import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sqliteFilePath } from '@perspectra/core/store'
import { readExternalCheckpoints } from './external-checkpoints.ts'

/** 节点备份包含整个数据库，检查所有分支。早于外部账本的旧节点没有这张表。 */
function withLedger<T>(source: DatabaseSync | string, absent: T, read: (db: DatabaseSync) => T): T {
  const db =
    typeof source === 'string'
      ? new DatabaseSync(sqliteFilePath(join(source, 'world.sqlite')), { readOnly: true })
      : source
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='external_action_intents'").get())
      return absent
    return read(db)
  } finally {
    if (typeof source === 'string') db.close()
  }
}

const unsettled = "dispatch <> 'terminal' OR settlement IN ('pending','failed')"
const applied = "json_extract(terminal_json, '$.outcome') IS NOT 'not-executed'"

function hasUnsettled(db: DatabaseSync): boolean {
  return !!db.prepare(`SELECT 1 FROM external_action_intents WHERE ${unsettled} LIMIT 1`).get()
}

export function hasUnsettledExternalActions(source: DatabaseSync | string): boolean {
  return withLedger(source, false, hasUnsettled)
}

type AppliedCapability = { readonly capability: string; readonly version: string }

function appliedCapabilities(db: DatabaseSync): readonly AppliedCapability[] {
  return db
    .prepare(
      `SELECT DISTINCT capability, version FROM external_action_intents
    WHERE dispatch = 'terminal' AND ${applied} ORDER BY capability, version`,
    )
    .all() as unknown as AppliedCapability[]
}

export function appliedExternalCapabilities(source: DatabaseSync | string): readonly AppliedCapability[] {
  return withLedger(source, [], appliedCapabilities)
}

export function unpairedExternalHistory(source: DatabaseSync | string): boolean {
  return withLedger(source, false, db => {
    // 单独的连接没有可验证的节点目录，保留原来的严格拦截和短路查询。
    if (typeof source !== 'string')
      return !!db.prepare(`SELECT 1 FROM external_action_intents WHERE ${unsettled} OR ${applied} LIMIT 1`).get()
    if (hasUnsettled(db)) return true
    const required = appliedCapabilities(db)
    if (!required.length) return false
    let manifest
    try {
      manifest = readExternalCheckpoints(source)
    } catch {
      // 损坏或无法读取的检查点均不能证明外部历史已配对。
      return true
    }
    if (!manifest) return true
    return required.some(
      ({ capability, version }) =>
        !manifest.records.some(record => record.capability === capability && record.version === version),
    )
  })
}

export function assertExternalHistoryPaired(source: DatabaseSync | string): void {
  if (unpairedExternalHistory(source)) throw new TypeError('外部状态尚未配对，不能保存或恢复历史。')
}
