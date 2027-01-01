import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { limits } from '../../apps/host/src/simulation/debug/experiment.ts'
import type { EnvironmentStatus } from '../../apps/host/src/simulation/environment/protocol.ts'
import { EnvironmentStream } from '../../apps/host/src/simulation/environment/stream.ts'
import { abstain, alone, environment, player, round, target } from '../fixtures/environment-lifecycle.ts'
import { entry, example, workspace } from '../support/debug-entry.ts'

const fault = (code: string) => ({ ok: false, error: { code } })
const head = ({ handle: { headSeq, headHash } }: EnvironmentStatus) => ({ headSeq, headHash })
const express = (text: string) => ({
  mode: 'model' as const,
  protocol: 'native_multi' as const,
  toolCalls: [{ name: 'express', arguments: { segments: [{ type: 'speech', text }], endTurn: true } }],
})

it('E02 overlaps nine real Host initializations and keeps the other eight worlds live after one stops', async () => {
  const { create, description, send, request, play } = await environment()
  expect(description).toMatchObject({ mode: 'environment', quotas: 'external', nextCreateSeq: 1 })
  const open = LensSimulation.open.bind(LensSimulation)
  let opening = 0
  let peak = 0
  const directories: string[] = []
  using probe = vi.spyOn(LensSimulation, 'open').mockImplementation(async (...args) => {
    peak = Math.max(peak, ++opening)
    try {
      const sim = await open(...args)
      directories.push(sim.previewRuntime.dataDirectory)
      return sim
    } finally {
      opening--
    }
  })
  const worlds = await Promise.all(
    Array.from({ length: 9 }, (_, i) => send('create', create(i + 1), 'open-' + (i + 1)).then(r => r.status)),
  )
  expect(probe).toHaveBeenCalledTimes(9)
  expect(peak).toBeGreaterThan(1)
  expect(new Set(directories).size).toBe(9)
  expect(new Set(worlds.map(s => s.handle.instance)).size).toBe(9)
  const first = await send('list', { limit: 4 })
  const rest = await send('list', { after: first.cursor })
  expect(first.more).toBe(true)
  expect(rest.more).toBe(false)
  const listed = [...first.instances, ...rest.instances].sort((a, b) => a.origin.createSeq - b.origin.createSeq)
  expect(listed).toMatchObject(
    worlds.map((status, i) => ({
      status,
      origin: { projectId: description.projectId, requestId: 'open-' + (i + 1), createSeq: i + 1 },
    })),
  )
  const messages = worlds.map((_, i) => '独立口令「' + (i + 1) + '」')
  const advanced = await Promise.all(worlds.map((world, i) => play(world, messages[i]!)))
  const stopped = await send('stop', { target: target(advanced[0]!.handle) })
  expect(stopped).toMatchObject({ complete: true, status: { state: 'terminated' } })
  expect((await send('list', {})).instances).toHaveLength(8)
  expect(await request('read', { handle: worlds[0]!.handle })).toMatchObject(fault('INSTANCE_NOT_FOUND'))
  for (const [i, status] of advanced.entries()) {
    if (!i) continue
    const handle = worlds[i]!.handle
    expect((await send('read', { handle })).status).toEqual(status)
    const view = await send('observe', { handle, after: 0, perspective: 'character:cheng', limit: 500 })
    const received = JSON.stringify(view.deliveries)
    expect(messages.filter(message => received.includes(message))).toEqual([messages[i]])
    expect((await send('result', { handle })).usage.playerInputs).toBe(1)
  }
  const ninth = await play(advanced[8]!, '继续第九局。')
  expect(ninth.handle.headSeq).toBeGreaterThan(advanced[8]!.handle.headSeq)
}, 90_000)

it('E03 retires a stopped create after 64 later admissions without ever recycling its sequence', async () => {
  const { create, send, request } = await environment()
  expect(await request('create', create(2))).toMatchObject({
    ok: false,
    error: { code: 'CREATE_SEQ_GAP', nextCreateSeq: 1, retryable: true },
  })
  const launch = () => send('create', create(1), 'original')
  const [opened, joined] = await Promise.all([launch(), launch()])
  expect(joined).toEqual(opened)
  expect(await request('create', { ...create(1), title: 'changed' }, 'original')).toMatchObject(
    fault('REQUEST_ID_CONFLICT'),
  )
  const saved = await send('snapshot.save', { expected: opened.status.handle, id: 'origin' })
  await send('stop', { target: target(saved.status.handle) })
  expect(await launch()).toEqual(opened)
  expect((await send('list', {})).instances).toEqual([])

  // A missing publication fails after admission. It consumes a receipt without booting 64 more Hosts.
  const missing = { snapshot: { ...saved.snapshot, publicationId: randomUUID() } }
  for (let seq = 2; seq <= 65; seq++)
    expect(await request('create', create(seq, missing))).toMatchObject(fault('UNKNOWN_SNAPSHOT'))
  expect(await request('create', create(1), 'original')).toMatchObject(fault('RECEIPT_EXPIRED'))
  expect(await request('create', create(1))).toMatchObject(fault('RECEIPT_EXPIRED'))
  expect((await send('describe', {})).nextCreateSeq).toBe(66)
  expect((await send('list', {})).instances).toEqual([])
  const next = await send('create', create(66))
  expect(next.status.handle.instance).not.toBe(opened.status.handle.instance)
})

it('E03 reserves failed writes, coalesces retries and enforces CAS even after 20,001 more accepted writes', async () => {
  const { create, send, request, play } = await environment()
  const { status: initial } = await send('create', create(1, alone))
  const { handle } = initial
  const bad = player(initial, { board: 'unavailable', operation: 'read' })
  const failed = await request('submit', bad, 'bad')
  expect(failed).toMatchObject(fault('NO_CANDIDATE'))
  const current = (await send('read', { handle })).status
  expect(current.handle.revision).toBeGreaterThan(handle.revision)
  expect(current.nextStepId).toBe(initial.nextStepId)
  expect(head(current)).toEqual(head(initial))
  expect(await request('submit', bad, 'bad')).toEqual(failed)
  expect(await request('submit', player(initial, { say: '旧版提交' }))).toMatchObject({
    ...fault('STALE_SESSION'),
    current: current.handle,
  })
  const submit = player(current, { say: '这句话只提交一次。' })
  const retry = () => send('submit', submit, 'lost-submit')
  const [queued, joined] = await Promise.all([retry(), retry()])
  expect(joined).toEqual(queued)
  expect(queued.status).toMatchObject({ canSubmitPlayer: false, queued: true, canAdvance: true })
  expect((await send('result', { handle })).usage.playerInputs).toBe(0)
  expect(await request('submit', player(current, { say: '换成另一句话。' }), 'lost-submit')).toMatchObject(
    fault('REQUEST_ID_CONFLICT'),
  )
  const advance = { expected: queued.status.handle, to: round }
  const answer = await send('advance', advance, 'lost-advance')
  expect(answer).toMatchObject({ stopped: 'drained', goalReached: true })
  expect(answer.status.nextStepId).not.toBe(initial.nextStepId)
  expect(await retry()).toEqual(queued)
  expect(await send('advance', advance, 'lost-advance')).toEqual(answer)
  const sealed = await send('result', { handle })
  expect(sealed.usage.playerInputs).toBe(1)
  expect(sealed.entries.at(-1)).toMatchObject({ kind: 'round.sealed', step: { stepId: initial.nextStepId } })

  // The release itself is idempotent. Every new command still reserves its own revision.
  let expected = answer.status.handle
  const throughEntry = answer.status.sealedThrough
  for (let i = 0; i < 20_001; i++) expected = (await send('ack', { expected, throughEntry })).status.handle
  expect(expected.revision).toBe(answer.status.handle.revision + 20_001)
  expect(await request('submit', submit, 'lost-submit')).toMatchObject({ ...fault('STALE_SESSION'), current: expected })
  expect(await request('advance', advance, 'lost-advance')).toMatchObject({
    ...fault('STALE_SESSION'),
    current: expected,
  })
  expect(await request('submit', bad, 'bad')).toMatchObject(fault('STALE_SESSION'))
  expect(await send('result', { handle })).toMatchObject({ usage: sealed.usage, entries: [] })
  const fresh = (await send('read', { handle })).status
  expect(fresh.handle).toEqual(expected)
  expect(fresh.nextStepId).toBe(answer.status.nextStepId)
  await play(fresh, '第二次输入。')
  expect((await send('result', { handle })).usage.playerInputs).toBe(2)
}, 60_000)

it('E04 meters 8,193 submitted calls but still rejects one oversized activation and permits its repair', async () => {
  const { create, send, play } = await environment()
  const open = WorldHostRuntime.create.bind(WorldHostRuntime)
  // Seed a pending timer through the Host's existing scheduler resume input. The real
  // drain must advance the virtual clock, without an actual day of wall time.
  using timer = vi.spyOn(WorldHostRuntime, 'create').mockImplementationOnce(options => {
    const experiment = options.experiment!
    const due = experiment.now() + 86_400_001
    return open({ ...options, experiment: { ...experiment, resume: { last: 0, cooldowns: [], due } } })
  })
  using hosts = vi.spyOn(LensSimulation, 'open')
  using backups = vi.spyOn(WorldHostCore.prototype, 'snapshotRound')
  const { status: initial } = await send('create', create())
  expect(timer).toHaveBeenCalledOnce()
  const { handle } = initial
  const queued = await send('submit', player(initial, { say: '你听见什么了？' }))
  const asked = await send('advance', { expected: queued.status.handle, to: round })
  expect(asked).toMatchObject({ stopped: 'needs-input', committed: [1] })
  const pending = asked.status.pending[0]!
  const toolCalls = Array.from({ length: 8193 }, () => ({ name: 'recall_messages', arguments: { limit: 1 } }))
  const submitted = await send('submit', {
    expected: asked.status.handle,
    proposal: { kind: 'stub', pending, reply: { mode: 'model', protocol: 'native_multi', toolCalls } },
  })
  expect((await send('result', { handle })).usage).toMatchObject({ responsesConsumed: 0, toolCalls: 0 })
  const repair = await send('advance', { expected: submitted.status.handle, to: round })
  expect(repair).toMatchObject({
    stopped: 'needs-input',
    committed: [],
    status: { pending: [{ at: { ...pending.at, attempt: 2 } }] },
  })
  const answer = await send('submit', {
    expected: repair.status.handle,
    proposal: { kind: 'stub', pending: repair.status.pending[0]!, reply: abstain },
  })
  const done = await send('advance', { expected: answer.status.handle, to: round })
  expect(done).toMatchObject({ stopped: 'drained', status: { virtualMs: 86_400_001 } })
  const { usage, entries } = await send('result', { handle })
  expect(usage).toMatchObject({
    playerInputs: 1,
    cycles: 1,
    decisions: 1,
    externalRequests: 2,
    responsesConsumed: 2,
    formatRepairs: 1,
    toolCalls: 8193,
    operations: 0,
    virtualMs: 86_400_001,
    frames: 1,
  })
  expect(entries.filter(e => e.kind === 'decision.settled')).toMatchObject([
    { status: 'invalid_output', frame: null },
    { status: 'abstained', frame: null },
  ])
  await play(done.status, '再问一句。', express('风停了。'))
  const next = await send('result', { handle })
  expect(next.usage).toMatchObject({ playerInputs: 2, operations: 1, toolCalls: 8194, frames: 3 })
  expect(next.usage.traceBytes).toBe(next.entries.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e)), 0))
  expect(backups).not.toHaveBeenCalled()
  const sim = await hosts.mock.results[0]!.value
  expect(sim.modelInputs()).toEqual([])
}, 60_000)

it('E04 counts past the remaining debugger ceilings with lightweight stream records and releases by round', () => {
  // Meter-only coverage, separate from real Host run length and latency measurements.
  const meter = new EnvironmentStream('meter', new Map())
  const reason = 'x'.repeat(8192)
  for (let frame = 1; frame <= 8193; frame++) {
    const step = { branch: 'main', stepId: 's' + frame }
    meter.count('playerInputs')
    meter.append({
      kind: 'frame.committed',
      frame,
      step,
      headSeq: frame,
      baseHeadSeq: frame - 1,
      headHash: 'head-' + frame,
      transactionId: 'tx-' + frame,
      roundId: 'round-' + frame,
      tick: frame,
    })
    if (frame % 2) {
      meter.count('decisions')
      meter.append({
        kind: 'decision.settled',
        decisionId: 'decision-' + frame,
        source: 'external',
        status: 'rejected',
        frame,
        transactionId: 'tx-' + frame,
        reason,
      })
    }
    meter.ack(meter.append({ kind: 'round.sealed', step, headSeq: frame }))
  }
  expect(meter.result()).toMatchObject({ entries: [], usage: { frames: 8193, playerInputs: 8193, decisions: 4097 } })
  expect(meter.usage.traceBytes).toBeGreaterThan(limits.traceBytes)
  expect(meter.releasedThrough).toBe(meter.lastEntry)
})

it('E05 forks the same settled head 33 times and lets siblings choose different replies after the parent exits', async () => {
  const { send, request, create, play } = await environment()
  let parent = await play((await send('create', create())).status, '先留下一条线索。')
  const prefix = head(parent)
  const siblings: EnvironmentStatus[] = []
  const ids = new Set<string>([parent.handle.instance])
  for (let n = 1; n <= 33; n++) {
    const expected = parent.handle
    const route = 'path-' + n
    const { status, sourceStatus } = await send('fork', { expected, route })
    expect(sourceStatus.handle).toMatchObject({ ...expected, revision: expected.revision + 1 })
    expect(status).toMatchObject({
      handle: { ...prefix, branch: route },
      virtualMs: parent.virtualMs,
      nextStepId: parent.nextStepId,
      lastEntry: 0,
      lastFrame: 0,
      releasedThrough: 0,
      canSubmitPlayer: true,
    })
    ids.add(status.handle.instance)
    parent = sourceStatus
    if (n === 1 || n === 33) siblings.push(status)
    else await send('stop', { target: target(status.handle) })
  }
  expect(ids.size).toBe(34)
  expect((await send('snapshot.list', {})).snapshots).toEqual([])
  const source = await send('result', { handle: parent.handle })
  expect(source.usage).toMatchObject({ playerInputs: 1, branches: 33 })
  await send('stop', { target: target(parent.handle) })
  expect((await send('list', {})).instances).toHaveLength(2)

  const [left, right] = await Promise.all(
    siblings.map(async status => {
      const { handle } = status
      const page = await send('result', { handle })
      expect(Object.values(page.usage).every(value => value === 0)).toBe(true)
      expect(await request('result', { handle, after: source.cursor })).toMatchObject(fault('INVALID_CURSOR'))
      const queued = await send('submit', player(status, { say: '要往哪边走？' }))
      const asked = await send('advance', { expected: queued.status.handle, to: round })
      expect(asked.stopped).toBe('needs-input')
      return { ...asked.status, cursor: page.cursor }
    }),
  )
  const a = left!,
    b = right!
  const pending = a.pending[0]!
  expect(pending.pointRef).not.toBe(b.pending[0]!.pointRef)
  expect(await request('result', { handle: b.handle, after: a.cursor })).toMatchObject(fault('INVALID_CURSOR'))
  expect(
    await request('submit', {
      expected: b.handle,
      proposal: { kind: 'stub', pending, reply: abstain },
    }),
  ).toMatchObject(fault('STALE_WINDOW'))
  const refreshed = (await send('read', { handle: b.handle })).status
  expect(refreshed.pending).toEqual(b.pending)
  const finished = await Promise.all(
    [a, refreshed].map(async (status, i) => {
      const reply = i ? abstain : express('走左边的小路。')
      const submitted = await send('submit', {
        expected: status.handle,
        proposal: { kind: 'stub', pending: status.pending[0]!, reply },
      })
      const result = await send('advance', { expected: submitted.status.handle, to: round })
      expect(result.stopped).toBe('drained')
      return result.status
    }),
  )
  expect(finished[0]!.handle.headSeq).toBeGreaterThan(finished[1]!.handle.headSeq)
  for (const [i, { handle }] of finished.entries()) {
    const stream = await send('result', { handle })
    expect(stream.usage).toMatchObject({ playerInputs: 1, branches: 0, frames: i ? 1 : 2, toolCalls: i ? 0 : 1 })
    const history = await send('diff', { handle, afterFrame: 0, throughFrame: stream.usage.frames })
    expect(JSON.stringify(history.events).includes('走左边的小路。')).toBe(i === 0)
  }
}, 180_000)

it('E10 pins paged results and deliveries, then releases only the common sealed prefix without losing facts', async () => {
  const { create, send, request, play } = await environment()
  const { status: initial } = await send('create', create())
  const { handle, playerId } = initial
  const witness = 'character:cheng',
    silent = 'character:aru'
  const observe = (perspective: string, after: 0 | string = 0, limit = 500) =>
    send('observe', { handle, perspective, after, limit })
  const baseline = await observe(playerId)
  expect(baseline).toMatchObject({ deliveries: [], more: false, observedThroughEntry: 0 })
  expect(baseline.baseline).toBeDefined()
  const first = await play(initial, '信封上画着蓝色的月亮。')
  const prefix = await send('result', { handle })
  const granted = await observe(witness)
  expect(granted.deliveries.length).toBeGreaterThan(1)
  expect(granted.observedThroughEntry).toBe(first.sealedThrough)
  const slice = await send('result', { handle, maxBytes: 1 })
  expect(slice.more).toBe(true)
  expect(slice.entries).toHaveLength(1)
  const slow = await observe(witness, 0, 1)
  expect(slow.more).toBe(true)
  expect(slow.observedThroughEntry).toBeLessThan(first.sealedThrough)
  const copy = structuredClone({ slice, slow })
  const second = await play(first, '背面还有三个字。')
  expect({ slice, slow }).toEqual(copy)
  const next = await send('result', { handle, after: slice.cursor })
  expect(next.more).toBe(false)
  expect([...slice.entries, ...next.entries]).toEqual(prefix.entries)
  const logged = await send('result', { handle, after: next.cursor })
  expect(logged.entries[0]!.entry).toBe(first.sealedThrough + 1)
  expect(logged.entries.at(-1)).toMatchObject({ kind: 'round.sealed', entry: second.sealedThrough })
  expect((await send('result', { handle })).entries).toEqual([...prefix.entries, ...logged.entries])
  expect((await send('result', { handle, after: slice.cursor })).entries).toEqual(next.entries)
  const fast = await observe(playerId, baseline.cursor)
  const remote = await observe(silent)
  expect(fast.observedThroughEntry).toBe(second.sealedThrough)
  expect(fast.deliveries.some(row => row.source === 'player-ui')).toBe(true)
  expect(remote).toMatchObject({ deliveries: [], more: false, observedThroughEntry: second.sealedThrough })
  const caughtUp = await observe(witness, slow.cursor)
  expect(caughtUp).toMatchObject({ more: false, observedThroughEntry: first.sealedThrough })
  expect([...slow.deliveries, ...caughtUp.deliveries]).toEqual(granted.deliveries)
  expect(await request('observe', { handle, perspective: silent, after: slow.cursor, limit: 1 })).toMatchObject(
    fault('INVALID_CURSOR'),
  )
  expect(await request('result', { handle, after: fast.cursor })).toMatchObject(fault('INVALID_CURSOR'))

  // Only the controller knows which observers are required. Never acknowledge a
  // later seal just because the result reader or a silent actor already reached it.
  const watermark = Math.min(fast.observedThroughEntry, remote.observedThroughEntry, caughtUp.observedThroughEntry)
  expect(watermark).toBe(first.sealedThrough)
  const interval = { handle, afterFrame: 0, throughFrame: first.lastFrame }
  const original = await send('diff', interval)
  expect(original.events.at(-1)).toMatchObject({ seq: first.handle.headSeq, eventHash: first.handle.headHash })
  const invalid = await request('ack', { expected: second.handle, throughEntry: slice.entries[0]!.entry })
  expect(invalid).toMatchObject(fault('ROUND_NOT_SEALED'))
  const current = (await send('read', { handle })).status
  expect(current.releasedThrough).toBe(0)
  const ack = await send('ack', { expected: current.handle, throughEntry: watermark })
  expect(ack.releasedThrough).toBe(first.sealedThrough)
  const again = await send('ack', { expected: ack.status.handle, throughEntry: watermark })
  expect(again.releasedThrough).toBe(watermark)
  expect(again.status.nextStepId).toBe(second.nextStepId)
  expect(head(again.status)).toEqual(head(second))
  const expired = { ok: false, error: { code: 'CURSOR_EXPIRED', releasedThrough: watermark } }
  expect(await request('result', { handle, after: slice.cursor })).toMatchObject(expired)
  expect(await request('observe', { handle, perspective: witness, after: slow.cursor, limit: 500 })).toMatchObject(
    expired,
  )
  expect(await send('result', { handle, after: 0 })).toEqual(logged)
  expect(await send('result', { handle, after: next.cursor })).toEqual(logged)
  expect(await send('diff', interval)).toEqual(original)
  expect((await observe(playerId)).baseline).toEqual(baseline.baseline)
  const remaining = await observe(witness, caughtUp.cursor)
  expect(remaining.observedThroughEntry).toBe(second.sealedThrough)
  expect(remaining.deliveries).toEqual((await observe(witness)).deliveries)
  expect(remaining.deliveries.length).toBeGreaterThan(0)
  const released = await send('ack', { expected: again.status.handle, throughEntry: second.sealedThrough })
  expect(await send('result', { handle })).toMatchObject({ usage: logged.usage, entries: [] })
  expect(await observe(witness)).toMatchObject({ deliveries: [], observedThroughEntry: second.sealedThrough })
  expect(await send('diff', interval)).toEqual(original)

  const saved = await send('snapshot.save', { expected: released.status.handle, id: 'after-release' })
  const restored = (await send('create', create(2, { snapshot: saved.snapshot }))).status
  expect(head(restored)).toEqual(head(second))
  expect(restored).toMatchObject({ lastEntry: 0, lastFrame: 0, releasedThrough: 0, nextStepId: second.nextStepId })
  expect(await send('options', { handle: restored.handle, actorId: playerId })).toEqual(
    await send('options', { handle, actorId: playerId }),
  )
  const queued = await send('submit', player(restored, { say: '还记得图案吗？' }))
  const asked = await send('advance', { expected: queued.status.handle, to: round, includePrepared: true })
  expect(asked.stopped).toBe('needs-input')
  const pending = asked.status.pending[0]!
  expect(pending.step.stepId).toBe(second.nextStepId)
  expect(JSON.stringify(asked.prepared![0]!.policyInput.messages)).toContain('蓝色的月亮')
  const reply = await send('submit', {
    expected: asked.status.handle,
    proposal: { kind: 'stub', pending, reply: abstain },
  })
  expect((await send('advance', { expected: reply.status.handle, to: round })).stopped).toBe('drained')
})

it('E11 closes admission during real initialization and awaits disposal of the late Host and publication', async () => {
  const { server, request, send, create } = await environment()
  const started = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  const open = LensSimulation.open.bind(LensSimulation)
  using probe = vi.spyOn(LensSimulation, 'open').mockImplementationOnce(async (...args) => {
    const sim = await open(...args)
    started.resolve(dirname(sim.previewRuntime.dataDirectory))
    await release.promise
    return sim
  })
  const opening = request('create', create())
  try {
    const copy = await Promise.race([
      started.promise,
      opening.then(r => {
        throw new Error(JSON.stringify(r))
      }),
    ])
    const publication = probe.mock.calls[0]![0]
    expect(existsSync(copy)).toBe(true)
    expect(existsSync(publication)).toBe(true)
    expect((await send('list', {})).instances).toEqual([])
    expect((await send('describe', {})).nextCreateSeq).toBe(2)
    let closed = false
    const closing = server.close().then(() => {
      closed = true
    })
    expect(await request('create', create(2))).toMatchObject(fault('SERVICE_CLOSED'))
    expect(closed).toBe(false)
    release.resolve()
    await closing
    expect(await opening).toMatchObject(fault('SERVICE_CLOSED'))
    expect(probe).toHaveBeenCalledOnce()
    expect(existsSync(copy)).toBe(false)
    expect(existsSync(publication)).toBe(false)
    expect(await request('list', {})).toMatchObject(fault('SERVICE_CLOSED'))
  } finally {
    release.resolve()
    await opening
  }
})

it('E11 freezes only the targeted advance outside its lease and shares stop after a partial commit', async () => {
  const { request, send, create } = await environment()
  using hosts = vi.spyOn(LensSimulation, 'open')
  const { status: initial } = await send('create', create())
  const sim = await hosts.mock.results[0]!.value
  const copy = dirname(sim.previewRuntime.dataDirectory)
  const { handle } = initial
  const freeze = (advanceRequestId: string) => send('freeze', { target: { ...target(handle), advanceRequestId } })
  expect(await freeze('step-1')).toEqual({ applied: false, status: initial })
  const queued = await send('submit', player(initial, { say: '从这边走。' }))
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const commit = WorldStore.prototype.commitRound
  using commits = vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementationOnce(async function (
    this: WorldStore,
    ...args
  ) {
    entered.resolve()
    await release.promise
    return commit.apply(this, args)
  })
  const advance = { expected: queued.status.handle, to: round }
  const running = send('advance', advance, 'step-1')
  try {
    await Promise.race([
      entered.promise,
      running.then(r => {
        throw new Error(JSON.stringify(r))
      }),
    ])
    const view = (await send('read', { handle })).status
    expect(view).toMatchObject({ state: 'running', drained: false, canAdvance: false, canSnapshot: false })
    expect(view.handle.revision).toBeGreaterThan(advance.expected.revision)
    expect(await freeze('unrelated')).toEqual({ applied: false, status: view })
    expect(await request('advance', { expected: view.handle, to: round })).toMatchObject(fault('BUSY'))
    const joined = send('advance', advance, 'step-1')
    expect(await freeze('step-1')).toMatchObject({ applied: true, status: { state: 'freezing', frozen: false } })
    release.resolve()
    const paused = await running
    expect(await joined).toEqual(paused)
    expect(paused).toMatchObject({
      stopped: 'frozen',
      goalReached: false,
      committed: [1],
      status: { state: 'frozen', drained: false, frozen: true, canAdvance: true, canFork: false, pending: [] },
    })
    expect(paused.status.handle.headSeq).toBeGreaterThan(handle.headSeq)
    const db = new DatabaseSync(join(sim.previewRuntime.dataDirectory, 'world.sqlite'), { readOnly: true })
    try {
      expect(db.prepare('SELECT owner_id FROM writer_leases').all()).toEqual([])
      expect(db.prepare('SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1').get()).toEqual({
        seq: paused.status.handle.headSeq,
        event_hash: paused.status.handle.headHash,
      })
    } finally {
      db.close()
    }
    const resumed = send('advance', { expected: paused.status.handle, to: round }, 'step-2')
    expect(await freeze('step-1')).toMatchObject({ applied: false, status: { state: 'running' } })
    const waiting = await resumed
    expect(waiting).toMatchObject({ stopped: 'needs-input', committed: [], status: { state: 'needs-input' } })
    expect(waiting.status.pending).toHaveLength(1)
    expect((await freeze('step-2')).status.pending).toEqual(waiting.status.pending)
    const partial = await send('result', { handle })
    expect(partial.entries.map(e => e.kind)).toEqual(['frame.committed', 'decision.prepared'])
    expect(partial.usage).toMatchObject({ playerInputs: 1, frames: 1, responsesConsumed: 0 })
    const stop = () => send('stop', { target: target(handle) })
    const [first, other] = await Promise.all([stop(), stop()])
    expect(other).toEqual(first)
    expect(await stop()).toEqual(first)
    expect(first).toMatchObject({
      before: waiting.status,
      complete: false,
      committedThroughSeq: waiting.status.handle.headSeq,
      status: { state: 'terminated', lastFrame: 1, sealedThrough: 0, pending: [] },
    })
    expect(first.status.lastEntry).toBeGreaterThan(waiting.status.lastEntry)
    expect(first.cleanup.length).toBeGreaterThan(0)
    expect(first.cleanup.every(step => step.ok)).toBe(true)
    expect(existsSync(copy)).toBe(false)
    expect(commits).toHaveBeenCalledOnce()
    expect((await send('list', {})).instances).toEqual([])
    expect(await request('read', { handle })).toMatchObject(fault('INSTANCE_NOT_FOUND'))
  } finally {
    release.resolve()
    await running
  }
})

it('E11 preserves the original failure, interrupted step and verified head across stop', async () => {
  const { create, request, send } = await environment()
  const { status: initial } = await send('create', create(1, alone))
  const { handle } = initial
  const queued = await send('submit', player(initial, { say: '把门带上。' }))
  const submit = WorldHostCore.prototype.submit
  // Fail after the real commit, before the host reports completion to its caller.
  using failure = vi.spyOn(WorldHostCore.prototype, 'submit').mockImplementationOnce(async function (
    this: WorldHostCore,
    ...args
  ) {
    await submit.apply(this, args)
    throw new Error('synthetic post-commit callback failure')
  })
  const failed = await send('advance', { expected: queued.status.handle, to: round }, 'fail')
  expect(failure).toHaveBeenCalledOnce()
  expect(failed).toMatchObject({
    stopped: 'failed',
    goalReached: false,
    committed: [1],
    status: { state: 'failed', canSubmitPlayer: false, canSnapshot: false, canFork: false, canAdvance: false },
    diagnostics: [{ code: 'INCOMPLETE_STEP', committedThroughSeq: failed.status.handle.headSeq }],
  })
  expect(failed.status.handle.headSeq).toBeGreaterThan(handle.headSeq)
  expect(failed.status.nextStepId).not.toBe(initial.nextStepId)
  const { entries } = await send('result', { handle })
  expect(entries).toMatchObject([
    { kind: 'frame.committed', frame: 1, ...head(failed.status) },
    {
      kind: 'round.interrupted',
      step: { stepId: initial.nextStepId },
      committedThroughSeq: failed.status.handle.headSeq,
      reason: failed.diagnostics[0]!.code,
      missing: expect.arrayContaining(['round.sealed']),
    },
  ])
  expect(await request('advance', { expected: failed.status.handle, to: round })).toMatchObject(fault('NOT_AVAILABLE'))
  expect(await send('freeze', { target: { ...target(handle), advanceRequestId: 'fail' } })).toEqual({
    applied: false,
    status: failed.status,
  })
  const receipt = await send('stop', { target: target(handle) })
  expect(receipt).toMatchObject({
    before: failed.status,
    status: { state: 'terminated', handle: head(failed.status) },
    complete: false,
    committedThroughSeq: failed.status.handle.headSeq,
  })
  expect(receipt.diagnostics).toEqual(failed.diagnostics)
  expect(receipt.cleanup.every(stage => stage.ok)).toBe(true)
})

it('E02/E04/E05 preserves the ordinary debugger session limit and branch and frame budgets', async () => {
  const { server, send, request } = await entry(workspace())
  try {
    const { scenario, ref } = await example(send)
    const setup = {
      projectId: ref.projectId,
      pack: scenario.pack,
      start: {},
      title: '对照局',
      policy: 'interactive' as const,
      determinism: scenario.determinism,
      budget: { ...scenario.budget, branches: 0, frames: 1 },
    }
    const first = await send('create', setup)
    expect(await request('fork', { expected: first.handle, route: 'extra' })).toMatchObject({
      ok: false,
      error: { code: 'BUDGET_EXCEEDED', pointer: '/budget/branches' },
    })
    const queued = await send('submit', {
      expected: first.handle,
      proposal: { kind: 'player', id: 'ask', input: { say: '你听见了吗？' } },
    })
    const asked = await send('advance', { expected: queued.status.handle, to: round })
    const reply = await send('submit', {
      expected: asked.status.handle,
      proposal: {
        kind: 'stub',
        pending: asked.status.pending[0]!,
        reply: {
          protocol: 'native_multi',
          calls: [
            {
              kind: 'tool',
              name: 'express',
              arguments: { segments: [{ type: 'speech', text: '听见了。' }], endTurn: true },
            },
          ],
        },
      },
    })
    const end = await send('advance', { expected: reply.status.handle, to: round })
    expect(end).toMatchObject({ stopped: 'budget', status: { state: 'failed' } })
    expect(end.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'BUDGET_EXCEEDED', pointer: '/budget/frames' }),
    )
    await Promise.all(Array.from({ length: 7 }, () => send('create', setup)))
    expect(await request('create', setup)).toMatchObject(fault('SESSION_LIMIT'))
  } finally {
    await server.close()
  }
}, 90_000)
