import {
  canonicalizeWorldJson,
  deterministicId,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import type { RegisteredOperation } from './operation-registry.ts'
import type { OperationCandidate } from './operation-offers.ts'

type Target = OperationCandidate['targetRef']

export function identifiesOffer(op: RegisteredOperation, binding: string) {
  return !!op.definition.offer && (!!op.definition.availability || !!op.definition.tool || binding.startsWith('bound:'))
}

/** Legacy envelopes remain readable. Opted-in definitions bind the exact semantic choice and actor.
 * This is a comparison key, never a source of authority. Recompute it from a fresh permitted offer. */
export function candidateBinding(
  op: RegisteredOperation,
  actor: string,
  binding: string,
  candidate: OperationCandidate,
) {
  if (!identifiesOffer(op, binding)) return binding
  return deterministicId('operation', [
    op.definition.id,
    1,
    actor,
    binding,
    candidate.id ?? null,
    candidate.targetRef,
    candidate.parameters,
  ])
}

function matchesFixed(fixed: WorldJsonObject, parameters: WorldJsonObject) {
  return Object.entries(fixed).every(
    ([key, value]) =>
      Object.hasOwn(parameters, key) &&
      (value === parameters[key] ||
        (typeof value === 'object' &&
          value !== null &&
          String(canonicalizeWorldJson(parameters[key] as WorldJsonValue)) === String(canonicalizeWorldJson(value)))),
  )
}

/** Direct APIs may omit a target only if an unambiguous offer can supply it. */
export function admitCandidate(
  offers: readonly OperationCandidate[],
  parameters: WorldJsonObject,
  target?: Partial<Target>,
  accepts: (offer: OperationCandidate) => boolean = () => true,
) {
  let match: OperationCandidate | undefined
  for (const offer of offers) {
    if (
      (target?.id !== undefined && offer.targetRef.id !== target.id) ||
      (target?.kind !== undefined && offer.targetRef.kind !== target.kind) ||
      !matchesFixed(offer.parameters, parameters) ||
      !accepts(offer)
    )
      continue
    if (match && (offer.targetRef.id !== match.targetRef.id || offer.targetRef.kind !== match.targetRef.kind)) return
    match = offer
  }
  return match
}
