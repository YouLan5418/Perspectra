import {
  ACTIVITY_MANAGEMENT_OPERATIONS,
  MESSAGE_DEFINITION_ID,
  brandId,
  deterministicId,
  hashWorldJson,
  isJsonObject,
  resolutionAuthority,
  type CharacterId,
  type KnownStatusEntry,
  type OutboxDraft,
  type RulebookEvent,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import {
  currentCharacterLifecycle,
  currentLocation,
  worldFactIndex,
  type RulebookRegistry,
} from '@perspectra/core/kernel'
import { requiresSerialSettlement } from './scene-access.ts'
import type { CharacterRuntimeAvailabilityService } from '@perspectra/core/store'
import { mindPolicyEvent } from '../store/world-store.ts'
import type { ActionFootprint } from './action-footprint.ts'
import { admitDecision, type DecisionBudget } from './decision-budget.ts'
import { pendingContacts, rememberContact, type SceneContacts } from './scheduler-round.ts'
import { periodicWindow } from './periodic-window.ts'
import { isCommittedPrefix, withDrafts } from '../store/event-read-scope.ts'
import { activityProgress } from './activity-progress.ts'
import { characterActionEffects } from './character-action-effects.ts'
import { deferredState, type IndependentAction } from './deferred-state.ts'
import { executableHabits, movementActors, type Habit } from './mind-policy.ts'
import { SceneDecisionService } from './scene-decision.ts'
import { commitHabitRound, type ClockInput, type WorldRoundSnapshot } from './world-round-execution.ts'
import { statusOnly, type ExecutionResult } from './execution-facts.ts'

type Plan = {
  period: number
  maxPerCycle: number
  delay: number
  applicable: boolean
  periodicMove?: boolean
  requiresSubjectiveDecision?: boolean
  destination?: string
  interaction?: WorldJsonObject
}

type HabitContext = {
  periodicWindow: typeof periodicWindow
  habits: readonly Habit[]
  now: number
  location: string | undefined
  knownStatus: () => readonly KnownStatusEntry[]
}

type Input = ClockInput & {
  foreground?: SceneContacts & {
    afterSeq: number
    conflicts: Map<CharacterId, readonly number[]>
  }
  footprint?: (habit: Habit, origin: string | undefined) => ActionFootprint | undefined
  budget?: DecisionBudget
  executionResult?: ExecutionResult
  evaluateHabit: (input: HabitContext & { habit: Habit }) => Plan | undefined
  availability: CharacterRuntimeAvailabilityService
  rulebooks: RulebookRegistry
  knownStatus?: (events: readonly RulebookEvent[], actorId: CharacterId) => readonly KnownStatusEntry[]
  // Trusted host bindings only. A proposal cannot declare its own risk or supply arguments.
  lowRiskInteractions?: readonly { bindingId: string; definitionId: string; version: number; entityId: string }[]
  externalOperation?: (id: string) => boolean
}

const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

function interaction(input: Input, request: unknown) {
  if (
    !isJsonObject(request) ||
    Object.keys(request).some(key => !['bindingId', 'definitionId', 'version', 'entityId'].includes(key))
  )
    return
  const grant = input.lowRiskInteractions?.find(
    row =>
      row.bindingId === request.bindingId &&
      row.definitionId === request.definitionId &&
      row.version === request.version &&
      row.entityId === request.entityId,
  )
  if (!grant) return
  const { definitionId: id, version, entityId, bindingId } = grant
  if (
    ACTIVITY_MANAGEMENT_OPERATIONS.has(id) ||
    id.startsWith('activity:') ||
    id === MESSAGE_DEFINITION_ID ||
    (id.startsWith('status:') &&
      (bindingId !== 'status' || version !== 1 || !input.externalOperation || input.externalOperation(id.slice(7)))) ||
    input.externalOperation?.(id)
  )
    return
  return {
    actionType: 'interact',
    parameters: {
      bindingId,
      definitionRef: { id, version },
      targetRef: { kind: 'entity', id: entityId },
      arguments: {},
    },
  } as const
}

function move(locationId: string) {
  return { actionType: 'move', parameters: { locationId } } as const
}

function adjudicate(input: Input, snapshot: WorldRoundSnapshot, owner: string, actorId: CharacterId, plan: Plan) {
  const { manifest, manifestHash, head } = snapshot
  const { address } = input
  const rules = input.rulebooks.resolve(manifest.rulebook.rulebookId, manifest.rulebook.version, owner, address)
  const scene = new SceneDecisionService(input.store, input.availability)
  const roundId = brandId(owner, 'InteractionRoundId')
  const participantId = deterministicId('character-turn', { address, nextSeq: head.headSeq + 1 })
  const authority = resolutionAuthority('agent', 'standard')
  const events: WorldEventDraft[] = []
  const outbox: OutboxDraft[] = []
  const actions: WorldJsonObject[] = []
  let blockedNote: string | undefined
  const trimNote = (text: string) => {
    const clean = text.trim()
    if (!clean) return undefined
    const chars = [...clean]
    return chars.length <= 240 ? clean : chars.slice(0, 239).join('') + '…'
  }
  const locationLabel = (locationId: string) =>
    manifest.locations.find(loc => loc.locationId === locationId)?.name ?? locationId
  function perform(action: ReturnType<typeof move> | ReturnType<typeof interaction>) {
    if (!action) return false
    const history = withDrafts(snapshot.events, events)
    const headSeq = head.headSeq + events.length
    const context = {
      manifest,
      manifestHash,
      events: history,
      characterId: actorId,
      asOfWorldSeq: headSeq,
      resolutionAuthority: authority,
    }
    const offered = rules.affordances(context).some(offer => {
      if (offer.actionType !== action.actionType) return false
      if (action.actionType === 'move')
        return offer.destinations?.some(row => row.locationId === action.parameters.locationId)
      const { bindingId, targetRef, definitionRef } = action.parameters
      return offer.interactions?.some(
        row =>
          row.bindingId === bindingId &&
          isJsonObject(row.targetRef) &&
          row.targetRef.kind === targetRef.kind &&
          row.targetRef.id === targetRef.id &&
          isJsonObject(row.definitionRef) &&
          row.definitionRef.id === definitionRef.id &&
          row.definitionRef.version === definitionRef.version,
      )
    })
    if (!offered) {
      blockedNote = trimNote(
        action.actionType === 'move'
          ? `试图按习惯前往${locationLabel(action.parameters.locationId)}，但当前无法通行。`
          : '试图按习惯执行日常操作，但当前场景条件不满足。',
      )
      return false
    }
    const order = actions.length
    const actionId = owner + ':action:' + order
    const resolution = rules.resolve({ ...context, action, roundId, actionId })
    if (resolution.status !== 'accepted' || resolution.manifestation) {
      // 仅提取行动者本人可读的受阻说明，绝不写入公开观察或泄露隐藏真值。
      const rejectedEventDesc = resolution.events
        .map(row => (row.eventType === 'action.rejected' && isJsonObject(row.data) ? row.data.description : undefined))
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      const feedback = (input.executionResult ?? statusOnly)({
        manifest,
        events: withDrafts(history, resolution.events),
        actorId,
        action,
        status: resolution.status,
        reason: resolution.reason ?? null,
      })
      const detail =
        rejectedEventDesc ??
        (typeof resolution.rejection?.message === 'string' && resolution.rejection.message.trim()
          ? resolution.rejection.message
          : typeof feedback.description === 'string' && feedback.description.trim()
            ? feedback.description
            : undefined)
      blockedNote = trimNote(
        action.actionType === 'move'
          ? detail
            ? `试图按习惯前往${locationLabel(action.parameters.locationId)}，但未能成行：${detail}`
            : `试图按习惯前往${locationLabel(action.parameters.locationId)}，但未能成行。`
          : (detail ?? '试图按习惯执行日常操作，但未能完成。'),
      )
      return false
    }
    if (
      resolution.events.some(row => {
        if (row.eventType === 'external-action.recorded' || requiresSerialSettlement(row.eventType)) return true
        if (row.eventType !== 'entity.transferred') return false
        if (!isJsonObject(row.data) || typeof row.data.entityId !== 'string') return true
        const item = worldFactIndex(history).object(row.data.entityId)
        return !item || item.access !== undefined || item.parent.kind === 'entity'
      })
    )
      return false
    // A trusted binding may only affect the named object, never a second role, speech or an activity.
    if (action.actionType === 'move') {
      if (
        resolution.events.length !== 1 ||
        !resolution.events.every(
          row =>
            row.eventType === 'character.moved' &&
            isJsonObject(row.data) &&
            row.data.characterId === actorId &&
            row.data.toLocationId === action.parameters.locationId,
        )
      )
        return false
    } else if (
      resolution.events.some(row => {
        const data = row.data
        // A local item operation also records a status receipt. No changes or reveals are allowed.
        if (row.eventType === 'status.updated' && isJsonObject(data)) {
          return !(
            isJsonObject(data.source) &&
            data.source.kind === 'operation' &&
            data.source.actorId === actorId &&
            'status:' + String(data.source.operation) === action.parameters.definitionRef.id &&
            Array.isArray(data.changes) &&
            data.changes.length === 0 &&
            Array.isArray(data.reveals) &&
            data.reveals.length === 0 &&
            data.externalQueue === undefined &&
            data.externalCompletion === undefined
          )
        }
        return (
          row.eventType !== 'entity.transferred' ||
          !isJsonObject(data) ||
          data.entityId !== action.parameters.targetRef.id ||
          data.characterId !== actorId ||
          (data.fromHolderId === null && data.fromLocationId !== currentLocation(history, actorId)) ||
          (data.toHolderId === null && data.toLocationId !== currentLocation(history, actorId)) ||
          (data.toHolderId !== null && data.toHolderId !== actorId) ||
          (data.fromHolderId !== null && data.fromHolderId !== actorId)
        )
      })
    )
      return false
    const effects = characterActionEffects({
      scene,
      address,
      manifest,
      history,
      headSeq,
      characterId: actorId,
      roundId,
      actionId,
      participantId,
      action,
      resolution,
      executionResult: input.executionResult,
      order,
    })
    events.push(...effects.events)
    outbox.push(...effects.outbox)
    actions.push({ actionId, action })
    return true
  }
  const completed =
    plan.destination === undefined ? perform(interaction(input, plan.interaction)) : perform(move(plan.destination))
  // Arrival completes the plan even if its optional follow-up is unavailable.
  if (completed && plan.destination !== undefined && plan.interaction) perform(interaction(input, plan.interaction))
  return {
    completed,
    ...(completed || !blockedNote ? {} : { blockedNote }),
    events,
    outbox,
    authority: { source: 'habit', actorId, actions, resolutionAuthority: authority },
  }
}

type ExecutableHabit = ReturnType<typeof executableHabits>[number]

// Only a reference to the active policy is queued. A retry must still pass the
// current trigger, authority and offer checks; withdrawal removes it from view.
function suspension(habit: ExecutableHabit, handles: readonly IndependentAction[]) {
  const pending = habit.suspension
  if (!pending) return
  // A delayed habit resumes with a start/finish receipt instead of habit_result.
  if (pending.waitingFor)
    return handles.some(h => h.id === pending.waitingFor && h.status === 'running') ? pending : undefined
  return handles.some(h => h.habitSeq === habit.sourceSeq && h.seq > pending.seq) ? undefined : pending
}

export function suspendedHabits(input: ClockInput) {
  const { store, address } = input
  const handles = [...deferredState(input).actions.values()]
  return executableHabits(input, store.readEventPrefix(address)).flatMap(habit => {
    const pending = suspension(habit, handles)
    return pending ? [{ sourceSeq: habit.sourceSeq, since: pending.since, status: 'suspended' as const }] : []
  })
}

function eligiblePlan(input: Input, through: number, habit: ExecutableHabit, context: HabitContext) {
  const { progress, sourceSeq } = habit
  const { now } = context
  const plan = input.evaluateHabit({ ...context, habit })
  if (!plan) return
  const { period, maxPerCycle, delay } = plan
  if (!natural(period) || !period || !natural(maxPerCycle) || !maxPerCycle || !natural(delay) || !natural(now + delay))
    return
  const spec = { ...habit.trigger, period }
  const window = periodicWindow(spec, now)
  if (!window) return
  const { cycle } = window
  const applicable = plan.applicable && window.open
  let count = progress?.cycle === cycle ? progress.completed : 0
  if (progress?.cycle === cycle && progress.blocked) return
  const handles = delay
    ? [...deferredState(input, through).actions.values()].filter(row => row.habitSeq === sourceSeq)
    : []
  const running = handles.find(row => row.status === 'running')
  for (const handle of handles) {
    if (handle.finishedAt === undefined || periodicWindow(spec, handle.finishedAt)?.cycle !== cycle) continue
    if (handle.status !== 'completed') return
    count++
  }
  if (count >= maxPerCycle) return
  if (!applicable && !running) return
  return { plan, cycle, applicable, running, handles }
}

// Only movement can take this actor out of the current exchange. A real turn,
// including voluntary silence, consumes the contact but still owns this pass.
function heldMoves(input: Input, candidates: readonly ExecutableHabit[], through: number) {
  const { foreground, store, address } = input
  const held = new Set<CharacterId>()
  if (!foreground) return held
  const actors = movementActors(candidates)
  const { pending, seen, afterSeq } = foreground
  if (!actors.size) {
    pending.clear()
    return held
  }
  const revoked = store.revokedSources(address, through)
  for (const row of store.readEventsRange(address, afterSeq, through, ['action.resolved', 'observation.upsert'])) {
    const data = row.data as WorldJsonObject
    if (row.eventType === 'action.resolved') {
      if (data.sourceRole === 'agent' && data.actionType === 'move' && data.accepted === true)
        held.add(data.actorId as CharacterId)
      continue
    }
    if (data.sceneReaction === false || revoked.has(row.seq) || !isJsonObject(data.value)) continue
    rememberContact(foreground, row.seq, data.value, id => actors.has(id))
  }
  for (const id of pending.keys()) {
    const live = pendingContacts(input, id, pending, actors)
    if (live.length) held.add(id)
    const missed = live.filter(seq => !seen.has(seq))
    if (missed.length) pending.set(id, new Set(missed))
    else pending.delete(id)
  }
  return held
}

export async function settleHabits(input: Input, commit = commitHabitRound) {
  const { store, address } = input
  input.foreground?.conflicts.clear()
  const head = store.head(address)
  const changes = store.readEventsRange(address, 0, head.headSeq, [mindPolicyEvent])
  if (!changes.length) return 0
  const candidates = executableHabits(input, changes)
  const held = heldMoves(input, candidates, head.headSeq)
  const selectedMoves = new Map<CharacterId, number | undefined>()
  const current = store.runtimeGuard(address, input.signal)
  let commits = 0
  let clock: { events: WorldRoundSnapshot['events']; now: number } | undefined
  for (const candidate of candidates) {
    if (!current(head)) throw new Error('branch runtime expired')
    const result = await commit(input, prefix => {
      const habits = executableHabits(input, prefix.events, candidate.actorId)
      const habit = habits.find(row => row.sourceSeq === candidate.sourceSeq && row.version === candidate.version)
      if (!habit) return
      const { actorId, habitId, version, sourceSeq } = habit
      // Share the clock only inside this pass and only for an identical store-issued prefix.
      // Every successful action or logical time advance supplies a new prefix.
      const now = clock?.events === prefix.events ? clock.now : store.logicalTime(address, prefix.head.headSeq)
      if (clock?.events !== prefix.events && isCommittedPrefix(prefix.events)) clock = { events: prefix.events, now }
      const location = currentLocation(prefix.events, actorId)
      const context = {
        periodicWindow,
        habits,
        now,
        location,
        knownStatus: () => input.knownStatus?.(prefix.events, actorId) ?? [],
      }
      const eligible = (row: ExecutableHabit) => eligiblePlan(input, prefix.head.headSeq, row, context)
      const ready = eligible(habit)
      if (!ready) return
      const { plan, cycle, applicable, running, handles } = ready
      const { delay } = plan
      if (applicable && plan.destination !== undefined) {
        if (held.has(actorId)) return
        // Decide once on the ordered pre-move prefix. A pending reservation
        // takes precedence, but insertion order cannot break a tie or add a leg.
        if (!selectedMoves.has(actorId)) {
          const routes = habits.flatMap(row => {
            const peer = row === habit ? ready : eligible(row)
            return peer?.applicable && peer.plan.destination !== undefined
              ? [{ seq: row.sourceSeq, running: peer.running }]
              : []
          })
          const reservations = routes.filter(route => route.running)
          const choices = reservations.length ? reservations : routes
          if (choices.length > 1)
            input.foreground?.conflicts.set(
              actorId,
              choices.map(row => row.seq),
            )
          selectedMoves.set(actorId, choices.length === 1 ? choices[0]!.seq : undefined)
        }
        if (selectedMoves.get(actorId) !== sourceSeq) return
      }
      return (snapshot, owner) => {
        const allowed =
          applicable &&
          currentCharacterLifecycle(snapshot.events, actorId) === 'active' &&
          ![...activityProgress(snapshot.events).values()].some(state => state.game.active)
        if (allowed && running && running.dueAt > now) return
        const pending = suspension(habit, handles)
        if (
          (pending ||
            plan.requiresSubjectiveDecision ||
            input.footprint?.(habit, location)?.requiresSubjectiveDecision) &&
          !admitDecision(input.budget)
        ) {
          if (pending) return
          return {
            events: [],
            outbox: [],
            authority: { source: 'habit', actorId },
            receipt: {
              op: 'habit_suspended',
              actorId,
              habitId,
              since: now,
              ...(running && { waitingFor: running.id }),
            },
          }
        }
        const effects = allowed
          ? adjudicate(input, snapshot, owner, actorId, plan)
          : {
              completed: false,
              blockedNote: undefined,
              events: [],
              outbox: [],
              authority: { source: 'habit', actorId },
            }
        if (delay && !running && effects.completed) {
          const dueAt = now + delay
          const id = deterministicId('habit-handle', { owner, sourceSeq })
          const sources = habit.sourceRefs
          return {
            events: [],
            outbox: [],
            authority: { source: 'habit', actorId },
            receipt: {
              op: 'start',
              id,
              characterId: actorId,
              habitSeq: sourceSeq,
              dueAt,
              sources,
              fingerprint: hashWorldJson('reservation', { dueAt, sources }),
            },
          }
        }
        const { completed, blockedNote, events, outbox, authority } = effects
        return {
          events,
          outbox,
          authority,
          receipt: running
            ? { op: 'finish', id: running.id, outcome: completed ? 'completed' : 'failed', at: now }
            : {
                op: 'habit_result',
                actorId,
                habitId,
                version,
                cycle,
                outcome: completed ? 'completed' : 'blocked',
                ...(!completed && blockedNote ? { note: blockedNote } : {}),
              },
        }
      }
    })
    if (result) commits++
  }
  return commits
}
