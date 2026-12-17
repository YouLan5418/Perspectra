import type { LlmCall } from '@perspectra/sdk'
import {
  WorldError,
  brandId,
  hashCognitionRecordState,
  hashWorldJson,
  type CharacterId,
  type ContextSourceRef,
  type ReflectionOperation,
  type StoredWorldEvent,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { requireRuntimeManifest } from '@perspectra/core/kernel'
import {
  CharacterViewBuilder,
  CognitionProjectionRebuilder,
  type WorldStore,
  type WriterLeaseService,
} from '@perspectra/core/store'
import type { ExecutionCycleControl } from './execution-engine.ts'
import { beforeObservation, commitReflectionRound } from './world-round-execution.ts'
import {
  nominateReflections,
  reflectionObject as object,
  type ReflectionCandidate,
  type ReflectionConfig,
  type ReflectionOccurrence,
  type ReflectionStatus,
} from './reflection-triggers.ts'
import { parseReflection, reflectionCall, statuses, type Proposal } from './reflection-proposal.ts'
import { observationSource } from './deferred-work.ts'
import { reflectionHabits, habitChange } from './mind-policy.ts'
import { mindPolicyEvent, SettlementClosedError } from '../store/world-store.ts'

type Send = (
  id: CharacterId,
  call: LlmCall & { description: string },
  signal: AbortSignal,
  check: () => void,
) => Promise<unknown>

function state(
  proposal: Proposal,
  basisRefs: readonly ContextSourceRef[],
  previous?: WorldJsonObject,
): WorldJsonObject | undefined {
  const text = proposal.text.trim()
  const status = proposal.status
  const awareness = 'conscious'
  const strength = (key: string) => proposal.strengthPermille ?? previous?.[key] ?? 500
  if (!text || !(statuses[proposal.kind] as readonly string[]).includes(status)) return
  switch (proposal.kind) {
    case 'character-goal': {
      const objective = object(previous?.objective)
      return {
        objective: objective?.kind === 'registered' ? objective : { kind: 'narrative', value: text },
        priorityPermille: strength('priorityPermille'),
        awareness,
        status,
        parentGoalKey: previous?.parentGoalKey ?? null,
        targetKeys: previous?.targetKeys ?? [],
        blockerKeys: previous?.blockerKeys ?? [],
      }
    }
    case 'relationship-attitude':
      if (proposal.attitude && proposal.target)
        return {
          target: proposal.target,
          type: proposal.attitude,
          facet: text,
          intensityPermille: strength('intensityPermille'),
          confidencePermille: proposal.confidencePermille ?? previous?.confidencePermille ?? 500,
          awareness,
          status,
        }
      return
    case 'commitment':
      return {
        content: text,
        origin: previous?.origin ?? 'self_commitment',
        saliencePermille: strength('saliencePermille'),
        awareness,
        status,
      }
    case 'inner-tension':
      if (!proposal.counterpoint?.trim()) return
      return {
        title: text,
        pressurePermille: strength('pressurePermille'),
        awareness,
        status,
        poles: [
          {
            key: 'pursue',
            tendency: 'pursue',
            impulseText: text,
            strengthPermille: strength('pressurePermille'),
            awareness,
            basisRefs,
          },
          {
            key: 'avoid',
            tendency: 'avoid',
            impulseText: proposal.counterpoint.trim(),
            strengthPermille: strength('pressurePermille'),
            awareness,
            basisRefs,
          },
        ],
      }
    case 'open-loop':
      return {
        kind: previous?.kind ?? 'follow_up',
        summary: text,
        saliencePermille: strength('saliencePermille'),
        status,
      }
  }
}

interface Evidence {
  readonly seq: number
  readonly id: string
  readonly kind: string
  readonly value: WorldJsonValue
}

function selectEvidence(rows: readonly Evidence[], anchors: readonly number[]) {
  let remaining = 8_000
  const selected = new Map<number, { seq: number; id: string; kind: string; excerpt: string }>()
  for (const row of [
    ...rows.filter(row => anchors.includes(row.seq)),
    ...rows.slice(0, 6),
    ...rows.slice(-14).reverse(),
    ...rows,
  ]) {
    if (selected.has(row.seq)) continue
    const excerpt = [...JSON.stringify(row.value)].slice(0, Math.min(900, remaining)).join('')
    remaining -= excerpt.length
    selected.set(row.seq, { seq: row.seq, id: row.id, kind: row.kind, excerpt })
    if (remaining < 60 || selected.size >= 28) break
  }
  return [...selected.values()].sort((a, b) => a.seq - b.seq)
}

/** Host-only reflection uses one NPC's authorized projection and the existing execution budget. */
export async function settleReflections(input: {
  readonly store: WorldStore
  readonly leases: WriterLeaseService
  readonly address: WorldAddress
  readonly afterSeq: number
  readonly config: ReflectionConfig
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
  nominateReflections({ ...input, events, manifest, occurrences: input.occurrences?.(initialHead) ?? [] })
  const maximumCalls = Math.min(input.config.maxCallsPerCycle, input.remainingActivations)
  if (maximumCalls <= 0 || !input.pending.size) return initialHead
  const eventBySeq = new Map(events.map(event => [event.seq, event]))
  const records = new CognitionProjectionRebuilder(store).historyAt(address, initialHead)
  const viewBuilder = new CharacterViewBuilder(store)
  const truncate = (value: WorldJsonValue, length: number) => [...JSON.stringify(value)].slice(0, length).join('')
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
    const evidence = selectEvidence(
      [
        ...view.observations
          .filter(row => object(object(row.value)?.content)?.contentVisibility !== 'occurrence_only')
          .map(row => ({ seq: row.sourceSeq, id: row.id, kind: 'observation', value: row.value })),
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
      trigger.anchors,
    )
    if (!evidence.length) {
      input.pending.delete(id)
      continue
    }
    const current = records
      .filter(record => record.characterId === id && record.validToSeq === null && Object.hasOwn(statuses, record.kind))
      .sort((a, b) => b.validFromSeq - a.validFromSeq)
      .slice(0, 20)
    const targetsByEvidence = new Map(
      evidence.map(row => [
        row.seq,
        manifest.characters
          .filter(
            target =>
              target.characterId !== id &&
              (row.excerpt.includes(JSON.stringify(target.characterId)) ||
                (target.name.length >= 2 &&
                  row.excerpt.includes(target.name) &&
                  manifest.characters.every(
                    other => other === target || !other.name.includes(target.name) || !row.excerpt.includes(other.name),
                  ))),
          )
          .map(target => ({ id: target.characterId, name: target.name })),
      ]),
    )
    const { activeHabits, retiredHabitIds, sources } = reflectionHabits(input, events, id)
    const context = {
      activeHabits,
      retiredHabitIds,
      character: character.name,
      locationId: view.locationId,
      knownStatus: known(events, id)
        .filter(row => row.holderId === null || row.holderId === id)
        .slice(0, 16)
        .map(row =>
          JSON.stringify(row.value).length <= 150
            ? { ...row }
            : { ...row, value: truncate(row.value, 150), truncated: true },
        ),
      evidence: evidence.map(row => ({ ...row, people: targetsByEvidence.get(row.seq) ?? [] })),
      cognition: current.map(record => ({
        id: record.id,
        kind: record.kind,
        value: truncate(record.value, 350),
      })),
    }
    const contextHash = hashWorldJson('reflection-context', context)
    const receipt = { address, actorId: id, triggerSeq: trigger.triggerSeq, asOfWorldSeq: initialHead, contextHash }
    const receiptHash = hashWorldJson('reflection-context-receipt', receipt)
    const receiptId = 'context-receipt:' + receiptHash.slice(7)
    const basis = (seq: number): ContextSourceRef | undefined => {
      const row = evidence.find(entry => entry.seq === seq)
      return (
        row && {
          sourceKind: row.kind,
          sourceId: row.id,
          sourceSeq: seq,
          sourceHash: hashWorldJson('reflection-evidence', row),
        }
      )
    }
    const contextSources = [...evidence.map(row => basis(row.seq)!), ...current.map(row => row.sourceRef), ...sources]
    function cognitionOperations(updates: Proposal[]) {
      const operations: ReflectionOperation[] = []
      for (const proposal of updates) {
        const ref = basis(proposal.evidenceSeq)
        const previous = current.find(row => row.id === proposal.recordId && row.kind === proposal.kind)
        if (!ref || (proposal.recordId !== undefined && !previous)) return []
        if (
          proposal.kind === 'relationship-attitude' &&
          !(
            manifest.characters.some(row => row.characterId === proposal.target && row.characterId !== id) &&
            (previous
              ? object(previous.value)?.target === proposal.target
              : targetsByEvidence.get(proposal.evidenceSeq)?.some(target => target.id === proposal.target))
          )
        )
          return []
        const value = state(proposal, [ref], object(previous?.value))
        if (!value) return []
        const recordId =
          previous?.id ??
          'reflection:' +
            hashWorldJson('reflection-record', {
              id,
              kind: proposal.kind,
              text: proposal.text.trim(),
              target: proposal.target ?? null,
            }).slice(7)
        if (
          operations.some(row => row.kind === proposal.kind && row.recordId === recordId) ||
          (!previous && records.some(row => row.kind === proposal.kind && row.id === recordId))
        )
          return []
        operations.push({
          operationId: 'operation:' + operations.length,
          kind: proposal.kind,
          recordId,
          expectedStateHash: previous ? hashCognitionRecordState(previous.kind, previous.id, id, previous.value) : null,
          basisRefs: [ref],
          value: {
            ...value,
            basisRefs: [ref],
            source: {
              sourceKind: 'context_receipt',
              sourceId: receiptId,
              sourceSeq: initialHead,
              sourceHash: receiptHash,
            },
          },
        })
      }
      return operations
    }
    let rebased = false
    const result = await control.activate(id, async signal => {
      const skipped = { status: 'abstained', controlledCommitted: false, publicationCommitted: false } as const
      let output: unknown
      const limited = AbortSignal.any([signal, AbortSignal.timeout(25_000)])
      if (limited.aborted || !fresh()) return { ...skipped, calls: 0 }
      try {
        sent++
        output = await input.send(id, reflectionCall(context, input.automaticHabits), limited, () => {
          limited.throwIfAborted()
          if (!fresh()) throw new Error('reflection context expired')
        })
      } catch {
        return { ...skipped, calls: 1 }
      }
      if (limited.aborted || !currentRuntime(prefix)) return { ...skipped, calls: 1 }
      const proposals = parseReflection(output)
      if (!proposals) return { ...skipped, calls: 1 }
      const operations = cognitionOperations(proposals.updates)
      const habits = proposals.habits.flatMap(({ evidenceSeq, ...proposal }) => {
        const row = evidence.find(entry => entry.seq === evidenceSeq && entry.kind === 'observation')
        const prior = activeHabits.find(entry => entry.habitId === proposal.habitId)
        if (
          !row ||
          !proposal.summary.trim() ||
          !proposal.habitId.trim() ||
          retiredHabitIds.includes(proposal.habitId) ||
          proposal.version !== (prior?.version ?? 0) + 1
        )
          return []
        const ref = observationSource(eventBySeq.get(row.seq)!)
        if (ref.sourceId !== row.id) return []
        return [{ ...proposal, actorId: id, sourceRefs: [ref] }]
      })
      if (!operations.length && !habits.length) return { ...skipped, calls: 1 }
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
            const changes = habits.flatMap(habit => habitChange(snapshot, revoked, habit) ?? [])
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
              authority: {
                source: 'character-reflection',
                contextReceipt: {
                  ...receipt,
                  id: receiptId,
                  hash: receiptHash,
                  evidence: evidence.map(row => basis(row.seq)!),
                },
                policyReceipt: { ...policy, hash: policyReceiptHash },
              },
            }
          },
        )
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
      }
      return { ...skipped, calls: 1 }
    })
    if (!result.calls || !fresh()) return expectedHead
    input.pending.delete(id)
    input.lastAttempted.set(id, initialHead)
    // Rebuild any remaining actors from the next cycle's prefix after another writer changed policies.
    if (rebased) return expectedHead
  }
  return expectedHead
}
