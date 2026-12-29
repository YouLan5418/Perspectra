import { provide, inject, shallowRef, watch, type InjectionKey, type ShallowRef } from 'vue'
import type { OperationGrantBook } from '../../../host/src/editor/operation-grants.ts'
import { editorChanges, editorRequest } from './editor-api.ts'

type Catalogue = { operations: OperationGrantBook['operations']; error?: string }
const catalogueKey: InjectionKey<{ catalogue: ShallowRef<Catalogue>; reload: () => Promise<void> }> =
  Symbol('activity operations')

// Both activity editors and all ports share a single lookup for the active workspace.
export function watchOperationCatalogue(active: () => boolean) {
  const catalogue = shallowRef<Catalogue>({ operations: [] })
  let request = 0
  async function reload() {
    const sequence = ++request
    try {
      const { operations } = await editorRequest<OperationGrantBook>('operation-grants')
      if (sequence === request) catalogue.value = { operations }
    } catch (e) {
      if (sequence === request) catalogue.value = { operations: [], error: (e as Error).message }
    }
  }
  watch(
    active,
    (enabled, _, onCleanup) => {
      if (!enabled) return
      const refresh = () => void reload()
      editorChanges.addEventListener('change', refresh)
      onCleanup(() => {
        request++
        catalogue.value = { operations: [] }
        editorChanges.removeEventListener('change', refresh)
      })
      refresh()
    },
    { immediate: true },
  )
  return { catalogue, reload }
}
export function provideOperations(active: () => boolean) {
  provide(catalogueKey, watchOperationCatalogue(active))
}
export function useOperations() {
  return inject(catalogueKey)!
}
