import type { WorldPackComposition } from './contracts.ts'
import { checkUnique, composeLayers, parseLayerManifest } from './layer-composition.ts'
import { rawHash } from './asset-hash.ts'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  canonicalizeWorldJson,
  compareWorldText,
  deterministicId,
  hashWorldJson,
  isJsonObject,
  CONTEXT_PROFILES,
  RUNTIME_REGISTRY_LOCKS,
  BASIC_VOCABULARY_LOCKS,
  type InteractionCatalogV3,
  type EntitySpec,
  type LocationSpec,
  type WorldHash,
  type WorldEventDraft,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  characterInteractionManifestRegistries,
  initialAttentionEvents,
  type CompiledWorldManifestV10,
  type CompiledWorldSpec,
  type ContentPackCharacterSpecV2,
  type ContentPackManifestBindingV2,
  type SceneSpecV2,
} from '@perspectra/core/kernel'
import {
  WORLD_PACK_CORE_PROFILES,
  WORLD_PACK_COMPILER_ID,
  WORLD_PACK_COMPILED_SCHEMA_VERSION_V5,
  WORLD_PACK_COMPILER_CONTRACT_VERSION_V5,
  WORLD_PACK_COMPILER_VERSION_V5,
  WORLD_PACK_LIMITS_PROFILE_V2,
  type CompiledWorldPackV5,
  type WorldPackPluginRequirement,
  type WorldPackSourceManifestV5,
  type WorldPackCompileOptionsV5,
  type WorldPackCompiledContentV5,
  type WorldPackEntitySourceV2,
  type WorldPackCharacterSourceV3,
  type WorldPackAcceptanceAssertion,
  type WorldPackAssetLock,
  type WorldPackCharacterCognitionSourceV2,
  type WorldPackCharacterMemorySourceV2,
  type WorldPackCharacterSourceV2,
  type WorldPackDocumentSourceV2,
  type WorldPackMarkdownContent,
  type WorldPackPlayerSlotSource,
  type WorldPackPluginLock,
  type WorldPackRuntimeOptions,
  type WorldPackSceneSourceV2,
  type WorldPackReactionSource,
  type WorldPackManifestationSource,
} from './contracts.ts'
import { failWorldPackContract } from './diagnostics.ts'
import {
  parseWorldPackAssertionsSource,
  compileInteractionCatalog,
  parseWorldPackCharactersSourceV3,
  parseWorldPackCognitionSourceV2,
  parseWorldPackDocumentsSourceV2,
  parseWorldPackEntitiesSourceV2,
  parseWorldPackInteractionsSource,
  parseWorldPackLocationsSource,
  parseWorldPackMemorySourceV2,
  parseWorldPackPlayerSlotsSource,
  parseWorldPackPresentationSource,
  parseWorldPackScenesSourceV2,
  parseWorldPackSourceManifestV5,
  parseCompiledWorldPackV5,
  parseWorldPackReactionSource,
  parseWorldPackManifestationSource,
  parseWorldPackWorldSource,
} from './schema.ts'
import { parseStrictWorldJson } from './strict-json.ts'

const MAX_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_JSON_BYTES = 1024 * 1024
const MAX_MARKDOWN_BYTES = 256 * 1024
// Genesis expands a single proposition or shared Markdown into one delivery per reader.
// Bound tiny rows separately from the encoded payloads, before generating IDs or events.
const MAX_GENESIS_DELIVERIES = 32 * 1024
const MAX_GENESIS_PAYLOAD_BYTES = 16 * 1024 * 1024
const MAX_ASSET_BYTES = 8 * 1024 * 1024
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

interface SourceBudget {
  files?: WorldPackAssetLock[]
  bytes: number
}

const compareText = compareWorldText

interface UnsignedCompiledWorldPackV5 extends WorldPackComposition {
  readonly compiledSchemaVersion: typeof WORLD_PACK_COMPILED_SCHEMA_VERSION_V5
  readonly packId: CompiledWorldPackV5['packId']
  readonly packVersion: string
  readonly compiler: CompiledWorldPackV5['compiler']
  readonly pluginLocks: CompiledWorldPackV5['pluginLocks']
  readonly vocabularyLocks: CompiledWorldPackV5['vocabularyLocks']
  readonly registryLocks: CompiledWorldPackV5['registryLocks']
  readonly reaction: WorldPackReactionSource
  readonly manifestation: WorldPackManifestationSource
  readonly interactions: InteractionCatalogV3
  readonly content: WorldPackCompiledContentV5
  readonly assets: readonly WorldPackAssetLock[]
  readonly acceptanceAssertions: readonly WorldPackAcceptanceAssertion[]
  readonly requiresPlugins?: readonly WorldPackPluginRequirement[]
}

function packHashV5(unsigned: UnsignedCompiledWorldPackV5): WorldHash {
  return hashWorldJson('compiled-world-pack/v5', unsigned)
}

function isMemorySeedDocument(value: WorldPackDocumentSourceV2): boolean {
  return value.usage === 'memory_seed'
}

function normalizedSourcePath(value: string, manifestFile: string): string {
  if (value.includes('\\') || value.includes(':') || value.startsWith('/') || isAbsolute(value)) {
    failWorldPackContract(
      'PACK_SOURCE_INVALID',
      manifestFile,
      '',
      `path ${JSON.stringify(value)} must be portable and relative`,
    )
  }
  const segments = value.split('/')
  if (
    segments.some(
      segment =>
        segment.length === 0 ||
        segment === '.' ||
        segment === '..' ||
        segment.endsWith('.') ||
        segment.endsWith(' ') ||
        WINDOWS_DEVICE.test(segment),
    )
  ) {
    failWorldPackContract(
      'PACK_SOURCE_INVALID',
      manifestFile,
      '',
      `path ${JSON.stringify(value)} contains an unsafe segment`,
    )
  }
  return segments.join('/')
}

function withinRoot(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate)
  return (
    pathFromRoot === '' || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== '..' && !isAbsolute(pathFromRoot))
  )
}

async function sourceFile(root: string, sourcePath: string, manifestFile: string): Promise<string> {
  const portable = normalizedSourcePath(sourcePath, manifestFile)
  const candidate = resolve(join(root, ...portable.split('/')))
  try {
    const actual = await realpath(candidate)
    if (!withinRoot(root, actual))
      failWorldPackContract(
        'PACK_SOURCE_INVALID',
        manifestFile,
        '',
        `path ${JSON.stringify(sourcePath)} resolves outside the source directory`,
      )
    const info = await lstat(actual)
    if (!info.isFile()) failWorldPackContract('PACK_SOURCE_INVALID', sourcePath, '', 'must reference a regular file')
    return actual
  } catch (error) {
    if (error instanceof Error && error.name === 'WorldPackContractError') throw error
    failWorldPackContract('PACK_REFERENCE_INVALID', sourcePath, '', `cannot read declared file: ${String(error)}`)
  }
}

function addBudget(budget: SourceBudget, bytes: number, file: string): void {
  budget.bytes += bytes
  if (budget.bytes > MAX_TOTAL_BYTES)
    failWorldPackContract('PACK_LIMIT_EXCEEDED', file, '', `source directory exceeds ${MAX_TOTAL_BYTES} declared bytes`)
}

function decodeUtf8(bytes: Uint8Array, file: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    failWorldPackContract('PACK_SOURCE_INVALID', file, '', `must be valid UTF-8: ${String(error)}`)
  }
}

async function loadBytes(
  root: string,
  sourcePath: string,
  manifestFile: string,
  budget: SourceBudget,
  limit: number,
): Promise<Uint8Array> {
  const file = await sourceFile(root, sourcePath, manifestFile)
  const bytes = await readFile(file)
  if (bytes.byteLength > limit)
    failWorldPackContract('PACK_LIMIT_EXCEEDED', sourcePath, '', `exceeds the ${limit}-byte file limit`)
  addBudget(budget, bytes.byteLength, sourcePath)
  budget.files?.push({ path: sourcePath, contentHash: rawHash(bytes), size: bytes.byteLength })
  return bytes
}

async function loadJson(
  root: string,
  sourcePath: string,
  manifestFile: string,
  budget: SourceBudget,
): Promise<WorldJsonValue> {
  return parseStrictWorldJson(
    decodeUtf8(await loadBytes(root, sourcePath, manifestFile, budget, MAX_JSON_BYTES), sourcePath),
    sourcePath,
  )
}

function allDeclaredFiles(manifest: WorldPackSourceManifestV5): readonly string[] {
  return [
    manifest.worldFile,
    ...manifest.characterFiles,
    ...manifest.locationFiles,
    ...manifest.entityFiles,
    ...manifest.sceneFiles,
    ...manifest.playerSlotFiles,
    ...manifest.presentationFiles,
    ...manifest.cognitionFiles,
    ...manifest.memoryFiles,
    ...manifest.documentFiles,
    manifest.reactionFile,
    manifest.manifestationFile,
    manifest.interactionFile,
    ...manifest.markdownFiles,
    ...manifest.assetFiles,
    ...manifest.assertionFiles,
  ]
}
function validatePortablePaths(manifest: WorldPackSourceManifestV5, file: string): void {
  const paths = allDeclaredFiles(manifest)
    .filter(Boolean)
    .map(value => normalizedSourcePath(value, file))
  const folded = paths.map(value => value.toLowerCase())
  if (new Set(folded).size !== folded.length)
    failWorldPackContract('PACK_SOURCE_INVALID', file, '', 'declared paths collide when compared case-insensitively')
}

function uniqueAcross(values: readonly string[], file: string, at: string): void {
  if (new Set(values).size !== values.length)
    failWorldPackContract('PACK_DUPLICATE_ID', file, at, 'contains duplicate identifiers across source files')
}

function pluginLocks(profiles = WORLD_PACK_CORE_PROFILES): readonly WorldPackPluginLock[] {
  const identities = [
    { kind: 'agent-context' as const, id: profiles.agentContext.pluginId, version: profiles.agentContext.version },
    { kind: 'presentation' as const, id: profiles.presentation.profileId, version: profiles.presentation.version },
    { kind: 'rulebook' as const, id: profiles.rulebook.rulebookId, version: String(profiles.rulebook.version) },
    { kind: 'scene-decision' as const, id: profiles.sceneDecision.pluginId, version: profiles.sceneDecision.version },
  ]
  return identities.map(identity => ({
    ...identity,
    pluginHash: hashWorldJson('world-pack-core-plugin-lock/v1', identity),
  }))
}

function cognitionDependencies(entry: WorldPackCharacterCognitionSourceV2): ReadonlyMap<string, readonly string[]> {
  const dependencies = new Map<string, readonly string[]>()
  for (const item of entry.observations) dependencies.set(item.key, item.basisKeys)
  for (const item of entry.claims) dependencies.set(item.key, item.basisKeys)
  for (const item of entry.goals)
    dependencies.set(item.key, [...item.basisKeys, ...(item.parentGoalKey === null ? [] : [item.parentGoalKey])])
  for (const item of entry.relationships) dependencies.set(item.key, item.basisKeys)
  for (const item of entry.affects) dependencies.set(item.key, item.basisKeys)
  for (const item of entry.innerTensions)
    dependencies.set(item.key, [...item.basisKeys, ...item.poles.flatMap(pole => pole.basisKeys)])
  for (const item of entry.commitments) dependencies.set(item.key, item.basisKeys)
  for (const item of entry.openLoops) dependencies.set(item.key, item.basisKeys)
  return dependencies
}

function validateCognitionGraph(
  entry: WorldPackCharacterCognitionSourceV2,
  character: WorldPackCharacterSourceV2,
): void {
  const cognitionKeys = [
    ...entry.observations,
    ...entry.claims,
    ...entry.goals,
    ...entry.relationships,
    ...entry.affects,
    ...entry.innerTensions,
    ...entry.commitments,
    ...entry.openLoops,
  ].map(value => value.key)
  uniqueAcross(cognitionKeys, 'cognition', '')
  if (character.portrayal !== null) {
    const portrayalKeys = [...character.portrayal.drives, ...character.portrayal.principles].map(value => value.key)
    uniqueAcross(portrayalKeys, 'characters', '')
    uniqueAcross([...cognitionKeys, ...portrayalKeys], 'cognition', '')
  }
  const dependencies = cognitionDependencies(entry)
  const portrayalKeys = new Set(
    character.portrayal === null
      ? []
      : [...character.portrayal.drives, ...character.portrayal.principles].map(item => item.key),
  )
  const allowed = new Set([...dependencies.keys(), ...portrayalKeys])
  const dependents = new Map<string, string[]>()
  const remaining = new Map<string, number>()
  for (const [key, refs] of dependencies) {
    for (const ref of refs) {
      if (!allowed.has(ref)) {
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'cognition',
          '',
          `character ${entry.characterId} source ${key} references unknown or forbidden basis ${ref}`,
        )
      }
      if (!dependencies.has(ref)) continue
      const values = dependents.get(ref) ?? []
      values.push(key)
      dependents.set(ref, values)
    }
    remaining.set(key, refs.filter(ref => dependencies.has(ref)).length)
  }
  const ready = [...remaining]
    .filter(([, count]) => count === 0)
    .map(([key]) => key)
    .sort(compareText)
  let processed = 0
  while (ready.length > 0) {
    const key = ready.shift()!
    processed += 1
    for (const dependent of dependents.get(key) ?? []) {
      const count = remaining.get(dependent)! - 1
      remaining.set(dependent, count)
      if (count === 0) {
        ready.push(dependent)
        ready.sort(compareText)
      }
    }
  }
  if (processed !== dependencies.size) {
    failWorldPackContract(
      'PACK_REFERENCE_INVALID',
      'cognition',
      '',
      `character ${entry.characterId} cognition basis graph contains a cycle`,
    )
  }
}

function validateCognitionCapacity(
  entry: WorldPackCharacterCognitionSourceV2,
  memory: WorldPackCharacterMemorySourceV2,
  initialClaims: number,
): void {
  const profile = CONTEXT_PROFILES.find(value => value.profileId === memory.profile)!
  const activeGoals = entry.goals.filter(value => value.status === 'active' || value.status === 'blocked').length
  const activeRelationships = entry.relationships.filter(value => value.status === 'active').length
  const activeAffects = entry.affects.filter(value => value.status === 'active').length
  const activeTensions = entry.innerTensions.filter(value => value.status === 'active').length
  const activeCommitments = entry.commitments.filter(value => value.status === 'active').length
  const openLoops = entry.openLoops.filter(value => value.status === 'open' || value.status === 'answered').length
  const counts = [
    ['claims', entry.claims.length + initialClaims, profile.activeClaims],
    ['goals', activeGoals, profile.activeGoals],
    ['relationships', activeRelationships, profile.relationshipFacets],
    ['affects', activeAffects, profile.activeAffects],
    ['innerTensions', activeTensions, profile.activeInnerTensions],
    ['commitments', activeCommitments, profile.activeCommitments],
    ['openLoops', openLoops, profile.openLoops],
  ] as const
  for (const [kind, count, limit] of counts) {
    if (count > limit) {
      failWorldPackContract(
        'PACK_LIMIT_EXCEEDED',
        'cognition',
        '',
        `character ${entry.characterId} has ${count} active ${kind}; ${memory.profile} allows ${limit}`,
      )
    }
  }
  const checkpointTotal = counts.reduce((total, [, count]) => total + count, 0)
  if (checkpointTotal > profile.checkpointActiveCognition) {
    failWorldPackContract(
      'PACK_LIMIT_EXCEEDED',
      'cognition',
      '',
      `character ${entry.characterId} has ${checkpointTotal} active cognition records; ${memory.profile} allows ${profile.checkpointActiveCognition}`,
    )
  }
}

// 仅在合并所有分片后解析引用。先验证父链，再按深度稳定排序，清单本身保持 ID 顺序。
type SpatialContent = Pick<CompiledWorldManifestV10, 'locations' | 'entities' | 'entityTemplates'>

function genesisEntities(
  { entities, entityTemplates }: SpatialContent,
  holders: ReadonlySet<string>,
): readonly EntitySpec[] {
  if (!entities.some(row => row.parent || row.templateId)) return entities
  const templates = new Set(entityTemplates?.map(row => row.templateId))
  const byId = new Map(entities.map(row => [row.entityId, row]))
  const children = new Map<string, number>()
  const depth = new Map<string, number>()
  for (const [index, entity] of entities.entries()) {
    const invalid = (message: string): never =>
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'entities',
        `/entities/${index}`,
        `${entity.entityId}: ${message}`,
      )
    if (entity.templateId !== undefined && !templates.has(entity.templateId))
      invalid(`unknown template ${entity.templateId}`)
    const parent = entity.parent
    if (!parent) continue
    if (parent.kind === 'location' && parent.id !== entity.locationId) invalid('parent location must match locationId')
    if (parent.kind === 'character' && !holders.has(parent.id)) invalid(`unknown character ${parent.id}`)
    if (parent.kind !== 'entity') continue
    const count = (children.get(parent.id) ?? 0) + 1
    if (count > 64)
      failWorldPackContract(
        'PACK_LIMIT_EXCEEDED',
        'entities',
        `/entities/${index}/parent`,
        'container exceeds 64 children',
      )
    children.set(parent.id, count)
    let level = 0
    let current = entity
    while (current.parent?.kind === 'entity') {
      if (current.parent.id === entity.entityId) invalid('cyclic entity parent')
      if (++level > 4)
        failWorldPackContract(
          'PACK_LIMIT_EXCEEDED',
          'entities',
          `/entities/${index}/parent`,
          'cyclic parent or nesting depth exceeds 4',
        )
      const container = byId.get(current.parent.id)
      if (!container?.access) return invalid(`unknown or non-container parent ${current.parent.id}`)
      current = container
    }
    depth.set(entity.entityId, level)
  }
  return depth.size
    ? [...entities].sort((a, b) => (depth.get(a.entityId) ?? 0) - (depth.get(b.entityId) ?? 0))
    : entities
}

function validateV2References(content: WorldPackCompiledContentV5): readonly EntitySpec[] {
  const locations = new Set(content.locations.map(value => value.locationId))
  const entities = new Set(content.entities.map(value => value.entityId))
  const characters = new Map(content.characters.map(value => [value.characterId, value]))
  const characterIds = new Set<string>(characters.keys())
  const markdown = new Map(content.markdown.map(value => [value.path, value.text]))
  const activeMembership = new Set<string>()
  for (const [index, location] of content.locations.entries()) {
    const { exits }: LocationSpec = location
    for (const exit of exits ?? []) {
      if (!locations.has(exit))
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'locations',
          `/locations/${index}/exits`,
          `unknown exit ${exit}`,
        )
    }
  }
  for (const character of content.characters) {
    if (character.initialLocationId !== null && !locations.has(character.initialLocationId)) {
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'characters',
        '',
        `character ${character.characterId} references unknown location ${character.initialLocationId}`,
      )
    }
    if (
      character.portrayal?.backgroundTextRef !== null &&
      character.portrayal?.backgroundTextRef !== undefined &&
      !markdown.has(character.portrayal.backgroundTextRef)
    ) {
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'characters',
        '',
        `character ${character.characterId} references unknown Markdown ${character.portrayal.backgroundTextRef}`,
      )
    }
  }
  for (const entity of content.entities) {
    if (!locations.has(entity.locationId))
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'entities',
        '',
        `entity ${entity.entityId} references unknown location ${entity.locationId}`,
      )
  }
  for (const scene of content.scenes) {
    if (scene.locationId !== null && !locations.has(scene.locationId))
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'scenes',
        '',
        `Scene ${scene.sceneId} references unknown location ${scene.locationId}`,
      )
    for (const characterId of scene.participantIds) {
      if (!characters.has(characterId))
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'scenes',
          '',
          `Scene ${scene.sceneId} references unknown Character ${characterId}`,
        )
      if (scene.lifecycle === 'active' && activeMembership.has(characterId)) {
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'scenes',
          '',
          `Character ${characterId} belongs to multiple active Scenes`,
        )
      }
      if (scene.lifecycle === 'active') activeMembership.add(characterId)
    }
  }
  const player = content.playerSlots[0]!
  const playerCharacter = characters.get(player.characterId)
  if (playerCharacter === undefined)
    failWorldPackContract('PACK_REFERENCE_INVALID', 'player-slots', '', 'PlayerSlot references an unknown Character')
  if (playerCharacter.controllerClass !== 'manual')
    failWorldPackContract(
      'PACK_REFERENCE_INVALID',
      'player-slots',
      '',
      'PlayerSlot Character must use manual controllerClass',
    )
  let deliveries = 0,
    payloadBytes = 0
  const reserve = (file: string, id: string, readers: number, bytes: number) => {
    deliveries += readers
    payloadBytes += readers * bytes
    if (deliveries > MAX_GENESIS_DELIVERIES || payloadBytes > MAX_GENESIS_PAYLOAD_BYTES)
      failWorldPackContract(
        'PACK_LIMIT_EXCEEDED',
        file,
        '',
        `initial facts and memory seeds at ${id} expand to ${deliveries} deliveries and ${payloadBytes} payload bytes; limits are ${MAX_GENESIS_DELIVERIES} and ${MAX_GENESIS_PAYLOAD_BYTES}`,
      )
  }
  const initialClaims = new Map<string, number>()
  for (const fact of content.world.initialFacts) {
    if (fact.initialAudience.some(value => !characters.has(value)))
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'world',
        '',
        `fact ${fact.factId} references an unknown audience Character`,
      )
    reserve('world', fact.factId, fact.initialAudience.length, canonicalizeWorldJson(fact.proposition).byteLength)
    for (const id of fact.initialAudience) initialClaims.set(id, (initialClaims.get(id) ?? 0) + 1)
  }
  const memoryByCharacter = new Map(content.memory.map(value => [value.characterId, value]))
  for (const entry of content.memory) {
    if (!characters.has(entry.characterId))
      failWorldPackContract('PACK_REFERENCE_INVALID', 'memory', '', `unknown Character ${entry.characterId}`)
  }
  for (const cognition of content.cognition) {
    const character = characters.get(cognition.characterId)
    const memory = memoryByCharacter.get(cognition.characterId)
    if (character === undefined || memory === undefined)
      failWorldPackContract('PACK_REFERENCE_INVALID', 'cognition', '', `unknown Character ${cognition.characterId}`)
    if (cognition.initialAttention?.length && cognition.characterId === player.characterId)
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'cognition',
        '/initialAttention',
        'initial attention is for NPCs only',
      )
    validateCognitionGraph(cognition, character)
    validateCognitionCapacity(cognition, memory, initialClaims.get(cognition.characterId) ?? 0)
    const localKeys = new Set(cognitionDependencies(cognition).keys())
    for (const relationship of cognition.relationships) {
      if (!characters.has(relationship.target))
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'cognition',
          '',
          `relationship ${relationship.key} references unknown Character ${relationship.target}`,
        )
    }
    for (const goal of cognition.goals) {
      for (const target of [...goal.targetKeys, ...goal.blockerKeys]) {
        if (!localKeys.has(target) && !characterIds.has(target) && !locations.has(target) && !entities.has(target)) {
          failWorldPackContract(
            'PACK_REFERENCE_INVALID',
            'cognition',
            '',
            `goal ${goal.key} references unknown target or blocker ${target}`,
          )
        }
      }
    }
    for (const affect of cognition.affects) {
      if (
        affect.targetKey !== null &&
        !localKeys.has(affect.targetKey) &&
        !characterIds.has(affect.targetKey) &&
        !locations.has(affect.targetKey) &&
        !entities.has(affect.targetKey)
      ) {
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'cognition',
          '',
          `affect ${affect.key} references unknown target ${affect.targetKey}`,
        )
      }
    }
  }
  const markdownBytes = new Map<string, number>()
  for (const document of content.documents) {
    if (!markdown.has(document.contentRef))
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'documents',
        '',
        `document ${document.documentId} references unknown Markdown ${document.contentRef}`,
      )
    if (document.characterIds.some(value => !characters.has(value)))
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'documents',
        '',
        `document ${document.documentId} references an unknown Character`,
      )
    if (document.usage !== 'memory_seed') continue
    const path = document.contentRef
    let bytes = markdownBytes.get(path)
    if (bytes === undefined) {
      bytes = canonicalizeWorldJson(markdown.get(path)!).byteLength
      markdownBytes.set(path, bytes)
    }
    reserve('documents', document.documentId, document.characterIds.length, bytes)
  }
  return genesisEntities(content, characterIds)
}

type CognitionSeedKind =
  | 'observation'
  | 'claim'
  | 'goal'
  | 'relationship'
  | 'affect'
  | 'tension'
  | 'commitment'
  | 'open-loop'

interface CognitionSeed {
  readonly kind: CognitionSeedKind
  readonly eventType: string
  readonly key: string
  readonly value: WorldJsonObject
  readonly basisKeys: readonly string[]
}

const COGNITION_EVENT_TYPES: Readonly<Record<CognitionSeedKind, string>> = Object.freeze({
  observation: 'observation.upsert',
  claim: 'subjective-claim.upsert',
  goal: 'character-goal.upsert',
  relationship: 'relationship-attitude.upsert',
  affect: 'affect-episode.upsert',
  tension: 'inner-tension.upsert',
  commitment: 'commitment.upsert',
  'open-loop': 'open-loop.upsert',
})

function genesisCognitionId(
  pack: CompiledWorldPackV5,
  characterId: string,
  kind: CognitionSeedKind | 'portrayal',
  key: string,
): string {
  return deterministicId(`world-pack-${kind}-id/v2`, { packHash: pack.packHash, characterId, key })
}

function genesisSource(
  pack: CompiledWorldPackV5,
  characterId: string,
  kind: CognitionSeedKind | 'portrayal' | 'fact' | 'document',
  key: string,
): WorldJsonObject {
  const source = {
    sourceKind: `worldpack-${kind}/v2`,
    sourceId: deterministicId('world-pack-genesis-source/v2', {
      packHash: pack.packHash,
      characterId,
      kind,
      key,
    }),
  }
  return { ...source, sourceHash: hashWorldJson('world-pack-genesis-source/v2', source) }
}

function cognitionSeeds(entry: WorldPackCharacterCognitionSourceV2): readonly CognitionSeed[] {
  const convert = (kind: CognitionSeedKind, values: readonly WorldJsonObject[]): CognitionSeed[] =>
    values.map(value => {
      const { key, basisKeys, ...state } = value
      const dependencies = [
        ...(basisKeys as readonly string[]),
        ...(kind === 'goal' && state.parentGoalKey !== null ? [state.parentGoalKey as string] : []),
        ...(kind === 'tension'
          ? (state.poles as readonly WorldJsonObject[]).flatMap(pole => pole.basisKeys as readonly string[])
          : []),
      ]
      return {
        kind,
        eventType: COGNITION_EVENT_TYPES[kind],
        key: key as string,
        value: state,
        basisKeys: [...new Set(dependencies)].sort(compareText),
      }
    })
  const values = [
    ...convert('observation', entry.observations),
    ...convert('claim', entry.claims),
    ...convert('goal', entry.goals),
    ...convert('relationship', entry.relationships),
    ...convert('affect', entry.affects),
    ...convert('tension', entry.innerTensions),
    ...convert('commitment', entry.commitments),
    ...convert('open-loop', entry.openLoops),
  ]
  const byKey = new Map(values.map(value => [value.key, value]))
  const remaining = new Map(values.map(value => [value.key, value.basisKeys.filter(key => byKey.has(key)).length]))
  const dependents = new Map<string, string[]>()
  for (const value of values) {
    for (const basisKey of value.basisKeys) {
      if (!byKey.has(basisKey)) continue
      const targets = dependents.get(basisKey) ?? []
      targets.push(value.key)
      dependents.set(basisKey, targets)
    }
  }
  const ready = [...remaining]
    .filter(([, count]) => count === 0)
    .map(([key]) => key)
    .sort(compareText)
  const ordered: CognitionSeed[] = []
  while (ready.length > 0) {
    const key = ready.shift()!
    ordered.push(byKey.get(key)!)
    for (const target of dependents.get(key) ?? []) {
      const count = remaining.get(target)! - 1
      remaining.set(target, count)
      if (count === 0) {
        ready.push(target)
        ready.sort(compareText)
      }
    }
  }
  return ordered
}

function contentPackBindingV2(pack: CompiledWorldPackV5): ContentPackManifestBindingV2 {
  const attention = new Map(pack.content.cognition.map(row => [row.characterId, row.initialAttention]))
  return {
    schemaVersion: 2,
    packId: pack.packId,
    packVersion: pack.packVersion,
    packHash: pack.packHash,
    ...(pack.composedLayers?.length ? { composedLayers: pack.composedLayers } : {}),
    compiler: pack.compiler,
    pluginLocks: pack.pluginLocks,
    vocabularyLocks: pack.vocabularyLocks,
    registryLocks: pack.registryLocks,
    runtimeCapabilities: {
      publicSpeechObservationVersion: 1,
      cognitionProjectionVersion: 1,
      sceneDecisionVersion: 2,
      cognitiveMemoryVersion: 2,
      agentContextVersion: 2,
    },
    presentation: pack.content.presentation,
    initialFacts: pack.content.world.initialFacts,
    memory: pack.content.memory.map(row => {
      const initialAttention = attention.get(row.characterId)
      return initialAttention?.length ? { ...row, initialAttention } : row
    }),
    documents: pack.content.documents,
    markdown: pack.content.markdown,
  }
}

function genesisCognitionEvents(pack: CompiledWorldPackV5): readonly WorldEventDraft[] {
  const events: WorldEventDraft[] = []
  for (const entry of pack.content.cognition) {
    const character = pack.content.characters.find(value => value.characterId === entry.characterId)!
    const seeds = cognitionSeeds(entry)
    const sourceByKey = new Map<string, WorldJsonObject>()
    const idByKey = new Map<string, string>()
    for (const seed of seeds) {
      sourceByKey.set(seed.key, genesisSource(pack, entry.characterId, seed.kind, seed.key))
      idByKey.set(seed.key, genesisCognitionId(pack, entry.characterId, seed.kind, seed.key))
    }
    for (const portrayal of character.portrayal === null
      ? []
      : [...character.portrayal.drives, ...character.portrayal.principles]) {
      sourceByKey.set(portrayal.key, genesisSource(pack, entry.characterId, 'portrayal', portrayal.key))
      idByKey.set(portrayal.key, genesisCognitionId(pack, entry.characterId, 'portrayal', portrayal.key))
    }
    for (const seed of seeds) {
      const id = idByKey.get(seed.key)!
      const basisRefs = seed.basisKeys.map(key => sourceByKey.get(key)!)
      const replace = (value: unknown): unknown =>
        typeof value === 'string' && idByKey.has(value) ? idByKey.get(value)! : value
      const state: WorldJsonObject =
        seed.kind === 'goal'
          ? {
              ...seed.value,
              parentGoalKey: replace(seed.value.parentGoalKey) as WorldJsonValue,
              targetKeys: (seed.value.targetKeys as readonly WorldJsonValue[]).map(
                replace,
              ) as readonly WorldJsonValue[],
              blockerKeys: (seed.value.blockerKeys as readonly WorldJsonValue[]).map(
                replace,
              ) as readonly WorldJsonValue[],
            }
          : seed.kind === 'affect'
            ? {
                ...seed.value,
                cause:
                  typeof seed.value.cause === 'object' &&
                  seed.value.cause !== null &&
                  !Array.isArray(seed.value.cause) &&
                  typeof (seed.value.cause as WorldJsonObject).key === 'string'
                    ? {
                        ...(seed.value.cause as WorldJsonObject),
                        key: replace((seed.value.cause as WorldJsonObject).key) as WorldJsonValue,
                      }
                    : seed.value.cause!,
                targetKey: replace(seed.value.targetKey) as WorldJsonValue,
              }
            : seed.kind === 'tension'
              ? {
                  ...seed.value,
                  poles: (seed.value.poles as readonly WorldJsonObject[]).map(pole => {
                    const { basisKeys, ...poleState } = pole
                    return {
                      ...poleState,
                      key: deterministicId('world-pack-tension-pole-id/v2', {
                        packHash: pack.packHash,
                        characterId: entry.characterId,
                        tensionId: id,
                        key: pole.key as string,
                      }),
                      basisRefs: (basisKeys as readonly string[]).map(key => sourceByKey.get(key)!),
                    }
                  }),
                }
              : seed.value
      const value = { ...state, basisRefs, source: sourceByKey.get(seed.key)! }
      events.push(
        seed.kind === 'observation'
          ? {
              eventType: seed.eventType,
              eventVersion: 1,
              data: { id, value: { ...value, observerId: entry.characterId } },
            }
          : { eventType: seed.eventType, eventVersion: 1, data: { id, characterId: entry.characterId, value } },
      )
    }
  }
  for (const fact of pack.content.world.initialFacts) {
    for (const characterId of fact.initialAudience) {
      const id = deterministicId('world-pack-initial-fact-claim/v2', {
        packHash: pack.packHash,
        factId: fact.factId,
        characterId,
      })
      events.push({
        eventType: 'subjective-claim.upsert',
        eventVersion: 1,
        data: {
          id,
          characterId,
          value: {
            proposition: fact.proposition,
            stance: 'believed',
            confidencePermille: 1000,
            saliencePermille: 500,
            awareness: 'conscious',
            status: 'active',
            basisRefs: [],
            source: genesisSource(pack, characterId, 'fact', fact.factId),
          },
        },
      })
    }
  }
  const markdown = new Map(pack.content.markdown.map(value => [value.path, value]))
  for (const document of pack.content.documents.filter(value => value.usage === 'memory_seed')) {
    for (const characterId of document.characterIds) {
      const id = deterministicId('world-pack-document-observation/v2', {
        packHash: pack.packHash,
        documentId: document.documentId,
        characterId,
      })
      events.push({
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id,
          value: {
            observerId: characterId,
            content: markdown.get(document.contentRef)!.text,
            epistemicKind: 'direct_observation',
            saliencePermille: 500,
            basisRefs: [],
            source: genesisSource(pack, characterId, 'document', document.documentId),
          },
        },
      })
    }
  }
  return events
}

// 仅补齐源文件省略的地点，不覆盖显式值。分片可前向引用，补齐后仍须通过完整的结构与引用校验。
function inferEntityLocations(
  files: readonly { input: WorldJsonValue }[],
  characters: readonly WorldPackCharacterSourceV3[],
) {
  const rows: Record<string, unknown>[] = []
  for (const { input } of files) {
    if (!isJsonObject(input) || !Array.isArray(input.entities)) continue
    for (const row of input.entities) if (isJsonObject(row)) rows.push(row)
  }
  if (!rows.some(row => row.locationId === undefined)) return
  const byId = new Map(rows.map(row => [row.entityId, row]))
  const heldAt = new Map<string, string | null>(characters.map(row => [row.characterId, row.initialLocationId]))
  function location(row: Record<string, unknown> | undefined, depth: number): unknown {
    if (!row || depth > 4) return undefined
    if (row.locationId !== undefined) return row.locationId
    const parent = row.parent
    if (!isJsonObject(parent) || typeof parent.id !== 'string') return undefined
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
}

async function sourceRoot(sourceDirectory: string) {
  let root: string
  try {
    root = await realpath(resolve(sourceDirectory))
    if (!(await stat(root)).isDirectory())
      failWorldPackContract('PACK_SOURCE_INVALID', sourceDirectory, '', 'must be a directory')
  } catch (error) {
    if (error instanceof Error && error.name === 'WorldPackContractError') throw error
    failWorldPackContract('PACK_SOURCE_INVALID', sourceDirectory, '', `cannot open source directory: ${String(error)}`)
  }
  return root
}

function parseEntities(
  entityFiles: readonly { file: string; input: WorldJsonValue }[],
  characters: readonly WorldPackCharacterSourceV3[],
) {
  inferEntityLocations(entityFiles, characters)
  const entities: WorldPackEntitySourceV2[] = []
  let entityTemplates: NonNullable<CompiledWorldManifestV10['entityTemplates']>[number][] | undefined
  for (const { file, input } of entityFiles) {
    const source = parseWorldPackEntitiesSourceV2(input, file)
    entities.push(...source.entities)
    if (source.templates) (entityTemplates ??= []).push(...source.templates)
  }
  entityTemplates?.sort((a, b) => compareText(a.templateId, b.templateId))
  return { entities, entityTemplates }
}

const manifestFile = 'worldpack.source.json'
async function readInteractions(root: string, manifest: WorldPackSourceManifestV5, budget: SourceBudget) {
  return manifest.interactionFile
    ? parseWorldPackInteractionsSource(
        await loadJson(root, manifest.interactionFile, manifestFile, budget),
        manifest.interactionFile,
      )
    : parseWorldPackInteractionsSource({ schemaVersion: 'worldpack-interactions/v1', packages: [], definitions: [] })
}

async function readSpatial(root: string, manifest: WorldPackSourceManifestV5, budget: SourceBudget) {
  const locations: LocationSpec[] = []
  for (const file of [...manifest.locationFiles].sort(compareText)) {
    const input = await loadJson(root, file, manifestFile, budget)
    // V5 has no location description field. A layer cannot replace it or have it silently discarded.
    if (budget.files && isJsonObject(input) && Array.isArray(input.locations)) {
      for (const row of input.locations)
        if (isJsonObject(row) && row.description !== undefined)
          failWorldPackContract(
            'PACK_SOURCE_INVALID',
            file,
            '/locations',
            'unsupported description for location ' + String(row.locationId),
          )
    }
    locations.push(...parseWorldPackLocationsSource(input, file).locations)
  }
  const entityFiles = []
  for (const file of [...manifest.entityFiles].sort(compareText)) {
    entityFiles.push({ file, input: await loadJson(root, file, manifestFile, budget) })
  }
  const characters: WorldPackCharacterSourceV3[] = []
  for (const file of [...manifest.characterFiles].sort(compareText)) {
    characters.push(
      ...parseWorldPackCharactersSourceV3(await loadJson(root, file, manifestFile, budget), file).characters,
    )
  }
  return { locations, entityFiles, characters }
}

async function readScenes(root: string, manifest: WorldPackSourceManifestV5, budget: SourceBudget) {
  const scenes: WorldPackSceneSourceV2[] = []
  for (const file of [...manifest.sceneFiles].sort(compareText))
    scenes.push(...parseWorldPackScenesSourceV2(await loadJson(root, file, manifestFile, budget), file).scenes)
  return scenes
}

async function readContentFiles(root: string, manifest: WorldPackSourceManifestV5, budget: SourceBudget) {
  const cognition: WorldPackCharacterCognitionSourceV2[] = []
  for (const file of [...manifest.cognitionFiles].sort(compareText))
    cognition.push(
      ...parseWorldPackCognitionSourceV2(await loadJson(root, file, manifestFile, budget), file).characters,
    )
  const memory: WorldPackCharacterMemorySourceV2[] = []
  for (const file of [...manifest.memoryFiles].sort(compareText))
    memory.push(...parseWorldPackMemorySourceV2(await loadJson(root, file, manifestFile, budget), file).characters)
  const documents: WorldPackDocumentSourceV2[] = []
  for (const file of [...manifest.documentFiles].sort(compareText))
    documents.push(...parseWorldPackDocumentsSourceV2(await loadJson(root, file, manifestFile, budget), file).documents)
  const markdown: WorldPackMarkdownContent[] = []
  for (const file of [...manifest.markdownFiles].sort(compareText)) {
    const bytes = await loadBytes(root, file, manifestFile, budget, MAX_MARKDOWN_BYTES)
    const decoded = decodeUtf8(bytes, file)
    const text = decoded.replaceAll('\r\n', '\n')
    if (text.includes('\r')) failWorldPackContract('PACK_SOURCE_INVALID', file, '', 'contains a bare carriage return')
    markdown.push({ path: file, text, contentHash: rawHash(new TextEncoder().encode(text)) })
  }
  const assets: WorldPackAssetLock[] = []
  for (const file of [...manifest.assetFiles].sort(compareText)) {
    const bytes = await loadBytes(root, file, manifestFile, budget, MAX_ASSET_BYTES)
    assets.push({ path: file, contentHash: rawHash(bytes), size: bytes.byteLength })
  }
  const acceptanceAssertions: WorldPackAcceptanceAssertion[] = []
  for (const file of [...manifest.assertionFiles].sort(compareText))
    acceptanceAssertions.push(
      ...parseWorldPackAssertionsSource(await loadJson(root, file, manifestFile, budget), file).assertions,
    )

  return { cognition, memory, documents, markdown, assets, acceptanceAssertions }
}

async function readLayer(directory: string, total: SourceBudget) {
  const root = await sourceRoot(directory)
  const files: WorldPackAssetLock[] = []
  const budget = { bytes: total.bytes, files }
  const layer = parseLayerManifest(await loadJson(root, manifestFile, manifestFile, budget))
  validatePortablePaths(layer, manifestFile)
  // A full V5 layer contributes only increments, but all declared bytes belong to its revision.
  for (const file of [
    layer.worldFile,
    ...layer.playerSlotFiles,
    ...layer.presentationFiles,
    layer.reactionFile,
    layer.manifestationFile,
  ])
    if (file) await loadBytes(root, file, manifestFile, budget, MAX_JSON_BYTES)
  const rows = {
    interactionSelection: await readInteractions(root, layer, budget),
    ...(await readSpatial(root, layer, budget)),
    scenes: await readScenes(root, layer, budget),
    ...(await readContentFiles(root, layer, budget)),
  }
  total.bytes = budget.bytes
  return { manifest: layer, rows, files: files.sort((a, b) => compareText(a.path, b.path)) }
}

async function compileV5Source(
  sourceDirectory: string,
  options: WorldPackCompileOptionsV5,
): Promise<CompiledWorldPackV5> {
  if (options.limitsProfile !== WORLD_PACK_LIMITS_PROFILE_V2) {
    failWorldPackContract(
      'PACK_PROFILE_NOT_ALLOWED',
      'compile-options',
      '/limitsProfile',
      `must be ${WORLD_PACK_LIMITS_PROFILE_V2}`,
    )
  }
  const root = await sourceRoot(sourceDirectory)
  const budget: SourceBudget = { bytes: 0 }
  const manifestInput = await loadJson(root, manifestFile, manifestFile, budget)
  let manifest = parseWorldPackSourceManifestV5(manifestInput, manifestFile)
  validatePortablePaths(manifest, manifestFile)
  const reaction = parseWorldPackReactionSource(
    await loadJson(root, manifest.reactionFile, manifestFile, budget),
    manifest.reactionFile,
  )
  const manifestation = parseWorldPackManifestationSource(
    await loadJson(root, manifest.manifestationFile, manifestFile, budget),
    manifest.manifestationFile,
  )
  const selection = await readInteractions(root, manifest, budget)
  const world = parseWorldPackWorldSource(
    await loadJson(root, manifest.worldFile, manifestFile, budget),
    manifest.worldFile,
  )
  const spatial = await readSpatial(root, manifest, budget)
  // Preserve the original single-pack validation order. Layers may supply forward references.
  const singleEntities = options.layers?.length ? undefined : parseEntities(spatial.entityFiles, spatial.characters)
  const scenes = await readScenes(root, manifest, budget)
  const playerSlots: WorldPackPlayerSlotSource[] = []
  for (const file of [...manifest.playerSlotFiles].sort(compareText))
    playerSlots.push(
      ...parseWorldPackPlayerSlotsSource(await loadJson(root, file, manifestFile, budget), file).playerSlots,
    )
  if (manifest.presentationFiles.length !== 1)
    failWorldPackContract(
      'PACK_SOURCE_INVALID',
      manifestFile,
      '/presentationFiles',
      'requires exactly one presentation file',
    )
  const presentation = parseWorldPackPresentationSource(
    await loadJson(root, manifest.presentationFiles[0]!, manifestFile, budget),
    manifest.presentationFiles[0]!,
  )
  const rows = {
    interactionSelection: selection,
    ...spatial,
    scenes,
    ...(await readContentFiles(root, manifest, budget)),
  }
  const composition = options.layers?.length
    ? await composeLayers(manifest, rows, options.layers, directory => readLayer(directory, budget))
    : undefined
  if (composition) manifest = composition.manifest
  const {
    interactionSelection,
    locations,
    entityFiles,
    characters,
    cognition,
    memory,
    documents,
    markdown,
    assets,
    acceptanceAssertions,
  } = rows
  const { entities, entityTemplates } = singleEntities ?? parseEntities(entityFiles, characters)
  if (composition) {
    checkUnique(
      'entities',
      entities.map(row => row.entityId),
    )
    checkUnique('entityTemplates', entityTemplates?.map(row => row.templateId) ?? [])
    checkUnique(
      'bindings',
      [
        ...(interactionSelection.relationBindings ?? []),
        ...entities.flatMap(row => row.interactionBindings ?? []),
        ...characters.flatMap(row => row.interactionBindings ?? []),
      ].map(row => row.bindingId),
    )
  }
  locations.sort((left, right) => compareText(left.locationId, right.locationId))
  entities.sort((left, right) => compareText(left.entityId, right.entityId))
  characters.sort((left, right) => compareText(left.characterId, right.characterId))
  scenes.sort((left, right) => compareText(left.sceneId, right.sceneId))
  playerSlots.sort((left, right) => compareText(left.slotId, right.slotId))
  cognition.sort((left, right) => compareText(left.characterId, right.characterId))
  memory.sort((left, right) => compareText(left.characterId, right.characterId))
  documents.sort((left, right) => compareText(left.documentId, right.documentId))
  acceptanceAssertions.sort((left, right) => compareText(left.assertionId, right.assertionId))
  uniqueAcross(
    locations.map(value => value.locationId),
    'locations',
    '',
  )
  uniqueAcross(
    entities.map(value => value.entityId),
    'entities',
    '',
  )
  uniqueAcross(
    characters.map(value => value.characterId),
    'characters',
    '',
  )
  uniqueAcross(
    scenes.map(value => value.sceneId),
    'scenes',
    '',
  )
  uniqueAcross(
    playerSlots.map(value => value.slotId),
    'player-slots',
    '',
  )
  uniqueAcross(
    cognition.map(value => value.characterId),
    'cognition',
    '',
  )
  uniqueAcross(
    memory.map(value => value.characterId),
    'memory',
    '',
  )
  uniqueAcross(
    documents.map(value => value.documentId),
    'documents',
    '',
  )
  uniqueAcross(
    acceptanceAssertions.map(value => value.assertionId),
    'assertions',
    '',
  )
  if (playerSlots.length !== 1)
    failWorldPackContract('PACK_SOURCE_INVALID', manifestFile, '', 'requires exactly one PlayerSlot across all files')
  const cognitionByCharacter = new Map(cognition.map(value => [value.characterId, value]))
  const memoryByCharacter = new Map(memory.map(value => [value.characterId, value]))
  for (const character of characters) {
    if (!cognitionByCharacter.has(character.characterId)) {
      cognition.push({
        characterId: character.characterId,
        observations: [],
        claims: [],
        goals: [],
        relationships: [],
        affects: [],
        innerTensions: [],
        commitments: [],
        openLoops: [],
      })
    }
    if (!memoryByCharacter.has(character.characterId)) {
      memory.push({ characterId: character.characterId, profile: 'standard', attentionTopics: [] })
    }
  }
  cognition.sort((left, right) => compareText(left.characterId, right.characterId))
  memory.sort((left, right) => compareText(left.characterId, right.characterId))
  const content: WorldPackCompiledContentV5 = {
    world,
    locations,
    entities,
    ...(entityTemplates === undefined ? {} : { entityTemplates }),
    characters,
    scenes,
    playerSlots,
    cognition,
    memory,
    documents,
    presentation,
    markdown,
  }
  const shared = {
    ...(composition && { composedLayers: composition.composedLayers }),
    packId: manifest.packId,
    packVersion: manifest.packVersion,
    pluginLocks: pluginLocks(WORLD_PACK_CORE_PROFILES),
    vocabularyLocks: BASIC_VOCABULARY_LOCKS,
    registryLocks: RUNTIME_REGISTRY_LOCKS,
    content,
    assets,
    acceptanceAssertions,
    ...(manifest.plugins === undefined ? {} : { plugins: manifest.plugins }),
    ...(manifest.services === undefined ? {} : { services: manifest.services }),
    ...(manifest.scripts === undefined ? {} : { scripts: manifest.scripts }),
    ...(manifest.operationGrants === undefined ? {} : { operationGrants: manifest.operationGrants }),
    ...(manifest.requiresPlugins === undefined ? {} : { requiresPlugins: manifest.requiresPlugins }),
  }
  const unsigned: UnsignedCompiledWorldPackV5 = {
    ...shared,
    compiledSchemaVersion: WORLD_PACK_COMPILED_SCHEMA_VERSION_V5,
    compiler: {
      id: WORLD_PACK_COMPILER_ID,
      version: WORLD_PACK_COMPILER_VERSION_V5,
      contractVersion: WORLD_PACK_COMPILER_CONTRACT_VERSION_V5,
      canonicalJsonVersion: 'world-json/v1',
      limitsProfile: WORLD_PACK_LIMITS_PROFILE_V2,
    },
    reaction,
    manifestation,
    interactions: compileInteractionCatalog(interactionSelection, entities, characters, options.interactionPackages),
  }
  // A collection may satisfy the source limits in every shard yet exceed the
  // immutable envelope's limits once merged. Apply its reader to every build.
  return verifyCompiledWorldPackV5({ ...unsigned, packHash: packHashV5(unsigned) })
}

/** Deterministic compiler for worldpack-source/v5. Older source versions are rejected, never upcast. */
export class WorldPackCompilerV5 {
  async compile(
    sourceDirectory: string,
    options: WorldPackCompileOptionsV5 = { limitsProfile: WORLD_PACK_LIMITS_PROFILE_V2, interactionPackages: [] },
  ): Promise<CompiledWorldPackV5> {
    return await compileV5Source(sourceDirectory, options)
  }

  async compileComposite(
    baseDirectory: string,
    layerDirectories: readonly string[],
    options: Omit<WorldPackCompileOptionsV5, 'layers'> = {
      limitsProfile: WORLD_PACK_LIMITS_PROFILE_V2,
      interactionPackages: [],
    },
  ): Promise<CompiledWorldPackV5> {
    return this.compile(baseDirectory, { ...options, layers: layerDirectories })
  }

  /**
   * Bind a compiled v5 Pack to Manifest V10. The world's own package selection replaces the closed
   * catalog, and the interaction action version moves to 2 because its step arguments now name a
   * binding and a definition lock rather than a catalog entry.
   *
   * Nothing else about the world changes: content, reaction policy and manifestation policy carry
   * over from the v6 shape, so a v10 world is a v6 world whose interaction execution was replaced
   * rather than a new content vocabulary.
   */
  adaptToWorldSpec(packInput: unknown, options: WorldPackRuntimeOptions): CompiledWorldSpec {
    const { pack, ordered } = verifyPack(packInput)
    const { entityTemplates }: SpatialContent = pack.content
    const player = pack.content.playerSlots[0]!
    const characters: readonly ContentPackCharacterSpecV2[] = pack.content.characters.map(character => ({
      characterId: character.characterId,
      name: character.displayName,
      locationId: character.initialLocationId,
      controllerClass: character.controllerClass,
      pronouns: character.pronouns,
      lifecycle: character.lifecycle,
      portrayal: character.portrayal,
    }))
    const scenes: readonly SceneSpecV2[] = pack.content.scenes.map(scene => ({ ...scene }))
    const actionGroupPolicy = { version: 'bounded-action-group/v2' as const }
    const normalizedRuntime = {
      schemaVersion: 10 as const,
      address: options.address,
      metadata: { title: pack.content.world.title, description: pack.content.world.description },
      timeMode: 'TURN_DRIVEN' as const,
      roundQueueLimit: pack.content.world.roundQueueLimit,
      runtimePolicy: { npcInitialAvailability: 'ready' as const, playerInitialAvailability: 'ready' as const },
      rulebook: pack.content.world.coreProfiles.rulebook,
      registries: characterInteractionManifestRegistries(),
      locations: pack.content.locations,
      entities: pack.content.entities,
      ...(entityTemplates === undefined ? {} : { entityTemplates }),
      characters,
      scenes,
      goals: [],
      claims: [],
      observations: [],
      playerBindings: [
        { principalId: options.principalId, characterId: player.characterId, sessionId: options.sessionId },
      ],
      plugins: [
        pack.content.world.coreProfiles.sceneDecision,
        pack.content.world.coreProfiles.agentContext,
        {
          pluginId: pack.content.world.coreProfiles.presentation.profileId,
          version: pack.content.world.coreProfiles.presentation.version,
        },
      ],
      contentPack: contentPackBindingV2(pack),
      reactionPolicy:
        pack.reaction.mode === 'disabled'
          ? { version: 'reaction-policy/v1' as const, mode: 'disabled' as const }
          : { version: 'reaction-policy/v1' as const, mode: 'responsive' as const, profile: pack.reaction.profile },
      manifestationPolicy: { version: 'manifestation-policy/v1' as const, mode: pack.manifestation.mode },
      interactionCatalog: pack.interactions,
      actionGroupPolicy,
      // The world's own answer about player input, or the legacy route a pack that says nothing means.
      playerInputPolicy: pack.content.world.playerInputPolicy ?? { version: 'legacy-speech/v1' as const },
    }
    // The selection and the action group policy are the whole of what v10 adds, so the spec hash
    // commits to them beside the v6 spec rather than restating the entire runtime underneath.
    const { interactionCatalog, ...withoutSelection } = normalizedRuntime
    const specHash = hashWorldJson('world-pack-runtime-spec/interactions-v2', {
      baseSpecHash: hashWorldJson('world-pack-runtime-spec/v4', withoutSelection),
      interactionCatalog,
    })
    const genesisPlanHash = hashWorldJson('world-pack-genesis-semantic-plan/v5', {
      address: options.address,
      packHash: pack.packHash,
      characters,
      scenes,
      cognition: pack.content.cognition,
      initialFacts: pack.content.world.initialFacts,
      memorySeedDocuments: pack.content.documents.filter(isMemorySeedDocument),
    })
    const manifest: CompiledWorldManifestV10 = {
      ...normalizedRuntime,
      specHash,
      genesisPlanHash,
      canonicalVersion: 'world-json/v1',
      hashVersion: 'sha256/v1',
    }
    const manifestHash = hashWorldJson('compiled-world-manifest', manifest)
    const upserts = ordered.map(value => ({ eventType: 'entity.upsert', eventVersion: 1, data: value }))
    // 初始持有需要先创建角色。旧包仍保持物品在角色之前的事件序列。
    const held = ordered.some(value => value.parent?.kind === 'character')
    const genesisEvents: readonly WorldEventDraft[] = [
      { eventType: 'world.created', eventVersion: 1, data: { specHash } },
      { eventType: 'world.manifest-locked', eventVersion: 1, data: { manifestHash, genesisPlanHash } },
      ...pack.content.locations.map(value => ({ eventType: 'location.upsert', eventVersion: 1, data: value })),
      ...(held ? [] : upserts),
      ...characters.flatMap(value => [
        { eventType: 'character.created', eventVersion: 1, data: { ...value, lifecycleState: 'active' } },
        ...(value.lifecycle === 'active'
          ? []
          : [
              {
                eventType: 'character.lifecycle-changed',
                eventVersion: 1,
                data: {
                  characterId: value.characterId,
                  lifecycleState: value.lifecycle,
                  transition: 'world-pack-genesis/v2',
                },
              },
            ]),
      ]),
      ...(held ? upserts : []),
      ...scenes.map(value => ({
        eventType: 'scene.upsert',
        eventVersion: 1,
        data: {
          sceneId: value.sceneId,
          value: { lifecycle: value.lifecycle, locationId: value.locationId, participantIds: value.participantIds },
        },
      })),
      ...genesisCognitionEvents(pack),
      ...initialAttentionEvents(manifest),
      { eventType: 'player.binding.upsert', eventVersion: 1, data: normalizedRuntime.playerBindings[0]! },
      { eventType: 'world.lifecycle-changed', eventVersion: 1, data: { lifecycleState: 'active' } },
    ]
    return {
      manifest: pack.composedLayers ? immutableCopy(manifest) : manifest,
      manifestHash,
      genesisEvents,
      genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
    }
  }
}

function validateOperationRecipients(pack: CompiledWorldPackV5): void {
  const grants = pack.operationGrants
  if (!grants) return
  const characters = new Set<string>(pack.content.characters.map(character => character.characterId))
  function check(id: string, path: string) {
    if (!characters.has(id))
      failWorldPackContract('PACK_REFERENCE_INVALID', 'worldpack.json', path, 'unknown Character ' + id)
  }
  const token = (id: string) => id.replaceAll('~', '~0').replaceAll('/', '~1')
  for (const id of Object.keys(grants.characters ?? {})) check(id, '/operationGrants/characters/' + token(id))
  for (const [group, rule] of Object.entries(grants.groups ?? {})) {
    const path = '/operationGrants/groups/' + token(group) + '/members/'
    rule.members.forEach((id, index) => check(id, path + index))
  }
}

/** Every catalog binding must name a target the compiled content actually declares. */
function validateInteractionTargets(pack: CompiledWorldPackV5): void {
  const entityIds = new Set(pack.content.entities.map(value => value.entityId))
  const characterIds = new Set(pack.content.characters.map(value => value.characterId))
  const definitionRefs = new Set(pack.interactions.definitions.map(entry => `${entry.ref.id}@${entry.ref.version}`))
  const definitionIds = new Set(pack.interactions.definitions.map(entry => entry.ref.id))
  for (const binding of pack.interactions.bindings) {
    if (binding.targetRef.kind === 'relation') {
      // The id names the class: a definition the catalog enabled and whose instances may be addressed.
      if (!definitionIds.has(binding.targetRef.id)) {
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'worldpack.json',
          '/interactions/bindings',
          `binding ${binding.bindingId} names relation class ${binding.targetRef.id}, which the catalog does not enable`,
        )
      }
    } else {
      const declared = binding.targetRef.kind === 'entity' ? entityIds : characterIds
      if (!declared.has(binding.targetRef.id)) {
        failWorldPackContract(
          'PACK_REFERENCE_INVALID',
          'worldpack.json',
          '/interactions/bindings',
          `binding ${binding.bindingId} names an unknown ${binding.targetRef.kind} target`,
        )
      }
    }
    if (!definitionRefs.has(`${binding.definitionRef.id}@${binding.definitionRef.version}`)) {
      failWorldPackContract(
        'PACK_REFERENCE_INVALID',
        'worldpack.json',
        '/interactions/bindings',
        `binding ${binding.bindingId} references a definition outside the catalog`,
      )
    }
  }
}

// Freeze owned data only. Parsed locks and runtime addresses can still belong to the caller.
function immutableCopy<T extends WorldJsonValue>(value: T): T {
  function freeze(item: WorldJsonValue) {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      for (const child of Object.values(item)) freeze(child)
      Object.freeze(item)
    }
  }
  const copy = structuredClone(value)
  freeze(copy)
  return copy
}

function verifyPack(input: unknown) {
  const pack = parseCompiledWorldPackV5(input)
  const { packHash: claimedHash, ...unsigned } = pack
  if (packHashV5(unsigned) !== claimedHash)
    failWorldPackContract(
      'PACK_SOURCE_INVALID',
      'worldpack.json',
      '/packHash',
      'does not match the compiled v5 envelope content',
    )
  const ordered = validateV2References(pack.content)
  validateOperationRecipients(pack)
  validateInteractionTargets(pack)
  return { pack: pack.composedLayers ? immutableCopy(pack) : pack, ordered }
}

export function verifyCompiledWorldPackV5(input: unknown): CompiledWorldPackV5 {
  return verifyPack(input).pack
}

/** Canonical bytes for the immutable worldpack/v5 artifact. */
export function canonicalWorldPackBytesV5(input: unknown): Uint8Array {
  return canonicalizeWorldJson(verifyCompiledWorldPackV5(input))
}
