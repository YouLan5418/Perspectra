<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { Maximize2, Minimize2, RefreshCw, X } from '@lucide/vue'
import { editorChanges, editorRequest } from './editor-api.ts'
import type { PackFlowReport } from '../../../host/src/editor/pack-flow.ts'
import { flowContent, destinations, type Destination, type FlowCard, type Point } from './pack-flow-model.ts'
import PackFlowMap from './PackFlowMap.vue'

const emit = defineEmits<{ open: [section: Destination, id?: string, field?: string] }>()
const tabs = ['全景地图', '阶段清单', '状态因果', '角色视角'] as const
const tab = ref<(typeof tabs)[number]>('全景地图')
const technical = ref(false),
  large = ref(false),
  loading = ref(true),
  error = ref(''),
  query = ref('')
const data = shallowRef<ReturnType<typeof flowContent>>()
const map = ref<InstanceType<typeof PackFlowMap>>(),
  drawer = ref<HTMLElement>()
const history = shallowRef<FlowCard[]>([])
const selected = computed(() => history.value.at(-1))
const point = shallowRef<Point>()
let controller: AbortController | undefined
async function scan() {
  controller?.abort()
  const request = (controller = new AbortController())
  loading.value = true
  error.value = ''
  try {
    const report = await editorRequest<PackFlowReport>('pack-flow', {}, undefined, request.signal)
    if (!request.signal.aborted) {
      data.value = flowContent(report)
      history.value = []
    }
  } catch (e) {
    if (!request.signal.aborted) error.value = (e as Error).message
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}
function switchTab(t: typeof tab.value) {
  tab.value = t
  history.value = []
  query.value = ''
}
function browse(child?: FlowCard) {
  history.value = child ? [...history.value, child] : history.value.slice(0, -1)
  drawer.value?.scrollTo(0, 0)
}
function inspect(card: FlowCard, p?: Point) {
  history.value = [card]
  point.value = p
  drawer.value?.scrollTo(0, 0)
}
function focus() {
  if (!point.value || !drawer.value) return
  const offset = drawer.value.offsetWidth
  const narrow = offset + 320 > drawer.value.parentElement!.clientWidth
  map.value?.flyTo(point.value, narrow ? 0 : offset)
  if (narrow) history.value = []
}
function jump(card: FlowCard) {
  if (!card.target) return
  if (card.target === 'rules' && card.id && card.kind !== '事件规则') {
    if (card.kind === '事件窗') emit('open', 'rules')
    else emit('open', 'rules', card.id, 'variable')
  } else emit('open', card.target, card.id, card.field)
}
const groups = computed(() => {
  if (!data.value) return []
  const { districts, graph, roles } = data.value
  const all =
    tab.value === '阶段清单'
      ? districts.map(d => ({ heading: d.core.kind + ' · ' + d.core.title, cards: [d.core, ...d.cards] }))
      : [
          {
            heading:
              tab.value === '状态因果' ? '变量与事件 · 点击查看写入和读取来源' : '角色 · 点击查看日程、知识与自主机会',
            cards: tab.value === '状态因果' ? graph : roles,
          },
        ]
  const q = query.value.trim().toLowerCase()
  return all
    .map(g => ({
      ...g,
      cards: g.cards.filter(c =>
        [g.heading, c.title, c.kind, ...c.lines, technical.value ? c.id : ''].join(' ').toLowerCase().includes(q),
      ),
    }))
    .filter(g => g.cards.length)
})
function escape(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (selected.value) history.value = []
    else large.value = false
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'k') large.value = false
}
onMounted(() => {
  editorChanges.addEventListener('change', scan)
  window.addEventListener('keydown', escape)
  void scan()
})
onBeforeUnmount(() => {
  controller?.abort()
  editorChanges.removeEventListener('change', scan)
  window.removeEventListener('keydown', escape)
})
</script>
<template>
  <section class="flow" :class="{ large }" aria-label="流程地图">
    <header>
      <button v-for="t in tabs" :key="t" :aria-pressed="t === tab" @click="switchTab(t)">
        {{ t }}
      </button>
      <div class="spacer" />
      <button :aria-pressed="technical" @click="technical = !technical">
        {{ technical ? '隐藏代码与 ID' : '显示代码与 ID' }}
      </button>
      <button :disabled="loading" @click="scan"><RefreshCw />{{ loading ? '扫描中…' : '重新扫描' }}</button>
      <button @click="large = !large">
        <Minimize2 v-if="large" /><Maximize2 v-else />{{ large ? '退出全屏' : '全屏查看' }}
      </button>
    </header>
    <p v-if="error" role="alert">扫描失败，请检查源包后重新扫描。{{ technical ? error : '' }}</p>
    <p v-else-if="loading" role="status">正在读取源包和脚本定义…</p>
    <div v-else-if="data" class="body">
      <PackFlowMap
        v-show="tab === '全景地图'"
        ref="map"
        :districts="data.districts"
        :technical="technical"
        @inspect="inspect"
        @jump="jump"
      />
      <div v-if="tab !== '全景地图'" :key="tab" class="list">
        <input v-model="query" type="search" aria-label="搜索流程" placeholder="搜索名称或内容" />
        <p v-if="!groups.length">没有匹配的内容</p>
        <section v-for="group in groups" :key="group.heading">
          <h3>{{ group.heading }}</h3>
          <div class="cards">
            <article v-for="(card, i) in group.cards" :key="i">
              <button class="summary" @click="inspect(card)">
                <small>{{ card.kind }}</small
                ><strong>{{ card.title }}</strong
                ><span>{{ card.lines.slice(0, 3).join(' · ') }}</span
                ><code v-if="technical">{{ card.id }}</code>
              </button>
              <button v-if="card.target" @click="jump(card)">打开{{ destinations[card.target] }}</button>
            </article>
          </div>
        </section>
      </div>
      <aside v-if="selected" ref="drawer" aria-label="节点详情">
        <header>
          <button v-if="history.length > 1" @click="browse()">返回</button>
          <small>{{ selected.kind }}</small>
          <div class="spacer" />
          <button v-if="point" @click="focus">聚焦</button>
          <button aria-label="关闭详情" @click="history = []"><X :size="16" /></button>
        </header>
        <h2>{{ selected.title }}</h2>
        <button v-if="selected.target" class="primary" @click="jump(selected)">
          打开{{ destinations[selected.target] }}
        </button>
        <p v-for="(line, i) in selected.lines" :key="i">{{ line }}</p>
        <article v-for="(child, i) in selected.children" :key="i">
          <button class="summary" @click="browse(child)">
            <small>{{ child.kind }}</small
            ><strong>{{ child.title }}</strong
            ><span>{{ child.lines.slice(0, 2).join(' · ') }}</span>
          </button>
          <button v-if="child.target" @click="jump(child)">打开{{ destinations[child.target] }}</button>
        </article>
        <pre v-if="technical">{{ JSON.stringify(selected.raw ?? selected.id, null, 2) }}</pre>
      </aside>
    </div>
  </section>
</template>
<style scoped>
.flow {
  height: 100%;
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  min-height: 380px;
  overflow: hidden;
}
.large {
  position: fixed;
  inset: 0;
  z-index: 40;
}
header {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  padding: 9px 12px;
  border-bottom: 1px solid var(--work-line);
  background: var(--panel);
}
.spacer {
  flex: 1;
}
.body {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 310px;
  overflow: hidden;
}
.list {
  box-sizing: border-box;
  height: 100%;
  overflow: auto;
  padding: 14px 18px;
}
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(232px, 100%), 1fr));
  gap: 10px;
}
article {
  background: var(--bar);
  border: 1px solid var(--work-line);
  border-radius: 6px;
  padding: 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
  overflow-wrap: anywhere;
}
.flow article button.summary {
  display: flex;
  flex-direction: column;
  text-align: left;
  width: 100%;
  gap: 5px;
  align-items: flex-start;
  flex: 1;
  border: 0 !important;
  background: transparent !important;
  padding: 0 !important;
  white-space: normal;
}
.flow article button.summary:hover strong {
  color: var(--accent);
}
.summary span {
  color: var(--work-muted);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
small {
  color: #87dbca;
}
aside {
  position: absolute;
  inset: 0 0 0 auto;
  box-sizing: border-box;
  width: min(390px, 100%);
  overflow: auto;
  background: var(--panel);
  padding: 0 16px 24px;
  box-shadow: -8px 0 24px #0004;
  border-left: 1px solid var(--work-line);
  overflow-wrap: anywhere;
}
aside header {
  position: sticky;
  top: 0;
  padding-inline: 0;
}
aside article {
  margin-top: 10px;
}
h2 {
  font-size: 18px;
  margin: 14px 0;
}
p,
pre {
  white-space: pre-wrap;
  line-height: 1.7;
  color: var(--work-muted);
}
.flow > p {
  padding-inline: 16px;
}
pre {
  background: var(--bar);
  padding: 10px;
}
</style>
