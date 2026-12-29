import type { ContentGameplay } from '@perspectra/sdk'
import {
  compareWorldText,
  readState,
  stateId,
  type RulebookEvent,
  type StateReference,
  type StatusChange,
  type StatusDefinition,
  type StatusTruth,
  type WorldEventDraft,
} from '@perspectra/sdk/contracts'
import type { RegisteredModule } from './operation-registry.ts'
import { statusData, type StatusState } from './status-state.ts'

/** A provider is the existing state owner. Binding stores identity and schema, never snapshots. */
export type StatusPort = Pick<StatusState, 'statuses' | 'known' | 'propose' | 'validate'>
type Consumer = Pick<ContentGameplay, 'id' | 'states' | 'stateReferences' | 'statusPolicy'>
type Pending = (id: string, reference: StateReference) => void
type Owner<T> = { readonly status: StatusDefinition; readonly module?: T }
const access = new Set(['read', 'propose', 'read-write'])
const types = new Set(['number', 'boolean', 'string', 'null', 'array', 'object'])
const fields = new Set(['scope', 'key', 'type', 'version', 'access'])

export function parseStateReferences(id: string, raw: unknown): readonly StateReference[] {
  function invalid(reason: string): never {
    throw new TypeError('GAMEPLAY_STATE_REFERENCE: ' + id + ' › ' + reason)
  }
  if (!Array.isArray(raw)) invalid('需要引用列表')
  const seen = new Set<string>()
  const references = raw.map((value, index) => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).some(k => !fields.has(k)) ||
      value.version !== 1 ||
      !access.has(value.access) ||
      !types.has(value.type) ||
      (value.scope !== 'world' && value.scope !== 'character') ||
      typeof value.key !== 'string'
    )
      invalid('引用格式或版本无效 #' + index)
    const ref: StateReference = {
      scope: value.scope,
      key: value.key,
      version: 1,
      type: value.type,
      access: value.access,
    }
    let name: string
    try {
      name = stateId(ref)
    } catch (error) {
      if (!(error instanceof TypeError)) throw error
      throw new StateReferenceError(id, ref, error.message, '#' + index)
    }
    if (seen.has(ref.key)) throw new StateReferenceError(id, ref, '重复引用 ' + name, name)
    seen.add(ref.key)
    return Object.freeze(ref)
  })
  return Object.freeze(references.sort((a, b) => compareWorldText(stateId(a), stateId(b))))
}

/** Local authoring can map a rejected import to its declared field without parsing error text. */
export class StateReferenceError extends TypeError {
  constructor(
    readonly moduleId: string,
    readonly reference: StateReference,
    reason: string,
    identity = stateId(reference),
  ) {
    super('GAMEPLAY_STATE_REFERENCE: ' + moduleId + ' › ' + identity + ' › ' + reason)
  }
}

/** The workbench may suggest a matching identity. The live Host still checks the selected
 * provider and actor when binding and executing the import. No current values are inputs. */
export function stateReferenceProblem(
  consumer: string,
  ref: StateReference,
  source: {
    scope: string
    type: string
    owner: string
    self: boolean
    proposers: readonly string[] | undefined
  },
) {
  if (source.self) return '不能重复导入自己的状态'
  if (source.scope !== ref.scope || source.type !== ref.type) return source.owner + ' 的归属或类型不匹配'
  if (ref.access !== 'read' && !source.proposers?.includes(consumer)) return source.owner + ' 未授权变更'
}

/** Resolve only after all providers have been selected. Existing mirror and duplicate checks run first. */
function resolve<T>(
  modules: readonly T[],
  declaration: (module: T) => Consumer,
  legacy: readonly StatusDefinition[],
  visit: (consumer: T, ref: StateReference, owner: Owner<T>) => void,
  deferMissing: boolean | Pending = false,
) {
  if (!modules.some(module => declaration(module).stateReferences !== undefined)) return
  const owners = new Map<string, Owner<T>>()
  for (const status of legacy) owners.set(status.key, { status })
  for (const module of modules)
    for (const status of declaration(module).states ?? []) owners.set(status.key, { module, status })
  for (const module of modules) {
    const def = declaration(module)
    if (def.stateReferences === undefined) continue
    for (const ref of parseStateReferences(def.id, def.stateReferences)) {
      const owner = owners.get(ref.key)
      if (!owner && deferMissing) {
        if (typeof deferMissing === 'function') deferMissing(def.id, ref)
        continue
      }
      if (!owner) throw new StateReferenceError(def.id, ref, '未声明')
      const { status } = owner
      const problem = stateReferenceProblem(def.id, ref, {
        scope: status.owner === 'public' ? 'world' : 'character',
        type: status.type,
        owner: owner.module === undefined ? 'status' : declaration(owner.module).id,
        self: owner.module === module,
        proposers: status.proposers,
      })
      if (problem) throw new StateReferenceError(def.id, ref, problem)
      visit(module, ref, owner)
    }
  }
}

/** Fail before Genesis; a later Cordis mount still validates the actual selected adapters at seal. */
export function validateStateReferences(
  modules: readonly Consumer[],
  legacy: readonly StatusDefinition[],
  options?: {
    deferMissing?: boolean | Pending
    scriptDefinitions?: ReadonlySet<Consumer> | undefined
    scriptEntry?: string | undefined
  },
) {
  // Reject competing definitions before indexing imports. Preserve the original
  // provider mirror rules for generated statuses and the legacy combined script.
  const legacyKeys = new Set(legacy.map(definition => definition.key))
  const declaredStatusKeys = new Set<string>()
  const ids = new Set<string>()
  for (const definition of modules) {
    if (ids.has(definition.id)) throw new TypeError('GAMEPLAY_DUPLICATE_MODULE: ' + definition.id)
    ids.add(definition.id)
    const mirrorsStatus = options?.scriptDefinitions?.has(definition)
      ? options.scriptEntry === 'scripts/status.js'
      : definition.statusPolicy !== undefined
    for (const { key } of definition.states ?? []) {
      if (declaredStatusKeys.has(key) || (legacyKeys.has(key) && !mirrorsStatus))
        throw new TypeError('玩法状态键重复：' + key)
      declaredStatusKeys.add(key)
    }
  }
  resolve(
    modules,
    m => m,
    legacy,
    () => {},
    options?.deferMissing,
  )
}

interface Target {
  readonly module?: RegisteredModule
  readonly provider: StatusPort
  readonly ref: StateReference
}
interface Links {
  readonly readers: Map<StatusPort, Map<string, StateReference>>
  readonly writers: Map<string, Target>
}

export function bindStateReferences(modules: readonly RegisteredModule[], legacy?: StatusPort) {
  const bindings = new Map<RegisteredModule, Links>()
  resolve(
    modules,
    m => m.definition,
    legacy?.statuses ?? [],
    (consumer, ref, { module }) => {
      const provider = module?.state ?? legacy!
      const links: Links = bindings.get(consumer) ?? { readers: new Map(), writers: new Map() }
      bindings.set(consumer, links)
      if (ref.access !== 'propose') {
        const keys = links.readers.get(provider) ?? new Map<string, StateReference>()
        keys.set(ref.key, ref)
        links.readers.set(provider, keys)
      }
      if (ref.access !== 'read') links.writers.set(ref.key, { provider, ref, ...(module ? { module } : {}) })
    },
  )
  return bindings
}

/** Fiber disposal can withdraw an owner. Do not retain its adapter or silently rebind by name. */
export function unlinkStateReferences(bindings: Map<RegisteredModule, Links>, owner: RegisteredModule) {
  bindings.delete(owner)
  for (const links of bindings.values()) {
    links.readers.delete(owner.state)
    for (const [key, target] of links.writers) if (target.module === owner) links.writers.delete(key)
  }
}

/** Own state may be authoritative during resolution; imported values ALWAYS come from this observer. */
export function projectStateReferences(
  links: Links,
  events: readonly RulebookEvent[],
  actorId: string,
  projection: StatusTruth,
) {
  for (const [provider, keys] of links.readers)
    for (const entry of provider.known(events, actorId)) {
      const ref = keys.get(entry.key)
      if (!ref || entry.holderId !== (ref.scope === 'world' ? null : actorId)) continue
      const value =
        ref.scope === 'world'
          ? readState({ scope: 'world', key: entry.key, known: [entry] })
          : readState({ scope: 'character', key: entry.key, holderId: actorId, known: [entry] })
      if (value === undefined) continue
      const values = ref.scope === 'world' ? projection.public : (projection.characters[actorId] ??= {})
      values[ref.key] = value
    }
}

export function proposeImportedState(links: Links | undefined, actorId: string, change: StatusChange) {
  const target = links?.writers.get(change.key)
  if (!target) throw new TypeError('GAMEPLAY_STATE_WRITE_NOT_OWNED: ' + change.key)
  if (change.holderId !== (target.ref.scope === 'world' ? null : actorId))
    throw new TypeError('GAMEPLAY_STATE_HOLDER: ' + stateId(target.ref))
  const proposal = target.provider.propose(
    change.holderId === null
      ? { scope: 'world', key: change.key }
      : { scope: 'character', key: change.key, holderId: actorId },
    change.value,
  )
  return { owner: target.module, proposal }
}

export function statusSlot(change: StatusChange) {
  return JSON.stringify([change.holderId, change.key])
}

/** Only a new cross-owner proposal claims an address for the whole action. Existing calendar/owner
 * semantics, including multiple successive status.updated events, are unchanged. No markers persist. */
export function checkImportedWrites(writes: ReadonlyMap<string, string>, groups: Iterable<readonly StatusChange[]>) {
  if (!writes.size) return
  const seen = new Set<string>()
  for (const changes of groups)
    for (const change of changes) {
      const slot = statusSlot(change)
      if (!writes.has(slot)) continue
      if (seen.has(slot))
        throw new TypeError(
          'GAMEPLAY_STATE_CONFLICT: ' +
            stateId({ scope: change.holderId === null ? 'world' : 'character', key: change.key }) +
            ' › ' +
            writes.get(slot),
        )
      seen.add(slot)
    }
}
export function checkDerivedWrites(
  origins: WeakMap<WorldEventDraft, ReadonlyMap<string, string>>,
  main: readonly WorldEventDraft[],
  after: readonly WorldEventDraft[],
) {
  if (!after.length || !main.length) return
  if (!main.some(e => origins.has(e)) && !after.some(e => origins.has(e))) return
  const events = [...main, ...after].filter(e => e.eventType === 'status.updated')
  const writes = new Map<string, string>()
  for (const event of events) for (const [key, source] of origins.get(event) ?? []) writes.set(key, source)
  checkImportedWrites(
    writes,
    events.map(e => statusData(e).changes),
  )
}
