import { AsyncLocalStorage } from 'node:async_hooks'
import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { objectValue } from './value.ts'
import type { TurnToolPlan } from './turn-tool-plan.ts'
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

// These names and descriptions also back the read-only creator catalog. No per-turn inputs are published.
const actionTools = {
  express: '按顺序表达，共用同一受众。',
  move: '请求移动到可达的地点。',
  interact: '请求执行一个可用交互。',
  retire_habit: '私下停用自己的习惯。',
}
export const abstainDeclaration = Object.freeze({
  name: 'abstain',
  description: '沉默、等待或结束本次处理。只可单独调用。不发言，不行动。',
})
export const defaultSubmissionTool = 'submit_actions'
export function turnToolDeclarations() {
  return [
    ...Object.entries(actionTools).map(([name, description]) => ({ name, description })),
    { ...abstainDeclaration },
    { name: defaultSubmissionTool, description: '单工具协议下的默认决策提交入口，实际名称由模型通道决定。' },
  ]
}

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
    name: keyof typeof actionTools,
    source: WorldJsonObject,
    required: string[],
    optional: string[] = [],
  ): ToolSpec => ({
    name,
    description: actionTools[name],
    schema: {
      type: 'object',
      additionalProperties: false,
      required,
      properties: fields(source, [...required, ...optional]),
    },
  })
  const queries = (context.turnQueries ?? []) as ToolSpec[]
  const tools = [
    tool('express', properties, ['segments'], ['scope', 'addresseeIds', 'endTurn']),
    tool('move', parameters, [flat.actionBindings ? 'choice' : 'locationId']),
    tool(
      'interact',
      parameters,
      flat.actionBindings ? ['choice', 'arguments'] : ['targetRef', 'bindingId', 'definitionRef', 'arguments'],
    ),
    ...(properties.habitId ? [tool('retire_habit', properties, ['habitId'], ['expectedVersion', 'reason'])] : []),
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
  plan?: TurnToolPlan,
): WorldJsonObject {
  return {
    abstain: false,
    ops: calls.map(({ id: callId, name, arguments: input }): WorldJsonObject => {
      if (plan?.singleDecision && calls.length !== 1) return { kind: 'invalid_tool', callId }
      const args = objectValue(input)
      if (!args || !tools.some(tool => tool.name === name)) return { kind: 'invalid_tool', callId }
      if (plan) {
        const route = plan.routes.find(row => row.name === name)
        if (route) {
          if (typeof args.choice !== 'number' || !route.choices.includes(args.choice))
            return { kind: 'invalid_tool', callId }
          return { kind: 'world_action', callId, actionType: 'interact', parameters: args }
        }
        const choice = args.choice
        if (name === 'interact' && typeof choice === 'number' && plan.routes.some(row => row.choices.includes(choice)))
          return { kind: 'invalid_tool', callId }
      }
      if (name === 'move' || name === 'interact')
        return { kind: 'world_action', callId, actionType: name, parameters: args }
      if (name !== 'express' && name !== 'retire_habit') {
        if (plan && !plan.queryNames.includes(name)) return { kind: 'invalid_tool', callId }
        return { kind: 'query', callId, tool: name, args }
      }
      if (['kind', 'callId', 'op'].some(key => Object.hasOwn(args, key))) return { kind: 'invalid_arguments', callId }
      return name === 'express' ? { kind: 'express', callId, ...args } : { kind: 'mind_op', callId, op: name, ...args }
    }),
  }
}

// A single-use link from the dispatched window to the Host's settlement.
// Never retain the assistant message (reasoning, signatures), query output or
// private operation receipts in a provider's cross-activation history.
export interface CommittedTurn {
  calls?: { id: string; name: string; args: WorldJsonObject }[]
}

// The activation signal is unique even for simultaneous candidates of the same role.
// No pi-ai message is attached to the logical request, the loop or the inspector.
type ObservedReceipts = (results: readonly WorldJsonObject[], invalidated: boolean, formatError: boolean) => void
type Transcript = {
  observe?: ObservedReceipts
  scriptedRaw?: boolean
  receiptNow?: () => number
  owner: string
  messages: Message[]
  pending: ToolCall[]
  batch: boolean
  singleDecision?: boolean
  windowIndex?: number
  closedReceipts?: string
  outcome?: CommittedTurn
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
// Core may choose the smaller authorized window during this synchronous preflight.
// Only sizes cross this boundary. Neither candidate's messages leave the provider.
type InputObserver = (
  inputTokens: number,
  inputCapacity?: number,
  currentWindow?: { readonly inputTokens: number; selected: boolean },
) => void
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
export function observeTurnInput(input: number, capacity?: number, currentTokens?: () => number) {
  // Most requests never reach the memory trigger. Only measure an alternative
  // if Core needs its size, and reuse that measurement when it is selected.
  let measured: number | undefined
  const current = currentTokens && {
    get inputTokens() {
      return (measured ??= currentTokens())
    },
    selected: false,
  }
  dispatch.getStore()?.observeInput?.(input, capacity, current)
  return current?.selected ? current.inputTokens : input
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
export function pendingRawReply(signal: AbortSignal) {
  return turns.get(signal)?.scriptedRaw === true
}
export function completeTurnTools(
  signal: AbortSignal,
  receipts: readonly WorldJsonObject[],
  invalidate = false,
  formatError = false,
) {
  const turn = turns.get(signal)
  if (!turn) return
  // Core's single activity decision predates call IDs. Pair only this response's unique call
  // with its unique receipt and keep the original receipt intact for window comparison.
  const paired =
    !invalidate &&
    !formatError &&
    turn.singleDecision &&
    !turn.batch &&
    turn.pending.length === 1 &&
    receipts.length === 1 &&
    receipts[0]!.callId === undefined
      ? [{ ...receipts[0]!, callId: turn.pending[0]!.id }]
      : receipts
  const observer = turn.observe
  delete turn.scriptedRaw
  delete turn.observe
  const receiptNow = turn.receiptNow
  delete turn.receiptNow
  if (observer) {
    try {
      const result: unknown = observer(paired, invalidate, formatError)
      if (result !== undefined) void Promise.resolve(result).catch(() => {})
    } catch {
      // Receipt observation cannot interrupt transcript settlement or format repair.
    }
  }
  const covered = !invalidate && !formatError && coversReceipts(turn, paired)
  if (turn.outcome) {
    if (!invalidate && !formatError && !receipts.length && !turn.pending.length) turn.outcome.calls = []
    else if (
      covered &&
      turn.pending.every((call, i) => {
        const receipt = receipts[i]!
        return (
          !call.argumentsError &&
          receipt.status === 'accepted' &&
          ((call.name === 'express' && receipt.kind === 'express' && call.arguments.scope !== 'self') ||
            ((call.name === 'move' || call.name === 'interact') && receipt.kind === 'world_action'))
        )
      })
    )
      turn.outcome.calls = turn.pending.map(({ id, name, arguments: args }) => ({
        id,
        name,
        args: structuredClone(args) as WorldJsonObject,
      }))
    delete turn.outcome
  }
  for (const [index, call] of turn.pending.entries()) {
    const receipt = formatError
      ? { status: 'format_error' }
      : turn.batch
        ? { receipts }
        : (paired[index] ?? { status: 'skipped' })
    turn.messages.push({
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: 'text', text: JSON.stringify(receipt) }],
      isError: formatError || receipt.status === 'rejected',
      timestamp: receiptNow?.() ?? Date.now(),
    })
  }
  if (!formatError) {
    // A repair still needs its original window. Once the step closes, keep
    // the user/assistant/result ordering without replaying an obsolete scene.
    if (covered) {
      turn.closedReceipts = JSON.stringify(receipts)
      if (turn.windowIndex !== undefined)
        turn.messages[turn.windowIndex] = { role: 'user', content: '此前步骤的工具调用与回执，已处理。', timestamp: 0 }
    } else delete turn.closedReceipts
    delete turn.windowIndex
  }
  turn.pending = []
  if (invalidate) turns.delete(signal)
}
export function turnTranscript(signal: AbortSignal, owner: string, call: ChatCall, windowFirst = !!call.historySeqs) {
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
  const outcome: CommittedTurn | undefined =
    call.historySeqs && call.toolProtocolMode === 'native_multi' && !call.formatRepair && !state.messages.length
      ? {}
      : undefined
  const context = call.messages.find((_, i) => call.inspection?.sources[i]?.source === 'context')
  const window = decisionWindow(context, state.closedReceipts)
  const user = call.formatRepair
    ? call.messages.at(-1)
    : (window ?? context ?? call.messages.findLast(m => m.role === 'user'))
  return {
    window,
    outcome,
    history: state.messages,
    check: activation?.check,
    activation: signal,
    append(message: AssistantMessage, observe?: ObservedReceipts, receiptNow?: () => number, scriptedRaw = false) {
      signal.throwIfAborted()
      if (scriptedRaw) state.scriptedRaw = true
      if (observe) state.observe = observe
      if (receiptNow) state.receiptNow = receiptNow
      if (outcome) state.outcome = outcome
      state.batch = call.toolProtocolMode === 'batch_single'
      state.singleDecision = call.toolProtocolMode === 'native_multi' && call.turnToolPlan?.singleDecision === true
      state.pending = message.content.filter(block => block.type === 'toolCall')
      // Explicit compact menus put the fresh window before the signed steps.
      // In ordinary multi-tool turns retain the current window until settlement.
      if (user && !windowFirst) {
        if (window && !call.formatRepair) state.windowIndex = state.messages.length
        state.messages.push({ role: 'user', content: user.content, timestamp: 0 })
      }
      state.messages.push(message)
    },
  }
}
