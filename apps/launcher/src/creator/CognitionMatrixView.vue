<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'
import type { knowledgeBook } from '../../../host/src/editor/knowledge.ts'
import type { worldSetup } from '../../../host/src/editor/world-setup.ts'
import { editorRequest } from './editor-api.ts'
import { readStates, type Destination } from './state-hub.ts'
import { boundaryNames, cognitionRows, columns, summarizeEvidence, type Column } from './cognition-matrix.ts'

const props = defineProps<{ records: WorldRecord[]; refresh: () => Promise<void> }>()
const emit = defineEmits<{ open: Destination; inspect: [] }>()
const loading = ref(true)
const warnings = ref<string[]>([])
const search = ref('')
const selected = ref('')
const column = ref<Column>()
const rows = shallowRef<ReturnType<typeof cognitionRows>>([])
const filtered = computed(() =>
  rows.value.filter(r =>
    (r.actor.name + ' ' + r.actor.id + ' ' + r.place).toLowerCase().includes(search.value.trim().toLowerCase()),
  ),
)
const current = computed(() => filtered.value.find(r => r.actor.id === selected.value) ?? filtered.value[0])
const visibleColumns = computed(() => (column.value ? [column.value] : (Object.keys(columns) as Column[])))
const empty = { scene: '场外 · 无活跃场景', items: '无同地物品', knowledge: '无条目', variables: '无公共变量' }
const controller = new AbortController()
async function load(refreshRecords = false) {
  warnings.value = []
  loading.value = true
  rows.value = []
  const signal = controller.signal
  const [knowledge, world, states, records] = await Promise.allSettled([
    editorRequest<ReturnType<typeof knowledgeBook>>('knowledge', { includeDocuments: true }, undefined, signal),
    editorRequest<ReturnType<typeof worldSetup>>('world-setup', { kind: 'world' }, undefined, signal),
    readStates(signal),
    refreshRecords ? props.refresh() : undefined,
  ])
  if (signal.aborted) return
  if (records.status === 'rejected') warnings.value.push('角色与场景刷新失败，沿用上次记录 · ' + records.reason.message)
  if (knowledge.status === 'rejected') warnings.value.push('知识库读取失败 · ' + knowledge.reason.message)
  if (world.status === 'rejected') warnings.value.push('开局事实读取失败 · ' + world.reason.message)
  if (states.status === 'rejected') warnings.value.push('公共变量读取失败 · ' + states.reason.message)
  else warnings.value.push(...states.value.warnings)
  rows.value = cognitionRows(
    props.records,
    knowledge.status === 'fulfilled' ? knowledge.value.rows : [],
    world.status === 'fulfilled' ? world.value.config : {},
    states.status === 'fulfilled' ? states.value.rows : [],
  )
  loading.value = false
}
onMounted(() => load())
onBeforeUnmount(() => controller.abort())
function inspect(id: string, key?: Column) {
  selected.value = id
  column.value = key
  emit('inspect')
}
</script>
<template>
  <section class="aggregate" aria-label="认知隔离总览">
    <header>
      <h1>认知隔离总览</h1>
      <button :disabled="loading" @click="load(true)">刷新</button>
    </header>
    <p>同场依据已启用场景的参与名单。物品按开局归属和容器状态预览，后续变化和实际知识投递请在世界帧中核对。</p>
    <div class="filters">
      <input type="search" v-model="search" aria-label="筛选矩阵角色" placeholder="按角色、ID 或初始地点筛选" /><small
        >{{ filtered.length }} 名角色</small
      >
    </div>
    <p v-if="warnings.length" class="warning">以下来源需要核对，矩阵只统计已读取的声明。</p>
    <p v-for="warning in warnings" :key="warning" class="warning">{{ warning }}</p>
    <p v-if="loading" role="status">正在汇总开局设置…</p>
    <p v-else-if="!filtered.length">没有符合条件的角色。</p>
    <div v-else class="matrix-scroll">
      <table aria-label="开局认知矩阵">
        <thead>
          <tr>
            <th>角色 / 初始地点</th>
            <th v-for="(label, key) in columns" :key="key">{{ label }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in filtered" :key="row.actor.id" :class="{ chosen: row === current }">
            <th scope="row">
              <button :aria-pressed="row === current && !column" @click="inspect(row.actor.id)" :title="row.actor.id">
                <b>{{ row.actor.name }}</b> {{ row.player ? '· 玩家' : '' }}<small>{{ row.place }}</small>
              </button>
            </th>
            <td v-for="(label, key) in columns" :key="key">
              <button
                :aria-label="row.actor.name + ' · ' + label"
                :aria-pressed="current === row && column === key"
                @click="inspect(row.actor.id, key)"
              >
                <template v-if="row.cells[key].length">
                  <span v-for="c in summarizeEvidence(row.cells[key])" :key="c.status" :class="c.status"
                    >{{ boundaryNames[c.status] }} {{ c.count }}</span
                  >
                </template>
                <small v-else>{{
                  warnings.length && (key === 'knowledge' || key === 'variables') ? '未读到声明' : empty[key]
                }}</small>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <Teleport defer to="#studio-evidence">
      <div v-if="current" class="matrix-evidence">
        <h3>{{ current.actor.name }} · {{ current.player ? '玩家' : '角色' }}</h3>
        <p>{{ current.place }} · {{ current.actor.id }}</p>
        <button @click="emit('open', 'character', current.actor.id)">打开角色档案</button>
        <button @click="emit('open', 'knowledge', current.actor.id)">按读者查看知识</button>
        <section v-for="key in visibleColumns" :key="key">
          <h4>{{ columns[key] }} · {{ current.cells[key].length }}</h4>
          <p v-if="key === 'items'">同地不会自动看见他人保管的物品。能看见也不代表有权取用，具体操作由玩法规则裁定。</p>
          <p v-if="!current.cells[key].length">
            {{ warnings.length && (key === 'knowledge' || key === 'variables') ? '未读到声明' : empty[key] }}
          </p>
          <button
            v-for="item in current.cells[key]"
            :key="JSON.stringify([item.target, item.label])"
            @click="emit('open', ...item.target)"
          >
            <span :class="item.status">{{ boundaryNames[item.status] }}</span> · {{ item.label }}
            <small>{{ item.reason }}</small>
          </button>
        </section>
      </div>
      <p v-else>{{ loading ? '正在读取…' : '请选择一个角色。' }}</p>
    </Teleport>
  </section>
</template>
<style scoped>
.matrix-scroll {
  overflow: auto;
  border: 1px solid var(--work-line);
  border-radius: 6px;
}
table {
  width: 100%;
  min-width: 610px;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
}
td,
th {
  padding: 4px;
  text-align: left;
  border-bottom: 1px solid var(--work-line);
  font-size: 12px;
}
thead th {
  background: var(--bar);
  padding: 10px;
}
tbody th {
  position: sticky;
  left: 0;
  background: var(--panel);
}
.chosen,
.chosen th {
  background: #22394c;
}
.workbook table button:not(.port) {
  width: 100%;
  height: 100%;
  text-align: left;
  min-height: 56px;
  overflow-wrap: anywhere;
}
.workbook table button:not(.port):not(:hover):not([aria-pressed='true']) {
  background: transparent !important;
  border-color: transparent !important;
}
table span,
table small,
.matrix-evidence small {
  display: block;
}
.workbook table button[aria-pressed='true'] :is(span, small) {
  color: white !important;
}
.matrix-evidence h4 {
  margin-bottom: 4px;
}
.workbook .matrix-evidence section button {
  width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
}
.matrix-evidence .known,
table .known {
  color: #8de1b4;
}
.matrix-evidence .seen,
table .seen {
  color: #a4d5ff;
}
.matrix-evidence .conditional,
table .conditional,
.matrix-evidence .review,
table .review {
  color: #ffd393;
}
.matrix-evidence .isolated,
table .isolated {
  color: #b7beca;
}
</style>
