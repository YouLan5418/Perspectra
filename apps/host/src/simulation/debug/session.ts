import { isDeepStrictEqual as same } from 'node:util'
import { runtimePack, type CheckpointStore, type Restored } from './checkpoints.ts'
import { compareTrace, finishTrace } from './normalize.ts'
import { withTestBoundaries } from '@perspectra/core'
import { LiveStep } from './live-step.ts'
import { DecisionRound } from './decision-round.ts'
import { ActionRefusal } from '../../gameplay/refusal.ts'
import { randomUUID } from 'node:crypto'
import { hashWorldJson, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type {
  CaseStep,
  CaseV1,
  CaseLegacyStart,
  CasePack,
  DebugRequest,
  RunRef,
  DebugStatus,
  DebugParams,
  DebugAdvanceResult,
  RunTrace,
  DebugHandle,
  RunCheck,
  RunReport,
  RunEngine,
  RunDiagnostic,
  RunIdentity,
  CaseBoundary,
} from '@perspectra/sdk/debug'
import { digest } from '../acceptance-identity.ts'
import { LensSimulation, type LensStepTrace } from '../simulation.ts'
import { asked, unexpectedStepError } from '../scenario.ts'
import { BudgetLedger, ExperimentTime } from './experiment.ts'
import { WorldTrace } from './timeline.ts'
import {
  connectionModes,
  requireRecordedTime,
  routePlan,
  plannedPlayerStep,
  recordDraft,
  recordedStep,
  type RouteStep,
} from './routes.ts'
import { options, resolveInput } from './player-menu.ts'
import { assessRound, failureCheck, type Route } from './checks.ts'
import { routeStatus, hasVerdict, type ObservedFailure } from './evidence.ts'
import type { SessionEndpoint, LocalRequest } from './service.ts'
import { DebugFault, validateReport } from './validate.ts'

export interface RunSource {
  doc: CaseV1
  hasActivities: boolean
  engine: RunEngine
  route: string
  policy: 'interactive' | 'strict'
  ledger: BudgetLedger
  base?: string
  caseId?: string
  snapshots?: CheckpointStore
  restored?: Restored
  generation?: number
  plan?: RouteStep[]
  compare?: RunTrace
}
type CheckpointCommand = Extract<DebugRequest, { method: 'fork' | 'snapshot.load' }>
type Sample = Parameters<ConstructorParameters<typeof ExperimentTime>[1]>[0]
function identify({ doc, engine, base }: RunSource): RunIdentity {
  const { pack, determinism, start } = doc
  return {
    source: 'executed',
    engine,
    pack,
    profile: determinism.profile,
    scenarioDigest: hashWorldJson('perspectra/scenario/v1', doc as WorldJsonValue),
    scenarioFileDigest: base ?? digest(Buffer.from(JSON.stringify(doc, null, 2) + '\n')),
    setupDigest: hashWorldJson('perspectra/setup/v1', {
      pack,
      start,
      determinism,
      ...(doc.mind ? { mind: doc.mind } : {}),
    }),
  }
}
function observed(trace: WorldTrace, start: number) {
  const result: CaseBoundary[] = []
  const prior = trace.journal.entries.slice(0, start)
  const stepStart = prior.findLastIndex(e => e.kind === 'round' && e.edge === 'begin')
  let ordinal = prior.slice(stepStart + 1).filter(e => e.kind === 'commit').length
  for (const item of trace.journal.entries.slice(start)) {
    if (item.kind === 'round' && item.edge === 'begin') ordinal = 0
    if (item.kind === 'commit') result.push({ unit: 'frame', ordinal: ++ordinal })
    if (item.kind === 'decision') result.push({ unit: 'decision', at: item.at, edge: item.edge })
    if (item.kind === 'round' && item.edge === 'drained') result.push({ unit: 'round' })
  }
  return result
}
function unavailable(message: string) {
  return new DebugFault('session', 'NOT_AVAILABLE', '', message)
}
export class WorldTestSession implements SessionEndpoint {
  readonly title: string
  readonly caseId?: string
  readonly #instance = randomUUID()
  readonly #source: RunSource
  readonly #modes: ReturnType<typeof connectionModes>
  readonly #sim: LensSimulation
  readonly #world: WorldTrace
  readonly #plan: RouteStep[]
  readonly #recording: CaseStep[] = []
  readonly #checks: RunCheck[] = []
  readonly #unused: Route['unused'] = []
  #decisions: DecisionRound | undefined
  #revision = 0
  #state: DebugStatus['state'] = 'ready'
  #drained = true
  #gate: LiveStep | undefined
  #active: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #queued: RouteStep | undefined
  readonly #base: DebugHandle
  readonly #clock: ExperimentTime
  readonly #start: CaseLegacyStart
  readonly #prefix: CaseStep[]
  #running: RunRef | undefined
  readonly #pluginSites = new Set<string>()
  #saving: Promise<unknown> | undefined
  private constructor(
    sim: LensSimulation,
    source: RunSource,
    clock: ExperimentTime,
    start: CaseLegacyStart,
    modes: ReturnType<typeof connectionModes>,
  ) {
    this.#modes = modes
    this.#clock = clock
    this.#start = start
    this.#prefix = source.restored?.value.steps ?? []
    this.#sim = sim
    this.#source = source
    this.title = source.doc.title
    if (source.caseId) this.caseId = source.caseId
    this.#plan = source.plan ?? routePlan(source.doc, source.route)
    this.#world = new WorldTrace(sim, source.restored?.value.starts)
    this.#base = this.status().handle
  }
  static async open(path: string, source: RunSource) {
    const { start: begin, determinism, mind } = source.doc
    requireRecordedTime(determinism)
    let restored = source.restored
    if ('snapshot' in begin && !restored) {
      if (!source.snapshots)
        throw new DebugFault('checkpoint', 'UNKNOWN_SNAPSHOT', '/start/snapshot', '找不到经过核验的本机快照。')
      restored = source.snapshots.bind(begin.snapshot, source.doc, source.engine)
      source = { ...source, restored }
    }
    const start = restored?.value.start ?? begin
    if ('snapshot' in start) throw unavailable('快照缺少原始开局。')
    const plan = source.plan ?? routePlan(source.doc, source.route)
    const modes = connectionModes(plan, source.hasActivities, restored?.value.modes)
    let session: WorldTestSession | undefined
    const initial: Sample[] = []
    const clock = new ExperimentTime(
      determinism,
      event => {
        if (event.kind === 'clock') {
          const cost = event.virtualMs - clock.cursor().virtualMs
          source.ledger.require('virtualMs', cost)
          source.ledger.charge('virtualMs', cost)
        }
        if (session) session.#sample(event)
        else initial.push(event)
      },
      restored?.value.cursor,
    )
    const sim = await LensSimulation.open(path, start, undefined, {
      modes,
      ...(restored ? { restore: restored.restore } : {}),
      experiment: {
        ...(mind
          ? {
              habitMoves: mind === 'move-habits',
              reflection: async (
                actorId: string,
                call: import('@perspectra/sdk').LlmCall,
                signal: AbortSignal,
                asOfWorldSeq: number,
                locations: ReadonlyMap<string, string>,
              ) => {
                const current = session
                const round = current && current.#decisions
                if (!round) throw unavailable('反思不在执行步骤中。')
                const blocked = current && current.#gate?.beforeDispatch()
                if (blocked) await blocked
                return round.reflect({ actorId, call, asOfWorldSeq, signal, mode: mind, locations })
              },
            }
          : {}),
        pluginFailure: (plugin, operation, actor) => {
          if (session && session.#running) session.#rememberPlugin(plugin, operation, actor)
        },
        treeVisit: event => {
          if (session && session.#running)
            session.#world.journal.append({ kind: 'tree', step: session.#running, ...event })
        },
        activeNow: () => (session && session.#gate ? session.#gate.activeNow() : performance.now()),
        now: clock.now,
        random: v => clock.random(v),
        wakeAt: v => clock.wakeAt(v),
        ...(restored ? { resume: restored.value.queue } : {}),
      },
      timeout: (ms, lifetime) =>
        session && session.#gate ? session.#gate.timeout(ms, lifetime) : AbortSignal.timeout(ms),
      dispatch: async window => {
        const round = session && session.#decisions
        if (!round) throw unavailable('角色决策不在执行步骤中。')
        const blocked = session && session.#gate?.beforeDispatch()
        if (blocked) await blocked
        return round.dispatch(window)
      },
    })
    try {
      session = new WorldTestSession(sim, source, clock, start, modes)
      if (restored) {
        restored.verify(sim, session.#world.journal.head)
        if (initial.length || !same(restored.value.queue, sim.previewRuntime.experiment?.queue()))
          throw new DebugFault('checkpoint', 'RESTORE_DIVERGED', '/snapshot', '恢复改变了抽样或调度位置。')
      }
      for (const event of initial) session.#sample(event)
      return session
    } catch (error) {
      if (session) await session.close()
      else await sim.close()
      throw error
    }
  }
  #sample(event: Sample) {
    const step = this.#running ?? { branch: this.#source.route, stepId: 'setup' }
    this.#world.journal.append({ ...event, step })
  }
  #history(extra: CaseStep[] = []) {
    return [...this.#prefix, ...this.#recording, ...extra]
  }
  #draft(extra: CaseStep[] = []) {
    return recordDraft({ ...this.#source.doc, start: this.#start }, this.#history(extra))
  }
  #settled() {
    if (
      !this.#source.snapshots ||
      this.#saving ||
      this.#active ||
      this.#queued ||
      !this.#drained ||
      ['failed', 'terminated'].includes(this.#state)
    )
      throw unavailable('请先结束当前回合，确认没有等待的输入和工作，再使用快照。')
    return this.#source.snapshots
  }
  async #save(id: string) {
    const store = this.#settled()
    const {
      engine,
      doc: { pack, determinism },
      ledger,
    } = this.#source
    const queue = this.#sim.previewRuntime.experiment?.queue()
    if (!queue) throw unavailable('测试时钟不可用。')
    this.#revision++
    const task = store.save(id, this.#sim, engine, {
      start: this.#start,
      steps: this.#history(),
      modes: [...this.#modes],
      pack: runtimePack(pack, engine),
      determinism,
      queue,
      starts: this.#world.origins(),
      head: this.#world.journal.head,
      spent: ledger.spent,
      cursor: this.#clock.cursor(),
    })
    this.#saving = task
    try {
      return await task
    } finally {
      this.#saving = undefined
    }
  }
  async derive(path: string, pack: CasePack, command: CheckpointCommand) {
    const store = this.#settled()
    if (!same(this.status().handle, command.params.expected))
      throw new DebugFault('session', 'STALE_SESSION', '/params/expected', '实例已变化，请刷新后重试。')
    const { ledger, doc, engine, route } = this.#source
    if (!same(pack, runtimePack(doc.pack, engine)))
      throw new DebugFault('identity', 'IDENTITY_MISMATCH', '/pack', '工程已变化，请使用相同版本的包。')
    const release = ledger.reserveBranch()
    try {
      const snapshot = command.params.snapshot ?? (await this.#save('fork-' + randomUUID()))
      const restored = store.bind(snapshot, { ...doc, steps: [], branches: [] }, engine)
      if (command.params.snapshot) this.#revision++
      if (this.#closing) throw unavailable('原实例已关闭。')
      const branch = command.method === 'fork' ? command.params.route : route
      const { branches: _branches, ...header } = doc
      return await WorldTestSession.open(path, {
        doc: { ...header, start: { snapshot }, steps: [] },
        route: branch,
        hasActivities: this.#source.hasActivities,
        policy: 'interactive',
        plan: [],
        engine,
        snapshots: store,
        ledger,
        restored,
        generation: this.status().handle.generation + 1,
      })
    } catch (error) {
      release()
      throw error
    }
  }
  status(perspective = 'test-author'): DebugStatus {
    const pending = this.#gate?.pending ?? []
    const author = perspective === 'test-author'
    const { head, entries } = this.#world.journal
    const state = this.#state
    return {
      handle: {
        instance: this.#instance,
        branch: this.#source.route,
        generation: this.#source.generation ?? 1,
        revision: this.#revision,
        headSeq: head.headSeq,
        headHash: head.headHash,
      },
      state,
      frozen: state === 'frozen' || state === 'needs-input',
      drained: this.#drained,
      pending: author ? pending : pending.filter(p => p.at.actorId === perspective),
      playerId: this.#sim.playerId,
      actors: author ? [...this.#world.actors] : [perspective],
      recordedIds: this.#history().map(s => s.id),
      policy: this.#source.policy,
      ...(this.#source.doc.mind ? { mind: this.#source.doc.mind } : {}),
      queued: !!this.#queued || !!this.#gate?.queued,
      ...(this.#plan[this.#recording.length] ? { nextStepId: this.#plan[this.#recording.length]!.step.id } : {}),
      lastEntry: entries.length,
      virtualMs: this.#clock.cursor().virtualMs,
      nextStops: state === 'terminated' || state === 'failed' ? [] : ['frame', 'decision', 'round'],
    }
  }
  close() {
    this.#closing ??= (async () => {
      this.#state = 'terminated'
      this.#gate?.cancel()
      await this.#active?.catch(() => {})
      await this.#saving?.catch(() => {})
      this.#world.close()
      await this.#sim.close()
    })()
    return this.#closing
  }
  #trace(): RunTrace {
    const { journal } = this.#world
    const { route } = this.#source
    const complete =
      this.#drained &&
      !this.#queued &&
      ['settled', 'frozen'].includes(this.#state) &&
      this.#recording.length > 0 &&
      this.#recording.length === this.#plan.length &&
      journal.decisions.every(d => d.status !== 'awaiting')
    const identity = identify(
      complete && this.#source.policy === 'interactive' ? { ...this.#source, doc: this.#draft() } : this.#source,
    )
    return finishTrace({
      schemaVersion: 'perspectra/trace/v1',
      identity,
      base: this.#base,
      ...('snapshot' in this.#source.doc.start ? { fromSnapshot: this.#source.doc.start.snapshot } : {}),
      route,
      runId: this.#instance,
      perspective: 'test-author',
      complete,
      entries: journal.entries,
      frames: journal.frames,
      decisions: journal.decisions,
      deliveries: journal.deliveries,
      resolutions: journal.resolutions,
      diagnostics: journal.diagnostics,
    })
  }
  replay(expected: DebugHandle, target: Pick<RunSource, 'doc' | 'route'>, digest?: string) {
    if (!same(expected, this.status().handle))
      throw new DebugFault('session', 'STALE_SESSION', '/params/expected', '请先核对已执行的内容。')
    const trace = digest ? this.#trace() : undefined
    if (digest && trace?.normalizedDigest !== digest)
      throw new DebugFault(
        'replay',
        'UNKNOWN_TRACE',
        '/params/compareTrace',
        '未找到本实例可核实的完整轨迹，请使用 result 返回的摘要。',
      )
    const start = target.doc.start
    if (
      trace &&
      (trace.route !== target.route || !same(trace.fromSnapshot, 'snapshot' in start ? start.snapshot : undefined))
    )
      throw new DebugFault(
        'replay',
        'TRACE_SCOPE_MISMATCH',
        '/params/compareTrace',
        '只能对比起点和路径相同的轨迹。请先按用例重放完整路径，再对比重放。',
      )
    this.#revision++
    return trace ? { compare: structuredClone(trace) } : {}
  }
  report(step?: DebugParams<'result'>['step'], trace = this.#trace()): RunReport {
    const { journal } = this.#world
    const { route, ledger } = this.#source
    const ids = this.#recording.map(s => s.id)
    // A failed settlement can leave authoritative frames without a complete
    // round or a recordable input. Do not report that work as never run.
    const partial = this.#state === 'failed' ? this.#plan[ids.length]?.ref : undefined
    if (partial && journal.frames.some(f => same(f.step, partial))) ids.push(partial.stepId)
    if (step && !this.#plan.some(r => r.ref.branch === step.branch && r.step.id === step.stepId))
      throw new DebugFault('session', 'UNKNOWN_STEP', '/params/step', '本路径中没有这个步骤。')
    const result = {
      route,
      executed: ids.filter(id => !step || step.stepId === id),
      notRun: this.#plan
        .filter(r => !ids.includes(r.step.id) && (!step || step.stepId === r.step.id))
        .map(r => r.step.id),
      unused: this.#unused.filter(u => !step || u.step.stepId === step.stepId),
      checks: this.#checks.filter(c => !step || c.step.stepId === step.stepId),
    }
    const check =
      this.#source.compare && !step
        ? compareTrace(this.#plan.at(-1)?.ref ?? { branch: route, stepId: 'setup' }, this.#source.compare, trace)
        : undefined
    const status = check?.check.status === 'failed' ? 'failed' : routeStatus(result, step?.branch ?? route)
    const extra: RunDiagnostic[] = []
    // A failed expectation belongs to this report. Never append it to the Host journal
    // or let it obscure a real (possibly expected) refusal in the execution trace.
    const mismatch = result.checks.find(c => c.kind !== 'execution' && c.status === 'failed')
    if (mismatch)
      extra.push({
        layer: 'assertion',
        code: 'ASSERTION_FAILED',
        pointer: mismatch.pointer,
        step: mismatch.step,
        expected: mismatch.expected,
        actual: mismatch.actual,
        message: mismatch.reason ?? '本步的实际结果与断言不一致。',
        retryable: false,
      })
    if (!step && route !== 'main' && status === 'insufficient' && !result.notRun.length && !hasVerdict(result, route)) {
      const first = this.#plan.find(s => s.ref.branch === route)
      if (first)
        extra.push({
          layer: 'assertion',
          code: 'MISSING_ROUTE_ASSERTION',
          pointer: first.pointer + '/expect',
          step: first.ref,
          message: '已走完分支，但没有检查分支独有的结果。请在分叉后的步骤添加断言。',
          retryable: false,
        })
    }
    if (check) result.checks.push(check.check)
    return validateReport({
      schemaVersion: 'perspectra/report/v1',
      runId: this.#instance,
      status,
      identity: trace.identity,
      routes: [
        { ...result, status, ...(trace.normalizedDigest && !step ? { traceDigest: trace.normalizedDigest } : {}) },
      ],
      diagnostics: [...journal.diagnostics, ...extra, ...(check?.diagnostics ?? [])],
      spent: ledger.spent,
    })
  }
  async execute(request: LocalRequest) {
    const { journal } = this.#world
    switch (request.method) {
      case 'observe': {
        const { perspective, after, limit } = request.params
        if (perspective !== 'test-author' && !this.#world.actors.has(perspective)) throw unavailable('找不到这个视角。')
        return { status: this.status(perspective), ...journal.read(perspective, after, limit) }
      }
      case 'diff': {
        const { perspective, afterFrame, throughFrame } = request.params
        return { status: this.status(), ...journal.diff(perspective, afterFrame, throughFrame) }
      }
      case 'result': {
        const trace = this.#trace()
        return {
          status: this.status(),
          report: this.report(request.params.step, trace),
          ...(request.params.includeTrace ? { trace } : {}),
        }
      }
      case 'record': {
        if (request.params.route !== this.#source.route) throw unavailable('请指定本实例的实际路径。')
        if (this.#state === 'failed' || this.#state === 'terminated')
          throw new DebugFault(
            'session',
            'INCOMPLETE_RECORDING',
            '/params/handle',
            '本次执行失败或已经终止，不能把部分结果录成完整用例。请检查执行轨迹，从完成的快照分叉或重放。',
          )
        if (!this.#drained || this.#queued) throw unavailable('请先结束本回合，再录制已执行的步骤。')
        return { draft: this.#draft(), diagnostics: journal.diagnostics }
      }
      case 'options': {
        const { actorId } = request.params
        if (!this.#drained || actorId !== this.#sim.playerId)
          throw unavailable('玩家菜单只能在回合之间读取。角色决策请使用 tools。')
        const status = this.status()
        const state = await this.#sim.state()
        if (this.#revision !== status.handle.revision) throw unavailable('菜单已变化，请重新读取。')
        return {
          status,
          actorId,
          kind: 'player' as const,
          canWait: state.canWait === true,
          candidates: options(state, this.#world.opened),
        }
      }
      case 'tools':
        if (!this.#gate || !this.status().frozen) throw unavailable('当前没有待答的角色决策。')
        return { status: this.status(), ...this.#gate.tools(request.params) }
      case 'stop':
        this.#revision++
        this.#state = 'terminated'
        this.#gate?.cancel()
        return this.status()
      case 'freeze':
        if (this.status().frozen || this.#state === 'freezing') return this.status()
        if (this.#state === 'failed' || this.#saving) throw unavailable('此实例当前不能冻结。')
        this.#revision++
        if (this.#gate) this.#gate.freeze()
        else this.#state = 'frozen'
        return this.status()
      case 'snapshot.save': {
        const snapshot = await this.#save(request.params.id)
        return { status: this.status(), snapshot }
      }
      case 'submit': {
        if (this.#source.policy !== 'interactive')
          throw new DebugFault('session', 'STRICT_MODE', '/params/proposal', '严格回放不能手动覆盖输入。')
        const { proposal } = request.params
        if (proposal.kind === 'stub') {
          if (!this.#gate || !this.status().frozen) throw unavailable('没有待答的角色决策。')
          this.#gate.submit(proposal)
          this.#revision++
          this.#state = this.#gate.needsInput ? 'needs-input' : 'frozen'
          return { status: this.status(), queued: true as const }
        }
        if (this.#saving || !this.#drained || this.#queued || this.#state === 'failed')
          throw unavailable('当前不能提交新的玩家输入。')
        if (this.#recording.length < this.#plan.length) throw unavailable('用例还有预设步骤，请推进或另开空白实例。')
        const step = plannedPlayerStep(proposal)
        this.#draft([step])
        const row = {
          step,
          ref: { branch: this.#source.route, stepId: step.id },
          // The draft linearizes the restored prefix before any new interactive inputs.
          pointer: '/steps/' + (this.#prefix.length + this.#recording.length),
        }
        this.#revision++
        this.#queued = row
        this.#plan.push(row)
        this.#state = 'ready'
        return { status: this.status(), queued: true as const }
      }
      case 'advance': {
        if (
          this.#saving ||
          this.#state === 'failed' ||
          this.#state === 'terminated' ||
          (this.#active && !this.status().frozen)
        )
          throw unavailable('当前不能继续推进。')
        const row = this.#plan[this.#recording.length]
        if (!row) throw unavailable('没有待执行的步骤。')
        if (request.params.stepId && request.params.stepId !== row.step.id)
          throw unavailable('指定的步骤不是下一个输入。')
        if (this.#gate?.needsInput)
          return {
            status: this.status(),
            stopped: 'needs-input' as const,
            committed: [],
            observed: [],
            diagnostics: [],
          }
        const from = journal.entries.length,
          start = journal.frames.length,
          diagnosis = journal.diagnostics.length
        const run = structuredClone(row)
        const gate = (this.#gate ??= new LiveStep(
          this.#world,
          this.#source.ledger,
          run,
          this.#source.policy === 'interactive',
          paused => {
            if (this.#state === 'terminated') return
            this.#revision++
            this.#state = paused ? (this.#gate?.needsInput ? 'needs-input' : 'frozen') : 'freezing'
          },
        ))
        this.#queued = undefined
        this.#revision++
        this.#state = 'running'
        this.#drained = false
        const reply = gate.advance(request.params.to)
        if (!this.#active)
          this.#active = withTestBoundaries(gate, () => Promise.resolve().then(() => this.#run(run, gate)))
        const stopped = await reply
        const diagnostics = journal.diagnostics.slice(diagnosis)
        if (stopped === 'drained' && request.params.to.unit === 'decision') {
          diagnostics.push({
            layer: 'scheduler',
            code: 'DECISION_NOT_REACHED',
            message: '本回合已结束，未到达指定的角色决策点。没有补发请求。',
            pointer: '/params/to',
            retryable: false,
            step: row.ref,
          })
        }
        return {
          status: this.status(),
          stopped,
          committed: journal.frames.slice(start).map(f => f.frame),
          observed: observed(this.#world, from),
          diagnostics,
        } satisfies DebugAdvanceResult
      }
    }
  }
  // Keep evidence at step scope. A hook may supply a scope label such as
  // "gameplay"; show only an actor that is actually in this world.
  #rememberPlugin(plugin: string, operation: string, actor?: string) {
    const safe = (id: string) => /^[\w.:-]{1,256}$/u.test(id)
    if (!safe(plugin) || !safe(operation)) return
    const name = plugin + ' › ' + operation
    if (actor && safe(actor) && this.#world.actors.has(actor)) {
      this.#pluginSites.delete(name)
      this.#pluginSites.add('关联角色 ' + actor + ' › ' + name)
    } else if (![...this.#pluginSites].some(v => v.endsWith(' › ' + name))) this.#pluginSites.add(name)
  }
  #siteHint() {
    return this.#pluginSites.size
      ? {
          hint:
            '作者诊断 · 本步记录到插件异常（已提交至事件 ' +
            this.#world.journal.head.headSeq +
            '） · ' +
            [...this.#pluginSites].join('、'),
        }
      : {}
  }
  async #run(row: RouteStep, gate: LiveStep): Promise<void> {
    const { journal } = this.#world
    const { ledger } = this.#source
    const { ref, step, pointer } = row
    this.#running = ref
    this.#pluginSites.clear()
    const from = journal.entries.length,
      frameStart = journal.frames.length,
      diagnosis = journal.diagnostics.length,
      decisionStart = journal.decisions.length,
      deliveryStart = journal.deliveries.length
    let budget = false
    let terminal = false
    const begin = journal.head.headSeq
    journal.append({ kind: 'round', step: ref, edge: 'begin', headSeq: begin })
    const failures: ObservedFailure[] = []
    let measured = false
    const currentEvidence = () => this.#world.evidence(from, frameStart, decisionStart, deliveryStart, failures)
    function chargeTrace(evidence = currentEvidence()) {
      measured = true
      return ledger.charge(
        'traceBytes',
        Buffer.byteLength(
          JSON.stringify({
            entries: evidence.entries,
            frames: evidence.frames,
            decisions: evidence.decisions,
            deliveries: journal.deliveries.slice(deliveryStart),
            resolutions: evidence.resolutions,
            diagnostics: journal.diagnostics.slice(diagnosis),
          }),
        ),
      )
    }
    try {
      ledger.require('rounds')
      ledger.require('frames')
      const decisions = (this.#decisions = new DecisionRound(
        row,
        this.#world,
        ledger,
        this.#source.doc.unmatched,
        failures,
        input => gate.prepared(input),
        at => gate.answered(at),
      ))
      gate.afterReflection = actorId => {
        decisions.settledReflection(actorId)
        return gate.afterSubmit()
      }
      const before = await this.#sim.state()
      const priorCycle = this.#sim.previewRuntime.experiment?.cycle()
      let trace: LensStepTrace
      let refusal: unknown
      try {
        const input = resolveInput(step, before, this.#world.opened, pointer)
        ledger.charge('rounds')
        trace = await this.#sim.step(input, error => {
          refusal = error
        })
      } catch (error) {
        if (!(error instanceof DebugFault) || !['selection', 'proposal'].includes(error.diagnostic.layer)) throw error
        const entry = journal.diagnose({ ...error.diagnostic, step: ref })
        failures.push({
          source: 'player',
          layer: error.diagnostic.layer as 'selection' | 'proposal',
          code: error.diagnostic.code,
          entries: [entry],
          effects: ['no-frame', 'no-business-change'],
        })
        trace = {
          step: asked(step),
          error: error.message,
          activated: [],
          autoStart: [],
          lines: [],
          index: this.#recording.length,
          perceived: {},
        }
      }
      gate.capture()
      const committed = journal.frames.slice(frameStart)
      for (const at of decisions.drain()) this.#unused.push({ step: ref, at })
      this.#decisions = undefined
      if (gate.error) throw gate.error
      if (decisions.error) throw decisions.error
      const last = gate.afterSubmit()
      if (last) await last
      if (refusal instanceof ActionRefusal && refusal.code) {
        const { code, layer } = refusal
        const index = journal.diagnose({
          step: ref,
          layer,
          code,
          pointer,
          message: refusal.message,
          retryable: false,
          committedThroughSeq: journal.head.headSeq,
        })
        failures.push({
          source: 'player',
          code,
          layer,
          entries: [index],
          ...(!committed.length ? { effects: ['no-frame', 'no-business-change'] } : {}),
        })
      }
      const display = await this.#sim.state()
      // A late settlement fault can leave a successful player action and even
      // apparently matching assertions. Only the Host knows the final status.
      const cycle = this.#sim.previewRuntime.experiment?.cycle()
      if (
        !trace.error &&
        cycle &&
        cycle.cycleId !== priorCycle?.cycleId &&
        cycle.status !== 'completed' &&
        cycle.status !== 'budget_exhausted'
      ) {
        // Host scheduling limits (including opportunity limits) end a normal
        // cycle. The stricter scenario budget is enforced by the test ledger.
        if (cycle.status === 'interrupted')
          throw new DebugFault('trace', 'HOST_CYCLE_INTERRUPTED', pointer, '本回合被中断，请检查最后一个已提交世界帧。')
        throw new DebugFault(
          'trace',
          'HOST_CYCLE_FAILED',
          pointer,
          '本回合的 Host 结算失败，已提交的世界帧仍保留。请检查插件与裁定记录。',
          this.#siteHint(),
        )
      }
      let pluginFaultEntry: number | undefined
      if (trace.fault && unexpectedStepError(trace, step.expect)) {
        this.#rememberPlugin(trace.fault.pluginId, trace.fault.operation)
        pluginFaultEntry = journal.diagnose({
          step: ref,
          layer: 'plugin',
          code: 'HOST_PLUGIN_FAULT',
          pointer,
          message: trace.fault.invalidResult ? '插件返回了无效结果。' : '本步插件调用失败，请核对已提交的世界帧。',
          retryable: false,
          committedThroughSeq: journal.head.headSeq,
          ...this.#siteHint(),
        })
      }
      journal.append({ kind: 'round', step: ref, edge: 'drained', headSeq: journal.head.headSeq })
      if (!committed.length) this.#world.authorized(ref, begin)
      this.#world.player(ref, display, begin)
      for (const res of journal.resolutions) {
        if (res.frame <= frameStart || res.status !== 'rejected' || !res.code) continue
        const entry = journal.entries.find(e => e.kind === 'commit' && e.frame === res.frame)!
        failures.push({
          source:
            res.actorId === this.#sim.playerId ? 'player' : res.subject?.at.actorId === res.actorId ? 'stub' : 'other',
          layer: 'adjudication',
          code: res.code,
          ...(res.subject ? { subject: res.subject } : {}),
          entries: [entry.index],
          effects: ['recorded-rejection'],
        })
      }
      const evidence = currentEvidence()
      const result = await assessRound(this.#sim, row, before, trace, evidence, pluginFaultEntry)
      terminal = result.terminal
      this.#checks.push(...result.checks)
      this.#recording.push(recordedStep(step, decisions.answers))
      const overrun = chargeTrace(evidence)
      if (overrun) throw new DebugFault('budget', overrun.code, overrun.pointer, overrun.message)
    } catch (error) {
      terminal = true
      const reason: RunDiagnostic =
        error instanceof DebugFault
          ? error.diagnostic
          : {
              layer: 'trace',
              code: 'INCOMPLETE_STEP',
              pointer,
              message: '本次执行没有完整结束，请检查已提交的事务。',
              retryable: false,
            }
      try {
        gate.capture()
      } catch {
        reason.hint = '不能验证世界头，禁止继续。'
      }
      if (reason.code === 'INCOMPLETE_STEP' && !reason.hint) Object.assign(reason, this.#siteHint())
      budget = reason.layer === 'budget'
      const index = journal.diagnose({ ...reason, step: ref, committedThroughSeq: journal.head.headSeq })
      this.#checks.push(failureCheck(row, reason, index))
      // The failed path owns real bytes too, even when the round is
      // incomplete. Keep the original fault ahead of any budget overrun.
      if (!measured) {
        const over = chargeTrace()
        if (over && !budget) {
          budget = true
          journal.diagnose({ ...over, step: ref, committedThroughSeq: journal.head.headSeq })
        }
      }
    }
    this.#decisions = undefined
    this.#running = undefined
    this.#drained = true
    const frozen = this.#state === 'freezing'
    if (this.#state !== 'terminated') this.#state = terminal ? 'failed' : frozen ? 'frozen' : 'settled'
    this.#revision++
    this.#gate = undefined
    this.#active = undefined
    gate.finish(
      this.#state === 'terminated'
        ? 'ended'
        : budget
          ? 'budget'
          : terminal
            ? 'failed'
            : frozen
              ? 'frozen'
              : journal.frames.length > frameStart || gate.goal.unit === 'decision'
                ? 'drained'
                : 'no-frame',
    )
  }
}
