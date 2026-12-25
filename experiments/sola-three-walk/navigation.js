// World-space X/Z, including collision margins for the player's small round footprint.
export const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const clearance = 0.33
const inside = (p, r) => p.x >= r.left && p.x <= r.right && p.z >= r.back && p.z <= r.front
function crosses(a, b, r) {
  let lo = 0,
    hi = 1
  for (const [key, min, max] of [
    ['x', r.left, r.right],
    ['z', r.back, r.front],
  ]) {
    const d = b[key] - a[key]
    if (Math.abs(d) < 1e-9) {
      if (a[key] < min || a[key] > max) return false
    } else {
      const t = (min - a[key]) / d,
        u = (max - a[key]) / d
      lo = Math.max(lo, Math.min(t, u))
      hi = Math.min(hi, Math.max(t, u))
      if (lo > hi) return false
    }
  }
  return true
}

export class Floor {
  constructor(left, right, back, front) {
    this.bounds = { left, right, back, front }
    this.walls = []
  }
  block(x, z, w, h, margin = clearance) {
    this.walls.push({
      left: x - w / 2 - margin,
      right: x + w / 2 + margin,
      back: z - h / 2 - margin,
      front: z + h / 2 + margin,
    })
    this.graph = null
  }
  open(p) {
    return inside(p, this.bounds) && this.walls.every(w => !inside(p, w))
  }
  visible(a, b) {
    return inside(b, this.bounds) && !this.walls.some(w => crosses(a, b, w))
  }
  slide(p, x, z) {
    const test = (dx, dz) => ({ x: p.x + dx, z: p.z + dz })
    if (this.visible(p, test(x, z))) return test(x, z)
    if (x && this.visible(p, test(x, 0))) return test(x, 0)
    if (z && this.visible(p, test(0, z))) return test(0, z)
    return p
  }
  // Build a small visibility graph once, using corners of the expanded obstacles.
  corners() {
    if (this.graph) return this.graph
    const points = []
    for (const r of this.walls)
      for (const x of [r.left - 0.025, r.right + 0.025])
        for (const z of [r.back - 0.025, r.front + 0.025]) {
          const point = { x, z }
          if (this.open(point)) points.push(point)
        }
    const edges = points.map(() => [])
    for (let i = 0; i < points.length; i++)
      for (let j = 0; j < i; j++) {
        const a = points[i],
          b = points[j]
        if (this.visible(a, b)) {
          const cost = dist(a, b)
          edges[i].push([j, cost])
          edges[j].push([i, cost])
        }
      }
    return (this.graph = { points, edges })
  }
  nearest(goal) {
    const { left, right, back, front } = this.bounds
    const p = { x: clamp(goal.x, left, right), z: clamp(goal.z, back, front) }
    if (this.open(p)) return p
    // Clicking furniture should walk to an edge, never into the prop.
    const candidates = []
    for (const r of this.walls)
      if (inside(p, r)) {
        for (const x of [r.left - 0.03, r.right + 0.03]) candidates.push({ x, z: p.z })
        for (const z of [r.back - 0.03, r.front + 0.03]) candidates.push({ x: p.x, z })
      }
    return [...candidates, ...this.corners().points]
      .filter(q => this.open(q))
      .sort((a, b) => dist(a, p) - dist(b, p))[0]
  }
  route(start, goal) {
    const target = this.nearest(goal)
    if (!target || !this.open(start)) return []
    if (this.visible(start, target)) return [target]
    const { points, edges } = this.corners()
    const costs = points.map(p => (this.visible(start, p) ? dist(start, p) : Infinity))
    const parent = points.map(() => -1)
    const seen = new Set()
    while (seen.size < points.length) {
      let best = -1,
        estimate = Infinity
      for (let i = 0; i < points.length; i++) {
        if (seen.has(i)) continue
        const f = costs[i] + dist(points[i], target)
        if (f < estimate) {
          estimate = f
          best = i
        }
      }
      if (best === -1) break
      const current = points[best]
      if (this.visible(current, target)) {
        const path = [target]
        for (let i = best; i !== -1; i = parent[i]) path.push(points[i])
        return path.reverse()
      }
      seen.add(best)
      for (const [i, cost] of edges[best])
        if (costs[i] > costs[best] + cost) {
          costs[i] = costs[best] + cost
          parent[i] = best
        }
    }
    return []
  }
}
