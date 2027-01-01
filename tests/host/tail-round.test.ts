import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { coreAdapter } from '../support/core-adapter.ts'
import { createRuntimeWithCore } from '../support/core-memory-options.ts'
import { spawn } from 'node:child_process'
import type { Server } from 'node:http'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  linkSync,
} from 'node:fs'
import { setImmediate as idle } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { PlayerIntentCallStore } from '@perspectra/core/agents'
import { currentEntityState } from '@perspectra/core/kernel'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type { CoreRunner } from '../../packages/memory-core/src/node/worker-client.ts'
import { knownTime, statusMarketWithoutRoundHook } from '../fixtures/status-market-no-hook.ts'
import { readTailSelection, restoreTail, snapshotTail, TailSnapshotCache } from '../../apps/host/src/tail-storage.ts'
import { readStoryNodes, restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { frontendActionRequest, playerViewPatch } from '../../packages/frontend/src/player-view.ts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { itemDecision, withItemRules } from '../support/item-rules.ts'
import { Context } from '@deepseek-ai/cordis'
import { PlayerFeed, type PlayerFeedEvent, type PlayerFeedLine } from '../../apps/host/src/host-plugins.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = []
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const object = (value: unknown) => value as WorldJsonObject
const built = (input: WorldJsonObject): WorldJsonObject => ({
  archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
  index: { scope: input.scope!, units: [], vectors: [] },
})
const empty = { delivery: [], deliveryTrace: { delivered: [], activityCoverage: [] } }
async function fixture(core = false, build?: CoreRunner, playerFeed?: PlayerFeed) {
  const root = mkdtempSync(join(tmpdir(), 'tail-round-'))
  roots.push(root)
  const pack = join(root, 'pack'),
    data = join(root, 'data')
  cpSync(packFixture('prototype-g1'), pack, { recursive: true })
  mkdirSync(join(pack, 'scripts'), { recursive: true })
  writeFileSync(join(pack, 'scripts/status.js'), withItemRules(statusMarketWithoutRoundHook()))
  writeFileSync(
    join(pack, 'scripts/activity.js'),
    readFileSync(packFixture('ai-girls-awaken-v10', 'scripts/activity.js'), 'utf8').replaceAll(
      'character:gpt',
      'character:companion',
    ),
  )
  const source = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8'))
  source.assetFiles = ['scripts/status.js', 'scripts/activity.js']
  delete source.scripts
  writeFileSync(join(pack, 'worldpack.source.json'), JSON.stringify(source))
  let decide: (input: WorldJsonObject) => unknown | Promise<unknown> = () => ({ decision: 'abstain' })
  const requests: WorldJsonObject[] = [],
    memoryRequests: WorldJsonObject[] = []
  let childReply: WorldJsonObject | undefined
  const server = createChatServer((request, response) => {
    let body = ''
    request.setEncoding('utf8').on('data', chunk => {
      body += chunk
    })
    request.on('end', () => {
      void (async () => {
        try {
          let output: unknown = childReply
          if (!childReply) {
            const input = inputFromWire(JSON.parse(body)) as WorldJsonObject
            requests.push(input)
            output = await decide(input)
          }
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(
            JSON.stringify(
              core
                ? { choices: [{ message: { content: JSON.stringify(output) } }] }
                : { message: { content: JSON.stringify(output) } },
            ),
          )
        } catch {
          response.writeHead(503)
          response.end('fixture unavailable')
        }
      })()
    })
  })
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const run: CoreRunner = async (input, signal) => {
    memoryRequests.push(input)
    return input.operation === 'build' ? (build ? build(input, signal) : built(input)) : empty
  }
  const options = {
    dataDirectory: data,
    packPath: pack,
    models: fakeModels('http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1/chat/completions'),
    timeoutMs: 5000,
    ...(core ? { memoryCore: true, memoryCoreRun: run, memoryCoreBuildRun: run } : {}),
    ...(playerFeed ? { playerFeed } : {}),
  }
  const create = async () => {
    const runtime = await createRuntimeWithCore(options)
    runtimes.push(runtime)
    return runtime
  }
  const runtime = await create()
  const events = (directory = runtime.dataDirectory) => {
    const store = new WorldStore(join(directory, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return {
    root,
    data,
    pack,
    options,
    runtime,
    create,
    events,
    requests,
    memoryRequests,
    setChildReply: (value: WorldJsonObject) => {
      childReply = value
    },
    setDecision: (fn: typeof decide) => {
      decide = fn
    },
  }
}
const take = () => itemDecision('take', 'entity:brass-key')
const actor = (input: WorldJsonObject) => String(object(object(input.context).character).characterId)
const tail = async (runtime: WorldHostRuntime) => (await runtime.state()).tailRound!.id!
const regenerate = async (runtime: WorldHostRuntime) => runtime.regenerate(await tail(runtime), randomUUID())

it('keeps just the current managed base across turns and restarts without touching nodes or candidate worlds', async () => {
  const f = await fixture()
  const bases = join(f.data, '.tail', 'bases')
  const plugin = 'plugins/example/saved.txt'
  mkdirSync(join(f.data, 'plugins/example'), { recursive: true })
  writeFileSync(join(f.data, plugin), '插件原文')
  await f.runtime.submit('起点甲。')
  const node = await f.runtime.saveNode('保留这个节点')
  const events = f.events()
  await f.runtime.submit('起点乙。')
  expect(readdirSync(bases)).toHaveLength(2)
  await idle()
  expect(readdirSync(bases)).toEqual([readTailSelection(f.data)!.tail!.base])
  await f.runtime.close()
  const opened = await f.create()
  await opened.submit('重开后继续。')
  await idle()
  const third = readTailSelection(f.data)!.tail!
  expect(readdirSync(bases)).toEqual([third.base])
  await regenerate(opened)
  const candidate = opened.dataDirectory
  expect(readFileSync(join(candidate, plugin), 'utf8')).toBe('插件原文')
  expect(readTailSelection(f.data)!.tail!.base).toBe(third.base)
  await opened.selectCandidate(await tail(opened), third.selected!, randomUUID())
  expect(opened.dataDirectory).toBe(f.data)
  await opened.submit('继续选中的世界。')
  await idle()
  expect(readdirSync(bases)).toEqual([readTailSelection(f.data)!.tail!.base])
  expect(existsSync(join(candidate, 'world.sqlite'))).toBe(true)
  const fork = join(f.root, 'node-restore')
  restoreStoryNode(f.data, node.id, fork, node.packHash)
  expect(f.events(fork)).toEqual(events)
  await regenerate(opened)
})

it('leaves unrelated, changed, linked and unmarked bases alone, even when a new round is published', async () => {
  const f = await fixture()
  await f.runtime.submit('保留旧档。')
  await f.runtime.close()
  const pointer = join(f.data, 'current-world.json')
  const legacy = JSON.parse(readFileSync(pointer, 'utf8'))
  delete legacy.tail.baseDigest
  writeFileSync(pointer, JSON.stringify(legacy))
  const bases = join(f.data, '.tail', 'bases')
  const current = () => join(bases, readTailSelection(f.data)!.tail!.base)
  const keep = [current(), join(bases, randomUUID())]
  cpSync(keep[0]!, keep[1]!, { recursive: true })
  const runtime = await f.create()
  await runtime.submit('已重开。')
  const extra = current()
  writeFileSync(join(extra, 'extra.txt'), '勿动')
  await runtime.submit('文件有变化。')
  const changed = current()
  writeFileSync(join(changed, 'memory-aliases.json'), 'changed')
  await runtime.submit('内容已变化。')
  const linked = current(),
    other = join(f.root, 'other')
  renameSync(linked, other)
  symlinkSync(other, linked, 'junction')
  await runtime.submit('目录另有用处。')
  const hard = current()
  linkSync(join(hard, 'world.sqlite.zst'), join(f.root, 'linked.sqlite.zst'))
  await runtime.submit('文件另有用处。')
  await idle()
  expect(readFileSync(join(extra, 'extra.txt'), 'utf8')).toBe('勿动')
  expect(readFileSync(join(changed, 'memory-aliases.json'), 'utf8')).toBe('changed')
  for (const dir of [...keep, extra, changed, linked, other, hard])
    expect(existsSync(join(dir, 'world.sqlite.zst'))).toBe(true)
  await regenerate(runtime)
})

it('never reclaims a previous base on pause or a failed snapshot', async () => {
  const f = await fixture()
  await f.runtime.submit('这一轮可以重新生成。')
  const base = join(f.data, '.tail', 'bases', readTailSelection(f.data)!.tail!.base)
  await f.runtime.pause()
  await expect(f.runtime.submit('暂停。')).rejects.toThrow('恢复')
  await f.runtime.resume()
  await regenerate(f.runtime)
  const failure = new Error('snapshot failed')
  const backup = vi.spyOn(WorldHostCore.prototype, 'snapshotRound').mockRejectedValueOnce(failure)
  try {
    await expect(f.runtime.submit('下一轮。')).rejects.toBe(failure)
    expect(readTailSelection(f.data)?.tail).toBeNull()
    await f.runtime.submit('再试。')
    expect(existsSync(join(base, 'snapshot.json'))).toBe(true)
  } finally {
    backup.mockRestore()
  }
})

it('drops only an unpublished attempt at an unchanged head, keeping evidence if the turn committed', async () => {
  const f = await fixture()
  const bases = join(f.data, '.tail', 'bases')
  await f.runtime.submit('有用的起点。')
  const first = readTailSelection(f.data)!.tail!.base
  const events = f.events()
  const failure = new Error('rejected before commit')
  const spy = vi.spyOn(WorldHostCore.prototype, 'submit').mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
  try {
    for (let i = 0; i < 2; i++) {
      await expect(f.runtime.submit('未被受理。')).rejects.toBe(failure)
      expect(readTailSelection(f.data)?.tail).toBeNull()
      await idle()
      expect(readdirSync(bases)).toEqual([first])
      expect(f.events()).toEqual(events)
    }
  } finally {
    spy.mockRestore()
  }
  const interrupted = new Error('interrupted after commit')
  await expect(
    f.runtime.submit('事实已提交。', undefined, () => {
      throw interrupted
    }),
  ).rejects.toBe(interrupted)
  expect(f.events().length).toBeGreaterThan(events.length)
  expect(readTailSelection(f.data)?.tail).toBeNull()
  expect(readdirSync(bases)).toHaveLength(2)
  expect(existsSync(join(bases, first, 'snapshot.json'))).toBe(true)
})

it('retires a superseded base only after a rejected input is followed by a successful advance in the same host', async () => {
  const f = await fixture()
  const bases = join(f.data, '.tail', 'bases')
  await f.runtime.submit('起点。')
  const first = readTailSelection(f.data)!.tail!.base
  const failure = new Error('input rejected')
  const reject = async () => {
    const spy = vi.spyOn(WorldHostCore.prototype, 'submit').mockRejectedValueOnce(failure)
    try {
      await expect(f.runtime.submit('无效输入。')).rejects.toBe(failure)
    } finally {
      spy.mockRestore()
    }
    expect(readTailSelection(f.data)?.tail).toBeNull()
  }
  await reject()
  await reject()
  await idle()
  expect(readdirSync(bases)).toEqual([first])
  await f.runtime.submit('有效输入。')
  await idle()
  const second = readTailSelection(f.data)!.tail!.base
  expect(second).not.toBe(first)
  expect(readdirSync(bases)).toEqual([second])
  await reject()
  await f.runtime.close()
  const reopened = await f.create()
  await reopened.submit('在新实例里继续。')
  expect(existsSync(join(bases, second, 'snapshot.json'))).toBe(true)
  await regenerate(reopened)
})

it('prepares only after an idle gap, reuses unchanged files and snapshots current plugin bytes', async () => {
  const f = await fixture()
  const prepare = vi.spyOn(TailSnapshotCache.prototype, 'prepare')
  try {
    await f.runtime.submit('第一轮。')
    expect(prepare).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1), { timeout: 5000 })
    await prepare.mock.results[0]!.value
    const cache = prepare.mock.contexts[0]
    if (!(cache instanceof TailSnapshotCache)) throw new Error('missing live tail cache')
    const before = cache.capture(f.data)
    expect(before.get('world.sqlite')?.packed).toBeDefined()
    const folder = join(f.data, 'plugins', 'sample')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'now.txt'), 'changed during idle')
    await f.runtime.submit('第二轮。')
    const selected = readTailSelection(f.data)!.tail!
    const base = join(f.data, '.tail', 'bases', selected.base)
    expect(readFileSync(join(base, 'world.sqlite.zst'))).toEqual(before.get('world.sqlite')!.packed!.bytes)
    expect(readFileSync(join(base, 'plugins', 'sample', 'now.txt'), 'utf8')).toBe('changed during idle')
    expect(cache.stillSettled()).toBe(true)
    await regenerate(f.runtime)
  } finally {
    prepare.mockRestore()
  }
})

it('discards stale idle backups on same-head writes and fails closed on concurrent changes', async () => {
  const f = await fixture()
  await f.runtime.submit('准备回退检查。')
  await f.runtime.close()
  const cache = new TailSnapshotCache(f.data)
  const writer = new DatabaseSync(join(f.data, 'world.sqlite'))
  try {
    const head = cache.settled(f.runtime.address)
    await cache.prepare()
    const first = cache.capture(f.data)
    expect(first.get('world.sqlite')?.packed).toBeDefined()
    writer.exec('CREATE TABLE fixture_revision (n INTEGER) STRICT; INSERT INTO fixture_revision VALUES (1)')
    expect(cache.stillSettled()).toBe(false)
    const next = cache.capture(f.data)
    expect(next.get('world.sqlite')).not.toBe(first.get('world.sqlite'))
    expect(next.get('session.sqlite')).toBe(first.get('session.sqlite'))
    expect(cache.settled(f.runtime.address)).toEqual(head)
    const base = join(f.root, 'new-base')
    const result = await snapshotTail(f.data, base, f.runtime.address, { fresh: true }, cache)
    const restored = join(f.root, 'recovered')
    await restoreTail(base, restored, result.baseDigest)
    const read = new DatabaseSync(join(restored, 'world.sqlite'), { readOnly: true })
    try {
      expect(read.prepare('SELECT n FROM fixture_revision').get()?.n).toBe(1)
    } finally {
      read.close()
    }
    const unstable = join(f.root, 'unstable')
    const pending = snapshotTail(f.data, unstable, f.runtime.address, {}, cache)
    writer.exec('UPDATE fixture_revision SET n=2')
    await expect(pending).rejects.toThrow('数据库发生变化')
    expect(existsSync(join(unstable, 'snapshot.json'))).toBe(false)
  } finally {
    writer.close()
    cache.close()
  }
})

it('settles once on each side of an input and never publishes a partial multi-database snapshot', async () => {
  const f = await fixture()
  const settle = vi.spyOn(WorldHostCore.prototype, 'settleRound')
  try {
    await f.runtime.submit('记录这个起点。')
    expect(settle).toHaveBeenCalledTimes(2)
    const selection = readTailSelection(f.data)!
    const base = join(f.data, '.tail', 'bases', selection.tail!.base)
    const restored = join(f.root, 'restored')
    const files = JSON.parse(readFileSync(join(base, 'snapshot.json'), 'utf8')).files
    const world = files.find((file: { name: string }) => file.name === 'world.sqlite')
    expect(world.zstd.bytes).toBeLessThan(1024 * 1024)
    expect(readFileSync(join(base, 'world.sqlite.zst')).length).toBeLessThan(world.zstd.bytes)
    await restoreTail(base, restored, selection.tail!.baseDigest)
    const saved = new DatabaseSync(join(restored, 'world.sqlite'), { readOnly: true })
    try {
      const { headSeq, tick } = await settle.mock.results[0]!.value
      expect(saved.prepare('SELECT head_seq, tick FROM heads').get()).toEqual({ head_seq: headSeq, tick })
      expect(selection.tail!.headSeq).toBeGreaterThan(headSeq)
    } finally {
      saved.close()
    }
    const invalid = join(f.root, 'invalid-source')
    const broken = join(f.root, 'blocked-backup')
    mkdirSync(join(invalid, 'session.sqlite'), { recursive: true })
    cpSync(join(restored, 'world.sqlite'), join(invalid, 'world.sqlite'))
    await expect(snapshotTail(invalid, broken, f.runtime.address, {})).rejects.toThrow()
    expect(existsSync(join(broken, 'world.sqlite.zst'))).toBe(true)
    expect(existsSync(join(broken, 'snapshot.json'))).toBe(false)
    expect(readTailSelection(f.data)).toEqual(selection)
    await regenerate(f.runtime)
  } finally {
    settle.mockRestore()
  }
})

it('compresses character archives across batches and preserves tiny files and live originals', async () => {
  const f = await fixture()
  const core = join(f.data, 'memory-core')
  mkdirSync(core, { recursive: true })
  const names = Array.from({ length: 9 }, (_, i) => 'actor' + i + '.json')
  const records = names.map((actor, index) => JSON.stringify({ actor, index, facts: ['旧档案内容'.repeat(300)] }))
  names.forEach((name, i) => writeFileSync(join(core, name), records[i]!))
  writeFileSync(join(core, 'tiny.json'), '{}')
  writeFileSync(join(core, 'not-installed.json.tmp'), 'pending')
  await f.runtime.submit('保存回合起点。')
  const tail = readTailSelection(f.data)!.tail!
  const base = join(f.data, '.tail', 'bases', tail.base)
  const stored = join(base, 'memory-core')
  expect(readdirSync(stored).sort()).toEqual([...names.map(name => name + '.zst'), 'tiny.json'].sort())
  const restored = join(f.root, 'restored')
  await restoreTail(base, restored, tail.baseDigest)
  expect(readFileSync(join(restored, 'memory-core', 'tiny.json'), 'utf8')).toBe('{}')
  const read = (path: string) => names.map(name => readFileSync(join(path, name), 'utf8'))
  expect(read(join(restored, 'memory-core'))).toEqual(records)
  await f.runtime.submit('更新起点后回收旧副本。')
  await idle()
  expect(existsSync(base)).toBe(false)
  expect(read(core)).toEqual(records)
  expect(readFileSync(join(core, 'not-installed.json.tmp'), 'utf8')).toBe('pending')
})

it('hashes every byte of large plugin files including a partial last block on snapshot and restore', async () => {
  const f = await fixture()
  const bytes = Buffer.alloc(1024 * 1024 + 3, 42)
  const name = 'plugins/large.bin'
  mkdirSync(join(f.data, 'plugins'), { recursive: true })
  writeFileSync(join(f.data, name), bytes)
  await f.runtime.submit('保留完整的插件数据。')
  const base = join(f.data, '.tail', 'bases', readTailSelection(f.data)!.tail!.base)
  const manifest = JSON.parse(readFileSync(join(base, 'snapshot.json'), 'utf8'))
  expect(manifest.files).toContainEqual({ name, digest: createHash('sha256').update(bytes).digest('hex') })
  const copy = join(f.root, 'restored')
  await restoreTail(base, copy)
  expect(readFileSync(join(copy, name)).equals(bytes)).toBe(true)
  bytes[bytes.length - 1] = 0
  writeFileSync(join(base, name), bytes)
  await expect(restoreTail(base, join(f.root, 'corrupt'))).rejects.toThrow('损坏')
})

it('restores compressed databases byte for byte and refuses damaged or incorrectly sized archives', async () => {
  const f = await fixture()
  const db = new DatabaseSync(join(f.data, 'session.sqlite'))
  try {
    db.exec('CREATE TABLE large_record(data BLOB); INSERT INTO large_record VALUES(zeroblob(4194304))')
  } finally {
    db.close()
  }
  await f.runtime.submit('记录压缩存档。')
  const previous = readTailSelection(f.data)!.tail!
  const base = join(f.data, '.tail', 'bases', previous.base)
  const path = join(base, 'snapshot.json')
  const raw = readFileSync(path, 'utf8')
  const manifest = JSON.parse(raw)
  const file = manifest.files.find((row: { name: string }) => row.name === 'session.sqlite')
  const stored = join(base, 'session.sqlite.zst')
  expect(file.zstd.bytes).toBeGreaterThan(4194304)
  expect(existsSync(join(base, 'session.sqlite'))).toBe(false)
  const bytes = readFileSync(stored)
  expect(bytes.length).toBeLessThan(file.zstd.bytes / 2)
  const restored = join(f.root, 'decompressed')
  await restoreTail(base, restored, previous.baseDigest)
  const restoredRaw = readFileSync(join(restored, 'session.sqlite'))
  expect(createHash('sha256').update(restoredRaw).digest('hex')).toBe(file.digest)
  const copy = new DatabaseSync(join(restored, 'session.sqlite'), { readOnly: true })
  try {
    expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(copy.prepare('SELECT length(data) AS bytes FROM large_record').get()).toEqual({ bytes: 4194304 })
  } finally {
    copy.close()
  }
  file.zstd.bytes--
  writeFileSync(path, JSON.stringify(manifest))
  await expect(restoreTail(base, join(f.root, 'wrong-size'))).rejects.toThrow('损坏')
  await expect(regenerate(f.runtime)).rejects.toThrow('清单损坏')
  writeFileSync(path, raw)
  writeFileSync(stored, bytes.subarray(0, -1))
  await expect(regenerate(f.runtime)).rejects.toThrow('文件损坏')
  expect(readTailSelection(f.data)!.tail).toEqual(previous)
  writeFileSync(stored, bytes)
  await regenerate(f.runtime)
  await f.runtime.submit('继续。')
  await idle()
  expect(existsSync(base)).toBe(false)
}, 30_000)

it('retains private creator records across candidate switches while keeping branches and exact action links separate', async () => {
  const f = await fixture(),
    runtime = f.runtime
  runtime.requestInspection(true)
  f.setDecision(input =>
    actor(input) === 'character:companion'
      ? input.continuation
        ? { decision: 'abstain' }
        : take()
      : { decision: 'abstain' },
  )
  await runtime.submit('请拿钥匙。')
  const base = readTailSelection(f.data)!.tail!.base
  expect(readFileSync(join(f.data, '.tail', 'bases', base, 'snapshot.json'), 'utf8')).not.toContain('creator-debug')
  const original = runtime.creatorRecords({ kind: 'action', characterId: 'character:companion' })
  expect(original.items.length).toBeGreaterThan(0)
  const action = runtime.creatorRecords({ recordId: original.items[0]!.id }).record!
  const data = action.data as WorldJsonObject
  const events = runtime.creatorHistory({ entityId: 'entity:brass-key', limit: 100 })
  expect(events.items.some(item => item.actionId === data.actionId)).toBe(true)
  const requests = runtime.creatorRecords({ kind: 'request', decisionId: action.decisionId! })
  expect(requests.items.length).toBeGreaterThan(0)
  const oldTail = (await runtime.state()).tailRound!,
    oldCandidate = oldTail.candidateIds![0]!
  f.setDecision(() => ({ decision: 'abstain' }))
  await regenerate(runtime)
  expect(runtime.requestInspection().enabled).toBe(true)
  expect(runtime.creatorRecords().scope.branchId).not.toBe(original.scope.branchId)
  expect(runtime.creatorRecords({ recordId: action.id }).record).toBeNull()
  expect(runtime.creatorRecords({ recordId: action.id, branchId: original.scope.branchId }).record).toEqual(action)
  expect(runtime.creatorHistory().selection?.candidateIds).toHaveLength(2)
  await runtime.selectCandidate(await tail(runtime), oldCandidate, randomUUID())
  expect(runtime.creatorRecords({ recordId: action.id }).record).toEqual(action)
  expect(JSON.stringify(projectPlayerView(await runtime.state()))).not.toContain(action.id)
  await runtime.submit('继续聊聊。')
  await regenerate(runtime)
  expect(runtime.creatorRecords({ recordId: action.id }).record).toEqual(action)
  expect(runtime.creatorRecords({ recordId: action.id }).record?.scope.branchId).toBe(original.scope.branchId)
})

it('replaces all effects of the tail, keeps the old result, repeats from one base and survives reopen', async () => {
  const f = await fixture(),
    runtime = f.runtime
  f.setDecision(input =>
    actor(input) === 'character:companion'
      ? input.continuation
        ? { decision: 'publish', segments: [{ type: 'speech', text: '旧回合独有暗号紫檀四号。' }] }
        : take()
      : { decision: 'abstain' },
  )
  const old = await runtime.submit('请看看钥匙。')
  expect(old.tailRound?.canRegenerate).toBe(true)
  const original = JSON.stringify(f.events()),
    base = readTailSelection(f.data)!.tail!.base
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:companion')
  f.requests.length = 0
  f.setDecision(() => ({ decision: 'abstain' }))
  const next = await regenerate(runtime)
  expect(next.transcript.some(line => line.text.includes('紫檀四号'))).toBe(false)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe(null)
  expect(JSON.stringify(f.events(f.data))).toBe(original)
  expect(JSON.stringify(f.requests)).not.toContain('紫檀四号')
  expect(next.tailRound!.worldVersion).not.toBe(old.tailRound!.worldVersion)
  expect(readTailSelection(f.data)!.tail!.base).toBe(base)
  expect(playerViewPatch(projectPlayerView(old), projectPlayerView(next))).toHaveProperty('history')
  await regenerate(runtime)
  expect(readTailSelection(f.data)!.tail!.base).toBe(base)
  await expect(preflightSave(f.pack, f.data)).resolves.toMatchObject({ kind: 'resume' })
  const node = await runtime.saveNode('重新生成后的节点')
  expect(readStoryNodes(f.data).some(n => n.id === node.id)).toBe(true)
  await runtime.close()
  const reopened = await f.create()
  expect((await reopened.state()).transcript).toEqual((await runtime.state()).transcript)
  expect(reopened.dataDirectory).toBe(runtime.dataDirectory)
  const oldId = await tail(reopened)
  await reopened.submit('继续。')
  await expect(reopened.regenerate(oldId, randomUUID())).rejects.toThrow('末端')
}, 30_000)

it('retains exactly the starting long-term archives while new candidate observations reach later roles', async () => {
  const f = await fixture(true)
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const archiveNames = readdirSync(join(f.data, 'memory-core')).filter(name => name.endsWith('.json'))
  const starting = Object.fromEntries(
    archiveNames.map(name => [name, readFileSync(join(f.data, 'memory-core', name), 'utf8')]),
  )
  f.setDecision(input =>
    actor(input) === 'character:companion' && !input.continuation
      ? { decision: 'publish', segments: [{ type: 'speech', text: '将被替换的旧暗号。' }] }
      : { decision: 'abstain' },
  )
  await f.runtime.submit('说一句话。')
  const base = join(f.data, '.tail', 'bases', readTailSelection(f.data)!.tail!.base)
  expect(archiveNames.length).toBeGreaterThan(0)
  expect(readdirSync(join(base, 'memory-core')).sort()).toEqual(archiveNames.map(name => name + '.zst').sort())
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory() // original future cognition must not be copied
  f.requests.length = 0
  f.memoryRequests.length = 0
  f.setDecision(input =>
    actor(input) === 'character:companion' && !input.continuation
      ? { decision: 'publish', segments: [{ type: 'speech', text: '候选新暗号青松七号。' }] }
      : { decision: 'abstain' },
  )
  await regenerate(f.runtime)
  expect(
    Object.fromEntries(
      archiveNames.map(name => [name, readFileSync(join(f.runtime.dataDirectory, 'memory-core', name), 'utf8')]),
    ),
  ).toEqual(starting)
  expect(JSON.stringify(f.requests)).not.toContain('将被替换的旧暗号')
  const later = f.requests.filter(input => actor(input) === 'character:friend')
  expect(JSON.stringify(later)).toContain('青松七号')
  expect(f.memoryRequests.filter(i => i.operation === 'build')).toHaveLength(0)
  for (const input of f.memoryRequests.filter(i => i.operation === 'recall')) {
    expect(JSON.stringify(input.archive)).not.toContain('将被替换的旧暗号')
    expect(object(object(input.archive).scope).characterId).toBe(
      object(object(object(input.request).context).character).characterId,
    )
  }
}, 30_000)

it('keeps a failed or cancelled candidate invisible, prevents concurrent writers and only completes after settlement', async () => {
  const f = await fixture()
  await f.runtime.submit('原回合。')
  const before = JSON.stringify(f.events()),
    selection = readFileSync(join(f.data, 'current-world.json'), 'utf8')
  await expect(f.create()).rejects.toThrow('可写运行实例')
  f.setDecision(() => {
    throw new Error('unavailable')
  })
  await expect(regenerate(f.runtime)).rejects.toThrow('原结果保留')
  expect(JSON.stringify(f.events())).toBe(before)
  expect(readFileSync(join(f.data, 'current-world.json'), 'utf8')).toBe(selection)
  let entered!: () => void, release!: () => void
  const waiting = new Promise<void>(done => {
      entered = done
    }),
    gate = new Promise<void>(done => {
      release = done
    })
  f.setDecision(async () => {
    entered()
    await gate
    return { decision: 'publish', segments: [{ type: 'speech', text: '不得安装的候选。' }] }
  })
  const work = regenerate(f.runtime),
    outcome = work.catch(e => e)
  await waiting
  expect((await f.runtime.state()).tailRound!.canRegenerate).toBe(false)
  expect(JSON.stringify(await f.runtime.state())).not.toContain('不得安装')
  await expect(f.runtime.submit('抢写')).rejects.toThrow('等待')
  await expect(f.runtime.saveNode('候选节点')).rejects.toThrow('等待')
  await f.runtime.cancelRegeneration()
  release()
  expect(await outcome).toBeInstanceOf(Error)
  expect((await outcome).message).toContain('取消')
  expect(JSON.stringify(f.events())).toBe(before)
  expect(readFileSync(join(f.data, 'current-world.json'), 'utf8')).toBe(selection)
}, 30_000)

it('feeds subscribers only the selected line: cancelled candidates stay silent and replacements reset', async () => {
  const ctx = new Context(),
    feed = new PlayerFeed(ctx),
    received: PlayerFeedEvent[] = []
  feed.subscribe(event => {
    received.push(event)
  })
  // What a subscriber holds after applying every event in order.
  const mirror = () =>
    received.reduce<PlayerFeedLine[]>(
      (lines, event) => (event.kind === 'reset' ? [...event.lines] : [...lines, ...event.lines]),
      [],
    )
  const delivered = () => new Promise<void>(done => setImmediate(done))
  try {
    const f = await fixture(false, undefined, feed)
    await delivered()
    expect(received[0]?.kind).toBe('reset')
    f.setDecision(input =>
      actor(input) === 'character:companion' && !input.continuation
        ? { decision: 'publish', segments: [{ type: 'speech', text: '原回合暗号紫檀四号。' }] }
        : { decision: 'abstain' },
    )
    await f.runtime.submit('原回合。')
    await delivered()
    expect(mirror()).toEqual((await f.runtime.state()).transcript)
    expect(JSON.stringify(mirror())).toContain('紫檀四号')
    expect(received.at(-1)?.kind).toBe('append')

    let entered!: () => void, release!: () => void
    const waiting = new Promise<void>(done => {
        entered = done
      }),
      gate = new Promise<void>(done => {
        release = done
      })
    f.setDecision(async () => {
      entered()
      await gate
      return { decision: 'publish', segments: [{ type: 'speech', text: '不得安装的候选。' }] }
    })
    const outcome = regenerate(f.runtime).catch(error => error)
    await waiting
    await f.runtime.cancelRegeneration()
    release()
    expect(await outcome).toBeInstanceOf(Error)
    await delivered()
    expect(JSON.stringify(received)).not.toContain('不得安装')
    expect(mirror()).toEqual((await f.runtime.state()).transcript)

    f.setDecision(() => ({ decision: 'abstain' }))
    const before = received.length
    await regenerate(f.runtime)
    await delivered()
    expect(received.slice(before).some(event => event.kind === 'reset')).toBe(true)
    expect(mirror()).toEqual((await f.runtime.state()).transcript)
    expect(JSON.stringify(mirror())).not.toContain('紫檀四号')
  } finally {
    await ctx.fiber.dispose()
  }
}, 30_000)

it('replays activity initialization through permissions with identical randomness and restores status', async () => {
  const f = await fixture()
  await f.runtime.submit('/status set-time {"value":5}')
  const started = await f.runtime.activityAction({
    activityId: null,
    revision: 0,
    operation: 'start',
    parameters: {},
    requestId: randomUUID(),
  })
  const activity = object(f.events().findLast(e => e.eventType === 'activity.updated')!.data).state
  const answer = object(object(object(activity).game).internal).answer
  await regenerate(f.runtime)
  const replay = object(f.events().findLast(e => e.eventType === 'activity.updated')!.data).state
  expect(object(object(object(replay).game).internal).answer).toBe(answer)
  expect((await f.runtime.state()).activity?.revision).toBe(started.activity?.revision)
  expect(knownTime(await f.runtime.state())).toBe(5)
  await expect(
    f.runtime.activityAction({
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: randomUUID(),
    }),
  ).rejects.toThrow('失效')
}, 30_000)

it('rejects changed scripts and corrupt snapshots before modifying the current world', async () => {
  const f = await fixture()
  await f.runtime.submit('世界起点。')
  const before = JSON.stringify(f.events()),
    file = join(f.pack, 'scripts/activity.js'),
    script = readFileSync(file, 'utf8'),
    tailId = await tail(f.runtime),
    failedRequest = randomUUID()
  writeFileSync(file, script + '\n// changed script')
  await expect(f.runtime.regenerate(tailId, failedRequest)).rejects.toThrow('环境')
  writeFileSync(file, script)
  await expect(f.runtime.regenerate(tailId, failedRequest)).rejects.toThrow('环境')
  const selection = readTailSelection(f.data)!
  writeFileSync(join(f.data, '.tail', 'bases', selection.tail!.base, 'memory-aliases.json'), 'corrupt')
  await expect(regenerate(f.runtime)).rejects.toThrow('损坏')
  expect(JSON.stringify(f.events())).toBe(before)
}, 20_000)

function seedLegacyContext(runtime: WorldHostRuntime) {
  const path = join(runtime.dataDirectory, 'context.sqlite')
  expect(existsSync(path)).toBe(false)
  const calls = new PlayerIntentCallStore(path)
  try {
    const call = calls.prepare(runtime.address, 'intent:before-migration', { text: '先前已经解释的输入' })
    expect(calls.start(call.modelCallId)).toBe(true)
    expect(calls.respond(call.modelCallId, { mode: 'speech' })).toBe(true)
    calls.finish(call.modelCallId, 'response_received', 'validated')
    return call.modelCallId
  } finally {
    calls.close()
  }
}

function verifyLegacyContext(db: DatabaseSync, modelCallId: string) {
  expect(db.prepare('SELECT model_call_id,state FROM provider_calls').all()).toEqual([
    { model_call_id: modelCallId, state: 'validated' },
  ])
}

it('deduplicates regeneration and does not return an old history after a world replacement', async () => {
  const f = await fixture(),
    actions = new FrontendActions(f.runtime)
  const priorIntent = seedLegacyContext(f.runtime)
  const original = await actions.perform({
    requestId: 'req:1',
    actionId: 'action:original',
    operation: 'speak',
    payload: { text: '原输入。' },
  })
  const tailId = await tail(f.runtime),
    requestId = randomUUID()
  const [a, b] = await Promise.all([f.runtime.regenerate(tailId, requestId), f.runtime.regenerate(tailId, requestId)])
  expect(a.tailRound).toEqual(b.tailRound)
  expect(readTailSelection(f.data)!.version).toBe(a.tailRound!.worldVersion)
  const retry = await actions.perform({
    requestId: 'req:retry',
    actionId: 'action:original',
    operation: 'speak',
    payload: { text: '原输入。' },
  })
  expect(retry.tailRound!.worldVersion).toBe(a.tailRound!.worldVersion)
  expect(actions.actionResult('action:original')).toEqual({
    state: 'complete',
    committed: true,
    steps: [{ kind: 'speech', status: 'committed' }],
    reply: { status: original.status, ...(original.feedback && { feedback: original.feedback }) },
  })
  expect(() => f.runtime.regenerate(a.tailRound!.id!, requestId)).toThrow('同一请求不能改变目标回合')
  const next = await f.runtime.submit('选择之后。')
  const replay = await f.runtime.regenerate(tailId, requestId)
  expect(replay.tailRound).toEqual(next.tailRound)
  expect(replay.transcript).toEqual(next.transcript)
  for (const name of ['world.sqlite', 'memory.sqlite', 'session.sqlite', 'context.sqlite']) {
    const db = new DatabaseSync(join(f.runtime.dataDirectory, name), { readOnly: true })
    try {
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
      if (name === 'context.sqlite') verifyLegacyContext(db, priorIntent)
    } finally {
      db.close()
    }
  }
}, 30_000)

it('does not install a completed background archive during a round and discards results from an expired version', async () => {
  let releaseBuild!: () => void, buildEntered!: () => void
  const buildGate = new Promise<void>(done => {
      releaseBuild = done
    }),
    buildStarted = new Promise<void>(done => {
      buildEntered = done
    })
  const f = await fixture(true, async input => {
    buildEntered()
    await buildGate
    return built(input)
  })
  await f.runtime.refreshMemory()
  await buildStarted
  let releaseModel!: () => void, modelEntered!: () => void
  const modelGate = new Promise<void>(done => {
      releaseModel = done
    }),
    modelStarted = new Promise<void>(done => {
      modelEntered = done
    })
  f.setDecision(async () => {
    modelEntered()
    await modelGate
    return { decision: 'abstain' }
  })
  const work = f.runtime.submit('固定长期档案。')
  await modelStarted
  releaseBuild()
  await new Promise<void>(done => setTimeout(done, 30))
  expect(readdirSync(join(f.data, 'memory-core')).filter(n => n.endsWith('.json'))).toEqual([])
  releaseModel()
  await work
  await f.runtime.waitForMemory()
  expect(readdirSync(join(f.data, 'memory-core')).filter(n => n.endsWith('.json'))).toHaveLength(2)

  let valid = true,
    releaseExpired!: () => void,
    expiredEntered!: () => void
  const expiredGate = new Promise<void>(done => {
      releaseExpired = done
    }),
    expiredStarted = new Promise<void>(done => {
      expiredEntered = done
    })
  await f.runtime.submit('更新前缀。')
  const prior = readFileSync(
    join(f.data, 'memory-core', Buffer.from('character:companion').toString('base64url') + '.json'),
    'utf8',
  )
  const adapter = coreAdapter(
    f.data,
    f.runtime.address,
    async input => {
      expiredEntered()
      await expiredGate
      return built(input)
    },
    undefined,
    { worldVersion: 'retired-world', versionValid: () => valid },
  )
  adapter.startRefresh(['character:companion'])
  await expiredStarted
  valid = false
  releaseExpired()
  await adapter.waitForBackground()
  expect(
    readFileSync(
      join(f.data, 'memory-core', Buffer.from('character:companion').toString('base64url') + '.json'),
      'utf8',
    ),
  ).toBe(prior)
  expect(adapter.backgroundState().failed).toBe(1)
  await adapter.close()
}, 30_000)

for (const phase of [
  'candidate-copy',
  'switch-before',
  'switch-after',
  'select-before',
  'select-after',
  'retire-before',
  'retire-after',
]) {
  it(
    'recovers a complete selected result after forced process termination at ' + phase,
    async () => {
      const f = await fixture()
      const priorIntent = seedLegacyContext(f.runtime)
      f.setDecision(() => ({ decision: 'publish', segments: [{ type: 'speech', text: '原结果紫檀四号。' }] }))
      await f.runtime.submit('相同输入。')
      const original = JSON.stringify(f.events())
      f.setDecision(() => ({ decision: 'publish', segments: [{ type: 'speech', text: '新结果青松七号。' }] }))
      if (phase.startsWith('select-')) await regenerate(f.runtime)
      const oldId = await tail(f.runtime),
        oldVersion = (await f.runtime.state()).tailRound!.worldVersion
      const oldBase = readTailSelection(f.data)!.tail!.base
      const candidateId = phase.startsWith('select-')
        ? (await f.runtime.state()).tailRound!.candidateIds![0]
        : undefined
      await f.runtime.close()
      // The worker runs out of process. Its scripted reply is fixed and needs no request projection.
      f.setChildReply({ decision: 'publish', segments: [{ type: 'speech', text: '新结果青松七号。' }] })
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          'tests/support/tail-crash-worker.ts',
          JSON.stringify({
            phase,
            dataDirectory: f.data,
            packPath: f.pack,
            endpoint: f.options.models.default.decision.endpoint,
            tailId: oldId,
            candidateId,
          }),
        ],
        { cwd: resolve('.'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let output = '',
        errors = ''
      try {
        await new Promise<void>((done, reject) => {
          const timer = setTimeout(() => reject(new Error('fault point timeout ' + output + errors)), 20_000)
          child.stdout!.on('data', chunk => {
            output += String(chunk)
            if (output.includes('CRASH_POINT ')) {
              clearTimeout(timer)
              done()
            }
          })
          child.stderr!.on('data', chunk => {
            errors += String(chunk)
          })
          child.once('exit', () => {
            clearTimeout(timer)
            reject(new Error('worker ended early ' + errors))
          })
        })
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = new Promise<void>(done => child.once('exit', () => done()))
          if (process.platform === 'win32') {
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
            })
            await new Promise<void>((done, reject) => {
              killer.once('error', reject)
              killer.once('exit', code => (code === 0 ? done() : reject(new Error('taskkill failed'))))
            })
          } else child.kill('SIGKILL')
          await exited
        }
      }
      if (!phase.startsWith('retire-')) expect(JSON.stringify(f.events(f.data))).toBe(original)
      const reopened = await f.create(),
        state = await reopened.state()
      if (phase.startsWith('retire-')) {
        const next = readTailSelection(f.data)!.tail!
        expect(next.base).not.toBe(oldBase)
        expect(next.id).not.toBe(oldId)
        expect(state.tailRound!.worldVersion).toBe(oldVersion)
        expect(state.tailRound!.canRegenerate).toBe(true)
        const previous = JSON.parse(original)
        expect(f.events(f.data).slice(0, previous.length)).toEqual(previous)
        expect(JSON.stringify(state.transcript)).toContain('青石桥')
        const listed = readdirSync(join(f.data, '.tail', 'bases'))
        expect(listed).toContain(next.base)
        expect(listed.includes(oldBase)).toBe(phase === 'retire-before')
        expect(listed.some(name => name.startsWith('.retired-'))).toBe(phase === 'retire-after')
      } else {
        expect(state.tailRound!.worldVersion === oldVersion).toBe(!phase.endsWith('after'))
        const newResult = phase === 'switch-after' || phase === 'select-before'
        expect(JSON.stringify(state.transcript)).toContain(newResult ? '青松七号' : '紫檀四号')
        expect(JSON.stringify(state.transcript)).not.toContain(newResult ? '紫檀四号' : '青松七号')
      }
      for (const name of ['world.sqlite', 'memory.sqlite', 'session.sqlite', 'context.sqlite']) {
        const db = new DatabaseSync(join(reopened.dataDirectory, name), { readOnly: true })
        try {
          expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
          if (name === 'context.sqlite') verifyLegacyContext(db, priorIntent)
        } finally {
          db.close()
        }
      }
      await regenerate(reopened)
      expect((await reopened.state()).tailRound!.canRegenerate).toBe(true)
    },
    30_000,
  )
}

it('preserves private observation boundaries in candidate contexts and refuses an unfinished critical settlement', async () => {
  const f = await fixture(true)
  await f.runtime.submit(
    '/act speak ' +
      JSON.stringify({ text: '私语标记银杏电台。', scope: 'direct', addresseeIds: ['character:companion'] }),
  )
  await f.runtime.submit('大家继续。')
  f.requests.length = 0
  await regenerate(f.runtime)
  const friend = f.requests.filter(input => actor(input) === 'character:friend')
  const companion = f.requests.filter(input => actor(input) === 'character:companion')
  expect(JSON.stringify(friend)).not.toContain('银杏电台')
  expect(JSON.stringify(companion)).toContain('银杏电台')
  const { WorldApplication } = await import('@perspectra/core')
  const original = WorldApplication.prototype.deliver
  let committed = false
  const spy = vi.spyOn(WorldApplication.prototype, 'deliver').mockImplementation(function (
    this: InstanceType<typeof WorldApplication>,
    address,
    correlation,
  ) {
    if (correlation === 'tail-round:deliver' && committed) throw new Error('critical delivery fixture failure')
    return original.call(this, address, correlation)
  })
  try {
    await expect(
      f.runtime.submit('结算失败。', undefined, () => {
        committed = true
      }),
    ).rejects.toThrow('critical delivery')
    expect(committed).toBe(true)
    expect((await f.runtime.state()).tailRound!.id).toBe(null)
  } finally {
    spy.mockRestore()
  }
}, 30_000)

it('keeps three full candidates, switches without model calls, survives restart and continues only the chosen future', async () => {
  const f = await fixture(),
    runtime = f.runtime
  f.setDecision(input =>
    actor(input) === 'character:companion'
      ? input.continuation
        ? { decision: 'publish', segments: [{ type: 'speech', text: '原候选紫檀四号。' }] }
        : take()
      : { decision: 'abstain' },
  )
  const original = await runtime.submit('看一下钥匙。')
  f.setDecision(() => ({ decision: 'abstain' }))
  await regenerate(runtime)
  f.setDecision(input =>
    actor(input) === 'character:companion'
      ? { decision: 'publish', segments: [{ type: 'speech', text: '第三候选红雀石。' }] }
      : { decision: 'abstain' },
  )
  const third = await regenerate(runtime),
    ids = third.tailRound!.candidateIds!
  expect(ids).toHaveLength(3)
  expect(third.tailRound!.candidateIndex).toBe(3)
  const base = readTailSelection(f.data)!.tail!.base
  f.requests.length = 0
  const requestId = randomUUID()
  const first = await runtime.selectCandidate(third.tailRound!.id!, ids[0]!, requestId)
  expect(first.tailRound!.candidateIndex).toBe(1)
  expect(first.tailRound!.worldVersion).not.toBe(original.tailRound!.worldVersion)
  expect(first.transcript).toEqual(original.transcript)
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe('character:companion')
  expect(f.requests).toHaveLength(0)
  expect(await runtime.selectCandidate(third.tailRound!.id!, ids[0]!, requestId)).toEqual(first)
  const second = await runtime.selectCandidate(first.tailRound!.id!, ids[1]!, randomUUID())
  expect(second.tailRound!.candidateIndex).toBe(2)
  expect(await runtime.selectCandidate(third.tailRound!.id!, ids[0]!, requestId)).toEqual(second)
  expect(() => runtime.selectCandidate(third.tailRound!.id!, ids[1]!, requestId)).toThrow('同一请求不能改变目标候选')
  expect(currentEntityState(f.events(), 'entity:brass-key')?.holderId).toBe(null)
  expect(JSON.stringify(second.transcript)).not.toContain('紫檀四号')
  expect(f.requests).toHaveLength(0)
  await runtime.close()
  const reopened = await f.create(),
    saved = await reopened.state()
  expect(saved.tailRound!.candidateIds).toEqual(ids)
  expect(saved.tailRound!.candidateIndex).toBe(2)
  const chosen = await reopened.selectCandidate(saved.tailRound!.id!, ids[0]!, randomUUID())
  expect(readTailSelection(f.data)!.tail!.base).toBe(base)
  await regenerate(reopened)
  expect((await reopened.state()).tailRound!.candidateIds).toHaveLength(4)
  const fourth = await reopened.state()
  await reopened.selectCandidate(fourth.tailRound!.id!, ids[0]!, randomUUID())
  f.requests.length = 0
  f.setDecision(() => ({ decision: 'abstain' }))
  await reopened.submit('继续当前选择。')
  expect(JSON.stringify(f.requests)).toContain('紫檀四号')
  expect(JSON.stringify(f.requests)).not.toContain('红雀石')
  expect((await reopened.state()).tailRound!.candidateIds).toHaveLength(1)
  await expect(reopened.selectCandidate(chosen.tailRound!.id!, ids[2]!, randomUUID())).rejects.toThrow('末端')
}, 30_000)

it('rejects a foreign or changed candidate and preserves the selected world', async () => {
  const f = await fixture()
  await f.runtime.submit('原输入。')
  await regenerate(f.runtime)
  const state = await f.runtime.state(),
    ids = state.tailRound!.candidateIds!
  await expect(f.runtime.selectCandidate(state.tailRound!.id!, randomUUID(), randomUUID())).rejects.toThrow('末端')
  const selection = readFileSync(join(f.data, 'current-world.json'), 'utf8')
  const db = new DatabaseSync(join(f.data, 'world.sqlite'))
  try {
    db.prepare('UPDATE heads SET head_seq=head_seq+1').run()
  } finally {
    db.close()
  }
  await expect(f.runtime.selectCandidate(state.tailRound!.id!, ids[0]!, randomUUID())).rejects.toThrow('候选世界已改变')
  expect(readFileSync(join(f.data, 'current-world.json'), 'utf8')).toBe(selection)
  expect(f.runtime.dataDirectory).not.toBe(f.data)
}, 30_000)

it.each(['scene_public', 'direct', 'private', 'self'])(
  'commits frontend %s speech without leaking its text or narration to unauthorized NPCs',
  async scope => {
    const f = await fixture(),
      actions = new FrontendActions(f.runtime)
    const view = projectPlayerView(await f.runtime.state())
    expect(view.scene?.recipients?.map(c => c.id).sort()).toEqual(['character:companion', 'character:friend'])
    const marker = '发言受众测试独有内容',
      narration = '描写受众测试独有内容'
    const addresseeIds = scope === 'direct' || scope === 'private' ? ['character:companion'] : []
    const result = await actions.perform(
      frontendActionRequest({
        requestId: 'request:scope',
        actionId: 'action:scope',
        operation: 'speak',
        payload: { text: marker, narration, scope, addresseeIds },
      }),
    )
    expect(result.history.some(line => line.text.includes(marker))).toBe(true)
    const events = f.events(),
      speech = events.find(e => e.eventType === 'character.speak' && object(e.data).text === marker)!
    expect(speech).toBeDefined()
    expect(object(speech.data)).toMatchObject({ scope, addresseeIds })
    const store = new WorldStore(join(f.runtime.dataDirectory, 'world.sqlite'))
    try {
      const builder = new CharacterViewBuilder(store),
        head = store.head(f.runtime.address).headSeq
      for (const id of ['character:player', 'character:companion', 'character:friend']) {
        const character = builder.rebuildAt(f.runtime.address, brandId(id, 'CharacterId'), head)
        const observations = character.observations.filter(
          o => object(object(o.value).content).actorId === 'character:player',
        )
        const serialized = JSON.stringify(observations)
        const seesContent =
          id === 'character:player' ||
          scope === 'scene_public' ||
          ((scope === 'direct' || scope === 'private') && id === 'character:companion')
        expect(serialized.includes(marker), id).toBe(seesContent)
        expect(serialized.includes(narration), id).toBe(seesContent)
        if (scope === 'private' && id === 'character:friend') expect(serialized).toContain('occurrence_only')
        if ((scope === 'direct' && id === 'character:friend') || (scope === 'self' && id !== 'character:player'))
          expect(observations).toHaveLength(0)
      }
    } finally {
      store.close()
    }
    for (const request of f.requests) {
      if (scope === 'self' || (scope !== 'scene_public' && actor(request) === 'character:friend')) {
        expect(JSON.stringify(request)).not.toContain(marker)
        expect(JSON.stringify(request)).not.toContain(narration)
      }
    }
  },
  30_000,
)

it.each(['scene_public', 'direct', 'private', 'self'])(
  'isolates NPC %s content and schedules only authorized resulting observations',
  async scope => {
    const f = await fixture(),
      actions = new FrontendActions(f.runtime)
    const marker = 'NPC范围测试独有对白',
      narration = 'NPC范围测试独有描写'
    f.setDecision(request =>
      actor(request) === 'character:companion'
        ? {
            decision: 'publish',
            scope,
            addresseeIds: scope === 'direct' || scope === 'private' ? ['character:friend'] : [],
            segments: [
              { type: 'speech', text: marker },
              { type: 'narration', text: narration },
            ],
          }
        : { decision: 'abstain' },
    )
    const result = await actions.perform(
      frontendActionRequest({
        requestId: 'request:npc-scope',
        actionId: 'action:npc-scope',
        operation: 'speak',
        payload: { text: '同行者，请处理。', scope: 'direct', addresseeIds: ['character:companion'] },
      }),
    )
    const receives = scope === 'scene_public'
    expect(result.history.some(line => line.text.includes(marker))).toBe(receives)
    expect(result.history.some(line => line.text.includes(narration))).toBe(receives)
    const events = f.events()
    const observations = events.filter(
      e =>
        e.eventType === 'observation.upsert' &&
        object(object(object(e.data).value).content).actorId === 'character:companion',
    )
    for (const id of ['character:player', 'character:companion', 'character:friend']) {
      const records = observations.filter(e => object(object(e.data).value).observerId === id)
      const sees =
        id === 'character:companion' ||
        scope === 'scene_public' ||
        (id === 'character:friend' && (scope === 'direct' || scope === 'private'))
      expect(JSON.stringify(records).includes(marker), id).toBe(sees)
      expect(JSON.stringify(records).includes(narration), id).toBe(sees)
      if (scope === 'private' && id === 'character:player') expect(JSON.stringify(records)).toContain('occurrence_only')
      if ((scope === 'direct' && id === 'character:player') || (scope === 'self' && id !== 'character:companion'))
        expect(records).toHaveLength(0)
    }
    const friend = f.requests.filter(request => actor(request) === 'character:friend')
    expect(friend.length > 0).toBe(scope !== 'self')
    if (scope !== 'self') {
      expect(JSON.stringify(friend)).toContain(marker)
      expect(JSON.stringify(friend)).toContain(narration)
    }
  },
  30_000,
)

it('换回合只保留当前起点、当前世界和本轮候选，重试读取最新进度', async () => {
  const { runtime, data } = await fixture()
  const requestId = randomUUID()
  await runtime.submit('第一轮。')
  const first = await tail(runtime)
  await runtime.regenerate(first, requestId)
  await regenerate(runtime)
  await runtime.submit('第二轮。')
  await regenerate(runtime)
  await runtime.submit('第三轮。')
  await idle()
  const current = readTailSelection(data)!
  expect((await runtime.regenerate(first, requestId)).tailRound?.id).toBe(current.tail!.id)
  expect(['bases', 'results'].map(name => readdirSync(join(data, '.tail', name)).length)).toEqual([1, 1])
  await regenerate(runtime)
  await runtime.selectCandidate(await tail(runtime), current.tail!.selected!, randomUUID())
  expect(readTailSelection(data)?.directory).toBe(current.directory)
})

it('存档预检只读拒绝错误标识、未来数据库和退役世界清单', async () => {
  const f = await fixture()
  await f.runtime.close()
  const db = new DatabaseSync(join(f.data, 'world.sqlite'))
  try {
    const old = db.prepare('PRAGMA user_version').get()!.user_version
    db.exec('PRAGMA user_version=99')
    await expect(preflightSave(f.pack, f.data)).rejects.toThrow('更新版本')
    db.exec(
      `PRAGMA user_version=${old};UPDATE world_manifests SET manifest_json=json_set(manifest_json,'$.schemaVersion',9)`,
    )
    await expect(preflightSave(f.pack, f.data)).rejects.toThrow('退役')
    db.exec('PRAGMA application_id=17')
    await expect(preflightSave(f.pack, f.data)).rejects.toThrow('标识')
    expect(db.prepare('PRAGMA application_id').get()!.application_id).toBe(17)
  } finally {
    db.close()
  }
})
