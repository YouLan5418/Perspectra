import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WorldStore } from '@perspectra/core/store'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { expect, it, onTestFinished, vi } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { WorldEventRuntime } from '../../apps/host/src/runtime/world-events.ts'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type {
  EnvironmentCreate,
  EnvironmentEntry,
  EnvironmentInput,
  EnvironmentMethod,
  EnvironmentParams,
  EnvironmentReply,
  EnvironmentResult,
  EnvironmentStatus,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { EnvironmentService } from '../../apps/host/src/simulation/environment/service.ts'
import { EnvironmentStream } from '../../apps/host/src/simulation/environment/stream.ts'
import { registerDueEffect } from '../../packages/core/src/application/world-round-execution.ts'
import { acceptanceProject, boardProject, registerBoard, restrictStudy } from '../fixtures/environment-acceptance.ts'

const actorId = 'character:cheng'
const destination = 'location:library'
const search = { kind: 'operation', interact: 'investigation:search', select: { version: 1 } } as const
const record: EnvironmentReply = { mode: 'structured', protocol: 'native_multi', calls: [search] }
const timeout = 60_000

function project(name?: string) {
  const fixture = acceptanceProject(name)
  onTestFinished(fixture.close)
  return fixture.projectDir
}

async function open(projectDir: string, options: Pick<EnvironmentCreate, 'mind' | 'protocols'> = {}) {
  const service = await EnvironmentService.open({ projectDir, home: dirname(projectDir) })
  onTestFinished(() => service.close())
  let counter = 0
  let projectId: string | undefined
  async function request<M extends EnvironmentMethod>(method: M, params: EnvironmentParams<M>) {
    const requestId = 'accept-' + ++counter
    const response = await service.request(JSON.stringify({ requestId, projectId, method, params }))
    expect(response.requestId).toBe(requestId)
    expect(response.method).toBe(method)
    return response
  }
  async function call<M extends EnvironmentMethod>(
    method: M,
    params: EnvironmentParams<M>,
  ): Promise<EnvironmentResult<M>> {
    const response = await request(method, params)
    if (!response.ok) throw new Error(method + ' ' + JSON.stringify(response.error))
    return response.result as EnvironmentResult<M>
  }
  const description = await call('describe', {})
  projectId = description.projectId
  const created = await call('create', {
    createSeq: description.nextCreateSeq,
    pack: description.pack,
    start: {},
    determinism: {
      profile: 'recorded',
      generator: 'splitmix64/v1',
      seed: '0000000000000042',
      clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
    },
    ...options,
  })

  function branch(initial: EnvironmentStatus) {
    let state = initial
    function proposal(input: EnvironmentInput) {
      expect(state.canSubmitPlayer).toBe(true)
      return { expected: state.handle, proposal: { kind: 'player' as const, id: state.nextStepId!, input } }
    }
    async function submit(input: EnvironmentInput) {
      state = (await call('submit', proposal(input))).status
    }
    async function advance(unit: 'frame' | 'round' = 'round') {
      const result = await call('advance', { expected: state.handle, to: { unit } })
      state = result.status
      return result
    }
    async function answer(reply: EnvironmentReply, pending = state.pending[0]!) {
      state = (await call('submit', { expected: state.handle, proposal: { kind: 'stub', pending, reply } })).status
    }
    async function finish() {
      for (let i = 0; i < 12; i++) {
        const result = await advance()
        if (result.stopped !== 'needs-input') return result
        for (const pending of state.pending) {
          expect(pending.at.attempt).toBe(1)
          const {
            policyInput: { protocol },
          } = await call('tools', {
            handle: state.handle,
            actorId: pending.at.actorId,
            pointRef: pending.pointRef,
          })
          await answer({ mode: 'structured', protocol, abstain: true }, pending)
        }
      }
      throw new Error('Unexpected repeated role requests')
    }
    async function play(input: EnvironmentInput) {
      await submit(input)
      const result = await finish()
      expect(result, JSON.stringify(result.diagnostics)).toMatchObject({
        goalReached: true,
        stopped: 'drained',
        status: { drained: true, state: 'settled', canSubmitPlayer: true },
      })
    }
    const menu = () => call('options', { handle: state.handle, actorId: state.playerId })
    async function offered(label: string) {
      const candidates = (await menu()).candidates.filter(c => c.label === label)
      expect(candidates, label).toHaveLength(1)
      return candidates[0]!.selector
    }
    return {
      get state() {
        return state
      },
      submit,
      advance,
      answer,
      finish,
      play,
      menu,
      offered,
      async reject(input: EnvironmentInput) {
        const response = await request('submit', proposal(input))
        expect(response).toMatchObject({ ok: false, error: { layer: 'selection', code: 'NO_CANDIDATE' } })
        const { status } = await call('read', { handle: state.handle })
        expect(status).toMatchObject({
          nextStepId: state.nextStepId,
          lastEntry: state.lastEntry,
          queued: false,
          handle: { headSeq: state.handle.headSeq, headHash: state.handle.headHash },
        })
        state = status
      },
      async prompt() {
        expect(await advance()).toMatchObject({ stopped: 'needs-input', goalReached: false })
        expect(state.pending).toMatchObject([{ at: { actorId, attempt: 1 } }])
        return state.pending[0]!
      },
      async fork(route: string) {
        const { status, sourceStatus } = await call('fork', { expected: state.handle, route })
        state = sourceStatus
        return branch(status)
      },
      result: () => call('result', { handle: state.handle, limit: 500 }),
      tools: (pointRef: string) => call('tools', { handle: state.handle, actorId, pointRef }),
      observe: (perspective = state.playerId) =>
        call('observe', { handle: state.handle, perspective, after: 0, limit: 500 }),
      diff: (afterFrame = 0, throughFrame = state.lastFrame) =>
        call('diff', { handle: state.handle, afterFrame, throughFrame, limit: 500 }),
      stop() {
        const { instance, generation } = state.handle
        return call('stop', { target: { instance, generation } })
      },
    }
  }
  return branch(created.status)
}

function preparedId(entries: readonly EnvironmentEntry[], pointRef: string) {
  const prepared = entries.find(e => e.kind === 'decision.prepared' && e.pointRef === pointRef)
  if (prepared?.kind !== 'decision.prepared') throw new Error('Missing decision for the submitted window')
  return prepared.decisionId
}

function settlements(entries: readonly EnvironmentEntry[], pointRef: string) {
  const decisionId = preparedId(entries, pointRef)
  return entries.filter(e => e.kind === 'decision.settled' && e.decisionId === decisionId)
}

function frames(entries: readonly EnvironmentEntry[]) {
  return entries.filter(e => e.kind === 'frame.committed')
}

function verified({ frame, transactionId }: { frame: number; transactionId: string }, opIndex: number) {
  return { frame, transactionId, opIndex, source: 'external', attribution: 'verified' }
}

// Capture the real Host only for fixture setup that the player API cannot perform.
async function mounted(root: string, options?: Pick<EnvironmentCreate, 'mind'>) {
  const spy = vi.spyOn(WorldHostRuntime, 'create')
  try {
    const game = await open(root, options)
    expect(spy).toHaveBeenCalledTimes(1)
    const host: WorldHostRuntime = await spy.mock.results[0]!.value
    return { game, host }
  } finally {
    spy.mockRestore()
  }
}

it.each(['activity', 'status'] as const)(
  'E08 seals a zero-transaction %s refusal and accepts the next turn',
  async kind => {
    const root = project(kind === 'activity' ? 'field-study' : 'prototype-g1')
    if (kind === 'activity')
      appendFileSync(
        join(root, 'scripts/activities/field-study.js'),
        `\nactivityScript.settle = () => ({status:'rejected', rejection:{code:'LEDGER_CLOSED', message:'勘查簿已满。'}})\n`,
      )
    else
      appendFileSync(
        join(root, 'scripts/status.js'),
        "\nstatusScript.resolve = () => ({ rejectReason: '不能拿走。' })\n",
      )
    const game = await open(root)
    if (kind === 'activity') await game.play(await game.offered('开始 灯下勘查'))
    const {
      handle: { headSeq, headHash },
      lastFrame,
      nextStepId,
    } = game.state
    await game.submit(await game.offered(kind === 'activity' ? '搜查房间' : '拿起保温杯'))
    const rejected = await game.finish()
    expect(rejected).toMatchObject({
      stopped: 'no-frame',
      goalReached: true,
      committed: [],
      status: { state: 'settled', canSubmitPlayer: true, drained: true, lastFrame, handle: { headSeq, headHash } },
      diagnostics: [
        {
          ...(kind === 'activity'
            ? { layer: 'settlement', code: 'LEDGER_CLOSED' }
            : { layer: 'adjudication', code: 'STATUS_OPERATION_REFUSED' }),
          committedThroughSeq: headSeq,
        },
      ],
    })
    expect(game.state.nextStepId).not.toBe(nextStepId)
    expect((await game.result()).entries.at(-1)).toMatchObject({
      kind: 'round.sealed',
      step: { stepId: nextStepId },
      headSeq,
    })
    await game.play({ say: '先停一下吧。' })
    expect(game.state.handle.headSeq).toBeGreaterThan(headSeq)
  },
  timeout,
)

it(
  'E08 fails a zero-transaction status plugin exception without treating it as a refusal',
  async () => {
    const root = project('prototype-g1')
    appendFileSync(join(root, 'scripts/status.js'), '\nstatusScript.resolve = () => { throw Error("取物插件出错") }\n')
    const game = await open(root)
    await game.submit(await game.offered('拿起保温杯'))
    expect(await game.finish()).toMatchObject({
      stopped: 'failed',
      committed: [],
      status: { state: 'failed', canSubmitPlayer: false },
      diagnostics: [{ layer: 'plugin', code: 'HOST_PLUGIN_FAULT' }],
    })
  },
  timeout,
)

it(
  'E08 never excuses a later failed cycle after a player refusal',
  async () => {
    const root = project('prototype-g1')
    appendFileSync(join(root, 'scripts/status.js'), "\nstatusScript.resolve = () => ({ rejectReason: '不能拿走。' })\n")
    const game = await open(root)
    await game.submit(await game.offered('拿起保温杯'))
    using cycles = vi.spyOn(WorldHostCore.prototype, 'experimentCycle')
    using drain = vi.spyOn(WorldHostCore.prototype, 'drainExperimentTimers').mockImplementationOnce(async () => {
      cycles.mockReturnValue({ cycleId: 'another-failed-cycle', status: 'failed' })
    })
    const failed = await game.finish()
    expect(drain).toHaveBeenCalledOnce()
    expect(failed).toMatchObject({ stopped: 'failed', committed: [], status: { canSubmitPlayer: false } })
    expect(failed.diagnostics).toContainEqual(expect.objectContaining({ code: 'HOST_CYCLE_FAILED' }))
  },
  timeout,
)

it(
  'E08 records a real exhausted search and accepts a different action in the same instance',
  async () => {
    const root = project()
    const path = join(root, 'worldpack.source.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.scripts.gameplay.config.energy = 1
    writeFileSync(path, JSON.stringify(manifest))
    const game = await open(root)
    for (const status of ['accepted', 'rejected']) {
      await game.submit({ say: '再看看那封信。' })
      const { pointRef } = await game.prompt()
      const before = game.state.lastFrame
      await game.answer(record)
      expect(await game.finish()).toMatchObject({ stopped: 'drained', status: { canSubmitPlayer: true } })
      const { entries } = await game.result()
      const frame = frames(entries)[before]!
      expect(settlements(entries, pointRef)).toMatchObject([{ ...verified(frame, 0), status }])
      expect(entries.at(-1)).toMatchObject({ kind: 'round.sealed', headSeq: game.state.handle.headSeq })
      const { events, changes } = await game.diff(before)
      if (status === 'rejected') {
        expect(changes).toEqual([])
        expect(events.find(e => e.eventType === 'action.resolved')).toMatchObject({
          detail: { value: { actorId, accepted: false, rejection: { code: 'INSUFFICIENT_ENERGY' } } },
        })
      } else {
        expect(changes.find(c => c.ref.key === 'energy')).toMatchObject({
          ref: { holderId: actorId },
          after: { value: 0 },
        })
      }
    }
    await game.submit({ say: '那去书房呢？' })
    const { pointRef } = await game.prompt()
    const before = game.state.lastFrame
    await game.answer({
      mode: 'structured',
      protocol: 'native_multi',
      calls: [{ kind: 'move', locationId: destination }],
    })
    expect(await game.finish()).toMatchObject({ stopped: 'drained' })
    const { entries } = await game.result()
    expect(settlements(entries, pointRef)).toMatchObject([
      { ...verified(frames(entries)[before]!, 0), status: 'accepted' },
    ])
    expect((await game.diff(before)).events.find(e => e.eventType === 'character.moved')).toMatchObject({
      detail: { value: { toLocationId: destination } },
    })
  },
  timeout,
)

it.each(['stop', 'resume'])(
  'E08 %s at the first committed operation of perform.before',
  async mode => {
    // Only opt into the existing experimental Host capability. Both writes and their
    // attribution go through the actual legacy envelope, scheduler and Core.
    const create = WorldHostRuntime.create
    const spy = vi
      .spyOn(WorldHostRuntime, 'create')
      .mockImplementationOnce(opts => create({ ...opts, beforeActionExpression: true }))
    const game = await open(project(), { protocols: { default: 'legacy_single' } }).finally(() => spy.mockRestore())
    await game.submit({ say: '要去书房吗？' })
    const { pointRef } = await game.prompt()
    const before = game.state.lastFrame
    await game.answer({
      mode: 'model',
      protocol: 'legacy_single',
      toolCalls: [
        {
          name: 'submit_actions',
          callId: 'depart',
          arguments: {
            decision: 'perform',
            actionType: 'move',
            parameters: { locationId: destination },
            before: { segments: [{ type: 'speech', text: '我先去看看。' }] },
          },
        },
      ],
    })
    expect(await game.advance('frame')).toMatchObject({
      stopped: 'boundary',
      exact: true,
      committed: [before + 1],
      status: { drained: false, canSubmitPlayer: false, canFork: false, sealedThrough: 0 },
    })
    const partial = await game.result()
    const first = frames(partial.entries).at(-1)!
    const { events } = await game.diff(before)
    expect(events.find(e => e.eventType === 'character.speak')).toMatchObject({
      detail: { value: { characterId: actorId } },
    })
    expect(events.some(e => e.eventType === 'character.moved')).toBe(false)
    expect(events.at(-1)).toMatchObject({ seq: first.headSeq, eventHash: first.headHash })
    if (mode === 'stop') {
      const decisionId = preparedId(partial.entries, pointRef)
      using append = vi.spyOn(EnvironmentStream.prototype, 'append')
      expect(await game.stop()).toMatchObject({
        complete: false,
        committedThroughSeq: first.headSeq,
        status: { lastFrame: first.frame, handle: { headSeq: first.headSeq, headHash: first.headHash } },
      })
      const records = append.mock.calls.map(([row]) => row)
      expect(records.filter(row => row.kind === 'frame.committed')).toEqual([])
      const rows = records.filter(row => row.kind === 'decision.settled' && row.decisionId === decisionId)
      expect.soft(rows).toMatchObject([{ ...verified(first, 0), decisionId, callId: 'depart', status: 'accepted' }])
      expect(rows[0]).not.toHaveProperty('reason')
      return
    }
    expect(await game.finish()).toMatchObject({ stopped: 'drained', status: { lastFrame: before + 2 } })
    const { entries } = await game.result()
    expect(entries.slice(0, partial.entries.length)).toEqual(partial.entries)
    const second = frames(entries).at(-1)!
    expect(second.transactionId).not.toBe(first.transactionId)
    expect(settlements(entries, pointRef)).toMatchObject([
      { ...verified(first, 0), status: 'accepted', callId: 'depart' },
      { ...verified(second, 1), status: 'accepted', callId: 'depart' },
    ])
    expect((await game.diff(first.frame)).events.find(e => e.eventType === 'character.moved')).toMatchObject({
      detail: { value: { toLocationId: destination } },
    })
  },
  timeout,
)

it(
  'E08 keeps a verified search when projecting the first native operation fails',
  async () => {
    const game = await open(project())
    await game.submit({ say: '看看那封信。' })
    const { pointRef } = await game.prompt()
    const before = game.state.lastFrame
    const failure = new Error('FAULT_IN_PLAYER_FEED')
    const commitRound = WorldStore.prototype.commitRound
    const publish = WorldHostCore.prototype.publishPlayerFeed
    const transactions: string[] = []
    let hits = 0
    using commit = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(async function (
      this: WorldStore,
      ...args
    ) {
      const result = await commitRound.apply(this, args)
      const [request] = args
      if (request.authority?.actorId === actorId) transactions.push(request.transactionId)
      return result
    })
    using projection = vi.spyOn(WorldHostCore.prototype, 'publishPlayerFeed').mockImplementation(function (
      this: WorldHostCore,
    ) {
      if (transactions.length === 1 && hits === 0) {
        hits++
        throw failure
      }
      publish.call(this)
    })
    await game.answer({
      mode: 'structured',
      protocol: 'native_multi',
      calls: [
        search,
        {
          kind: 'tool',
          name: 'express',
          arguments: { segments: [{ type: 'speech', text: '不应送达' }], endTurn: true },
        },
      ],
    })
    const stopped = await game.advance()
    expect(commit).toHaveBeenCalled()
    expect(projection).toHaveBeenCalled()
    expect(hits).toBe(1)
    expect(stopped).toMatchObject({ stopped: 'failed', status: { state: 'failed', canSubmitPlayer: false } })
    const { entries } = await game.result()
    expect(entries.some(row => row.kind === 'round.sealed')).toBe(false)
    const added = frames(entries).slice(before)
    expect(added).toHaveLength(1)
    expect(transactions).toEqual([added[0]!.transactionId])
    const { events } = await game.diff(before)
    expect(events.filter(e => e.eventType === 'action.resolved')).toMatchObject([
      { detail: { value: { actorId, actionType: 'interact', accepted: true } } },
    ])
    expect(events.some(e => e.eventType === 'character.speak')).toBe(false)
    for (const perspective of [actorId, game.state.playerId])
      expect(JSON.stringify((await game.observe(perspective)).deliveries)).not.toContain(failure.message)
    const rows = settlements(entries, pointRef)
    expect(rows).toMatchObject([{ ...verified(added[0]!, 0), status: 'accepted' }])
    expect(rows[0]).not.toHaveProperty('reason')
  },
  timeout,
)

it(
  'E08 leaves the settleDueEffects tick unassigned when the next operation retires a habit',
  async () => {
    const root = project()
    await editorCommand(root, {
      operation: 'reflection-save',
      base: null,
      config: { triggers: [{ kind: 'conversation', actors: [actorId], minimumObservations: 2 }], maxCallsPerCycle: 1 },
    })
    const { game, host } = await mounted(root, { mind: 'move-habits' })
    await game.play({ say: '第一条消息。' })
    await game.submit({ say: '第二条消息。' })
    await game.prompt()
    await game.answer({ mode: 'structured', protocol: 'native_multi', abstain: true })
    expect((await game.prompt()).at.purpose).toBe('reflection')
    await game.answer({
      mode: 'structured',
      protocol: 'reflection',
      habit: {
        evidenceContains: '第二条消息',
        habitId: 'patrol',
        version: 1,
        summary: '去书房看看。',
        destination,
        trigger: { period: 24, from: 0, until: 24 },
      },
    })
    expect(await game.finish()).toMatchObject({ stopped: 'drained' })
    await game.submit({ say: '先留在这里吧。' })
    const { pointRef } = await game.prompt()
    expect((await game.tools(pointRef)).policyInput.tools.map(t => t.name)).toContain('retire_habit')
    const before = game.state.lastFrame
    const store = new WorldStore(join(host.dataDirectory, 'world.sqlite'))
    try {
      registerDueEffect({ store, address: host.address }, { dueAt: 0, resolve: () => [] })
    } finally {
      store.close()
    }
    await game.answer({
      mode: 'model',
      protocol: 'native_multi',
      toolCalls: [{ callId: 'retire', name: 'retire_habit', arguments: { habitId: 'patrol', expectedVersion: 1 } }],
    })
    expect(await game.finish()).toMatchObject({ stopped: 'drained', status: { lastFrame: before + 2 } })
    const { entries } = await game.result()
    const [clock, retirement] = frames(entries).slice(before)
    expect((await game.diff(before, clock!.frame)).events.map(e => e.eventType)).toEqual(['world.tick-advanced'])
    expect((await game.diff(clock!.frame)).events).toMatchObject([
      { eventType: 'character.mind-policy', detail: { value: { op: 'retire_habit', actorId, habitId: 'patrol' } } },
      { eventType: 'world.tick-advanced' },
    ])
    expect(entries.some(e => e.kind === 'decision.settled' && e.transactionId === clock!.transactionId)).toBe(false)
    expect(settlements(entries, pointRef)).toMatchObject([
      { ...verified(retirement!, 0), status: 'accepted', callId: 'retire' },
    ])
  },
  timeout,
)

it(
  'E08 retains the exact committed prefix on a subsequent status plugin failure and stop',
  async () => {
    const root = project('prototype-g1')
    appendFileSync(join(root, 'scripts/status.js'), '\nstatusScript.onRoundEnd = () => { throw Error("钟楼坏了") }\n')
    const game = await open(root)
    const start = game.state.handle
    await game.submit({ say: '钟声呢？' })
    const failed = await game.finish()
    expect(failed).toMatchObject({
      stopped: 'failed',
      goalReached: false,
      status: { state: 'failed', canAdvance: false, canSubmitPlayer: false, canSnapshot: false, sealedThrough: 0 },
    })
    const { entries } = await game.result()
    const { events } = await game.diff()
    const { headSeq, headHash } = game.state.handle
    expect(headSeq).toBeGreaterThan(start.headSeq)
    expect(frames(entries)).toMatchObject([{ baseHeadSeq: start.headSeq, headSeq, headHash }])
    expect(events.filter(e => e.eventType === 'character.speak')).toMatchObject([
      { detail: { value: { characterId: game.state.playerId } } },
    ])
    expect(events.at(-1)).toMatchObject({ eventType: 'world.tick-advanced', seq: headSeq, eventHash: headHash })
    expect(entries.at(-1)).toMatchObject({ kind: 'round.interrupted', committedThroughSeq: headSeq })
    expect(failed.diagnostics).toContainEqual(
      expect.objectContaining({ layer: 'plugin', code: 'HOST_PLUGIN_FAULT', committedThroughSeq: headSeq }),
    )
    const stop = await game.stop()
    expect(stop).toMatchObject({ before: { state: 'failed' }, complete: false, committedThroughSeq: headSeq })
    expect(stop.diagnostics).toEqual(failed.diagnostics)
  },
  timeout,
)

it(
  'E14 enforces speech, waiting and both forms of activity retry from live menus',
  async () => {
    const root = project()
    restrictStudy(root)
    const game = await open(root)
    await game.play(await game.offered('开始 灯下勘查'))
    const paused = await game.menu()
    expect(paused).toMatchObject({ canWait: false, expression: { speech: 'none', speechChoices: [] } })
    expect(paused.supportedInputs).not.toContain('say')
    expect(paused.supportedInputs).not.toContain('wait')
    expect(paused.supportedInputs).toContain('activity')
    await game.reject({ wait: true })
    await game.reject({ say: '请继续。' })
    const next = await game.offered('继续日程')
    expect(next).toEqual({ activity: 'field-study', operation: 'retry' })
    const before = game.state.lastFrame
    await game.play(next)
    expect((await game.diff(before)).events.filter(e => e.eventType === 'activity.updated')).toMatchObject(
      [18, 19].map(round => ({ detail: { value: { operation: 'step:page', state: { game: { round } } } } })),
    )
    await game.reject(next)
    await game.play(await game.offered('搜查房间'))
    const choice = await game.menu()
    expect(choice.expression).toEqual({ speech: 'choices', speechChoices: ['请继续。'], narration: false })
    expect(choice.supportedInputs).toContain('say')
    await game.reject({ say: '请继续！' })
    const from = game.state.lastFrame
    await game.play({ say: choice.expression.speechChoices[0]! })
    expect((await game.diff(from)).events.filter(e => e.eventType === 'character.speak')).toHaveLength(1)
    await game.play(await game.offered('把勘查簿交给澄'))
    const retry = await game.offered('再次请求角色处理')
    expect(retry).toEqual(next)
    await game.submit(retry)
    const { pointRef } = await game.prompt()
    const { controlMeta } = await game.tools(pointRef)
    const bound = controlMeta.candidates.find(
      c => c.actualTool === 'search_room' && 'interact' in c.selector && c.selector.interact === 'investigation:search',
    )?.selector
    if (!bound || !('interact' in bound)) throw new Error('Missing bound search')
    await game.answer({ mode: 'structured', protocol: 'native_multi', calls: [{ kind: 'operation', ...bound }] })
    expect(await game.finish()).toMatchObject({ stopped: 'drained' })
    expect((await game.menu()).candidates.map(c => c.label)).toContain('合上勘查簿')
    await game.reject(retry)
  },
  timeout,
)

it(
  'E14 pauses a board tick before UI refresh and seals an idempotent retry without a cycle or frame',
  async () => {
    const root = project('prototype-g1')
    boardProject(root)
    const { game, host } = await mounted(root)
    registerBoard(host)
    await game.play({ interact: 'status:take', select: { version: 1 }, target: 'entity:thermos' })
    await game.play({ move: 'location:back-room' })
    const baseline = (await game.result()).usage
    const menu = await game.menu()
    expect(menu.supportedInputs).toContain('board')
    expect(JSON.stringify(menu)).not.toContain('请到后室集合。')
    const read = await game.offered('查看告示栏上的告示')
    if (!('board' in read)) throw new Error('Missing read operation')
    await game.play(read)
    expect((await game.diff(baseline.frames)).events.map(e => e.eventType)).toEqual([
      'observation.upsert',
      'world.tick-advanced',
    ])
    const enroll = await game.offered('报名：请到后室集合。')
    expect(enroll).toEqual({ board: read.board, operation: 'enroll' })
    const oldChoices = (await host.state()).boardChoices!
    const before = game.state
    const beforeUI = (await game.observe()).deliveries
    await game.submit(enroll)
    expect(await game.advance('frame')).toMatchObject({
      stopped: 'boundary',
      goalReached: true,
      exact: true,
      committed: [before.lastFrame + 1],
      status: { drained: false, canSubmitPlayer: false, canFork: false, sealedThrough: before.sealedThrough },
    })
    const partial = await game.result()
    expect(partial.entries.at(-1)).toMatchObject({ kind: 'frame.committed', headSeq: before.handle.headSeq + 1 })
    expect((await game.diff(before.lastFrame)).events.map(e => e.eventType)).toEqual(['world.tick-advanced'])
    expect((await game.observe()).deliveries).toEqual(beforeUI)
    // Hold the previous projection for one refresh only. A current menu normally
    // removes enrollment immediately. Core must adjudicate the repeated delivery.
    const stale = vi.spyOn(WorldEventRuntime.prototype, 'boardChoices').mockReturnValueOnce([...oldChoices])
    try {
      expect(await game.advance()).toMatchObject({ stopped: 'drained', committed: [], status: { drained: true } })
      expect(stale).toHaveBeenCalled()
    } finally {
      stale.mockRestore()
    }
    const enrolled = game.state
    expect((await game.result()).entries.at(-1)).toMatchObject({
      kind: 'round.sealed',
      headSeq: enrolled.handle.headSeq,
    })
    expect((await game.observe()).deliveries.slice(beforeUI.length)).toMatchObject([
      { source: 'player-ui', content: { feedback: { message: '已报名。' } } },
    ])
    await game.submit(await game.offered('报名：请到后室集合。'))
    expect(await game.advance()).toMatchObject({
      stopped: 'no-frame',
      goalReached: true,
      committed: [],
      status: {
        drained: true,
        canSubmitPlayer: true,
        lastFrame: enrolled.lastFrame,
        handle: { headSeq: enrolled.handle.headSeq, headHash: enrolled.handle.headHash },
      },
    })
    expect(game.state.nextStepId).not.toBe(enrolled.nextStepId)
    expect((await game.result()).entries.slice(enrolled.lastEntry)).toMatchObject([
      { kind: 'round.sealed', step: { stepId: enrolled.nextStepId }, headSeq: enrolled.handle.headSeq },
    ])
    await game.reject(enroll)
    await game.play(await game.offered('已报名，放弃：请到后室集合。'))
    expect((await game.menu()).supportedInputs).not.toContain('board')
    const final = await game.result()
    expect(final.entries.slice(0, partial.entries.length)).toEqual(partial.entries)
    expect(final.usage).toMatchObject({
      cycles: baseline.cycles,
      playerInputs: baseline.playerInputs + 4,
      frames: baseline.frames + 3,
    })
  },
  timeout,
)

it(
  '4.2 forks 灯下勘查 at the open book and keeps one and two searches independent',
  async () => {
    const parent = await open(project())
    await parent.play(await parent.offered('开始 灯下勘查'))
    const start = parent.state
    expect(start).toMatchObject({ canFork: true, drained: true, queued: false, pending: [] })
    const { headSeq, headHash } = start.handle
    const child = await parent.fork('twice')
    expect(parent.state.handle).toMatchObject({ instance: start.handle.instance, headSeq, headHash })
    expect(parent.state.handle.revision).toBeGreaterThan(start.handle.revision)
    expect(child.state.handle.instance).not.toBe(start.handle.instance)
    expect(child.state).toMatchObject({
      handle: { branch: 'twice', headSeq, headHash },
      virtualMs: start.virtualMs,
      nextStepId: start.nextStepId,
      lastFrame: 0,
      lastEntry: 0,
    })
    const opening = (await parent.observe()).deliveries.findLast(d => d.source === 'player-ui')!.content
    const baseline = await child.observe()
    expect(baseline.deliveries).toEqual([])
    expect(baseline.baseline).toMatchObject({ activity: { active: true, public: { records: 0 } } })
    // The source received the acknowledgement of its own start command. A fork
    // has no preceding input to acknowledge. All world and menu fields must match.
    if (!isJsonObject(opening) || !isJsonObject(opening.feedback)) throw new Error('Missing opening projection')
    expect(opening.feedback.message).toBe('游戏操作已提交。')
    expect(baseline.baseline).toEqual({ ...opening, feedback: { ...opening.feedback, message: '' } })
    expect(await child.menu()).toEqual(await parent.menu())

    async function study(game: typeof parent, count: number) {
      const before = game.state.lastFrame
      const route = game.state.handle.branch
      for (let i = 0; i < count; i++) {
        const search = await game.offered('搜查房间')
        expect(search).toMatchObject({ interact: 'investigation:search', select: { activity: { port: 'record' } } })
        await game.play(search)
      }
      const display = (await game.observe()).deliveries.findLast(d => d.source === 'player-ui')
      expect(display?.content).toMatchObject({ activity: { active: true, public: { records: count } } })
      await game.play(await game.offered('合上勘查簿'))
      const { entries, usage } = await game.result()
      expect(entries.filter(e => e.kind === 'round.sealed')).toHaveLength(count + 1 + (game === parent ? 1 : 0))
      expect(usage.branches).toBe(game === parent ? 1 : 0)
      expect(frames(entries).every(f => f.step.branch === route)).toBe(true)
      expect(entries.at(-1)).toMatchObject({ kind: 'round.sealed', headSeq: game.state.handle.headSeq })
      const { changes, events } = await game.diff(before)
      for (const [key, value] of [
        ['energy', 3 - count],
        ['clues', ['clue:letter']],
      ] as const) {
        expect(
          changes.find(c => c.ref.scope === 'character' && c.ref.holderId === game.state.playerId && c.ref.key === key),
        ).toMatchObject({ after: { availability: 'captured', value } })
      }
      const updates = events.filter(e => e.eventType === 'activity.updated')
      expect(updates).toMatchObject([
        ...Array.from({ length: count }, (_, i) => ({
          detail: { value: { operation: 'record', state: { game: { public: { records: i + 1 } } } } },
        })),
        { detail: { value: { operation: 'leave', state: { game: { active: false, public: { records: count } } } } } },
      ])
      return entries
    }
    const [once, twice] = await Promise.all([study(parent, 1), study(child, 2)])
    expect(parent.state.handle.headHash).not.toBe(child.state.handle.headHash)
    expect((await parent.result()).entries).toEqual(once)
    expect(await parent.stop()).toMatchObject({ complete: true })
    expect((await child.result()).entries).toEqual(twice)
    expect(await child.stop()).toMatchObject({ complete: true })
  },
  timeout,
)
