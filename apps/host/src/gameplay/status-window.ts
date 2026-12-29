import { currentLocation } from '@perspectra/core/kernel'
import { foldEvents, isCommittedPrefix } from '@perspectra/core/store'
import {
  isJsonObject,
  worldAddressKey,
  type RulebookEvent,
  type StoredWorldEvent,
  type WorldAddress,
} from '@perspectra/sdk/contracts'
import { statusData, statusObject } from './status-state.ts'

interface Checkpoint {
  address: string
  through: number
  hash: string
  indices: Map<string, number>
}

/** For each subscribed slot, retain the indices of its last change and each observer's last
 * reveal. Keep both, even when the reveal is stale. StatusState.known alone decides visibility.
 * One checkpoint per policy, with no references to the store, event objects or actor views. */
export class StatusWindow {
  #last?: Checkpoint
  readonly #subscriptions: ReadonlySet<string>
  constructor(subscriptions: ReadonlySet<string>) {
    this.#subscriptions = subscriptions
  }

  read(history: readonly StoredWorldEvent[], address: WorldAddress, afterSeq: number) {
    if (!isCommittedPrefix(history) || !Number.isSafeInteger(afterSeq) || afterSeq < 0 || afterSeq >= history.length)
      return history
    const scope = worldAddressKey(address)
    const last = this.#last
    const previous =
      last && last.address === scope && last.through <= afterSeq && history[last.through - 1]?.eventHash === last.hash
        ? last
        : undefined
    const indices = new Map(previous?.indices)
    const record = (index: number) => {
      const event = history[index]!
      if (event.eventType === 'status.updated') {
        const data = statusData(event)
        let relevant = false
        for (const { key, holderId } of data.changes) {
          if (!this.#subscriptions.has(key)) continue
          indices.set(JSON.stringify([key, holderId]), index)
          relevant = true
        }
        for (const { key, holderId, observerId } of data.reveals) {
          if (!this.#subscriptions.has(key)) continue
          indices.set(JSON.stringify([key, holderId, observerId]), index)
          relevant = true
        }
        return relevant
      }
      // Use Core's location reducer even when a role is not active at the current head.
      const actor = isJsonObject(event.data) ? event.data.characterId : undefined
      if (typeof actor !== 'string' || currentLocation([event], actor) === undefined) return false
      indices.set(JSON.stringify([actor]), index)
      return true
    }
    for (let i = previous?.through ?? 0; i < afterSeq; i++) record(i)
    const events = [...new Set(indices.values())].sort((a, b) => a - b).map(index => history[index]!)
    // Preserve each relevant transition in the requested suffix, including a change and
    // reveal delivered by the same event. These are ordinary arrays, never store prefixes.
    for (let i = afterSeq; i < history.length; i++) if (record(i)) events.push(history[i]!)
    this.#last = { address: scope, through: history.length, hash: history.at(-1)!.eventHash, indices }
    return events
  }
}

type Positions = Map<string, number>
interface Basis {
  current: Positions
  before: Positions | undefined
}

/** A comparison needs only the last public value and reveal per key and the observer's location
 * at her own last action, including a stale reveal. Retain indices only, never histories or views.
 * A first decision starts after all initializers and before the first non-initial status event. */
function publicEvidence(actorId: string) {
  return foldEvents<Basis>((previous, events, start) => {
    let current = previous?.current ?? new Map<string, number>()
    let before = previous?.before
    const record = (key: string, index: number) => {
      // Never edit the inherited checkpoint or the baseline captured in this suffix.
      if (current === previous?.current || current === before) current = new Map(current)
      current.set(key, index)
    }
    for (let index = start; index < events.length; index++) {
      const event = events[index]!
      if (event.eventType === 'status.updated') {
        const data = statusData(event)
        if (!before && data.source.kind !== 'initial') before = current
        for (const { key, holderId } of data.changes) if (holderId === null) record('change:' + key, index)
        for (const { key, holderId, observerId } of data.reveals)
          if (holderId === null && observerId === actorId) record('reveal:' + key, index)
      } else if (event.eventType === 'action.resolved') {
        if (statusObject(event.data, '行动结果').actorId === actorId) before = current
      } else if (
        isJsonObject(event.data) &&
        event.data.characterId === actorId &&
        currentLocation([event], actorId) !== undefined
      ) {
        record('location', index)
      }
    }
    return { current, before }
  })
}

/** Only queried actors get a reducer. Core owns its checkpoints per exact committed prefix.
 * For unmarked input foldEvents recomputes the same rules without installing any cache. */
export class PublicStatusBaseline {
  readonly #actors = new Map<string, ReturnType<typeof publicEvidence>>()
  read(events: readonly RulebookEvent[], actorId: string) {
    let reduce = this.#actors.get(actorId)
    if (!reduce) this.#actors.set(actorId, (reduce = publicEvidence(actorId)))
    const { current, before } = reduce(events)
    if (!before || before === current) return undefined
    return [...new Set(before.values())].sort((a, b) => a - b).map(index => events[index]!)
  }
}
