import {
  activityOperationId,
  isJsonObject,
  MESSAGE_DEFINITION_ID,
  statusOperationId,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { ActionAffordance } from '@perspectra/core/kernel'
import type { CompiledWorldPackV5, PackPluginDescriptor } from '@perspectra/world-pack'
import { capabilityId } from '../capability-id.ts'
import { gameplayDeclarations } from '../gameplay-declarations.ts'
import { hostServiceTitles } from '../host-plugin-manifest.ts'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import { toolDefinitions } from '../runtime-capability-definitions.ts'
import type { PackContent } from './pack-content.ts'
import type { WorldAdapters } from './world-adapters.ts'

type Provider = { id: string; version: string }
export interface RuntimeCapability {
  id: string
  kind:
    | 'service'
    | 'plugin'
    | 'module'
    | 'method'
    | 'restriction'
    | 'hook'
    | 'debug'
    | 'event'
    | 'pacing'
    | 'external'
    | 'state'
    | 'activity'
    | 'operation'
    | 'tool'
  key: string
  title: string
  version?: string
  providers?: Provider[]
  activity?: string
  owner?: 'public' | 'character'
  offeredToPlayer?: boolean
  running?: boolean
}
type Entry = Omit<RuntimeCapability, 'id'>
const row = (entry: Entry): RuntimeCapability => ({ id: capabilityId(entry.kind, entry.key, entry.activity), ...entry })

/** Immutable declarations come from the already mounted world. Retain no scripts, schemas, configs or role data. */
export function mountedCapabilities(
  pack: CompiledWorldPackV5,
  content: PackContent | undefined,
  descriptors: readonly PackPluginDescriptor[],
  adapters: WorldAdapters,
  pacedEvents: readonly string[],
) {
  const entries = new Map<string, RuntimeCapability>()
  const add = (input: Entry) => {
    const entry = row(input)
    entries.set(entry.id, entry)
  }
  const script = content?.scriptDefinitions.values().next().value
  for (const [key, selected] of Object.entries(pack.plugins ?? {})) {
    const official = officialPackPlugins.find(p => p.id === key)
    const version =
      content?.gameplayData[key]?.pluginVersion ??
      descriptors.find(p => p.id === key)?.version ??
      official?.version ??
      selected.version
    add({ kind: 'plugin', key, title: official?.title ?? key, ...(version && { version }) })
  }
  if (script)
    add({ kind: 'plugin', key: 'scripts/gameplay', title: '包内玩法脚本 · ' + script.id, version: script.version })
  for (const { id } of adapters.status?.moduleDefinitions ?? []) add({ kind: 'module', key: id, title: id })
  for (const { pluginId, title } of content?.debugViews ?? []) add({ kind: 'debug', key: pluginId, title })
  for (const { id } of content?.worldEvents?.rules ?? []) add({ kind: 'event', key: id, title: id })
  for (const key of pacedEvents) add({ kind: 'pacing', key, title: key })
  for (const { ref } of pack.interactions.definitions)
    add({ kind: 'operation', key: ref.id, title: ref.id, version: String(ref.version) })
  if (adapters.communication) add({ kind: 'operation', key: MESSAGE_DEFINITION_ID, title: '发送消息' })
  for (const state of adapters.status?.statuses ?? [])
    add({ kind: 'state', key: state.key, title: state.label, owner: state.owner })
  for (const op of adapters.status?.operations ?? [])
    add({ kind: 'operation', key: statusOperationId(op.id), title: op.label })

  const instancePrefixes = new Map<string, string>()
  for (const [generator, record] of Object.entries(content?.gameplayData ?? {})) {
    const prefix = officialPackPlugins.find(p => p.id === generator)?.instanceOperationPrefix
    if (prefix) for (const activity of record.activities) instancePrefixes.set(activity.key, prefix)
  }
  const addActivity = (key: string, title: string, operations: readonly { id: string; label: string }[]) => {
    add({ kind: 'activity', key, title })
    const prefix = instancePrefixes.get(key)
    for (const op of operations) {
      const id = activityOperationId(op.id)
      if (!prefix || !id.startsWith(prefix)) add({ kind: 'operation', key: id, title: op.label, activity: key })
    }
  }
  for (const activity of adapters.activity?.definitions() ?? [])
    addActivity(activity.activityKey, activity.title, activity.operations)
  // Native gameplay can mirror a status/activities adapter. Coalesce by the same scoped IDs as authoring.
  for (const definition of content?.gameplay ?? []) {
    for (const declaration of gameplayDeclarations(definition)) add(declaration)
    for (const state of definition.states ?? [])
      add({ kind: 'state', key: state.key, title: state.label, owner: state.owner })
    for (const op of definition.operations)
      if (!op.activity && !entries.has(capabilityId('operation', op.id)))
        add({ kind: 'operation', key: op.id, title: op.ui?.label ?? op.id })
    for (const activity of definition.activities ?? []) addActivity(activity.key, activity.title, activity.operations)
  }
  return [...entries.values()]
}

/** Reading this projection never executes policies, queries or device probes. Offers are the last player projection. */
export function runtimeCapabilities(input: {
  mounted: readonly RuntimeCapability[]
  modules: Readonly<Record<string, readonly Provider[]>>
  bound: readonly Provider[]
  queries: Iterable<string>
  actions: readonly ActionAffordance[]
  activityViews: readonly WorldJsonObject[]
  activities: readonly WorldJsonObject[]
  content: PackContent | undefined
  playerFeed: boolean
  worldEvents: boolean
}): RuntimeCapability[] {
  const result: RuntimeCapability[] = []
  const services = new Map<string, Provider[]>()
  for (const [name, providers] of Object.entries(input.modules)) {
    const key = name === 'wakeups' ? 'scheduler' : name
    services.set(key, [...(services.get(key) ?? []), ...providers.map(({ id, version }) => ({ id, version }))])
  }
  const generators = Object.entries(input.content?.gameplayData ?? {}).map(([id, record]) => ({
    id,
    version: record.pluginVersion,
  }))
  if (generators.length) services.set('content', generators)
  if (input.worldEvents)
    services.set(
      'worldEvents',
      generators.filter(p => p.id === input.content?.worldEventGenerator),
    )
  if (input.playerFeed) services.set('playerFeed', [])
  if (input.bound.length)
    services.set(
      'capabilities',
      input.bound.map(({ id, version }) => ({ id, version })),
    )
  for (const [key, providers] of services)
    result.push(
      row({ kind: 'service', key, title: hostServiceTitles[key as keyof typeof hostServiceTitles] ?? key, providers }),
    )
  for (const { id, version } of input.bound) result.push(row({ kind: 'external', key: id, title: id, version }))

  const tools = new Map(toolDefinitions().map(({ kind, key, title }) => [key, row({ kind, key, title })]))
  // Host query names may override a default. Never forward provider descriptions, schemas or query results.
  for (const key of input.queries) tools.set(key, row({ kind: 'tool', key, title: '宿主只读查询' }))
  result.push(...tools.values())
  const running = new Set(
    input.activities.flatMap(({ activityKey, state }) =>
      isJsonObject(state) && isJsonObject(state.game) && state.game.active === true ? [activityKey] : [],
    ),
  )
  const offered = new Set<string>()
  function note(option: Record<string, unknown>, activity?: string) {
    const ref = option.definitionRef
    if (isJsonObject(ref) && typeof ref.id === 'string') offered.add(capabilityId('operation', ref.id, activity))
  }
  for (const action of input.actions) for (const option of action.interactions ?? []) note(option)
  for (const view of input.activityViews) {
    if (typeof view.activityKey !== 'string') continue
    if (Array.isArray(view.options) && running.has(view.activityKey))
      for (const option of view.options) if (isJsonObject(option)) note(option, view.activityKey)
    if (!running.size && Array.isArray(view.quickOperations))
      for (const op of view.quickOperations)
        if (isJsonObject(op) && typeof op.id === 'string')
          offered.add(capabilityId('operation', activityOperationId(op.id), view.activityKey))
  }
  for (const entry of input.mounted)
    result.push(
      entry.kind === 'operation'
        ? { ...entry, offeredToPlayer: offered.has(entry.id) }
        : entry.kind === 'activity'
          ? { ...entry, running: running.has(entry.key) }
          : entry,
    )
  return result
}
