import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { activityScript, generatedActivity, parseGraph } from '../../apps/host/src/editor/activity-graph.ts'
import { activityReferences } from '../../apps/host/src/editor/activity-references.ts'
import { exportProject, playActivity } from '../../apps/host/src/editor/export.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { preflightSave } from '../../apps/host/src/save-preflight.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { applyScenario, type LensScenarioStep } from '../../apps/host/src/simulation/scenario.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { scenarioFromTrial } from '../../apps/launcher/src/creator/scenario-model.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-handoff-'))
  root = join(temp, 'source')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }))

function source(key = 'b') {
  const a = newFlow('a')
  Object.assign(a.nodes[1]!, { nextActivity: key })
  return a
}
const start = { activity: 'a', operation: 'start', expect: { started: 'a' } }
const finish = { activity: 'a', operation: 'continue', expect: { started: 'b' } }
const wait = { wait: true, expect: { notStarted: 'b' } } as const
async function run(sim: LensSimulation, steps: readonly LensScenarioStep[]) {
  const report = await applyScenario(sim, { title: '活动接力', steps })
  expect(report.passed, JSON.stringify(report.steps.map(s => [s.error, s.fault, s.expectations, s.autoStart]))).toBe(
    true,
  )
  expect(report.steps).toHaveLength(steps.length)
}
it('keeps a published handoff save compatible when its generated status script uses CRLF', async () => {
  saveGraph(root, null, { ...newFlow('b'), handoffOnly: true })
  saveGraph(root, null, source())
  const { directory: packPath } = await exportProject(root, join(temp, 'published'))
  const script = (dir: string) => join(dir, 'scripts/status.js')
  const windows = readFileSync(script(packPath), 'utf8').replace(/\r?\n/g, '\r\n')
  writeFileSync(script(packPath), windows)
  const dataDirectory = join(temp, 'save')
  const stub = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  try {
    const host = await WorldHostRuntime.create({ packPath, dataDirectory, models: fakeModels(stub.endpoint) })
    await host.close()
  } finally {
    await stub.close()
  }
  const saved = await preflightSave(packPath, dataDirectory)
  expect(saved.kind).toBe('resume')
  const again = await exportProject(packPath, join(temp, 'again'))
  expect(await preflightSave(again.directory, dataDirectory)).toEqual(saved)
  expect(readFileSync(script(again.directory), 'utf8')).toBe(windows)
}, 60000)

it('receives a fresh instance once, including immediate escape and suspended abandonment', async () => {
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'activity-handoff', label: '作者变量', type: 'number', initial: 7 },
  })
  const b = saveGraph(root, null, { ...newFlow('b'), handoffOnly: true })
  const a = saveGraph(root, null, source())
  const { directory } = await exportProject(root, join(temp, 'out'))
  await validateInstalledPack(directory, [])
  const project = readProject(directory)
  expect(project.graphs).toEqual(expect.arrayContaining([a, b]))
  expect(project.rules.variables.map(v => v.key)).toEqual(['activity-handoff'])
  const again = await exportProject(directory, join(temp, 'again'))
  for (const file of ['scripts/status.js', 'scripts/activities/a.js', 'scripts/activities/b.js']) {
    const text = readFileSync(join(directory, file), 'utf8')
    expect(text).toBe(readFileSync(join(again.directory, file), 'utf8'))
    expect(text).toContain('activity-handoff-2')
    if (file.includes('activities')) {
      expect(generatedActivity(text)).toBeDefined()
      expect(text).not.toContain('"layout"')
      expect(generatedActivity(text.replace('activity-handoff-2', 'changed'))).toBeUndefined()
    }
  }
  const sim = await LensSimulation.open(directory)
  try {
    expect((await sim.state()).activities?.find(a => a.activityKey === 'b')?.manualStart).toBe(false)
    await run(sim, [
      start,
      finish,
      { activity: 'b', operation: 'continue', expect: { notStarted: 'b' } },
      wait,
      { say: '还在吗？', expect: { notStarted: 'b' } },
      start,
      finish,
    ])
    await sim.previewRuntime.escape()
    await run(sim, [
      wait,
      start,
      finish,
      { activity: 'b', operation: 'suspend' },
      { activity: 'b', operation: 'abandon', expect: { notStarted: 'b' } },
      wait,
      start,
      finish,
    ])
    const starts = sim
      .events()
      .filter(e => e.eventType === 'activity.updated')
      .map(e => e.data as WorldJsonObject)
      .filter(data => data.activityKey === 'b' && data.operation === 'start')
    expect(starts).toHaveLength(4)
    for (const data of starts) expect(data.source).toMatchObject({ kind: 'cycle' })
    expect((await sim.statusTruth()).public).toMatchObject({ 'activity-handoff': 7 })
  } finally {
    await sim.close()
  }
  const trial = await playActivity(root, 'a', {}, ['continue'])
  expect(trial.steps[0]?.nextActivity).toBe('b')
  expect(scenarioFromTrial(trial, {}, []).steps.at(-1)?.expect?.started).toBe('b')
}, 60000)
it('uses actual public truth, location and own inventory, including a pickup that starts the trial', async () => {
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'ready', label: '准备好', type: 'boolean', initial: false },
  })
  const g = newFlow('b')
  g.autoStart = {
    condition: {
      kind: 'all',
      conditions: [
        { kind: 'world', ref: 'ready', value: true },
        { kind: 'location', ref: 'location:start' },
        { kind: 'held', ref: 'entity:opener' },
      ],
    },
  }
  const saved = saveGraph(root, null, g)
  const { directory } = await exportProject(root, join(temp, 'out'))
  expect(readProject(directory).graphs).toContainEqual(saved)
  await expect(playActivity(root, 'b')).rejects.toThrow('自动开始条件尚未满足')
  const sim = await LensSimulation.open(directory, { status: { public: { ready: true } } })
  try {
    const denied = await sim.step({
      kind: 'activity',
      request: { activityKey: 'b', operation: 'start', activityId: null, revision: 0, parameters: {} },
    })
    expect(denied.error).toContain('开始条件尚未满足')
    await run(sim, [
      wait,
      { interact: 'status:take', target: 'entity:opener', expect: { started: 'b' } },
      { activity: 'b', operation: 'continue', expect: { notStarted: 'b' } },
      wait,
    ])
  } finally {
    await sim.close()
  }
  const take = ['entity:opener'],
    world = { ready: true }
  const trial = await playActivity(root, 'b', {}, ['continue'], undefined, { take, world })
  expect(trial.startedOnTake).toBe(true)
  const replay = await LensSimulation.open(directory, { status: { public: world } })
  try {
    await run(replay, scenarioFromTrial(trial, world, take).steps)
  } finally {
    await replay.close()
  }
}, 60000)
it('validates references and preserves the previous generated signatures', async () => {
  expect(() => parseGraph(source('a'))).toThrow('自身')
  expect(() => parseGraph(source('bad.key'))).toThrow('标识')
  expect(() =>
    parseGraph({
      ...newFlow('a'),
      autoStart: {
        condition: { kind: 'any', conditions: [{ kind: 'alone' }, { kind: 'local', ref: 'x', value: true }] },
      },
    }),
  ).toThrow('局部')
  expect(() => parseGraph({ ...newFlow('a'), autoStart: { condition: { kind: 'always' }, once: 1 } })).toThrow('布尔')
  for (const key of ['missing', 'read-note']) expect(() => saveGraph(root, null, source(key))).toThrow('接力目标')
  const project = readProject(root)
  expect(activityReferences(project, [source()])).toContainEqual(
    expect.objectContaining({ kind: 'activity', id: 'b', valid: false }),
  )
  const old = newFlow('old')
  expect(activityScript(old)).toContain('// sha256 6a8ef81f256bdffdd3ffa87b6363dc7a9ac2364a01afd51d8f0447a227a4b4fb')
  saveGraph(root, null, old)
  const { directory } = await exportProject(root, join(temp, 'out'))
  for (const file of ['scripts/status.js', 'scripts/activities/read-note.js'])
    expect(readFileSync(join(directory, file), 'utf8')).toBe(readFileSync(join(root, file), 'utf8'))
}, 30000)
it('keeps independent nominations separate, and drops generated bindings after unlinking', async () => {
  const b = saveGraph(root, null, { ...newFlow('b'), autoStart: { condition: { kind: 'always' }, once: true } })
  const a = saveGraph(root, null, source())
  const { directory } = await exportProject(root, join(temp, 'out'))
  const sim = await LensSimulation.open(directory)
  try {
    await run(sim, [
      { wait: true, expect: { started: 'b' } },
      { activity: 'b', operation: 'continue' },
      wait,
      start,
      finish,
      { activity: 'b', operation: 'continue' },
      wait,
    ])
  } finally {
    await sim.close()
  }
  saveGraph(directory, a, newFlow('a'))
  const clean = await exportProject(directory, join(temp, 'clean'))
  expect(readProject(clean.directory).graphs).toContainEqual(b)
  for (const file of ['scripts/status.js', 'scripts/activities/a.js', 'scripts/activities/b.js'])
    expect(readFileSync(join(clean.directory, file), 'utf8')).not.toContain('activity-handoff')
  saveGraph(root, b, newFlow('b'))
  expect((await playActivity(root, 'b', {}, ['continue'])).phase).toBe('ended')
}, 60000)

it('preserves the receiving hook and slot when a sender is now author-owned', async () => {
  saveGraph(root, null, { ...newFlow('b'), handoffOnly: true })
  saveGraph(root, null, source())
  const { directory } = await exportProject(root, join(temp, 'out'))
  const sender = join(directory, 'scripts/activities/a.js')
  writeFileSync(sender, readFileSync(sender, 'utf8') + '// 作者补充说明，保留手写版本\n')
  expect(readProject(directory).scripts).toContain('a')
  const originals = ['scripts/activities/a.js', 'scripts/activities/b.js', 'scripts/status.js'].map(
    file => [file, readFileSync(join(directory, file))] as const,
  )
  for (const pass of ['plain', 'edited']) {
    if (pass === 'edited')
      saveRule(directory, {
        kind: 'variable',
        base: null,
        row: { key: 'new-lantern', label: '新灯', type: 'boolean', initial: false },
      })
    const out = await exportProject(directory, join(temp, pass))
    const sim = await LensSimulation.open(out.directory)
    try {
      await run(sim, [start, finish])
    } finally {
      await sim.close()
    }
    for (const [file, bytes] of originals) {
      expect(readFileSync(join(directory, file))).toEqual(bytes)
      if (pass === 'plain' || file !== 'scripts/status.js')
        expect(readFileSync(join(out.directory, file))).toEqual(bytes)
    }
    expect(readProject(out.directory).scripts).toContain('a')
  }
}, 60000)
