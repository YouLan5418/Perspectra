import { interactionPackageHash } from '@perspectra/core/interactions'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { exportStoryNode, importStoryNode } from '../../apps/host/src/story-share.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { ScriptedModel } from '../../packages/providers/src/scripted-model/index.ts'
import { createItemCustodyTestPackage } from '../fixtures/item-custody-package.ts'
import { writeFixture } from '../fixtures/world-source.ts'

const player = 'character:player'
const id = 'base:take'

function dualPackage() {
  const original = createItemCustodyTestPackage()
  const first = original.definitions.find(d => d.spec.id === id)!
  const second = { ...first, spec: { ...first.spec, version: 2 } }
  const pack = { ...original, definitions: [...original.definitions, second] }
  return { ...pack, lock: { ...pack.lock, implementationHash: interactionPackageHash(pack) } }
}

async function openWorld(nearby: number, deny: boolean, storyNodes = false) {
  const root = mkdtempSync(join(tmpdir(), 'versioned-view-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const packPath = join(root, 'pack')
  writeFixture(packPath, 'prototype-g1')
  const read = (name: string) => JSON.parse(readFileSync(join(packPath, name), 'utf8'))
  const write = (name: string, data: unknown) => writeFileSync(join(packPath, name), JSON.stringify(data))
  const manifest = read('worldpack.source.json')
  // Install only the Core item rules, leaving the fixture's script-based pickup out of this world.
  delete manifest.scripts
  manifest.assetFiles = []
  manifest.plugins = {}
  if (deny) manifest.operationGrants = { characters: { [player]: { deny: [id] } } }
  write('worldpack.source.json', manifest)

  const pack = dualPackage()
  const refs = [1, 2].map(version => ({ id, version }))
  write('interactions.json', {
    schemaVersion: 'worldpack-interactions/v1',
    packages: [pack.lock.ref],
    definitions: refs,
  })
  const source = read('entities.json')
  for (const [i, ref] of refs.entries()) {
    const entity = source.entities[i]
    entity.locationId = ref.version === nearby ? 'location:front-room' : 'location:back-room'
    entity.interactionBindings = [{ bindingId: 'binding:take-' + ref.version, definition: ref, config: {} }]
  }
  write('entities.json', source)

  const model = new ScriptedModel()
  const composition = { ...assembleRoleplay({ llmTransport: model.provider }), interactionPackages: [pack] }
  const options = { packPath, dataDirectory: join(root, 'data'), models: model.models, composition, storyNodes }
  const runtime = await WorldHostRuntime.create(options)
  onTestFinished(() => runtime.close())
  return { root, refs, options, runtime }
}

it('shares and restores a story with both installed Core versions and refuses a missing package', async () => {
  const { root, options, runtime } = await openWorld(2, false, true)
  const node = await runtime.saveNode('旧版和新版物品')
  await runtime.close()
  const archive = join(root, 'item.perspectra-story')
  const { packPath, dataDirectory, composition } = options
  await exportStoryNode(dataDirectory, node.id, archive, packPath, composition)
  const receiver = join(root, 'imported')
  await expect(importStoryNode(archive, receiver, packPath, node.packHash)).rejects.toThrow(
    'is not installed by the Host',
  )
  const restored = await importStoryNode(archive, receiver, packPath, node.packHash, composition)
  const reopened = await WorldHostRuntime.create({ ...options, dataDirectory: join(receiver, restored.id) })
  onTestFinished(() => reopened.close())
  const inspection = reopened.creatorInspection({ characterId: player }).character!.operationProjection!
  expect(inspection.registered.filter(op => op.id === id).map(op => op.version)).toEqual([1, 2])
  expect(inspection.candidates!.operations.filter(ref => ref.id === id)).toEqual([{ id, version: 2 }])
})

it.each([
  { nearby: 1, deny: false },
  { nearby: 2, deny: false },
  { nearby: 1, deny: true },
  { nearby: 2, deny: true },
])('reports the available Core version in one installed row (nearby=$nearby, deny=$deny)', async ({ nearby, deny }) => {
  const { runtime, refs } = await openWorld(nearby, deny)
  const expected = deny ? [] : [{ id, version: nearby }]
  const choices = (actor: string) =>
    runtime
      .characterAffordances(actor)
      .flatMap(action => action.interactions ?? [])
      .map(option => option.definitionRef as WorldJsonObject)
      .filter(ref => ref.id === id)
  expect(choices(player)).toEqual(expected)
  expect(choices('character:companion')).toEqual([{ id, version: nearby }])
  const snapshot = runtime.creatorInspection({ characterId: player })
  const projection = snapshot.character?.operationProjection
  expect(projection?.registered.filter(op => op.id === id)).toMatchObject(refs.map(ref => ({ ...ref, granted: !deny })))
  expect(projection?.candidates?.operations.filter(op => op.id === id)).toEqual(expected)
  const rows = snapshot.runtimeCapabilities?.filter(entry => entry.kind === 'operation' && entry.key === id)
  expect(rows).toHaveLength(1)
  expect(rows?.[0]).toMatchObject({
    id: 'operation/' + id,
    operationVersions: [1, 2],
    offeredVersions: expected.map(ref => ref.version),
    offeredToPlayer: !deny,
  })
})
