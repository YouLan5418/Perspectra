import type { ActivityState, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RulebookEvent } from '@perspectra/core/kernel'
import { foldEvents } from '../store/event-read-scope.ts'

export function activityObject(value: unknown): WorldJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('活动数据必须是对象')
  return value as WorldJsonObject
}

// Only Store-owned, recursively frozen prefixes persist checkpoints. A draft is folded afresh.
const progressAt = foldEvents<ReadonlyMap<string, ActivityState>>((previous, events, start) => {
  let updated: Map<string, ActivityState> | undefined
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    if (event.eventType !== 'activity.updated') continue
    const data = activityObject(event.data),
      key = data.activityKey ?? 'default'
    if (typeof key !== 'string') throw new TypeError('活动标识损坏')
    updated ??= new Map(previous)
    updated.set(key, activityObject(data.state) as ActivityState)
  }
  return updated ?? previous ?? new Map()
})

/** Validate the complete candidate, including any drafts, without exposing a cached map. */
export function activityProgress(events: readonly RulebookEvent[]): Map<string, ActivityState> {
  const progress = new Map(progressAt(events))
  if ([...progress.values()].filter(state => activityObject(state.game).active === true).length > 1)
    throw new TypeError('不能同时运行多个活动')
  return progress
}

export function waitingForLiveChild(state: ActivityState, progress: ReadonlyMap<string, ActivityState>): boolean {
  if (!state.waitingFor) return false
  const child = progress.get(state.waitingFor.key)
  return child?.id === state.waitingFor.id && (child.game.active || child.suspendedTurn !== undefined)
}
