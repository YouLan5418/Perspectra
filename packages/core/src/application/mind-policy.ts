import {
  canonicalizeWorldJson,
  isJsonObject,
  type CharacterId,
  type ContextSourceRef,
  type StoredWorldEvent,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { foldEvents } from '../store/event-read-scope.ts'
import { mindPolicyEvent } from '../store/world-store.ts'
import { assertObservationSources } from './deferred-work.ts'
import { inOrder, type BranchInput } from './logical-order.ts'
import { commitMindPolicy, type ClockInput } from './world-round-execution.ts'

type Habit = {
  readonly actorId: CharacterId
  readonly habitId: string
  readonly version: number
  readonly summary: string
  readonly trigger: WorldJsonObject
  readonly actionTemplate: WorldJsonObject
  readonly sourceRefs: readonly ContextSourceRef[]
}
export type MindPolicyChange =
  | (Habit & { readonly op: 'upsert_habit' })
  | {
      readonly op: 'retire_habit'
      readonly actorId: CharacterId
      readonly habitId: string
      readonly expectedVersion?: number
      readonly reason?: string
      readonly retiredAtLogicalTime: number
    }

// Keep the latest version even after revocation. A retired id is a permanent tombstone.
type Policy = { status: 'active' | 'retired'; version: number; summary: string; seq: number }
const policies = foldEvents<Map<CharacterId, Map<string, Policy>>, StoredWorldEvent>((previous, events, start) => {
  const actors = new Map(previous)
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    if (event.eventType !== mindPolicyEvent) continue
    const change = event.data as MindPolicyChange
    const { actorId, habitId } = change
    let habits = actors.get(actorId)
    if (!habits || habits === previous?.get(actorId)) {
      habits = new Map(habits)
      actors.set(actorId, habits)
    }
    if (change.op === 'upsert_habit') {
      habits.set(habitId, { status: 'active', version: change.version, summary: change.summary, seq: event.seq })
    } else {
      const prior = habits.get(habitId)!
      habits.set(habitId, { ...prior, status: 'retired', version: prior.version + 1, seq: event.seq })
    }
  }
  return actors
})

export function mindContext(
  { store, address }: BranchInput,
  events: readonly StoredWorldEvent[],
  actorId: CharacterId,
) {
  const habits = policies(events).get(actorId)
  if (!habits) return {}
  const revoked = store.revokedSources(address, events.at(-1)!.seq)
  const activeHabits = [...habits].flatMap(([habitId, { status, version, summary, seq }]) =>
    status === 'active' && !revoked.has(seq) ? [{ habitId, version, summary }] : [],
  )
  return activeHabits.length ? { mindPolicies: { activeHabits } } : {}
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.isWellFormed() && [...value].length <= 240
}

export async function upsertHabit(input: ClockInput, proposal: Habit) {
  canonicalizeWorldJson(proposal)
  const { actorId, habitId, version, summary, trigger, actionTemplate, sourceRefs } = structuredClone(proposal)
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
    commitMindPolicy(input, ({ manifest, events, head }) => {
      if (
        !manifest.characters.some(row => row.characterId === actorId) ||
        manifest.playerBindings.some(row => row.characterId === actorId)
      )
        throw new TypeError('habit requires a declared NPC')
      const prior = policies(events).get(actorId)?.get(habitId)
      if (prior?.status === 'retired' || version !== (prior?.version ?? 0) + 1)
        throw new TypeError('retired habit or invalid habit version')
      assertObservationSources(events, input.store.revokedSources(input.address, head.headSeq), actorId, sourceRefs)
      return {
        op: 'upsert_habit',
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
