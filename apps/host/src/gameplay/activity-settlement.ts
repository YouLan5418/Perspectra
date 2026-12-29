import type { ActivitySettlementInput, BusinessRejection } from '@perspectra/sdk'
import type { WorldEventDraft } from '@perspectra/sdk/contracts'
import { activityObject } from '@perspectra/core'
import type { SelectedBinding } from './activity-bindings.ts'
import { activityExact, activityPointEmissions, type ActivityStateRules } from './activity-state.ts'
import { activityNoteObservations, activityUpdatedEvent, attachActivityPoints } from './activity-lifecycle.ts'

/** The Host fixes identity, recipients and revision. An explicit self receipt never carries raw state or outcome. */
export function proposeSettlement(
  selected: SelectedBinding,
  rules: ActivityStateRules,
  input: ActivitySettlementInput,
  actionId: string,
): { event: WorldEventDraft; observations: readonly WorldEventDraft[] } | { rejected: BusinessRejection } {
  const raw = activityObject(structuredClone(selected.owner.settle!(structuredClone(input))))
  if (raw.status === 'rejected') {
    activityExact(raw, ['status', 'rejection'])
    const rejection = activityObject(raw.rejection)
    activityExact(rejection, ['code', 'message', ...(Object.hasOwn(rejection, 'details') ? ['details'] : [])])
    if (
      typeof rejection.code !== 'string' ||
      !rejection.code.trim() ||
      typeof rejection.message !== 'string' ||
      !rejection.message.trim() ||
      rejection.message.length > 2000
    )
      throw new TypeError('GAMEPLAY_SETTLEMENT_REJECTION_INVALID')
    if (rejection.details !== undefined) activityObject(rejection.details)
    return { rejected: rejection as unknown as BusinessRejection }
  }
  activityExact(raw, [
    'status',
    'game',
    ...(Object.hasOwn(raw, 'description') ? ['description'] : []),
    ...(Object.hasOwn(raw, 'audience') ? ['audience'] : []),
    ...(Object.hasOwn(raw, 'points') ? ['points'] : []),
  ])
  if (
    raw.status !== 'accepted' ||
    (Object.hasOwn(raw, 'audience') && raw.audience !== 'self') ||
    (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > 2000))
  )
    throw new TypeError('GAMEPLAY_SETTLEMENT_RESULT_INVALID')
  const { state, owner, binding } = selected
  const next = { ...state, revision: state.revision + 1, game: rules.game(raw.game, state.participants) }
  if (!Number.isSafeInteger(next.revision) || next.game.phase === 'host-aborted')
    throw new TypeError('GAMEPLAY_SETTLEMENT_STATE_INVALID')
  const event = activityUpdatedEvent({
    key: owner.key,
    state: next,
    actorId: input.actorId,
    actionId,
    operation: binding.id,
    operationRef: binding.operation,
    description: raw.description ?? '',
  })
  rules.state([event])
  const observations =
    raw.audience === 'self' && raw.description
      ? activityNoteObservations({
          state: next,
          notes: { [input.actorId]: raw.description },
          actorId: input.actorId,
          actionId,
          operation: binding.id,
        })
      : []
  return { event: attachActivityPoints(event, activityPointEmissions(raw.points, rules.points)), observations }
}

export function assertNoAdditionalProgress(key: string, events: readonly WorldEventDraft[]) {
  if (
    events.some(
      event => event.eventType === 'activity.updated' && (activityObject(event.data).activityKey ?? 'default') === key,
    )
  )
    throw new TypeError('GAMEPLAY_SETTLEMENT_CONFLICT: ' + key)
}
