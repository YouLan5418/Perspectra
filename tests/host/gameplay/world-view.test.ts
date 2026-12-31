import { expect, it, onTestFinished } from 'vitest'
import { SceneDecisionService } from '@perspectra/core'
import { CharacterRuntimeAvailabilityService, WorldStore } from '@perspectra/core/store'
import { brandId, type RulebookEvent } from '@perspectra/sdk/contracts'
import { gameplayWorldView } from '../../../apps/host/src/gameplay/world-view.ts'
import { frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

const player = 'character:player'
const npc = 'character:npc'
const bob = 'character:bob'
const { manifest, genesisEvents } = frozenInteractionWorld()

it('reads a history row the same number of times when adding off-scene actors', () => {
  function reads(far: number) {
    let count = 0
    const extra = Array.from({ length: far }, (_, i) => ({
      ...manifest.characters[0]!,
      characterId: brandId('character:far-' + i, 'CharacterId'),
      locationId: 'location:next',
    }))
    const events = [
      ...genesisEvents,
      ...extra.map(row => ({ eventType: 'character.created', data: row })),
      {
        get eventType() {
          count++
          return 'fixture.probe'
        },
        get data() {
          count++
          return null
        },
      },
    ]
    const view = gameplayWorldView(
      ':memory:',
      manifest.address,
      { ...manifest, characters: [...manifest.characters, ...extra] },
      events,
      player,
    )
    expect(Object.keys(view.characters!)).toHaveLength(manifest.characters.length + far)
    return count
  }
  const baseline = reads(0)
  expect(baseline).toBeGreaterThan(0)
  expect(reads(97)).toBe(baseline)
})

function mountedScenes() {
  const store = new WorldStore(':memory:')
  const availability = new CharacterRuntimeAvailabilityService(':memory:')
  onTestFinished(() => {
    availability.close()
    store.close()
  })
  return new SceneDecisionService(store, availability)
}

it.each(['standalone', 'mounted'])(
  'keeps physical facts, scene visibility and participant custody separate across equal-length drafts (%s)',
  mode => {
    const source = mode === 'mounted' ? mountedScenes() : ':memory:'
    const prefix = [
      ...genesisEvents,
      ...[npc, bob].map((characterId, i) => ({
        eventType: 'entity.taken',
        data: { entityId: manifest.entities[i]!.entityId, characterId, fromLocationId: 'location:room' },
      })),
      {
        eventType: 'activity.updated',
        data: { activityKey: 'game', state: { participants: [player, npc, bob], game: { active: true } } },
      },
    ]
    const view = (draft: RulebookEvent, actor = player) =>
      gameplayWorldView(source, manifest.address, manifest, [...prefix, draft], actor)
    const hidden = {
      eventType: 'visibility.upsert',
      data: { id: 'hidden', value: { observerId: bob, sceneId: 'scene:room', visible: false } },
    }
    const first = view(hidden)
    expect(first.characterIds).toEqual([npc, player])
    expect(first.characters).toMatchObject({ [bob]: { sceneIds: ['scene:room'], lifecycle: 'active' } })
    expect(first.participantHeldItems).toEqual([{ entityId: 'entity:cup', holderId: npc }])
    expect(first.items).toEqual({ current: [], lastObserved: [] })
    expect(view(hidden, npc).items).toMatchObject({ current: [{ entityId: 'entity:cup', holderId: npc }] })
    const moved = view({ eventType: 'character.moved', data: { characterId: npc, toLocationId: 'location:next' } })
    expect(moved.characters).toMatchObject({ [npc]: { locationId: 'location:next' } })
    expect(moved.participantHeldItems).toEqual([{ entityId: 'entity:other', holderId: bob }])
    const departed = view({
      eventType: 'character.lifecycle-changed',
      data: { characterId: npc, lifecycleState: 'departed' },
    })
    expect(departed.characters).toMatchObject({ [npc]: { lifecycle: 'departed' } })
    expect(departed.characterIds).not.toContain(npc)
    const left = view({ eventType: 'scene.member_left', data: { sceneId: 'scene:room', characterId: npc } })
    expect(left.characters).toMatchObject({ [npc]: { sceneIds: [] } })
    const original = structuredClone(first)
    ;(first.characterIds as string[]).pop()
    ;(first.characters as Record<string, { sceneIds: string[] }>)[npc]!.sceneIds.pop()
    expect(view(hidden)).toEqual(original)
  },
)
