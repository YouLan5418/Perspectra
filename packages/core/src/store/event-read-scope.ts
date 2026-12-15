import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseSync } from 'node:sqlite'
import type { RulebookEvent, StoredWorldEvent } from '@perspectra/sdk/contracts'
import type { WorldStore } from './world-store.ts'

export interface EventReadPrefix {
  head: ReturnType<WorldStore['head']>
  throughSeq: number
  events: StoredWorldEvent[]
}

export interface EventReadScope {
  active: boolean
  pendingRows: Map<WorldStore, { key: string; prefix: EventReadPrefix }>
  prefixes: Map<string | DatabaseSync, Map<string, EventReadPrefix>>
}

/** Private to Core. Only WorldStore publishes recursively frozen rows here. */
export const eventReadScope = new AsyncLocalStorage<EventReadScope>()

// Only Store-issued immutable arrays carry checkpoints. Extending a prefix inherits
// its values, never a reference to the previous array or to an earlier operation.
type Checkpoints = Map<object, { length: number; value: unknown }>
const checkpoints = new WeakMap<readonly RulebookEvent[], Checkpoints>()
const staged = new WeakMap<readonly RulebookEvent[], readonly RulebookEvent[]>()

export function extendCommitted(previous: StoredWorldEvent[], added: StoredWorldEvent[]) {
  const rows = previous.length ? [...previous, ...added] : added
  Object.freeze(rows)
  checkpoints.set(rows, new Map(checkpoints.get(previous)))
  return rows
}

export function withDrafts<T extends RulebookEvent, D extends RulebookEvent>(
  history: readonly T[],
  drafts: readonly D[],
): readonly (T | D)[] {
  if (!checkpoints.has(history)) return [...history, ...drafts]
  if (!drafts.length) return history
  const rows = Object.freeze([...history, ...drafts])
  staged.set(rows, history)
  return rows
}

/** A reducer must never mutate a prior snapshot. Draft suffixes are always recomputed. */
export function foldEvents<T, E extends RulebookEvent = RulebookEvent>(
  reduce: (previous: T | undefined, events: readonly E[], start: number) => T,
) {
  return function fold(events: readonly E[]): T {
    const base = staged.get(events)
    if (base) return reduce(fold(base as readonly E[]), events, base.length)
    const cache = checkpoints.get(events)
    const prior = cache?.get(fold)
    if (prior?.length === events.length) return prior.value as T
    const value = reduce(prior?.value as T | undefined, events, prior?.length ?? 0)
    cache?.set(fold, { length: events.length, value })
    return value
  }
}

export function isCommittedPrefix(events: readonly RulebookEvent[]) {
  return checkpoints.has(events)
}
