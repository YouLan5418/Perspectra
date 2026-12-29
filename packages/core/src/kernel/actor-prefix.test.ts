import { it, expect } from 'vitest'
import { extendCommitted, withDrafts } from '../store/event-read-scope.ts'
import { currentLocation, currentCharacterLifecycle, interactionFacts } from './rulebook.ts'
import { WorldBootstrap, FrozenInteractionRulebook } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { frozenInteractionWorld, basicInteractionPackage } from '../../../../tests/fixtures/frozen-interaction-world.ts'

it('shares location and lifecycle reads across actors without retaining changes to drafts or sibling branches', async () => {
  const store = new WorldStore(':memory:')
  try {
    const world = frozenInteractionWorld()
    new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
    await WorldStore.withEventReadCache(async () => {
      const baseline = [...store.readEventPrefix(world.manifest.address)]
      let reads = 0
      const origin = extendCommitted(
        [],
        baseline.map(row =>
          Object.freeze({
            ...row,
            get data() {
              reads++
              return row.data
            },
          }),
        ),
      )
      const npc = 'character:npc'
      for (const id of [npc, 'character:player', 'character:bob', 'missing']) {
        expect(currentLocation(origin, id)).toEqual(currentLocation(baseline, id))
        expect(currentCharacterLifecycle(origin, id)).toEqual(currentCharacterLifecycle(baseline, id))
      }
      const initial = reads
      const update = { eventType: 'character.moved', data: { characterId: npc, toLocationId: 'location:next' } }
      const next = extendCommitted(origin, [{ ...baseline[0]!, ...structuredClone(update) }])
      const sibling = extendCommitted(origin, [
        {
          ...baseline[0]!,
          eventType: 'character.lifecycle-changed',
          data: { characterId: npc, lifecycleState: 'departed' },
        },
      ])
      expect(currentLocation(next, npc)).toBe('location:next')
      expect(currentCharacterLifecycle(next, npc)).toBe('active')
      expect(currentLocation(sibling, npc)).toBe('location:room')
      expect(currentCharacterLifecycle(sibling, npc)).toBe('departed')
      expect(currentLocation(origin, npc)).toBe('location:room')
      expect(currentCharacterLifecycle(origin, npc)).toBe('active')
      const upsert = extendCommitted(sibling, [
        { ...baseline[0]!, eventType: 'character.upsert', data: { characterId: npc, locationId: 'location:next' } },
        {
          ...baseline[0]!,
          eventType: 'character.lifecycle-changed',
          data: { characterId: npc, lifecycleState: 'unknown' },
        },
      ])
      expect(currentLocation(upsert, npc)).toBe('location:next')
      expect(currentCharacterLifecycle(upsert, npc)).toBe('departed')
      const committed = reads
      const badItem = extendCommitted(origin, [
        {
          ...baseline[0]!,
          eventType: 'entity.taken',
          data: { entityId: 'never-created', characterId: npc, fromLocationId: 'location:room' },
        },
      ])
      expect(currentLocation(badItem, npc)).toBe('location:room')
      expect(currentCharacterLifecycle(badItem, npc)).toBe('active')
      expect(() => interactionFacts(badItem)).toThrow('entity.taken')
      const staged = withDrafts(origin, [update])
      expect(currentLocation(staged, npc)).toBe('location:next')
      update.data.toLocationId = 'location:room'
      expect(currentLocation(staged, npc)).toBe('location:room')
      expect(interactionFacts(staged).location(npc)).toBe('location:room')
      expect(currentLocation(next, npc)).toBe('location:next')
      expect({ initial, committed }).toEqual({ initial: baseline.length, committed: baseline.length })
    })
  } finally {
    store.close()
  }
})
