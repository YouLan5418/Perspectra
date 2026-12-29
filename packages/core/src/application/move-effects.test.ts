import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { foldEvents } from '../store/event-read-scope.ts'
import type { WorldEventDraft } from '@perspectra/sdk/contracts'
import { FrozenInteractionRulebook, WorldBootstrap, type RulebookEvent } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { moveEffects } from './move-effects.ts'
import { SceneDecisionService } from './scene-decision.ts'

const PLAYER = 'character:player',
  NPC = 'character:npc'
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** The fixture room plus a not yet active scene in the next room, so a move both leaves and joins. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'move-effects-'))
  const path = join(root, 'world.sqlite'),
    store = new WorldStore(path),
    availability = new CharacterRuntimeAvailabilityService(path)
  cleanups.push(() => {
    availability.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
  const address = world.manifest.address
  const events: RulebookEvent[] = [
    ...store.readEvents(address),
    {
      eventType: 'scene.upsert',
      eventVersion: 1,
      data: { sceneId: 'scene:next', value: { lifecycle: 'created', locationId: 'location:next', participantIds: [] } },
    },
  ]
  return {
    store,
    scene: new SceneDecisionService(store, availability),
    address,
    events,
    headSeq: store.head(address).headSeq,
  }
}

const moved = (characterId: string): WorldEventDraft => ({
  eventType: 'character.moved',
  eventVersion: 1,
  data: { characterId, fromLocationId: 'location:room', toLocationId: 'location:next' },
})

it('replays only preceding transitions for each follower over a committed scene prefix', async () => {
  const { scene, store, address, headSeq } = fixture()
  await WorldStore.withEventReadCache(async () => {
    const events = store.readEventPrefix(address)
    const drafts = [moved(PLAYER), moved(NPC)]
    const replay = moveEffects({ scene, address, headSeq, events: [...events], drafts })
    const transitioned = vi.spyOn(scene, 'transitionForMove')
    expect(moveEffects({ scene, address, headSeq, events, drafts })).toEqual(replay)
    const scanned: number[] = []
    const read = foldEvents<number>((_, rows, start) => {
      scanned.push(rows.length - start)
      return rows.length
    })
    read(events)
    const [first, second] = transitioned.mock.calls
    expect(read(first![1])).toBe(events.length)
    const preceding = replay.transitions.findIndex(row => (row.data as { characterId?: string }).characterId === NPC)
    expect(preceding).toBeGreaterThan(0)
    expect(read(second![1])).toBe(events.length + preceding)
    expect(scanned).toEqual([events.length, preceding])
  })
})

it('gives a scene transition to every moved character, not only the actor', () => {
  const f = fixture()
  const { transitions, moved: movers } = moveEffects({ ...f, drafts: [moved(PLAYER), moved(NPC)] })
  expect(transitions).toEqual([
    { eventType: 'scene.member_left', eventVersion: 1, data: { sceneId: 'scene:room', characterId: PLAYER } },
    { eventType: 'scene.activated', eventVersion: 1, data: { sceneId: 'scene:next' } },
    { eventType: 'scene.member_joined', eventVersion: 1, data: { sceneId: 'scene:next', characterId: PLAYER } },
    // The second mover reads the first one's transitions: the next room is already active.
    { eventType: 'scene.member_left', eventVersion: 1, data: { sceneId: 'scene:room', characterId: NPC } },
    { eventType: 'scene.member_joined', eventVersion: 1, data: { sceneId: 'scene:next', characterId: NPC } },
  ])
  expect(movers).toEqual([
    { characterId: PLAYER, fromLocationId: 'location:room', toLocationId: 'location:next' },
    { characterId: NPC, fromLocationId: 'location:room', toLocationId: 'location:next' },
  ])
})

it('matches the single-mover transition when only the actor moves', () => {
  const f = fixture()
  expect(moveEffects({ ...f, drafts: [moved(PLAYER)] }).transitions).toEqual(
    f.scene.transitionForMove(f.address, f.events, PLAYER as never, 'location:next', f.headSeq),
  )
  expect(moveEffects({ ...f, drafts: [] })).toEqual({ transitions: [], moved: [] })
})
