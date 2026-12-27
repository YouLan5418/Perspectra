import * as T from 'three'
import { group, box, surface } from '../src/core/craft.js'
import { batchPaint } from '../src/world/greybox-buildings.js'
import { buildInteriorDiorama } from '../src/world/interiors.js'
import { doorHalf, doorHeight, floorLift } from './venues.js'
import { buildFacade, finishRoom, paintwork, makeDoor } from './fronts.js'
import { clamp } from './region.js'

// Local coordinates share the plane of the front wall. The original open
// edges of the diorama face east and south, with the entrance due south.
export function buildHouse(scene, ground, walk, venue, clay) {
  const { plot, spec, scale, front, center, depth, width } = venue
  const { id, x, z, w, d, h } = plot
  const y = ground.height(x, z) + floorLift
  const origin = group(scene, x, y, front)
  origin.name = 'house:' + id
  const shell = group(origin)
  const half = width / 2
  const bottom = -0.4
  const ceiling = 4.6 * scale
  const rear = front - center + depth / 2
  const wall = { home: '#ffe9bf', restaurant: '#ffe2ba', rehearsal: '#e5dfd5' }[id]
  const solid = (dx, dz, a, b, low, high) => walk.solid(x + dx, front + dz, a, b, y + low, y + high)
  // Mass above and around the habitable ground floor, leaving the room hollow.
  box(shell, wall, 0, (h + ceiling) / 2, -d / 2, w, h - ceiling, d)
  box(shell, wall, 0, ceiling / 2, -(d + rear + 0.55 * scale) / 2, w, ceiling, d - rear - 0.55 * scale)
  solid(0, -d / 2, w, d, ceiling - 0.06, h + 2)
  solid(0, -(d + rear) / 2 + 0.16, w, d - rear + 0.32, bottom, ceiling)
  for (const s of [-1, 1]) {
    const wing = w / 2 - half - 0.36 * scale
    box(shell, wall, (s * (w - wing)) / 2, ceiling / 2, -d / 2, wing, ceiling, d)
    const stop = half - (s < 0 ? 0.44 : 0.18) * scale
    solid((s * (w / 2 + stop)) / 2, -d / 2, w / 2 - stop, d, bottom, ceiling)
    solid((s * (w / 2 + doorHalf)) / 2, 0, w / 2 - doorHalf, 0.42, bottom, ceiling)
  }
  solid(0, 0, doorHalf * 2, 0.42, doorHeight, ceiling)
  box(shell, '#b59475', 0, -0.035, 0, doorHalf * 2, 0.07, 0.54)
  const obstacles = spec.obstacles.map(o =>
    solid(o.x * scale, center - front + o.z * scale, o.w * scale + 0.24, o.d * scale + 0.24, bottom, ceiling),
  )
  if (id === 'restaurant') {
    for (const table of spec.spots.filter(s => s.id === 'hotpot' || s.id === 'booth')) {
      solid(
        table.x * scale,
        center - front + (table.z - 0.51) * scale,
        1.32 * scale,
        1.32 * scale,
        3.2 * scale,
        ceiling,
      )
    }
  }
  // Register all collisions at startup, but only paint the high-resolution
  // furniture, windows and shadows once a walker approaches this block.
  let room
  function furnish() {
    room = buildInteriorDiorama(spec, { walkThrough: true })
    room.root.position.z = center - front
    room.root.scale.setScalar(scale)
    room.root.traverse(node => {
      node.castShadow = false
    })
    origin.add(room.root)
    room.root.updateWorldMatrix(true, true)
    for (const [i, spot] of spec.spots.entries()) {
      const fixture = room.root.getObjectByName(spot.id)
      obstacles[i].top = new T.Box3().setFromObject(fixture).max.y
    }
  }
  finishRoom(shell, venue, ceiling)
  buildFacade(shell, venue, wall, ceiling, solid)
  batchPaint(shell)
  paintwork(shell, clay)

  // A sliding leaf only blocks its exposed portion. Its swept area lies
  // inside its closed span, so the walker's existing spatial index stays valid.
  const leaves = [-1, 1].map(s => {
    const panel = makeDoor(origin, id, s)
    const bounds = solid((s * doorHalf) / 2, 0, doorHalf, 0.2, 0, doorHeight)
    return { s, panel, bounds }
  })
  const mat = new T.MeshLambertMaterial({ color: '#97aaae' })
  const distant = group(origin)
  box(distant, mat, 0, 2, -0.34, width, 4, 0.05)
  const rug = new T.MeshLambertMaterial({ color: spec.palette.trim })
  surface(origin, rug, 0, 0.003, -0.8, doorHalf * 1.95, 1.1).castShadow = false
  let open = 0
  function update(t, p, dt, evening, wide, walkers) {
    const dx = Math.abs(p.x - x),
      dz = p.z - front
    const near = !wide && dx < 48 && Math.abs(dz) < 52
    if (near && !room) furnish()
    if (room) room.root.visible = near
    distant.visible = !near
    if (near) room.update(t, dt, evening ? 'eve' : 'day')
    const occupied = walkers
      ? walkers.some(q => Math.abs(q.x - x) < 2.8 && Math.abs(q.z - front) < 5.25)
      : dx < 2.8 && Math.abs(dz) < 5.25
    const next = clamp(open + (occupied ? 3.8 : -2.2) * dt, 0, 1)
    if (open === next) return
    open = next
    const travel = open * open * (3 - 2 * open)
    for (const { s, panel, bounds } of leaves) {
      bounds.a = ((1 - travel) * doorHalf) / 2
      bounds.x = x + s * (doorHalf - bounds.a)
      panel.position.x = s * doorHalf * (0.5 + travel)
    }
  }
  return { update, root: origin }
}
