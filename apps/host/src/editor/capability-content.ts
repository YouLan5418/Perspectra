import {
  gameplayDescriptor,
  mirrorsControl,
  delegatedAvailability,
  type OperationDescriptor,
} from '../gameplay/operation-descriptor.ts'
import { parseStateReferences, stateReferenceProblem } from '../gameplay/state-bindings.ts'
import { managedStatusDeclaration } from '../gameplay/status-trigger.ts'
import type { WorldVariableDefinition } from '@perspectra/world-pack/editor-fields'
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
  type StateReference,
  type StateDefinition,
  describeState,
} from '@perspectra/sdk/contracts'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { authoringPlugins, loadAuthoringContent } from '../authoring-installation.ts'
import {
  projectRegistry,
  declarationSignature,
  type AuthoringRegistry,
  type AuthoringCapability,
  type CapabilitySource,
} from '../authoring-registry.ts'
import { registerBuiltins } from '../authoring-builtins.ts'
import { pluginViews } from '../plugin-views.ts'
import { authorScriptSource, ruleEdits, freshEdits, managedProposers, type RuleEdits } from './rule-source.ts'
import { gameplayOperationList, officialPackPlugins, statusAuthorFields } from '../official-pack-metadata.ts'
import { resolvePackPlugins, type AuthoringSnapshot } from '../pack-validation.ts'
import { readActivityMenus, type ActivityMenu } from '../runtime/activity-page-catalog.ts'
import { activityScriptPath } from '../runtime/activity-source.ts'
import type { PackContent } from '../runtime/pack-content.ts'
import { PackModules } from '../runtime/pack-modules.ts'
import { loadStatusSource } from '../runtime/status-source.ts'
import { graphBindings, graphPhases, graphPorts } from './activity-graph.ts'
import { addDraftTableMenus } from './encounter-tables.ts'
import {
  compileInteractionsScript,
  gameplayFile,
  interactionsFile,
  interactionSource,
  publishedInteractionSource,
  interactionStatePlan,
  interactionModuleId,
  type InteractionsDraft,
} from './interaction-compiler.ts'
import { draftFolder, packPath, readProject, type EditorProject } from './project.ts'

type StateConsumer = StateReference & { moduleId: string }

/** Check an authoring declaration through the same link policy as world assembly. */
export function importProblem(ref: StateConsumer, state?: AuthoringCapability) {
  const definition = state?.stateDefinition
  if (!definition || definition.write.via !== 'status') return '未在当前声明中找到，需核验提供方'
  return stateReferenceProblem(ref.moduleId, ref, {
    scope: definition.ref.scope,
    type: definition.type,
    owner: definition.owner,
    self: state?.stateModuleId === ref.moduleId,
    proposers: definition.write.proposers,
  })
}

interface Context {
  consumers: ReadonlyMap<string, readonly StateConsumer[]>
  root: string
  pack: CompiledWorldPackV5
  content: PackContent | undefined
  registry: AuthoringRegistry
  draft: CapabilitySource
  edits: RuleEdits
  gameplay: { definition: ContentGameplay; source: CapabilitySource }[]
}

export interface GameplayModuleDeclarationSummary {
  id: string
  version: string
  sourceId: string
  requiredServices: string[]
  components: {
    key: string
    label: string
    scope: 'entity' | 'location'
    type: string
    templateIds?: string[]
    entityIds?: string[]
    locationIds?: string[]
    alwaysKnown: boolean
    playerTruth: boolean
  }[]
  timeHooks: { id: 'onCycleEnd' | 'onTimeElapsed'; title: string }[]
  physicalEffects?: {
    characters: string[]
    entities: string[]
    containers?: string[]
    createTemplates?: string[]
    removeEntities?: string[]
    removeTemplates?: string[]
  }
}

/** Project only static, already-selected gameplay declarations. Never invoke callbacks or include config/schema values. */
function gameplayModuleSummary(
  definition: ContentGameplay,
  source: CapabilitySource,
): GameplayModuleDeclarationSummary {
  const rights = definition.physicalEffects
  return {
    id: definition.id,
    version: definition.version,
    sourceId: source.id,
    requiredServices: [...definition.requiredServices],
    components: (definition.components ?? []).map(component => ({
      key: component.key,
      label: component.label,
      scope: component.scope,
      type: component.type,
      ...(component.templateIds === undefined ? {} : { templateIds: [...component.templateIds] }),
      ...(component.entityIds === undefined ? {} : { entityIds: [...component.entityIds] }),
      ...(component.locationIds === undefined ? {} : { locationIds: [...component.locationIds] }),
      alwaysKnown: component.alwaysKnown === true,
      playerTruth: component.playerTruth === true,
    })),
    timeHooks: [
      ...(typeof definition.onCycleEnd === 'function' ? [{ id: 'onCycleEnd' as const, title: '周期结束处理' }] : []),
      ...(typeof definition.onTimeElapsed === 'function'
        ? [{ id: 'onTimeElapsed' as const, title: '时间推进与到期处理' }]
        : []),
    ],
    ...(rights === undefined
      ? {}
      : {
          physicalEffects: {
            characters: [...rights.characters],
            entities: [...rights.entities],
            ...(rights.containers === undefined ? {} : { containers: [...rights.containers] }),
            ...(rights.createTemplates === undefined ? {} : { createTemplates: [...rights.createTemplates] }),
            ...(rights.removeEntities === undefined ? {} : { removeEntities: [...rights.removeEntities] }),
            ...(rights.removeTemplates === undefined ? {} : { removeTemplates: [...rights.removeTemplates] }),
          },
        }),
  }
}

function registerStatuses(
  { root, pack, content, registry, gameplay, draft, edits, consumers }: Context,
  project?: EditorProject,
  plan?: InteractionsDraft,
  generated?: InteractionsDraft,
  includeUnpublished = true,
) {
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
  type Declaration = Pick<StatusDefinition, 'key' | 'owner' | 'label' | 'type'> & Partial<StatusDefinition>
  const statuses: Declaration[] = []
  const moduleOwners = new Map(
    gameplay.flatMap(({ definition }) => (definition.states ?? []).map(state => [state.key, definition.id] as const)),
  )
  const hasAuthorSource = project && !!authorScriptSource(root, 'status')
  function add(
    state: Declaration,
    source: CapabilitySource,
    owner: string,
    initial?: WorldVariableDefinition['initial'],
  ) {
    const users = consumers.get(state.key)
    const stateModuleId =
      moduleOwners.get(state.key) ?? (owner === interactionModuleId && initial !== undefined ? owner : undefined)
    const route =
      owner === 'status'
        ? initial !== undefined
          ? 'rules'
          : source === base && hasAuthorSource
            ? 'scripts'
            : undefined
        : owner === interactionModuleId && initial !== undefined
          ? 'interactions'
          : undefined
    const entry = registry.add({
      kind: 'state',
      ...(users ? { stateReferences: users } : {}),
      ...(stateModuleId ? { stateModuleId } : {}),
      key: state.key,
      title: state.label,
      owner: state.owner,
      valueType: state.type,
      ...(route ? { route } : {}),
      source,
      stateDefinition: describeState({
        kind: 'status',
        status: state,
        owner: stateModuleId ?? owner,
        ...(initial === undefined ? {} : { initial }),
      }),
      ...(state.schema ? { signature: declarationSignature(state.schema) } : {}),
    })
    statuses.push({ ...state, key: entry.key, label: entry.title })
  }
  function managed(
    variable: WorldVariableDefinition,
    source: CapabilitySource,
    owner: string,
    prior?: readonly string[],
  ) {
    // A changed draft can withdraw the last write. Preserve all independently declared consumers.
    const grants =
      owner === 'status' && plan
        ? managedProposers(
            prior,
            interactionModuleId,
            !!consumers.get(variable.key)?.some(ref => ref.moduleId === interactionModuleId && ref.access !== 'read'),
          )
        : prior
          ? { proposers: prior }
          : {}
    add(
      {
        ...managedStatusDeclaration(variable),
        ...grants,
        label: variable.label,
      },
      source,
      owner,
      variable.initial,
    )
  }

  // Only intact managed suffixes and explicit rule edits own literal defaults. Inherited
  // script variables in readProject carry placeholders and must use the original declaration.
  const variables = new Map(project?.rules.variables.filter(v => v.editable).map(v => [v.key, v]))
  const edited = new Set(edits.variables.map(v => v.key))
  for (const state of fields.statuses) {
    const source = states.get(state.key) ?? base
    const variable = source === base ? variables.get(state.key) : undefined
    if (variable) {
      managed(variable, edited.has(state.key) ? draft : source, 'status', state.proposers)
      variables.delete(state.key)
    } else add(state, source, source === base ? 'status' : source.id)
  }
  // LensStart overrides only the selected status mechanism. Native gameplay
  // initializers remain in charge of their own fields, including actor values.
  const opening = new Set(fields.statuses.map(s => s.key))
  const defaults = new Map(generated?.variables?.map(v => [v.key, v.initial]))
  for (const { definition, source } of gameplay)
    for (const state of definition.states ?? [])
      if (states.get(state.key)?.id !== source.id)
        add(
          state,
          source,
          definition.id,
          content?.scriptDefinitions.has(definition) ? defaults.get(state.key) : undefined,
        )
  // A stale rule draft must never take over a state already provided by an installed module.
  for (const v of variables.values())
    if (!registry.get('state', v.key)) {
      managed(v, draft, 'status')
      opening.add(v.key)
    }
  // Legacy public declarations remain publication-only triggers. A managed actor field is already scoped.
  for (const v of plan?.variables ?? [])
    if ((includeUnpublished || defaults.has(v.key) || v.owner === 'character') && !registry.get('state', v.key))
      managed(v, draft, interactionModuleId)
  const native = new Map(gameplay.flatMap(({ definition }) => definition.operations.map(op => [op.id, op] as const)))
  const operations = fields.operations.map(op => {
    const id = statusOperationId(op.id)
    const opDefinition = native.get(id)
    const descriptor = opDefinition && gameplayDescriptor(opDefinition)
    const entry = registry.add(
      {
        kind: 'operation',
        operationKind: 'status',
        key: id,
        operationRef: { id, version: descriptor?.version ?? 1 },
        availability: descriptor?.availability ?? delegatedAvailability('status'),
        ...(descriptor?.tool ? { tool: descriptor.tool } : {}),
        ...(opDefinition?.messageOutcomeField || bindings.has(op.id) ? { separateReceipt: true } : {}),
        title: op.label,
        source: actions.get(op.id) ?? base,
        ...(bindings.has(op.id) ? { binding: bindings.get(op.id)! } : {}),
        ...('schema' in op && op.schema ? { signature: declarationSignature(op.schema) } : {}),
      },
      opDefinition?.argumentSchema ?? ('schema' in op ? op.schema : undefined),
      opDefinition?.ui?.characterArguments ?? ('characterParameters' in op ? op.characterParameters : undefined),
    )
    return { ...op, id: entry.key.slice('status:'.length), label: entry.title }
  })
  return {
    statuses,
    opening,
    operations,
    warning,
    modules: fields.moduleDefinitions.map(row => row.id),
    requirements: modules?.requirements.map(({ id }) => ({ id })) ?? [],
  }
}

function registerActivities({ root, pack, registry, content, gameplay, draft }: Context, project: EditorProject) {
  const native = new Map(
    gameplay.flatMap(({ definition }) => definition.operations.filter(mirrorsControl).map(o => [o.id, o] as const)),
  )
  const signatures = new Map<string, { signature: string; schema: unknown }>()
  const delegated = new Set<string>()
  const menus = readActivityMenus(root, pack, content, (key, operation, source) => {
    const { id, schema, requiresTurn, quick } = operation
    if (source === 'provider') delegated.add('activity:' + key + ':' + id)
    signatures.set(capabilityId('operation', activityOperationId(id), key), {
      signature: declarationSignature({ schema, requiresTurn, quick }),
      schema,
    })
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
  const locals = new Map<string, StateDefinition[]>()
  const graphKeys = new Set<string>()
  for (const g of project.graphs) {
    if (existsSync(packPath(root, draftFolder + '/' + g.key + '.json'))) sources.set(g.key, draft)
    // readProject also recovers editable graphs from disabled generated scripts.
    else if (!pack.plugins?.['pack-scripts'] || !menus.has(g.key)) continue
    if (g.variables?.length)
      locals.set(
        g.key,
        g.variables.map(variable => describeState({ kind: 'local', activity: g.key, variable })),
      )
    const bindings = graphBindings(g)
    graphKeys.add(g.key)
    menus.set(g.key, {
      title: g.title,
      destinations: locations,
      phases: graphPhases(g),
      ...(bindings.length ? { operationBindings: bindings } : {}),
      operations: graphPorts(g)
        .filter(port => !port.operation)
        .map(c => ({ id: activityOperationId(c.id), label: c.label })),
    })
  }
  for (const [key, menu] of menus) {
    const source = sources.get(key)!
    const route = graphKeys.has(key)
      ? 'activity'
      : source.kind === 'script' && source.id === activityScriptPath(key) && project.scripts.includes(key)
        ? 'scripts'
        : undefined
    const activity = registry.add({
      kind: 'activity',
      key,
      title: menu.title,
      phases: menu.phases,
      ...(locals.has(key) ? { stateDefinitions: locals.get(key)! } : {}),
      source,
      ...(menu.operationBindings?.length
        ? {
            operationBindings: menu.operationBindings,
            signature: declarationSignature({ operationBindings: menu.operationBindings }),
          }
        : {}),
      ...(route ? { route } : {}),
    })
    // A live table's admission key is generated anew on every load. Never offer it as a saved authoring choice.
    const ephemeral =
      source.kind === 'official'
        ? officialPackPlugins.find(plugin => plugin.id === source.id)?.instanceOperationPrefix
        : undefined
    menu.operations = menu.operations
      .filter(op => !ephemeral || !op.id.startsWith(ephemeral))
      .map(op => {
        const local = op.id.startsWith('activity:') ? op.id.slice('activity:'.length) : ''
        const id = 'activity:' + activity.key + ':' + local
        const handler = native.get(id)
        const descriptor = handler && gameplayDescriptor(handler)
        // A gameplay-only port has no standalone executor unless an actual definition uses its ID.
        const executable = descriptor || delegated.has(id) || source.kind === 'draft'
        const parameters = source.kind === 'draft' ? undefined : signatures.get(capabilityId('operation', op.id, key))
        const entry = registry.add(
          {
            ...(parameters ? { signature: parameters.signature } : {}),
            kind: 'operation',
            operationKind: 'activity',
            key: op.id,
            title: op.label,
            source,
            activity: activity.key,
            ...(executable && local && !ACTIVITY_MANAGEMENT_OPERATIONS.has(local)
              ? {
                  operationRef: { id, version: descriptor?.version ?? 1 },
                  availability: descriptor?.availability ?? delegatedAvailability('activity'),
                  ...(descriptor?.tool ? { tool: descriptor.tool } : {}),
                }
              : {}),
            ...(route ? { route } : {}),
          },
          parameters?.schema,
          handler?.ui?.characterArguments,
        )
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

// Managed drafts and installed scripts share the executable definition's version and signature.
function operationEntry(descriptor: OperationDescriptor) {
  return {
    key: descriptor.id,
    operationRef: { id: descriptor.id, version: descriptor.version },
    title: descriptor.label,
    version: String(descriptor.version),
    signature: descriptor.signature,
    availability: descriptor.availability,
    ...(descriptor.tool ? { tool: descriptor.tool } : {}),
  }
}

function registerInteractions({ pack, registry, gameplay }: Context) {
  const packSource: CapabilitySource = { kind: 'pack', id: pack.packId, version: pack.packVersion }
  for (const { ref } of pack.interactions.definitions)
    registry.add({
      kind: 'operation',
      operationKind: 'interaction',
      key: ref.id,
      operationRef: { id: ref.id, version: ref.version },
      availability: delegatedAvailability('interaction'),
      title: ref.id,
      source: packSource,
      version: String(ref.version),
    })
  for (const { definition, source } of gameplay)
    for (const op of definition.operations) {
      if (mirrorsControl(op)) continue
      const descriptor = gameplayDescriptor(op)
      const existing = registry.get('operation', descriptor.id)
      if (existing?.operationKind === 'status' && existing.source.id === source.id) continue
      registry.add(
        {
          kind: 'operation',
          operationKind: op.activity ? 'activity' : 'interaction',
          ...operationEntry(descriptor),
          ...(op.messageOutcomeField ? { separateReceipt: true } : {}),
          source,
        },
        op.argumentSchema,
        op.ui?.characterArguments,
      )
    }
  if (pack.plugins?.['official-communication'] && !registry.get('operation', MESSAGE_DEFINITION_ID))
    registry.add({
      kind: 'operation',
      operationKind: 'interaction',
      key: MESSAGE_DEFINITION_ID,
      operationRef: { id: MESSAGE_DEFINITION_ID, version: 1 },
      availability: delegatedAvailability('interaction'),
      title: '发送消息',
      source: registry.pluginSource('official-communication'),
    })
}

function registerDrafts({ registry, draft }: Context, operations: ReturnType<typeof gameplayOperationList>) {
  // Derive argument schemas from the same generator as export, including required recipients.
  for (const op of operations) {
    registry.add(
      {
        kind: 'operation',
        operationKind: 'interaction',
        ...operationEntry(op),
        source: draft,
      },
      op.parameters,
      op.characterArguments,
    )
  }
}

function registerProjectDeclarations(
  { registry, pack, content, edits, draft, gameplay }: Context,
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
      route: 'requirements',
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
}

// Knowledge and autonomy forms can repair content against the last published version.
// Knowledge only needs the validated state plan. Autonomy also needs NPC operations.
function interactionOverlay(
  root: string,
  project: EditorProject,
  hasDraft: boolean,
  view: 'knowledge' | 'autonomy' | 'catalog',
) {
  try {
    const { mode, activeDraft: draft, generated } = interactionSource(root)
    if (mode === 'handwritten') return { conflict: hasDraft }
    if (!hasDraft || !draft) return { generated: generated?.draft }
    const { stateReferences } = interactionStatePlan(root, draft, project.rules.variables)
    if (view === 'knowledge') return { plan: draft, stateReferences }
    const operations = gameplayOperationList(compileInteractionsScript(draft), gameplayFile)
    if (view === 'catalog') return { plan: draft, stateReferences, operations }
    return {
      plan: draft,
      generated: generated?.draft,
      stateReferences,
      operations,
    }
  } catch (error) {
    if (view === 'catalog') throw error
    // A damaged draft must not discard the verified NPC restrictions
    // on the published generator. Never infer them for handwritten code.
    const live = view === 'autonomy' && hasDraft ? publishedInteractionSource(root) : undefined
    return {
      invalidDraft: true,
      generated: live?.declared && live.mode === 'managed' ? live.generated?.draft : undefined,
    }
  }
}

// Keep unrelated drafts out of repair forms. All projections use one authorized selection and one set of generators.
export async function capabilityContent(
  root: string,
  options: {
    project?: EditorProject
    snapshot?: AuthoringSnapshot | undefined
    scope?: 'activities' | 'status' | 'knowledge'
    repairAutonomy?: boolean
  } = {},
) {
  const pack = options.snapshot?.pack ?? (await compileWorldPackSource(root, []))
  const selection = options.snapshot?.selection ?? (await resolvePackPlugins(pack, authoringPlugins()))
  const content = await loadAuthoringContent(root, pack, {
    selection,
    snapshot: options.snapshot,
    repairAutonomy: options.repairAutonomy ?? false,
  })
  try {
    const project = options.scope === 'status' ? undefined : (options.project ?? readProject(root))
    const includeDrafts = !options.scope && !options.repairAutonomy
    const knowledge = options.scope === 'knowledge'
    const hasDraft = (!options.scope || knowledge) && existsSync(packPath(root, interactionsFile))
    const overlay =
      project &&
      (hasDraft || ((includeDrafts || options.repairAutonomy) && pack.scripts?.gameplay?.entry === gameplayFile))
        ? interactionOverlay(
            root,
            project,
            hasDraft,
            knowledge ? 'knowledge' : options.repairAutonomy ? 'autonomy' : 'catalog',
          )
        : undefined
    const plan = overlay?.plan
    const generated = overlay?.generated
    // Only the managed generator guarantees a player-only action never offers an NPC candidate.
    // An absent optional model hint on a handwritten operation is not an access constraint.
    const playerOnly = new Set((plan ?? generated)?.interactions.filter(row => !row.allowNpc).map(row => row.id))
    const modules =
      content?.gameplay
        .filter(definition => !(plan && content.scriptDefinitions.has(definition)))
        .map(definition => ({
          definition,
          provider: content.scriptDefinitions.has(definition)
            ? 'scripts/gameplay'
            : content.gameplayGenerators.get(definition)!,
        })) ?? []
    const imports = new Map<string, StateConsumer[]>()
    for (const { definition, provider } of modules) {
      if (definition.stateReferences === undefined) continue
      const references = parseStateReferences(definition.id, definition.stateReferences)
      if (!references.length) continue
      const list = imports.get(provider) ?? []
      for (const ref of references) list.push({ ...ref, moduleId: definition.id })
      imports.set(provider, list)
    }
    if (overlay?.stateReferences?.length)
      imports.set(
        'scripts/gameplay',
        overlay.stateReferences.map(ref => ({ ...ref, moduleId: interactionModuleId })),
      )
    const consumers = new Map<string, StateConsumer[]>()
    for (const list of imports.values())
      for (const ref of list) {
        const users = consumers.get(ref.key) ?? []
        users.push(ref)
        consumers.set(ref.key, users)
      }
    const registry = projectRegistry(pack, selection, content?.scriptDefinitions.values().next().value, imports)
    const context: Context = {
      consumers,
      root,
      pack,
      registry,
      content,
      edits: project && options.scope !== 'activities' ? ruleEdits(root) : freshEdits(),
      draft: { kind: 'draft', id: pack.packId, version: pack.packVersion },
      gameplay: modules.map(({ definition, provider }) => ({ definition, source: registry.pluginSource(provider) })),
    }
    const status =
      options.scope === 'activities'
        ? { operations: [], statuses: [], opening: new Set<string>(), warning: '', modules: [], requirements: [] }
        : registerStatuses(context, project, plan, generated, includeDrafts || knowledge)
    const menus = project ? registerActivities(context, project) : new Map<string, ActivityMenu>()
    if (!options.scope) registerInteractions(context)
    if (overlay?.operations) {
      let operations = overlay.operations
      if (options.repairAutonomy) {
        // A new draft must not steal the short name of an existing activity control while
        // repairing its role. Published business IDs retain precedence on later edits.
        const reserved = new Set(
          activityChoices(menus).flatMap(group => group.operations.map(op => activityOperationId(op.id))),
        )
        for (const { id } of generated?.interactions ?? []) reserved.delete(id)
        // The player can trigger an opportunity with an operation an NPC
        // cannot perform. Only filter the execution menu at the consumer.
        for (const id of reserved) playerOnly.delete(id)
        operations = operations.filter(op => !reserved.has(op.id))
      }
      registerDrafts(context, operations)
    }
    const interactionParameters = options.scope
      ? []
      : registry.list('operation').flatMap(op => {
          if (op.activity !== undefined) return []
          const form = registry.operationForm(op.key)
          return form ? [{ id: op.key, ...form }] : []
        })
    const warnings = [...selection.notices, ...(status.warning ? [status.warning] : [])]
    if (project && includeDrafts) {
      for (const [key, refs] of consumers) {
        const state = registry.get('state', key)
        for (const ref of refs) {
          const problem = importProblem(ref, state)
          if (problem) warnings.push(['状态引用待核对', ref.moduleId, ref.scope + '.' + ref.key, problem].join(' › '))
        }
      }
      registerProjectDeclarations(context, project)
      for (const { descriptor } of selection.approved)
        for (const warning of pluginViews(descriptor).warnings) warnings.push(descriptor.id + ' · ' + warning)
    }
    if (overlay?.invalidDraft)
      warnings.push('日常交互草稿暂时无法解析，' + (knowledge ? '知识条件' : '自主调度') + '沿用已发布的声明。')
    if (overlay?.conflict) warnings.push('日常交互草稿与手写脚本冲突，目录保留手写脚本的声明。')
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
            event: [...(content?.worldEvents?.rules ?? []), ...context.edits.events].map(row => row.id),
            pacing: project.rules.pacing.map(row => row.id),
            scripts: project.adjudications.filter(row => row.declaration).map(row => row.key),
            variables: [...project.rules.variables, ...(plan?.variables ?? [])].map(row => row.key),
          }
        : undefined
    return {
      pack,
      selection,
      registry,
      playerOnly,
      warnings,
      status,
      menus,
      interactionParameters,
      products,
      declarations,
      gameplayModules: context.gameplay.map(({ definition, source }) => gameplayModuleSummary(definition, source)),
    }
  } finally {
    content?.close()
  }
}

// Form choices project the same effective declarations as the capability directory.
// Keep the original enum and skip module-owned entries when editing managed variables.
export function statusChoices({ status }: Pick<Awaited<ReturnType<typeof capabilityContent>>, 'status'>) {
  return status.statuses.map(({ key, label, owner, type, schema }) => {
    const options = schema?.enum
    return {
      key,
      label,
      owner,
      type,
      ...(Array.isArray(options) && options.every(value => typeof value === 'string') ? { options } : {}),
    }
  })
}
