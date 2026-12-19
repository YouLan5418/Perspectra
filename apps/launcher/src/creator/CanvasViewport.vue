<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { Maximize, Plus, Minus } from '@lucide/vue'
import type { Point } from './activity-flow-model.ts'
const props = defineProps<{ bounds: { x: number; y: number; width: number; height: number }[] }>()
const el = ref<HTMLElement>(),
  scale = ref(1),
  offset = ref<Point>({ x: 0, y: 0 })
const clamp = (v: number) => Math.min(2, Math.max(0.08, v))
let autoFit = true
function fit() {
  autoFit = true
  const root = el.value
  if (!root?.clientWidth || !props.bounds.length) return
  const left = Math.min(...props.bounds.map(p => p.x)),
    top = Math.min(...props.bounds.map(p => p.y))
  const w = Math.max(...props.bounds.map(p => p.x + p.width)) - left,
    h = Math.max(...props.bounds.map(p => p.y + p.height)) - top
  scale.value = clamp(Math.min(1, (root.clientWidth - 80) / w, (root.clientHeight - 100) / h))
  offset.value = {
    x: (root.clientWidth - w * scale.value) / 2 - left * scale.value,
    y: (root.clientHeight - h * scale.value) / 2 - top * scale.value,
  }
}
function center(p: Point, readable = false) {
  autoFit = false
  if (readable) scale.value = Math.max(0.85, scale.value)
  const root = el.value!
  offset.value = { x: root.clientWidth / 2 - p.x * scale.value, y: root.clientHeight / 2 - p.y * scale.value }
}
function reveal(bounds: { x: number; y: number; width: number; height: number }, added = false) {
  if (added && autoFit) fit()
  const root = el.value
  if (!root) return
  const x = offset.value.x + bounds.x * scale.value
  const y = offset.value.y + bounds.y * scale.value
  if (
    scale.value >= 0.75 &&
    x >= 12 &&
    y >= 12 &&
    x + bounds.width * scale.value <= root.clientWidth - 12 &&
    y + bounds.height * scale.value <= root.clientHeight - 42
  )
    return
  const width = bounds.width * scale.value
  const height = bounds.height * scale.value
  if (scale.value < 0.75 || width > root.clientWidth - 24 || height > root.clientHeight - 54) {
    center({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }, true)
    return
  }
  // Scroll only as far as needed. Leave nearby nodes and the user's zoom in place.
  autoFit = false
  offset.value.x += Math.max(12, Math.min(x, root.clientWidth - 12 - width)) - x
  offset.value.y += Math.max(12, Math.min(y, root.clientHeight - 42 - height)) - y
}
function point(e: PointerEvent | WheelEvent) {
  const rect = el.value!.getBoundingClientRect()
  return {
    x: (e.clientX - rect.left - offset.value.x) / scale.value,
    y: (e.clientY - rect.top - offset.value.y) / scale.value,
  }
}
function zoom(factor: number, e?: WheelEvent) {
  autoFit = false
  const focus = e ? point(e) : middle()
  const next = clamp(scale.value * factor)
  offset.value.x += focus.x * (scale.value - next)
  offset.value.y += focus.y * (scale.value - next)
  scale.value = next
}
function middle() {
  return {
    x: (el.value!.clientWidth / 2 - offset.value.x) / scale.value,
    y: (el.value!.clientHeight / 2 - offset.value.y) / scale.value,
  }
}
let drag:
  | { id: number; move: (e: PointerEvent) => void; done?: (e: PointerEvent) => void; cancel?: () => void }
  | undefined
function capture(
  e: PointerEvent,
  move: (e: PointerEvent) => void,
  done?: (e: PointerEvent) => void,
  cancel?: () => void,
) {
  if (drag || e.button !== 0) return
  el.value!.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, move, ...(done ? { done } : {}), ...(cancel ? { cancel } : {}) }
}
function pan(e: PointerEvent) {
  const start = offset.value
  capture(e, p => {
    autoFit = false
    offset.value = { x: start.x + p.clientX - e.clientX, y: start.y + p.clientY - e.clientY }
  })
}
function finish(e: PointerEvent) {
  if (drag?.id !== e.pointerId) return
  const action = drag
  drag = undefined
  if (e.type === 'pointerup') action.done?.(e)
  else action.cancel?.()
}
function move(e: PointerEvent) {
  if (drag?.id === e.pointerId) drag.move(e)
}
let observer: ResizeObserver | undefined
onMounted(() => {
  const root = el.value!
  let width = root.clientWidth,
    height = root.clientHeight
  fit()
  observer = new ResizeObserver(() => {
    if (!root.clientWidth || !root.clientHeight) return
    // Keep the author's chosen focal point when a dock opens or a pane is resized.
    if (autoFit || !width || !height) fit()
    else {
      offset.value.x += (root.clientWidth - width) / 2
      offset.value.y += (root.clientHeight - height) / 2
    }
    width = root.clientWidth
    height = root.clientHeight
  })
  observer.observe(root)
})
onBeforeUnmount(() => observer?.disconnect())
defineExpose({ point, center, reveal, fit, middle, capture })
</script>
<template>
  <div
    ref="el"
    class="canvas-grid"
    :style="{
      backgroundPosition: offset.x + 'px ' + offset.y + 'px',
      backgroundSize: Math.max(14, 24 * scale) + 'px ' + Math.max(14, 24 * scale) + 'px',
    }"
    @pointerdown="pan"
    @pointermove="move"
    @pointerup="finish"
    @lostpointercapture="finish"
    @pointercancel="finish"
    @wheel.prevent="zoom($event.deltaY > 0 ? 0.9 : 1.1, $event)"
  >
    <div class="plane" :style="{ transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + scale + ')' }">
      <slot />
    </div>
    <div class="zoom line" @pointerdown.stop>
      <button aria-label="缩小" @click="zoom(0.85)"><Minus /></button>{{ Math.round(scale * 100) }}%
      <button aria-label="放大" @click="zoom(1 / 0.85)"><Plus /></button
      ><button @click="fit"><Maximize />适应视野</button>
    </div>
  </div>
</template>
<style scoped>
.canvas-grid {
  position: relative;
  overflow: hidden;
  min-height: 0;
  flex: 1;
  touch-action: none;
  user-select: none;
  cursor: grab;
  background: #1f1f1f radial-gradient(#414141 1px, transparent 1px);
}
.plane {
  position: absolute;
  inset: 0 auto auto 0;
  transform-origin: 0 0;
}
.zoom {
  position: absolute;
  bottom: 10px;
  right: 10px;
  background: #2b2b2b;
  border: 1px solid #141414;
  padding: 3px;
  cursor: default;
}
</style>
