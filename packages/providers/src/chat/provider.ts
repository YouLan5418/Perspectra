import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  ProviderStreams,
  SimpleStreamOptions,
  ToolCall,
} from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { randomUUID } from 'node:crypto'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { hasCatalogLimits, piModel, usesDeepSeekThinking, type ModelTarget } from './pi-model.ts'
import { providerProtocol, type ProviderProtocol } from './protocol.ts'
import { FrozenContext, type EpochOptions } from '../contexts/frozen.ts'
import {
  estimateRequestTokens,
  type ContextSegments,
  type InspectedUsage,
  type PresetOrigin,
  type RequestInspector,
} from './request-inspector.ts'
import {
  effectivePromptCacheMode,
  promptCacheMode,
  promptCachePayload,
  promptCacheHeaders,
  type EffectivePromptCacheMode,
  type PromptCacheMode,
} from './prompt-cache.ts'
import { rolePreset, type RolePreset } from './preset.ts'
import type { ThinkingLevel } from './thinking.ts'
import { objectValue, textValue } from './value.ts'
import {
  abstainDeclaration,
  type ModelDispatch,
  defaultSubmissionTool,
  nativeReminder,
  observeTurnInput,
  turnTranscript,
} from './turn-proposal.ts'
import { decodeNativeCalls } from './tool-encoding.ts'
import { toolEvidence, type ToolEvidence } from './tool-evidence.ts'
import { attentionGrants, intentCall, type ChatCall, type ChatMessage } from './wire.ts'

/** What one call did, for a caller that shows or budgets its own provider traffic. Never content. */
export interface ChatCallObservation {
  readonly segments?: ContextSegments
  readonly usage?: InspectedUsage
  readonly cacheMode?: EffectivePromptCacheMode
  readonly httpAttempts?: number
  readonly preflightLimit?: 'context' | 'output'
  readonly usageReported?: boolean
  readonly invalidUsage?: boolean
  readonly kind: 'character' | 'intent'
  readonly model: string
  readonly durationMs: number
  readonly status: 'ok' | 'failed'
  /** HTTP status when the endpoint answered at all. Absent for transport failures, so a refusal stays distinguishable from an unreachable service. */
  readonly httpStatus?: number
}

/**
 * The per-call limits the Host states in its interpretation profile. It is declared here structurally
 * rather than imported from the application: an adapter may not depend on who calls it, and the profile
 * the Host passes - which carries more than this - still satisfies it.
 */
export interface ChatCallProfile {
  readonly modelId: string
  readonly timeoutMs: number
  readonly maxOutputTokens?: number
}

export interface ChatProviderOptions {
  readonly epoch?: EpochOptions
  readonly cacheMode?: PromptCacheMode
  /** Defaults to OpenAI-compatible, the protocol most gateways speak. */
  readonly protocol?: ProviderProtocol
  /** The full request address, as the connection stores it. */
  readonly endpoint: URL
  readonly model: string
  /** The Host's Secret. It is used for one header and never stored, hashed, echoed or reported. */
  readonly apiKey?: string
  readonly timeoutMs?: number
  readonly preset?: RolePreset
  readonly temperature?: number
  readonly maxOutputTokens?: number
  readonly toolName?: string
  readonly thinkingLevel?: ThinkingLevel
  /** Injected so the transport can be tested; the Google adapter cannot take one and always uses the platform's. */
  readonly fetch?: typeof globalThis.fetch
  readonly inspector?: RequestInspector
  readonly presetOrigin?: PresetOrigin
  readonly onAttempt?: (ordinal: number) => void
  readonly maxRetries?: number
  readonly onCall?: (observation: ChatCallObservation) => void
}

/** A call the endpoint did not answer with a payload at all. That is a provider failure, not a proposal. */
export class ChatTransportError extends Error {}
export class ToolProtocolError extends ChatTransportError {}
class CapacityError extends ChatTransportError {
  readonly limit: 'context' | 'output'
  constructor(limit: 'context' | 'output', message: string) {
    super(message)
    this.limit = limit
  }
}

const APIS: Record<ProviderProtocol, () => ProviderStreams> = {
  openai: openAICompletionsApi,
  'openai-responses': openAIResponsesApi,
  anthropic: anthropicMessagesApi,
  google: googleGenerativeAIApi,
}
const THINKING_FLOOR = { low: 8192, medium: 16384, high: 32768 } as const
const NOT_STREAMED = '模型接口未返回流式响应（SSE）；请确认接口支持 stream。'

/**
 * The request shape this adapter sent before pi-ai, kept for an endpoint the catalog does not describe on this
 * host: system messages stay `system` and in place, the output cap is `max_tokens`, and nothing vendor-specific
 * such as `store` or eager tool streaming is added. Preset system nodes keep their place on every OpenAI-compatible
 * endpoint, catalog-described or not, because their position is part of how the author shapes the character.
 */
function callModel(target: ModelTarget): Model<Api> {
  const declared = piModel(target)
  if (target.protocol === 'openai-responses') {
    // Each turn declares one fixed tool set. Keep it at the top level even on models that
    // support additional_tools, and let pi-ai emit strict:false for our optional fields.
    return {
      ...declared,
      compat: {
        ...declared.compat,
        supportsMidConvoSystemMessages: true,
        supportsStrictMode: true,
        supportsAdditionalTools: false,
        supportsToolSearch: false,
      },
    } as Model<Api>
  }
  // pi-ai needs an explicit off mapping for standard reasoning_effort. Catalog restrictions and
  // vendor-specific mappings still win; unset levels have their generated fields stripped below.
  const model: Model<Api> =
    target.protocol === 'openai' && declared.reasoning
      ? { ...declared, thinkingLevelMap: { off: 'none', ...declared.thinkingLevelMap } }
      : declared
  if (model.compat !== undefined)
    return target.protocol === 'openai'
      ? ({ ...model, compat: { ...model.compat, supportsMidConvoSystemMessages: true } } as Model<Api>)
      : model
  if (target.protocol === 'openai')
    return {
      ...model,
      compat: {
        supportsDeveloperRole: false,
        supportsStore: false,
        maxTokensField: 'max_tokens',
        supportsMidConvoSystemMessages: true,
      },
    } as Model<Api>
  if (target.protocol === 'anthropic')
    return { ...model, compat: { supportsEagerToolInputStreaming: false } } as Model<Api>
  return model
}

interface DecisionTool {
  readonly name: string
  readonly description: string
  readonly schema: ChatCall['schema']
}

// A required tool is only a format constraint. The role must be able to decline the
// opportunity without a visible expression, a world operation, or even a query.
const abstainTool: DecisionTool = {
  ...abstainDeclaration,
  schema: { type: 'object', additionalProperties: false, properties: {} },
}

export function context(
  messages: readonly ChatMessage[],
  protocol: ProviderProtocol,
  model: string,
  tools?: readonly DecisionTool[],
  history: readonly Message[] = [],
  contextIndex = -1,
  repair = false,
  frozen?: ChatCall['toolProtocolMode'],
  inventoryEnd?: number,
) {
  if (
    protocol !== 'openai' &&
    protocol !== 'openai-responses' &&
    messages.filter(m => m.role === 'user' || m.role === 'assistant').at(-1)?.role !== 'user'
  )
    throw new TypeError('原生协议请求须以 user 消息结束；请调整末尾 assistant 预设节点。')
  const converted = messages.map((message): Message => {
    if (message.role === 'system' || message.role === 'developer')
      return { role: 'system', content: message.content, timestamp: 0 }
    if (message.role === 'user') return { role: 'user', content: message.content, timestamp: 0 }
    if (message.role === 'assistant')
      return {
        role: 'assistant',
        content: [{ type: 'text', text: message.content }],
        api: 'prefill',
        provider: 'prefill',
        model,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: 0,
      } as AssistantMessage
    throw new TypeError('此协议不支持消息身份：' + message.role)
  })
  // A repair already has the current user request in the transcript. Only append the correction.
  if (history.length) {
    const position =
      contextIndex >= 0
        ? contextIndex
        : Math.max(
            0,
            converted.findLastIndex(m => m.role === 'user'),
          )
    if (frozen && contextIndex >= 0) {
      const resume: Message[] = repair
        ? []
        : [
            {
              role: 'user',
              content:
                '以上是本次唤醒中已经处理的工具调用与回执。按最新场景和剩余额度继续决定，无需重复操作或发言。' +
                (frozen === 'native_multi' ? nativeReminder : ''),
              timestamp: 0,
            },
          ]
      converted.splice(position + 1, 0, ...history, ...resume)
    } else converted.splice(position, repair && contextIndex >= 0 ? 1 : 0, ...history)
  }
  // Google gateways can reuse complete contents across scene changes. Split at
  // the renderer's offset, leaving both halves ahead of any signed tool history.
  if (protocol === 'google' && frozen === 'native_multi' && inventoryEnd) {
    const text = messages[contextIndex]!.content
    if (inventoryEnd < text.length)
      converted.splice(
        contextIndex,
        1,
        { role: 'user', content: text.slice(0, inventoryEnd), timestamp: 0 },
        { role: 'user', content: text.slice(inventoryEnd), timestamp: 0 },
      )
  }
  return normalizeContext({
    messages: converted,
    ...(tools
      ? {
          tools: tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.schema as never,
          })),
        }
      : {}),
  })
}

/**
 * An unset level means no thinking field at all, as before pi-ai: pi-ai writes its own "disabled" otherwise,
 * which a model that cannot turn thinking off refuses. The one exception is the DeepSeek wire format's
 * character decision, which this adapter always sent with thinking disabled.
 */
export function thinkingPayload(
  model: Model<Api>,
  protocol: ProviderProtocol,
  payload: Record<string, unknown>,
  level: ThinkingLevel | undefined,
  kind: 'character' | 'intent',
): Record<string, unknown> {
  if (protocol === 'openai-responses') {
    // No summary request. A signed reasoning item can still accompany a tool result in this turn.
    const { reasoning, ...rest } = payload
    const effort = objectValue(reasoning)?.effort
    return level === undefined || effort === undefined ? rest : { ...rest, reasoning: { effort } }
  }
  if (level !== undefined) return payload
  const next = { ...payload }
  if (protocol === 'openai') {
    for (const key of ['thinking', 'reasoning', 'reasoning_effort', 'enable_thinking', 'chat_template_kwargs'])
      delete next[key]
    if (kind === 'character' && usesDeepSeekThinking(model)) next.thinking = { type: 'disabled' }
  } else if (protocol === 'anthropic') delete next.thinking
  else if (objectValue(next.config)) {
    const { thinkingConfig: _thinking, ...config } = next.config as Record<string, unknown>
    next.config = config
  }
  return next
}

function decisionPayload(
  model: Model<Api>,
  protocol: ProviderProtocol,
  payload: Record<string, unknown>,
  toolName: string,
  enabled: boolean,
  generation: RolePreset,
  multi: boolean,
  requireNative: boolean,
): Record<string, unknown> {
  const next = { ...payload }
  if (protocol === 'openai') {
    if (requireNative) {
      next.thinking = { type: 'disabled' }
      next.tool_choice = 'required'
    } else
      next.tool_choice =
        multi || (enabled && usesDeepSeekThinking(model)) ? 'auto' : { type: 'function', function: { name: toolName } }
  } else if (protocol === 'openai-responses') {
    next.tool_choice = multi ? 'auto' : { type: 'function', name: toolName }
    if (!multi) next.parallel_tool_calls = false
    if (generation.topP !== undefined) next.top_p = generation.topP
    if (enabled) {
      delete next.temperature
      delete next.top_p
    }
  } else if (protocol === 'anthropic') {
    next.tool_choice = multi ? { type: 'auto' } : { type: 'auto', disable_parallel_tool_use: true }
    const instruction = '\n请使用 ' + toolName + ' 工具返回本次决策；不要执行其他工具。'
    if (!multi)
      next.system = Array.isArray(next.system)
        ? [...next.system, { type: 'text', text: instruction }]
        : String(next.system ?? '') + instruction
    if (generation.topP !== undefined) next.top_p = generation.topP
    if (generation.stop?.length) next.stop_sequences = generation.stop
    if (enabled) {
      delete next.temperature
      delete next.top_p
    }
  } else {
    next.config = {
      ...(next.config as Record<string, unknown>),
      toolConfig: {
        functionCallingConfig: multi ? { mode: 'AUTO' } : { mode: 'ANY', allowedFunctionNames: [toolName] },
      },
      ...(generation.topP === undefined ? {} : { topP: generation.topP }),
      ...(generation.frequencyPenalty === undefined ? {} : { frequencyPenalty: generation.frequencyPenalty }),
      ...(generation.presencePenalty === undefined ? {} : { presencePenalty: generation.presencePenalty }),
      ...(generation.stop?.length ? { stopSequences: generation.stop } : {}),
    }
  }
  return next
}

// Read-only projection of the SDK body, including protocol-specific wrappers.
function decisionRequestBody(protocol: ProviderProtocol, payload: Record<string, unknown>): Record<string, unknown> {
  if (protocol === 'anthropic') {
    // The SDK turns betas into the anthropic-beta header.
    const { betas: _betas, ...body } = payload
    return body
  }
  if (protocol !== 'google') return payload
  // Google moves the model to the URL and splits config into top-level fields.
  const {
    systemInstruction,
    tools,
    toolConfig,
    abortSignal: _signal,
    ...generationConfig
  } = payload.config as Record<string, unknown>
  return {
    contents: payload.contents,
    systemInstruction:
      typeof systemInstruction === 'string'
        ? { parts: [{ text: systemInstruction }], role: 'user' }
        : systemInstruction,
    tools,
    toolConfig,
    generationConfig,
  }
}

// pi-ai can reduce the reservation after applying the preset and thinking floor.
function decisionLimits(model: Model<Api>, wire: Record<string, unknown>, maximum: number) {
  const output = Number(
    wire.max_output_tokens ??
      wire.max_completion_tokens ??
      wire.max_tokens ??
      objectValue(wire.generationConfig)?.maxOutputTokens ??
      maximum,
  )
  const capacity = hasCatalogLimits(model) ? model.contextWindow - output : undefined
  return { output, capacity }
}

function measureDecision(
  model: Model<Api>,
  { output, capacity }: ReturnType<typeof decisionLimits>,
  proposed: number,
  current: (() => number) | undefined,
  signal?: AbortSignal,
  dispatch?: ModelDispatch,
) {
  signal?.throwIfAborted()
  const input = observeTurnInput(dispatch?.observeInput, proposed, capacity, current)
  signal?.throwIfAborted()
  if (capacity !== undefined) {
    if (output > model.maxTokens)
      throw new CapacityError(
        'output',
        `本次请求容量估算中的输出预留为 ${output} tokens，超过模型输出上限 ${model.maxTokens}。`,
      )
    if (input > capacity)
      throw new CapacityError(
        'context',
        `本次请求估算输入 ${input} tokens，预留输出 ${output}，超过模型上下文容量 ${model.contextWindow}。`,
      )
  }
  return input
}

/** Use the same model-authored arguments for Host validation and the inspector, including invalid JSON. */
function toolArguments(call: ToolCall): WorldJsonValue {
  const broken = call.argumentsError
  if (broken === undefined) return call.arguments as WorldJsonValue
  const marker = '\n\nReceived arguments:\n'
  const start = broken.indexOf(marker)
  return start < 0 ? broken : broken.slice(start + marker.length)
}

function sdkUsage(message: AssistantMessage, exchange: Exchange): InspectedUsage | undefined {
  const usage = message.usage
  if (
    exchange.invalidUsage ||
    ![usage.input, usage.cacheRead, usage.cacheWrite, usage.output, usage.totalTokens].every(validCount)
  )
    return undefined
  return {
    inputTokens: usage.input + usage.cacheRead + usage.cacheWrite,
    uncachedInputTokens: usage.input,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    outputTokens: usage.output,
    totalTokens: usage.totalTokens,
    source: 'sdk',
  }
}
/** Shapes the assembled answer as content blocks the request inspector already reads; signatures are not kept. */
function inspected(message: AssistantMessage, privateTranscript: boolean): Record<string, unknown> {
  return {
    content: message.content.flatMap((block): Record<string, unknown>[] =>
      block.type === 'text'
        ? [{ type: 'text', text: block.text }]
        : block.type === 'toolCall'
          ? [{ type: 'tool_use', id: block.id, name: block.name, input: toolArguments(block) }]
          : privateTranscript || block.redacted
            ? []
            : [{ type: 'thinking', thinking: block.thinking }],
    ),
    stop_reason: message.rawStopReason ?? message.stopReason,
  }
}

export function payloadOf(
  message: AssistantMessage,
  toolName: string,
  prepared: ChatCall,
  requireNative: boolean,
): WorldJsonValue {
  const calls = message.content.filter(block => block.type === 'toolCall')
  if (prepared.toolProtocolMode === 'native_multi') {
    if (requireNative && calls.some(call => call.name === abstainTool.name)) {
      const args = objectValue(toolArguments(calls[0]!))
      return calls.length === 1 && args && !Object.keys(args).length ? { abstain: true, ops: [] } : null
    }
    if (calls.length)
      return decodeNativeCalls(
        calls.map(call => ({ id: call.id, name: call.name, arguments: toolArguments(call) })),
        prepared.catalog,
      )
    const text = message.content
      .map(block => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim()
    if (!text) throw new ChatTransportError('模型接口未返回有效文本。')
    return text === 'abstain' || text === '"abstain"' || /^\{\s*"abstain"\s*:\s*true\s*\}$/.test(text)
      ? { abstain: true, ops: [] }
      : text
  }
  if (calls.length) {
    if (calls.length !== 1 || calls[0]!.name !== toolName) {
      if (prepared.toolProtocolMode || prepared.catalog?.singleDecision) return null
      throw new ChatTransportError('模型须返回一次指定工具调用。')
    }
    return toolArguments(calls[0]!)
  }
  const text = message.content.map(block => (block.type === 'text' ? block.text : '')).join('')
  if (!text.trim()) throw new ChatTransportError('模型接口未返回有效文本。')
  try {
    return JSON.parse(text) as WorldJsonValue
  } catch {
    // Prose is valid World JSON. Returning it lets the world classify the answer as invalid model output.
    return text
  }
}

interface Exchange {
  rejectedTools?: boolean
  invalidUsage?: boolean
  httpAttempts?: number
  usageObserved?: boolean
  httpStatus?: number
  detail?: string
  notStreamed?: boolean
  invalidResponse?: string
  stopped?: { reason: unknown }
}

// pi-ai flattens refusals into text and represents a call as "call_id|item_id".
// Check the wire identity before the Host pairs results or accepts any part of a batch.
function responseEvents(exchange: Exchange) {
  const callIds = new Set<string>()
  const started = new Map<unknown, WorldJsonObject>()
  const checkItem = (value: unknown) => {
    const item = objectValue(value)
    if (item?.status !== undefined && item.status !== 'completed') exchange.invalidResponse = '模型输出项未完成。'
    if (
      item?.type === 'message' &&
      Array.isArray(item.content) &&
      item.content.some(part => objectValue(part)?.type === 'refusal')
    )
      exchange.invalidResponse = '模型拒绝了本次请求。'
  }
  return (data: unknown) => {
    const event = objectValue(data)
    if (event?.type === 'response.completed') {
      const response = objectValue(event.response)
      if (response?.status !== 'completed' || response.error) exchange.invalidResponse = '模型响应未完成。'
      if (Array.isArray(response?.output)) response.output.forEach(checkItem)
    }
    if (event?.type === 'response.refusal.done' || event?.type === 'response.refusal.delta')
      exchange.invalidResponse = '模型拒绝了本次请求。'
    if (event?.type !== 'response.output_item.added' && event?.type !== 'response.output_item.done') return
    const item = objectValue(event.item)
    if (event.type === 'response.output_item.added') {
      if (item?.type === 'function_call') started.set(event.output_index, item)
      return
    }
    checkItem(item)
    if (item?.type !== 'function_call') return
    // pi-ai uses the identity from added and the arguments from done.
    const first = started.get(event.output_index)
    const id = textValue(item.call_id)
    if (
      !id?.trim() ||
      id.includes('|') ||
      callIds.has(id) ||
      (first && (first.call_id !== id || first.name !== item.name))
    )
      exchange.invalidResponse = '工具调用标识缺失、无效或重复。'
    else callIds.add(id)
  }
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** pi-ai clamps negative OpenAI cache misses to zero and recomputes totals. Check the original frame first. */
function validFrameUsage(usage: WorldJsonObject): boolean {
  const details = objectValue(usage.prompt_tokens_details ?? usage.input_tokens_details)
  const read = details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cached_tokens ?? 0
  const write = details?.cache_write_tokens ?? 0
  if (!validCount(read) || !validCount(write)) return false
  const prompt = usage.prompt_tokens ?? usage.input_tokens
  if (prompt !== undefined && (!validCount(prompt) || read + write > prompt)) return false
  return [
    usage.completion_tokens,
    usage.total_tokens,
    usage.input_tokens,
    usage.output_tokens,
    usage.cache_read_input_tokens,
    usage.cache_creation_input_tokens,
  ].every(value => value === undefined || validCount(value))
}

/** Wraps the transport so the HTTP status and the endpoint's own words survive pi-ai's error normalisation. */
function observingFetch(
  base: typeof globalThis.fetch,
  exchange: Exchange,
  onAttempt?: (ordinal: number) => void,
  check?: () => void,
  retry?: () => void,
): typeof globalThis.fetch {
  return (async (input, init) => {
    // A redirect could carry the key to another host; the old adapter refused them and so does this one.
    if (exchange.stopped) throw exchange.stopped.reason
    const ordinal = (exchange.httpAttempts ?? 0) + 1
    try {
      init?.signal?.throwIfAborted()
      check?.()
      // The channel already reserved the first send. A retry has to use the current reader's budget.
      if (ordinal > 1) retry?.()
      onAttempt?.(ordinal)
      // An attempt observer may synchronously cancel or replace the mounted world.
      init?.signal?.throwIfAborted()
      check?.()
    } catch (reason) {
      // pi-ai normalizes thrown fetch errors. Keep the caller's stop separate from an endpoint failure.
      exchange.stopped = { reason }
      throw reason
    }
    exchange.httpAttempts = ordinal
    exchange.usageObserved = false
    exchange.invalidUsage = false
    exchange.notStreamed = false
    const response = await base(input, { ...init, redirect: 'error' })
    exchange.httpStatus = response.status
    if (!response.ok) {
      const detail = await response.clone().text()
      exchange.detail = detail.slice(0, 512)
      exchange.rejectedTools =
        (response.status === 400 || response.status === 422) &&
        rejectsToolProtocol(detail.trimStart().startsWith('{') ? detail : exchange.detail)
    } else if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      exchange.notStreamed = true
      throw new ChatTransportError(NOT_STREAMED)
    }
    if (!response.ok || !response.body) return response
    // Observe only whether the endpoint reported numeric usage; SDK defaults alone are not reports.
    const decoder = new TextDecoder()
    let buffer = ''
    const observe = (line: string) => {
      if (!line.startsWith('data:')) return
      try {
        const frame = JSON.parse(line.slice(5))
        const usage = frame.usage ?? frame.response?.usage ?? frame.message?.usage ?? frame.usageMetadata
        if (usage && Object.values(usage).some(value => typeof value === 'number')) {
          exchange.usageObserved = true
          if (!validFrameUsage(usage)) exchange.invalidUsage = true
        }
      } catch {
        /* Non-JSON SSE control frames carry no usage. */
      }
    }
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) observe(line)
          controller.enqueue(chunk)
        },
        flush() {
          observe(buffer + decoder.decode())
        },
      }),
    )
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  }) as typeof globalThis.fetch
}

// Vertex rejects forced calls that use the publication character budget as an array bound.
// Project only the decision envelope, including a narrowed correction. Never rewrite author arguments.
export function singleToolSchema(schema: WorldJsonObject, omitOpsLimit = false): WorldJsonObject {
  const fields = { ...objectValue(schema.properties) }
  // On a narrowed repair Vertex can return null for a bare string const.
  for (const key of ['decision', 'actionType']) {
    const field = objectValue(fields[key])
    if (typeof field?.const === 'string') fields[key] = { type: 'string', enum: [field.const] }
  }
  const segments = objectValue(fields.segments)
  if (segments && typeof segments.maxItems === 'number' && segments.maxItems > 1) {
    const { maxItems: _count, ...rest } = segments
    fields.segments = rest
  }
  const before = objectValue(fields.before)
  const ops = objectValue(fields.ops)
  const items = objectValue(ops?.items)
  if (before) fields.before = singleToolSchema(before)
  if (ops && items) {
    const batch = { ...ops }
    if (omitOpsLimit && batch.maxItems === 16) delete batch.maxItems
    batch.items = singleToolSchema(items)
    fields.ops = batch
  }
  return schema.properties ? { ...schema, properties: fields } : schema
}

// A word like "invalid" elsewhere in a request error says nothing about tool support.
// Match a direct rejection of the protocol, its selection policy or its definition.
function rejectsToolProtocol(detail: string) {
  let message = detail.trim()
  if (message.startsWith('{')) {
    try {
      const body = objectValue(JSON.parse(message))
      const error = objectValue(body?.error) ?? body
      if (
        error?.code === 'unsupported_parameter' &&
        /^(tools|tool_choice|parallel_tool_calls|functions|function_call|function_declarations)$/.test(
          String(error.param),
        )
      )
        return true
      message = textValue(error?.message) ?? textValue(body?.error) ?? ''
    } catch {
      // An incomplete error envelope is not evidence of an unsupported protocol.
      return false
    }
  }
  const text = message
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/[_\s]+/g, ' ')
  return (
    /\b(?:tools?|tool call(?:s|ing)|tool choice|functions?|function call(?:s|ing)?|function declarations?|(?:tool|function) (?:schema|definition)s?) (?:is |are )?(?:not supported|unsupported|not allowed|too complex)\b/.test(
      text,
    ) ||
    /\b(?:unsupported|not support|unknown parameter:?|unsupported parameter:?) (?:multiple |parallel )?(?:tools|tool calling|tool calls|tool choice|functions|function calling|function declarations)\b/.test(
      text,
    ) ||
    /\b(?:invalid|unsupported) (?:(?:tool|function) (?:schema|definition)s?|schema for (?:tool|function)|tool choice|parallel tool calls)\b/.test(
      text,
    ) ||
    /\b(?:only (?:one|a single) tool|too many tools)\b/.test(text) ||
    /(?:不支持|不允许)(?:多个|并行)?工具(?:调用|定义|选择)?|工具(?:调用|定义|选择)(?:不支持|不允许|无效)/.test(text)
  )
}

function failure(message: AssistantMessage, exchange: Exchange): ChatTransportError {
  if (exchange.notStreamed) return new ChatTransportError(NOT_STREAMED)
  const responses = message.api === 'openai-responses'
  const status = exchange.httpStatus ?? Number(/\b([45]\d\d)\b/.exec(message.errorMessage ?? '')?.[1] ?? NaN)
  if (Number.isFinite(status) && status >= 400) {
    exchange.httpStatus = status
    const detail = exchange.detail ?? message.errorMessage ?? ''
    // Requests always stream; a gateway that refuses the stream fields should say so in the player's language.
    const hint = status === 400 && /stream/i.test(detail) ? '（接口可能不支持流式响应或 stream_options）' : ''
    // A gateway error can echo an API key, prompt or signed item. Only expose the classification.
    const Failure = exchange.rejectedTools ? ToolProtocolError : ChatTransportError
    if (responses) return new Failure('OpenAI Responses 接口返回 HTTP ' + status + hint)
    return new Failure(`chat endpoint returned HTTP ${status}${hint}${detail ? `: ${detail.slice(0, 512)}` : ''}`)
  }
  return new ChatTransportError(
    responses ? 'OpenAI Responses 请求失败或流式响应中断。' : (message.errorMessage ?? 'chat endpoint failed'),
  )
}

function checkCompletion(message: AssistantMessage, exchange: Exchange) {
  if (message.stopReason === 'error' || message.stopReason === 'aborted') throw failure(message, exchange)
  if (message.stopReason === 'length') throw new ChatTransportError('模型输出超过 token 上限。')
  if (exchange.invalidResponse) throw new ChatTransportError(exchange.invalidResponse)
}

/** Key handling shared by decisions and the connection test: a keyless connection sends no auth header. */
function credentials(protocol: ProviderProtocol, apiKey: string | undefined): Partial<SimpleStreamOptions> {
  if (apiKey) return { apiKey }
  if (protocol === 'google') throw new ChatTransportError('Google 协议需要 API Key；请在模型连接中填写。')
  return { apiKey: 'unused', headers: { authorization: null, 'x-api-key': null } }
}

/** One plain-text call for the Launcher's connection test, over the same transport the game uses. */
export async function testTextCall(
  target: ModelTarget,
  apiKey: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  const exchange: Exchange = {}
  const model = callModel(target)
  const authentication = credentials(target.protocol, apiKey)
  // A connection test is its own one-request session; Go rejects any request without one.
  const session = promptCacheHeaders(
    target.protocol,
    effectivePromptCacheMode(target.protocol, target.endpoint),
    randomUUID(),
  )
  const message = await APIS[target.protocol]()
    .streamSimple(
      model,
      context(
        [{ role: 'user', content: '请只回复 OK。这是连接测试，不包含游戏内容。' }],
        target.protocol,
        target.model,
      ),
      {
        ...authentication,
        ...(session ? { headers: { ...authentication.headers, ...session } } : {}),
        signal,
        maxTokens: 128,
        maxRetries: 0,
        cacheRetention: 'none',
        ...(target.protocol === 'openai-responses' ? { onProviderStreamEvent: responseEvents(exchange) } : {}),
        ...(target.protocol === 'google' ? {} : { fetch: observingFetch(globalThis.fetch, exchange) }),
        onPayload: payload =>
          thinkingPayload(model, target.protocol, payload as Record<string, unknown>, undefined, 'intent'),
      },
    )
    .result()
  checkCompletion(message, exchange)
  const text = message.content.map(block => (block.type === 'text' ? block.text : '')).join('')
  if (!text.trim()) throw new ChatTransportError('模型接口未返回有效文本。')
  return text
}

export interface ChatProvider {
  /** One already prepared prototype decision; no tool orchestration or implicit retries. */
  decide(request: ChatCall, signal: AbortSignal, dispatch?: ModelDispatch): Promise<WorldJsonValue>
  /** An interpretation call, with the Host's own profile limits. */
  dispatch(request: WorldJsonValue, profile: ChatCallProfile, signal: AbortSignal): Promise<WorldJsonValue>
}

/**
 * One adapter from the Host's assembled provider requests to a model endpoint, through pi-ai, and back.
 *
 * It renders and transports; it never judges. What comes back is returned as the model stated it, so the
 * world's own validator and resolution decide it. Failures that belong to the endpoint - a non-OK response,
 * an answer with no payload, a truncated or aborted call - throw.
 */
export function createChatProvider(options: ChatProviderOptions): ChatProvider {
  const frozen = options.epoch && new FrozenContext(options.epoch)
  const preset = rolePreset(options.preset ?? {})
  const protocol = providerProtocol(options.protocol)
  const cacheMode = effectivePromptCacheMode(protocol, options.endpoint, promptCacheMode(options.cacheMode))
  // Official role providers are opened per character and per world instance. Nothing is persisted.
  const cacheKey = randomUUID()
  const toolName = options.toolName ?? defaultSubmissionTool

  async function send(
    prepared: ChatCall,
    modelId: string,
    timeoutMs: number,
    maximum: number,
    kind: ChatCallObservation['kind'],
    signal?: AbortSignal,
    dispatch?: ModelDispatch,
  ): Promise<WorldJsonValue> {
    const multi = prepared.toolProtocolMode === 'native_multi'
    // Keep the authorized context window ahead of in-wake tool history whenever frozen context is active.
    const windowFirst = !!prepared.historySeqs
    const transcript =
      prepared.toolProtocolMode && signal
        ? turnTranscript(
            dispatch?.session ?? {},
            cacheKey + ':' + prepared.inspection?.characterId + ':' + prepared.toolProtocolMode,
            prepared,
            windowFirst,
            dispatch?.activation ?? signal,
          )
        : undefined
    const authorized = attentionGrants.get(prepared)
    const privateCall = prepared.purpose === 'reflection' || authorized !== undefined
    const checkAttention = () => {
      if (authorized && (!authorized() || signal?.aborted)) throw new ChatTransportError('Attention grant expired')
    }
    const generation = kind === 'character' && !privateCall ? preset : {}
    if (
      protocol === 'openai-responses' &&
      (generation.frequencyPenalty !== undefined || generation.presencePenalty !== undefined || generation.stop?.length)
    )
      throw new TypeError('OpenAI Responses 不支持 frequencyPenalty / presencePenalty / stop，请清空这些预设参数。')
    if (
      protocol === 'anthropic' &&
      (generation.frequencyPenalty !== undefined || generation.presencePenalty !== undefined)
    )
      throw new TypeError('Anthropic 不支持 frequencyPenalty / presencePenalty；请清空这些预设参数。')
    let segments: ContextSegments | undefined
    const messages =
      kind === 'character' && generation.prompt?.trim()
        ? [
            ...prepared.messages.slice(0, 1),
            { role: 'system', content: '角色表现预设：' + generation.prompt },
            ...prepared.messages.slice(1),
          ]
        : [...prepared.messages]
    if (kind === 'character' && generation.maxOutputTokens !== undefined) maximum = generation.maxOutputTokens
    if (prepared.maxOutputTokens !== undefined) maximum = Math.min(maximum, prepared.maxOutputTokens)
    const level = kind === 'character' && !privateCall ? options.thinkingLevel : undefined
    const enabled = level !== undefined && level !== 'off'
    if (enabled) maximum = Math.max(maximum, THINKING_FLOOR[level])
    const model = callModel({ protocol, endpoint: options.endpoint, model: modelId })
    // Keep the Gemini batch compatibility setting stable even when an activity has numbered choices.
    // The prompt, Host validator and Core still enforce the original batch size.
    const omitOpsLimit =
      prepared.toolProtocolMode === 'batch_single' && !prepared.historySeqs && /(?:^|\/)gemini-/i.test(modelId)
    // Only the non-thinking official DeepSeek endpoint supports this policy here.
    // A custom query using the same name must keep its own semantics.
    const requireNative =
      multi &&
      !!prepared.catalog?.bindings &&
      protocol === 'openai' &&
      options.endpoint.hostname === 'api.deepseek.com' &&
      !enabled &&
      !prepared.tools?.some(t => t.name === abstainTool.name)
    const temperature =
      generation.temperature ??
      options.temperature ??
      (protocol === 'anthropic' || protocol === 'openai-responses' ? undefined : 0.3)
    const sampling = {
      ...(generation.topP === undefined ? {} : { top_p: generation.topP }),
      ...(generation.frequencyPenalty === undefined ? {} : { frequency_penalty: generation.frequencyPenalty }),
      ...(generation.presencePenalty === undefined ? {} : { presence_penalty: generation.presencePenalty }),
      ...(generation.stop?.length ? { stop: generation.stop } : {}),
    }
    const sources = [...(prepared.inspection?.sources ?? [])]
    if (kind === 'character' && generation.prompt?.trim())
      sources.splice(1, 0, { source: 'preset', name: '附加角色提示', original: generation.prompt })
    const contextIndex = sources.findIndex(source => source.source === 'context')
    if (transcript?.window && contextIndex >= 0) messages[contextIndex] = transcript.window
    let rendered = transcript?.rendered ?? prepared.rendered
    const inspection =
      kind === 'character' && prepared.inspection
        ? {
            ...prepared.inspection,
            cacheMode,
            sources,
            preset: {
              origin: options.presetOrigin ?? {
                scope: 'base' as const,
                characterId: prepared.inspection.characterId,
                name: '默认预设',
              },
              value: generation,
            },
          }
        : undefined
    const exchange: Exchange = protocol === 'google' ? {} : { httpAttempts: 0 }
    let inspectionId: number | undefined
    let evidence: ToolEvidence | undefined
    let assembled: AssistantMessage | undefined
    const started = performance.now()
    const elapsed = () => Math.round(performance.now() - started)
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try {
      const authentication = credentials(protocol, options.apiKey)
      // Go cannot route a request without its session header, so intent calls keep it too; other upstreams do not.
      const cacheHeaders = promptCacheHeaders(
        protocol,
        kind === 'character' || cacheMode === 'opencode-go' ? cacheMode : 'passive',
        cacheKey,
      )
      const decision = kind === 'character' && !privateCall
      const tools = multi
        ? requireNative
          ? [...(prepared.tools ?? []), abstainTool]
          : prepared.tools
        : [
            {
              name: toolName,
              description: prepared.description,
              schema:
                (protocol === 'openai' || protocol === 'openai-responses') && kind === 'character' && !privateCall
                  ? singleToolSchema(prepared.schema, omitOpsLimit)
                  : prepared.schema,
            },
          ]
      const plan = (() => {
        if (!frozen || !prepared.historySeqs || !inspection) return
        if (inspection.asOfWorldSeq === undefined || !rendered)
          throw new TypeError('Missing structured decision window')
        return frozen.prepare(
          messages,
          rendered,
          contextIndex,
          inspection.characterId,
          inspection.asOfWorldSeq,
          prepared.historySeqs,
          tools,
          decision && options.cacheMode !== 'passive' ? transcript?.outcome : undefined,
        )
      })()
      let selected: ReturnType<NonNullable<typeof plan>['preflight']> | undefined
      let measuredWindow: { input: number; output: number } | undefined
      const reassemble = new Error('Local decision window changed before HTTP')
      const streamOptions: SimpleStreamOptions = {
        ...authentication,
        ...(cacheHeaders ? { headers: { ...authentication.headers, ...cacheHeaders } } : {}),
        signal: combined,
        timeoutMs,
        maxRetries: privateCall ? 0 : (options.maxRetries ?? 0),
        maxTokens: maximum,
        cacheRetention: 'none',
        ...(protocol === 'openai-responses' ? { onProviderStreamEvent: responseEvents(exchange) } : {}),
        ...(temperature === undefined ? {} : { temperature }),
        ...(enabled ? { reasoning: level } : {}),
        ...(protocol === 'openai' && Object.keys(sampling).length ? { samplingParams: sampling } : {}),
        ...(protocol === 'google'
          ? {}
          : {
              fetch: observingFetch(
                options.fetch ?? globalThis.fetch,
                exchange,
                options.onAttempt,
                authorized ? checkAttention : dispatch?.check,
                dispatch?.spend,
              ),
            }),
        onPayload: raw => {
          checkAttention()
          dispatch?.check()
          const payload = promptCachePayload(
            decisionPayload(
              model,
              protocol,
              thinkingPayload(model, protocol, raw as Record<string, unknown>, level, kind),
              toolName,
              enabled,
              generation,
              multi,
              requireNative,
            ),
            protocol,
            kind === 'character' ? cacheMode : 'passive',
            cacheKey,
          )
          const wire = decision ? decisionRequestBody(protocol, payload) : payload
          const limits = decision ? decisionLimits(model, wire, maximum) : undefined
          let inputTokens: number | undefined
          const selectInput = (proposed: number, current?: () => number) => {
            try {
              inputTokens = measureDecision(model, limits!, proposed, current, signal, dispatch)
              return inputTokens
            } catch (reason) {
              // Keep preflight and cancellation errors intact across stream normalization.
              exchange.stopped = { reason }
              exchange.httpAttempts ??= 0
              throw reason
            }
          }
          if (plan) {
            if (!selected) {
              selected = plan.preflight(
                wire,
                limits?.capacity,
                limits &&
                  ((proposed, current) => {
                    // Only Core's choice between two sizes needs an early observation. When
                    // the soft limit already chose the compact window, wait for its SDK limits.
                    if (!current) return proposed
                    const input = selectInput(proposed, current)
                    measuredWindow = { input, output: limits.output }
                    return input
                  }),
              )
              if (selected.reassemble) throw reassemble
            } else selected.assertGranted()
            const actual = selected.reassemble
              ? estimateRequestTokens(JSON.stringify(wire))
              : selected.segments.requestTokens
            if (measuredWindow && (measuredWindow.input !== actual || measuredWindow.output !== limits?.output))
              throw new TypeError('Reassembled decision size changed')
            inputTokens = limits && !measuredWindow ? selectInput(actual) : actual
            segments = { ...selected.segments, requestTokens: inputTokens }
            rendered = selected.rendered
          } else if (limits) selectInput(estimateRequestTokens(JSON.stringify(wire)))
          const logical = selected?.messages ?? messages
          if (inspection && rendered) inspection.rendered = rendered
          // The wire history contains opaque signatures and private reasoning. Inspect only the logical request.
          if (!privateCall)
            inspectionId = options.inspector?.begin(
              transcript ? { model: modelId, messages: logical, tools: wire.tools ?? prepared.tools } : wire,
              segments && inspection ? { ...inspection, segments } : inspection,
              logical,
              modelId,
              inputTokens,
            )
          evidence = decision && inspectionId !== undefined ? toolEvidence(protocol, wire.tools, prepared) : undefined
          return payload
        },
      }
      const stream = async () => {
        const window = selected?.transport ?? plan?.initial
        const input = context(
          window?.messages ?? messages,
          protocol,
          modelId,
          tools,
          transcript?.historyFor(window?.messages[contextIndex]),
          contextIndex,
          prepared.formatRepair,
          windowFirst ? prepared.toolProtocolMode : undefined,
          window?.inventoryEnd,
        )
        if (window?.tail) input.messages = [...input.messages, ...window.tail]
        // A smaller prompt may cause pi-ai to increase maxTokens. Keep the reservation
        // Core has already observed if it chose the alternate window.
        const options = measuredWindow ? { ...streamOptions, maxTokens: measuredWindow.output } : streamOptions
        return APIS[protocol]().streamSimple(model, input, options).result()
      }
      // pi-ai stops before fetch when onPayload rejects. Some adapters return an
      // error message instead of rejecting, so gate the sole local rebuild on our selection.
      let message = await stream().catch(error => {
        if (error !== reassemble) throw error
        return undefined
      })
      if (selected?.reassemble) message = await stream()
      if (!message) throw reassemble
      assembled = message
      if (exchange.stopped) throw exchange.stopped.reason
      // Preserve the caller's cancellation identity across the streaming adapter.
      // A provider timeout or an independent failure still uses the transport error.
      if (message.stopReason === 'aborted') signal?.throwIfAborted()
      checkCompletion(message, exchange)
      const payload = payloadOf(message, toolName, prepared, requireNative)
      selected?.commit(segments?.requestTokens)
      transcript?.append(message)
      const usage = sdkUsage(message, exchange)
      options.inspector?.finish(
        inspectionId,
        'ok',
        elapsed(),
        inspected(message, !!transcript),
        {
          httpStatus: exchange.httpStatus ?? 200,
          ...(usage ? { usage } : {}),
        },
        evidence,
      )
      options.onCall?.({
        ...(exchange.httpAttempts === undefined ? {} : { httpAttempts: exchange.httpAttempts }),
        ...(segments ? { segments } : {}),
        usageReported: exchange.usageObserved === true || (protocol === 'google' && message.usage.totalTokens > 0),
        kind,
        model: modelId,
        durationMs: elapsed(),
        status: 'ok',
        ...(usage ? { usage } : { invalidUsage: true }),
        cacheMode: kind === 'character' ? cacheMode : 'passive',
      })
      return payload
    } catch (error: unknown) {
      const answered = assembled !== undefined && assembled.stopReason !== 'error' && assembled.stopReason !== 'aborted'
      const usage = answered ? sdkUsage(assembled!, exchange) : undefined
      options.inspector?.finish(
        inspectionId,
        'failed',
        elapsed(),
        answered && !exchange.invalidResponse ? inspected(assembled!, !!transcript) : undefined,
        {
          ...(usage ? { usage } : {}),
          ...(exchange.httpStatus === undefined ? {} : { httpStatus: exchange.httpStatus }),
          failure: signal?.aborted
            ? 'cancelled'
            : exchange.httpStatus !== undefined && exchange.httpStatus >= 400
              ? 'http'
              : answered
                ? 'invalid_envelope'
                : 'transport',
        },
      )
      options.onCall?.({
        ...(exchange.httpAttempts === undefined ? {} : { httpAttempts: exchange.httpAttempts }),
        ...(segments ? { segments } : {}),
        usageReported:
          exchange.usageObserved === true || (protocol === 'google' && (assembled?.usage.totalTokens ?? 0) > 0),
        ...(usage ? { usage } : answered || exchange.invalidUsage ? { invalidUsage: true } : {}),
        cacheMode: kind === 'character' ? cacheMode : 'passive',
        kind,
        model: modelId,
        durationMs: elapsed(),
        status: 'failed',
        ...(exchange.stopped?.reason instanceof CapacityError ? { preflightLimit: exchange.stopped.reason.limit } : {}),
        ...(exchange.httpStatus === undefined ? {} : { httpStatus: exchange.httpStatus }),
      })
      throw exchange.stopped ? exchange.stopped.reason : error
    }
  }

  return {
    async decide(request: ChatCall, signal: AbortSignal, dispatch?: ModelDispatch): Promise<WorldJsonValue> {
      return await send(
        request,
        options.model,
        options.timeoutMs ?? 60_000,
        options.maxOutputTokens ?? 2_048,
        'character',
        signal,
        dispatch,
      )
    },
    async dispatch(request: WorldJsonValue, profile: ChatCallProfile, signal: AbortSignal): Promise<WorldJsonValue> {
      const root = objectValue(request)
      const prepared = intentCall(objectValue(root?.body) ?? root ?? {})
      const model = textValue(profile.modelId) ?? options.model
      return await send(
        prepared,
        model,
        profile.timeoutMs,
        profile.maxOutputTokens ?? options.maxOutputTokens ?? 1_024,
        'intent',
        signal,
      )
    },
  }
}
