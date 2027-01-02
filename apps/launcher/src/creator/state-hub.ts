import type { ProjectCapabilities } from '../../../host/src/editor/capabilities.ts'
import type { interactionsDraft } from '../../../host/src/editor/interaction-script.ts'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import type { StateReferenceReport } from '../../../host/src/editor/state-references.ts'
import { editorRequest } from './editor-api.ts'
import type { WorkSection } from './studio-navigation.ts'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'

export const scopes = {
  world: '世界公共变量',
  interaction: '日常交互变量',
  character: '操作者个人状态',
  entity: '对象组件',
  location: '地点组件',
  local: '活动局部变量',
  plugin: '插件 / 只读状态',
}
type Capability = ProjectCapabilities['entries'][number]
type Definition = NonNullable<Capability['stateDefinition']>
type Interactions = ReturnType<typeof interactionsDraft>
export type Destination = [section: WorkSection, id?: string | undefined, field?: string | undefined]
export type StateRow = {
  id: string
  key: string
  label: string
  scope: keyof typeof scopes
  source: string
  type: string
  initial: string
  read?: Definition['read']
  target: Destination
  query?: { kind: 'world' | 'character' | 'local'; id: string; activity?: string }
  component?: ComponentDeclaration
}
export type ComponentTarget = { id: string; name?: string; matchesTemplate?: boolean }
export type ComponentDeclaration = {
  moduleId: string
  moduleVersion: string
  sourceId: string
  scope: 'entity' | 'location'
  alwaysKnown: boolean
  playerTruth: boolean
  entityIds?: ComponentTarget[]
  locationIds?: ComponentTarget[]
  templateIds?: { id: string; items: (ComponentTarget & { includedByEntityIds?: boolean })[] }[]
}
type GameplayModule = NonNullable<ProjectCapabilities['gameplayModules']>[number]
const areas = { shared: '共享', private: '个人', internal: '内部' }
const typeNames: Record<string, string> = { boolean: '布尔', number: '数值', string: '文本', object: '对象' }
const audiences = { known: '始终已知', revealed: '单独告知', participants: '参与者', self: '本人', internal: '内部' }
export function stateDescription(row: StateRow) {
  if (row.component)
    return [
      typeNames[row.type] ?? row.type,
      `目标可见时开局已知：${row.component.alwaysKnown ? '是' : '否'}`,
      '运行时实际值请在世界帧中核对',
    ].join(' · ')
  const read = row.read
  if (!read) return row.initial
  return [
    typeNames[row.type] ?? row.type,
    row.initial,
    audiences[read.audience],
    read.locations?.length && '限 ' + read.locations.length + ' 处',
    read.playerTruth && '玩家前端可读真值',
  ]
    .filter(Boolean)
    .join(' · ')
}
const literal = (value: unknown) => '初值 ' + JSON.stringify(value)
type StateProject = {
  rules: Pick<EditorProject['rules'], 'variables'>
  graphs: Pick<EditorProject['graphs'][number], 'key' | 'title' | 'variables'>[]
}
export function collectStates(
  project?: StateProject,
  interactions?: Pick<Interactions, 'mode' | 'draft'>,
  entries: readonly Capability[] = [],
  gameplayModules: readonly GameplayModule[] = [],
  records: readonly WorldRecord[] = [],
) {
  const rows = new Map<string, StateRow>()
  for (const v of project?.rules.variables ?? []) {
    const id = 'world.' + v.key
    rows.set(id, {
      id,
      key: v.key,
      label: v.label,
      type: v.type,
      initial: v.editable ? literal(v.initial) : '由脚本初始化',
      scope: v.editable ? 'world' : 'plugin',
      source: v.editable ? '世界规则' : '脚本声明',
      read: {
        audience: v.readable ? 'known' : 'revealed',
        ...(v.locations ? { locations: v.locations } : {}),
        ...(v.playerTruth ? { playerTruth: true } : {}),
      },
      target: ['rules', v.key, 'variable'],
      query: { kind: 'world', id: v.key },
    })
  }
  if (interactions?.mode === 'managed')
    for (const v of interactions.draft.variables ?? []) {
      const kind = v.owner ?? 'world'
      const id = kind + '.' + v.key
      rows.set(id, {
        id,
        key: v.key,
        label: v.label,
        type: v.type,
        initial: literal(v.initial),
        scope: v.owner ? 'character' : 'interaction',
        source: '日常交互',
        read: { audience: v.owner ? 'self' : 'known' },
        target: ['interactions', v.key, 'variables'],
        query: { kind, id: v.key },
      })
    }
  for (const g of project?.graphs ?? [])
    for (const v of g.variables ?? []) {
      const id = ['activity', g.key, v.scope, v.key].join('.')
      rows.set(id, {
        id,
        key: v.key,
        label: v.label,
        type: v.type,
        initial: literal(v.initial),
        scope: 'local',
        source: g.title + ' · ' + areas[v.scope],
        read: { audience: v.scope === 'shared' ? 'participants' : v.scope === 'private' ? 'self' : 'internal' },
        target: ['activity', g.key, 'local/' + v.key],
        query: { kind: 'local', id: v.key, activity: g.key },
      })
    }
  // 同一声明可能同时出现在表单和工程能力里。草稿保留实际初值，脚本占位值不可当成初值。
  for (const entry of entries) {
    const definitions = entry.stateDefinition ? [entry.stateDefinition] : (entry.stateDefinitions ?? [])
    for (const d of definitions) {
      const { ref, id } = d
      const existing = rows.get(id)
      const plugin = entry.source.kind === 'official' || entry.source.kind === 'plugin'
      if (existing && existing.scope !== 'plugin' && !plugin) continue
      const status = ref.scope === 'world' || ref.scope === 'character'
      const target: Destination = plugin
        ? ['plugins', entry.source.id]
        : entry.route === 'scripts'
          ? ['scripts', 'status/status']
          : entry.route === 'rules'
            ? ['rules', ref.key, 'variable']
            : entry.route === 'interactions'
              ? ['interactions', ref.key, 'variables']
              : entry.source.id === 'scripts/gameplay'
                ? ['plugins', 'scripts/gameplay']
                : (existing?.target ?? ['capabilities'])
      rows.set(id, {
        id,
        key: ref.key,
        scope: 'plugin',
        source: entry.source.id,
        label: d.label,
        type: d.type,
        read: d.read,
        initial:
          d.initial.kind === 'literal'
            ? literal(d.initial.value)
            : d.initial.kind === 'absent'
              ? '无初值'
              : '由初始化器提供',
        target,
        ...(status ? { query: { kind: ref.scope, id: ref.key } } : {}),
      })
    }
  }
  const items = records.filter((record): record is WorldRecord & { kind: 'item' } => record.kind === 'item')
  const locations = new Map(
    records
      .filter((record): record is WorldRecord & { kind: 'location' } => record.kind === 'location')
      .map(record => [record.id, record.name]),
  )
  for (const module of gameplayModules)
    for (const component of module.components) {
      const entityIds = component.entityIds?.map(id => {
        const item = items.find(record => record.id === id)
        return {
          id,
          ...(item ? { name: item.name } : {}),
          ...(component.templateIds === undefined || !item
            ? {}
            : { matchesTemplate: component.templateIds.includes(String(item.values.templateId ?? '')) }),
        }
      })
      const locationIds = component.locationIds?.map(id => {
        const name = locations.get(id)
        return { id, ...(name ? { name } : {}) }
      })
      const templateIds = component.templateIds?.map(id => ({
        id,
        items: items
          .filter(record => record.values.templateId === id)
          .map(({ id: itemId, name }) => ({
            id: itemId,
            name,
            ...(component.entityIds === undefined ? {} : { includedByEntityIds: component.entityIds.includes(itemId) }),
          })),
      }))
      const source = `Gameplay ${module.id} · ${module.sourceId}`
      rows.set(`component.${component.scope}.${module.id}.${component.key}`, {
        id: `component.${component.scope}.${module.id}.${component.key}`,
        key: component.key,
        label: component.label,
        scope: component.scope,
        source,
        type: component.type,
        initial: '运行时组件值',
        target: ['plugins', module.sourceId],
        component: {
          moduleId: module.id,
          moduleVersion: module.version,
          sourceId: module.sourceId,
          scope: component.scope,
          alwaysKnown: component.alwaysKnown,
          playerTruth: component.playerTruth,
          ...(entityIds === undefined ? {} : { entityIds }),
          ...(locationIds === undefined ? {} : { locationIds }),
          ...(templateIds === undefined ? {} : { templateIds }),
        },
      })
    }
  return [...rows.values()]
}

export function filterStates(rows: StateRow[], scope: keyof typeof scopes | '', search: string) {
  const q = search.trim().toLowerCase()
  return rows.filter(
    r =>
      (!scope || scope === r.scope) &&
      [
        r.label,
        r.id,
        r.source,
        scopes[r.scope],
        ...(r.component?.entityIds ?? []).flatMap(target => [target.id, target.name]),
        ...(r.component?.locationIds ?? []).flatMap(target => [target.id, target.name]),
        ...(r.component?.templateIds ?? []).flatMap(template => [
          template.id,
          ...template.items.flatMap(item => [item.id, item.name]),
        ]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q),
  )
}

export async function readStates(signal: AbortSignal, records: readonly WorldRecord[] = []) {
  const warnings: string[] = []
  async function read<T>(operation: string, label: string, data: Record<string, unknown> = {}) {
    try {
      return await editorRequest<T>(operation, data, undefined, signal)
    } catch (e) {
      if (signal.aborted) throw e
      warnings.push(label + '读取失败 · ' + (e as Error).message)
    }
  }
  const [project, interactions, capabilities] = await Promise.all([
    read<EditorProject>('open', '世界规则与活动'),
    read<Interactions>('interactions-draft', '日常交互'),
    read<ProjectCapabilities>('capabilities', '插件声明', { includeGameplayDeclarations: true }),
  ])
  if (capabilities) warnings.push(...capabilities.warnings)
  return {
    rows: collectStates(project, interactions, capabilities?.entries, capabilities?.gameplayModules, records),
    warnings,
  }
}

type Use = StateReferenceReport['references'][number]
export function referenceTarget(r: Use): Destination | undefined {
  switch (r.section) {
    case 'knowledge':
      return ['knowledge', r.id]
    case 'reflection':
      return ['reflection', r.choice ?? r.id]
    case 'interaction':
    case 'travelLock':
      return ['interactions', r.id, (r.section === 'interaction' ? 'interactions' : 'travelLocks') + '/' + r.field]
    case 'autonomy':
    case 'tables':
      return [r.section, r.id, r.field]
    case 'pacing':
      return ['rules', r.field === 'stagnation.progress' ? undefined : r.id, 'tempo']
    case 'grant':
      return ['rules', r.choice, 'grant']
    case 'event':
      return ['rules', r.id, 'event']
  }
}
