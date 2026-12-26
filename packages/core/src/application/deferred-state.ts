import {
  deterministicId,
  worldAddressKey,
  type ContextSourceRef,
  type WorldEventDraft,
  type WorldHash,
} from '@perspectra/sdk/contracts'
import { branchScope, deferredEvent, deferredHistory, WorldStore, mindPolicyEvent } from '../store/world-store.ts'
import type { MindPolicyChange } from './mind-policy.ts'
import { hasProjection, type BranchInput } from './logical-order.ts'

export type WakeMatch = { readonly source: ContextSourceRef; readonly ruleId: string }
type Reservation = {
  readonly id: string
  readonly characterId: string
  readonly dueAt: number
  readonly fingerprint: WorldHash
}
type Outcome = 'completed' | 'cancelled' | 'failed'
export type DeferredChange =
  | (Reservation & { readonly op: 'start'; readonly habitSeq?: number; readonly sources: readonly ContextSourceRef[] })
  | (Reservation & {
      readonly op: 'schedule'
      readonly matches: readonly WakeMatch[]
      readonly expiresAt: number | null
    })
  | { readonly op: 'finish'; readonly id: string; readonly outcome: Outcome; readonly at: number }
  | { readonly op: 'ready' | 'expire' | 'release' | 'complete'; readonly id: string }
  | { readonly op: 'claim'; readonly id: string; readonly epoch: number; readonly sourceSeqs: readonly number[] }

export function deferredDraft(data: DeferredChange): WorldEventDraft {
  return { eventType: deferredEvent, eventVersion: 1, data }
}

export type IndependentAction = Reservation & {
  readonly habitSeq?: number
  readonly finishedAt?: number
  readonly kind: 'independent'
  readonly seq: number
  readonly status: 'running' | Outcome
  readonly sources: readonly ContextSourceRef[]
}

export type WakeEnvelope = Reservation & {
  readonly kind: 'schedule_wake' | 'callback'
  readonly actionId?: string
  readonly seq: number
  readonly matches: readonly WakeMatch[]
  readonly expiresAt: number | null
  readonly status: 'scheduled' | 'pending' | 'claimed' | 'completed' | 'expired' | 'cancelled'
  readonly claim: { readonly token: WorldHash; readonly sourceSeqs: readonly number[] } | null
}

// The claim itself is the unfinished task. Expiration, completion and withdrawal
// close it in the very same fact, so a fork cannot inherit half a transition.
export function deferredState({ store, address }: BranchInput, through = store.head(address).headSeq) {
  const actions = new Map<string, IndependentAction>()
  const wakes = new Map<string, WakeEnvelope>()
  const history = store[deferredHistory](address, through)
  if (!history.length) return { actions, wakes }
  const epoch = store.runtimeEpoch(address)
  for (const event of history) {
    const change = event.data as DeferredChange
    const { id, op } = change
    const seq = event.seq
    if (op === 'start' || op === 'schedule') {
      const { characterId, dueAt, fingerprint } = change
      const base = { id, characterId, dueAt, fingerprint, seq }
      if (op === 'start')
        actions.set(id, {
          ...base,
          kind: 'independent',
          status: 'running',
          sources: change.sources,
          ...(change.habitSeq && { habitSeq: change.habitSeq }),
        })
      else
        wakes.set(id, {
          ...base,
          kind: 'schedule_wake',
          status: 'scheduled',
          matches: change.matches,
          expiresAt: change.expiresAt,
          claim: null,
        })
    } else if (op === 'finish') {
      const action = actions.get(id)!
      actions.set(id, { ...action, status: change.outcome, ...(action.habitSeq && { finishedAt: change.at }) })
      // The receipt and its callback share one log position, even at a historical cutoff.
      if (!action.habitSeq && change.outcome !== 'cancelled') {
        const callback = deterministicId('callback', id)
        wakes.set(callback, {
          id: callback,
          kind: 'callback',
          actionId: id,
          seq,
          characterId: action.characterId,
          dueAt: change.at,
          expiresAt: null,
          fingerprint: action.fingerprint,
          status: 'pending',
          claim: null,
          matches: action.sources.map(source => ({ source, ruleId: 'callback' })),
        })
      }
    } else {
      const wake = wakes.get(id)!
      // Claims cannot travel to another mount or fork. A new owner can retry local
      // work only. External dispatch and unknown outcomes belong to the v22 ledger.
      const claim =
        op === 'claim' && change.epoch === epoch && worldAddressKey(event.address) === worldAddressKey(address)
          ? { token: event.eventHash, sourceSeqs: change.sourceSeqs }
          : null
      const status = op === 'expire' ? 'expired' : op === 'complete' ? 'completed' : claim ? 'claimed' : 'pending'
      wakes.set(id, { ...wake, status, claim })
    }
  }

  // Removal (including replacement under the same id) is itself the durable
  // cancellation. Never write a second round or reverse a committed outcome.
  const revoked = store.revokedSources(address, through)
  // A running reservation needs its original grant. A replacement or veto
  // cancels it, as does a legacy policy with no recorded automatic permission.
  const cancelled = new Set<number>()
  if ([...actions.values()].some(action => action.habitSeq && action.status === 'running')) {
    const latest = new Map<string, number>()
    for (const row of store.readEventsRange(address, 0, through, [mindPolicyEvent])) {
      const change = row.data as MindPolicyChange
      if (!('habitId' in change) || change.op === 'habit_result' || change.op === 'habit_suspended') continue
      const key = JSON.stringify([change.actorId, change.habitId])
      const previous = latest.get(key)
      if (previous) cancelled.add(previous)
      if (change.op === 'upsert_habit' && change.automatic !== true) cancelled.add(row.seq)
      latest.set(key, row.seq)
    }
  }
  for (const [id, action] of actions) {
    if (action.habitSeq && cancelled.has(action.habitSeq) && action.status === 'running')
      actions.set(id, { ...action, status: 'cancelled' })
    if (
      (action.habitSeq && revoked.has(action.habitSeq)) ||
      action.sources.some(source => revoked.has(source.sourceSeq))
    )
      actions.set(id, { ...action, sources: [], status: action.status === 'running' ? 'cancelled' : action.status })
  }
  for (const [id, wake] of wakes) {
    const matches = wake.matches.filter(match => !revoked.has(match.source.sourceSeq))
    if (matches.length === wake.matches.length) continue
    const cancel = !matches.length || wake.kind === 'callback'
    const stale = wake.claim?.sourceSeqs.some(seq => revoked.has(seq))
    const terminal = wake.status === 'completed' || wake.status === 'expired'
    wakes.set(id, {
      ...wake,
      matches: cancel ? [] : matches,
      status: terminal ? wake.status : cancel ? 'cancelled' : stale ? 'pending' : wake.status,
      claim: cancel || stale ? null : wake.claim,
    })
  }
  return { actions, wakes }
}

/** Host snapshots preserve replayable work but cannot carry an active local delivery. */
export function hasActiveDeferredClaim(path: string, address: BranchInput['address']) {
  const store = new WorldStore({ readOnly: path })
  try {
    if (hasProjection(store[branchScope](address))) return true
    for (const wake of deferredState({ store, address }).wakes.values()) if (wake.status === 'claimed') return true
    return false
  } finally {
    store.close()
  }
}

export type DeferredDue = {
  readonly dueAt: number
  readonly seq: number
  readonly change: DeferredChange
  readonly sources: readonly ContextSourceRef[]
}

function actionTime(action: IndependentAction) {
  // L0 handles require live adjudication, never a clock-only success.
  return !action.habitSeq && action.status === 'running' ? action.dueAt : undefined
}

function wakeTime(wake: WakeEnvelope) {
  if (wake.status === 'scheduled') return wake.dueAt // A reservation cannot expire before its due time.
  if ((wake.status === 'pending' || wake.status === 'claimed') && wake.expiresAt !== null) return wake.expiresAt + 1
}

/** One scalar for preflight. Settlement still resolves the authoritative events, including ties and late expirations. */
export function nextDeferredTime({ actions, wakes }: ReturnType<typeof deferredState>) {
  let next = Infinity
  for (const action of actions.values()) next = Math.min(next, actionTime(action) ?? Infinity)
  for (const wake of wakes.values()) next = Math.min(next, wakeTime(wake) ?? Infinity)
  return next
}

export function dueWork({ actions, wakes }: ReturnType<typeof deferredState>, time: number) {
  const due: DeferredDue[] = []
  for (const action of actions.values()) {
    const dueAt = actionTime(action)
    if (dueAt !== undefined && dueAt <= time)
      due.push({
        dueAt,
        seq: action.seq,
        change: { op: 'finish', id: action.id, outcome: 'completed', at: dueAt },
        sources: action.sources,
      })
  }
  for (const wake of wakes.values()) {
    const first = wakeTime(wake)
    if (first === undefined || first > time) continue
    const { id, seq, expiresAt, dueAt } = wake
    if (expiresAt !== null && expiresAt < time)
      due.push({ dueAt: expiresAt + 1, seq, change: { op: 'expire', id }, sources: [] })
    else due.push({ dueAt, seq, change: { op: 'ready', id }, sources: [] })
  }
  return due.sort((a, b) => a.dueAt - b.dueAt || a.seq - b.seq)
}
