import {
  deterministicId,
  hashWorldJson,
  type ContextSourceRef,
  type StoredWorldEvent,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { waitForAbort } from '../runtime/instance-scope.ts'
import { activityProgress, waitingForLiveChild } from './activity-progress.ts'
import { deferredState, type IndependentAction, type WakeEnvelope, type WakeMatch } from './deferred-state.ts'
import type { BranchInput } from './logical-order.ts'
import { beforeObservation, executeDeferredRound, type ClockInput } from './world-round-execution.ts'

type ActivityLink = { readonly key: string; readonly id: string }
type ActivityHandle = {
  readonly kind: 'activity'
  readonly id: string
  readonly activityKey: string
  readonly instanceId: string
  readonly revision: number
  readonly status: 'running' | 'waiting' | 'suspended' | 'completed' | 'cancelled'
  readonly waitingFor?: ActivityLink
  readonly parent?: ActivityLink
}
export type ActionHandle = ActivityHandle | IndependentAction

/** Trusted branch query. Never expose private game variables or manufacture a resume. */
export function actionHandles(input: BranchInput): readonly ActionHandle[] {
  const { store, address } = input
  const through = store.head(address).headSeq
  const progress = activityProgress(store.readEventsRange(address, 0, through, ['activity.updated']))
  const handles: ActionHandle[] = [...deferredState(input, through).actions.values()]
  for (const [activityKey, state] of progress) {
    const parent = [...progress].find(
      ([, value]) => value.waitingFor?.key === activityKey && value.waitingFor.id === state.id,
    )
    handles.push({
      kind: 'activity',
      id: deterministicId('activity-handle', { activityKey, instanceId: state.id }),
      activityKey,
      instanceId: state.id,
      revision: state.revision,
      status: state.game.active
        ? 'running'
        : waitingForLiveChild(state, progress)
          ? 'waiting'
          : state.suspendedTurn !== undefined
            ? 'suspended'
            : state.game.phase === 'host-aborted'
              ? 'cancelled'
              : 'completed',
      ...(state.waitingFor && { waitingFor: { ...state.waitingFor } }),
      ...(parent && { parent: { key: parent[0], id: parent[1].id } }),
    })
  }
  return handles
}

export function wakeEnvelopes(input: BranchInput): readonly WakeEnvelope[] {
  return [...deferredState(input).wakes.values()].sort((a, b) => a.dueAt - b.dueAt || a.seq - b.seq)
}

export function observationSource(event: StoredWorldEvent): ContextSourceRef {
  const id = (event.data as WorldJsonObject).id
  if (event.eventType !== 'observation.upsert' || typeof id !== 'string') throw new TypeError('expected an observation')
  return { sourceKind: 'observation', sourceId: id, sourceSeq: event.seq, sourceHash: event.eventHash }
}

export function assertObservationSources(
  events: readonly StoredWorldEvent[],
  revoked: ReadonlySet<number>,
  characterId: string,
  sources: readonly ContextSourceRef[],
) {
  for (const ref of sources) {
    const row = events[ref.sourceSeq - 1]
    if (
      !row ||
      ref.sourceSeq !== row.seq ||
      row.eventType !== 'observation.upsert' ||
      ref.sourceKind !== 'observation' ||
      ref.sourceHash !== row.eventHash ||
      ref.sourceId !== observationSource(row).sourceId ||
      ((row.data as WorldJsonObject).value as WorldJsonObject).observerId !== characterId ||
      revoked.has(row.seq)
    )
      throw new Error('unauthorized observation source')
  }
}

type Request = { readonly key: string; readonly characterId: string; readonly dueAt: number }
type Schedule = Request & { readonly matches?: readonly WakeMatch[]; readonly expiresAt?: number }
type Start = Request & { readonly sources?: readonly ContextSourceRef[] }

export function scheduleWake(input: ClockInput, request: Schedule) {
  return reserve(input, { ...request, op: 'schedule' })
}
export function startAction(input: ClockInput, request: Start) {
  return reserve(input, { ...request, op: 'start' })
}

async function reserve(input: ClockInput, request: (Schedule & { op: 'schedule' }) | (Start & { op: 'start' })) {
  const { op, key, characterId, dueAt } = request
  const expiresAt = op === 'schedule' ? (request.expiresAt ?? null) : null
  if (
    !key.trim() ||
    !Number.isSafeInteger(dueAt) ||
    dueAt < 0 ||
    (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt < dueAt))
  )
    throw new RangeError('invalid reservation')
  const id = deterministicId(op === 'schedule' ? 'alarm' : 'action-handle', { key, characterId })
  // Persist references only, even when the caller supplied a richer observation object.
  const reference = ({ sourceKind, sourceId, sourceSeq, sourceHash }: ContextSourceRef) => ({
    sourceKind,
    sourceId,
    sourceSeq,
    sourceHash,
  })
  const matches =
    op === 'schedule'
      ? (request.matches ?? []).map(({ source, ruleId }) => ({ source: reference(source), ruleId }))
      : []
  const sources = op === 'start' ? (request.sources ?? []).map(reference) : matches.map(match => match.source)
  const fingerprint = hashWorldJson('reservation', { dueAt, expiresAt, matches, sources })
  await executeDeferredRound(input, ({ head, manifest, events }) => {
    const { actions, wakes } = deferredState(input, head.headSeq)
    const prior = actions.get(id) ?? wakes.get(id)
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('reservation key reused for different work')
      return
    }
    if (!manifest.characters.some(row => row.characterId === characterId)) throw new TypeError('unknown recipient')
    if (matches.some(match => !match.ruleId.trim())) throw new TypeError('missing wake rule')
    const revoked = input.store.revokedSources(input.address, head.headSeq)
    assertObservationSources(events, revoked, characterId, sources)
    const base = { id, characterId, dueAt, fingerprint }
    return op === 'start' ? { ...base, op, sources } : { ...base, op, matches, expiresAt }
  })
  return id
}

export async function finishAction(input: ClockInput, id: string, outcome: 'completed' | 'cancelled' | 'failed') {
  return !!(await executeDeferredRound(input, ({ head }) => {
    const action = deferredState(input, head.headSeq).actions.get(id)
    if (action?.status !== 'running' || (action.habitSeq && outcome === 'completed')) return
    return { op: 'finish', id, outcome, at: input.store.logicalTime(input.address, head.headSeq) }
  }))
}

/** A claim is bound to this mount, branch, log position and the grants actually dispatched. */
export async function claimWake(input: ClockInput, id: string) {
  const { store, address, signal } = input
  const current = store.runtimeGuard(address)
  const result = await executeDeferredRound(input, ({ head }) => {
    const wake = deferredState(input, head.headSeq).wakes.get(id)
    if (wake?.status !== 'pending') return
    return {
      op: 'claim',
      id,
      epoch: store.runtimeEpoch(address)!,
      sourceSeqs: wake.matches.map(match => match.source.sourceSeq),
    }
  })
  if (!result || !current()) return
  const token = store.readEventsRange(address, result.afterSeq, result.afterSeq + 1)[0]!.eventHash
  function activeClaim() {
    if (!current()) return
    const wake = deferredState(input).wakes.get(id)
    return wake?.claim?.token === token ? wake : undefined
  }
  async function finish(op: 'complete' | 'release') {
    if (!current()) return false
    // Releasing after request cancellation still requires the same writable mount.
    return !!(await executeDeferredRound(op === 'release' ? { store, address, leases: input.leases } : input, () =>
      activeClaim() ? { op, id } : undefined,
    ))
  }
  return {
    read: () => (signal?.aborted ? undefined : activeClaim()),
    complete: () => finish('complete'),
    release: () => finish('release'),
  }
}

/** One pass over local work. Never retry an external invocation here. */
export async function deliverDueWakes(
  input: ClockInput,
  execute: (wake: WakeEnvelope, signal: AbortSignal) => Promise<void>,
  timeoutMs = 120_000,
) {
  await beforeObservation(input)
  const failures: { id: string; error: unknown }[] = []
  for (const { id, status } of wakeEnvelopes(input)) {
    if (status !== 'pending') continue
    input.signal?.throwIfAborted()
    let claim: Awaited<ReturnType<typeof claimWake>>
    try {
      claim = await claimWake(input, id)
      input.signal?.throwIfAborted()
      const wake = claim?.read()
      if (!claim || !wake) continue
      const deadline = AbortSignal.timeout(timeoutMs)
      const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline
      await waitForAbort(execute(wake, signal), signal)
      await claim.complete()
    } catch (error) {
      failures.push({ id, error })
      try {
        await claim?.release()
      } catch (releaseError) {
        failures.push({ id, error: releaseError })
      }
      input.signal?.throwIfAborted()
    }
  }
  return failures
}
