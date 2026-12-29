import type { AutonomyTrigger, StatusDefinition } from '@perspectra/sdk/contracts'
import type { InteractionVariable } from '../managed/interactions.ts'
import { StatusState } from './status-state.ts'

type Declaration = Pick<StatusDefinition, 'key' | 'type'> & Partial<Pick<StatusDefinition, 'schema'>>

/** Match the schema materialized by the editor's managed status suffix, including enum choices. */
export function managedStatusDeclaration(variable: InteractionVariable) {
  return {
    key: variable.key,
    type: variable.type,
    owner: variable.owner ?? ('public' as const),
    alwaysKnown: variable.owner !== 'character' && variable.alwaysKnown !== false,
    ...(variable.locations ? { locations: variable.locations } : {}),
    ...(variable.bar === undefined ? {} : { bar: variable.bar }),
    ...(variable.playerTruth === undefined ? {} : { playerTruth: variable.playerTruth }),
    ...(variable.options ? { schema: { type: 'string', enum: [...variable.options] } } : {}),
  }
}

/** Validate declarations at save/open, never while deciding whom to wake. */
export function validateStatusTriggers(
  roles: readonly { characterId?: string; triggers: readonly AutonomyTrigger[] }[],
  declarations: readonly Declaration[],
  options: {
    allowUnknown?: boolean
    provider?: Pick<StatusState, 'statuses' | 'validateValue'> | undefined
  } = {},
): void {
  if (!roles.length) return
  const states = new Map<string, Declaration>()
  for (const declaration of declarations) if (!states.has(declaration.key)) states.set(declaration.key, declaration)
  const validators = new Map<string, Pick<StatusState, 'validateValue'>>()
  if (options.provider) for (const state of options.provider.statuses) validators.set(state.key, options.provider)
  for (const role of roles)
    for (const trigger of role.triggers) {
      if (!('statusKey' in trigger)) continue
      const key = trigger.statusKey
      const definition = states.get(key)
      const path = [role.characterId, key].filter(Boolean).join(' › ')
      if (!definition) {
        if (options.allowUnknown) continue
        throw new TypeError('自主触发引用了未声明的状态：' + path)
      }
      for (const side of ['from', 'to'] as const) {
        if (trigger[side] === undefined) continue
        let validator = validators.get(key)
        if (!validator) {
          // Preflight individual fields, without running script initializers or constructing a second world.
          const { type, schema } = definition
          validator = new StatusState(
            { statuses: [{ key, label: key, owner: 'public', type, ...(schema ? { schema } : {}) }], operations: [] },
            [],
            [],
          )
          validators.set(key, validator)
        }
        try {
          validator.validateValue(key, trigger[side])
        } catch (cause) {
          throw new TypeError('自主触发值不符合状态声明：' + path + ' › ' + side, { cause })
        }
      }
    }
}
