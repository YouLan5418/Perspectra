/** Build dist-editor first. Uses the same Playwright and Chromium environment as operation-editor-browser.mjs. */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core')
const temp = mkdtempSync(join(tmpdir(), 'studio-item-placement-'))
const root = join(temp, 'source')
let server, browser
try {
  cpSync('examples/public-world', root, { recursive: true })
  server = await startEditorServer(root, { picker: true })
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 960 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const by = (scope, name) => scope.getByRole('button', { name, exact: true })
  const domain = name => by(page.locator('nav[aria-label="工作区"]'), name).click()
  const outline = page.locator('nav[aria-label="层级大纲"]')
  const openItem = id => outline.locator('button.tree-entry[title*="' + id + '"]').click()
  const panel = page.getByRole('region', { name: '物品归属与容器' })
  const parent = panel.getByLabel('开局归属')
  const advanced = async () => {
    const summary = panel.locator('details.advanced:not([open]) > summary')
    if (await summary.count()) await summary.click()
  }
  const save = async (operation = 'record-save', button = '保存记录') => {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/editor' && r.request().postDataJSON().operation === operation),
      by(page, button).click(),
    ])
    const result = await response.json()
    assert.equal(response.status(), 200, result.error)
    await page.locator('fieldset:disabled .placement').waitFor({ state: 'hidden' })
    return result
  }
  await page.goto(server.url)
  await domain('空间')
  await by(outline, '新建物品').click()
  await page.locator('#field-name').fill('玻璃盒')
  await page.locator('#field-kind').fill('case')
  await parent.selectOption({ label: '玩家' })
  await advanced()
  await panel.getByLabel('容器状态').selectOption('closed-transparent')
  const box = (await save()).saved
  await advanced()
  await panel.getByText('从此物品新建模板', { exact: true }).click()
  await panel.getByLabel('新模板 ID').fill('glass')
  await save('item-template-save', '创建模板')
  await openItem('entity:opener')
  await parent.selectOption({ label: '玻璃盒' })
  assert.match(await panel.innerText(), /门廊 › 玩家 › 玻璃盒 › 开信刀/)
  assert.match(await panel.innerText(), /关闭且透明/)
  await save()
  const { items, templates } = await runEditorCli(['item-placement', root])
  assert.equal(items.find(r => r.id === 'entity:opener').containers[0].id, box.id)
  assert.equal(templates[0].templateId, 'glass')
  await openItem(box.id)
  await panel.locator('summary').filter({hasText:'关闭 · 透明'}).waitFor()
  await advanced()
  assert.ok(await panel.locator('#field-access option[value=""]').isDisabled())
  await by(panel, '开信刀').click()
  await parent.selectOption('')
  await page.locator('#field-locationId').selectOption('location:library')
  await save()
  const after = await runEditorCli(['item-placement', root])
  assert.equal(after.items.find(r => r.id === 'entity:opener').path, '书房')
  await by(outline, '新建物品').click()
  await page.getByRole('heading', { name: '新建物品', exact: true }).waitFor()
  await advanced()
  await panel.getByLabel('物品模板').selectOption('glass')
  await by(panel, '套用模板字段').click()
  assert.equal(await page.locator('#field-kind').inputValue(), 'case')
  assert.equal(await panel.getByLabel('容器状态').inputValue(), 'closed-transparent')
  await page.locator('#field-locationId').selectOption('location:start')
  await save()
  await domain('角色')
  await by(page, '阿林 · 持有与放置').click()
  await page.locator('#studio-evidence').getByText(/由他人保管/).waitFor()
  await domain('空间')
  await by(page, '地点管理').click()
  await page.locator('.location-exits > summary').click()
  await page.getByLabel('限制从此地前往的地点').check()
  await page.getByText(/未选出口/).waitFor()
  await page.getByRole('group', { name: '允许前往的地点' }).getByRole('checkbox').first().check()
  const location = (await save()).saved
  assert.equal(location.values.exits.length, 1)
  const exits = (await runEditorCli(['location-exits', root])).locations
  assert.deepEqual(exits.find(r => r.id === location.id).exits, location.values.exits)
  assert.equal(exits.find(r => r.id !== location.id).exits, null)
  assert.deepEqual(errors, [])
  console.log('Studio item placement, templates, CLI round trip and character isolation passed')
} finally {
  await browser?.close()
  await server?.close()
  rmSync(temp, { recursive: true, force: true })
}
