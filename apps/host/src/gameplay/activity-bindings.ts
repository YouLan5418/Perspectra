import type { OperationBinding, ActivitySettlementInput } from '@perspectra/sdk'
import {
  deterministicId,
  isJsonObject,
  isMechanismOperation,
  type ActivityPolicy,
  type ActivityState,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { ActivityStateRules } from './activity-state.ts'

export function isActivityControl(id: string, bindingId: unknown) {
  return id.startsWith('activity:') && isMechanismOperation(id, bindingId)
}

export type SettlementHandler = (input: ActivitySettlementInput) => unknown

export interface BindingSource {
  readonly key: string
  readonly entries: ReadonlyMap<string, readonly OperationBinding[]>
  readonly settle?: SettlementHandler
  /** Delegated activities retain the validator of the selected provider. */
  readonly rules?: ActivityStateRules
}

export interface SelectedBinding {
  readonly owner: BindingSource
  readonly binding: OperationBinding
  readonly state: ActivityState
}

const reserved = new Set(['start', 'retry', 'resume', 'suspend', 'abandon', 'escape'])
const fields = new Set(['id', 'operation', 'mode', 'label', 'phases', 'requiresTurn'])
export function operationBindings(
  raw: unknown,
  local: readonly { readonly id: string }[],
  phases?: readonly string[],
): readonly OperationBinding[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new TypeError('GAMEPLAY_BINDING_DECLARATION_INVALID')
  const ids = new Set(local.map(op => op.id)),
    targets = new Map<string, { version: number; phases?: Set<string> }>()
  return Object.freeze(
    raw.map(value => {
      const op = isJsonObject(value) && value.operation
      if (
        !isJsonObject(value) ||
        Object.keys(value).some(key => !fields.has(key)) ||
        typeof value.id !== 'string' ||
        !/^[a-z][a-z0-9-]{0,40}$/u.test(value.id) ||
        reserved.has(value.id) ||
        !isJsonObject(op) ||
        Object.keys(op).length !== 2 ||
        typeof op.id !== 'string' ||
        !op.id ||
        typeof op.version !== 'number' ||
        !Number.isSafeInteger(op.version) ||
        op.version < 1 ||
        (value.mode !== 'allow' && value.mode !== 'bind' && value.mode !== 'grant') ||
        (value.requiresTurn !== undefined && typeof value.requiresTurn !== 'boolean') ||
        (value.label !== undefined && (typeof value.label !== 'string' || !value.label.trim())) ||
        (value.phases !== undefined &&
          (!Array.isArray(value.phases) ||
            !value.phases.length ||
            new Set(value.phases).size !== value.phases.length ||
            value.phases.some(
              phase => typeof phase !== 'string' || !phase.trim() || (phases && !phases.includes(phase)),
            )))
      )
        throw new TypeError('GAMEPLAY_BINDING_DECLARATION_INVALID')
      const copy = structuredClone(value) as unknown as OperationBinding
      // The same business operation may serve several stages. An unscoped alias
      // covers all phases, and a different version cannot silently replace it.
      const prior = targets.get(op.id)
      if (
        ids.has(value.id) ||
        (prior &&
          (prior.version !== op.version ||
            !prior.phases ||
            !copy.phases ||
            copy.phases.some(phase => prior.phases!.has(phase))))
      )
        throw new TypeError('GAMEPLAY_BINDING_AMBIGUOUS: ' + op.id)
      ids.add(value.id)
      if (!prior) targets.set(op.id, { version: op.version, ...(copy.phases ? { phases: new Set(copy.phases) } : {}) })
      else for (const phase of copy.phases!) prior.phases!.add(phase)
      Object.freeze(copy.operation)
      if (copy.phases) Object.freeze(copy.phases)
      return Object.freeze(copy)
    }),
  )
}

export function bindingSource(
  key: string,
  bindings: readonly OperationBinding[],
  settle?: SettlementHandler,
  rules?: ActivityStateRules,
): BindingSource {
  if (bindings.some(b => b.mode !== 'allow') && typeof settle !== 'function')
    throw new TypeError('GAMEPLAY_BINDING_SETTLEMENT_MISSING: ' + key)
  const entries = new Map<string, OperationBinding[]>()
  for (const binding of bindings) {
    const id = binding.operation.id
    const group = entries.get(id) ?? []
    group.push(binding)
    entries.set(id, group)
  }
  return {
    key,
    entries,
    ...(settle ? { settle } : {}),
    ...(rules ? { rules } : {}),
  }
}

export function eligible(binding: OperationBinding, state: ActivityState, actor: string) {
  return (
    state.game.active &&
    state.participants.includes(actor) &&
    (!binding.requiresTurn || state.game.turn === actor) &&
    (!binding.phases || binding.phases.includes(state.game.phase))
  )
}

/** Local policy names aliases, the public interaction list contains only stable business ids.
 * An inactive binding removes its target even if a stale policy still names the ordinary action. */
export function bindingPolicy(
  policy: ActivityPolicy,
  bindings: readonly OperationBinding[],
  state: ActivityState,
  actor: string,
): ActivityPolicy {
  if (!bindings.length) return policy
  const interactions = new Set(policy.interactions),
    controls = new Set(policy.operations)
  // Clear ordinary access once, before considering eligible aliases. A later,
  // inactive alias must not revoke a permission granted by the current stage.
  for (const binding of bindings) interactions.delete(binding.operation.id)
  for (const binding of bindings) {
    const enabled = controls.delete(binding.id)
    if (enabled && eligible(binding, state, actor)) interactions.add(binding.operation.id)
  }
  return { ...policy, operations: [...controls], interactions: [...interactions] }
}

/** A private envelope for this request. None of the state snapshot travels to the model. */
export function bindingEnvelope(selected: SelectedBinding): string {
  const { owner, binding, state } = selected
  return 'bound:' + JSON.stringify([owner.key, state.id, state.revision, binding.id])
}
/** Wrap a delegated binding while preserving its value for the installed rulebook. */
export function delegatedPrefix(selected: SelectedBinding, actorId: string) {
  return (
    deterministicId('activity-operation', [
      actorId,
      bindingEnvelope(selected),
      selected.binding.operation.id,
      selected.binding.operation.version,
    ]) + ':'
  )
}

export function bindingProjection(selected: SelectedBinding): WorldJsonObject {
  const { owner, binding } = selected
  return { key: owner.key, id: binding.id, mode: binding.mode, ...(binding.label ? { label: binding.label } : {}) }
}
