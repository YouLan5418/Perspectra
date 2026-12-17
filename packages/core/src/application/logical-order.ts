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
