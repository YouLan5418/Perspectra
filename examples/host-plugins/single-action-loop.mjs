// One operation, followed by one result-aware expression. It never delegates to the default loop.
export const hostApi = '2.13'

export default function(ctx) {
  ctx.effect(() => ctx.characterLoop.register({
    id: 'single-action-loop',
    version: '1.1.0',
    open: async () => ({
      async run(activation) {
        let queried=false
        const steps=Math.min(activation.maxCalls,2)
        for (let step = 0; step < steps; step++) {
          activation.signal.throwIfAborted()
          if (activation.calls >= activation.maxModelCalls) return 'budget_exhausted'
          activation.prepare({
            continuation: activation.continuation || step > 0 || queried,
            canPerform: steps > 1 && !activation.continuation && step === 0 && activation.maxModelCalls - activation.calls >= 2,
          })
          const raw = await activation.decide(() => activation.calls < activation.maxModelCalls)
          const result = await activation.submit(raw)
          // A read-only submission carries no published action. Its result is
          // available in the next preparation and still costs a model call.
          if(result.exhausted) return 'budget_exhausted'
          if(result.readStep) {
            queried=true
            step--
            continue
          }
          if(result.decision==='abstain'&&result.needsDecision) return 'failed'
          if (result.decision === 'abstain') return 'abstained'
          if (result.decision === 'publish') return result.status === 'accepted' ? 'published' : 'failed'
          if (!result.controlledCommitted) return 'failed'
        }
        return 'budget_exhausted'
      },
    }),
  }))
}
