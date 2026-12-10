import type { WorldAddress } from '@perspectra/sdk/contracts'

export type ExternalTurnBlock =
  | 'host-busy'
  | 'host-not-ready'
  | 'activity-in-progress'
  | 'role-inactive'
  | 'external-outcome-unknown'

/** Raised only before entering the ordinary NPC turn, so a caller can distinguish rejection from uncertainty. */
export class ExternalTurnNotAdmitted extends Error {
  constructor(readonly reason: ExternalTurnBlock) {
    super(reason)
  }
}

export interface ExternalCharacterResult {
  readonly status: string
  readonly calls: number
  readonly expressions: readonly { readonly speaker: string; readonly speakerId: string; readonly text: string }[]
}

/** Trusted Host seam. A grant pins a single selected runtime, rather than following future selections. */
export interface ExternalCharacterControl {
  readonly address: WorldAddress
  live(): boolean
  inspect(): { readonly characterIds: readonly string[]; readonly blocked: ExternalTurnBlock | null }
  request(characterId: string, signal: AbortSignal): Promise<ExternalCharacterResult>
}
