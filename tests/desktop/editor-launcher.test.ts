import { packFixture } from '../support/pack-fixture.ts'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'

const KITCHEN = packFixture('kitchen')
const CONNECTION = '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10'
const roots: string[] = []
const cores: LauncherCore[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(cores.splice(0).map(core => core.close()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
async function service() {
  const root = await mkdtemp(join(tmpdir(), 'perspectra-editor-launcher-'))
  roots.push(root)
  const core = new LauncherCore(resolve('.'), root)
  await core.initialize()
  cores.push(core)
  return core
}
async function withSweetDays(core: LauncherCore) {
  const path = join(core.root, 'sweet-days')
  await cp(KITCHEN, path, { recursive: true })
  await core.handle({ operation: 'load', path })
  return { path, packageId: core.snapshot().packs[0]!.id }
}
const openEditor = async (core: LauncherCore, packageId: string) =>
  new URL(((await core.handle({ operation: 'editor-open', packageId })) as { url: string }).url)
function request(url: URL, operation: string, token = url.hash.slice(7)) {
  return fetch(new URL('/api/editor', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-editor-token': token },
    body: JSON.stringify({ operation }),
  })
}
const openHome = async (core: LauncherCore) =>
  new URL(((await core.handle({ operation: 'editor-open', home: true })) as { url: string }).url)
describe('Launcher pack editor', () => {
  it('opens a separate Studio picker without importing or creating a player instance', async () => {
    const core = await service()
    await expect(core.handle({ operation: 'editor-open' })).rejects.toThrow('世界包不存在')
    const home = await openHome(core)
    expect(home.pathname).toBe('/editor/')
    expect((await openHome(core)).href).toBe(home.href)
    expect((await request(home, 'workspace-status', '')).status).toBe(401)
    expect(await (await request(home, 'workspace-status')).json()).toEqual({ opened: false, picker: true })
    const directory = join(core.root, 'station')
    const response = await fetch(new URL('/api/editor', home), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-editor-token': home.hash.slice(7) },
      body: JSON.stringify({
        operation: 'workspace-select',
        create: true,
        directory,
        title: '末班车',
        player: '小满',
        companion: '阿离',
        location: '候车厅',
      }),
    })
    expect(response.status).toBe(200)
    const { workspace } = await response.json()
    expect(workspace).toBeTruthy()
    expect(existsSync(join(directory, 'worldpack.source.json'))).toBe(true)
    expect(core.snapshot().packs).toEqual([])
    expect(core.snapshot().instances).toEqual([])
    const { packageId } = await withSweetDays(core)
    const pack = await openEditor(core, packageId)
    expect(await (await request(pack, 'workspace-status')).json()).toEqual({ opened: true, picker: false })
    expect(pack.origin).not.toBe(home.origin)
    const launch = await fetch(new URL('/api/editor', home), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-editor-token': home.hash.slice(7) },
      body: JSON.stringify({ operation: 'launch', workspace, directory: KITCHEN, packageId }),
    })
    expect(await launch.json()).toEqual({ requested: true })
    const poll = () => core.handle({ operation: 'snapshot', poll: true }) as Promise<{ editorLaunch?: string }>
    const target = (await poll()).editorLaunch
    expect(target).toBeTruthy()
    expect(target).not.toBe(packageId)
    expect((await poll()).editorLaunch).toBe(target)
    expect(core.snapshot().packs).toHaveLength(1)
    await core.handle({ operation: 'editor-prepare', packageId: target })
    expect((await poll()).editorLaunch).toBeUndefined()
    expect(core.snapshot().packs.find(p => p.id === target)?.title).toBe('末班车')
    expect(core.snapshot().instances).toHaveLength(0)
    await expect(core.handle({ operation: 'editor-prepare', packageId: target })).rejects.toThrow('已失效')
    await core.handle({ operation: 'editor-close' })
    await expect(request(home, 'workspace-status')).rejects.toThrow()
  }, 60_000)
  it('hands off only the bound work and requires a configured launcher model before starting', async () => {
    const core = await service()
    const { packageId } = await withSweetDays(core)
    const url = await openEditor(core, packageId)
    expect((await request(url, 'launch', '')).status).toBe(401)
    for (const operation of ['interaction-preview', 'activity-page-preview', 'rpg-preview', 'opening'])
      expect((await request(url, operation)).ok).toBe(false)
    expect(await (await request(url, 'launch')).json()).toEqual({ requested: true })
    expect((await request(url, 'launch')).ok).toBe(false)
    await expect(core.handle({ operation: 'editor-prepare', packageId, blocked: true })).rejects.toThrow('正在进行')
    expect(await core.handle({ operation: 'snapshot', poll: true })).not.toHaveProperty('editorLaunch')
    expect((await request(url, 'launch')).ok).toBe(true)
    await core.handle({ operation: 'editor-prepare', packageId })
    await core.handle({ operation: 'create', packageId, name: '第一次游玩' })
    const instance = core.snapshot().instances[0]!
    expect(instance.needsModel).toBe(true)
    await expect(core.handle({ operation: 'start', instanceId: instance.id })).rejects.toThrow('选择模型')
    expect(core.snapshot().core.state).toBe('idle')
  }, 60_000)
  it('does not replace a game library entry with another directory sharing the same pack ID', async () => {
    const core = await service()
    const { packageId, path } = await withSweetDays(core)
    const home = await openHome(core)
    const post = (data: object) =>
      fetch(new URL('/api/editor', home), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-editor-token': home.hash.slice(7) },
        body: JSON.stringify(data),
      })
    const { workspace } = await (await post({ operation: 'workspace-select', directory: KITCHEN })).json()
    expect((await post({ operation: 'launch', workspace })).ok).toBe(true)
    await expect(core.handle({ operation: 'editor-prepare', packageId })).rejects.toThrow('其他目录')
    expect(core.snapshot().packs.map(p => p.path)).toEqual([path])
    expect(core.snapshot().instances).toEqual([])
  }, 60_000)
  it('opens the selected source in an authenticated editor without creating an instance', async () => {
    const core = await service()
    const { packageId } = await withSweetDays(core)
    const before = await readFile(join(core.root, 'launcher.json'), 'utf8')
    const url = await openEditor(core, packageId)
    expect(url.pathname).toBe('/editor/')
    expect((await openEditor(core, packageId)).href).toBe(url.href)
    expect((await request(url, 'records', '')).status).toBe(401)
    expect((await (await request(url, 'records')).json()).records.length).toBeGreaterThan(0)
    for (const path of ['/lens/', '/api/lens', '/api/lens/status']) {
      expect((await fetch(new URL(path, url))).status).toBe(404)
    }
    expect(core.snapshot().instances).toEqual([])
    expect(await readFile(join(core.root, 'launcher.json'), 'utf8')).toBe(before)
    expect(existsSync(join(core.root, 'instances'))).toBe(false)
    await expect(openEditor(core, 'pack:none')).rejects.toThrow('世界包不存在')
    await core.handle({ operation: 'editor-close' })
    await expect(request(url, 'records')).rejects.toThrow()
  }, 60_000)

  it('suspends source edits during a running game and enables them again after stop', async () => {
    const core = await service()
    await core.handle({
      operation: 'connection-save',
      connection: {
        id: CONNECTION,
        name: '本地',
        protocol: 'openai',
        endpoint: 'http://127.0.0.1:8046/v1/chat/completions',
      },
    })
    const { packageId } = await withSweetDays(core)
    await core.handle({
      operation: 'create',
      packageId,
      name: '试玩',
      models: { decision: { connectionId: CONNECTION, model: 'fixture' } },
    })
    const instanceId = core.snapshot().instances[0]!.id
    const runtime = join(core.root, 'fake-runtime')
    await mkdir(runtime)
    await writeFile(
      join(runtime, 'playtest.mjs'),
      "process.on('message', m => { if (m.type === 'shutdown') process.disconnect() })\n" +
        "process.send({ type: 'ready', port: 12345, token: 'a'.repeat(64), frontendMode: 'sandbox' })\n",
    )

    const editor = await openEditor(core, packageId)
    const home = await openHome(core)
    vi.stubEnv('PERSPECTRA_RUNTIME_ROOT', runtime)
    vi.stubEnv('HCW_HINDSIGHT_PYTHON', process.execPath)
    await core.handle({ operation: 'start', instanceId })
    expect(core.snapshot().core.state).toBe('running')
    await expect(openEditor(core, packageId)).rejects.toThrow('结束游戏')
    await expect(openHome(core)).rejects.toThrow('结束游戏')
    expect((await (await request(home, 'workspace-select')).json()).error).toContain('结束游戏')
    expect((await (await request(editor, 'record-save')).json()).error).toContain('结束游戏')
    expect((await (await request(editor, 'launch')).json()).error).toContain('结束游戏')
    await core.handle({ operation: 'stop' })
    expect((await (await request(editor, 'open')).json()).graphs).toBeDefined()
  }, 120_000)
})
