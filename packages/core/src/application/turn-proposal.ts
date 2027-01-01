import {
  isJsonObject,
  type CharacterId,
  type ExpressionSegment,
  type ContextSourceRef,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'

type TurnOperation = WorldJsonObject & { readonly callId?: string } & (
    | {
        readonly kind: 'express'
        readonly endTurn?: boolean
        readonly segments: readonly ExpressionSegment[]
        readonly scope?: 'scene_public' | 'direct' | 'private' | 'self'
        readonly addresseeIds?: readonly string[]
      }
    | { readonly kind: 'world_action'; readonly actionType: 'move' | 'interact'; readonly parameters: WorldJsonObject }
    | {
        readonly kind: 'mind_op'
        readonly op: 'retire_habit'
        readonly habitId: string
        readonly expectedVersion?: number
        readonly reason?: string
      }
    | { readonly kind: 'query'; readonly tool: string; readonly args: WorldJsonObject }
  )
type TurnProposal = { abstain: true; ops: readonly [] } | { abstain: false; ops: readonly TurnOperation[] }
export type Receipt = WorldJsonObject & { status: 'accepted' | 'rejected' | 'skipped' }
export type TurnQuery = {
  description: string
  schema: WorldJsonObject
  read(input: {
    actorId: CharacterId
    branchId: WorldAddress['branchId']
    asOfWorldSeq: number
    runtimeEpoch: number
    args: WorldJsonObject
    signal: AbortSignal
  }): Promise<{ value: WorldJsonValue; sourceRefs: readonly ContextSourceRef[] }>
}

export function keys(value: WorldJsonObject, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new TypeError('unexpected decision field')
}

function validateParameters(actionType: 'move' | 'interact', parameters: WorldJsonObject) {
  if (actionType === 'move') {
    if (typeof parameters.locationId !== 'string' || !parameters.locationId) throw new TypeError('invalid move')
  } else {
    const target = parameters.targetRef,
      definition = parameters.definitionRef
    if (!isJsonObject(target) || !isJsonObject(definition) || !isJsonObject(parameters.arguments))
      throw new TypeError('invalid interaction')
    keys(target, ['kind', 'id'])
    keys(definition, ['id', 'version'])

    if (
      typeof parameters.bindingId !== 'string' ||
      typeof target.kind !== 'string' ||
      typeof target.id !== 'string' ||
      typeof definition.id !== 'string' ||
      !Number.isSafeInteger(definition.version)
    )
      throw new TypeError('invalid interaction')
  }
}
function operation(value: WorldJsonValue, batch = true): TurnOperation {
  if (!isJsonObject(value)) throw new TypeError('expected operation')
  const { kind, callId, ...fields } = value
  if (callId !== undefined && (typeof callId !== 'string' || !callId.trim())) throw new TypeError('invalid callId')
  switch (kind) {
    case 'query':
      keys(fields, ['tool', 'args'])
      if (typeof fields.tool !== 'string' || !isJsonObject(fields.args)) throw new TypeError('invalid query')
      break
    case 'express':
      keys(fields, ['segments', 'scope', 'addresseeIds', 'endTurn'])
      if (fields.endTurn !== undefined && typeof fields.endTurn !== 'boolean') throw new TypeError('invalid endTurn')
      break
    case 'world_action':
      keys(fields, ['actionType', 'parameters'])
      if ((fields.actionType !== 'move' && fields.actionType !== 'interact') || !isJsonObject(fields.parameters))
        throw new TypeError('invalid action')
      if (batch) validateParameters(fields.actionType, fields.parameters)
      break
    case 'mind_op':
      keys(fields, ['op', 'habitId', 'expectedVersion', 'reason'])
      if (fields.op !== 'retire_habit' || typeof fields.habitId !== 'string')
        throw new TypeError('invalid mind operation')
      break
    default:
      throw new TypeError('unknown operation')
  }
  return value as TurnOperation
}

export function turnProposal(
  raw: WorldJsonObject,
  beforeAllowed: boolean,
  singleDecision = false,
  activityMove = false,
): TurnProposal {
  const proposal = parseProposal(raw, beforeAllowed && !singleDecision)
  if (singleDecision && !proposal.abstain) {
    const [op] = proposal.ops
    if (proposal.ops.length !== 1 || !op || (op.kind !== 'express' && op.kind !== 'world_action'))
      throw new TypeError('活动中只能选择一次表达或一项获准行动，不可查询或停用习惯。')
    if (op.kind === 'world_action' && op.actionType === 'move' && !activityMove)
      throw new TypeError('本步禁止移动，请重新选择。')
  }
  return proposal
}

function parseProposal(raw: WorldJsonObject, beforeAllowed: boolean): TurnProposal {
  const { decision, ...fields } = raw
  switch (decision) {
    case 'abstain':
      keys(fields, [])
      return { abstain: true, ops: [] }
    case 'publish':
      keys(fields, ['segments', 'scope', 'addresseeIds', 'endTurn'])
      return { abstain: false, ops: [operation({ kind: 'express', ...fields })] }
    case 'retire_habit':
      keys(fields, ['habitId', 'expectedVersion', 'reason'])
      return { abstain: false, ops: [operation({ kind: 'mind_op', op: 'retire_habit', ...fields })] }
    case 'perform': {
      keys(fields, ['actionType', 'parameters', 'before'])
      const { before, ...action } = fields
      const ops: TurnOperation[] = []
      if (before !== undefined) {
        if (!beforeAllowed || !isJsonObject(before)) throw new TypeError('pre-action expression unavailable')
        keys(before, ['segments', 'scope', 'addresseeIds'])
        ops.push(operation({ kind: 'express', ...before }))
      }
      ops.push(operation({ kind: 'world_action', ...action }, false))
      return { abstain: false, ops }
    }
    default: {
      keys(raw, ['abstain', 'ops'])
      if (raw.abstain === true && (raw.ops === undefined || (Array.isArray(raw.ops) && !raw.ops.length)))
        return { abstain: true, ops: [] }
      if (
        (raw.abstain !== false && raw.abstain !== undefined) ||
        !Array.isArray(raw.ops) ||
        !raw.ops.length ||
        raw.ops.length > 16
      )
        throw new TypeError('invalid proposal')
      const ops = raw.ops.map(item => operation(item))
      if (ops.slice(0, -1).some(op => op.kind === 'express' && op.endTurn === true))
        throw new TypeError('endTurn must be last')
      if (
        !beforeAllowed &&
        ops.some((op, index) => op.kind === 'world_action' && ops.slice(0, index).some(row => row.kind === 'express'))
      )
        throw new TypeError('pre-action expression unavailable')
      const ids = ops.flatMap(op => (op.callId === undefined ? [] : [op.callId]))
      if (new Set(ids).size !== ids.length) throw new TypeError('duplicate callId')
      if (ops.some(op => op.kind === 'query') && !ops.every(op => op.kind === 'query'))
        throw new TypeError('queries require a separate step')
      return { abstain: false, ops }
    }
  }
}

// Reject both sides of a conflict. No ambiguous destination or habit change wins by accident.
export function refusals({ ops }: TurnProposal, world: number, mind: number) {
  const moves = ops.filter(op => op.actionType === 'move').length
  return ops.map(op => {
    if (op.actionType === 'move' && moves > 1) return 'conflicting_moves'
    if (op.kind === 'mind_op' && ops.filter(other => other.habitId === op.habitId).length > 1)
      return 'conflicting_habit'
    if ((op.kind === 'world_action' && world-- <= 0) || (op.kind === 'mind_op' && mind-- <= 0)) return 'budget_exceeded'
    return undefined
  })
}

export async function queryStep(
  reads: readonly (() => Promise<WorldJsonValue>)[],
  signal: AbortSignal,
): Promise<Receipt[]> {
  const receipts: Receipt[] = []
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener('abort', abort, { once: true })
  try {
    for (let i = 0; i < reads.length; i += 4) {
      signal.throwIfAborted()
      const batch = await Promise.race([
        Promise.allSettled(reads.slice(i, i + 4).map(read => read())),
        cancelled.promise,
      ])
      for (const result of batch)
        receipts.push(
          result.status === 'fulfilled'
            ? { status: 'accepted', value: result.value }
            : { status: 'rejected', reason: 'query_failed' },
        )
    }
    return receipts
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
