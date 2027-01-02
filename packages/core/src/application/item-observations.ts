import { hashWorldJson, type CharacterId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { worldFactOverlay, worldJsonObject, type ObjectFact, type RulebookEvent } from '@perspectra/core/kernel'
import { foldEvents } from '../store/event-read-scope.ts'

interface Witness {
  index: number
  observerId: string
  entityId: string
  transfer: WorldJsonObject
  feedbackOnly: boolean
  verifiedTransfer: boolean
  description?: string
}

interface ItemEvidence {
  hasGeometry: boolean
  changes: Map<string, number>
  grants: Map<string, Witness>
  byObserver: Map<string, Map<string, Witness>>
  feedback: Map<string, Map<string, Witness>>
}

// Only immutable store prefixes inherit checkpoints. Copy on the first relevant change so ordinary
// dialogue and ticks do not clone the inventory or rescan past transfers.
const evidence = foldEvents<ItemEvidence>((previous, events, start) => {
  let hasGeometry = previous?.hasGeometry ?? false
  let changes = previous?.changes ?? new Map<string, number>()
  let grants = previous?.grants ?? new Map<string, Witness>()
  for (let index = start; index < events.length; index++) {
    const event = events[index]!
    const data = worldJsonObject(event.data)
    if (!data) continue
    if (
      event.eventType === 'entity.transferred' ||
      event.eventType === 'entity.upsert' ||
      event.eventType === 'entity.created' ||
      event.eventType === 'entity.removed' ||
      event.eventType === 'entity.reparented' ||
      event.eventType === 'entity.access-changed' ||
      event.eventType === 'entity.taken'
    ) {
      hasGeometry ||=
        data.access !== undefined ||
        data.parent !== undefined ||
        data.templateId !== undefined ||
        event.eventType === 'entity.reparented' ||
        event.eventType === 'entity.removed'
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
    if (feedbackOnly || hasGeometry) {
      // 容器世界中只有直接交接的精确副本可作为见证，不能用伪造观察为隐藏子项授权。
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
      verifiedTransfer: feedbackOnly || hasGeometry,
      index,
      observerId: value.observerId,
      entityId: transfer.entityId,
      transfer,
      ...(typeof content.resultDescription === 'string' ? { description: content.resultDescription } : {}),
    })
  }
  if (previous && grants === previous.grants) return { ...previous, changes, hasGeometry }
  const byObserver = new Map<string, Map<string, Witness>>()
  const feedback = new Map<string, Map<string, Witness>>()
  for (const grant of grants.values()) {
    const index = grant.feedbackOnly ? feedback : byObserver
    let rows = index.get(grant.observerId)
    if (!rows) index.set(grant.observerId, (rows = new Map()))
    rows.set(grant.entityId, grant)
  }
  return { changes, grants, byObserver, feedback, hasGeometry }
})

/** Keep authoritative custody changes separate from replaceable, actor-specific evidence. */
export function itemObservations(events: readonly RulebookEvent[], observerId: CharacterId) {
  const { changes, byObserver, feedback, hasGeometry } = evidence(events)
  const observations = byObserver.get(observerId) ?? new Map<string, Witness>()
  return { changes, observations, feedback: feedback.get(observerId), hasGeometry }
}

interface Sighting {
  readonly index: number
  readonly item: ObjectFact
  readonly reachable: boolean
}

// 按观察者和不可变前缀增量回放。只在可能失去视野前保存当时有权看到的内容，
// 不以当前箱内物品清单反推历史，也不把别人的持有见证扩散到子项。
function physicalHistory(actorId: string, includeFlat: boolean) {
  return foldEvents<{ facts: ReturnType<typeof worldFactOverlay>; seen: Map<string, Sighting> }>(
    (previous, events, start) => {
      const facts = previous ? previous.facts.fork() : worldFactOverlay([])
      let seen = previous?.seen ?? new Map<string, Sighting>()
      function remember(item: ObjectFact, index: number) {
        if (!facts.isObjectVisibleTo(actorId, item.entityId, [])) return
        if (seen === previous?.seen) seen = new Map(seen)
        seen.set(item.entityId, { index, item, reachable: facts.isObjectReachableBy(actorId, item.entityId, []) })
        if (item.access?.open || item.access?.transparent)
          for (const child of facts.childrenOf({ kind: 'entity', id: item.entityId })) remember(child, index)
      }
      for (let index = start; index < events.length; index++) {
        const event = events[index]!
        const type = event.eventType
        if (!type.startsWith('entity.') && !type.startsWith('character.')) continue
        const data = worldJsonObject(event.data)
        if (!data) continue
        if ((type === 'character.moved' || type === 'character.upsert') && data.characterId === actorId) {
          const location = facts.location(actorId)
          if (location)
            for (const item of facts.childrenOf({ kind: 'location', id: location }))
              if (includeFlat || item.access || item.templateId) remember(item, index)
        } else if (
          typeof data.entityId === 'string' &&
          (type === 'entity.access-changed' ||
            type === 'entity.reparented' ||
            type === 'entity.removed' ||
            type === 'entity.transferred' ||
            type === 'entity.taken')
        ) {
          const item = facts.object(data.entityId)
          if (
            item &&
            (includeFlat || item.access || item.templateId || type === 'entity.reparented' || type === 'entity.removed')
          )
            remember(item, index)
        }
        facts.step(event)
      }
      return { facts, seen }
    },
  )
}

const histories = new WeakMap<object, Map<string, ReturnType<typeof physicalHistory>>>()

export function physicalSightings(
  manifest: object,
  events: readonly RulebookEvent[],
  actorId: CharacterId,
  includeFlat: boolean,
): ReadonlyMap<string, Sighting> {
  let actors = histories.get(manifest)
  if (!actors) histories.set(manifest, (actors = new Map()))
  let history = actors.get(actorId)
  if (!history) actors.set(actorId, (history = physicalHistory(actorId, includeFlat)))
  return history(events).seen
}
