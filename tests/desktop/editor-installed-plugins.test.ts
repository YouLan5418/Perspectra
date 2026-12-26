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
