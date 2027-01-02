import {
  brandId,
  compareWorldText,
  deterministicId,
  type ActionRequest,
  type CharacterId,
  type InteractionRoundId,
  type ManifestationProposal,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { resolveManifestation, type RulebookEvent, type RulebookResolution } from '@perspectra/core/kernel'
import { withDrafts } from '../store/event-read-scope.ts'
import {
  actionObservations,
  movementRoute,
  type ActionAudience,
  type ActionObservationInput,
} from './action-observations.ts'
import { actorTransfer } from './item-effects.ts'
import { moveEffects, otherMoverObservations } from './move-effects.ts'
import { verifyPlayerProvisional, type PlayerProvisional } from './player-provisional.ts'
import type { SceneDecisionService } from './scene-decision.ts'

// 只标注现有草稿的领域，保留原始版本、数据和顺序。归类不授予写权，未登记的事件仍原样提交。
const effectKinds = {
  'entity.upsert': 'object',
  'entity.created': 'object',
  'entity.reparented': 'object',
  'entity.access-changed': 'object',
  'entity.removed': 'object',
  'component.updated': 'component',
  'entity.transferred': 'object',
  'entity.taken': 'object',
  'status.updated': 'component',
  'character.moved': 'movement',
  'scene.member_left': 'movement',
  'scene.member_joined': 'movement',
  'scene.activated': 'movement',
  'scene.closed': 'movement',
  'activity.updated': 'activity',
  'character.speak': 'expression',
  'character.manifested': 'expression',
  'character.visible-state-upserted': 'expression',
  'character.visible-state-removed': 'expression',
  'observation.upsert': 'observation',
  'observation.remove': 'observation',
} as const

type EffectKinds = typeof effectKinds
type Effect<K extends EffectKinds[keyof EffectKinds]> = {
  readonly kind: K
  readonly draft: WorldEventDraft & {
    readonly eventType: { [E in keyof EffectKinds]: EffectKinds[E] extends K ? E : never }[keyof EffectKinds]
  }
}
export type ObjectEffect = Effect<'object'>
export type ComponentEffect = Effect<'component'>
export type MovementEffect = Effect<'movement'>
export type ActivityEffect = Effect<'activity'>
export type ExpressionEffect = Effect<'expression'>
export type ObservationProposal = Effect<'observation'>
export type DomainEffect =
  | ObjectEffect
  | ComponentEffect
  | MovementEffect
  | ActivityEffect
  | ExpressionEffect
  | ObservationProposal

export function classifyWorldEventDraft(draft: WorldEventDraft): DomainEffect['kind'] | 'other' {
  return Object.hasOwn(effectKinds, draft.eventType) ? effectKinds[draft.eventType as keyof EffectKinds] : 'other'
}

interface ActionContext {
  readonly scene: SceneDecisionService | undefined
  readonly address: WorldAddress
  readonly history: readonly RulebookEvent[]
  readonly headSeq: number
  readonly resolution: RulebookResolution
}

/** 预裁定和最终结算都从各自的精确行动前缀推导场景迁移。 */
export function prepareActionEffects(input: ActionContext, actorId: CharacterId, audience?: ActionAudience) {
  const { scene, address, history, headSeq, resolution } = input
  const scope = resolution.observationScope
  const witnesses =
    audience ??
    scene?.audienceForAction(address, actorId, history, headSeq, {
      scope: scope?.scope ?? 'scene_public',
      ...(scope?.recipientIds === undefined
        ? {}
        : { recipientIds: scope.recipientIds.map(id => brandId(id, 'CharacterId')) }),
    })
  const moves =
    resolution.status === 'accepted' && scene !== undefined
      ? moveEffects({ scene, address, events: history, headSeq, drafts: resolution.events })
      : { transitions: [], moved: [] }
  return {
    resolution: moves.moved.length
      ? { ...resolution, events: [...resolution.events, ...moves.transitions] }
      : resolution,
    moved: moves.moved,
    audience: witnesses,
  }
}

/** 玩家组沿用完整预裁定后的场景，首步仅主动移动扩展受众，后续公开步骤保留原有合并顺序。 */
export function includePlayerArrivals(
  steps: readonly { action: ActionRequest; resolution: RulebookResolution; audience: ActionAudience | undefined }[],
  arrivals: readonly CharacterId[],
) {
  for (const [index, step] of steps.entries()) {
    if (
      (index === 0 && step.action.actionType !== 'move') ||
      (step.resolution.observationScope?.scope ?? 'scene_public') !== 'scene_public' ||
      step.audience === undefined
    )
      continue
    step.audience = {
      ...step.audience,
      fullContentCharacterIds: [...new Set([...step.audience.fullContentCharacterIds, ...arrivals])].sort(
        compareWorldText,
      ),
    }
  }
}

interface RecordedAction {
  readonly roundId: InteractionRoundId
  readonly participantId: string
  readonly order: number
  readonly playerBindings: ActionObservationInput['playerBindings']
}

type ActionIdentity = Pick<ActionRequest, 'actorId' | 'actionId' | 'actionType'>
type SettlementInput = ActionContext & {
  readonly perObserver: (observerId: CharacterId) => WorldJsonObject
} & (
    | {
        readonly mode: 'immediate'
        readonly scene: SceneDecisionService
        readonly action: ActionIdentity
        readonly playerTurnId?: string | undefined
      }
    | (RecordedAction & {
        readonly mode: 'character'
        readonly scene: SceneDecisionService
        readonly action: ActionIdentity
      })
    | (RecordedAction & {
        readonly mode: 'round'
        readonly action: ActionRequest
        readonly priorEvents: readonly WorldEventDraft[]
        readonly provisional: PlayerProvisional
        readonly audience: ActionAudience | undefined
        readonly performance: ManifestationProposal | undefined
        readonly playerTurnId: string | undefined
        readonly skipped: boolean
      })
  )

function actionRecord(input: SettlementInput, manifestation: RulebookResolution['manifestation']): WorldEventDraft {
  const { actionId, actorId, actionType } = input.action
  const { resolution } = input
  const accepted = resolution.status === 'accepted'
  const turn =
    input.mode !== 'character' && input.playerTurnId !== undefined ? { playerTurnId: input.playerTurnId } : {}
  return {
    eventType: 'action.resolved',
    eventVersion: 1,
    data:
      input.mode === 'immediate'
        ? { actorId, actionId, actionType, accepted, sourceRole: 'player', ...turn }
        : {
            roundId: input.roundId,
            actionId,
            participantId: input.participantId,
            actorId,
            actionType,
            sourceRole: input.mode === 'character' ? 'agent' : 'player',
            ...turn,
            order: input.order,
            accepted,
            reason: resolution.reason ?? null,
            ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
            ...(manifestation === undefined ? {} : { manifestationStatus: manifestation.resolution.status }),
          },
  }
}

/** 效果、行动记录、逐人观察与投递在同一处生成；调用方只提交一次。 */
export function settleActionEffects(input: SettlementInput) {
  const { scene, address, history, headSeq, action } = input
  const { actorId, actionId, actionType } = action
  const immediate = input.mode === 'immediate'
  const round = input.mode === 'round'
  const roundId = immediate ? brandId(actionId, 'InteractionRoundId') : input.roundId
  const playerBindings = immediate ? [] : input.playerBindings
  const prior = round ? input.priorEvents : []
  const actionPrefix = round ? withDrafts(history, prior) : history
  const actionSeq = headSeq + prior.length
  const { resolution, moved, audience } = prepareActionEffects(
    { scene, address, history: actionPrefix, headSeq: actionSeq, resolution: input.resolution },
    actorId,
    round ? input.audience : undefined,
  )
  const hostManifestation =
    round && input.performance !== undefined
      ? {
          proposal: input.performance,
          resolution: resolveManifestation({
            roundId,
            actionId,
            actorId,
            manifestation: input.performance,
            events: actionPrefix,
          }),
        }
      : undefined
  const manifestation = round ? (hostManifestation ?? resolution.manifestation) : undefined
  const resolvedEvents =
    hostManifestation === undefined ? resolution.events : [...resolution.events, ...hostManifestation.resolution.events]
  if (round) verifyPlayerProvisional(input.provisional, input.action, { ...resolution, events: resolvedEvents })
  const record = actionRecord(input, manifestation)
  const events = [...resolvedEvents]
  if (!immediate) events.push(record)

  // 只有主动移动携带路线。规则带走的行动者和随从各自留下移动观察，终点看不到触发行动。
  const ownMove = actionType === 'move'
  const actorMove =
    scene !== undefined && ownMove && (input.mode === 'character' || resolution.status === 'accepted')
      ? resolvedEvents.find(
          event => event.eventType === 'character.moved' && (event.data as WorldJsonObject).characterId === actorId,
        )
      : undefined
  // 回合序号沿用写入行动记录之后的位置，但路线只读本步的效果，不读记录。
  // 从已提交历史一次叠加全部草稿，避免二次叠加丢失前缀检查点。
  const before = { events: actionPrefix, asOfSeq: round ? actionSeq + events.length : actionSeq }
  const suffix = round ? resolvedEvents : events
  const after = {
    events:
      actorMove !== undefined || moved.length > 0
        ? withDrafts(history, round ? [...prior, ...suffix] : suffix)
        : actionPrefix,
    asOfSeq: before.asOfSeq + suffix.length,
  }
  const route = scene === undefined ? undefined : movementRoute(scene, address, actorMove, before, after)
  const arrived =
    !round && route !== undefined
      ? input.scene.audienceForAction(address, actorId, after.events, after.asOfSeq).fullContentCharacterIds
      : []
  const witnesses = audience ?? { fullContentCharacterIds: [actorId], occurrenceOnlyCharacterIds: [] }
  const speech =
    !immediate || actionType === 'speak'
      ? resolution.events.find(event => event.eventType === 'character.speak')
      : undefined
  const expression = round ? resolvedEvents.find(event => event.eventType === 'character.manifested') : undefined
  const transfer = actorTransfer(actionId, resolution.events)
  const suppressReaction =
    (round && ownMove) ||
    (input.mode !== 'character' && actionType === 'interact' && resolution.sceneReaction === false)
  const observed = actionObservations({
    roundId,
    actionId,
    actorId,
    actionType,
    status: resolution.status,
    ...(round ? { skipped: input.skipped } : {}),
    ...(suppressReaction ? { sceneReaction: false } : {}),
    audience: round
      ? witnesses
      : {
          fullContentCharacterIds: [...witnesses.fullContentCharacterIds, ...arrived, actorId],
          occurrenceOnlyCharacterIds: witnesses.occurrenceOnlyCharacterIds,
        },
    ...(route === undefined ? {} : { route }),
    shared: {
      ...(round ? { reason: resolution.reason ?? null } : {}),
      ...(speech === undefined ? {} : { speech: speech.data }),
      ...(expression === undefined ? {} : { manifestation: expression.data }),
      ...(transfer?.eventType === 'entity.transferred' ? { interaction: transfer.data } : {}),
    },
    // 换父事件的两端可能是未公开的容器，只有操作本人能收到本次搬动的细节。
    perObserver: observerId => {
      const content = input.perObserver(observerId)
      if (transfer?.eventType !== 'entity.reparented' || observerId !== actorId) return content
      const { entityId, characterId, interactionId, fromParent, toParent } = transfer.data as WorldJsonObject
      if (characterId !== actorId) return content
      return {
        ...content,
        interaction: { entityId, characterId, interactionId, fromParent, toParent } as WorldJsonObject,
      }
    },
    playerBindings,
    ...(immediate ? { observationId: (observerId: CharacterId) => `${actionId}:${observerId}` } : {}),
  })
  const others =
    scene === undefined || !moved.length
      ? undefined
      : otherMoverObservations({
          scene,
          address,
          roundId,
          actionId,
          actorId: ownMove ? actorId : undefined,
          moved,
          before,
          after,
          playerBindings,
          observationId: (moverId, observerId) =>
            immediate
              ? `${actionId}:moved:${moverId}:${observerId}`
              : deterministicId('observation:moved-character', { roundId, actionId, moverId, observerId }),
        })
  events.push(...observed.events, ...(others?.events ?? []))
  if (immediate) events.push(record)
  return {
    resolution,
    resolvedEvents,
    manifestation,
    events,
    observerIds: [...observed.observerIds, ...(others?.observerIds ?? [])],
    outbox: [...observed.outbox, ...(others?.outbox ?? [])],
  }
}
