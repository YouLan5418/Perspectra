<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import {
  Box,
  FolderOpen,
  FilePlus,
  PanelLeft,
  MessagesSquare,
  Image,
  ListChecks,
  RotateCcw,
  StepForward,
  MapPin,
  Users,
  Workflow,
  SlidersHorizontal,
  Play,
  FileBox,
  Search,
  Plus,
} from '@lucide/vue'
import { editorRequest, selectEditorWorkspace, editorChanges } from './editor-api.ts'
import ScenarioEditor from './ScenarioEditor.vue'
import { outcomes, type TestReport } from './scenario-model.ts'
import WorldMapCanvas from './WorldMapCanvas.vue'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import InteractionScript from './InteractionScript.vue'
import EncounterTables from './EncounterTables.vue'
import RulingScripts from './RulingScripts.vue'
import StageEditor from './StageEditor.vue'
import WorldSetupEditor from './WorldSetupEditor.vue'
import PluginConfigEditor from './PluginConfigEditor.vue'
import GameplayEditor from './GameplayEditor.vue'
import ItemUses from './ItemUses.vue'
import RpgRecordFields from './RpgRecordFields.vue'
import type { ItemUse } from '../../../host/src/editor/item-uses.ts'
import ActivityPageEditor from './ActivityPageEditor.vue'
import PresetEditor from './PresetEditor.vue'
import KnowledgeEditor from './KnowledgeEditor.vue'
import RuleEditor from './RuleEditor.vue'
import OpeningLocationIssues from './OpeningLocationIssues.vue'
import LocationOpening from './LocationOpening.vue'
import LocationItems from './LocationItems.vue'
import WorkOverview from './WorkOverview.vue'
import type { ActivityReference } from '../../../host/src/editor/activity-references.ts'
import ActivityEditor from './ActivityEditor.vue'
import {
  sections,
  fields,
  kinds,
  choiceNames,
  initialValues,
  openingLocationIssues,
  sceneBindingIssues,
  referenceCandidates,
  referencesTo,
  type RecordKind,
  type Values,
  type WorldRecord,
  type WorldField,
} from '@perspectra/world-pack/editor-fields'
import type { saveRecord, worldRecords } from '../../../host/src/editor/world-records.ts'
import type { previewOpening } from '../../../host/src/editor/workspace.ts'

type Book = ReturnType<typeof worldRecords>
type Receipt = ReturnType<typeof saveRecord>
const book = ref<Book>(),
  home = ref(false),
  picker = ref(false),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
type WorkSection =
  | RecordKind
  | 'map'
  | 'overview'
  | 'tests'
  | 'activity'
  | 'rules'
  | 'knowledge'
  | 'presets'
  | 'pages'
  | 'interactions'
  | 'tables'
  | 'scripts'
  | 'gameplay'
  | 'trpg'
  | 'communication'
  | 'autonomy'
  | 'stage'
  | 'setup'
const sectionLabels: Record<WorkSection, string> = {
  ...sections,
  map: '空间沙盘',
  overview: '作品总览',
  tests: '自动化测试',
  setup: '世界与角色开局',
  communication: '角色通讯录',
  autonomy: '角色自主机会',
  activity: '活动画布',
  rules: '变量与世界事件',
  interactions: '日常交互',
  tables: '遭遇与委托表',
  scripts: '规则脚本',
  knowledge: '知识库',
  presets: '文风与模型预设',
  gameplay: 'RPG 玩法',
  trpg: 'TRPG 跑团',
  stage: '舞台与美术',
  pages: '活动专属页面',
}
const tabs = [
  { title: '活动画布', main: 'activity', icon: Workflow, entries: ['activity'] },
  { title: '日常交互', main: 'interactions', icon: MessagesSquare, entries: ['interactions'] },
  { title: '世界地图', main: 'map', icon: MapPin, entries: ['map', 'location', 'scene', 'item'] },
  {
    title: '角色与认知',
    main: 'character',
    icon: Users,
    entries: ['character', 'setup', 'knowledge', 'communication', 'autonomy'],
  },
  { title: '舞台与美术', main: 'stage', icon: Image, entries: ['stage', 'pages'] },
  {
    title: '规则与玩法',
    main: 'overview',
    icon: SlidersHorizontal,
    entries: ['overview', 'tests', 'slot', 'rules', 'tables', 'gameplay', 'trpg', 'presets', 'scripts'],
  },
] satisfies { title: string; main: WorkSection; icon: typeof Workflow; entries: WorkSection[] }[]
const activeTab = computed(() => tabs.find(t => (t.entries as WorkSection[]).includes(section.value))!)
const map = ref<InstanceType<typeof WorldMapCanvas>>(),
  mapId = ref('')
const narrow = window.matchMedia('(max-width: 900px)')
const outline = ref(!narrow.matches),
  query = ref('')
function resizeOutline() {
  outline.value = !narrow.matches
}
onMounted(() => narrow.addEventListener('change', resizeOutline))
onBeforeUnmount(() => narrow.removeEventListener('change', resizeOutline))
const catalog = ref<EditorProject>()
const dock = ref<'console' | 'refs' | 'validation'>('console'),
  expanded = ref(false)
const historyLines = ref<{ text: string; failed: boolean }[]>([]),
  simulation = ref<string[]>([])
const problems = computed(() => locationIssues.value.length + bindingIssues.value.length)
function showDock(tab: typeof dock.value) {
  dock.value = tab
  expanded.value = true
  if (tab === 'refs' && section.value !== 'activity') void loadReaderRefs()
}
function showSimulation(lines: string[]) {
  simulation.value = lines
  if (lines.length) showDock('console')
}
function status(text: string, failed = false) {
  if (!text) return
  historyLines.value = [{ text, failed }, ...historyLines.value].slice(0, 30)
  if (failed) showDock('console')
}
watch(error, text => status(text, true))
watch(notice, text => status(text))
const groups = computed(() => {
  const q = query.value.toLowerCase().trim()
  type Entry = { title: string; kind: WorkSection; id?: string; tag?: string }
  const result: { name: string; icon: typeof Workflow; entries: Entry[] }[] = []
  function add(name: string, icon: typeof Workflow, entries: Entry[]) {
    const matches = entries.filter(r => [name, r.title, r.id, r.tag].join(' ').toLowerCase().includes(q))
    if (matches.length || !q) result.push({ name, icon, entries: matches })
  }
  for (const [kind, name, icon] of [
    ['location', '地点', MapPin],
    ['character', '角色', Users],
    ['item', '物品', Box],
  ] as const)
    add(
      name,
      icon,
      (book.value?.records ?? [])
        .filter(r => r.kind === kind)
        .map(r => ({ title: r.name, id: r.id, kind: kind === 'location' ? 'map' : kind })),
    )
  const editing = section.value === 'activity' ? activity.value?.current : undefined
  const graphs = [...(editing ? [editing] : []), ...(catalog.value?.graphs ?? []).filter(g => g.key !== editing?.key)]
  add('活动', Workflow, [
    ...graphs.map(g => ({
      kind: 'activity' as const,
      id: g.key,
      title: g.title,
      tag: 'graphVersion' in g ? 'v2' : 'v1',
    })),
    ...(catalog.value?.scripts ?? []).map(key => ({
      kind: 'scripts' as const,
      id: 'activity/' + key,
      title: key,
      tag: '手写',
    })),
  ])
  add(
    '规则与模块',
    SlidersHorizontal,
    tabs.flatMap(t => t.entries.map(kind => ({ kind, title: sectionLabels[kind] }))),
  )
  return result
})
async function readCatalog() {
  const version = workspaceVersion.value
  try {
    const p = await editorRequest<EditorProject>('open')
    if (version === workspaceVersion.value) catalog.value = p
  } catch (e) {
    if (version === workspaceVersion.value) status('活动目录读取失败 · ' + (e as Error).message, true)
  }
}
async function playOpening() {
  const result = await editorRequest<Awaited<ReturnType<typeof previewOpening>>>('opening', { text: line.value })
  trial.value = result
  notice.value = '试玩开局 · ' + (result.notice || result.transcript.at(-1)?.text || '已完成')
}
async function simulate() {
  if (section.value !== 'activity') await choose('activity')
  if (section.value === 'activity' && !error.value) await activity.value?.toggleTrial()
}
async function exportPack() {
  await save()
  const out = await editorRequest<{ directory: string }>('export')
  notice.value = '已导出到 ' + out.directory
  showDock('console')
}
const facetNames = {
  basic: '基本资料',
  setup: '设定与认知',
  portrait: '立绘',
  contacts: '通讯录',
  rpg: 'RPG 属性',
  items: '此地物品',
  background: '地点背景',
}
type Facet = keyof typeof facetNames
const facet = ref<Facet>('basic')
const facetEditor = ref<{ flush: () => Promise<void> }>()
const facets = computed<Facet[]>(() => {
  if (record.value?.kind === 'location') return ['basic', 'items', 'background']
  if (record.value?.kind !== 'character') return []
  const enabled = book.value?.enabledPlugins
  const result: Facet[] = ['basic', 'setup', 'portrait']
  if (!enabled || enabled.includes('official-communication')) result.push('contacts')
  if (!enabled || enabled.includes('official-rpg')) result.push('rpg')
  return result
})
async function changeFacet(next: Facet) {
  if (next === facet.value) return
  await run(async () => {
    await save()
    await refresh()
    const current = book.value?.records.find(r => r.kind === section.value && r.id === record.value?.id)
    pick(current)
    facet.value = facets.value.includes(next) ? next : 'basic'
  })
}
const returnRef = ref<ActivityReference>()
const recordCounts = computed(
  () => new Map(kinds.map(k => [k as WorkSection, book.value?.records.filter(r => r.kind === k).length ?? 0])),
)
watchEffect(() => {
  document.title = [book.value?.title, '包编辑', 'Perspectra'].filter(Boolean).join(' · ')
})
const section = ref<WorkSection>('overview'),
  record = ref<WorldRecord>(),
  form = ref<Values>({}),
  draftNew = ref(false),
  search = ref(''),
  refSearch = ref<Record<string, string>>({})
const overview = ref<InstanceType<typeof WorkOverview>>()
const locationOpening = ref<InstanceType<typeof LocationOpening>>()
const activity = ref<InstanceType<typeof ActivityEditor>>()
const stageEditor = ref<InstanceType<typeof StageEditor>>()
const setupEditor = ref<InstanceType<typeof WorldSetupEditor>>(),
  setupCharacter = ref<string>()
const pluginEditor = ref<InstanceType<typeof PluginConfigEditor>>(),
  contactCharacter = ref<string>()
const gameplayEditor = ref<InstanceType<typeof GameplayEditor>>()
const rpgRecord = ref<InstanceType<typeof RpgRecordFields>>(),
  itemUseVersion = ref(0)
const workspaceVersion = ref(0)
const scenarioEditor = ref<InstanceType<typeof ScenarioEditor>>()
const testing = ref(false),
  stale = ref(false),
  testReport = ref<TestReport>(),
  testMessage = ref(''),
  previewUrl = ref('')
let cancellation: AbortController | undefined
function invalidate() {
  if (testReport.value || testing.value) stale.value = true
}
watch(
  () => activity.value?.current,
  (current, previous) => {
    if (current && current === previous && section.value === 'activity') invalidate()
  },
  { deep: true },
)
function markEdited(event: Event) {
  const el = event.target
  if (el instanceof HTMLInputElement && el.type === 'search') return
  if (section.value !== 'tests') invalidate()
}
onMounted(() => editorChanges.addEventListener('change', invalidate))
onBeforeUnmount(() => {
  editorChanges.removeEventListener('change', invalidate)
  cancellation?.abort()
})
async function verify(id?: string) {
  if (testing.value || busy.value) return
  const controller = new AbortController()
  cancellation = controller
  testing.value = true
  testMessage.value = '正在保存当前编辑…'
  showDock('validation')
  try {
    await save()
    controller.signal.throwIfAborted()
    showDock('validation')
    testReport.value = undefined
    stale.value = false
    testMessage.value = id ? '正在验证当前用例…' : '正在构建并运行全部校验…'
    const report = await editorRequest<TestReport>('tests-run', id ? { ids: [id] } : {}, undefined, controller.signal)
    if (cancellation !== controller) return
    testReport.value = report
    testMessage.value = (id ? '当前用例' : '全部校验') + ' · ' + report.durationMs + ' ms'
  } catch (e) {
    if (cancellation === controller)
      testMessage.value = controller.signal.aborted ? '已取消本次校验' : '校验未完成 · ' + (e as Error).message
  } finally {
    if (cancellation === controller) {
      testing.value = false
      cancellation = undefined
    }
  }
}
async function locateTest(id: string, position: number) {
  await choose('tests')
  if (!error.value && section.value === 'tests') await scenarioEditor.value?.locate(id, position)
}
const stubHint = '桩模型 · 未配置计划的角色默认沉默 · 临时存档'
function previewStub(fromCase = false) {
  if (busy.value) return
  const popup = window.open('about:blank', '_blank')
  if (popup) popup.opener = null
  void run(async () => {
    try {
      await save()
      const scenario = fromCase ? scenarioEditor.value?.scenario : undefined
      const data = await editorRequest<{ url: string }>('interaction-preview', {
        ...scenario?.start,
        npcPlans: scenario?.npcPlans,
      })
      previewUrl.value = data.url
      if (popup && !popup.closed) popup.location.replace(data.url)
      notice.value = stubHint + ' · 零费用，无需 API Key'
      showDock('console')
    } catch (e) {
      popup?.close()
      throw e
    }
  })
}
const gameplayLocation = ref<string>()
const initialField = ref<string>(),
  initialEvent = ref<string>()
const pageKey = ref<string>()
const interactionsEditor = ref<InstanceType<typeof InteractionScript>>()
const tablesEditor = ref<InstanceType<typeof EncounterTables>>()
const tableKey = ref<string>()
const scriptsEditor = ref<InstanceType<typeof RulingScripts>>()
const scriptKey = ref<string>()
const pageEditor = ref<InstanceType<typeof ActivityPageEditor>>()
const presetEditor = ref<InstanceType<typeof PresetEditor>>()
const presetKey = ref<string>()
const knowledgeEditor = ref<InstanceType<typeof KnowledgeEditor>>()
const knowledgeId = ref<string>()
type AuthorReference = { section: 'knowledge' | 'presets' | 'pages' | 'rules'; id: string; label: string }
const actorUses = ref<ActivityReference[]>([])
const readerRefs = ref<AuthorReference[]>([])
async function loadReaderRefs(e?: Event) {
  const id = record.value?.id
  const kind = record.value?.kind
  if ((e && !(e.target as HTMLDetailsElement).open) || (kind !== 'character' && kind !== 'location')) return
  try {
    const results = await Promise.all(
      (kind === 'character'
        ? ['knowledge-references', 'preset-references', 'event-references']
        : ['event-references', 'knowledge-references']
      ).map(operation => editorRequest<AuthorReference[]>(operation, { kind, id })),
    )
    const uses = await editorRequest<ActivityReference[]>('activity-references', {
      kind: kind === 'character' ? 'present' : 'location',
      id,
    })
    if (record.value?.id === id) {
      readerRefs.value = results.flat()
      actorUses.value = uses
    }
  } catch (e) {
    error.value = (e as Error).message
  }
}
const ruleEditor = ref<InstanceType<typeof RuleEditor>>()
const activityOpened = ref(false)
const origin = ref<{ kind: RecordKind; id: string; search: string; facet: Facet }>()
const quick = ref(''),
  quickName = ref(''),
  modal = ref<'' | 'open' | 'new' | 'play'>(''),
  folder = ref('')
const opening = ref({ title: '', player: '玩家', companion: '', location: '' }),
  line = ref(''),
  trial = ref<Awaited<ReturnType<typeof previewOpening>>>()
const conflict = ref<{ key: string; current: string | string[]; proposed: string | string[] }>()
const lastSave = ref<Receipt>()
const rows = computed(
  () =>
    book.value?.records.filter(
      r => r.kind === section.value && (r.name + ' ' + r.id).toLowerCase().includes(search.value.toLowerCase()),
    ) ?? [],
)
function isRecord(kind: WorkSection): kind is RecordKind {
  return Object.hasOwn(fields, kind)
}
const currentFields = computed(() => (isRecord(section.value) ? fields[section.value] : []))
const dirty = computed(
  () => draftNew.value || (!!record.value && JSON.stringify(form.value) !== JSON.stringify(record.value.values)),
)
const playerId = computed(() => book.value?.records.find(r => r.kind === 'slot')?.values.characterId)
const previewRecords = computed(() => {
  const records = book.value?.records ?? []
  if (!dirty.value || (section.value !== 'character' && section.value !== 'scene')) return records
  const edited: WorldRecord = {
    kind: section.value,
    id: record.value?.id ?? '',
    name: String(form.value.displayName ?? record.value?.name ?? ''),
    file: record.value?.file ?? '',
    values: form.value,
  }
  return [...records.filter(r => r.kind !== edited.kind || r.id !== edited.id), edited]
})
const locationIssues = computed(() => openingLocationIssues(previewRecords.value))
const bindingIssues = computed(() => sceneBindingIssues(previewRecords.value))
function bindingsFor(kind: WorkSection, id: string) {
  return bindingIssues.value.filter(i =>
    kind === 'location' ? i.locationId === id : kind === 'scene' && i.scenes.some(s => s.id === id),
  )
}
const recordBindings = computed(() => bindingsFor(section.value, record.value?.id ?? ''))
function issuesFor(kind: WorkSection, id: string) {
  return locationIssues.value.filter(issue =>
    kind === 'character' ? issue.characterId === id : kind === 'scene' && issue.sceneId === id,
  )
}
const recordIssues = computed(() => issuesFor(section.value, record.value?.id ?? ''))
function invalidLocationField(field: string) {
  if (section.value === 'scene' && recordBindings.value.length && (field === 'locationId' || field === 'lifecycle'))
    return true
  return (
    !!recordIssues.value.length &&
    (section.value === 'character'
      ? field === 'initialLocationId'
      : field === 'locationId' || field === 'participantIds')
  )
}
async function locateOpeningField(kind: 'character' | 'scene', id: string, field: string) {
  if (section.value === kind && (record.value?.id ?? '') === id) {
    if (facet.value !== 'basic') {
      await changeFacet('basic')
      await nextTick()
    }
    document.getElementById('field-' + field)?.focus()
    return
  }
  await follow(kind, id, field)
}
const inbound = computed(() =>
  record.value && book.value ? referencesTo(book.value.records, record.value.kind, record.value.id) : [],
)
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v))
function pick(r?: WorldRecord) {
  if (r?.id !== record.value?.id || r?.kind !== record.value?.kind) facet.value = 'basic'
  readerRefs.value = []
  actorUses.value = []
  record.value = r
  form.value = r ? copy(r.values) : {}
  draftNew.value = false
  refSearch.value = {}
  quick.value = ''
  conflict.value = undefined
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  busy.value = true
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function refresh() {
  book.value = await editorRequest<Book>('records')
}
function view(kind: WorkSection, id?: string, field?: string) {
  facet.value = 'basic'
  if (narrow.matches) outline.value = false
  if (kind === 'map') mapId.value = id ?? ''
  simulation.value = []
  initialField.value = field
  if (kind === 'rules') initialEvent.value = id
  if (kind === 'tables') tableKey.value = id
  if (kind === 'setup') setupCharacter.value = id
  if (kind === 'communication') contactCharacter.value = id
  if (kind === 'gameplay') gameplayLocation.value = id
  if (kind === 'pages') pageKey.value = id
  if (kind === 'scripts') scriptKey.value = id
  if (kind === 'activity') activityOpened.value = true
  if (kind === 'knowledge') knowledgeId.value = id
  if (kind === 'presets') presetKey.value = id
  section.value = kind
  search.value = ''
  pick(kind === 'activity' ? undefined : book.value?.records.find(r => r.kind === kind && (!id || r.id === id)))
}
async function save() {
  if (section.value === 'tests') return scenarioEditor.value?.flush()
  if (section.value === 'map') return map.value?.flush()
  if (section.value === 'overview') return overview.value?.flush()
  if (section.value === 'stage') {
    await stageEditor.value?.flush()
    return
  }
  if (section.value === 'setup') {
    await setupEditor.value?.flush()
    return
  }
  if (section.value === 'trpg' || section.value === 'communication' || section.value === 'autonomy') {
    await pluginEditor.value?.flush()
    return
  }
  if (section.value === 'gameplay') {
    await gameplayEditor.value?.flush()
    return
  }
  if (section.value === 'interactions') {
    await interactionsEditor.value?.flush()
    return
  }
  if (section.value === 'tables') return tablesEditor.value?.flush()
  if (section.value === 'scripts') {
    await scriptsEditor.value?.flush()
    return
  }
  if (section.value === 'pages') {
    await pageEditor.value?.flush()
    return
  }
  if (section.value === 'presets') {
    await presetEditor.value?.flush()
    return
  }
  if (section.value === 'knowledge') {
    await knowledgeEditor.value?.flush()
    return
  }
  if (section.value === 'rules') {
    await ruleEditor.value?.flush()
    return
  }
  if (section.value === 'activity') {
    await activity.value?.flush()
    return
  }
  await facetEditor.value?.flush()
  await rpgRecord.value?.flush()
  await locationOpening.value?.flush()
  await saveWorldRecord()
}
async function saveWorldRecord() {
  if (!dirty.value) return
  const values = form.value
  try {
    const out = await editorRequest<Receipt>('record-save', {
      kind: section.value,
      id: record.value?.id,
      base: record.value?.values ?? null,
      values,
    })
    lastSave.value = out
    await refresh()
    pick(book.value?.records.find(r => r.kind === section.value && r.id === out.saved.id))
    notice.value = '已保存'
  } catch (e) {
    const d = (e as { details?: { field: string; current: string | string[]; proposed: string | string[] } }).details
    if (record.value && d?.field?.startsWith(record.value.id + '/'))
      conflict.value = { key: d.field.slice(record.value.id.length + 1), current: d.current, proposed: d.proposed }
    throw e
  }
}
async function saveRecordForTrial() {
  if (busy.value) throw new Error('请等当前记录操作完成')
  busy.value = true
  try {
    await saveWorldRecord()
  } finally {
    busy.value = false
  }
}
async function choose(kind: WorkSection, id?: string, field?: string, targetFacet?: Facet) {
  await run(async () => {
    await save()
    await refresh()
    if (kind === 'presets' && section.value === 'presets') await presetEditor.value?.reload()
    if (kind === 'knowledge' && section.value === 'knowledge') await knowledgeEditor.value?.reload()
    if (kind === 'map' && section.value === 'map' && id) await map.value?.focus(id)
    view(kind, id, field)
    if (targetFacet && facets.value.includes(targetFacet)) facet.value = targetFacet
    if (kind === 'activity') {
      await nextTick()
      await activity.value?.openActivity(id)
    }
    returnRef.value = undefined
    origin.value = undefined
  })
}
async function openDefinition(r: ActivityReference) {
  const section =
    r.kind === 'present'
      ? 'character'
      : r.kind === 'location'
        ? 'location'
        : r.kind === 'held'
          ? 'item'
          : r.kind === 'world'
            ? 'rules'
            : 'scripts'
  await choose(section, r.kind === 'script' ? 'ruling/' + r.id : r.id, r.kind === 'world' ? 'variable' : undefined)
  if (!error.value) returnRef.value = r
}
async function showOpeningIssues() {
  await choose('overview')
  await nextTick()
  document.getElementById('opening-diagnostics')?.focus()
}
async function focusActivity(key: string, id: string, field: string, reference?: string) {
  let opened = false
  await run(async () => {
    await save()
    view('activity')
    await nextTick()
    await activity.value?.openChoice(key, id)
    opened = true
  })
  if (opened) {
    await nextTick()
    activity.value?.focusField(field, reference)
  }
}
function openItemUse(use: ItemUse) {
  if (use.section === 'item' && record.value?.id === use.id) return rpgRecord.value?.focusField(use.field)
  if (use.section === 'activity' && use.choice)
    return focusActivity(use.id, use.choice, use.field, 'held/' + record.value?.id)
  return choose(use.section, use.id, use.field)
}
function begin() {
  if (!isRecord(section.value)) return
  pick()
  draftNew.value = true
  form.value = initialValues(section.value)
}
function options(f: WorldField) {
  if (!book.value || !isRecord(section.value)) return []
  const q = (refSearch.value[f.key] ?? '').toLowerCase(),
    v = form.value[f.key]
  return referenceCandidates(book.value.records, section.value, f.key).filter(
    r => r.id === v || (Array.isArray(v) && v.includes(r.id)) || (r.name + ' ' + r.id).toLowerCase().includes(q),
  )
}
function beginPlace(f: WorldField) {
  quick.value = f.key
  quickName.value = refSearch.value[f.key] ?? ''
}
async function addPlace(f: WorldField) {
  await run(async () => {
    const out = await editorRequest<Receipt>('record-save', {
      kind: 'location',
      base: null,
      values: { name: quickName.value },
    })
    await refresh()
    form.value[f.key] = out.saved.id
    refSearch.value[f.key] = ''
    quick.value = ''
    quickName.value = ''
  })
}
async function enter() {
  await run(async () => {
    const res = await editorRequest<{ workspace: string }>('workspace-select', {
      directory: folder.value,
      create: modal.value === 'new',
      ...opening.value,
    })
    const nextBook = await editorRequest<Book>('records', {}, res.workspace)
    const url = new URL(location.href)
    url.searchParams.set('workspace', res.workspace)
    history.replaceState(null, '', url)
    selectEditorWorkspace(res.workspace)
    workspaceVersion.value++
    cancellation?.abort()
    cancellation = undefined
    testing.value = false
    testReport.value = undefined
    testMessage.value = ''
    previewUrl.value = ''
    stale.value = false
    catalog.value = undefined
    historyLines.value = []
    query.value = ''
    expanded.value = false
    void readCatalog()
    book.value = nextBook
    returnRef.value = undefined
    activityOpened.value = false
    home.value = false
    view('overview')
    modal.value = ''
    origin.value = undefined
    lastSave.value = undefined
    trial.value = undefined
    line.value = ''
    folder.value = ''
    opening.value = { title: '', player: '玩家', companion: '', location: '' }
  })
}
async function initialize() {
  const s = await editorRequest<{ opened: boolean; picker: boolean }>('workspace-status')
  picker.value = s.picker
  home.value = !s.opened
  if (s.opened) {
    await refresh()
    void readCatalog()
    view('overview')
  } else {
    book.value = undefined
    pick()
  }
}
async function openModal(m: 'open' | 'new' | 'play') {
  await run(async () => {
    await save()
    modal.value = m
    trial.value = undefined
  })
}
async function follow(kind: RecordKind, id: string, key?: string) {
  await run(async () => {
    await save()
    const r = record.value
    if (r) origin.value = { kind: r.kind, id: r.id, search: search.value, facet: facet.value }
    view(kind, id)
    if (key) requestAnimationFrame(() => document.getElementById('field-' + key)?.focus())
  })
}
async function selectRecord(r: WorldRecord) {
  await run(async () => {
    await save()
    await refresh()
    facet.value = 'basic'
    pick(book.value?.records.find(x => x.kind === r.kind && x.id === r.id))
    if (recordBindings.value.length) {
      requestAnimationFrame(() =>
        document.getElementById(r.kind === 'scene' ? 'field-locationId' : 'scene-binding-problems')?.focus(),
      )
    } else if (recordIssues.value.length) {
      const field = r.kind === 'character' ? 'initialLocationId' : 'participantIds'
      requestAnimationFrame(() => document.getElementById('field-' + field)?.focus())
    }
  })
}
async function back() {
  const last = origin.value
  if (!last) return
  await run(async () => {
    await save()
    view(last.kind, last.id)
    if (facets.value.includes(last.facet)) facet.value = last.facet
    search.value = last.search
    origin.value = undefined
  })
}
function resolveConflict(keep: boolean) {
  const c = conflict.value
  if (!record.value || !c) return
  record.value = { ...record.value, values: { ...record.value.values, [c.key]: c.current } }
  if (!keep) form.value[c.key] = c.current
  conflict.value = undefined
  void run(save)
}
async function discardInput() {
  await run(async () => {
    const id = record.value?.id
    await refresh()
    pick(book.value?.records.find(r => r.kind === section.value && r.id === id) ?? rows.value[0])
  })
}
onMounted(() => {
  void run(initialize)
})
</script>
<template>
  <main class="workbook">
    <header class="studio-top">
      <div class="line">
        <button
          v-if="book && !modal"
          title="切换层级大纲"
          aria-label="切换层级大纲"
          :aria-expanded="outline"
          @click="outline = !outline"
        >
          <PanelLeft />
        </button>
        <b v-else>Perspectra Studio</b>
        <button v-if="book && !modal" class="project" :title="book.title" @click="choose('overview')">
          {{ book.title }}
        </button>
        <template v-if="picker && book && !modal">
          <button aria-label="打开作品" title="打开作品" :disabled="busy" @click="openModal('open')">
            <FolderOpen />
          </button>
          <button aria-label="新建作品" title="新建作品" :disabled="busy" @click="openModal('new')">
            <FilePlus />
          </button>
        </template>
      </div>
      <template v-if="book && !modal">
        <div class="line play-controls">
          <button :disabled="busy" :title="stubHint + ' · 零费用，无需 API Key'" @click="previewStub()">
            <Play />桩模型试玩
          </button>
          <button :disabled="busy" @click="openModal('play')">真模型试玩开局</button>
          <button :aria-pressed="!!activity?.simulating" :disabled="busy || activity?.busy" @click="simulate">
            <StepForward />{{ activity?.simulating ? '退出推演' : '推演' }}
          </button>
          <button
            v-if="activity?.simulating"
            aria-label="重置推演"
            title="重置推演"
            :disabled="busy || activity?.busy"
            @click="activity.reset()"
          >
            <RotateCcw />
          </button>
        </div>
        <div class="line top-actions">
          <button title="开局冲突、静态校验和自动化用例" @click="showDock('validation')">
            <ListChecks />校验与测试 {{ problems }}
          </button>
          <button class="primary" :disabled="busy" @click="run(exportPack)"><FileBox />导出世界包</button>
        </div>
      </template>
      <button v-if="testing" @click="cancellation?.abort()">取消校验</button>
    </header>
    <p v-if="error && (!book || modal)" role="alert">{{ error }}</p>
    <section v-if="home && !modal" class="home">
      <h1>我的作品</h1>
      <div class="entry">
        <button :disabled="busy" @click="openModal('open')">
          <b>打开已有包</b><span>继续编辑本机的世界源包 →</span></button
        ><button :disabled="busy" @click="openModal('new')"><b>新建作品</b><span>从角色和开局地点开始 →</span></button>
      </div>
    </section>
    <section
      v-if="modal"
      class="dialog"
      role="dialog"
      :aria-label="modal === 'play' ? '真模型试玩开局' : modal === 'new' ? '新建作品' : '打开已有包'"
    >
      <button class="close" :disabled="busy" @click="modal = ''">返回</button>
      <h1>{{ modal === 'play' ? '真模型试玩开局' : modal === 'new' ? '新建作品' : '打开已有包' }}</h1>
      <form v-if="modal !== 'play'" @submit.prevent="enter">
        <label
          >{{ modal === 'new' ? '新作品目录' : '已有源包目录' }} <em>必填</em
          ><input v-model="folder" required placeholder="输入本机目录路径"
        /></label>
        <template v-if="modal === 'new'"
          ><label
            v-for="(label, key) in {
              title: '作品名称',
              player: '玩家名',
              companion: '同行角色名',
              location: '开局地点',
            }"
            :key="key"
            >{{ label }} <em>必填</em><input required v-model="opening[key]" /></label
        ></template>
        <button class="primary" :disabled="busy">{{ modal === 'new' ? '创建并打开' : '打开世界包' }}</button>
      </form>
      <form v-else @submit.prevent="run(playOpening)">
        <label
          >玩家的第一句话<input
            required
            maxlength="2000"
            v-model="line"
            placeholder="阿林，今天怎么这么安静？" /></label
        ><button class="primary" :disabled="busy">开新档并发言</button>
        <p>每次使用独立新档和宿主配置的游戏模型。</p>
        <div v-if="trial" class="transcript">
          <p v-for="(r, i) in trial.transcript" :key="i">
            <b>{{ r.speaker }}</b> {{ r.text }}
          </p>
          <p v-if="trial.notice">{{ trial.notice }}</p>
        </div>
      </form>
    </section>
    <div v-if="book" :key="workspaceVersion" v-show="!modal" class="studio-body">
      <div class="studio-split" :inert="busy">
        <nav v-if="outline" class="outliner" aria-label="层级大纲">
          <h3>层级大纲</h3>
          <label class="line"
            ><Search /><input type="search" v-model="query" placeholder="搜索名称、ID 或模块" aria-label="搜索大纲"
          /></label>
          <div class="tree">
            <details v-for="group in groups" :key="group.name + !!query" open>
              <summary>
                <component :is="group.icon" />{{ group.name }} <small>{{ group.entries.length }}</small>
              </summary>
              <button
                v-for="row in group.entries"
                :key="row.kind + row.id"
                :title="row.id ?? row.title"
                :aria-current="
                  section === row.kind &&
                  (!row.id ||
                    row.id ===
                      (section === 'activity'
                        ? activity?.current?.key
                        : section === 'map'
                          ? map?.selected?.id
                          : section === 'scripts'
                            ? scriptKey
                            : record?.id))
                    ? 'page'
                    : undefined
                "
                @click="choose(row.kind, row.id)"
              >
                <span>{{ row.title }}</span
                ><small>{{ row.tag }}</small>
              </button>
            </details>
            <p v-if="!groups.length">无匹配对象</p>
          </div>
        </nav>
        <div class="studio-viewport">
          <nav class="studio-tabs" aria-label="工作区">
            <button
              v-for="tab in tabs"
              :key="tab.main"
              :aria-current="tab === activeTab ? 'page' : undefined"
              @click="choose(tab.main)"
            >
              <component :is="tab.icon" />{{ tab.title }}
            </button>
          </nav>
          <nav class="strip subviews" v-if="activeTab.entries.length > 1 || returnRef">
            <button
              v-if="returnRef"
              @click="
                focusActivity(
                  returnRef.activity,
                  returnRef.choice,
                  returnRef.field,
                  returnRef.kind + '/' + returnRef.id,
                )
              "
            >
              返回引用字段
            </button>
            <button v-for="key in activeTab.entries" :key="key" :aria-pressed="section === key" @click="choose(key)">
              {{ sectionLabels[key] }}
            </button>
          </nav>
          <div
            class="studio-content"
            :class="{
              records: currentFields.length,
              legacy: !['activity', 'map', 'interactions', 'tests'].includes(section),
            }"
            @input.capture="markEdited"
          >
            <ScenarioEditor
              v-if="section === 'tests'"
              ref="scenarioEditor"
              :report="testReport"
              :testing="testing"
              :stale="stale"
              @run="verify"
              @preview="previewStub(true)"
              @notice="
                text => {
                  notice = text
                  if (!testing) showDock('console')
                }
              "
              @changed="invalidate"
            />
            <WorldMapCanvas
              v-if="section === 'map'"
              ref="map"
              :book="book"
              :initial="mapId"
              :refresh="refresh"
              @open="choose"
              @update="book = $event"
              @status="status"
            />
            <WorkOverview
              ref="overview"
              v-if="section === 'overview'"
              :book="book"
              @activity="id => choose('activity', id)"
              @opening="openModal('play')"
              @slot="id => choose('slot', id)"
              @records="kind => choose(kind)"
              @script="id => choose('scripts', 'activity/' + id)"
              ><div v-if="locationIssues.length + bindingIssues.length" id="opening-diagnostics" tabindex="-1">
                <OpeningLocationIssues
                  :issues="locationIssues"
                  :bindings="bindingIssues"
                  @locate="locateOpeningField"
                /></div
            ></WorkOverview>
            <div v-if="section === 'stage'" class="activities"><StageEditor ref="stageEditor" /></div>
            <div v-if="section === 'setup'" class="activities">
              <WorldSetupEditor
                :key="(setupCharacter ?? '') + '/' + (initialField ?? '')"
                ref="setupEditor"
                :initial-kind="initialField"
                :initial-character="setupCharacter"
              />
            </div>
            <div v-if="section === 'trpg' || section === 'communication' || section === 'autonomy'" class="activities">
              <PluginConfigEditor
                ref="pluginEditor"
                :key="section"
                :mode="section"
                :initial-character="contactCharacter"
              />
            </div>
            <div v-else-if="section === 'gameplay'" class="activities">
              <GameplayEditor
                :key="gameplayLocation ?? ''"
                ref="gameplayEditor"
                :initial="gameplayLocation"
                :initial-field="initialField"
                @page="id => choose('pages', id)"
                @item="id => choose('item', id)"
              />
            </div>
            <div v-if="section === 'interactions'" class="activities">
              <InteractionScript ref="interactionsEditor" @status="status" />
            </div>
            <div v-if="section === 'tables'" class="activities">
              <EncounterTables ref="tablesEditor" :initial="tableKey" :field="initialField" />
            </div>
            <div v-if="section === 'scripts'" class="activities">
              <RulingScripts
                :key="scriptKey ?? ''"
                ref="scriptsEditor"
                :initial="scriptKey"
                @activity="focusActivity"
              />
            </div>
            <div v-if="section === 'pages'" class="activities">
              <ActivityPageEditor ref="pageEditor" :initial="pageKey" :initial-element="initialField" />
            </div>
            <div v-if="section === 'presets'" class="activities">
              <PresetEditor :key="presetKey ?? ''" ref="presetEditor" :initial-key="presetKey" />
            </div>
            <div v-if="section === 'knowledge'" class="activities">
              <KnowledgeEditor ref="knowledgeEditor" :initial-id="knowledgeId" />
            </div>
            <div v-if="section === 'rules'" class="activities">
              <RuleEditor
                ref="ruleEditor"
                :initial-event="initialField === 'variable' ? undefined : initialEvent"
                :initial-variable="initialField === 'variable' ? initialEvent : undefined"
                :records="book.records"
                @activity="focusActivity"
                @tables="(id, field) => choose('tables', id, field)"
                @knowledge="id => choose('knowledge', id)"
              />
            </div>
            <div v-show="section === 'activity'" class="activities">
              <ActivityEditor
                v-if="activityOpened"
                ref="activity"
                @status="status"
                @project="catalog = $event"
                @dock="showDock"
                @log="showSimulation"
                :active="section === 'activity' && !modal"
                @definition="openDefinition"
                @gameplay="(id, field) => choose('gameplay', id, field)"
                @page="id => choose('pages', id)"
                @script="id => choose('scripts', id)"
                @knowledge="id => choose('knowledge', id)"
              />
            </div>
            <template v-if="isRecord(section)"
              ><section class="register">
                <div class="register-heading">
                  <h2>
                    {{ sections[section] }} <small>{{ recordCounts.get(section) }}</small>
                  </h2>
                  <button
                    v-if="section !== 'slot'"
                    :disabled="busy"
                    @click="
                      run(async () => {
                        await save()
                        begin()
                      })
                    "
                  >
                    <Plus :size="14" aria-hidden="true" />新建{{ sections[section] }}
                  </button>
                </div>
                <label class="record-search"
                  ><Search :size="15" aria-hidden="true" /><input
                    aria-label="查找记录"
                    v-model="search"
                    type="search"
                    placeholder="按名称或 ID 查找"
                /></label>
                <div class="rows">
                  <button
                    v-for="r in rows"
                    :key="r.id"
                    :disabled="busy"
                    :aria-pressed="record?.id === r.id"
                    @click="selectRecord(r)"
                  >
                    <b
                      >{{ r.name }}
                      <span v-if="r.kind === 'character' && r.id === playerId" class="player-role">玩家角色</span></b
                    >
                    <small>{{ r.id }}</small>
                    <span v-if="issuesFor(r.kind, r.id).length" class="location-warning">开局地点冲突</span>
                    <span v-if="bindingsFor(r.kind, r.id).length" class="location-warning">场景绑定冲突</span>
                  </button>
                  <p v-if="!rows.length">没有匹配的{{ sections[section] }}。</p>
                </div>
              </section>
              <section class="inspector" v-if="record || draftNew">
                <div class="title">
                  <div>
                    <h1>{{ draftNew ? '新建' + sections[section] : record?.name }}</h1>
                    <small v-if="record">{{ record.id }}</small>
                  </div>
                  <button v-if="origin" @click="back">返回原记录</button>
                </div>
                <div v-if="facets.length" class="facet-nav" role="group" aria-label="详情分区">
                  <button v-for="f in facets" :key="f" :aria-pressed="facet === f" @click="changeFacet(f)">
                    {{ f === 'basic' && section === 'location' ? '地点与开局' : facetNames[f] }}
                  </button>
                </div>
                <OpeningLocationIssues :issues="recordIssues" :bindings="recordBindings" @locate="locateOpeningField" />
                <form v-if="facet === 'basic'" @submit.prevent="run(save)">
                  <fieldset :disabled="busy">
                    <div v-for="f in currentFields" :key="f.key" class="field">
                      <label :for="'field-' + f.key"
                        >{{ f.label }}
                        <em
                          :class="{
                            required: f.required && (f.key !== 'participantIds' || form.lifecycle === 'active'),
                          }"
                          >{{
                            f.key === 'participantIds'
                              ? form.lifecycle === 'active'
                                ? '必填 · 至少一人'
                                : '可为空'
                              : f.required
                                ? '必填'
                                : '选填'
                          }}</em
                        ></label
                      >
                      <div class="field-control">
                        <template v-if="f.reference"
                          ><input
                            type="search"
                            :aria-label="'搜索' + f.label"
                            v-model="refSearch[f.key]"
                            placeholder="查找名称或 ID"
                          /><select
                            :id="'field-' + f.key"
                            v-model="form[f.key]"
                            :aria-invalid="invalidLocationField(f.key) || undefined"
                            :multiple="f.many"
                            :required="f.required && (!f.many || form.lifecycle === 'active')"
                          >
                            <option v-if="!f.many" value="">{{ f.required ? '请选择' : '未指定' }}</option>
                            <option v-for="o in options(f)" :key="o.id" :value="o.id">{{ o.name }} · {{ o.id }}</option>
                          </select>
                          <button
                            v-if="f.reference === 'location' && quick !== f.key"
                            type="button"
                            @click="beginPlace(f)"
                          >
                            就地新建地点
                          </button>
                          <div v-if="quick === f.key" class="tools">
                            <input
                              aria-label="新地点名称"
                              v-model="quickName"
                              @keydown.enter.prevent="addPlace(f)"
                            /><button type="button" :disabled="!quickName.trim()" @click="addPlace(f)">
                              创建并选用</button
                            ><button type="button" @click="quick = ''">取消</button>
                          </div></template
                        >
                        <select
                          v-else-if="f.choices"
                          :id="'field-' + f.key"
                          :aria-invalid="invalidLocationField(f.key) || undefined"
                          v-model="form[f.key]"
                        >
                          <option v-for="c in f.choices" :key="c" :value="c">{{ choiceNames[c] ?? c }}</option>
                        </select>
                        <textarea v-else-if="f.long" :id="'field-' + f.key" v-model="form[f.key]" rows="3"></textarea
                        ><input v-else :id="'field-' + f.key" :required="f.required" v-model="form[f.key]" />
                      </div>
                    </div>
                    <div class="tools record-actions">
                      <button class="primary" :disabled="!dirty">保存记录</button
                      ><button v-if="dirty" type="button" @click="discardInput">放弃本次输入</button>
                    </div>
                  </fieldset>
                </form>
                <LocationOpening
                  v-if="facet === 'basic' && record?.kind === 'location'"
                  :key="record.id"
                  ref="locationOpening"
                  :location-id="record.id"
                  :records="book.records"
                  :refresh="refresh"
                  @save="run(save)"
                  @scene="id => locateOpeningField('scene', id, 'participantIds')"
                  @actor="id => locateOpeningField('character', id, 'initialLocationId')"
                />
                <p v-if="draftNew && section === 'location'">保存地点后可选择开局参与互动的角色。</p>

                <WorldSetupEditor
                  v-if="record && facet === 'setup'"
                  :key="record.id"
                  ref="facetEditor"
                  scoped-actor
                  :initial-character="record.id"
                  initial-kind="portrayal"
                />
                <StageEditor
                  v-if="record && (facet === 'portrait' || facet === 'background')"
                  :key="record.id"
                  ref="facetEditor"
                  :asset="{ kind: facet, id: record.id }"
                />
                <PluginConfigEditor
                  v-if="record && facet === 'contacts'"
                  :key="record.id"
                  ref="facetEditor"
                  mode="communication"
                  scoped-actor
                  :initial-character="record.id"
                />
                <LocationItems
                  v-if="record && facet === 'items'"
                  :key="record.id"
                  ref="facetEditor"
                  :location-id="record.id"
                  :records="book.records"
                  :refresh="refresh"
                  @open="id => follow('item', id)"
                />
                <ItemUses
                  v-if="record?.kind === 'item'"
                  :key="record.id + '|' + record.values.locationId + '|' + itemUseVersion"
                  :id="record.id"
                  @open="openItemUse"
                />
                <RpgRecordFields
                  v-if="record?.kind === 'item' || (record?.kind === 'character' && facet === 'rpg')"
                  ref="rpgRecord"
                  :key="record.id"
                  :id="record.id"
                  :kind="record.kind"
                  :save-record="saveRecordForTrial"
                  @character="id => choose('character', id, undefined, 'rpg')"
                  @saved="itemUseVersion++"
                />
                <details
                  v-if="record && (record.kind !== 'item' || inbound.length)"
                  :key="record.id"
                  @toggle="loadReaderRefs"
                >
                  <summary>查看引用（{{ inbound.length + readerRefs.length + actorUses.length }}）</summary>
                  <button v-for="r in readerRefs" :key="r.section + r.id" @click="choose(r.section, r.id)">
                    {{ r.section === 'rules' ? '世界事件' : r.section === 'presets' ? '文风预设' : '知识库' }} ›
                    {{ r.label }}
                  </button>
                  <button
                    v-for="r in actorUses"
                    :key="[r.activity, r.choice, r.field].join('/')"
                    @click="focusActivity(r.activity, r.choice, r.field, r.kind + '/' + r.id)"
                  >
                    {{ r.source }} › {{ r.fieldLabel }}
                  </button>
                  <p v-if="!inbound.length && !readerRefs.length && !actorUses.length">暂无引用。</p>
                  <button v-for="r in inbound" :key="r.kind + r.id + r.field" @click="follow(r.kind, r.id, r.field)">
                    {{ sections[r.kind] }} › {{ r.name }} › {{ r.label }}
                  </button>
                </details>
                <details v-if="lastSave?.changes.length">
                  <summary>上次保存 · {{ lastSave.saved.name }}（{{ lastSave.changes.length }}）</summary>
                  <p v-for="c in lastSave.changes" :key="c.field">
                    {{ fields[lastSave.saved.kind].find(f => f.key === c.field)?.label }} · {{ c.before || '空' }} →
                    {{ c.after || '空' }}
                  </p>
                </details>
              </section></template
            >
          </div>
        </div>
      </div>
      <section class="studio-dock">
        <nav class="studio-tabs">
          <button
            v-for="(label, key) in {
              console: '控制台与推演',
              refs: '引用',
              validation: '校验与测试 · ' + problems + (stale ? ' · 已过期' : ''),
            }"
            :key="key"
            :aria-current="expanded && dock === key ? 'page' : undefined"
            @click="showDock(key)"
          >
            {{ label }}
          </button>
          <button class="collapse-dock" :aria-expanded="expanded" @click="expanded = !expanded">
            {{ expanded ? '收起' : '展开' }}
          </button>
        </nav>
        <div class="dock-scroll" v-show="expanded">
          <div v-show="dock === 'console'">
            <p v-if="previewUrl">
              <a :href="previewUrl" target="_blank" rel="noopener">打开试玩舞台</a>
            </p>
            <div id="studio-issues">
              <div v-if="conflict">
                <b>字段发生冲突 · {{ conflict.key }}</b> 已保存 {{ conflict.current }}　当前输入
                {{ conflict.proposed }} <button @click="resolveConflict(true)">保留当前输入</button
                ><button @click="resolveConflict(false)">采用已保存值</button>
              </div>
            </div>
            <p v-if="historyLines[0]?.failed" role="alert">{{ historyLines[0].text }}</p>
            <p v-for="(text, i) in simulation" :key="i">{{ text }}</p>
            <p
              v-for="(entry, i) in historyLines.slice(historyLines[0]?.failed ? 1 : 0)"
              :key="i"
              :class="{ warning: entry.failed }"
            >
              {{ entry.text }}
            </p>
            <small v-if="!historyLines.length && !simulation.length">就绪 · 修改会在切换视图时保存。</small>
          </div>
          <div id="studio-refs" v-show="dock === 'refs'">
            <template v-if="section !== 'activity'">
              <button v-for="r in inbound" :key="r.id + r.field" @click="follow(r.kind, r.id, r.field)">
                {{ sections[r.kind] }} › {{ r.name }} › {{ r.label }}
              </button>
              <button v-for="r in readerRefs" :key="r.section + r.id" @click="choose(r.section, r.id)">
                {{ sectionLabels[r.section] }} › {{ r.label }}
              </button>
              <button
                v-for="r in actorUses"
                :key="r.activity + '/' + r.choice + '/' + r.field"
                @click="focusActivity(r.activity, r.choice, r.field, r.kind + '/' + r.id)"
              >
                {{ r.source }} › {{ r.fieldLabel }}
              </button>
              <button @click="choose('activity')">打开活动画布</button>
            </template>
          </div>
          <div v-show="dock === 'validation'">
            <div class="line">
              <button :disabled="busy || testing" @click="verify()">运行全部校验</button>
              <button :disabled="!testing" @click="cancellation?.abort()">取消</button>
              <span role="status">{{ testMessage }}</span
              ><b v-if="stale" class="warning">已过期，请重新运行</b>
            </div>
            <p>
              <b>开局冲突 · {{ problems }}</b
              >　静态校验 · {{ !testReport ? '未完成' : testReport.built ? '通过' : '失败' }} {{ testReport?.notice }}
            </p>
            <OpeningLocationIssues :issues="locationIssues" :bindings="bindingIssues" @locate="locateOpeningField" />
            <button v-if="problems" @click="showOpeningIssues">定位开局问题</button>
            <p v-for="(d, i) in testReport?.diagnostics" :key="i" class="warning">
              {{ d.file }}{{ d.jsonPointer }} {{ d.code }} {{ d.message }} {{ d.suggestion }}
            </p>
            <template v-if="testReport">
              <p>
                <b>用例 · {{ testReport.cases.length }}</b
                >　<span v-for="(n, key) in testReport.summary" :key="key">{{ outcomes[key] }} {{ n }}　</span>
              </p>
              <div v-for="row in testReport.cases" :key="row.id">
                <p :class="{ warning: row.status !== 'passed' }">
                  <button
                    :disabled="busy"
                    @click="locateTest(row.id, row.blockedAt ?? row.assertions.find(a => !a.ok)?.stepIndex ?? 0)"
                  >
                    定位
                  </button>
                  {{ row.title }} · {{ row.id }} · {{ outcomes[row.status] }} · {{ row.executedSteps }} /
                  {{ row.plannedSteps }} 步 · {{ row.durationMs }} ms
                  {{
                    row.reason === 'no-assertions'
                      ? '没有有效断言'
                      : row.reason === 'unexpected-step-error'
                        ? '第 ' + ((row.blockedAt ?? 0) + 1) + ' 步意外中断'
                        : row.reason
                  }}
                  {{ row.stepError }}
                  <span v-for="(n, actor) in row.unusedNpcPlans" :key="actor">
                    · {{ actor }} 未消费 {{ n }} 条计划</span
                  >
                  <span v-for="check in row.checks.filter(c => c.reason === 'plan-action-unavailable')" :key="check.id">
                    · {{ check.id }} 行动不可用</span
                  >
                </p>
                <p
                  v-for="a in row.assertions.filter(a => !a.ok)"
                  :key="a.stepIndex + '-' + a.assertionIndex"
                  class="warning"
                >
                  <button :disabled="busy" @click="locateTest(row.id, a.stepIndex)">定位</button> 第
                  {{ a.stepIndex + 1 }} 步 · {{ a.message }} ·
                  {{ a.missing ? '证据不足 ' + a.missing : '实际 ' + (JSON.stringify(a.actual) ?? '无值') }}
                </p>
              </div>
            </template>
          </div>
        </div>
      </section>
      <footer class="studio-status" role="status">
        <span>{{
          busy || activity?.busy
            ? '正在处理…'
            : (historyLines[0]?.text ??
              (section === 'activity' ? '拖动标题移动节点，从输出圆点拖到目标节点连线' : '就绪'))
        }}</span
        ><small>{{ book.packId }} · {{ sectionLabels[section] }}</small>
      </footer>
    </div>
  </main>
</template>
<style scoped>
.entry,
.tools,
.title,
.register-heading button {
  display: flex;
  align-items: center;
  gap: 8px;
}
.register,
.inspector {
  min-width: 0;
}
.register {
  border-right: 1px solid #d5d5d5;
  padding: 22px 13px;
}
.register-heading,
.title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.register-heading h2 {
  font-size: 18px;
  line-height: 1.35;
  font-weight: 700;
  margin: 0;
}
.register-heading h2 small {
  font-size: 12px;
  margin-left: 3px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.workbook .register-heading button {
  font-size: 12px;
  padding: 4px 7px;
  white-space: nowrap;
}
.workbook .record-search {
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--panel);
  border: 1px solid #ccc;
  border-radius: 4px;
  padding: 0 7px;
  margin: 14px 0 5px;
  color: #777;
}
.workbook .record-search input {
  border: 0;
  background: none;
  padding: 7px 0;
  min-width: 0;
}
.inspector {
  padding: clamp(22px, 2.7vw, 44px);
  background: var(--panel);
  container-type: inline-size;
}
.inspector .title {
  border-bottom: 1px solid var(--work-line);
  padding-bottom: 17px;
  margin-bottom: 18px;
}
.title:has(+ .facet-nav) {
  border: 0;
  padding-bottom: 0;
  margin-bottom: 14px;
}
.title small,
.rows small {
  font: 12px/1.5 var(--work-mono);
  overflow-wrap: anywhere;
}
.title > div,
.rows b {
  min-width: 0;
  overflow-wrap: anywhere;
}
.title small {
  display: block;
  margin-top: 5px;
}
.title h1 {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.025em;
  margin: 0;
  line-height: 1.22;
}
.facet-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-bottom: 1px solid #d4d4d4;
  margin: 0 0 22px;
}
.inspector > form,
.inspector > .opening-members,
.inspector > .placed {
  max-width: 52rem;
}
.rows {
  margin-top: 12px;
}
.rows button {
  display: grid;
  text-align: left;
  width: 100%;
  border: 0;
  border-bottom: 1px solid #dfdfdf;
  border-radius: 0;
  background: transparent;
  gap: 2px;
  padding: 10px 12px;
}
.rows b {
  font-size: 15px;
  font-weight: 600;
}
.rows button[aria-pressed='true'] b {
  font-weight: 700;
}

.workbook em {
  font-size: 12px;
  font-style: normal;
  margin-left: 5px;
}

.title {
  justify-content: space-between;
}
.workbook fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.workbook label,
.field {
  display: block;
  margin-bottom: 7px;
}
.field {
  padding-block: 10px;
  border-bottom: 1px solid var(--work-line);
  margin: 0;
}
.field:first-child {
  padding-top: 0;
}
.field > label {
  font-weight: 650;
  color: var(--work-ink);
  margin-bottom: 5px;
}
.field em {
  font-weight: 400;
}
.field em.required {
  font-weight: 600;
  color: var(--work-ink);
}
.field-control {
  min-width: 0;
}
.field-control > button {
  background: transparent;
  font-size: 12px;
  padding: 3px 7px;
}
.record-actions {
  margin-top: 14px;
}

@container (min-width: 520px) {
  .field {
    display: grid;
    grid-template-columns: 118px minmax(0, 1fr);
    gap: 14px;
  }
  .field > label {
    margin: 0;
    padding-top: 8px;
  }
}

.workbook :is(input, select, textarea) {
  width: 100%;
}
.field input[type='search'] {
  margin-bottom: 4px;
}
.field button {
  margin-top: 6px;
}
.tools {
  flex-wrap: wrap;
}
.tools input {
  flex: 1;
  min-width: 100px;
}
.workbook details {
  border-top: 1px solid var(--work-line);
  margin-top: 16px;
  padding-top: 10px;
}
.workbook summary {
  cursor: pointer;
  font-weight: 600;
}
.home,
.dialog {
  max-width: 720px;
  margin: 6vh auto;
  padding: 28px;
}
.home h1,
.dialog h1 {
  font-size: 30px;
  margin-bottom: 24px;
}
.entry button {
  flex: 1;
  text-align: left;
  padding: 22px;
}
.entry b,
.entry span {
  display: block;
}
.entry b {
  font-size: 20px;
}
.entry span {
  margin-top: 10px;
}
.dialog .close {
  float: right;
}
.dialog label {
  margin-top: 14px;
}
.dialog label input {
  display: block;
}
.transcript p {
  margin: 7px 0;
}
.transcript b {
  margin-right: 6px;
}

@media (max-width: 680px) {
  .entry {
    flex-direction: column;
    align-items: stretch;
  }
  .inspector {
    padding: 12px;
  }
}
</style>
