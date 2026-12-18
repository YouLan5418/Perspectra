import type { WorldAddress } from '@perspectra/sdk/contracts'
import type { WorldStore } from '@perspectra/core/store'
import { branchScope } from '../store/world-store.ts'

export interface BranchInput {
  readonly store: WorldStore
  readonly address: WorldAddress
}

const orders = new WeakMap<object, { next: number; waiting: Map<number, () => void> }>()
// Only mounted coordinators participate in handoff. Never evict an arbitrary database writer.
export const mountedWriter = new WeakMap<object, { yieldWriter(): void }>()
// A speculative horizon belongs to this mount. Every other ordered user sees
// the caught-up prefix, including rules that read absence without naming a place.
type Projection = { current(): boolean; flush(): Promise<void> }
export const pendingProjection = new WeakMap<object, Projection>()
const dispatched = new WeakMap<object, number>()

function liveProjection(scope: object) {
  const projection = pendingProjection.get(scope)
  if (!projection || projection.current()) return projection
  // A cancelled speculative pass owns no durable future or writer lease.
  pendingProjection.delete(scope)
}

export function hasProjection(scope: object) {
  return dispatched.has(scope) || !!liveProjection(scope)
}

// Announce queued work synchronously, but only install the horizon in its own
// slot. Earlier writers must never materialize a future dispatch.
export async function orderProjection<T>(
  input: BranchInput & { readonly signal?: AbortSignal | undefined },
  owner: Projection,
  work: () => Promise<T>,
) {
  const scope = input.store[branchScope](input.address)
  dispatched.set(scope, (dispatched.get(scope) ?? 0) + 1)
  try {
    return await inOrder(input, work, owner)
  } finally {
    const remaining = dispatched.get(scope)! - 1
    if (remaining) dispatched.set(scope, remaining)
    else dispatched.delete(scope)
  }
}

/** Reserve synchronously at dispatch. Only adjudication waits. Removing a cancelled middle
 * slot must neither unblock its successor early nor leave it chained to an abandoned model. */
export function reserveOrder({ store, address }: BranchInput, signal?: AbortSignal, coordinator?: object) {
  signal?.throwIfAborted()
  const current = store.runtimeGuard(address, signal)
  const scope = store[branchScope](address)
  let queue = orders.get(scope)
  if (!queue) orders.set(scope, (queue = { next: 0, waiting: new Map() }))
  const { waiting } = queue
  function handoff() {
    const writer = mountedWriter.get(scope)
    if (writer !== coordinator) writer?.yieldWriter()
  }
  // An idle coordinator may still own the lease when a model starts.
  if (!waiting.size) handoff()
  const logicalOrder = queue.next++
  const ready = Promise.withResolvers<void>()
  waiting.set(logicalOrder, ready.resolve)
  let running = false
  function release() {
    if (running || !waiting.delete(logicalOrder)) return
    signal?.removeEventListener('abort', release)
    ready.resolve()
    waiting.values().next().value?.()
  }
  signal?.addEventListener('abort', release, { once: true })
  return {
    release,
    async run<T>(work: () => Promise<T>): Promise<T> {
      if (waiting.keys().next().value !== logicalOrder) await ready.promise
      signal?.throwIfAborted()
      if (!waiting.has(logicalOrder)) throw new Error('logical order already released')
      running = true
      try {
        if (!current()) throw new Error('branch runtime expired')
        handoff()
        const projection = liveProjection(scope)
        if (projection && projection !== coordinator) {
          await projection.flush()
          if (!current()) throw new Error('branch runtime expired')
        }
        return await work()
      } finally {
        running = false
        if (signal?.aborted) release()
      }
    },
  }
}

export async function inOrder<T>(
  input: BranchInput & { readonly signal?: AbortSignal | undefined },
  work: () => Promise<T>,
  coordinator?: object,
): Promise<T> {
  const order = reserveOrder(input, input.signal, coordinator)
  try {
    return await order.run(work)
  } finally {
    order.release()
  }
}
