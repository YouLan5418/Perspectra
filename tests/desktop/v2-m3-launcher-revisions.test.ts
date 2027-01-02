import { randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { readStoredBranchIdentity, WorldStore } from '@perspectra/core/store'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { RevisionStore } from '../../apps/host/src/runtime/revision-store.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { readSnapshotRevision } from '../../apps/host/src/story-share.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value))
const cabinet = {
  entityId: 'cabinet',
  kind: '柜子',
  locationId: 'location:front-room',
  access: { open: true, transparent: false },
}
const template = { templateId: 'box', kind: '木盒', access: { open: false, transparent: true } }

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'launcher-m3-'))
  const pack = join(root, 'pack')
  const provider = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  const cores: LauncherCore[] = []
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    for (const core of cores) await core.close()
    await provider.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  writeFixture(pack, 'prototype-g1')
  mkdirSync(join(pack, 'frontend'))
  write(join(pack, 'frontend', 'manifest.json'), { apiVersion: 1, capabilities: ['view'] })
  const page = join(pack, 'frontend', 'index.html')
  writeFileSync(page, '<p>1</p>')
  const entities = join(pack, 'entities.json')
  const base = json(entities)
  write(entities, {
    ...base,
    entities: [...base.entities, { entityId: 'old', kind: '信封', locationId: 'location:front-room' }],
  })
  const addCabinet = () => {
    const before = json(entities)
    write(entities, { ...before, entities: [...before.entities, cabinet], templates: [template] })
    const source = join(pack, 'worldpack.source.json')
    write(source, { ...json(source), packVersion: '2.1.0' })
  }
  const launcher = async (name: string) => {
    const core = new LauncherCore(resolve('.'), join(root, name))
    cores.push(core)
    await core.initialize()
    return core
  }
  const core = await launcher('source')
  const load = (target = core) => target.handle({ operation: 'load', path: pack })
  await load()
  const { id: packageId, hash: v1, version } = core.snapshot().packs[0]!
  const id = randomUUID()
  await core.handle({ operation: 'preferences', theme: 'system', largeText: false, memoryNone: true })
  await core.handle({
    operation: 'connection-save',
    connection: { id, name: '本地', protocol: 'openai', endpoint: provider.endpoint },
  })
  await core.handle({
    operation: 'create',
    name: '故事',
    packageId,
    models: { decision: { connectionId: id, model: 'fixture' } },
  })
  const instanceId = core.snapshot().instances[0]!.id
  const directory = join(core.root, 'instances', instanceId)
  const database = join(directory, 'world.sqlite')
  const index = join(core.root, 'launcher.json')
  const revisions = join(core.root, 'revisions')
  const store = new RevisionStore(revisions)
  const request = (operation: string, fields: Record<string, unknown> = {}) =>
    core.handle({ operation, instanceId, ...fields })
  const save = async (
    input: string | undefined,
    packPath = pack,
    dataDirectory = directory,
    storyParentNodeId?: string,
  ) => {
    const runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      composition: assembleRoleplay(),
      models: fakeModels(provider.endpoint),
      ...(storyParentNodeId && { storyParentNodeId }),
    })
    try {
      if (input) await runtime.submit(input)
      const items = projectPlayerView(await runtime.state()).items?.map(item => item.id)
      const node = await runtime.saveNode('在前室')
      return { items, node }
    } finally {
      await runtime.close()
    }
  }
  const bytes = () =>
    [database, index, join(directory, 'plugin-set.json'), join(directory, 'current-world.json')].map(file =>
      readFileSync(file),
    )
  return {
    root,
    pack,
    core,
    launcher,
    request,
    instanceId,
    packageId,
    v1,
    version,
    directory,
    database,
    index,
    revisions,
    store,
    page,
    play: () => save('看一看这里。'),
    save,
    load,
    bytes,
    addCabinet,
    removeOld: () => write(entities, base),
  }
}

it('archives a loaded source and commits exactly one additive revision after a read-only preview', async () => {
  const f = await setup()
  expect(f.store.has(f.v1)).toBe(true)
  const { node } = await f.play()
  expect(node.packHash).toBe(f.v1)
  f.addCabinet()
  const before = f.bytes()
  const preview = await f.request('instance-upgrade', { dryRun: true })
  expect(preview).toMatchObject({ kind: 'additive', compatible: true, fromPackHash: f.v1, issues: [] })
  expect(f.bytes()).toEqual(before)
  expect(f.store.list().map(entry => entry.packHash)).toEqual([f.v1])
  await f.load()
  const v2 = f.core.snapshot().packs[0]!.hash
  expect(f.store.has(v2)).toBe(true)
  expect(await f.request('instance-upgrade', { dryRun: true })).toEqual(preview)
  await f.request('instance-upgrade')
  expect(f.core.snapshot().instances[0]).toMatchObject({
    packHash: v2,
    packageVersion: '2.1.0',
    storylines: [{ packHash: v2 }],
  })
  const active = readStoredBranchIdentity(f.database)
  expect(active).toMatchObject({ activePackHash: v2, revisionCount: 2, address: { worldId: node.worldId } })
  const store = new WorldStore(f.database)
  try {
    const upgrades = store.readEvents(active.address).filter(row => row.eventType === 'pack.upgraded')
    expect(upgrades).toMatchObject([
      { eventVersion: 1, data: { fromPackHash: f.v1, toPackHash: v2, upgradeKind: 'additive' } },
    ])
    expect(preview).toMatchObject({
      toPackHash: v2,
      revisionId: store.manifestRevisions(active.address).at(-1)!.revisionId,
    })
    store.verifyBranchIntegrity(active.address)
  } finally {
    store.close()
  }
  const after = f.bytes()
  await f.request('instance-upgrade')
  expect(f.bytes()).toEqual(after)
})

it('rejects removing an existing entity without publishing the new index or changing the save', async () => {
  const f = await setup()
  await f.play()
  f.removeOld()
  const before = f.bytes()
  expect(await f.request('instance-upgrade', { dryRun: true })).toMatchObject({
    compatible: false,
    issues: [expect.objectContaining({ path: expect.stringContaining('old') })],
  })
  await expect(f.request('instance-upgrade')).rejects.toThrow(/不兼容.*old/)
  await expect(f.request('start', { allowUpgrade: true })).rejects.toThrow(/不兼容/)
  expect(f.bytes()).toEqual(before)
  expect(f.store.list()).toHaveLength(1)
})

it('forks the immutable v1 node after upgrade and restores mixed heads and standalone shares only with their revisions', async () => {
  const f = await setup()
  const { node } = await f.play()
  f.addCabinet()
  await f.request('instance-upgrade')
  const v2 = f.core.snapshot().packs[0]!.hash
  const upgraded = await f.save('看看新多出来的柜子。')
  expect(upgraded.node.tick).toBeGreaterThan(node.tick + 1)
  expect(upgraded.node.packHash).toBe(v2)
  expect(upgraded.items).toContain('cabinet')
  await f.request('story-fork', { nodeId: node.id, name: '旧规则' })
  const instance = f.core.snapshot().instances[0]!
  const lineId = instance.currentStorylineId
  expect(instance.storylines).toMatchObject([
    { id: 'main', packHash: v2 },
    { id: lineId, packHash: f.v1 },
  ])
  const fork = join(f.directory, 'storylines', lineId)
  const old = f.store.resolvePackDirectory(f.v1)!
  expect(await preflightSave(old, fork)).toMatchObject({ kind: 'resume', activePackHash: f.v1 })
  await expect(preflightSave(f.pack, fork)).rejects.toThrow('不一致')
  const child = await f.save('我想拿起信封。', old, fork, node.id)
  expect(child.node.tick).toBeGreaterThan(node.tick)
  expect(child.items).toContain('old')
  expect(child.items).not.toContain('cabinet')
  expect(readSnapshotRevision(fork).manifest.entityTemplates ?? []).toEqual([])
  expect(child.node).toMatchObject({ packHash: f.v1, parentNodeId: node.id })
  const reopened = await f.launcher('source')
  await reopened.handle({ operation: 'start', instanceId: f.instanceId })
  expect(reopened.snapshot().core.state).toBe('running')
  await reopened.stop()
  expect(readSnapshotRevision(fork).activePackHash).toBe(f.v1)
  const tree = join(f.root, 'tree.perspectra-backup')
  const share = join(f.root, 'node.perspectra-story')
  await f.request('tree-backup', { path: tree })
  await f.request('story-export', { nodeId: node.id, path: share })
  const receiver = await f.launcher('receiver')
  await f.load(receiver)
  const restore = () => receiver.handle({ operation: 'tree-restore', packageId: f.packageId, path: tree, name: '整树' })
  const importStory = () =>
    receiver.handle({ operation: 'story-import', packageId: f.packageId, path: share, name: '单点' })
  await expect(restore()).rejects.toThrow(/游戏包/)
  await expect(importStory()).rejects.toThrow(/游戏包/)
  expect(receiver.snapshot().instances).toHaveLength(0)
  cpSync(f.revisions, join(receiver.root, 'revisions'), { recursive: true })
  await restore()
  await importStory()
  const [restored, imported] = receiver.snapshot().instances
  expect(restored).toMatchObject({ currentStorylineId: lineId, storylines: f.core.snapshot().instances[0]!.storylines })
  expect(restored!.storylines[1]!.currentNodeId).toBe(child.node.id)
  expect(imported).toMatchObject({
    packHash: f.v1,
    packageVersion: f.version,
    storylines: [{ id: 'main', packHash: f.v1 }],
  })
  const restoredRoot = join(receiver.root, 'instances', restored!.id)
  expect(readSnapshotRevision(restoredRoot).activePackHash).toBe(v2)
  expect(readSnapshotRevision(join(restoredRoot, 'storylines', lineId)).activePackHash).toBe(f.v1)
  expect(readSnapshotRevision(join(receiver.root, 'instances', imported!.id)).activePackHash).toBe(f.v1)
}, 60000)

it('pins an inherited legacy fork when its main line upgrades, including before the first fork save', async () => {
  const f = await setup()
  const { node } = await f.play()
  await f.request('story-fork', { nodeId: node.id, name: '旧支线' })
  const legacy = json(f.index)
  const instance = legacy.instances[0]
  for (const line of instance.storylines) delete line.packHash
  instance.currentStorylineId = 'main'
  write(f.index, legacy)
  const reopened = await f.launcher('source')
  f.addCabinet()
  await reopened.handle({ operation: 'instance-upgrade', instanceId: f.instanceId })
  const v2 = reopened.snapshot().packs[0]!.hash
  expect(json(f.index).instances[0].storylines).toMatchObject([{ packHash: v2 }, { packHash: f.v1 }])
  const path = join(f.root, 'legacy.perspectra-backup')
  await reopened.handle({ operation: 'tree-backup', instanceId: f.instanceId, path })
  await reopened.handle({ operation: 'tree-restore', packageId: f.packageId, name: '旧树', path })
  // The upgrade is newer than the last saved main node. Both restored heads still belong to v1.
  expect(reopened.snapshot().instances[1]!.storylines).toMatchObject([{ packHash: f.v1 }, { packHash: f.v1 }])
})

it('passes the requested world ID through the real web entry and upgrades only while idle', async () => {
  const f = await setup()
  const worldId = 'world:launcher:' + randomUUID()
  vi.stubEnv('PERSPECTRA_WORLD_ID', '  ' + worldId + '  ')
  await f.request('start')
  await expect(f.request('instance-upgrade')).rejects.toThrow('请先结束当前游戏')
  await f.core.stop()
  expect(readStoredBranchIdentity(f.database)).toMatchObject({ address: { worldId }, activePackHash: f.v1 })
  f.addCabinet()
  await f.request('start', { allowUpgrade: true })
  await f.core.stop()
  const v2 = f.core.snapshot().packs[0]!.hash
  expect(v2).not.toBe(f.v1)
  expect(readStoredBranchIdentity(f.database)).toMatchObject({
    address: { worldId },
    activePackHash: v2,
    revisionCount: 2,
  })
  expect(f.core.snapshot().instances[0]).toMatchObject({ packHash: v2, storylines: [{ packHash: v2 }] })
}, 60000)

it.runIf(process.platform === 'win32')(
  'requires a new DPAPI grant after a one-byte frontend edit even at the same package version',
  async () => {
    const f = await setup()
    await f.play()
    const inspect = async () => {
      await f.request('frontend-inspect')
      return f.core.snapshot().frontends[f.instanceId]!
    }
    const grant = (expectedDigest: string) => f.request('frontend-grant', { confirmed: true, expectedDigest })
    const first = await inspect()
    await grant(first.digest)
    expect(await inspect()).toMatchObject({ mode: 'trusted' })
    writeFileSync(f.page, '<p>2</p>')
    const world = join(f.pack, 'world.json')
    write(world, { ...json(world), title: '新版前室' })
    await f.load()
    expect(await inspect()).toMatchObject({ digest: first.digest, mode: 'trusted' })
    await f.request('start', { allowUpgrade: true })
    expect(f.core.snapshot().core).toMatchObject({ state: 'running', frontendMode: 'sandbox' })
    await f.core.stop()
    const current = f.core.snapshot().packs[0]!
    expect(current.version).toBe(f.version)
    expect(current.hash).not.toBe(f.v1)
    expect(f.core.snapshot().instances[0]!.packHash).toBe(current.hash)
    expect(readSnapshotRevision(f.directory).activePackHash).toBe(current.hash)
    const changed = await inspect()
    expect(changed.digest).not.toBe(first.digest)
    expect(changed.mode).toBe('sandbox')
    await expect(grant(first.digest)).rejects.toThrow('前端已变化')
    await grant(changed.digest)
    expect(await inspect()).toMatchObject({ mode: 'trusted', digest: changed.digest })
  },
  60000,
)
