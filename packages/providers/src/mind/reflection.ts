import {
  hashCognitionRecordState,
  hashWorldJson,
  type CharacterId,
  type CharacterView,
  type CompiledWorldManifest,
  type KnownStatus,
  type CognitionProjectionRecord,
  type ContextSourceRef,
  type ReflectionOperation,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { nominateReflections, reflectionObject as object, type ReflectionConfig } from './reflection-triggers.ts'
import { parseReflection, reflectionCall, statuses, type Proposal } from './reflection-proposal.ts'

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

// Restrict text references to an unambiguous spoken address or a full name leading a clause.
// Short aliases often coincide with ordinary words. Require an explicit address for those.
function namedInSpeech(name: string, clauses: readonly string[]) {
  if (!name) return false
  return clauses.some(
    clause =>
      clause === '@' + name ||
      ([...name].length >= 3 &&
        (clause === name || (clause.startsWith(name) && /^\p{Script=Han}/u.test(clause.slice(name.length))))),
  )
}

function participants(
  row: Evidence,
  excerpt: string,
  characters: CompiledWorldManifest['characters'],
  self: CharacterId,
) {
  const content = object(row.kind === 'observation' ? object(row.value)?.content : row.value)
  const speech = object(content?.speech)
  const participants = new Set([
    content?.actorId,
    speech?.characterId,
    ...(Array.isArray(speech?.addresseeIds) ? speech.addresseeIds : []),
  ])
  const spoken = Array.isArray(speech?.segments)
    ? speech.segments
        .map(object)
        .filter(segment => segment?.type === 'speech')
        .map(segment => segment?.text)
    : [speech?.text]
  const clauses = spoken.flatMap(text =>
    typeof text === 'string' ? text.slice(0, excerpt.length).split(/[，,：:、。！？!?；;\s]+/u) : [],
  )
  return characters
    .filter(target => {
      if (target.characterId === self) return false
      if (participants.has(target.characterId) && excerpt.includes(JSON.stringify(target.characterId))) return true
      if (!excerpt.includes(target.name) || !namedInSpeech(target.name, clauses)) return false
      return !characters.some(
        other => other !== target && other.name.includes(target.name) && excerpt.includes(other.name),
      )
    })
    .map(target => ({ id: target.characterId, name: target.name }))
}

function selectEvidence(rows: readonly Evidence[], anchors: readonly number[]) {
  let remaining = 8_000
  const selected = new Map<number, { row: Evidence; excerpt: string }>()
  for (const row of [
    ...rows.filter(row => anchors.includes(row.seq)),
    ...rows.slice(0, 6),
    ...rows.slice(-14).reverse(),
    ...rows,
  ]) {
    if (selected.has(row.seq)) continue
    const excerpt = [...JSON.stringify(row.value)].slice(0, Math.min(900, remaining)).join('')
    remaining -= excerpt.length
    selected.set(row.seq, { row, excerpt })
    if (remaining < 60 || selected.size >= 28) break
  }
  return [...selected.values()].sort((a, b) => a.row.seq - b.row.seq)
}

// Reserve most of the window for the newest cognition. Old, unfinished goals can
// re-enter when an authorized source mentions them, and one rotates even without a word match.
function reviewWindow(
  records: readonly CognitionProjectionRecord[],
  evidence: readonly { excerpt: string }[],
  reflectionIndex: number,
  reviewedAt?: ReadonlyMap<string, number>,
) {
  const limit = 20
  const recent = records
    .filter(record => Object.hasOwn(statuses, record.kind))
    .sort((a, b) => b.validFromSeq - a.validFromSeq)
  if (recent.length <= limit) return recent
  const older = recent.slice(limit - 4).filter(record => {
    const status = object(record.value)?.status
    return record.kind === 'character-goal' && (status === 'active' || status === 'blocked')
  })
  if (!older.length) return recent.slice(0, limit)
  const text = evidence.map(row => row.excerpt).join('\n')
  const selected = new Set<CognitionProjectionRecord>()
  for (const record of older) {
    const value = object(record.value)!
    const objective = object(value.objective)?.value
    const mentions = (key: WorldJsonValue) => typeof key === 'string' && text.includes(JSON.stringify(key))
    if (
      mentions(record.id) ||
      (Array.isArray(value.targetKeys) && value.targetKeys.some(mentions)) ||
      (typeof objective === 'string' &&
        objective.trim().length > 0 &&
        text.includes(JSON.stringify(objective).slice(1, -1)))
    )
      selected.add(record)
    if (selected.size === 3) break
  }
  const last = (record: CognitionProjectionRecord) => reviewedAt?.get(record.sourceRef.sourceId) ?? 0
  older.sort((a, b) => last(a) - last(b) || a.validFromSeq - b.validFromSeq)
  selected.add(older[reflectionIndex % older.length]!)
  for (const record of recent) {
    if (selected.size === limit) break
    selected.add(record)
  }
  // Keep ordering, rendered records, edit grants, and revocation sources in lockstep.
  return recent.filter(record => selected.has(record))
}

function prepare(input: {
  id: CharacterId
  characters: CompiledWorldManifest['characters']
  name: string
  locationId: CharacterView['locationId']
  knownStatus: readonly KnownStatus[]
  rows: readonly Evidence[]
  anchors: readonly number[]
  records: readonly CognitionProjectionRecord[]
  reflectionIndex?: number
  reviewedAt?: ReadonlyMap<string, number>
  activeHabits: readonly { habitId: string; version: number; summary: string }[]
  retiredHabitIds: readonly string[]
  automaticHabits: boolean
}) {
  const { id, characters, name, locationId, knownStatus, rows, anchors, records, activeHabits, retiredHabitIds } = input
  const selected = selectEvidence(rows, anchors)
  if (!selected.length) return
  const evidence = selected.map(({ row, excerpt }) => ({ seq: row.seq, id: row.id, kind: row.kind, excerpt }))
  const truncate = (value: WorldJsonValue, length: number) => [...JSON.stringify(value)].slice(0, length).join('')
  const current = reviewWindow(records, evidence, input.reflectionIndex ?? 0, input.reviewedAt)
  const targetsByEvidence = new Map(
    selected.map(({ row, excerpt }) => [row.seq, participants(row, excerpt, characters, id)]),
  )
  const context = {
    activeHabits,
    retiredHabitIds,
    character: name,
    locationId,
    knownStatus: knownStatus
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

  return {
    context,
    call: reflectionCall(context, input.automaticHabits),
    evidence: evidence.map(row => basis(row.seq)!),
    cognitionSources: current.map(row => row.sourceRef),
    propose(output: unknown) {
      function cognitionOperations(updates: Proposal[]) {
        const operations: ReflectionOperation[] = []
        for (const proposal of updates) {
          const ref = basis(proposal.evidenceSeq)
          const previous = current.find(row => row.id === proposal.recordId && row.kind === proposal.kind)
          if (!ref || (proposal.recordId !== undefined && !previous)) return []
          if (
            proposal.kind === 'relationship-attitude' &&
            !(
              characters.some(row => row.characterId === proposal.target && row.characterId !== id) &&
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
          if (operations.some(row => row.kind === proposal.kind && row.recordId === recordId)) return []
          operations.push({
            operationId: 'operation:' + operations.length,
            kind: proposal.kind,
            recordId,
            expectedStateHash: previous
              ? hashCognitionRecordState(previous.kind, previous.id, id, previous.value)
              : null,
            basisRefs: [ref],
            value,
          })
        }
        return operations
      }
      const proposals = parseReflection(output)
      if (!proposals) return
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
        return [{ ...proposal, evidenceSeq }]
      })
      return { operations, habits }
    },
  }
}

export function reflectionPolicy(config: ReflectionConfig) {
  return {
    maxCallsPerCycle: config.maxCallsPerCycle,
    nominate: (input: Omit<Parameters<typeof nominateReflections>[0], 'config'>) =>
      nominateReflections({ ...input, config }),
    prepare,
  }
}
