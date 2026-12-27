import type { StatusTruth, WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import { currentLocation } from '@perspectra/core/kernel'
import type { PacingBeatInput, PacingCandidate, PacingChoice, PacingHistory, PacingInstance } from '@perspectra/sdk'
import { activityWorldFromEvents, type ActivityWorld } from '../gameplay/world-view.ts'
import { beatDrafts, beatStimulusTargets, PacingHistoryIndex, parseBeatResult } from '../gameplay/pacing-state.ts'
import { parseAutoStartConditions } from '../gameplay/activity-state.ts'
import { activityProgress, type WorldRoundSnapshot, type WorldRoundEffects } from '@perspectra/core'
import type { WorldEventRuntime } from './world-events.ts'
import type { ActivitiesRuntime } from './activities-runtime.ts'
import { isPluginFault } from './plugin-runtime.ts'
import type { StatusRuntime } from './status-runtime.ts'
import type { InspectedPacingDecision } from './creator-inspection.ts'

const authorFault = (error: unknown): error is Error =>
  error instanceof TypeError || error instanceof RangeError || isPluginFault(error)

/** Binds pacing to committed history and one round's recorded draws. It decides nothing itself: activities start
 * through their existing path, and a beat is one atomic round of status and observations. */
export class PacingRuntime {
  #lastDecision: WorldJsonObject | null = null
  readonly #decisions: InspectedPacingDecision[] = []
  readonly #managedEvents: ReadonlySet<string>
  readonly #index: PacingHistoryIndex
  constructor(
    private readonly world: {
      readonly mechanism: PacingInstance
      readonly worldPath: string
      readonly address: WorldAddress
      readonly playerId: string
      readonly activities: ActivitiesRuntime | undefined
      readonly drawRandom: () => number
      readonly status: StatusRuntime | undefined
      readonly nativeTruth?: ((events: ActivityWorld['events']) => StatusTruth) | undefined
    },
  ) {
    this.#managedEvents = new Set(world.mechanism.worldEvents ?? [])
    this.#index = new PacingHistoryIndex(world.mechanism)
  }
  /** Silent world observations do not cause activations or require an extra reaction budget. */
  get needsReactionBudget(): boolean {
    const { beats, managedActivities } = this.world.mechanism
    return beats.length > 0 || managedActivities.length > 0
  }
  /** Only for the creator's view. */
  get lastDecision(): WorldJsonObject | null {
    return structuredClone(this.#lastDecision)
  }
  inspect(enabled: boolean) {
    return {
      enabled,
      managedEvents: [...this.#managedEvents],
      decisions: structuredClone(this.#decisions),
    }
  }
  #input(world: ActivityWorld): PacingBeatInput {
    const places: Record<string, string | null> = {}
    for (const character of world.manifest.characters)
      places[character.characterId] = currentLocation(world.events, character.characterId) ?? null
    const legacy = this.world.status ? world.truth(this.world.status) : undefined
    const gameplay = this.world.nativeTruth?.(world.events)
    const truth =
      legacy && gameplay
        ? {
            public: { ...gameplay.public, ...legacy.public },
            characters: Object.fromEntries(
              [...new Set([...Object.keys(gameplay.characters), ...Object.keys(legacy.characters)])].map(id => [
                id,
                { ...gameplay.characters[id], ...legacy.characters[id] },
              ]),
            ),
          }
        : (legacy ?? gameplay)!
    return {
      truth,
      world: { ...world.worldView(this.world.playerId), places } as WorldJsonObject,
    }
  }
  #history(snapshot: WorldRoundSnapshot, round: number, events?: WorldEventRuntime): PacingHistory {
    const occurrences =
      events && this.#managedEvents.size
        ? events.pacedHistory(snapshot.head.headSeq).filter(row => this.#managedEvents.has(row.key))
        : []
    return this.#index.snapshot(round, occurrences)
  }
  /** At most one pure proposal; cycle settlement owns its validation and atomic commit. */
  prepareCycle(
    snapshot: WorldRoundSnapshot,
    turnStartSeq: number,
    cycleId: string,
    coreRead: <T>(work: () => T) => T,
    onWarning: (kind: 'activity' | 'beat', error: Error) => void,
    worldEvents?: WorldEventRuntime,
  ): WorldRoundEffects | undefined {
    const { activities, mechanism, status, worldPath, address } = this.world
    const busy = coreRead(() => [...activityProgress(snapshot.events).values()].some(state => state.game.active))
    const round = coreRead(() => this.#index.advance(snapshot.events, turnStartSeq))
    const decision: InspectedPacingDecision = {
      id: (this.#decisions[0]?.id ?? 0) + 1,
      cycle: cycleId,
      seq: snapshot.head.headSeq,
      round,
      busy,
      candidates: null,
      beats: [],
      choice: null,
    }
    this.#decisions.unshift(decision)
    if (this.#decisions.length > 16) this.#decisions.pop()
    try {
      const eventIds =
        worldEvents && this.#managedEvents.size
          ? coreRead(() => worldEvents.pacedRuleIds(snapshot, round, busy).filter(key => this.#managedEvents.has(key)))
          : []
      if (busy && !eventIds.length) {
        decision.skipped = 'activity-in-progress'
        return undefined
      }
      const base = activityWorldFromEvents(
        worldPath,
        address,
        snapshot.head.headSeq,
        snapshot.events,
        snapshot.manifest,
      )
      const world: ActivityWorld = {
        ...base,
        truth: status => coreRead(() => base.truth(status)),
        worldView: actor => coreRead(() => base.worldView(actor)),
      }
      const ready = busy ? [] : (activities?.autoStartCandidates(world, error => onWarning('activity', error)) ?? [])
      const unmanaged = ready.filter(candidate => !mechanism.managedActivities.includes(candidate.key))
      // What the author did not hand over to pacing happens as it always has.
      if (unmanaged.length) {
        decision.skipped = 'unmanaged-activity'
        const chosen = activities!.chooseAutoStart(unmanaged)
        decision.priorityActivity = chosen.key
        return activities!.prepareAutoStart(chosen, world, cycleId)
      }
      const candidates: PacingCandidate[] = ready.map(candidate => ({ kind: 'activity', key: candidate.key }))
      // One broken beat is left out and named; the others and the rest of the world carry on.
      const excluded: { beatId: string; error: string }[] = []
      if (!busy && (status || this.world.nativeTruth) && mechanism.beats.length) {
        const input = this.#input(world)
        for (const beatId of mechanism.beats) {
          try {
            const checks = parseAutoStartConditions(mechanism.checks(beatId, input))
            decision.beats.push({ id: beatId, checks })
            if (checks.every(check => check.met)) candidates.push({ kind: 'beat', key: beatId })
          } catch (error) {
            if (!authorFault(error)) throw error
            excluded.push({ beatId, error: error.message })
            decision.beats.push({ id: beatId, checks: [], error: error.message })
            onWarning('beat', error)
          }
        }
      }
      for (const key of eventIds) candidates.push({ kind: 'event', key })
      let active = true
      const random = () => {
        if (!active) throw new Error('Pacing random capability has ended')
        return this.world.drawRandom()
      }
      let choice: PacingChoice
      try {
        const history = coreRead(() => this.#history(snapshot, round, worldEvents))
        const lastFired = history.fired.at(-1)
        if (lastFired) decision.lastFired = { ...lastFired }
        decision.lastProgressRound = history.lastProgressRound
        decision.candidates = candidates.map(candidate => ({ ...candidate }))
        choice = mechanism.choose({
          candidates,
          history,
          random,
        })
      } finally {
        active = false
      }
      const reason = { ...choice.reason, ...(excluded.length ? { excluded } : {}) } as WorldJsonObject
      decision.choice = { ...choice, reason }
      this.#lastDecision = { ...choice, reason } as unknown as WorldJsonObject
      if (choice.kind === 'none') return undefined
      if (choice.kind === 'event') {
        if (!worldEvents || !eventIds.includes(choice.key)) throw new TypeError('节奏选择了条件未满足的世界事件')
        const effects = coreRead(() => worldEvents.settlePaced(snapshot, cycleId, turnStartSeq, choice.key, busy))
        decision.occurrenceId = effects.authority.occurrences[0]!.occurrenceId
        return effects
      }
      if (choice.kind === 'activity') {
        const chosen = ready.find(candidate => candidate.key === choice.key)
        if (!chosen) throw new TypeError('节奏选择了条件未满足的活动')
        return activities!.prepareAutoStart(chosen, world, cycleId)
      }
      if (
        choice.kind !== 'beat' ||
        !candidates.some(candidate => candidate.kind === 'beat' && candidate.key === choice.key)
      )
        throw new TypeError('节奏选择了条件未满足的节拍')
      return this.#beatEffects(choice.key, world, cycleId)
    } catch (error) {
      decision.error = error instanceof Error ? error.message : String(error)
      throw error
    }
  }
  #beatEffects(beatId: string, world: ActivityWorld, cycleId: string): WorldRoundEffects {
    const { mechanism, status, playerId } = this.world
    const input = this.#input(world),
      sceneAudience = (input.world.characterIds as string[]) ?? []
    let active = true
    try {
      const result = parseBeatResult(
        mechanism.apply(beatId, input, () => {
          if (!active) throw new Error('Pacing random capability has ended')
          return this.world.drawRandom()
        }),
        beatStimulusTargets(world.manifest, world.events, playerId),
        playerId,
      )
      if (!status && (result.changes.length > 0 || result.reveals.length > 0)) {
        throw new TypeError('原生玩法模式下节奏节拍不能直接写入状态变更')
      }
      return {
        events: beatDrafts({
          status: status
            ? status.beatResult(world.events, beatId, result.changes, result.reveals)
            : { source: { kind: 'beat', beatId }, changes: [], reveals: [] },
          actionId: `${cycleId}:beat:${beatId}`,
          notice: result.notice,
          sceneNotice: result.sceneNotice,
          stimuli: result.stimuli,
          sceneAudience,
          playerId,
        }),
        authority: { source: 'pacing-beat', beatId, cycleId, status: 'accepted' },
      }
    } finally {
      active = false
    }
  }
}
