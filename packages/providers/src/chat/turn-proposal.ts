import { AsyncLocalStorage } from 'node:async_hooks'
import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue } from './value.ts'
import type { ChatCall } from './wire.ts'

export type ToolProtocolMode = 'legacy_single' | 'batch_single' | 'native_multi'
export function toolProtocolMode(value: unknown): ToolProtocolMode {
  if (value === undefined) return 'legacy_single'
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
    tool('express', '按顺序表达，共用同一受众。', properties, ['segments'], ['scope', 'addresseeIds']),
    tool('move', '请求移动到可达的地点。', parameters, ['locationId']),
    tool('interact', '请求执行一个可用交互。', parameters, ['targetRef', 'bindingId', 'definitionRef', 'arguments']),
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
type Transcript = { owner: string; messages: Message[]; pending: ToolCall[]; batch: boolean }
// WorldInstanceScope creates a fresh cancellation signal for every plugin call.
// Keep that signal for HTTP cancellation, and use the parent only for transcript identity.
const dispatch = new AsyncLocalStorage<{ signal: AbortSignal; check: (() => void) | undefined }>()
export function withTurnDispatch<T>(signal: AbortSignal, check: (() => void) | undefined, send: () => Promise<T>) {
  return dispatch.run({ signal, check }, send)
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
  const user = call.formatRepair
    ? call.messages.at(-1)
    : (call.messages.find((_, i) => call.inspection?.sources[i]?.source === 'context') ??
      call.messages.findLast(m => m.role === 'user'))
  // A frozen repair re-renders the original user block against the complete
  // retry payload; the correction and all opaque tool traffic stay in order.
  const repairIndex = call.historySeqs && call.formatRepair ? state.messages.findLastIndex(m => m.role === 'user') : -1
  const original = call.messages.find((_, i) => call.inspection?.sources[i]?.source === 'context')
  return {
    history:
      repairIndex >= 0 && original
        ? state.messages.with(repairIndex, { role: 'user', content: original.content, timestamp: 0 })
        : state.messages,
    check: activation?.check,
    append(message: AssistantMessage, frozenContent?: string) {
      signal.throwIfAborted()
      state.pending = message.content.filter(block => block.type === 'toolCall')
      if (repairIndex >= 0 && frozenContent)
        state.messages[repairIndex] = { role: 'user', content: frozenContent, timestamp: 0 }
      if (user)
        state.messages.push({
          role: 'user',
          content: call.formatRepair ? user.content : (frozenContent ?? user.content),
          timestamp: 0,
        })
      state.messages.push(message)
    },
  }
}
