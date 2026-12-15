import {
  hashWorldJson,
  isJsonObject,
  type WorldEventDraft,
  type WorldHash,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'

const source = 'runtime-content/v1'
export const runtimeContentTransaction = 'runtime-content:'

export interface RuntimeContentAuthority extends WorldJsonObject {
  source: typeof source
  previousRevision: WorldHash
  requestId: string
  proposal: WorldJsonObject
  // Absent only for the original V1 saves; new publications pin the proposal and resolved definition.
  proposalHash?: WorldHash
  resolved?: WorldJsonObject
  activation: WorldJsonObject
  locations: WorldJsonObject[]
  characters: WorldJsonObject[]
  scenes: WorldJsonObject[]
  entities?: WorldJsonObject[]
  memberships?: WorldJsonObject[]
  statusDefaults?: WorldJsonObject
  lifecycle?: WorldJsonObject
}

export function runtimeContentRecord(value: WorldJsonObject): RuntimeContentAuthority {
  const row = value as RuntimeContentAuthority
  if (
    row.source !== source ||
    typeof row.previousRevision !== 'string' ||
    typeof row.requestId !== 'string' ||
    !isJsonObject(row.proposal) ||
    !isJsonObject(row.activation) ||
    ((row.proposalHash !== undefined || row.resolved !== undefined) &&
      (row.proposalHash !== hashWorldJson(source, row.proposal) || !isJsonObject(row.resolved))) ||
    ![row.locations, row.characters, row.scenes].every(list => Array.isArray(list) && list.every(isJsonObject))
  ) {
    throw new TypeError('Invalid runtime content authority')
  }
  if (row.resolved?.version === 2) {
    // A publication may introduce ordinary, initially unheld objects. Custody thereafter is event-driven.
    if (
      row.entities !== undefined &&
      (!Array.isArray(row.entities) ||
        !row.entities.length ||
        row.entities.length > 8 ||
        !row.entities.every(
          item =>
            isJsonObject(item) &&
            Object.keys(item).length === 4 &&
            typeof item.entityId === 'string' &&
            /^entity:[a-z0-9-]{1,80}$/u.test(item.entityId) &&
            typeof item.name === 'string' &&
            item.name.trim().length > 0 &&
            item.name.length <= 80 &&
            typeof item.kind === 'string' &&
            item.kind.trim().length > 0 &&
            item.kind.length <= 80 &&
            typeof item.locationId === 'string' &&
            item.locationId.startsWith('location:'),
        ))
    )
      throw new TypeError('Invalid runtime entity declaration')
    if (
      !Array.isArray(row.memberships) ||
      !row.memberships.every(isJsonObject) ||
      (row.statusDefaults !== undefined && !isJsonObject(row.statusDefaults))
    )
      throw new TypeError('Invalid runtime content initializers')
    if (row.lifecycle !== undefined) {
      const update = row.lifecycle
      const list = (value: unknown): value is string[] =>
        Array.isArray(value) &&
        value.length <= 8 &&
        value.every(id => typeof id === 'string') &&
        new Set(value).size === value.length
      if (
        !isJsonObject(update) ||
        Object.keys(update).length !== 2 ||
        !list(update.closedLocations) ||
        !list(update.departedCharacters) ||
        update.closedLocations.length + update.departedCharacters.length === 0 ||
        update.closedLocations.length + update.departedCharacters.length > 8
      )
        throw new TypeError('Invalid runtime content lifecycle')
    }
  } else if (
    row.memberships !== undefined ||
    row.statusDefaults !== undefined ||
    row.lifecycle !== undefined ||
    row.entities !== undefined
  ) {
    throw new TypeError('Extended initializers require runtime content format 2')
  }
  return row
}

/** Only append-only content lists may be overlaid. Base activation and registry hashes remain frozen. */
export function appendRuntimeContent(
  manifest: WorldJsonObject,
  revision: WorldHash,
  addition: RuntimeContentAuthority,
) {
  if (addition.previousRevision !== revision) throw new TypeError('Runtime content revision is stale or divergent')
  const next = { ...manifest }
  for (const [key, id] of [
    ['locations', 'locationId'],
    ['characters', 'characterId'],
    ['scenes', 'sceneId'],
    ['entities', 'entityId'],
  ] as const) {
    const rows = addition[key]
    if (rows === undefined) continue
    const prior = manifest[key]
    if (!Array.isArray(prior)) throw new TypeError('Runtime content requires an authored manifest')
    const ids = new Set(prior.map(row => (row as WorldJsonObject)[id]))
    for (const row of rows) {
      const name = row[id]
      if (typeof name !== 'string' || ids.has(name))
        throw new TypeError('Runtime content cannot replace an existing ID')
      ids.add(name)
    }
    next[key] = [...prior, ...rows]
  }
  if (addition.entities) {
    const available = new Set((next.locations as WorldJsonObject[]).map(location => location.locationId))
    if (addition.entities.some(row => !available.has(row.locationId)))
      throw new TypeError('Runtime entity requires an existing or newly declared location')
  }
  if (addition.resolved?.version === 2) {
    const priorScenes = new Map((manifest.scenes as WorldJsonObject[]).map(scene => [scene.sceneId, scene.locationId]))
    const locations = new Set(addition.locations.map(location => location.locationId))
    const populated = new Set<unknown>()
    const newCharacters = new Map<unknown, unknown>(addition.characters.map(c => [c.characterId, c.locationId]))
    const seen = new Set<unknown>()
    const checkMember = (id: unknown, locationId: unknown) => {
      if (typeof id !== 'string' || !newCharacters.has(id) || newCharacters.get(id) !== locationId || seen.has(id))
        throw new TypeError('Initial scene membership does not match an added character')
      seen.add(id)
    }
    for (const scene of addition.scenes) {
      if (
        !locations.has(scene.locationId) ||
        populated.has(scene.locationId) ||
        scene.lifecycle !== 'active' ||
        !Array.isArray(scene.participantIds)
      )
        throw new TypeError('Invalid new scene location or participants')
      populated.add(scene.locationId)
      for (const id of scene.participantIds) checkMember(id, scene.locationId)
    }
    if (populated.size !== locations.size) throw new TypeError('Missing scene for an added location')
    for (const member of addition.memberships!) {
      if (
        !priorScenes.has(member.sceneId) ||
        (member.activate !== undefined && member.activate !== true) ||
        Object.keys(member).some(key => !['sceneId', 'characterId', 'activate'].includes(key))
      )
        throw new TypeError('Invalid existing scene membership')
      checkMember(member.characterId, priorScenes.get(member.sceneId))
    }
    if (seen.size !== newCharacters.size) throw new TypeError('Missing scene for an added character')
    if (addition.statusDefaults) {
      const { source, changes, reveals } = addition.statusDefaults
      if (
        Object.keys(addition.statusDefaults).length !== 3 ||
        !isJsonObject(source) ||
        source.kind !== 'initial' ||
        Object.keys(source).length !== 1 ||
        !Array.isArray(changes) ||
        !changes.length ||
        !Array.isArray(reveals) ||
        !changes.every(c => isJsonObject(c) && newCharacters.has(c.holderId)) ||
        !reveals.every(c => isJsonObject(c) && c.observerId === c.holderId && newCharacters.has(c.holderId))
      )
        throw new TypeError('Runtime defaults may initialize only their own new characters')
    }
  }
  return { manifest: next, manifestHash: hashWorldJson('compiled-world-manifest', next) }
}

/** Require authority and initialization to describe the same publication, not competing state snapshots. */
export function checkRuntimeInitializers(events: readonly WorldEventDraft[], record: RuntimeContentAuthority) {
  const expected = [
    ...record.locations.map(data => ['location.upsert', data] as const),
    ...record.characters.map(data => ['character.created', { ...data, lifecycleState: 'active' }] as const),
    ...record.scenes.map(({ sceneId, ...value }) => {
      if (typeof sceneId !== 'string') throw new TypeError('Runtime scene ID must be a string')
      return ['scene.upsert', { sceneId, value }] as const
    }),
    ...(record.memberships ?? []).flatMap(({ sceneId, characterId, activate }) => [
      ...(activate ? [['scene.activated', { sceneId: sceneId! }] as const] : []),
      ['scene.member_joined', { sceneId: sceneId!, characterId: characterId! }] as const,
    ]),
    ...(record.entities ?? []).map(data => ['entity.upsert', data] as const),
    ...(record.statusDefaults ? [['status.updated', record.statusDefaults] as const] : []),
    ...((record.lifecycle?.closedLocations ?? []) as string[]).map(
      locationId => ['location.upsert', { locationId, directorAccess: 'closed' }] as const,
    ),
    ...((record.lifecycle?.departedCharacters ?? []) as string[]).map(
      characterId => ['character.lifecycle-changed', { characterId, lifecycleState: 'departed' }] as const,
    ),
  ]
  if (
    events.length !== expected.length + 1 ||
    events.at(-1)?.eventType !== 'world.tick-advanced' ||
    expected.some(
      ([type, value], index) =>
        events[index]?.eventType !== type ||
        hashWorldJson(source, events[index]!.data) !== hashWorldJson(source, value),
    )
  ) {
    throw new TypeError('Runtime content initialization disagrees with its committed authority')
  }
}
