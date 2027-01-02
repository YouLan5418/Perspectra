import { hashWorldJson, type WorldEventDraft } from '@perspectra/sdk/contracts'
import {
  MAX_CREATED_ENTITIES_PER_ACTION,
  worldFactIndex,
  worldFactOverlay,
  type CompiledWorldManifest,
  type ObjectFact,
  type RulebookEvent,
} from '@perspectra/core/kernel'
import { isRuntimeEvent } from '../store/runtime-events.ts'

export function deterministicEntityId(input: {
  readonly actionId: string
  readonly ordinal: number
  readonly sourceModuleId?: string
}): string {
  return `entity:${hashWorldJson('v2-dynamic-entity-id/v1', input).slice(7, 23)}`
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(what + '必须是对象')
  return value as Record<string, unknown>
}
function exact(value: Record<string, unknown>, required: string[], optional: string[] = []): void {
  const keys = Object.keys(value)
  if (required.some(k => !Object.hasOwn(value, k)) || keys.some(k => !required.includes(k) && !optional.includes(k)))
    throw new TypeError('状态定义字段不合法：' + keys.join(','))
}
/**
 * The item transfer the actor's own interaction made, if any. A transfer an author rule's result carries, such as
 * loot an activity drops from a hidden store, is stamped with the action's own id as its interactionId: it belongs
 * to that rule, not to her hands, and reporting it as her interaction would tell witnesses she moved the item, and
 * from where.
 */
export function actorTransfer<E extends { readonly eventType: string; readonly data?: unknown }>(
  actionId: string,
  events: readonly E[],
): E | undefined {
  return events.find(
    event =>
      (event.eventType === 'entity.transferred' || event.eventType === 'entity.reparented') &&
      (event.data as { interactionId?: unknown } | undefined)?.interactionId !== actionId,
  )
}
function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) throw new TypeError(what + '无效')
  return value
}

/** Reach uses committed custody and the actor's authoritative scene. */
export function itemIsReachable(
  events: readonly RulebookEvent[],
  actorId: string,
  entityId: string,
  present: readonly string[],
): boolean {
  return worldFactIndex(events).isObjectReachableBy(actorId, entityId, present)
}

export interface PhysicalWriteAuthority {
  readonly containers?: ReadonlySet<string>
  readonly createTemplates?: ReadonlySet<string>
  readonly removeEntities?: ReadonlySet<string>
  readonly removeTemplates?: ReadonlySet<string>
}

/** The physical facts a candidate may state, checked in order against the prefix it would extend. A contradicting
 * custody event in the log would make every later fold of that entity throw, so it must never get there. */
export function assertPhysicalEffects(input: {
  readonly manifest: Pick<CompiledWorldManifest, 'characters' | 'locations' | 'entities' | 'entityTemplates'>
  readonly events: readonly RulebookEvent[]
  readonly drafts: readonly WorldEventDraft[]
  readonly writeAuthority?: PhysicalWriteAuthority
  /** The bound actor of an immediate round; only they can walk. Omitted for a rule layer's own proposal. */
  readonly actorId?: string | undefined
  /** Others the caller lets this round move, such as the participants an activity result sends home. */
  readonly allowedMovers?: readonly string[] | undefined
}): void {
  const facts = worldFactOverlay(input.events)
  const authority = input.writeAuthority
  let created = 0
  const character = (id: unknown): void => {
    if (!input.manifest.characters.some(row => row.characterId === id))
      throw new TypeError('physical effect names an undeclared character: ' + String(id))
  }
  const location = (id: unknown): void => {
    if (!input.manifest.locations.some(row => row.locationId === id))
      throw new TypeError('physical effect names an undeclared location: ' + String(id))
  }
  const custody = (entityId: string, why: string): TypeError =>
    new TypeError(`effect on ${entityId} contradicts committed custody: ${why}`)
  const validateParent = ({ parent }: ObjectFact) => {
    // 容器存在性、深度和容量由候选索引在修改父指针前统一检查。
    if (parent.kind === 'character') character(parent.id)
    if (parent.kind === 'location') location(parent.id)
  }
  const componentTarget = (entry: unknown) => {
    const target = object(object(entry, '组件记录').target, '组件目标')
    if (target.kind === 'location') location(target.id)
    else if (target.kind !== 'entity' || typeof target.id !== 'string' || !facts.object(target.id))
      throw new TypeError('component target is not a live entity')
  }
  for (const draft of input.drafts) {
    const data = (draft.data ?? {}) as Record<string, unknown>
    const entityId = String(data.entityId)
    if (draft.eventType === 'character.moved') {
      character(data.characterId)
      location(data.toLocationId)
      if (
        input.actorId !== undefined &&
        data.characterId !== input.actorId &&
        !input.allowedMovers?.includes(String(data.characterId))
      )
        throw new TypeError('an immediate round moves only its bound player')
      if ((facts.location(String(data.characterId)) ?? null) !== data.fromLocationId)
        throw new TypeError('character.moved does not start from the current location')
    } else if (draft.eventType === 'entity.transferred' || draft.eventType === 'entity.taken') {
      const before = facts.object(entityId)
      if (before === undefined) throw custody(entityId, 'it does not exist')
      character(data.characterId)
      if (typeof data.toHolderId === 'string') character(data.toHolderId)
      if (typeof data.toLocationId === 'string') location(data.toLocationId)
      try {
        facts.step(draft)
      } catch {
        throw custody(entityId, `it is at ${before.holderId ?? before.locationId}`)
      }
      continue
    } else if (draft.eventType === 'component.updated') {
      isRuntimeEvent(draft)
      for (const change of data.changes as unknown[]) componentTarget(change)
      for (const reveal of data.reveals as unknown[]) {
        componentTarget(reveal)
        character(object(reveal, '组件揭示').observerId)
      }
      continue
    } else if (
      draft.eventType === 'entity.created' ||
      draft.eventType === 'entity.reparented' ||
      draft.eventType === 'entity.access-changed' ||
      draft.eventType === 'entity.removed'
    ) {
      isRuntimeEvent(draft)
      if (data.characterId !== undefined) character(data.characterId)
      if (draft.eventType === 'entity.created') {
        if (++created > MAX_CREATED_ENTITIES_PER_ACTION)
          throw new TypeError('entity creation limit per action exceeded')
        const template = input.manifest.entityTemplates?.find(row => row.templateId === data.templateId)
        if (!template) throw new TypeError('undeclared entity template')
        if (authority && !authority.createTemplates?.has(template.templateId))
          throw new TypeError('missing create template authority')
      } else {
        const before = facts.object(entityId)
        if (!before) throw custody(entityId, 'it does not exist')
        if (
          authority &&
          draft.eventType === 'entity.access-changed' &&
          !authority.containers?.has(entityId) &&
          !(before.templateId && authority.containers?.has(before.templateId))
        )
          throw new TypeError('missing container authority')
        if (
          authority &&
          draft.eventType === 'entity.removed' &&
          !authority.removeEntities?.has(entityId) &&
          !(before.templateId && authority.removeTemplates?.has(before.templateId))
        )
          throw new TypeError('missing remove authority')
      }
      facts.step(draft)
      if (draft.eventType === 'entity.created' || draft.eventType === 'entity.reparented')
        validateParent(facts.object(entityId)!)
      continue
    } else if (draft.eventType === 'entity.upsert') {
      const before = facts.object(entityId)
      if (before === undefined && !input.manifest.entities.some(row => row.entityId === entityId))
        throw custody(entityId, 'it is not declared')
      facts.step(draft)
      validateParent(facts.object(entityId)!)
      continue
    }
    facts.step(draft)
  }
}

// 只在该批变化中推进候选前缀，全部校验成功后才把草稿返回给调用方。
function itemBatch(events: readonly RulebookEvent[]) {
  const facts = worldFactOverlay(events)
  const drafts: WorldEventDraft[] = []
  const append = (draft: WorldEventDraft) => {
    facts.step(draft)
    drafts.push(draft)
  }
  return { facts, drafts, append }
}

/** Validate all requested item effects before returning any facts to commit. */
export function adjudicateItemChanges(input: {
  readonly events: readonly RulebookEvent[]
  readonly actorId: string
  readonly interactionId: string
  readonly sceneIds: readonly string[]
  readonly entityIds: readonly string[]
  readonly value: unknown
}): WorldEventDraft[] {
  const { events, actorId, interactionId, sceneIds, entityIds, value } = input
  if (!Array.isArray(value) || value.length > 8) throw new TypeError('物品变化必须是至多 8 项的列表')
  const { facts, drafts, append } = itemBatch(events)
  let moved = false
  for (const entry of value) {
    const change = object(entry, '物品变化')
    exact(change, ['entityId'], ['kind', 'to'])
    const entityId = text(change.entityId, '物品')
    if (!entityIds.includes(entityId)) throw new TypeError('物品不存在：' + entityId)
    if (!facts.isObjectReachableBy(actorId, entityId, sceneIds))
      throw new TypeError('物品不在行动者够得着的地方：' + entityId)
    const before = facts.object(entityId)!
    if (Object.hasOwn(change, 'kind')) append(kindDraft(entityId, before, change.kind))
    if (Object.hasOwn(change, 'to')) {
      if (moved) throw new TypeError('一次结果至多移动一件物品')
      moved = true
      const to = object(change.to, '物品去向')
      let destination: { holderId: string | null; locationId: string | null }
      if (Object.hasOwn(to, 'holderId')) {
        exact(to, ['holderId'])
        if (typeof to.holderId !== 'string' || !sceneIds.includes(to.holderId))
          throw new TypeError('物品只能交给行动者或同场角色')
        destination = { holderId: to.holderId, locationId: null }
      } else {
        exact(to, ['locationId'])
        if (to.locationId !== facts.location(actorId)) throw new TypeError('物品只能放在行动者所在的位置')
        destination = { holderId: null, locationId: to.locationId as string }
      }
      append(transferDraft(entityId, before, destination, actorId, interactionId))
    }
  }
  return drafts
}

/** Item results of an author's rule, such as the loot an activity drops: any existing item to any declared character
 * or location, with no reach check and several moves, at most 16 changes. Custody is still checked, in order. */
export function ruledItemChanges(input: {
  readonly manifest: Pick<CompiledWorldManifest, 'characters' | 'locations'>
  readonly events: readonly RulebookEvent[]
  readonly actorId: string
  readonly interactionId: string
  readonly value: unknown
}): WorldEventDraft[] {
  const { manifest, events, actorId, interactionId, value } = input
  if (!Array.isArray(value) || value.length > 16) throw new TypeError('物品变化必须是至多 16 项的列表')
  const { facts, drafts, append } = itemBatch(events)
  for (const entry of value) {
    const change = object(entry, '物品变化')
    exact(change, ['entityId'], ['kind', 'to'])
    const entityId = text(change.entityId, '物品')
    const before = facts.object(entityId)
    if (before === undefined) throw new TypeError('物品不存在：' + entityId)
    if (Object.hasOwn(change, 'kind')) append(kindDraft(entityId, before, change.kind))
    if (!Object.hasOwn(change, 'to')) continue
    const to = object(change.to, '物品去向')
    let destination: { holderId: string | null; locationId: string | null }
    if (Object.hasOwn(to, 'holderId')) {
      exact(to, ['holderId'])
      if (!manifest.characters.some(row => row.characterId === to.holderId))
        throw new TypeError('物品去向不是声明过的角色：' + String(to.holderId))
      destination = { holderId: to.holderId as string, locationId: null }
    } else {
      exact(to, ['locationId'])
      if (!manifest.locations.some(row => row.locationId === to.locationId))
        throw new TypeError('物品去向不是声明过的地点：' + String(to.locationId))
      destination = { holderId: null, locationId: to.locationId as string }
    }
    append(transferDraft(entityId, before, destination, actorId, interactionId))
  }
  return drafts
}

type Custody = { readonly holderId: string | null; readonly locationId: string | null }

function kindDraft(entityId: string, before: ObjectFact, kind: unknown): WorldEventDraft {
  if (typeof kind !== 'string' || kind.trim() === '' || kind.length > 500)
    throw new TypeError('物品外观必须是 1–500 字')
  return {
    eventType: 'entity.upsert',
    eventVersion: 1,
    data:
      before.parent.kind === 'entity'
        ? { entityId, parent: { ...before.parent }, kind }
        : before.holderId === null
          ? { entityId, locationId: before.locationId, kind }
          : { entityId, locationId: null, holderId: before.holderId, kind },
  }
}

function transferDraft(
  entityId: string,
  before: ObjectFact,
  destination: Custody,
  actorId: string,
  interactionId: string,
): WorldEventDraft {
  if (destination.holderId === before.holderId && destination.locationId === before.locationId)
    throw new TypeError('物品已经在那里：' + entityId)
  if (before.parent.kind === 'entity') {
    const toParent =
      destination.holderId === null
        ? { kind: 'location', id: destination.locationId }
        : { kind: 'character', id: destination.holderId }
    return {
      eventType: 'entity.reparented',
      eventVersion: 1,
      data: {
        entityId,
        characterId: actorId,
        interactionId,
        fromParent: { ...before.parent },
        toParent,
      },
    }
  }
  return {
    eventType: 'entity.transferred',
    eventVersion: 1,
    data: {
      entityId,
      characterId: actorId,
      interactionId,
      fromHolderId: before.holderId,
      fromLocationId: before.locationId,
      toHolderId: destination.holderId,
      toLocationId: destination.locationId,
    },
  }
}
