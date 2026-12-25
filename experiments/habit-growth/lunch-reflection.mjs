// Experimental composition, only for the synthetic town. Uses the existing
// reflection budget, evidence window, version checks, policy log and executor.
import { isDeepStrictEqual } from 'node:util'
import { evaluateHabit, reflectionPolicy } from '@perspectra/providers/mind'
import { reflectionCall } from '../../packages/providers/src/mind/reflection-proposal.ts'
import { settleReflections } from '../../packages/core/src/application/character-reflection.ts'
import { settleHabits } from '../../packages/core/src/application/habit-execution.ts'
import { actor, origin, places, routine } from './town.mjs'
import { activeProject, predictRoute } from './route-evidence.mjs'

function lunchStatus(input, events, id) {
  if (id !== actor) return []
  const now = input.store.logicalTime(input.address, events.at(-1).seq)
  const row = events.findLast(
    r => r.eventType === 'observation.upsert' && r.data.id === 'notice-' + now && r.data.value.observerId === id,
  )
  if (!row || input.store.revokedSources(input.address).has(row.seq)) return []
  const { goal, eventNotice } = row.data.value.content
  if (eventNotice !== routine || (goal && (!activeProject(goal) || goal.now !== now))) return []
  const value = goal ? JSON.stringify([goal.id, goal.batch, goal.metric, goal.until, goal.target ?? null]) : 'usual'
  return [{ holderId: id, key: 'lunch', value }]
}

function guardedPolicy(base, opportunity, candidate, profile) {
  return {
    ...base,
    prepare(input) {
      const prepared = base.prepare(input)
      if (!prepared) return
      const { id, locationId, automaticHabits, knownStatus } = input
      const status = knownStatus.find(s => s.holderId === id && s.key === 'lunch')
      const trigger = status && {
        period: 1,
        from: 0,
        until: 1,
        locationId: origin,
        knownStatus: { key: status.key, value: status.value },
      }
      const fullObservation = seq => {
        const row = input.rows.find(r => r.kind === 'observation' && r.seq === seq)
        return (
          row?.value.observerId === id &&
          prepared.context.evidence.some(e => e.seq === seq && e.excerpt === JSON.stringify(row.value))
        )
      }
      // Never append an old sample to the prompt to compensate for a truncated
      // or spent evidence window. Keep every granted ref in the Core receipt.
      const eligible =
        automaticHabits && id === actor && locationId === origin && trigger && fullObservation(opportunity.noticeSeq)
      const show =
        eligible &&
        candidate?.actorId === id &&
        candidate.origin === locationId &&
        [...candidate.seqs, ...candidate.notices].every(fullObservation)
      const context = {
        ...prepared.context,
        character: profile[0],
        profile: profile[1],
        places,
        ...(eligible && { lunchTrigger: trigger }),
        ...(show && { repeatedMoves: { from: origin, to: candidate.to, observations: candidate.seqs } }),
      }
      const call = reflectionCall(context, automaticHabits)
      call.messages[0].content +=
        ' 一刻是一次午休。这里仅能授权从广场出发的单向移动。lunchTrigger 是此情形可准确表示的完整条件，值 usual 表示每个正常午休，项目值只在所列项目这一批次有效。若你确实愿意在这个范围内自动沿用，使用该完整条件，引用对应的本人移动观察，只提一项。若另有时间限制、仅此一次、还想自己选或没有合适条件，就不提交习惯。即使多次做过同一件事，也完全可以不授权。'
      return {
        ...prepared,
        context,
        call,
        propose(output) {
          const proposal = prepared.propose(output)
          if (!proposal) return
          const [habit] = proposal.habits
          const movement = input.rows.find(r => r.seq === habit?.evidenceSeq)?.value?.content?.movement
          const destination = habit?.actionTemplate.locationId
          const valid =
            eligible &&
            proposal.habits.length === 1 &&
            fullObservation(habit.evidenceSeq) &&
            movement?.characterId === id &&
            movement.fromLocationId === origin &&
            movement.toLocationId === destination &&
            opportunity.options.includes(destination) &&
            isDeepStrictEqual(habit.actionTemplate, { kind: 'move', locationId: destination }) &&
            isDeepStrictEqual({ maxPerCycle: 1, ...habit.trigger }, { maxPerCycle: 1, ...trigger })
          // An unrelated proposal is never converted into consent for the hint.
          return { ...proposal, habits: valid ? [habit] : [] }
        },
      }
    },
  }
}

export async function reflectLunch(
  input,
  opportunity,
  receipts,
  {
    profile,
    send,
    suggest = false,
    automatic = true,
    remaining = 1,
    trigger = true,
    pending = new Map(),
    lastAttempted = new Map(),
  },
) {
  const { noticeSeq: seq } = opportunity
  const rule = { kind: 'world-event', key: 'lunch', actors: 'witnesses' }
  const base = reflectionPolicy({ triggers: trigger ? [rule] : [], maxCallsPerCycle: 1 })
  const candidate = suggest && predictRoute(input, opportunity, receipts).candidate
  const policy = guardedPolicy(base, opportunity, candidate, profile)
  const before = input.store.head(input.address).headSeq
  let calls = 0,
    shown = false,
    proposed = 0,
    failure
  await settleReflections({
    ...input,
    policy,
    pending,
    lastAttempted,
    afterSeq: seq - 1,
    remainingActivations: remaining,
    automaticHabits: automatic,
    occurrences: () => [{ key: 'lunch', seq, witnesses: [{ id: actor, seq }] }],
    knownStatus: (events, id) => lunchStatus(input, events, id),
    control: {
      cycleId: 'town',
      signal: new AbortController().signal,
      observe: () => {},
      activate: async (characterId, fn) => ({ characterId, ...(await fn(new AbortController().signal, () => {})) }),
    },
    async send(id, call, signal, check) {
      check()
      calls++
      shown = !!JSON.parse(call.messages[1].content).repeatedMoves
      try {
        const out = await send(id, call, signal, check)
        proposed = out?.habitProposals?.length ?? 0
        return out
      } catch (error) {
        failure = error
        throw error
      }
    },
  })
  // The engine correctly treats provider failures as no decision. Experiments
  // must also surface them so a failed request cannot be scored as a refusal.
  const changes = input.store
    .readEvents(input.address)
    .slice(before)
    .filter(r => r.eventType === 'character.mind-policy' && r.data.op === 'upsert_habit')
  return { calls, shown, proposed, changes, failure }
}

export function settleLunch(input, extra = {}) {
  const results = input.store
    .readEventsRange(input.address, 0, input.store.head(input.address).headSeq, ['character.mind-policy'])
    .map(row => row.data)
    .filter(row => row.op === 'habit_result' && row.actorId === actor)
  return settleHabits({
    ...input,
    knownStatus: (events, id) => lunchStatus(input, events, id),
    ...extra,
    evaluateHabit(ctx) {
      const { habitId, version, actorId } = ctx.habit
      // Pause only this authorised version after two actual like-for-like
      // failures. An unavailable turn/active activity has no rejection note.
      const [first, second] = results
        .filter(r => r.actorId === actorId && r.habitId === habitId && r.version === version)
        .slice(-2)
      if (
        first?.note &&
        second?.note === first.note &&
        first.cycle !== second.cycle &&
        first.outcome === 'blocked' &&
        second.outcome === 'blocked'
      )
        return
      return evaluateHabit(ctx)
    },
  })
}
