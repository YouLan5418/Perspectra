/** Build dist-editor as usual or set EDITOR_ASSETS to a freshly built editor asset directory.
 * Run from the repository root: node --import tsx tests/experiments/state-editor-browser.mjs
 * Set CHROMIUM_PATH and PLAYWRIGHT_MODULE when Chromium and playwright-core are outside their default locations.
 * All authored files are disposable. */
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFixture } from '../fixtures/world-source.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { knowledgeSchema } from '../../packages/world-pack/src/editor-knowledge.ts'
import { saveKnowledge } from '../../apps/host/src/editor/knowledge.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright-core')
const evidence = resolve('.tmp/state/editor-browser')
mkdirSync(evidence, { recursive: true })
const assets = resolve(process.env.EDITOR_ASSETS ?? 'apps/launcher/dist-editor')
assert(existsSync(join(assets, 'index.html')), 'Build the Launcher editor before running this check.')
const temp = mkdtempSync(join(evidence, 'workspace-'))
const pack = join(temp, 'porch-note')
const key = 'campus-open',
  other = 'hall-sign',
  id = 'campus:close'
const errors = []
let server,
  browser,
  page,
  phase = 'fixture',
  summary
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
async function openRules(name) {
  await button(page.locator('nav[aria-label="工作区"]'), '规则').click()
  await button(page.locator('nav[aria-label="层级大纲"]'), name).click()
}
const form = () => page.locator('.managed-view .studio-inspector')
const condition = () => form().getByLabel('条件', { exact: true })
const screenshot = async name => page.screenshot({ path: join(evidence, name + '.png') })
async function action(operation, act, filter = () => true) {
  const [response] = await Promise.all([
    page.waitForResponse(
      r => {
        if (new URL(r.url()).pathname !== '/api/editor') return false
        const body = r.request().postDataJSON()
        return body.operation === operation && filter(body)
      },
      { timeout: 25000 },
    ),
    act(),
  ])
  const value = await response.json()
  assert.equal(response.status(), 200, operation + ' ' + (value.error ?? ''))
  return value
}
async function fixture() {
  writeFixture(pack, 'porch-note')
  appendFileSync(
    join(pack, 'scripts/status.js'),
    `
;{
  const script=globalThis.statusScript
  const initialize=script.initialize
  script.definition.statuses.push({key:'hall-sign',label:'书房告示',owner:'public',type:'boolean',alwaysKnown:true,locations:['location:library']})
  script.initialize=function(...args){
    const state=initialize.apply(this,args)
    state.public['hall-sign']=true
    return state
  }
}
`,
  )
  const save = (kind, row) => editorCommand(pack, { operation: 'rule-save', kind, base: null, row })
  await save('variable', { key, label: '校庆开幕', type: 'boolean', initial: false })
  await save('event', {
    id: 'bell',
    type: 'campus.open@1',
    location: 'location:start',
    round: 1,
    observation: '礼堂钟响，校庆开幕。',
    set: { key, value: true },
  })
  const graph = {
    key: 'booth',
    title: '校庆摊位',
    opening: '铺好摊布。',
    variables: [{ key:'stamps', label:'本人盖章', scope:'private', type:'boolean', initial:false }],
    choices: [
      {
        id: 'stamp',
        label: '领取印章',
        condition: { kind: 'world', ref: key, value: true },
        speech: '',
        result: '盖好印章。',
        next: 'end',
      },
    ],
  }
  await editorCommand(pack, { operation: 'save', base: null, graph })
  const when = knowledgeSchema({
    match: 'one',
    terms: [{path:['activity','game','private','variables','stamps'], comparison:'eq',value:true}],
  })
  saveKnowledge(pack, {
    base: null, row: { documentId: 'document:stamp', text:'本次摊位的个人印记。', usage:'world_context', audience:'public',
    characterIds:[], delivery:{constant:true, keywords:[],priority:1,when}}
  })
}
async function compareReferences(ref) {
  const report = await action(
    'state-references',
    () => page.locator('.rule-desk button.entry').filter({ hasText: ref }).click(),
    b => b.id === ref,
  )
  const file = join(temp, 'query.json')
  writeFileSync(file, JSON.stringify({ kind: 'world', id: ref }))
  assert.deepEqual(report, await runEditorCli(['state-references', pack, file]))
  assert.equal(report.stateId, 'world.' + ref)
  await page.locator('.rule-desk code').filter({ hasText: report.stateId }).waitFor()
  const labels = { read: '读取', propose: '提议变更', trigger: '状态触发' }
  for (const row of report.references) {
    const text = labels[row.access] + ' · ' + row.source + ' › ' + row.path
    await page.locator('.rule-desk').getByText(text, { exact: true }).waitFor()
  }
  return report
}
try {
  await fixture()
  phase = 'workbench'
  server = await startEditorServer(pack, { picker: true, assets: pathToFileURL(assets + '/') })
  const origin = new URL(server.url).origin
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true })
  page = await browser.newPage({ viewport: { width: 1680, height: 1080 } })
  page.setDefaultTimeout(8500)
  page.on('pageerror', e => errors.push(e.name))
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push('unexpected origin')
    return route.abort()
  })
  await page.goto(server.url)
  await openRules('日常交互')
  phase = 'conditions'
  await button(page, '新增日常交互').click()
  await form().getByLabel('标识', { exact: true }).fill(id)
  await form().getByLabel('文案', { exact: true }).fill('收摊')
  const options = await condition().locator('option').allTextContents()
  assert(options.some(label => label.includes('world.' + other) && label.includes('限地点')))
  assert(options.some(label => label.includes('world.' + key)))
  await condition().selectOption('world/' + key)
  await form().getByRole('checkbox', { name: '条件等于' }).check()
  phase = 'effect'
  await button(form(), '添加效果').click()
  await form().getByLabel('效果类型').selectOption('set-world-var')
  const output = form().locator('.effect-row select').nth(1)
  assert.equal(await output.inputValue(), key)
  const targets = await output.locator('option').allTextContents()
  assert(targets.some(label => label.includes('world.' + key)))
  assert(!targets.some(label => label.includes(other)))
  await output.scrollIntoViewIfNeeded()
  await screenshot('interaction')
  phase = 'travel-lock'
  await page
    .locator('.managed-view')
    .getByRole('button', { name: /^地点通行锁 ·/ })
    .click()
  await button(page, '新增地点通行锁').click()
  await form().getByLabel('终点').selectOption('location:start')
  await condition().selectOption('world/' + other)
  await form().getByRole('checkbox', { name: '条件等于' }).check()
  await screenshot('travel')
  phase = 'save'
  const { draft } = await action('interactions-draft-save', () => button(page, '保存并预检').click())
  assert.deepEqual(draft.interactions[0].when, { kind: 'world', ref: key, value: true })
  assert.deepEqual(draft.interactions[0].effects, [{ kind: 'set-world-var', ref: key, value: false }])
  assert.equal(draft.travelLocks[0].condition.ref, other)
  assert(!draft.variables?.length)
  assert.deepEqual(JSON.parse(readFileSync(join(pack, 'creator-interactions.json'), 'utf8')), draft)
  phase = 'state hub'
  await openRules('统一状态中心')
  const evidencePanel = page.locator('#studio-evidence')
  await page.getByLabel('状态作用域').selectOption('local')
  await page.getByLabel('搜索状态').fill('stamps')
  await page.locator('.state-list button').filter({ hasText: '本人盖章' }).click()
  await evidencePanel.getByText('activity.booth.private.stamps', { exact: true }).waitFor()
  await screenshot('state-hub')
  await button(page, '钉住全部状态').click()
  await page.locator('.state-pin').filter({ hasText: 'world.' + key }).waitFor()
  await button(page, '当前因果').click()
  await button(evidencePanel, '打开活动画布').click()
  const variable = page.locator('.activity-editor .variable-form')
  await variable.waitFor()
  assert.equal(await variable.getByPlaceholder('porch-light').inputValue(), 'stamps')
  await page.locator('.state-pin').filter({ hasText: 'world.' + key }).waitFor()
  await button(variable, '取消').click()
  await button(page, '取消钉住').click()
  phase = 'references'
  await openRules('世界变量')
  await page.locator('.rule-desk code').waitFor()
  const report = await compareReferences(key)
  assert.deepEqual(report.references.map(r => r.section + '/' + r.access).sort(), [
    'activity/read',
    'event/propose',
    'interaction/propose',
    'interaction/read',
  ])
  const manual = report.unresolved.find(entry => entry.source === 'scripts/status.js')
  assert(manual)
  await page.locator('.rule-desk summary').filter({ hasText: '需人工核对的脚本' }).click()
  await page
    .locator('.rule-desk details')
    .getByText(manual.source + ' › ' + manual.reason, { exact: true })
    .waitFor()
  await screenshot('references')
  phase = 'activity'
  const link = report.references.find(r => r.section === 'activity')
  await button(page.locator('.rule-desk'), link.label).click()
  const activity = page.locator('.activity-editor')
  const field = activity.getByLabel('出现条件', { exact: true })
  await field.waitFor()
  assert.equal(await field.inputValue(), 'world/' + key)
  assert.equal(await activity.getByLabel('选项文案', { exact: true }).inputValue(), '领取印章')
  await screenshot('activity')
  phase = 'local-references'
  await activity.locator('.viewport button.opening').click()
  const inspect = activity.getByRole('complementary', { name: '节点属性' })
  const local = await action('state-references', () => button(inspect,'查看引用').click(), q=>q.kind==='local'&&q.id==='stamps')
  const request = join(temp,'local.json')
  writeFileSync(request, JSON.stringify({kind:'local',id:'stamps',activity:'booth'}))
  assert.deepEqual(local,await runEditorCli(['state-references',pack,request]))
  assert.equal(local.stateId,'activity.booth.private.stamps')
  const issue = local.unresolved.find(r=>r.documentId==='document:stamp')
  assert(issue)
  await inspect.getByText(local.stateId,{exact:true}).waitFor()
  await inspect.getByText(issue.source+' › '+issue.reason,{exact:true}).waitFor()
  assert.equal(await page.getByText('这个活动变量尚无引用',{exact:true}).count(),0)
  await screenshot('local-references')
  phase = 'reopen'
  await page.reload()
  await openRules('日常交互')
  await condition().waitFor()
  assert.equal(await condition().inputValue(), 'world/' + key)
  await page
    .locator('.managed-view')
    .getByRole('button', { name: /^地点通行锁 ·/ })
    .click()
  assert.equal(await condition().inputValue(), 'world/' + other)
  await openRules('世界变量')
  await page.locator('.rule-desk code').waitFor()
  await compareReferences(key)
  const lock = await compareReferences(other)
  assert.deepEqual(
    lock.references.map(r => r.section + '/' + r.access),
    ['travelLock/read'],
  )
  await page
    .locator('.rule-desk')
    .getByText(/源脚本声明/)
    .waitFor()
  await screenshot('readonly')
  assert.deepEqual(errors, [])
  summary = {
    chromium: browser.version(),
    sample: 'porch-note',
    stateId: report.stateId,
    conditionOptions: options.filter(label => label.includes('world.')),
    writeOptions: targets,
    uses: report.references
      .concat(lock.references)
      .map(({ section, access, source, path }) => ({ section, access, source, path })),
    localReference: { id:local.stateId, source: issue.source, path: issue.path, cliMatches:true },
    additionalDefinitions: draft.variables?.length ?? 0,
    manualReview: manual.source,
    cliMatches: true,
    activityLink: true,
    reopened: true,
    errors,
  }
} catch (error) {
  process.exitCode = 1
  const clean = text =>
    text
      .split('\n')
      .filter(line => !/https?:|auth|#|[a-f0-9]{36,}|token|cookie|session=|--user-data-dir/i.test(line))
      .join('\n')
      .slice(0, 1000)
  console.error('Failed during ' + phase + ' · ' + clean(error.message))
  if (page && !page.isClosed()) {
    await screenshot('failure')
  }
} finally {
  try {
    await browser?.close()
  } finally {
    try {
      await server?.close()
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
if (server) await assert.rejects(fetch(new URL('/editor/', server.url)), error => error.cause?.code === 'ECONNREFUSED')
if (summary) console.log(JSON.stringify({ ...summary, serverClosed: true }))
