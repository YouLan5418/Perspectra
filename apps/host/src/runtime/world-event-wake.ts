import { randomUUID } from 'node:crypto'
import {
  ExecutionModelAccount,
  withActivationObservation,
  type ActivationTurn,
  type CharacterTurnResult,
  type ExecutionCycleControl,
} from '@perspectra/core'
import { brandId } from '@perspectra/sdk/contracts'
import type { EventWake, WorldEventRuntime } from './world-events.ts'

/** One durable claim per admitted decision. The selected branch still validates every transition. */
export async function activateEventWake(
  control: ExecutionCycleControl,
  wake: EventWake,
  delivery: {
    readonly service: Pick<WorldEventRuntime, 'markWake'>
    readonly path: string
    readonly publicationOnly: boolean
    createTurn(): ActivationTurn
    yieldWriter(): Promise<void>
    blockCapacity(): void
  },
) {
  const { service, path, publicationOnly } = delivery
  const id = brandId(wake.recipient, 'CharacterId')
  const claim = 'event-decision:' + randomUUID()
  let work: Promise<CharacterTurnResult> | undefined
  let lifetime: AbortSignal | undefined
  const activate: Parameters<ExecutionCycleControl['activate']>[1] = async (signal, onProgress) => {
    if (!(await service.markWake(path, wake.key, 'claimed', signal, claim)))
      return { status: 'inactive', calls: 0, controlledCommitted: false, publicationCommitted: false }
    const account = new ExecutionModelAccount()
    let reservations = 0
    let effect = false
    let completed = false
    try {
      signal.throwIfAborted()
      const result = await withActivationObservation(account, () =>
        delivery.createTurn().run(id, {
          signal,
          maxCalls: 2,
          maxModelCalls: 2,
          ...(publicationOnly && { publicationOnly }),
          focusObservationSeq: wake.observationSeq,
          beforeModelCall: () => {
            if (reservations >= 2) throw new Error('event decision model call limit')
            reservations++
          },
          onProgress: value => {
            effect ||= value.controlledCommitted || value.publicationCommitted
            onProgress(value)
          },
          onCommitted: () => {
            effect = true
          },
        }),
      )
      effect ||= result.controlledCommitted || result.publicationCommitted || Boolean(result.mindOpsCommitted)
      completed =
        result.status === 'abstained' ||
        (publicationOnly ? result.publicationCommitted : result.status === 'published' || result.controlledCommitted)
      if (!completed && (effect || !account.confirmsNoDispatch(reservations)))
        console.warn('[worldEvents] unconfirmed character decision; automatic retry withheld')
      return result
    } finally {
      // A failed claim acknowledgement is already outside this block. Never requeue
      // uncertain dispatches, committed effects or a failed completion acknowledgement.
      if (completed || (!effect && account.confirmsNoDispatch(reservations))) {
        if (!completed && reservations > 0) delivery.blockCapacity()
        await delivery.yieldWriter()
        await service.markWake(path, wake.key, completed ? 'completed' : 'pending', AbortSignal.timeout(5000), claim)
      }
    }
  }
  const activation = await control.activate(id, (signal, onProgress) => {
    lifetime = signal
    work = activate(signal, onProgress)
    return work
  })
  // Core can acknowledge cancellation while the actor is still releasing its claim.
  // Drain that work before the Host admits a new player action.
  try {
    await work
  } catch (error) {
    if (!lifetime?.aborted || error !== lifetime.reason) throw error
  }
  return activation
}
