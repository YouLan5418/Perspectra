import { parseWorldPackEntitiesSourceV2 } from '@perspectra/world-pack'

export type EntityRow = Record<string, unknown>
export type EntityDocument = { file: string; doc: EntityRow }
export type EntityCharacter = { characterId: string; initialLocationId?: string | null }
export type ParsedEntityDocument = {
  file: string
  entities: readonly EntityRow[]
  templates: readonly EntityRow[]
}

function object(value: unknown): EntityRow | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as EntityRow) : undefined
}

/** Match the compiler's cross-file inference without changing the authored documents. */
function inferEntityLocations(documents: readonly EntityDocument[], characters: readonly EntityCharacter[]) {
  const copied = documents.map(({ file, doc }) => ({
    file,
    doc: {
      ...doc,
      entities: Array.isArray(doc.entities) ? doc.entities.map(value => ({ ...object(value) })) : doc.entities,
    },
  }))
  const rows = copied.flatMap(({ doc }) => (Array.isArray(doc.entities) ? (doc.entities as EntityRow[]) : []))
  if (!rows.some(row => row.locationId === undefined)) return copied
  const byId = new Map(rows.map(row => [String(row.entityId), row]))
  const heldAt = new Map(characters.map(row => [row.characterId, row.initialLocationId ?? undefined]))
  function location(row: EntityRow | undefined, depth: number): unknown {
    if (!row || depth > 4) return undefined
    if (row.locationId !== undefined) return row.locationId
    const parent = object(row.parent)
    if (!parent || typeof parent.id !== 'string') return undefined
    if (parent.kind === 'location') return parent.id
    if (parent.kind === 'character') return heldAt.get(parent.id)
    if (parent.kind === 'entity') return location(byId.get(parent.id), depth + 1)
    return undefined
  }
  for (const row of rows) {
    if (row.locationId !== undefined) continue
    const id = location(row, 0)
    if (typeof id === 'string') row.locationId = id
  }
  return copied
}

export function parseEntityDocuments(
  documents: readonly EntityDocument[],
  characters: readonly EntityCharacter[],
): ParsedEntityDocument[] {
  return inferEntityLocations(documents, characters).map(({ file, doc }) => {
    const parsed = parseWorldPackEntitiesSourceV2(doc, file)
    return {
      file,
      entities: parsed.entities as readonly EntityRow[],
      templates: (parsed.templates ?? []) as readonly EntityRow[],
    }
  })
}

export function entityLocations(
  documents: readonly ParsedEntityDocument[],
  characters: readonly EntityCharacter[],
): Map<string, string> {
  const rows = documents.flatMap(({ entities }) => entities)
  const byId = new Map(rows.map(row => [String(row.entityId), row]))
  const heldAt = new Map(characters.map(row => [row.characterId, row.initialLocationId ?? undefined]))
  const result = new Map<string, string>()
  const resolving = new Set<string>()
  function location(row: EntityRow | undefined, depth: number): string | undefined {
    if (!row || depth > 4) return undefined
    const id = String(row.entityId)
    if (resolving.has(id)) return undefined
    resolving.add(id)
    try {
      const explicit = typeof row.locationId === 'string' ? row.locationId : undefined
      const parent = object(row.parent)
      if (!parent || typeof parent.id !== 'string') return explicit
      if (parent.kind === 'location') return parent.id
      if (parent.kind === 'character') return heldAt.get(parent.id) || explicit
      if (parent.kind === 'entity') return location(byId.get(parent.id), depth + 1) || explicit
      return explicit
    } finally {
      resolving.delete(id)
    }
  }
  for (const row of rows) {
    const id = String(row.entityId)
    const place = location(row, 0)
    if (place) result.set(id, place)
  }
  return result
}

/** Validate relations that span entity files before publishing a single-record save. */
export function validateEntityDocuments(
  documents: readonly EntityDocument[],
  characters: readonly EntityCharacter[],
  locationIds: ReadonlySet<string>,
  changedEntityId?: string,
) {
  const parsed = parseEntityDocuments(documents, characters)
  const rows = parsed.flatMap(({ entities }) => entities)
  const byId = new Map<string, EntityRow>()
  for (const row of rows) {
    const id = String(row.entityId)
    if (byId.has(id)) throw new TypeError('实体标识重复：' + id)
    byId.set(id, row)
  }
  const templateIds = new Set<string>()
  const templates = parsed.flatMap(({ templates: entries }) => entries)
  if (templates.length > 128) throw new TypeError('物品模板不能超过 128 个')
  for (const template of templates) {
    const id = String(template.templateId)
    if (templateIds.has(id)) throw new TypeError('物品模板标识重复：' + id)
    templateIds.add(id)
  }
  const characterIds = new Set(characters.map(row => row.characterId))
  const children = new Map<string, number>()
  const parentById = new Map<string, string>()
  for (const row of rows) {
    const id = String(row.entityId)
    if (typeof row.locationId !== 'string' || !locationIds.has(row.locationId))
      throw new TypeError('物品「' + id + '」的起始地点不存在')
    if (row.templateId !== undefined && !templateIds.has(String(row.templateId)))
      throw new TypeError('物品「' + id + '」引用了未知模板：' + String(row.templateId))
    const parent = object(row.parent)
    if (!parent) continue
    if (parent.kind === 'location') {
      if (parent.id !== row.locationId) throw new TypeError('物品「' + id + '」的地点与父地点不一致')
      continue
    }
    if (parent.kind === 'character') {
      if (!characterIds.has(String(parent.id))) throw new TypeError('物品「' + id + '」的保管人不存在')
      continue
    }
    if (parent.kind !== 'entity') throw new TypeError('物品「' + id + '」的父级类型无效')
    const parentId = String(parent.id)
    const count = (children.get(parentId) ?? 0) + 1
    if (count > 64) throw new TypeError('容器直接子物品不能超过 64 个')
    children.set(parentId, count)
    parentById.set(id, parentId)
  }
  for (const row of rows) {
    const id = String(row.entityId)
    let parentId = parentById.get(id)
    let depth = 0
    const seen = new Set([id])
    while (parentId !== undefined) {
      if (seen.has(parentId)) throw new TypeError('物品容器关系不能成环：' + id)
      seen.add(parentId)
      depth++
      const parent = byId.get(parentId)
      if (!parent || !parent.access) throw new TypeError('上层物品不存在或不是容器：' + parentId)
      parentId = parentById.get(parentId)
    }
    if (depth > 4 || (row.access !== undefined && depth >= 4)) throw new TypeError('物品容器嵌套超过四层')
  }
  if (changedEntityId) {
    const row = byId.get(changedEntityId)
    const parent = row && object(row.parent)
    if (row && parent) {
      let expected: string | undefined
      if (parent.kind === 'location') expected = String(parent.id)
      else if (parent.kind === 'character')
        expected = characters.find(character => character.characterId === parent.id)?.initialLocationId ?? undefined
      else if (parent.kind === 'entity') expected = entityLocations(parsed, characters).get(String(parent.id))
      if (expected && row.locationId !== expected)
        throw new TypeError('物品的起始地点必须与保管人或上层容器所在地点一致')
    }
  }
  return { parsed, rows, templates, locations: entityLocations(parsed, characters) }
}

export function accessValue(value: unknown): string {
  const row = object(value)
  if (!row || typeof row.open !== 'boolean' || typeof row.transparent !== 'boolean') return ''
  return (row.open ? 'open' : 'closed') + '-' + (row.transparent ? 'transparent' : 'opaque')
}

export function accessSource(value: string): { open: boolean; transparent: boolean } | undefined {
  if (!value) return undefined
  const match = /^(closed|open)-(opaque|transparent)$/.exec(value)
  if (!match) throw new TypeError('容器状态无效：' + value)
  return { open: match[1] === 'open', transparent: match[2] === 'transparent' }
}
