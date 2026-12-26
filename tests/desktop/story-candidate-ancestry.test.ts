import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { backupLineDirectory, exportStoryTree, importStoryTree } from '../../apps/host/src/story-backup.ts'
import { readStoryNodes, restoreStoryNode, saveStoryNode } from '../../apps/host/src/story-nodes.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('saves divergent tail candidates under their shared prefix and restores both from one tree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'story-candidates-'))
  const source = join(root, 'source')
  const packPath = packFixture('prototype-g1')
  let answer = '选择红色。'
  const open = (dataDirectory: string, storyParentNodeId?: string) =>
    WorldHostRuntime.create({
      dataDirectory,
      ...(storyParentNodeId ? { storyParentNodeId } : {}),
      packPath,
      models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
      plugins: {
        decisions: [
          {
            id: 'fixed-answer',
            version: '1.0.0',
            open: async () => ({
              decide: async () => ({ decision: 'publish', segments: [{ type: 'speech', text: answer }] }),
            }),
          },
        ],
      },
    })
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const host = await open(source)
  const address = host.address
  async function saveCandidates() {
    try {
      const base = await host.saveNode('共同起点')
      const first = await host.submit('你喜欢什么颜色？')
      expect(first.transcript.some(line => line.text.includes('选择红色。'))).toBe(true)
      const red = await host.saveNode('红')
      answer = '选择蓝色。'
      const second = await host.regenerate(first.tailRound!.id!, 'blue')
      expect(second.transcript.some(line => line.text.includes('选择蓝色。'))).toBe(true)
      const blue = await host.saveNode('蓝')
      expect([red.tick, red.headSeq]).toEqual([blue.tick, blue.headSeq])
      expect(red.parentNodeId).toBe(base.id)
      expect.soft(blue.parentNodeId).toBe(base.id)
      await host.selectCandidate(second.tailRound!.id!, first.tailRound!.candidateIds![0]!, 'red-again')
      const repeated = await host.saveNode('再存红')
      expect.soft(repeated.parentNodeId).toBe(red.id)
      answer = '还是红色。'
      await host.submit('记下你的选择。')
      const continued = await host.saveNode('红色后续')
      expect(continued.headSeq).toBeGreaterThan(repeated.headSeq)
      expect(continued.parentNodeId).toBe(repeated.id)
      return { base, red, blue, repeated }
    } finally {
      await host.close()
    }
  }
  const { base, red, blue, repeated } = await saveCandidates()

  // A line forked from blue must remain valid after main has continued down red.
  const forkId = randomUUID()
  const forkDirectory = backupLineDirectory(source, forkId)
  restoreStoryNode(source, blue.id, forkDirectory, base.packHash)
  const fork = await open(forkDirectory, blue.id)
  try {
    const first = await fork.saveNode('蓝色分线')
    expect(first.parentNodeId).toBe(blue.id)
    expect((await fork.saveNode('再存分线')).parentNodeId).toBe(first.id)
  } finally {
    await fork.close()
  }

  const archive = join(root, 'tree.perspectra-backup')
  const tree = {
    name: '候选',
    packHash: base.packHash,
    currentStorylineId: 'main',
    storylines: [
      { id: 'main', name: '主线', parentStorylineId: null, parentNodeId: null },
      { id: forkId, name: '分线', parentStorylineId: 'main', parentNodeId: blue.id },
    ],
  }
  await exportStoryTree(source, tree, archive, packPath)
  const restored = await importStoryTree(archive, root, packPath, base.packHash)
  const directory = join(root, restored.id)
  expect(readStoryNodes(directory).map(node => node.parentNodeId)).toEqual([
    null,
    base.id,
    base.id,
    red.id,
    repeated.id,
  ])
  expect(readStoryNodes(backupLineDirectory(directory, forkId))[0]!.parentNodeId).toBe(blue.id)
  // The same archive must expose both futures through the installed Launcher as well.
  const launcherRoot = join(root, 'launcher')
  const core = new LauncherCore(resolve('.'), launcherRoot)
  try {
    await core.initialize()
    await core.handle({ operation: 'load', path: packPath })
    const packageId = core.snapshot().packs[0]!.id
    await core.handle({ operation: 'tree-restore', packageId, path: archive, name: '恢复候选' })
    const instance = core.snapshot().instances[0]!
    expect(instance.currentStorylineId).toBe('main')
    expect(instance.nodes.filter(n => n.id === red.id || n.id === blue.id).map(n => n.storylineId)).toEqual([
      'main',
      'main',
    ])
    for (const node of [red, blue]) {
      const path = join(root, node.id + '.perspectra-story')
      await core.handle({ operation: 'story-export', instanceId: instance.id, nodeId: node.id, path })
      expect(readFileSync(path).length).toBeGreaterThan(0)
      await core.handle({
        operation: 'story-fork',
        instanceId: instance.id,
        nodeId: node.id,
        name: '载入' + node.title,
      })
      const snapshot = core.snapshot().instances[0]!
      const line = snapshot.storylines.find(row => row.id === snapshot.currentStorylineId)!
      expect(line).toMatchObject({ parentNodeId: node.id, currentNodeId: node.id })
      const mounted = await open(backupLineDirectory(join(launcherRoot, 'instances', instance.id), line.id), node.id)
      try {
        const transcript = (await mounted.state()).transcript.map(row => row.text).join('\n')
        expect(transcript).toContain(node === red ? '选择红色。' : '选择蓝色。')
        expect(transcript).not.toContain(node === red ? '选择蓝色。' : '选择红色。')
      } finally {
        await mounted.close()
      }
      const inaccessible = node === red ? blue : red
      await expect(
        core.handle({
          operation: 'story-export',
          instanceId: instance.id,
          nodeId: inaccessible.id,
          path: join(root, 'other.perspectra-story'),
        }),
      ).rejects.toThrow('历史节点')
      await core.handle({ operation: 'story-select', instanceId: instance.id, storylineId: 'main' })
    }
    const second = join(root, 'tree-2.perspectra-backup')
    await core.handle({ operation: 'tree-backup', instanceId: instance.id, path: second })
    await core.handle({ operation: 'tree-restore', packageId, path: second, name: '再次恢复候选' })
    const reloaded = core.snapshot().instances.at(-1)!
    expect(reloaded.id).not.toBe(instance.id)
    await core.handle({
      operation: 'story-export',
      instanceId: reloaded.id,
      nodeId: blue.id,
      path: join(root, 'again.perspectra-story'),
    })
  } finally {
    await core.close()
  }
  // Direct Host callers may save the two candidates without ever saving their common starting point.
  const noBase = join(root, 'without-base')
  for (const [node, wanted, absent] of [
    [red, '选择红色。', '选择蓝色。'],
    [blue, '选择蓝色。', '选择红色。'],
  ] as const) {
    const target = join(root, node.id)
    restoreStoryNode(directory, node.id, target, base.packHash)
    const saved = await saveStoryNode(target, address, base.packHash, wanted, {}, null, noBase)
    expect(saved.parentNodeId).toBeNull()
    if (node.id === red.id) {
      // Earliest nodes have no schemaVersion. Their immutable SQLite file still proves the common Genesis.
      delete saved.schemaVersion
      writeFileSync(join(noBase, 'story-nodes', saved.id, 'node.json'), JSON.stringify(saved))
    }
    const runtime = await open(target)
    try {
      const lines = (await runtime.state()).transcript.map(line => line.text).join('\n')
      expect(lines).toContain(wanted)
      expect(lines).not.toContain(absent)
    } finally {
      await runtime.close()
    }
  }

  // A different Genesis must not silently turn a bad archive into two disconnected roots.
  const [old] = readStoryNodes(noBase)
  const altered = new DatabaseSync(join(noBase, 'story-nodes', old!.id, 'world.sqlite'))
  try {
    altered.exec("UPDATE events SET event_hash='inconsistent' WHERE tick=0")
  } finally {
    altered.close()
  }
  restoreStoryNode(directory, base.id, join(root, base.id), base.packHash)
  await expect(
    saveStoryNode(join(root, base.id), address, base.packHash, '错误起点', {}, null, noBase),
  ).rejects.toThrow('创世前缀')

  const forged = JSON.parse(readFileSync(archive, 'utf8'))
  const entry = forged.nodes.find((e: { node: { id: string } }) => e.node.id === blue.id)
  entry.node.parentNodeId = red.id
  writeFileSync(archive, JSON.stringify(forged))
  await expect(importStoryTree(archive, root, packPath, base.packHash)).rejects.toThrow('事实前缀')
  entry.node.parentNodeId = null
  writeFileSync(archive, JSON.stringify(forged))
  await expect(importStoryTree(archive, root, packPath, base.packHash)).rejects.toThrow('祖先')
}, 30_000)
