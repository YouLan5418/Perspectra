import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import {
  DEFAULT_PAGE_MAX_BYTES,
  EnvironmentFault,
  MAX_PAGE_LIMIT,
  type EnvironmentDelivery,
  type EnvironmentEntry,
  type EnvironmentObservation,
  type EnvironmentPage,
  type EnvironmentRecord,
  type EnvironmentResultPage,
  type EnvironmentUsage,
} from './protocol.ts'

type Row<T> = { entry: number; value: T; bytes: number }
type Channel = {
  baseline?: WorldJsonValue
  first: number
  last: number
  rows: Map<number, Row<EnvironmentDelivery>>
}
type Published = Row<EnvironmentEntry> & { recipients: Channel[] }
export type AuthorizedDelivery = EnvironmentDelivery & { actorId: string }
type Position = { position: number; through: number; ceiling: number }

function bytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value))
}
function invalidCursor(): never {
  throw new EnvironmentFault('session', 'INVALID_CURSOR', '/params/after', '游标与实例、接口或角色不匹配。')
}
function hasContent(value: WorldJsonValue): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  if (value === null) return false
  if (typeof value === 'object') return Object.values(value).some(hasContent)
  return true
}
function plus(value: number, increment: number) {
  const next = value + increment
  if (!Number.isSafeInteger(increment) || increment < 0 || !Number.isSafeInteger(next))
    throw new EnvironmentFault('trace', 'INVALID_COUNTER', '', '计量增量或累计值超出安全整数范围。')
  return next
}

/** One stream per instance incarnation. The caller supplies only actual, newly authorized
 * deltas, atomically with their record. Late deliveries could invalidate a published page. */
export class EnvironmentStream {
  readonly #instance: string
  readonly #key = randomBytes(32)
  readonly #records = new Map<number, Published>()
  readonly #actors = new Map<string, Channel>()
  readonly #transactions = new Map<number, string>()
  #last = 0
  #sealed = 0
  #released = 0
  readonly #usage: EnvironmentUsage = {
    playerInputs: 0,
    cycles: 0,
    frames: 0,
    decisions: 0,
    externalRequests: 0,
    responsesConsumed: 0,
    formatRepairs: 0,
    scriptedResponses: 0,
    toolCalls: 0,
    operations: 0,
    virtualMs: 0,
    traceBytes: 0,
    branches: 0,
  }
  // A continuation can be replayed after any counter grows. Reserve its widest
  // safe representation so live usage never changes the cut or exceeds the budget.
  readonly #resultContinuationBytes = bytes({
    entries: [],
    usage: Object.fromEntries(Object.keys(this.#usage).map(key => [key, Number.MAX_SAFE_INTEGER])),
  })

  /** Include every real actor, with undefined for NPCs without an initial observation.
   * Retain the initial projection until disposal, including across ack and reconnects. */
  constructor(instance: string, baselines: ReadonlyMap<string, WorldJsonValue | undefined>) {
    this.#instance = instance
    for (const [actor, baseline] of baselines) {
      this.#actors.set(actor, {
        first: 1,
        last: 0,
        rows: new Map(),
        ...(baseline === undefined ? {} : { baseline: structuredClone(baseline) }),
      })
    }
  }
  get lastEntry() {
    return this.#last
  }
  get lastFrame() {
    return this.#usage.frames
  }
  get sealedThrough() {
    return this.#sealed
  }
  get releasedThrough() {
    return this.#released
  }
  get traceBytes() {
    return this.#usage.traceBytes
  }
  get usage() {
    return { ...this.#usage }
  }
  /** Only the execution path can know these counts. Frames and bytes follow publication. */
  count(field: Exclude<keyof EnvironmentUsage, 'traceBytes' | 'frames'>, amount = 1) {
    this.#usage[field] = plus(this.#usage[field], amount)
  }

  #channel(actor: string) {
    const channel = this.#actors.get(actor)
    if (!channel)
      throw new EnvironmentFault('session', 'UNKNOWN_ACTOR', '/params/perspective', '需要本实例的真实角色。')
    return channel
  }
  append(record: EnvironmentRecord, deliveries: readonly AuthorizedDelivery[] = []) {
    const entry = plus(this.#last, 1)
    const value: EnvironmentEntry = { ...structuredClone(record), entry }
    if (value.kind === 'frame.committed' && value.frame !== plus(this.lastFrame, 1))
      throw new EnvironmentFault('trace', 'FRAME_DISCONTINUITY', '', '事务帧编号不连续。')
    if (value.kind === 'decision.settled') {
      if (value.opIndex !== undefined && (!Number.isSafeInteger(value.opIndex) || value.opIndex < 0))
        throw new EnvironmentFault('trace', 'INVALID_OPERATION', '', '逻辑操作序号应从零开始。')
      if (value.frame !== null && this.#transactions.get(value.frame) !== value.transactionId)
        throw new EnvironmentFault('trace', 'UNVERIFIED_TRANSACTION', '', '结算只能引用已核对的帧与事务。')
    }
    const size = bytes(value)
    const traceBytes = plus(this.traceBytes, size)
    // Validate and detach the entire batch before publishing anything.
    const batch = deliveries.flatMap(({ actorId, source, content }) => {
      const channel = this.#channel(actorId)
      if (!hasContent(content)) return []
      const delivery = { source, content: structuredClone(content) }
      return [{ channel, row: { entry, value: delivery, bytes: bytes(delivery) } }]
    })
    this.#records.set(entry, { entry, value, bytes: size, recipients: batch.map(item => item.channel) })
    for (const { channel, row } of batch) channel.rows.set(++channel.last, row)
    this.#usage.traceBytes = traceBytes
    this.#last = entry
    if (value.kind === 'frame.committed') {
      this.#usage.frames = value.frame
      this.#transactions.set(value.frame, value.transactionId)
    }
    if (value.kind === 'round.sealed') this.#sealed = entry
    return entry
  }

  // Stateless authenticated positions avoid an unbounded per-read cursor table.
  // A zero ceiling starts a fresh poll. A continuation keeps the first page's ceiling.
  #tag(actor: string | null, payload: Buffer) {
    return createHmac('sha256', this.#key)
      .update(JSON.stringify([this.#instance, actor]))
      .update(payload)
      .digest()
  }
  #cursor(actor: string | null, { position, through, ceiling }: Position) {
    const payload = Buffer.alloc(24)
    payload.writeBigUInt64BE(BigInt(position))
    payload.writeBigUInt64BE(BigInt(through), 8)
    payload.writeBigUInt64BE(BigInt(ceiling), 16)
    return Buffer.concat([payload, this.#tag(actor, payload)]).toString('base64url')
  }
  #start(actor: string | null, after: EnvironmentPage['after'], first: number): Position {
    if (after === undefined || after === 0) return { position: first - 1, through: this.#released, ceiling: 0 }
    if (typeof after !== 'string' || after.length !== 75) invalidCursor()
    const token = Buffer.from(after, 'base64url')
    if (
      token.length !== 56 ||
      token.toString('base64url') !== after ||
      !timingSafeEqual(this.#tag(actor, token.subarray(0, 24)), token.subarray(24))
    )
      invalidCursor()
    const position = Number(token.readBigUInt64BE())
    const through = Number(token.readBigUInt64BE(8))
    const ceiling = Number(token.readBigUInt64BE(16))
    if (through < this.#released)
      throw new EnvironmentFault(
        'session',
        'CURSOR_EXPIRED',
        '/params/after',
        '此游标早于已释放位置，请从保留范围重新读取。',
        { releasedThrough: this.#released },
      )
    return { position, through, ceiling }
  }
  #page<T>(
    actor: string | null,
    rows: ReadonlyMap<number, Row<T>>,
    first: number,
    options: EnvironmentPage,
    metadata: object,
    baseline = false,
  ) {
    const { after, limit = 100, maxBytes = DEFAULT_PAGE_MAX_BYTES } = options
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT)
      throw new EnvironmentFault('schema', 'INVALID_FIELD', '/params/limit', '每页应为 1 至 500 条。')
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DEFAULT_PAGE_MAX_BYTES)
      throw new EnvironmentFault(
        'schema',
        'INVALID_FIELD',
        '/params/maxBytes',
        `分页字节数应为 1 至 ${DEFAULT_PAGE_MAX_BYTES} 的整数。`,
      )
    const start = this.#start(actor, after, first)
    const ceiling = start.ceiling || this.#last
    let position = start.position
    const values: T[] = []
    let used = actor === null && start.ceiling !== 0 ? this.#resultContinuationBytes : bytes(metadata)
    // Count the result object, including the cursor and any initial baseline. The outer
    // transport envelope is the service's responsibility. One oversized item still advances.
    const info = () => {
      const next = rows.get(position + 1)
      const more = next !== undefined && next.entry <= ceiling
      const through = more ? next.entry - 1 : ceiling
      const cursor = this.#cursor(actor, { position, through, ceiling: more ? ceiling : 0 })
      return { cursor, more, ...(actor === null ? {} : { observedThroughEntry: through }) }
    }
    while (values.length < limit) {
      const row = rows.get(position + 1)
      if (!row || row.entry > ceiling) break
      const increment = row.bytes + (values.length ? 1 : 0)
      if ((values.length || baseline) && used + increment > maxBytes) break
      used += increment
      values.push(row.value)
      position++
    }
    let paging = info()
    // Merging metadata and paging replaces the adjacent braces with a comma.
    while (values.length > (baseline ? 0 : 1) && used + bytes(paging) - 1 > maxBytes) {
      used -= rows.get(position)!.bytes + (values.length > 1 ? 1 : 0)
      values.pop()
      position--
      paging = info()
    }
    return { values: structuredClone(values), paging }
  }
  result(options: EnvironmentPage = {}): EnvironmentResultPage {
    const usage = this.usage
    const { values, paging } = this.#page(null, this.#records, this.#released + 1, options, { entries: [], usage })
    return { entries: values, usage, cursor: paging.cursor, more: paging.more }
  }
  observe(perspective: string, options: EnvironmentPage = {}): EnvironmentObservation {
    const channel = this.#channel(perspective)
    const initial = (options.after === undefined || options.after === 0) && channel.baseline !== undefined
    const projection = initial ? { baseline: structuredClone(channel.baseline!) } : {}
    const { values, paging } = this.#page(
      perspective,
      channel.rows,
      channel.first,
      options,
      { deliveries: [], ...projection },
      initial,
    )
    return { ...projection, deliveries: values, ...paging, observedThroughEntry: paging.observedThroughEntry! }
  }

  /** Quiescence and durable consumption by all required readers are checked by the
   * session and its coordinator, respectively. This stream owns only sampling data. */
  ack(throughEntry: number) {
    if (!Number.isSafeInteger(throughEntry) || throughEntry < 0)
      throw new EnvironmentFault('schema', 'INVALID_FIELD', '/params/throughEntry', '确认位置必须为非负安全整数。')
    if (throughEntry <= this.#released) return this.#released
    if (throughEntry > this.#sealed || this.#records.get(throughEntry)?.value.kind !== 'round.sealed')
      throw new EnvironmentFault('session', 'ROUND_NOT_SEALED', '/params/throughEntry', '只能确认完整封闭的回合。')
    for (let i = this.#released + 1; i <= throughEntry; i++) {
      const { value, recipients } = this.#records.get(i)!
      for (const channel of recipients) channel.rows.delete(channel.first++)
      if (value.kind === 'frame.committed') this.#transactions.delete(value.frame)
      this.#records.delete(i)
    }
    this.#released = throughEntry
    return this.#released
  }
}
