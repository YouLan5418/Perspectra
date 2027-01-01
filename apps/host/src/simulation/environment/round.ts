import { randomUUID } from 'node:crypto'
import type { TestBoundaries } from '@perspectra/core'
import type { ScriptedDispatch, ScriptedReply } from '@perspectra/providers/scripted-model'
import { hashWorldJson, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CaseBoundary, CasePoint, CaseReply, RunPrepared, RunRef } from '@perspectra/sdk/debug'
import type { FormatFailure } from '../../runtime/decision-format.ts'
import { decisionMenu } from '../debug/decision-menu.ts'
import { LiveStep } from '../debug/live-step.ts'
import { reflectionMenu, type ReflectionDispatch } from '../debug/reflection.ts'
import type { EnvironmentFacts } from './facts.ts'
import {
  EnvironmentFault,
  type EnvironmentPending,
  type EnvironmentPrepared,
  type EnvironmentReply,
  type EnvironmentSettlement,
} from './protocol.ts'
import type { EnvironmentStream } from './stream.ts'

type EventOf<K extends keyof TestBoundaries> = Parameters<NonNullable<TestBoundaries[K]>>[0]
type Intent = EventOf<'operationCommitIntent'>
type Outcome = EventOf<'operationOutcome'>
type Terminal = EventOf<'decisionSettled'>
type Origin = Pick<Terminal, 'actorId' | 'decisionId' | 'source'>
type Decision = {
  id: string
  actorId: string
  source: EnvironmentSettlement['source']
  at?: CasePoint
  callId?: string
  nativeCallIds?: readonly (string | undefined)[]
  intents: Map<number, Intent>
  outcomes: Map<number, Outcome>
  terminal?: Terminal
  finished: boolean
}
type Menu = {
  request: RunPrepared
  resolve(reply: CaseReply, negative: boolean, pointer: string): unknown
}
const path = '/params/proposal/reply'

function protocolMismatch(): never {
  throw new EnvironmentFault('tool-protocol', 'PROTOCOL_MISMATCH', path + '/protocol', '请使用当前待答窗口的协议。')
}
function prepared(pending: EnvironmentPending, request: RunPrepared): EnvironmentPrepared {
  const { context, protocol, tools, responseSchema, ...meta } = request
  if (context.availability !== 'captured' || !Array.isArray(context.value))
    throw new EnvironmentFault('trace', 'MISSING_REQUEST', '', '无法核实本次决策的授权消息。')
  return {
    policyInput: {
      protocol,
      messages: context.value as WorldJsonObject[],
      tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
      ...(responseSchema && { responseSchema }),
    },
    controlMeta: { ...meta, ...pending },
  }
}
function settlementStatus(status: Terminal['status']): EnvironmentSettlement['status'] {
  switch (status) {
    case 'answered':
      return 'accepted'
    case 'interrupted':
    case 'inactive':
    case 'stale':
      return 'cancelled'
    default:
      return status
  }
}

/** Correlation lives for exactly one input. Core may settle a decision without ever
 * submitting it, or submit directly without first contacting the external peer. */
export class EnvironmentRound {
  readonly gate: LiveStep<EnvironmentReply>
  readonly ref: RunRef
  readonly startFrame: number
  readonly #stream: EnvironmentStream
  readonly #facts: EnvironmentFacts
  readonly #activation = new WeakMap<AbortSignal, { id: number; window: number; decisionId: string }>()
  readonly #counts = new Map<string, number>()
  readonly #decisions = new Map<string, Decision>()
  readonly #windows = new Map<string, EnvironmentPrepared>()
  readonly observed: CaseBoundary[] = []
  readonly invalidOutputs = new Set<string>()
  #fault: EnvironmentFault | undefined
  pluginFailure = false

  constructor(ref: RunRef, stream: EnvironmentStream, facts: EnvironmentFacts, pause: (paused: boolean) => void) {
    this.ref = ref
    this.#stream = stream
    this.#facts = facts
    this.startFrame = stream.lastFrame
    const trace = {
      journal: {
        frames: {
          get length() {
            return stream.lastFrame
          },
        },
      },
      sync: () => facts.sync(ref),
    }
    // The stream counts only verified frames. The meter records the crossed boundaries.
    this.gate = new LiveStep<EnvironmentReply>(
      trace,
      {
        require() {},
        charge: (_, count) => {
          const first = stream.lastFrame - count - this.startFrame
          for (let i = 1; i <= count; i++) this.observed.push({ unit: 'frame', ordinal: first + i })
        },
      },
      { ref },
      true,
      pause,
      { strictSingleFrame: false },
    )
    const hooks: Partial<TestBoundaries> = {
      decisionPrepared: event =>
        this.#record(() => {
          const { actorId, activation, decisionId } = event
          const prior = this.#activation.get(activation)
          this.#activation.set(activation, {
            id: prior?.id ?? this.#next(actorId),
            window: (prior?.window ?? 0) + 1,
            decisionId,
          })
        }),
      operationCommitIntent: event =>
        this.#record(() => {
          this.#decision(event).intents.set(event.opIndex ?? 0, event)
        }),
      operationOutcome: event =>
        this.#record(() => {
          this.#decision(event).outcomes.set(event.opIndex, event)
        }),
      decisionSettled: event =>
        this.#record(() => {
          const decision = this.#decision(event)
          if (event.status === 'invalid_output' && decision.source === 'external')
            this.invalidOutputs.add(event.actorId)
          if (decision.finished) return
          decision.terminal = event
          // Core sends authorized query receipts immediately after the terminal callback.
          if (decision.at && event.submitted && [...decision.outcomes.values()].some(op => op.opKind === 'query'))
            return
          this.#finish(decision, settlementStatus(event.status), event.reason)
        }),
      afterReflection: () => this.gate.afterSubmit(),
    }
    Object.assign(this.gate, hooks)
  }

  // Core intentionally isolates observer errors. Retain them for the owning
  // session to report after the lease, without changing the write outcome.
  #record(work: () => void) {
    try {
      work()
    } catch (error) {
      this.#fault ??=
        error instanceof EnvironmentFault
          ? error
          : new EnvironmentFault('trace', 'INCOMPLETE_SETTLEMENT', '', '无法完整核对本次决策的结算。')
    }
  }
  #next(key: string) {
    const id = (this.#counts.get(key) ?? 0) + 1
    this.#counts.set(key, id)
    return id
  }
  #decision(event: Origin): Decision {
    // Core serializes direct submissions within a character activation and
    // reflection per actor. Neither has a Core-generated decision ID.
    const key = event.decisionId ?? event.source + '/' + event.actorId
    let decision = this.#decisions.get(key)
    if (!decision || (!event.decisionId && decision.finished)) {
      decision = {
        id: event.decisionId ?? randomUUID(),
        actorId: event.actorId,
        source: event.source === 'actor_tree' || event.source === 'activity_script' ? event.source : 'other',
        intents: new Map(),
        outcomes: new Map(),
        finished: false,
      }
      this.#decisions.set(key, decision)
    }
    return decision
  }
  #finish(
    decision: Decision,
    status: EnvironmentSettlement['status'],
    reason?: string,
    receipts?: readonly WorldJsonObject[],
  ) {
    if (decision.finished) return
    decision.finished = true
    const { source, id: decisionId, at, outcomes, intents } = decision
    if (source === 'activity_script' || source === 'actor_tree') this.#stream.count('scriptedResponses')
    const indexes = [...new Set([...outcomes.keys(), ...intents.keys()])].sort((a, b) => a - b)
    const reflection = at?.purpose === 'reflection'
    if (!reflection) this.#stream.count('operations', indexes.length)
    for (const index of indexes.length ? indexes : [undefined]) {
      const intent = index === undefined ? undefined : intents.get(index)
      const op = index === undefined ? undefined : outcomes.get(index)
      const frame = intent && this.#facts.frameOf(intent.transactionId)
      // Reflections settle as a single decision. A verified turn write needs its own outcome.
      if (intent && !reflection && !op && (frame !== undefined || status === 'accepted'))
        throw new EnvironmentFault('trace', 'INCOMPLETE_SETTLEMENT', '', '无法核实角色操作的逐项结果。')
      // Core's normalized operation ID may be generated or nested inside a batch.
      const callId = index !== undefined && decision.nativeCallIds ? decision.nativeCallIds[index] : decision.callId
      const why = op ? op.reason : reason
      const row = {
        kind: 'decision.settled' as const,
        decisionId,
        source,
        status: op ? op.status : status,
        ...(why && { reason: why }),
        ...(index !== undefined && !reflection && { opIndex: index }),
        ...(callId && { callId }),
      }
      const receipt = op?.opKind === 'query' ? receipts?.[op.opIndex] : undefined
      const deliveries = receipt ? [{ actorId: decision.actorId, source: 'query' as const, content: receipt }] : []
      if (intent && frame !== undefined) {
        const applied = intent.reflection
        this.#stream.append(
          {
            ...row,
            frame,
            transactionId: intent.transactionId,
            attribution: 'verified',
            ...(applied && {
              reflection: {
                updates: applied.operationIds.map((operationId, i) => ({
                  operationId,
                  recordId: applied.recordIds[i]!,
                })),
                habits: applied.habits,
              },
            }),
          },
          deliveries,
        )
      } else {
        const unknown = !!intent || source === 'other' || (op?.status === 'accepted' && op.opKind !== 'query')
        this.#stream.append(
          {
            ...row,
            frame: null,
            transactionId: null,
            ...(unknown && { attribution: 'unverified' as const }),
          },
          deliveries,
        )
      }
    }
    if (at) {
      this.observed.push({ unit: 'decision', at, edge: 'after' })
      this.gate.answered(at)
    }
  }

  formatFailure(event: FormatFailure) {
    this.#record(() => {
      const active = this.#activation.get(event.activation)
      const decision = active && this.#decisions.get(active.decisionId)
      if (decision?.at?.attempt === event.attempt) this.#finish(decision, 'invalid_output')
    })
  }

  tools(actorId: string, pointRef: string) {
    const window = this.#windows.get(pointRef)
    if (!window || !this.gate.pending.some(p => p.pointRef === pointRef && p.at.actorId === actorId))
      throw new EnvironmentFault('session', 'NO_WINDOW', '/params/pointRef', '未找到这个角色当前的待答窗口。')
    return structuredClone(window)
  }
  async #exchange(decision: Decision, menu: Menu, signal: AbortSignal) {
    const { request } = menu
    const { at, step, protocol, asOfWorldSeq } = request
    if (asOfWorldSeq > this.#facts.head.headSeq)
      throw new EnvironmentFault('trace', 'MISSING_PREFIX', '', '决策读取的位置超出已核对的世界头。')
    const pointRef = randomUUID()
    const pending = {
      at,
      step,
      pointRef,
      schemaDigest: hashWorldJson('perspectra/env-window/v1', { schema: request.schemaDigest, attempt: at.attempt }),
    }
    const window = prepared(pending, request)
    decision.at = at
    decision.source = 'external'
    decision.finished = false
    delete decision.callId
    delete decision.nativeCallIds
    this.#windows.set(pointRef, window)
    this.#stream.count(at.attempt === 1 ? 'decisions' : 'formatRepairs')
    this.#stream.count('externalRequests')
    this.#stream.append({ kind: 'decision.prepared', decisionId: decision.id, ...pending }, [
      { actorId: at.actorId, source: 'request', content: window.policyInput.messages as WorldJsonValue },
    ])
    this.observed.push({ unit: 'decision', at, edge: 'before' })
    try {
      const answer = await this.gate.prepared({
        signal,
        request,
        pending,
        check(reply) {
          if (reply.protocol !== protocol) protocolMismatch()
          if (reply.mode === 'structured') menu.resolve(reply, false, path)
        },
      })
      if (!answer) throw new EnvironmentFault('trace', 'MISSING_RESPONSE', '', '本次请求没有取得外部回复。')
      this.#stream.count('responsesConsumed')
      return answer.reply
    } finally {
      this.#windows.delete(pointRef)
    }
  }

  async dispatch(input: ScriptedDispatch): Promise<ScriptedReply> {
    const { actorId, activation, decisionId, asOfWorldSeq, signal } = input
    const active = this.#activation.get(activation)
    if (!active || active.decisionId !== decisionId || asOfWorldSeq === undefined)
      throw new EnvironmentFault('trace', 'MISSING_DECISION', '', '无法核实本次角色请求所属的决策。')
    const decision = this.#decision({ actorId, decisionId, source: 'decision' })
    const attempt = input.prepared.formatRepair ? (decision.at?.attempt ?? 0) + 1 : 1
    const at = { actorId, activation: active.id, window: active.window, attempt }
    const menu = decisionMenu(input, at, this.ref, asOfWorldSeq, this.#facts.opened)
    const reply = await this.#exchange(decision, menu, signal)
    const settle: ScriptedReply['settle'] = (rows, invalidated, invalid) =>
      this.#record(() => {
        if (invalid) this.#finish(decision, 'invalid_output')
        else if (decision.terminal) {
          const { status, reason } = decision.terminal
          this.#finish(decision, settlementStatus(status), reason, invalidated ? undefined : rows)
        }
      })
    if (reply.mode === 'structured') return { calls: menu.resolve(reply, false, path), settle }
    if (reply.protocol === 'reflection') protocolMismatch()
    if (reply.abstain) return { calls: [], settle }
    const toolCalls = (reply.toolCalls ?? []).map(({ callId, ...call }) => ({ ...call, ...(callId && { id: callId }) }))
    if (toolCalls.length === 1 && toolCalls[0]!.id) decision.callId = toolCalls[0]!.id
    if (reply.protocol === 'native_multi') decision.nativeCallIds = toolCalls.map(call => call.id)
    this.#stream.count('toolCalls', toolCalls.length)
    return { raw: { ...(reply.content !== undefined && { content: reply.content }), toolCalls }, settle }
  }

  async reflect(input: ReflectionDispatch) {
    const { actorId, signal } = input
    const decision = this.#decision({ actorId, source: 'reflection' })
    const at: CasePoint = {
      actorId,
      purpose: 'reflection',
      activation: this.#next('reflection/' + actorId),
      window: 1,
      attempt: 1,
    }
    const menu = reflectionMenu(input, at, this.ref)
    const reply = await this.#exchange(decision, menu, signal)
    if (reply.mode === 'structured') return menu.resolve(reply, false, path)
    if (reply.protocol !== 'reflection') protocolMismatch()
    return reply.output
  }

  drain(interrupted = false) {
    for (const decision of this.#decisions.values()) {
      if (decision.finished) continue
      const { terminal } = decision
      if (terminal) this.#finish(decision, settlementStatus(terminal.status), terminal.reason)
      else if (interrupted) this.#finish(decision, 'cancelled', 'interrupted')
      else throw new EnvironmentFault('trace', 'INCOMPLETE_SETTLEMENT', '', '有未完成结算的决策。')
    }
    if (this.#fault) throw this.#fault
  }
}
