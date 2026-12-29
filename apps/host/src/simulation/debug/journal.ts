import { randomInt } from 'node:crypto'
import type { StoredWorldEvent } from '@perspectra/sdk/contracts'
import type {
  DebugEventRead,
  RunDecision,
  RunDelivery,
  RunDiagnostic,
  RunEntry,
  RunEvent,
  RunFrame,
  RunPrepared,
  RunRef,
  RunResolution,
  RunRole,
  RunStateChange,
} from '@perspectra/sdk/debug'
import { DebugFault } from './validate.ts'
import { captured, missing } from './evidence.ts'

type Head = { headSeq: number; headHash: string; tick: number }
type Commit = Pick<RunFrame, 'transactionId' | 'roundId' | 'baseHeadSeq' | 'headSeq' | 'tick'> & {
  baseTick: number
  events: readonly StoredWorldEvent[]
}
type EventDetails = Partial<Pick<RunEvent, 'actorId' | 'operation' | 'version' | 'detail'>>
function divergent(): never {
  throw new DebugFault(
    'trace',
    'FRAME_DISCONTINUITY',
    '',
    '执行记录与已提交的事务区间不一致。请核对已提交前缀，不要重新提交输入。',
  )
}

/** Use the store's integrity-checked committedRound. Never infer transactions from a tick,
 * event type, input, player UI response or shared round id. */
export function readCommitted(
  base: Head,
  head: Head,
  events: readonly StoredWorldEvent[],
  lookup: (id: StoredWorldEvent['transactionId']) => Commit | undefined,
) {
  const result: Commit[] = []
  let cursor = base
  for (let i = 0; i < events.length; ) {
    const tx = events[i]!.transactionId
    const round = lookup(tx)
    if (
      !round ||
      !round.roundId ||
      round.transactionId !== tx ||
      round.baseHeadSeq !== cursor.headSeq ||
      round.baseTick !== cursor.tick ||
      round.tick !== cursor.tick + 1 ||
      !round.events.length ||
      round.events.length !== round.headSeq - round.baseHeadSeq
    )
      divergent()
    for (const event of round.events) {
      const actual = events[i++]
      if (
        !actual ||
        actual.transactionId !== tx ||
        event.eventHash !== actual.eventHash ||
        event.seq !== cursor.headSeq + 1 ||
        event.previousHash !== cursor.headHash
      )
        divergent()
      cursor = { headSeq: event.seq, headHash: event.eventHash, tick: round.tick }
    }
    result.push(round)
  }
  if (head.headSeq !== cursor.headSeq || head.headHash !== cursor.headHash || head.tick !== cursor.tick) divergent()
  return result
}

type Unindexed<T> = T extends unknown ? Omit<T, 'index'> : never
type Answer = Omit<RunDecision, 'prepared'>
type TracePage = Omit<DebugEventRead, 'status'>
type Indexed<T> = { value: T; index: number }

export class Journal {
  #head: Head
  readonly #byId = new Map<string, RunFrame>()
  readonly #delivery: Indexed<RunDelivery>[] = []
  readonly #decisionAt = new Map<number, { index: number; before: boolean }>()
  readonly #cursors = new Map<number, { perspective: RunRole; position: number }>()
  readonly #tokens = new Map<string, number>()
  readonly frames: RunFrame[] = []
  readonly entries: RunEntry[] = []
  readonly decisions: RunDecision[] = []
  readonly diagnostics: RunDiagnostic[] = []
  readonly resolutions: RunResolution[] = []
  constructor(head: Head) {
    this.#head = { ...head }
  }
  get head() {
    return { ...this.#head }
  }
  get deliveries() {
    return this.#delivery.map(row => row.value)
  }
  deliveredBy(first: number, entry: number) {
    return this.#delivery
      .slice(first)
      .filter(r => r.index <= entry)
      .map(r => r.value)
  }
  append(data: Unindexed<RunEntry>) {
    const entry = { ...data, index: this.entries.length + 1 }
    this.entries.push(entry)
    return entry.index
  }
  diagnose(diagnostic: RunDiagnostic) {
    return this.append({ kind: 'diagnostic', diagnosticIndex: this.diagnostics.push(diagnostic) })
  }
  committed(tx: Commit, step: RunRef, changes: RunStateChange[], detail?: (event: StoredWorldEvent) => EventDetails) {
    const { transactionId, roundId, baseHeadSeq, headSeq, tick } = tx
    const duplicate = this.#byId.get(transactionId)
    const headHash = tx.events.at(-1)?.eventHash
    if (duplicate) {
      if (
        duplicate.headHash !== headHash ||
        duplicate.headSeq !== headSeq ||
        duplicate.baseHeadSeq !== baseHeadSeq ||
        duplicate.tick !== tick ||
        duplicate.roundId !== roundId
      )
        divergent()
      return
    }
    if (
      !headHash ||
      this.#head.headSeq !== baseHeadSeq ||
      this.#head.tick + 1 !== tick ||
      this.#head.headHash !== tx.events[0]?.previousHash ||
      headSeq - baseHeadSeq !== tx.events.length
    )
      divergent()
    const frame: RunFrame = {
      frame: this.frames.length + 1,
      step,
      transactionId,
      roundId,
      baseHeadSeq,
      headSeq,
      tick,
      previousHash: this.#head.headHash,
      headHash,
      changes,
      events: tx.events.map(e => ({
        seq: e.seq,
        eventType: e.eventType,
        eventHash: e.eventHash,
        detail: captured(e.data),
        ...detail?.(e),
      })),
    }
    this.#head = { headSeq, headHash, tick }
    this.frames.push(frame)
    this.#byId.set(transactionId, frame)
    this.append({ kind: 'commit', frame: frame.frame })
    return frame
  }
  deliver(value: RunDelivery) {
    this.#delivery.push({ value, index: this.entries.length })
  }
  #awaiting(prepared: RunPrepared): RunDecision {
    return { prepared, status: 'awaiting', calls: [], reply: missing('此时尚未收到回复。') }
  }
  prepared(request: RunPrepared) {
    const index = this.decisions.push(this.#awaiting(request)) - 1
    const entry = this.append({ kind: 'decision', edge: 'before', at: request.at, step: request.step })
    this.#decisionAt.set(entry, { index, before: true })
    return index
  }
  answered(index: number, response: Answer) {
    const current = this.decisions[index]
    if (!current || current.status !== 'awaiting' || response.status === 'awaiting') divergent()
    const { prepared } = current
    this.decisions[index] = { prepared, ...response }
    const entry = this.append({ kind: 'decision', edge: 'after', at: prepared.at, step: prepared.step })
    this.#decisionAt.set(entry, { index, before: false })
  }
  #cursor(perspective: RunRole, position: number) {
    if (!position) return 0
    const key = perspective + '/' + position
    const previous = this.#tokens.get(key)
    if (previous) return previous
    let token: number
    do {
      token = randomInt(1, 2 ** 46)
    } while (this.#cursors.has(token))
    this.#tokens.set(key, token)
    this.#cursors.set(token, { perspective, position })
    return token
  }
  read(perspective: RunRole, after: number, limit: number): TracePage {
    const mark = this.#cursors.get(after)
    if (after !== 0 && mark?.perspective !== perspective)
      throw new DebugFault('session', 'INVALID_CURSOR', '/params/after', '更换实例或视角后，请从第一条重新读取。')
    const start = mark?.position ?? 0
    if (perspective !== 'test-author') {
      const all = this.#delivery.filter(r => r.value.actorId === perspective)
      const deliveries = all.slice(start, start + limit).map(r => r.value)
      const end = start + deliveries.length
      return structuredClone({
        frames: [],
        entries: [],
        decisions: [],
        diagnostics: [],
        resolutions: [],
        deliveries,
        more: end < all.length,
        cursor: this.#cursor(perspective, end),
      })
    }
    const entries = this.entries.slice(start, start + limit)
    const end = start + entries.length
    const selected = new Map<number, RunDecision>()
    const frames: RunFrame[] = [],
      diagnostics: RunDiagnostic[] = []
    for (const entry of entries) {
      if (entry.kind === 'commit') frames.push(this.frames[entry.frame - 1]!)
      if (entry.kind === 'diagnostic') diagnostics.push(this.diagnostics[entry.diagnosticIndex - 1]!)
      if (entry.kind === 'decision') {
        const { index, before } = this.#decisionAt.get(entry.index)!
        const item = this.decisions[index]!
        selected.set(index, before ? this.#awaiting(item.prepared) : item)
      }
    }
    const numbers = new Set(frames.map(f => f.frame))
    return structuredClone({
      entries,
      frames,
      decisions: [...selected.values()],
      diagnostics,
      more: end < this.entries.length,
      cursor: this.#cursor(perspective, end),
      resolutions: this.resolutions.filter(r => numbers.has(r.frame)),
      deliveries: this.#delivery.flatMap(({ index, value }) => (index > start && index <= end ? [value] : [])),
    })
  }
  diff(role: RunRole, after: number, through: number) {
    if (role !== 'test-author')
      throw new DebugFault(
        'session',
        'RESTRICTED_VIEW',
        '/params/perspective',
        '角色视角仅显示实际收到的内容，不能查询权威事件明细。',
      )
    if (after < 0 || through < after || through > this.frames.length)
      throw new DebugFault('session', 'INVALID_RANGE', '/params/throughFrame', '请指定已经提交的有序帧范围。')
    const frames = this.frames.slice(after, through)
    return structuredClone({ changes: frames.flatMap(f => f.changes), events: frames.flatMap(f => f.events) })
  }
}
