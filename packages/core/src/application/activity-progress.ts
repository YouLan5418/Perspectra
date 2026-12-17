import type { ActivityState, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RulebookEvent } from '@perspectra/core/kernel'

export function activityObject(value: unknown): WorldJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('活动数据必须是对象')
  return value as WorldJsonObject
}

/** Latest committed progress for each script; paused activities do not occupy the foreground. */
export function activityProgress(events: readonly RulebookEvent[]): Map<string, ActivityState> {
  const progress = new Map<string, ActivityState>()
  for (const event of events)
    if (event.eventType === 'activity.updated') {
      const data = activityObject(event.data),
        key = data.activityKey ?? 'default'
      if (typeof key !== 'string') throw new TypeError('活动标识损坏')
      progress.set(key, activityObject(data.state) as ActivityState)
    }
  if ([...progress.values()].filter(state => activityObject(state.game).active === true).length > 1)
    throw new TypeError('不能同时运行多个活动')
  return progress
}

export function waitingForLiveChild(state: ActivityState, progress: ReadonlyMap<string, ActivityState>): boolean {
  if (!state.waitingFor) return false
  const child = progress.get(state.waitingFor.key)
  return child?.id === state.waitingFor.id && (child.game.active || child.suspendedTurn !== undefined)
}
