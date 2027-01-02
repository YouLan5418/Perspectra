<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, ListChecks, ScanEye, MessagesSquare } from '@lucide/vue'
import { configObject } from '@perspectra/world-pack/editor-config'
import FrameHistory from './FrameHistory.vue'
import FrameCheckLinks from './FrameCheckLinks.vue'
import {
  activityNote,
  activityMenus,
  playerActions,
  checkSubject,
  committedText,
  eventNotes,
  indexHistory,
  operationName,
  policy,
} from './frame-history.ts'
import type {
  DebugStatus,
  RunEvent,
  RunCall,
  RunDecision,
  RunTrace,
  RunEntry,
  RunDelivery,
  CaseBoundary,
  RunRef,
  CaseEvidence,
  RunReport,
  RunCheck,
  RunDisclosure,
  RunResolution,
} from '@perspectra/sdk/debug'
import { decisionCandidateLabel, observedBy } from './frame-labels.ts'
import { routeEvent, routeCheck, receiptCheck } from './frame-events.ts'
import FrameRequestBody from './FrameRequestBody.vue'
import FrameExcerpt from './FrameExcerpt.vue'
import FrameKnowledge from './FrameKnowledge.vue'
import type { TestBook } from './scenario-model.ts'
import { outcomes } from './scenario-model.ts'
import {
  pretty,
  brief,
  actor,
  type FrameActivityNames,
  stateName,
  point,
  samePoint,
  sameStep,
  rowTitle,
  treeCheck,
  checkSummary,
  issueSummary,
  objectAncestorHistory,
  describe,
  textValue,
  type Mark,
} from './frame-model.ts'
const props = defineProps<{
  session?: DebugStatus | undefined
  runLabel?: string | undefined
  activityNames?: FrameActivityNames | undefined
  previousPack?: boolean | undefined
  editingStep?: RunRef | undefined
  c: TestBook['candidates']
  trace: RunTrace | undefined
  report: RunReport | undefined
  evaluation: { source: string; reason: string } | undefined
  role: string
  deliveries: RunDelivery[]
  allowMark: boolean
  cannotSwitch?: boolean | undefined
  hideRoleBar?: boolean | undefined
  hasCase?: boolean | undefined
  caseDirty?: boolean | undefined
  caseWarning?: boolean | undefined
}>()
const emit = defineEmits<{
  mark: [mark: Mark | Mark[]]
  review: [step: RunRef]
  role: [value: string]
  inspect: [step: RunRef]
}>()
const names = computed(() => (props.previousPack ? undefined : props.activityNames))
const cursor = ref(0),
  needle = ref(''),
  edge = ref<'all' | 'commit' | 'decision' | 'round' | 'tree'>('all')
const withinStep = ref<RunRef>()
const byKind = computed(
  () =>
    props.trace?.entries.filter(e => edge.value === 'all' || edge.value === e.kind || e.kind === 'diagnostic') ?? [],
)
// The position dropdown and arrow keys must stay in the chosen step,
// including Home and End. A direct jump is still allowed to change it.
const rows = computed(() => {
  const at = withinStep.value
  if (!at) return byKind.value
  return byKind.value.filter(row => {
    const ref = stepOf(row)
    return ref && sameStep(at, ref)
  })
})
const history = ref<InstanceType<typeof FrameHistory>>()
const landing = ref(0)
const latestEntry = computed(() => props.trace?.entries.at(-1)?.index ?? 0)
const live = computed(() => landing.value || latestEntry.value)
const pinned = computed(() => !!(withinStep.value || cursor.value))
const selected = computed(() => rows.value.find(e => e.index === (cursor.value || landing.value)) ?? rows.value.at(-1))
watch([() => props.trace?.runId, () => props.trace?.route], () => {
  withinStep.value = undefined
  edge.value = 'all'
  cursor.value = 0
  landing.value = 0
  needle.value = ''
})
watch(latestEntry, () => {
  landing.value = 0
  if (!pinned.value) needle.value = ''
})
watch(
  edge,
  () => {
    // A different view may put the same record on a different page.
    if (cursor.value && !byKind.value.some(row => row.index === cursor.value)) cursor.value = 0
  },
  { flush: 'sync' },
)
const inboxStep = ref('')
const inboxSource = ref<RunDelivery['source'] | ''>('')
const inboxPanel = ref<HTMLElement>()
const keepFilters = ref(false)
const compareAt = ref<string>()
const lostStep = ref(false)
watch(
  [() => props.role, () => props.trace?.runId, () => props.trace?.route],
  ([role, id, path], [prior, last, from]) => {
    needle.value = ''
    lostStep.value = false
    const changedRun = id !== last || path !== from
    if (changedRun || role === 'test-author' || prior === 'test-author') keepFilters.value = false
    // The second inbox arrives asynchronously. Do not insert the previous
    // person's step into its list, even temporarily.
    compareAt.value = keepFilters.value ? inboxStep.value : undefined
    inboxStep.value = ''
    if (!keepFilters.value) inboxSource.value = ''
    if (inboxPanel.value) inboxPanel.value.scrollTop = 0
  },
)
watch(
  [inboxStep, keepFilters],
  () => {
    lostStep.value = false
  },
  { flush: 'sync' },
)
watch(
  () => props.deliveries,
  () => {
    const key = compareAt.value
    if (!key || !keepFilters.value || !props.deliveries.length) return
    compareAt.value = undefined
    if (sentSteps.value.has(key)) inboxStep.value = key
    else lostStep.value = true
  },
)
watch([inboxStep, inboxSource], () => {
  if (inboxPanel.value) inboxPanel.value.scrollTop = 0
})
const book = computed(() => indexHistory(props.role === 'test-author' ? props.trace : undefined, checksByStep.value))
const stepOf = (e: RunEntry) => book.value.records.get(e.index)?.step
const row = computed(() => selected.value && book.value.records.get(selected.value.index))
const step = computed(() => (selected.value ? row.value?.step : withinStep.value))
const frame = computed(() => row.value?.frame)
const ancestorHistory = computed(() => objectAncestorHistory(props.c, props.trace))
const ancestorChanges = computed(
  () => ancestorHistory.value?.changes.filter(change => change.frame === frame.value?.frame) ?? [],
)
const ancestorChainText = (chain: { parts: string[]; complete: boolean }) =>
  chain.parts.join(' › ') + (chain.complete ? '' : ' › 祖先未记录')
const activities = computed(
  () =>
    frame.value?.events.flatMap(e => {
      const line = activityNote(e, names.value)
      return line ? [line] : []
    }) ?? [],
)
const recorded = computed(() => frame.value?.events.map(e => committedText(props.c, e)).filter(line => !!line) ?? [])
const callStatus = {
  accepted: '已接受',
  rejected: '已拒绝',
  skipped: '已跳过',
  invalid: '无效',
  cancelled: '已取消',
  pending: '待处理',
} satisfies Record<RunCall['status'], string>
const decisionStatus = {
  abstained: '本次不行动',
  answered: '已回复',
  invalid: '无效',
  skipped: '已跳过',
  cancelled: '已取消',
  awaiting: '等待回复',
} satisfies Record<RunDecision['status'], string>
function toolName(name: string) {
  const title = props.c.toolLabels?.find(t => t.key === name)?.title
  return title && title !== name ? title + '（' + name + '）' : name
}
const diagnostic = computed(() => row.value?.diagnostic)
const windowData = computed(() => row.value?.decision)
const submitted = computed(() => selected.value?.kind === 'decision' && selected.value.edge === 'after')
const ordered = computed(() => props.trace?.frames.filter(f => step.value && sameStep(f.step, step.value)) ?? [])
const boundary = computed<CaseBoundary | undefined>(() => {
  const e = selected.value
  if (e?.kind === 'commit') return { unit: 'frame', ordinal: ordered.value.findIndex(f => f.frame === e.frame) + 1 }
  if (e?.kind === 'decision') return { unit: 'decision', at: e.at, edge: e.edge }
  if (e?.kind === 'round' && e.edge === 'drained') return { unit: 'round' }
})
const resolutions = computed(() => row.value?.resolutions ?? [])
const routeReport = computed(() => {
  const { report, trace } = props
  if (!trace || !report || report.runId !== trace.runId) return
  return report.routes.find(r => r.route === trace.route)
})
const diagnostics = computed(() => {
  const { report, trace } = props
  if (!trace || !report || report.runId !== trace.runId) return []
  if (!report.routes.length) return report.diagnostics.filter(d => !d.step || d.step.branch === trace.route)
  if (!routeReport.value) return []
  // A shared prefix can have the same step ID on two paths. The aggregate
  // diagnostics have no route field. Only the trace disambiguates them.
  return report.routes.length === 1 ? report.diagnostics : (trace.diagnostics ?? [])
})
// The protocol uses a literal sentinel for the writer. A coincident
// character ID must not turn a request for a personal view into an author view.
const viewers = computed(() => props.c.characters.filter(a => a.id !== 'test-author'))
const reserved = computed(() => props.c.characters.find(a => a.id === 'test-author'))
const unused = computed(() => routeReport.value?.unused ?? [])
const checksByStep = computed(() => routeReport.value?.checks ?? [])
// Insufficient may mean the remaining assertions have not been reached
// yet. Leave real missing evidence, failures and terminal reports alone.
const ongoing = computed(() => {
  const { session: s, trace: t } = props,
    r = routeReport.value
  if (
    !t?.entries.length ||
    !s ||
    s.handle.instance !== t.runId ||
    !r ||
    s.state === 'failed' ||
    s.state === 'terminated' ||
    r.status === 'failed' ||
    unused.value.length ||
    diagnostics.value.length ||
    t.diagnostics?.length ||
    r.checks.some(c => c.status !== 'passed')
  )
    return
  if (s.policy === 'strict' && !t.complete && s.nextStepId) return '回放中 · 已核对 ' + r.checks.length + ' 项'
  if (s.policy === 'interactive' && !r.checks.length && !s.drained) return '正在录制 · 尚无断言'
})
const checks = computed(() =>
  checksByStep.value.filter(
    check => step.value && sameStep(check.step, step.value) && !row.value?.checks.includes(check),
  ),
)
const sources: Record<RunDelivery['source'], string> = {
  authorized: '授权观察',
  observation: '实际投递',
  'player-ui': '玩家界面投影',
  message: '直接消息',
  query: '查询回执',
  request: '模型实际请求',
}
function add(check: CaseEvidence, ref = step.value) {
  if (ref) emit('mark', { step: ref, check })
}

const visits = computed(
  () => props.trace?.entries.filter(e => e.kind === 'tree' && step.value && sameStep(step.value, e.step)) ?? [],
)
const repeatedVisits = computed(() => {
  const row = selected.value
  if (row?.kind !== 'tree') return
  const { count } = treeCheck(row, visits.value)
  return count > 1 ? count : undefined
})
const frameRoutes = computed(() => {
  const f = frame.value,
    at = boundary.value
  if (!f || !at) return []
  return f.events.flatMap(event => {
    const route = routeEvent(props.c, event)
    if (!route) return []
    return [{ event, route, check: routeCheck(f.events, event, route.match, at) }]
  })
})
const receipts = computed(() => {
  const f = frame.value,
    at = boundary.value
  const found = new Map<number, CaseEvidence>()
  if (f && at && props.trace && props.allowMark) {
    for (const e of f.events) {
      const check = receiptCheck(e, f, props.trace.deliveries, at)
      if (check) found.set(e.seq, check)
    }
  }
  return found
})
const relatedTrees = computed(() => {
  const ids = new Set(resolutions.value.map(r => r.actorId))
  return visits.value.filter(e => e.kind === 'tree' && ids.has(e.characterId))
})
function verdict(row: RunResolution) {
  const label = operationName(props.c, row, props.trace?.frames[row.frame - 1]?.events ?? [])
  return (
    actor(props.c, row.actorId) +
    ' · ' +
    row.operation +
    ' · ' +
    (row.status === 'accepted' ? '已接受' : '已拒绝') +
    (label && label !== row.operation ? ' · ' + label : '')
  )
}
const highlights = computed(() => {
  const byFrame = new Map<number, string[]>()
  function push(frameId: number, text: string) {
    const values = byFrame.get(frameId) ?? []
    values.push(text)
    byFrame.set(frameId, values)
  }
  for (const f of ordered.value) for (const note of eventNotes(props.c, f, names.value)) push(f.frame, note)
  for (const r of props.trace?.resolutions ?? []) {
    if (!step.value || !sameStep(step.value, r.step)) continue
    push(r.frame, verdict(r))
  }
  return byFrame
})
function policyCheck(event: RunEvent) {
  const value = policy(event)
  if (!value || !boundary.value) return
  const count = frame.value!.events.filter(
    row => row.actorId === event.actorId && pretty(policy(row)?.match) === pretty(value.match),
  ).length
  add({
    kind: 'event',
    type: event.eventType,
    count,
    at: boundary.value,
    match: value.match,
    ...(event.actorId ? { actorId: event.actorId } : {}),
  })
}
function rule(row: RunResolution) {
  const { actorId, operation, status, version, code } = row
  const count = props.trace!.resolutions.filter(
    r =>
      sameStep(row.step, r.step) &&
      r.actorId === actorId &&
      r.operation === operation &&
      r.version === version &&
      r.status === status &&
      r.code === code,
  ).length
  add({ kind: 'rule', actorId, operation, version, status, ...(code ? { code } : {}), count })
}
function received(d: RunDelivery, present: boolean) {
  const text = needle.value.trim()
  if (d.source === 'request' && d.at) add({ kind: 'request', at: d.at, text, present }, d.step)
  else if (d.source !== 'query' && d.source !== 'request')
    add({ kind: 'received', source: d.source, text, present, actorId: d.actorId, at: 'after' }, d.step)
}
const disambiguate = (d: RunDelivery) => d.source !== 'query' && (d.source !== 'request' || !!d.at)
const firstFailure = computed(
  () =>
    checksByStep.value.find(c => c.status === 'failed') ?? checksByStep.value.find(c => c.status === 'insufficient'),
)
const verdicts = computed(() =>
  (['failed', 'insufficient', 'not-run', 'passed'] as const)
    .flatMap(status => {
      const n = checksByStep.value.filter(c => c.status === status).length
      return n ? [outcomes[status] + ' ' + n] : []
    })
    .join(' · '),
)
const readerPanel = ref<HTMLElement>()

// Native <details> can open below the fold while its summary remains
// visible. Move only this reader, only for an explicit opening gesture.
function revealDetail(e: MouseEvent) {
  const reader = readerPanel.value
  const summary = e.target instanceof Element ? e.target.closest('summary') : null
  const card = summary?.parentElement
  if (!reader || !(card instanceof HTMLDetailsElement) || card.open || !reader.contains(card)) return
  requestAnimationFrame(() => {
    if (!card.open || !reader.contains(card)) return
    const clip = reader.getBoundingClientRect()
    const rect = card.getBoundingClientRect()
    if (rect.bottom > clip.bottom)
      reader.scrollTop += Math.max(
        0,
        rect.top - clip.top - Math.min(clip.height * 0.16, Math.max(8, clip.height - rect.height - 18)),
      )
  })
}
watch([() => props.trace?.runId, () => selected.value?.index], () => {
  if (readerPanel.value) readerPanel.value.scrollTop = 0
})
const subject = (check: RunCheck) => checkSubject(props.c, check, names.value)
const comparison = (check: RunCheck) => checkSummary(props.c, check)
function focusCheck(check: RunCheck) {
  const matches = book.value.evidence.get(check) ?? []
  if (matches.length) showVisit(matches[0]!)
  else focus(check.step)
  activeTab.value = 'detail'
  if (readerPanel.value) readerPanel.value.scrollTop = 0
}
const display = (d: RunDisclosure) =>
  d.availability === 'captured' ? (typeof d.value === 'string' ? d.value : pretty(d.value)) : d.reason
// The role stream contains the original messages. Link to the matching
// captured window for the declarations sent separately by the transport.
// Never serialize the full prepared window into a role view.
const receivedRows = computed(() =>
  props.deliveries.filter(d => d.actorId === props.role && (!d.at || d.at.actorId === props.role)),
)
// Only the projected stream supplies inbox options and counts. The author
// trace might have many steps in which this role received nothing.
const sentSteps = computed(() => {
  const steps = new Map<string, RunRef>()
  for (const d of receivedRows.value) steps.set(keyOf(d.step), d.step)
  return steps
})
const inScope = computed(() =>
  inboxStep.value ? receivedRows.value.filter(d => keyOf(d.step) === inboxStep.value) : receivedRows.value,
)
const bySource = computed(() => {
  const counts = new Map<RunDelivery['source'], number>()
  for (const d of inScope.value) counts.set(d.source, (counts.get(d.source) ?? 0) + 1)
  return counts
})
const menus = computed(() =>
  props.role === 'test-author' && props.trace && row.value?.frame && props.c.playerId
    ? activityMenus(props.trace, row.value, props.c.playerId)
    : undefined,
)
const inbox = computed(() =>
  inScope.value
    .filter(d => !inboxSource.value || inboxSource.value === d.source)
    .map(d => {
      if (d.source !== 'request' || !d.at || d.evidence.availability !== 'captured')
        return { d, actions: playerActions(d) }
      const at = d.at
      const candidates = props.trace?.decisions.filter(
        ({ prepared: p }) => p.asOfWorldSeq === d.asOfWorldSeq && sameStep(p.step, d.step) && samePoint(p.at, at),
      )
      const p = candidates?.length === 1 ? candidates[0]?.prepared : undefined
      if (p?.context.availability !== 'captured') return { d }
      const fields = {
        ...(p.tools.length
          ? { tools: p.tools.map(({ name, description, parameters }) => ({ name, description, parameters })) }
          : {}),
        ...(p.observations?.length ? { observations: p.observations } : {}),
        ...(p.responseSchema ? { responseSchema: p.responseSchema } : {}),
      }
      return { d, details: Object.keys(fields).length ? pretty(fields) : undefined }
    }),
)
const keyOf = (at: RunRef) => at.branch + '/' + at.stepId
const steps = computed(() => {
  const distinct = new Map<string, RunRef>()
  for (const e of props.trace?.entries ?? []) {
    const at = stepOf(e)
    if (at) distinct.set(keyOf(at), at)
  }
  return [...distinct.values()]
})
const active = computed(() => rows.value.findIndex(e => e.index === selected.value?.index))
const activeTab = ref<'detail' | 'knowledge' | 'checks' | 'case'>(!props.trace && props.hasCase ? 'case' : 'detail')
const frameSub = ref<'changes' | 'events' | 'menus'>('changes')
const decisionSub = ref<'receipt' | 'context' | 'tools'>('context')
const hasChecksTab = computed(() => !!(checksByStep.value.length || diagnostics.value.length || unused.value.length))
const hasKnowledgeTab = computed(
  () => !!(step.value && props.c.knowledge.length && selected.value?.kind !== 'diagnostic'),
)
const failedCount = computed(() => checksByStep.value.filter(c => c.status === 'failed').length)
const missingCount = computed(() => checksByStep.value.filter(c => c.status === 'insufficient').length)
const kindFilters = [
  { id: 'all', label: '全部', help: '显示全部执行记录与诊断。' },
  { id: 'commit', label: '世界帧', help: '只看正式提交的世界帧，保留执行诊断。' },
  { id: 'decision', label: '决策', help: '只看角色决策前后的请求与回执，保留执行诊断。' },
  { id: 'tree', label: '分支', help: '只看角色行为树决策记录，保留执行诊断。' },
  { id: 'round', label: '回合', help: '只看回合开始与结束边界，保留执行诊断。' },
] as const
function openTab(tab: 'detail' | 'knowledge' | 'checks' | 'case') {
  activeTab.value = tab
}
watch(
  [() => selected.value?.index, submitted, () => !!menus.value],
  ([, isAfter, hasMenus]) => {
    decisionSub.value = isAfter ? 'receipt' : 'context'
    if (frameSub.value === 'menus' && !hasMenus) frameSub.value = 'changes'
  },
  { immediate: true },
)
watch(hasKnowledgeTab, ok => {
  if (!ok && activeTab.value === 'knowledge') activeTab.value = 'detail'
})
watch(hasChecksTab, ok => {
  if (!ok && activeTab.value === 'checks') activeTab.value = 'detail'
})
watch(
  () => props.trace?.runId,
  () => {
    if (!props.trace && props.hasCase) activeTab.value = 'case'
    else if (props.trace && activeTab.value === 'case') activeTab.value = 'detail'
  },
)
function hold() {
  if (selected.value) cursor.value = selected.value.index
}
function seek(row: RunEntry | undefined, keepTab = false) {
  if (!row) return
  if (readerPanel.value) readerPanel.value.scrollTop = 0
  cursor.value = row.index
  if (!keepTab && activeTab.value !== 'detail') activeTab.value = 'detail'
  void nextTick(() => history.value?.reveal())
  const at = stepOf(row)
  if (withinStep.value) withinStep.value = at
  if (at) emit('review', at)
}
function showVisit(visit: RunEntry) {
  if (!byKind.value.includes(visit)) edge.value = 'all'
  seek(visit)
}
function reveal(frame: number) {
  const target = book.value.commits.get(frame)
  if (target?.step && step.value && sameStep(target.step, step.value)) showVisit(target.entry)
}
function focus(ref: RunRef) {
  const match = (e: RunEntry) => {
    const at = stepOf(e)
    return !!at && sameStep(at, ref)
  }
  const visible = byKind.value.findLast(match)
  const target = visible ?? props.trace?.entries.findLast(match)
  if (!target) return
  if (!visible) edge.value = 'all'
  if (steps.value.length > 1) withinStep.value = ref
  seek(target, true)
}
function toggleStep() {
  const current = selected.value
  withinStep.value = withinStep.value ? undefined : step.value
  seek(current ?? rows.value.at(-1), true)
}
function latest() {
  withinStep.value = undefined
  edge.value = 'all'
  cursor.value = 0
  if (step.value) emit('review', step.value)
  void nextTick(() => history.value?.reveal(true))
}
function goTo(value: string) {
  const ref = steps.value.find(at => keyOf(at) === value)
  if (ref) focus(ref)
}
// A requested decision boundary can precede trailing draws or a diagnostic.
// Keep the actual stop, independently of the author's reading cursor.
function land(target: RunEntry) {
  landing.value = target.index
  if (pinned.value) return
  if (!byKind.value.some(e => e.index === target.index)) edge.value = 'all'
  if (step.value) emit('review', step.value)
  void nextTick(() => history.value?.reveal())
}
defineExpose({ focus, showVisit, land, readerPanel, activeTab, openTab })
const titles: Record<string, string> = {
  received: '收到信息',
  request: '请求内容',
  knowledge: '知识投递',
  state: '状态',
  rule: '裁定',
  execution: '执行',
  atomic: '原子结算',
  stop: '停点',
  event: '事件',
  call: '工具回执',
  trace: '轨迹一致',
  frames: '世界帧数',
  tree: '行为树',
  status: '状态值',
  knows: '知情',
  doesNotKnow: '不知情',
  failure: '预期失败',
}
</script>
<template>
  <div class="timeline">
    <div
      v-if="evaluation && role === 'test-author' && (!hideRoleBar || evaluation.reason)"
      class="attribution"
      :class="{ outdated: evaluation.reason }"
      role="status"
    >
      <div :title="evaluation.source">
        <span v-if="runLabel" aria-label="实测实例">{{ runLabel }}</span
        ><span v-else>实测</span> · {{ evaluation.source }}
      </div>
      <strong v-if="evaluation.reason">{{ evaluation.reason }}</strong>
    </div>
    <p v-if="previousPack && trace" class="note version-note" role="status">
      此记录来自旧版作品或未核对版本，仅按录制时标识查看。
    </p>
    <div v-if="!hideRoleBar" class="rail route-bar">
      <ScanEye aria-hidden="true" :size="15" class="eye" />
      <select
        :value="role"
        aria-label="观察视角"
        :disabled="cannotSwitch"
        :data-help="
          cannotSwitch
            ? '请等待本次操作完成，或先处理未应用的草稿。'
            : '选择角色后只显示实际投递给他的内容。作者可查看完整提交与诊断。'
        "
        @change="emit('role', textValue($event))"
      >
        <option value="test-author">作者视角 · 完整证据</option>
        <option v-for="a in viewers" :key="a.id" :value="a.id">{{ actor(c, a.id) }} · 实际收到</option>
      </select>
      <template v-if="role === 'test-author' && trace">
        <span class="trace-stat">{{ trace.frames.length }} 帧 · {{ trace.decisions.length }} 请求</span>
        <span
          class="outcome"
          v-if="routeReport"
          :data-outcome="evaluation?.reason ? 'previous' : ongoing ? 'running' : routeReport.status"
          >{{ evaluation?.reason ? '该实例' : '' }}<template v-if="ongoing">{{ ongoing }}</template
          ><template
            v-else-if="
              routeReport.status === 'insufficient' &&
              routeReport.executed?.length &&
              !routeReport.checks.length &&
              !unused.length &&
              !report?.diagnostics?.length
            "
            >已执行 · 尚无断言</template
          >
          <template v-else>{{ outcomes[routeReport.status] }} · 共 {{ checksByStep.length }} 项</template></span
        >
      </template>
    </div>
    <p v-if="role === 'test-author' && reserved" class="note version-note" role="status">
      角色「{{ reserved.name }}」使用了作者视角的保留标识 test-author，无法单独查看其收件记录。
    </p>
    <section v-if="role === 'test-author' && unused.length" aria-label="未使用的桩回复" class="unused">
      <div class="unused-head">
        <b>{{ unused.length }} 条桩回复未使用</b>
        <span v-for="({ step: atStep, at }, i) in unused" :key="i" class="unused-item">
          <button
            type="button"
            :disabled="!steps.some(s => sameStep(atStep, s))"
            data-help="回看这一步的真实记录，核对该角色实际出现的请求窗口。"
            @click="focus(atStep)"
          >
            {{ atStep.branch === 'main' ? '主线' : atStep.branch }} · {{ atStep.stepId }}
          </button>
          <span>{{ actor(c, at.actorId) }} · {{ point(at) }}</span>
        </span>
      </div>
    </section>
    <div
      v-if="
        role === 'test-author' &&
        trace &&
        !ongoing &&
        checksByStep.length &&
        (firstFailure || routeReport?.status !== 'passed')
      "
      class="review-counts"
    >
      <ListChecks aria-hidden="true" :size="15" />
      <span class="verdicts-text">{{ verdicts }}</span>
      <button v-if="firstFailure" @click="focusCheck(firstFailure)">
        {{ firstFailure.status === 'failed' ? '定位首个失败' : '定位缺失证据' }} · {{ firstFailure.step.stepId }}
      </button>
      <span v-if="firstFailure" class="issue-inline" :title="issueSummary(c, firstFailure, checksByStep)">{{
        issueSummary(c, firstFailure, checksByStep)
      }}</span>
    </div>

    <template v-if="role !== 'test-author'">
      <div class="workspace-split" :class="{ 'single-pane': !hasCase }">
        <div class="primary-pane">
          <div class="inbox-filters" role="group" aria-label="定位实际投递">
            <strong class="inbox-title">{{ actor(c, role) }} 的收件记录</strong>
            <select
              v-model="inboxStep"
              aria-label="收件步骤"
              data-help="只列出这名角色有收件记录的步骤。选择后可按来源核对。"
            >
              <option value="">全部步骤</option>
              <option v-for="[key, at] in sentSteps" :key="key" :value="key">
                {{ at.stepId }} · {{ at.branch === 'main' ? '主线' : at.branch }}
              </option>
            </select>
            <select
              v-model="inboxSource"
              aria-label="收件来源"
              data-help="查看本次筛选内的实际请求、观察、消息或工具结果。没有请求时无法判断某条线索是否进入了请求。"
            >
              <option value="">全部来源 · {{ inScope.length }}</option>
              <option v-for="(label, source) in sources" :key="source" :value="source">
                {{ label }} · {{ bySource.get(source) ?? 0 }}
              </option>
            </select>
            <button
              type="button"
              class="keep-filters"
              aria-label="跨角色保留筛选"
              :aria-pressed="keepFilters"
              @click="keepFilters = !keepFilters"
              data-help="切换角色时保留收件来源，并尽量定位到同一步。原文关键词会清空。"
            >
              {{ keepFilters ? '✓ ' : '' }}保留筛选
            </button>
            <input
              class="inbox-needle"
              placeholder="筛选或断言原文片段…"
              aria-label="收件断言片段"
              data-help="高亮定位每段首处匹配。收件断言只核对字符串内容；请求断言还核对消息原文、观察、工具与响应定义。复制 JSON 请用「消息原文」。"
              v-model="needle"
            />
            <span class="inbox-stat" role="status"
              >{{ inbox.length }} 条 · 请求 {{ bySource.get('request') ?? 0 }}</span
            >
          </div>
          <div ref="inboxPanel" class="reader inbox-reader">
            <p v-if="lostStep" role="status" class="inline-notice">
              当前角色在原步骤没有收件记录，已显示全部收件步骤。
            </p>
            <p v-if="!inbox.length && inboxSource === 'request'" class="empty-msg">
              当前范围内没有记录到模型请求，无法据此断言角色收到了线索或没有收到线索。
            </p>
            <p v-else-if="!inbox.length" class="empty-msg">暂无送达证据，无法据此判定角色不知道。</p>
            <article
              v-for="({ d, details, actions }, i) in inbox"
              :key="role + '/' + inboxStep + '/' + inboxSource + '/' + i"
              :data-source="d.source"
              :data-step="keyOf(d.step)"
              :data-seq="d.asOfWorldSeq"
              class="inbox-card"
            >
              <div class="inbox-card-head">
                <h4>{{ d.step.stepId }} · {{ sources[d.source] }} · #{{ d.asOfWorldSeq }}</h4>
                <span v-if="d.at" class="muted-meta">{{ point(d.at) }}</span>
                <div
                  class="rail card-marks"
                  v-if="allowMark && d.evidence.availability === 'captured' && disambiguate(d)"
                >
                  <button
                    :disabled="!needle.trim()"
                    data-help="断言此条收件或请求包含上方输入的片段。"
                    @click="received(d, true)"
                  >
                    断言包含
                  </button>
                  <button
                    :disabled="!needle.trim()"
                    data-help="断言此条收件或请求不包含上方输入的片段。"
                    @click="received(d, false)"
                  >
                    断言不包含
                  </button>
                </div>
              </div>
              <div v-if="actions?.length" class="sent-actions" role="group" aria-label="当时的可选操作">
                <b>当时的可选操作</b><span v-for="(text, j) in actions" :key="j">{{ text }}</span>
              </div>
              <FrameRequestBody v-if="d.source === 'request'" :evidence="d.evidence" :needle="needle" />
              <FrameExcerpt
                v-else
                :text="display(d.evidence)"
                :needle="d.evidence.availability === 'captured' ? needle : ''"
              />
              <details v-if="details" :open="!!needle.trim() && details.includes(needle.trim())">
                <summary>实际工具参数与反思输入</summary>
                <FrameExcerpt :text="details" :needle="needle" />
              </details>
            </article>
          </div>
          <div v-if="$slots.dock" class="dock-slot">
            <slot name="dock" />
          </div>
        </div>
        <aside v-if="hasCase" class="inspector-pane" aria-label="用例检查器">
          <div class="inspector-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="true" class="tab-btn active">
              用例
              <i v-if="caseWarning" class="dot warn" aria-label="绑定待核对"></i>
              <i v-else-if="caseDirty" class="dot dirty" aria-label="未保存"></i>
            </button>
          </div>
          <div class="reader inspector-body">
            <slot name="case" />
          </div>
        </aside>
      </div>
    </template>

    <template v-else>
      <div class="workspace-split" :class="{ 'single-pane': !trace && !hasCase }">
        <div class="primary-pane">
          <div v-if="trace?.fromSnapshot" class="snapshot">
            快照 {{ trace.fromSnapshot.id }} · 起点事件 #{{ trace.base.headSeq }}
          </div>
          <div class="tree-stage">
            <template v-if="trace">
              <FrameHistory
                v-if="rows.length"
                ref="history"
                :records="book.records"
                :key="trace.runId"
                :active="active"
                :live="live"
                :pinned="pinned || edge !== 'all'"
                :rows="rows"
                :c="c"
                :activity-names="names"
                @seek="entry => seek(entry)"
                @hold="hold"
                @latest="latest"
              >
                <template #filters>
                  <select
                    v-if="steps.length"
                    class="step-select"
                    aria-label="回看步骤"
                    :value="step ? keyOf(step) : ''"
                    data-help="跳到该步并限制在本步回看，不改变实例。"
                    @change="goTo(textValue($event))"
                  >
                    <option value="" disabled>回看步骤</option>
                    <option v-for="(at, i) in steps" :key="keyOf(at)" :value="keyOf(at)">
                      {{ i + 1 }} · {{ at.stepId }}{{ at.branch === 'main' ? '' : ' · ' + at.branch }}
                    </option>
                  </select>
                  <div class="kind-chips" role="group" aria-label="回看粒度">
                    <button
                      v-for="item in kindFilters"
                      :key="item.id"
                      type="button"
                      class="chip-btn"
                      :aria-pressed="edge === item.id"
                      :data-help="item.help"
                      @click="edge = item.id"
                    >
                      {{ item.label }}
                    </button>
                  </div>
                  <button
                    v-if="steps.length > 1"
                    type="button"
                    class="chip-btn step-scope"
                    :aria-pressed="!!withinStep"
                    :disabled="!step"
                    @click="toggleStep"
                    data-help="仅显示当前步骤内的记录，再按一次解除。"
                  >
                    仅看本步
                  </button>
                  <button
                    v-if="withinStep && rows.length"
                    type="button"
                    class="chip-btn"
                    :disabled="active === rows.length - 1"
                    @click="seek(rows.at(-1))"
                    data-help="跳到本步最后一条匹配记录。"
                  >
                    本步末条
                  </button>
                  <div class="nav-arrows">
                    <button
                      type="button"
                      class="icon-btn"
                      :disabled="active <= 0"
                      aria-label="上一条记录"
                      data-help="上一条匹配记录（不倒退运行）。"
                      @click="seek(rows[active - 1])"
                    >
                      <ChevronLeft aria-hidden="true" :size="14" />
                    </button>
                    <button
                      type="button"
                      class="icon-btn"
                      :disabled="active >= rows.length - 1"
                      aria-label="下一条记录"
                      data-help="下一条匹配记录（不推进运行）。"
                      @click="seek(rows[active + 1])"
                    >
                      <ChevronRight aria-hidden="true" :size="14" />
                    </button>
                  </div>
                </template>
              </FrameHistory>
              <div v-else class="empty-filter">
                <div class="empty-filter-bar">
                  <select
                    v-if="steps.length"
                    class="step-select"
                    aria-label="回看步骤"
                    :value="step ? keyOf(step) : ''"
                    @change="goTo(textValue($event))"
                  >
                    <option value="" disabled>回看步骤</option>
                    <option v-for="(at, i) in steps" :key="keyOf(at)" :value="keyOf(at)">
                      {{ i + 1 }} · {{ at.stepId }}{{ at.branch === 'main' ? '' : ' · ' + at.branch }}
                    </option>
                  </select>
                  <div class="kind-chips" role="group" aria-label="回看粒度">
                    <button
                      v-for="item in kindFilters"
                      :key="item.id"
                      type="button"
                      class="chip-btn"
                      :aria-pressed="edge === item.id"
                      @click="edge = item.id"
                    >
                      {{ item.label }}
                    </button>
                  </div>
                </div>
                <div class="empty-state-box">
                  <p>{{ withinStep ? '本步没有匹配当前筛选的记录。' : '当前还没有执行记录。' }}</p>
                  <button v-if="trace.entries.length" type="button" aria-label="回到最新记录" @click="latest">
                    清除筛选并跟随
                  </button>
                </div>
              </div>
            </template>
            <div v-else class="empty-stage">
              <slot name="empty">
                <p class="empty-msg">创建录制实例或打开已有用例，选择回放。世界帧按事务边界记录。</p>
              </slot>
            </div>
          </div>
          <div v-if="$slots.dock" class="dock-slot">
            <slot name="dock" />
          </div>
        </div>

        <aside v-if="trace || hasCase" class="inspector-pane" aria-label="检查器">
          <div class="inspector-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class="tab-btn"
              :class="{ active: activeTab === 'detail' }"
              :aria-selected="activeTab === 'detail'"
              @click="activeTab = 'detail'"
            >
              详情
            </button>
            <button
              v-if="hasKnowledgeTab"
              type="button"
              role="tab"
              class="tab-btn"
              :class="{ active: activeTab === 'knowledge' }"
              :aria-selected="activeTab === 'knowledge'"
              data-help="核对本步普通角色请求中知识条目的实际投递并加入断言。"
              @click="activeTab = 'knowledge'"
            >
              知识投递
            </button>
            <button
              v-if="hasChecksTab"
              type="button"
              role="tab"
              class="tab-btn"
              :class="{ active: activeTab === 'checks' }"
              :aria-selected="activeTab === 'checks'"
              data-help="查看整条路径的全部断言结果与轨迹诊断。"
              @click="activeTab = 'checks'"
            >
              断言
              <span
                class="tab-badge"
                :class="failedCount ? 'bad' : missingCount || diagnostics.length ? 'warn' : 'ok'"
                >{{ failedCount ? failedCount + ' 失败' : checksByStep.length || diagnostics.length }}</span
              >
            </button>
            <button
              v-if="hasCase"
              type="button"
              role="tab"
              class="tab-btn"
              :class="{ active: activeTab === 'case' }"
              :aria-selected="activeTab === 'case'"
              data-help="编辑当前标准用例的步骤、回放路径与断言。"
              @click="activeTab = 'case'"
            >
              用例
              <i v-if="caseWarning" class="dot warn" aria-label="绑定待核对"></i>
              <i v-else-if="caseDirty" class="dot dirty" aria-label="未保存"></i>
            </button>
          </div>

          <div ref="readerPanel" class="reader inspector-body" tabindex="0" aria-label="记录详情" @click="revealDetail">
            <div v-show="activeTab === 'detail'" class="tab-panel">
              <template v-if="selected">
                <div class="lead">
                  <div class="lead-meta">
                    <span class="record-id">
                      #{{ selected.index }}
                      <template v-if="step"
                        >· {{ step.stepId }} · {{ step.branch === 'main' ? '主线' : step.branch }}</template
                      >
                    </span>
                    <div class="lead-tools">
                      <button
                        v-if="allowMark && boundary && step"
                        type="button"
                        class="mini-btn"
                        data-help="回放必须到达此位置；验证具体结果仍需添加断言。"
                        @click="emit('mark', { step, stop: boundary })"
                      >
                        必达停点
                      </button>
                      <button
                        v-if="allowMark && step"
                        type="button"
                        class="mini-btn"
                        :class="{ 'sync-hint': editingStep && !sameStep(editingStep, step) }"
                        :data-help="
                          editingStep && !sameStep(editingStep, step)
                            ? '当前用例正在编辑 ' +
                              editingStep.stepId +
                              '，点击切到此证据对应的步骤 ' +
                              step.stepId +
                              '。'
                            : '在用例面板定位到当前证据对应的步骤。'
                        "
                        @click="emit('inspect', step)"
                      >
                        对应步骤
                      </button>
                    </div>
                  </div>
                  <h3>{{ rowTitle(selected, c) }}</h3>
                  <div
                    v-if="row?.links.length || (selected.kind === 'decision' && (row?.before || row?.after))"
                    class="related"
                  >
                    <template v-if="row?.links.length">
                      <button
                        v-for="link in row.links"
                        :key="link.entry.index + '-' + link.call.index"
                        class="mini-btn"
                        @click="showVisit(link.entry)"
                        data-help="这次工具调用明确引用了该帧，点击回看工具结果和回填次序。"
                      >
                        #{{ link.entry.index }} {{ actor(c, link.entry.at.actorId) }} ·
                        {{ toolName(link.call.name) }} #{{ link.call.index }} ↗
                      </button>
                    </template>
                    <template v-if="selected.kind === 'decision'">
                      <button
                        v-if="submitted && row?.before"
                        class="mini-btn"
                        @click="showVisit(row.before)"
                        data-help="查看本次决策前角色实际收到的请求和候选。"
                      >
                        决策前 #{{ row.before.index }}
                      </button>
                      <button
                        v-if="!submitted && row?.after"
                        class="mini-btn"
                        @click="showVisit(row.after)"
                        data-help="跳到这次决策结束时的回复和工具结果。"
                      >
                        决策后 #{{ row.after.index }}
                      </button>
                    </template>
                  </div>
                </div>

                <FrameCheckLinks
                  v-if="row?.checks.length"
                  :key="row.entry.index"
                  :row="row"
                  :c="c"
                  :activity-names="names"
                  :titles="titles"
                  :evidence="book.evidence"
                  @seek="showVisit"
                />

                <p v-if="diagnostic" role="alert">{{ describe(diagnostic) }}</p>

                <!-- 世界帧（commit）子分页 -->
                <template v-if="frame">
                  <div class="commit-strip">
                    <strong v-if="boundary?.unit === 'frame'">本步第 {{ boundary.ordinal }} 帧 · </strong>
                    事件 #{{ frame.baseHeadSeq + 1 }}–{{ frame.headSeq }}
                    <span v-if="frame.logicalTimeBefore !== undefined && frame.logicalTimeAfter !== undefined">
                      · T {{ frame.logicalTimeBefore }} → {{ frame.logicalTimeAfter }}
                    </span>
                  </div>
                  <div class="sub-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="frameSub === 'changes'"
                      @click="frameSub = 'changes'"
                    >
                      变更与裁定 ({{ frame.changes.length + resolutions.length }})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="frameSub === 'events'"
                      @click="frameSub = 'events'"
                    >
                      事件流 ({{ frame.events.length }})
                    </button>
                    <button
                      v-if="menus"
                      type="button"
                      role="tab"
                      :aria-selected="frameSub === 'menus'"
                      @click="frameSub = 'menus'"
                    >
                      玩家菜单
                    </button>
                  </div>

                  <div v-show="frameSub === 'changes'" class="sub-panel">
                    <div v-if="resolutions.length" class="section-block">
                      <div class="kv-row" v-for="r in resolutions" :key="r.eventSeq">
                        <span class="kv-main">
                          <b>{{ verdict(r) }}</b>
                          <code v-if="r.code">{{ r.code }}</code>
                        </span>
                        <button v-if="allowMark" class="ghost-mark" @click="rule(r)">+ 断言</button>
                      </div>
                    </div>
                    <p class="activity-note" v-for="(line, j) in activities" :key="'phase-' + j">{{ line }}</p>
                    <p class="event-text" v-for="(line, i) in recorded" :key="i">
                      <MessagesSquare aria-hidden="true" :size="13" /> {{ line }}
                    </p>
                    <div class="section-block">
                      <h4 class="sub-heading">
                        {{ frame.changes.length ? '状态变化' : '状态字段' }} · {{ frame.changes.length }}
                      </h4>
                      <div class="kv-row" v-for="(v, i) in frame.changes" :key="i">
                        <span class="kv-main">
                          <span class="kv-key">{{ stateName(c, v.ref, names) }}</span>
                          <span class="kv-val">{{ brief(v.before) }} → {{ brief(v.after) }}</span>
                        </span>
                        <button
                          v-if="allowMark && v.after.availability === 'captured' && boundary"
                          class="ghost-mark"
                          data-help="断言此世界帧时刻的该状态真值。"
                          @click="add({ kind: 'state', ref: v.ref, at: boundary, as: 'truth', equals: v.after.value })"
                        >
                          + 断言
                        </button>
                      </div>
                      <div
                        class="kv-row"
                        role="note"
                        v-for="{ route, check, event } in frameRoutes"
                        :key="'route-' + event.seq"
                        :aria-label="route.title"
                      >
                        <span class="kv-main"
                          ><b>{{ route.text }}</b></span
                        >
                        <button v-if="allowMark && check" type="button" class="ghost-mark" @click="add(check)">
                          {{ route.action }}
                        </button>
                      </div>
                      <div
                        class="kv-row"
                        v-for="event in frame.events.filter(e => policy(e))"
                        :key="'policy-' + event.seq"
                      >
                        <span class="kv-main"
                          ><b
                            >{{ event.actorId ? actor(c, event.actorId) : '角色' }} · {{ policy(event)?.label }}</b
                          ></span
                        >
                        <button v-if="allowMark && boundary" class="ghost-mark" @click="policyCheck(event)">
                          + 断言
                        </button>
                      </div>
                    </div>
                    <div v-if="relatedTrees.length" role="group" aria-label="本步相关行为树记录" class="related-trees">
                      <h4
                        class="sub-heading"
                        tabindex="0"
                        data-help-label="本步相关行为树记录"
                        data-help="列出本步同一角色的记录，实际因果需结合提交内容核对。"
                      >
                        相关行为树
                      </h4>
                      <button
                        v-for="visit in relatedTrees"
                        type="button"
                        :key="visit.index"
                        class="row"
                        @click="showVisit(visit)"
                      >
                        {{ rowTitle(visit, c) }}
                      </button>
                    </div>
                  </div>

                  <div v-show="frameSub === 'events'" class="sub-panel">
                    <p v-if="ancestorChanges.length" class="event-text" role="note">
                      {{
                        ancestorHistory?.baseline === 'snapshot' ? '快照起点及' : '轨迹起点的'
                      }}对象位置不在事件流中；这里只按已返回的创建与移动事件还原，祖先未记录表示当前无法核实完整链。
                    </p>
                    <details v-if="ancestorChanges.length" class="event-fold" open>
                      <summary>对象祖先链历史 · {{ ancestorChanges.length }}</summary>
                      <div v-for="change in ancestorChanges" :key="change.entityId" class="lineage-change">
                        <strong>{{ change.label }}</strong>
                        <p>
                          {{
                            change.before
                              ? ancestorChainText(change.before)
                              : change.kind === 'created'
                                ? '对象新建'
                                : '轨迹起点未记录'
                          }}
                          →
                          {{ change.after ? ancestorChainText(change.after) : '对象已移除' }}
                        </p>
                        <small>依据事件 {{ change.eventSeqs.map(seq => '#' + seq).join('、') }}</small>
                      </div>
                    </details>
                    <details v-for="event in frame.events" :key="event.seq" class="event-fold">
                      <summary>
                        <span class="seq-num">#{{ event.seq }}</span> {{ event.eventType }}
                        <span v-if="event.operation" class="op-tag">{{ event.operation }}</span>
                        <span v-if="observedBy(c, event)" class="obs-tag">观察 {{ observedBy(c, event) }}</span>
                      </summary>
                      <pre>{{ display(event.detail) }}</pre>
                      <div class="rail event-actions">
                        <button
                          v-if="receipts.has(event.seq)"
                          type="button"
                          data-help="核对本步截至本帧该角色的实际观察是否包含此原文。验证知识投递需另查模型请求。"
                          @click="add(receipts.get(event.seq)!)"
                        >
                          断言该角色已收到原文
                        </button>
                        <button
                          v-if="allowMark && boundary"
                          @click="
                            add({
                              kind: 'event',
                              at: boundary,
                              type: event.eventType,
                              count: frame.events.filter(row => row.eventType === event.eventType).length,
                            })
                          "
                        >
                          断言本帧事件数
                        </button>
                      </div>
                    </details>
                    <details class="event-fold">
                      <summary>事务凭据</summary>
                      <pre>{{
                        pretty({ transactionId: frame.transactionId, roundId: frame.roundId, headHash: frame.headHash })
                      }}</pre>
                    </details>
                  </div>

                  <div v-if="menus" v-show="frameSub === 'menus'" class="sub-panel">
                    <details open class="projected-menus" aria-label="这次提交前后的玩家菜单">
                      <summary
                        data-help="只读，按世界序号展示玩家实际收到的全部可选操作（含移动和暂停），选中哪一项请核对本帧裁定。"
                      >
                        玩家菜单
                        <span v-for="m in menus" :key="m.label">
                          · {{ m.label }} {{ m.actions ? m.actions.length + ' 项' : '无记录' }}</span
                        >
                      </summary>
                      <div class="menu-pair">
                        <section v-for="m in menus" :key="m.label" :aria-label="m.label + '玩家菜单'">
                          <strong>{{ m.label }} · #{{ m.seq }}</strong>
                          <ol v-if="m.actions?.length">
                            <li v-for="(text, j) in m.actions" :key="j">{{ text }}</li>
                          </ol>
                          <span v-else class="muted-meta">{{
                            m.actions ? '当时没有可选操作' : '没有对应的玩家菜单记录'
                          }}</span>
                        </section>
                      </div>
                    </details>
                  </div>
                </template>

                <!-- 角色决策（decision）子分页 -->
                <template v-else-if="windowData">
                  <div class="decision-meta">
                    {{ point(windowData.prepared.at) }} · 事件 #{{ windowData.prepared.asOfWorldSeq }} ·
                    {{ windowData.prepared.protocol }}
                  </div>
                  <div class="sub-tabs" role="tablist">
                    <button
                      v-if="submitted"
                      type="button"
                      role="tab"
                      :aria-selected="decisionSub === 'receipt'"
                      @click="decisionSub = 'receipt'"
                    >
                      回复与回执 ({{ windowData.calls.length }})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="decisionSub === 'context'"
                      @click="decisionSub = 'context'"
                    >
                      请求上下文
                    </button>
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="decisionSub === 'tools'"
                      @click="decisionSub = 'tools'"
                    >
                      候选与工具 ({{ windowData.prepared.candidates.length + windowData.prepared.tools.length }})
                    </button>
                  </div>

                  <section
                    v-if="submitted"
                    v-show="decisionSub === 'receipt'"
                    class="receipt sub-panel"
                    aria-label="本次决策回执"
                  >
                    <p v-if="!windowData.calls.length" class="muted-meta">
                      无工具调用 · {{ decisionStatus[windowData.status] }}（{{ windowData.status }}）
                    </p>
                    <article v-for="call in windowData.calls" :key="call.index" class="call-card">
                      <div class="call-top">
                        <strong>#{{ call.index }} {{ toolName(call.name) }}</strong>
                        <span class="call-badge" :data-status="call.status"
                          >{{ callStatus[call.status] }}（{{ call.status }}）</span
                        >
                      </div>
                      <div class="call-sub">
                        <span v-if="call.reason">{{ call.reason }} · </span>
                        {{ call.frames.length ? '关联帧 ' + call.frames.join('、') : '无关联帧' }} · 回填
                        {{ call.returnedOrder ?? '未回填' }}
                      </div>
                      <p
                        v-if="
                          call.status === 'cancelled' &&
                          call.returnedOrder === undefined &&
                          call.reason !== 'response_format_error'
                        "
                        class="warn-inline"
                      >
                        未收到完整回执，已生效变化请核对世界帧。
                      </p>
                      <div class="rail call-ops">
                        <button
                          v-for="at in call.frames"
                          :key="at"
                          class="mini-btn"
                          @click="reveal(at)"
                          data-help="只回看此调用关联的真实提交。"
                        >
                          世界帧 {{ at }}
                        </button>
                        <button
                          v-if="allowMark && call.status !== 'pending'"
                          class="ghost-mark"
                          @click="
                            add({
                              kind: 'call',
                              subject: { at: windowData.prepared.at, call: call.index },
                              status: call.status,
                            })
                          "
                        >
                          + 断言回执
                        </button>
                      </div>
                      <details>
                        <summary>回执原文</summary>
                        <pre>{{ display(call.result) }}</pre>
                      </details>
                    </article>
                    <details>
                      <summary>桩回复原文</summary>
                      <pre>{{ display(windowData.reply) }}</pre>
                    </details>
                  </section>

                  <div v-show="decisionSub === 'context'" class="sub-panel">
                    <FrameRequestBody :evidence="windowData.prepared.context" />
                  </div>

                  <div v-show="decisionSub === 'tools'" class="sub-panel">
                    <template v-if="windowData.prepared.candidates.length">
                      <h4
                        class="sub-heading"
                        tabindex="0"
                        data-help-label="决策前可选行动"
                        data-help="这些是决策前角色可见的候选，实际执行结果请看回复与回执和世界帧。"
                      >
                        可选行动 · {{ windowData.prepared.candidates.length }}
                      </h4>
                      <div
                        class="kv-row"
                        v-for="candidate in windowData.prepared.candidates"
                        :key="pretty(candidate.selector)"
                      >
                        <span>{{ decisionCandidateLabel(candidate) }}</span>
                      </div>
                    </template>
                    <div class="muted-meta tools-line">
                      工具：{{ windowData.prepared.tools.map(t => t.name).join('、') || '无' }}
                    </div>
                    <details>
                      <summary>工具参数与候选原文</summary>
                      <pre>{{
                        pretty({ tools: windowData.prepared.tools, candidates: windowData.prepared.candidates })
                      }}</pre>
                    </details>
                  </div>
                </template>

                <!-- 行为树（tree） -->
                <div v-else-if="selected.kind === 'tree'" class="tree-detail">
                  <div class="tree-meta-row">
                    <span
                      class="code-ref"
                      tabindex="0"
                      data-help-label="行为树分支索引"
                      :data-help="
                        (selected.outcome === 'abstain' || selected.outcome === 'model'
                          ? '后备前的分支数。'
                          : '原文序号从 0 开始。') +
                        '行为树采用角色本次可见的候选，实际变化请核对世界帧。' +
                        (selected.outcome === 'accepted' || selected.outcome === 'rejected'
                          ? ' 树已选择本次动作，持续命中会占用决策机会，未发起请求时无法验证知识投递。'
                          : '')
                      "
                      >branch={{ selected.branch }} · {{ selected.outcome }}</span
                    >
                    <span class="tree-reason">{{ selected.reason }}</span>
                  </div>
                  <div
                    v-if="repeatedVisits"
                    class="repeat-alert"
                    tabindex="0"
                    data-help-label="重复行为树记录"
                    data-help="事件点名唤醒和状态变化可以分别触发行动。轨迹未标明每次机会的来源。请逐次查看裁定，重复写入同一个值时可能看不到新的状态变化。"
                  >
                    本步这名角色的同一分支和结果共记录 {{ repeatedVisits }} 次。
                  </div>
                  <div class="rail">
                    <button
                      v-if="allowMark"
                      data-help="记录本步角色、分支、结果和总次数；查世界变化请另加状态或事件断言。"
                      @click="add(treeCheck(selected, visits))"
                    >
                      加入本步行为树断言
                    </button>
                    <span
                      v-else
                      class="muted-meta"
                      data-help-label="行为树断言"
                      data-help="回合结束后从实测生成用例，即可录下该角色、分支和结果。"
                      >生成用例后可添加断言</span
                    >
                  </div>
                </div>

                <!-- 回合边界（round） -->
                <div v-else-if="selected.kind === 'round'" class="round-detail">
                  <div class="round-top">
                    <span class="muted-meta">世界事件 #{{ selected.headSeq }}</span>
                    <button
                      v-if="selected.edge === 'drained' && allowMark"
                      class="mini-btn"
                      @click="add({ kind: 'frames', count: ordered.length })"
                    >
                      断言本步共 {{ ordered.length }} 帧
                    </button>
                  </div>
                  <template v-if="selected.edge === 'drained'">
                    <div v-if="visits.length" class="section-block">
                      <h4
                        class="sub-heading"
                        tabindex="0"
                        data-help-label="本步角色行为树"
                        data-help="点选记录查看分支原因或添加断言，实际变化请核对世界帧。"
                      >
                        本步行为树 · {{ visits.length }}
                      </h4>
                      <button class="row" v-for="visit in visits" :key="visit.index" @click="showVisit(visit)">
                        {{ rowTitle(visit, c) }}
                      </button>
                    </div>
                    <div class="section-block">
                      <h4 class="sub-heading">本步世界帧 · {{ ordered.length }}</h4>
                      <button class="row frame-jump" v-for="f in ordered" :key="f.frame" @click="reveal(f.frame)">
                        <span class="fj-head"
                          ><b>世界帧 {{ f.frame }}</b> · {{ f.events.length }} 事件 · {{ f.changes.length }}
                          {{ f.changes.length ? '变化' : '字段' }}</span
                        >
                        <span class="highlight" v-for="(description, i) in highlights.get(f.frame)" :key="i">{{
                          description
                        }}</span>
                      </button>
                      <p v-if="!ordered.length" class="muted-meta">本步未提交新帧。</p>
                    </div>
                  </template>
                </div>

                <pre v-else>{{ pretty(selected) }}</pre>

                <div v-if="checks.length" class="section-block">
                  <h4 class="sub-heading">本步其他断言 · {{ checks.length }}</h4>
                  <details v-for="(check, i) in checks" :key="i" :open="check.status === 'failed'" class="event-fold">
                    <summary :data-outcome="check.status">
                      {{ outcomes[check.status] }} · {{ titles[check.kind] ?? check.kind }} ·
                      {{ subject(check) || check.pointer }}
                    </summary>
                    <div v-if="comparison(check)" class="muted-meta">{{ comparison(check) }}</div>
                    <div class="diff-mini">
                      <span>期望</span>
                      <pre>{{ display(check.expected) }}</pre>
                      <span>实际</span>
                      <pre>{{ display(check.actual) }}</pre>
                    </div>
                  </details>
                </div>
              </template>
              <p v-else class="empty-msg">
                {{
                  trace?.entries.length ? '该筛选下暂无记录，请切换筛选条件。' : '选择左侧执行树中的记录以查看详情。'
                }}
              </p>
            </div>

            <div v-if="hasKnowledgeTab && trace && step" v-show="activeTab === 'knowledge'" class="tab-panel">
              <FrameKnowledge
                :key="JSON.stringify([trace.runId, trace.route])"
                expanded
                :step="step"
                :c="c"
                :decisions="trace.decisions"
                :deliveries="trace.deliveries"
                :entries="visits"
                :checks="checksByStep"
                @visit="showVisit"
                :allow-mark="allowMark"
                @mark="items => emit('mark', items)"
              />
            </div>

            <div v-if="hasChecksTab" v-show="activeTab === 'checks'" class="tab-panel">
              <div v-if="diagnostics.length" class="section-block">
                <h4 class="sub-heading">轨迹诊断 · {{ diagnostics.length }}</h4>
                <p v-for="(d, i) in diagnostics" :key="i" role="alert">{{ describe(d) }}</p>
              </div>
              <div v-if="checksByStep.length" class="section-block">
                <h4 class="sub-heading">
                  {{ report && report.routes.length > 1 ? '本路径断言' : '全部断言' }} · {{ checksByStep.length }}
                </h4>
                <button
                  v-for="(check, i) in checksByStep"
                  :key="i"
                  class="row check-row"
                  :data-outcome="check.status"
                  @click="focusCheck(check)"
                >
                  <span class="cr-head">
                    <b>{{ outcomes[check.status] }}</b> · {{ check.step.stepId }} ·
                    {{ titles[check.kind] ?? check.kind }} {{ subject(check) }}
                  </span>
                  <span v-if="comparison(check)" class="cr-sub">{{ comparison(check) }}</span>
                </button>
              </div>
            </div>

            <div v-if="hasCase" v-show="activeTab === 'case'" class="tab-panel">
              <slot name="case" />
            </div>
          </div>
        </aside>
      </div>
    </template>
  </div>
</template>
<style scoped>
.timeline {
  height: 100%;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}
.attribution {
  font-size: 12px;
  color: var(--work-muted, #a9b6c5);
  padding: 3px 10px;
  background: #1e242c;
  border-bottom: 1px solid #303945;
  flex: none;
}
.attribution > div {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attribution.outdated {
  background: #44351c;
  color: #ffe3ab;
  border-left: 1px solid #e4b151;
}
.version-note {
  margin: 0 !important;
  padding: 4px 10px;
  font-size: 12px;
  border-bottom: 1px solid #333d4a;
  flex: none;
}
.rail.route-bar {
  min-width: 0;
  justify-content: flex-start;
  padding: 5px 10px;
  margin: 0;
  background: #1f252e;
  border-bottom: 1px solid #323b47;
  flex: none;
}
.route-bar select {
  flex: 0 1 180px;
  width: auto !important;
}
.route-bar .eye {
  color: #96c5d8;
  flex: none;
}
.trace-stat {
  font-size: 12px;
  color: #9db0c4;
}
.route-bar .outcome {
  margin-left: auto;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 4px;
  background: #1d3630;
  color: #9ae8c8;
}
.route-bar .outcome[data-outcome='running'] {
  background: #23394e;
  color: #b8daff;
}
.route-bar .outcome[data-outcome='failed'] {
  background: #462d2b;
  color: #ffb8b2;
}
.route-bar .outcome[data-outcome='insufficient'],
.route-bar .outcome[data-outcome='previous'] {
  background: #3a3125;
  color: #f4d492;
}
.unused {
  flex: none;
  padding: 5px 10px;
  background: #352d22;
  color: #f3d28e;
  border-bottom: 1px solid #59472e;
  font-size: 12px;
}
.unused-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 10px;
}
.unused-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.unused button:not(.port) {
  padding: 1px 6px !important;
  min-height: 22px !important;
  font-size: 12px !important;
}
.review-counts {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  padding: 5px 10px;
  font-size: 12px;
  background: #342529;
  border-bottom: 1px solid #633d42;
  color: #f6ccd0;
}
.review-counts button:not(.port) {
  padding: 2px 8px !important;
  min-height: 24px !important;
  font-size: 12px !important;
  color: #ffdfdc !important;
  border-color: #a96c68 !important;
  background: #5b363b !important;
}
.issue-inline {
  color: #e4b6b8;
  flex: 1 1 200px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 左宽右窄主从双栏 */
.workspace-split {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(340px, 34%, 420px);
  gap: 1px;
  background: #343d48;
}
.workspace-split.single-pane {
  grid-template-columns: minmax(0, 1fr);
}
.primary-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #181d24;
}
.tree-stage {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.dock-slot {
  flex: none;
  border-top: 1px solid #3c4654;
  background: #202630;
  min-width: 0;
}
.inspector-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #212730;
}
.inspector-tabs {
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 2px;
  padding: 0 8px;
  height: 36px;
  background: #1c2129;
  border-bottom: 1px solid #343d48;
}
.tab-btn:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0 !important;
  border-bottom: 2px solid transparent !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: #9baac0 !important;
  font-size: 12px !important;
  font-weight: 500;
  padding: 0 9px !important;
  min-height: 36px !important;
  cursor: pointer;
}
.tab-btn:not(.port):hover {
  color: #dce7f5 !important;
}
.tab-btn.active:not(.port) {
  color: #eef4ff !important;
  border-bottom-color: #6cb0f5 !important;
}
.tab-badge {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 999px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.tab-badge.ok {
  background: #1d3c34;
  color: #8ce0bf;
}
.tab-badge.bad {
  background: #532c31;
  color: #ffa8a5;
}
.tab-badge.warn {
  background: #463822;
  color: #f6ce88;
}
.dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.dot.dirty {
  background: #f3c877;
}
.dot.warn {
  background: #f88f8c;
}
.reader {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overflow-anchor: none;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 10px 12px 16px;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.5;
}
.reader:focus-visible {
  outline: 2px solid #71b5f8;
  outline-offset: -2px;
}
.tab-panel {
  min-width: 0;
}
/* 执行树顶部筛选条 */
.step-select {
  flex: 0 1 155px;
  width: auto !important;
  min-height: 24px !important;
  padding: 2px 5px !important;
  font-size: 12px;
}
.kind-chips {
  display: inline-flex;
  align-items: center;
  background: #161b22;
  border: 1px solid #323c48;
  border-radius: 5px;
  padding: 1px;
  gap: 1px;
}
.chip-btn:not(.port) {
  border: 0 !important;
  background: transparent !important;
  color: #9fb0c3 !important;
  font-size: 12px !important;
  min-height: 22px !important;
  padding: 1px 7px !important;
  border-radius: 4px !important;
}
.chip-btn:not(.port):hover {
  color: #e4edf8 !important;
  background: #27313d !important;
}
.chip-btn[aria-pressed='true']:not(.port) {
  background: #274460 !important;
  color: #dceeff !important;
}
.step-scope:not(.port) {
  border: 1px solid #36414f !important;
}
.step-scope[aria-pressed='true']:not(.port) {
  color: #b4f0d8 !important;
  border-color: #5bb194 !important;
  background: #1d4438 !important;
}
.nav-arrows {
  display: inline-flex;
  gap: 2px;
}
.icon-btn:not(.port) {
  min-width: 24px !important;
  min-height: 24px !important;
  padding: 0 4px !important;
  display: inline-grid;
  place-content: center;
}
.snapshot {
  padding: 3px 10px;
  color: #ecd194;
  background: #3a2f20;
  border-bottom: 1px solid #59472e;
  font-size: 12px;
  flex: none;
}
.empty-filter {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.empty-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: #20262f;
  border-bottom: 1px solid #343d48;
}
.empty-state-box,
.empty-stage {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
  text-align: center;
  gap: 8px;
}
.empty-msg {
  color: var(--work-muted, #98a7b8);
  font-size: 13px;
  margin: 0;
}
/* 详情头部与子分页 */
.lead {
  padding-bottom: 8px;
  border-bottom: 1px solid #343f4d;
  margin-bottom: 8px;
}
.lead-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.record-id {
  font-size: 11px;
  color: #93bce8;
  font-variant-numeric: tabular-nums;
}
.lead-tools {
  display: flex;
  gap: 4px;
  align-items: center;
}
.lead h3 {
  font-size: 15px;
  line-height: 1.4;
  font-weight: 600;
  margin: 4px 0 6px;
  color: #eff4fc;
}
.related {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.mini-btn:not(.port) {
  font-size: 11px !important;
  min-height: 22px !important;
  padding: 1px 7px !important;
  border-radius: 4px !important;
}
.sync-hint:not(.port) {
  border-color: #c59b59 !important;
  color: #f6d598 !important;
}
.commit-strip,
.decision-meta {
  font-size: 12px;
  color: #9fd8c5;
  margin-bottom: 6px;
  font-variant-numeric: tabular-nums;
}
.decision-meta {
  color: #a9c4e2;
}
.sub-tabs {
  display: flex;
  gap: 2px;
  border-bottom: 1px solid #333e4c;
  margin-bottom: 8px;
}
.sub-tabs button:not(.port) {
  border: 0 !important;
  border-bottom: 2px solid transparent !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: #95a7bc !important;
  font-size: 12px !important;
  padding: 4px 8px !important;
  min-height: 26px !important;
}
.sub-tabs button[aria-selected='true']:not(.port) {
  color: #e9f2ff !important;
  border-bottom-color: #71b5f8 !important;
}
.sub-panel {
  min-width: 0;
}
.section-block {
  margin-bottom: 10px;
}
.sub-heading {
  font-size: 12px !important;
  font-weight: 600;
  color: #9bb3cb !important;
  margin: 4px 0 5px !important;
}
.sub-heading[data-help] {
  cursor: help;
}
.kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid #2d3642;
  font-size: 12px;
}
.kv-main {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px 7px;
  min-width: 0;
}
.kv-key {
  color: #b7c8da;
}
.kv-val {
  color: #eef4fc;
  font-weight: 600;
  font-family: var(--work-mono, monospace);
}
.ghost-mark:not(.port) {
  flex: none;
  font-size: 11px !important;
  min-height: 22px !important;
  padding: 1px 6px !important;
  background: transparent !important;
  border-color: #3d4a59 !important;
  color: #9fb7d0 !important;
}
.ghost-mark:not(.port):hover {
  background: #283a4d !important;
  border-color: #679bd0 !important;
  color: #e6f2ff !important;
}
.activity-note {
  padding: 3px 8px;
  border-radius: 4px;
  background: #243846;
  color: #c2e2fc;
  font-size: 12px;
  margin: 4px 0;
}
.reader .event-text {
  border-left: 1px solid #6caea4;
  padding: 4px 8px;
  background: #18262c;
  line-height: 1.55;
  color: #d2ede9;
  white-space: pre-wrap;
  font-size: 13px;
  margin: 5px 0;
}
.event-text svg {
  vertical-align: middle;
  margin-right: 3px;
  color: #85cdc0;
}
.event-fold {
  margin: 4px 0 !important;
  border-top: 1px solid #303945 !important;
  padding: 2px 0 !important;
}
.event-fold > summary {
  font-size: 12px;
  padding: 3px 0;
}
.lineage-change {
  padding: 4px 8px;
  border-top: 1px solid #26313d;
  font-size: 12px;
}
.lineage-change p {
  margin: 3px 0;
  color: #c8d8e8;
  overflow-wrap: anywhere;
}
.lineage-change small {
  color: #8799aa;
}
.seq-num {
  font-family: var(--work-mono, monospace);
  color: #8ab7e8;
}
.op-tag {
  color: #c2d7ec;
}
.obs-tag {
  font-size: 11px;
  color: #93c9ba;
  margin-left: 4px;
}
.event-actions {
  margin-top: 4px;
}
.reader .projected-menus {
  background: #1b2a34;
  border: 1px solid #375566;
  padding: 6px 9px;
  margin: 0;
  border-radius: 6px;
}
.projected-menus summary {
  color: #c9e6ff;
  cursor: pointer;
  font-size: 12px;
}
.menu-pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
  gap: 6px;
  margin-top: 6px;
}
.menu-pair section {
  background: #14222a;
  padding: 5px 8px;
  border-radius: 4px;
}
.menu-pair strong {
  display: block;
  font-size: 12px;
  color: #bde3d8;
}
.menu-pair ol {
  margin: 4px 0 0;
  padding-inline-start: 1.4em;
  font-size: 12px;
  line-height: 1.55;
}
/* 决策回执卡片 */
.call-card {
  border: 1px solid #344459;
  border-radius: 5px;
  background: #1b232e;
  padding: 6px 9px !important;
  margin-bottom: 6px;
}
.call-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.call-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 3px;
  background: #253447;
  color: #b7d5f4;
}
.call-badge[data-status='accepted'] {
  background: #1c3a32;
  color: #8ee0c1;
}
.call-badge[data-status='rejected'],
.call-badge[data-status='invalid'] {
  background: #462a2e;
  color: #ffa9a4;
}
.call-sub {
  font-size: 12px;
  color: #9bb0c6;
  margin: 3px 0 4px;
}
.call-ops {
  margin: 4px 0 2px !important;
}
.warn-inline {
  font-size: 12px;
  color: #f6ce88;
  margin: 3px 0;
}
.tools-line {
  margin: 6px 0;
}
.muted-meta {
  font-size: 12px;
  color: #96a7ba;
}
.code-ref {
  font: 12px/1.5 var(--work-mono, monospace);
  color: #bed3ea;
  background: #1a222d;
  padding: 2px 6px;
  border-radius: 4px;
  cursor: help;
}
.tree-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.tree-reason {
  font-size: 12px;
  color: #cdd8e6;
}
.repeat-alert {
  padding: 5px 8px;
  margin-bottom: 8px;
  border-radius: 4px;
  background: #3d311f;
  color: #fbd490;
  font-size: 12px;
  cursor: help;
}
.round-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.frame-jump {
  padding: 6px 8px !important;
}
.fj-head {
  display: block;
  font-size: 12px;
}
.highlight {
  display: block;
  font-size: 12px;
  color: #b4c8dc;
  margin-top: 2px;
}
.related-trees {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.diff-mini {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 4px 8px;
  align-items: start;
  font-size: 12px;
  margin-top: 4px;
}
.check-row {
  padding: 6px 8px !important;
}
.cr-head {
  display: block;
  font-size: 12px;
}
.cr-sub {
  display: block;
  font-size: 11px;
  color: #a4b5c7;
  margin-top: 2px;
}
/* 角色收件视图 */
.inbox-filters {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding: 6px 10px;
  background: #20262f;
  border-bottom: 1px solid #343d48;
}
.inbox-title {
  font-size: 13px;
  color: #eaf1fb;
  margin-right: 4px;
}
.inbox-filters select {
  flex: 0 1 140px;
  width: auto !important;
  min-height: 26px !important;
  padding: 2px 6px !important;
  font-size: 12px;
}
.inbox-needle {
  flex: 1 1 150px;
  width: auto !important;
  min-height: 26px !important;
  padding: 2px 7px !important;
  font-size: 12px;
}
.keep-filters:not(.port) {
  min-height: 26px !important;
  padding: 2px 8px !important;
  font-size: 12px !important;
}
.keep-filters[aria-pressed='true']:not(.port) {
  color: #b9f0d9 !important;
  border-color: #67bd9f !important;
  background: #21493d !important;
}
.inbox-stat {
  font-size: 12px;
  color: #9cb3c9;
  margin-left: auto;
}
.inbox-card {
  padding: 8px 10px !important;
  margin-bottom: 8px;
  border: 1px solid #313b47;
  border-radius: 6px;
  background: #1d232b;
}
.inbox-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}
.inbox-card-head h4 {
  margin: 0 !important;
  font-size: 13px;
}
.card-marks {
  margin: 0 0 0 auto !important;
}
.sent-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  margin-bottom: 6px;
}
.sent-actions b {
  font-size: 12px;
  color: #b5cadf;
}
.sent-actions span {
  font-size: 12px;
  padding: 2px 7px;
  border-radius: 4px;
  background: #253b49;
  color: #c6e5fe;
}
.inline-notice {
  font-size: 12px;
  color: #e9cf92;
  margin: 0 0 8px;
}
@container (max-width:860px) {
  .workspace-split {
    grid-template-columns: minmax(0, 1fr) minmax(300px, 340px);
  }
}
@container (max-width:680px) {
  .workspace-split {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(260px, 55fr) minmax(240px, 45fr);
  }
}
</style>
