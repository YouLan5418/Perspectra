import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { listAuthoringDefinitions } from '../../apps/host/src/authoring-catalog.ts'
import { declarationSignature } from '../../apps/host/src/authoring-registry.ts'
import { capabilityManual, compareCapabilities, coverage } from '../../apps/host/src/authoring-report.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { packFixture } from '../support/pack-fixture.ts'
// @ts-expect-error the Unity example uses a plain ESM factory
import { makeUnityObservatoryPack } from '../../examples/unity-activity-lab/pack.mjs'

it('checks every shipped declaration against the source inventories and reports specific omissions', () => {
  const book = listAuthoringDefinitions()
  expect(book.coverage).toMatchObject({
    total: book.entries.length,
    expected: book.entries.length,
    matched: book.entries.length,
    missing: [],
    issues: [],
  })
  expect(book.coverage.counts).toMatchObject({ nativeEffect: 7, control: 2, panel: 2, cognition: 7, lifecycle: 3 })
  expect(book.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'renderer/official-cards.table',
        source: expect.objectContaining({ id: 'official-cards' }),
      }),
      expect.objectContaining({ id: 'renderer/official-rpg.battle' }),
      expect.objectContaining({ id: 'nativeEffect/component' }),
      expect.objectContaining({ id: 'nativeEffect/object' }),
      expect.objectContaining({ id: 'context/official-context-memory' }),
    ]),
  )
  const missing = ['component/history', 'plugin/official-dice', 'tool/express']
  const incomplete = book.entries.filter(row => !missing.includes(row.id))
  const report = coverage([...incomplete, incomplete[0]!])
  expect(report.missing).toEqual(missing)
  expect(report.issues).toEqual(
    expect.arrayContaining([expect.stringContaining('重复登记'), expect.stringContaining('缺少依赖 official-dice')]),
  )
  expect(report.matched).toBe(book.entries.length - missing.length)
})

it('generates one escaped Markdown row per declaration with no private defaults or raw schemas', () => {
  const book = listAuthoringDefinitions()
  const manual = capabilityManual(book)
  expect(manual).toContain('tool/express')
  expect(manual.split('\n').filter(line => line.startsWith('| ') && line.includes(' @'))).toHaveLength(
    book.entries.length,
  )
  const custom = { ...book.entries[0]!, title: '甲|乙\n# <img> [link](example)' }
  const safe = capabilityManual({ entries: [custom], packId: '\\<test>' })
  expect(safe).toContain('甲&#124;乙')
  expect(safe).not.toMatch(/<test>|<img>|\[link\]|\n# /u)
  expect(manual).not.toMatch(/minimumBid":|configSchema|argumentSchema/u)
})

it('distinguishes a metadata change from losing an operation, field, stage or compatible data version', async () => {
  const book = await projectCapabilities(packFixture('hill-ruins'))
  const same = JSON.parse(JSON.stringify(book))
  expect(compareCapabilities(book, same)).toEqual({ status: 'compatible', added: [], breaking: [], review: [] })
  const node = book.entries.find(row => row.kind === 'node')!
  const activity = book.entries.find(row => row.kind === 'activity')!
  const state = book.entries.find(row => row.kind === 'state')!
  const before = structuredClone(book)
  before.entries.find(row => row.id === node.id)!.version = 'earlier'
  expect(compareCapabilities(book, before)).toMatchObject({ status: 'review', review: [{ id: node.id }] })
  before.entries.find(row => row.id === node.id)!.fields = ['removed-field']
  before.entries.find(row => row.id === activity.id)!.phases = ['removed-stage']
  before.entries.find(row => row.id === state.id)!.valueType = 'different-type'
  before.dataVersions[0]!.supported.push(1234567)
  const current = { ...book, entries: book.entries.filter(row => row.kind !== 'operation') }
  const changed = compareCapabilities(current, before)
  expect(changed.status).toBe('incompatible')
  expect(changed.breaking.map(d => d.id)).toEqual(
    expect.arrayContaining([
      node.id,
      activity.id,
      state.id,
      before.dataVersions[0]!.id,
      expect.stringMatching(/^operation\//u),
    ]),
  )
  expect(() => compareCapabilities(book, { ...book, entries: [state] })).toThrow('完整能力目录')
  expect(() => compareCapabilities(book, { ...book, packId: 'other' })).toThrow('完整能力目录')
  expect(() => compareCapabilities(book, { ...book, entries: book.entries.map(() => node) })).toThrow('完整能力目录')
  expect(() =>
    compareCapabilities(book, { ...book, entries: book.entries.map(row => ({ ...row, id: 'unexpected' })) }),
  ).toThrow('完整能力目录')
  expect(() => compareCapabilities(book, { ...book, dataVersions: undefined })).toThrow('完整能力目录')
  expect(() => compareCapabilities(book, { ...book, dataVersions: [{ id: 'a', version: 2, supported: [1] }] })).toThrow(
    '完整能力目录',
  )
  expect(declarationSignature({ b: { c: 2, d: 1 }, a: 1 })).toBe(declarationSignature({ a: 1, b: { d: 1, c: 2 } }))
})

it('requires a full baseline, reviews new constraints and rejects a new mandatory service', async () => {
  const engine = listAuthoringDefinitions()
  expect(() => compareCapabilities(engine, { scope: engine.scope, entries: engine.entries.slice(0, 1) })).toThrow(
    '完整能力目录',
  )
  const legacy = {
    command: 'catalog.definitions',
    scope: engine.scope,
    authority: 'none',
    entries: engine.entries.filter(d => d.kind === 'plugin' || d.kind === 'feature'),
  }
  expect(compareCapabilities(engine, legacy)).toMatchObject({ status: 'review', breaking: [] })
  const previous = structuredClone(engine)
  const plugin = previous.entries.find(entry => entry.signature)!
  delete plugin.signature
  expect(compareCapabilities(engine, previous)).toMatchObject({ status: 'review', review: [{ id: plugin.id }] })
  const book = await projectCapabilities(packFixture('hill-ruins'))
  const service = book.entries.find(row => row.kind === 'service')!
  expect(service.required).toBe(true)
  const old = structuredClone(book)
  old.entries = old.entries.filter(row => row.id !== service.id)
  old.coverage.total = old.entries.length
  expect(compareCapabilities(book, old)).toMatchObject({ status: 'incompatible', breaking: [{ id: service.id }] })
})

it('retains installed requirements and bindings without a live Unity provider or credentials', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'registry-unity-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'pack')
  makeUnityObservatoryPack(pack, true, packFixture('observatory'))
  const book = structuredClone(await projectCapabilities(pack))
  expect(book.coverage).toMatchObject({ issues: [], missing: [], matched: book.entries.length })
  const requirement = book.entries.find(row => row.kind === 'external')!
  expect(requirement).toMatchObject({ key: 'unity-observatory', required: true })
  expect(book.entries.some(row => row.kind === 'operation' && row.binding === requirement.key)).toBe(true)
  expect(JSON.stringify(book)).not.toMatch(/asyncReceipts|activityId":|apiKey/u)
  const old = structuredClone(book)
  old.entries.find(row => row.kind === 'external')!.version = 'prior'
  expect(compareCapabilities(book, old)).toMatchObject({ status: 'incompatible', breaking: [{ id: requirement.id }] })
})

function cli(...args: string[]) {
  return spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'apps/host/src/cli/worldpack.ts', ...args],
    { encoding: 'utf8' },
  )
}

it('compares saved CLI snapshots including a UTF-8 BOM, reserving exit code 2 for incompatible reports', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-reports-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const pack = packFixture('porch-note')
  const path = join(dir, '上次.json')
  const book = structuredClone(await projectCapabilities(pack))
  const prior = book.entries.find(row => row.kind === 'activity')!
  prior.phases = ['obsolete']
  writeFileSync(path, '\uFEFF' + JSON.stringify(book))
  const result = cli('editor', 'capability-check', pack, path)
  expect(result.status, result.stderr).toBe(2)
  expect(JSON.parse(result.stdout)).toMatchObject({ status: 'incompatible', breaking: [{ id: prior.id }] })
  expect(cli('catalog', 'check', path).status).toBe(1)
  writeFileSync(path, JSON.stringify(listAuthoringDefinitions()))
  const bundled = cli('catalog', 'check', path)
  expect(bundled.status, bundled.stderr).toBe(0)
  expect(JSON.parse(bundled.stdout)).toMatchObject({ status: 'compatible' })
  await expect(runEditorCli(['capability-report', pack])).resolves.toMatchObject({
    issues: [],
    missing: [],
    matched: book.entries.length,
  })
  await expect(runEditorCli(['capability-docs', pack])).resolves.toMatchObject({
    markdown: expect.stringContaining('activity/read-note'),
  })
  await expect(runEditorCli(['capability-report', pack, 'extra'])).rejects.toThrow()
  await expect(runEditorCli(['capability-check', pack])).rejects.toThrow()
})
