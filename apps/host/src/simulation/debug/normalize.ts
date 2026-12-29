import { hashWorldJson, isJsonObject, type WorldJsonValue, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RunDisclosure, RunTrace, RunDiagnostic, RunCheck, RunRef } from '@perspectra/sdk/debug'
import { decisionEnvelope } from '../knowledge-delivery.ts'
import { captured, missing } from './evidence.ts'
import { validateTrace } from './validate.ts'

type Position = { step: RunRef; asOfWorldSeq: number }

function operationKey(step: RunRef, actor: unknown, activity: unknown, ref: unknown) {
  if (
    typeof actor !== 'string' ||
    !isJsonObject(activity) ||
    !isJsonObject(ref) ||
    typeof activity.id !== 'string' ||
    typeof activity.revision !== 'number' ||
    typeof ref.id !== 'string' ||
    typeof ref.version !== 'number'
  )
    return
  return JSON.stringify([step.branch, step.stepId, actor, activity.id, activity.revision, ref.id, ref.version])
}

/** This table applies ONLY to known protocol coordinates. An id-looking value
 * in story text, a script result or an author-defined object is significant. */
export function projectTrace(trace: RunTrace) {
  const { scenarioFileDigest: _bytes, ...identity } = trace.identity
  const { route, entries, resolutions } = trace
  const ids = new Map<string, Map<string, number>>()
  function token(namespace: string, value: string) {
    let family = ids.get(namespace)
    if (!family) ids.set(namespace, (family = new Map()))
    let n = family.get(value)
    if (n === undefined) family.set(value, (n = family.size + 1))
    return namespace + '#' + n
  }
  function field(value: unknown, key: string, namespace: string) {
    if (!isJsonObject(value) || typeof value[key] !== 'string') return
    value[key] = token(namespace, value[key] as string)
  }
  // Build aliases from the owning commit. A movement or transfer can precede
  // its activity.updated event in that same transaction.
  const issuedCycles = new Set<string>()
  const activities = new Set<string>()
  const operations = new Map<string, number>()
  const actionsByFrame = new Map<number, Set<string>>()
  for (const frame of trace.frames) {
    const owned = new Set<string>()
    actionsByFrame.set(frame.frame, owned)
    for (const event of frame.events) {
      const d = data(event.detail)
      if (!isJsonObject(d)) continue
      if (event.eventType === 'activity.updated') {
        if (typeof d.actionId === 'string') owned.add(d.actionId)
        if (isJsonObject(d.state) && typeof d.state.id === 'string') activities.add(d.state.id)
        const key = operationKey(frame.step, d.actorId, d.state, d.operationRef)
        if (key && !operations.has(key)) operations.set(key, frame.headSeq)
      }
      if (event.eventType !== 'activity.updated' && event.eventType !== 'status.updated') continue
      const source = d.source
      if (
        isJsonObject(source) &&
        source.kind === 'cycle' &&
        typeof source.cycleId === 'string' &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(source.cycleId)
      )
        issuedCycles.add(source.cycleId)
    }
  }
  function cycle(payload: unknown) {
    if (!isJsonObject(payload) || !isJsonObject(payload.source)) return
    const s = payload.source
    if (s.kind === 'cycle' && typeof s.cycleId === 'string' && issuedCycles.has(s.cycleId)) field(s, 'cycleId', 'cycle')
  }
  function activityRef(value: unknown) {
    if (isJsonObject(value) && typeof value.id === 'string' && activities.has(value.id)) field(value, 'id', 'activity')
  }
  function metadata(payload: unknown) {
    cycle(payload)
    if (!isJsonObject(payload) || !isJsonObject(payload.resultMetadata)) return
    activityRef(payload.resultMetadata.activity)
  }
  // Resolve a bound operation only for the matching committed version of the
  // activity in this actor's continuation. A loose nonce in text is never an alias.
  function continuation(value: Record<string, unknown>, context: Record<string, unknown>, position: Position) {
    const result = value.result
    if (
      value.continuation !== true ||
      !isJsonObject(result) ||
      result.status !== 'accepted' ||
      !isJsonObject(result.action) ||
      result.action.actionType !== 'interact' ||
      !isJsonObject(context.character)
    )
      return
    const params = result.action.parameters
    if (
      !isJsonObject(params) ||
      typeof params.bindingId !== 'string' ||
      !/^operation:[0-9a-f]{24}$/u.test(params.bindingId)
    )
      return
    const key = operationKey(position.step, context.character.characterId, context.activity, params.definitionRef)
    const commit = key ? operations.get(key) : undefined
    if (commit !== undefined && commit <= position.asOfWorldSeq) field(params, 'bindingId', 'binding')
  }
  // Only canonical JSON emitted as a structured request by the runtime, never
  // free-form dialogue, a character's own claim, or arbitrary JSON in a result.
  function actionRequest(raw: string, position: Position) {
    if (!raw.startsWith('{')) return raw
    const value: unknown = decisionEnvelope({ role: 'user', content: raw })
    if (
      !isJsonObject(value) ||
      !isJsonObject(value.context) ||
      !Array.isArray(value.context.history) ||
      JSON.stringify(value) !== raw
    )
      return raw
    // A handoff projects the same engine-issued activity into the live
    // view, the initiating receipt and history. Never walk game data or prose.
    continuation(value, value.context, position)
    activityRef(value.context.activity)
    if (Array.isArray(value.context.stimulus)) {
      for (const item of value.context.stimulus) {
        if (isJsonObject(item)) metadata(item.content)
      }
    }
    for (const row of value.context.history) {
      if (isJsonObject(row) && row.kind === 'observed' && isJsonObject(row.content)) metadata(row.content.content)
    }
    return JSON.stringify(value)
  }
  function data(disclosure: RunDisclosure) {
    if (disclosure.availability === 'captured') return disclosure.value
  }
  // Correlate only dynamic references linked to observations in this trace. Keep their
  // sequence, role, excerpts, trigger and action payloads intact.
  function observation(value: unknown, key: string) {
    if (!isJsonObject(value)) return false
    const id = value[key]
    if (typeof id !== 'string' || !ids.get('observation')?.has(id)) return false
    field(value, key, 'observation')
    return true
  }
  function messages(disclosure: RunDisclosure, position: Position, reflection = false) {
    const rows = data(disclosure)
    if (!Array.isArray(rows)) return
    for (const msg of rows) {
      if (!isJsonObject(msg)) continue
      if (!reflection && msg.role === 'user' && typeof msg.content === 'string')
        msg.content = actionRequest(msg.content, position)
      if (reflection && msg.role === 'user' && typeof msg.content === 'string') {
        const ctx = JSON.parse(msg.content)
        if (Array.isArray(ctx.evidence) && JSON.stringify(ctx) === msg.content) {
          for (const row of ctx.evidence) if (row.kind === 'observation') observation(row, 'id')
          msg.content = JSON.stringify(ctx)
        }
      }
      // Tool receipts use the instance clock. Their timestamps are part of the next request.
      if (msg.role === 'toolResult') field(msg, 'toolCallId', 'call')
      if (msg.role === 'assistant' && Array.isArray(msg.content)) {
        for (const tool of msg.content) if (isJsonObject(tool) && tool.type === 'toolCall') field(tool, 'id', 'call')
      }
    }
  }
  const frames = structuredClone(trace.frames).map(({ previousHash: _previous, headHash: _head, events, ...frame }) => {
    field(frame, 'transactionId', 'tx')
    field(frame, 'roundId', 'round')
    const contents = events.map(({ eventHash: _hash, ...event }) => {
      const d = data(event.detail)
      if (!isJsonObject(d)) return event
      switch (event.eventType) {
        case 'world.tick-advanced':
        case 'action.resolved':
          field(d, 'roundId', 'round')
          field(d, 'actionId', 'action')
          break
        case 'status.updated':
          cycle(d)
          break
        case 'entity.transferred':
          if (typeof d.interactionId === 'string' && actionsByFrame.get(frame.frame)?.has(d.interactionId))
            field(d, 'interactionId', 'action')
          break
        case 'character.moved': {
          const s = d.movementSource
          if (
            isJsonObject(s) &&
            s.kind === 'activity' &&
            typeof s.actionId === 'string' &&
            actionsByFrame.get(frame.frame)?.has(s.actionId)
          )
            field(s, 'actionId', 'action')
          break
        }
        case 'activity.updated': {
          cycle(d)
          const expression = d.scriptedPlayerExpression
          if (
            isJsonObject(expression) &&
            isJsonObject(expression.source) &&
            isJsonObject(d.state) &&
            expression.source.activityId === d.state.id
          )
            field(expression.source, 'activityId', 'activity')
          field(d, 'actionId', 'action')
          field(d, 'requestId', 'request')
          field(d.input, 'requestId', 'request')
          field(d.state, 'id', 'activity')
          break
        }
        case 'character.mind-policy':
          if (d.op === 'upsert_habit') {
            field(d, 'contextReceiptId', 'reflection')
            field(d, 'policyReceiptHash', 'habit-receipt')
            for (const refs of [d.contextSources, d.sourceRefs])
              if (Array.isArray(refs)) {
                for (const ref of refs)
                  if (isJsonObject(ref) && ref.sourceKind === 'observation' && observation(ref, 'sourceId'))
                    field(ref, 'sourceHash', 'observation-hash')
              }
          }
          break
        case 'observation.upsert':
          field(d, 'id', 'observation')
          if (isJsonObject(d.value)) {
            field(d.value, 'actionId', 'action')
            metadata(d.value.content)
          }
          break
      }
      return event
    })
    return { ...frame, events: contents }
  })
  const decisions = structuredClone(trace.decisions)
  for (const d of decisions) messages(d.prepared.context, d.prepared, d.prepared.protocol === 'reflection')
  const deliveries = structuredClone(trace.deliveries)
  // The authorized view emits lines in the same order as its structured observations.
  // Only rewrite the exact JSON fallback of a paired record, never an authored string.
  let lines: { values: unknown[]; next: number; actor: string; seq: number } | undefined
  for (const row of deliveries) {
    if (row.source === 'request') messages(row.evidence, row, row.at?.purpose === 'reflection')
    else if (row.source === 'authorized') {
      const value = data(row.evidence)
      lines = Array.isArray(value) ? { values: value, next: 0, actor: row.actorId, seq: row.asOfWorldSeq } : undefined
    } else if (row.source === 'observation') {
      const value = data(row.evidence)
      const source = isJsonObject(value) ? JSON.stringify(value) : undefined
      metadata(value)
      if (lines && lines.actor === row.actorId && lines.seq === row.asOfWorldSeq) {
        const i = lines.next++
        if (source && lines.values[i] === source) lines.values[i] = JSON.stringify(value)
      }
    }
  }
  return {
    identity,
    route,
    baseHeadSeq: trace.base.headSeq,
    entries,
    frames,
    decisions,
    deliveries,
    resolutions,
    diagnostics: trace.diagnostics,
  }
}

export function finishTrace(trace: RunTrace) {
  if (trace.complete) {
    trace.normalizedDigest = hashWorldJson('perspectra/trace-normalized/v1', projectTrace(trace) as WorldJsonValue)
  }
  return validateTrace(trace)
}

function first(a: unknown, b: unknown, path = ''): string | undefined {
  if (a === b) return
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return path
  const l = a as WorldJsonObject,
    r = b as WorldJsonObject
  for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) {
    const p = path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1')
    if (!Object.hasOwn(l, key) || !Object.hasOwn(r, key)) return p
    const problem = first(l[key], r[key], p)
    if (problem !== undefined) return problem
  }
}
export function compareTrace(ref: RunRef, expected: RunTrace, actual: RunTrace) {
  const observed = actual.normalizedDigest
  const target = expected.normalizedDigest!
  const diagnostics: RunDiagnostic[] = []
  const pointer = observed && observed !== target ? (first(projectTrace(expected), projectTrace(actual)) ?? '') : ''
  const status = !observed ? 'insufficient' : observed === target ? 'passed' : 'failed'
  const check: RunCheck = {
    step: ref,
    assertionIndex: 1,
    kind: 'trace',
    pointer: pointer || '/normalizedDigest',
    status,
    expected: captured(target),
    actual: observed ? captured(observed) : missing('执行未完整收束，不能核对全程。'),
    evidenceEntries: [],
  }
  if (status === 'failed')
    diagnostics.push({
      code: 'TRACE_DIVERGED',
      layer: 'replay',
      pointer,
      step: ref,
      retryable: false,
      expected: check.expected,
      actual: check.actual,
      message: '两次执行在此处首次不一致。请核对用例、正式裁定及事务顺序。',
    })
  return { check, diagnostics }
}
