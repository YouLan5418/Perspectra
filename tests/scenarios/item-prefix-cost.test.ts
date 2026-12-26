import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, onTestFinished, vi } from 'vitest'
import { characterVisibleItems, WorldApplication } from '@perspectra/core'
import { createCoreRulebookRegistry, type RulebookEvent } from '@perspectra/core/kernel'
import { WorldStore, CognitionProjectionRebuilder } from '@perspectra/core/store'
import { brandId, type CharacterId, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { basicInteractionPackage, frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

const npc = brandId('character:npc', 'CharacterId'),
  player = brandId('character:player', 'CharacterId')
const fixture = frozenInteractionWorld()
const observers = [npc, player]
const draft = (eventType: string, data: WorldJsonObject): WorldEventDraft => ({ eventType, eventVersion: 1, data })

it('bounds item projection history reads independently of the number of declared entities', () => {
  const entities = Array.from({ length: 64 }, (_, i) => ({
    ...fixture.manifest.entities[0]!,
    entityId: 'entity:cost-' + i,
  }))
  const manifest = { ...fixture.manifest, entities }
  const history: RulebookEvent[] = [
    ...fixture.genesisEvents,
    ...entities.map(row => draft('entity.upsert', { ...row })),
    ...Array.from({ length: 2000 }, (_, i) => draft('world.tick-advanced', { tick: i + 1 })),
  ]
  let reads = 0
  const counted = new Proxy(history, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++
      return Reflect.get(target, key, receiver)
    },
  })
  const result = characterVisibleItems(manifest, counted, npc, observers)
  expect(result.current).toHaveLength(entities.length)
  expect(reads).toBeLessThanOrEqual(history.length * 4)
})

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'item-prefix-'))
  const path = join(dir, 'world.sqlite')
  const app = new WorldApplication({
    worldPath: path,
    sessionPath: join(dir, 'session.sqlite'),
    memoryPath: join(dir, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  const store = new WorldStore(path)
  const address = fixture.manifest.address
  onTestFinished(async () => {
    vi.restoreAllMocks()
    store.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  app.activate(fixture)
  return { app, store, address }
}
it('prepares each dynamic character cognition once per unchanged decision prefix', async () => {
  const { app, address } = setup()
  const scope = await app.createInstanceScope()
  await app.withExecutionResources({ scope, address }, async ({ createTurn }) => {
    const fold = vi.spyOn(CognitionProjectionRebuilder.prototype, 'characterFields')
    const decide = vi.fn(async () => ({ decision: 'abstain' }))
    const turn = createTurn({
      loop: officialCharacterLoop,
      decide,
      allowUnrelatedCommits: true,
      rulebooks: createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
    })
    expect((await turn.run(npc)).status).toBe('abstained')
    expect(decide).toHaveBeenCalledOnce()
    expect(fold).toHaveBeenCalledOnce()
  })
})

it('matches full folds across transfer, retraction, replacement, branch and historical cutoff', async () => {
  const { store, address } = setup()
  const child = { ...address, branchId: brandId('branch:prefix', 'BranchId') }
  const item = 'entity:cup'
  const transfer = {
    entityId: item,
    characterId: player,
    interactionId: 'base:take',
    fromLocationId: 'location:room',
    fromHolderId: null,
    toHolderId: player,
    toLocationId: null,
  }
  const seen = (id: string, observerId: CharacterId) =>
    draft('observation.upsert', {
      id,
      value: { observerId, content: { status: 'accepted', interaction: transfer, resultDescription: id } },
    })
  const remove = (id: string) => draft('observation.remove', { id })
  let round = 0
  const add = async (target: typeof address, events: WorldEventDraft[]) => {
    const head = store.head(target)
    const key = 'round:' + ++round
    await store.commitRound({
      address: target,
      transactionId: brandId(key, 'TransactionId'),
      roundId: brandId(key, 'InteractionRoundId'),
      expectedHeadSeq: head.headSeq,
      expectedTick: head.tick,
      nextTick: head.tick + 1,
      events: [...events, draft('world.tick-advanced', { tick: head.tick + 1 })],
      outbox: [],
      correlationId: key,
    })
  }
  const verify = (target: typeof address, expected: boolean, at = store.head(target).headSeq) => {
    const current = store.readEventPrefix(target, at)
    for (const actor of observers) {
      const read = (prefix: readonly RulebookEvent[]) =>
        characterVisibleItems(fixture.manifest, prefix, actor, observers)
      const projected = read(current)
      expect(projected).toEqual(read(structuredClone(current)))
      if (actor === npc) expect(JSON.stringify(projected).includes(item)).toBe(expected)
    }
  }
  await WorldStore.withEventReadCache(async () => {
    verify(address, true)
    await add(address, [draft('entity.transferred', transfer), seen('a', npc), seen('b', npc)])
    verify(address, true)
    const cut = store.head(address).headSeq
    store.forkBranch(address, child, cut)
    await add(address, [remove('b')])
    verify(address, true)
    await add(address, [seen('a', player)])
    verify(address, false)
    verify(child, true)
    await add(child, [remove('a'), remove('b')])
    verify(child, false)
    verify(address, true, cut)
    verify(address, false)
    await add(child, [seen('new', npc)])
    verify(child, true)
    verify(address, false)
  })
})
