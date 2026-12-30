<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, History, LocateFixed, Crosshair, Search, X, ArrowUp, ArrowDown } from '@lucide/vue'
import type { RunEntry } from '@perspectra/sdk/debug'
import { rowTitle, sameStep, type FrameActivityNames } from './frame-model.ts'
import { historyPreview, type HistoryRecord } from './frame-history.ts'
import type { TestBook } from './scenario-model.ts'

const props = defineProps<{
  records: ReadonlyMap<number, HistoryRecord>
  rows: readonly RunEntry[]
  active: number
  live: number
  pinned: boolean
  c: TestBook['candidates']
  activityNames?: FrameActivityNames | undefined
}>()
const emit = defineEmits<{ seek: [entry: RunEntry]; hold: []; latest: [] }>()
const limit = 32
const list = ref<HTMLElement>()
function userScroll(e: PointerEvent) {
  const el = list.value
  if (!el || el.scrollHeight <= el.clientHeight) return
  const pointer = e.clientX - el.getBoundingClientRect().left
  if (pointer >= el.clientWidth) emit('hold')
}
function scrollKey(e: KeyboardEvent) {
  if (e.key === 'PageUp' || e.key === 'PageDown') emit('hold')
}
const page = ref(Math.max(0, Math.floor(props.active / limit)))
const pages = computed(() => Math.max(1, Math.ceil(props.rows.length / limit)))
const first = computed(() => page.value * limit)
const current = computed(() => props.rows[props.active]?.index)
const inPage = computed(() => props.active >= first.value && props.active < first.value + limit)
const searching = ref(false)
const findInput = ref<HTMLInputElement>()
const findButton = ref<HTMLButtonElement>()
const pattern = ref('')
const needle = computed(() => pattern.value.trim().toLowerCase())
// Search the same summaries the author can open, never raw prompts or
// future decisions. This index is lazy and is not built for paging alone.
const labels = computed(() =>
  props.rows.map(entry => {
    const row = props.records.get(entry.index)!
    const preview = historyPreview(props.c, row, props.activityNames)
    return [
      '#' + entry.index,
      row.step?.stepId,
      rowTitle(entry, props.c),
      ...preview.notes,
      ...row.resolutions.map(r => r.operation),
      ...(row.frame?.changes.map(change => change.ref.key) ?? []),
    ]
      .join(' ')
      .toLowerCase()
  }),
)
const matches = computed(() => {
  const term = needle.value
  if (!term) return []
  // A record number addresses exactly one entry in this view, including
  // when earlier entries are filtered out.
  if (/^#\d+$/u.test(term)) {
    const index = Number(term.slice(1))
    const match = props.rows.find(e => e.index === index)
    return match ? [match] : []
  }
  return props.rows.filter((_, i) => labels.value[i]?.includes(term))
})
const marked = computed(() => new Set(matches.value.map(row => row.index)))
const position = computed(() => matches.value.findIndex(e => e.index === current.value))
const counter = computed(() => {
  if (!needle.value) return '当前范围'
  const n = matches.value.length
  if (!n) return '无匹配'
  return position.value < 0 ? n + ' 条' : position.value + 1 + ' / ' + n
})
const visited = ref(false)
watch(needle, () => {
  visited.value = false
})
async function toggleSearch() {
  searching.value = !searching.value
  if (!searching.value) pattern.value = ''
  await nextTick()
  const control = searching.value ? findInput.value : findButton.value
  control?.focus({ preventScroll: true })
  if (inPage.value) await reveal()
}
function jump(delta: 1 | -1) {
  const n = matches.value.length
  if (!n) return
  const i = visited.value && position.value !== -1 ? (position.value + delta + n) % n : delta === 1 ? 0 : n - 1
  visited.value = true
  emit('seek', matches.value[i]!)
}
function findKey(e: KeyboardEvent) {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    jump(e.shiftKey ? -1 : 1)
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    void toggleSearch()
  }
}
const groups = computed(() => {
  const chunk = props.rows.slice(first.value, first.value + limit)
  type Item = { row: HistoryRecord; preview: ReturnType<typeof historyPreview> }
  const result: { start: HistoryRecord; continued: boolean; items: Item[] }[] = []
  for (const entry of chunk) {
    const row = props.records.get(entry.index)!
    const last = result.at(-1)
    const step = row.step
    const previous = first.value && props.rows[first.value - 1]
    if (!last || !step || !last.start.step || !sameStep(step, last.start.step)) {
      result.push({
        start: row,
        continued: !!(!last && previous && props.records.get(previous.index)?.turn === row.turn && step),
        items: [],
      })
    }
    result.at(-1)!.items.push({ row, preview: historyPreview(props.c, row, props.activityNames) })
  }
  return result
})
// Do not scroll an ancestor of the timeline. In particular the split view
// may be below a long recording form in a narrow editor.
async function reveal(force = false) {
  page.value = Math.max(0, Math.floor(props.active / limit))
  await nextTick()
  const el = list.value
  const chosen = el?.querySelector('button[aria-pressed=true]')
  if (!el || !chosen) return
  const clip = el.getBoundingClientRect(),
    rect = chosen.getBoundingClientRect()
  if (force || rect.top < clip.top || rect.bottom > clip.bottom) {
    el.scrollTop += rect.top - clip.top - Math.max(0, (clip.height - rect.height) * 0.43)
  }
}
watch([current, () => props.active], () => reveal())
watch(pages, n => {
  page.value = Math.min(page.value, n - 1)
})
onMounted(() => reveal(true))
async function go(delta: -1 | 1) {
  emit('hold')
  page.value = Math.min(pages.value - 1, Math.max(0, page.value + delta))
  await nextTick()
  if (list.value) list.value.scrollTop = delta === 1 ? 0 : list.value.scrollHeight
}
async function navigate(e: KeyboardEvent, i: number) {
  if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return
  let to: number
  if (e.key === 'Home') to = 0
  else if (e.key === 'End') to = props.rows.length - 1
  else if (e.key === 'ArrowUp') to = i - 1
  else if (e.key === 'ArrowDown') to = i + 1
  else return
  e.preventDefault()
  const next = props.rows[to]
  if (!next) return
  emit('seek', next)
  await nextTick()
  await reveal()
  list.value?.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus({ preventScroll: true })
}
function ifScroll(event: WheelEvent) {
  if (event.deltaY < 0 && list.value && list.value.scrollTop > 0) emit('hold')
}
defineExpose({ reveal })
</script>

<template>
  <section class="history" aria-label="世界帧历史">
    <header>
      <div class="identity">
        <History :size="17" aria-hidden="true" />
        <strong>世界帧历史</strong><span>{{ rows.length }} 条</span>
        <button
          type="button"
          ref="findButton"
          class="find-toggle"
          :aria-expanded="searching"
          aria-label="查找历史记录"
          data-help="在当前筛选的所有页中按角色、操作、状态或记录号定位。不会改变原顺序。"
          @click="toggleSearch"
        >
          <X v-if="searching" :size="14" aria-hidden="true" /><Search v-else :size="14" aria-hidden="true" />
        </button>
      </div>
      <button
        v-if="pinned || !inPage"
        class="return"
        aria-label="回到最新记录"
        data-help="取消步骤和类型筛选，再次跟随实例。不会推进运行。"
        @click="emit('latest')"
      >
        <LocateFixed :size="14" aria-hidden="true" /> 全程最新
      </button>
      <span v-else class="tracking">跟随中</span>
    </header>
    <div v-if="searching" role="search" class="find">
      <input
        ref="findInput"
        aria-label="历史关键词"
        autocomplete="off"
        placeholder="角色、操作、状态或 #编号"
        v-model="pattern"
        @keydown="findKey"
      />
      <span role="status">{{ counter }}</span>
      <button
        type="button"
        aria-label="上个匹配"
        :disabled="!matches.length"
        data-help="跳到上一条匹配记录（Shift + Enter）。"
        @click="jump(-1)"
      >
        <ArrowUp :size="14" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="下个匹配"
        :disabled="!matches.length"
        data-help="跳到下一条匹配记录（Enter）。"
        @click="jump(1)"
      >
        <ArrowDown :size="14" aria-hidden="true" />
      </button>
    </div>
    <div class="point" v-if="pinned || !inPage">
      <button
        v-if="inPage"
        type="button"
        class="aim"
        aria-label="定位选中记录"
        data-help="让列表对准选中记录，保留详情、筛选与实例停点。"
        @click="reveal(true)"
      >
        <Crosshair :size="13" aria-hidden="true" />正在回看 #{{ current }}
      </button>
      <span v-else>正在回看 #{{ current }}</span>
      <span>当前停点 #{{ live }}</span>
    </div>
    <div
      class="stream"
      ref="list"
      data-history-list
      @keydown="scrollKey"
      @pointerdown="userScroll"
      @wheel.passive="ifScroll($event)"
      @touchmove.passive="emit('hold')"
    >
      <div
        class="turn"
        v-for="group in groups"
        :key="group.start.entry.index"
        :data-turn-id="group.start.step?.stepId"
        :data-turn-branch="group.start.step?.branch"
      >
        <div class="turn-name" v-if="group.start.step">
          <b>回合 {{ group.start.turn }}</b>
          <span>{{ group.start.step.stepId }}</span>
          <span :class="{ fork: group.start.step.branch !== 'main' }">{{
            group.start.step.branch === 'main' ? '主线' : '分支 · ' + group.start.step.branch
          }}</span>
          <span v-if="group.continued">续</span>
        </div>
        <div class="turn-name" v-else>未关联步骤</div>
        <button
          v-for="{ row, preview } in group.items"
          :key="row.entry.index"
          type="button"
          class="entry"
          :data-entry="row.entry.index"
          :data-kind="row.entry.kind"
          :data-frame="row.frame?.frame"
          :data-match="marked.has(row.entry.index) ? true : undefined"
          :data-checks="row.checks.length"
          :aria-pressed="current === row.entry.index"
          :aria-current="live === row.entry.index ? 'step' : undefined"
          :tabindex="(inPage ? current === row.entry.index : row.entry.index === rows[first]?.index) ? 0 : -1"
          :class="{ invalid: preview.failed || row.entry.kind === 'diagnostic', rejected: preview.rejected }"
          @click="emit('seek', row.entry)"
          @keydown="navigate($event, rows.indexOf(row.entry))"
        >
          <span class="spine" aria-hidden="true"></span>
          <span class="copy">
            <span class="name"
              ><span class="number">#{{ row.entry.index }}</span
              ><b>{{ rowTitle(row.entry, c) }}</b>
              <span v-if="row.entry.index === live" class="live">停点</span>
            </span>
            <span class="note" v-for="(note, i) in preview.notes" :key="i">{{ note }}</span>
            <span v-if="preview.extra" class="more">另有 {{ preview.extra }} 项，见详情</span>
            <span class="tags" v-if="preview.tags.length || row.checks.length">
              <span v-for="tag in preview.tags" :key="tag">{{ tag }}</span>
              <span v-if="row.checks.length" :class="preview.failed ? 'bad' : preview.missing ? 'miss' : 'ok'">
                {{ row.checks.length }} 项断言{{ preview.failed ? ' · ' + preview.failed + ' 失败' : ''
                }}{{ preview.missing ? ' · ' + preview.missing + ' 未核实' : '' }}
              </span>
            </span>
          </span>
        </button>
      </div>
    </div>
    <footer>
      <button
        aria-label="较早一页"
        :disabled="page === 0"
        data-help="显示前一页，保留右侧正在看的记录。"
        @click="go(-1)"
      >
        <ChevronLeft :size="15" aria-hidden="true" /> 较早
      </button>
      <button v-if="!inPage" data-help="返回选中记录所在页，保持当前停点和筛选。" @click="reveal(true)">
        定位 #{{ current }}
      </button>
      <span v-else>第 {{ page + 1 }} / {{ pages }} 页</span>
      <button
        aria-label="较新一页"
        :disabled="page + 1 >= pages"
        data-help="显示后一页，保留右侧正在看的记录。"
        @click="go(1)"
      >
        较新 <ChevronRight :size="15" aria-hidden="true" />
      </button>
    </footer>
  </section>
</template>
<style scoped>
.history {
  --grid-line: #404952;
  --soft: #aab8c7;
  --base: #1b2027;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--grid-line);
  border-radius: 7px;
  background: var(--base);
  color: #dce4ef;
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
header,
footer,
.identity,
.point,
.name,
.tags,
.turn-name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
}
header,
footer,
.point {
  justify-content: space-between;
  padding: 6px 10px;
  background: #242a32;
  color: var(--soft);
}
header {
  min-height: 43px;
  border-radius: 7px 7px 0 0;
  border-bottom: 1px solid var(--grid-line);
}
.identity strong {
  color: #eff4fb;
  font-size: 15px;
  letter-spacing: 0.02em;
}
.identity svg {
  color: #90bfff;
}
.point {
  padding: 3px 10px;
  min-height: 32px;
  color: #bcd8ff;
  background: #223449;
}
.history .point button.aim:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: transparent !important;
  color: #c8e1ff !important;
  border-color: transparent !important;
  min-height: 25px !important;
  padding: 1px 3px !important;
  font-size: 13px !important;
  margin-inline-start: -4px;
}
.history .point button.aim:not(.port):is(:hover, :focus-visible) {
  background: #304b68 !important;
  border-color: #6695c5 !important;
}
footer {
  border-top: 1px solid var(--grid-line);
  border-radius: 0 0 7px 7px;
  padding: 6px;
}
.history .find {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 7px;
  background: #202a35;
  border-bottom: 1px solid var(--grid-line);
}
.history .find span {
  color: #bdd6ee;
  font-size: 12px;
  white-space: nowrap;
}
.history .find input {
  flex: 1;
  min-width: 0;
  width: 0;
}
.history .find-toggle[aria-expanded='true'] {
  background: #324e66 !important;
  color: #d4e9ff !important;
}
.history .entry[data-match='true'] .number {
  color: #ffe3a8;
  background: #503d24;
  border-radius: 3px;
}
.history :is(footer, header, .find) button:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 7px !important;
  min-height: 28px !important;
  font-size: 13px !important;
  border-radius: 5px !important;
}
.history .tracking,
.live {
  color: #86dfc0;
  font-size: 12px;
}
.stream {
  min-height: 0;
  flex: 1;
  overflow: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 0 0 8px 7px;
}
.turn-name {
  padding: 9px 7px 6px;
  letter-spacing: 0.01em;
  font-size: 12px;
  color: var(--soft);
}
.turn-name b {
  color: #dbe9ff;
  font-weight: 600;
  font-size: 13px;
}
.turn-name::after {
  content: '';
  height: 1px;
  background: #35404d;
  flex: 1;
}
.turn-name .fork {
  color: #ffc880;
}
.history .stream .turn button.entry:not(.port) {
  --mark: #8bacd1;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-height: 32px;
  border: 1px solid transparent !important;
  border-radius: 6px !important;
  padding: 6px 8px 6px 7px !important;
  display: grid;
  grid-template-columns: 13px minmax(0, 1fr);
  gap: 8px;
  color: #dce3ed !important;
  background: transparent !important;
  text-align: left;
  line-height: 1.5 !important;
  font-size: 13px !important;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
  appearance: none;
}
.history .stream .turn button.entry[data-kind='commit'] {
  --mark: #74d7b6;
}
.history .stream .turn button.entry[data-kind='decision'] {
  --mark: #b1b1fc;
}
.history .stream .turn button.entry[data-kind='tree'] {
  --mark: #edc17a;
}
.history .stream .turn button.entry[data-kind='round'] {
  --mark: #91a9c5;
  padding-block: 4px !important;
}
.history .stream .turn button.entry.rejected {
  --mark: #ffc581;
}
.history .stream .turn button.entry.invalid {
  --mark: #ff9897;
  border-left-color: var(--mark) !important;
}
.history .stream .turn button.entry[aria-current='step'] {
  background: #203934 !important;
  border-color: #37685a !important;
}
.history .stream .turn button.entry:hover {
  background: #2b3541 !important;
}
.history .stream .turn button.entry[aria-pressed='true'] {
  background: #203f5d !important;
  border-color: #68aaf1 !important;
  box-shadow: inset 3px 0 #8bc6ff;
}
.history .stream .turn button.entry.invalid[aria-pressed='true'] {
  border-color: #ec8582 !important;
  background: #452f38 !important;
  box-shadow: inset 3px 0 #ff9594;
}
.spine {
  display: flex;
  justify-content: center;
  position: relative;
}
.spine::before {
  content: '';
  position: absolute;
  border-left: 1px solid #45525f;
  top: -8px;
  bottom: -9px;
}
.entry:first-of-type .spine::before {
  top: 9px;
}
.entry:last-of-type .spine::before {
  bottom: calc(100% - 10px);
}
.spine::after {
  z-index: 0;
  content: '';
  margin-top: 6px;
  width: 8px;
  height: 8px;
  background: var(--mark);
  outline: 3px solid var(--base);
  border-radius: 50%;
}
[data-kind='commit'] .spine::after {
  border-radius: 2px;
}
[aria-pressed='true'] .spine::after {
  outline-color: #233851;
}
.copy,
.note,
.more {
  display: block;
}
.name {
  gap: 3px 7px;
}
.name b {
  font-size: 14px;
  letter-spacing: 0.005em;
  font-weight: 600;
  color: #edf3ff;
}
[data-kind='round'] .name b {
  font-size: 13px;
  color: #b9c8d9;
  font-weight: 500;
}
[data-kind='round'] .tags {
  float: right;
}
[data-kind='round'] .name {
  display: inline-flex;
}
.number {
  font: 12px/1.65 var(--work-mono, monospace);
  color: var(--mark);
}
.live {
  margin-left: auto;
  background: #215043;
  border-radius: 4px;
  padding: 0 6px;
  font-weight: 600;
}
.note {
  color: #ccd5e0;
  line-height: 1.55;
  margin-top: 1px;
}
.invalid .name b,
.tags .bad {
  color: #ffa5a1;
}
.tags,
.more {
  color: var(--soft);
  font-size: 12px;
  margin-top: 2px;
}
[aria-pressed='true'] .tags,
[aria-pressed='true'] .note {
  color: #d9e9ff;
}
.ok {
  color: #85dcbf;
}
.miss {
  color: #ffcc83;
}
</style>
