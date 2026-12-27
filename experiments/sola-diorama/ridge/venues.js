import { getInterior } from '../src/world/zones.js'
import { plots } from './district.js'

// The front of each plot faces south. Use a uniform scale so the instruments,
// tables and the shafts of sunlight stay aligned with the original floor plan.
function venue(id, siteId, scale, resident, seatX, seatZ) {
  const plot = plots[id]
  const spec = getInterior(id)
  const front = plot.z + plot.d / 2
  const width = spec.width * scale
  const depth = spec.depth * scale
  const center = front - 0.16 - depth / 2
  return {
    id,
    siteId,
    plot,
    spec,
    scale,
    front,
    center,
    width,
    depth,
    resident,
    seat: [plot.x + seatX * scale, center + seatZ * scale],
  }
}
export const venues = {
  home: venue('home', 'home', 1, 'abu', -2.13, -0.84),
  restaurant: venue('restaurant', 'cafe', 1.17, 'chisa', 2.35, -1.45),
  rehearsal: venue('rehearsal', 'hall', 1.38, 'summer', -2, -1.05),
}
export const rooms = Object.values(venues)
export const floorLift = 0.036
export const doorHalf = 1.62
export const doorHeight = 3.72
export function roomAt(x, z) {
  return rooms.find(v => Math.abs(x - v.plot.x) < v.width / 2 && z <= v.front && z >= v.center - v.depth / 2)
}
export function approach(x, z) {
  return rooms.find(v => Math.abs(x - v.plot.x) < 3.6 && z >= v.front && z - v.front <= 26)
}
