import Ajv, { type ErrorObject } from 'ajv'
import type { ChatCall } from '@perspectra/providers/chat'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { InvalidCharacterOutputError } from '@perspectra/core'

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

/** Shared schema-only retry; ordinary turns reserve its call, activities retain their existing handling.
 * Execution and permissions are still validated by the turn. */
export async function decideWithFormatRetry(
  call: ChatCall,
  decide: (call: ChatCall) => Promise<WorldJsonValue>,
  signal: AbortSignal,
  schema: WorldJsonObject = call.schema,
  reserveRetry?: () => boolean,
): Promise<WorldJsonValue> {
  const ajv = new Ajv({ strict: false, allErrors: true })
  const validate = ajv.compile(schema)
  signal.throwIfAborted()
  const first = await decide(call)
  signal.throwIfAborted()
  if (validate(first)) return first
  if (reserveRetry !== undefined && !reserveRetry())
    throw new InvalidCharacterOutputError('角色输出格式无效，剩余预算不足以修正；本次未执行操作。')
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
  const revised: ChatCall = {
    ...call,
    schema: numericBounds(retrySchema) as WorldJsonObject,
    messages: [
      ...call.messages,
      {
        role: 'system',
        content: '上一次返回不符合本次工具 JSON schema。' + guidance + '上次输出没有执行或发表。',
      },
    ],
  }
  const second = await decide(revised)
  signal.throwIfAborted()
  if (!validate(second)) throw new InvalidCharacterOutputError('角色输出格式修正后仍无效；本次未执行操作。')
  return second
}
