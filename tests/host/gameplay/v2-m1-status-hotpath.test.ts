import { expect, it } from 'vitest'
import { itemIsReachable } from '@perspectra/core'
import {
  currentEntityState,
  currentLocation,
  RulebookRegistry,
  type RulebookEvent,
  type RulebookResolver,
} from '@perspectra/core/kernel'
import { withDrafts } from '@perspectra/core/store'
import { extendCommitted } from '../../../packages/core/src/store/event-read-scope.ts'
import { pauseRounds, StatusState } from '../../../apps/host/src/gameplay/status-state.ts'
import { statusPlaceView } from '../../../apps/host/src/gameplay/world-view.ts'
import { WorldAdapters } from '../../../apps/host/src/runtime/world-adapters.ts'
import { frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

const actor = 'character:player'
const health = { key: 'health', holderId: actor, value: 5 }
const day = { key: 'day', holderId: null, value: 1 }
const initial = {
  changes: [health, day],
  reveals: [{ ...health, observerId: actor }],
}
const update = (holderId: string, value: number): RulebookEvent => ({
  eventType: 'status.updated',
  data: { changes: [{ ...health, holderId, value }], reveals: [] },
})
const committed = (events: RulebookEvent[]) => extendCommitted([], events as Parameters<typeof extendCommitted>[1])
function modules() {
  const state = (status: Record<string, unknown>) =>
    new StatusState({ statuses: [{ type: 'number', ...status }], operations: [] }, [actor], [])
  return {
    body: state({ key: 'health', label: '体力', owner: 'character' }),
    calendar: state({ key: 'day', label: '日期', owner: 'public', alwaysKnown: true }),
  }
}

it('isolates module keys while retaining every holder of a declared key for save validation', () => {
  const { body, calendar } = modules()
  const base = committed([{ eventType: 'status.updated', data: initial }])
  const damaged = update('character:missing', 3)
  for (const events of [[...base, damaged], committed([...base, damaged]), withDrafts(base, [damaged])]) {
    expect(body.truth(events)).toEqual({
      public: {},
      characters: { [actor]: { health: 5 }, 'character:missing': { health: 3 } },
    })
    expect(() => body.validateSnapshot(events)).toThrow('状态存档含未声明的角色')
    expect(calendar.truth(events)).toEqual({ public: { day: 1 }, characters: {} })
    expect(() => calendar.validateSnapshot(events)).not.toThrow()
    expect(body.known(events, actor)).toEqual([{ ...health, label: '体力', current: true }])
    expect(calendar.known(events, actor)).toEqual([{ ...day, label: '日期', current: true }])
  }
})

it('shares the committed status fold across modules and replays only the draft suffix', () => {
  const { body, calendar } = modules()
  let reads = 0
  const base = committed([
    {
      eventType: 'status.updated',
      get data() {
        reads++
        return initial
      },
    },
  ])
  body.validateSnapshot(base)
  expect(reads).toBe(1)
  const draft = update(actor, 2)
  const staged = withDrafts(base, [draft])
  for (const events of [base, staged]) {
    calendar.validateSnapshot(events)
    body.validateSnapshot(events)
    expect(calendar.known(events, actor)).toEqual([{ ...day, label: '日期', current: true }])
    expect(body.known(events, actor)).toEqual([{ ...health, label: '体力', current: events === base }])
    const value = events === base ? 5 : 2
    expect(body.truth(events).characters[actor]?.health).toBe(value)
    const result = body.activityEvent(
      events,
      'rest',
      actor,
      {
        changes: [],
        reveals: [{ observerId: actor, holderId: actor, key: 'health' }],
      },
      [actor],
    )
    expect(result.data).toMatchObject({ reveals: [{ ...health, observerId: actor, value }] })
  }
  expect(reads).toBe(1)
  expect(body.truth(base).characters[actor]?.health).toBe(5)
})

it('routes ordinary and activity rules through the same outer role permissions and preserves legacy precedence', () => {
  const { manifest } = frozenInteractionWorld()
  const core = new RulebookRegistry()
  const rules = (): RulebookResolver => ({
    affordances: () => [],
    resolve: () => {
      throw new Error('装配时不应执行操作')
    },
  })
  const base = rules(),
    status = rules(),
    ordinary = rules(),
    activity = rules(),
    role = rules()
  core.register('builtin:speak-move', 2, base)
  const adapters = new WorldAdapters({
    manifest,
    address: manifest.address,
    playerId: manifest.playerBindings[0]!.characterId,
    worldPath: ':memory:',
    statusHistory: () => [],
    coreRules: () => core,
  })
  expect(adapters.rulebooks(':memory:')).toBe(core)
  const legacy = [{ ...day, label: '日期', current: true }]
  const native = [
    { ...day, value: 9, label: '天数', current: true },
    { ...health, label: '体力', current: true },
  ]
  Object.assign(adapters, {
    status: {
      known: () => legacy,
      resolver: (prior: RulebookResolver) => {
        expect(prior).toBe(base)
        return status
      },
    },
  })
  expect(adapters.known([], actor)).toBe(legacy)
  const activities = new RulebookRegistry(),
    roles = new RulebookRegistry()
  activities.register('builtin:speak-move', 2, activity)
  roles.register('builtin:speak-move', 2, role)
  const selected: RulebookResolver[] = []
  Object.assign(adapters, {
    native: {
      known: () => native,
      resolver: (prior: RulebookResolver, options: { permissions: (rules: RulebookResolver) => RulebookResolver }) => {
        expect(prior).toBe(status)
        const bound = options.permissions(ordinary)
        expect(bound).toBe(role)
        return bound
      },
    },
    activity: {
      rulebooks: (prior: RulebookResolver, include: boolean, fallback: RulebookResolver) => {
        expect(prior).toBe(status)
        expect(fallback).toBe(include ? ordinary : status)
        selected.push(fallback)
        return activities
      },
    },
    autonomy: {
      rulebooks: (prior: RulebookResolver) => {
        expect(prior).toBe(activity)
        return roles
      },
    },
  })
  expect(adapters.rulebooks(':memory:')).toBe(roles)
  expect(adapters.rulebooks(':memory:', false)).toBe(roles)
  expect(selected).toEqual([ordinary, status])
  expect(adapters.known([], actor)).toEqual([legacy[0], native[1]])
  adapters.status = undefined
  expect(adapters.known([], actor)).toBe(native)
})

it('keeps pause sequence numbers across both turn formats and ignores malformed new records', () => {
  const legacy = (seq: number, pause: boolean) => ({
    eventType: 'status.updated',
    seq,
    data: { source: { kind: 'round', round: seq - 1, pause }, changes: [], reveals: [] },
  })
  const turn = (seq: number, round: number | string, pause: boolean | number) => ({
    eventType: 'player-turn.recorded',
    seq,
    data: { round, pause },
  })
  expect(pauseRounds([legacy(2, true), legacy(3, false), turn(4, 3, true), turn(5, '4', true), turn(6, 5, 1)])).toEqual(
    [
      { seq: 2, round: 1 },
      { seq: 4, round: 3 },
    ],
  )
})

it('matches per-item replay for long histories with constant passes over the prefix', () => {
  const ids = Array.from({ length: 48 }, (_, i) => 'item:' + i)
  let reads = 0
  const events: RulebookEvent[] = [
    { eventType: 'character.upsert', data: { characterId: actor, locationId: 'hall' } },
    ...ids.map((entityId, i) => ({
      eventType: 'entity.upsert',
      data: { entityId, kind: 'book', locationId: i % 2 ? 'hall' : 'room' },
    })),
    ...Array.from({ length: 512 }, () => ({
      eventType: 'note',
      get data() {
        reads++
        return null
      },
    })),
    { eventType: 'entity.taken', data: { entityId: 'item:1', characterId: actor, fromLocationId: 'hall' } },
    { eventType: 'entity.taken', data: { entityId: 'item:2', characterId: 'friend', fromLocationId: 'room' } },
    { eventType: 'character.moved', data: { characterId: actor, toLocationId: 'room' } },
  ]
  const requested = ['missing', ...ids.reverse(), 'item:1']
  const expected = {
    locationId: currentLocation(events, actor),
    items: requested.flatMap(id => {
      const item = currentEntityState(events, id)
      return item && itemIsReachable(events, actor, id, []) ? [item] : []
    }),
  }
  reads = 0
  expect(statusPlaceView(events, actor, requested)).toEqual(expected)
  expect(reads).toBeLessThanOrEqual(2 * 512)
})
