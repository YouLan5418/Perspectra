import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { brandId, type WorldEventDraft, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { expect, it, onTestFinished, vi } from 'vitest'
import { EnvironmentFacts } from '../../apps/host/src/simulation/environment/facts.ts'
import { EnvironmentStream } from '../../apps/host/src/simulation/environment/stream.ts'
import type { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const address = {
  tenantId: brandId('tenant:test', 'TenantId'),
  worldId: brandId('world:test', 'WorldId'),
  branchId: brandId('branch:main', 'BranchId'),
}
const step = { branch: 'main', stepId: 's1' }
const alice = brandId('character:alice', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const fault = (code: string) => expect.objectContaining({ diagnostic: expect.objectContaining({ code }) })
const event = (eventType: string, data: WorldJsonValue): WorldEventDraft => ({ eventType, eventVersion: 1, data })
const observation = (id: string, observerId: string, content: WorldJsonValue) =>
  event('observation.upsert', { id, value: { observerId, content, actionId: 'internal' } })
const status = (value: number) =>
  event('status.updated', {
    changes: [
      { holderId: null, key: 'time', value },
      { holderId: alice, key: 'mood', value },
    ],
    reveals: [],
  })
const activity = (id: string, operation: string, count = 0) =>
  event('activity.updated', {
    activityKey: 'study',
    operation,
    state: {
      id,
      ...(operation === 'suspend' ? { suspendedTurn: alice } : {}),
      game: {
        active: operation !== 'suspend' && operation !== 'end',
        public: { variables: { count } },
        private: { [alice]: { variables: { hint: 'private' } } },
        internal: {},
      },
    },
  })

function fixture() {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'env-facts-'))
  const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
  store.createBranch(address)
  onTestFinished(() => {
    store.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  })
  const sim = { previewRuntime: { address, dataDirectory } } as LensSimulation
  function open(starts?: ReturnType<EnvironmentFacts['origins']>) {
    const stream = new EnvironmentStream(
      'instance',
      new Map([
        [alice, undefined],
        [bob, undefined],
      ]),
    )
    const facts = new EnvironmentFacts(sim, stream, starts)
    onTestFinished(() => facts.close())
    return { facts, stream }
  }
  async function commit(...events: WorldEventDraft[]) {
    const { headSeq, tick } = store.head(address)
    const transactionId = brandId('transaction:' + tick, 'TransactionId')
    await store.commitRound({
      address,
      transactionId,
      roundId: brandId('round:shared', 'InteractionRoundId'),
      expectedHeadSeq: headSeq,
      expectedTick: tick,
      nextTick: tick + 1,
      events,
      outbox: [],
      correlationId: transactionId,
    })
    return transactionId
  }
  return { store, commit, open }
}

it('publishes only live grants in source order and maps each verified transaction until sealing', async () => {
  const { store, commit, open } = fixture()
  await commit(event('character.created', { characterId: alice }), observation('old', alice, 'before'))
  const { facts, stream } = open()
  const speech = { scope: 'direct', text: '私信', addresseeIds: [alice] }
  const first = await commit(
    observation('z', bob, 'replaced'),
    observation('old', bob, 'removed'),
    event('observation.remove', { id: 'old' }),
    observation('z', alice, 'first'),
    observation('a', alice, { status: 'accepted', speech }),
  )
  const second = await commit(event('world.tick-advanced', {}))
  const ranges = vi.spyOn(WorldStore.prototype, 'readEventsRange')
  try {
    facts.sync(step)
    facts.sync(step)
    expect(ranges.mock.calls).toEqual([[address, 2, 8]])
  } finally {
    ranges.mockRestore()
  }
  expect(stream.result().entries).toMatchObject([
    { kind: 'frame.committed', frame: 1, transactionId: first, tick: 2, baseHeadSeq: 2, headSeq: 7 },
    { kind: 'frame.committed', frame: 2, transactionId: second, tick: 3, baseHeadSeq: 7, headSeq: 8 },
  ])
  expect(facts.frameOf(first)).toBe(1)
  expect(facts.frameOf(second)).toBe(2)
  expect(stream.observe(bob).deliveries).toEqual([])
  const rows = new CharacterViewBuilder(store).rebuildAt(address, alice, 7).observations
  const authorized = [...rows]
    .sort((a, b) => a.sourceSeq - b.sourceSeq)
    .map(row => ({ source: 'observation', content: (row.value as { content: WorldJsonValue }).content }))
  expect(stream.observe(alice).deliveries).toEqual([...authorized, { source: 'message', content: speech }])
  facts.sealed()
  expect(facts.frameOf(first)).toBeUndefined()
  expect(facts.frameOf(second)).toBeUndefined()
})

it('does not publish observations or advance past an unverified transaction', async () => {
  const { store, commit, open } = fixture()
  const { facts, stream } = open()
  const previous = await commit(event('world.tick-advanced', {}))
  const verified = store.committedRound(address, previous)
  const id = await commit(observation('one', alice, 'pending'))
  const lookup = vi
    .spyOn(WorldStore.prototype, 'committedRound')
    .mockReturnValueOnce(verified)
    .mockReturnValueOnce(undefined)
  try {
    expect(() => facts.sync(step)).toThrow(fault('FRAME_DISCONTINUITY'))
  } finally {
    lookup.mockRestore()
  }
  expect(facts.frameOf(id)).toBeUndefined()
  expect(facts.frameOf(previous)).toBe(1)
  expect(facts.head.headSeq).toBe(1)
  expect(stream.lastEntry).toBe(1)
  expect(stream.observe(alice).deliveries).toEqual([])
})

it('pages interval events and net state changes across ack and continued execution, including a restored base', async () => {
  const { commit, open } = fixture()
  await commit(status(0))
  const { facts, stream } = open()
  await commit(status(1), activity('one', 'start'))
  await commit(status(2), activity('one', 'update', 4))
  facts.sync(step)
  const handle = { instance: 'instance', generation: 1, revision: 1, branch: 'main', ...facts.head }
  const range = { handle, afterFrame: 0, throughFrame: 2 }
  const whole = facts.diff(range)
  expect(whole.events.map(e => e.seq)).toEqual([2, 3, 4, 5])
  expect(whole.changes).toMatchObject([
    { ref: { scope: 'world', key: 'time' }, before: { value: 0 }, after: { value: 2 } },
    { ref: { scope: 'character', holderId: alice }, before: { value: 0 }, after: { value: 2 } },
    { ref: { scope: 'activity', area: 'shared' }, before: { availability: 'missing' }, after: { value: 4 } },
    { ref: { scope: 'activity', area: 'private', holderId: alice }, after: { value: 'private' } },
  ])
  const first = facts.diff({ ...range, limit: 2 })
  expect(first.events).toHaveLength(2)
  facts.sealed()
  stream.ack(stream.append({ kind: 'round.sealed', step, headSeq: facts.head.headSeq }))
  await commit(status(3), activity('one', 'end'))
  facts.sync({ ...step, stepId: 's2' })
  expect(facts.diff(range)).toEqual(whole)
  expect(facts.diff({ ...range, afterFrame: 1 }).events.map(e => e.seq)).toEqual([4, 5])
  expect(facts.diff({ ...range, afterFrame: 2 })).toMatchObject({ events: [], changes: [], more: false })
  expect(() => facts.diff({ ...range, throughFrame: 4 })).toThrow(fault('INVALID_RANGE'))
  expect(() => facts.diff({ ...range, throughFrame: 1, after: first.cursor })).toThrow(fault('INVALID_CURSOR'))
  expect(() => facts.diff({ ...range, after: stream.result().cursor })).toThrow(fault('INVALID_CURSOR'))
  const rows = [...first.events, ...first.changes]
  let page = first
  for (let index = 0; index < 6; index++) {
    expect(page.more).toBe(true)
    page = facts.diff({ ...range, after: page.cursor, maxBytes: 1 })
    expect(page.events.length + page.changes.length).toBe(1)
    rows.push(...page.events, ...page.changes)
  }
  expect(page.more).toBe(false)
  expect(rows).toEqual([...whole.events, ...whole.changes])
})

it('retains only active and suspended activity bindings across restore and same-step restarts', async () => {
  const { commit, open } = fixture()
  const { facts } = open()
  await commit(activity('old', 'start'), activity('old', 'end'))
  facts.sync(step)
  expect(facts.origins()).toEqual([])
  await commit(activity('new', 'start'), activity('new', 'suspend'))
  facts.sync(step)
  expect(facts.origins()).toEqual([['study', 'new', 's1', 2]])
  expect(facts.opened('study', 'old')).toBeUndefined()
  expect(() => open([['study', 'old', 's1', 1]])).toThrow(fault('SNAPSHOT_CORRUPT'))
  const restored = open(facts.origins()).facts
  await commit(activity('new', 'resume'))
  restored.sync({ ...step, stepId: 's2' })
  expect(restored.opened('study', 'new')).toEqual({ openedAt: 's1', occurrence: 2 })
  await commit(activity('new', 'end'))
  restored.sync({ ...step, stepId: 's2' })
  expect(restored.origins()).toEqual([])
})
