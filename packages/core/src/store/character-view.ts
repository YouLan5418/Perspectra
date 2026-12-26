import { parseExpressionSegments } from '@perspectra/sdk/contracts'
import {
  compareWorldText,
  hashWorldJson,
  type CharacterId,
  type ContextSourceRef,
  type CharacterLifecycleState,
  type CharacterSceneView,
  type CharacterView,
  type ProjectionRecord,
  type SelfObservationView,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  actorRecords,
  PROJECTION_EVENT_TYPES,
  rebuildProjectionFromEvents,
  replayProjectionRecords,
} from './projection.ts'
import { worldJsonText } from './sqlite.ts'
import { foldEvents, isCommittedPrefix, eventReadScope, type EventReadPrefix } from './event-read-scope.ts'
import { freezeEventValue, matchProjectionRead, type WorldStore } from './world-store.ts'

/** The limit for persisted segments covers every legal publication, independent of current turn policy. */
export function parseStoredExpressionSegments(value: unknown) {
  return parseExpressionSegments(value, 16_000)
}

const CHARACTER_VIEW_EVENT_TYPES = [
  'action.rejected',
  'character.created',
  'character.lifecycle-changed',
  'character.moved',
  'character.speak',
  'character.upsert',
  'claim.upsert',
  'goal.upsert',
  'observation.upsert',
  'scene.remove',
  'scene.upsert',
  'visibility.upsert',
] as const

const CHARACTER_VIEW_EVENT_TYPE_SET = new Set<string>(CHARACTER_VIEW_EVENT_TYPES)
const CHARACTER_VIEW_READ_EVENT_TYPES = [...CHARACTER_VIEW_EVENT_TYPES, ...PROJECTION_EVENT_TYPES]
const CHARACTER_VIEW_READ_EVENT_TYPE_SET = new Set<string>(CHARACTER_VIEW_READ_EVENT_TYPES)

function object(value: WorldJsonValue): WorldJsonObject | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as WorldJsonObject) : undefined
}

function owned(record: ProjectionRecord, characterId: CharacterId, ownerKey: 'observerId' | 'characterId'): boolean {
  return object(record.value)?.[ownerKey] === characterId
}

function sceneChanges(
  events: readonly StoredWorldEvent[],
  heartbeat?: () => void,
  previous?: Map<string, CharacterSceneView>,
): Map<string, CharacterSceneView> {
  const scenes = new Map<string, CharacterSceneView>(previous)
  for (const [index, event] of events.entries()) {
    if (index % 128 === 0) heartbeat?.()
    if (event.eventType !== 'scene.upsert' && event.eventType !== 'scene.remove') continue
    const data = object(event.data)
    if (data === undefined || typeof data.sceneId !== 'string') throw new Error(`${event.eventType} requires sceneId`)
    const sceneId = data.sceneId
    if (event.eventType === 'scene.remove') {
      scenes.delete(sceneId)
      continue
    }
    if (data.value === undefined) throw new Error('scene.upsert requires value')
    scenes.set(sceneId, Object.freeze({ sceneId, value: data.value, sourceSeq: event.seq }))
  }
  return scenes
}

function visibleScene(
  scene: CharacterSceneView,
  characterId: CharacterId,
  visibility: readonly ProjectionRecord[],
): boolean {
  const participants = object(scene.value)?.participantIds
  if (!Array.isArray(participants) || !participants.includes(characterId)) return false
  const explicit = visibility.find(record => {
    const value = object(record.value)
    return value?.observerId === characterId && value.sceneId === scene.sceneId
  })
  return explicit === undefined || object(explicit.value)?.visible === true
}

function selfState(
  events: readonly StoredWorldEvent[],
  characterId: CharacterId,
  heartbeat?: () => void,
  previous?: SelfState,
): {
  readonly locationId: string | null
  readonly lifecycleState: CharacterLifecycleState
  readonly observations: SelfObservationView[]
} {
  let locationId: string | null = previous?.locationId ?? null
  let lifecycleState: CharacterLifecycleState | undefined = previous?.lifecycleState
  const observations: SelfObservationView[] = previous ? [...previous.observations] : []
  for (const [index, event] of events.entries()) {
    if (index % 128 === 0) heartbeat?.()
    const data = object(event.data)
    const projected = data?.value === undefined ? undefined : object(data.value)
    const projectedOwner = projected?.characterId ?? projected?.observerId
    // Pre-lifecycle V0 fixtures are upcast as active without rewriting their stored event bytes.
    if (data?.characterId === characterId || projectedOwner === characterId) lifecycleState ??= 'active'
    if (data?.characterId !== characterId) continue
    if (
      (event.eventType === 'character.upsert' || event.eventType === 'character.created') &&
      typeof data.locationId === 'string'
    )
      locationId = data.locationId
    if (
      event.eventType === 'character.lifecycle-changed' &&
      (data.lifecycleState === 'active' ||
        data.lifecycleState === 'incapacitated' ||
        data.lifecycleState === 'dead' ||
        data.lifecycleState === 'departed')
    )
      lifecycleState = data.lifecycleState
    if (event.eventType === 'character.moved' && typeof data.toLocationId === 'string') {
      locationId = data.toLocationId
      observations.push({
        observationId: `self:${event.seq}`,
        sourceSeq: event.seq,
        content: { actionType: 'move', locationId },
      })
    }
    if (event.eventType === 'character.speak' && (typeof data.text === 'string' || data.segments !== undefined)) {
      observations.push({
        observationId: `self:${event.seq}`,
        sourceSeq: event.seq,
        content: {
          actionType: 'speak',
          // The audience stays with one's own words, since the observed copy of this speech is not sent again.
          ...(typeof data.scope === 'string' && data.scope !== 'scene_public' ? { scope: data.scope } : {}),
          ...(typeof data.medium === 'string' || (Array.isArray(data.addresseeIds) && data.addresseeIds.length > 0)
            ? { addresseeIds: data.addresseeIds ?? [] }
            : {}),
          ...(typeof data.medium === 'string' ? { medium: data.medium } : {}),
          ...(typeof data.text === 'string' ? { text: data.text } : {}),
          ...(typeof data.narration === 'string' ? { narration: data.narration } : {}),
          ...(data.segments === undefined ? {} : { segments: parseStoredExpressionSegments(data.segments) }),
        },
      })
    }
    if (event.eventType === 'action.rejected' && typeof data.actionType === 'string') {
      observations.push({
        observationId: `self:${event.seq}`,
        sourceSeq: event.seq,
        content: { actionType: data.actionType, status: 'rejected' },
      })
    }
  }
  if (lifecycleState === undefined)
    throw new Error(`character ${characterId} has no creation event at the requested prefix`)
  return { locationId, lifecycleState, observations }
}

type SelfState = {
  locationId: string | null
  lifecycleState: CharacterLifecycleState
  observations: SelfObservationView[]
}
const characterState = foldEvents<
  { scenes: Map<string, CharacterSceneView>; selves: Map<CharacterId, SelfState> },
  StoredWorldEvent
>((previous, events, start) => {
  const byActor = new Map<CharacterId, StoredWorldEvent[]>()
  const scenes: StoredWorldEvent[] = []
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    if (!CHARACTER_VIEW_EVENT_TYPE_SET.has(event.eventType)) continue
    if (event.eventType === 'scene.upsert' || event.eventType === 'scene.remove') scenes.push(event)
    const data = object(event.data)
    const value = data?.value === undefined ? undefined : object(data.value)
    for (const owner of new Set([data?.characterId, value?.characterId ?? value?.observerId])) {
      if (typeof owner !== 'string') continue
      const id = owner as CharacterId
      let rows = byActor.get(id)
      if (!rows) byActor.set(id, (rows = []))
      rows.push(event)
    }
  }
  const selves = new Map(previous?.selves)
  for (const [id, rows] of byActor) {
    const next = selfState(rows, id, undefined, selves.get(id))
    for (let i = selves.get(id)?.observations.length ?? 0; i < next.observations.length; i++)
      freezeEventValue(next.observations[i])
    Object.freeze(next.observations)
    selves.set(id, next)
  }
  return {
    scenes: scenes.length ? sceneChanges(scenes, undefined, previous?.scenes) : (previous?.scenes ?? new Map()),
    selves,
  }
})
function incrementalFields(
  address: WorldAddress,
  characterId: CharacterId,
  asOfWorldSeq: number,
  events: readonly StoredWorldEvent[],
) {
  const records = actorRecords(events, characterId)
  const state = characterState(events)
  const self = state.selves.get(characterId)
  if (!self) throw new Error(`character ${characterId} has no creation event at the requested prefix`)
  const scenes = [...state.scenes.values()]
    .filter(scene => visibleScene(scene, characterId, records.visibility))
    .sort((a, b) => compareWorldText(a.sceneId, b.sceneId))
  return {
    address,
    characterId,
    asOfWorldSeq,
    locationId: self.locationId,
    lifecycleState: self.lifecycleState,
    selfObservations: self.observations,
    scenes,
    ...records,
  }
}

const immutableViews = new WeakMap<EventReadPrefix, Map<string, CharacterView>>()

/** Builds the model-visible, character-scoped view from one exact event prefix. */
export class CharacterViewBuilder {
  constructor(private readonly worldStore: WorldStore) {}

  rebuildAt(
    address: WorldAddress,
    characterId: CharacterId,
    asOfWorldSeq: number,
    heartbeat?: () => void,
  ): CharacterView {
    this.#validatePrefix(address, asOfWorldSeq)
    const events = this.worldStore.readEventsRange(address, 0, asOfWorldSeq, CHARACTER_VIEW_READ_EVENT_TYPES)
    return this.#reuseOrRebuild(address, characterId, asOfWorldSeq, events, false, heartbeat)
  }

  /** Reuse an already read committed prefix; copying keeps callers' views separate from the source history. */
  rebuildFromEvents(
    address: WorldAddress,
    characterId: CharacterId,
    asOfWorldSeq: number,
    events: readonly StoredWorldEvent[],
    heartbeat?: () => void,
  ): CharacterView {
    this.#validatePrefix(address, asOfWorldSeq)
    const relevant = events.filter(
      event => event.seq <= asOfWorldSeq && CHARACTER_VIEW_READ_EVENT_TYPE_SET.has(event.eventType),
    )
    return this.#reuseOrRebuild(address, characterId, asOfWorldSeq, relevant, true, heartbeat)
  }

  #reuseOrRebuild(
    address: WorldAddress,
    characterId: CharacterId,
    asOfWorldSeq: number,
    events: readonly StoredWorldEvent[],
    copy: boolean,
    heartbeat?: () => void,
  ): CharacterView {
    // Only a full match against store-owned, validated rows covers values hidden from this actor.
    const verified = this.worldStore[matchProjectionRead]?.(
      address,
      asOfWorldSeq,
      events,
      CHARACTER_VIEW_READ_EVENT_TYPE_SET,
    )
    if (!verified) {
      return this.#rebuild(
        address,
        characterId,
        asOfWorldSeq,
        copy ? structuredClone(events) : events,
        false,
        heartbeat,
      )
    }
    // The caller owns the address. Validate and key its full value, then detach it before caching.
    const key = worldJsonText([address, characterId, asOfWorldSeq])
    const entries = immutableViews.get(verified.prefix)
    const cached = entries?.get(key)
    if (cached) {
      heartbeat?.()
      return structuredClone(cached)
    }
    const view = this.#rebuild(structuredClone(address), characterId, asOfWorldSeq, verified.events, true, heartbeat)
    if (!copy) {
      const values = entries ?? new Map()
      values.set(key, view)
      if (!entries) immutableViews.set(verified.prefix, values)
    }
    // The verified rows are frozen. Only the visible subset needs a mutable copy.
    return structuredClone(view)
  }

  #validatePrefix(address: WorldAddress, asOfWorldSeq: number): void {
    if (!Number.isSafeInteger(asOfWorldSeq) || asOfWorldSeq < 0)
      throw new RangeError('asOfWorldSeq must be a non-negative safe integer')
    const head = this.worldStore.head(address)
    if (asOfWorldSeq > head.headSeq) throw new RangeError('asOfWorldSeq cannot be later than the branch head')
  }

  /** Runtime fields from the store's own validated rows. Only full views need a canonical bundle. */
  readFieldsAt(address: WorldAddress, characterId: CharacterId, asOfWorldSeq: number, heartbeat?: () => void) {
    this.#validatePrefix(address, asOfWorldSeq)
    if (eventReadScope.getStore()?.active) {
      heartbeat?.()
      const rows = this.worldStore.readEventPrefix(address, asOfWorldSeq)
      if (isCommittedPrefix(rows)) return incrementalFields(address, characterId, asOfWorldSeq, rows)
    }
    const events = this.worldStore.readEventsRange(address, 0, asOfWorldSeq, CHARACTER_VIEW_READ_EVENT_TYPES)
    return this.#fields(address, characterId, asOfWorldSeq, events, true, heartbeat)
  }

  /** Bind the decision window to this actor's live rows, including same-id replacements. */
  contextSources(address: WorldAddress, actor: CharacterId, events: readonly StoredWorldEvent[]) {
    const asOfWorldSeq = events.at(-1)!.seq
    const view = this.readFieldsFromEvents(address, actor, asOfWorldSeq, events)
    const sources = [...view.observations, ...view.selfObservations].map(
      (row): ContextSourceRef => ({
        sourceKind: 'id' in row ? 'observation' : 'world_event',
        sourceId: typeof row.id === 'string' ? row.id : 'event:' + row.sourceSeq,
        sourceSeq: row.sourceSeq,
        sourceHash: events[row.sourceSeq - 1]!.eventHash,
      }),
    )
    return { asOfWorldSeq, sources }
  }

  /** Internal character decisions already hold this exact validated history. */
  readFieldsFromEvents(
    address: WorldAddress,
    characterId: CharacterId,
    asOfWorldSeq: number,
    events: readonly StoredWorldEvent[],
  ) {
    this.#validatePrefix(address, asOfWorldSeq)
    if (events.length === asOfWorldSeq && isCommittedPrefix(events))
      return incrementalFields(address, characterId, asOfWorldSeq, events)
    const relevant = events.filter(
      event => event.seq <= asOfWorldSeq && CHARACTER_VIEW_READ_EVENT_TYPE_SET.has(event.eventType),
    )
    return this.#fields(address, characterId, asOfWorldSeq, relevant, true)
  }

  #rebuild(
    address: WorldAddress,
    characterId: CharacterId,
    asOfWorldSeq: number,
    events: readonly StoredWorldEvent[],
    verified: boolean,
    heartbeat?: () => void,
  ): CharacterView {
    const base = this.#fields(address, characterId, asOfWorldSeq, events, verified, heartbeat)
    return { ...base, bundleHash: hashWorldJson('world-character-view', base) }
  }

  #fields(
    address: WorldAddress,
    characterId: CharacterId,
    asOfWorldSeq: number,
    events: readonly StoredWorldEvent[],
    verified: boolean,
    heartbeat?: () => void,
  ) {
    heartbeat?.()
    const projections = verified
      ? replayProjectionRecords(events, heartbeat)
      : rebuildProjectionFromEvents(address, asOfWorldSeq, events, heartbeat)
    const observations = projections.observations.filter(record => owned(record, characterId, 'observerId'))
    const claims = projections.claims.filter(record => owned(record, characterId, 'characterId'))
    const goals = projections.goals.filter(record => owned(record, characterId, 'characterId'))
    const visibility = projections.visibility.filter(record => owned(record, characterId, 'observerId'))
    // Projection removals affect the maps, not the existing self-state/creation evidence.
    const viewEvents = events.filter(event => CHARACTER_VIEW_EVENT_TYPE_SET.has(event.eventType))
    const scenes = [...sceneChanges(viewEvents, heartbeat).values()]
      .filter(scene => visibleScene(scene, characterId, visibility))
      .sort((left, right) => compareWorldText(left.sceneId, right.sceneId))
    const self = selfState(viewEvents, characterId, heartbeat)
    return {
      address,
      characterId,
      asOfWorldSeq,
      lifecycleState: self.lifecycleState,
      locationId: self.locationId,
      scenes,
      observations,
      selfObservations: self.observations,
      claims,
      goals,
      visibility,
    }
  }
}
