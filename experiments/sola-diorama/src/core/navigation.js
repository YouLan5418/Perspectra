import {
  WORLD_BOUNDS,
  ZONE_LIST,
  RIVER,
  CONNECTORS,
  LANDMARKS,
  BEACONS,
  getZone,
  getInterior,
  getLandmark,
  getBeacon,
  listZoneBeacons,
  listZoneLandmarks,
} from '../world/zones.js'

// World-space X/Z, including collision margins for the player's small round footprint.
export const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const inside = (p, r) => p.x >= r.left && p.x <= r.right && p.z >= r.back && p.z <= r.front
// Segment vs. axis-aligned rectangle. Reject on X and Z before testing
// the segment normal. This runs in the inner loop of the visibility graph.
function crosses(a, b, r) {
  if (
    (a.x < r.left && b.x < r.left) ||
    (a.x > r.right && b.x > r.right) ||
    (a.z < r.back && b.z < r.back) ||
    (a.z > r.front && b.z > r.front)
  )
    return false
  const dx = b.x - a.x,
    dz = b.z - a.z
  const offset = (r.left + r.right - 2 * a.x) * dz - (r.back + r.front - 2 * a.z) * dx
  return Math.abs(offset) <= (r.right - r.left) * Math.abs(dz) + (r.front - r.back) * Math.abs(dx) + 1e-9
}

export class Floor {
  constructor(left, right, back, front, clearance = 0.42) {
    this.bounds = { left, right, back, front }
    this.clearance = clearance
    this.walls = []
  }
  block(x, z, w, h, margin = this.clearance) {
    this.walls.push({
      left: x - w / 2 - margin,
      right: x + w / 2 + margin,
      back: z - h / 2 - margin,
      front: z + h / 2 + margin,
    })
    this.graph = null
    return this
  }
  open(p) {
    return inside(p, this.bounds) && this.walls.every(w => !inside(p, w))
  }
  visible(a, b) {
    return inside(a, this.bounds) && inside(b, this.bounds) && !this.walls.some(w => crosses(a, b, w))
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
  connected(a, b) {
    return this.open(b) && this.route(a, b).length > 0
  }
  route(start, goal) {
    const target = this.nearest(goal)
    if (!target || !this.open(start)) return []
    if (this.visible(start, target)) return [target]
    const { points, edges } = this.corners()
    const costs = points.map(p => (this.visible(start, p) ? dist(start, p) : Infinity))
    const parent = points.map(() => -1)
    const estimates = costs.map((_, i) => dist(points[i], target))
    const seen = new Uint8Array(points.length)
    while (true) {
      let best = -1,
        estimate = Infinity
      for (let i = 0; i < points.length; i++) {
        if (seen[i]) continue
        const f = costs[i] + estimates[i]
        if (f < estimate) {
          estimate = f
          best = i
        }
      }
      if (best === -1) break
      const current = points[best]
      if (this.visible(current, target)) {
        const path = [target]
        for (let i = best; i !== -1; i = parent[i]) path.push({ ...points[i] })
        return path.reverse()
      }
      seen[best] = 1
      for (const [i, cost] of edges[best])
        if (costs[i] > costs[best] + cost) {
          costs[i] = costs[best] + cost
          parent[i] = best
        }
    }
    return []
  }
}

const floors = new Map()
function floorFor(id, bounds, obstacles) {
  if (floors.has(id)) return floors.get(id)
  const { left, right, back, front } = bounds
  const floor = new Floor(left, right, back, front)
  for (const { x, z, w, d } of obstacles) floor.block(x, z, w, d)
  floors.set(id, floor)
  return floor
}

function outside(id, bounds, landmarks, beacons) {
  if (floors.has(id)) return floors.get(id)
  const floor = floorFor(
    id,
    bounds,
    landmarks.flatMap(l => l.obstacles),
  )
  for (const b of beacons) {
    // The low base can be stepped on, the central crystal cannot.
    const width = b.kind === 'nexus' ? 1.6 : 0.9
    floor.block(b.x, b.z, width, width)
  }
  for (const zone of id === 'overview' ? ZONE_LIST : [getZone(id)]) {
    for (const p of zone.trees) floor.block(p.x, p.z, 0.58, 0.58)
    if (zone.park) {
      for (const [x, z, size] of zone.park.cherry) floor.block(x, z, 0.48 * size, 0.48 * size)
      for (const seat of zone.park.benches) floor.block(seat.x, seat.z, 2.6, 0.75)
      for (const p of zone.palms) floor.block(p.x, p.z, 0.52, 0.52)
    }
  }

  function barrier(x1, x2, z1, z2, margin = floor.clearance) {
    if (x2 < bounds.left || x1 > bounds.right || z2 < bounds.back || z1 > bounds.front) return
    floor.block((x1 + x2) / 2, (z1 + z2) / 2, x2 - x1, z2 - z1, margin)
  }
  const { left, right, back, front, bridgeX, bridgeWidth } = RIVER
  const station = getZone('station').bounds
  const town = getZone('town').bounds
  const campus = getZone('campus').bounds
  barrier(left, bridgeX - bridgeWidth / 2, back, front)
  barrier(bridgeX + bridgeWidth / 2, right, back, front)
  const mid = (back + front) / 2
  for (const side of [-1, 1]) {
    // The masonry piers extend onto the bank, beyond the water's collision edge.
    const railX = bridgeX + side * (bridgeWidth / 2 - 0.1)
    barrier(railX - 0.25, railX + 0.25, mid - RIVER.bridgeLength / 2, mid + RIVER.bridgeLength / 2)
  }
  // The hedge on the campus boundary has just one break. All three views use
  // the same opening, including a click on a distant street in the overview.
  const avenue = CONNECTORS.find(link => link.id === 'avenue')
  const edge = avenue.from.x
  barrier(edge - 0.16, edge + 0.16, front, avenue.from.z - avenue.width / 2)
  barrier(edge - 0.16, edge + 0.16, avenue.from.z + avenue.width / 2, town.front)
  if (id === 'overview') {
    // The cartographic frame includes the outskirts. Keep the playable union exact.
    barrier(left, campus.left, bounds.back, bounds.front, 0)
    barrier(town.right, right, bounds.back, bounds.front, 0)
    barrier(left, station.left, bounds.back, back, 0)
    barrier(station.right, right, bounds.back, back, 0)
    barrier(left, right, campus.front, bounds.front, 0)
    barrier(edge, right, town.front, bounds.front, 0)
  }
  return floor
}

export function createZoneFloor(zoneId) {
  const zone = getZone(zoneId)
  if (!zone) throw new RangeError('Unknown zone: ' + zoneId)
  return outside(zone.id, zone.bounds, listZoneLandmarks(zoneId), listZoneBeacons(zoneId))
}
export function createInteriorFloor(interiorId) {
  const room = getInterior(interiorId)
  if (!room) throw new RangeError('Unknown interior: ' + interiorId)
  return floorFor(room.id, room.bounds, room.obstacles)
}
export function createOverviewFloor() {
  return outside('overview', WORLD_BOUNDS, LANDMARKS, BEACONS)
}

// Connections may be traversed in either direction. Keep the crossing at a point open on both floors.
function walkingLinks(start, goal) {
  const pending = [{ zone: start, links: [] }]
  const seen = new Set([start])
  for (const { zone, links } of pending) {
    if (zone === goal) return links
    for (const link of CONNECTORS) {
      const forward = zone === link.fromZone
      if (!forward && zone !== link.toZone) continue
      const next = forward ? link.toZone : link.fromZone
      if (seen.has(next)) continue
      seen.add(next)
      pending.push({
        zone: next,
        links: [
          ...links,
          {
            id: link.id,
            zone: next,
            exit: forward ? link.from : link.to,
            entry: forward ? link.to : link.from,
          },
        ],
      })
    }
  }
  return null
}

export class WorldRouter {
  planPlayerBeaconTeleport(fromSpaceId, toBeaconId) {
    const beacon = getBeacon(toBeaconId)
    if (!beacon || !(getZone(fromSpaceId) || getInterior(fromSpaceId) || fromSpaceId === 'overview')) return null
    return {
      kind: 'teleport',
      fromSpace: fromSpaceId,
      toZone: beacon.zone,
      toBeaconId: beacon.id,
      landPos: { ...beacon.landPos },
    }
  }

  nearestBeaconInZone(zoneId, pos) {
    return listZoneBeacons(zoneId).sort((a, b) => dist(pos, a.landPos) - dist(pos, b.landPos))[0]
  }

  planNpcTrip({ fromSpace, fromPos, toLocationId, preferBeacon = true }) {
    const destination = getLandmark(toLocationId)
    if (!destination) return []
    const steps = []
    let zone = fromSpace,
      pos = fromPos
    function walk(space, floor, goal) {
      const waypoints = floor.route(pos, goal)
      if (!waypoints.length) return false
      steps.push({ type: 'walk', space, waypoints })
      return true
    }
    const room = getInterior(fromSpace)
    if (room) {
      // The door mesh sits just outside the floor. route() projects it to the threshold.
      if (!walk(room.id, createInteriorFloor(room.id), room.exitDoor)) return []
      zone = room.returnZone
      pos = { ...room.returnPos }
      steps.push({ type: 'exit-interior', fromSpace: room.id, toZone: zone, landPos: pos })
    }
    if (!getZone(zone)) return []
    if (zone !== destination.zone && preferBeacon) {
      const start = this.nearestBeaconInZone(zone, pos)
      const end = getBeacon(destination.beaconId)
      if (!start || !end || !walk(zone, createZoneFloor(zone), start.landPos)) return []
      pos = { ...end.landPos }
      steps.push({
        type: 'beacon-teleport',
        fromBeaconId: start.id,
        toBeaconId: end.id,
        fromZone: zone,
        toZone: end.zone,
        landPos: pos,
      })
      zone = end.zone
    } else if (zone !== destination.zone) {
      const links = walkingLinks(zone, destination.zone)
      if (!links) return []
      for (const link of links) {
        if (!walk(zone, createZoneFloor(zone), link.exit)) return []
        pos = { ...link.entry }
        steps.push({ type: 'zone-transition', connectorId: link.id, fromZone: zone, toZone: link.zone, landPos: pos })
        zone = link.zone
      }
    }
    return walk(zone, createZoneFloor(zone), destination.approach) ? steps : []
  }
}
