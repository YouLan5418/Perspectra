import { isMechanismOperation } from '@perspectra/sdk/contracts'
import type { ProviderProtocol } from './protocol.ts'
import type { ToolProtocolMode } from './turn-proposal.ts'
import type { ChatCall } from './wire.ts'
import { objectValue, textValue } from './value.ts'

type OperationRef = { readonly id: string; readonly version: number }
export type ToolEvidence = {
  readonly protocol: ProviderProtocol
  readonly mode: ToolProtocolMode
  readonly singleDecision: boolean
  readonly tools: readonly { readonly name: string; readonly operations?: readonly OperationRef[] }[]
}

// Only the final SDK tool declarations count. Never infer a tool from a prompt,
// a prepared schema, a model response or a previous request's tool calls.
function wireNames(protocol: ProviderProtocol, tools: unknown) {
  if (!Array.isArray(tools) || !tools.length) return
  const names = new Set<string>()
  for (const tool of tools) {
    const declarations =
      protocol === 'google'
        ? objectValue(tool)?.functionDeclarations
        : [protocol === 'openai' ? objectValue(tool)?.function : tool]
    if (!Array.isArray(declarations) || !declarations.length) return
    for (const declaration of declarations) {
      const name = textValue(objectValue(declaration)?.name)
      if (!name || names.has(name)) return
      names.add(name)
    }
  }
  return [...names]
}

export function toolEvidence(protocol: ProviderProtocol, tools: unknown, call: ChatCall): ToolEvidence | undefined {
  const names = wireNames(protocol, tools)
  if (!names) return
  const mode = call.toolProtocolMode ?? 'legacy_single'
  const operations = new Map<string, Map<string, OperationRef>>()
  if (mode === 'native_multi' && call.actionBindings) {
    const routes = new Map<number, string>()
    for (const route of call.turnToolPlan?.routes ?? [])
      for (const choice of route.choices) routes.set(choice, route.name)
    for (const [choice, binding] of Object.entries(call.actionBindings)) {
      if (binding.actionType !== 'interact') continue
      const ref = objectValue(binding.parameters.definitionRef)
      // A local activity may create ephemeral options, e.g. one per card.
      if (
        !ref ||
        typeof ref.id !== 'string' ||
        (ref.id.startsWith('activity:') && isMechanismOperation(ref.id, binding.parameters.bindingId)) ||
        typeof ref.version !== 'number' ||
        !Number.isSafeInteger(ref.version) ||
        ref.version < 1
      )
        continue
      const name = routes.get(Number(choice)) ?? 'interact'
      const refs = operations.get(name) ?? new Map<string, OperationRef>()
      refs.set(JSON.stringify([ref.id, ref.version]), { id: ref.id, version: ref.version })
      operations.set(name, refs)
    }
  }
  return {
    protocol,
    mode,
    singleDecision: mode === 'legacy_single' || call.turnToolPlan?.singleDecision === true,
    tools: names.map(name => {
      const refs = operations.get(name)
      return refs ? { name, operations: [...refs.values()] } : { name }
    }),
  }
}
