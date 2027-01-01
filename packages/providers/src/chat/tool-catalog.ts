/* oxlint-disable unicorn/no-thenable -- JSON Schema conditionals */
import { isMechanismOperation, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue, textValue } from './value.ts'
import { interactionKey, operationSchemas } from './wire.ts'
import { actionTools, abstainDeclaration, turnToolDeclarations, type ToolSpec } from './turn-proposal.ts'

export type TurnRequest = {
  readonly context: WorldJsonObject
  readonly toolProtocolMode?: import('./turn-proposal.ts').ToolProtocolMode
  readonly continuation: boolean
  readonly canPerform?: boolean
  readonly expressionOnly?: boolean
  readonly result?: WorldJsonObject
  readonly canContinueAfterPublish?: boolean
  readonly afterPublication?: boolean
  readonly canExpressBeforeAction?: boolean
}
export type Binding = {
  actionType: 'move' | 'interact'
  tool: string
  parameters: WorldJsonObject
  schema?: WorldJsonObject
}
type Entry = ToolSpec &
  (
    | { kind: 'query' | 'express' | 'mind_op' | 'abstain' }
    | { kind: 'world_action'; actionType: 'move' | 'interact'; defaultChoice?: number }
  )
export interface ToolCatalog {
  readonly entries: readonly Entry[]
  readonly singleDecision: boolean
  readonly bindings?: Readonly<Record<number, Binding>>
  readonly actions: Partial<Record<'move' | 'interact', WorldJsonObject>>
  readonly byReference?: Readonly<Record<string, WorldJsonObject>>
  readonly before?: WorldJsonObject
  readonly maximum: number
  readonly canRetire: boolean
  readonly parameters: WorldJsonObject
}
function immutable<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) immutable(v)
    Object.freeze(value)
  }
  return value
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
function operationTools(context: WorldJsonObject): Projection | undefined {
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
export class ChoiceSequence {
  #last = new Map<string, number>()
  #next = 1

  // A role can temporarily return to a protocol without a numbered menu.
  withdraw() {
    this.#last.clear()
  }

  number(context: WorldJsonObject, canPerform: boolean, project?: Projection) {
    const actions: Record<number, Binding> = {}
    const aliases = new Map<string, Alias & { defaultChoice?: number }>()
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
          const choice = choose(
            { actionType: 'move', tool: 'move', parameters: { locationId: place.locationId! } },
            place,
          )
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
          const alias = project?.(definitionRef, bindingId)
          const choice = choose(
            {
              actionType: 'interact',
              tool: alias?.name ?? 'interact',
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
          if (alias) {
            // Any second offer removes the shortcut, even if both use the same room.
            const here = target.kind === 'location' && textValue(target.id) && target.id === character?.locationId
            aliases.set(alias.name, here && !aliases.has(alias.name) ? { ...alias, defaultChoice: choice } : alias)
          }
          const tool = alias?.name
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
            groups.push({ actionType: 'interact', ...(tool && { tool }), rule: ruleId, options })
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
      const title = rule ? (rule.tool ?? rule.medium ?? objectValue(rule.ui)?.label ?? rule.definition) : '移动'
      const ids = entries.map(([id]) => Number(id))
      const numbers =
        ids.length > 2 && ids.every((id, i) => id === ids[0]! + i) ? ids[0] + '–' + ids.at(-1) : ids.join(',')
      return [String(title) + ' ' + numbers]
    })
    return { actions, aliases, context: { ...context, actionRules: rules, affordances: groups, actionIndex: index } }
  }
}

export const menuNote =
  '只可选当前候选中的编号 choice。移动 destinations 每行和交互 options 每行均为 [编号,名称,目标ID,可选参数提示]。移动成功只代表你抵达。' +
  '交互的 rule 从 1 起对应交互规则，使用规则标明的工具，未标明时用 interact。规则本身不授予行动。按该规则的 argumentSchema 填 arguments，自由文本自己写，枚举选列出的值。targetFields 和 choiceFields 由系统分别绑定目标和选项中的固定值，不填。没有参数契约时参数已固定，传空对象。受控结果以实际裁定为准。'

/** Equal bounds avoid this gateway returning a single numeric const or enum as a string. Host validation stays strict. */
export function equalBounds(value: WorldJsonValue): WorldJsonValue {
  if (Array.isArray(value)) return value.map(equalBounds)
  if (value === null || typeof value !== 'object') return value
  const { const: constant, enum: choices, ...fields } = value as WorldJsonObject
  const only = Array.isArray(choices) && choices.length === 1 ? choices[0] : constant
  if (typeof only === 'number') return { ...fields, minimum: only, maximum: only }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, equalBounds(item as WorldJsonValue)]))
}

/**
 * During an activity (a vote, a round of a game) the arguments carry a revision that changes every step, so the
 * tool cannot be stable anyway; there the author's argument schema still guides the model.
 */
function activityArguments(context: WorldJsonObject): WorldJsonObject | undefined {
  if (context.activity === undefined) return undefined
  const affordances = Array.isArray(context.affordances) ? (context.affordances as WorldJsonObject[]) : []
  const choices = (affordances.find(entry => entry.actionType === 'interact')?.interactions ?? []) as WorldJsonObject[]
  if (!Array.isArray(choices) || choices.length === 0 || choices.some(c => c.argumentSchema === undefined))
    return undefined
  const schemas = choices.map(choice => choice.argumentSchema as WorldJsonObject)
  return {
    type: 'object',
    additionalProperties: false,
    required: ((schemas[0]!.required as string[] | undefined) ?? []).filter(field =>
      schemas.every(schema => Array.isArray(schema.required) && (schema.required as string[]).includes(field)),
    ),
    properties: equalBounds(Object.assign({}, ...schemas.map(schema => schema.properties))),
  }
}

export type CatalogOptions = { frozen?: boolean; strict?: boolean; numbered?: boolean }
export function prepareCatalog(
  request: TurnRequest,
  sequence?: ChoiceSequence,
  { frozen = false, strict = false, numbered = !!sequence }: CatalogOptions = {},
) {
  const canPerform = request.canPerform ?? !request.continuation
  const singleDecision = request.context.activity !== undefined
  const native = !strict && request.toolProtocolMode === 'native_multi'
  const project = native && canPerform ? operationTools(request.context) : undefined
  const offers = request.context.affordances
  const interactions =
    sequence && Array.isArray(offers) && offers.some(group => objectValue(group)?.actionType === 'interact')
  const compact =
    numbered || project || (native && !singleDecision && (frozen || interactions))
      ? (sequence ?? new ChoiceSequence()).number(request.context, canPerform, project)
      : undefined
  const named = !!project
  const bindings = compact?.actions
  const habits = objectValue(request.context.mindPolicies)?.activeHabits
  const canRetire = !request.expressionOnly && !singleDecision && Array.isArray(habits) && habits.length > 0
  const maximum = Number(request.context.publicationCharacters ?? 2000)
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 16000)
    throw new TypeError('invalid publication character limit')
  const expression = request.context.expressionPolicy as WorldJsonObject | undefined
  const fixedSpeech = expression?.speech === 'choices'
  const choices = Array.isArray(expression?.speechChoices) ? expression.speechChoices : []
  const speechAllowed = expression?.speech !== 'none' && (!fixedSpeech || choices.length > 0)
  const narrationAllowed = expression?.narration !== false
  // The pack's stage declares this character's expressions; without any, nothing about them is shown or asked.
  const expressions = Array.isArray(request.context.expressions)
    ? request.context.expressions.filter((name): name is string => typeof name === 'string')
    : []
  const expressionSchema = expressions.length ? { expression: { type: 'string', enum: expressions } } : {}
  const speechChoices = fixedSpeech && speechAllowed ? { enum: choices } : undefined

  const entries: Entry[] = [
    { kind: 'abstain', ...abstainDeclaration, schema: { type: 'object', properties: {}, additionalProperties: false } },
  ]
  const express: WorldJsonObject | undefined =
    speechAllowed || narrationAllowed
      ? {
          type: 'object',
          additionalProperties: false,
          required: ['segments'],
          properties: {
            endTurn: {
              type: 'boolean',
              description: '本次表达后结束本次唤醒填 true。还要主动行动填 false。仅最后一项表达可结束。',
            },
            // The same choices whoever is present: the people a character can address are in
            // context.scene, and the host delivers only to those present, so the tools stay a stable prefix.
            scope: {
              type: 'string',
              enum: ['scene_public', 'direct', 'private', 'self'],
              description:
                '本次表达的受众：scene_public 公开；direct 仅指定对象；private 指定对象收到内容、旁观者只知道发生交流；self 仅自己。direct/private 必须填写非空 addresseeIds，scene_public/self 不填或留空。',
            },
            addresseeIds: {
              type: 'array',
              uniqueItems: true,
              items: { type: 'string' },
              description: '只填当前场景中除你以外的角色 characterId。',
            },
            segments: {
              type: 'array',
              minItems: 1,
              maxItems: fixedSpeech && !narrationAllowed ? 1 : maximum,
              description:
                `按发生顺序排列的表达片段；所有 text 合计最多 ${maximum} 字符。` +
                (fixedSpeech ? '对白只能从固定对白列表原样选一句，最多一个 speech 片段。' : ''),
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'text'],
                properties: {
                  type: {
                    type: 'string',
                    enum: [...(speechAllowed ? ['speech'] : []), ...(narrationAllowed ? ['narration'] : [])],
                  },
                  text: {
                    type: 'string',
                    minLength: 1,
                    maxLength: maximum,
                    ...(!narrationAllowed ? speechChoices : {}),
                  },
                  ...expressionSchema,
                },
                ...(speechChoices && narrationAllowed
                  ? {
                      if: { properties: { type: { const: 'speech' } }, required: ['type'] },
                      then: { properties: { text: speechChoices } },
                    }
                  : {}),
              },
            },
          },
          allOf: [
            {
              if: { required: ['scope'], properties: { scope: { enum: ['direct', 'private'] } } },
              then: { required: ['addresseeIds'], properties: { addresseeIds: { minItems: 1 } } },
            },
            {
              if: { required: ['scope'], properties: { scope: { enum: ['scene_public', 'self'] } } },
              then: { properties: { addresseeIds: { maxItems: 0 } } },
            },
          ],
        }
      : undefined
  if (express) entries.push({ kind: 'express', name: 'express', description: actionTools.express, schema: express })
  const locationId = { type: 'string', description: '当前可达目的地的目标ID。' }
  const parameters: WorldJsonObject = compact
    ? {
        type: 'object',
        additionalProperties: false,
        properties: {
          choice: { type: 'integer', minimum: 1, description: '当前候选中本步对应操作的编号。' },
          arguments: {
            type: 'object',
            description: native
              ? '按当前交互规则填业务参数，没有参数时省略。'
              : '仅 interact 填，按交互规则的 argumentSchema 填值。无须填值时传 {}。',
          },
        },
        description: 'move 只填 choice，interact 填 choice 和 arguments。',
      }
    : {
        type: 'object',
        additionalProperties: false,
        properties: {
          locationId,
          targetRef: {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'id'],
            properties: { kind: { type: 'string' }, id: { type: 'string' } },
          },
          bindingId: { type: 'string' },
          definitionRef: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'version'],
            properties: { id: { type: 'string' }, version: { type: 'integer' } },
          },
          arguments: activityArguments(request.context) ?? {
            type: 'object',
            description:
              '有 argumentSchema 时按约束填值，自由文本填实际内容。没有 argumentSchema 时照用所选项的 arguments。',
          },
        },
        description:
          'move 只填 locationId。interact 从当前候选的同一个选项复制 targetRef、bindingId、definitionRef，再按该选项的约束填写 arguments。',
      }
  const fields = parameters.properties as WorldJsonObject
  const actions: ToolCatalog['actions'] = {}
  let byReference: ToolCatalog['byReference']
  if (canPerform && !compact)
    for (const { actionType, parameters, byReference: offered } of operationSchemas(request.context.affordances)) {
      if (
        singleDecision &&
        (request.toolProtocolMode === 'native_multi' || request.toolProtocolMode === 'batch_single') &&
        actionType === 'move' &&
        !(request.context.affordances as WorldJsonObject[] | undefined)?.some(a => a.actionType === 'move')
      )
        continue
      if (offered) byReference = offered
      actions[actionType] = parameters
    }
  const visible = compact?.aliases ?? new Map<string, Alias>()
  const offeredActions = Object.values(bindings ?? {})
  for (const actionType of ['move', 'interact'] as const) {
    const keys =
      actionType === 'move'
        ? [numbered ? 'choice' : 'locationId']
        : compact
          ? ['choice', 'arguments']
          : ['targetRef', 'bindingId', 'definitionRef', 'arguments']
    const schema = {
      type: 'object',
      additionalProperties: false,
      required: native && bindings && actionType === 'interact' ? ['choice'] : keys,
      properties: Object.fromEntries(keys.map(k => [k, k === 'locationId' ? locationId : fields[k]!])),
    }
    if (bindings && offeredActions.some(b => b.actionType === actionType)) actions[actionType] = schema
    const generic = bindings ? offeredActions.some(b => b.tool === actionType) : !!actions[actionType]
    if (generic || (!named && !singleDecision))
      entries.push({ kind: 'world_action', actionType, name: actionType, description: actionTools[actionType], schema })
  }
  if (canRetire || (frozen && !named && !singleDecision))
    entries.push({
      kind: 'mind_op',
      name: 'retire_habit',
      description: actionTools.retire_habit,
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['habitId'],
        properties: {
          habitId: {
            type: 'string',
            minLength: 1,
            description: '要停用的当前习惯的 habitId。',
          },
          expectedVersion: {
            type: 'integer',
            minimum: 1,
            description: '可填当前习惯的版本号。',
          },
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: 240,
            description: '可填自己停用习惯的私下理由。',
          },
        },
      },
    })
  if (!singleDecision)
    for (const { name, description, schema } of (request.context.turnQueries ?? []) as ToolSpec[])
      entries.push({ kind: 'query', name, description, schema })
  for (const name of [...visible.keys()].sort()) {
    entries.push({
      kind: 'world_action',
      actionType: 'interact',
      ...visible.get(name)!,
      schema: { ...actions.interact!, required: [], description: '仅有一个候选且目标为当前地点时可省略 choice。' },
    })
  }
  let before: WorldJsonObject | undefined
  if (request.canExpressBeforeAction && !singleDecision && express) {
    const { endTurn: _end, ...properties } = express.properties as WorldJsonObject
    before = { ...express, properties }
  }
  const catalog: ToolCatalog = immutable(
    structuredClone({
      entries,
      actions,
      parameters,
      singleDecision,
      canRetire,
      maximum,
      ...(before ? { before } : {}),
      ...(bindings ? { bindings } : {}),
      ...(byReference ? { byReference } : {}),
    }),
  )
  return {
    catalog,
    context: compact?.context ?? request.context,
    maximum,
    expressions,
    fixedSpeech,
    narrationAllowed,
    named,
  }
}

export function actionContract(catalog: ToolCatalog, action: 'move' | 'interact', input?: WorldJsonObject) {
  if (action === 'interact' && input && catalog.byReference) return catalog.byReference[interactionKey(input)]
  return catalog.actions[action]
}

export const choiceHint = '请核对当前工具、目标和参数规则。只使用本步有效的 choice 或目的地，禁止修改固定值。'
/** Accept only a binding from this window. Apply the selected author's exact contract once. */
export function bindChoice(
  catalog: ToolCatalog,
  op: WorldJsonObject,
  validate: (schema: WorldJsonObject, fields: WorldJsonObject) => void,
): WorldJsonObject {
  const input = objectValue(op.parameters)
  const choice = input?.choice
  const binding = typeof choice === 'number' && Number.isSafeInteger(choice) ? catalog.bindings?.[choice] : undefined
  if (!input || !binding || binding.actionType !== op.actionType) throw new TypeError(choiceHint)
  const { parameters } = binding
  if (binding.actionType === 'move') {
    if (Object.keys(input).length !== 1) throw new TypeError(choiceHint)
    return { ...op, parameters }
  }
  const args = objectValue(input.arguments)
  const fixed = objectValue(parameters.arguments)!
  if (
    !args ||
    Object.keys(input).length !== 2 ||
    Object.keys(args).some(k =>
      Object.hasOwn(fixed, k) ? JSON.stringify(args[k]) !== JSON.stringify(fixed[k]) : !binding.schema,
    )
  )
    throw new TypeError(choiceHint)
  const filled = { ...fixed, ...args }
  if (binding.schema) validate(binding.schema, filled)
  return { ...op, parameters: { ...parameters, arguments: filled } }
}
