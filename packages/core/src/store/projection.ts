import { foldEvents } from './event-read-scope.ts'
import type { DatabaseSync } from 'node:sqlite'
import {
  compareWorldText,
  hashWorldJson,
  worldAddressKey,
  type ProjectionBundle,
  type ProjectionKind,
  type ProjectionRecord,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  openOwnedDatabase,
  parseWorldJson,
  PROJECTION_APPLICATION_ID,
  rollbackAndThrow,
  worldJsonText,
} from './sqlite.ts'
import type { WorldStore } from './world-store.ts'

export const PROJECTION_EVENT_TYPES = [
  'claim.remove',
  'claim.upsert',
  'goal.remove',
  'goal.upsert',
  'observation.remove',
  'observation.upsert',
  'visibility.remove',
  'visibility.upsert',
] as const

const PROJECTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS projection_records (
  address_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('observation', 'claim', 'goal', 'visibility')),
  record_id TEXT NOT NULL,
  value_json TEXT NOT NULL,
  source_seq INTEGER NOT NULL,
  valid_from_seq INTEGER NOT NULL,
  valid_to_seq INTEGER,
  PRIMARY KEY(address_key, kind, record_id, valid_from_seq),
  CHECK(valid_to_seq IS NULL OR valid_to_seq > valid_from_seq)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS projection_records_one_current
  ON projection_records(address_key, kind, record_id) WHERE valid_to_seq IS NULL;
`

export function projectionOperation(
  event: StoredWorldEvent,
): { kind: ProjectionKind; operation: 'upsert' | 'remove'; id: string; value?: WorldJsonValue } | undefined {
  const match = /^(observation|claim|goal|visibility)\.(upsert|remove)$/.exec(event.eventType)
  if (match === null) return undefined
  const data = event.data as WorldJsonObject
  const id = data.id
  if (typeof id !== 'string') throw new Error(`${event.eventType} requires a string id`)
  const kind = match[1] as ProjectionKind
  const operation = match[2] as 'upsert' | 'remove'
  if (operation === 'upsert' && data.value === undefined) throw new Error(`${event.eventType} requires value`)
  return operation === 'upsert' ? { kind, operation, id, value: data.value as WorldJsonValue } : { kind, operation, id }
}

function emptyState(): Record<ProjectionKind, Map<string, ProjectionRecord>> {
  return {
    observation: new Map(),
    claim: new Map(),
    goal: new Map(),
    visibility: new Map(),
  }
}

/** Temporal SQLite projection owner used to compare materialized and replayed views. */
export class ProjectionStore {
  readonly #db: DatabaseSync

  constructor(path: string) {
    this.#db = openOwnedDatabase(path, PROJECTION_APPLICATION_ID, PROJECTION_SCHEMA)
  }

  /** Replace one branch's derived rows from a verified effective event prefix. */
  replaceFromEvents(address: WorldAddress, events: readonly StoredWorldEvent[]): void {
    const key = worldAddressKey(address)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.#db.prepare('DELETE FROM projection_records WHERE address_key = ?').run(key)
      for (const event of events) this.#apply(key, event)
      this.#db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  /** Query all records valid at the exact world sequence. */
  readAt(address: WorldAddress, asOfSeq: number): ProjectionRecord[] {
    const rows = this.#db
      .prepare(
        `
      SELECT kind, record_id, value_json, source_seq
      FROM projection_records
      WHERE address_key = ? AND valid_from_seq <= ? AND (valid_to_seq IS NULL OR valid_to_seq > ?)
      ORDER BY kind, record_id
    `,
      )
      .all(worldAddressKey(address), asOfSeq, asOfSeq) as Array<{
      kind: ProjectionKind
      record_id: string
      value_json: string
      source_seq: number
    }>
    return rows.map(row => ({
      kind: row.kind,
      id: row.record_id,
      value: parseWorldJson(row.value_json),
      sourceSeq: row.source_seq,
    }))
  }

  close(): void {
    this.#db.close()
  }

  #apply(addressKey: string, event: StoredWorldEvent): void {
    const change = projectionOperation(event)
    if (change === undefined) return
    this.#db
      .prepare(
        `
      UPDATE projection_records SET valid_to_seq = ?
      WHERE address_key = ? AND kind = ? AND record_id = ? AND valid_to_seq IS NULL
    `,
      )
      .run(event.seq, addressKey, change.kind, change.id)
    if (change.operation === 'remove') return
    this.#db
      .prepare(
        `
      INSERT INTO projection_records(address_key, kind, record_id, value_json, source_seq, valid_from_seq, valid_to_seq)
      VALUES (?, ?, ?, ?, ?, ?, NULL)
    `,
      )
      .run(addressKey, change.kind, change.id, worldJsonText(change.value as WorldJsonValue), event.seq, event.seq)
  }
}

/** Internal fold; callers must validate the rows or hash the complete resulting bundle. */
export function replayProjectionRecords(events: readonly StoredWorldEvent[], heartbeat?: () => void) {
  const state = emptyState()
  for (const [index, event] of events.entries()) {
    if (index % 128 === 0) heartbeat?.()
    const change = projectionOperation(event)
    if (change === undefined) continue
    if (change.operation === 'remove') {
      state[change.kind].delete(change.id)
    } else {
      state[change.kind].set(change.id, {
        kind: change.kind,
        id: change.id,
        value: change.value as WorldJsonValue,
        sourceSeq: event.seq,
      })
    }
  }
  heartbeat?.()
  const sorted = (kind: ProjectionKind): ProjectionRecord[] =>
    [...state[kind].keys()].sort(compareWorldText).map(id => state[kind].get(id) as ProjectionRecord)
  const observations = sorted('observation')
  const claims = sorted('claim')
  const goals = sorted('goal')
  const visibility = sorted('visibility')
  return { observations, claims, goals, visibility }
}

/** Replay an exact effective prefix already read by the host. */
export function rebuildProjectionFromEvents(
  address: WorldAddress,
  asOfWorldSeq: number,
  events: readonly StoredWorldEvent[],
  heartbeat?: () => void,
): ProjectionBundle {
  const base = { address, asOfWorldSeq, ...replayProjectionRecords(events, heartbeat) }
  return { ...base, bundleHash: hashWorldJson('world-projection-bundle', base) }
}

/** Pure event replay for fork-point CharacterView components. */
export class ProjectionRebuilder {
  constructor(private readonly worldStore: WorldStore) {}

  /** Rebuild Observation, Claim, Goal, and Visibility exactly as of forkSeq. */
  rebuildAt(address: WorldAddress, forkSeq: number, heartbeat?: () => void): ProjectionBundle {
    return rebuildProjectionFromEvents(
      address,
      forkSeq,
      this.worldStore.readEventsRange(address, 0, forkSeq, PROJECTION_EVENT_TYPES),
      heartbeat,
    )
  }
}

type Buckets = {
  owners: Map<string, string>
  byActor: Map<string, readonly ProjectionRecord[]>
}
type ActorIndex = Record<ProjectionKind, Buckets>
function buckets(): Buckets {
  return { owners: new Map(), byActor: new Map() }
}
function position(records: readonly ProjectionRecord[], id: string) {
  let lo = 0,
    hi = records.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (compareWorldText(records[mid]!.id, id) < 0) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Preserve the replay order per actor. Only copy a changed bucket once per suffix.
const actorIndex = foldEvents<ActorIndex, StoredWorldEvent>((previous, events, start) => {
  const index: ActorIndex = previous
    ? { ...previous }
    : { observation: buckets(), claim: buckets(), goal: buckets(), visibility: buckets() }
  const changed = new Map<readonly ProjectionRecord[], ProjectionRecord[]>()
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    const change = projectionOperation(event)
    if (!change) continue
    const { kind, id } = change
    if (index[kind] === previous?.[kind])
      index[kind] = { owners: new Map(index[kind].owners), byActor: new Map(index[kind].byActor) }
    const { owners, byActor } = index[kind]
    const writable = (owner: string) => {
      const old = byActor.get(owner)
      const active = old && changed.get(old)
      if (active) return active
      const list = old ? [...old] : []
      byActor.set(owner, list)
      changed.set(list, list)
      return list
    }
    const prior = owners.get(id)
    if (prior !== undefined) {
      const list = writable(prior)
      list.splice(position(list, id), 1)
      owners.delete(id)
    }
    if (change.operation === 'remove') continue
    const value = change.value as WorldJsonObject
    const owner = value?.[kind === 'observation' || kind === 'visibility' ? 'observerId' : 'characterId']
    if (typeof owner !== 'string') continue
    owners.set(id, owner)
    const list = writable(owner)
    list.splice(position(list, id), 0, Object.freeze({ kind, id, value, sourceSeq: event.seq }))
  }
  for (const list of changed.values()) Object.freeze(list)
  return index
})

export function actorRecords(events: readonly StoredWorldEvent[], actor: string) {
  const index = actorIndex(events)
  return {
    observations: index.observation.byActor.get(actor) ?? [],
    claims: index.claim.byActor.get(actor) ?? [],
    goals: index.goal.byActor.get(actor) ?? [],
    visibility: index.visibility.byActor.get(actor) ?? [],
  }
}

// Sequence numbers are unique on an effective branch prefix. Replacing an id also
// withdraws the previous grant, including when ownership changes.
export function extendSources(
  events: readonly StoredWorldEvent[],
  previous?: {
    latest: Map<string, number>
    revoked: ReadonlySet<number>
    dependencies: Map<number, number[]>
  },
) {
  const latest = new Map(previous?.latest)
  const revoked = new Set(previous?.revoked)
  const dependencies = new Map(previous?.dependencies)
  for (const event of events) {
    if (event.eventType === 'observation.upsert' || event.eventType === 'observation.remove') {
      const { id, operation } = projectionOperation(event)!
      const prior = latest.get(id)
      if (prior !== undefined) revoked.add(prior)
      if (operation === 'remove') latest.delete(id)
      else latest.set(id, event.seq)
      continue
    }
    // A reflection consumes its whole evidence window and prior private records.
    const data = event.data as WorldJsonObject
    const refs =
      event.eventType === 'character.reflect'
        ? data.contextSources
        : event.eventType === 'character.mind-policy'
          ? data.sourceRefs
          : (data?.value as WorldJsonObject | undefined)?.basisRefs
    if (Array.isArray(refs))
      dependencies.set(
        event.seq,
        [
          ...refs,
          ...(event.eventType === 'character.mind-policy' && Array.isArray(data.contextSources)
            ? data.contextSources
            : []),
        ].map(ref => (ref as WorldJsonObject).sourceSeq as number),
      )
  }
  // The log orders each dependency before its consumers.
  if (revoked.size)
    for (const [seq, sources] of dependencies) if (sources.some(source => revoked.has(source))) revoked.add(seq)
  return { latest, revoked, dependencies }
}
