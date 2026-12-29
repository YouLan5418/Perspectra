import type { ActivityState } from './activity.ts'
import type { CharacterCognitionView } from './cognition-projection.ts'
import type { KnownStatus, StatusDefinition, StatusValue } from './status.ts'
import type { WorldJsonObject } from './world-json.ts'

type Area = 'shared' | 'private' | 'internal'
type LocalKey = { readonly scope: 'activity'; readonly activity: string; readonly area: Area; readonly key: string }
type StatusKey = { readonly scope: 'world' | 'character'; readonly key: string }

/** Definition identity within one assembled world. A holder, observer or instance is never part of its name. */
export type StateKey = StatusKey | LocalKey | { readonly scope: 'relationship'; readonly key: string }
export type StatusAddress =
  | { readonly scope: 'world'; readonly key: string }
  | { readonly scope: 'character'; readonly key: string; readonly holderId: string }

/** A typed dependency, not a declaration or a grant. Character imports address the acting character only. */
export interface StateReference extends StatusKey {
  readonly version: 1
  readonly access: 'read' | 'propose' | 'read-write'
  readonly type: StatusDefinition['type']
}

export function stateId(ref: StateKey): string {
  if (typeof ref.key !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/u.test(ref.key)) throw new TypeError('状态键无效')
  if (ref.scope === 'activity') {
    if (
      typeof ref.activity !== 'string' ||
      !ref.activity.trim() ||
      !['shared', 'private', 'internal'].includes(ref.area)
    )
      throw new TypeError('活动状态作用域无效')
    return ['activity', ref.activity, ref.area, ref.key].join('.')
  }
  if (ref.scope !== 'world' && ref.scope !== 'character' && ref.scope !== 'relationship')
    throw new TypeError('状态作用域无效')
  return ref.scope + '.' + ref.key
}

/** Derived authoring metadata. No current values, hooks or truth projections. */
export interface StateDefinition {
  readonly id: string
  readonly version: 1
  readonly ref: StateKey
  readonly label: string
  readonly type: StatusDefinition['type']
  readonly schema?: WorldJsonObject
  readonly owner: string
  readonly lifecycle: 'world' | 'instance' | 'cognition'
  readonly initial:
    | { readonly kind: 'literal'; readonly value: StatusValue }
    | { readonly kind: 'initializer' | 'absent' }
  readonly read: {
    readonly audience: 'known' | 'revealed' | 'participants' | 'self' | 'internal'
    readonly locations?: readonly string[]
    /** Existing status initializers tell each character its own starting value. */
    readonly initialHolder?: true
    readonly playerTruth?: boolean
    readonly bar?: boolean
  }
  readonly write:
    | { readonly via: 'status'; readonly proposers: readonly string[]; readonly activities?: readonly string[] }
    | { readonly via: 'activity' | 'reflection' }
  readonly notice: { readonly observation: 'explicit' | 'none'; readonly wake: 'trigger' | 'none' }
}

type Declaration =
  | {
      kind: 'status'
      owner: string
      status: Pick<StatusDefinition, 'key' | 'label' | 'owner' | 'type'> & Partial<StatusDefinition>
      initial?: StatusValue
    }
  | {
      kind: 'local'
      activity: string
      variable: {
        key: string
        label: string
        scope: Area
        type: 'string' | 'number' | 'boolean'
        initial: string | number | boolean
        options?: readonly string[]
      }
    }
  | { kind: 'relationship' }

/** Adapt an existing, validated declaration; never call an initializer to populate the catalog. */
export function describeState(source: Declaration): StateDefinition {
  if (source.kind === 'relationship') {
    const ref = { scope: 'relationship', key: 'attitude' } as const
    return {
      id: stateId(ref),
      version: 1,
      ref,
      owner: 'relationship-attitude',
      label: '关系态度',
      type: 'object',
      lifecycle: 'cognition',
      initial: { kind: 'absent' },
      read: { audience: 'self' },
      write: { via: 'reflection' },
      notice: { observation: 'none', wake: 'none' },
    }
  }
  if (source.kind === 'local') {
    const v = source.variable
    const ref: LocalKey = { scope: 'activity', activity: source.activity, area: v.scope, key: v.key }
    return {
      id: stateId(ref),
      version: 1,
      ref,
      owner: 'activity:' + source.activity,
      label: v.label,
      type: v.type,
      ...(v.options ? { schema: { type: v.type, enum: [...v.options] } } : {}),
      lifecycle: 'instance',
      initial: { kind: 'literal', value: v.initial },
      read: { audience: v.scope === 'shared' ? 'participants' : v.scope === 'private' ? 'self' : 'internal' },
      write: { via: 'activity' },
      notice: { observation: 'explicit', wake: 'none' },
    }
  }
  const s = source.status
  const ref: StatusKey = { scope: s.owner === 'public' ? 'world' : 'character', key: s.key }
  return {
    id: stateId(ref),
    version: 1,
    ref,
    owner: source.owner,
    label: s.label,
    type: s.type,
    ...(s.schema ? { schema: structuredClone(s.schema) } : {}),
    lifecycle: 'world',
    initial:
      source.initial === undefined
        ? { kind: 'initializer' }
        : { kind: 'literal', value: structuredClone(source.initial) },
    read: {
      audience: s.alwaysKnown ? 'known' : 'revealed',
      ...(s.locations ? { locations: [...s.locations] } : {}),
      ...(s.owner === 'character' ? { initialHolder: true as const } : {}),
      playerTruth: s.playerTruth === true,
      bar: s.bar === true,
    },
    write: {
      via: 'status',
      proposers: [...(s.proposers ?? [])],
      ...(s.activities ? { activities: [...s.activities] } : {}),
    },
    notice: { observation: 'explicit', wake: 'trigger' },
  }
}

export type StateRead =
  | (StatusAddress & { readonly known: readonly KnownStatus[] })
  | (LocalKey & {
      readonly instanceId: string
      readonly revision: number
      readonly actorId: string
      readonly instances: ReadonlyMap<string, ActivityState>
    })
  | {
      readonly scope: 'relationship'
      readonly key: 'attitude'
      readonly actorId: string
      readonly recordId: string
      readonly targetId: string
      readonly facet: string
      readonly view: CharacterCognitionView
    }

function field(value: StatusValue | undefined, key: string) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key))
    return undefined
  return (value as WorldJsonObject)[key]
}

/** Read one authorized snapshot. Unknown/stale is undefined, distinct from null, false, 0 and ''.
 * The Host supplies the observer's knowledge or cognition view, never a merged truth dictionary. */
export function readState(input: StateRead): StatusValue | undefined {
  if (input.scope === 'activity') {
    const state = input.instances.get(input.activity)
    if (
      !state ||
      state.id !== input.instanceId ||
      state.revision !== input.revision ||
      !state.game.active ||
      state.waitingFor ||
      state.suspendedTurn !== undefined ||
      !state.participants.includes(input.actorId)
    )
      return undefined
    const group =
      input.area === 'shared'
        ? state.game.public
        : input.area === 'private'
          ? field(state.game.private, input.actorId)
          : undefined
    return structuredClone(field(field(group, 'variables'), input.key))
  }
  if (input.scope === 'relationship') {
    const { view, actorId } = input
    if (view.characterId !== actorId || input.key !== 'attitude') return undefined
    const match = view.relationships.find(
      r =>
        r.kind === 'relationship-attitude' &&
        r.id === input.recordId &&
        r.characterId === actorId &&
        r.validFromSeq <= view.asOfWorldSeq &&
        (r.validToSeq === null || view.asOfWorldSeq < r.validToSeq) &&
        field(r.value, 'target') === input.targetId &&
        field(r.value, 'facet') === input.facet,
    )
    return structuredClone(match?.value)
  }
  const holder = input.scope === 'world' ? null : input.holderId
  return structuredClone(input.known.find(k => k.current && k.key === input.key && k.holderId === holder)?.value)
}
