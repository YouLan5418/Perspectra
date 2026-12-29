import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { worldSetup, saveSetup } from '../../apps/host/src/editor/world-setup.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { EditConflict } from '../../apps/host/src/editor/edit-conflict.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { worldRecords, saveRecord } from '../../apps/host/src/editor/world-records.ts'
import { fields, initialValues } from '../../packages/world-pack/src/editor-fields.ts'

let temp: string, root: string
const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'))
const write = (file: string, data: unknown) => writeFileSync(join(root, file), JSON.stringify(data))
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-policy-'))
  root = join(temp, 'pack')
  writeFixture(root, 'card-table')
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))

it('round-trips presentation and legacy reaction settings through declared files, preserving omitted fields', async () => {
  const path = 'worldpack.source.json'
  const manifest = read(path)
  renameSync(join(root, manifest.reactionFile), join(root, 'response.json'))
  renameSync(join(root, manifest.presentationFiles[0]), join(root, 'locale.json'))
  manifest.reactionFile = 'response.json'
  manifest.presentationFiles = ['locale.json']
  write(path, manifest)
  write('locale.json', { schemaVersion: 'worldpack-presentation/v1' })
  const p = worldSetup(root, { kind: 'presentation' })
  expect(p.file).toBe('locale.json')
  expect(p.config).toEqual({})
  const change = (config: object) => saveSetup(root, { kind: p.kind, file: p.file, base: p.config, config })
  await expect(change({ locale: 'xx' })).rejects.toThrow()
  await change({ locale: 'zh-CN' })
  expect(read('locale.json')).toEqual({ schemaVersion: 'worldpack-presentation/v1', locale: 'zh-CN' })
  await expect(change({ locale: 'en' })).rejects.toBeInstanceOf(EditConflict)
  const r = worldSetup(root, { kind: 'reaction' })
  expect(r.file).toBe('response.json')
  const disabled = await saveSetup(root, { kind: r.kind, file: r.file, base: r.config, config: { mode: 'disabled' } })
  expect(read(r.file)).toEqual({ schemaVersion: 'worldpack-reaction/v1', mode: 'disabled' })
  const config = { mode: 'responsive', profile: 'responsive/v1' }
  await saveSetup(root, { kind: r.kind, file: r.file, base: disabled.config, config })
  const { directory } = await exportProject(root, join(temp, 'out'))
  const pack = await compileWorldPackSource(directory)
  expect(pack.content.presentation).toMatchObject({ locale: 'zh-CN', style: 'plain' })
  expect(pack.reaction).toMatchObject(config)
  expect(read(path)).toEqual(manifest)
})

it('repairs a statically valid manifestation policy that prevents the actual v10 host from starting', async () => {
  const file = read('worldpack.source.json').manifestationFile
  write(file, { ...read(file), mode: 'disabled' })
  expect((await compileWorldPackSource(root)).manifestation.mode).toBe('disabled')
  await expect(LensSimulation.open(root)).rejects.toThrow('action groups require manifestation enabled')
  const b = worldSetup(root, { kind: 'manifestation' })
  expect(b.config).toEqual({ mode: 'disabled' })
  const repaired = await saveSetup(root, { kind: b.kind, base: b.config, file, config: { mode: 'enabled' } })
  await expect(saveSetup(root, { kind: b.kind, base: repaired.config, file, config: b.config })).rejects.toThrow(
    /enabled/,
  )
  const out = await exportProject(root, join(temp, 'repaired'))
  const sim = await LensSimulation.open(out.directory)
  try {
    await sim.step({ kind: 'wait' })
    expect(sim.events().length).toBeGreaterThan(0)
  } finally {
    await sim.close()
  }
})
it('round-trips character opening lifecycle, without materializing omitted defaults or taking over the player controller', async () => {
  const id = 'character:viewer'
  const record = () => worldRecords(root).records.find(r => r.id === id)!
  const path = record().file,
    original = read(path)
  const actor = (source: typeof original) =>
    source.characters.find((c: { characterId: string }) => c.characterId === id)
  delete actor(original).lifecycle
  write(path, original)
  const change = (values: object) => saveRecord(root, { kind: 'character', id, base: record().values, values })
  expect(initialValues('character').lifecycle).toBe('active')
  expect(fields.character.find(f => f.key === 'lifecycle')?.choices).toEqual([
    'active',
    'incapacitated',
    'dead',
    'departed',
  ])
  expect(record().values.lifecycle).toBe('active')
  change({ pronouns: '他们' })
  expect(actor(read(path))).not.toHaveProperty('lifecycle')
  expect(() => change({ lifecycle: 'closed' })).toThrow()
  for (const lifecycle of ['incapacitated', 'dead', 'departed']) {
    change({ lifecycle })
    expect(record().values.lifecycle).toBe(lifecycle)
  }
  expect(actor(read(path))).toEqual({ ...actor(original), pronouns: '他们', lifecycle: 'departed' })
  root = (await exportProject(root, join(temp, 'life'))).directory
  expect(record().values.lifecycle).toBe('departed')
  const sim = await LensSimulation.open(root)
  try {
    expect(sim.events()).toContainEqual(
      expect.objectContaining({
        eventType: 'character.lifecycle-changed',
        data: expect.objectContaining({ characterId: id, lifecycleState: 'departed' }),
      }),
    )
    expect((await sim.step({ kind: 'wait' })).error).toBeUndefined()
  } finally {
    await sim.close()
  }
}, 30000)
