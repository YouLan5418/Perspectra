import {
  canonicalizeWorldJson,
  isJsonObject,
  type CharacterId,
  type ContextSourceRef,
  type StoredWorldEvent,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { foldEvents } from '../store/event-read-scope.ts'
import { deferredEvent, mindPolicyEvent } from '../store/world-store.ts'
import type { DeferredChange } from './deferred-state.ts'
import { assertObservationSources } from './deferred-work.ts'
import { inOrder, type BranchInput } from './logical-order.ts'
import { commitMindPolicy, type ClockInput, type WorldRoundSnapshot } from './world-round-execution.ts'

export type Habit = {
  readonly actorId: CharacterId
  readonly habitId: string
  readonly version: number
  readonly summary: string
  readonly trigger: WorldJsonObject
  readonly actionTemplate: WorldJsonObject
  readonly sourceRefs: readonly ContextSourceRef[]
}
export type Sentinel = Pick<Habit, 'actorId' | 'version' | 'summary' | 'sourceRefs'> & {
  readonly sentinelId: string
  readonly keywords: readonly string[]
  readonly queryText: string
}
export type AttentionCheckpoint = {
  readonly op: 'attention'
  readonly actorId: CharacterId
  readonly cursor: number
  readonly retry: readonly number[]
  /** Scan-relative waits. Older checkpoints retry immediately without this field. */
  readonly backoff?: readonly { seq: number; failures: number; wait: number }[]
  readonly input_rejected: readonly number[]
  readonly counts: { l0: number; l1a: number; l1b: number; retries: number }
}
export type MindPolicyChange =
  | AttentionCheckpoint
  | (Sentinel & { readonly op: 'upsert_sentinel' })
  | {
      readonly op: 'retire_sentinel'
      readonly actorId: CharacterId
      readonly sentinelId: string
      readonly expectedVersion: number
      readonly retiredAtLogicalTime: number
    }
  | {
      readonly op: 'habit_suspended'
      readonly actorId: CharacterId
      readonly habitId: string
      readonly since: number
      readonly waitingFor?: string
    }
  | {
      readonly op: 'habit_result'
      readonly actorId: CharacterId
      readonly habitId: string
      readonly version: number
      readonly cycle: number
      readonly outcome: 'completed' | 'blocked'
      readonly note?: string
    }
  | (Habit & { readonly op: 'upsert_habit'; readonly automatic?: true })
  | {
      readonly op: 'retire_habit'
      readonly actorId: CharacterId
      readonly habitId: string
      readonly expectedVersion?: number
      readonly reason?: string
      readonly retiredAtLogicalTime: number
    }

// Keep the latest version even after revocation. A retired id is a permanent tombstone.
type Policy = Extract<MindPolicyChange, { op: 'upsert_habit' }> & {
  status: 'active' | 'retired'
  sourceSeq: number
  feedbackSeq?: number
  suspension?: { seq: number; since: number; waitingFor?: string } | undefined
  progress?: { cycle: number; completed: number; blocked: boolean; note?: string }
}
type PolicyState = {
  actors: Map<CharacterId, Map<string, Policy>>
  pending: Map<string, Pick<Policy, 'actorId' | 'habitId' | 'sourceSeq'>>
}
const policyState = foldEvents<PolicyState, StoredWorldEvent>((previous, events, start) => {
  const actors = new Map(previous?.actors)
  const pending = new Map(previous?.pending)
  const writable = (actorId: CharacterId) => {
    let habits = actors.get(actorId)
    if (!habits || habits === previous?.actors.get(actorId)) {
      habits = new Map(habits)
      actors.set(actorId, habits)
    }
    return habits
  }
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    if (event.eventType === deferredEvent) {
      const work = event.data as DeferredChange
      if (work.op === 'start' && work.habitSeq !== undefined) {
        const grant = events[work.habitSeq - 1]?.data as MindPolicyChange | undefined
        if (grant?.op !== 'upsert_habit' || grant.actorId !== work.characterId) continue
        const { actorId, habitId } = grant
        const habit = actors.get(actorId)?.get(habitId)
        if (habit?.sourceSeq === work.habitSeq && habit.progress?.blocked)
          pending.set(work.id, { actorId, habitId, sourceSeq: work.habitSeq })
      } else if (work.op === 'finish') {
        const attempt = pending.get(work.id)
        if (!attempt) continue
        pending.delete(work.id)
        if (work.outcome !== 'completed') continue
        // The grant identifies this exact version. Delayed completions are already
        // counted by the executor, so only clear the owner's visible feedback.
        const { actorId, habitId, sourceSeq } = attempt
        const prior = actors.get(actorId)?.get(habitId)
        if (prior?.sourceSeq !== sourceSeq || prior.status !== 'active' || !prior.progress?.blocked) continue
        const { cycle, completed } = prior.progress
        writable(actorId).set(habitId, {
          ...prior,
          feedbackSeq: event.seq,
          progress: { cycle, completed, blocked: false },
        })
      }
      continue
    }
    if (event.eventType !== mindPolicyEvent) continue
    const change = event.data as MindPolicyChange
    if (!('habitId' in change)) continue
    const { actorId, habitId } = change
    const habits = writable(actorId)
    // Replacement and retirement implicitly cancel the old handle without a finish event.
    if (pending.size && (change.op === 'upsert_habit' || change.op === 'retire_habit')) {
      const replaced = habits.get(habitId)?.sourceSeq
      for (const [id, attempt] of pending) {
        if (attempt.sourceSeq === replaced) pending.delete(id)
      }
    }
    if (change.op === 'upsert_habit') {
      habits.set(habitId, { ...change, status: 'active', sourceSeq: event.seq })
    } else if (change.op === 'habit_suspended') {
      habits.set(habitId, {
        ...habits.get(habitId)!,
        suspension: {
          seq: event.seq,
          since: change.since,
          ...(change.waitingFor && { waitingFor: change.waitingFor }),
        },
      })
    } else if (change.op === 'habit_result') {
      const prior = habits.get(habitId)!
      const { cycle, outcome, note } = change
      const completed = prior.progress?.cycle === cycle ? prior.progress.completed : 0
      habits.set(habitId, {
        ...prior,
        suspension: undefined,
        // Only changes to the owner's visible feedback need a frozen-context delta.
        ...((outcome === 'blocked' || prior.progress?.blocked) && { feedbackSeq: event.seq }),
        progress: {
          cycle,
          completed: completed + Number(outcome === 'completed'),
          blocked: outcome === 'blocked',
          ...(outcome === 'blocked' && note ? { note } : {}),
        },
      })
    } else {
      const prior = habits.get(habitId)!
      habits.set(habitId, { ...prior, status: 'retired', version: prior.version + 1 })
    }
  }
  return { actors, pending }
})

function policies(events: readonly StoredWorldEvent[]) {
  return policyState(events).actors
}

// The grant follows the original upsert even after retirement. Revoking it hides the id
// from future prompts without removing the permanent tombstone from the policy fold.
export function visiblePolicies(
  { store, address }: BranchInput,
  events: readonly StoredWorldEvent[],
  actorId: CharacterId,
) {
  const habits = policies(events).get(actorId)
  if (!habits) return []
  const revoked = store.revokedSources(address, events.at(-1)!.seq)
  return [...habits].filter(([, policy]) => !revoked.has(policy.sourceSeq))
}

// Drafts and older policies without a recorded grant remain visible to their
// owner, but may neither act nor suppress an authorized route via avoidance.
export function executableHabits(input: BranchInput, events: readonly StoredWorldEvent[], actorId?: CharacterId) {
  const revoked = input.store.revokedSources(input.address)
  const actors = policies(events)
  const active = (rows: Map<string, Policy>) =>
    [...rows.values()].filter(
      policy => policy.status === 'active' && policy.automatic === true && !revoked.has(policy.sourceSeq),
    )
  if (actorId === undefined) return [...actors.values()].flatMap(active)
  const own = actors.get(actorId)
  return own ? active(own) : []
}

export function movementActors(habits: readonly Habit[]) {
  return new Set(
    habits
      .filter(h => h.actionTemplate.kind === 'move' || h.actionTemplate.kind === 'avoid_place_fallback')
      .map(h => h.actorId),
  )
}

function activeSummaries(habits: ReturnType<typeof visiblePolicies>) {
  return habits.flatMap(([habitId, { status, version, summary }]) =>
    status === 'active' ? [{ habitId, version, summary }] : [],
  )
}

function decisionSummary({ habitId, version, summary, progress }: Policy) {
  return {
    habitId,
    version,
    summary,
    ...(progress?.blocked
      ? { lastBlocked: { cycle: progress.cycle, ...(progress.note ? { note: progress.note } : {}) } }
      : {}),
  }
}

function decisionSummaries(habits: ReturnType<typeof visiblePolicies>) {
  return habits.flatMap(([, policy]) => (policy.status === 'active' ? [decisionSummary(policy)] : []))
}

export function mindContext(
  input: BranchInput & { lastMoveConflicts?: ReadonlyMap<CharacterId, readonly number[]> },
  events: readonly StoredWorldEvent[],
  actorId: CharacterId,
): {
  mindPolicies?: {
    activeHabits: ReturnType<typeof decisionSummaries>
    activeSentinels?: { sentinelId: string; version: number; summary: string }[]
  }
  lastMoveConflict?: string[]
} {
  const visible = visiblePolicies(input, events, actorId)
  const activeHabits = decisionSummaries(visible)
  // Only the exact, still-authorized versions that tied last time. Keep this
  // transient fact out of the frozen history and out of everyone's stimuli.
  const tied = input.lastMoveConflicts?.get(actorId)
  const lastMoveConflict =
    tied && visible.flatMap(([id, row]) => (row.status === 'active' && tied.includes(row.sourceSeq) ? [id] : []))
  const conflict = lastMoveConflict && lastMoveConflict.length > 1 ? { lastMoveConflict } : {}
  const rules = sentinelPolicies(events).get(actorId)?.rules
  // Observation-derived rules belong to the scanner. Only authored defaults are also character context.
  const defaults = rules ? [...rules.values()].filter(rule => !rule.sourceRefs.length && !rule.retired) : []
  if (defaults.length) {
    const revoked = input.store.revokedSources(input.address, events.at(-1)!.seq)
    const activeSentinels = defaults.flatMap(({ sourceSeq, sentinelId, version, summary }) =>
      revoked.has(sourceSeq) ? [] : [{ sentinelId, version, summary }],
    )
    if (activeSentinels.length) return { mindPolicies: { activeHabits, activeSentinels }, ...conflict }
  }
  return activeHabits.length ? { mindPolicies: { activeHabits }, ...conflict } : {}
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.isWellFormed() && [...value].length <= 240
}

// Limit only the private reflection prompt. Execution and version checks use the full policy fold.
function habitWindow(
  visible: ReturnType<typeof visiblePolicies>,
  reflectionIndex: number,
  reviewedAt: ReadonlyMap<string, number>,
) {
  const limit = 20
  if (visible.length <= limit) return visible
  const recent = [...visible].sort(([, a], [, b]) => b.sourceSeq - a.sourceSeq)
  const active = recent.filter(([, policy]) => policy.status === 'active')
  const retired = recent.filter(([, policy]) => policy.status === 'retired')
  // Reserve 16 active and 4 retired entries, lending unused slots in either direction.
  const retiredCount = Math.min(retired.length, Math.max(4, limit - active.length))
  const activeCount = limit - retiredCount
  if (active.length > activeCount) {
    // Prefer grants the last committed windows did not show. A fixed step in
    // insertion order can stay pinned when a full batch arrives each time.
    const rotating = 4
    const last = (policy: Policy) => reviewedAt.get('event:' + policy.sourceSeq) ?? 0
    const older = active
      .splice(activeCount - rotating)
      .sort(([, a], [, b]) => last(a) - last(b) || a.sourceSeq - b.sourceSeq)
    for (let i = 0; i < rotating; i++) active.push(older[(reflectionIndex * rotating + i) % older.length]!)
  }
  const selected = new Set([...active, ...retired.slice(0, retiredCount)])
  return visible.filter(row => selected.has(row))
}

export function reflectionHabits(
  policies: ReturnType<typeof visiblePolicies>,
  events: readonly StoredWorldEvent[],
  reflectionIndex: number,
  reviewedAt: ReadonlyMap<string, number>,
) {
  // Render and bind exactly the same grants in their original order.
  const visible = habitWindow(policies, reflectionIndex, reviewedAt)
  return {
    activeHabits: activeSummaries(visible),
    retiredHabitIds: visible.flatMap(([habitId, policy]) => (policy.status === 'retired' ? [habitId] : [])),
    sources: visible.map(
      ([, { sourceSeq }]): ContextSourceRef => ({
        sourceKind: 'world_event',
        sourceId: 'event:' + sourceSeq,
        sourceSeq,
        sourceHash: events[sourceSeq - 1]!.eventHash,
      }),
    ),
  }
}

// A stale version is local to one proposal. Source or ownership failures are never rebased.
export function habitChange(
  { manifest, events }: WorldRoundSnapshot,
  revoked: ReadonlySet<number>,
  proposal: Habit,
  automatic: boolean,
) {
  const { actorId, habitId, version, summary, trigger, actionTemplate, sourceRefs } = proposal
  if (
    !manifest.characters.some(row => row.characterId === actorId) ||
    manifest.playerBindings.some(row => row.characterId === actorId)
  )
    throw new TypeError('habit requires a declared NPC')
  const prior = policies(events).get(actorId)?.get(habitId)
  if (prior?.status === 'retired' || version !== (prior?.version ?? 0) + 1) return
  assertObservationSources(events, revoked, actorId, sourceRefs)
  return {
    op: 'upsert_habit' as const,
    ...(automatic && { automatic: true as const }),
    actorId,
    habitId,
    version,
    summary,
    trigger,
    actionTemplate,
    sourceRefs: sourceRefs.map(({ sourceKind, sourceId, sourceSeq, sourceHash }) => ({
      sourceKind,
      sourceId,
      sourceSeq,
      sourceHash,
    })),
  }
}

export async function upsertHabit(input: ClockInput, proposal: Habit) {
  canonicalizeWorldJson(proposal)
  const copy = structuredClone(proposal)
  const { habitId, summary, trigger, actionTemplate, sourceRefs } = copy
  if (
    typeof habitId !== 'string' ||
    !habitId.trim() ||
    !validText(summary) ||
    !isJsonObject(trigger) ||
    !isJsonObject(actionTemplate) ||
    !Array.isArray(sourceRefs) ||
    !sourceRefs.length
  )
    throw new TypeError('invalid habit proposal')
  return inOrder(input, () =>
    commitMindPolicy(input, snapshot => {
      // This internal installer receives trusted bindings, never model output.
      const change = habitChange(snapshot, input.store.revokedSources(input.address, snapshot.head.headSeq), copy, true)
      if (!change) throw new TypeError('retired habit or invalid habit version')
      return change
    }),
  )
}

export function retirement(actorId: CharacterId, context: ReturnType<typeof mindContext>, decision: WorldJsonObject) {
  const { habitId, expectedVersion, reason } = decision
  const habit = context.mindPolicies?.activeHabits.find(row => row.habitId === habitId)
  if (!habit || (expectedVersion !== undefined && expectedVersion !== habit.version))
    throw new TypeError('habit unavailable or version mismatch')
  if (reason !== undefined && !validText(reason)) throw new TypeError('invalid retirement reason')
  return {
    op: 'retire_habit' as const,
    actorId,
    habitId: habit.habitId,
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
    ...(reason === undefined ? {} : { reason }),
  }
}

type SentinelState = {
  rules: Map<string, Sentinel & { sourceSeq: number; retired: boolean }>
  checkpoint?: AttentionCheckpoint & { seq: number }
}

export const sentinelPolicies = foldEvents<Map<CharacterId, SentinelState>, StoredWorldEvent>(
  (prior, events, start) => {
    const actors = new Map(prior)
    for (let i = start; i < events.length; i++) {
      const event = events[i]!
      if (event.eventType !== mindPolicyEvent) continue
      const change = event.data as MindPolicyChange
      if ('habitId' in change) continue
      const { actorId } = change
      let state = actors.get(actorId)
      if (!state || state === prior?.get(actorId)) {
        state = { ...state, rules: new Map(state?.rules) }
        actors.set(actorId, state)
      }
      if (change.op === 'attention') state.checkpoint = { ...change, seq: event.seq }
      else if (change.op === 'upsert_sentinel')
        state.rules.set(change.sentinelId, { ...change, sourceSeq: event.seq, retired: false })
      else {
        const rule = state.rules.get(change.sentinelId)!
        state.rules.set(change.sentinelId, { ...rule, retired: true })
      }
    }
    return actors
  },
)

/** Actor-only read model. Tombstones remain in the fold, never in the live grant set. */
export function inspectMind(input: BranchInput, events: readonly StoredWorldEvent[], actorId: CharacterId) {
  const habits = visiblePolicies(input, events, actorId)
  const state = sentinelPolicies(events).get(actorId)
  const revoked = input.store.revokedSources(input.address, events.at(-1)!.seq)
  const rules = [...(state?.rules.values() ?? [])].filter(rule => !revoked.has(rule.sourceSeq))
  const attention = { checkpoints: 0, l0: 0, l1a: 0, l1b: 0, retries: 0, input_rejected: 0 }
  for (const event of events) {
    if (event.eventType !== mindPolicyEvent) continue
    const change = event.data as MindPolicyChange
    if (change.actorId !== actorId || change.op !== 'attention') continue
    attention.checkpoints++
    for (const key of ['l0', 'l1a', 'l1b', 'retries'] as const) attention[key] += change.counts[key]
    attention.input_rejected += change.input_rejected.length
  }
  return {
    activeHabits: activeSummaries(habits),
    retiredHabits: habits.flatMap(([habitId, { version, summary, status }]) =>
      status === 'retired' ? [{ habitId, version, summary }] : [],
    ),
    sentinels: rules.map(({ sentinelId, version, summary, retired, keywords, queryText }) => ({
      sentinelId,
      version,
      summary,
      retired,
      keywords,
      queryText,
    })),
    attention: { ...attention, cursor: state?.checkpoint?.cursor ?? 0, pending: state?.checkpoint?.retry.length ?? 0 },
  }
}

/** Replay the actual suffix, including edits and retirements between two decisions.
 * Revoked rows invalidate their old prefix instead of replaying a now-private id. */
export function mindProjection(
  input: BranchInput,
  events: readonly StoredWorldEvent[],
  actorId: CharacterId,
  afterSeq: number,
) {
  const habits = new Map(visiblePolicies(input, events, actorId))
  const revoked = input.store.revokedSources(input.address, events.at(-1)!.seq)
  const rules = new Map(
    // As in mindContext, learned rules are private scanner state, even when a prompt is frozen.
    [...(sentinelPolicies(events).get(actorId)?.rules ?? [])].filter(
      ([, rule]) => !rule.sourceRefs.length && !revoked.has(rule.sourceSeq),
    ),
  )
  const changes: { sourceSeq: number; value: WorldJsonObject }[] = []
  const feedback = new Map<number, Policy>()
  for (const habit of habits.values())
    if (habit.status === 'active' && habit.feedbackSeq !== undefined) feedback.set(habit.feedbackSeq, habit)
  let invalidated = false
  let previousRules: SentinelState['rules'] | undefined
  for (let i = afterSeq; i < events.length; i++) {
    const row = events[i]!
    if (row.eventType !== mindPolicyEvent && row.eventType !== deferredEvent) continue
    const habit = feedback.get(row.seq)
    if (habit) {
      changes.push({ sourceSeq: row.seq, value: { op: 'upsert_habit', ...decisionSummary(habit) } })
      continue
    }
    if (row.eventType !== mindPolicyEvent) continue
    const change = row.data as MindPolicyChange
    if (
      change.actorId !== actorId ||
      change.op === 'attention' ||
      change.op === 'habit_suspended' ||
      change.op === 'habit_result'
    )
      continue
    if (change.op === 'upsert_sentinel' && change.sourceRefs.length) {
      // Only version one can be authored at genesis. If it was in the frozen baseline,
      // remove it by rebuilding without disclosing the learned replacement or its ID.
      if (afterSeq > 0 && change.version === 2 && !invalidated) {
        previousRules ??= sentinelPolicies(events.slice(0, afterSeq)).get(actorId)?.rules ?? new Map()
        if (previousRules.get(change.sentinelId)?.sourceRefs.length === 0) invalidated = true
      }
      continue
    }
    // A revision may have been written and withdrawn entirely between sends.
    // Its superseded predecessor must not stay active in the frozen baseline.
    if (revoked.has(row.seq)) {
      invalidated = true
      continue
    }
    const id = 'habitId' in change ? { habitId: change.habitId } : { sentinelId: change.sentinelId }
    if ('habitId' in change ? !habits.has(change.habitId) : !rules.has(change.sentinelId)) continue
    changes.push({
      sourceSeq: row.seq,
      value: {
        op: change.op,
        ...id,
        ...('summary' in change ? { version: change.version, summary: change.summary } : {}),
      },
    })
  }
  return {
    activeHabits: decisionSummaries([...habits]),
    activeSentinels: [...rules.values()].flatMap(({ sentinelId, version, summary, retired }) =>
      retired ? [] : [{ sentinelId, version, summary }],
    ),
    changes,
    invalidated,
    sources: [...habits.values(), ...rules.values()].map(
      ({ sourceSeq }): ContextSourceRef => ({
        sourceKind: 'world_event',
        sourceId: 'event:' + sourceSeq,
        sourceSeq,
        sourceHash: events[sourceSeq - 1]!.eventHash,
      }),
    ),
  }
}

export function upsertSentinel(input: ClockInput, proposal: Sentinel) {
  canonicalizeWorldJson(proposal)
  const { actorId, sentinelId, version, summary, keywords, queryText, sourceRefs } = structuredClone(proposal)
  if (
    !validText(sentinelId) ||
    !validText(summary) ||
    !validText(queryText) ||
    !Array.isArray(keywords) ||
    !keywords.every(validText) ||
    !Array.isArray(sourceRefs) ||
    !sourceRefs.length
  )
    throw new TypeError('invalid sentinel proposal')
  return inOrder(input, () =>
    commitMindPolicy(input, ({ manifest, events, head }) => {
      if (
        !manifest.characters.some(row => row.characterId === actorId) ||
        manifest.playerBindings.some(row => row.characterId === actorId)
      )
        throw new TypeError('sentinel requires a declared NPC')
      const prior = sentinelPolicies(events).get(actorId)?.rules.get(sentinelId)
      if (prior?.retired || version !== (prior?.version ?? 0) + 1)
        throw new TypeError('retired sentinel or invalid version')
      assertObservationSources(events, input.store.revokedSources(input.address, head.headSeq), actorId, sourceRefs)
      return {
        op: 'upsert_sentinel',
        actorId,
        sentinelId,
        version,
        summary,
        keywords,
        queryText,
        sourceRefs: sourceRefs.map(({ sourceKind, sourceId, sourceSeq, sourceHash }) => ({
          sourceKind,
          sourceId,
          sourceSeq,
          sourceHash,
        })),
      }
    }),
  )
}

export function retireSentinel(input: ClockInput, actorId: CharacterId, sentinelId: string, expectedVersion: number) {
  return inOrder(input, () =>
    commitMindPolicy(input, ({ events, head }) => {
      const prior = sentinelPolicies(events).get(actorId)?.rules.get(sentinelId)
      if (!prior || prior.retired || prior.version !== expectedVersion)
        throw new TypeError('sentinel unavailable or version mismatch')
      return {
        op: 'retire_sentinel',
        actorId,
        sentinelId,
        expectedVersion,
        retiredAtLogicalTime: input.store.logicalTime(input.address, head.headSeq),
      }
    }),
  )
}
