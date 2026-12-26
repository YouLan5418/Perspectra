import type { RuntimeAvailabilityState } from '@perspectra/sdk/contracts'

/**
 * States whose cause is expected to clear without a Host action. A participant in one of these states keeps
 * its place in scheduling and is retried every Round, so one failed preparation does not remove it from the
 * world for good. Host-set states (provisioning, offline, disabled) stay blocking.
 *
 * `budget_unavailable` belongs here: the Model budget ledger is rebuilt for every Round and every Reaction
 * Wave, so losing one Round's race says nothing about the next Round.
 */
const SELF_CLEARING_AVAILABILITY_STATES: readonly RuntimeAvailabilityState[] = [
  'ready',
  'session_lag',
  'budget_unavailable',
]

/**
 * Provider-family states that are only retried while the quality backoff is present to decide when, so a
 * persistently failing Provider is not re-called every Round. A Provider fault and an unusable response mean
 * the same thing to a retry decision, so they share one backoff.
 */
const PROVIDER_QUALITY_AVAILABILITY_STATES: readonly RuntimeAvailabilityState[] = [
  'provider_output_invalid',
  'model_unavailable',
]

/** States a Scene Decision may schedule. The Scene has no Provider quality signal, so it lists both groups. */
export const SCHEDULABLE_AVAILABILITY_STATES: readonly RuntimeAvailabilityState[] = [
  ...SELF_CLEARING_AVAILABILITY_STATES,
  ...PROVIDER_QUALITY_AVAILABILITY_STATES,
]

/** Low-level turns can run before the first Application mount initializes the availability table. */
export function canActivateCharacter(
  state: RuntimeAvailabilityState | undefined,
  initial: RuntimeAvailabilityState,
): boolean {
  return SCHEDULABLE_AVAILABILITY_STATES.includes(state ?? initial)
}

/**
 * Whether any path may attempt this participant without an extra backoff signal: `ready`, plus the states
 * whose cause clears on its own. Paths that cannot consult the Provider quality backoff use only this rule,
 * so a Provider whose output was invalid is not re-called on every wave that has no backoff to gate it.
 */
export function alwaysRetryableAvailability(state: RuntimeAvailabilityState | undefined): boolean {
  return state !== undefined && SELF_CLEARING_AVAILABILITY_STATES.includes(state)
}

/** Whether this Round may attempt the participant instead of skipping it at the availability gate. */
export function retryableAvailability(
  state: RuntimeAvailabilityState | undefined,
  hasProviderQuality: boolean,
): boolean {
  if (alwaysRetryableAvailability(state)) return true
  return state !== undefined && PROVIDER_QUALITY_AVAILABILITY_STATES.includes(state) && hasProviderQuality
}

/** The transition that returns a retried participant to `ready`, or `undefined` when it was already ready. */
export function availabilityRecovery(
  state: RuntimeAvailabilityState | undefined,
): { readonly state: 'ready'; readonly reason: null } | undefined {
  if (state === 'ready' || state === undefined) return undefined
  return retryableAvailability(state, true) ? { state: 'ready', reason: null } : undefined
}
