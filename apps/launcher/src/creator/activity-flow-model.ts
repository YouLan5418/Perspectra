import type { EditorGraph, EditorGraphV2, StagePort } from '../../../host/src/editor/activity-graph.ts'

export type FlowNode = EditorGraphV2['nodes'][number]
export type Edge = EditorGraphV2['edges'][number]
export type Point = { x: number; y: number }
export const kinds = { stage: '阶段', ruling: '裁定', effect: '提交', auto: '自动步', end: '结束' }
export const nodeWidth = 212
export function entryLabel(graph: EditorGraphV2, others: EditorGraphV2[]) {
  const sources = others.filter(g => g.nodes.some(n => n.kind === 'end' && n.nextActivity === graph.key))
  return [...(graph.autoStart ? ['自动开始'] : []), ...sources.map(g => '由 ' + g.title + ' 接力')].join(' · ')
}
export function outputs(node: FlowNode) {
  switch (node.kind) {
    case 'stage':
      return node.ports
    case 'ruling':
      return [
        { id: 'pass', label: '通过' },
        { id: 'reject', label: '拒绝' },
      ]
    case 'end':
      return []
    default:
      return [{ id: 'next', label: '下一步' }]
  }
}
export function uniqueId(prefix: string, rows: { id: string }[]) {
  let i = 1
  const used = new Set(rows.map(r => r.id))
  while (used.has(prefix + '-' + i)) i++
  return prefix + '-' + i
}
export function addPort(graph: EditorGraphV2, node: Extract<FlowNode, { kind: 'stage' }>) {
  const ports = graph.nodes.flatMap(n => (n.kind === 'stage' ? n.ports : []))
  if (ports.length >= 16) return
  node.ports.push({ id: uniqueId('option', ports), label: '继续', condition: { kind: 'always' } })
}
export function connect(g: EditorGraphV2, fromNode: string, fromPort: string, toNode: string) {
  const source = g.nodes.find(n => n.id === fromNode)
  if (!source || !outputs(source).some(p => p.id === fromPort) || !g.nodes.some(n => n.id === toNode)) return
  const edge = g.edges.find(e => e.fromNode === fromNode && e.fromPort === fromPort)
  if (edge) edge.toNode = toNode
  else g.edges.push({ id: uniqueId('edge', g.edges), fromNode, fromPort, toNode })
}
export function removePort(g: EditorGraphV2, node: Extract<FlowNode, { kind: 'stage' }>, port: StagePort) {
  node.ports = node.ports.filter(p => p.id !== port.id)
  g.edges = g.edges.filter(e => e.fromNode !== node.id || e.fromPort !== port.id)
}
export function removeNode(g: EditorGraphV2, id: string) {
  if (id === g.entryStageId) return
  g.nodes = g.nodes.filter(n => n.id !== id)
  g.edges = g.edges.filter(e => e.fromNode !== id && e.toNode !== id)
  if (g.layout) g.layout = g.layout.filter(n => n.id !== id)
}
export const coordinate = (n: number) => Math.min(12000, Math.max(0, Math.round(n)))
// Breadth-first placement terminates even for loops and incomplete drafts.
export function arrange(g: EditorGraphV2) {
  const levels = new Map([[g.entryStageId, 0]])
  for (const [id, d] of levels)
    for (const e of g.edges) if (e.fromNode === id && !levels.has(e.toNode)) levels.set(e.toNode, d + 1)
  const heights = new Map<number, number>()
  return g.nodes.map(node => {
    const level = levels.get(node.id) ?? 0
    const y = heights.get(level) ?? 48
    heights.set(level, y + 132 + outputs(node).length * 28)
    return { id: node.id, x: coordinate(42 + level * 300), y: coordinate(y) }
  })
}
export function newFlow(key: string): EditorGraphV2 {
  const graph: EditorGraphV2 = {
    graphVersion: 2,
    key,
    title: '新活动',
    entryStageId: 'start',
    nodes: [
      {
        kind: 'stage',
        id: 'start',
        title: '开场',
        description: '',
        ports: [{ id: 'continue', label: '继续', condition: { kind: 'always' } }],
      },
      { kind: 'end', id: 'finish', title: '结束', description: '' },
    ],
    edges: [],
  }
  connect(graph, 'start', 'continue', 'finish')
  graph.layout = arrange(graph)
  return graph
}
export function upgrade(input: EditorGraph): EditorGraphV2 {
  const old: EditorGraph = JSON.parse(JSON.stringify(input))
  const entry: Extract<FlowNode, { kind: 'stage' }> = {
    kind: 'stage',
    id: 'start',
    title: '开场',
    description: old.opening,
    freeTalk: true,
    ports: [],
  }
  const graph: EditorGraphV2 = {
    graphVersion: 2,
    key: old.key,
    title: old.title,
    entryStageId: entry.id,
    ...(old.variables ? { variables: old.variables } : {}),
    nodes: [entry],
    edges: [],
  }
  const groups = old.layout?.filter(row => row.title) ?? []
  const reserved = [...groups, ...old.choices]
  const nextId = (prefix: string) => uniqueId(prefix, [...reserved, ...graph.nodes])
  const mapped = new Map<string, string>()
  for (const c of old.choices) {
    entry.ports.push({ id: c.id, label: c.label, condition: c.condition, speech: c.speech })
    const effect: FlowNode = {
      kind: 'effect',
      id: nextId('effect'),
      title: c.label,
      description: c.result,
      audience: 'self',
      effects: c.effect ? [c.effect] : [],
    }
    mapped.set(c.id, effect.id)
    graph.nodes.push(effect)
    if (c.ruling) {
      const id = nextId('ruling')
      graph.nodes.push({ id, kind: 'ruling', title: c.label, ruling: c.ruling })
      connect(graph, entry.id, c.id, id)
      connect(graph, id, 'pass', effect.id)
      connect(graph, id, 'reject', entry.id)
    } else connect(graph, entry.id, c.id, effect.id)
    if (c.next === 'end') {
      const id = nextId('finish')
      graph.nodes.push({ kind: 'end', id, title: '结束' })
      connect(graph, effect.id, 'next', id)
    } else connect(graph, effect.id, 'next', entry.id)
  }
  // Preserve existing group metadata and authored positions. Only generate missing positions.
  const previous = (old.layout ?? []).map(row => ({ ...row, id: mapped.get(row.id) ?? row.id }))
  graph.layout = [...previous, ...arrange(graph).filter(p => !previous.some(n => n.id === p.id))].slice(0, 128)
  return graph
}
export function playablePath(steps: { operation: string; rejectReason?: string }[]) {
  const path: string[] = []
  for (const step of steps) {
    if (step.rejectReason) break
    path.push(step.operation)
  }
  return path
}
export function curve(a: Point, b: Point) {
  const dx = Math.max(50, Math.abs(b.x - a.x) * 0.48)
  const start = `M ${a.x} ${a.y}`
  if (b.x > a.x) return `${start} C ${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`
  const y = Math.min(a.y, b.y) - 76
  return `${start} C ${a.x + 72} ${a.y} ${a.x + 72} ${y} ${a.x} ${y} L ${b.x} ${y} C ${b.x - 72} ${y} ${b.x - 72} ${b.y} ${b.x} ${b.y}`
}
