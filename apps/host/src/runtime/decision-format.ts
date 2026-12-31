import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv'
import {
  completeTurnTools,
  objectValue,
  pendingRawReply,
  type ChatCall,
  type ToolProtocolMode,
} from '@perspectra/providers/chat'
import { parseExpressionSegments } from '@perspectra/sdk/contracts'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { InvalidCharacterOutputError } from '@perspectra/core'
import { observeExperiment } from './host-round.ts'

// Ajv caches by object identity. Intern only the generated, strict decision
// schema per model instance. Tool arguments and repair schemas stay call-local.
const validators = new WeakMap<object, Map<string, ValidateFunction>>()
function decisionValidator(owner: object, schema: WorldJsonObject) {
  let cache = validators.get(owner)
  if (!cache) validators.set(owner, (cache = new Map()))
  const key = JSON.stringify(schema)
  const hit = cache.get(key)
  if (hit) return hit
  const validate = new Ajv({ strict: false, allErrors: true }).compile(structuredClone(schema))
  if (cache.size >= 8) cache.delete(cache.keys().next().value!)
  cache.set(key, validate)
  return validate
}

function fieldDiagnostic(error: ErrorObject): string {
  const path = error.instancePath || '根对象'
  switch (error.keyword) {
    case 'required':
      return `${path} 缺少字段 ${error.params.missingProperty}。`
    case 'additionalProperties':
      return `${path} 不接受字段 ${error.params.additionalProperty}。`
    case 'type':
      return `${path} 应为 JSON ${error.params.type} 类型${['number', 'integer'].includes(error.params.type) ? '，数值不加引号' : ''}。`
    case 'minLength':
      return `${path} 至少填写 ${error.params.limit} 个字符。`
    case 'minItems':
      return `${path} 至少填写 ${error.params.limit} 项。`
    case 'maxItems':
      return `${path} 最多填写 ${error.params.limit} 项。`
    case 'enum':
    case 'const':
      return `${path} 请使用工具在此字段列出的值。`
    case 'oneOf':
      return `${path} 须完整匹配一个选项，请核对所选项的字段和值。`
    default:
      return `${path} ${error.message ?? error.keyword}。`
  }
}

// Validate against the strict, current single-decision branches, never the flat gateway approximation.
function proposalIssue(ajv: Ajv, call: ChatCall, schema: WorldJsonObject, raw: WorldJsonValue): string | undefined {
  const value = objectValue(raw)
  if (!value) return '请使用本步工具或显式 abstain。'
  if (call.toolProtocolMode === 'batch_single' && value.decision !== undefined) {
    const check = ajv.compile(schema)
    if (check(value)) return
    return 'decision 与字段不匹配。' + fieldDiagnostic(check.errors![0]!)
  }
  if (Object.keys(value).some(key => key !== 'ops' && key !== 'abstain')) return '只接受 abstain 或 ops。'
  if (value.abstain === true) {
    if (value.ops === undefined || (Array.isArray(value.ops) && !value.ops.length)) return
    return 'abstain 与非空 ops 互斥。'
  }
  if (
    (value.abstain !== false && value.abstain !== undefined) ||
    !Array.isArray(value.ops) ||
    !value.ops.length ||
    value.ops.length > 16
  )
    return 'ops 应为 1 至 16 项的数组。'
  const single = call.turnToolPlan?.singleDecision
  if (single && value.ops.length !== 1) return '活动中每次只能执行一项行动或表达。'
  const ids = new Set<string>()
  let reading: boolean | undefined
  let expressed = false
  for (const [index, item] of value.ops.entries()) {
    const op = objectValue(item)
    const path = 'ops[' + index + ']' + (typeof op?.callId === 'string' ? ' callId=' + JSON.stringify(op.callId) : '')
    if (!op) return path + ' 应为对象。'
    const { kind, callId, ...fields } = op
    if (single && kind !== 'world_action' && kind !== 'express') return path + '/kind 活动不支持此类型。'
    if (callId !== undefined) {
      if (typeof callId !== 'string' || !callId.trim() || ids.has(callId)) return path + '/callId 缺失或重复。'
      ids.add(callId)
    }
    reading ??= kind === 'query'
    if (reading !== (kind === 'query')) return path + '/kind 查询必须独立成批。'
    if (kind === 'query') {
      const query = call.tools?.find(
        t =>
          t.name === fields.tool &&
          (call.turnToolPlan
            ? call.turnToolPlan.queryNames.includes(t.name)
            : !['express', 'interact', 'move', 'retire_habit', 'abstain'].includes(t.name)),
      )
      if (!query || Object.keys(fields).some(k => k !== 'tool' && k !== 'args') || !objectValue(fields.args))
        return path + '/tool 或 args 无效。'
      const check = ajv.compile(query.schema)
      if (!check(fields.args)) return path + '/args' + fieldDiagnostic(check.errors![0]!)
      continue
    }
    const decision =
      kind === 'express'
        ? 'publish'
        : kind === 'world_action'
          ? 'perform'
          : kind === 'mind_op'
            ? 'retire_habit'
            : undefined
    if (!decision || Object.hasOwn(fields, 'decision') || Object.hasOwn(fields, 'before'))
      return path + '/kind 或工具参数无效。'
    if (kind === 'mind_op' && fields.op !== 'retire_habit') return path + '/op 应为 retire_habit。'
    const branch = (schema.oneOf as WorldJsonObject[]).find(b => {
      const props = b.properties as WorldJsonObject
      return (
        objectValue(props.decision)?.const === decision &&
        (decision !== 'perform' || objectValue(props.actionType)?.const === fields.actionType)
      )
    })
    if (!branch) return path + '/kind 或 actionType 本步不可用。'
    if (kind === 'express') expressed = true
    if (kind === 'express' && fields.endTurn === true && index !== value.ops.length - 1)
      return path + '/endTurn 为 true 时，表达必须是本批最后一项。'
    if (kind === 'world_action' && expressed && !objectValue(branch.properties)?.before)
      return path + '/kind 本步不允许行动前表达。'
    const { op: _op, ...mind } = fields
    const strict = ajv.compile(branch)
    if (!strict({ decision, ...(kind === 'mind_op' ? mind : fields) })) {
      if (call.actionBindings && kind === 'world_action')
        return (
          path +
          ' 请核对当前行动编号 choice 和对应的参数规则。移动只填 choice，交互须填 choice 和 arguments，禁止修改固定值。'
        )
      const issues = strict.errors!.filter(e => e.keyword !== 'if' && e.keyword !== 'oneOf')
      return path + ' ' + fieldDiagnostic(issues.find(e => e.keyword !== 'const') ?? strict.errors![0]!)
    }
    if (kind === 'express') {
      try {
        parseExpressionSegments(
          fields.segments,
          Number(objectValue(objectValue(branch.properties)?.segments)?.maxItems ?? 2000),
        )
      } catch (error) {
        if (error instanceof TypeError) return path + '/segments ' + error.message
        throw error
      }
    }
  }
}

export type FormatFailure = {
  readonly activation: AbortSignal
  readonly protocol: ToolProtocolMode
  readonly attempt: number
  readonly status: 'invalid_output'
}

/** Shared schema-only retry; ordinary turns reserve its call, activities retain their existing handling.
 * Execution and permissions are still validated by the turn. */
export async function decideWithFormatRetry(
  call: ChatCall,
  decide: (call: ChatCall) => Promise<WorldJsonValue>,
  signal: AbortSignal,
  schema: WorldJsonObject = call.schema,
  reserveRetry?: () => boolean,
  model?: object,
  onFormatFailure?: (event: FormatFailure) => void,
): Promise<WorldJsonValue> {
  const compiler = model && !call.toolProtocolMode ? undefined : new Ajv({ strict: false, allErrors: true })
  const validate = compiler ? compiler.compile(schema) : decisionValidator(model!, schema)
  function invalid(attempt: number) {
    const raw = pendingRawReply(signal)
    if (onFormatFailure)
      observeExperiment(() =>
        onFormatFailure({
          activation: signal,
          protocol: call.toolProtocolMode ?? 'legacy_single',
          attempt,
          status: 'invalid_output',
        }),
      )
    if (call.toolProtocolMode || raw) completeTurnTools(signal, [], false, true)
    return raw
  }
  if (call.toolProtocolMode) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      const raw = await decide(call)
      signal.throwIfAborted()
      const issue = proposalIssue(compiler!, call, schema, raw)
      if (!issue) {
        const value = objectValue(raw)!
        if (call.turnToolPlan?.singleDecision) {
          // Keep the activity protocol single-step. The provider closes the one pending call using the real receipt.
          if (value.abstain === true) return { decision: 'abstain' }
          const { kind, callId: _callId, ...fields } = (value.ops as WorldJsonObject[])[0]!
          return { decision: kind === 'world_action' ? 'perform' : 'publish', ...fields }
        }
        return value.decision !== undefined ? value : { abstain: value.abstain === true, ops: value.ops ?? [] }
      }
      invalid(attempt + 1)
      if (call.turnToolPlan?.singleDecision || attempt || !reserveRetry?.())
        throw new InvalidCharacterOutputError('角色输出无效。' + issue)
      call = {
        ...call,
        formatRepair: true,
        messages: [...call.messages, { role: 'user', content: '上次整批未执行，请修正后重新提交。' + issue }],
      }
    }
  }
  signal.throwIfAborted()
  const first = await decide(call)
  signal.throwIfAborted()
  if (validate(first)) return first
  const raw = invalid(1)
  if (reserveRetry !== undefined ? !reserveRetry() : raw)
    throw new InvalidCharacterOutputError('角色输出格式无效，剩余预算不足以修正；本次未执行操作。')
  const ajv = compiler ?? new Ajv({ strict: false, allErrors: true })
  if (!compiler) ajv.compile(schema)
  const chosen = first !== null && typeof first === 'object' && !Array.isArray(first) ? (first as WorldJsonObject) : {}
  const branches = Array.isArray(schema.oneOf) ? (schema.oneOf as WorldJsonObject[]) : []
  const selected = branches.filter(branch => {
    const properties = branch.properties as WorldJsonObject | undefined
    return (
      (properties?.decision as WorldJsonObject | undefined)?.const === chosen.decision &&
      (chosen.decision !== 'perform' ||
        (properties?.actionType as WorldJsonObject | undefined)?.const === chosen.actionType)
    )
  })
  // The local gateway flattens root unions. On correction expose only the model's chosen legal branch,
  // never delete fields from its payload or grant a new action. The result still gets full validation.
  let retrySchema = selected.length === 1 ? selected[0]! : call.schema
  if (selected.length === 1 && chosen.decision === 'perform') {
    const properties = retrySchema.properties as WorldJsonObject
    const parameters = properties.parameters as WorldJsonObject
    const choices = Array.isArray(parameters.oneOf) ? (parameters.oneOf as WorldJsonObject[]) : []
    const proposed = chosen.parameters as WorldJsonObject | undefined
    let matches = choices.filter(choice => {
      const fields = choice.properties as WorldJsonObject
      const target = fields.targetRef as WorldJsonObject,
        definition = fields.definitionRef as WorldJsonObject
      return (
        (fields.bindingId as WorldJsonObject).const === proposed?.bindingId &&
        ((target.properties as WorldJsonObject).id as WorldJsonObject).const ===
          (proposed?.targetRef as WorldJsonObject | undefined)?.id &&
        ((definition.properties as WorldJsonObject).id as WorldJsonObject).const ===
          (proposed?.definitionRef as WorldJsonObject | undefined)?.id
      )
    })
    // The same operation can offer several argument variants. Only narrow further when its
    // submitted option values distinguish one; an invalid free text field is still diagnosable.
    if (matches.length > 1) {
      matches = matches.filter(choice => {
        const checkOption = ajv.compile(choice)
        checkOption(proposed)
        return !checkOption.errors?.some(error => error.keyword === 'const' || error.keyword === 'enum')
      })
    }
    if (matches.length === 1) retrySchema = { ...retrySchema, properties: { ...properties, parameters: matches[0]! } }
  }
  let guidance: string
  if (branches.length && selected.length !== 1) {
    const operations = new Set<string>()
    const decisions = new Set<string>()
    for (const branch of branches) {
      const fields = branch.properties as WorldJsonObject
      decisions.add(String((fields.decision as WorldJsonObject).const))
      if (fields.actionType) operations.add(String((fields.actionType as WorldJsonObject).const))
    }
    guidance =
      chosen.decision === 'perform' && operations.size
        ? `/actionType 请选择本步允许的操作：${[...operations].join('、')}。`
        : `/decision 请选择本步允许的决策：${[...decisions].join('、')}。`
  } else {
    // Diagnose the selected strict branch, never its gateway approximation or rejected siblings.
    const checkBranch = ajv.compile(selected.length === 1 ? retrySchema : schema)
    checkBranch(first)
    const issues = (checkBranch.errors ?? []).filter(
      error => error.keyword !== 'if' && !/\/oneOf\/\d+\//.test(error.schemaPath),
    )
    guidance = '修正下列字段，其余合法内容可以保留。' + [...new Set(issues.map(fieldDiagnostic))].join('')
    if (chosen.decision === 'retire_habit' && selected.length === 1)
      guidance += 'habitId 请填写 context.mindPolicies.activeHabits 中的标识，expectedVersion 和 reason 可省略。'
  }
  // Some local gateways stringify numeric const values. Equal numeric bounds express the same
  // constraint without converting any model output; the original schema remains the validator.
  const numericBounds = (value: WorldJsonValue): WorldJsonValue => {
    if (Array.isArray(value)) return value.map(numericBounds)
    if (value === null || typeof value !== 'object') return value
    const result = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, numericBounds(item)]),
    ) as WorldJsonObject
    if (typeof result.const === 'number') {
      const { const: fixed, ...fields } = result
      return { ...fields, minimum: fixed, maximum: fixed }
    }
    return result
  }
  if (call.actionBindings && chosen.decision === 'perform')
    guidance =
      '请核对 actionType 和当前行动编号。parameters 里移动只填 choice，交互须填 choice 和 arguments，禁止修改固定值。'
  const revised: ChatCall = {
    ...call,
    formatRepair: true,
    schema: call.historySeqs ? call.schema : (numericBounds(retrySchema) as WorldJsonObject),
    messages: [
      ...call.messages,
      {
        role: 'system',
        content:
          '上一次返回不符合本次工具 JSON schema。' +
          guidance +
          '上次输出没有执行或发表。' +
          (call.historySeqs && !call.actionBindings && retrySchema !== call.schema
            ? '本步修正格式：' + JSON.stringify(retrySchema)
            : ''),
      },
    ],
  }
  const second = await decide(revised)
  signal.throwIfAborted()
  if (!validate(second)) {
    invalid(2)
    throw new InvalidCharacterOutputError('角色输出格式修正后仍无效；本次未执行操作。')
  }
  return second
}
