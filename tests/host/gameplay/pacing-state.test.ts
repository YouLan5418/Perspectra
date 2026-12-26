import { expect, it } from 'vitest'
import type { RoundCountEvent, WorldJsonObject } from '@perspectra/sdk/contracts'
import type { CompiledWorldManifest, RulebookEvent } from '@perspectra/core/kernel'
import { beatStimulusTargets, pacingHistory, parseBeatResult } from '../../../apps/host/src/gameplay/pacing-state.ts'

let seq = 0
const event = (eventType: string, data: WorldJsonObject, transactionId = 'tx:' + seq): RoundCountEvent => ({
  seq: ++seq,
  transactionId,
  eventType,
  data,
})
const player = () => event('action.resolved', { sourceRole: 'player' })
const status = (source: WorldJsonObject, changes: WorldJsonObject[] = []) =>
  event('status.updated', { source, changes, reveals: [] } as unknown as WorldJsonObject)
const activity = (activityKey: string, operation: string, active = true) =>
  event('activity.updated', { activityKey, operation, state: { id: 'a', game: { active } } })
const scope = {
  managedActivities: ['party'],
  progress: { statuses: ['money'], activities: ['battle'] },
}

it('starts empty', () => {
  expect(pacingHistory([], 0, scope)).toEqual({ round: 0, fired: [], lastProgressRound: 0 })
})

it('records managed starts and beats with the round they happened in, in order', () => {
  seq = 0
  const events = [
    player(),
    activity('party', 'start'),
    player(),
    status({ kind: 'beat', beatId: 'knock' }),
    player(),
    activity('other', 'start'),
    activity('party', 'guess'),
  ]
  expect(pacingHistory(events, 0, scope)).toMatchObject({
    fired: [
      { kind: 'activity', key: 'party', round: 1 },
      { kind: 'beat', key: 'knock', round: 2 },
    ],
  })
})

it('counts declared progress only, and ignores the initial values', () => {
  seq = 0
  const money = { holderId: null, key: 'money', value: 1 }
  const noise = { holderId: null, key: 'time', value: 2 }
  expect(pacingHistory([status({ kind: 'initial' }, [money]), player()], 0, scope).lastProgressRound).toBe(0)
  seq = 0
  const changed = [player(), status({ kind: 'operation', operation: 'x', actorId: 'p' }, [money]), player()]
  expect(pacingHistory(changed, 0, scope).lastProgressRound).toBe(1)
  seq = 0
  const unrelated = [player(), status({ kind: 'operation', operation: 'x', actorId: 'p' }, [noise]), player()]
  expect(pacingHistory(unrelated, 0, scope).lastProgressRound).toBe(0)
})

it('records a repeated beat value as a firing without resetting progress', () => {
  seq = 0
  const money = { holderId: null, key: 'money', value: 1 }
  const paid = { ...money, value: 2 }
  const events = [
    status({ kind: 'initial' }, [money]),
    player(),
    status({ kind: 'operation', operation: 'pay', actorId: 'p' }, [paid]),
    player(),
    status({ kind: 'beat', beatId: 'knock' }, [paid]),
  ]
  expect(pacingHistory(events, seq, scope)).toMatchObject({
    lastProgressRound: 1,
    fired: [{ kind: 'beat', key: 'knock', round: 2 }],
  })
})

it('compares the final committed value per holder regardless of object key order', () => {
  seq = 0
  const a = { holderId: 'a', key: 'money', value: { coins: 2, notes: [1] } }
  const b = { holderId: 'b', key: 'money', value: { coins: 1, notes: [1] } }
  const operation = { kind: 'operation', operation: 'pay', actorId: 'p' }
  const paid = { ...a, value: b.value }
  const events = [
    status({ kind: 'initial' }, [a, b]),
    player(),
    status(operation, [paid, { ...a, value: { notes: [1], coins: 2 } }]),
  ]
  expect(pacingHistory(events, seq, scope).lastProgressRound).toBe(0)
  events.push(player(), status(operation, [paid]), player(), status(operation, [b]))
  expect(pacingHistory(events, seq, scope).lastProgressRound).toBe(2)
})

it('counts a declared activity finishing as progress, not its moves', () => {
  seq = 0
  const moved = [player(), activity('battle', 'strike'), player()]
  expect(pacingHistory(moved, 0, scope).lastProgressRound).toBe(0)
  seq = 0
  const finished = [player(), activity('battle', 'strike', false), player()]
  expect(pacingHistory(finished, 0, scope).lastProgressRound).toBe(1)
})

it('reads the current round with the turn in progress counted once', () => {
  seq = 0
  const events = [player(), player(), player()]
  expect(pacingHistory(events, 1, scope).round).toBe(2)
})

it('offers only active characters other than the player as stimulus targets', () => {
  const manifest = {
    characters: [{ characterId: 'p' }, { characterId: 'a' }, { characterId: 'gone' }],
  } as unknown as CompiledWorldManifest
  const events = [
    { eventType: 'character.lifecycle-changed', data: { characterId: 'gone', lifecycleState: 'departed' } },
  ] as unknown as RulebookEvent[]
  expect(beatStimulusTargets(manifest, events, 'p')).toEqual(['a'])
})

it('reads a beat with nothing to say as a recorded beat with no effects', () => {
  expect(parseBeatResult({}, ['a'], 'p')).toEqual({ changes: [], reveals: [], stimuli: [] })
  expect(() => parseBeatResult({ say: 'x' }, ['a'], 'p')).toThrow('未知字段')
  expect(() =>
    parseBeatResult({ stimuli: [{ characterId: 'gone', kind: 'thought', text: '想' }] }, ['a'], 'p'),
  ).toThrow('已声明且活跃')
})
