import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { saveGraph, readProject } from '../../apps/host/src/editor/project.ts'
import { generatedActivity, parseGraph, type EditorGraphV2 } from '../../apps/host/src/editor/activity-graph.ts'
import { assertStep, playActivity } from '../../apps/host/src/editor/export.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { saveRulingScript } from '../../apps/host/src/editor/adjudication-files.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-creator-'))
  root = join(temp, 'source')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }))

const target = { kind: 'world', ref: 'energy' } as const
const seen = { kind: 'local', ref: 'seen', value: true } as const
const graph: EditorGraphV2 = {
  graphVersion: 2,
  key: 'study',
  title: '查阅',
  entryStageId: 'desk',
  variables: [{ scope: 'private', key: 'seen', label: '读过', type: 'boolean', initial: false }],
  nodes: [
    {
      kind: 'stage',
      id: 'desk',
      title: '桌前',
      description: '桌上有一本书',
      ports: [
        { id: 'read', label: '翻阅', condition: { kind: 'always' } },
        { id: 'skip', label: '跳过', condition: seen },
        { id: 'rare', label: '精读', condition: { kind: 'always' } },
      ],
    },
    { kind: 'effect', id: 'attempt', title: '尝试', description: '', effects: [seen] },
    {
      kind: 'ruling',
      id: 'expensive',
      title: '检查',
      ruling: { kind: 'cost', target, amount: 5, rejectReason: '精力不足' },
    },
    { kind: 'ruling', id: 'pay', title: '消耗', ruling: { kind: 'cost', target, amount: 1, rejectReason: '无法阅读' } },
    {
      kind: 'effect',
      id: 'read-book',
      title: '翻开',
      description: '找到签名',
      effects: [seen, { kind: 'world', ref: 'open', value: true }],
    },
    {
      kind: 'auto',
      id: 'turn-page',
      title: '翻页',
      description: '翻到下一页',
      audience: 'scene',
      effects: [{ kind: 'world', ref: 'open', value: false }],
    },
    {
      kind: 'stage',
      id: 'second',
      title: '尾页',
      description: '尾页',
      freeTalk: false,
      ports: [{ id: 'finish', label: '合上', condition: seen }],
    },
    { kind: 'end', id: 'done', title: '结束' },
  ],
  edges: [
    ['desk', 'read', 'pay'],
    ['desk', 'skip', 'done'],
    ['desk', 'rare', 'attempt'],
    ['attempt', 'next', 'expensive'],
    ['expensive', 'pass', 'read-book'],
    ['expensive', 'reject', 'desk'],
    ['pay', 'pass', 'read-book'],
    ['read-book', 'next', 'turn-page'],
    ['turn-page', 'next', 'second'],
    ['second', 'finish', 'done'],
  ].map(([fromNode, fromPort, toNode], i) => ({
    id: 'edge-' + i,
    fromNode: fromNode!,
    fromPort: fromPort!,
    toNode: toNode!,
  })),
  layout: [{ id: 'desk', x: 1, y: 3 }],
}
function setup() {
  saveRule(root, { kind: 'variable', base: null, row: { key: 'energy', type: 'number', label: '精力', initial: 2 } })
  saveRule(root, { kind: 'variable', base: null, row: { key: 'open', type: 'boolean', label: '翻开', initial: false } })
  return saveGraph(root, null, graph)
}
it('round trips a staged graph and executes costs, rejection, automatic steps and current-only ports', async () => {
  const saved = setup()
  const { directory } = await exportProject(root, join(temp, 'out'))
  await validateInstalledPack(directory, [])
  const path = join(directory, 'scripts/activities/study.js')
  const source = readFileSync(path, 'utf8')
  const { layout: _layout, ...semanticGraph } = graph
  expect(generatedActivity(source)).toEqual(semanticGraph)
  expect(source).not.toContain('"layout"')
  expect(generatedActivity(source.replace('桌上有一本书', '桌上有两本书'))).toBeUndefined()
  expect(readProject(directory).graphs.find(g => g.key === graph.key)).toEqual(saved)
  const sim = await LensSimulation.open(directory)
  try {
    const current = async () => (await sim.state()).activities!.find(a => a.activityKey === graph.key)!
    const step = async (operation: string) => {
      const a = await current()
      return sim.step({
        kind: 'activity',
        request: {
          operation,
          parameters: {},
          activityKey: graph.key,
          activityId: operation === 'start' ? null : String(a.id),
          revision: operation === 'start' ? 0 : Number(a.revision),
        },
      })
    }
    assertStep(await step('start'))
    const before = await current()
    expect(JSON.stringify(before.options)).not.toContain('activity:skip')
    const rejected = await step('rare')
    expect(() => assertStep(rejected)).toThrow('精力不足')
    expect(await current()).toMatchObject({ revision: before.revision, game: before.game })
    expect((await sim.statusTruth()).public).toMatchObject({ energy: 2, open: false })
    assertStep(await step('read'))
    expect((await sim.statusTruth()).public).toMatchObject({ energy: 1, open: false })
    const second = await current()
    expect(second).toMatchObject({ game: { phase: 'second' }, revision: Number(before.revision) + 2 })
    expect(JSON.stringify(second.options)).toContain('activity:finish')
    expect(JSON.stringify(second.options)).not.toContain('activity:read')
    expect(sim.events().some(e => JSON.stringify(e.data).includes('step:turn-page'))).toBe(true)
    expect(second.policy).toMatchObject({ speech: 'none' })
    const denied = await sim.step({ kind: 'say', text: '你好' })
    expect(() => assertStep(denied)).toThrow(/许可|发言|表达/)
    assertStep(await step('finish'))
  } finally {
    await sim.close()
  }
  expect(await editorCommand(root, { operation: 'play', key: 'study', operations: ['read', 'finish'] })).toMatchObject({
    phase: 'ended',
    steps: [{ phase: 'second', checks: [{ id: 'finish', available: true }] }, { phase: 'ended' }],
  })
  writeFileSync(path, source + '// manual')
  expect(generatedActivity(readFileSync(path, 'utf8'))).toBeUndefined()
  expect(readProject(directory).scripts).toContain('study')
}, 60000)
it('commits an explicit rejection path and rejects invalid topology', async () => {
  const saved = setup()
  const redirect = (id: string) => ({
    ...graph,
    edges: graph.edges.map(e => (e.fromPort === 'reject' ? { ...e, toNode: id } : e)),
  })
  expect(() => parseGraph(redirect('attempt'))).toThrow('循环')
  expect(() => parseGraph(redirect('missing'))).toThrow('不存在')
  expect(() => parseGraph({ ...graph, edges: [...graph.edges, { ...graph.edges[0]!, id: 'duplicate' }] })).toThrow(
    '重复',
  )
  expect(() => parseGraph({ ...graph, entryStageId: 'pay' })).toThrow('入口')
  const rejected = await playActivity(root, 'study', {}, ['rare', 'finish'])
  expect(rejected.steps).toMatchObject([
    { operation: 'rare', phase: 'desk', rejectReason: expect.stringContaining('精力不足') },
  ])
  saveGraph(root, saved, redirect('second'))
  expect((await playActivity(root, 'study', {}, ['rare'])).phase).toBe('second')
}, 30000)
it('collects custom scripts and indexed effect references across nodes', async () => {
  const base = setup()
  const script = 'study-cost'
  const changed = {
    ...graph,
    nodes: graph.nodes.map(n =>
      n.id === 'pay' ? { ...n, ruling: { kind: 'script', target, script, parameters: {} } } : n,
    ),
  }
  expect(() => saveGraph(root, base, changed)).toThrow('裁定脚本不存在')
  saveRulingScript(root, {
    key: script,
    base: null,
    source:
      '// @perspectra-rule {"title":"精力","type":"number","parameters":[]}\nexport default function(value) {return {value:value-1}}\n',
  })
  saveGraph(root, base, changed)
  expect(await editorCommand(root, { operation: 'activity-references', activity: 'study' })).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: 'script', id: script, valid: true }),
      expect.objectContaining({ field: 'effects/1', id: 'open', valid: true }),
    ]),
  )
  const { directory } = await exportProject(root, join(temp, 'scripted'))
  expect((await playActivity(directory, 'study', {}, ['read'])).phase).toBe('second')
}, 30000)

it('发言冲突跨过裁定后仍指明具体阶段与结果，修正前不覆盖原稿', () => {
  const draft = structuredClone(graph)
  const start = draft.nodes.find(n => n.id === 'desk')!
  const result = draft.nodes.find(n => n.id === 'read-book')!
  if (start.kind !== 'stage' || result.kind !== 'effect') throw Error()
  start.freeTalk = false
  result.speech = '那一页是我写的。'
  const before = structuredClone(draft)
  expect(() => parseGraph(draft)).toThrow(/桌前.*desk.*自由发言.*翻开.*read-book.*清空/u)
  expect(draft).toEqual(before)
  start.freeTalk = true
  expect(parseGraph(draft)).toMatchObject({
    nodes: expect.arrayContaining([expect.objectContaining({ speech: result.speech })]),
  })
  const automatic = draft.nodes.find(n => n.id === 'turn-page')!
  draft.edges.push({ id: 'interlude', fromNode: automatic.id, fromPort: 'next', toNode: 'report' })
  draft.edges.find(e => e.fromNode === 'turn-page' && e.id !== 'interlude')!.fromNode = 'report'
  draft.nodes.push({ kind: 'effect', id: 'report', title: '读后感', description: '', speech: '还有一页吗？' })
  expect(() => parseGraph(draft)).toThrow(/自动步.*翻页.*turn-page.*读后感.*report.*清空/u)
})
