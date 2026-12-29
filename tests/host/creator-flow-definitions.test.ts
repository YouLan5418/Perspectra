import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  variableCandidates,
  type ChoiceCondition,
  type ConditionPredicate,
} from '../../packages/world-pack/src/editor-fields.ts'
import { definitionRegistry } from '../../apps/host/src/authoring-registry.ts'
import { readCondition, parseGraph } from '../../apps/host/src/editor/activity-graph.ts'
import { readRuling } from '../../apps/host/src/editor/adjudication.ts'
import { conditionChoices } from '../../apps/host/src/editor/flow-definitions.ts'
import { parseInteractionsDraft } from '../../apps/host/src/editor/interaction-compiler.ts'
import { readProject, saveGraph } from '../../apps/host/src/editor/project.ts'
import { exportProject, playActivity } from '../../apps/host/src/editor/export.ts'
import {
  addPort,
  connect,
  createFlowNode,
  newFlow,
  outputs,
} from '../../apps/launcher/src/creator/activity-flow-model.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('constructs real canvas nodes and runs the resulting graph after save, export and reopen', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'registered-flow-'))
  const source = join(temp, 'pack')
  try {
    cpSync(packFixture('porch-note'), source, { recursive: true })
    const registry = definitionRegistry()
    const project = readProject(source),
      graph = newFlow('stamp')
    graph.variables = [
      { scope: 'internal', key: 'hidden', label: '内部计数', type: 'number', initial: 2 },
      { scope: 'shared', key: 'energy', label: '精力', type: 'number', initial: 2 },
      { scope: 'private', key: 'seal', label: '印章', type: 'string', options: ['未盖', '已盖'], initial: '未盖' },
    ]
    const variables = variableCandidates(project.rules.variables, graph.variables, graph.key, 'condition')
    const menu = conditionChoices(project, variables, 'activity', true)
    expect(menu.some(option => option.key === 'hidden' || option.leaf.kind === 'always')).toBe(false)
    const entries = registry.list('node')
    const nodes = entries.map(({ key, title }) => {
      const node = createFlowNode(graph, key as (typeof graph.nodes)[number]['kind'], project.rules.variables)
      expect(node.title).toBe('新' + title)
      return node
    })
    expect(nodes.map(n => n.kind).sort()).toEqual(['auto', 'effect', 'end', 'ruling', 'stage'])
    graph.nodes = nodes
    graph.edges = []
    delete graph.layout
    const stage = nodes.find(n => n.kind === 'stage')!,
      cost = nodes.find(n => n.kind === 'ruling')!,
      end = nodes.find(n => n.kind === 'end')!
    const effect = nodes.find(n => n.kind === 'effect')!,
      automatic = nodes.find(n => n.kind === 'auto')!
    graph.entryStageId = stage.id
    addPort(graph, stage)
    const port = stage.ports[0]!
    const conditions = ['local/energy', 'local/seal'].map(
      value => menu.find(e => e.value === value)!.leaf as ConditionPredicate,
    )
    port.condition = { kind: 'all', conditions }
    expect(cost.ruling).toMatchObject({ kind: 'cost', target: { kind: 'local', ref: 'energy' } })
    Object.assign(effect, { effects: [{ kind: 'local', ref: 'seal', value: '已盖' }], description: '印章盖好了。' })
    expect(outputs(cost).map(p => p.id)).toEqual(['pass', 'reject'])
    connect(graph, stage.id, port.id, cost.id)
    connect(graph, cost.id, 'pass', effect.id)
    connect(graph, cost.id, 'reject', stage.id)
    connect(graph, effect.id, 'next', automatic.id)
    connect(graph, automatic.id, 'next', end.id)
    const other = createFlowNode(graph, 'stage', [])
    expect(other).toMatchObject({ ports: [] })
    expect(() => parseGraph({ ...graph, autoStart: { condition: conditions[0] } })).toThrow('活动局部变量')
    expect(() =>
      parseGraph({ ...graph, nodes: nodes.map(n => (n === automatic ? { ...n, speech: '替玩家说话' } : n)) }),
    ).toThrow()
    const saved = saveGraph(source, null, graph)
    expect(readProject(source).graphs.find(g => g.key === graph.key)).toEqual(saved)
    const { directory } = await exportProject(source, join(temp, 'out'))
    expect(readProject(directory).graphs.find(g => g.key === graph.key)).toEqual(saved)
    expect(await playActivity(directory, graph.key, {}, [port.id])).toMatchObject({ phase: 'ended' })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}, 60000)

it('matches condition declarations to compiler behavior and restricts activity-only references', () => {
  const project = {
    characters: [{ id: 'actor/1', name: '阿林' }],
    partyCharacters: [{ id: 'actor/1', name: '阿林' }],
    locations: [{ id: 'hall', name: '大厅' }],
    items: [{ id: 'key', name: '钥匙' }],
  }
  const variables = (['local', 'world', 'character'] as const).map(kind => ({
    kind,
    key: 'level',
    type: 'number' as const,
    label: '等级',
    initial: 0,
  }))
  const registered = definitionRegistry().list('condition')
  const all = conditionChoices(project, variables, 'activity', false)
  for (const option of all) expect(readCondition(option.leaf)).toEqual(option.leaf)
  expect(all.find(o => o.value === '!present/actor/1')?.leaf).toEqual({ kind: 'present', ref: 'actor/1', negate: true })
  for (const kind of ['all', 'any'] as const) {
    const group: ChoiceCondition = { kind, conditions: [{ kind: 'alone' }, { kind: 'held', ref: 'key' }] }
    expect(readCondition(group)).toEqual(group)
  }
  expect(new Set(registered.map(e => e.key))).toEqual(
    new Set([
      ...all.map(e => e.leaf.kind),
      ...conditionChoices(project, variables, 'interaction', false).map(e => e.leaf.kind),
      'all',
      'any',
    ]),
  )
  expect(all.some(o => o.leaf.kind === 'character')).toBe(false)
  expect(conditionChoices(project, variables, 'canStart', false).some(c => c.leaf.kind === 'character')).toBe(false)
  expect(() => readCondition({ kind: 'character', ref: 'level', value: 0 })).toThrow()
  for (const context of ['autoStart', 'interaction', 'travelLock'] as const) {
    expect(conditionChoices(project, variables, context, false).some(c => c.leaf.kind === 'character')).toBe(
      context === 'interaction' || context === 'travelLock',
    )
    const candidates = conditionChoices(project, variables, context, false)
    expect(candidates.map(c => c.leaf.kind)).not.toContain('local')
    expect(candidates.some(c => c.leaf.kind === 'party')).toBe(context === 'autoStart')
    expect(candidates.some(c => c.leaf.kind === 'world')).toBe(true)
  }
  expect(() => readCondition({ kind: 'constructor' })).toThrow()
  expect(() => readCondition({ kind: 'held', ref: 'key', negate: true })).toThrow()
})

it('round-trips the registered daily effects and both rulings without accepting out-of-scope data', () => {
  const declarations = definitionRegistry()
  const effects = [
    { kind: 'set-world-var', ref: 'count', value: 0 },
    { kind: 'emit-observation', audience: 'self', text: '收到钥匙' },
    { kind: 'transfer-item', to: 'target', entityId: 'key' },
    { kind: 'set-character-var', ref: 'turn', value: true },
  ]
  const action = {
    id: 'room:give',
    label: '交付',
    allowNpc: false,
    responders: 'none',
    when: { kind: 'always' },
    targetKind: 'scene-character',
    effects,
  }
  const plan = {
    version: 1,
    variables: [{ key: 'turn', label: '个人标记', owner: 'character', initial: false, type: 'boolean' }],
    interactions: [action],
    travelLocks: [],
  }
  expect(parseInteractionsDraft(plan)).toEqual(plan)
  expect(new Set(declarations.list('effect').map(d => d.key))).toEqual(
    new Set([...effects.map(e => e.kind), 'local', 'world']),
  )
  for (const when of [
    { kind: 'party', ref: 'actor' },
    { kind: 'local', ref: 'count', value: 0 },
  ])
    expect(() => parseInteractionsDraft({ ...plan, interactions: [{ ...action, when }] })).toThrow('日常交互无法读取')
  expect(() => parseInteractionsDraft({ ...plan, interactions: [{ ...action, targetKind: 'self' }] })).toThrow(
    '同场角色',
  )
  expect(() =>
    parseInteractionsDraft({ ...plan, interactions: [{ ...action, effects: [{ ...effects[1], to: 'ground' }] }] }),
  ).toThrow('无效字段')
  const target = { kind: 'world', ref: 'energy' }
  const rulings = [
    { kind: 'cost', target, amount: 1, rejectReason: '精力不足' },
    { kind: 'script', target, script: 'pay', parameters: { amount: 1 } },
  ]
  expect(rulings.map(readRuling)).toEqual(rulings)
  expect(
    declarations
      .list('ruling')
      .map(d => d.key)
      .sort(),
  ).toEqual(rulings.map(r => r.kind))
})
