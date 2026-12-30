import { computed, inject, onScopeDispose, provide, shallowReactive, watch, type InjectionKey, type Ref } from 'vue'
import type { CaseProposalCall } from '@perspectra/sdk/debug'

type Edit = { owner?: symbol; kind: 'raw' | 'reply' | 'live'; message: string; focus: () => void }

/** Only uncommitted subforms register here. Their text stays in the owning component. */
export function frameEdits() {
  const edits = shallowReactive(new Map<symbol, Edit>())
  return {
    set(key: symbol, edit?: Edit) {
      if (edit) edits.set(key, edit)
      else edits.delete(key)
    },
    pending: computed(() => {
      const all = Array.from(edits.values())
      return all.find(d => d.kind === 'raw') ?? all[0]
    }),
  }
}
const key: InjectionKey<ReturnType<typeof frameEdits>> = Symbol('frame-edits')
export function provideFrameEdits() {
  const edits = frameEdits()
  provide(key, edits)
  return edits.pending
}
function editor() {
  const store = inject(key)
  if (!store) throw new Error('调试表单需要调试器上下文。')
  return store
}
export function useFramePending() {
  return editor().pending
}
const inputScope: InjectionKey<symbol | null> = Symbol('frame-input')
/** Raw argument editors belong to their enclosing input. Until it is applied
 * or restored, other input changes could unmount it and discard the draft. */
export function provideInputScope() {
  const owner = Symbol()
  provide(inputScope, owner)
  const pending = useFramePending()
  return { owner, blocked: computed(() => !!pending.value && pending.value.owner !== owner) }
}
export function trackFrameEdit(
  dirty: () => boolean,
  kind: Edit['kind'],
  message: string,
  anchor: Ref<HTMLElement | undefined>,
  owner: symbol | null = inject(inputScope, null),
) {
  const store = editor(),
    id = Symbol()
  const focus = () => {
    const el = anchor.value
    if (!el) return
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true
    el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'center' })
  }
  watch(dirty, v => store.set(id, v ? { kind, message, focus, ...(owner ? { owner } : {}) } : undefined), {
    immediate: true,
    flush: 'sync',
  })
  onScopeDispose(() => store.set(id))
}

// A selector is JSON. Object ordering is incidental, array ordering is meaningful.
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(
      ([key, value]) => Object.hasOwn(b, key) && sameValue(value, (b as Record<string, unknown>)[key]),
    )
  )
}
export function sameProposal(a: CaseProposalCall, b: CaseProposalCall) {
  if (a.kind === 'move') return b.kind === 'move' && a.locationId === b.locationId
  if (a.kind === 'operation')
    return b.kind === 'operation' && a.interact === b.interact && a.target === b.target && sameValue(a.select, b.select)
  return b.kind === a.kind && a.name === b.name
}
