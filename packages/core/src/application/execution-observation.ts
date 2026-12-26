import { AsyncLocalStorage } from 'node:async_hooks'
import type { CycleModelUsage } from '@perspectra/sdk'

const tokenKeys = [
  'inputTokens',
  'uncachedInputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'outputTokens',
  'totalTokens',
] as const
type Tokens = Partial<Record<(typeof tokenKeys)[number], number>>

function validUsage(usage: Tokens): boolean {
  const { inputTokens, uncachedInputTokens, cacheReadTokens, cacheWriteTokens } = usage
  if (!tokenKeys.some(key => usage[key] !== undefined)) return false
  for (const key of tokenKeys) {
    const value = usage[key]
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) return false
  }
  const parts = (uncachedInputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
  if (inputTokens === undefined) return parts === 0
  if (uncachedInputTokens !== undefined && cacheReadTokens !== undefined && cacheWriteTokens !== undefined)
    return parts === inputTokens
  return parts <= inputTokens
}

export interface ModelExecutionObservation {
  readonly logicalDecision?: boolean
  readonly invalidUsage?: boolean
  readonly httpAttempts?: number
  /** Positive evidence from local request validation, never inferred from a missing response. */
  readonly capacityRejected?: boolean
  readonly usage?: Tokens
}

/** Numeric observations only; model messages, credentials and endpoint details never enter this account. */
export class ExecutionModelAccount {
  #logicalDecisions = 0
  #invalidUsageReports = 0
  #sends = 0
  #transparent = 0
  #capacityRejected = 0
  #attempts = 0
  #retries = 0
  #usageReported = 0
  readonly #tokens: Tokens = {}

  send(): void {
    this.#sends++
  }

  attempt(ordinal: number): void {
    if (!Number.isSafeInteger(ordinal) || ordinal < 1) return
    if (ordinal === 1) this.#transparent++
    this.#attempts++
    if (ordinal > 1) this.#retries++
  }

  report(observation: ModelExecutionObservation): void {
    if (observation.logicalDecision) this.#logicalDecisions++
    if (
      observation.httpAttempts !== undefined &&
      Number.isSafeInteger(observation.httpAttempts) &&
      observation.httpAttempts >= 0
    ) {
      this.#transparent++
      if (observation.capacityRejected && observation.httpAttempts === 0) this.#capacityRejected++
      this.#attempts += observation.httpAttempts
      this.#retries += Math.max(0, observation.httpAttempts - 1)
    }
    if (observation.invalidUsage || (observation.usage !== undefined && !validUsage(observation.usage))) {
      this.#invalidUsageReports++
      return
    }
    if (observation.usage !== undefined) {
      this.#usageReported++
      for (const key of tokenKeys) {
        const value = observation.usage[key]
        if (value !== undefined) this.#tokens[key] = (this.#tokens[key] ?? 0) + value
      }
    }
  }

  /** No dispatch, or a local rejection for every reserved send in the whole activation.
   * Missing reports and earlier attempts are deliberately inconclusive. */
  confirmsNoDispatch(reservations: number): boolean {
    return (
      this.#attempts === 0 &&
      reservations === this.#sends &&
      this.#transparent === this.#sends &&
      this.#capacityRejected === this.#sends
    )
  }

  snapshot(): CycleModelUsage {
    return {
      logicalDecisions: this.#logicalDecisions,
      invalidUsageReports: this.#invalidUsageReports,
      sends: this.#sends,
      observedHttpAttempts: this.#attempts,
      observedHttpRetries: this.#retries,
      opaqueTransportCalls: Math.max(0, this.#sends - this.#transparent),
      usageReported: this.#usageReported,
      usageMissing: Math.max(0, this.#sends - this.#usageReported),
      ...this.#tokens,
    }
  }
}

const observation = new AsyncLocalStorage<readonly ExecutionModelAccount[]>()

export function withExecutionObservation<T>(account: ExecutionModelAccount, work: () => T): T {
  return observation.run([account], work)
}

/** Mirror the same sends, attempts and usage into the selected decision, including repairs. */
export function withDecisionObservation<T>(account: ExecutionModelAccount, work: () => T): T {
  account.report({ logicalDecision: true })
  return withActivationObservation(account, work)
}

/** Mirror a complete activation, across separate decisions, without losing the cycle counters. */
export function withActivationObservation<T>(account: ExecutionModelAccount, work: () => T): T {
  return observation.run([...(observation.getStore() ?? []), account], work)
}

export function recordExecutionModelSend(): void {
  observation.getStore()?.forEach(account => account.send())
}

export function recordExecutionModelObservation(value: ModelExecutionObservation): void {
  observation.getStore()?.forEach(account => account.report(value))
}

/** Background memory work belongs to the instance, outside any player request. */
export function withoutExecutionObservation<T>(work: () => T): T {
  return observation.exit(work)
}

export function recordExecutionModelAttempt(ordinal: number): void {
  observation.getStore()?.forEach(account => account.attempt(ordinal))
}
