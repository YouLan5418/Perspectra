import { isMechanismOperation, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { ActionBindings } from './action-menu.ts'
import { turnToolDeclarations, type ToolSpec } from './turn-proposal.ts'
import { objectValue, textValue } from './value.ts'

/** Private, serializable routing for one prepared request and its format retry. */
export interface TurnToolPlan {
  readonly routes: readonly { readonly name: string; readonly choices: readonly number[] }[]
  readonly queryNames: readonly string[]
  readonly singleDecision: boolean
}

type Alias = Pick<ToolSpec, 'name' | 'description'>
type Projection = (definition: WorldJsonValue | undefined, bindingId: WorldJsonValue | undefined) => Alias | undefined
const reserved = turnToolDeclarations().map(tool => tool.name)

function refKey(definition: WorldJsonValue | undefined, bindingId: WorldJsonValue | undefined) {
  const ref = objectValue(definition)
  // The same short ID can denote a registered business operation and a local control in one menu.
  const control = typeof ref?.id === 'string' && isMechanismOperation(ref.id, bindingId)
  return JSON.stringify([ref?.id, ref?.version, control])
}

// Resolve collisions before numbering. No first-wins dependence on the order of the visible targets.
export function operationTools(context: WorldJsonObject): Projection | undefined {
  const aliases = new Map<string, Alias>()
  const owners = new Map<string, string>()
  const blocked = new Set(reserved)
  for (const query of Array.isArray(context.turnQueries) ? context.turnQueries : []) {
    const name = textValue(objectValue(query)?.name)
    if (name) blocked.add(name)
  }
  for (const value of Array.isArray(context.affordances) ? context.affordances : []) {
    const group = objectValue(value)
    if (group?.actionType !== 'interact' || !Array.isArray(group.interactions)) continue
    for (const entry of group.interactions) {
      const option = objectValue(entry)
      const hint = objectValue(option?.toolProjection)
      const ref = objectValue(option?.definitionRef)
      if (!hint || !ref || typeof ref.id !== 'string' || !Number.isSafeInteger(ref.version)) continue
      if (hint.presentation !== 'native' && hint.presentation !== 'auto') continue
      const name = hint.name ?? (hint.presentation === 'native' ? ref.id.replaceAll(':', '_') : undefined)
      if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(name)) continue
      const key = refKey(ref, option?.bindingId)
      const owner = owners.get(name)
      if (owner !== undefined && owner !== key) blocked.add(name)
      const prior = aliases.get(key)
      if (prior && prior.name !== name) {
        blocked.add(prior.name)
        blocked.add(name)
      }
      owners.set(name, key)
      aliases.set(key, { name, description: textValue(hint.description) ?? '按当前规则执行对应交互。' })
    }
  }
  for (const [key, alias] of aliases) if (blocked.has(alias.name)) aliases.delete(key)
  return aliases.size ? (definition, bindingId) => aliases.get(refKey(definition, bindingId)) : undefined
}

// Only static names, descriptions and a stable parameter shape enter the tool prefix.
// The menu holds actual binding parameters and the single source of valid choice numbers.
export function createTurnToolPlan(
  projection: Projection,
  actions: ActionBindings,
  tools: readonly ToolSpec[],
  context: WorldJsonObject,
) {
  const singleDecision = context.activity !== undefined
  const interact = tools.find(t => t.name === 'interact')!
  const named = new Map<string, { tool: ToolSpec; choices: number[] }>()
  let generic = false
  let move = false
  for (const [number, binding] of Object.entries(actions)) {
    if (binding.actionType === 'move') {
      move = true
      continue
    }
    const alias = projection(binding.parameters.definitionRef, binding.parameters.bindingId)
    if (!alias) {
      generic = true
      continue
    }
    const row = named.get(alias.name) ?? { tool: { ...alias, schema: interact.schema }, choices: [] as number[] }
    row.choices.push(Number(number))
    named.set(alias.name, row)
  }
  const routes = [...named.keys()].sort().map(name => ({ name, choices: named.get(name)!.choices }))
  const queryNames = singleDecision ? [] : ((context.turnQueries ?? []) as ToolSpec[]).map(t => t.name)
  const turnToolPlan: TurnToolPlan = { singleDecision, routes, queryNames }
  const supported = tools.filter(tool => {
    if (tool.name === 'interact') return generic
    if (tool.name === 'move') return move
    if (tool.name === 'express') return !!objectValue(tool.schema.properties)?.segments
    return !singleDecision
  })
  return { turnToolPlan, tools: [...supported, ...routes.map(route => named.get(route.name)!.tool)] }
}
