import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { createCoreRulebookRegistry } from '@perspectra/core/kernel'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { brandId, publicationSourceText } from '@perspectra/sdk/contracts'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { basicInteractionPackage } from '../fixtures/frozen-interaction-world.ts'
import { frozenIntentWorld } from '../fixtures/player-intent-world.ts'

const npc = brandId('character:npc', 'CharacterId')
const player = brandId('character:player', 'CharacterId')
const bob = brandId('character:bob', 'CharacterId')
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function publish(length: number, audience: 'scene_public' | 'private' | 'self') {
  const root = mkdtempSync(join(tmpdir(), 'stored-expression-'))
  const world = frozenIntentWorld()
  const address = world.manifest.address
  const interactionPackages = [basicInteractionPackage]
  const options = {
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages,
  }
  cleanup.push(async () => rmSync(root, { recursive: true, force: true }))
  const open = () => {
    const app = new WorldApplication(options)
    cleanup.push(() => app.close())
    app.activate(world)
    return app
  }
  const app = open()
  const segments = [
    { type: 'speech', text: '甲'.repeat(1500) },
    { type: 'narration', text: '乙'.repeat(length - 1500) },
  ]
  const decision = {
    decision: 'publish',
    scope: audience,
    addresseeIds: audience === 'private' ? [player] : [],
    segments,
  }
  const run = async (core: WorldApplication, publicationCharacters: number, actor = npc, speak = true) => {
    const scope = await core.createInstanceScope()
    return core.withExecutionResources({ address, scope }, async ({ createTurn }) =>
      createTurn({
        publicationCharacters,
        loop: officialCharacterLoop,
        rulebooks: createCoreRulebookRegistry({ interactionPackages }),
        decide: async () => (speak ? decision : { decision: 'abstain' }),
      }).run(actor),
    )
  }
  expect(await run(app, 16000)).toMatchObject({ status: 'published' })
  await app.deliver(address, 'published')
  const store = new WorldStore(options.worldPath)
  cleanup.push(async () => store.close())
  const reader = (at = address) => createWorldReader(options.worldPath, at)
  return {
    app,
    address,
    reader,
    views: new CharacterViewBuilder(store),
    seq: store.head(address).headSeq,
    segments,
    run,
    open,
  }
}

it.each([2000, 2001, 2500, 16000])(
  'reads all %i committed characters in own history and authorized memory',
  async length => {
    const { address, reader, views, seq, segments } = await publish(length, 'scene_public')
    expect(views.rebuildAt(address, npc, seq).selfObservations).toMatchObject([{ content: { segments } }])
    expect(reader().authorizedSources(player, seq)).toMatchObject([
      { epistemicKind: 'reported_speech', text: publicationSourceText({ characterId: npc, segments }) },
    ])
  },
)

it('catches up only the private addressee, including on a fork', async () => {
  const { app, address, reader, seq, segments } = await publish(2500, 'private')
  const child = { ...address, branchId: brandId('branch:after-private', 'BranchId') }
  await app.admin.forkAtHead(address, child, 'check history', 'private-fork')
  for (const at of [address, child]) {
    const bystander = reader(at).authorizedSources(bob, seq)
    expect(bystander).toHaveLength(1)
    expect(JSON.parse(bystander[0]!.text)).toEqual({
      actionType: 'private_interaction',
      actorId: npc,
      contentVisibility: 'occurrence_only',
      status: 'accepted',
    })
    expect(reader(at).authorizedSources(player, seq)).toMatchObject([
      { epistemicKind: 'reported_speech', text: publicationSourceText({ characterId: npc, segments }) },
    ])
  }
})

it('keeps self publications private and other actors readable through the shared event cache', async () => {
  const { app, reader, run, seq } = await publish(2001, 'self')
  expect(reader().authorizedSources(player, seq)).toEqual([])
  expect(await WorldStore.withEventReadCache(() => run(app, 2000, bob, false))).toMatchObject({ status: 'abstained' })
})

it('reads a committed expression after reopening with a lower limit, enforcing that limit on new words', async () => {
  const { app, address, open, run, seq } = await publish(2500, 'scene_public')
  await app.close()
  const reopened = open()
  expect(await run(reopened, 2000)).toMatchObject({ status: 'failed', failure: 'invalid_output' })
  expect((await reopened.head(address)).headSeq).toBe(seq)
  expect(await run(reopened, 2000, npc, false)).toMatchObject({ status: 'abstained' })
})
