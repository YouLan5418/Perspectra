import { observeTest, testBoundaries } from './experiment-boundaries.ts'
import type { LlmCall } from '@perspectra/sdk'
import {
  WorldError,
  brandId,
  type CharacterView,
  type CompiledWorldManifest,
  type KnownStatus,
  type CognitionProjectionRecord,
  hashWorldJson,
  type CharacterId,
  type ContextSourceRef,
  type ReflectionOperation,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { currentSceneDecisionStates, sceneObserverIds, requireRuntimeManifest } from '@perspectra/core/kernel'
import {
  CharacterViewBuilder,
  CognitionProjectionRebuilder,
  type WorldStore,
  type WriterLeaseService,
} from '@perspectra/core/store'
import type { ExecutionCycleControl } from './execution-engine.ts'
import { beforeObservation, commitReflectionRound } from './world-round-execution.ts'
import { extendSources } from '../store/projection.ts'
import { observationSource } from './deferred-work.ts'
import { reflectionHabits, visiblePolicies, habitChange, type Habit } from './mind-policy.ts'
import { mindPolicyEvent, SettlementClosedError } from '../store/world-store.ts'

type Send = (
  id: CharacterId,
  call: LlmCall & { description: string },
  signal: AbortSignal,
  check: () => void,
  asOfWorldSeq: number,
  context: WorldJsonObject,
) => Promise<unknown>

export interface ReflectionCandidate {
  readonly triggerSeq: number
  readonly afterSeq: number
  readonly anchors: readonly number[]
}
export interface ReflectionOccurrence {
  readonly key: string
  readonly seq: number
  readonly witnesses: readonly { readonly id: string; readonly seq: number }[]
}
export type ReflectionStatus = (events: readonly StoredWorldEvent[], actor: CharacterId) => readonly KnownStatus[]

interface Evidence {
  readonly seq: number
  readonly id: string
  readonly kind: string
  readonly value: WorldJsonValue
}

const object = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as WorldJsonObject) : undefined

interface ReflectionPolicy {
  maxCallsPerCycle: number
  nominate: (input: {
    readonly events: readonly StoredWorldEvent[]
    readonly afterSeq: number
    readonly revoked: ReadonlySet<number>
    readonly presentActors: (seq: number) => readonly CharacterId[]
    readonly manifest: CompiledWorldManifest
    readonly knownStatus?: ReflectionStatus
    readonly occurrences: readonly ReflectionOccurrence[]
    readonly lastAttempted: ReadonlyMap<CharacterId, number>
    readonly pending: Map<CharacterId, ReflectionCandidate>
  }) => void
  prepare: (input: {
    id: CharacterId
    characters: CompiledWorldManifest['characters']
    name: string
    locationId: CharacterView['locationId']
    knownStatus: readonly KnownStatus[]
    rows: readonly Evidence[]
    anchors: readonly number[]
    records: readonly CognitionProjectionRecord[]
    reflectionIndex: number
    reviewedAt: ReadonlyMap<string, number>
    activeHabits: readonly { habitId: string; version: number; summary: string }[]
    retiredHabitIds: readonly string[]
    automaticHabits: boolean
  }) =>
    | {
        context: WorldJsonObject
        call: Parameters<Send>[1]
        evidence: readonly ContextSourceRef[]
        cognitionSources: readonly ContextSourceRef[]
        propose: (output: unknown) =>
          | {
              operations: ReflectionOperation[]
              habits: readonly (Omit<Habit, 'actorId' | 'sourceRefs'> & { evidenceSeq: number })[]
            }
          | undefined
      }
    | undefined
}

// Read only receipts for the actor's live grants. One reflection can emit several
// events sharing a single receipt. Stop as soon as all selected grants are known.
function lastReviews(reflections: readonly StoredWorldEvent[], wanted: Set<string>) {
  const last = new Map<string, number>()
  // Each window reserves at least one rotating slot. Treat a grant absent
  // throughout a full pass as unseen instead of scanning the entire archive.
  let receipts = wanted.size
  let previous: number | undefined
  for (let i = reflections.length - 1; i >= 0 && wanted.size && receipts > 0; i--) {
    const data = object(reflections[i]!.data)
    const through = data?.contextThroughSeq
    if (typeof through !== 'number' || through === previous || !Array.isArray(data?.contextSources)) continue
    previous = through
    receipts--
    for (const source of data.contextSources) {
      const ref = object(source)
      if (ref?.sourceKind === 'world_event' && typeof ref.sourceId === 'string' && wanted.delete(ref.sourceId))
        last.set(ref.sourceId, through)
    }
  }
  return last
}

/** Host-only reflection uses one NPC's authorized projection and the existing execution budget. */
export async function settleReflections(input: {
  readonly store: WorldStore
  readonly leases: WriterLeaseService
  readonly address: WorldAddress
  readonly afterSeq: number
  readonly policy: ReflectionPolicy
  readonly pending: Map<CharacterId, ReflectionCandidate>
  readonly lastAttempted: Map<CharacterId, number>
  readonly remainingActivations: number
  readonly automaticHabits?: boolean
  readonly knownStatus?: ReflectionStatus
  readonly occurrences?: (through: number) => readonly ReflectionOccurrence[]
  readonly control: ExecutionCycleControl
  readonly send: Send
}): Promise<number> {
  const { store, address, control } = input
  const currentRuntime = store.runtimeGuard(address, control.signal)
  if (!currentRuntime()) return input.afterSeq
  const settlement = beforeObservation(input)
  if (settlement) await settlement
  if (!currentRuntime()) return input.afterSeq
  const prefix = store.head(address)
  const initialHead = prefix.headSeq
  const manifest = requireRuntimeManifest(store, address).manifest
  const events = store.readEventPrefix(address, initialHead)
  // Policy-only reflections also advance the durable per-character evidence cursor.
  const existing = events.filter(
    event =>
      event.eventType === 'character.reflect' ||
      (event.eventType === mindPolicyEvent && typeof object(event.data)?.contextThroughSeq === 'number'),
  )
  for (const event of existing) {
    const data = object(event.data)
    if (typeof data?.actorId !== 'string' || typeof data.contextThroughSeq !== 'number') continue
    const actor = data.actorId as CharacterId
    if (data.contextThroughSeq > (input.lastAttempted.get(actor) ?? 0))
      input.lastAttempted.set(actor, data.contextThroughSeq)
  }
  const players = new Set(manifest.playerBindings.map(row => row.characterId))
  input.policy.nominate({
    events,
    manifest,
    afterSeq: input.afterSeq,
    pending: input.pending,
    lastAttempted: input.lastAttempted,
    ...(input.knownStatus ? { knownStatus: input.knownStatus } : {}),
    occurrences: input.occurrences?.(initialHead) ?? [],
    revoked: extendSources(events).revoked,
    presentActors(seq) {
      const prefix = seq === events.at(-1)?.seq ? events : events.filter(event => event.seq <= seq)
      return currentSceneDecisionStates(prefix)
        .filter(scene => scene.lifecycle === 'active' && scene.participantIds.some(id => players.has(id)))
        .flatMap(scene => sceneObserverIds(prefix, scene))
    },
  })
  const maximumCalls = Math.min(input.policy.maxCallsPerCycle, input.remainingActivations)
  if (maximumCalls <= 0 || !input.pending.size) return initialHead
  const eventBySeq = new Map(events.map(event => [event.seq, event]))
  const { records, recordId } = new CognitionProjectionRebuilder(store).reflectionSnapshotAt(address, initialHead)
  const viewBuilder = new CharacterViewBuilder(store)
  const known = (before: readonly StoredWorldEvent[], id: CharacterId) => input.knownStatus?.(before, id) ?? []
  let sent = 0
  let expectedHead = initialHead
  const fresh = () => currentRuntime(prefix) && store.head(address).headSeq === expectedHead
  for (const [id, trigger] of input.pending) {
    if (sent >= maximumCalls || !fresh()) return expectedHead
    const character = manifest.characters.find(row => row.characterId === id)
    const reflections = existing.filter(event => object(event.data)?.actorId === id)
    if (
      !character ||
      manifest.playerBindings.some(row => row.characterId === id) ||
      reflections.some(event => object(event.data)?.triggerSeq === trigger.triggerSeq) ||
      trigger.triggerSeq <= (input.lastAttempted.get(id) ?? 0)
    ) {
      input.pending.delete(id)
      continue
    }
    const previousPrefix = object(reflections.at(-1)?.data)?.contextThroughSeq
    const afterSeq = typeof previousPrefix === 'number' ? previousPrefix : 0
    const view = viewBuilder.rebuildAt(address, id, initialHead)
    if (view.lifecycleState !== 'active') {
      input.pending.delete(id)
      continue
    }
    const relevantStatuses = trigger.anchors.flatMap((seq): Evidence[] => {
      if (eventBySeq.get(seq)?.eventType !== 'status.updated') return []
      const before = known(
        events.filter(row => row.seq < seq),
        id,
      )
      const after = known(
        events.filter(row => row.seq <= seq),
        id,
      )
      const changes = after.flatMap(entry => {
        const previous = before.find(old => old.key === entry.key && old.holderId === entry.holderId)
        if (!entry.current || (previous?.current && JSON.stringify(previous.value) === JSON.stringify(entry.value)))
          return []
        return [{ ...entry, ...(previous ? { previous: previous.value } : {}) }]
      })
      return changes.length
        ? [
            {
              seq,
              id: 'known-status:' + seq,
              kind: 'known_status',
              value: changes.map(row => ({ ...row })),
            },
          ]
        : []
    })
    const live = records.filter(record => record.characterId === id && record.validToSeq === null)
    const policies = visiblePolicies(input, events, id)
    const wanted = new Set<string>()
    if (live.length > 20) for (const row of live) if (row.kind === 'character-goal') wanted.add(row.sourceRef.sourceId)
    if (policies.length > 20)
      for (const [, row] of policies) if (row.status === 'active') wanted.add('event:' + row.sourceSeq)
    const observations = view.observations.filter(
      row => object(object(row.value)?.content)?.contentVisibility !== 'occurrence_only',
    )
    // No-op replies write no receipt. Advance within the unsettled, authorized
    // evidence interval without introducing an extra clock or a synthetic event.
    const preceding = (row: { sourceSeq: number }) => row.sourceSeq > afterSeq && row.sourceSeq < trigger.triggerSeq
    let reflectionIndex = 0
    if (wanted.size) {
      for (const row of observations) if (preceding(row)) reflectionIndex++
      for (const row of view.selfObservations) if (preceding(row)) reflectionIndex++
    }
    const reviewedAt = lastReviews(reflections, wanted)
    const { activeHabits, retiredHabitIds, sources } = reflectionHabits(policies, events, reflectionIndex, reviewedAt)
    // Bind the grant to the mode used when asking this character, before the model call.
    const automaticHabits = input.automaticHabits === true
    const prepared = input.policy.prepare({
      id,
      characters: manifest.characters,
      name: character.name,
      locationId: view.locationId,
      knownStatus: known(events, id),
      records: live,
      reflectionIndex,
      reviewedAt,
      activeHabits,
      retiredHabitIds,
      automaticHabits,
      rows: [
        ...observations.map(row => ({ seq: row.sourceSeq, id: row.id, kind: 'observation', value: row.value })),
        ...view.selfObservations.map(row => ({
          seq: row.sourceSeq,
          id: row.observationId,
          kind: 'self_observation',
          value: row.content,
        })),
        ...relevantStatuses,
      ]
        .filter(row => row.seq > afterSeq && (row.seq > trigger.afterSeq || trigger.anchors.includes(row.seq)))
        .sort((a, b) => a.seq - b.seq),
      anchors: trigger.anchors,
    })
    if (!prepared) {
      input.pending.delete(id)
      continue
    }
    const { context, evidence, cognitionSources } = prepared
    const contextHash = hashWorldJson('reflection-context', context)
    const receipt = { address, actorId: id, triggerSeq: trigger.triggerSeq, asOfWorldSeq: initialHead, contextHash }
    const receiptHash = hashWorldJson('reflection-context-receipt', receipt)
    const receiptId = 'context-receipt:' + receiptHash.slice(7)
    const contextSources = [...evidence, ...cognitionSources, ...sources]
    let rebased = false
    const gate = testBoundaries()
    let settlement: 'answered' | 'abstained' | 'rejected' | 'invalid_output' | 'stale' | 'interrupted' | 'failed' =
      'failed'
    let submitted = false
    const result = await control.activate(id, async signal => {
      const skipped = { status: 'abstained', controlledCommitted: false, publicationCommitted: false } as const
      let output: unknown
      const limited = AbortSignal.any([signal, gate?.timeout(25_000, signal) ?? AbortSignal.timeout(25_000)])
      if (limited.aborted || !fresh()) return { ...skipped, calls: 0 }
      try {
        sent++
        output = await input.send(
          id,
          prepared.call,
          limited,
          () => {
            limited.throwIfAborted()
            if (!fresh()) throw new Error('reflection context expired')
          },
          initialHead,
          prepared.context,
        )
      } catch {
        if (limited.aborted) settlement = 'interrupted'
        return { ...skipped, calls: 1 }
      }
      if (limited.aborted || !currentRuntime(prefix)) {
        settlement = limited.aborted ? 'interrupted' : 'stale'
        return { ...skipped, calls: 1 }
      }
      submitted = true
      const proposals = prepared.propose(output)
      if (!proposals) {
        settlement = 'invalid_output'
        return { ...skipped, calls: 1 }
      }
      const source = {
        sourceKind: 'context_receipt',
        sourceId: receiptId,
        sourceSeq: initialHead,
        sourceHash: receiptHash,
      }
      const operations: ReflectionOperation[] = []
      for (const op of proposals.operations) {
        const key = recordId(id, op.kind, op.recordId, op.expectedStateHash)
        if (
          !key ||
          operations.some(row => row.operationId === op.operationId || (row.kind === op.kind && row.recordId === key))
        ) {
          operations.length = 0
          break
        }
        operations.push({ ...op, recordId: key, value: { ...op.value, basisRefs: op.basisRefs, source } })
      }
      const habits = proposals.habits.flatMap(({ evidenceSeq, ...proposal }) => {
        const row = evidence.find(entry => entry.sourceSeq === evidenceSeq && entry.sourceKind === 'observation')
        if (!row) return []
        const ref = observationSource(eventBySeq.get(row.sourceSeq)!)
        if (ref.sourceId !== row.sourceId) return []
        return [{ ...proposal, actorId: id, sourceRefs: [ref] }]
      })
      if (!operations.length && !habits.length) {
        if (gate?.decisionSettled) {
          const data = object(output)
          settlement = [data?.updates, data?.habitProposals].some(items => Array.isArray(items) && items.length)
            ? 'rejected'
            : 'abstained'
        }
        return { ...skipped, calls: 1 }
      }
      const owner = 'reflection:' + receiptHash.slice(7)
      try {
        const committed = await commitReflectionRound(
          { store, leases: input.leases, address, owner, signal: limited },
          snapshot => {
            if (!currentRuntime(prefix) || snapshot.prior) return
            const revoked = store.revokedSources(address, snapshot.head.headSeq)
            if (contextSources.some(ref => revoked.has(ref.sourceSeq))) return
            // Policy-only drift can be resolved per id. Other changes require a new evidence window.
            if (
              snapshot.events
                .slice(expectedHead)
                .some(event => event.eventType !== mindPolicyEvent && event.eventType !== 'world.tick-advanced')
            )
              return
            rebased = snapshot.head.headSeq !== expectedHead
            if (rebased && !habits.length) return
            const changes = habits.flatMap(habit => habitChange(snapshot, revoked, habit, automaticHabits) ?? [])
            if (!operations.length && !changes.length) {
              // Consume this attempt even when all requested ids lost the version race.
              expectedHead = snapshot.head.headSeq
              return
            }
            const policy = {
              actorId: id,
              contextReceiptId: receiptId,
              operationHashes: operations.map(operation => hashWorldJson('reflection-operation', operation)),
              ...(changes.length
                ? { habitHashes: changes.map(change => hashWorldJson('reflection-habit', change)) }
                : {}),
            }
            const policyReceiptHash = hashWorldJson('reflection-policy-receipt', policy)
            const provenance = {
              contextReceiptId: receiptId,
              policyReceiptHash,
              triggerSeq: trigger.triggerSeq,
              contextThroughSeq: initialHead,
              contextSources,
            }
            return {
              cognition: operations.length ? { actorId: id, ...provenance, operations } : undefined,
              habits: changes.map(change => ({ ...change, ...provenance })),
              ...(gate?.operationCommitIntent && {
                intent: {
                  actorId: id,
                  source: 'reflection' as const,
                  opKind: 'reflection' as const,
                  reflection: {
                    operationIds: operations.map(op => op.operationId),
                    recordIds: operations.map(op => op.recordId),
                    habits: changes.map(({ habitId, version }) => ({ habitId, version })),
                  },
                },
              }),
              authority: {
                source: 'character-reflection',
                contextReceipt: {
                  ...receipt,
                  id: receiptId,
                  hash: receiptHash,
                  evidence,
                },
                policyReceipt: { ...policy, hash: policyReceiptHash },
              },
            }
          },
        )
        settlement = committed ? 'answered' : 'rejected'
        if (committed && currentRuntime())
          expectedHead = store.committedRound(address, brandId(owner, 'TransactionId'))!.headSeq
      } catch (error) {
        if (
          error !== limited.reason &&
          !(error instanceof SettlementClosedError) &&
          !(error instanceof Error && error.message === 'branch runtime expired' && !currentRuntime()) &&
          !(error instanceof WorldError && error.envelope.errorCode === 'WRITER_LEASE_LOST')
        )
          throw error
        settlement = limited.aborted ? 'interrupted' : 'stale'
      }
      return { ...skipped, calls: 1 }
    })
    // This point is outside both the activation slot and the writer lease.
    // A reflection proposal can be rejected by policy or committed in its
    // own world frame; receiving the model output is too early to observe it.
    if (result.calls && gate?.decisionSettled)
      observeTest(gate.decisionSettled, {
        actorId: id,
        source: 'reflection',
        status: settlement,
        submitted,
      })
    const observed = result.calls && gate?.afterReflection?.(id)
    if (observed) await observed
    if (!result.calls || !fresh()) return expectedHead
    input.pending.delete(id)
    input.lastAttempted.set(id, initialHead)
    // Rebuild any remaining actors from the next cycle's prefix after another writer changed policies.
    if (rebased) return expectedHead
  }
  return expectedHead
}
