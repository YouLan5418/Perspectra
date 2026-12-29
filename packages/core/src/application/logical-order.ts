import { testBoundaries, inTestSlot } from './experiment-boundaries.ts'
import type { WorldAddress } from '@perspectra/sdk/contracts'
import type { WorldStore } from '@perspectra/core/store'
import { branchScope } from '../store/world-store.ts'

export interface BranchInput {
  readonly store: WorldStore
  readonly address: WorldAddress
}

/** Core-owned observations for a single dynamic turn. Undefined means a strict barrier. */
export interface SceneAccess {
  readonly turn: object
  readonly resources: ReadonlySet<string>
}
interface Slot {
  thinking?: SceneAccess | undefined
  wake?: (() => void) | undefined
}
type Queue = { waiting: Set<Slot>; writing: boolean; parked?: Slot }
const orders = new WeakMap<object, Queue>()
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

/** Only a proven local proposal can pass a model still thinking in a disjoint scene.
 * Every actual writer (including its asynchronous callbacks) remains exclusive. */
export function reserveOrder({ store, address }: BranchInput, signal?: AbortSignal, coordinator?: object) {
  signal?.throwIfAborted()
  const current = store.runtimeGuard(address, signal)
  const scope = store[branchScope](address)
  const queue: Queue = orders.get(scope) ?? { waiting: new Set<Slot>(), writing: false }
  orders.set(scope, queue)
  const { waiting } = queue
  const slot: Slot = {}
  function notify() {
    if (queue.writing || queue.parked) return
    // A ready waiter is itself a barrier. Only the first one can make progress.
    for (const other of waiting) {
      if (other.thinking) continue
      other.wake?.()
      return
    }
  }
  function admitted(local: SceneAccess | undefined) {
    if (queue.writing || queue.parked) return false
    for (const prior of waiting) {
      if (prior === slot) return true
      if (!local || prior.thinking?.turn !== local.turn || hasProjection(scope)) return false
      for (const resource of local.resources) if (prior.thinking.resources.has(resource)) return false
    }
    return false
  }
  function handoff() {
    const writer = mountedWriter.get(scope)
    if (writer !== coordinator) writer?.yieldWriter()
  }
  // An idle coordinator may still own the lease when a model starts.
  if (!waiting.size) handoff()
  waiting.add(slot)
  let running = false
  function release() {
    if (running || !waiting.delete(slot)) return
    signal?.removeEventListener('abort', release)
    slot.wake?.()
    notify()
  }
  signal?.addEventListener('abort', release, { once: true })
  return {
    release,
    thinking(access: SceneAccess | undefined) {
      slot.thinking = access
      if (access) notify()
    },
    async run<T>(work: (early: boolean) => Promise<T>, local?: SceneAccess): Promise<T> {
      slot.thinking = undefined
      while (waiting.has(slot) && !admitted(local)) {
        await new Promise<void>(wake => {
          slot.wake = wake
        })
        slot.wake = undefined
      }
      signal?.throwIfAborted()
      if (!waiting.has(slot)) throw new Error('logical order already released')
      const early = waiting.values().next().value !== slot
      running = queue.writing = true
      try {
        if (!current()) throw new Error('branch runtime expired')
        handoff()
        const projection = liveProjection(scope)
        if (projection && projection !== coordinator) {
          await projection.flush()
          if (!current()) throw new Error('branch runtime expired')
        }
        if (testBoundaries()) {
          // Retain the scheduler's existing reservation, including a disjoint
          // turn admitted early. The paused task is not an active writer.
          return await inTestSlot(
            async wait => {
              queue.parked = slot
              queue.writing = false
              try {
                await wait
              } finally {
                delete queue.parked
                queue.writing = true
              }
            },
            () => work(early),
          )
        }
        return await work(early)
      } finally {
        running = queue.writing = false
        if (signal?.aborted) release()
        else notify()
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
