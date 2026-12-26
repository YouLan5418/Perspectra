import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { worldRecords } from '../../apps/host/src/editor/world-records.ts'
import { packFixture } from '../support/pack-fixture.ts'

let root: string, pack: string, core: LauncherCore, settings: string, url: URL
const plugins = () => [{ id: 'local-slot', enabled: true, nativeAllowed: true, path: join(root, 'studio.mjs') }]
const configure = (enabled: boolean) =>
  core.handle({ operation: 'preferences', theme: 'system', largeText: false, hostPlugins: enabled ? plugins() : [] })

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'editor-installed-'))
  pack = join(root, 'pack')
  cpSync(packFixture('porch-note'), pack, { recursive: true })
  const path = join(pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.plugins = { ...manifest.plugins, 'studio-rule': { version: '1.0.0' } }
  writeFileSync(path, JSON.stringify(manifest))
  const descriptor = { id: 'studio-rule', version: '1.0.0' }
  writeFileSync(
    join(root, 'studio.plugin.json'),
    JSON.stringify({ ...descriptor, name: 'Studio', services: ['rules'] }),
  )
  writeFileSync(
    join(root, 'studio.mjs'),
    "export const hostApi='2.0';export const packPlugin=" +
      JSON.stringify(descriptor) +
      ";export default function(){throw new Error('validation must not activate a world')}",
  )
  settings = join(root, 'settings.json')
  writeFileSync(settings, JSON.stringify(plugins()))
  core = new LauncherCore(resolve('.'), join(root, 'launcher'))
  await core.initialize()
  await configure(true)
  await validateInstalledPack(pack, plugins())
  await core.handle({ operation: 'load', path: pack })
  const packageId = core.snapshot().packs[0]!.id
  url = new URL(((await core.handle({ operation: 'editor-open', packageId })) as { url: string }).url)
})
afterEach(async () => {
  await core?.close()
  rmSync(root, { recursive: true, force: true })
})

async function command(body: Record<string, unknown>) {
  const response = await fetch(new URL('/api/editor', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-editor-token': url.hash.slice(7) },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

it('keeps an already open editor bound to the selected package on every request', async () => {
  const source = join(pack, 'worldpack.source.json')
  const original = readFileSync(source, 'utf8')
  expect((await command({ operation: 'records' })).status).toBe(200)
  const other = JSON.stringify({ ...JSON.parse(original), packId: 'pack:another' })
  writeFileSync(source, other)
  const read = await command({ operation: 'records' })
  expect(read).toMatchObject({ status: 400, body: { error: expect.stringContaining('重新载入') } })
  expect(readFileSync(source, 'utf8')).toBe(other)
  writeFileSync(source, original)
  expect((await command({ operation: 'records' })).status).toBe(200)
})

it('exports with the Launcher installation, ignoring request-supplied plugin settings before and after revocation', async () => {
  const result = await command({ operation: 'export', hostPlugins: [] })
  expect(result).toMatchObject({ status: 200, body: { directory: expect.any(String) } })
  await validateInstalledPack(result.body.directory, plugins())
  await configure(false)
  expect(await command({ operation: 'export', hostPlugins: plugins() })).toMatchObject({
    status: 400,
    body: { error: expect.stringContaining('studio-rule') },
  })
})

it.each(['play', 'tests-run', 'failed-open', 'mixed-services'])(
  'activates only the selected gameplay plugin for Launcher editor %s',
  async operation => {
    const marker = join(root, 'lifecycle.txt')
    writeFileSync(marker, '')
    const file = join(root, 'active.mjs')
    const declaration = JSON.parse(readFileSync(join(root, 'studio.plugin.json'), 'utf8'))
    if (operation === 'mixed-services') declaration.services.push('capabilities')
    writeFileSync(join(root, 'active.plugin.json'), JSON.stringify(declaration))
    writeFileSync(
      file,
      `import {appendFileSync} from 'node:fs'
    export const hostApi='2.0'
    export const packPlugin={id:'studio-rule',version:'1.0.0'}
    const note = text => appendFileSync(${JSON.stringify(marker)},text)
    export default function apply(ctx){
      note('A')
      ctx.effect(()=>()=>note('D'))
      ctx.effect(()=>ctx.rules.register({...packPlugin,open:async()=>{
        note('O')
        if (${operation === 'failed-open'}) throw Error('synthetic open failure')
        return {resolve:(context,next)=>next(context),affordances:(context,next)=>next(context)}
      }}))
    }`,
    )
    const peripheral = join(root, 'peripheral.mjs')
    writeFileSync(
      join(root, 'peripheral.plugin.json'),
      JSON.stringify({ id: 'screen', name: 'Screen', version: '1.0.0', services: ['frontendServices'] }),
    )
    writeFileSync(
      peripheral,
      `import {appendFileSync} from 'node:fs'
    export const hostApi='2.0'
    export default function apply(){appendFileSync(${JSON.stringify(marker)},'unexpected')}`,
    )
    await core.handle({
      operation: 'preferences',
      theme: 'system',
      largeText: false,
      hostPlugins: [
        { ...plugins()[0]!, id: 'trial-slot', path: file },
        { ...plugins()[0]!, id: 'display-slot', path: peripheral },
      ],
    })
    expect(await command({ operation: 'export' })).toMatchObject({
      status: 200,
      body: { directory: expect.any(String) },
    })
    expect(readFileSync(marker, 'utf8')).toBe('')
    if (operation === 'tests-run') {
      const scenario = JSON.parse(readFileSync(join(pack, 'opener.scenario.json'), 'utf8'))
      expect((await command({ operation: 'tests-save', id: 'opener', scenario, base: null })).status).toBe(200)
      expect(await command({ operation, ids: ['opener'] })).toMatchObject({
        status: 200,
        body: { built: true, summary: { passed: 1 }, cases: [{ status: 'passed' }] },
      })
    } else {
      const result = await command({ operation: 'play', key: 'read-note', choice: 'ask-alin' })
      if (operation === 'mixed-services') {
        expect(result).toMatchObject({ status: 400, body: { error: expect.stringContaining('离线推演') } })
        expect(readFileSync(marker, 'utf8')).toBe('')
        return
      }
      if (operation === 'failed-open') expect(result.status).toBe(400)
      else
        expect(result).toMatchObject({
          status: 200,
          body: { checks: expect.arrayContaining([expect.objectContaining({ id: 'ask-alin', available: true })]) },
        })
    }
    expect(readFileSync(marker, 'utf8')).toBe('AOD')
  },
)

it('uses the same installation inside complete player-slot candidate validation', async () => {
  const slot = worldRecords(pack).records.find(row => row.kind === 'slot')!
  const change = {
    operation: 'record-save',
    kind: 'slot',
    id: slot.id,
    base: slot.values,
    values: { characterId: 'character:companion' },
  }
  expect(await command(change)).toMatchObject({ status: 200, body: { saved: { values: change.values } } })
  await validateInstalledPack(pack, plugins())
})

it('accepts an explicit CLI installation for editor export and preserves the unconfigured rejection', () => {
  const target = join(root, 'export')
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--import',
        'tsx',
        'apps/host/src/cli/worldpack.ts',
        'editor',
        'export',
        pack,
        target,
        ...args,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
  const rejected = run([])
  expect(rejected.status).toBe(1)
  expect(rejected.stderr).toContain('studio-rule')
  expect(existsSync(target)).toBe(false)
  const accepted = run(['--plugins', settings])
  expect(accepted.status, accepted.stderr).toBe(0)
  expect(JSON.parse(accepted.stdout)).toMatchObject({ directory: target })
}, 30_000)

it.each(['event-candidates', 'activity-pages', 'knowledge-fields', 'tests-book', 'autonomy'])(
  'keeps the host installation in the %s editor catalog and forgets it after revocation',
  async operation => {
    const result = await command({ operation })
    expect(result.status, JSON.stringify(result.body).slice(0, 140)).toBe(200)
    await configure(false)
    const rejected = await command({ operation, hostPlugins: plugins() })
    expect(rejected).toMatchObject({ status: 400, body: { error: expect.stringContaining('studio-rule') } })
  },
)
