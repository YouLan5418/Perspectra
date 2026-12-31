import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { WorldStore } from '@perspectra/core/store'
import { defineGameplay, defineOperation, type GameplayCycleEndInput, type GameplayEffect } from '@perspectra/sdk'
import type { StateReference, StatusDefinition, WorldJsonObject } from '@perspectra/sdk/contracts'
import { createGameplayRuntime } from '../../../apps/host/src/gameplay/index.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

const player = 'character:player'
const readerId = 'campus:booth'
const call = 'campus:visit'
type Empty = Record<string, never>
const empty = { type: 'object', properties: {}, required: [], additionalProperties: false } as const
const day = { scope: 'world', key: 'day', version: 1, type: 'number', access: 'read-write' } as const
const supplies = { scope: 'character', key: 'supplies', version: 1, type: 'number', access: 'read-write' } as const
const secret = { scope: 'world', key: 'secret', version: 1, type: 'number', access: 'read' } as const
const target = (key: string, owner: StatusDefinition['owner'], proposers: readonly string[]): StatusDefinition => ({
  key,
  owner,
  type: 'number',
  label: key,
  schema: { type: 'number', minimum: 0, maximum: 7 },
  alwaysKnown: key !== 'secret',
  bar: false,
  playerTruth: key === 'secret',
  proposers,
})
function owner(start = 1, proposers: readonly string[] = [readerId]) {
  return defineGameplay<WorldJsonObject, Empty, null>()({
    id: 'campus:calendar',
    version: '1',
    dataVersion: 1,
    configSchema: empty,
    requiredServices: ['status'],
    operations: [],
    states: [
      target('day', 'public', proposers),
      target('secret', 'public', []),
      target('supplies', 'character', proposers),
    ],
    initializeState: ({ characterIds }) => ({
      public: { day: start, secret: 6 },
      characters: Object.fromEntries(characterIds.map(id => [id, { supplies: id === player ? 3 : 4 }])),
    }),
  })
}
function consumer(
  stateReferences: readonly StateReference[],
  resolve: (state: WorldJsonObject, truth: unknown) => readonly GameplayEffect[] = () => [],
) {
  const visit = defineOperation<WorldJsonObject>()<Empty, null>({
    id: call,
    argumentSchema: empty,
    resultSchema: { type: 'null', nullable: true },
    resolve: input => ({ status: 'accepted', outcome: null, effects: resolve(input.state, input.truth) }),
  })
  return defineGameplay<WorldJsonObject, Empty, null>()({
    id: readerId,
    version: '1',
    dataVersion: 1,
    configSchema: empty,
    requiredServices: ['status'],
    operations: [visit],
    stateReferences,
  })
}
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'state-bindings-'))
  const path = join(root, 'world.sqlite')
  const app = new WorldApplication({
    worldPath: path,
    sessionPath: join(root, 'sessions.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  onTestFinished(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  app.activate(world)
  const { address } = world.manifest
  const scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({ scope, address })
  const game = await createGameplayRuntime(app, { scope, address, engine, availableServices: ['status'] })
  const events = () => {
    const store = new WorldStore(path)
    try {
      return store.readEvents(address)
    } finally {
      store.close()
    }
  }
  return {
    game,
    engine,
    events,
    run: () => game.executePlayer(world.manifest.playerBindings[0]!.principalId, call, {}),
  }
}

it('shares one frozen owner snapshot per cycle and projects imported values for each observer', async () => {
  const { game, engine } = await fixture()
  const snapshots = new Set<object>()
  const cycles: GameplayCycleEndInput<WorldJsonObject>[] = []
  game.register(
    {
      ...owner(),
      projectState: ({ actorId, state }) => {
        snapshots.add(state)
        return { actorId, supplies: state.characters[actorId]!.supplies! }
      },
      onCycleEnd: () => [],
    },
    {},
  )
  game.register(
    {
      ...consumer([day, supplies, secret]),
      onCycleEnd: input => {
        cycles.push(input)
        return []
      },
    },
    {},
  )
  await game.initialize()
  const request = engine.beginRequest()
  try {
    expect((await request.runCycle(async () => {})).status).toBe('completed')
  } finally {
    request.close()
  }
  expect(snapshots.size).toBe(1)
  expect(Object.isFrozen([...snapshots][0])).toBe(true)
  expect(cycles).toHaveLength(1)
  expect(cycles[0]!.state.public).toEqual({})
  expect(cycles[0]!.actors[player]).toEqual({ day: 1, supplies: 3 })
  expect(cycles[0]!.actors['character:npc']).toEqual({ day: 1, supplies: 4 })
  expect(JSON.stringify(cycles)).not.toContain('secret')
})

it('checks main and afterAction proposals together without charging an address twice', async () => {
  const f = await fixture()
  const observed: unknown[] = []
  f.game.register(owner(), {})
  f.game.register(
    {
      ...consumer([day], () => [effect('day', 2)]),
      afterAction: ({ before, candidate }) => {
        observed.push([before.day, candidate.day])
        return [effect('day', 3)]
      },
    },
    {},
  )
  await f.game.initialize()
  const before = f.events()
  await expect(f.run()).rejects.toThrow(/GAMEPLAY_STATE_CONFLICT.*world.day.*campus:booth/)
  expect(observed).toEqual([[1, 2]])
  expect(f.events()).toEqual(before)
})
it('keeps proposal-only fields out of offer/resolve knowledge and removes bindings with a disposed owner', async () => {
  const f = await fixture()
  const seen: WorldJsonObject[] = []
  const dispose = f.game.register(owner(), {})
  f.game.register(
    consumer(
      [
        { ...day, access: 'propose' },
        { ...supplies, access: 'read' },
      ],
      s => {
        seen.push(s)
        return [effect('day', 2)]
      },
    ),
    {},
  )
  await f.game.initialize()
  expect((await f.run()).status).toBe('accepted')
  expect(seen).toEqual([{ supplies: 3 }])
  const before = f.events()
  dispose()
  await expect(f.run()).rejects.toThrow()
  expect(seen.at(-1)).toEqual({})
  expect(f.events()).toEqual(before)
  expect(() => f.game.register(owner(), {})).toThrow(/assembly/)
})
it('does not reveal a hidden holder value just because an approved module proposed it', async () => {
  const f = await fixture()
  const def = owner()
  f.game.register(
    { ...def, states: def.states!.map(row => (row.key === 'supplies' ? { ...row, alwaysKnown: false } : row)) },
    {},
  )
  const actors: WorldJsonObject[] = []
  f.game.register(
    consumer([supplies], state => {
      actors.push(state)
      return [effect('supplies', 2, player)]
    }),
    {},
  )
  await f.game.initialize()
  const before = f.events().length
  expect((await f.run()).status).toBe('accepted')
  // Genesis tells each holder its own initial value. An unseen change makes it stale, not erased.
  expect(f.game.known(f.events(), player).filter(k => k.key === 'supplies')).toMatchObject([
    { holderId: player, value: 3, current: false },
  ])
  expect((await f.run()).status).toBe('accepted')
  expect(actors).toEqual([{ supplies: 3 }, {}])
  expect(f.game.truth(f.events()).characters[player]).toEqual({ supplies: 2 })
  expect(
    f
      .events()
      .slice(before)
      .find(e => e.eventType === 'status.updated')?.data,
  ).toMatchObject({ reveals: [], source: { kind: 'operation', operation: call, actorId: player } })
})
it('rejects a proposal that the actual owner reserves for an activity', async () => {
  const f = await fixture()
  const def = owner()
  f.game.register(
    { ...def, states: def.states!.map(row => (row.key === 'day' ? { ...row, activities: ['exam'] } : row)) },
    {},
  )
  f.game.register(
    consumer([day], () => [effect('day', 2)]),
    {},
  )
  await f.game.initialize()
  const before = f.events()
  await expect(f.run()).rejects.toThrow()
  expect(f.events()).toEqual(before)
})
it('rechecks owner invariants on the candidate even when a different module submitted the change', async () => {
  const f = await fixture()
  f.game.register(
    {
      ...owner(),
      validateState: state => {
        if (state.public.day === 2) throw new Error('closed')
      },
    },
    {},
  )
  f.game.register(
    consumer([day], () => [effect('day', 2)]),
    {},
  )
  await f.game.initialize()
  const before = f.events()
  await expect(f.run()).rejects.toThrow()
  expect(f.events()).toEqual(before)
})

const effect = (key: string, value: number, holderId: string | null = null): GameplayEffect => ({
  kind: 'status',
  changes: [{ key, value, holderId }],
  reveals: [],
})

it('binds by owner at seal in either registration order, isolates worlds, and only imports live actor evidence', async () => {
  const one = await fixture(),
    two = await fixture()
  const seen: unknown[] = []
  const refs: StateReference[] = [day, supplies, secret]
  const work = consumer(refs, (state, truth) => {
    seen.push({ state, truth })
    return [effect('day', Number(state.day) + 1), effect('supplies', 2, player)]
  })
  one.game.register(work, {})
  one.game.register(owner(), {})
  two.game.register(owner(4), {})
  two.game.register(work, {})
  refs.length = 0
  await one.game.initialize()
  await two.game.initialize()
  const before = one.events().length
  expect((await one.run()).status).toBe('accepted')
  expect((await two.run()).status).toBe('accepted')
  expect(seen.map(x => (x as { state: unknown }).state)).toEqual([
    { day: 1, supplies: 3 },
    { day: 4, supplies: 3 },
  ])
  expect(JSON.stringify(seen)).not.toContain('secret')
  expect(one.game.truth(one.events()).public).toEqual({ day: 2, secret: 6 })
  expect(two.game.truth(two.events()).public).toEqual({ day: 5, secret: 6 })
  expect(one.game.truth(one.events()).characters[player]).toEqual({ supplies: 2 })
  expect(one.game.truth(one.events()).characters['character:npc']).toEqual({ supplies: 4 })
  expect(
    one
      .events()
      .slice(before)
      .filter(e => e.eventType === 'status.updated'),
  ).toHaveLength(1)
})

it.each([
  ['missing', { ...day, key: 'missing' }],
  ['scope', { ...day, scope: 'character' }],
  ['type', { ...day, type: 'string' }],
  ['grant', day],
] as const)('rejects %s without initializing a world', async (kind, ref) => {
  const f = await fixture()
  const before = f.events()
  f.game.register(owner(1, kind === 'grant' ? [] : [readerId]), {})
  f.game.register(consumer([ref]), {})
  await expect(f.game.initialize()).rejects.toThrow(/campus:booth.*(day|missing)/)
  expect(f.events()).toEqual(before)
})

it.each([[day, day], [{ ...day, version: 2 }], [{ ...day, access: 'all' }], [{ ...day, extra: 'unknown' }]])(
  'checks the reference wire format before attaching %#',
  async (...refs) => {
    const f = await fixture()
    expect(() => f.game.register(consumer(refs as StateReference[]), {})).toThrow(/STATE_REFERENCE/)
  },
)

it.each([
  ['read-only', [{ ...day, access: 'read' }], [effect('day', 4)]],
  ['holder', [supplies], [effect('supplies', 0, 'character:npc')]],
  ['schema', [day, supplies], [effect('day', 2), effect('supplies', 99, player)]],
  ['conflict', [day], [effect('day', 2), effect('day', 3)]],
  [
    'reveal',
    [day],
    [
      {
        kind: 'status',
        changes: [{ holderId: null, key: 'day', value: 2 }],
        reveals: [{ holderId: null, key: 'day', observerId: player, value: 2 }],
      },
    ],
  ],
] as [string, StateReference[], GameplayEffect[]][])('rejects %s proposals atomically', async (_, refs, effects) => {
  const f = await fixture()
  f.game.register(owner(), {})
  f.game.register(
    consumer(refs, () => effects),
    {},
  )
  await f.game.initialize()
  const before = f.events()
  await expect(f.run()).rejects.toThrow()
  expect(f.events()).toEqual(before)
})
