import { isDeepStrictEqual } from 'node:util'
import type { StatusDefinition } from '@perspectra/sdk/contracts'
import type { WorldVariableDefinition } from '@perspectra/world-pack/editor-fields'
import { StatusState } from '../gameplay/status-state.ts'
import { managedStatusDeclaration, validateStatusTriggers } from '../gameplay/status-trigger.ts'
import { autonomyRoles, supplementalUses } from './state-references.ts'

type Field = StatusDefinition | WorldVariableDefinition
const declaration = (field: Field) =>
  'initial' in field ? { ...managedStatusDeclaration(field), label: field.label, owner: 'public' as const } : field

/** A script edit can remove keys or change the schema of non-scalar/character states.
 * Reuse the structured references and the same provider validation as a fresh Host. */
export function checkStatusTriggers(root: string, before: readonly Field[], after: readonly Field[]) {
  const next = new Map(after.map(declaration).map(field => [field.key, field]))
  const changed = before.map(declaration).filter(field => !isDeepStrictEqual(field, next.get(field.key)))
  if (!changed.length) return
  const keys = new Set(changed.map(field => field.key))
  const provider = new StatusState({ statuses: [...next.values()], operations: [] }, [], [])
  const { roles } = autonomyRoles(root)
  validateStatusTriggers(
    roles.map(role => ({ ...role, triggers: role.triggers.filter(t => 'statusKey' in t && keys.has(t.statusKey)) })),
    provider.statuses,
    { provider },
  )
  for (const { key, owner } of changed) {
    const uses = supplementalUses(
      root,
      key,
      (value, path) => {
        try {
          provider.validateValue(key, value)
        } catch (cause) {
          throw new TypeError(path + ' › ' + (cause as Error).message, { cause })
        }
      },
      owner === 'character' ? 'character' : 'world',
    )
    if (uses.length && next.get(key)?.owner !== owner) throw new TypeError(uses[0]!.label + '仍引用状态：' + key)
  }
}
