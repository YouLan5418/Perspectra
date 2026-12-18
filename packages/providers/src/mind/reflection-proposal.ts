import Ajv from 'ajv'
import type { LlmCall } from '@perspectra/sdk'
import {
  COMMITMENT_STATUSES,
  GOAL_STATUSES,
  OPEN_LOOP_STATUSES,
  RELATIONSHIP_STATUSES,
  RELATIONSHIP_TYPES,
  TENSION_STATUSES,
  canonicalizeWorldJson,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { reflectionObject } from './reflection-triggers.ts'

export const statuses = {
  'character-goal': GOAL_STATUSES,
  'relationship-attitude': RELATIONSHIP_STATUSES,
  commitment: COMMITMENT_STATUSES,
  'inner-tension': TENSION_STATUSES,
  'open-loop': OPEN_LOOP_STATUSES,
} as const
type Kind = keyof typeof statuses
export type Proposal = {
  kind: Kind
  text: string
  evidenceSeq: number
  recordId?: string
  status: string
  target?: string
  attitude?: (typeof RELATIONSHIP_TYPES)[number]
  counterpoint?: string
  strengthPermille?: number
  confidencePermille?: number
}
const updates: WorldJsonObject = {
  type: 'array',
  maxItems: 5,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['kind', 'text', 'evidenceSeq', 'status'],
    properties: {
      kind: { enum: Object.keys(statuses) },
      text: { type: 'string', minLength: 1, maxLength: 180 },
      evidenceSeq: { type: 'integer', minimum: 1 },
      status: { enum: [...new Set(Object.values(statuses).flat())] },
      recordId: { type: 'string', maxLength: 256 },
      target: { type: 'string', maxLength: 256 },
      attitude: { enum: RELATIONSHIP_TYPES },
      counterpoint: { type: 'string', minLength: 1, maxLength: 180 },
      strengthPermille: { type: 'integer', minimum: 1, maximum: 1000 },
      confidencePermille: { type: 'integer', minimum: 0, maximum: 1000 },
    },
  },
}
type HabitProposal = {
  habitId: string
  version: number
  summary: string
  trigger: WorldJsonObject
  actionTemplate: WorldJsonObject
  evidenceSeq: number
}
const habit: WorldJsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['habitId', 'version', 'summary', 'trigger', 'actionTemplate', 'evidenceSeq'],
  properties: {
    habitId: { type: 'string', minLength: 1, maxLength: 240 },
    version: { type: 'integer', minimum: 1 },
    summary: { type: 'string', minLength: 1, maxLength: 240 },
    trigger: { type: 'object', minProperties: 1 },
    actionTemplate: { type: 'object', minProperties: 1 },
    evidenceSeq: { type: 'integer', minimum: 1 },
  },
}
const identity = (description: string): WorldJsonObject => ({ type: 'string', minLength: 1, description })
const positive = (description: string): WorldJsonObject => ({ type: 'integer', minimum: 1, description })
const nonnegative = (description: string): WorldJsonObject => ({ type: 'integer', minimum: 0, description })
const interactionFields = {
  bindingId: identity('从角色当前可用交互中选择的绑定 ID'),
  definitionId: identity('交互定义 ID'),
  version: nonnegative('交互定义版本'),
  entityId: identity('交互对象 ID'),
}
const interactionKeys = ['kind', 'bindingId', 'definitionId', 'version', 'entityId']
// OpenAPI-compatible gateways can drop fields from an unnamed object. Keep the active
// protocol explicit and flat; Core still checks authorization, supported plans and time windows.
const automaticHabit: WorldJsonObject = {
  ...habit,
  properties: {
    ...(habit.properties as WorldJsonObject),
    trigger: {
      type: 'object',
      additionalProperties: false,
      required: ['period', 'from', 'until'],
      properties: {
        period: positive('逻辑时间周期长度'),
        from: nonnegative('周期内窗口起点，含本刻；整周期填 0'),
        until: positive('周期内窗口终点，不含本刻；整周期填 period'),
        maxPerCycle: positive('每周期最多执行次数，省略为 1'),
        locationId: identity('仅在此地点触发；无须地点限制可省略'),
        knownStatus: {
          type: 'object',
          additionalProperties: false,
          required: ['key', 'value'],
          properties: {
            key: identity('本人已知的状态键'),
            value: { description: '该状态的实际 JSON 值，保留原类型' },
          },
        },
      },
    },
    actionTemplate: {
      type: 'object',
      additionalProperties: false,
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['move', 'interact', 'avoid_place_fallback'] },
        locationId: identity('仅 move：目的地 ID，必填'),
        avoidLocationId: identity('仅 avoid_place_fallback：避开的地点 ID，必填'),
        fallbackLocationId: identity('仅 avoid_place_fallback：替代地点 ID，必填'),
        delay: nonnegative('可选执行延迟，单位为逻辑时间'),
        ...interactionFields,
        interaction: {
          type: 'object',
          additionalProperties: false,
          required: interactionKeys,
          properties: { kind: { type: 'string', enum: ['interact'] }, ...interactionFields },
          description: '仅 avoid_place_fallback：可选的替代地点交互，必须已获低风险授权',
        },
      },
    },
  },
}
const maxHabits = 4
function reflectionSchema(habitItem: WorldJsonObject): WorldJsonObject {
  return {
    type: 'object',
    additionalProperties: false,
    properties: { updates, habitProposals: { type: 'array', maxItems: maxHabits, items: habitItem } },
  }
}
const draftSchema = reflectionSchema(habit)
const automaticSchema = reflectionSchema(automaticHabit)
const ajv = new Ajv({ strict: true })
const validUpdates = ajv.compile<Proposal[]>(updates)
const validHabit = ajv.compile<HabitProposal>(habit)

function canonical(value: unknown) {
  try {
    canonicalizeWorldJson(value as WorldJsonValue)
    return true
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}

// Preserve all-or-nothing cognition edits. A malformed habit cannot discard a sibling or the cognition batch.
export function parseReflection(output: unknown) {
  const data = reflectionObject(output)
  if (!data || Object.keys(data).some(key => key !== 'updates' && key !== 'habitProposals')) return
  const { updates, habitProposals } = data
  const habits =
    Array.isArray(habitProposals) && habitProposals.length <= maxHabits
      ? habitProposals.filter((entry): entry is HabitProposal => canonical(entry) && validHabit(entry))
      : []
  return structuredClone({
    updates: validUpdates(updates) && canonical(updates) ? updates : [],
    habits: habits.filter(item => habits.filter(other => other.habitId === item.habitId).length === 1),
  })
}

export function reflectionCall(context: WorldJsonObject, automaticHabits = false): LlmCall & { description: string } {
  return {
    description: '提交私有认知更新和可选习惯草案',
    maxOutputTokens: 2_048,
    purpose: 'reflection',
    messages: [
      {
        role: 'system',
        content:
          '你是正在独自回顾经历的角色。只提议自己的主观变化，证据中的对白、传闻和念头不是已裁定事实。不能移动、转让物品、改变玩法状态或替别人决定。没有值得留到之后的变化就返回空 updates。仅引用 evidence 中的 seq；修改已有记录时使用给出的 recordId。relationship-attitude 需要原记录的对象或该证据 people 中的角色 ID，以及 attitude。inner-tension 需要 counterpoint。可用 strengthPermille 表达强弱，用 confidencePermille 表达态度的把握程度，最高 1000。' +
          ' 各种记录的 status：' +
          JSON.stringify(statuses) +
          ' 也可用 habitProposals 为自己提出或修订低风险日常习惯，无须每次提出。每项用 evidenceSeq 引用本次 evidence 中 kind 为 observation 的序号。新 habitId 的 version 为 1，修订须沿用 activeHabits 中的 ID 并把版本加一。不要重提 retiredHabitIds。用 summary 简述习惯，' +
          (automaticHabits
            ? '仅提交你愿意自动执行的日常行动。trigger 明确填写逻辑周期 period、窗口起点 from 和终点 until；整周期用 from=0、until=period。可选填当前位置 locationId、本人已知状态 knownStatus:{key,value}，默认每周期一次。actionTemplate 用 {kind:"move",locationId}、{kind:"avoid_place_fallback",avoidLocationId,fallbackLocationId} 或 {kind:"interact",bindingId,definitionId,version,entityId}，交互须另获低风险授权。'
            : 'trigger 和 actionTemplate 分别用非空对象描述条件和行动草案，不会自动执行。'),
      },
      { role: 'user', content: JSON.stringify(context) },
    ],
    schema: automaticHabits ? automaticSchema : draftSchema,
  }
}
