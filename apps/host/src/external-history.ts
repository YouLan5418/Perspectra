import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sqliteFilePath } from '@perspectra/core/store'

/** A snapshot copies the whole SQLite file. Absence of an optional provider is not proof
 * that it never wrote to the external game. Do not materialize receipt bodies or replay events. */
export function unpairedExternalHistory(source: DatabaseSync | string): boolean {
  if (typeof source === 'string') {
    const db = new DatabaseSync(sqliteFilePath(join(source, 'world.sqlite')), { readOnly: true })
    try {
      return unpairedExternalHistory(db)
    } finally {
      db.close()
    }
  }
  // Immutable nodes from before the external ledger have no table to query.
  if (!source.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='external_action_intents'").get())
    return false
  return !!source
    .prepare(
      `
    SELECT 1 FROM external_action_intents
    WHERE dispatch <> 'terminal' OR settlement IN ('pending','failed')
       OR json_extract(terminal_json, '$.outcome') IS NOT 'not-executed'
    LIMIT 1
  `,
    )
    .get()
}

export function assertExternalHistoryPaired(source: DatabaseSync | string): void {
  if (unpairedExternalHistory(source)) throw new TypeError('外部状态尚未配对，不能保存或恢复历史。')
}
