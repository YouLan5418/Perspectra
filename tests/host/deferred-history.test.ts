import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { evaluateHabit, moveFootprint, reflectionPolicy } from '@perspectra/providers/mind'
import { createCausalLod } from '@perspectra/core'
import { createCoreRulebookRegistry } from '@perspectra/core/kernel'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { settleReflections } from '../../packages/core/src/application/character-reflection.ts'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { readStoryNodes, restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { assertSettled, readTailSelection } from '../../apps/host/src/tail-storage.ts'
import {
  actionHandles,
  claimWake,
  scheduleWake,
  startAction,
  wakeEnvelopes,
} from '../../packages/core/src/application/deferred-work.ts'
import { advanceLogicalTime, type ClockInput } from '../../packages/core/src/application/world-round-execution.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

const reservation = (key: string, dueAt: number) => ({ key, dueAt, characterId: 'character:companion' })

async function fixture(reflect?: (seq: number) => Promise<unknown>) {
  const root = mkdtempSync(join(tmpdir(), 'deferred-host-'))
  let packPath = packFixture('prototype-g1')
  if (reflect) {
    const copy = join(root, 'pack')
    cpSync(packPath, copy, { recursive: true })
    packPath = copy
    const file = join(copy, 'worldpack.source.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    manifest.assetFiles.push('cognition-reflection.json')
    writeFileSync(file, JSON.stringify(manifest))
    writeFileSync(
      join(copy, 'cognition-reflection.json'),
      JSON.stringify({
        triggers: [{ kind: 'conversation', minimumObservations: 2, actors: ['character:companion'] }],
      }),
    )
  }
  const provider = await startFakeProvider('openai', async call => {
    const { evidence, context } = inputFromWire(call.body)
    const habit = context?.mindPolicies?.activeHabits[0]
    if (habit) return { tool: { decision: 'retire_habit', habitId: habit.habitId, expectedVersion: habit.version } }
    if (!evidence) return { tool: { decision: 'abstain' } }
    const proposal = await reflect?.(evidence.find((row: { kind: string }) => row.kind === 'observation')?.seq)
    if (proposal) return { tool: proposal }
    return {
      tool: { updates: [{ kind: 'open-loop', status: 'open', text: '明天去问问。', evidenceSeq: evidence[0].seq }] },
    }
  })
  const hosts: WorldHostRuntime[] = []
  onTestFinished(async () => {
    for (const host of hosts) await host.close()
    await provider.close()
    rmSync(root, { recursive: true, force: true })
  })
  const open = async (dataDirectory = root) => {
    const host = await WorldHostRuntime.create({
      dataDirectory,
      packPath,
      models: fakeModels(provider.endpoint),
    })
    hosts.push(host)
    return host
  }
  const host = await open()
  const address = host.address
  async function usingClock<T>(directory: string, work: (input: ClockInput) => Promise<T>) {
    const path = join(directory, 'world.sqlite')
    const store = new WorldStore(path)
    const leases = new WriterLeaseService(path)
    try {
      return await work({ store, leases, address })
    } finally {
      leases.close()
      store.close()
    }
  }
  function inspect(directory: string) {
    const store = new WorldStore({ readOnly: join(directory, 'world.sqlite') })
    try {
      const input = { store, address }
      return {
        epoch: store.runtimeEpoch(address),
        head: store.head(address),
        time: store.logicalTime(address),
        wakes: wakeEnvelopes(input),
        actions: actionHandles(input),
        reflections: store.readEventsRange(address, 0, store.head(address).headSeq, ['character.reflect']),
      }
    } finally {
      store.close()
    }
  }
  return { root, host, address, open, usingClock, inspect, calls: provider.calls }
}

it('blocks only active local claims at both snapshot gates and admits released and completed work', async () => {
  const { root, host, address, usingClock, inspect } = await fixture()
  await usingClock(root, async input => {
    const alarm = await scheduleWake(input, reservation('alarm', 1))
    await startAction(input, reservation('job', 1))
    await advanceLogicalTime(input, 1)
    const epoch = inspect(root).epoch
    const claim = await claimWake(input, alarm)
    expect(claim?.read()?.status).toBe('claimed')
    expect(() => assertSettled(root, address)).toThrow('尚未完成')
    await expect(host.saveNode('认领中')).rejects.toThrow('尚未静止')
    await expect(host.submit('未完成')).rejects.toThrow('尚未完成')
    expect(readStoryNodes(root)).toHaveLength(0)
    expect(await claim!.release()).toBe(true)
    await host.saveNode('已释放')
    const callback = wakeEnvelopes(input).find(wake => wake.kind === 'callback')!
    const second = await claimWake(input, callback.id)
    await expect(host.saveNode('回调中')).rejects.toThrow('尚未静止')
    expect(() => assertSettled(root, address)).toThrow('尚未完成')
    expect(await second!.complete()).toBe(true)
    expect(await host.saveNode('已完成')).toMatchObject(assertSettled(root, address))
    expect(inspect(root).epoch).toBe(epoch)
  })
  const turn = await host.submit('继续。')
  expect((await host.regenerate(turn.tailRound!.id!, randomUUID())).tailRound?.candidateIds).toHaveLength(2)
})

it('ignores a prior mount claim only after takeover and never gives its old completion a new lease', async () => {
  const { root, address, host, usingClock, open, inspect } = await fixture()
  await usingClock(root, async input => {
    const id = await scheduleWake(input, reservation('restart', 0))
    const claim = await claimWake(input, id)
    const prior = inspect(root)
    expect(prior.wakes[0]?.status).toBe('claimed')
    await host.close()
    expect(() => assertSettled(root, address)).toThrow('尚未完成')
    const next = await open()
    expect(inspect(root)).toMatchObject({ epoch: prior.epoch! + 1, wakes: [{ status: 'pending', claim: null }] })
    expect(await claim!.complete()).toBe(false)
    await next.saveNode('新代次')
    expect(inspect(root).head).toEqual(prior.head)
  })
})

it('restores the logical checkpoint, alarm and independent handle without advancing the source', async () => {
  const { root, host, open, inspect, usingClock } = await fixture()
  await usingClock(root, async input => {
    await advanceLogicalTime(input, 3)
    await scheduleWake(input, reservation('alarm', 5))
    await startAction(input, reservation('job', 6))
  })
  const before = inspect(root)
  const node = await host.saveNode('分开')
  const fork = join(root, 'fork')
  restoreStoryNode(root, node.id, fork, node.packHash)
  const restored = await open(fork)
  expect(inspect(fork)).toMatchObject({ time: 3, actions: [{ status: 'running' }], wakes: [{ status: 'scheduled' }] })
  await usingClock(fork, async input => {
    await advanceLogicalTime(input, 6)
    const claim = await claimWake(input, before.wakes[0]!.id)
    expect(await claim!.complete()).toBe(true)
  })
  await restored.submit('恢复线。')
  const future = inspect(fork)
  expect(future).toMatchObject({
    time: 6,
    actions: [{ status: 'completed' }],
    wakes: [{ status: 'completed' }, { kind: 'callback', status: 'pending' }],
  })
  expect(inspect(root)).toEqual(before)
  await usingClock(root, input => advanceLogicalTime(input, 5))
  expect(inspect(root)).toMatchObject({ time: 5, actions: [{ status: 'running' }], wakes: [{ status: 'pending' }] })
  expect(inspect(fork)).toEqual(future)
})

it('replays a materialized sparse clock at the same prefix with its pending wake', async () => {
  const { root, host, address, usingClock, inspect } = await fixture()
  await usingClock(root, async input => {
    const availability = new CharacterRuntimeAvailabilityService(join(root, 'world.sqlite'))
    try {
      await scheduleWake(input, reservation('midnight', 24))
      const lod = createCausalLod({
        ...input,
        availability,
        enabled: true,
        rulebooks: createCoreRulebookRegistry(),
        evaluateHabit,
        footprint: moveFootprint,
      })
      await lod.advanceTo(23)
      expect(() => assertSettled(root, address)).toThrow('尚未完成')
      await lod.materializeAt(23)
      expect(lod.stats.commits).toBe(1)
      await lod.advanceTo(24)
      expect(inspect(root)).toMatchObject({ time: 24, wakes: [{ status: 'pending' }] })
    } finally {
      availability.close()
    }
  })
  const first = await host.submit('继续。')
  const original = inspect(root)
  await host.regenerate(first.tailRound!.id!, randomUUID())
  expect(host.dataDirectory).not.toBe(root)
  expect(inspect(host.dataDirectory)).toMatchObject({ time: 24, wakes: original.wakes })
  expect(inspect(root)).toEqual(original)
  assertSettled(host.dataDirectory, address)
})

it('settles due work independently on replay and resumes only the selected logical future', async () => {
  const { root, host, address, open, usingClock, inspect, calls } = await fixture()
  await usingClock(root, async input => {
    await advanceLogicalTime(input, 4)
    await startAction(input, reservation('future', 8))
    await scheduleWake(input, reservation('later', 7))
    await scheduleWake(input, reservation('due', 4))
  })
  expect(inspect(root).wakes[0]?.status).toBe('scheduled')
  const first = await host.submit('继续。')
  const original = inspect(root)
  expect(original.wakes[0]?.status).toBe('pending')
  const replay = await host.regenerate(first.tailRound!.id!, randomUUID())
  const other = host.dataDirectory
  const ids = replay.tailRound!.candidateIds!
  expect(ids).toHaveLength(2)
  expect(inspect(other)).toMatchObject({
    time: 4,
    wakes: [
      { status: 'pending', claim: null },
      { status: 'scheduled', claim: null },
    ],
    actions: [{ status: 'running' }],
  })
  expect(inspect(root)).toEqual(original)
  const count = calls.length
  expect(count).toBeGreaterThan(0)
  const otherState = inspect(other)
  assertSettled(root, address)
  expect(inspect(root).epoch).toBe(original.epoch)
  await host.selectCandidate(replay.tailRound!.id!, ids[0]!, randomUUID())
  expect(inspect(other)).toEqual(otherState)
  await host.close()
  const reopened = await open()
  expect(reopened.dataDirectory).toBe(root)
  expect(calls).toHaveLength(count)
  expect((await reopened.state()).tailRound?.candidateIndex).toBe(1)
  await reopened.submit('只继续这里。')
  expect(inspect(root).head.headSeq).toBeGreaterThan(original.head.headSeq)
  expect(inspect(other)).toEqual(otherState)
})

it('refuses a claimed candidate before writable takeover without touching the selected line', async () => {
  const { root, host, usingClock, inspect, calls } = await fixture()
  await usingClock(root, input => scheduleWake(input, reservation('due', 0)))
  const first = await host.submit('分支。')
  const replay = await host.regenerate(first.tailRound!.id!, randomUUID())
  const selected = inspect(host.dataDirectory)
  const count = calls.length
  await usingClock(root, async input => {
    const claim = await claimWake(input, wakeEnvelopes(input)[0]!.id)
    const target = inspect(root)
    expect(target.wakes[0]?.status).toBe('claimed')
    await expect(host.selectCandidate(replay.tailRound!.id!, first.tailRound!.id!, randomUUID())).rejects.toThrow(
      '尚未完成',
    )
    expect(inspect(root)).toEqual(target)
    expect(inspect(host.dataDirectory)).toEqual(selected)
    expect(calls).toHaveLength(count)
    expect(await claim!.release()).toBe(true)
  })
})

it('rejects a settled candidate whose checkpoint moved during validation', async () => {
  const { root, host, usingClock, inspect } = await fixture()
  const turn = await host.submit('保留原线。')
  const original = inspect(root)
  const create = WorldHostCore.create
  let candidates = 0
  const spy = vi.spyOn(WorldHostCore, 'create').mockImplementation(async options => {
    const core = await create(options)
    if (options.candidate && ++candidates === 2)
      await usingClock(options.dataDirectory, input => advanceLogicalTime(input, 1))
    return core
  })
  try {
    await expect(host.regenerate(turn.tailRound!.id!, randomUUID())).rejects.toThrow('候选恢复改变了世界')
    expect(host.dataDirectory).toBe(root)
    expect(inspect(root)).toEqual(original)
    expect((await host.state()).tailRound?.id).toBe(turn.tailRound!.id)
  } finally {
    spy.mockRestore()
  }
})

it('waits for the real reflection settlement before anchoring and replays from its original prefix', async () => {
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const { host, root, inspect } = await fixture(() => {
    entered.resolve()
    return resume.promise
  })
  await host.submit('第一条消息。')
  const turn = host.submit('第二条消息。')
  try {
    await Promise.race([
      entered.promise,
      turn.then(() => {
        throw new Error('turn ended before reflection')
      }),
    ])
    expect(readTailSelection(root)?.tail).toBeNull()
    expect(inspect(root).reflections).toHaveLength(0)
  } finally {
    resume.resolve()
  }
  const result = await turn
  const anchor = readTailSelection(root)!.tail!
  expect(result.tailRound?.canRegenerate).toBe(true)
  const original = inspect(root)
  expect(original.reflections).toHaveLength(1)
  expect(original.head).toMatchObject({ headSeq: anchor.headSeq, tick: anchor.tick })
  await host.regenerate(anchor.id, randomUUID())
  expect(inspect(host.dataDirectory).reflections).toHaveLength(1)
  expect(inspect(root)).toEqual(original)
})

it('rejects a late deferred installation after the tail is anchored, including on restart', async () => {
  const { root, host, open, usingClock, inspect } = await fixture()
  const ready = Promise.withResolvers<void>()
  await usingClock(root, async input => {
    const late = ready.promise.then(() => scheduleWake(input, reservation('late', 9)))
    await host.submit('锚定。')
    const before = inspect(root)
    ready.resolve()
    await expect(late).rejects.toThrow('settlement')
    expect(inspect(root)).toEqual(before)
    await host.close()
  })
  const reopened = await open()
  const anchor = readTailSelection(root)!.tail!
  await expect(usingClock(root, input => advanceLogicalTime(input, 9))).rejects.toThrow('settlement')
  expect(inspect(root).head).toMatchObject({ headSeq: anchor.headSeq, tick: anchor.tick })
  expect((await reopened.regenerate(anchor.id, randomUUID())).tailRound?.canRegenerate).toBe(true)
})

const privateHabit = (evidenceSeq: number) => ({
  habitId: 'private-check',
  version: 1,
  summary: 'PRIVATE_HABIT',
  trigger: { condition: 'PRIVATE_TRIGGER' },
  actionTemplate: { name: 'PRIVATE_TEMPLATE' },
  evidenceSeq,
})

it('delivers L3 habits to the next owner L2 only and records a silent veto before the next reflection', async () => {
  const { host, root, usingClock, calls } = await fixture(async seq => ({ habitProposals: [privateHabit(seq)] }))
  await host.submit('第一条消息。')
  const generated = await host.submit('第二条消息。')
  const policies = () =>
    usingClock(root, async ({ store, address }) =>
      store
        .readEvents(address)
        .filter(e => e.eventType === 'character.mind-policy')
        .map(e => e.data),
    )
  expect(await policies()).toMatchObject([
    { op: 'upsert_habit', actorId: 'character:companion', summary: 'PRIVATE_HABIT' },
  ])
  const before = calls.length
  const next = await host.submit('今天还去吗？')
  const activations = calls.slice(before)
  const owner = activations.filter(
    call => inputFromWire(call.body).context?.character.characterId === 'character:companion',
  )
  expect(inputFromWire(owner[0]!.body).context.mindPolicies.activeHabits).toEqual([
    { habitId: 'private-check', version: 1, summary: 'PRIVATE_HABIT' },
  ])
  const others = activations.filter(
    call => inputFromWire(call.body).context?.character.characterId === 'character:friend',
  )
  expect(others.length).toBeGreaterThan(0)
  expect(JSON.stringify(others)).not.toMatch(/PRIVATE_|private-check|mindPolicies/)
  expect(JSON.stringify(activations)).not.toMatch(/PRIVATE_TRIGGER|PRIVATE_TEMPLATE/)
  expect(JSON.stringify([generated, next])).not.toMatch(/PRIVATE_|private-check|mindPolicies/)
  expect(await policies()).toMatchObject([{ op: 'upsert_habit' }, { op: 'retire_habit', habitId: 'private-check' }])
  await host.submit('明天再去。')
  const reflection = calls.filter(call => inputFromWire(call.body).evidence).at(-1)!
  expect(inputFromWire(reflection.body)).toMatchObject({ activeHabits: [], retiredHabitIds: ['private-check'] })
  expect(reflection.userText).not.toContain('PRIVATE_HABIT')
  expect(await policies()).toHaveLength(2)
})

it('rejects a suspended second L3 installation at the actual tail seal without losing replay', async () => {
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>()
  const { host, root, usingClock, address } = await fixture(async () => {
    entered.resolve()
    await resume.promise
    return { updates: [] }
  })
  await host.submit('第一条消息。')
  const turn = host.submit('第二条消息。')
  await entered.promise
  const actor = brandId('character:companion', 'CharacterId')
  const finish = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const late = usingClock(root, async input =>
    settleReflections({
      ...input,
      afterSeq: 0,
      policy: reflectionPolicy({
        triggers: [{ kind: 'conversation', minimumObservations: 2, actors: [actor] }],
        maxCallsPerCycle: 1,
      }),
      lastAttempted: new Map(),
      pending: new Map(),
      remainingActivations: 1,
      control: {
        cycleId: 'late',
        signal: new AbortController().signal,
        observe: () => {},
        activate: async (characterId, fn) => ({ characterId, ...(await fn(new AbortController().signal, () => {})) }),
      },
      send: async (_, call) => {
        const { seq } = JSON.parse(call.messages[1]!.content).evidence.find(
          (row: { kind: string }) => row.kind === 'observation',
        )
        started.resolve()
        await finish.promise
        return { habitProposals: [privateHabit(seq)] }
      },
    }),
  )
  try {
    await Promise.race([
      started.promise,
      late.then(() => {
        throw new Error('second reflection did not dispatch')
      }),
    ])
  } finally {
    resume.resolve()
  }
  const result = await turn
  const anchor = readTailSelection(root)!.tail!
  finish.resolve()
  expect(await late).toBe(anchor.headSeq)
  expect(assertSettled(root, address)).toMatchObject({ headSeq: anchor.headSeq, tick: anchor.tick })
  expect(result.tailRound?.canRegenerate).toBe(true)
  expect((await host.regenerate(anchor.id, randomUUID())).tailRound?.candidateIds).toHaveLength(2)
})
