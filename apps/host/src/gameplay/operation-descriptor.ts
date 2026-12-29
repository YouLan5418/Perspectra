import type { OperationAvailability, OperationToolProjection } from '@perspectra/sdk'
import { operationAccess, toolPresentations, toolNamePattern, ordinary, participant } from './operation-options.ts'
import { declarationSignature } from '../declaration-signature.ts'

interface Declaration {
  readonly id: string
  readonly argumentSchema: unknown
  readonly resultSchema: unknown
  readonly activity?: { readonly key: string; readonly operationId: string }
  readonly status?: { readonly operationId: string }
  readonly availability?: OperationAvailability
  readonly tool?: OperationToolProjection
  readonly ui?: { readonly label: string }
  readonly offer?: unknown
  readonly resolve?: unknown
}

/** A local activity control can be backed by several differently named business operations.
 * Only the handler whose ID is exactly the scoped local ID shares the control's catalog entry. */
export function mirrorsControl(op: Pick<Declaration, 'id' | 'activity'>) {
  return !!op.activity && op.id === 'activity:' + op.activity.key + ':' + op.activity.operationId
}

export interface OperationDescriptor {
  readonly id: string
  readonly version: number
  readonly kind: 'interaction' | 'activity' | 'status'
  readonly label: string
  readonly signature: string
  readonly availability: OperationAvailability
  readonly tool?: OperationToolProjection
}

export function delegatedAvailability(kind: OperationDescriptor['kind']): OperationAvailability {
  return kind === 'activity' ? participant : ordinary
}

type OperationOptions = Pick<Declaration, 'id' | 'availability' | 'tool' | 'activity'>

function availability(op: OperationOptions): OperationAvailability {
  const value = op.availability
  if (value === undefined) return op.activity ? participant : ordinary
  const option = value && operationAccess.find(choice => choice.scope === value.scope && choice.access === value.access)
  if (!option || (op.activity && option.scope !== 'activity'))
    throw new TypeError('GAMEPLAY_OPERATION_AVAILABILITY_INVALID: ' + op.id)
  return option
}

function presentation(id: string, tool: OperationToolProjection) {
  if (
    !tool ||
    !toolPresentations.includes(tool.presentation) ||
    (tool.name !== undefined && (typeof tool.name !== 'string' || !toolNamePattern.test(tool.name))) ||
    (tool.description !== undefined && (typeof tool.description !== 'string' || !tool.description.trim()))
  )
    throw new TypeError('GAMEPLAY_OPERATION_TOOL_INVALID: ' + id)
  return Object.freeze({
    presentation: tool.presentation,
    ...(tool.name === undefined ? {} : { name: tool.name }),
    ...(tool.description === undefined ? {} : { description: tool.description }),
  })
}

// Same normalization for managed authoring and world assembly. Do not invent absent tool hints.
export function operationOptions(op: OperationOptions) {
  return {
    availability: availability(op),
    ...(op.tool === undefined ? {} : { tool: presentation(op.id, op.tool) }),
  }
}

/** Compiled once per definition. No invocation, schema defaults or mutable plugin references in the catalog. */
export function gameplayDescriptor(op: Declaration): OperationDescriptor {
  const { availability: access, tool } = operationOptions(op)
  return Object.freeze({
    id: op.id,
    version: 1,
    kind: op.activity ? 'activity' : op.status ? 'status' : 'interaction',
    label: op.ui?.label ?? op.id,
    availability: access,
    ...(tool ? { tool } : {}),
    signature: declarationSignature({
      args: op.argumentSchema,
      result: op.resultSchema,
      ...(op.availability === undefined ? {} : { availability: access }),
      ...(tool ? { tool } : {}),
    }),
  })
}
