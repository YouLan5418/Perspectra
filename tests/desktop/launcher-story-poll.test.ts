import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { packFixture } from '../support/pack-fixture.ts'

const counts = vi.hoisted(() => ({ nodes: 0 }))
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    statSync: vi.fn(fs.statSync),
    readFileSync(file: string, encoding: BufferEncoding) {
      if (typeof file === 'string' && basename(file) === 'node.json') counts.nodes++
      return fs.readFileSync(file, encoding)
    },
  }
})

const benchmark = process.env.PERSPECTRA_LAUNCHER_BENCHMARK === '1'
it.each(benchmark ? [35, 100, 5000] : [35])(
  'B22 reads each of %i story nodes once and skips unchanged history on polls',
  async count => {
    const root = mkdtempSync(join(tmpdir(), 'launcher-poll-'))
    const core = new LauncherCore(resolve('.'), root)
    try {
      await core.initialize()
      await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
      const pack = core.snapshot().packs[0]!
      const instances = count === 5000 ? 10 : 1
      const lines = 5
      const index = Array.from({ length: instances }, (_, i) => ({
        id: randomUUID(),
        name: 'fixture-' + i,
        packageId: pack.id,
        packageVersion: pack.version,
        packHash: pack.hash,
        lastPlayedAt: null,
        currentStorylineId: 'main',
        storylines: Array.from({ length: lines }, (_, l) => ({
          id: l === 0 ? 'main' : randomUUID(),
          name: 'line-' + l,
          parentStorylineId: l === 0 ? null : 'main',
          parentNodeId: null,
        })),
      }))
      function add(directory: string, tick: number, parentNodeId: string | null) {
        const id = randomUUID()
        const dir = join(directory, 'story-nodes', id)
        mkdirSync(dir, { recursive: true })
        const node = {
          id,
          parentNodeId,
          createdAt: new Date(tick * 1000).toISOString(),
          title: 'Node ' + tick,
          headSeq: tick,
          tick,
          packHash: pack.hash,
          files: ['world.sqlite', 'memory-aliases.json'],
        }
        writeFileSync(join(dir, 'node.json'), JSON.stringify(node))
        return node
      }
      const size = count / instances / lines
      for (const instance of index) {
        const base = join(root, 'instances', instance.id)
        for (const line of instance.storylines) {
          const dir = line.id === 'main' ? base : join(base, 'storylines', line.id)
          let parent: string | null = null
          for (let i = 0; i < size; i++) parent = add(dir, i, parent).id
        }
      }
      writeFileSync(
        join(root, 'launcher.json'),
        JSON.stringify({
          schemaVersion: 1,
          packs: [pack],
          instances: index,
          connections: [],
          preferences: { largeText: false },
        }),
      )
      const reopened = new LauncherCore(resolve('.'), root)
      await reopened.initialize()
      function measure() {
        counts.nodes = 0
        const before = performance.now()
        const result = reopened.snapshot()
        return { ms: Math.round((performance.now() - before) * 100) / 100, reads: counts.nodes, result }
      }
      async function poll(inspectId?: string) {
        vi.mocked(statSync).mockClear()
        counts.nodes = 0
        const before = performance.now()
        const result = (await reopened.handle({ operation: 'snapshot', poll: true, inspectId })) as ReturnType<
          typeof reopened.snapshot
        >
        return {
          ms: Math.round((performance.now() - before) * 100) / 100,
          reads: counts.nodes,
          result,
          stats: vi.mocked(statSync).mock.calls.length,
        }
      }
      const first = measure()
      const idle = await poll()
      if (benchmark)
        console.log({ count, firstMs: first.ms, firstReads: first.reads, idleMs: idle.ms, idleReads: idle.reads })
      expect(first.result.instances.flatMap(instance => instance.nodes)).toHaveLength(count)
      expect(idle.result).toEqual(first.result)
      expect([first.reads, idle.reads]).toEqual([count, 0])
      expect(idle.stats).toBe(0)

      const directory = join(root, 'instances', index[0]!.id)
      const parent = first.result.instances[0]!.storylines[0]!.currentNodeId
      const node = add(directory, size, parent)
      const updated = await poll()
      expect(updated.result.instances[0]!.storylines[0]!.currentNodeId).toBe(node.id)
      expect(updated.reads).toBeLessThanOrEqual(size + 1)
      const file = join(directory, 'story-nodes', node.id, 'node.json')
      writeFileSync(file, JSON.stringify({ ...node, title: 'corrected' }))
      expect((await poll(index[0]!.id)).result.instances[0]!.nodes.find(n => n.id === node.id)?.title).toBe('corrected')
      expect(measure().result.instances[0]!.nodes.find(n => n.id === node.id)?.title).toBe('corrected')
      writeFileSync(file, '{bad')
      expect(measure().result.instances[0]!.storyError).toContain('损坏')
      expect((await poll()).result.instances[0]!.storyError).toContain('损坏')
      rmSync(join(directory, 'story-nodes', node.id), { recursive: true })
      expect(measure().result.instances[0]!.storyError).toBeUndefined()
      expect(measure().result.instances[0]!.storylines[0]!.currentNodeId).toBe(parent)
      await reopened.close()
    } finally {
      await core.close()
      rmSync(root, { recursive: true, force: true })
    }
  },
  180_000,
)
