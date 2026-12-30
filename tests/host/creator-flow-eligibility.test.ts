import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { writeFixture } from '../fixtures/world-source.ts'
import {
  activityScript,
  generatedActivity,
  parseGraph,
  type EditorGraphV2,
} from '../../apps/host/src/editor/activity-graph.ts'
import {
  activityReferences,
  audiences,
  conditionChoices,
  nodeDefinitions,
} from '../../apps/host/src/editor/activity-references.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { applyScenario, type LensScenarioStep } from '../../apps/host/src/simulation/scenario.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'

const key = 'watch',
  front = 'location:front-room',
  back = 'location:back-room'
const player = 'character:player',
  witness = 'character:friend',
  away = 'character:companion'
const notice = '你认出了蓝蜡封。',
  sceneNotice = '墙上的旧钟响了一声。'
let dir: string, root: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flow-eligibility-'))
  root = join(dir, 'world')
  writeFixture(root, 'character-autonomy')
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
const entrance = { kind: 'location', ref: back } as const
function flow(): EditorGraphV2 {
  return {
    ...newFlow(key),
    canStart: entrance,
    autoStart: { condition: { kind: 'present', ref: witness }, once: true, notice, sceneNotice },
  }
}
async function run(sim: LensSimulation, steps: LensScenarioStep[]) {
  const report = await applyScenario(sim, { title: '旧钟', steps })
  expect(
    report.passed,
    JSON.stringify(report.steps.map(({ error, expectations, autoStart }) => ({ error, expectations, autoStart }))),
  ).toBe(true)
  expect(report.steps).toHaveLength(steps.length)
}
const end = { activity: key, operation: 'continue', expect: { notStarted: key } }
async function open(graph: EditorGraphV2) {
  const saved = saveGraph(root, null, graph)
  const out = (await exportProject(root, join(dir, 'out'))).directory
  expect(readProject(out).graphs).toContainEqual(saved)
  const text = readFileSync(join(out, 'scripts/activities/' + key + '.js'), 'utf8')
  expect(generatedActivity(text)).toMatchObject({ key })
  await compileWorldPackSource(out, [])
  return LensSimulation.open(out)
}
async function denyManual(sim: LensSimulation) {
  const attempt = await sim.step({
    kind: 'activity',
    request: { activityKey: key, operation: 'start', activityId: null, revision: 0, parameters: {} },
  })
  expect(attempt.error).toContain('开始条件尚未满足')
}
it('sends two distinct automatic notices on arrival and permits manual re-entry after once', async () => {
  const sim = await open(flow())
  try {
    await denyManual(sim)
    await run(sim, [
      {
        move: back,
        expect: {
          started: key,
          knows: { [player]: notice, [witness]: sceneNotice },
          doesNotKnow: { [away]: [notice, sceneNotice], [witness]: notice, [player]: sceneNotice },
        },
      },
    ])
    await run(sim, [
      end,
      { move: front },
      { move: back, expect: { notStarted: key } },
      { activity: key, operation: 'start', expect: { started: key } },
      end,
    ])
    const recipients = (text: string) =>
      sim.events().flatMap(event => {
        if (event.eventType !== 'observation.upsert') return []
        const { value } = event.data as unknown as {
          value: { observerId: string; content: { resultDescription?: string; eventNotice?: string } }
        }
        return value.content.resultDescription === text || value.content.eventNotice === text ? [value.observerId] : []
      })
    expect(recipients(notice)).toEqual([player])
    expect(recipients(sceneNotice)).toEqual([witness])
  } finally {
    await sim.close()
  }
}, 30000)

it('blocks automatic and manual starts when eligibility fails despite a true nomination', async () => {
  const sim = await open({
    ...newFlow(key),
    canStart: { kind: 'all', conditions: [entrance, { kind: 'held', ref: 'entity:brass-key' }] },
    autoStart: { condition: { kind: 'always' } },
  })
  try {
    await run(sim, [
      { move: back, expect: { notStarted: key } },
      { wait: true, expect: { notStarted: key } },
    ])
    await denyManual(sim)
  } finally {
    await sim.close()
  }
}, 30000)

it('supports an independent manual gate without automatic nomination', async () => {
  const sim = await open({ ...newFlow(key), canStart: entrance })
  try {
    await denyManual(sim)
    await run(sim, [
      { move: back, expect: { notStarted: key } },
      { activity: key, operation: 'start', expect: { started: key } },
    ])
  } finally {
    await sim.close()
  }
}, 30000)

it('waits for the nomination even when manual eligibility is met', async () => {
  const sim = await open({
    ...newFlow(key),
    canStart: { kind: 'any', conditions: [entrance, { kind: 'alone' }] },
    autoStart: { condition: { kind: 'held', ref: 'entity:brass-key' } },
  })
  try {
    await run(sim, [
      { move: back, expect: { notStarted: key } },
      { activity: key, operation: 'start', expect: { started: key } },
    ])
  } finally {
    await sim.close()
  }
}, 30000)

it('keeps legacy nomination conditions as a manual gate when canStart is omitted', async () => {
  const sim = await open({ ...newFlow(key), autoStart: { condition: entrance } })
  try {
    await denyManual(sim)
    await run(sim, [
      { move: back, expect: { started: key } },
      end,
      { move: front },
      { move: back, expect: { notStarted: key } },
    ])
  } finally {
    await sim.close()
  }
}, 30000)

it('defers a fixed party without fault or notice until the player meets them, preserving the once-only start', async () => {
  const sim = await open({
    ...newFlow(key),
    npcIds: [away],
    canStart: { kind: 'always' },
    autoStart: { condition: { kind: 'always' }, once: true, notice, sceneNotice },
  })
  try {
    for (const step of [{ move: back }, { wait: true }] as const) {
      await run(sim, [
        {
          ...step,
          expect: {
            notStarted: key,
            doesNotKnow: {
              [player]: [notice, sceneNotice],
              [away]: [notice, sceneNotice],
              [witness]: [notice, sceneNotice],
            },
          },
        },
      ])
      const state = await sim.state()
      expect(state.error, state.notice).toBe(false)
      expect(state.debug.execution).not.toEqual(expect.objectContaining({ status: 'failed' }))
      expect(state.activities?.find(a => a.activityKey === key)?.manualStart).toBe(false)
      expect(sim.conditionsNow().find(a => a.activityKey === key)?.checks).toContainEqual({
        label: '固定参与者同场',
        met: false,
      })
      expect(sim.events().some(event => event.eventType === 'activity.updated')).toBe(false)
    }
    await run(sim, [
      {
        move: front,
        expect: {
          started: key,
          knows: { [player]: notice, [away]: sceneNotice },
          doesNotKnow: { [witness]: [notice, sceneNotice] },
        },
      },
      end,
      { move: back, expect: { notStarted: key } },
      { move: front, expect: { notStarted: key } },
    ])
    const resumed = (await sim.state()).activities?.find(a => a.activityKey === key)
    expect(resumed).toBeDefined()
    expect(resumed?.manualStart).not.toBe(false)
    await run(sim, [{ activity: key, operation: 'start', expect: { started: key } }, end])
  } finally {
    await sim.close()
  }
}, 30000)

it('does not let an absent fixed party outrank a legal automatic start', async () => {
  const fallback = 'chime'
  saveGraph(root, null, {
    ...newFlow(fallback),
    npcIds: [witness],
    autoStart: { condition: entrance, once: false },
  })
  const sim = await open({
    ...newFlow(key),
    npcIds: [away],
    autoStart: { condition: entrance, once: true, notice, sceneNotice },
  })
  try {
    await run(sim, [
      {
        move: back,
        expect: { notStarted: key, started: fallback, doesNotKnow: { [player]: notice, [witness]: sceneNotice } },
      },
    ])
    expect((await sim.state()).error).toBe(false)
  } finally {
    await sim.close()
  }
}, 30000)

it('hides an unavailable fixed-party manual start even without a scripted gate', async () => {
  const sim = await open({ ...newFlow(key), npcIds: [away] })
  try {
    const offer = async () => (await sim.state()).activities?.find(a => a.activityKey === key)
    expect(await offer()).toBeDefined()
    expect((await offer())?.manualStart).not.toBe(false)
    await run(sim, [{ move: back, expect: { notStarted: key } }])
    expect((await offer())?.manualStart).toBe(false)
    const attempt = await sim.step({
      kind: 'activity',
      request: { activityKey: key, operation: 'start', activityId: null, revision: 0, parameters: {} },
    })
    expect(attempt.error).toContain('同一场景')
    expect(sim.events().some(e => e.eventType === 'activity.updated')).toBe(false)
  } finally {
    await sim.close()
  }
}, 30000)

it('tracks distinct canStart references and rejects unknown targets', () => {
  const project = readProject(root)
  expect(activityReferences(project, [flow()])).toContainEqual(
    expect.objectContaining({ activity: key, field: 'canStart', kind: 'location', id: back, valid: true }),
  )
  const bad = { ...flow(), canStart: { kind: 'location', ref: 'location:missing' } as const }
  expect(activityReferences(project, [bad])).toContainEqual(
    expect.objectContaining({ field: 'canStart', id: 'location:missing', valid: false }),
  )
  expect(() => saveGraph(root, null, bad)).toThrow()
})
it('rejects truth, party, local, conflicts, empty or oversized notices and accepts exact bounds', () => {
  for (const invalid of [
    { kind: 'world', ref: 'ready', value: true },
    { kind: 'local', ref: 'light', value: 1 },
    { kind: 'party', ref: witness },
  ]) {
    expect(() => parseGraph({ ...flow(), canStart: invalid })).toThrow()
    expect(() => parseGraph({ ...flow(), canStart: { kind: 'any', conditions: [entrance, invalid] } })).toThrow()
  }
  expect(() => parseGraph({ ...flow(), handoffOnly: true })).toThrow()
  expect(() => parseGraph({ ...flow(), canStart: { ...entrance, when: true } })).toThrow()
  expect(() => parseGraph({ ...flow(), autoStart: { ...flow().autoStart, extra: true } })).toThrow()
  for (const field of ['notice', 'sceneNotice']) {
    for (const value of ['', '  ', 7, null, '灯'.repeat(501)])
      expect(() => parseGraph({ ...flow(), autoStart: { ...flow().autoStart, [field]: value } })).toThrow()
    expect(parseGraph({ ...flow(), autoStart: { ...flow().autoStart, [field]: '灯'.repeat(500) } })).toMatchObject({
      autoStart: { [field]: '灯'.repeat(500) },
    })
  }
  expect(generatedActivity(activityScript(flow()))).toMatchObject({
    canStart: entrance,
    autoStart: { notice, sceneNotice },
  })
})

it('offers only scene and inventory predicates for independent eligibility, preserving auto and daily contexts', () => {
  const project = readProject(root)
  const variables = (['world', 'local'] as const).map(kind => ({
    key: 'flag',
    label: '旗标',
    kind,
    type: 'boolean' as const,
    initial: true,
  }))
  const kinds = (context: Parameters<typeof conditionChoices>[2]) =>
    new Set(conditionChoices(project, variables, context, false).map(choice => choice.leaf.kind))
  expect(kinds('canStart')).toEqual(new Set(['always', 'alone', 'present', 'location', 'held']))
  expect(kinds('autoStart')).toContain('world')
  expect(kinds('autoStart')).not.toContain('local')
  expect(kinds('activity')).toContain('local')
  expect(kinds('interaction')).not.toContain('party')
  expect(kinds('travelLock')).not.toContain('party')
})

it('declares outcomes only on result nodes and keeps daily audiences separate', () => {
  const results = ['reveals', 'privateNotes', 'items', 'moves']
  for (const node of [nodeDefinitions.auto, nodeDefinitions.effect]) {
    expect(node.fields).toEqual(expect.arrayContaining([...results, 'audience']))
  }
  expect(nodeDefinitions.end.fields).toContain('audience')
  expect(Object.keys(audiences)).toEqual(['self', 'scene'])
  const g = flow()
  for (const node of g.nodes) {
    for (const field of results)
      expect(() => parseGraph({ ...g, nodes: g.nodes.map(n => (n === node ? { ...n, [field]: [] } : n)) })).toThrow()
  }
  const end = g.nodes.find(n => n.kind === 'end')!
  for (const audience of ['scene', 'toString', '__proto__'])
    expect(() => parseGraph({ ...g, nodes: g.nodes.map(n => (n === end ? { ...n, audience } : n)) })).toThrow()
})
