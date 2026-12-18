import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue } from '../chat/value.ts'

// Identify sparse columns of repeated records from this grant alone. Their neutral
// template contains nulls, never an earlier role's state. Arrays stay atomic.
function sparseRecord(value: WorldJsonObject) {
  const columns = new Map<string, { empty: number; total: number }>()
  function visit(node: WorldJsonObject, depth: number) {
    for (const [key, v] of Object.entries(node)) {
      const child = objectValue(v)
      if (child) visit(child, depth + 1)
      else if (depth > 0) {
        const id = depth + ':' + key
        const counts = columns.get(id) ?? { empty: 0, total: 0 }
        counts.total++
        if (v === null) counts.empty++
        columns.set(id, counts)
      }
    }
  }
  visit(value, 0)
  const sparse = new Set([...columns].filter(([, c]) => c.empty >= 2 && c.empty * 2 >= c.total).map(([id]) => id))
  if (!sparse.size) return
  const updates: WorldJsonValue[] = []
  function template(node: WorldJsonObject, path: string[]): WorldJsonObject {
    return Object.fromEntries(
      Object.entries(node).map(([key, v]) => {
        const child = objectValue(v)
        if (child) return [key, template(child, [...path, key])]
        if (v !== null && !Array.isArray(v) && sparse.has(path.length + ':' + key)) {
          updates.push([[...path, key], v])
          return [key, null]
        }
        return [key, v]
      }),
    )
  }
  return { base: template(value, []), updates }
}

// The author projection is arbitrary JSON. Share a value only with a *current*, same-holder
// status in the same module. Stale observations, unknown extensions and distinct labels survive.
export function gameplayText(gameplay: WorldJsonValue | undefined, actor: string) {
  if (!Array.isArray(gameplay)) return gameplay === undefined ? {} : { gameplay }
  const now: WorldJsonObject[] = []
  const lists: WorldJsonObject[] = []
  const modules = gameplay.map(value => {
    const module = objectValue(value)
    if (!module || !Array.isArray(module.known) || typeof module.moduleId !== 'string' || !module.known.length)
      return value
    const state = objectValue(module.state)
    const base = { ...state }
    const live: Record<string, Record<string, WorldJsonValue>> = {}
    const labels: Record<string, WorldJsonValue[]> = {}
    const others: WorldJsonObject[] = []
    const templates: WorldJsonObject[] = []
    const updates: WorldJsonValue[] = []
    const streams: WorldJsonObject[] = []
    const exceptions: WorldJsonValue[] = []
    const grouped = new Map<string, WorldJsonValue[]>()
    for (const raw of module.known) {
      const row = objectValue(raw)
      if (
        !row ||
        typeof row.key !== 'string' ||
        typeof row.label !== 'string' ||
        typeof row.current !== 'boolean' ||
        !(row.holderId === null || typeof row.holderId === 'string') ||
        row.value === undefined ||
        Object.keys(row).length !== 5
      )
        return value
      const { key, label, holderId, current } = row
      const scope = holderId === null ? 'public' : holderId === actor ? 'self' : undefined
      const source = scope && objectValue(state?.[scope])
      if (
        scope &&
        source &&
        current &&
        Object.hasOwn(source, key) &&
        JSON.stringify(row.value) === JSON.stringify(source[key])
      ) {
        ;(labels[scope] ??= []).push([key, label])
        // Keep short, frequently changing values together at the end. Large structures are
        // rendered from the fresh grant too, never accumulated in the character's history.
        const nested = objectValue(row.value)
        const size = JSON.stringify(row.value).length
        const sparse = nested && size > 256 ? sparseRecord(nested) : undefined
        if (Array.isArray(row.value) || size <= 32 || sparse) {
          if (base[scope] === source) base[scope] = { ...source }
          delete (base[scope] as Record<string, WorldJsonValue>)[key]
          if (Array.isArray(row.value)) {
            streams.push({ moduleId: module.moduleId, scope, key, entries: row.value })
          } else if (sparse) {
            templates.push({ scope, key, base: sparse.base })
            if (sparse.updates.length) updates.push({ scope, key, entries: sparse.updates })
          } else {
            const container = (live[scope] ??= Object.create(null) as Record<string, WorldJsonValue>)
            container[key] = row.value
          }
        }
      } else {
        const id = JSON.stringify([key, label])
        let rows = grouped.get(id)
        if (!rows) {
          rows = []
          grouped.set(id, rows)
          others.push({ key, label, rows })
        }
        rows.push([holderId, current, row.value])
      }
    }
    // Only current rows with unique holders can share a default. Keep stale, mixed
    // or composite observations verbatim, including their individual validity flags.
    const groups = others.map((entry, index) => {
      const rows = entry.rows as [string | null, boolean, WorldJsonValue][]
      if (
        rows.length < 4 ||
        rows.some(([id, current]) => !current || id === null) ||
        new Set(rows.map(([id]) => id)).size !== rows.length
      )
        return entry
      const counts = new Map<WorldJsonValue, number>()
      for (const [, , v] of rows) {
        if ((typeof v === 'object' && v !== null) || (typeof v === 'string' && v.length > 32)) continue
        const n = (counts.get(v) ?? 0) + 1
        if (n > rows.length / 2) {
          for (const [holder, , actual] of rows) if (actual !== v) exceptions.push([index + 1, holder, actual])
          return { key: entry.key!, label: entry.label!, group: index + 1, holders: rows.map(([id]) => id), default: v }
        }
        counts.set(v, n)
      }
      return entry
    })
    // Commit only after every row has passed validation. Unknown modules stay intact.
    lists.push(...streams)
    if (Object.keys(live).length || updates.length || exceptions.length)
      now.push({
        moduleId: module.moduleId,
        ...live,
        ...(updates.length ? { updates } : {}),
        ...(exceptions.length ? { exceptions } : {}),
      })
    return {
      ...module,
      known: { ...labels, ...(groups.length ? { others: groups } : {}), ...(templates.length ? { templates } : {}) },
      ...(state ? { state: base } : {}),
    }
  })
  return {
    gameplay: modules,
    ...(lists.length ? { gameplayLists: lists } : {}),
    ...(now.length ? { gameplayNow: now } : {}),
  }
}

export const gameplayNote =
  'gameplayLists 按 moduleId、scope、key 分组，同组 entries 按出现顺序拼接就是本次可见的完整列表，不沿用旧请求。' +
  'gameplay 各模块 known.public/self 为你已确认的 [键,含义]，值见同模块 state 和末尾 gameplayNow 的 public（公共）或 self（本人）。known.templates 是稀疏状态模板，按同模块、scope 和 key 合入 gameplayNow.updates 的 [路径数组,现值]，覆盖模板空值后才是现状。known.others 的 rows 各行为 [持有人或null,是否仍有效,上次确认值]，false 不代表现状。holders 全部有效，共用 default，但 gameplayNow.exceptions 中的 [group,持有人,现值] 优先。'
