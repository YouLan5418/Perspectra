import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { activityScript, generatedActivity, parseGraph } from '../../../apps/host/src/editor/activity-graph.ts'
import { EditConflict, readProject, saveGraph } from '../../../apps/host/src/editor/project.ts'
import { exportProject } from '../../../apps/host/src/editor/export.ts'
import { projectPlayerView } from '../../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'

const take = { id: 'status:take', version: 1, mode: 'bind' } as const
const mark = { kind: 'local', ref: 'found', value: true } as const
const variable = { key: 'found', label: '已拾取', initial: false, type: 'boolean', scope: 'shared' }
const collect = { id: 'collect', label: '登记拾取', condition: { kind: 'always' } }
const finish = { id: 'finish', label: '完成记录', condition: mark }
function choiceGraph(bound = true) {
  return {
    key: 'record',
    title: '失物招领',
    opening: '先找失物。',
    variables: [variable],
    choices: [
      { ...collect, ...(bound ? { operation: take } : {}), result: '已登记', effect: mark, speech: '', next: 'stay' },
      { ...finish, result: '完成', speech: '', next: 'end' },
    ],
  }
}
function flowGraph(bound = true) {
  return {
    graphVersion: 2,
    key: 'record',
    title: '失物招领',
    entryStageId: 'desk',
    variables: [variable],
    nodes: [
      {
        kind: 'stage',
        id: 'desk',
        title: '登记',
        description: '先找失物。',
        ports: [{ ...collect, ...(bound ? { operation: take } : {}) }, finish],
      },
      { kind: 'effect', id: 'mark', title: '记下', description: '已登记', effects: [mark] },
      { kind: 'end', id: 'done', title: '结束' },
    ],
    edges: [
      { id: 'record-item', fromNode: 'desk', fromPort: 'collect', toNode: 'mark' },
      { id: 'return', fromNode: 'mark', fromPort: 'next', toNode: 'desk' },
      { id: 'leave', fromNode: 'desk', fromPort: 'finish', toNode: 'done' },
    ],
  }
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'graph-binding-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  return { source, root }
}

for (const [kind, build, hash] of [
  ['choices', choiceGraph, '774ed26aa0887a4e0692c28b2d498cd26af2d60820bae83f43909f8280fe85b4'],
  ['flow', flowGraph, '456e5ef67da344d5bc92a2821c19252e549227defd5b87d21096a0dc10ea88e8'],
] as const) {
  it('preserves the e93335d2 ' + kind + ' script byte for byte when no binding is requested', () => {
    const graph = parseGraph(build(false))
    const source = activityScript(graph)
    expect(createHash('sha256').update(source).digest('hex')).toBe(hash)
    expect(generatedActivity(source)).toEqual(graph)
  })
  it(
    'round trips ' + kind + ' and runs one ordinary operation plus one local settlement in the exported world',
    async () => {
      const { root, source } = fixture()
      const graph = saveGraph(source, null, build())
      const { directory } = await exportProject(source, join(root, 'export'))
      const code = readFileSync(join(directory, 'scripts/activities/record.js'), 'utf8')
      expect(generatedActivity(code)).toEqual(graph)
      expect(generatedActivity(code + '// changed\n')).toBeUndefined()
      expect(readProject(directory).graphs.find(g => g.key === graph.key)).toEqual(graph)
      const world = await openRpgWorld(directory, join(root, 'data'))
      try {
        const { runtime } = world
        const request = {
          activityKey: graph.key,
          activityId: null,
          revision: 0,
          parameters: {},
          operation: 'start',
          requestId: 'start-record',
        }
        const started = await runtime.activityAction(request)
        const options = projectPlayerView(started).actions
        const id = (a: (typeof options)[number]) =>
          (a.action.parameters.definitionRef as WorldJsonObject | undefined)?.id
        expect(options.map(id)).not.toContain('activity:record:collect')
        expect(options.map(id)).not.toContain('activity:record:finish')
        const pickup = options.find(o => id(o) === take.id)!
        expect(pickup.label).toContain(collect.label)
        const start = world.events().length
        const next = await runtime.perform(pickup.action, undefined, 'take')
        const tail = world.events().slice(start)
        const status = tail.filter(e => e.eventType === 'status.updated')
        const activity = tail.filter(e => e.eventType === 'activity.updated')
        expect(status).toHaveLength(1)
        expect(activity).toHaveLength(1)
        expect(activity[0]!.transactionId).toBe(status[0]!.transactionId)
        expect(activity[0]!.data).toMatchObject({
          operation: 'collect',
          operationRef: { id: take.id, version: 1 },
          state: { revision: 2, game: { round: 2, public: { variables: { found: true } } } },
        })
        expect(projectPlayerView(next).actions.some(a => a.label === finish.label)).toBe(true)
      } finally {
        await world.close()
      }
    },
    30000,
  )
}
it('merges an independent label change without dropping the operation and detects concurrent retargets', () => {
  const { source } = fixture()
  const original = choiceGraph()
  const base = saveGraph(source, null, original)
  saveGraph(source, base, { ...original, title: '寄存处' })
  const change = (id: string) => ({
    ...original,
    choices: [{ ...original.choices[0], operation: { ...take, id } }, original.choices[1]],
  })
  const saved = saveGraph(source, base, change('status:drop'))
  expect(saved.title).toBe('寄存处')
  expect(saved.choices[0]).toMatchObject({ operation: { ...take, id: 'status:drop' } })
  expect(() => saveGraph(source, base, change('status:give'))).toThrow(EditConflict)
})
it('limits allow to policy and never emits a settlement for a self loop', () => {
  const graph = choiceGraph()
  const raw = {
    ...graph,
    choices: [{ ...graph.choices[0], effect: undefined, result: '', operation: { ...take, mode: 'allow' } }],
  }
  const code = activityScript(parseGraph(raw))
  expect(generatedActivity(code)?.choices[0]).toMatchObject({ operation: { ...take, mode: 'allow' } })
  expect(code).not.toMatch(/\bsettle\s*\(/)
})
it.each([
  { operation: { ...take, id: '' } },
  { operation: { ...take, version: 0 } },
  { operation: { ...take, mode: 'unknown' } },
  { operation: { ...take, foo: 1 } },
  { operation: { ...take, mode: 'allow' } },
  { speech: '我来拿' },
  { effect: { ...mark, kind: 'world' } },
])('rejects invalid declarations or a second business effect %j', patch => {
  const graph = choiceGraph()
  expect(() => parseGraph({ ...graph, choices: [{ ...graph.choices[0], ...patch }] })).toThrow()
})
it('refuses ambiguous ownership even when a second alias looks different', () => {
  const graph = choiceGraph()
  expect(() => parseGraph({ ...graph, choices: [...graph.choices, { ...graph.choices[0], id: 'second' }] })).toThrow(
    'BINDING_AMBIGUOUS',
  )
})
it.each([{ kind: 'auto' }, { speech: '我拿到了' }, { effects: [{ ...mark, kind: 'world' }] }])(
  'rejects an unsupported downstream transition %j',
  patch => {
    const graph = flowGraph()
    expect(() =>
      parseGraph({ ...graph, nodes: graph.nodes.map(n => (n.id === 'mark' ? { ...n, ...patch } : n)) }),
    ).toThrow(/操作绑定/)
  },
)

it('checks the full settlement text and rejects an unsupported scene announcement at authoring time', () => {
  const graph = flowGraph()
  const words = '字'.repeat(1000)
  const nodes = graph.nodes.map(n =>
    n.id === 'mark' ? { ...n, description: words } : n.id === 'done' ? { ...n, description: words } : n,
  )
  const edges = graph.edges.map(e => (e.id === 'return' ? { ...e, toNode: 'done' } : e))
  expect(() => parseGraph({ ...graph, nodes, edges })).toThrow(/2000/)
  expect(() =>
    parseGraph({
      ...graph,
      nodes: nodes.map(n => (n.id === 'mark' ? { ...n, description: words.slice(1) } : n)),
      edges,
    }),
  ).not.toThrow()
  expect(() =>
    parseGraph({ ...graph, nodes: nodes.map(n => (n.id === 'mark' ? { ...n, audience: 'scene' } : n)) }),
  ).toThrow(/场景/)
})
