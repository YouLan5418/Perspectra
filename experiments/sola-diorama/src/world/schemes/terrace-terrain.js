import * as T from 'three'
import { PI, half, tau, v, group, form, box, cyl, rod, texture, surface, seeded, pick } from '../../core/craft.js'
import { ZONES, RIVER, LANDMARKS, CONNECTORS, getLandmark } from '../zones.js'
import { batchPaint } from '../greybox-buildings.js'

export const SCHEME_META = {
  id: 'terrace',
  name: '方案 D · 阶梯海滨山城',
  shortName: '阶梯山城',
  subtitle: '高地学院台地、紫藤石砌挡土墙、樱花海景缓坡与跨河拱桥',
  camera: { fov: 27, pitch: 0.43, width: 17.6, zoomMin: 9, zoomMax: 38, overviewPitch: 0.8 },
  sky: { sun: '#ccebf8', eve: '#f4b08e', rain: '#9cb5cc' },
  fog: { sun: ['#d8eef7', 95, 300], eve: ['#f2bc9e', 88, 285], rain: ['#a9bfd1', 85, 260] },
  buildingStyle: 'standard',
  hasElevation: true,
}

const avenue = CONNECTORS.find(c => c.id === 'avenue')
const bridge = CONNECTORS.find(c => c.id === 'bridge')
const edge = avenue.from.x,
  axis = avenue.from.z,
  opening = avenue.width / 2
const { bridgeX, bridgeWidth, front, back } = RIVER
const span = front - back,
  mid = (front + back) / 2
const decks = {
  campus: ZONES.campus.bounds,
  town: { ...ZONES.town.bounds, back: front },
  station: { ...ZONES.station.bounds, front: back },
}
const sea = -0.48
const sides = [-1, 1]
const turningBay = { left: 19.8, right: 43.8, back: decks.town.front, front: 61.5 }
const vines = [-23.3, -17.74, -11.8, -6.31, -0.78, 24.1, 29.3, 36.94, 42.3, 46.8]
const cherries = sides.map(s => axis + s * (opening + 1.86))
const lookoutEnd = decks.campus.front + 4.33
const wallTop = z => heightAt(edge - 0.21, z) + 0.082
const railX = edge - 0.074
const lampSites = [-14.77, -3.54, 26.7, 33.12, 44.55, 53.45]
const wallLights = [front + 0.184, ...lampSites, lookoutEnd - 0.184]
const ink = '#354454',
  cream = '#ffefd4',
  brass = '#c48c4d',
  blue = '#37768a'
const step = (a, b, n) => T.MathUtils.smoothstep(n, a, b)
const mix = (a, b, f) => a + (b - a) * f

// A parabolic crown joined tangentially to two short grades and rounded toes.
// The two halves have the same crest and horizontal tangent, but different rises.
function bridgeElevation(z) {
  const u = (Math.abs(z - mid) * 2) / span
  const crown = 0.45,
    toe = 0.825
  const grade = 2 / (1 + toe - crown)
  const drop =
    u < crown
      ? (grade * u * u) / (2 * crown)
      : u < toe
        ? grade * (u - crown / 2)
        : 1 - (grade * (1 - u) ** 2) / (2 * (1 - toe))
  return mix(2.6, z < mid ? 1.6 : 1.2, drop)
}

function southBank(x, z) {
  if (x <= -9) return 2.8
  if (x < 3) {
    // The steep part fits inside the blocked strip of the shared navigation floor.
    // Flare out the two returns, leaving the full 11 m public crossing on one grade.
    const wall = step(opening, opening + 4.5, Math.abs(z - axis))
    const descent = mix(step(-9, 3, x), step(edge, edge + 0.2, x), wall)
    return mix(2.8, 1.2, descent)
  }
  // Leave room for the restaurant's east eaves, the school's gate pillars and
  // both building shadows. The museum landing includes the beacon's arrival point.
  if (x < 48) return 1.2
  const street = mix(1.2, 0.8, step(48, 53, x)) * (1 - step(85, 90, x))
  if (z <= 21 || z >= 45 || x <= 79.5 || x >= 105) return street
  const platform = step(79.5, 82.75, x) * (1 - step(101.6, 105, x)) * step(21, 25.25, z) * (1 - step(41.25, 45, z))
  return mix(street, 0.5, platform)
}

export function heightAt(x, z) {
  if (z >= front) return southBank(x, z)
  if (z <= back) return 1.6
  const side = Math.abs(x - bridgeX) - bridgeWidth / 2
  if (side <= 0) return bridgeElevation(z)
  // Non-walkable water. Ease into the channel on all four margins so the
  // sampled field stays continuous even between the quays and the arch.
  const bank =
    z < mid ? mix(1.6, sea, step(back, back + 0.6, z)) : mix(sea, southBank(x, front), step(front - 0.6, front, z))
  return mix(bridgeElevation(z), bank, step(0, 0.55, side))
}

// Put extra samples only on the grades, including both curved wall returns.
// Exact breakpoints and matching boundary rows keep neighbouring sheets watertight.
function samples(start, ranges) {
  const out = [start]
  for (const [end, spacing] of ranges) {
    const count = Math.ceil((end - start) / spacing)
    for (let j = 1; j <= count; j++) out.push(j === count ? end : mix(start, end, j / count))
    start = end
  }
  return out
}

function floorGrid(id) {
  const { left, right, back, front } = decks[id]
  if (id === 'station')
    return [
      [left, right],
      [back, front - 9, front],
    ]
  const xs =
    id === 'campus'
      ? samples(left, [
          [-9, 8],
          [edge - 0.2, 0.24],
          [edge, 0.02],
        ])
      : samples(left, [
          [edge + 0.2, 0.02],
          [3, 0.24],
          [48, 6],
          [53, 0.4],
          [79.5, 6],
          [82.75, 0.25],
          [85, 1],
          [90, 0.32],
          [101.6, 2],
          [105, 0.25],
          [right, 4],
        ])
  const zs = samples(back, [
    [axis - opening - 4.5, 6],
    [axis - opening, 0.23],
    [axis + opening, 2],
    [21, 0.23],
    [22, 0.2],
    [25.25, 0.25],
    [41.25, 3],
    [45, 0.25],
    [front, 3],
  ])
  return [xs, zs]
}

function paving(g, name, xs, zs, map) {
  const w = xs.at(-1) - xs[0],
    d = zs.at(-1) - zs[0]
  const cx = xs[0] + w / 2,
    cz = zs[0] + d / 2
  // Keep the unit XY sheet and its transform for the existing canvas atlas.
  // Local +Z becomes world +Y, so altitude is always expressed in metres.
  const grid = new T.PlaneGeometry(1, 1, xs.length - 1, zs.length - 1)
  const { position, uv, normal } = grid.attributes
  const slope = new T.Vector3()
  const e = 0.0001
  const tint = new T.BufferAttribute(new Float32Array(position.count * 3).fill(1), 3)
  const muted = new Float32Array(tint.array.length)
  let i = 0
  for (const z of zs)
    for (const x of xs) {
      position.setXYZ(i, (x - cx) / w, (cz - z) / d, heightAt(x, z))
      // Shared derivatives avoid one-sided lighting at the campus seam. Both
      // ends of the curved span meet a horizontal quay, never the water slope.
      const dx = z >= front ? southBank(x + e, z) - southBank(x - e, z) : 0
      const dz =
        z >= front
          ? southBank(x, z + e) - southBank(x, z - e)
          : z > back
            ? bridgeElevation(z + e) - bridgeElevation(z - e)
            : 0
      slope.set(-dx * w, dz * d, 2 * e).normalize()
      normal.setXYZ(i, slope.x, slope.y, slope.z)
      // Let the distant-zone tint fade to neutral before a shared road or quay.
      const distance = z <= back ? back - z : Math.min(Math.abs(x - edge), z - front)
      const fade = step(0, 8, distance)
      muted[i * 3] = 1 - fade * 0.12
      muted[i * 3 + 1] = 1 - fade * 0.074
      muted[i * 3 + 2] = 1 - fade * 0.028
      uv.setXY(i++, (x - xs[0]) / w, 1 - (z - zs[0]) / d)
    }
  grid.setAttribute('color', tint)
  const mat = new T.MeshPhongMaterial({ map, vertexColors: true, specular: '#050609', shininess: 16 })
  const top = form(g, grid, mat, cx, 0, cz, w, d, 1, -half)
  top.name = name
  top.castShadow = false
  top.userData.walkable = true
  return {
    mat,
    dim(far) {
      if (far) tint.array.set(muted)
      else tint.array.fill(1)
      tint.needsUpdate = true
    },
  }
}

// One centreline in metres runs from the station through the arch to the
// turning bay. Reusing its whole path preserves the dash phase across sheets.
function boulevard(c, points) {
  c.save()
  c.lineJoin = 'round'
  c.beginPath()
  if (points) {
    for (const [x, z] of points) c.lineTo(x, z)
  } else {
    c.moveTo(bridgeX, -43.75)
    c.lineTo(bridgeX, axis)
    c.bezierCurveTo(bridgeX, 24, 25, 37, 27.4, turningBay.back)
    c.bezierCurveTo(28.84, turningBay.back + 6.6, 30.1, 56.21, 35.2, 56.21)
    c.lineTo(38.41, 56.21)
  }
  for (const [color, size] of [
    ['#d9bc94', 9.35],
    ['#f8ebd3', 9.1],
    ['#fff9ed', 7.38],
    ['#586d83', 6.78],
    ['#3f93a9', 6.5],
    ['#afebec', 5.92],
    ['#5ba2b5', 5.78],
    ['#fff5ce', 0.112],
  ]) {
    c.strokeStyle = color
    c.lineWidth = size
    if (size < 1) c.setLineDash([1.12, 1.47])
    c.stroke()
  }
  c.restore()
}

// The plans double as the beacon map. Draw the shared avenue in the very same
// world coordinates on both canvases, including its gutters and lane markings.
function streets(id, r) {
  const { left, right, back, front } = decks[id]
  const w = right - left,
    d = front - back
  return texture(Math.ceil(w * 32), Math.ceil(d * 32), (c, width, height) => {
    c.scale(width / w, height / d)
    c.translate(-left, -back)
    c.lineCap = c.lineJoin = 'round'
    const sand = '#f8ebd3',
      gold = '#cd9658',
      jade = '#3f93a9'
    const fill = (x, z, w, d, color) => {
      c.fillStyle = color
      c.fillRect(x, z, w, d)
    }
    function stroke(color, size) {
      c.strokeStyle = color
      c.lineWidth = size
      c.stroke()
    }
    function oval(x, z, a, b, color, line = 0, angle = 0) {
      c.beginPath()
      c.ellipse(x, z, a, b, angle, 0, tau)
      if (line) stroke(color, line)
      else {
        c.fillStyle = color
        c.fill()
      }
    }
    function path(points, color, size) {
      c.beginPath()
      for (const [x, z] of points) c.lineTo(x, z)
      stroke(color, size)
    }
    function wash(x, z, rad, color) {
      const paint = c.createRadialGradient(x, z, 0, x, z, rad)
      paint.addColorStop(0, color)
      paint.addColorStop(1, color.slice(0, 7) + '00')
      fill(x - rad, z - rad, rad * 2, rad * 2, paint)
    }
    function paseo(points, size = 4) {
      path(points, '#99886691', size + 0.42)
      path(points, '#fff6e2', size + 0.25)
      path(points, '#dabd96', size - 0.22)
      path(points, sand, size - 0.48)
    }
    function crossing(x, z, angle = 0) {
      c.save()
      c.translate(x, z)
      c.rotate(angle)
      for (let n = -4; n <= 4; n++) fill(n * 0.65 - 0.18, -1.22, 0.36, 2.44, '#fffbee')
      for (const s of sides) fill(-2.86, s * 1.58 - 0.055, 5.72, 0.11, '#fffbee')
      c.restore()
    }
    function compass(x, z, radius) {
      c.save()
      c.translate(x, z)
      c.scale(radius / 7, radius / 7)
      oval(0, 0, 7, 7, '#fff4d8')
      oval(0, 0, 6.59, 6.59, '#3e90a7')
      oval(0, 0, 6.24, 6.24, '#b1eced', 0.09)
      oval(0, 0, 4.65, 4.65, '#5caaba', 2.6)
      oval(0, 0, 3.32, 3.32, '#fff5c0', 0.11)
      oval(0, 0, 3, 3, '#fbefcf')
      oval(0, 0, 2.76, 2.76, gold, 0.12)
      for (let j = 0; j < 16; j++) {
        if (j % 4 === 0) {
          path(
            [
              [-0.75, -4.07],
              [0.05, -4.77],
              [-0.75, -5.46],
            ],
            '#fff8d9',
            0.17,
          )
          path(
            [
              [0, -4.07],
              [0.8, -4.77],
              [0, -5.46],
            ],
            '#fff8d9',
            0.17,
          )
        }
        if (j % 2 === 0) {
          c.beginPath()
          c.moveTo(0, j % 4 === 0 ? -2.64 : -1.88)
          c.lineTo(0.44, -0.84)
          c.lineTo(0, -0.28)
          c.lineTo(-0.44, -0.84)
          c.fillStyle = j % 4 === 0 ? jade : gold
          c.fill()
        } else oval(0, -2.2, 0.101, 0.101, gold)
        c.rotate(tau / 16)
      }
      oval(0, 0, 0.69, 0.69, '#d4a052')
      oval(0, 0, 0.52, 0.52, '#fffdea')
      oval(0, 0, 0.25, 0.25, '#428ca1')
      c.restore()
    }

    fill(left, back, w, d, { campus: '#aacd89', town: '#c3d59c', station: '#d9d6c5' }[id])
    for (let j = 0; j < (w * d) / 22; j++) {
      const x = left + r() * w,
        z = back + r() * d
      wash(x, z, 2 + r() * 10, pick(r, ['#66958652', '#fff4b961', '#fcf5cb46', '#86b16847']))
    }
    if (id === 'campus') {
      const { x, z } = getLandmark('plaza')
      for (const u of [-108, -78, -39.5, -9.25])
        paseo(
          [
            [u, back + 2.25],
            [u, front - 2.9],
          ],
          4.55,
        )
      for (const v of [-23.8, -7.3, 28.2, 53.3])
        paseo(
          [
            [left + 1.6, v],
            [right - 3.4, v],
          ],
          v === -7.3 ? 5.81 : 3.68,
        )
      paseo(
        [
          [-108, 48.7],
          [-78, 48.7],
        ],
        4.6,
      )
      paseo(
        [
          [-96, 27.9],
          [-96, 36],
        ],
        5,
      )
      for (const site of LANDMARKS) {
        if (!site.blocksWalk || site.zone !== id) continue
        const end = site.door.z < 0 ? -7.3 : site.z > 20 ? 48.7 : axis
        paseo(
          [
            [site.x, site.door.z - 2],
            [site.x, end],
          ],
          6.8,
        )
      }
      // Grass quadrangles and a broad compass-rose inlay around the plaza.
      for (const [color, rad] of [
        ['#849973', 19.6],
        ['#fff2d6', 19.34],
        ['#d5b179', 18.84],
        [sand, 18.66],
        ['#eedec3', 17.97],
        ['#fff6de', 15.2],
        ['#87b074', 14.1],
        ['#a0c679', 13.68],
      ]) {
        oval(x, z, rad, rad, color)
      }
      for (let i = 0; i < 48; i++) {
        const a = (tau * i) / 48
        path(
          [14.4, 19.2].map(k => [x + k * Math.cos(a), z + k * Math.sin(a)]),
          '#b6966d77',
          0.06,
        )
        oval(x + 16.57 * Math.cos(a), z + 16.57 * Math.sin(a), 0.15, 0.15, i % 3 ? '#cfb37e' : '#679e94')
      }
      paseo(
        [
          [left, axis],
          [x - 17, axis],
        ],
        8.6,
      )
      paseo(
        [
          [x + 17, axis],
          [edge, axis],
        ],
        9.85,
      )
      paseo(
        [
          [x, -10],
          [x, axis - 17],
        ],
        6.6,
      )
      paseo(
        [
          [x, axis + 17],
          [x, 33],
        ],
        6.6,
      )
      paseo(
        [
          [x - 17, axis],
          [x + 17, axis],
        ],
        4.9,
      )
      paseo(
        [
          [x, axis - 17],
          [x, axis + 17],
        ],
        4.9,
      )
      // Paved belvederes on top of the wall.
      for (const [a, b] of [
        [back, axis - opening],
        [axis + opening, front],
      ]) {
        fill(-11.4, a, 7.4, b - a, '#e8ddcd')
        for (const u of [-10.97, -5.05]) fill(u, a, 0.12, b - a, '#b69565')
      }
    } else if (id === 'town') {
      paseo(
        [
          [0.1, back + 2.6],
          [0.1, front - 2.6],
        ],
        5.5,
      )
      paseo(
        [
          [50, -16],
          [50, 44.5],
        ],
        4.25,
      )
      paseo(
        [
          [91.4, -13],
          [91.4, 21.5],
        ],
        4.4,
      )
      paseo(
        [
          [103.35, -6],
          [103.35, 46.8],
        ],
        3.9,
      )
      paseo(
        [
          [0, 3.1],
          [107, 3.1],
        ],
        4.6,
      )
      paseo(
        [
          [0, 39.6],
          [105, 39.6],
        ],
        5.7,
      )
      paseo(
        [
          [0, 45],
          [107, 45],
        ],
        3.6,
      )
      paseo(
        [
          [12, axis],
          [103.3, axis],
        ],
        8.6,
      )
      for (const id of ['restaurant', 'home', 'rehearsal', 'museum']) {
        const { x, z } = getLandmark(id)
        paseo(
          [
            [x, z],
            [x, z < 0 ? 3.1 : 39.6],
          ],
          7.52,
        )
      }
      const { x, z, rx, rz } = ZONES.town.park
      oval(x, z, rx + 3.25, rz + 3.25, '#c4a574')
      oval(x, z, rx + 3.08, rz + 3.08, '#faedd2')
      oval(x, z, rx + 1.7, rz + 1.7, '#e3c29e', 0.11)
      oval(x, z, rx, rz, '#87ae75')
      oval(x, z, rx - 0.35, rz - 0.35, '#abcd84')
      for (const [p, width] of [
        [new Path2D('M48 12 C59 11 56 21 63 19 C73 17 68 11 81 14 Q86 16 91 12 L109 12'), 3.55],
        [new Path2D('M60 5 Q53 19 69 21 T89 26'), 2.17],
      ]) {
        c.lineWidth = width + 0.32
        c.strokeStyle = '#d3b591'
        c.stroke(p)
        c.lineWidth = width
        c.strokeStyle = '#ffefd3'
        c.stroke(p)
      }
      // Broad, shallow risers on the east and south museum walks.
      for (const [a, b, w, d] of [
        [101.6, 27, 3.4, 12.8],
        [83.55, 41.25, 17.7, 3.75],
      ]) {
        fill(a, b, w, d, '#ead6b7')
        for (let i = 0; i < 9; i++) {
          const u = i / 9,
            longitudinal = w < d
          const x = a + (longitudinal ? w * u : 0),
            z = b + (longitudinal ? 0 : d * u)
          const dx = longitudinal ? 0.06 : w,
            dz = longitudinal ? d : 0.06
          fill(x, z, dx, dz, '#b79a86')
          fill(x + (longitudinal ? 0.065 : 0), z + (longitudinal ? 0 : 0.065), dx, dz, '#fff9e2')
        }
      }
      const beach = c.createLinearGradient(101, 0, right, 0)
      beach.addColorStop(0, '#f3e6bf00')
      beach.addColorStop(0.32, '#f0d6a6')
      beach.addColorStop(0.8, '#ffefc9')
      beach.addColorStop(1, '#fff4d8')
      fill(101, back, right - 101, d, beach)
      for (let i = 0; i < 1400; i++)
        oval(108 + r() * 10, back + d * r(), 0.035 + r() ** 3 * 0.29, 0.045, pick(r, ['#fffaf1', '#e7ca9e', '#fff5d6']))
      fill(106, back, 4.21, d, '#a38769')
      for (let i = back; i < front; i += 0.43) {
        fill(106.08, i, 4.05, 0.406, pick(r, ['#eec79b', '#f2d1a0', '#eabf90', '#f8deb8']))
        for (const u of [106.5, 109.58]) oval(u, i + 0.2, 0.038, 0.038, '#916f5a')
      }
      boulevard(c)
      boulevard(c, [
        [2, -20.58],
        [7, -20.58],
        [15, -18.8],
        [bridgeX, -18.8],
        [55, -19.1],
        [82, -18.5],
        [93, -14.8],
        [103, -6],
      ])
      crossing(bridgeX, -9)
      crossing(bridgeX, 2.7)
      crossing(22.6, 22, -0.112)
      crossing(50, -19, half)
      crossing(98.5, -10.1, -0.84)
    } else {
      paseo(
        [
          [left, -41.04],
          [right, -41.04],
        ],
        6.96,
      )
      paseo(
        [
          [left, -60],
          [right, -60],
        ],
        3.5,
      )
      fill(left, -55.15, w, 5.3, '#b6a597')
      for (const s of sides) fill(left, -52.5 + s * 2.71, w, 0.19, '#efbb61')
      c.lineCap = 'butt'
      boulevard(c)
      crossing(bridgeX, -41.48)
    }

    if (id !== 'station') {
      c.lineCap = 'butt'
      const lane = [
        [-14, axis],
        [16, axis],
      ]
      for (const [color, size] of [
        ['#b4a28f', 10.85],
        ['#f4e4cd', 10.6],
        ['#d59b6a', 7.54],
        ['#fff9ee', 7.2],
        ['#738599', 6.71],
        ['#889aaa', 6.1],
      ])
        path(lane, color, size)
      const landings = [-11.22, 6.15]
      for (const s of sides) {
        let start = -14
        for (const x of landings) {
          fill(start, axis + s * 0.134 - 0.048, x - 1.58 - start, 0.096, '#ffde81')
          start = x + 1.58
        }
        fill(start, axis + s * 0.134 - 0.048, 16 - start, 0.096, '#ffde81')
        fill(-14, axis + s * 2.98 - 0.044, 30, 0.088, '#fffcf5')
        for (let i = 0; i < 54; i++) fill(-14 + i * 0.56, axis + s * 3.51 - 0.093, 0.52, 0.18, '#e3dac7')
      }
      for (const x of landings) crossing(x, axis, half)
      for (const s of sides) {
        const x = s > 0 ? -0.57 : -6.81,
          z = axis + s * 1.58
        path(
          [
            [x - s * 0.89, z],
            [x + s * 0.89, z],
          ],
          '#fffbea',
          0.112,
        )
        path(
          [
            [x + s * 0.24, z - 0.34],
            [x + s * 0.89, z],
            [x + s * 0.24, z + 0.34],
          ],
          '#fffbea',
          0.129,
        )
      }
      // Tactile strips across the transition from the campus paving.
      for (let j = 0; j < 28; j++) fill(-14.47, axis - 4.76 + j * 0.342, 0.37, 0.31, '#edb24e')
      if (id === 'town') for (const p of ZONES.town.circles) compass(p.x, p.z, 6.97)
    }
    // Subtle offset grout, paper grain and pooled watercolour under the trees.
    c.beginPath()
    for (let z = back; z < front; z += 0.83) {
      c.moveTo(left, z)
      c.lineTo(Math.min(right, 106), z)
      for (let x = left + (Math.round(z / 0.83) % 2) * 0.63; x < Math.min(right, 106); x += 1.26) {
        c.moveTo(x, z)
        c.lineTo(x, z + 0.83)
      }
    }
    stroke('#66557218', 0.03)
    for (const { x, z } of ZONES[id].trees) {
      wash(x, z, 2.5, '#485c6b60')
      oval(x, z, 1.08, 0.94, '#98ac75')
      oval(x, z, 0.89, 0.78, '#779563')
    }
    function scatter(x, z, rx, rz, count, colors) {
      for (let i = 0; i < count; i++) {
        const a = tau * r(),
          d = Math.sqrt(r())
        oval(
          x + Math.cos(a) * rx * d,
          z + Math.sin(a) * rz * d,
          0.043 + 0.075 * r(),
          0.04,
          pick(r, colors),
          0,
          r() * PI,
        )
      }
    }
    if (id !== 'station') {
      const pink = ['#ffbaca', '#fff3f0', '#f09bbd']
      if (id === 'town')
        for (const [x, z, s] of ZONES.town.park.cherry) {
          wash(x, z, 3.9 * s, '#b672806f')
          scatter(x, z, 3.3 * s, 2.7 * s, 150, pink)
        }
      for (const s of sides) {
        scatter(-3, axis + s * 4, 11, 1.8, 290, pink)
        for (let z = axis + s * (opening + 1); z > back && z < front; z += s * 2.2) {
          wash(edge, z, 2.9, '#70547861')
          scatter(edge, z, 2.62, 2.06, 76, ['#aa81cf', '#d9bbef', '#fff5ec'])
        }
      }
    }
    for (let i = 0; i < w * d * 1.2; i++) {
      const a = 0.04 + 0.64 * r() ** 3
      oval(
        left + w * r(),
        back + d * r(),
        a,
        0.024 + 0.35 * a,
        pick(r, ['#2938670d', '#b3856b15', '#fffdd52b', '#fffbec26']),
        0,
        r() - 0.5,
      )
    }
  })
}

// Flat-faced pieces of dressed stone and joinery share one draw, including
// outsized or tapered pieces that cannot be made from a scaled unit cube.
function masonry(parent, name, draw, casts = true) {
  const positions = [],
    colors = [],
    indices = []
  const swatch = new T.Color()
  function quad(color, a, b, c, d) {
    const n = positions.length / 3
    positions.push(...a, ...b, ...c, ...d)
    swatch.set(color)
    for (let j = 0; j < 4; j++) colors.push(swatch.r, swatch.g, swatch.b)
    indices.push(n, n + 1, n + 2, n, n + 2, n + 3)
  }
  draw(quad)
  const mesh = new T.BufferGeometry()
  mesh.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  mesh.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  const face = form(parent, mesh, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }))
  face.name = name
  face.castShadow = casts
  return face
}

function lantern(g, x, y, z, s, lights) {
  const post = group(g, x, y, z)
  post.scale.setScalar(s)
  cyl(post, ink, 0, 0.13, 0, 0.138, 0.3)
  cyl(post, brass, 0, 0.29, 0, 0.149, 0.065)
  cyl(post, ink, 0, 1.49, 0, 0.066, 2.46)
  for (const h of [0.41, 2.39, 2.55]) cyl(post, brass, 0, h, 0, 0.091, 0.073)
  form(post, 'pot', ink, 0, 2.69, 0, 0.49, 0.174, 0.49)
  cyl(post, '#ffdc99', 0, 3.059, 0, 0.185, 0.59)
  for (let i = 0; i < 6; i++) {
    const a = (i * tau) / 6
    cyl(post, ink, 0.195 * Math.sin(a), 3.059, 0.195 * Math.cos(a), 0.018, 0.61)
  }
  cyl(post, brass, 0, 3.37, 0, 0.255, 0.073)
  form(post, 'cone', ink, 0, 3.54, 0, 0.77, 0.29, 0.77)
  form(post, 'stone', brass, 0, 3.74, 0, 0.132, 0.23, 0.132)
  lights.push([x, y + s * 3.059, z])
}

function terraceWall(g, r, lights) {
  const stone = ['#d9b9ac', '#ddc3b5', '#d6babc', '#e0bda7', '#e1c7b4', '#dcbed0']
  const trunks = [...vines, ...cherries]
  const top = wallTop
  const rail = railX
  const extensions = seeded(80512)
  const wall = masonry(g, 'WisteriaRevetment', quad => {
    for (const side of sides) {
      const end = side < 0 ? front : lookoutEnd
      const start = axis + side * opening
      const last = side < 0 ? front : decks.town.front
      const steps = samples(opening, [[Math.abs(last - axis), 0.78]])
      if (side > 0) steps.push(...samples(last - axis, [[end - axis, 0.78]]).slice(1))
      const at = i => axis + side * steps[i]
      const postAt = start + side * 0.184,
        lampAt = end - side * 0.184
      const clearance = [...trunks.map(z => [z, 0.325]), ...lampSites.map(z => [z, 0.051])]
      const foot = z => heightAt(edge + 0.21, z) - 0.064
      // Sloping batter, recessed joints, four separate bevels on every block.
      const point = (z, t, relief = 0) => [edge + 0.263 - 0.21 * t + relief, mix(foot(z), top(z), t), z]
      for (let j = 0; j < steps.length - 1; j++) {
        const a = at(j),
          b = at(j + 1)
        const stride = Math.abs(b - a)
        const grain = a >= decks.town.front ? extensions : r
        quad('#908488', point(a, 0), point(b, 0), point(b, 1), point(a, 1))
        quad('#998b80', point(a, 1), point(b, 1), [edge - 0.22, top(b), b], [edge - 0.22, top(a), a])
        const rows = Math.max(1, Math.round((top(a) - foot(a)) / 0.425))
        for (let k = 0; k < rows; k++) {
          const corners = (inset, relief) => {
            const z1 = mix(a, b, inset),
              z2 = mix(b, a, inset)
            const lo = (k + inset) / rows,
              hi = (k + 1 - inset) / rows
            return [point(z1, lo, relief), point(z2, lo, relief), point(z2, hi, relief), point(z1, hi, relief)]
          }
          const outer = corners(0.019, 0.005),
            inner = corners(0.115, 0.046 + grain() * 0.019)
          quad(pick(grain, stone), ...inner)
          const bevel = ['#ab948b', '#c1a693', '#f2dcc5', '#c6af9f']
          for (let m = 0; m < 4; m++) {
            const n = (m + 1) % 4
            quad(bevel[m], outer[m], outer[n], inner[n], inner[m])
          }
        }
        // A mitred coping follows the return exactly, with no wedge-shaped
        // openings between tilted stone caps.
        const cap = (z, s, dy) => [rail + s * 0.195, top(z) + dy, z]
        quad(cream, cap(a, -1, 0.054), cap(b, -1, 0.054), cap(b, 1, 0.054), cap(a, 1, 0.054))
        for (const s of sides) quad(cream, cap(a, s, -0.054), cap(b, s, -0.054), cap(b, s, 0.054), cap(a, s, 0.054))
        if (j === 0 || j === steps.length - 2) {
          const z = j === 0 ? a : b
          quad(cream, cap(z, -1, -0.054), cap(z, 1, -0.054), cap(z, 1, 0.054), cap(z, -1, 0.054))
          const join = top(z) - 0.054
          const t = (join - foot(z)) / (top(z) - foot(z))
          quad('#bea38e', point(z, 0), point(z, t), [edge - 0.22, join, z], [edge - 0.22, foot(z), z])
        }
        // Trim the ironwork around the living trunks, including the two
        // flowering cherries on the splayed returns of the crossing.
        const gap = clearance.find(([z, d]) => Math.abs(z - (a + b) / 2) < stride / 2 + d)
        const lo = j === 0 ? postAt : a,
          hi = j === steps.length - 2 ? lampAt : b
        const portions = gap
          ? [
              [lo, gap[0] - side * gap[1]],
              [gap[0] + side * gap[1], hi],
            ]
          : [[lo, hi]]
        for (const [u, v] of portions) {
          if ((v - u) * side <= 0) continue
          for (const [height, radius] of [
            [0.193, 0.025],
            [0.853, 0.022],
            [0.954, 0.044],
          ]) {
            rod(g, ink, rail, top(u) + height, u, rail, top(v) + height, v, radius)
          }
        }
        for (let n = 0; n < 4; n++) {
          const z = mix(a, b, n / 4)
          if (
            Math.abs(z - start) < 0.38 ||
            Math.abs(z - end) < 0.38 ||
            clearance.some(([p, d]) => Math.abs(p - z) < d + 0.062)
          )
            continue
          box(g, ink, rail, top(z) + 0.496, z, 0.032, 0.914, 0.033)
        }
        if (j > 0 && j % 3 === 0 && !clearance.some(([p, d]) => Math.abs(p - a) < d + 0.128)) {
          const z = a
          box(g, ink, rail, top(z) + 0.495, z, 0.092, 0.97, 0.092)
          box(g, brass, rail, top(z) + 0.948, z, 0.117, 0.127, 0.117)
          form(g, 'stone', brass, rail, top(z) + 1.078, z, 0.128, 0.173, 0.128)
        }
      }
      for (const z of [postAt, lampAt]) {
        const y = top(z)
        box(g, '#bea38e', edge - 0.05, y + 0.159, z, 0.387, 0.31, 0.36)
        box(g, cream, edge - 0.05, y + 0.336, z, 0.44, 0.083, 0.4)
      }
      lantern(g, edge - 0.05, top(lampAt) + 0.377, lampAt, 0.98, lights)
    }
  })
  for (const z of lampSites) lantern(g, rail, top(z) + 0.054, z, 0.98, lights)
  // Close the exposed vertical step between the two quay elevations.
  const high = heightAt(edge, front),
    low = heightAt(edge + 0.2, front)
  box(g, '#bfaa96', edge + 0.08, (high + sea) / 2 - 0.055, front, 0.39, high - sea + 0.06, 0.36)
  for (const y of [low - 0.098, high - 0.093]) box(g, cream, edge + 0.08, y, front, 0.434, 0.138, 0.411)
  box(g, cream, edge, high + 0.446, front - 0.05, 0.177, 0.957, 0.183)
  box(g, brass, edge, high + 0.919, front - 0.05, 0.228, 0.125, 0.232)
  const map = texture(512, 512, c => {
    const grain = seeded(4312)
    c.fillStyle = '#fbf7fa'
    c.fillRect(0, 0, 512, 512)
    for (let j = 0; j < 300; j++) {
      c.fillStyle = pick(grain, ['#7456700c', '#8b70400c', '#fff9ee30'])
      c.fillRect(grain() * 512, grain() * 512, grain() * 18, grain() ** 2 * 210)
    }
    for (let j = 0; j < 7700; j++) {
      c.fillStyle = j % 3 ? '#fff9ef40' : '#53474319'
      c.fillRect(grain() * 512, grain() * 512, grain() * 3, grain() * 4)
    }
  })
  map.wrapS = map.wrapT = T.RepeatWrapping
  wall.material.map = map
  const p = wall.geometry.attributes.position,
    uv = []
  for (let j = 0; j < p.count; j++) uv.push(p.getZ(j) * 0.55, p.getY(j) * 0.55)
  wall.geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
}

function crossingSignals(g) {
  const sign = texture(192, 192, c => {
    c.fillStyle = '#147294'
    c.fillRect(0, 0, 192, 192)
    c.fillStyle = '#fffbee'
    c.beginPath()
    c.moveTo(96, 8)
    c.lineTo(11, 159)
    c.lineTo(181, 159)
    c.fill()
    c.strokeStyle = '#24435a'
    c.lineWidth = 9
    c.lineCap = 'round'
    c.beginPath()
    c.moveTo(115, 68)
    c.lineTo(96, 101)
    c.lineTo(75, 132)
    c.moveTo(99, 101)
    c.lineTo(115, 117)
    c.lineTo(122, 133)
    c.moveTo(78, 88)
    c.lineTo(103, 79)
    c.lineTo(119, 93)
    c.stroke()
    c.fillStyle = '#24435a'
    c.beginPath()
    c.arc(120, 53, 9, 0, tau)
    c.fill()
    for (let j = 0; j < 6; j++) c.fillRect(42 + j * 19, 143, 11, 7)
  })
  const board = new T.MeshBasicMaterial({ map: sign })
  for (const s of sides) {
    const z = axis + s * (opening + 0.184),
      y = wallTop(z) + 0.377
    const p = group(g, edge - 0.05, y, z)
    cyl(p, ink, 0, 1.924, 0, 0.065, 3.874)
    for (const h of [0.36, 1.58, 2.96, 3.834]) cyl(p, brass, 0, h, 0, 0.097, 0.082)
    rod(p, ink, 0, 3.75, 0, 0, 3.75, -s * 2.93, 0.058)
    rod(p, ink, 0, 2.99, 0, 0, 3.75, -s * 1.781, 0.027)
    box(p, ink, 0, 3.557, -s * 2.426, 0.329, 0.454, 1.357)
    box(p, ink, 0, 1.956, 0, 0.136, 0.643, 0.624)
    for (const k of sides) {
      form(p, 'plane', board, k * 0.073, 1.956, 0, 0.57, 0.584, 1, 0, k * half)
      for (let j = -1; j <= 1; j++) {
        const dz = -s * 2.426 + j * k * 0.422
        cyl(p, '#1f2e3a', k * 0.169, 3.557, dz, 0.184, 0.096, 0, 0, half)
        cyl(p, ['#55f1ac', '#7c6441', '#813f43'][j + 1], k * 0.219, 3.557, dz, 0.146, 0.015, 0, 0, half)
      }
    }
  }
}

function foundations(groups) {
  for (const site of LANDMARKS) {
    if (!site.blocksWalk) continue
    const { x, z, w, d } = site
    const y = heightAt(x, z)
    const foot = group(groups[site.zone], x, y, z)
    box(foot, '#ad9583', 0, -0.079, 0, w + 0.55, 0.164, d + 0.55)
    box(foot, '#f8e8ca', 0, 0.008, 0, w + 0.42, 0.031, d + 0.42)
    for (const s of sides)
      for (const t of sides) {
        box(foot, '#d4ae75', s * (w / 2 + 0.1), 0.022, t * (d / 2 + 0.1), 0.22, 0.009, 0.22)
      }
  }
  // The nosing stands only 18 mm above the continuous walking surface.
  masonry(
    groups.town,
    'MuseumLimestoneStairs',
    quad => {
      for (const east of [true, false]) {
        const start = east ? 101.6 : 41.25,
          end = east ? 105 : 45
        const from = east ? 27 : 84,
          length = east ? 12.8 : 16.2
        const point = (t, u, lip) => {
          const a = mix(start, end, t),
            x = east ? a : from + u,
            z = east ? from + u : a
          return [x, heightAt(x, z) + lip, z]
        }
        for (let j = 0; j < 14; j++) {
          const a = j / 14,
            b = (j + 1) / 14
          for (let k = 0; k < 10; k++) {
            const lo = (k * length) / 10,
              hi = lo + length / 10 - 0.018
            quad(
              (j + k) % 3 ? '#f4dfbe' : '#f8e7cd',
              point(a, lo, 0.003),
              point(a, hi, 0.003),
              point(b, hi, 0.021),
              point(b, lo, 0.021),
            )
            quad('#b49272', point(b, lo, 0), point(b, hi, 0), point(b, hi, 0.021), point(b, lo, 0.021))
          }
        }
      }
    },
    false,
  )
}

// Each quay follows its actual bank, including the descending coastal road.
function quay(g, left, right, z, s, r, lights) {
  const n = Math.ceil((right - left) / 1.24)
  const px = j => mix(left, right, j / n),
    top = x => heightAt(x, z)
  const stones = ['#c6b29b', '#d1bfa5', '#bcae9e', '#c5b4a8', '#d5c5ac']
  masonry(
    g,
    'Quay',
    quad => {
      for (let j = 0; j < n; j++) {
        const a = px(j),
          b = px(j + 1)
        const point = (x, t, offset) => [x, mix(sea - 0.12, top(x) - 0.09, t), z + s * offset]
        quad('#887e7e', point(a, 0, 0), point(a, 1, 0), point(b, 1, 0), point(b, 0, 0))
        const rows = Math.ceil((top(a) - sea) / 0.52)
        for (let k = 0; k < rows; k++) {
          const lo = (k + 0.033) / rows,
            hi = (k + 0.972) / rows
          quad(
            k === 0 ? '#799892' : pick(r, stones),
            point(a + 0.013, lo, 0.016),
            point(a + 0.013, hi, 0.016),
            point(b - 0.013, hi, 0.016),
            point(b - 0.013, lo, 0.016),
          )
        }
        const h = top(a),
          k = top(b)
        box(
          g,
          cream,
          (a + b) / 2,
          (h + k) / 2 - 0.045,
          z,
          Math.hypot(b - a, k - h) - 0.01,
          0.126,
          0.286,
          0,
          0,
          Math.atan2(k - h, b - a),
        )
        for (const y of [0.33, 0.56, 0.9])
          rod(g, y === 0.9 ? brass : ink, a, h + y, z, b, k + y, z, y === 0.9 ? 0.049 : 0.028)
      }
      for (let j = 0; j <= n; j += 2) {
        const x = px(j),
          h = top(x)
        // The two fences terminate on the same pier at each bridge corner.
        if (Math.abs(Math.abs(x - bridgeX) - bridgeWidth / 2) < 0.001 || Math.abs(x - edge) < 0.21) continue
        box(g, '#c4ae91', x, h + 0.118, z, 0.307, 0.221, 0.29)
        box(g, '#efdfc4', x, h + 0.563, z, 0.178, 0.7, 0.174)
        box(g, cream, x, h + 0.932, z, 0.286, 0.092, 0.264)
        if (j % 14 === 6 && j < n - 1) lantern(g, x, h + 0.977, z, 0.789, lights)
      }
    },
    false,
  )
}

function tracks(g) {
  const rail = getLandmark('station').obstacles[0]
  for (const [a, b] of [
    [decks.station.left, rail.x - rail.w / 2],
    [rail.x + rail.w / 2, decks.station.right],
  ]) {
    const y = heightAt(a, rail.z)
    for (let x = a + 0.37; x < b; x += 0.775) {
      box(g, '#946b52', x, y + 0.099, rail.z, 0.29, 0.108, 2.71)
      for (const s of sides) box(g, ink, x, y + 0.156, rail.z + s * 0.785, 0.195, 0.051, 0.36)
    }
    for (const s of sides) {
      box(g, '#525d6a', (a + b) / 2, y + 0.201, rail.z + s * 0.785, b - a, 0.126, 0.129)
      box(g, '#a8bbc5', (a + b) / 2, y + 0.266, rail.z + s * 0.785, b - a, 0.01, 0.091)
    }
  }
}

function viaduct(g, lights) {
  const halfWidth = bridgeWidth / 2
  const zs = samples(back, [
    [mid, 0.12],
    [front, 0.12],
  ])
  const deck = texture(768, 1120, (c, w, h) => {
    c.save()
    c.scale(w / bridgeWidth, h / span)
    c.translate(halfWidth - bridgeX, -back)
    boulevard(c)
    c.restore()
    for (let z = 0; z < h; z += 40) {
      c.fillStyle = '#4558753b'
      c.fillRect(0, z, w, 2)
      c.fillStyle = '#fff4d52c'
      c.fillRect(0, z + 2, w, 2)
    }
    c.translate(w / 2, h / 2)
    c.rotate(PI / 4)
    for (const [color, size] of [
      ['#fff8dc', 131],
      ['#c89551', 115],
      ['#fff7d4', 91],
      ['#34788a', 62],
    ]) {
      c.fillStyle = color
      c.fillRect(-size / 2, -size / 2, size, size)
    }
  })
  const pavingMat = paving(g, 'CanalBridge', [bridgeX - halfWidth, bridgeX + halfWidth], zs, deck)
  const arch = z => 2.22 - 2.87 * (((z - mid) * 2) / span) ** 2
  masonry(g, 'CanalVault', quad => {
    for (let i = 0; i < zs.length - 1; i++) {
      const a = zs[i],
        b = zs[i + 1]
      const below = (s, z) => [bridgeX + s * halfWidth, arch(z), z]
      quad('#79757a', below(-1, a), below(-1, b), below(1, b), below(1, a))
      for (const s of sides) {
        const x = bridgeX + s * halfWidth
        const at = (z, y, o = 0) => [x + s * o, y, z]
        const h = heightAt(x, a),
          k = heightAt(x, b)
        quad('#ae8b71', at(a, h), at(b, k), below(s, b), below(s, a))
        quad('#ffedc9', at(a, h, 0.02), at(b, k, 0.02), at(b, k - 0.157, 0.02), at(a, h - 0.157, 0.02))
        quad(
          '#437486',
          at(a, h - 0.16, 0.024),
          at(b, k - 0.16, 0.024),
          at(b, k - 0.228, 0.024),
          at(a, h - 0.228, 0.024),
        )
      }
    }
    for (const s of sides) {
      const x = bridgeX + s * halfWidth
      // Radial joints frame the actual opening, leaving 2.7 m of clearance.
      for (let j = 0; j < 27; j++) {
        const p = (j, t) => {
          const z = back + (span * j) / 27
          return [x + s * 0.054, arch(z) + t * 0.298, z + (z - mid) * t * 0.054]
        }
        quad(
          j === 13 ? '#e2ae55' : j % 2 ? '#fde7c3' : '#efcfaa',
          p(j + 0.02, 0),
          p(j + 0.98, 0),
          p(j + 0.98, 1),
          p(j + 0.02, 1),
        )
      }
      for (const t of sides) {
        const z = t === 1 ? front : back
        const h = heightAt(x, z)
        box(g, '#d2b69a', x - s * 0.134, (h + sea) / 2 - 0.067, z - t * 0.167, 0.83, h - sea + 0.104, 0.86)
        for (const y of [sea + 0.146, h - 0.209]) box(g, cream, x - s * 0.134, y, z - t * 0.167, 0.948, 0.178, 1.013)
      }
    }
  })
  const posts = samples(bridge.north.z, [
    [back, 0.5],
    [front, 0.62],
    [bridge.south.z, 0.5],
  ])
  const n = posts.length - 1
  for (const s of sides) {
    const x = bridgeX + s * (halfWidth - 0.1)
    for (let j = 0; j <= n; j++) {
      const z = posts[j],
        h = heightAt(x, z)
      if (j === 0 || j === n) {
        box(g, '#bca489', x, h + 0.376, z, 0.463, 0.769, 0.467)
        for (const y of [0.126, 0.772]) box(g, cream, x, h + y, z, 0.514, 0.18, 0.521)
        lantern(g, x, h + 0.858, z, 0.985, lights)
      } else if (z === back || z === front) {
        box(g, cream, x, h + 0.47, z, 0.248, 1.016, 0.23)
        // The plinth wraps around both faces of the 286 mm quay coping.
        box(g, '#c4ae91', x, h + 0.1, z, 0.292, 0.24, 0.31)
        box(g, brass, x, h + 0.991, z, 0.287, 0.156, 0.265)
        form(g, 'stone', cream, x, h + 1.17, z, 0.193, 0.234, 0.193)
      } else {
        const pier = j > 3 && j < n - 3 && (j - 3) % 3 === 0
        box(g, pier ? cream : ink, x, h + 0.469, z, pier ? 0.183 : 0.065, 1.013, pier ? 0.184 : 0.068)
        if (pier) {
          box(g, brass, x, h + 1.014, z, 0.203, 0.13, 0.203)
          form(g, 'stone', cream, x, h + 1.17, z, 0.19, 0.236, 0.19)
        }
      }
      if (j === n) continue
      const b = posts[j + 1],
        k = heightAt(x, b)
      for (const [color, y, rad] of [
        [blue, 0.074, 0.089],
        [ink, 0.292, 0.035],
        [ink, 0.831, 0.026],
        [brass, 0.985, 0.064],
      ]) {
        rod(g, color, x, h + y, z, x, k + y, b, rad)
      }
      const y = (h + k) / 2 + 0.56
      for (const side of sides) {
        rod(g, blue, x, h + 0.56, z, x, y + side * 0.24, (b + z) / 2, 0.022)
        rod(g, blue, x, k + 0.56, b, x, y + side * 0.24, (b + z) / 2, 0.022)
      }
    }
  }
  return pavingMat
}

function bench(g, x, y, z, yaw = 0) {
  const p = group(g, x, y, z, yaw)
  for (const s of sides) {
    for (const t of sides) box(p, ink, s * 0.96, 0.312, t * 0.214, 0.097, 0.643, 0.093)
    box(p, ink, s * 0.96, 0.851, -0.289, 0.095, 0.88, 0.086, -0.168)
    box(p, ink, s * 0.96, 0.804, 0, 0.081, 0.072, 0.626)
    box(p, ink, s * 0.96, 0.68, 0.247, 0.076, 0.274, 0.079)
  }
  for (let i = 0; i < 3; i++) {
    box(p, '#b26c48', 0, 0.568, -0.198 + i * 0.205, 2.575, 0.089, 0.181)
    box(p, '#cf8a57', 0, 0.871 + 0.163 * i, -0.29 - 0.027 * i, 2.575, 0.134, 0.079, -0.168)
    for (const s of sides) box(p, brass, s * 0.956, 0.872 + 0.163 * i, -0.249 - 0.027 * i, 0.036, 0.038, 0.016)
  }
}

function busStop(g) {
  const { x, z } = getLandmark('stop').obstacles[3]
  const stop = group(g, x, heightAt(x, z), z)
  stop.name = 'SeasideShelter'
  bench(stop, 0, 0, 0.03)
  const glass = new T.MeshPhongMaterial({ color: '#7cbcca', opacity: 0.52, transparent: true, depthWrite: false })
  box(stop, glass, 0, 1.583, -0.387, 2.82, 2.81, 0.048)
  for (const y of [0.174, 1.463, 1.561, 2.913])
    box(stop, y > 1 && y < 2 ? '#d89c54' : blue, 0, y, -0.38, 2.875, 0.065, 0.085)
  for (const s of sides) {
    box(stop, blue, s * 1.36, 1.522, -0.35, 0.132, 3.04, 0.14)
    rod(stop, ink, s * 1.36, 2.27, -0.35, s * 1.36, 2.979, 0.91, 0.061)
    box(stop, '#397385', 0, 3.251, 0.32 + s * 0.607, 3.71, 0.127, 1.334, s * 0.313)
    for (let j = -6; j <= 6; j++) box(stop, '#79b5b8', j * 0.28, 3.326, 0.32 + s * 0.607, 0.047, 0.056, 1.33, s * 0.313)
  }
  box(stop, brass, 0, 3.474, 0.32, 3.776, 0.086, 0.146)
  for (let j = -4; j <= 4; j++) {
    box(stop, '#e5ac53', j * 0.428, 0.014, 1.55, 0.386, 0.025, 0.352)
    cyl(stop, '#ffd99f', j * 0.4, 2.836, 1.346, 0.106, 0.314)
    for (const y of [2.697, 2.978]) cyl(stop, '#a45a47', j * 0.4, y, 1.346, 0.12, 0.057)
  }
  const timetable = texture(256, 384, c => {
    c.fillStyle = '#fff5dd'
    c.fillRect(0, 0, 256, 384)
    c.fillStyle = '#24677b'
    c.fillRect(7, 7, 242, 78)
    c.fillStyle = '#fff9ed'
    c.font = 'bold 32px sans-serif'
    c.fillText('02  海滨线', 28, 56)
    for (let j = 0; j < 8; j++) {
      c.fillStyle = j === 3 ? '#e77564' : '#428b95'
      c.beginPath()
      c.arc(39, 117 + j * 32, j === 3 ? 10 : 6, 0, tau)
      c.fill()
      c.fillRect(65, 114 + j * 32, 95 + (j % 3) * 21, 6)
      c.fillRect(206, 114 + j * 32, 21, 6)
    }
    c.fillRect(38, 116, 3, 225)
  })
  form(stop, 'plane', new T.MeshBasicMaterial({ map: timetable }), 0.849, 2.153, -0.344, 0.77, 1.16)
}

// Paint small sprays on the outside of three-dimensional crowns. Each leaf is
// a brush mark; the whole spray is a single cutout, including in the shadow map.
function botanicalPaint() {
  function foliageMap(blossom, solid) {
    return texture(solid ? 512 : 256, 256, (c, w, h) => {
      const r = seeded(blossom ? 516 : 327)
      function dab(x, y, a, b, angle, color) {
        c.fillStyle = color
        c.beginPath()
        c.ellipse(x, y, a, b, angle, 0, tau)
        c.fill()
      }
      if (solid) {
        c.fillStyle = '#eae6ed'
        c.fillRect(0, 0, w, h)
      }
      for (let i = 0; i < (solid ? 590 : 139); i++) {
        const a = r() * tau,
          d = 107 * Math.sqrt(r())
        const x = solid ? w * r() : 128 + Math.cos(a) * d,
          y = solid ? h * r() : 128 + Math.sin(a) * d
        const size = (solid ? 0.77 : 1.31) * (0.46 + 0.74 * r())
        const tone = pick(r, ['#e4ddef', '#fffaf8', '#d6d4e4', '#fcf8fc', '#ffffff', '#eeedeb'])
        if (blossom) {
          for (let j = 0; j < 5; j++) {
            const b = a + (j * tau) / 5
            dab(x + 6 * size * Math.cos(b), y + 6 * size * Math.sin(b), 6.76 * size, 4.85 * size, b, tone)
          }
          dab(x, y, 2.4 * size, 2.4 * size, 0, '#ffcda6')
        } else dab(x, y, size * 14, size * 6, a, tone)
      }
    })
  }
  const racemeMap = texture(144, 512, c => {
    const r = seeded(3531)
    c.strokeStyle = '#816ba4'
    c.lineWidth = 3
    c.beginPath()
    c.moveTo(72, 0)
    c.bezierCurveTo(64, 141, 81, 305, 72, 498)
    c.stroke()
    const colors = ['#7552aa', '#9871ce', '#ba8cea', '#c7a8f6', '#e1bdfb', '#f5dbff', '#fff0f8']
    // Translucent-looking calyces and pale pairs of wings, smaller at the tip.
    for (let j = 0; j < 96; j++) {
      const u = j / 96,
        sign = j % 2 ? 1 : -1
      const size = (1.29 - 0.74 * u) * (0.69 + 0.52 * r())
      const x = 72 + sign * (0.04 + r() * 0.96) * (48 - 42 * u) + 5 * Math.sin(11 * u)
      const y = 7 + u * 486
      const tone = Math.floor(0.3 + 2.98 * u + 1.74 * r())
      for (const [dx, dy, w, h, a, k] of [
        [0, 0, 11, 18, -0.42, 0],
        [7, -4, 8, 13, -0.61, 1],
        [-6, -7, 8, 12, 0.67, 2],
      ]) {
        c.fillStyle = colors[tone + k]
        c.beginPath()
        c.ellipse(x + sign * dx * size, y + dy * size, w * size, h * size, sign * a, 0, tau)
        c.fill()
      }
    }
  })
  const cutout = map => new T.MeshLambertMaterial({ map, side: T.DoubleSide, alphaTest: 0.33 })
  const crown = blossom => new T.MeshLambertMaterial({ map: foliageMap(blossom, true) })
  const bough = new T.SphereGeometry(0.5, 9, 6)
  const p = bough.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i)
    const scale = 1 + 0.093 * Math.sin(16 * x + 12 * z + 5 * y) + 0.078 * Math.cos(10 * y - 8 * z)
    p.setXYZ(i, x * scale, y * scale, z * scale)
  }
  bough.computeVertexNormals()
  const raceme = new T.PlaneGeometry(1, 1, 1, 9)
  const q = raceme.attributes.position
  for (let j = 0; j < q.count; j++) {
    const u = 0.5 - q.getY(j)
    q.setXYZ(j, q.getX(j) + 0.066 * Math.sin(u * 6), q.getY(j), u * 0.055)
  }
  const bloom = crown(true),
    green = crown(false)
  function finish(tree, blossom) {
    batchPaint(tree)
    const foliage = tree.children.find(m => m.geometry === bough)
    foliage.material = blossom ? bloom : green
    return tree
  }
  return {
    bough,
    finish,
    leaf: cutout(foliageMap(false, false)),
    cherry: cutout(foliageMap(true, false)),
    flower: cutout(racemeMap),
    raceme,
    spray: new T.PlaneGeometry(),
  }
}

function cuttings(g, shape, mat, count, paint) {
  const pieces = new T.InstancedMesh(shape, mat, count)
  pieces.castShadow = pieces.receiveShadow = true
  const transform = new T.Object3D(),
    tint = new T.Color()
  let i = 0
  paint((color, x, y, z, w, h, tilt, yaw, turn) => {
    transform.position.set(x, y, z)
    transform.rotation.set(tilt, yaw, turn, 'YXZ')
    transform.scale.set(w, h, w)
    transform.updateMatrix()
    pieces.setMatrixAt(i, transform.matrix)
    pieces.setColorAt(i++, tint.set(color))
  })
  pieces.count = i
  g.add(pieces)
}

function courtyardTree(g, r, paint, x, z, size, blossom, dx = 0, dz = 0) {
  const tree = group(g, x, heightAt(x, z), z)
  tree.name = blossom ? 'FloweringCherry' : 'Camphor'
  tree.scale.setScalar(size)
  const bark = blossom ? '#764f4c' : '#826045'
  const palette = blossom
    ? ['#db8ca6', '#faa7bd', '#ffbacc', '#ffd6dd', '#fff0e6']
    : ['#65926f', '#79aa64', '#91c170', '#b1d176', '#e0ed96']
  // Leave trunk centres on the navigation footprints. Lean only at the fork,
  // especially the tree looking down on the west pillar of the purple gate.
  const u = dx / size,
    w = dz / size
  const angle = r() * tau
  const roots = Math.abs(x - edge) < 0.55 ? 0 : 4
  rod(tree, bark, 0, roots ? -0.12 : 0.23, 0, 0, 1.32, 0, roots ? 0.177 : 0.107)
  rod(tree, bark, 0, 1.16, 0, u * 0.53, 2.08, w * 0.53, 0.134)
  for (let j = 0; j < roots; j++) {
    const a = angle + j * half
    rod(tree, bark, 0, 0.41, 0, 0.309 * Math.sin(a), -0.043, 0.309 * Math.cos(a), 0.093)
  }
  cuttings(tree, paint.spray, blossom ? paint.cherry : paint.leaf, 160, stamp => {
    for (let j = 0; j < 10; j++) {
      const a = angle + j * 2.4
      const spread = (j < 6 ? 1 : 0.46) * (0.88 + 0.2 * r())
      const cx = u + spread * Math.cos(a),
        cz = w + spread * Math.sin(a)
      const y = (j < 6 ? 2.35 : 3.23) + 0.612 * r(),
        d = 1.42 + 0.54 * r()
      const base = j < 6 ? 0 : 1
      const mx = mix(0, cx, 0.58),
        mz = mix(0, cz, 0.58)
      rod(tree, bark, 0, 1.173 + j * 0.04, 0, mx, 1.96, mz, 0.089)
      rod(tree, bark, mx, 1.96, mz, cx, y, cz, 0.054)
      form(tree, paint.bough, palette[base + (j % 2)], cx, y, cz, d, 0.76 * d, d)
      for (let k = 0; k < 2; k++) {
        const b = a + PI * k
        const t = d * (0.438 + 0.18 * r())
        form(
          tree,
          paint.bough,
          palette[base + 1 + (k % 2)],
          cx + d * 0.317 * Math.cos(b),
          y + 0.29 * d,
          cz + d * 0.317 * Math.sin(b),
          t,
          0.71 * t,
          t,
        )
      }
      for (let k = 0; k < 16; k++) {
        const yaw = k * 2.4 + a
        const tilt = k < 9 ? -0.42 + 0.99 * r() : 0.56 + 0.822 * r()
        const rad = d * 0.537 * Math.cos(tilt),
          scale = 0.722 + r() * 0.661
        const color = palette[base + (k < 9 ? 1 : 2) + Math.floor(r() * 2)]
        stamp(
          color,
          cx + rad * Math.sin(yaw),
          y + 0.553 * d * Math.sin(tilt),
          cz + rad * Math.cos(yaw),
          scale,
          0.88 * scale,
          -tilt,
          yaw,
          r() * PI,
        )
      }
    }
  })
  return paint.finish(tree, blossom)
}

function wisteria(g, r, paint, z, scale) {
  const x = edge - 0.09
  const tree = group(g, x, heightAt(edge - 0.21, z) + 0.103, z)
  tree.name = 'Wisteria'
  tree.scale.setScalar(scale)
  const bark = '#594750'
  const leaves = ['#617c65', '#76955b', '#97b077', '#9eb475']
  const purple = ['#9882c1', '#ae95d8', '#cbb0eb', '#e1c1f2', '#e8cdff']
  rod(tree, bark, 0, 0.203, 0, 0.084, 1.18, -0.066, 0.136)
  rod(tree, bark, 0.084, 1.13, -0.066, 0.54, 2.22, 0.064, 0.158)
  rod(tree, '#765460', 0, 0.203, 0.086, -0.084, 1.38, 0.07, 0.078)
  rod(tree, '#765460', -0.084, 1.38, 0.07, 0.55, 2.115, 0.155, 0.073)
  const tassels = []
  cuttings(tree, paint.spray, paint.cherry, 168, stamp => {
    for (let j = 0; j < 14; j++) {
      const a = j * 2.4,
        rad = Math.sqrt((j + 0.5) / 14)
      const u = 0.72 + 1.97 * rad * Math.cos(a)
      const v = (Math.abs(u) < 1.16 ? 1.57 : 2.72) * rad * Math.sin(a)
      const h = 3.69 - 0.65 * rad + 0.56 * r()
      const size = 1.41 + r() * 0.65
      rod(tree, bark, 0.46, 2.04, 0.064, u * 0.73, 2.74, v * 0.54, 0.096)
      rod(tree, bark, u * 0.73, 2.74, v * 0.54, u, h, v, 0.066)
      form(tree, paint.bough, pick(r, j % 4 ? purple : leaves), u, h, v, size, 0.687 * size, size)
      for (let k = 0; k < 12; k++) {
        const yaw = k * 2.4 + a
        const hh = h + 0.18 * Math.sin(k * 2.54)
        const dx = u + Math.sin(yaw) * size * 0.362,
          dz = v + Math.cos(yaw) * size * 0.363
        const tint = pick(r, purple)
        if (k % 3 === 0) form(tree, paint.bough, tint, dx, hh, dz, 0.867, 0.798, 0.842)
        stamp(k % 5 ? tint : pick(r, leaves), dx, hh + 0.462, dz, 1.385, 1.271, -r() * 1.38, yaw, 0.18 * r())
        const top = hh + 0.018
        // Longest racemes spill over the face. Keep both walking sides clear.
        const nearLamp = Math.abs(dx * scale) < 0.7 && wallLights.some(p => Math.abs(p - z - dz * scale) < 0.63)
        const nearCable = Math.abs(dx * scale - 1.36) < 0.39
        let lower = dx < 0.49 ? 1.5 : dx < 1.02 ? -0.48 : 0.18
        if (nearCable) lower = (5.52 - tree.position.y) / scale
        if (nearLamp) lower = top
        const drop = Math.min(1.23 + 2.78 * r() ** 1.76, top - lower - 0.56 * r())
        tassels.push([dx, top - drop / 2, dz, 0.286 + 0.218 * r(), drop, yaw])
      }
    }
  })
  cuttings(tree, paint.raceme, paint.flower, tassels.length * 2, stamp => {
    for (const [x, y, z, w, h, a] of tassels) {
      const color = pick(r, ['#f6eaff', '#ffffff', '#f2f3ff', '#fff2fd'])
      if (h <= 0.2) continue
      for (const yaw of [a, a + half]) stamp(color, x, y, z, w, h, 0.031 * Math.sin(a), yaw, 0.04 * Math.cos(a))
    }
  })
  return paint.finish(tree, true)
}

function floweringLedge(g, paint, lights) {
  const r = seeded(5398)
  const green = ['#517659', '#4e7650', '#72a178', '#8ca36a', '#b1ce73']
  const ivy = []
  const trailing = []
  const clusters = [
    -22.1, -16.02, -10.39, -7.9, -2.27, 2.03, 21.86, 25.5, 30.59, 34.47, 38.9, 43.49, 46.13, 50.25, 54.97, 58.2,
  ]
  for (const at of clusters) {
    const count = 2 + Math.floor(4 * r()),
      reach = 0.62 + 0.444 * r()
    for (let j = -count; j <= count; j++) {
      const z = at + j * (0.143 + r() * 0.062)
      const y = wallTop(z) + 0.054
      const d = Math.min(
        y - heightAt(edge + 0.4, z) - 0.16,
        (1.49 - 0.142 * Math.abs(j)) * reach * (0.36 + 0.686 * r()),
      )
      const x = edge + 0.087
      const a = Math.sin(at + j) * 0.226
      form(g, 'stone', pick(r, green), x, y + 0.074 * r(), z, 0.398, 0.166 + 0.184 * r(), 0.386)
      const point = t => [x + 0.119 + t * 0.183, y - t * d, z + 0.044 * Math.cos(t * 17 + j) + a * t]
      for (let k = 0; k < 6; k++) {
        const u = k / 6
        const p = point(u),
          q = point((k + 1) / 6)
        rod(g, '#668052', ...p, ...q, 0.01)
        const width = (0.19 + 0.116 * r()) * (1 - u * 0.48)
        ivy.push([
          pick(r, green),
          p[0],
          p[1],
          p[2],
          width,
          width * 1.15,
          r() * 0.41,
          half + r() * 0.84 - 0.42,
          r() * PI,
        ])
      }
      if (r() < 0.32) trailing.push([x + 0.269, y, z + 0.11, 0.24 + 0.722 * r()])
    }
  }
  cuttings(g, paint.spray, paint.leaf, ivy.length, stamp => {
    for (const leaf of ivy) stamp(...leaf)
  })
  cuttings(g, paint.raceme, paint.flower, trailing.length, stamp => {
    for (const [x, y, z, d] of trailing) stamp('#faf5ff', x, y - d / 2, z, 0.242, d, 0.062, half, 0.063)
  })
  // Root the trunks in low stone troughs and terminate the ironwork on
  // either side. The cable support shares a jamb, not the tree trunk.
  for (const z of [...vines, ...cherries]) {
    const h = wallTop(z)
    box(g, '#bca28c', railX, h + 0.123, z, 0.422, 0.274, 0.579)
    box(g, cream, railX, h + 0.276, z, 0.474, 0.082, 0.598)
    box(g, '#75634a', railX, h + 0.312, z, 0.363, 0.042, 0.494)
    for (const s of sides) {
      const at = z + s * 0.325,
        k = wallTop(at)
      box(g, ink, railX, k + 0.515, at, 0.089, 0.962, 0.092)
      box(g, brass, railX, k + 0.961, at, 0.115, 0.124, 0.124)
    }
  }
  // Small paper lanterns follow the sag of a cord under the outer branches.
  for (const row of [vines.slice(0, 5), vines.slice(5)]) {
    const line = row.map(z => z + 0.325)
    for (const z of line) {
      cyl(g, ink, railX, 4.512, z, 0.049, 1.23)
      cyl(g, brass, railX, 5.118, z, 0.083, 0.095)
      rod(g, ink, railX, 4.4, z, edge + 1.27, 5.28, z, 0.038)
      rod(g, ink, railX, 4.976, z, edge + 1.27, 5.28, z, 0.029)
    }
    for (let j = 0; j < line.length - 1; j++) {
      const a = line[j],
        b = line[j + 1]
      const point = t => [edge + 1.27, 5.28 - 1.62 * t * (1 - t), mix(a, b, t)]
      for (let i = 0; i < 12; i++) rod(g, ink, ...point(i / 12), ...point((i + 1) / 12), 0.014)
      for (const t of [0.325, 0.53, 0.735]) {
        const [x, y, z] = point(t)
        const c = t === 0.53 ? '#f28a64' : '#ffdf9f'
        cyl(g, ink, x, y - 0.068, z, 0.018, 0.144)
        form(g, 'fruit', c, x, y - 0.311, z, 0.289, 0.403, 0.284)
        for (const h of [0.148, 0.478]) cyl(g, '#ad6549', x, y - h, z, 0.097, 0.039)
        for (let k = 0; k < 5; k++) {
          const angle = (tau * k) / 5
          form(
            g,
            'stone',
            '#c15c58',
            x + 0.138,
            y - 0.312 + 0.041 * Math.sin(angle),
            z + 0.041 * Math.cos(angle),
            0.014,
            0.043,
            0.045,
          )
        }
        lights.push([x, y - 0.312, z])
      }
    }
  }
  batchPaint(g)
}

function grove(groups, r, lights) {
  const paint = botanicalPaint()
  floweringLedge(group(groups.campus), paint, lights)
  const trees = []
  for (const [zone, g] of Object.entries(groups)) {
    for (const { x, z } of ZONES[zone].trees) {
      const pink =
        (x > 0 && Math.abs(z - axis) < 10) ||
        (z === 18 && x > -36) ||
        (x === 89 && z < 0) ||
        (zone === 'station' && z > -50)
      const size = (zone === 'station' ? 0.89 : 1.02) + 0.275 * r()
      const dx = x === -83 && z < -9 ? 0.85 : 0
      const dz = x === 94 && z === 24 ? -1.21 : 0
      trees.push(courtyardTree(g, r, paint, x, z, size, pink, dx, dz))
    }
  }
  for (const [x, z, s] of ZONES.town.park.cherry) {
    const dx = x === 70 ? 0.91 : 0
    const dz = x === 56 ? -1.96 : x === 61 ? -0.92 : 0
    trees.push(courtyardTree(groups.town, r, paint, x, z, s, true, dx, dz))
  }
  for (const z of cherries) {
    trees.push(courtyardTree(groups.campus, r, paint, edge - 0.08, z, 1.43, true, -1.38, Math.sign(z - axis) * 0.34))
  }
  for (const z of vines) {
    trees.push(wisteria(groups.campus, r, paint, z, 0.945 + 0.162 * r()))
  }
  return trees
}

// Beyond the navigation bounds the straight tiled walks give way to headlands.
const shoreline = z => 122 + 1.43 * Math.sin(z * 0.144) + 0.89 * Math.sin(z * 0.29 + 0.73)
const headland = x => 72 + 3.1 * Math.sin(x * 0.097) + 1.7 * Math.sin(x * 0.18) + 4 * step(118, 139, -x)
const northCape = z =>
  89 + step(-back, 65, -z) * (6 + 1.34 * Math.sin(0.18 * z) + 0.64 * Math.cos(0.342 * z) - 37 * step(81, 155, -z))

function beach(root, r) {
  const g = group(root)
  g.name = 'WhiteSandCape'
  const { right } = decks.town
  masonry(
    g,
    'BeachAndCliffs',
    quad => {
      const xs = samples(decks.campus.left, [
        [edge, 1.13],
        [edge + 0.2, 0.02],
        [turningBay.left, 1.13],
        [turningBay.right, 1.15],
        [48, 1.13],
        [53, 0.4],
        [85, 1.13],
        [90, 0.32],
        [106, 1.13],
        [right, 0.97],
      ])
      const top = (x, z, y = 0) => [x, heightAt(x, z) + y, z]
      for (let j = 0; j < xs.length - 1; j++) {
        const a = xs[j],
          b = xs[j + 1]
        const start = b <= edge ? decks.campus.front : decks.town.front
        const color = b <= edge ? '#aacd89' : b < 106 ? '#c3d59c' : '#fff4d8'
        const outer = x => [x, heightAt(x, start), headland(x) - 2.8]
        const toe = x => [x, sea - 0.073, headland(x)]
        const grass = b < 106 ? '#9fbe80' : color
        // Reserve the footprint of the turning bay instead of floating a
        // second rectangle just above the grass and path.
        const bay = a >= turningBay.left && b <= turningBay.right
        if (!bay) {
          for (const [u, v, tone] of [
            [0, 1.6, color],
            [1.6, 1.87, '#c7ad81'],
            [1.87, 4.63, cream],
            [4.63, 4.9, '#c7ad81'],
          ]) {
            quad(b > 110 ? color : tone, top(a, start + u), top(b, start + u), top(b, start + v), top(a, start + v))
          }
        }
        const lawn = bay ? turningBay.front : start + 4.9
        quad(grass, top(a, lawn), top(b, lawn), outer(b), outer(a))
        quad(b < 106 ? pick(r, ['#999487', '#9c968a', '#a79d91']) : '#efd4a8', outer(a), outer(b), toe(b), toe(a))
        if (a < 106 && b - a > 0.3) {
          const x = (a + b) / 2,
            y = heightAt(x, start)
          const size = 1.44 + 1.83 * r()
          form(
            g,
            'stone',
            pick(r, ['#91968c', '#bfd0bc', '#858b8a']),
            x,
            sea + 0.11,
            headland(x) - 0.73,
            size,
            size * 0.66,
            2.83,
          )
          if (r() < 0.69)
            form(
              g,
              'stone',
              pick(r, ['#75a577', '#86b571', '#6a977a']),
              x,
              y - 0.08,
              headland(x) - 2.84,
              size * 1.36,
              0.58 + 1.21 * r(),
              1.84,
            )
        }
      }
      const end = headland(right) - 2.8
      const zs = samples(front, [[end, 0.65]])
      const at = (z, u) => [mix(right, shoreline(z), u), sea * u * u, z]
      for (let i = 0; i < zs.length - 1; i++) {
        const a = zs[i],
          b = zs[i + 1]
        for (const [u, w, c] of [
          [0, 0.61, '#fff4d8'],
          [0.61, 0.79, '#fff0ca'],
          [0.79, 1.14, '#ecd3ae'],
        ]) {
          quad(c, at(a, u), at(a, w), at(b, w), at(b, u))
        }
      }
      for (const [z, k] of [
        [front, 0],
        [end, 1],
      ]) {
        quad(
          '#ecdbb5',
          at(z, 0),
          at(z, 1.14),
          [shoreline(z), sea - 0.12, z + 2.8 * k],
          [right, sea - 0.12, z + 2.8 * k],
        )
      }
    },
    false,
  )
  masonry(g, 'PalmFronds', quad => {
    for (const { x, z } of ZONES.town.palms) {
      const yaw = r() * tau,
        height = 4.4 + r() * 2.2
      const lean = 0.49 + r() * 0.47
      const trunk = t => [x + Math.cos(yaw) * lean * t * t, height * t, z + Math.sin(yaw) * lean * t * t]
      for (let j = 0; j < 12; j++)
        rod(g, j % 2 ? '#bd8855' : '#a8744b', ...trunk(j / 12), ...trunk((j + 1) / 12), 0.204 - 0.007 * j)
      const [u, y, w] = trunk(1)
      for (let k = 0; k < 12; k++) {
        const a = yaw + k * 2.4,
          dx = Math.cos(a),
          dz = Math.sin(a)
        const len = 2.41 + r() * 0.998,
          droop = 1.48 + 1.12 * r()
        const p = (t, s) => {
          const width = (0.037 + 0.38 * Math.sin(t * PI)) * s
          return [
            u + len * t * dx - width * dz,
            y + t * (2.026 - droop * t) - Math.abs(width) * 0.543,
            w + len * t * dz + width * dx,
          ]
        }
        const leaf = pick(r, ['#6baf73', '#89bf65', '#58a77d', '#418c72'])
        for (let i = 0; i < 9; i++) {
          const lo = i / 9,
            hi = (i + 1) / 9
          for (const s of sides) quad(s < 0 ? leaf : '#78ba79', p(lo, 0), p(hi, 0), p(hi + 0.029, s), p(lo + 0.048, s))
        }
        if (k < 4) form(g, 'stone', '#aa713d', u + 0.19 * dx, y - 0.037, w + 0.19 * dz, 0.34, 0.496, 0.34)
      }
      for (let i = 0; i < 8; i++) {
        const a = (tau * i) / 8
        form(
          g,
          'stone',
          pick(r, ['#c6bfa4', '#fcdea3', '#e8c88d']),
          x + 0.47 * Math.cos(a),
          0.039,
          z + 0.48 * Math.sin(a),
          0.423,
          0.327,
          0.385,
        )
      }
    }
  })
  for (let i = 0; i < 67; i++) {
    const z = front + 0.45 + r() * 74
    if (z > -17 && z < 26 && i % 4 !== 0) continue
    const x = shoreline(z) + r() * 1.77 - 1.06
    const d = 0.5 + 1.39 * r()
    form(g, 'stone', pick(r, ['#9fa7a2', '#a6a294', '#b2a8a2']), x, sea, z, d, 0.34 + 0.7 * d, 0.792 * d)
  }
  for (const z of [-9, 9, 31]) {
    const x = 118.95
    const shade = group(g, x, sea * ((x - 118) / (shoreline(z) - 118)) ** 2, z)
    cyl(shade, cream, 0, 1.069, 0, 0.044, 2.256)
    for (let j = 0; j < 12; j++) {
      const a = (tau * j) / 12
      const c = j % 2 ? cream : z === 9 ? blue : '#e47761'
      form(shade, 'stone', c, 0.65 * Math.sin(a), 2.046, 0.65 * Math.cos(a), 0.824, 0.137, 1.456, 0.335, a)
    }
    cyl(shade, brass, 0, 2.32, 0, 0.073, 0.119)
  }
  batchPaint(g)
}

function coastalBus(parent, x, y, z) {
  const bus = group(parent, x, y, z)
  bus.name = 'CoastLine02'
  const paint = '#db615e',
    glass = '#4c7585'
  box(bus, ink, 0, 0.423, 0, 6.53, 0.387, 1.873)
  form(bus, 'soft', paint, 0, 0.847, 0, 6.892, 1.037, 2.236)
  form(bus, 'soft', cream, 0, 1.809, 0, 6.883, 1.506, 2.247)
  form(bus, 'soft', paint, 0, 2.612, 0, 6.761, 0.317, 2.18)
  box(bus, '#eee3d6', -0.61, 2.853, 0, 2.941, 0.244, 1.288)
  for (let j = -3; j <= 3; j++) box(bus, '#9a9da4', -0.61 + j * 0.35, 2.983, 0, 0.107, 0.034, 1.01)
  for (const s of sides) {
    for (let j = -3; j <= 3; j++) {
      box(bus, glass, j * 0.921, 1.871, s * 1.122, 0.825, 0.965, 0.048)
      box(bus, '#82aeb9', j * 0.921, 2.131, s * 1.151, 0.798, 0.298, 0.026)
    }
    box(bus, brass, 0, 1.226, s * 1.135, 6.602, 0.107, 0.064)
    for (const k of sides) {
      const px = k * 2.129
      cyl(bus, ink, px, 0.428, s * 1.064, 0.428, 0.211, half)
      cyl(bus, '#d9d3bd', px, 0.428, s * 1.194, 0.221, 0.063, half)
      box(bus, cream, s * 3.412, 0.782, k * 0.68, 0.135, 0.19, 0.267)
    }
    box(bus, glass, s * 3.418, 1.843, 0, 0.128, 1.087, 1.967)
    box(bus, ink, s * 3.477, 2.431, 0, 0.083, 0.264, 1.54)
    for (let i = -3; i <= 3; i++) box(bus, '#ffdb86', s * 3.531, 2.439, i * 0.159, 0.039, 0.098, 0.092)
    box(bus, '#d2cbc0', s * 3.45, 0.463, 0, 0.133, 0.172, 1.971)
  }
}

function foreshore(root, r) {
  const g = group(root)
  g.name = 'SouthPromenade'
  // The bus is parked in the turning bay beyond the southern navigation fence.
  const { left, right, back, front } = turningBay
  const w = right - left,
    d = front - back
  const asphalt = texture(w * 32, d * 32, c => {
    c.scale(32, 32)
    c.translate(-left, -back)
    for (const [u, v, tone] of [
      [0, 1.6, '#c3d59c'],
      [1.6, 4.9, '#c7ad81'],
      [1.87, 4.63, cream],
      [4.9, d, '#9fbe80'],
    ]) {
      c.fillStyle = tone
      c.fillRect(left, back + u, w, v - u)
    }
    c.lineCap = 'round'
    boulevard(c)
  })
  const y = heightAt(left, back)
  surface(g, new T.MeshLambertMaterial({ map: asphalt }), left + w / 2, y, back + d / 2, w, d).castShadow = false
  coastalBus(g, 36.5, y, 56.21)
  const shops = [6, 14, 68, 77, 96]
  for (let j = 0; j < 36; j++) {
    const x = -115 + j * 6.12 + r() * 1.5
    if ((x > -16 && x < 2) || (x > 17 && x < 46)) continue
    const base = x < edge ? 56 : 48
    const y = heightAt(x, base),
      z = base + 6.85 + r() * 1.71
    if ((x > 48 && x < 53) || (x > 85 && x < 90)) continue
    const shop = shops.find(u => Math.abs(x - u) < 2.52)
    const u = shop === undefined ? x : shop + Math.sign(x - shop) * 2.62
    hillsideTree(g, r, u, y, z, 2.75 + 1.58 * r())
    for (let k = 0; k < 5; k++) {
      form(
        g,
        'stone',
        pick(r, ['#9fb65e', '#80aa68', '#ffc5ce', '#efabac', '#87b382']),
        u - 1.3 + k * 0.71,
        y + 0.14,
        z + 0.639,
        1.016,
        0.614 + r() * 0.482,
        0.92,
      )
    }
  }
  for (const x of shops) {
    const z = 59.7,
      y = heightAt(x, z)
    const c = pick(r, ['#d27761', '#5e91a4', '#edaa4a'])
    box(g, '#d2b688', x, y - 0.044, z, 5.13, 0.162, 3.93)
    box(g, cream, x, y + 1.192, z, 4.26, 2.327, 2.74)
    for (let i = 0; i < 7; i++)
      box(g, i % 2 ? '#f6e8c7' : '#ebd7b7', x, y + 0.006, 53.21 + i * 0.71, 1.84, 0.039, 0.683)
    for (const s of sides) {
      box(g, '#637d89', x, y + 1.368, z + s * 1.372, 3.51, 1.259, 0.096)
      box(g, c, x, y + 2.566, z + s * 0.839, 4.99, 0.189, 1.982, 0.338 * s)
      for (let j = -4; j <= 4; j++)
        box(g, j % 2 ? cream : c, x + j * 0.475, y + 2.026, z + s * 1.746, 0.469, 0.142, 0.923, s * 0.389)
    }
    box(g, cream, x, y + 2.912, z, 5.09, 0.133, 0.292)
  }
  batchPaint(g)
}

function hillsideTree(g, r, x, y, z, h) {
  const leaves = pick(r, ['#87ad8c', '#94b680', '#76a484', '#80a798', '#8cad79'])
  box(g, '#896d58', x, y + h * 0.26, z, 0.317, h * 0.54, 0.31)
  form(g, 'stone', leaves, x, y + h * 0.689, z, h * 0.74, h * 0.918, h * 0.74)
  form(g, 'stone', '#b2cd89', x + h * 0.148, y + h * 0.853, z + h * 0.08, h * 0.511, h * 0.574, h * 0.54)
}

function cottage(g, r, x, y, z, orientation) {
  const row = group(g, x, y, z, orientation)
  const w = 6.7 + 3.83 * r(),
    d = 5.74 + 2.79 * r()
  const levels = r() > 0.27 ? 2 : 3
  const h = levels * (2.45 + 0.663 * r())
  const wall = pick(r, ['#dfd5c8', '#e5d8ae', '#f3e2ce', '#e9cdbf', '#d6ddd3', '#cddedf'])
  const roof = pick(r, ['#69959d', '#8fa4af', '#c18073', '#b18f85', '#688995', '#a5b9b7', '#ce9d7e'])
  box(row, wall, 0, h / 2, 0, w, h, d)
  box(row, '#b8aca0', 0, 0.2, 0, w + 0.42, 0.39, d + 0.31)
  box(row, cream, 0, h, 0, w + 0.285, 0.277, d + 0.369)
  if (r() < 0.78) {
    const rise = 1.34 + r() * 1.018
    for (const s of sides) {
      const slope = s * Math.atan2(rise, d / 2)
      box(row, roof, 0, h + rise * 0.5 + 0.092, (s * d) / 4, w + 0.95, 0.22, Math.hypot(rise, d / 2) + 0.75, slope)
    }
    box(row, roof, 0, h + rise * 0.52, 0, w + 0.1, rise, 0.147)
    box(row, '#f1d0a5', 0, h + rise + 0.163, 0, w + 1.12, 0.191, 0.236)
    if (r() > 0.46) box(row, wall, w * 0.262, h + 1.2, -d * 0.19, 0.771, 2.49, 0.876)
    // Close both gables. A shallow strip of glazing faces the valley.
    for (let k = 0; k < 5; k++) box(row, wall, 0, h + (rise * (k + 0.5)) / 5, 0, w, 0.201 * rise, d * (0.896 - 0.2 * k))
  } else {
    box(row, roof, 0, h + 0.145, 0, w - 0.391, 0.11, d - 0.334)
    box(row, wall, w * 0.201, h + 0.81, -0.962, w * 0.394, 1.26, 1.746)
    box(row, roof, w * 0.201, h + 1.462, -0.962, w * 0.421, 0.126, 1.82)
  }
  for (let j = 0; j < levels; j++) {
    const y = (h * (j + 0.57)) / levels
    for (const s of sides) {
      box(row, '#87a5ad', (s * w) / 2, y, 0, 0.053, 1.106, d - 1.79)
      box(row, '#8fabb5', 0, y, (s * d) / 2, w - 1.447, 1.161, 0.095)
      for (const t of sides) box(row, wall, t * w * 0.174, y, (s * d) / 2, 0.57, 1.243, 0.134)
    }
    if (j) {
      box(row, '#f8ead3', 0, y - 0.988, d / 2 + 0.189, w * 0.883, 0.181, 0.967)
      box(row, roof, 0, y - 0.513, d / 2 + 0.644, w * 0.853, 0.68, 0.121)
    }
  }
  box(row, '#567689', 0, 1.17, d / 2, 1.394, 2.34, 0.137)
  box(row, roof, 0, 2.461, d / 2 + 0.39, 2.28, 0.123, 1.127, 0.174)
}

function hillside(root, r) {
  const belt = group(root)
  belt.name = 'HarbourHills'
  // One row per contour. The quay is low and each row behind it steps up.
  function district(x1, x2, z1, z2, y, west = false) {
    const g = group(belt)
    const cx = (x1 + x2) / 2,
      cz = (z1 + z2) / 2
    const w = x2 - x1,
      d = z2 - z1
    const n = Math.max(1, Math.round((west ? d : w) / 15.8))
    const spacing = (west ? d : w) / n
    box(g, '#aca99e', cx, (y + sea) / 2 - 0.21, cz, w, y - sea + 0.416, d)
    box(g, '#b6ca9e', cx, y - 0.069, cz, w, 0.137, d)
    const road = west ? [x2 - 2.28, cz, 4.53, d] : [cx, z2 - 2.28, w, 4.53]
    for (const [color, width] of [
      ['#ede1ca', 0],
      ['#9faeb1', 1.763],
    ]) {
      box(
        g,
        color,
        road[0],
        y + (width ? 0.023 : 0.007),
        road[1],
        road[2] - (west ? width : 0),
        0.019,
        road[3] - (west ? 0 : width),
      )
    }
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) * spacing
      const x = west ? cx - 1 + r() * 0.89 : x1 + u
      const z = west ? z1 + u : cz - 1 + r() * 0.89
      const park = r() < 0.13
      if (!park) cottage(g, r, x, y, z, west ? half : 0)
      for (let j = 0; j < (park ? 5 : 2); j++) {
        const offset = j === 0 ? -spacing * 0.389 : park ? r() * 8 - 4 : spacing * 0.183
        const into = j === 1 ? 6.2 : r() * 6 - 3
        hillsideTree(g, r, x + (west ? into : offset), y, z + (west ? offset : into), 2.78 + 3.12 * r())
      }
    }
    batchPaint(g)
    g.traverse(m => {
      m.castShadow = false
    })
  }
  district(-186, decks.station.left, -62, back, 1.6)
  district(decks.station.right, 89, -62, back, 1.6)
  const northRows = [
    [-81, -62, 3.76, 89],
    [-102, -81, 6.96, 82],
    [-124, -102, 10.8, 68],
    [-145, -124, 14.3, 50],
  ]
  const westRows = [
    [-139, -118, 3.28],
    [-161, -139, 6.5],
    [-184, -161, 10.7],
  ]
  for (const [a, b, h, end] of northRows) {
    district(-184, end, a, b, h)
  }
  for (const [a, b, h] of westRows) {
    district(a, b, front, 68, h, true)
  }
  coastalBus(belt, 78.5, 1.6325, -39.28)
  // Faceted cedar ridges instead of a row of isolated cone mountains.
  masonry(
    belt,
    'DistantRidges',
    quad => {
      const shore = seeded(31228)
      // Join the stepped ends of the streets to the sea. Recede into the
      // lower terrace before each rise, so no ledge projects over open water.
      for (const west of [true, false]) {
        const rows = west ? westRows : northRows
        const [limit, , elevation] = rows.at(-1)
        const end = west ? 68 : northRows.at(-1)[3]
        const coast = west ? headland : northCape
        const pointAt = (u, h, offset) => (west ? [u, h, offset] : [offset, h, u])
        const foot = u => pointAt(u, sea - 0.073, coast(u))
        let start = west ? decks.campus.left : back
        let level = west ? heightAt(start, decks.campus.front) : 1.6
        let lip = west ? end : 89
        function skirt(to, height, edge) {
          const n = Math.ceil((start - to) / 1.7)
          const rim = t => pointAt(mix(start, to, t), mix(level, height, t), mix(lip, edge, t))
          for (let j = 0; j < n; j++) {
            const a = mix(start, to, j / n),
              b = mix(start, to, (j + 1) / n)
            quad(pick(shore, ['#95978a', '#989b8c', '#aaa394']), rim(j / n), rim((j + 1) / n), foot(b), foot(a))
            const u = (a + b) / 2
            const p = pointAt(u, sea + 0.12, coast(u) - 0.83)
            form(
              belt,
              'stone',
              pick(shore, ['#889585', '#abb4a3', '#99998b']),
              ...p,
              2.28 + shore(),
              1.3 + 1.6 * shore(),
              2.67 + shore(),
            )
          }
          start = to
          level = height
          lip = edge
        }
        if (west) {
          // Close the triangular return where the academy lawn runs farther
          // out than the street on the other side of the retaining wall.
          const lawn = headland(start) - 2.8
          const a = pointAt(start, level, lip)
          quad('#999487', a, pointAt(start, level, lawn), foot(start), a)
        } else skirt(northRows[0][1], level, lip)
        for (const [i, [low, high, y]] of rows.entries()) {
          skirt(high - 3, y, lip)
          skirt(low, y, west ? end : (northRows[i + 1]?.[3] ?? end))
        }
        for (let layer = 0; layer < 3; layer++) {
          const point = (i, k) => {
            // Include the two endpoints of the final rock slope verbatim.
            const index = i - (west ? 70 : 66)
            const u = index > 0 ? coast(limit) + (index - 1) * 4.33 : end + index * 4.33
            const f = 1 - Math.abs(k - 5) / 5
            const folds = 6 * Math.sin(u * 0.19 + layer) + 5 * Math.cos(u * 0.086)
            // Pin the first contour to the back of the last street. Let only
            // the ridges behind it meander, clear of all roofs and tree crowns.
            const depth = limit - layer * 37 - 10.7 * k + folds * Math.min(1, k / 2)
            const h =
              31 +
              layer * 7 +
              9.33 * Math.sin(u * 0.054 + 4 * layer) +
              3.88 * Math.sin(u * 0.193) +
              1.66 * Math.cos(u * 0.52)
            const hill = sea - 0.26 + h * f * (1 - step(end - 13, end + 11, u))
            const toe = index > 0 ? sea - 0.073 : west ? mix(1.6, elevation, step(back, front, u)) : elevation
            const y = layer ? hill : mix(toe, hill, step(0, 4, k))
            return west ? [depth, y, u] : [u, y, depth]
          }
          const palette = [
            ['#88a995', '#8eb2a1', '#99bc9e'],
            ['#80a5a9', '#8aa8b0', '#8db4bc'],
            ['#8eaabd', '#9bb9c3', '#a9c2d1'],
          ]
          for (let i = 0; i < 81; i++)
            for (let k = 0; k < 10; k++) {
              quad(pick(r, palette[layer]), point(i, k), point(i + 1, k), point(i + 1, k + 1), point(i, k + 1))
            }
        }
      }
    },
    false,
  )
  batchPaint(belt)
  belt.traverse(m => {
    m.castShadow = false
  })
}

function islands(root, r, lights) {
  const g = group(root)
  g.name = 'EastCapeLight'
  for (const [x, z, scale] of [
    [143, -22, 1],
    [158, 42, 1.42],
    [117, -79, 1.47],
    [202, -59, 2.1],
    [187, 12, 0.72],
    [76, -163, 1.8],
  ]) {
    const isle = group(g, x, sea, z)
    isle.scale.setScalar(scale)
    form(isle, 'pot', '#f7dab1', 0, 0.031, 0, 19.82, 0.658, 13)
    form(isle, 'fruit', '#8db572', 0, 0.55, 0, 16.8, 3.89, 10.28)
    for (let i = 0; i < 20; i++) {
      const a = (i * tau) / 20
      const d = 1.87 + r() * 2.53
      form(
        isle,
        'stone',
        pick(r, ['#8b9a98', '#a8aaa0', '#739298']),
        7.34 * Math.cos(a),
        0.197,
        4.68 * Math.sin(a),
        d,
        1.6 + r() * 2.1,
        d,
      )
    }
    for (let i = 0; i < 11; i++) {
      const x = -5.2 + i * 0.897
      form(
        isle,
        'stone',
        pick(r, ['#6c9d79', '#7cad7c', '#97b472']),
        x,
        1.44,
        -1.37 + r() * 1.48,
        3.84,
        2.61 + r() * 3.69,
        2.99,
      )
    }
    if (x !== 143) continue
    const light = group(isle, 3.37, 2.06, 1.43)
    for (let j = 0; j < 5; j++) {
      const radius = 1.756 - 0.141 * j
      form(
        light,
        new T.CylinderGeometry(radius - 0.14, radius, 1.976, 18),
        j % 2 ? '#db6657' : cream,
        0,
        0.985 + j * 1.97,
        0,
      )
      box(light, ink, 0, 1.31 + j * 1.97, radius - 0.036, 0.349, 0.701, 0.118)
    }
    cyl(light, ink, 0, 9.93, 0, 1.713, 0.274)
    cyl(light, '#ffdd7f', 0, 11, 0, 1.02, 1.86)
    for (let j = 0; j < 12; j++) {
      const a = (j * tau) / 12
      cyl(light, ink, 1.09 * Math.cos(a), 11, 1.09 * Math.sin(a), 0.064, 1.952)
      cyl(light, ink, 1.576 * Math.cos(a), 10.43, 1.576 * Math.sin(a), 0.037, 0.825)
      rod(
        light,
        ink,
        1.576 * Math.cos(a),
        10.851,
        1.576 * Math.sin(a),
        1.576 * Math.cos(a + PI / 6),
        10.851,
        1.576 * Math.sin(a + PI / 6),
        0.051,
      )
    }
    cyl(light, ink, 0, 11.962, 0, 1.433, 0.166)
    form(light, 'cone', '#bb5541', 0, 12.96, 0, 3.22, 1.97, 3.22)
    cyl(light, brass, 0, 14.254, 0, 0.084, 1.218)
    lights.push([x + 3.37, sea + 13.06, z + 1.43])
  }
  batchPaint(g)
}

function sailboats(root) {
  const boats = [
    [bridgeX, mid, 0, 1],
    [-78, mid, -0.24, 1.63],
    [-30, mid, 0.16, 1.49],
    [70, mid, -0.18, 1.51],
    [103, -45, 0.41, 1.83],
    [133, 8, -0.81, 1.85],
    [138, 42, 0.55, 2.4],
    [111, -61, 0.72, 1.52],
  ].map(([x, z, yaw, size], i) => {
    const sailboat = group(root, x, sea, z, yaw)
    sailboat.name = i === 0 ? 'CanalDinghy' : 'BaySloop'
    sailboat.scale.setScalar(size)
    const trim = ['#db6855', '#367e99', '#d89043'][i % 3]
    form(sailboat, 'pot', cream, 0, 0.084, 0, 2.36, 0.359, 0.91)
    form(sailboat, 'pot', trim, 0, 0.173, 0, 2.384, 0.113, 0.922)
    form(sailboat, 'cap', '#d89c65', 0, 0.261, 0, 2.083, 0.031, 0.795)
    cyl(sailboat, ink, 0, 1.242, 0, 0.024, 2.071)
    masonry(sailboat, 'CanvasSails', quad => {
      for (const s of sides) {
        const height = s > 0 ? 2.09 : 1.657
        for (let j = 0; j < 7; j++) {
          const p = (j, t) => {
            const u = j / 7
            return [s * (0.039 + u * 0.943 * (1 - 0.989 * t)), mix(0.36, height, t), Math.sin(PI * u) * 0.154 * (1 - t)]
          }
          quad(s > 0 ? '#fffbeb' : j < 2 ? cream : trim, p(j, 0), p(j + 1, 0), p(j + 1, 1), p(j, 1))
        }
        rod(sailboat, brass, 0, 0.354, 0, s * 1.012, 0.354, 0, 0.019)
      }
      quad(trim, [0, 2.31, 0], [-0.511, 2.226, 0.036], [-0.512, 2.213, 0.036], [0, 2.103, 0])
    })
    batchPaint(sailboat)
    return { sailboat, x, z }
  })
  return t => {
    for (let i = 0; i < boats.length; i++) {
      const { sailboat: b, x, z } = boats[i]
      b.position.x = x + (i === 0 ? 28 : 5.6) * Math.sin(t * 0.079 + i * 2.31)
      b.position.y = sea + 0.044 * Math.sin(t * 1.26 + i * 0.753)
      b.position.z = z + (i === 0 ? 0.19 : 0.51) * Math.sin(0.28 * t + i * 2.752)
      b.rotation.z = 0.052 * Math.sin(1.19 * t + i)
      b.rotation.x = 0.077 * Math.sin(1.41 * t + i * 3)
    }
    return boats[0].sailboat.position.x
  }
}

function seascape(root, air) {
  const sky = new T.ShaderMaterial({
    uniforms: air,
    side: T.BackSide,
    depthWrite: false,
    vertexShader: `
      varying vec3 direction;
      void main(){
        direction=position;
        vec4 clip=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
        gl_Position=clip.xyww;
      }
    `,
    fragmentShader: `
      varying vec3 direction;
      uniform vec3 sky, horizon;
      uniform float clock, evening, wet;
      float hash(vec2 p){return fract(sin(dot(p,vec2(91.17,23.76)))*13121.713);}
      float noise(vec2 p) {
        vec2 i=floor(p), f=fract(p);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
      }
      void main(){
        vec3 dir=normalize(direction);
        float h=max(0.,dir.y);
        vec3 c=mix(horizon,sky,smoothstep(-.012,.173,h));
        c=mix(c,sky*vec3(.36,.69,.97),smoothstep(.075,.49,h));
        vec2 p=dir.xz*1.68/(.13+h)+vec2(clock*.013,0.);
        float clouds=.64*noise(p)+.22*noise(2.43*p)+.14*noise(p*5.7);
        c=mix(c,mix(vec3(.99,.987,.96),horizon,wet*.86),smoothstep(.48,.72,clouds)*smoothstep(.027,.25,h)*.89);
        float sun=max(0.,dot(dir,normalize(vec3(1.,.152,-.18))));
        c+=vec3(1.,.61,.32)*(.47*pow(sun,64.)+pow(sun,3600.))*(1.-wet);
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
      }
    `,
  })
  const dome = new T.Mesh(new T.SphereGeometry(1, 28, 16), sky)
  dome.name = 'CoastalSky'
  dome.frustumCulled = false
  dome.renderOrder = -100
  root.add(dome)
  const water = new T.ShaderMaterial({
    uniforms: air,
    vertexShader: `
      varying vec2 p;
      void main(){
        vec4 world=modelMatrix*vec4(position,1.);
        p=world.xz;
        gl_Position=projectionMatrix*viewMatrix*world;
      }
    `,
    fragmentShader: `
      varying vec2 p;
      uniform vec3 horizon, deep, lagoon;
      uniform float clock, wet, evening, boat;
      float hash(vec2 id) {return fract(sin(dot(id,vec2(13.27,78.163)))*15137.73);}
      void main(){
        float t=clock;
        float coast=122.+1.43*sin(.144*p.y)+.89*sin(.29*p.y+.73);
        float cape=72.+3.1*sin(p.x*.097)+1.7*sin(p.x*.18)+4.*smoothstep(118.,139.,-p.x);
        float bluff=89.+smoothstep(${(-back).toFixed(1)},65.,-p.y)*(6.+1.34*sin(.18*p.y)+.64*cos(.342*p.y)-37.*smoothstep(81.,155.,-p.y));
        float south=length(max(vec2(p.x-coast,max(${front.toFixed(1)}-p.y,p.y-cape)),0.));
        float north=length(max(vec2(p.x-bluff,p.y+${(-back).toFixed(1)}),0.));
        float d=min(south,north);
        float swell=sin(p.x*.237+.19*p.y+t*.526)+.48*sin(.129*p.x-p.y*.35-t*.285);
        float bend=.5*sin(.81*p.x+t*.78)+.41*sin(.53*p.x-t*.42);
        float ripple=sin(2.76*p.y+bend+swell+t*1.15);
        float edge=d+.078*ripple+.049*sin(p.x*5.16+p.y*2.272+t);
        float surge=.88+.43*sin(t*.91+.77*swell);
        float foam=1.-smoothstep(.031,.34,edge);
        foam+=.33*(1.-smoothstep(.016,.133,abs(edge-surge-.17*bend)));
        float shallow=exp(-.155*d);
        vec3 c=mix(deep,lagoon,shallow);
        float channel=1.-smoothstep(82.,115.,p.x);
        float shadow=channel*(1.-smoothstep(0.,2.5,d))*.31;
        shadow+=.36*(1.-smoothstep(3.45,4.84,abs(p.x-23.35-.35*ripple)))*(1.-smoothstep(5.55,7.15,abs(p.y+31.5)));
        shadow+=.42*(1.-smoothstep(.22,1.02,length((p-vec2(boat,-31.5))*vec2(.6,1.4))));
        c*=1.-shadow+.047*swell+.037*ripple+.031*sin(p.y*6.+2.*bend+t*1.38);
        vec2 flow=vec2(p.x*.54+.13*t, p.y*1.43+.22*bend-.27*t);
        flow.x+=floor(flow.y)*.419+.19*swell;
        float seed=hash(floor(flow));
        vec2 f=fract(flow)-.5+(fract(seed*vec2(21.71,31.28))-.5)*vec2(.28,.709);
        float glint=(1.-smoothstep(.022,.106,abs(f.y)))*(1.-smoothstep(.025,.13+.19*fract(seed*13.),abs(f.x)));
        glint*=smoothstep(.78-.25*ripple,.995,seed)*(.63+.37*sin(9.*seed+t*2.638));
        glint*=(1.-smoothstep(.25,.72,fwidth(flow.y)))*(1.-wet*.76);
        vec3 view=normalize(vec3(p.x,cameraPosition.y,p.y)-vec3(cameraPosition.x,0.,cameraPosition.z));
        float sun=pow(max(0.,dot(normalize(view.xz+vec2(.0001)),normalize(vec2(1.,-.18)))),29.);
        float dusk=evening*sun*(.16+.56*(1.-view.y))*(1.+.43*ripple);
        c=mix(c,vec3(1.,.669,.266),clamp(dusk,0.,.93));
        c=mix(c,vec3(1.,.991,.928),clamp(foam*.756+glint*(.91+1.27*dusk),0.,1.));
        float distanceToEye=length(p-cameraPosition.xz);
        c=mix(c,horizon,smoothstep(22.,184.,distanceToEye)*.83*(1.-view.y));
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
      }
    `,
  })
  const bay = surface(root, water, 0, sea, 0, 1150, 1150)
  bay.name = 'ShimmeringBay'
  bay.castShadow = bay.receiveShadow = false
}

function lookout(g) {
  const x = -9.46,
    y = heightAt(x, 56),
    z = 58.26
  box(g, '#b39780', x, y - 0.098, z, 10.85, 0.199, 4.51)
  for (let j = 0; j < 18; j++) box(g, j % 2 ? '#f4e4cc' : '#edddc4', x - 5.1 + 0.6 * j, y + 0.004, z, 0.59, 0.031, 4.49)
  for (const u of [-12.28, -7.11]) bench(g, u, y + 0.019, z + 1.34, PI)
  const left = x - 5.31,
    right = edge - 0.05
  for (let j = 0; j < 7; j++) {
    const a = mix(left, right, j / 7),
      b = lookoutEnd - (0.184 * j) / 7
    box(g, ink, a, y + 0.563, b, 0.086, 1.103, 0.09)
    box(g, brass, a, y + 1.167, b, 0.128, 0.1, 0.128)
  }
  for (const h of [0.42, 0.997, 1.124])
    rod(g, h < 1 ? ink : brass, left, y + h, lookoutEnd, right, y + h, lookoutEnd - 0.184, 0.034)
}

function ambient(root, air, lights, r) {
  const lampMap = texture(64, 64, c => {
    const falloff = c.createRadialGradient(32, 32, 0, 32, 32, 32)
    falloff.addColorStop(0, '#fffeda')
    falloff.addColorStop(0.216, '#ffcf7d90')
    falloff.addColorStop(1, '#ffae5c00')
    c.fillStyle = falloff
    c.fillRect(0, 0, 64, 64)
  })
  const lampPoints = new T.BufferGeometry().setFromPoints(lights.map(([x, y, z]) => v(x, y, z)))
  const lampMat = new T.PointsMaterial({
    map: lampMap,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
    size: 7.4,
  })
  const halos = new T.Points(lampPoints, lampMat)
  halos.name = 'WarmLights'
  root.add(halos)

  const regions = [
    ...ZONES.town.park.cherry,
    [-14, 18, 1.4],
    [-4, 4, 1.41],
    [-4, 20, 1.41],
    [4, 5, 1.22],
    [4, 21, 1.34],
    [-4, 24, 1.46],
    [-4, 37, 1.55],
    [-4, -10, 1.62],
    [89, -7, 1.28],
  ]
  const seeds = Array.from({ length: 378 }, (_, i) => {
    const [x, z, size] = regions[i % regions.length]
    return { x: x + 5 * r() - 2.5, z: z + r() * 4 - 2, h: 3.48 * size, u: r(), speed: 0.143 + 0.089 * r() }
  })
  const petals = new T.InstancedMesh(
    new T.CircleGeometry(0.072, 5),
    new T.MeshBasicMaterial({ side: T.DoubleSide }),
    seeds.length,
  )
  const mat = new T.Object3D()
  petals.instanceMatrix.setUsage(T.DynamicDrawUsage)
  petals.boundingSphere = new T.Sphere(v(39, 3, 10), 70)
  petals.name = 'PetalFlurry'
  for (let i = 0; i < seeds.length; i++)
    petals.setColorAt(i, new T.Color(pick(r, ['#ffe7ef', '#fff1ec', '#ffc3de', '#d8b9fc'])))
  root.add(petals)

  const rain = new T.BufferGeometry()
  const drops = []
  for (let i = 0; i < 13800; i++) {
    const x = r() * 240 - 120,
      z = r() * 122 - 63,
      y = r() * 17
    drops.push(x, y, z, 0, x, y, z, 0.25 + r() * 0.29)
  }
  const streaks = new T.InterleavedBuffer(new Float32Array(drops), 4)
  rain.setAttribute('position', new T.InterleavedBufferAttribute(streaks, 3, 0))
  rain.setAttribute('streak', new T.InterleavedBufferAttribute(streaks, 1, 3))
  const mist = new T.LineSegments(
    rain,
    new T.ShaderMaterial({
      uniforms: air,
      transparent: true,
      depthWrite: false,
      vertexShader: `
      attribute float streak;
      uniform float clock;
      varying float opacity;
      void main(){
        vec3 p=position;
        p.y=mod(p.y-10.*clock,17.)-1.+streak;
        p.x-=.174*p.y;
        vec4 view=modelViewMatrix*vec4(p,1.);
        opacity=(1.-smoothstep(19.,52.,-view.z))*(.3+streak)*.38;
        gl_Position=projectionMatrix*view;
      }
    `,
      fragmentShader: `
      varying float opacity;
      uniform float wet;
      void main(){
        gl_FragColor=vec4(.75,.87,1.,opacity*wet);
        #include <colorspace_fragment>
      }
    `,
    }),
  )
  mist.name = 'RainVeil'
  root.add(mist)

  return t => {
    const wet = air.wet.value
    lampMat.opacity = 0.074 + air.evening.value * 0.92 + wet * 0.51
    mist.visible = wet > 0.01
    const count = Math.floor(seeds.length * (1 - 0.76 * wet))
    petals.count = count
    for (let i = 0; i < count; i++) {
      const s = seeds[i],
        u = (s.u + t * s.speed) % 1
      const x = s.x + 1.78 * u + 0.434 * Math.sin(7 * u + i),
        z = s.z + 0.66 * Math.cos(t * 0.918 + i * 2.21)
      mat.position.set(x, heightAt(x, z) + s.h * (1 - u), z)
      mat.rotation.set(t * 2.19 + i, t + s.u, t * 0.834 + i)
      mat.scale.set(1.24, 0.643, 1).multiplyScalar(Math.sin(u * PI) ** 0.34)
      mat.updateMatrix()
      petals.setMatrixAt(i, mat.matrix)
    }
    petals.instanceMatrix.needsUpdate = true
  }
}

function atmosphere() {
  return {
    clock: { value: 0 },
    boat: { value: bridgeX },
    wet: { value: 0 },
    evening: { value: 0 },
    sky: { value: new T.Color(SCHEME_META.sky.sun) },
    horizon: { value: new T.Color(SCHEME_META.fog.sun[0]) },
    deep: { value: new T.Color('#348eb8') },
    lagoon: { value: new T.Color('#87d9d6') },
  }
}

export function buildTerraceTerrain() {
  const root = new T.Group()
  root.name = 'CoastalTerraceTown'
  root.userData.noOutline = true
  const groups = { campus: group(root), town: group(root), station: group(root) }
  const { campus, town, station } = groups
  const lights = []
  const roads = []
  const air = atmosphere()
  const r = seeded(413562)
  // Keep canvas randomness independent: craft.texture omits the drawing pass in Node.
  const art = seeded(13812)
  for (const [zone, g] of Object.entries(groups)) {
    g.name = zone
    const [xs, zs] = floorGrid(zone)
    roads.push([zone, paving(g, zone + '-paving', xs, zs, streets(zone, art))])
  }
  terraceWall(campus, r, lights)
  crossingSignals(campus)
  foundations(groups)
  const left = bridgeX - bridgeWidth / 2,
    right = bridgeX + bridgeWidth / 2
  quay(campus, decks.campus.left, edge, front, -1, r, lights)
  quay(town, edge + 0.2, left, front, -1, r, lights)
  quay(town, right, decks.town.right, front, -1, r, lights)
  quay(station, decks.station.left, left, back, 1, r, lights)
  quay(station, right, decks.station.right, back, 1, r, lights)
  roads.push(['station', viaduct(station, lights)])
  tracks(station)
  busStop(town)
  for (const { x, z } of ZONES.town.park.benches) bench(town, x, heightAt(x, z), z)
  lookout(campus)
  for (const g of Object.values(groups)) batchPaint(g)
  const trees = grove(groups, seeded(20478), lights)
  beach(root, r)
  foreshore(root, seeded(24910))
  hillside(root, r)
  islands(root, r, lights)
  const boats = sailboats(root)
  seascape(root, air)
  const weatherEffects = ambient(root, air, lights, seeded(44197))

  const target = new T.Color()
  function tintRoads() {
    for (const [, { mat }] of roads) {
      mat.color.set('#ffffff').lerp(target.set('#dddff2'), air.wet.value)
      mat.specular.set('#050609').lerp(target.set('#7583a9'), air.wet.value)
      mat.shininess = mix(16, 43, air.wet.value)
    }
  }
  function setFocusZone(mode) {
    for (const [zone, road] of roads) road.dim(mode !== 'overview' && mode !== zone)
  }
  function update(t, dt, weather = 'sun') {
    const k = dt > 0 ? 1 - Math.exp(-dt * 3.24) : 1
    const wet = weather === 'rain',
      dusk = weather === 'eve'
    air.wet.value = mix(air.wet.value, wet ? 1 : 0, k)
    air.evening.value = mix(air.evening.value, dusk ? 1 : 0, k)
    air.sky.value.lerp(target.set(SCHEME_META.sky[weather]), k)
    air.horizon.value.lerp(target.set(SCHEME_META.fog[weather][0]), k)
    air.deep.value.lerp(target.set(wet ? '#627e9f' : dusk ? '#a07591' : '#348eb8'), k)
    air.lagoon.value.lerp(target.set(wet ? '#8caec6' : dusk ? '#edb398' : '#87d9d6'), k)
    air.clock.value = t
    air.boat.value = boats(t)
    tintRoads()
    weatherEffects(t)
  }
  update(0, 0, 'sun')
  return { root, zoneGroups: groups, trees, update, setFocusZone, heightAt, meta: SCHEME_META }
}
