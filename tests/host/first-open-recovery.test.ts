import { officialStatusProvider } from '@perspectra/providers/status'
import type { SeamProvider, StatusInstance } from '@perspectra/sdk'
import { Context } from '@deepseek-ai/cordis'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HostCapabilities, MissingCapabilityError } from '../../apps/host/src/host-capabilities.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import * as records from '../../apps/host/src/runtime/plugin-set.ts'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

const dispose: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of dispose.splice(0).reverse()) await close()
})

function fixture(name = 'dynamic-scheduling') {
  const root = mkdtempSync(join(tmpdir(), 'host-first-open-'))
  dispose.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const packPath = join(root, 'pack')
  const dataDirectory = join(root, 'data')
  cpSync(packFixture(name), packPath, { recursive: true })
  async function open(options: Partial<WorldHostOptions> = {}) {
    const runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      models: fakeModels('http://127.0.0.1:1/api/chat', 'openai', 'unused'),
      ...options,
    })
    dispose.push(() => runtime.close())
    return runtime
  }
  return { packPath, dataDirectory, open }
}

it.each(['offline', 'throw'] as const)(
  'retries a required capability that was %s on first open in the same save',
  async fault => {
    const { packPath, dataDirectory, open } = fixture('plugin-capabilities-demo')
    const ctx = new Context()
    dispose.push(async () => {
      await ctx.fiber.dispose()
    })
    const capabilities = new HostCapabilities(ctx)
    let online = false
    const method = { effect: 'external' as const, arguments: { type: 'object' }, result: { type: 'object' } }
    ctx.effect(() =>
      capabilities.register({
        id: 'demo-device',
        version: '0.1.0',
        methods: { confirm: method, queue: method },
        open: async () => {
          if (!online && fault === 'throw') throw new Error('device not ready')
          return {
            availability: () => (online ? 'online' : 'offline'),
            invoke: async () => {
              throw new Error('unexpected call')
            },
            close: async () => {},
          }
        },
      }),
    )
    await expect(open({ capabilities })).rejects.toThrow(
      fault === 'offline' ? MissingCapabilityError : 'device not ready',
    )
    online = true
    await preflightSave(packPath, dataDirectory)
    const recovered = await open({ capabilities })
    expect(records.readPluginSet(dataDirectory)?.seams.status).toBeDefined()
    const before = (await recovered.state()).debug.headSeq
    await recovered.close()
    expect((await preflightSave(packPath, dataDirectory)).kind).toBe('resume')
    expect((await (await open({ capabilities })).state()).debug.headSeq).toBe(before)
  },
)

it('finishes a failed status initialization once without loosening live save validation', async () => {
  const { dataDirectory, open } = fixture('plugin-capabilities-demo')
  const context = new Context()
  dispose.push(async () => {
    await context.fiber.dispose()
  })
  const capabilities = new HostCapabilities(context)
  const method = { effect: 'external' as const, arguments: { type: 'object' }, result: { type: 'object' } }
  context.effect(() =>
    capabilities.register({
      id: 'demo-device',
      version: '0.1.0',
      methods: { confirm: method, queue: method },
      open: async () => ({
        invoke: async () => {
          throw new Error('unexpected call')
        },
        close: async () => {},
      }),
    }),
  )
  let attempts = 0
  const status: SeamProvider<StatusInstance> = {
    ...officialStatusProvider,
    open: async (world, signal) => {
      const instance = await officialStatusProvider.open(world, signal)
      const initialize = instance.initialize.bind(instance)
      instance.initialize = ids => {
        if (++attempts === 1) throw new Error('initialization unavailable')
        return initialize(ids)
      }
      return instance
    },
  }
  const options = { capabilities, plugins: { status } }
  await expect(open(options)).rejects.toThrow()
  expect(attempts).toBe(1)
  const runtime = await open(options)
  await runtime.close()
  await open(options)
  expect(attempts).toBe(2)
  expect(records.readPluginSet(dataDirectory)?.seams.status).toBeDefined()
})

it('allows a pre-activation plugin to leave its own directory without stranding first open', async () => {
  const { packPath, dataDirectory, open } = fixture()
  await expect(
    open({
      plugins: {
        memory: {
          id: 'test-memory',
          version: '1',
          open: async world => {
            mkdirSync(world.dataDirectory, { recursive: true })
            writeFileSync(join(world.dataDirectory, 'local.txt'), 'retain')
            throw new Error('memory unavailable')
          },
        },
      },
    }),
  ).rejects.toThrow()
  expect(existsSync(join(dataDirectory, 'world.sqlite'))).toBe(false)
  await expect(preflightSave(packPath, dataDirectory)).resolves.toMatchObject({ kind: 'new' })
  await open()
  expect(readFileSync(join(dataDirectory, 'plugins/test-memory/local.txt'), 'utf8')).toBe('retain')
})

it('distinguishes an unactivated store opened by a plugin reader from a missing record on a live world', async () => {
  const { packPath, dataDirectory, open } = fixture()
  await expect(
    open({
      plugins: {
        memory: {
          id: 'reading-memory',
          version: '1',
          open: async world => {
            world.world.head()
            throw new Error('memory unavailable')
          },
        },
      },
    }),
  ).rejects.toThrow()
  await expect(preflightSave(packPath, dataDirectory)).resolves.toMatchObject({ kind: 'new' })
  await open()
  expect((await preflightSave(packPath, dataDirectory)).kind).toBe('resume')
})

it('fails before activation for an invalid reflection beat and allows the corrected pack', async () => {
  const { packPath, dataDirectory, open } = fixture()
  const source = join(packPath, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(source, 'utf8'))
  manifest.assetFiles = [...(manifest.assetFiles ?? []), 'cognition-reflection.json']
  writeFileSync(source, JSON.stringify(manifest))
  const reflection = join(packPath, 'cognition-reflection.json')
  writeFileSync(reflection, JSON.stringify({ triggers: [{ kind: 'beat', key: 'missing' }] }))
  await expect(open()).rejects.toThrow('未声明的剧情节拍')
  expect(existsSync(join(dataDirectory, 'world.sqlite'))).toBe(false)
  writeFileSync(reflection, JSON.stringify({ triggers: [] }))
  await expect(preflightSave(packPath, dataDirectory)).resolves.toMatchObject({ kind: 'new' })
  await open()
})

it('does not publish an unrecorded world after a compatibility write failure', async () => {
  const { packPath, dataDirectory, open } = fixture()
  vi.spyOn(records, 'writePluginSet').mockImplementationOnce(() => {
    throw new Error('record rename failed')
  })
  await expect(open()).rejects.toThrow('record rename failed')
  await preflightSave(packPath, dataDirectory)
  const recovered = await open()
  expect(records.readPluginSet(dataDirectory)?.seams.scheduler).toBeDefined()
  await recovered.close()
  unlinkSync(join(dataDirectory, 'plugin-set.json'))
  await expect(open()).rejects.toThrow('缺少 plugin-set.json')
  expect(existsSync(join(dataDirectory, 'plugin-set.json'))).toBe(false)
})

it('keeps refusing an unrelated nonempty directory without a world', async () => {
  const { packPath, dataDirectory } = fixture()
  mkdirSync(join(dataDirectory, 'plugins'), { recursive: true })
  await expect(preflightSave(packPath, dataDirectory)).rejects.toThrow('已有数据')
})
