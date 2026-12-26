import { retryStimuli } from './attention.ts'
import { executableHabits, movementActors } from './mind-policy.ts'
import { projectionOperation } from '../store/projection.ts'
import { publicationSegments } from '@perspectra/sdk/contracts'
import {
  brandId,
  isJsonObject,
  type CharacterId,
  type WorldAddress,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type {
  ActivationLimits,
  OpportunityScheduleLimits,
  SchedulerObservation,
  SchedulerTurnOptions,
  SchedulerRound,
  WorldReader,
  WakeupSource,
  WakeupCandidate,
  PluginFault,
} from '@perspectra/sdk'
import type { WorldStore } from '@perspectra/core/store'
import { currentLocation } from '@perspectra/core/kernel'
import type { CharacterTurn, CharacterTurnResult } from './character-turn.ts'
import { isPluginFault, PluginFaultError } from '@perspectra/core/runtime'

/** Only `run` is used, so a Host may observe which roles are being processed. */
export type ActivationTurn = Pick<CharacterTurn, 'run'>

// Mount-local scheduling hints only. Never cache message contents or create a
// second activation. A later eligible turn may receive its own live contact.
export type SceneContacts = {
  pending: Map<CharacterId, Set<number>>
  seen: Set<number>
  priority: (content: WorldJsonObject, observer: CharacterId) => number
}

export function rememberContact(
  contacts: SceneContacts,
  seq: number,
  value: WorldJsonObject,
  hasRoute: (id: CharacterId) => boolean,
) {
  const { content, observerId } = value
  const id = observerId as CharacterId
  if (
    !isJsonObject(content) ||
    content.status !== 'accepted' ||
    content.actionType !== 'speak' ||
    contacts.pending.get(id)?.has(seq) ||
    !contacts.priority(content, id) ||
    !hasRoute(id)
  )
    return
  if (!contacts.pending.has(id)) contacts.pending.set(id, new Set())
  contacts.pending.get(id)!.add(seq)
}

export function pendingContacts(
  { store, address }: Pick<SchedulerRoundInput, 'store' | 'address'>,
  id: CharacterId,
  pending: SceneContacts['pending'],
  movementOwners?: ReadonlySet<CharacterId>,
  through = Infinity,
) {
  const seqs = pending.get(id)
  if (!seqs?.size) return []
  const earlier = [...seqs].filter(seq => seq <= through).sort((a, b) => a - b)
  const first = earlier[0]
  if (first === undefined) return []
  const revoked = store.revokedSources(address)
  const events = store.readEventPrefix(address)
  // The usual history survives a withdrawn route. Only an actor still at
  // risk of automatic movement needs the previous contact as a new stimulus.
  if (!(movementOwners ?? movementActors(executableHabits({ store, address }, events))).has(id)) return []
  const place = currentLocation(events, id)
  if (!place) return []
  // Returning to the same room does not reopen the original conversation.
  const departed = new Map<string, number>()
  for (let i = first; i < events.length; i++) {
    const row = events[i]!
    if (row.eventType !== 'character.moved' && row.eventType !== 'character.lifecycle-changed') continue
    departed.set(String((row.data as WorldJsonObject).characterId), row.seq)
  }
  return earlier.filter(seq => {
    const data = events[seq - 1]?.data
    if (revoked.has(seq) || !isJsonObject(data) || !isJsonObject(data.value)) return false
    const { observerId, content } = data.value
    if (observerId !== id || !isJsonObject(content) || typeof content.actorId !== 'string') return false
    const speaker = content.actorId
    return (
      (departed.get(id) ?? 0) < seq && (departed.get(speaker) ?? 0) < seq && currentLocation(events, speaker) === place
    )
  })
}

export interface ExecutionSchedulerRound extends Omit<SchedulerRound, 'turn'> {
  /** Internal rebinding for settlement reactions, without replaying old autonomous nominations. */
  forReactions(afterSeq: number): ExecutionSchedulerRound
  validateTurn(id: CharacterId, options: SchedulerTurnOptions): void
  turn(
    id: CharacterId,
    options: SchedulerTurnOptions & Pick<NonNullable<Parameters<CharacterTurn['run']>[1]>, 'onProgress'>,
  ): Promise<CharacterTurnResult>
}

export interface SchedulerRoundInput {
  readonly contacts?: SceneContacts
  readonly validateTurn?: (id: CharacterId, options: SchedulerTurnOptions) => void
  readonly phase?: SchedulerRound['phase']
  readonly activity?: SchedulerRound['activity']
  readonly store: WorldStore
  readonly address: WorldAddress
  readonly turn: ActivationTurn
  readonly afterSeq: number
  readonly characterIds: readonly CharacterId[]
  readonly signal: AbortSignal
  readonly limits: ActivationLimits
  readonly allowConcurrent: boolean
  readonly world: WorldReader
  readonly presentCharacterIds?: () => readonly CharacterId[]
  readonly locationId?: (characterId: CharacterId) => string | null
  readonly initialCounts?: ReadonlyMap<CharacterId, number>
  /** Policy hints only. All sources use the one bound CharacterTurn. */
  readonly opportunityLimits?: OpportunityScheduleLimits
  readonly wakeupSources?: readonly WakeupSource[]
  readonly onWakeupWarning?: (fault: PluginFault) => void
  readonly isCoreError?: (error: unknown) => boolean
}

/** What a scheduler may do with one round. It names observations by sequence, so a character's stimulus
 * can only ever be that character's own. */
export function createSchedulerRound(input: SchedulerRoundInput): ExecutionSchedulerRound {
  const { store, address } = input
  const sourceIds = (input.wakeupSources ?? []).map(source => source.id)
  if (sourceIds.some(id => !id.trim()) || new Set(sourceIds).size !== sourceIds.length)
    throw new TypeError('WAKEUP_SOURCE_ID_INVALID')
  const delivered = new Set<CharacterId>()
  let floor = input.afterSeq
  let indexed = floor
  let wakeupCandidates: readonly WakeupCandidate[] | undefined
  const seen = new Map<string, { seq: number; value: WorldJsonObject; sceneReaction: boolean }>()
  const refresh = (afterSeq = floor) => {
    if (afterSeq < floor) {
      seen.clear()
      floor = indexed = afterSeq
    }
    const head = store.head(address).headSeq
    if (indexed === head) return head
    const events = store.readEventsRange(address, indexed, head, ['observation.upsert', 'observation.remove'])
    let actors: Set<CharacterId> | undefined
    const hasRoute = (id: CharacterId) => {
      actors ??= movementActors(executableHabits(input, store.readEventPrefix(address, head)))
      return actors.has(id)
    }
    for (const event of events) {
      const { id, operation } = projectionOperation(event)!
      seen.delete(id)
      if (operation === 'remove') continue
      const data = event.data as WorldJsonObject
      // An aborted or failed cycle may never reach habit settlement.
      if (input.contacts && event.seq > input.afterSeq && data.sceneReaction !== false)
        rememberContact(input.contacts, event.seq, data.value as WorldJsonObject, hasRoute)
      seen.set(id, {
        seq: event.seq,
        value: data.value as WorldJsonObject,
        sceneReaction: data.sceneReaction !== false,
      })
    }
    indexed = head
    wakeupCandidates = undefined
    return head
  }
  const read = (afterSeq: number, throughSeq: number) => {
    refresh(afterSeq)
    return [...seen.values()].filter(row => row.seq > afterSeq && row.seq <= throughSeq)
  }
  const stimulusFor = (id: CharacterId, options: SchedulerTurnOptions) =>
    options.stimulusSeqs.map(seq => {
      if (!Number.isSafeInteger(seq) || seq < 1)
        throw new TypeError('observation reference must be a positive safe integer')
      refresh(seq - 1)
      const value = [...seen.values()].find(row => row.seq === seq && row.value.observerId === id)?.value
      if (value?.observerId !== id) throw new TypeError(`observation ${seq} does not belong to ${id}`)
      // An activity can receive an event as background. Retain the identity of the authorized
      // observation until the model renderer knows which history rows it will actually send.
      return input.phase === 'activity' &&
        typeof (value.content as WorldJsonObject | undefined)?.eventNotice === 'string'
        ? { ...value, sourceSeq: seq }
        : value
    })
  // Activities have a moving legal participant and supply their own turn validator.
  const roster = new Set(input.characterIds)
  const validateParticipant = (id: CharacterId, options: SchedulerTurnOptions) => {
    input.validateTurn?.(id, options)
    if (!(input.phase === 'activity' && input.validateTurn) && !roster.has(id)) {
      throw new TypeError('character is not in this scheduler round')
    }
  }
  const validateTurn = (id: CharacterId, options: SchedulerTurnOptions) => {
    validateParticipant(id, options)
    stimulusFor(id, options)
  }
  return {
    forReactions: afterSeq => {
      const {
        opportunityLimits: _limits,
        wakeupSources: _sources,
        initialCounts: _counts,
        activity: _activity,
        ...reaction
      } = input
      return createSchedulerRound({ ...reaction, phase: 'scene', afterSeq })
    },
    validateTurn,
    phase: input.phase ?? 'scene',
    characterIds: input.characterIds,
    afterSeq: input.afterSeq,
    signal: input.signal,
    limits: input.limits,
    allowConcurrent: input.allowConcurrent,
    world: input.world,
    wakeups: () => {
      input.signal.throwIfAborted()
      const throughSeq = refresh()
      if (wakeupCandidates !== undefined) return structuredClone(wakeupCandidates)
      const observations = read(input.afterSeq, throughSeq).map(({ seq, value }) => ({
        seq,
        characterId: brandId(String(value.observerId), 'CharacterId'),
        substantive: true,
      }))
      const merged = new Map<CharacterId, WakeupCandidate>()
      for (const source of input.wakeupSources ?? []) {
        let nominations
        try {
          nominations = source.nominate(
            structuredClone({ afterSeq: input.afterSeq, throughSeq, characterIds: input.characterIds, observations }),
          )
          if (!Array.isArray(nominations)) {
            if (nominations && typeof Reflect.get(nominations, 'then') === 'function')
              void Promise.resolve(nominations).catch(() => {})
            throw new TypeError('WAKEUP_RESULT_INVALID')
          }
          // Validate this source completely before accepting any of its contribution.
          for (const nomination of nominations) {
            if (
              !nomination ||
              !input.characterIds.includes(nomination.characterId) ||
              !Array.isArray(nomination.stimulusSeqs) ||
              !Number.isSafeInteger(nomination.opportunities ?? 1) ||
              (nomination.opportunities ?? 1) < 1
            )
              throw new TypeError('WAKEUP_NOMINATION_INVALID')
            for (const seq of nomination.stimulusSeqs)
              if (
                !Number.isSafeInteger(seq) ||
                seq <= input.afterSeq ||
                seq > throughSeq ||
                !observations.some(
                  observation => observation.seq === seq && observation.characterId === nomination.characterId,
                )
              )
                throw new TypeError('WAKEUP_STIMULUS_NOT_OWNED')
          }
        } catch (error) {
          if (
            (input.signal.aborted && error === input.signal.reason) ||
            (input.isCoreError?.(error) && !isPluginFault(error))
          )
            throw error
          const fault = isPluginFault(error) ? error : new PluginFaultError(source.id, 'nominate', true)
          if (!isPluginFault(error)) console.error(fault.message)
          input.onWakeupWarning?.(fault)
          continue
        }
        for (const nomination of nominations) {
          const previous = merged.get(nomination.characterId)
          merged.set(nomination.characterId, {
            characterId: nomination.characterId,
            stimulusSeqs: [...new Set([...(previous?.stimulusSeqs ?? []), ...nomination.stimulusSeqs])].sort(
              (a, b) => a - b,
            ),
            opportunities: Math.max(previous?.opportunities ?? 0, nomination.opportunities ?? 1),
            sourceIds: [...new Set([...(previous?.sourceIds ?? []), source.id])],
          })
        }
      }
      wakeupCandidates = [...merged.values()]
      return structuredClone(wakeupCandidates)
    },
    ...(input.activity === undefined ? {} : { activity: input.activity }),
    ...(input.initialCounts === undefined ? {} : { initialCounts: input.initialCounts }),
    ...(input.opportunityLimits === undefined ? {} : { opportunityLimits: structuredClone(input.opportunityLimits) }),
    headSeq: () => store.head(address).headSeq,
    observationsSince: (afterSeq, throughSeq) => {
      const observations: SchedulerObservation[] = []
      for (const { seq, value, sceneReaction } of read(afterSeq, throughSeq)) {
        const content = value.content as WorldJsonObject | undefined
        if (
          !sceneReaction ||
          content === undefined ||
          content.status !== 'accepted' ||
          content.actorId === value.observerId
        )
          continue
        const id = brandId(String(value.observerId), 'CharacterId')
        const speech = content.speech as WorldJsonObject | undefined
        observations.push({
          seq,
          characterId: id,
          substantive:
            speech === undefined ||
            publicationSegments(speech).some(segment => segment.type === 'speech' && segment.text.trim() !== '') ||
            (speech.addresseeIds as string[] | undefined)?.includes(id) === true,
        })
      }
      return observations
    },
    presentCharacterIds: () => input.presentCharacterIds?.() ?? input.characterIds,
    observationSeqs: (characterId, afterSeq, throughSeq) => {
      return read(afterSeq, throughSeq)
        .filter(row => row.value.observerId === characterId)
        .map(row => row.seq)
    },
    locationOf: id => input.locationId?.(id) ?? null,
    turn: async (id, options) => {
      validateParticipant(id, options)
      const earlier = delivered.has(id) ? [] : retryStimuli(input.wakeupSources ?? [], id, input.afterSeq)
      const contacts = input.contacts
      if (contacts && !delivered.has(id) && input.phase !== 'activity') {
        for (const seq of pendingContacts(input, id, contacts.pending, undefined, input.afterSeq))
          if (!contacts.seen.has(seq)) earlier.push(seq)
      }
      const bound = earlier.length
        ? { ...options, stimulusSeqs: [...new Set([...earlier, ...options.stimulusSeqs])] }
        : options
      const stimulus = stimulusFor(id, bound)
      if (earlier.length) delivered.add(id)
      const result = await input.turn.run(id, { ...bound, stimulus })
      if (
        contacts?.pending.has(id) &&
        (result.publicationCommitted ||
          result.controlledCommitted ||
          result.mindOpsCommitted ||
          (result.calls && result.status === 'abstained'))
      )
        for (const seq of bound.stimulusSeqs) contacts.seen.add(seq)
      return result
    },
  }
}
