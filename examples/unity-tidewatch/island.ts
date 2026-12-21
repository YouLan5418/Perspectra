import { brandId } from '@perspectra/sdk/contracts'

export const npcs = ['lin', 'mai', 'zhou'] as const
export type Npc = (typeof npcs)[number]
export const people = ['player', ...npcs] as const
export type Person = (typeof people)[number]
export const character = (id: Person) => brandId('character:' + id, 'CharacterId')
export const places = ['square', 'works', 'tower', 'garden', 'tea', 'pier'] as const
export type Place = (typeof places)[number]
export const location = (place: Place) => 'location:' + place
export const items = ['wick', 'fruit1', 'fruit2'] as const
export type Item = (typeof items)[number]
export const entity = (item: Item) => 'entity:' + item
export type Point = { x: number; z: number }
export const point = (x: number, z: number): Point => ({ x, z })
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
export const stations: Record<Place, Point> = {
  square: point(0, 0),
  works: point(-12, 4),
  tower: point(12, 6),
  garden: point(-11, -6),
  tea: point(1, 7.8),
  pier: point(5, -11.5),
}
export const reach = 2.25
export const voice = 3.6
export const dayLength = 132
export const sailing = 99
export const dockedUntil = 118
export const dusk = 72

// Shared footprint list. Unity builds scenery from these same rectangles.
const block = (kind: string, x: number, z: number, w: number, d: number) => ({ kind, x, z, w, d })
export const obstacles = [
  block('works', -12, 7.6, 5.9, 4.3),
  block('tower', 12, 9.7, 4.4, 4.5),
  block('tea', 1, 11.3, 6.1, 3.7),
  block('bell', 0, 2.25, 1.7, 1.4),
  block('stall', -11.1, -3.9, 3.4, 1.55),
  block('crane', 7.4, -10.9, 1.6, 2.5),
  block('bench', -5.3, 2.2, 2.8, 0.76),
  block('bench', 5.25, 2.2, 2.8, 0.76),
  block('planter', -5.25, -1.35, 2.8, 1),
  block('planter', 5.3, -1.35, 2.8, 1),
  ...[
    [-16, 10],
    [-8.2, 11],
    [-5, 11.7],
    [6, 11.6],
    [16.2, 5],
    [15, -2.5],
    [16.1, -6.8],
    [-16.7, 2.7],
    [-7.4, -10],
    [10.7, -8.8],
    [-2.7, -10.7],
    [7.6, 7.6],
    [-6.4, 6.5],
  ].map(([x, z]) => block('pine', x!, z!, 1.1, 1.1)),
  ...[
    [-16.3, -3],
    [-16, -7],
    [-14, -9.8],
    [-11, -10.1],
    [-7, -4.1],
  ].map(([x, z]) => block('orange', x!, z!, 1.15, 1.15)),
  block('rocks', -17.3, -0.7, 1.8, 2.2),
  block('rocks', 17, 9.5, 2, 3),
  block('rocks', 12.5, -10.5, 2.5, 1.9),
  block('rocks', -4, 8.8, 1.7, 1.8),
  block('house', 13.1, 1.5, 4.8, 3.75),
  block('cart', -12.9, 0.7, 2.4, 1.4),
  block('fence', -1.5, -7.6, 3.1, 0.5),
]

const walls = obstacles.map(b => ({
  left: b.x - (b.w / 2 + 0.37),
  right: b.x + (b.w / 2 + 0.37),
  bottom: b.z - (b.d / 2 + 0.37),
  top: b.z + (b.d / 2 + 0.37),
}))

export function walkable(p: Point) {
  if (Math.abs(p.x) > 18.5 || p.z > 13.5 || p.z < -17.4 || (p.z < -12.4 && Math.abs(p.x - 5) > 1.7)) return false
  return !walls.some(w => p.x > w.left && p.x < w.right && p.z > w.bottom && p.z < w.top)
}

// Intersect the entire swept segment with each expanded footprint. Sampling
// along a ray can miss arbitrarily short clips of a planter or pier corner.
export function clear(a: Point, b: Point) {
  if (!walkable(a) || !walkable(b)) return false
  const dx = b.x - a.x,
    dz = b.z - a.z
  if (a.z < -12.4 !== b.z < -12.4) {
    const x = a.x + (dx * (-12.4 - a.z)) / dz
    if (Math.abs(x - 5) > 1.7) return false
  }
  for (const w of walls) {
    if (
      Math.max(a.x, b.x) <= w.left ||
      Math.min(a.x, b.x) >= w.right ||
      Math.max(a.z, b.z) <= w.bottom ||
      Math.min(a.z, b.z) >= w.top
    )
      continue
    if (!dx || !dz) return false
    const x1 = (w.left - a.x) / dx,
      x2 = (w.right - a.x) / dx
    const z1 = (w.bottom - a.z) / dz,
      z2 = (w.top - a.z) / dz
    if (Math.max(Math.min(x1, x2), Math.min(z1, z2)) < Math.min(Math.max(x1, x2), Math.max(z1, z2))) return false
  }
  return true
}

export function near(a: Point, b: Point, radius = voice) {
  return distance(a, b) <= radius && clear(a, b)
}

export function stationAt(p: Point) {
  return places.find(place => near(p, stations[place], reach))
}

// Shortest path via visible corners. Endpoints stay continuous on moving targets.
const corners = [
  ...obstacles.flatMap(b =>
    [-1, 1].flatMap(i => [-1, 1].map(j => point(b.x + i * (b.w / 2 + 0.48), b.z + j * (b.d / 2 + 0.48)))),
  ),
  point(3.45, -12.2),
  point(6.55, -12.2),
].filter(walkable)
const links = corners.map((p, i) => corners.flatMap((q, j) => (i !== j && clear(p, q) ? [j] : [])))

export function route(a: Point, b: Point): Point[] {
  if (!walkable(b)) return []
  if (clear(a, b)) return [point(b.x, b.z)]
  const cost = corners.map(c => (clear(a, c) ? distance(a, c) : Infinity))
  const previous = corners.map(() => -1)
  const remaining = new Set(corners.keys())
  while (remaining.size) {
    let best = Infinity,
      at = -1
    for (const i of remaining) {
      const score = cost[i]! + distance(corners[i]!, b)
      if (score < best) {
        best = score
        at = i
      }
    }
    if (at < 0) break
    const c = corners[at]!
    if (clear(c, b)) {
      const path = [point(b.x, b.z)]
      for (let i = at; i >= 0; i = previous[i]!) path.unshift(corners[i]!)
      return path
    }
    remaining.delete(at)
    for (const i of links[at]!) {
      const next = cost[at]! + distance(c, corners[i]!)
      if (next < cost[i]!) {
        cost[i] = next
        previous[i] = at
      }
    }
  }
  return []
}

export class Body {
  x: number
  z: number
  yaw = 180
  moving = false
  path: Point[] = []
  constructor(start: Point) {
    this.x = start.x
    this.z = start.z
  }
  face(p: Point) {
    if (distance(this, p) > 0.01) this.yaw = (Math.atan2(p.x - this.x, p.z - this.z) * 180) / Math.PI
  }
  go(p: Point) {
    const last = this.path.at(-1)
    if (!last || distance(last, p) > 0.5) this.path = route(this, p)
  }
  step(amount: number) {
    this.moving = false
    while (this.path.length && amount > 0) {
      const target = this.path[0]!,
        d = distance(this, target)
      this.face(target)
      if (d > 0.001) this.moving = true
      if (d <= amount) {
        this.x = target.x
        this.z = target.z
        this.path.shift()
        amount -= d
      } else {
        this.x += ((target.x - this.x) * amount) / d
        this.z += ((target.z - this.z) * amount) / d
        break
      }
    }
  }
  steer(dx: number, dz: number, amount: number) {
    this.path = []
    const scale = amount / Math.max(1, Math.hypot(dx, dz))
    const old = point(this.x, this.z)
    if (walkable(point(this.x + dx * scale, this.z))) this.x += dx * scale
    if (walkable(point(this.x, this.z + dz * scale))) this.z += dz * scale
    this.moving = distance(old, this) > 0.001
    this.face(point(this.x + dx, this.z + dz))
  }
}
