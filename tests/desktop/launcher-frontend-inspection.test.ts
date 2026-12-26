import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { loadPackWeb } from '../../apps/host/src/runtime/pack-frontend.ts'
import { readPackConfiguration, savePackConfiguration } from '../../apps/host/src/pack-config.ts'
import { validateExportedPages } from '../../apps/host/src/runtime/activity-page-catalog.ts'
import { writeFixture } from '../fixtures/world-source.ts'

it('scans frontend media in bounded chunks for Launcher load, inspection, export and candidate validation', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'launcher-web-scan-'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })
  const source = join(root, 'pack'),
    web = join(source, 'frontend'),
    image = join(web, 'image.png')
  writeFixture(source, 'cross-scene-sms')
  await mkdir(web, { recursive: true })
  await writeFile(image, Buffer.alloc(1024 * 1024, 17))
  await writeFile(join(web, 'index.html'), '<p>庭院</p>')
  await writeFile(join(web, 'manifest.json'), JSON.stringify({ apiVersion: 1, capabilities: ['view'] }))
  const expected = (await loadPackWeb(source))!.digest
  const core = new LauncherCore(resolve('.'), join(root, 'launcher'))
  await core.initialize()
  const fd = await open(image, 'r')
  const proto = Object.getPrototypeOf(fd) as typeof fd
  await fd.close()
  const reads = vi.spyOn(proto, 'read')
  async function scan(label: string, op: () => Promise<unknown>) {
    reads.mockClear()
    await op()
    const lengths = reads.mock.calls.map(args => Number((args as unknown[])[2])).filter(Number.isFinite)
    expect
      .soft(
        lengths.reduce((sum, count) => sum + count, 0),
        label,
      )
      .toBeGreaterThanOrEqual(1024 * 1024)
    expect.soft(Math.max(...lengths), label).toBeLessThanOrEqual(128 * 1024)
    // Bounded syscalls alone still permit a whole-file destination to survive to the next scan.
    const buffers = reads.mock.calls.map(args => (args as unknown[])[0]).filter(Buffer.isBuffer)
    expect.soft(Math.max(...buffers.map(value => value.byteLength)), label).toBeLessThanOrEqual(128 * 1024)
  }
  await scan('load', () => core.handle({ operation: 'load', path: source }))
  await core.handle({ operation: 'create', packageId: core.snapshot().packs[0]!.id, name: 'test' })
  const id = core.snapshot().instances[0]!.id
  await scan('inspect', () => core.handle({ operation: 'frontend-inspect', instanceId: id }))
  expect(core.snapshot().frontends[id]!.digest).toBe(expected)
  await scan('export', () => validateExportedPages(source))
  const doc = await readPackConfiguration(source, [])
  const config = doc.entries.find(entry => entry.id === 'official-communication')!
  await scan('save', () =>
    savePackConfiguration(
      source,
      [],
      { id: config.id, packHash: doc.packHash, value: JSON.parse(config.text) },
      () => {},
    ),
  )
})
