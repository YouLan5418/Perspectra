import {
  canonicalizeWorldJson,
  type RoundCountEvent,
  type StatusChange,
  type StatusEventData,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { currentCharacterLifecycle, type CompiledWorldManifest, type RulebookEvent } from '@perspectra/core/kernel'
import type { PacingHistory, PacingInstance } from '@perspectra/sdk'
import { sceneEventObservations } from './activity-lifecycle.ts'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('回合记录损坏')
  return value as Record<string, unknown>
}

// Index compound identities separately from legacy transaction IDs. A cut
// can land between two committed actions before a round marker exists.
function turnKey(data: Record<string, unknown>, transactionId: string) {
  return typeof data.playerTurnId === 'string' ? 'turn:' + data.playerTurnId : 'tx:' + transactionId
}

function sameStatusValue(before: StatusChange['value'] | undefined, after: StatusChange['value']) {
  if (before === after) return true
  if (typeof before !== 'object' || before === null || typeof after !== 'object' || after === null) return false
  return Buffer.from(canonicalizeWorldJson(before)).equals(canonicalizeWorldJson(after))
}

type Scope = Pick<PacingInstance, 'managedActivities' | 'progress'>
type HistoryEvent = RoundCountEvent & { readonly eventHash?: string }
type Occurrence = { readonly seq: number; readonly key: string; readonly round: number }

/** One index per mounted mechanism. Only a matching committed prefix is reusable.
 * The counter follows playerRoundNumber, including quick starts and status round markers. */
export class PacingHistoryIndex {
  readonly #managed: ReadonlySet<string>
  readonly #statuses: ReadonlySet<string>
  readonly #values = new Map<string, StatusChange['value']>()
  readonly #activities: ReadonlySet<string>
  readonly #fired: (Occurrence & { kind: 'activity' | 'beat' })[] = []
  readonly #transactions = new Map<string, number>()
  readonly #starts = new Map<string, { id: unknown; transactionId: string }>()
  #recorded = 0
  #recordedSeq = 0
  #progress = 0
  #progressTransaction: string | undefined
  #size = 0
  #hash: string | undefined

  constructor(scope: Scope) {
    this.#managed = new Set(scope.managedActivities)
    this.#statuses = new Set(scope.progress.statuses)
    this.#activities = new Set(scope.progress.activities)
  }

  #recordRound(seq: number, round: number) {
    this.#recorded = round
    this.#recordedSeq = seq
    this.#transactions.clear()
    this.#progressTransaction = undefined
    this.#starts.clear()
  }

  #append(event: HistoryEvent) {
    if (
      event.eventType !== 'action.resolved' &&
      event.eventType !== 'activity.updated' &&
      event.eventType !== 'status.updated' &&
      event.eventType !== 'player-turn.recorded'
    )
      return
    const data = record(event.data)
    const { seq, transactionId } = event
    if (event.eventType === 'action.resolved') {
      if (data.sourceRole === 'player') {
        const turn = turnKey(data, transactionId)
        if (!this.#transactions.has(turn)) this.#transactions.set(turn, seq)
        // Immediate actions publish effects before their player resolution in the same transaction.
        if (this.#progressTransaction === transactionId) this.#progress = this.#recorded + this.#transactions.size
      }
    } else if (event.eventType === 'activity.updated') {
      const key = String(data.activityKey ?? 'default')
      const state = record(data.state ?? {})
      if (typeof data.requestId === 'string') {
        if (data.operation === 'start') {
          if (data.quickStart !== false)
            this.#starts.set(data.requestId, { id: state.id, transactionId: turnKey(data, transactionId) })
        } else {
          const start = this.#starts.get(data.requestId + ':start')
          if (start && start.id === state.id) this.#transactions.delete(start.transactionId)
        }
      }
      const round = this.#recorded + this.#transactions.size
      if (data.operation === 'start' && this.#managed.has(key)) this.#fired.push({ seq, kind: 'activity', key, round })
      if (this.#activities.has(key) && record(state.game ?? {}).active === false) {
        this.#progress = round
        this.#progressTransaction = transactionId
      }
    } else if (event.eventType === 'player-turn.recorded') {
      if (
        typeof data.round !== 'number' ||
        !Number.isSafeInteger(data.round) ||
        data.round < 0 ||
        (data.pause !== undefined && data.pause !== true)
      )
        throw new TypeError('回合记录损坏')
      this.#recordRound(seq, data.round)
    } else if (event.eventType === 'status.updated') {
      if (!Array.isArray(data.changes) || !Array.isArray(data.reveals)) throw new TypeError('状态事件损坏')
      const source = record(data.source)
      if (source.kind === 'round') this.#recordRound(seq, source.round as number)
      const round = this.#recorded + this.#transactions.size
      if (source.kind === 'beat') this.#fired.push({ seq, kind: 'beat', key: String(source.beatId), round })
      if (!this.#statuses.size || !data.changes.length) return
      // A committed status event exposes only the final value of each holder's key.
      const writes = new Map<string, StatusChange['value']>()
      for (const { holderId, key, value } of data.changes as readonly StatusChange[]) {
        if (this.#statuses.has(key)) writes.set(JSON.stringify([holderId, key]), value)
      }
      for (const [slot, value] of writes) {
        if (source.kind !== 'initial' && !sameStatusValue(this.#values.get(slot), value)) {
          this.#progress = round
          this.#progressTransaction = transactionId
        }
        this.#values.set(slot, value)
      }
    }
  }

  advance(events: readonly HistoryEvent[], turnStartSeq: number): number {
    if (!this.#hash || events[this.#size - 1]?.eventHash !== this.#hash) {
      this.#recordRound(0, 0)
      this.#fired.length = 0
      this.#values.clear()
      this.#size = 0
      this.#progress = 0
    }
    this.#hash = undefined
    for (let i = this.#size; i < events.length; i++) this.#append(events[i]!)
    this.#size = events.length
    this.#hash = events.at(-1)?.eventHash

    // A line plus an action can precede its round marker. Fold just this
    // turn's suffix into one opportunity without changing any prior firing.
    const floor = Math.max(this.#recordedSeq, turnStartSeq)
    let round = this.#recorded + this.#transactions.size,
      current = false
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!
      if (event.seq <= floor) break
      if (event.eventType !== 'action.resolved') continue
      const data = record(event.data)
      if (data.sourceRole !== 'player') continue
      const first = this.#transactions.get(turnKey(data, event.transactionId))
      if (first === undefined || first <= floor) continue
      current = true
      if (first === event.seq) round--
    }
    return round + Number(current)
  }

  /** Merge the two ordered streams into a fresh plugin-owned view. */
  snapshot(round: number, occurrences: readonly Occurrence[] = []): PacingHistory {
    const fired: PacingHistory['fired'][number][] = []
    let i = 0
    for (const { seq, kind, key, round: at } of this.#fired) {
      while (i < occurrences.length && occurrences[i]!.seq <= seq) {
        const item = occurrences[i++]!
        fired.push({ kind: 'event', key: item.key, round: item.round })
      }
      fired.push({ kind, key, round: at })
    }
    for (; i < occurrences.length; i++) {
      const item = occurrences[i]!
      fired.push({ kind: 'event', key: item.key, round: item.round })
    }
    return { round, fired, lastProgressRound: this.#progress }
  }
}

export function pacingHistory(events: readonly RoundCountEvent[], turnStartSeq: number, scope: Scope): PacingHistory {
  const index = new PacingHistoryIndex(scope)
  return index.snapshot(index.advance(events, turnStartSeq))
}

/** What an author may do to a character's mind: something noticed, or a thought. Never an instruction channel. */
export interface BeatStimulus {
  readonly characterId: string
  readonly kind: 'perception' | 'thought'
  readonly text: string
}
export interface BeatResult {
  readonly changes: readonly StatusChange[]
  readonly reveals: readonly unknown[]
  readonly notice?: string
  readonly sceneNotice?: string
  readonly stimuli: readonly BeatStimulus[]
}
const MAX_STIMULI = 8,
  MAX_TEXT = 500

function beatText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_TEXT)
    throw new TypeError(`节拍的${field}必须是 1–${MAX_TEXT} 字符`)
  return value
}

/** An author's mistake refuses the whole beat, so nothing of it is committed. */
export function parseBeatResult(value: unknown, characterIds: readonly string[], playerId: string): BeatResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('节拍结果必须是对象')
  const result = value as Record<string, unknown>
  for (const key of Object.keys(result))
    if (!['changes', 'reveals', 'notice', 'sceneNotice', 'stimuli'].includes(key))
      throw new TypeError('节拍结果有未知字段 ' + key)
  const changes = result.changes ?? [],
    reveals = result.reveals ?? [],
    stimuli = result.stimuli ?? []
  if (!Array.isArray(changes) || !Array.isArray(reveals) || !Array.isArray(stimuli))
    throw new TypeError('节拍的 changes、reveals、stimuli 必须是列表')
  if (stimuli.length > MAX_STIMULI) throw new TypeError(`一个节拍最多 ${MAX_STIMULI} 条刺激`)
  return {
    changes: changes as StatusChange[],
    reveals,
    ...(result.notice === undefined ? {} : { notice: beatText(result.notice, '玩家提示') }),
    ...(result.sceneNotice === undefined ? {} : { sceneNotice: beatText(result.sceneNotice, '在场提示') }),
    stimuli: stimuli.map(item => {
      const row = (item ?? {}) as Record<string, unknown>
      if (Object.keys(row).some(key => !['characterId', 'kind', 'text'].includes(key)))
        throw new TypeError('节拍刺激有未知字段')
      if (row.characterId === playerId) throw new TypeError('玩家不是刺激对象；给玩家的内容写进 notice')
      if (typeof row.characterId !== 'string' || !characterIds.includes(row.characterId))
        throw new TypeError('节拍刺激对象不是已声明且活跃的角色：' + String(row.characterId))
      if (row.kind !== 'perception' && row.kind !== 'thought')
        throw new TypeError('节拍刺激的 kind 只能是 perception 或 thought')
      return { characterId: row.characterId, kind: row.kind, text: beatText(row.text, '刺激文字') }
    }),
  }
}

/** The characters a beat may stimulate now: declared, active, not the player. */
export function beatStimulusTargets(
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  playerId: string,
): string[] {
  return manifest.characters
    .map(character => String(character.characterId))
    .filter(id => id !== playerId && (currentCharacterLifecycle(events, id) ?? 'active') === 'active')
}

/** One beat as facts. A stimulus reaches only the character it names; the words prove no change of state. */
export function beatDrafts(input: {
  readonly status: StatusEventData
  readonly actionId: string
  readonly notice?: string | undefined
  readonly sceneNotice?: string | undefined
  readonly stimuli: readonly BeatStimulus[]
  readonly sceneAudience: readonly string[]
  readonly playerId: string
}): WorldEventDraft[] {
  const { actionId, sceneNotice, playerId } = input
  const playerText = input.notice ?? sceneNotice
  return [
    { eventType: 'status.updated', eventVersion: 1, data: input.status as unknown as WorldJsonObject },
    ...(playerText === undefined
      ? []
      : sceneEventObservations({ actionId, observerIds: [playerId], text: playerText })),
    ...(sceneNotice === undefined
      ? []
      : sceneEventObservations({
          actionId,
          observerIds: input.sceneAudience.filter(id => id !== playerId),
          text: sceneNotice,
        })),
    ...input.stimuli.map((stimulus, index) => ({
      eventType: 'observation.upsert',
      eventVersion: 1,
      data: {
        id: `${actionId}:stimulus:${index}`,
        value: {
          observerId: stimulus.characterId,
          actionId,
          ...(stimulus.kind === 'perception'
            ? { epistemicKind: 'direct_observation', content: { status: 'accepted', perceived: stimulus.text } }
            : { epistemicKind: 'subjective_inference', content: { status: 'accepted', innerThought: stimulus.text } }),
        },
      },
    })),
  ]
}
