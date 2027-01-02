import { jsonKeysAt, jsonObjectAt, jsonTextAt, type WorldEventDraft } from '@perspectra/sdk/contracts'

const dispatchFields = ['actionId', 'branchId', 'actorId', 'operation', 'capability', 'version', 'method']

/** 运行时记账事件不写入 v10 冻结清单，避免改变既有世界的清单和创世哈希。 */
export function isRuntimeEvent({ eventType, eventVersion, data }: WorldEventDraft): boolean {
  if (eventType !== 'external-action.recorded' && eventType !== 'player-turn.recorded') return false
  if (eventVersion !== 1) throw new TypeError(`unsupported ${eventType} version`)
  const row = jsonObjectAt(data, eventType)
  if (eventType === 'player-turn.recorded') {
    jsonKeysAt(row, eventType, ['round'], { optional: ['pause', 'cycleId'] })
    if (
      typeof row.round !== 'number' ||
      !Number.isSafeInteger(row.round) ||
      row.round < 0 ||
      (row.pause !== undefined && row.pause !== true)
    )
      throw new TypeError('invalid player-turn.recorded')
    if (row.cycleId !== undefined) jsonTextAt(row.cycleId, 'player-turn.recorded.cycleId')
  } else {
    jsonKeysAt(row, eventType, ['kind', ...dispatchFields], { optional: ['activityId', 'allowWake'] })
    if (
      (row.kind !== 'queued' && row.kind !== 'completed') ||
      (row.allowWake !== undefined && typeof row.allowWake !== 'boolean')
    )
      throw new TypeError('invalid external-action.recorded')
    for (const key of dispatchFields) jsonTextAt(row[key], `${eventType}.${key}`)
    if (row.activityId !== undefined) jsonTextAt(row.activityId, 'external-action.recorded.activityId')
  }
  return true
}
