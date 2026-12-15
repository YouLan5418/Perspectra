import { AsyncLocalStorage } from 'node:async_hooks'
import type { DatabaseSync } from 'node:sqlite'
import type { RulebookEvent, StoredWorldEvent } from '@perspectra/sdk/contracts'
import type { WorldStore } from './world-store.ts'

export interface EventReadPrefix {
  head: ReturnType<WorldStore['head']>
  throughSeq: number
  events: StoredWorldEvent[]
  // Identity of the exact committed prefix at the start of this operation, for digest extension.
  reused?: readonly StoredWorldEvent[]
}

export interface EventReadScope {
  active: boolean
  pendingRows: Map<WorldStore, { key: string; prefix: EventReadPrefix }>
  prefixes: Map<string | DatabaseSync, Map<string, EventReadPrefix>>
}

/** Private to Core. Only WorldStore publishes recursively frozen rows here. */
export const eventReadScope = new AsyncLocalStorage<EventReadScope>()

/** Identity of the first row locates a candidate. Callers still have to compare the entire input. */
export function prefixStartingWith(first: RulebookEvent): EventReadPrefix | undefined {
  const scope = eventReadScope.getStore()
  if (!scope?.active) return
  for (const branches of scope.prefixes.values()) {
    for (const prefix of branches.values()) {
      if (prefix.events[0] === first) return prefix
    }
  }
}
