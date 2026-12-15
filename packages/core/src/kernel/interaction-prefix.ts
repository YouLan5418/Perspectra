import { createHash, type Hash } from 'node:crypto'
import {
  canonicalizeWorldJson,
  type RulebookEvent,
  type WorldHash,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { foldEvents } from '../store/event-read-scope.ts'

const domain = 'interaction-candidate-prefix/v1'
// Keep the SHA state just before the closing ]} of the canonical world-json/v1 envelope.
const frame = canonicalizeWorldJson({ kind: domain, hashVersion: 1, value: [] })
interface Checkpoint {
  state: Hash
  digest: WorldHash
}
function append(state: Hash, rows: readonly WorldJsonValue[], after: number): Hash {
  if (after) state.update(',')
  return state.update(canonicalizeWorldJson(rows).subarray(1, -1))
}

function finish(state: Hash): WorldHash {
  return `sha256:${state.update(frame.subarray(-2)).digest('hex')}`
}

const checkpoint = foldEvents<Checkpoint>((prior, events, start) => {
  const state = prior ? prior.state.copy() : createHash('sha256').update(frame.subarray(0, -2))
  const rows = (start ? events.slice(start) : events).map(event => ({
    eventType: event.eventType,
    eventVersion: event.eventVersion ?? 1,
    data: event.data,
  }))
  if (rows.length) append(state, rows, start)
  return { state, digest: finish(state.copy()) }
})

export function candidatePrefixHash(events: readonly RulebookEvent[]): WorldHash {
  return checkpoint(events).digest
}
