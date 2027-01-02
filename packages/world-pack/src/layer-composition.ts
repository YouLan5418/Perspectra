import { isDeepStrictEqual } from 'node:util'
import {
  compareWorldText,
  hashWorldJson,
  isJsonObject,
  type LocationSpec,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  WORLD_PACK_SOURCE_SCHEMA_VERSION_V5,
  type CompiledWorldPackV5,
  type WorldPackCompiledContentV5,
  type WorldPackComposition,
  type WorldPackInteractionsSource,
  type WorldPackPluginRequirement,
  type WorldPackSourceManifestV5,
} from './contracts.ts'
import { failWorldPackContract } from './diagnostics.ts'
import { parseWorldPackInteractionsSource, parseWorldPackSourceManifestV5 } from './schema.ts'

const manifestFile = 'worldpack.source.json'
const invalid = (path: string, message: string): never =>
  failWorldPackContract('PACK_SOURCE_INVALID', manifestFile, path, message)
const conflict = (field: string, id: string): never => invalid('/' + field, 'conflicting ' + field + ' ID: ' + id)
const ordered = (values: readonly string[]) => [...new Set(values)].sort(compareWorldText)

// Fill the required V5 slots only for schema validation. No synthetic path is ever read or hashed.
export function parseLayerManifest(input: WorldJsonValue) {
  if (!isJsonObject(input)) return invalid('', 'expected a layer manifest')
  const { schemaVersion, sourceSchemaVersion, ...fields } = input
  if (schemaVersion !== undefined && sourceSchemaVersion !== undefined)
    return invalid('/schemaVersion', 'declare only one schema version')
  const version = schemaVersion === undefined ? sourceSchemaVersion : schemaVersion
  const baseOnly = ['worldFile', 'playerSlotFiles', 'presentationFiles', 'reactionFile', 'manifestationFile']
  if (version === 'worldpack-layer/v1') {
    for (const key of baseOnly) if (Object.hasOwn(fields, key)) invalid('/' + key, 'reserved for the base pack')
  } else if (version !== WORLD_PACK_SOURCE_SCHEMA_VERSION_V5) {
    return invalid('/schemaVersion', 'expected worldpack-layer/v1 or worldpack-source/v5')
  }

  const normalized: Record<string, unknown> = { ...fields, sourceSchemaVersion: WORLD_PACK_SOURCE_SCHEMA_VERSION_V5 }
  const absent = new Set<string>()
  for (const key of ['worldFile', 'reactionFile', 'manifestationFile', 'interactionFile']) {
    if (normalized[key] === undefined) {
      absent.add(key)
      normalized[key] = ':' + key
    }
  }
  for (const key of ['locationFiles', 'characterFiles', 'sceneFiles', 'playerSlotFiles', 'presentationFiles']) {
    const list = normalized[key]
    if (list === undefined || (Array.isArray(list) && list.length === 0)) {
      absent.add(key)
      normalized[key] = [':' + key]
    }
  }
  for (const key of [
    'entityFiles',
    'cognitionFiles',
    'memoryFiles',
    'documentFiles',
    'markdownFiles',
    'assetFiles',
    'assertionFiles',
  ])
    if (normalized[key] === undefined) normalized[key] = []
  const parsed = parseWorldPackSourceManifestV5(normalized)
  return {
    ...parsed,
    ...Object.fromEntries([...absent].map(key => [key, key.endsWith('Files') ? [] : ''])),
  }
}

type Grants = NonNullable<WorldPackComposition['operationGrants']>
type Rule = NonNullable<Grants['default']>

function mergeRule(left: Rule, right: Rule, path: string): Rule {
  const allow = ordered([...(left.allow ?? []), ...(right.allow ?? [])])
  const deny = ordered([...(left.deny ?? []), ...(right.deny ?? [])])
  const denied = new Set(deny)
  for (const id of allow) if (denied.has(id)) conflict('operationGrants/' + path, id)
  return {
    ...(left.allow || right.allow ? { allow } : {}),
    ...(left.deny || right.deny ? { deny } : {}),
  }
}

function mergeGrants(left: Grants, right: Grants): Grants {
  const characters = new Map(Object.entries(left.characters ?? {}))
  for (const [id, rule] of Object.entries(right.characters ?? {}))
    characters.set(id, mergeRule(characters.get(id) ?? {}, rule, 'characters/' + id))
  const groups = new Map(Object.entries(left.groups ?? {}))
  for (const [id, rule] of Object.entries(right.groups ?? {})) {
    const old = groups.get(id)
    const members = ordered(rule.members)
    // Combining unequal memberships and unequal rules would grant new rights to unrelated actors.
    if (
      old &&
      !isDeepStrictEqual(ordered(old.members), members) &&
      !isDeepStrictEqual(mergeRule({}, old, id), mergeRule({}, rule, id))
    )
      conflict('operationGrants/groups', id)
    groups.set(id, {
      ...mergeRule(old ?? {}, rule, 'groups/' + id),
      members: ordered([...(old?.members ?? []), ...members]),
    })
  }
  return {
    ...(left.default || right.default
      ? { default: mergeRule(left.default ?? {}, right.default ?? {}, 'default') }
      : {}),
    ...(left.characters || right.characters ? { characters: Object.fromEntries(characters) } : {}),
    ...(left.groups || right.groups ? { groups: Object.fromEntries(groups) } : {}),
  }
}

// The supported exact, caret and lower-bound ranges are closed under non-empty intersection.
function intersectVersions(id: string, left: string, right: string) {
  if (left === right) return left
  const ranges = [left, right].map(version => {
    const floor = version.replace(/^(?:\^|>=)/u, '')
    const parts = floor.split('.').map(Number)
    if (!parts.every(Number.isSafeInteger)) conflict('requiresPlugins', id)
    const fixed = version.startsWith('>=') ? 0 : !version.startsWith('^') ? 3 : parts[0] ? 1 : parts[1] ? 2 : 3
    return { floor, parts, fixed }
  })
  const highest = ranges.sort(
    (a, b) => b.parts[0]! - a.parts[0]! || b.parts[1]! - a.parts[1]! || b.parts[2]! - a.parts[2]!,
  )[0]!
  for (const { parts, fixed } of ranges)
    if (parts.slice(0, fixed).some((value, index) => highest.parts[index] !== value)) conflict('requiresPlugins', id)
  const fixed = Math.max(...ranges.map(range => range.fixed))
  return (fixed === 3 ? '' : fixed ? '^' : '>=') + highest.floor
}

function mergeRequirements(rows: readonly WorldPackPluginRequirement[]) {
  const result = new Map<string, WorldPackPluginRequirement>()
  for (const row of rows) {
    const old = result.get(row.id)
    result.set(
      row.id,
      old
        ? {
            id: row.id,
            version: intersectVersions(row.id, old.version, row.version),
            ...(old.optional && row.optional ? { optional: true } : {}),
          }
        : row,
    )
  }
  return [...result.values()]
}

function selections<T>(field: string, left: Readonly<Record<string, T>>, right: Readonly<Record<string, T>>) {
  for (const [key, value] of Object.entries(right))
    if (Object.hasOwn(left, key) && !isDeepStrictEqual(left[key], value)) conflict(field, key)
  return { ...left, ...right }
}

function mergeManifest(base: WorldPackSourceManifestV5, layer: WorldPackSourceManifestV5): WorldPackSourceManifestV5 {
  if (base.scripts && layer.scripts) conflict('scripts.gameplay', layer.packId)
  return {
    ...base,
    ...(layer.plugins && { plugins: selections('plugins', base.plugins ?? {}, layer.plugins) }),
    ...(layer.services && { services: selections('services', base.services ?? {}, layer.services) }),
    ...(layer.scripts && { scripts: layer.scripts }),
    ...(layer.operationGrants && { operationGrants: mergeGrants(base.operationGrants ?? {}, layer.operationGrants) }),
    ...(layer.requiresPlugins && {
      requiresPlugins: mergeRequirements([...(base.requiresPlugins ?? []), ...layer.requiresPlugins]),
    }),
  }
}

function mergeInteractions(left: WorldPackInteractionsSource, right: WorldPackInteractionsSource) {
  function refs(field: 'packages' | 'definitions') {
    const entries = new Map<string, { id: string; version: number }>()
    for (const ref of [...left[field], ...right[field]]) {
      const old = entries.get(ref.id)
      if (old && old.version !== ref.version) conflict('interactions/' + field, ref.id)
      entries.set(ref.id, ref)
    }
    return [...entries.values()]
  }
  const relationBindings = [...(left.relationBindings ?? []), ...(right.relationBindings ?? [])]
  checkUnique(
    'bindings',
    relationBindings.map(row => row.bindingId),
  )
  return parseWorldPackInteractionsSource({
    schemaVersion: left.schemaVersion,
    packages: refs('packages'),
    definitions: refs('definitions'),
    relationBindings,
  })
}

export function checkUnique(field: string, ids: readonly string[]) {
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) conflict(field, id)
    seen.add(id)
  }
}

function mergeLocations(base: LocationSpec[], additions: LocationSpec[]) {
  const byId = new Map(base.map((row, index) => [row.locationId, index]))
  checkUnique(
    'locations',
    additions.map(row => row.locationId),
  )
  for (const row of additions) {
    const index = byId.get(row.locationId)
    if (index === undefined) {
      base.push(row)
      continue
    }
    const old = base[index]!
    const exits = new Set(row.exits)
    if (
      old.name !== row.name ||
      old.description !== row.description ||
      !row.exits ||
      old.exits?.some(id => !exits.has(id)) ||
      exits.size <= (old.exits?.length ?? 0)
    )
      conflict('locations', row.locationId)
    base[index] = { ...old, exits: ordered([...exits]) }
  }
}

type Content = WorldPackCompiledContentV5
type Rows = {
  locations: LocationSpec[]
  entityFiles: { file: string; input: WorldJsonValue }[]
  interactionSelection: WorldPackInteractionsSource
} & { [Key in 'characters' | 'scenes' | 'cognition' | 'memory' | 'documents' | 'markdown']: Content[Key][number][] } & {
  [Key in 'assets' | 'acceptanceAssertions']: CompiledWorldPackV5[Key][number][]
}

export async function composeLayers(
  manifest: WorldPackSourceManifestV5,
  base: Rows,
  directories: readonly string[],
  read: (
    directory: string,
  ) => Promise<{ manifest: WorldPackSourceManifestV5; rows: Rows; files: CompiledWorldPackV5['assets'] }>,
) {
  if (directories.length > 32)
    failWorldPackContract('PACK_LIMIT_EXCEEDED', 'compile-options', '/layers', 'must contain at most 32 layers')
  const ids = new Set([manifest.packId])
  const composedLayers = []
  const paths = new Set([...base.assets, ...base.markdown].map(row => row.path.toLowerCase()))
  checkUnique(
    'locations',
    base.locations.map(row => row.locationId),
  )
  // Keep even an empty row for reference validation, but let an explicit seed fill an empty slot.
  const cognition = new Map<string, Content['cognition'][number]>()
  const hasCognition = (row: Content['cognition'][number]) =>
    Object.values(row).some(value => Array.isArray(value) && value.length)
  function addCognition(rows: Rows['cognition']) {
    for (const row of rows) {
      const old = cognition.get(row.characterId)
      if (old && hasCognition(old) && hasCognition(row)) conflict('cognition', row.characterId)
      if (!old || hasCognition(row)) cognition.set(row.characterId, row)
    }
  }
  addCognition(base.cognition)
  function append<T>(field: string, target: T[], rows: T[], id: (row: T) => string) {
    target.push(...rows)
    checkUnique(field, target.map(id))
  }
  for (const directory of directories) {
    const { manifest: layer, rows, files } = await read(directory)
    const { packId, packVersion } = layer
    if (ids.has(packId)) conflict('packId', packId)
    ids.add(packId)
    manifest = mergeManifest(manifest, layer)
    for (const row of [...rows.markdown, ...rows.assets]) {
      const key = row.path.toLowerCase()
      if (paths.has(key)) conflict('markdown/assets', row.path)
      paths.add(key)
    }
    mergeLocations(base.locations, rows.locations)
    base.entityFiles.push(...rows.entityFiles)
    append('characters', base.characters, rows.characters, row => row.characterId)
    append('scenes', base.scenes, rows.scenes, row => row.sceneId)
    append('documents', base.documents, rows.documents, row => row.documentId)
    append('memory', base.memory, rows.memory, row => row.characterId)
    append('acceptanceAssertions', base.acceptanceAssertions, rows.acceptanceAssertions, row => row.assertionId)
    addCognition(rows.cognition)
    base.assets.push(...rows.assets)
    base.markdown.push(...rows.markdown)
    base.interactionSelection = mergeInteractions(base.interactionSelection, rows.interactionSelection)
    const packHash = hashWorldJson('world-pack-layer/v1', { manifest: layer, files })
    composedLayers.push({ packId, packVersion, packHash })
  }
  base.cognition = [...cognition.values()]
  base.assets.sort((a, b) => compareWorldText(a.path, b.path))
  base.markdown.sort((a, b) => compareWorldText(a.path, b.path))
  return { manifest, composedLayers }
}
