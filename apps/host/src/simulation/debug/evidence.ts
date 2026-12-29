import { isDeepStrictEqual as same } from 'node:util'
import { isJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type {
  CaseEvidence,
  CaseSubject,
  CaseExpectedFailure,
  CaseInspectAt,
  RunCheck,
  RunDisclosure,
  RunReport,
  RunStatus,
  RunTrace,
} from '@perspectra/sdk/debug'
import type { RouteStep } from './routes.ts'
import { failureSource } from './validate.ts'
import { includesText, requestIncludes } from '../assertion-text.ts'

export const captured = (value: WorldJsonValue): RunDisclosure => ({ availability: 'captured', value })
export const missing = (reason: string): RunDisclosure => ({ availability: 'missing', reason })

export type ObservedFailure = Pick<CaseExpectedFailure, 'layer' | 'code' | 'subject'> & {
  source: 'player' | 'stub' | 'other'
  entries: number[]
  /** A missing audit cannot prove absence of side effects. */
  effects?: CaseExpectedFailure['effect'][]
}
type EvidenceOf<K extends CaseEvidence['kind']> = Extract<CaseEvidence, { kind: K }>
/** A slice taken from a single, completed step. Its entry indices still point to the full trace. */
export type StepEvidence = Pick<RunTrace, 'complete' | 'entries' | 'frames' | 'resolutions' | 'decisions'> & {
  failures: ObservedFailure[]
  state: (check: EvidenceOf<'state'>, entry: number) => RunDisclosure
  received: (check: EvidenceOf<'received'>, entry: number) => RunDisclosure
}

function location(w: StepEvidence, at: CaseInspectAt) {
  if (at === 'before' || at === 'after' || at.unit === 'round') {
    const edge = at === 'before' ? 'begin' : 'drained'
    return w.entries.find(e => e.kind === 'round' && e.edge === edge)?.index
  }
  if (at.unit === 'decision')
    return w.entries.find(e => e.kind === 'decision' && same(e.at, at.at) && e.edge === at.edge)?.index
  return w.entries.find(e => e.kind === 'commit' && e.frame === w.frames[at.ordinal - 1]?.frame)?.index
}

export function assess(e: CaseEvidence, index: number, row: RouteStep, w: StepEvidence): RunCheck {
  function matches(expected: CaseSubject | undefined, actual: CaseSubject | undefined) {
    if (!expected) return true
    if (!actual || !same(expected.at, actual.at)) return false
    if (expected.call !== undefined) return expected.call === actual.call
    const points = w.decisions.filter(d => same(d.prepared.at, expected.at))
    if (actual.call === undefined) return points.length === 1
    return points.length === 1 && points[0]!.calls.length === 1 && actual.call === 1
  }
  const check = {
    kind: e.kind,
    step: row.ref,
    assertionIndex: index,
    pointer: row.pointer + '/expect/evidence/' + index,
    expected: captured(e),
  }
  function insufficient(reason: string, evidenceEntries: number[] = []): RunCheck {
    return { ...check, status: 'insufficient', actual: missing(reason), evidenceEntries, reason }
  }
  function result(ok: boolean, actual: WorldJsonValue, evidenceEntries: number[]): RunCheck {
    if (!evidenceEntries.length) return insufficient('缺少断言所需的时间线位置。')
    return {
      ...check,
      status: ok ? 'passed' : 'failed',
      actual: captured(actual),
      evidenceEntries,
      ...(ok ? {} : { reason: '实际结果与预期不符。' }),
    }
  }
  const allFrames = w.entries.flatMap(item => (item.kind === 'commit' ? [item.index] : []))
  const stepEnd = location(w, 'after')
  const entries = allFrames.length ? allFrames : stepEnd ? [stepEnd] : []
  if (!w.complete) return insufficient('这一步的执行记录不完整。')
  if (e.kind === 'frames') return result(w.frames.length === e.count, w.frames.length, entries)
  if (e.kind === 'tree') {
    const observed = w.entries.flatMap(visit =>
      visit.kind === 'tree' && visit.characterId === e.actorId && same(visit.step, row.ref) ? [visit] : [],
    )
    const hits = observed.filter(visit => visit.branch === e.branch && visit.outcome === e.outcome)
    if (hits.length === e.count)
      return result(
        true,
        hits.length,
        hits.map(visit => visit.index),
      )
    return result(
      false,
      {
        count: hits.length,
        observed: observed.map(({ branch, outcome }) => ({ branch, outcome })),
      },
      observed.length ? observed.map(visit => visit.index) : stepEnd ? [stepEnd] : entries,
    )
  }
  if (e.kind === 'state' || e.kind === 'received') {
    const entry = location(w, e.at)
    if (!entry) return insufficient('没有到达指定边界。')
    const value = e.kind === 'state' ? w.state(e, entry) : w.received(e, entry)
    if (value.availability !== 'captured')
      return { ...insufficient(value.reason), actual: value, evidenceEntries: [entry] }
    if (e.kind === 'state') return result(same(value.value, e.equals), value.value, [entry])
    const present = includesText(value.value, e.text)
    return result(present === e.present, present, [entry])
  }
  if (e.kind === 'request' || e.kind === 'knowledge' || e.kind === 'call') {
    const at = e.kind === 'call' ? e.subject.at : e.at
    const edge = e.kind === 'call' ? 'after' : 'before'
    const entry = location(w, { unit: 'decision', at, edge })
    const windows = w.decisions.filter(d => same(d.prepared.at, at))
    if (!entry || windows.length !== 1) return insufficient('没有唯一匹配的实际请求窗口。')
    const d = windows[0]!
    if (e.kind !== 'call') {
      const input = d.prepared.context
      if (input.availability !== 'captured') return insufficient(input.reason)
      if (e.kind === 'knowledge') {
        const documents = d.prepared.knowledgeDocumentIds
        if (!documents) return insufficient('该请求没有可核实的知识条目清单，无法判定是否投递。')
        const seen = documents.includes(e.documentId)
        return result(seen === e.present, seen, [entry])
      }
      // Compare the actual wire declarations, including the separate
      // reflection schema. Author choices and debugger labels are not sent.
      const present =
        requestIncludes(input.value, e.text) ||
        includesText(d.prepared.observations, e.text) ||
        includesText(d.prepared.responseSchema, e.text, true) ||
        d.prepared.tools.some(({ name, description, parameters }) =>
          includesText([name, description, parameters], e.text, true),
        )
      return result(present === e.present, present, [entry])
    }
    const call =
      e.subject.call === undefined && d.calls.length === 1 ? d.calls[0] : d.calls.find(c => c.index === e.subject.call)
    if (!call || call.status === 'pending') return insufficient('没有定位到对应的正式调用回执。')
    const compare = Object.hasOwn(e, 'result')
    if (compare && call.result.availability !== 'captured') return insufficient(call.result.reason)
    const actual = {
      status: call.status,
      ...(call.reason ? { reason: call.reason } : {}),
      ...(compare && call.result.availability === 'captured' ? { result: call.result.value } : {}),
    }
    return result(
      e.status === call.status &&
        (e.reason === undefined || e.reason === call.reason) &&
        (!compare || same(e.result, actual.result)),
      actual,
      [entry],
    )
  }
  if (e.kind === 'failure') {
    const relevant = w.failures.filter(f => f.source === failureSource(e) && f.layer === e.layer && f.code === e.code)
    const subject = e.subject
    const cases = relevant.filter(f => matches(subject, f.subject))
    if (
      !cases.length &&
      subject?.call !== undefined &&
      relevant.some(f => f.subject && f.subject.call === undefined && same(f.subject.at, subject.at)) &&
      w.decisions.some(d => same(d.prepared.at, subject.at) && d.calls.some(c => c.index === subject.call))
    ) {
      const entry = location(w, { unit: 'decision', at: subject.at, edge: 'after' })
      return insufficient(
        '协议拒绝了整次回复，未标明哪一项出错。请按决策窗口验证，不指定调用序号。',
        entry ? [entry] : [],
      )
    }
    if (cases.length !== 1) {
      // Retain the original count and codes. A missing effects audit must not look like a proven no-op.
      const observed = w.failures.map(({ source, layer, code, subject, effects }) => ({
        source,
        layer,
        code,
        ...(subject ? { subject } : {}),
        ...(effects ? { effects } : {}),
      }))
      const closest = cases.length ? cases : relevant.length ? relevant : w.failures
      const locations = [...new Set(closest.flatMap(f => f.entries))]
      return result(
        false,
        { matches: cases.length, codes: w.failures.map(f => f.code), observed },
        locations.length ? locations : entries,
      )
    }
    const failure = cases[0]!
    if (!failure.effects) return insufficient('未可靠核对失败动作的副作用。')
    return result(failure.effects.includes(e.effect), failure.effects, failure.entries)
  }
  if (e.kind === 'event') {
    const boundary = e.at ? location(w, e.at) : undefined
    if (e.at && !boundary) return insufficient('没有到达指定的事件边界。')
    const selected = w.entries.flatMap(entry =>
      entry.kind === 'commit' &&
      (boundary === undefined || (e.at?.unit === 'frame' ? entry.index === boundary : entry.index <= boundary))
        ? [entry]
        : [],
    )
    const frameIds = new Set(selected.map(s => s.frame))
    const events = w.frames
      .filter(f => frameIds.has(f.frame))
      .flatMap(f => f.events)
      .filter(
        item =>
          item.eventType === e.type &&
          (e.actorId === undefined || e.actorId === item.actorId) &&
          (e.operation === undefined || e.operation === item.operation),
      )
    if (e.match && events.some(item => item.detail.availability !== 'captured'))
      return insufficient('事件内容未完整采集。')
    const count = events.filter(item => {
      if (!e.match) return true
      if (item.detail.availability !== 'captured') return false
      const data = item.detail.value
      return isJsonObject(data) && Object.entries(e.match).every(([k, v]) => Object.hasOwn(data, k) && same(v, data[k]))
    }).length
    return result(
      count === e.count,
      count,
      selected.length ? selected.map(s => s.index) : boundary ? [boundary] : entries,
    )
  }
  const resolutions = w.resolutions.filter(
    r => r.actorId === e.actorId && r.operation === e.operation && r.version === e.version,
  )
  if (e.kind === 'rule') {
    const rows = resolutions.filter(
      r => r.status === e.status && (e.code === undefined || r.code === e.code) && matches(e.subject, r.subject),
    )
    return result(rows.length === e.count, rows.length, entries)
  }
  const accepted = resolutions.filter(r => r.status === 'accepted')
  if (accepted.length !== 1) return result(false, { accepted: accepted.length }, entries)
  const frame = w.frames.find(f => f.frame === accepted[0]!.frame)
  if (!frame || !frame.events.some(event => event.seq === accepted[0]!.eventSeq))
    return insufficient('无法把正式裁定关联到已提交的事务。')
  const counts = e.events.map(({ type }) => ({
    type,
    count: frame.events.filter(event => event.eventType === type).length,
  }))
  return result(
    same(e.events, counts),
    counts,
    w.entries.flatMap(entry => (entry.kind === 'commit' && entry.frame === frame.frame ? [entry.index] : [])),
  )
}

export function assessStops(row: RouteStep, w: StepEvidence, start: number): RunCheck[] {
  return (row.step.stops ?? []).map((stop, i) => {
    const entry = w.complete ? location(w, stop) : undefined
    return {
      kind: 'stop',
      step: row.ref,
      assertionIndex: start + i,
      pointer: row.pointer + '/stops/' + i,
      expected: captured(stop),
      evidenceEntries: entry ? [entry] : [],
      status: entry ? 'passed' : 'insufficient',
      actual: entry ? captured(entry) : missing('未记录所需边界。'),
    }
  })
}

type RouteResult = RunReport['routes'][number]
export function hasVerdict(route: Pick<RouteResult, 'checks'>, branch: string) {
  return route.checks.some(c => c.step.branch === branch && c.kind !== 'stop')
}
export function routeStatus(
  route: Pick<RouteResult, 'executed' | 'notRun' | 'checks' | 'unused'>,
  branch: string,
): RunStatus {
  if (route.checks.some(c => c.status === 'failed')) return 'failed'
  if (!route.executed.length) return 'not-run'
  if (
    route.unused.length ||
    route.notRun.length ||
    !hasVerdict(route, branch) ||
    route.checks.some(c => c.status !== 'passed')
  )
    return 'insufficient'
  return 'passed'
}
