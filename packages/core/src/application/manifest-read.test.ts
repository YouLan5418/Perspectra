import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import * as contracts from '@perspectra/sdk/contracts'
import {
  readRuntimeManifest,
  runtimeManifestFromStored,
  runtimeManifestFromStoredRecord,
} from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { WorldApplication } from './world-application.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'fresh-manifest-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const worldPath = join(directory, 'world.sqlite')
  const app = new WorldApplication({
    worldPath,
    sessionPath: join(directory, 'session.sqlite'),
    memoryPath: join(directory, 'memory.sqlite'),
    interactionPackages: [basicInteractionPackage],
  })
  cleanup.push(() => app.close())
  const world = frozenInteractionWorld()
  app.activate(world)
  const open = () => {
    const store = new WorldStore(worldPath)
    cleanup.push(() => store.close())
    return store
  }
  return { app, address: world.manifest.address, worldPath, open }
}

it('validates fresh JSON without re-encoding it, but fully checks any escaped value', () => {
  const { address, open } = fixture()
  const store = open()
  const canonical = vi.spyOn(contracts, 'canonicalizeWorldJson')
  const count = (record: { manifest: unknown }) =>
    canonical.mock.calls.filter(([value]) => value === record.manifest).length
  const old = store.readManifest(address)!
  expect(runtimeManifestFromStoredRecord(old)).toBe(old.manifest)
  expect(count(old)).toBe(1)
  const fresh = readRuntimeManifest(store, address)!
  expect(fresh).toStrictEqual(old)
  expect(count(fresh)).toBe(0)
  expect(fresh.manifest).not.toBe(old.manifest)
  // The structural parser alone cannot detect an invalid character name.
  Object.assign(fresh.manifest.characters[0]!, { name: '\ud800' })
  expect(() => runtimeManifestFromStored(fresh.manifest)).toThrow('unpaired')
  expect(() => runtimeManifestFromStoredRecord(fresh)).toThrow('unpaired')
  expect(readRuntimeManifest(store, address)).toStrictEqual(old)
})

it('requires the complete activation before a child may inherit its manifest', () => {
  const { address, open } = fixture()
  const store = open()
  const head = store.head(address)
  for (const cut of [0, 1, head.headSeq - 1]) {
    const child = { ...address, branchId: contracts.brandId('branch:partial-' + cut, 'BranchId') }
    expect(() => store.forkBranch(address, child, cut)).toThrow(/activation|transaction/)
    expect(store.readManifest(child)).toBeUndefined()
  }
  expect(store.readEventsRange(address, 0, 1)).toHaveLength(1)
})

it('rejects an old child that inherits a manifest without its activation facts', () => {
  const { address, worldPath, open } = fixture()
  const store = open()
  const child = { ...address, branchId: contracts.brandId('branch:legacy-cut', 'BranchId') }
  store.forkBranch(address, child, store.head(address).headSeq)
  const db = new DatabaseSync(worldPath)
  try {
    db.prepare('UPDATE branches SET fork_seq=0 WHERE address_key=?').run(contracts.worldAddressKey(child))
    db.prepare("UPDATE heads SET head_seq=0,tick=0,event_hash='genesis' WHERE address_key=?").run(
      contracts.worldAddressKey(child),
    )
  } finally {
    db.close()
  }
  expect(store.readEvents(child)).toEqual([])
  expect(() => store.verifyBranchIntegrity(child)).toThrow(/activation|transaction/)
})

it('follows inherited branch activation, reopening and missing-branch semantics', () => {
  const { address, open, worldPath } = fixture()
  const child = { ...address, branchId: contracts.brandId('branch:child', 'BranchId') }
  const store = new WorldStore(worldPath)
  let old
  try {
    expect(readRuntimeManifest(store, child)).toBeUndefined()
    store.forkBranch(address, child, store.head(address).headSeq)
    old = store.readManifest(address)!
    expect(readRuntimeManifest(store, child)).toStrictEqual(old)
  } finally {
    store.close()
  }
  const reopened = open()
  for (const branch of [address, child, address]) {
    expect(readRuntimeManifest(reopened, branch)).toStrictEqual(old)
  }
})

it('preserves full durable JSON validation, runtime policy and registry failures, even after a successful read', () => {
  const { address, open, worldPath } = fixture()
  const store = open()
  const { manifest, manifestHash } = readRuntimeManifest(store, address)!
  const db = new DatabaseSync(worldPath)
  cleanup.push(() => db.close())
  const update = db.prepare('UPDATE world_manifests SET manifest_json=? WHERE manifest_hash=?')
  for (const [change, error] of [
    [{ locations: [{ name: '\ud800' }] }, 'unpaired'],
    [{ schemaVersion: 9 }, 'schemaVersion'],
    [{ playerInputPolicy: { version: 'unknown' } }, 'playerInputPolicy'],
    [{ contentPack: { ...manifest.contentPack, registryLocks: [] } }, 'registryLocks'],
  ] as const) {
    expect(update.run(JSON.stringify({ ...manifest, ...change }), manifestHash).changes).toBe(1)
    expect(() => runtimeManifestFromStoredRecord(store.readManifest(address))).toThrow(error)
    expect(() => readRuntimeManifest(store, address)).toThrow(error)
  }
})

it.each(['replay', 'mount', 'audit', 'inherited', 'missing'] as const)(
  'checks the stored manifest against its digest on %s',
  async operation => {
    const { app, address, open, worldPath } = fixture()
    const store = open()
    const target =
      operation === 'inherited' ? { ...address, branchId: contracts.brandId('branch:inherited', 'BranchId') } : address
    if (operation === 'inherited') store.forkBranch(address, target, store.head(address).headSeq)
    const db = new DatabaseSync(worldPath)
    try {
      const { manifest, manifestHash } = store.readManifest(address)!
      if (operation === 'missing') {
        db.exec('PRAGMA foreign_keys=OFF')
        expect(db.prepare('DELETE FROM world_manifests WHERE manifest_hash=?').run(manifestHash).changes).toBe(1)
      } else {
        const edited = structuredClone(manifest) as { characters: Array<{ name: string }> }
        edited.characters[0]!.name = 'Edited name'
        expect(
          db
            .prepare('UPDATE world_manifests SET manifest_json=? WHERE manifest_hash=?')
            .run(JSON.stringify(edited), manifestHash).changes,
        ).toBe(1)
      }
    } finally {
      db.close()
    }
    const mismatch = { envelope: { errorCode: 'BUNDLE_HASH_MISMATCH' } }
    if (operation === 'replay') expect(() => app.activate(frozenInteractionWorld())).toThrow(/manifest/i)
    else if (operation === 'mount') await expect(app.head(address)).rejects.toMatchObject(mismatch)
    else expect(() => store.verifyBranchIntegrity(target)).toThrow(/manifest/i)
  },
)

it('does not reuse player authorization from a previous successful view or action list', async () => {
  const { app, address } = fixture()
  const player = contracts.brandId('character:player', 'CharacterId')
  const npc = contracts.brandId('character:npc', 'CharacterId')
  const first = await app.characterViewForPrincipal(address, 'principal:player', player)
  const options = await app.playerAffordancesForPrincipal(address, 'principal:player', player)
  const unauthorized = { envelope: { errorCode: 'UNAUTHORIZED' } }
  await expect(app.characterViewForPrincipal(address, 'principal:player', npc)).rejects.toMatchObject(unauthorized)
  await expect(app.playerAffordancesForPrincipal(address, 'principal:other', player)).rejects.toMatchObject(
    unauthorized,
  )
  await expect(app.characterViewForPrincipal(address, 'principal:player', player)).resolves.toStrictEqual(first)
  await expect(app.playerAffordancesForPrincipal(address, 'principal:player', player)).resolves.toStrictEqual(options)
})
