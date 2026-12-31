/** Core CPU and request worker. Only the model-specific config crosses into this thread. */
import { parentPort, workerData } from 'node:worker_threads'
import { localTextClient } from './shared-e5.ts'
import { queryProvenance, recallSlots } from './recall-transfer.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { createWorkerRuntime, type CoreRuntimeConfig } from './runtime.ts'

if (!parentPort) throw new Error('Core worker requires a parent thread')
const snapshots = new Map<number, WorldJsonObject>()
const { runtimeConfig, sharedE5 } = workerData as { runtimeConfig: CoreRuntimeConfig; sharedE5?: boolean }
const port = parentPort,
  runtime = createWorkerRuntime(runtimeConfig, sharedE5 ? localTextClient(port) : undefined),
  controllers = new Map<number, AbortController>()
let running = false,
  closing = false

port.on('message', async (message: unknown) => {
  if (message === null || typeof message !== 'object') return
  const request = message as { type?: string; id?: number; input?: WorldJsonObject; slot?: number }
  if (request.type === 'abort' && Number.isSafeInteger(request.id)) {
    controllers.get(request.id!)?.abort(new Error('Core request cancelled'))
    return
  }
  if (request.type === 'close') {
    if (closing) return
    closing = true
    for (const controller of controllers.values()) controller.abort(new Error('Core worker closed'))
    await runtime.close()
    port.postMessage({ type: 'closed' })
    port.close()
    return
  }
  if (request.type !== 'run' || !Number.isSafeInteger(request.id) || !request.input) return
  const id = request.id!
  if (closing || running) {
    port.postMessage({ type: 'result', id, error: { message: 'Core 记忆 worker 正忙或已关闭。' } })
    return
  }
  running = true
  const controller = new AbortController()
  controllers.set(id, controller)
  try {
    const { slot, input } = request
    let pair: WorldJsonObject | undefined
    if (slot !== undefined) {
      if (input.operation !== 'recall' || !Number.isSafeInteger(slot) || slot < 0 || slot >= recallSlots)
        throw new Error('Invalid recall slot')
      pair =
        input.archive !== undefined && input.index !== undefined
          ? { archive: input.archive, index: input.index }
          : snapshots.get(slot)
      if (!pair) throw new Error('Missing recall snapshot')
    }
    // Runtime still verifies the archive, actor, scope and evidence for each request.
    const result = await runtime.run(pair ? { ...input, ...pair } : input, controller.signal)
    if (!controller.signal.aborted) {
      // Transfer the token-bounded query for in-process diagnostics, never
      // the full source text, keyword lists or intermediate rankings.
      const query = pair ? (result.query as WorldJsonObject) : undefined
      port.postMessage({
        type: 'result',
        id,
        result: pair
          ? {
              query: query
                ? {
                    ...queryProvenance(query),
                    semanticQuery: query.semanticQuery,
                    tokenCount: query.tokenCount,
                    truncated: query.truncated,
                  }
                : undefined,
              delivery: result.delivery,
              understandings: result.understandings,
              deliveryTrace: result.deliveryTrace,
            }
          : result,
      })
      if (slot !== undefined && pair) snapshots.set(slot, pair)
    }
  } catch (error) {
    if (!controller.signal.aborted)
      port.postMessage({
        type: 'result',
        id,
        error: { message: error instanceof Error ? error.message : 'Core 记忆处理失败。' },
      })
  } finally {
    controllers.delete(id)
    running = false
  }
})
