import type { CharacterId, WorldJsonObject } from '@perspectra/sdk/contracts'
import { worldJsonObject, type RulebookEvent } from '@perspectra/core/kernel'

interface Witness {
  index: number
  entityId: string
  transfer: WorldJsonObject
  description?: string
}

/** Keep authoritative custody changes separate from replaceable, actor-specific evidence. */
export function itemObservations(events: readonly RulebookEvent[], observerId: CharacterId) {
  const changes = new Map<string, number>()
  const grants = new Map<string, Witness>()
  for (const [index, event] of events.entries()) {
    const data = worldJsonObject(event.data)
    if (!data) continue
    if (
      event.eventType === 'entity.transferred' ||
      event.eventType === 'entity.upsert' ||
      event.eventType === 'entity.taken'
    ) {
      if (typeof data.entityId === 'string') changes.set(data.entityId, index)
      continue
    }
    if (
      (event.eventType !== 'observation.upsert' && event.eventType !== 'observation.remove') ||
      typeof data.id !== 'string'
    )
      continue
    // Replacement under an existing id also revokes it if the new recipient or content differs.
    grants.delete(data.id)
    if (event.eventType === 'observation.remove' || data.value === undefined) continue
    const value = worldJsonObject(data.value)
    if (value?.observerId !== observerId || value.content === undefined) continue
    const content = worldJsonObject(value.content)
    if (content?.status !== 'accepted' || content.interaction === undefined) continue
    const transfer = worldJsonObject(content.interaction)
    if (!transfer || typeof transfer.entityId !== 'string' || !('toHolderId' in transfer)) continue
    grants.set(data.id, {
      index,
      entityId: transfer.entityId,
      transfer,
      ...(typeof content.resultDescription === 'string' ? { description: content.resultDescription } : {}),
    })
  }
  const observations = new Map<string, Witness>()
  for (const grant of grants.values()) observations.set(grant.entityId, grant)
  return { changes, observations }
}
