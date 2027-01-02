<script setup lang="ts">
import { computed, shallowRef, nextTick, onMounted, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import {
  Save,
  Copy,
  CopyPlus,
  SquareTerminal,
  Link2,
  ChevronUp,
  ChevronDown,
  ChevronsDownUp,
  Layers,
  FlaskConical,
  AlertTriangle,
  Check,
  CornerDownLeft,
  FolderOpen,
  FilePlus,
  PanelLeft,
  ListChecks,
  Undo2,
  Redo2,
  RotateCcw,
  StepForward,
  MapPin,
  Play,
  FileBox,
  Search,
  Plus,
} from '@lucide/vue'
import { editorRequest, selectEditorWorkspace, editorChanges } from './editor-api.ts'
import StudioSplitter from './StudioSplitter.vue'
import { unquotePath } from '../import-path.ts'
import {
  openingCast,
  setupActor,
  sectionHelp,
  namedOptions,
  recordHistory,
  type RecordStep,
  describeAssertion,
  type TestAssertion,
  copyBasicFields,
  linkedRecords,
  validationLabel,
} from './workbench-model.ts'
import ScenarioEditor from './ScenarioEditor.vue'
import { suiteIssue } from './frame-model.ts'
import { outcomes, type TestReport } from './scenario-model.ts'
import WorldMapCanvas from './WorldMapCanvas.vue'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import WorkbenchHelp from './WorkbenchHelp.vue'
import InteractionScript from './InteractionScript.vue'
import EncounterTables from './EncounterTables.vue'
import RulingScripts from './RulingScripts.vue'
import StageEditor from './StageEditor.vue'
import WorldSetupEditor from './WorldSetupEditor.vue'
import OperationGrants from './OperationGrants.vue'
import PluginConfigEditor from './PluginConfigEditor.vue'
import PackPlugins from './PackPlugins.vue'
import CapabilityDirectory from './CapabilityDirectory.vue'
import {
  buildOutline,
  domains,
  domainOf,
  morePlugins,
  pluginEnabled,
  sectionLabels,
  type OutlineEntry,
  type WorkSection,
} from './studio-navigation.ts'
import StudioInspector from './StudioInspector.vue'
import StateHubView from './StateHubView.vue'
import CognitionMatrixView from './CognitionMatrixView.vue'
import GameplayEditor from './GameplayEditor.vue'
import ItemUses from './ItemUses.vue'
import ItemPlacement from './ItemPlacement.vue'
import LocationExits from './LocationExits.vue'
import { placementKeys } from '@perspectra/host/editor/item-placement'
import RpgRecordFields from './RpgRecordFields.vue'
import type { ItemUse } from '../../../host/src/editor/item-uses.ts'
import ActivityPageEditor from './ActivityPageEditor.vue'
import PresetEditor from './PresetEditor.vue'
import KnowledgeEditor from './KnowledgeEditor.vue'
import RuleEditor from './RuleEditor.vue'
import ReflectionEditor from './ReflectionEditor.vue'
import PluginRequirements from './PluginRequirements.vue'
import OpeningLocationIssues from './OpeningLocationIssues.vue'
import LocationOpening from './LocationOpening.vue'
import LocationItems from './LocationItems.vue'
import PackFlowView from './PackFlowView.vue'
import WorkOverview from './WorkOverview.vue'
import type { ActivityReference } from '../../../host/src/editor/activity-references.ts'
import ActivityEditor from './ActivityEditor.vue'
import {
  sections,
  fields,
  choiceNames,
  initialValues,
  openingLocationIssues,
  openScenesByLocation,
  sceneBindingIssues,
  referenceCandidates,
  referencesTo,
  type RecordKind,
  type Values,
  type WorldRecord,
  type WorldField,
} from '@perspectra/world-pack/editor-fields'
import type { saveRecord, worldRecords } from '../../../host/src/editor/world-records.ts'

type Book = ReturnType<typeof worldRecords>
type Receipt = ReturnType<typeof saveRecord>
const book = ref<Book>(),
  home = ref(false),
  picker = ref(false),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const activeDomain = computed(() => domains.find(d => d.title === domainOf[section.value])!)
const context = ref<InstanceType<typeof StudioInspector>>()
async function openDomain(domain: (typeof domains)[number]) {
  if (domain !== activeDomain.value) {
    await choose(domain.main)
    if (error.value) return
  }
  query.value = ''
  context.value?.closeOverlay()
  outline.value = true
}
const map = ref<InstanceType<typeof WorldMapCanvas>>(),
  mapId = ref('')
const narrow = window.matchMedia('(max-width: 900px)')
const outline = ref(!narrow.matches),
  query = ref('')
function resizeOutline() {
  outline.value = !narrow.matches
  context.value?.closeOverlay()
}
function toggleOutline() {
  if (!outline.value) context.value?.closeOverlay()
  outline.value = !outline.value
}
onMounted(() => narrow.addEventListener('change', resizeOutline))
onBeforeUnmount(() => narrow.removeEventListener('change', resizeOutline))
const treeRoot = ref<HTMLElement>()
const outlineSearch = ref<HTMLInputElement>()
const inspector = ref<HTMLElement>()
const collapsed = ref(new Set([morePlugins, '场景', '玩家开局']))
const catalog = ref<EditorProject>()
const activityNames = computed(() =>
  catalog.value?.graphs.map(g => ({
    key: g.key,
    ...(g.graphVersion === 2
      ? {
          stages: g.nodes.flatMap(n =>
            n.kind === 'stage'
              ? [{ id: n.id, title: n.title, ports: n.ports.map(({ id, label }) => ({ id, label })) }]
              : [],
          ),
        }
      : {}),
    variables: (g.variables ?? []).map(({ key, scope, label }) => ({ key, scope, label })),
  })),
)
const dock = ref<'console' | 'refs' | 'validation'>('console'),
  expanded = ref(false)
const historyLines = ref<{ text: string; failed: boolean }[]>([]),
  simulation = ref<string[]>([])
const problems = computed(() => locationIssues.value.length + bindingIssues.value.length)
const checkingSingle = ref(false)
const validation = computed(() =>
  validationLabel({
    conflicts: problems.value,
    running: testing.value,
    stale: stale.value,
    single: checkingSingle.value,
    report: testReport.value,
  }),
)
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
  const editing = section.value === 'activity' ? activity.value?.current : undefined
  const graphs = catalog.value?.graphs ?? []
  return buildOutline({
    domain: activeDomain.value.title,
    query: query.value,
    records: draftNew.value ? (book.value?.records ?? []) : previewRecords.value,
    plugins: book.value?.enabledPlugins,
    graphs: editing ? [editing, ...graphs.filter(g => g.key !== editing.key)] : graphs,
    scripts: catalog.value?.scripts ?? [],
    issues: locationIssues.value,
    bindings: bindingIssues.value,
  })
})
function toggleGroup(name: string) {
  if (query.value.trim()) {
    query.value = ''
    collapsed.value.add(name)
    return
  }
  if (collapsed.value.has(name)) collapsed.value.delete(name)
  else collapsed.value.add(name)
}
function treeNavigate(event: KeyboardEvent) {
  if (event.isComposing) return
  const entries = Array.from(treeRoot.value?.querySelectorAll<HTMLButtonElement>('.tree-entry, .tree-heading') ?? [])
  const active = entries.indexOf(document.activeElement as HTMLButtonElement)
  if (event.key === 'Enter' && active === -1 && query.value.trim()) {
    event.preventDefault()
    const first = entries.find(el => el.classList.contains('tree-entry'))
    first?.click()
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const next = event.key === 'ArrowDown' ? active + 1 : active - 1
  if (next < 0) outlineSearch.value?.focus()
  else entries[next]?.focus()
}
function treeSection(kind: WorkSection, id?: string) {
  // Keep map navigation on the map. From other tools, the outline opens
  // the place's editable record, just as it does for people and items.
  return kind === 'location' && id && section.value === 'map' ? 'map' : kind
}
function highlighted({ kind, id, field }: OutlineEntry) {
  if (section.value !== treeSection(kind, id)) return false
  if (kind === 'tests') return !!scenarioEditor.value?.debugging === (field === 'frames')
  if (kind === 'rules') {
    const tab = ruleEditor.value?.tab
    return (
      field ===
      (tab === 'pacing'
        ? 'tempo'
        : (tab ?? (initialField.value === 'grant' ? 'event' : (initialField.value ?? 'variable'))))
    )
  }
  if (kind === 'map') return !map.value?.selected
  if (section.value === 'map') return map.value?.selected?.id === id
  if (kind === 'activity') return activity.value?.current?.key === id
  if (kind === 'scripts') return id === (scriptKey.value?.startsWith('activity/') ? scriptKey.value : undefined)
  if (isRecord(kind)) return record.value?.id === id
  return !id
}
async function readCatalog() {
  const version = workspaceVersion.value
  try {
    const p = await editorRequest<EditorProject>('open')
    if (version === workspaceVersion.value) catalog.value = p
  } catch (e) {
    if (version === workspaceVersion.value) status('活动目录读取失败 · ' + (e as Error).message, true)
  }
}
function launch() {
  void run(async () => {
    await save()
    await editorRequest('launch')
    notice.value = '已请求启动，请回到启动器查看游戏或配置游玩模型。'
    showDock('console')
  })
}
async function simulate() {
  error.value = ''
  await activity.value?.toggleTrial()
}
const exportedDirectory = ref('')
const exportPathInput = ref<HTMLInputElement>()
async function copyExportPath() {
  try {
    await navigator.clipboard.writeText(exportedDirectory.value)
    notice.value = '已复制导出路径，可在启动器的「导入世界包」中粘贴'
  } catch {
    exportPathInput.value?.select()
    notice.value = '请按 Ctrl+C 复制已选中的导出路径'
  }
}
async function reopenExport() {
  if (busy.value || !picker.value || !exportedDirectory.value) return
  await openModal('open')
  if (modal.value === 'open') folder.value = exportedDirectory.value
}
async function exportPack() {
  await save()
  const out = await editorRequest<{ directory: string }>('export')
  exportedDirectory.value = out.directory
  notice.value = '导出完成，可从控制台复制路径'
  showDock('console')
}
const facetNames = {
  basic: '基本资料',
  setup: '设定与认知',
  portrait: '立绘',
  grants: '操作授权',
  contacts: '通讯录',
  autonomy: '自主机会',
  'actor-tree': '角色行为树',
  knowledge: '所知设定',
  rpg: 'RPG 属性',
  items: '此地物品',
  background: '地点背景',
}
type Facet = keyof typeof facetNames
const facet = ref<Facet>('basic')
const actorSetup = ref('portrayal')
const facetEditor = ref<{
  setupKind?: string | undefined
  flush: (explicitSave?: boolean) => Promise<void>
  dirty?: boolean | undefined
}>()
const facets = computed<Facet[]>(() => {
  if (record.value?.kind === 'location') return ['basic', 'items', 'background']
  if (record.value?.kind !== 'character') return []
  const enabled = book.value?.enabledPlugins
  const result: Facet[] = ['basic', 'setup', 'knowledge', 'portrait', 'grants']
  if (record.value.id !== playerId.value) {
    if (pluginEnabled(enabled, 'official-autonomy')) result.push('autonomy')
    if (pluginEnabled(enabled, 'official-actor-tree')) result.push('actor-tree')
  }
  if (!enabled || enabled.includes('official-communication')) result.push('contacts')
  if (!enabled || enabled.includes('official-rpg')) result.push('rpg')
  return result
})
async function changeFacet(next: Facet) {
  if (next === facet.value) return
  if (next === 'knowledge') return choose('knowledge', record.value?.id)
  await run(async () => {
    await save()
    await refresh()
    const current = book.value?.records.find(r => r.kind === section.value && r.id === record.value?.id)
    pick(current)
    if (next === 'setup') actorSetup.value = 'portrayal'
    facet.value = facets.value.includes(next) ? next : 'basic'
  })
}
const returnRef = ref<ActivityReference>()
watchEffect(() => {
  document.title = [book.value?.title, 'Perspectra Studio'].filter(Boolean).join(' · ')
})
const section = ref<WorkSection>('overview'),
  record = ref<WorldRecord>(),
  form = ref<Values>({}),
  draftNew = ref(false),
  refSearch = ref<Record<string, string>>({})
const overview = ref<InstanceType<typeof WorkOverview>>()
const locationOpening = ref<InstanceType<typeof LocationOpening>>()
const activity = ref<InstanceType<typeof ActivityEditor>>()
const stageEditor = ref<InstanceType<typeof StageEditor>>()
const setupEditor = ref<InstanceType<typeof WorldSetupEditor>>()
const pluginEditor = ref<InstanceType<typeof PluginConfigEditor>>(),
  contactCharacter = ref<string>()
const gameplayEditor = ref<InstanceType<typeof GameplayEditor>>()
const packPlugins = ref<InstanceType<typeof PackPlugins>>(),
  initialPlugin = ref<string>()
const rpgRecord = ref<InstanceType<typeof RpgRecordFields>>(),
  itemUseVersion = ref(0)
const workspaceVersion = ref(0)
const scenarioEditor = ref<InstanceType<typeof ScenarioEditor>>()
const testing = ref(false),
  stale = ref(false),
  testReport = ref<TestReport>(),
  testMessage = ref('')
let cancellation: AbortController | undefined
function invalidate() {
  if (testReport.value || testing.value) stale.value = true
}
async function changed() {
  invalidate()
  if (
    !['plugins', 'autonomy', 'actor-tree', 'trpg', 'communication', 'gameplay', 'rules', 'tables'].includes(
      section.value,
    )
  )
    return
  const current = book.value
  if (!current) return
  try {
    const next = await editorRequest<Book>('records')
    if (current === book.value) current.enabledPlugins = next.enabledPlugins
  } catch (e) {
    if (current === book.value) status('插件清单读取失败 · ' + (e as Error).message, true)
  }
}
onMounted(() => editorChanges.addEventListener('change', changed))
onBeforeUnmount(() => {
  editorChanges.removeEventListener('change', changed)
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
    await run(save)
    if (error.value) throw Error(error.value)
    controller.signal.throwIfAborted()
    showDock('validation')
    testReport.value = undefined
    stale.value = false
    checkingSingle.value = !!id
    testMessage.value = id ? '正在验证当前用例…' : '正在构建并运行全部校验…'
    const report = await editorRequest<TestReport>(
      'tests-run',
      { includeRevisions: true, ...(id ? { ids: [id] } : {}) },
      undefined,
      controller.signal,
    )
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
const testCharacters = computed(() => book.value?.records.filter(r => r.kind === 'character') ?? [])
const outlineActors = computed(() => testCharacters.value.map(c => c.id))
const testIssues = computed(
  () =>
    new Map(
      testReport.value?.cases.map(
        row =>
          [
            row.id,
            suiteIssue(row, testReport.value?.verifiedAgainst?.files, { characters: testCharacters.value }),
          ] as const,
      ),
    ),
)
async function frames(file?: string) {
  if (section.value !== 'tests') await choose('tests', undefined, 'frames')
  else {
    query.value = ''
    if (narrow.matches) outline.value = false
  }
  if (!error.value && section.value === 'tests') {
    await nextTick()
    await scenarioEditor.value?.debug(file)
  }
}
async function locateTest(id: string, position: number, issue?: TestAssertion) {
  await choose('tests')
  if (!error.value && section.value === 'tests')
    await scenarioEditor.value?.locate(id, position, issue, testIssues.value.get(id))
}
const gameplayLocation = ref<string>()
const interactionId = ref<string>(),
  initialField = ref<string>(),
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
const reflectionEditor = ref<InstanceType<typeof ReflectionEditor>>()
const requirementEditor = ref<InstanceType<typeof PluginRequirements>>()
const reflectionId = ref<string>()
type AuthorReference = {
  section:
    | 'knowledge'
    | 'presets'
    | 'pages'
    | 'rules'
    | 'plugins'
    | 'communication'
    | 'trpg'
    | 'autonomy'
    | 'actor-tree'
    | 'gameplay'
    | 'reflection'
    | 'character'
  id: string
  label: string
  field?: 'variable'
  facet?: 'rpg'
}
const actorUses = ref<ActivityReference[]>([])
const readerRefs = ref<AuthorReference[]>([])
async function loadReaderRefs(e?: Event) {
  const version = workspaceVersion.value
  const id = record.value?.id
  const kind = record.value?.kind
  if ((e && !(e.target as HTMLDetailsElement).open) || (kind !== 'character' && kind !== 'location')) return
  const current = () => version === workspaceVersion.value && record.value?.id === id && record.value?.kind === kind
  try {
    const results = await Promise.all(
      (kind === 'character'
        ? ['knowledge-references', 'preset-references', 'event-references', 'mode-references', 'reflection-references']
        : ['event-references', 'knowledge-references', 'mode-references']
      ).map(operation =>
        editorRequest<(AuthorReference | { section: 'cards'; id: string; label: string })[]>(operation, { kind, id }),
      ),
    )
    if (!current()) return
    const uses = await editorRequest<ActivityReference[]>('activity-references', {
      kind: kind === 'character' ? 'present' : 'location',
      id,
    })
    if (current()) {
      readerRefs.value = results
        .flat()
        .map(r => (r.section === 'cards' ? { ...r, section: 'plugins', id: 'official-cards' } : r))
      actorUses.value = uses
    }
  } catch (e) {
    if (current()) error.value = (e as Error).message
  }
}
const ruleEditor = ref<InstanceType<typeof RuleEditor>>()
const activityOpened = ref(false)
const origin = ref<{ kind: RecordKind; id: string; facet: Facet }>()
const quick = ref(''),
  quickName = ref(''),
  modal = ref<'' | 'open' | 'new'>(''),
  folder = ref('')
const opening = ref({ title: '', player: '玩家', companion: '', location: '' })
type ConflictValue = string | string[] | Values
const conflict = ref<{ key: string; current: ConflictValue; proposed: ConflictValue }>()
const lastSave = ref<Receipt>()
const steps = shallowRef<RecordStep[]>([])
const recordSteps = computed(() =>
  steps.value.filter(s => s.edit.id === record.value?.id && s.edit.kind === record.value?.kind),
)
const undoStep = computed(() => recordSteps.value.findLast(s => s.direction === 'undo'))
const redoStep = computed(() => recordSteps.value.findLast(s => s.direction === 'redo'))
function replay(step?: RecordStep) {
  if (
    !step ||
    busy.value ||
    modal.value ||
    testing.value ||
    pending.value ||
    facet.value !== 'basic' ||
    !recordSteps.value.includes(step)
  )
    return
  const action = step.direction === 'undo' ? '撤销' : '重做'
  void run(async () => {
    try {
      // The host compares only the affected fields against the original receipt.
      const out = await editorRequest<Receipt>('record-save', { ...step.edit, withUndo: true })
      steps.value = recordHistory(steps.value, out.undo, step)
      lastSave.value = out
      await refresh()
      pick(book.value?.records.find(r => r.kind === step.edit.kind && r.id === step.edit.id))
      notice.value = '已' + action + ' · ' + out.saved.name
    } catch (e) {
      if ((e as { status?: number }).status !== 409) throw e
      steps.value = steps.value.filter(s => !recordSteps.value.includes(s))
      lastSave.value = undefined
      await refresh()
      pick(book.value?.records.find(r => r.kind === step.edit.kind && r.id === step.edit.id))
      throw Error('其他窗口更改了同一字段，未' + action + '。已读取最新记录并清除此对象的编辑历史。')
    }
  })
}
const rows = computed(() => book.value?.records.filter(r => r.kind === section.value) ?? [])
function isRecord(kind: WorkSection): kind is RecordKind {
  return Object.hasOwn(fields, kind)
}
const currentFields = computed(() => (isRecord(section.value) ? fields[section.value] : []))
const formFields = computed(() => {
  if (section.value === 'location') return currentFields.value.filter(f => f.key !== 'exits')
  if (section.value !== 'item') return currentFields.value
  const { holderId, containerId } = form.value
  const inherited =
    containerId ||
    (holderId &&
      book.value?.records.some(r => r.kind === 'character' && r.id === holderId && r.values.initialLocationId))
  return currentFields.value.filter(f => f.key === 'name' || f.key === 'kind' || (f.key === 'locationId' && !inherited))
})
const dirty = computed(
  () => draftNew.value || (!!record.value && JSON.stringify(form.value) !== JSON.stringify(record.value.values)),
)
const missingField = computed(() =>
  currentFields.value.find(f => {
    if (!f.required || (f.key === 'participantIds' && form.value.lifecycle !== 'active')) return false
    const value = form.value[f.key]
    return !(Array.isArray(value) ? value.length : value?.trim())
  }),
)
const validateRequired = ref(false)
const sectionEditors = {
  tests: scenarioEditor,
  map,
  overview,
  flow: undefined,
  stage: stageEditor,
  setup: setupEditor,
  compatibility: setupEditor,
  matrix: undefined,
  states: undefined,
  trpg: pluginEditor,
  requirements: requirementEditor,
  communication: pluginEditor,
  autonomy: pluginEditor,
  'actor-tree': pluginEditor,
  reflection: reflectionEditor,
  gameplay: gameplayEditor,
  plugins: packPlugins,
  capabilities: undefined,
  interactions: interactionsEditor,
  tables: tablesEditor,
  scripts: scriptsEditor,
  pages: pageEditor,
  presets: presetEditor,
  knowledge: knowledgeEditor,
  rules: ruleEditor,
  activity,
} satisfies Record<Exclude<WorkSection, RecordKind>, unknown>
const activeEditor = computed(() => (isRecord(section.value) ? undefined : sectionEditors[section.value]?.value))
const pendingPlace = computed(() => !!quick.value && !!quickName.value.trim())
const pending = computed(() => {
  const editor = activeEditor.value
  return !!(
    dirty.value ||
    pendingPlace.value ||
    facetEditor.value?.dirty ||
    locationOpening.value?.dirty ||
    rpgRecord.value?.dirty ||
    (editor && 'dirty' in editor && editor.dirty)
  )
})
// A retry from the child editor clears only its own stale save error.
let failedWrite: { section: WorkSection; message: string } | undefined
watch(pending, changed => {
  if (changed) {
    // Guard live inputs on navigation without invalidating tests of untouched files.
    if (section.value !== 'tests' || !scenarioEditor.value?.temporaryInput) invalidate()
  } else if (failedWrite?.section === section.value && error.value === failedWrite.message) {
    error.value = ''
    failedWrite = undefined
  }
})
const changedFields = computed(() =>
  currentFields.value.filter(f => JSON.stringify(form.value[f.key]) !== JSON.stringify(record.value?.values[f.key])),
)
const linked = computed(() =>
  book.value && isRecord(section.value) ? linkedRecords(book.value.records, section.value, form.value) : [],
)
const cast = computed(() => openingCast(book.value?.records ?? []))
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
  return draftNew.value
    ? [...records, edited]
    : records.map(r => (r.kind === edited.kind && r.id === edited.id ? edited : r))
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
  if (r?.id !== record.value?.id || r?.kind !== record.value?.kind) {
    facet.value = 'basic'
    readerRefs.value = []
    actorUses.value = []
  }
  validateRequired.value = false
  record.value = r
  form.value = r ? copy(r.values) : {}
  draftNew.value = false
  refSearch.value = {}
  quick.value = ''
  conflict.value = undefined
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  failedWrite = undefined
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
  const version = workspaceVersion.value
  const updated = await editorRequest<Book>('records')
  if (version === workspaceVersion.value) book.value = updated
}
function view(kind: WorkSection, id?: string, field?: string) {
  query.value = ''
  if (domainOf[kind] !== activeDomain.value.title) collapsed.value.add(morePlugins)
  if (narrow.matches) context.value?.closeOverlay()
  actorSetup.value = 'portrayal'
  facet.value = 'basic'
  if (narrow.matches) outline.value = false
  if (isRecord(kind)) collapsed.value.delete(sections[kind])
  if (kind === 'map') {
    mapId.value = id ?? ''
    collapsed.value.delete('地点')
  }
  simulation.value = []
  initialField.value = field
  if (kind === 'rules') initialEvent.value = id
  if (kind === 'tables') tableKey.value = id
  if (kind === 'plugins') initialPlugin.value = id
  if (kind === 'communication' || kind === 'autonomy' || kind === 'actor-tree') contactCharacter.value = id
  if (kind === 'interactions') interactionId.value = id
  if (kind === 'gameplay') gameplayLocation.value = id
  if (kind === 'pages') pageKey.value = id
  if (kind === 'scripts') scriptKey.value = id
  if (kind === 'activity') activityOpened.value = true
  if (kind === 'knowledge') knowledgeId.value = id
  if (kind === 'reflection') reflectionId.value = id
  if (kind === 'presets') presetKey.value = id
  section.value = kind
  pick(kind === 'activity' ? undefined : book.value?.records.find(r => r.kind === kind && (!id || r.id === id)))
}
async function save(explicitSave = false) {
  if (!isRecord(section.value)) {
    try {
      return await activeEditor.value?.flush(explicitSave)
    } catch (cause) {
      failedWrite = { section: section.value, message: (cause as Error).message }
      throw cause
    }
  }
  if (pendingPlace.value) throw Error('请先创建地点或取消新地点输入。')
  await facetEditor.value?.flush(explicitSave)
  await rpgRecord.value?.flush()
  await locationOpening.value?.flush()
  await saveWorldRecord()
}
async function saveWorldRecord() {
  if (!dirty.value) return
  if (missingField.value) {
    validateRequired.value = true
    const field = missingField.value
    requestAnimationFrame(() => document.getElementById('field-' + field.key)?.focus())
    throw Error('请' + (field.reference || field.choices ? '选择' : '填写') + field.label + '，已保留当前输入。')
  }
  const values = form.value
  try {
    const out = await editorRequest<Receipt>('record-save', {
      kind: section.value,
      id: record.value?.id,
      base: record.value?.values ?? null,
      withUndo: true,
      values,
    })
    steps.value = recordHistory(steps.value, out.undo)
    lastSave.value = out
    await refresh()
    pick(book.value?.records.find(r => r.kind === section.value && r.id === out.saved.id))
    notice.value = '已保存'
  } catch (e) {
    const d = (e as { details?: { field: string; current: ConflictValue; proposed: ConflictValue } }).details
    if (record.value && d?.field?.startsWith(record.value.id + '/'))
      conflict.value = { key: d.field.slice(record.value.id.length + 1), current: d.current, proposed: d.proposed }
    throw e
  }
}
function saveTemplate(templateId: string) {
  void run(async () => {
    const item = record.value
    if (dirty.value || item?.kind !== 'item') throw Error('请先保存物品改动。')
    await editorRequest('item-template-save', { id: item.id, base: item.values, templateId })
    await refresh()
    notice.value = '已创建模板 ' + templateId
  })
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
function openAutoStart() {
  return choose('activity', undefined, 'autoStart')
}
function selectRecord(kind: WorkSection, id?: string, field?: string) {
  if (kind === 'setup' && field === 'goals') {
    const actor = record.value?.kind === 'character' ? record.value.id : undefined
    return choose(kind, actor, field)
  }
  if (kind === 'item' && field === 'kind' && record.value?.kind === 'item') return choose(kind, record.value.id, field)
  // Only consecutive selections in the outline or the compact selector keep a character facet.
  const sameTask = section.value === 'character' && kind === 'character' && !!record.value && !!id && !field
  return choose(kind, id, field, sameTask ? facet.value : undefined)
}
async function choose(kind: WorkSection, id?: string, field?: string, targetFacet?: Facet) {
  let focusStart = false
  await run(async () => {
    await save()
    await refresh()
    if (kind === 'setup' && field === 'reaction') kind = 'compatibility'
    if (kind === 'setup' && (id || (field && ['portrayal', 'cognition', 'memory', 'goals'].includes(field)))) {
      id = setupActor(testCharacters.value, String(playerId.value ?? ''), id)
      if (!testCharacters.value.some(r => r.id === id)) throw Error('请先创建或选择已有角色。')
      kind = 'character'
      targetFacet = 'setup'
    }
    if (kind === 'tests' && scenarioEditor.value?.debugging && field !== 'frames') await scenarioEditor.value.leave()
    if (kind === 'presets' && section.value === 'presets') await presetEditor.value?.reload()
    if (kind === 'knowledge' && section.value === 'knowledge' && knowledgeId.value === id)
      await knowledgeEditor.value?.reload()
    if (kind === 'map' && section.value === 'map' && id) await map.value?.focus(id)
    const setupKind = targetFacet === 'setup' ? facetEditor.value?.setupKind : undefined
    view(kind, id, field)
    if (targetFacet && facets.value.includes(targetFacet)) {
      facet.value = targetFacet
      if (targetFacet === 'setup')
        actorSetup.value = field === 'goals' ? 'cognition' : (field ?? setupKind ?? 'portrayal')
    }
    if (isRecord(kind)) await revealRecord()
    if (kind === 'activity') {
      await nextTick()
      await activity.value?.openActivity(id)
      if (field?.startsWith('local/') && activity.value?.current?.key === id)
        await activity.value?.focusVariable(field.slice(6))
      focusStart = field === 'autoStart'
    }
    returnRef.value = undefined
    origin.value = undefined
  })
  if (focusStart) {
    await nextTick()
    activity.value?.focusField('autoStart')
  }
}
function openFlowTarget(kind: WorkSection, id?: string, field?: string) {
  if (kind === 'scripts' && id?.startsWith('activity/')) {
    const key = id.slice('activity/'.length)
    if (catalog.value?.graphs.some(g => g.key === key)) return choose('activity', key)
  }
  return choose(kind, id, field)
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
async function createActivity() {
  if (section.value !== 'activity') await choose('activity')
  if (!error.value && section.value === 'activity') {
    if (narrow.matches) outline.value = false
    activity.value?.beginCreate()
  }
}
async function createRecord(kind: RecordKind, locationId?: string, duplicate = false) {
  if (kind === 'slot') return
  if (kind === 'location' && section.value === 'map') {
    if (narrow.matches) outline.value = false
    await map.value?.newPlace()
    return
  }
  await run(async () => {
    await save()
    await refresh()
    const fromPlace =
      kind === 'scene' && locationId && section.value === 'location' && record.value?.id === locationId
        ? { kind: 'location' as const, id: locationId, facet: facet.value }
        : undefined
    const values = duplicate && record.value?.kind === kind ? copyBasicFields(record.value) : initialValues(kind)
    if (locationId && kind === 'character') values.initialLocationId = locationId
    if (locationId && kind === 'scene') {
      const records = book.value?.records ?? []
      if (!records.some(r => r.kind === 'location' && r.id === locationId)) throw Error('地点已变更，请重新选择。')
      const rooms = openScenesByLocation(records).get(locationId) ?? []
      if (rooms.length > 1) throw Error('此地有多个未关闭场景，请先处理场景绑定冲突。')
      if (rooms[0]) {
        view('scene', rooms[0].id)
        origin.value = fromPlace
        await revealRecord()
        notice.value = '此地已有互动场景，已打开已有配置。'
        return
      }
      values.locationId = locationId
    }
    view(kind)
    pick()
    origin.value = fromPlace
    returnRef.value = undefined
    draftNew.value = true
    form.value = values
    query.value = ''
  })
  if (draftNew.value) {
    await nextTick()
    const input = document.getElementById('field-' + currentFields.value[0]?.key)
    input?.focus()
    if (input instanceof HTMLInputElement) input.select()
  }
}
function revertField(key: string) {
  if (record.value?.kind === 'item' && placementKeys.some(k => k === key)) {
    for (const k of placementKeys) form.value[k] = record.value.values[k] ?? ''
    return
  }
  const value = record.value?.values[key]
  if (value !== undefined) form.value[key] = copy(value)
}
async function copyId() {
  if (!record.value) return
  try {
    await navigator.clipboard.writeText(record.value.id)
    notice.value = '已复制对象 ID'
  } catch {
    error.value = '无法访问剪贴板，请选中检查器里的 ID 复制。'
  }
}
function options(f: WorldField) {
  if (!book.value || !isRecord(section.value)) return []
  const q = (refSearch.value[f.key] ?? '').toLowerCase(),
    v = form.value[f.key]
  return namedOptions(referenceCandidates(book.value.records, section.value, f.key)).filter(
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
      directory: unquotePath(folder.value),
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
    exportedDirectory.value = ''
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
    steps.value = []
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
async function openModal(m: 'open' | 'new') {
  await run(async () => {
    await save()
    modal.value = m
    await nextTick()
    document.querySelector<HTMLInputElement>('.dialog input')?.focus()
  })
}
async function follow(kind: RecordKind, id: string, key?: string) {
  await run(async () => {
    await save()
    const r = record.value
    if (r) origin.value = { kind: r.kind, id: r.id, facet: facet.value }
    view(kind, id)
    if (key) requestAnimationFrame(() => document.getElementById('field-' + key)?.focus())
  })
}
async function revealRecord() {
  await nextTick()
  if (inspector.value) inspector.value.scrollTop = 0
  const kind = record.value?.kind
  const field = initialField.value
  if (kind && field && fields[kind].some(f => f.key === field))
    requestAnimationFrame(() => document.getElementById('field-' + field)?.focus())
  if (recordBindings.value.length || recordIssues.value.length) {
    const id = recordBindings.value.length
      ? kind === 'scene'
        ? 'field-locationId'
        : 'scene-binding-problems'
      : kind === 'character'
        ? 'field-initialLocationId'
        : 'field-participantIds'
    requestAnimationFrame(() => document.getElementById(id)?.focus())
  }
}
async function back() {
  const last = origin.value
  if (!last) return
  await run(async () => {
    await save()
    view(last.kind, last.id)
    if (facets.value.includes(last.facet)) facet.value = last.facet
    origin.value = undefined
  })
}
function conflictText(value: ConflictValue) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.join('、')
  const { locationId, holderId, containerId } = value
  return [locationId, holderId && '保管人 ' + holderId, containerId && '容器 ' + containerId]
    .filter(Boolean)
    .join(' › ')
}
function resolveConflict(keep: boolean) {
  const c = conflict.value
  if (!record.value || !c) return
  const patch = typeof c.current === 'string' || Array.isArray(c.current) ? { [c.key]: c.current } : c.current
  record.value = { ...record.value, values: { ...record.value.values, ...patch } }
  if (!keep) Object.assign(form.value, patch)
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
async function saveCurrent() {
  if (!book.value || modal.value || busy.value || testing.value) return
  if (!pending.value) {
    error.value = ''
    notice.value = '当前没有未保存的修改'
    return
  }
  await run(async () => {
    await save(true)
    if (!pending.value) notice.value = '已保存 · ' + sectionLabels[section.value]
  })
}
function closeModal() {
  modal.value = ''
  error.value = ''
}
function collapseOutline() {
  query.value = ''
  for (const group of groups.value) collapsed.value.add(group.name)
}
async function shortcut(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  if (event.key === 'Escape' && !busy.value) {
    if (modal.value) closeModal()
    else if (scenarioEditor.value?.focusedLab) scenarioEditor.value.restoreLayout()
    else if (query.value && document.activeElement === outlineSearch.value) query.value = ''
    else if (narrow.matches && outline.value) outline.value = false
    else if (context.value?.closeOverlay()) return
    else if (expanded.value) expanded.value = false
    return
  }
  if ((!event.ctrlKey && !event.metaKey) || event.altKey || !book.value || modal.value) return
  const key = event.key.toLowerCase()
  if (key === 'z' || key === 'y') {
    if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')) return
    const redo = key === 'y' || event.shiftKey
    if (section.value === 'activity') {
      event.preventDefault()
      if (!event.repeat && !busy.value && !testing.value) activity.value?.replay(redo)
      return
    }
    const step = redo ? redoStep.value : undoStep.value
    if (!step || facet.value !== 'basic' || pending.value) return
    event.preventDefault()
    if (!event.repeat) replay(step)
    return
  }
  if (event.shiftKey) return
  if (key !== 's' && key !== 'k') return
  event.preventDefault()
  if (event.repeat || busy.value) return
  if (key === 's') return saveCurrent()
  scenarioEditor.value?.restoreLayout()
  context.value?.closeOverlay()
  outline.value = true
  await nextTick()
  outlineSearch.value?.focus()
  outlineSearch.value?.select()
}
// A focused number field under the pointer otherwise consumes the page scroll
// as an edit, including when the author only wanted to see the rest of a rule.
function scrollPastNumber(event: WheelEvent) {
  const input = event.target
  if (
    event.deltaY &&
    !event.ctrlKey &&
    !event.metaKey &&
    input instanceof HTMLInputElement &&
    input.type === 'number' &&
    input === document.activeElement
  )
    input.blur()
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (!pending.value) return
  event.preventDefault()
  event.returnValue = true
}
onBeforeUnmount(() => {
  window.removeEventListener('keydown', shortcut)
  window.removeEventListener('beforeunload', beforeUnload)
})
onMounted(() => {
  window.addEventListener('keydown', shortcut)
  window.addEventListener('beforeunload', beforeUnload)
  void run(initialize)
})
const currentGroup = computed(() => groups.value.find(group => group.entries.some(highlighted))?.name)
watch(
  [
    currentGroup,
    section,
    () => record.value?.id,
    () => activity.value?.current?.key,
    () => map.value?.selected?.id,
    outline,
  ],
  async () => {
    if (query.value.trim() || !currentGroup.value) return
    collapsed.value.delete(currentGroup.value)
    await nextTick()
    treeRoot.value?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  },
)
</script>
<template>
  <main
    class="workbook"
    :class="{ 'lab-focus': scenarioEditor?.focusedLab && !modal }"
    @wheel.capture.passive="scrollPastNumber"
  >
    <header class="studio-top">
      <div class="line">
        <button
          v-if="book && !modal"
          data-help="显示或收起左侧的大纲和搜索，保留当前编辑位置。"
          aria-label="切换层级大纲"
          :aria-expanded="outline"
          @click="toggleOutline"
        >
          <PanelLeft />
        </button>
        <b v-else class="studio-brand"><Layers />Perspectra Studio</b>
        <button v-if="book && !modal" class="project" :title="book.title" @click="choose('overview')">
          {{ book.title }}
        </button>
        <template v-if="picker && book && !modal">
          <button
            aria-label="打开作品"
            data-help="从工作区选择已有作品。切换前先保存当前内容。"
            :disabled="busy"
            @click="openModal('open')"
          >
            <FolderOpen />
          </button>
          <button
            aria-label="新建作品"
            data-help="在新目录创建独立作品，不会覆盖当前作品。"
            :disabled="busy"
            @click="openModal('new')"
          >
            <FilePlus />
          </button>
        </template>
        <button
          v-if="book && !modal"
          class="save-command"
          :class="{ changed: pending }"
          :disabled="busy || testing"
          :data-help="
            busy || testing ? '请等待当前操作结束。' : '保存当前编辑（Ctrl+S）。调试现场需要先生成用例才能保存。'
          "
          aria-keyshortcuts="Control+s Meta+s"
          @click="saveCurrent"
        >
          <Save />保存<span v-if="pending" class="dirty-mark" aria-label="有未保存修改"></span>
        </button>
      </div>
      <template v-if="book && !modal">
        <div class="line play-controls">
          <button :disabled="busy || testing" @click="frames()" :data-help="sectionHelp('tests', 'frames')">
            <FlaskConical />世界帧<span class="action-tail">调试器</span>
          </button>
          <button
            class="launch-game"
            :disabled="busy || testing"
            data-help="保存作品并通过启动器启动游戏。沿用正式档案和模型配置，调用模型可能产生费用。"
            @click="launch"
          >
            <Play />启动
          </button>
          <button
            v-if="section === 'activity' && !activity?.simulating"
            data-help="在当前活动中试走选项和结算。完整游玩请点「启动」。"
            :disabled="busy || activity?.busy"
            @click="simulate"
          >
            <StepForward /><span class="action-tail">活动</span>推演
          </button>
        </div>
        <div class="line top-actions">
          <!-- Keep the same help trigger, tooltip and listeners when the main toolbar is hidden. -->
          <Teleport :to="scenarioEditor?.focusedBar ?? 'body'" :disabled="!scenarioEditor?.focusedBar || !!modal">
            <WorkbenchHelp />
          </Teleport>
          <button v-if="testing" @click="cancellation?.abort()">取消校验</button>
          <button
            v-else
            class="check-command"
            data-help="保存当前编辑，再运行静态校验和所有测试用例。可在底部查看失败位置。"
            @click="verify()"
            :disabled="busy"
          >
            <ListChecks /><span class="action-tail">运行</span>校验
          </button>
          <button
            class="primary"
            data-help="生成可交付的世界包。测试用例保留在工程内，可在调试器另行导出。"
            :disabled="busy"
            @click="run(exportPack)"
          >
            <FileBox />导出<span class="action-tail">世界包</span>
          </button>
        </div>
      </template>
    </header>
    <p v-if="error && (!book || modal)" role="alert">{{ error }}</p>
    <section v-if="home && !modal" class="home">
      <h1>我的作品</h1>
      <div class="entry">
        <button :disabled="busy" @click="openModal('new')">
          <FilePlus /><span><b>新建作品</b>从开局地点、玩家和同行角色开始</span>
        </button>
        <button :disabled="busy" @click="openModal('open')">
          <FolderOpen /><span><b>打开已有包</b>继续编辑本机的世界源包</span>
        </button>
      </div>
    </section>
    <section v-if="modal" class="dialog" role="dialog" :aria-label="modal === 'new' ? '新建作品' : '打开已有包'">
      <button class="close" :disabled="busy" @click="closeModal">返回</button>
      <h1>{{ modal === 'new' ? '新建作品' : '打开已有包' }}</h1>
      <form @submit.prevent="enter">
        <label
          >{{ modal === 'new' ? '新作品目录' : '已有源包目录' }} <em>必填</em
          ><input v-model="folder" required placeholder="粘贴本机目录路径" aria-describedby="folder-hint"
        /></label>
        <p id="folder-hint">
          {{
            modal === 'new'
              ? '请指定一个新目录，创建后可随时添加其他角色与地点。'
              : '请选择包含 worldpack.source.json 的源包目录，压缩包需先解压。'
          }}
        </p>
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
    </section>
    <div v-if="book" :key="workspaceVersion" v-show="!modal" class="studio-body">
      <div v-if="activity?.simulating" class="trial-banner" role="status">
        <AlertTriangle /><strong>临时推演中</strong><span>本次选择和结算不会写入源包。</span>
        <button :disabled="busy || activity.busy" @click="simulate">退出推演</button>
      </div>
      <div class="studio-split" :inert="busy">
        <nav class="domain-rail" aria-label="工作区">
          <button
            v-for="domain in domains"
            :key="domain.title"
            :aria-current="domain === activeDomain ? 'page' : undefined"
            @click="openDomain(domain)"
          >
            <component :is="domain.icon" />{{ domain.title }}
          </button>
        </nav>
        <nav v-if="outline" class="outliner" aria-label="层级大纲" @keydown="treeNavigate">
          <div class="tree-title">
            <h3><Layers />{{ query.trim() ? '搜索全作品' : activeDomain.title + '大纲' }}</h3>
            <button aria-label="折叠全部" data-help="收起左侧所有分组，保留当前选中的对象。" @click="collapseOutline">
              <ChevronsDownUp />
            </button>
          </div>
          <label class="line">
            <Search /><input
              ref="outlineSearch"
              type="search"
              v-model="query"
              placeholder="搜索名称、ID 或创作任务"
              aria-label="搜索大纲"
              aria-keyshortcuts="Control+k Meta+k"
            />
            <kbd v-if="!query">Ctrl K</kbd>
          </label>
          <div ref="treeRoot" class="tree">
            <section v-for="group in groups" :key="group.name" class="tree-group">
              <div class="tree-group-header">
                <button
                  class="tree-heading"
                  :aria-expanded="!!query.trim() || !collapsed.has(group.name)"
                  @click="toggleGroup(group.name)"
                >
                  <ChevronDown class="tree-arrow" /><component :is="group.icon" />{{ group.name }}
                  <small>{{ group.entries.length }}</small>
                </button>
                <button
                  v-if="group.name === '活动'"
                  class="tree-add"
                  aria-label="新建活动"
                  data-help="在活动画布新建独立流程，可连接阶段和结局。"
                  @click="createActivity"
                >
                  <Plus />
                </button>
                <button
                  v-if="group.create"
                  class="tree-add"
                  :aria-label="'新建' + group.name"
                  :data-help="'新增' + group.name + '。先保存当前编辑，再打开新对象。'"
                  @click="createRecord(group.create)"
                >
                  <Plus />
                </button>
              </div>
              <template v-if="!!query.trim() || !collapsed.has(group.name)">
                <button
                  v-for="row in group.entries"
                  :key="JSON.stringify([row.kind, row.id, row.field])"
                  class="tree-entry"
                  :title="row.help ? undefined : [row.title, row.id, row.warning].filter(Boolean).join(' · ')"
                  :data-help="row.help"
                  :aria-current="highlighted(row) ? 'page' : undefined"
                  @click="
                    row.field === 'frames' ? frames() : selectRecord(treeSection(row.kind, row.id), row.id, row.field)
                  "
                >
                  <span>{{ row.title }}</span>
                  <small v-if="row.tag">{{ row.tag }}</small>
                  <small v-if="row.warning" class="warning"><AlertTriangle :aria-label="row.warning" />冲突</small>
                </button>
                <small v-if="!group.entries.length" class="empty-branch">暂无{{ group.name }}</small>
              </template>
            </section>
            <p v-if="!groups.length">无匹配对象</p>
          </div>
        </nav>
        <StudioSplitter v-if="outline" panel="outline" label="调整层级大纲宽度" />
        <div class="studio-main">
          <div class="studio-viewport">
            <div v-if="returnRef" class="strip">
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
            </div>
            <div
              class="studio-content"
              :class="{
                records: currentFields.length,
                legacy: ![
                  'activity',
                  'map',
                  'interactions',
                  'tests',
                  'overview',
                  'flow',
                  'capabilities',
                  'matrix',
                  'states',
                ].includes(section),
              }"
            >
              <CognitionMatrixView
                v-if="section === 'matrix'"
                :records="book.records"
                :refresh="refresh"
                @open="choose"
                @inspect="context?.inspect()"
              />
              <StateHubView
                v-if="section === 'states'"
                :records="book.records"
                @open="choose"
                @activity="focusActivity"
                @test="locateTest"
                @pin="rows => context?.pinStates(rows)"
                @inspect="context?.inspect()"
              />
              <ScenarioEditor
                v-if="section === 'tests'"
                ref="scenarioEditor"
                :activity-names="activityNames"
                :report="testReport"
                :single="checkingSingle"
                :testing="testing"
                :stale="stale"
                @run="verify"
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
                @auto-start="openAutoStart"
                @create-actor="id => createRecord('character', id)"
                @create-scene="id => createRecord('scene', id)"
                @update="book = $event"
                @status="status"
              />
              <PackFlowView v-if="section === 'flow'" @open="openFlowTarget" />
              <WorkOverview
                ref="overview"
                v-if="section === 'overview'"
                :book="book"
                @activity="id => choose('activity', id)"
                @launch="launch"
                @frames="frames()"
                @open="choose"
                @check="verify()"
                :validation="validation"
                :testing="testing"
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
              <div v-if="section === 'stage'" class="activities">
                <StageEditor
                  :key="initialField ?? 'stage'"
                  ref="stageEditor"
                  :initial-style="initialField === 'style'"
                  :initial-opening="initialField === 'autoplay'"
                  @activity="choose('activity')"
                />
              </div>
              <div v-if="section === 'setup' || section === 'compatibility'" class="activities">
                <WorldSetupEditor
                  :key="section + '/' + (initialField ?? '')"
                  ref="setupEditor"
                  :scope="section === 'setup' ? 'world' : 'compatibility'"
                  :initial-kind="initialField"
                  @opening="choose('stage', undefined, 'autoplay')"
                />
              </div>
              <div
                v-if="
                  section === 'trpg' ||
                  section === 'communication' ||
                  section === 'autonomy' ||
                  section === 'actor-tree'
                "
                class="activities"
              >
                <PluginConfigEditor
                  ref="pluginEditor"
                  :key="JSON.stringify([section, contactCharacter, initialField])"
                  :mode="section"
                  :world="book.records"
                  :initial-character="contactCharacter"
                  @frames="frames"
                  @jump="choose"
                  :initial-field="initialField"
                />
              </div>
              <CapabilityDirectory
                v-else-if="section === 'capabilities'"
                :key="book.packId"
                :pack-id="book.packId"
                @open="choose"
              />
              <PackPlugins
                v-else-if="section === 'plugins'"
                ref="packPlugins"
                :key="initialPlugin ?? ''"
                :pack-id="book.packId"
                :initial-plugin="initialPlugin"
                @open="choose"
              />
              <div v-else-if="section === 'gameplay'" class="activities">
                <GameplayEditor
                  :key="gameplayLocation ?? ''"
                  ref="gameplayEditor"
                  :initial="gameplayLocation"
                  @plugins="choose('plugins')"
                  :initial-field="initialField"
                  @page="id => choose('pages', id)"
                  @item="id => choose('item', id)"
                />
              </div>
              <div v-if="section === 'interactions'" class="activities">
                <InteractionScript
                  :key="JSON.stringify([interactionId, initialField])"
                  ref="interactionsEditor"
                  :initial-id="interactionId"
                  :initial-field="initialField"
                  @status="status"
                />
              </div>
              <div v-if="section === 'tables'" class="activities">
                <EncounterTables
                  :key="JSON.stringify([tableKey, initialField])"
                  ref="tablesEditor"
                  :initial="tableKey"
                  :field="initialField"
                />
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
                <ActivityPageEditor
                  :key="JSON.stringify([pageKey, initialField])"
                  ref="pageEditor"
                  :initial="pageKey"
                  :initial-element="initialField"
                />
              </div>
              <div v-if="section === 'presets'" class="activities">
                <PresetEditor :key="presetKey ?? ''" ref="presetEditor" :initial-key="presetKey" />
              </div>
              <div v-if="section === 'knowledge'" class="activities">
                <KnowledgeEditor
                  ref="knowledgeEditor"
                  :key="knowledgeId ?? ''"
                  :initial-id="knowledgeId"
                  :actor-order="outlineActors"
                  @reader="id => choose('character', id)"
                  @frames="frames"
                  @changed="invalidate"
                />
              </div>
              <div v-if="section === 'requirements'" class="activities">
                <PluginRequirements ref="requirementEditor" />
              </div>
              <div v-if="section === 'reflection'" class="activities">
                <ReflectionEditor
                  ref="reflectionEditor"
                  :key="reflectionId ?? ''"
                  :initial-id="reflectionId"
                  :actor-order="outlineActors"
                  @frames="frames"
                  @jump="choose"
                />
              </div>
              <div v-if="section === 'rules'" class="activities">
                <RuleEditor
                  ref="ruleEditor"
                  :key="JSON.stringify([initialField, initialEvent])"
                  @personal="choose('interactions', undefined, 'personal')"
                  @auto-start="openAutoStart"
                  :initial-grant="initialField === 'grant' ? initialEvent : undefined"
                  :initial-event="initialField === 'variable' ? undefined : initialEvent"
                  :initial-variable="initialField === 'variable' ? initialEvent : undefined"
                  :initial-tab="initialField === 'tempo' || initialField === 'event' ? initialField : undefined"
                  :records="book.records"
                  @activity="focusActivity"
                  @test="locateTest"
                  @interaction="(id, tab, field) => choose('interactions', id, tab + '/' + field)"
                  @autonomy="(id, field) => choose('autonomy', id, field)"
                  @tables="(id, field) => choose('tables', id, field)"
                  @reflection="id => choose('reflection', id)"
                  @knowledge="id => choose('knowledge', id)"
                />
              </div>
              <div v-show="section === 'activity'" class="activities">
                <ActivityEditor
                  v-if="activityOpened"
                  ref="activity"
                  :seek-start="initialField === 'autoStart'"
                  @opening="choose('stage', undefined, 'autoplay')"
                  @draft-saved="
                    () => {
                      if (section === 'activity') {
                        error = ''
                        notice = '活动草稿已保存 · 可重新校验'
                      }
                    }
                  "
                  @status="status"
                  @project="catalog = $event"
                  @dock="showDock"
                  @log="showSimulation"
                  @test="(id, debug) => (debug ? frames(id) : locateTest(id, 0))"
                  :active="section === 'activity' && !modal"
                  @definition="openDefinition"
                  @gameplay="(id, field) => choose('gameplay', id, field)"
                  @page="id => choose('pages', id)"
                  @script="id => choose('scripts', id)"
                  @reflection="id => choose('reflection', id)"
                  @pacing="choose('rules', undefined, 'tempo')"
                  @knowledge="id => choose('knowledge', id)"
                />
              </div>
              <template v-if="isRecord(section)">
                <section class="inspector" ref="inspector" v-if="record || draftNew">
                  <div class="title">
                    <div>
                      <h1>{{ draftNew ? '新建' + sections[section] : record?.name }}</h1>
                      <small v-if="record"
                        >{{ sections[section] }} · {{ record.id }}
                        <button
                          data-help="把对象标识复制到剪贴板，便于在需要原始引用时粘贴。"
                          aria-label="复制对象 ID"
                          @click="copyId"
                        >
                          <Copy />
                        </button>
                      </small>
                    </div>
                    <div class="tools">
                      <button v-if="origin" @click="back"><CornerDownLeft />返回原记录</button>
                      <select
                        v-if="!outline && rows.length > 1"
                        aria-label="切换记录"
                        :value="record?.id ?? ''"
                        @change="selectRecord(section, ($event.target as HTMLSelectElement).value)"
                      >
                        <option v-if="!record" value="" disabled>切换记录</option>
                        <option v-for="r in namedOptions(rows)" :value="r.id" :key="r.id" :title="r.id">
                          {{ r.label }}
                        </option>
                      </select>
                      <button
                        v-if="record && (section === 'character' || section === 'item')"
                        data-help="用当前基本资料创建副本，独立设定和素材不会复制。"
                        @click="createRecord(section, undefined, true)"
                      >
                        <CopyPlus />复制基本资料
                      </button>
                      <button v-if="section !== 'slot' && !draftNew" @click="createRecord(section)">
                        <Plus />新建{{ sections[section] }}
                      </button>
                    </div>
                  </div>
                  <div v-if="facets.length" class="facet-nav" role="group" aria-label="详情分区">
                    <button v-for="f in facets" :key="f" :aria-pressed="facet === f" @click="changeFacet(f)">
                      {{ f === 'basic' && section === 'location' ? '地点与开局' : facetNames[f] }}
                    </button>
                  </div>
                  <p v-if="section === 'scene' && form.lifecycle === 'created' && form.locationId" class="slot-guide">
                    「尚未启用」允许先留空参与角色。保存后，首位角色移动到此地就会启用场景，后来者也会加入。
                    <button :disabled="busy" @click="choose('map', String(form.locationId))">在地图查看此地点</button>
                  </p>
                  <p v-if="section === 'slot'" class="slot-guide">
                    在这里选择玩家操控的角色。开场剧情由舞台播放活动。<button
                      :disabled="busy"
                      @click="choose('stage', undefined, 'autoplay')"
                    >
                      设置开场剧情
                    </button>
                  </p>
                  <OpeningLocationIssues
                    :issues="recordIssues"
                    :bindings="recordBindings"
                    @locate="locateOpeningField"
                  />
                  <form v-if="facet === 'basic'" @submit.prevent="run(save)">
                    <fieldset :disabled="busy">
                      <div v-for="f in formFields" :key="f.key" class="field">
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
                              v-if="(book?.records.filter(r => r.kind === f.reference).length ?? 0) > 8"
                              type="search"
                              :aria-label="'搜索' + f.label"
                              v-model="refSearch[f.key]"
                              placeholder="查找名称或 ID"
                            /><select
                              :id="'field-' + f.key"
                              v-model="form[f.key]"
                              :aria-invalid="
                                invalidLocationField(f.key) ||
                                (validateRequired && missingField?.key === f.key) ||
                                undefined
                              "
                              :multiple="f.many"
                              :required="f.required && (!f.many || form.lifecycle === 'active')"
                            >
                              <option v-if="!f.many" value="">{{ f.required ? '请选择' : '未指定' }}</option>
                              <option v-for="o in options(f)" :key="o.id" :value="o.id" :title="o.id">
                                {{ o.label }}
                              </option>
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
                          ><input
                            v-else
                            :id="'field-' + f.key"
                            :required="f.required"
                            :aria-invalid="(validateRequired && missingField?.key === f.key) || undefined"
                            v-model="form[f.key]"
                          />
                          <small v-if="section === 'item' && f.key === 'kind'" class="kind-guide"
                            >这里是初始种类。活动结算的「物品新外观」会更换同一个值，物品没有单独的外观图片字段。</small
                          >
                          <p v-if="validateRequired && missingField?.key === f.key" class="warning">
                            {{ f.label }}不能为空
                          </p>
                          <p
                            v-if="section === 'character' && f.key === 'lifecycle' && form.lifecycle !== 'active'"
                            class="warning"
                          >
                            此角色开局时无法正常行动。更改生命状态不会自动移出场景或改派玩家。
                          </p>
                        </div>
                      </div>
                      <LocationExits
                        v-if="section === 'location' && book"
                        :key="record?.id ?? 'new-location'"
                        :id="record?.id"
                        v-model="form"
                        :records="book.records"
                      />
                      <ItemPlacement
                        v-if="section === 'item' && book"
                        :key="record?.id + '|' + book.templates.length"
                        v-model="form"
                        :records="book.records"
                        :templates="book.templates"
                        :id="record?.id"
                        :dirty="dirty"
                        @open="id => follow('item', id)"
                        @save-template="saveTemplate"
                      />
                      <div class="tools record-actions">
                        <button class="primary" :disabled="!dirty">保存记录</button
                        ><button v-if="dirty" type="button" @click="discardInput">放弃本次输入</button>
                        <template v-else-if="record">
                          <button
                            type="button"
                            :disabled="!undoStep || testing || pending"
                            aria-keyshortcuts="Control+z Meta+z"
                            data-help="撤销此对象已保存的基本资料修改（Ctrl+Z）。"
                            @click="replay(undoStep)"
                          >
                            <Undo2 />撤销
                          </button>
                          <button
                            type="button"
                            :disabled="!redoStep || testing || pending"
                            aria-keyshortcuts="Control+y Control+Shift+z Meta+Shift+z"
                            data-help="恢复刚撤销的基本资料修改（Ctrl+Y）。"
                            @click="replay(redoStep)"
                          >
                            <Redo2 />重做
                          </button>
                        </template>
                      </div>
                    </fieldset>
                  </form>
                  <p v-if="facet === 'basic' && record?.kind === 'location'">
                    首访剧情可在活动中选「位于{{
                      record.name
                    }}」，再勾选「仅自动触发一次」。条件满足时按活动计次，不判断到访历史。
                    <button @click="openAutoStart">打开活动画布 · 自动开始</button>
                  </p>
                  <LocationOpening
                    v-if="facet === 'basic' && record?.kind === 'location'"
                    :key="record.id"
                    ref="locationOpening"
                    :location-id="record.id"
                    :records="book.records"
                    :refresh="refresh"
                    @save="run(save)"
                    @scene="id => locateOpeningField('scene', id, 'participantIds')"
                    @create-scene="id => createRecord('scene', id)"
                    @actor="id => locateOpeningField('character', id, 'initialLocationId')"
                  />
                  <p v-if="draftNew && section === 'location'">保存地点后可选择开局参与互动的角色。</p>

                  <OperationGrants
                    v-if="record?.kind === 'character' && facet === 'grants'"
                    :key="record.id"
                    ref="facetEditor"
                    :actor="record.id"
                  />
                  <WorldSetupEditor
                    v-if="record && facet === 'setup'"
                    :key="JSON.stringify([record.id, actorSetup, initialField])"
                    ref="facetEditor"
                    scope="actor"
                    :initial-character="record.id"
                    :initial-goals="initialField === 'goals'"
                    :initial-kind="actorSetup"
                  />
                  <StageEditor
                    v-if="record && (facet === 'portrait' || facet === 'background')"
                    :key="record.id"
                    ref="facetEditor"
                    :asset="{ kind: facet, id: record.id }"
                  />
                  <PluginConfigEditor
                    v-if="record && (facet === 'contacts' || facet === 'autonomy' || facet === 'actor-tree')"
                    :key="record.id + '/' + facet"
                    ref="facetEditor"
                    :mode="facet === 'contacts' ? 'communication' : facet"
                    :world="book.records"
                    @frames="frames"
                    @jump="choose"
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
                </section>
                <section v-else class="empty-record">
                  <component :is="activeDomain.icon" />
                  <h2>还没有{{ sections[section] }}</h2>
                  <button class="primary" v-if="section !== 'slot'" @click="createRecord(section)">
                    <Plus />新建{{ sections[section] }}
                  </button>
                </section>
              </template>
            </div>
          </div>
          <StudioInspector
            ref="context"
            :record="record"
            :records="book.records"
            :section="section"
            :draft-new="draftNew"
            @open="choose"
          >
            <template v-if="isRecord(section) && (record || draftNew)">
              <details open v-if="record && !draftNew">
                <summary>对象信息</summary>
                <dl>
                  <dt>源文件</dt>
                  <dd>{{ record.file }}</dd>
                  <template v-if="section === 'character'"
                    ><dt>控制方式</dt>
                    <dd>
                      {{ choiceNames[String(record.values.controllerClass)] ?? record.values.controllerClass }}
                      <button
                        data-help="每名角色各自持有，日常交互只读写操作者自己的值。"
                        @click="choose('interactions', undefined, 'personal')"
                      >
                        操作者个人状态
                      </button>
                      <div v-if="record.id !== playerId">
                        <button
                          v-if="pluginEnabled(book.enabledPlugins, 'official-autonomy')"
                          :data-help="sectionHelp('autonomy')"
                          @click="choose('autonomy', record.id)"
                        >
                          自主机会
                        </button>
                        <button
                          v-if="pluginEnabled(book.enabledPlugins, 'official-actor-tree')"
                          :data-help="sectionHelp('actor-tree')"
                          @click="choose('actor-tree', record.id)"
                        >
                          角色行为树
                        </button>
                        <button :data-help="sectionHelp('reflection')" @click="choose('reflection', record.id)">
                          反思与习惯
                        </button>
                        <button :data-help="sectionHelp('knowledge')" @click="choose('knowledge', record.id)">
                          该角色的知识
                        </button>
                      </div>
                    </dd></template
                  >
                  <template v-if="section === 'location'"
                    ><dt>初始角色</dt>
                    <dd>
                      {{
                        book.records.filter(r => r.kind === 'character' && r.values.initialLocationId === record?.id)
                          .length
                      }}
                    </dd></template
                  >
                </dl>
                <button v-if="section === 'location'" @click="choose('map', record.id)"><MapPin />在地图中定位</button>
                <p v-if="record.kind === 'character' && form.initialLocationId && !cast.present.has(record.id)">
                  未加入开局场景。{{
                    book.sceneMode === 'managed'
                      ? '若希望玩家能在这里遇见该角色，请在地图上激活地点或加入场景。'
                      : '请在场景中安排参与角色。'
                  }}
                </p>
                <button
                  v-if="section === 'character' && form.initialLocationId"
                  @click="choose('map', String(form.initialLocationId))"
                >
                  <MapPin />查看开局地点
                </button>
              </details>
              <details v-if="dirty" open>
                <summary>{{ draftNew ? '新记录' : '未保存字段 · ' + changedFields.length }}</summary>
                <template v-if="draftNew">
                  <p>保存后会生成独立的对象 ID。</p>
                  <dl v-if="section === 'character'">
                    <dt>开局入场</dt>
                    <dd>初始地点决定起点。要让玩家遇见这个角色，保存后请核对开局场景的参与者。</dd>
                    <dt>目标与线索</dt>
                    <dd>人设摘要可写动机。在「设定与认知」填初始认知和目标。分阶段解锁的线索在知识库选读者和条件。</dd>
                    <dt>自主行动</dt>
                    <dd>自主机会决定何时唤醒。行为树按分支顺序尝试动作。习惯要在游戏中通过反思学会。</dd>
                  </dl>
                </template>
                <template v-else>
                  <div v-for="field in changedFields" :key="field.key" class="line pending-field">
                    {{ field.label }}
                    <button
                      :aria-label="'还原' + field.label"
                      :data-help="
                        section === 'item' && placementKeys.some(k => k === field.key)
                          ? '一并还原起始地点和开局归属。'
                          : '撤销本字段尚未保存的修改，其他字段保持不变。'
                      "
                      @click="revertField(field.key)"
                    >
                      <RotateCcw />
                    </button>
                  </div>
                </template>
              </details>
              <details v-if="linked.length" open>
                <summary>关联对象 · {{ linked.length }}</summary>
                <button
                  v-for="link in linked"
                  :key="link.label + link.record.id"
                  class="object-link"
                  @click="follow(link.record.kind, link.record.id)"
                >
                  <small>{{ link.label }}</small
                  ><span>{{ link.record.name }}</span>
                </button>
              </details>
              <details v-if="record" :key="record.id" open @toggle="loadReaderRefs">
                <summary>引用此对象 · {{ inbound.length + readerRefs.length + actorUses.length }}</summary>
                <button
                  v-for="r in readerRefs"
                  :key="r.section + '/' + r.field + '/' + r.id"
                  class="object-link"
                  @click="choose(r.section, r.id, r.field, r.facet)"
                >
                  <small>{{ sectionLabels[r.section] }}</small
                  ><span>{{ r.label }}</span>
                </button>
                <button
                  v-for="r in actorUses"
                  :key="[r.activity, r.choice, r.field].join('/')"
                  class="object-link"
                  @click="focusActivity(r.activity, r.choice, r.field, r.kind + '/' + r.id)"
                >
                  <small>{{ r.fieldLabel }}</small
                  ><span>{{ r.source }}</span>
                </button>
                <button
                  v-for="r in inbound"
                  :key="r.kind + r.id + r.field"
                  class="object-link"
                  @click="follow(r.kind, r.id, r.field)"
                >
                  <small>{{ sections[r.kind] }} · {{ r.label }}</small
                  ><span>{{ r.name }}</span>
                </button>
                <p v-if="!inbound.length && !readerRefs.length && !actorUses.length">暂无引用。</p>
              </details>
              <details v-if="lastSave?.changes.length && lastSave.saved.id === record?.id">
                <summary>上次保存 · {{ lastSave.changes.length }} 个字段</summary>
                <p v-for="c in lastSave.changes" :key="c.field">
                  {{ fields[lastSave.saved.kind].find(f => f.key === c.field)?.label }} · {{ c.before || '空' }} →
                  {{ c.after || '空' }}
                </p>
              </details>
            </template>
          </StudioInspector>
        </div>
      </div>
      <StudioSplitter v-if="expanded" panel="dock" label="调整底部面板高度" />
      <section class="studio-dock">
        <nav class="studio-tabs">
          <button
            v-for="(label, key) in {
              console: '控制台与推演',
              refs: '引用',
              validation: '校验报告 · ' + validation,
            }"
            :key="key"
            :aria-current="expanded && dock === key ? 'page' : undefined"
            :aria-expanded="expanded && dock === key"
            @click="expanded && dock === key ? (expanded = false) : showDock(key)"
          >
            <component :is="key === 'console' ? SquareTerminal : key === 'refs' ? Link2 : ListChecks" />{{ label }}
          </button>
          <button
            class="collapse-dock"
            :aria-expanded="expanded"
            @click="expanded ? (expanded = false) : showDock(dock)"
          >
            <component :is="expanded ? ChevronDown : ChevronUp" />{{ expanded ? '收起' : '展开' }}
          </button>
        </nav>
        <div class="dock-scroll" v-show="expanded">
          <div v-show="dock === 'console'">
            <div v-if="exportedDirectory" class="export-path">
              <label for="exported-path">上次导出</label>
              <input
                id="exported-path"
                ref="exportPathInput"
                readonly
                :value="exportedDirectory"
                :title="exportedDirectory"
                @focus="exportPathInput?.select()"
              />
              <button @click="copyExportPath"><Copy />复制路径</button>
              <button v-if="picker" :disabled="busy" @click="reopenExport"><FolderOpen />打开导出包</button>
            </div>
            <p v-if="exportedDirectory">
              测试用例保留在原工程。如需交付用例，请在原工程的「调试 → 自动化测试」中选择「导出验收套件」。
            </p>
            <div id="studio-issues">
              <div v-if="conflict">
                <b
                  >字段发生冲突 ·
                  {{
                    conflict.key === 'placement'
                      ? '开局归属与地点'
                      : (currentFields.find(f => f.key === conflict?.key)?.label ?? conflict.key)
                  }}</b
                >
                已保存 {{ conflictText(conflict.current) }}　当前输入 {{ conflictText(conflict.proposed) }}
                <button @click="resolveConflict(true)">保留当前输入</button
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
              <button
                v-for="r in readerRefs"
                :key="r.section + '/' + r.field + '/' + r.id"
                @click="choose(r.section, r.id, r.field, r.facet)"
              >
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
              <button v-if="testing" @click="cancellation?.abort()">取消</button>
              <button :disabled="busy" @click="choose('tests')">编辑测试用例</button>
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
              <p v-if="testReport.built && !testReport.cases.length">
                仅完成静态校验。还没有自动化用例，可在“测试”中添加发言、移动或交互步骤。
              </p>
              <p v-else>
                <b>用例 · {{ testReport.cases.length }}</b
                >　<span v-for="(n, key) in testReport.summary" :key="key">{{ outcomes[key] }} {{ n }}　</span>
              </p>
              <div v-for="row in testReport.cases" :key="row.id">
                <p :class="{ warning: row.status !== 'passed' }">
                  <button
                    :title="'打开「' + row.title + '」'"
                    :data-help="
                      testIssues.get(row.id)
                        ? '打开对应文件，核对校验时的版本。不会替你更新绑定或重跑。'
                        : '定位到这份用例。'
                    "
                    :disabled="busy"
                    @click="
                      locateTest(
                        row.id,
                        row.blockedAt ?? row.assertions.find(a => !a.ok)?.stepIndex ?? 0,
                        row.blockedAt === undefined ? row.assertions.find(a => !a.ok) : undefined,
                      )
                    "
                  >
                    查看用例
                  </button>
                  <span :title="row.id">{{ row.title }}</span
                  ><code v-if="row.status !== 'passed'" class="case-file"> · creator-tests/{{ row.id }}.json</code> ·
                  {{ outcomes[row.status] }} · {{ row.executedSteps }} / {{ row.plannedSteps }} 步 ·
                  {{ row.durationMs }} ms
                  {{
                    testIssues.get(row.id) && !row.report
                      ? ''
                      : row.reason === 'no-assertions'
                        ? '没有有效断言'
                        : row.reason === 'unexpected-step-error'
                          ? '第 ' + ((row.blockedAt ?? 0) + 1) + ' 步意外中断'
                          : row.reason
                  }}
                  {{ row.stepError
                  }}<span v-if="testIssues.get(row.id)" class="test-issue">
                    · {{ testIssues.get(row.id)?.summary }}</span
                  >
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
                  <button
                    :title="'定位到「' + row.title + '」第 ' + (a.stepIndex + 1) + ' 步'"
                    :disabled="busy"
                    @click="locateTest(row.id, a.stepIndex, a)"
                  >
                    定位
                  </button>
                  第 {{ a.stepIndex + 1 }} 步 · {{ describeAssertion(a, testCharacters) }}
                </p>
              </div>
            </template>
          </div>
        </div>
      </section>
      <footer class="studio-status" role="status">
        <span :class="{ warning: !!error || pending }"
          ><AlertTriangle v-if="error" /><Check v-else-if="!pending && notice" />{{
            busy || activity?.busy
              ? '正在处理…'
              : error ||
                (pending
                  ? '有未保存修改 · Ctrl+S 保存'
                  : notice ||
                    (section === 'activity' && activity?.current
                      ? '拖动标题移动节点，从输出圆点拖到目标节点连线'
                      : section === 'map'
                        ? '拖动空白处平移，滚轮缩放，拖动角色可调整开局地点'
                        : '就绪'))
          }}</span
        >
        <small :title="book.packId">{{ book.title }} · {{ sectionLabels[section] }}</small>
      </footer>
    </div>
  </main>
</template>
<style scoped>
/* Keep the session, drafts and workspace panels mounted. Restore the
   same outline selection, dock height and editors on exit. */
.workbook.lab-focus > .studio-top,
.workbook.lab-focus .studio-split > :is(.domain-rail, .outliner, .outline-splitter),
.workbook.lab-focus .studio-main > :is(.object-context, .expand-context, .inspector-splitter),
.workbook.lab-focus .studio-body > :is(.studio-dock, .dock-splitter) {
  display: none;
}
.test-issue {
  overflow-wrap: anywhere;
  user-select: text;
}
.tools,
.title,
.entry {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tools select {
  max-width: 180px;
}
.title .tools {
  justify-content: flex-end;
}
.record-actions {
  flex-wrap: wrap;
}
.export-path {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  padding: 4px 0;
}
.export-path input {
  flex: 1 1 220px;
  min-width: 0;
  width: auto;
  font: 12px var(--work-mono);
}
.title .tools button {
  white-space: nowrap;
}
.title small button {
  margin-inline-start: 4px;
}
.empty-record {
  width: 100%;
  display: grid;
  gap: 12px;
  align-content: center;
  justify-items: center;
  color: var(--work-muted);
}
.empty-record > .lucide {
  width: 28px;
  height: 28px;
}
.object-context dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 18px;
  margin: 10px 0;
}
.object-context dt,
.object-context p {
  color: var(--work-muted);
  font-size: 12px;
}
.object-context dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.object-context .pending-field {
  justify-content: space-between;
}
.workbook .object-link {
  display: grid;
  width: 100%;
  grid-template-columns: minmax(60px, 38%) 1fr;
  gap: 8px;
  text-align: left;
  align-items: center;
  overflow-wrap: anywhere;
}
.inspector {
  min-width: 0;
  padding: clamp(22px, 2.7vw, 44px);
  background: var(--panel);
  container-type: inline-size;
}
.inspector .title {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--work-line);
  padding-bottom: 17px;
  margin-bottom: 18px;
}
.title:has(+ .facet-nav) {
  border: 0;
  padding-bottom: 0;
  margin-bottom: 14px;
}
.title small {
  font: 12px/1.5 var(--work-mono);
  overflow-wrap: anywhere;
}
.title > div {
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
  display: flex;
  align-items: center;
  gap: 14px;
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
.entry b {
  margin-bottom: 5px;
}
.entry span {
  font-size: 13px;
}
.entry .lucide {
  width: 24px;
  height: 24px;
  color: var(--accent);
}
.dialog #folder-hint {
  color: var(--work-muted);
  font-size: 12px;
}
.dialog form > button {
  margin-top: 14px;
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
