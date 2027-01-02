/** node --import tsx tests/experiments/operation-editor-browser.mjs
 * Build the workbench first. Requires a local playwright-core and a Chromium executable.
 * The entire run, including the exported game, uses a disposable public example. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { previewActivityPage } from '../../apps/host/src/editor/activity-page-preview.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core')
const temp = mkdtempSync(join(tmpdir(), 'perspectra-operation-workbench-'))
const root = join(temp, 'source')
const id = 'porch:inspect'
const check = 'inspect_note'
const errors = []
let phase = 'start',
  browser,
  server,
  page,
  preview
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
async function openSection(page, domain, name) {
  await button(page.locator('nav[aria-label="工作区"]'), domain).click()
  if (name) await button(page.locator('nav[aria-label="层级大纲"]'), name).click()
}
async function request(page, operation, act, status = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(
      r => new URL(r.url()).pathname === '/api/editor' && r.request().postDataJSON().operation === operation,
      { timeout: 25000 },
    ),
    act(),
  ])
  const json = await response.json()
  assert.equal(response.status(), status, operation + ' ' + response.status() + ' ' + (json.error ?? ''))
  return json
}
async function openEditor() {
  const p = await browser.newPage({ viewport: { width: 1680, height: 1040 } })
  p.setDefaultTimeout(7500)
  p.on('pageerror', error => errors.push(error.name))
  await p.goto(server.url)
  await p.locator('nav[aria-label="工作区"]').waitFor()
  return p
}
async function selectRole(p, character) {
  await openSection(p, '角色')
  await p.locator('button.tree-entry[title*="' + character + '"]').click()
  await button(p, '操作授权').click()
  const box = p.getByLabel('操作授权 ' + id, { exact: true })
  await box.waitFor()
  return box
}
try {
  cpSync(resolve('examples/public-world'), root, { recursive: true })
  server = await startEditorServer(root, { picker: true })
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true })
  page = await openEditor()
  phase = 'matrix'
  await openSection(page, '角色')
  await button(page, '阿林 · 开局同场').click()
  const evidence = page.locator('#studio-evidence')
  await evidence.getByText('同场角色 · 玩家', { exact: true }).waitFor()
  await button(evidence, '打开角色档案').click()
  await page.locator('.outliner [aria-current="page"][title*="character:companion"]').waitFor()
  await button(page, '钉住对照 · 阿林').click()
  phase = 'author'
  await openSection(page, '规则', '日常交互')
  await page.locator('.comparison').getByText('角色 · character:companion', { exact: true }).waitFor()
  await button(page, '取消钉住').click()
  await button(page, '新增日常交互').click()
  const form = page.locator('.managed-view .studio-inspector')
  await form.getByLabel('标识', { exact: true }).fill(id)
  await form.getByLabel('文案', { exact: true }).fill('查阅笔记')
  await form.getByLabel('允许 NPC').check()
  await form.getByLabel('回应范围').selectOption('none')
  await form.getByLabel('授权范围').selectOption('world:assigned')
  await form.getByLabel('工具呈现').selectOption('native')
  await form.getByLabel('工具名称').fill(check)
  await form.getByLabel('工具说明').fill('查阅自己的随身笔记。')
  const written = await request(page, 'interactions-draft-save', () => button(page, '保存并预检').click())
  assert.equal(written.draft.interactions.find(o => o.id === id).tool.name, check)
  phase = 'role'
  const player = await selectRole(page, 'character:player')
  assert.equal(await player.inputValue(), 'inherit')
  const second = await openEditor()
  const concurrent = await selectRole(second, 'character:player')
  await player.selectOption('allow')
  await request(page, 'operation-grants-save', () => page.locator('button.save-command').click())
  phase = 'conflict'
  await concurrent.selectOption('deny')
  await request(second, 'operation-grants-save', () => second.locator('button.save-command').click(), 409)
  assert.equal(await concurrent.inputValue(), 'deny')
  await second.close()
  const npc = await selectRole(page, 'character:companion')
  assert.equal(await npc.inputValue(), 'inherit')
  await page.close()
  page = await openEditor()
  assert.equal(await (await selectRole(page, 'character:player')).inputValue(), 'allow')
  phase = 'v1 binding'
  await openSection(page, '规则', '活动画布')
  const editor = page.locator('.activity-editor')
  await editor.locator('button.node').filter({ hasText: '先不拆' }).click()
  await editor.getByLabel('绑定操作', { exact: true }).selectOption(id + '@1')
  await editor.getByLabel('绑定模式', { exact: true }).selectOption('bind')
  const save = () => request(page, 'save', () => button(editor, '保存草稿').click())
  const before = await save()
  const binding = { id, version: 1, mode: 'bind' }
  assert.deepEqual(before.choices.find(c => c.id === 'leave').operation, binding)
  phase = 'v1 trial'
  const trial = await request(page, 'play', () => button(page, '活动推演').click())
  assert.equal(trial.checks.find(c => c.id === 'leave').available, true)
  const row = editor.locator('.check').filter({ hasText: '先不拆' })
  const resolved = await request(page, 'play', () => button(row, '从起点执行').click())
  assert.equal(resolved.phase, 'ended')
  phase = 'upgrade'
  await button(editor, '升级为多阶段节点画布').click()
  const upgraded = await save()
  const port = graph => graph.nodes.flatMap(n => n.ports ?? []).find(p => p.id === 'leave')
  assert.deepEqual(port(upgraded).operation, binding)
  phase = 'v2 trial'
  const ready = await request(page, 'play', () => button(page, '活动推演').click())
  await button(page.locator('.trial-banner'), '退出推演').waitFor()
  assert.equal(ready.currentChecks.find(c => c.id === 'leave').available, true)
  const end = await request(page, 'play', () => editor.locator('button.port[data-port="leave"]').click())
  assert.equal(end.phase, 'ended')
  phase = 'replay'
  const replay = await request(page, 'tests-run', () => button(editor, '存为自动化用例').click())
  assert.equal(replay.cases[0].status, 'passed')
  await button(page.locator('.trial-banner'), '退出推演').click()
  await page.locator('.trial-banner').waitFor({ state: 'detached' })
  phase = 'reopen'
  const exported = await runEditorCli(['export', root, join(temp, 'out')])
  const book = await runEditorCli(['operation-grants', exported.directory])
  assert.deepEqual(book.operationGrants, { characters: { 'character:player': { allow: [id] } } })
  assert.equal(book.operations.find(o => o.id === id).tool.name, check)
  assert(!book.operations.some(o => o.id === 'activity:read-note:leave'))
  const project = await runEditorCli(['open', exported.directory])
  assert.deepEqual(port(project.graphs.find(g => g.key === 'read-note')).operation, binding)
  phase = 'custom page'
  preview = await previewActivityPage(exported.directory, { key: 'read-note' })
  assert.equal(preview.started, true)
  const client = await browser.newPage()
  client.setDefaultTimeout(10000)
  client.on('pageerror', error => errors.push(error.name))
  let clicks = 0
  client.on('request', r => {
    if (new URL(r.url()).pathname === '/frontend-api/v1/action' && r.method() === 'POST') clicks++
  })
  await client.goto(preview.url)
  // 页面 HTML 先出现，等宿主绑定可用操作后再点击。
  const leave = client.frameLocator('#activity-page').locator('#leave[data-activity-operation]:enabled')
  await leave.waitFor()
  const [action] = await Promise.all([
    client.waitForResponse(
      r => new URL(r.url()).pathname === '/frontend-api/v1/action' && r.request().method() === 'POST',
    ),
    leave.click(),
  ])
  assert.equal(action.status(), 200)
  const receipt = await action.json()
  assert.equal(receipt.activity?.active ?? false, false)
  assert.equal(Array.isArray(receipt.actions), true)
  await client.locator('#activity-page').waitFor({ state: 'detached' })
  assert.equal(clicks, 1)
  await client.close()
  await preview.close()
  preview = undefined
  phase = 'multiple targets on the same custom button'
  const items = join(temp, 'items')
  cpSync(resolve('examples/public-world'), items, { recursive: true })
  const entitiesFile = join(items, 'entities.json')
  const entities = JSON.parse(readFileSync(entitiesFile, 'utf8'))
  entities.entities.push({ ...entities.entities[0], entityId: 'entity:pen', name: '记录笔' })
  writeFileSync(entitiesFile, JSON.stringify(entities))
  const statusFile = join(items, 'scripts/status.js')
  writeFileSync(
    statusFile,
    readFileSync(statusFile, 'utf8').replace('take:["entity:opener"]', 'take:["entity:opener","entity:pen"]'),
  )
  const original = readProject(items).graphs.find(g => g.key === 'read-note')
  saveGraph(items, original, {
    ...original,
    choices: original.choices.map(c =>
      c.id === 'leave' ? { ...c, operation: { id: 'status:take', version: 1, mode: 'bind' } } : c,
    ),
  })
  preview = await previewActivityPage(items, { key: 'read-note' })
  const itemPage = await browser.newPage()
  itemPage.setDefaultTimeout(10000)
  itemPage.on('pageerror', error => errors.push(error.name))
  await itemPage.goto(preview.url)
  const frame = itemPage.frameLocator('#activity-page')
  const control = frame.locator('#leave')
  const picker = frame.getByLabel('选择操作对象')
  await picker.waitFor()
  assert.equal(await control.isDisabled(), true)
  const labels = await picker.locator('option').allTextContents()
  assert.equal(labels.length, 3)
  const pen = labels.find(label => label.includes('记录笔'))
  assert(pen)
  await picker.selectOption({ label: pen })
  assert.equal(await control.isEnabled(), true)
  const [clicked] = await Promise.all([
    itemPage.waitForResponse(
      r => new URL(r.url()).pathname === '/frontend-api/v1/action' && r.request().method() === 'POST',
    ),
    control.click(),
  ])
  assert.equal(clicked.status(), 200)
  const update = await clicked.json()
  assert.deepEqual(
    update.items.filter(i => i.where === 'held').map(i => i.id),
    ['entity:pen'],
  )
  assert.equal(update.items.find(i => i.id === 'entity:opener').where, 'here')
  await itemPage.locator('#activity-page').waitFor({ state: 'detached' })
  await itemPage.close()
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      chromium: browser.version(),
      operation: id,
      tool: check,
      role: 'character:player',
      conflict: 409,
      otherRole: 'inherit',
      v1: resolved.phase,
      v2: end.phase,
      reopened: true,
      replay: replay.cases[0].status,
      customPageClicks: clicks,
      selectedItem: 'entity:pen',
      browserErrors: 0,
    }),
  )
} catch (error) {
  console.error(
    'Failed during ' +
      phase +
      ': ' +
      error.name +
      ' ' +
      error.message
        .split('\n')
        .slice(0, 3)
        .join(' ')
        .replace(/https?:\S+/g, '<local>'),
  )
  if (page && !page.isClosed())
    console.error((await page.locator('body').innerText()).slice(-720).replace(/https?:\S+/g, '<local>'))
  process.exitCode = 1
} finally {
  await browser?.close()
  await preview?.close()
  await server?.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
}
