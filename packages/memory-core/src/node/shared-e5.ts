import { once } from 'node:events'
import { MessageChannel, type MessagePort, Worker } from 'node:worker_threads'
import { coreAssetDirectory, coreE5WorkerEntry } from '../node-paths.ts'
import { createE5Worker } from './e5-client.ts'
import { projectionTokenizer } from './e5-tokenizer.ts'
import type { EmbeddingTarget } from './embedding.ts'

type Options = Pick<EmbeddingTarget['parameters'], 'e5BatchSize' | 'e5TimeoutMs'>
type Request = { value: string; prefix: 'query' | 'passage' } | { texts: readonly string[]; query: boolean }
export interface E5Request {
  type: 'e5'
  reply: MessagePort
}

/** Each Core run is serial. Route one private channel through the Host, then
 * send text, counts and vectors directly until that operation finishes. */
export function localTextClient(port: MessagePort) {
  function connect(signal: AbortSignal) {
    const { port1, port2 } = new MessageChannel()
    const disconnected = new AbortController()
    port1.once('close', () => disconnected.abort())
    port.postMessage({ type: 'e5', reply: port2 } satisfies E5Request, [port2])
    return { reply: port1, signal: AbortSignal.any([signal, disconnected.signal]) }
  }
  let connection: ReturnType<typeof connect> | undefined
  const close = () => {
    connection?.reply.close()
    connection = undefined
  }
  async function exchange(request: Request, signal: AbortSignal) {
    signal.throwIfAborted()
    const current = (connection ??= connect(signal))
    current.reply.postMessage(request)
    const [result] = await once(current.reply, 'message', { signal: current.signal })
    if (result === null) throw new Error('Local E5 request failed')
    return result
  }
  return {
    count: (value: string, prefix: 'query' | 'passage', signal: AbortSignal): Promise<number> =>
      exchange({ value, prefix }, signal),
    encode: (texts: readonly string[], query: boolean, signal: AbortSignal): Promise<number[][]> =>
      exchange({ texts, query }, signal),
    close,
  }
}

/** One lazy vocabulary per world. Counts are independent of the native session:
 * remote providers can enforce their budgets without ever loading ONNX. */
export function sharedE5(parameters?: Options) {
  let worker: Worker | undefined
  let closed = false
  function start() {
    const entry = coreE5WorkerEntry()
    const current = new Worker(entry, {
      workerData: {
        directory: coreAssetDirectory(),
        shared: true,
        entry: entry.href,
        parameters: parameters && { e5BatchSize: parameters.e5BatchSize, e5TimeoutMs: parameters.e5TimeoutMs },
      },
      env: {},
      execArgv: entry.pathname.endsWith('.ts') ? ['--experimental-transform-types'] : [],
    })
    // All channels disconnect on failure. Never replay another caller's text.
    const reset = () => {
      if (worker === current) worker = undefined
    }
    current.once('error', reset)
    current.once('exit', reset)
    return current
  }
  return {
    accept({ reply }: E5Request) {
      if (closed) return reply.close()
      const current = (worker ??= start())
      current.postMessage(reply, [reply])
    },
    async close() {
      closed = true
      await worker?.terminate()
    },
  }
}

/** Both standalone Core and the world's local worker verify exactly one
 * vocabulary, and replace a failed native session without replaying input. */
export function localText(directory: string, entry: URL, parameters?: Options) {
  let tokenizer: ReturnType<typeof projectionTokenizer> | undefined
  const vocabulary = () => (tokenizer ??= projectionTokenizer(directory))
  const open = () => createE5Worker(directory, entry, (text, query) => vocabulary().tokens(text, query))
  let encoder = open(),
    closed = false
  return {
    count: (value: string, prefix: 'query' | 'passage') => vocabulary().count(value, prefix),
    async encode(texts: readonly string[], query: boolean, signal: AbortSignal) {
      // A warm vocabulary needs no separate load before budgeting passages.
      if (!texts.length && tokenizer) return []
      const current = encoder
      try {
        return (await current.encode(texts, query, signal, parameters?.e5BatchSize, parameters?.e5TimeoutMs)).vectors
      } catch (error) {
        try {
          await current.close()
        } finally {
          if (!closed) encoder = open()
        }
        throw error
      }
    },
    async close() {
      closed = true
      await encoder.close()
    },
  }
}

/** Native inference is serial. Token counts do not have to wait for it. */
export function localTextService(directory: string, entry: URL, parameters?: Options) {
  const text = localText(directory, entry, parameters)
  let tail = Promise.resolve()
  return (reply: MessagePort) => {
    const controller = new AbortController()
    reply.once('close', () => controller.abort())
    const { signal } = controller
    reply.on('message', (request: Request) => {
      if ('value' in request) {
        try {
          reply.postMessage(text.count(request.value, request.prefix))
        } catch {
          reply.postMessage(null)
        }
        return
      }
      tail = tail.then(async () => {
        if (signal.aborted) return
        try {
          const vectors = await text.encode(request.texts, request.query, signal)
          if (!signal.aborted) reply.postMessage(vectors)
        } catch {
          if (!signal.aborted) reply.postMessage(null)
        }
      })
    })
  }
}
