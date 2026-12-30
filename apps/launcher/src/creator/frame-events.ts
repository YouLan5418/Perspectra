import type { CaseBoundary, CaseEvidence, RunDelivery, RunEvent, RunFrame } from '@perspectra/sdk/debug'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { configObject } from '@perspectra/world-pack/editor-config'
import { distinctName } from './frame-labels.ts'
import { sameStep } from './frame-model.ts'

type Labels = ReadonlyArray<{ id: string; name: string }>
type Places = { characters: Labels; locations: Labels; items: Labels }
const name = (rows: Labels, id: string) => distinctName(rows, id) ?? id
function endpoint(c: Places, holder: unknown, location: unknown) {
  if (typeof holder === 'string' && holder && location === null) return name(c.characters, holder)
  if (typeof location === 'string' && location && holder === null) return name(c.locations, location)
}

// Entity transfers may carry per-run interaction ids. Only the object, actor and
// exact endpoints (including empty slots) are stable enough to use as selectors.
export function routeEvent(
  c: Places,
  event: RunEvent,
): { title: string; text: string; action: string; match: WorldJsonObject } | undefined {
  if (event.detail.availability !== 'captured') return
  const data = configObject(event.detail.value)
  const { characterId, entityId, fromLocationId, toLocationId, fromHolderId, toHolderId } = data
  if (event.eventType === 'character.moved') {
    if (
      !characterId ||
      typeof characterId !== 'string' ||
      !fromLocationId ||
      typeof fromLocationId !== 'string' ||
      !toLocationId ||
      typeof toLocationId !== 'string'
    )
      return
    return {
      title: '角色移动',
      text:
        name(c.characters, characterId) +
        ' · ' +
        name(c.locations, fromLocationId) +
        ' → ' +
        name(c.locations, toLocationId),
      action: '断言移动起点和终点',
      match: { characterId, fromLocationId, toLocationId },
    }
  }
  if (event.eventType === 'entity.transferred' && typeof entityId === 'string' && entityId) {
    const from = endpoint(c, fromHolderId, fromLocationId)
    const to = endpoint(c, toHolderId, toLocationId)
    if (!from || !to) return
    return {
      title: '物品转移',
      text: name(c.items, entityId) + ' · ' + from + ' → ' + to,
      action: '断言物品移交',
      match: {
        entityId,
        fromHolderId: fromHolderId ?? null,
        fromLocationId: fromLocationId ?? null,
        toHolderId: toHolderId ?? null,
        toLocationId: toLocationId ?? null,
      },
    }
  }
}
export function routeCheck(
  events: RunEvent[],
  event: RunEvent,
  match: WorldJsonObject,
  at: CaseBoundary,
): CaseEvidence | undefined {
  if (at.unit !== 'frame') return
  let count = 0
  const { actorId, eventType: type } = event
  for (const row of events) {
    if (row.eventType !== type || (actorId && row.actorId !== actorId)) continue
    if (row.detail.availability !== 'captured') return
    const data = configObject(row.detail.value)
    if (Object.entries(match).every(([key, value]) => Object.hasOwn(data, key) && data[key] === value)) count++
  }
  if (count) return { kind: 'event', type, match, at, count, ...(actorId ? { actorId } : {}) }
}

// Same-step, same-recipient, same-commit evidence only. The public 'received'
// assertion means "up to this boundary", not "delivered for the first time".
export function receiptCheck(
  event: RunEvent,
  frame: RunFrame,
  deliveries: RunDelivery[],
  at: CaseBoundary,
): CaseEvidence | undefined {
  if (at.unit !== 'frame' || event.eventType !== 'observation.upsert' || event.detail.availability !== 'captured')
    return
  const observation = configObject(configObject(event.detail.value).value)
  const actorId = observation.observerId,
    content = configObject(observation.content)
  if (typeof actorId !== 'string' || !actorId) return
  const rows = deliveries.filter(
    d =>
      d.source === 'observation' &&
      d.actorId === actorId &&
      sameStep(frame.step, d.step) &&
      d.asOfWorldSeq <= frame.headSeq,
  )
  if (rows.some(row => row.evidence.availability !== 'captured')) return
  for (const key of ['eventNotice', 'resultDescription']) {
    const text = content[key]
    if (typeof text !== 'string' || !text.trim()) continue
    if (
      rows.some(
        row =>
          row.asOfWorldSeq === frame.headSeq &&
          row.evidence.availability === 'captured' &&
          configObject(row.evidence.value)[key] === text,
      )
    ) {
      return { kind: 'received', source: 'observation', actorId, text, present: true, at }
    }
  }
}
