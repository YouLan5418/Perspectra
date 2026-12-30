import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { configObject } from '@perspectra/world-pack/editor-config'
import type {
  CaseState,
  RunCall,
  RunCheck,
  RunDecision,
  RunDelivery,
  RunDiagnostic,
  RunEntry,
  RunEvent,
  RunFrame,
  RunRef,
  RunResolution,
  RunTrace,
} from '@perspectra/sdk/debug'
import { stepKinds, type TestBook } from './scenario-model.ts'
import { actor, brief, point, samePoint, sameStep, stateName, type FrameActivityNames } from './frame-model.ts'
import { activityVerdictLabel, treeTargetLabel } from './frame-labels.ts'
import { routeEvent } from './frame-events.ts'

type Candidates = TestBook['candidates']
type DecisionEdge = Extract<RunEntry, { kind: 'decision' }>
export interface HistoryRecord {
  entry: RunEntry
  step: RunRef | undefined
  turn: number | undefined
  frame: RunFrame | undefined
  diagnostic: RunDiagnostic | undefined
  resolutions: RunResolution[]
  decision?: RunDecision
  before?: DecisionEdge
  after?: DecisionEdge
  links: { entry: DecisionEdge; call: RunCall }[]
  checks: RunCheck[]
}

// This is a read index over one trace. Neither time nor a tool's completion
// order establishes causality. The next render gets a new index on append.
export function indexHistory(trace: RunTrace | undefined, checks: readonly RunCheck[]) {
  const records = new Map<number, HistoryRecord>()
  const commits = new Map<number, HistoryRecord>()
  const evidence = new Map<RunCheck, RunEntry[]>()
  const turns = new Map<string, number>()
  if (!trace) return { records, commits, evidence }
  const key = (s: RunRef) => JSON.stringify([s.branch, s.stepId])
  const decisions = new Map<string, RunDecision[]>()
  const edges = new Map<RunDecision, DecisionEdge[]>()
  for (const d of trace.decisions) {
    const id = key(d.prepared.step)
    if (!decisions.has(id)) decisions.set(id, [])
    decisions.get(id)!.push(d)
  }
  for (const entry of trace.entries) {
    const frame = entry.kind === 'commit' ? trace.frames[entry.frame - 1] : undefined
    const diagnostic = entry.kind === 'diagnostic' ? trace.diagnostics[entry.diagnosticIndex - 1] : undefined
    const step = 'step' in entry ? entry.step : (frame?.step ?? diagnostic?.step)
    const group = step && key(step)
    if (group && !turns.has(group)) turns.set(group, turns.size + 1)
    const row: HistoryRecord = {
      entry,
      step,
      turn: group ? turns.get(group) : undefined,
      frame,
      diagnostic,
      resolutions: [],
      checks: [],
      links: [],
    }
    records.set(entry.index, row)
    if (frame && entry.kind === 'commit' && frame.frame === entry.frame) commits.set(frame.frame, row)
    if (entry.kind === 'decision' && group) {
      const matches = decisions.get(group)?.filter(d => samePoint(d.prepared.at, entry.at))
      if (matches?.length === 1) {
        const d = matches[0]!
        row.decision = d
        if (!edges.has(d)) edges.set(d, [])
        edges.get(d)!.push(entry)
      }
    }
  }
  for (const r of trace.resolutions ?? []) {
    const row = commits.get(r.frame)
    if (row?.step && sameStep(row.step, r.step)) row.resolutions.push(r)
  }
  // A decision can have no world frame or share one with other calls.
  // Never infer a link from an adjacent row, an actor or a matching name.
  for (const [d, pair] of edges) {
    const after = pair.filter(e => e.edge === 'after')
    const before = pair.filter(e => e.edge === 'before')
    for (const e of pair) {
      const row = records.get(e.index)!
      if (before.length === 1) row.before = before[0]!
      if (after.length === 1) row.after = after[0]!
    }
    if (after.length !== 1) continue
    for (const call of d.calls) {
      for (const id of new Set(call.frames)) {
        const target = commits.get(id)
        if (target?.step && sameStep(target.step, d.prepared.step)) target.links.push({ entry: after[0]!, call })
      }
    }
  }
  for (const check of checks) {
    const entries: RunEntry[] = []
    for (const i of new Set(check.evidenceEntries)) {
      const row = records.get(i)
      if (!row?.step || !sameStep(row.step, check.step)) continue
      row.checks.push(check)
      entries.push(row.entry)
    }
    evidence.set(check, entries)
  }
  return { records, commits, evidence }
}

export function policy(event: RunEvent) {
  if (event.eventType !== 'character.mind-policy' || event.detail.availability !== 'captured') return
  const data = configObject(event.detail.value),
    op = data.op
  const id = typeof data.habitId === 'string' ? { habitId: data.habitId } : {}
  let match: WorldJsonObject
  let label: string
  if (op === 'upsert_habit') {
    label = data.automatic === true ? '已学会自动习惯' : '已记录习惯草案'
    match = { op, ...id, ...(typeof data.automatic === 'boolean' ? { automatic: data.automatic } : {}) }
  } else if (op === 'habit_result' && typeof data.outcome === 'string') {
    label = data.outcome === 'completed' ? '习惯已执行' : '习惯执行结果 · ' + data.outcome
    match = { op, ...id, outcome: data.outcome }
  } else if (op === 'retire_habit') {
    label = '习惯已撤销'
    match = { op, ...id }
  } else return
  return { label, match }
}

// The history and inbox read the original delivery. A list of labels is
// not a set of operation IDs, nor a menu we can reconstruct from the graph.
export function playerActions(d: RunDelivery) {
  if (d.source !== 'player-ui' || d.evidence.availability !== 'captured') return
  const actions = configObject(d.evidence.value).actions
  if (Array.isArray(actions) && actions.every((a): a is string => typeof a === 'string' && !!a.trim())) return actions
}

export function activityMenus(trace: RunTrace, row: HistoryRecord, playerId: string) {
  const { frame, resolutions, entry } = row
  if (
    !frame ||
    !resolutions.some(
      r =>
        r.actorId === playerId &&
        (r.operation.startsWith('activity:') ||
          frame.events.some(e => e.eventType === 'activity.updated' && e.actorId === playerId)),
    )
  )
    return
  // A branch can follow a step from its shared prefix. Use the preceding
  // drained step in this trace, never an adjacent step ID from the draft.
  const prior = trace.entries.findLast(e => e.index < entry.index && e.kind === 'round' && e.edge === 'drained')
  const before = prior?.kind === 'round' && prior.headSeq === frame.baseHeadSeq ? prior.step : undefined
  const at = (step: RunRef | undefined, seq: number) => {
    if (!step) return
    const matches = trace.deliveries.filter(
      d =>
        d.actorId === playerId && !d.at && d.source === 'player-ui' && d.asOfWorldSeq === seq && sameStep(d.step, step),
    )
    if (matches.length === 1) return playerActions(matches[0]!)
  }
  return [
    { label: '提交前', seq: frame.baseHeadSeq, actions: at(before, frame.baseHeadSeq) },
    { label: '提交后', seq: frame.headSeq, actions: at(frame.step, frame.headSeq) },
  ]
}

export function operationName(c: Candidates, r: RunResolution, events: RunEvent[]) {
  return (
    (r.operation.startsWith('activity:')
      ? activityVerdictLabel(c, r, events)
      : c.interactionParameters?.find(op => op.id === r.operation)?.label) ||
    (r.operation === 'move' ? stepKinds.move : r.operation === 'speak' ? stepKinds.say : r.operation)
  )
}

// Stage names are a reading aid for the committed activity event. A
// projected button label is independent evidence in the player's inbox.
export function activityNote(e: RunEvent, names?: FrameActivityNames) {
  if (e.eventType !== 'activity.updated' || e.detail.availability !== 'captured') return
  const value = configObject(e.detail.value)
  const { activityKey, operation } = value
  if (typeof activityKey !== 'string' || !activityKey) return
  const state = configObject(value.state)
  const { active, phase } = configObject(state.game)
  const graphs = names?.filter(graph => graph.key === activityKey)
  const stages = graphs?.length === 1 ? graphs[0]?.stages : undefined
  const target = stages?.filter(s => s.id === phase)
  const ports =
    typeof operation === 'string' && typeof value.actorId === 'string' && (!e.actorId || value.actorId === e.actorId)
      ? stages?.flatMap(s => s.ports.filter(port => port.id === operation))
      : undefined
  const lines: string[] = []
  if (ports?.length === 1 && ports[0]?.label) lines.push('图中选项 · ' + ports[0].label)
  // Suspended activities keep their stage while yielding the foreground.
  // A host abort is independent of a graph's normal ending.
  const suspended = active === false && state.suspendedTurn !== undefined
  if (active === false) lines.push(phase === 'host-aborted' ? '活动中止' : suspended ? '活动暂停' : '活动结束')
  if ((active === true || suspended) && typeof phase === 'string' && phase && phase !== 'host-aborted') {
    const title = target?.length === 1 ? target[0]?.title : undefined
    lines.push('当前阶段 · ' + (title && title !== phase ? title + '（' + phase + '）' : phase))
  }
  if (lines.length) return lines.join(' · ')
}

export function eventNotes(c: Candidates, f: RunFrame, names?: FrameActivityNames) {
  const notes: string[] = []
  for (const e of f.events) {
    const route = routeEvent(c, e)
    if (route) notes.push(route.title + ' · ' + route.text)
    const activity = activityNote(e, names)
    if (activity) notes.push(activity)
    const learned = policy(e)
    if (learned) notes.push((e.actorId ? actor(c, e.actorId) : '角色') + ' · ' + learned.label)
  }
  return notes
}

// Only the author history reads commit payloads. Never turn a settlement
// description into dialogue or use the input proposal as a receipt.
export function committedText(c: Candidates, e: RunEvent) {
  if (e.detail.availability !== 'captured') return
  const v = configObject(e.detail.value)
  if (
    e.eventType === 'character.speak' &&
    v.scope === 'scene_public' &&
    typeof v.characterId === 'string' &&
    (!e.actorId || e.actorId === v.characterId)
  ) {
    // Only label captured, public segments. Never infer what someone
    // heard from a proposal, a source summary or a private narration.
    const speaker = actor(c, v.characterId)
    const parts =
      v.segments === undefined
        ? [
            { type: 'narration', text: v.narration },
            { type: 'speech', text: v.text },
          ]
        : Array.isArray(v.segments)
          ? v.segments.map(configObject)
          : []
    return parts
      .flatMap(({ type, text }) => {
        if (typeof text !== 'string' || !text.trim()) return []
        if (type === 'speech') return ['现场发言 · ' + speaker + '「' + text.trim() + '」']
        if (type === 'narration') return ['角色旁白（未裁定） · ' + speaker + ' · ' + text.trim()]
        return []
      })
      .join('  ')
  }
  if (e.eventType === 'activity.updated' && typeof v.description === 'string' && v.description.trim())
    return '活动记录 · ' + v.description.trim()
  if (e.eventType === 'status.updated' && typeof v.description === 'string' && v.description.trim())
    return '状态记录 · ' + v.description.trim()
}

const short = (value: string) => (value.length > 82 ? value.slice(0, 81) + '…' : value)
export function historyPreview(c: Candidates, row: HistoryRecord, names?: FrameActivityNames) {
  const { entry, frame, diagnostic, decision, resolutions } = row
  const notes: string[] = []
  const tags: string[] = []
  if (frame) {
    tags.push(frame.events.length + ' 个事件')
    for (const r of resolutions) {
      notes.push(
        actor(c, r.actorId) +
          ' · ' +
          operationName(c, r, frame.events) +
          ' · ' +
          (r.status === 'accepted' ? '已接受' : '已拒绝') +
          (r.code ? ' · ' + r.code : ''),
      )
    }
    notes.push(...eventNotes(c, frame, names))
    for (const v of frame.changes) {
      notes.push(stateName(c, v.ref, names) + '  ' + short(brief(v.before)) + ' → ' + short(brief(v.after)))
    }
    for (const event of frame.events) {
      const line = committedText(c, event)
      if (line) notes.push(line)
    }
    if (!notes.length && frame.events.length) {
      const first = frame.events[0]!
      const event =
        first.eventType === 'world.tick-advanced'
          ? '世界时钟推进'
          : first.eventType === 'status.updated'
            ? '世界状态更新'
            : first.eventType
      notes.push((first.actorId ? actor(c, first.actorId) + ' · ' : '') + event)
    }
  } else if (entry.kind === 'decision') {
    notes.push(point(entry.at))
    if (entry.edge === 'after' && decision) {
      if (decision.status === 'abstained') notes.push('本次不行动')
      if (decision.calls.length) notes.push(decision.calls.map(call => call.name).join('、'))
      tags.push(decision.calls.length + ' 次调用')
    }
  } else if (entry.kind === 'diagnostic' && diagnostic) {
    notes.push(diagnostic.code, diagnostic.message)
  } else if (entry.kind === 'tree' && entry.reason && !treeTargetLabel(c, entry)) notes.push(entry.reason)
  else if (entry.kind === 'round') tags.push('序号 ' + entry.headSeq)
  else if (entry.kind === 'random') notes.push(entry.source)
  return {
    notes: notes.slice(0, 4).map(short),
    extra: Math.max(0, notes.length - 4),
    tags,
    rejected: resolutions.some(r => r.status === 'rejected') || (entry.kind === 'tree' && entry.outcome === 'rejected'),
    failed: row.checks.filter(k => k.status === 'failed').length,
    missing: row.checks.filter(k => k.status === 'insufficient' || k.status === 'not-run').length,
  }
}

// For a state assertion the authoritative reference is in its captured
// expectation. It may be checked without any change in the selected frame.
export function checkSubject(c: Candidates, check: RunCheck, names?: FrameActivityNames) {
  if (check.expected.availability !== 'captured') return ''
  const expected = configObject(check.expected.value)
  if (check.kind === 'state') {
    const ref = configObject(expected.ref)
    const { scope, key, area, activity, holderId, openedAt, occurrence } = ref
    if (typeof key !== 'string') return ''
    if (scope === 'world') return stateName(c, { scope, key })
    if (scope === 'character' && typeof holderId === 'string') return stateName(c, { scope, key, holderId })
    if (scope !== 'activity' || typeof activity !== 'string' || typeof openedAt !== 'string') return key
    let local: CaseState
    if (area === 'private' && typeof holderId === 'string') local = { scope, activity, area, holderId, key, openedAt }
    else if (area === 'shared' || area === 'internal') local = { scope, activity, area, key, openedAt }
    else return key
    return (
      stateName(c, local, names) +
      ' · ' +
      openedAt +
      (typeof occurrence === 'number' ? ' · 第 ' + occurrence + ' 次' : '')
    )
  }
  const subject = configObject(expected.subject)
  const window = configObject(expected.at ?? subject.at)
  const actorId = expected.actorId ?? window.actorId
  const who = typeof actorId === 'string' ? actor(c, actorId) : ''
  const at =
    typeof window.activation === 'number' && typeof window.window === 'number'
      ? '第 ' +
        window.activation +
        ' 次激活 · 窗口 ' +
        window.window +
        (typeof window.attempt === 'number' && window.attempt > 1 ? ' · 尝试 ' + window.attempt : '')
      : ''
  const id = expected.documentId
  const document = typeof id === 'string' ? (c.knowledge.find(k => k.documentId === id)?.title ?? id) : ''
  const operation =
    typeof expected.operation === 'string'
      ? (c.interactionParameters?.find(op => op.id === expected.operation)?.label ?? expected.operation)
      : ''
  const verb =
    check.kind === 'received' || check.kind === 'knowledge'
      ? expected.present === true
        ? '应收到'
        : expected.present === false
          ? '应未收到'
          : ''
      : ''
  return [who, verb, document, operation, typeof expected.type === 'string' ? expected.type : '', at]
    .filter(Boolean)
    .join(' · ')
}
