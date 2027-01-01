import type { LlmCall } from '@perspectra/sdk'
import { hashWorldJson, isJsonObject, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CasePoint, CaseReply, CaseV1, RunPrepared, RunRef } from '@perspectra/sdk/debug'
import { DebugFault } from './validate.ts'
import { recordMessages } from './request-recording.ts'
import { captured } from './evidence.ts'
import { inputError } from './player-menu.ts'

export interface ReflectionDispatch {
  readonly locations: ReadonlyMap<string, string>
  readonly actorId: string
  readonly call: LlmCall
  readonly context: WorldJsonObject
  readonly asOfWorldSeq: number
  readonly signal: AbortSignal
  readonly mode: NonNullable<CaseV1['mind']>
}
// Reflection excerpts are JSON capped by the provider. Offer only complete, stable
// prose from the actor's own observations. Never persist a source hash or actionId.
function evidenceText(excerpt: string): string | undefined {
  let value: unknown
  try {
    value = JSON.parse(excerpt)
  } catch {
    return
  }
  if (!isJsonObject(value)) return
  const { content } = value
  if (typeof content === 'string') return content
  if (!isJsonObject(content)) return
  const speech = content.speech
  if (isJsonObject(speech)) {
    if (typeof speech.text === 'string') return speech.text
    if (Array.isArray(speech.segments)) {
      const prose = speech.segments.flatMap(item =>
        isJsonObject(item) && typeof item.text === 'string' ? [item.text] : [],
      )
      if (prose.length) return prose.join('\n')
    }
  }
  for (const key of ['text', 'description', 'message']) if (typeof content[key] === 'string') return content[key]
}
export function reflectionMenu(input: ReflectionDispatch, at: CasePoint, step: RunRef, record = false) {
  const { call, mode, asOfWorldSeq, context } = input
  if (call.purpose !== 'reflection')
    throw new DebugFault('tool-protocol', 'REFLECTION_UNAVAILABLE', '', '当前请求没有可核实的角色反思上下文。')
  const messages = call.messages as unknown as WorldJsonValue
  const observations = (Array.isArray(context.evidence) ? context.evidence : []).flatMap(row => {
    if (
      !isJsonObject(row) ||
      row.kind !== 'observation' ||
      typeof row.excerpt !== 'string' ||
      typeof row.seq !== 'number'
    )
      return []
    const text = evidenceText(row.excerpt)
    return text?.trim() ? [{ text, seq: row.seq }] : []
  })
  const habitVersions = (Array.isArray(context.activeHabits) ? context.activeHabits : []).flatMap(row =>
    isJsonObject(row) && typeof row.habitId === 'string' && typeof row.version === 'number'
      ? [{ habitId: row.habitId, version: row.version }]
      : [],
  )
  const request: RunPrepared = {
    step,
    at,
    protocol: 'reflection',
    asOfWorldSeq,
    schemaDigest: hashWorldJson('perspectra/reflection-schema/v1', call.schema),
    context: captured(
      record
        ? recordMessages(
            messages,
            call.messages.findLastIndex(m => m.role === 'user'),
            undefined,
            context,
          )
        : messages,
    ),
    singleDecision: true,
    tools: [],
    candidates: [],
    responseSchema: call.schema,
    observations: observations.map(r => r.text),
    habitVersions,
    habitMode: mode,
  }
  function resolve(reply: CaseReply, negative: boolean, pointer: string): WorldJsonObject {
    if (reply.protocol !== 'reflection')
      throw new DebugFault(
        'tool-protocol',
        'PROTOCOL_MISMATCH',
        pointer + '/protocol',
        '这是角色反思窗口，请提交反思回复。',
      )
    if ('abstain' in reply) return { updates: [] }
    if (negative)
      throw new DebugFault('proposal', 'UNSUPPORTED_FAILURE', pointer, '反思窗口请通过学习事件和后续行为验证结果。')
    const { evidenceContains, destination, habitId, summary, trigger, version } = reply.habit
    const hits = observations.filter(row => row.text.includes(evidenceContains))
    const path = pointer + '/habit'
    if (!evidenceContains.trim() || hits.length !== 1)
      throw new DebugFault(
        'selection',
        hits.length ? 'AMBIGUOUS_OBSERVATION' : 'OBSERVATION_NOT_FOUND',
        path + '/evidenceContains',
        '请从本次角色收到的观察中选择一条可唯一匹配的原文。',
      )
    if (!habitId.trim() || !summary.trim() || !destination.trim())
      throw new DebugFault('proposal', 'MISSING_FIELD', path, '习惯名称、摘要和目的地均需填写。')
    if (!input.locations.has(destination))
      throw new DebugFault('selection', 'UNKNOWN_REFERENCE', path + '/destination', '当前导出中未找到这个目的地。')
    if (typeof trigger.locationId === 'string' && !input.locations.has(trigger.locationId))
      throw new DebugFault(
        'selection',
        'UNKNOWN_REFERENCE',
        path + '/trigger/locationId',
        '当前导出中未找到这个触发地点。',
      )
    const prior = habitVersions.find(row => row.habitId === habitId)
    if (
      version !== (prior?.version ?? 0) + 1 ||
      (Array.isArray(context.retiredHabitIds) && context.retiredHabitIds.includes(habitId))
    )
      throw new DebugFault(
        'proposal',
        'STALE_HABIT',
        path + '/version',
        '新习惯用版本 1，更新已有习惯时版本加一。已退休的名称不能复用。',
      )
    const proposal = {
      habitId,
      summary,
      trigger,
      version,
      evidenceSeq: hits[0]!.seq,
      actionTemplate: { kind: 'move', locationId: destination },
    }
    const output = { updates: [], habitProposals: [proposal] }
    const invalid = inputError(call.schema, output, pointer)
    if (invalid) throw invalid
    return output
  }
  return { request, resolve }
}
