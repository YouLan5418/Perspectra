import type { CharacterId, WorldJsonObject } from '@perspectra/sdk/contracts'
import { worldFactIndex, type CompiledWorldManifest, type RulebookEvent } from '@perspectra/core/kernel'
import { itemObservations } from './item-observations.ts'

/** A conservative scene view, never a global inventory or an inference from dialogue. */
export function characterVisibleItems(
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  actorId: CharacterId,
  observerIds: readonly CharacterId[],
): WorldJsonObject {
  const facts = worldFactIndex(events)
  facts.assertValid()
  const { changes, observations } = itemObservations(events, actorId)
  const current: WorldJsonObject[] = [],
    lastObserved: WorldJsonObject[] = []
  for (const entity of manifest.entities) {
    const state = facts.object(entity.entityId)
    const lastChange = changes.get(entity.entityId) ?? -1
    const observed = observations.get(entity.entityId)
    const witnessedHolderId =
      observed && observed.index > lastChange && typeof observed.transfer.toHolderId === 'string'
        ? observed.transfer.toHolderId
        : null
    if (state && facts.isObjectVisibleTo(actorId, entity.entityId, observerIds, { witnessedHolderId })) {
      current.push({
        entityId: state.entityId,
        ...(entity.name === undefined ? {} : { name: entity.name }),
        holderId: state.holderId,
        locationId: state.locationId,
        kind: state.kind,
      })
    } else if (observed !== undefined) {
      lastObserved.push({
        entityId: entity.entityId,
        ...(entity.name === undefined ? {} : { name: entity.name }),
        holderId: observed.transfer.toHolderId ?? null,
        locationId: observed.transfer.toLocationId ?? null,
        ...(observed.description === undefined ? {} : { lastObservedDescription: observed.description }),
        note: '这是你上次观察到的交互结果；目前不能确认该物品的归属或位置。',
      })
    }
  }
  return { current, lastObserved }
}
