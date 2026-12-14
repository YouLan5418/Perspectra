import { createHash, type Hash } from 'node:crypto'
import { types } from 'node:util'
import {
  canonicalizeWorldJson,
  hashWorldJson,
  type RulebookEvent,
  type WorldHash,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { prefixStartingWith, type EventReadPrefix } from '../store/event-read-scope.ts'

const domain = 'interaction-candidate-prefix/v1'
// Keep the SHA state just before the closing ]} of the canonical world-json/v1 envelope.
const frame = canonicalizeWorldJson({ kind: domain, hashVersion: 1, value: [] })
interface Checkpoint {
  length: number
  state: Hash
  digest: WorldHash
}
const checkpoints = new WeakMap<EventReadPrefix | readonly unknown[], Checkpoint>()

function append(state: Hash, rows: readonly WorldJsonValue[], after: number): Hash {
  if (after) state.update(',')
  return state.update(canonicalizeWorldJson(rows).subarray(1, -1))
}

function finish(state: Hash): WorldHash {
  return `sha256:${state.update(frame.subarray(-2)).digest('hex')}`
}

function extend(point: Checkpoint | undefined, rows: readonly WorldJsonValue[], length: number): Checkpoint {
  if (point && point.length === length) return point
  const state = point ? point.state.copy() : createHash('sha256').update(frame.subarray(0, -2))
  const offset = point?.length ?? 0
  append(state, rows.slice(offset, length), offset)
  return { length, state, digest: finish(state.copy()) }
}

/** Reuse only an exact committed prefix in the current read scope. Drafts never enter the checkpoint. */
export function candidatePrefixHash(events: readonly RulebookEvent[]): WorldHash {
  const ordinary =
    Array.isArray(events) &&
    !types.isProxy(events) &&
    Object.getPrototypeOf(events) === Array.prototype &&
    !Object.hasOwn(events, 'map') &&
    !Object.hasOwn(events, 'constructor')
  let owner: EventReadPrefix | undefined
  let matched = 0
  const rows = events.map((event, index) => {
    if (index === 0 && ordinary) owner = prefixStartingWith(event)
    if (owner && index === matched && owner.events[index] === event) matched++
    return { eventType: event.eventType, eventVersion: event.eventVersion ?? 1, data: event.data }
  })
  if (!owner || matched !== owner.events.length) return hashWorldJson(domain, rows)

  let point = checkpoints.get(owner)
  if (!point && owner.saved) {
    const prior = owner.reused && checkpoints.get(owner.reused)
    point = extend(prior, rows, owner.saved.length)
    checkpoints.set(owner.saved, point)
  }
  point = extend(point, rows, matched)
  checkpoints.set(owner, point)
  if (rows.length === matched) return point.digest
  return finish(append(point.state.copy(), rows.slice(matched), matched))
}
