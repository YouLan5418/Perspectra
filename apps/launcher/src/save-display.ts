import type { GameInstance, Storyline, StoryNode } from './types.ts'

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
export function saveDate(value: string | null) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : dateTime.format(date)
}
export function saveTurn(turn: number, real: boolean) {
  return real ? '时刻 ' + turn : '第 ' + turn + ' 轮'
}

export interface SavePoint {
  node: StoryNode
  line: Storyline
  row: number
  column: number
}

// 按各保存点真实的父节点连线。同一条故事线的多个候选末端可以占据多行。
export function storyMap(instance: GameInstance) {
  const nodes = new Map(instance.nodes.map(n => [n.id, n]))
  const positions = new Map<string, SavePoint>()
  const owned = new Map<string, StoryNode[]>()
  for (const node of instance.nodes) {
    if (node.storylineId === undefined) continue
    if (!owned.has(node.storylineId)) owned.set(node.storylineId, [])
    owned.get(node.storylineId)!.push(node)
  }
  const rows = instance.storylines.flatMap(line => {
    const placed = new Set<string>()
    // The current path keeps its row. Each additional tip extends back only to
    // the first shared node. The physical storyline is unchanged.
    function segment(tipId: string) {
      const own: StoryNode[] = []
      let node = nodes.get(tipId)
      while (node && node.id !== line.parentNodeId && !placed.has(node.id)) {
        placed.add(node.id)
        own.push(node)
        node = nodes.get(node.parentNodeId ?? '')
      }
      return {
        key: JSON.stringify([line.id, tipId]),
        line,
        tipId,
        parentId: node?.id ?? line.parentNodeId,
        own: own.reverse(),
        points: [] as SavePoint[],
        start: undefined as SavePoint | undefined,
      }
    }
    const segments = [segment(line.currentNodeId)]
    const local = owned.get(line.id) ?? []
    for (let i = local.length - 1; i >= 0; i--) {
      const id = local[i]!.id
      if (!placed.has(id)) segments.push(segment(id))
    }
    return segments
  })
  // 继承来的点也能再次分岔，按保存点的实际归属排布，避免把分支接到同名或同时刻的点上。
  const children = new Map<string, typeof rows>()
  for (const row of rows) {
    const id = row.parentId ?? ''
    if (!children.has(id)) children.set(id, [])
    children.get(id)!.push(row)
  }
  const ordered: typeof rows = []
  const pending = [...(children.get('') ?? [])].reverse()
  let columns = 0
  while (pending.length) {
    const row = pending.pop()!
    row.start = positions.get(row.parentId ?? '')
    let column = row.start ? row.start.column + 1 : 0
    for (const node of row.own) {
      if (positions.has(node.id)) continue
      const point = { node, line: row.line, row: ordered.length, column: column++ }
      row.points.push(point)
      positions.set(node.id, point)
      // 越晚分出的线越靠近原线，连线不穿过其他分支。
      const branches = children.get(node.id)
      if (branches) pending.push(...branches.reverse())
    }
    columns = Math.max(columns, column + (row.points.length ? 0 : 1))
    ordered.push(row)
  }
  return { rows: ordered, positions, columns }
}
