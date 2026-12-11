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
  return row
}

/** Only the three append-only manifest lists may be overlaid. Base activation and registry hashes remain frozen. */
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
  ] as const) {
    const prior = manifest[key]
    if (!Array.isArray(prior)) throw new TypeError('Runtime content requires an authored manifest')
    const ids = new Set(prior.map(row => (row as WorldJsonObject)[id]))
    for (const row of addition[key]) {
      const name = row[id]
      if (typeof name !== 'string' || ids.has(name))
        throw new TypeError('Runtime content cannot replace an existing ID')
      ids.add(name)
    }
    next[key] = [...prior, ...addition[key]]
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
