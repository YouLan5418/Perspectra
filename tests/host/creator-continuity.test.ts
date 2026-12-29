import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { scanEffectivePackFlow } from '../../apps/host/src/editor/pack-flow.ts'
import { readProject } from '../../apps/host/src/editor/project.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { runAcceptance } from '../../apps/host/src/simulation/acceptance.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { writeFixture } from '../fixtures/world-source.ts'

// Keep the published bytes from 0cc7a0df. Generating our inputs with the writer under test
// would hide changes that prevent an older project from opening or retaining its layout.
const fixtures = join(import.meta.dirname, '../fixtures/creator-continuity')
// JSON lines preserve trailing spaces in generated scripts and mixed CRLF/LF in the
// published theme even under a checkout that normalizes ordinary text files.
const verbatim: Record<string, string[]> = JSON.parse(readFileSync(join(fixtures, 'verbatim-lines.json'), 'utf8'))
const cases = {
  stars: { graph: 'stars', variable: '', nodes: [] },
  lamp: { graph: 'light', variable: 'signal', nodes: ['light.tell.0', 'light.tell.reveals'] },
  clock: { graph: 'sundown', variable: 'bell', nodes: ['sundown.pass.0', 'sundown.pass.1'] },
  porch: { graph: 'window', variable: 'lantern', nodes: ['window.autoStart'] },
}
type Sample = keyof typeof cases
let temp: string
const path = (name: Sample, kind: 'source' | 'published') => join(temp, kind, name)
function copy(dir: string, name: string) {
  const files = join(fixtures, name)
  if (existsSync(files)) cpSync(files, dir, { recursive: true })
  for (const [path, lines] of Object.entries(verbatim)) {
    if (!path.startsWith(name + '/')) continue
    const file = join(dir, path.slice(name.length + 1))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines.join('\n'))
  }
}

async function install(name: Sample, kind: 'source' | 'published') {
  const dir = path(name, kind)
  if (name === 'stars') {
    await createWorld(dir, { title: '雪岭观星', player: '洛宁', companion: '迟青', location: '大雪坪' })
  } else {
    const template = name === 'porch' ? 'porch-note' : 'prototype-g1'
    writeFixture(dir, template)
    copy(dir, template)
    if (name === 'porch' && kind === 'published')
      for (const file of [
        'opener.scenario.json',
        'empty.scenario.json',
        'acceptance.json',
        'creator-layouts/read-note.json',
      ])
        rmSync(join(dir, file))
  }
  copy(dir, kind + '/' + name)
}
beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'creator-continuity-'))
  mkdirSync(join(temp, 'published'))
  mkdirSync(join(temp, 'source'))
  for (const name of Object.keys(cases) as Sample[]) {
    await install(name, 'published')
    if (name !== 'clock') await install(name, 'source')
  }
})
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const hash = async (root: string) => (await compileWorldPackSource(root, [])).packHash
async function reexport(name: Sample, kind: 'source' | 'published') {
  return (await exportProject(path(name, kind))).directory
}

for (const name of Object.keys(cases) as Sample[]) {
  const { graph, variable, nodes } = cases[name]
  describe(name, () => {
    it('recoverGraph', () => {
      expect(readProject(path(name, 'published')).graphs.map(g => g.key)).toContain(graph)
    })
    if (variable)
      it('editVariable', () => {
        expect(readProject(path(name, 'published')).rules.variables).toContainEqual(
          expect.objectContaining({ key: variable, editable: true }),
        )
      })
    if (nodes.length)
      it('flow', async () => {
        const flow = await scanEffectivePackFlow(path(name, 'published'))
        expect(flow.nodes.map(n => n.id)).toEqual(expect.arrayContaining(nodes))
      })
    it('sameCompiledHash', async () => {
      expect(await hash(await reexport(name, 'published'))).toBe(await hash(path(name, 'published')))
    })
    if (name === 'stars')
      it('layout', async () => {
        const file = 'creator-layouts/stars.json'
        expect(readFileSync(join(await reexport(name, 'published'), file))).toEqual(
          readFileSync(join(path(name, 'published'), file)),
        )
      })
    if (name === 'stars' || name === 'lamp') {
      it('openDraft', () => {
        expect(readProject(path(name, 'source')).graphs.map(g => g.key)).toContain(graph)
      })
      it('exportDraft', async () => {
        expect(await hash(await reexport(name, 'source'))).toBe(await hash(path(name, 'published')))
      })
    }
  })
}

async function visibility(dir: string) {
  const sim = await LensSimulation.open(dir)
  try {
    const state = await sim.state()
    return { bar: state.statusBar?.map(s => s.key) ?? [], truth: state.statusTruth?.map(s => s.key) ?? [] }
  } finally {
    await sim.close()
  }
}
async function verifyTiming(dir: string) {
  const { report } = await runAcceptance(dir, join(fixtures, 'suite/manifest.json'), [])
  expect(report.summary).toMatchObject({ planned: 3, executed: 3, passed: 3, failed: 0 })
  expect(report.deliveryPassed).toBe(true)
}
describe('porch', () => {
  it('control', async () => verifyTiming(path('porch', 'published')), 60000)
  it('initialVisibility', async () => {
    const original = await visibility(path('porch', 'published'))
    expect(original).toEqual({ bar: [], truth: ['lantern'] })
    expect(await visibility(await reexport('porch', 'source'))).toEqual(original)
  })
  it('accept', async () => verifyTiming(await reexport('porch', 'source')), 60000)
  it('unrelatedSave', async () => {
    const dir = join(temp, 'edit')
    cpSync(path('porch', 'source'), dir, { recursive: true })
    const read = () => JSON.parse(readFileSync(join(dir, 'creator-rules.json'), 'utf8'))
    const before = read()
    const row = { key: 'new-flag', type: 'boolean', label: '新开关', initial: false }
    await editorCommand(dir, { operation: 'rule-save', kind: 'variable', base: null, row })
    const after = read()
    expect(after.variables).toEqual([...before.variables, row])
    expect(after.tempo).toEqual(before.tempo)
    const first = (await exportProject(dir)).directory
    const reopened = (await exportProject(first)).directory
    expect(await hash(reopened)).toEqual(await hash(first))
    expect(readProject(reopened).rules.variables).toMatchObject([...before.variables, row])
    expect(await editorCommand(reopened, { operation: 'pacing' })).toMatchObject({ config: before.tempo.config })
    const sim = await LensSimulation.open(reopened)
    try {
      const start = await sim.state()
      expect(start.statusBar?.map(s => s.key)).toEqual(['new-flag'])
      expect(start.statusBar?.filter(s => s.pinned)).toEqual([])
      expect(start.statusTruth?.map(s => s.key)).toEqual(['lantern'])
      for (const round of [1, 2, 3]) {
        const step = await sim.step({ kind: 'wait' })
        expect(step.error).toBeUndefined()
        expect(step.autoStart).toContainEqual(expect.objectContaining({ activityKey: 'window', started: round === 3 }))
        if (round === 2) expect(step.pacing).toMatchObject({ reason: { why: 'recovering' } })
      }
    } finally {
      await sim.close()
    }
    await verifyTiming(reopened)
  }, 60000)
})
