import { gameplaySections } from '../contexts/gameplay-text.ts'
import type { CallInspection } from './request-inspector.ts'

import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'

import { objectValue as object, textValue as text } from './value.ts'

/**
 * One message as the Host assembled it, or as an endpoint accepts it. Roles stay strings: which roles an
 * endpoint knows is the endpoint's business, and the only mapping this adapter makes is the one below.
 */
export interface ChatMessage {
  readonly role: string
  readonly content: string
}

// Private review grants stay local and never become part of the serialized call.
export const attentionGrants = new WeakMap<ChatCall, () => boolean>()

export type RequestSection = { name: string; start: number; end: number }
export type RenderedRequest = {
  input: WorldJsonObject & { context: WorldJsonObject }
  sections: RequestSection[]
  notes?: [number, string][]
  /** JSON row coordinates for engine-owned recording marks, never inferred from author text. */
  rows?: { history: number[]; stimulus: number[] }
  boundaries?: number[]
}

const labels = new Map(
  Object.entries({
    character: '身份',
    history: '按发生顺序',
    criticalHistory: '早期通知摘录',
    knowledge: '可用知识',
    gameplay: '玩法名录',
    gameplayValues: '玩法状态',
    knownStatusNote: '状态说明',
    communicationInstruction: '交流说明',
    actionRules: '交互规则',
    autonomy: '自主活动',
    expressions: '表情',
    turnQueries: '可用查询',
    cognition: '主观认知',
    claims: '看法',
    goals: '目标',
    understandings: '个人理解',
    memories: '回忆',
    mindPolicies: '习惯与关注',
    locationId: '当前位置',
    scene: '现场',
    knownStatus: '已确认状态',
    knownComponents: '已知对象与地点属性',
    statusChanges: '状态差异（上次行动所知，首次以初始状态为准；重新确认无法确定变化时间）',
    items: '物品',
    activity: '当前活动',
    expressionPolicy: '表达许可',
    affordances: '当前候选',
    actionExplanations: '操作说明',
    actionIndex: '候选编号',
    recentExecutionEvidence: '近期执行证据',
    operationReceipts: '本次回执',
    turnLimits: '剩余额度',
    publicationCharacters: '表达字数上限',
    remainingReadSteps: '剩余读取次数',
    stimulus: '本次刺激',
    result: '上次结果',
    currentSceneAfterMove: '抵达后现场',
    turnInstructions: '本步许可',
    continuation: '继续处理',
    canPerform: '可申请行动',
    canContinueAfterPublish: '表达后可继续',
    afterPublication: '已发表表达',
    canExpressBeforeAction: '可先表达再行动',
    expressionOnly: '仅限表达',
    toolProtocolMode: '调用方式',
  }),
)
const reference = ['knowledge', 'knownStatusNote', 'communicationInstruction', 'autonomy', 'expressions']
const current = [
  'cognition',
  'claims',
  'goals',
  'understandings',
  'memories',
  'mindPolicies',
  'locationId',
  'knownStatus',
  'knownComponents',
  'statusChanges',
  'items',
  'scene',
  'activity',
  'expressionPolicy',
  'turnQueries',
  'actionRules',
  'affordances',
  'actionExplanations',
  'actionIndex',
  'recentExecutionEvidence',
  'operationReceipts',
  'turnLimits',
]
const plain = (value: WorldJsonValue) => (typeof value === 'string' && value.length ? value : JSON.stringify(value))

function describe(name: string, value: WorldJsonValue) {
  if (!labels.has(name)) return JSON.stringify(value)
  const record = object(value)
  // Inspection retains the explicit per-row custody label. On the wire the
  // shared rule interprets holderId in current and lastObserved separately.
  if (
    name === 'items' &&
    record?.narrativeBoundaryNote &&
    Array.isArray(record.current) &&
    Array.isArray(record.lastObserved)
  ) {
    const facts = (row: WorldJsonValue) => {
      const item = object(row)
      if (!item || !('narrativeBoundary' in item)) return row
      const { narrativeBoundary: _label, ...rest } = item
      return rest
    }
    const { narrativeBoundaryNote, current, lastObserved, ...other } = record
    return JSON.stringify({
      narrativeBoundaryNote,
      current: current.map(facts),
      lastObserved: lastObserved.map(facts),
      ...other,
    })
  }
  if (name === 'knowledge' && Array.isArray(record?.entries)) {
    const { entries, ...rest } = record
    return (
      [
        ...(Object.keys(rest).length ? [JSON.stringify(rest)] : []),
        ...entries
          .toSorted((a, b) => {
            const x = String(object(a)?.documentId),
              y = String(object(b)?.documentId)
            return x < y ? -1 : x > y ? 1 : 0
          })
          .map(entry => {
            const row = object(entry)
            if (!row || typeof row.content !== 'string') return plain(entry)
            const { content, ...source } = row
            return JSON.stringify(source) + '\n' + content
          }),
      ].join('\n') || '无'
    )
  }
  if (record && ['character', 'cognition', 'scene'].includes(name)) {
    return (
      Object.entries(record)
        .map(([key, v]) => key + ' = ' + plain(v))
        .join('\n') || '无'
    )
  }
  if (Array.isArray(value)) return value.map(plain).join('\n') || '无'
  return plain(value)
}

/** Emit UTF-16 ranges as we write. The structured grant stays on the local call. */
export function renderRequest(
  input: RenderedRequest['input'],
  notes: [number, string][] = [],
  appendOnly = false,
  baselineRows?: number,
  beforeDelta: readonly string[] = [],
) {
  const { context, ...stage } = input
  const sections: RequestSection[] = []
  const rows = { history: [] as number[], stimulus: [] as number[] }
  const written = new Set<string>()
  let content = ''
  function field(name: string, value = context[name], body?: string, delta = false) {
    if (value === undefined || (written.has(name) && !delta)) return
    written.add(name)
    const heading = delta ? '【新增经历】' : (labels.get(name) ?? name)
    content += '\n'
    if (name !== 'history') content += heading + '\n'
    const start = content.length
    if (name === 'history') content += heading
    if ((name === 'history' || name === 'stimulus') && Array.isArray(value) && value.length) {
      for (const [i, row] of value.entries()) {
        if (i || name === 'history') content += '\n'
        const item = object(row)
        const history =
          name === 'history' && (item?.kind === 'observed' || item?.kind === 'self') && item.content !== undefined
        if (history) content += item.kind === 'self' ? '自己发表 · ' : '观察 · '
        const event = history ? item.content : row
        const data = object(event)
        const inner = object(data?.content)
        rows[name].push(content.length)
        if (
          data &&
          inner &&
          Object.keys(data).length === 1 &&
          Object.keys(inner).length === 1 &&
          typeof (inner.eventNotice ?? inner.text) === 'string'
        )
          content += plain((inner.eventNotice ?? inner.text)!)
        else content += JSON.stringify(event)
      }
    } else if (name === 'turnQueries' && stage.toolProtocolMode === 'native_multi' && Array.isArray(value)) {
      // The native tools already carry the descriptions and parameter schemas.
      content += value.map(query => text(object(query)?.name) ?? plain(query)).join('、') || '无'
    } else if (name !== 'history' || !Array.isArray(value)) content += body ?? describe(name, value)
    sections.push({ name: delta ? 'historyDelta' : name, start, end: content.length })
  }
  const boundaries = [0]
  if (!appendOnly) content += '【角色档案】'
  field('character')
  boundaries.push(content.length)
  content += appendOnly ? '【新增经历】' : '\n【经历原文】'
  field('criticalHistory')
  // Keep a single authorized history and its row offsets, even when its two
  // parts straddle the current reference material on the wire.
  const history = Array.isArray(context.history) ? context.history : undefined
  const split = baselineRows !== undefined && history && baselineRows < history.length
  field('history', split ? history.slice(0, baselineRows) : context.history)
  boundaries.push(content.length)
  if (!appendOnly) content += '\n【本次资料】'
  for (const key of reference) field(key)
  const gameplay =
    context.gameplay === undefined
      ? undefined
      : gameplaySections(context.gameplay, object(context.character)?.characterId)
  if (gameplay) field('gameplay', context.gameplay, gameplay.roster)
  boundaries.push(content.length)
  content += '\n【当前处境】'
  // Only the order is frozen. Every value, including the permitted menu, is read
  // from this decision's context and stays in the current-situation segment.
  for (const key of beforeDelta) field(key)
  if (split) {
    field('history', history.slice(baselineRows), undefined, true)
    content += '\n【当前处境（续）】'
  }
  for (const key of current) field(key)
  for (const key of Object.keys(context)) if (key !== 'stimulus') field(key)
  for (const [key, v] of Object.entries(stage)) field(key, v, typeof v === 'boolean' ? (v ? '是' : '否') : undefined)
  if (gameplay?.current) field('gameplayValues', gameplay.current)
  field('stimulus')
  return { content, rendered: { input, sections, notes, rows, boundaries } }
}

/** One prepared call: the messages to send, the JSON Schema the answer is bound to, and what to ask for. */
export interface ChatCall {
  readonly rendered?: RenderedRequest
  /** Private to one prepared decision, including its format retry. Never transmitted. */
  readonly catalog?: import('./tool-catalog.ts').ToolCatalog
  readonly historySeqs?: readonly number[]
  readonly formatRepair?: boolean
  readonly toolProtocolMode?: 'native_multi' | 'batch_single'
  readonly tools?: readonly import('./turn-proposal.ts').ToolSpec[]
  readonly inspection?: CallInspection
  readonly messages: readonly ChatMessage[]
  readonly schema: WorldJsonObject
  readonly description: string
  readonly maxOutputTokens?: number
  readonly purpose?: 'reflection'
}

/**
 * The Host's context uses a `developer` segment for the character-controller contract; the endpoints this
 * adapter talks to know system, user, assistant and tool. That mapping is the adapter's business and not
 * the world's: nothing about what the model is told changes, only which role carries it. Every other
 * message passes through as it was assembled.
 */
export function chatMessages(messages: readonly ChatMessage[]): readonly ChatMessage[] {
  return messages.map(message =>
    message.role === 'developer' ? { role: 'system', content: message.content } : message,
  )
}

interface OfferedAffordance {
  readonly actionType?: unknown
  readonly interactions?: readonly WorldJsonObject[]
  /** Where a `move` may go, as the world stated it, one entry per location. */
  readonly destinations?: readonly WorldJsonObject[]
}

/** Movement's own request shape: a place, named. */
const MOVE_PARAMETERS: WorldJsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['locationId'],
  properties: { locationId: { type: 'string', minLength: 1 } },
}

/**
 * Where a move may go: the world's own destinations, as a closed set. A model left to name a place it was
 * never shown names one that does not exist, and the world refuses the call after it was paid for. The names
 * travel in the description, because an id is what the request needs and the name is what a model chooses by.
 */
function moveParameters(offer: OfferedAffordance | undefined): WorldJsonObject {
  const places = (offer?.destinations ?? []).flatMap(entry => {
    const locationId = text(entry.locationId)
    return locationId === undefined ? [] : [{ locationId, name: text(entry.name) }]
  })
  if (places.length === 0) return MOVE_PARAMETERS
  return {
    type: 'object',
    additionalProperties: false,
    required: ['locationId'],
    properties: {
      locationId: {
        type: 'string',
        enum: places.map(place => place.locationId),
        description: places
          .map(place => (place.name === undefined ? place.locationId : `${place.locationId} (${place.name})`))
          .join(', '),
      },
    },
  }
}

/** A `const` for a value the Host stated, and nothing where it stated none. */
function constOf(value: WorldJsonValue | undefined): WorldJsonObject {
  return value === undefined ? {} : { const: value }
}

/** One offered interaction option, as an exact choice: every const here is the Host's own answer. */
function optionSchema(choice: WorldJsonObject): WorldJsonObject {
  const targetRef = object(choice.targetRef) ?? {}
  const definitionRef = object(choice.definitionRef) ?? {}
  const argumentsValue = object(choice.arguments) ?? {}
  const argumentKeys = Object.keys(argumentsValue)
  return {
    type: 'object',
    additionalProperties: false,
    required: ['targetRef', 'bindingId', 'definitionRef', 'arguments'],
    properties: {
      targetRef: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'id'],
        properties: {
          kind: { type: 'string', ...constOf(targetRef.kind) },
          id: { type: 'string', ...constOf(targetRef.id) },
        },
      },
      bindingId: { type: 'string', ...constOf(choice.bindingId) },
      definitionRef: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'version'],
        properties: {
          id: { type: 'string', ...constOf(definitionRef.id) },
          version: { type: 'integer', ...constOf(definitionRef.version) },
        },
      },
      arguments: object(choice.argumentSchema) ?? {
        type: 'object',
        additionalProperties: false,
        ...(argumentKeys.length === 0
          ? {}
          : {
              required: argumentKeys,
              properties: Object.fromEntries(
                argumentKeys.map(key => [key, { type: typeof argumentsValue[key], ...constOf(argumentsValue[key]) }]),
              ),
            }),
      },
    },
  }
}

/**
 * One prepared interpretation call. The Host's intent request already carries the JSON Schema its own
 * binder validates against, so the adapter renders the request as messages and hands that schema over
 * unchanged: the semantics belong to the Host, the formatting to the adapter.
 */
export function intentCall(request: WorldJsonObject): ChatCall {
  const contract = text(request.contract) ?? ''
  const schema = object(request.responseSchema)
  if (schema === undefined) throw new TypeError('player intent request carries no response schema')
  return {
    messages: [
      { role: 'system', content: `${contract} Answer by returning the registered tool payload only.` },
      {
        role: 'user',
        content: JSON.stringify({
          sourceText: text(request.sourceText) ?? '',
          affordances: Array.isArray(request.affordances) ? request.affordances : [],
        }),
      },
    ],
    schema,
    description: 'Select the exact affordances this player input addresses, preserving source order.',
  }
}

// Route by the authorized reference. The contract still checks version, fixed arguments and all other fields.
export function interactionKey(fields: WorldJsonObject) {
  const target = object(fields.targetRef)
  return JSON.stringify([fields.bindingId, target?.kind, target?.id, object(fields.definitionRef)?.id])
}

/** Parameters offered to the current single-character perform tool, in stable move/interact order. */
export function operationSchemas(affordances: WorldJsonValue | undefined): readonly {
  readonly actionType: 'move' | 'interact'
  readonly parameters: WorldJsonObject
  readonly byReference?: Readonly<Record<string, WorldJsonObject>>
}[] {
  const entries = Array.isArray(affordances) ? affordances.map(object) : []
  const move = entries.find(entry => entry?.actionType === 'move')
  const interactions = entries.find(entry => entry?.actionType === 'interact')?.interactions
  const groups = new Map<string, WorldJsonObject[]>()
  const steps = (Array.isArray(interactions) ? (interactions as WorldJsonObject[]) : []).map(choice => {
    const key = interactionKey(choice)
    const schema = optionSchema(choice)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(schema)
    return schema
  })
  const contract = (rows: WorldJsonObject[]) => (rows.length === 1 ? rows[0]! : { oneOf: rows })
  const byReference = Object.fromEntries(Array.from(groups, ([key, rows]) => [key, contract(rows)]))
  return [
    { actionType: 'move', parameters: moveParameters(move as OfferedAffordance | undefined) },
    ...(steps.length === 0 ? [] : [{ actionType: 'interact' as const, parameters: contract(steps), byReference }]),
  ]
}
