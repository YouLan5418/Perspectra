import {
  hashWorldJson,
  type CharacterId,
  type StatusAutonomyTrigger,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import type { SeamProvider } from './world.ts'

export interface AutonomySource {
  readonly config: unknown
  readonly characterIds: readonly string[]
  readonly locationIds: readonly string[]
  readonly targetIds: readonly string[]
  readonly definitionIds: readonly string[]
}
/** Accepted player transactions only, with operation identities resolved by the host. No private contexts. */
export interface AutonomyAction {
  readonly transactionId: string
  readonly seq: number
  readonly pause: boolean
  readonly actionType?: string
  readonly definitionId?: string
  readonly activityKey?: string
  readonly operation?: string
}
/** A committed status change as known by this one candidate. An unknown previous value is omitted. */
export interface AutonomyStatusTransition {
  readonly characterId: CharacterId
  readonly seq: number
  readonly statusKey: string
  readonly from?: WorldJsonValue
  readonly to: WorldJsonValue
}
export function matchesAutonomyStatus(trigger: StatusAutonomyTrigger, transition: AutonomyStatusTransition): boolean {
  const matches = (wanted: WorldJsonValue | undefined, actual: WorldJsonValue | undefined) =>
    wanted === undefined ||
    (actual !== undefined && hashWorldJson('autonomy-status', wanted) === hashWorldJson('autonomy-status', actual))
  return (
    trigger.statusKey === transition.statusKey &&
    matches(trigger.from, transition.from) &&
    matches(trigger.to, transition.to)
  )
}
export interface AutonomyInstance {
  readonly roles: readonly import('@perspectra/sdk/contracts').AutonomousRole[]
  readonly instruction: string
  due(input: {
    readonly actions: readonly AutonomyAction[]
    readonly afterSeq: number
    readonly statusTransitions?: readonly AutonomyStatusTransition[]
  }): readonly string[]
  permits(input: {
    readonly characterId: string
    readonly locationId: string | null
    readonly actionType: string
    readonly parameters: WorldJsonObject
  }): boolean
  close?(): void | Promise<void>
}
export interface AutonomySlotApi {
  register(provider: SeamProvider<AutonomyInstance>): () => void
  readonly current: SeamProvider<AutonomyInstance> | undefined
}
