import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { withTestBoundaries, type TestBoundaries } from '@perspectra/core'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { WorldEventRuntime } from '../../apps/host/src/runtime/world-events.ts'
import { WorldHostCore, type ExperimentSource } from '../../apps/host/src/runtime/world-runtime.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { assertSettled, restoreTail } from '../../apps/host/src/tail-storage.ts'
import { advanceLogicalTime } from '../../packages/core/src/application/world-round-execution.ts'
import { workspace } from '../support/debug-entry.ts'

const actorId = 'character:companion'
const timeout = (ms: number) => AbortSignal.timeout(ms)

async function environment(reflection?: ExperimentSource['reflection']) {
  const pack = workspace('prototype-g1')
  if (reflection)
    await editorCommand(pack, {
      operation: 'reflection-save',
      base: null,
      config: { triggers: [{ kind: 'conversation', actors: [actorId], minimumObservations: 2 }], maxCallsPerCycle: 1 },
    })
  let now = Date.UTC(2030, 0, 1)
  const dispatch = vi.fn(async () => ({ calls: [], settle() {} }))
  const sim = await LensSimulation.open(pack, {}, undefined, {
    tempDirectoryPrefix: 'perspectra-env-',
    tailBackup: false,
    recordScriptedInputs: false,
    modes: new Map(),
    experiment: { now: () => now, random: () => 0.5, wakeAt: time => (now = Math.max(now, time)) },
    dispatch,
    timeout,
    ...(reflection && { reflection }),
  })
  return { sim, dispatch }
}

it('reseals settlement and releases the host when the idle clock throws after admission', async () => {
  const pack = workspace('prototype-g1')
  const file = join(pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.plugins['official-world-events'] = {}
  manifest.assetFiles.push('world-events.json')
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(join(pack, 'world-events.json'), JSON.stringify({ rules: [] }))
  const now = vi.fn(() => 3000)
  const failure = new Error('idle clock failed')
  const sim = await LensSimulation.open(pack, {}, undefined, {
    experiment: { now, wakeAt: time => time, random: () => 0.5, resume: { last: 0, due: 3000, cooldowns: [] } },
    onCycleOpened(kind) {
      if (kind === 'idle')
        now.mockImplementationOnce(() => {
          throw failure
        })
    },
    tailBackup: false,
    timeout,
    modes: new Map(),
    dispatch: async () => ({ calls: [], settle() {} }),
  })
  const wakes = vi
    .spyOn(WorldEventRuntime.prototype, 'eligibleIdleWakes')
    .mockReturnValueOnce([{ key: 'idle', recipient: actorId, observationSeq: 1, idle: true, status: 'pending' }])
  const anchor = vi.spyOn(WorldHostCore.prototype, 'setTailAnchored')
  try {
    const host = sim.previewRuntime
    await expect(host.experiment!.drain()).rejects.toBe(failure)
    expect.soft(anchor.mock.calls).toEqual([[false], [true]])
    expect(host.creatorInspection().busy).toBe(false)
    expect((await sim.step({ kind: 'say', text: '还能听到我吗？' })).error).toBeUndefined()
  } finally {
    anchor.mockRestore()
    wakes.mockRestore()
    await sim.close()
  }
})

it('keeps settlement sealed between inputs without automatic tail backups and still restores an explicit snapshot', async () => {
  const prepare = vi.spyOn(WorldHostCore.prototype, 'prepareNextRound')
  const snapshot = vi.spyOn(WorldHostCore.prototype, 'snapshotRound')
  const anchor = vi.spyOn(WorldHostCore.prototype, 'setTailAnchored')
  try {
    const { sim, dispatch } = await environment()
    const host = sim.previewRuntime
    const { address, dataDirectory } = host
    const root = dirname(dataDirectory)
    try {
      expect(basename(root)).toMatch(/^perspectra-env-/)
      expect(host.supportsHistoryRestore()).toBe(true)
      const path = join(dataDirectory, 'world.sqlite')
      const store = new WorldStore(path)
      const leases = new WriterLeaseService(path)
      try {
        let previous = store.head(address)
        for (const text of ['先在这里等。', '我们继续走吧。']) {
          anchor.mockClear()
          const trace = await sim.step({ kind: 'say', text })
          expect(trace.error).toBeUndefined()
          expect(await sim.state()).toMatchObject({ error: false, tailRound: { id: null, canRegenerate: false } })
          expect(anchor).toHaveBeenCalledWith(false)
          expect(anchor).toHaveBeenLastCalledWith(true)
          expect(existsSync(join(dataDirectory, '.tail', 'bases'))).toBe(false)
          expect(existsSync(join(dataDirectory, 'current-world.json'))).toBe(false)
          expect(prepare).not.toHaveBeenCalled()
          expect(snapshot).not.toHaveBeenCalled()
          const head = store.head(address)
          expect(head.headSeq).toBeGreaterThan(previous.headSeq)
          const time = store.logicalTime(address)
          await expect(advanceLogicalTime({ store, leases, address }, time + 1)).rejects.toThrow(
            'outside the active settlement window',
          )
          expect(store.head(address)).toEqual(head)
          expect(store.logicalTime(address)).toBe(time)
          previous = head
        }
        expect(dispatch).toHaveBeenCalled()
        expect(sim.modelInputs()).toEqual([])
        const target = join(root, 'explicit')
        const saved = await host.experiment!.snapshot(target)
        expect(snapshot).toHaveBeenCalledExactlyOnceWith(target)
        expect(saved).toMatchObject({ headSeq: previous.headSeq, tick: previous.tick })
        const restored = join(root, 'restored')
        await restoreTail(target, restored, saved.baseDigest)
        expect(assertSettled(restored, address)).toEqual({ headSeq: previous.headSeq, tick: previous.tick })
      } finally {
        leases.close()
        store.close()
      }
    } finally {
      await sim.close()
    }
    expect(existsSync(root)).toBe(false)
  } finally {
    anchor.mockRestore()
    snapshot.mockRestore()
    prepare.mockRestore()
  }
})

it.each([
  { cognition: true, habit: false },
  { cognition: true, habit: true },
  { cognition: false, habit: true },
  { cognition: false, habit: false },
])(
  'filters raw reflection JSON and attributes only committed changes (cognition=$cognition, habit=$habit)',
  async ({ cognition, habit }) => {
    const reflection = vi.fn<NonNullable<ExperimentSource['reflection']>>(async (_id, call, _signal, through) => {
      const { evidence } = JSON.parse(call.messages.find(m => m.role === 'user')!.content) as {
        evidence: { kind: string; seq: number }[]
      }
      const evidenceSeq = evidence.find(row => row.kind === 'observation')!.seq
      const proposal = {
        habitId: 'patrol',
        version: 1,
        summary: '去后室看看。',
        trigger: { period: 24, from: 0, until: 24 },
        actionTemplate: { kind: 'move', locationId: 'location:back-room' },
        evidenceSeq,
      }
      return {
        updates: [
          { kind: 'open-loop', text: '明天还有雨吗？', status: 'open', evidenceSeq },
          {
            kind: 'character-goal',
            text: '确认天气。',
            status: 'active',
            evidenceSeq: cognition ? evidenceSeq : through + 1,
          },
        ],
        habitProposals: [...(habit ? [proposal] : []), { ...proposal, habitId: 'bad-version', version: 7 }],
      }
    })
    const { sim } = await environment(reflection)
    try {
      const intents: Parameters<NonNullable<TestBoundaries['operationCommitIntent']>>[0][] = []
      const settled = vi.fn<NonNullable<TestBoundaries['decisionSettled']>>()
      const control: TestBoundaries = {
        beforeLease() {},
        beforeCommit() {},
        released() {},
        afterSubmit() {},
        activeNow: () => performance.now(),
        timeout,
        operationCommitIntent: event => intents.push(event),
        decisionSettled: settled,
      }
      expect((await sim.step({ kind: 'say', text: '明天会下雨。' })).error).toBeUndefined()
      expect(reflection).not.toHaveBeenCalled()
      const trace = await withTestBoundaries(control, () => sim.step({ kind: 'say', text: '记得带伞。' }))
      expect(trace.error).toBeUndefined()
      expect((await sim.state()).error).toBe(false)
      expect(reflection).toHaveBeenCalledTimes(1)
      expect(settled).toHaveBeenCalledWith({
        actorId,
        source: 'reflection',
        status: cognition || habit ? 'answered' : 'rejected',
        submitted: true,
      })
      expect(reflection.mock.settledResults[0]?.type).toBe('fulfilled')
      const [id, call, , through] = reflection.mock.calls[0]!
      expect(id).toBe(actorId)
      expect(call.purpose).toBe('reflection')
      const events = sim.events()
      const changes = events.filter(event => ['character.reflect', 'character.mind-policy'].includes(event.eventType))
      expect(changes.map(e => e.eventType)).toEqual([
        ...(cognition ? ['character.reflect'] : []),
        ...(habit ? ['character.mind-policy'] : []),
      ])
      if (!cognition && !habit) {
        expect(intents).toEqual([])
        expect(events.at(-1)!.seq).toBe(through)
        return
      }
      const transactionId = changes[0]!.transactionId
      expect(changes[0]!.seq).toBe(through + 1)
      expect(events.filter(e => e.transactionId === transactionId).map(e => e.eventType)).toEqual([
        ...changes.map(e => e.eventType),
        'world.tick-advanced',
      ])
      const operations = cognition ? ((changes[0]!.data as WorldJsonObject).operations as WorldJsonObject[]) : []
      if (cognition)
        expect(operations).toMatchObject([
          { kind: 'open-loop', value: { summary: '明天还有雨吗？' } },
          { kind: 'character-goal', value: { objective: { value: '确认天气。' } } },
        ])
      if (habit)
        expect(changes.at(-1)!.data).toMatchObject({ actorId, op: 'upsert_habit', habitId: 'patrol', version: 1 })
      expect(intents).toEqual([
        {
          actorId,
          source: 'reflection',
          opKind: 'reflection',
          transactionId,
          reflection: {
            operationIds: operations.map(op => op.operationId),
            recordIds: operations.map(op => op.recordId),
            habits: habit ? [{ habitId: 'patrol', version: 1 }] : [],
          },
        },
      ])
    } finally {
      await sim.close()
    }
  },
)
