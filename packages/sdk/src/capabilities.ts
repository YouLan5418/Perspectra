import type { WorldAddress, WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'

export interface CapabilityMethod {
  readonly arguments: WorldJsonObject
  readonly result: WorldJsonObject
  /** `external` for anything that can queue, write or change state outside Perspectra. */
  readonly effect: 'read' | 'external'
  /** Native external method whose only effect is the reservation itself. A verified queued result
   * settles the reservation without running a pack resolver. Cannot also declare async receipts. */
  readonly reservationOnly?: true
  /** Time to receive an outcome (or fast queue acceptance), 100–20,000 ms. Defaults to 10 seconds. */
  readonly timeoutMs?: number
}
/** Only completed reaches the pack's resolver. Rejected confirms the authority applied no effect. */
export type CapabilityOutcome =
  | { readonly completion: 'completed' | 'queued'; readonly data: WorldJsonValue }
  | { readonly completion: 'rejected'; readonly data: null }
export interface CapabilityObservation {
  /** Opaque source-local identifier. Reuse it, unchanged, after an ambiguous delivery error. */
  readonly id: string
  readonly type: string
  readonly text: string
  /** Omission never gives a character an extra opportunity. */
  readonly stimulateCharacterIds?: readonly string[]
}
export type CapabilitySubmissionReceipt =
  | {
      readonly admission: 'accepted' | 'duplicate'
      readonly processing: 'recorded'
      readonly settlement?: 'pending' | 'failed' | 'settled'
    }
  | { readonly admission: 'busy' | 'unavailable' }
export type CapabilityObservationReceipt = CapabilitySubmissionReceipt
export interface CapabilityActionReceipt {
  /** Exact actionId received on invoke; never a game-controlled actor, method or branch selector. */
  readonly actionId: string
  /** Report not-executed only when the authority can prove no effect was applied. */
  readonly outcome: 'applied' | 'not-executed'
  readonly text?: string
  readonly wakeCharacter?: boolean
  /** Structured final outcome. If supplied, a pack must declare its receipt schema. */
  readonly data?: WorldJsonValue
}
export interface CapabilityContextPolicy {
  readonly key: string
  readonly scope: 'public' | 'character'
  readonly characters: readonly string[]
  readonly maxAgeMs: number
  readonly schema: WorldJsonObject
}
export interface CapabilityContextProof {
  readonly key: string
  readonly activityId: string
  readonly characterId?: string
  readonly revision: number
  /** Transport generation; never sent as a menu value or published. */
  readonly generation: string
  readonly activityEpoch: number
}
export interface CapabilityContextSnapshot {
  readonly proof: CapabilityContextProof
  readonly value: WorldJsonObject
}
export interface CapabilityContextActivity {
  readonly id: string
  readonly epoch: number
  readonly participants: readonly string[]
}
export interface CapabilityWorld {
  readonly address: WorldAddress
  readonly worldVersion: string
  /** Trusted Host identity of the compiled pack and selected local save, not supplied by pack rules. */
  readonly capabilityScope?: Readonly<{ packHash: string; saveScope: string }>
  readonly contextSlots?: readonly CapabilityContextPolicy[]
  readonly contextActivity?: () => CapabilityContextActivity | undefined
  /** Bound by the host to the pack's declared NPCs; never accepts caller-supplied Context. */
  readonly requestCharacter: (characterId: string, signal?: AbortSignal) => Promise<WorldJsonObject>
  /** Exists only when the active pack grants this source an observation type. No narrator or world-write API. */
  readonly submitObservation?: (
    observation: CapabilityObservation,
    signal?: AbortSignal,
  ) => Promise<CapabilityObservationReceipt>
  /** Checks a committed queue entry for this bound method and exact activity instance. */
  readonly isActionQueued?: (actionId: string, method: string, activityId: string, signal?: AbortSignal) => boolean
  /** Optional for author-approved external methods. Only an authored, adjudicated hook may settle the game. */
  readonly submitActionReceipt?: (
    receipt: CapabilityActionReceipt,
    signal?: AbortSignal,
  ) => Promise<CapabilitySubmissionReceipt>
}
export interface CapabilityService {
  /** Host action ID correlates an attempt with its committed observation, when available. Not a retry guarantee. */
  invoke(
    method: string,
    args: WorldJsonObject,
    actorId: string,
    signal: AbortSignal,
    actionId?: string,
    expectedContext?: readonly CapabilityContextProof[],
  ): Promise<CapabilityOutcome>
  /** Optional live availability; absence means the Host has no health probe. */
  availability?(): 'online' | 'offline'
  /** Additional operator restriction; never expands the pack's role grant. */
  permitsActor?(method: string, actorId: string): boolean
  readContext?(key: string, actorId: string, activityId: string): CapabilityContextSnapshot | undefined
  close(): Promise<void>
}
export interface CapabilityProvider {
  readonly id: string
  readonly version: string
  readonly methods: Readonly<Record<string, CapabilityMethod>>
  /** Called once per opened world with the pack's declared config. */
  readonly open: (world: CapabilityWorld, config: WorldJsonObject) => Promise<CapabilityService>
}
export interface CapabilityListing {
  readonly id: string
  readonly version: string
  readonly methods: Readonly<Record<string, CapabilityMethod>>
}
/** `ctx.capabilities`: asynchronous abilities a pack's rules can call. */
export interface CapabilitiesApi {
  register(provider: CapabilityProvider): () => Promise<void>
  list(): readonly CapabilityListing[]
}
