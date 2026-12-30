<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RunRef, RunDecision, RunCheck, RunDelivery, CasePoint, RunEntry } from '@perspectra/sdk/debug'
import { configObject } from '@perspectra/world-pack/editor-config'
import type { TestBook } from './scenario-model.ts'
import { sameStep, samePoint, stepAudience, actor, point, rowTitle, type Mark } from './frame-model.ts'

const props = defineProps<{
  c: TestBook['candidates']
  step: RunRef
  decisions: RunDecision[]
  deliveries: RunDelivery[]
  entries: RunEntry[]
  checks?: RunCheck[]
  allowMark: boolean
  expanded?: boolean
}>()
const emit = defineEmits<{ mark: [rows: Mark[]]; visit: [entry: RunEntry] }>()
const choice = ref<{ step: RunRef; id: string }>()
// Use only checks in the observed run and path. A test being edited in
// the other pane may have a different route, case or document entirely.
const checked = computed(() => {
  const ids = new Set<string>()
  for (const check of props.checks ?? []) {
    if (check.kind !== 'knowledge' || !sameStep(check.step, props.step) || check.expected.availability !== 'captured')
      continue
    const { kind, documentId } = configObject(check.expected.value)
    if (
      kind === 'knowledge' &&
      typeof documentId === 'string' &&
      props.c.knowledge.some(d => d.documentId === documentId)
    )
      ids.add(documentId)
  }
  return [...ids]
})
function choose(id: string) {
  choice.value = { step: props.step, id }
}
const audience = computed(() => stepAudience(props.deliveries, props.step, props.c.playerId))
const projection = computed(() => audience.value?.projection)
const selected = computed(() => {
  const explicit = choice.value
  const preferred = explicit && sameStep(props.step, explicit.step) ? explicit.id : (checked.value[0] ?? explicit?.id)
  return props.c.knowledge.find(d => d.documentId === preferred) ?? props.c.knowledge[0]
})
const documentId = computed(() => selected.value?.documentId)
const requests = computed(() =>
  props.decisions.filter(({ prepared }) => sameStep(prepared.step, props.step) && !prepared.at.purpose),
)
const absent = computed(() =>
  props.c.characters.filter(
    person =>
      person.id !== props.c.playerId && !requests.value.some(({ prepared }) => prepared.at.actorId === person.id),
  ),
)
// Tree actions need no model request. Don't infer a negative knowledge
// result from them or speculate why another actor didn't take a turn.
const treeActions = computed(() =>
  props.entries.filter(
    e =>
      e.kind === 'tree' &&
      sameStep(e.step, props.step) &&
      e.outcome !== 'skip' &&
      e.outcome !== 'model' &&
      absent.value.some(a => a.id === e.characterId),
  ),
)
type Row = { at: CasePoint; delivered?: boolean; expected?: boolean }
const entries = ref<Row[]>([])
watch(
  [requests, documentId, () => props.step] as const,
  ([current, id, step], [, oldId, previous]) => {
    // Refresh replaces the request array. Preserve explicit expectations
    // only for a matching point, document and step in this keyed run.
    const keep = previous && sameStep(step, previous) && oldId === id ? entries.value : []
    entries.value = current.map(({ prepared: { at, context, knowledgeDocumentIds } }) => {
      const docs = context.availability === 'captured' ? knowledgeDocumentIds : undefined
      if (!docs || !id) return { at }
      const delivered = docs.includes(id)
      const chosen = keep.find(r => samePoint(r.at, at) && r.expected !== r.delivered)
      return { at, delivered, expected: chosen?.expected ?? delivered }
    })
  },
  { immediate: true },
)
const marks = computed<Mark[]>(() => {
  const id = documentId.value
  if (!id) return []
  return entries.value.flatMap(({ at, expected }) =>
    expected === undefined
      ? []
      : [
          {
            step: props.step,
            check: { kind: 'knowledge', at: { ...at }, documentId: id, present: expected },
          },
        ],
  )
})
</script>
<template>
  <details class="knowledge-check" :class="{ expanded }" :open="expanded || undefined">
    <summary data-help="只列本步实际发出的普通角色请求。没有请求时无法判断是否投递。">
      知识投递 · {{ step.stepId }} · {{ requests.length }} 次普通请求
      <strong v-if="selected" :class="{ unselected: !checked.includes(selected.documentId) }">{{
        selected.title || selected.documentId
      }}</strong>
    </summary>
    <div v-if="checked.length" class="checked-docs">
      <span>本步核对 {{ checked.length }} 条知识</span>
      <template v-if="checked.length > 1 || !documentId || !checked.includes(documentId)">
        <button type="button" v-for="id in checked" :key="id" :aria-pressed="documentId === id" @click="choose(id)">
          {{ c.knowledge.find(d => d.documentId === id)?.title || id }}
        </button>
      </template>
    </div>
    <label
      >核对条目<select
        aria-label="核对知识条目"
        :value="documentId"
        @change="choose(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="d in c.knowledge" :key="d.documentId" :value="d.documentId">
          {{ d.title }} · {{ d.documentId }}
        </option>
      </select></label
    >
    <div class="assertions">
      <button
        :data-help="
          !allowMark
            ? '先完成本回合，从实测生成可编辑用例后再加入断言。'
            : !marks.length
              ? '没有包含该条目投递证据的请求。'
              : '按下方右侧勾选的预期（默认同实测）批量加入本步断言，保存并回放后生效。'
        "
        :disabled="!allowMark || !marks.length"
        @click="emit('mark', marks)"
        v-text="'加入本步投递断言'"
      ></button>
      <span
        class="ratio"
        tabindex="0"
        data-help-label="知识投递核对说明"
        data-help="每行左侧显示实测结果，右侧勾选框设置断言预期（默认按实测预填）。"
        >{{ marks.length }} / {{ requests.length }} 可核对</span
      >
    </div>
    <div v-if="entries.some(r => r.expected !== r.delivered)" class="edited-banner">
      已修改预期 · 加入断言前请核对角色和窗口
    </div>
    <div v-for="(row, i) in entries" :key="i" class="entry">
      <span class="entry-main" :data-help-label="actor(c, row.at.actorId)" :data-help="point(row.at)">
        <b>{{ actor(c, row.at.actorId) }}</b>
        <span class="delivery-tag" :data-state="row.delivered === undefined ? 'none' : row.delivered ? 'yes' : 'no'">{{
          row.delivered === undefined ? '证据不足' : row.delivered ? '已投递' : '未投递'
        }}</span>
        <span class="win-tag">{{ point(row.at) }}</span>
      </span>
      <label v-if="row.expected !== undefined" class="expect"
        ><input
          type="checkbox"
          v-model="row.expected"
          :aria-label="actor(c, row.at.actorId) + ' ' + point(row.at) + ' 应收到'"
        />{{ row.expected ? '应收到' : '应未收到' }}</label
      >
    </div>
    <div
      v-if="absent.length"
      class="meta-row"
      tabindex="0"
      data-help-label="未发起普通请求排查"
      data-help="没有请求就不能判断知识是否投递。请查「角色自主机会」的触发条件、地点和回合间隔。有行为树的角色可在未命中时转回原方式决策。"
    >
      未发起普通请求 · {{ absent.map(a => a.name).join('、') }}
    </div>
    <div v-if="audience?.observers.length" class="meta-row">
      本步玩家公开发言观察记录 · {{ audience.observers.map(id => actor(c, id)).join('、') }}
    </div>
    <div
      v-if="projection"
      class="meta-row"
      :tabindex="!projection.names.length && absent.length ? 0 : undefined"
      :data-help-label="!projection.names.length && absent.length ? '无对话对象排查' : undefined"
      :data-help="
        !projection.names.length && absent.length
          ? '如果预期能对话，核对「世界地图」中该地点的互动场景。空地点可选「启用到达场景」。'
          : undefined
      "
    >
      玩家画面 #{{ projection.seq }}<template v-if="projection.location"> · {{ projection.location }}</template> ·
      {{ projection.names.length ? '可选对话对象 · ' + projection.names.join('、') : '没有可选对话对象' }}
    </div>
    <div v-if="treeActions.length" class="tree-fallback">
      <div
        class="tree-label"
        data-help-label="行为树决策"
        data-help="这些决策由行为树直接处理，未调用角色模型，因此无知识投递请求。"
      >
        行为树决策（不调模型）
      </div>
      <button class="row" v-for="entry in treeActions" :key="entry.index" @click="emit('visit', entry)">
        {{ rowTitle(entry, c) }} · 查看选择依据
      </button>
    </div>
  </details>
</template>
<style scoped>
.knowledge-check {
  margin: 0;
  background: #232d33;
  border: 1px solid #3c4f54;
  border-radius: 6px;
  padding: 6px 10px;
}
.knowledge-check.expanded {
  border: 0;
  background: transparent;
  padding: 0;
}
.knowledge-check:not(.expanded)[open] {
  max-height: min(26rem, 48vh);
  overflow: auto;
  scroll-padding-block-start: 4.6rem;
}
.knowledge-check summary {
  background: inherit;
  position: sticky;
  z-index: 1;
  top: 0;
  cursor: pointer;
  color: #b7e9db;
  font-size: 13px;
}
.knowledge-check.expanded > summary {
  position: static;
  padding: 0 0 6px;
  border-bottom: 1px solid #37434d;
  margin-bottom: 8px;
}
.knowledge-check:not([open]) summary .unselected {
  display: none;
}
.knowledge-check summary strong {
  display: block;
  color: #e5fcf6;
  font-size: 14px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.checked-docs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin: 5px 0;
  color: #b5cfcf;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.checked-docs [aria-pressed='true'] {
  color: #ccfff0;
  border-color: #6db6a6;
  background: #294d49;
}
.assertions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 6px 0;
}
.ratio {
  font-size: 12px;
  color: #9cb4c5;
  font-variant-numeric: tabular-nums;
  cursor: help;
}
.edited-banner {
  font-size: 12px;
  color: #ffce88;
  background: #3d3120;
  border-radius: 4px;
  padding: 3px 7px;
  margin: 4px 0;
}
.entry {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  border-bottom: 1px solid #344149;
  font-size: 13px;
}
.entry-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
}
.delivery-tag {
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 3px;
  background: #263541;
  color: #b5cbe0;
}
.delivery-tag[data-state='yes'] {
  background: #1d3c34;
  color: #8ee0c1;
}
.delivery-tag[data-state='no'] {
  background: #3b2a2d;
  color: #f3b0aa;
}
.win-tag {
  font-size: 11px;
  color: #8fa3b8;
}
.entry .expect {
  display: flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  margin: 0 !important;
  font-size: 12px;
}
.meta-row {
  font-size: 12px;
  color: #a9bacb;
  padding: 5px 0 2px;
  line-height: 1.5;
}
.meta-row[data-help] {
  cursor: help;
  text-decoration: underline dotted #60758b;
  text-underline-offset: 3px;
}
.tree-fallback {
  margin-top: 6px;
}
.tree-label {
  font-size: 12px;
  color: #d8c398;
  margin-bottom: 4px;
}
</style>
