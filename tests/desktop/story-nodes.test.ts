import { useDecisionInputs } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { createRuntimeWithCore } from '../support/core-memory-options.ts'
import { type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { currentEntityState, currentLocation } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type { CoreRunner } from '../../packages/memory-core/src/node/worker-client.ts'
import { readStoryNodes, restoreStoryNode, saveStoryNode } from '../../apps/host/src/story-nodes.ts'
import { currentWorldDirectory } from '../../apps/host/src/tail-storage.ts'
import { readStoryExcerpt } from '../../apps/host/src/story-excerpt-export.ts'
import { exportStoryNode } from '../../apps/host/src/story-share.ts'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { knownTime, statusMarketWithoutRoundHook } from '../fixtures/status-market-no-hook.ts'
import { withItemRules } from '../support/item-rules.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFor = useDecisionInputs()
const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = []
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) await new Promise<void>(done => server.close(() => done()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const built = (input: WorldJsonObject): WorldJsonObject => ({
  archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
  index: { scope: input.scope!, units: [], vectors: [] },
})
const empty = { delivery: [], deliveryTrace: { delivered: [], activityCoverage: [] } }
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'story-node-'))
  roots.push(root)
  const pack = join(root, 'pack'),
    data = join(root, 'data')
  cpSync(packFixture('prototype-g1'), pack, { recursive: true })
  mkdirSync(join(pack, 'scripts'), { recursive: true })
  writeFileSync(join(pack, 'scripts/status.js'), withItemRules(statusMarketWithoutRoundHook()))
  const activity = readFileSync(packFixture('ai-girls-awaken-v10', 'scripts/activity.js'), 'utf8').replaceAll(
    'character:gpt',
    'character:companion',
  )
  writeFileSync(join(pack, 'scripts/activity.js'), activity)
  const source = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8'))
  source.assetFiles = ['scripts/status.js', 'scripts/activity.js']
  delete source.scripts
  writeFileSync(join(pack, 'worldpack.source.json'), JSON.stringify(source))
  const requests: WorldJsonObject[] = []
  let follow = false,
    followed = false,
    gate: Promise<void> | undefined
  const server = createChatServer((request, response) => {
    // Endpoint capability probes have no chat body; this fixture implements only POST completion.
    if (request.method !== 'POST') {
      response.writeHead(404)
      response.end()
      return
    }
    let body = ''
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', () => {
      void (async () => {
        const input = inputFor({ body: JSON.parse(body) })
        requests.push(input)
        if (gate) await gate
        let answer: unknown = { decision: 'abstain' }
        if (
          follow &&
          !followed &&
          (input.context.character as WorldJsonObject).characterId === 'character:companion' &&
          !input.continuation
        ) {
          followed = true
          answer = { decision: 'perform', actionType: 'move', parameters: { locationId: 'location:back-room' } }
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
      })()
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port,
    builds: WorldJsonObject[] = []
  const run: CoreRunner = async input => {
    if (input.operation === 'build') {
      builds.push(input)
      return built(input)
    }
    return empty
  }
  const options = {
    packPath: pack,
    models: fakeModels('http://127.0.0.1:' + port + '/v1/chat/completions', 'openai', 'fixture'),
    memoryCore: true,
    memoryCoreRun: run,
    memoryCoreBuildRun: run,
  }
  const create = async (directory = data, extra: Partial<typeof options> & { storyParentNodeId?: string } = {}) => {
    const runtime = await createRuntimeWithCore({ ...options, ...extra, dataDirectory: directory })
    runtimes.push(runtime)
    return runtime
  }
  const runtime = await create()
  const events = (directory = data) => {
    const store = new WorldStore(join(directory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return {
    root,
    pack,
    data,
    builds,
    requests,
    run,
    options,
    create,
    runtime,
    events,
    setFollow: () => {
      follow = true
    },
    setGate: (value: Promise<void> | undefined) => {
      gate = value
    },
  }
}
const activityRequest = (state: { activity?: WorldJsonObject }, operation: string) => ({
  activityId: state.activity?.id as string | null,
  revision: Number(state.activity?.revision),
  operation,
  parameters: {},
  requestId: randomUUID(),
})

it('restores one complete instant: location, custody, active game, status and role-authorized memory; keeps the original future', async () => {
  const f = await fixture()
  await f.runtime.submit('/status set-time {"value":5}')
  await f.runtime.submit('/status take@entity:brass-key {}')
  f.setFollow()
  await f.runtime.submit('跟我去后室吧。')
  await f.runtime.submit('/act move {"locationId":"location:back-room"}')
  await f.runtime.submit('/act speak {"text":"后室暗号：青松七号。"}')
  const active = await f.runtime.activityAction(activityRequest(await f.runtime.state(), 'start'))
  expect(active.activity?.id).not.toBeNull()
  const node = await f.runtime.saveNode('另一个未来的起点')
  const nodeEvents = f.events()
  await f.runtime.activityAction(activityRequest(await f.runtime.state(), 'quit'))
  await f.runtime.submit('/status drop@entity:brass-key {}')
  await f.runtime.submit('/act move {"locationId":"location:front-room"}')
  await f.runtime.submit('/status set-time {"value":9}')
  await f.runtime.submit('/act speak {"text":"未来秘密：红杉九号。"}')
  const future = JSON.stringify(f.events())
  await f.runtime.close()
  const target = join(f.root, 'child')
  restoreStoryNode(f.data, node.id, target, node.packHash)
  expect(existsSync(join(target, 'memory-core'))).toBe(false)
  const child = await f.create(target)
  expect(f.events(target)).toEqual(nodeEvents)
  expect(currentLocation(f.events(target), 'character:player')).toBe('location:back-room')
  expect(currentEntityState(f.events(target), 'entity:brass-key')?.holderId).toBe('character:player')
  expect((await child.state()).activity).toEqual(active.activity)
  expect(knownTime(await child.state())).toBe(5)
  expect(existsSync(join(target, 'rebuild-memory.json'))).toBe(false)
  expect(f.builds).toHaveLength(0)
  await child.activityAction(activityRequest(await child.state(), 'quit'))
  await child.submit('/act speak {"text":"新故事线继续。"}')
  expect(JSON.stringify(f.events())).toBe(future)
  await child.close()
  const before = f.builds.length
  const resumed = await f.create(target)
  expect(f.builds).toHaveLength(before)
  expect((await resumed.state()).transcript.some(t => t.text === '新故事线继续。')).toBe(true)
}, 90_000) // Multiple world snapshots and restarts on hosted Windows SQLite.

it('refuses to save while a role call is active and leaves no selectable partial node', async () => {
  const f = await fixture()
  let release!: () => void
  f.setGate(
    new Promise<void>(done => {
      release = done
    }),
  )
  const work = f.runtime.submit('/act speak {"text":"正在等待角色。"}')
  try {
    await expect(f.runtime.saveNode('不完整节点')).rejects.toThrow('等待当前行动')
    expect(readStoryNodes(f.data)).toEqual([])
  } finally {
    release()
    await work
    f.setGate(undefined)
  }
  await expect(f.runtime.saveNode('完整节点')).resolves.toMatchObject({ title: '完整节点' })
}, 15_000)

it('preserves installed node archives and raw tail without rebuilding or copying future memory', async () => {
  const f = await fixture()
  await f.runtime.submit('/act speak {"text":"节点前的真实约定。"}')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  await f.runtime.submit('/act speak {"text":"整理后的近期原文。"}')
  const node = await f.runtime.saveNode('已有记忆的节点')
  const saved = JSON.parse(readFileSync(join(f.data, 'story-nodes', node.id, 'core-memory.json'), 'utf8'))
  expect(Object.keys(saved)).toHaveLength(2)
  for (const cached of Object.values(saved) as WorldJsonObject[])
    expect(Number(((cached.archive as WorldJsonObject).scope as WorldJsonObject).asOfWorldSeq)).toBeLessThan(
      node.headSeq,
    )
  await f.runtime.submit('/act speak {"text":"后来的未来不应进入旧节点。"}')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  await f.runtime.close()
  const before = f.builds.length,
    target = join(f.root, 'archived-child')
  restoreStoryNode(f.data, node.id, target, node.packHash)
  const child = await f.create(target)
  expect(f.builds).toHaveLength(before)
  for (const [actor, cached] of Object.entries(saved))
    expect(
      JSON.parse(readFileSync(join(target, 'memory-core', Buffer.from(actor).toString('base64url') + '.json'), 'utf8')),
    ).toEqual(cached)
  await child.submit('/act speak {"text":"检查原始历史尾部。"}')
  const wire = f.requests.at(-1)!
  expect(JSON.stringify(wire)).toContain('整理后的近期原文')
  expect(JSON.stringify(wire)).not.toContain('后来的未来')
  await child.close()
}, 60_000) // Archive installation plus a restored interaction and shutdown.

it('repeated nodes and forks below threshold never call memory Build, including old nodes without snapshots', async () => {
  const f = await fixture()
  for (let i = 0; i < 3; i++) {
    const node = await f.runtime.saveNode('频繁保存 ' + i),
      target = join(f.root, 'frequent-' + i)
    if (i === 0) {
      const path = join(f.data, 'story-nodes', node.id)
      unlinkSync(join(path, 'core-memory.json'))
      node.files = node.files.filter(name => name !== 'core-memory.json')
      writeFileSync(join(path, 'node.json'), JSON.stringify(node))
    }
    restoreStoryNode(f.data, node.id, target, node.packHash)
    const child = await f.create(target)
    await child.close()
  }
  expect(f.builds).toHaveLength(0)
})

it('rejects future or foreign node memory before opening a fork and retains the restore marker', async () => {
  const f = await fixture()
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const node = await f.runtime.saveNode('验证边界')
  await f.runtime.close()
  const original = JSON.stringify(f.events())
  for (const kind of ['future', 'foreign', 'source']) {
    const target = join(f.root, 'bad-' + kind)
    restoreStoryNode(f.data, node.id, target, node.packHash)
    const path = join(target, 'core-memory.json'),
      saved = JSON.parse(readFileSync(path, 'utf8'))
    const cached = saved['character:companion']
    if (kind === 'future') cached.archive.scope.asOfWorldSeq = node.headSeq + 1
    else if (kind === 'foreign') cached.archive.scope.characterId = 'character:friend'
    else cached.archive.sources[0].text = '来自另一条世界线的内容'
    writeFileSync(path, JSON.stringify(saved))
    await expect(f.create(target)).rejects.toMatchObject({
      name: 'PluginFault',
      pluginId: 'official-memory-core',
      operation: 'restoreArchives',
      invalidResult: false,
    })
    expect(existsSync(join(target, 'rebuild-memory.json'))).toBe(true)
    expect(JSON.stringify(f.events())).toBe(original)
  }
}, 15_000)

it('saves, reopens and transfers a Launcher fork whose SQLite paths exceed MAX_PATH', async () => {
  const f = await fixture()
  const pad = Math.max(12, 163 - f.root.length)
  const root = join(f.root, '故事 100%#'.padEnd(pad, 's'))
  const exports = join(f.root, '保存'.padEnd(pad, 'e'))
  mkdirSync(exports)
  const core = new LauncherCore(resolve('.'), root)
  await core.initialize()
  try {
    await core.handle({ operation: 'load', path: f.pack })
    const packageId = core.snapshot().packs[0]!.id
    await core.handle({ operation: 'create', packageId, name: '同行' })
    const instanceId = core.snapshot().instances[0]!.id
    const directory = join(root, 'instances', instanceId)
    const main = await f.create(directory)
    const origin = await main.saveNode('共同起点')
    await main.close()
    await core.handle({ operation: 'story-fork', instanceId, nodeId: origin.id, name: '后续' })
    const lineId = core.snapshot().instances[0]!.currentStorylineId
    const fork = join(directory, 'storylines', lineId)
    expect(join(fork, 'world.sqlite').length).toBeGreaterThan(260)
    const child = await f.create(fork, { storyParentNodeId: origin.id })
    const first = await child.saveNode('选择')
    expect(first.parentNodeId).toBe(origin.id)
    await child.submit('一起回去吧。')
    const current = join(currentWorldDirectory(fork), 'world.sqlite')
    expect(existsSync(current + '-wal')).toBe(true)
    expect(readStoryExcerpt(root, instanceId, { nodeId: first.id }).materials.map(row => row.text)).toContain(
      '一起回去吧。',
    )
    const next = await child.saveNode('回去')
    await child.close()
    expect(next.parentNodeId).toBe(first.id)
    expect(next.headSeq).toBeGreaterThan(first.headSeq)
    const saved = join(fork, 'story-nodes', first.id)
    const before = readdirSync(saved).sort()
    expect(existsSync(current + '-wal')).toBe(false)
    expect(existsSync(current + '-shm')).toBe(false)
    const excerpt = readStoryExcerpt(root, instanceId, { nodeId: first.id })
    expect(excerpt.range).toMatchObject({ lineId, afterSeq: first.headSeq, headSeq: next.headSeq })
    expect(readdirSync(saved).sort()).toEqual(before)
    expect(existsSync(current + '-wal')).toBe(false)
    expect(existsSync(current + '-shm')).toBe(false)
    writeFileSync(current + '-wal', '', { flag: 'wx' })
    try {
      expect(() => readStoryExcerpt(root, instanceId)).toThrow('正在切换日志')
    } finally {
      unlinkSync(current + '-wal')
    }

    const single = join(exports, '选择.perspectra-story')
    await core.handle({ operation: 'story-export', instanceId, nodeId: first.id, path: single })
    expect(readFileSync(single).length).toBeGreaterThan(0)
    const path = join(exports, '同行.perspectra-backup')
    await core.handle({ operation: 'tree-backup', instanceId, path })
    await core.handle({ operation: 'tree-restore', packageId, path, name: '重新打开' })
    const restored = core.snapshot().instances.at(-1)!
    expect(restored.id).not.toBe(instanceId)
    expect(restored.currentStorylineId).toBe(lineId)
    const runtime = await f.create(join(root, 'instances', restored.id, 'storylines', lineId), {
      storyParentNodeId: origin.id,
    })
    expect((await runtime.state()).transcript.some(line => line.text.includes('一起回去吧。'))).toBe(true)
    expect((await runtime.saveNode('继续')).parentNodeId).toBe(next.id)
    await runtime.close()
  } finally {
    await core.close()
  }
}, 30000)

it('persists real line selection and restricts forks to reachable saved nodes; Launcher returns no private snapshot data', async () => {
  const f = await fixture(),
    root = join(f.root, 'launcher'),
    core = new LauncherCore(resolve('.'), root)
  await core.initialize()
  await core.handle({ operation: 'load', path: f.pack })
  const pack = core.snapshot().packs[0]!
  await core.handle({ operation: 'create', packageId: pack.id, name: '我的实例' })
  const instance = core.snapshot().instances[0]!,
    directory = join(root, 'instances', instance.id)
  const main = await f.create(directory),
    node = await main.saveNode('主线节点')
  await main.close()
  await core.handle({ operation: 'story-fork', instanceId: instance.id, nodeId: node.id, name: '不同选择' })
  const lineId = core.snapshot().instances[0]!.currentStorylineId
  expect(lineId).not.toBe('main')
  const restored = new LauncherCore(resolve('.'), root)
  await restored.initialize()
  expect(restored.snapshot().instances[0]!.currentStorylineId).toBe(lineId)
  const child = await f.create(join(directory, 'storylines', lineId))
  const childNode = await child.saveNode('分叉后节点')
  await child.close()
  await restored.handle({ operation: 'story-select', instanceId: instance.id, storylineId: 'main' })
  await expect(
    restored.handle({ operation: 'story-fork', instanceId: instance.id, nodeId: childNode.id, name: '越界' }),
  ).rejects.toThrow('历史节点')
  const publicText = JSON.stringify(restored.snapshot())
  expect(publicText).not.toContain('sourceHash')
  expect(publicText).not.toContain('archive')
  expect(publicText).not.toContain('青松七号')
  await expect(
    restored.handle({ operation: 'story-fork', instanceId: instance.id, nodeId: '../outside', name: '越界' }),
  ).rejects.toThrow('不存在')
  expect(restored.snapshot().instances[0]!.storylines).toHaveLength(2)
}, 20_000)

it('publishes no partial node on save failure and refuses a node whose recorded file is missing', async () => {
  const f = await fixture(),
    node = await f.runtime.saveNode('完整记录')
  const before = JSON.stringify(f.events())
  await expect(saveStoryNode(f.data, f.runtime.address, node.packHash, '失败节点', 1n)).rejects.toThrow()
  expect(readStoryNodes(f.data).map(n => n.id)).toEqual([node.id])
  expect(JSON.stringify(f.events())).toBe(before)
  unlinkSync(join(f.data, 'story-nodes', node.id, 'memory-aliases.json'))
  expect(() => restoreStoryNode(f.data, node.id, join(f.root, 'broken'), node.packHash)).toThrow('文件缺失')
  expect(JSON.stringify(f.events())).toBe(before)
})

it('shares one historical node across independent launchers, preserves installed memories and excludes future and caches', async () => {
  const f = await fixture()
  await f.runtime.submit('/status set-time {"value":5}')
  await f.runtime.submit('/status take@entity:brass-key {}')
  f.setFollow()
  await f.runtime.submit('跟我去后室吧。')
  await f.runtime.submit('/act move {"locationId":"location:back-room"}')
  await f.runtime.submit('/act speak {"text":"只有后室的人知道：分享暗号青松七号。"}')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const active = await f.runtime.activityAction(activityRequest(await f.runtime.state(), 'start'))
  const node = await f.runtime.saveNode('朋友的起点'),
    saved = f.events()
  const memories = JSON.parse(readFileSync(join(f.data, 'story-nodes', node.id, 'core-memory.json'), 'utf8'))
  expect(Object.keys(memories)).toHaveLength(2)
  expect(JSON.stringify(memories['character:friend'])).not.toContain('分享暗号青松七号')
  expect(JSON.stringify(memories['character:companion'])).toContain('分享暗号青松七号')
  await f.runtime.activityAction(activityRequest(await f.runtime.state(), 'quit'))
  await f.runtime.submit('/status set-time {"value":9}')
  await f.runtime.submit('/act speak {"text":"后来秘密红杉九号。"}')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  await f.runtime.close()
  const original = JSON.stringify(f.events())
  // These files must not travel with the snapshot, even when present in its directory.
  writeFileSync(join(f.data, 'story-nodes', node.id, 'context.sqlite'), 'REQUEST-SECRET')
  writeFileSync(join(f.data, 'story-nodes', node.id, 'memory.sqlite'), 'DERIVED-CACHE-SECRET')
  const sender = new LauncherCore(resolve('.'), join(f.root, 'sender'))
  await sender.initialize()
  await sender.handle({ operation: 'load', path: f.pack })
  const packageId = sender.snapshot().packs[0]!.id
  await sender.handle({ operation: 'create', packageId, name: '发送者' })
  const senderId = sender.snapshot().instances[0]!.id
  cpSync(f.data, join(f.root, 'sender', 'instances', senderId), { recursive: true })
  const archive = join(f.root, '朋友的故事.perspectra-story')
  const senderConnection = '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10'
  await sender.handle({
    operation: 'connection-save',
    connection: {
      id: senderConnection,
      name: 'fixture',
      protocol: 'openai',
      endpoint: f.options.models.default.decision.endpoint,
    },
  })
  await sender.handle({
    operation: 'configure',
    instanceId: senderId,
    models: { decision: { connectionId: senderConnection, model: 'fixture' } },
  })
  try {
    await sender.handle({ operation: 'start', instanceId: senderId })
    await sender.handle({ operation: 'story-export', instanceId: senderId, nodeId: node.id, path: archive })
    expect(sender.snapshot().core.state).toBe('running')
  } finally {
    await sender.stop()
  }
  const content = JSON.parse(readFileSync(archive, 'utf8'))
  expect(Object.keys(content.files).sort()).toEqual([
    'core-memory.json',
    'memory-aliases.json',
    'plugin-set.json',
    'session.sqlite',
    'world.sqlite',
  ])
  expect(JSON.parse(Buffer.from(content.files['core-memory.json'], 'base64').toString('utf8'))).toEqual(memories)
  expect(content.node.parentNodeId).toBeNull()
  const decoded = Object.values(content.files)
    .map(bytes => Buffer.from(bytes as string, 'base64').toString('utf8'))
    .join('')
  expect(decoded).not.toContain('REQUEST-SECRET')
  expect(decoded).not.toContain('DERIVED-CACHE-SECRET')
  expect(decoded).not.toContain('后来秘密红杉九号')
  const receiverRoot = join(f.root, 'receiver'),
    receiver = new LauncherCore(resolve('.'), receiverRoot)
  await receiver.initialize()
  await receiver.handle({ operation: 'load', path: f.pack })
  const receiverConnection = '7a2d3b5f-2e1c-4d4a-8b62-1e7d2c8f3a21'
  await receiver.handle({
    operation: 'connection-save',
    connection: {
      id: receiverConnection,
      name: 'own',
      protocol: 'openai',
      endpoint: 'http://127.0.0.1:8046/v1/chat/completions',
    },
  })
  await receiver.handle({ operation: 'create', packageId, name: '自己的实例' })
  await receiver.handle({
    operation: 'configure',
    instanceId: receiver.snapshot().instances[0]!.id,
    models: { decision: { connectionId: receiverConnection, model: 'receiver-own-model' } },
  })
  await receiver.handle({ operation: 'story-import', packageId, path: archive, name: '我的续篇' })
  const imported = receiver.snapshot().instances.at(-1)!,
    directory = join(receiverRoot, 'instances', imported.id)
  expect(imported.id).not.toBe(senderId)
  expect(imported.nodes).toHaveLength(1)
  expect(imported.nodes[0]!.id).not.toBe(node.id)
  expect(imported.nodes[0]!.parentNodeId).toBeNull()
  expect(imported.models?.decision.model).toBe('receiver-own-model')
  expect(existsSync(join(directory, 'context.sqlite'))).toBe(false)
  expect(existsSync(join(directory, 'memory.sqlite'))).toBe(false)
  expect(existsSync(join(directory, 'memory-core'))).toBe(false)
  f.builds.length = 0
  const child = await f.create(directory)
  for (const [actor, cached] of Object.entries(memories))
    expect(
      JSON.parse(
        readFileSync(join(directory, 'memory-core', Buffer.from(actor).toString('base64url') + '.json'), 'utf8'),
      ),
    ).toEqual(cached)
  expect(f.events(directory)).toEqual(saved)
  expect(currentLocation(f.events(directory), 'character:player')).toBe('location:back-room')
  expect(currentEntityState(f.events(directory), 'entity:brass-key')?.holderId).toBe('character:player')
  expect((await child.state()).activity).toEqual(active.activity)
  expect(knownTime(await child.state())).toBe(5)
  expect(f.builds).toHaveLength(0)
  await child.activityAction(activityRequest(await child.state(), 'quit'))
  await child.submit('/act speak {"text":"接收者继续自己的故事。"}')
  await child.saveNode('导入后保存')
  await child.close()
  expect(JSON.stringify(f.events())).toBe(original)
  const reloaded = new LauncherCore(resolve('.'), receiverRoot)
  await reloaded.initialize()
  expect(reloaded.snapshot().instances.find(i => i.id === imported.id)!.nodes).toHaveLength(2)
  await receiver.handle({ operation: 'story-import', packageId, path: archive, name: '再次导入' })
  expect(receiver.snapshot().instances).toHaveLength(3)
  expect(receiver.snapshot().instances[2]!.id).not.toBe(imported.id)
}, 90_000) // Independent launchers export/import a snapshot and continue its world.

it('rejects malformed, unsafe, mismatched and inconsistent shares without publishing or changing an existing instance', async () => {
  const f = await fixture()
  await f.runtime.submit('/act speak {"text":"节点前的会话事实。"}')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const node = await f.runtime.saveNode('校验节点')
  await f.runtime.close()
  const file = join(f.root, '校验.perspectra-story')
  await exportStoryNode(f.data, node.id, file, f.pack)
  const valid = JSON.parse(readFileSync(file, 'utf8')),
    root = join(f.root, 'receiver'),
    core = new LauncherCore(resolve('.'), root)
  await core.initialize()
  await core.handle({ operation: 'load', path: f.pack })
  const packageId = core.snapshot().packs[0]!.id
  await core.handle({ operation: 'create', packageId, name: '已有实例' })
  const index = readFileSync(join(root, 'launcher.json'), 'utf8'),
    events = JSON.stringify(f.events())
  const editMemory = (
    value: typeof valid,
    mutate: (cached: {
      archive: { scope: Record<string, unknown>; sources: Record<string, unknown>[] }
      index: { scope: Record<string, unknown> }
    }) => void,
  ) => {
    const archives = JSON.parse(Buffer.from(value.files['core-memory.json'], 'base64').toString('utf8'))
    mutate(archives['character:companion'])
    value.files['core-memory.json'] = Buffer.from(JSON.stringify(archives)).toString('base64')
  }
  const counterVariants = ['reset', 'missing', 'ahead'].map((mode): [string, (value: typeof valid) => void] => [
    '分配序号-' + mode,
    value => {
      const path = join(f.root, 'counter-' + mode + '.sqlite')
      writeFileSync(path, Buffer.from(value.files['world.sqlite'], 'base64'))
      const db = new DatabaseSync(path)
      try {
        const changed = db
          .prepare(
            mode === 'missing'
              ? 'DELETE FROM outbox_session_counters'
              : mode === 'ahead'
                ? 'UPDATE outbox_session_counters SET next_delivery_seq=next_delivery_seq+1'
                : 'UPDATE outbox_session_counters SET next_delivery_seq=1',
          )
          .run()
        expect(Number(changed.changes)).toBeGreaterThan(0)
      } finally {
        db.close()
      }
      value.files['world.sqlite'] = readFileSync(path).toString('base64')
    },
  ])
  const variants: [string, (value: typeof valid) => void][] = [
    ...counterVariants,
    [
      '路径越界',
      value => {
        value.node.files.push('../escape.txt')
        value.files['../escape.txt'] = 'eA=='
      },
    ],
    [
      '缺少会话',
      value => {
        value.node.files = value.node.files.filter((name: string) => name !== 'session.sqlite')
        delete value.files['session.sqlite']
      },
    ],
    [
      '时刻不符',
      value => {
        value.node.headSeq++
      },
    ],
    [
      '数据库损坏',
      value => {
        value.files['world.sqlite'] = Buffer.from('broken database').toString('base64')
      },
    ],
    [
      '会话游标损坏',
      value => {
        const path = join(f.root, 'edited-session.sqlite')
        writeFileSync(path, Buffer.from(value.files['session.sqlite'], 'base64'))
        const db = new DatabaseSync(path)
        try {
          db.prepare('UPDATE session_delivery_cursor SET last_delivery_seq=last_delivery_seq+1').run()
        } finally {
          db.close()
        }
        value.files['session.sqlite'] = readFileSync(path).toString('base64')
      },
    ],
    [
      '包内容不同',
      value => {
        value.node.packHash = 'sha256:different'
      },
    ],
    [
      '无效编码',
      value => {
        value.files['world.sqlite'] = 'not base64!'
      },
    ],
    [
      '身份越权',
      value => {
        const aliases = JSON.parse(Buffer.from(value.files['memory-aliases.json'], 'base64').toString('utf8'))
        aliases['character:companion'] = [
          {
            scope: { characterId: 'character:friend', worldAddress: f.runtime.address, asOfWorldSeq: node.headSeq },
            worldSeq: node.headSeq,
          },
        ]
        value.files['memory-aliases.json'] = Buffer.from(JSON.stringify(aliases)).toString('base64')
      },
    ],
    [
      '未来记忆',
      value =>
        editMemory(value, cached => {
          cached.archive.scope.asOfWorldSeq = node.headSeq + 1
          cached.index.scope.asOfWorldSeq = node.headSeq + 1
        }),
    ],
    [
      '其他角色记忆',
      value =>
        editMemory(value, cached => {
          cached.archive.scope.characterId = 'character:friend'
          cached.index.scope.characterId = 'character:friend'
        }),
    ],
    [
      '记忆来源污染',
      value =>
        editMemory(value, cached => {
          cached.archive.sources[0]!.text = '另一条故事线的私密经历'
        }),
    ],
    [
      '记忆文件损坏',
      value => {
        value.files['core-memory.json'] = Buffer.from('{').toString('base64')
      },
    ],
  ]
  for (const [label, mutate] of variants) {
    const edited = structuredClone(valid)
    mutate(edited)
    writeFileSync(file, JSON.stringify(edited))
    await expect(core.handle({ operation: 'story-import', packageId, path: file, name: label })).rejects.toThrow()
    expect(readFileSync(join(root, 'launcher.json'), 'utf8')).toBe(index)
    expect(core.snapshot().instances).toHaveLength(1)
  }
  writeFileSync(file, '{"kind":')
  await expect(core.handle({ operation: 'story-import', packageId, path: file, name: '截断' })).rejects.toThrow(
    '不完整',
  )
  truncateSync(file, 130 * 1024 * 1024)
  await expect(core.handle({ operation: 'story-import', packageId, path: file, name: '过大' })).rejects.toThrow(
    '大小限制',
  )
  expect(readFileSync(join(root, 'launcher.json'), 'utf8')).toBe(index)
  expect(existsSync(join(root, 'instances', 'escape.txt'))).toBe(false)
  expect(JSON.stringify(f.events())).toBe(events)
}, 20_000)
