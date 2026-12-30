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
const checkList = ref<HTMLDetailsElement>()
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
  if (checkList.value) checkList.value.open = false
  if (matches.length) showVisit(matches[0]!)
  else focus(check.step)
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
// Keep the native shortcut small on long recordings. The history pager
// and previous/next commands still traverse the whole filtered sequence.
const positions = computed(() => {
  const from = Math.max(0, Math.min(rows.value.length - 192, active.value - 96))
  return rows.value.slice(from, from + 192)
})
function hold() {
  if (selected.value) cursor.value = selected.value.index
}
function seek(row: RunEntry | undefined) {
  if (!row) return
  if (readerPanel.value) readerPanel.value.scrollTop = 0
  cursor.value = row.index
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
  seek(target)
}
function toggleStep() {
  const current = selected.value
  withinStep.value = withinStep.value ? undefined : step.value
  seek(current ?? rows.value.at(-1))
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
defineExpose({ focus, showVisit, land, readerPanel })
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
      v-if="evaluation && role === 'test-author'"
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
      此记录来自旧版作品或未核对版本。仅按录制时的标识查看，不用目前的知识库判断投递。
    </p>
    <div class="rail route-bar">
      <ScanEye aria-hidden="true" :size="16" class="eye" />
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
        <span>{{ trace.frames.length }} 帧 · {{ trace.decisions.length }} 次角色请求</span>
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
      <b>有 {{ unused.length }} 条桩回复未使用</b> · 回看对应步骤，核对角色实际收到的请求次数和窗口。
      <div v-for="({ step: atStep, at }, i) in unused" :key="i">
        <button
          type="button"
          :disabled="!steps.some(s => sameStep(atStep, s))"
          data-help="回看这一步的真实记录，核对该角色实际出现的请求窗口。"
          @click="focus(atStep)"
        >
          回看 {{ atStep.branch === 'main' ? '主线' : atStep.branch }} · {{ atStep.stepId }}
        </button>
        {{ actor(c, at.actorId) }} · {{ point(at) }}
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
      <ListChecks aria-hidden="true" :size="16" />
      <span>{{ verdicts }}</span>
      <button v-if="firstFailure" @click="focusCheck(firstFailure)">
        {{ firstFailure.status === 'failed' ? '定位首个失败' : '定位缺失证据' }} · {{ firstFailure.step.stepId }}
      </button>
      <small v-if="firstFailure">{{ issueSummary(c, firstFailure, checksByStep) }}</small>
    </div>
    <template v-if="role !== 'test-author'">
      <div class="inbox-filters" role="group" aria-label="定位实际投递">
        <select
          v-model="inboxStep"
          aria-label="收件步骤"
          data-help="只列出这名角色有收件记录的步骤。选择后可按来源核对。"
        >
          <option value="">全部收件步骤</option>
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
          {{ keepFilters ? '✓ ' : '' }}跨角色保留筛选
        </button>
        <span role="status">显示 {{ inbox.length }} 条 · 模型请求 {{ bySource.get('request') ?? 0 }} 条</span>
      </div>
      <div ref="inboxPanel" class="reader">
        <h4>{{ actor(c, role) }} 的收件记录</h4>
        <p v-if="lostStep" role="status">当前角色在原步骤没有收件记录，已显示全部收件步骤。</p>
        <p>只显示实际采集到的内容。授权观察、消息与请求分别核对。玩家界面记录取自 Host 显示投影。</p>
        <input placeholder="输入要检查的原文片段" aria-label="收件断言片段" v-model="needle" />
        <small v-if="needle.trim()" class="highlight-note"
          >高亮仅定位每段首处匹配。收件断言只核对字符串内容，忽略外层字段名和排版。请求断言还核对消息原文、观察、工具与响应定义，包括参数名。复制
          JSON 片段请用「消息原文」。</small
        >
        <p v-if="!inbox.length && inboxSource === 'request'">
          当前范围内没有记录到模型请求，无法据此断言角色收到了线索或没有收到线索。
        </p>
        <p v-else-if="!inbox.length">暂无送达证据，无法据此判定角色不知道。</p>
        <article
          v-for="({ d, details, actions }, i) in inbox"
          :key="role + '/' + inboxStep + '/' + inboxSource + '/' + i"
          :data-source="d.source"
          :data-step="keyOf(d.step)"
          :data-seq="d.asOfWorldSeq"
        >
          <h4>{{ d.step.stepId }} · {{ sources[d.source] }} · 序号 {{ d.asOfWorldSeq }}</h4>
          <small v-if="d.at">{{ point(d.at) }}</small>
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
          <div class="rail" v-if="allowMark && d.evidence.availability === 'captured' && disambiguate(d)">
            <button :disabled="!needle.trim()" @click="received(d, true)">断言包含</button>
            <button :disabled="!needle.trim()" @click="received(d, false)">断言不包含</button>
          </div>
        </article>
      </div>
    </template>
    <template v-else-if="trace">
      <div class="navigation">
        <div class="rail steps">
          <select
            v-if="steps.length"
            aria-label="回看步骤"
            :value="step ? keyOf(step) : ''"
            data-help="跳到该步并限制在本步回看。切换只读证据不会改变实例。"
            @change="goTo(textValue($event))"
          >
            <option value="" disabled>回看步骤</option>
            <option v-for="(at, i) in steps" :key="keyOf(at)" :value="keyOf(at)">
              {{ i + 1 }} · {{ at.stepId }}{{ at.branch === 'main' ? '' : ' · ' + at.branch }}
            </option>
          </select>
          <select aria-label="回看粒度" v-model="edge" data-help="按记录种类筛选，保留执行诊断。">
            <option value="all">全部记录</option>
            <option value="commit">只看世界帧</option>
            <option value="decision">只看角色决策</option>
            <option value="tree">只看角色行为树</option>
            <option value="round">只看回合边界</option>
          </select>
          <button
            v-if="steps.length > 1"
            class="step-scope"
            :aria-pressed="!!withinStep"
            :disabled="!step"
            @click="toggleStep"
            data-help="限制在同一步内，方向键和跳转只经过这一步。再按一次解除。"
          >
            仅看本步
          </button>
          <button
            v-if="withinStep && rows.length"
            class="step-end"
            :disabled="active === rows.length - 1"
            @click="seek(rows.at(-1))"
            data-help="保留当前步骤和筛选，跳到本步最后一条匹配记录。"
          >
            本步末条
          </button>
        </div>
        <div class="rail browse" v-if="rows.length">
          <button
            :disabled="active <= 0"
            aria-label="上一条记录"
            data-help="查看上一条符合筛选的记录。不会倒退运行。"
            @click="seek(rows[active - 1])"
          >
            <ChevronLeft aria-hidden="true" :size="17" />
          </button>
          <select
            class="position"
            aria-label="回看位置"
            :value="selected?.index"
            @change="seek(rows.find(row => row.index === Number(textValue($event))))"
          >
            <option v-for="e in positions" :key="e.index" :value="e.index">
              {{ e.index }} · {{ stepOf(e)?.stepId }} · {{ rowTitle(e, c) }}
            </option>
          </select>
          <button
            :disabled="active >= rows.length - 1"
            aria-label="下一条记录"
            data-help="查看下一条符合筛选的记录。不会推进运行。"
            @click="seek(rows[active + 1])"
          >
            <ChevronRight aria-hidden="true" :size="17" />
          </button>
        </div>
        <p v-else-if="withinStep">本步没有这种记录。</p>
        <button v-if="!rows.length && trace.entries.length" aria-label="回到最新记录" @click="latest">
          清除筛选并跟随
        </button>
      </div>
      <div v-if="trace.fromSnapshot" class="snapshot">
        从快照 {{ trace.fromSnapshot.id }} 恢复 · 初始事件序号 {{ trace.base.headSeq }} · 只显示本次实例记录
      </div>
      <div class="columns" :class="{ split: !!rows.length }">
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
          @seek="seek"
          @hold="hold"
          @latest="latest"
        />
        <div ref="readerPanel" class="reader" tabindex="0" aria-label="记录详情" @click="revealDetail">
          <div v-if="selected" class="lead">
            <div class="record-id">
              记录 #{{ selected.index }}
              <span v-if="step">· {{ step.stepId }} · {{ step.branch === 'main' ? '主线' : step.branch }}</span>
            </div>
            <h3>{{ rowTitle(selected, c) }}</h3>
            <div v-if="row?.links.length" role="group" aria-label="关联决策" class="related">
              <button
                v-for="link in row.links"
                :key="link.entry.index + '-' + link.call.index"
                @click="showVisit(link.entry)"
                data-help="这次工具调用明确引用了该帧。点击回看工具结果和回填次序。"
              >
                #{{ link.entry.index }} {{ actor(c, link.entry.at.actorId) }} · {{ toolName(link.call.name) }} · 调用
                {{ link.call.index }} ↗
              </button>
            </div>
            <div class="related" v-if="selected.kind === 'decision'">
              <button
                v-if="submitted && row?.before"
                @click="showVisit(row.before)"
                data-help="查看本次决策前角色实际收到的请求和候选。"
              >
                回看决策前 #{{ row.before.index }}
              </button>
              <button
                v-if="!submitted && row?.after"
                @click="showVisit(row.after)"
                data-help="跳到这次决策结束时的回复和工具结果。"
              >
                查看决策后 #{{ row.after.index }}
              </button>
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
          <section v-if="submitted && windowData" class="receipt" aria-label="本次决策回执">
            <h4>{{ actor(c, windowData.prepared.at.actorId) }} · 桩回复与正式回填</h4>
            <p v-if="!windowData.calls.length">
              本次没有工具调用 · {{ decisionStatus[windowData.status] }}（{{ windowData.status }}）
            </p>
            <article v-for="call in windowData.calls" :key="call.index">
              <strong>#{{ call.index }} {{ toolName(call.name) }}</strong> · {{ callStatus[call.status] }}（{{
                call.status
              }}） {{ call.reason }}
              <p
                v-if="
                  call.status === 'cancelled' &&
                  call.returnedOrder === undefined &&
                  call.reason !== 'response_format_error'
                "
              >
                本次没有收到完整回执。请核对已提交的世界帧，已生效的变化会保留。
              </p>
              <p>
                {{ call.frames.length ? '关联帧 ' + call.frames.join('、') : '没有关联到权威帧' }} · 回填顺序
                {{ call.returnedOrder ?? '未回填' }}
              </p>
              <details>
                <summary>回执原文</summary>
                <pre>{{ display(call.result) }}</pre>
              </details>
              <button v-for="at in call.frames" :key="at" @click="reveal(at)" data-help="只回看此调用关联的真实提交。">
                查看世界帧 {{ at }}
              </button>
              <button
                v-if="allowMark && call.status !== 'pending'"
                @click="
                  add({
                    kind: 'call',
                    subject: { at: windowData.prepared.at, call: call.index },
                    status: call.status,
                  })
                "
              >
                断言调用结果
              </button>
            </article>
            <details>
              <summary>桩回复原文</summary>
              <pre>{{ display(windowData.reply) }}</pre>
            </details>
          </section>
          <FrameKnowledge
            :key="JSON.stringify([trace.runId, trace.route])"
            v-if="step && c.knowledge.length && selected?.kind !== 'diagnostic'"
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
          <p v-if="!selected">
            {{
              trace.entries.length
                ? '这个分类还没有记录，请切换回看粒度。'
                : '等待本次运行。提交动作后，推进并选择这里的真实记录。'
            }}
          </p>
          <template v-else>
            <div class="rail">
              <button
                v-if="allowMark && boundary && step"
                data-help="回放必须到达此位置。需要验证结果时还要添加相应断言。"
                @click="emit('mark', { step, stop: boundary })"
              >
                设为必达停点
              </button>
              <button v-if="allowMark && step" @click="emit('inspect', step)">对应步骤</button>
              <small v-if="editingStep && step && !sameStep(editingStep, step)"
                >左侧正在编辑 {{ editingStep.stepId }} · 此处证据来自 {{ step.stepId }}。<template v-if="allowMark"
                  >点「对应步骤」切到该步。</template
                ></small
              >
            </div>
            <p v-if="selected.kind === 'tree'">
              <span class="code-ref">branch={{ selected.branch }} · {{ selected.outcome }}</span>
              {{
                selected.outcome === 'abstain' || selected.outcome === 'model' ? '后备前的分支数' : '原文序号从 0 开始'
              }}
              · {{ selected.reason }} · 行为树采用角色本次可见的候选，实际变化请核对世界帧。
              <small v-if="selected.outcome === 'accepted' || selected.outcome === 'rejected'"
                >树已选择本次动作。持续命中会占用这类决策机会。请在本步核对实际请求，未发起请求时无法验证投递。</small
              >
              <strong v-if="repeatedVisits">本步这名角色的同一分支和结果共记录 {{ repeatedVisits }} 次。</strong>
              <small v-if="repeatedVisits"
                >事件点名唤醒和状态变化可以分别触发行动。轨迹未标明每次机会的来源。请逐次查看裁定，重复写入同一个值时可能看不到新的状态变化。</small
              >
              <button
                v-if="allowMark"
                data-help="记录本步角色、分支、结果和总次数。要查世界变化，请另加状态或事件断言。"
                @click="add(treeCheck(selected, visits))"
              >
                加入本步行为树断言
              </button>
              <small v-else>回合结束后从实测生成用例，可录下该角色、分支和结果。</small>
            </p>
            <p v-if="diagnostic" role="alert">{{ describe(diagnostic) }}</p>
            <template v-if="frame">
              <p class="commit">
                <strong v-if="boundary?.unit === 'frame'">本步第 {{ boundary.ordinal }} 帧 · </strong>权威提交 · 事件
                {{ frame.baseHeadSeq + 1 }} 至 {{ frame.headSeq }}
                <span v-if="frame.logicalTimeBefore !== undefined && frame.logicalTimeAfter !== undefined">
                  · 逻辑时间 {{ frame.logicalTimeBefore }} → {{ frame.logicalTimeAfter }}</span
                >
              </p>
              <article v-for="r in resolutions" :key="r.eventSeq">
                <strong>{{ verdict(r) }} {{ r.code }}</strong>
                <button v-if="allowMark" @click="rule(r)">添加裁定断言</button>
              </article>
              <p class="activity-note" v-for="(line, j) in activities" :key="'phase-' + j">{{ line }}</p>
              <details v-if="menus" class="projected-menus" aria-label="这次提交前后的玩家菜单">
                <summary data-help="只读，按世界序号查看玩家实际收到的全部可选操作，含移动和暂停。">
                  玩家菜单
                  <span v-for="m in menus" :key="m.label">
                    · {{ m.label }} {{ m.actions ? m.actions.length + ' 项' : '无记录' }}</span
                  >
                </summary>
                <div class="menu-pair">
                  <section v-for="m in menus" :key="m.label" :aria-label="m.label + '玩家菜单'">
                    <strong>{{ m.label }} · 序号 {{ m.seq }}</strong>
                    <ol v-if="m.actions?.length">
                      <li v-for="(text, j) in m.actions" :key="j">{{ text }}</li>
                    </ol>
                    <small v-else>{{ m.actions ? '当时没有可选操作' : '没有对应的玩家菜单记录' }}</small>
                  </section>
                </div>
                <small>含移动等全部操作。菜单按投递顺序展示，选中哪一项请核对本帧裁定。</small>
              </details>
              <p class="event-text" v-for="(line, i) in recorded" :key="i">
                <MessagesSquare aria-hidden="true" :size="14" /> {{ line }}
              </p>
              <div v-if="relatedTrees.length" role="group" aria-label="本步相关行为树记录" class="related-trees">
                <strong>本步相关行为树记录</strong>
                <small>列出本步同一角色的记录，实际因果需结合提交内容核对。</small>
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
              <h4>{{ frame.changes.length ? '状态变化' : '状态字段' }} · {{ frame.changes.length }} 项</h4>
              <article v-for="(v, i) in frame.changes" :key="i">
                {{ stateName(c, v.ref, names) }} <strong>{{ brief(v.before) }} → {{ brief(v.after) }}</strong>
                <button
                  v-if="allowMark && v.after.availability === 'captured' && boundary"
                  @click="add({ kind: 'state', ref: v.ref, at: boundary, as: 'truth', equals: v.after.value })"
                >
                  断言此时的值
                </button>
              </article>
              <article
                role="note"
                v-for="{ route, check, event } in frameRoutes"
                :key="'route-' + event.seq"
                :aria-label="route.title"
              >
                <strong>{{ route.text }}</strong>
                <button v-if="allowMark && check" type="button" @click="add(check)">{{ route.action }}</button>
              </article>
              <article v-for="event in frame.events.filter(e => policy(e))" :key="'policy-' + event.seq">
                <strong>{{ event.actorId ? actor(c, event.actorId) : '角色' }} · {{ policy(event)?.label }}</strong>
                <button v-if="allowMark && boundary" @click="policyCheck(event)">断言{{ policy(event)?.label }}</button>
              </article>
              <details v-for="event in frame.events" :key="event.seq">
                <summary>
                  {{ event.seq }} · {{ event.eventType }} {{ event.operation
                  }}<span v-if="observedBy(c, event)"> · 观察者 {{ observedBy(c, event) }}</span>
                </summary>
                <pre>{{ display(event.detail) }}</pre>
                <div v-if="receipts.has(event.seq)">
                  <small>本步截至本帧，检查该角色的实际观察是否已包含这段文字。</small>
                  <button
                    type="button"
                    data-help="只检查这名角色收到的观察。验证知识投递还需核对模型实际请求。"
                    @click="add(receipts.get(event.seq)!)"
                  >
                    断言该角色已收到原文
                  </button>
                </div>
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
              </details>
              <details>
                <summary>事务凭据</summary>
                <pre>{{
                  pretty({ transactionId: frame.transactionId, roundId: frame.roundId, headHash: frame.headHash })
                }}</pre>
              </details>
            </template>
            <template v-else-if="windowData">
              <p>
                {{ point(windowData.prepared.at) }} · 实际读取到事件 {{ windowData.prepared.asOfWorldSeq }} ·
                {{ windowData.prepared.protocol }}
              </p>
              <template v-if="windowData.prepared.candidates.length">
                <h4>本次可选行动</h4>
                <small>这些是决策前的候选。实际执行结果请看决策回执和世界帧。</small>
                <article v-for="candidate in windowData.prepared.candidates" :key="pretty(candidate.selector)">
                  {{ decisionCandidateLabel(candidate) }}
                </article>
              </template>
              <p>本次工具 {{ windowData.prepared.tools.map(t => t.name).join('、') || '无' }}</p>
              <details>
                <summary>角色收到的实际请求</summary>
                <FrameRequestBody :evidence="windowData.prepared.context" />
              </details>
              <details>
                <summary>工具参数与候选</summary>
                <pre>{{
                  pretty({ tools: windowData.prepared.tools, candidates: windowData.prepared.candidates })
                }}</pre>
              </details>
            </template>
            <template v-else-if="selected.kind === 'round'">
              <p>世界事件序号 {{ selected.headSeq }}</p>
              <template v-if="selected.edge === 'drained'">
                <button v-if="allowMark" @click="add({ kind: 'frames', count: ordered.length })">
                  断言本步共 {{ ordered.length }} 帧
                </button>
                <template v-if="visits.length">
                  <h4>本步角色行为树</h4>
                  <button class="row" v-for="visit in visits" :key="visit.index" @click="showVisit(visit)">
                    {{ rowTitle(visit, c) }}
                  </button>
                  <small>选择记录查看原因、添加分支断言。实际变化请核对世界帧。</small>
                </template>
                <button class="row" v-for="f in ordered" :key="f.frame" @click="reveal(f.frame)">
                  世界帧 {{ f.frame }} · {{ f.events.length }} 个事件 · {{ f.changes.length }} 项{{
                    f.changes.length ? '状态变化' : '状态字段'
                  }}
                  <span class="highlight" v-for="(description, i) in highlights.get(f.frame)" :key="i">{{
                    description
                  }}</span>
                </button>
                <p v-if="!ordered.length">本步未提交新帧。</p>
              </template>
            </template>
            <pre v-else>{{ pretty(selected) }}</pre>
            <h4 v-if="checks.length">本步其他断言 · {{ checks.length }}</h4>
            <details v-for="(check, i) in checks" :key="i" :open="check.status === 'failed'">
              <summary :data-outcome="check.status">
                {{ outcomes[check.status] }} · {{ titles[check.kind] ?? check.kind }} ·
                {{ subject(check) || check.pointer }}
              </summary>
              <small v-if="subject(check)">{{ check.pointer }}</small>
              <p>{{ comparison(check) }}</p>
              期望
              <pre>{{ display(check.expected) }}</pre>
              实际
              <pre>{{ display(check.actual) }}</pre>
            </details>
          </template>
          <details
            v-if="diagnostics.length || checksByStep.length"
            ref="checkList"
            class="checks"
            :open="!!diagnostics.length && !firstFailure"
          >
            <summary>
              {{ report && report.routes.length > 1 ? '本路径检查与轨迹诊断' : '全部检查与诊断' }} ·
              {{ checksByStep.length }}
            </summary>
            <p v-for="(d, i) in diagnostics" :key="i" role="alert">{{ describe(d) }}</p>
            <button
              v-for="(check, i) in checksByStep"
              :key="i"
              class="row"
              :data-outcome="check.status"
              @click="focusCheck(check)"
            >
              {{ outcomes[check.status] }} · {{ check.step.stepId }} · {{ titles[check.kind] ?? check.kind }}
              {{ subject(check) }}<br />
              <small>{{ comparison(check) ?? check.pointer }}</small>
            </button>
          </details>
        </div>
      </div>
    </template>
    <p v-else>创建录制实例或打开已有用例，选择回放。世界帧按真正的事务边界记录。</p>
  </div>
</template>
<style scoped>
.related-trees {
  padding: 0.45rem 0;
  display: grid;
  gap: 0.3rem;
  color: var(--work-muted, #b1c3cf);
}
.timeline {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.attribution {
  font-size: 13px;
  color: var(--work-muted, #b7bec9);
  padding: 3px 0 4px;
}
.attribution > div {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attribution.outdated {
  background: #49391d;
  color: #ffe4ac;
  padding: 6px 8px;
  border-left: 3px solid #e4b151;
}
.highlight {
  display: block;
  font-size: 13px;
  margin-top: 3px;
  overflow-wrap: anywhere;
}
.step-scope[aria-pressed='true'] {
  color: #b9f0d9;
  border-color: #67bd9f;
  background: #21493d;
}
.position {
  flex: 1;
  min-width: 110px;
}
.review-counts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 0.7em;
  padding: 4px 0;
  font-size: 13px;
}
.review-counts small {
  width: 100%;
  line-height: 1.45;
  overflow-wrap: anywhere;
  color: var(--work-muted);
}
.checks[open] {
  max-height: 230px;
  overflow: auto;
}
.reader {
  flex: 1;
  overflow: auto;
  padding-right: 4px;
}
.timeline {
  min-width: 0;
  container-type: inline-size;
}
.highlight-note {
  display: block;
  color: #edcf8b;
  line-height: 1.5;
  margin: 5px 0;
}
.unused {
  flex: none;
  padding: 7px 10px;
  margin: 0 0 5px;
  background: #393228;
  color: #f4d492;
  border-radius: 6px;
  max-height: 104px;
  overflow: auto;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.5;
}
.unused button {
  margin: 4px 6px 0 0;
  white-space: normal;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.rail.route-bar {
  min-width: 0;
  justify-content: flex-start;
}
.route-bar select {
  flex: 0 1 172px;
}
.route-bar > span {
  font-size: 13px;
  color: #adbccd;
}
.route-bar .outcome {
  margin-left: auto;
  padding: 3px 9px;
  border-radius: 5px;
  background: #1e3732;
  color: #a1ebce;
}
.route-bar .outcome[data-outcome='running'] {
  background: #243b51;
  color: #bbdcff;
}
.route-bar .outcome[data-outcome='failed'] {
  background: #472f2c;
  color: #ffbab4;
}
.route-bar .outcome[data-outcome='insufficient'],
.route-bar .outcome[data-outcome='previous'] {
  background: #393228;
  color: #f4d492;
}
.inbox-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 8px;
}
.inbox-filters select {
  flex: 1 1 138px;
  min-width: 0;
}
.timeline .inbox-filters .keep-filters {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  cursor: pointer;
  font-size: 13px;
  color: #cbd8e9;
}
.timeline .inbox-filters .keep-filters[aria-pressed='true'] {
  color: #b9f0d9;
  border-color: #67bd9f;
  background: #21493d;
}
.sent-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
  padding: 6px 0;
}
.sent-actions b {
  font-size: 13px;
  color: #b8ccdf;
  margin-right: 3px;
}
.sent-actions span,
.activity-note {
  padding: 3px 8px;
  border-radius: 4px;
  background: #283e4c;
  color: #c6e5fe;
  overflow-wrap: anywhere;
}
.inbox-filters span {
  font-size: 13px;
  color: #bdd3e9;
  min-width: 0;
}
.route-bar .eye {
  color: #9fcada;
  flex: none;
}
.code-ref {
  font:
    12px/1.5 ui-monospace,
    monospace;
  color: #bed3ea;
  background: #212a38;
  padding: 3px 5px;
  border-radius: 4px;
}
.reader .projected-menus {
  background: #1c2e39;
  border: 1px solid #3f6173;
  padding: 7px 9px;
  margin: 7px 0;
  border-radius: 6px;
}
.projected-menus summary {
  color: #c9e6ff;
  cursor: pointer;
}
.menu-pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
  gap: 8px;
  margin: 8px 0;
  overflow-wrap: anywhere;
}
.menu-pair section {
  background: #14252e;
  padding: 6px 9px;
  border-radius: 5px;
}
.menu-pair strong {
  display: block;
  color: #bde3d8;
}
.menu-pair ol {
  margin: 4px 0 0;
  padding-inline-start: 1.55em;
  font-size: 14px;
  line-height: 1.6;
}
.menu-pair li::marker {
  color: #97b1c3;
}
.reader .event-text {
  border-left: 2px solid #6caea4;
  padding: 5px 9px;
  background: #18282e;
  line-height: 1.65;
  color: #d2ede9;
  white-space: pre-wrap;
}
.event-text svg {
  vertical-align: middle;
  margin-right: 3px;
  color: #85cdc0;
}
.navigation {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
  padding: 3px 0 9px;
  flex: none;
}
.navigation .steps,
.navigation .browse {
  flex-wrap: nowrap;
  min-width: 0;
  margin: 0;
}
.navigation .rail select {
  min-width: 0;
  font-size: 13px;
}
.navigation .rail.steps select {
  flex: 1;
}
.navigation .browse button:not(.port) {
  min-height: 30px !important;
  min-width: 30px !important;
  display: grid;
  place-content: center;
  padding: 0 !important;
  line-height: 1 !important;
}
.navigation .steps button:not(.port) {
  padding: 4px 7px !important;
  font-size: 13px !important;
  flex: none;
}
.snapshot {
  padding: 3px 7px;
  margin-bottom: 6px;
  color: #edd396;
  background: #433624;
  border-radius: 4px;
  font-size: 12px;
}
.columns {
  min-width: 0;
  min-height: 0;
  flex: 1;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
}
.columns.split {
  grid-template-columns: minmax(0, 43fr) minmax(0, 57fr);
  gap: 8px;
}
.timeline .reader {
  overflow-anchor: none;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 10px 9px 14px 14px;
  border: 1px solid var(--work-line, #414954);
  background: #262c34;
  border-radius: 7px;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.55;
}
.reader:focus-visible {
  outline: 2px solid #71b5f8;
  outline-offset: -2px;
}
.lead {
  padding-bottom: 7px;
  border-bottom: 1px solid #3c4755;
  margin-bottom: 8px;
}
.record-id {
  font-size: 12px;
  letter-spacing: 0.02em;
  color: #9ec4ec;
  font-variant-numeric: tabular-nums;
}
.record-id span {
  color: #b4bdcb;
}
.lead h3 {
  font-size: 18px;
  line-height: 1.4;
  font-weight: 600;
  margin: 5px 0;
  color: #eff4fc;
}
.related {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.related button:not(.port) {
  text-align: left;
  white-space: normal !important;
  font-size: 13px !important;
}
.commit {
  color: #a6e1cd;
}
.receipt {
  padding: 6px 12px;
  border: 1px solid #465673;
  border-radius: 6px;
  background: #202936;
  margin: 0 0 10px;
}
.receipt h4 {
  color: #b8d8ff;
  font-size: 14px;
}
.receipt article {
  border-color: #394e69;
}
.receipt button:not(.port) {
  margin-right: 4px;
  margin-bottom: 4px;
}
.review-counts {
  min-width: 0;
  font-size: 13px;
  line-height: 1.4;
}
.review-counts:has(button) {
  padding: 6px 9px;
  margin-bottom: 4px;
  border-radius: 5px;
  background: #38282c;
}
.review-counts:has(button) button {
  color: #ffdfdc !important;
  border-color: #b17570 !important;
  background: #623b40 !important;
}
.review-counts small {
  margin: 0;
}
@container (max-width:720px) {
  .navigation {
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
  }
  .route-bar select {
    flex: 1;
  }
  .snapshot {
    max-height: 64px;
    overflow: auto;
  }
  .timeline .reader {
    padding: 7px;
  }
}
@container (max-width:535px) {
  .columns.split {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 43fr) minmax(0, 57fr);
  }
  .review-counts small {
    max-height: 70px;
    overflow: auto;
  }
  .timeline .reader {
    overscroll-behavior: auto;
  }
}
@container (max-width:410px) {
  .navigation .rail.steps {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
  }
  .navigation .rail.steps button:only-of-type {
    grid-column: 1/-1;
  }
  .route-bar .eye {
    display: none;
  }
  .route-bar select {
    flex-basis: 100%;
  }
}
</style>
