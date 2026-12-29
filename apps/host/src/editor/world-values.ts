import type { WorldVariable } from '@perspectra/world-pack/editor-fields'
import type { InteractionVariable } from '../managed/interactions.ts'
import { requireVariableValue } from '@perspectra/world-pack/editor-fields'
import { StatusState } from '../gameplay/status-state.ts'
import { managedStatusDeclaration } from '../gameplay/status-trigger.ts'
import { ruleSources } from './rule-source.ts'

type Variable = WorldVariable | InteractionVariable
const inherited = (v: Variable) => 'editable' in v && !v.editable
export type WorldValueCheck = (v: Variable, value: unknown, path: string) => void

/** One editor operation owns the validators. Handwritten schemas stay out of the project JSON.
 * Use the provider's implicit schema too, without running the initializer or creating a world. */
export function worldValues(root: string, variables: readonly Variable[]): WorldValueCheck {
  let scripted: StatusState | undefined, managed: StatusState | undefined
  return (variable, value, path) => {
    requireVariableValue(variable, value, path)
    try {
      if (inherited(variable)) {
        scripted ??= new StatusState({ statuses: ruleSources(root).definitions, operations: [] }, [], [])
        scripted.validateValue(variable.key, value)
      } else {
        managed ??= new StatusState(
          {
            statuses: variables
              .filter(v => !inherited(v))
              .map(v => ({
                ...managedStatusDeclaration(v),
                label: v.label,
              })),
            operations: [],
          },
          [],
          [],
        )
        managed.validateValue(variable.key, value)
      }
    } catch (cause) {
      throw new TypeError([path, (cause as Error).message].join(' › '), { cause })
    }
  }
}

export function checkInitialValues(variables: readonly Variable[], check: WorldValueCheck) {
  for (const variable of variables)
    if (!inherited(variable))
      check(
        variable,
        variable.initial,
        ('owner' in variable && variable.owner === 'character' ? 'character.' : 'world.') + variable.key + ' › 初值',
      )
}
