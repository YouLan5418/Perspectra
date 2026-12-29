import { RulebookRegistry } from '@perspectra/core/kernel'
import { ActivitiesScripts, createActivityInstance } from '@perspectra/providers/activities'
import { bindNativeGameplay, nativeGameplay, type ActivityHooks } from '@perspectra/sdk'
import { brandId, type ActivityState, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { expect, it, vi } from 'vitest'
import { ActivityRuntime, type ActivityBindings } from '../../../apps/host/src/runtime/activity-runtime.ts'
import type { StatusRuntime } from '../../../apps/host/src/runtime/status-runtime.ts'
import { WorldAdapters } from '../../../apps/host/src/runtime/world-adapters.ts'
import { prepareGameplayAdapters } from '../../../apps/host/src/runtime/world-gameplay.ts'
import { frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

const actor = brandId('character:player', 'CharacterId')
const key = 'archive'
const binding = { id: 'read', operation: { id: 'demo:read', version: 1 }, mode: 'allow', requiresTurn: true }
const state: ActivityState = {
  id: 'archive-1',
  revision: 1,
  participants: [actor],
  game: { active: true, turn: actor, round: 1, phase: 'open', public: {}, private: { [actor]: {} }, internal: {} },
}

function hooks(bindings?: readonly WorldJsonObject[], readsStatus = true): ActivityHooks {
  return {
    definition: { title: '查档', npcIds: [], operations: [], readsStatus, ...(bindings ? { bindings } : {}) },
    initialize: () => state.game,
    policy: () => ({
      speech: 'free',
      speechChoices: [],
      narration: true,
      move: false,
      interactions: [],
      operations: [],
    }),
    resolve: () => ({}),
    schedule: () => ({ kind: 'wait' }),
    onOutcome: () => ({}),
  }
}

function generated(activity: ActivityHooks) {
  return nativeGameplay({ id: 'demo:archive', version: '1', dataVersion: 1, activities: [{ key, activity }] })
}

function selected(activity: ActivityHooks) {
  return new ActivitiesScripts({ entries: [{ key, activity }] })
}

it.each([
  ['removed', [binding], undefined],
  ['introduced', undefined, [binding]],
  ['retargeted', [binding], [{ ...binding, operation: { ...binding.operation, version: 2 } }]],
  ['relaxed', [binding], [{ ...binding, requiresTurn: false }]],
] as const)('rejects a provider that %s the native binding', (_, before, after) => {
  expect(() => bindNativeGameplay(generated(hooks(before)), { activities: selected(hooks(after)) })).toThrow(
    'GAMEPLAY_BINDING_MISMATCH',
  )
})

it('checks behavior against the exported definition before replacing it with guarded hooks', () => {
  const source = hooks([binding])
  const definition = generated(source)
  const original = definition.activities![0]!
  const changed = { ...original, behavior: { ...original.behavior!, definition: hooks().definition } }
  expect(() => bindNativeGameplay({ ...definition, activities: [changed] }, { activities: selected(source) })).toThrow(
    'GAMEPLAY_BINDING_MISMATCH',
  )
})

it('permits equivalent object keys in a different order and an unbound legacy provider', () => {
  const reordered = { requiresTurn: true, mode: 'allow', operation: { version: 1, id: 'demo:read' }, id: 'read' }
  const bound = bindNativeGameplay(generated(hooks([binding])), { activities: selected(hooks([reordered])) })
  expect(bound.activities![0]!.bindings).toEqual([binding])
  const legacy = bindNativeGameplay(generated(hooks()), { activities: selected(hooks()) })
  expect(legacy.activities![0]).not.toHaveProperty('bindings')
})

it('checks generated activity sources even when they have no mirrored gameplay definition', () => {
  const { manifest } = frozenInteractionWorld()
  const gameplay = new WorldAdapters({
    manifest,
    address: manifest.address,
    playerId: actor,
    worldPath: ':memory:',
    statusHistory: () => [],
    coreRules: () => new RulebookRegistry(),
  })
  const prepared = {
    pack: {},
    sources: { activitySource: { entries: [{ key, activity: hooks([binding]) }] } },
  } as unknown as Parameters<typeof prepareGameplayAdapters>[1]
  const reflection = { triggers: [] } as unknown as Parameters<typeof prepareGameplayAdapters>[3]
  expect(() => prepareGameplayAdapters(gameplay, prepared, { activities: selected(hooks()) }, reflection)).toThrow(
    'GAMEPLAY_BINDING_MISMATCH',
  )
})

it.each([true, false])('combines only observer-known public values when readsStatus is %s', reads => {
  const { manifest } = frozenInteractionWorld()
  const source = hooks([binding], reads)
  const policy = vi.fn((input: WorldJsonObject) => ({
    ...source.policy(input, actor),
    operations: (input.knownPublic as WorldJsonObject | undefined)?.native ? ['read'] : [],
  }))
  const entry = createActivityInstance({ key, activity: { ...source, policy } })
  const legacy = vi.fn(() => [
    { key: 'legacy', holderId: null, value: 1 },
    { key: 'shared', holderId: null, value: 'legacy' },
    { key: 'other', holderId: 'character:npc', value: 'private' },
  ])
  const native = vi.fn(() => [
    { key: 'native', holderId: null, value: true },
    { key: 'shared', holderId: null, value: 'native' },
    { key: 'self', holderId: actor, value: 'private' },
  ])
  const runtime = new ActivityRuntime(
    entry,
    ':memory:',
    manifest.address,
    actor,
    key,
    { known: legacy } as unknown as StatusRuntime,
    new RulebookRegistry(),
    { randomSource: () => 0, readCurrent: () => state, native: { known: native } } as unknown as ActivityBindings,
  )
  const result = runtime.policy(state, actor, undefined, [])
  expect(result.interactions).toEqual(reads ? [binding.operation.id] : [])
  if (reads) {
    expect(legacy).toHaveBeenCalledWith([], actor)
    expect(native).toHaveBeenCalledWith([], actor)
    expect(policy.mock.calls[0]![0].knownPublic).toEqual({ legacy: 1, shared: 'legacy', native: true })
  } else {
    expect(legacy).not.toHaveBeenCalled()
    expect(native).not.toHaveBeenCalled()
    expect(policy.mock.calls[0]![0]).not.toHaveProperty('knownPublic')
  }
})
