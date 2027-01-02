import type { LocalVariable } from '@perspectra/world-pack/editor-fields'
import { distinctName, treeTargetLabel } from './frame-labels.ts'
import type {
  DebugRequest,
  DebugResponse,
  DebugResult,
  DebugParams,
  DebugState,
  DebugStop,
  DebugHandle,
  RunDiagnostic,
  CaseStep,
  CasePoint,
  CaseBoundary,
  RunEntry,
  RunDisclosure,
  RunDelivery,
  RunCheck,
  RunReport,
  CaseState,
  CaseEvidence,
  CaseV1,
  CaseSnapshot,
  RunRef,
  RunTrace,
  CaseBudget,
} from '@perspectra/sdk/debug'
import { configObject } from '@perspectra/world-pack/editor-config'
import { sameValue } from './frame-edit-state.ts'
import { outcomes, type TestBook, type TestReport } from './scenario-model.ts'
import { editorRequest, currentEditorWorkspace } from './editor-api.ts'

export class FrameError extends Error {
  constructor(
    readonly diagnostic: RunDiagnostic,
    readonly current?: DebugHandle,
  ) {
    super(describe(diagnostic))
  }
}
export function describe(d: RunDiagnostic) {
  return [d.pointer, d.message, d.hint, '〔' + d.code + '〕'].filter(Boolean).join('  ')
}
/** The browser keeps no parallel simulation or writable state store. All changes
 * carry the last observed handle, including actions that commit no frame. */
export function frameClient(workspace = currentEditorWorkspace()) {
  return async function call<K extends DebugRequest['method']>(
    method: K,
    params: DebugParams<K>,
  ): Promise<DebugResult<K>> {
    const request = { apiVersion: 'perspectra/debug/v1', requestId: crypto.randomUUID(), method, params }
    const result = await editorRequest<DebugResponse>('debug', { request }, workspace)
    if (!result.ok) throw new FrameError(result.error, result.current)
    if (result.requestId !== request.requestId || result.method !== method)
      throw new Error('调试回复与本次请求不符，请先刷新实例。')
    return result.result as DebugResult<K>
  }
}
export type Connection = { service: string; access: 'read' | 'edit' | 'operate' }
export const initialBudget: CaseBudget = {
  rounds: 80,
  frames: 600,
  decisions: 600,
  toolCalls: 1200,
  virtualMs: 3600000,
  traceBytes: 16777216,
  branches: 12,
}
export function startSettings() {
  const seed = Array.from(crypto.getRandomValues(new Uint8Array(8)), v => v.toString(16).padStart(2, '0')).join('')
  return {
    profile: 'recorded' as const,
    generator: 'splitmix64/v1' as const,
    clock: { mode: 'virtual' as const, tickMs: 1, epochUtc: '2030-01-01T00:00:00Z' },
    seed,
  }
}
export const states: Record<DebugState, string> = {
  ready: '待推进',
  running: '执行中',
  freezing: '等待安全点',
  frozen: '已冻结',
  'needs-input': '等待角色回复',
  settled: '回合已结束',
  failed: '已停止',
  terminated: '已关闭',
}
export const pretty = (value: unknown) => JSON.stringify(value, null, 2)
export const brief = (d: RunDisclosure) =>
  d.availability === 'captured' ? (typeof d.value === 'string' ? d.value : JSON.stringify(d.value)) : d.reason
export const textValue = (e: Event) => (e.target as HTMLInputElement).value
export const unique = (stem: string) => stem + '-' + crypto.randomUUID().slice(0, 8)
export const newId = (n: number) => 'step-' + String(n + 1).padStart(2, '0')
export const family = (s: CaseStep) =>
  'say' in s
    ? '发言'
    : 'wait' in s
      ? '静观'
      : 'move' in s
        ? '移动'
        : 'activity' in s
          ? '活动'
          : s.select.activity
            ? '活动内操作'
            : '世界操作'
export const caption = (step: CaseStep) =>
  'say' in step
    ? step.say
    : 'move' in step
      ? step.move
      : 'interact' in step
        ? step.interact
        : 'activity' in step
          ? step.activity + ' · ' + step.operation
          : '静观'
export const point = (p: CasePoint) =>
  (p.purpose === 'reflection' ? '反思 · ' : '') +
  '第 ' +
  p.activation +
  ' 次激活 · 窗口 ' +
  p.window +
  (p.attempt > 1 ? ' · 尝试 ' + p.attempt : '')
type Cast = { characters: readonly { id: string; name: string }[] }
export const actor = (c: Cast, key: string) =>
  distinctName(c.characters, key) ?? (key === 'test-author' ? '作者视角' : key)

type EntityParent = { kind: 'entity' | 'character' | 'location'; id: string }
type AncestorChain = { ids: string[]; parts: string[]; complete: boolean }
export type ObjectAncestorChange = {
  frame: number
  eventSeqs: number[]
  entityId: string
  label: string
  before?: AncestorChain
  after?: AncestorChain
  kind: 'created' | 'changed' | 'removed'
}
export function objectAncestorHistory(c: TestBook['candidates'], trace: RunTrace | undefined) {
  if (!trace) return
  const parents = new Map<string, EntityParent>()
  const labels = new Map<string, string>()
  for (const record of [...(c.items ?? []), ...(c.characters ?? []), ...(c.locations ?? [])])
    labels.set(record.id, record.name)
  const label = (id: string) => {
    const name = labels.get(id)
    return name && name !== id ? name + '（' + id + '）' : id
  }
  const chain = (id: string, source: ReadonlyMap<string, EntityParent>): AncestorChain | undefined => {
    if (!source.has(id)) return
    const ids = [id]
    const parts = [label(id)]
    const seen = new Set([id])
    let parent = source.get(id)
    while (parent) {
      ids.push(parent.id)
      parts.push(label(parent.id))
      if (parent.kind !== 'entity') return { ids, parts, complete: true }
      if (seen.has(parent.id)) return { ids, parts, complete: false }
      seen.add(parent.id)
      parent = source.get(parent.id)
      if (!parent) return { ids, parts, complete: false }
    }
    return { ids, parts, complete: false }
  }
  const objectParent = (value: unknown): EntityParent | undefined => {
    const parent = configObject(value)
    return (parent.kind === 'entity' || parent.kind === 'character' || parent.kind === 'location') &&
      typeof parent.id === 'string' &&
      parent.id
      ? { kind: parent.kind, id: parent.id }
      : undefined
  }
  const equal = (left: AncestorChain | undefined, right: AncestorChain | undefined) =>
    JSON.stringify(left) === JSON.stringify(right)
  const changes: ObjectAncestorChange[] = []
  for (const frame of trace.frames) {
    const before = new Map(parents)
    const touched: { entityId: string; seq: number; eventType: string }[] = []
    const createdThisFrame = new Set<string>()
    for (const event of frame.events) {
      if (event.detail.availability !== 'captured') continue
      const data = configObject(event.detail.value)
      if (typeof data.entityId !== 'string' || !data.entityId) continue
      if (event.eventType === 'entity.created') {
        const parent = objectParent(data.parent)
        if (!parent) continue
        if (typeof data.name === 'string' && data.name) labels.set(data.entityId, data.name)
        parents.set(data.entityId, parent)
        createdThisFrame.add(data.entityId)
        touched.push({ entityId: data.entityId, seq: event.seq, eventType: event.eventType })
      } else if (event.eventType === 'entity.reparented') {
        const from = objectParent(data.fromParent)
        const to = objectParent(data.toParent)
        if (!to) continue
        if (!createdThisFrame.has(data.entityId) && from && !touched.some(row => row.entityId === data.entityId))
          before.set(data.entityId, from)
        parents.set(data.entityId, to)
        touched.push({ entityId: data.entityId, seq: event.seq, eventType: event.eventType })
      } else if (event.eventType === 'entity.removed') {
        if (!createdThisFrame.has(data.entityId) && !touched.some(row => row.entityId === data.entityId)) {
          const from = objectParent(data.fromParent)
          if (from) before.set(data.entityId, from)
        }
        parents.delete(data.entityId)
        touched.push({ entityId: data.entityId, seq: event.seq, eventType: event.eventType })
      }
    }
    if (!touched.length) continue
    const ids = new Set([...before.keys(), ...parents.keys()])
    for (const entityId of ids) {
      const prior = chain(entityId, before)
      const next = chain(entityId, parents)
      if (equal(prior, next)) continue
      const eventSeqs = touched
        .filter(event => [entityId, ...(prior?.ids ?? []), ...(next?.ids ?? [])].includes(event.entityId))
        .map(event => event.seq)
      if (!eventSeqs.length) continue
      changes.push({
        frame: frame.frame,
        eventSeqs,
        entityId,
        label: label(entityId),
        ...(prior ? { before: prior } : {}),
        ...(next ? { after: next } : {}),
        kind: !prior ? 'created' : !next ? 'removed' : 'changed',
      })
    }
  }
  return { baseline: trace.fromSnapshot ? ('snapshot' as const) : ('trace' as const), changes }
}
// Labels are presentation-only and come from the saved graph. A trace's
// structured reference, including its activation, is always left intact.
export type FrameActivityNames = ReadonlyArray<{
  key: string
  variables: ReadonlyArray<Pick<LocalVariable, 'key' | 'scope' | 'label'>>
  stages?: ReadonlyArray<{ id: string; title: string; ports: ReadonlyArray<{ id: string; label: string }> }>
}>
export function stateName(c: TestBook['candidates'], ref: CaseState, names?: FrameActivityNames) {
  if (ref.scope !== 'activity') {
    const label = c.statuses.find(s => s.key === ref.key)?.label ?? ref.key
    return (ref.scope === 'world' ? '世界' : actor(c, ref.holderId)) + ' / ' + label
  }
  const withKey = (label: string | undefined, key: string) => (label && label !== key ? label + '（' + key + '）' : key)
  const owner = c.activities.find(a => a.key === ref.activity)
  const local =
    owner && names?.find(a => a.key === owner.key)?.variables.find(v => v.scope === ref.area && v.key === ref.key)
  const area = ref.area === 'private' ? '个人 · ' + actor(c, ref.holderId) : ref.area === 'shared' ? '共享' : '内部'
  return withKey(owner?.title, ref.activity) + ' · ' + area + ' / ' + withKey(local?.label, ref.key)
}
export const boundaryName = (b: CaseBoundary) =>
  b.unit === 'frame'
    ? '第 ' + b.ordinal + ' 帧'
    : b.unit === 'decision'
      ? (b.edge === 'before' ? '决策前' : '决策后') + ' · ' + point(b.at)
      : '回合末'
export function eventScope(c: Cast, at?: CaseBoundary) {
  if (!at) return '本步全部帧'
  if (at.unit === 'decision') return '本步截至' + actor(c, at.at.actorId) + boundaryName(at)
  if (at.unit === 'round') return '本步截至回合末'
  return '本步第 ' + at.ordinal + ' 帧'
}
type TreeVisit = Extract<RunEntry, { kind: 'tree' }>
export const treeOutcomes = {
  skip: '跳过',
  accepted: '已接受',
  rejected: '被拒绝',
  model: '原决策',
  abstain: '不行动',
} satisfies Record<TreeVisit['outcome'], string>
export function treeName(branch: number, outcome: string) {
  const label = Object.hasOwn(treeOutcomes, outcome) ? treeOutcomes[outcome as TreeVisit['outcome']] : outcome
  return (
    (outcome === 'model' || outcome === 'abstain' ? '后备策略（' + branch + ' 个分支后）' : '分支 ' + (branch + 1)) +
    ' · ' +
    label
  )
}
export function treeCheck(visit: TreeVisit, entries: readonly RunEntry[]) {
  const { characterId: actorId, branch, outcome } = visit
  const count = entries.filter(
    e =>
      e.kind === 'tree' &&
      sameStep(e.step, visit.step) &&
      e.characterId === actorId &&
      e.branch === branch &&
      e.outcome === outcome,
  ).length
  return { kind: 'tree', actorId, branch, outcome, count } as const
}
export function checkSummary(c: Cast, check: RunCheck) {
  if (check.expected.availability !== 'captured' || check.actual.availability !== 'captured') return check.reason
  const expected = configObject(check.expected.value)
  const count = expected.count,
    actual = check.actual.value
  if (check.kind === 'execution') {
    const summary = actual === 'rejected' ? '操作遭拒' : actual === 'incomplete' ? '执行未完成' : actual
    return [check.reason, typeof summary === 'string' && summary !== check.reason ? summary : undefined]
      .filter(Boolean)
      .join(' · ')
  }
  if (
    check.kind === 'tree' &&
    typeof expected.actorId === 'string' &&
    typeof expected.branch === 'number' &&
    typeof expected.outcome === 'string'
  ) {
    const { observed } = configObject(actual)
    const rows = Array.isArray(observed)
      ? observed.flatMap(v => {
          const { branch, outcome } = configObject(v)
          return typeof branch === 'number' && typeof outcome === 'string' ? [treeName(branch, outcome)] : []
        })
      : []
    const hits = typeof actual === 'number' ? actual : configObject(actual).count
    return [
      actor(c, expected.actorId),
      '行为树',
      treeName(expected.branch, expected.outcome),
      '预期 ' + count + ' 次，实际 ' + hits + ' 次',
      Array.isArray(observed) ? (rows.length ? '记录为 ' + rows.join('、') : '本步没有该角色的行为树记录') : '',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if (typeof count !== 'number' || typeof actual !== 'number') return check.reason
  if (check.kind === 'event') {
    const at = expected.at as CaseBoundary | undefined
    const scope = eventScope(c, at)
    return [
      scope,
      expected.type,
      typeof expected.actorId === 'string' ? actor(c, expected.actorId) : '',
      expected.operation,
      '预期 ' + count + ' 次，实际 ' + actual + ' 次',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const unit = check.kind === 'frames' ? ' 帧' : ' 次'
  return '预期 ' + count + unit + '，实际 ' + actual + unit
}
// Checks are recorded in assertion order. A failed count can precede the
// execution failure explaining it. Keep both and never use another step.
export function issueSummary(c: Cast, check: RunCheck, checks: RunCheck[]) {
  const detail = checkSummary(c, check)
  if (check.kind === 'execution') return detail
  const execution = checks.find(
    row =>
      row.kind === 'execution' &&
      (row.status === 'failed' || row.status === 'insufficient') &&
      sameStep(row.step, check.step),
  )
  return execution ? [checkSummary(c, execution), detail].filter(Boolean).join(' · ') : detail
}
export type ValidationIssue = { id: string; base: string; route: string; step?: RunRef; summary: string }
export function validationIssue(id: string, report: RunReport | undefined, c: Cast): ValidationIssue | undefined {
  if (!report || report.status === 'passed') return
  const checks = report.routes.flatMap(row =>
    row.checks.map(check => ({ route: row.route, check, checks: row.checks })),
  )
  const target =
    checks.find(r => r.check.status === 'failed') ??
    checks.find(r => r.check.status === 'insufficient') ??
    checks.find(r => r.check.status === 'not-run')
  const route =
    target?.route ??
    report.routes.find(r => r.status === report.status)?.route ??
    report.routes.find(r => r.status !== 'passed')?.route ??
    report.diagnostics[0]?.step?.branch ??
    'main'
  const relevant = report.diagnostics.filter(d => d.step?.branch === route)
  const diagnostic =
    (report.status === 'insufficient' ? relevant.find(d => d.code === 'MISSING_ROUTE_ASSERTION') : undefined) ??
    relevant[0] ??
    report.diagnostics.find(d => !d.step)
  const step = target?.check.step ?? diagnostic?.step
  const detail = target ? issueSummary(c, target.check, target.checks) : diagnostic ? describe(diagnostic) : ''
  const site =
    target && step
      ? report.diagnostics.find(
          d =>
            d.step &&
            sameStep(d.step, step) &&
            d.hint &&
            ['HOST_CYCLE_FAILED', 'HOST_PLUGIN_FAULT', 'INCOMPLETE_STEP'].includes(d.code),
        )?.hint
      : undefined
  const summary = ['校验' + outcomes[report.status], route, step?.stepId, detail, site, target?.check.pointer]
    .filter(Boolean)
    .join(' · ')
  return { id, base: report.identity.scenarioFileDigest, route, ...(step ? { step } : {}), summary }
}
// A case can fail before a RunReport exists. Use the exact revision that
// was checked, never a guess based on a localized message or display title.
export function suiteIssue(
  row: Pick<TestReport['cases'][number], 'id' | 'report' | 'status' | 'reason'>,
  files: NonNullable<TestReport['verifiedAgainst']>['files'] | undefined,
  c: Cast,
): ValidationIssue | undefined {
  if (row.report) return validationIssue(row.id, row.report, c)
  if (row.status !== 'not-run' || !row.reason || row.reason === 'invalid-export') return
  const checked = files?.find(file => file.id === row.id && file.mode === 'versioned')
  if (!checked) return
  return { id: row.id, base: checked.base, route: 'main', summary: '校验未生成执行报告 · ' + row.reason }
}
export function changeEventScope(s: CaseStep, index: number, at: CaseBoundary | undefined) {
  const e = s.expect?.evidence?.[index]
  if (e?.kind !== 'event') return
  if (at) e.at = at
  else delete e.at
}
/** Read the last captured projection at this step and the separately recorded observations.
 * A list of possible recipients after a step does not prove earlier delivery or a model decision. */
export function stepAudience(rows: readonly RunDelivery[], step: RunRef, playerId: string | undefined) {
  if (!playerId) return
  const here = rows.filter(row => sameStep(row.step, step))
  const observers = new Set<string>()
  for (const row of here) {
    if (row.source !== 'observation' || row.evidence.availability !== 'captured') continue
    const observation = configObject(row.evidence.value)
    const speech = configObject(observation.speech)
    if (
      observation.actionType === 'speak' &&
      observation.actorId === playerId &&
      observation.status === 'accepted' &&
      speech.characterId === playerId &&
      speech.scope === 'scene_public' &&
      typeof speech.text === 'string' &&
      speech.text.trim()
    )
      observers.add(row.actorId)
  }
  const last = here.findLast(row => row.source === 'player-ui' && row.actorId === playerId)
  const scene =
    last?.evidence.availability === 'captured' ? configObject(configObject(last.evidence.value).scene) : undefined
  const recipients = scene?.recipients
  const names = Array.isArray(recipients)
    ? recipients
        .map(r => configObject(r).name)
        .filter((name): name is string => typeof name === 'string' && !!name.trim())
    : undefined
  return {
    observers: [...observers],
    projection:
      last && names && Array.isArray(recipients) && names.length === recipients.length
        ? {
            names,
            seq: last.asOfWorldSeq,
            location: typeof scene?.locationName === 'string' ? scene.locationName : undefined,
          }
        : undefined,
  }
}
/** Use only the last actual player projection. Never infer a view from a newer commit, another actor, or an earlier delivery. */
export function playerRecap(rows: readonly RunDelivery[], playerId: string | undefined, viewer: string) {
  if (!playerId || (viewer !== 'test-author' && viewer !== playerId)) return
  const d = rows.findLast(row => row.source === 'player-ui' && row.actorId === playerId)
  if (d?.evidence.availability !== 'captured') return
  const value = configObject(d.evidence.value)
  const location = configObject(value.scene).locationName
  const a = configObject(value.activity)
  const parts = [
    typeof location === 'string' ? location : '',
    a.active === true && typeof a.title === 'string'
      ? [a.title, typeof a.phase === 'string' ? a.phase : ''].filter(Boolean).join(' / ')
      : '',
  ].filter(Boolean)
  return parts.length ? [d.step.stepId, ...parts].join(' · ') : undefined
}
/** The scheduler may append a draw after the decision while its writer is draining. */
export function reachedEntry(entries: readonly RunEntry[], from: number, to: DebugStop) {
  return entries.find(
    e =>
      e.index > from &&
      (to.unit === 'frame'
        ? e.kind === 'commit'
        : to.unit === 'decision'
          ? e.kind === 'decision' && e.edge === to.edge && (!to.actorId || e.at.actorId === to.actorId)
          : e.kind === 'round' && e.edge === 'drained'),
  )
}
export function rowTitle(e: RunEntry, c: TestBook['candidates']) {
  switch (e.kind) {
    case 'tree': {
      const target = treeTargetLabel(c, e)
      return actor(c, e.characterId) + ' · 行为树 · ' + treeName(e.branch, e.outcome) + (target ? ' · ' + target : '')
    }
    case 'commit':
      return '世界帧 ' + e.frame
    case 'decision':
      return (
        actor(c, e.at.actorId) +
        (e.at.purpose === 'reflection' ? ' · 反思' : '') +
        (e.edge === 'before' ? ' · 决策前' : ' · 决策后')
      )
    case 'round':
      return { begin: '回合开始', drained: '回合结束', cancelled: '回合已取消' }[e.edge]
    case 'diagnostic':
      return '诊断'
    case 'clock':
      return '虚拟时间 ' + e.virtualMs + ' ms'
    case 'random':
      return '第 ' + e.draw + ' 次抽样'
  }
}
export const sameStep = (a: RunRef, b: RunRef) => a.branch === b.branch && a.stepId === b.stepId
export const samePoint = (a: CasePoint, b: CasePoint) =>
  a.purpose === b.purpose &&
  a.actorId === b.actorId &&
  a.activation === b.activation &&
  a.window === b.window &&
  a.attempt === b.attempt
export function locateStep(doc: CaseV1, ref: RunRef) {
  const rows = ref.branch === 'main' ? doc.steps : doc.branches?.find(b => b.id === ref.branch)?.steps
  return rows?.find(s => s.id === ref.stepId)
}
/** A saved copy may have matching bytes but is a different test. This
 * fingerprint only keeps an already linked run attached during local edits
 * to labels and checks. It never identifies or unlocks an instance. */
export function inputKey(doc: CaseV1) {
  return JSON.stringify(inputPayload(doc))
}
function inputPayload(doc: CaseV1) {
  const { title: _title, steps, branches, ...start } = doc
  function inputs(rows: CaseStep[]) {
    return rows.map(({ expect, stops: _stops, ...input }) => {
      // The host admits deliberately invalid proposals only for the
      // specified negative windows. Other assertions remain editable.
      const failures =
        input.intent === 'negative' ? expect?.evidence?.filter(check => check.kind === 'failure') : undefined
      return failures?.length ? { ...input, expect: { evidence: failures } } : input
    })
  }
  return {
    ...start,
    steps: inputs(steps),
    branches: branches?.map(b => ({ ...b, steps: inputs(b.steps) })),
  }
}
export type Mark = { step: RunRef; check?: CaseEvidence; stop?: CaseBoundary }
export function appendMark(doc: CaseV1, mark: Mark) {
  const step = locateStep(doc, mark.step)
  if (!step) throw new Error('当前用例没有这个步骤。先从本次实测生成用例，再添加断言。')
  function add<T>(list: T[], item: T) {
    if (list.some(row => pretty(item) === pretty(row))) throw new Error('这项检查已经存在。')
    list.push(item)
  }
  if (mark.stop) add((step.stops ??= []), mark.stop)
  if (mark.check) add(((step.expect ??= {}).evidence ??= []), mark.check)
}
export function checkpointLabel(snapshot: CaseSnapshot) {
  return snapshot.id + ' · ' + snapshot.digest.slice(7, 15)
}

/** Join a fork by the exact executed prefix. Matching labels or step IDs alone
 * would let evidence from unrelated instances be attributed to the wrong test.
 * The service's normal validator still checks the resulting whole document. */
export function mergeRecordedBranch(source: CaseV1, recording: CaseV1, trace: RunTrace, id: string): CaseV1 {
  if (!trace.complete || !trace.fromSnapshot) throw new Error('请从主线中途的快照恢复，走完至少一个新回合。')
  const suffix = trace.entries.flatMap(e => (e.kind === 'round' && e.edge === 'drained' ? [e.step.stepId] : []))
  const cutoff = recording.steps.length - suffix.length
  if (
    !suffix.length ||
    cutoff < 1 ||
    cutoff > source.steps.length ||
    suffix.some((key, i) => key !== recording.steps[cutoff + i]?.id)
  )
    throw new Error('未找到快照前的主线步骤或完整的后续回合。请另存独立用例。')
  // The recorder materializes fallback abstentions from real requests. They
  // are implicit in the source, but only outside its explicit decision points.
  const prefix = (document: CaseV1) => {
    const { branches: _branches, ...header } = document
    const steps = document.steps.slice(0, cutoff).map((row, i) => {
      if (document === source || document.unmatched !== 'abstain' || !row.decisions) return row
      const input = source.steps[i]!
      const { decisions, ...rest } = row
      const kept = decisions.filter(({ at, reply }, index) => {
        if (decisions.slice(0, index).some(previous => samePoint(previous.at, at)))
          throw new Error('快照前存在重复的决策窗口。请先检查录制的角色和调用顺序。')
        return !('abstain' in reply && reply.abstain === true) || input.decisions?.some(stub => samePoint(stub.at, at))
      })
      return kept.length || input.decisions ? { ...rest, decisions: kept } : rest
    })
    return inputPayload({ ...header, steps })
  }
  if (!sameValue(prefix(source), prefix(recording)))
    throw new Error('开局、快照前的输入或桩回复与本用例主线不一致。请选择原用例或另存独立用例。')
  if (!id || id === 'main' || source.branches?.some(b => b.id === id)) throw new Error('分支名重复或无效。')
  const next = structuredClone(source)
  ;(next.branches ??= []).push({
    id,
    after: source.steps[cutoff - 1]!.id,
    steps: structuredClone(recording.steps.slice(cutoff)),
  })
  return next
}
