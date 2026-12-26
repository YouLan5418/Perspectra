import { AsyncLocalStorage } from 'node:async_hooks'
import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue } from './value.ts'
import type { ChatCall, ChatMessage } from './wire.ts'

export type ToolProtocolMode = 'legacy_single' | 'batch_single' | 'native_multi'
export const nativeReminder =
  '只用原生工具，正文不写对白或工具。direct/private 限当前 scene.people 中的他人。沉默单独用 abstain 工具，若无则只回复 abstain。'
export function toolProtocolMode(value: unknown): ToolProtocolMode {
  if (value === undefined) return 'native_multi'
  if (value === 'legacy_single' || value === 'batch_single' || value === 'native_multi') return value
  throw new TypeError('未知角色工具协议。')
}
export type ToolSpec = { name: string; description: string; schema: WorldJsonObject }

export function proposalCall(
  flat: ChatCall,
  mode: Exclude<ToolProtocolMode, 'legacy_single'>,
  context: WorldJsonObject,
): ChatCall {
  const properties = objectValue(flat.schema.properties)!
  const parameters = objectValue(objectValue(properties.parameters)?.properties)!
  const fields = (source: WorldJsonObject, keys: string[]) =>
    Object.fromEntries(keys.filter(key => source[key] !== undefined).map(key => [key, source[key]!]))
  const tool = (
    name: string,
    description: string,
    source: WorldJsonObject,
    required: string[],
    optional: string[] = [],
  ): ToolSpec => ({
    name,
    description,
    schema: {
      type: 'object',
      additionalProperties: false,
      required,
      properties: fields(source, [...required, ...optional]),
    },
  })
  const queries = (context.turnQueries ?? []) as ToolSpec[]
  const tools = [
    tool('express', '按顺序表达，共用同一受众。', properties, ['segments'], ['scope', 'addresseeIds', 'endTurn']),
    tool('move', '请求移动到可达的地点。', parameters, [flat.actionBindings ? 'choice' : 'locationId']),
    tool(
      'interact',
      '请求执行一个可用交互。',
      parameters,
      flat.actionBindings ? ['choice', 'arguments'] : ['targetRef', 'bindingId', 'definitionRef', 'arguments'],
    ),
    ...(properties.habitId
      ? [tool('retire_habit', '私下停用自己的习惯。', properties, ['habitId'], ['expectedVersion', 'reason'])]
      : []),
    ...queries,
  ]
  const { decision: _decision, before: _before, ...common } = properties
  const schema: WorldJsonObject = {
    type: 'object',
    additionalProperties: false,
    properties: {
      ...properties,
      abstain: { type: 'boolean' },
      ops: {
        type: 'array',
        maxItems: 16,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['kind'],
          properties: {
            ...common,
            kind: {
              type: 'string',
              enum: [
                'express',
                'world_action',
                ...(properties.habitId ? ['mind_op'] : []),
                ...(queries.length ? ['query'] : []),
              ],
            },
            ...(properties.habitId ? { op: { type: 'string', enum: ['retire_habit'] } } : {}),
            ...(queries.length
              ? { tool: { type: 'string', enum: queries.map(q => q.name) }, args: { type: 'object' } }
              : {}),
            callId: { type: 'string' },
          },
        },
      },
    },
  }
  return { ...flat, toolProtocolMode: mode, schema, tools, description: '按序提交 ops 或选择 abstain。' }
}

export function nativeProposal(
  calls: readonly { id: string; name: string; arguments: WorldJsonValue }[],
  tools: readonly ToolSpec[],
): WorldJsonObject {
  return {
    abstain: false,
    ops: calls.map(({ id: callId, name, arguments: input }): WorldJsonObject => {
      const args = objectValue(input)
      if (!args || !tools.some(tool => tool.name === name)) return { kind: 'invalid_tool', callId }
      if (name === 'move' || name === 'interact')
        return { kind: 'world_action', callId, actionType: name, parameters: args }
      if (name !== 'express' && name !== 'retire_habit') return { kind: 'query', callId, tool: name, args }
      if (['kind', 'callId', 'op'].some(key => Object.hasOwn(args, key))) return { kind: 'invalid_arguments', callId }
      return name === 'express' ? { kind: 'express', callId, ...args } : { kind: 'mind_op', callId, op: name, ...args }
    }),
  }
}

// The activation signal is unique even for simultaneous candidates of the same role.
// No pi-ai message is attached to the logical request, the loop or the inspector.
type Transcript = {
  owner: string
  messages: Message[]
  pending: ToolCall[]
  batch: boolean
  windowIndex?: number
  closedReceipts?: string
}

// Native IDs are scoped to a single response. A batch has one outer tool ID
// and optional operation IDs inside it. A synthetic skipped result proves nothing.
function coversReceipts(turn: Transcript, receipts: readonly WorldJsonObject[]) {
  if (!receipts.length || receipts.some(r => typeof r.status !== 'string')) return false
  if (!turn.batch)
    return turn.pending.length === receipts.length && turn.pending.every((call, i) => call.id === receipts[i]!.callId)
  const ops = turn.pending[0]?.arguments.ops
  return (
    turn.pending.length === 1 &&
    Array.isArray(ops) &&
    ops.length === receipts.length &&
    ops.every((op, i) => objectValue(op)?.callId === receipts[i]!.callId)
  )
}

// Restrict compaction to the provider's marked, complete decision window.
// Keep other user messages, preset nodes and the original logical request intact.
function decisionWindow(message: ChatMessage | undefined, closed?: string) {
  if (message?.role !== 'user' || !message.content.startsWith('{"context":')) return
  if (!closed || !message.content.includes('"operationReceipts":')) return message
  const request = JSON.parse(message.content) as { context: WorldJsonObject }
  const { operationReceipts, ...context } = request.context
  if (JSON.stringify(operationReceipts) !== closed) return message
  return { ...message, content: JSON.stringify({ ...request, context }) }
}

// A candidate belongs to one recursive decision attempt. The Host confirms
// it only after validation, including any permitted format repair.
export interface ToolFallbackTrial {
  prepare<T>(load: () => Promise<T>): Promise<T>
  accept(): void
}

// WorldInstanceScope creates a fresh cancellation signal for every plugin call.
// Keep that signal for HTTP cancellation, and use the parent only for transcript identity.
type InputObserver = (inputTokens: number, inputCapacity?: number) => void
const dispatch = new AsyncLocalStorage<{
  signal: AbortSignal
  check: (() => void) | undefined
  candidate?: ToolProtocolMode
  reserveFallback: ((trial: ToolFallbackTrial) => boolean) | undefined
  beforeRetry: (() => void) | undefined
  observeInput: InputObserver | undefined
}>()
export function withTurnDispatch<T>(
  signal: AbortSignal,
  check: (() => void) | undefined,
  send: () => Promise<T>,
  reserveFallback?: (trial: ToolFallbackTrial) => boolean,
  beforeRetry?: () => void,
  observeInput?: InputObserver,
) {
  return dispatch.run({ signal, check, reserveFallback, beforeRetry, observeInput }, send)
}
export function observeTurnInput(input: number, capacity?: number) {
  dispatch.getStore()?.observeInput?.(input, capacity)
}
export function beforeTransportRetry() {
  dispatch.getStore()?.beforeRetry?.()
}
export function fallbackCandidate() {
  return dispatch.getStore()?.candidate
}
export function reserveToolFallback(candidate: ToolProtocolMode, accept: () => void) {
  const active = dispatch.getStore()
  return (
    active?.reserveFallback?.({
      prepare: load => dispatch.run({ ...active, candidate }, load),
      accept,
    }) === true
  )
}
const turns = new WeakMap<AbortSignal, Transcript>()
export function completeTurnTools(
  signal: AbortSignal,
  receipts: readonly WorldJsonObject[],
  invalidate = false,
  formatError = false,
) {
  const turn = turns.get(signal)
  if (!turn) return
  for (const [index, call] of turn.pending.entries()) {
    const receipt = formatError
      ? { status: 'format_error' }
      : turn.batch
        ? { receipts }
        : (receipts[index] ?? { status: 'skipped' })
    turn.messages.push({
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: 'text', text: JSON.stringify(receipt) }],
      isError: formatError || receipt.status === 'rejected',
      timestamp: Date.now(),
    })
  }
  if (!formatError) {
    // A repair still needs its original window. Once the step closes, keep
    // the user/assistant/result ordering without replaying an obsolete scene.
    if (!invalidate && coversReceipts(turn, receipts)) {
      turn.closedReceipts = JSON.stringify(receipts)
      if (turn.windowIndex !== undefined)
        turn.messages[turn.windowIndex] = { role: 'user', content: '此前步骤的工具调用与回执，已处理。', timestamp: 0 }
    } else delete turn.closedReceipts
    delete turn.windowIndex
  }
  turn.pending = []
  if (invalidate) turns.delete(signal)
}
export function turnTranscript(signal: AbortSignal, owner: string, call: ChatCall) {
  const activation = dispatch.getStore()
  signal = activation?.signal ?? signal
  let turn = turns.get(signal)
  if (turn && (turn.owner !== owner || turn.pending.length)) {
    completeTurnTools(signal, [], true)
    turn = undefined
  }
  if (!turn) {
    turn = { owner, messages: [], pending: [], batch: call.toolProtocolMode === 'batch_single' }
    turns.set(signal, turn)
    signal.addEventListener('abort', () => completeTurnTools(signal, [], true), { once: true })
  }
  const state = turn
  const context = call.messages.find((_, i) => call.inspection?.sources[i]?.source === 'context')
  const window = decisionWindow(context, state.closedReceipts)
  const user = call.formatRepair
    ? call.messages.at(-1)
    : (window ?? context ?? call.messages.findLast(m => m.role === 'user'))
  return {
    window,
    history: state.messages,
    check: activation?.check,
    append(message: AssistantMessage) {
      signal.throwIfAborted()
      state.pending = message.content.filter(block => block.type === 'toolCall')
      // Frozen turns always supply the complete authorized window on the next step.
      // Retain signed assistant traffic and tool receipts, never superseded user snapshots.
      if (user && !call.historySeqs) {
        if (window && !call.formatRepair) state.windowIndex = state.messages.length
        state.messages.push({ role: 'user', content: user.content, timestamp: 0 })
      }
      state.messages.push(message)
    },
  }
}
