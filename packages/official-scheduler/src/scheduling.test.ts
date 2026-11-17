import { afterEach, expect, it, vi } from 'vitest'
import { brandId } from '@harness-world/contracts'
import type { SchedulerRound, SchedulerTurnOptions } from '@harness-world/plugin-sdk'
import { runOfficialSchedule } from './index.ts'

const ids = ['A', 'B', 'C', 'D'].map(id => brandId(`character:${id}`, 'CharacterId'))
const [a, b, c, d] = ids as [(typeof ids)[number], (typeof ids)[number], (typeof ids)[number], (typeof ids)[number]]
const limits = { maximumWaves: 3, maximumNpcCalls: 8, maximumCallsPerCharacter: 2, reactionDeadlineSeconds: 30 }
const round = (overrides: Partial<SchedulerRound> = {}): SchedulerRound => ({
  phase: 'scene',
  characterIds: ids,
  afterSeq: 0,
  signal: new AbortController().signal,
  limits,
  allowConcurrent: true,
  world: {} as SchedulerRound['world'],
  headSeq: () => 1,
  observationsSince: after => (after < 1 ? ids.map(characterId => ({ seq: 1, characterId, substantive: true })) : []),
  observationSeqs: () => [1],
  presentCharacterIds: () => [a, c, d],
  locationOf: id => (id === b ? 'back' : 'front'),
  turn: async () => ({ status: 'published', calls: 1, asOfWorldSeq: 1 }),
  ...overrides,
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([1, 2])(
  'finishes a %s-call foreground reply before slow background work without extra calls',
  async finalCalls => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const finished: { id: string; at: number }[] = []
    const started = Date.now()
    const run = runOfficialSchedule(
      round({
        turn: async (id, options) => {
          const calls = id === b ? 1 : id === d ? finalCalls : 2
          expect(options.maxModelCalls).toBeGreaterThanOrEqual(calls)
          await new Promise(resolve => setTimeout(resolve, id === b ? 1000 : 10))
          finished.push({ id, at: Date.now() - started })
          return { status: 'published', calls, asOfWorldSeq: 1 }
        },
      }),
    )
    await vi.advanceTimersByTimeAsync(1100)
    const result = await run
    expect(finished.find(entry => entry.id === d)!.at).toBe(30)
    expect(finished.find(entry => entry.id === b)!.at).toBe(1000)
    expect(result.calls).toBe(5 + finalCalls)
    expect(result.terminalReason).toBe('quiescent')
  },
)

it.each([true, false])(
  'uses a final call for expression without an unfinishable action (concurrent=%s)',
  async allowConcurrent => {
    const offered: SchedulerTurnOptions[] = []
    const result = await runOfficialSchedule(
      round({
        characterIds: [a],
        allowConcurrent,
        observationsSince: () => [{ seq: 1, characterId: a, substantive: true }],
        limits: { ...limits, maximumNpcCalls: 1 },
        turn: async (_id, options) => {
          offered.push(options)
          return { status: 'published', calls: 1 }
        },
      }),
    )
    expect(offered).toHaveLength(1)
    expect(offered[0]).toMatchObject({ maxCalls: 1, maxModelCalls: 1 })
    expect(result.calls).toBe(1)
  },
)

it.each([true, false])(
  'keeps observed due roles responsive with an exhausted autonomy budget (concurrent=%s)',
  async allowConcurrent => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const handled: { id: string; kind: string | undefined }[] = []
    const result = await runOfficialSchedule(
      round({
        characterIds: [a, b],
        allowConcurrent,
        observationsSince: after =>
          after < 1 ? [a, b].map(characterId => ({ seq: 1, characterId, substantive: true })) : [],
        presentCharacterIds: () => [a, b],
        locationOf: () => 'front',
        autonomy: {
          roles: [a, b].map(characterId => ({ characterId, opportunities: 1 })),
          maximumNpcCalls: 0,
          deadlineSeconds: 30,
          reactionLimits: { ...limits, maximumWaves: 1, maximumNpcCalls: 4 },
        },
        turn: async (id, options) => {
          handled.push({ id, kind: options.kind })
          return { status: 'published', calls: 2, asOfWorldSeq: 1 }
        },
      }),
    )
    expect(handled.map(entry => entry.id).sort()).toEqual([a, b].sort())
    expect(handled.every(entry => entry.kind !== 'autonomous')).toBe(true)
    expect(result.calls).toBe(4)
    expect(result.autonomy?.autonomousCalls).toBe(0)
  },
)

it('keeps an unobserved autonomous role on its own budget and does not give it another actor stimulus', async () => {
  const seen: { id: string; kind: string | undefined; seqs: readonly number[] }[] = []
  const result = await runOfficialSchedule(
    round({
      characterIds: [a, b],
      observationsSince: after => (after < 1 ? [{ seq: 1, characterId: a, substantive: true }] : []),
      autonomy: {
        roles: [{ characterId: b, opportunities: 1 }],
        maximumNpcCalls: 2,
        deadlineSeconds: 30,
        reactionLimits: { ...limits, maximumWaves: 0, maximumNpcCalls: 0 },
      },
      turn: async (id, options) => {
        seen.push({ id, kind: options.kind, seqs: options.stimulusSeqs })
        return { status: 'abstained', calls: 1, asOfWorldSeq: 1 }
      },
    }),
  )
  expect(seen).toContainEqual({ id: b, kind: 'autonomous', seqs: [] })
  expect(result.calls).toBe(1)
  expect(result.autonomy?.autonomousCalls).toBe(1)
})

it('can use an overlapping autonomous opportunity when the ordinary budget is exhausted', async () => {
  const handled: SchedulerTurnOptions[] = []
  const result = await runOfficialSchedule(
    round({
      characterIds: [a],
      limits: { ...limits, maximumNpcCalls: 0 },
      observationsSince: after => (after < 1 ? [{ seq: 1, characterId: a, substantive: true }] : []),
      autonomy: {
        roles: [{ characterId: a, opportunities: 1 }],
        maximumNpcCalls: 2,
        deadlineSeconds: 30,
        reactionLimits: { ...limits, maximumWaves: 0, maximumNpcCalls: 0 },
      },
      turn: async (_id, options) => {
        handled.push(options)
        return { status: 'published', calls: 1, asOfWorldSeq: 1 }
      },
    }),
  )
  expect(handled).toHaveLength(1)
  expect(handled[0]?.kind).toBe('autonomous')
  expect(result.autonomy?.autonomousCalls).toBe(1)
  expect(result.calls).toBe(0)
})

it('preserves the original budget and one opportunity across an autonomous stale retry', async () => {
  let head = 0
  const handled: SchedulerTurnOptions[] = []
  const result = await runOfficialSchedule(
    round({
      characterIds: [b],
      headSeq: () => head,
      observationsSince: after => (after < head ? [{ seq: head, characterId: b, substantive: true }] : []),
      autonomy: {
        roles: [{ characterId: b, opportunities: 1 }],
        maximumNpcCalls: 4,
        deadlineSeconds: 30,
        reactionLimits: { ...limits, maximumWaves: 1, maximumNpcCalls: 4 },
      },
      turn: async (_id, options) => {
        handled.push(options)
        if (handled.length === 1) {
          head = 1
          options.onCommitted?.(0, head)
          return { status: 'stale', calls: 1, asOfWorldSeq: 0 }
        }
        return { status: 'published', calls: 2, asOfWorldSeq: head }
      },
    }),
  )
  expect(handled.map(options => options.kind)).toEqual(['autonomous', 'autonomous'])
  expect(result.autonomy?.autonomousCalls).toBe(3)
  expect(result.calls).toBe(0)
})

it('allows later observations after a due role has consumed its autonomous opportunity', async () => {
  let head = 0
  let release!: () => void
  const barrier = new Promise<void>(resolve => {
    release = resolve
  })
  const handled: string[] = []
  const result = await runOfficialSchedule(
    round({
      characterIds: [a, b],
      headSeq: () => head,
      observationsSince: after => (after < head ? [{ seq: head, characterId: b, substantive: true }] : []),
      autonomy: {
        roles: [a, b].map(characterId => ({ characterId, opportunities: 1 })),
        maximumNpcCalls: 6,
        deadlineSeconds: 30,
        reactionLimits: { ...limits, maximumWaves: 1, maximumNpcCalls: 4 },
      },
      turn: async (id, options) => {
        handled.push(`${id}:${options.kind}`)
        if (id === a) {
          await barrier
          await new Promise<void>(resolve => setImmediate(resolve))
          head = 1
          options.onCommitted?.(0, head)
        } else release()
        return { status: 'published', calls: 1, asOfWorldSeq: head }
      },
    }),
  )
  expect(handled.filter(entry => entry.startsWith(b))).toEqual([`${b}:autonomous`, `${b}:reaction`])
  expect(result.autonomy?.reactionCalls).toBe(1)
})

it('does not restart a serial stale action in autonomy while other autonomous roles can continue', async () => {
  const handled: { id: string; kind: string | undefined }[] = []
  const result = await runOfficialSchedule(
    round({
      characterIds: [a, b],
      allowConcurrent: false,
      observationsSince: after => (after < 1 ? [{ seq: 1, characterId: a, substantive: true }] : []),
      observationSeqs: () => [],
      autonomy: {
        roles: [a, b].map(characterId => ({ characterId, opportunities: 2 })),
        maximumNpcCalls: 8,
        deadlineSeconds: 30,
        reactionLimits: { ...limits, maximumWaves: 0, maximumNpcCalls: 0 },
      },
      turn: async (id, options) => {
        handled.push({ id, kind: options.kind })
        return id === a
          ? {
              status: 'stale',
              calls: 2,
              asOfWorldSeq: 1,
              performResult: {
                status: 'accepted',
                operationId: 'operation:moved',
                action: { actionType: 'move', parameters: { locationId: 'back' } },
              },
            }
          : { status: 'abstained', calls: 1, asOfWorldSeq: 1 }
      },
    }),
  )
  expect(handled.filter(entry => entry.id === a)).toHaveLength(1)
  expect(handled.some(entry => entry.id === b && entry.kind === 'autonomous')).toBe(true)
  expect(result.terminalReason).toBe('interrupted')
})
