import { extendCommitted } from '../../../packages/core/src/store/event-read-scope.ts'
import { describe, expect, it } from 'vitest'
import type { RulebookEvent } from '@perspectra/core/kernel'
import { StatusState } from '../../../apps/host/src/gameplay/status-state.ts'

const ids = ['character:player', 'character:friend']
const spawn = (characterId: string, locationId: string): RulebookEvent => ({
  eventType: 'character.upsert',
  data: { characterId, locationId },
})
const moved = (characterId: string, toLocationId: string): RulebookEvent => ({
  eventType: 'character.moved',
  data: { characterId, toLocationId },
})
const declaration = (extra: Record<string, unknown> = {}) => ({
  statuses: [
    { key: 'rpg-hp', label: '体力', type: 'number', owner: 'character', ...extra },
    { key: 'mood', label: '心情', type: 'string', owner: 'character' },
  ],
  operations: [],
})
const initial = (state: StatusState) =>
  state.initialEvent({
    public: {},
    characters: Object.fromEntries(ids.map(id => [id, { 'rpg-hp': 7, mood: 'calm' }])),
  }) as RulebookEvent

it('keeps only the last value revealed to this observer, in declaration and holder order', () => {
  const state = new StatusState(declaration({ alwaysKnown: true }), ids, [])
  const player = 'character:player',
    friend = 'character:friend'
  const events = [initial(state)]
  const update = (value: string, observerId: string): RulebookEvent => {
    const mood = { key: 'mood', holderId: friend, value }
    return {
      eventType: 'status.updated',
      data: {
        changes: [mood, { key: 'rpg-hp', holderId: friend, value: 5 }],
        reveals: [{ ...mood, observerId }],
      },
    }
  }
  events.push(update('visible', player))
  expect(state.known(events, player).at(-1)).toMatchObject({ holderId: friend, value: 'visible', current: true })
  events.push(update('private', friend))
  expect(
    state.known(events, player).map(({ key, holderId, value, current }) => [key, holderId, value, current]),
  ).toEqual([
    ['rpg-hp', player, 7, true],
    ['rpg-hp', friend, 5, true],
    ['mood', player, 'calm', true],
    ['mood', friend, 'visible', false],
  ])
  expect(state.known(events, friend).filter(row => row.key === 'mood')).toEqual([
    { key: 'mood', label: '心情', holderId: friend, value: 'private', current: true },
  ])
  events.push(update('told again', player))
  expect(state.known(events, player).at(-1)).toMatchObject({ value: 'told again', current: true })
})

describe('status locations', () => {
  const state = () => new StatusState(declaration({ locations: ['location:ruin-1'] }), ids, [])

  it('a status limited to dungeon locations is not known at home', () => {
    const s = state()
    const events = [spawn('character:player', 'location:home'), spawn('character:friend', 'location:home'), initial(s)]
    const keys = (list: RulebookEvent[]) =>
      s
        .known(list, 'character:player')
        .filter(entry => entry.holderId === 'character:player')
        .map(entry => entry.key)
    expect(keys(events)).toEqual(['mood'])
    const inside = [...events, moved('character:player', 'location:ruin-1')]
    expect(keys(inside)).toEqual(['rpg-hp', 'mood'])
    expect(s.known(inside, 'character:player').find(entry => entry.key === 'rpg-hp')).toMatchObject({
      value: 7,
      current: true,
    })
    // The truth and the player's own view are unaffected by where she stands.
    expect(s.truth(events).characters['character:player']).toMatchObject({ 'rpg-hp': 7 })
  })

  it('uses the observer position, not the holder position', () => {
    const s = state()
    const events = [
      spawn('character:player', 'location:ruin-1'),
      spawn('character:friend', 'location:home'),
      initial(s),
    ]
    // Friend is at home and does not see player's hp; player in the ruin sees her own.
    expect(s.known(events, 'character:friend').some(entry => entry.key === 'rpg-hp')).toBe(false)
    expect(s.known(events, 'character:player').some(entry => entry.key === 'rpg-hp')).toBe(true)
  })

  it('rejects an empty or duplicate locations list', () => {
    expect(() => new StatusState(declaration({ locations: [] }), ids, [])).toThrow(/locations/)
    expect(() => new StatusState(declaration({ locations: ['location:a', 'location:a'] }), ids, [])).toThrow(
      /locations/,
    )
  })

  it('rejects a location the pack does not have when the pack locations are given', () => {
    const locations = ['location:home']
    expect(() => new StatusState(declaration({ locations: ['location:nowhere'] }), ids, [], locations)).toThrow(
      /locations/,
    )
    expect(() => new StatusState(declaration({ locations: ['location:home'] }), ids, [], locations)).not.toThrow()
  })
})

it('matches status replay after private updates and a fork', () => {
  const state = new StatusState(declaration({ alwaysKnown: true }), ids, [])
  const base = extendCommitted([], [initial(state)] as Parameters<typeof extendCommitted>[1])
  for (const observerId of ids) {
    const change = { key: 'mood', holderId: ids[1], value: observerId }
    const branch = extendCommitted(base, [
      { eventType: 'status.updated', data: { changes: [change], reveals: [{ ...change, observerId }] } },
    ] as unknown as Parameters<typeof extendCommitted>[1])
    for (const events of [base, branch, base])
      for (const id of ids) expect(state.known(events, id)).toEqual(state.known([...events], id))
  }
})
