import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId, type CharacterId, type ContextSourceRef } from '@perspectra/sdk/contracts'
import { createCoreRulebookRegistry, FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { evaluateHabit } from '@perspectra/providers/mind'
import { observationSource } from './deferred-work.ts'
import { settleHabits } from './habit-execution.ts'
import { upsertHabit } from './mind-policy.ts'
import { executeWorldRound } from './world-round-execution.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'habit-scope-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  onTestFinished(() => {
    vi.restoreAllMocks()
    availability.close()
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  const { address } = world.manifest
  new WorldBootstrap(store, false, new FrozenInteractionRulebook([basicInteractionPackage])).activate(world)
  store.takeControl(address)
  const input = { store, address, leases }
  const npc = brandId('character:npc', 'CharacterId')
  const bob = brandId('character:bob', 'CharacterId')
  const observation = (id: string, observerId: CharacterId) => ({
    eventType: 'observation.upsert',
    eventVersion: 1,
    data: { id, value: { observerId, content: { text: id } } },
  })
  await executeWorldRound({ ...input, owner: 'sources' }, () => ({
    events: [observation('old', npc), observation('new', npc), observation('other', bob)],
    authority: { source: 'test' },
  }))
  const sources = store.readEventPrefix(address).slice(-4, -1).map(observationSource)
  const install = async (
    actorId: CharacterId,
    habitId: string,
    source: ContextSourceRef,
    version = 1,
    trigger = { period: 24, from: 10, until: 12 },
  ) => {
    await upsertHabit(input, {
      actorId,
      habitId,
      version,
      summary: '散步',
      trigger,
      actionTemplate: { kind: 'move', locationId: 'location:next' },
      sourceRefs: [source],
    })
    return store.readEventPrefix(address).at(-2)!.seq
  }
  return { input, store, address, availability, npc, bob, sources, install }
}

it('checks all habit grants once and rechecks only the current actor after replacement and withdrawal', async () => {
  await WorldStore.withEventReadCache(async () => {
    const { input, store, address, availability, npc, bob, sources, install } = await fixture()
    await install(npc, 'walk', sources[0]!)
    const withdrawn = await install(npc, 'cancelled', sources[0]!)
    const revised = await install(npc, 'walk', sources[1]!, 2)
    const second = await install(npc, 'visit', sources[1]!)
    const other = [await install(bob, 'walk', sources[2]!), await install(bob, 'visit', sources[2]!)]
    await executeWorldRound({ ...input, owner: 'withdraw' }, () => ({
      events: [{ eventType: 'observation.remove', eventVersion: 1, data: { id: 'old' } }],
      authority: { source: 'test' },
    }))

    // Trace grant checks without changing the store's cached set or the scheduler's eligibility decisions.
    const reads: number[][] = []
    const revoked = store.revokedSources.bind(store)
    vi.spyOn(store, 'revokedSources').mockImplementation((at, through) => {
      const checked: number[] = []
      reads.push(checked)
      return new (class extends Set<number> {
        override has(seq: number) {
          checked.push(seq)
          return super.has(seq)
        }
      })(revoked(at, through))
    })
    const head = store.head(address)
    const clock = vi.spyOn(store, 'logicalTime')
    const evaluated: number[] = []
    const commits = await settleHabits({
      ...input,
      availability,
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
      evaluateHabit(context) {
        const { actorId, habitId, version } = context.habit
        expect(context.habits.every(row => row.actorId === actorId)).toBe(true)
        expect(context.habits.map(row => row.habitId)).toEqual(['walk', 'visit'])
        if (actorId === npc && habitId === 'walk') expect(version).toBe(2)
        evaluated.push(version)
        return evaluateHabit(context)
      },
    })
    // All four active grants are checked at time zero, outside their opening hours.
    expect(commits).toBe(0)
    expect(store.head(address)).toEqual(head)
    expect(evaluated).toEqual([2, 1, 1, 1])
    const own = [revised, withdrawn, second]
    expect.soft(clock.mock.calls).toHaveLength(1)
    expect.soft(clock).toHaveBeenCalledWith(address, head.headSeq)
    expect.soft(reads.map(checks => checks.length)).toEqual([5, 3, 3, 2, 2])
    expect.soft(reads).toEqual([[...own, ...other], own, own, other, other])
  })
})

it('rechecks time on the new committed prefix after a walk and shares that read with the next idle candidate', async () => {
  await WorldStore.withEventReadCache(async () => {
    const { input, store, address, availability, npc, sources, install } = await fixture()
    await install(npc, 'walk', sources[1]!, 1, { period: 24, from: 0, until: 2 })
    await install(npc, 'visit', sources[1]!)
    await install(npc, 'return', sources[1]!)
    const before = store.head(address)
    const clock = vi.spyOn(store, 'logicalTime')
    const arrivals: string[] = []
    const commits = await settleHabits({
      ...input,
      availability,
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
      evaluateHabit(context) {
        if (context.location === 'location:next') arrivals.push(context.habit.habitId)
        return evaluateHabit(context)
      },
    })
    const after = store.head(address)
    expect(commits).toBe(1)
    expect(after.tick).toBe(before.tick + 1)
    expect(arrivals).toEqual(['visit', 'return'])
    const appended = store.readEventPrefix(address).slice(before.headSeq)
    expect(appended.filter(event => event.eventType === 'character.moved')).toMatchObject([
      { data: { characterId: npc, fromLocationId: 'location:room', toLocationId: 'location:next' } },
    ])
    expect(appended.filter(event => event.eventType === 'character.mind-policy')).toMatchObject([
      { data: { op: 'habit_result', actorId: npc, habitId: 'walk', outcome: 'completed' } },
    ])
    expect.soft(clock.mock.calls.map(([, seq]) => seq)).toEqual([before.headSeq, after.headSeq])
  })
})
