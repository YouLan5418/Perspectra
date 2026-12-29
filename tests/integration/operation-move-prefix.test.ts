import { expect, it, vi } from 'vitest'
import * as contracts from '@perspectra/sdk/contracts'
import { FrozenInteractionWorld } from '@perspectra/core/interactions'
import { FrozenInteractionRulebook, WorldBootstrap } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

it('hashes only the move draft after an offer and folds the same post-move world as a full replay', async () => {
  const store = new WorldStore(':memory:')
  try {
    const world = frozenInteractionWorld()
    const rules = new FrozenInteractionRulebook([basicInteractionPackage])
    new WorldBootstrap(store, false, rules).activate(world)
    await WorldStore.withEventReadCache(async () => {
      const { manifest, manifestHash } = world
      const events = store.readEventPrefix(manifest.address)
      const characterId = 'character:npc'
      const context = {
        manifest,
        manifestHash,
        events,
        characterId,
        asOfWorldSeq: events.length,
        actionId: 'action:walk',
        roundId: contracts.brandId('round:walk', 'InteractionRoundId'),
        resolutionAuthority: contracts.resolutionAuthority('agent', 'standard'),
      }
      const parameters = { locationId: 'location:next' }
      const move = { actionType: 'move', parameters }
      const canonical = vi.spyOn(contracts, 'canonicalizeWorldJson')
      const offered = rules.affordances(context).find(row => row.actionType === 'move')
      expect(offered?.destinations).toContainEqual(expect.objectContaining(parameters))

      // One validated snapshot for the whole view. The internal planning shell only borrows
      // the already isolated and frozen fields. Per-plan callback validation remains separate.
      const snapshots = canonical.mock.calls.filter(
        ([value]) =>
          contracts.isJsonObject(value) && Array.isArray(value.targets) && Array.isArray(value.authorizedTargets),
      )
      expect(snapshots).toHaveLength(1)
      canonical.mockClear()
      const fold = vi.spyOn(FrozenInteractionWorld.prototype, 'fold')
      const result = rules.resolve(context, move)
      expect(result.status).toBe('accepted')
      expect(fold).toHaveBeenCalledTimes(1)
      const [host, drafts] = fold.mock.calls[0]!
      expect(drafts).toHaveLength(1)
      expect(host.targets.find(row => row.ref.id === characterId)?.state).toMatchObject(parameters)
      // Count only the prefix encoder. The lifecycle fold separately validates and copies its inputs.
      const encoded = canonical.mock.calls.flatMap(([value], i) =>
        canonical.mock.invocationCallOrder[i]! < fold.mock.invocationCallOrder[0]! && Array.isArray(value)
          ? [value.length]
          : [],
      )
      const full = rules.resolve({ ...context, events: [...events] }, move)
      expect(full).toStrictEqual(result)
      expect(fold.mock.calls[1]).toStrictEqual(fold.mock.calls[0])
      expect(host.candidatePrefixHash).toBe(
        contracts.hashWorldJson(
          'interaction-candidate-prefix/v1',
          [...events, ...drafts].map(({ eventType, eventVersion, data }) => ({ eventType, eventVersion, data })),
        ),
      )
      expect(encoded).toEqual([1])
    })
  } finally {
    vi.restoreAllMocks()
    store.close()
  }
})
