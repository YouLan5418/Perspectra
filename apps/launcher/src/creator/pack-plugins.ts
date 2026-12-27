import { computed, ref, shallowRef } from 'vue'
import type { ConfigObject } from '@perspectra/world-pack/editor-config'
import type { PluginConfigBook } from '../../../host/src/editor/plugin-config.ts'
import { pluginFormSupported } from './config-form.ts'
import { currentEditorWorkspace, editorRequest } from './editor-api.ts'

function parse(text: string): ConfigObject | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as ConfigObject
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
}

// The form and source tabs use the same draft. Hiding a field must never drop it from the payload.
export function usePackPlugins(packId: string, initialPlugin = '') {
  const workspace = currentEditorWorkspace()
  const book = shallowRef<PluginConfigBook>()
  const id = ref(initialPlugin)
  const entry = computed(() => book.value?.entries.find(row => row.id === id.value))
  const saved = ref('')
  const text = ref('')
  const source = ref(false)
  const value = computed(() => parse(text.value))
  const dirty = computed(() => text.value !== saved.value)
  const canUseForm = computed(() => !!value.value && pluginFormSupported(entry.value?.schema, value.value))
  const busy = ref(false)
  const notice = ref('')
  const error = ref('')
  const conflict = ref(false)

  function open(next: PluginConfigBook, selected: string, keepSource = false) {
    if (next.packId !== packId || workspace !== currentEditorWorkspace())
      throw Error('工程已更换，请重新打开插件配置。')
    book.value = next
    id.value = next.entries.find(e => e.id === selected)?.id ?? next.entries[0]?.id ?? ''
    const original = entry.value?.text ?? ''
    const parsed = parse(original)
    saved.value = text.value = parsed ? JSON.stringify(parsed, null, 2) : original
    source.value = keepSource || !canUseForm.value
    conflict.value = false
  }

  async function perform(task: () => Promise<void>, propagate = false) {
    if (busy.value) {
      if (propagate) throw Error('请等待插件配置保存完成。')
      return
    }
    busy.value = true
    error.value = notice.value = ''
    try {
      if (workspace !== currentEditorWorkspace()) throw Error('工程已更换，请重新打开插件配置。')
      await task()
    } catch (failure) {
      if ((failure as { status?: number }).status === 409) conflict.value = true
      error.value = (failure as Error).message
      if (propagate) throw failure
    } finally {
      busy.value = false
    }
  }

  function reload() {
    return perform(async () => {
      // Called on initial load or after a confirmed discard. Retire stale entries on revocation.
      book.value = undefined
      saved.value = text.value = ''
      conflict.value = false
      const next = await editorRequest<PluginConfigBook>('plugin-configs', {}, workspace)
      if (id.value && !next.entries.some(row => row.id === id.value)) {
        id.value = ''
        throw Error('所选插件已不可在此编辑。请重新读取当前工程的配置列表。')
      }
      open(next, id.value)
    })
  }

  async function save() {
    if (!book.value || !entry.value || !dirty.value) return
    if (!value.value) throw Error('配置必须是有效的 JSON 对象，已保留当前草稿。')
    const selected = entry.value
    const result = await editorRequest<PluginConfigBook>(
      'plugin-config-save',
      {
        id: selected.id,
        packHash: book.value.packHash,
        value: value.value,
      },
      workspace,
    )
    open(result, selected.id, source.value)
    notice.value = selected.title + '已保存'
  }

  function select(next: string) {
    return perform(async () => {
      await save()
      if (book.value) open(book.value, next)
    })
  }

  function flush() {
    if (dirty.value) return perform(save, true)
  }

  return {
    book,
    entry,
    text,
    source,
    value,
    dirty,
    canUseForm,
    busy,
    error,
    notice,
    conflict,
    reload,
    select,
    flush,
    save: () => perform(save),
  }
}
