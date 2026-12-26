import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { exportStoryTree, importStoryTree } from '../../apps/host/src/story-backup.ts'
import { readStoryNodes, restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('saves divergent tail candidates under their shared prefix and restores both from one tree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'story-candidates-'))
  const source = join(root, 'source')
  const packPath = packFixture('prototype-g1')
  let answer = '选择红色。'
  const open = (dataDirectory: string) =>
    WorldHostRuntime.create({
      dataDirectory,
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
      expect.soft((await host.saveNode('再存红')).parentNodeId).toBe(red.id)
      return { base, red, blue }
    } finally {
      await host.close()
    }
  }
  const { base, red, blue } = await saveCandidates()

  const archive = join(root, 'tree.perspectra-backup')
  const tree = {
    name: '候选',
    packHash: base.packHash,
    currentStorylineId: 'main',
    storylines: [{ id: 'main', name: '主线', parentStorylineId: null, parentNodeId: null }],
  }
  await exportStoryTree(source, tree, archive, packPath)
  const restored = await importStoryTree(archive, root, packPath, base.packHash)
  const directory = join(root, restored.id)
  expect(readStoryNodes(directory).map(node => node.parentNodeId)).toEqual([null, base.id, base.id, red.id])
  for (const [node, wanted, absent] of [
    [red, '选择红色。', '选择蓝色。'],
    [blue, '选择蓝色。', '选择红色。'],
  ] as const) {
    const target = join(root, node.id)
    restoreStoryNode(directory, node.id, target, base.packHash)
    const runtime = await open(target)
    try {
      const lines = (await runtime.state()).transcript.map(line => line.text).join('\n')
      expect(lines).toContain(wanted)
      expect(lines).not.toContain(absent)
    } finally {
      await runtime.close()
    }
  }

  const forged = JSON.parse(readFileSync(archive, 'utf8'))
  const entry = forged.nodes.find((e: { node: { id: string } }) => e.node.id === blue.id)
  entry.node.parentNodeId = red.id
  writeFileSync(archive, JSON.stringify(forged))
  await expect(importStoryTree(archive, root, packPath, base.packHash)).rejects.toThrow('事实前缀')
  entry.node.parentNodeId = null
  writeFileSync(archive, JSON.stringify(forged))
  await expect(importStoryTree(archive, root, packPath, base.packHash)).rejects.toThrow('祖先')
}, 30_000)
