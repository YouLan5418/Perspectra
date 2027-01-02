import type { CharacterId, InteractionRoundId, PlayerActionInput, WorldAddress } from '@perspectra/sdk/contracts'
import type { CompiledWorldManifest, RulebookEvent, RulebookResolution } from '@perspectra/core/kernel'
import { withDrafts } from '../store/event-read-scope.ts'
import { settleActionEffects } from './action-settlement.ts'
import type { SceneDecisionService } from './scene-decision.ts'
import { statusOnly, type ExecutionResult } from './execution-facts.ts'

/** 主动行动与习惯行动的反馈只读取规则效果，不含场景迁移和行动记录。 */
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
  const resultPrefix = withDrafts(history, resolution.events)
  const { events, outbox } = settleActionEffects({
    mode: 'character',
    scene,
    address,
    history,
    headSeq,
    roundId,
    participantId,
    order,
    action: { actorId: characterId, actionId, actionType: action.actionType },
    resolution,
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
  return { events, outbox }
}
