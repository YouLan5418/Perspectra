import type { WorldExecutionCycle, WorldExecutionEngine } from '@perspectra/core'
import type { ExecutionCycleBudget, SchedulerResult } from '@perspectra/sdk'
import type { AutonomousRole, CharacterId } from '@perspectra/sdk/contracts'
import type { PlaySettings } from '../play-settings.ts'
import { eventWakeupsPerWindow } from './world-events.ts'
import type { WorldAdapters } from './world-adapters.ts'

export type HostRoundKind = 'interaction' | 'character' | 'maintenance' | 'idle'

/** Read-only measurements must never delay or veto a cycle. Gates and clocks are not observers. */
export function observeExperiment(notify: () => unknown): void {
  try {
    const result = notify()
    if (result !== undefined) void Promise.resolve(result).catch(() => {})
  } catch {
    // A broken recorder has no effect on the operation it observes.
  }
}

/** One admission owns one Core request. Only the Host keeps the last published result across admissions. */
export class HostRound {
  readonly cycle: WorldExecutionCycle
  readonly #cancel = new AbortController()
  readonly warnings: string[] = []
  interruptible = false
  interruption: 'nextInput' | 'stop' | undefined

  // The original stimulus can precede admission. A follow-up reaction gets its own local
  // cursor and must never advance either the original stimulus or the calendar boundary.
  inputAfterSeq = 0
  clockAfterSeq: number | undefined
  settlement: 'none' | 'normal' | 'retryClock' = 'none'
  playerTurn = false
  statusSettled = false
  readonly eventWakeWindow: boolean
  readonly statusAutonomyWindow: boolean
  autonomyStartedAt: number | undefined
  readonly absorbedOpportunities = new Map<CharacterId, number>()
  readonly sceneRespondedThrough = new Map<string, number>()

  constructor(
    engine: WorldExecutionEngine,
    readonly kind: HostRoundKind,
    private readonly settings: PlaySettings,
    options: {
      gameplay: Pick<WorldAdapters, 'autonomy' | 'activity' | 'pacing'>
      pacingEnabled: boolean
      hasWakeRules: boolean
      executionBudget: Partial<ExecutionCycleBudget> | undefined
      onCycleOpened?: ((kind: HostRoundKind) => void) | undefined
      signal: AbortSignal | undefined
    },
  ) {
    const { gameplay, signal } = options
    const interactive = kind === 'interaction'
    const autonomous = interactive && gameplay.autonomy !== undefined && settings.autonomyOpportunities > 0
    const pacing = interactive && options.pacingEnabled && gameplay.pacing?.needsReactionBudget
    this.statusAutonomyWindow = autonomous && gameplay.autonomy?.hasStatusTriggers === true
    this.eventWakeWindow = interactive && options.hasWakeRules
    if (kind === 'character') this.settlement = 'normal'

    const budget = interactive
      ? {
          maxActivations:
            settings.maximumNpcCalls +
            (autonomous ? settings.autonomyNpcCalls + settings.autonomyReactionCalls : 0) +
            (this.eventWakeWindow ? eventWakeupsPerWindow : 0) +
            (gameplay.activity ? settings.activityOpportunities : 0) +
            (pacing ? settings.maximumNpcCalls : 0),
          deadlineMs:
            (settings.reactionDeadlineSeconds +
              (autonomous ? settings.autonomyDeadlineSeconds : 0) +
              (this.eventWakeWindow ? eventWakeupsPerWindow * settings.activationTimeoutSeconds : 0) +
              (gameplay.activity ? settings.activityDeadlineSeconds : 0) +
              (pacing ? settings.reactionDeadlineSeconds : 0)) *
            1000,
        }
      : { maxActivations: 1, deadlineMs: settings.activationTimeoutSeconds * 1000 }
    const request = engine.beginRequest({
      // Idle always has one publication opportunity, independent of foreground overrides.
      budget: kind === 'idle' ? { ...budget, maxConcurrentActivations: 1 } : { ...budget, ...options.executionBudget },
      signal: signal ? AbortSignal.any([signal, this.#cancel.signal]) : this.#cancel.signal,
    })
    try {
      this.cycle = request.openCycle()
    } catch (error) {
      request.close()
      throw error
    }
    if (options.onCycleOpened) observeExperiment(() => options.onCycleOpened?.(kind))
  }

  get signal() {
    return this.cycle.request.signal
  }

  abort(reason?: 'nextInput' | 'stop') {
    if (reason) this.interruption = reason
    this.#cancel.abort()
  }

  /** 记录角色在正常场景回合中已至少观察到该序号并完成决策，避免同周期外部观察 wake 重复唤醒。 */
  recordSceneResponse(characterId: CharacterId, observedThroughSeq: number): void {
    const key = String(characterId)
    const previous = this.sceneRespondedThrough.get(key) ?? -1
    if (observedThroughSeq > previous) this.sceneRespondedThrough.set(key, observedThroughSeq)
  }

  // Ordinary replies also spend nominations. Only opportunities already due can reduce the late status window.
  recordAbsorption(due: readonly AutonomousRole[], replies: SchedulerResult['activations']): void {
    if (!this.statusAutonomyWindow || !due.length || !replies.length) return
    const offered = new Map(
      due.map(role => [role.characterId, Math.min(role.opportunities, this.settings.autonomyOpportunities)]),
    )
    for (const { characterId, result } of replies) {
      if (result.status === 'inactive' || result.status === 'stale') continue
      const used = this.absorbedOpportunities.get(characterId) ?? 0
      if (used < (offered.get(characterId) ?? 0)) this.absorbedOpportunities.set(characterId, used + 1)
    }
  }
}
