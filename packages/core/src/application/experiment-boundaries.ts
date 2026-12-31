import { AsyncLocalStorage } from 'node:async_hooks'

export type DecisionOrigin = {
  readonly actorId: string
  readonly source: 'decision' | 'actor_tree' | 'activity_script' | 'reflection' | 'other'
  readonly decisionId?: string
}
export type CommitIntent = DecisionOrigin & {
  readonly transactionId: string
  readonly opIndex?: number
  readonly opKind: 'express' | 'world_action' | 'mind_op' | 'reflection'
  readonly reflection?: {
    readonly operationIds: readonly string[]
    readonly recordIds: readonly string[]
    readonly habits: readonly { readonly habitId: string; readonly version: number }[]
  }
}

// Observers receive only detached metadata. Unlike the pausing gates below,
// they have no vote on a write, and their return values are never awaited.
export function observeTest<T>(observer: (event: T) => void, event: T) {
  try {
    const result: unknown = observer.call(testBoundaries(), event)
    if (result !== undefined) void Promise.resolve(result).catch(() => {})
  } catch {
    // A broken recorder must not change the outcome of an operation.
  }
}

/** Private Host instrumentation, installed only around an isolated test step.
 * No world object, store, callback or capability is supplied to a pack.
 * The scheduler has already chosen the writer. A test can delay it, never
 * choose a different proposal, change a fact or split a transaction. */
export interface TestBoundaries {
  decisionPrepared?(event: {
    readonly actorId: string
    readonly decisionId: string
    readonly activation: AbortSignal
  }): void
  operationCommitIntent?(event: CommitIntent): void
  operationOutcome?(
    event: DecisionOrigin & {
      readonly opIndex: number
      readonly opKind: Exclude<CommitIntent['opKind'], 'reflection'> | 'query'
      readonly callId?: string
      readonly status: 'accepted' | 'rejected' | 'skipped'
      readonly reason?: string
    },
  ): void
  decisionSettled?(
    event: DecisionOrigin & {
      readonly status:
        | 'answered'
        | 'abstained'
        | 'rejected'
        | 'budget_exhausted'
        | 'invalid_output'
        | 'interrupted'
        | 'stale'
        | 'inactive'
        | 'failed'
      readonly submitted: boolean
      readonly reason?: string
    },
  ): void
  beforeLease(): void | Promise<void>
  beforeCommit(): void
  released(): void | Promise<void>
  afterSubmit(): void | Promise<void>
  afterReflection?(actorId: string): void | Promise<void>
  activeNow(): number
  timeout(ms: number, lifetime: AbortSignal): AbortSignal
}
const tests = new AsyncLocalStorage<TestBoundaries>()
export function withTestBoundaries<T>(control: TestBoundaries, work: () => T) {
  return tests.run(control, work)
}
export const testBoundaries = () => tests.getStore()

type Park = (wait: Promise<void>) => Promise<void>
const reservations = new AsyncLocalStorage<Park>()
export function inTestSlot<T>(park: Park, work: () => T) {
  return reservations.run(park, work)
}
function suspend(wait: Promise<void>) {
  const park = reservations.getStore()
  return park ? park(wait) : wait
}

/** work owns all lease handling, including failed acquisition and fencing.
 * Never suspend inside a writer lease, database transaction or write lock. */
export async function testWrite<T>(gate: TestBoundaries, work: () => Promise<T>): Promise<T> {
  const blocked = gate.beforeLease()
  if (blocked) await suspend(blocked)
  try {
    return await work()
  } finally {
    const waiting = gate.released()
    if (waiting) await suspend(waiting)
  }
}

/** FIFO worker claim, applied inbox result and completed input share one
 * fencing token. The safe handoff is *after* processNext completes. */
const inputs = new AsyncLocalStorage<object>()
export function roundTest(coordinator: object) {
  const gate = testBoundaries()
  return gate && inputs.getStore() !== coordinator ? gate : undefined
}
export function testInput<T>(gate: TestBoundaries, coordinator: { yieldWriter(): void }, work: () => Promise<T>) {
  coordinator.yieldWriter()
  return testWrite(gate, () =>
    inputs.run(coordinator, async () => {
      try {
        return await work()
      } finally {
        coordinator.yieldWriter()
      }
    }),
  )
}
