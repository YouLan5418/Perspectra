import type { OperationBinding } from '@perspectra/sdk'
import { compareWorldText } from '@perspectra/sdk/contracts'
import type { OperationDescriptor } from '../gameplay/operation-descriptor.ts'
import { checkBindingReference } from '../gameplay/operation-binding-policy.ts'
import { OperationGrantResolver } from '../gameplay/operation-grants.ts'
import type { AuthoringCapability } from '../authoring-registry.ts'
import { capabilityContent } from './capability-content.ts'

export interface AuthorOperation extends Omit<OperationDescriptor, 'signature'> {
  readonly modes: readonly OperationBinding['mode'][]
}

export function authorOperations(entries: readonly AuthoringCapability[]): AuthorOperation[] {
  return entries
    .flatMap((e): AuthorOperation[] => {
      if (!e.operationRef || !e.availability || !e.operationKind) return []
      const descriptor = { ...e.operationRef, kind: e.operationKind, availability: e.availability }
      return [
        {
          ...descriptor,
          label: e.title,
          modes: e.bindingModes ?? [],
          ...(e.tool ? { tool: e.tool } : {}),
        },
      ]
    })
    .sort((a, b) => compareWorldText(a.id, b.id) || a.version - b.version)
}

/** Check the compiled stage. No device, save file, turn or model is opened by the editor. */
export async function validateExportedOperations(root: string) {
  const { pack, registry } = await capabilityContent(root)
  const declarations = registry.list('operation')
  const external = new Set(declarations.filter(d => d.separateReceipt).map(d => d.operationRef?.id))
  const index = new Map(authorOperations(declarations).map(op => [op.id, op]))
  new OperationGrantResolver(pack.operationGrants).validate(id => index.has(id))
  for (const owner of registry.list('activity'))
    for (const binding of owner.operationBindings ?? []) {
      const id = binding.operation.id
      checkBindingReference(binding, index.get(id), external.has(id))
    }
}
