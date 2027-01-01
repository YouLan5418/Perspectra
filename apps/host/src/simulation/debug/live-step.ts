import { isDeepStrictEqual as same } from 'node:util'
import type { TestBoundaries } from '@perspectra/core'
import type {
  CasePoint,
  CaseReply,
  DebugParams,
  DebugStop,
  DebugSubmitInput,
  DebugAdvanceResult,
  RunDiagnostic,
} from '@perspectra/sdk/debug'
import type { WindowRequest } from './decision-round.ts'
import { checkIntent, type RouteStep } from './routes.ts'
import { DebugFault } from './validate.ts'

type Reason = DebugAdvanceResult['stopped']
export interface StepMeter {
  require(unit: 'frames'): void
  charge(unit: 'frames', count: number): RunDiagnostic | undefined | void
}
interface StepTrace {
  readonly journal: { readonly frames: { readonly length: number } }
  sync(ref: RouteStep['ref']): void
}
type Advance = {
  stopped: Reason
  goalReached: boolean
  exact: boolean
  diagnostics: RunDiagnostic[]
}
type Pause = 'boundary' | 'needs-input' | 'frozen'
type StepWindow<R> = Omit<WindowRequest, 'check'> & { check(reply: R, negative: boolean): void }
type Waiting<R> = { input: StepWindow<R>; required: boolean; answer?: { reply: R; negative: boolean } }
type StepIdentity = RouteStep | { ref: RouteStep['ref']; step?: never }
type Timer = { suspend: () => void; resume: () => void }
function signal<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { resolve, promise }
}
function stale() {
  return new DebugFault(
    'session',
    'STALE_WINDOW',
    '/params/proposal/pending',
    '该角色请求不在当前停点，或工具与授权已经改变。请重新读取请求。',
  )
}

/** One continuation per *real* round. No dequeueing, speculative execution
 * or replay to manufacture intermediate states. Only the original writer
 * can consume a frame, even if several characters are still thinking. */
export class LiveStep<R = CaseReply> implements TestBoundaries {
  readonly #windows = new Map<string, Waiting<R>>()
  readonly #timers = new Set<Timer>()
  readonly #cancel = new AbortController()
  readonly #world: StepTrace
  readonly #ledger: StepMeter
  readonly #strictSingleFrame: boolean
  readonly #row: StepIdentity
  readonly #interactive: boolean
  readonly #notify: (paused: boolean) => void
  #admitted = 0
  #charged: number
  #goal: DebugStop = { unit: 'round' }
  #reason: Pause | undefined
  #pause: ReturnType<typeof signal<void>> | undefined
  #client: ReturnType<typeof signal<Advance>> | undefined
  #goalReached = false
  #frameStart = 0
  #nonSteppable: RunDiagnostic | undefined
  #error: DebugFault | undefined
  #publishing = false
  #pausedAt = 0
  #pausedMs = 0
  constructor(
    world: StepTrace,
    ledger: StepMeter,
    row: StepIdentity,
    interactive: boolean,
    notify: (paused: boolean) => void,
    options: { strictSingleFrame?: boolean } = {},
  ) {
    this.#world = world
    this.#charged = world.journal.frames.length
    this.#ledger = ledger
    this.#strictSingleFrame = options.strictSingleFrame ?? true
    this.#row = row
    this.#interactive = interactive
    this.#notify = notify
  }
  get pending() {
    return Array.from(this.#windows.values())
      .filter(w => !w.answer)
      .map(w => w.input.pending)
  }
  get queued() {
    return Array.from(this.#windows.values()).some(w => !!w.answer)
  }
  get needsInput() {
    return Array.from(this.#windows.values()).some(w => w.required && !w.answer)
  }
  get error() {
    return this.#error
  }
  get goal() {
    return this.#goal
  }
  #assert() {
    if (this.#error) throw this.#error
  }
  #hold(reason: Pause) {
    this.#assert()
    if (!this.#pause) {
      this.#reason = reason
      this.#pause = signal<void>()
      this.#pausedAt = performance.now()
      for (const t of this.#timers) t.suspend()
      this.#notify(false)
    }
    this.#publish()
  }
  #publish() {
    if (!this.#pause || this.#publishing || this.#admitted || !this.#client) return
    // The releasing writer must leave its write section before either
    // client can see a frozen position. Other prepared windows keep their own identities.
    this.#publishing = true
    setImmediate(() => {
      this.#publishing = false
      if (!this.#pause || this.#admitted || !this.#client || !this.#reason) return
      const reply = this.#client
      this.#client = undefined
      this.#notify(true)
      reply.resolve(this.#result(this.needsInput ? 'needs-input' : this.#reason))
    })
  }
  #release() {
    const pause = this.#pause
    if (pause) this.#pausedMs += performance.now() - this.#pausedAt
    this.#pause = undefined
    this.#reason = undefined
    if (!this.#error) for (const t of this.#timers) t.resume()
    pause?.resolve()
  }
  #wait(): void | Promise<void> {
    this.#assert()
    return this.#pause?.promise.then(() => this.#wait())
  }
  advance(to: DebugStop) {
    this.#assert()
    if (this.#client) throw new DebugFault('session', 'BUSY', '/params/expected', '本次推进仍在执行。')
    this.#goal = to
    this.#goalReached = false
    this.#nonSteppable = undefined
    this.#frameStart = this.#charged
    const client = (this.#client = signal<Advance>())
    if (this.needsInput) {
      this.#goalReached = this.pending.some(window => this.#matches(window.at, 'before'))
      this.#publish()
    } else this.#release()
    return client.promise
  }
  #result(stopped: Reason): Advance {
    const sealed = stopped === 'drained' || stopped === 'no-frame'
    const goalReached = this.#goalReached || (sealed && this.#goal.unit === 'round')
    const diagnostics = this.#nonSteppable ? [this.#nonSteppable] : []
    if (sealed && !goalReached && this.#goal.unit === 'decision')
      diagnostics.push({
        layer: 'scheduler',
        code: 'DECISION_NOT_REACHED',
        pointer: '/params/to',
        retryable: false,
        message: '本回合已结束，未到达指定的角色决策点。没有补发请求。',
        step: this.#row.ref,
      })
    return { stopped, goalReached, exact: !this.#nonSteppable, diagnostics }
  }
  freeze() {
    this.#hold('frozen')
  }
  cancel() {
    this.#error ??= new DebugFault('session', 'TERMINATED', '', '此隔离测试已终止。')
    this.#cancel.abort(this.#error)
    this.#release()
  }
  finish(reason: Reason) {
    this.#client?.resolve(this.#result(reason))
    this.#client = undefined
    this.#windows.clear()
    this.#cancel.abort()
    this.#release()
  }
  beforeLease(): void | Promise<void> {
    this.#assert()
    if (this.#pause) return this.#pause.promise.then(() => this.beforeLease())
    this.#admitted++
  }
  beforeCommit() {
    this.#assert()
    try {
      this.#ledger.require('frames')
    } catch (error) {
      if (error instanceof DebugFault) this.#error = error
      throw error
    }
  }
  capture() {
    const { journal } = this.#world
    this.#world.sync(this.#row.ref)
    const count = journal.frames.length - this.#charged
    this.#charged = journal.frames.length
    if (count > 0) {
      const over = this.#ledger.charge('frames', count)
      if (over) this.#error ??= new DebugFault('budget', over.code, over.pointer, over.message)
      const stepping = this.#goal.unit === 'frame'
      if (stepping) this.#goalReached = true
      if (this.#strictSingleFrame ? count > 1 : stepping && this.#charged - this.#frameStart > 1) {
        const diagnostic = new DebugFault(
          'scheduler',
          'NON_STEPPABLE',
          '/params/to',
          '此段连续提交无法逐帧暂停，已列出全部提交。',
        )
        if (this.#strictSingleFrame) this.#error ??= diagnostic
        else this.#nonSteppable = diagnostic.diagnostic
      }
    }
    return count
  }
  released() {
    this.#admitted--
    const count = this.capture()
    if (this.#error) {
      this.#release()
      return
    }
    if (count && this.#goal.unit === 'frame') this.#hold('boundary')
    this.#publish()
    return this.#wait()
  }
  beforeDispatch() {
    return this.#wait()
  }
  afterReflection?: (actorId: string) => void | Promise<void>
  afterSubmit() {
    return this.#wait()
  }
  #matches(at: CasePoint, edge: 'before' | 'after') {
    const goal = this.#goal
    return goal.unit === 'decision' && goal.edge === edge && (!goal.actorId || goal.actorId === at.actorId)
  }
  answered(at: CasePoint) {
    // Called synchronously by the provider. The actual wait is outside submit.
    if (!this.#error && this.#matches(at, 'after')) {
      this.#goalReached = true
      this.#hold('boundary')
    }
  }
  async prepared(input: StepWindow<R>) {
    this.#assert()
    const { pending, signal: owner } = input
    const required = this.#interactive && !input.plan
    const match = this.#matches(pending.at, 'before')
    if (match) this.#goalReached = true
    if (!required && !match && !this.#pause) return
    const item: Waiting<R> = { input, required }
    this.#windows.set(pending.pointRef, item)
    this.#hold(required ? 'needs-input' : 'boundary')
    const abort = () => {
      this.#windows.delete(pending.pointRef)
      if (!this.#error) this.#publish()
    }
    owner.addEventListener('abort', abort, { once: true })
    try {
      await this.#wait()
      owner.throwIfAborted()
      if (required && !item.answer) throw stale()
      return item.answer
    } finally {
      owner.removeEventListener('abort', abort)
      this.#windows.delete(pending.pointRef)
    }
  }
  tools({ actorId, pointRef }: DebugParams<'tools'>) {
    const matches = [...this.#windows.values()].filter(
      w => !w.answer && w.input.pending.at.actorId === actorId && (!pointRef || pointRef === w.input.pending.pointRef),
    )
    if (matches.length !== 1)
      throw new DebugFault('session', 'NO_WINDOW', '/params/pointRef', '请指定当前正在等待的角色与请求。')
    const { pending, request } = matches[0]!.input
    return { actorId, kind: 'prepared' as const, request, pointRef: pending.pointRef }
  }
  #waiting(pending: WindowRequest['pending']) {
    const item = this.#windows.get(pending.pointRef)
    if (!item || item.answer || item.input.signal.aborted || !same(item.input.pending, pending)) throw stale()
    return item
  }
  /** Interactive peers can carry their own transport reply without fabricating a scenario step. */
  respond(pending: WindowRequest['pending'], reply: R) {
    const item = this.#waiting(pending)
    item.input.check(reply, false)
    item.answer = { reply, negative: false }
  }
  submit(this: LiveStep<CaseReply>, proposal: Extract<DebugSubmitInput, { kind: 'stub' }>) {
    checkIntent(proposal)
    const { pending, reply, expectedFailure } = proposal
    const item = this.#waiting(pending)
    const negative = proposal.intent === 'negative'
    item.input.check(reply, negative)
    if (expectedFailure) {
      if (expectedFailure.subject && !same(expectedFailure.subject.at, pending.at)) throw stale()
      const count = 'calls' in reply ? reply.calls.length : 0
      const call = expectedFailure.subject?.call ?? (count === 1 ? 1 : undefined)
      const wholeResponse = count > 1 && expectedFailure.layer === 'tool-protocol' && call === undefined
      if (!wholeResponse && (!call || call > count))
        throw new DebugFault(
          'schema',
          'UNSUPPORTED_FAILURE',
          '/params/proposal/expectedFailure/subject/call',
          count
            ? '请指定此次角色回复中要验证的调用序号，范围为 1 到 ' + count + '。'
            : '本次回复没有可关联的调用，请选择工具并填写参数。',
        )
      const failure = { ...expectedFailure, subject: { at: pending.at, ...(call === undefined ? {} : { call }) } }
      const { step } = this.#row
      if (!step) throw stale()
      step.intent = 'negative'
      step.expect = { ...step.expect, evidence: [...(step.expect?.evidence ?? []), failure] }
    }
    item.answer = { reply, negative }
  }

  activeNow() {
    return (this.#pause ? this.#pausedAt : performance.now()) - this.#pausedMs
  }

  /** Only isolated activation, scheduling and request deadlines are pausable. Parent aborts,
   * process watchdogs and database lease TTLs retain their ordinary clocks. */
  timeout(ms: number, lifetime: AbortSignal) {
    const timeout = new AbortController()
    let remaining = ms
    let handle: NodeJS.Timeout | undefined
    let began = 0
    const timer: Timer = {
      suspend: () => {
        if (handle) {
          clearTimeout(handle)
          handle = undefined
          remaining -= performance.now() - began
        }
      },
      resume: () => {
        if (handle || timeout.signal.aborted || lifetime.aborted || this.#cancel.signal.aborted || this.#pause) return
        began = performance.now()
        handle = setTimeout(
          () => timeout.abort(new DOMException('Activation timed out', 'TimeoutError')),
          Math.max(1, remaining),
        ).unref()
      },
    }
    const done = AbortSignal.any([lifetime, timeout.signal, this.#cancel.signal])
    if (!done.aborted) {
      this.#timers.add(timer)
      done.addEventListener(
        'abort',
        () => {
          timer.suspend()
          this.#timers.delete(timer)
        },
        { once: true },
      )
      timer.resume()
    }
    return AbortSignal.any([timeout.signal, this.#cancel.signal])
  }
}
