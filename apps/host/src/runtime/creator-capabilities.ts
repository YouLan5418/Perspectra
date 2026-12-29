import { mirrorsControl } from '../gameplay/operation-descriptor.ts'
import { playerOperations } from './creator-operations.ts'
import {
  describeState,
  type StateDefinition,
  type StatusDefinition,
  activityOperationId,
  isJsonObject,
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
  signature?: string
  providers?: Provider[]
  activity?: string
  owner?: 'public' | 'character'
  stateRef?: Pick<StateDefinition, 'id' | 'version'>
  offeredToPlayer?: boolean
  /** Present only when multiple versions share the same stable capability ID. */
  operationVersions?: readonly number[]
  offeredVersions?: readonly number[]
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
  const multiple = new Map<string, number[]>()
  for (const op of adapters.operations.list()) {
    if (op.kind === 'activity') {
      const handler = adapters.operations.get(op.id)?.definition
      if (!handler || mirrorsControl(handler)) continue
    }
    if (op.owner === 'core' && !adapters.operations.describe(op.id)) {
      // A bare ID is ambiguous. The registry returns all installed versions in ascending order.
      const versions = multiple.get(op.id)
      if (versions) versions.push(op.version)
      else {
        const installed = [op.version]
        multiple.set(op.id, installed)
        add({ kind: 'operation', key: op.id, title: op.id, operationVersions: installed })
      }
      continue
    }
    add({
      kind: 'operation',
      key: op.id,
      title: op.label,
      ...(op.owner === 'core' ? { version: String(op.version) } : {}),
      ...(op.signature ? { signature: op.signature } : {}),
    })
  }
  const addState = ({ key, label, owner, type }: StatusDefinition, provider: string) => {
    // Import only identity, never the initializer, schema or live values.
    const { id, version } = describeState({ kind: 'status', owner: provider, status: { key, label, owner, type } })
    add({ kind: 'state', key, title: label, owner, stateRef: Object.freeze({ id, version }) })
  }
  for (const state of adapters.status?.statuses ?? []) addState(state, 'status')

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
    for (const state of definition.states ?? []) addState(state, definition.id)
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
  const offered = new Map<string, Set<number>>()
  for (const ref of playerOperations(input.actions, input.activityViews)) {
    const id = capabilityId('operation', ref.id, ref.activity)
    const versions = offered.get(id)
    if (versions) versions.add(ref.version)
    else offered.set(id, new Set([ref.version]))
  }
  for (const entry of input.mounted) {
    if (entry.kind === 'operation') {
      const versions = offered.get(entry.id)
      if (entry.operationVersions) {
        const operationVersions = [...entry.operationVersions]
        const offeredVersions = operationVersions.filter(v => versions?.has(v))
        result.push({ ...entry, operationVersions, offeredVersions, offeredToPlayer: offeredVersions.length > 0 })
      } else {
        const offeredToPlayer = entry.version === undefined ? !!versions : !!versions?.has(Number(entry.version))
        result.push({ ...entry, offeredToPlayer })
      }
    } else result.push(entry.kind === 'activity' ? { ...entry, running: running.has(entry.key) } : entry)
  }
  return result
}
