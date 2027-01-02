import { activityProgress, type WorldRoundSnapshot } from '@perspectra/core'
import { canonicalizeWorldJson, hashWorldJson } from '@perspectra/sdk/contracts'
import type { ExternalActionEntry } from '@perspectra/core/store'
import { validateReceiptData, type AsyncReceiptPolicy, type BoundReceiptSource } from '../host-capabilities.ts'
import type { CapabilityActionReceipt } from '@perspectra/sdk'
import type { RulebookEvent, WorldAddress, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { ExternalQueueStamp } from './pack-modules.ts'

/** Binding is to the original activity instance and its current participants, not to an old turn number. */
export function currentReceiptActivity(
  snapshot: WorldRoundSnapshot,
  entry: Pick<ExternalActionEntry, 'activityId' | 'actorId'>,
) {
  if (entry.activityId === undefined) return undefined
  return [...activityProgress(snapshot.events)].find(
    ([, state]) => state.id === entry.activityId && state.game.active && state.participants.includes(entry.actorId),
  )
}

export function receiptActivityRevision(current: number, original: number | undefined): WorldJsonObject {
  return {
    activityRevision: current,
    ...(original === undefined ? {} : { originalActivityRevision: original, revisionChanged: original !== current }),
  }
}

/** Reserved Host observation provenance, not a type available to incoming observation sources. */
export const externalActionReceiptType = 'perspectra.action-receipt@1'

export function checkedActionReceipt(input: CapabilityActionReceipt) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(key => !['actionId', 'outcome', 'text', 'wakeCharacter', 'data'].includes(key)) ||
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
    ...(input.data === undefined ? {} : { data: input.data }),
  }
}

export function externalReceiptFingerprint(
  receipt: ReturnType<typeof checkedActionReceipt>,
  policy?: AsyncReceiptPolicy,
) {
  if (canonicalizeWorldJson(receipt).byteLength > 65_536) throw new TypeError('External receipt exceeds size limit')
  if (receipt.data !== undefined && (!policy?.dataSchema || !validateReceiptData(policy, receipt.data)))
    throw new TypeError('External receipt data does not match its declared schema')
  if (receipt.outcome === 'applied' && policy?.dataSchema && receipt.data === undefined)
    throw new TypeError('External applied receipt requires structured data')
  return hashWorldJson('external-action-terminal', receipt)
}

export function receiptIntent(
  entry: ExternalActionEntry,
  snapshot: WorldRoundSnapshot,
  source: BoundReceiptSource,
): AsyncReceiptPolicy | undefined {
  if (
    !entry.asyncReceipt ||
    entry.capability !== source.id ||
    entry.version !== source.version ||
    !source.characters.includes(entry.actorId) ||
    !snapshot.manifest.characters.some(c => c.characterId === entry.actorId)
  )
    return undefined
  return source.methods.get(entry.method)
}

type QueuedAction = Pick<
  ExternalActionEntry,
  'actorId' | 'operation' | 'actionId' | 'capability' | 'version' | 'method' | 'activityId'
> & {
  readonly branchId: string
  readonly allowWake?: boolean
}

/** 新记录和旧档印章均绑定原操作，回执不能自行指定执行者。 */
export function queuedAction(event: RulebookEvent): QueuedAction | undefined {
  const data = event.data as WorldJsonObject
  if (event.eventType === 'external-action.recorded') return data.kind === 'queued' ? (data as QueuedAction) : undefined
  if (event.eventType !== 'status.updated') return undefined
  const stamp = data.externalQueue as ExternalQueueStamp | undefined
  const source = data.source as WorldJsonObject
  if (
    stamp?.kind !== 'host.queued-external-action/v1' ||
    source?.kind !== 'operation' ||
    typeof source.actorId !== 'string' ||
    typeof source.operation !== 'string'
  )
    return undefined
  return { ...stamp, actorId: source.actorId, operation: source.operation }
}

export function originCommitted(snapshot: WorldRoundSnapshot, entry: ExternalActionEntry): boolean {
  const queued = snapshot.events.find(event => {
    if (event.seq <= entry.baseSeq) return false
    const stamp = queuedAction(event)
    return (
      stamp?.actionId === entry.actionId &&
      stamp.branchId === event.address.branchId &&
      stamp.capability === entry.capability &&
      stamp.version === entry.version &&
      stamp.method === entry.method &&
      stamp.activityId === entry.activityId &&
      stamp.actorId === entry.actorId &&
      stamp.operation === entry.operation
    )
  })
  if (!queued) return false
  return snapshot.events.some(event => {
    if (event.transactionId !== queued.transactionId || event.eventType !== 'action.resolved') return false
    const row = event.data as WorldJsonObject
    return (
      row.actionId === entry.actionId &&
      row.accepted === true &&
      row.actorId === entry.actorId &&
      row.actionType === 'interact'
    )
  })
}

/** Correlate only in the effective committed prefix. The actor comes from the authoritative accepted action
 * of the same transaction, not from the provider message or from an ordinary status variable. */
export function receiptTarget(
  snapshot: Pick<WorldRoundSnapshot, 'events' | 'manifest'>,
  address: WorldAddress,
  source: BoundReceiptSource,
  actionId: string,
  activityId?: string,
):
  | { readonly actorId: string; readonly method: string; readonly activityId?: string; readonly allowWake: boolean }
  | undefined {
  const rows = snapshot.events.filter(event => {
    const stamp = queuedAction(event)
    return (
      stamp?.actionId === actionId &&
      (activityId === undefined || stamp.activityId === activityId) &&
      stamp.branchId === address.branchId &&
      stamp.capability === source.id &&
      stamp.version === source.version &&
      source.methods.has(stamp.method)
    )
  })
  if (rows.length !== 1) return undefined
  const row = rows[0]!
  const stamp = queuedAction(row)!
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
    stamp.actorId !== actorId ||
    !source.characters.includes(actorId) ||
    !snapshot.manifest.characters.some(c => c.characterId === actorId)
  )
    return undefined
  return {
    actorId,
    method: stamp.method,
    ...(stamp.activityId === undefined ? {} : { activityId: stamp.activityId }),
    allowWake:
      stamp.allowWake === true &&
      source.methods.get(stamp.method)?.wakeCharacter === true &&
      !snapshot.manifest.playerBindings.some(binding => binding.characterId === actorId),
  }
}
