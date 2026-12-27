// Layout for the continuous map, in metres. The compact diorama keeps its own
// addresses. These blocks, the running track and the two bridges share one grid.
export const district = { west: 246, east: 764, north: 360, south: 552, gate: 548, avenue: 422 }
export function inDistrict(x, z, margin = 0) {
  const { west, east, north, south } = district
  return x >= west - margin && x <= east + margin && z >= north - margin && z <= south + margin
}

// [center X, center Z, frontage, depth, eaves height, storeys].
export const plots = Object.fromEntries(
  Object.entries({
    class: [292, 382, 54, 22, 16.8, 4],
    'science-classroom': [365, 382, 54, 24, 21, 5],
    'teaching-building': [463, 382, 78, 26, 24, 6],
    club: [479, 462, 46, 22, 15.6, 4],
    shop: [466, 515, 22, 14, 6.4, 1],
    'outreach-center': [506, 515, 26, 18, 12, 3],
    restaurant: [666, 386, 29, 18, 8.4, 2],
    rehearsal: [731, 382, 44, 26, 17, 3],
    home: [596, 479, 18, 14, 8, 2],
    museum: [731, 466, 38, 24, 15, 3],
    // Low-rise neighbouring blocks frame the streets, keeping sightlines to the bay.
    'bridge-row': [591, 384, 28, 18, 12, 3],
    'harbour-inn': [655, 459, 26, 16, 11.4, 3],
    bakery: [692, 459, 18, 14, 7.6, 2],
    cottages: [589, 530, 23, 16, 7.3, 2],
    'south-row': [634, 530, 27, 16, 11.4, 3],
    'garden-house': [677, 530, 22, 15, 7.8, 2],
    boathouse: [727, 531, 34, 18, 10.8, 2],
  }).map(([id, [x, z, w, d, h, floors]]) => [id, { id, x, z, w, d, h, floors }]),
)

export const pitch = { x: 351, z: 487, y: 15, length: 105, width: 68 }
export const track = { lanes: 8, lane: 1.22, inner: 36.2, lap: 400 }
export const laneRadius = track.inner + track.lane / 2
export const bendX = (track.lap - 2 * Math.PI * laneRadius) / 4
export const outerRadius = track.inner + track.lanes * track.lane

// Start at the west end of the home straight and run counter-clockwise.
// Measure the lap on the centre of lane one, including both semicircles.
export function trackPoint(metres) {
  const d = ((metres % track.lap) + track.lap) % track.lap
  const side = d < track.lap / 2 ? 1 : -1
  const half = d % (track.lap / 2)
  const turn = Math.max(0, half - 2 * bendX) / laneRadius
  return {
    x: pitch.x + side * (Math.min(bendX, half - bendX) + Math.sin(turn) * laneRadius),
    z: pitch.z + side * Math.cos(turn) * laneRadius,
  }
}
export function onField({ x, z }) {
  return Math.hypot(Math.max(0, Math.abs(x - pitch.x) - bendX), z - pitch.z) <= outerRadius + 1.5
}
