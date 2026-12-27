import { existsSync } from 'node:fs'
import type { ContentGameplay, StatusModuleHooks } from '@perspectra/sdk'
import {
  ACTIVITY_MANAGEMENT_OPERATIONS,
  MESSAGE_DEFINITION_ID,
  activityOperationId,
  statusOperationId,
  type StatusDefinition,
} from '@perspectra/sdk/contracts'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { authoringPlugins, loadAuthoringContent } from '../authoring-installation.ts'
import { projectRegistry, type AuthoringRegistry, type CapabilitySource } from '../authoring-registry.ts'
import { MissingCapabilityError } from '../host-capabilities.ts'
import { gameplayOperationList, officialPackPlugins, statusAuthorFields } from '../official-pack-metadata.ts'
import { resolvePackPlugins } from '../pack-validation.ts'
import { readActivityMenus, type ActivityMenu } from '../runtime/activity-page-catalog.ts'
import { activityScriptPath } from '../runtime/activity-source.ts'
import type { PackContent } from '../runtime/pack-content.ts'
import { PackModules } from '../runtime/pack-modules.ts'
import { loadStatusSource } from '../runtime/status-source.ts'
import { graphPhases, graphPorts } from './activity-graph.ts'
import { addDraftTableMenus } from './encounter-tables.ts'
import {
  compileInteractionsScript,
  gameplayFile,
  interactionsFile,
  interactionSource,
  type InteractionsDraft,
} from './interaction-compiler.ts'
import { draftFolder, packPath, readProject, type EditorProject } from './project.ts'

interface Context {
  root: string
  pack: CompiledWorldPackV5
  content: PackContent | undefined
  registry: AuthoringRegistry
  draft: CapabilitySource
  gameplay: { definition: ContentGameplay; source: CapabilitySource }[]
}

function registerStatuses({ root, pack, content, registry, gameplay }: Context) {
  let modules: PackModules | undefined,
    warning = ''
  try {
    modules = PackModules.load(root, pack, undefined, content?.statusModules)
  } catch (e) {
    if (!(e instanceof MissingCapabilityError)) throw e
    warning = '部分模块操作需要宿主能力：' + e.capability
  }
  const fields = statusAuthorFields(loadStatusSource(root, pack, modules?.sources))
  const base: CapabilitySource = { kind: 'script', id: 'scripts/status.js', version: pack.packVersion }
  const states = new Map<string, CapabilitySource>(),
    actions = new Map<string, CapabilitySource>()
  for (const { id, definition } of fields.moduleDefinitions) {
    const generator = content?.statusModules.find(m => m.declaration.id === id)?.generator
    const source = generator ? registry.pluginSource(generator) : { ...base, id: 'plugins.json#' + id }
    const module = definition as unknown as StatusModuleHooks['definition']
    for (const state of module.statuses) states.set(String(state.key), source)
    for (const action of module.actions) actions.set(id + '-' + String(action.id), source)
  }
  // A native module can expose its state twice. Only the status API supplies notice sources.
  const statuses: StatusDefinition[] = []
  function add(state: StatusDefinition, source: CapabilitySource) {
    const entry = registry.add({ kind: 'state', key: state.key, title: state.label, owner: state.owner, source })
    statuses.push({ ...state, key: entry.key, label: entry.title })
  }
  for (const state of fields.statuses) add(state, states.get(state.key) ?? base)
  for (const { definition, source } of gameplay)
    for (const state of definition.states ?? []) if (states.get(state.key)?.id !== source.id) add(state, source)
  const operations = fields.operations.map(op => {
    const entry = registry.add({
      kind: 'operation',
      operationKind: 'status',
      key: statusOperationId(op.id),
      title: op.label,
      source: actions.get(op.id) ?? base,
    })
    return { ...op, id: entry.key.slice('status:'.length), label: entry.title }
  })
  return { statuses, operations, warning }
}

function registerActivities({ root, pack, registry, content, gameplay, draft }: Context, project: EditorProject) {
  const menus = readActivityMenus(root, pack, content)
  const sources = new Map<string, CapabilitySource>()
  for (const { key, generator } of content?.activities ?? []) sources.set(key, registry.pluginSource(generator))
  for (const { definition, source } of gameplay)
    for (const activity of definition.activities ?? []) sources.set(activity.key, source)
  const locations = project.locations.map(l => l.id)
  const original = new Map(menus)
  addDraftTableMenus(root, menus, locations)
  for (const [key, menu] of menus) {
    if (menu !== original.get(key)) sources.set(key, draft)
    else if (!sources.has(key)) {
      const id = activityScriptPath(key)
      sources.set(
        key,
        key.startsWith('table-') && !pack.assets.some(asset => asset.path === id)
          ? registry.pluginSource('official-dice')
          : { kind: 'script', id, version: pack.packVersion },
      )
    }
  }
  for (const g of project.graphs) {
    if (existsSync(packPath(root, draftFolder + '/' + g.key + '.json'))) sources.set(g.key, draft)
    // readProject also recovers editable graphs from disabled generated scripts.
    else if (!pack.plugins?.['pack-scripts'] || !menus.has(g.key)) continue
    menus.set(g.key, {
      title: g.title,
      destinations: locations,
      phases: graphPhases(g),
      operations: graphPorts(g).map(c => ({ id: activityOperationId(c.id), label: c.label })),
    })
  }
  for (const [key, menu] of menus) {
    const source = sources.get(key)!
    const activity = registry.add({ kind: 'activity', key, title: menu.title, source })
    // A live table's admission key is generated anew on every load. Never offer it as a saved authoring choice.
    const ephemeral =
      source.kind === 'official'
        ? officialPackPlugins.find(plugin => plugin.id === source.id)?.instanceOperationPrefix
        : undefined
    menu.operations = menu.operations
      .filter(op => !ephemeral || !op.id.startsWith(ephemeral))
      .map(op => {
        if (!op.id.startsWith('activity:')) return op
        const entry = registry.add({
          kind: 'operation',
          operationKind: 'activity',
          key: op.id,
          title: op.label,
          source,
          activity: activity.key,
        })
        return { id: entry.key, label: entry.title }
      })
  }
  return menus
}

export function activityChoices(menus: ReadonlyMap<string, ActivityMenu>) {
  return [...menus].map(([id, menu]) => ({
    id,
    name: menu.title,
    operations: menu.operations
      .filter(op => op.id.startsWith('activity:') && !ACTIVITY_MANAGEMENT_OPERATIONS.has(op.id.slice(9)))
      .map(op => ({ id: op.id.slice(9), name: op.label })),
  }))
}

function registerInteractions({ pack, registry, gameplay }: Context) {
  const packSource: CapabilitySource = { kind: 'pack', id: pack.packId, version: pack.packVersion }
  for (const { ref } of pack.interactions.definitions)
    registry.add({
      kind: 'operation',
      operationKind: 'interaction',
      key: ref.id,
      title: ref.id,
      source: packSource,
      version: String(ref.version),
    })
  const parameters = gameplay.flatMap(({ definition, source }) =>
    definition.operations
      .filter(op => !op.activity)
      .map(op => {
        const existing = registry.get('operation', op.id)
        const entry =
          existing?.operationKind === 'status' && existing.source.id === source.id
            ? existing
            : registry.add({
                kind: 'operation',
                operationKind: 'interaction',
                key: op.id,
                title: op.ui?.label ?? op.id,
                source,
              })
        return { id: entry.key, label: entry.title, schema: op.argumentSchema }
      }),
  )
  if (pack.plugins?.['official-communication'] && !registry.get('operation', MESSAGE_DEFINITION_ID))
    registry.add({
      kind: 'operation',
      operationKind: 'interaction',
      key: MESSAGE_DEFINITION_ID,
      title: '发送消息',
      source: registry.pluginSource('official-communication'),
    })
  return parameters
}

function registerDrafts({ registry, draft }: Context, project: EditorProject, plan?: InteractionsDraft) {
  // Derive argument schemas from the same generator as export, including required recipients.
  const parameters = plan
    ? gameplayOperationList(compileInteractionsScript(plan), gameplayFile).map(op => {
        const entry = registry.add({
          kind: 'operation',
          operationKind: 'interaction',
          key: op.id,
          title: op.label,
          source: draft,
        })
        return { id: entry.key, label: entry.title, schema: op.parameters }
      })
    : []
  for (const v of [...project.rules.variables, ...(plan?.variables ?? [])])
    if (!registry.get('state', v.key))
      registry.add({ kind: 'state', key: v.key, title: v.label, owner: 'public', source: draft })
  return parameters
}

// Keep unrelated drafts out of repair forms. All projections use one authorized selection and one set of generators.
export async function capabilityContent(
  root: string,
  options: {
    project?: EditorProject
    scope?: 'activities' | 'status' | 'knowledge'
    repairAutonomy?: boolean
  } = {},
) {
  const pack = await compileWorldPackSource(root, [])
  const selection = await resolvePackPlugins(pack, authoringPlugins())
  const content = await loadAuthoringContent(root, pack, { selection, repairAutonomy: options.repairAutonomy ?? false })
  try {
    const registry = projectRegistry(pack, selection, content?.scriptDefinitions.values().next().value)
    // An explicit managed draft replaces the generated script at export. A handwritten script
    // is never replaced. Narrow repair forms must not parse unrelated or broken interaction files.
    const includeDrafts = !options.scope && !options.repairAutonomy
    const interactions =
      includeDrafts && existsSync(packPath(root, interactionsFile)) ? interactionSource(root) : undefined
    const plan = interactions?.mode === 'managed' ? interactions.draft : undefined
    const context: Context = {
      root,
      pack,
      registry,
      content,
      draft: { kind: 'draft', id: pack.packId, version: pack.packVersion },
      gameplay:
        content?.gameplay
          .filter(definition => !(plan && content.scriptDefinitions.has(definition)))
          .map(definition => ({
            definition,
            source: registry.pluginSource(
              content.scriptDefinitions.has(definition)
                ? 'scripts/gameplay'
                : content.gameplayGenerators.get(definition)!,
            ),
          })) ?? [],
    }
    const project = options.scope === 'status' ? undefined : (options.project ?? readProject(root))
    const status =
      options.scope === 'activities' ? { operations: [], statuses: [], warning: '' } : registerStatuses(context)
    const menus = project ? registerActivities(context, project) : new Map<string, ActivityMenu>()
    const interactionParameters = options.scope ? [] : registerInteractions(context)
    if (project && includeDrafts) interactionParameters.push(...registerDrafts(context, project, plan))
    const warnings = [...selection.notices, ...(status.warning ? [status.warning] : [])]
    if (interactions?.mode === 'handwritten') warnings.push('日常交互草稿与手写脚本冲突，目录保留手写脚本的声明。')
    return { pack, selection, registry, warnings, status, menus, interactionParameters }
  } finally {
    content?.close()
  }
}
