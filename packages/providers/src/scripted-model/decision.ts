import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'
import { isJsonObject, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { ChatCall } from '../chat/wire.ts'
import {
  defaultSubmissionTool,
  turnTranscript,
  type ModelDispatch,
  type ToolProtocolMode,
} from '../chat/turn-proposal.ts'
import { decodeNativeCalls } from '../chat/tool-encoding.ts'
import { ChatTransportError, context, payloadOf, singleToolSchema } from '../chat/provider.ts'

/** Only an isolated in-process Lens channel can supply this peer. An installed
 * transport cannot opt in by choosing a particular name. */
export interface ScriptedDispatch {
  actorId: string
  decisionId?: string
  asOfWorldSeq?: number
  activation: AbortSignal
  signal: AbortSignal
  protocol: ToolProtocolMode
  prepared: ChatCall
  rendered?: NonNullable<ChatCall['rendered']>
  contextIndex?: number
  authorized: WorldJsonObject
  messages: WorldJsonValue
  tools: readonly { name: string; description: string; schema: WorldJsonObject }[]
}
type Calls = readonly { name: string; arguments: WorldJsonObject }[]
type RawReply = {
  content?: string
  toolCalls?: readonly { id?: string; name: string; arguments?: WorldJsonObject; rawArguments?: string }[]
}
export type ScriptedReply = ({ calls: Calls; raw?: undefined } | { raw: RawReply; calls?: Calls }) & {
  /** Process-local metadata for the Host's isolated transport. Never accepted on the reply wire. */
  receiptNow?: () => number
  settle: (
    receipts: readonly WorldJsonObject[],
    invalidated: boolean,
    formatError: boolean,
    wireIds?: readonly string[],
  ) => void
}
export type ScriptedPeer = (window: ScriptedDispatch) => Promise<ScriptedReply>

function rawCall(call: NonNullable<RawReply['toolCalls']>[number], fallbackId: string): ToolCall {
  const base = { type: 'toolCall' as const, name: call.name, id: call.id ?? fallbackId }
  if (call.rawArguments === undefined) return { ...base, arguments: structuredClone(call.arguments ?? {}) }
  try {
    const args: unknown = JSON.parse(call.rawArguments)
    if (isJsonObject(args)) return { ...base, arguments: args as WorldJsonObject }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  // Match toolArguments in the official transport, including non-object JSON.
  return { ...base, arguments: {}, argumentsError: 'Invalid arguments\n\nReceived arguments:\n' + call.rawArguments }
}

function asMessage(content: AssistantMessage['content']): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'openai',
    model: 'lens-scripted',
    timestamp: 0,
    stopReason: content.some(b => b.type === 'toolCall') ? 'toolUse' : 'stop',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  }
}

/** This adapter replaces the transport only. Keep the provider's menu, tool routing,
 * transcript, argument decoder and preset output. No network client or API key. */
export async function scriptedSend(
  peer: ScriptedPeer,
  actorId: string,
  prepared: ChatCall,
  authorized: WorldJsonObject,
  signal: AbortSignal,
  prompt?: string,
  dispatch?: ModelDispatch,
) {
  signal.throwIfAborted()
  const protocol = prepared.toolProtocolMode ?? 'legacy_single'
  const transcript = turnTranscript(
    dispatch?.session ?? {},
    'lens:' + actorId + ':' + protocol,
    prepared,
    !!prepared.historySeqs,
    dispatch?.activation ?? signal,
  )
  const messages = [...prepared.messages]
  let index = prepared.inspection?.sources.findIndex(s => s.source === 'context') ?? -1
  if (prompt?.trim()) {
    messages.splice(1, 0, { role: 'system', content: '角色表现预设：' + prompt })
    if (index >= 1) index++
  }
  if (transcript.window && index >= 0) messages[index] = transcript.window
  const tools =
    protocol === 'native_multi'
      ? (prepared.tools ?? [])
      : [{ name: defaultSubmissionTool, description: prepared.description, schema: singleToolSchema(prepared.schema) }]
  const wire = context(
    messages,
    'openai',
    'lens-scripted',
    tools,
    transcript.history,
    index,
    prepared.formatRepair,
    prepared.historySeqs ? prepared.toolProtocolMode : undefined,
  )
  dispatch?.check()
  // normalizeContext adds one leading tool definition message. Signed history may precede the window.
  const contextIndex = index + (tools.length ? 1 : 0) + (prepared.historySeqs ? 0 : transcript.history.length)
  const rendered = transcript.rendered ?? prepared.rendered
  const contextMessage = wire.messages[contextIndex]
  const response = await peer({
    actorId,
    signal,
    protocol,
    activation: dispatch?.activation ?? signal,
    ...(dispatch?.asOfWorldSeq !== undefined && { asOfWorldSeq: dispatch.asOfWorldSeq }),
    ...(prepared.inspection?.decisionId && { decisionId: prepared.inspection.decisionId }),
    prepared,
    ...(index >= 0 &&
      rendered &&
      contextMessage?.role === 'user' &&
      contextMessage.content === messages[index]?.content && { rendered, contextIndex }),
    authorized,
    tools,
    messages: structuredClone(wire.messages) as unknown as WorldJsonValue,
  })
  signal.throwIfAborted()
  const id = (i: number) => 'lens_' + transcript.history.length + '_' + (i + 1)
  const calls: ToolCall[] = response.raw
    ? (response.raw.toolCalls ?? []).map((call, i) => rawCall(call, id(i)))
    : response.calls.map(({ name, arguments: args }, i) => ({
        type: 'toolCall',
        name,
        arguments: args,
        id: id(i),
      }))
  let answer: AssistantMessage
  let invalid = false
  if (response.raw) {
    const content: AssistantMessage['content'] = []
    if (response.raw.content !== undefined) content.push({ type: 'text', text: response.raw.content })
    answer = asMessage([...content, ...calls])
  } else if (protocol === 'native_multi') {
    answer = asMessage(calls.length ? calls : [{ type: 'text', text: 'abstain' }])
  } else {
    const first = calls[0]
    const args =
      protocol === 'batch_single'
        ? calls.length
          ? decodeNativeCalls(
              calls.map(c => ({ id: c.id, name: c.name, arguments: c.arguments as WorldJsonValue })),
              prepared.catalog,
            )
          : { abstain: true, ops: [] }
        : calls.length > 1
          ? null
          : !first
            ? { decision: 'abstain' }
            : first.name === defaultSubmissionTool
              ? first.arguments
              : { decision: 'perform', actionType: first.name, parameters: first.arguments }
    invalid = args === null
    answer = asMessage([
      {
        type: 'toolCall',
        name: defaultSubmissionTool,
        id: 'lens_batch_' + transcript.history.length,
        arguments: args ?? {},
      },
    ])
  }
  let result: WorldJsonValue
  try {
    result = invalid ? null : payloadOf(answer, defaultSubmissionTool, prepared, false)
  } catch (error) {
    // The isolated peer already answered. An empty answer or malformed legacy
    // envelope is an invalid payload, not a transport/plugin failure.
    if (!response.raw || !(error instanceof ChatTransportError)) throw error
    result = null
  }
  transcript.append(
    answer,
    (rows, invalidated, formatError) =>
      response.settle(
        rows,
        invalidated,
        formatError,
        calls.map(c => c.id),
      ),
    response.receiptNow,
    !!response.raw,
  )
  return result
}
