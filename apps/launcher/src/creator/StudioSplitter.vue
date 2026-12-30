<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{ panel: 'outline' | 'inspector' | 'interaction' | 'dock' | 'detail'; label: string }>()
const horizontal = props.panel === 'dock'
const direction = props.panel === 'outline' ? 1 : -1
const key = 'perspectra:studio:size:' + props.panel
const handle = ref<HTMLElement>()
const size = ref(0)
const min = ref(0)
const max = ref(0)
let drag: { pointer: number; start: number; size: number } | undefined
let preferred: number | undefined
let observer: ResizeObserver | undefined
function apply(value?: number) {
  const parent = handle.value?.parentElement
  if (!parent) return
  const extent = horizontal ? parent.clientHeight : parent.clientWidth
  if (!extent) return
  const ranges = {
    outline: [176, Math.min(440, extent * 0.32), Math.min(266, Math.max(214, extent * 0.175))],
    inspector: [264, Math.min(590, extent - 285), Math.min(380, Math.max(302, extent * 0.3))],
    interaction: [320, Math.min(1100, extent - 320), extent * 0.6],
    detail: [326, Math.min(810, extent - 364), Math.min(514, Math.max(388, extent * 0.37))],
    dock: [96, Math.min(600, extent * 0.55), Math.max(140, extent * 0.24)],
  } as const satisfies Record<string, readonly [number, number, number]>
  const [lower, upper, initial] = ranges[props.panel]
  min.value = lower
  max.value = Math.max(lower, Math.floor(upper))
  size.value = Math.round(Math.min(max.value, Math.max(lower, value ?? initial)))
  parent.style.setProperty('--' + props.panel + '-size', size.value + 'px')
}
function remember(reset = false) {
  preferred = reset ? undefined : size.value
  if (reset) apply()
  try {
    if (reset) localStorage.removeItem(key)
    else localStorage.setItem(key, String(size.value))
  } catch {
    // Resizing still works when the browser disables storage.
  }
}
function start(e: PointerEvent) {
  if (e.button !== 0 || drag || !handle.value) return
  handle.value.setPointerCapture(e.pointerId)
  drag = { pointer: e.pointerId, start: horizontal ? e.clientY : e.clientX, size: size.value }
}
function move(e: PointerEvent) {
  if (drag?.pointer !== e.pointerId) return
  apply(drag.size + direction * ((horizontal ? e.clientY : e.clientX) - drag.start))
}
function end(e: PointerEvent) {
  if (drag?.pointer !== e.pointerId) return
  drag = undefined
  if (e.type === 'pointerup') remember()
  else apply(preferred)
}
function resize(e: KeyboardEvent) {
  const keys = horizontal ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  if (e.key === 'Enter') remember(true)
  else if (keys.includes(e.key)) {
    apply(size.value + (keys[0] === e.key ? -1 : 1) * direction * (e.shiftKey ? 40 : 10))
    remember()
  } else return
  e.preventDefault()
}
onMounted(() => {
  try {
    const value = Number(localStorage.getItem(key))
    if (value > 0 && Number.isFinite(value)) preferred = value
  } catch {
    /* Optional local preference. */
  }
  apply(preferred)
  observer = new ResizeObserver(() => {
    if (!drag) apply(preferred)
  })
  observer.observe(handle.value!.parentElement!)
})
onBeforeUnmount(() => observer?.disconnect())
</script>
<template>
  <div
    ref="handle"
    role="separator"
    tabindex="0"
    class="studio-splitter"
    :class="panel + '-splitter'"
    :aria-orientation="horizontal ? 'horizontal' : 'vertical'"
    :aria-label="label"
    :aria-valuenow="size"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuetext="size + ' 像素'"
    :title="label + ' · 拖动或用方向键调整，双击或按 Enter 还原'"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="end"
    @pointercancel="end"
    @lostpointercapture="end"
    @dblclick="remember(true)"
    @keydown="resize"
  />
</template>
<style scoped>
.studio-splitter {
  position: relative;
  flex: 0 0 5px;
  background: var(--gutter);
  cursor: col-resize;
  touch-action: none;
  z-index: 2;
  user-select: none;
}
.studio-splitter::after {
  content: '';
  position: absolute;
  inset: 0 -2px;
}
.dock-splitter {
  cursor: row-resize;
}
.dock-splitter::after {
  inset: -2px 0;
}
.studio-splitter:is(:hover, :active, :focus-visible) {
  background: var(--accent);
  outline: none;
}
@media (max-width: 900px) {
  .outline-splitter {
    display: none;
  }
}
@media (max-width: 700px) {
  .inspector-splitter,
  .interaction-splitter {
    display: none;
  }
}
</style>
