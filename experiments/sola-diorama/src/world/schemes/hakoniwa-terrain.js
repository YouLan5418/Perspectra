import * as T from 'three'
import { PI, half, tau, v, group, form, box, cyl, rod, texture, surface, seeded, pick } from '../../core/craft.js'
import { WORLD_BOUNDS, ZONES, RIVER, CONNECTORS, LANDMARKS, getLandmark } from '../zones.js'
import { batchPaint } from '../greybox-buildings.js'

export const SCHEME_META = {
  id: 'hakoniwa',
  name: '方案 B · 浮空微缩箱庭群',
  shortName: '浮空箱庭',
  subtitle: '分层悬崖底座、云海瀑布与天空天际桥',
  camera: { fov: 25, pitch: 0.54, width: 20, zoomMin: 10, zoomMax: 44, overviewPitch: 0.78 },
  sky: { sun: '#cfe9f7', eve: '#f3b7a0', rain: '#a8bfd4' },
  fog: { sun: ['#d8eef8', 110, 340], eve: ['#f4c1aa', 100, 320], rain: ['#b2c6d9', 95, 290] },
  buildingStyle: 'diorama',
}

const sides = [-1, 1]
const stone = '#fff0cf',
  jade = '#337f83',
  bronze = '#95603d',
  gold = '#eec069',
  navy = '#30526b'
const avenue = CONNECTORS.find(link => link.id === 'avenue')
const bridge = CONNECTORS.find(link => link.id === 'bridge')
const seam = avenue.from.x,
  crossing = avenue.from.z
const park = ZONES.town.park
const decks = {
  campus: ZONES.campus.bounds,
  town: { ...ZONES.town.bounds, back: RIVER.front },
  station: { ...ZONES.station.bounds, front: RIVER.back },
}
const canal = { left: decks.station.left - 1.8, right: decks.station.right + 1.8, y: -1.52 }
const strait = 0.39
const avenueSpan = 10.8
const canalLane = 5.84,
  avenueLane = 8.92
const inlays = {
  campus: '#408d81',
  town: '#c87874',
  station: '#537d9a',
}

// A single canvas per island also feeds the atlas. All paths are drawn in world metres.
function groundArt(id, r) {
  const { left, back, right, front } = decks[id]
  const w = right - left,
    d = front - back
  return texture(Math.ceil(w * 28), Math.ceil(d * 28), (c, width, height) => {
    c.scale(width / w, height / d)
    c.translate(-left, -back)
    c.lineJoin = c.lineCap = 'round'
    function rect(x, z, a, b, color) {
      c.fillStyle = color
      c.fillRect(x, z, a, b)
    }
    function stroke(color, size) {
      c.strokeStyle = color
      c.lineWidth = size
      c.stroke()
    }
    function oval(x, z, a, b, color, size = 0, yaw = 0) {
      c.beginPath()
      c.ellipse(x, z, a, b, yaw, 0, tau)
      if (size) stroke(color, size)
      else {
        c.fillStyle = color
        c.fill()
      }
    }
    function line(points, color, size) {
      c.beginPath()
      for (const point of points) {
        if (point.length === 6) c.bezierCurveTo(...point)
        else c.lineTo(...point)
      }
      stroke(color, size)
    }
    function star(x, z, radius, n, color, angle = 0) {
      c.beginPath()
      for (let i = 0; i < n * 2; i++) {
        const a = (i * PI) / n + angle
        const p = radius * (i % 2 ? 0.33 : 1)
        c.lineTo(x + Math.cos(a) * p, z + Math.sin(a) * p)
      }
      c.fillStyle = color
      c.fill()
    }
    // Lay down the entire connected walk one course at a time. This makes
    // the paving continuous at junctions, without a round cap at every door.
    const walks = []
    const tile = c.canvas.cloneNode(false)
    tile.width = tile.height = 156
    const brush = tile.getContext('2d')
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        const x = i * 39,
          y = j * 39
        brush.fillStyle = pick(r, ['#f6e3c5', '#f8e7cd', '#f6e6c7', '#f0dec3'])
        brush.fillRect(x, y, 39, 39)
        brush.strokeStyle = '#b99d7a91'
        brush.lineWidth = 0.94
        brush.strokeRect(x, y, 39, 39)
        brush.fillStyle = '#fff8d5'
        brush.fillRect(x + 1, y + 1, 37, 1.16)
        brush.fillRect(x + 1, y + 1, 1.16, 37)
        brush.fillStyle = '#bb8c5266'
        brush.fillRect(x - 1.32, y - 1.32, 2.64, 2.64)
      }
    const limestone = c.createPattern(tile, 'repeat')
    limestone.setTransform({ a: 1 / 28, d: 1 / 28 })
    function path(points, size = 4.5) {
      walks.push({ points, size })
    }
    function pave() {
      for (const [delta, paint] of [
        [0.55, '#69905591'],
        [0.34, '#9c825e'],
        [0.24, '#fff7d3'],
        [-0.16, '#c8a773'],
        [-0.31, '#ecd1a0'],
        [-0.84, '#fff1c3'],
        [-1.04, limestone],
      ]) {
        for (const { points, size } of walks) line(points, paint, size + delta)
      }
      walks.length = 0
    }
    function florets(x, z, spread, colors) {
      for (let i = 0; i < 19; i++) {
        const a = tau * r(),
          rad = Math.sqrt(r()) * spread
        const u = x + rad * Math.cos(a),
          k = z + rad * Math.sin(a),
          size = 0.14 + r() * 0.18
        oval(u, k, size * 1.51, size * 0.88, pick(r, ['#357d5a', '#529b55', '#74af52']), 0, a)
        if (i % 3 === 0) continue
        const color = pick(r, colors)
        oval(u, k - 0.06, size * 0.57, size * 0.63, color)
        oval(u + 0.037, k - 0.092, 0.062, 0.053, '#fff2a3')
      }
    }
    const blooms =
      id === 'campus' ? ['#ffae69', '#fff9d5', '#fff4a0', '#ff826f'] : ['#fff5e7', '#fa99ab', '#fed3c9', '#ddb6fa']
    function parterre(x, z, rx, rz) {
      oval(x, z, rx + 0.24, rz + 0.24, '#799554')
      oval(x, z, rx + 0.147, rz + 0.147, '#f6e3ae')
      oval(x, z, rx, rz, '#78ab5b')
      oval(x, z, rx * 0.83, rz * 0.83, '#d1e082', 0.24)
      for (let i = 0; i < 8; i++) {
        const a = (tau * i) / 8
        const dx = rx * Math.cos(a),
          dz = rz * Math.sin(a)
        oval(x + dx * 0.48, z + dz * 0.48, rx * 0.316, rz * 0.115, '#cee47c', 0, a)
        florets(x + dx * 0.728, z + dz * 0.728, 0.59, blooms)
      }
      star(x, z, Math.min(rx, rz) * 0.69, 8, '#ffefbc')
      zodiac(x, z, rx * 0.285, rz * 0.285, inlays[id])
    }
    // Paint each course across the whole network. The pale kerb must stop at
    // every entry to a roundabout, including the short approach over the canal.
    function road(routes, circles = []) {
      const lake = c.createLinearGradient(0, back, 0, front)
      lake.addColorStop(0, '#4c9fbd')
      lake.addColorStop(0.48, '#54b2cd')
      lake.addColorStop(1, '#4fa8c5')
      for (const [edge, color] of [
        [1.53, '#b59777'],
        [1.4, '#faeac9'],
        [0.34, '#d8bc86'],
        [0.19, '#fffbe3'],
        [0, '#286990'],
        [-0.27, '#4594b6'],
        [-0.46, '#d1f7ef'],
        [-0.57, lake],
      ]) {
        for (const [width, ...points] of routes) line(points, color, width + 2 * edge)
        const radius = 6.48 + (edge > 0 ? edge * 0.52 : edge)
        for (const { x, z } of circles) oval(x, z, radius, radius, color)
      }
      c.save()
      c.beginPath()
      c.rect(left, back, w, d)
      for (const { x, z } of circles) {
        c.moveTo(x + 7.31, z)
        c.arc(x, z, 7.31, 0, tau)
      }
      c.clip('evenodd')
      c.setLineDash([1.21, 1.16])
      for (const [, ...points] of routes) line(points, '#f5fff4', 0.151)
      c.restore()
      for (const circle of circles) ringRoad(circle)
    }
    function zodiac(x, z, rx, rz, ink, enamel = '#fef0cc') {
      c.save()
      c.translate(x, z)
      c.scale(rx, rz)
      for (const [rad, color] of [
        [1, '#fdf3d6'],
        [0.947, '#bd945f'],
        [0.922, ink],
        [0.89, enamel],
      ])
        oval(0, 0, rad, rad, color)
      for (let n = 0; n < 32; n++) {
        c.rotate(tau / 32)
        if (n % 4) rect(-0.009, 0.76, 0.018, 0.079, '#c39c66')
        else {
          c.beginPath()
          c.moveTo(0, 0.85)
          c.lineTo(-0.095, 0.336)
          c.lineTo(0, 0.21)
          c.lineTo(0.095, 0.336)
          c.fillStyle = n % 8 ? '#e7b76a' : ink
          c.fill()
          c.beginPath()
          c.moveTo(0, 0.85)
          c.lineTo(0.095, 0.336)
          c.lineTo(0, 0.21)
          c.fillStyle = '#fff5cf87'
          c.fill()
        }
      }
      oval(0, 0, 0.56, 0.56, '#bf9952', 0.018)
      oval(0, 0, 0.316, 0.316, ink)
      star(0, 0, 0.276, 4, '#fff6c7')
      c.restore()
    }
    function zebra(x, z, angle = 0) {
      c.save()
      c.translate(x, z)
      c.rotate(angle)
      for (let j = -4; j <= 4; j++) rect(j * 0.61 - 0.18, -1.22, 0.36, 2.44, '#fff9e2')
      c.restore()
    }
    function ringRoad({ x, z }) {
      oval(x, z, 3.58, 3.58, '#266e91')
      oval(x, z, 3.43, 3.43, '#ffdc89', 0.122)
      zodiac(x, z, 3.24, 3.24, '#287495', '#fffef8')
      c.save()
      c.translate(x, z)
      for (let n = 0; n < 16; n++) {
        if (n % 4 === 2) {
          for (const u of [-0.37, 0.26])
            line(
              [
                [u + 0.26, -4.24],
                [u - 0.26, -4.79],
                [u + 0.26, -5.34],
              ],
              '#fdffec',
              0.188,
            )
        } else
          line(
            [
              [-0.39, -4.76],
              [0.39, -4.76],
            ],
            '#d6f6ee',
            0.1,
          )
        c.rotate(tau / 16)
      }
      c.restore()
    }

    rect(left, back, w, d, id === 'station' ? '#a5d0b2' : id === 'town' ? '#aace79' : '#94c971')
    // Overlapping washes, tiny groups of blades and paired blossoms, kept below the paths.
    for (let i = 0; i < w * d * 0.106; i++) {
      const radius = 0.37 + r() ** 2 * 5.4
      oval(
        left + r() * w,
        back + r() * d,
        radius,
        radius * (0.32 + r() * 0.56),
        pick(r, ['#39866216', '#edee7e32', '#cae6803d', '#517e7514']),
        0,
        r() - 0.5,
      )
    }
    for (let i = 0; i < w * d * 0.98; i++) {
      const x = left + r() * w,
        z = back + r() * d,
        s = 0.16 + r() * 0.23
      const color = pick(r, ['#f2faad83', '#fff8ae8a', '#538f5e5e', '#469a6a5a'])
      oval(x, z, s, 0.055, color, 0, 0.33)
      oval(x + s * 0.8, z, s * 0.65, 0.043, color, 0, -0.73)
      if (i % 8 === 0) {
        oval(x, z - 0.13, 0.087, 0.067, pick(r, ['#fffbd7', '#ffcb73', '#fff6da']))
        oval(x + 0.18, z - 0.09, 0.051, 0.049, '#fffaf2')
      }
    }
    c.lineCap = 'round'
    if (id === 'campus') {
      const { x, z } = getLandmark('plaza')
      for (const u of [-71.5, -44.35]) parterre(u, -16.17, 4.38, 4.59)
      for (const u of [-116, -81.5, -36.32, -6.98]) {
        for (let i = 0; i < 20; i++) florets(u, back + 1.52 + i * 4.12, 0.87, blooms)
      }
      // The two garden walks join the avenue between, rather than underneath, the trees.
      for (const side of sides) {
        const a = side < 0 ? -108 : -10,
          b = side < 0 ? -78 : -39
        const u = side < 0 ? -96 : -21.5
        path(
          [
            [a, -23.4],
            [a, 39],
            [a, 50, a, 52.3, u, 52.3],
            [b, 52.3],
            [b, -23.4],
          ],
          4.24,
        )
        path(
          [
            [a, 46],
            [u, 46],
            [b, 46],
          ],
          3.68,
        )
      }
      path(
        [
          [-99.5, crossing],
          [-99.5, 20, -101, 26, -96, 28],
          [-91, 30, -85, 28, -78, 34],
        ],
        3.38,
      )
      path(
        [
          [-24.6, crossing],
          [-24.6, 20, -24.3, 25, -27.5, 29],
          [-32.3, 35, -29.5, 42, -24.8, 46],
        ],
        3.87,
      )
      path(
        [
          [-39, 36],
          [-27.5, 36],
          [-17, 36, -14, 31, -10, 26],
        ],
        3.57,
      )
      path(
        [
          [-96, 27.95],
          [-96, 36],
        ],
        4.54,
      )
      for (const z of [-23.58, -7.43, 27.95, 53.07])
        path(
          [
            [left + 2, z],
            [right - 4.5, z],
          ],
          z === -7.43 ? 5.45 : 3.6,
        )
      for (const site of LANDMARKS.filter(s => s.zone === id && s.blocksWalk)) {
        const p = site.door
        path(
          [
            [p.x, p.z - 1.83],
            [p.x, p.z < 0 ? -7.43 : p.z < 20 ? crossing : 46],
          ],
          6.3,
        )
      }
      pave()
      zodiac(-27.5, 36, 3.19, 3.19, jade)
      for (const x of [-104.5, -87.35]) for (let j = 0; j < 5; j++) florets(x, 33.48 + 2.44 * j, 0.86, blooms)
      for (const [rad, color] of [
        [19.26, '#719d63'],
        [19.1, '#ffedc4'],
        [18.72, '#b69c75'],
        [18.58, '#f9e7c5'],
        [15.21, '#e3bd7c'],
        [15.08, '#fff1cc'],
        [14.66, '#65a36c'],
        [14.33, '#9ccb60'],
        [10.33, '#ffeec9'],
      ])
        oval(x, z, rad, rad, color)
      for (let i = 0; i < 90; i++) {
        const a = (tau * i) / 90
        const radius = i % 2 ? 10.62 : 13.97
        florets(x + radius * Math.cos(a), z + radius * Math.sin(a), 0.49, blooms)
      }
      oval(x, z, 17.17, 17.17, '#fff7de', 1.41)
      oval(x, z, 16.22, 16.22, jade, 0.124)
      for (let i = 0; i < 96; i++) {
        const a = (i * tau) / 96
        const px = x + 17.1 * Math.sin(a),
          pz = z + 17.1 * Math.cos(a)
        if (i % 6 === 0) star(px, pz, 0.67, 4, jade, a)
        else oval(px, pz, 0.12, 0.12, '#c99753')
      }
      path(
        [
          [left + 1, crossing],
          [right + 2, crossing],
        ],
        9.88,
      )
      path(
        [
          [x, -10],
          [x, 33.2],
        ],
        6.23,
      )
      pave()
      for (const off of [-3.89, 3.89]) {
        line(
          [
            [left, z + off],
            [x - 14, z + off],
          ],
          jade,
          0.13,
        )
        line(
          [
            [x + 14, z + off],
            [right, z + off],
          ],
          jade,
          0.13,
        )
      }
      for (let u = left + 2.12; u < right - 3; u += 2.51) {
        if (Math.abs(u - x) < 19.59) continue
        for (const s of sides) star(u, z + s * 4.27, 0.213, 4, '#c79b57')
      }
      for (const [cx, cz] of [
        [-108, 12],
        [-78, -7.43],
        [-39, -7.43],
        [-78, 28],
        [-39, 28],
      ])
        zodiac(cx, cz, 2.28, 2.28, jade)
    } else if (id === 'town') {
      const { circles } = ZONES.town
      const { x, z, rx, rz } = park
      for (let i = 0; i < 27; i++) {
        const u = left + 3.21 + i * 3.92
        if (Math.abs(u - RIVER.bridgeX) > 6.47) florets(u, back + 1.08, 0.847, blooms)
      }
      for (const [u, p] of [
        [8.4, -6.4],
        [61.2, 36.09],
      ])
        parterre(u, p, 3.86, 3.24)
      for (const k of [1.02, 49, 88.6, 103.4])
        path(
          [
            [k, -17.8],
            [k, 44.62],
          ],
          3.94,
        )
      for (const h of [3.16, 38.77, 45.04])
        path(
          [
            [left + 2, h],
            [107, h],
          ],
          4.13,
        )
      for (const site of LANDMARKS.filter(s => s.zone === id && s.blocksWalk)) {
        const p = site.door
        path(
          [
            [p.x, p.z - 2.3],
            [p.x, p.z < 0 ? 3.16 : 38.77],
          ],
          6.04,
        )
      }
      path(
        [
          [left, 12],
          [40, 12],
          [42, 12, 46, 14, 55, 14],
        ],
        9.84,
      )
      path(
        [
          [28, 34],
          [34, 19, 37, 23, 45, 23],
          [53, 23, 56, 34, 62, 34],
          [78, 34, 72, 26, 86, 26],
          [96, 26, 101, 20, 105, 16],
        ],
        3.71,
      )
      path(
        [
          [8, 12],
          [8, 22],
          [8, 32, 11, 31, 11, 40],
        ],
        4.25,
      )
      pave()
      const [north, south] = circles
      const axis = RIVER.bridgeX
      road(
        [
          [canalLane, [axis, back - 3], [axis, north.z]],
          [6.78, [axis, north.z], [axis, south.z], [axis, 31, 28, 34, 28, front + 3]],
          [avenueLane, [left, crossing], [south.x, south.z]],
          [
            6.3,
            [3.1, -20.44],
            [10, -20.44, 11, north.z, north.x, north.z],
            [61, north.z],
            [92, north.z, 94, -19, 103, -7.68],
          ],
        ],
        circles,
      )
      for (const s of sides) {
        const u = axis + s * 1.44,
          h = (north.z + south.z) / 2
        line(
          [
            [u, h + s * 1.08],
            [u, h - s * 1.08],
          ],
          '#fffef4',
          0.183,
        )
        line(
          [
            [u - 0.46, h - s * 0.34],
            [u, h - s * 1.08],
            [u + 0.46, h - s * 0.34],
          ],
          '#fffef4',
          0.183,
        )
      }
      for (const h of [-8.46, 2.71]) zebra(axis, h)
      zebra(axis + 0.55, 21.67, -0.122)
      for (const u of [49, 88.2]) zebra(u, north.z, half)
      // The central walk joins the existing wisteria gate exactly at its zebra crossing.
      for (const [a, b, color] of [
        [4.13, 4.12, '#b2906e'],
        [3.92, 3.9, '#fde7c4'],
        [1.35, 1.33, '#fff4db'],
        [0.41, 0.4, '#e6b788'],
        [0, 0, '#8cbc70'],
      ])
        oval(x, z, rx + a, rz + b, color)
      oval(x, z, rx + 2.56, rz + 2.56, '#d29781', 0.116)
      oval(x, z, rx - 1.05, rz - 1.05, '#b6d879', 1.46)
      for (let i = 0; i < 128; i++) {
        const a = (tau * i) / 128
        const spread = i % 2 ? 0.39 : 0.54
        florets(x + (rx - 0.56) * Math.cos(a), z + (rz - 0.67) * Math.sin(a), spread, blooms)
        if (i % 4 === 0) star(x + (rx + 2.56) * Math.cos(a), z + (rz + 2.56) * Math.sin(a), 0.343, 4, '#c78d74', a)
      }
      path(
        [
          [46.6, 13.55],
          [52, 13.55, 54, 18.06, 60, 18.06],
          [70, 18.06, 67, 14.91, 75, 15.14],
          [84, 15.36, 85, 14.58, 92, 14.58],
        ],
        3.2,
      )
      path(
        [
          [60, 4.56],
          [60, 18.23],
          [60, 20, 64, 21.16, 69, 21.16],
          [79, 21.16, 80, 26, 85.4, 28.8],
        ],
        3.12,
      )
      pave()
      for (const [px, pz, size] of park.cherry) {
        for (let i = 0; i < 133; i++) {
          const a = r() * tau,
            q = Math.sqrt(r()) * 2.56 * size
          oval(
            px + Math.cos(a) * q,
            pz + Math.sin(a) * q,
            0.08,
            0.048,
            pick(r, ['#fff5e4', '#fac4c4', '#f8aec4', '#f28da9']),
            0,
            a,
          )
        }
      }
      const sand = c.createLinearGradient(100, 0, right, 0)
      for (const [t, color] of [
        [0, '#fff0bb00'],
        [0.31, '#e7cc93'],
        [0.68, '#ffeac1'],
        [1, '#fff8de'],
      ])
        sand.addColorStop(t, color)
      rect(100, back, right - 100, d, sand)
      for (let i = 0; i < 2160; i++)
        oval(105 + r() * 13, back + r() * d, 0.043 + r() * 0.15, 0.037, pick(r, ['#efcda2', '#fffcde']))
      const tide = []
      for (let z = back - 1; z <= front + 1; z += 0.25)
        tide.push([right + 0.56 + Math.sin(z * 0.61) * 0.47 + Math.cos(z * 1.076) * 0.22, z])
      line(tide, '#eed4a0', 4.94)
      line(tide, '#fff7d8', 4.62)
      line(tide, '#afe4da', 4.16)
      line(tide, '#67c7c9', 3.07)
      for (let i = 0; i < 41; i++) {
        const x = 113.8 + r() * 1.43,
          z = back + 0.7 + r() * (d - 1.4)
        star(x, z, 0.109 + r() * 0.178, 5, pick(r, ['#eb9063', '#fffdf4', '#ffd69b']), r() * tau)
      }
      const x0 = 106.16
      rect(x0 - 0.19, back, 4.22, d, '#a46e54')
      for (let j = back; j < front; j += 0.59) {
        rect(x0, j, 3.84, 0.565, pick(r, ['#edc688', '#e3b881', '#f0cf96']))
        for (const edge of [0.26, 3.58]) oval(x0 + edge, j + 0.27, 0.046, 0.046, '#987655')
      }
      for (const edge of [0.1, 3.74]) rect(x0 + edge, back, 0.067, d, '#fff3c5')
    } else {
      const rail = getLandmark('station').obstacles[0]
      rect(left, back, w, d, '#b4cec2')
      for (let x = left; x < right; x += 1.17)
        for (let z = back; z < front; z += 1.17) rect(x, z, 1.146, 1.146, pick(r, ['#dbdfcc', '#e6e0cc', '#ede3ce']))
      path(
        [
          [left, -40.74],
          [right, -40.74],
        ],
        5.92,
      )
      path(
        [
          [left, -59.69],
          [right, -59.69],
        ],
        3.61,
      )
      pave()
      road([[canalLane, [RIVER.bridgeX, front + 1], [RIVER.bridgeX, -43.47]]])
      zebra(RIVER.bridgeX, -41.48)
      rect(left, rail.z - rail.d / 2, w, rail.d, '#ab947f')
      // Only the train shed blocks navigation. Continue the rails as flush
      // inlays in the two pedestrian crossings, with the same gauge and pitch.
      for (const [start, end] of [
        [left, rail.x - rail.w / 2],
        [rail.x + rail.w / 2, right],
      ]) {
        const span = end - start
        for (let i = 0; i < 37 * span; i++) {
          const x = start + r() * span
          const z = rail.z + (r() - 0.5) * rail.d
          oval(x, z, 0.049 + 0.078 * r(), 0.038, pick(r, ['#927f71', '#d1b996', '#c1a68b']), 0, r() * PI)
        }
        for (let i = Math.ceil((start - rail.x) / 0.775); rail.x + 0.775 * i < end; i++) {
          const x = rail.x + 0.775 * i
          rect(x - 0.146, rail.z - 1.345, 0.32, 2.721, '#805a46')
          rect(x - 0.115, rail.z - 1.345, 0.225, 2.67, '#b77c55')
          rect(x - 0.126, rail.z - 1.345, 0.039, 2.67, '#e1af77')
          for (const s of sides) {
            rect(x - 0.184, rail.z + s * 0.785 - 0.217, 0.368, 0.434, '#465666')
            for (const n of sides) oval(x, rail.z + s * 0.785 + n * 0.153, 0.046, 0.042, '#e5cb96')
          }
        }
        for (const s of sides) {
          const z = rail.z + s * 0.785
          rect(start, z - 0.101, span, 0.257, '#3f5364')
          rect(start, z - 0.068, span, 0.128, '#8293a2')
          rect(start, z - 0.053, span, 0.039, '#eee5c9')
        }
      }
      for (const sign of sides) {
        rect(left, rail.z + sign * 2.63, w, 0.18, '#eda940')
        c.setLineDash([0.52, 0.46])
        line(
          [
            [left, rail.z + sign * 3.17],
            [right, rail.z + sign * 3.17],
          ],
          '#fff9da',
          0.36,
        )
        c.setLineDash([])
      }
      for (const x of [1.89, 47, 59.3]) zodiac(x, -40.5, 1.97, 1.97, inlays.station)
    }
    // Inked edging and contact washes read even when the host disables its shadow map.
    c.strokeStyle = inlays[id]
    c.lineWidth = 0.17
    c.strokeRect(left + 0.26, back + 0.26, w - 0.52, d - 0.52)
    c.strokeStyle = '#fae4ac'
    c.lineWidth = 0.09
    c.strokeRect(left + 0.44, back + 0.44, w - 0.88, d - 0.88)
    if (id !== 'station') {
      const s = id === 'campus' ? -1 : 1
      for (const [dz, depth] of [
        [back, crossing - avenue.width / 2 - back],
        [crossing + avenue.width / 2, decks.town.front - crossing - avenue.width / 2],
      ]) {
        rect(seam, dz, 1.76 * s, depth, '#ffdf9e')
        rect(seam, dz, 1.6 * s, depth, '#338487')
        rect(seam, dz, 1.31 * s, depth, '#95d6c6')
        rect(seam, dz, 0.82 * s, depth, '#39737d')
        for (let i = dz + 0.51; i < dz + depth; i += 1.8) star(seam + 1.08 * s, i, 0.227, 4, '#fff6bd')
      }
    }
    for (const site of LANDMARKS.filter(s => s.zone === id && s.blocksWalk)) {
      const { x, z, w, d } = site
      for (let i = 5; i >= 0; i--) {
        const e = i * 0.24
        rect(x - w / 2 - e, z - d / 2 - e, w + 2 * e, d + 2 * e, '#6555450b')
      }
    }
    for (const p of [
      ...ZONES[id].trees,
      ...(ZONES[id].palms ?? []),
      ...(ZONES[id].park?.cherry ?? []).map(([x, z, size]) => ({ x, z, size })),
    ]) {
      const { x, z, size = 1 } = p
      const shade = c.createRadialGradient(x, z, 0, x + 0.31, z - 0.15, 2.36 * size)
      shade.addColorStop(0, '#3743349b')
      shade.addColorStop(0.49, '#4053444e')
      shade.addColorStop(1, '#39655800')
      oval(x + 0.31, z - 0.15, 2.36 * size, 2.36 * size, shade)
      oval(x, z, 0.72, 0.72, '#628e5f')
      oval(x, z, 0.66, 0.66, '#e7ce82', 0.079)
    }
    for (let i = 0; i < w * d * 0.73; i++)
      oval(
        left + w * r(),
        back + d * r(),
        0.065 + r() * 0.38,
        0.033 + r() * 0.08,
        pick(r, ['#fffcd430', '#6943520d', '#ffffff24']),
      )
  })
}

// Preserve the plane's normalised scale/UV convention for the map. Cut out both
// approaches rather than stacking coplanar bridge decks on top of the paving.
function layFloor(g, id, r) {
  const { left, right, back, front } = decks[id]
  const w = right - left,
    d = front - back
  const cuts = []
  if (id !== 'station') {
    cuts.push([seam - strait, seam + strait, back, decks.town.front])
    cuts.push([seam - avenueSpan / 2, seam + avenueSpan / 2, crossing - avenue.width / 2, crossing + avenue.width / 2])
  }
  if (id !== 'campus')
    cuts.push([bridge.from.x - bridge.width / 2, bridge.from.x + bridge.width / 2, bridge.north.z, bridge.south.z])
  function partition(start, end, key) {
    const points = cuts.flatMap(c => [c[key], c[key + 1]]).filter(v => v > start && v < end)
    return [...new Set([start, ...points, end])].sort((a, b) => a - b)
  }
  const xs = partition(left, right, 0),
    zs = partition(back, front, 2)
  const pos = [],
    uv = []
  for (let i = 1; i < xs.length; i++)
    for (let j = 1; j < zs.length; j++) {
      const x = xs[i - 1],
        z = zs[j - 1]
      if (cuts.some(([a, b, p, q]) => x >= a && x < b && z >= p && z < q)) continue
      for (const [cx, cz] of [
        [x, z],
        [x, zs[j]],
        [xs[i], z],
        [xs[i], z],
        [x, zs[j]],
        [xs[i], zs[j]],
      ]) {
        const u = (cx - left) / w,
          v = (front - cz) / d
        pos.push(u - 0.5, v - 0.5, 0)
        uv.push(u, v)
      }
    }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  geo.computeVertexNormals()
  const material = new T.MeshLambertMaterial({ map: groundArt(id, r) })
  const plane = form(g, geo, material, (left + right) / 2, 0, (back + front) / 2, w, d, 1, -half)
  plane.castShadow = false
  plane.name = id + '-paving'
}

// The geology, foliage and birds use flat colours baked into a small number of meshes.
function facets() {
  const positions = [],
    colors = []
  const palette = new Map()
  function triangle(a, b, c, color, light = 1) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
    if (!palette.has(color)) palette.set(color, new T.Color(color))
    const paint = palette.get(color)
    const r = paint.r * light,
      g = paint.g * light,
      blue = paint.b * light
    colors.push(r, g, blue, r, g, blue, r, g, blue)
  }
  function geometry() {
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    geo.computeVertexNormals()
    return geo
  }
  return {
    triangle,
    geometry,
    get count() {
      return positions.length / 3
    },
  }
}

function cliff(g, r, bounds) {
  const { left: l, right: h, back: b, front: f } = bounds
  const mesh = facets(),
    outline = []
  // Inset each layer along fixed rays towards the core. Offsetting each side
  // independently folds the lower triangles over each other at the corners.
  const halfDepth = Math.min(h - l, f - b) / 2
  function edge(x, z, dx, dz) {
    const n = Math.ceil(Math.hypot(dx, dz) / 2.77)
    for (let i = 0; i < n; i++) {
      const t = i === 0 ? 0 : (i + r() * 0.59 - 0.29) / n
      const a = x + t * dx,
        k = z + t * dz
      const mass = 0.58 + 0.22 * Math.sin(a * 0.41 + k * 0.17) + 0.2 * Math.sin(k * 0.55 - a * 0.25)
      outline.push({
        x: a,
        z: k,
        nx: (a - (l + h) / 2) / halfDepth,
        nz: (k - (b + f) / 2) / halfDepth,
        mass,
        split: r(),
      })
    }
  }
  edge(l, b, h - l, 0)
  edge(h, b, 0, f - b)
  edge(h, f, l - h, 0)
  edge(l, f, 0, b - f)
  const levels = [
    // depth, depth variation, inset, undercut, tone
    [1.53, 0, 0.25, 0, '#885749'],
    [2.19, 0.34, 0.29, 0.25, '#ae7452'],
    [2.72, 0.9, 0.58, 0.68, '#e7b980'],
    [2.97, 0.97, 0.48, 0.61, '#f5dba5'],
    [4.04, 1.29, 0.65, 0.88, '#ce956e'],
    [4.32, 1.39, 0.49, 0.98, '#ebba8e'],
    [5.37, 1.96, 0.86, 1.52, '#ab786c'],
    [5.83, 2.04, 0.74, 1.67, '#d3a08a'],
    [7.31, 2.9, 1.39, 2.27, '#876d76'],
    [8.92, 4.93, 2.35, 3.26, '#6d667b'],
    [10.7, 4.42, 5.14, 4.79, '#535772'],
  ]
  let last
  for (const [depth, spread, pull, rough, color] of levels) {
    const row = outline.map(({ x, z, nx, nz, mass, split }) => {
      const inset = pull + rough * (0.84 - mass * 0.65 + r() * 0.35)
      const drop = depth + spread * (mass * 0.54 + split * 0.36 + r() * 0.1)
      return [x - nx * inset, -drop, z - nz * inset]
    })
    if (last)
      for (let i = 0; i < row.length; i++) {
        const j = (i + 1) % row.length
        const shade = 0.79 + outline[i].split * 0.3
        mesh.triangle(last[i], last[j], row[i], color, shade)
        mesh.triangle(row[i], last[j], row[j], color, shade * (0.81 + 0.28 * r()))
      }
    last = row
  }
  const keel = [(l + h) / 2, -15.7, (b + f) / 2]
  for (let i = 0; i < last.length; i++) mesh.triangle(last[i], last[(i + 1) % last.length], keel, '#495779')
  const rock = new T.Mesh(mesh.geometry(), new T.MeshLambertMaterial({ vertexColors: true }))
  rock.name = 'CutStone'
  g.add(rock)
}

function veneer(r) {
  const map = texture(2048, 160, (c, w, h) => {
    const gradient = c.createLinearGradient(0, 0, 0, h)
    for (const [y, color] of [
      [0, '#68342c'],
      [0.145, '#aa6240'],
      [0.43, '#9e5437'],
      [0.64, '#8c442e'],
      [1, '#562e33'],
    ])
      gradient.addColorStop(y, color)
    c.fillStyle = gradient
    c.fillRect(0, 0, w, h)
    for (let i = 0; i < 960; i++) {
      const x = r() * w,
        y = r() * h
      c.strokeStyle = i % 3 ? '#56272a4a' : '#ffc57967'
      c.lineWidth = 0.45 + r() * 1.83
      c.beginPath()
      c.moveTo(x - 240, y)
      c.bezierCurveTo(x - 47, y - 7, x + 45, y + 7, x + 220, y + 1)
      c.stroke()
    }
    for (const y of [11, h - 14]) {
      c.fillStyle = '#eab971'
      c.fillRect(0, y, w, 2.4)
    }
  })
  map.wrapS = T.RepeatWrapping
  map.repeat.x = 5
  return new T.MeshLambertMaterial({ map })
}

function lantern(g, x, z, size = 1) {
  const p = group(g, x, 0, z)
  p.name = 'Lantern'
  p.scale.setScalar(size)
  box(p, stone, 0, 0.19, 0, 0.44, 0.39, 0.44)
  box(p, bronze, 0, 0.42, 0, 0.375, 0.09, 0.375)
  cyl(p, navy, 0, 1.22, 0, 0.088, 1.68)
  for (const y of [0.57, 1.92, 2.13]) cyl(p, gold, 0, y, 0, 0.138, 0.093)
  form(p, 'pot', jade, 0, 2.19, 0, 0.43, 0.22, 0.43)
  box(p, '#fff6ba', 0, 2.57, 0, 0.378, 0.599, 0.378)
  for (const s of sides) for (const q of sides) box(p, bronze, s * 0.2, 2.566, q * 0.2, 0.041, 0.62, 0.041)
  box(p, gold, 0, 2.886, 0, 0.546, 0.071, 0.546)
  form(p, 'cone', jade, 0, 3.076, 0, 0.79, 0.361, 0.79)
  form(p, 'stone', gold, 0, 3.319, 0, 0.173, 0.257, 0.173)
}

// Rail supports stay on the non-walkable lip. The river opening exactly matches
// the collision rails, including the two 1.5 m landings on the quays.
function balustrade(g, left, right, z) {
  const n = Math.ceil((right - left) / 3.1)
  if (n <= 0) return
  for (const [y, color, width, height] of [
    [0.102, stone, 0.224, 0.232],
    [0.435, jade, 0.083, 0.075],
    [0.793, navy, 0.126, 0.093],
    [0.861, gold, 0.149, 0.05],
  ]) {
    box(g, color, (left + right) / 2, y, z, right - left, height, width)
  }
  for (let j = 0; j <= n; j++) {
    const x = left + ((right - left) * j) / n
    box(g, stone, x, 0.494, z, 0.243, 0.944, 0.238)
    box(g, '#d6b484', x, 0.196, z, 0.34, 0.11, 0.297)
    box(g, stone, x, 0.923, z, 0.344, 0.117, 0.304)
    box(g, gold, x, 1, z, 0.282, 0.056, 0.28)
    if (j === n) continue
    const a = x + (0.5 * (right - left)) / n
    box(g, jade, a, 0.537, z, 0.063, 0.56, 0.073)
    box(g, gold, a, 0.48, z, 0.227, 0.227, 0.101, 0, 0, PI / 4)
  }
}

// Irregular outcrops and the little free-floating rocks share a closed, tapered
// shell. A single radial profile keeps the facets continuous between strata.
function outcrop(brush, r, x, y, z, width, depth, height, moss) {
  const sides = 7 + Math.floor(r() * 3)
  const rim = Array.from({ length: sides }, (_, i) => {
    const a = ((i + 0.28 * r()) * tau) / sides
    const radius = 0.81 + r() * 0.26
    return [Math.cos(a) * radius, Math.sin(a) * radius, r() - 0.5]
  })
  const drift = width * (r() - 0.5) * 0.61
  const hue = moss ? '#729950' : '#bb8f78'
  const core = [x + drift, y - height, z - depth * 0.23]
  let prev, lip
  for (const [d, s, color] of [
    [0, 0.81, hue],
    [0.075, 1, hue],
    [0.154, 0.99, '#d9a06c'],
    [0.371, 0.88, '#987165'],
    [0.435, 0.82, '#ba9081'],
    [0.753, 0.5, '#776176'],
  ]) {
    const row = rim.map(([u, w, h]) => [
      x + width * u * s + drift * d,
      y + height * (h * 0.085 - d),
      z + depth * (w * s - 0.23 * d),
    ])
    if (moss && s === 1) lip = row.reduce((a, b) => (b[2] > a[2] ? b : a))
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides
      const light = 0.78 + r() * 0.32
      if (prev) {
        brush.triangle(prev[i], prev[j], row[i], color, light)
        brush.triangle(row[i], prev[j], row[j], color, light * 0.93)
      } else brush.triangle([x, y + 0.043 * height, z], row[j], row[i], moss ? '#9fcb60' : '#d7a581', light)
    }
    prev = row
  }
  for (let i = 0; i < sides; i++) brush.triangle(prev[i], prev[(i + 1) % sides], core, '#555975', 0.83 + r() * 0.31)
  return lip
}

// Windblown meadow and sea glass on the ledges share the rock batch.
function cragGarden(brush, r, x, y, z, scale, crystal) {
  const at = (a, b, c) => [x + a * scale, y + b * scale, z + c * scale]
  for (let i = 0; i < 9; i++) {
    const u = (r() - 0.5) * 0.75,
      w = (r() - 0.5) * 0.47
    const size = 0.055 + r() * 0.088
    const top = at(u, 0.052 + size, w)
    const petal = i % 3 === 1 ? '#f9d489' : i % 3 === 2 ? '#fff4cf' : '#ffa4a9'
    for (let j = 0; j < 5; j++) {
      const a = (j * tau) / 5
      const off = (k, h, d) => at(u + size * Math.cos(a + k) * d, h, w + size * Math.sin(a + k) * d)
      const dark = off(0, -0.134, 0.46),
        tip = off(0.49, size * 0.88, 1.59),
        leaf = off(1.24, 0.041, 0.927)
      brush.triangle(dark, leaf, tip, j % 2 ? '#60a853' : '#42815d')
      brush.triangle(dark, tip, leaf, '#99cb5f')
      if (i % 2) {
        const stem = (k, h) => off(k, h, 0.128)
        brush.triangle(stem(0, -0.06), stem(0, 0.052 + size), stem(1.26, -0.06), '#488665')
        brush.triangle(stem(1.26, -0.06), stem(0, 0.052 + size), stem(1.26, 0.052 + size), '#488665')
        brush.triangle(top, off(1.2, size + 0.084, 0.64), off(0, size + 0.089, 0.64), petal)
      }
    }
  }
  if (!crystal) return
  for (const [u, w, height, width] of [
    [-0.09, -0.088, 0.72, 0.128],
    [0.082, -0.06, 0.41, 0.102],
    [-0.231, 0.032, 0.31, 0.08],
  ]) {
    const facet = (k, h) =>
      at(u * (1 + h) + width * Math.cos((k * tau) / 5), h * height, w + width * Math.sin((k * tau) / 5))
    const tip = at(2 * u, height, w)
    for (let j = 0; j < 5; j++) {
      const a = facet(j, -0.18),
        b = facet(j + 1, -0.18),
        c = facet(j, 0.68),
        d = facet(j + 1, 0.68)
      const tint = ['#8cf0e8', '#53aeca', '#277694', '#56daca', '#84d0de'][j]
      brush.triangle(a, c, b, tint, 0.9)
      brush.triangle(b, c, d, tint)
      brush.triangle(c, tip, d, j === 1 ? '#edfef2' : '#a4f8ed', 0.91 + 0.16 * r())
    }
  }
}

function ivy(brush, r, x, depth, lip) {
  // Folded, overlapping heart-shaped leaves catch light differently on each half.
  function leaf(u, y, z, size, tilt, paint) {
    const at = (a, b, h = 0) => [u + size * (a + tilt * b), y + size * (b - tilt * a), z + size * h]
    const mid = at(0, -0.09, 0.22)
    const shape = [
      at(0, 0.15),
      at(-0.22, 0.29),
      at(-0.48, 0.094),
      at(-0.385, -0.26, 0.079),
      at(0, -0.73, 0.14),
      at(0.403, -0.227, 0.048),
      at(0.456, 0.081),
      at(0.19, 0.283),
    ]
    for (let i = 0; i < shape.length; i++)
      brush.triangle(mid, shape[i], shape[(i + 1) % shape.length], paint, i > 3 ? 0.82 : 1.13)
  }
  const count = lip ? 3 : 4 + Math.floor(r() * 5)
  for (let i = 0; i < count; i++) {
    const u = lip ? lip[0] + (i - 1) * 0.246 : x + (i - count * 0.5) * 0.459
    const length = depth * (0.33 + 0.67 * r()) * (0.82 + 0.34 * Math.sin(i * PI * 0.83))
    const n = Math.ceil(length / (lip ? 0.256 : 0.357))
    let last = lip ?? [u, 0.11, 0.268]
    for (let j = 0; j < n; j++) {
      const k = u + (lip ? 0.094 : 0.172) * Math.sin(i + j * 0.766) + j * 0.019
      const h = (lip?.[1] ?? 0) - ((j + 0.25) * length) / n
      const z = lip ? lip[2] + 0.054 + 0.035 * j : 0.251 + 0.085 * Math.cos(i * 0.57)
      const base = [k, h, z]
      const size = (1 - (j / n) * 0.66) * (0.647 + r() * 0.268) * (lip ? 0.66 : 1)
      brush.triangle(last, [last[0] - 0.047, last[1], last[2]], base, '#477548')
      brush.triangle([k - 0.043, h, z], base, [last[0] - 0.047, last[1], last[2]], '#477548')
      leaf(k, h, z + 0.05, size, (i + j) % 2 ? 0.56 : -0.47, pick(r, ['#286f52', '#2a8962', '#449356', '#619a43']))
      leaf(
        k + 0.143,
        h + 0.106,
        z + 0.19,
        size * 0.659,
        (i + j) % 2 ? -0.57 : 0.62,
        pick(r, ['#72b44a', '#9dcb4f', '#52b369', '#87be56']),
      )
      if (!lip && r() < 0.21) {
        const b = [k + 0.176, h - 0.094, z + 0.37]
        for (let m = 0; m < 5; m++) {
          const a = (m * tau) / 5
          brush.triangle(
            b,
            [b[0] + 0.142 * Math.cos(a), b[1] + 0.142 * Math.sin(a), b[2] - 0.043],
            [b[0] + 0.128 * Math.cos(a + 0.95), b[1] + 0.128 * Math.sin(a + 0.95), b[2]],
            '#ffe297',
          )
        }
      }
      last = base
    }
  }
}

function caseCrest(face, x, tint) {
  const p = group(face, x, -2.71, 1.07)
  p.rotation.x = -0.26
  // Enamel sun and feathered brass wings, set into the front of each box.
  for (const [rad, z, color] of [
    [2.35, 0, bronze],
    [2.24, 0.135, gold],
    [2.05, 0.259, navy],
    [1.78, 0.372, tint],
    [0.704, 0.463, navy],
    [0.529, 0.582, gold],
  ]) {
    cyl(p, color, 0, 0, z, rad, 0.18, half)
  }
  for (let i = 0; i < 24; i++) {
    const a = (i * tau) / 24
    box(p, gold, 1.906 * Math.sin(a), 1.906 * Math.cos(a), 0.396, 0.068, i % 3 ? 0.159 : 0.314, 0.083, 0, 0, -a)
    if (i % 3 === 0)
      form(
        p,
        'stone',
        i % 6 ? '#e7b869' : '#fff3b6',
        1.064 * Math.sin(a),
        1.064 * Math.cos(a),
        0.481,
        0.54,
        i % 6 ? 1.141 : 1.638,
        0.303,
        0,
        0,
        -a,
      )
  }
  for (const s of sides) {
    for (let j = 0; j < 3; j++) {
      const corner = group(p, s * (3.67 + j * 0.466), -0.47 + j * 0.58, 0.036)
      corner.rotation.z = s * (0.23 + j * 0.063)
      box(corner, bronze, 0, 0, 0, 4.17 + j * 0.46, 0.604, 0.14)
      box(corner, gold, 0, 0.034, 0.117, 4.08 + j * 0.46, 0.413, 0.121)
      box(corner, tint, 0, 0.047, 0.209, 3.83 + j * 0.46, 0.126, 0.072)
    }
    rod(p, bronze, s * 1.766, -1.018, 0.17, s * 1.766, -3.362, 0.173, 0.054)
    form(p, 'stone', gold, s * 1.766, -3.568, 0.173, 0.592, 0.819, 0.539)
  }
  rod(p, gold, 0, 2.29, -0.074, 0, 2.45, -1.66, 0.094)
  form(p, 'stone', '#87f5eb', 0, 0, 0.76, 0.706, 1.079, 0.494)
  rod(p, gold, 0, -2.06, 0, 0, -3.19, 0, 0.081)
  form(p, 'stone', gold, 0, -2.508, 0, 0.876, 0.76, 0.69)
  form(p, 'stone', '#5ce1d8', 0, -3.962, 0, 1.24, 2.344, 1.183)
}

function windowBox(p, r, x, tint) {
  box(p, '#975a45', x, 0.117, 0.262, 3.64, 0.497, 0.729)
  box(p, tint, x, 0.167, 0.34, 3.68, 0.306, 0.687)
  box(p, gold, x, 0.354, 0.325, 3.81, 0.073, 0.836)
  for (const s of sides) {
    box(p, gold, x + s * 1.394, 0.117, 0.291, 0.081, 0.48, 0.863)
    rod(p, bronze, x + s * 1.394, -0.596, 0.071, x + s * 1.394, -0.094, 0.621, 0.061)
  }
  const colors = pick(r, [
    ['#fff7d5', '#f3b45e', '#ff8259'],
    ['#f498b5', '#fff1ce', '#ee6d93'],
    ['#f2dcff', '#b497e2', '#eaacd8'],
  ])
  for (let i = -4; i <= 4; i++) {
    const u = x + i * 0.407,
      h = 0.469 + 0.19 * r()
    form(p, 'stone', i % 2 ? '#518943' : '#85af49', u, h - 0.078, 0.435, 0.697, 0.581, 0.732)
    for (let j = 0; j < 3; j++) {
      const y = h + 0.261 - 0.08 * j
      form(p, 'stone', colors[j], u + r() * 0.392 - 0.194, y, 0.38 + j * 0.167, 0.21 + r() * 0.096, 0.198, 0.248)
    }
  }
}

function relief(face, r, length, quay, crest, tint, opening) {
  const brush = facets()
  const edge = length / 2
  const flora = seeded(Math.round(length * 638))
  const tendrils = seeded(Math.round(length * 829))
  if (crest) caseCrest(face, 0, tint)
  for (let x = -edge + 3.01; x < edge - 2.02; x += 6.36 + r() * 7.56) {
    if (crest && Math.abs(x) < 7.91) continue
    if (opening != null && Math.abs(x - opening) < bridge.width / 2 + 2.72) continue
    let trail = quay ? 1.41 : 3.26 + r() * 4.96
    if (!quay && r() > 0.19) {
      const width = 1.85 + r() * 3.94,
        h = 5.79 + r() * 4.63
      const y = -2.06 - r() * 2.38
      const depth = 2.17 + r() * 1.14,
        moss = r() > 0.44
      const lip = outcrop(brush, r, x, y, -1.42, width, depth, h, moss)
      // Root the smaller tendrils on an actual mossy shelf, clear of the
      // inlaid case. Their random stream must not move the other gardens.
      if (lip && lip[2] > 0) ivy(brush, tendrils, x, h * 0.57, lip)
      if (moss) cragGarden(brush, flora, x, y + h * 0.027, depth * 0.615 - 1.42, 1.29, flora() > 0.64)
      if (r() > 0.29)
        outcrop(
          brush,
          r,
          x + width * 0.89,
          y - 0.36 - r() * 1.01,
          -1.17,
          width * 0.46,
          1.58 + r() * 0.75,
          h * 0.867,
          false,
        )
      trail = Math.min(trail, -y + 0.38)
    }
    if (r() > 0.38) windowBox(face, r, x, tint)
    if (r() > 0.13) ivy(brush, r, x + (r() - 0.5) * 1.87, trail)
  }
  if (brush.count) {
    const stonework = new T.Mesh(brush.geometry(), new T.MeshLambertMaterial({ vertexColors: true }))
    stonework.name = 'RimGardens'
    face.add(stonework)
  }
}

function cornerLamp(face, x, z) {
  const p = group(face, x, 0, z)
  for (const [y, rad, height, color] of [
    [-1.008, 0.645, 1.79, navy],
    [-1.97, 0.538, 0.193, gold],
    [-0.262, 0.714, 0.125, gold],
    [-0.07, 0.742, 0.253, stone],
    [0.502, 0.541, 0.926, stone],
    [1, 0.585, 0.149, gold],
  ]) {
    cyl(p, color, 0, y, 0, rad, height)
  }
  form(p, 'stone', jade, 0, -2.55, 0, 1.131, 1.19, 1.131)
  form(p, 'stone', gold, 0, -3.134, 0, 0.384, 0.437, 0.384)
  lantern(p, 0, 0, 1.37)
  for (const s of sides) {
    const a = s * 0.273
    rod(p, bronze, 0, 1.04, 0, a, 1.476, a, 0.057)
    rod(p, bronze, a, 1.476, a, 0, 2.441, 0, 0.057)
    rod(p, bronze, 0, 1.04, 0, a, 1.476, -a, 0.057)
    rod(p, bronze, a, 1.476, -a, 0, 2.441, 0, 0.057)
  }
}

function casing(g, id, r, wood) {
  const deck = decks[id]
  const bounds = {
    left: id === 'town' ? seam + strait : deck.left - 0.98,
    right: id === 'campus' ? seam - strait : deck.right + 0.98,
    front: id === 'station' ? deck.front : deck.front + 0.98,
    back: id === 'station' ? deck.back - 0.98 : deck.back,
  }
  const { left, right, back, front } = bounds
  const x = (left + right) / 2,
    z = (back + front) / 2,
    w = right - left,
    d = front - back
  const frame = group(g)
  frame.name = 'WalnutCase'
  cliff(g, r, bounds)
  box(frame, wood, x, -0.904, z, w, 1.366, d)
  for (const [y, height, overhang, color] of [
    [-0.098, 0.18, 0.072, stone],
    [-0.216, 0.071, 0.194, gold],
    [-0.297, 0.092, 0.066, bronze],
    [-1.457, 0.079, 0.071, gold],
    [-1.564, 0.151, 0.145, navy],
    [-1.669, 0.094, 0.241, gold],
    [-1.777, 0.123, -0.14, bronze],
  ])
    box(frame, color, x, y, z, w + overhang, height, d + overhang)
  function jewel(p, a) {
    // Inlaid lozenges, catches and short seams of brass.
    for (const s of sides) box(p, gold, a + s * 1.665, -0.842, 0.063, 2.13, 0.061, 0.087)
    box(p, gold, a, -0.848, 0.097, 0.782, 0.782, 0.115, 0, 0, PI / 4)
    box(p, inlays[id], a, -0.848, 0.174, 0.575, 0.575, 0.092, 0, 0, PI / 4)
    box(p, '#fff0b8', a, -0.848, 0.233, 0.214, 0.214, 0.081, 0, 0, PI / 4)
  }
  // Each face uses local X along the grain and local +Z towards the sky.
  for (const [cx, cz, angle, length] of [
    [x, front, 0, w],
    [right, z, half, d],
    [x, back, PI, w],
    [left, z, -half, d],
  ]) {
    const p = group(frame, cx, 0, cz, angle)
    const side = angle === half || angle === -half
    const split = side && ((id === 'campus' && angle === half) || (id === 'town' && angle === -half))
    const quay = !side && (id === 'station' ? angle === 0 : angle === PI)
    const gap = quay && id !== 'campus'
    const mid = (bridge.from.x - x) * Math.cos(angle)
    const edge = length / 2
    if (!split) {
      if (gap) {
        balustrade(p, -edge + 0.52, mid - bridge.width / 2 - 0.13, 0.01)
        balustrade(p, mid + bridge.width / 2 + 0.13, edge - 0.52, 0.01)
      } else {
        const end = id === 'campus' && angle === 0 ? edge + 0.593 : edge - 0.5
        balustrade(p, -edge + 0.5, end, quay ? 0.012 : -0.29)
      }
    }
    for (const s of sides) {
      box(p, gold, s * (edge - 0.444), -0.865, 0.054, 0.943, 1.215, 0.135)
      box(p, bronze, s * (edge - 0.444), -0.856, 0.124, 0.737, 1.046, 0.056)
      box(p, gold, s * (edge - 0.444), -0.846, 0.177, 0.429, 0.429, 0.109, 0, 0, PI / 4)
      const outsideCorner = Math.abs(cx + s * (edge - 0.278) * Math.cos(angle) - seam) > 1.32
      if (!side && outsideCorner) cornerLamp(p, s * (edge - 0.278), quay ? 0.004 : -0.204)
    }
    if (split) continue
    const crest = id === 'station' ? side : angle === 0
    relief(p, r, length, quay, crest, inlays[id], gap ? mid : null)
    const n = Math.max(2, Math.round(length / 12.1))
    for (let i = 0; i < n; i++) {
      const a = -edge + ((i + 0.5) * length) / n
      if (gap && Math.abs(a - mid) < bridge.width * 0.5 + 2) continue
      jewel(p, a)
    }
  }
  if (id === 'campus') {
    // A short exposed return beyond the town, then the two narrow strips of
    // blocked garden wall on either side of the avenue.
    const length = deck.front - decks.town.front
    const turn = group(frame, seam + 0.265, 0, front - length / 2, half)
    box(turn, stone, 0, -0.116, 0, length + 0.04, 0.222, 1.331)
    box(turn, gold, 0, -0.24, 0, length + 0.098, 0.092, 1.446)
    box(turn, wood, 0, -0.896, 0, length, 1.29, 1.318)
    jewel(group(turn, 0, 0, 0.659), 0)
    box(turn, navy, 0, -1.54, 0, length + 0.061, 0.165, 1.38)
    box(turn, gold, 0, -1.665, 0, length + 0.105, 0.092, 1.46)
    balustrade(turn, -length / 2 + 0.72, length / 2 - 0.276, 0.375)
    for (const [a, b] of [
      [RIVER.front, crossing - avenue.width / 2],
      [crossing + avenue.width / 2, decks.town.front],
    ]) {
      const p = group(frame, seam, 0, (a + b) / 2, half)
      box(p, '#337488', 0, -0.533, 0, b - a, 0.312, 0.796)
      box(p, '#65e3e0', 0, -0.352, 0, b - a, 0.067, 0.795)
      box(p, navy, 0, -0.171, 0, b - a - 0.44, 0.336, 0.274)
      balustrade(p, -(b - a) / 2 + 0.245, (b - a) / 2 - 0.245, 0)
    }
  }
  batchPaint(frame)
}

// Trees remain individually hideable by the follow camera. A handful of coloured
// geometry templates give each crown a single draw, including flowers and branches.
function grove(zoneGroups, r) {
  const trees = [],
    templates = new Map()
  const material = new T.MeshLambertMaterial({ vertexColors: true })
  const seedling = new T.IcosahedronGeometry(1, 0).attributes.position
  const spray = new T.IcosahedronGeometry(1, 1).attributes.position
  function model(type, variant) {
    const key = type + variant
    if (templates.has(key)) return templates.get(key)
    const brush = facets(),
      clusters = []
    function cluster(x, y, z, rx, ry, rz, color, large = false) {
      const src = large ? spray : seedling
      const points = []
      clusters.push({ start: brush.count, end: brush.count + src.count, x, y, z, rx, ry, rz })
      for (let i = 0; i < src.count; i++) {
        const a = src.getX(i),
          b = src.getY(i),
          c = src.getZ(i)
        const lump = 1 + 0.069 * Math.sin(5 * a + 4 * b + 3 * c + x * 7 + z * 5)
        points.push([x + rx * a * lump, y + ry * b * lump, z + rz * c * lump])
      }
      for (let i = 0; i < points.length; i += 3) {
        const t = (points[i][1] - y) / ry
        brush.triangle(points[i], points[i + 1], points[i + 2], color, 0.93 + t * 0.122 + r() * 0.038)
      }
    }
    // Flowers are fans with a notch between petals. They turn up towards the
    // viewer and have a distinct warm centre even in a close shot of the gate.
    function rosette(x, y, z, yaw, size, tint) {
      const ca = Math.cos(yaw),
        sa = Math.sin(yaw)
      const center = [x, y, z]
      const at = (angle, radius, h) => {
        const u = Math.cos(angle) * radius * size,
          q = Math.sin(angle) * radius * size
        return [x + u * ca + sa * (h - q * 0.58), y + q * 0.813 + h * 0.58, z - u * sa + ca * (h - q * 0.58)]
      }
      for (let i = 0; i < 5; i++) {
        const a = (tau * i) / 5
        const l = at(a - 0.61, 0.398, 0.013),
          b = at(a - 0.286, 0.94, 0.024),
          d = at(a + 0.286, 0.94, 0.024),
          p = at(a + 0.61, 0.398, 0.013)
        brush.triangle(center, l, b, tint)
        brush.triangle(center, b, d, tint)
        brush.triangle(center, d, p, tint)
        brush.triangle(at(a, 0, 0.026), at(a - 0.635, 0.208, 0.022), at(a + 0.635, 0.208, 0.022), '#e99153')
      }
    }
    function stem(a, b, w, u, color) {
      const from = v(...a),
        to = v(...b),
        up = to.clone().sub(from).normalize()
      const axis = v(0, 0, 1).cross(up).normalize(),
        side = up.clone().cross(axis)
      const circle = []
      for (let i = 0; i < 7; i++) {
        const angle = (i * tau) / 7
        const dir = axis.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle))
        circle.push([from.clone().addScaledVector(dir, w).toArray(), to.clone().addScaledVector(dir, u).toArray()])
      }
      for (let i = 0; i < 7; i++) {
        const [x, y] = circle[i],
          [nextBase, nextTip] = circle[(i + 1) % 7]
        brush.triangle(x, nextBase, y, color)
        brush.triangle(y, nextBase, nextTip, color)
        // Flared palm rings expose their top face around the narrower next joint.
        if (u > w) brush.triangle(y, nextTip, b, color, 1.12)
      }
    }
    if (type === 'palm') {
      const top = [0.63, 4.5, 0]
      for (let i = 0; i < 12; i++) {
        const t = i / 12,
          next = (i + 1) / 12
        stem(
          [top[0] * t * t, t * 4.5, 0],
          [top[0] * next * next, 4.5 * next, 0],
          0.176 - 0.071 * t,
          0.202 - 0.072 * t,
          i % 3 ? '#b78954' : '#996443',
        )
      }
      for (let j = 0; j < 12; j++) {
        const a = j * 2.4,
          dx = Math.cos(a),
          dz = Math.sin(a)
        const span = 1.85 + r() * 0.96,
          rise = 1.25 + 1.97 * r()
        function leaf(t, width = 0) {
          return [
            top[0] + dx * t * span + width * dz,
            4.47 + rise * t - 2.67 * t * t - Math.abs(width) * 0.42,
            dz * t * span - width * dx,
          ]
        }
        const color = pick(r, ['#348767', '#519d56', '#87bb50', '#64ad71'])
        for (let k = 0; k < 9; k++) {
          const t = k / 9,
            q = (k + 1) / 9
          const w = 0.09 + 0.46 * Math.sin(PI * t)
          const m = leaf(t),
            n = leaf(q)
          for (const sign of sides) {
            const edge = leaf(t + 0.041, w * sign)
            const tip = leaf(q + 0.037, w * sign * 0.79)
            const end = leaf(q, w * sign * 0.34)
            const points = [m, edge, tip, end, n]
            if (sign > 0) points.reverse()
            for (let i = 1; i < 4; i++) {
              brush.triangle(points[0], points[i], points[i + 1], color, 1.04)
              brush.triangle(points[0], points[i + 1], points[i], color, 0.78)
            }
          }
        }
      }
      for (let i = 0; i < 4; i++)
        cluster(0.63 + 0.22 * Math.sin(i * half), 4.28, 0.22 * Math.cos(i * half), 0.185, 0.218, 0.18, '#ca8f3e')
    } else if (type === 'cypress') {
      stem([0, 0, 0], [0, 3.62, 0], 0.175, 0.058, '#79503c')
      const colors = ['#2a785a', '#388763', '#479951', '#63ac54', '#91bf4b']
      for (let i = 0; i < 5; i++) {
        const radius = (1.24 - 0.165 * i) * (0.85 + 0.11 * variant)
        const y = 2.06 + 0.47 * i
        cluster(0, y, 0, radius, 0.793, radius, colors[i], true)
        for (let j = 0; j < 7; j++) {
          const a = (tau * j) / 7 + i * 1.46
          const span = radius * (0.56 + r() * 0.28)
          cluster(
            Math.sin(a) * span,
            y - 0.09 + r() * 0.26,
            Math.cos(a) * span,
            radius * 0.37,
            0.47,
            radius * 0.439,
            colors[Math.min(4, i + (j % 2))],
          )
        }
      }
    } else {
      const cherry = type === 'cherry'
      const shades = cherry
        ? [
            ['#bd5579', '#de7098', '#ed92b2', '#ffacc3', '#ffced7', '#ffe0dc'],
            ['#c26082', '#e17c98', '#f39cae', '#ffb4be', '#ffced0', '#ffe3df'],
            ['#c45888', '#dd6b97', '#ed8cae', '#ffa4c0', '#ffbfcc', '#ffdbd6'],
          ][variant]
        : [
            ['#27694f', '#418554', '#599f50', '#87ba50', '#9ed350', '#d4e976'],
            ['#326853', '#337e55', '#489858', '#65b86a', '#8dcd68', '#b4df75'],
            ['#356c58', '#468b52', '#759d39', '#9aba48', '#cbd854', '#eddf82'],
            ['#215a58', '#367762', '#40996b', '#5bb373', '#87ca77', '#b3dc81'],
          ][variant]
      const width = cherry ? 1.05 : variant === 3 ? 0.79 : 0.95
      const trunk = cherry ? '#784c43' : '#875938'
      stem([0, 0, 0], [0, 1.89, 0], 0.191, 0.11, trunk)
      for (let i = 0; i < 4; i++)
        stem([0, 0.44, 0], [0.268 * Math.cos(i * half), 0.018, 0.268 * Math.sin(i * half)], 0.09, 0.044, trunk)
      for (let i = 0; i < 10; i++) {
        const a = i * 2.4
        const rad = (i < 6 ? 1.04 : i < 9 ? 0.59 : 0.108) * width
        const u = Math.sin(a) * rad,
          z = Math.cos(a) * rad
        const y = 2.38 + (i < 6 ? 0 : i < 9 ? 0.55 : 0.95) + r() * 0.21
        const size = 0.834 + r() * 0.239
        if (i < 6) {
          const elbow = [u * 0.69, 1.63 + r() * 0.29, z * 0.66]
          stem([0, 1.08 + r() * 0.27, 0], elbow, 0.111, 0.074, trunk)
          stem(elbow, [u, y, z], 0.084, 0.049, trunk)
        }
        const shade = i < 6 ? 1 : i < 9 ? 2 : 3
        cluster(u, y, z, size * width, size * 0.827, size * width, shades[shade], true)
        const lobes = cherry ? 7 : 5
        for (let j = 0; j < lobes; j++) {
          const ang = ((j + r() * 0.45) * tau) / lobes
          const height = 0.16 + r() * 0.527
          const radius = size * width * Math.sqrt(1 - height ** 2) * 0.846
          const qx = u + Math.sin(ang) * radius,
            qz = z + Math.cos(ang) * radius,
            qy = y + height * 0.897
          const s = 0.357 + r() * 0.231
          cluster(qx, qy, qz, s, s * 0.81, s * 0.974, shades[shade + (height > 0.49 ? 2 : 1)])
          if (cherry) {
            const tint = j % 3 ? '#fff6e6' : '#ffcacc'
            rosette(
              qx + Math.sin(ang) * s * 0.768,
              qy + s * 0.431,
              qz + Math.cos(ang) * s * 0.768,
              ang,
              0.106 + r() * 0.091,
              tint,
            )
          } else if (j % 2 === 0) {
            // Pairs of folded leaf tips interrupt the round silhouette.
            const x0 = qx,
              y0 = qy + s * 0.661,
              z0 = qz
            for (const side of sides) {
              const t = ang + side * 0.82
              const tip = [x0 + Math.sin(t) * 0.286, y0 + 0.184, z0 + Math.cos(t) * 0.286]
              const l = [x0 - 0.121 * Math.cos(t), y0 + 0.127, z0 + 0.121 * Math.sin(t)]
              const h = [x0 + 0.121 * Math.cos(t), y0 + 0.127, z0 - 0.121 * Math.sin(t)]
              brush.triangle([x0, y0, z0], l, tip, shades[shade + 2])
              brush.triangle([x0, y0, z0], tip, h, shades[shade + 2], 0.81)
            }
          }
        }
      }
    }
    const geo = brush.geometry()
    const { position, normal } = geo.attributes
    const smooth = v(),
      flat = v()
    for (const { start, end, x, y, z, rx, ry, rz } of clusters) {
      for (let i = start; i < end; i++) {
        smooth
          .set(
            (position.getX(i) - x) / (rx * rx),
            (position.getY(i) - y) / (ry * ry),
            (position.getZ(i) - z) / (rz * rz),
          )
          .normalize()
        flat.fromBufferAttribute(normal, i).lerp(smooth, 0.68).normalize()
        normal.setXYZ(i, flat.x, flat.y, flat.z)
      }
    }
    templates.set(key, geo)
    return geo
  }
  function put(id, x, z, size, type, variant) {
    const tree = new T.Mesh(model(type, variant), material)
    tree.name = type
    tree.castShadow = tree.receiveShadow = true
    tree.position.set(x, 0, z)
    tree.rotation.y = tau * r()
    tree.scale.setScalar(size)
    const plaza = getLandmark('plaza'),
      gate = getLandmark('school-gate')
    const clearance = gate.z - gate.d / 2 - z
    // Lean the crowns at the two rear courtyards and the wisteria pergola.
    // Leave the roots, shadow centres and walkable gaps at their authored positions.
    const trellis = type === 'cherry' && Math.abs(x - gate.x) < gate.w / 2 && clearance > 0 && clearance < 2.55 * size
    const court =
      id === 'campus' && z < plaza.z - 6 && Math.abs(x - plaza.x) > 6 && Math.hypot(x - plaza.x, z - plaza.z) < 13
    if (trellis || court) {
      tree.rotation.y = trellis ? 0 : Math.atan2(plaza.x - x, plaza.z - z)
      tree.geometry = tree.geometry.clone()
      const pos = tree.geometry.attributes.position
      for (let i = 0; i < pos.count; i++)
        pos.setZ(i, pos.getZ(i) - (trellis ? 0.52 : 0.36) * Math.max(0, pos.getY(i) - 0.49))
      // Transform normals consistently with the bend instead of flattening the canopy.
      const normals = tree.geometry.attributes.normal
      const n = v()
      for (let i = 0; i < normals.count; i++) {
        if (pos.getY(i) < 0.49) continue
        n.fromBufferAttribute(normals, i)
        n.y += n.z * (trellis ? 0.52 : 0.36)
        n.normalize()
        normals.setXYZ(i, n.x, n.y, n.z)
      }
    }
    zoneGroups[id].add(tree)
    trees.push(tree)
  }
  for (const id of Object.keys(zoneGroups)) {
    for (const { x, z } of ZONES[id].trees) {
      const slender =
        (id === 'station' && z < -50) ||
        x < -111 ||
        (id === 'campus' && x === -35 && z > 21) ||
        (id === 'town' && [4, 89, 94].includes(x))
      put(id, x, z, 1.06 + r() * 0.34, slender ? 'cypress' : 'tree', Math.floor(r() * 4))
    }
  }
  for (const [x, z, size] of park.cherry) put('town', x, z, size, 'cherry', Math.floor(r() * 3))
  for (const { x, z } of ZONES.town.palms) put('town', x, z, 1.12 + r() * 0.32, 'palm', Math.floor(r() * 3))
  return trees
}

function bench(g, x, z) {
  const seat = group(g, x, 0, z)
  for (const s of sides) {
    box(seat, navy, s * 1.026, 0.328, 0, 0.122, 0.656, 0.684)
    box(seat, jade, s * 1.026, 0.867, -0.298, 0.134, 0.852, 0.091, -0.08)
    box(seat, gold, s * 1.15, 0.814, 0, 0.122, 0.091, 0.649)
    box(seat, navy, s * 1.15, 0.686, 0.225, 0.079, 0.246, 0.083)
  }
  for (let i = -1; i <= 1; i++) {
    box(seat, '#c18352', 0, 0.61, i * 0.204, 2.564, 0.09, 0.188)
    box(seat, '#b4724e', 0, 1.054 + i * 0.166, -0.246 - 0.02 * i, 2.568, 0.148, 0.082, -0.1)
  }
}

function streetDetails(zones, r) {
  const town = group(zones.town)
  for (const p of park.benches) bench(town, p.x, p.z)
  const stop = getLandmark('stop').obstacles[3]
  const kiosk = group(town, stop.x, 0, stop.z)
  bench(kiosk, 0, 0)
  for (const s of sides) {
    box(kiosk, jade, s * 1.281, 1.561, -0.342, 0.122, 3.122, 0.132)
    rod(kiosk, jade, s * 1.28, 2.37, -0.343, s * 1.28, 3.12, 0.766, 0.064)
  }
  box(kiosk, navy, 0, 3.231, 0.23, 3.31, 0.134, 2.15, 0.115)
  for (let j = -4; j <= 4; j++)
    box(kiosk, j % 2 ? stone : '#69adbf', j * 0.351, 3.305, 0.239, 0.345, 0.066, 2.189, 0.114)
  box(kiosk, gold, 0, 3.132, 1.331, 3.36, 0.104, 0.093)
  const railway = group(zones.station)
  const rail = getLandmark('station').obstacles[0]
  // End-of-line buffers sit on the projecting rim beyond the route bounds.
  for (const s of sides) {
    const x = s < 0 ? decks.station.left - 0.568 : decks.station.right + 0.568
    const stop = group(railway, x, 0, rail.z, s * half)
    box(stop, navy, 0, 0.637, 0, 2.77, 1.271, 0.286)
    box(stop, '#df9955', 0, 1.114, -0.178, 2.89, 0.38, 0.077)
    for (let i = -3; i <= 3; i++) box(stop, navy, i * 0.39, 1.116, -0.227, 0.16, 0.382, 0.042, 0, 0, -0.39)
    for (const q of sides) {
      cyl(stop, bronze, q * 0.79, 0.751, -0.164, 0.275, 0.331, half)
      cyl(stop, stone, q * 0.79, 0.751, -0.343, 0.19, 0.051, half)
      cyl(stop, navy, q * 1.094, 1.633, 0, 0.079, 0.877)
      form(stop, 'stone', '#ec8052', q * 1.094, 2.107, 0, 0.272, 0.359, 0.272)
    }
  }
  for (const id of Object.keys(zones)) {
    const gardens = group(zones[id])
    const beds = id === 'town' ? [...ZONES[id].trees, ...park.cherry.map(([x, z]) => ({ x, z }))] : ZONES[id].trees
    for (const { x, z } of beds) {
      for (let j = 0; j < 7; j++) {
        const a = ((j + r() * 0.59) * tau) / 7
        const u = x + Math.sin(a) * 0.461,
          p = z + Math.cos(a) * 0.461
        form(gardens, 'stone', j % 2 ? '#649f45' : '#90ba4c', u, 0.159, p, 0.438, 0.336, 0.405, 0, a)
        form(gardens, 'stone', pick(r, ['#ffe388', '#fff4d5', '#ed99a1']), u, 0.296, p, 0.149, 0.112, 0.156)
      }
    }
    batchPaint(gardens)
  }
  batchPaint(town)
  batchPaint(railway)
}

// Cloisonné feathers fan inward above the crossing, with clear headroom
// through the middle and both feet centred on the actual hedge gap.
function gateWing(p, sign) {
  const glass = facets()
  for (let i = 0; i < 3; i++) {
    const span = 3.42 - 0.943 * i
    const bottom = 2.98 + i * 0.714
    const along = (q, y, z = 0) => [-sign * q, y, z]
    const root = along(0, bottom),
      knee = along(0.47, bottom + 0.76)
    const tip = along(span, bottom + 2.64 - i * 0.238)
    const upper = along(span * 0.66, bottom + 2.39 - i * 0.162)
    const mid = along(0.81, bottom + 1.673 - 0.077 * i)
    const centre = along(span * 0.441, bottom + 1.619 - i * 0.1, 0.095)
    const points = [root, knee, tip, upper, mid]
    for (let j = 0; j < points.length; j++) {
      const a = points[j],
        b = points[(j + 1) % points.length]
      glass.triangle(centre, a, b, ['#428e9f', '#77dcdb', '#b4fff0', '#67c0ca', '#366776'][j])
      rod(p, j === 1 || j === 2 ? gold : navy, ...a, ...b, j === 1 ? 0.089 : 0.064)
    }
    const socket = along(span * 0.78, bottom + 2.286 - i * 0.174, 0.117)
    rod(p, stone, ...centre, ...socket, 0.039)
  }
  const wing = new T.Mesh(glass.geometry(), new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide }))
  wing.castShadow = wing.receiveShadow = true
  p.add(wing)
  for (const face of sides) {
    cyl(p, gold, 0, 4.039, 0.299 * face, 0.457, 0.135, half)
    cyl(p, jade, 0, 4.039, 0.371 * face, 0.322, 0.112, half)
    box(p, '!#93fffa', 0, 4.039, 0.451 * face, 0.286, 0.286, 0.076, 0, 0, PI / 4)
    box(p, '!#98ffff', 0, 2.198, face * 0.201, 0.163, 2.626, 0.077)
  }
}

// Seen along the dividing rail, the near finial can cover the entire walker.
// Fade just that wing on the line from the outdoor camera to its walking target.
// Keep shadows, collision and both halves of the bridge deck fixed.
function wingSightline(post, sign) {
  batchPaint(post).userData.cutaway = true
  const base = post.localToWorld(v(0, 0, 0))
  const crown = post.localToWorld(v(0, 5.1, 0))
  const tip = post.localToWorld(v(-sign * 3.4, 5.64, 0))
  const ray = new T.Ray(),
    eye = v(0, 0, 0)
  function reveal(renderer, scene, camera, geometry, material) {
    material.opacity = 1
    camera.getWorldDirection(ray.direction)
    if (camera.isPerspectiveCamera && ray.direction.y < -0.01) {
      camera.getWorldPosition(eye)
      ray.origin.copy(eye).addScaledVector(ray.direction, (1.15 - eye.y) / ray.direction.y)
      ray.origin.y = 0.56
      ray.direction.subVectors(eye, ray.origin).normalize()
      const d = Math.min(ray.distanceSqToSegment(base, crown), ray.distanceSqToSegment(crown, tip))
      material.opacity = 0.025 + 0.975 * T.MathUtils.smoothstep(d, 0.46, 2.36)
    }
    material.depthWrite = material.opacity === 1
  }
  post.traverse(node => {
    if (!node.isMesh) return
    node.material = node.material.clone()
    node.material.transparent = true
    node.onBeforeRender = reveal
  })
}

function skyBridge(root, link) {
  const overWater = link === bridge
  const { x, z } = link.from,
    w = link.width
  const span = overWater ? bridge.south.z - bridge.north.z : avenueSpan
  const p = group(root, x, 0, z, overWater ? 0 : half)
  p.name = overWater ? 'CanalBridge' : 'AvenueBridge'
  const map = texture(576, 816, (c, W, H) => {
    c.scale(W / w, H / span)
    c.translate(w / 2, span / 2)
    c.fillStyle = '#f5dfb4'
    c.fillRect(-w / 2, -span / 2, w, span)
    const drive = overWater ? canalLane : avenueLane
    for (let i = 0; i < 21; i++) {
      const y = (i * span) / 21 - span / 2
      c.fillStyle = i % 2 ? '#4b99b4' : '#529fba'
      c.fillRect(-drive / 2, y, drive, span / 21 + 0.016)
      c.fillStyle = '#88c8d3'
      c.fillRect(-drive / 2, y, drive, 0.031)
      if (i % 2) {
        c.fillStyle = '#d8ffff'
        c.fillRect(-0.06, y, 0.12, span / 21)
      }
    }
    for (const s of sides) {
      c.fillStyle = '#286990'
      c.fillRect((drive * s) / 2, -span / 2, -s * 0.474, span)
      c.fillStyle = '#ffe093'
      c.fillRect((drive / 2 - 0.14) * s, -span / 2, -s * 0.073, span)
      c.fillStyle = '#fffde2'
      c.fillRect((drive / 2 - 0.53) * s, -span / 2, -s * 0.109, span)
      c.fillStyle = '#bdfbfa'
      c.fillRect((drive / 2 - 0.396) * s, -span / 2, -s * 0.091, span)
      c.fillStyle = '#b98f5b'
      c.fillRect((w / 2 - 0.14) * s, -span / 2, -s * 0.057, span)
      for (let n = 0; n < 12; n++) {
        const at = ((n + 0.5) / 12 - 0.5) * span
        c.save()
        c.translate((w + drive) * 0.25 * s, at)
        c.rotate(PI / 4)
        c.fillStyle = '#ba9156'
        c.fillRect(-0.127, -0.127, 0.254, 0.254)
        c.fillStyle = '#fff5cd'
        c.fillRect(-0.069, -0.069, 0.138, 0.138)
        c.restore()
      }
      if (!overWater) {
        for (let j = -5; j <= 5; j++) {
          c.fillStyle = '#fff9d8'
          c.fillRect(j * 0.641 - 0.17, s * 2.92 - 1.086, 0.34, 2.17)
        }
      }
    }
    for (let i = 0; i < 8; i++) {
      c.rotate(PI / 4)
      c.beginPath()
      c.moveTo(0, 0)
      c.lineTo(-0.46, 0.657)
      c.lineTo(0, i % 2 ? 1.22 : 1.84)
      c.lineTo(0.46, 0.657)
      c.closePath()
      c.fillStyle = i % 2 ? '#9ad3cf' : '#ffe6a2'
      c.fill()
    }
    for (const radius of [1.46, 1.31, 0.584]) {
      c.beginPath()
      c.arc(0, 0, radius, 0, tau)
      c.strokeStyle = '#fff2c4'
      c.lineWidth = 0.068
      c.stroke()
    }
  })
  const deck = surface(p, new T.MeshLambertMaterial({ map }), 0, 0, 0, w, span)
  deck.castShadow = false
  deck.name = link.id + '-paving'
  box(p, stone, 0, -0.151, 0, w, 0.286, span)
  const run = overWater ? (RIVER.front - RIVER.back) / 2 : span / 2
  const floorAt = t => -0.538 - 1.693 * (t / run) ** 2
  const arch = new T.Shape()
  arch.moveTo(-run, -0.278)
  arch.lineTo(run, -0.278)
  for (let j = 24; j >= 0; j--) {
    const at = run * ((2 * j) / 24 - 1)
    arch.lineTo(at, floorAt(at))
  }
  arch.closePath()
  const barrel = new T.ExtrudeGeometry(arch, { depth: w - 0.22, bevelEnabled: false })
  form(p, barrel, '#aea398', w / 2 - 0.11, 0, 0, 1, 1, 1, 0, -half)
  for (const sign of sides) {
    const edge = sign * (w / 2 - 0.1)
    box(p, jade, edge, -0.255, 0, 0.245, 0.145, span)
    box(p, '!#75faff', edge + sign * 0.132, -0.172, 0, 0.036, 0.102, span)
    for (let i = 0; i < 24; i++) {
      const a = run * ((2 * i) / 24 - 1),
        b = run * ((2 * (i + 1)) / 24 - 1)
      for (const [dy, color, radius] of [
        [0, stone, 0.111],
        [0.182, gold, 0.055],
      ])
        rod(p, color, edge, floorAt(a) + dy, a, edge, floorAt(b) + dy, b, radius)
    }
    if (overWater) {
      const rise = t => 0.964 + 0.461 * (1 - ((2 * t) / span) ** 2)
      const steps = 20
      for (let i = 0; i < steps; i++) {
        const a = span * (i / steps - 0.5),
          b = a + span / steps
        if (i > 0) {
          const width = i % 4 === 2 ? 0.191 : 0.102
          box(p, i % 4 === 2 ? stone : jade, edge, rise(a) / 2, a, width, rise(a), width)
        }
        for (const [k, color, u] of [
          [0.99, gold, 0.073],
          [0.85, jade, 0.05],
          [0.226, stone, 0.094],
        ])
          rod(p, color, edge, k * rise(a), a, edge, k * rise(b), b, u)
        rod(p, jade, edge, 0.286, a, edge, 0.84 * rise(b), b, 0.034)
        rod(p, jade, edge, 0.84 * rise(a), a, edge, 0.286, b, 0.034)
        box(p, gold, edge, 0.496 * rise(a) + 0.117, (a + b) * 0.5, 0.146, 0.214, 0.214, PI / 4)
      }
      box(p, '!#96ffff', edge, 0.149, 0, 0.176, 0.082, span)
      for (const side of sides) {
        lantern(p, edge, side * (span / 2 - 0.224), 1.12)
        box(p, stone, edge, -0.73, side * (run - 0.446), 0.73, 1.444, 0.807)
        box(p, gold, edge, -1.31, side * (run - 0.446), 0.78, 0.14, 0.92)
      }
    } else {
      // Only the two posts at the seam occupy the garden-wall collision strip.
      const post = group(p, sign * (w / 2 + 0.364), 0, 0)
      box(post, stone, 0, 1.638, 0, 0.653, 3.286, 0.301)
      box(post, navy, 0, 2.086, 0, 0.47, 4.09, 0.318)
      for (const h of [0.296, 1.031, 2.927, 3.884]) box(post, gold, 0, h, 0, 0.653, 0.136, 0.383)
      form(post, 'stone', '#78dce0', 0, 4.698, 0, 0.64, 1.663, 0.521)
      gateWing(post, sign)
      wingSightline(post, sign)
    }
  }
  batchPaint(p)
}

function lightGlass(root, air) {
  const lights = []
  root.updateMatrixWorld(true)
  root.traverse(node => {
    if (node.name === 'Lantern') lights.push(node)
  })
  const light = new T.InstancedMesh(
    new T.PlaneGeometry(),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: air,
      vertexShader: `
      varying vec2 disk;
      void main(){
        disk=uv-.5;
        vec4 p=modelViewMatrix*vec4(instanceMatrix[3].xyz,1.);
        p.xy+=position.xy*instanceMatrix[0].x;
        p.z+=.39;
        gl_Position=projectionMatrix*p;
      }`,
      fragmentShader: `
      uniform vec3 sky;
      varying vec2 disk;
      void main(){
        float d=length(disk);
        float halo=pow(max(0.,1.-2.*d),3.);
        float core=1.-smoothstep(.021,.135,d);
        float evening=smoothstep(.07,.52,sky.r-sky.b);
        gl_FragColor=vec4(1.,.69,.29,(halo*.77+core*.54)*(.19+.81*evening));
        #include <colorspace_fragment>
      }`,
    }),
    lights.length,
  )
  const transform = new T.Matrix4()
  lights.forEach((node, i) => {
    const span = 3.41 * node.scale.x
    const p = v(0, 2.57, 0).applyMatrix4(node.matrixWorld)
    light.setMatrixAt(i, transform.makeScale(span, span, span).setPosition(p))
  })
  light.name = 'LanternGlow'
  root.add(light)
}

function fallingPetals(g, r) {
  const particles = new T.InstancedMesh(new T.OctahedronGeometry(1), new T.MeshBasicMaterial({ color: '#ffe0df' }), 254)
  const petal = new T.Object3D()
  const seeds = Array.from({ length: particles.count }, (_, i) => {
    const [x, z, size] = park.cherry[i % park.cherry.length]
    particles.setColorAt(i, new T.Color(pick(r, ['#ffffff', '#ffddf4', '#ffadcf'])))
    return { x: x + r() * 4 - 2, z: z + r() * 4 - 2, h: 3.28 * size, s: r(), rate: 0.106 + r() * 0.063 }
  })
  particles.name = 'BlossomDrift'
  particles.instanceMatrix.setUsage(T.DynamicDrawUsage)
  particles.boundingSphere = new T.Sphere(v(park.x, 3, park.z), park.rx + 8)
  g.add(particles)
  return t => {
    seeds.forEach(({ x, z, h, s, rate }, i) => {
      const u = (s + t * rate) % 1
      petal.position.set(
        x + 1.64 * u + Math.sin(2 * t + s * tau) * 0.381,
        0.046 + h * (1 - u),
        z + 0.68 * Math.cos(i + t),
      )
      petal.rotation.set(t * 0.74 + i, s * tau + u * 2, t + u * 4)
      petal.scale.set(0.094, 0.019, 0.051).multiplyScalar(Math.min(1, (1 - u) * 21))
      petal.updateMatrix()
      particles.setMatrixAt(i, petal.matrix)
    })
    particles.instanceMatrix.needsUpdate = true
  }
}

// Shared linear-space palette. Water, spray and cloud banks all change at the
// same rate, including in reduced-motion mode where the host holds time at 0.
function atmosphere() {
  const shades = {
    sky: SCHEME_META.sky,
    low: { sun: '#76bce1', eve: '#b888ac', rain: '#7e98b8' },
    high: { sun: '#fffef0', eve: '#ffeed1', rain: '#eef3f5' },
    shade: { sun: '#afd8ee', eve: '#e6abb6', rain: '#afc3d7' },
    water: { sun: '#3ebed0', eve: '#df9baa', rain: '#659dbb' },
  }
  const uniforms = { time: { value: 0 } }
  const palette = []
  for (const [name, colors] of Object.entries(shades)) {
    const value = new T.Color(colors.sun)
    uniforms[name] = { value }
    palette.push([value, Object.fromEntries(Object.entries(colors).map(([id, tint]) => [id, new T.Color(tint)]))])
  }
  return {
    uniforms,
    update(t, dt, weather) {
      uniforms.time.value = t
      const ease = 1 - Math.exp(-2.81 * dt)
      for (const [value, tints] of palette) value.lerp(tints[weather] ?? tints.sun, ease)
    },
  }
}
const skyPaint = `
  uniform float time;
  uniform vec3 sky, low, high, shade, water;
  varying vec3 location;
`
const worldVertex = `
  varying vec3 location;
  varying float depthRatio;
  void main() {
    vec4 p = modelMatrix * vec4(position,1.);
    location = p.xyz;
    gl_Position = projectionMatrix * viewMatrix * p;
    // Recover eye depth / camera.far even while the overview changes its near plane.
    depthRatio = gl_Position.w * (1. + projectionMatrix[2][2]) / projectionMatrix[3][2];
  }`

function cloudSea(root, air) {
  const material = new T.ShaderMaterial({
    uniforms: {
      ...air,
      banks: {
        value: Object.values(decks).map(
          ({ left, right, back, front }) =>
            new T.Vector4((left + right) * 0.5, (back + front) * 0.5, (right - left) * 0.5, (front - back) * 0.5),
        ),
      },
    },
    vertexShader: worldVertex,
    fragmentShader:
      skyPaint +
      `
      varying float depthRatio;
      uniform vec4 banks[3];
      float hash(vec2 p){
        vec3 a=fract(p.xyx*vec3(.1031,.11369,.13787));
        a+=dot(a,a.yzx+19.19);
        return fract((a.x+a.y)*a.z);
      }
      float noise(vec2 p) {
        vec2 f=fract(p), q=floor(p);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(q),hash(q+vec2(1,0)),f.x),mix(hash(q+vec2(0,1)),hash(q+1.),f.x),f.y);
      }
      void main(){
        vec2 p=location.xz;
        vec2 q=(p-vec2(time*.69,time*.17))*vec2(.024,.045);
        mat2 turn=mat2(.8,.6,-.6,.8);
        float wisp=noise(q+noise(q*.57));
        wisp+=.42*noise(turn*q*2.13+time*.027);
        wisp+=.217*noise(q*4.31-wisp*.84);
        wisp+=.115*noise(turn*q*8.32);
        vec3 col=mix(low,sky,.13+.61*smoothstep(.35,1.47,wisp));
        float billow=smoothstep(.92,1.39,wisp);
        col=mix(col,high,billow*.71);
        // Thin, broken glints on a still reflective floor between cloud banks.
        vec2 cell=p*vec2(.151,.53)+vec2(-time*.075,time*.028);
        cell.x+=.463*floor(cell.y);
        float seed=hash(floor(cell));
        vec2 uv=fract(cell)-.5;
        float pulse=.56+.44*sin(time*1.14+seed*813.);
        float light=1.-smoothstep(.012,.073,abs(uv.y));
        light*=1.-smoothstep(.04,.31,abs(uv.x));
        light*=pulse*smoothstep(.89,.997,seed);
        col=mix(col,high,light*(1.-billow)*.88);
        float d=500.;
        for(int i=0;i<3;i++){
          vec4 deck=banks[i];
          vec2 delta=abs(p-deck.xy-vec2(2.3,-3.1))-deck.zw;
          d=min(d,length(max(delta,0.)));
        }
        // A low veil of wind-blown cloud softens the three islands' shadows.
        float veil=smoothstep(.61,1.37,wisp);
        col=mix(col,low*vec3(.39,.61,.82),(.65-.19*veil)*exp(-d*.086));
        col=mix(col,shade,.14*veil*exp(-d*.034));
        float horizon=max(smoothstep(133.,311.,length(p)),smoothstep(.846,.993,depthRatio));
        gl_FragColor=vec4(mix(col,sky,horizon),1.);
        #include <colorspace_fragment>
      }
    `,
  })
  const sea = surface(root, material, 0, -13, 0, 1300, 1300)
  sea.castShadow = sea.receiveShadow = false
  sea.name = 'SkyMirror'
}

function cumulus(root, air, r) {
  const cloudCount = 132,
    bulbs = 8
  const geometry = new T.IcosahedronGeometry(1, 1)
  const phase = new Float32Array(cloudCount * bulbs)
  const centers = new Float32Array(phase.length * 4)
  const cloud = new T.InstancedMesh(
    geometry,
    new T.ShaderMaterial({
      uniforms: air,
      vertexShader: `
      attribute float gust;
      attribute vec4 cluster;
      varying float depthRatio;
      uniform float time;
      varying float lightness;
      varying float rim;
      varying vec3 location;
      void main(){
        vec4 p=instanceMatrix*vec4(position,1.);
        // Move a whole bank out of the lens together during low orbits.
        float distanceToLens=-(modelViewMatrix*vec4(cluster.xyz,1.)).z;
        p.xyz=mix(cluster.xyz,p.xyz,smoothstep(10.,23.,distanceToLens/cluster.w));
        p.x+=4.86*sin(time*.046+gust);
        p.z+=1.32*cos(time*.033+gust*2.);
        p.y+=.56*sin(time*.146+gust);
        location=p.xyz;
        lightness=clamp(.43+dot(normal,vec3(-.265,.411,.197)),0.,1.);
        rim=1.-abs(dot(normal,normalize(cameraPosition-p.xyz)));
        gl_Position=projectionMatrix*viewMatrix*modelMatrix*p;
        depthRatio=gl_Position.w*(1.+projectionMatrix[2][2])/projectionMatrix[3][2];
      }
    `,
      fragmentShader:
        skyPaint +
        `
      varying float lightness;
      varying float rim;
      varying float depthRatio;
      void main(){
        float sunlit=smoothstep(.03,.97,lightness);
        vec3 col=mix(shade,high,sunlit);
        col=mix(col,high,.29*rim*rim);
        float farHaze=.11+.18*(1.-smoothstep(-12.,-3.,location.y))+.62*smoothstep(113.,279.,length(location.xz));
        col=mix(col,sky,max(farHaze,smoothstep(.891,.997,depthRatio)));
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }
    `,
    }),
    phase.length,
  )
  const temp = new T.Object3D()
  for (let i = 0; i < cloudCount; i++) {
    const near = i < 52,
      far = i >= 92
    let x = 0,
      z = 0
    const size = near ? 1 + r() * 1.65 : far ? 3.1 + r() * 3.84 : 2.31 + r() * 2.31
    const y = near ? -10.42 + r() * 4.45 : far ? 3.82 + r() * 19.1 : -7.82 + r() * 11.34
    if (i < 13) {
      x = -116 + r() * 92
      z = RIVER.back - 7.2 - r() * 34
    } else {
      const a = tau * (i * 0.618034)
      const distance = near ? 11 + r() * 24 : far ? 76 + r() * 81 : 37 + r() * 47
      const u = Math.cos(a),
        q = Math.sin(a)
      const t = Math.max(Math.abs(u), Math.abs(q))
      x = ((WORLD_BOUNDS.right + distance) * u) / t
      z = ((WORLD_BOUNDS.front + distance) * q) / t
    }
    for (let k = 0; k < bulbs; k++) {
      const u = (k / (bulbs - 1)) * 2 - 1
      const width = (0.81 + Math.sin((u + 1) * half)) * (0.7 + r() * 0.57)
      const scale = size * width
      const top = k === 2 || k === 5
      temp.position.set(x + u * 3.57 * size, y + scale * (top ? 0.73 : 0.14) + r() * 0.29 * size, z + r() * 1.57 * size)
      temp.scale.set(scale * 1.28, scale * (top ? 0.87 : 0.62), scale * 1.08)
      temp.rotation.set(r() * 0.21, r() * 0.41, r() * 0.17)
      temp.updateMatrix()
      const at = i * bulbs + k
      phase[at] = i * 2.47
      centers.set([x, y, z, size], at * 4)
      cloud.setMatrixAt(at, temp.matrix)
    }
  }
  geometry.setAttribute('gust', new T.InstancedBufferAttribute(phase, 1))
  geometry.setAttribute('cluster', new T.InstancedBufferAttribute(centers, 4))
  cloud.computeBoundingSphere()
  cloud.boundingSphere.radius += 6
  cloud.name = 'CloudBanks'
  root.add(cloud)
}

function satellites(root, r, outlets) {
  const spots = []
  function place(x, z, y, size) {
    // Leave a clear column for every cascade, including the smaller trailing stones.
    for (const fall of outlets) {
      const span = Math.hypot(x - fall.x - fall.dx * 2.8, z - fall.z - fall.dz * 2.8)
      if (span < fall.width * 0.58 + size * 1.32 + 1.05) return
    }
    spots.push({ x, z, y, size })
  }
  for (const [id, bounds] of Object.entries(decks)) {
    const { left, right, back, front } = bounds
    const count = id === 'station' ? 13 : 22
    for (let i = 0; i < count; i++) {
      const a = (tau * (i + r() * 0.73)) / count
      const u = Math.cos(a),
        w = Math.sin(a),
        m = Math.max(Math.abs(u), Math.abs(w))
      const d = 5 + r() * 9
      const x = (left + right) / 2 + (u / m) * ((right - left) / 2 + d)
      const z = (back + front) / 2 + (w / m) * ((front - back) / 2 + d)
      if (Object.values(decks).some(b => x > b.left - 4 && x < b.right + 4 && z > b.back - 4 && z < b.front + 4))
        continue
      if (z > RIVER.back - 3 && z < RIVER.front + 3 && x > canal.left - 9 && x < canal.right + 9) continue
      const size = 0.78 + r() ** 2 * 2.05
      const y = -3.29 - r() * 5.62
      place(x, z, y, size)
      if (i % 2 === 0) place(x + size * 1.56, z + 1.65, y - 1.42, size * 0.35)
    }
  }
  const material = new T.MeshLambertMaterial({ vertexColors: true })
  const variants = [0, 1, 2].map(i => {
    const brush = facets()
    outcrop(brush, r, 0, 0.16, 0, 1, 0.895, 1.64 + i * 0.207, i !== 2)
    if (i !== 2) {
      outcrop(brush, r, -0.52, -0.199, 0.43, 0.56, 0.48, 1.149, false)
      cragGarden(brush, r, 0, 0.205, 0.061, 0.97, i === 0)
    }
    if (i !== 1) outcrop(brush, r, 0.59, 0.18, -0.195, 0.389, 0.61, 0.875, i === 0)
    const group = spots.filter(({ size }, n) => (size < 1.05 ? 2 : n % 3) === i)
    const stones = new T.InstancedMesh(brush.geometry(), material, group.length)
    stones.name = 'DriftingCrags'
    stones.instanceMatrix.setUsage(T.DynamicDrawUsage)
    root.add(stones)
    return { stones, group }
  })
  const temp = new T.Object3D()
  return t => {
    for (const { stones, group } of variants) {
      group.forEach(({ x, z, y, size }, i) => {
        temp.position.set(x, y + 0.45 * Math.sin(0.47 * t + i * 1.58), z)
        temp.scale.set(size, size * (0.81 + 0.32 * Math.cos(i)), size * (1 + 0.25 * Math.sin(i)))
        temp.rotation.set(0.09 * Math.sin(i), i * 2.29 + 0.07 * Math.sin(t * 0.17), 0.13 * Math.cos(i))
        temp.updateMatrix()
        stones.setMatrixAt(i, temp.matrix)
      })
      stones.instanceMatrix.needsUpdate = true
    }
  }
}

function gulls(root, air) {
  const brush = facets()
  const breast = [0, -0.115, 0],
    spine = [0, 0.11, 0.018],
    beak = [0, 0.03, 0.46],
    tail = [0, 0.08, -0.49]
  for (const side of sides) {
    const shoulder = [0.154 * side, 0, 0.06]
    brush.triangle(spine, shoulder, beak, '#fffdf3')
    brush.triangle(breast, shoulder, beak, '#fff6ea')
    brush.triangle(spine, shoulder, tail, '#ffffff')
    brush.triangle(breast, shoulder, tail, '#dee6ee')
    brush.triangle([0, 0.068, 0.41], [side * 0.058, 0.004, 0.386], [0, 0.015, 0.596], '#f09a45')
    const elbow = [side * 0.576, 0.326, 0.037],
      wrist = [side * 0.78, 0.283, -0.149],
      tip = [side * 1.128, 0.108, -0.282]
    brush.triangle(spine, elbow, shoulder, '#ffffff')
    brush.triangle([0, 0, -0.167], elbow, shoulder, '#f5f5ff')
    brush.triangle([0, 0, -0.167], elbow, wrist, '#fafaff')
    brush.triangle(wrist, elbow, tip, '#657c92')
  }
  const geometry = brush.geometry()
  const feathers = new T.ShaderMaterial({
    uniforms: air,
    vertexColors: true,
    side: T.DoubleSide,
    vertexShader: `
      uniform float time;
      varying vec3 paint;
      void main(){
        vec3 p=position;
        float phase=float(gl_InstanceID)*2.791;
        float beat=sin(time*5.2+phase);
        float glide=smoothstep(.18,.91,cos(time*.92+phase));
        float wing=smoothstep(.15,1.03,abs(p.x));
        p.y+=wing*(beat*(.047+.475*glide)-.103*glide);
        p.x*=1.-.102*wing*beat*beat*glide;
        float range=-(modelViewMatrix*instanceMatrix[3]).z;
        p*=smoothstep(3.,10.,range);
        paint=color;
        gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(p,1.);
      }`,
    fragmentShader: `
      varying vec3 paint;
      void main(){
        gl_FragColor=vec4(paint,1.);
        #include <colorspace_fragment>
      }`,
  })
  const birds = new T.InstancedMesh(geometry, feathers, 8)
  birds.instanceMatrix.setUsage(T.DynamicDrawUsage)
  birds.boundingSphere = new T.Sphere(v(0, 13, 0), 165)
  birds.name = 'Gulls'
  const temp = new T.Object3D()
  root.add(birds)
  return t => {
    for (let i = 0; i < birds.count; i++) {
      const a = t * (i < 4 ? 0.069 : -0.077) + i * 0.042 + (i < 4 ? 1.07 : -0.76)
      const radius = (i < 4 ? 68 : 57) + (i % 3) * 3.17
      const x = (i < 4 ? -60 : 57) + Math.cos(a) * radius
      const z = (i < 4 ? 8 : 1) + Math.sin(a) * (radius - 0.5)
      temp.position.set(x, 12.58 + 2.36 * Math.sin(a * 3) + Math.cos(t * 0.79 + i) * 0.64 + (i % 3) * 0.73, z)
      temp.rotation.set(0.081 * Math.cos(i + t * 0.68), -a + (i < 4 ? 0 : PI), 0.254 + 0.16 * Math.sin(t + i), 'YXZ')
      temp.scale.setScalar(1.03 + (i % 3) * 0.196)
      temp.updateMatrix()
      birds.setMatrixAt(i, temp.matrix)
    }
    birds.instanceMatrix.needsUpdate = true
  }
}

function aqueduct(root, air) {
  const { left, right, y } = canal
  const width = right - left,
    depth = RIVER.front - RIVER.back
  const cx = (left + right) / 2,
    z = bridge.from.z
  const g = group(root)
  g.name = 'HangingCanal'
  const finish = new T.ShaderMaterial({
    uniforms: {
      ...air,
      channel: { value: new T.Vector4(cx, z, width / 2, depth / 2) },
      crossing: { value: new T.Vector2(bridge.from.x, bridge.width / 2) },
    },
    vertexShader: worldVertex,
    fragmentShader:
      skyPaint +
      `
      uniform vec4 channel;
      uniform vec2 crossing;
      void main(){
        vec2 p=location.xz;
        vec2 bank=channel.zw-abs(p-channel.xy);
        float wave=sin(p.y*5.+sin(p.x*.81+time*.93)+time*.59);
        float bend=sin(p.x*.93-time*.81)+.3*sin(p.y*4.25+time);
        float foam=1.-smoothstep(.042,.39,bank.y+.105*bend);
        foam+=.42*(1.-smoothstep(.02,.08,abs(bank.y-.56+.14*bend)));
        foam+=.86*(1.-smoothstep(.05,1.18,bank.x+.24*wave));
        vec3 col=water*mix(vec3(.67,.87,1.01),vec3(.98,1.31,1.12),(1.-smoothstep(0.,2.81,bank.y)));
        col*=1.+.061*wave+.044*bend+.04*sin(p.x*1.8+2.*bend);
        float under=abs(p.x-crossing.x-.51)-crossing.y;
        col*=.69+.31*smoothstep(-.5,1.01,under);
        vec2 cell=vec2(.68*p.x-time*.17,p.y*1.78+.066*bend);
        cell.x+=.31*floor(cell.y);
        vec2 q=fract(cell)-.5;
        float h=fract(sin(dot(floor(cell),vec2(29.13,71.72)))*7281.);
        float flash=smoothstep(.69,.99,h)*(1.-smoothstep(.024,.089,abs(q.y)))*(1.-smoothstep(.084,.32,abs(q.x)));
        flash*=.64+.36*sin(h*71.+time*2.15);
        col=mix(col,high,clamp(.76*foam+flash,0.,1.));
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }
    `,
  })
  const ripple = surface(g, finish, cx, y, z, width, depth)
  ripple.castShadow = ripple.receiveShadow = false
  box(g, '#408795', cx, y - 0.51, z, width - 0.18, 0.917, depth - 0.4)
  box(g, stone, cx, y - 1.04, z, width + 0.085, 0.24, depth - 0.18)
  box(g, gold, cx, y - 1.225, z, width + 0.151, 0.179, depth - 0.264)
  const outlets = []
  for (const dx of sides) {
    const x = dx < 0 ? left : right
    const lip = group(g, x, y, z, dx * half)
    for (const sign of sides) {
      box(lip, stone, sign * 4.66, 0.032, 0, 1.51, 0.32, 0.457)
      box(lip, gold, sign * 4.66, 0.22, 0, 1.55, 0.095, 0.499)
      box(lip, jade, sign * 3.99, -0.383, 0.145, 0.296, 1.737, 0.247)
      box(lip, gold, sign * 3.99, 0.462, 0.16, 0.42, 0.138, 0.389)
      form(lip, 'stone', '#80f2ff', sign * 3.99, 0.841, 0.16, 0.347, 0.611, 0.347)
    }
    outlets.push({ x, y, z, dx, dz: 0, width: 7.53 })
  }
  // The two relief spouts below the front rails carry overflow from the
  // suspended channel. They stay on the outside of the case, below the lawn.
  for (const id of ['campus', 'town']) {
    const b = decks[id]
    const l = id === 'campus' ? b.left - 0.98 : seam + strait
    const h = id === 'campus' ? seam - strait : b.right + 0.98
    const count = Math.round((h - l) / 12.1)
    const x = l + ((id === 'campus' ? 2.5 : 6.5) * (h - l)) / count
    const z = b.front + 0.98
    const spout = group(g, x, -1.726, z)
    box(spout, navy, 0, -0.443, 0.448, 4.93, 0.978, 1.34)
    box(spout, gold, 0, -0.757, 0.6, 5.087, 0.183, 1.19)
    box(spout, '#70e3e7', 0, 0.088, 0.738, 4.43, 0.134, 1.118)
    for (const s of sides) {
      box(spout, stone, s * 2.31, 0.025, 0.68, 0.369, 0.853, 1.351)
      box(spout, gold, s * 2.31, 0.51, 0.68, 0.437, 0.13, 1.426)
      box(spout, jade, s * 2.31, 0.022, 1.368, 0.25, 0.511, 0.077)
      form(spout, 'stone', gold, s * 2.31, 0.711, 0.838, 0.35, 0.386, 0.36)
    }
    outlets.push({ x, y: -1.571, z: z + 1.286, dx: 0, dz: 1, width: 4.12 })
  }
  batchPaint(g)
  return outlets
}

function waterfalls(root, air, r, outlets) {
  const verts = [],
    uvs = [],
    indices = []
  for (const { x, y, z, dx, dz, width } of outlets) {
    for (const [offset, span, reach] of [
      [0, 0.666, 3.34],
      [-0.414, 0.123, 2.34],
      [0.407, 0.159, 2.671],
      [-0.501, 0.029, 1.363],
      [0.52, 0.037, 1.82],
    ]) {
      const start = verts.length / 3
      for (let i = 0; i <= 16; i++) {
        const t = i / 16
        for (let j = 0; j <= 10; j++) {
          const u = j * 0.1 - 0.5
          const across = width * (offset + u * span * (1 - 0.16 * t + 0.14 * t * t))
          const forward = t * (reach + 0.376 * Math.sin(j * 2.37)) - 0.018
          verts.push(x + forward * dx + across * dz, y - 12.26 * t * t, z + forward * dz - across * dx)
          uvs.push(across, t)
          if (i && j) {
            const end = start + i * 11 + j
            indices.push(end - 12, end - 11, end, end - 12, end, end - 1)
          }
        }
      }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3))
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  const mat = new T.ShaderMaterial({
    uniforms: air,
    transparent: true,
    side: T.DoubleSide,
    forceSinglePass: true,
    depthWrite: false,
    vertexShader: `
      varying vec3 location;
      varying vec2 stream;
      uniform float time;
      void main(){
        stream=uv;
        vec3 p=position;
        p.xz+=.083*uv.y*vec2(cos(uv.x*2.1-time*2.),sin(uv.x*4.31+time));
        location=(modelMatrix*vec4(p,1.)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(location,1.);
      }`,
    fragmentShader:
      skyPaint +
      `
      varying vec2 stream;
      void main(){
        float u=stream.x, h=stream.y;
        float flow=h*19.-time*6.3;
        float sweep=sin(flow+u*7.21+cos(u*2.4))+.42*sin(2.19*flow+u*14.3);
        float stripe=.5+.32*sin(11.7*u+.49*sin(flow+3.3*u))+.18*sin(27.2*u+.6*cos(flow*1.44));
        float froth=smoothstep(.58,.96,stripe);
        float accent=smoothstep(.54,1.28,sweep);
        float fade=1.-smoothstep(.73,1.,h);
        vec3 spray=mix(water,high,.38+froth*.36+.21*accent+.06*stripe);
        spray+=vec3(.085,.17,.24)*(1.-h);
        spray=mix(spray,high,.9*(1.-smoothstep(.01,.15+.051*stripe,h)));
        gl_FragColor=vec4(spray,(.72+.21*froth+.07*accent)*fade);
        #include <colorspace_fragment>
      }`,
  })
  const falls = new T.Mesh(geo, mat)
  falls.name = 'Overflow'
  falls.renderOrder = 2
  root.add(falls)
  // Camera-facing spray is expanded on the GPU. No uploads or allocations per frame.
  const count = outlets.length * 105
  const plane = new T.PlaneGeometry(1, 1)
  const seeds = new Float32Array(count * 4)
  const mist = new T.InstancedMesh(
    plane,
    new T.ShaderMaterial({
      uniforms: air,
      transparent: true,
      depthWrite: false,
      vertexShader: `
      uniform float time;
      attribute vec4 seed;
      varying vec2 disk;
      varying float alpha;
      void main(){
        float t=fract(time*(.27+.17*seed.y)+seed.x);
        float puff=step(.31,seed.z);
        vec3 p=instanceMatrix[3].xyz;
        p.xz+=vec2(cos(seed.x*164.),sin(seed.x*164.))*(.49+.61*puff)*t;
        p.y+=t*(1.62+seed.y*1.47)-t*t*(1.-puff)*5.;
        float size=mix(.08+.19*seed.x,1.06+2.94*t,puff);
        alpha=sin(t*3.14159)*mix(.94,.15,puff);
        if(puff>.5 && seed.w>.78) {
          p.y+=1.57*t;
          p.xz+=1.68*t*vec2(sin(88.*seed.y),cos(88.*seed.y));
          size=.047+.125*seed.w;
          alpha=.9*sin(t*3.14159);
        }
        disk=uv-.5;
        vec4 view=modelViewMatrix*vec4(p,1.);
        view.xy+=position.xy*size;
        gl_Position=projectionMatrix*view;
      }`,
      fragmentShader: `
      varying vec2 disk;
      varying float alpha;
      uniform vec3 high;
      void main(){
        gl_FragColor=vec4(high,alpha*(1.-smoothstep(.0,.249,dot(disk,disk))));
        #include <colorspace_fragment>
      }`,
    }),
    count,
  )
  const matrix = new T.Matrix4()
  for (let i = 0; i < count; i++) {
    const { x, y, z, dx, dz, width } = outlets[i % outlets.length]
    const at = (r() - 0.5) * width
    const puff = r() > 0.28
    const d = puff ? 2.39 + r() * 1.43 : 0.34 + r() * 1.239
    matrix.makeTranslation(x + dx * d + dz * at, puff ? -12.881 : y - 0.239, z + dz * d - dx * at)
    mist.setMatrixAt(i, matrix)
    seeds.set([r(), r(), puff ? 1 : 0, r()], 4 * i)
  }
  plane.setAttribute('seed', new T.InstancedBufferAttribute(seeds, 4))
  mist.computeBoundingSphere()
  mist.boundingSphere.radius += 4
  mist.renderOrder = 3
  mist.name = 'WaterMist'
  root.add(mist)

  // Broken glints where the falling water reaches the mirror at the cloud line.
  const rings = new T.InstancedMesh(
    new T.PlaneGeometry(),
    new T.ShaderMaterial({
      uniforms: air,
      transparent: true,
      depthWrite: false,
      vertexShader: `
      varying vec2 disk;
      void main() {
        disk=uv*2.-1.;
        gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
      }`,
      fragmentShader: `
      uniform float time;
      uniform vec3 high, sky;
      varying vec2 disk;
      void main(){
        float d=length(disk);
        float w=sin(8.57*disk.x+time*.72)*cos(5.61*disk.y-time*.47);
        float wave=3.29*d-.48*time+.065*w;
        float gap=abs(fract(wave)-.5);
        float ring=1.-smoothstep(.006,.103+fwidth(wave)*.48,gap);
        float glint=.27+.73*smoothstep(-.56,.7,w);
        float halo=exp(-4.7*d*d);
        float alpha=(.58*glint*ring+.46*halo)*(1.-smoothstep(.37,1.,d));
        gl_FragColor=vec4(mix(sky,high,.51+.43*ring),alpha);
        #include <colorspace_fragment>
      }`,
    }),
    outlets.length,
  )
  const transform = new T.Object3D()
  outlets.forEach(({ x, z, dx, dz, width }, i) => {
    transform.position.set(x + dx * 3.04, -12.965, z + dz * 3.04)
    transform.rotation.set(-half, 0, dx * half)
    transform.scale.set(width + 10.21, 12.38, 1)
    transform.updateMatrix()
    rings.setMatrixAt(i, transform.matrix)
  })
  rings.name = 'MistRipples'
  rings.renderOrder = 1
  root.add(rings)
}

function focusControl(root, zoneGroups, sky) {
  let mode = 'overview'
  const original = new Map()
  const listeners = new Map()
  const distant = id => mode !== 'overview' && mode !== id

  // Building holders can swap a shared GLB at any time. Tint copies only and
  // give a detached model back its exact source materials before releasing them.
  function wash(node, far) {
    const copies = new Map(),
      retired = new Set()
    function shade(mat) {
      if (!far && original.has(mat)) {
        retired.add(mat)
        return original.get(mat)
      }
      if (!far || !mat.emissive || mat.transparent || original.has(mat)) return mat
      if (!copies.has(mat)) {
        const copy = mat.clone()
        copy.color.multiplyScalar(0.79)
        copy.emissive.lerp(sky.value, 0.165)
        copies.set(mat, copy)
        original.set(copy, mat)
      }
      return copies.get(mat)
    }
    node.traverse(part => {
      if (!part.isMesh) return
      part.material = Array.isArray(part.material) ? part.material.map(shade) : shade(part.material)
    })
    for (const copy of retired) {
      copy.dispose()
      original.delete(copy)
    }
  }
  function setFocusZone(next) {
    mode = next
    for (const [id, g] of Object.entries(zoneGroups)) wash(g, distant(id))
    root.parent?.traverse(holder => {
      const id = holder.userData.landmarkZone
      if (!id) return
      wash(holder, distant(id))
      if (listeners.has(holder)) return
      const added = ({ child }) => wash(child, distant(id))
      const removed = ({ child }) => wash(child, false)
      holder.addEventListener('childadded', added)
      holder.addEventListener('childremoved', removed)
      listeners.set(holder, () => {
        holder.removeEventListener('childadded', added)
        holder.removeEventListener('childremoved', removed)
        wash(holder, false)
      })
    })
  }
  root.addEventListener('removed', () => {
    for (const stop of listeners.values()) stop()
    listeners.clear()
    for (const g of Object.values(zoneGroups)) wash(g, false)
  })
  return {
    setFocusZone,
    update() {
      for (const [copy, mat] of original) copy.emissive.copy(mat.emissive).lerp(sky.value, 0.165)
    },
  }
}

export function buildHakoniwaTerrain() {
  const root = new T.Group()
  root.name = 'hakoniwa-islands'
  const zoneGroups = { campus: group(root), town: group(root), station: group(root) }
  // Canvas callbacks are deliberately skipped by craft.texture in a DOM-free
  // build. Keep their random stream separate so the geometry matches WebGL.
  const art = seeded(762013),
    rim = seeded(868013)
  const wood = veneer(art)
  for (const [id, g] of Object.entries(zoneGroups)) {
    g.name = id
    layFloor(g, id, art)
    casing(g, id, rim, wood)
  }
  streetDetails(zoneGroups, seeded(8452))
  const trees = grove(zoneGroups, seeded(37019))
  skyBridge(root, bridge)
  skyBridge(root, avenue)
  const sky = atmosphere()
  lightGlass(root, sky.uniforms)
  cloudSea(root, sky.uniforms)
  cumulus(root, sky.uniforms, seeded(45912))
  const outlets = aqueduct(root, sky.uniforms)
  waterfalls(root, sky.uniforms, seeded(33817), outlets)
  const petals = fallingPetals(zoneGroups.town, seeded(5481))
  const crags = satellites(root, seeded(6324), outlets)
  const birds = gulls(root, sky.uniforms)
  const focus = focusControl(root, zoneGroups, sky.uniforms.sky)
  function update(t, dt, weather) {
    sky.update(t, dt, weather)
    focus.update()
    petals(t)
    crags(t)
    birds(t)
  }
  update(0, 0, 'sun')
  return { root, zoneGroups, trees, update, setFocusZone: focus.setFocusZone, meta: SCHEME_META }
}
