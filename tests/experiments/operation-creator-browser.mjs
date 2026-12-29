/** After building dist-creator, run with the same browser settings as operation-editor-browser.mjs.
 * This exercises the actual Host API, embedded creator page and a public, disposable world. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core')
const root = mkdtempSync(join(tmpdir(), 'operation-creator-'))
const packPath = join(root, 'pack')
const token = randomBytes(32).toString('hex')
const errors = []
let server,
  browser,
  runtime,
  stub,
  page,
  phase = 'assemble'
try {
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', packPath])
  stub = await startFakeProvider('openai', () => ({ text: 'abstain' }))
  const base = fakeModels(stub.endpoint).default
  runtime = await WorldHostRuntime.create({
    packPath,
    dataDirectory: join(root, 'world'),
    timeoutMs: 5000,
    serialScheduling: true,
    models: { default: { ...base, decision: { ...base.decision, toolProtocolMode: 'native_multi' } }, characters: {} },
  })
  server = createHostServer(
    Object.assign(runtime, {
      creatorMeta: () => ({
        title: '灯下勘查',
        storyline: '主故事线',
        characters: [{ id: 'character:cheng', name: '澄' }],
      }),
    }),
    token,
  )
  const port = await listenOnSafePort(server)
  const url = 'http://127.0.0.1:' + port
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true })
  page = await browser.newPage({ viewport: { width: 1580, height: 960 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.name))
  const button = name => page.getByRole('button', { name, exact: true })
  const inspector = async name => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === url + '/api/request-inspector' && r.request().method() === 'POST'),
      button(name).click(),
    ])
    assert.equal(response.status(), 200)
    return (await response.json()).enabled
  }
  const open = async () => {
    await page.goto(url + '/creator/#token=' + token)
    await button('世界总览').waitFor()
    assert(!new URL(page.url()).hash, 'The creator page must clear its launch fragment')
  }
  const ref = 'investigation:search@1'
  phase = 'enable inspection'
  await open()
  await button('模型请求').click()
  assert.equal(await inspector('启用采集'), true)
  phase = 'play'
  const begin = {
    activityKey: 'field-study',
    operation: 'start',
    parameters: {},
    requestId: 'start',
    activityId: null,
    revision: 0,
  }
  const start = await runtime.activityAction(begin)
  const offset = stub.calls.length
  await runtime.activityAction({
    ...begin,
    operation: 'pass-book',
    activityId: start.activity.id,
    revision: start.activity.revision,
    requestId: 'pass',
  })
  assert.equal(stub.calls.length, offset + 1)
  const names = stub.calls.at(-1).body.tools.map(t => t.function.name)
  assert(names.includes('search_room'))
  phase = 'world catalog'
  await button('世界总览').click()
  await page.locator('summary').filter({ hasText: '运行能力（' }).click()
  await page.getByRole('combobox', { name: '按运行能力类别筛选' }).selectOption('operation')
  await page.getByRole('searchbox', { name: '搜索运行能力' }).fill('investigation:search')
  const catalog = page.locator('details tbody tr').filter({ hasText: 'investigation:search' })
  await catalog.waitFor()
  assert.equal(await catalog.count(), 1)
  phase = 'actor inspection'
  const projection = page.locator('.cr-projection')
  const observe = async () => {
    await button('查看澄的授权观察').click()
    if (!(await projection.evaluate(el => el.open))) await projection.locator('summary').click()
  }
  await observe()
  await projection.getByText('search_room', { exact: true }).waitFor()
  const row = projection.locator('tbody tr').filter({ hasText: ref })
  assert.match(await row.innerText(), /已授权\s+已列出/u)
  const description = await projection.innerText()
  assert.match(description, /角色决策\s*·\s*#\d+/u)
  assert.match(description, /实际请求 · openai · native_multi/u)
  assert.doesNotMatch(description, /targetRef|arguments|clue:letter|bindingId|offerId|messages|apiKey/u)
  assert.deepEqual(await projection.locator('li code').allTextContents(), names)
  assert((await projection.locator('li').filter({ hasText: 'search_room' }).innerText()).includes(ref))
  phase = 'stop capture'
  await button('模型请求').click()
  assert.equal(await inspector('停止采集并清空临时列表'), false)
  await observe()
  await projection.getByText('没有已采集的角色候选', { exact: false }).waitFor()
  assert.doesNotMatch(await projection.innerText(), /search_room|native_multi/u)
  assert.match(await row.innerText(), /已授权\s+未采集/u)
  phase = 'player view'
  const headers = { 'x-playtest-token': token }
  const init = await fetch(url + '/frontend-api/v1/init', { headers })
  assert.equal(init.status, 200)
  assert.doesNotMatch(
    await init.text(),
    /operationProjection|confirmedTools|search_room|creator-debug|runtimeCapabilities/u,
  )
  assert.equal((await fetch(url + '/frontend-api/v1/creator-debug', { headers })).status, 404)
  assert.equal(stub.calls.length, offset + 1)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      browser: browser.version(),
      sample: 'field-study',
      capture: 'enabled, matched, stopped, cleared',
      worldCatalog: true,
      actorRef: ref,
      names,
      playerViewIsolated: true,
      extraCalls: 0,
      errors,
    }),
  )
} catch (error) {
  console.error('Creator browser failed at ' + phase, errors)
  throw error
} finally {
  await browser?.close()
  if (server?.listening) await new Promise(resolve => server.close(resolve))
  await runtime?.close()
  await stub?.close()
  rmSync(root, { recursive: true, force: true })
}
