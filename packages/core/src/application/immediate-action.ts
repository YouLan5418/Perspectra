import type { CharacterId, WorldAddress, WorldEventDraft, WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CompiledWorldManifest, RulebookEvent, RulebookResolution } from '@perspectra/core/kernel'
import { settleActionEffects } from './action-settlement.ts'
import type { SceneDecisionService } from './scene-decision.ts'

/** 即时行动仅通过日志交付，保留原有观察编号和末尾的行动记录。 */
export function immediateActionDrafts(input: {
  readonly playerTurnId?: string
  readonly scene: SceneDecisionService
  readonly address: WorldAddress
  readonly manifest: CompiledWorldManifest
  readonly events: readonly RulebookEvent[]
  readonly headSeq: number
  readonly actorId: CharacterId
  readonly actionId: string
  readonly action: { readonly actionType: string; readonly parameters: WorldJsonValue }
  readonly result: Pick<RulebookResolution, 'status' | 'events' | 'observationScope' | 'sceneReaction'>
  readonly description: string
}): WorldEventDraft[] {
  const { scene, address, events, headSeq, actorId, actionId, action, result } = input
  return settleActionEffects({
    mode: 'immediate',
    scene,
    address,
    history: events,
    headSeq,
    action: { actorId, actionId, actionType: action.actionType },
    playerTurnId: input.playerTurnId,
    resolution: result,
    perObserver: observerId => ({
      resultDescription: input.description.replaceAll('你', observerId === actorId ? '你' : '行动者'),
    }),
  }).events
}
