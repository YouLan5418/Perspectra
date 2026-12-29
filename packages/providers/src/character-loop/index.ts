export { actorTreeDescriptor, withActorTrees, type ActorTrees, type ActorVisit } from './actor-tree.ts'
import type { CharacterLoopInstance, SeamProvider } from '@perspectra/sdk'

/** The default policy; all reads, decisions and submissions use the same capabilities as plugins. */
export const officialCharacterLoop: CharacterLoopInstance = {
  async run(activation) {
    const maxCalls = activation.continuation ? 2 : activation.maxCalls
    const continuing = activation.continueAfterPublish && !activation.continuation && maxCalls >= 2
    const maximumSteps = continuing ? 3 : maxCalls
    let modelCallLimit = activation.maxModelCalls
    let performedAttempts = 0
    let afterPublication = false
    let queried = false
    let retriedPublication = false
    for (let step = activation.continuation ? 1 : 0; step < maximumSteps; step += 1) {
      activation.signal.throwIfAborted()
      if (activation.calls >= modelCallLimit) return 'budget_exhausted'
      const remaining = modelCallLimit - activation.calls
      const canPerform =
        performedAttempts < Math.max(1, maxCalls - 1) &&
        remaining >= 2 &&
        !activation.continuation &&
        (continuing
          ? performedAttempts < maxCalls - 1 && step < maximumSteps - 1
          : step === 0 || (step === 1 && maxCalls === 3))
      const canContinueAfterPublish = continuing && step === 0 && remaining >= 3
      activation.prepare({
        continuation: step !== 0 || retriedPublication || queried,
        canPerform,
        ...(continuing ? { canContinueAfterPublish, ...(afterPublication ? { afterPublication: true } : {}) } : {}),
      })
      const raw = await activation.decide(() => activation.calls < modelCallLimit)
      if (
        (raw as { decision?: unknown } | null)?.decision === 'perform' &&
        canPerform &&
        activation.calls + 1 > modelCallLimit
      )
        return 'budget_exhausted'
      const submitted = (await activation.submit(raw)) as Awaited<ReturnType<typeof activation.submit>> & {
        readStep?: boolean
        exhausted?: boolean
        controlledAttempts?: number
        needsDecision?: boolean
        endTurn?: boolean
      }
      if (submitted.exhausted) return 'budget_exhausted'
      if (submitted.readStep) {
        queried = true
        step--
        continue
      }
      if (submitted.publicationRejected) {
        const limit = activation.maxModelCalls === Infinity ? maxCalls : activation.maxModelCalls
        if (retriedPublication || activation.calls >= limit) return 'failed'
        retriedPublication = true
        modelCallLimit = limit
        performedAttempts += submitted.controlledAttempts ?? 0
        afterPublication = false
        step--
        continue
      }
      if (submitted.needsDecision && step + 1 < maximumSteps && activation.calls < modelCallLimit) {
        performedAttempts += submitted.controlledAttempts ?? 0
        afterPublication = false
        continue
      }
      if (submitted.decision === 'abstain') return submitted.status === 'rejected' ? 'failed' : 'abstained'
      if (submitted.decision === 'perform' && !submitted.controlledCommitted) return 'failed'
      if (submitted.decision === 'publish') {
        if (
          submitted.status === 'accepted' &&
          !submitted.endTurn &&
          canContinueAfterPublish &&
          modelCallLimit - activation.calls >= 2
        ) {
          afterPublication = true
          continue
        }
        return submitted.status === 'accepted' ? 'published' : 'failed'
      }
      performedAttempts += submitted.controlledAttempts ?? 1
      afterPublication = false
    }
    return 'budget_exhausted'
  },
}

export const officialCharacterLoopProvider: SeamProvider<CharacterLoopInstance> = {
  id: 'official-character-loop',
  version: '1.0.0',
  open: async () => ({ run: activation => officialCharacterLoop.run(activation) }),
}
