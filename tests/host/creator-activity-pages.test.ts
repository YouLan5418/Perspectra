import { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { eventOptions } from '../../apps/host/src/editor/event-options.ts'
import { knowledgeFields } from '../../apps/host/src/editor/knowledge-fields.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { spawnSync } from 'node:child_process'
import { validatePackCandidate } from '../../apps/host/src/pack-candidate.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { activityPages, importActivityPageFile, saveActivityPage } from '../../apps/host/src/editor/activity-pages.ts'
import { previewActivityPage } from '../../apps/host/src/editor/activity-page-preview.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { EditConflict } from '../../apps/host/src/editor/project.ts'
import { validateExportedPages } from '../../apps/host/src/runtime/activity-page-catalog.ts'
import { loadPackWeb } from '../../apps/host/src/runtime/pack-frontend.ts'

import { activityPageCandidates } from '../../apps/host/src/editor/activity-page-candidates.ts'

const key = 'read-note'
const original = JSON.parse(readFileSync(packFixture('porch-note', 'frontend/activity-pages.json'), 'utf8'))[
  key
] as import('../../apps/host/src/runtime/activity-pages.ts').ActivityPage & { css: string }
let temp: string, source: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-page-test-'))
  source = join(temp, 'source')
  cpSync(packFixture('porch-note'), source, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))

it('recognizes a generated activity page without launching the approved content plugin', async () => {
  const plugin = { id: 'story-pages', version: '1.0.0' }
  const file = join(source, 'worldpack.source.json')
  const pack = JSON.parse(readFileSync(file, 'utf8'))
  pack.plugins[plugin.id] = { version: plugin.version }
  pack.assetFiles.push('reading.json')
  writeFileSync(file, JSON.stringify(pack))
  writeFileSync(join(source, 'reading.json'), JSON.stringify({ key: 'generated-note' }))
  writeFileSync(join(source, 'frontend/activity-pages.json'), JSON.stringify({ 'generated-note': original }))
  const entry = join(temp, 'reading.mjs')
  const marker = join(temp, 'activated')
  const script = readFileSync(join(source, 'scripts/activities/read-note.js'), 'utf8')
  expect(script).toContain('globalThis.activityScript')
  writeFileSync(
    join(temp, 'reading.plugin.json'),
    JSON.stringify({ ...plugin, name: 'Generated activity', services: ['content'] }),
  )
  writeFileSync(
    entry,
    `import {writeFileSync} from 'node:fs'
    ${script.replace('globalThis.activityScript', 'const note')}
    export const hostApi='2.0'
    export const packPlugin={...${JSON.stringify(plugin)},configFile:'reading.json',dataVersion:1,
      generate:(config, facts)=>({
        activities:[{key:config.key,activity:{...note, phases:['choice','ended']}}],
        statusModules:[{declaration:{id:'notebook',characters:[facts.playerId]},module:{
          definition:{
            statuses:[{key:'notebook-stamp',label:'印章',type:'number',owner:'public',alwaysKnown:true}],
            actions:[{id:'read',label:'阅读新信件',schema:{type:'object',properties:{},required:[],additionalProperties:false}}]
          },
          initialize:ids=>({public:{'notebook-stamp':0},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
          policy:()=>({operations:['read']}),
          resolve:()=>({rejectReason:'只读样例'})
        }}]
      })}
    export default function(ctx){writeFileSync(${JSON.stringify(marker)},'open');ctx.effect(()=>ctx.content.register(packPlugin))}
  `,
  )
  const settings = [{ id: 'approved', path: entry, enabled: true, nativeAllowed: true }]
  const settingsFile = join(temp, 'settings.json')
  writeFileSync(settingsFile, JSON.stringify(settings))
  const check = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/host/src/cli/worldpack.ts', 'validate', source, '--plugins', settingsFile],
    { encoding: 'utf8', windowsHide: true },
  )
  expect.soft(check.status, check.stderr).toBe(0)
  await expect.soft(validatePackCandidate(source, settings, () => [])).resolves.toMatchObject({ edits: [] })
  await expect.soft(withAuthoringPlugins(settings, () => validateExportedPages(source))).resolves.toBeUndefined()
  await withAuthoringPlugins(settings, async () => {
    const role = await autonomyBook(source)
    expect.soft(role.activityMenus.map(m => m.id)).toContain('generated-note')
    expect.soft(role.statusKeys.map(s => s.id)).toContain('notebook-stamp')
    const knowledge = await knowledgeFields(source)
    const activities = knowledge.fields.find(f => f.path.join('.') === 'activity.activityKey')
    expect.soft(activities?.choices?.map(c => c.value)).toContain('generated-note')
    const { candidates } = await testsBook(source)
    expect.soft(candidates.activities.map(a => a.key)).toContain('generated-note')
    expect.soft(candidates.publicKeys).toContain('notebook-stamp')
    expect.soft((await eventOptions(source)).operations.map(o => o.id)).toContain('notebook-read')
  })
  await expect(
    validatePackCandidate(source, settings, () => [
      { file: 'reading.json', text: JSON.stringify({ key: 'changed-note' }) },
    ]),
  ).rejects.toThrow('generated-note')
  await expect(validatePackCandidate(source, [{ ...settings[0]!, nativeAllowed: false }], () => [])).rejects.toThrow(
    'not allowed',
  )
  // A non-content descriptor cannot contribute activities merely by having a generate method.
  writeFileSync(
    join(temp, 'reading.plugin.json'),
    JSON.stringify({ ...plugin, name: 'Generated activity', services: ['rules'] }),
  )
  await expect(withAuthoringPlugins(settings, () => validateExportedPages(source))).rejects.toThrow('generated-note')
  await withAuthoringPlugins(settings, async () => {
    expect((await testsBook(source)).candidates.activities.map(a => a.key)).not.toContain('generated-note')
    expect((await eventOptions(source)).operations.map(o => o.id)).not.toContain('notebook-read')
  })
  expect(existsSync(marker)).toBe(false)
})

it('checks page bindings using the active catalog in the CLI and the full staged configuration', async () => {
  const run = () =>
    spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--import',
        'tsx',
        'apps/host/src/cli/worldpack.ts',
        'validate',
        source,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
  const ok = run()
  expect(ok.status, ok.stderr).toBe(0)
  const file = join(source, 'frontend/activity-pages.json')
  const content = readFileSync(file, 'utf8')
  expect(content).toContain('activity:ask-alin')
  const changed = content.replaceAll('activity:ask-alin', 'activity:removed')
  writeFileSync(file, changed)
  const rejected = run()
  expect.soft(rejected.status, rejected.stderr).toBe(1)
  expect.soft(rejected.stderr).toContain('activity:removed')
  await expect.soft(validatePackCandidate(source, [], () => [])).rejects.toThrow('activity:removed')
  await expect(validateExportedPages(source)).rejects.toThrow('activity:removed')
  expect(readFileSync(file, 'utf8')).toBe(changed)
}, 30000)

it('binds a map button to a declared destination and validates it on export', async () => {
  const candidates = await activityPageCandidates(source, { key })
  expect(candidates.operations).toContainEqual({ id: 'move:location:library', label: '前往 · 书房' })
  const page = { ...original, elements: [{ id: 'leave', operation: 'move:location:library' }] }
  await saveActivityPage(source, { key, base: original, page })
  await expect(validateExportedPages(source)).resolves.toBeUndefined()
  const invalid = { ...page, elements: [{ id: 'leave', operation: 'move:location:missing' }] }
  await expect(saveActivityPage(source, { key, base: page, page: invalid })).rejects.toThrow(/找不到操作/)
})

it('discovers existing activity keys, preserves imported bytes and resolves bindings per activity', async () => {
  expect((await activityPages(packFixture('hill-ruins'))).activities).toContainEqual({
    key: 'rpg-map-ruin-1',
    title: '遗迹一层',
  })
  const book = await activityPages(source)
  expect(book.activities).toContainEqual({ key, title: '读便笺' })
  expect(book.bindings[key]).toEqual(original)
  const html = 'activities/reading/letter.html',
    css = 'activities/reading/纸张.css'
  const files = [
    {
      path: html,
      text: '<link rel="stylesheet" href="纸张.css"><script type="module" src="./letter.mjs"></script><main data-activity-actions></main>',
    },
    { path: css, text: 'body { color: navy; }' },
    { path: 'activities/reading/letter.mjs', text: "import './fold.js'" },
    { path: 'activities/reading/fold.js', text: "document.title = '翻过信纸'" },
  ]
  for (const file of files) {
    importActivityPageFile(source, file)
    expect(importActivityPageFile(source, file)).toEqual({ path: file.path })
  }
  expect((await activityPages(source)).files).toEqual(expect.arrayContaining(files.map(f => f.path)))
  await saveActivityPage(source, { key, base: original, page: { html } })
  await expect(saveActivityPage(source, { key, base: original, page: { html, css } })).rejects.toBeInstanceOf(
    EditConflict,
  )
  await saveActivityPage(source, { key, base: { html }, page: { html, css } })
  const { directory } = await exportProject(source, join(temp, 'export'))
  const web = await loadPackWeb(directory)
  expect(web?.activityPages?.[key]).toEqual({ html, css })
  expect(web?.page).toBeUndefined()
  for (const f of files) expect(readFileSync(join(directory, 'frontend', f.path), 'utf8')).toBe(f.text)
  await saveActivityPage(source, { key, base: { html, css }, page: null })
  expect((await activityPages(source)).bindings).toEqual({})
})
it('checks missing resources and stale references, and permits removing an obsolete binding', async () => {
  await expect(
    saveActivityPage(source, { key, base: original, page: { ...original, css: 'activities/missing.css' } }),
  ).rejects.toThrow(/找不到页面资源/)
  expect(() => importActivityPageFile(source, { path: 'activities/../outside.css', text: '' })).toThrow()
  writeFileSync(join(source, 'frontend/activity-pages.json'), JSON.stringify({ obsolete: original }))
  await expect(validateExportedPages(source)).rejects.toThrow(/活动不存在/)
  await saveActivityPage(source, { key: 'obsolete', base: original, page: null })
  await expect(validateExportedPages(source)).resolves.toBeUndefined()
})
it('discovers RPG declarations before a trial and a stable projected HP field in the encounter', async () => {
  const rpg = packFixture('hill-ruins'),
    request = { key: 'rpg-map-ruin-1' }
  const menu = await activityPageCandidates(rpg, request)
  expect(menu.sampled).toBe(false)
  expect(menu.operations).toContainEqual({ id: 'activity:skill', label: '使用技能' })
  expect(menu.fields[0]?.options).toContain('fighting')
  const sampled = await activityPageCandidates(rpg, {
    ...request,
    trial: true,
    scenes: { 'character:player': 'scene:ruin-1', 'character:cheng': 'scene:ruin-1' },
  })
  expect(sampled.sampled).toBe(true)
  expect(sampled.fields.find(v => v.label.includes('遗迹守卫') && 'relativeTo' in v.field)).toMatchObject({
    field: { source: 'stage', path: ['units', { by: 'id', is: expect.any(String) }, 'hp'], relativeTo: 'maxHp' },
  })
})
it('validates operation and image references and exports conditional assets byte for byte', async () => {
  const image = 'activities/letter.svg'
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><desc>信封</desc></svg>')
  const rule = { field: { source: 'phase' }, compare: 'eq', value: 'choice', effect: { kind: 'image', value: image } }
  const page = { ...original, sceneChat: true, elements: [{ id: 'leave', operation: 'activity:leave', rules: [rule] }] }
  const save = (p: unknown) => saveActivityPage(source, { key, base: original, page: p })
  await expect(save({ ...page, sceneChat: 'yes' })).rejects.toThrow('sceneChat')
  await expect(save(page)).rejects.toThrow(/找不到页面资源/)
  importActivityPageFile(source, { path: image, base64: bytes.toString('base64') })
  await expect(save({ ...page, elements: [{ id: 'leave', operation: 'activity:missing' }] })).rejects.toThrow(
    /找不到操作/,
  )
  await save(page)
  const { directory } = await exportProject(source, join(temp, 'export'))
  expect((await loadPackWeb(directory))?.activityPages?.[key]).toEqual(page)
  expect(readFileSync(join(directory, 'frontend', image))).toEqual(bytes)
  writeFileSync(
    join(source, 'frontend/activity-pages.json'),
    JSON.stringify({ [key]: { ...page, elements: [{ id: 'leave', operation: 'activity:removed' }] } }),
  )
  await expect(exportProject(source, join(temp, 'broken'))).rejects.toThrow(/找不到操作/)
})
it('checks raw HTML button references after applying editor overrides', async () => {
  const html = 'activities/custom.html'
  importActivityPageFile(source, {
    path: html,
    text: '<button data-activity-operation="activity:leave">退出</button><button id="changed" data-activity-operation="activity:obsolete">另一选项</button>',
  })
  const page = { html }
  await expect(saveActivityPage(source, { key, base: original, page })).rejects.toThrow(/HTML 按钮操作/)
  const overridden = { html, elements: [{ id: 'changed', operation: 'activity:ask-alin' }] }
  await saveActivityPage(source, { key, base: original, page: overridden })
  await expect(validateExportedPages(source)).resolves.toBeUndefined()
  writeFileSync(join(source, 'frontend/activity-pages.json'), JSON.stringify({ [key]: page }))
  await expect(validateExportedPages(source)).rejects.toThrow(/HTML 按钮操作/)
})
it('serves the bound page and local stylesheet in a real preview and preserves the plain template', async () => {
  const path = join(source, 'frontend', original.html)
  const markup = '<!-- 信笺 -->\n' + readFileSync(path, 'utf8')
  writeFileSync(path, markup)
  const session = await previewActivityPage(source, { key })
  try {
    expect(session.started).toBe(true)
    const url = new URL(session.url),
      headers = { 'x-playtest-token': url.hash.slice('#token='.length) }
    const init = async (query = '') => (await fetch(url.origin + '/frontend-api/v1/init' + query, { headers })).json()
    expect((await init()).view.activity).toMatchObject({ active: true, key })
    expect((await init()).activityPages[key]).toEqual(original)
    expect((await init('?template=default')).activityPages).toBeUndefined()
    const html = await fetch(url.origin + '/frontend/activity/' + original.html)
    expect(html.headers.get('content-security-policy')).toContain("script-src 'none'")
    expect(await html.text()).toBe(readFileSync(join(source, 'frontend', original.html), 'utf8'))
    const active = await fetch(url.origin + '/frontend/activity/' + original.html + '?activity=' + key)
    const csp = active.headers.get('content-security-policy')
    expect(csp).toContain('sandbox allow-scripts;')
    expect(csp).toContain("connect-src 'none'")
    expect(csp).not.toContain('allow-same-origin')
    expect(await active.text()).toMatch(
      /^<!-- 信笺 -->\s*<!doctype html><script src="\/frontend\/activity-runtime\.js"><\/script>/i,
    )
    const other = await fetch(url.origin + '/frontend/activity/' + original.html + '?activity=unknown')
    expect(other.headers.get('content-security-policy')).toContain("script-src 'none'")
    const css = await fetch(url.origin + '/frontend/activity/' + original.css)
    expect(css.headers.get('content-type')).toMatch(/^text\/css/)
    expect(await css.text()).toBe(readFileSync(join(source, 'frontend', original.css), 'utf8'))
  } finally {
    await session.close()
  }
})
