import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { nodeDefinitions, flowOutputs as outputs } from '@perspectra/host/editor/activity-references'
import { rulingTargets, type WorldVariable } from '@perspectra/world-pack/editor-fields'
import type { EditorGraph, EditorGraphV2, StagePort } from '../../../host/src/editor/activity-graph.ts'

export type FlowNode = EditorGraphV2['nodes'][number]
export type Edge = EditorGraphV2['edges'][number]
export type Point = { x: number; y: number }
export { outputs }
export const nodeWidth = 212
export function phaseTitle(graph: EditorGraphV2, phase: string) {
  return phase === 'ended' ? '已结束' : graph.nodes.find(n => n.id === phase)?.title || phase
}
export function entryLabel(graph: EditorGraphV2, others: EditorGraphV2[]) {
  const sources = others.filter(g => g.nodes.some(n => n.kind === 'end' && n.nextActivity === graph.key))
  return [...(graph.autoStart ? ['自动开始'] : []), ...sources.map(g => '由 ' + g.title + ' 接力')].join(' · ')
}
export function createFlowNode(graph: EditorGraphV2, kind: FlowNode['kind'], world: WorldVariable[]): FlowNode {
  const base = {
    id: uniqueId(kind, [...graph.nodes, ...(graph.layout ?? [])]),
    title: '新' + nodeDefinitions[kind].title,
  }
  if (kind === 'stage') return { ...base, kind, ...nodeDefinitions.stage.initial, ports: [] }
  if (kind === 'ruling') {
    const v = rulingTargets(world, graph.variables ?? [], graph.key).find(v => v.type === 'number')
    return {
      ...base,
      kind,
      ruling: {
        ...nodeDefinitions.ruling.initial,
        target: { kind: v?.kind ?? 'local', ref: v?.key ?? '' },
      },
    }
  }
  return { ...base, kind, ...nodeDefinitions[kind].initial }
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
/** The inspector and drag handles edit the same edge, preserving its identity on a rewire. */
export function routeOutput(g: EditorGraphV2, fromNode: string, fromPort: string, toNode: string) {
  if (toNode) return connect(g, fromNode, fromPort, toNode)
  const i = g.edges.findIndex(e => e.fromNode === fromNode && e.fromPort === fromPort)
  if (i >= 0) g.edges.splice(i, 1)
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
  const nodes = new Map(g.nodes.map(n => [n.id, n]))
  const levels = new Map([[g.entryStageId, 0]])
  // Follow the displayed outputs in order, independent of the order in which wires were drawn.
  for (const [id, depth] of levels) {
    const node = nodes.get(id)
    if (!node) continue
    for (const port of outputs(node)) {
      const target = g.edges.find(e => e.fromNode === id && e.fromPort === port.id)?.toNode
      if (target && !levels.has(target)) levels.set(target, depth + 1)
    }
  }
  for (const n of g.nodes) if (!levels.has(n.id)) levels.set(n.id, 0)
  const heights = new Map<number, number>()
  const positions = new Map<string, { column: number; y: number }>()
  for (const [id, depth] of levels) {
    const node = nodes.get(id)
    if (!node) continue
    // Coordinates are capped at 12000. Wrap long chains and tall columns instead of stacking their tails.
    let column = depth % 40
    const height = 132 + outputs(node).length * 28
    for (let i = 1; i < 40 && (heights.get(column) ?? 0) + height > 12000; i++) column = (column + 1) % 40
    const y = heights.get(column) ?? 0
    positions.set(id, { column, y })
    heights.set(column, y + height)
  }
  const tallest = Math.max(0, ...heights.values())
  return g.nodes.map(({ id }) => {
    const { column, y } = positions.get(id)!
    const inset = (tallest - heights.get(column)!) / 2
    return { id, x: 42 + column * 300, y: coordinate(48 + inset + y) }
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
    entry.ports.push({
      id: c.id,
      label: c.label,
      condition: c.condition,
      speech: c.speech,
      ...(c.operation ? { operation: c.operation } : {}),
    })
    if (c.operation?.mode === 'allow' && c.next === 'stay' && !c.result && !c.effect && !c.ruling) {
      connect(graph, entry.id, c.id, entry.id)
      continue
    }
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
  const previous = (old.layout ?? [])
    .filter(row => row.id === entry.id || row.title || mapped.has(row.id))
    .map(row => ({ ...row, id: mapped.get(row.id) ?? row.id }))
  graph.layout = [...previous, ...arrange(graph).filter(p => !previous.some(n => n.id === p.id))].slice(0, 128)
  return graph
}
export type TrialInput = { target?: string; variant?: string; arguments?: WorldJsonObject }
export type TrialOperation = string | ({ id: string } & TrialInput)
export function playablePath(steps: ({ operation: string; rejectReason?: string } & TrialInput)[]) {
  const path: TrialOperation[] = []
  for (const step of steps) {
    if (step.rejectReason) break
    const { operation, target, variant, arguments: args } = step
    path.push(
      target || variant || args
        ? {
            id: operation,
            ...(target ? { target } : {}),
            ...(variant ? { variant } : {}),
            ...(args ? { arguments: args } : {}),
          }
        : operation,
    )
  }
  return path
}
type Card = Point & { width: number; height: number }

// Route a return edge through a gap in the existing layout. Never move the author's nodes.
function returnLane(a: Point, b: Point, cards: readonly Card[]) {
  const span = cards.filter(r => r.x <= a.x && r.x + r.width >= b.x).sort((u, v) => u.y - v.y)
  if (!span.length) return Math.min(a.y, b.y) - 76
  const top = span[0]!.y
  let bottom = top
  for (const card of span) {
    const gap = card.y - bottom
    if (gap >= 24 && bottom > Math.min(a.y, b.y) && card.y < Math.max(a.y, b.y))
      return bottom + gap * (a.y < b.y ? 1 / 3 : 2 / 3)
    bottom = Math.max(bottom, card.y + card.height)
  }
  return top - 28
}
export function curve(a: Point, b: Point, cards: readonly Card[] = []) {
  const dx = Math.max(50, Math.abs(b.x - a.x) * 0.48)
  const start = `M ${a.x} ${a.y}`
  if (b.x > a.x) return `${start} C ${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`
  const y = returnLane(a, b, cards)
  const bend = cards.length ? 42 : 72
  return `${start} C ${a.x + bend} ${a.y} ${a.x + bend} ${y} ${a.x} ${y} L ${b.x} ${y} C ${b.x - bend} ${y} ${b.x - bend} ${b.y} ${b.x} ${b.y}`
}
