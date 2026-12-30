import { describe, expect, it } from 'vitest'
import { activityReferences } from '@perspectra/host/editor/activity-references'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import {
  addPort,
  arrange,
  connect,
  curve,
  entryLabel,
  newFlow,
  playablePath,
  removeNode,
  removePort,
  upgrade,
} from './activity-flow-model.ts'
import type { EditorGraph } from '../../../host/src/editor/activity-graph.ts'
describe('activity flow', () => {
  it('回环线经过竖排卡片之间的留白，往返错开，普通向右连线不变', () => {
    const rows = [
      { x: 42, y: 48, width: 212, height: 92 },
      { x: 192, y: 223, width: 212, height: 92 },
      { x: 342, y: 62, width: 212, height: 64 },
    ]
    const before = structuredClone(rows)
    const across = (from: number, to: number) => {
      const a = rows[from]!,
        b = rows[to]!
      const path = curve({ x: a.x + a.width, y: a.y + 76 }, { x: b.x, y: b.y + 17 }, rows)
      const lane = Number(path.split(' L ')[1]?.split(' ')[1])
      expect(lane).toBeGreaterThan(140)
      expect(lane).toBeLessThan(223)
      return lane
    }
    expect(across(0, 1)).not.toEqual(across(1, 2))
    const a = { x: 254, y: 124 },
      b = { x: 342, y: 79 }
    expect(curve(a, b, rows)).toBe(curve(a, b))
    expect(rows).toEqual(before)
  })
  it('升级保留业务绑定，仅放行的端口直接回到原阶段，不追加空结算', () => {
    const old: EditorGraph = {
      key: 'walk',
      title: '散步',
      opening: '出发',
      layout: [
        { id: 'start', x: 80, y: 35 },
        { id: 'look', x: 20, y: 20 },
      ],
      choices: [
        {
          id: 'look',
          label: '看看',
          condition: { kind: 'always' },
          speech: '',
          result: '',
          next: 'stay',
          operation: { id: 'daily:look', version: 2, mode: 'allow' },
        },
        {
          id: 'search',
          label: '搜查',
          condition: { kind: 'always' },
          speech: '',
          result: '找到了',
          next: 'end',
          operation: { id: 'daily:search', version: 1, mode: 'bind' },
        },
      ],
    }
    const graph = upgrade(old)
    expect(graph.nodes[0]).toMatchObject({ ports: old.choices.map(({ id, operation }) => ({ id, operation })) })
    expect(graph.edges.find(e => e.fromPort === 'look')?.toNode).toBe(graph.entryStageId)
    expect(graph.nodes.filter(n => n.kind === 'effect')).toHaveLength(1)
    expect(graph.layout?.some(p => p.id === 'look')).toBe(false)
    expect(graph.layout).toContainEqual({ id: 'start', x: 80, y: 35 })
  })
  it('继续、回退和重试推演均保留已提交步骤的具体目标', () => {
    const steps = [
      { operation: 'take', target: 'entity:opener' },
      { operation: 'finish' },
      { operation: 'no', rejectReason: '停止' },
    ]
    expect(playablePath(steps)).toEqual([{ id: 'take', target: 'entity:opener' }, 'finish'])
    expect(playablePath(steps.slice(0, 1))).toEqual([{ id: 'take', target: 'entity:opener' }])
  })
  it('links the exact entry condition and flags a deleted relay destination in the live canvas', () => {
    const project: EditorProject = {
      packId: 'pack:sample' as EditorProject['packId'],
      playerId: undefined,
      graphs: [],
      characters: [],
      partyCharacters: [],
      items: [],
      scenes: [],
      locations: [{ id: 'porch', name: '门廊' }],
      scripts: [],
      plugins: [],
      adjudications: [],
      rules: { variables: [], events: [], pacing: [] },
    }
    const a = newFlow('a'),
      b = newFlow('b')
    a.autoStart = { condition: { kind: 'any', conditions: [{ kind: 'alone' }, { kind: 'location', ref: 'porch' }] } }
    Object.assign(a.nodes[1]!, { nextActivity: 'b' })
    const references = activityReferences(project, [a, b])
    expect(references).toContainEqual(expect.objectContaining({ field: 'autoStart/1', choice: 'start', valid: true }))
    expect(references).toContainEqual(
      expect.objectContaining({ field: 'nextActivity', choice: 'finish', kind: 'activity', id: 'b', valid: true }),
    )
    expect(activityReferences(project, [a])).toContainEqual(
      expect.objectContaining({ field: 'nextActivity', valid: false }),
    )
  })
  it('shows both automatic entry and each source once, and updates after unlinking', () => {
    const a = newFlow('a'),
      b = newFlow('b')
    a.title = '前篇'
    b.autoStart = { condition: { kind: 'always' } }
    a.nodes.push({ id: 'other', kind: 'end', title: '另一个结局', nextActivity: 'b' })
    Object.assign(a.nodes[1]!, { nextActivity: 'b' })
    expect(entryLabel(b, [a])).toBe('自动开始 · 由 前篇 接力')
    removeNode(a, 'other')
    removeNode(a, 'finish')
    expect(entryLabel(b, [a])).toBe('自动开始')
  })
  it('retains both branches, rulings, speech, scope, conditions, groups and stable operation ids', () => {
    const old: EditorGraph = {
      key: 'walk',
      title: '散步',
      opening: '出发',
      variables: [{ key: 'power', label: '精力', scope: 'private', type: 'number', initial: 3 }],
      layout: [
        { id: 'group', title: '动作' },
        { id: 'rest', parent: 'group', x: 222, y: 300 },
      ],
      choices: [
        {
          id: 'rest',
          label: '休息',
          condition: { kind: 'any', conditions: [{ kind: 'alone' }, { kind: 'held', ref: 'key' }] },
          speech: '等等',
          result: '坐下',
          effect: { kind: 'local', ref: 'power', value: 4 },
          next: 'stay',
        },
        {
          id: 'go',
          label: '回家',
          condition: { kind: 'always' },
          speech: '',
          result: '到了',
          next: 'end',
          ruling: { kind: 'cost', target: { kind: 'local', ref: 'power' }, amount: 1, rejectReason: '太累了' },
        },
      ],
    }
    const graph = upgrade(old)
    const next = (id: string, port: string) =>
      graph.nodes.find(n => n.id === graph.edges.find(e => e.fromNode === id && e.fromPort === port)?.toNode)!
    expect(graph.variables).toEqual(old.variables)
    expect(graph.nodes[0]).toMatchObject({
      kind: 'stage',
      description: old.opening,
      ports: old.choices.map(({ id, label, condition, speech }) => ({ id, label, condition, speech })),
    })
    const rest = next('start', 'rest')
    expect(rest).toMatchObject({
      kind: 'effect',
      description: '坐下',
      effects: [old.choices[0]!.effect],
      audience: 'self',
    })
    expect(graph.layout).toContainEqual({ id: rest.id, parent: 'group', x: 222, y: 300 })
    expect(next(rest.id, 'next').id).toBe('start')
    const ruling = next('start', 'go')
    expect(ruling).toMatchObject({ kind: 'ruling', ruling: old.choices[1]!.ruling })
    expect(next(ruling.id, 'reject').id).toBe('start')
    expect(next(next(ruling.id, 'pass').id, 'next').kind).toBe('end')
    graph.variables![0]!.initial = 0
    expect(old.variables![0]!.initial).toBe(3)
  })
  it('replaces one output and removes only its wires', () => {
    const g = newFlow('test'),
      s = g.nodes[0]!
    if (s.kind !== 'stage') throw Error('入口')
    addPort(g, s)
    connect(g, s.id, s.ports[1]!.id, 'finish')
    connect(g, s.id, 'continue', s.id)
    expect(g.edges).toHaveLength(2)
    expect(g.edges[0]?.toNode).toBe(s.id)
    removePort(g, s, s.ports[0]!)
    expect(g.edges.map(e => e.toNode)).toEqual(['finish'])
    removeNode(g, 'finish')
    expect(g.edges).toEqual([])
    expect(g.layout).toHaveLength(1)
  })
  it('keeps ids unique across stages and leaves valid wires intact on invalid drops', () => {
    const g = newFlow('test')
    const stage = { kind: 'stage' as const, id: 'second', title: '下一幕', description: '', ports: [] }
    g.nodes.push(stage)
    const start = g.nodes[0]!
    if (start.kind !== 'stage') throw Error('入口')
    addPort(g, start)
    addPort(g, stage)
    expect(stage.ports).toMatchObject([{ id: 'option-2' }])
    connect(g, 'start', 'continue', 'missing')
    connect(g, 'start', 'invalid', 'second')
    removeNode(g, 'start')
    expect(g.edges).toMatchObject([{ fromNode: 'start', fromPort: 'continue', toNode: 'finish' }])
    expect(g.nodes[0]).toBe(start)
  })
  it('follows the displayed option order when targets were created in reverse', () => {
    const g = newFlow('station')
    const entry = g.nodes[0]!
    if (entry.kind !== 'stage') throw Error('入口')
    addPort(g, entry)
    g.nodes.push({ kind: 'end', id: 'another', title: '另一个结局', description: '' })
    connect(g, entry.id, 'option-1', 'another')
    entry.ports.reverse()
    const [start, finish, another] = arrange(g)
    expect(another!.y).toBeLessThan(finish!.y)
    expect(start!.y).toBeLessThan(finish!.y)
    expect(start!.y).toBeGreaterThan(another!.y)
  })
  it('keeps large sets of unconnected draft nodes apart inside the coordinate limit', () => {
    const g = newFlow('station')
    for (let i = 0; i < 115; i++) g.nodes.push({ kind: 'end', id: 'n-' + i, title: '结局', description: '' })
    const points = arrange(g)
    expect(new Set(points.map(p => p.x + ',' + p.y)).size).toBe(points.length)
    expect(points.every(p => p.y <= 12000 && p.x <= 12000)).toBe(true)
  })
  it('arranges loops and orphan nodes deterministically', () => {
    const g = newFlow('test')
    connect(g, 'start', 'continue', 'start')
    const positions = arrange(g)
    expect(positions).toEqual(arrange(g))
    expect(new Set(positions.map(p => p.x + ',' + p.y)).size).toBe(2)
    expect(positions.every(p => Number.isInteger(p.x) && p.y >= 0)).toBe(true)
  })
  it('retries from the accepted prefix after rejection', () => {
    expect(playablePath([{ operation: 'a' }, { operation: 'b', rejectReason: 'denied' }, { operation: 'c' }])).toEqual([
      'a',
    ])
    expect(playablePath([])).toEqual([])
  })
})
