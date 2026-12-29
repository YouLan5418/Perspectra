<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RunRef, RunDecision, RunDelivery, CasePoint, RunEntry } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { sameStep, stepAudience, actor, point, rowTitle, type Mark } from './frame-model.ts'

const props = defineProps<{
  c: TestBook['candidates']
  step: RunRef
  decisions: RunDecision[]
  deliveries: RunDelivery[]
  entries: RunEntry[]
  allowMark: boolean
}>()
const emit = defineEmits<{ mark: [rows: Mark[]]; visit: [entry: RunEntry] }>()
const choice = ref('')
const audience = computed(() => stepAudience(props.deliveries, props.step, props.c.playerId))
const projection = computed(() => audience.value?.projection)
const documentId = computed(
  () => props.c.knowledge.find(d => d.documentId === choice.value)?.documentId ?? props.c.knowledge[0]?.documentId,
)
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
  [requests, documentId],
  ([current, id]) => {
    entries.value = current.map(({ prepared: { at, context, knowledgeDocumentIds } }) => {
      const docs = context.availability === 'captured' ? knowledgeDocumentIds : undefined
      if (!docs || !id) return { at }
      const delivered = docs.includes(id)
      return { at, delivered, expected: delivered }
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
    <summary>知识投递 · {{ step.stepId }} · {{ requests.length }} 次普通请求</summary>
    <label
      >核对条目<select
        aria-label="核对知识条目"
        :value="documentId"
        @change="choice = ($event.target as HTMLSelectElement).value"
      >
        <option v-for="d in c.knowledge" :key="d.documentId" :value="d.documentId">
          {{ d.title }} · {{ d.documentId }}
        </option>
      </select></label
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
    <p v-if="requests.length">只核对本步实际请求的知识清单。预期按实测预填，请逐人核对，缺少证据的角色不计入。</p>
    <button :disabled="!allowMark || !marks.length" @click="emit('mark', marks)">加入本步投递断言</button>
    <small v-if="!allowMark">回合结束后，从实测生成用例即可添加。</small>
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
.knowledge-check summary {
  cursor: pointer;
  color: #b7e9db;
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
