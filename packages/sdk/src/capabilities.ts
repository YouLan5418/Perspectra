import type { WorldAddress, WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'

export interface CapabilityMethod {
  readonly arguments: WorldJsonObject
  readonly result: WorldJsonObject
  /** `external` for anything that can queue, write or change state outside Perspectra. */
  readonly effect: 'read' | 'external'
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
export type CapabilityObservationReceipt =
  | { readonly admission: 'accepted' | 'duplicate'; readonly processing: 'recorded' }
  | { readonly admission: 'busy' | 'unavailable' }
export interface CapabilityWorld {
  readonly address: WorldAddress
  readonly worldVersion: string
  /** Bound by the host to the pack's declared NPCs; never accepts caller-supplied Context. */
  readonly requestCharacter: (characterId: string, signal?: AbortSignal) => Promise<WorldJsonObject>
  /** Exists only when the active pack grants this source an observation type. No narrator or world-write API. */
  readonly submitObservation?: (
    observation: CapabilityObservation,
    signal?: AbortSignal,
  ) => Promise<CapabilityObservationReceipt>
}
export interface CapabilityService {
  /** Host action ID, when invoked by a declared game action. Correlation only, not a retry guarantee. */
  invoke(
    method: string,
    args: WorldJsonObject,
    actorId: string,
    signal: AbortSignal,
    actionId?: string,
  ): Promise<CapabilityOutcome>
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
