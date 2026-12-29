<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { configObject } from '@perspectra/world-pack/editor-config'
import type {
  RunEvent,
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
import { activityVerdictLabel } from './frame-labels.ts'
import FrameKnowledge from './FrameKnowledge.vue'
import type { TestBook } from './scenario-model.ts'
import { outcomes } from './scenario-model.ts'
import {
  pretty,
  brief,
  actor,
  stateName,
  point,
  samePoint,
  sameStep,
  rowTitle,
  treeCheck,
  checkSummary,
  describe,
  textValue,
  type Mark,
} from './frame-model.ts'
const props = defineProps<{
  c: TestBook['candidates']
  trace: RunTrace | undefined
  report: RunReport | undefined
  evaluation: { source: string; reason: string } | undefined
  role: string
  deliveries: RunDelivery[]
  allowMark: boolean
}>()
const emit = defineEmits<{
  mark: [mark: Mark | Mark[]]
  review: [step: RunRef]
  role: [value: string]
  inspect: [step: RunRef]
}>()
const cursor = ref(0),
  needle = ref(''),
  edge = ref<'all' | 'commit' | 'decision' | 'round' | 'tree'>('all')
const rows = computed(
  () =>
    props.trace?.entries.filter(e => edge.value === 'all' || edge.value === e.kind || e.kind === 'diagnostic') ?? [],
)
const selected = computed(() => rows.value.find(e => e.index === cursor.value) ?? rows.value.at(-1))
watch(
  () => props.trace?.runId,
  () => {
    edge.value = 'all'
    cursor.value = 0
    needle.value = ''
  },
)
watch(
  () => props.trace?.entries.length,
  () => {
    cursor.value = 0
    needle.value = ''
  },
)
watch(
  edge,
  () => {
    cursor.value = 0
  },
  { flush: 'sync' },
)
watch(
  () => props.role,
  () => {
    needle.value = ''
  },
)
const frameOf = (entry: RunEntry) => (entry.kind === 'commit' ? props.trace?.frames[entry.frame - 1] : undefined)
const stepOf = (entry: RunEntry) =>
  entry.kind === 'diagnostic'
    ? props.trace?.diagnostics[entry.diagnosticIndex - 1]?.step
    : 'step' in entry
      ? entry.step
      : frameOf(entry)?.step
const step = computed(() => (selected.value ? stepOf(selected.value) : undefined))
const frame = computed(() => (selected.value ? frameOf(selected.value) : undefined))
const diagnostic = computed(() =>
  selected.value?.kind === 'diagnostic' ? props.trace?.diagnostics[selected.value.diagnosticIndex - 1] : undefined,
)
function decision(e: RunEntry | undefined) {
  if (e?.kind === 'decision')
    return props.trace?.decisions.find(d => sameStep(e.step, d.prepared.step) && samePoint(d.prepared.at, e.at))
}
const windowData = computed(() => decision(selected.value))
const submitted = computed(() => selected.value?.kind === 'decision' && selected.value.edge === 'after')
const ordered = computed(() => props.trace?.frames.filter(f => step.value && sameStep(f.step, step.value)) ?? [])
const boundary = computed<CaseBoundary | undefined>(() => {
  const e = selected.value
  if (e?.kind === 'commit') return { unit: 'frame', ordinal: ordered.value.findIndex(f => f.frame === e.frame) + 1 }
  if (e?.kind === 'decision') return { unit: 'decision', at: e.at, edge: e.edge }
  if (e?.kind === 'round' && e.edge === 'drained') return { unit: 'round' }
})
const resolutions = computed(() => props.trace?.resolutions.filter(r => r.frame === frame.value?.frame) ?? [])
const checks = computed(
  () => props.report?.routes[0]?.checks.filter(row => step.value && sameStep(row.step, step.value)) ?? [],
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

function policy(event: RunEvent) {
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
const visits = computed(
  () => props.trace?.entries.filter(e => e.kind === 'tree' && step.value && sameStep(step.value, e.step)) ?? [],
)
function movement(event: RunEvent) {
  if (event.eventType !== 'character.moved' || event.detail.availability !== 'captured') return
  const { characterId, fromLocationId, toLocationId } = configObject(event.detail.value)
  if (typeof characterId !== 'string' || typeof fromLocationId !== 'string' || typeof toLocationId !== 'string') return
  function place(id: string) {
    const site = props.c.locations.find(row => row.id === id)
    if (!site) return id
    return props.c.locations.some(row => row.id !== id && row.name === site.name) ? site.name + ' · ' + id : site.name
  }
  return actor(props.c, characterId) + ' · ' + place(fromLocationId) + ' → ' + place(toLocationId)
}
function verdict(row: RunResolution) {
  const label = row.operation.startsWith('activity:')
    ? activityVerdictLabel(props.c, row, props.trace?.frames[row.frame - 1]?.events ?? [])
    : props.c.interactionParameters?.find(op => op.id === row.operation)?.label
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
  for (const f of ordered.value) {
    for (const e of f.events) {
      const route = movement(e)
      if (route) push(f.frame, route)
      const learned = policy(e)
      if (learned) push(f.frame, (e.actorId ? actor(props.c, e.actorId) : '角色') + ' · ' + learned.label)
    }
  }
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
const checksByStep = computed(() => props.report?.routes[0]?.checks ?? [])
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
watch([() => props.trace?.runId, () => selected.value?.index], () => {
  if (readerPanel.value) readerPanel.value.scrollTop = 0
})
const comparison = (check: RunCheck) => checkSummary(props.c, check)
function focusCheck(check: RunCheck) {
  const row = props.trace?.entries.find(
    e => check.evidenceEntries.includes(e.index) && stepOf(e) && sameStep(stepOf(e)!, check.step),
  )
  if (checkList.value) checkList.value.open = false
  if (row && check.evidenceEntries.length === 1) showVisit(row)
  else focus(check.step)
  if (readerPanel.value) readerPanel.value.scrollTop = 0
}
const display = (d: RunDisclosure) =>
  d.availability === 'captured' ? (typeof d.value === 'string' ? d.value : pretty(d.value)) : d.reason
// The role stream contains the original messages. Link to the matching
// captured window for the declarations sent separately by the transport.
// Never serialize the full prepared window into a role view.
const inbox = computed(() =>
  props.deliveries
    .filter(d => d.actorId === props.role && (!d.at || d.at.actorId === props.role))
    .map(d => {
      if (d.source !== 'request' || !d.at || d.evidence.availability !== 'captured') return { d }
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
function seek(row: RunEntry | undefined) {
  if (!row) return
  if (readerPanel.value) readerPanel.value.scrollTop = 0
  cursor.value = row.index
  const at = stepOf(row)
  if (at) emit('review', at)
}
function showVisit(visit: RunEntry) {
  if (!rows.value.includes(visit)) edge.value = 'all'
  seek(visit)
}
function reveal(frame: number) {
  edge.value = 'all'
  seek(props.trace?.entries.find(e => e.kind === 'commit' && e.frame === frame))
}
function focus(ref: RunRef) {
  const match = (e: RunEntry) => {
    const at = stepOf(e)
    return !!at && sameStep(at, ref)
  }
  const visible = rows.value.findLast(match)
  const target = visible ?? props.trace?.entries.findLast(match)
  if (!target) return
  if (!visible) edge.value = 'all'
  seek(target)
}
function goTo(value: string) {
  const ref = steps.value.find(at => keyOf(at) === value)
  if (ref) focus(ref)
}
defineExpose({ focus, showVisit })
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
      <div :title="evaluation.source">实测 · {{ evaluation.source }}</div>
      <strong v-if="evaluation.reason">{{ evaluation.reason }}</strong>
    </div>
    <div class="rail">
      <select :value="role" aria-label="观察视角" @change="emit('role', textValue($event))">
        <option value="test-author">作者视角 · 完整证据</option>
        <option v-for="a in c.characters" :key="a.id" :value="a.id">{{ a.name }} · 实际收到</option>
      </select>
      <template v-if="role === 'test-author' && trace">
        <span>{{ trace.frames.length }} 帧 · {{ trace.decisions.length }} 次角色请求</span>
        <span class="outcome" v-if="report" :data-outcome="evaluation?.reason ? 'previous' : report.status"
          >{{ evaluation?.reason ? '该实例' : '' }}{{ outcomes[report.status] }} · 共 {{ checksByStep.length }} 项</span
        >
      </template>
    </div>
    <div v-if="role === 'test-author' && trace && checksByStep.length" class="review-counts">
      <span>{{ verdicts }}</span>
      <button v-if="firstFailure" @click="focusCheck(firstFailure)">
        {{ firstFailure.status === 'failed' ? '定位首个失败' : '定位缺失证据' }} · {{ firstFailure.step.stepId }}
      </button>
      <small v-if="firstFailure">{{ comparison(firstFailure) }}</small>
    </div>
    <template v-if="role !== 'test-author'">
      <div class="reader">
        <h4>{{ actor(c, role) }} 的收件记录</h4>
        <p>只显示实际采集到的内容。授权观察、消息与请求分别核对。玩家界面记录取自 Host 显示投影。</p>
        <input placeholder="输入要检查的原文片段" aria-label="收件断言片段" v-model="needle" />
        <p v-if="!inbox.length">暂无送达证据，无法据此判定角色不知道。</p>
        <article v-for="({ d, details }, i) in inbox" :key="i">
          <h4>{{ d.step.stepId }} · {{ sources[d.source] }} · 序号 {{ d.asOfWorldSeq }}</h4>
          <small v-if="d.at">{{ point(d.at) }}</small>
          <pre :class="{ found: needle.trim() && display(d.evidence).includes(needle.trim()) }">{{
            display(d.evidence)
          }}</pre>
          <details v-if="details" :open="!!needle.trim() && details.includes(needle.trim())">
            <summary>实际工具参数与反思输入</summary>
            <pre :class="{ found: needle.trim() && details.includes(needle.trim()) }">{{ details }}</pre>
          </details>
          <div class="rail" v-if="allowMark && d.evidence.availability === 'captured' && disambiguate(d)">
            <button :disabled="!needle.trim()" @click="received(d, true)">断言包含</button>
            <button :disabled="!needle.trim()" @click="received(d, false)">断言不包含</button>
          </div>
        </article>
      </div>
    </template>
    <template v-else-if="trace">
      <div class="rail">
        <select
          v-if="steps.length"
          aria-label="回看步骤"
          :value="step ? keyOf(step) : ''"
          @change="goTo(textValue($event))"
        >
          <option value="" disabled>回看步骤</option>
          <option v-for="(at, i) in steps" :key="keyOf(at)" :value="keyOf(at)">
            {{ i + 1 }} · {{ at.stepId }}{{ at.branch === 'main' ? '' : ' · ' + at.branch }}
          </option>
        </select>
        <select aria-label="回看粒度" v-model="edge">
          <option value="all">全部记录</option>
          <option value="commit">只看世界帧</option>
          <option value="decision">只看角色决策</option>
          <option value="tree">只看角色行为树</option>
          <option value="round">只看回合边界</option>
        </select>
      </div>
      <div class="rail" v-if="rows.length">
        <button :disabled="active <= 0" aria-label="上一条记录" @click="seek(rows[active - 1])">‹</button>
        <select
          class="position"
          aria-label="回看位置"
          :value="selected?.index"
          @change="seek(rows.find(row => row.index === Number(textValue($event))))"
        >
          <option v-for="e in rows" :key="e.index" :value="e.index">
            {{ e.index }} · {{ stepOf(e)?.stepId }} · {{ rowTitle(e, c) }}
          </option>
        </select>
        <button :disabled="active >= rows.length - 1" aria-label="下一条记录" @click="seek(rows[active + 1])">›</button>
        <button :disabled="active >= rows.length - 1" aria-label="回到最新记录" @click="seek(rows.at(-1))">最新</button>
      </div>
      <div ref="readerPanel" class="reader">
        <section v-if="submitted && windowData" aria-label="本次决策回执">
          <h4>{{ actor(c, windowData.prepared.at.actorId) }} · 桩回复与正式回填</h4>
          <p v-if="!windowData.calls.length">本次没有工具调用 · {{ windowData.status }}</p>
          <article v-for="call in windowData.calls" :key="call.index">
            #{{ call.index }} {{ call.name }} · {{ call.status }} {{ call.reason }}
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
            <button v-for="at in call.frames" :key="at" @click="reveal(at)">查看世界帧 {{ at }}</button>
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
          v-if="step && c.knowledge.length && selected?.kind !== 'diagnostic'"
          :step="step"
          :c="c"
          :decisions="trace.decisions"
          :deliveries="trace.deliveries"
          :entries="visits"
          @visit="showVisit"
          :allow-mark="allowMark"
          @mark="items => emit('mark', items)"
        />
        <details
          v-if="report?.diagnostics.length || checksByStep.length"
          ref="checkList"
          class="checks"
          :open="!!report?.diagnostics.length && !firstFailure"
        >
          <summary>全部检查与诊断 · {{ checksByStep.length }}</summary>
          <p v-for="(d, i) in report?.diagnostics" :key="i" role="alert">{{ describe(d) }}</p>
          <button
            v-for="(check, i) in checksByStep"
            :key="i"
            class="row"
            :data-outcome="check.status"
            @click="focusCheck(check)"
          >
            {{ outcomes[check.status] }} · {{ check.step.stepId }} · {{ titles[check.kind] ?? check.kind }}<br />
            <small>{{ comparison(check) ?? check.pointer }}</small>
          </button>
        </details>
        <p v-if="!selected">
          {{
            trace.entries.length
              ? '这个分类还没有记录，请切换回看粒度。'
              : '等待本次运行。提交动作后，推进并选择这里的真实记录。'
          }}
        </p>
        <template v-else>
          <div class="rail">
            <h3>{{ rowTitle(selected, c) }}</h3>
            <button v-if="allowMark && boundary && step" @click="emit('mark', { step, stop: boundary })">
              设为必达停点
            </button>
            <button v-if="allowMark && step" @click="emit('inspect', step)">对应步骤</button>
          </div>
          <p v-if="selected.kind === 'tree'">
            {{ selected.reason }} · 行为树采用角色本次可见的候选，实际变化请核对世界帧。
            <button v-if="allowMark" @click="add(treeCheck(selected, visits))">加入本步行为树断言</button>
            <small v-else>回合结束后从实测生成用例，可录下该角色、分支和结果。</small>
          </p>
          <p v-if="diagnostic" role="alert">{{ describe(diagnostic) }}</p>
          <template v-if="frame">
            <p>
              <strong v-if="boundary?.unit === 'frame'">本步第 {{ boundary.ordinal }} 帧 · </strong>权威提交 · 事件
              {{ frame.baseHeadSeq + 1 }} 至 {{ frame.headSeq }} · 逻辑时间 {{ frame.logicalTimeBefore }} →
              {{ frame.logicalTimeAfter }}
            </p>
            <article v-for="r in resolutions" :key="r.eventSeq">
              <strong>{{ verdict(r) }} {{ r.code }}</strong>
              <button v-if="allowMark" @click="rule(r)">添加裁定断言</button>
            </article>
            <h4>状态变化 · {{ frame.changes.length }}</h4>
            <article v-for="(v, i) in frame.changes" :key="i">
              {{ stateName(c, v.ref) }} <strong>{{ brief(v.before) }} → {{ brief(v.after) }}</strong>
              <button
                v-if="allowMark && v.after.availability === 'captured' && boundary"
                @click="add({ kind: 'state', ref: v.ref, at: boundary, as: 'truth', equals: v.after.value })"
              >
                断言此时的值
              </button>
            </article>
            <strong v-for="event in frame.events.filter(e => movement(e))" :key="'move-' + event.seq">{{
              movement(event)
            }}</strong>
            <article v-for="event in frame.events.filter(e => policy(e))" :key="'policy-' + event.seq">
              <strong>{{ event.actorId ? actor(c, event.actorId) : '角色' }} · {{ policy(event)?.label }}</strong>
              <button v-if="allowMark && boundary" @click="policyCheck(event)">断言{{ policy(event)?.label }}</button>
            </article>
            <details v-for="event in frame.events" :key="event.seq">
              <summary>{{ event.seq }} · {{ event.eventType }} {{ event.operation }}</summary>
              <pre>{{ display(event.detail) }}</pre>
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
            <article v-for="candidate in windowData.prepared.candidates" :key="pretty(candidate.selector)">
              {{ candidate.label }}
            </article>
            <p>本次工具 {{ windowData.prepared.tools.map(t => t.name).join('、') || '无' }}</p>
            <details>
              <summary>角色收到的实际请求</summary>
              <pre>{{ display(windowData.prepared.context) }}</pre>
            </details>
            <details>
              <summary>工具参数与候选</summary>
              <pre>{{ pretty({ tools: windowData.prepared.tools, candidates: windowData.prepared.candidates }) }}</pre>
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
                世界帧 {{ f.frame }} · {{ f.events.length }} 个事件 · {{ f.changes.length }} 项状态变化
                <span class="highlight" v-for="(description, i) in highlights.get(f.frame)" :key="i">{{
                  description
                }}</span>
              </button>
              <p v-if="!ordered.length">本步未提交新帧。</p>
            </template>
          </template>
          <pre v-else>{{ pretty(selected) }}</pre>
          <details v-for="(check, i) in checks" :key="i" :open="check.status === 'failed'">
            <summary :data-outcome="check.status">
              {{ outcomes[check.status] }} · {{ titles[check.kind] ?? check.kind }} · {{ check.pointer }}
            </summary>
            <p>{{ comparison(check) }}</p>
            期望
            <pre>{{ display(check.expected) }}</pre>
            实际
            <pre>{{ display(check.actual) }}</pre>
          </details>
        </template>
      </div>
    </template>
    <p v-else>创建录制实例或打开已有用例，选择回放。世界帧按真正的事务边界记录。</p>
  </div>
</template>
<style scoped>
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
.found {
  border-left: 2px solid #77d7b0;
}
</style>
