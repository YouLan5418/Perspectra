import { markPlayerHistory, type PlayerView } from '@perspectra/frontend'
import {
  compareWorldText,
  type CharacterId,
  type CharacterView,
  type StoredWorldEvent,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { HostState } from './http-server.ts'
import { activityReceiptLabels, SceneClock } from './player-transcript.ts'

type ScopedView = Pick<CharacterView, 'characterId' | 'observations'>
type Transcript = HostState['transcript']
type Generation = { latest?: PlayerView['history'] }
const generations = new WeakMap<Transcript, Generation>()

type Prefix = {
  last: StoredWorldEvent
  observer: string
  count: number
  receipts: Map<string, string>
  transitions: Set<string>
  custody: Map<string, { seq: number; pickup: boolean }>
  generation: Generation
}

// Core's live per-observer projection is sorted by record ID, not by source sequence.
// Look up only IDs changed by this suffix. A withdrawn, replaced or reassigned old
// record makes the count smaller than old count + surviving new records.
function appendedRows(view: ScopedView, prior: Prefix, tail: readonly StoredWorldEvent[]) {
  const ids = new Set<string>()
  for (const event of tail) {
    if (event.eventType !== 'observation.upsert') continue
    const id = (event.data as WorldJsonObject)?.id
    if (typeof id === 'string') ids.add(id)
  }
  const rows = view.observations
  const added: ScopedView['observations'][number][] = []
  for (const id of ids) {
    let lo = 0,
      hi = rows.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (compareWorldText(rows[mid]!.id, id) < 0) lo = mid + 1
      else hi = mid
    }
    const row = rows[lo]
    if (row?.id === id && row.sourceSeq > prior.last.seq) added.push(row)
  }
  return rows.length === prior.count + added.length ? added : undefined
}

/** One cursor per runtime. A receipt arriving after its visible observation can retract that line. */
export class PlayerReadout {
  #prefix: Prefix | undefined
  readonly #sceneClock = new SceneClock()

  /** Both live commits and full refreshes already have this authorized prefix. Keep labels out of scheduling. */
  scene(
    { characterId, locationId }: Pick<CharacterView, 'characterId' | 'locationId'>,
    observerIds: readonly CharacterId[],
    events: readonly StoredWorldEvent[],
    names: ReadonlyMap<string, string>,
    locations: ReadonlyMap<string, string>,
  ) {
    const present = Object.freeze(observerIds.filter(id => id !== characterId))
    const recipients = present.map(id => Object.freeze({ id, name: names.get(id) ?? id }))
    const display = Object.freeze({
      ...(locationId === null ? {} : { locationId }),
      changedAt: this.#sceneClock.read(events, characterId),
      locationName: locationId === null ? '未知地点' : (locations.get(locationId) ?? locationId),
      recipients: Object.freeze(recipients),
      presentNpcNames: Object.freeze(recipients.map(person => person.name)),
    })
    return { locationId, present, display }
  }

  prepare(view: ScopedView, events: readonly StoredWorldEvent[], incremental: boolean) {
    const last = events.at(-1)
    const eligible = incremental && last && Object.isFrozen(last)
    let prior = this.#prefix
    this.#prefix = undefined
    // A fresh Store read scope may materialize the same committed prefix as new objects.
    // Host cursors do not cross runtimes. Within this one require the exact immutable chain boundary.
    const boundary = prior && events[prior.last.seq - 1]
    if (
      !eligible ||
      !prior ||
      prior.observer !== view.characterId ||
      !boundary ||
      !Object.isFrozen(boundary) ||
      (boundary !== prior.last && (!boundary.eventHash || boundary.eventHash !== prior.last.eventHash))
    )
      prior = undefined
    const delta = prior ? events.slice(prior.last.seq) : events
    let labels = activityReceiptLabels(view.characterId, delta)
    const added = prior && appendedRows(view, prior, delta)
    if (
      prior &&
      (!added ||
        [...labels.activityTransitionReceipts].some(
          ([id, description]) => prior!.transitions.has(id) && prior!.receipts.get(id) !== description,
        ))
    )
      prior = undefined

    const tail = prior ? delta : events
    if (tail !== delta) labels = activityReceiptLabels(view.characterId, tail)
    const all = prior?.receipts ?? labels.activityTransitionReceipts
    if (prior) for (const [id, text] of labels.activityTransitionReceipts) all.set(id, text)
    const transitions = prior?.transitions ?? new Set<string>()
    // Keep the latest visible transfer even if the player no longer holds that item.
    // A rebuilt observation set discards these links together with the old transcript.
    const custody: Prefix['custody'] = prior?.custody ?? new Map()
    const generation = prior?.generation ?? {}
    const append = !!prior
    return {
      tail,
      append,
      view: append ? { characterId: view.characterId, observations: added! } : view,
      labels: { ...labels, activityTransitionReceipts: all, onTransition: (id: string) => transitions.add(id) },
      onCustodyLine: (id: string, seq: number, pickup: boolean) => {
        if (seq > (custody.get(id)?.seq ?? -1)) custody.set(id, { seq, pickup })
      },
      pickupResultSeq: (id: string) => {
        const lastTransfer = custody.get(id)
        return lastTransfer?.pickup ? lastTransfer.seq : undefined
      },
      publish: (previous: Transcript, lines: Transcript) => {
        // Only Host-created rows can carry the append hint. Freeze nested expression segments as well.
        for (const line of lines) {
          if (line.segments) {
            for (const segment of line.segments) Object.freeze(segment)
            Object.freeze(line.segments)
          }
          Object.freeze(line)
        }
        const transcript = append
          ? lines.length
            ? Object.freeze([...previous, ...lines])
            : previous
          : Object.freeze(lines)
        if (eligible && last) {
          this.#prefix = {
            last,
            observer: view.characterId,
            count: view.observations.length,
            receipts: all,
            transitions,
            custody,
            generation,
          }
          generations.set(transcript, generation)
        }
        return transcript
      },
    }
  }
}

function publicLine(line: Transcript[number]): PlayerView['history'][number] {
  return {
    seq: line.seq,
    speaker: line.speaker,
    ...(line.speakerId === undefined ? {} : { speakerId: line.speakerId }),
    text: line.text,
    player: line.player,
    ...(line.interactionReceipt && { interactionReceipt: true as const }),
    ...(line.sceneNotice && { sceneNotice: true as const }),
    ...(line.sceneSpeech && { sceneSpeech: true as const }),
    ...(line.segments === undefined ? {} : { segments: line.segments }),
    ...(line.pause ? { pause: true as const } : {}),
  }
}

/** Project only new public fields; never retain a chain of preceding array snapshots. */
export function projectPlayerHistory(transcript: Transcript): PlayerView['history'] {
  const generation = generations.get(transcript)
  if (!generation) return transcript.map(publicLine)
  const before = generation.latest
  if (before?.length === transcript.length) return before
  const history = before ? before.slice(0, transcript.length) : []
  for (let i = history.length; i < transcript.length; i++) history.push(Object.freeze(publicLine(transcript[i]!)))
  Object.freeze(history)
  if (!before || history.length > before.length) generation.latest = history
  return markPlayerHistory(history, generation)
}
