import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue } from '../chat/value.ts'

const json = (value: unknown) => JSON.stringify(value)
const scalar = (value: unknown) =>
  value === null ||
  typeof value === 'boolean' ||
  typeof value === 'number' ||
  (typeof value === 'string' && value.length <= 32)

function statement(rows: [string, string][]) {
  const counts = new Map<string, number>()
  for (const [, value] of rows) counts.set(value, (counts.get(value) ?? 0) + 1)
  if (counts.size === 1) return '全部=' + rows[0]![1]
  const common = [...counts].find(([, n]) => n > rows.length / 2)?.[0]
  const lines = rows.filter(([, v]) => v !== common).map(([id, v]) => json(id) + '=' + v)
  if (common !== undefined) lines.push('其余=' + common)
  return lines.join('，')
}

// A flat table can share column headings. Keep arbitrary nested author data intact.
function table(value: WorldJsonValue) {
  const source = objectValue(value)
  if (!source) return
  const ids = Object.keys(source).sort()
  if (ids.length < 4) return
  const rows = ids.map(id => objectValue(source[id]))
  const first = rows[0]
  if (!first) return
  const cols = Object.keys(first).filter(
    key => rows.every(r => r && Object.hasOwn(r, key) && scalar(r[key])) && rows.some(r => typeof r![key] !== 'string'),
  )
  if (!cols.length) return
  const names = ids.map((id, i) => {
    const detail = Object.fromEntries(Object.entries(rows[i]!).filter(([key]) => !cols.includes(key)))
    return json(id) + (Object.keys(detail).length ? ' ' + json(detail) : '')
  })
  return {
    names: names.join('\n'),
    cols: json(cols),
    values: statement(ids.map((id, i) => [id, json(cols.map(key => rows[i]![key]))])),
  }
}

type Known = { key: string; label: string; holderId: string | null; current: boolean; value: WorldJsonValue }
function known(value: WorldJsonValue): value is Known {
  const row = objectValue(value)
  return (
    !!row &&
    Object.keys(row).length === 5 &&
    typeof row.key === 'string' &&
    typeof row.label === 'string' &&
    (row.holderId === null || typeof row.holderId === 'string') &&
    typeof row.current === 'boolean' &&
    row.value !== undefined
  )
}

/** Derive both the roster and its current statements from one authorization. No remembered defaults. */
export function gameplaySections(gameplay: WorldJsonValue, actor: unknown) {
  const roster: string[] = [],
    singles: string[] = [],
    groups: string[] = []
  const modules = Array.isArray(gameplay)
    ? gameplay.toSorted((a, b) => {
        const x = String(objectValue(a)?.moduleId),
          y = String(objectValue(b)?.moduleId)
        return x < y ? -1 : x > y ? 1 : 0
      })
    : [gameplay]
  for (const value of modules) {
    const module = objectValue(value)
    if (!module || typeof module.moduleId !== 'string' || !Array.isArray(module.known) || !module.known.every(known)) {
      roster.push(json(value))
      continue
    }
    const { known: entries, ...info } = module
    const state = objectValue(module.state)
    const remainder = { ...state }
    const lines: string[] = []
    const peers = new Map<string, Known[]>()
    for (const row of entries) {
      const { key, holderId, current, label, value: v } = row
      const scope = holderId === null ? 'public' : holderId === actor ? 'self' : undefined
      const field = json(key) + '（' + label + '）'
      const title =
        json(module.moduleId) +
        ' ' +
        (scope === 'self' ? '本人' : scope ? '公共' : '他人') +
        (current ? '当前' : '失效，仅上次确认') +
        ' ' +
        field
      const source = scope && objectValue(state?.[scope])
      if (scope && source && current && Object.hasOwn(source, key) && json(v) === json(source[key])) {
        if (remainder[scope] === source) remainder[scope] = { ...source }
        delete (remainder[scope] as Record<string, unknown>)[key]
        const grid = table(v)
        if (grid) {
          lines.push(title + ' 名录，列为' + grid.cols + '\n' + grid.names)
          groups.push(title + ' ' + grid.cols + ' ' + grid.values)
        } else if (scalar(v)) singles.push(title + '=' + json(v))
        else lines.push(title + '=' + json(v))
      } else if (!scope && scalar(v)) {
        const id = json([key, label, current])
        if (!peers.has(id)) peers.set(id, [])
        peers.get(id)!.push(row)
      } else singles.push(title + ' ' + json(holderId) + '=' + json(v))
    }
    for (const rows of peers.values()) {
      const { key, label, current } = rows[0]!
      const title =
        json(module.moduleId) + ' ' + (current ? '当前' : '失效，仅上次确认') + ' ' + json(key) + '（' + label + '）'
      const values = rows
        .map((r): [string, string] => [r.holderId!, json(r.value)])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      if (values.length < 4 || new Set(values.map(([id]) => id)).size !== values.length)
        for (const [id, v] of values) singles.push(title + ' ' + json(id) + '=' + v)
      else {
        lines.push(title + ' 角色名录 ' + json(values.map(([id]) => id)))
        groups.push(title + ' ' + statement(values))
      }
    }
    roster.push(json(state ? { ...info, state: remainder } : info), ...lines.sort())
  }
  return { roster: roster.join('\n') || '无', current: [...singles.sort(), ...groups.sort()].join('\n') }
}
