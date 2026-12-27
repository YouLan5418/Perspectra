import { packFixture } from '../support/pack-fixture.ts'
import { mkdtemp, readFile, readdir, writeFile, rm, mkdir, cp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import { LauncherCore, startupFailure, launcherError } from '../../apps/launcher/backend/core.ts'
import { modelConnection } from '../../apps/host/src/model-connections.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { fakeModels, startFakeProvider, type FakeAnswer } from '../support/fake-provider.ts'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, mkdir: vi.fn(actual.mkdir) }
})

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function service() {
  const root = await mkdtemp(join(tmpdir(), 'perspectra-launcher-'))
  roots.push(root)
  const core = new LauncherCore(resolve('.'), root)
  await core.initialize()
  return core
}
const local = {
  id: '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10',
  name: '本地',
  protocol: 'openai',
  endpoint: 'http://127.0.0.1:8046/v1/chat/completions',
} as const
const deepseek = {
  id: '7a2d3b5f-2e1c-4d4a-8b62-1e7d2c8f3a21',
  name: 'DeepSeek',
  protocol: 'openai',
  endpoint: 'https://api.deepseek.com/chat/completions',
} as const
async function withPack(core: LauncherCore, names: string[] = ['first']) {
  await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
  for (const name of names) await core.handle({ operation: 'create', packageId: core.snapshot().packs[0]!.id, name })
  return core.snapshot().instances
}
it('explains how to recover from missing built-in memory assets without exposing local paths', async () => {
  const core = await service()
  const [instance] = await withPack(core)
  const instanceId = instance!.id
  await core.handle({ operation: 'connection-save', connection: local })
  await core.handle({
    operation: 'configure',
    instanceId,
    models: { decision: { connectionId: local.id, model: 'fixture' } },
  })
  vi.stubEnv('HCW_HINDSIGHT_ONNX_DIR', join(core.root, 'private-missing-directory'))
  try {
    const result = core.handle({ operation: 'start', instanceId })
    await expect(result).rejects.toThrow(/E5.*轻量模式/)
    await expect(result).rejects.not.toThrow(/private-missing-directory|未知/)
    expect(core.snapshot().core.state).not.toBe('running')
  } finally {
    vi.unstubAllEnvs()
    await core.close()
  }
}, 60_000)

async function runningService(customFrontend = false, packPath?: string) {
  const core = await service()
  await core.handle({ operation: 'connection-save', connection: local })
  await core.handle({
    operation: 'load',
    path: packPath ?? resolve(customFrontend ? packFixture('launcher-demo') : packFixture('prototype-g1')),
  })
  const packageId = core.snapshot().packs[0]!.id
  await core.handle({
    operation: 'create',
    packageId,
    name: '运行设置测试',
    models: { decision: { connectionId: local.id, model: 'before' } },
  })
  const instanceId = core.snapshot().instances[0]!.id
  const runtime = join(core.root, 'fake-runtime')
  await mkdir(runtime)
  await writeFile(
    join(runtime, 'playtest.mjs'),
    String.raw`
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const root = process.env.PERSPECTRA_PRESET_ROOT
const log = value => appendFileSync(join(root, 'child.jsonl'), JSON.stringify(value) + '\n')
const presetPath = join(root, 'preset-settings.json')
const snapshot = { memory:process.argv.filter(arg=>arg.startsWith('--memory-')), models: JSON.parse(process.env.PERSPECTRA_ROLE_MODELS), reading: process.env.PERSPECTRA_READING,
  hostPlugins: JSON.parse(process.env.PERSPECTRA_HOST_PLUGINS),
  pluginSecrets: JSON.parse(process.env.PERSPECTRA_PLUGIN_SECRETS || '{}'),
  settings: process.argv.at(-1), presets: existsSync(presetPath) ? JSON.parse(readFileSync(presetPath, 'utf8')) : null }
log({ type: 'started', snapshot })
process.on('message', message => {
  if (message.type === 'frontend-revoke') { log(message); process.send({ type: 'frontend-revoked' }) }
  if (message.type === 'shutdown') { log({ type: 'stopped', snapshot }); process.disconnect() }
})
const startup = join(root, 'fake-startup.json')
process.send(existsSync(startup) ? JSON.parse(readFileSync(startup, 'utf8')) : { type: 'ready', port: 12345, token: 'a'.repeat(64), frontendMode: process.env.PERSPECTRA_FRONTEND_APPROVED_SHA256 ? 'trusted' : 'sandbox' })
`,
  )
  vi.stubEnv('PERSPECTRA_RUNTIME_ROOT', runtime)
  return {
    core,
    instanceId,
    packageId,
    log: async () =>
      (await readFile(join(core.root, 'child.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line)),
  }
}
describe('real Launcher metadata and authority boundary', () => {
  it('tests the selected embedding endpoint with the draft options and never disguises errors as E5 success', async () => {
    const core = await service()
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    try {
      await core.handle({ operation: 'connection-save', connection: local })
      const request = {
        operation: 'test-model',
        embedding: true,
        slot: 'attention',
        connectionId: local.id,
        model: 'vector',
        apiKeys: { [local.id]: 'fixture-key' },
        parameters: { dimensions: 2, passagePrefix: 'D ' },
      }
      fetcher.mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [1, 0] }] }))
      expect(await core.handle(request)).toEqual({ message: 'vector 已返回 2 维向量。' })
      expect(fetcher.mock.calls[0]![0]).toBe('http://127.0.0.1:8046/v1/embeddings')
      expect(fetcher.mock.calls[0]![1].headers.authorization).toBe('Bearer fixture-key')
      expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toMatchObject({ dimensions: 2, input: ['D 示例文本'] })
      fetcher.mockResolvedValueOnce(new Response('private failure', { status: 401 }))
      await expect(core.handle(request)).rejects.toThrow(/^嵌入接口返回 HTTP 401$/)
      expect(JSON.stringify(core.snapshot())).not.toContain('fixture-key')
      await expect(
        core.handle({
          operation: 'test-model',
          embedding: true,
          parameters: { ollamaEndpoint: 'https://not-local.test' },
        }),
      ).rejects.toThrow('回环')
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
      await core.close()
    }
  })
  it('persists separate embedding choices and launches without leaking keys or silently moving a selected address', async () => {
    const { core, instanceId, log } = await runningService()
    const connection = { ...deepseek, endpoint: 'https://example.test/v1/embeddings' }
    const embeddings = { memory: { connectionId: connection.id, model: 'test-vector' }, attention: 'e5' }
    const preferences = { operation: 'preferences', theme: 'system', largeText: false, embeddings }
    try {
      await core.handle({ operation: 'connection-save', connection })
      await core.handle(preferences)
      const reloaded = new LauncherCore(resolve('.'), core.root)
      await reloaded.initialize()
      expect(reloaded.snapshot().preferences.embeddings).toEqual(embeddings)
      await reloaded.close()
      await expect(
        core.handle({ operation: 'connection-save', connection: { ...connection, endpoint: 'https://moved.test/v1' } }),
      ).rejects.toThrow('嵌入')
      await core.handle({ operation: 'start', instanceId, apiKeys: { [connection.id]: 'PRIVATE_EMBEDDING' } })
      await core.handle({ operation: 'stop' })
      const events = await log()
      expect(events[0].snapshot.models.embeddings).toEqual({
        memory: { ...embeddings.memory, endpoint: connection.endpoint },
        attention: 'e5',
      })
      expect(JSON.stringify(events)).not.toContain('PRIVATE_EMBEDDING')
      expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).not.toContain('PRIVATE_EMBEDDING')
      await core.handle({ ...preferences, memoryNone: true })
      await core.handle({ operation: 'start', instanceId })
      await core.handle({ operation: 'stop' })
      expect((await log()).at(-1).snapshot.models.embeddings).toEqual({ memory: 'e5', attention: 'e5' })
    } finally {
      vi.unstubAllEnvs()
      await core.close()
    }
  })
  it('starts the default memory runtime without checking for a Python interpreter', async () => {
    const { core, instanceId } = await runningService()
    vi.stubEnv('HCW_HINDSIGHT_PYTHON', join(core.root, 'missing-python.exe'))
    try {
      await core.handle({ operation: 'start', instanceId })
      expect(core.snapshot().core.state).toBe('running')
      await core.handle({ operation: 'stop' })
      expect(core.snapshot().core.state).toBe('idle')
    } finally {
      vi.unstubAllEnvs()
      await core.stop()
    }
  })
  it('explains denied save directory creation without starting Core or changing metadata', async () => {
    const core = await service()
    await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
    await core.handle({ operation: 'create', packageId: core.snapshot().packs[0]!.id, name: 'permission test' })
    const instanceId = core.snapshot().instances[0]!.id
    await core.handle({ operation: 'connection-save', connection: deepseek })
    await core.handle({
      operation: 'configure',
      instanceId,
      models: { decision: { connectionId: deepseek.id, model: 'deepseek-chat' } },
    })
    const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
    try {
      for (const code of ['EPERM', 'EACCES']) {
        vi.mocked(mkdir).mockRejectedValueOnce(Object.assign(new Error('private path and diagnostic'), { code }))
        await expect(core.handle({ operation: 'start', instanceId })).rejects.toThrow(
          '无法创建游戏存档目录（权限不足）',
        )
        expect(core.snapshot().core.state).toBe('idle')
        expect(core.snapshot().instances[0]!.lastPlayedAt).toBeNull()
        expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
      }
    } finally {
      vi.unstubAllEnvs()
      await core.stop()
    }
  })

  it('loads real packs and persists independent instances and their model choices', async () => {
    const core = await service()
    await core.handle({ operation: 'connection-save', connection: local })
    const [first, second] = await withPack(core, ['first', 'second'])
    expect(first!.id).not.toBe(second!.id)
    expect(second!.needsModel).toBe(true)
    await core.handle({
      operation: 'configure',
      instanceId: first!.id,
      models: { decision: { connectionId: local.id, model: 'my-model' } },
      apiKeys: { [local.id]: 'must-not-persist' },
    })
    const restored = new LauncherCore(resolve('.'), core.root)
    await restored.initialize()
    expect(restored.snapshot().instances[0]!.models?.decision.model).toBe('my-model')
    expect(restored.snapshot().instances[1]!.needsModel).toBe(true)
    expect(restored.snapshot().lastModels).toEqual({ decision: { connectionId: local.id, model: 'my-model' } })
    const disk = await readFile(join(core.root, 'launcher.json'), 'utf8')
    expect(disk).not.toContain('must-not-persist')
    expect(disk).not.toContain('apiKey')
    expect(restored.snapshot().core.state).toBe('idle')
  })
  it('gives new instances the last saved choice, or the one the launcher proposes', async () => {
    const core = await service()
    await core.handle({ operation: 'connection-save', connection: local })
    await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
    const packageId = core.snapshot().packs[0]!.id
    await core.handle({
      operation: 'create',
      packageId,
      name: 'proposed',
      models: { decision: { connectionId: local.id, model: 'listed-first' } },
    })
    expect(core.snapshot().instances[0]!.models?.decision.model).toBe('listed-first')
    await core.handle({
      operation: 'configure',
      instanceId: core.snapshot().instances[0]!.id,
      models: { decision: { connectionId: local.id, model: 'chosen' } },
    })
    await core.handle({
      operation: 'create',
      packageId,
      name: 'remembered',
      models: { decision: { connectionId: local.id, model: 'ignored' } },
    })
    expect(core.snapshot().instances[1]!.models?.decision.model).toBe('chosen')
  })
  it('reads the pack description and an optional root cover only for display', async () => {
    const core = await service()
    const path = join(core.root, 'pack-with-cover')
    await cp(packFixture('launcher-demo'), path, { recursive: true })
    await writeFile(join(path, 'cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await core.handle({ operation: 'load', path })
    const pack = core.snapshot().packs[0]!
    expect(core.snapshot().packDetails[pack.id]).toEqual({
      description: expect.stringContaining('黄铜钥匙'),
      hasCover: true,
    })
    expect(await core.handle({ operation: 'pack-cover', packageId: pack.id })).toEqual({
      packageId: pack.id,
      dataUrl: 'data:image/png;base64,iVBORw==',
    })
    await rm(join(path, 'cover.png'))
    const restored = new LauncherCore(resolve('.'), core.root)
    await restored.initialize()
    expect(restored.snapshot().packDetails[pack.id]!.hasCover).toBe(false)
    expect(await restored.handle({ operation: 'pack-cover', packageId: pack.id })).toEqual({
      packageId: pack.id,
      dataUrl: null,
    })
  })
  it('rejects invalid packs without altering the index', async () => {
    const core = await service()
    await expect(core.handle({ operation: 'load', path: core.root })).rejects.toThrow()
    expect(core.snapshot().packs).toHaveLength(0)
  })
  it.each(['missing', 'source', 'preset'])(
    'isolates a %s package on initialization and clears its stale display data',
    async failure => {
      const core = await service()
      const path = join(core.root, 'broken-pack')
      await cp(packFixture('launcher-demo'), path, { recursive: true })
      await writeFile(join(path, 'cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      await core.handle({ operation: 'load', path })
      const brokenId = core.snapshot().packs[0]!.id
      await core.handle({ operation: 'create', packageId: brokenId, name: '保留实例' })
      const instanceId = core.snapshot().instances[0]!.id
      // The broken package comes first, so loading must continue to the healthy one.
      await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
      const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
      if (failure === 'missing') await rm(path, { recursive: true })
      else await writeFile(join(path, failure === 'source' ? 'worldpack.source.json' : 'model-preset.json'), '{broken')
      const restored = new LauncherCore(resolve('.'), core.root)
      await expect(restored.initialize()).resolves.toBeUndefined()
      // Also refresh the already populated object: cached characters/cover must disappear.
      await expect(core.handle({ operation: 'preset-inspect' })).resolves.toBeDefined()
      for (const launcher of [core, restored]) {
        const snapshot = launcher.snapshot()
        expect(snapshot.packs).toHaveLength(2)
        expect(snapshot.instances[0]!.id).toBe(instanceId)
        expect(snapshot.packDetails[brokenId]).toMatchObject({
          hasCover: false,
          error: expect.stringContaining('世界包'),
        })
        expect(snapshot.presets.characters[brokenId] ?? []).toEqual([])
        expect(snapshot.presets.recommended[brokenId]).toBeUndefined()
        expect(snapshot.presets.characters['pack:prototype-g1']!.length).toBeGreaterThan(0)
        expect(await launcher.handle({ operation: 'pack-cover', packageId: brokenId })).toMatchObject({ dataUrl: null })
        await expect(launcher.handle({ operation: 'start', instanceId })).rejects.toThrow('世界包')
      }
      expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
      await rm(path, { recursive: true, force: true })
      await cp(packFixture('launcher-demo'), path, { recursive: true })
      await restored.handle({ operation: 'load', path })
      expect(restored.snapshot().packDetails[brokenId]).not.toHaveProperty('error')
      expect(restored.snapshot().presets.characters[brokenId]!.length).toBeGreaterThan(0)
      expect(restored.snapshot().instances[0]!.id).toBe(instanceId)
    },
  )
  it('does not overwrite corrupt metadata or accept an instance path as an ID', async () => {
    const core = await service()
    const original = JSON.stringify({ packs: [], instances: [{ id: '../outside' }], connections: [] })
    await writeFile(join(core.root, 'launcher.json'), original)
    await expect(new LauncherCore(resolve('.'), core.root).initialize()).rejects.toThrow('配置损坏')
    expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(original)
    await expect(core.handle({ operation: 'start', instanceId: '../outside' })).rejects.toThrow('实例不存在')
  })
  it('does not expose world writes or share/fork operations', async () => {
    const core = await service()
    for (const operation of ['fork', 'export', 'writeEvent', 'runCommand', 'story-save']) {
      await expect(core.handle({ operation })).rejects.toThrow('不支持')
    }
    await expect(core.handle({ operation: 'open' })).rejects.toThrow('尚未启动')
    await expect(core.handle({ operation: 'open-creator' })).rejects.toThrow('游戏尚未启动')
    for (const operation of ['creator-debug', 'creator-history', 'creator-records', 'request-inspector']) {
      await expect(core.handle({ operation, instanceId: 'missing' })).rejects.toThrow('不支持')
    }
  })
  it('deletes a confirmed instance with its saves, and never one that is running', async () => {
    const core = await service()
    const [first, second] = await withPack(core, ['旧实例', '保留'])
    const directory = join(core.root, 'instances', first!.id)
    await mkdir(join(directory, 'storylines'), { recursive: true })
    await writeFile(join(directory, 'world.sqlite'), 'save')
    await expect(core.handle({ operation: 'instance-remove', instanceId: first!.id })).rejects.toThrow('确认')
    await core.handle({ operation: 'instance-remove', instanceId: first!.id, confirmed: true })
    expect(core.snapshot().instances.map(i => i.id)).toEqual([second!.id])
    await expect(readdir(directory)).rejects.toMatchObject({ code: 'ENOENT' })
    const restored = new LauncherCore(resolve('.'), core.root)
    await restored.initialize()
    expect(restored.snapshot().instances.map(i => i.id)).toEqual([second!.id])

    const running = await runningService()
    try {
      await running.core.handle({ operation: 'start', instanceId: running.instanceId })
      await expect(
        running.core.handle({ operation: 'instance-remove', instanceId: running.instanceId, confirmed: true }),
      ).rejects.toThrow('请先结束当前游戏')
      expect(running.core.snapshot().instances).toHaveLength(1)
    } finally {
      await running.core.stop()
      vi.unstubAllEnvs()
    }
  })
  it('lets a never-played instance follow a pack the author edited after loading it', async () => {
    const pack = await mkdtemp(join(tmpdir(), 'perspectra-edited-pack-'))
    roots.push(pack)
    await cp(packFixture('prototype-g1'), pack, { recursive: true })
    const { core, instanceId } = await runningService(false, pack)
    const created = core.snapshot().instances[0]!.packHash
    const world = JSON.parse(await readFile(join(pack, 'world.json'), 'utf8'))
    await writeFile(join(pack, 'world.json'), JSON.stringify({ ...world, description: world.description + '（改）' }))
    const restarted = new LauncherCore(resolve('.'), core.root)
    try {
      await restarted.initialize()
      const edited = restarted.snapshot().packs[0]!.hash
      expect(edited).not.toBe(created)
      // Reloading the edited pack no longer refuses the same pack ID.
      await restarted.handle({ operation: 'load', path: pack })
      await restarted.handle({ operation: 'start', instanceId })
      expect(restarted.snapshot().instances[0]!.packHash).toBe(edited)
    } finally {
      await restarted.stop()
      await core.stop()
      vi.unstubAllEnvs()
    }
  })
  it('opens the creator page on the active host with the host token', async () => {
    const { core, instanceId } = await runningService()
    try {
      await core.handle({ operation: 'start', instanceId })
      expect(await core.handle({ operation: 'open-creator' })).toEqual({
        url: 'http://127.0.0.1:12345/creator/#token=' + 'a'.repeat(64),
      })
      expect(await core.handle({ operation: 'open' })).toEqual({
        url: 'http://127.0.0.1:12345/#token=' + 'a'.repeat(64),
      })
    } finally {
      await core.stop()
      vi.unstubAllEnvs()
    }
  })
  it('rejects credential-bearing endpoints and non-chat URLs', () => {
    expect(modelConnection({ ...local, endpoint: 'http://localhost/v1' }).endpoint).toBe(
      'http://localhost/v1/chat/completions',
    )
    for (const endpoint of [
      'file:///tmp/x',
      'http://key:secret@localhost/v1/chat/completions',
      'http://localhost/v1/chat/completions?key=secret',
      'http://localhost/v1/models',
    ]) {
      expect(() => modelConnection({ ...local, endpoint })).toThrow()
    }
  })
})

describe('model connections in the launcher index', () => {
  it('settings writes while running apply on next start', async () => {
    const { core, instanceId, packageId, log } = await runningService()
    try {
      await core.handle({ operation: 'start', instanceId })
      const before = (await log())[0].snapshot
      await core.handle({ operation: 'settings', largeText: true })
      await core.handle({ operation: 'preset-global', preset: { prompt: '全局新预设' } })
      await core.handle({
        operation: 'preset-save',
        instanceId,
        global: { prompt: '全局新预设' },
        choice: { mode: 'global', override: {} },
      })
      await core.handle({
        operation: 'preset-instance',
        instanceId,
        choice: { mode: 'custom', override: { prompt: '实例新预设' } },
      })
      await core.handle({ operation: 'play-settings', packageId, settings: { maximumWaves: 2 } })
      await core.handle({
        operation: 'preferences',
        theme: 'light',
        largeText: true,
        reading: { fontSize: 19, lineHeight: 1.9, autoFollow: true },
      })
      await core.handle({
        operation: 'connection-save',
        connection: { ...local, endpoint: 'http://127.0.0.1:8047/v1/chat/completions' },
      })
      await core.handle({ operation: 'connection-save', connection: deepseek })
      await core.handle({ operation: 'connection-remove', connectionId: deepseek.id })
      await core.handle({
        operation: 'configure',
        instanceId,
        models: { decision: { connectionId: local.id, model: 'after' } },
      })
      expect(await log()).toHaveLength(1)
      await core.stop()
      expect((await log())[1]).toEqual({ type: 'stopped', snapshot: before })
      await core.handle({ operation: 'start', instanceId })
      const after = (await log())[2].snapshot
      expect(after.models.default.decision).toMatchObject({
        model: 'after',
        endpoint: 'http://127.0.0.1:8047/v1/chat/completions',
      })
      expect(JSON.parse(after.settings).maximumWaves).toBe(2)
      expect(after.presets.instances[instanceId]).toMatchObject({ mode: 'custom', override: { prompt: '实例新预设' } })
      expect(after.reading).not.toBe(before.reading)
    } finally {
      await core.stop()
      vi.unstubAllEnvs()
    }
  })
  it('still refuses risky operations while running', async () => {
    const { core, instanceId } = await runningService()
    try {
      await core.handle({ operation: 'start', instanceId })
      for (const operation of [
        'story-select',
        'story-fork',
        'story-import',
        'frontend-grant',
        'create',
        'load',
        'start',
      ]) {
        await expect(core.handle({ operation, instanceId })).rejects.toThrow('请先结束当前游戏。')
      }
    } finally {
      await core.stop()
      vi.unstubAllEnvs()
    }
  })
  it('revoke still applies immediately', async () => {
    const { core, instanceId, log } = await runningService(true)
    try {
      await core.handle({ operation: 'frontend-inspect', instanceId })
      const expectedDigest = core.snapshot().frontends[instanceId]!.digest
      await core.handle({ operation: 'frontend-grant', instanceId, expectedDigest, confirmed: true })
      await core.handle({ operation: 'start', instanceId })
      expect(core.snapshot().core).toMatchObject({ state: 'running', frontendMode: 'trusted' })
      await core.handle({ operation: 'frontend-revoke', instanceId })
      expect(core.snapshot().core).toMatchObject({ state: 'running', frontendMode: 'sandbox' })
      expect(await log()).toContainEqual({ type: 'frontend-revoke' })
    } finally {
      await core.stop()
      vi.unstubAllEnvs()
    }
  })
  it('migrates an old single-endpoint index once and keeps a backup of the original file', async () => {
    const core = await service()
    await withPack(core)
    const current = JSON.parse(await readFile(join(core.root, 'launcher.json'), 'utf8')) as Record<string, unknown>
    const instances = current.instances as Record<string, unknown>[]
    const old = {
      packs: current.packs,
      preferences: current.preferences,
      defaults: { model: 'gemini-3.7-flash', endpoint: local.endpoint },
      instances: instances.map(({ models: _models, ...instance }) => ({
        ...instance,
        model: { model: 'old-model', endpoint: 'https://api.deepseek.com/chat/completions', thinkingLevel: 'medium' },
      })),
    }
    const text = JSON.stringify(old)
    await writeFile(join(core.root, 'launcher.json'), text)
    const restored = new LauncherCore(resolve('.'), core.root)
    await restored.initialize()
    const snapshot = restored.snapshot()
    expect(snapshot.connections.map(c => c.name)).toEqual(['127.0.0.1:8046', 'api.deepseek.com'])
    expect(snapshot.instances[0]!.models).toEqual({
      decision: { connectionId: snapshot.connections[1]!.id, model: 'old-model', thinkingLevel: 'medium' },
    })
    expect(snapshot.lastModels?.decision.connectionId).toBe(snapshot.connections[0]!.id)
    const backups = (await readdir(core.root)).filter(name => /^launcher\.backup-.+\.json$/.test(name))
    expect(backups).toHaveLength(1)
    expect(await readFile(join(core.root, backups[0]!), 'utf8')).toBe(text)
    const disk = await readFile(join(core.root, 'launcher.json'), 'utf8')
    expect(disk).not.toContain('"defaults"')
    expect(disk).not.toContain('"model":{')
  })
  it('marks instances whose connection was removed and refuses to start them', async () => {
    const core = await service()
    await core.handle({ operation: 'connection-save', connection: local })
    const [instance] = await withPack(core)
    await core.handle({
      operation: 'configure',
      instanceId: instance!.id,
      models: { decision: { connectionId: local.id, model: 'm' } },
    })
    await core.handle({ operation: 'connection-remove', connectionId: local.id })
    expect(core.snapshot().instances[0]!.brokenConnection).toBe(true)
    await expect(core.handle({ operation: 'start', instanceId: instance!.id })).rejects.toThrow('连接已删除')
    const restored = new LauncherCore(resolve('.'), core.root)
    await restored.initialize()
    expect(restored.snapshot().instances[0]!.brokenConnection).toBe(true)
  })
  it('refuses to start an instance without a model', async () => {
    const core = await service()
    const [instance] = await withPack(core)
    await expect(core.handle({ operation: 'start', instanceId: instance!.id })).rejects.toThrow(
      '请先在模型配置中选择模型',
    )
  })
  it('rejects choices that reference unknown connections or characters outside the pack', async () => {
    const core = await service()
    await core.handle({ operation: 'connection-save', connection: local })
    const [instance] = await withPack(core)
    const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
    await expect(
      core.handle({
        operation: 'configure',
        instanceId: instance!.id,
        models: { decision: { connectionId: deepseek.id, model: 'm' } },
      }),
    ).rejects.toThrow('连接不存在')
    await expect(
      core.handle({
        operation: 'configure',
        instanceId: instance!.id,
        models: {
          decision: { connectionId: local.id, model: 'm' },
          characters: { 'character:foreign': { decision: { connectionId: local.id, model: 'x' } } },
        },
      }),
    ).rejects.toThrow('此包之外')
    expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
  })
  it('lists models with the session key and never stores or exposes it', async () => {
    const core = await service()
    await core.handle({ operation: 'connection-save', connection: local })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    try {
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }] })))
      expect(
        await core.handle({ operation: 'list-models', connectionId: local.id, apiKeys: { [local.id]: 'PRIVATE_KEY' } }),
      ).toEqual({ models: ['a', 'b'] })
      expect(String(fetch.mock.calls[0]![0])).toBe('http://127.0.0.1:8046/v1/models')
      expect(fetch.mock.calls[0]![1].headers.authorization).toBe('Bearer PRIVATE_KEY')
      await expect(core.handle({ operation: 'list-models', connectionId: deepseek.id })).rejects.toThrow('连接不存在')
      expect(JSON.stringify(core.snapshot())).not.toContain('PRIVATE_KEY')
      expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).not.toContain('PRIVATE_KEY')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('persists large text and rejects invalid preferences', async () => {
  const core = await service()
  await core.handle({ operation: 'settings', largeText: true, apiKey: 'must-not-persist' })
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().preferences.largeText).toBe(true)
  await restored.handle({ operation: 'settings' })
  expect(restored.snapshot().preferences.largeText).toBe(true)
  await expect(restored.handle({ operation: 'settings', largeText: 'true' })).rejects.toThrow('字体')
  expect(restored.snapshot().preferences.largeText).toBe(true)
  await restored.handle({ operation: 'settings', largeText: false })
  const again = new LauncherCore(resolve('.'), core.root)
  await again.initialize()
  expect(again.snapshot().preferences.largeText).toBe(false)
  const disk = JSON.parse(await readFile(join(core.root, 'launcher.json'), 'utf8'))
  expect(JSON.stringify(disk)).not.toContain('must-not-persist')
  expect(JSON.stringify(disk)).not.toContain('apiKey')
  delete disk.preferences
  await writeFile(join(core.root, 'launcher.json'), JSON.stringify(disk))
  const old = new LauncherCore(resolve('.'), core.root)
  await old.initialize()
  expect(old.snapshot().preferences.largeText).toBe(false)
})

it('isolates corrupt story history without changing files or blocking healthy instances', async () => {
  const core = await service()
  await core.handle({ operation: 'connection-save', connection: local })
  await withPack(core, ['broken', 'healthy'])
  const broken = core.snapshot().instances[0]!,
    nodeId = '11111111-1111-4111-8111-111111111111'
  const directory = join(core.root, 'instances', broken.id, 'story-nodes', nodeId)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'node.json'), '{')
  const index = await readFile(join(core.root, 'launcher.json'), 'utf8')
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().instances).toHaveLength(2)
  expect(restored.snapshot().instances[0]).toMatchObject({ storyError: expect.stringContaining('损坏'), nodes: [] })
  expect(restored.snapshot().instances[1]!.storyError).toBeUndefined()
  await expect(
    restored.handle({ operation: 'story-fork', instanceId: broken.id, nodeId, name: 'forbidden' }),
  ).rejects.toThrow()
  expect(await readFile(join(directory, 'node.json'), 'utf8')).toBe('{')
  expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(index)
  await restored.handle({
    operation: 'configure',
    instanceId: restored.snapshot().instances[1]!.id,
    models: { decision: { connectionId: local.id, model: 'healthy-model' } },
  })
  expect(restored.snapshot().instances[1]!.models?.decision.model).toBe('healthy-model')
})
it('rejects invalid enabled macros atomically on save and import', async () => {
  const core = await service()
  await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
  await core.handle({ operation: 'create', packageId: core.snapshot().packs[0]!.id, name: 'macro' })
  const bad = {
    nodes: [
      { id: 'bad', name: '错误节点', enabled: true, role: 'system', position: 'beforeContext', content: '{{unknown}}' },
    ],
  }
  const before = JSON.stringify(core.snapshot().presets)
  await expect(
    core.handle({
      operation: 'preset-save',
      instanceId: core.snapshot().instances[0]!.id,
      global: { prompt: 'must-not-save' },
      choice: { mode: 'custom', override: bad },
    }),
  ).rejects.toThrow('错误节点')
  await expect(
    core.handle({
      operation: 'preset-library-import',
      text: JSON.stringify([
        { name: 'good', preset: {} },
        { name: 'bad', preset: bad },
      ]),
    }),
  ).rejects.toThrow('unknown')
  expect(JSON.stringify(core.snapshot().presets)).toBe(before)
})

it('keeps stored invalid macros editable without weakening save or import checks', async () => {
  const core = await service(),
    bad = {
      nodes: [
        {
          id: 'old',
          name: '已有错误节点',
          enabled: true,
          role: 'system',
          position: 'beforeContext',
          content: '{{unknown}}',
        },
      ],
    }
  await writeFile(join(core.root, 'preset-settings.json'), JSON.stringify({ global: bad, instances: {} }))
  await writeFile(
    join(core.root, 'preset-library.json'),
    JSON.stringify([{ id: '11111111-1111-4111-8111-111111111111', name: '已有错误预设', preset: bad }]),
  )
  const settings = await readFile(join(core.root, 'preset-settings.json'), 'utf8'),
    library = await readFile(join(core.root, 'preset-library.json'), 'utf8')
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().presets.global).toEqual(bad)
  expect(restored.snapshot().presets.library).toHaveLength(1)
  await expect(restored.handle({ operation: 'preset-global', preset: bad })).rejects.toThrow('已有错误节点')
  expect(await readFile(join(core.root, 'preset-settings.json'), 'utf8')).toBe(settings)
  expect(await readFile(join(core.root, 'preset-library.json'), 'utf8')).toBe(library)
  await restored.handle({ operation: 'preset-global', preset: { prompt: '已修正' } })
  expect(restored.snapshot().presets.global).toEqual({ prompt: '已修正' })
})

it('tests model connectivity without persisting secrets or echoing provider content', async () => {
  const core = await service()
  let answer: FakeAnswer = { text: 'PRIVATE_RESPONSE' }
  const server = await startFakeProvider('openai', () => answer)
  const connection = { ...local, endpoint: server.endpoint }
  await core.handle({ operation: 'connection-save', connection })
  const before = JSON.stringify(core.snapshot()),
    request = { operation: 'test-model', connectionId: local.id, model: 'fixture' }
  try {
    expect(await core.handle({ ...request, apiKeys: { [local.id]: 'PRIVATE_KEY' } })).toEqual({
      message: expect.stringContaining('已响应'),
    })
    expect(server.calls[0]!.headers.authorization).toBe('Bearer PRIVATE_KEY')
    expect(server.calls[0]!.body.messages).toEqual([
      { role: 'user', content: expect.stringContaining('不包含游戏内容') },
    ])
    for (const [status, expected] of [
      [401, '认证'],
      [429, '限流'],
      [500, 'HTTP 500'],
    ] as const) {
      answer = { status }
      await expect(core.handle(request)).rejects.toThrow(expected)
    }
    answer = { text: 'x', plainJson: true }
    await expect(core.handle(request)).rejects.toThrow('流式')
    answer = { text: '' }
    await expect(core.handle(request)).rejects.toThrow('有效文本')
    await server.close()
    await expect(core.handle(request)).rejects.toThrow('连接失败')
    expect(JSON.stringify(core.snapshot())).toBe(before)
    expect(JSON.stringify(core.snapshot())).not.toContain('PRIVATE_RESPONSE')
  } finally {
    await server.close()
  }
})

it('persists native protocols and uses their headers in connection tests', async () => {
  const core = await service()
  for (const protocol of ['openai-responses', 'anthropic', 'google'] as const) {
    const server = await startFakeProvider(protocol, () => ({ text: 'OK' }))
    try {
      const connection = { ...local, protocol, endpoint: server.endpoint.replace('/fixture:', '/old:') }
      await core.handle({ operation: 'connection-save', connection })
      const restored = new LauncherCore(resolve('.'), core.root)
      await restored.initialize()
      expect(restored.snapshot().connections).toEqual([connection])
      await expect(
        core.handle({
          operation: 'test-model',
          connectionId: local.id,
          model: 'selected',
          apiKeys: { [local.id]: 'SESSION_ONLY' },
        }),
      ).resolves.toEqual({ message: expect.stringContaining('已响应') })
      const call = server.calls.at(-1)!
      if (protocol === 'openai-responses') {
        expect(call.path).toBe('/v1/responses')
        expect(call.body).toMatchObject({ model: 'selected', store: false, stream: true })
        expect(call.headers.authorization).toBe('Bearer SESSION_ONLY')
      } else {
        expect(call.path).toContain(protocol === 'google' ? '/models/selected:streamGenerateContent' : '/messages')
        if (protocol === 'google') expect(call.body).not.toHaveProperty('systemInstruction')
        expect(call.headers[protocol === 'google' ? 'x-goog-api-key' : 'x-api-key']).toBe('SESSION_ONLY')
      }
      expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).not.toContain('SESSION_ONLY')
    } finally {
      await server.close()
    }
  }
  await expect(
    core.handle({ operation: 'connection-save', connection: { ...local, protocol: 'invalid' } }),
  ).rejects.toThrow()
  await expect(
    core.handle({ operation: 'connection-save', connection: { ...local, protocol: 'anthropic' } }),
  ).rejects.toThrow()
})

it('persists appearance separately from models and rejects invalid theme without overwriting settings', async () => {
  const core = await service()
  await core.handle({ operation: 'connection-save', connection: local })
  await core.handle({ operation: 'preferences', theme: 'dark', largeText: true, apiKey: 'must-not-persist' })
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().preferences).toEqual({ theme: 'dark', largeText: true })
  expect(restored.snapshot().connections).toEqual([local])
  const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
  expect(before).not.toContain('must-not-persist')
  await expect(core.handle({ operation: 'preferences', theme: 'invalid', largeText: false })).rejects.toThrow(
    '外观设置无效',
  )
  expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
})

it('reads settings saved with the removed colour palette and drops it on the next save', async () => {
  const core = await service()
  await core.handle({ operation: 'preferences', theme: 'system', largeText: false })
  const file = join(core.root, 'launcher.json')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...saved, preferences: { ...saved.preferences, palette: 'moon' } }))
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().preferences).toEqual({ theme: 'system', largeText: false })
  await restored.handle({ operation: 'preferences', theme: 'dark', largeText: false })
  expect(JSON.parse(await readFile(file, 'utf8')).preferences).toEqual({ theme: 'dark', largeText: false })
})

it('keeps package play settings separate, restores them and preserves model connections and instances', async () => {
  const core = await service()
  await core.handle({ operation: 'connection-save', connection: local })
  await core.handle({ operation: 'load', path: packFixture('prototype-g1') })
  await core.handle({ operation: 'load', path: packFixture('launcher-demo') })
  const [first, second] = core.snapshot().packs
  await core.handle({ operation: 'create', packageId: first!.id, name: 'a' })
  await core.handle({ operation: 'create', packageId: first!.id, name: 'b' })
  const before = core.snapshot()
  await core.handle({
    operation: 'play-settings',
    packageId: first!.id,
    settings: { maximumWaves: 5, playerInputCharacters: 4000, autonomyNpcCalls: 5, autonomyReactionWaves: 2 },
  })
  await core.handle({
    operation: 'preferences',
    theme: 'light',
    largeText: false,
    reading: { fontSize: 22, lineHeight: 2, autoFollow: false },
  })
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().playSettings?.[first!.id]?.maximumWaves).toBe(5)
  expect(restored.snapshot().playSettings?.[first!.id]).toMatchObject({ autonomyNpcCalls: 5, autonomyReactionWaves: 2 })
  expect(restored.snapshot().playSettings?.[second!.id]).toBeUndefined()
  expect(restored.snapshot().instances).toEqual(before.instances)
  expect(restored.snapshot().connections).toEqual(before.connections)
  expect(restored.snapshot().preferences.reading).toEqual({ fontSize: 22, lineHeight: 2, autoFollow: false })
  await expect(
    core.handle({ operation: 'play-settings', packageId: first!.id, settings: { maximumWaves: 0 } }),
  ).rejects.toThrow()
  await expect(core.handle({ operation: 'play-settings', packageId: 'foreign', settings: {} })).rejects.toThrow('载入')
  expect(core.snapshot().playSettings?.[first!.id]?.maximumWaves).toBe(5)
})

it('persists host plugin choices without importing modules in Launcher and rejects invalid updates', async () => {
  const core = await service()
  const hostPlugins = [
    {
      id: 'b2-preview-plugin',
      path: 'D:/preview-only/b2-no-execution.mjs',
      nativeAllowed: true,
      enabled: true,
    },
  ]
  await core.handle({ operation: 'preferences', theme: 'system', largeText: false, hostPlugins })
  await core.handle({ operation: 'preferences', theme: 'light', largeText: true })
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().preferences.hostPlugins).toEqual(hostPlugins)
  const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
  await expect(
    core.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      hostPlugins: [{ ...hostPlugins[0], path: 'https://example.com/plugin.mjs' }],
    }),
  ).rejects.toThrow('绝对路径')
  expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
})

it('defaults legacy plugin records to denied and clears consent and enabling when the path changes', async () => {
  const core = await service()
  const first = resolve('first-plugin.mjs')
  const second = resolve('second-plugin.mjs')
  await core.handle({
    operation: 'preferences',
    theme: 'system',
    largeText: false,
    hostPlugins: [{ id: 'tts', path: first, enabled: true }],
  })
  expect(core.snapshot().preferences.hostPlugins).toEqual([
    { id: 'tts', path: first, nativeAllowed: false, enabled: true },
  ])

  await core.handle({
    operation: 'preferences',
    theme: 'system',
    largeText: false,
    hostPlugins: [{ id: 'tts', path: first, nativeAllowed: true, enabled: true }],
  })
  await core.handle({ operation: 'plugin-inspect', path: first })
  expect(core.snapshot().preferences.hostPlugins).toEqual([
    { id: 'tts', path: first, nativeAllowed: true, enabled: true },
  ])

  await core.handle({
    operation: 'preferences',
    theme: 'system',
    largeText: false,
    hostPlugins: [{ id: 'tts', path: second, nativeAllowed: true, enabled: true }],
  })
  const moved = [{ id: 'tts', path: second, nativeAllowed: false, enabled: false }]
  expect(core.snapshot().preferences.hostPlugins).toEqual(moved)
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().preferences.hostPlugins).toEqual(moved)

  const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
  await expect(
    core.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      hostPlugins: [{ id: 'tts', path: second, nativeAllowed: 'yes', enabled: true }],
    }),
  ).rejects.toThrow('本机执行许可')
  expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
})

it('passes only saved plugin choices at startup and applies changes on the next game launch', async () => {
  const { core, instanceId, log } = await runningService()
  try {
    const enabled = [
      { id: 'local-bgm', path: resolve('examples/host-plugins/demo-bgm.mjs'), nativeAllowed: true, enabled: true },
    ]
    await core.handle({ operation: 'preferences', theme: 'system', largeText: false, hostPlugins: enabled })
    await core.handle({ operation: 'start', instanceId })
    const disabled = [{ ...enabled[0]!, enabled: false }]
    await core.handle({ operation: 'preferences', theme: 'system', largeText: false, hostPlugins: disabled })
    expect((await log()).filter(entry => entry.type === 'started').map(entry => entry.snapshot.hostPlugins)).toEqual([
      enabled,
    ])
    await core.stop()
    await core.handle({ operation: 'start', instanceId })
    expect((await log()).filter(entry => entry.type === 'started').map(entry => entry.snapshot.hostPlugins)).toEqual([
      enabled,
      disabled,
    ])
  } finally {
    await core.stop()
    vi.unstubAllEnvs()
  }
})

it('shows plugins the game skipped and names a missing required capability without the host error text', async () => {
  const { core, instanceId } = await runningService()
  const startup = join(core.root, 'fake-startup.json')
  try {
    await writeFile(
      startup,
      JSON.stringify({
        type: 'ready',
        port: 12345,
        token: 'a'.repeat(64),
        frontendMode: 'sandbox',
        skippedPlugins: [
          { id: 'tts', reason: 'apply' },
          { id: 'old-api', reason: 'version' },
          { id: 'untrusted', reason: 'permission' },
          { id: 'odd', reason: 'unknown' },
          'junk',
        ],
      }),
    )
    await core.handle({ operation: 'start', instanceId })
    expect(core.snapshot().core.state).toBe('running')
    expect(core.snapshot().skippedPlugins).toEqual([
      { id: 'tts', reason: 'apply' },
      { id: 'old-api', reason: 'version' },
      { id: 'untrusted', reason: 'permission' },
    ])
    await core.stop()
    // Settings can still point at the plugin after the game stops.
    expect(core.snapshot().skippedPlugins).toEqual([
      { id: 'tts', reason: 'apply' },
      { id: 'old-api', reason: 'version' },
      { id: 'untrusted', reason: 'permission' },
    ])
    await writeFile(
      startup,
      JSON.stringify({
        type: 'startup-error',
        message: 'PRIVATE_HOST_DETAIL',
        skippedPlugins: [{ id: 'device', reason: 'import' }],
        missingCapability: 'demo-device@0.1.0',
      }),
    )
    const failure = await core.handle({ operation: 'start', instanceId }).catch((error: Error) => error)
    expect(String(failure)).toContain('世界包需要宿主能力 demo-device@0.1.0')
    expect(String(failure)).toContain('device')
    expect(String(failure)).not.toContain('PRIVATE_HOST_DETAIL')
    expect(core.snapshot().core.state).toBe('idle')
    expect(core.snapshot().skippedPlugins).toEqual([{ id: 'device', reason: 'import' }])
  } finally {
    await core.stop()
    vi.unstubAllEnvs()
  }
})

it('reads plugin manifests, checks saved config against them and hands over secrets only to enabled plugins', async () => {
  const { core, instanceId, log } = await runningService()
  const directory = join(core.root, 'plugins')
  await mkdir(directory)
  const tts = join(directory, 'tts.mjs'),
    plain = join(directory, 'plain.mjs'),
    broken = join(directory, 'broken.mjs')
  for (const file of [tts, plain, broken]) await writeFile(file, 'export default () => {}')
  await writeFile(
    join(directory, 'tts.plugin.json'),
    JSON.stringify({
      id: 'fixture-tts',
      name: '语音',
      version: '1.0.0',
      services: ['frontendServices'],
      config: {
        endpoint: { type: 'string', title: '服务地址', required: true },
        apiKey: { type: 'string', title: 'API Key', secret: true },
      },
    }),
  )
  await writeFile(join(directory, 'broken.plugin.json'), '{ not json')
  const save = (hostPlugins: unknown) =>
    core.handle({ operation: 'preferences', theme: 'system', largeText: false, hostPlugins })
  try {
    expect(await core.handle({ operation: 'plugin-inspect', path: tts })).toMatchObject({ manifest: { name: '语音' } })
    expect(await core.handle({ operation: 'plugin-inspect', path: plain })).toEqual({ missing: true })
    expect(await core.handle({ operation: 'plugin-inspect', path: broken })).toEqual({
      error: '插件清单不是有效的 JSON。',
    })
    await expect(core.handle({ operation: 'plugin-inspect', path: 'relative.mjs' })).rejects.toThrow('绝对路径')

    const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
    await expect(
      save([{ id: 'tts', path: tts, nativeAllowed: true, enabled: true, config: { apiKey: 'leaked' } }]),
    ).rejects.toThrow('插件 tts：API Key 是密钥')
    await expect(
      save([{ id: 'tts', path: tts, nativeAllowed: true, enabled: true, config: { volume: 1 } }]),
    ).rejects.toThrow('没有配置项 volume')
    await expect(
      save([{ id: 'plain', path: plain, nativeAllowed: false, enabled: true, config: { x: 1 } }]),
    ).rejects.toThrow('没有配置项 x')
    expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)

    await save([
      {
        id: 'tts',
        path: tts,
        nativeAllowed: true,
        enabled: true,
        config: { endpoint: 'http://127.0.0.1:9000/tts' },
      },
      { id: 'plain', path: plain, enabled: false },
      { id: 'broken', path: broken, enabled: false },
    ])
    expect(core.snapshot().pluginManifests).toMatchObject({
      tts: { manifest: { id: 'fixture-tts', name: '语音' } },
      plain: { missing: true },
      broken: { error: '插件清单不是有效的 JSON。' },
    })
    expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).not.toContain('apiKey')

    // The desktop shell injects stored secrets into the start request; a disabled plugin gets none.
    await core.handle({
      operation: 'start',
      instanceId,
      pluginSecrets: { tts: { apiKey: 'from-credential-store' }, plain: { token: 'not-for-disabled' } },
    })
    const started = (await log()).filter(entry => entry.type === 'started').at(-1)
    expect(started.snapshot.pluginSecrets).toEqual({ tts: { apiKey: 'from-credential-store' } })
    expect(started.snapshot.hostPlugins[0].config).toEqual({ endpoint: 'http://127.0.0.1:9000/tts' })
  } finally {
    await core.stop()
    vi.unstubAllEnvs()
  }
})

it('restores global audio preferences and rejects invalid updates without changing saved metadata', async () => {
  const core = await service(),
    audio = { volume: 35, muted: true, voiceEnabled: true }
  await core.handle({ operation: 'preferences', theme: 'dark', largeText: false, audio })
  // Existing appearance requests must not erase audio preferences.
  await core.handle({ operation: 'preferences', theme: 'light', largeText: true })
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().preferences.audio).toEqual(audio)
  const runtime = await WorldHostRuntime.create({
    dataDirectory: join(core.root, 'presentation-world'),
    packPath: packFixture('prototype-g1'),
    models: fakeModels('http://127.0.0.1:9/v1/chat/completions'),
    audio: restored.snapshot().preferences.audio!,
  })
  try {
    expect(projectPlayerView(await runtime.state()).settings?.audio).toEqual(audio)
  } finally {
    await runtime.close()
  }
  const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
  await expect(
    core.handle({ operation: 'preferences', theme: 'dark', largeText: false, audio: { ...audio, volume: -1 } }),
  ).rejects.toThrow('音量')
  expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
  expect(core.snapshot().preferences.audio).toEqual(audio)
})

it('persists thinking strength per instance and rejects unsupported explicit choices', async () => {
  const core = await service()
  await core.handle({ operation: 'connection-save', connection: deepseek })
  const google = {
    id: '8b3e4c60-3f2d-4e5b-9c73-2f8e3d904b32',
    name: 'Google',
    protocol: 'google',
    endpoint: 'https://local.test/v1beta/models/gemini-3.7-flash:generateContent',
  }
  await core.handle({ operation: 'connection-save', connection: google })
  const [instance] = await withPack(core, ['thinking test'])
  await core.handle({
    operation: 'configure',
    instanceId: instance!.id,
    models: { decision: { connectionId: deepseek.id, model: 'deepseek-flash', thinkingLevel: 'high' } },
  })
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().instances[0]!.models?.decision.thinkingLevel).toBe('high')
  await expect(
    core.handle({
      operation: 'configure',
      instanceId: instance!.id,
      models: { decision: { connectionId: deepseek.id, model: 'deepseek-flash', thinkingLevel: 'medium' } },
    }),
  ).rejects.toThrow('不支持该思考强度')
  await expect(
    core.handle({
      operation: 'configure',
      instanceId: instance!.id,
      models: { decision: { connectionId: deepseek.id, model: 'm', thinkingLevel: 'unknown' } },
    }),
  ).rejects.toThrow('思考强度')
  await expect(
    core.handle({
      operation: 'configure',
      instanceId: instance!.id,
      models: { decision: { connectionId: google.id, model: 'gemini-3.7-flash', thinkingLevel: 'off' } },
    }),
  ).rejects.toThrow('不支持')
  expect(
    await core.handle({ operation: 'thinking-levels', connectionId: google.id, model: 'gemini-3.7-flash' }),
  ).toEqual({ levels: ['low', 'medium', 'high'] })
  expect(await core.handle({ operation: 'thinking-levels', connectionId: deepseek.id, model: 'fixture' })).toEqual({
    levels: ['off', 'low', 'medium', 'high'],
  })
})

it('opens with a stored choice the model no longer supports and refuses to start it', async () => {
  const core = await service()
  const google = {
    id: '8b3e4c60-3f2d-4e5b-9c73-2f8e3d904b32',
    name: 'Google',
    protocol: 'google',
    endpoint: 'https://local.test/v1beta/models/gemini-3.7-flash:generateContent',
  }
  await core.handle({ operation: 'connection-save', connection: google })
  const [instance] = await withPack(core, ['stale thinking'])
  await core.handle({
    operation: 'configure',
    instanceId: instance!.id,
    models: { decision: { connectionId: google.id, model: 'gemini-3.7-flash', thinkingLevel: 'low' } },
  })
  const file = join(core.root, 'launcher.json')
  await writeFile(file, (await readFile(file, 'utf8')).replace(/"thinkingLevel":\s*"low"/, '"thinkingLevel": "off"'))
  const restored = new LauncherCore(resolve('.'), core.root)
  await restored.initialize()
  expect(restored.snapshot().instances[0]!.models?.decision.thinkingLevel).toBe('off')
  await expect(restored.handle({ operation: 'start', instanceId: instance!.id })).rejects.toThrow('不支持该思考强度')
})

it('配置无版本兼容、扩展字段保留、高版本拒绝覆盖，仅可重置损坏文件', async () => {
  const core = await service(),
    path = join(core.root, 'launcher.json')
  await writeFile(
    path,
    JSON.stringify({ packs: [], instances: [], sample: { value: 42 }, preferences: { largeText: false, extra: true } }),
  )
  await core.initialize()
  await core.handle({ operation: 'preferences', theme: 'light', largeText: true })
  const saved = JSON.parse(await readFile(path, 'utf8'))
  expect(saved).toMatchObject({
    schemaVersion: 1,
    sample: { value: 42 },
    preferences: { extra: true, largeText: true },
  })
  expect(core.snapshot()).not.toHaveProperty('sample')
  const future = JSON.stringify({ ...saved, schemaVersion: 99 })
  await writeFile(path, future)
  await expect(core.initialize()).rejects.toThrow('更新版本')
  await expect(core.handle({ operation: 'reset-corrupt-config' })).rejects.toThrow('未确认')
  await expect(core.handle({ operation: 'preferences', theme: 'dark', largeText: false })).rejects.toThrow('拒绝覆盖')
  expect(await readFile(path, 'utf8')).toBe(future)
  await writeFile(path, '{broken')
  await expect(core.initialize()).rejects.toThrow('配置损坏')
  await core.handle({ operation: 'reset-corrupt-config' })
  const backup = (await readdir(core.root)).find(n => n.startsWith('launcher.corrupt-'))!
  expect(await readFile(join(core.root, backup), 'utf8')).toBe('{broken')
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ schemaVersion: 1, instances: [] })
  await core.close()
})
it.each([
  ['E5 model missing', '轻量模式'],
  ['EADDRINUSE', '端口'],
  ['user_version mismatch', '版本'],
  ['packHash mismatch', '世界包'],
  ['SQLITE_CORRUPT', '备份'],
])('启动错误只显示固定建议 %s', (reason, label) => {
  const message = startupFailure({}, 'private-value ' + reason + ' D:/private/data')
  expect(message).toContain(label)
  expect(message).not.toContain('private')
})
it.each([
  ['EPERM', '权限'],
  ['EACCES', '权限'],
  ['ENOSPC', '空间'],
  ['EBUSY', '占用'],
  ['ENOENT', '不存在'],
])('本地错误归因 %s', (code, label) => {
  const message = launcherError(Object.assign(new Error('private'), { code }))
  expect(message).toContain(label)
  expect(message).not.toContain('private')
})
it('轻量模式只传递一个记忆参数', async () => {
  const { core, instanceId, log } = await runningService()
  try {
    await core.handle({ operation: 'preferences', theme: 'system', largeText: false, memoryNone: true })
    await core.handle({ operation: 'start', instanceId })
    expect((await log())[0].snapshot.memory).toEqual(['--memory-none'])
  } finally {
    await core.stop()
    vi.unstubAllEnvs()
  }
})
function zip(entries: [string, Buffer][]) {
  const chunks: Buffer[] = [],
    central: Buffer[] = []
  let offset = 0
  for (const [name, data] of entries) {
    const local = Buffer.alloc(30),
      file = Buffer.from(name),
      compressed = deflateRawSync(data)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(file.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    local.copy(record, 6, 4, 30)
    record.writeUInt32LE(offset, 42)
    chunks.push(local, file, compressed)
    central.push(record, file)
    offset += local.length + file.length + compressed.length
  }
  const end = Buffer.alloc(22),
    directory = Buffer.concat(central)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, directory, end])
}
it.each(['', 'pack/'])('ZIP 通过现有 v5 编译校验 %s', async prefix => {
  const core = await service(),
    source = packFixture('prototype-g1'),
    path = join(core.root, 'game.zip')
  const entries: [string, Buffer][] = []
  for (const file of await readdir(source, { recursive: true })) {
    if (/\.(json|c?js)$/.test(file))
      entries.push([prefix + file.replaceAll('\\', '/'), await readFile(join(source, file))])
  }
  await writeFile(path, zip(entries))
  await core.handle({ operation: 'load', path })
  const pack = core.snapshot().packs[0]!
  expect(pack.id).toBe('pack:prototype-g1')
  expect(pack.path.startsWith(join(core.root, 'imported-packs'))).toBe(true)
  await core.close()
})
it.each(['../escape', '..\\escape', '/absolute', 'C:/absolute', 'pack/../escape', 'pack/file:stream'])(
  '拒绝 ZIP 非法路径并移除临时目录 %s',
  async name => {
    const core = await service(),
      path = join(core.root, 'bad.zip')
    await writeFile(
      path,
      zip([
        ['pack/ok', Buffer.from('a')],
        [name, Buffer.from('b')],
      ]),
    )
    await expect(core.handle({ operation: 'load', path })).rejects.toThrow('路径')
    expect(await readdir(join(core.root, 'imported-packs'))).toEqual([])
    expect(core.snapshot().packs).toEqual([])
    await core.close()
  },
)

it('子进程在就绪前退出时仅从最后一段标准错误提取恢复建议', async () => {
  const { core, instanceId } = await runningService()
  try {
    await writeFile(
      join(core.root, 'fake-runtime', 'playtest.mjs'),
      "process.stderr.write('E5 '+ 'x'.repeat(8192)+' EADDRINUSE private-detail');process.exitCode=1",
    )
    const error = await core.handle({ operation: 'start', instanceId }).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('端口')
    expect((error as Error).message).not.toContain('private-detail')
  } finally {
    vi.unstubAllEnvs()
    await core.stop()
  }
})

it('同版本记录扩展按标识回写，不进入前端快照或串到其他实例', async () => {
  const core = await service()
  await core.handle({ operation: 'connection-save', connection: local })
  const [first] = await withPack(core, ['甲', '乙'])
  const path = join(core.root, 'launcher.json')
  const raw = JSON.parse(await readFile(path, 'utf8'))
  raw.schemaVersion = 1
  raw.packs[0].customField = 'pack'
  raw.connections[0].customField = 'connection'
  raw.instances[0].customField = 'instance'
  raw.instances[0].storylines[0].customField = 'line'
  await writeFile(path, JSON.stringify(raw))
  await core.initialize()
  expect(JSON.stringify(core.snapshot())).not.toContain('customField')
  await core.handle({ operation: 'preferences', theme: 'light', largeText: true })
  const saved = JSON.parse(await readFile(path, 'utf8'))
  expect(saved.packs[0].customField).toBe('pack')
  expect(saved.connections[0].customField).toBe('connection')
  expect(saved.instances[0]).toMatchObject({
    id: first!.id,
    customField: 'instance',
    storylines: [{ customField: 'line' }],
  })
  expect(JSON.stringify(saved.instances[1])).not.toContain('customField')
})

it('保存偏好并重开后保留连接的多工具协议和基址补全', async () => {
  const core = await service()
  await core.handle({
    operation: 'connection-save',
    connection: { ...deepseek, endpoint: 'https://api.deepseek.com', toolProtocolMode: 'native_multi' },
  })
  await core.close()
  const restored = new LauncherCore(resolve('.'), core.root)
  try {
    await restored.initialize()
    await restored.handle({ operation: 'preferences', theme: 'dark', largeText: true })
    expect(restored.snapshot().connections[0]).toMatchObject({
      endpoint: 'https://api.deepseek.com/v1/chat/completions',
      toolProtocolMode: 'native_multi',
    })
    expect(JSON.parse(await readFile(join(core.root, 'launcher.json'), 'utf8')).connections[0].toolProtocolMode).toBe(
      'native_multi',
    )
  } finally {
    await restored.close()
  }
})

async function zipFixture(core: LauncherCore, prefix = '') {
  const source = packFixture('prototype-g1')
  const path = join(core.root, 'fixture.zip')
  const entries: [string, Buffer][] = []
  for (const file of await readdir(source, { recursive: true })) {
    if (/\.(json|c?js)$/.test(file))
      entries.push([prefix + file.replaceAll('\\', '/'), await readFile(join(source, file))])
  }
  await writeFile(path, zip(entries))
  return path
}

it.each(['', 'pack/'])('B15 retires only a superseded managed ZIP after restart (%s)', async prefix => {
  const core = await service()
  const path = await zipFixture(core, prefix)
  await core.handle({ operation: 'load', path })
  const first = core.snapshot().packs[0]!
  const reopened = new LauncherCore(resolve('.'), core.root)
  await reopened.initialize()
  await reopened.handle({ operation: 'load', path })
  const current = reopened.snapshot().packs[0]!
  expect(current.hash).toBe(first.hash)
  expect(await readdir(join(core.root, 'imported-packs'))).toHaveLength(1)
  expect(await readFile(join(current.path, 'worldpack.source.json'), 'utf8')).toContain(current.id)
  expect((await readFile(path)).length).toBeGreaterThan(0)
})

it('B15 preserves a directory imported directly even if its name resembles a managed ZIP', async () => {
  const core = await service()
  const source = join(core.root, 'imported-packs', '011a8c3a-c7ca-42ac-b373-0311557a0862')
  await cp(packFixture('prototype-g1'), source, { recursive: true })
  await core.handle({ operation: 'load', path: source })
  const manifest = join(source, 'worldpack.source.json')
  const before = await readFile(manifest)
  await core.handle({ operation: 'load', path: await zipFixture(core) })
  expect(await readFile(manifest)).toEqual(before)
})

it('B15 retains a managed directory still referenced by another package', async () => {
  const core = await service()
  const path = await zipFixture(core)
  await core.handle({ operation: 'load', path })
  const source = core.snapshot().packs[0]!.path
  const manifest = join(source, 'worldpack.source.json')
  await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), packId: 'pack:shared' }))
  await core.handle({ operation: 'load', path: source })
  await core.handle({ operation: 'load', path })
  expect(core.snapshot().packs.find(p => p.id === 'pack:shared')?.path).toBe(source)
  expect(await readFile(manifest, 'utf8')).toContain('pack:shared')
})

it('B15 removes an uncommitted import and retains the index and old copy after a failed replacement', async () => {
  const core = await service()
  const path = await zipFixture(core)
  await core.handle({ operation: 'load', path })
  const first = core.snapshot().packs[0]!
  const before = await readdir(join(core.root, 'imported-packs'))
  await writeFile(path, zip([['worldpack.source.json', Buffer.from('{}')]]))
  await expect(core.handle({ operation: 'load', path })).rejects.toThrow()
  expect(core.snapshot().packs).toEqual([first])
  expect(await readdir(join(core.root, 'imported-packs'))).toEqual(before)
  expect(await readFile(join(first.path, 'worldpack.source.json'), 'utf8')).toContain(first.id)
})

it('B15 never discards edits added by the author inside an imported copy', async () => {
  const core = await service()
  const path = await zipFixture(core)
  await core.handle({ operation: 'load', path })
  const note = join(core.snapshot().packs[0]!.path, 'draft.txt')
  await writeFile(note, 'author draft')
  await core.handle({ operation: 'load', path })
  expect(await readFile(note, 'utf8')).toBe('author draft')
})
