import { packFixture } from '../support/pack-fixture.ts'
import { officialCharacterLoop } from '@perspectra/providers/character-loop'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import {
  brandId,
  interactionPackageDescription,
  resolutionAuthority,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import { createItemCustodyTestPackage } from '../fixtures/item-custody-package.ts'
import { InteractionRegistry } from '@perspectra/core/interactions'
import { createCoreRulebookRegistry, currentEntityState } from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { adaptCompiledWorldPack, compileWorldPackSource } from '@perspectra/world-pack'
import { CharacterTurn } from '../../packages/core/src/application/character-turn.ts'

it('executes the exact offered definition, then publishes freely from its committed result', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'perspectra-package-turn-'))
  const installed = createItemCustodyTestPackage()
  // A copy of the hand-in-hand pack whose umbrella binds the test-only take: the path under test is any
  // installed definition, not the pack's own item script.
  const packPath = join(directory, 'pack')
  cpSync(packFixture('hand-in-hand'), packPath, { recursive: true })
  const entities = JSON.parse(readFileSync(join(packPath, 'entities.json'), 'utf8'))
  entities.entities.find(
    (entity: { entityId: string }) => entity.entityId === 'entity:shared-umbrella',
  ).interactionBindings = [
    { bindingId: 'binding:umbrella-take', definition: { id: 'base:take', version: 1 }, config: {} },
  ]
  writeFileSync(join(packPath, 'entities.json'), JSON.stringify(entities))
  const selection = JSON.parse(readFileSync(join(packPath, 'interactions.json'), 'utf8'))
  selection.packages.push({ id: installed.lock.ref.id, version: installed.lock.ref.version })
  selection.definitions.push({ id: 'base:take', version: 1 })
  writeFileSync(join(packPath, 'interactions.json'), JSON.stringify(selection))
  const pack = await compileWorldPackSource(packPath, [interactionPackageDescription(installed)])
  const world = adaptCompiledWorldPack(pack, {
    address: {
      tenantId: brandId('tenant:turn', 'TenantId'),
      worldId: brandId('world:turn', 'WorldId'),
      branchId: brandId('branch:main', 'BranchId'),
    },
    principalId: 'principal:player',
    sessionId: brandId('session:turn', 'SessionId'),
  })
  const path = join(directory, 'world.sqlite')
  const app = new WorldApplication({
    worldPath: path,
    sessionPath: join(directory, 'session.sqlite'),
    memoryPath: join(directory, 'memory.sqlite'),
    interactionPackages: [installed],
  })
  let store: WorldStore | undefined,
    leases: WriterLeaseService | undefined,
    availability: CharacterRuntimeAvailabilityService | undefined
  try {
    app.activate(world)
    await app.submitText(world.manifest.address, {
      text: '请试着拿起伞，再告诉我结果。',
      idempotencyKey: 'invite',
      principalId: 'principal:player',
      correlationId: 'invite',
    })
    await app.release(world.manifest.address)
    store = new WorldStore(path)
    leases = new WriterLeaseService(path)
    availability = new CharacterRuntimeAvailabilityService(path)
    const npc = brandId('character:companion', 'CharacterId')
    const rules = createCoreRulebookRegistry({ interactionPackages: [installed] })
    let calls = 0
    const turn = new CharacterTurn({
      loop: officialCharacterLoop,
      address: world.manifest.address,
      store,
      leases,
      availability,
      rulebooks: rules,
      decide: async ({ request }) => {
        calls++
        if (calls === 1) {
          const affordances = request.context.affordances as WorldJsonObject[]
          const choices = affordances.find(offer => offer.actionType === 'interact')!.interactions as WorldJsonObject[]
          const option = choices.find(choice => choice.bindingId === 'binding:umbrella-take')!
          expect(option.definitionRef).toEqual({ id: 'base:take', version: 1 })
          return {
            decision: 'perform',
            actionType: 'interact',
            parameters: {
              targetRef: option.targetRef,
              bindingId: option.bindingId,
              definitionRef: option.definitionRef,
              arguments: {},
            },
          }
        }
        expect(request.continuation).toBe(true)
        expect(request.result?.status).toBe('accepted')
        expect(currentEntityState(store!.readEvents(world.manifest.address), 'entity:shared-umbrella')?.holderId).toBe(
          npc,
        )
        return {
          decision: 'publish',
          segments: [
            { type: 'narration', text: '她笑着抬起眼。' },
            { type: 'speech', text: '拿到了。' },
          ],
        }
      },
    })
    expect(await turn.run(npc, { maxCalls: 2 })).toMatchObject({ status: 'published', calls: 2 })
    const events = store.readEvents(world.manifest.address)
    expect(events.filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)
    expect(
      events.some(event => event.eventType === 'character.speak' && JSON.stringify(event.data).includes('拿到了。')),
    ).toBe(true)
    const resolution = events.find(
      event => event.eventType === 'action.resolved' && (event.data as WorldJsonObject).actionType === 'interact',
    )!
    const authority = store.readRoundAuthority(world.manifest.address, resolution.transactionId)!.authority
    expect(authority).toMatchObject({
      actorId: npc,
      status: 'accepted',
      action: {
        actionType: 'interact',
        parameters: { bindingId: 'binding:umbrella-take', definitionRef: { id: 'base:take', version: 1 } },
      },
    })
    // Re-adjudicate the committed action at its original prefix. The current NPC path stores its
    // actual action/result, rather than manufacturing the retired batch Authority 6 envelope.
    const prefix = events.slice(
      0,
      events.findIndex(event => event.transactionId === resolution.transactionId),
    )
    const replay = rules
      .resolve(world.manifest.rulebook.rulebookId, world.manifest.rulebook.version, 'replay', world.manifest.address)
      .resolve({
        manifest: world.manifest,
        manifestHash: world.manifestHash,
        events: prefix,
        characterId: npc,
        actionId: String(authority.actionId),
        asOfWorldSeq: prefix.length,
        roundId: store.committedRound(world.manifest.address, resolution.transactionId)!.roundId,
        resolutionAuthority: resolutionAuthority('agent', 'standard'),
        action: authority.action as { actionType: string; parameters: WorldJsonObject },
      })
    expect(replay.status).toBe('accepted')
    const trace = replay.interactionTrace!
    expect(Object.keys(trace).sort()).toEqual(['definitionSetHash', 'resolvedRoleBindingsHash', 'ruleTraceHash'])
    const registry = new InteractionRegistry()
    registry.install(installed)
    const frozen = registry.freeze({
      address: world.manifest.address,
      packages: pack.interactions.packages,
      definitions: pack.interactions.definitions,
      bindings: pack.interactions.bindings,
    })
    expect(trace.definitionSetHash).toBe(frozen.definitionSetHash)
    for (const value of Object.values(trace)) expect(value).toMatch(/^sha256:[0-9a-f]{64}$/u)
  } finally {
    availability?.close()
    leases?.close()
    store?.close()
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
