import { computed, shallowRef, watch, type Ref } from 'vue'
import type { EditorGraphV2 } from '../../../host/src/editor/activity-graph.ts'

// Only the open graph is editable. Replacing a draft on save or replay is not an edit.
// Keep the persisted base separate so the host still checks for concurrent changes.
export function useFlowHistory(flow: Ref<EditorGraphV2 | undefined>) {
  const past = shallowRef<string[]>([])
  const future = shallowRef<string[]>([])
  const snapshot = computed(() => JSON.stringify(flow.value))
  let typing = false
  let grouped = false

  function textFocus(active: boolean) {
    typing = active
    grouped = false
  }
  function clear() {
    past.value = []
    future.value = []
    textFocus(false)
  }
  watch([flow, snapshot], ([graph, after], [previous, before]) => {
    if (graph !== previous) {
      if (graph?.key !== previous?.key) clear()
      grouped = false
      return
    }
    if (!graph || !before || before === after) return
    if (!grouped) past.value = [...past.value.slice(-31), before]
    grouped = typing
    future.value = []
  })
  function replay(redo: boolean) {
    const from = redo ? future : past
    const to = redo ? past : future
    const target = from.value.at(-1)
    if (!target || !flow.value) return false
    to.value = [...to.value, snapshot.value]
    from.value = from.value.slice(0, -1)
    flow.value = JSON.parse(target) as EditorGraphV2
    return true
  }
  return {
    snapshot,
    canUndo: computed(() => past.value.length > 0),
    canRedo: computed(() => future.value.length > 0),
    clear,
    textFocus,
    replay,
  }
}
