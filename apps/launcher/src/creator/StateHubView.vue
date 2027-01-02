<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Pin, ArrowUpRight } from '@lucide/vue'
import type { StateReferenceReport } from '../../../host/src/editor/state-references.ts'
import { editorRequest } from './editor-api.ts'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'
import {
  filterStates,
  readStates,
  referenceTarget,
  scopes,
  stateDescription,
  type Destination,
  type StateRow,
} from './state-hub.ts'
import { sectionLabels } from './studio-navigation.ts'
import StateReferenceList from './StateReferenceList.vue'

const emit = defineEmits<{
  inspect: []
  pin: [states: StateRow[]]
  open: Destination
  activity: [key: string, choice: string, field: string, reference: string]
  test: [id: string, position: number]
}>()
const props = defineProps<{ records?: readonly WorldRecord[] }>()
const rows = shallowRef<StateRow[]>([])
const warnings = ref<string[]>([])
const loading = ref(true)
const scope = ref<keyof typeof scopes | ''>('')
const search = ref('')
const selected = ref('')
const results = computed(() => filterStates(rows.value, scope.value, search.value))
const current = computed(() => results.value.find(row => row.id === selected.value) ?? results.value[0])
const report = shallowRef<StateReferenceReport>()
const error = ref('')
const controller = new AbortController()
async function load() {
  loading.value = true
  rows.value = []
  warnings.value = []
  try {
    const snapshot = await readStates(controller.signal, props.records ?? [])
    if (controller.signal.aborted) return
    rows.value = snapshot.rows
    warnings.value = snapshot.warnings
  } catch (e) {
    if (!controller.signal.aborted) warnings.value = [(e as Error).message]
  } finally {
    loading.value = false
  }
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
watch(current, async (row, _, cleanup) => {
  error.value = ''
  report.value = undefined
  if (!row?.query) return
  const request = new AbortController()
  cleanup(() => request.abort())
  try {
    const result = await editorRequest<StateReferenceReport>('state-references', row.query, undefined, request.signal)
    if (!request.signal.aborted) report.value = result
  } catch (e) {
    if (!request.signal.aborted) error.value = (e as Error).message
  }
})
function select(row: StateRow) {
  selected.value = row.id
  emit('inspect')
}
function follow(r: StateReferenceReport['references'][number]) {
  const query = current.value?.query
  if (!query) return
  if (r.section === 'activity' && r.choice) emit('activity', r.id, r.choice, r.field, query.kind + '/' + query.id)
  else if (r.section === 'test')
    emit('test', r.id.replace(/\.json$/u, ''), Number(/^steps\/(\d+)\//u.exec(r.field)?.[1] ?? 0))
  else {
    const target = referenceTarget(r)
    if (target) emit('open', ...target)
  }
}
</script>
<template>
  <section class="aggregate" aria-label="统一状态中心">
    <header>
      <h1>统一状态中心</h1>
      <button :disabled="loading" @click="load">刷新</button>
      <button :disabled="!rows.length" @click="emit('pin', rows)"><Pin />钉住全部状态</button>
    </header>
    <p>这里显示工程声明和草稿初值。选中状态可查看读写位置，实际取值请在世界帧中核对。</p>
    <div class="filters">
      <select v-model="scope" aria-label="状态作用域">
        <option value="">全部作用域</option>
        <option v-for="(label, key) in scopes" :key="key" :value="key">{{ label }}</option>
      </select>
      <input v-model="search" type="search" placeholder="搜索状态名、标识或来源" aria-label="搜索状态" />
      <small>{{ results.length }} / {{ rows.length }}</small>
    </div>
    <p v-for="warning in warnings" :key="warning" class="warning">{{ warning }}</p>
    <p v-if="loading" role="status">正在读取状态声明…</p>
    <p v-else-if="!results.length">
      {{ rows.length ? '没有匹配的状态。' : '尚未读到状态声明。' }}
      <button @click="emit('open', 'rules', undefined, 'variable')">编辑世界变量</button>
      <button @click="emit('open', 'interactions', undefined, 'variables')">编辑交互变量</button>
    </p>
    <div v-else class="state-list">
      <button v-for="r in results" :key="r.id" :aria-pressed="current === r" @click="select(r)">
        <span
          ><b>{{ r.label }}</b
          ><code>{{ r.id }}</code></span
        >
        <span
          >{{ scopes[r.scope] }}<small>{{ r.source }}</small></span
        >
        <span>{{ stateDescription(r) }}</span>
      </button>
    </div>
    <Teleport defer to="#studio-evidence">
      <div v-if="current" class="state-evidence" :key="current.id">
        <h3>{{ current.label }}</h3>
        <p>{{ scopes[current.scope] }} · {{ current.source }}</p>
        <p>{{ stateDescription(current) }}</p>
        <button class="primary" @click="emit('open', ...current.target)">
          <ArrowUpRight />打开{{ sectionLabels[current.target[0]] }}
        </button>
        <template v-if="current.component">
          <h4>静态组件绑定</h4>
          <p>
            来源模块 {{ current.component.moduleId }} · v{{ current.component.moduleVersion }} ·
            {{ current.component.sourceId }}。这是作者声明的适用范围，不表示运行时已有组件值，也不推断脚本动态访问。
          </p>
          <p>
            目标可见时开局已知：{{ current.component.alwaysKnown ? '是' : '否' }} · 玩家真值声明：{{
              current.component.playerTruth ? '是' : '否'
            }}
          </p>
          <p>
            对象组件的 entityIds 与 templateIds 同时声明时取交集；未声明表示不加该项限制，显式空列表表示无目标可匹配。
          </p>
          <p v-if="current.component.scope === 'location'">
            地点组件的 locationIds 未声明表示不加地点限制；显式空列表表示没有地点可匹配。
          </p>
          <section class="bindings" aria-label="静态组件绑定目标">
            <strong>指定对象</strong>
            <p v-if="current.component.entityIds === undefined">未声明精确对象限制</p>
            <p v-else-if="!current.component.entityIds.length">entityIds 显式为空：没有对象可匹配</p>
            <ul v-else>
              <li v-for="target in current.component.entityIds" :key="target.id">
                <button v-if="target.name" type="button" class="binding-link" @click="emit('open', 'item', target.id)">
                  {{ target.name }} <code>{{ target.id }}</code>
                </button>
                <span v-else
                  ><code>{{ target.id }}</code> · 当前已加载记录中未找到对应物品</span
                >
                <small v-if="target.matchesTemplate === false">该物品不满足同时声明的 templateIds，最终不适用。</small>
                <small v-else-if="target.matchesTemplate === undefined && current.component.templateIds !== undefined">
                  当前没有该物品的模板记录，无法核对交集。
                </small>
              </li>
            </ul>
            <strong>指定地点</strong>
            <p v-if="current.component.locationIds === undefined">未声明精确地点限制</p>
            <p v-else-if="!current.component.locationIds.length">locationIds 显式为空：没有地点可匹配</p>
            <ul v-else>
              <li v-for="target in current.component.locationIds" :key="target.id">
                <button
                  v-if="target.name"
                  type="button"
                  class="binding-link"
                  @click="emit('open', 'location', target.id)"
                >
                  {{ target.name }} <code>{{ target.id }}</code>
                </button>
                <span v-else
                  ><code>{{ target.id }}</code> · 当前已加载记录中未找到对应地点</span
                >
              </li>
            </ul>
            <strong>模板匹配</strong>
            <p v-if="current.component.scope === 'location'">地点组件不使用对象模板匹配。</p>
            <p v-else-if="current.component.templateIds === undefined">未声明模板限制</p>
            <p v-else-if="!current.component.templateIds.length">templateIds 显式为空：没有模板可匹配</p>
            <ul v-else>
              <li v-for="template in current.component.templateIds" :key="template.id">
                <span
                  >模板 <code>{{ template.id }}</code> 匹配静态物品及后续采用该模板的对象。</span
                >
                <ul v-if="template.items.length">
                  <li v-for="item in template.items" :key="item.id">
                    <button type="button" class="binding-link" @click="emit('open', 'item', item.id)">
                      已有物品：{{ item.name }} <code>{{ item.id }}</code>
                    </button>
                    <small v-if="item.includedByEntityIds === false">模板命中，但被 entityIds 精确对象限制排除。</small>
                  </li>
                </ul>
                <p v-else>当前已加载记录中没有采用此模板的物品。</p>
              </li>
            </ul>
            <p
              v-if="
                current.component.scope === 'entity' &&
                current.component.entityIds === undefined &&
                current.component.templateIds === undefined
              "
            >
              未声明对象 ID 或模板限制：作用于该组件作用域内的对象。
            </p>
          </section>
          <h4>运行时状态与脚本动态引用</h4>
          <p>此处只列静态 Gameplay 绑定。运行时真实组件值请在世界帧中核对；脚本动态引用不从静态绑定推断。</p>
        </template>
        <template v-else>
          <h4>读写与触发{{ report ? ' · ' + report.references.length : '' }}</h4>
          <p v-if="!current.query">此声明没有可按变量查询的引用，请在定义方核对。</p>
          <p v-else-if="error" role="alert">{{ error }}</p>
          <template v-else-if="report">
            <p v-if="!report.defined" class="warning">当前未能确认定义，请刷新并核对来源。</p>
            <StateReferenceList :report="report" :query="current.query" @follow="follow" />
          </template>
          <p v-else role="status">正在查询引用…</p>
        </template>
      </div>
      <p v-else>{{ loading ? '正在读取…' : '请选择一个状态。' }}</p>
    </Teleport>
  </section>
</template>
<style scoped>
.state-list {
  display: grid;
  gap: 4px;
}
.workbook .state-list button:not(.port) {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  align-items: center;
  padding: 10px 12px !important;
  text-align: left;
  overflow-wrap: anywhere;
}
.state-list code,
.state-list small {
  display: block;
  margin-top: 4px;
  font-size: 12px;
}
.state-list code {
  font-family: var(--work-mono);
}
.state-list button[aria-pressed='true'] small {
  color: inherit !important;
}
.state-evidence h4 {
  margin-bottom: 6px;
}
.bindings {
  display: grid;
  gap: 0.35rem;
  overflow-wrap: anywhere;
}
.bindings ul {
  margin: 0;
  padding-left: 1.25rem;
}
.bindings small {
  display: block;
}
.binding-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  text-align: left;
  text-decoration: underline;
}
@container (max-width: 490px) {
  .workbook .state-list button:not(.port) {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}
</style>
