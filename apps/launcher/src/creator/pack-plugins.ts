import { computed, ref, shallowRef, watch } from 'vue'
import type { ConfigObject, ConfigRecords } from '@perspectra/world-pack/editor-config'
import type { cardsBook } from '../../../host/src/editor/cards.ts'
import type { PluginConfigBook } from '../../../host/src/editor/plugin-config.ts'
import { pluginFormProblem } from './config-form.ts'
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
  const cards = shallowRef<ReturnType<typeof cardsBook>>()
  const seats = ref<string[]>([])
  const id = ref(initialPlugin)
  const entry = computed(() => book.value?.entries.find(row => row.id === id.value))
  const saved = ref('')
  const text = ref('')
  const source = ref(false)
  const value = computed(() => parse(text.value))
  const dirty = computed(() => text.value !== saved.value || seats.value.length > 0)
  const formProblem = computed(() => pluginFormProblem(entry.value?.schema, value.value))
  const canUseForm = computed(() => !!value.value && !formProblem.value)
  const busy = ref(false)
  const notice = ref('')
  const error = ref('')
  const conflict = ref(false)
  const issues = shallowRef<NonNullable<ConfigRecords['issues']>>([])
  watch(
    text,
    () => {
      if (issues.value.length) {
        issues.value = []
        error.value = ''
      }
    },
    { flush: 'sync' },
  )

  function closePicker() {
    cards.value = undefined
    seats.value = []
  }

  function open(next: PluginConfigBook, selected: string, keepSource = false) {
    if (next.packId !== packId || workspace !== currentEditorWorkspace())
      throw Error('工程已更换，请重新打开插件配置。')
    closePicker()
    book.value = next
    id.value = next.entries.find(e => e.id === selected)?.id ?? next.entries[0]?.id ?? ''
    const original = entry.value?.text ?? ''
    const parsed = parse(original)
    saved.value = text.value = parsed ? JSON.stringify(parsed, null, 2) : original
    issues.value = entry.value?.issues ?? []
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
      const details = (failure as { details?: { pluginId?: string; issues?: ConfigRecords['issues'] } }).details
      if (entry.value && details?.pluginId === (entry.value.validatorId ?? entry.value.id) && details?.issues)
        issues.value = details.issues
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
      closePicker()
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
    if (!book.value || !entry.value || text.value === saved.value) return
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

  async function openTable() {
    const next = await editorRequest<PluginConfigBook>('plugin-configs', {}, workspace)
    if (!next.entries.some(item => item.id === 'official-cards')) throw Error('牌桌当前不可编辑，请重新读取插件列表。')
    open(next, 'official-cards')
  }

  function prepareCards() {
    return perform(async () => {
      await save()
      const table = await editorRequest<ReturnType<typeof cardsBook>>('cards', {}, workspace)
      if (workspace !== currentEditorWorkspace()) throw Error('工程已更换，请重新打开插件配置。')
      if (table.enabled && table.configExists) return openTable()
      cards.value = table
    })
  }

  function cancelCards() {
    closePicker()
    error.value = ''
    if (!book.value) return reload()
  }

  function enableCards() {
    return perform(async () => {
      const table = cards.value
      if (!table) return
      await save()
      await editorRequest('cards-enable', { file: table.file, base: table.config, npcIds: seats.value }, workspace)
      await openTable()
      notice.value = '牌桌已启用'
    })
  }

  function flush() {
    // Never activate a plugin implicitly when the author is still choosing seats.
    if (seats.value.length) {
      return perform(async () => {
        throw Error('请先选择「启用牌桌」或取消选人。')
      }, true)
    }
    if (dirty.value) return perform(save, true)
  }

  return {
    cards,
    seats,
    cancelCards,
    prepareCards,
    enableCards,
    book,
    entry,
    text,
    source,
    value,
    dirty,
    canUseForm,
    formProblem,
    busy,
    error,
    notice,
    issues,
    conflict,
    reload,
    select,
    flush,
    save: () => perform(save),
  }
}
