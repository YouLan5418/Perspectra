import { isDeepStrictEqual } from 'node:util'
import { acceptsVariableValue, parseWorldVariable } from '@perspectra/world-pack/editor-fields'
import type { StateReference } from '@perspectra/sdk/contracts'
import { parseStateReferences } from '../gameplay/state-bindings.ts'
import {
  interactionModuleId,
  readInteractionSource,
  renderInteractionSource,
  responders,
} from '../managed/interactions.ts'
import { interactionStateUses, recordInteractionAccess } from '../managed/state-uses.ts'
import { split, statusFile, suffix, type ManagedStatus } from '../managed/rule-declarations.ts'

/**
 * Reconstruct the bytes of the v1 module the old compiler would have emitted for
 * exactly this draft. This is data for a digest comparison only. Never execute these bytes.
 * Caller supplies the two locked assets, never loose files or unexported editor drafts.
 */
export function previousInteractionSource(script: string, rules: string, audience: unknown) {
  const plan = readInteractionSource(script)
  if (!plan?.stateReferences?.length || plan.draft?.version !== 1 || !Array.isArray(plan.draft.variables)) return
  if (plan.draft.variables.some(v => v?.owner === 'character')) return // outside legacy ownership recovery
  const { draft, playerId, characters } = plan
  const { original, rows } = split<ManagedStatus>(statusFile, rules)
  const definitions = new Map(rows.map(v => [v.key, v]))
  if (!rows.length || definitions.size !== rows.length) return
  try {
    if (!isDeepStrictEqual(responders(draft), audience ?? {})) return
    const owned = new Map(draft.variables?.map(v => [v.key, v]))
    const variables = new Map(owned)
    const imports = new Map<string, StateReference>()
    // Old generated declarations kept explicit states first, then the first use of each auto-claimed key.
    for (const { key, value, access } of interactionStateUses(draft)) {
      if (owned.has(key)) continue
      const definition = definitions.get(key)
      if (!definition || definition.handoff || definition.alwaysKnown === false) return
      // Earlier auto-claiming compilers could not represent location restrictions or
      // player projections on a moved key. Never infer such a migration from a digest.
      if (definition.locations || definition.bar || definition.playerTruth) return
      if (access === 'propose' && !definition.proposers?.includes(interactionModuleId)) return
      const variable = parseWorldVariable(definition)
      if (!acceptsVariableValue(variable, value)) return
      variables.set(key, variable)
      recordInteractionAccess(imports, key, variable.type, access)
    }
    if (!isDeepStrictEqual(plan.stateReferences, parseStateReferences(interactionModuleId, [...imports.values()])))
      return
    if (variables.size > 64) return
    for (const [key, ref] of imports) {
      const expected = ref.access === 'read' ? undefined : [interactionModuleId]
      // An unrecognized option in a moved row must not disappear from the proof.
      const canonical = { ...variables.get(key), ...(expected && { proposers: expected }) }
      if (!isDeepStrictEqual(definitions.get(key), canonical)) return
    }
    const retained = rows.filter(row => !imports.has(row.key))
    const prior = { ...draft, variables: [...variables.values()] }
    return {
      rules: original + (retained.length ? suffix(statusFile, retained) : ''),
      source: renderInteractionSource(prior, { playerId, characters }),
      statuses: prior.variables.map(({ key, type }) => ({ key, type, owner: 'public' })),
    }
  } catch {
    // A noncanonical draft cannot establish continuity. Keep the normal incompatible-save diagnostic.
    return
  }
}
