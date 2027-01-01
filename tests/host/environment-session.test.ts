import fs, { rmSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { StatusOperationRefusal } from '../../apps/host/src/host-capabilities.ts'
import { WorldHostCore } from '../../apps/host/src/runtime/world-runtime.ts'
import { EnvironmentFault, type EnvironmentStop } from '../../apps/host/src/simulation/environment/protocol.ts'
import { EnvironmentService } from '../../apps/host/src/simulation/environment/service.ts'
import { EnvironmentSession } from '../../apps/host/src/simulation/environment/session.ts'
import { EnvironmentSnapshotStore } from '../../apps/host/src/simulation/environment/snapshots.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { acceptanceProject } from '../fixtures/environment-acceptance.ts'
import { alone, environment, player, round, target } from '../fixtures/environment-lifecycle.ts'

vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, rmSync: vi.fn(fs.rmSync) }
})

it('E06 keeps the stage scene sequence out of both the frozen player baseline and subsequent views', async () => {
  const { send, create, play } = await environment()
  const { status } = await send('create', create())
  const { handle, playerId: perspective } = status
  const text = '开局之后才说的话。'
  await play(status, text)
  const page = await send('observe', { handle, perspective, after: 0, limit: 100 })
  expect(page.baseline).toHaveProperty('scene.locationName')
  expect(page.baseline).not.toHaveProperty('scene.changedAt')
  expect(JSON.stringify(page.baseline)).not.toContain(text)
  const view = page.deliveries.findLast(d => d.source === 'player-ui')!.content
  expect(JSON.stringify(view)).toContain(text)
  expect(view).not.toHaveProperty('scene.changedAt')
})

it('E07 accepts independently prepared replies in reverse order with a refreshed handle and the original windows', async () => {
  const { send, create, request } = await environment('character-autonomy')
  const { status } = await send('create', create())
  const queued = await send('submit', player(status, { say: '你们好！' }))
  const actorId = 'character:companion'
  const waiting = await send('advance', {
    expected: queued.status.handle,
    to: { unit: 'decision', actorId, edge: 'before' },
    includePrepared: true,
  })
  expect(waiting).toMatchObject({ stopped: 'needs-input', goalReached: true, status: { canAdvance: false } })
  const { pending, handle } = waiting.status
  expect(pending.map(p => p.at.actorId).sort()).toEqual([actorId, 'character:friend'])
  expect(waiting.prepared).toEqual(
    await Promise.all(pending.map(p => send('tools', { handle, actorId: p.at.actorId, pointRef: p.pointRef }))),
  )
  const first = pending[1]!
  const second = pending[0]!
  expect(await request('tools', { handle, actorId: first.at.actorId, pointRef: second.pointRef })).toMatchObject({
    ok: false,
    error: { code: 'NO_WINDOW' },
  })
  const reply = { mode: 'model', protocol: 'native_multi', abstain: true } as const
  const proposal = { kind: 'stub', pending: first, reply } as const
  expect(
    await request('submit', {
      expected: handle,
      proposal: { ...proposal, reply: { ...reply, protocol: 'legacy_single' } },
    }),
  ).toMatchObject({ ok: false, error: { code: 'PROTOCOL_MISMATCH' } })
  const refreshed = (await send('read', { handle })).status
  expect(refreshed.pending).toEqual(pending)
  expect(refreshed.handle.revision).toBe(handle.revision + 1)
  const one = (await send('submit', { expected: refreshed.handle, proposal })).status
  expect(one).toMatchObject({ pending: [second], canAdvance: false, queued: true })
  const other = { ...proposal, pending: second }
  expect(await request('submit', { expected: refreshed.handle, proposal: other })).toMatchObject({
    ok: false,
    error: { code: 'STALE_SESSION' },
    current: one.handle,
  })
  const both = (await send('submit', { expected: one.handle, proposal: other })).status
  expect(both).toMatchObject({ pending: [], canAdvance: true, queued: true })
  const after = await send('advance', {
    expected: both.handle,
    to: { unit: 'decision', actorId, edge: 'after' },
  })
  expect(after).toMatchObject({ stopped: 'boundary', goalReached: true, status: { frozen: true } })
  const end = await send('advance', {
    expected: after.status.handle,
    to: { unit: 'decision', actorId, edge: 'before' },
  })
  expect(end).toMatchObject({
    stopped: 'drained',
    goalReached: false,
    diagnostics: [{ code: 'DECISION_NOT_REACHED' }],
    status: { drained: true, nextStepId: 's2' },
  })
  expect((await send('result', { handle })).usage).toMatchObject({
    decisions: 2,
    externalRequests: 2,
    responsesConsumed: 2,
    formatRepairs: 0,
  })
})

it('E08 keeps a refusal thrown after a real player commit fatal', async () => {
  const { send, create } = await environment()
  const { status } = await send('create', create(1, alone))
  const queued = await send('submit', player(status, { say: '先记下来。' }))
  const submit = WorldHostCore.prototype.submit
  using probe = vi.spyOn(WorldHostCore.prototype, 'submit').mockImplementationOnce(async function (
    this: WorldHostCore,
    ...args
  ) {
    await submit.apply(this, args)
    throw new StatusOperationRefusal('too late')
  })
  const failed = await send('advance', { expected: queued.status.handle, to: round })
  expect(probe).toHaveBeenCalledOnce()
  expect(failed).toMatchObject({
    stopped: 'failed',
    committed: [1],
    status: { state: 'failed', canSubmitPlayer: false },
  })
  expect(failed.status.handle.headSeq).toBeGreaterThan(status.handle.headSeq)
  expect((await send('result', { handle: status.handle })).entries.at(-1)).toMatchObject({
    kind: 'round.interrupted',
    committedThroughSeq: failed.status.handle.headSeq,
  })
})

it('E09 releases the snapshot reader even when the Host fails before invoking restore', async () => {
  const { send, create, request } = await environment()
  const { status } = await send('create', create())
  const saved = await send('snapshot.save', { expected: status.handle, id: 'base' })
  const { snapshot } = saved
  using opened = vi.spyOn(LensSimulation, 'open').mockRejectedValueOnce(new Error('before restore'))
  expect(await request('create', create(2, { snapshot }))).toMatchObject({ ok: false })
  expect(opened).toHaveBeenCalledOnce()
  expect(await send('snapshot.drop', { snapshot })).toEqual({ dropped: true })
  expect(await send('read', { handle: status.handle })).toEqual({ status: saved.status })
})

it.each(['snapshot.save', 'fork'] as const)(
  'E11 waits for an admitted %s during stop and never registers a late child',
  async method => {
    const { send, request, create } = await environment()
    const { status } = await send('create', create())
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const save = EnvironmentSnapshotStore.prototype.save
    using saving = vi.spyOn(EnvironmentSnapshotStore.prototype, 'save').mockImplementationOnce(async function (
      this: EnvironmentSnapshotStore,
      ...args
    ) {
      started.resolve()
      await release.promise
      return save.apply(this, args)
    })
    const expected = status.handle
    const checkpoint =
      method === 'fork'
        ? request('fork', { expected, route: 'child' })
        : request('snapshot.save', { expected, id: 'base' })
    try {
      await Promise.race([
        started.promise,
        checkpoint.then(() => {
          throw new Error('save did not start')
        }),
      ])
      const busy = (await send('read', { handle: expected })).status
      expect(busy).toMatchObject({ canSubmitPlayer: false, canSnapshot: false, canFork: false })
      expect(await request('ack', { expected: busy.handle, throughEntry: 0 })).toMatchObject({
        ok: false,
        error: { code: 'BUSY' },
      })
      const stopping = send('stop', { target: target(expected) })
      expect((await send('list', {})).instances).toHaveLength(1)
      release.resolve()
      const [response, stopped] = await Promise.all([checkpoint, stopping])
      expect(saving).toHaveBeenCalledOnce()
      expect(stopped.cleanup.every(stage => stage.ok)).toBe(true)
      expect((await send('list', {})).instances).toEqual([])
      const { snapshots } = await send('snapshot.list', {})
      if (method === 'fork') {
        expect(response).toMatchObject({ ok: false, error: { code: 'NOT_AVAILABLE' } })
        expect(snapshots).toEqual([])
      } else {
        expect(response).toMatchObject({ ok: true, result: { snapshot: snapshots[0]!.snapshot } })
        expect(await send('snapshot.drop', { snapshot: snapshots[0]!.snapshot })).toEqual({ dropped: true })
      }
    } finally {
      release.resolve()
      await checkpoint
    }
  },
)

it.each(['fork', 'snapshot.save'] as const)(
  'E11 reports %s temporary directory cleanup errors during stop',
  async method => {
    const { send, request, create } = await environment()
    const {
      status: { handle: expected },
    } = await send('create', create())
    const snapshot = WorldHostCore.prototype.snapshotRound
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    using backup = vi.spyOn(WorldHostCore.prototype, 'snapshotRound').mockImplementationOnce(async function (
      this: WorldHostCore,
      path,
    ) {
      started.resolve()
      await release.promise
      if (method === 'snapshot.save') throw new Error('backup failed before publication')
      return snapshot.call(this, path)
    })
    const prefix = method === 'fork' ? 'perspectra-env-fork-' : '.pending-'
    let blocked: string | undefined
    vi.mocked(rmSync).mockImplementation((path, options) => {
      if (typeof path === 'string' && basename(path).startsWith(prefix)) {
        blocked = path
        throw Object.assign(new Error('private path: ' + path), { code: 'EBUSY' })
      }
      fs.rmSync(path, options)
    })
    try {
      const pending =
        method === 'fork'
          ? request('fork', { expected, route: 'cancelled' })
          : request('snapshot.save', { expected, id: 'cancelled' })
      await Promise.race([
        started.promise,
        pending.then(() => {
          throw new Error('backup did not start')
        }),
      ])
      const stopping = send('stop', { target: target(expected) })
      release.resolve()
      const [response, stopped] = await Promise.all([pending, stopping])
      expect(backup).toHaveBeenCalledOnce()
      expect(blocked).toBeDefined()
      expect(response).toMatchObject({
        ok: false,
        error: { code: method === 'fork' ? 'NOT_AVAILABLE' : 'SNAPSHOT_CLEANUP_FAILED' },
      })
      expect(stopped.cleanup.filter(s => !s.ok)).toMatchObject([
        {
          stage: method === 'fork' ? 'fork-directory' : 'snapshot-directory',
          error: { code: 'SNAPSHOT_CLEANUP_FAILED', message: expect.stringContaining('EBUSY') },
        },
      ])
      expect(JSON.stringify(stopped)).not.toContain(blocked!)
      expect((await send('list', {})).instances).toEqual([])
    } finally {
      release.resolve()
      vi.mocked(rmSync).mockReset()
      if (blocked) fs.rmSync(blocked, { recursive: true, force: true, maxRetries: 5 })
    }
  },
)

function stopDuringOpen(cancel: () => void, fail: boolean) {
  const open = LensSimulation.open
  return vi.spyOn(LensSimulation, 'open').mockImplementationOnce(async (...args) => {
    const sim = await open(...args)
    const close = sim.close.bind(sim)
    sim.close = async () => {
      await close()
      if (fail) throw new EnvironmentFault('session', 'DISPOSE_FAILED', '', '测试清理失败。')
    }
    // The caller is still awaiting LensSimulation.open, so no session has been handed back.
    cancel()
    return sim
  })
}

function stopBeforeRegistration(cancel: () => void, fail: boolean) {
  const open = EnvironmentSession.open
  return vi.spyOn(EnvironmentSession, 'open').mockImplementationOnce(async (...args) => {
    const session = await open(...args)
    const stop = session.stop.bind(session)
    session.stop = async () => {
      const result = await stop()
      if (!fail) return result
      const error = new EnvironmentFault('session', 'DISPOSE_FAILED', '', '测试清理失败。').diagnostic
      return { ...result, cleanup: [{ stage: 'host-plugins-copy', ok: false, error }] }
    }
    cancel()
    return session
  })
}

const cancellations = [true, false].flatMap(fail => [
  { phase: 'during open', interrupt: stopDuringOpen, fail },
  { phase: 'before registration', interrupt: stopBeforeRegistration, fail },
])

it.each(cancellations)('E11 stops a fork $phase (cleanup failure: $fail)', async ({ interrupt, fail }) => {
  const { send, request, create } = await environment()
  const {
    status: { handle: expected },
  } = await send('create', create())
  let stopping: Promise<EnvironmentStop> | undefined
  using opening = interrupt(() => {
    stopping = send('stop', { target: target(expected) })
  }, fail)
  expect(await request('fork', { expected, route: 'cancelled' })).toMatchObject({
    ok: false,
    error: { code: 'NOT_AVAILABLE' },
  })
  expect(opening).toHaveBeenCalledOnce()
  const receipt = await stopping!
  expect(receipt.cleanup.filter(s => !s.ok)).toMatchObject(
    fail
      ? [
          {
            stage: 'fork-child:host-plugins-copy',
            ok: false,
            error: { code: 'DISPOSE_FAILED', message: '测试清理失败。' },
          },
        ]
      : [],
  )
  expect((await send('list', {})).instances).toEqual([])
})

it.each(cancellations)('E11 closes a late create $phase (cleanup failure: $fail)', async ({ interrupt, fail }) => {
  const fixture = acceptanceProject('investigation')
  onTestFinished(fixture.close)
  const service = await EnvironmentService.open({ projectDir: fixture.projectDir, home: dirname(fixture.projectDir) })
  let closing: Promise<void> | undefined
  using opening = interrupt(() => {
    closing = service.close()
  }, fail)
  try {
    const description = await service.request({ requestId: 'describe', method: 'describe', params: {} })
    if (!description.ok || description.method !== 'describe') throw new Error('Missing project description')
    const { pack, projectId } = description.result
    const clock = { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 }
    const determinism = { profile: 'recorded', generator: 'splitmix64/v1', seed: '0000000000000042', clock }
    const response = await service.request({
      requestId: 'late',
      projectId,
      method: 'create',
      params: { createSeq: 1, pack, start: {}, determinism },
    })
    expect(opening).toHaveBeenCalledOnce()
    expect(response).toMatchObject({ ok: false, error: { code: 'SERVICE_CLOSED' } })
    if (fail) await expect(closing).rejects.toMatchObject({ diagnostic: { code: 'CLEANUP_FAILED' } })
    else await expect(closing).resolves.toBeUndefined()
  } finally {
    if (!closing) await service.close()
  }
})
