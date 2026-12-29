import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource, verifyCompiledWorldPackV5 } from '@perspectra/world-pack'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { pluginRequirements, savePluginRequirements } from '../../apps/host/src/editor/plugin-requirements.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { checkPluginRequirements } from '../../apps/host/src/plugin-requirements.ts'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { packFixture } from '../support/pack-fixture.ts'

let dir: string, root: string, file: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'editor-deps-'))
  root = join(dir, 'pack')
  file = join(root, 'worldpack.source.json')
  cpSync(packFixture('investigation'), root, { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const read = () => JSON.parse(readFileSync(file, 'utf8'))
const get = async () =>
  (await runEditorCli(['plugin-requirements', root])) as Awaited<ReturnType<typeof pluginRequirements>>
async function save(base: unknown, rows: unknown) {
  const request = join(dir, 'request.json')
  writeFileSync(request, JSON.stringify({ base, rows }))
  return runEditorCli(['plugin-requirements-save', root, request])
}
const rows = [
  { id: 'lamp', version: '^1.2.0' },
  { id: 'chime', version: '>=2.0.0', optional: true },
]
it('edits only dependency declarations through CLI, preserving the actual compiler identity and Host notices', async () => {
  const before = read()
  const first = await get()
  expect(first.rows).toEqual([])
  await save(first.base, rows)
  expect(read()).toEqual({ ...before, requiresPlugins: rows })
  const book = await get()
  expect(book.rows).toEqual(rows)
  const { directory } = await exportProject(root, join(dir, 'export'))
  const pack = verifyCompiledWorldPackV5(await compileWorldPackSource(directory, []))
  expect(pack.requiresPlugins).toEqual(rows)
  expect(book.notices.join('；')).toEqual(await validateInstalledPack(root, []))
  expect(checkPluginRequirements(pack.requiresPlugins!, [])).toMatchObject([
    { id: 'lamp', kind: 'missing', optional: false },
    { id: 'chime', kind: 'missing', optional: true },
  ])
  const launcher = new LauncherCore(resolve('.'), join(dir, 'isolated-launcher'))
  await launcher.initialize()
  await expect(launcher.checkPackPlugins(directory, { startingGame: true })).rejects.toThrow('缺少插件 lamp')
  await save(book.base, rows.slice(1))
  await expect(launcher.checkPackPlugins(root, { startingGame: true })).resolves.toContain('可选依赖 chime')
  await save((await get()).base, [])
  expect(read()).toEqual(before)
})

it('re-reads only the host’s static metadata, neither importing a module nor changing gameplay selection', async () => {
  const setting = {
    id: 'local',
    path: join(dir, 'only-sidecar.mjs'),
    enabled: true,
    nativeAllowed: true,
    config: { test: 'operator-only' },
  }
  const sidecar = join(dir, 'only-sidecar.plugin.json')
  const install = (version: string, services: string[] = []) =>
    writeFileSync(sidecar, JSON.stringify({ id: 'lamp', name: 'Lamp', version, services }))
  const initial = read()
  install('1.5.0')
  const required = [{ id: 'lamp', version: '^1.2.0', optional: false }]
  const optional = [{ ...required[0], optional: true }]
  await withAuthoringPlugins([setting], async () => {
    const first = await pluginRequirements(root)
    const saved = await savePluginRequirements(root, { base: first.base, rows: required })
    expect(saved.notices).toEqual([])
    expect(JSON.stringify(saved)).not.toContain('operator-only')
    expect(read()).toEqual({ ...initial, requiresPlugins: required })
    install('2.0.0')
    expect((await pluginRequirements(root)).notices[0]).toContain('lamp 的版本是 2.0.0')
    const next = await savePluginRequirements(root, { base: saved.base, rows: optional })
    expect(next.notices[0]).toContain('可选依赖')
    await expect(savePluginRequirements(root, { base: next.base, rows: required, plugins: [] })).rejects.toThrow(
      '版本是 2.0.0',
    )
    install('1.5.0', ['rules'])
    await expect(
      savePluginRequirements(root, { base: next.base, rows: required, plugins: { lamp: {} } }),
    ).rejects.toThrow('未在游戏包 plugins 中选用')
    expect(read()).toEqual({ ...initial, requiresPlugins: optional })
  })
  for (const [overrides, reason] of [
    [{ enabled: false }, '插件没有启用'],
    [{ nativeAllowed: false }, '插件尚未允许'],
  ] as const) {
    const book = await withAuthoringPlugins([{ ...setting, ...overrides }], () => pluginRequirements(root))
    expect(book.notices[0]).toContain(reason)
  }
  writeFileSync(sidecar, '{not-json')
  const book = await withAuthoringPlugins([setting], () => pluginRequirements(root))
  expect(book.notices[0]).toContain('静态清单无法核对')
  expect(JSON.stringify(book)).not.toContain(dir)
})

it('preserves concurrent unrelated changes and explicit empty declarations, refusing stale dependencies', async () => {
  const original = read()
  writeFileSync(file, JSON.stringify({ ...original, requiresPlugins: [] }))
  const bytes = readFileSync(file, 'utf8')
  const { base } = await get()
  await save(base, [])
  expect(readFileSync(file, 'utf8')).toEqual(bytes)
  const concurrent = {
    ...original,
    plugins: { ...original.plugins, 'extra-plugin': { version: '1.0.0' } },
    services: { ...original.services, status: 'official-status' },
    requiresPlugins: [],
  }
  writeFileSync(file, JSON.stringify(concurrent))
  await save(base, rows)
  const expected = { ...concurrent, requiresPlugins: rows }
  expect(read()).toEqual(expected)
  expect(await save(base, [])).toMatchObject({
    field: 'requiresPlugins',
    current: { requiresPlugins: rows },
    proposed: [],
  })
  expect(read()).toEqual(expected)
})

it('refuses invalid IDs, duplicate declarations, unusable ranges and unknown fields without writing', async () => {
  const { base } = await get()
  const before = readFileSync(file, 'utf8')
  for (const bad of [
    [rows[0], rows[0]],
    [{ ...rows[0], optional: 0 }],
    [{ ...rows[0], unknown: true }],
    [{ ...rows[0], id: 'Bad' }],
    ...['*', '^1.0.0-beta', '>=01.2.3', '9007199254740992.0.0'].map(version => [{ ...rows[0], version }]),
  ]) {
    await expect(save(base, bad)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toEqual(before)
  }
})

it('never normalizes duplicate JSON keys in an externally edited source', async () => {
  const { base } = await get()
  const bad = readFileSync(file, 'utf8').replace('{', '{"packId":"pack:unrelated",')
  writeFileSync(file, bad)
  await expect(save(base, rows)).rejects.toThrow()
  expect(readFileSync(file, 'utf8')).toEqual(bad)
})
