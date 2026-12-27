import { computed, ref, shallowRef } from 'vue'
import type { ProjectCapabilities } from '../../../host/src/editor/capabilities.ts'
import { currentEditorWorkspace, editorRequest } from './editor-api.ts'

type Entry = ProjectCapabilities['entries'][number]
export const kindLabels = {
  plugin: '插件',
  feature: '创作功能',
  activity: '活动',
  operation: '操作',
  state: '状态',
} satisfies Record<Entry['kind'], string>
export const sourceLabels = {
  official: '官方插件',
  plugin: '第三方插件',
  script: '包内脚本',
  pack: '世界包',
  draft: '创作草稿',
} satisfies Record<Entry['source']['kind'], string>

// These are workbench destinations, not plugin identities. Only the host assigns an editor to each plugin.
export const capabilityDestinations = {
  communication: '角色通讯录',
  autonomy: '角色自主机会',
  rules: '变量与世界事件',
  tables: '遭遇与委托表',
  gameplay: 'RPG 玩法',
  plugins: '插件配置',
  trpg: 'TRPG 跑团',
}
export type CapabilityDestination = keyof typeof capabilityDestinations

export function useCapabilityDirectory(packId: string) {
  const workspace = currentEditorWorkspace()
  const book = shallowRef<ProjectCapabilities>()
  const loading = ref(false)
  const error = ref('')
  const query = ref('')
  const kind = ref<Entry['kind'] | ''>('')
  const source = ref<Entry['source']['kind'] | ''>('')
  const selected = ref('')
  let request: AbortController | undefined

  function clearFilters() {
    query.value = kind.value = source.value = ''
  }

  async function reload() {
    request?.abort()
    const controller = (request = new AbortController())
    book.value = undefined
    error.value = ''
    loading.value = true
    try {
      if (workspace !== currentEditorWorkspace()) throw Error('工程已切换，请重新打开工程能力。')
      const result = await editorRequest<ProjectCapabilities>('capabilities', {}, workspace, controller.signal)
      if (controller.signal.aborted) return
      if (workspace !== currentEditorWorkspace() || result.packId !== packId)
        throw Error('工程已切换，请重新打开工程能力。')
      book.value = result
    } catch (e) {
      if (!controller.signal.aborted) error.value = (e as Error).message
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }

  const entries = computed(() => book.value?.entries ?? [])
  const plugins = computed(() => new Map(entries.value.filter(e => e.kind === 'plugin').map(e => [e.key, e])))
  const activities = computed(
    () => new Map(entries.value.filter(e => e.kind === 'activity').map(e => [e.key, e.title])),
  )
  function providerOf(row: Entry) {
    const plugin = plugins.value.get(row.source.id)
    return plugin?.source.kind === row.source.kind ? plugin : undefined
  }
  const matches = computed(() => {
    const text = query.value.trim().toLowerCase()
    return entries.value.filter(row => {
      if (kind.value && row.kind !== kind.value) return false
      if (source.value && row.source.kind !== source.value) return false
      if (!text) return true
      return [
        row.title,
        row.id,
        row.key,
        row.source.id,
        providerOf(row)?.title,
        row.activity,
        row.activity && activities.value.get(row.activity),
        ...row.dependencies,
      ]
        .join(' ')
        .toLowerCase()
        .includes(text)
    })
  })
  const current = computed(() => matches.value.find(row => row.id === selected.value) ?? matches.value[0])
  const provider = computed(() => current.value && providerOf(current.value))
  const destination = computed(() => {
    const row = provider.value
    if (!row?.route || row.reason || !Object.hasOwn(capabilityDestinations, row.route)) return
    return row.route as CapabilityDestination
  })
  return {
    book,
    loading,
    error,
    query,
    kind,
    source,
    selected,
    current,
    matches,
    plugins,
    activities,
    provider,
    destination,
    clearFilters,
    reload,
    cancel: () => request?.abort(),
  }
}
