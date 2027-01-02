import { observeTest, testBoundaries, testWrite, type CommitIntent } from './experiment-boundaries.ts'
import {
  brandId,
  deterministicId,
  hashWorldJson,
  type OutboxDraft,
  type RulebookEvent,
  type StoredRoundAuthority,
  type StoredWorldEvent,
  type WorldEventDraft,
  type WorldHash,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { readRuntimeManifest, type CompiledWorldManifest } from '@perspectra/core/kernel'
import { type ExternalSettlementCommit, type WorldStore, type WriterLeaseService } from '@perspectra/core/store'
import {
  branchScope,
  clockCommit,
  clockEvent,
  deferredCommit,
  deferredEvent,
  mindPolicyCommit,
  mindPolicyEvent,
} from '../store/world-store.ts'
import type { MindPolicyChange } from './mind-policy.ts'
import {
  deferredDraft,
  deferredState,
  dueWork,
  nextDeferredTime,
  type DeferredChange,
  type DeferredDue,
} from './deferred-state.ts'
import { hasProjection, inOrder, mountedWriter, type BranchInput } from './logical-order.ts'
import { assertPhysicalEffects, type PhysicalWriteAuthority } from './item-effects.ts'
import { isRuntimeEvent, PACK_UPGRADED_EVENT } from '../store/runtime-events.ts'

/** A committed prefix supplied to host adjudication, with no database or write capability. */
export interface WorldRoundSnapshot {
  readonly head: Readonly<ReturnType<WorldStore['head']>>
  readonly manifest: CompiledWorldManifest
  readonly manifestHash: WorldHash
  readonly events: readonly StoredWorldEvent[]
  readonly prior: StoredRoundAuthority | undefined
}
export interface WorldRoundEffects {
  readonly events: readonly WorldEventDraft[]
  readonly authority: WorldJsonObject
  /** Characters besides the bound player these effects may move: the participants an activity result names. */
  readonly allowedMovers?: readonly string[]
  /** 可选物理写权集合，供受控领域规则、到期结算或外部回执通过 Core 物理终审。 */
  readonly writeAuthority?: PhysicalWriteAuthority
  readonly externalSettlement?: ExternalSettlementCommit
}

/** 逻辑时钟推进时的到期领域结算快照：events 含当前前缀及本批已产生的到期草稿。 */
export interface ElapsedDomainSnapshot {
  readonly head: WorldRoundSnapshot['head']
  readonly manifest: CompiledWorldManifest
  readonly manifestHash: WorldHash
  readonly events: readonly RulebookEvent[]
}

/** 逻辑时钟推进时的到期领域结算钩子：只读消费提交前缀并返回纯草稿，由 Core 与时钟推进原子落盘。 */
export type ElapsedDomainSettlement = (
  snapshot: ElapsedDomainSnapshot,
  fromTime: number,
  toTime: number,
) => Pick<WorldRoundEffects, 'events' | 'allowedMovers' | 'writeAuthority'> | undefined

export interface ClockInput extends BranchInput {
  readonly leases: WriterLeaseService
  readonly signal?: AbortSignal | undefined
}
interface DueEffect {
  readonly dueAt: number
  readonly resolve: (prefix: readonly RulebookEvent[]) => readonly WorldEventDraft[]
}

// A runtime-local source of pure proposals. Only the resulting committed events are durable.
const pending = new WeakMap<object, Set<DueEffect>>()
export function registerDueEffect({ store, address }: BranchInput, effect: DueEffect) {
  if (!Number.isSafeInteger(effect.dueAt) || effect.dueAt < 0) throw new RangeError('invalid due time')
  const scope = store[branchScope](address)
  let effects = pending.get(scope)
  if (!effects) pending.set(scope, (effects = new Set()))
  const entry = { dueAt: effect.dueAt, resolve: effect.resolve }
  effects.add(entry)
  return () => effects.delete(entry)
}

// Only the deadline for the current immutable prefix survives a preflight. The branch
// scope is retired on takeover and never shared across forks or different databases.
const deadlines = new WeakMap<object, { head: WorldHash | 'genesis'; next: number; time?: number }>()

export function hasDueEffects({ store, address }: BranchInput, target?: number): boolean {
  const scope = store[branchScope](address)
  const effects = pending.get(scope)
  const head = store.head(address)
  let cached = deadlines.get(scope)
  if (cached?.head !== head.eventHash) {
    cached = { head: head.eventHash, next: nextDeferredTime(deferredState({ store, address }, head.headSeq)) }
    deadlines.set(scope, cached)
  }
  if (cached.next === Infinity && !effects?.size) return false
  const now = target ?? (cached.time ??= store.logicalTime(address, head.headSeq))
  if (cached.next <= now) return true
  if (effects) for (const effect of effects) if (effect.dueAt <= now) return true
  return false
}

/** Called inside the caller's ordered slot. A checkpoint and all effects through it form one Round.
 * Set iteration plus stable sort preserves registration order for ties. */
export async function settleDueEffects(
  input: ClockInput,
  target?: number,
  resolveElapsed?: ElapsedDomainSettlement,
): Promise<void> {
  const { store, address } = input
  const scope = store[branchScope](address)
  const effects = pending.get(scope)
  const head = store.head(address)
  const now = store.logicalTime(address, head.headSeq)
  const time = target ?? now
  if (!Number.isSafeInteger(time) || time < now) throw new RangeError('logical time must be monotonic')
  const local = [...(effects ?? [])].filter(effect => effect.dueAt <= time)
  // Durable ties follow creation seq, then transient proposals in registration order.
  const due = [...dueWork(deferredState(input, head.headSeq), time), ...local].sort((a, b) => a.dueAt - b.dueAt)
  if (time === now && !due.length) return
  mountedWriter.get(scope)?.yieldWriter()
  const owner = deterministicId('clock', { address, previousHash: head.eventHash, time })
  const forget = () => {
    for (const effect of local) effects?.delete(effect)
  }
  try {
    await commitWorldRound(
      { store, address, leases: input.leases, signal: input.signal, owner },
      {
        due,
        fromTime: now,
        time,
        previousHash: head.eventHash,
        advance: time > now,
        ...(time > now && resolveElapsed ? { resolveElapsed } : {}),
      },
    )
    forget()
  } catch (error) {
    // A post-COMMIT fault must not reapply an already durable batch.
    if (store.committedRound(address, brandId(owner, 'TransactionId'))) forget()
    throw error
  }
}

export function advanceLogicalTime(
  input: ClockInput,
  target: number,
  resolveElapsed?: ElapsedDomainSettlement,
): Promise<void> {
  return inOrder(input, () => settleDueEffects(input, target, resolveElapsed))
}

/** Avoid queueing speculative reads behind other models when the clock has no outstanding work. */
export function beforeObservation(input: ClockInput): Promise<void> | undefined {
  if (hasProjection(input.store[branchScope](input.address)) || hasDueEffects(input))
    return inOrder(input, () => settleDueEffects(input))
}

interface WorldRoundInput extends ClockInput {
  readonly owner: string
  /** Omitted only for host system work such as the end-of-round hook. */
  readonly actorId?: string | undefined
  /** Core plugin dispatch already bounds cancellation and drains observed callback faults. */
  readonly adjudicatorHandlesAbort?: true
  readonly leaseTtlMs?: number
  readonly captureCognition?: boolean
  readonly tickRoundId?: boolean
}

type Adjudicate = (
  snapshot: WorldRoundSnapshot,
) => WorldRoundEffects | undefined | Promise<WorldRoundEffects | undefined>
interface ClockBatch {
  readonly fromTime: number
  readonly time: number
  readonly previousHash: string
  readonly advance: boolean
  readonly due: readonly (DueEffect | DeferredDue)[]
  readonly resolveElapsed?: ElapsedDomainSettlement
}

/** Internal commands use the same ordered, fenced prefix as immediate rounds. */
export function executeDeferredRound(
  input: ClockInput,
  decide: (snapshot: WorldRoundSnapshot) => DeferredChange | undefined,
) {
  return inOrder(input, async () => {
    if (hasDueEffects(input)) await settleDueEffects(input)
    const { store, address, leases, signal } = input
    const owner = deterministicId('deferred', { address, previousHash: store.head(address).eventHash })
    return commitWorldRound(
      { store, address, leases, signal, owner },
      snapshot => {
        const change = decide(snapshot)
        return (
          change && {
            events: [deferredDraft(change)],
            authority: { source: 'deferred-work', op: change.op, id: change.id },
          }
        )
      },
      deferredCommit,
    )
  })
}

// Already inside the proposal's ordered slot (including a CharacterTurn's reserved decision).
export async function commitMindPolicy(
  input: ClockInput,
  decide: (snapshot: WorldRoundSnapshot) => MindPolicyChange | undefined,
  intent?: Omit<CommitIntent, 'transactionId'>,
  committed?: () => void,
) {
  if (hasDueEffects(input)) await settleDueEffects(input)
  const { store, address, leases, signal } = input
  const owner = deterministicId('mind-policy', { address, previousHash: store.head(address).eventHash })
  return commitWorldRound(
    { store, address, leases, signal, owner },
    snapshot => {
      const data = decide(snapshot)
      if (!data) return
      return {
        events: [{ eventType: mindPolicyEvent, eventVersion: 1, data }],
        authority: { source: 'mind-policy', actorId: data.actorId, op: data.op },
        intent,
      }
    },
    mindPolicyCommit,
    committed,
  )
}

// Internal only. Never grant a Host adjudicator the policy commit capability.
export function commitReflectionRound(
  input: ClockInput & { owner: string },
  install: (snapshot: WorldRoundSnapshot) =>
    | {
        cognition: WorldJsonObject | undefined
        habits: readonly Extract<MindPolicyChange, { op: 'upsert_habit' }>[]
        authority: WorldJsonObject
        intent?: Omit<CommitIntent, 'transactionId'>
      }
    | undefined,
) {
  return inOrder(input, async () => {
    if (hasDueEffects(input)) await settleDueEffects(input)
    return commitWorldRound(
      input,
      snapshot => {
        const result = install(snapshot)
        if (!result) return
        const { cognition, habits, authority } = result
        const events: WorldEventDraft[] = []
        if (cognition) events.push({ eventType: 'character.reflect', eventVersion: 1, data: cognition })
        for (const data of habits) events.push({ eventType: mindPolicyEvent, eventVersion: 1, data })
        return { events, authority, intent: result.intent }
      },
      mindPolicyCommit,
    )
  })
}

type HabitCommit = {
  permission: typeof mindPolicyCommit | typeof deferredCommit
  outbox: readonly OutboxDraft[]
}

// L0 writes exactly one private receipt alongside the ordinary action effects.
// Rulebook drafts never inherit the permission to create policy or deferred events.
export function commitHabitRound(input: ClockInput, prepare: Parameters<typeof commitHabitInOrder>[1]) {
  return inOrder(input, () => commitHabitInOrder(input, prepare))
}

type DecideHabit = (
  snapshot: WorldRoundSnapshot,
  owner: string,
) =>
  | {
      receipt:
        | Extract<MindPolicyChange, { op: 'habit_result' | 'habit_suspended' }>
        | Extract<DeferredChange, { op: 'start' | 'finish' }>
      events: readonly WorldEventDraft[]
      outbox: readonly OutboxDraft[]
      authority: WorldJsonObject
    }
  | undefined

/** The projection already holds a single ordered slot across clock and habit rounds. */
export async function commitHabitInOrder(
  input: ClockInput,
  prepare: (prefix: Pick<WorldRoundSnapshot, 'head' | 'events'>) => DecideHabit | undefined,
) {
  if (hasDueEffects(input)) await settleDueEffects(input)
  const { store, address, leases, signal } = input
  // Read eligibility in order, after due effects. Idle candidates need no SQLite writer.
  // Never spend budget or apply a plan against a different prefix under the lease.
  const head = store.head(address)
  const decide = prepare({ head, events: store.readEventPrefix(address, head.headSeq) })
  signal?.throwIfAborted()
  if (!decide) return
  const commit: HabitCommit = { permission: mindPolicyCommit, outbox: [] }
  const owner = deterministicId('habit-round', { address, nextSeq: head.headSeq + 1 })
  return commitWorldRound(
    { store, address, leases, signal, owner, tickRoundId: true },
    snapshot => {
      if (snapshot.head.eventHash !== head.eventHash || snapshot.head.headSeq !== head.headSeq)
        throw new Error('habit prefix changed before settlement')
      const result = decide(snapshot, owner)
      if (!result) return
      const { receipt, events, outbox, authority } = result
      if (events.some(row => row.eventType === mindPolicyEvent || row.eventType === deferredEvent))
        throw new TypeError('private receipts are owned by the core')
      const policy = receipt.op === 'habit_result' || receipt.op === 'habit_suspended'
      const draft = policy ? { eventType: mindPolicyEvent, eventVersion: 1, data: receipt } : deferredDraft(receipt)
      commit.permission = policy ? mindPolicyCommit : deferredCommit
      commit.outbox = outbox
      return { events: [...events, draft], authority }
    },
    commit,
  )
}

/** Host-only execution for immediate rounds. Async preparation holds a fenced lease,
 * but no SQLite transaction. Commit rechecks both prefix and fencing. */
export async function executeWorldRound(
  input: WorldRoundInput,
  adjudicate: Adjudicate,
): Promise<{ readonly afterSeq: number } | undefined> {
  return inOrder(input, async () => {
    if (typeof adjudicate !== 'function') throw new TypeError('world round requires an adjudicator')
    if (hasDueEffects(input)) await settleDueEffects(input)
    return commitWorldRound(input, adjudicate)
  })
}

async function commitWorldRound(
  input: WorldRoundInput,
  adjudicate: Adjudicate | ClockBatch,
  internal?: typeof deferredCommit | typeof mindPolicyCommit | HabitCommit,
  committed?: () => void,
): Promise<{ readonly afterSeq: number } | undefined> {
  const control = testBoundaries()
  const write = () => writeWorldRound(input, adjudicate, internal, committed)
  return control ? testWrite(control, write) : write()
}

async function writeWorldRound(
  input: WorldRoundInput,
  adjudicate: Adjudicate | ClockBatch,
  internal?: typeof deferredCommit | typeof mindPolicyCommit | HabitCommit,
  committed?: () => void,
): Promise<{ readonly afterSeq: number } | undefined> {
  input.signal?.throwIfAborted()
  const { store, leases, address, owner } = input
  const current = store.runtimeGuard(address, input.signal)
  const lease = leases.acquire(address, owner, input.leaseTtlMs ?? 180_000)
  try {
    const head = store.head(address),
      record = readRuntimeManifest(store, address)
    if (!record) throw new Error('world round requires an active manifest')
    const manifest = record.manifest
    if (input.actorId !== undefined && !manifest.playerBindings.some(row => row.characterId === input.actorId))
      throw new TypeError('immediate player round requires a bound player')
    const clock = typeof adjudicate === 'function' ? undefined : adjudicate
    // A bare checkpoint needs no projection or event scan.
    const snapshot: WorldRoundSnapshot = {
      head,
      manifest,
      manifestHash: record.manifestHash,
      events:
        clock !== undefined && clock.due.length === 0 && clock.resolveElapsed === undefined
          ? []
          : store.readEventPrefix(address, head.headSeq),
      prior: clock ? undefined : store.readRoundAuthority(address, brandId(owner, 'TransactionId')),
    }
    let effects: (WorldRoundEffects & { intent?: Omit<CommitIntent, 'transactionId'> | undefined }) | undefined
    if (typeof adjudicate === 'function') {
      effects = await store.withExternalActionFence(
        address,
        lease.fencingToken,
        () => adjudicate(snapshot),
        input.adjudicatorHandlesAbort ? undefined : input.signal,
      )
    } else {
      if (head.eventHash !== adjudicate.previousHash) throw new Error('clock prefix changed before settlement')
      const { due, fromTime, time, resolveElapsed } = adjudicate
      const events: WorldEventDraft[] = []
      const prefix: RulebookEvent[] = [...snapshot.events]
      if (due.length) {
        for (const effect of due) {
          if ('change' in effect) {
            // A preceding proposal in this very batch can replace or remove a grant.
            if (
              effect.sources.some(source =>
                events.some(
                  row =>
                    (row.eventType === 'observation.remove' || row.eventType === 'observation.upsert') &&
                    (row.data as WorldJsonObject).id === source.sourceId,
                ),
              )
            )
              continue
            const draft = deferredDraft(effect.change)
            events.push(draft)
            prefix.push(draft)
            continue
          }
          const drafts = effect.resolve(prefix)
          if (drafts.some(draft => draft.eventType === deferredEvent))
            throw new TypeError('deferred work is owned by the core')
          events.push(...drafts)
          prefix.push(...drafts)
        }
      }
      const elapsedResult = resolveElapsed
        ? resolveElapsed(
            { head: snapshot.head, manifest: snapshot.manifest, manifestHash: snapshot.manifestHash, events: prefix },
            fromTime,
            time,
          )
        : undefined
      if (elapsedResult) {
        if (elapsedResult.events.some(draft => draft.eventType === deferredEvent))
          throw new TypeError('deferred work is owned by the core')
        events.push(...elapsedResult.events)
      }
      effects = {
        events,
        ...(elapsedResult?.allowedMovers ? { allowedMovers: elapsedResult.allowedMovers } : {}),
        ...(elapsedResult?.writeAuthority ? { writeAuthority: elapsedResult.writeAuthority } : {}),
        authority: { source: 'logical-time', fromTime, time, dueAt: due.map(effect => effect.dueAt) },
      }
    }
    input.signal?.throwIfAborted()
    if (!current(head)) throw new Error('branch runtime expired')
    if (effects === undefined) {
      store.assertRoundFence(address, lease.fencingToken, owner)
      return undefined
    }
    validateWorldRoundEffects(snapshot, effects, input.actorId)
    const roundId = brandId(owner, 'InteractionRoundId')
    const transactionId = brandId(owner, 'TransactionId')
    const control = testBoundaries()
    control?.beforeCommit()
    // Clock settlement has its own fenced transaction. Only the installed
    // private policy batch can carry a decision or reflection intent.
    if (internal === mindPolicyCommit && control?.operationCommitIntent && effects.intent)
      observeTest(control.operationCommitIntent, { ...effects.intent, transactionId })
    const commit = store.commitRound(
      {
        address,
        transactionId,
        roundId,
        expectedHeadSeq: head.headSeq,
        expectedTick: head.tick,
        nextTick: head.tick + 1,
        events: [
          ...effects.events,
          ...(clock?.advance ? [{ eventType: clockEvent, eventVersion: 1, data: { time: clock.time } }] : []),
          {
            eventType: 'world.tick-advanced',
            eventVersion: 1,
            data: { tick: head.tick + 1, ...(input.tickRoundId ? { roundId } : {}) },
          },
        ],
        outbox: typeof internal === 'object' ? internal.outbox : [],
        ...(input.captureCognition
          ? {
              cognitiveJobs: [
                ...new Set(
                  effects.events
                    .filter(event => event.eventType === 'observation.upsert')
                    .map(event => String(((event.data as WorldJsonObject).value as WorldJsonObject).observerId)),
                ),
              ].map(characterId => ({ characterId: brandId(characterId, 'CharacterId') })),
            }
          : {}),
        writerFencingToken: lease.fencingToken,
        correlationId: owner,
        authority: effects.authority,
      },
      effects.externalSettlement,
      clock ? clockCommit : typeof internal === 'object' ? internal.permission : internal,
    )
    try {
      await commit
    } catch (error) {
      // Only an exact local claim can return its original token after losing the commit acknowledgement.
      // Never retry the transaction, and never apply this recovery to an external dispatch.
      if (internal !== deferredCommit || effects.authority.op !== 'claim') throw error
      const entry = store.committedRound(address, transactionId)?.events[0]
      if (
        !entry ||
        entry.seq !== head.headSeq + 1 ||
        entry.previousHash !== head.eventHash ||
        entry.eventType !== deferredEvent ||
        entry.eventVersion !== effects.events[0]!.eventVersion ||
        hashWorldJson('deferred-claim', entry.data) !== hashWorldJson('deferred-claim', effects.events[0]!.data)
      )
        throw error
    }
    // Record the durable operation before testWrite can park or cancel at the frame boundary.
    committed?.()
    return { afterSeq: head.headSeq }
  } finally {
    leases.release(address, owner, lease.fencingToken)
  }
}

/** Validates pure adjudication data before the commit boundary. */
export function validateWorldRoundEffects(
  snapshot: WorldRoundSnapshot,
  effects: WorldRoundEffects,
  actorId?: string,
): void {
  if (actorId !== undefined && effects.authority.actorId !== actorId)
    throw new TypeError('round authority actor does not match its bound player')
  if (
    !Array.isArray(effects.events) ||
    !effects.authority ||
    typeof effects.authority !== 'object' ||
    Array.isArray(effects.authority)
  )
    throw new TypeError('round effects require events and an authority object')
  const allowed = new Set(snapshot.manifest.registries.events.definitions.map(row => `${row.name}@${row.version}`))
  for (const event of effects.events)
    if (!isRuntimeEvent(event) && !allowed.has(`${event.eventType}@${event.eventVersion}`))
      throw new TypeError('event is not declared by the world')
  const characters = new Set(snapshot.manifest.characters.map(row => String(row.characterId)))
  assertPhysicalEffects({
    manifest: snapshot.manifest,
    events: snapshot.events,
    drafts: effects.events,
    ...(effects.writeAuthority ? { writeAuthority: effects.writeAuthority } : {}),
    actorId: actorId,
    allowedMovers: effects.allowedMovers,
  })
  for (const event of effects.events) {
    if (event.eventType === PACK_UPGRADED_EVENT) throw new TypeError('pack upgrade is owned by the core')
    if (event.eventType === clockEvent) throw new TypeError('logical time is owned by the core')
    if (event.eventType === 'world.tick-advanced') throw new TypeError('round tick is owned by the core')
    if (
      event.eventType === 'action.resolved' &&
      actorId !== undefined &&
      (event.data as WorldJsonObject).actorId !== actorId
    )
      throw new TypeError('resolved action actor does not match its bound player')
    if (event.eventType === 'observation.upsert') {
      const observer = ((event.data as WorldJsonObject).value as WorldJsonObject | undefined)?.observerId
      if (typeof observer !== 'string' || !characters.has(observer))
        throw new TypeError('observation recipient is not a declared character')
    }
  }
}
