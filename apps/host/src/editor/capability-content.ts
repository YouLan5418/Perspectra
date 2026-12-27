import { gameplayDeclarations } from '../gameplay-declarations.ts'
import { capabilityId } from '../capability-id.ts'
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
import {
  projectRegistry,
  declarationSignature,
  type AuthoringRegistry,
  type CapabilitySource,
} from '../authoring-registry.ts'
import { registerBuiltins } from '../authoring-builtins.ts'
import { pluginViews } from '../plugin-views.ts'
import { ruleEdits } from './rule-source.ts'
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
  const modules = PackModules.authoringModules(root, pack, content?.statusModules ?? [])
  const missing = []
  for (const { id, version, required } of modules?.requirements ?? []) {
    registry.add({
      kind: 'external',
      key: id,
      title: id,
      source: { kind: 'pack', id: pack.packId, version: pack.packVersion },
      version,
      required,
      description: '工程声明的外部接口，连接与授权由运行宿主核对。',
    })
    if (required) missing.push(id + '@' + version)
  }
  const warning = missing.length ? '部分模块操作需要宿主能力：' + missing.join('、') : ''
  const bindings = new Map<string, string>()
  const fields = statusAuthorFields(loadStatusSource(root, pack, modules?.sources))
  const base: CapabilitySource = { kind: 'script', id: 'scripts/status.js', version: pack.packVersion }
  const states = new Map<string, CapabilitySource>(),
    actions = new Map<string, CapabilitySource>()
  for (const { id, definition } of fields.moduleDefinitions) {
    const generator = content?.statusModules.find(m => m.declaration.id === id)?.generator
    const source = generator ? registry.pluginSource(generator) : { ...base, id: 'plugins.json#' + id }
    registry.add({ kind: 'module', key: id, title: id, source })
    const module = definition as unknown as StatusModuleHooks['definition']
    for (const state of module.statuses) states.set(String(state.key), source)
    for (const action of module.actions) {
      const key = id + '-' + String(action.id)
      actions.set(key, source)
      if (typeof action.capability === 'string') bindings.set(key, action.capability)
    }
  }
  // A native module can expose its state twice. Only the status API supplies notice sources.
  const statuses: StatusDefinition[] = []
  function add(state: StatusDefinition, source: CapabilitySource) {
    const entry = registry.add({
      kind: 'state',
      key: state.key,
      title: state.label,
      owner: state.owner,
      valueType: state.type,
      source,
      ...(state.schema ? { signature: declarationSignature(state.schema) } : {}),
    })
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
      ...(bindings.has(op.id) ? { binding: bindings.get(op.id)! } : {}),
      ...('schema' in op && op.schema ? { signature: declarationSignature(op.schema) } : {}),
    })
    return { ...op, id: entry.key.slice('status:'.length), label: entry.title }
  })
  return {
    statuses,
    operations,
    warning,
    modules: fields.moduleDefinitions.map(row => row.id),
    requirements: modules?.requirements.map(({ id }) => ({ id })) ?? [],
  }
}

function registerActivities({ root, pack, registry, content, gameplay, draft }: Context, project: EditorProject) {
  const signatures = new Map<string, string>()
  const menus = readActivityMenus(root, pack, content, (key, operation) => {
    const { id, schema, requiresTurn, quick } = operation
    signatures.set(
      capabilityId('operation', activityOperationId(id), key),
      declarationSignature({ schema, requiresTurn, quick }),
    )
  })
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
    const activity = registry.add({ kind: 'activity', key, title: menu.title, phases: menu.phases, source })
    // A live table's admission key is generated anew on every load. Never offer it as a saved authoring choice.
    const ephemeral =
      source.kind === 'official'
        ? officialPackPlugins.find(plugin => plugin.id === source.id)?.instanceOperationPrefix
        : undefined
    menu.operations = menu.operations
      .filter(op => !ephemeral || !op.id.startsWith(ephemeral))
      .map(op => {
        const signature = source.kind === 'draft' ? undefined : signatures.get(capabilityId('operation', op.id, key))
        const entry = registry.add({
          ...(signature ? { signature } : {}),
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
                signature: declarationSignature({ args: op.argumentSchema, result: op.resultSchema }),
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
          signature: declarationSignature(op.parameters),
          source: draft,
        })
        return { id: entry.key, label: entry.title, schema: op.parameters }
      })
    : []
  for (const v of [...project.rules.variables, ...(plan?.variables ?? [])])
    if (!registry.get('state', v.key))
      registry.add({ kind: 'state', key: v.key, title: v.label, owner: 'public', valueType: v.type, source: draft })
  return parameters
}

function registerProjectDeclarations(
  { registry, pack, content, root, draft, gameplay }: Context,
  project: EditorProject,
) {
  const source: CapabilitySource = { kind: 'pack', id: pack.packId, version: pack.packVersion }
  for (const { definition, source } of gameplay)
    for (const entry of gameplayDeclarations(definition)) registry.add({ ...entry, source })
  for (const dependency of pack.requiresPlugins ?? [])
    registry.add({
      kind: 'requirement',
      key: dependency.id,
      title: dependency.id,
      version: dependency.version,
      required: !dependency.optional,
      source,
    })
  for (const view of content?.debugViews ?? [])
    registry.add({
      kind: 'debug',
      key: view.pluginId,
      title: view.title,
      fields: view.fields.map(f => f.key),
      source: registry.pluginSource(view.pluginId),
    })
  for (const { key, declaration } of project.adjudications)
    if (declaration)
      registry.add({
        kind: 'script',
        key,
        title: declaration.title,
        fields: declaration.parameters.map(p => p.key),
        valueType: declaration.type,
        source: draft,
        route: 'scripts',
      })
  const edits = ruleEdits(root)
  const events = new Map(
    content?.worldEvents?.rules.map(row => [
      row.id,
      { type: row.type, source: registry.pluginSource(content.worldEventGenerator!) },
    ]),
  )
  for (const event of edits.events) events.set(event.id, { type: event.type, source: draft })
  for (const [key, event] of events)
    registry.add({ kind: 'event', key, title: key, source: event.source, route: 'rules', valueType: event.type })
  for (const { id } of project.rules.pacing) {
    const provider = edits.pacing.some(row => row.id === id) ? draft : registry.pluginSource('official-pacing')
    registry.add({ kind: 'pacing', key: id, title: id, source: provider, route: 'rules' })
  }
  registerBuiltins(
    registry,
    pack,
    gameplay.flatMap(g => g.definition.requiredServices),
  )
  return edits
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
      options.scope === 'activities'
        ? { operations: [], statuses: [], warning: '', modules: [], requirements: [] }
        : registerStatuses(context)
    const menus = project ? registerActivities(context, project) : new Map<string, ActivityMenu>()
    const interactionParameters = options.scope ? [] : registerInteractions(context)
    if (project && includeDrafts) interactionParameters.push(...registerDrafts(context, project, plan))
    const warnings = [...selection.notices, ...(status.warning ? [status.warning] : [])]
    const registered = project && includeDrafts ? registerProjectDeclarations(context, project) : undefined
    if (registered) {
      for (const { descriptor } of selection.approved)
        for (const warning of pluginViews(descriptor).warnings) warnings.push(descriptor.id + ' · ' + warning)
    }
    if (interactions?.mode === 'handwritten') warnings.push('日常交互草稿与手写脚本冲突，目录保留手写脚本的声明。')
    const replaced = plan ? new Set(Array.from(content?.scriptDefinitions ?? [], d => d.id)) : new Set<string>()
    const products = Object.entries(content?.compatibility ?? {})
      .filter(([id]) => !replaced.has(id))
      .map(([id, { record, supportedDataVersions }]) => ({
        id,
        version: record.dataVersion,
        supported: [...supportedDataVersions],
        states: record.statuses.map(row => row.key),
        activities: record.activities.map(row => row.key),
      }))
    const declarations =
      project && includeDrafts
        ? {
            gameplay: context.gameplay.flatMap(g => gameplayDeclarations(g.definition)),
            services: context.gameplay.flatMap(g => g.definition.requiredServices),
            debug: content?.debugViews.map(row => row.pluginId) ?? [],
            event: [...(content?.worldEvents?.rules ?? []), ...(registered?.events ?? [])].map(row => row.id),
            pacing: project.rules.pacing.map(row => row.id),
            scripts: project.adjudications.filter(row => row.declaration).map(row => row.key),
            variables: [...project.rules.variables, ...(plan?.variables ?? [])].map(row => row.key),
          }
        : undefined
    return { pack, selection, registry, warnings, status, menus, interactionParameters, products, declarations }
  } finally {
    content?.close()
  }
}
