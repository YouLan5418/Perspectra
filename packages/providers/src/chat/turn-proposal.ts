import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { objectValue } from './value.ts'
import { renderRequest, type ChatCall, type ChatMessage } from './wire.ts'

export type ToolProtocolMode = 'legacy_single' | 'batch_single' | 'native_multi'
export const nativeReminder =
  '只用原生工具，正文不写对白或工具。direct/private 仅限现场的其他人。沉默单独用 abstain 工具，若无则只回复 abstain。'
export function toolProtocolMode(value: unknown): ToolProtocolMode {
  if (value === undefined) return 'native_multi'
  if (value === 'legacy_single' || value === 'batch_single' || value === 'native_multi') return value
  throw new TypeError('未知角色工具协议。')
}
export type ToolSpec = { name: string; description: string; schema: WorldJsonObject }

// These names and descriptions also back the read-only creator catalog. No per-turn inputs are published.
export const actionTools = {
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

// A single-use link from the dispatched window to the Host's settlement.
// Never retain the assistant message (reasoning, signatures), query output or
// private operation receipts in a provider's cross-activation history.
export interface CommittedTurn {
  origin?: Pick<AssistantMessage, 'api' | 'provider' | 'model'>
  calls?: { id: string; name: string; args: WorldJsonObject }[]
}

// No pi-ai message is attached to the logical request, the loop or the inspector.
type ObservedReceipts = (results: readonly WorldJsonObject[], invalidated: boolean, formatError: boolean) => void
type Transcript = {
  replayableActions?: Set<string>
  activation?: AbortSignal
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
function decisionWindow(message: ChatMessage | undefined, closed?: string, rendered?: ChatCall['rendered']) {
  if (message?.role !== 'user' || !rendered) return
  if (!closed) return { message, rendered }
  const { operationReceipts, ...context } = rendered.input.context
  if (JSON.stringify(operationReceipts) !== closed) return { message, rendered }
  const compact = renderRequest({ ...rendered.input, context }, rendered.notes)
  return { message: { role: 'user', content: compact.content }, rendered: compact.rendered }
}

/** Activation-local history. Only settled messages may be inherited by a new middleware candidate. */
export interface TurnSession {
  turn?: Transcript
}
export function forkSession({ turn }: TurnSession): TurnSession {
  return turn && !turn.pending.length
    ? {
        turn: {
          owner: turn.owner,
          batch: turn.batch,
          messages: structuredClone(turn.messages),
          pending: [],
          ...(turn.closedReceipts && { closedReceipts: turn.closedReceipts }),
        },
      }
    : {}
}

export interface ModelDispatch {
  readonly session: TurnSession
  readonly activation: AbortSignal
  readonly asOfWorldSeq?: number
  readonly check: () => void
  readonly spend: () => void
  readonly retryProtocol?: (next: ChatCall, accept: () => void) => boolean
  readonly observeInput?: InputObserver
}
// Core may choose the smaller authorized window during this synchronous preflight.
// Only sizes cross this boundary. Neither candidate's messages leave the provider.
type InputObserver = (
  inputTokens: number,
  inputCapacity?: number,
  currentWindow?: { readonly inputTokens: number; selected: boolean },
) => void
export function observeTurnInput(
  observe: InputObserver | undefined,
  input: number,
  capacity?: number,
  currentTokens?: () => number,
) {
  // Most requests never reach the memory trigger. Only measure an alternative
  // if Core needs its size, and reuse that measurement when it is selected.
  let measured: number | undefined
  const current = currentTokens && {
    get inputTokens() {
      return (measured ??= currentTokens())
    },
    selected: false,
  }
  observe?.(input, capacity, current)
  return current?.selected ? current.inputTokens : input
}
export function pendingRawReply(session: TurnSession) {
  return session.turn?.scriptedRaw === true
}
export function completeTurnTools(
  session: TurnSession,
  receipts: readonly WorldJsonObject[],
  invalidate = false,
  formatError = false,
) {
  const turn = session.turn
  if (!turn) return
  if (turn.activation?.aborted) invalidate = true
  // Some custom loops return receipts without IDs. Pair only this response's unique call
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
          ((call.name === 'express' &&
            receipt.kind === 'express' &&
            call.arguments.scope !== 'self' &&
            (!turn.singleDecision || call.arguments.scope === undefined || call.arguments.scope === 'scene_public')) ||
            (turn.replayableActions?.has(call.id) && receipt.kind === 'world_action'))
        )
      })
    ) {
      // pi-ai joins a Responses call_id and the response-local item id with "|".
      // Only the call_id belongs in a new wake, after matching the full receipt above.
      const responses = turn.outcome.origin?.api === 'openai-responses'
      turn.outcome.calls = turn.pending.map(({ id, name, arguments: args }) => ({
        id: responses ? id.split('|', 1)[0]! : id,
        name,
        args: structuredClone(args) as WorldJsonObject,
      }))
    }
    delete turn.outcome
    delete turn.replayableActions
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
  if (invalidate) delete session.turn
}
export function turnTranscript(
  session: TurnSession,
  owner: string,
  call: ChatCall,
  windowFirst = !!call.historySeqs,
  activation?: AbortSignal,
) {
  let turn = session.turn
  if (turn && (turn.owner !== owner || turn.pending.length)) {
    completeTurnTools(session, [], true)
    turn = undefined
  }
  if (!turn) {
    turn = { owner, messages: [], pending: [], batch: call.toolProtocolMode === 'batch_single' }
    session.turn = turn
  }
  const state = turn
  if (activation) state.activation = activation
  const outcome: CommittedTurn | undefined =
    call.historySeqs && call.toolProtocolMode === 'native_multi' && !call.formatRepair && !state.messages.length
      ? {}
      : undefined
  const context = call.messages.find((_, i) => call.inspection?.sources[i]?.source === 'context')
  const current = decisionWindow(context, state.closedReceipts, call.rendered)
  const window = current?.message
  const user = call.formatRepair
    ? call.messages.at(-1)
    : (window ?? context ?? call.messages.findLast(m => m.role === 'user'))
  return {
    window,
    rendered: current?.rendered,
    outcome,
    history: state.messages,
    // A repair reuses the original position. Attach the selected grant to a new transcript
    // before serialization, so an earlier, larger window cannot return via private history.
    historyFor(selected?: ChatMessage) {
      const index = state.windowIndex
      if (!call.formatRepair || !selected || index === undefined) return state.messages
      return state.messages.with(index, { role: 'user', content: selected.content, timestamp: 0 })
    },
    append(message: AssistantMessage, observe?: ObservedReceipts, receiptNow?: () => number, scriptedRaw = false) {
      activation?.throwIfAborted()
      if (scriptedRaw) state.scriptedRaw = true
      if (observe) state.observe = observe
      if (receiptNow) state.receiptNow = receiptNow
      state.batch = call.toolProtocolMode === 'batch_single'
      state.singleDecision = call.toolProtocolMode === 'native_multi' && call.catalog?.singleDecision === true
      state.pending = message.content.filter(block => block.type === 'toolCall')
      if (outcome) {
        // Preserve wire IDs even on gateways where pi-ai normalizes foreign calls.
        outcome.origin = { api: message.api, provider: message.provider, model: message.model }
        state.outcome = outcome
        state.replayableActions = new Set()
        for (const tool of state.pending) {
          const entry = call.catalog?.entries.find(e => e.name === tool.name)
          // Never carry an activity operation (including private arguments) across wakes.
          if (entry?.kind !== 'world_action' || call.catalog?.singleDecision) continue
          // Any interaction can carry private authored text. Only retain the selection
          // itself, and never rewrite a call to drop fields before replaying it.
          if (entry.actionType === 'interact') {
            const args = objectValue(tool.arguments)
            if (!args || Object.keys(args).some(k => k !== 'choice' && k !== 'arguments')) continue
            if (args.choice !== undefined && typeof args.choice !== 'number') continue
            const fields = objectValue(args.arguments)
            if (args.arguments !== undefined && (!fields || Object.keys(fields).length)) continue
          }
          state.replayableActions.add(tool.id)
        }
      }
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
