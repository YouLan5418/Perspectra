import { existsSync, readdirSync, readFileSync } from 'node:fs'
import type { AuthoringRegistry } from '../authoring-registry.ts'
import { capabilityContent } from './capability-content.ts'
import { isJsonObject, stateId, type AutonomousRole, type StateReference } from '@perspectra/sdk/contracts'
import type { WorldValueCheck } from './world-values.ts'
import { variableKey, type WorldVariable } from '@perspectra/world-pack/editor-fields'
import { managedStatusDeclaration, validateStatusTriggers } from '../gameplay/status-trigger.ts'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import { activityScriptPath } from '../runtime/activity-source.ts'
import { parseGraph } from './activity-graph.ts'
import { activityReferences } from './activity-references.ts'
import { encounterTables, tableReferences } from './encounter-tables.ts'
import {
  gameplayFile,
  interactionModuleId,
  interactionsFile,
  interactionSource,
  interactionStateUses,
  assertDistinctStateOwners,
  validateInteractionReference,
  type InteractionsDraft,
} from './interaction-compiler.ts'
import { knowledgeReferences } from './knowledge.ts'
import { draftFolder, manifest, packPath, readProject, type EditorProject } from './project.ts'
import {
  handwrittenRuleScripts,
  managedPacingSettings,
  paceFile,
  ruleEdits,
  rulesFile,
  ruleSources,
} from './rule-source.ts'
import type { LensScenario } from '../simulation/scenario.ts'
import type { CaseStep, CaseV1 } from '@perspectra/sdk/debug'

export function ruleReferences(project: EditorProject, kind: unknown, id: unknown, activity?: unknown) {
  const found: {
    section: 'activity' | 'event' | 'pacing'
    id: string
    choice?: string
    field: string
    label: string
  }[] = []
  if (kind === 'local' || kind === 'world') {
    const graphs = kind === 'local' ? project.graphs.filter(g => g.key === activity) : project.graphs
    for (const ref of activityReferences(project, graphs)) {
      if (ref.kind !== kind || ref.id !== id) continue
      found.push({
        section: 'activity',
        id: ref.activity,
        choice: ref.choice,
        field: ref.field,
        label: [ref.source, ref.fieldLabel].join(' › '),
      })
    }
    if (kind === 'world')
      for (const e of project.rules.events) {
        const clock = (e.when as { crossesPackTime?: { dayKey: string; slotKey: string } } | undefined)?.crossesPackTime
        if (e.set.key === id) found.push({ section: 'event', id: e.id, field: 'set', label: e.id + ' › 写入状态' })
        if (clock && (clock.dayKey === id || clock.slotKey === id))
          found.push({ section: 'event', id: e.id, field: 'when', label: e.id + ' › 日历条件' })
      }
  } else if (kind === 'event') {
    if (project.rules.pacing.some(p => p.id === id))
      found.push({ section: 'pacing', id: String(id), field: 'id', label: '节奏配置 › ' + id })
  } else throw new TypeError('未知引用类型')
  return found
}

type Use = {
  section:
    | 'activity'
    | 'event'
    | 'grant'
    | 'pacing'
    | 'interaction'
    | 'module'
    | 'travelLock'
    | 'autonomy'
    | 'knowledge'
    | 'tables'
    | 'reflection'
    | 'test'
  id: string
  choice?: string
  field: string
  label: string
  source: string
  path: string
  access: 'read' | 'propose' | 'trigger'
}

function readJson(root: string, file: string) {
  return JSON.parse(readFileSync(packPath(root, file), 'utf8').replace(/^\uFEFF/, ''))
}

// Read configured roles directly. A draft under repair may not yet pass full pack admission.
export function autonomyRoles(root: string) {
  const plugin = manifest(root).plugins?.['official-autonomy']
  const source = plugin?.config ?? officialPackPlugins.find(p => p.id === 'official-autonomy')!.configFile!
  const roles: Pick<AutonomousRole, 'characterId' | 'triggers'>[] =
    plugin && existsSync(packPath(root, source)) ? (readJson(root, source)?.characters ?? []) : []
  return { source, roles }
}
export function validateAutonomyStateReferences(root: string, variables: readonly WorldVariable[]) {
  const { roles } = autonomyRoles(root)
  // Plugin states are resolved when the Host mounts all selected providers.
  validateStatusTriggers(roles, variables.map(managedStatusDeclaration), { allowUnknown: true })
}

interface ChangedWorldValue {
  definition: WorldVariable
  check: WorldValueCheck
}
function interactionReferences(
  root: string,
  draft: InteractionsDraft | undefined,
  key: string,
  change?: ChangedWorldValue,
  scope: StateReference['scope'] = 'world',
) {
  const rows: Use[] = []
  if (!draft) return rows
  const source = existsSync(packPath(root, interactionsFile)) ? interactionsFile : gameplayFile
  for (const use of interactionStateUses(draft)) {
    if (use.key !== key || use.scope !== scope) continue
    const { section, id, field, path, access, value } = use
    if (change) {
      try {
        validateInteractionReference(change.definition, key, value, access, change.check)
      } catch (error) {
        throw new TypeError([source, id, path, (error as Error).message].join(' › '), { cause: error })
      }
    }
    rows.push({
      section,
      id,
      field,
      path,
      source,
      access,
      label: [section === 'interaction' ? '日常交互' : '通行锁', id, access === 'read' ? '出现条件' : '结果赋值'].join(
        ' › ',
      ),
    })
  }
  return rows
}

// Only structured status triggers are references. Legacy beat names may coincide with a state key.
export function supplementalUses(
  root: string,
  key: string,
  change?: ChangedWorldValue | ((value: unknown, path: string) => void),
  scope: StateReference['scope'] | 'activity' = 'world',
  includeKeyOnly = true,
  activity?: string,
) {
  const uses: Use[] = []
  function add(
    section: 'test' | 'reflection',
    source: string,
    id: string,
    path: string,
    label: string,
    value: unknown,
  ) {
    if (change && value !== undefined) {
      const location = [source, section === 'reflection' ? '反思' : '测试', path, key].join(' › ')
      if (typeof change === 'function') change(value, location)
      else change.check(change.definition, value, location)
    }
    uses.push({
      section,
      source,
      id,
      path,
      field: path,
      label,
      access: section === 'test' ? 'read' : 'trigger',
      ...(section === 'reflection' ? { choice: path.split('/')[1]! } : {}),
    })
  }
  const file = 'cognition-reflection.json'
  if (includeKeyOnly && manifest(root).assetFiles.includes(file)) {
    const triggers = readJson(root, file)?.triggers
    if (Array.isArray(triggers))
      for (const [index, rule] of triggers.entries())
        if (rule?.kind === 'status' && rule.key === key)
          add('reflection', file, 'reflection', 'triggers/' + index + '/key', '认知反思 › 状态触发', rule.to)
  }
  const dir = packPath(root, 'creator-tests')
  if (existsSync(dir))
    for (const filename of readdirSync(dir)
      .filter(n => n.endsWith('.json'))
      .sort()) {
      const source = 'creator-tests/' + filename
      const test: Pick<LensScenario, 'start' | 'title'> & Pick<CaseV1, 'steps' | 'branches'> = readJson(root, source)
      const initial = test.start?.status
      if (scope === 'world' && initial?.public && Object.hasOwn(initial.public, key))
        add('test', source, filename, 'start/status/public/' + key, test.title + ' › 起始状态', initial.public[key])
      if (scope === 'character')
        for (const [actor, values] of Object.entries(initial?.characters ?? {})) {
          if (Object.hasOwn(values, key))
            add(
              'test',
              source,
              filename,
              'start/status/characters/' + actor + '/' + key,
              test.title + ' › 角色起始状态',
              values[key],
            )
        }
      // Legacy cases use expect.status. Versioned tests can add stable scope/holder
      // selectors in either the shared route or a branch. A trace is never a source.
      const inspect = (steps: CaseStep[], base: string) => {
        for (const [i, step] of steps.entries()) {
          const prefix = base + 'steps/' + i + '/expect/'
          for (const [j, assertion] of (step.expect?.evidence ?? []).entries()) {
            if (assertion.kind !== 'state' || assertion.ref?.scope !== scope || assertion.ref.key !== key) continue
            if (assertion.ref.scope === 'activity' && assertion.ref.activity !== activity) continue
            add(
              'test',
              source,
              filename,
              prefix + 'evidence/' + j + '/ref/key',
              test.title + ' › ' + step.id + ' › 状态断言',
              assertion.equals,
            )
          }
          if (scope === 'activity') continue
          for (const [name, expected] of Object.entries(step.expect?.status ?? {})) {
            const dot = name.indexOf('.')
            const matches =
              scope === 'character'
                ? name.startsWith('character:') && dot > 0 && name.slice(dot + 1) === key
                : name === key
            if (matches) add('test', source, filename, prefix + 'status/' + name, test.title + ' › 状态断言', expected)
          }
        }
      }
      inspect(test.steps ?? [], '')
      for (const [b, branch] of (test.branches ?? []).entries()) inspect(branch.steps ?? [], 'branches/' + b + '/')
    }
  return uses
}

export function checkStateChange(root: string, definition: WorldVariable, check: WorldValueCheck) {
  const { activeDraft: draft } = interactionSource(root)
  if (draft) assertDistinctStateOwners(draft, new Set([definition.key]))
  check(definition, definition.initial, 'world.' + definition.key + ' › 初值')
  interactionReferences(root, draft, definition.key, { definition, check })
  validateAutonomyStateReferences(root, [definition])
  supplementalUses(root, definition.key, { definition, check })
}

function graphPath(graph: EditorProject['graphs'][number], choice: string, field: string) {
  if (field.startsWith('privateInitial/')) return field
  const condition = field
    .replace(/^autoStart/, 'autoStart/condition')
    .replace(/^(autoStart\/condition|canStart|condition)\//, '$1/conditions/')
  if (field.startsWith('autoStart') || field.startsWith('canStart')) return condition + '/ref'
  const member = field.startsWith('reveals/') ? field : (field === 'ruling' ? 'ruling/target' : condition) + '/ref'
  if (graph.graphVersion !== 2) return 'choices/' + graph.choices.findIndex(c => c.id === choice) + '/' + member
  if (field.startsWith('condition')) {
    const index = graph.nodes.findIndex(n => n.kind === 'stage' && n.ports.some(p => p.id === choice))
    const stage = graph.nodes[index]
    if (stage?.kind !== 'stage') throw new TypeError('找不到活动选项：' + choice)
    return 'nodes/' + index + '/ports/' + stage.ports.findIndex(p => p.id === choice) + '/' + member
  }
  return 'nodes/' + graph.nodes.findIndex(n => n.id === choice) + '/' + member
}

// The catalog supplies module-declared imports. Do not infer uses from script source text.
// Generated interactions have finer-grained paths in their effective draft, so skip their module mirror.
function moduleReferences(
  root: string,
  registry: AuthoringRegistry | undefined,
  ref: StateReference['scope'],
  key: string,
  managed: boolean,
) {
  const uses: Use[] = []
  for (const entry of registry?.list('plugin') ?? []) {
    const script = entry.key === 'scripts/gameplay'
    if (script && managed) continue
    for (const use of entry.stateReferences ?? []) {
      if (use.scope !== ref || use.key !== key) continue
      const source = script ? (manifest(root).scripts?.gameplay?.entry ?? gameplayFile) : entry.id
      const path = script ? 'stateReferences' : use.moduleId + '/stateReferences'
      for (const access of ['read', 'propose'] as const) {
        if (use.access !== access && use.access !== 'read-write') continue
        uses.push({
          section: 'module',
          id: use.moduleId,
          source,
          path,
          field: 'stateReferences/' + access,
          access,
          label: use.moduleId + ' › ' + (access === 'read' ? '声明读取' : '声明变更提案'),
        })
      }
    }
  }
  return uses
}

type Review = { source: string; reason: string; path?: string; documentId?: string }
export type StateReferenceReport = Awaited<ReturnType<typeof stateReferences>>

/** Component declarations constrain targets. They do not enumerate script reads or current component values. */
export async function componentReferences(root: string, body: Record<string, unknown>) {
  const { kind, id } = body
  if (typeof id !== 'string' || !id || (kind !== 'entity' && kind !== 'location') || body.action !== undefined)
    throw new TypeError('请指定组件作用域与键，组件引用仅支持查询')
  const { pack, gameplayModules } = await capabilityContent(root)
  const matches = gameplayModules.flatMap(module =>
    module.components.filter(c => c.scope === kind && c.key === id).map(component => ({ module, component })),
  )
  if (!matches.length) throw new TypeError('当前工程未声明这项组件：' + id)
  const references = matches.map(({ module, component }) => {
    const targets =
      kind === 'location'
        ? pack.content.locations
            .filter(r => component.locationIds === undefined || component.locationIds.includes(r.locationId))
            .map(r => ({ id: r.locationId, name: r.name }))
        : pack.content.entities
            .filter(
              r =>
                (component.entityIds === undefined || component.entityIds.includes(r.entityId)) &&
                (component.templateIds === undefined ||
                  (typeof r.templateId === 'string' && component.templateIds.includes(r.templateId))),
            )
            .map(r => ({
              id: r.entityId,
              name: r.name ?? r.entityId,
              ...(r.templateId && { templateId: r.templateId }),
            }))
    return { moduleId: module.id, sourceId: module.sourceId, component, targets }
  })
  return { kind, id, staticOnly: true, references }
}

// Load the mounted declaration set only once per authoring query. Broken projects must still
// show references in the draft. Mark the missing analysis explicitly instead of declaring no uses.
async function selectedStatuses(root: string, review: Review[]) {
  try {
    const { registry } = await capabilityContent(root, { scope: 'status' })
    return registry
  } catch (error) {
    review.push({
      source: 'worldpack.source.json',
      reason: '无法解析已选状态模块，请核对声明和依赖。' + (error instanceof Error ? error.message : ''),
    })
    return undefined
  }
}

// Only rule out disjoint property paths. Unknown JSON Schema operators can still depend
// on the selected state, but never turn them into a concrete reference or a hard block.
function mayInspect(schema: unknown, [field, ...rest]: string[]): boolean {
  if (!field) return true
  if (!isJsonObject(schema)) return false
  for (const [keyword, value] of Object.entries(schema)) {
    if (keyword === 'properties' && isJsonObject(value)) {
      if (Object.hasOwn(value, field) && mayInspect(value[field], rest)) return true
    } else if (keyword === 'required' && Array.isArray(value)) {
      if (!rest.length && value.includes(field)) return true
    } else if (['allOf', 'anyOf', 'oneOf'].includes(keyword) && Array.isArray(value)) {
      if (value.some(part => mayInspect(part, [field, ...rest]))) return true
    } else if (!['type', 'title', 'description', '$comment'].includes(keyword)) return true
  }
  return false
}

// Each path is relative to the effective structured document (the embedded draft for generated scripts).
export async function stateReferences(root: string, body: Record<string, unknown>) {
  const { kind, id, activity, action } = body
  if (
    (kind !== 'world' && kind !== 'character' && kind !== 'local') ||
    typeof id !== 'string' ||
    !id ||
    (kind === 'local' && typeof activity !== 'string')
  )
    throw new TypeError('请选择世界变量、角色状态或指定活动与局部变量')
  if (action !== undefined && action !== 'delete' && action !== 'rename') throw new TypeError('未知状态影响检查')
  const project = readProject(root),
    edits = ruleEdits(root),
    rules = ruleSources(root, edits)
  if (body.graph !== undefined) {
    if (kind !== 'local') throw new TypeError('活动草稿只可用于查询该活动的局部状态')
    const graph = parseGraph(body.graph)
    if (graph.key !== activity) throw new TypeError('草稿与查询的活动不同')
    project.graphs = [...project.graphs.filter(g => g.key !== activity), graph]
  }
  const localGraph = kind === 'local' ? project.graphs.find(g => g.key === activity) : undefined
  const variable = localGraph?.variables?.find(v => v.key === id)
  const review: Review[] = []
  const registry = kind === 'local' ? undefined : await selectedStatuses(root, review)
  const interactions = kind !== 'local' ? interactionSource(root) : undefined
  // The status-only registry sees published scripts. Managed variables below already come from
  // the effective draft (or its embedded fallback), including keys removed since publication.
  function selectedState(key: string) {
    const entry = registry?.get('state', key)
    if (
      interactions?.mode === 'managed' &&
      interactions.generated &&
      entry?.stateDefinition?.owner === interactionModuleId
    )
      return undefined
    return entry
  }
  const provider = selectedState(id)
  const own = interactions?.activeDraft?.variables ?? []
  const world = [...project.rules.variables, ...own.filter(v => !v.owner)]
  const managed = own.find(v => v.key === id)
  const scope =
    provider?.stateDefinition?.ref.scope ?? managed?.owner ?? (world.some(v => v.key === id) ? 'world' : undefined)
  const catalogMatch = scope === kind
  const includeKeyOnly = scope === undefined || catalogMatch
  // A stale public draft cannot replace an installed definition, even for an impact check.
  const defined = kind === 'local' ? !!variable : catalogMatch
  const canonical =
    kind !== 'local'
      ? stateId({ scope: kind, key: id })
      : variable && localGraph
        ? stateId({ scope: 'activity', key: id, activity: localGraph.key, area: variable.scope })
        : null
  const references: Use[] = []
  const unresolved = new Set<string>()
  for (const row of kind === 'character' ? [] : ruleReferences(project, kind, id, activity)) {
    if (row.section === 'activity') {
      const graph = project.graphs.find(g => g.key === row.id)!
      const draft = draftFolder + '/' + row.id + '.json'
      const source = body.graph !== undefined || existsSync(packPath(root, draft)) ? draft : activityScriptPath(row.id)
      const access = /^(condition|autoStart|canStart|reveals)(?:\/|$)/.test(row.field) ? 'read' : 'propose'
      references.push({ ...row, section: row.section, source, path: graphPath(graph, row.choice!, row.field), access })
    } else if (row.section === 'event') {
      const index = edits.events.findIndex(e => e.id === row.id)
      const source = index >= 0 ? rulesFile : 'world-events.json'
      const collection =
        index >= 0 ? 'events/' + index : 'rules/' + rules.eventBook.rules.findIndex(e => e.id === row.id)
      const clock = project.rules.events.find(e => e.id === row.id)?.when?.crossesPackTime
      const path =
        collection +
        (row.field === 'set' ? '/set/key' : '/when/crossesPackTime/' + (clock?.dayKey === id ? 'dayKey' : 'slotKey'))
      references.push({ ...row, section: row.section, source, path, access: row.field === 'set' ? 'propose' : 'read' })
    }
  }
  if (kind !== 'local' && interactions) {
    references.push(...moduleReferences(root, registry, kind, id, interactions.mode === 'managed'))
    references.push(...supplementalUses(root, id, undefined, kind, includeKeyOnly))
    if (includeKeyOnly) {
      const { source, roles } = autonomyRoles(root)
      for (const [i, role] of roles.entries())
        for (const [j, trigger] of role.triggers.entries())
          if ('statusKey' in trigger && trigger.statusKey === id)
            references.push({
              section: 'autonomy',
              id: role.characterId,
              field: 'triggers/' + j,
              label: role.characterId + ' › 自主触发',
              source,
              path: 'characters/' + i + '/triggers/' + j + '/statusKey',
              access: 'trigger',
            })
    }
    references.push(...interactionReferences(root, interactions.activeDraft, id, undefined, kind))
    if (kind === 'world') {
      const progress = managedPacingSettings(root, edits)?.config.stagnation?.progress
      for (const [i, key] of (progress?.statuses ?? []).entries()) {
        if (key !== id) continue
        references.push({
          section: 'pacing',
          id: key,
          field: 'stagnation.progress',
          label: '全局节奏 › 停滞判断 › 状态进展',
          source: edits.tempo ? rulesFile : paceFile,
          path: (edits.tempo ? 'tempo/config/' : '') + 'stagnation/progress/statuses/' + i,
          access: 'read',
        })
      }
      for (const [i, g] of (rules.eventBook.grants ?? []).entries())
        if (g.effect?.key === id)
          references.push({
            section: 'grant',
            id: g.plugin,
            choice: g.plugin + '/' + g.type,
            field: 'grants/' + i,
            label: g.plugin + ' › 事件授权 ' + g.type,
            source: edits.grants ? rulesFile : 'world-events.json',
            path: 'grants/' + i + '/effect/key',
            access: 'propose',
          })
      const tables = tableReferences(root, kind, id)
      if (tables.length) {
        const { base } = encounterTables(root)
        const source = existsSync(packPath(root, 'creator-tables.json')) ? 'creator-tables.json' : base.file
        for (const row of tables) {
          const i = base.tables.findIndex(t => t.key === row.id)
          const [key, field, index] = row.field.split('/')
          const path =
            'tables/' +
            i +
            '/' +
            (field
              ? 'rows/' +
                base.tables[i]!.rows.findIndex(r => r.key === key) +
                '/' +
                (field === 'condition' ? 'conditions/' + index + '/key' : field)
              : key)
          references.push({ ...row, path, source, access: field === 'rewardKey' ? 'propose' : 'read' })
        }
      }
    }
    if (interactions.mode === 'handwritten') unresolved.add(manifest(root).scripts?.gameplay.entry ?? gameplayFile)
    for (const script of handwrittenRuleScripts(rules)) unresolved.add(script)
  }
  if (kind === 'local' && typeof activity === 'string')
    references.push(...supplementalUses(root, id, undefined, 'activity', false, activity))
  for (const key of project.scripts) if (kind !== 'local' || key === activity) unresolved.add(activityScriptPath(key))
  for (const script of project.adjudications) unresolved.add(script.path)
  const opaque = new Map<string, string>()
  const localPath =
    variable && variable.scope !== 'internal'
      ? ['activity', 'game', variable.scope === 'shared' ? 'public' : 'private', 'variables', id]
      : undefined
  const knowledge = knowledgeReferences(root, kind === 'character' ? 'character-state' : kind, id, activity, {
    includeKeyOnly,
    localPath,
    onUnscoped(documentId) {
      opaque.set(documentId, '知识条件未指定活动，无法确认局部变量归属')
    },
    onOpaque(documentId, when) {
      if (
        kind === 'world'
          ? mayInspect(when, ['public', id]) || (includeKeyOnly && mayInspect(when, ['knownStatus']))
          : kind === 'character'
            ? mayInspect(when, ['self', id]) ||
              mayInspect(when, ['characters']) ||
              (includeKeyOnly && mayInspect(when, ['knownStatus']))
            : localPath && mayInspect(when, localPath)
      )
        opaque.set(documentId, '高级知识条件无法静态解析')
    },
  })
  for (const source of [...unresolved].sort()) review.push({ source, reason: '脚本引用无法静态解析，请人工核对' })
  if (knowledge.length || opaque.size) {
    const file = 'creator-knowledge.json'
    const changes: { row: { documentId: string } }[] = existsSync(packPath(root, file))
      ? readJson(root, file).changes
      : []
    const entries: { documentId: string }[] = existsSync(packPath(root, 'knowledge.json'))
      ? readJson(root, 'knowledge.json').entries
      : []
    function location(documentId: string) {
      const i = changes.findIndex(c => c.row.documentId === documentId)
      return i >= 0
        ? { source: file, path: 'changes/' + i + '/row/delivery/when' }
        : { source: 'knowledge.json', path: 'entries/' + entries.findIndex(c => c.documentId === documentId) + '/when' }
    }
    for (const row of knowledge) references.push({ ...row, ...location(row.id), access: 'read' })
    for (const [documentId, reason] of opaque) {
      const { source, path } = location(documentId)
      review.push({
        source,
        path,
        documentId,
        reason: documentId + ' › ' + path + ' › ' + reason + '，请人工核对',
      })
    }
  }
  const reasons: string[] = []
  const newId = action === 'rename' ? variableKey(body.newId) : undefined
  if (!defined) reasons.push('未声明状态：' + id)
  if (
    newId &&
    (kind === 'local'
      ? localGraph?.variables?.some(v => v.key === newId)
      : world.some(v => v.key === newId) || own.some(v => v.key === newId) || selectedState(newId))
  )
    reasons.push('目标标识已存在：' + newId)
  if (
    (catalogMatch &&
      ((kind === 'character' ? managed?.owner !== 'character' : !world.some(v => v.key === id)) ||
        (provider && provider.stateDefinition?.owner !== 'status'))) ||
    (kind === 'world' && project.rules.variables.some(v => v.key === id && !v.editable))
  )
    reasons.push('状态由源脚本声明，请在定义方处理：' + id)
  if (references.length) reasons.push('仍有 ' + references.length + ' 处结构化引用，需先迁移')
  return {
    stateId: canonical,
    defined,
    references,
    unresolved: review,
    ...(action
      ? {
          impact: {
            action,
            ...(newId ? { newId } : {}),
            blocked: reasons.length > 0,
            reasons,
            requiresReview: review.length > 0,
          },
        }
      : {}),
  }
}
