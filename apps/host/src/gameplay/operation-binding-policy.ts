import type { OperationBinding } from '@perspectra/sdk'
import { MESSAGE_DEFINITION_ID } from '@perspectra/sdk/contracts'
import type { OperationDescriptor } from './operation-descriptor.ts'

type Target = Pick<OperationDescriptor, 'id' | 'version' | 'kind' | 'availability'>
const ordinary = Object.freeze(['allow', 'bind'] as const)
const allowOnly = Object.freeze(['allow'] as const)
const grantOnly = Object.freeze(['grant'] as const)
const none = Object.freeze([] as const)

/** One policy for the world preflight, staged exports and the modes selectable in the workbench. */
export function bindingModes(target: Target, external = false): readonly OperationBinding['mode'][] {
  if (target.kind === 'activity') return none
  const separateReceipt = external || target.id === MESSAGE_DEFINITION_ID
  if (target.availability.scope === 'activity') return separateReceipt ? none : grantOnly
  return separateReceipt ? allowOnly : ordinary
}
export function checkBindingReference(binding: OperationBinding, target: Target | undefined, external = false) {
  const { id, version } = binding.operation
  if (!target || target.id !== id || target.version !== version || target.kind === 'activity')
    throw new TypeError('GAMEPLAY_BINDING_OPERATION_MISSING: ' + id + '@' + version)
  if ((target.availability.scope === 'activity') !== (binding.mode === 'grant'))
    throw new TypeError('GAMEPLAY_BINDING_SCOPE: ' + id)
  if (!bindingModes(target, external).includes(binding.mode))
    throw new TypeError('GAMEPLAY_BINDING_EXTERNAL_SETTLEMENT: ' + id)
}
