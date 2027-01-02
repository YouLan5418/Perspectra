import {
  canonicalizeWorldJson,
  jsonArrayAt,
  isJsonObject,
  jsonHashAt,
  jsonKeysAt,
  jsonObjectAt,
  jsonTextAt,
  jsonUniqueAt,
  compareWorldText,
  hashWorldJson,
  RUNTIME_REGISTRY_LOCKS,
  BASIC_VOCABULARY_LOCKS,
  type InteractionBindingV3,
  type InteractionImplementationLock,
  type InteractionRef,
  type InteractionTargetRef,
  type ReactionPolicyV1,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import type {
  CompiledWorldManifest,
  CompiledWorldManifestV10,
  FrozenRegistry,
  ManifestRegistries,
  ManifestationPolicyV1,
  PlayerInputPolicyV1,
  RegistryDefinition,
} from '@perspectra/sdk/contracts'

export type {
  CharacterSpec,
  ClaimSpec,
  CompiledWorldManifest,
  CompiledWorldManifestV10,
  CompiledWorldSpec,
  ContentPackCharacterSpecV2,
  ContentPackCompilerIdentity,
  ContentPackManifestBindingV2,
  ContentPackPluginLock,
  ContentPackRuntimeCapabilities,
  ContentPackRuntimeCapabilitiesV2,
  EntitySpec,
  FrozenRegistry,
  GoalSpec,
  LocationSpec,
  ManifestRegistries,
  ManifestationPolicyV1,
  ObservationSpec,
  PlayerBindingSpec,
  PlayerInputPolicyV1,
  PluginSpec,
  RegistryDefinition,
  RuntimePolicy,
  SceneSpec,
  SceneSpecV2,
  WorldMetadata,
} from '@perspectra/sdk/contracts'

/** Reject untrusted non-v10 manifests before the frozen interaction runtime uses them. */
export function manifestUsesFrozenInteractions(manifest: CompiledWorldManifest): manifest is CompiledWorldManifestV10 {
  return manifest.schemaVersion === 10
}

/** Validate a stored Manifest before opening its runtime view. */
export function runtimeManifestFromStored(value: WorldJsonValue): CompiledWorldManifestV10 {
  canonicalizeWorldJson(value)
  return validateRuntimeFields(value)
}

/** Only a fresh SQLite read is already canonical-checked by parseWorldJson.
 * Never accept a caller-provided value here; validate synchronously before exposing it. */
export function readRuntimeManifest(store: WorldStore, address: WorldAddress, throughSeq?: number) {
  const record = WorldStore.readFreshManifest(store, address, throughSeq)
  if (record === undefined) return undefined
  return { manifest: validateRuntimeFields(record.manifest), manifestHash: record.manifestHash }
}

export function requireRuntimeManifest(store: WorldStore, address: WorldAddress, throughSeq?: number) {
  const record = readRuntimeManifest(store, address, throughSeq)
  if (record === undefined) throw new Error('branch runtime has no stored Manifest')
  return record
}

function validateRuntimeFields(value: WorldJsonValue): CompiledWorldManifestV10 {
  const root = jsonObjectAt(value, 'StoredWorldManifest')
  if (root.schemaVersion !== 10) throw new TypeError('stored Manifest schemaVersion is unsupported')
  const policy = jsonObjectAt(root.actionGroupPolicy, 'actionGroupPolicy')
  jsonKeysAt(policy, 'actionGroupPolicy', ['version'])
  if (policy.version !== 'bounded-action-group/v2') throw new TypeError('unsupported action group policy')
  if (jsonObjectAt(root.manifestationPolicy, 'manifestationPolicy').mode !== 'enabled') {
    throw new TypeError('action groups require manifestation enabled')
  }
  const locations = jsonArrayAt(root.locations, 'StoredWorldManifest.locations')
  const entities = jsonArrayAt(root.entities, 'StoredWorldManifest.entities')
  let spatial = root.entityTemplates !== undefined
  const entityIds = new Set(
    entities.map(value => {
      const row = jsonObjectAt(value, 'StoredWorldManifest.entity')
      spatial ||= row.parent !== undefined || row.access !== undefined || row.templateId !== undefined
      return jsonTextAt(row.entityId, 'StoredWorldManifest.entity.entityId')
    }),
  )
  const characterIds = new Set(
    jsonArrayAt(root.characters, 'StoredWorldManifest.characters').map(value =>
      jsonTextAt(
        jsonObjectAt(value, 'StoredWorldManifest.character').characterId,
        'StoredWorldManifest.character.characterId',
      ),
    ),
  )
  // 复用交互目录原有的目标扫描，旧清单无需构建空间索引。
  if (spatial || locations.some(row => isJsonObject(row) && row.exits !== undefined)) {
    if (entityIds.size !== entities.length) throw new TypeError('StoredWorldManifest.entities contains duplicate ids')
    validateSpatialFields(locations, entities, characterIds, root.entityTemplates)
  }
  parseStoredInteractionSelection(root, entityIds, characterIds)
  if (Object.hasOwn(root, 'playerInputPolicy')) parsePlayerInputPolicy(root.playerInputPolicy)
  const runtimePolicy = jsonObjectAt(root.runtimePolicy, 'StoredWorldManifest.runtimePolicy')
  jsonKeysAt(runtimePolicy, 'StoredWorldManifest.runtimePolicy', [
    'npcInitialAvailability',
    'playerInitialAvailability',
  ])
  if (runtimePolicy.npcInitialAvailability !== 'provisioning' && runtimePolicy.npcInitialAvailability !== 'ready') {
    throw new TypeError('stored Manifest npcInitialAvailability is invalid')
  }
  if (runtimePolicy.playerInitialAvailability !== 'ready')
    throw new TypeError('stored Manifest playerInitialAvailability is invalid')
  jsonArrayAt(root.playerBindings, 'StoredWorldManifest.playerBindings')
  {
    const contentPack = jsonObjectAt(root.contentPack, 'StoredWorldManifest.contentPack')
    jsonKeysAt(
      contentPack,
      'StoredWorldManifest.contentPack',
      [
        'schemaVersion',
        'packId',
        'packVersion',
        'packHash',
        'compiler',
        'pluginLocks',
        'vocabularyLocks',
        'registryLocks',
        'runtimeCapabilities',
        'presentation',
        'initialFacts',
        'memory',
        'documents',
        'markdown',
      ],
      { optional: ['composedLayers'] },
    )
    if (contentPack.schemaVersion !== 2) throw new TypeError('stored Manifest contentPack schemaVersion is unsupported')
    jsonTextAt(contentPack.packId, 'StoredWorldManifest.contentPack.packId')
    jsonTextAt(contentPack.packVersion, 'StoredWorldManifest.contentPack.packVersion')
    jsonHashAt(contentPack.packHash, 'StoredWorldManifest.contentPack.packHash')
    const compiler = jsonObjectAt(contentPack.compiler, 'StoredWorldManifest.contentPack.compiler')
    jsonKeysAt(compiler, 'StoredWorldManifest.contentPack.compiler', [
      'id',
      'version',
      'contractVersion',
      'canonicalJsonVersion',
      'limitsProfile',
    ])
    for (const field of ['id', 'version', 'contractVersion', 'canonicalJsonVersion', 'limitsProfile'] as const) {
      jsonTextAt(compiler[field], `StoredWorldManifest.contentPack.compiler.${field}`)
    }
    if (compiler.canonicalJsonVersion !== 'world-json/v1')
      throw new TypeError('stored Manifest contentPack compiler canonicalJsonVersion is unsupported')
    const locks = jsonArrayAt(contentPack.pluginLocks, 'StoredWorldManifest.contentPack.pluginLocks').map(
      (value, index) => {
        const path = `StoredWorldManifest.contentPack.pluginLocks[${index}]`
        const lock = jsonObjectAt(value, path)
        jsonKeysAt(lock, path, ['kind', 'id', 'version', 'pluginHash'])
        return {
          kind: jsonTextAt(lock.kind, `${path}.kind`),
          id: jsonTextAt(lock.id, `${path}.id`),
          version: jsonTextAt(lock.version, `${path}.version`),
          pluginHash: jsonHashAt(lock.pluginHash, `${path}.pluginHash`),
        }
      },
    )
    jsonUniqueAt(
      locks.map(lock => lock.kind),
      'StoredWorldManifest.contentPack.pluginLocks',
    )
    const capabilities = jsonObjectAt(
      contentPack.runtimeCapabilities,
      'StoredWorldManifest.contentPack.runtimeCapabilities',
    )
    jsonKeysAt(capabilities, 'StoredWorldManifest.contentPack.runtimeCapabilities', [
      'publicSpeechObservationVersion',
      'cognitionProjectionVersion',
      'sceneDecisionVersion',
      'cognitiveMemoryVersion',
      'agentContextVersion',
    ])
    if (capabilities.publicSpeechObservationVersion !== 1)
      throw new TypeError('stored Manifest publicSpeechObservationVersion is unsupported')
    if (
      capabilities.cognitionProjectionVersion !== 1 ||
      capabilities.sceneDecisionVersion !== 2 ||
      capabilities.cognitiveMemoryVersion !== 2 ||
      capabilities.agentContextVersion !== 2
    ) {
      throw new TypeError('stored Manifest runtime capability is unsupported')
    }
    const presentation = jsonObjectAt(contentPack.presentation, 'StoredWorldManifest.contentPack.presentation')
    jsonKeysAt(presentation, 'StoredWorldManifest.contentPack.presentation', ['schemaVersion', 'locale', 'style'])
    if (presentation.schemaVersion !== 'worldpack-presentation/v1')
      throw new TypeError('stored Manifest presentation schemaVersion is unsupported')
    if (presentation.locale !== 'en' && presentation.locale !== 'zh-CN')
      throw new TypeError('stored Manifest presentation locale is unsupported')
    if (presentation.style !== 'plain') throw new TypeError('stored Manifest presentation style is unsupported')
    const facts = jsonArrayAt(contentPack.initialFacts, 'StoredWorldManifest.contentPack.initialFacts')
    const factIds = facts.map((value, index) => {
      const path = `StoredWorldManifest.contentPack.initialFacts[${index}]`
      const fact = jsonObjectAt(value, path)
      jsonKeysAt(fact, path, ['factId', 'proposition', 'initialAudience'])
      const audience = jsonArrayAt(fact.initialAudience, `${path}.initialAudience`).map((entry, audienceIndex) =>
        jsonTextAt(entry, `${path}.initialAudience[${audienceIndex}]`),
      )
      jsonUniqueAt(audience, `${path}.initialAudience`)
      return jsonTextAt(fact.factId, `${path}.factId`)
    })
    jsonUniqueAt(factIds, 'StoredWorldManifest.contentPack.initialFacts')
    exactLockedArray(
      contentPack.vocabularyLocks,
      BASIC_VOCABULARY_LOCKS,
      'StoredWorldManifest.contentPack.vocabularyLocks',
    )
    exactLockedArray(contentPack.registryLocks, RUNTIME_REGISTRY_LOCKS, 'StoredWorldManifest.contentPack.registryLocks')
    jsonArrayAt(contentPack.memory, 'StoredWorldManifest.contentPack.memory')
    jsonArrayAt(contentPack.documents, 'StoredWorldManifest.contentPack.documents')
    jsonArrayAt(contentPack.markdown, 'StoredWorldManifest.contentPack.markdown')
    if (contentPack.composedLayers !== undefined) {
      const layers = jsonArrayAt(contentPack.composedLayers, 'StoredWorldManifest.contentPack.composedLayers')
      if (layers.length > 32) throw new TypeError('StoredWorldManifest.contentPack.composedLayers exceeds limit')
      for (let index = 0; index < layers.length; index++) {
        const path = `StoredWorldManifest.contentPack.composedLayers[${index}]`
        const layer = jsonObjectAt(layers[index], path)
        jsonKeysAt(layer, path, ['packId', 'packVersion', 'packHash'])
        jsonTextAt(layer.packId, `${path}.packId`)
        jsonTextAt(layer.packVersion, `${path}.packVersion`)
        jsonHashAt(layer.packHash, `${path}.packHash`)
      }
    }
  }
  parseReactionPolicy(root.reactionPolicy)
  parseManifestationPolicy(root.manifestationPolicy)
  return value as CompiledWorldManifestV10
}

function validateAccess(value: unknown, path: string) {
  const access = jsonObjectAt(value, path)
  jsonKeysAt(access, path, ['open', 'transparent'])
  if (typeof access.open !== 'boolean' || typeof access.transparent !== 'boolean')
    throw new TypeError(`${path} requires boolean open and transparent`)
}

function validateSpatialFields(
  locations: readonly unknown[],
  entities: readonly unknown[],
  characterIds: ReadonlySet<string>,
  templates: unknown,
) {
  const locationIds = locations.map((value, index) => {
    const path = `StoredWorldManifest.locations[${index}]`
    return jsonTextAt(jsonObjectAt(value, path).locationId, `${path}.locationId`)
  })
  jsonUniqueAt(locationIds, 'StoredWorldManifest.locations')
  const places = new Set(locationIds)
  for (const [index, value] of locations.entries()) {
    const path = `StoredWorldManifest.locations[${index}]`
    const { exits } = jsonObjectAt(value, path)
    if (exits === undefined) continue
    const ids = jsonArrayAt(exits, `${path}.exits`).map((exit, i) => jsonTextAt(exit, `${path}.exits[${i}]`))
    jsonUniqueAt(ids, `${path}.exits`)
    for (const id of ids)
      if (id === locationIds[index] || !places.has(id)) throw new TypeError(`${path} invalid exit ${id}`)
  }
  const templateIds = new Set<string>()
  if (templates !== undefined) {
    const rows = jsonArrayAt(templates, 'StoredWorldManifest.entityTemplates')
    if (rows.length > 128) throw new TypeError('StoredWorldManifest exceeds 128 templates')
    for (const [index, value] of rows.entries()) {
      const path = `StoredWorldManifest.entityTemplates[${index}]`
      const row = jsonObjectAt(value, path)
      jsonKeysAt(row, path, ['templateId', 'kind'], { optional: ['name', 'access'] })
      const id = jsonTextAt(row.templateId, `${path}.templateId`)
      if (templateIds.has(id)) throw new TypeError(`${path} duplicate template ${id}`)
      templateIds.add(id)
      jsonTextAt(row.kind, `${path}.kind`)
      if (row.name !== undefined) jsonTextAt(row.name, `${path}.name`)
      if (row.access !== undefined) validateAccess(row.access, `${path}.access`)
    }
  }
  const containers = new Set<string>()
  const parents = new Map<string, string>()
  const children = new Map<string, number>()
  for (const [index, value] of entities.entries()) {
    const path = `StoredWorldManifest.entities[${index}]`
    const row = jsonObjectAt(value, path)
    const id = jsonTextAt(row.entityId, `${path}.entityId`)
    if (!places.has(jsonTextAt(row.locationId, `${path}.locationId`))) throw new TypeError(`${path} unknown location`)
    if (row.access !== undefined) {
      validateAccess(row.access, `${path}.access`)
      containers.add(id)
    }
    if (row.templateId !== undefined && !templateIds.has(jsonTextAt(row.templateId, `${path}.templateId`)))
      throw new TypeError(`${path} unknown template`)
    if (row.parent === undefined) continue
    const parent = jsonObjectAt(row.parent, `${path}.parent`)
    jsonKeysAt(parent, `${path}.parent`, ['kind', 'id'])
    const target = jsonTextAt(parent.id, `${path}.parent.id`)
    if (parent.kind === 'entity') {
      parents.set(id, target)
      const count = (children.get(target) ?? 0) + 1
      if (count > 64) throw new TypeError(`${path} container exceeds 64 children`)
      children.set(target, count)
    } else if (parent.kind === 'location') {
      if (target !== row.locationId) throw new TypeError(`${path} parent location must match locationId`)
    } else if (parent.kind !== 'character' || !characterIds.has(target)) {
      throw new TypeError(`${path} invalid parent`)
    }
  }
  // 仅实体间的边计入嵌套层数，限制遍历长度也能安全拒绝任意长度的环。
  for (const id of parents.keys()) {
    let target = parents.get(id)
    for (let depth = 1; target !== undefined; depth++) {
      if (!containers.has(target)) throw new TypeError(`${id} unknown or non-container parent ${target}`)
      if (id === target || depth > 4) throw new TypeError(`${id} cyclic parent or nesting depth exceeds 4`)
      target = parents.get(target)
    }
  }
}

/** Definition and package identity is an id plus a positive integer version, never a label. */
function referenceAt(value: unknown, path: string): InteractionRef {
  const row = jsonObjectAt(value, path)
  jsonKeysAt(row, path, ['id', 'version'])
  const version = row.version
  if (!Number.isSafeInteger(version) || (version as number) < 1)
    throw new TypeError(`${path}.version must be a positive safe integer`)
  return { id: jsonTextAt(row.id, `${path}.id`), version: version as number }
}

function implementationLockAt(value: unknown, path: string): InteractionImplementationLock {
  const row = jsonObjectAt(value, path)
  jsonKeysAt(row, path, ['ref', 'implementationHash', 'dependencies'])
  const dependencies = jsonArrayAt(row.dependencies, `${path}.dependencies`).map((entry, index) =>
    referenceAt(entry, `${path}.dependencies[${index}]`),
  )
  jsonUniqueAt(
    dependencies.map(entry => `${entry.id}@${entry.version}`),
    `${path}.dependencies`,
  )
  return {
    ref: referenceAt(row.ref, `${path}.ref`),
    implementationHash: jsonHashAt(row.implementationHash, `${path}.implementationHash`),
    dependencies,
  }
}

const MAXIMUM_STORED_INTERACTION_PACKAGES = 32
const MAXIMUM_STORED_INTERACTION_DEFINITIONS = 128
const MAXIMUM_STORED_INTERACTION_BINDINGS = 4096

/**
 * The v10 stored Manifest carries the frozen world selection the Host has to resolve before it may
 * write. Every reference is re-read here rather than trusted: a stored Manifest is bytes, and this
 * view is what decides whether the world opens at all. A binding target that the world does not
 * declare is refused, which is also what keeps a static Manifest from naming a relation instance it
 * could not have derived.
 */
function parseStoredInteractionSelection(
  root: Record<string, unknown>,
  entityIds: ReadonlySet<string>,
  characterIds: ReadonlySet<string>,
): void {
  const path = 'StoredWorldManifest.interactionCatalog'
  const catalog = jsonObjectAt(root.interactionCatalog, path)
  jsonKeysAt(catalog, path, ['version', 'packages', 'definitions', 'bindings'])
  if (catalog.version !== 'interaction-catalog/v3') throw new TypeError('Manifest v10 requires interaction-catalog/v3')
  const packages = jsonArrayAt(catalog.packages, `${path}.packages`).map((entry, index) =>
    implementationLockAt(entry, `${path}.packages[${index}]`),
  )
  if (packages.length > MAXIMUM_STORED_INTERACTION_PACKAGES)
    throw new TypeError(`${path}.packages is outside the frozen selection budget`)
  jsonUniqueAt(
    packages.map(entry => `${entry.ref.id}@${entry.ref.version}`),
    `${path}.packages`,
  )
  const definitions = jsonArrayAt(catalog.definitions, `${path}.definitions`).map((entry, index) => {
    const at = `${path}.definitions[${index}]`
    const row = jsonObjectAt(entry, at)
    jsonKeysAt(row, at, ['ref', 'definitionHash', 'implementationHash'])
    return {
      ref: referenceAt(row.ref, `${at}.ref`),
      definitionHash: jsonHashAt(row.definitionHash, `${at}.definitionHash`),
      implementationHash: jsonHashAt(row.implementationHash, `${at}.implementationHash`),
    }
  })
  if (packages.length === 0 && definitions.length !== 0)
    throw new TypeError(`${path} cannot select definitions without packages`)
  if (definitions.length > MAXIMUM_STORED_INTERACTION_DEFINITIONS)
    throw new TypeError(`${path}.definitions is outside the frozen selection budget`)
  jsonUniqueAt(
    definitions.map(entry => `${entry.ref.id}@${entry.ref.version}`),
    `${path}.definitions`,
  )
  const enabled = new Set(definitions.map(entry => `${entry.ref.id}@${entry.ref.version}`))
  const enabledIds = new Set(definitions.map(entry => entry.ref.id))
  const bindings = jsonArrayAt(catalog.bindings, `${path}.bindings`).map((entry, index): InteractionBindingV3 => {
    const at = `${path}.bindings[${index}]`
    const row = jsonObjectAt(entry, at)
    jsonKeysAt(row, at, ['bindingId', 'targetRef', 'definitionRef', 'config'])
    const targetRow = jsonObjectAt(row.targetRef, `${at}.targetRef`)
    jsonKeysAt(targetRow, `${at}.targetRef`, ['kind', 'id'])
    if (targetRow.kind !== 'entity' && targetRow.kind !== 'character' && targetRow.kind !== 'relation') {
      throw new TypeError(`${at}.targetRef.kind is unknown`)
    }
    const targetRef: InteractionTargetRef = { kind: targetRow.kind, id: jsonTextAt(targetRow.id, `${at}.targetRef.id`) }
    const definitionRef = referenceAt(row.definitionRef, `${at}.definitionRef`)
    if (!enabled.has(`${definitionRef.id}@${definitionRef.version}`))
      throw new TypeError(`${at} references a definition the world did not enable`)
    if (targetRef.kind === 'relation') {
      // The id names the relation class - a definition this world enabled - not an instance, which a
      // static Manifest could never enumerate.
      if (!enabledIds.has(targetRef.id))
        throw new TypeError(`${at} names relation class ${targetRef.id}, which the world did not enable`)
    } else {
      const declared = targetRef.kind === 'entity' ? entityIds : characterIds
      if (!declared.has(targetRef.id)) throw new TypeError(`${at} names an unknown ${targetRef.kind} target`)
    }
    const config = jsonObjectAt(row.config, `${at}.config`)
    canonicalizeWorldJson(config as WorldJsonValue)
    return {
      bindingId: jsonTextAt(row.bindingId, `${at}.bindingId`),
      targetRef,
      definitionRef,
      config: config as WorldJsonObject,
    }
  })
  if (bindings.length > MAXIMUM_STORED_INTERACTION_BINDINGS)
    throw new TypeError(`${path}.bindings is outside the frozen selection budget`)
  jsonUniqueAt(
    bindings.map(entry => entry.bindingId),
    `${path}.bindings`,
  )
}

function parsePlayerInputPolicy(value: unknown): PlayerInputPolicyV1 {
  const policy = jsonObjectAt(value, 'StoredWorldManifest.playerInputPolicy')
  jsonKeysAt(policy, 'StoredWorldManifest.playerInputPolicy', ['version'])
  if (policy.version !== 'legacy-speech/v1' && policy.version !== 'player-intent/v1') {
    throw new TypeError('stored Manifest playerInputPolicy version is unsupported')
  }
  return policy as PlayerInputPolicyV1
}

function parseManifestationPolicy(value: unknown): ManifestationPolicyV1 {
  const policy = jsonObjectAt(value, 'StoredWorldManifest.manifestationPolicy')
  jsonKeysAt(policy, 'StoredWorldManifest.manifestationPolicy', ['version', 'mode'])
  if (policy.version !== 'manifestation-policy/v1')
    throw new TypeError('stored Manifest manifestationPolicy version is unsupported')
  if (policy.mode !== 'disabled' && policy.mode !== 'enabled')
    throw new TypeError('stored Manifest manifestationPolicy mode is unsupported')
  return policy as ManifestationPolicyV1
}

function parseReactionPolicy(value: unknown): ReactionPolicyV1 {
  const policy = jsonObjectAt(value, 'StoredWorldManifest.reactionPolicy')
  if (policy.mode === 'disabled') {
    jsonKeysAt(policy, 'StoredWorldManifest.reactionPolicy', ['version', 'mode'])
    if (policy.version !== 'reaction-policy/v1')
      throw new TypeError('stored Manifest reactionPolicy version is unsupported')
    return policy as ReactionPolicyV1
  }
  if (policy.mode === 'responsive') {
    jsonKeysAt(policy, 'StoredWorldManifest.reactionPolicy', ['version', 'mode', 'profile'])
    if (policy.version !== 'reaction-policy/v1')
      throw new TypeError('stored Manifest reactionPolicy version is unsupported')
    if (policy.profile !== 'responsive/v1' && policy.profile !== 'responsive/v2')
      throw new TypeError('stored Manifest reactionPolicy profile is unsupported')
    return policy as ReactionPolicyV1
  }
  throw new TypeError('stored Manifest reactionPolicy mode is unsupported')
}

export function runtimeManifestFromStoredRecord(
  record: { readonly manifest: WorldJsonValue } | undefined,
): CompiledWorldManifestV10 {
  if (record === undefined) throw new Error('branch runtime has no stored Manifest')
  return runtimeManifestFromStored(record.manifest)
}

function exactLockedArray(value: unknown, expected: WorldJsonValue, path: string): void {
  const actual = jsonArrayAt(value, path)
  if (!canonicalBytesEqual(actual as WorldJsonValue, expected))
    throw new TypeError(`${path} does not match the installed runtime registry`)
}

function canonicalBytesEqual(left: WorldJsonValue, right: WorldJsonValue): boolean {
  const leftBytes = canonicalizeWorldJson(left)
  const rightBytes = canonicalizeWorldJson(right)
  return leftBytes.length === rightBytes.length && leftBytes.every((byte, index) => byte === rightBytes[index])
}

function definition(name: string): RegistryDefinition {
  return { name, version: 1, schemaHash: hashWorldJson('registry-definition-schema', { name, version: 1 }) }
}

function registry(kind: string, names: readonly string[]): FrozenRegistry {
  const definitions = [...names].sort(compareWorldText).map(name => definition(name))
  return { definitions, registryHash: hashWorldJson(`compiled-${kind}-registry`, definitions) }
}

/**
 * The frozen execution vocabulary every current Manifest locks. Each registry hash covers the sorted
 * names, so adding or removing a name changes the Manifest hash of newly compiled worlds; the grouping
 * below is only for reading and has no effect on the hash.
 */
export function characterInteractionManifestRegistries(): ManifestRegistries {
  return {
    events: registry('event', [
      // World, character, scene and knowledge records.
      'action.rejected',
      'action.resolved',
      'character.created',
      'character.lifecycle-changed',
      'character.moved',
      'character.speak',
      'claim.remove',
      'claim.upsert',
      'entity.upsert',
      'goal.remove',
      'goal.upsert',
      'location.upsert',
      'observation.remove',
      'observation.upsert',
      'player.binding.upsert',
      'round.participant-terminal',
      'scene.remove',
      'scene.upsert',
      'visibility.remove',
      'visibility.upsert',
      'world.created',
      'world.lifecycle-changed',
      'world.manifest-locked',
      'world.logical-time-advanced',
      'world.deferred-work',
      'character.mind-policy',
      'world.tick-advanced',
      'entity.taken',
      // Character cognition and Scene lifecycle.
      'affect-episode.upsert',
      'character-goal.upsert',
      'character.reflect',
      'commitment.upsert',
      'inner-tension.upsert',
      'open-loop.upsert',
      'relationship-attitude.upsert',
      'subjective-claim.upsert',
      'scene.activated',
      'scene.closed',
      'scene.created',
      'scene.member_joined',
      'scene.member_left',
      // Visible manifestation.
      'character.manifested',
      'character.visible-state-removed',
      'character.visible-state-upserted',
      // Frozen interactions, relations and creator activity state.
      'entity.transferred',
      'activity.updated',
      'status.updated',
    ]),
    actions: registry('action', ['speak', 'move', 'interact']),
    projections: registry('projection', [
      'character',
      'claim',
      'goal',
      'observation',
      'scene',
      'visibility',
      'affect-episode',
      'character-goal',
      'commitment',
      'inner-tension',
      'open-loop',
      'relationship-attitude',
      'subjective-claim',
      'character-visible-state',
    ]),
    rules: registry('rule', ['builtin:speak-move/v2']),
  }
}
