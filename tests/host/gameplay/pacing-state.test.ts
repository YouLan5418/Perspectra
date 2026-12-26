import { expect, it } from 'vitest'
import { playerRoundNumber, type RoundCountEvent, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { PacingHistory } from '@perspectra/sdk'
import type { WorldRoundSnapshot } from '@perspectra/core'
import { excerptRoundStarts } from '../../../apps/host/src/story-excerpt.ts'
import { PacingRuntime } from '../../../apps/host/src/runtime/pacing-runtime.ts'
import type { WorldEventRuntime } from '../../../apps/host/src/runtime/world-events.ts'
import { frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'
import type { CompiledWorldManifest, RulebookEvent } from '@perspectra/core/kernel'
import {
  beatStimulusTargets,
  pacingHistory,
  PacingHistoryIndex,
  parseBeatResult,
} from '../../../apps/host/src/gameplay/pacing-state.ts'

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

it.each(['action.resolved', 'activity.updated'])('retains round-count validation for a malformed %s', eventType => {
  const corrupt = [{ ...event(eventType, {}), data: null }]
  expect(() => playerRoundNumber(corrupt, 0, false)).toThrow(TypeError)
  expect(() => pacingHistory(corrupt, 0, scope)).toThrow(TypeError)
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

it('keeps tracked values across suffixes and round markers, and resets them on prefix replacement', () => {
  const index = new PacingHistoryIndex(scope)
  const read = (events: (RoundCountEvent & { eventHash: string })[]) =>
    index.snapshot(index.advance(events, events.at(-1)!.seq)).lastProgressRound
  const change = (value: number) =>
    status({ kind: 'operation', operation: 'pay', actorId: 'p' }, [{ holderId: null, key: 'money', value }])
  seq = 0
  const start = [player(), change(7)].map(row => ({ ...row, eventHash: 'first:' + row.seq }))
  expect(read(start)).toBe(1)
  const extra = [status({ kind: 'round', round: 1 }), player(), change(7)]
  expect(read([...start, ...extra.map(row => ({ ...row, eventHash: 'more:' + row.seq }))])).toBe(1)
  seq = 0
  const replaced = [player(), player(), change(7)].map(row => ({ ...row, eventHash: 'other:' + row.seq }))
  expect(read(replaced)).toBe(2)
  expect(read(start)).toBe(1)
})

it('visits a linear number of sequence positions even when many beats and managed starts are present', () => {
  seq = 0
  const items: RoundCountEvent[] = []
  const expected = []
  for (let round = 1; round <= 256; round++) {
    items.push(player(), status({ kind: 'round', round }))
    if (round % 2 === 0) {
      items.push(activity('party', 'start'), status({ kind: 'beat', beatId: 'knock' }))
      expected.push({ kind: 'activity', key: 'party', round }, { kind: 'beat', key: 'knock', round })
    }
    if (round === 243) items.push(activity('battle', 'finish', false))
  }
  let reads = 0
  const measured = items.map(entry => ({
    ...entry,
    get seq() {
      reads++
      return entry.seq
    },
  }))
  expect(pacingHistory(measured, seq, scope)).toEqual({ round: 256, fired: expected, lastProgressRound: 243 })
  // Count work instead of comparing wall time on shared test runners.
  expect(reads).toBeLessThan(items.length * 20)
})

it('keeps a quick start and action on one round and respects a replaced prefix', () => {
  seq = 0
  const begin = [
    event(
      'activity.updated',
      { activityKey: 'party', operation: 'start', requestId: 'turn:start', state: { id: 'x', game: { active: true } } },
      'start',
    ),
    event('action.resolved', { sourceRole: 'player' }, 'start'),
  ]
  const finish = [
    event(
      'activity.updated',
      { activityKey: 'party', operation: 'finish', requestId: 'turn', state: { id: 'x', game: { active: false } } },
      'finish',
    ),
    event('action.resolved', { sourceRole: 'player' }, 'finish'),
    status({ kind: 'beat', beatId: 'end' }),
  ]
  const a = [...begin, ...finish]
  expect(pacingHistory(a, seq, scope)).toEqual({
    round: 1,
    fired: [
      { kind: 'activity', key: 'party', round: 0 },
      { kind: 'beat', key: 'end', round: 1 },
    ],
    lastProgressRound: 0,
  })
  const branch = [
    ...begin,
    ...finish.slice(0, -1),
    { ...a.at(-1)!, data: { source: { kind: 'beat', beatId: 'other' }, changes: [], reveals: [] } },
  ]
  expect(pacingHistory(branch, seq, scope).fired.at(-1)).toEqual({ kind: 'beat', key: 'other', round: 1 })
  expect(pacingHistory(begin, 2, scope).fired).toEqual([{ kind: 'activity', key: 'party', round: 0 }])
})

it('agrees with committed player counts through every prefix, including quick actions and composite markers', () => {
  seq = 0
  const rows = [
    player(),
    player(),
    status({ kind: 'round', round: 1 }),
    status({ kind: 'beat', beatId: 'first' }),
    event('action.resolved', { sourceRole: 'player' }, 'shared'),
    event('action.resolved', { sourceRole: 'player' }, 'shared'),
    event('action.resolved', { sourceRole: 'agent' }),
    event('activity.updated', { operation: 'start', requestId: 'quick:start', state: { id: 'a' } }, 'quick-start'),
    event('action.resolved', { sourceRole: 'player' }, 'quick-start'),
    event('activity.updated', { operation: 'play', requestId: 'quick', state: { id: 'a' } }, 'quick-action'),
    event('action.resolved', { sourceRole: 'player' }, 'quick-action'),
    status({ kind: 'round', round: 4, pause: true }),
    player(),
    status({ kind: 'beat', beatId: 'last' }),
  ]
  for (let i = 0; i <= rows.length; i++) {
    const prefix = rows.slice(0, i)
    for (let start = 0; start <= i; start++) {
      expect(pacingHistory(prefix, start, scope).round).toBe(playerRoundNumber(prefix, start, false).round)
    }
  }
})

it('matches the SDK and saved excerpts at every cut through a compound input without its round marker', () => {
  const id = 'sha256:' + 'a'.repeat(64)
  const events = ['speech', 'move', id].map((transactionId, i) => ({
    eventType: 'action.resolved',
    transactionId,
    eventHash: 'h' + i,
    seq: i + 1,
    data: { sourceRole: 'player', ...(i < 2 ? { playerTurnId: id } : {}) },
  }))
  const index = new PacingHistoryIndex(scope)
  for (let end = 1; end <= events.length; end++) {
    const prefix = events.slice(0, end)
    expect(excerptRoundStarts(prefix)).toEqual(end < 3 ? [1] : [1, 3])
    for (let cut = 0; cut <= end; cut++) {
      const expected = playerRoundNumber(prefix, cut, false)
      expect(index.advance(prefix, cut)).toBe(expected.round)
      expect(pacingHistory(prefix, cut, scope).round).toBe(expected.round)
    }
  }
})

it('advances the mounted history from its last event hash and merges paced events without rescanning each prefix', () => {
  const world = frozenInteractionWorld()
  const chosen: PacingHistory[] = []
  const runtime = new PacingRuntime({
    mechanism: {
      ...scope,
      beats: [],
      worldEvents: ['bell', 'train'],
      intensity: () => 'low',
      checks: () => [],
      apply: () => ({}),
      choose: ({ history }) => {
        chosen.push(history)
        return { kind: 'none', reason: {} }
      },
    },
    worldPath: ':memory:',
    address: world.manifest.address,
    playerId: 'character:player',
    activities: undefined,
    status: undefined,
    drawRandom: () => 0,
  })
  const calendar = {
    pacedRuleIds: () => [],
    pacedHistory: (through: number) =>
      [
        { seq: 2, key: 'bell', round: 1 },
        { seq: 5, key: 'train', round: 2 },
      ].filter(row => row.seq <= through),
  } as unknown as WorldEventRuntime
  seq = 0
  let reads = 0
  const measure = (row: RoundCountEvent) => ({
    ...row,
    eventHash: 'hash-' + row.seq,
    get seq() {
      reads++
      return row.seq
    },
  })
  const first = Array.from({ length: 80 }, (_, i) => [
    player(),
    status({ kind: 'round', round: i + 1 }),
    status({ kind: 'beat', beatId: 'beat-' + (i + 1) }),
  ])
    .flat()
    .map(measure)
  const extension = [
    ...first,
    ...[player(), player(), status({ kind: 'round', round: 81 }), status({ kind: 'beat', beatId: 'final' })].map(
      measure,
    ),
  ]
  const run = (rows: typeof first, start = rows.length) => {
    runtime.prepareCycle(
      { manifest: world.manifest, head: { headSeq: rows.length }, events: rows } as unknown as WorldRoundSnapshot,
      start,
      'cycle',
      read => read(),
      (_, e) => {
        throw e
      },
      calendar,
    )
    return chosen.at(-1)!
  }
  const result = run(first)
  expect(result.fired.slice(0, 4).map(row => row.key)).toEqual(['bell', 'beat-1', 'train', 'beat-2'])
  expect(result.round).toBe(80)
  ;(result.fired[1] as { key: string }).key = 'mutated'
  reads = 0
  const next = run(extension, first.length)
  expect(next.fired[1]!.key).toBe('beat-1')
  expect(next.round).toBe(81)
  expect(next.fired.at(-1)).toEqual({ kind: 'beat', key: 'final', round: 81 })
  expect.soft(reads).toBeLessThan(50)
  const replacement = [
    ...extension.slice(0, -1),
    {
      ...extension.at(-1)!,
      eventHash: 'alternative',
      data: { source: { kind: 'beat', beatId: 'other' }, changes: [], reveals: [] },
    },
  ]
  expect(run(replacement).fired.at(-1)?.key).toBe('other')
  expect(run(first).fired.at(-1)?.key).toBe('beat-80')
  expect(run(extension).fired.at(-1)?.key).toBe('final')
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
