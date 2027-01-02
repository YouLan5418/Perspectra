import { isJsonObject, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { RulebookResolution } from '@perspectra/core/kernel'
import type { SceneAccess } from './logical-order.ts'

export function requiresSerialSettlement(eventType: string) {
  return (
    eventType === 'entity.created' ||
    eventType === 'entity.reparented' ||
    eventType === 'entity.access-changed' ||
    eventType === 'entity.removed' ||
    eventType === 'component.updated'
  )
}

/** Bound to a single local turn, never inferred from model-generated text. */
export function sceneAccess(
  turn: object,
  actorId: string,
  location: string | null | undefined,
  observers: readonly string[],
  context: WorldJsonObject,
  localItem: (bindingId: string, definitionId: string) => boolean,
) {
  if (!location || context.activity !== undefined || !Array.isArray(context.affordances)) return
  const people = new Set([actorId, ...observers])
  const items = new Set<string>()
  const containerItems = new Set<string>()
  const current = isJsonObject(context.items) && context.items.current
  if (!Array.isArray(current)) return
  for (const item of current) {
    if (!isJsonObject(item) || typeof item.entityId !== 'string') return
    items.add(item.entityId)
    if (item.access !== undefined || (isJsonObject(item.parent) && item.parent.kind === 'entity'))
      containerItems.add(item.entityId)
  }
  const destinations = new Set<string>()
  const offered: { bindingId: string; target: string; id: string; version: number }[] = []
  const localRecipients = (ids: unknown) =>
    Array.isArray(ids) && ids.every(id => typeof id === 'string' && people.has(id))
  let canSpeak = false
  for (const offer of context.affordances) {
    if (!isJsonObject(offer)) return
    if (offer.actionType === 'speak') {
      canSpeak = true
      continue
    }
    // An earlier actor can become a witness before a later proposal. While the
    // actor is undecided, cover every destination the current rules allow.
    if (offer.actionType === 'move') {
      if (!Array.isArray(offer.destinations)) return
      for (const destination of offer.destinations) {
        if (!isJsonObject(destination) || typeof destination.locationId !== 'string') return
        destinations.add('place:' + destination.locationId)
      }
      continue
    }
    if (offer.actionType !== 'interact' || !Array.isArray(offer.interactions)) return
    for (const choice of offer.interactions) {
      if (!isJsonObject(choice)) return
      const { targetRef: target, definitionRef: definition, bindingId } = choice
      if (!isJsonObject(target) || target.kind !== 'entity' || typeof target.id !== 'string' || !items.has(target.id))
        return
      if (!isJsonObject(definition) || typeof definition.id !== 'string' || typeof definition.version !== 'number')
        return
      if (typeof bindingId !== 'string' || !localItem(bindingId, definition.id)) return
      offered.push({ bindingId, target: target.id, id: definition.id, version: definition.version })
    }
  }
  const access: SceneAccess = {
    turn,
    resources: new Set([
      'place:' + location,
      ...[...people].map(id => 'person:' + id),
      ...[...items].map(id => 'item:' + id),
    ]),
  }
  return {
    thinking: destinations.size ? { turn, resources: new Set([...access.resources, ...destinations]) } : access,
    access,
    permits(action: { actionType: string; parameters: WorldJsonValue }) {
      if (!isJsonObject(action.parameters)) return false
      if (action.actionType === 'speak') return canSpeak && localRecipients(action.parameters.addresseeIds)
      if (action.actionType !== 'interact') return false
      const { targetRef, definitionRef, bindingId } = action.parameters
      if (!isJsonObject(targetRef) || !isJsonObject(definitionRef) || targetRef.kind !== 'entity') return false
      return offered.some(
        choice =>
          bindingId === choice.bindingId &&
          choice.target === targetRef.id &&
          choice.id === definitionRef.id &&
          choice.version === definitionRef.version,
      )
    },
    // Author rules may append more effects than the operation name suggests. Check
    // the actual resolution before allowing a single, non-external write to pass.
    contains(result: RulebookResolution) {
      if (result.observationScope?.recipientIds?.some(id => !people.has(id))) return false
      if (result.affectedCharacterIds?.some(id => !people.has(id))) return false
      if (result.status !== 'accepted' || result.manifestation || result.interactionTrace || !result.events.length)
        return false
      return result.events.every(({ eventType, data }) => {
        if (requiresSerialSettlement(eventType) || !isJsonObject(data)) return false
        switch (eventType) {
          case 'character.speak':
            return canSpeak && data.characterId === actorId && localRecipients(data.addresseeIds)
          case 'external-action.recorded':
            return false
          case 'status.updated':
            return (
              isJsonObject(data.source) &&
              data.source.kind === 'operation' &&
              data.source.actorId === actorId &&
              data.externalQueue === undefined &&
              data.externalCompletion === undefined &&
              Array.isArray(data.changes) &&
              !data.changes.length &&
              Array.isArray(data.reveals) &&
              !data.reveals.length
            )
          case 'entity.transferred':
            return (
              data.characterId === actorId &&
              typeof data.entityId === 'string' &&
              items.has(data.entityId) &&
              !containerItems.has(data.entityId) &&
              (data.toHolderId === null
                ? data.toLocationId === location
                : typeof data.toHolderId === 'string' && people.has(data.toHolderId))
            )
          default:
            return false
        }
      })
    },
  }
}
