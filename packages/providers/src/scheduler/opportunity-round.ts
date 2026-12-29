import type { CharacterId } from '@perspectra/sdk/contracts'
import type { OpportunityScheduleLimits, SchedulerRound } from '@perspectra/sdk'

/** Explicit per-test dependencies. No ambient clock or random source is changed. */
export interface ScheduleTime {
  /** Per isolated world, persisted only in an explicit test checkpoint. */
  readonly opportunities?: Map<CharacterId, number>
  random(): number
  timeout(ms: number, lifetime: AbortSignal): AbortSignal
}
export function deadline(round: OpportunityRound, seconds: number, owner = round.signal) {
  const ms = seconds * 1000
  return AbortSignal.any([owner, round.scheduleTime?.timeout(ms, owner) ?? AbortSignal.timeout(ms)])
}

/** Private official policy accounting; this never chooses another character executor. */
export interface OpportunityRound extends SchedulerRound {
  readonly scheduleTime?: ScheduleTime
  readonly autonomy?: OpportunityScheduleLimits & {
    readonly roles: readonly { readonly characterId: CharacterId; readonly opportunities: number }[]
    readonly stimuli: ReadonlyMap<CharacterId, readonly number[]>
  }
}
