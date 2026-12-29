import type { CaseBudget, CaseDeterminism, RunDiagnostic, RunEntry } from '@perspectra/sdk/debug'
import { DebugFault } from './validate.ts'

interface Cursor {
  draws: number
  virtualMs: number
}
type ClockEvent = Omit<Extract<RunEntry, { kind: 'clock' }>, 'step' | 'index'>
type Draw = Omit<Extract<RunEntry, { kind: 'random' }>, 'step' | 'index'>
const uint = (n: number) => Number.isSafeInteger(n) && n >= 0
const u64 = (n: bigint) => BigInt.asUintN(64, n)
const increment = 0x9e3779b97f4a7c15n

/** Isolated gameplay source. Never a source of credentials, lease deadlines or process IDs. */
export class ExperimentTime {
  readonly #epoch: number
  readonly #tick: number
  readonly #emit: (event: ClockEvent | Draw) => void
  #state: bigint
  #draws: number
  #elapsed: number
  constructor(
    config: CaseDeterminism,
    emit: (event: ClockEvent | Draw) => void,
    cursor: Cursor = { draws: 0, virtualMs: 0 },
  ) {
    this.#epoch = Date.parse(config.clock.epochUtc)
    this.#tick = config.clock.tickMs
    this.#draws = cursor.draws
    this.#elapsed = cursor.virtualMs
    if (
      !Number.isFinite(this.#epoch) ||
      !uint(this.#tick) ||
      !this.#tick ||
      !uint(this.#draws) ||
      !uint(this.#elapsed) ||
      this.#elapsed % this.#tick ||
      !Number.isSafeInteger(this.#epoch + this.#elapsed) ||
      config.generator !== 'splitmix64/v1' ||
      !/^[0-9a-f]{16}$/u.test(config.seed)
    )
      throw new DebugFault('checkpoint', 'INVALID_CLOCK', '/determinism', '无法复原抽样或时间位置。')
    this.#state = u64(BigInt('0x' + config.seed) + increment * BigInt(this.#draws))
    this.#emit = emit
  }
  now = () => this.#epoch + this.#elapsed
  cursor(): Cursor {
    return { draws: this.#draws, virtualMs: this.#elapsed }
  }
  random(source: string) {
    this.#state = u64(this.#state + increment)
    let z = this.#state
    z = u64((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n)
    z = u64((z ^ (z >> 27n)) * 0x94d049bb133111ebn)
    const mantissa53 = Number((z ^ (z >> 31n)) >> 11n)
    this.#emit({ kind: 'random', source, draw: ++this.#draws, mantissa53 })
    return mantissa53 / 2 ** 53
  }
  /** Called by the test scheduler when the next timer is due and no immediate work remains. */
  wakeAt(timestamp: number) {
    const next = Math.ceil((timestamp - this.#epoch) / this.#tick) * this.#tick
    if (!uint(timestamp) || !Number.isSafeInteger(next) || !Number.isFinite(+new Date(this.#epoch + next)))
      throw new DebugFault('scheduler', 'INVALID_WAKEUP', '', '无法推进到该测试时刻。')
    if (next > this.#elapsed) {
      this.#emit({ kind: 'clock', virtualMs: next })
      this.#elapsed = next
    }
    return this.now()
  }
}

export const limits: Readonly<CaseBudget> = Object.freeze({
  rounds: 512,
  frames: 8192,
  decisions: 4096,
  toolCalls: 8192,
  virtualMs: 86_400_000,
  traceBytes: 32 * 1024 * 1024,
  branches: 32,
})
type Unit = keyof CaseBudget

/** Share a ledger across the routes of one run. Only charge once an effect has happened.
 * A completed transaction can exceed the budget; report it, never conceal or undo it. */
export class BudgetLedger {
  readonly #spent: CaseBudget = {
    rounds: 0,
    frames: 0,
    decisions: 0,
    toolCalls: 0,
    virtualMs: 0,
    traceBytes: 0,
    branches: 0,
  }
  readonly #ceilings: CaseBudget
  #exceeded?: DebugFault
  constructor(declared: CaseBudget, requested?: CaseBudget) {
    for (const key of Object.keys(limits) as Unit[]) {
      if (!uint(declared[key]) || declared[key] > limits[key])
        throw new DebugFault('budget', 'UNSUPPORTED_BUDGET', '/budget/' + key, '该项超过本次服务的运行上限。')
      if (requested && (!uint(requested[key]) || requested[key] > declared[key]))
        throw new DebugFault('budget', 'UNSUPPORTED_BUDGET', '/params/budget/' + key, '本次运行额度不能高于用例约定。')
    }
    this.#ceilings = { ...(requested ?? declared) }
  }
  reserveBranch() {
    this.require('branches')
    this.charge('branches')
    return () => {
      this.#spent.branches--
    }
  }
  get spent() {
    return { ...this.#spent }
  }
  get overrun() {
    return this.#exceeded?.diagnostic
  }
  #cost(key: Unit, count: number) {
    if (!uint(count) || !uint(this.#spent[key] + count)) throw new RangeError('Invalid budget change')
    return this.#spent[key] + count
  }
  #failure(key: Unit) {
    return new DebugFault('budget', 'BUDGET_EXCEEDED', '/budget/' + key, '已到测试额度，保留已经完成的提交。', {
      expected: { availability: 'captured', value: this.#ceilings[key] },
      actual: { availability: 'captured', value: this.#spent[key] },
    })
  }
  require(key: Unit, count = 1) {
    if (this.#exceeded) throw this.#exceeded
    if (this.#cost(key, count) > this.#ceilings[key]) throw this.#failure(key)
  }
  charge(key: Unit, count = 1): RunDiagnostic | undefined {
    this.#spent[key] = this.#cost(key, count)
    if (this.#spent[key] > this.#ceilings[key]) this.#exceeded ??= this.#failure(key)
    return this.overrun
  }
}
