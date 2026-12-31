import { hashWorldJson } from '@perspectra/sdk/contracts'
import { DebugFault } from '../debug/validate.ts'
import {
  EnvironmentFault,
  normalizeProtocols,
  type EnvironmentDiagnostic,
  type EnvironmentHandle,
  type EnvironmentOrigin,
  type EnvironmentRequest,
  type EnvironmentResult,
  type EnvironmentTarget,
} from './protocol.ts'

type Write = EnvironmentRequest<'submit' | 'advance' | 'fork' | 'snapshot.save' | 'ack'>
type Create = EnvironmentRequest<'create'>
type Receipt<T> = { digest: string; result: Promise<T> }
type Task<T> = () => Promise<T> | T

function conflict(pointer = '/requestId'): never {
  throw new EnvironmentFault('session', 'REQUEST_ID_CONFLICT', pointer, '请求编号或创建序号已用于其他操作。')
}
function digest(request: Write | Create) {
  const canonical =
    request.method === 'create'
      ? { ...request, params: { ...request.params, protocols: normalizeProtocols(request.params.protocols) } }
      : request
  return hashWorldJson('perspectra/environment/request', canonical)
}
function notFound(): never {
  throw new EnvironmentFault('session', 'INSTANCE_NOT_FOUND', '/params/target', '找不到指定实例或其终止回执。')
}

// A rejected operation is a receipt too. structuredClone(Error) would discard custom fields.
async function copy<T>(result: Promise<T>): Promise<T> {
  try {
    return structuredClone(await result)
  } catch (error) {
    if (error instanceof EnvironmentFault || error instanceof DebugFault) {
      // Debug diagnostics can also contain disclosures outside the environment protocol.
      const diagnostic: EnvironmentDiagnostic = error.diagnostic
      const { layer, code, pointer, message, retryable } = diagnostic
      const extra: Partial<EnvironmentDiagnostic> = { retryable }
      for (const field of ['committedThroughSeq', 'nextCreateSeq', 'releasedThrough'] as const)
        if (diagnostic[field] !== undefined) extra[field] = diagnostic[field]
      throw new EnvironmentFault(layer, code, pointer, message, extra)
    }
    throw structuredClone(error)
  }
}

/** Entries are published before calling any user code, including the synchronous CAS hook.
 * Only settled tasks enter the eviction queue. No history of retired request IDs is kept. */
class Recent<K, T> {
  readonly #tasks = new Map<K, Receipt<T>>()
  readonly #settled: K[] = []
  readonly #capacity: number
  constructor(capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('回执保留条数必须为正整数。')
    this.#capacity = capacity
  }
  get(key: K) {
    return this.#tasks.get(key)
  }
  start(key: K, hash: string, perform: Task<T>, evict?: (key: K) => void) {
    const task = Promise.withResolvers<T>()
    const receipt = {
      digest: hash,
      result: copy(task.promise).finally(() => {
        if (this.#tasks.get(key) !== receipt) return
        this.#settled.push(key)
        if (this.#settled.length > this.#capacity) {
          const oldest = this.#settled.shift()!
          this.#tasks.delete(oldest)
          evict?.(oldest)
        }
      }),
    }
    this.#tasks.set(key, receipt)
    try {
      task.resolve(perform())
    } catch (error) {
      task.reject(error)
    }
    return receipt.result
  }
  clear() {
    this.#tasks.clear()
    this.#settled.length = 0
  }
}

export class InstanceReceipts {
  readonly #recent: Recent<string, unknown>
  #closed = false
  constructor(retain = 8) {
    this.#recent = new Recent(retain)
  }

  /** reserve must check expected and irreversibly bump revision before returning.
   * An explicit undefined return type prevents accidentally supplying an async function. */
  async run<T>(request: Write, reserve: (expected: EnvironmentHandle) => undefined, perform: Task<T>): Promise<T> {
    if (this.#closed) notFound()
    const hash = digest(request)
    const previous = this.#recent.get(request.requestId)
    if (previous && previous.digest !== hash) conflict()
    const result =
      previous?.result ??
      this.#recent.start(request.requestId, hash, () => {
        reserve(request.params.expected)
        return perform()
      })
    return copy(result as Promise<T>)
  }
  close() {
    this.#closed = true
    this.#recent.clear()
  }
}

type Created = { status: { handle: EnvironmentTarget } }
export class CreateAdmission<T extends Created = EnvironmentResult<'create'>> {
  #next = 1
  readonly #recent: Recent<number, T>
  readonly #opening = new Set<Promise<T>>()
  readonly #byRequest = new Map<string, number>()
  readonly #bySeq = new Map<number, { origin: EnvironmentOrigin; instance?: string }>()
  readonly #active = new Map<string, EnvironmentOrigin>()
  constructor(retain = 64) {
    this.#recent = new Recent(retain)
  }
  get nextCreateSeq() {
    return this.#next
  }
  get opening() {
    return this.#opening.size
  }
  /** The service closes admission first, then waits for the already registered factories. */
  async drain() {
    await Promise.allSettled(this.#opening)
  }
  origin(instance: string) {
    return structuredClone(this.#active.get(instance))
  }
  release(instance: string) {
    const origin = this.#active.get(instance)
    if (!origin) return
    this.#active.delete(instance)
    if (!this.#recent.get(origin.createSeq)) this.#byRequest.delete(origin.requestId)
  }

  async run(request: Create, open: Task<T>): Promise<T> {
    const {
      requestId,
      projectId,
      params: { createSeq },
    } = request
    const seq = this.#byRequest.get(requestId)
    if (seq !== undefined && seq !== createSeq) conflict()
    if (createSeq > this.#next)
      throw new EnvironmentFault('session', 'CREATE_SEQ_GAP', '/params/createSeq', '请先登记缺失的创建序号。', {
        nextCreateSeq: this.#next,
        retryable: true,
      })
    if (createSeq < this.#next) {
      const prior = this.#recent.get(createSeq)
      if (!prior)
        throw new EnvironmentFault(
          'session',
          'RECEIPT_EXPIRED',
          '/params/createSeq',
          '此创建序号已使用，请通过 list 对账。',
        )
      if (prior.digest !== digest(request)) conflict('/params/createSeq')
      return copy(prior.result)
    }
    if (createSeq === Number.MAX_SAFE_INTEGER)
      throw new EnvironmentFault('session', 'SEQUENCE_EXHAUSTED', '/params/createSeq', '无法再安全递增创建序号。')
    const hash = digest(request)
    const origin = { projectId, requestId, createSeq }
    this.#next++
    this.#byRequest.set(requestId, createSeq)
    const registration: { origin: EnvironmentOrigin; instance?: string } = { origin }
    this.#bySeq.set(createSeq, registration)
    // Defer initialization by one microtask so drain() sees this task even from inside open().
    const result = this.#recent.start(
      createSeq,
      hash,
      async () => {
        const value = await Promise.resolve().then(open)
        registration.instance = value.status.handle.instance
        this.#active.set(registration.instance, origin)
        return value
      },
      old => {
        const retired = this.#bySeq.get(old)!
        this.#bySeq.delete(old)
        if (!retired.instance || this.#active.get(retired.instance) !== retired.origin)
          this.#byRequest.delete(retired.origin.requestId)
      },
    )
    this.#opening.add(result)
    try {
      return await copy(result)
    } finally {
      this.#opening.delete(result)
    }
  }
}

export class StopReceiptCache<T = EnvironmentResult<'stop'>> {
  readonly #recent: Recent<string, T>
  constructor(retain = 64) {
    this.#recent = new Recent(retain)
  }

  /** Supply close only for a currently registered target. A retry after removal can still
   * join the close task or replay its final receipt until it is evicted. */
  async run(target: EnvironmentTarget, close?: Task<T>): Promise<T> {
    const key = JSON.stringify([target.instance, target.generation])
    const prior = this.#recent.get(key)
    if (prior) return copy(prior.result)
    if (!close) notFound()
    return copy(this.#recent.start(key, '', close))
  }
}
