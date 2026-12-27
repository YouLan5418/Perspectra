import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as validation from '../../apps/host/src/pack-validation.ts'
import { readPackConfiguration, savePackConfiguration } from '../../apps/host/src/pack-config.ts'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { copyRpgFixture } from '../support/rpg-fixture.ts'
import { investigationFixture } from '../support/investigation-fixture.ts'
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const fresh = (script = false) => {
  const f = script ? investigationFixture() : copyRpgFixture()
  roots.push(f.root)
  return f
}
it('reads config schema without opening a model and saves only validated declared config', async () => {
  const f = fresh(),
    file = join(f.pack, 'rpg.json')
  const doc = await readPackConfiguration(f.pack, [])
  expect(doc.validation).toBe('')
  expect(doc.entries).toHaveLength(1)
  const entry = doc.entries[0]!
  expect(entry.id).toBe('official-rpg')
  expect(entry.schema).toHaveProperty('properties')
  const value = JSON.parse(entry.text),
    original = readFileSync(file, 'utf8')
  value.rest.locations = ['location:missing']
  await expect(
    savePackConfiguration(f.pack, [], { id: entry.id, packHash: doc.packHash, value }, () => {}),
  ).rejects.toThrow()
  expect(readFileSync(file, 'utf8')).toBe(original)
  value.rest.locations = ['location:bedroom']
  value.characters['character:player'].attack = 7
  await savePackConfiguration(f.pack, [], { id: entry.id, packHash: doc.packHash, value }, () => {})
  expect(JSON.parse(readFileSync(file, 'utf8')).characters['character:player'].attack).toBe(7)
  await expect(
    savePackConfiguration(f.pack, [], { id: entry.id, packHash: doc.packHash, value }, () => {}),
  ).rejects.toThrow('其他编辑')
})
it('refuses undeclared configuration and checks the running guard before any file mutation', async () => {
  const f = fresh(),
    doc = await readPackConfiguration(f.pack, []),
    original = readFileSync(join(f.pack, 'rpg.json'), 'utf8')
  await expect(
    savePackConfiguration(f.pack, [], { id: '../rpg.json', packHash: doc.packHash, value: {} }, () => {}),
  ).rejects.toThrow('不属于')
  const input = { id: 'official-rpg', packHash: doc.packHash, value: JSON.parse(original) }
  await expect(
    savePackConfiguration(f.pack, [], input, () => {
      throw new Error('running')
    }),
  ).rejects.toThrow('running')
  expect(readFileSync(join(f.pack, 'rpg.json'), 'utf8')).toBe(original)
})
it('can repair invalid JSON using the declared schema but never persists failed validation', async () => {
  const f = fresh(),
    file = join(f.pack, 'rpg.json'),
    value = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, '{')
  const doc = await readPackConfiguration(f.pack, [])
  expect(doc.validation).not.toBe('')
  expect(doc.entries[0]!.text).toBe('{')
  await savePackConfiguration(f.pack, [], { id: 'official-rpg', packHash: doc.packHash, value }, () => {})
  expect((await readPackConfiguration(f.pack, [])).validation).toBe('')
})
it.each(['read', 'save', 'imported', 'editor'] as const)(
  'binds the Launcher config to the indexed pack identity as well as the candidate bytes (%s)',
  async mode => {
    const f = fresh(true)
    const core = new LauncherCore(resolve('.'), join(f.root, 'launcher'))
    try {
      await core.initialize()
      await core.handle({ operation: 'load', path: f.pack })
      const pack = core.snapshot().packs[0]!
      const requested = { packageId: pack.id }
      const old = (await core.handle({ operation: 'pack-config-read', ...requested })) as unknown as Awaited<
        ReturnType<typeof readPackConfiguration>
      >
      const file = join(f.pack, 'worldpack.source.json')
      const replacement = JSON.parse(readFileSync(file, 'utf8'))
      replacement.packId = 'pack:replacement'
      const bytes = JSON.stringify(replacement)
      writeFileSync(file, bytes)
      const current = await readPackConfiguration(f.pack, [])
      expect(current.packHash).not.toBe(old.packHash)
      expect(current.validation).toBe('')
      if (mode === 'imported') await core.handle({ operation: 'load', path: f.pack })
      if (mode === 'editor')
        await expect(core.handle({ operation: 'editor-open', ...requested })).rejects.toThrow('重新载入')
      if (mode === 'read' || mode === 'imported')
        await expect(core.handle({ operation: 'pack-config-read', ...requested })).rejects.toThrow('重新载入')
      if (mode === 'save' || mode === 'imported') {
        for (const packHash of [old.packHash, current.packHash]) {
          await expect(
            core.handle({
              operation: 'pack-config-save',
              ...requested,
              configId: 'scripts/gameplay',
              packHash,
              value: { energy: 5 },
            }),
          ).rejects.toThrow('重新载入')
          expect(readFileSync(file, 'utf8')).toBe(bytes)
        }
      }
      expect(core.snapshot().packs.find(p => p.id === pack.id)).toEqual(pack)
      expect(readFileSync(file, 'utf8')).toBe(bytes)
    } finally {
      await core.close()
    }
  },
)

it('validates the staged frontend metadata when a selected plugin also owns stage.json', async () => {
  const f = fresh(true)
  const core = new LauncherCore(resolve('.'), join(f.root, 'launcher'))
  try {
    const plugin = { id: 'stage-settings', version: '1.0.0' }
    const path = join(f.root, 'stage.mjs')
    writeFileSync(
      path,
      "export const hostApi='2.0';export const packPlugin=" +
        JSON.stringify({ ...plugin, configFile: 'frontend/stage.json', configSchema: { type: 'object' } }) +
        ";export default function(){throw new Error('no runtime in authoring')}",
    )
    writeFileSync(join(f.root, 'stage.plugin.json'), JSON.stringify({ ...plugin, name: 'Stage', services: ['rules'] }))
    const settings = [{ id: 'stage-slot', enabled: true, nativeAllowed: true, path }]
    const file = join(f.pack, 'worldpack.source.json')
    const source = JSON.parse(readFileSync(file, 'utf8'))
    const config = 'frontend/stage.json'
    source.plugins = { ...source.plugins, [plugin.id]: { config } }
    source.assetFiles = [...new Set([...(source.assetFiles ?? []), config])]
    writeFileSync(file, JSON.stringify(source))
    mkdirSync(join(f.pack, 'frontend'), { recursive: true })
    writeFileSync(join(f.pack, 'frontend', 'theme.css'), 'body{color:navy}')
    const original = JSON.stringify({ characters: {} })
    writeFileSync(join(f.pack, config), original)
    await core.initialize()
    await core.handle({ operation: 'preferences', theme: 'system', largeText: false, hostPlugins: settings })
    await core.handle({ operation: 'load', path: f.pack })
    const pack = core.snapshot().packs[0]!
    const doc = await readPackConfiguration(f.pack, settings)
    expect(doc.entries.map(entry => entry.id)).toContain(plugin.id)
    expect(doc.validation).toBe('')
    const save = (value: unknown) =>
      core.handle({
        operation: 'pack-config-save',
        packageId: pack.id,
        packHash: doc.packHash,
        configId: plugin.id,
        value,
      })
    await expect(save({ characters: 42 })).rejects.toThrow(/stage.json.*characters/)
    expect(readFileSync(join(f.pack, config), 'utf8')).toBe(original)
    expect(core.snapshot().packs[0]!.hash).toBe(doc.packHash)
    await core.handle({ operation: 'load', path: f.pack })
    await save({ characters: {} })
    expect(JSON.parse(readFileSync(join(f.pack, config), 'utf8'))).toEqual({ characters: {} })
  } finally {
    await core.close()
  }
})

it('captures the actual package ID together with the hash when a same-ID edit is loaded', async () => {
  const f = fresh(true)
  const core = new LauncherCore(resolve('.'), join(f.root, 'launcher'))
  try {
    await core.initialize()
    await core.handle({ operation: 'load', path: f.pack })
    const pack = core.snapshot().packs[0]!
    const file = join(f.pack, 'worldpack.source.json')
    const next = JSON.parse(readFileSync(file, 'utf8'))
    next.scripts.gameplay.config = { energy: 5 }
    writeFileSync(file, JSON.stringify(next))
    const doc = (await core.handle({ operation: 'pack-config-read', packageId: pack.id })) as unknown as Awaited<
      ReturnType<typeof readPackConfiguration>
    >
    expect(doc.packHash).not.toBe(pack.hash)
    expect(doc).toMatchObject({ packId: pack.id })
    expect(core.snapshot().packs[0]!.hash).toBe(doc.packHash)
    await expect(
      core.handle({
        operation: 'pack-config-save',
        packageId: pack.id,
        packHash: pack.hash,
        configId: 'scripts/gameplay',
        value: { energy: 8 },
      }),
    ).rejects.toThrow('重新载入')
    expect(JSON.parse(readFileSync(file, 'utf8')).scripts.gameplay.config).toEqual({ energy: 5 })
  } finally {
    await core.close()
  }
})
it('edits inline script config through the real Launcher request and refreshes the loaded pack hash', async () => {
  const f = fresh(true),
    core = new LauncherCore(resolve('.'), join(f.root, 'launcher'))
  await core.initialize()
  await core.handle({ operation: 'load', path: f.pack })
  const packageId = core.snapshot().packs[0]!.id
  const doc = (await core.handle({ operation: 'pack-config-read', packageId })) as unknown as Awaited<
    ReturnType<typeof readPackConfiguration>
  >
  expect(doc.entries[0]).toMatchObject({ id: 'scripts/gameplay', schema: { required: ['energy'] } })
  const before = readFileSync(join(f.pack, 'worldpack.source.json'), 'utf8')
  await expect(
    core.handle({
      operation: 'pack-config-save',
      packageId,
      configId: 'scripts/gameplay',
      packHash: doc.packHash,
      value: { energy: 0 },
    }),
  ).rejects.toThrow()
  expect(readFileSync(join(f.pack, 'worldpack.source.json'), 'utf8')).toBe(before)
  await core.handle({
    operation: 'pack-config-save',
    packageId,
    configId: 'scripts/gameplay',
    packHash: doc.packHash,
    value: { energy: 5 },
  })
  const next = await readPackConfiguration(f.pack, [])
  expect(next.packHash).not.toBe(doc.packHash)
  expect(JSON.parse(next.entries[0]!.text)).toEqual({ energy: 5 })
  expect(core.snapshot().packs[0]!.hash).toBe(next.packHash)
})

it('serializes competing saves to the same source pack and releases the lock after failure', async () => {
  const f = fresh(),
    doc = await readPackConfiguration(f.pack, [])
  const first = JSON.parse(doc.entries[0]!.text),
    second = structuredClone(first)
  first.characters['character:player'].attack = 101
  second.characters['character:player'].attack = 202
  const results = await Promise.allSettled(
    [first, second].map(value =>
      savePackConfiguration(f.pack, [], { id: 'official-rpg', packHash: doc.packHash, value }, () => {}),
    ),
  )
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
  expect(JSON.parse(readFileSync(join(f.pack, 'rpg.json'), 'utf8')).characters['character:player'].attack).toBe(101)
  expect(existsSync(join(f.pack, '.perspectra-editor-save.lock'))).toBe(false)
  const next = await readPackConfiguration(f.pack, [])
  await expect(
    savePackConfiguration(f.pack, [], { id: 'official-rpg', packHash: next.packHash, value: {} }, () => {}),
  ).rejects.toThrow()
  expect(existsSync(join(f.pack, '.perspectra-editor-save.lock'))).toBe(false)
})

it.each([
  ['fractional WorldJson value', { energy: 2, rate: 0.5 }],
  ['oversized source envelope', { energy: 2, label: 'x'.repeat(1_048_300) }],
] as const)('leaves the original source readable after rejecting a %s', async (_, value) => {
  const f = investigationFixture(2, source =>
    source.replace(
      "properties: { energy: { type: 'integer'",
      "properties: { rate: { type: 'number' }, label: { type: 'string' }, energy: { type: 'integer'",
    ),
  )
  roots.push(f.root)
  const file = join(f.pack, 'worldpack.source.json')
  const before = readFileSync(file)
  const doc = await readPackConfiguration(f.pack, [])
  expect(doc.validation).toBe('')
  expect(doc.entries[0]!.schema).toHaveProperty('properties.rate.type', 'number')
  expect(Buffer.byteLength(JSON.stringify(value, null, 2) + '\n')).toBeLessThan(1024 * 1024)
  await expect(
    savePackConfiguration(
      f.pack,
      [],
      {
        id: 'scripts/gameplay',
        packHash: doc.packHash,
        value,
      },
      () => {},
    ),
  ).rejects.toThrow()
  expect(readFileSync(file)).toEqual(before)
  expect((await readPackConfiguration(f.pack, [])).packHash).toBe(doc.packHash)
})

it('checks the exact validated files again when another editor changes the source before publication', async () => {
  const f = fresh(),
    file = join(f.pack, 'rpg.json')
  const doc = await readPackConfiguration(f.pack, [])
  const value = JSON.parse(doc.entries[0]!.text)
  const original = readFileSync(file)
  value.characters['character:player'].attack = 7
  const world = join(f.pack, 'world.json')
  const other = readFileSync(world, 'utf8') + '\n'
  let checks = 0
  await expect(
    savePackConfiguration(f.pack, [], { id: 'official-rpg', packHash: doc.packHash, value }, () => {
      if (++checks === 2) writeFileSync(world, other)
    }),
  ).rejects.toThrow('其他编辑')
  expect(readFileSync(file)).toEqual(original)
  expect(readFileSync(world, 'utf8')).toBe(other)
})

it.each(['read', 'save'])(
  'detects a concurrent config edit while resolving author validators on %s',
  async operation => {
    const f = fresh()
    const doc = await readPackConfiguration(f.pack, [])
    const path = join(f.pack, 'rpg.json')
    const desired = JSON.parse(doc.entries[0]!.text)
    const concurrent = structuredClone(desired)
    desired.characters['character:player'].attack = 71
    concurrent.characters['character:player'].attack = 72
    const other = JSON.stringify(concurrent)
    const resolve = validation.packValidationCatalog
    const seam = vi.spyOn(validation, 'packValidationCatalog').mockImplementationOnce(async (...args) => {
      const catalog = await resolve(...args)
      writeFileSync(path, other)
      return catalog
    })
    try {
      const pending =
        operation === 'save'
          ? savePackConfiguration(f.pack, [], { id: 'official-rpg', packHash: doc.packHash, value: desired }, () => {})
          : readPackConfiguration(f.pack, [])
      await expect(pending).rejects.toThrow(/其他编辑|compiled asset|配置与编译包不一致/u)
      expect(readFileSync(path, 'utf8')).toBe(other)
    } finally {
      seam.mockRestore()
    }
  },
)
