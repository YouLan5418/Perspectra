import type { OperationBinding, OperationAvailability, OperationToolProjection } from '@perspectra/sdk'
import { isJsonObject, type StateDefinition, type StateReference } from '@perspectra/sdk/contracts'
import { bindingModes } from './gameplay/operation-binding-policy.ts'
import { operationBindings } from './gameplay/activity-bindings.ts'
import { declarationSignature } from './declaration-signature.ts'
import { capabilityId } from './capability-id.ts'
import type { kindLabels, sourceLabels } from './editor/capability-labels.ts'
import { registerBuiltins } from './authoring-builtins.ts'
import { pluginViews } from './plugin-views.ts'
import { selectedPluginConfig, type CompiledWorldPackV5, type PackPluginDescriptor } from '@perspectra/world-pack'
import { officialPackPlugins } from './official-pack-metadata.ts'

export { declarationSignature }

export interface CapabilitySource {
  kind: keyof typeof sourceLabels
  id: string
  version: string
}

/** A declaration, never a callable, a live offer or a grant. Keys keep their spelling in the pack. */
export interface AuthoringCapability {
  id: string
  kind: keyof typeof kindLabels
  key: string
  title: string
  source: CapabilitySource
  version: string
  /** Direct plugin requirements. Selection is always explicit. */
  dependencies: readonly string[]
  description?: string
  fields?: readonly string[]
  phases?: readonly string[]
  contexts?: readonly string[]
  valueType?: string
  signature?: string
  required?: boolean
  binding?: string
  activity?: string
  owner?: 'public' | 'character'
  /** Definitions and imports are declarative. The enclosing capability retains its stable catalog ID. */
  stateDefinition?: Omit<StateDefinition, 'schema'>
  /** Only a gameplay declaration can import its own state. A legacy status provider may share its plugin ID. */
  stateModuleId?: string
  stateDefinitions?: readonly Omit<StateDefinition, 'schema'>[]
  stateReferences?: readonly (StateReference & { readonly moduleId: string })[]
  operationKind?: 'interaction' | 'activity' | 'status'
  /** Business reference independent of catalog paths and provider release versions. */
  operationRef?: OperationBinding['operation']
  /** Counts of declared inputs only. Enum values and defaults stay on the authoring surface. */
  parameterSummary?: Readonly<{ count: number; required: number }>
  separateReceipt?: boolean
  availability?: OperationAvailability
  tool?: OperationToolProjection
  bindingModes?: readonly OperationBinding['mode'][]
  operationBindings?: readonly OperationBinding[]
  route?: string
  reason?: string
}

type Kind = AuthoringCapability['kind']
type Declaration = Omit<AuthoringCapability, 'id' | 'version' | 'dependencies' | 'bindingModes' | 'parameterSummary'> &
  Partial<Pick<AuthoringCapability, 'version' | 'dependencies'>>

// The raw schema stays local to validation. Constants and enum values may be hidden game data.
function metadata(definition: StateDefinition) {
  const { schema: _schema, ...record } = definition
  function freeze<T>(value: T): T {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freeze(child)
      Object.freeze(value)
    }
    return value
  }
  return freeze(structuredClone(record))
}

/** Short-lived index owned by one catalog query. No process-wide mutable registration or instance data. */
export class AuthoringRegistry {
  readonly #entries = new Map<
    string,
    {
      declaration: AuthoringCapability
      arguments?: Record<string, unknown> | undefined
      characters?: string[] | undefined
    }
  >()
  add(input: Declaration, schema?: unknown, characterArguments?: unknown): AuthoringCapability {
    const { kind, key, activity, source } = input
    if (
      !key ||
      !source.id ||
      !source.version ||
      input.version === '' ||
      activity === '' ||
      (activity !== undefined && kind !== 'operation')
    )
      throw new TypeError('无效的创作能力声明：' + key)
    const id = capabilityId(kind, key, activity)
    const other = this.#entries.get(id)?.declaration
    if (other) throw new TypeError('创作能力重复：' + id + '（' + other.source.id + '、' + source.id + '）')
    const provider = this.get('plugin', source.id)
    const dependencies = input.dependencies ?? (provider?.source.kind === source.kind ? provider.dependencies : [])
    if (!Array.isArray(dependencies) || dependencies.some(dep => typeof dep !== 'string' || !dep.trim()))
      throw new TypeError('无效的插件依赖：' + id)
    const args = kind === 'operation' && isJsonObject(schema) ? schema : undefined
    const fields = args && isJsonObject(args.properties) ? Object.keys(args.properties) : undefined
    const required = new Set(Array.isArray(args?.required) ? args.required : [])
    const entry: AuthoringCapability = Object.freeze({
      ...input,
      ...(fields
        ? {
            parameterSummary: Object.freeze({
              count: fields.length,
              required: fields.filter(k => required.has(k)).length,
            }),
          }
        : {}),
      ...(input.stateDefinition ? { stateDefinition: metadata(input.stateDefinition) } : {}),
      ...(input.stateDefinitions?.length
        ? { stateDefinitions: Object.freeze(input.stateDefinitions.map(metadata)) }
        : {}),
      ...(input.stateReferences?.length
        ? { stateReferences: Object.freeze(input.stateReferences.map(ref => Object.freeze({ ...ref }))) }
        : {}),
      ...(input.operationRef ? { operationRef: Object.freeze({ ...input.operationRef }) } : {}),
      ...(input.operationRef && input.operationKind && input.availability
        ? {
            bindingModes: bindingModes(
              {
                ...input.operationRef,
                kind: input.operationKind,
                availability: input.availability,
              },
              input.separateReceipt,
            ),
          }
        : {}),
      ...(input.availability ? { availability: Object.freeze({ ...input.availability }) } : {}),
      ...(input.tool ? { tool: Object.freeze({ ...input.tool }) } : {}),
      ...(input.operationBindings ? { operationBindings: operationBindings(input.operationBindings, []) } : {}),
      ...(input.fields ? { fields: Object.freeze([...input.fields]) } : {}),
      ...(input.phases ? { phases: Object.freeze([...input.phases]) } : {}),
      ...(input.contexts ? { contexts: Object.freeze([...input.contexts]) } : {}),
      id,
      source: Object.freeze({ kind: source.kind, id: source.id, version: source.version }),
      version: input.version ?? source.version,
      dependencies: Object.freeze([...new Set(dependencies)]),
    })
    // A malformed hint must not hide an otherwise valid operation, or turn another type into a role selector.
    const properties = args?.properties
    const characters =
      Array.isArray(characterArguments) && isJsonObject(properties)
        ? [
            ...new Set(
              characterArguments.filter((key): key is string => {
                if (typeof key !== 'string' || !Object.hasOwn(properties, key)) return false
                const field = properties[key]
                return isJsonObject(field) && field.type === 'string'
              }),
            ),
          ]
        : undefined
    this.#entries.set(id, { declaration: entry, arguments: args, characters })
    return entry
  }
  get(kind: Kind, key: string, activity?: string) {
    return this.#entries.get(capabilityId(kind, key, activity))?.declaration
  }
  /** A private authoring request may ask for a local control's schema. Never expose it in list() or get(). */
  operationParameters(key: string, activity?: string) {
    return this.#entries.get(capabilityId('operation', key, activity))?.arguments
  }
  /** Project only to the trusted editor. Directory queries receive counts, never field values. */
  operationForm(key: string, activity?: string) {
    const row = this.#entries.get(capabilityId('operation', key, activity))
    if (!row?.arguments) return
    const hints = row.characters?.map(name => ({ path: [name], reference: 'character' as const }))
    return { label: row.declaration.title, schema: row.arguments, ...(hints?.length ? { hints } : {}) }
  }
  pluginSource(id: string): CapabilitySource {
    const plugin = this.get('plugin', id)
    if (!plugin) throw new TypeError('未登记的玩法来源：' + id)
    return plugin.source
  }
  list(kind?: Kind): AuthoringCapability[] {
    return Array.from(this.#entries.values(), row => row.declaration).filter(
      entry => kind === undefined || entry.kind === kind,
    )
  }
}

type Imports = ReadonlyMap<string, NonNullable<AuthoringCapability['stateReferences']>>
function registerPlugins(plugins: readonly PackPluginDescriptor[], pack?: CompiledWorldPackV5, imports?: Imports) {
  const registry = new AuthoringRegistry()
  for (const plugin of plugins) {
    const { id, version } = plugin
    // Only built-in descriptions may name a workbench page or contribute recipes to the offline manual.
    const official = officialPackPlugins.find(p => p.id === id)
    const source: CapabilitySource = { kind: official ? 'official' : 'plugin', id, version }
    const schema = plugin.configSchema
    const name = schema && 'title' in schema && typeof schema.title === 'string' ? schema.title.trim() : ''
    const dependencies = plugin.requiredPlugins ?? []
    registry.add({
      kind: 'plugin',
      key: id,
      source,
      title: official?.title || name || id,
      ...(imports?.has(id) ? { stateReferences: imports.get(id)! } : {}),
      dependencies,
      ...(schema ? { signature: declarationSignature(schema) } : {}),
    })
    const { editor, debug } = pluginViews(plugin)
    if (editor)
      registry.add({
        kind: 'editor',
        key: id,
        title: editor.title,
        source,
        fields: editor.groups.flatMap(g => g.fields.map(f => f.key)),
      })
    if (!pack && debug)
      registry.add({ kind: 'debug', key: id, title: debug.title, source, fields: debug.fields.map(f => f.key) })
    if (pack && !selectedPluginConfig(pack, plugin)) continue
    for (const feature of official?.authoring ?? []) {
      const mandatory = feature.requirements.filter(r => r.when === 'always')
      const required = [...dependencies, ...mandatory.flatMap(r => r.plugin ?? [])]
      if (
        pack &&
        (required.some(p => !Object.hasOwn(pack.plugins ?? {}, p)) ||
          mandatory.some(r => r.asset && !pack.assets.some(a => a.path === r.asset)))
      )
        continue
      registry.add({
        kind: 'feature',
        key: id + '/' + feature.key,
        title: feature.title,
        source,
        version: String(feature.version),
        description: feature.summary,
        fields: feature.editor.fields,
        route: feature.editor.section,
        dependencies: required,
      })
    }
  }
  return registry
}

/** Descriptions shipped with this build. No project, installed native modules or runtime is opened. */
export function definitionRegistry() {
  const registry = registerPlugins(officialPackPlugins)
  registerBuiltins(registry)
  return registry
}

/** Use the already authorized selection. Do not enumerate unrelated installations or infer missing dependencies. */
export function projectRegistry(
  pack: CompiledWorldPackV5,
  selection: { readonly content: readonly PackPluginDescriptor[] },
  script?: { readonly id: string; readonly version: string },
  imports?: Imports,
) {
  const selected = Object.keys(pack.plugins ?? {}).map(id => {
    const plugin = selection.content.find(p => p.id === id)
    if (!plugin) throw new TypeError('找不到已选插件：' + id)
    return plugin
  })
  const registry = registerPlugins(selected, pack, imports)
  if (pack.scripts?.gameplay) {
    const key = 'scripts/gameplay'
    registry.add({
      kind: 'plugin',
      key,
      ...(imports?.has(key) ? { stateReferences: imports.get(key)! } : {}),
      title: script ? '包内玩法脚本 · ' + script.id : '包内玩法脚本',
      source: { kind: 'script', id: key, version: script?.version ?? pack.packVersion },
    })
  }
  return registry
}
