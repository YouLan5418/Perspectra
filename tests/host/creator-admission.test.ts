import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { copyRpgFixture } from '../support/rpg-fixture.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { loadBoundFrontend, validateExportedPages } from '../../apps/host/src/runtime/activity-page-catalog.ts'
import { loadCommunicationSource } from '../../apps/host/src/runtime/gameplay-source.ts'
import { loadPackWeb } from '../../apps/host/src/runtime/pack-frontend.ts'
import { readPackConfiguration, savePackConfiguration } from '../../apps/host/src/pack-config.ts'
import { officialPackContent, officialPackPlugins } from '../../apps/host/src/official-pack-metadata.ts'
import { loadPackContent } from '../../apps/host/src/runtime/pack-content.ts'

let root: string, pack: string
beforeEach(() => {
  ;({ root, pack } = copyRpgFixture())
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const read = (file: string) => readFileSync(join(pack, file), 'utf8')
const json = (file: string) => JSON.parse(read(file))
const write = (file: string, value: unknown) => writeFileSync(join(pack, file), JSON.stringify(value))
const manifest = 'worldpack.source.json'

it('checks the same standalone frontend for authoring, export and play', async () => {
  const frontend = join(pack, 'frontend')
  mkdirSync(frontend, { recursive: true })
  writeFileSync(join(frontend, 'index.html'), '<main>作者自定义页面</main>')
  await expect(loadPackWeb(pack)).rejects.toThrow('manifest.json')
  await expect(loadBoundFrontend(pack)).rejects.toThrow('manifest.json')
  await expect(validateExportedPages(pack)).rejects.toThrow('manifest.json')
  write('frontend/manifest.json', { apiVersion: 1, capabilities: ['view', 'history'] })
  expect((await loadBoundFrontend(pack))?.page).toBeDefined()
  await validateExportedPages(pack)
})

it('the installed CLI refuses an incomplete custom frontend before writing output', () => {
  mkdirSync(join(pack, 'frontend'), { recursive: true })
  writeFileSync(join(pack, 'frontend/index.html'), '<main>hello</main>')
  const out = join(root, 'compiled.json')
  const result = spawnSync(
    process.execPath,
    [
      '--disable-warning=ExperimentalWarning',
      '--import',
      'tsx',
      'apps/host/src/cli/worldpack.ts',
      'compile',
      pack,
      '--out',
      out,
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  expect(result.status).toBe(1)
  expect(JSON.parse(result.stderr).message).toContain('manifest.json')
  expect(existsSync(out)).toBe(false)
})

it('validates the chosen player against the RPG data before saving the slot', async () => {
  await validateInstalledPack(pack, [])
  const slot = worldRecords(pack).records.find(row => row.kind === 'slot')!
  const before = [read('characters.json'), read(slot.file)]
  await expect(
    editorCommand(pack, {
      operation: 'record-save',
      kind: 'slot',
      id: slot.id,
      base: slot.values,
      values: { characterId: 'character:aru' },
    }),
  ).rejects.toThrow(/玩家.*数值|characters/u)
  expect([read('characters.json'), read(slot.file)]).toEqual(before)
  await expect(
    editorCommand(pack, {
      operation: 'record-save',
      kind: 'slot',
      id: slot.id,
      base: slot.values,
      values: { characterId: 'character:cheng' },
    }),
  ).resolves.toMatchObject({ saved: { values: { characterId: 'character:cheng' } } })
  await validateInstalledPack(pack, [])
})

it('applies the generated map key restrictions to the entire proposed config before replacing it', async () => {
  const locations = json('locations.json')
  locations.locations.push({ locationId: 'location:Town_A', name: '小镇' })
  write('locations.json', locations)
  const doc = await readPackConfiguration(pack, [])
  expect(doc.validation).toBe('')
  const previous = read('rpg.json')
  const value = json('rpg.json')
  value.maps.push({ locationId: 'location:Town_A', narration: { first: '到达' } })
  await expect(
    savePackConfiguration(pack, [], { id: 'official-rpg', packHash: doc.packHash, value }, () => {}),
  ).rejects.toThrow(/locationId/u)
  expect(read('rpg.json')).toBe(previous)
  write('rpg.json', value)
  await expect(validateInstalledPack(pack, [])).rejects.toThrow(/locationId/u)
})

it('keeps the accepted communication byte limit even on non-default paths and checks the asset lock', async () => {
  const file = 'cfg/phone.json'
  mkdirSync(join(pack, 'cfg'))
  const source = json(manifest)
  source.plugins = { 'official-communication': { config: file } }
  source.assetFiles.push(file)
  write(manifest, source)
  const config = { medium: 'phone', contacts: { 'character:player': ['character:cheng'] } }
  writeFileSync(join(pack, file), JSON.stringify(config).padEnd(65537))
  await validateInstalledPack(pack, [])
  const compiled = await compileWorldPackSource(pack)
  expect(loadCommunicationSource(pack, compiled)?.config).toEqual(config)
  write(file, config)
  expect(() => loadCommunicationSource(pack, compiled)).toThrow('配置与编译包不一致')
})

it('reports the fixed world-event file contract during authoring as well as runtime', async () => {
  const source = json(manifest)
  source.plugins = { 'official-world-events': { config: 'events.json' } }
  source.assetFiles.push('events.json')
  write(manifest, source)
  write('events.json', { rules: [], grants: [] })
  const compiled = await compileWorldPackSource(pack)
  expect(() => loadPackContent(pack, compiled, officialPackContent, officialPackPlugins)).toThrow('world-events.json')
  await expect(validateInstalledPack(pack, [])).rejects.toThrow('world-events.json')
})
