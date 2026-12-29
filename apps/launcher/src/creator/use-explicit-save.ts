import { shallowRef } from 'vue'

// Only a direct save can be joined by navigation. A preview, reload or
// destructive conversion must still finish before leaving this editor.
export function useExplicitSave(save: () => Promise<void>) {
  const pending = shallowRef<Promise<void>>()
  function submit() {
    return (pending.value ??= save().finally(() => {
      pending.value = undefined
    }))
  }
  return { pending, submit }
}
