<script setup lang="ts">
import { computed, ref } from 'vue'
import { ListTree, Search } from '@lucide/vue'
import type { CreatorInspectionSnapshot } from '../../../host/src/runtime/creator-inspection.ts'
import { asRecord, readable, text } from './format.ts'
import { observationSummary } from './model.ts'
import OperationProjection from './OperationProjection.vue'
import { useCreatorStore } from './store.ts'

const props = defineProps<{
  character: NonNullable<CreatorInspectionSnapshot['character']>
  hasSavedRequest: boolean
}>()
const emit = defineEmits<{ request: [] }>()
const store = useCreatorStore()
const search = ref('')
const rows = computed(() => {
  const view = props.character.currentView
  const entries = [
    ...view.observations.map(item => ({
      id: item.id,
      seq: item.sourceSeq,
      label: '观察',
      value: item.value,
      content: asRecord(item.value).content ?? item.value,
    })),
    ...view.selfObservations.map(item => ({
      id: item.observationId,
      seq: item.sourceSeq,
      label: '自身观察',
      value: item.content,
      content: item.content,
    })),
    ...view.goals.map(item => ({
      id: item.id,
      seq: item.sourceSeq,
      label: '目标',
      value: item.value,
      content: item.value,
    })),
    ...view.claims.map(item => ({
      id: item.id,
      seq: item.sourceSeq,
      label: '认识',
      value: item.value,
      content: item.value,
    })),
  ]
  // 只概括当前角色授权值。不要从创作者能看的完整事件或玩家原文中补写内容。
  return entries
    .map(item => {
      const content = asRecord(item.content)
      const limited =
        content.contentVisibility === 'occurrence_only' || asRecord(item.value).contentVisibility === 'occurrence_only'
      const summary = limited
        ? '只知道发生了一次互动，看不到内容'
        : typeof item.content === 'object' && item.content !== null
          ? text(content.intent) || observationSummary(content, store.names)
          : readable(item.content)
      return { ...item, limited, summary: summary || '查看原始记录' }
    })
    .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))
})
const filtered = computed(() => {
  const q = search.value.trim().toLocaleLowerCase()
  return q
    ? rows.value.filter(r =>
        [r.label, r.summary, r.seq ? '#' + r.seq : ''].some(s => s.toLocaleLowerCase().includes(q)),
      )
    : rows.value
})
const keys = computed(() => new Set(store.trace.map(n => n.key)))
</script>

<template>
  <section class="cr-observations">
    <div class="cr-observation-head">
      <strong>当前可见 · {{ rows.length }} 条</strong>
      <span class="cr-muted">截至 #{{ character.currentView.asOfWorldSeq }}</span>
    </div>
    <p class="cr-muted">
      这里只列出角色当前获准查看的内容。
      <button v-if="character.latestRequest" class="cr-button tiny" @click="emit('request')">
        最近请求<span v-if="character.latestRequest.asOfWorldSeq != null"
          >基于 #{{ character.latestRequest.asOfWorldSeq }}</span
        >
      </button>
      <button v-else-if="hasSavedRequest" class="cr-button tiny" @click="emit('request')">查看已保存请求</button>
      <template v-else-if="!store.captureEnabled">可在「模型请求」中启用采集。</template>
    </p>
    <OperationProjection
      v-if="character.operationProjection && !store.pollError && !store.error"
      :projection="character.operationProjection"
      :head="store.world?.headSeq ?? character.currentView.asOfWorldSeq"
    />
    <label v-if="rows.length" class="cr-search">
      <Search :size="14" />
      <input
        v-model="search"
        type="search"
        class="cr-input"
        placeholder="查找台词、目标或序号"
        aria-label="查找当前角色的观察"
      />
    </label>
    <article v-for="row in filtered" :key="row.label + row.id" class="cr-observation">
      <header>
        <strong>{{ row.label }}</strong>
        <span v-if="row.seq">#{{ row.seq }}</span>
        <span v-if="row.limited" class="cr-tag warn">仅知发生</span>
        <button
          v-if="row.seq && keys.has('e' + row.seq)"
          class="cr-button tiny"
          :aria-label="'在轨迹中定位第' + row.seq + '条事件'"
          @click="store.reveal('trace', 'e' + row.seq)"
        >
          <ListTree :size="13" />定位轨迹
        </button>
      </header>
      <p>{{ row.summary }}</p>
      <details v-if="!row.limited">
        <summary>原始记录</summary>
        <pre>{{ JSON.stringify(row.value, null, 2) }}</pre>
      </details>
    </article>
    <p v-if="!filtered.length" class="cr-empty">
      {{ rows.length ? '没有匹配的内容。' : '当前视图没有已授权的观察、目标或认识。' }}
    </p>
  </section>
</template>
<style scoped>
.cr-observation-head,
.cr-observation header {
  display: flex;
  align-items: center;
  gap: 8px;
}
.cr-observation-head {
  justify-content: space-between;
}
.cr-observations > p {
  margin: 5px 0 10px;
}
.cr-observations .cr-search {
  width: 100%;
  margin-bottom: 10px;
}
.cr-observation {
  padding: 10px 0 12px;
  border-top: 1px solid var(--cr-line-2);
}
.cr-observation header {
  font-size: 12px;
  color: var(--cr-faint);
}
.cr-observation header strong {
  color: var(--cr-blue);
  font-weight: 500;
}
.cr-observation header button {
  margin-left: auto;
}
.cr-observation p {
  margin: 7px 0;
  line-height: 1.7;
  white-space: pre-wrap;
}
.cr-observation summary {
  font-size: 12px;
  color: var(--cr-faint);
}
.cr-observation summary:hover {
  color: var(--cr-text);
}
.cr-observation pre {
  padding: 8px;
  margin: 6px 0 0;
  font: 12px/1.6 var(--cr-mono);
  background: var(--cr-panel);
}
</style>
