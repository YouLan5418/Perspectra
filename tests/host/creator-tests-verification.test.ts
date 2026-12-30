import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { previewInteractions } from '../../apps/host/src/editor/activity-page-preview.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { saveTest, deleteTest, testsBook, runTests, exportTests } from '../../apps/host/src/editor/tests.ts'
import { runAcceptance } from '../../apps/host/src/simulation/acceptance.ts'
import { exportDigest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

let root: string, source: string
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const add = (id: string, scenario: unknown) => saveTest(source, { id, scenario, base: null })
const scenario = () => read(join(source, 'scenario.json'))
const empty = { title: '无断言', steps: [{ interact: 'investigation:search', expect: { status: {} } }] }
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'verification-'))
  source = join(root, 'source')
  cpSync(packFixture('investigation'), source, { recursive: true })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('binds workbench results to the exact files and publication executed, without extending CLI results', async () => {
  const first = add('initial', { title: '确认之前', steps: [{ wait: true }] })
  add('other', empty)
  const publication = await exportProject(source, join(root, 'external'))
  const digest = await exportDigest(publication.directory)
  // A peer replaces the selected legacy file as soon as the run has started.
  const running = editorCommand(source, { operation: 'tests-run', ids: ['initial'], includeRevisions: true })
  const later = saveTest(source, { ...first, scenario: { ...first.scenario, title: '另一端已改' } })
  expect(later.base).not.toBe(first.base)
  expect(await running).toMatchObject({
    built: true,
    cases: [{ id: 'initial', title: '确认之前' }],
    verifiedAgainst: { exportDigest: digest, files: [{ id: 'initial', mode: 'legacy', base: first.base }] },
  })
  const request = join(root, 'request.json')
  writeFileSync(request, JSON.stringify({ ids: ['initial'], includeRevisions: true }))
  const cli = await runEditorCli(['tests-run', source, request])
  expect(cli).toMatchObject({ built: true, cases: [{ id: 'initial', title: '另一端已改' }] })
  expect(cli).not.toHaveProperty('verifiedAgainst')
})

it('keeps private cases out of player exports and delivers independent CLI checkpoints', async () => {
  const hash = async () => (await compileWorldPackSource(source)).packHash
  const original = await hash()
  const baseline = await exportProject(source, join(root, 'before'))
  const test = scenario()
  delete test.steps[0].id
  test.steps[1].id = 'step-1'
  test.npcPlans = { 'character:cheng': [{ kind: 'abstain' }], 'character:aru': [] }
  const first = add('manifest', test)
  const second = add('empty', empty)
  expect(await hash()).toEqual(original)
  const out = await exportProject(source, join(root, 'after'))
  expect(existsSync(join(out.directory, 'creator-tests'))).toBe(false)
  expect(await exportDigest(out.directory)).toEqual(await exportDigest(baseline.directory))
  const dest = join(root, 'suite')
  expect(() => exportTests(source, join(out.directory, 'suite'))).toThrow(/玩家包之外/)
  expect(await runEditorCli(['tests-export', source, dest])).toMatchObject({ skipped: ['empty'], count: 1 })
  const manifest = join(dest, 'manifest.json')
  expect(read(manifest).cases).toMatchObject([
    { required: ['step-1-1', 'step-1', 'exhausted'], requiredPlans: ['character:cheng'] },
  ])
  expect((await runAcceptance(out.directory, manifest, [])).report.deliveryPassed).toBe(true)
  expect(() => exportTests(source, dest)).toThrow()
  deleteTest(source, first)
  expect(exportTests(source)).toMatchObject({ directory: null, skipped: ['empty'] })
  deleteTest(source, second)
  expect(await hash()).toEqual(original)
  expect(await exportDigest((await exportProject(source, join(root, 'final'))).directory)).toEqual(
    await exportDigest(baseline.directory),
  )
}, 60000)

it('round trips advanced fields, rejects invalid paths and checks both writes and deletes over HTTP', async () => {
  const action = scenario().steps[2].action
  const advanced = {
    title: '高级',
    steps: [{ action, expect: { error: '错误', fault: { pluginId: 'id', operation: 'act', invalidResult: true } } }],
    npcPlans: { 'character:aru': [{ kind: 'perform', action }] },
  }
  expect(() => add('../bad', advanced)).toThrow()
  expect(() => add('invalid', { title: 'bad', steps: [] })).toThrow()
  const first = add('advanced', advanced)
  const { cases, candidates } = await testsBook(source)
  expect(cases).toEqual([first])
  expect(cases[0]?.scenario).toEqual(advanced)
  expect(candidates.characterKeys).toContain('energy')
  expect(candidates.interactions).toContain('investigation:search')
  expect(candidates.interactionParameters.find(op => op.id === 'investigation:set-enabled')).toEqual({
    id: 'investigation:set-enabled',
    label: '调整搜查方式',
    schema: {
      type: 'object',
      properties: { enabled: { type: 'boolean', title: '允许搜查' } },
      required: ['enabled'],
      additionalProperties: false,
    },
  })
  await editorCommand(source, { operation: 'tests-save', ...first, scenario: { ...advanced, title: '最新' } })
  const server = await startEditorServer(source)
  try {
    const url = new URL(server.url)
    for (const operation of ['tests-save', 'tests-delete']) {
      const response = await fetch(url.origin + '/api/editor', {
        method: 'POST',
        headers: { 'x-editor-token': url.hash.slice(7), 'content-type': 'application/json' },
        body: JSON.stringify({ ...first, operation }),
      })
      expect(response.status).toBe(409)
    }
    expect((await testsBook(source)).cases[0]?.scenario.title).toBe('最新')
  } finally {
    await server.close()
  }
})

it('runs isolated cases with bounded assertion observations and no false positives', async () => {
  add('full', scenario())
  const step = scenario().steps[0]
  add('fresh', { title: '独立', steps: [step] })
  add('wrong', { title: '错误', steps: [{ ...step, expect: { status: { 'character:player.energy': 99 } } }] })
  add('missing', { title: '未请求', steps: [{ ...step, expect: { contextExcludes: { 'character:aru': '秘密' } } }] })
  add('unused', {
    title: '计划未用',
    steps: [step],
    npcPlans: { 'character:aru': [{ kind: 'say', text: '只有计划中存在' }] },
  })
  add('empty', empty)
  add('unavailable', { title: '无断言且静观不可用', steps: [{ wait: true }] })
  expect((await runTests(source, ['unavailable'])).summary.insufficient).toBe(1)
  add('blocked', { title: '中断', steps: [{ interact: 'none' }, step] })
  const result = await runTests(source, ['full', 'fresh', 'wrong', 'missing', 'unused', 'empty', 'blocked'])
  expect(result.summary).toMatchObject({ passed: 2, failed: 2, insufficient: 3 })
  expect(result.cases.map(c => c.status)).toEqual([
    'passed',
    'passed',
    'failed',
    'insufficient',
    'insufficient',
    'insufficient',
    'failed',
  ])
  const details = result.cases[0]!.assertions
  expect(details).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        stepIndex: 2,
        kind: 'resolution',
        actual: { operation: 'investigation:search', status: 'rejected', code: 'INSUFFICIENT_ENERGY' },
      }),
      ...['knows', 'doesNotKnow', 'contextContains', 'contextExcludes'].map(kind =>
        expect.objectContaining({ kind, actual: kind === 'knows' || kind === 'contextContains', ok: true }),
      ),
    ]),
  )
  expect(result.cases[2]?.assertions[0]).toMatchObject({ kind: 'status', actual: 1, ok: false })
  expect(result.cases[3]?.assertions[0]?.missing).toBe('no-request')
  expect(result.cases[4]?.unusedNpcPlans).toEqual({ 'character:aru': 1 })
  expect(result.cases[6]).toMatchObject({ blockedAt: 0, executedSteps: 1 })
  expect(JSON.stringify(result)).not.toMatch(/只有计划中存在|modelInputs|perceived|resolutions|transcript/)
}, 90000)

it('preserves diagnostic locations only when present and cleans builds on failure and mid-run cancellation', async () => {
  add('one', scenario())
  add('two', empty)
  const dirs = () => readdirSync(tmpdir()).filter(n => n.startsWith('perspectra-editor-tests-'))
  const before = dirs()
  const controller = new AbortController()
  const perform = LensSimulation.prototype.step
  const spy = vi.spyOn(LensSimulation.prototype, 'step').mockImplementation(async function (
    this: LensSimulation,
    input,
  ) {
    const result = await perform.call(this, input)
    controller.abort()
    return result
  })
  const cancelled = await runTests(source, undefined, controller.signal)
  expect(spy).toHaveBeenCalledTimes(1)
  expect(cancelled.summary.cancelled).toBe(2)
  expect(dirs()).toEqual(before)
  const path = join(source, 'worldpack.source.json')
  writeFileSync(path, JSON.stringify({ ...read(path), extraInvalid: true }))
  const result = await runTests(source)
  expect(result.summary['not-run']).toBe(2)
  expect(result.diagnostics[0]).toMatchObject({ code: 'PACK_UNKNOWN_FIELD', file: 'worldpack.source.json' })
  writeFileSync(path, '{')
  expect((await runTests(source)).diagnostics[0]).not.toHaveProperty('file')
  expect(dirs()).toEqual(before)
}, 45000)

it('opens a real scripted stage with a moved scene and responds with the configured plan', async () => {
  const pack = packFixture('porch-note')
  await expect(previewInteractions(pack, { npcPlans: { 'character:companion': [{ kind: 'say' }] } })).rejects.toThrow(
    /npcPlans/,
  )
  const stage = await previewInteractions(pack, {
    scenes: { 'character:player': 'scene:library', 'character:companion': 'scene:library' },
    npcPlans: { 'character:companion': [{ kind: 'say', text: '借书证在这里' }] },
  })
  try {
    const url = new URL(stage.url)
    const headers = { 'x-playtest-token': url.hash.slice(7), 'content-type': 'application/json' }
    const init = await fetch(url.origin + '/frontend-api/v1/init', { headers })
    expect(JSON.stringify((await init.json()).view)).toContain('location:library')
    const response = await fetch(url.origin + '/api/submit', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: '阿林，你好' }),
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('借书证在这里')
  } finally {
    await stage.close()
  }
}, 45000)
