import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv'
import {
  actionContract,
  completeTurnTools,
  equalBounds,
  legacyBranch,
  choiceHint,
  bindChoice,
  objectValue,
  pendingRawReply,
  type TurnSession,
  type ChatCall,
  type ToolProtocolMode,
} from '@perspectra/providers/chat'
import { checkExpressionPolicy, parseExpressionSegments } from '@perspectra/sdk/contracts'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { InvalidCharacterOutputError, turnProposal } from '@perspectra/core'
import { observeExperiment } from './host-round.ts'

// Compile only the selected contract. Never retain mutable input or share validators across models.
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

export type FormatFailure = {
  readonly activation: AbortSignal
  readonly protocol: ToolProtocolMode
  readonly attempt: number
  readonly status: 'invalid_output'
}

function check(owner: object, schema: WorldJsonObject, fields: WorldJsonValue, path: string) {
  const validate = decisionValidator(owner, schema)
  if (validate(fields)) return
  const errors = validate.errors!.filter(e => e.keyword !== 'if' && e.keyword !== 'oneOf')
  // For a union of author variants, prefer a branch whose fixed keys matched.
  const mismatch = errors
    .filter(e => e.keyword === 'const' || e.keyword === 'enum')
    .map(e => e.schemaPath.match(/^#\/oneOf\/\d+\//)?.[0])
  const issue =
    errors.find(e => !mismatch.some(prefix => prefix && e.schemaPath.startsWith(prefix))) ?? validate.errors![0]!
  throw new TypeError(path + fieldDiagnostic(issue))
}

export function validateAndBind(call: ChatCall, raw: WorldJsonValue, owner: object = call): WorldJsonObject {
  const { catalog } = call
  let value = objectValue(raw)
  if (!value) {
    const activity = catalog?.singleDecision
      ? (catalog.actions.move ? '' : '本步禁止移动。') + '活动中不可查询或停用习惯。'
      : ''
    throw new TypeError(activity + (catalog?.bindings ? choiceHint : '请使用本步工具或显式 abstain。'))
  }
  if (!catalog) throw new TypeError('缺少本步工具目录。')
  const legacy = value.decision !== undefined
  if (legacy ? call.toolProtocolMode === 'native_multi' : !call.toolProtocolMode)
    throw new TypeError('本步工具协议不匹配。')
  if (!legacy && Array.isArray(value.ops) && value.ops.length > 16) throw new TypeError('ops 应为 1 至 16 项的数组。')
  if (catalog.singleDecision && Array.isArray(value.ops) && value.ops.length > 1)
    throw new TypeError('活动中每次只能执行一项行动或表达。')
  if (catalog.bindings) {
    const validate = (schema: WorldJsonObject, args: WorldJsonObject) =>
      check(owner, schema, args, '/parameters/arguments')
    if (value.decision === 'perform') value = bindChoice(catalog, value, validate)
    else if (Array.isArray(value.ops))
      value = {
        ...value,
        ops: value.ops.map(item => {
          const op = objectValue(item)
          if (
            catalog.singleDecision &&
            op?.kind === 'world_action' &&
            op.actionType === 'move' &&
            !catalog.actions.move
          )
            throw new TypeError('本步禁止移动，请重新选择。')
          return op?.kind === 'world_action' ? bindChoice(catalog, op, validate) : item
        }),
      }
  }
  const proposal = turnProposal(value, !!catalog.before, catalog.singleDecision, !!catalog.actions.move)
  for (const [index, op] of proposal.ops.entries()) {
    const { kind, callId, ...fields } = op
    const path = legacy ? '' : 'ops[' + index + ']' + (callId ? ' callId=' + JSON.stringify(callId) : '')
    if (op.kind === 'world_action') {
      const parameters = actionContract(catalog, op.actionType, op.parameters)
      if (!parameters)
        throw new TypeError(path + '/actionType 请选择本步允许的操作：' + Object.keys(catalog.actions).join('、'))
      if (!catalog.bindings) check(owner, parameters, op.parameters, path + '/parameters')
      continue
    }
    const entry = catalog.entries.find(e => e.kind === kind && (kind !== 'query' || e.name === op.tool))
    if (!entry && kind === 'express' && catalog.expressionPolicy) checkExpressionPolicy([], catalog.expressionPolicy)
    if (!entry || (kind === 'mind_op' && !catalog.canRetire)) throw new TypeError(path + ' 本步工具不可用。')
    if (op.kind === 'query') check(owner, entry.schema, op.args, path + '/args')
    else if (kind === 'mind_op') {
      const { op: _op, ...mind } = fields
      check(owner, entry.schema, mind, path)
    } else {
      check(owner, entry.schema, fields, path)
      const segments = parseExpressionSegments(fields.segments, catalog.maximum)
      if (catalog.expressionPolicy) checkExpressionPolicy(segments, catalog.expressionPolicy)
    }
  }
  // Preserve SDK middleware's single-decision envelope. Core normalizes it again on submit.
  return legacy ? value : proposal
}

function repair(call: ChatCall, raw: WorldJsonValue, issue: string): ChatCall {
  const value = objectValue(raw)
  const branch =
    !call.toolProtocolMode && call.catalog && value
      ? legacyBranch(call.catalog, value.decision, value.actionType, objectValue(value.parameters))
      : undefined
  const guidance = call.toolProtocolMode
    ? '上次整批未执行，请修正后重新提交。' + issue
    : '上一次返回不符合本次工具 JSON schema。' +
      issue +
      '上次输出没有执行或发表。' +
      (value?.decision === 'retire_habit'
        ? 'habitId 请填写 context.mindPolicies.activeHabits 中的标识，expectedVersion 和 reason 可省略。'
        : '') +
      (branch && call.historySeqs && !call.catalog?.bindings ? '本步修正格式：' + JSON.stringify(branch) : '')
  return {
    ...call,
    formatRepair: true,
    schema: branch && !call.historySeqs ? (equalBounds(branch) as WorldJsonObject) : call.schema,
    messages: [...call.messages, { role: call.toolProtocolMode ? 'user' : 'system', content: guidance }],
  }
}

// Only the host can construct this value. Transport JSON cannot trigger a retry.
export class ProtocolRetry {
  constructor(readonly call: ChatCall) {}
}

export async function decideWithFormatRetry(
  call: ChatCall,
  decide: (call: ChatCall) => Promise<WorldJsonValue | ProtocolRetry>,
  signal: AbortSignal,
  reserveRetry?: () => boolean,
  model?: object,
  onFormatFailure?: (event: FormatFailure) => void,
  session: TurnSession = {},
): Promise<WorldJsonValue> {
  const owner = model ?? call
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted()
    let raw = await decide(call)
    while (raw instanceof ProtocolRetry) {
      signal.throwIfAborted()
      call = raw.call
      raw = await decide(call)
    }
    signal.throwIfAborted()
    // A muted native express has no decoder entry. Use the pending name solely
    // to diagnose and repair a lone attempt, never to reconstruct an operation.
    const deniedExpression =
      raw === null &&
      call.toolProtocolMode === 'native_multi' &&
      call.catalog?.singleDecision &&
      !call.catalog.entries.some(entry => entry.kind === 'express') &&
      session.turn?.pending.length === 1 &&
      session.turn.pending[0]!.name === 'express'
    try {
      if (deniedExpression && call.catalog?.expressionPolicy) checkExpressionPolicy([], call.catalog.expressionPolicy)
      return validateAndBind(call, raw, owner)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      const scripted = pendingRawReply(session)
      const scriptedActivity = call.catalog?.singleDecision && !!session.turn?.observe
      if (onFormatFailure)
        observeExperiment(() =>
          onFormatFailure({
            activation: signal,
            protocol: call.toolProtocolMode ?? 'legacy_single',
            attempt,
            status: 'invalid_output',
          }),
        )
      if (call.toolProtocolMode || scripted) completeTurnTools(session, [], false, true)
      const issue =
        (
          {
            'duplicate callId': 'callId 缺失或重复。',
            'queries require a separate step': '查询必须独立成批。',
            'endTurn must be last': 'endTurn 为 true 时，表达必须是本批最后一项。',
            'invalid action': '/actionType 或 parameters 无效。',
            'invalid proposal': 'ops 应为 1 至 16 项的数组。',
          } as Record<string, string>
        )[error.message] ?? error.message
      const ops = objectValue(raw)?.ops
      const singleExpression =
        deniedExpression || (Array.isArray(ops) && ops.length === 1 && objectValue(ops[0])?.kind === 'express')
      if (
        attempt === 2 ||
        // Only a single expression or legacy envelope can be repaired. Never retry a mixed batch.
        (call.catalog?.singleDecision &&
          (call.toolProtocolMode ? !singleExpression || scriptedActivity : raw === null || Array.isArray(ops))) ||
        !(reserveRetry ? reserveRetry() : !scripted && !call.toolProtocolMode)
      )
        throw new InvalidCharacterOutputError(
          (call.toolProtocolMode
            ? '角色输出无效。'
            : attempt === 2
              ? '角色输出格式修正后仍无效。'
              : '角色输出格式无效。') + issue,
        )
      call = repair(call, raw, issue)
    }
  }
}
