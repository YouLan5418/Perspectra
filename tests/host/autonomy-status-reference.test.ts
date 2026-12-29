import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WorldStore, isCommittedPrefix } from '@perspectra/core/store'
import { brandId, type WorldAddress, type WorldEventDraft } from '@perspectra/sdk/contracts'
import { autonomyCandidates, saveAutonomy } from '../../apps/host/src/editor/autonomy.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { saveRecord, worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { AutonomyRuntime } from '../../apps/host/src/runtime/autonomy-runtime.ts'
import { publicStatusChanges, StatusState } from '../../apps/host/src/gameplay/status-state.ts'
import { PublicStatusBaseline } from '../../apps/host/src/gameplay/status-window.ts'
import { AutonomyPolicy } from '../../apps/host/src/official-pack-metadata.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const npc = 'character:companion'
const trigger = { statusKey: 'festival', from: false, to: true }
function config(change: unknown, location = 'location:start') {
  return {
    characters: [{ characterId: npc, locationIds: [location], triggers: [change], opportunities: 1, interactions: [] }],
  }
}
async function festival(alwaysKnown = true) {
  const temp = mkdtempSync(join(tmpdir(), 'festival-autonomy-'))
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'pack')
  await createWorld(root, { title: '校庆', player: '学生', companion: '值日生', location: '礼堂' })
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'festival', label: '校庆开幕', type: 'boolean', initial: false, alwaysKnown },
  })
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'slot', label: '时段', type: 'string', initial: '早', options: ['早', '晚'] },
  })
  return { temp, root }
}

it('offers pending rule states without opening an unrelated broken interaction draft', async () => {
  const { root } = await festival()
  writeFileSync(join(root, 'creator-interactions.json'), '{')
  const menu = await autonomyCandidates(root, { path: ['characters', '0', 'triggers', '0', 'statusKey'] })
  expect(menu.options).toContainEqual({ id: 'festival', name: '校庆开幕' })
})

it('checks both endpoints against world types and enumerations before saving an autonomy role', async () => {
  const { root } = await festival()
  const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
  const save = (value: unknown) => saveAutonomy(root, { file: book.file, base: book.config, config: config(value) })
  await expect(save({ ...trigger, from: 0 })).rejects.toThrow(/festival.*from/)
  await expect(save({ statusKey: 'slot', to: '正午' })).rejects.toThrow(/slot.*to/)
  await expect(save({ statusKey: 'slot', from: '早', to: '晚' })).resolves.toMatchObject({
    config: config({ statusKey: 'slot', from: '早', to: '晚' }),
  })
})

it('validates an imported autonomy role against the mounted status provider at Host startup', async () => {
  const { root, temp } = await festival()
  const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
  const { directory } = await exportProject(root, join(temp, 'export'))
  writeFileSync(join(directory, book.file), JSON.stringify(config({ statusKey: 'slot', to: '正午' })))
  await expect(LensSimulation.open(directory).then(sim => sim.close())).rejects.toThrow(/slot.*to/)
})

it.each(['known', 'hidden', 'away'])(
  'nominates a remote role once only if the transition is known and permitted (%s)',
  async mode => {
    const { root, temp } = await festival(mode !== 'hidden')
    const { records } = worldRecords(root)
    const scene = records.find(r => r.kind === 'scene')!,
      actor = records.find(r => r.id === npc)!
    const room = 'location:booth'
    saveRecord(root, { kind: 'location', id: room, base: null, values: { name: '摊位' } })
    saveRecord(root, {
      kind: 'scene',
      id: scene.id,
      base: scene.values,
      values: { participantIds: ['character:player'] },
    })
    saveRecord(root, { kind: 'character', id: npc, base: actor.values, values: { initialLocationId: room } })
    saveRecord(root, {
      kind: 'scene',
      id: 'scene:booth',
      base: null,
      values: { lifecycle: 'active', locationId: room, participantIds: [npc] },
    })
    saveRule(root, {
      kind: 'event',
      base: null,
      row: {
        id: 'opening',
        type: 'festival.opening@1',
        location: 'location:start',
        trigger: 'hard',
        round: 1,
        observation: '礼堂里剪下彩带。',
        set: { key: 'festival', value: true },
      },
    })
    const book = await saveAutonomy(root, { operation: 'autonomy-enable' })
    await saveAutonomy(root, {
      file: book.file,
      base: book.config,
      config: config(trigger, mode === 'away' ? 'location:start' : room),
    })
    const { directory } = await exportProject(root, join(temp, 'export'))
    const sim = await LensSimulation.open(directory)
    try {
      const first = await sim.step({ kind: 'wait' })
      expect(first.error).toBeUndefined()
      expect((await sim.statusTruth()).public).toMatchObject({ festival: true })
      const remote = first.modelInputs?.filter(row => row.characterId === npc) ?? []
      expect(remote).toHaveLength(mode === 'known' ? 1 : 0)
      if (mode === 'known')
        expect(remote[0]!.input.context).toMatchObject({
          statusChanges: expect.arrayContaining([expect.objectContaining({ key: 'festival', from: false, to: true })]),
        })
      expect(JSON.stringify(remote)).not.toContain('礼堂里剪下彩带')
      const next = await sim.step({ kind: 'wait' })
      expect(next.error).toBeUndefined()
      expect(next.modelInputs?.some(row => row.characterId === npc) ?? false).toBe(false)
    } finally {
      await sim.close()
    }
  },
)

it('does not read a long committed history for a suffix with no relevant status change', () => {
  const source = {
    config: config(trigger),
    characterIds: [npc],
    locationIds: ['location:start'],
    definitionIds: [],
    targetIds: [],
  }
  const runtime = new AutonomyRuntime(
    AutonomyPolicy.parse(source.config, source, 'character:player'),
    source,
    'character:player',
  )
  let reads = 0
  const rows = Array.from({ length: 1024 }, (_, i) => ({
    seq: i + 1,
    eventType: 'observation.upsert',
    get data() {
      reads++
      return {}
    },
  }))
  const update = {
    seq: 1025,
    eventType: 'status.updated',
    data: { source: { kind: 'cycle' }, changes: [{ holderId: null, key: 'slot', value: '晚' }], reveals: [] },
  }
  const store = {
    readEvents: () => [...rows, update],
    readEventPrefix: () => [...rows, update],
    readEventsRange: (_address: WorldAddress, after: number) => [...rows.slice(after), update],
    head: () => ({ headSeq: update.seq }),
  } as unknown as WorldStore
  expect(runtime.dueForStatus(store, {} as WorldAddress, rows.length, { known: () => [] })).toEqual([])
  expect(reads).toBe(0)
})

it('projects each side once per role and omits unknown previous values from a batched transition', () => {
  const triggers = [trigger, { statusKey: 'booth', to: true }, { statusKey: 'attended', to: true }]
  const source = {
    config: { characters: [{ ...config(trigger).characters[0]!, triggers }] },
    characterIds: [npc],
    locationIds: ['location:start'],
    definitionIds: [],
    targetIds: [],
  }
  const policy = AutonomyPolicy.parse(source.config, source, 'character:player')
  const nominated = vi.spyOn(policy, 'due')
  const runtime = new AutonomyRuntime(policy, source, 'character:player')
  const state = new StatusState(
    {
      statuses: triggers.map(({ statusKey }) => ({
        key: statusKey,
        label: statusKey,
        type: 'boolean',
        owner: statusKey === 'attended' ? 'character' : 'public',
      })),
      operations: [],
    },
    [npc],
    [],
  )
  const initial = state.initialEvent({
    public: { festival: false, booth: false },
    characters: { [npc]: { attended: false } },
  })
  const changes = triggers.map(({ statusKey: key }) => ({
    key,
    holderId: key === 'attended' ? npc : null,
    value: true,
  }))
  const event = {
    eventType: 'status.updated',
    data: {
      source: { kind: 'cycle', cycleId: 'open' },
      changes,
      reveals: changes.map(change => ({ ...change, observerId: npc })),
    },
  }
  const rows = [
    { eventType: 'character.upsert', data: { characterId: npc, locationId: 'location:start' } },
    initial,
    event,
  ].map((row, index) => ({ ...row, seq: index + 1 }))
  const store = {
    readEvents: () => rows,
    readEventPrefix: () => rows,
    readEventsRange: () => rows.slice(2),
    head: () => ({ headSeq: rows.length }),
  } as unknown as WorldStore
  const known = vi.spyOn(state, 'known')
  expect(runtime.dueForStatus(store, {} as WorldAddress, 2, state).map(role => role.characterId)).toEqual([npc])
  // Neither public key had been disclosed. Only the to-only trigger may match. The character knows their own slot.
  expect(nominated.mock.calls[0]![0].statusTransitions).toEqual([
    { characterId: npc, seq: 3, statusKey: 'booth', to: true },
    { characterId: npc, seq: 3, statusKey: 'attended', from: false, to: true },
  ])
  expect(known).toHaveBeenCalledTimes(2)
})

const start = 'location:start'
const place = (characterId = npc, locationId = start): WorldEventDraft => ({
  eventType: 'character.upsert',
  eventVersion: 1,
  data: { characterId, locationId },
})
function update(value: boolean, disclose = false, key = 'festival', observer = npc): WorldEventDraft {
  const change = { key, holderId: null, value }
  return {
    eventType: 'status.updated',
    eventVersion: 1,
    data: {
      source: { kind: 'cycle', cycleId: 'opening' },
      changes: [change],
      reveals: disclose ? [{ ...change, observerId: observer }] : [],
    },
  }
}
function history() {
  const store = new WorldStore(':memory:')
  onTestFinished(() => store.close())
  const main: WorldAddress = {
    tenantId: brandId('tenant:festival', 'TenantId'),
    worldId: brandId('world:festival', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
  store.createBranch(main)
  const append = async (events: WorldEventDraft[], address = main) => {
    const head = store.head(address)
    const id = address.branchId + ':' + head.tick
    await store.commitRound({
      address,
      transactionId: brandId('tx:' + id, 'TransactionId'),
      roundId: brandId('round:' + id, 'InteractionRoundId'),
      expectedHeadSeq: head.headSeq,
      expectedTick: head.tick,
      nextTick: head.tick + 1,
      events,
      outbox: [],
      correlationId: id,
    })
    return head.headSeq
  }
  function due(runtime: AutonomyRuntime, state: StatusState, afterSeq: number, address = main) {
    return WorldStore.withEventReadCache(async () => {
      const before = store.readEventPrefix(address)
      expect(isCommittedPrefix(before)).toBe(true)
      const roles = runtime.dueForStatus(store, address, afterSeq, state)
      expect(store.readEventPrefix(address)).toBe(before)
      return roles.map(r => r.characterId)
    })
  }
  return { append, due, store, main }
}
function subscription(alwaysKnown: boolean, additional?: string) {
  const characters = config(trigger).characters
  if (additional)
    characters.push({ ...characters[0]!, characterId: additional, triggers: [{ ...trigger, statusKey: 'booth' }] })
  const source = {
    config: { characters },
    characterIds: characters.map(c => c.characterId),
    locationIds: [start],
    definitionIds: [],
    targetIds: [],
  }
  const runtime = new AutonomyRuntime(
    AutonomyPolicy.parse(source.config, source, 'character:player'),
    source,
    'character:player',
  )
  const state = new StatusState(
    {
      statuses: (additional ? ['festival', 'booth'] : ['festival']).map(key => ({
        key,
        label: key,
        type: 'boolean',
        owner: 'public',
        alwaysKnown,
        locations: [start],
      })),
      operations: [],
    },
    source.characterIds,
    [],
  )
  return { runtime, state }
}

it('reports a previously hidden change on reconfirmation without waking the role again', async () => {
  const { runtime, state } = subscription(false)
  const { store, main, append, due } = history()
  await append([place(), update(false, true)])
  const hidden = await append([update(true)])
  expect(await due(runtime, state, hidden)).toEqual([])
  await append([{ eventType: 'action.resolved', eventVersion: 1, data: { actorId: npc, actionType: 'speak' } }])
  const before = store.readEventPrefix(main)
  expect(state.known(before, npc)).toMatchObject([{ value: false, current: false }])
  const reveal = state.activityEvent(
    before,
    'fair',
    npc,
    { changes: [], reveals: [{ key: 'festival', holderId: null, observerId: npc }] },
    [npc],
  )
  const afterAction = await append([reveal])
  expect(await due(runtime, state, afterAction)).toEqual([])
  const events = store.readEventPrefix(main)
  const baseline = new PublicStatusBaseline().read(events, npc)
  expect(publicStatusChanges(state, baseline, npc, state.known(events, npc))).toEqual([
    { key: 'festival', label: 'festival', from: false, to: true },
  ])
})

it('bounds evidence reads for subscribed updates without retaining intermediate views in the store', async () => {
  const { runtime, state } = subscription(true)
  const { append, due } = history()
  const known = vi.spyOn(state, 'known')
  const noise = Array.from({ length: 96 }, (_, index) => ({
    eventType: 'fixture.unrelated',
    eventVersion: 1,
    data: { index },
  }))
  await append([place(), update(false), ...noise])
  const first = await append([update(true), update(false), update(true), ...noise.slice(0, 2)])
  expect(await due(runtime, state, first)).toEqual([npc])
  const second = await append([update(false), update(true), noise[0]!])
  expect(await due(runtime, state, second)).toEqual([npc])
  expect(known.mock.calls).toHaveLength(6)
  for (const [rows] of known.mock.calls) {
    expect(isCommittedPrefix(rows)).toBe(false)
    expect(rows.length).toBeLessThanOrEqual(5)
  }
})

it('rechecks evidence on diverging branches, older watermarks and shorter restored histories', async () => {
  const { runtime, state } = subscription(false)
  const { append, due, store, main } = history()
  await append([place(), update(false, true)])
  const child = { ...main, branchId: brandId('branch:fork', 'BranchId') }
  store.forkBranch(main, child, 2)
  const first = await append([update(true, true), update(false, true)])
  expect(await due(runtime, state, first)).toEqual([npc])
  await append([update(true, true), update(false)], child)
  const fork = await append([update(true, true)], child)
  expect(await due(runtime, state, fork, child)).toEqual([])
  expect(await due(runtime, state, 2, child)).toEqual([npc])
  const next = await append([update(true, true)])
  expect(await due(runtime, state, next)).toEqual([npc])
  const replaced = history()
  await replaced.append([place(), update(false, true), place(), place(), place()])
  const sameLength = await replaced.append([update(true, true)])
  expect(await replaced.due(runtime, state, sameLength)).toEqual([npc])
  const restored = history()
  await restored.append([place(), update(false)])
  const from = await restored.append([update(true, true)])
  expect(await restored.due(runtime, state, from)).toEqual([])
})

it('keeps subscriptions of absent roles and consults location at each transition boundary', async () => {
  const other = 'character:helper'
  const { runtime, state } = subscription(false, other)
  const { append, due } = history()
  await append([place(), place(other, 'location:away'), update(false, true)])
  const first = await append([update(false, true, 'booth', other), update(true, true)])
  expect(await due(runtime, state, first)).toEqual([npc])
  const second = await append([place(other), update(true, true, 'booth', other)])
  expect(await due(runtime, state, second)).toEqual([other])
  const third = await append([
    place(other, 'location:away'),
    update(false, true, 'booth', other),
    update(true, true, 'booth', other),
    place(other),
  ])
  expect(await due(runtime, state, third)).toEqual([])
})

function stepSubscription(alwaysKnown = true) {
  const role = config({ statusKey: 'festival', from: 0, to: 2 }).characters[0]!
  role.triggers.push({ statusKey: 'festival', to: 0 })
  const source = {
    config: { characters: [role] },
    characterIds: [npc],
    locationIds: [start],
    definitionIds: [],
    targetIds: [],
  }
  const policy = AutonomyPolicy.parse(source.config, source, 'character:player')
  const nominated = vi.spyOn(policy, 'due')
  const runtime = new AutonomyRuntime(policy, source, 'character:player')
  const field = { key: 'festival', label: '进度', type: 'number', owner: 'public', alwaysKnown, locations: [start] }
  const state = new StatusState({ statuses: [field], operations: [] }, [npc], [])
  const { store, main, append, due } = history()
  function batch(values: number[], disclose = false) {
    const slot = { key: field.key, holderId: null }
    return state.activityEvent(
      store.readEventPrefix(main),
      'fair',
      npc,
      {
        changes: values.map(value => ({ ...slot, value })),
        reveals: disclose ? [{ ...slot, observerId: npc }] : [],
      },
      [npc],
    )
  }
  return { append, batch, nominated, due: (after: number) => due(runtime, state, after) }
}

it('ignores intermediate writes that restore a slot in the same status event', async () => {
  const { append, batch, due } = stepSubscription()
  await append([place(), batch([0])])
  const before = await append([batch([1, 0])])
  expect(await due(before)).toEqual([])
})

it('compares the final write in a status event to its committed predecessor', async () => {
  const { append, batch, due, nominated } = stepSubscription()
  await append([place(), batch([0])])
  const before = await append([batch([1, 2])])
  expect(await due(before)).toEqual([npc])
  expect(nominated.mock.calls[0]![0].statusTransitions).toEqual([
    { characterId: npc, seq: before + 1, statusKey: 'festival', from: 0, to: 2 },
  ])
})

it('keeps separate event boundaries within one round, including visibility and location changes', async () => {
  const { append, batch, due, nominated } = stepSubscription(false)
  await append([place(), batch([0], true)])
  const hidden = await append([batch([1, 2])])
  expect(await due(hidden)).toEqual([])
  const away = await append([place(npc, 'location:away'), batch([1, 0], true), place()])
  expect(await due(away)).toEqual([])
  const back = await append([batch([1, 2], true), batch([1, 0], true)])
  expect(await due(back)).toEqual([npc])
  expect(nominated.mock.calls[0]![0].statusTransitions).toEqual([
    { characterId: npc, seq: back + 1, statusKey: 'festival', from: 0, to: 2 },
    { characterId: npc, seq: back + 2, statusKey: 'festival', from: 2, to: 0 },
  ])
})
