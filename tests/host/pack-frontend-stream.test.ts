import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { loadPackWeb, loadPackWeb as inspectPackWeb } from '../../apps/host/src/runtime/pack-frontend.ts'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(files: Record<string, Buffer | string>) {
  const root = await mkdtemp(join(tmpdir(), 'frontend-inspect-'))
  roots.push(root)
  for (const [name, data] of Object.entries(files)) {
    const path = join(root, 'frontend', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }
  return root
}

it('hashes every media byte with bounded reads and only retains the authorized runtime snapshot', async () => {
  const files: Record<string, Buffer | string> = {
    'media/score.ogg': Buffer.alloc(2 * 1024 * 1024, 23),
    'index.html': '<html>授权时的页面</html>',
    'manifest.json': JSON.stringify({ apiVersion: 1, capabilities: ['view', 'unknown', 'view'] }),
    'art.png': Buffer.alloc(4 * 1024 * 1024, 17),
  }
  const root = await fixture(files)
  const expected = createHash('sha256')
  for (const key of Object.keys(files).sort()) {
    const bytes = files[key]!
    expected.update(JSON.stringify(['/frontend/custom/' + key, Buffer.byteLength(bytes)]))
    expected.update(bytes)
  }
  const path = join(root, 'frontend', 'art.png')
  const probe = await open(path, 'r')
  const proto = Object.getPrototypeOf(probe) as typeof probe
  await probe.close()
  const reads = vi.spyOn(proto, 'read')
  const summary = (await inspectPackWeb(root))!
  const lengths = reads.mock.calls.map(args => Number((args as unknown[])[2]))
  reads.mockRestore()
  expect.soft('assets' in summary).toBe(false)
  expect.soft('page' in summary).toBe(false)
  expect.soft(lengths.reduce((sum, n) => sum + n, 0)).toBeGreaterThanOrEqual(6 * 1024 * 1024)
  expect.soft(Math.max(...lengths)).toBeLessThanOrEqual(128 * 1024)
  const loaded = (await loadPackWeb(root))!
  expect(summary.digest).toBe(expected.digest('hex'))
  expect(summary.digest).toBe(loaded.digest)
  expect(summary.manifest).toEqual(loaded.manifest)
  expect(summary.manifest.capabilities).toEqual(['view'])
  await writeFile(path, 'replaced')
  await writeFile(join(root, 'frontend', 'index.html'), 'replaced')
  expect((await inspectPackWeb(root))!.digest).not.toBe(summary.digest)
  expect(loaded.page!.toString()).toBe(files['index.html'])
  expect(loaded.assets.get('/frontend/custom/art.png')!.bytes.equals(files['art.png'] as Buffer)).toBe(true)
})

it('shares default-stage metadata and keeps referenced activity HTML for operation checks', async () => {
  const html = '<div id="notice">状态</div>'
  const root = await fixture({
    'portraits/pose.png': 'portrait',
    'stage.json': JSON.stringify({ characters: { 'character:cheng': { poses: { normal: 'portraits/pose.png' } } } }),
    'theme.css': 'body{}',
    'activity-pages.json': JSON.stringify({ demo: { html: 'activities/demo.html', css: 'activities/demo.css' } }),
    'activities/demo.html': html,
    'activities/demo.css': 'div{}',
    'activities/unused.html': 'unused',
  })
  const summary = (await inspectPackWeb(root))!
  const loaded = (await loadPackWeb(root))!
  expect(summary.stage).toEqual(loaded.stage)
  expect(summary.theme).toBe(true)
  expect(summary.digest).toBe(loaded.digest)
  expect(summary.activityPages).toEqual(loaded.activityPages)
  expect(summary.activityHtml).toEqual(new Map([['activities/demo.html', Buffer.from(html)]]))
})

it.each([
  { 'index.html': '<p>missing manifest</p>' },
  { 'index.html': '', 'manifest.json': '{}' },
  { 'stage.json': JSON.stringify({ characters: { 'character:p': { poses: { idle: 'portraits/missing.png' } } } }) },
  { 'activity-pages.json': JSON.stringify({ demo: { html: 'activities/missing.html' } }) },
  {
    'activity-pages.json': JSON.stringify({ demo: { html: 'activities/page.html', elements: [{ id: 'absent' }] } }),
    'activities/page.html': '<p>no target</p>',
  },
])('rejects invalid frontends with the same diagnostics as runtime (%#)', async files => {
  const root = await fixture(files)
  const error = await loadPackWeb(root).catch((e: Error) => e)
  if (!(error instanceof Error)) throw new Error('Invalid fixture passed runtime validation')
  await expect(inspectPackWeb(root)).rejects.toThrow(error.message)
})
