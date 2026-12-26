import { EventEmitter } from 'node:events'
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { DEFAULT_AUDIO, DEFAULT_READING } from '../../apps/host/src/play-settings.ts'
import { packFixture } from '../support/pack-fixture.ts'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async original => ({ ...(await original<typeof import('node:child_process')>()), spawn }))
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

const launchers: LauncherCore[] = []
afterEach(async () => {
  vi.mocked(rename).mockReset()
  spawn.mockReset()
  for (const core of launchers.splice(0)) {
    await core.close()
    await rm(core.root, { recursive: true, force: true })
  }
})

async function setup() {
  const core = new LauncherCore(resolve('.'), await mkdtemp(join(tmpdir(), 'launcher-consistency-')))
  launchers.push(core)
  await core.initialize()
  const path = join(core.root, 'source')
  await cp(packFixture('prototype-g1'), path, { recursive: true })
  await core.handle({ operation: 'load', path })
  const pack = core.snapshot().packs[0]!
  const id = '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10'
  await core.handle({
    operation: 'connection-save',
    connection: { id, name: 'fixture', protocol: 'openai', endpoint: 'http://127.0.0.1:8046/v1/chat/completions' },
  })
  await core.handle({
    operation: 'create',
    packageId: pack.id,
    name: 'first',
    models: { decision: { connectionId: id, model: 'fixture' } },
  })
  const instance = core.snapshot().instances[0]!
  const child = new EventEmitter()
  spawn.mockImplementation(() => {
    queueMicrotask(() => child.emit('message', { type: 'ready', port: 12345, token: 'a'.repeat(64) }))
    return child
  })
  const start = () => core.handle({ operation: 'start', instanceId: instance.id })
  async function change(packId: string) {
    for (const [file, update] of [
      ['worldpack.source.json', { packId, packVersion: '9.1.0' }],
      ['world.json', { title: '新标题' }],
    ] as const) {
      const target = join(path, file)
      await writeFile(target, JSON.stringify({ ...JSON.parse(await readFile(target, 'utf8')), ...update }))
    }
  }
  return { core, pack, instance, child, start, change }
}

it('A35 rejects a directory that now holds another pack, including after restart and explicit B import', async () => {
  const { core, pack, instance, change } = await setup()
  await change('pack:another')
  const reopened = new LauncherCore(resolve('.'), core.root)
  await reopened.initialize()
  expect(reopened.snapshot().packs).toEqual([pack])
  expect(reopened.snapshot().packDetails[pack.id]?.error).toMatch(/重新载入/)
  await reopened.handle({ operation: 'load', path: pack.path })
  expect(reopened.snapshot().packs.map(p => p.id)).toEqual([pack.id, 'pack:another'])
  await expect(reopened.handle({ operation: 'create', packageId: pack.id, name: 'wrong' })).rejects.toThrow(/重新载入/)
  expect(reopened.snapshot().instances).toEqual([instance])
})

it('A35 refuses a changed pack ID before first play even without restarting', async () => {
  const { core, pack, instance, start, change } = await setup()
  await change('pack:another')
  await expect(start()).rejects.toThrow(/重新载入/)
  expect(spawn).not.toHaveBeenCalled()
  expect(core.snapshot().packs).toEqual([pack])
  expect(core.snapshot().instances).toEqual([instance])
})

it('A35 updates version, title and hash together while preserving existing save bindings', async () => {
  const { core, pack, instance, change } = await setup()
  await change(pack.id)
  const reopened = new LauncherCore(resolve('.'), core.root)
  await reopened.initialize()
  const edited = reopened.snapshot().packs[0]!
  expect(edited).toMatchObject({ id: pack.id, title: '新标题', version: '9.1.0' })
  expect(edited.hash).not.toBe(pack.hash)
  expect(reopened.snapshot().instances).toEqual([instance])
  await reopened.handle({ operation: 'create', packageId: pack.id, name: 'new' })
  expect(reopened.snapshot().instances[1]).toMatchObject({ packageVersion: edited.version, packHash: edited.hash })
  await reopened.handle({ operation: 'start', instanceId: instance.id })
  expect(reopened.snapshot().instances[0]).toMatchObject({ packageVersion: edited.version, packHash: edited.hash })
  await reopened.close()
})

it.each(['stage', 'settings'])('A35 serializes index changes when %s writes first', async first => {
  const { core, child, start } = await setup()
  await start()
  const { rename: replace } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const writing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const complete = Promise.withResolvers<void>()
  vi.mocked(rename)
    .mockImplementationOnce(async (from, to) => {
      writing.resolve()
      await release.promise
      await replace(from, to)
    })
    .mockImplementationOnce(async (from, to) => {
      await replace(from, to)
      complete.resolve()
    })
  const stage = () =>
    child.emit('message', {
      type: 'stage-preferences',
      preferences: { ...DEFAULT_AUDIO, ...DEFAULT_READING, appearance: 'dark', volume: 35 },
    })
  const settings = () => core.handle({ operation: 'settings', largeText: true })
  const saved = first === 'stage' ? stage() : settings()
  await writing.promise
  const second = first === 'stage' ? settings() : stage()
  release.resolve()
  await Promise.all([saved, second, complete.promise])
  const reopened = new LauncherCore(resolve('.'), core.root)
  await reopened.initialize()
  expect(reopened.snapshot().preferences).toMatchObject({ largeText: true, theme: 'dark', audio: { volume: 35 } })
  expect(core.snapshot().preferences).toEqual(reopened.snapshot().preferences)
})

it('A35 rejects a failed save without publishing its changes or poisoning the next write', async () => {
  const { core } = await setup()
  vi.mocked(rename).mockRejectedValueOnce(new Error('fixture rename failure'))
  const failed = core.handle({ operation: 'settings', largeText: true })
  const next = core.handle({ operation: 'preferences', theme: 'light', largeText: false, memoryNone: true })
  await expect(failed).rejects.toThrow('fixture rename failure')
  await next
  expect(core.snapshot().preferences).toMatchObject({ largeText: false, theme: 'light', memoryNone: true })
  expect(JSON.parse(await readFile(join(core.root, 'launcher.json'), 'utf8')).preferences).toEqual(
    core.snapshot().preferences,
  )
})

it('B19 preserves exit while a ready child is waiting for lastPlayedAt to be saved', async () => {
  const { core, child, start } = await setup()
  const { rename: replace } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    child.emit('exit', 1)
    await replace(from, to)
  })
  await expect(start()).rejects.toThrow(/游戏进程已退出/)
  expect(core.snapshot().core).toMatchObject({ state: 'error', message: expect.stringContaining('已退出') })
  await expect(core.handle({ operation: 'open' })).rejects.toThrow('游戏尚未启动')
  await start()
  expect(core.snapshot().core.state).toBe('running')
})
