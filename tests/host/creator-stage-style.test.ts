import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { EditConflict } from '../../apps/host/src/editor/edit-conflict.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { inspectPackWeb, loadPackWeb } from '../../apps/host/src/runtime/pack-frontend.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let temp: string, root: string, web: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-style-'))
  root = join(temp, 'pack')
  writeFixture(root, 'card-table')
  web = join(root, 'frontend')
  mkdirSync(web, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
const get = async () =>
  (await editorCommand(root, { operation: 'stage-style' })) as {
    base: string
    kind: string
    source?: string
    palette?: object
    capabilities?: string[]
    ignored?: string[]
  }
const save = (book: Awaited<ReturnType<typeof get>>, changes: object) =>
  editorCommand(root, { ...book, ...changes, operation: 'stage-style-save' })

it('edits a default-stage theme without replacing hand-written CSS, duplicating rules, or executing CSS in the editor', async () => {
  const theme = join(web, 'theme.css')
  const empty = await get()
  expect(empty).toMatchObject({ kind: 'theme', source: '', palette: { light: {}, dark: {} } })
  expect(existsSync(theme)).toBe(false)
  const source = '/* 作者样式 */\r\n.dialogue { border: 1px solid var(--accent); }\r\n'
  writeFileSync(theme, source)
  const before = await get()
  await expect(save(empty, { source: 'other' })).rejects.toBeInstanceOf(EditConflict)
  const palette = { light: { accent: '#1d4c52', say: '#102030' }, dark: { accent: '#96d0ed' } }
  await save(before, { palette })
  const changed = await get()
  expect(changed).toMatchObject({ source, palette })
  const css = readFileSync(theme, 'utf8')
  expect(css.startsWith(source)).toBe(true)
  expect(css).toContain('--accent: #1d4c52')
  expect(css).toContain('prefers-color-scheme: dark')
  expect(css).toContain('data-appearance="dark"')
  await save(changed, { palette })
  expect(readFileSync(theme, 'utf8')).toBe(css)
  for (const key of ['undeclared', 'accent']) {
    await expect(
      save(changed, { palette: { light: { [key]: key === 'accent' ? 'red; }' : '#ffffff' }, dark: {} } }),
    ).rejects.toThrow()
    expect(readFileSync(theme, 'utf8')).toBe(css)
  }
  const out = await exportProject(root, join(temp, 'export'))
  const loaded = await loadPackWeb(out.directory)
  expect(loaded?.theme).toBe(true)
  expect(loaded?.assets.get('/frontend/custom/theme.css')?.bytes.toString('utf8')).toBe(css)
  await save(changed, { palette: { light: {}, dark: {} } })
  expect(readFileSync(theme, 'utf8')).toBe(source)
  writeFileSync(theme, css.replace(/\r?\n/g, '\r\n'))
  const converted = await get()
  expect(converted.source).toBe(source)
  await save(converted, { palette: { light: {}, dark: {} } })
  expect(readFileSync(theme, 'utf8')).toBe(source)
  const hand = css.replace('#1d4c52', '#1d4c53')
  writeFileSync(theme, hand)
  expect((await get()).source).toBe(hand)
})

it('uses the custom frontend capability list, keeps unknown entries and never writes the HTML or grants trust', async () => {
  const before = await get()
  const html = '<main id="custom">花灯</main>'
  writeFileSync(join(web, 'index.html'), html)
  const file = join(web, 'manifest.json')
  writeFileSync(file, JSON.stringify({ apiVersion: 1, capabilities: ['view', 'future-view', 'view'] }))
  await expect(save(before, { source: 'other' })).rejects.toBeInstanceOf(EditConflict)
  const book = await get()
  expect(book).toMatchObject({ kind: 'manifest', capabilities: ['view'], ignored: ['future-view'] })
  const previous = await inspectPackWeb(root)
  await expect(save(book, { capabilities: ['view', 'not-a-capability'] })).rejects.toThrow()
  await save(book, { capabilities: ['view', 'subscribe'] })
  expect(JSON.parse(readFileSync(file, 'utf8')).capabilities).toEqual(['view', 'future-view', 'view', 'subscribe'])
  const { directory } = await exportProject(root, join(temp, 'out'))
  const loaded = await loadPackWeb(directory)
  expect(loaded?.page?.toString('utf8')).toBe(html)
  expect(loaded?.manifest.capabilities).toEqual(['view', 'subscribe'])
  expect(loaded?.digest).not.toBe(previous?.digest)
  expect(existsSync(join(web, 'theme.css'))).toBe(false)
})

it('checks the actual frontend snapshot before writing and can supply a missing capability declaration', async () => {
  const before = await get()
  writeFileSync(join(web, 'unsupported.xyz'), 'bad asset')
  await expect(save(before, { source: 'body {}' })).rejects.toThrow(/前端资源/)
  expect(existsSync(join(web, 'theme.css'))).toBe(false)
  rmSync(join(web, 'unsupported.xyz'))
  writeFileSync(join(web, 'index.html'), '<main>花灯</main>')
  const book = await get()
  expect(book).toMatchObject({ kind: 'manifest', capabilities: [] })
  await save(book, { capabilities: ['view'] })
  expect((await inspectPackWeb(root))?.manifest.capabilities).toEqual(['view'])
})
