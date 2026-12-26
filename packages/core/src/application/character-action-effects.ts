import {
  brandId,
  deterministicId,
  type CharacterId,
  type InteractionRoundId,
  type PlayerActionInput,
  type WorldAddress,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { CompiledWorldManifest, RulebookEvent, RulebookResolution } from '@perspectra/core/kernel'
import { withDrafts } from '../store/event-read-scope.ts'
import { actionObservations, movementRoute } from './action-observations.ts'
import { actorTransfer } from './item-effects.ts'
import { moveEffects, otherMoverObservations } from './move-effects.ts'
import type { SceneDecisionService } from './scene-decision.ts'
import { statusOnly, type ExecutionResult } from './execution-facts.ts'

/** Both deliberate and habitual actions use the same scene transitions, witnesses and deliveries. */
export function characterActionEffects({
  scene,
  address,
  manifest,
  history,
  headSeq,
  characterId,
  roundId,
  actionId,
  participantId,
  action,
  resolution,
  executionResult,
  order = 0,
}: {
  scene: SceneDecisionService
  address: WorldAddress
  manifest: CompiledWorldManifest
  history: readonly RulebookEvent[]
  headSeq: number
  characterId: CharacterId
  roundId: InteractionRoundId
  actionId: string
  participantId: string
  action: PlayerActionInput
  resolution: RulebookResolution
  executionResult?: ExecutionResult | undefined
  order?: number
}) {
  const events: WorldEventDraft[] = [...resolution.events]
  const moves =
    resolution.status === 'accepted'
      ? moveEffects({
          scene,
          address,
          events: history,
          headSeq,
          drafts: resolution.events,
        })
      : { transitions: [], moved: [] }
  events.push(...moves.transitions)
  events.push({
    eventType: 'action.resolved',
    eventVersion: 1,
    data: {
      roundId,
      actionId,
      participantId,
      actorId: characterId,
      actionType: action.actionType,
      sourceRole: 'agent',
      order,
      accepted: resolution.status === 'accepted',
      reason: resolution.reason ?? null,
      ...(resolution.rejection === undefined ? {} : { rejection: resolution.rejection }),
    },
  })
  const audience = scene.audienceForAction(address, characterId, history, headSeq, {
    scope: resolution.observationScope?.scope ?? 'scene_public',
    ...(resolution.observationScope?.recipientIds === undefined
      ? {}
      : {
          recipientIds: resolution.observationScope.recipientIds.map(id => brandId(id, 'CharacterId')),
        }),
  })
  const speech = resolution.events.find(event => event.eventType === 'character.speak')
  const transfer = actorTransfer(actionId, resolution.events)

  // The same move reaches both scenes, but neither scene alone grants the whole route.
  // Only her own move action carries her route: when another action's result moved her, such as an
  // activity operation that sends the party home, those she arrives among see her come, never the
  // action itself, so her move is recorded like any other mover's below.
  const ownMove = action.actionType === 'move'
  const route = movementRoute(
    scene,
    address,
    resolution.events.find(
      event =>
        ownMove && event.eventType === 'character.moved' && (event.data as WorldJsonObject).characterId === characterId,
    ),
    { events: history, asOfSeq: headSeq },
    { events: withDrafts(history, events), asOfSeq: headSeq + events.length },
  )
  const arrived =
    route === undefined
      ? []
      : scene.audienceForAction(address, characterId, withDrafts(history, events), headSeq + events.length)
          .fullContentCharacterIds
  const resultPrefix = withDrafts(history, resolution.events)
  const observed = actionObservations({
    roundId,
    actionId,
    actorId: characterId,
    actionType: action.actionType,
    status: resolution.status,
    audience: {
      fullContentCharacterIds: [...audience.fullContentCharacterIds, ...arrived, characterId],
      occurrenceOnlyCharacterIds: audience.occurrenceOnlyCharacterIds,
    },
    ...(route === undefined ? {} : { route }),
    shared: {
      ...(speech === undefined ? {} : { speech: speech.data }),
      ...(transfer === undefined ? {} : { interaction: transfer.data }),
    },
    perObserver: observerId => {
      const feedback = (executionResult ?? statusOnly)({
        manifest,
        events: resultPrefix,
        actorId: characterId,
        observerId,
        action,
        status: resolution.status,
        reason: resolution.reason ?? null,
      })
      return {
        ...(feedback.observationMetadata === undefined ? {} : { resultMetadata: feedback.observationMetadata }),
        ...(feedback.description === undefined
          ? {}
          : {
              resultDescription: String(feedback.description).replaceAll(
                '你',
                observerId === characterId ? '你' : '行动者',
              ),
            }),
      }
    },
    playerBindings: manifest.playerBindings,
  })
  // Those a rule moved along with the actor, such as a follower, are seen going and coming too.
  const others = otherMoverObservations({
    scene,
    address,
    roundId,
    actionId,
    actorId: ownMove ? characterId : undefined,
    moved: moves.moved,
    before: { events: history, asOfSeq: headSeq },
    after: { events: withDrafts(history, events), asOfSeq: headSeq + events.length },
    playerBindings: manifest.playerBindings,
    observationId: (moverId, observerId) =>
      deterministicId('observation:moved-character', { roundId, actionId, moverId, observerId }),
  })
  events.push(...observed.events, ...others.events)
  const outbox = [...observed.outbox, ...others.outbox]

  return { events, outbox }
}
