import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldApplication } from '@perspectra/core'
import { FrozenInteractionRulebook } from '@perspectra/core/kernel'
import { interactionPackageHash } from '@perspectra/core/interactions'
import { hashWorldJson } from '@perspectra/sdk/contracts'
import { createGameplayRuntime } from '../../../apps/host/src/gameplay/index.ts'
import { OperationRegistry } from '../../../apps/host/src/gameplay/operation-registry.ts'
import { investigationGameplay, searchOperation } from '../../../packages/sdk/src/gameplay.example.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../fixtures/frozen-interaction-world.ts'

it('preserves both Core versions of an interaction without choosing one for an unversioned lookup', () => {
  const id = 'base:take'
  const { manifest } = frozenInteractionWorld()
  const v1 = basicInteractionPackage.definitions.find(def => def.spec.id === id)!
  const v2 = { ...v1, spec: { ...v1.spec, version: 2 } }
  const pack = { ...basicInteractionPackage, definitions: [...basicInteractionPackage.definitions, v2] }
  const lock = { ...pack.lock, implementationHash: interactionPackageHash(pack) }
  const definitions = [
    ...manifest.interactionCatalog.definitions,
    {
      ref: { id, version: 2 },
      definitionHash: hashWorldJson('interaction-definition/v1', v2.spec),
      implementationHash: v2.implementationHash,
    },
  ]
  const bindings = manifest.interactionCatalog.bindings.map(binding =>
    binding.definitionRef.id === id && binding.targetRef.id === 'entity:other'
      ? { ...binding, definitionRef: { id, version: 2 } }
      : binding,
  )
  const interactionCatalog = { ...manifest.interactionCatalog, packages: [lock], definitions, bindings }
  const selected = { ...manifest, interactionCatalog }
  // Validate the same locks and bindings that the world activation path adopts.
  new FrozenInteractionRulebook([{ ...pack, lock }]).adopt(selected, hashWorldJson('compiled-world-manifest', selected))

  const registry = new OperationRegistry(selected)
  expect(
    registry
      .list()
      .filter(op => op.id === id)
      .map(op => op.version)
      .sort(),
  ).toEqual([1, 2])
  expect(registry.known(id)).toBe(true)
  expect(registry.describe(id)).toBeUndefined()
  for (const version of [1, 2]) expect(registry.describe(id, version)).toMatchObject({ id, version, route: 'rulebook' })
  expect(registry.describe(id, 3)).toBeUndefined()
  expect(
    () =>
      new OperationRegistry({
        ...selected,
        interactionCatalog: { ...interactionCatalog, definitions: [...definitions, definitions.at(-1)!] },
      }),
  ).toThrow('GAMEPLAY_DUPLICATE_OPERATION')
})

it('rolls back a module when its cycle hook cannot register, then allows a clean retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'operation-registration-'))
  const app = new WorldApplication({
    worldPath: join(root, 'world.sqlite'),
    sessionPath: join(root, 'session.sqlite'),
    memoryPath: join(root, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  onTestFinished(async () => {
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  app.activate(world)
  const address = world.manifest.address
  const scope = await app.createInstanceScope()
  const engine = await app.createExecutionEngine({ scope, address })
  const gameplay = await createGameplayRuntime(app, {
    scope,
    address,
    engine,
    availableServices: ['status', 'activities'],
  })
  const release = engine.registerCoreCycleEndHook({
    pluginId: investigationGameplay.id,
    hookId: 'gameplay',
    resolve: () => undefined,
  })
  const before = gameplay.operations.list()
  const register = () => gameplay.register(investigationGameplay, { cluePrefix: 'clue:', maxEnergy: 3 })
  expect(register).toThrow('cycle hook is already registered')
  expect(gameplay.ownsOperation(searchOperation.id)).toBe(false)
  expect(gameplay.operations.list()).toEqual(before)
  expect(gameplay.operations.activity('investigation-site')).toBeUndefined()
  expect(engine.hooks()).toHaveLength(1)
  release()
  register()
  await gameplay.initialize()
  expect(gameplay.ownsOperation(searchOperation.id)).toBe(true)
  expect(engine.hooks()).toHaveLength(1)
})
