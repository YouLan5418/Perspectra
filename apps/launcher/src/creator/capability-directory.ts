import { computed, ref, shallowRef } from 'vue'
import type { ProjectCapabilities } from '../../../host/src/editor/capabilities.ts'
import { fields, kinds } from '@perspectra/world-pack/editor-fields'
import { formLabel } from './config-form.ts'
import { currentEditorWorkspace, editorRequest } from './editor-api.ts'
import { kindLabels, sourceLabels, capabilityDestinations } from '@perspectra/host/editor/activity-references'
export { kindLabels, sourceLabels, capabilityDestinations }
type Entry = ProjectCapabilities['entries'][number]
export type CapabilityDestination = keyof typeof capabilityDestinations

const contextLabels = new Map(
  Object.entries({
    activity: '活动流程',
    autoStart: '自动开始',
    interaction: '日常交互',
    travelLock: '地点通行锁',
  }),
)
const builtinFields = new Map(
  Object.entries({
    description: '描述',
    freeTalk: '自由发言',
    ports: '选项',
    ruling: '裁定',
    audience: '受众',
    speech: '玩家发言',
    effects: '赋值',
    nextActivity: '接力活动',
    conditions: '子条件',
    ref: '引用',
    negate: '取反',
    value: '值',
    text: '观察内容',
    entityId: '物品',
    to: '去向',
    target: '裁定变量',
    amount: '消耗数值',
    rejectReason: '拒绝原因',
    script: '脚本',
    parameters: '脚本参数',
    awarenessLevels: '自觉程度',
    claimStances: '判断立场',
    goalObjectiveKinds: '目标类型',
    goalStatuses: '目标状态',
    commitmentOrigins: '承诺来源',
    commitmentStatuses: '承诺状态',
    openLoopKinds: '未了事项类型',
    openLoopStatuses: '未了事项状态',
    relationshipTypes: '关系类型',
    relationshipStatuses: '关系状态',
    affectTypes: '情绪类型',
    expressionModes: '表达方式',
    durations: '持续时间',
    affectStatuses: '情绪状态',
    poleTendencies: '冲突倾向',
    resolutionKinds: '化解方式',
    tensionStatuses: '冲突状态',
  }),
)
const valueTypes = new Map(
  Object.entries({
    number: '数值',
    string: '文本',
    boolean: '布尔值',
    object: '对象',
    array: '数组',
    null: '空值',
  }),
)

function fieldName(row: Entry, key: string) {
  if (row.kind === 'authoring') {
    if (row.key === 'stage') return formLabel('stage', key)
    const record = kinds.find(k => k === row.key)
    return record && fields[record].find(f => f.key === key)?.label
  }
  if (row.kind === 'component') return formLabel('components', key)
  if (
    row.kind === 'setup' &&
    (row.key === 'world' || row.key === 'portrayal' || row.key === 'memory' || row.key === 'cognition')
  )
    return formLabel(row.key, key)
  if (row.source.kind === 'engine') return builtinFields.get(key)
}

function metadata(row: Entry) {
  const values: { label: string; text: string }[] = []
  if (row.phases?.length) values.push({ label: '活动阶段', text: row.phases.join('、') })
  if (row.contexts?.length)
    values.push({ label: '使用场景', text: row.contexts.map(key => contextLabels.get(key) ?? key).join('、') })
  if (row.fields?.length)
    values.push({
      label: '声明字段',
      text: row.fields
        .map(key => {
          const name = fieldName(row, key)
          return name && name !== key ? name + '（' + key + '）' : key
        })
        .join('、'),
    })
  if (row.valueType)
    values.push(
      row.kind === 'event'
        ? { label: '事件类型', text: row.valueType }
        : { label: '值类型', text: valueTypes.get(row.valueType) ?? row.valueType },
    )
  if (row.required !== undefined) values.push({ label: '是否必需', text: row.required ? '必需' : '可选' })
  if (row.binding) values.push({ label: '绑定目标', text: row.binding })
  return values
}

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

  function toggleKind(key: Entry['kind']) {
    kind.value = kind.value === key ? '' : key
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
  const categories = computed(() => {
    const counts = book.value?.coverage?.counts
    return (Object.keys(kindLabels) as Entry['kind'][]).flatMap(key => {
      const count = counts?.[key] ?? 0
      return count ? [{ key, title: kindLabels[key], count }] : []
    })
  })
  const matches = computed(() => {
    const text = query.value.trim().toLowerCase()
    return entries.value.filter(row => {
      if (kind.value && row.kind !== kind.value) return false
      if (source.value && row.source.kind !== source.value) return false
      if (!text) return true
      return [
        row.title,
        row.description,
        kindLabels[row.kind],
        sourceLabels[row.source.kind],
        row.valueType,
        ...(row.contexts ?? []),
        ...metadata(row).map(field => field.text),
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
  const details = computed(() => (current.value ? metadata(current.value) : []))
  const reason = computed(() => current.value?.reason ?? (current.value?.route ? undefined : provider.value?.reason))
  const destination = computed(() => {
    const route = current.value?.route ?? provider.value?.route
    if (!route || reason.value || route === 'capabilities' || !Object.hasOwn(capabilityDestinations, route)) return
    return route as CapabilityDestination
  })
  // The workbench accepts different selection keys for each page. A general page opens with no selection.
  const destinationId = computed(() => {
    const row = current.value
    if (!row) return
    if (destination.value === 'plugins') return provider.value?.key
    if (destination.value === 'scripts' && row.kind === 'script') return 'ruling/' + row.key
    if (
      (destination.value === 'pages' && row.kind === 'page') ||
      (destination.value === 'rules' && row.kind === 'event') ||
      (destination.value === 'activity' && row.kind === 'activity')
    )
      return row.key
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
    details,
    reason,
    destination,
    destinationId,
    categories,
    toggleKind,
    clearFilters,
    reload,
    cancel: () => request?.abort(),
  }
}
