import type { TurnQuery, TurnQueryResult } from '@perspectra/core'
import { currentSceneDecisionStates, sceneObserverIds, worldFactIndex } from '@perspectra/core/kernel'
import type { WorldStore } from '@perspectra/core/store'
import {
  isJsonObject,
  type CharacterId,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'

interface ComponentRequest {
  readonly history: readonly StoredWorldEvent[]
  readonly actorId: CharacterId
  readonly targetKind: 'entity' | 'location'
  readonly targetId: string
}

export interface WorldQueryOptions {
  readonly readKnownComponents?: (request: ComponentRequest) => readonly WorldJsonObject[]
}

// 只折叠发给本人的确认快照。后续未揭示的变化不能更新或抹去上次确认的值。
function knownComponents({ history, actorId, targetKind, targetId }: ComponentRequest) {
  const known = new Map<string, WorldJsonValue>()
  for (const { eventType, data } of history) {
    if (eventType !== 'component.updated' || !isJsonObject(data) || !Array.isArray(data.reveals)) continue
    const reveals: readonly WorldJsonValue[] = data.reveals
    for (const row of reveals) {
      if (!isJsonObject(row) || row.observerId !== actorId || !isJsonObject(row.target)) continue
      if (
        row.target.kind === targetKind &&
        row.target.id === targetId &&
        typeof row.key === 'string' &&
        row.value !== undefined
      )
        known.set(row.key, row.value)
    }
  }
  return Array.from(known, ([key, value]) => ({ key, value }))
}

const idSchema = { type: 'string', minLength: 1, maxLength: 120 }
const miss = (): TurnQueryResult => ({ value: { items: [] }, sourceRefs: [] })

export const worldQueryDeclarations = {
  inspect_container: {
    description: '展开当前可见且打开或透明的容器，只查看直接子项，不打开容器或拿取物品。',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['entityId'],
      properties: { entityId: idSchema, limit: { type: 'integer', minimum: 1, maximum: 32, default: 16 } },
    },
  },
  inspect_target: {
    description: '查看当前可见物品或所在地点的已知属性，只返回你已确认的值。',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['targetKind', 'targetId'],
      properties: { targetKind: { type: 'string', enum: ['entity', 'location'] }, targetId: idSchema },
    },
  },
} as const

export function createCharacterWorldQueries(
  store: WorldStore,
  address: WorldAddress,
  options: WorldQueryOptions = {},
): ReadonlyMap<string, TurnQuery> {
  function view({ signal, actorId, branchId, asOfWorldSeq }: Parameters<TurnQuery['read']>[0]) {
    signal.throwIfAborted()
    if (branchId !== address.branchId) throw new Error('physical query branch mismatch')
    const history = store.readEventPrefix(address, asOfWorldSeq)
    const facts = worldFactIndex(history)
    const scene = currentSceneDecisionStates(history).find(
      row => row.lifecycle === 'active' && row.participantIds.includes(actorId),
    )
    const observers = scene ? sceneObserverIds(history, scene) : []
    const visible = (id: string) => facts.isObjectVisibleTo(actorId, id, observers)
    return { history, facts, observers, visible }
  }

  const container: TurnQuery = {
    ...worldQueryDeclarations.inspect_container,
    trust: 'core-physical',
    async read(input) {
      const { facts, observers, visible } = view(input)
      const { entityId, limit = 16 } = input.args
      if (typeof entityId !== 'string' || !visible(entityId)) return miss()
      const access = facts.object(entityId)?.access
      if (!access || !(access.open || access.transparent)) return miss()
      const maximum = typeof limit === 'number' && Number.isInteger(limit) ? Math.max(1, Math.min(32, limit)) : 16
      const items: WorldJsonObject[] = []
      for (const child of facts.objects()) {
        if (child.parent.kind !== 'entity' || child.parent.id !== entityId || !visible(child.entityId)) continue
        items.push({
          entityId: child.entityId,
          kind: child.kind,
          ...(child.access && { access: { ...child.access } }),
        })
        if (items.length === maximum) break
      }
      const reachable = access.open && facts.isObjectReachableBy(input.actorId, entityId, observers)
      return {
        value: {
          items,
          open: access.open,
          transparent: access.transparent,
          reachable,
          ...(!access.open && { note: '容器透明但未打开，目前可见不可直接取用' }),
        },
        sourceRefs: [],
        physicalProof: {
          kind: 'visible-container',
          targetKind: 'entity',
          targetId: entityId,
          asOfWorldSeq: input.asOfWorldSeq,
        },
      }
    },
  }
  const target: TurnQuery = {
    ...worldQueryDeclarations.inspect_target,
    trust: 'core-physical',
    async read(input) {
      const { history, facts, visible } = view(input)
      const {
        actorId,
        asOfWorldSeq,
        args: { targetKind, targetId },
      } = input
      if (typeof targetId !== 'string' || (targetKind !== 'entity' && targetKind !== 'location')) return miss()
      if (targetKind === 'entity' ? !visible(targetId) : targetId !== facts.location(actorId)) return miss()
      const items = (options.readKnownComponents ?? knownComponents)({ history, actorId, targetKind, targetId })
      if (!items.length) return miss()
      return {
        value: { items },
        sourceRefs: [],
        physicalProof: { kind: 'known-component', targetKind, targetId, asOfWorldSeq },
      }
    },
  }
  return new Map([
    ['inspect_container', container],
    ['inspect_target', target],
  ])
}
