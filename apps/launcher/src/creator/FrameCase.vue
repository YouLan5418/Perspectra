<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  CasePoint,
  CaseReply,
  CaseV1,
  CaseStep,
  RunRef,
  CaseEvidence,
  RunPrepared,
  CaseState,
} from '@perspectra/sdk/debug'
import type { WorldJsonValue, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { TestBook } from './scenario-model.ts'
import {
  caption,
  pretty,
  locateStep,
  type FrameActivityNames,
  stateName,
  treeName,
  boundaryName,
  eventScope,
  changeEventScope,
  point,
  family,
  actor,
  unique,
  textValue,
  sameStep,
  samePoint,
  type Mark,
} from './frame-model.ts'
import FrameTreeFields from './FrameTreeFields.vue'
import FrameReply from './FrameReply.vue'
import { useFramePending } from './frame-edit-state.ts'
import FrameJson from './FrameJson.vue'
import FrameArguments from './FrameArguments.vue'
const props = defineProps<{
  doc: CaseV1
  activityNames?: FrameActivityNames | undefined
  c: TestBook['candidates']
  selection: RunRef | undefined
  preparedWindows: RunPrepared[] | undefined
}>()
const emit = defineEmits<{
  edit: [transform: (doc: CaseV1) => void]
  select: [key: RunRef]
  mark: [mark: Mark]
  raw: []
}>()
const pending = useFramePending()
const step = computed(() => (props.selection ? locateStep(props.doc, props.selection) : undefined))
const groups = computed(() => [{ id: 'main', after: '', steps: props.doc.steps }, ...(props.doc.branches ?? [])])
const mode = ref<'received' | 'request' | 'knowledge' | 'frames' | 'tree' | 'state'>('received')
const documentId = ref(props.c.knowledge[0]?.documentId ?? '')
const reader = ref(props.c.characters.find(a => a.id !== props.c.playerId)?.id ?? props.c.playerId ?? '')
const source = ref<'authorized' | 'message' | 'observation' | 'player-ui'>('authorized')
const treeDraft = ref<Extract<CaseEvidence, { kind: 'tree' }>>({
  kind: 'tree',
  actorId: reader.value,
  branch: 0,
  outcome: 'accepted',
  count: 1,
})
const phrase = ref(''),
  present = ref(true),
  count = ref(1)
const key = ref(''),
  expected = ref(''),
  as = ref('truth'),
  number = ref(0)
const modes = {
  received: '收到信息',
  request: '决策前的请求内容',
  knowledge: '知识投递 · 按条目',
  state: '世界或个人状态',
  frames: '本步世界帧数',
  tree: '行为树分支',
}
const windows = computed(() => {
  const plan = [
    ...(step.value?.decisions?.map(d => d.at) ?? []),
    ...(step.value?.expect?.evidence?.flatMap(e => (e.kind === 'request' || e.kind === 'knowledge' ? [e.at] : [])) ??
      []),
  ]
  const live =
    props.preparedWindows?.filter(p => props.selection && sameStep(p.step, props.selection)).map(p => p.at) ?? []
  return [...new Map([...plan, ...live].map(a => [pretty(a), a])).values()].filter(
    a => mode.value !== 'knowledge' || a.purpose !== 'reflection',
  )
})
const op = computed(() => {
  const s = step.value
  if (!s) return
  if ('interact' in s) return props.c.interactionParameters.find(o => o.id === s.interact)
  if ('activity' in s)
    return props.c.activities.find(a => a.key === s.activity)?.parameters?.find(o => o.id === s.operation)
})
function patch(fn: (s: CaseStep) => void) {
  const target = props.selection
  if (target) emit('edit', doc => fn(locateStep(doc, target)!))
}
function prepared(at: CasePoint) {
  const ref = props.selection
  if (!ref) return
  return props.preparedWindows?.find(row => sameStep(row.step, ref) && samePoint(row.at, at))
}
function requests(at: CasePoint) {
  const req = prepared(at)
  return req ? [req] : []
}
function replaceReply(at: CasePoint, reply: CaseReply) {
  patch(s => {
    const row = s.decisions?.find(d => samePoint(d.at, at))
    if (row) row.reply = reply
  })
}
function sentence(text: string) {
  patch(s => {
    if ('say' in s) s.say = text
  })
}
function move(id: string) {
  patch(s => {
    if ('move' in s) s.move = id
  })
}
function argumentsOf(s: CaseStep): WorldJsonObject {
  return 'interact' in s ? (s.arguments ?? {}) : 'activity' in s ? (s.parameters ?? {}) : {}
}
function args(value: WorldJsonObject) {
  patch(s => {
    if ('interact' in s) s.arguments = value
    else if ('activity' in s) s.parameters = value
  })
}
function describe(e: CaseEvidence) {
  switch (e.kind) {
    case 'received':
      return actor(props.c, e.actorId) + (e.present ? ' 收到 ' : ' 未收到 ') + e.text
    case 'knowledge':
      return (
        actor(props.c, e.at.actorId) +
        ' · ' +
        (e.present ? '应收到' : '应未收到') +
        '知识 · ' +
        (props.c.knowledge.find(d => d.documentId === e.documentId)?.title ?? e.documentId) +
        ' · ' +
        point(e.at)
      )
    case 'request':
      return actor(props.c, e.at.actorId) + ' 的请求' + (e.present ? '含 ' : '不含 ') + e.text + ' · ' + point(e.at)
    case 'state':
      return stateName(props.c, e.ref, props.activityNames) + ' = ' + JSON.stringify(e.equals)
    case 'failure':
      return '预期失败 · ' + e.layer + ' / ' + e.code
    case 'tree':
      return actor(props.c, e.actorId) + ' · 行为树 · ' + treeName(e.branch, e.outcome) + ' × ' + e.count
    case 'rule':
      return (
        actor(props.c, e.actorId) +
        ' · ' +
        e.operation +
        ' · ' +
        (e.status === 'accepted' ? '接受' : '拒绝') +
        ' × ' +
        e.count
      )
    case 'event':
      return [
        e.actorId ? actor(props.c, e.actorId) : '',
        e.type,
        e.operation,
        eventScope(props.c, e.at) + ' × ' + e.count,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'frames':
      return e.count + ' 个世界帧'
    case 'atomic':
      return '原子结算 · ' + e.operation
    case 'call':
      return '工具回执 · ' + (e.subject.call ?? 1) + ' ' + e.status
  }
}
function scope(index: number, unit: string, ordinal = 1) {
  if (unit === 'frame' || unit === 'round' || unit === 'step')
    patch(s =>
      changeEventScope(s, index, unit === 'frame' ? { unit, ordinal } : unit === 'round' ? { unit } : undefined),
    )
}
function update(index: number, name: string, value: unknown) {
  patch(s => {
    const rows = s.expect!.evidence!
    rows[index] = { ...rows[index]!, [name]: value } as CaseEvidence
  })
}
function parse(text: string): WorldJsonValue {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
function updateJSON(index: number, value: WorldJsonObject) {
  patch(s => {
    s.expect!.evidence![index] = value as CaseEvidence
  })
}
function remove(index: number) {
  patch(s => {
    const expect = s.expect!
    expect.evidence!.splice(index, 1)
    if (!expect.evidence!.length) delete expect.evidence
    if (!Object.keys(expect).length) delete s.expect
    if (!expect.evidence?.some(e => e.kind === 'failure') && s.intent === 'negative') delete s.intent
  })
}
function removeStop(index: number) {
  patch(s => {
    s.stops!.splice(index, 1)
    if (!s.stops!.length) delete s.stops
  })
}
function mark() {
  if (!props.selection) return
  const common = { text: phrase.value, present: present.value }
  let check: CaseEvidence
  if (mode.value === 'request' || mode.value === 'knowledge') {
    const at = windows.value[number.value]
    if (!at) return
    check =
      mode.value === 'knowledge'
        ? { kind: 'knowledge', at, documentId: documentId.value, present: present.value }
        : { kind: 'request', at, ...common }
  } else if (mode.value === 'received')
    check = { kind: 'received', source: source.value, at: 'after', actorId: reader.value, ...common }
  else if (mode.value === 'tree') check = { ...treeDraft.value }
  else if (mode.value === 'frames') check = { kind: 'frames', count: count.value }
  else {
    const state = props.c.statuses.find(s => s.key === key.value)
    if (!state) return
    const ref: CaseState =
      state.owner === 'public'
        ? { scope: 'world', key: key.value }
        : { scope: 'character', key: key.value, holderId: reader.value }
    check = { kind: 'state', ref, as: as.value, at: 'after', equals: parse(expected.value) }
  }
  emit('mark', { step: props.selection, check })
}
const ready = computed(() =>
  mode.value === 'tree'
    ? !!treeDraft.value.actorId &&
      treeDraft.value.actorId !== props.c.playerId &&
      Number.isSafeInteger(treeDraft.value.branch) &&
      treeDraft.value.branch >= (['model', 'abstain'].includes(treeDraft.value.outcome) ? 1 : 0) &&
      Number.isSafeInteger(treeDraft.value.count) &&
      treeDraft.value.count > 0
    : mode.value === 'frames'
      ? Number.isInteger(count.value) && count.value >= 0
      : mode.value === 'state'
        ? !!key.value
        : mode.value === 'knowledge'
          ? !!documentId.value && !!windows.value[number.value]
          : !!phrase.value && (mode.value !== 'request' || !!windows.value[number.value]),
)
function branch() {
  if (!step.value) return
  const after = step.value.id,
    id = unique('route')
  const row: CaseStep = { id: unique('step'), say: '' }
  emit('edit', doc => {
    ;(doc.branches ??= []).push({ id, after, steps: [row] })
  })
  emit('select', { branch: id, stepId: row.id })
}
const legacy = computed(() =>
  Object.fromEntries(Object.entries(step.value?.expect ?? {}).filter(([k]) => k !== 'evidence')),
)
</script>
<template>
  <div class="case-editor">
    <label
      >用例标题<input
        aria-label="用例标题"
        :value="doc.title"
        @input="
          emit('edit', d => {
            d.title = textValue($event)
          })
        "
    /></label>
    <label
      >步骤与分支<select
        aria-label="步骤与分支"
        :disabled="!!pending"
        :value="selection ? selection.branch + '/' + selection.stepId : ''"
        @change="emit('select', { branch: textValue($event).split('/')[0]!, stepId: textValue($event).split('/')[1]! })"
      >
        <optgroup
          v-for="group in groups"
          :key="group.id"
          :label="group.after ? group.id + ' · 从 ' + group.after + ' 之后开始' : '主线'"
        >
          <option v-for="s in group.steps" :key="s.id" :value="group.id + '/' + s.id">
            {{ s.id }} · {{ family(s) }} · {{ caption(s).slice(0, 40) }}
          </option>
        </optgroup>
      </select></label
    >
    <section v-if="step" :key="selection?.branch + '/' + step.id">
      <label v-if="'say' in step"
        >玩家台词<textarea
          :disabled="!!pending"
          :value="step.say"
          rows="2"
          @input="sentence(textValue($event))"
        ></textarea>
      </label>
      <label v-else-if="'move' in step"
        >移动地点<select :disabled="!!pending" :value="step.move" @change="move(textValue($event))">
          <option v-for="l in c.locations" :key="l.id" :value="l.id">{{ l.name }}</option>
        </select></label
      >
      <template v-else>
        <h4>{{ caption(step) }}</h4>
        <fieldset v-if="op?.schema" :disabled="!!pending?.owner">
          <FrameArguments
            :c="c"
            :schema="op.schema as WorldJsonObject"
            :label="op.label ?? caption(step)"
            :values="argumentsOf(step)"
            :operation="'interact' in step ? step.interact : undefined"
            @change="args"
          />
        </fieldset>
        <details v-if="'interact' in step || 'activity' in step">
          <summary>目标、绑定与参数</summary>
          <pre>{{ pretty(step) }}</pre>
        </details>
      </template>
      <details v-if="step.decisions?.length">
        <summary>已录制 {{ step.decisions.length }} 次桩回复</summary>
        <article v-for="stub in step.decisions" :key="pretty(stub.at)">
          <div class="stub-head">{{ actor(c, stub.at.actorId) }} · {{ point(stub.at) }}</div>
          <pre>{{ pretty(stub.reply) }}</pre>
          <details v-if="prepared(stub.at)">
            <summary data-help="显示当前轨迹的工具。若已改过前文，请先回放并核对新候选。">按本次请求编辑回复</summary>
            <FrameReply
              v-for="request in requests(stub.at)"
              :key="pretty(stub)"
              :c="c"
              :request="request"
              :initial="stub.reply"
              @apply="reply => replaceReply(stub.at, reply)"
            />
          </details>
          <span
            v-else
            class="muted-chip"
            data-help-label="编辑录制回复"
            data-help="回放到此处可按实际候选编辑，也可直接切到用例原文修改。"
            >未命中的历史窗口</span
          >
        </article>
      </details>
      <div v-if="step.stops?.length" class="stops-list">
        <div v-for="(stop, index) in step.stops" :key="pretty(stop)" class="stop-row">
          <span>必达 · {{ boundaryName(stop) }}</span>
          <button @click="removeStop(index)">移除</button>
        </div>
      </div>
      <h4>期望与断言{{ step.expect?.evidence?.length ? ' · ' + step.expect.evidence.length : '' }}</h4>
      <details v-for="(e, index) in step.expect?.evidence" :key="index">
        <summary>{{ describe(e) }}</summary>
        <fieldset :disabled="pending?.kind === 'raw'">
          <label v-if="e.kind === 'state'"
            >期望值<input
              aria-label="期望状态值"
              :value="JSON.stringify(e.equals)"
              @change="update(index, 'equals', parse(textValue($event)))"
          /></label>
          <FrameTreeFields v-if="e.kind === 'tree'" :c="c" :value="e" @change="updateJSON(index, $event)" />
          <label v-else-if="'count' in e"
            >期望次数<input
              type="number"
              min="0"
              :value="e.count"
              @change="update(index, 'count', Number(textValue($event)))"
          /></label>
          <template v-if="e.kind === 'event'">
            <label
              >事件核对范围<select
                aria-label="事件核对范围"
                :data-help="e.at?.unit === 'decision' ? '决策窗口可在下方断言原文中调整。' : undefined"
                :value="e.at?.unit ?? 'step'"
                @change="scope(index, textValue($event))"
              >
                <option value="step">本步全部帧</option>
                <option value="frame">仅指定的世界帧</option>
                <option value="round">截至回合末</option>
                <option v-if="e.at?.unit === 'decision'" value="decision">{{ eventScope(c, e.at) }}</option>
              </select></label
            >
            <label
              v-if="e.at?.unit === 'frame'"
              data-help="从本步第一帧开始数。若只关心这一步有没有发生，可选「本步全部帧」。必达停点需单独核对。"
              >步内帧序<input
                type="number"
                min="1"
                step="1"
                :value="e.at.ordinal"
                @change="scope(index, 'frame', Number(textValue($event)))"
            /></label>
            <div v-if="e.match" class="match-chip">筛选 · {{ JSON.stringify(e.match) }}</div>
          </template>
          <template v-if="e.kind === 'knowledge'">
            <div class="match-chip">{{ point(e.at) }}</div>
            <label
              >知识条目<select :value="e.documentId" @change="update(index, 'documentId', textValue($event))">
                <option v-if="!c.knowledge.some(d => d.documentId === e.documentId)" :value="e.documentId">
                  {{ e.documentId }} · 未在投放列表
                </option>
                <option v-for="d in c.knowledge" :key="d.documentId" :value="d.documentId">
                  {{ d.title }} · {{ d.documentId }}
                </option>
              </select></label
            >
            <label
              ><input
                type="checkbox"
                :checked="e.present"
                @change="update(index, 'present', !e.present)"
              />该请求应收到条目</label
            >
          </template>
          <template v-if="e.kind === 'received' || e.kind === 'request'">
            <label>检查原文<input :value="e.text" @input="update(index, 'text', textValue($event))" /></label>
            <label
              ><input type="checkbox" :checked="e.present" @change="update(index, 'present', !e.present)" />
              应当包含</label
            >
          </template>
        </fieldset>
        <details>
          <summary>断言原文</summary>
          <FrameJson kind="evidence" :value="e" @apply="updateJSON(index, $event)" />
        </details>
        <button :disabled="!!pending" @click="remove(index)">移除断言</button>
      </details>
      <details v-if="Object.keys(legacy).length">
        <summary>整回合检查</summary>
        <pre>{{ pretty(legacy) }}</pre>
        <button @click="emit('raw')">编辑用例原文</button>
      </details>
      <details>
        <summary data-help="为此步骤设置预期结果。保存后严格回放，实际结果不符时会标出失败。">添加断言</summary>
        <select aria-label="断言类型" v-model="mode">
          <option v-for="(name, id) in modes" :key="id" :value="id">{{ name }}</option>
        </select>
        <label v-if="mode === 'received' || mode === 'state'"
          >角色<select v-model="reader">
            <option v-for="a in c.characters" :key="a.id" :value="a.id">{{ a.name }}</option>
          </select></label
        >
        <FrameTreeFields v-if="mode === 'tree'" :c="c" :value="treeDraft" @change="treeDraft = $event" />
        <label v-if="mode === 'frames'">帧数<input type="number" min="0" v-model.number="count" /></label>
        <template v-if="mode === 'state'">
          <label
            >状态<select v-model="key">
              <option value="">选择状态</option>
              <option v-for="row in c.statuses" :key="row.key" :value="row.key">
                {{ row.label }} · {{ row.owner === 'public' ? '世界' : '个人' }}
              </option>
            </select></label
          >
          <label
            >读取视角<select v-model="as">
              <option value="truth">世界真值</option>
              <option v-for="a in c.characters" :key="a.id" :value="a.id">{{ a.name }}</option>
            </select></label
          >
          <label>期望值<input v-model="expected" placeholder="数字、true 或文本" /></label>
        </template>
        <template v-if="mode === 'request' || mode === 'received' || mode === 'knowledge'">
          <label v-if="mode === 'received'"
            >核对位置<select v-model="source">
              <option value="authorized">授权观察</option>
              <option value="observation">实际投递</option>
              <option value="message">直接消息</option>
              <option value="player-ui" v-if="reader === c.playerId">玩家界面投影</option>
            </select></label
          >
          <template v-else>
            <select v-if="windows.length" aria-label="决策窗口" v-model.number="number">
              <option v-for="(a, i) in windows" :value="i" :key="i">{{ actor(c, a.actorId) }} · {{ point(a) }}</option>
            </select>
            <div v-else class="muted-chip">需先录制至少一次角色请求以选取决策窗口</div>
          </template>
          <label v-if="mode === 'knowledge'"
            >知识条目<select v-model="documentId">
              <option value="">请选择已投放的知识</option>
              <option v-for="d in c.knowledge" :value="d.documentId" :key="d.documentId">
                {{ d.title }} · {{ d.documentId }}
              </option>
            </select></label
          >
          <input v-else v-model="phrase" aria-label="检查原文" placeholder="核对请求或收件原文片段" />
          <label data-help="取消勾选可断言未包含；缺少请求或收件证据时，负向断言也不会通过。"
            ><input type="checkbox" v-model="present" />应当包含</label
          >
        </template>
        <button :disabled="!ready" data-help="加入当前步骤断言列表（缺少证据时负向断言也不会通过）。" @click="mark">
          加入本步
        </button>
      </details>
      <div v-if="selection?.branch === 'main'" class="rail branch-bar">
        <button
          :disabled="!!pending"
          data-help="保留此前的步骤，先添加一条分支发言。要试走其他活动选择或世界操作，请在回合结束时分叉或恢复快照，再将续录加入分支。"
          @click="branch"
        >
          从此步后增加分支
        </button>
      </div>
    </section>
  </div>
</template>
<style scoped>
.case-editor {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.stub-head {
  font-size: 13px;
  font-weight: 600;
  color: #dce7f5;
}
.stops-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 6px 0;
}
.stop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 4px;
  background: #1f252e;
  font-size: 12px;
}
.match-chip,
.muted-chip {
  font-size: 12px;
  color: var(--work-muted, #9fb0c3);
  margin: 4px 0;
}
.branch-bar {
  margin-top: 10px;
}
</style>
