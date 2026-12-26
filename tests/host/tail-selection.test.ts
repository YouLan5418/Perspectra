import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { WorldServices } from '@perspectra/sdk'
import { expect, it, vi } from 'vitest'
import { WorldHostCore, WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { readTailSelection } from '../../apps/host/src/tail-storage.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

it.each(['validation', 'index', 'feed'] as const)(
  'keeps only the durably selected candidate mounted across a %s failure and restart',
  async fault => {
    const data = mkdtempSync(join(tmpdir(), 'tail-selection-'))
    const live = new Set<WorldServices>()
    const failure = new Error('candidate ' + fault)
    const opened = vi.spyOn(WorldHostCore, 'create')
    let failFeed = false
    let reply = '第一条支线。'
    const options: WorldHostOptions = {
      dataDirectory: data,
      packPath: packFixture('dynamic-scheduling'),
      models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
      playerFeed: {
        publish: () => {
          if (failFeed) {
            failFeed = false
            throw failure
          }
        },
      },
      plugins: {
        llm: {
          id: 'selection-fixture',
          version: '1.0.0',
          open: async world => {
            live.add(world)
            return {
              send: async () => ({ decision: 'publish', segments: [{ type: 'speech', text: reply }] }),
              close: () => void live.delete(world),
            }
          },
        },
      },
    }
    let host: WorldHostRuntime | undefined
    try {
      host = await WorldHostRuntime.create(options)
      const first = await host.submit('站在路口。')
      reply = '第二条支线。'
      const second = await host.regenerate(first.tailRound!.id!, randomUUID())
      expect(first.transcript).not.toEqual(second.transcript)
      const before = readTailSelection(data)!
      const target = before.tail!.candidates![0]!
      if (fault === 'feed') failFeed = true
      else {
        const hook = fault === 'validation' ? 'validateCognition' : 'selectWorldEventBranch'
        vi.spyOn(WorldHostCore.prototype, hook).mockImplementationOnce(() => {
          throw failure
        })
      }
      await expect(host.selectCandidate(before.tail!.id, target.id, randomUUID())).rejects.toThrow(failure)

      const saved = readTailSelection(data)!
      if (fault === 'validation') expect(saved).toEqual(before)
      else {
        expect(saved.version).not.toBe(before.version)
        expect(saved.tail!.selected).toBe(target.id)
      }
      const expected = fault === 'validation' ? second : first
      const current = await host.state()
      expect(current.busy).toBe(false)
      expect.soft(host.creatorHistory().worldVersion).toBe(saved.version)
      expect.soft(current.transcript).toEqual(expected.transcript)
      expect.soft([...live].map(world => world.instanceDirectory)).toEqual([resolve(data, saved.directory)])
      await host.close()
      expect.soft(live.size).toBe(0)
      host = await WorldHostRuntime.create(options)
      expect(host.creatorHistory().worldVersion).toBe(saved.version)
      expect((await host.state()).transcript).toEqual(expected.transcript)
    } finally {
      await host?.close()
      // A regression may orphan a candidate that the owner can no longer close.
      for (const result of opened.mock.settledResults) if (result.type === 'fulfilled') await result.value.close()
      vi.restoreAllMocks()
      rmSync(data, { recursive: true, force: true })
    }
  },
  30_000,
)
