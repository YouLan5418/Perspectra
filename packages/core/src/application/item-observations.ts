import { hashWorldJson, type CharacterId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { worldJsonObject, type RulebookEvent } from '@perspectra/core/kernel'
import { foldEvents } from '../store/event-read-scope.ts'

interface Witness {
  index: number
  observerId: string
  entityId: string
  transfer: WorldJsonObject
  feedbackOnly: boolean
  description?: string
}

interface ItemEvidence {
  changes: Map<string, number>
  grants: Map<string, Witness>
  byObserver: Map<string, Map<string, Witness>>
  feedback: Map<string, Map<string, Witness>>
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
    if (
      !content ||
      (content.status !== undefined && content.status !== 'accepted') ||
      content.interaction === undefined
    )
      continue
    const transfer = worldJsonObject(content.interaction)
    if (!transfer || typeof transfer.entityId !== 'string' || !('toHolderId' in transfer)) continue
    const feedbackOnly = content.status === undefined
    if (feedbackOnly) {
      // Older observers recorded the witnessed transfer without the result
      // envelope. Only an exact copy of the latest fact is valid evidence.
      const changed = changes.get(transfer.entityId)
      const fact = changed === undefined ? undefined : events[changed]
      if (
        fact?.eventType !== 'entity.transferred' ||
        hashWorldJson('transfer', fact.data) !== hashWorldJson('transfer', transfer)
      )
        continue
    }
    if (grants === previous?.grants) grants = new Map(grants)
    grants.set(data.id, {
      feedbackOnly,
      index,
      observerId: value.observerId,
      entityId: transfer.entityId,
      transfer,
      ...(typeof content.resultDescription === 'string' ? { description: content.resultDescription } : {}),
    })
  }
  if (previous && grants === previous.grants) return { ...previous, changes }
  const byObserver = new Map<string, Map<string, Witness>>()
  const feedback = new Map<string, Map<string, Witness>>()
  for (const grant of grants.values()) {
    const index = grant.feedbackOnly ? feedback : byObserver
    let rows = index.get(grant.observerId)
    if (!rows) index.set(grant.observerId, (rows = new Map()))
    rows.set(grant.entityId, grant)
  }
  return { changes, grants, byObserver, feedback }
})

/** Keep authoritative custody changes separate from replaceable, actor-specific evidence. */
export function itemObservations(events: readonly RulebookEvent[], observerId: CharacterId) {
  const { changes, byObserver, feedback } = evidence(events)
  const observations = byObserver.get(observerId) ?? new Map<string, Witness>()
  return { changes, observations, feedback: feedback.get(observerId) }
}
