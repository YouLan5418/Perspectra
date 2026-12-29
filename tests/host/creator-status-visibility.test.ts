import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { packFixture } from '../support/pack-fixture.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { LensSimulation, matchAction } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { encounterTables } from '../../apps/host/src/editor/encounter-tables.ts'
import { assertStep } from '../../apps/host/src/editor/trial-controls.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-visibility-'))
  root = join(temp, 'pack')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
const flag = { key: 'lit', label: '阅览室亮灯', type: 'boolean', initial: true }
const library = 'location:library'
const scoped = { ...flag, locations: [library], bar: true }
const secret = { ...flag, key: 'alert', label: '警报', alwaysKnown: false, playerTruth: true }
const script = (source: string) => join(source, 'scripts/status.js')
const author = (row: object, base: object | null = null) =>
  editorCommand(root, { operation: 'rule-save', kind: 'variable', row, base })

it('round trips scoped and pinned values, keeping player truth separate from the known projection', async () => {
  const original = readFileSync(script(root), 'utf8')
  await author(scoped)
  await author(secret)
  expect(readProject(root).rules.variables).toMatchObject([scoped, secret])
  expect(encounterTables(root).catalog.variables).toEqual([])
  expect(await editorCommand(root, { operation: 'event-references', kind: 'location', id: library })).toContainEqual(
    expect.objectContaining({ section: 'rules', id: flag.key, field: 'variable' }),
  )
  const first = (await exportProject(root, join(temp, 'out'))).directory
  expect(readFileSync(script(first), 'utf8').startsWith(original)).toBe(true)
  expect(readProject(first).rules.variables).toMatchObject([scoped, secret])
  saveRule(first, { kind: 'variable', base: scoped, row: { ...scoped, label: '图书馆照明' } })
  const second = (await exportProject(first, join(temp, 'again'))).directory
  await compileWorldPackSource(second, [])
  expect(readProject(second).rules.variables).toMatchObject([{ ...scoped, label: '图书馆照明' }, secret])
  const sim = await LensSimulation.open(second)
  try {
    const initial = await sim.state()
    expect(initial.statusBar?.map(s => s.key) ?? []).toEqual([])
    expect(initial.statusTruth).toEqual([expect.objectContaining({ key: secret.key, value: true })])
    const move = matchAction({ move: library }, initial.availableActions ?? [])
    assertStep(await sim.step({ kind: 'action', action: move }))
    expect((await sim.state()).statusBar).toEqual([
      expect.objectContaining({ key: flag.key, label: '图书馆照明', pinned: true, value: true }),
    ])
  } finally {
    await sim.close()
  }
}, 60000)

it('rejects malformed visibility fields and dangling location IDs before editing the draft', async () => {
  await author(scoped)
  for (const fields of [
    { locations: ['location:absent'] },
    { locations: [] },
    { locations: [library, library] },
    { bar: 1 },
    { playerTruth: 'false' },
  ])
    await expect(author({ ...scoped, ...fields }, scoped)).rejects.toThrow()
  expect(readProject(root).rules.variables).toMatchObject([scoped])
})

it('exercises the engine auto-start truth path separately from the location-restricted known projection', async () => {
  const source =
    readFileSync(script(root), 'utf8') +
    `
statusScript.definition.statuses.push({key:'lit',label:'阅览室亮灯',type:'boolean',owner:'public',alwaysKnown:true,locations:['location:library']})
const previous=statusScript.initialize
statusScript.initialize=function(...args){const s=previous.apply(this,args);s.public.lit=true;return s}
`
  writeFileSync(script(root), source)
  const flow = newFlow('lamp')
  flow.autoStart = { condition: { kind: 'world', ref: flag.key, value: true } }
  saveGraph(root, null, flow)
  const first = (await exportProject(root, join(temp, 'out'))).directory
  const sim = await LensSimulation.open(first)
  try {
    expect((await sim.state()).statusBar?.map(s => s.key) ?? []).not.toContain(flag.key)
    assertStep(await sim.step({ kind: 'wait' }))
    expect(
      sim
        .events()
        .filter(e => e.eventType === 'activity.updated')
        .map(e => e.data),
    ).toContainEqual(expect.objectContaining({ activityKey: 'lamp', operation: 'start' }))
  } finally {
    await sim.close()
  }
}, 60000)

it('protects author edits and keeps the original signature for unscoped variables', async () => {
  await author(flag)
  const first = (await exportProject(root, join(temp, 'plain'))).directory
  const text = readFileSync(script(first), 'utf8')
  expect(text).toContain("owner:'public',alwaysKnown:v.alwaysKnown!==false,\n  ...(v.options")
  expect(readProject(first).rules.variables[0]).toMatchObject({ ...flag, editable: true })
  const edited = text + '// 编辑器不得改写这段脚本\n'
  writeFileSync(script(first), edited)
  expect(readProject(first).rules.variables[0]?.editable).toBe(false)
  expect(() => saveRule(first, { kind: 'variable', base: flag, row: scoped })).toThrow('源脚本')
  const second = (await exportProject(first, join(temp, 'manual'))).directory
  expect(readFileSync(script(second), 'utf8')).toBe(edited)
}, 60000)

it('keeps subscription writes discoverable after export and rejects a mismatched event asset', async () => {
  await author(flag)
  const grant = {
    plugin: 'pack-scripts',
    type: 'desk.light@1',
    mode: 'durable',
    effect: { key: flag.key, value: true },
  }
  await editorCommand(root, { operation: 'rule-save', kind: 'grants', base: [], row: [grant] })
  const first = (await exportProject(root, join(temp, 'book'))).directory
  for (const source of [root, first]) {
    expect(await editorCommand(source, { operation: 'rule-references', kind: 'world', id: flag.key })).toContainEqual(
      expect.objectContaining({
        section: 'grant',
        field: 'grants/0',
        choice: grant.plugin + '/' + grant.type,
        label: expect.stringContaining(grant.plugin),
      }),
    )
    const report = await editorCommand(source, { operation: 'state-references', kind: 'world', id: flag.key })
    expect(report).toMatchObject({
      references: expect.arrayContaining([
        expect.objectContaining({
          section: 'grant',
          access: 'propose',
          path: 'grants/0/effect/key',
          choice: grant.plugin + '/' + grant.type,
          source: source === root ? 'creator-rules.json' : 'world-events.json',
          label: expect.stringContaining(grant.plugin),
        }),
      ]),
    })
  }
  const file = join(first, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.plugins['official-world-events'].config = 'other.json'
  manifest.assetFiles.push('other.json')
  writeFileSync(join(first, 'other.json'), JSON.stringify({ rules: [] }))
  writeFileSync(file, JSON.stringify(manifest))
  await expect(
    editorCommand(first, { operation: 'rule-save', kind: 'grants', base: [grant], row: [] }),
  ).rejects.toThrow('world-events.json')
}, 60000)

it('preserves explicitly set visibility flags, including false projections, during an unrelated edit', async () => {
  const file = join(root, 'creator-rules.json')
  const original = { ...scoped, alwaysKnown: true, bar: false, playerTruth: false }
  writeFileSync(file, JSON.stringify({ variables: [original], events: [], pacing: [] }))
  await author(secret)
  expect(JSON.parse(readFileSync(file, 'utf8')).variables).toEqual([original, secret])
  const first = (await exportProject(root, join(temp, 'explicit'))).directory
  expect(readProject(first).rules.variables).toMatchObject([original, secret])
})

it('keeps an unknown draft field during unrelated saves and names it before a lossy edit or export', async () => {
  const file = join(root, 'creator-rules.json')
  const original = { ...scoped, visibilityRule: { when: 'lights-out' } }
  writeFileSync(file, JSON.stringify({ variables: [original], events: [], pacing: [] }))
  expect(readProject(root).rules.variables[0]).toMatchObject(scoped)
  await author(secret)
  const saved = readFileSync(file, 'utf8')
  expect(JSON.parse(saved).variables).toEqual([original, secret])
  await expect(author({ ...scoped, label: '灯' }, scoped)).rejects.toThrow(/lit.*visibilityRule/)
  await expect(exportProject(root, join(temp, 'unknown'))).rejects.toThrow(/lit.*visibilityRule/)
  expect(readFileSync(file, 'utf8')).toBe(saved)
})

it('leaves generated status rows with unknown fields in the source script', async () => {
  await author(scoped)
  const { directory } = await exportProject(root, join(temp, 'owner'))
  const source = readFileSync(script(directory), 'utf8').replace('"bar":true', '"bar":true,"extraProjection":true')
  expect(source).toContain('extraProjection')
  writeFileSync(script(directory), source)
  expect(readProject(directory).rules.variables[0]).toMatchObject({ key: flag.key, editable: false })
  saveRule(directory, { kind: 'variable', base: null, row: secret })
  const out = await exportProject(directory, join(temp, 'kept'))
  expect(readFileSync(script(out.directory), 'utf8').startsWith(source)).toBe(true)
})
