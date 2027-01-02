import { compareWorldText, type CharacterId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  MAX_CONTEXT_VISIBLE_ITEMS,
  worldFactIndex,
  type CompiledWorldManifest,
  type ObjectFact,
  type RulebookEvent,
} from '@perspectra/core/kernel'
import { itemObservations, physicalSightings } from './item-observations.ts'

type ItemRow = WorldJsonObject & { readonly entityId: string }

function physicalRow(item: ObjectFact, name: string | undefined, reachable: boolean): ItemRow {
  const { entityId, holderId, locationId, kind, parent, access } = item
  return {
    entityId,
    ...(name === undefined ? {} : { name }),
    holderId,
    locationId,
    kind,
    ...(access || parent.kind === 'entity'
      ? { parent: { ...parent }, ...(access && { access: { ...access } }), reachable }
      : {}),
  }
}

/** 先授权再排序和截断。失权项仅从历史快照读取，不能通过隐藏变更更新外观或归属。 */
export function characterVisibleItems(
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  actorId: CharacterId,
  observerIds: readonly CharacterId[],
): WorldJsonObject {
  const facts = worldFactIndex(events)
  const objects = facts.objects()
  const { changes, observations, hasGeometry } = itemObservations(events, actorId)
  const declarations = new Map(manifest.entities.map((row, index) => [row.entityId, { name: row.name, index }]))
  const visible = new Set<string>()
  const current: ItemRow[] = [],
    lastObserved: ItemRow[] = []
  let bounded =
    manifest.entityTemplates !== undefined || manifest.entities.some(row => row.access || row.parent || row.templateId)
  const sightings = hasGeometry || bounded ? physicalSightings(manifest, events, actorId, bounded) : undefined
  for (const state of objects) {
    const { entityId } = state
    const declared = declarations.get(entityId)
    // 旧世界可按清单限定静态子集；动态实例无需静态占位。
    if (!declared && !state.templateId && !state.access && state.parent.kind !== 'entity') continue
    const observed = observations.get(entityId)
    const witnessedHolderId =
      observed && observed.index > (changes.get(entityId) ?? -1) && typeof observed.transfer.toHolderId === 'string'
        ? observed.transfer.toHolderId
        : null
    if (!facts.isObjectVisibleTo(actorId, entityId, observerIds, { witnessedHolderId })) continue
    visible.add(entityId)
    bounded ||= state.templateId !== undefined || state.access !== undefined || state.parent.kind === 'entity'
    current.push(
      physicalRow(state, state.name ?? declared?.name, facts.isObjectReachableBy(actorId, entityId, observerIds)),
    )
  }

  for (const entityId of new Set([...observations.keys(), ...(sightings?.keys() ?? [])])) {
    if (visible.has(entityId)) continue
    const observed = observations.get(entityId)
    const sighting = sightings?.get(entityId)
    const declared = declarations.get(entityId)
    if (sighting && (!observed || sighting.index > observed.index)) {
      lastObserved.push({
        ...physicalRow(sighting.item, sighting.item.name ?? declared?.name, sighting.reachable),
        note: '这是你上次看到的物品，目前不能确认其状态或位置。',
      })
    } else if (observed && (declared || observed.verifiedTransfer || sighting)) {
      lastObserved.push({
        entityId,
        ...(declared?.name === undefined ? {} : { name: declared.name }),
        holderId: observed.transfer.toHolderId ?? null,
        locationId: observed.transfer.toLocationId ?? null,
        ...(observed.description === undefined ? {} : { lastObservedDescription: observed.description }),
        note: '这是你上次观察到的交互结果；目前不能确认该物品的归属或位置。',
      })
    }
  }
  const order = (a: ItemRow, b: ItemRow) =>
    bounded
      ? compareWorldText(a.entityId, b.entityId)
      : (declarations.get(a.entityId)?.index ?? 0) - (declarations.get(b.entityId)?.index ?? 0)
  current.sort(order)
  lastObserved.sort(order)
  if (!bounded) return { current, lastObserved }
  const truncatedCount = Math.max(0, current.length - MAX_CONTEXT_VISIBLE_ITEMS)
  return {
    current: current.slice(0, MAX_CONTEXT_VISIBLE_ITEMS),
    lastObserved: lastObserved.slice(0, MAX_CONTEXT_VISIBLE_ITEMS),
    ...(truncatedCount && { truncatedCount }),
  }
}
