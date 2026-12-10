import type { WorldRoundSnapshot } from '@perspectra/core'
import type { CapabilityActionReceipt } from '@perspectra/sdk'
import type { WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { BoundReceiptSource } from '../host-capabilities.ts'
import type { ExternalQueueStamp } from './pack-modules.ts'

/** Reserved Host observation provenance, not a type available to incoming observation sources. */
export const externalActionReceiptType = 'perspectra.action-receipt@1'

export function checkedActionReceipt(input: CapabilityActionReceipt) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(key => !['actionId', 'outcome', 'text', 'wakeCharacter'].includes(key)) ||
    typeof input.actionId !== 'string' ||
    !input.actionId.trim() ||
    input.actionId.length > 256 ||
    (input.outcome !== 'applied' && input.outcome !== 'not-executed') ||
    (input.text !== undefined && (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 512)) ||
    (input.wakeCharacter !== undefined && typeof input.wakeCharacter !== 'boolean')
  )
    throw new TypeError('Invalid external action receipt')
  return {
    actionId: input.actionId,
    outcome: input.outcome,
    text: input.text ?? '',
    wakeCharacter: input.wakeCharacter === true,
  }
}

/** Correlate only in the effective committed prefix. The actor comes from the authoritative accepted action
 * of the same transaction, not from the provider message or from an ordinary status variable. */
export function receiptTarget(
  snapshot: Pick<WorldRoundSnapshot, 'events' | 'manifest'>,
  address: WorldAddress,
  source: BoundReceiptSource,
  actionId: string,
  activityId?: string,
): { readonly actorId: string; readonly allowWake: boolean } | undefined {
  const rows = snapshot.events.filter(event => {
    if (event.eventType !== 'status.updated') return false
    const stamp = (event.data as WorldJsonObject).externalQueue as ExternalQueueStamp | undefined
    return (
      stamp?.kind === 'host.queued-external-action/v1' &&
      stamp.actionId === actionId &&
      (activityId === undefined || stamp.activityId === activityId) &&
      stamp.branchId === address.branchId &&
      stamp.capability === source.id &&
      stamp.version === source.version &&
      source.methods.has(stamp.method)
    )
  })
  if (rows.length !== 1) return undefined
  const row = rows[0]!,
    status = row.data as WorldJsonObject
  const stamp = status.externalQueue as ExternalQueueStamp
  const statusSource = status.source as WorldJsonObject
  const action = snapshot.events.find(
    event =>
      event.transactionId === row.transactionId &&
      event.eventType === 'action.resolved' &&
      (event.data as WorldJsonObject).actionId === actionId &&
      (event.data as WorldJsonObject).accepted === true &&
      (event.data as WorldJsonObject).actionType === 'interact',
  )?.data as WorldJsonObject | undefined
  const actorId = action?.actorId
  if (
    typeof actorId !== 'string' ||
    statusSource?.kind !== 'operation' ||
    statusSource.actorId !== actorId ||
    !source.characters.includes(actorId) ||
    !snapshot.manifest.characters.some(c => c.characterId === actorId)
  )
    return undefined
  return {
    actorId,
    allowWake:
      stamp.allowWake === true &&
      source.methods.get(stamp.method)?.wakeCharacter === true &&
      !snapshot.manifest.playerBindings.some(binding => binding.characterId === actorId),
  }
}
