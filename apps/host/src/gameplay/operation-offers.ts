import { canonicalizeWorldJson, type ActionAffordance, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { candidateBinding } from './operation-admission.ts'
import { statusObject } from './status-state.ts'
import type { OperationRegistry, RegisteredOperation, WorldOperation } from './operation-registry.ts'

/** Computed for exactly one observer and prefix. No plugin or private state is sent to a caller. */
export interface OperationCandidate {
  readonly id?: string
  readonly label: string
  readonly targetRef: { readonly kind: string; readonly id: string }
  readonly parameters: WorldJsonObject
}

interface OfferScope {
  readonly actorId: string
  readonly base: readonly ActionAffordance[]
  readonly activities: readonly string[]
  readonly only: readonly string[] | undefined
  readonly binding: (
    operation: RegisteredOperation,
  ) => { id: string; activity?: WorldJsonObject; label?: string | undefined } | undefined
  readonly enumerate: (operation: RegisteredOperation) => readonly OperationCandidate[]
  readonly restricted: (id: string, parameters: WorldJsonObject) => boolean
}

function compare(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1
}

function choice(
  operation: RegisteredOperation,
  descriptor: WorldOperation,
  bindingId: string,
  offer: OperationCandidate,
): WorldJsonObject {
  const { definition } = operation
  const schema = structuredClone(definition.argumentSchema) as WorldJsonObject
  const properties = statusObject(schema.properties ?? {})
  const fixed = offer.parameters
  return {
    ...(offer.id === undefined ? {} : { offerId: offer.id }),
    label: offer.label,
    targetRef: offer.targetRef,
    bindingId,
    definitionRef: { id: descriptor.id, version: descriptor.version },
    arguments: fixed,
    argumentSchema: {
      ...schema,
      properties: {
        ...properties,
        ...Object.fromEntries(
          Object.entries(fixed).map(([key, value]) => [
            key,
            {
              ...(typeof properties[key] === 'object' ? statusObject(properties[key]) : {}),
              const: value,
            },
          ]),
        ),
      } as WorldJsonObject,
      required: [...new Set([...((schema.required as string[]) ?? []), ...Object.keys(fixed)])],
    },
    ...(definition.messageOutcomeField ? { messageAttachment: true } : {}),
    ...(definition.sceneConversation && !definition.messageOutcomeField ? { sceneConversation: true } : {}),
    ...(definition.ui ? { ui: structuredClone(definition.ui) as unknown as WorldJsonObject } : {}),
    ...(definition.npc ? { whenToUse: definition.npc.whenToUse } : {}),
    ...(descriptor.tool ? { toolProjection: { ...descriptor.tool } } : {}),
  }
}

/** Static lookups live on the world. Volatile offers are never shared across calls, actors or drafts. */
export class OfferResolver {
  constructor(private readonly registry: OperationRegistry) {}

  resolve(scope: OfferScope): readonly ActionAffordance[] {
    const choices: WorldJsonObject[] = []
    for (const op of this.registry.offerSources(scope.actorId, scope.activities, scope.only)) {
      const binding = scope.binding(op)
      if (binding === undefined) continue
      const seen = new Map<string, OperationCandidate>()
      for (const offer of scope.enumerate(op)) {
        const pending = Object.keys(op.definition.argumentSchema.properties ?? {}).some(
          key => !Object.hasOwn(offer.parameters, key),
        )
        if (!pending && scope.restricted(op.definition.id, offer.parameters)) continue
        // A legacy editor may reuse one offer id for multiple targets. Fixed fields also distinguish choices.
        const key = JSON.stringify([
          offer.targetRef.kind,
          offer.targetRef.id,
          Buffer.from(canonicalizeWorldJson(offer.parameters)).toString('utf8'),
        ])
        // Aliases of an identical executable choice would make both the player id and legacy oneOf ambiguous.
        const prior = seen.get(key)
        if (!prior || (compare(offer.id ?? '', prior.id ?? '') || compare(offer.label, prior.label)) < 0)
          seen.set(key, offer)
      }
      const descriptor = this.registry.describe(op.definition.id)!
      const targets = binding.label && seen.size > 1 ? new Map<string, number>() : undefined
      if (targets)
        for (const { targetRef } of seen.values()) targets.set(targetRef.id, 1 + (targets.get(targetRef.id) ?? 0))
      for (const [, offer] of [...seen].sort(([a], [b]) => compare(a, b))) {
        const distinguish =
          binding.label && (targets?.get(offer.targetRef.id) ?? 0) > 1 && binding.label !== offer.label
        const label = distinguish ? binding.label + ' · ' + offer.label : binding.label
        const activity = distinguish && binding.activity && label ? { ...binding.activity, label } : binding.activity
        choices.push({
          ...choice(op, descriptor, candidateBinding(op, scope.actorId, binding.id, offer), offer),
          ...(activity ? { activityBinding: activity } : {}),
          ...(label ? { label } : {}),
        })
      }
    }
    const base = scope.base.find(offer => offer.actionType === 'interact')
    if (!choices.length && !base) return scope.base
    const delegated = [
      ...new Map(
        (base?.interactions ?? []).map(option => [Buffer.from(canonicalizeWorldJson(option)).toString('utf8'), option]),
      ).values(),
    ]
    return [
      ...scope.base.filter(offer => offer.actionType !== 'interact'),
      {
        ...(base ?? { actionType: 'interact', actionVersion: 2 }),
        interactions: [...delegated, ...choices],
      },
    ]
  }
}
