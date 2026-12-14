import type { DatabaseSync } from 'node:sqlite'

// On large scans node:sqlite spends more time constructing JS strings than reading the rows.
// CAST returns bytes in SQLite's database encoding. Let SQLite decode non-UTF-8 databases.
export function jsonColumn(db: DatabaseSync, name: 'data_json' | 'job_json'): string {
  return db.prepare('PRAGMA encoding').get()?.encoding === 'UTF-8' ? `CAST(${name} AS BLOB) AS ${name}` : name
}

export function jsonText(value: string | Uint8Array): string {
  return typeof value === 'string'
    ? value
    : Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8')
}

export function sameJson(left: string | Uint8Array, right: string | Uint8Array): boolean {
  return left === right || (typeof left !== 'string' && typeof right !== 'string' && Buffer.compare(left, right) === 0)
}
