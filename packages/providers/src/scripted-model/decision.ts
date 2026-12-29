import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import type { ChatCall } from '../chat/wire.ts'
import { defaultSubmissionTool, nativeProposal, turnTranscript, type ToolProtocolMode } from '../chat/turn-proposal.ts'
import { context, payloadOf, singleToolSchema } from '../chat/provider.ts'

/** Only an isolated in-process Lens channel can supply this peer. An installed
 * transport cannot opt in by choosing a particular name. */
export interface ScriptedDispatch {
  actorId: string
  asOfWorldSeq?: number
  activation: AbortSignal
  signal: AbortSignal
  protocol: ToolProtocolMode
  prepared: ChatCall
  authorized: WorldJsonObject
  messages: WorldJsonValue
  tools: readonly { name: string; description: string; schema: WorldJsonObject }[]
}
export type ScriptedReply = {
  /** Process-local metadata for the Host's isolated transport. Never accepted on the reply wire. */
  receiptNow?: () => number
  calls: readonly { name: string; arguments: WorldJsonObject }[]
  settle: (
    receipts: readonly WorldJsonObject[],
    invalidated: boolean,
    formatError: boolean,
    wireIds?: readonly string[],
  ) => void
}
export type ScriptedPeer = (window: ScriptedDispatch) => Promise<ScriptedReply>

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
) {
  signal.throwIfAborted()
  const protocol = prepared.toolProtocolMode ?? 'legacy_single'
  const transcript = turnTranscript(signal, 'lens:' + actorId + ':' + protocol, prepared)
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
  transcript.check?.()
  const response = await peer({
    actorId,
    signal,
    protocol,
    activation: transcript.activation,
    prepared,
    authorized,
    tools,
    messages: structuredClone(wire.messages) as unknown as WorldJsonValue,
  })
  signal.throwIfAborted()
  const calls: ToolCall[] = response.calls.map(({ name, arguments: args }, i) => ({
    type: 'toolCall',
    name,
    arguments: args,
    id: 'lens_' + transcript.history.length + '_' + (i + 1),
  }))
  let answer: AssistantMessage
  if (protocol === 'native_multi') {
    answer = asMessage(calls.length ? calls : [{ type: 'text', text: 'abstain' }])
  } else {
    const first = calls[0]
    const args =
      protocol === 'batch_single'
        ? calls.length
          ? nativeProposal(
              calls.map(c => ({ id: c.id, name: c.name, arguments: c.arguments as WorldJsonValue })),
              prepared.tools ?? [],
              prepared.turnToolPlan,
            )
          : { abstain: true, ops: [] }
        : !first
          ? { decision: 'abstain' }
          : first.name === defaultSubmissionTool
            ? first.arguments
            : { decision: 'perform', actionType: first.name, parameters: first.arguments }
    answer = asMessage([
      { type: 'toolCall', name: defaultSubmissionTool, id: 'lens_batch_' + transcript.history.length, arguments: args },
    ])
  }
  const result = payloadOf(answer, defaultSubmissionTool, prepared, false)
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
  )
  return result
}
