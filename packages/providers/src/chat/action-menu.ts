import Ajv from 'ajv'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue } from './value.ts'

type Binding = { actionType: 'move' | 'interact'; parameters: WorldJsonObject; schema?: WorldJsonObject }
export type ActionBindings = Readonly<Record<number, Binding>>

// Bind only required constants. Suggested values (notably empty message text) are not defaults.
// Preserve compound author constraints verbatim and let the original schema validate the expanded call.
function actionArguments(option: WorldJsonObject, target: WorldJsonValue) {
  const args = objectValue(option.arguments) ?? {}
  const schema = objectValue(option.argumentSchema)
  if (!schema) return { fixed: args, rule: {}, preset: args }
  const fields = objectValue(schema.properties)
  const fixed: Record<string, WorldJsonValue> = Object.create(null) as Record<string, WorldJsonValue>
  const targets: string[] = []
  const choices: string[] = []
  if (
    fields &&
    Array.isArray(schema.required) &&
    Object.keys(schema).every(k =>
      ['type', 'properties', 'required', 'additionalProperties', 'title', 'description'].includes(k),
    )
  ) {
    for (const name of schema.required) {
      if (typeof name !== 'string' || !Object.hasOwn(args, name)) continue
      const field = objectValue(fields[name])
      if (
        field &&
        typeof field.const !== 'object' &&
        field.const !== undefined &&
        field.const === args[name] &&
        Object.keys(field).every(k => ['type', 'const', 'enum'].includes(k)) &&
        (!Array.isArray(field.enum) || field.enum.includes(field.const))
      ) {
        fixed[name] = field.const
        if (field.const === target) targets.push(name)
        else choices.push(name)
      }
    }
  }
  const remaining = (source: WorldJsonObject) =>
    Object.fromEntries(Object.entries(source).filter(([key]) => !Object.hasOwn(fixed, key)))
  if (!Object.keys(fixed).length) return { fixed, rule: { argumentSchema: schema }, preset: args }
  return {
    fixed,
    rule: {
      ...(targets.length ? { targetFields: targets } : {}),
      ...(choices.length ? { choiceFields: choices } : {}),
      argumentSchema: {
        ...schema,
        properties: remaining(fields!),
        required: (schema.required as string[]).filter(k => !Object.hasOwn(fixed, k)),
      },
    },
    preset: Object.fromEntries(Object.entries(args).filter(([key]) => !targets.includes(key))),
  }
}

/** A role owns one numbering sequence. Retain only still offered choices. A number never changes meaning,
 * even across movement, a retry or overlapping preparations. Each call carries its own private bindings. */
export class ActionMenu {
  #last = new Map<string, number>()
  #next = 1

  // A role can temporarily return to a protocol without a numbered menu.
  withdraw() {
    this.#last.clear()
  }

  prepare(
    context: WorldJsonObject,
    canPerform: boolean,
    project?: (ref: WorldJsonValue | undefined, bindingId: WorldJsonValue | undefined) => { name: string } | undefined,
  ) {
    const actions: Record<number, Binding> = {}
    const current = new Map<string, number>()
    const rules: WorldJsonObject[] = []
    const groups: WorldJsonObject[] = []
    const character = objectValue(context.character)
    const visible = objectValue(context.items)?.current
    const items = Array.isArray(visible) ? visible.map(objectValue) : []
    const choose = (binding: Binding, source: WorldJsonObject) => {
      const key = JSON.stringify([character?.characterId, character?.locationId, binding.actionType, source])
      const number = current.get(key) ?? this.#last.get(key) ?? this.#next++
      current.set(key, number)
      actions[number] = binding
      return number
    }
    const byRule = new Map<string, WorldJsonValue[]>()
    for (const raw of Array.isArray(context.affordances) ? context.affordances : []) {
      const offer = objectValue(raw)
      if (!offer) continue
      if (offer.actionType === 'move' && Array.isArray(offer.destinations)) {
        if (!canPerform) continue
        const destinations = offer.destinations.map(value => {
          const place = objectValue(value)!
          const choice = choose({ actionType: 'move', parameters: { locationId: place.locationId! } }, place)
          return [choice, place.name ?? place.locationId!, place.locationId!]
        })
        groups.push({ actionType: 'move', destinations })
      } else if (offer.actionType === 'interact' && Array.isArray(offer.interactions)) {
        if (!canPerform) continue
        for (const value of offer.interactions) {
          const row = objectValue(value)!
          const {
            label,
            sourceBinding: _sourceBinding,
            offerId: _offerId,
            activityBinding: _activityBinding,
            toolProjection: _tool,
            targetRef,
            bindingId,
            definitionRef,
            arguments: _args,
            argumentSchema: _schema,
            ...metadata
          } = row
          const target = objectValue(targetRef)!
          const { fixed, rule, preset } = actionArguments(row, target.id!)
          const schema = objectValue(_schema)
          const choice = choose(
            {
              actionType: 'interact',
              parameters: {
                targetRef: targetRef!,
                bindingId: bindingId!,
                definitionRef: definitionRef!,
                arguments: fixed,
              },
              ...(schema ? { schema } : {}),
            },
            row,
          )
          const tool = project?.(definitionRef, bindingId)?.name
          const description: WorldJsonObject = {
            definition: objectValue(definitionRef)!.id!,
            targetKind: target.kind!,
            ...metadata,
            ...rule,
            ...(tool ? { tool } : {}),
          }
          const key = JSON.stringify(description)
          let options = byRule.get(key)
          if (!options) {
            options = []
            byRule.set(key, options)
            const ruleId = rules.push(description)
            groups.push({ actionType: 'interact', rule: ruleId, options })
          }
          const item = target.kind === 'entity' ? items.find(i => i?.entityId === target.id) : undefined
          const title =
            typeof item?.kind === 'string' && typeof label === 'string' && !label.includes(item.kind)
              ? label + '：' + item.kind
              : label
          options.push([
            choice,
            title ?? description.definition!,
            target.id!,
            ...(Object.keys(preset).length ? [preset] : []),
          ])
        }
      } else groups.push(offer)
    }
    if (canPerform) this.#last = current
    // Even far from the full list, keep every choice visible near the current stimulus.
    const index = groups.flatMap(group => {
      const entries = group.destinations ?? group.options
      if (!Array.isArray(entries) || !entries.length) return []
      const rule = rules[Number(group.rule) - 1]
      const title = rule ? (rule.medium ?? objectValue(rule.ui)?.label ?? rule.definition) : '移动'
      const ids = entries.map(([id]) => Number(id))
      const numbers =
        ids.length > 2 && ids.every((id, i) => id === ids[0]! + i) ? ids[0] + '–' + ids.at(-1) : ids.join(',')
      return [String(title) + ' ' + numbers]
    })
    return { actions, context: { ...context, actionRules: rules, affordances: groups, actionIndex: index } }
  }
}

export const menuNote =
  '当前只可选 context.affordances 中的编号 choice。移动 destinations 每行和交互 options 每行均为 [编号,名称,目标ID,可选参数提示]。移动成功只代表你抵达。' +
  '交互的 rule 从 1 起对应 context.actionRules。规则本身不授予行动。按该规则的 argumentSchema 填 arguments，自由文本自己写，枚举选列出的值。targetFields 和 choiceFields 由系统分别绑定目标和选项中的固定值，不填。没有参数契约时参数已固定，传空对象。受控结果以实际裁定为准。'

// Invalid alias, wrong tool, conflicting fixed argument or unexpected key must survive as a format error,
// including inside a batch. Never filter failed operations or silently accept a second full binding.
export function expandActionChoices(raw: WorldJsonValue, bindings: ActionBindings): WorldJsonValue {
  const value = objectValue(raw)
  if (!value) return raw
  function expand(op: WorldJsonObject): WorldJsonObject {
    const input = objectValue(op.parameters)
    const choice = input?.choice
    const binding = typeof choice === 'number' && Number.isSafeInteger(choice) ? bindings[choice] : undefined
    const invalid = { ...op, parameters: { choice: choice ?? null } }
    if (!input || !binding || binding.actionType !== op.actionType) return invalid
    const { parameters } = binding
    if (binding.actionType === 'move') return Object.keys(input).length === 1 ? { ...op, parameters } : invalid
    if (Object.keys(input).some(k => k !== 'choice' && k !== 'arguments')) return invalid
    const args = objectValue(input.arguments)
    const fixed = objectValue(parameters.arguments)!
    if (
      !args ||
      Object.keys(fixed).some(k => Object.hasOwn(args, k) && JSON.stringify(args[k]) !== JSON.stringify(fixed[k]))
    )
      return invalid
    const filled = { ...fixed, ...args }
    // Two choices may use the same binding but allow different inputs. The host's union
    // alone cannot tell which one was selected after the short number is removed.
    if (
      binding.schema
        ? !new Ajv({ strict: false }).validate(binding.schema, filled)
        : Object.keys(args).some(k => !Object.hasOwn(fixed, k))
    )
      return invalid
    return { ...op, parameters: { ...parameters, arguments: filled } }
  }
  if (value.decision === 'perform') return expand(value)
  if (!Array.isArray(value.ops)) return raw
  return {
    ...value,
    ops: value.ops.map(item => {
      const op = objectValue(item)
      return op?.kind === 'world_action' ? expand(op) : item
    }),
  }
}
