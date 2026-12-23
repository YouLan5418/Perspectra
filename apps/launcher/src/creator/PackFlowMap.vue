<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  landmarkScale,
  interpolate,
  layers,
  layoutWorld,
  lodWeights,
  smoothstep,
  zoomAt,
  type Camera,
  type Point,
  type FlowCard,
  type District,
  type Layer,
} from './pack-flow-model.ts'

const props = defineProps<{ districts: District[]; technical: boolean }>()
const emit = defineEmits<{ jump: [card: FlowCard]; inspect: [card: FlowCard, point: Point] }>()
const stage = ref<HTMLElement>(),
  world = ref<HTMLElement>(),
  viewport = ref<SVGRectElement>()
const hidden = ref<Layer[]>([]),
  level = ref(1),
  percent = ref(0)
const hovered = ref<string | null>(null),
  focused = ref<string | null>(null)
const map = computed(() => layoutWorld(props.districts))
const scale = computed(() => Math.min(126 / map.value.width, 96 / map.value.height))
const levels = ['主线', '剧情步骤', '上下文与规则', '完整细节']
function isLinkVisible(fromLayer?: Layer, toLayer?: Layer) {
  return (!fromLayer || !hidden.value.includes(fromLayer)) && (!toLayer || !hidden.value.includes(toLayer))
}
const activeKey = computed(() => hovered.value ?? focused.value)
const highlight = computed(() => {
  const key = activeKey.value
  if (!key) return
  const region = map.value.regions.find(r =>
    r.items.some(p => p.nodeKey === key && isLinkVisible(p.card.layer) && (p.tier !== 'context' || level.value >= 3)),
  )
  if (!region) return
  const links = region.links.filter(
    l => isLinkVisible(l.fromLayer, l.toLayer) && (l.tier !== 'context' || level.value >= 3),
  )
  const nodes = new Set([key])
  const edges = new Set<string>()
  // 分别沿入边、出边遍历，避免从共用入口折回其他故事线。
  for (const forward of [true, false]) {
    const reached = new Set([key])
    for (const id of reached) {
      for (const l of links) {
        if ((forward ? l.fromKey : l.toKey) !== id) continue
        const to = forward ? l.toKey : l.fromKey
        reached.add(to)
        nodes.add(to)
        edges.add(l.fromKey + '→' + l.toKey)
      }
    }
  }
  return { region: region.key, nodes, edges }
})
function linkState(regionKey: string, fromKey: string, toKey: string) {
  if (highlight.value?.region !== regionKey) return ''
  return highlight.value.edges.has(fromKey + '→' + toKey) ? 'active' : 'muted'
}
function nodeState(regionKey: string, nodeKey: string) {
  if (highlight.value?.region !== regionKey) return ''
  return highlight.value.nodes.has(nodeKey) ? 'related' : 'dimmed'
}
let current: Camera = { x: 0, y: 0, z: 1 },
  target = current,
  frame = 0,
  last = 0,
  fit = true
let flight: { from: Camera; start: number } | undefined
let drag: { id: number; origin: Point; prev: Point; time: number; vx: number; vy: number } | undefined
let moved = false
let clickTimer: number | undefined
let paintedZoom = 0
let width = 0,
  height = 0
function overview() {
  const z = Math.min(0.35, (width - 32) / map.value.width, (height - 42) / map.value.height)
  return center({ x: map.value.width / 2, y: map.value.height / 2 }, Math.max(0.001, z), 0, 12)
}
function center(p: Point, z: number, offset = 0, bottom = 0) {
  return { x: (width - offset) / 2 - p.x * z, y: height / 2 - bottom - p.y * z, z }
}
function paint() {
  const { x, y, z } = current,
    el = world.value!,
    canvas = stage.value!
  el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + z + ')'
  canvas.style.backgroundPosition = x + 'px ' + y + 'px'
  const rect = viewport.value!
  rect.setAttribute('x', String(-x / z))
  rect.setAttribute('y', String(-y / z))
  rect.setAttribute('width', String(width / z))
  rect.setAttribute('height', String(height / z))
  if (z === paintedZoom) return
  paintedZoom = z
  const part = Math.log(z) / Math.log(4)
  const fraction = part - Math.floor(part),
    grid = 20 * 4 ** fraction
  const blend = smoothstep(0.18, 0.95, fraction)
  canvas.style.backgroundSize = grid + 'px ' + grid + 'px,' + grid / 4 + 'px ' + grid / 4 + 'px'
  canvas.style.setProperty('--major', String(0.21 * (1 - blend)))
  canvas.style.setProperty('--minor', String(0.21 * blend))
  const lod = lodWeights(z)
  for (const [key, value] of Object.entries(lod)) {
    el.style.setProperty('--' + key, String(value))
    el.style.setProperty('--' + key + '-visibility', value < 0.02 ? 'hidden' : 'visible')
  }
  el.style.setProperty('--inverse', String(landmarkScale(z, map.value.minLayerGap, map.value.maxScale)))
  percent.value = Math.round(z * 100)
  level.value = lod.level
}
function stop() {
  cancelAnimationFrame(frame)
  frame = 0
  flight = undefined
  target = current
  window.clearTimeout(clickTimer)
}
function tick(now: number) {
  const dt = Math.max(0, now - last)
  last = now
  const t = flight
    ? smoothstep(0, 340, now - flight.start)
    : 1 - Math.exp((-dt * (target.z === current.z ? 8 : 16)) / 1000)
  current = interpolate(flight?.from ?? current, target, t)
  if (
    t === 1 ||
    (Math.abs(current.z - target.z) < 0.00001 && Math.hypot(current.x - target.x, current.y - target.y) < 0.04)
  ) {
    current = target
    flight = undefined
    frame = 0
  } else frame = requestAnimationFrame(tick)
  paint()
}
function animate(next: Camera, flying = false) {
  target = next
  fit = false
  flight = flying ? { from: current, start: performance.now() } : undefined
  if (!frame) {
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }
}
function flyTo(point: Point, offset = 0, z = 1.18) {
  animate(center(point, z, offset), true)
}
defineExpose({ flyTo })
function full() {
  focused.value = null
  animate(overview(), true)
  fit = true
}
function changeLevel(n: number) {
  if (n === 1) return full()
  const anchor = { x: width / 2, y: height / 2 }
  const { x, y, z } = current
  const nearby = map.value.regions.reduce((best, r) => {
    const distance = (p: Point) => Math.hypot(p.x * z + x - anchor.x, p.y * z + y - anchor.y)
    return distance(r) < distance(best) ? r : best
  })
  const next = [0, 0, 0.84, 1.18, 1.54][n]!
  if (n === 3 && nearby.support) flyTo({ x: nearby.support.x + nearby.support.width / 2, y: nearby.y }, 0, next)
  else if (level.value === 1 || n === 2) flyTo(nearby, 0, next)
  else animate(zoomAt(current, anchor, next), true)
}
function wheel(e: WheelEvent) {
  if (drag) return
  if (flight || target.z === current.z) stop()
  const rect = stage.value!.getBoundingClientRect()
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1)
  const z = Math.min(
    2.5,
    Math.max(overview().z * 0.7, target.z * Math.exp(-delta * (e.ctrlKey ? 0.008 : target.z < 0.35 ? 0.0036 : 0.0018))),
  )
  animate(zoomAt(current, { x: e.clientX - rect.left, y: e.clientY - rect.top }, z))
}
function start(e: PointerEvent) {
  if (e.button !== 0 || drag) return
  stop()
  moved = false
  const p = { x: e.clientX, y: e.clientY }
  drag = { id: e.pointerId, origin: p, prev: p, time: e.timeStamp, vx: 0, vy: 0 }
  ;(e.target as Element).setPointerCapture(e.pointerId)
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  const x = e.clientX,
    y = e.clientY
  if (!moved && Math.hypot(x - drag.origin.x, y - drag.origin.y) < 4) return
  moved = true
  const dx = x - drag.prev.x,
    dy = y - drag.prev.y,
    dt = Math.max(10, e.timeStamp - drag.time)
  drag = { ...drag, prev: { x, y }, time: e.timeStamp, vx: dx / dt, vy: dy / dt }
  current = target = { ...current, x: current.x + dx, y: current.y + dy }
  fit = false
  paint()
}
function end(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  if (moved && e.type === 'pointerup' && e.timeStamp - drag.time < 90) {
    const duration = Math.min(116, 300 / Math.hypot(drag.vx, drag.vy))
    animate({ ...current, x: current.x + drag.vx * duration, y: current.y + drag.vy * duration })
  }
  drag = undefined
}
function clearFocus(e: MouseEvent) {
  if (moved) return
  if (!(e.target as Element | null)?.closest('button')) focused.value = null
}
function inspect(e: MouseEvent, card: FlowCard, point: Point, nodeKey?: string) {
  if (moved && e.detail) return
  if (nodeKey) focused.value = nodeKey
  if (e.type === 'contextmenu') {
    window.clearTimeout(clickTimer)
    emit('inspect', card, point)
    return
  }
  if (card.nodeId === 'presets' || card.nodeId === 'communication') {
    emit('jump', card)
    return
  }
  if (e.detail > 1) {
    window.clearTimeout(clickTimer)
    flyTo(point, 0, nodeKey ? Math.min(2, Math.max(0.88, current.z * 1.42)) : 0.88)
    return
  }
  if (!e.detail) emit('inspect', card, point)
  else clickTimer = window.setTimeout(() => emit('inspect', card, point), 230)
}
function navigate(e: MouseEvent) {
  const rect = (e.currentTarget as SVGElement).getBoundingClientRect()
  flyTo(
    {
      x: ((e.clientX - rect.left) / rect.width) * map.value.width,
      y: ((e.clientY - rect.top) / rect.height) * map.value.height,
    },
    0,
    Math.max(0.84, current.z),
  )
}
const observer = new ResizeObserver(() => {
  const w = stage.value?.clientWidth,
    h = stage.value?.clientHeight
  if (!w || !h) return
  const dx = (w - width) / 2,
    dy = (h - height) / 2
  width = w
  height = h
  stop()
  current = target = fit ? overview() : { ...current, x: current.x + dx, y: current.y + dy }
  paint()
})
onMounted(() => {
  observer.observe(stage.value!)
})
onBeforeUnmount(() => {
  stop()
  observer.disconnect()
})
</script>
<template>
  <div class="map">
    <div class="controls">
      <div class="control-group">
        <button @click="full">一屏全览</button>
        <button
          v-for="(label, i) in levels"
          :key="label"
          :aria-pressed="level === i + 1"
          :title="label"
          @click="changeLevel(i + 1)"
        >
          L{{ i + 1 }}
        </button>
        <span class="zoom-readout">{{ percent }}% · {{ levels[level - 1] }}</span>
      </div>
      <div class="layer-group">
        <label v-for="layer in layers" :key="layer"
          ><input
            type="checkbox"
            :checked="!hidden.includes(layer)"
            @change="hidden = hidden.includes(layer) ? hidden.filter(l => l !== layer) : [...hidden, layer]"
          />{{ layer }}</label
        >
      </div>
    </div>
    <div class="surface">
      <div
        ref="stage"
        class="stage"
        @click="clearFocus"
        @wheel.prevent="wheel"
        @pointerdown="start"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="end"
      >
        <div ref="world" class="world">
          <div
            v-memo="[map, technical, hidden, activeKey, level]"
            class="world-content"
            :style="{ width: map.width + 'px', height: map.height + 'px' }"
          >
            <svg class="main-routes overview" width="100%" height="100%" aria-hidden="true">
              <g v-for="(edge, i) in map.edges" :key="i">
                <polyline
                  :points="edge.points"
                  :stroke="map.explicit ? '#72b8ce' : '#5e9bb0'"
                  stroke-width="2"
                  :style="{ strokeWidth: 'calc(2px * var(--inverse))' }"
                  fill="none"
                />
                <g
                  v-if="edge.branchLabel"
                  :transform="'translate(' + edge.branchLabel.x + ' ' + edge.branchLabel.y + ')'"
                >
                  <text
                    class="branch-label"
                    :x="edge.branchLabel.dir * 18"
                    :text-anchor="edge.branchLabel.dir > 0 ? 'start' : 'end'"
                    dominant-baseline="central"
                  >
                    {{ edge.label }}
                  </text>
                </g>
                <g :transform="edge.transform">
                  <path
                    d="M-6 -6 7 0 -6 6Z"
                    :fill="map.explicit ? '#b9efff' : '#8ed4e8'"
                    style="transform: scale(var(--inverse))"
                  />
                </g>
              </g>
            </svg>
            <template v-for="r in map.regions" :key="r.key">
              <div
                v-for="(box, i) in r.support ? [r.zone, r.support] : [r.zone]"
                :key="i"
                class="zone"
                :class="{ support: i }"
                :style="{
                  left: box.x + 'px',
                  top: box.y + 'px',
                  width: box.width + 'px',
                  height: box.height + 'px',
                }"
              >
                <span v-if="i">上下文与规则支路</span>
              </div>
            </template>
            <svg class="inner-links" width="100%" height="100%" aria-hidden="true">
              <g v-for="edge in map.edges" :key="edge.from + '→' + edge.to" class="rel-link story wings route">
                <path :d="edge.path" fill="none" />
                <path class="rel-arrow" :transform="edge.end" d="M-5 -9 0 0 5 -9Z" />
                <text :x="edge.labelX" :y="edge.labelY" text-anchor="middle">{{ edge.label }}</text>
              </g>
              <g v-for="r in map.regions" :key="r.key">
                <g
                  v-for="(l, j) in r.links"
                  v-show="isLinkVisible(l.fromLayer, l.toLayer)"
                  :key="j"
                  class="rel-link"
                  :data-from="l.fromKey"
                  :data-to="l.toKey"
                  :class="[l.kind, l.tier, linkState(r.key, l.fromKey, l.toKey)]"
                >
                  <path :d="l.d" fill="none" />
                  <path class="rel-arrow" :transform="l.arrowTransform" d="M-7 -4.5 1 0 -7 4.5Z" />
                  <g class="rel-tag" :transform="`translate(${l.labelX} ${l.labelY})`">
                    <rect
                      :x="-(l.label.length * 6.5 + 8)"
                      y="-10"
                      :width="l.label.length * 13 + 16"
                      height="20"
                      rx="10"
                    />
                    <text text-anchor="middle" dominant-baseline="central">{{ l.label }}</text>
                  </g>
                </g>
              </g>
            </svg>
            <template v-for="(r, i) in map.regions" :key="r.key + '-nodes'">
              <button
                class="landmark"
                :data-region="r.key"
                :title="[r.core.kind, r.core.title, r.core.lines[0]].filter(Boolean).join(' · ')"
                @contextmenu.prevent="inspect($event, r.core, r)"
                :style="{ left: r.x + 'px', top: r.y + 'px' }"
                @click="inspect($event, r.core, r)"
              >
                <small>{{ String(i + 1).padStart(2, '0') }}</small>
                <strong>{{ r.core.title }}</strong>
                <span>{{ r.core.lines[0] ?? '查看详情' }}</span>
              </button>
              <button
                v-for="p in r.items"
                v-show="!p.card.layer || !hidden.includes(p.card.layer)"
                :key="p.nodeKey"
                class="node"
                :data-node="p.nodeKey"
                :title="[p.card.title, ...(p.card.relations ?? [])].join(' · ')"
                :data-tone="p.tone"
                :data-step="p.step"
                @contextmenu.prevent="inspect($event, p.card, p, p.nodeKey)"
                :class="[p.tier === 'wings' ? 'wing' : p.tier, nodeState(r.key, p.nodeKey)]"
                :data-layer="p.card.layer"
                :style="{
                  left: p.x + 'px',
                  top: p.y + 'px',
                  width: p.width + 'px',
                  height: p.height + 'px',
                }"
                @mouseenter="hovered = p.nodeKey"
                @mouseleave="hovered === p.nodeKey && (hovered = null)"
                @click="inspect($event, p.card, p, p.nodeKey)"
              >
                <svg v-if="p.step === 5" width="100%" height="100%" viewBox="0 0 420 116" aria-hidden="true">
                  <polygon points="210,1 418,58 210,115 2,58" />
                </svg>
                <small
                  ><template v-if="p.step != null">Step {{ p.step }} · </template>{{ p.step === 0 ? '阶段入口 · ' : ''
                  }}{{ p.card.kind }} {{ technical ? p.card.id : '' }}</small
                >
                <strong>{{ p.card.title }}</strong>
                <span v-if="p.step !== 5 && p.card.lines[0]">{{ p.card.lines[0] }}</span>
                <div v-if="p.card.relations?.length" class="rels">
                  <em v-for="rel in p.card.relations" :key="rel">{{ rel }}</em>
                </div>
                <span v-if="p.step !== 5 && p.card.lines.length > 1" class="detail">{{
                  p.card.lines.slice(1).join(' · ')
                }}</span>
              </button>
            </template>
          </div>
        </div>
      </div>
      <svg
        class="mini"
        aria-label="小地图"
        :width="map.width * scale"
        :height="map.height * scale"
        :viewBox="[0, 0, map.width, map.height].join(' ')"
        @click="navigate"
      >
        <g class="routes">
          <g v-for="(edge, i) in map.edges" :key="i">
            <polyline :points="edge.points" stroke="#81b9d6" stroke-width="36" fill="none" />
            <path :transform="edge.transform" d="M-80 -75 95 0 -80 75Z" fill="#ddf7ff" />
          </g>
        </g>
        <circle v-for="r in map.regions" :key="r.key" :cx="r.x" :cy="r.y" r="115" fill="#95e1ce" />
        <rect ref="viewport" fill="#80ceff30" stroke="white" stroke-width="1.5" vector-effect="non-scaling-stroke" />
      </svg>
      <small class="hint">滚轮缩放 · 拖动平移 · 悬停高亮关联 · 右键详情 · 双击放大</small>
    </div>
  </div>
</template>
<style scoped>
.map {
  height: 100%;
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 6px 12px;
  background: var(--bar);
  font-size: 12px;
  color: var(--work-muted);
  min-width: 0;
}
.control-group,
.layer-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}
.zoom-readout {
  min-width: 96px;
  white-space: nowrap;
}
.controls label {
  display: flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}
.surface {
  flex: 1;
  position: relative;
  min-width: 0;
  min-height: 220px;
  overflow: hidden;
}
.stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background-color: #171d24;
  background-image:
    radial-gradient(circle, rgba(142, 176, 205, var(--major)) 1px, transparent 1.4px),
    radial-gradient(circle, rgba(142, 176, 205, var(--minor)) 1px, transparent 1.4px);
  touch-action: none;
  cursor: grab;
  user-select: none;
}
.stage:active {
  cursor: grabbing;
}
.world {
  position: absolute;
  transform-origin: 0 0;
}
.world-content {
  position: relative;
}
.main-routes {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}
.zone {
  position: absolute;
  z-index: 1;
  box-sizing: border-box;
  border-radius: 18px;
  background: #1b242ee0;
  border: 1px solid #334657;
  box-shadow: 0 12px 32px #090e1455;
  opacity: var(--core);
  visibility: var(--core-visibility);
  pointer-events: none;
}
.zone.support {
  opacity: var(--context);
  visibility: var(--context-visibility);
  border: 0;
  border-left: 2px dashed #56708b;
  border-radius: 0 18px 18px 0;
  text-align: center;
  padding-top: 22px;
}
.world .support span {
  color: #c5b5ed;
  letter-spacing: 0.12em;
  font-size: 15px;
}
.overview {
  opacity: var(--overview);
  visibility: var(--overview-visibility);
}
.branch-label {
  transform: scale(var(--inverse));
  font-size: 14px;
  fill: #e2f1ff;
  paint-order: stroke;
  stroke: #171d24;
  stroke-width: 6px;
  stroke-linejoin: round;
}
.route text {
  font-size: 14px;
  fill: #cde5f8;
  paint-order: stroke;
  stroke: #171d24;
  stroke-width: 10;
  stroke-linejoin: round;
}
.inner-links {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
}

.rel-link.wings {
  opacity: var(--wings);
  visibility: var(--wings-visibility);
}
.rel-link.context {
  opacity: var(--context);
  visibility: var(--context-visibility);
}
.rel-link.story path:first-child {
  stroke: #72c4dc;
  stroke-width: 2.2;
}
.rel-link.story .rel-arrow {
  fill: #9ce6f9;
}
.rel-link.data path:first-child {
  stroke: #6e8ea8;
  stroke-width: 1.7;
  stroke-dasharray: 5 4;
  opacity: 0.88;
}
.rel-link.data .rel-arrow {
  fill: #7da3c0;
  opacity: 0.92;
}
.rel-link .rel-tag rect {
  fill: #1b2835f2;
  stroke: #4c7388;
  stroke-width: 1;
}
.rel-link .rel-tag text {
  fill: #cbe6f5;
  font-size: 13px;
  font-weight: 500;
}
.rel-link.wings.active {
  opacity: var(--wings) !important;
}
.rel-link.context.active {
  opacity: var(--context) !important;
}
.rel-link.active path:first-child {
  stroke: #9af0d8 !important;
  stroke-width: 3 !important;
  stroke-dasharray: none !important;
  opacity: 1 !important;
}
.rel-link.active .rel-arrow {
  fill: #b8ffea !important;
  opacity: 1 !important;
}
.rel-link.active .rel-tag {
  opacity: 1 !important;
}
.rel-link.active .rel-tag rect {
  fill: #17333bf8;
  stroke: #89e8cf;
}
.rel-link.active .rel-tag text {
  fill: #e7fff8;
}
.rel-link.muted {
  filter: brightness(0.36);
}
.stage .world button:is(.node, .landmark) {
  --tone: #84d9c6;
  position: absolute;
  z-index: 3;
  transform: translate(-50%, -50%);
  text-align: left;
  display: flex;
  align-items: stretch;
  flex-direction: column;
  justify-content: flex-start;
  gap: 2px;
  line-height: 1.2;
  overflow: hidden;
  box-sizing: border-box;
  padding: 8px 11px !important;
  background: color-mix(in srgb, var(--tone) 9%, #17212b) !important;
  border: 1px solid color-mix(in srgb, var(--tone) 55%, #243141) !important;
  border-left: 5px solid var(--tone) !important;
  border-radius: 11px !important;
  box-shadow: 0 5px 13px #0d121938 !important;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}
.stage .world button:is(.node, .landmark):hover {
  background: #2e4050 !important;
  border-color: var(--tone) !important;
}
.stage .world button.node.core {
  text-align: center;
  justify-content: center;
}
.stage .world button.node.related {
  border-color: #9af0d8 !important;
  box-shadow:
    0 0 0 2px #84e8cf55,
    0 8px 20px #0a141b80 !important;
  z-index: 4;
}
.stage .world button.node.dimmed {
  filter: saturate(0.45) brightness(0.62);
}
.stage .world button.landmark {
  width: 360px;
  height: 52px;
  display: grid;
  grid-template-columns: 26px minmax(0, auto) minmax(80px, 1fr);
  align-items: center;
  gap: 10px;
  padding: 0 12px !important;
  border-radius: 8px !important;
  transform: translate(-50%, -50%) scale(var(--inverse));
  opacity: var(--overview);
  visibility: var(--overview-visibility);
  z-index: 5;
}

.stage .world button.node[data-tone='decision'] {
  --tone: #8aceff;
}
.stage .world button.node[data-tone='author'] {
  --tone: #ceb5ff;
}
.stage .world button.node[data-tone='quiet'] {
  --tone: #e2bf94;
}
.stage .world button.node[data-step='5'] {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 84px !important;
  align-items: center;
  justify-content: center;
  text-align: center;
  clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);
}
.node svg {
  position: absolute;
  inset: 0;
  z-index: -1;
  fill: #1e3a50;
  stroke: var(--tone);
  stroke-width: 2;
}
.node:is(.related, :hover) svg {
  fill: #21536a;
  stroke: #9af0d8;
  stroke-width: 4;
}
.world small {
  color: var(--tone);
  font-size: 12px;
}
.world strong {
  font-size: 15px;
  line-height: 1.3;
}
.world span {
  color: #c0ccda;
  font-size: 12.5px;
}
.world :is(span, strong, small) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  overflow: hidden;
  flex: none;
  overflow-wrap: anywhere;
}
.world strong,
.world .detail {
  -webkit-line-clamp: 2;
}
.rels {
  display: flex;
  flex: none;
  gap: 4px;
  margin-top: 2px;
  overflow: hidden;
  height: 20px;
}
.rels em {
  font-style: normal;
  font-size: 11px;
  line-height: 1.35;
  padding: 1px 5px;
  border-radius: 999px;
  background: #17222d;
  border: 1px solid #3c566b;
  color: #a9d9e8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.world .landmark :is(strong, small, span) {
  display: block;
  white-space: nowrap;
  text-overflow: ellipsis;
  min-width: 0;
}
.world .landmark strong {
  max-width: 202px;
  font-size: 16px;
}
.world .landmark small {
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.world .landmark span {
  font-size: 13px;
  text-align: right;
}
.world .node strong,
.world .landmark strong {
  color: #f1f6fc;
}
.world .node:has(.rels) strong {
  -webkit-line-clamp: 1;
}
.world .node .detail {
  font-size: 12px;
  line-height: 1.2;
}
.world .node:has(.rels) .detail,
.world .node.core .detail {
  -webkit-line-clamp: 1;
}
.world .node small {
  color: var(--tone);
  font-weight: 600;
}
.world .node[data-step='5'] strong {
  white-space: nowrap;
  max-width: 100%;
  display: block;
  text-overflow: ellipsis;
}
.core {
  opacity: var(--core);
  visibility: var(--core-visibility);
}
.wing {
  opacity: var(--wings);
  visibility: var(--wings-visibility);
}
.context {
  opacity: var(--context);
  visibility: var(--context-visibility);
}
.detail {
  opacity: var(--detail);
}
.mini {
  position: absolute;
  left: 10px;
  bottom: 8px;
  background: #222f3de8;
  outline: 1px solid #536474;
  border-radius: 5px;
  cursor: crosshair;
}
.hint {
  position: absolute;
  right: 14px;
  bottom: 10px;
  color: var(--work-muted);
  pointer-events: none;
}
@media (max-width: 650px) {
  .hint {
    display: none;
  }
}
</style>
