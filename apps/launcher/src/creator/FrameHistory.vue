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
    <header class="history-bar">
      <div class="identity">
        <History :size="15" aria-hidden="true" />
        <strong>执行树</strong>
        <span class="count-pill">{{ rows.length }}</span>
      </div>
      <div v-if="$slots.filters" class="slot-filters">
        <slot name="filters" />
      </div>
      <div class="bar-right">
        <button
          type="button"
          ref="findButton"
          class="icon-btn find-toggle"
          :aria-expanded="searching"
          aria-label="查找历史记录"
          data-help="在当前筛选的所有页中按角色、操作、状态或 #编号定位，不改变原顺序。"
          @click="toggleSearch"
        >
          <X v-if="searching" :size="14" aria-hidden="true" /><Search v-else :size="14" aria-hidden="true" />
        </button>
        <button
          v-if="pinned || !inPage"
          type="button"
          class="return"
          aria-label="回到最新记录"
          data-help="取消步骤和类型筛选，再次跟随实例最新停点（不会推进运行）。"
          @click="emit('latest')"
        >
          <LocateFixed :size="13" aria-hidden="true" /> 跟随最新
        </button>
        <span v-else class="tracking" data-help-label="跟随状态" data-help="当前自动跟随实例最新停点。">跟随中</span>
      </div>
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
        <ArrowUp :size="13" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="下个匹配"
        :disabled="!matches.length"
        data-help="跳到下一条匹配记录（Enter）。"
        @click="jump(1)"
      >
        <ArrowDown :size="13" aria-hidden="true" />
      </button>
    </div>
    <div class="point" v-if="pinned || !inPage">
      <button
        v-if="inPage"
        type="button"
        class="aim"
        aria-label="定位选中记录"
        data-help="滚动对准当前选中的记录，保留详情、筛选与实例停点。"
        @click="reveal(true)"
      >
        <Crosshair :size="13" aria-hidden="true" />回看 #{{ current }}
      </button>
      <span v-else>回看 #{{ current }}</span>
      <span class="live-pos">停点 #{{ live }}</span>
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
          <span class="step-slug">{{ group.start.step.stepId }}</span>
          <span class="branch-pill" :class="{ fork: group.start.step.branch !== 'main' }">{{
            group.start.step.branch === 'main' ? '主线' : '分支 · ' + group.start.step.branch
          }}</span>
          <span v-if="group.continued" class="cont-pill">续</span>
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
            <span class="row-head">
              <span class="number">#{{ row.entry.index }}</span>
              <b class="title">{{ rowTitle(row.entry, c) }}</b>
              <span v-if="preview.notes.length" class="inline-notes">
                <span class="note" v-for="(note, i) in preview.notes" :key="i">{{ note }}</span>
              </span>
              <span
                v-if="preview.extra"
                class="more"
                :data-help-label="'记录 #' + row.entry.index"
                :data-help="'另有 ' + preview.extra + ' 项内容，选中后在右侧详情查看。'"
                >+{{ preview.extra }}</span
              >
              <span class="tail">
                <span class="tag-chip" v-for="tag in preview.tags" :key="tag">{{ tag }}</span>
                <span
                  v-if="row.checks.length"
                  class="check-chip"
                  :class="preview.failed ? 'bad' : preview.missing ? 'miss' : 'ok'"
                >
                  {{ row.checks.length }} 断言{{ preview.failed ? ' · ' + preview.failed + ' 失败' : ''
                  }}{{ preview.missing ? ' · ' + preview.missing + ' 未核实' : '' }}
                </span>
                <span v-if="row.entry.index === live" class="live">停点</span>
              </span>
            </span>
          </span>
        </button>
      </div>
    </div>
    <footer v-if="pages > 1 || !inPage">
      <button
        aria-label="较早一页"
        :disabled="page === 0"
        data-help="显示前一页，保留右侧正在看的记录。"
        @click="go(-1)"
      >
        <ChevronLeft :size="14" aria-hidden="true" /> 较早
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
        较新 <ChevronRight :size="14" aria-hidden="true" />
      </button>
    </footer>
  </section>
</template>
<style scoped>
.history {
  --grid-line: #343d48;
  --soft: #9aa9ba;
  --base: #181d24;
  min-width: 0;
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  background: var(--base);
  color: #dce4ef;
  font-size: 13px;
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.history-bar,
footer,
.identity,
.bar-right,
.point,
.turn-name {
  display: flex;
  align-items: center;
  gap: 6px;
}
.history-bar {
  flex-wrap: wrap;
  justify-content: space-between;
  min-height: 36px;
  padding: 5px 10px;
  background: #20262f;
  border-bottom: 1px solid var(--grid-line);
  color: var(--soft);
  flex: none;
}
.slot-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  flex: 1 1 auto;
  min-width: 0;
}
.identity {
  flex: none;
  gap: 5px;
}
.identity strong {
  color: #eaf1fb;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
.identity svg {
  color: #82b5f6;
}
.count-pill {
  font-size: 11px;
  color: #a9bacd;
  background: #2b3340;
  border-radius: 999px;
  padding: 0 6px;
  line-height: 18px;
}
.bar-right {
  flex: none;
  margin-left: auto;
}
.point {
  justify-content: space-between;
  padding: 2px 10px;
  min-height: 26px;
  font-size: 12px;
  color: #b7d5f7;
  background: #1d2e41;
  border-bottom: 1px solid #2e4359;
  flex: none;
}
.live-pos {
  color: #8fd7be;
}
.history .point button.aim:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent !important;
  color: #c8e1ff !important;
  border-color: transparent !important;
  min-height: 22px !important;
  padding: 0 4px !important;
  font-size: 12px !important;
  margin-inline-start: -4px;
}
.history .point button.aim:not(.port):is(:hover, :focus-visible) {
  background: #2d4662 !important;
  border-color: #5b89b8 !important;
}
footer {
  justify-content: space-between;
  border-top: 1px solid var(--grid-line);
  padding: 4px 10px;
  background: #20262f;
  color: var(--soft);
  font-size: 12px;
  flex: none;
}
.history .find {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  background: #1e2732;
  border-bottom: 1px solid var(--grid-line);
  flex: none;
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
  min-height: 26px !important;
  padding: 3px 7px !important;
  font-size: 12px;
}
.history .find-toggle[aria-expanded='true'] {
  background: #2d4961 !important;
  color: #d4e9ff !important;
}
.history .entry[data-match='true'] .number {
  color: #ffe3a8;
  background: #4e3b22;
  border-radius: 3px;
  padding: 0 3px;
}
.history :is(footer, header, .find) button:not(.port) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px !important;
  min-height: 24px !important;
  font-size: 12px !important;
  border-radius: 4px !important;
}
.history .tracking {
  color: #7bd6b6;
  font-size: 11px;
  white-space: nowrap;
  cursor: help;
}
.stream {
  min-height: 0;
  flex: 1;
  overflow: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 4px 10px 10px 8px;
}
.turn {
  margin-bottom: 6px;
}
.turn-name {
  padding: 6px 4px 4px;
  font-size: 12px;
  color: var(--soft);
  flex-wrap: wrap;
}
.turn-name b {
  color: #d8e7fb;
  font-weight: 600;
}
.step-slug {
  font-family: var(--work-mono, monospace);
  font-size: 11px;
  color: #a9bfd6;
}
.branch-pill,
.cont-pill {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 3px;
  background: #242d38;
  color: #9bb1c7;
}
.branch-pill.fork {
  background: #3d311f;
  color: #ffc982;
}
.turn-name::after {
  content: '';
  height: 1px;
  background: #2d3642;
  flex: 1;
}
.history .stream .turn button.entry:not(.port) {
  --mark: #85a6cc;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-height: 28px;
  border: 1px solid transparent !important;
  border-radius: 5px !important;
  padding: 4px 8px 4px 6px !important;
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  gap: 7px;
  color: #dbe3ee !important;
  background: transparent !important;
  text-align: left;
  line-height: 1.45 !important;
  font-size: 13px !important;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
  appearance: none;
  margin-block: 1px;
}
.history .stream .turn button.entry:not([data-kind='round']):not(.port) {
  padding-left: 16px !important;
}
.history .stream .turn button.entry[data-kind='commit'] {
  --mark: #69d2af;
}
.history .stream .turn button.entry[data-kind='decision'] {
  --mark: #a8a9f8;
}
.history .stream .turn button.entry[data-kind='tree'] {
  --mark: #e8bc72;
}
.history .stream .turn button.entry[data-kind='round'] {
  --mark: #7d96b3;
  min-height: 24px;
  padding-block: 2px !important;
  opacity: 0.88;
}
.history .stream .turn button.entry.rejected {
  --mark: #f6be78;
}
.history .stream .turn button.entry.invalid {
  --mark: #f88f8e;
  border-left: 1px solid var(--mark) !important;
}
.history .stream .turn button.entry[aria-current='step'] {
  background: #1d352f !important;
  border-color: #356558 !important;
}
.history .stream .turn button.entry:hover {
  background: #252f3b !important;
  opacity: 1;
}
.history .stream .turn button.entry[aria-pressed='true'] {
  background: #1e3a56 !important;
  border-color: #5d9ce2 !important;
  opacity: 1;
}
.history .stream .turn button.entry.invalid[aria-pressed='true'] {
  border-color: #e47d7a !important;
  background: #402a33 !important;
}
.spine {
  display: flex;
  justify-content: center;
  position: relative;
}
.spine::before {
  content: '';
  position: absolute;
  border-left: 1px solid #394452;
  top: -5px;
  bottom: -6px;
}
.entry:first-of-type .spine::before {
  top: 8px;
}
.entry:last-of-type .spine::before {
  bottom: calc(100% - 9px);
}
.spine::after {
  z-index: 0;
  content: '';
  margin-top: 6px;
  width: 7px;
  height: 7px;
  background: var(--mark);
  outline: 2px solid var(--base);
  border-radius: 50%;
}
[data-kind='commit'] .spine::after {
  border-radius: 2px;
  width: 8px;
  height: 8px;
}
[aria-pressed='true'] .spine::after {
  outline-color: #1e3a56;
}
.copy {
  display: block;
  min-width: 0;
}
.row-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 7px;
}
.number {
  font: 11px/1.6 var(--work-mono, monospace);
  color: var(--mark);
  flex: none;
}
.title {
  font-size: 13px;
  font-weight: 600;
  color: #edf3ff;
  flex: none;
}
[data-kind='round'] .title {
  font-size: 12px;
  color: #aebecf;
  font-weight: 500;
}
.inline-notes {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  color: #bcc8d6;
  font-size: 12px;
  min-width: 0;
}
.inline-notes .note {
  display: inline;
  color: inherit;
}
.inline-notes .note + .note::before {
  content: '·';
  margin-right: 6px;
  color: #657689;
}
.more {
  font-size: 11px;
  color: #93a7bd;
  background: #252e39;
  padding: 0 5px;
  border-radius: 3px;
  flex: none;
}
.tail {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-left: auto;
  flex: none;
}
.tag-chip,
.check-chip,
.live {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 3px;
  line-height: 18px;
  white-space: nowrap;
}
.tag-chip {
  background: #242e3a;
  color: #b4c4d6;
}
.check-chip.ok {
  background: #1b3830;
  color: #82dbb9;
}
.check-chip.bad {
  background: #47292e;
  color: #ffa5a1;
}
.check-chip.miss {
  background: #3f3220;
  color: #f8ca82;
}
.live {
  background: #1d4a3d;
  color: #89e5c6;
  font-weight: 600;
}
.invalid .title {
  color: #ffa5a1;
}
[aria-pressed='true'] .inline-notes {
  color: #d7e7fb;
}
</style>
