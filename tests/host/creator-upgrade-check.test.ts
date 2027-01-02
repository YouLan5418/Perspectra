import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { WorldStore, WriterLeaseService, readStoredBranchIdentity } from '@perspectra/core/store'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { pendingExternalActions } from '../../apps/host/src/runtime/creator-queries.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels } from '../support/fake-provider.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'creator-upgrade-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = join(root, 'pack')
  const dataDirectory = join(root, 'save')
  writeFixture(packPath, 'porch-note')
  const check = (...args: string[]) => runEditorCli(['upgrade-check', packPath, dataDirectory, ...args])
  async function save() {
    const runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      composition: assembleRoleplay(),
      models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
    })
    await runtime.close()
  }
  // Include directories and SQLite sidecars so that even newly created files fail the comparison.
  const snapshot = () =>
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .sort()
      .map(name => {
        const file = join(root, name)
        return [name, statSync(file).isFile() ? createHash('sha256').update(readFileSync(file)).digest('hex') : null]
      })
  return { root, packPath, dataDirectory, check, save, snapshot }
}

it('reports an unchanged revision and checks both ordered layers without touching the save or sources', async () => {
  const f = fixture()
  await f.save()
  const base = await compileWorldPackSource(f.packPath)
  const before = f.snapshot()
  await expect(f.check()).resolves.toMatchObject({
    compatible: true,
    kind: 'unchanged',
    message: expect.stringContaining('无需升级'),
    fromPackHash: base.packHash,
    toPackHash: base.packHash,
    issues: [],
  })
  expect(f.snapshot()).toEqual(before)
  const layers = ['books', 'gifts'].map(id => {
    const layer = join(f.root, id)
    mkdirSync(layer)
    writeFileSync(
      join(layer, 'worldpack.source.json'),
      JSON.stringify({
        schemaVersion: 'worldpack-layer/v1',
        packId: id,
        packVersion: '1.0.0',
        entityFiles: ['entities.json'],
      }),
    )
    writeFileSync(
      join(layer, 'entities.json'),
      JSON.stringify({
        schemaVersion: 'worldpack-entities/v2',
        entities: [{ entityId: id, kind: '物品', locationId: 'location:start' }],
      }),
    )
    return layer
  })
  const target = await compileWorldPackSource(f.packPath, [], { layers })
  const withLayers = f.snapshot()
  await expect(f.check(...layers.flatMap(path => ['--layer', path]))).resolves.toEqual({
    compatible: true,
    kind: 'additive',
    fromPackHash: base.packHash,
    toPackHash: target.packHash,
    fromManifestHash: expect.any(String),
    toManifestHash: expect.any(String),
    revisionId: expect.any(String),
    issues: [],
  })
  expect(f.snapshot()).toEqual(withLayers)
})

it('reports only pending action metadata and the requested item path on a disposable save copy', async () => {
  const f = fixture()
  const file = join(f.packPath, 'entities.json')
  const source = JSON.parse(readFileSync(file, 'utf8'))
  source.entities.unshift({
    entityId: 'entity:box',
    kind: 'box',
    parent: { kind: 'character', id: 'character:companion' },
    access: { open: false, transparent: true },
  })
  source.entities[1].parent = { kind: 'entity', id: 'entity:box' }
  writeFileSync(file, JSON.stringify(source))
  await f.save()
  const db = join(f.dataDirectory, 'world.sqlite')
  const { address } = readStoredBranchIdentity(db)
  const store = new WorldStore(db)
  const leases = new WriterLeaseService(db)
  try {
    const lease = leases.acquire(address, 'inspection-fixture')
    try {
      expect(
        await store.withExternalActionFence(address, lease.fencingToken, () =>
          store.reserveExternalAction(address, {
            actionId: 'deliver',
            capability: 'device',
            version: '1',
            method: 'private-method',
            actorId: 'character:companion',
            operation: 'deliver',
            argumentsHash: 'private-hash',
            asyncReceipt: true,
            conflictResources: ['inventory'],
            deadlineMs: Date.now() + 60000,
            baseSeq: store.head(address).headSeq,
          }),
        ),
      ).toBe(true)
    } finally {
      leases.release(address, lease.ownerId, lease.fencingToken)
    }
  } finally {
    leases.close()
    store.close()
  }
  // Live creator-debug filters by committed events so uncommitted intents never leak via playtest tokens.
  const verifyStore = new WorldStore(db)
  try {
    expect(pendingExternalActions(verifyStore, address, verifyStore.readEvents(address))).toEqual([])
  } finally {
    verifyStore.close()
  }
  const before = f.snapshot()
  const inspect = (...args: string[]) => runEditorCli(['save-inspect', f.dataDirectory, ...args])
  const result = await inspect('entity:opener')
  expect(result).toMatchObject({
    pendingExternalActions: [
      { actorId: 'character:companion', actionId: 'deliver', dispatch: 'intent', conflictResources: ['inventory'] },
    ],
    history: [
      {
        after: {
          entityId: 'entity:opener',
          ancestorEntityIds: ['entity:box'],
          effectiveHolderId: 'character:companion',
          effectiveLocationId: 'location:start',
          holderId: null,
        },
      },
    ],
  })
  expect(JSON.stringify(result)).not.toMatch(/private-method|private-hash|argumentsHash|terminal_json|memory/u)
  expect(await inspect()).not.toHaveProperty('history')
  await expect(inspect('entity:unknown')).rejects.toThrow('未找到该物品')
  expect(f.snapshot()).toEqual(before)
})

it('returns only conflict codes and schema paths when a private fact gains an audience', async () => {
  const f = fixture()
  const path = join(f.packPath, 'world.json')
  const world = JSON.parse(readFileSync(path, 'utf8'))
  const fact = { factId: 'private-clue', proposition: { text: '私密线索' }, initialAudience: ['character:companion'] }
  const write = () => writeFileSync(path, JSON.stringify({ ...world, initialFacts: [fact] }))
  write()
  await f.save()
  fact.initialAudience.push('character:player')
  write()
  const before = f.snapshot()
  const report = await f.check()
  expect(report).toEqual({
    compatible: false,
    kind: 'breaking',
    fromPackHash: expect.any(String),
    toPackHash: expect.any(String),
    fromManifestHash: expect.any(String),
    toManifestHash: expect.any(String),
    revisionId: expect.any(String),
    issues: [{ code: 'AUDIENCE_EXPANDED', path: 'contentPack.initialFacts' }],
  })
  expect(JSON.stringify(report)).not.toMatch(/private-clue|私密线索|creator-upgrade-|character:|scripts|events/u)
  expect(f.snapshot()).toEqual(before)
})

it('rejects a missing save without creating it and keeps raw compiler diagnostics private', async () => {
  const f = fixture()
  await expect(f.check()).rejects.toThrow(/^未找到可升级的存档，请选择已有的故事线目录。$/u)
  expect(existsSync(f.dataDirectory)).toBe(false)
  await f.save()
  const record = join(f.dataDirectory, 'plugin-set.json')
  const original = readFileSync(record)
  writeFileSync(record, 'private-invalid-plugin-config')
  const damaged = f.snapshot()
  const conflict = await f.check()
  expect(conflict).toMatchObject({ compatible: false, kind: 'unchanged' })
  expect(conflict).toHaveProperty('issues', [{ code: 'GAMEPLAY_INCOMPATIBLE', path: 'gameplay' }])
  expect(conflict).not.toHaveProperty('message')
  expect(f.snapshot()).toEqual(damaged)
  writeFileSync(record, original)
  writeFileSync(join(f.packPath, 'world.json'), 'private-invalid-json')
  const before = f.snapshot()
  await expect(f.check()).rejects.toThrow(/^升级预检失败，请检查世界包、扩展层和存档是否完整。$/u)
  expect(f.snapshot()).toEqual(before)
})
