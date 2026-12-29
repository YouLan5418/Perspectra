import { Context } from '@deepseek-ai/cordis'
import { createPluginCallContext, createWorldInstanceScope } from '@perspectra/core/runtime'
import { ActivitiesScripts, createActivityInstance } from '@perspectra/providers/activities'
import { bindNativeGameplay, nativeGameplay, type ActivityHooks, type ActivitySettlementInput } from '@perspectra/sdk'
import { brandId } from '@perspectra/sdk/contracts'
import { expect, it, vi } from 'vitest'
import { guardedActivities } from '../../../apps/host/src/runtime/activity-service.ts'

const actorId = brandId('character:reader', 'CharacterId')
const operation = { id: 'demo:search', version: 1 }
const bindings = [{ id: 'search', operation, mode: 'bind' }] as const
const key = 'archive'
function input(): ActivitySettlementInput {
  return {
    state: {
      id: 'activity:archive',
      revision: 3,
      participants: [actorId],
      game: { active: true, phase: 'search', round: 1, turn: actorId, public: {}, private: {}, internal: {} },
    },
    actorId,
    bindingId: 'search',
    operation: { ...operation },
    targetRef: { kind: 'entity', id: 'entity:drawer' },
    parameters: { drawer: 1 },
    outcome: { found: true },
  }
}

function hooks(settle?: ActivityHooks['settle']): ActivityHooks {
  return {
    definition: { title: '查档', operations: [], ...(settle ? { bindings } : {}) },
    ...(settle ? { settle } : {}),
    initialize: () => input().state.game,
    policy: () => ({}),
    resolve: () => ({ description: '旧操作' }),
    schedule: () => ({ kind: 'wait' }),
    onOutcome: () => ({}),
  }
}

function generate(activity: ActivityHooks) {
  return nativeGameplay({ id: 'test:archive', version: '1', dataVersion: 1, activities: [{ key, activity }] })
}

it('runs a binding-only activity script with isolated arguments, one proposal and no dice callback', () => {
  const entry = createActivityInstance({
    key,
    entry: 'scripts/activities/archive.js',
    source: `const activityScript = {
      definition: { title: '查档', operations: [], bindings: ${JSON.stringify(bindings)} },
      settle(input) {
        if (arguments.length !== 1 || typeof rollDice !== 'undefined') throw Error('unexpected capability')
        if (!input.outcome.found) return { status: 'rejected', rejection: { code: 'EMPTY', message: '空抽屉' } }
        input.state.game.round++
        input.parameters.drawer++
        return { status: 'accepted', game: input.state.game, description: input.bindingId, points: [{ id: 'found' }] }
      }
    };`,
  })
  expect(entry.definition).toMatchObject({ bindings, operations: [] })
  const proposal = {
    status: 'accepted',
    game: { ...input().state.game, round: 2 },
    description: 'search',
    points: [{ id: 'found' }],
  }
  const original = input()
  expect(entry.settle!(original)).toEqual(proposal)
  expect(entry.settle!(original)).toEqual(proposal)
  expect(original).toEqual(input())
  expect(entry.settle!({ ...original, outcome: { found: false } })).toEqual({
    status: 'rejected',
    rejection: { code: 'EMPTY', message: '空抽屉' },
  })
})

it('isolates native proposals and exposes bindings without generating extra control operations', () => {
  const settle = vi.fn(({ state }: ActivitySettlementInput) => {
    state.game.round++
    return { status: 'accepted' as const, game: state.game }
  })
  const activity = hooks(settle)
  const generated = generate(activity)
  expect(generated.operations).toEqual([])
  const definition = generated.activities![0]!
  expect(definition.bindings).toEqual(bindings)
  expect(definition.bindings?.[0]?.operation).not.toBe(operation)
  expect(definition.behavior).not.toHaveProperty('settle')
  const instance = createActivityInstance({ key, activity })
  const original = input()
  for (const apply of [definition.settle!, instance.settle!]) {
    const result = apply(original)
    expect(result).toMatchObject({ status: 'accepted', game: { round: 2 } })
    expect(result).not.toBe(settle.mock.results.at(-1)!.value)
    expect(original).toEqual(input())
  }
  expect(settle).toHaveBeenCalledTimes(2)
})

it('binds to the guarded selected provider only and reports its faults without replaying the raw hook', async ({
  onTestFinished,
}) => {
  const scope = await createWorldInstanceScope(new Context())
  onTestFinished(async () => {
    await scope.close()
  })
  const raw = vi.fn(() => ({ status: 'rejected' as const, rejection: { code: 'RAW', message: 'raw' } }))
  const activity = hooks(raw)
  const source = { entries: [{ key, activity }] }
  const provider = new ActivitiesScripts(source)
  const report = vi.fn()
  const proposal = { status: 'accepted', game: input().state.game }
  const selected = vi.fn((value: ActivitySettlementInput) => {
    value.state.game.round++
    return proposal
  })
  Object.assign(provider.entries[0]!, { settle: selected })
  const activities = guardedActivities(provider, source, 'custom-activities', createPluginCallContext(scope), report)
  const bound = bindNativeGameplay(generate(activity), { activities }).activities![0]!
  const original = input()
  const result = bound.settle!(original)
  expect(result).toEqual(proposal)
  expect(result).not.toBe(proposal)
  expect(original).toEqual(input())
  expect(selected).toHaveBeenCalledOnce()
  selected.mockImplementationOnce(() => {
    throw new Error('failed')
  })
  expect(() => bound.settle!(original)).toThrow('settle')
  expect(report).toHaveBeenCalledWith('custom-activities', key, expect.objectContaining({ operation: 'settle' }))
  expect(raw).not.toHaveBeenCalled()
})

it('does not silently restore a native settlement when the selected service lacks it', () => {
  const activity = hooks(() => ({ status: 'rejected', rejection: { code: 'RAW', message: 'raw' } }))
  const activities = new ActivitiesScripts({ entries: [{ key, activity: hooks() }] })
  expect(() => bindNativeGameplay(generate(activity), { activities })).toThrow('settle')
})

it('leaves legacy native and script protocols unchanged across repeated reads', () => {
  const activity = hooks()
  const activities = new ActivitiesScripts({ entries: [{ key, activity }] })
  const generated = generate(activity)
  for (const row of [generated, bindNativeGameplay(generated, { activities })]) {
    expect(row.activities![0]).not.toHaveProperty('bindings')
    expect(row.activities![0]).not.toHaveProperty('settle')
  }
  const script = createActivityInstance({
    key,
    entry: 'scripts/activities/archive.js',
    source:
      "const activityScript = { definition: { title: '查档', operations: [] }, resolve: () => ({ description: '旧操作' }) };",
  })
  for (const entry of [script, activities.entries[0]!]) {
    expect(entry).not.toHaveProperty('settle')
    for (let i = 0; i < 2; i++)
      expect(entry.resolve(input().state, actorId, 'read', {}, {}, null)).toEqual({ description: '旧操作' })
  }
})
