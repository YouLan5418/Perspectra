import type { ToolEvidence } from './tool-evidence.ts'
import type { ChatMessage } from './wire.ts'
import { randomUUID } from 'node:crypto'
import { inspectResponse, type InspectedResponse } from './inspection-response.ts'
import type { RolePreset } from './preset.ts'
import type { EffectivePromptCacheMode } from './prompt-cache.ts'
export interface InspectedUsage {
  inputTokens?: number
  uncachedInputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  outputTokens?: number
  totalTokens?: number
  source?: 'sdk'
}
export interface PresetBaseSource {
  mode: 'auto' | 'global' | 'custom' | 'pack' | 'explicit'
  layers: { name: string; value: RolePreset }[]
}
export interface PresetOrigin {
  scope: 'base' | 'character' | 'group'
  characterId: string
  groupId?: string
  name: string
  base?: PresetBaseSource
}
export interface MessageSource {
  source: string
  name: string
  original?: string
  macroExpanded?: boolean
  nodeId?: string
  position?: 'beforeContext' | 'afterContext'
}
export interface ContextSegments {
  readonly epoch: number
  readonly rotation: 'initial' | 'append' | 'budget' | 'invalidated' | 'contract'
  /** True only when every message of the previous wake was retained on the wire. */
  readonly wireAppended?: boolean
  readonly baselineSeq: number
  readonly throughSeq: number
  readonly deltaCount: number
  readonly estimatedTokens: Record<'S0' | 'S1' | 'S2' | 'S3' | 'S4', number>
  readonly requestTokens: number
  readonly softLimitTokens: number
}
export interface CallInspection {
  segments?: ContextSegments
  cacheMode?: EffectivePromptCacheMode
  characterId: string
  continuation: boolean
  asOfWorldSeq?: number
  sources: MessageSource[]
  decisionId?: string
  preset?: { origin: PresetOrigin; value: RolePreset }
}
export interface InspectedRequest {
  segments?: ContextSegments
  cacheMode?: EffectivePromptCacheMode
  id: number
  recordId: string
  decisionId?: string
  preset?: { origin: PresetOrigin; value: RolePreset }
  response?: InspectedResponse
  httpStatus?: number
  failure?: 'http' | 'transport' | 'cancelled' | 'invalid_envelope'
  characterId: string
  continuation: boolean
  asOfWorldSeq?: number
  model: string
  startedAt: string
  status: 'pending' | 'ok' | 'failed'
  durationMs?: number
  body: Record<string, unknown> | null
  omitted?: string
  messages: { role: string; content: string; source: MessageSource; estimatedTokens: number }[]
  contextParts: { name: string; content: string; estimatedTokens: number }[]
  estimatedBodyTokens: number
  estimatedToolTokens: number
  usage?: InspectedUsage
}
export interface InspectorSnapshot {
  enabled: boolean
  requests: InspectedRequest[]
}
/** Local approximation; deliberately distinct from provider usage. */
export function estimateRequestTokens(text: string): number {
  let ascii = 0,
    other = 0
  for (const char of text) {
    if (char.codePointAt(0)! < 128) ascii++
    else other++
  }
  return Math.ceil(ascii / 3 + other)
}
/** Opt-in host-only snapshots. Persistence, when installed, is owned by the host. */
export class RequestInspector {
  constructor(private readonly onRecord?: (request: InspectedRequest) => void) {}
  #enabled = false
  #next = 0
  #requests: InspectedRequest[] = []
  #characters = new Map<string, InspectedRequest>()
  #pending = new Map<number, InspectedRequest>()
  // Ephemeral companion to the latest character request only. Never enters a saved request.
  #tools = new Map<string, { id: number; evidence?: ToolEvidence }>()
  clearConfirmedTools(characterId: string) {
    this.#tools.delete(characterId)
  }
  confirmedTools(characterId: string) {
    const request = this.#characters.get(characterId)
    const current = this.#tools.get(characterId)
    if (!request || request.status !== 'ok' || request.id !== current?.id || !current.evidence) return null
    return {
      recordId: request.recordId,
      ...(request.decisionId === undefined ? {} : { decisionId: request.decisionId }),
      ...(request.asOfWorldSeq === undefined ? {} : { asOfWorldSeq: request.asOfWorldSeq }),
      ...structuredClone(current.evidence),
    }
  }
  configure(enabled: boolean): InspectorSnapshot {
    this.#enabled = enabled
    this.#requests = []
    this.#characters.clear()
    this.#tools.clear()
    this.#pending.clear()
    return this.snapshot()
  }
  latest(characterId: string): InspectedRequest | null {
    return structuredClone(this.#characters.get(characterId) ?? null)
  }
  get enabled(): boolean {
    return this.#enabled
  }
  status(characterId: string): InspectedRequest['status'] | 'not_captured' {
    return this.#characters.get(characterId)?.status ?? 'not_captured'
  }
  snapshot(): InspectorSnapshot {
    return structuredClone({ enabled: this.#enabled, requests: this.#requests })
  }
  begin(
    body: Record<string, unknown>,
    info?: CallInspection,
    logicalMessages?: readonly ChatMessage[],
    model?: string,
    // The final request may include signed history that cannot enter a snapshot.
    estimatedBodyTokens?: number,
  ): number | undefined {
    if (!this.#enabled || !info) return undefined
    const serialized = JSON.stringify(body)
    const id = ++this.#next
    const request: InspectedRequest = {
      id,
      recordId: randomUUID(),
      characterId: info.characterId,
      ...(info.segments ? { segments: structuredClone(info.segments) } : {}),
      ...(info.cacheMode === undefined ? {} : { cacheMode: info.cacheMode }),
      continuation: info.continuation,
      ...(info.decisionId === undefined ? {} : { decisionId: info.decisionId }),
      ...(info.preset === undefined ? {} : { preset: structuredClone(info.preset) }),
      ...(info.asOfWorldSeq === undefined ? {} : { asOfWorldSeq: info.asOfWorldSeq }),
      model: model ?? String(body.model),
      startedAt: new Date().toISOString(),
      status: 'pending',
      body: null,
      messages: [],
      contextParts: [],
      estimatedBodyTokens: estimatedBodyTokens ?? estimateRequestTokens(serialized),
      estimatedToolTokens: estimateRequestTokens(JSON.stringify(body.tools ?? body.format ?? body.schema ?? {})),
    }
    // Retain at most four calls, each <= 1M UTF-16 characters. Oversized requests are explicit omissions.
    if (serialized.length > 1_000_000) request.omitted = '请求超过检查器保留上限；正文未捕获。'
    else {
      request.body = structuredClone(body)
      const messages = logicalMessages ?? (body.messages as { role: string; content: string }[])
      request.messages = messages.map((message, i) => ({
        ...message,
        source: structuredClone(info.sources[i] ?? { source: 'core', name: '宿主消息' }),
        estimatedTokens: estimateRequestTokens(message.content),
      }))
      for (const [index, message] of messages.entries()) {
        if (info.sources[index]?.source !== 'context') continue
        try {
          const context = JSON.parse(message.content).context as Record<string, unknown> | undefined
          if (!context || typeof context !== 'object') continue
          for (const [name, value] of Object.entries(context)) {
            const content = JSON.stringify(value)
            request.contextParts.push({ name, content, estimatedTokens: estimateRequestTokens(content) })
          }
        } catch {
          /* Plain prompt messages have no structured context parts. */
        }
      }
    }
    this.#requests.push(request)
    this.#pending.set(id, request)
    if (this.#requests.length > 4) this.#requests.shift()
    this.#characters.delete(request.characterId)
    this.#characters.set(request.characterId, request)
    this.#tools.set(request.characterId, { id })
    this.onRecord?.(structuredClone(request))
    this.#trimCharacters()
    return id
  }
  #trimCharacters(): void {
    // Bound finished response content as well as request snapshots.
    while (
      this.#characters.size > 32 ||
      [...this.#characters.values()].reduce((sum, item) => sum + JSON.stringify(item).length, 0) > 8_000_000
    ) {
      const id = this.#characters.keys().next().value!
      this.#characters.delete(id)
      this.#tools.delete(id)
    }
  }
  finish(
    id: number | undefined,
    status: 'ok' | 'failed',
    durationMs: number,
    response?: unknown,
    detail: { httpStatus?: number; failure?: InspectedRequest['failure']; usage?: InspectedUsage } = {},
    evidence?: ToolEvidence,
  ): void {
    const request = id === undefined ? undefined : this.#pending.get(id)
    if (!request) return
    this.#pending.delete(request.id)
    request.status = status
    request.durationMs = durationMs
    Object.assign(request, detail)
    const current = this.#tools.get(request.characterId)
    if (
      current?.id === request.id &&
      status === 'ok' &&
      evidence &&
      detail.httpStatus !== undefined &&
      detail.httpStatus >= 200 &&
      detail.httpStatus < 300 &&
      !detail.failure
    )
      current.evidence = {
        protocol: evidence.protocol,
        mode: evidence.mode,
        singleDecision: evidence.singleDecision,
        tools: evidence.tools.map(({ name, operations }) => ({
          name,
          ...(operations ? { operations: operations.map(({ id, version }) => ({ id, version })) } : {}),
        })),
      }
    if (response !== undefined) request.response = inspectResponse(response)
    const root = response as Record<string, unknown> | undefined
    const usage = (root?.usage ?? root?.usageMetadata) as Record<string, unknown> | undefined
    const finite = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
    const input = finite(
      usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.promptTokenCount ?? root?.prompt_eval_count,
    )
    const output = finite(
      usage?.completion_tokens ?? usage?.output_tokens ?? usage?.candidatesTokenCount ?? root?.eval_count,
    )
    const total = finite(usage?.total_tokens ?? usage?.totalTokenCount)
    if (detail.usage === undefined && (input !== undefined || output !== undefined || total !== undefined))
      request.usage = {
        ...(input === undefined ? {} : { inputTokens: input }),
        ...(output === undefined ? {} : { outputTokens: output }),
        ...(total === undefined ? {} : { totalTokens: total }),
      }
    this.onRecord?.(structuredClone(request))
    this.#trimCharacters()
  }
}
