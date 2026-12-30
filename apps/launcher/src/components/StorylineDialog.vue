<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Archive, BookOpen, Bookmark, Download, FileText, Play, Plus, Route, Search } from '@lucide/vue'
import { useLauncherStore } from '../stores/launcher.ts'
import { reachableSaves } from '../domain.ts'
import { saveDate, saveTurn, storyMap } from '../save-display.ts'
import StoryRoutes from './StoryRoutes.vue'
import NameDialog from './NameDialog.vue'
import { Button } from './ui/button/index.ts'

const props = defineProps<{ showLatest?: boolean }>()
const emit = defineEmits<{ export: [nodeId: string]; excerpt: []; backup: []; instances: []; returnHome: [] }>()
const store = useLauncherStore()
const creation = ref<InstanceType<typeof NameDialog>>()
const preview = ref('')
const selection = ref(props.showLatest ? (store.currentNode?.id ?? '') : '')
const query = ref('')
const lines = computed(() => store.currentInstance?.storylines ?? [])
const line = computed(() => lines.value.find(l => l.id === preview.value) ?? store.currentStoryline)
const current = computed(() => line.value?.id === store.currentStoryline?.id)
const graph = computed(() => {
  const game = store.currentInstance
  return game && !game.storyError && game.nodes.length ? storyMap(game) : undefined
})
const details = ref(!!props.showLatest)
const map = computed(() => (details.value ? undefined : graph.value))
function pick(lineId: string, nodeId: string) {
  preview.value = lineId
  query.value = ''
  selection.value = nodeId
}
async function load() {
  if (!line.value || !node.value || (map.value && node.value.id !== selection.value)) return
  if (await store.loadPoint(line.value.id, node.value.id)) emit('returnHome')
}
const history = computed(() => {
  const instance = store.currentInstance
  if (!instance || instance.storyError || !line.value?.currentNodeId) return []
  return current.value ? store.currentSavePoints : reachableSaves(instance.nodes, line.value)
})
const latest = computed(() => history.value.at(-1))
const results = computed(() => {
  const text = query.value.trim().toLocaleLowerCase()
  return history.value
    .filter(n => !text || (n.title + ' ' + n.turn + ' ' + saveDate(n.createdAt)).toLocaleLowerCase().includes(text))
    .reverse()
})
// 没有手选节点时跟随最新保存。轮询不能覆盖已经选中的旧节点。
const node = computed(() => results.value.find(n => n.id === selection.value) ?? results.value[0])
watch(
  () => store.currentStoryline?.id,
  id => {
    if (id !== preview.value) {
      selection.value = ''
      query.value = ''
    }
    preview.value = ''
  },
)
const list = ref<HTMLElement>()
async function visit(lineId: string, point = '') {
  preview.value = lineId
  selection.value = point
  query.value = ''
  details.value = true
  await nextTick()
  list.value?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
}
function showRoutes(point = '') {
  selection.value = point
  query.value = ''
  details.value = false
}
const splitPoints = computed(() => new Set(lines.value.map(l => l.parentNodeId)))
const inherited = computed(() => {
  const i = history.value.findIndex(n => n.id === line.value?.parentNodeId)
  return new Set(history.value.slice(0, Math.max(0, i)).map(n => n.id))
})
function relationship(id: string) {
  if (id === line.value?.parentNodeId) return '分支起点'
  if (splitPoints.value.has(id)) return '含其他分支'
  if (inherited.value.has(id)) return '共用历史'
  return latest.value?.id === id ? '最近保存' : ''
}
const sourceNode = ref('')
const sourceLine = ref('')
const source = computed(() => store.currentSavePoints.find(n => n.id === sourceNode.value))

function beginFork(id: string) {
  if (!store.currentStoryline || store.running || store.busy) return
  sourceNode.value = id
  sourceLine.value = store.currentStoryline.id
  creation.value?.open('分支 ' + (lines.value.length + 1))
}
async function fork(name: string) {
  if (!source.value || store.currentStoryline?.id !== sourceLine.value) {
    store.notice = '当前时间线或保存点已变化，请重新选择。'
    return
  }
  if (await store.forkStory(source.value.id, name)) showRoutes(sourceNode.value)
}
</script>
<template>
  <section class="story" aria-label="进度与存档">
    <NameDialog ref="creation" title="命名并创建分支" label="新时间线名称" action="创建并切换" @submit="fork">
      将在「{{ store.currentInstance?.name }}」中从保存点「{{ source?.title }}」{{
        source ? '（' + saveTurn(source.turn, store.real) + '）' : ''
      }}创建一条新的时间线，世界进度与角色记忆均回到该时刻。原时间线「{{
        store.currentStoryline?.name
      }}」的进度将完整保留，可随时切回；创建后不会自动启动游戏。
    </NameDialog>
    <header class="heading">
      <div class="views" role="group" aria-label="存档视图">
        <button v-if="graph" :aria-pressed="!!map" @click="showRoutes(node?.id)"><Route :size="17" />时间线走向</button>
        <button :aria-pressed="!map" @click="line && visit(line.id, selection)"><Bookmark :size="16" />保存点</button>
      </div>
      <Button variant="outline" size="sm" :disabled="store.busy" @click="emit('instances')">切换或新建档案</Button>
    </header>
    <div v-if="store.currentInstance?.storyError" role="alert">
      {{ store.currentInstance.storyError }}
      <Button variant="outline" :disabled="store.busy" @click="store.refresh('details')">重新读取存档</Button>
    </div>
    <p v-else-if="store.running" class="muted" role="status">
      游戏运行中，仅可浏览存档。结束游戏后可创建分支或切换时间线。
    </p>
    <p v-if="!current && line" class="preview" role="status">
      当前正在预览「{{ line.name }}」。在首页点击「继续上次进度」仍会回到「{{ store.currentStoryline?.name }}」。
    </p>
    <p v-else-if="history.length && !store.running" class="muted">
      「继续上次进度」将延续当前时间线的最新已提交进度，该进度可能晚于下方最近保存点。
    </p>
    <template v-if="map && store.currentStoryline">
      <StoryRoutes
        :graph="map"
        :active="store.currentStoryline.id"
        :selected="selection"
        :real="store.real"
        @select="pick"
      />
      <div class="selection-bar">
        <div v-if="selection && node" class="selection-info" role="status">
          <strong>{{ node.title }}</strong>
          <small>{{ line?.name }} · {{ saveTurn(node.turn, store.real) }} · {{ saveDate(node.createdAt) }}</small>
        </div>
        <div v-else class="selection-info">
          <strong>选择保存点</strong>
          <small>每行代表一条时间线，每个圆点对应一个保存点；悬停可查看摘要，点击可选中。</small>
        </div>
        <div class="node-actions">
          <Button
            v-if="!current && line"
            variant="outline"
            size="sm"
            :disabled="store.running || store.busy"
            @click="store.selectStoryline(line.id)"
            >设为当前时间线</Button
          >
          <Button v-if="selection && node && line" size="sm" variant="outline" @click="visit(line.id, node.id)"
            >查看详情</Button
          >
          <Button
            class="load"
            :disabled="
              !selection || node?.id !== selection || store.running || store.busy || !!store.stageSummary.blockedReason
            "
            @click="load"
            ><Play :size="15" fill="currentColor" />从此处分叉并游玩</Button
          >
        </div>
      </div>
    </template>
    <template v-else>
      <div class="tools">
        <label class="select-line"
          >时间线
          <select :value="line?.id" aria-label="查看时间线" @change="visit(($event.target as HTMLSelectElement).value)">
            <option v-for="l in lines" :key="l.id" :value="l.id">
              {{ l.name }}{{ l.id === store.currentStoryline?.id ? '（当前）' : '' }}
            </option>
          </select>
        </label>
        <label v-if="history.length > 5" class="find-save"
          ><Search :size="14" /><input
            v-model="query"
            type="search"
            aria-label="搜索保存点"
            placeholder="名称、时间或进度"
        /></label>
      </div>
      <div :key="line?.id" ref="list" class="list" aria-label="选择保存点" role="group">
        <button
          v-for="item in results"
          :key="item.id"
          :aria-pressed="node?.id === item.id"
          @click="selection = item.id"
        >
          <span class="dot"></span>
          <span class="node-copy">
            <strong>{{ item.title }}</strong>
            <small
              >{{ saveTurn(item.turn, store.real)
              }}<template v-if="item.createdAt"> · {{ saveDate(item.createdAt) }}</template></small
            >
            <small v-if="node?.id === item.id && item.summary">{{ item.summary }}</small>
          </span>
          <small class="latest">{{ relationship(item.id) }}</small>
        </button>
        <p v-if="!history.length" class="empty muted">
          <BookOpen :size="24" />{{
            store.currentInstance?.storyError
              ? '暂时无法读取保存点。'
              : '当前时间线尚无保存点。在游戏中点击「保存进度」后，保存点将显示于此。'
          }}
        </p>
        <p v-else-if="!results.length" class="empty muted">
          未找到匹配的保存点。<button class="text-button" @click="query = ''">清空搜索</button>
        </p>
      </div>
      <div v-if="node || !current" class="node-actions">
        <button v-if="node && graph" class="go" @click="showRoutes(node.id)"><Route :size="16" />在图中定位</button>
        <Button v-if="!current && line" :disabled="store.running || store.busy" @click="store.selectStoryline(line.id)"
          >设为当前时间线</Button
        >
        <template v-else-if="node">
          <Button variant="outline" :disabled="!store.real || store.busy" @click="emit('export', node.id)"
            ><Download />导出此保存点</Button
          >
          <Button variant="outline" :disabled="store.busy || store.running" @click="beginFork(node.id)"
            ><Plus />命名并创建分支</Button
          >
        </template>
        <Button v-if="node" :disabled="store.running || store.busy || !!store.stageSummary.blockedReason" @click="load"
          ><Play :size="15" fill="currentColor" />从此处分叉并游玩</Button
        >
      </div>
    </template>
    <p v-if="store.launching" class="muted load-note" role="status">正在准备时间线并启动游戏…</p>
    <p v-else-if="!store.running && history.length" class="muted load-note">
      {{ store.stageSummary.blockedReason || '从保存点创建分支将新增一条时间线，原时间线的进度将完整保留。' }}
    </p>
    <footer>
      <Button variant="ghost" size="sm" :disabled="!store.real || store.busy || !current" @click="emit('excerpt')"
        ><FileText />导出游玩片段</Button
      >
      <Button
        variant="ghost"
        size="sm"
        :disabled="store.busy || !!store.currentInstance?.storyError || !store.currentInstance?.nodes.length"
        @click="emit('backup')"
        ><Archive />备份此档案</Button
      >
      <Button variant="ghost" size="sm" @click="emit('instances')">前往导入与恢复</Button>
    </footer>
  </section>
</template>
<style scoped>
.story {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
.heading,
.views,
.views button,
.selection-bar,
.tools,
.select-line,
.node-actions,
.go,
footer {
  display: flex;
  align-items: center;
  gap: 10px;
}
.heading,
.selection-bar,
.tools {
  justify-content: space-between;
}
.heading,
.node-actions,
.selection-bar,
.tools,
footer {
  flex-wrap: wrap;
}
.views {
  gap: 22px;
}
.views button {
  min-height: 39px;
  gap: 7px;
  font-size: calc(var(--font-body) + 2px);
  font-weight: 600;
  color: var(--muted-foreground);
  border-bottom: 2px solid transparent;
}
.views button:hover,
.go {
  color: var(--primary);
}
.views [aria-pressed='true'] {
  color: var(--foreground);
  border-color: var(--primary);
}
.views [aria-pressed='true'] svg {
  color: var(--primary);
}
.selection-info {
  display: grid;
  gap: 4px;
  flex: 1 1 185px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.selection-info strong {
  font-size: 16px;
}
.selection-bar .load {
  min-width: 100px;
}
.load-note {
  margin-top: -4px;
  font-size: 13px;
}
.select-line {
  min-width: 0;
  flex: 1;
  white-space: nowrap;
}
.select-line select {
  min-width: 0;
  max-width: min(300px, 75%);
  padding: 7px 10px;
  border: 1px solid var(--border-strong);
  background: var(--card-bg);
  border-radius: 8px;
  text-overflow: ellipsis;
}
.find-save {
  width: 40%;
  min-width: 140px;
  max-width: 240px;
}
.preview {
  font-size: var(--font-body);
  color: var(--primary);
}
.list {
  min-height: 120px;
  max-height: clamp(228px, 36vh, 330px);
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--card-bg);
  padding: 6px;
  border-radius: 12px;
}
.list button[aria-pressed] {
  display: flex;
  position: relative;
  text-align: left;
  gap: 12px;
  width: 100%;
  border-radius: 8px;
  padding: 10px 16px;
  align-items: center;
  overflow-wrap: anywhere;
}
.list button:focus-visible {
  outline-offset: -2px;
}
.list button[aria-pressed='false']:hover {
  background: var(--secondary);
}
.list button[aria-pressed='true'] {
  background: var(--selected);
  color: var(--primary);
}
.list button[aria-pressed]:not(:last-of-type)::after {
  content: '';
  position: absolute;
  left: 20px;
  top: calc(50% + 7px);
  height: calc(100% - 14px);
  width: 1px;
  background: var(--border-strong);
}
small,
footer {
  color: var(--muted-foreground);
  font-size: calc(var(--font-body) - 1px);
}
.latest {
  flex: none;
}
.node-copy {
  display: grid;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid var(--faint);
  flex: none;
}
[aria-pressed='true'] .dot {
  background: var(--primary);
  border-color: var(--primary);
}
.node-actions {
  justify-content: flex-end;
}
.go {
  margin-right: auto;
  font-size: 13px;
}
footer {
  gap: 2px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.empty {
  text-align: center;
  display: grid;
  justify-items: center;
  padding: 30px 16px;
  gap: 10px;
}
@media (max-height: 720px) {
  .story {
    gap: 10px;
  }
  .list button[aria-pressed] {
    padding-block: 6px;
  }
}
@container pane (max-width:590px) {
  .views {
    gap: 12px;
  }
  .node-actions {
    gap: 6px;
  }
  .go {
    font-size: 12px;
  }
}
@container pane (max-width:450px) {
  .find-save {
    width: 100%;
  }
  .views button {
    font-size: 14px;
  }
  .node-actions .go {
    flex-basis: 100%;
  }
}
</style>
