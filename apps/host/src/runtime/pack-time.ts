import type { PackTimeThreshold } from '@perspectra/sdk'
import type { StoredWorldEvent, StatusEventData } from '@perspectra/sdk/contracts'

type Activation = {
  afterWorldSeq: number
  day: number
  slot: string
  complete: (first: StoredWorldEvent, last: StoredWorldEvent) => boolean
}
type CalendarCheck = { id: string; clock: PackTimeThreshold; invalid: () => void }
interface Reading extends CalendarCheck {
  target: number
  day: unknown
  slot: unknown
  previous: boolean | undefined
  initial: boolean
}

/** One pass over the effective branch. Resolve only clocks touched by a public
 * change, at the end of the whole transaction. No mutable state survives the call. */
export function firstPackTimeCrossings(
  events: readonly StoredWorldEvent[],
  checks: readonly CalendarCheck[],
  activation?: Activation,
) {
  const found = new Map<string, readonly StoredWorldEvent[]>()
  const byKey = new Map<string, Reading[]>()
  const readings: Reading[] = checks.map(check => {
    const { clock } = check
    const target = clock.slots.indexOf(clock.at.slot)
    const state: Reading = {
      ...check,
      target,
      day: activation?.day,
      slot: activation?.slot,
      initial: false,
      previous:
        activation &&
        (activation.day > clock.at.day ||
          (activation.day === clock.at.day && clock.slots.indexOf(activation.slot) >= target)),
    }
    for (const key of [clock.dayKey, clock.slotKey]) {
      const group = byKey.get(key)
      if (group) group.push(state)
      else byKey.set(key, [state])
    }
    return state
  })

  const touched = new Set<Reading>()
  for (let start = activation?.afterWorldSeq ?? 0; start < events.length && found.size < checks.length; ) {
    const tx = events[start]!.transactionId
    let end = start
    while (end < events.length && events[end]!.transactionId === tx) {
      const row = events[end++]!
      if (row.eventType !== 'status.updated') continue
      const data = row.data as unknown as StatusEventData
      for (const change of data.changes) {
        if (change.holderId !== null) continue
        const readers = byKey.get(change.key)
        if (!readers) continue
        for (const state of readers) {
          if (found.has(state.id)) continue
          if (change.key === state.clock.dayKey) state.day = change.value
          else state.slot = change.value
          state.initial ||= data.source.kind === 'initial'
          touched.add(state)
        }
      }
    }
    let crossing: readonly StoredWorldEvent[] | undefined
    for (const state of touched) {
      const { clock, day, slot, initial } = state
      state.initial = false
      if (activation && !activation.complete(events[start]!, events[end - 1]!)) {
        // A logical fork can end partway through its parent's transaction.
        state.day = state.slot = state.previous = undefined
        state.invalid()
        continue
      }
      const index = typeof slot === 'string' ? clock.slots.indexOf(slot) : -1
      if (typeof day !== 'number' || !Number.isSafeInteger(day) || day < 0 || index < 0) {
        state.invalid()
        state.previous = undefined
        continue
      }
      const reached = day > clock.at.day || (day === clock.at.day && index >= state.target)
      if (!initial && state.previous === false && reached) found.set(state.id, (crossing ??= events.slice(start, end)))
      state.previous = reached
    }
    touched.clear()
    start = end
  }
  for (const state of readings) if (state.day === undefined && state.slot === undefined) state.invalid()
  return found
}

export function firstPackTimeCrossing(
  events: readonly StoredWorldEvent[],
  clock: PackTimeThreshold,
  invalid: () => void,
  activation?: Activation,
) {
  return firstPackTimeCrossings(events, [{ id: 'clock', clock, invalid }], activation).get('clock')
}
