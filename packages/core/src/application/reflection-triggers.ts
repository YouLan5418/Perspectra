import { extendSources } from '../store/projection.ts'
import {
  hashWorldJson,
  type CharacterId,
  type KnownStatus,
  type StoredWorldEvent,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { currentSceneDecisionStates, sceneObserverIds, type CompiledWorldManifest } from '@perspectra/core/kernel'

export const REFLECTION_TRIGGER_KINDS = ['beat', 'status', 'world-event', 'activity-end', 'conversation'] as const
export const REFLECTION_CONVERSATION_CHANNELS = ['speech', 'message'] as const
type ConversationChannel = (typeof REFLECTION_CONVERSATION_CHANNELS)[number]
export interface ReflectionTrigger {
  readonly kind: (typeof REFLECTION_TRIGGER_KINDS)[number]
  readonly key?: string
  readonly to?: WorldJsonValue
  readonly actors: readonly CharacterId[] | 'witnesses' | 'present'
  readonly minimumObservations?: number
  readonly channels?: readonly ConversationChannel[]
}
export interface ReflectionConfig {
  readonly triggers: readonly ReflectionTrigger[]
  readonly maxCallsPerCycle: number
}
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

export const reflectionObject = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as WorldJsonObject) : undefined
const same = (a: WorldJsonValue, b: WorldJsonValue) =>
  hashWorldJson('reflection-status', a) === hashWorldJson('reflection-status', b)

function observation(event: StoredWorldEvent) {
  if (event.eventType !== 'observation.upsert') return
  const value = reflectionObject(reflectionObject(event.data)?.value)
  const content = reflectionObject(value?.content)
  if (typeof value?.observerId !== 'string' || content?.contentVisibility === 'occurrence_only') return
  const speech = reflectionObject(content?.speech)
  const hasText = typeof speech?.text === 'string' && speech.text.trim().length > 0
  const spoken =
    content?.actionType === 'speak' &&
    content.status === 'accepted' &&
    (hasText ||
      (Array.isArray(speech?.segments) &&
        speech.segments.some(segment => reflectionObject(segment)?.type === 'speech')))
  // Communication commits the same addressed speech for the sender and the recipient, in their own observations.
  const message =
    content?.actionType === 'interact' &&
    content.status === 'accepted' &&
    hasText &&
    typeof value.actionId === 'string' &&
    value.actionId.length > 0 &&
    typeof speech?.medium === 'string' &&
    speech.medium.trim().length > 0 &&
    typeof content.actorId === 'string' &&
    speech.characterId === content.actorId &&
    speech.scope === 'direct' &&
    Array.isArray(speech.addresseeIds) &&
    speech.addresseeIds.length === 1 &&
    typeof speech.addresseeIds[0] === 'string' &&
    (value.observerId === content.actorId || value.observerId === speech.addresseeIds[0])
  const channel: ConversationChannel | undefined = message ? 'message' : spoken ? 'speech' : undefined
  return {
    id: value.observerId,
    seq: event.seq,
    channel,
    messageId: message ? String(value.actionId) : undefined,
  }
}

export function nominateReflections(input: {
  readonly events: readonly StoredWorldEvent[]
  readonly afterSeq: number
  readonly manifest: CompiledWorldManifest
  readonly config: ReflectionConfig
  readonly knownStatus?: ReflectionStatus
  readonly occurrences: readonly ReflectionOccurrence[]
  readonly lastAttempted: ReadonlyMap<CharacterId, number>
  readonly pending: Map<CharacterId, ReflectionCandidate>
}): void {
  const { events, manifest, pending, afterSeq } = input
  const players = new Set(manifest.playerBindings.map(row => row.characterId))
  const npcs = manifest.characters.filter(row => !players.has(row.characterId)).map(row => row.characterId)
  const revoked = extendSources(events).revoked
  for (const [id, trigger] of pending)
    if (revoked.has(trigger.triggerSeq) || trigger.anchors.some(seq => revoked.has(seq))) pending.delete(id)
  const recent = events.filter(event => event.seq > afterSeq && !revoked.has(event.seq))
  const byTransaction = new Map<string, typeof recent>()
  for (const event of recent) {
    const rows = byTransaction.get(event.transactionId) ?? []
    rows.push(event)
    byTransaction.set(event.transactionId, rows)
  }
  const activityEnds = new Set<number>()
  if (input.config.triggers.some(rule => rule.kind === 'activity-end')) {
    const activeInstances = new Set<string>()
    for (const event of events) {
      if (event.eventType !== 'activity.updated') continue
      const data = reflectionObject(event.data)
      const state = reflectionObject(data?.state)
      const game = reflectionObject(state?.game)
      if (typeof state?.id !== 'string') continue
      if (game?.active === true) activeInstances.add(state.id)
      else if (
        game?.active === false &&
        activeInstances.delete(state.id) &&
        event.seq > afterSeq &&
        !state.suspendedTurn &&
        game.phase !== 'host-aborted' &&
        !['suspend', 'escape', 'abandon', 'start'].includes(String(data?.operation))
      )
        activityEnds.add(event.seq)
    }
  }
  const nominate = (id: CharacterId, seq: number, start: number, anchors: readonly number[]) => {
    if (seq <= (input.lastAttempted.get(id) ?? 0)) return
    const previous = pending.get(id)
    const evidence = [...new Set([...(previous?.anchors ?? []), ...anchors])].sort((a, b) => a - b)
    pending.set(id, {
      triggerSeq: Math.max(seq, previous?.triggerSeq ?? 0),
      afterSeq: Math.min(start, previous?.afterSeq ?? start),
      anchors: evidence.length <= 12 ? evidence : [...evidence.slice(0, 4), ...evidence.slice(-8)],
    })
  }
  const recentBeforeTrigger = (id: CharacterId, seq: number) => Math.max(0, seq - 256, input.lastAttempted.get(id) ?? 0)
  const candidates = (rule: ReflectionTrigger, seq: number, witnesses: readonly { id: string; seq: number }[]) => {
    if (Array.isArray(rule.actors)) return rule.actors as readonly CharacterId[]
    if (rule.actors === 'witnesses') return npcs.filter(id => witnesses.some(row => row.id === id))
    const prefix = seq === events.at(-1)?.seq ? events : events.filter(event => event.seq <= seq)
    const present = new Set(
      currentSceneDecisionStates(prefix)
        .filter(scene => scene.lifecycle === 'active' && scene.participantIds.some(id => players.has(id)))
        .flatMap(scene => sceneObserverIds(prefix, scene)),
    )
    return npcs.filter(id => present.has(id))
  }
  for (const rule of input.config.triggers) {
    if (rule.kind === 'world-event') {
      for (const occurrence of input.occurrences) {
        if (occurrence.key !== rule.key || occurrence.seq <= afterSeq) continue
        for (const id of candidates(rule, occurrence.seq, occurrence.witnesses)) {
          const own = occurrence.witnesses.filter(row => row.id === id && !revoked.has(row.seq))
          if (own.length)
            nominate(
              id,
              occurrence.seq,
              recentBeforeTrigger(id, occurrence.seq),
              own.map(row => row.seq),
            )
        }
      }
      continue
    }
    if (rule.kind === 'conversation') {
      const window = (events.at(-1)?.seq ?? 0) - 256
      const channels = rule.channels ?? ['speech']
      const messagesByObserver = new Map<string, Set<string>>()
      const conversation = events
        .filter(event => event.seq > window && !revoked.has(event.seq))
        .flatMap(event => {
          const row = observation(event)
          if (!row?.channel || !channels.includes(row.channel)) return []
          if (row.messageId !== undefined) {
            const seen = messagesByObserver.get(row.id) ?? new Set<string>()
            if (seen.has(row.messageId)) return []
            seen.add(row.messageId)
            messagesByObserver.set(row.id, seen)
          }
          return [row]
        })
      for (const id of candidates(
        rule,
        events.at(-1)?.seq ?? 0,
        conversation.filter(row => row.seq > afterSeq),
      )) {
        const floor = Math.max(window, input.lastAttempted.get(id) ?? 0)
        const own = conversation.filter(row => row.id === id && row.seq > floor)
        const seq = own.at(-1)?.seq ?? 0
        if (seq > afterSeq && own.length >= (rule.minimumObservations ?? 6))
          nominate(id, seq, floor, [own[0]!.seq, seq])
      }
      continue
    }
    for (const event of recent) {
      const data = reflectionObject(event.data)
      const source = reflectionObject(data?.source)
      const status = event.eventType === 'status.updated'
      const state = reflectionObject(data?.state)
      if (rule.kind === 'beat' && !(status && source?.kind === 'beat' && source.beatId === rule.key)) continue
      if (
        rule.kind === 'activity-end' &&
        !(activityEnds.has(event.seq) && (data?.activityKey ?? 'default') === rule.key)
      )
        continue
      const changes =
        rule.kind === 'status' && status && source?.kind !== 'initial' && Array.isArray(data?.changes)
          ? data.changes
              .map(reflectionObject)
              .filter(
                change =>
                  change !== undefined &&
                  change.key === rule.key &&
                  change.value !== undefined &&
                  (rule.to === undefined || same(rule.to, change.value)),
              )
          : []
      if (rule.kind === 'status' && (!input.knownStatus || !changes.length)) continue
      const transaction = byTransaction.get(event.transactionId)!
      const witnesses = transaction.flatMap(row => observation(row) ?? [])
      const eligible =
        rule.kind === 'status' && rule.actors === 'witnesses' ? npcs : candidates(rule, event.seq, witnesses)
      const prefix = rule.kind === 'status' ? events.filter(row => row.seq <= event.seq) : []
      const before = prefix.slice(0, -1)
      for (const id of eligible) {
        const own = witnesses.filter(row => row.id === id).map(row => row.seq)
        if (rule.kind === 'status') {
          const previous = input.knownStatus!(before, id)
          const sawChange = input.knownStatus!(prefix, id).some(
            entry =>
              entry.key === rule.key &&
              entry.current &&
              changes.some(
                change =>
                  change?.holderId === entry.holderId && change.value !== undefined && same(entry.value, change.value),
              ) &&
              !previous.some(
                old =>
                  old.key === entry.key &&
                  old.holderId === entry.holderId &&
                  old.current &&
                  same(old.value, entry.value),
              ),
          )
          if (!sawChange) continue
        }
        if (rule.kind === 'activity-end' && (!Array.isArray(state?.participants) || !state.participants.includes(id)))
          continue
        nominate(id, event.seq, recentBeforeTrigger(id, event.seq), rule.kind === 'status' ? [event.seq, ...own] : own)
      }
    }
  }
}
