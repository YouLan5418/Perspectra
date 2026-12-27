import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { officialStatusProvider } from '@perspectra/providers/status'
import type { DiceInstance, SeamProvider, StatusInstance } from '@perspectra/sdk'
import { Context } from '@deepseek-ai/cordis'
import { WorldApplication } from '@perspectra/core'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HostCapabilities, MissingCapabilityError } from '../../apps/host/src/host-capabilities.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import * as records from '../../apps/host/src/runtime/plugin-set.ts'
import * as content from '../../apps/host/src/runtime/pack-content.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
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

it('releases generated content exactly once before, during and after the handoff to the world scope', async () => {
  const { packPath, open } = fixture()
  const path = join(packPath, 'worldpack.source.json')
  const pack = JSON.parse(readFileSync(path, 'utf8'))
  const entry = 'gameplay.cjs'
  pack.scripts = { gameplay: { entry } }
  pack.assetFiles = [...(pack.assetFiles ?? []), entry]
  writeFileSync(path, JSON.stringify(pack))
  writeFileSync(
    join(packPath, entry),
    `module.exports = {
    id:'lifetime-test', version:'1', dataVersion:1, requiredServices:['dice'],
    configSchema:{type:'object',properties:{},additionalProperties:false}, operations:[]
  }`,
  )
  const load = content.loadPackContent
  const closed = vi.fn()
  vi.spyOn(content, 'loadPackContent').mockImplementation((...args) => {
    const generated = load(...args)!
    return {
      ...generated,
      close() {
        closed(generated)
        generated.close()
      },
    }
  })
  const composition = assembleRoleplay()
  const { dice: _dice, ...mechanisms } = composition.mechanisms
  await expect(open({ composition: { ...composition, mechanisms } })).rejects.toThrow('GAMEPLAY_SERVICE_MISSING')
  expect(closed).toHaveBeenCalledTimes(1)
  const create = WorldApplication.prototype.createInstanceScope
  const scope = vi
    .spyOn(WorldApplication.prototype, 'createInstanceScope')
    .mockRejectedValueOnce(new Error('scope unavailable'))
  await expect(open()).rejects.toThrow('scope unavailable')
  expect(closed).toHaveBeenCalledTimes(2)
  scope.mockImplementationOnce(async function (this: WorldApplication, options) {
    const created = await create.call(this, options)
    vi.spyOn(created.context, 'provide').mockImplementationOnce(() => {
      throw new Error('binding unavailable')
    })
    return created
  })
  await expect(open()).rejects.toThrow('binding unavailable')
  expect(closed).toHaveBeenCalledTimes(3)

  const closeDice = vi.fn()
  const invalidDice = {
    ...composition.mechanisms.dice!,
    open: async () => ({ close: closeDice }) as unknown as DiceInstance,
  }
  await expect(open({ plugins: { dice: invalidDice } })).rejects.toThrow('open:roll')
  expect(closeDice).toHaveBeenCalledTimes(1)
  expect(closed).toHaveBeenCalledTimes(4)
  const world = await open()
  expect(closed).toHaveBeenCalledTimes(4)
  await world.close()
  await world.close()
  expect(closed).toHaveBeenCalledTimes(5)
})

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

it.each(['interrupted', 'foreign', 'dropped', 'unmarked', 'mismatched'] as const)(
  'recovers only a marked pristine first WAL file (%s)',
  async kind => {
    const { packPath, dataDirectory, open } = fixture()
    mkdirSync(dataDirectory)
    const { packId } = JSON.parse(readFileSync(join(packPath, 'worldpack.source.json'), 'utf8'))
    if (kind !== 'unmarked')
      writeFileSync(join(dataDirectory, '.world-initializing'), kind === 'mismatched' ? 'pack:elsewhere' : packId)
    const file = join(dataDirectory, 'world.sqlite')
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
  import {DatabaseSync} from 'node:sqlite'
  const db=new DatabaseSync(process.argv[1])
  db.exec("PRAGMA journal_mode=WAL")
  if(process.argv[2]==='dropped')db.exec('CREATE TABLE former(id INTEGER); DROP TABLE former')
  if(process.argv[2]==='foreign')db.exec('CREATE TABLE retained (id INTEGER); INSERT INTO retained VALUES(1)')
  db.exec('BEGIN IMMEDIATE; PRAGMA application_id=999; CREATE TABLE interrupted (id INTEGER)')
  process.exit(71)
 `,
        file,
        kind,
      ],
      { windowsHide: true },
    )
    expect(child.status, child.stderr?.toString()).toBe(71)
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      expect(db.prepare('PRAGMA application_id').get()).toMatchObject({ application_id: 0 })
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 0 })
      expect(
        db
          .prepare('SELECT name FROM sqlite_schema')
          .all()
          .map(row => row.name),
      ).toEqual(kind === 'foreign' ? ['retained'] : [])
    } finally {
      db.close()
    }
    if (kind !== 'interrupted') {
      await expect(preflightSave(packPath, dataDirectory)).rejects.toThrow()
      await expect(open()).rejects.toThrow()
      return
    }
    await expect(preflightSave(packPath, dataDirectory)).resolves.toMatchObject({ kind: 'new' })
    const first = await open()
    const state = await first.state()
    await first.close()
    expect((await preflightSave(packPath, dataDirectory)).kind).toBe('resume')
    expect((await (await open()).state()).debug.headSeq).toBe(state.debug.headSeq)
  },
)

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
