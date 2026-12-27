import { WIDTH, DEPTH, SEA, distance, site, makeTour } from './region.js'
import { bridgeAt } from './terrain.js'
import { onField, track, trackPoint } from './district.js'

// Near the lens, test the same solids as the foot controller, plus crowns
// and eaves. Only local buckets are queried when moving around the landscape.
export function buildWalk(ground) {
  const buckets = new Map()
  const key = (x, z) => Math.floor(z / 20) * 100 + Math.floor(x / 20)
  function solid(x, z, w, d, bottom, top, cameraOnly = false) {
    const s = { x, z, a: w / 2, b: d / 2, bottom, top, cameraOnly }
    for (let row = Math.floor((z - s.b - 1) / 20); row <= Math.floor((z + s.b + 1) / 20); row++) {
      for (let col = Math.floor((x - s.a - 1) / 20); col <= Math.floor((x + s.a + 1) / 20); col++) {
        const k = row * 100 + col
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push(s)
      }
    }
    return s
  }
  function blocked(x, z, y, r, eye = false) {
    const list = buckets.get(key(x, z))
    return !!list?.some(
      s =>
        (eye || !s.cameraOnly) &&
        y >= s.bottom - r &&
        y <= s.top + r &&
        Math.abs(x - s.x) < s.a + r &&
        Math.abs(z - s.z) < s.b + r,
    )
  }
  function canStand(x, z, high = false) {
    if (x < 2 || x > WIDTH - 2 || z < 2 || z > DEPTH - 2) return false
    const y = ground.height(x, z)
    if (y < SEA[+high] + 0.14 || blocked(x, z, y + 0.46, 0.39)) return false
    if (bridgeAt(x, z)) return true
    return ground.slope(x, z) < 0.92
  }
  // Substeps prevent a sprinting actor from crossing a thin obstacle in one frame.
  function move(p, dx, dz, high) {
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.22))
    const x = dx / n,
      z = dz / n
    function tryStep(a, b) {
      if (
        Math.abs(ground.height(p.x + a, p.z + b) - ground.height(p.x, p.z)) > 0.35 ||
        !canStand(p.x + a, p.z + b, high)
      )
        return false
      p.x += a
      p.z += b
      return true
    }
    for (let i = 0; i < n; i++) {
      if (tryStep(x, z)) continue
      if (Math.abs(x) > Math.abs(z)) {
        if (!tryStep(x, 0) && z) tryStep(0, z)
      } else if (!tryStep(0, z) && x) tryStep(x, 0)
    }
  }
  function cameraReach(target, dir, len) {
    let safe = len
    for (let d = 0.32; d < len + 0.18; d += 0.18) {
      const x = target.x + dir.x * d,
        z = target.z + dir.z * d,
        y = target.y + dir.y * d
      if (y < ground.height(x, z) + 0.26 || blocked(x, z, y, 0.24, true)) {
        safe = Math.max(0.32, d - 0.25)
        break
      }
    }
    return safe
  }
  return { solid, blocked, canStand, move, cameraReach }
}

// The optional tour follows the road samples, never a chord through a bend.
// Starting a tour off the path relocates to the nearest sampled point.
export function createTour() {
  const tracks = [makeTour(), makeTour(true)]
  const lap = {
    length: track.lap,
    at: trackPoint,
    points: Array.from({ length: track.lap }, (_, d) => ({ ...trackPoint(d), d })),
  }
  function routeFor(p, high) {
    return p && onField(p) ? lap : tracks[+high]
  }
  let path = tracks[0],
    at = 0,
    origin = 0,
    remaining = 0,
    active = false
  function begin(p, high) {
    const next = routeFor(p, high)
    if (next === path && remaining > 0 && distance(p, path.at(at)) < 0.01) {
      active = true
      return false
    }
    path = next
    const nearest = path.points.reduce((a, b) => (distance(a, p) < distance(b, p) ? a : b))
    const jumped = distance(p, nearest) > 1.5
    at = nearest.d % path.length
    origin = at
    remaining = path.length
    Object.assign(p, path.at(at))
    active = true
    return jumped
  }
  function advance(p, metres) {
    if (!active) return false
    const delta = Math.min(metres, remaining)
    remaining -= delta
    at = remaining <= 0 ? origin : (at + delta) % path.length
    Object.assign(p, path.at(at))
    if (remaining <= 0) {
      active = false
      return true
    }
    return false
  }
  return {
    begin,
    advance,
    stop() {
      active = false
    },
    get active() {
      return active
    },
    track(high, p) {
      return active ? path : routeFor(p, high)
    },
    get runningLap() {
      return path === lap
    },
    look(n = 8) {
      return path.at(at + n)
    },
    get left() {
      return remaining
    },
    get next() {
      if (path === lap) return '学院操场'
      return path.stops.find(stop => stop.d > at + 0.5)?.name ?? site.plaza.name
    },
    get progress() {
      return 1 - remaining / path.length
    },
  }
}
