<script lang="ts">
type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

// Around each obstacle's top/bottom edge, find the nearest free horizontal gap.
// All coordinates are viewport pixels. The target itself is also an obstacle.
export function helpPosition(
  target: Bounds,
  bubble: Pick<DOMRect, 'width' | 'height'>,
  viewport: Bounds,
  obstacles: Bounds[],
) {
  const gap = 6
  const { width, height } = bubble
  const preferredX = (target.left + target.right - width) / 2
  const preferredY = (target.top + target.bottom - height) / 2
  const boxes = [target, ...obstacles].sort((a, b) => a.left - b.left)
  const rows = new Set([preferredY, viewport.top, viewport.bottom - height])
  for (const r of boxes) {
    rows.add(r.bottom + gap)
    rows.add(r.top - gap - height)
  }
  let best: { left: number; top: number } | undefined
  let distance = Infinity
  for (const top of rows) {
    if (top < viewport.top || top + height > viewport.bottom || (top - preferredY) ** 2 >= distance) continue
    let start = viewport.left
    function tryGap(end: number) {
      if (end - start < width) return
      const left = Math.max(start, Math.min(end - width, preferredX))
      const d = (left - preferredX) ** 2 + (top - preferredY) ** 2
      if (d < distance) {
        distance = d
        best = { left, top }
      }
    }
    for (const box of boxes) {
      if (box.top >= top + height + gap || box.bottom + gap <= top) continue
      tryGap(Math.min(viewport.right, box.left - gap))
      start = Math.max(start, box.right + gap)
    }
    tryGap(viewport.right)
  }
  return best
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, useId } from 'vue'
import { CircleHelp, X } from '@lucide/vue'

const trigger = ref<HTMLButtonElement>()
const sheet = ref<HTMLDialogElement>()
const tip = ref<HTMLElement>()
const tipId = 'workbench-tip-' + useId()
const entries = shallowRef<{ name: string; text: string }[]>([])
let root: HTMLElement
let anchor: HTMLElement | undefined
let delay: number | undefined
let keyboard = true
let pressedAt: { x: number; y: number } | undefined
let watcher: MutationObserver
const events = new AbortController()

function visible(el: HTMLElement) {
  return (
    el.getClientRects().length &&
    !el.closest('[hidden],[aria-hidden=true]') &&
    getComputedStyle(el).visibility === 'visible'
  )
}
function caption(el: HTMLElement) {
  const title = el.dataset.helpLabel?.trim() || el.ariaLabel?.trim()
  if (title) return title
  // Only the static label itself, never descendant input values, options or code.
  const label = el.matches('button,summary') ? el : el.closest('label')
  return (
    Array.from(label?.childNodes ?? [])
      .filter(n => n.nodeType === Node.TEXT_NODE)
      .map(n => n.textContent)
      .join('')
      .trim() || '操作'
  )
}
function collect() {
  const unique = new Map<string, { name: string; text: string }>()
  for (const el of root.querySelectorAll<HTMLElement>('[data-help]')) {
    const text = el.dataset.help?.trim()
    if (!text || !visible(el)) continue
    const name = caption(el)
    unique.set(JSON.stringify([name, text]), { name, text })
  }
  entries.value = [...unique.values()]
}

function hide() {
  clearTimeout(delay)
  if (!anchor) return
  const description = anchor.getAttribute('aria-describedby')
  if (description?.split(/\s+/).includes(tipId)) {
    const other = description.replace(tipId, '').trim()
    if (other) anchor.setAttribute('aria-describedby', other)
    else anchor.removeAttribute('aria-describedby')
  }
  if (tip.value) tip.value.hidden = true
  anchor = undefined
  watcher.disconnect()
}

const protectedAreas = [
  'button,select,input,textarea,summary,a[href],[role=button],[contenteditable=true]',
  'pre,code,.cm-editor,.monaco-editor,[data-help],[role=alert],.warning,.studio-status',
  '.frame-lab :is(.lab-topbar,.panel-title,.dock-head,.inspector-tabs,.sub-tabs,.menu-pair),.knowledge-check .entry',
  '.review-counts,[data-outcome],.history .point,.history .tracking,.history footer,.knowledge-check .assertions,.role-review',
].join(',')
function place(el: HTMLElement, bubble: HTMLElement) {
  const bounds = { left: 8, top: 8, right: innerWidth - 8, bottom: innerHeight - 8 }
  const boxes = Array.from(root.querySelectorAll(protectedAreas), item => item.getBoundingClientRect()).filter(
    r => r.width && r.height && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight,
  )
  bubble.classList.remove('compact')
  const point = helpPosition(el.getBoundingClientRect(), bubble.getBoundingClientRect(), bounds, boxes)
  if (point) return point
  // Dense forms can use the existing empty space between the two status labels.
  const status = root.querySelector('.studio-status')
  if (!status) return
  bubble.classList.add('compact')
  const bar = status.getBoundingClientRect()
  const left = Math.max(bounds.left, (status.querySelector('span')?.getBoundingClientRect().right ?? bar.left) + 8)
  const right = Math.min(bounds.right, status.querySelector('small')?.getBoundingClientRect().left || bar.right) - 8
  const { width, height } = bubble.getBoundingClientRect()
  if (width <= right - left && height <= bar.height && bar.bottom <= innerHeight && bar.top >= 0)
    return { left: (left + right - width) / 2, top: (bar.top + bar.bottom - height) / 2 }
}

function show() {
  const bubble = tip.value
  const text = anchor?.dataset.help?.trim()
  if (!anchor || !bubble || !text || !root.contains(anchor) || !visible(anchor)) return hide()
  bubble.hidden = false
  bubble.textContent = text
  const point = place(anchor, bubble)
  if (!point) return hide()
  bubble.style.left = point.left + 'px'
  bubble.style.top = point.top + 'px'
  const before = anchor.getAttribute('aria-describedby') || ''
  if (!before.split(/\s+/).includes(tipId)) anchor.setAttribute('aria-describedby', (before + ' ' + tipId).trim())
  observe()
}

function observe() {
  watcher.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-help', 'data-help-label', 'disabled', 'open', 'hidden', 'aria-hidden'],
  })
}
function openHelp() {
  hide()
  collect()
  sheet.value?.showModal()
  observe()
}
function closeHelp() {
  watcher.disconnect()
  entries.value = []
  trigger.value?.focus({ preventScroll: true })
}
function target(e: Event) {
  return e.target instanceof Element ? e.target.closest<HTMLElement>('[data-help]') : null
}

// A pointer can stay on the same button when returning from a preview.
// Recover on real movement too. Do not restart the delay on every pixel.
function hover(e: PointerEvent) {
  if (e.pointerType !== 'mouse' || e.buttons) return
  // After a click, a new control can land under a stationary mouse.
  // Wait for an intentional move before opening a tip for its replacement.
  if (pressedAt && pressedAt.x === e.clientX && pressedAt.y === e.clientY) return
  pressedAt = undefined
  const el = target(e)
  if (!el || el === anchor) return
  hide()
  anchor = el
  delay = window.setTimeout(show, 390)
}
onMounted(() => {
  root = trigger.value!.closest<HTMLElement>('.workbook')!
  const opts = { signal: events.signal, capture: true }
  watcher = new MutationObserver(changes => {
    if (changes.every(c => tip.value?.contains(c.target) || sheet.value?.contains(c.target))) return
    if (sheet.value?.open) collect()
    else if (anchor) show()
  })
  root.addEventListener('pointerover', hover, opts)
  root.addEventListener('pointermove', hover, opts)
  root.addEventListener(
    'pointerout',
    e => {
      if (anchor && target(e) === anchor && !(e.relatedTarget instanceof Node && anchor.contains(e.relatedTarget)))
        hide()
    },
    opts,
  )
  root.addEventListener(
    'pointerdown',
    e => {
      pressedAt = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : undefined
      keyboard = false
      hide()
    },
    opts,
  )
  root.addEventListener(
    'focusin',
    e => {
      const el = target(e)
      if (!keyboard || !el) return
      hide()
      anchor = el
      show()
    },
    opts,
  )
  root.addEventListener(
    'focusout',
    e => {
      if (target(e) === anchor) hide()
    },
    opts,
  )
  window.addEventListener(
    'keydown',
    e => {
      keyboard = true
      if (e.key !== 'Escape' || e.isComposing || !anchor) return
      if (!tip.value?.hidden) {
        e.preventDefault()
        e.stopPropagation()
      }
      hide()
    },
    opts,
  )
  window.addEventListener('resize', hide, opts)
  window.addEventListener('blur', hide, { signal: events.signal })
  root.addEventListener('scroll', hide, opts)
})
onBeforeUnmount(() => {
  events.abort()
  hide()
  watcher.disconnect()
})
</script>

<template>
  <button ref="trigger" type="button" aria-label="操作说明" aria-haspopup="dialog" @click="openHelp">
    <CircleHelp aria-hidden="true" />
  </button>
  <div :id="tipId" ref="tip" role="tooltip" class="work-tip" hidden></div>
  <dialog ref="sheet" class="work-help" aria-label="操作说明" @close="closeHelp" @keydown.stop>
    <header>
      <h2>操作说明</h2>
      <button type="button" autofocus aria-label="关闭说明" @click="sheet?.close()"><X aria-hidden="true" /></button>
    </header>
    <dl tabindex="0">
      <div v-for="(entry, index) in entries" :key="index">
        <dt>{{ entry.name }}</dt>
        <dd>{{ entry.text }}</dd>
      </div>
    </dl>
  </dialog>
</template>

<style scoped>
.work-tip,
.work-help {
  color: var(--work-ink);
  background: var(--bar);
  white-space: normal;
  overflow-wrap: anywhere;
  border: 1px solid var(--work-line);
  box-shadow: 0 5px 18px #0004;
}
.work-tip {
  position: fixed;
  z-index: 110;
  pointer-events: none;
  width: max-content;
  max-width: min(320px, 100vw - 16px);
  padding: 7px 11px;
  line-height: 1.6;
  border-radius: 6px;
  border-color: var(--accent);
}
.work-tip.compact {
  max-width: calc(100vw - 16px);
  padding-block: 1px;
  line-height: 18px;
}
.work-help {
  margin: auto;
  padding: 0;
  width: min(490px, 100vw - 24px);
  max-height: calc(100dvh - 32px);
  overflow: hidden;
  user-select: text;
  border-radius: 12px;
  font-size: 14px;
}
.work-help[open] {
  display: flex;
  flex-direction: column;
}
.work-help::backdrop {
  background: #080c1480;
}
.work-help header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid var(--work-line);
}
.work-help h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.work-help dl {
  margin: 0;
  padding: 0 18px;
  overflow: auto;
  overscroll-behavior: contain;
  outline-offset: -3px;
}
.work-help dl > div {
  padding: 12px 0;
}
.work-help dl > div + div {
  border-top: 1px solid var(--work-line);
}
.work-help dt {
  font-weight: 600;
  color: var(--accent);
}
.work-help dd {
  margin: 4px 0 0;
  line-height: 1.65;
}
@media (pointer: coarse) {
  button {
    min-height: 40px;
    min-width: 40px;
  }
}
</style>
