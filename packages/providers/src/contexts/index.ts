import type { DecisionContextSources, DecisionInstance, SeamProvider } from '@perspectra/sdk'

const steps = [
  ['official-context-memory', 'memory'],
  ['official-context-recent-execution', 'recentExecution'],
  ['official-context-status', 'status'],
  ['official-context-knowledge', 'knowledge'],
  ['official-context-expressions', 'expressions'],
] as const satisfies readonly (readonly [string, keyof DecisionContextSources])[]

export const officialContextOrder: readonly string[] = steps.map(([id]) => id)

/** These steps only forward to Host projections. Keep the exact implementations immutable:
 * the Host can share its own request with them, never with a replacement bearing the same ID. */
export const officialContextProviders: readonly SeamProvider<DecisionInstance>[] = Object.freeze(
  steps.map(([id, source]) =>
    Object.freeze<SeamProvider<DecisionInstance>>({
      id,
      version: '1.0.0',
      open: async world => {
        const sources = world.contextSources
        if (!sources) throw new TypeError('decision context sources unavailable')
        return Object.freeze<DecisionInstance>({
          context: (request, signal) => sources[source](request, signal),
          ...(source === 'memory' && sources.memoryAfterSeq
            ? { shortTermAfterSeq: sources.memoryAfterSeq.bind(sources) }
            : {}),
        })
      },
    }),
  ),
)

/** Explicit order omits disabled official steps. Unpositioned third-party steps retain registration order. */
export function composeDecisions(
  plugins: readonly SeamProvider<DecisionInstance>[],
  order: readonly string[] = officialContextOrder,
): readonly SeamProvider<DecisionInstance>[] {
  const providers = new Map(officialContextProviders.map(provider => [provider.id, provider]))
  for (const provider of plugins) providers.set(provider.id, provider)
  if (new Set(order).size !== order.length || order.some(id => !providers.has(id)))
    throw new TypeError('decision order must contain unique registered IDs')
  return [
    ...order.map(id => providers.get(id)!),
    ...plugins.filter(provider => !order.includes(provider.id) && !officialContextOrder.includes(provider.id)),
  ]
}
