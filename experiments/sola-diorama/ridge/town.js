import { Floor } from '../../sola-three-walk/navigation.js'
import { distance, roads } from './region.js'
import { rooms, roomAt } from './venues.js'

// The targets are standing positions from the very same furniture the client draws.
export const locationAt = p => roomAt(p.x, p.z)?.siteId ?? 'lane'
export const spots = {}
export const activities = {
  sofa: '在沙发边休息',
  table: '在茶几旁翻书',
  shelf: '翻看相册',
  desk: '在书桌前整理笔记',
  counter: '在吧台看看饮品',
  hotpot: '在火锅桌旁看看锅底',
  booth: '在窗边卡座看街景',
  piano: '在三角钢琴前读谱',
  stand: '在指挥谱架前整理乐谱',
  drums: '在定音鼓旁练节奏',
  case: '看乐器箱上的便签',
}
const floors = new Map()
const gates = new Map()
const node = (x, z) => ({ x, z, edges: [] })
const join = (a, b) => {
  a.edges.push(b)
  b.edges.push(a)
}
const junctions = new Map()
const network = new Set()
for (const road of roads) {
  if (![road.from, road.to].every(id => ['home', 'town', 'cafe', 'hall'].includes(id))) continue
  let last
  for (const [i, p] of road.samples.entries()) {
    const id = i === 0 ? road.from : i === road.samples.length - 1 ? road.to : null
    const q = junctions.get(id) ?? node(p.x, p.z)
    if (id) junctions.set(id, q)
    network.add(q)
    if (last) join(last, q)
    last = q
  }
}

for (const room of rooms) {
  const { siteId, plot, spec, scale, front, width, depth, center } = room
  const floor = new Floor(
    plot.x - width / 2 + 0.44 * scale + 0.395,
    plot.x + width / 2 - 0.18 * scale - 0.395,
    center - depth / 2 + 0.72,
    front,
  )
  for (const o of spec.obstacles)
    floor.block(plot.x + o.x * scale, center + o.z * scale, o.w * scale, o.d * scale, 0.52)
  floors.set(siteId, floor)
  for (const spot of spec.spots) {
    const x = plot.x + spot.aim.x * scale,
      z = center + spot.aim.z * scale
    spots[spot.id] = { id: spot.id, text: spot.label, x, z, aim: { x, z }, place: siteId, reach: 1.65 }
  }
  // A door is part of the journey, including the section of pavement from the road to the porch.
  const gate = node(plot.x, front + 1.45)
  gates.set(siteId, gate)
  const street = junctions.get(siteId)
  let last = gate
  for (let z = gate.z + 1.2; z < street.z - 0.5; z += 1.2) {
    const q = node(plot.x, z)
    join(last, q)
    network.add(q)
    last = q
  }
  join(last, street)
  network.add(gate)
}

// Precompute shortest paths on the four local streets. We can resume even in the
// middle of a bend after a conversation, without jumping back to the front door.
const directions = new Map()
for (const [place, gate] of gates) {
  const via = new Map(),
    cost = new Map([[gate, 0]]),
    todo = new Set([gate])
  while (todo.size) {
    let best
    for (const q of todo) if (!best || cost.get(q) < cost.get(best)) best = q
    todo.delete(best)
    for (const q of best.edges) {
      const d = cost.get(best) + distance(q, best)
      if (d >= (cost.get(q) ?? Infinity)) continue
      cost.set(q, d)
      via.set(q, best)
      todo.add(q)
    }
  }
  directions.set(place, via)
}
const closest = p => {
  let best
  for (const q of network) if (!best || distance(p, q) < distance(p, best)) best = q
  return best
}
const portal = (place, side) => {
  const gate = gates.get(place)
  return { x: gate.x + side * 0.59, z: gate.z - 2.65 }
}
function street(from, to) {
  const path = [from]
  const via = directions.get(to)
  while (via.has(path.at(-1))) path.push(via.get(path.at(-1)))
  // Keep to the right, including the double doors. Opposite streams can pass.
  return path.map(({ x, z }, i) => {
    const a = path[i - 1] ?? path[i],
      b = path[i + 1] ?? path[i]
    const k = 0.59 / (distance(a, b) || 1)
    return { x: x - (b.z - a.z) * k, z: z + (b.x - a.x) * k }
  })
}

export function approachInRoom(start, target) {
  const floor = floors.get(locationAt(start))
  if (!floor || locationAt(start) !== locationAt(target)) return []
  const origin = floor.nearest(start)
  if (!origin) return []
  const path = floor.route(origin, target)
  if (distance(start, origin) > 0.001) path.unshift(origin)
  return path
}

// Add only bodies at rest, just for this search. Never change the static
// floor graph other people (or another tab) use.
function aroundPeople(floor, start, goal, people) {
  const nearby = people.filter(p => !p.route?.length && floor.open(p))
  if (!nearby.length) return floor.route(start, goal)
  const { left, right, back, front } = floor.bounds
  const local = new Floor(left, right, back, front)
  local.walls.push(...floor.walls)
  for (const p of nearby) {
    const span = q => Math.max(Math.abs(p.x - q.x), Math.abs(p.z - q.z))
    const margin = Math.min(1.08, span(start) - 0.035, span(goal) - 0.035)
    if (margin > 0) local.block(p.x, p.z, margin * 2, margin * 2, 0)
  }
  return local.route(start, goal)
}

export function routeTo(start, goal, people = []) {
  const from = locationAt(start),
    to = goal.place
  const dest = floors.get(to)
  if (!dest || !dest.open(goal.aim)) return []
  if (from === to) return aroundPeople(dest, start, goal.aim, people)
  const route = []
  if (from !== 'lane') {
    const out = aroundPeople(floors.get(from), start, portal(from, -1), people)
    if (!out.length) return []
    route.push(...out)
  }
  const entry = portal(to, 1)
  const inside = aroundPeople(dest, entry, goal.aim, people)
  if (!inside.length) return []
  route.push(...street(gates.get(from) ?? closest(start), to), entry, ...inside)
  return route
}

export function availableSpot(target, others) {
  const free = q => others.every(p => distance(q, p) > 1.16)
  if (free(target.aim)) return target.aim
  const floor = floors.get(target.place)
  for (const r of [1.22, 1.58])
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8,
        q = { x: target.x + Math.cos(a) * r, z: target.z + Math.sin(a) * r }
      if (free(q) && floor.visible(target.aim, q)) return q
    }
}
