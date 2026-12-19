<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowDownToLine, FilterX, ListTree, RefreshCw, Search, Radio } from '@lucide/vue'
import { KIND_LABEL, VIEW_LABEL } from './format.ts'
import { useCreatorStore } from './store.ts'
import type { StatusTone, TraceKind } from './types.ts'

defineProps<{ gameTitle: string; storyline: string }>()
const store = useCreatorStore()
const candidateLabel = computed(() => {
  const { id, ids } = store.candidate
  if (!ids.length && !id) return ''
  const index = id ? ids.indexOf(id) + 1 : 0
  return index > 0 ? `候选 ${index}/${ids.length}` : `${ids.length} 个候选`
})
const recordsView = computed(() => store.view === 'conversation' || store.view === 'trace')
const hasScope = computed(() => !!(store.server.characterId || store.server.entityId || store.server.search))
const kinds = Object.entries(KIND_LABEL) as [TraceKind, string][]
const tones: [StatusTone | '', string][] = [
  ['', '全部结果'],
  ['ok', '通过／已提交'],
  ['warn', '需注意'],
  ['danger', '失败／被拒绝'],
  ['muted', '中性'],
  ['accent', '模型／表达'],
]
const search = ref(store.server.search)
const input = ref<HTMLInputElement>()
let timer: ReturnType<typeof setTimeout> | undefined
function applySearch() {
  clearTimeout(timer)
  if (search.value.trim() !== store.server.search) void store.applyServer({ search: search.value.trim() })
}
function chooseKind(event: Event) {
  const kind = (event.target as HTMLSelectElement).value as TraceKind | ''
  store.setLocal({ kinds: kind ? [kind] : [] })
  if (kind && ['context', 'decision', 'turn', 'model'].includes(kind)) store.showProcess = true
}
function chooseTone(event: Event) {
  const tone = (event.target as HTMLSelectElement).value as StatusTone | ''
  store.setLocal({ tones: tone ? [tone] : [] })
  if (tone === 'danger') store.showProcess = true
}
function clear() {
  clearTimeout(timer)
  search.value = ''
  if (hasScope.value) void store.resetFilters()
  else store.setLocal({ kinds: [], tones: [] })
}
watch(
  () => store.server.search,
  value => {
    clearTimeout(timer)
    search.value = value
  },
)
watch(
  () => store.view,
  () => {
    clearTimeout(timer)
    search.value = store.server.search
  },
)
onBeforeUnmount(() => clearTimeout(timer))
function scheduleSearch(event: Event) {
  clearTimeout(timer)
  if (!(event as InputEvent).isComposing) timer = setTimeout(applySearch, 350)
}
function focusSearch(event: KeyboardEvent) {
  if (input.value) {
    event.preventDefault()
    input.value.focus()
    input.value.select()
  }
}
defineExpose({ focusSearch })
const status = computed(() => {
  if (store.preview) return ['样例预览', 'muted']
  if (store.error || store.pollError) return ['同步中断', 'danger']
  if (!store.world) return ['正在连接', 'muted']
  if (store.sourceBusy) return ['处理中', 'warn']
  if (store.paused) return ['游戏暂停', 'warn']
  return ['运行中', 'ok']
})
</script>

<template>
  <header class="cr-top">
    <div class="cr-top-row">
      <h1>{{ VIEW_LABEL[store.view] }}</h1>
      <div class="cr-identity" :title="[gameTitle, storyline, candidateLabel].filter(Boolean).join(' · ')">
        <strong>{{ gameTitle }}</strong>
        <span>{{ storyline }}</span>
        <span v-if="candidateLabel">{{ candidateLabel }}</span>
      </div>
      <div class="cr-top-actions">
        <span class="cr-tag" :class="status[1]"><i class="cr-dot" />{{ status[0] }}</span>
        <span v-if="store.world" class="cr-sequence" :title="'世界版本 ' + store.world.worldVersion">
          <span>时刻 {{ store.world.tick }} · </span>序号 #{{ store.world.headSeq }}
        </span>
        <button class="cr-button cr-capture" title="前往模型请求管理采集" @click="store.view = 'requests'">
          <Radio :size="14" />{{ store.captureEnabled ? '采集中' : '采集关闭' }}
        </button>
        <button
          v-if="store.view !== 'timeline' && store.view !== 'requests'"
          class="cr-button cr-refresh"
          :disabled="store.busy || store.loading"
          title="同步当前世界并保留打开的详情"
          aria-label="刷新"
          @click="store.poll()"
        >
          <RefreshCw :size="14" :class="{ 'cr-loading': store.busy || store.loading }" /><span>刷新</span>
        </button>
      </div>
    </div>
    <div v-if="recordsView || store.view === 'timeline'" class="cr-top-row cr-filters" aria-label="记录筛选">
      <label class="cr-search">
        <Search :size="14" />
        <input
          ref="input"
          v-model="search"
          class="cr-input"
          type="search"
          placeholder="搜索事件、行动和记录"
          aria-label="搜索事件、行动与记录"
          aria-keyshortcuts="Control+k Meta+k"
          @input="scheduleSearch"
          @compositionend="scheduleSearch"
          @keydown.enter="applySearch"
        />
        <kbd v-if="!search">Ctrl K</kbd>
      </label>
      <select
        class="cr-select"
        aria-label="角色"
        :value="store.server.characterId"
        @change="store.applyServer({ characterId: ($event.target as HTMLSelectElement).value })"
      >
        <option value="">全部角色</option>
        <option v-for="c in store.characters" :key="c.id" :value="c.id">{{ c.name }}</option>
      </select>
      <select
        v-if="store.entities.length || store.server.entityId"
        class="cr-select"
        aria-label="物品"
        :value="store.server.entityId"
        @change="store.applyServer({ entityId: ($event.target as HTMLSelectElement).value })"
      >
        <option value="">全部物品</option>
        <option v-for="e in store.entities" :key="e.id" :value="e.id">{{ e.name }}</option>
      </select>
      <template v-if="recordsView">
        <select class="cr-select" aria-label="类型" :value="store.local.kinds[0] ?? ''" @change="chooseKind">
          <option value="">全部类型</option>
          <option v-for="[id, label] in kinds" :key="id" :value="id">{{ label }}</option>
        </select>
        <select class="cr-select" aria-label="结果" :value="store.local.tones[0] ?? ''" @change="chooseTone">
          <option v-for="[id, label] in tones" :key="id" :value="id">{{ label }}</option>
        </select>
      </template>
      <button
        v-if="hasScope || search || (recordsView && (store.local.kinds.length || store.local.tones.length))"
        class="cr-button"
        title="清除记录筛选"
        @click="clear"
      >
        <FilterX :size="14" />清除
      </button>
      <div v-if="recordsView" class="cr-top-actions">
        <button class="cr-button" :aria-pressed="store.showProcess" @click="store.showProcess = !store.showProcess">
          <ListTree :size="14" />{{ store.showProcess ? '收起处理过程' : '显示处理过程' }}
        </button>
        <button class="cr-button" :aria-pressed="store.follow" @click="store.follow = !store.follow">
          <ArrowDownToLine :size="14" />{{ store.follow ? '跟随最新' : '恢复跟随' }}
        </button>
      </div>
    </div>
  </header>
</template>
