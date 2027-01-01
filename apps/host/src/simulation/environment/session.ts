import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { withTestBoundaries } from '@perspectra/core'
import { PluginFaultError } from '@perspectra/core/runtime'
import type { WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CaseLegacyStart, RunRef } from '@perspectra/sdk/debug'
import { ActionRefusal } from '../../gameplay/refusal.ts'
import { StatusOperationRefusal } from '../../host-capabilities.ts'
import { projectPlayerView } from '../../runtime/frontend-adapter.ts'
import { WAIT_ACTION, type HostState } from '../../runtime/http-server.ts'
import { ExperimentTime } from '../debug/experiment.ts'
import { environmentOptions, resolveEnvironmentInput } from '../debug/player-menu.ts'
import { DebugFault } from '../debug/validate.ts'
import { LensSimulation, type LensStep } from '../simulation.ts'
import { EnvironmentFacts } from './facts.ts'
import {
  EnvironmentFault,
  normalizeProtocols,
  type EnvironmentAdvance,
  type EnvironmentCreate,
  type EnvironmentDiagnostic,
  type EnvironmentHandle,
  type EnvironmentOrigin,
  type EnvironmentParams,
  type EnvironmentPlayerInputKind,
  type EnvironmentProposal,
  type EnvironmentRequest,
  type EnvironmentResult,
  type EnvironmentSnapshotRef,
  type EnvironmentStatus,
  type EnvironmentStop,
} from './protocol.ts'
import type { FrozenPublication } from './publication.ts'
import { InstanceReceipts } from './receipts.ts'
import { EnvironmentRound } from './round.ts'
import { EnvironmentSnapshotStore, playerMenuDigest, removeSnapshotTemp, type PreparedRestore } from './snapshots.ts'
import { EnvironmentStream } from './stream.ts'

type Source = {
  publication: FrozenPublication
  snapshots: EnvironmentSnapshotStore
  params: EnvironmentCreate
  origin: EnvironmentOrigin
  signal: AbortSignal
}
type Branch = { route: string; generation: number; store: EnvironmentSnapshotStore }
type Register = (child: EnvironmentSession) => void
type Queued = { ref: RunRef; input: LensStep }
type CleanupStage = EnvironmentStop['cleanup'][number]

const kinds: EnvironmentPlayerInputKind[] = ['say', 'move', 'interact', 'activity', 'wait', 'board']

function unavailable(message: string) {
  return new EnvironmentFault('session', 'NOT_AVAILABLE', '', message)
}
function failure(error: unknown, committedThroughSeq: number, plugin = false): EnvironmentDiagnostic {
  if (error instanceof EnvironmentFault || error instanceof DebugFault) {
    const { layer, code, pointer, message, retryable } = error.diagnostic
    return { layer, code, pointer, message, retryable, committedThroughSeq }
  }
  if (plugin || error instanceof PluginFaultError)
    return new EnvironmentFault('plugin', 'HOST_PLUGIN_FAULT', '', '插件执行未完成，请核对最后已提交的事务。', {
      committedThroughSeq,
    }).diagnostic
  return new EnvironmentFault('trace', 'INCOMPLETE_STEP', '', '执行未完整结束，请核对最后已提交的事务。', {
    committedThroughSeq,
  }).diagnostic
}

// Select only production display fields. Internal action bindings, transcript
// sequence numbers, runtime preferences and tail controls have no policy role.
function display(state: HostState, after = -1) {
  if (state.gameplayIncomplete) throw new EnvironmentFault('trace', 'INCOMPLETE_PROJECTION', '', '玩家投影不完整。')
  const {
    game,
    player,
    scene,
    panels,
    pluginControls,
    statusBar,
    statusTruth,
    items,
    activity,
    activities,
    expression,
    actions,
    history,
    messages,
    status,
    feedback,
  } = projectPlayerView(state)
  const content = {
    game,
    player,
    // changedAt is an absolute event sequence used to animate the stage.
    scene: scene && {
      locationId: scene.locationId,
      locationName: scene.locationName,
      visibleCharacters: scene.visibleCharacters,
      recipients: scene.recipients,
    },
    panels,
    pluginControls,
    statusBar,
    statusTruth,
    items,
    activities,
    expression,
    status,
    feedback,
    ...(activity && {
      activity: {
        title: activity.title,
        active: activity.active,
        phase: activity.phase,
        public: activity.public,
        private: activity.private,
      },
    }),
    actions: actions.map(a => a.label),
    history: history.filter(row => row.seq > after).map(({ seq: _seq, ...line }) => line),
    messages: messages?.filter(row => row.seq > after).map(({ seq: _seq, id: _id, ...line }) => line),
  }
  return JSON.parse(JSON.stringify(content)) as WorldJsonValue
}

export class EnvironmentSession {
  readonly title: string
  readonly origin: EnvironmentOrigin
  readonly #instance = randomUUID()
  readonly #branch: string
  readonly #generation: number
  readonly #source: Source
  readonly #start: CaseLegacyStart
  readonly #clock: ExperimentTime
  readonly #sim: LensSimulation
  readonly #stream: EnvironmentStream
  readonly #facts: EnvironmentFacts
  readonly #receipts = new InstanceReceipts()
  readonly #shutdown = new AbortController()
  #view: HostState
  #revision = 0
  #nextStepCount: number
  #state: EnvironmentStatus['state'] = 'ready'
  #drained = true
  #queued: Queued | undefined
  #round: EnvironmentRound | undefined
  #advanceRequestId: string | undefined
  #execution: Promise<void> | undefined
  #saving: { task: Promise<unknown>; failures: CleanupStage[] } | undefined
  #closing: Promise<EnvironmentStop> | undefined
  #diagnostics: EnvironmentDiagnostic[] = []

  private constructor(
    source: Source,
    sim: LensSimulation,
    view: HostState,
    clock: ExperimentTime,
    start: CaseLegacyStart,
    restored?: PreparedRestore,
    branch?: Branch,
  ) {
    this.#source = source
    this.origin = source.origin
    this.title = source.params.title ?? restored?.value.title ?? view.world.title
    this.#branch = branch?.route ?? 'main'
    this.#generation = branch?.generation ?? 1
    this.#sim = sim
    this.#view = view
    this.#clock = clock
    this.#start = start
    this.#nextStepCount = restored?.value.nextStepCount ?? 0
    const baseline = new Map<string, WorldJsonValue | undefined>()
    if (restored) {
      // A restored actor starts with an empty delivery stream. Do not reconstruct
      // every actor's observation history just to discover the roster.
      for (const { characterId } of source.publication.catalog.pack.content.characters)
        baseline.set(characterId, undefined)
    } else {
      for (const [id, lines] of Object.entries(sim.perceived())) baseline.set(id, lines.length ? lines : undefined)
    }
    for (const id of Object.keys(source.params.protocols?.characters ?? {}))
      if (!baseline.has(id))
        throw new EnvironmentFault(
          'selection',
          'UNKNOWN_ACTOR',
          '/params/protocols/characters',
          '连接协议指定了不存在的角色。',
        )
    baseline.set(sim.playerId, display(view))
    this.#stream = new EnvironmentStream(this.#instance, baseline)
    this.#facts = new EnvironmentFacts(sim, this.#stream, restored?.value.activeActivities)
  }

  static async open(source: Source, onCleanupFailure: (stage: string, error: unknown) => void, branch?: Branch) {
    const { publication, params, signal } = source
    const { start: requested, determinism, mind } = params
    const protocols = normalizeProtocols(params.protocols)
    signal.throwIfAborted()
    const prepared =
      'snapshot' in requested
        ? (branch?.store ?? source.snapshots).prepareRestore(
            requested.snapshot,
            publication.pack,
            publication.engine,
            determinism,
            mind,
            protocols,
          )
        : undefined
    let session: EnvironmentSession | undefined
    let sim: LensSimulation | undefined
    let openingFailure: { cause: unknown } | undefined
    try {
      const start = prepared?.value.start ?? requested
      if ('snapshot' in start) throw unavailable('快照缺少初始开局。')
      const clock = new ExperimentTime(
        determinism,
        event => {
          if (session && event.kind === 'clock')
            session.#stream.count('virtualMs', event.virtualMs - clock.cursor().virtualMs)
        },
        prepared?.value.cursor,
      )
      const current = () => session && session.#round
      const active = async () => {
        const round = current()
        if (!round) throw unavailable('当前没有活动回合。')
        const blocked = round.gate.beforeDispatch()
        if (blocked) await blocked
        return round
      }
      sim = await LensSimulation.open(publication.path, start, undefined, {
        tailBackup: false,
        recordScriptedInputs: false,
        tempDirectoryPrefix: 'perspectra-env-',
        modes: new Map(Object.entries(protocols.characters ?? {})),
        defaultProtocol: protocols.default,
        ...(prepared && { restore: prepared.restore }),
        experiment: {
          now: clock.now,
          random: key => clock.random(key),
          wakeAt: t => clock.wakeAt(t),
          activeNow: () => current()?.gate.activeNow() ?? performance.now(),
          habitMoves: mind === 'move-habits',
          ...(prepared && { resume: prepared.value.queue }),
          pluginFailure: () => {
            const round = current()
            if (round) round.pluginFailure = true
          },
        },
        timeout: (ms, lifetime) => current()?.gate.timeout(ms, lifetime) ?? AbortSignal.timeout(ms),
        onCycleOpened: () => {
          if (session) session.#stream.count('cycles')
        },
        onFormatFailure: event => current()?.formatFailure(event),
        dispatch: async input => (await active()).dispatch(input),
        ...(mind && {
          reflection: async (actorId, call, signal, asOfWorldSeq, locations, context) =>
            (await active()).reflect({ actorId, call, signal, asOfWorldSeq, locations, mode: mind, context }),
        }),
      })
      signal.throwIfAborted()
      session = new EnvironmentSession(source, sim, await sim.state(), clock, start, prepared, branch)
      if (prepared) {
        prepared.verify(sim, session.#facts.head, session.#menuDigest())
        if (!same(clock.cursor(), prepared.value.cursor))
          throw new EnvironmentFault('checkpoint', 'RESTORE_DIVERGED', '/params/start', '恢复改变了时钟或抽样位置。')
      }
      signal.throwIfAborted()
    } catch (cause) {
      openingFailure = { cause }
    }

    // Until open returns, the caller has no instance to stop. Report each failed
    // cleanup independently of the request's initialization or cancellation error.
    const cleanupErrors: unknown[] = []
    function report(stage: string, error: unknown) {
      cleanupErrors.push(error)
      onCleanupFailure(stage, error)
    }
    try {
      prepared?.release()
    } catch (error) {
      report('snapshot-reader', error)
    }
    if (session && !openingFailure && !cleanupErrors.length) return session
    try {
      if (session) session.#facts.close()
    } catch (error) {
      report('reader', error)
    }
    try {
      await sim?.close()
    } catch (error) {
      report('host-plugins-copy', error)
    }
    if (cleanupErrors.length) {
      const fault = new EnvironmentFault('session', 'CLEANUP_FAILED', '', '初始化的实例未能完整清理。')
      fault.cause = new AggregateError(cleanupErrors, fault.message, openingFailure)
      throw fault
    }
    throw openingFailure?.cause
  }

  #menuDigest() {
    return playerMenuDigest(environmentOptions(this.#view, this.#facts.opened))
  }
  status(): EnvironmentStatus {
    const { headSeq, headHash } = this.#facts.head
    const { lastEntry, lastFrame, sealedThrough, releasedThrough } = this.#stream
    const gate = this.#round?.gate
    const state = this.#state
    const queued = !!this.#queued || !!gate?.queued
    const frozen = state === 'needs-input' || state === 'frozen'
    const drained = this.#drained
    const available = !this.#shutdown.signal.aborted && state !== 'failed' && !this.#saving && !this.#advanceRequestId
    const idle = available && drained && !queued
    return {
      handle: {
        instance: this.#instance,
        branch: this.#branch,
        generation: this.#generation,
        revision: this.#revision,
        headSeq,
        headHash,
      },
      state,
      frozen,
      drained,
      queued,
      pending: structuredClone(gate?.pending ?? []),
      playerId: this.#sim.playerId,
      nextStops: state === 'failed' || this.#shutdown.signal.aborted ? [] : ['frame', 'decision', 'round'],
      virtualMs: this.#clock.cursor().virtualMs,
      lastEntry,
      lastFrame,
      sealedThrough,
      releasedThrough,
      ...(idle && { nextStepId: 's' + (this.#nextStepCount + 1) }),
      canSubmitPlayer: idle,
      canAdvance: available && (!!this.#queued || (frozen && !gate?.needsInput)),
      canSnapshot: idle,
      canFork: idle,
    }
  }

  #reserve(expected: EnvironmentHandle): undefined {
    if (this.#shutdown.signal.aborted) throw unavailable('该实例正在关闭。')
    if (this.#saving || this.#advanceRequestId)
      throw new EnvironmentFault('session', 'BUSY', '/params/expected', '当前实例仍在执行写操作。', { retryable: true })
    if (!same(expected, this.status().handle))
      throw new EnvironmentFault('session', 'STALE_SESSION', '/params/expected', '实例版本已变化，请刷新后重试。')
    if (this.#state === 'failed') throw unavailable('执行已中断，请读取已核对的前缀并关闭实例。')
    if (!Number.isSafeInteger(this.#revision + 1))
      throw new EnvironmentFault('session', 'SEQUENCE_EXHAUSTED', '', '无法安全递增实例版本。')
    this.#revision++
  }

  async request(request: EnvironmentRequest, register: Register): Promise<unknown> {
    if (request.method === 'freeze') {
      const { instance, generation, advanceRequestId } = request.params.target
      const gate = this.#round?.gate
      const applied =
        !!gate &&
        !this.#shutdown.signal.aborted &&
        instance === this.#instance &&
        generation === this.#generation &&
        advanceRequestId === this.#advanceRequestId &&
        (this.#state === 'running' || this.#state === 'freezing')
      if (applied) gate.freeze()
      return { status: this.status(), applied }
    }
    if ('handle' in request.params) {
      const { instance, generation, branch } = request.params.handle
      if (instance !== this.#instance || generation !== this.#generation || branch !== this.#branch)
        throw new EnvironmentFault('session', 'STALE_SESSION', '/params/handle', '实例或分支不匹配。')
      if (this.#shutdown.signal.aborted) throw unavailable('该实例正在关闭。')
    }
    switch (request.method) {
      case 'read':
        return { status: this.status() }
      case 'observe':
        return this.#stream.observe(request.params.perspective, request.params)
      case 'result':
        return this.#stream.result(request.params)
      case 'diff':
        return this.#facts.diff(request.params)
      case 'options': {
        if (request.params.actorId !== this.#sim.playerId || !this.status().canSubmitPlayer)
          throw unavailable('只可在回合之间读取玩家菜单。')
        const { supportedInputs, ...menu } = environmentOptions(this.#view, this.#facts.opened)
        return structuredClone({
          ...menu,
          supportedInputs: kinds.filter(kind => supportedInputs[kind]),
        } satisfies EnvironmentResult<'options'>)
      }
      case 'tools': {
        if (!this.#round || !this.status().frozen)
          throw new EnvironmentFault('session', 'NO_WINDOW', '/params/pointRef', '当前没有待答窗口。')
        return this.#round.tools(request.params.actorId, request.params.pointRef)
      }
      case 'submit':
      case 'advance':
      case 'ack':
      case 'snapshot.save':
      case 'fork':
        return this.#receipts.run<EnvironmentResult<typeof request.method>>(
          request,
          expected => this.#reserve(expected),
          () => {
            switch (request.method) {
              case 'submit':
                return this.#submit(request.params.proposal)
              case 'advance':
                return this.#advance(request.params, request.requestId)
              case 'ack': {
                if (!this.status().canSnapshot) throw unavailable('请在回合封闭后确认释放。')
                const releasedThrough = this.#stream.ack(request.params.throughEntry)
                return { status: this.status(), releasedThrough }
              }
              case 'snapshot.save':
              case 'fork':
                return this.#checkpoint(request, register)
            }
          },
        )
      default:
        throw unavailable('此操作由环境服务处理。')
    }
  }

  #submit(proposal: EnvironmentProposal): EnvironmentResult<'submit'> {
    if (proposal.kind === 'player') {
      const status = this.status()
      if (!status.canSubmitPlayer) throw unavailable('当前不能提交新的玩家输入。')
      if (proposal.id !== status.nextStepId)
        throw new EnvironmentFault('session', 'STALE_STEP', '/params/proposal/id', '请使用服务返回的下一输入编号。')
      const input = resolveEnvironmentInput(proposal.input, this.#view, this.#facts.opened)
      this.#queued = { ref: { branch: this.#branch, stepId: proposal.id }, input }
      this.#nextStepCount++
      this.#state = 'ready'
    } else {
      if (!this.#round || !this.status().frozen)
        throw new EnvironmentFault('session', 'NO_WINDOW', '/params/proposal/pending', '没有待答的角色决策。')
      const { gate } = this.#round
      gate.respond(proposal.pending, proposal.reply)
      this.#state = gate.needsInput ? 'needs-input' : 'frozen'
    }
    return { status: this.status(), queued: true }
  }

  async #advance(
    { to, includePrepared }: EnvironmentParams<'advance'>,
    requestId: string,
  ): Promise<EnvironmentAdvance> {
    const queued = this.#queued
    if (!this.#round && !queued) throw unavailable('请先提交玩家输入。')
    if (queued) {
      this.#diagnostics = []
      this.#round = new EnvironmentRound(queued.ref, this.#stream, this.#facts, paused => {
        this.#state = paused ? (this.#round?.gate.needsInput ? 'needs-input' : 'frozen') : 'freezing'
      })
      this.#queued = undefined
    }
    const round = this.#round!
    const { gate } = round
    const from = this.#stream.lastFrame
    const prior = this.#diagnostics.length
    this.#advanceRequestId = requestId
    this.#drained = false
    this.#state = 'running'
    let result
    try {
      const reply = gate.advance(to)
      if (queued)
        this.#execution = withTestBoundaries(gate, () => Promise.resolve().then(() => this.#run(round, queued.input)))
      result = await reply
    } finally {
      this.#advanceRequestId = undefined
    }
    const { stopped, exact, goalReached } = result
    if (stopped === 'budget' || stopped === 'conflict') throw unavailable('推进返回了不支持的停止原因。')
    const status = this.status()
    const diagnostics = result.diagnostics.map(({ layer, code, pointer, message, retryable }) => ({
      layer,
      code,
      pointer,
      message,
      retryable,
    }))
    return {
      status,
      stopped,
      exact,
      goalReached,
      committed: Array.from({ length: this.#stream.lastFrame - from }, (_, i) => from + i + 1),
      observed: round.observed.splice(0),
      diagnostics: [...this.#diagnostics.slice(prior), ...diagnostics],
      ...(includePrepared &&
        stopped === 'needs-input' && { prepared: status.pending.map(p => round.tools(p.at.actorId, p.pointRef)) }),
    }
  }

  async #run(round: EnvironmentRound, input: LensStep) {
    const { gate, ref } = round
    const host = this.#sim.previewRuntime
    const start = this.#facts.head.headSeq
    const experiment = host.experiment!
    let stopped: 'drained' | 'no-frame' | 'ended' | 'failed' = 'failed'
    try {
      const previous = experiment.cycle()?.cycleId
      const blocked = gate.beforeDispatch()
      if (blocked) await blocked
      this.#stream.count('playerInputs')
      let refusedCycle: string | undefined
      // Use the same Host operations as Lens without constructing its full author
      // trace (full event log, all actor projections and model input history).
      try {
        switch (input.kind) {
          case 'say':
            await host.submit(input.text)
            break
          case 'action':
            await host.perform(input.action)
            break
          case 'wait':
            await host.perform(WAIT_ACTION)
            break
          case 'activity':
            await host.activityAction({ ...input.request, requestId: randomUUID() })
            break
        }
      } catch (error) {
        if (!(error instanceof ActionRefusal || error instanceof StatusOperationRefusal)) throw error
        // The Host marks the throwing player cycle failed. Verify its empty
        // prefix now, before drain can replace it with an unrelated idle cycle.
        gate.capture()
        if (this.#stream.lastFrame !== round.startFrame) throw error
        const rejected = experiment.cycle()
        if (rejected?.status === 'failed' && rejected.cycleId !== previous && !rejected.invalidOutputs)
          refusedCycle = rejected.cycleId
        const layer = error instanceof ActionRefusal ? error.layer : 'adjudication'
        const code = error instanceof ActionRefusal ? (error.code ?? 'ACTION_REFUSED') : 'STATUS_OPERATION_REFUSED'
        this.#diagnostics.push(
          new EnvironmentFault(layer, code, '', '本次玩家操作未获准。', {
            committedThroughSeq: this.#facts.head.headSeq,
          }).diagnostic,
        )
      }
      await experiment.drain()
      gate.capture()
      if (gate.error) throw gate.error
      round.drain()
      const cycle = experiment.cycle()
      if (round.pluginFailure) throw new EnvironmentFault('plugin', 'HOST_PLUGIN_FAULT', '', '本回合插件执行失败。')
      if (
        cycle &&
        cycle.cycleId !== previous &&
        cycle.status !== 'completed' &&
        cycle.status !== 'budget_exhausted' &&
        !(cycle.status === 'failed' && cycle.cycleId === refusedCycle && this.#stream.lastFrame === round.startFrame) &&
        !cycle.invalidOutputs?.every(actor => round.invalidOutputs.has(actor))
      )
        throw new EnvironmentFault(
          'trace',
          cycle.status === 'interrupted' ? 'HOST_CYCLE_INTERRUPTED' : 'HOST_CYCLE_FAILED',
          '',
          '本回合未能完整结算。',
        )
      const view = await this.#sim.state()
      const wait = gate.afterSubmit()
      if (wait) await wait
      const content = display(view, start)
      const deliveries = same(content, display(this.#view, start))
        ? []
        : [{ actorId: this.#sim.playerId, source: 'player-ui' as const, content }]
      this.#view = view
      this.#stream.append({ kind: 'round.sealed', step: ref, headSeq: this.#facts.head.headSeq }, deliveries)
      this.#facts.sealed()
      round.observed.push({ unit: 'round' })
      this.#drained = true
      this.#state = 'settled'
      stopped = this.#stream.lastFrame > round.startFrame || gate.goal.unit === 'decision' ? 'drained' : 'no-frame'
    } catch (error) {
      const cancelled = this.#shutdown.signal.aborted
      let problem = cancelled ? (gate.error ?? error) : error
      try {
        gate.capture()
        round.drain(true)
      } catch (verification) {
        problem = verification
      }
      const committedThroughSeq = this.#facts.head.headSeq
      const diagnostic = failure(problem, committedThroughSeq, round.pluginFailure)
      this.#diagnostics.push(diagnostic)
      this.#stream.append({
        kind: 'round.interrupted',
        step: ref,
        committedThroughSeq,
        reason: diagnostic.code,
        missing: [...gate.pending.map(p => p.pointRef), 'round.sealed'],
      })
      this.#state = 'failed'
      stopped = cancelled ? 'ended' : 'failed'
    } finally {
      this.#round = undefined
      this.#execution = undefined
      gate.finish(stopped)
    }
  }

  #save(store: EnvironmentSnapshotStore, id: string, requestId: string, failures: CleanupStage[], title?: string) {
    const { params, publication } = this.#source
    const queue = this.#sim.previewRuntime.experiment?.queue()
    if (!queue) throw unavailable('无法取得调度状态。')
    return store.save(
      id,
      this.#sim,
      publication.engine,
      {
        ...(title !== undefined && { title }),
        pack: publication.pack,
        determinism: params.determinism,
        ...(params.mind && { mind: params.mind }),
        protocols: normalizeProtocols(params.protocols),
        sourceProjectId: this.origin.projectId,
        sourceCreateSeq: this.origin.createSeq,
        sourceRequestId: requestId,
        cursor: this.#clock.cursor(),
        start: this.#start,
        queue,
        head: this.#facts.head,
        nextStepCount: this.#nextStepCount,
        activeActivities: this.#facts.origins(),
        playerMenuDigest: this.#menuDigest(),
      },
      error => failures.push({ stage: 'snapshot-directory', ok: false, error: error.diagnostic }),
    )
  }

  async #fork(route: string, requestId: string, register: Register, failures: CleanupStage[]) {
    const { publication, params } = this.#source
    const signal = this.#shutdown.signal
    let child: EnvironmentSession | undefined
    try {
      const root = mkdtempSync(join(tmpdir(), 'perspectra-env-fork-'))
      try {
        const store = new EnvironmentSnapshotStore(publication.root, root)
        const snapshot = await this.#save(store, 'fork', requestId, failures)
        signal.throwIfAborted()
        await publication.withPlugins(async () => {
          child = await EnvironmentSession.open(
            {
              ...this.#source,
              signal,
              origin: { ...this.origin, requestId },
              params: { ...params, start: { snapshot }, title: route },
            },
            (stage, error) =>
              failures.push({
                stage: 'fork-child:' + stage,
                ok: false,
                error: failure(error, this.#facts.head.headSeq),
              }),
            { store, route, generation: this.#generation + 1 },
          )
        })
      } finally {
        removeSnapshotTemp(root, error =>
          failures.push({ stage: 'fork-directory', ok: false, error: error.diagnostic }),
        )
      }
      signal.throwIfAborted()
      publication.verifyLivePlugins()
      register(child!)
      this.#stream.count('branches')
      return child!.status()
    } catch (error) {
      if (child) {
        const failed = await child.stopUnregistered()
        for (const entry of failed) failures.push({ ...entry, stage: 'fork-child:' + entry.stage })
        if (failed.length && !signal.aborted)
          throw new EnvironmentFault('session', 'CLEANUP_FAILED', '', '未登记的派生实例未能完整清理。')
      }
      if (signal.aborted) throw unavailable('派生期间实例已停止。')
      throw error
    }
  }

  async #checkpoint(request: EnvironmentRequest<'fork' | 'snapshot.save'>, register: Register) {
    if (!this.status().canSnapshot) throw unavailable('请在回合之间保存快照或派生。')
    const { requestId } = request
    const failures: CleanupStage[] = []
    let saved: EnvironmentStatus | EnvironmentSnapshotRef
    try {
      const task =
        request.method === 'fork'
          ? this.#fork(request.params.route, requestId, register, failures)
          : this.#save(this.#source.snapshots, request.params.id, requestId, failures, request.params.title)
      this.#saving = { task, failures }
      saved = await task
    } finally {
      this.#saving = undefined
    }
    return 'handle' in saved
      ? ({ sourceStatus: this.status(), status: saved } satisfies EnvironmentResult<'fork'>)
      : ({ status: this.status(), snapshot: saved } satisfies EnvironmentResult<'snapshot.save'>)
  }

  stop(): Promise<EnvironmentStop> {
    return (this.#closing ??= this.#close())
  }
  async stopUnregistered(): Promise<CleanupStage[]> {
    try {
      const { cleanup } = await this.stop()
      return cleanup.filter(stage => !stage.ok)
    } catch (error) {
      return [{ stage: 'stop', ok: false, error: failure(error, this.#facts.head.headSeq) }]
    }
  }
  async #close(): Promise<EnvironmentStop> {
    const before = this.status()
    this.#shutdown.abort()
    this.#receipts.close()
    this.#round?.gate.cancel()
    const cleanup: CleanupStage[] = []
    const stage = async (stage: string, task: () => void | Promise<void>) => {
      try {
        await task()
        cleanup.push({ stage, ok: true })
      } catch (error) {
        cleanup.push({ stage, ok: false, error: failure(error, this.#facts.head.headSeq) })
      }
    }
    if (this.#execution) await stage('execution', () => this.#execution)
    if (this.#saving) {
      // The request owns its cancellation or save error. Only actual cleanup
      // failures belong to the concurrent stop receipt.
      const { task, failures } = this.#saving
      await Promise.allSettled([task])
      cleanup.push(...failures)
    }
    if (this.#queued) {
      this.#stream.append({
        kind: 'round.interrupted',
        step: this.#queued.ref,
        committedThroughSeq: this.#facts.head.headSeq,
        reason: 'TERMINATED',
        missing: ['player.input', 'round.sealed'],
      })
      this.#queued = undefined
      this.#drained = false
    }
    await stage('reader', () => this.#facts.close())
    await stage('host-plugins-copy', () => this.#sim.close())
    this.#state = 'terminated'
    return {
      before,
      status: this.status(),
      committedThroughSeq: this.#facts.head.headSeq,
      complete: this.#drained,
      cleanup,
      diagnostics: this.#diagnostics,
    }
  }
}
