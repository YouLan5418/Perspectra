<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { LocateFixed, Play } from '@lucide/vue'
import { saveDate, saveTurn, type SavePoint, type storyMap } from '../save-display.ts'

const props = defineProps<{
  graph: ReturnType<typeof storyMap>
  active: string
  selected: string
  real: boolean
}>()
const emit = defineEmits<{ select: [lineId: string, nodeId: string] }>()
const viewport = ref<HTMLElement>()
const width = ref(0)
const label = computed(() => Math.min(148, Math.max(84, width.value * 0.23)))
const step = computed(() =>
  Math.max(36, Math.min(132, (width.value - label.value - 64) / Math.max(1, props.graph.columns - 1))),
)
const pitch = computed(() => (props.graph.rows.length > 4 ? 40 : 54))
const x = (column: number) => 32 + column * step.value
const y = (row: number) => pitch.value * (row + 0.5)
const span = computed(() => Math.max(width.value - label.value, x(props.graph.columns - 1) + 32))
const height = computed(() => pitch.value * props.graph.rows.length)
const current = computed(() => props.graph.rows.find(r => r.line.id === props.active)?.line.currentNodeId)
const preview = ref<{ point: SavePoint; left: number; top: number; below: boolean }>()
function focusPoint(event: FocusEvent, point: SavePoint) {
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  const box = viewport.value!.getBoundingClientRect()
  if (rect.left < box.left + label.value || rect.right > box.right || rect.top < box.top || rect.bottom > box.bottom)
    center(point.node.id)
  hover(event, point)
}
function hover(event: Event, point: SavePoint) {
  const target = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const root = viewport.value!.getBoundingClientRect()
  const pane = viewport.value!.closest('.settings-pane')
  const below = target.top < (pane?.getBoundingClientRect().top ?? 0) + 140
  const half = Math.min(126, root.width / 2)
  preview.value = {
    point,
    below,
    left: Math.max(half, Math.min(root.width - half, target.left + target.width / 2 - root.left)),
    top: (below ? target.bottom : target.top) - root.top,
  }
}
function center(id?: string) {
  const point = props.graph.positions.get(id ?? '')
  const el = viewport.value
  if (!point || !el) return
  el.scrollLeft = x(point.column) - (el.clientWidth - label.value) / 2
  el.scrollTop = y(point.row) - el.clientHeight / 2
}
function pick(lineId: string, nodeId: string, locate = false) {
  preview.value = undefined
  emit('select', lineId, nodeId)
  if (locate) center(nodeId)
}
let observer: ResizeObserver
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (!entry?.contentRect.width) return
    width.value = viewport.value!.clientWidth
    preview.value = undefined
    nextTick(() => center(props.selected || current.value))
  })
  observer.observe(viewport.value!)
})
onUnmounted(() => observer.disconnect())
watch(
  () => props.active,
  () => center(current.value),
  { flush: 'post' },
)
function trace(index: number) {
  const { start, points } = props.graph.rows[index]!
  const targetY = y(index)
  const first = x(points[0]?.column ?? (start?.column ?? 0) + 1)
  const last = x(points.at(-1)?.column ?? (start?.column ?? 0) + 1)
  if (!start) return 'M ' + first + ' ' + targetY + ' H ' + last
  const left = x(start.column)
  const top = y(start.row)
  const bend = Math.min(10, step.value / 4)
  return `M ${left} ${top} C ${left} ${top + bend * 1.7}, ${first - bend * 2} ${top + bend}, ${first - bend * 2} ${top + pitch.value / 2} V ${targetY - bend} Q ${first - bend * 2} ${targetY}, ${first - bend} ${targetY} H ${last}`
}
</script>
<template>
  <section class="map" aria-label="时间线走向图">
    <div class="key">
      <span><i class="sample head"></i>当前时间线最近保存</span>
      <span><i class="sample chosen"></i>已选</span>
      <button v-if="current" @click="pick(active, current, true)"><LocateFixed :size="14" />定位当前</button>
    </div>
    <div class="field">
      <div ref="viewport" class="viewport" :style="{ '--rail': label + 'px' }" @scroll="preview = undefined">
        <div class="board" :style="{ width: label + span + 'px', height: height + 'px', '--pitch': pitch + 'px' }">
          <div class="labels">
            <button
              v-for="{ line, key, tipId } in graph.rows"
              :key="key"
              :class="{ active: line.id === active }"
              :title="line.name + ' · ' + (graph.positions.get(tipId)?.node.title ?? '定位保存点')"
              :aria-label="line.name + ' · 定位保存点 ' + (graph.positions.get(tipId)?.node.title ?? '')"
              @click="pick(line.id, tipId, true)"
            >
              <Play v-if="line.id === active && tipId === line.currentNodeId" :size="11" fill="currentColor" /><span
                >{{ line.name
                }}{{ tipId === line.currentNodeId ? '' : ' · ' + graph.positions.get(tipId)?.node.title }}</span
              >
            </button>
          </div>
          <div class="points" role="group" aria-label="全部保存点">
            <svg aria-hidden="true" :width="span" :height="height">
              <path
                v-for="({ line, key, points }, i) in graph.rows"
                :key="key"
                :d="trace(i)"
                :class="{ active: line.id === active }"
                :stroke-dasharray="points.length ? undefined : '4 4'"
              />
            </svg>
            <template v-for="({ line, key, points, start }, i) in graph.rows" :key="key">
              <button
                v-for="p in points"
                :key="p.node.id"
                class="point"
                :class="{ active: line.id === active, head: current === p.node.id }"
                :style="{ left: x(p.column) + 'px', top: y(i) + 'px' }"
                :aria-pressed="selected === p.node.id"
                :aria-label="
                  [
                    p.node.title,
                    line.name,
                    saveTurn(p.node.turn, real),
                    saveDate(p.node.createdAt),
                    current === p.node.id ? '当前时间线最近保存' : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                "
                @mouseenter="hover($event, p)"
                @mouseleave="preview = undefined"
                @focus="focusPoint($event, p)"
                @blur="preview = undefined"
                @click="pick(line.id, p.node.id)"
              >
                <i></i>
              </button>
              <span
                v-if="!points.length && start"
                class="unsaved"
                :style="{ left: x(start.column + 1) + 'px', top: y(i) + 'px' }"
                >暂无新保存点</span
              >
            </template>
          </div>
        </div>
      </div>
      <div
        v-if="preview"
        class="hint"
        :class="{ below: preview.below }"
        role="tooltip"
        :style="{ left: preview.left + 'px', top: preview.top + 'px' }"
      >
        <strong>{{ preview.point.node.title }}</strong>
        <span>{{ preview.point.line.name }} · {{ saveTurn(preview.point.node.turn, real) }}</span>
        <small>{{ saveDate(preview.point.node.createdAt) }}</small>
        <span v-if="preview.point.node.summary">{{ preview.point.node.summary }}</span>
      </div>
    </div>
  </section>
</template>
<style scoped>
.map {
  min-width: 0;
}
.key,
.key span,
.key button,
.labels button,
.point {
  display: flex;
  align-items: center;
  gap: 7px;
}
.key {
  flex-wrap: wrap;
  gap: 8px 17px;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--muted-foreground);
}
.key button {
  margin-left: auto;
  color: var(--foreground);
}
.key button:hover,
.labels button:hover {
  color: var(--primary);
}
.field {
  position: relative;
}
.viewport {
  max-height: clamp(168px, 32vh, 342px);
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--card-bg);
  border-radius: 12px;
  scroll-padding-left: var(--rail);
}
.board {
  position: relative;
  isolation: isolate;
}
.labels {
  position: sticky;
  left: 0;
  width: var(--rail);
  z-index: 1;
  background: var(--card-bg);
  border-right: 1px solid var(--border);
}
.labels button {
  padding: 0 12px 0 16px;
  height: var(--pitch);
  width: 100%;
  font-size: 13px;
  text-align: left;
}
.labels button span,
.hint strong,
.hint span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.labels button svg {
  flex: none;
}
.labels button.active {
  color: var(--primary);
  background: var(--selected);
  font-weight: 600;
}
.points {
  position: absolute;
  inset: 0 0 0 var(--rail);
  background-image: radial-gradient(circle, color-mix(in srgb, var(--faint) 17%, transparent) 0.85px, transparent 1px);
  background-size: 18px 18px;
}
.points svg {
  position: absolute;
  inset: 0;
  max-width: none;
  fill: none;
  stroke: var(--faint);
  stroke-width: 2;
}
.points svg .active {
  stroke: var(--primary);
}
.point,
.unsaved {
  position: absolute;
  transform: translate(-50%, -50%);
}
.unsaved {
  font-size: 12px;
  color: var(--muted-foreground);
  padding: 3px;
  white-space: nowrap;
  background: var(--card-bg);
}
.point {
  width: 36px;
  height: 38px;
  justify-content: center;
  color: var(--muted-foreground);
}
.point i,
.sample {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 2px var(--card-bg);
}
.point.active,
.point.head,
.sample.head {
  color: var(--primary);
}
.head i,
.sample.head {
  border: 3px solid currentColor;
  background: var(--card-bg);
  width: 15px;
  height: 15px;
}
.point:hover i,
.point:focus-visible i {
  outline: 5px solid var(--selected-border);
}
.point[aria-pressed='true'] i,
.sample.chosen {
  outline: 2px solid var(--foreground);
  outline-offset: 3px;
}
.sample,
.sample.head {
  height: 10px;
  width: 10px;
}
.sample.chosen {
  width: 6px;
  height: 6px;
  margin-inline: 4px;
}
.hint {
  position: absolute;
  z-index: 4;
  pointer-events: none;
  width: min(252px, 100%);
  transform: translate(-50%, -100%);
  background: var(--secondary);
  border: 1px solid var(--border-strong);
  box-shadow: 0 7px 22px #0003;
  border-radius: 10px;
  display: grid;
  gap: 3px;
  padding: 12px 15px;
  font-size: 13px;
}
.hint.below {
  transform: translate(-50%, 0);
}
.hint strong {
  font-size: 15px;
}
.hint small,
.hint span {
  color: var(--muted-foreground);
}
.hint span:last-child {
  color: var(--foreground);
}
@container pane (max-width:450px) {
  .labels button {
    padding: 0 6px;
    font-size: 12px;
    gap: 3px;
  }
  .key {
    column-gap: 11px;
  }
}
</style>
