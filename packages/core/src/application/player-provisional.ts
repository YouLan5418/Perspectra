import {
  failWorld,
  hasExactKeys,
  hashWorldJson,
  resolutionAuthority,
  type ActionRequest,
  type WorldAddress,
  type WorldHash,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { worldJsonObject, type RulebookEvent, type RulebookResolution } from '@perspectra/core/kernel'

export function bindPlayerProvisional(
  address: WorldAddress,
  baseHeadSeq: number,
  baseHeadHash: WorldHash | 'genesis',
  action: ActionRequest,
  resolution: RulebookResolution,
) {
  const authority = resolutionAuthority('player', 'manual_player_immediate')
  const scope = resolution.observationScope ?? { scope: 'scene_public' as const }
  const value = {
    version: 'player-provisional-resolution/v1',
    address,
    baseHeadSeq,
    baseHeadHash,
    action,
    resolutionAuthority: authority,
    status: resolution.status,
    reason: resolution.reason ?? null,
    ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
    events: resolution.events.map((event, draftOrdinal) => ({
      actionId: action.actionId,
      draftOrdinal,
      event,
      contentHash: hashWorldJson('player-provisional-event/v1', { actionId: action.actionId, draftOrdinal, event }),
    })),
    observationScope: scope,
    // The frozen path's own trace travels with the provisional binding, so the hash below covers the
    // definition set and role bindings the proposal was resolved against and not only its outcome.
    ...(resolution.interactionTrace === undefined ? {} : { interaction: resolution.interactionTrace }),
    ruleTraceHash: hashWorldJson('player-provisional-rule-trace/v1', {
      action,
      resolutionAuthority: authority,
      status: resolution.status,
      reason: resolution.reason ?? null,
      ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
      events: resolution.events,
      observationScope: scope,
      ...(resolution.interactionTrace === undefined ? {} : { interaction: resolution.interactionTrace }),
    }),
  }
  // Detach the frozen authority from all mutable Resolver and Provider object references.
  const binding = JSON.parse(JSON.stringify(value)) as typeof value
  return { binding, hash: hashWorldJson('player-provisional-resolution/v1', binding) }
}

export type PlayerProvisional = ReturnType<typeof bindPlayerProvisional>
export interface ProvisionalReactionInput {
  readonly provisional: PlayerProvisional
  readonly visibility: 'full' | 'occurrence_only' | 'none'
  readonly steps?: readonly ProvisionalReactionInput[]
}

export function provisionalInputHash(input: ProvisionalReactionInput): WorldHash {
  return input.steps === undefined
    ? input.provisional.hash
    : hashWorldJson(
        'player-provisional-group/v1',
        input.steps.map(step => step.provisional.hash),
      )
}

export function provisionalInputEvents(input: ProvisionalReactionInput): readonly RulebookEvent[] {
  return input.steps === undefined
    ? input.visibility === 'full'
      ? input.provisional.binding.events.map(value => value.event)
      : []
    : input.steps.flatMap(provisionalInputEvents)
}

export function verifyPlayerProvisional(
  provisional: PlayerProvisional,
  action: ActionRequest,
  resolution: RulebookResolution,
): void {
  const { address, baseHeadSeq, baseHeadHash } = provisional.binding
  const final = bindPlayerProvisional(address, baseHeadSeq, baseHeadHash, action, resolution)
  if (
    final.hash !== provisional.hash ||
    hashWorldJson('player-provisional-resolution/v1', provisional.binding) !== provisional.hash
  ) {
    failWorld({
      errorCode: 'BUNDLE_HASH_MISMATCH',
      category: 'integrity',
      retryable: false,
      address,
      correlationId: `player-provisional:${action.actionId}`,
      message: 'player provisional resolution differs from the final authority',
      details: { expectedHash: provisional.hash, actualHash: final.hash },
    })
  }
}

/** Visibility is selected by Scene policy before Recall; opaque binding Hashes carry no action text. */
export function provisionalReactionView(input: ProvisionalReactionInput): WorldJsonObject {
  if (input.steps !== undefined)
    return {
      version: 'provisional-reaction-group/v1',
      provisionalResolutionHash: provisionalInputHash(input),
      steps: input.steps.map(step => provisionalReactionView(step)),
    }
  const { provisional, visibility } = input
  const binding = provisional.binding
  const identity = { version: 'provisional-reaction-view/v1', provisionalResolutionHash: provisional.hash, visibility }
  if (visibility === 'none') return identity
  if (visibility === 'occurrence_only')
    return { ...identity, observation: { contentVisibility: 'occurrence_only', actionType: 'private_interaction' } }
  const events = binding.events.map(value => value.event)
  // 同一批次可能先从容器取出，再走旧式顶层交接。不能靠后一个事件公开隐藏子项。
  const privateItems = new Set<string>()
  for (const event of events) {
    if (!['entity.created', 'entity.reparented', 'entity.removed'].includes(event.eventType)) continue
    const data = worldJsonObject(event.data)
    if (typeof data?.entityId === 'string') privateItems.add(data.entityId)
  }
  return {
    ...identity,
    observation: {
      actionType: binding.action.actionType,
      actorId: binding.action.actorId,
      status: binding.status,
      reason: binding.reason,
      effects: events
        .filter(event => {
          // 临时反应没有观察者的父链授权，只允许旧式顶层交接，排除规则搬运和容器内部变化。
          if (event.eventType !== 'entity.transferred')
            return ['character.speak', 'character.moved', 'character.manifested'].includes(event.eventType)
          const data = worldJsonObject(event.data)
          return (
            data &&
            typeof data.entityId === 'string' &&
            !privateItems.has(data.entityId) &&
            hasExactKeys(data, [
              'entityId',
              'characterId',
              'interactionId',
              'fromHolderId',
              'fromLocationId',
              'toHolderId',
              'toLocationId',
            ]) &&
            data.characterId === binding.action.actorId &&
            data.interactionId !== binding.action.actionId &&
            (typeof data.fromLocationId === 'string' || typeof data.fromHolderId === 'string') &&
            (typeof data.toLocationId === 'string' || typeof data.toHolderId === 'string')
          )
        })
        .map(event => ({ eventType: event.eventType, data: event.data })),
    },
  }
}
