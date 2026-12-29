import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as policies from '../../packages/core/src/application/mind-policy.ts'
import { brandId, hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  currentLocation,
  createCoreRulebookRegistry,
  FrozenInteractionRulebook,
  WorldBootstrap,
} from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { evaluateHabit, moveFootprint } from '@perspectra/providers/mind'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'
import { restoreStoryNode, saveStoryNode } from '../../apps/host/src/story-nodes.ts'
import { assertSettled } from '../../apps/host/src/tail-storage.ts'
import { createCausalLod } from '@perspectra/core'
import {
  actionHandles,
  observationSource,
  scheduleWake,
  startAction,
  wakeEnvelopes,
} from '../../packages/core/src/application/deferred-work.ts'
import { settleHabits, suspendedHabits } from '../../packages/core/src/application/habit-execution.ts'
import { upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import { periodicWindow } from '../../packages/core/src/application/periodic-window.ts'
import { reserveOrder } from '../../packages/core/src/application/logical-order.ts'
import {
  advanceLogicalTime,
  beforeObservation,
  executeWorldRound,
  registerDueEffect,
} from '../../packages/core/src/application/world-round-execution.ts'

const npc = brandId('character:npc', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const actors = [npc, bob]
const home = (actor: string) => 'home:' + actor
const away = (actor: string) => 'away:' + actor
const overnight = { period: 24, from: 22, until: 6 }

const footprint = (...args: Parameters<typeof moveFootprint>) => moveFootprint(...args)!

type Options = Parameters<typeof createCausalLod>[0]
async function fixture(options: Partial<Options> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'causal-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  onTestFinished(() => {
    availability.close()
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  const { address } = world.manifest
  const manifest = {
    ...world.manifest,
    locations: [
      ...world.manifest.locations,
      ...actors.flatMap(id => [home(id), away(id)]).map(locationId => ({ locationId, name: locationId })),
    ],
  }
  const manifestHash = hashWorldJson('compiled-world-manifest', manifest)
  const genesisEvents = world.genesisEvents.map(row =>
    row.eventType === 'world.manifest-locked'
      ? { ...row, data: { manifestHash, genesisPlanHash: manifest.genesisPlanHash } }
      : row,
  )
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate({
    ...world,
    manifest,
    manifestHash,
    genesisEvents,
    genesisHash: hashWorldJson('world-genesis-plan', genesisEvents),
  })
  store.takeControl(address)
  const input: Options = {
    store,
    address,
    leases,
    availability,
    evaluateHabit,
    footprint: moveFootprint,
    enabled: true,
    budget: { remainingBudget: 1 },
    rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    ...options,
  }
  await executeWorldRound({ ...input, owner: 'depart' }, () => ({
    authority: { source: 'fixture' },
    events: actors.flatMap(characterId => [
      { eventType: 'scene.member_left', eventVersion: 1, data: { sceneId: 'scene:room', characterId } },
      {
        eventType: 'character.moved',
        eventVersion: 1,
        data: { characterId, fromLocationId: 'location:room', toLocationId: home(characterId) },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: { id: characterId, value: { observerId: characterId, content: { text: 'schedule' } } },
      },
    ]),
  }))
  const events = () => store.readEvents(address)
  const sources = events()
    .filter(row => row.eventType === 'observation.upsert')
    .map(observationSource)
  const install = (actorId: typeof npc, locationId: string, trigger: WorldJsonObject = overnight, delay = 0) =>
    upsertHabit(input, {
      actorId,
      habitId: locationId,
      version: 1,
      summary: 'walk',
      trigger,
      actionTemplate: { kind: 'move', locationId, delay },
      sourceRefs: [sources[actors.indexOf(actorId)]!],
    })
  const lod = createCausalLod(input)
  const time = () => store.logicalTime(address)
  const position = (actor: string) => currentLocation(events(), actor)
  // Normalize only storage checkpoints and prefix-derived identifiers. Keep
  // event order, transaction grouping, logical times and all receipt payloads.
  function state() {
    const rows = events()
    const ids = new Map<string, number>()
    function normalize(key: string, value: unknown) {
      if (
        typeof value !== 'string' ||
        !['roundId', 'actionId', 'participantId', 'id'].includes(key) ||
        value.startsWith('character:')
      )
        return value
      if (!ids.has(value)) ids.set(value, ids.size)
      return ids.get(value)
    }
    const timeline = new Map(
      rows
        .filter(row => row.eventType === 'world.tick-advanced')
        .map(row => [row.transactionId, store.logicalTime(address, row.seq)]),
    )
    const facts = rows.filter(row => !['world.tick-advanced', 'world.logical-time-advanced'].includes(row.eventType))
    const history = facts.map(({ transactionId, eventType, eventVersion, data }) => ({
      time: timeline.get(transactionId),
      transaction: normalize('id', transactionId),
      eventType,
      eventVersion,
      data,
    }))
    return {
      history: JSON.parse(JSON.stringify(history, normalize)),
      time: time(),
      positions: actors.map(position),
      budget: input.budget?.remainingBudget,
      suspended: suspendedHabits(input),
      actions: actionHandles(input),
      wakes: wakeEnvelopes(input).map(wake => {
        const index = facts.findIndex(row => row.seq === wake.seq)
        expect(index).toBeGreaterThanOrEqual(0)
        return { ...wake, seq: index }
      }),
    }
  }
  let steps = 0,
    habitCommits = 0
  async function fullTick(t: number) {
    await advanceLogicalTime(input, t)
    await beforeObservation(input)
    habitCommits += await settleHabits(input)
    steps++
  }
  return {
    root,
    input,
    store,
    address,
    install,
    lod,
    time,
    position,
    events,
    state,
    fullTick,
    stats: () => ({ steps, habitCommits }),
  }
}

it('anchors a truncated initial night and rejects invalid half-open windows', () => {
  expect(
    [0, 5, 6, 21, 22, 23, 24, 29, 30, 46, 48].map(time => {
      const w = periodicWindow(overnight, time)!
      return [w.open, w.cycle]
    }),
  ).toEqual([
    [true, 0],
    [true, 0],
    [false, 0],
    [false, 0],
    [true, 1],
    [true, 1],
    [true, 1],
    [true, 1],
    [false, 1],
    [true, 2],
    [true, 2],
  ])
  for (const [from, until] of [
    [0, 0],
    [22, 0],
    [24, 1],
    [3, 3],
    [-1, 6],
    [1, 25],
    [1.5, 4],
  ])
    expect(periodicWindow({ period: 24, from, until }, 0)).toBeUndefined()
})

it('groups executable routes once per speculative interval and keeps each evaluation actor-local', async () => {
  let reads = 0
  const subsets: (readonly policies.Habit[])[] = []
  const f = await fixture({
    footprint(habit, origin) {
      const before = reads
      const result = moveFootprint(habit, origin)
      reads = before
      return result
    },
    evaluateHabit(input) {
      const before = reads
      subsets.push(input.habits)
      const result = evaluateHabit(input)
      reads = before
      return result
    },
  })
  for (const actor of actors) {
    await f.install(actor, away(actor))
    await f.install(actor, home(actor), { period: 24, from: 10, until: 12 })
  }
  const original = policies.executableHabits
  const spy = vi.spyOn(policies, 'executableHabits').mockImplementation((...args) =>
    original(...args).map(row => ({
      ...row,
      get actorId() {
        reads++
        return row.actorId
      },
    })),
  )
  onTestFinished(() => {
    spy.mockRestore()
  })
  const start = f.store.head(f.address)
  await f.lod.advanceTo(0)
  expect(f.store.head(f.address)).toEqual(start)
  expect(subsets.map(rows => rows.map(row => row.habitId))).toEqual(
    actors.flatMap(actor => [
      [away(actor), home(actor)],
      [away(actor), home(actor)],
    ]),
  )
  expect(new Set(subsets).size).toBe(4)
  expect(spy).toHaveBeenCalledTimes(1)
  // One grouping and one traversal. Provider-specific reads are excluded.
  expect(reads).toBeLessThanOrEqual(2 * subsets.length)
})

it('matches every full-tick observation through four midnights, including effects and negative probes', async () => {
  const full = await fixture(),
    sparse = await fixture()
  for (const f of [full, sparse]) {
    for (const actor of actors) {
      await f.install(actor, away(actor))
      await f.install(actor, home(actor), { period: 24, from: 10, until: 12 })
    }
    await scheduleWake(f.input, { characterId: bob, key: 'alarm', dueAt: 24 })
    await startAction(f.input, { characterId: npc, key: 'job', dueAt: 24 })
    registerDueEffect(f.input, {
      dueAt: 24,
      resolve: prefix => {
        expect(currentLocation(prefix, npc)).toBe(away(npc))
        return [
          {
            eventType: 'observation.upsert',
            eventVersion: 1,
            data: { id: 'midnight', value: { observerId: npc, content: { text: 'bell' } } },
          },
        ]
      },
    })
  }
  const initial = full.store.head(full.address).tick
  for (let t = 0; t <= 96; t++) {
    await full.fullTick(t)
    await sparse.lod.advanceTo(t)
    if (t === 22) {
      expect(sparse.lod.potentialArrivals(away(npc))).toEqual([npc])
      expect(sparse.position(npc)).toBe(home(npc))
      expect(await sparse.lod.absentAt(away(npc), t)).toBe(false)
    }
    if (t === 24) {
      expect(sparse.time()).toBe(24)
      expect(sparse.events().some(row => (row.data as WorldJsonObject).id === 'midnight')).toBe(true)
      expect(wakeEnvelopes(sparse.input).map(row => row.status)).toEqual(['pending', 'pending'])
      expect(actionHandles(sparse.input)[0]?.status).toBe('completed')
    }
    if (![0, 5, 6, 10, 21, 22, 24, 29, 30, 46, 48, 72, 95, 96].includes(t)) continue
    for (const actor of actors)
      for (const place of [home(actor), away(actor)]) {
        const expected = actors.filter(id => full.position(id) === place)
        expect(await sparse.lod.absentAt(place, t, actor)).toBe(!expected.includes(actor))
        expect(await sparse.lod.occupantsAt(place, t)).toEqual(expected)
        expect(await sparse.lod.absentAt(place, t)).toBe(!expected.length)
      }
    expect(sparse.state()).toEqual(full.state())
  }
  await sparse.lod.materializeAt(96)
  expect(sparse.state()).toEqual(full.state())
  const results = sparse
    .events()
    .map(row => row.data as WorldJsonObject)
    .filter(data => data.op === 'habit_result')
  expect(results.filter(row => row.habitId === away(npc)).map(row => row.cycle)).toEqual([0, 1, 2, 3, 4])
  expect(results.every(row => row.outcome === 'completed')).toBe(true)
  const baseline = { ...full.stats(), commits: full.store.head(full.address).tick - initial }
  expect(sparse.lod.stats.commits).toBe(sparse.store.head(sparse.address).tick - initial)
  expect(sparse.lod.stats.habitCommits).toBe(baseline.habitCommits)
  expect(sparse.lod.stats.steps).toBeLessThan(baseline.steps)
  expect(sparse.lod.stats.commits).toBeLessThan(baseline.commits)
  console.info({ FullTick: baseline, CausalLOD: sparse.lod.stats })
})

it('leaves conflicting destinations undecided until a single route is eligible, without blocking other actors', async () => {
  const full = await fixture()
  const sparse = await fixture()
  for (const f of [full, sparse]) {
    await f.install(npc, away(npc), { period: 10 })
    await f.install(npc, 'location:next', { period: 10, until: 1 })
    await f.install(bob, away(bob), { period: 10 })
  }
  for (const time of [0, 1]) {
    await full.fullTick(time)
    await sparse.lod.materializeAt(time)
    expect(sparse.state()).toEqual(full.state())
    expect(full.position(npc)).toBe(time ? away(npc) : home(npc))
    expect(full.position(bob)).toBe(away(bob))
    expect(full.stats().habitCommits).toBe(time + 1)
  }
})

it('respects an existing reservation when an earlier-listed route opens before arrival', async () => {
  const f = await fixture()
  await f.install(npc, 'location:next', { period: 10, from: 1, until: 5 })
  await f.install(npc, away(npc), { period: 10 }, 2)
  await f.fullTick(0)
  expect(actionHandles(f.input)).toMatchObject([{ status: 'running', dueAt: 2 }])
  await f.fullTick(1)
  expect(f.stats().habitCommits).toBe(1)
  expect(f.position(npc)).toBe(home(npc))
  await f.fullTick(2)
  expect(actionHandles(f.input)).toMatchObject([{ status: 'completed' }])
  expect(f.position(npc)).toBe(away(npc))
  expect(f.stats().habitCommits).toBe(2)
  await f.fullTick(3)
  expect(f.position(npc)).toBe('location:next')
})

it('charges in logical order and preserves the second contender without a fabricated receipt', async () => {
  const subject = {
    footprint: (...args: Parameters<typeof footprint>) => ({ ...footprint(...args), requiresSubjectiveDecision: true }),
  }
  const full = await fixture(subject),
    sparse = await fixture(subject)
  for (const f of [full, sparse]) for (const actor of actors) await f.install(actor, away(actor))
  for (let t = 0; t < 3; t++) {
    if (t === 2) for (const f of [full, sparse]) f.input.budget!.remainingBudget = 1
    await full.fullTick(t)
    await sparse.lod.advanceTo(t)
    expect(sparse.state()).toEqual(full.state())
    expect(sparse.state().budget).toBe(0)
    expect(sparse.position(npc)).toBe(away(npc))
    expect(sparse.position(bob)).toBe(t === 2 ? away(bob) : home(bob))
    expect(sparse.state().suspended).toMatchObject(t === 2 ? [] : [{ status: 'suspended', since: 0 }])
    expect(sparse.events().filter(row => (row.data as WorldJsonObject).op === 'habit_result')).toHaveLength(
      t === 2 ? 2 : 1,
    )
  }
})

it('replays suspended work on a fork, rechecks budget and honors later withdrawal on just that branch', async () => {
  const f = await fixture({
    budget: { remainingBudget: 0 },
    footprint: (...args: Parameters<typeof footprint>) => ({ ...footprint(...args), requiresSubjectiveDecision: true }),
  })
  await f.install(npc, away(npc))
  await f.lod.advanceTo(2)
  const suspended = suspendedHabits(f.input)
  expect(suspended).toMatchObject([{ since: 0, status: 'suspended' }])
  expect(f.events().filter(row => (row.data as WorldJsonObject).op === 'habit_suspended')).toHaveLength(1)
  const address = { ...f.address, branchId: brandId('branch:fork', 'BranchId') }
  f.store.forkBranch(f.address, address, f.store.head(f.address).headSeq)
  const branch = { ...f.input, address }
  expect(suspendedHabits(branch)).toEqual(suspended)
  expect(await settleHabits(branch)).toBe(0)
  await executeWorldRound({ ...branch, owner: 'withdraw' }, () => ({
    authority: { source: 'test' },
    events: [{ eventType: 'observation.remove', eventVersion: 1, data: { id: npc } }],
  }))
  expect(suspendedHabits(branch)).toEqual([])
  expect(suspendedHabits(f.input)).toEqual(suspended)
  f.input.budget!.remainingBudget = 1
  await f.lod.advanceTo(3)
  expect(f.position(npc)).toBe(away(npc))
  expect(currentLocation(f.store.readEvents(address), npc)).toBe(home(npc))
})

it.each(['missing', 'unknown', 'remote', 'signal', 'shared', 'read', 'scene', 'feed'] as const)(
  'forces eager settlement for %s',
  async mode => {
    const f = await fixture({
      footprint: (habit, location) =>
        mode === 'missing'
          ? undefined
          : {
              ...footprint(habit, location),
              unknownDerivedEffects: mode === 'unknown',
              emitsCrossActorSignal: mode === 'signal',
              writes: mode === 'shared' ? ['entity:cup'] : [habit.actorId],
              reads: mode === 'read' ? ['entity:cup'] : [habit.actorId],
              observableFeeds: mode === 'feed' ? ['location:room'] : [],
            },
      ...(mode === 'remote' && { externalOperation: () => true }),
    })
    const place = mode === 'scene' ? 'location:room' : away(npc)
    await f.install(npc, place)
    await f.lod.advanceTo(0)
    expect(f.position(npc)).toBe(place)
    expect(f.lod.stats.habitCommits).toBe(1)
  },
)

it('settles a delayed crossing exactly once before the midnight probe', async () => {
  const full = await fixture(),
    sparse = await fixture()
  for (const f of [full, sparse]) {
    await advanceLogicalTime(f.input, 21)
    await f.install(npc, away(npc), overnight, 2)
  }
  for (let t = 21; t <= 29; t++) {
    await full.fullTick(t)
    await sparse.lod.advanceTo(t)
    expect(sparse.state()).toEqual(full.state())
    expect(sparse.position(npc)).toBe(t >= 24 ? away(npc) : home(npc))
  }
  expect(actionHandles(sparse.input)).toMatchObject([{ status: 'completed', finishedAt: 24 }])
})

it('keeps projection opt-in and releases cancelled speculative work without poisoning the mount', async () => {
  const full = await fixture({ enabled: false })
  await full.install(npc, away(npc))
  await full.lod.advanceTo(0)
  expect(full.position(npc)).toBe(away(npc))
  const controller = new AbortController()
  const f = await fixture({ signal: controller.signal })
  await f.install(npc, away(npc))
  await f.lod.advanceTo(5)
  controller.abort()
  expect(assertSettled(f.root, f.address)).toMatchObject({ tick: f.store.head(f.address).tick })
  await advanceLogicalTime({ store: f.store, address: f.address, leases: f.input.leases }, 1)
  expect(f.position(npc)).toBe(home(npc))
  expect(f.time()).toBe(1)
})

it('orders observation behind an already dispatched projection even when its slot is waiting', async () => {
  const f = await fixture()
  await f.install(npc, away(npc))
  const prior = reserveOrder(f.input)
  const advance = f.lod.advanceTo(4)
  const observe = beforeObservation(f.input)
  prior.release()
  await Promise.all([advance, observe])
  expect(f.time()).toBe(4)
  expect(f.position(npc)).toBe(away(npc))
})

it('drains before an unrelated rule can check absence or move the player', async () => {
  const f = await fixture()
  await f.install(npc, away(npc))
  await f.lod.advanceTo(3)
  expect(f.time()).toBe(0)
  await executeWorldRound({ ...f.input, owner: 'enter', actorId: 'character:player' }, ({ events }) => {
    expect(currentLocation(events, npc)).toBe(away(npc))
    expect(f.time()).toBe(3)
    return {
      authority: { actorId: 'character:player' },
      events: [
        {
          eventType: 'character.moved',
          eventVersion: 1,
          data: { characterId: 'character:player', fromLocationId: 'location:room', toLocationId: away(npc) },
        },
      ],
    }
  })
  expect(await f.lod.occupantsAt(away(npc), 3)).toEqual([npc, 'character:player'])
})

it('drops withdrawn plans before replay, fences speculative snapshots and restores the settled branch', async () => {
  const f = await fixture()
  await f.install(npc, away(npc))
  await f.install(bob, away(bob))
  await f.lod.advanceTo(5)
  expect(() => assertSettled(f.root, f.address)).toThrow('尚未完成')
  registerDueEffect(f.input, {
    dueAt: 0,
    resolve: () => [{ eventType: 'observation.remove', eventVersion: 1, data: { id: npc } }],
  })
  await beforeObservation(f.input)
  expect(f.position(npc)).toBe(home(npc))
  expect(f.position(bob)).toBe(away(bob))
  expect(f.lod.potentialArrivals(away(npc))).toEqual([])
  expect(f.events().filter(row => (row.data as WorldJsonObject).op === 'habit_result')).toMatchObject([
    { data: { actorId: bob } },
  ])
  const node = await saveStoryNode(f.root, f.address, 'pack', 'settled', {})
  expect(node).toMatchObject(assertSettled(f.root, f.address))
  const fork = join(f.root, 'restored')
  restoreStoryNode(f.root, node.id, fork, node.packHash)
  const replay = new WorldStore({ readOnly: join(fork, 'world.sqlite') })
  try {
    expect(replay.readEvents(f.address)).toEqual(f.events())
    await f.lod.materializeAt(25)
    expect(replay.logicalTime(f.address)).toBe(5)
    expect(f.time()).toBe(25)
    expect(f.position(npc)).toBe(home(npc))
    expect(assertSettled(fork, f.address)).toEqual({ headSeq: node.headSeq, tick: node.tick })
  } finally {
    replay.close()
  }
})
