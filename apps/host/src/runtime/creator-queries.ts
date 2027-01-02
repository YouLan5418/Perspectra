// The creator's read-only queries over one world instance. Nothing here reaches a character or the player.
import { inspectMind } from '@perspectra/core'
import { brandId, type StoredWorldEvent, type WorldAddress, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { currentCharacterLifecycle, worldFactIndex, currentLocation, currentSceneStates } from '@perspectra/core/kernel'
import type { MemoryInstance, SchedulerResult, ExecutionCycleResult } from '@perspectra/sdk'
import type { RequestInspector } from '@perspectra/providers/chat'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { resolve } from 'node:path'
import {
  creatorHistory,
  creatorHistoryQuery,
  inspectedEntityState,
  type CreatorHistoryQuery,
} from './creator-history.ts'
import {
  creatorInspectionQuery,
  type CreatorInspectionQuery,
  type CreatorInspectionSnapshot,
} from './creator-inspection.ts'
import type { CreatorRecords } from './creator-records.ts'
import type { StatusTruth } from '@perspectra/sdk/contracts'
import type { RulebookEvent } from '@perspectra/core/kernel'

/** What the queries read of the world instance, taken fresh for each query. */
export interface CreatorQueryHost {
  readonly closing: boolean
  readonly busy: boolean
  readonly paused: boolean
  readonly names: ReadonlyMap<string, string>
  readonly locationNames: ReadonlyMap<string, string>
  readonly dataDirectory: string
  readonly address: WorldAddress
  readonly worldVersion: string
  readonly title: string
  readonly packHash: string
  readonly storyParentNodeId: string | null
  readonly activationCycle: SchedulerResult | undefined
  readonly executionResult?: ExecutionCycleResult | undefined
  readonly inspector: RequestInspector
  readonly decisions: ReadonlyMap<string, import('./creator-inspection.ts').DecisionMetrics>
  readonly records: CreatorRecords
  readonly hasGameplayStatus: (pluginId: string, key: string) => boolean
  runtimeCapabilities(
    activities: readonly WorldJsonObject[],
  ): NonNullable<CreatorInspectionSnapshot['runtimeCapabilities']>
  pluginDebugViews(): readonly import('../plugin-views.ts').PluginDebugView[]
  operationProjection(id: string): ReturnType<typeof import('./creator-operations.ts').inspectOperations>
  gameplayOperations(): CreatorInspectionSnapshot['gameplayOperations']
  statusOperations(): CreatorInspectionSnapshot['statusOperations']
  statusTruth(events: readonly RulebookEvent[]): StatusTruth | undefined
  activityStates(events: readonly RulebookEvent[]): readonly WorldJsonObject[]
  /** Why the last round did or did not bring an event; creator only. */
  pacing(): WorldJsonObject | null
  pacingDiagnostics(): CreatorInspectionSnapshot['pacingDiagnostics']
  worldEvents(through: number): CreatorInspectionSnapshot['worldEvents']
  readonly memory: MemoryInstance | undefined
  readonly memoryIsCore: boolean
}

function committedExternalActionIds(events: readonly StoredWorldEvent[]): Set<string> {
  const ids = new Set<string>()
  for (const event of events) {
    const data = event.data as WorldJsonObject
    if (event.eventType === 'external-action.recorded' && typeof data.actionId === 'string') {
      ids.add(data.actionId)
      continue
    }
    if (event.eventType === 'status.updated') {
      const queue = data.externalQueue as WorldJsonObject | undefined
      if (queue?.kind === 'host.queued-external-action/v1' && typeof queue.actionId === 'string')
        ids.add(queue.actionId)
      const completion = data.externalCompletion as WorldJsonObject | undefined
      if (completion?.kind === 'host.completed-external-action/v1' && typeof completion.actionId === 'string')
        ids.add(completion.actionId)
    }
  }
  return ids
}

export function pendingExternalActions(
  store: WorldStore,
  address: WorldAddress,
  committedEvents?: readonly StoredWorldEvent[],
) {
  if (!store.hasUnsettledExternalActions(address)) return []
  const committedIds = committedEvents ? committedExternalActionIds(committedEvents) : undefined
  return store
    .externalActions(address)
    .filter(
      row =>
        (row.dispatch !== 'terminal' || row.settlement === 'pending' || row.settlement === 'failed') &&
        (committedIds === undefined || (row.dispatch !== 'intent' && committedIds.has(row.actionId))),
    )
    .map(({ actionId, actorId, operation, capability, dispatch, settlement, attempt, conflictResources }) => ({
      actionId,
      actorId,
      operation,
      capability,
      dispatch,
      settlement,
      attempt,
      ...(conflictResources && { conflictResources: [...conflictResources] }),
    }))
}

export function creatorHistorySnapshot(host: CreatorQueryHost, input: CreatorHistoryQuery = {}) {
  if (host.closing) throw new TypeError('运行实例已关闭')
  const query = creatorHistoryQuery(input as Record<string, unknown>)
  if (query.characterId !== undefined && !host.names.has(query.characterId)) throw new TypeError('未知角色')
  const store = new WorldStore(resolve(host.dataDirectory, 'world.sqlite'))
  try {
    if (
      query.entityId !== undefined &&
      !store
        .readEvents(host.address)
        .some(
          event =>
            (event.eventType === 'entity.upsert' || event.eventType === 'entity.created') &&
            (event.data as WorldJsonObject).entityId === query.entityId,
        )
    )
      throw new TypeError('未知物品')
    return {
      ...creatorHistory(store, host.address, host.worldVersion, query, host.hasGameplayStatus),
      scope: structuredClone(host.records.scope),
    }
  } finally {
    store.close()
  }
}

export function creatorInspectionSnapshot(
  host: CreatorQueryHost,
  input: CreatorInspectionQuery = {},
): CreatorInspectionSnapshot {
  if (host.closing) throw new TypeError('运行实例已关闭')
  const query = creatorInspectionQuery(input as Record<string, unknown>)
  if (query.characterId !== undefined && !host.names.has(query.characterId)) throw new TypeError('未知角色')
  const store = new WorldStore(resolve(host.dataDirectory, 'world.sqlite'))
  try {
    const head = store.head(host.address),
      events = store.readEvents(host.address, head.headSeq)
    if ((query.afterSeq ?? 0) > head.headSeq) throw new TypeError('查询游标超过当前世界时刻')
    const scenes = currentSceneStates(events),
      limit = query.limit ?? 50
    const characters = [...host.names].map(([id, name]) => {
      const locationId = currentLocation(events, id) ?? null
      return {
        id,
        name,
        locationId,
        locationName: locationId === null ? null : (host.locationNames.get(locationId) ?? locationId),
        sceneIds: scenes
          .filter(scene => scene.lifecycle !== 'closed' && scene.participantIds.includes(id))
          .map(scene => scene.sceneId),
        lifecycle: currentCharacterLifecycle(events, id) ?? 'unknown',
        lastMovementSeq:
          events.findLast(
            event => event.eventType === 'character.moved' && (event.data as WorldJsonObject).characterId === id,
          )?.seq ?? null,
        processing: {
          transport: host.inspector.status(id),
          lastActivation:
            host.executionResult?.activations.findLast(activation => activation.characterId === id) ??
            host.activationCycle?.activations.findLast(activation => activation.characterId === id)?.result ??
            null,
        },
      }
    })
    const facts = worldFactIndex(events)
    const lastChange = new Map<string, number>()
    for (const event of events) {
      if (!event.eventType.startsWith('entity.')) continue
      const id = (event.data as WorldJsonObject).entityId
      if (typeof id === 'string') lastChange.set(id, event.seq)
    }
    const entities = facts.objects().map(({ entityId: id, name }) => {
      const state = inspectedEntityState(facts, id)!
      const custody = facts.effectiveCustody(id)
      return {
        id,
        name: name ?? id,
        state,
        holderMeaning: 'custody' as const,
        effectiveLocationId: custody?.locationId ?? null,
        locationBasis: !custody?.locationId
          ? ('unknown' as const)
          : custody.depth
            ? ('container' as const)
            : custody.holderId
              ? ('holder' as const)
              : ('entity' as const),
        lastChangeSeq: Math.max(
          lastChange.get(id)!,
          ...(custody?.ancestorEntityIds ?? []).map(key => lastChange.get(key)!),
        ),
      }
    })
    const selectedEvents =
      query.afterSeq === undefined
        ? events.slice(-limit)
        : events.filter(event => event.seq > query.afterSeq!).slice(0, limit)
    const nextAfterSeq = selectedEvents.at(-1)?.seq ?? query.afterSeq ?? head.headSeq
    // The creator sees true status values; players and roles only ever get their own known values.
    const truth = host.statusTruth(events)
    const activities = [...host.activityStates(events)]
    const result: CreatorInspectionSnapshot = {
      capturedAt: new Date().toISOString(),
      address: host.address,
      worldVersion: host.worldVersion,
      title: host.title,
      headSeq: head.headSeq,
      tick: head.tick,
      packHash: host.packHash,
      storyParentNodeId: host.storyParentNodeId,
      busy: host.busy,
      paused: host.paused,
      captureEnabled: host.inspector.enabled,
      characters,
      entities,
      pendingExternalActions: pendingExternalActions(store, host.address, events),
      gameplayOperations: host.gameplayOperations(),
      statusOperations: host.statusOperations(),
      statusTruth: truth ? { public: truth.public, characters: truth.characters } : null,
      activities,
      runtimeCapabilities: host.runtimeCapabilities(activities),
      pluginDebugViews: [...host.pluginDebugViews()],
      pacing: host.pacing(),
      pacingDiagnostics: host.pacingDiagnostics(),
      worldEvents: host.worldEvents(head.headSeq),
      events: { items: selectedEvents, nextAfterSeq, hasMore: nextAfterSeq < head.headSeq },
      limitations: [
        'holderId 表示保管或携带，不证明法律所有权。',
        '物品随保管者的位置是推导值，不表示精确物理位置。',
        '事件中的 observation.upsert 记录实际信息接收者；对白的 addresseeIds 不等于全部观察者。',
        '调用状态是传输证据，lastActivation 是最近已完成周期结果；未采集或正在调度时不推测角色意图。',
        ...(truth ? ['状态为事件日志中的当前真实值；玩家和角色只看到各自上次确认的值。'] : []),
      ],
    }
    if (query.characterId !== undefined) {
      const id = query.characterId
      const archive = host.memory?.inspect?.(id, query.memoryOffset ?? 0, limit)
      result.character = {
        id,
        mind: {
          ...inspectMind({ store, address: host.address }, events, brandId(id, 'CharacterId')),
          decision: structuredClone(host.decisions.get(id) ?? null),
        },
        currentView: new CharacterViewBuilder(store).rebuildAt(host.address, brandId(id, 'CharacterId'), head.headSeq),
        latestRequest: host.inspector.latest(id),
        operationProjection: host.operationProjection(id),
        contextNotice:
          'currentView 是当前授权视图；latestRequest 是启用采集后该角色最近一次实际请求，时刻可能早于当前世界。每角色保留最近一次，超出总容量会淘汰。',
        memory: {
          mode: host.memoryIsCore ? 'core' : 'none',
          // The shape an implementation reports; the creator page only displays it.
          archivePrefix: (archive?.archivePrefix ?? null) as number | null,
          sections: (archive?.sections ?? {}) as never,
          maintenance: (archive?.maintenance ?? null) as WorldJsonObject | null,
          notice: host.memoryIsCore
            ? '已安装档案分页，不触发整理或召回。本次实际召回见 latestRequest.contextParts 的 memories。'
            : '当前没有长期记忆档案；授权经历见 currentView。',
        },
      }
    }
    return structuredClone(result)
  } finally {
    store.close()
  }
}
