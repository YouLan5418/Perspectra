import type { CharacterId, WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  currentEntityState,
  currentLocation,
  type CompiledWorldManifest,
  type RulebookEvent,
} from '@perspectra/core/kernel'
import { itemObservations } from './item-observations.ts'

/** A conservative scene view, never a global inventory or an inference from dialogue. */
export function characterVisibleItems(
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  actorId: CharacterId,
  observerIds: readonly CharacterId[],
): WorldJsonObject {
  const locationId = currentLocation(events, actorId)
  const { changes, observations } = itemObservations(events, actorId)
  const current: WorldJsonObject[] = [],
    lastObserved: WorldJsonObject[] = []
  for (const entity of manifest.entities) {
    const state = currentEntityState(events, entity.entityId)
    const lastChange = changes.get(entity.entityId) ?? -1
    const observed = observations.get(entity.entityId)
    const ownOrGround =
      state !== undefined &&
      (state.holderId === actorId ||
        (locationId !== undefined && state.holderId === null && state.locationId === locationId))
    const witnessedHolder =
      state?.holderId != null &&
      observed !== undefined &&
      observed.index > lastChange &&
      observed.transfer.toHolderId === state.holderId &&
      observerIds.includes(state.holderId as CharacterId) &&
      locationId !== undefined &&
      currentLocation(events, state.holderId) === locationId
    if (state !== undefined && (ownOrGround || witnessedHolder)) {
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
