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
  <details class="knowledge-check">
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
            ? '先完成本回合并取得可编辑用例。'
            : !marks.length
              ? '没有包含该条目投递证据的请求。'
              : '把本步每次请求的预期加入用例，保存并回放后才会验证。'
        "
        :disabled="!allowMark || !marks.length"
        @click="emit('mark', marks)"
        v-text="'加入本步投递断言'"
      ></button>
      <span>{{ marks.length }} / {{ requests.length }} 次请求可核对</span>
    </div>
    <small v-if="!allowMark && requests.length">回合结束后，从实测生成用例即可添加。</small>
    <small v-if="requests.length">左侧显示实测结果，右侧用于添加断言，预期按实测预填。</small>
    <small v-if="entries.some(r => r.expected !== r.delivered)" class="edited"
      >您已修改预期。加入断言前，请核对角色和请求窗口。</small
    >
    <div v-for="(row, i) in entries" :key="i" class="entry">
      <span
        ><b>{{ actor(c, row.at.actorId) }}</b> ·
        {{ row.delivered === undefined ? '证据不足' : row.delivered ? '已投递' : '未投递'
        }}<small>{{ point(row.at) }}</small></span
      >
      <label v-if="row.expected !== undefined" class="expect"
        ><input
          type="checkbox"
          v-model="row.expected"
          :aria-label="actor(c, row.at.actorId) + ' ' + point(row.at) + ' 应收到'"
        />{{ row.expected ? '应收到' : '应未收到' }}</label
      >
    </div>
    <p v-if="absent.length">{{ absent.map(a => a.name).join('、') }} 未发起普通请求。</p>
    <p v-if="audience?.observers.length">
      本步玩家公开发言观察记录 · {{ audience.observers.map(id => actor(c, id)).join('、') }}
    </p>
    <p v-if="projection">
      本步玩家画面 · 序号 {{ projection.seq
      }}<template v-if="projection.location"> · {{ projection.location }}</template> ·
      {{ projection.names.length ? '可选对话对象 · ' + projection.names.join('、') : '没有可选对话对象' }}
      <small v-if="!projection.names.length && absent.length"
        >如果预期能对话，核对「世界地图」中该地点的互动场景。空地点可选「启用到达场景」。</small
      >
    </p>
    <template v-if="treeActions.length">
      <p>这些决策由行为树处理，不调用角色模型。</p>
      <button class="row" v-for="entry in treeActions" :key="entry.index" @click="emit('visit', entry)">
        {{ rowTitle(entry, c) }} · 查看选择依据
      </button>
    </template>
    <p v-if="absent.length">
      没有请求就不能判断知识是否投递。请查「角色自主机会」的触发条件、地点和回合间隔。有行为树的角色可在未命中时转回原方式决策。
    </p>
  </details>
</template>
<style scoped>
.knowledge-check {
  margin: 6px 0;
  background: #29363a;
  border: 1px solid #475d60;
  border-radius: 6px;
  padding: 6px 9px;
}
.knowledge-check[open] {
  max-height: min(26rem, 48vh);
  overflow: auto;
  scroll-padding-block-start: 4.6rem;
}
.knowledge-check .edited {
  color: #ffce88 !important;
}
.knowledge-check summary {
  background: #29363a;
  position: sticky;
  z-index: 1;
  top: -6px;
  cursor: pointer;
  color: #b7e9db;
}
.knowledge-check:not([open]) summary .unselected {
  display: none;
}
.knowledge-check summary strong {
  display: block;
  color: #e5fcf6;
  font-size: 0.95rem;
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
  font-size: 13px;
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
  gap: 6px;
  margin: 6px 0;
}
.entry {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 7px 0;
  border-bottom: 1px solid #405050;
}
.entry small {
  display: block;
}
.entry .expect {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
</style>
