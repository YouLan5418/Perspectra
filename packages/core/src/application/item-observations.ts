import type { CharacterId, WorldJsonObject } from '@perspectra/sdk/contracts'
import { worldJsonObject, type RulebookEvent } from '@perspectra/core/kernel'
import { foldEvents } from '../store/event-read-scope.ts'

interface Witness {
  index: number
  observerId: string
  entityId: string
  transfer: WorldJsonObject
  description?: string
}

interface ItemEvidence {
  changes: Map<string, number>
  grants: Map<string, Witness>
  byObserver: Map<string, Map<string, Witness>>
}

// Only immutable store prefixes inherit checkpoints. Copy on the first relevant change so ordinary
// dialogue and ticks do not clone the inventory or rescan past transfers.
const evidence = foldEvents<ItemEvidence>((previous, events, start) => {
  let changes = previous?.changes ?? new Map<string, number>()
  let grants = previous?.grants ?? new Map<string, Witness>()
  for (let index = start; index < events.length; index++) {
    const event = events[index]!
    const data = worldJsonObject(event.data)
    if (!data) continue
    if (
      event.eventType === 'entity.transferred' ||
      event.eventType === 'entity.upsert' ||
      event.eventType === 'entity.taken'
    ) {
      if (typeof data.entityId === 'string') {
        if (changes === previous?.changes) changes = new Map(changes)
        changes.set(data.entityId, index)
      }
      continue
    }
    if (
      (event.eventType !== 'observation.upsert' && event.eventType !== 'observation.remove') ||
      typeof data.id !== 'string'
    )
      continue
    // Replacement under an existing id also revokes it if the new recipient or content differs.
    if (grants.has(data.id)) {
      if (grants === previous?.grants) grants = new Map(grants)
      grants.delete(data.id)
    }
    if (event.eventType === 'observation.remove' || data.value === undefined) continue
    const value = worldJsonObject(data.value)
    if (typeof value?.observerId !== 'string' || value.content === undefined) continue
    const content = worldJsonObject(value.content)
    if (content?.status !== 'accepted' || content.interaction === undefined) continue
    const transfer = worldJsonObject(content.interaction)
    if (!transfer || typeof transfer.entityId !== 'string' || !('toHolderId' in transfer)) continue
    if (grants === previous?.grants) grants = new Map(grants)
    grants.set(data.id, {
      index,
      observerId: value.observerId,
      entityId: transfer.entityId,
      transfer,
      ...(typeof content.resultDescription === 'string' ? { description: content.resultDescription } : {}),
    })
  }
  if (previous && grants === previous.grants) return { changes, grants, byObserver: previous.byObserver }
  const byObserver = new Map<string, Map<string, Witness>>()
  for (const grant of grants.values()) {
    let rows = byObserver.get(grant.observerId)
    if (!rows) byObserver.set(grant.observerId, (rows = new Map()))
    rows.set(grant.entityId, grant)
  }
  return { changes, grants, byObserver }
})

/** Keep authoritative custody changes separate from replaceable, actor-specific evidence. */
export function itemObservations(events: readonly RulebookEvent[], observerId: CharacterId) {
  const { changes, byObserver } = evidence(events)
  const observations = byObserver.get(observerId) ?? new Map<string, Witness>()
  return { changes, observations }
}
