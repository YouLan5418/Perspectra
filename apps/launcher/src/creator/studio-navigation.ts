import {
  Box,
  Clapperboard,
  FlaskConical,
  Image,
  Layers,
  MapPin,
  PanelsTopLeft,
  Route,
  Search,
  Settings,
  SlidersHorizontal,
  UserRound,
  Users,
  Workflow,
} from '@lucide/vue'
import {
  openScenesByLocation,
  sections,
  type OpeningLocationIssue,
  type RecordKind,
  type SceneBindingIssue,
  type WorldRecord,
} from '@perspectra/world-pack/editor-fields'
import { capabilityDestinations, type CapabilityDestination } from './capability-directory.ts'
import { authoringShortcuts, openingCast, sectionHelp } from './workbench-model.ts'

export type WorkSection = CapabilityDestination | 'matrix' | 'states' | 'compatibility'
export const sectionLabels: Record<WorkSection, string> = {
  ...capabilityDestinations,
  setup: '世界基调与设定',
  matrix: '认知隔离总览',
  states: '统一状态中心',
  compatibility: '旧版反应配置',
}
export const domains = [
  { title: '开局', main: 'overview', icon: PanelsTopLeft },
  { title: '空间', main: 'map', icon: MapPin },
  { title: '角色', main: 'matrix', icon: Users },
  { title: '规则', main: 'states', icon: SlidersHorizontal },
  { title: '舞台', main: 'stage', icon: Image },
  { title: '调试', main: 'flow', icon: FlaskConical },
  { title: '设置', main: 'plugins', icon: Settings },
] as const
export type Domain = (typeof domains)[number]['title']
export const domainOf: Record<WorkSection, Domain> = {
  overview: '开局',
  setup: '开局',
  map: '空间',
  location: '空间',
  item: '空间',
  scene: '空间',
  matrix: '角色',
  character: '角色',
  slot: '角色',
  knowledge: '角色',
  communication: '角色',
  autonomy: '角色',
  'actor-tree': '角色',
  reflection: '角色',
  states: '规则',
  rules: '规则',
  interactions: '规则',
  activity: '规则',
  pages: '规则',
  tables: '规则',
  gameplay: '规则',
  trpg: '规则',
  scripts: '规则',
  stage: '舞台',
  presets: '舞台',
  flow: '调试',
  tests: '调试',
  plugins: '设置',
  requirements: '设置',
  capabilities: '设置',
  compatibility: '设置',
}

export function pluginEnabled(plugins: readonly string[] | undefined, id: string) {
  return !plugins || plugins.includes(id)
}

export type OutlineEntry = {
  kind: WorkSection
  title: string
  id?: string
  field?: string
  tag?: string
  warning?: string
  help?: string | undefined
}
type Group = { name: string; icon: typeof Workflow; entries: OutlineEntry[]; create?: RecordKind }
type Graph = { key: string; title: string; graphVersion?: number }
type OutlineSource = {
  domain: Domain
  query: string
  records: WorldRecord[]
  plugins?: readonly string[] | undefined
  graphs: Graph[]
  scripts: string[]
  issues: OpeningLocationIssue[]
  bindings: SceneBindingIssue[]
}
export const morePlugins = '未启用扩展玩法'

const outlineHelp: Partial<Record<WorkSection, string>> = {
  setup: '编辑世界开局、表现语言和外显表现。人物设定和初始认知在各自的角色档案里。',
  matrix: '按角色核对开局同场、物品放置、事实、知识投递条件和公共变量可见性。',
  states: '查找状态定义，核对读写位置和触发条件。',
  tests: '新建、编辑或运行用例，也可从世界帧调试器录制用例。',
  compatibility: '仅用于核对和调整旧版作品的反应配置。',
}
function entry(kind: WorkSection, title = sectionLabels[kind], field?: string): OutlineEntry {
  const help = !field && outlineHelp[kind]
  return {
    kind,
    title,
    help: help || (kind in capabilityDestinations ? sectionHelp(kind as CapabilityDestination, field) : undefined),
    ...(field ? { field } : {}),
  }
}
export function buildOutline({ domain, query, records, plugins, graphs, scripts, issues, bindings }: OutlineSource) {
  const q = query.trim().toLowerCase()
  const groups: Group[] = []
  const more: OutlineEntry[] = []
  const shortcuts = authoringShortcuts(q)
  if (shortcuts.length) groups.push({ name: '创作入口', icon: Search, entries: shortcuts })
  function add(name: string, icon: typeof Workflow, entries: OutlineEntry[], create?: RecordKind) {
    const matches = !q
      ? entries
      : entries.filter(row => {
          if (shortcuts.some(s => s.kind === row.kind && !row.id && s.field === row.field)) return false
          return [name, row.title, row.id, row.tag, sectionLabels[row.kind]].join(' ').toLowerCase().includes(q)
        })
    if (matches.length || (!q && (create || name === '活动')))
      groups.push({ name, icon, entries: matches, ...(create ? { create } : {}) })
  }
  function optional(plugin: string, row: OutlineEntry) {
    if (pluginEnabled(plugins, plugin)) return [row]
    more.push({ ...row, tag: '未启用' })
    return []
  }
  const include = (name: Domain) => !!q || domain === name
  if (include('开局')) add('作品', PanelsTopLeft, [entry('overview'), entry('setup')])
  if (include('空间')) add('空间布局', MapPin, [entry('map')])
  if (include('角色')) add('知情边界', Layers, [entry('matrix')])
  if (include('角色') || include('空间')) {
    const { present } = openingCast(records)
    const players = new Set(records.filter(r => r.kind === 'slot').map(r => r.values.characterId))
    const rooms = openScenesByLocation(records)
    const conflicts = new Set(issues.map(i => i.characterId))
    const places = new Set(bindings.map(i => i.locationId))
    const scenes = new Set([...issues.map(i => i.sceneId), ...bindings.flatMap(b => b.scenes.map(s => s.id))])
    for (const r of records) {
      if (r.kind === 'character' && conflicts.has(r.id)) places.add(String(r.values.initialLocationId))
      if (r.kind === 'scene' && scenes.has(r.id)) places.add(String(r.values.locationId))
    }
    for (const [kind, icon] of [
      ['character', Users],
      ['slot', UserRound],
      ['location', MapPin],
      ['item', Box],
      ['scene', Clapperboard],
    ] as const) {
      if (!include(domainOf[kind])) continue
      const rows = records
        .filter(r => r.kind === kind)
        .map(({ id, name, values }) => {
          const row: OutlineEntry = { kind, title: name, id }
          if (kind === 'item') {
            row.tag = [values.access && '容器', values.containerId ? '已装入' : values.holderId && '随身']
              .filter(Boolean)
              .join(' · ')
          }
          if (kind === 'character') {
            const tags = [players.has(id) && '玩家', !present.has(id) && '场外']
            row.tag = tags.filter(Boolean).join(' · ')
            if (conflicts.has(id)) row.warning = '开局地点冲突'
          }
          if (kind === 'location') {
            const scene = rooms.get(id)?.[0]
            if (places.has(id)) row.warning = '开局地点或场景绑定冲突'
            else
              row.tag = !scene
                ? '无场景'
                : scene.values.lifecycle === 'active'
                  ? '在场 ' + scene.values.participantIds?.length + ' 人'
                  : '待启用'
          }
          if (kind === 'scene' && scenes.has(id)) row.warning = '开局地点或场景绑定冲突'
          return row
        })
      add(sections[kind], icon, rows, kind === 'slot' ? undefined : kind)
    }
  }
  if (include('角色'))
    add('跨角色设置', Users, [
      entry('knowledge'),
      entry('reflection'),
      ...optional('official-communication', entry('communication')),
      ...optional('official-autonomy', entry('autonomy')),
      ...optional('official-actor-tree', entry('actor-tree')),
    ])
  if (include('规则')) {
    add('状态与交互', SlidersHorizontal, [
      entry('states'),
      entry('rules', '世界变量', 'variable'),
      entry('interactions'),
    ])
    add('活动', Workflow, [
      entry('activity'),
      entry('pages'),
      ...graphs.map(g => ({
        kind: 'activity' as const,
        id: g.key,
        title: g.title,
        tag: g.graphVersion === 2 ? 'v2' : 'v1',
      })),
      ...scripts.map(key => ({ kind: 'scripts' as const, id: 'activity/' + key, title: key, tag: '手写' })),
    ])
    add('世界进程与玩法', Route, [
      ...optional('official-world-events', entry('rules', '世界事件', 'event')),
      ...optional('official-pacing', entry('rules', '全局节奏', 'tempo')),
      ...optional('official-dice', entry('tables')),
      ...optional('official-rpg', entry('gameplay')),
      ...optional('official-trpg', entry('trpg')),
      ...optional('official-cards', { kind: 'plugins', id: 'official-cards', title: '纸牌玩法' }),
    ])
    add('高级', Workflow, [entry('scripts')])
  }
  if (more.length) add(morePlugins, Layers, more)
  if (include('舞台')) add('表现与表达', Image, [entry('stage'), entry('presets')])
  if (include('调试'))
    add('验证作品', FlaskConical, [entry('flow'), entry('tests'), entry('tests', '世界帧调试器', 'frames')])
  if (include('设置'))
    add('工程设置', Settings, [entry('plugins'), entry('requirements'), entry('capabilities'), entry('compatibility')])
  if (q)
    add(
      '对象编辑',
      Layers,
      (Object.keys(sections) as RecordKind[]).map(kind => entry(kind)),
    )
  return groups
}
