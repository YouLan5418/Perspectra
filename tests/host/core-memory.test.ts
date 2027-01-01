import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { coreAdapter } from '../support/core-adapter.ts'
import { createRuntimeWithCore } from '../support/core-memory-options.ts'
import { type Server } from 'node:http'
import { once } from 'node:events'
import { cpSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { brandId, hashWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { CharacterViewBuilder, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { executeWorldRound } from '@perspectra/core'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import {
  DEFAULT_MEMORY_CONTEXT_BUDGET,
  MEMORY_DELIVERY_BUDGET,
  estimateContextTokens,
  type MemoryContextBudget,
} from '../../packages/memory-core/src/core-memory.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { parseHostLaunchArguments } from '../../apps/host/src/runtime/launch-arguments.ts'
import { coreRunnerGroups, type CoreRunner } from '../../packages/memory-core/src/node/worker-client.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

const roots: string[] = [],
  runtimes: WorldHostRuntime[] = [],
  servers: Server[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) await new Promise<void>(done => server.close(() => done()))
  for (const root of roots.splice(0)) {
    if (!resolve(root).startsWith(resolve(tmpdir()) + sep) || !basename(root).startsWith('memory-web-test-'))
      throw new Error('unexpected temporary directory')
    rmSync(root, { recursive: true, force: true })
  }
})
async function fixture(
  run: CoreRunner,
  options: {
    playSettings?: import('../../apps/host/src/play-settings.ts').PlaySettings
    memoryContextBudget?: MemoryContextBudget
    publish?: boolean
    directOnly?: boolean
    model?: string
  } = {},
) {
  const data = mkdtempSync(join(tmpdir(), 'memory-web-test-'))
  roots.push(data)
  const bodies: string[] = []
  const requests: WorldJsonObject[] = []
  const provider = createChatServer((req, res) => {
    let body = ''
    req.on('data', c => {
      body += String(c)
    })
    req.on('end', () => {
      bodies.push(body)
      const wire = JSON.parse(body)
      requests.push(inputFromWire(wire))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(
                  options.publish
                    ? {
                        decision: 'publish',
                        addresseeIds: ['character:player'],
                        segments: [{ type: 'speech', text: '我在听。' }],
                      }
                    : { decision: 'abstain' },
                ),
              },
            },
          ],
        }),
      )
    })
  })
  servers.push(provider)
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const address = provider.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  let packPath = packFixture('ai-girls-hosted-guess')
  if (options.directOnly) {
    const copy = mkdtempSync(join(tmpdir(), 'memory-web-test-'))
    roots.push(copy)
    cpSync(packPath, copy, { recursive: true })
    const filename = join(copy, 'cognition.json')
    const input = JSON.parse(readFileSync(filename, 'utf8'))
    for (const character of input.characters) character.goals = []
    writeFileSync(filename, JSON.stringify(input))
    packPath = copy
  }
  const runtime = await createRuntimeWithCore({
    dataDirectory: data,
    packPath,
    models: fakeModels(`http://127.0.0.1:${address.port}/v1/chat/completions`, 'openai', options.model ?? 'fixture'),
    memoryCore: true,
    memoryCoreRun: run,
    memoryCoreBuildRun: run,
    ...(options.playSettings ? { playSettings: options.playSettings } : {}),
    ...(options.memoryContextBudget ? { memoryContextBudget: options.memoryContextBudget } : {}),
  })
  runtimes.push(runtime)
  const head = () => {
    const store = new WorldStore(join(data, 'world.sqlite'))
    try {
      return store.head(runtime.address).headSeq
    } finally {
      store.close()
    }
  }
  return { data, runtime, requests, head, bodies }
}
function built(input: WorldJsonObject): WorldJsonObject {
  return {
    archive: { scope: input.scope!, sources: input.sources!, facts: [], episodes: [], observations: [] },
    index: { scope: input.scope!, units: [], vectors: [] },
  }
}
const empty = { delivery: [], deliveryTrace: { delivered: [], activityCoverage: [] } }
const ref = (source: WorldJsonObject): WorldJsonObject =>
  Object.fromEntries(
    ['sourceId', 'sourceHash', 'epistemicKind', 'worldSeq', 'characterId', 'worldAddress'].map(k => [k, source[k]!]),
  )

describe('optional web Core memory', () => {
  it('projects an authorized snapshot with one incremental sync, no full receipt and propagates failure', async () => {
    const f = await fixture(async () => empty),
      before = f.head()
    const adapter = coreAdapter(f.data, f.runtime.address, async () => {
      throw new Error('no installed archive')
    })
    try {
      const builds = vi.spyOn(CharacterViewBuilder.prototype, 'rebuildAt')
      const sync = vi.spyOn(AuthorizedSourceStore.prototype, 'synchronize')
      const full = vi.spyOn(AuthorizedSourceStore.prototype, 'catchUp')
      const ticks = vi.spyOn(WorldStore.prototype, 'readEventTicks')
      const history = vi.spyOn(WorldStore.prototype, 'readEvents').mockImplementation(() => {
        throw new Error('snapshot must not load full event payloads')
      })
      const request = {
        context: {
          character: { characterId: 'character:claude', name: 'Claude' },
          scene: { people: [] },
          stimulus: [],
          observations: [],
          selfObservations: [],
        },
        continuation: false,
      }
      const projected = await adapter.project(request, AbortSignal.timeout(5000))
      expect(sync).toHaveBeenCalledTimes(1)
      expect(full).not.toHaveBeenCalled()
      expect(builds).not.toHaveBeenCalled()
      expect(ticks).toHaveBeenCalledWith(f.runtime.address, before, 0)
      expect(history).not.toHaveBeenCalled()
      expect(projected.context.memories).toEqual([])
      expect(f.head()).toBe(before)
      await adapter.project(request, AbortSignal.timeout(5000))
      expect(ticks).toHaveBeenCalledTimes(1)
      ticks.mockReturnValueOnce([])
      const cold = coreAdapter(f.data, f.runtime.address, async () => empty)
      try {
        await expect(cold.project(request, AbortSignal.timeout(5000))).rejects.toThrow(
          'authorized source timestamp is missing',
        )
      } finally {
        await cold.close()
      }
      const failure = new Error('memory prefix verification failed')
      sync.mockImplementation(() => {
        throw failure
      })
      await expect(adapter.project(request, AbortSignal.timeout(5000))).rejects.toThrow(failure)
    } finally {
      await adapter.close()
    }
  })

  it('passes authorized communication to the build and keeps raw experience available during legacy archive refresh', async () => {
    const f = await fixture(async () => empty)
    const actor = 'character:claude'
    const inputs: WorldJsonObject[] = []
    await f.runtime.submit('我把蓝色车票放在旧车站了。')
    const adapter = coreAdapter(f.data, f.runtime.address, async input => {
      inputs.push(input)
      return input.operation === 'build' ? built(input) : empty
    })
    try {
      await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
      const sources = inputs[0]!.sources as WorldJsonObject[]
      const speech = sources.find(
        row => row.epistemicKind === 'reported_speech' && String(row.text).includes('蓝色车票'),
      )
      expect(speech).toBeDefined()
      expect(speech?.attribution).toMatchObject({
        speakerId: expect.any(String),
        segments: expect.arrayContaining([
          expect.objectContaining({ type: 'speech', text: expect.stringContaining('蓝色车票') }),
        ]),
      })
      const legacy = adapter.snapshotArchives([actor])
      const rows = ((legacy[actor] as WorldJsonObject).archive as WorldJsonObject).sources as Record<string, unknown>[]
      for (const row of rows) delete row.attribution
      adapter.restoreArchives(legacy, [actor])
      expect(adapter.shortTermAfterSeq(actor)).toBe(0)
      expect(adapter.archivePrefix(actor)).toBe(0)
      await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
      expect(inputs).toHaveLength(2)
      expect(inputs[1]!.retainedPrefix).toBeUndefined()
      expect(adapter.archivePrefix(actor)).toBe(f.head())
    } finally {
      await adapter.close()
    }
  })

  it('discards an unbound legacy archive before first source sync without trusting stale evidence', async () => {
    const f = await fixture(async () => empty)
    const actor = 'character:claude'
    await f.runtime.submit('我把绿色车票放在新的站台。')
    const builder = coreAdapter(f.data, f.runtime.address, async input =>
      input.operation === 'build' ? built(input) : empty,
    )
    try {
      await builder.refresh([actor], AbortSignal.timeout(5000), () => {})
      const archives = builder.snapshotArchives([actor])
      const rows = ((archives[actor] as WorldJsonObject).archive as WorldJsonObject).sources as Record<
        string,
        unknown
      >[]
      expect(rows.some(row => row.attribution !== undefined)).toBe(true)
      for (const row of rows) delete row.attribution
      builder.restoreArchives(archives, [actor])
    } finally {
      await builder.close()
    }

    // The derived namespace can also be unavailable immediately after a schema migration.
    const before = f.head()
    const world = new WorldStore(join(f.data, 'world.sqlite'))
    const memory = new AuthorizedSourceStore(join(f.data, 'memory.sqlite'), world)
    try {
      memory.reset(f.runtime.address, brandId(actor, 'CharacterId'))
    } finally {
      memory.close()
      world.close()
    }
    const path = join(f.data, 'memory-core', Buffer.from(actor).toString('base64url') + '.json')
    const original = readFileSync(path, 'utf8')
    const sync = vi.spyOn(AuthorizedSourceStore.prototype, 'synchronize')
    const adapter = coreAdapter(f.data, f.runtime.address, async () => {
      throw new Error('an outdated archive must not be recalled')
    })
    try {
      expect(adapter.shortTermAfterSeq(actor)).toBe(0)
      expect(adapter.archivePrefix(actor)).toBe(0)
      expect(adapter.snapshotArchives([actor])).toEqual({})
      expect(adapter.inspectArchive(actor, 0, 1).archivePrefix).toBeNull()
      expect(sync).not.toHaveBeenCalled()
      expect(readFileSync(path, 'utf8')).toBe(original)

      const foreign = JSON.parse(original)
      foreign.archive.scope.characterId = 'character:someone-else'
      writeFileSync(path, JSON.stringify(foreign))
      expect(() => adapter.shortTermAfterSeq(actor)).toThrow('another role')
      writeFileSync(path, original)

      const request = { context: { character: { characterId: actor }, scene: { people: [] } }, continuation: false }
      const projected = await adapter.project(request, AbortSignal.timeout(5000))
      expect(projected.context.memories).toEqual([])
      expect(sync).toHaveBeenCalledTimes(1)
      expect(f.head()).toBe(before)
      const altered = JSON.parse(original)
      altered.archive.sources[0].text = 'not authorized'
      writeFileSync(path, JSON.stringify(altered))
      await expect(adapter.project(request, AbortSignal.timeout(5000))).rejects.toThrow('memory source prefix changed')
    } finally {
      await adapter.close()
    }
  })

  it('keeps an unbound legacy archive out of the cutoff before the first post-upgrade projection', async () => {
    const f = await fixture(async () => empty)
    const actor = 'character:claude'
    await f.runtime.submit('我把绿色车票放在新的站台。')
    const builder = coreAdapter(f.data, f.runtime.address, async input =>
      input.operation === 'build' ? built(input) : empty,
    )
    try {
      await builder.refresh([actor], AbortSignal.timeout(5000), () => {})
      const archives = builder.snapshotArchives([actor])
      const rows = ((archives[actor] as WorldJsonObject).archive as WorldJsonObject).sources as Record<
        string,
        unknown
      >[]
      expect(rows.some(row => row.attribution !== undefined)).toBe(true)
      for (const row of rows) delete row.attribution
      builder.restoreArchives(archives, [actor])
    } finally {
      await builder.close()
    }
    const before = f.head()
    const path = join(f.data, 'memory.sqlite')
    const { DatabaseSync } = await import('node:sqlite')
    const old = new DatabaseSync(path)
    try {
      expect(old.prepare('PRAGMA user_version').get()!.user_version).toBe(10)
      old.exec('ALTER TABLE cognitive_memory_v2_namespaces DROP COLUMN captured_event_hash; PRAGMA user_version=9')
    } finally {
      old.close()
    }
    const adapter = coreAdapter(f.data, f.runtime.address, async () => {
      throw new Error('legacy archive must not be recalled')
    })
    try {
      expect(adapter.shortTermAfterSeq(actor)).toBe(0)
      expect(adapter.archivePrefix(actor)).toBe(0)
      expect(adapter.inspectArchive(actor, 0, 1).archivePrefix).toBeNull()
      expect(f.head()).toBe(before)
      const projected = await adapter.project(
        { context: { character: { characterId: actor }, scene: { people: [] } }, continuation: false },
        AbortSignal.timeout(5000),
      )
      expect(projected.context.memories).toEqual([])
    } finally {
      await adapter.close()
    }
  })
  it.each(['v9-direct', 'partial-reported'] as const)(
    'holds an archive back while authorized rows are incomplete (%s)',
    async kind => {
      const f = await fixture(async () => empty, { directOnly: kind === 'v9-direct' })
      const id = brandId('character:claude', 'CharacterId')
      if (kind === 'partial-reported') await f.runtime.submit('蓝色的票在前门。')
      const first = f.head()
      if (kind === 'partial-reported') await f.runtime.submit('绿色的票在后门。')
      const before = f.head()
      const builder = coreAdapter(f.data, f.runtime.address, async input =>
        input.operation === 'build' ? built(input) : empty,
      )
      try {
        await builder.refresh([id], AbortSignal.timeout(5000), () => {})
        const archives = builder.snapshotArchives([id])
        const rows = ((archives[id] as WorldJsonObject).archive as WorldJsonObject).sources as Record<string, unknown>[]
        expect(rows.length).toBeGreaterThan(0)
        if (kind === 'partial-reported') {
          expect(rows.some(row => row.attribution !== undefined && Number(row.worldSeq) > first)).toBe(true)
          for (const row of rows) delete row.attribution
          builder.restoreArchives(archives, [id])
        } else {
          expect(
            rows.every(row => row.epistemicKind === 'direct_observation' || row.epistemicKind === 'observed_action'),
          ).toBe(true)
        }
      } finally {
        await builder.close()
      }
      const path = join(f.data, 'memory.sqlite')
      const file = join(f.data, 'memory-core', Buffer.from(id).toString('base64url') + '.json')
      const original = readFileSync(file, 'utf8')
      if (kind === 'v9-direct') {
        const { DatabaseSync } = await import('node:sqlite')
        const db = new DatabaseSync(path)
        try {
          db.exec('ALTER TABLE cognitive_memory_v2_namespaces DROP COLUMN captured_event_hash; PRAGMA user_version=9')
        } finally {
          db.close()
        }
      } else {
        const world = new WorldStore(join(f.data, 'world.sqlite'))
        const memory = new AuthorizedSourceStore(path, world)
        try {
          memory.reset(f.runtime.address, id)
          memory.synchronize(f.runtime.address, id, first, 'first')
          expect(memory.sources(f.runtime.address, id, first).length).toBeGreaterThan(0)
          expect(memory.watermark(f.runtime.address, id)?.capturedThroughSeq).toBe(first)
          expect(first).toBeLessThan(before)
        } finally {
          memory.close()
          world.close()
        }
      }
      const sync = vi.spyOn(AuthorizedSourceStore.prototype, 'synchronize')
      const run = vi.fn<CoreRunner>(async () => empty)
      const adapter = coreAdapter(f.data, f.runtime.address, run)
      try {
        expect(adapter.inspectArchive(id, 0, 1).archivePrefix).toBeNull()
        expect(adapter.shortTermAfterSeq(id)).toBe(0)
        expect(adapter.archivePrefix(id)).toBe(0)
        expect(adapter.snapshotAliases([id])).toHaveProperty(id)
        expect(adapter.snapshotArchives([id])).toEqual({})
        expect(sync).not.toHaveBeenCalled()
        expect(run).not.toHaveBeenCalled()
        expect(readFileSync(file, 'utf8')).toBe(original)
        if (kind === 'v9-direct') {
          const { DatabaseSync } = await import('node:sqlite')
          const unchanged = new DatabaseSync(path, { readOnly: true })
          try {
            expect(unchanged.prepare('PRAGMA user_version').get()?.user_version).toBe(9)
          } finally {
            unchanged.close()
          }
        } else {
          const corrupt = JSON.parse(original)
          corrupt.archive.sources[0].text = 'invalid known prefix'
          writeFileSync(file, JSON.stringify(corrupt))
          expect(() => adapter.inspectArchive(id, 0, 1)).toThrow('memory source prefix changed')
          writeFileSync(file, original)
        }
        const request = { context: { character: { characterId: id }, scene: { people: [] } }, continuation: false }
        const projected = await adapter.project(request, AbortSignal.timeout(5000))
        expect(projected.context.memories).toEqual([])
        expect(sync).toHaveBeenCalledTimes(1)
        expect(adapter.inspectArchive(id, 0, 1).archivePrefix).toBe(kind === 'v9-direct' ? before : null)
        expect(f.head()).toBe(before)
        const changed = JSON.parse(original)
        changed.archive.sources[0].text = 'changed authorized source'
        writeFileSync(file, JSON.stringify(changed))
        expect(() => adapter.inspectArchive(id, 0, 1)).toThrow('memory source prefix changed')
      } finally {
        await adapter.close()
      }
    },
  )

  it('inspects installed memory without catch-up, model work or world changes and rejects corrupt sources', async () => {
    let calls = 0
    const f = await fixture(async input => {
      calls++
      return input.operation === 'build' ? built(input) : empty
    })
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const actor = 'character:claude',
      before = f.head(),
      beforeCalls = calls
    const adapter = coreAdapter(f.data, f.runtime.address, async () => {
      throw new Error('inspection must not call Core')
    })
    const catchUp = vi.spyOn(AuthorizedSourceStore.prototype, 'synchronize')
    const receipt = vi.spyOn(AuthorizedSourceStore.prototype, 'catchUp')
    const snapshot = adapter.inspectArchive(actor, 0, 1)
    expect(snapshot.archivePrefix).toBe(before)
    expect(snapshot.sections.sources?.items).toHaveLength(1)
    expect(snapshot.sections.sources?.hasMore).toBe(true)
    expect(catchUp).not.toHaveBeenCalled()
    expect(receipt).not.toHaveBeenCalled()
    expect(f.head()).toBe(before)
    expect(calls).toBe(beforeCalls)
    const path = join(f.data, 'memory-core', Buffer.from(actor).toString('base64url') + '.json')
    const original = readFileSync(path, 'utf8'),
      cached = JSON.parse(original)
    cached.archive.sources[0].text = 'tampered'
    writeFileSync(path, JSON.stringify(cached))
    expect(() => adapter.inspectArchive(actor, 0, 1)).toThrow('source prefix changed')
    writeFileSync(path, original)
    await adapter.close()
  })
  it('snapshots authorized names without rebuilding unarchived sources and protects its aliases from callers', async () => {
    const f = await fixture(async () => empty)
    const adapter = coreAdapter(f.data, f.runtime.address, async () => empty)
    const seq = f.head(),
      actor = 'character:claude'
    const entry = {
      scope: { worldAddress: { ...f.runtime.address }, characterId: actor, asOfWorldSeq: seq },
      worldSeq: seq,
      people: [{ characterId: actor, name: 'Claude' }],
    }
    writeFileSync(join(f.data, 'memory-aliases.json'), JSON.stringify({ [actor]: [entry] }))
    const catchUp = vi.spyOn(AuthorizedSourceStore.prototype, 'synchronize')
    const first = adapter.snapshotAliases([actor])
    expect(first[actor]).toEqual([entry])
    expect(catchUp).not.toHaveBeenCalled()
    Object.assign((first[actor] as WorldJsonObject[])[0]!, { worldSeq: seq + 1 })
    expect(adapter.snapshotAliases([actor])[actor]).toEqual([entry])
    await adapter.close()
  })
  it.each(['role', 'future'] as const)('rejects %s identity seeds before snapshotting names', async kind => {
    const f = await fixture(async () => empty),
      actor = 'character:claude',
      seq = f.head()
    const entry = {
      scope: {
        worldAddress: { ...f.runtime.address },
        characterId: kind === 'role' ? 'character:gpt' : actor,
        asOfWorldSeq: kind === 'future' ? seq + 1 : seq,
      },
      worldSeq: seq,
      people: [],
    }
    writeFileSync(join(f.data, 'memory-aliases.json'), JSON.stringify({ [actor]: [entry] }))
    const adapter = coreAdapter(f.data, f.runtime.address, async () => empty)
    expect(() => adapter.snapshotAliases([actor])).toThrow('authorized world or prefix')
    await adapter.close()
  })
  it('defaults to Core, takes native only explicitly, and rejects a duplicate', () => {
    expect(parseHostLaunchArguments(['--memory-core']).memoryCore).toBe(true)
    expect(parseHostLaunchArguments([]).memoryCore).toBe(true)
    expect(parseHostLaunchArguments(['--memory-none']).memoryCore).toBeUndefined()
    expect(() => parseHostLaunchArguments(['--memory-core', '--memory-core'])).toThrow('once')
    expect(() => parseHostLaunchArguments(['--ollama'])).toThrow('unsupported host argument')
  })
  it('refuses to start default Core without fixed E5 assets, before creating the save directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-web-test-core-env-'))
    roots.push(root)
    const data = join(root, 'data'),
      options = {
        packPath: packFixture('prototype-g1'),
        dataDirectory: data,
        models: fakeModels('http://127.0.0.1:9/v1/chat/completions'),
        memoryCore: true,
      }
    vi.stubEnv('HCW_HINDSIGHT_PYTHON', join(root, 'missing-python.exe'))
    vi.stubEnv('HCW_HINDSIGHT_ONNX_DIR', join(root, 'no-e5'))
    try {
      await expect(createRuntimeWithCore(options)).rejects.toThrow('E5 资产不完整')
      expect(readdirSync(root)).not.toContain('data')
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('refreshes authorized prefixes without world events; core requests omit private activity and variables', async () => {
    const inputs: WorldJsonObject[] = []
    const run: CoreRunner = async input => {
      inputs.push(input)
      return input.operation === 'build' ? built(input) : empty
    }
    const f = await fixture(run),
      before = f.head()
    const state = await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    expect(f.head()).toBe(before)
    expect(state.busy).toBe(false)
    expect(JSON.stringify(state)).not.toContain('sourceHash')
    expect(inputs.filter(i => i.operation === 'build')).toHaveLength(4)
    for (const input of inputs)
      for (const source of input.sources as WorldJsonObject[])
        expect(source.characterId).toBe((input.scope as WorldJsonObject).characterId)
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    await adapter.project(
      {
        context: {
          character: { characterId: 'character:claude', name: 'Claude' },
          scene: { people: [] },
          stimulus: [],
          observations: [],
          selfObservations: [],
          activity: { private: 'private-answer' },
          knownStatus: [
            { key: 'money', label: '余额', holderId: 'character:claude', value: 'private-status', current: true },
          ],
        },
        continuation: false,
      },
      AbortSignal.timeout(2000),
    )
    const recall = inputs.at(-1)!
    expect(recall.operation).toBe('recall')
    expect(recall.deliveryMode).toBe('minimal')
    expect(JSON.stringify(recall.request)).not.toContain('private-answer')
    expect(JSON.stringify(recall.request)).not.toContain('private-status')
    expect(Object.keys(recall)).not.toContain('worldPath')
    await f.runtime.submit('早上好，今天打算做些什么？')
    expect(f.requests.length).toBeGreaterThan(0)
    expect(f.requests.every(r => Array.isArray((r.context as WorldJsonObject).memories))).toBe(true)
    expect(f.requests.every(r => !('canRecall' in r) && !('recallEvidence' in r))).toBe(true)
    // A restart reuses the same archives and restores only previously authorized identity entries.
    const restarted = coreAdapter(f.data, f.runtime.address, run)
    await restarted.refresh(['character:claude'], AbortSignal.timeout(2000), () => {})
    const refresh = inputs.at(-1)!
    expect(refresh.retainedPrefix).toBeDefined()
    expect(JSON.stringify(refresh.aliasHistory)).toContain('Claude')
  })
  it('rejects a cache from another character before asking Python', async () => {
    let calls = 0
    const run: CoreRunner = async input => {
      calls++
      return built(input)
    }
    const f = await fixture(run)
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const path = join(f.data, 'memory-core', Buffer.from('character:claude').toString('base64url') + '.json')
    const cached = JSON.parse(readFileSync(path, 'utf8'))
    cached.archive.scope.characterId = 'character:gpt'
    cached.index.scope.characterId = 'character:gpt'
    writeFileSync(path, JSON.stringify(cached))
    const before = calls
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    await expect(
      adapter.project(
        { context: { character: { characterId: 'character:claude' }, scene: { people: [] } }, continuation: false },
        AbortSignal.timeout(2000),
      ),
    ).rejects.toThrow('another role')
    expect(() => adapter.snapshotAliases(['character:claude'])).toThrow('another role')
    expect(calls).toBe(before)
  })
  it('rejects delivery references from another role even when the source ID exists', async () => {
    const run: CoreRunner = async input => {
      if (input.operation === 'build') return built(input)
      const source = ((input.archive as WorldJsonObject).sources as WorldJsonObject[])[0]!
      return {
        delivery: [{ text: 'wrong', sourceIds: [source.sourceId!] }],
        deliveryTrace: {
          delivered: [{ sourceRefs: [{ ...ref(source), characterId: 'character:gpt' }] }],
        },
      }
    }
    const f = await fixture(run)
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    await expect(
      adapter.project(
        { context: { character: { characterId: 'character:claude' }, scene: { people: [] } }, continuation: false },
        AbortSignal.timeout(2000),
      ),
    ).rejects.toThrow('authorized evidence')
  })
  it('delivers speech-supported cognition with partial evidence and rejects foreign excerpts', async () => {
    let foreign = false
    const run: CoreRunner = async input => {
      if (input.operation === 'build') return built(input)
      const source = ((input.archive as WorldJsonObject).sources as WorldJsonObject[])[0]!
      return {
        delivery: [
          {
            memoryId: 'cognition:example',
            memoryLevel: 'observation',
            text: '【本角色的可修正认识】两处说法有分歧。',
            sourceIds: [source.sourceId!],
            sourceTypes: ['reported_speech'],
            hasUnresolvedCounterEvidence: true,
            evidenceCoverage: { complete: false, included: 0, total: 2 },
            keyEvidence: foreign ? [{ sourceId: 'event:foreign', text: 'private' }] : [],
          },
        ],
        deliveryTrace: { delivered: [{ sourceRefs: [ref(source)] }] },
      }
    }
    const f = await fixture(run)
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    const request = {
      context: { character: { characterId: 'character:claude' }, scene: { people: [] } },
      continuation: false,
    }
    const projected = await adapter.project(request, AbortSignal.timeout(2000))
    expect((projected.context.memories as WorldJsonObject[])[0]!.hasUnresolvedCounterEvidence).toBe(true)
    foreign = true
    await expect(adapter.project(request, AbortSignal.timeout(2000))).rejects.toThrow('excerpt source is unauthorized')
  })
  it('reads one immutable archive across the short-term cutoff and recall, revalidating replacements', async () => {
    const run: CoreRunner = async input => (input.operation === 'build' ? built(input) : empty)
    const f = await fixture(run)
    await f.runtime.submit('请记住蓝色车票。')
    const actor = 'character:claude'
    const builder = coreAdapter(f.data, f.runtime.address, run)
    await builder.refresh([actor], AbortSignal.timeout(5000), () => {})
    await builder.close()
    const path = join(f.data, 'memory-core', Buffer.from(actor).toString('base64url') + '.json')
    const original = readFileSync(path, 'utf8')
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    const query = { context: { character: { characterId: actor }, scene: { people: [] } }, continuation: false }
    try {
      const parse = vi.spyOn(JSON, 'parse')
      adapter.shortTermAfterSeq(actor)
      await adapter.project(query, AbortSignal.timeout(5000))
      expect(parse.mock.calls.filter(([s]) => s === original)).toHaveLength(1)
      parse.mockRestore()
      const copy = adapter.snapshotArchives([actor])
      const source = (
        ((copy[actor] as WorldJsonObject).archive as WorldJsonObject).sources as Record<string, unknown>[]
      )[0]!
      source.text = 'detached'
      await adapter.project(query, AbortSignal.timeout(5000))
      const changed = JSON.parse(original)
      const beforeText = changed.archive.sources[0].text as string
      changed.archive.sources[0].text = 'x'.repeat(Buffer.byteLength(beforeText))
      expect(beforeText).not.toBe(changed.archive.sources[0].text)
      expect(Buffer.byteLength(JSON.stringify(changed))).toBe(Buffer.byteLength(original))
      writeFileSync(path + '.tmp', JSON.stringify(changed))
      renameSync(path + '.tmp', path)
      expect(() => adapter.snapshotAliases([actor])).toThrow('source prefix changed')
      await expect(adapter.project(query, AbortSignal.timeout(5000))).rejects.toThrow('source prefix changed')
    } finally {
      await adapter.close()
    }
  })

  it.each(['build', 'recall'])(
    'rejects a %s result after reset and same-head recapture during the await',
    async operation => {
      const f = await fixture(async () => empty)
      const started = Promise.withResolvers<void>()
      const gate = Promise.withResolvers<void>()
      const adapter = coreAdapter(f.data, f.runtime.address, async input => {
        if (input.operation === operation) {
          started.resolve()
          await gate.promise
        }
        return input.operation === 'build' ? built(input) : empty
      })
      const world = new WorldStore(join(f.data, 'world.sqlite'))
      const memory = new AuthorizedSourceStore(join(f.data, 'memory.sqlite'), world)
      const signal = AbortSignal.timeout(5000)
      const refresh = () => adapter.refresh([actor], signal, () => {})
      try {
        if (operation === 'recall') await refresh()
        const pending =
          operation === 'build'
            ? refresh()
            : adapter.project({ context: { character: { characterId: actor }, scene: { people: [] } } }, signal)
        await started.promise
        const epoch = memory.watermark(f.runtime.address, actor)!.memoryEpoch
        memory.reset(f.runtime.address, actor)
        memory.synchronize(f.runtime.address, actor, f.head(), 'recapture')
        expect(memory.watermark(f.runtime.address, actor)!.memoryEpoch).toBeGreaterThan(epoch)
        gate.resolve()
        await expect(pending).rejects.toThrow('memory task role epoch expired')
        if (operation === 'build') {
          expect(adapter.backgroundState().completed).toBe(0)
          expect(adapter.snapshotArchives([actor])).toEqual({})
        }
      } finally {
        gate.resolve()
        await adapter.close()
        memory.close()
        world.close()
      }
    },
  )

  it('replaces warm aliases when a same-prefix archive is restored, exchanged or removed', async () => {
    const f = await fixture(async () => empty)
    const adapter = coreAdapter(f.data, f.runtime.address, async input =>
      input.operation === 'build' ? built(input) : empty,
    )
    try {
      await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
      const archive = adapter.snapshotArchives([actor])[actor] as WorldJsonObject
      const scope = (archive.archive as WorldJsonObject).scope as WorldJsonObject
      const version = (name: string) => ({
        ...archive,
        aliasHistory: [
          {
            scope,
            worldSeq: scope.asOfWorldSeq!,
            people: [{ characterId: 'character:player', name }],
          },
        ],
      })
      const aliases = () => JSON.stringify(adapter.snapshotAliases([actor]))
      adapter.restoreArchives({ [actor]: version('old-name') }, [actor])
      expect(aliases()).toContain('old-name')
      await adapter.project(
        { context: { character: { characterId: actor }, scene: { people: [] } } },
        AbortSignal.timeout(5000),
      )
      const path = join(f.data, 'memory-core', Buffer.from(actor).toString('base64url') + '.json')
      writeFileSync(path + '.tmp', JSON.stringify(version('new-name')))
      renameSync(path + '.tmp', path)
      expect(aliases()).toContain('new-name')
      expect(aliases()).not.toContain('old-name')
      adapter.restoreArchives({ [actor]: version('restored') }, [actor])
      expect(aliases()).toContain('restored')
      expect(aliases()).not.toContain('new-name')
      adapter.restoreArchives({}, [actor])
      expect(aliases()).not.toContain('restored')
    } finally {
      await adapter.close()
    }
  })

  it.each(['reset', 'withdrawal'])('drops archive-only aliases from warm snapshots after %s', async mode => {
    const run: CoreRunner = async input => (input.operation === 'build' ? built(input) : empty)
    const f = await fixture(run)
    if (mode === 'withdrawal') await changeObservation(f, false)
    const warm = coreAdapter(f.data, f.runtime.address, run)
    try {
      await warm.refresh([actor], AbortSignal.timeout(5000), () => {})
      const archive = warm.snapshotArchives([actor])[actor] as WorldJsonObject
      const scope = (archive.archive as WorldJsonObject).scope as WorldJsonObject
      const entry = {
        scope,
        worldSeq: scope.asOfWorldSeq!,
        people: [{ characterId: 'character:player', name: 'archive-only' }],
      }
      warm.restoreArchives({ [actor]: { ...archive, aliasHistory: [entry] } }, [actor])
      expect(warm.snapshotAliases([actor])).toEqual({ [actor]: [entry] })

      if (mode === 'reset') {
        const world = new WorldStore(join(f.data, 'world.sqlite'))
        const memory = new AuthorizedSourceStore(join(f.data, 'memory.sqlite'), world)
        try {
          memory.reset(f.runtime.address, actor)
        } finally {
          memory.close()
          world.close()
        }
      } else await changeObservation(f, true)

      const cold = coreAdapter(f.data, f.runtime.address, run)
      try {
        const expected = cold.snapshotAliases([actor])
        expect(expected).toEqual({ [actor]: [] })
        expect(warm.snapshotAliases([actor])).toEqual(expected)
      } finally {
        await cold.close()
      }
    } finally {
      await warm.close()
    }
  })

  it('rechecks a warm cutoff when the role namespace is reset and recaptured at the same world head', async () => {
    const f = await fixture(async () => empty)
    const run: CoreRunner = async input => (input.operation === 'build' ? built(input) : empty)
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    const world = new WorldStore(join(f.data, 'world.sqlite'))
    const memory = new AuthorizedSourceStore(join(f.data, 'memory.sqlite'), world)
    try {
      const head = f.head()
      await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
      expect(adapter.archivePrefix(actor)).toBe(head)
      adapter.snapshotAliases([actor])
      const epoch = memory.watermark(f.runtime.address, actor)!.memoryEpoch
      expect(memory.reset(f.runtime.address, actor)).toBeGreaterThan(epoch)
      expect(adapter.archivePrefix(actor)).toBe(0)
      memory.synchronize(f.runtime.address, actor, head, 'recaptured')
      const rows = memory.sources(f.runtime.address, actor, head)
      expect(rows.length).toBeGreaterThan(0)
      const sources = vi.spyOn(AuthorizedSourceStore.prototype, 'sources')
      sources.mockReturnValue([{ ...rows[0]!, text: 'different capture' }, ...rows.slice(1)])
      expect(() => adapter.shortTermAfterSeq(actor)).toThrow('memory source prefix changed')
      expect(() => adapter.snapshotArchives([actor])).toThrow('memory source prefix changed')
      sources.mockRestore()
      expect(adapter.archivePrefix(actor)).toBe(head)
    } finally {
      memory.close()
      world.close()
      await adapter.close()
    }
  })

  it('keeps diagnostic recall rows proportional to delivered evidence, preserving alias recovery', async () => {
    const actor = 'character:claude'
    const extra = '旧观察'.repeat(5000)
    const f = await fixture(async () => empty)
    const run: CoreRunner = async input =>
      input.operation === 'build'
        ? built(input)
        : {
            ...empty,
            query: { mode: 'search', semanticQuery: extra, originalText: extra },
            baselineRetrieval: { rawScores: [{ explanation: extra }] },
            admission: { units: [{ reason: extra }] },
          }
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    try {
      await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
      await adapter.project(
        {
          context: {
            character: { characterId: actor, name: '甲' },
            scene: { people: [{ characterId: 'character:bob', name: '乙' }] },
            observations: [{ text: extra }],
          },
          continuation: false,
        },
        AbortSignal.timeout(5000),
      )
    } finally {
      await adapter.close()
    }
    const dir = join(f.data, 'memory-core')
    const line = readFileSync(join(dir, 'recall-trace.jsonl'), 'utf8').trim().split('\n').at(-1)!
    expect(Buffer.byteLength(line)).toBeLessThan(2000)
    expect(JSON.parse(line)).toMatchObject({ actor, status: 'core', result: { delivery: [] } })
    expect(JSON.parse(line).result.query).toEqual({
      mode: 'search',
      originalHash: hashWorldJson('core-memory/query', extra),
    })
    expect(line).not.toContain('旧观察')
    rmSync(join(dir, 'aliases.index'))
    const reopened = coreAdapter(f.data, f.runtime.address, run)
    try {
      expect(reopened.snapshotAliases([actor])[actor]).toEqual([
        expect.objectContaining({
          people: [
            { characterId: actor, name: '甲' },
            { characterId: 'character:bob', name: '乙' },
          ],
        }),
      ])
    } finally {
      await reopened.close()
    }
  })

  it('keeps installed evidence immutable for direct runners on every projection', async () => {
    const f = await fixture(async () => empty)
    const actor = 'character:claude'
    const archives: WorldJsonObject[] = []
    const run: CoreRunner = async input => {
      if (input.operation === 'build') return built(input)
      const archive = input.archive as WorldJsonObject
      archives.push(archive)
      expect(Object.isFrozen(archive)).toBe(true)
      expect(Object.isFrozen((archive.sources as WorldJsonObject[])[0])).toBe(true)
      expect(Object.isFrozen(input.index)).toBe(true)
      return empty
    }
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    const query = { context: { character: { characterId: actor }, scene: { people: [] } }, continuation: false }
    try {
      await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
      await adapter.project(query, AbortSignal.timeout(5000))
      await adapter.project(query, AbortSignal.timeout(5000))
      expect(archives).toHaveLength(2)
      expect(archives[0]).toBe(archives[1])
      const copy = adapter.snapshotArchives([actor])
      adapter.restoreArchives({}, [actor])
      expect(adapter.archivePrefix(actor)).toBe(0)
      adapter.restoreArchives(copy, [actor])
      await adapter.project(query, AbortSignal.timeout(5000))
      expect(archives[2]).not.toBe(archives[0])
    } finally {
      await adapter.close()
    }
  })

  it('accepts the widened delivery and still rejects exceeding its host budget', async () => {
    let count = 6
    const run: CoreRunner = async input => {
      if (input.operation === 'build') return built(input)
      const source = ((input.archive as WorldJsonObject).sources as WorldJsonObject[])[0]!
      return {
        delivery: Array.from({ length: count }, (_v, i) => ({ text: `证据 ${i}`, sourceIds: [source.sourceId!] })),
        deliveryTrace: { delivered: [{ sourceRefs: [ref(source)] }] },
      }
    }
    const f = await fixture(run)
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    const request = {
      context: { character: { characterId: 'character:claude' }, scene: { people: [] } },
      continuation: false,
    }
    expect((await adapter.project(request, AbortSignal.timeout(2000))).context.memories).toHaveLength(6)
    count = 7
    await expect(adapter.project(request, AbortSignal.timeout(2000))).rejects.toThrow('budget exceeded')
  })
  it('background maintenance stays separate from playing and can be explicitly cancelled', async () => {
    let entered!: () => void
    const started = new Promise<void>(done => {
      entered = done
    })
    const run: CoreRunner = async (input, signal) => {
      if (input.operation === 'recall') return empty
      return new Promise((_resolve, reject) => {
        entered()
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    const f = await fixture(run),
      before = f.head()
    const state = await f.runtime.refreshMemory()
    await started
    expect(state.busy).toBe(false)
    expect((await f.runtime.state()).memoryMaintenance!.running).toBe(2)
    await f.runtime.submit('整理期间的新经历，只在这个房间里说。')
    expect(f.head()).toBeGreaterThan(before)
    expect((await f.runtime.state()).busy).toBe(false)
    await f.runtime.cancelMemory()
    await f.runtime.waitForMemory()
    expect((await f.runtime.state()).memoryMaintenance!.cancelled).toBe(4)
    expect((await f.runtime.state()).error).toBe(false)
  })
  it('closing a game cancels unfinished builds without installing transient results', async () => {
    const started = new Set<string>(),
      cancelled = new Set<string>()
    const run: CoreRunner = async (input, signal) =>
      input.operation === 'recall'
        ? empty
        : new Promise((_resolve, reject) => {
            const actor = String((input.scope as WorldJsonObject).characterId)
            started.add(actor)
            signal.addEventListener(
              'abort',
              () => {
                cancelled.add(actor)
                reject(signal.reason)
              },
              { once: true },
            )
          })
    const f = await fixture(run)
    await f.runtime.submit('尚未安装记忆归档时，仍须保留这条已提交观察。')
    const before = f.head()
    await f.runtime.refreshMemory()
    await f.runtime.close()
    expect(started.size).toBeGreaterThan(0)
    expect(cancelled).toEqual(started)
    await expect(f.runtime.state()).rejects.toThrow('closed')
    expect(f.head()).toBe(before)
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    expect(adapter.archivePrefix('character:claude')).toBe(0)
    const rebuilt: WorldJsonObject[] = []
    const restarted = coreAdapter(f.data, f.runtime.address, async input => {
      rebuilt.push(input)
      return input.operation === 'build' ? built(input) : empty
    })
    await restarted.refresh(['character:claude'], AbortSignal.timeout(2000), () => {})
    const build = rebuilt.find(input => input.operation === 'build')!
    const sources = build.sources as WorldJsonObject[]
    expect(JSON.stringify(sources)).toContain('仍须保留这条已提交观察')
    expect(
      sources.every(source => source.characterId === 'character:claude' && Number.isSafeInteger(source.knownTick)),
    ).toBe(true)
    expect(restarted.archivePrefix('character:claude')).toBe(before)
    expect(f.head()).toBe(before)
  })
  it('keeps declared activity interaction usable while background builds are pending', async () => {
    const run: CoreRunner = async (input, signal) =>
      input.operation === 'recall'
        ? empty
        : new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          )
    const f = await fixture(run),
      before = f.head()
    await f.runtime.refreshMemory()
    const state = await f.runtime.state()
    const result = await f.runtime.activityAction({
      activityId: state.activity!.id as string | null,
      revision: Number(state.activity!.revision),
      operation: 'start',
      parameters: {},
      requestId: 'background-start',
    })
    expect(f.head()).toBeGreaterThan(before)
    expect((result.activity!.game as WorldJsonObject).active).toBe(true)
    expect(result.memoryMaintenance!.running).toBe(2)
    expect(result.busy).toBe(false)
    await f.runtime.cancelMemory()
    await f.runtime.waitForMemory()
  })
  it('reports a failed role snapshot and still starts other independent builds', async () => {
    const f = await fixture(async input => (input.operation === 'recall' ? empty : built(input)))
    const path = join(f.data, 'memory-core', Buffer.from('character:claude').toString('base64url') + '.json')
    writeFileSync(path, '{broken')
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const state = await f.runtime.state()
    expect(state.memoryMaintenance!.completed).toBe(3)
    expect(state.memoryMaintenance!.failed).toBe(1)
    expect(readFileSync(path, 'utf8')).toBe('{broken')
    const adapter = coreAdapter(f.data, f.runtime.address, async () => empty)
    await expect(
      adapter.project(
        { context: { character: { characterId: 'character:claude' } }, continuation: false },
        AbortSignal.timeout(2000),
      ),
    ).rejects.toThrow()
  })
  it('HTTP maintenance is authenticated and exposes no source archive in its response', async () => {
    let builds = 0
    const f = await fixture(async input => {
      if (input.operation === 'build') builds++
      return built(input)
    })
    const server = createHostServer(f.runtime, 'a'.repeat(64))
    servers.push(server)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    const url = `http://127.0.0.1:${address.port}/api/memory/refresh`
    expect((await fetch(url, { method: 'POST' })).status).toBe(401)
    expect(builds).toBe(0)
    expect((await fetch(url.replace('refresh', 'cancel'), { method: 'POST' })).status).toBe(401)
    const response = await fetch(url, { method: 'POST', headers: { 'x-playtest-token': 'a'.repeat(64) } })
    expect(response.status).toBe(200)
    await f.runtime.waitForMemory()
    expect(builds).toBe(4)
    expect(await response.text()).not.toContain('sourceHash')
  })
  // Memory bookkeeping consumes the original host request, never the model-only rendering.
  function hostRequest(data: string, actor?: string): WorldJsonObject {
    const rows = readFileSync(resolve(data, 'memory-core/model-trace.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line).request as WorldJsonObject)
    return rows.findLast(
      row => !actor || ((row.context as WorldJsonObject).character as WorldJsonObject).characterId === actor,
    )!
  }
  it('reflects once on sustained evidence, keeps the raw window and reuses that archive at compression', async () => {
    const f = await fixture(async () => empty)
    const path = join(f.data, 'world.sqlite')
    const store = new WorldStore(path),
      leases = new WriterLeaseService(path)
    let builds = 0
    const adapter = coreAdapter(
      f.data,
      f.runtime.address,
      async input => {
        if (input.operation !== 'build') return empty
        builds++
        return built(input)
      },
      { triggerTokens: 170000, compactTokens: 120000, minimumRecentTokens: 0 },
    )
    const query = { context: { character: { characterId: actor }, scene: { people: [] } }, continuation: false }
    const run = async () => {
      await adapter.project(query, AbortSignal.timeout(5000))
      adapter.startPending()
      await adapter.waitForBackground()
    }
    try {
      for (let i = 0; i < 8; i++) {
        await executeWorldRound({ store, leases, address: f.runtime.address, owner: 'reflect:' + i }, () => ({
          authority: { source: 'test' },
          events: [
            {
              eventType: 'observation.upsert',
              eventVersion: 1,
              data: {
                id: 'experience' + i,
                value: {
                  observerId: actor,
                  content: {
                    eventNotice: '第' + i + '晚，二人轮流核对标星记录并及时发现遗漏。暮宁记下了当晚实际发生的情况。',
                  },
                },
              },
            },
          ],
        }))
      }
      await run()
      const prefix = adapter.archivePrefix(actor)
      expect(prefix).toBeGreaterThan(0)
      expect(adapter.shortTermAfterSeq(actor)).toBe(0)
      await run()
      expect(builds).toBe(1)
      adapter.startRefresh([actor], prefix)
      await adapter.waitForBackground()
      expect(adapter.shortTermAfterSeq(actor)).toBe(prefix)
      expect(builds).toBe(1)
    } finally {
      await adapter.close()
      leases.close()
      store.close()
    }
  })
  it('keeps more than eight rounds of observations and self expressions without maintenance', async () => {
    let builds = 0
    const f = await fixture(
      async input => {
        builds++
        return built(input)
      },
      { publish: true },
    )
    // Own accepted speech is shown once as self history, so observed rows need more rounds to pass the old cap.
    for (let i = 0; i < 18; i++) await f.runtime.submit(i === 0 ? '记住私下的安排：银杏电台。' : `继续闲聊第 ${i} 次。`)
    const requests = f.requests.filter(
      r => ((r.context as WorldJsonObject).character as WorldJsonObject).characterId === 'character:claude',
    )
    const context = requests.at(-1)!.context as WorldJsonObject
    expect((context.history as WorldJsonObject[]).filter(row => row.kind === 'observed').length).toBeGreaterThan(16)
    expect((context.history as WorldJsonObject[]).filter(row => row.kind === 'self').length).toBeGreaterThan(8)
    expect(JSON.stringify(context.history)).toContain('银杏电台')
    expect(builds).toBe(0)
  }, 120_000) // Eighteen published rounds exercise growing SQLite-backed history.
  it('queues at the estimated token threshold, archives a complete early prefix and keeps its newer tail', async () => {
    const inputs: WorldJsonObject[] = []
    const run: CoreRunner = async input => {
      inputs.push(input)
      return input.operation === 'build' ? built(input) : empty
    }
    const f = await fixture(run, {
      publish: true,
      memoryContextBudget: { triggerTokens: 200_000, compactTokens: 150_000, minimumRecentTokens: 0 },
    })
    await f.runtime.submit('第一条。')
    await f.runtime.submit('第二条。')
    const request = hostRequest(f.data, 'character:claude')
    const adapter = coreAdapter(f.data, f.runtime.address, run, {
      triggerTokens: 200_000,
      compactTokens: 150_000,
      minimumRecentTokens: 0,
    })
    expect(DEFAULT_MEMORY_CONTEXT_BUDGET.triggerTokens).toBe(170_000)
    // Two complete event groups approximate a 150k older prefix and a 50k newer tail.
    const seqs = (request.context as WorldJsonObject).observations as WorldJsonObject[]
    const earlier = Number(seqs[0]!.sourceSeq),
      later = Number(seqs.at(-1)!.sourceSeq)
    const input = {
      context: {
        ...(request.context as WorldJsonObject),
        observations: [
          { sourceSeq: earlier, text: '旧'.repeat(149_800) },
          { sourceSeq: later, text: '新'.repeat(50_000) },
        ],
        selfObservations: [],
      },
      continuation: false,
    }
    adapter.observeContext(input, 'x'.repeat(3 * (200_000 - 513)))
    expect(adapter.hasPendingCompaction).toBe(false)
    adapter.observeContext(input, 'x'.repeat(3 * (200_000 - 512)))
    expect(adapter.hasPendingCompaction).toBe(true)
    expect(adapter.archivePrefix('character:claude')).toBe(0)
    const before = f.head()
    await adapter.compactPending(AbortSignal.timeout(2000), () => {})
    expect(f.head()).toBe(before)
    expect(adapter.archivePrefix('character:claude')).toBe(earlier)
    expect(adapter.hasPendingCompaction).toBe(false)
    const build = inputs.at(-1)!
    expect((build.scope as WorldJsonObject).asOfWorldSeq).toBe(earlier)
    expect((build.sources as WorldJsonObject[]).every(source => Number(source.worldSeq) <= earlier)).toBe(true)
    await f.runtime.submit('继续。')
    const tail = (hostRequest(f.data, 'character:claude').context as WorldJsonObject).observations as WorldJsonObject[]
    expect(tail.every(record => Number(record.sourceSeq) > earlier)).toBe(true)
    expect(tail.some(record => Number(record.sourceSeq) === later)).toBe(true)
    const recall = inputs.find(i => i.operation === 'recall')!
    expect(recall.deliveryBudget).toEqual(MEMORY_DELIVERY_BUDGET)
    expect(estimateContextTokens('中文abc')).toBe(3)
  })
  it('counts eligible source groups before choosing between replay and compaction', async () => {
    const f = await fixture(async () => empty)
    const first = { sourceSeq: 1, text: '经历'.repeat(200) }
    const self = { sourceSeq: 1, text: '自己的行动'.repeat(50) }
    const newest = { sourceSeq: 2, text: '仍在发生'.repeat(250) }
    const size = (row: typeof first) => estimateContextTokens(JSON.stringify(row))
    const batch = size(first) + size(self)
    const check = async (current: number, target: number, input = 4000, capacity = 4000, pending = false) => {
      const adapter = coreAdapter(f.data, f.runtime.address, async () => empty, {
        triggerTokens: 5000,
        compactTokens: target,
      })
      const currentWindow = { inputTokens: current, selected: false }
      try {
        const request = {
          continuation: false,
          context: {
            character: { characterId: 'character:claude' },
            observations: [first, newest],
            selfObservations: [self],
          },
        }
        const providerWindow = { inputTokens: input, inputCapacity: capacity }
        if (pending) adapter.observeContext({ ...request, providerWindow }, '')
        adapter.observeContext({ ...request, providerWindow: { ...providerWindow, currentWindow } }, '')
        return [currentWindow.selected, adapter.hasPendingCompaction]
      } finally {
        await adapter.close()
      }
    }
    // Even a large last group is not available. The two records at seq 1 count together.
    expect(await check(3000, batch + 1)).toEqual([true, false])
    expect(await check(3000, batch)).toEqual([false, true])
    // An existing background task must not disable local budget relief or get cancelled.
    expect(await check(3000, batch + 1, 4000, 4000, true)).toEqual([true, true])
    // A large fresh window still needs a small batch.
    expect(await check(4000 - 512, batch + 1)).toEqual([false, true])
    expect(await check(3000, batch + 1, 5000 - 513, 9000)).toEqual([false, false])
    expect(await check(3000, batch + 1, 5000 - 512, 9000)).toEqual([true, false])
  })
  it('does not advance the short-term boundary on failed, cancelled or incomplete builds', async () => {
    let mode: 'fail' | 'cancel' | 'incomplete' | 'ok' = 'fail'
    const controller = new AbortController()
    const run: CoreRunner = async input => {
      if (mode === 'fail') throw new Error('fixture failure')
      if (mode === 'cancel') controller.abort()
      if (mode === 'incomplete')
        return built({ ...input, scope: { ...(input.scope as WorldJsonObject), asOfWorldSeq: 0 }, sources: [] })
      return built(input)
    }
    const f = await fixture(run)
    await f.runtime.submit('第一条。')
    await f.runtime.submit('第二条。')
    const request = hostRequest(f.data)
    const adapter = coreAdapter(f.data, f.runtime.address, run, { triggerTokens: 1000, compactTokens: 100 })
    adapter.observeContext({ context: request.context as WorldJsonObject, continuation: false }, '旧'.repeat(1000))
    expect(adapter.hasPendingCompaction).toBe(true)
    await expect(adapter.compactPending(AbortSignal.timeout(2000), () => {})).rejects.toThrow('fixture failure')
    adapter.observeContext({ context: request.context as WorldJsonObject, continuation: false }, '旧'.repeat(1000))
    mode = 'incomplete'
    await expect(adapter.compactPending(AbortSignal.timeout(2000), () => {})).rejects.toThrow('requested prefix')
    adapter.observeContext({ context: request.context as WorldJsonObject, continuation: false }, '旧'.repeat(1000))
    mode = 'cancel'
    await expect(adapter.compactPending(controller.signal, () => {})).rejects.toThrow()
    expect(
      adapter.archivePrefix(String(((request.context as WorldJsonObject).character as WorldJsonObject).characterId)),
    ).toBe(0)
    expect(adapter.hasPendingCompaction).toBe(false)
    adapter.observeContext({ context: request.context as WorldJsonObject, continuation: false }, '旧'.repeat(1000))
    mode = 'ok'
    await adapter.compactPending(AbortSignal.timeout(2000), () => {})
    expect(
      adapter.archivePrefix(String(((request.context as WorldJsonObject).character as WorldJsonObject).characterId)),
    ).toBeGreaterThan(0)
  })
  it('reports local model capacity without blaming a plugin or exposing the rejected prompt', async () => {
    const f = await fixture(async input => (input.operation === 'recall' ? empty : built(input)), { model: 'gpt-4' })
    const before = f.head()
    const state = await f.runtime.submit('容量测试标记' + '云'.repeat(1980))
    expect(f.head()).toBeGreaterThan(before)
    expect(state.error).toBe(true)
    expect(state.debug.lastProviderCall).toMatchObject({ status: 'failed', httpAttempts: 0 })
    expect(f.bodies).toHaveLength(0)
    expect(state.notice).toContain('玩家输入已提交')
    expect(state.notice).toContain('上下文容量')
    expect(state.notice).not.toMatch(/停用|插件|容量测试标记|HTTP/u)
  })
  it('measures automatic compaction from the complete provider request in a real Host turn', async () => {
    const f = await fixture(async input => (input.operation === 'recall' ? empty : built(input)), {
      memoryContextBudget: { triggerTokens: 1000, compactTokens: 100 },
      publish: true,
    })
    await f.runtime.submit('你们简单回应一句就好。')
    await f.runtime.waitForMemory()
    const queued = readFileSync(join(f.data, 'memory-core', 'compaction-trace.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
      .filter(row => row.status === 'queued')
    expect(queued.length).toBeGreaterThan(0)
    for (const row of queued) {
      const estimates = f.bodies.flatMap((body, index) => {
        const context = f.requests[index]!.context as WorldJsonObject
        return (context.character as WorldJsonObject).characterId === row.actor
          ? [estimateContextTokens(body) + 512]
          : []
      })
      expect(estimates).toContain(row.estimatedPromptTokens)
    }
    expect(f.bodies.join('')).not.toContain('providerWindow')
  })
  it('automatic compaction is detached from the turn and leaves the game usable', async () => {
    let entered!: () => void
    const started = new Promise<void>(done => {
      entered = done
    })
    let release!: () => void
    const gate = new Promise<void>(done => {
      release = done
    })
    let buildInput: WorldJsonObject | undefined
    const run: CoreRunner = async (input, signal) => {
      if (input.operation === 'recall') return empty
      buildInput = input
      entered()
      await Promise.race([
        gate,
        new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
      ])
      return built(input)
    }
    const f = await fixture(run, { memoryContextBudget: { triggerTokens: 1000, compactTokens: 100 }, publish: true })
    await f.runtime.submit('你们简单回应一句就好。')
    await started
    expect((await f.runtime.state()).busy).toBe(false)
    expect(Number((buildInput!.scope as WorldJsonObject).asOfWorldSeq)).toBeLessThan(f.head())
    const before = f.head()
    await f.runtime.submit('后台整理时我仍然能说话。')
    expect(f.head()).toBeGreaterThan(before)
    await f.runtime.cancelMemory()
    release()
    await f.runtime.waitForMemory()
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    expect(adapter.archivePrefix(String((buildInput!.scope as WorldJsonObject).characterId))).toBe(0)
  })
  it('freezes queued roles immediately, installs independent successes and keeps post-freeze events raw', async () => {
    const inputs: WorldJsonObject[] = []
    let release!: () => void
    const gate = new Promise<void>(done => {
      release = done
    })
    let active = 0,
      peak = 0
    const run: CoreRunner = async input => {
      if (input.operation === 'recall') return empty
      inputs.push(input)
      active++
      peak = Math.max(peak, active)
      try {
        await gate
        if ((input.scope as WorldJsonObject).characterId === 'character:glm') throw Error('fixture build failed')
        return built(input)
      } finally {
        active--
      }
    }
    const f = await fixture(run, { publish: true })
    const frozen = f.head()
    await f.runtime.refreshMemory()
    await vi.waitFor(() => expect(inputs).toHaveLength(2))
    await f.runtime.submit('冻结之后的新暗号：紫杉七号。')
    const liveHead = f.head()
    expect(liveHead).toBeGreaterThan(frozen)
    release()
    await f.runtime.waitForMemory()
    expect(inputs).toHaveLength(4)
    expect(peak).toBe(2)
    for (const input of inputs) {
      expect((input.scope as WorldJsonObject).asOfWorldSeq).toBe(frozen)
      expect(JSON.stringify(input)).not.toContain('紫杉七号')
      expect(
        (input.sources as WorldJsonObject[]).every(
          s => s.characterId === (input.scope as WorldJsonObject).characterId && Number(s.worldSeq) <= frozen,
        ),
      ).toBe(true)
    }
    const adapter = coreAdapter(f.data, f.runtime.address, run)
    expect(adapter.archivePrefix('character:claude')).toBe(frozen)
    expect(adapter.archivePrefix('character:glm')).toBe(0)
    expect((await f.runtime.state()).memoryMaintenance!.failed).toBe(1)
    expect((await f.runtime.state()).error).toBe(false)
    await f.runtime.submit('我们继续，刚才的新暗号还记得吗？')
    const context = f.requests.findLast(
      r => ((r.context as WorldJsonObject).character as WorldJsonObject).characterId === 'character:claude',
    )!.context as WorldJsonObject
    expect(JSON.stringify(context.history)).toContain('紫杉七号')
  })
  it('discards an older late result rather than replacing a newer archive', async () => {
    const gates = new Map<number, () => void>()
    const f = await fixture(async input => (input.operation === 'recall' ? empty : built(input)))
    const adapter = coreAdapter(f.data, f.runtime.address, async input => {
      const prefix = Number((input.scope as WorldJsonObject).asOfWorldSeq)
      await new Promise<void>(done => {
        gates.set(prefix, done)
      })
      return built(input)
    })
    const older = f.head()
    adapter.startRefresh(['character:claude'])
    await f.runtime.submit('这是更晚的一条。')
    const newer = f.head()
    adapter.startRefresh(['character:claude'])
    await vi.waitFor(() => expect(gates.size).toBe(2))
    gates.get(newer)!()
    await vi.waitFor(() => expect(adapter.archivePrefix('character:claude')).toBe(newer))
    gates.get(older)!()
    await adapter.waitForBackground()
    expect(adapter.archivePrefix('character:claude')).toBe(newer)
    expect(adapter.backgroundState().discarded).toBe(1)
    await adapter.close()
  })
  it('archive advancement during foreground recall does not invalidate that authorized turn', async () => {
    const f = await fixture(async input => (input.operation === 'recall' ? empty : built(input)), { publish: true })
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    await f.runtime.submit('旧档案之后的内容。')
    const context = f.requests.at(-1)!.context as WorldJsonObject
    const request = { context, continuation: false }
    const adapter = coreAdapter(
      f.data,
      f.runtime.address,
      async input => (input.operation === 'recall' ? empty : built(input)),
      { triggerTokens: 1000, compactTokens: 100 },
    )
    // The already prepared foreground context predates this successful install.
    await adapter.refresh(
      [String((context.character as WorldJsonObject).characterId)],
      AbortSignal.timeout(2000),
      () => {},
    )
    expect(() => adapter.observeContext(request, 'x'.repeat(10_000))).not.toThrow()
    expect(adapter.hasPendingCompaction).toBe(false)
  })
})

it('charges the serialized memory delivery in Unicode code points including the exact 1000 boundary', async () => {
  const f = await fixture(async () => empty)
  const actor = 'character:claude'
  let extra = ''
  let delivered: WorldJsonObject[] = []
  const run: CoreRunner = async input => {
    if (input.operation === 'build') return built(input)
    const source = ((input.archive as WorldJsonObject).sources as WorldJsonObject[])[0]!
    const item = { text: '车票 English ' + '🗝'.repeat(650), sourceIds: [source.sourceId!] }
    item.text += '票'.repeat(1000 - [...JSON.stringify([item])].length) + extra
    delivered = [item]
    return { delivery: delivered, deliveryTrace: { delivered: [{ sourceRefs: [ref(source)] }] } }
  }
  const adapter = coreAdapter(
    f.data,
    f.runtime.address,
    run,
    DEFAULT_MEMORY_CONTEXT_BUDGET,
    {},
    { maxItems: 1, maxJsonChars: 1000 },
  )
  const request = { context: { character: { characterId: actor }, scene: { people: [] } }, continuation: false }
  try {
    await adapter.refresh([actor], AbortSignal.timeout(5000), () => {})
    const projected = await adapter.project(request, AbortSignal.timeout(5000))
    expect([...JSON.stringify(delivered)]).toHaveLength(1000)
    expect(JSON.stringify(delivered).length).toBeGreaterThan(1000)
    expect(projected.context.memories).toEqual(delivered)
    extra = '🗝'
    await expect(adapter.project(request, AbortSignal.timeout(5000))).rejects.toThrow('memory delivery budget exceeded')
    expect([...JSON.stringify(delivered)]).toHaveLength(1001)
  } finally {
    await adapter.close()
  }
})

it('delivers the configured recall budget to Core while preserving authorized evidence checks', async () => {
  const { playSettings } = await import('../../apps/host/src/play-settings.ts')
  const inputs: WorldJsonObject[] = []
  const run: CoreRunner = async input => {
    inputs.push(input)
    return input.operation === 'build' ? built(input) : empty
  }
  const f = await fixture(run, { playSettings: playSettings({ memoryMaxItems: 2, memoryMaxJsonChars: 3000 }) })
  await f.runtime.submit('你好。')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  await f.runtime.submit('继续。')
  expect(inputs.filter(input => input.operation === 'recall').length).toBeGreaterThan(0)
  for (const input of inputs.filter(input => input.operation === 'recall'))
    expect(input.deliveryBudget).toEqual({ maxItems: 2, maxJsonChars: 3000 })
})
it("uses each character's own memory runner for recall and build", async () => {
  const a: WorldJsonObject[] = [],
    b: WorldJsonObject[] = []
  const runner =
    (inputs: WorldJsonObject[]): CoreRunner =>
    async input => {
      inputs.push(input)
      return input.operation === 'build' ? built(input) : empty
    }
  const f = await fixture(runner(b))
  const own = runner(a)
  const adapter = coreAdapter(f.data, f.runtime.address, runner(b), undefined, {
    run: runner(b),
    runFor: actor => (actor === 'character:claude' ? { recall: own, build: own } : undefined),
  })
  await adapter.refresh(['character:claude', 'character:gpt'], AbortSignal.timeout(5000), () => {})
  await adapter.project(
    {
      context: {
        character: { characterId: 'character:claude', name: 'Claude' },
        scene: { people: [] },
        stimulus: [],
        observations: [],
        selfObservations: [],
      },
      continuation: false,
    },
    AbortSignal.timeout(2000),
  )
  expect(a.map(input => input.operation).sort()).toEqual(['build', 'recall'])
  const actorOf = (input: WorldJsonObject) =>
    String(((input.scope ?? (input.archive as WorldJsonObject).scope) as WorldJsonObject).characterId)
  expect(a.map(actorOf)).toEqual(['character:claude', 'character:claude'])
  expect(b.map(actorOf)).not.toContain('character:claude')
  expect(b.map(actorOf)).toContain('character:gpt')
})
it('starts one Core runner per distinct memory model and never writes a key to the data directory', async () => {
  const data = mkdtempSync(join(tmpdir(), 'memory-web-test-'))
  roots.push(data)
  const provider = createChatServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decision: 'abstain' }) } }] }))
    })
  })
  servers.push(provider)
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const port = (provider.address() as { port: number }).port,
    endpoint = `http://127.0.0.1:${port}/v1/chat/completions`
  const groups: { env: Record<string, string>; inputs: WorldJsonObject[]; closed: boolean }[] = []
  const strong = { protocol: 'openai' as const, endpoint, model: 'strong', apiKey: 'MEMORY_KEY_STRONG' }
  const runtime = await createRuntimeWithCore({
    dataDirectory: data,
    packPath: packFixture('ai-girls-hosted-guess'),
    memoryCore: true,
    models: {
      ...fakeModels(endpoint, 'openai', 'fixture', 'MEMORY_KEY_BASE'),
      characters: {
        'character:claude': { decision: strong, memory: strong },
        'character:gpt': {
          decision: strong,
          memory: { protocol: 'openai', endpoint, model: 'fixture', apiKey: 'MEMORY_KEY_BASE' },
        },
      },
    },
    memoryCoreRunners: env => {
      const group = { env: env as Record<string, string>, inputs: [] as WorldJsonObject[], closed: false }
      groups.push(group)
      const run: CoreRunner = async input => {
        group.inputs.push(input)
        return input.operation === 'build' ? built(input) : empty
      }
      return {
        recall: run,
        build: run,
        close: async () => {
          group.closed = true
        },
      }
    },
  })
  runtimes.push(runtime)
  expect(groups).toHaveLength(2)
  const [base, own] = [
    groups.find(g => g.env.HCW_LOCAL_MODEL === 'fixture')!,
    groups.find(g => g.env.HCW_LOCAL_MODEL === 'strong')!,
  ]
  expect(base.env).toMatchObject({
    HCW_LOCAL_ENDPOINT: endpoint,
    HCW_MODEL_PROTOCOL: 'openai',
    HCW_LOCAL_API_KEY: 'MEMORY_KEY_BASE',
  })
  expect(own.env).toMatchObject({ HCW_LOCAL_API_KEY: 'MEMORY_KEY_STRONG' })
  expect(base.env.HCW_HINDSIGHT_UTILITY_ATTEMPTS).toBe(own.env.HCW_HINDSIGHT_UTILITY_ATTEMPTS)
  await runtime.submit('你好。')
  await runtime.refreshMemory()
  await runtime.waitForMemory()
  const actors = (g: typeof base) => g.inputs.map(input => String((input.scope as WorldJsonObject).characterId))
  expect(actors(own)).toEqual(['character:claude'])
  expect(actors(base)).toContain('character:gpt')
  expect(actors(base)).not.toContain('character:claude')
  await runtime.close()
  runtimes.splice(runtimes.indexOf(runtime), 1)
  expect(groups.every(g => g.closed)).toBe(true)
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
    )
  for (const file of files(data)) expect(readFileSync(file).toString('latin1')).not.toMatch(/MEMORY_KEY_/)
})

const actor = brandId('character:claude', 'CharacterId')
async function changeObservation(f: Awaited<ReturnType<typeof fixture>>, remove: boolean) {
  const path = join(f.data, 'world.sqlite')
  const store = new WorldStore(path),
    leases = new WriterLeaseService(path)
  const address = f.runtime.address
  const head = store.head(address)
  const owner = 'test:' + head.headSeq
  const lease = leases.acquire(address, owner)
  try {
    const value = {
      observerId: actor,
      content: {
        status: 'accepted',
        actorId: 'character:player',
        actionType: 'speak',
        speech: { characterId: 'character:player', text: 'PRIVATE_HTTP_MARKER' },
      },
    }
    await store.commitRound({
      address,
      transactionId: brandId(owner, 'TransactionId'),
      roundId: brandId(owner, 'InteractionRoundId'),
      correlationId: owner,
      expectedHeadSeq: head.headSeq,
      expectedTick: head.tick,
      nextTick: head.tick + 1,
      writerFencingToken: lease.fencingToken,
      outbox: [],
      events: [
        {
          eventType: remove ? 'observation.remove' : 'observation.upsert',
          eventVersion: 1,
          data: { id: 'test:private', ...(remove ? {} : { value }) },
        },
        { eventType: 'world.tick-advanced', eventVersion: 1, data: { tick: head.tick + 1 } },
      ],
    })
    return head.headSeq + 1
  } finally {
    leases.release(address, owner, lease.fencingToken)
    leases.close()
    store.close()
  }
}

it('withdraws a cached source from the archive, incremental reader and entire HTTP body', async () => {
  const run: CoreRunner = async input => (input.operation === 'build' ? built(input) : empty)
  const f = await fixture(run)
  const reader = createWorldReader(join(f.data, 'world.sqlite'), f.runtime.address)
  const seq = await changeObservation(f, false)
  const epoch = reader.sourceStatus().epoch
  await f.runtime.submit('Before')
  expect(f.bodies.join('')).toContain('PRIVATE_HTTP_MARKER')
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const adapter = coreAdapter(f.data, f.runtime.address, run)
  try {
    expect(adapter.archivePrefix(actor)).toBeGreaterThanOrEqual(seq)
    const other = 'character:gpt'
    const warm = adapter.snapshotArchives([actor, other])
    expect(JSON.stringify(warm[actor])).toContain('PRIVATE_HTTP_MARKER')
    expect(warm[other]).toBeDefined()
    expect(JSON.stringify(warm[other])).not.toContain('PRIVATE_HTTP_MARKER')
    adapter.snapshotAliases([actor, other])
    const prior = reader.sourceDelta(actor, f.head(), 0, 0)
    const through = f.head()
    const history = reader.readEvents(0, through, ['action.resolved', 'character.moved', 'status.updated'])
    expect(history.length).toBeGreaterThan(0)
    await changeObservation(f, true)
    expect(reader.readEvents(0, f.head(), ['action.resolved', 'character.moved', 'status.updated'])).toEqual(history)
    expect(adapter.archivePrefix(actor)).toBe(0)
    expect(adapter.snapshotArchives([other, actor])).toEqual({ [other]: warm[other] })
    expect(adapter.shortTermAfterSeq(actor)).toBe(0)
    expect(JSON.stringify(reader.characterObservations(actor, seq))).not.toContain('PRIVATE_HTTP_MARKER')
    const current = reader.sourceDelta(actor, f.head(), through, prior.epoch)
    expect(current.start).toBe(0)
    expect(JSON.stringify(current.sources)).not.toContain('PRIVATE_HTTP_MARKER')
    expect(reader.sourceStatus().epoch).toBe(epoch)
    f.bodies.length = 0
    await f.runtime.submit('After')
    expect(f.bodies.some(body => body.includes(actor))).toBe(true)
    expect(f.bodies.join('')).not.toContain('PRIVATE_HTTP_MARKER')
  } finally {
    await adapter.close()
  }
})

it.each(['takeover', 'withdrawal'])('blocks a late archive install after %s', async mode => {
  const f = await fixture(async () => empty)
  await changeObservation(f, false)
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const adapter = coreAdapter(f.data, f.runtime.address, async input => {
    started.resolve()
    await gate.promise
    return built(input)
  })
  try {
    adapter.startRefresh([actor])
    await started.promise
    if (mode === 'withdrawal') await changeObservation(f, true)
    else {
      const store = new WorldStore(join(f.data, 'world.sqlite'))
      try {
        store.takeControl(f.runtime.address)
      } finally {
        store.close()
      }
    }
    gate.resolve()
    await adapter.waitForBackground()
    expect(adapter.backgroundState().completed).toBe(0)
    expect(
      readdirSync(join(f.data, 'memory-core')).filter(file => file.endsWith('.json') || file.endsWith('.tmp')),
    ).toEqual([])
  } finally {
    gate.resolve()
    await adapter.close()
  }
})

it.each([false, true])(
  'rechecks the original source prefix before dispatch of a waiting recall (withdrawal=%s)',
  async withdrawal => {
    const f = await fixture(async () => empty)
    if (withdrawal) await changeObservation(f, false)
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const seen: string[] = []
    const groups = coreRunnerGroups(f.data, () => ({
      build: async input => built(input),
      recall: async input => {
        const scope = (input.archive as WorldJsonObject).scope as WorldJsonObject
        seen.push(String(scope.characterId))
        started.resolve()
        await gate.promise
        return empty
      },
    }))
    const runners = groups.runnersFor({ protocol: 'openai', endpoint: 'http://127.0.0.1', model: 'fixture' })
    const adapter = coreAdapter(f.data, f.runtime.address, runners.recall, undefined, { run: runners.build })
    const signal = AbortSignal.timeout(5000)
    const project = (characterId: string) =>
      adapter.project({ context: { character: { characterId }, scene: { people: [] } }, continuation: false }, signal)
    try {
      await adapter.refresh(['character:gpt', actor], signal, () => {})
      const first = project('character:gpt')
      await started.promise
      const results = Promise.allSettled([first, project(actor)])
      await changeObservation(f, withdrawal)
      const beforeRelease = [...seen]
      gate.resolve()
      const [active, waiting] = await results
      expect(beforeRelease).toEqual(['character:gpt'])
      expect(active.status).toBe('fulfilled')
      if (withdrawal) {
        expect(waiting).toMatchObject({ status: 'rejected', reason: new Error('memory source revoked') })
        expect(seen).toEqual(['character:gpt'])
      } else {
        expect(waiting.status).toBe('fulfilled')
        expect(seen).toEqual(['character:gpt', actor])
      }
    } finally {
      gate.resolve()
      await adapter.close()
      await groups.close()
    }
  },
)

it('does not send the pending HTTP request when the grant expires during recall', async () => {
  let withdrawn = false
  const run: CoreRunner = async input => {
    if (input.operation === 'build') return built(input)
    if (!withdrawn && JSON.stringify(input).includes('PRIVATE_HTTP_MARKER')) {
      await changeObservation(f, true)
      withdrawn = true
    }
    return empty
  }
  const f = await fixture(run)
  await changeObservation(f, false)
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  await f.runtime.submit('Recall')
  expect(withdrawn).toBe(true)
  expect(f.bodies.join('')).not.toContain('PRIVATE_HTTP_MARKER')
})

it.each(['Core 记忆处理超时。', 'Core 记忆 worker 意外退出（1）。'])(
  '召回中断时继续当前回合并提示降级 %s',
  async message => {
    const f = await fixture(async input => {
      if (input.operation === 'build') return built(input)
      throw new Error(message)
    })
    await f.runtime.refreshMemory()
    await f.runtime.waitForMemory()
    const before = f.head()
    const state = await f.runtime.submit('还在吗？')
    expect(f.head()).toBeGreaterThan(before)
    expect(f.requests.length).toBeGreaterThan(0)
    expect(state.playerFeedback?.message).toContain('本轮长期记忆召回')
    expect(state.playerFeedback?.message).not.toContain('worker')
  },
)
it('首次回填别名后不再解析旧日志，轮转保留上一份，角色档案显式校验版本', async () => {
  const f = await fixture(async input => (input.operation === 'build' ? built(input) : empty))
  const actor = 'character:claude',
    dir = join(f.data, 'memory-core'),
    trace = join(dir, 'recall-trace.jsonl')
  const request = {
    context: {
      character: { characterId: actor, name: 'Claude' },
      scene: { people: [] },
      stimulus: [],
      observations: [],
      selfObservations: [],
    },
    continuation: false,
  }
  const open = () => coreAdapter(f.data, f.runtime.address, async () => empty)
  const first = open()
  await first.project(request, AbortSignal.timeout(5000))
  await first.close()
  const index = join(dir, 'aliases.index')
  expect(JSON.parse(readFileSync(index, 'utf8'))[actor]).toHaveLength(1)
  rmSync(index)
  const second = open()
  expect(JSON.stringify(second.snapshotAliases([actor]))).toContain('Claude')
  await second.close()
  writeFileSync(trace, 'x'.repeat(4 * 1024 * 1024))
  const third = open()
  await third.project(request, AbortSignal.timeout(5000))
  expect(readFileSync(join(dir, 'recall-trace.prev.jsonl')).length).toBe(4 * 1024 * 1024)
  expect(JSON.parse(readFileSync(trace, 'utf8')).actor).toBe(actor)
  await f.runtime.refreshMemory()
  await f.runtime.waitForMemory()
  const path = join(dir, Buffer.from(actor).toString('base64url') + '.json')
  const cache = JSON.parse(readFileSync(path, 'utf8'))
  expect(cache.schemaVersion).toBe(1)
  delete cache.schemaVersion
  writeFileSync(path, JSON.stringify(cache))
  expect(third.archivePrefix(actor)).toBeGreaterThan(0)
  writeFileSync(path, JSON.stringify({ ...cache, schemaVersion: 99 }))
  expect(() => third.archivePrefix(actor)).toThrow('版本过高')
  await third.close()
})

it('D3 keeps the Core archive trigger, batch size and raw overlap independent of the provider limit', () => {
  expect(DEFAULT_MEMORY_CONTEXT_BUDGET).toEqual({
    triggerTokens: 170000,
    compactTokens: 120000,
    minimumRecentTokens: 16000,
  })
})
