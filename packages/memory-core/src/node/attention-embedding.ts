import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { coreAssetDirectory, coreE5WorkerEntry, hasCoreAssets } from '../node-paths.ts'

export class E5InputTooLongError extends Error {
  readonly code = 'input_rejected'
  constructor() {
    super('Local E5 input exceeds the token limit')
  }
}

// Terminating a thread during native ONNX inference can crash sibling sessions on
// Windows. Keep this cancellable worker in its own process, without Host credentials.
function open(directory: string, batchSize?: number) {
  const entry = coreE5WorkerEntry()
  const args = entry.pathname.endsWith('.ts') ? ['--experimental-transform-types'] : []
  const child = spawn(process.execPath, [...args, fileURLToPath(entry), directory], {
    env: {},
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  const stopped = Promise.withResolvers<void>()
  let pending: ReturnType<typeof Promise.withResolvers<number[][]>> | undefined
  function failPending() {
    pending?.reject(new Error('Attention E5 worker stopped'))
    pending = undefined
  }
  function stop() {
    failPending()
    if (child.pid && child.exitCode === null && !child.killed) child.kill()
    return stopped.promise
  }
  child.on('error', stop)
  child.once('close', () => {
    failPending()
    stopped.resolve()
  })
  child.on('message', (reply: { error?: string; result?: { vectors: number[][] } }) => {
    if (reply.error === 'input_rejected') pending?.reject(new E5InputTooLongError())
    else if (reply.result) pending?.resolve(reply.result.vectors)
    else pending?.reject(new Error('Attention E5 request failed'))
    pending = undefined
  })
  return {
    stop,
    get active() {
      return child.connected && !child.killed
    },
    async encode(texts: readonly string[], query: boolean, signal: AbortSignal) {
      if (pending) throw new Error('Attention E5 worker busy')
      const request = (pending = Promise.withResolvers<number[][]>())
      signal.addEventListener('abort', stop, { once: true })
      try {
        child.send({ texts, query, batchSize }, error => {
          if (error) stop()
        })
        return await request.promise
      } finally {
        signal.removeEventListener('abort', stop)
      }
    },
  }
}

export function createAttentionEmbedding(directory = coreAssetDirectory(), batchSize?: number) {
  if (!hasCoreAssets(directory)) return
  let worker: ReturnType<typeof open> | undefined
  let closed = false
  return {
    async encode(texts: readonly string[], query: boolean, signal: AbortSignal) {
      signal.throwIfAborted()
      if (closed) throw new Error('Attention encoder closed')
      if (!worker?.active) worker = open(directory, batchSize)
      return worker.encode(texts, query, signal)
    },
    async close() {
      closed = true
      await worker?.stop()
    },
  }
}
