export { actorTreeDescriptor, withActorTrees, type ActorTrees, type ActorVisit } from './actor-tree.ts'
import type { CharacterLoopInstance, CharacterLoopStatus, CharacterLoopSubmission, SeamProvider } from '@perspectra/sdk'

type Cause = 'initial' | 'publication' | 'action-result' | 'reconsider'
interface Policy {
  step: number
  cause: Cause
  remainingActions: number
  deliveryRecoveryLimit?: number
}

/** The default policy; all reads, decisions and submissions use the same capabilities as plugins. */
export const officialCharacterLoop: CharacterLoopInstance = {
  async run(activation) {
    const maxCalls = activation.continuation ? 2 : activation.maxCalls
    const continuing = activation.continueAfterPublish && !activation.continuation && maxCalls >= 2
    const maximumSteps = continuing ? 3 : maxCalls
    const policy: Policy = {
      step: activation.continuation ? 1 : 0,
      cause: activation.continuation ? 'action-result' : 'initial',
      remainingActions: activation.continuation ? 0 : Math.max(1, maxCalls - 1),
    }
    const remaining = () => (policy.deliveryRecoveryLimit ?? activation.maxModelCalls) - activation.calls

    function advance(
      result: CharacterLoopSubmission,
      canContinueAfterPublish: boolean,
    ): CharacterLoopStatus | undefined {
      if (result.exhausted) return 'budget_exhausted'
      if (result.readStep) return

      policy.remainingActions -= result.controlledAttempts ?? Number(result.controlledCommitted)
      if (result.publicationRejected) {
        if (policy.deliveryRecoveryLimit !== undefined) return 'failed'
        policy.deliveryRecoveryLimit = activation.maxModelCalls === Infinity ? maxCalls : activation.maxModelCalls
        if (remaining() <= 0) return 'failed'
        policy.cause = 'reconsider'
        return
      }
      if (result.needsDecision && policy.step + 1 < maximumSteps && remaining() > 0) {
        policy.step++
        policy.cause = 'reconsider'
        return
      }
      if (result.decision === 'abstain') return result.status === 'rejected' ? 'failed' : 'abstained'
      if (result.decision === 'perform' && !result.controlledCommitted) return 'failed'
      if (result.decision === 'publish') {
        if (result.status !== 'accepted') return 'failed'
        if (result.endTurn || !canContinueAfterPublish || remaining() < 2) return 'published'
        policy.cause = 'publication'
      } else {
        policy.cause = 'action-result'
      }
      policy.step++
    }

    while (policy.step < maximumSteps) {
      activation.signal.throwIfAborted()
      if (remaining() <= 0) return 'budget_exhausted'
      const canContinueAfterPublish = continuing && policy.step === 0 && remaining() >= 3
      activation.prepare({
        continuation: policy.cause !== 'initial' || activation.calls > 0,
        canPerform:
          policy.remainingActions > 0 &&
          remaining() >= 2 &&
          (continuing ? policy.step < maximumSteps - 1 : policy.step === 0 || (policy.step === 1 && maxCalls === 3)),
        ...(continuing
          ? { canContinueAfterPublish, ...(policy.cause === 'publication' ? { afterPublication: true } : {}) }
          : {}),
      })
      const raw = await activation.decide(() => remaining() > 0)
      const status = advance(await activation.submit(raw), canContinueAfterPublish)
      if (status) return status
    }
    return 'budget_exhausted'
  },
}

export const officialCharacterLoopProvider: SeamProvider<CharacterLoopInstance> = {
  id: 'official-character-loop',
  version: '1.0.0',
  open: async () => ({ run: activation => officialCharacterLoop.run(activation) }),
}
