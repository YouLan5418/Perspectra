import { createHash } from 'node:crypto'
import { capabilityId } from './capability-id.ts'
import type { kindLabels, sourceLabels } from './editor/capability-labels.ts'
import { registerBuiltins } from './authoring-builtins.ts'
import { pluginViews } from './plugin-views.ts'
import { selectedPluginConfig, type CompiledWorldPackV5, type PackPluginDescriptor } from '@perspectra/world-pack'
import { officialPackPlugins } from './official-pack-metadata.ts'

// Compare schema changes without publishing parameter defaults or the original schema.
export function declarationSignature(value: unknown) {
  const canonical = JSON.stringify(value, (_key, node) =>
    node && typeof node === 'object' && !Array.isArray(node)
      ? Object.fromEntries(
          Object.keys(node)
            .sort()
            .map(key => [key, node[key]]),
        )
      : node,
  )
  return createHash('sha256').update(canonical).digest('hex')
}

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
  operationKind?: 'interaction' | 'activity' | 'status'
  route?: string
  reason?: string
}

type Kind = AuthoringCapability['kind']
type Declaration = Omit<AuthoringCapability, 'id' | 'version' | 'dependencies'> &
  Partial<Pick<AuthoringCapability, 'version' | 'dependencies'>>

/** Short-lived index owned by one catalog query. No process-wide mutable registration or instance data. */
export class AuthoringRegistry {
  readonly #entries = new Map<string, AuthoringCapability>()
  add(input: Declaration): AuthoringCapability {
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
    const other = this.#entries.get(id)
    if (other) throw new TypeError('创作能力重复：' + id + '（' + other.source.id + '、' + source.id + '）')
    const provider = this.get('plugin', source.id)
    const dependencies = input.dependencies ?? (provider?.source.kind === source.kind ? provider.dependencies : [])
    if (!Array.isArray(dependencies) || dependencies.some(dep => typeof dep !== 'string' || !dep.trim()))
      throw new TypeError('无效的插件依赖：' + id)
    const entry: AuthoringCapability = Object.freeze({
      ...input,
      ...(input.fields ? { fields: Object.freeze([...input.fields]) } : {}),
      ...(input.phases ? { phases: Object.freeze([...input.phases]) } : {}),
      ...(input.contexts ? { contexts: Object.freeze([...input.contexts]) } : {}),
      id,
      source: Object.freeze({ kind: source.kind, id: source.id, version: source.version }),
      version: input.version ?? source.version,
      dependencies: Object.freeze([...new Set(dependencies)]),
    })
    this.#entries.set(id, entry)
    return entry
  }
  get(kind: Kind, key: string, activity?: string) {
    return this.#entries.get(capabilityId(kind, key, activity))
  }
  pluginSource(id: string): CapabilitySource {
    const plugin = this.get('plugin', id)
    if (!plugin) throw new TypeError('未登记的玩法来源：' + id)
    return plugin.source
  }
  list(kind?: Kind): AuthoringCapability[] {
    return [...this.#entries.values()].filter(entry => kind === undefined || entry.kind === kind)
  }
}

function registerPlugins(plugins: readonly PackPluginDescriptor[], pack?: CompiledWorldPackV5) {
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
) {
  const selected = Object.keys(pack.plugins ?? {}).map(id => {
    const plugin = selection.content.find(p => p.id === id)
    if (!plugin) throw new TypeError('找不到已选插件：' + id)
    return plugin
  })
  const registry = registerPlugins(selected, pack)
  if (pack.scripts?.gameplay) {
    const key = 'scripts/gameplay'
    registry.add({
      kind: 'plugin',
      key,
      title: script ? '包内玩法脚本 · ' + script.id : '包内玩法脚本',
      source: { kind: 'script', id: key, version: script?.version ?? pack.packVersion },
    })
  }
  return registry
}
