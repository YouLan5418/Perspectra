import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, onTestFinished } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { WorldStore } from '@perspectra/core/store'
import type { RulebookResolver } from '@perspectra/core/kernel'
import { brandId, type WorldAddress } from '@perspectra/sdk/contracts'
import { frozenIntentWorld } from '../fixtures/player-intent-world.ts'
import { basicInteractionPackage } from '../fixtures/frozen-interaction-world.ts'

it.each(['child', 'parent', 'both'])('looks up gameplay by the executing branch with %s bindings', async mode => {
  const dir = mkdtempSync(join(tmpdir(), 'gameplay-branch-'))
  const worldPath = join(dir, 'world.sqlite')
  const app = new WorldApplication({
    worldPath,
    sessionPath: join(dir, 'session.sqlite'),
    memoryPath: join(dir, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  const store = new WorldStore(worldPath)
  onTestFinished(async () => {
    store.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const world = frozenIntentWorld()
  app.activate(world)
  const parent = world.manifest.address
  const child = { ...parent, branchId: brandId('branch:child', 'BranchId') }
  await app.admin.forkAtHead(parent, child, 'independent bindings', 'fork')
  const calls: string[] = []
  const bind = async (address: WorldAddress, label: 'parent' | 'child') => {
    const scope = await app.createInstanceScope()
    const engine = await app.createExecutionEngine({ scope, address })
    await app.attachGameplay({
      scope,
      address,
      engine,
      create: () => ({
        close() {},
        projectContext() {
          return {}
        },
        resolver(base: RulebookResolver): RulebookResolver {
          return {
            affordances(context) {
              calls.push(label + ':offers')
              return base.affordances(context).filter(row => row.actionType !== (label === 'parent' ? 'speak' : 'move'))
            },
            resolve(context) {
              calls.push(label + ':resolve')
              return base.resolve(context)
            },
          }
        },
      }),
    })
  }
  if (mode !== 'child') await bind(parent, 'parent')
  if (mode !== 'parent') await bind(child, 'child')
  const { principalId, characterId } = world.manifest.playerBindings[0]!
  const offers = await app.playerAffordancesForPrincipal(child, principalId, characterId)
  expect.soft(offers.some(offer => offer.actionType === 'move')).toBe(mode === 'parent')
  expect.soft(offers.some(offer => offer.actionType === 'speak')).toBe(true)
  const result = await app.submitText(child, {
    text: 'child only',
    principalId,
    idempotencyKey: 'speak',
    correlationId: 'child',
  })
  expect(result.status).toBe('submitted')
  expect(calls.some(value => value.startsWith('parent:'))).toBe(false)
  expect(calls.includes('child:resolve')).toBe(mode !== 'parent')
  expect(store.head(parent).tick).toBe(0)
  expect(store.head(child).tick).toBe(1)
  expect(store.readManifest(child)).toEqual(store.readManifest(parent))
})
