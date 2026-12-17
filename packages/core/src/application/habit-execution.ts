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
import { currentCharacterLifecycle, currentLocation, type RulebookRegistry } from '@perspectra/core/kernel'
import type { CharacterRuntimeAvailabilityService } from '@perspectra/core/store'
import { mindPolicyEvent } from '../store/world-store.ts'
import { withDrafts } from '../store/event-read-scope.ts'
import { activityProgress } from './activity-state.ts'
import { characterActionEffects } from './character-action-effects.ts'
import { deferredState } from './deferred-state.ts'
import { activeHabits, type Habit } from './mind-policy.ts'
import { SceneDecisionService } from './scene-decision.ts'
import { commitHabitRound, type ClockInput, type WorldRoundSnapshot } from './world-round-execution.ts'

type Input = ClockInput & {
  availability: CharacterRuntimeAvailabilityService
  rulebooks: RulebookRegistry
  knownStatus?: (events: readonly RulebookEvent[], actorId: CharacterId) => readonly KnownStatusEntry[]
  // Trusted host bindings only. A proposal cannot declare its own risk or supply arguments.
  lowRiskInteractions?: readonly { bindingId: string; definitionId: string; version: number; entityId: string }[]
  externalOperation?: (id: string) => boolean
}

const only = (row: object, ...keys: string[]) => Object.keys(row).every(key => keys.includes(key))
const natural = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

// Windows use logical checkpoint units, independent of storage tick and wall time.
function windowFor({ trigger }: Habit, now: number) {
  const { period = 1, maxPerCycle = 1, from = 0, until = period, locationId, knownStatus } = trigger
  if (
    !Object.keys(trigger).length ||
    !only(trigger, 'period', 'maxPerCycle', 'from', 'until', 'locationId', 'knownStatus') ||
    !natural(period) ||
    !period ||
    !natural(maxPerCycle) ||
    !maxPerCycle ||
    !natural(from) ||
    !natural(until) ||
    until > period ||
    from >= until ||
    (locationId !== undefined && !text(locationId)) ||
    (knownStatus !== undefined &&
      (!isJsonObject(knownStatus) ||
        !only(knownStatus, 'key', 'value') ||
        !text(knownStatus.key) ||
        knownStatus.value === undefined))
  )
    return
  return {
    period,
    maxPerCycle,
    cycle: Math.floor(now / period),
    open: now % period >= from && now % period < until,
    locationId,
    knownStatus,
  }
}

function triggered(
  input: Input,
  snapshot: WorldRoundSnapshot,
  habit: Habit,
  window: NonNullable<ReturnType<typeof windowFor>>,
) {
  const { actorId } = habit
  const { open, locationId, knownStatus } = window
  if (!open || (locationId !== undefined && locationId !== currentLocation(snapshot.events, actorId))) return false
  return (
    !knownStatus ||
    !!input
      .knownStatus?.(snapshot.events, actorId)
      .some(
        row =>
          row.holderId === actorId &&
          row.key === knownStatus.key &&
          hashWorldJson('status', row.value) === hashWorldJson('status', knownStatus.value!),
      )
  )
}

function interaction(input: Input, template: unknown) {
  if (
    !isJsonObject(template) ||
    template.kind !== 'interact' ||
    !only(template, 'kind', 'bindingId', 'definitionId', 'version', 'entityId', 'delay')
  )
    return
  const grant = input.lowRiskInteractions?.find(
    row =>
      row.bindingId === template.bindingId &&
      row.definitionId === template.definitionId &&
      row.version === template.version &&
      row.entityId === template.entityId,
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

function adjudicate(input: Input, snapshot: WorldRoundSnapshot, owner: string, habit: Habit) {
  const { actorId, actionTemplate: template } = habit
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
    if (!offered) return false
    const order = actions.length
    const actionId = owner + ':action:' + order
    const resolution = rules.resolve({ ...context, action, roundId, actionId })
    if (resolution.status !== 'accepted' || resolution.manifestation) return false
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
            data.externalQueue === undefined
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
      order,
    })
    events.push(...effects.events)
    outbox.push(...effects.outbox)
    actions.push({ actionId, action })
    return true
  }
  let completed = false
  if (template.kind === 'move' && only(template, 'kind', 'locationId', 'delay') && text(template.locationId))
    completed = perform(move(template.locationId))
  else if (
    template.kind === 'avoid_place_fallback' &&
    only(template, 'kind', 'avoidLocationId', 'fallbackLocationId', 'interaction', 'delay') &&
    text(template.avoidLocationId) &&
    text(template.fallbackLocationId) &&
    template.avoidLocationId !== template.fallbackLocationId
  ) {
    completed = perform(move(template.fallbackLocationId))
    // Arrival is the completion, including when the optional follow-up is unavailable.
    if (completed && isJsonObject(template.interaction) && template.interaction.delay === undefined)
      perform(interaction(input, template.interaction))
  } else completed = perform(interaction(input, template))
  return { completed, events, outbox, authority: { source: 'habit', actorId, actions, resolutionAuthority: authority } }
}

export async function settleHabits(input: Input) {
  const { store, address } = input
  const head = store.head(address)
  const changes = store.readEventsRange(address, 0, head.headSeq, [mindPolicyEvent])
  if (!changes.length) return 0
  const candidates = activeHabits(input, changes)
  const current = store.runtimeGuard(address, input.signal)
  let commits = 0
  for (const candidate of candidates) {
    if (!current(head)) throw new Error('branch runtime expired')
    const result = await commitHabitRound(input, (snapshot, owner) => {
      const habits = activeHabits(input, snapshot.events)
      const habit = habits.find(row => row.sourceSeq === candidate.sourceSeq && row.version === candidate.version)
      if (!habit) return
      const { actorId, habitId, version, sourceSeq, actionTemplate, progress } = habit
      const now = store.logicalTime(address, snapshot.head.headSeq)
      const window = windowFor(habit, now)
      if (!window) return
      const { cycle, period, maxPerCycle } = window
      const { delay = 0 } = actionTemplate
      if (!natural(delay) || !natural(now + delay)) return
      let count = progress?.cycle === cycle ? progress.completed : 0
      if (progress?.cycle === cycle && progress.blocked) return
      const handles = delay
        ? [...deferredState(input, snapshot.head.headSeq).actions.values()].filter(row => row.habitSeq === sourceSeq)
        : []
      const running = handles.find(row => row.status === 'running')
      for (const handle of handles) {
        if (handle.finishedAt === undefined || Math.floor(handle.finishedAt / period) !== cycle) continue
        if (handle.status !== 'completed') return
        count++
      }
      if (count >= maxPerCycle) return
      const location = currentLocation(snapshot.events, actorId)
      const matches = (other: Habit) => {
        const w = windowFor(other, now)
        return other.actorId === actorId && w && triggered(input, snapshot, other, w)
      }
      const applicable =
        triggered(input, snapshot, habit, window) &&
        (actionTemplate.kind !== 'avoid_place_fallback' ||
          location === actionTemplate.avoidLocationId ||
          habits.some(
            other =>
              other.actionTemplate.kind === 'move' &&
              other.actionTemplate.locationId === actionTemplate.avoidLocationId &&
              matches(other),
          )) &&
        (actionTemplate.kind !== 'move' ||
          !habits.some(
            other =>
              other.actionTemplate.kind === 'avoid_place_fallback' &&
              other.actionTemplate.avoidLocationId === actionTemplate.locationId &&
              matches(other),
          ))
      if (!applicable && !running) return
      const allowed =
        applicable &&
        currentCharacterLifecycle(snapshot.events, actorId) === 'active' &&
        ![...activityProgress(snapshot.events).values()].some(state => state.game.active)
      if (allowed && running && running.dueAt > now) return
      const effects = allowed
        ? adjudicate(input, snapshot, owner, habit)
        : { completed: false, events: [], outbox: [], authority: { source: 'habit', actorId } }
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
      const { completed, events, outbox, authority } = effects
      return {
        events,
        outbox,
        authority,
        receipt: running
          ? { op: 'finish', id: running.id, outcome: completed ? 'completed' : 'failed', at: now }
          : { op: 'habit_result', actorId, habitId, version, cycle, outcome: completed ? 'completed' : 'blocked' },
      }
    })
    if (result) commits++
  }
  return commits
}
