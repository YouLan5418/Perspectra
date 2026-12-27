import { district } from './district.js'
import { WIDTH, DEPTH, bridges, roads, mix, clamp, smooth, pierDeck } from './region.js'

// World-space sample spacing, also used by the render mesh. A two-metre
// lattice resolves the causeway and leaves the entire island under 550k faces.
export const STEP = 2
export const COLS = WIDTH / STEP + 1
export const ROWS = DEPTH / STEP + 1
const sq = a => a * a
const { sin, cos, exp } = Math
const mound = (x, z, cx, cz, sx, sz) => exp(-sq((x - cx) / sx) - sq((z - cz) / sz))
const coast = [
  [0, 918],
  [88, 978],
  [136, 1049],
  [231, 1087],
  [256, 1077],
  [305, 1072],
  [340, 1025],
  [358, 975],
  [371, 864],
  [391, 811],
  [431, 787],
  [472, 811],
  [510, 833],
  [540, 812],
  [600, 764],
  [661, 690],
  [752, 629],
  [814, 639],
  [900, 563],
]
const river = [
  [178, 411],
  [217, 370],
  [256, 344],
  [333, 333],
  [414, 336],
  [496, 332],
  [557, 340],
  [622, 336],
  [713, 339],
  [772, 364],
  [832, 387],
]
function profile(table, x) {
  let i = 1
  while (i < table.length - 1 && x > table[i][0]) i++
  const [a, b] = table[i - 1],
    [c, d] = table[i]
  return mix(b, d, clamp((x - a) / (c - a), 0, 1))
}
export function shoreline(z) {
  return profile(coast, z) + sin(z * 0.087) * 3.5 + sin(z * 0.144) * 1.5
}
function natural(x, z) {
  const ridge = sin(x * 0.053 + z * 0.024) * cos(z * 0.067 - x * 0.037)
  const folds = sin(z * 0.028 + x * 0.015) + cos(x * 0.036 - z * 0.027) + 0.62 * ridge
  const fine = sin(x * 0.193 + z * 0.117) * cos(z * 0.153 - x * 0.125) + sin(x * 0.33 - z * 0.28) * 0.38
  const edge = shoreline(z) - x
  const mountains =
    103 * mound(x, z, 133, 155, 193, 218) +
    93 * mound(x, z, 335, 20, 165, 148) +
    86 * mound(x, z, 634, 27, 230, 190) +
    55 * mound(x, z, 848, 133, 152, 135) +
    50 * mound(x, z, 42, 377, 114, 152) +
    41 * mound(x, z, 991, 220, 111, 112)
  const foothills =
    23 * mound(x, z, 424, 235, 220, 120) +
    24 * mound(x, z, 306, 827, 218, 124) +
    32 * mound(x, z, 92, 792, 113, 173) +
    31 * mound(x, z, 9, 518, 90, 190) +
    15 * mound(x, z, 436, 612, 198, 142) +
    12 * mound(x, z, 577, 540, 130, 82)
  let y = 7.2 + mountains + foothills + (1.7 + mountains * 0.108) * folds + fine * (0.22 + mountains * 0.016)
  // Several narrow ridges above the walkable mountain passes.
  y += 57 * mound(x, z, 81, 79, 46, 70) + 47 * mound(x, z, 390, 60, 45, 63) + 68 * mound(x, z, 565, 30, 61, 81)
  y += 47 * mound(x, z, 684, 107, 51, 40) + 39 * mound(x, z, 128, 297, 45, 52) + 34 * mound(x, z, 284, 161, 42, 79)
  y += 28 * mound(x, z, 46, 465, 39, 65) + 19 * mound(x, z, 427, 455, 40, 43)
  y += smooth(72, 0, x) * 22 + smooth(73, 0, z) * 32 + smooth(807, 900, z) * 34
  // Open the south-east face of the observatory. Without this cut the
  // surrounding hills hide the valley, even from the highest stop.
  if (x < 402 && z < 432) {
    const cut = smooth(105, 148, x) * smooth(153, 173, z) * smooth(400, 244, x) * smooth(416, 297, z)
    const grade = 112.5 - 0.225 * Math.max(0, x - 158) - 0.38 * (z - 163)
    y = mix(y, Math.min(y, Math.max(27, grade)), cut)
  }
  // Gentle stepped shelves in the farming valley.
  const terraces = smooth(1, 0.62, sq((x - 485) / 118) + sq((z - 637) / 84))
  const step = (z + 9 * sin(x * 0.023) - 572) / 21
  y = mix(y, 26 - Math.floor(step) * 2.25 - 2.25 * smooth(0.69, 1, step - Math.floor(step)) + 0.12 * fine, terraces)
  // A broad beach at the south; the same coastline rises into cliffs north of the inlet.
  const shelf = 2.3 + edge * 0.074 + folds * 0.3
  y = mix(shelf, y, smooth(4, 70, edge))
  y = mix(y, 20 + mountains * 0.55 + folds * 2, smooth(376, 315, z) * smooth(0, 22, edge) * smooth(156, 84, edge))
  y = mix(-9 + fine * 0.65, y, smooth(-23, 7, edge))
  // Two offshore silhouettes can be seen from the cliffs and the pier.
  y = Math.max(
    y,
    -12 + 36 * mound(x, z, 1042, 613, 62, 39) + 14 * mound(x, z, 1080, 582, 20, 24) + ridge,
    -10 + 24 * mound(x, z, 806, 751, 63, 28) + ridge * 2,
  )
  return y
}

const pads = [
  // [x,z,half width,half depth,level,falloff] for a level landmark foundation
  [622, 304, 37, 14, 9, 16],
  [804, 520, 8, 8, 3.1, 8],
  [1013, 263, 17, 13, 30, 14],
  [1052, 235, 11, 10, 36, 13],
  [991, 275, 7, 5, 30, 8],
  [782, 204, 10, 12, 63, 11],
  [332, 265, 19, 13, 54, 16],
  [156, 155, 16, 12, 113, 14],
  [104, 404, 13, 11, 54, 11],
  [232, 579, 11, 11, 7, 10],
  [425, 714, 12, 10, 19, 12],
  [555, 598, 11, 10, 24, 12],
]
function sculpt(x, z, h) {
  // The urban decks are applied after the road grading, so ground lines and
  // building foundations do not inherit the nearby terraces or riverbanks.
  for (const [cx, cz, rx, rz, top, fade] of pads) {
    const d = Math.max(Math.abs(cx - x) - rx, Math.abs(cz - z) - rz)
    if (d < fade) h = mix(h, top, smooth(fade, 0, d))
  }
  // Let the hillside fall away immediately below the viewing terrace.
  if (x < 214 && z < 214) {
    const lip = smooth(148, 174, x) * smooth(158, 174, z) * smooth(212, 187, x) * smooth(210, 190, z)
    h -= lip * 6
  }
  if (x > 155 && x < 837 && z > 295 && z < 460) {
    const dz = Math.abs(z - profile(river, x))
    const bank = 15 - 7 * smooth(520, 576, x)
    const breadth = 7.8 + smooth(695, 812, x) * 6
    const edge = dz - breadth
    const f = smooth(163, 210, x) * smooth(825, 772, x)
    if (edge < 17) {
      const rim = mix(-4, bank, smooth(-1.7, 7.5, edge))
      h = mix(h, rim, f * smooth(17, 6, edge))
    }
  }
  // The stream joins the millpond on the western side of the trail.
  if (x < 265 && z > 490) {
    const shore = (Math.hypot((x - 171) / 48, (z - 568) / 62) - 1) * 47 + sin(z * 0.19) * 1.6
    h = mix(h, -4, smooth(12, -4, shore))
    const creek = Math.abs(x - (164 + 16 * sin(z * 0.04) + 0.15 * (z - 600)))
    h = mix(h, -3.7, smooth(595, 620, z) * smooth(23, 4, creek))
  }
  for (const b of bridges) {
    const dx = Math.abs(x - b.x),
      dz = Math.abs(z - b.z)
    if (dx < 16 && dz < b.half + 8) {
      const bank = mix(-4, b.y, smooth(b.half - 12, b.half - 1.5, dz))
      h = mix(h, bank, smooth(16, 7, dx) * smooth(b.half + 8, b.half, dz))
    }
  }
  return h
}
export function bridgeAt(x, z, margin = 0) {
  return bridges.find(b => Math.abs(x - b.x) < b.width / 2 + margin && Math.abs(z - b.z) <= b.half + margin)
}
export function buildGround() {
  const size = ROWS * COLS
  const heights = new Float32Array(size)
  const roadEdge = new Float32Array(size).fill(1e4)
  const nearY = new Float32Array(size)
  const weight = new Float32Array(size)
  const total = new Float32Array(size)
  // Smooth hills toward the line of each road. Local weighting removes the
  // abrupt ridges that a nearest-segment lookup leaves between hairpin turns.
  for (const r of roads) {
    const radius = r.tidal ? 15 : 49
    for (const p of r.samples) {
      const x1 = Math.max(0, Math.floor((p.x - radius) / STEP)),
        x2 = Math.min(COLS - 1, Math.ceil((p.x + radius) / STEP))
      const z1 = Math.max(0, Math.floor((p.z - radius) / STEP)),
        z2 = Math.min(ROWS - 1, Math.ceil((p.z + radius) / STEP))
      for (let iz = z1; iz <= z2; iz++) {
        const vertical = sq(iz * STEP - p.z)
        for (let ix = x1; ix <= x2; ix++) {
          const d2 = sq(ix * STEP - p.x) + vertical
          if (d2 > radius * radius) continue
          const d = Math.sqrt(d2) - r.width / 2
          const k = iz * COLS + ix
          if (d < roadEdge[k]) roadEdge[k] = d
          const w = 1 / sq(12 + d2)
          weight[k] += w
          total[k] += p.y * w
          nearY[k] = Math.max(nearY[k], smooth(radius - r.width / 2, 1.2, d))
        }
      }
    }
  }
  for (let iz = 0; iz < ROWS; iz++)
    for (let ix = 0; ix < COLS; ix++) {
      const k = iz * COLS + ix,
        x = ix * STEP,
        z = iz * STEP
      let h = natural(x, z)
      if (weight[k]) h = mix(h, total[k] / weight[k], nearY[k])
      const shaped = sculpt(x, z, h)
      const crossing = bridgeAt(x, z, 6)
      const bed = crossing ? smooth(crossing.half + 2, crossing.half - 1, Math.abs(z - crossing.z)) : 0
      const graded = mix(h, shaped, Math.max(bed, smooth(-0.3, 5, roadEdge[k])))
      const { west, east, north, south } = district
      const cover =
        smooth(west - 24, west, x) *
        smooth(east + 24, east, x) *
        smooth(north - 8, north, z) *
        smooth(south + 28, south, z)
      const level = 15 - 7 * smooth(520, 576, x)
      heights[k] = mix(graded, level, cover)
    }
  // Match the exact two triangles used by Three.js, including the diagonal.
  function terrain(x, z) {
    const u = clamp(x / STEP, 0, COLS - 1),
      v = clamp(z / STEP, 0, ROWS - 1)
    const i = Math.min(COLS - 2, Math.floor(u)),
      j = Math.min(ROWS - 2, Math.floor(v)),
      k = i + j * COLS
    const a = u - i,
      b = v - j,
      h = heights
    return a + b < 1
      ? h[k] + a * (h[k + 1] - h[k]) + b * (h[k + COLS] - h[k])
      : h[k + COLS + 1] + (1 - a) * (h[k + COLS] - h[k + COLS + 1]) + (1 - b) * (h[k + 1] - h[k + COLS + 1])
  }
  const height = (x, z) =>
    Math.abs(x - pierDeck.x) <= pierDeck.width / 2 &&
    z >= pierDeck.start &&
    z <= pierDeck.start + pierDeck.n * pierDeck.step
      ? pierDeck.y
      : (bridgeAt(x, z)?.y ?? terrain(x, z))
  const slope = (x, z) =>
    Math.hypot(height(x + 0.45, z) - height(x - 0.45, z), height(x, z + 0.45) - height(x, z - 0.45)) / 0.9
  const roadDist = (x, z) => roadEdge[Math.round(z / STEP) * COLS + Math.round(x / STEP)]
  return { terrain, height, slope, roadDist, heights, roadEdge }
}
