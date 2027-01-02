import { createHash, randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { SessionDeliveryAdapter, WorldStore, type UpgradeBranchManifestRequest } from '@perspectra/core/store'
import { brandId, interactionPackageDescription } from '@perspectra/sdk/contracts'
import { adaptCompiledWorldPack, compileWorldPackSource } from '@perspectra/world-pack'
import { assembleRoleplay, officialMemoryNoneProvider } from '../../apps/host/src/official-bundle.ts'
import { RevisionStore } from '../../apps/host/src/runtime/revision-store.ts'
import {
  WorldHostRuntime,
  type WorldHostCore,
  type WorldHostOptions,
} from '../../apps/host/src/runtime/world-runtime.ts'
import { TailRoundRuntime } from '../../apps/host/src/runtime/tail-runtime.ts'
import { readStoryNodes, restoreStoryNode, saveStoryNode } from '../../apps/host/src/story-nodes.ts'
import {
  exportStoryNode,
  importStoryNode,
  readSnapshotRevision,
  validateStorySnapshot,
} from '../../apps/host/src/story-share.ts'
import { backupLineDirectory, exportStoryTree, importStoryTree } from '../../apps/host/src/story-backup.ts'
import {
  durableJson,
  invalidateTailSelection,
  readRevisionHead,
  readTailSelection,
} from '../../apps/host/src/tail-storage.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'm3-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}
const hash = (digit: string) => 'sha256:' + digit.repeat(64)
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const metadata = { packId: 'pack:revision', packVersion: '1.0.0', packHash: hash('a'), manifestHash: hash('b') }

it('publishes immutable, idempotent snapshots including overlays, skipping linked directories', async () => {
  const root = tempRoot(),
    source = join(root, 'source'),
    library = join(root, 'library')
  mkdirSync(source)
  const store = new RevisionStore(library)
  expect(store.list()).toEqual([])
  expect(store.resolvePackDirectory(metadata.packHash)).toBeUndefined()
  writeFileSync(join(source, 'item'), 'one')
  writeFileSync(join(source, 'layer.json'), 'before')
  symlinkSync(root, join(source, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
  const first = await store.storePack(source, {
    ...metadata,
    extraFiles: { 'layer.json': '合成', 'assets/icon': Buffer.from([1, 2, 3]) },
  })
  const path = store.resolvePackDirectory(first.packHash)!
  expect(path).toBe(join(library, 'a'.repeat(64), 'pack'))
  expect(existsSync(join(path, 'outside'))).toBe(false)
  expect(first.files).toContainEqual({
    path: 'layer.json',
    size: 6,
    sha256: createHash('sha256').update('合成').digest('hex'),
  })
  expect(readFileSync(join(path, 'assets/icon'))).toEqual(Buffer.from([1, 2, 3]))
  writeFileSync(join(source, 'item'), 'two')
  expect(await store.storePack(source, metadata)).toEqual(first)
  expect(store.readMetadata(first.packHash)).toEqual(first)
  expect(readFileSync(join(path, 'item'), 'utf8')).toBe('one')
  const second = await store.storePack(source, { ...metadata, packHash: hash('c') })
  expect(store.has(second.packHash)).toBe(true)
  expect(store.list()).toEqual([first, second])
  for (const packHash of ['../outside', 'sha256:../outside', hash('A'), hash('1') + '/..']) {
    await expect(store.storePack(source, { ...metadata, packHash })).rejects.toThrow('哈希')
    expect(() => store.resolvePackDirectory(packHash)).toThrow('哈希')
  }
  for (const path of ['../x', '/x', 'C:/x', 'a\\..\\x']) {
    await expect(
      store.storePack(source, { ...metadata, packHash: hash('e'), extraFiles: { [path]: 'invalid' } }),
    ).rejects.toThrow('路径')
  }
  expect(readdirSync(library)).toHaveLength(2)
})
it.each(['content', 'missing', 'digest', 'added'])(
  'refuses a polluted revision on lookup and reuse (%s)',
  async kind => {
    const root = tempRoot(),
      source = join(root, 'source'),
      store = new RevisionStore(join(root, 'library'))
    mkdirSync(source)
    writeFileSync(join(source, 'item'), 'one')
    await store.storePack(source, metadata)
    const path = store.resolvePackDirectory(metadata.packHash)!
    if (kind === 'content') writeFileSync(join(path, 'item'), 'two')
    if (kind === 'missing') unlinkSync(join(path, 'item'))
    if (kind === 'added') writeFileSync(join(path, 'unexpected'), 'one')
    if (kind === 'digest') {
      const file = join(path, '..', 'revision.json'),
        data = json(file)
      data.files[0].sha256 = '0'.repeat(64)
      writeFileSync(file, JSON.stringify(data))
    }
    expect(() => store.resolvePackDirectory(metadata.packHash)).toThrow('修订文件')
    await expect(store.storePack(source, metadata)).rejects.toThrow('修订文件')
  },
)

const address = {
  tenantId: brandId('tenant:story-test', 'TenantId'),
  worldId: brandId('world:permanent', 'WorldId'),
  branchId: brandId('branch:permanent', 'BranchId'),
}
const ids = (name: string) => ({
  transactionId: brandId('transaction:' + name, 'TransactionId'),
  roundId: brandId('round:' + name, 'InteractionRoundId'),
  correlationId: name,
})
async function story() {
  const root = tempRoot(),
    source = join(root, 'line'),
    pack = join(root, 'pack')
  const library = new RevisionStore(join(root, 'revisions'))
  const options = { resolveRevisionPack: (hash: string) => library.resolvePackDirectory(hash) }
  const composition = assembleRoleplay()
  cpSync(resolve('examples/public-world'), pack, { recursive: true })
  mkdirSync(source)
  async function compile() {
    const compiled = await compileWorldPackSource(
      pack,
      composition.interactionPackages.map(interactionPackageDescription),
    )
    const spec = adaptCompiledWorldPack(compiled, {
      address,
      principalId: 'principal:story',
      sessionId: brandId('session:story', 'SessionId'),
    })
    await library.storePack(pack, { ...compiled, manifestHash: spec.manifestHash })
    return { ...spec, packHash: compiled.packHash, path: library.resolvePackDirectory(compiled.packHash)! }
  }
  const before = await compile()
  const file = join(source, 'world.sqlite')
  const store = new WorldStore(file)
  try {
    store.activateBranch({ ...ids('start'), address, ...before })
  } finally {
    store.close()
  }
  new SessionDeliveryAdapter(join(source, 'session.sqlite')).close()
  const save = (packHash: string, title: string) =>
    saveStoryNode(source, address, packHash, title, {}, null, source, {}, officialMemoryNoneProvider.id, {
      seams: { memory: [{ id: officialMemoryNoneProvider.id, version: officialMemoryNoneProvider.version }] },
    })
  const first = await save(before.packHash, '原版')
  async function upgrade() {
    const world = join(pack, 'world.json')
    writeFileSync(world, JSON.stringify({ ...json(world), title: '门廊便笺（修订版）' }))
    const after = await compile()
    const store = new WorldStore(file)
    try {
      const head = store.head(address)
      const request = {
        ...ids('upgrade'),
        address,
        expectedHeadSeq: head.headSeq,
        expectedTick: head.tick,
        fromManifestHash: before.manifestHash,
        toManifestHash: after.manifestHash,
        toManifest: after.manifest,
      }
      // Wave 0 has the event contract only. Use the dedicated Core transaction once the other M3 changes land.
      const core: WorldStore & { upgradeBranchManifest?: (request: UpgradeBranchManifestRequest) => unknown } = store
      if (core.upgradeBranchManifest) await core.upgradeBranchManifest(request)
      else {
        const db = new DatabaseSync(file)
        try {
          db.prepare('INSERT INTO world_manifests(manifest_hash,manifest_json) VALUES(?,?)').run(
            after.manifestHash,
            JSON.stringify(after.manifest),
          )
        } finally {
          db.close()
        }
        await store.commitRound({
          ...request,
          nextTick: head.tick + 1,
          outbox: [],
          events: [
            {
              eventType: 'pack.upgraded',
              eventVersion: 1,
              data: {
                fromManifestHash: before.manifestHash,
                toManifestHash: after.manifestHash,
                fromPackHash: before.packHash,
                toPackHash: after.packHash,
                revisionId: 'revision:2',
                upgradeKind: 'cosmetic',
              },
            },
          ],
        })
      }
    } finally {
      store.close()
    }
    return { after, second: await save(after.packHash, '修订版') }
  }
  return { root, source, pack, before, first, composition, options, upgrade }
}

it('binds permanent addresses and rebuilds memory from the original revision only when allowed', async () => {
  const { root, source, before, first, composition, options, upgrade } = await story()
  expect(first).toMatchObject({ worldId: address.worldId, manifestHash: before.manifestHash })
  const { after, second } = await upgrade()
  expect(second).toMatchObject({ worldId: address.worldId, manifestHash: after.manifestHash, parentNodeId: first.id })
  const original = join(source, 'story-nodes', first.id),
    check = join(root, 'check')
  cpSync(original, check, { recursive: true })
  await validateStorySnapshot(check, first, before.path, composition)
  for (const edit of [{ worldId: 'world:elsewhere' }, { manifestHash: hash('0') }])
    await expect(validateStorySnapshot(check, { ...first, ...edit }, before.path, composition)).rejects.toThrow(
      '不一致',
    )
  expect(() => restoreStoryNode(source, first.id, join(root, 'strict'), after.packHash)).toThrow('游戏包内容不同')
  expect(() =>
    restoreStoryNode(source, first.id, join(root, 'strict'), after.packHash, {
      allowedPackHashes: new Set([after.packHash]),
    }),
  ).toThrow()
  for (const policy of [{ allowRevisionRestore: true }, { allowedPackHashes: new Set([before.packHash]) }]) {
    const target = join(root, randomUUID())
    restoreStoryNode(source, first.id, target, after.packHash, policy)
    expect(json(join(target, 'rebuild-memory.json'))).toMatchObject({
      packHash: before.packHash,
      manifestHash: before.manifestHash,
    })
  }
  const archive = join(root, 'one.perspectra-story')
  await exportStoryNode(source, first.id, archive, after.path, composition, options)
  await expect(importStoryNode(archive, root, after.path, after.packHash, composition)).rejects.toThrow('内容完全相同')
  await expect(
    importStoryNode(archive, root, after.path, after.packHash, composition, { resolveRevisionPack: () => after.path }),
  ).rejects.toThrow('内容完全相同')
  const imported = await importStoryNode(archive, root, after.path, after.packHash, composition, options)
  expect(imported.node).toMatchObject({ worldId: address.worldId, packHash: before.packHash })
  expect(readSnapshotRevision(join(root, imported.id)).address).toEqual(address)
  const shared = json(archive)
  delete shared.node.manifestHash
  delete shared.node.worldId
  writeFileSync(archive, JSON.stringify(shared))
  await importStoryNode(archive, root, before.path, before.packHash, composition)
  for (const edit of [{ worldId: ' ' }, { manifestHash: 'sha256:bad' }, { extra: true }]) {
    writeFileSync(archive, JSON.stringify({ ...shared, node: { ...shared.node, ...edit } }))
    await expect(importStoryNode(archive, root, before.path, before.packHash, composition)).rejects.toThrow('清单无效')
  }
})

it('requires each revision in a real shared prefix and restores main and fork heads with different bindings', async () => {
  const { root, source, before, first, composition, options, upgrade } = await story()
  const { after, second } = await upgrade()
  const fork = randomUUID()
  mkdirSync(backupLineDirectory(source, fork), { recursive: true })
  const tree = {
    name: '演进',
    packHash: after.packHash,
    currentStorylineId: 'main',
    storylines: [
      { id: 'main', name: '主线', parentStorylineId: null, parentNodeId: null },
      { id: fork, name: '旧版分线', parentStorylineId: 'main', parentNodeId: first.id },
    ],
  }
  const archive = join(root, 'tree.perspectra-backup')
  await expect(exportStoryTree(source, tree, archive, after.path, composition)).rejects.toThrow('游戏包内容不同')
  expect(existsSync(archive)).toBe(false)
  await exportStoryTree(source, tree, archive, after.path, composition, options)
  const receiver = join(root, 'receiver')
  await expect(importStoryTree(archive, receiver, after.path, after.packHash, composition)).rejects.toThrow(
    '游戏包内容不同',
  )
  await expect(importStoryTree(archive, receiver, before.path, before.packHash, composition)).rejects.toThrow(
    '内容完全相同',
  )
  expect(readdirSync(receiver)).toEqual([])
  const { id } = await importStoryTree(archive, receiver, before.path, before.packHash, composition, options)
  const line = join(receiver, id)
  expect(readStoryNodes(line)).toEqual([first, second])
  expect(json(join(line, 'rebuild-memory.json'))).toMatchObject({
    packHash: after.packHash,
    manifestHash: after.manifestHash,
  })
  expect(json(join(backupLineDirectory(line, fork), 'rebuild-memory.json'))).toMatchObject({
    packHash: before.packHash,
    manifestHash: before.manifestHash,
  })
  const forged = json(archive)
  forged.tree.packHash = hash('0')
  writeFileSync(archive, JSON.stringify(forged))
  await expect(importStoryTree(archive, receiver, after.path, after.packHash, composition, options)).rejects.toThrow(
    '内容完全相同',
  )
  const db = new DatabaseSync(join(line, 'world.sqlite'))
  try {
    db.prepare(
      "UPDATE events SET data_json=json_set(data_json,'$.fromManifestHash',?) WHERE event_type='pack.upgraded'",
    ).run(hash('0'))
  } finally {
    db.close()
  }
  expect(() => readSnapshotRevision(line)).toThrow('升级链')
})

it('expires a legacy tail without hashes when an upgrade follows its selected head', async () => {
  const { source, composition, first, upgrade } = await story()
  const { after } = await upgrade()
  const id = randomUUID()
  durableJson(join(source, 'current-world.json'), {
    directory: '.',
    version: randomUUID(),
    tail: {
      id,
      base: randomUUID(),
      environment: 'legacy',
      input: { text: '旧回合' },
      headSeq: first.headSeq,
      tick: first.tick,
      activityRandom: [],
    },
  })
  // The current wave's world preparation still derives addresses from pack hashes. Isolate only that mount.
  const anchors: boolean[] = []
  const mounted = {
    address,
    packHash: after.packHash,
    mountedEnvironment: () => 'legacy',
    setTailAnchored: (value: boolean) => anchors.push(value),
    state: async () => ({}),
    abortForClose: () => {},
    close: async () => {},
  } as unknown as WorldHostCore
  const owner = await TailRoundRuntime.open(
    {
      dataDirectory: source,
      packPath: after.path,
      composition,
      models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
    },
    async () => mounted,
  )
  try {
    expect(anchors.at(-1)).toBe(false)
    expect(readTailSelection(source)?.tail).toBeNull()
    expect((await owner.state()).tailRound?.canRegenerate).toBe(false)
    await expect(owner.regenerate(id, randomUUID())).rejects.toThrow('旧回合候选已失效')
    await expect(owner.selectCandidate(id, id, randomUUID())).rejects.toThrow('旧回合候选已失效')
  } finally {
    await owner.close()
  }
})
function runtimeOptions(dataDirectory: string): WorldHostOptions {
  return {
    dataDirectory,
    packPath: packFixture('dynamic-scheduling'),
    models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
    plugins: {
      llm: {
        id: 'test-revision',
        version: '1.0.0',
        open: async () => ({ send: async () => ({ decision: 'abstain' }) }),
      },
    },
  }
}
it.each(['packHash', 'manifestHash'] as const)('revokes candidates on mount after a %s change', async field => {
  const root = tempRoot(),
    options = runtimeOptions(root)
  expect(invalidateTailSelection(root)).toBe(false)
  const runtime = await WorldHostRuntime.create(options)
  try {
    await runtime.submit('留在这里。')
  } finally {
    await runtime.close()
  }
  const selection = readTailSelection(root)!,
    tail = selection.tail!
  expect(tail.packHash).toMatch(/^sha256:[a-f0-9]{64}$/)
  expect(tail.manifestHash).toEqual(readRevisionHead(root, runtime.address).activeManifestHash)
  expect(invalidateTailSelection(root)).toBe(true)
  expect(invalidateTailSelection(root)).toBe(false)
  const write = (value: string) =>
    durableJson(join(root, 'current-world.json'), { ...selection, tail: { ...tail, [field]: value } })
  write('bad')
  expect(() => readTailSelection(root)).toThrow('损坏')
  write(hash('0'))
  const reopened = await WorldHostRuntime.create(options)
  try {
    expect(readTailSelection(root)).toEqual({ ...selection, tail: null })
    expect((await reopened.state()).tailRound).toMatchObject({ id: null, canRegenerate: false })
    await expect(reopened.regenerate(tail.id, randomUUID())).rejects.toThrow('旧回合候选已失效')
    await expect(reopened.selectCandidate(tail.id, tail.id, randomUUID())).rejects.toThrow('旧回合候选已失效')
  } finally {
    await reopened.close()
  }
})
it('checks the revision again before replay or selection and refuses mismatched rebuild metadata', async () => {
  const root = tempRoot(),
    data = join(root, 'data'),
    options = runtimeOptions(data)
  const runtime = await WorldHostRuntime.create(options)
  try {
    const { tailRound } = await runtime.submit('看一看。')
    const node = await runtime.saveNode('尾轮')
    const target = join(root, 'restored')
    restoreStoryNode(data, node.id, target, node.packHash)
    const file = join(target, 'rebuild-memory.json')
    durableJson(file, { ...json(file), manifestHash: hash('0') })
    await expect(WorldHostRuntime.create(runtimeOptions(target))).rejects.toThrow('生效清单')
    expect(existsSync(file)).toBe(true)
    const db = new DatabaseSync(join(data, 'world.sqlite'))
    try {
      db.exec('PRAGMA foreign_keys=OFF')
      db.prepare('UPDATE branch_activations SET manifest_hash=?').run(hash('0'))
      const id = tailRound!.id!
      await expect(runtime.regenerate(id, randomUUID())).rejects.toThrow('旧回合候选已失效')
      await expect(runtime.selectCandidate(id, id, randomUUID())).rejects.toThrow('旧回合候选已失效')
    } finally {
      db.prepare('UPDATE branch_activations SET manifest_hash=?').run(node.manifestHash!)
      db.close()
    }
  } finally {
    await runtime.close()
  }
})
