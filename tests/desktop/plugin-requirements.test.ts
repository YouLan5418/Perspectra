import { spawnSync } from 'node:child_process'
import { packFixture } from '../support/pack-fixture.ts'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileWorldPackSource, verifyCompiledWorldPackV5 } from '@perspectra/world-pack'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import {
  checkPluginRequirements,
  requirementMessage,
  satisfiesVersion,
  type RequirementProblem,
} from '../../apps/host/src/plugin-requirements.ts'

const roots: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})
const LOCKED = fileURLToPath(new URL('../../examples/host-plugins/locked-room.mjs', import.meta.url))
const DYNAMIC_HASH = 'sha256:e2542e11fe87eaadefa291d6bf4438c79602109b38db9c664d598c7dc9ade8cc'

async function packWith(requiresPlugins: unknown): Promise<string> {
  const pack = await mkdtemp(join(tmpdir(), 'perspectra-requires-'))
  roots.push(pack)
  await cp(packFixture('dynamic-scheduling'), pack, { recursive: true })
  const file = join(pack, 'worldpack.source.json')
  const source = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...source, requiresPlugins }, null, 2))
  return pack
}
const compile = (pack: string) => compileWorldPackSource(pack, [])

const local = {
  id: '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10',
  name: '本地',
  protocol: 'openai',
  endpoint: 'http://127.0.0.1:8046/v1/chat/completions',
} as const
async function launcherWith(pack: string) {
  const root = await mkdtemp(join(tmpdir(), 'perspectra-requires-launcher-'))
  roots.push(root)
  const core = new LauncherCore(resolve('.'), root)
  await core.initialize()
  await core.handle({ operation: 'connection-save', connection: local })
  await core.handle({ operation: 'load', path: pack })
  await core.handle({
    operation: 'create',
    packageId: core.snapshot().packs[0]!.id,
    name: '依赖测试',
    models: { decision: { connectionId: local.id, model: 'fixture' } },
  })
  return { core, instanceId: core.snapshot().instances[0]!.id }
}

describe('version ranges', () => {
  it('holds the first nonzero caret component and never treats prereleases as stable', () => {
    expect(satisfiesVersion('0.0.1', '^0.0.1')).toBe(true)
    expect(satisfiesVersion('0.0.9', '^0.0.1')).toBe(false)
    expect(satisfiesVersion('1.2.3-beta.1', '1.2.3')).toBe(false)
    expect(satisfiesVersion('1.2.3-beta.1', '>=1.2.0')).toBe(false)
    expect(satisfiesVersion('1.2.3+build.7', '1.2.3')).toBe(true)
  })

  it('accepts exact, caret and at-least ranges', () => {
    expect(satisfiesVersion('1.2.3', '1.2.3')).toBe(true)
    expect(satisfiesVersion('1.2.4', '1.2.3')).toBe(false)
    expect(satisfiesVersion('1.9.0', '^1.2.0')).toBe(true)
    expect(satisfiesVersion('2.0.0', '^1.2.0')).toBe(false)
    expect(satisfiesVersion('0.1.5', '^0.1.0')).toBe(true)
    expect(satisfiesVersion('0.2.0', '^0.1.0')).toBe(false)
    expect(satisfiesVersion('3.0.0', '>=1.2.3')).toBe(true)
    expect(satisfiesVersion('1.2.2', '>=1.2.3')).toBe(false)
    expect(satisfiesVersion('not-a-version', '>=1.2.3')).toBe(false)
  })
})

describe('checking requirements', () => {
  const required = [
    { id: 'gone', version: '^1.0.0' },
    { id: 'off', version: '^1.0.0' },
    { id: 'old', version: '^2.0.0' },
    { id: 'fine', version: '^1.0.0' },
    { id: 'extra', version: '^1.0.0', optional: true },
  ]
  const installed = [
    { id: 'off', version: '1.0.0', nativeAllowed: true, enabled: false },
    { id: 'old', version: '1.5.0', nativeAllowed: true, enabled: true },
    { id: 'fine', version: '1.1.0', nativeAllowed: true, enabled: true },
  ]

  it('lists every missing, disabled and mismatched plugin at once', () => {
    const problems = checkPluginRequirements(required, installed)
    expect(problems.map(problem => [problem.id, problem.kind])).toEqual([
      ['gone', 'missing'],
      ['off', 'disabled'],
      ['old', 'version'],
      ['extra', 'missing'],
    ])
    const message = requirementMessage(problems.filter(problem => !problem.optional))
    for (const id of ['gone', 'off', 'old']) expect(message).toContain(id)
    expect(message).toContain('1.5.0')
  })

  it('does not let a plugin without a manifest id satisfy a requirement', () => {
    const problems: RequirementProblem[] = checkPluginRequirements(
      [{ id: 'fine', version: '^1.0.0' }],
      [{ nativeAllowed: true, enabled: true }],
    )
    expect(problems[0]!.kind).toBe('missing')
  })

  it('only warns about an optional requirement', () => {
    expect(checkPluginRequirements(required, installed).find(problem => problem.id === 'extra')?.optional).toBe(true)
  })

  it('does not count an enabled but unallowed module as loaded', () => {
    expect(
      checkPluginRequirements(
        [{ id: 'denied', version: '^1.0.0' }],
        [{ id: 'denied', version: '1.0.0', nativeAllowed: false, enabled: true }],
      )[0]!.kind,
    ).toBe('disabled')
  })
})

describe('world packs', () => {
  it('keeps requiresPlugins in the compiled pack', async () => {
    const compiled = await compile(await packWith([{ id: 'locked-room', version: '^0.1.0' }]))
    expect(compiled.requiresPlugins).toEqual([{ id: 'locked-room', version: '^0.1.0' }])
    expect(compiled.packHash).not.toBe(DYNAMIC_HASH)
  })

  it('survives the check every world goes through when it opens', async () => {
    const compiled = await compile(await packWith([{ id: 'locked-room', version: '^0.1.0' }]))
    expect(verifyCompiledWorldPackV5(compiled).requiresPlugins).toEqual([{ id: 'locked-room', version: '^0.1.0' }])
  })

  it('rejects a malformed requiresPlugins when compiling', async () => {
    await expect(compile(await packWith([{ id: 'Bad Id', version: '^0.1.0' }]))).rejects.toThrow()
    await expect(compile(await packWith([{ id: 'ok', version: 'latest' }]))).rejects.toThrow()
    await expect(compile(await packWith([{ id: 'ok', version: '1.0.0', extra: true }]))).rejects.toThrow()
    await expect(
      compile(
        await packWith([
          { id: 'ok', version: '1.0.0' },
          { id: 'ok', version: '2.0.0' },
        ]),
      ),
    ).rejects.toThrow()
  })

  it('preserves a verifiable hash for explicit selections when requiresPlugins is absent', async () => {
    const compiled = await compile(packFixture('dynamic-scheduling'))
    expect(verifyCompiledWorldPackV5(compiled).packHash).toBe(compiled.packHash)
    expect(compiled.plugins).toHaveProperty('pack-scripts')
    expect('requiresPlugins' in compiled).toBe(false)
  })
})

describe('launcher', () => {
  it('refuses to launch and lists every problem', async () => {
    const { core, instanceId } = await launcherWith(
      await packWith([
        { id: 'locked-room', version: '^0.1.0' },
        { id: 'another', version: '^1.0.0' },
      ]),
    )
    await expect(core.handle({ operation: 'start', instanceId })).rejects.toThrow(/locked-room[\s\S]*another/u)
    expect(core.snapshot().core.state).toBe('idle')
  })

  it('A33 checks both enabling and pack selection before accepting a required rule', async () => {
    const { core, instanceId } = await launcherWith(await packWith([{ id: 'locked-room', version: '^0.1.0' }]))
    await core.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      hostPlugins: [
        {
          id: 'mine',
          path: LOCKED,
          nativeAllowed: true,
          enabled: false,
          config: { locationId: 'location:front-room' },
        },
      ],
    })
    await expect(core.handle({ operation: 'start', instanceId })).rejects.toThrow('没有启用')
    await core.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      hostPlugins: [
        {
          id: 'mine',
          path: LOCKED,
          nativeAllowed: true,
          enabled: true,
          config: { locationId: 'location:front-room' },
        },
      ],
    })
    const pack = core.snapshot().packs[0]!.path
    await expect(core.checkPackPlugins(pack)).rejects.toThrow(/locked-room.*plugins/)
    const file = join(pack, 'worldpack.source.json')
    const source = JSON.parse(await readFile(file, 'utf8'))
    source.plugins['locked-room'] = { version: '0.1.0' }
    await writeFile(file, JSON.stringify(source))
    await expect(core.checkPackPlugins(pack)).resolves.toBe('')
  })

  // The launcher only sees the manifest; the game process finds out the plugin cannot load.
  it('tells the player when the game process refuses a plugin the launcher could not judge', async () => {
    const { core, instanceId } = await launcherWith(await packWith([{ id: 'needs-new-host', version: '^1.0.0' }]))
    const directory = await mkdtemp(join(tmpdir(), 'perspectra-requires-plugin-'))
    roots.push(directory)
    const path = join(directory, 'needs-new-host.mjs')
    await writeFile(path, `export const hostApi = '9.0'; export default () => {}`)
    await writeFile(
      join(directory, 'needs-new-host.plugin.json'),
      JSON.stringify({ id: 'needs-new-host', name: '要新宿主', version: '1.0.0', services: [] }),
    )
    await core.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      hostPlugins: [{ id: 'needs-new-host', path, nativeAllowed: true, enabled: true, config: {} }],
    })
    const failure = String(await core.handle({ operation: 'start', instanceId }).catch((error: Error) => error))
    expect(failure).toContain('插件 needs-new-host 宿主 API 版本不兼容')
    expect(failure).toContain('needs-new-host')
    expect(failure).not.toContain('Core 初始化失败')
    expect(core.snapshot().core.state).toBe('idle')
  }, 60_000)

  it('notes a missing optional plugin without refusing', async () => {
    const { core } = await launcherWith(await packWith([{ id: 'locked-room', version: '^0.1.0', optional: true }]))
    await expect(core.checkPackPlugins(core.snapshot().packs[0]!.path)).resolves.toContain('locked-room')
  })
})

describe('game process', () => {
  it('counts a plugin the loader skipped as not in force', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = await mkdtemp(join(tmpdir(), 'perspectra-optional-plugin-'))
    roots.push(root)
    const path = join(root, 'locked-room.mjs')
    await writeFile(path, "throw new Error('配置校验失败时不应执行模块')")
    await writeFile(
      join(root, 'locked-room.plugin.json'),
      JSON.stringify({
        id: 'locked-room',
        name: '可选外围插件',
        version: '0.1.0',
        services: ['playerFeed'],
        config: { room: { type: 'string', title: '房间', required: true } },
      }),
    )
    const session = await loadHostPlugins([{ id: 'mine', nativeAllowed: true, enabled: true, path, config: {} }])
    try {
      expect(session.skipped).toEqual([{ id: 'mine', reason: 'config', detail: '请先填写：房间。' }])
      expect(session.installed).toEqual([{ id: 'locked-room', version: '0.1.0', nativeAllowed: true, enabled: false }])
      expect(checkPluginRequirements([{ id: 'locked-room', version: '^0.1.0' }], session.installed)[0]!.kind).toBe(
        'disabled',
      )
    } finally {
      await session.close()
    }
  })

  it('counts a loaded plugin as in force', async () => {
    const session = await loadHostPlugins([
      {
        id: 'mine',
        nativeAllowed: true,
        enabled: true,
        path: LOCKED,
        config: { locationId: 'location:front-room' },
      },
    ])
    try {
      expect(checkPluginRequirements([{ id: 'locked-room', version: '^0.1.0' }], session.installed)).toEqual([])
    } finally {
      await session.close()
    }
  })
})

it('checks the required range of a selected native rule at installed and CLI validation', async () => {
  const pack = await packWith([{ id: 'locked-room', version: '>=1.0.0' }])
  const sourceFile = join(pack, 'worldpack.source.json')
  const source = JSON.parse(await readFile(sourceFile, 'utf8'))
  source.plugins['locked-room'] = { version: '0.1.0' }
  const settings = [
    { id: 'slot', path: LOCKED, nativeAllowed: true, enabled: true, config: { locationId: 'location:front-room' } },
  ]
  const settingsFile = join(pack, 'plugins-test.json')
  await writeFile(settingsFile, JSON.stringify(settings))
  await writeFile(sourceFile, JSON.stringify(source))
  const cli = () =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--import',
        'tsx',
        'apps/host/src/cli/worldpack.ts',
        'validate',
        pack,
        '--plugins',
        settingsFile,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
  const rejected = cli()
  expect.soft(rejected.status, rejected.stderr).toBe(1)
  expect.soft(rejected.stderr).toMatch(/locked-room.*1\.0\.0/u)
  await expect.soft(validateInstalledPack(pack, settings)).rejects.toThrow(/locked-room.*1\.0\.0/u)
  source.requiresPlugins[0].optional = true
  await writeFile(sourceFile, JSON.stringify(source))
  await expect(validateInstalledPack(pack, settings)).resolves.toMatch(/locked-room.*1\.0\.0/u)
  const accepted = cli()
  expect(accepted.status, accepted.stderr).toBe(0)
}, 30000)

it('A33 the shipped locked-room rule survives installed-pack validation and formal gameplay selection', async () => {
  const pack = await packWith([{ id: 'locked-room', version: '^0.1.0' }])
  const file = join(pack, 'worldpack.source.json')
  const source = JSON.parse(await readFile(file, 'utf8'))
  source.plugins['locked-room'] = { version: '0.1.0' }
  await writeFile(file, JSON.stringify(source))
  const settings = [
    {
      id: 'local-name',
      path: LOCKED,
      nativeAllowed: true,
      enabled: true,
      config: { locationId: 'location:front-room' },
    },
  ]
  await validateInstalledPack(pack, settings)
  const compiled = await compile(pack)
  const host = await loadHostPlugins(settings, {}, {}, { gameplayIds: Object.keys(compiled.plugins ?? {}) })
  try {
    expect(checkPluginRequirements(compiled.requiresPlugins ?? [], host.installed)).toEqual([])
    expect(host.seams.rules).toContainEqual(expect.objectContaining({ id: 'locked-room' }))
  } finally {
    await host.close()
  }
})

it('A33 selects an explicitly additive wakeup without occupying a replacement scheduler', async () => {
  const root = await mkdtemp(join(tmpdir(), 'perspectra-wakeup-'))
  roots.push(root)
  const settings = await Promise.all(
    ['main', 'extra'].map(async id => {
      const additive = id === 'extra'
      const path = join(root, id + '.mjs')
      await writeFile(
        path,
        `export const hostApi='2.0'
      export const packPlugin={id:'${id}',version:'1.0.0'}
      export default ctx=>ctx.effect(()=>ctx.scheduler.${additive ? 'registerWakeup' : 'register'}({...packPlugin,open:async()=>({})}))
    `,
      )
      await writeFile(
        join(root, id + '.plugin.json'),
        JSON.stringify({
          id,
          name: id,
          version: '1.0.0',
          services: ['scheduler'],
          ...(additive ? { schedulerMode: 'wakeup' } : {}),
        }),
      )
      return { id, path, enabled: true, nativeAllowed: true }
    }),
  )
  const pack = await packWith([{ id: 'extra', version: '1.0.0' }])
  const file = join(pack, 'worldpack.source.json')
  const source = JSON.parse(await readFile(file, 'utf8'))
  source.plugins.extra = {}
  await writeFile(file, JSON.stringify(source))
  await validateInstalledPack(pack, settings)
  for (const gameplayIds of [[], ['extra']]) {
    const active = await loadHostPlugins(settings, {}, {}, { gameplayIds })
    try {
      expect(active.seams.scheduler?.id).toBe('main')
      expect(active.seams.wakeups?.map(row => row.id) ?? []).toEqual(gameplayIds)
      expect(active.installed.find(row => row.id === 'extra')?.enabled).toBe(gameplayIds.length > 0)
    } finally {
      await active.close()
    }
  }
})
