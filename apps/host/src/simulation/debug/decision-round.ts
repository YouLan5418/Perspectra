import { reflectionMenu, type ReflectionDispatch } from './reflection.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import type { TestBoundaries } from '@perspectra/core'
import type { ScriptedDispatch, ScriptedReply } from '@perspectra/providers/scripted-model'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { CasePoint, CaseReply, DebugPending, RunCall, RunPrepared } from '@perspectra/sdk/debug'
import { captured, missing, type ObservedFailure } from './evidence.ts'
import type { WorldTrace } from './timeline.ts'
import type { BudgetLedger } from './experiment.ts'
import { decisionMenu } from './decision-menu.ts'
import { plannedCalls, type RouteStep } from './routes.ts'
import { DebugFault, negativeInput } from './validate.ts'

type Activation = { id: number; window: number; attempt: number }
export interface WindowRequest {
  pending: DebugPending
  request: RunPrepared
  plan?: CaseReply
  signal: AbortSignal
  check: (reply: CaseReply, negative: boolean) => void
}
type Response = { reply: CaseReply; negative: boolean }
type Wait = (input: WindowRequest) => Promise<Response | undefined>
const problem = (actorId: string) =>
  new DebugFault(
    'tool-protocol',
    'UNMATCHED_DECISION',
    '',
    '没有匹配 ' + actorId + ' 的实际决策点，请核对激活、窗口和重试次数。',
  )

/** A decision is counted at dispatch. A format repair is an attempt within the old
 * window, a query continuation a new window within the same signal/activation. */
export class DecisionRound {
  readonly answers: { pending: DebugPending; reply: CaseReply }[] = []
  readonly #activations = new WeakMap<AbortSignal, Activation>()
  readonly #counts = new Map<string, number>()
  readonly #outstanding = new Map<
    string,
    {
      transactions: string[]
      receipts: WorldJsonObject[]
      deferred: boolean
      close: () => void
    }
  >()
  readonly #plan
  readonly #row: RouteStep
  readonly #world: WorldTrace
  readonly #ledger: BudgetLedger
  readonly #unmatched: 'fail' | 'abstain'
  readonly #failures: ObservedFailure[]
  #error: DebugFault | undefined
  readonly #answered: ((at: CasePoint) => void) | undefined
  readonly #wait: Wait | undefined
  constructor(
    row: RouteStep,
    world: WorldTrace,
    ledger: BudgetLedger,
    unmatched: 'fail' | 'abstain',
    failures: ObservedFailure[],
    wait?: Wait,
    answered?: (at: CasePoint) => void,
  ) {
    this.#row = row
    this.#world = world
    this.#ledger = ledger
    this.#unmatched = unmatched
    this.#plan = plannedCalls(row.step)
    this.#failures = failures
    this.#wait = wait
    this.#answered = answered
  }
  #address(input: ScriptedDispatch): CasePoint {
    const { actorId, activation, prepared } = input
    let current = this.#activations.get(activation)
    if (!current) {
      const id = (this.#counts.get(actorId) ?? 0) + 1
      this.#counts.set(actorId, id)
      current = { id, window: 0, attempt: 0 }
      this.#activations.set(activation, current)
    }
    if (prepared.formatRepair && current.window) current.attempt++
    else {
      current.window++
      current.attempt = 1
    }
    return { actorId, activation: current.id, window: current.window, attempt: current.attempt }
  }
  get error() {
    return this.#error
  }
  readonly hooks: Pick<TestBoundaries, 'operationCommitIntent' | 'operationOutcome' | 'decisionSettled'> = {
    operationCommitIntent: ({ decisionId, opIndex, transactionId }) => {
      const pending = decisionId && this.#outstanding.get(decisionId)
      if (pending && opIndex !== undefined) pending.transactions[opIndex] = transactionId
    },
    operationOutcome: ({ decisionId, opIndex, opKind, status, reason, callId }) => {
      const pending = decisionId && this.#outstanding.get(decisionId)
      if (!pending || opKind === 'query') return
      pending.receipts[opIndex] = { kind: opKind, status, ...(reason && { reason }), ...(callId && { callId }) }
    },
    decisionSettled: ({ decisionId }) => {
      const pending = decisionId ? this.#outstanding.get(decisionId) : undefined
      if (pending?.deferred) pending.close()
    },
  }
  drain() {
    for (const pending of this.#outstanding.values()) pending.close()
    for (const settle of this.#reflections.values()) settle(false)
    this.#reflections.clear()
    return this.#plan.unused()
  }
  #failed(error: unknown, pointer: string, index?: number) {
    const { journal } = this.#world
    const fault =
      error instanceof DebugFault
        ? error
        : new DebugFault('tool-protocol', 'DISPATCH_FAILED', pointer, '本次角色请求无法完成，检查实际窗口。')
    this.#error ??= fault
    if (index !== undefined)
      journal.answered(index, {
        status: 'cancelled',
        calls: [],
        reply: missing(fault.message),
        headSeqAfter: journal.head.headSeq,
      })
  }
  #reflectionCounts = new Map<string, number>()
  readonly #reflections = new Map<string, (complete: boolean) => void>()
  settledReflection(actorId: string) {
    const settle = this.#reflections.get(actorId)
    this.#reflections.delete(actorId)
    settle?.(true)
  }
  async reflect(input: ReflectionDispatch) {
    const { actorId, signal, asOfWorldSeq } = input
    const { journal } = this.#world
    const { ref, pointer } = this.#row
    const activation = (this.#reflectionCounts.get(actorId) ?? 0) + 1
    this.#reflectionCounts.set(actorId, activation)
    const at: CasePoint = { actorId, purpose: 'reflection', activation, window: 1, attempt: 1 }
    let index: number | undefined
    try {
      if (this.#error) throw this.#error
      this.#ledger.require('decisions')
      this.#world.sync(ref)
      if (asOfWorldSeq > journal.head.headSeq)
        throw new DebugFault('trace', 'MISSING_PREFIX', pointer, '无法核实反思证据对应的世界位置。')
      const menu = reflectionMenu(input, at, ref, true)
      const { reply, result, pending, planned } = await this.#exchange(menu, signal, i => {
        index = i
      })
      if (planned) this.#plan.markUsed(at)
      this.answers.push({ pending, reply })
      this.#reflections.set(actorId, complete => {
        if (!complete) {
          this.#failed(
            new DebugFault('trace', 'INCOMPLETE_REFLECTION', pointer, '未收到这次反思的完成记录。'),
            pointer,
            index,
          )
          return
        }
        this.#world.sync(ref)
        journal.answered(index!, {
          reply: captured(reply),
          calls: [],
          status: 'abstain' in reply ? 'abstained' : 'answered',
          headSeqAfter: journal.head.headSeq,
        })
        this.#answered?.(at)
      })
      return result
    } catch (error) {
      this.#failed(error, pointer, index)
      throw error
    }
  }
  async #exchange<T>(
    menu: { request: RunPrepared; resolve(reply: CaseReply, negative: boolean, pointer: string): T },
    signal: AbortSignal,
    prepared: (index: number) => void,
  ) {
    const { journal } = this.#world
    const { ref, step, pointer } = this.#row
    const { request } = menu
    const { at } = request
    const pending = { step: ref, at, pointRef: randomUUID(), schemaDigest: request.schemaDigest }
    this.#ledger.charge('decisions')
    prepared(journal.prepared(request))
    journal.deliver({
      step: ref,
      source: 'request',
      actorId: at.actorId,
      at,
      asOfWorldSeq: request.asOfWorldSeq,
      evidence: request.context,
    })
    const planned = this.#plan.match(at)
    const position = step.decisions?.findIndex(d => same(d.at, at)) ?? -1
    const path = pointer + '/decisions' + (position === -1 ? '' : '/' + position + '/reply')
    const response = this.#wait
      ? await this.#wait({
          pending,
          request,
          signal,
          ...(planned ? { plan: planned } : {}),
          check: (reply, negative) => {
            menu.resolve(reply, negative, '/params/proposal/reply')
          },
        })
      : undefined
    const reply =
      response?.reply ??
      planned ??
      (this.#unmatched === 'abstain' ? { protocol: request.protocol, abstain: true as const } : undefined)
    if (!reply) throw problem(at.actorId)

    const result = menu.resolve(reply, response?.negative ?? negativeInput(step, at), path)
    return { result, reply, planned, pending }
  }
  async dispatch(input: ScriptedDispatch): Promise<ScriptedReply> {
    const { journal } = this.#world
    const { ref, pointer } = this.#row
    const at = this.#address(input)
    let index: number | undefined
    try {
      if (this.#error) throw this.#error
      this.#ledger.require('decisions')
      this.#world.sync(ref)
      const { decisionId } = input
      if (!decisionId || input.asOfWorldSeq === undefined || input.asOfWorldSeq > journal.head.headSeq)
        throw new DebugFault('trace', 'MISSING_PREFIX', pointer, '无法核实这次决策实际读取的世界位置。')
      // A replacement attempt can reuse the decision id, but never the previous reply's evidence.
      this.#outstanding.get(decisionId)?.close()
      const menu = decisionMenu(input, at, ref, input.asOfWorldSeq, this.#world.opened, true)
      const {
        reply,
        result: calls,
        pending,
        planned,
      } = await this.#exchange(menu, input.signal, i => {
        index = i
      })
      this.#ledger.require('toolCalls', calls.length)
      this.#ledger.charge('toolCalls', calls.length)
      if (planned) this.#plan.markUsed(at)
      this.answers.push({ pending, reply })
      const transactions: string[] = []
      const receipts: WorldJsonObject[] = []
      const settle: ScriptedReply['settle'] = (rows, invalidated, invalid, wireIds) => {
        if (this.#outstanding.get(decisionId) !== progress) return
        this.#outstanding.delete(decisionId)
        this.#world.sync(ref)
        const results: RunCall[] = []
        const queries: WorldJsonObject[] = []
        // The protocol rejects the whole response before dispatching any
        // member. Only a singleton can be linked to an individual call.
        const rejectedBatch = invalid && calls.length > 1
        if (invalid)
          this.#failures.push({
            source: 'stub',
            subject: calls.length === 1 ? { at, call: 1 } : { at },
            layer: 'tool-protocol',
            code: 'INVALID_OUTPUT',
            entries: [journal.entries.length + 1],
            effects: ['no-frame', 'no-business-change'],
          })
        for (const [i, call] of calls.entries()) {
          const offset =
            !wireIds && i < rows.length
              ? i
              : wireIds && rows.some(r => r.callId !== undefined)
                ? rows.findIndex(r => r.callId === wireIds[i])
                : calls.length === 1 && rows.length === 1
                  ? 0
                  : -1
          const receipt = offset < 0 ? undefined : rows[offset]
          const status = invalid
            ? rejectedBatch
              ? 'cancelled'
              : 'invalid'
            : receipt?.status === 'accepted' || receipt?.status === 'rejected' || receipt?.status === 'skipped'
              ? receipt.status
              : invalidated
                ? 'cancelled'
                : 'pending'
          const reason =
            typeof receipt?.reason === 'string'
              ? receipt.reason
              : rejectedBatch
                ? 'response_format_error'
                : invalid
                  ? 'format_error'
                  : undefined
          const subject = { at, call: i + 1 }
          const frames: number[] = []
          const transactionId = transactions[offset]
          if (transactionId && receipt && status !== 'skipped') {
            const frame = journal.frames.findLast(f => f.transactionId === transactionId)
            const action =
              frame && journal.resolutions.findLast(r => r.frame === frame.frame && r.actorId === at.actorId)
            if (action && !action.subject && action.status === status) {
              action.subject = subject
              frames.push(action.frame)
            }
          }
          results.push({
            index: i + 1,
            name: call.name,
            arguments: captured(call.arguments),
            status,
            frames,
            ...(reason ? { reason } : {}),
            ...(receipt ? { returnedOrder: offset + 1 } : {}),
            result: receipt
              ? captured(receipt.value === undefined ? receipt : receipt.value)
              : missing(
                  rejectedBatch
                    ? '整次回复被拒绝，协议没有提供单项错误归属。'
                    : invalid
                      ? '原协议拒绝格式。'
                      : '没有对应的正式回执。',
                ),
          })
          if (receipt && !invalidated) {
            const source = isQuery(input, call.name) ? 'query' : undefined
            if (source) queries.push(receipt)
          }
        }
        journal.answered(index!, {
          reply: captured(reply),
          calls: results,
          status: invalid
            ? 'invalid'
            : calls.length === 0
              ? 'abstained'
              : results.some(r => r.status === 'cancelled')
                ? 'cancelled'
                : 'answered',
          headSeqAfter: journal.head.headSeq,
        })
        for (const receipt of queries)
          journal.deliver({
            step: ref,
            source: 'query',
            at,
            actorId: at.actorId,
            asOfWorldSeq: journal.head.headSeq,
            evidence: captured(receipt),
          })
        this.#answered?.(at)
      }
      // Abort can close the provider transcript before Core leaves the write boundary.
      // Keep the wire ids and drain only the outcomes actually observed for this reply.
      let ids: readonly string[] | undefined
      const progress = {
        transactions,
        receipts,
        deferred: false,
        close: () => settle(receipts, true, false, ids),
      }
      this.#outstanding.set(decisionId, progress)
      return {
        calls,
        settle(rows, invalidated, invalid, wireIds) {
          if (
            invalidated &&
            !invalid &&
            !rows.length &&
            calls.length > 0 &&
            (input.signal.aborted || receipts.length > 0)
          ) {
            ids = wireIds
            progress.deferred = true
          } else settle(rows, invalidated, invalid, wireIds)
        },
      }
    } catch (error) {
      this.#failed(error, pointer, index)
      throw error
    }
  }
}
function isQuery(input: ScriptedDispatch, name: string) {
  return (
    Array.isArray(input.authorized.turnQueries) &&
    input.authorized.turnQueries.some(item => (item as WorldJsonObject).name === name)
  )
}
