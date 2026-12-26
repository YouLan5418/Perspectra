import type { CharacterId, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { SeamProvider } from './world.ts'

export interface CharacterLoopRequest {
  readonly decisionId?: string
  readonly context: WorldJsonObject
  readonly continuation: boolean
  readonly canPerform?: boolean
  readonly result?: WorldJsonObject
  readonly canContinueAfterPublish?: boolean
  readonly afterPublication?: boolean
  readonly canExpressBeforeAction?: boolean
}

export type CharacterLoopStatus = 'published' | 'abstained' | 'budget_exhausted' | 'failed'

export interface CharacterLoopPreparation {
  readonly continuation: boolean
  readonly canPerform: boolean
  readonly canContinueAfterPublish?: boolean
  readonly afterPublication?: boolean
}

export interface CharacterLoopSubmission {
  readonly mindOpsCommitted?: number
  readonly decision: 'publish' | 'perform' | 'abstain'
  readonly status: 'accepted' | 'rejected'
  readonly controlledCommitted: boolean
  readonly publicationRejected: boolean
  /** A read step carries receipts into the next preparation. It is not an abstention. */
  readonly readStep?: boolean
  /** No further read or model step is available. */
  readonly exhausted?: boolean
  /** Controlled action attempts counted against this activation in this batch. */
  readonly controlledAttempts?: number
  /** A stopped batch needs a fresh decision before proceeding. */
  readonly needsDecision?: boolean
  /** An accepted publication waived the optional follow-up. */
  readonly endTurn?: boolean
  readonly receipts?: readonly WorldJsonObject[]
}

/** Bound to one NPC activation. Requests/results are copies; no caller-supplied actor or world prefix. */
export interface CharacterLoopActivation {
  readonly characterId: CharacterId
  readonly signal: AbortSignal
  readonly maxCalls: 1 | 2 | 3
  readonly maxModelCalls: number
  readonly continuation: boolean
  readonly continueAfterPublish: boolean
  readonly calls: number
  readonly performResult: WorldJsonObject | undefined
  prepare(options: CharacterLoopPreparation): CharacterLoopRequest
  decide(reserveFormatRetry?: () => boolean): Promise<unknown>
  submit(decision: unknown): Promise<CharacterLoopSubmission>
}

export interface CharacterLoopInstance {
  run(activation: CharacterLoopActivation): Promise<CharacterLoopStatus>
  close?(): void | Promise<void>
}

/** One loop per world, shared by its activations. Keep activation state inside run, not on the instance. */
export interface CharacterLoopSlotApi {
  register(provider: SeamProvider<CharacterLoopInstance>): () => void
  readonly current: SeamProvider<CharacterLoopInstance> | undefined
}
