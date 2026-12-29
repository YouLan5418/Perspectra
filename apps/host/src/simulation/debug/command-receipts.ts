import { hashWorldJson, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { DebugRequest } from '@perspectra/sdk/debug'

// Unversioned files accept fractional arguments. Tag strings and numbers on
// the receipt copy so 0.5 and "0.5" stay distinct under WorldJson's integer
// policy. Nothing on the wire, in the saved file or in a world is converted.
function legacyReceipt(value: WorldJsonValue): WorldJsonValue {
  if (typeof value === 'number') return Object.is(value, -0) ? 'n:-0' : 'n:' + value
  if (typeof value === 'string') return 's:' + value
  if (Array.isArray(value)) return value.map(legacyReceipt)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, legacyReceipt(child)]))
}
function commandDigest(request: DebugRequest) {
  if (request.method === 'case.put' && !Object.hasOwn(request.params.scenario, 'schemaVersion'))
    return hashWorldJson('perspectra/debug/request/legacy/v1', legacyReceipt(request))
  return hashWorldJson('perspectra/debug/request/v1', request)
}

type Receipt = { digest: string; result?: Promise<unknown> }

export class ReceiptError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Session changes must survive a client losing its response. Keep small tombstones after eviction.
 * Session disposal also invalidates the IPC endpoint and every session handle. */
export class CommandReceipts {
  #entries = new Map<string, Receipt>()
  #settled: Receipt[] = []
  #limit: number
  #retained: number
  constructor(limit = 20000, retained = 24) {
    this.#limit = limit
    this.#retained = retained
  }

  async run<T>(client: string, request: DebugRequest, perform: () => Promise<T>): Promise<T> {
    const key = client + '/' + request.requestId
    const digest = commandDigest(request)
    let entry = this.#entries.get(key)
    if (entry) {
      if (entry.digest !== digest) throw new ReceiptError('REQUEST_ID_CONFLICT', '相同请求编号不能用于另一项操作。')
      if (!entry.result)
        throw new ReceiptError('RECEIPT_EXPIRED', '此命令已处理，结果已过保留期。请刷新实例状态，勿重新提交。')
    } else {
      if (this.#entries.size >= this.#limit)
        throw new ReceiptError('REQUEST_LIMIT', '本次服务的请求数已达上限。请先保留测试记录。')
      // Publish the promise before the first await. Only the original invocation enters the Host.
      const current: Receipt = { digest }
      current.result = Promise.resolve()
        .then(perform)
        .then(value => structuredClone(value))
        .finally(() => {
          this.#settled.push(current)
          if (this.#settled.length > this.#retained) {
            const old = this.#settled.shift()!
            delete old.result
          }
        })
      entry = current
      this.#entries.set(key, entry)
    }
    return structuredClone(await entry.result) as T
  }
}
