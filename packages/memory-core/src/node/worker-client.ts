import { MessagePort, Worker } from 'node:worker_threads'
import { sharedE5, type E5Request } from './shared-e5.ts'
import { resolve } from 'node:path'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { assertCoreAssets, coreAssetDirectory, coreE5WorkerEntry, coreWorkerEntry } from '../node-paths.ts'
import type { CoreRuntimeConfig } from './runtime.ts'
import type { EmbeddingTarget } from './embedding.ts'
import type { MemoryModel } from './utility.ts'
import { recallSlots, recallSnapshot } from './recall-transfer.ts'

export type CoreRunner = (
  input: WorldJsonObject,
  signal: AbortSignal,
  /** Host-side prefix check after a wait. Never sent to the worker. */
  recheckAfterWait?: () => void,
) => Promise<WorldJsonObject>

export interface MemoryRunners {
  readonly recall: CoreRunner
  readonly build: CoreRunner
  readonly close?: () => Promise<void>
}

export interface CoreWorkerOptions {
  readonly embedding?: EmbeddingTarget
  readonly entry?: URL | string
  readonly buildTimeoutMs?: number
  readonly recallTimeoutMs?: number
  readonly closeGraceMs?: number
}

type WorkerReply = {
  type?: string
  id?: number
  result?: WorldJsonObject
  error?: { message?: string }
}

function abortError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function positiveTimeout(value: number | undefined, fallback: number, name: string): number {
  const timeout = value ?? fallback
  if (!Number.isSafeInteger(timeout) || timeout < 1) throw new TypeError(`Invalid ${name}`)
  return timeout
}

function workerExecArgv(entry: URL | string): string[] {
  const location = entry instanceof URL ? entry.pathname : entry
  return /\.tsx?$/.test(location) ? ['--experimental-transform-types'] : []
}

function runtimeConfig(environment: NodeJS.ProcessEnv = {}): CoreRuntimeConfig {
  const protocol = environment.HCW_MODEL_PROTOCOL ?? 'openai',
    endpoint = environment.HCW_LOCAL_ENDPOINT ?? 'http://127.0.0.1:8045/v1/chat/completions',
    model = environment.HCW_LOCAL_MODEL ?? 'gemini-3.7-flash',
    apiKey = environment.HCW_LOCAL_API_KEY,
    modelConfig: MemoryModel = {
      protocol,
      endpoint,
      model,
      ...(apiKey ? { apiKey } : {}),
      ...(environment.HCW_MODEL_CACHE_MODE === 'opencode-go' ? { cacheMode: 'opencode-go' } : {}),
    },
    assetDirectory = environment.HCW_HINDSIGHT_ONNX_DIR
      ? resolve(environment.HCW_HINDSIGHT_ONNX_DIR)
      : coreAssetDirectory(),
    attemptsPath = environment.HCW_HINDSIGHT_UTILITY_ATTEMPTS
  return {
    model: modelConfig,
    assetDirectory,
    e5WorkerEntry: String(coreE5WorkerEntry()),
    ...(attemptsPath ? { utilityAttemptsFile: resolve(attemptsPath) } : {}),
  }
}

/** Checks only the local frozen E5 files. No interpreter or subprocess is involved. */
export function assertCoreEnvironment(): void {
  assertCoreAssets(coreAssetDirectory())
}

/** One request per worker thread. Builds get their own thread and release it on completion. */
export function coreRunner(environment: NodeJS.ProcessEnv = {}, options: CoreWorkerOptions = {}): CoreRunner {
  return isolatedRunner(environment, options)
}

function isolatedRunner(
  environment: NodeJS.ProcessEnv,
  options: CoreWorkerOptions,
  shared?: ReturnType<typeof sharedE5>,
): CoreRunner {
  return async (input, signal) => {
    const worker = openWorker(environment, options, shared)
    try {
      return await worker.run(input, signal)
    } finally {
      await worker.close()
    }
  }
}

/** A lazy, reusable Core thread. A new worker always starts with empty slots. */
export function createCoreWorker(environment: NodeJS.ProcessEnv = {}, options: CoreWorkerOptions = {}) {
  return openWorker(environment, options)
}

function openWorker(environment: NodeJS.ProcessEnv, options: CoreWorkerOptions, shared?: ReturnType<typeof sharedE5>) {
  const config = { ...runtimeConfig(environment), ...(options.embedding && { embedding: options.embedding }) },
    entry = options.entry ?? coreWorkerEntry(),
    buildTimeoutMs = positiveTimeout(options.buildTimeoutMs, 600_000, 'build timeout'),
    recallTimeoutMs = positiveTimeout(options.recallTimeoutMs, 120_000, 'recall timeout'),
    closeGraceMs = positiveTimeout(options.closeGraceMs, 400, 'close grace')
  const installed: WorldJsonObject[] = []
  let replacement = 0
  let worker: Worker | undefined,
    pending:
      | {
          id: number
          resolve: (value: WorldJsonObject) => void
          reject: (error: Error) => void
          cleanup: () => void
        }
      | undefined,
    nextId = 0,
    closed = false,
    stopping: Promise<void> | undefined,
    closeAck: (() => void) | undefined

  const failPending = (error: Error) => {
    const request = pending
    if (!request) return
    pending = undefined
    request.cleanup()
    request.reject(error)
  }

  const stopWorker = (graceful: boolean): Promise<void> => {
    if (stopping) return stopping
    const current = worker
    worker = undefined
    if (!current) return Promise.resolve()
    stopping = (async () => {
      if (graceful) {
        const acknowledged = new Promise<void>(resolveAck => {
          closeAck = resolveAck
        })
        let graceTimer: NodeJS.Timeout | undefined
        try {
          current.postMessage({ type: 'close' })
          await Promise.race([
            acknowledged,
            new Promise<void>(resolveTimeout => {
              graceTimer = setTimeout(resolveTimeout, closeGraceMs)
            }),
          ])
        } catch {
          // Termination below is authoritative if the worker cannot close itself.
        } finally {
          if (graceTimer) clearTimeout(graceTimer)
          closeAck = undefined
        }
      }
      await current.terminate()
    })().finally(() => {
      stopping = undefined
    })
    return stopping
  }

  const startWorker = (): Worker => {
    const current = new Worker(entry, {
      workerData: { runtimeConfig: config, sharedE5: !!shared },
      env: {},
      execArgv: workerExecArgv(entry),
    })
    installed.length = 0
    replacement = 0
    worker = current
    current.on('message', (value: unknown) => {
      if (shared && (value as WorkerReply)?.type === 'e5') {
        const batch = value as E5Request
        if (batch.reply instanceof MessagePort) {
          if (current === worker && pending) shared.accept(batch)
          else batch.reply.close()
        }
        return
      }
      if (value !== null && typeof value === 'object' && (value as WorkerReply).type === 'closed') {
        closeAck?.()
        return
      }
      const reply = value as WorkerReply,
        request = pending
      if (!request || reply?.type !== 'result' || reply.id !== request.id) return
      pending = undefined
      request.cleanup()
      if (reply.error) request.reject(new Error(reply.error.message || 'Core 记忆处理失败。'))
      else if (reply.result !== null && typeof reply.result === 'object' && !Array.isArray(reply.result))
        request.resolve(reply.result)
      else {
        request.reject(new Error('Core 记忆返回了无效 JSON。'))
        void stopWorker(false)
      }
    })
    current.on('error', () => {
      failPending(new Error('Core 记忆 worker 失败。'))
      void stopWorker(false)
    })
    current.on('exit', code => {
      if (worker === current) worker = undefined
      if (pending) failPending(new Error(`Core 记忆 worker 意外退出（${code}）。`))
    })
    return current
  }

  const run: CoreRunner = async (input, signal, recheckAfterWait) => {
    if (closed) throw new Error('Core 记忆会话已关闭。')
    if (signal.aborted) throw abortError('Core 记忆处理已取消。')
    if (pending) throw new Error('请等待当前记忆处理完成。')
    const restart = stopping
    if (restart) await restart
    if (closed) throw new Error('Core 记忆会话已关闭。')
    if (signal.aborted) throw abortError('Core 记忆处理已取消。')
    if (pending) throw new Error('请等待当前记忆处理完成。')
    if (restart) recheckAfterWait?.()
    const current = worker ?? startWorker(),
      id = ++nextId,
      timeout = input.operation === 'build' ? buildTimeoutMs : recallTimeoutMs
    return new Promise<WorldJsonObject>((resolveResult, rejectResult) => {
      const cleanup = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
        },
        terminate = (error: Error) => {
          if (pending?.id !== id) return
          failPending(error)
          try {
            current.postMessage({ type: 'abort', id })
          } catch {
            // The worker is already exiting.
          }
          void stopWorker(true)
        },
        abort = () => terminate(abortError('Core 记忆处理已取消。')),
        timer = setTimeout(() => terminate(new Error('Core 记忆处理超时。')), timeout)
      const file = options.entry === undefined ? recallSnapshot(input) : undefined
      const hit = file ? installed.indexOf(file) : -1
      const slot = hit >= 0 ? hit : replacement
      // At most one request runs at once. Publish the new slot only on a
      // successful reply so cancellation or a rejected archive cannot desync it.
      pending = {
        id,
        resolve: result => {
          if (file && hit < 0) {
            installed[slot] = file
            replacement = (slot + 1) % recallSlots
          }
          resolveResult(result)
        },
        reject: rejectResult,
        cleanup,
      }
      signal.addEventListener('abort', abort, { once: true })
      try {
        const payload = { ...input }
        if (hit >= 0) {
          delete payload.archive
          delete payload.index
        }
        current.postMessage({ type: 'run', id, input: payload, ...(file && { slot }) })
      } catch {
        terminate(new Error('Core 记忆请求发送失败。'))
      }
    })
  }

  return {
    run,
    async close(): Promise<void> {
      installed.length = 0
      if (closed) {
        if (stopping) await stopping
        return
      }
      closed = true
      failPending(new Error('Core 记忆会话已关闭。'))
      await stopWorker(true)
    },
  }
}

/** The scheduler admits two actors. Share one worker per model, with one cancellable waiting slot. */
function queueRecalls(runners: MemoryRunners): MemoryRunners {
  let active = false
  let closed = false
  let waiting: ((error?: Error) => void) | undefined
  const check = (signal: AbortSignal) => {
    if (closed) throw new Error('Core 记忆会话已关闭。')
    if (signal.aborted) throw abortError('Core 记忆处理已取消。')
  }
  const release = () => {
    // Transfer the slot directly so a later caller cannot overtake the resumed actor.
    if (waiting) waiting()
    else active = false
  }
  return {
    build: runners.build,
    async recall(input, signal, recheckAfterWait) {
      check(signal)
      const queued = active
      if (queued) {
        if (waiting) throw new Error('Core 记忆召回队列已满。')
        await new Promise<void>((resolveWait, rejectWait) => {
          const abort = () => finish(abortError('Core 记忆处理已取消。'))
          const finish = (error?: Error) => {
            signal.removeEventListener('abort', abort)
            waiting = undefined
            if (error) rejectWait(error)
            else resolveWait()
          }
          waiting = finish
          signal.addEventListener('abort', abort, { once: true })
        })
      } else active = true
      try {
        if (queued) {
          check(signal)
          recheckAfterWait?.()
        }
        return await runners.recall(input, signal, recheckAfterWait)
      } finally {
        release()
      }
    },
    async close() {
      closed = true
      waiting?.(new Error('Core 记忆会话已关闭。'))
      await runners.close?.()
    },
  }
}

/** One runner group per memory model; each worker receives only that model's credentials. */
export function coreRunnerGroups(
  dataDirectory: string,
  start?: (environment: NodeJS.ProcessEnv) => MemoryRunners,
  embedding?: EmbeddingTarget,
) {
  const shared = start ? undefined : sharedE5(embedding?.parameters)
  const open =
    start ??
    ((environment: NodeJS.ProcessEnv) => {
      const options = embedding ? { embedding } : {}
      const worker = openWorker(environment, options, shared)
      return { recall: worker.run, build: isolatedRunner(environment, options, shared), close: worker.close }
    })
  const groups = new Map<string, MemoryRunners>()
  let closed = false,
    closing: Promise<void> | undefined
  return {
    runnersFor(target: MemoryModel): MemoryRunners {
      if (closed) throw new Error('Core memory runner groups are closed')
      const cacheMode = target.cacheMode === 'opencode-go' ? target.cacheMode : undefined
      const key = JSON.stringify([target.protocol, target.endpoint, target.model, target.apiKey ?? '', cacheMode])
      let runners = groups.get(key)
      if (runners === undefined) {
        const opened = open({
          HCW_LOCAL_MODEL: target.model,
          HCW_LOCAL_ENDPOINT: target.endpoint,
          HCW_MODEL_PROTOCOL: target.protocol,
          ...(cacheMode ? { HCW_MODEL_CACHE_MODE: cacheMode } : {}),
          HCW_LOCAL_API_KEY: target.apiKey ?? '',
          HCW_HINDSIGHT_UTILITY_ATTEMPTS: resolve(dataDirectory, 'memory-core', 'utility-attempts.jsonl'),
        })
        runners = queueRecalls(opened)
        groups.set(key, runners)
      }
      return runners
    },
    async close(): Promise<void> {
      if (closing) return closing
      closed = true
      closing = Promise.all([shared?.close(), ...[...groups.values()].map(runners => runners.close?.())]).then(
        () => undefined,
      )
      await closing
    },
  }
}
