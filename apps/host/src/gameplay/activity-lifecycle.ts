import {
  brandId,
  type ActivityGame,
  type ActivityState,
  type ActivityPointEmission,
  type RulebookEvent,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { ActivityPoint } from '@perspectra/sdk'
import { actionObservations, activityObject, activityProgress } from '@perspectra/core'

const pointEmissions = new WeakMap<WorldEventDraft, readonly ActivityPointEmission[]>()

/** Emissions belong to the draft being adjudicated. Replay reads only the committed effects. */
export function attachActivityPoints(
  draft: WorldEventDraft,
  points?: readonly ActivityPointEmission[],
): WorldEventDraft {
  if (points?.length) pointEmissions.set(draft, points)
  return draft
}

export const activityTransitionPoints = [
  'lifecycle.start',
  'lifecycle.suspend',
  'lifecycle.resume',
  'lifecycle.finish',
  'phase.enter',
  'phase.leave',
]

export function collectActivityPoints(
  events: readonly RulebookEvent[],
  main: readonly WorldEventDraft[],
  cause: ActivityPoint['cause'],
): ActivityPoint[] {
  const updates = main.filter(event => event.eventType === 'activity.updated')
  if (!updates.length) return []
  const progress = activityProgress(events)
  const points: ActivityPoint[] = []
  for (const event of updates) {
    const data = activityObject(event.data)
    const key = String(data.activityKey ?? 'default')
    const state = data.state as ActivityState
    const previous = progress.get(key)
    const before = previous?.id === state.id ? previous : undefined
    progress.set(key, state)
    if (state.game.phase === 'host-aborted') continue
    const context = {
      activityKey: key,
      activityId: state.id,
      revision: state.revision,
      cause,
      fromPhase: before?.game.phase ?? null,
      toPhase: state.game.phase,
      round: state.game.round,
      turn: state.game.turn,
    }
    if (!before && state.game.active) {
      points.push({ ...context, point: 'lifecycle.start' }, { ...context, point: 'phase.enter' })
    } else if (before?.game.active && state.suspendedTurn !== undefined) {
      points.push({ ...context, point: 'lifecycle.suspend' })
    } else if (before?.suspendedTurn !== undefined && state.game.active) {
      points.push({ ...context, point: 'lifecycle.resume' })
    } else if (before?.game.active && !state.game.active) {
      points.push({ ...context, point: 'phase.leave' }, { ...context, point: 'lifecycle.finish' })
    } else if (before?.game.active && state.game.active && before.game.phase !== state.game.phase) {
      points.push({ ...context, point: 'phase.leave' }, { ...context, point: 'phase.enter' })
    }
    for (const point of pointEmissions.get(event) ?? [])
      points.push({ ...context, point: point.id, ...(point.data && { data: point.data }) })
  }
  return points
}

/** A request is live only against the committed state it was offered from, and only for a participant. */
export function checkActivityRequest(
  state: ActivityState | undefined,
  id: unknown,
  revision: unknown,
  actorId: string,
): asserts state is ActivityState {
  if (!state?.game.active || state.id !== id || state.revision !== revision || !state.participants.includes(actorId))
    throw new TypeError('活动请求已失效，请刷新；这次没有执行')
}

export function startedActivity(input: {
  readonly id: string
  readonly participants: string[]
  readonly game: ActivityGame
}): ActivityState {
  return { id: input.id, revision: 1, participants: input.participants, game: input.game }
}

/** Pausing frees the foreground and keeps all progress, including whose turn it was. */
export function suspendedActivity(state: ActivityState): ActivityState {
  return {
    ...state,
    revision: state.revision + 1,
    suspendedTurn: state.game.turn!,
    game: { ...state.game, active: false, turn: null },
  }
}

export function resumedActivity(state: ActivityState): ActivityState {
  if (state.suspendedTurn === undefined) throw new TypeError('只能恢复暂停中的活动')
  const { suspendedTurn, waitingFor: _child, ...saved } = state
  return { ...saved, revision: state.revision + 1, game: { ...state.game, active: true, turn: suspendedTurn } }
}

/** Giving up paused progress keeps what was already committed. */
export function abandonedActivity(state: ActivityState): ActivityState {
  if (state.suspendedTurn === undefined) throw new TypeError('只能放弃暂停中的活动')
  const { suspendedTurn: _turn, waitingFor: _child, ...saved } = state
  return {
    ...saved,
    revision: state.revision + 1,
    game: { ...state.game, active: false, phase: 'host-aborted', turn: null },
  }
}

/** The player's way out. Takes no script input, so no author rule can keep the player inside an activity. */
export function escapedActivity(state: ActivityState): ActivityState {
  return {
    ...state,
    revision: state.revision + 1,
    game: { ...state.game, active: false, phase: 'host-aborted', turn: null },
  }
}

/** Locate the owning update rather than treating the first draft as a control event. */
export function activityUpdateIndex(
  drafts: readonly WorldEventDraft[],
  key: string,
  instanceId: string,
  actionId: string,
) {
  let index = -1
  for (const [i, event] of drafts.entries()) {
    if (event.eventType !== 'activity.updated') continue
    const data = activityObject(event.data)
    if (
      (data.activityKey ?? 'default') !== key ||
      data.actionId !== actionId ||
      activityObject(data.state).id !== instanceId
    )
      continue
    if (index !== -1) throw new TypeError('GAMEPLAY_ACTIVITY_UPDATE_INVALID')
    index = i
  }
  if (index === -1) throw new TypeError('GAMEPLAY_ACTIVITY_UPDATE_INVALID')
  return index
}

export function activityUpdatedEvent(input: {
  readonly key: string
  readonly state: ActivityState
  readonly description: string
  readonly actorId: string
  readonly actionId: string
  readonly operation: string
  readonly operationRef?: { readonly id: string; readonly version: number }
}): WorldEventDraft {
  const { key, state, description, actorId, actionId, operation } = input
  return {
    eventType: 'activity.updated',
    eventVersion: 1,
    data: {
      activityKey: key,
      state,
      description,
      actorId,
      actionId,
      operation,
      ...(input.operationRef ? { operationRef: { ...input.operationRef } } : {}),
    } as unknown as WorldJsonObject,
  }
}

function lifecycle(state: ActivityState, operation: string): string {
  if (operation === 'suspend') return 'suspended'
  if (operation === 'resume') return 'resumed'
  if (operation === 'start') return 'started'
  return state.game.active ? 'updated' : 'ended'
}

/** What a character learns about the activity from a result: never its internal or private state. */
export function activityResultMetadata(state: ActivityState, operation: string): WorldJsonObject {
  return {
    activity: {
      id: state.id,
      revision: state.revision,
      phase: state.game.phase,
      round: state.game.round,
      active: state.game.active,
      lifecycle: lifecycle(state, operation),
    },
  }
}

/** Activity results reach the named participants wherever they are, so this does not consult the scene. */
export function activityOutcomeObservations(input: {
  readonly state: ActivityState
  readonly description: string
  readonly actorId: string
  readonly actionId: string
  readonly observerIds: readonly string[]
  readonly operation: string
}): readonly WorldEventDraft[] {
  const { actionId } = input
  return actionObservations({
    roundId: brandId(actionId, 'InteractionRoundId'),
    actionId,
    actorId: brandId(input.actorId, 'CharacterId'),
    actionType: 'interact',
    status: 'accepted',
    audience: {
      fullContentCharacterIds: input.observerIds.map(id => brandId(id, 'CharacterId')),
      occurrenceOnlyCharacterIds: [],
    },
    shared: {
      resultDescription: input.description,
      resultMetadata: activityResultMetadata(input.state, input.operation),
    },
    playerBindings: [],
    observationId: observerId => `${actionId}:${observerId}`,
  }).events
}

/** A result's private notes: each reaches its one participant, marked as part of the same activity round. */
export function activityNoteObservations(input: {
  readonly state: ActivityState
  readonly notes: Readonly<Record<string, string>>
  readonly actorId: string
  readonly actionId: string
  readonly operation: string
}): readonly WorldEventDraft[] {
  const { actionId } = input
  return Object.entries(input.notes).flatMap(
    ([characterId, note]) =>
      actionObservations({
        roundId: brandId(actionId, 'InteractionRoundId'),
        actionId,
        actorId: brandId(input.actorId, 'CharacterId'),
        actionType: 'interact',
        status: 'accepted',
        audience: { fullContentCharacterIds: [brandId(characterId, 'CharacterId')], occurrenceOnlyCharacterIds: [] },
        shared: { resultDescription: note, resultMetadata: activityResultMetadata(input.state, input.operation) },
        playerBindings: [],
        observationId: observerId => `${actionId}:note:${observerId}`,
      }).events,
  )
}

/** Something that happened around those present. No actor: nobody here did it, and it reads as what they noticed. */
export function sceneEventObservations(input: {
  readonly actionId: string
  readonly observerIds: readonly string[]
  readonly text: string
}): readonly WorldEventDraft[] {
  return input.observerIds.map(observerId => ({
    eventType: 'observation.upsert',
    eventVersion: 1,
    data: {
      id: `${input.actionId}:scene:${observerId}`,
      value: { observerId, actionId: input.actionId, content: { status: 'accepted', eventNotice: input.text } },
    },
  }))
}
