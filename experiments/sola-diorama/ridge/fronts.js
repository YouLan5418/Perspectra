import * as T from 'three'
import { group, box, ball, bud, cyl, rod, form, band, texture, half, PI } from '../src/core/craft.js'
import { batchPaint } from '../src/world/greybox-buildings.js'
import { useClay } from './land.js'
import { doorHalf, doorHeight } from './venues.js'

const pair = [-1, 1]
const ivory = '#fff2d4',
  walnut = '#6c4936',
  gold = '#d8a55d',
  indigo = '#313c59'
const tile = '#bd5844',
  pine = '#36756b',
  apricot = '#e78049'
const trim = { home: pine, restaurant: '#aa4335', rehearsal: indigo }
const glass = new T.MeshBasicMaterial({ color: '#a9e4ed', transparent: true, opacity: 0.13, depthWrite: false })
const lamp = '!#ffefb0'

export function paintwork(g, clay) {
  // Craft's colour palette is shared with the character models.
  const paint = new Map()
  g.traverse(m => {
    if (!m.isMesh || !m.material.isMeshLambertMaterial || m.material.map) return
    if (!paint.has(m.material)) {
      const local = m.material.clone()
      useClay(local, clay)
      paint.set(m.material, local)
    }
    m.material = paint.get(m.material)
  })
}

function board(g, x, y, z, w, h, name, ink, paper, yaw = 0) {
  const map = texture(768, Math.max(96, Math.round((768 * h) / w)), (c, width, height) => {
    c.fillStyle = paper
    c.fillRect(0, 0, width, height)
    c.strokeStyle = ink
    c.lineWidth = 3
    c.strokeRect(9, 9, width - 18, height - 18)
    c.fillStyle = ink
    c.font = '600 ' + Math.round(Math.min(height * 0.64, 656 / name.length)) + 'px "Microsoft YaHei",sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(name, width / 2, height * 0.52, width - 50)
  })
  form(g, 'plane', new T.MeshBasicMaterial({ map }), x, y, z, w, h, 1, 0, yaw)
}

// Roof ridge runs along local Z. The two pitched planes meet above a solid gable.
function gable(g, x, y, face, w, h, d, paint, fill, yaw = 0) {
  const a = group(g, x, y, face, yaw)
  const shape = new T.Shape()
  shape.moveTo(-w / 2, 0)
  shape.lineTo(w / 2, 0)
  shape.lineTo(0, h)
  shape.closePath()
  form(a, new T.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false }), fill, 0, 0, -d)
  const angle = Math.atan2(h, w / 2)
  const run = Math.hypot(w / 2, h)
  for (const s of pair) {
    box(a, paint, (s * w) / 4, h / 2 + 0.06, -d / 2, run + 0.72, 0.25, d + 0.82, 0, 0, -s * angle)
    box(a, ivory, (s * w) / 4, h / 2 - 0.09, 0.4, run + 0.73, 0.15, 0.14, 0, 0, -s * angle)
  }
  box(a, paint, 0, h + 0.16, -d / 2, 0.39, 0.22, d + 0.95)
}

function sash(g, x, y, z, w, h, frame, open = false) {
  box(g, open ? glass : '#71989e', x, y, z, w, h, 0.064)
  for (const s of pair) {
    box(g, frame, x + (s * w) / 2, y, z, w * 0.025 + 0.06, h + 0.08, 0.2)
    box(g, frame, x, y + (s * h) / 2, z, w + 0.17, 0.135, 0.23)
  }
  box(g, frame, x, y + h * 0.19, z, w, 0.072, 0.18)
  const n = Math.max(2, Math.ceil(w / 1.45))
  for (let i = 1; i < n; i++) box(g, frame, x + w * (i / n - 0.5), y, z, 0.083, h, 0.18)
  box(g, ivory, x, y - h / 2 - 0.08, z + 0.08, w + 0.4, 0.14, 0.43)
}

function flowers(g, x, y, z, w) {
  box(g, walnut, x, y, z, w, 0.35, 0.59)
  box(g, gold, x, y + 0.13, z, w + 0.065, 0.075, 0.63)
  const n = Math.ceil(w / 0.44)
  for (let i = 0; i < n; i++) {
    const dx = x + w * ((i + 0.5) / n - 0.5)
    bud(g, i % 2 ? '#658e65' : '#82af76', dx, y + 0.26, z, 0.64, 0.47, 0.55)
    bud(g, ['#ff997f', ivory, '#ffca59'][i % 3], dx, y + 0.46, z + 0.13, 0.26)
  }
}

export function makeDoor(origin, id, s) {
  const g = group(origin, (s * doorHalf) / 2)
  g.name = 'door:' + s
  const c = id === 'home' ? walnut : trim[id]
  const frame = id === 'home' ? 1.24 : 0.57
  box(g, c, 0, frame / 2, 0, doorHalf, frame, 0.11)
  box(g, gold, 0, frame - 0.13, 0, doorHalf - 0.21, 0.045, 0.142)
  box(g, glass, 0, (frame + doorHeight) / 2, 0, doorHalf, doorHeight - frame, 0.045)
  for (const side of pair) {
    box(g, c, side * (doorHalf / 2 - 0.048), doorHeight / 2, 0, 0.096, doorHeight, 0.134)
    box(g, gold, -s * 0.57, 1.35, side * 0.09, 0.073, 0.65, 0.08)
  }
  box(g, c, 0, doorHeight - 0.075, 0, doorHalf, 0.15, 0.13)
  box(g, c, 0, doorHeight - 0.64, 0, doorHalf, 0.09, 0.095)
  box(g, c, 0, doorHeight - 0.32, 0, 0.076, 0.55, 0.093)
  return batchPaint(g)
}

export function finishRoom(g, v, ceiling) {
  const { spec, scale, width, depth, id } = v
  const right = width / 2
  const c = spec.palette.trim
  const panel = id === 'restaurant' ? '#e6ba80' : spec.palette.wall
  // East wainscot, ceiling joists and the two missing corner joints.
  box(g, panel, right + 0.12, ceiling / 2, -depth / 2 - 0.26, 0.32, ceiling, depth + 0.64)
  for (const h of [0.2, 1.12, ceiling - 0.19]) box(g, c, right - 0.07, h, -depth / 2, 0.19, 0.19, depth + 0.32)
  for (const s of pair) box(g, c, s * (right - 0.1), ceiling / 2, -0.25, 0.29, ceiling, 0.28)
  for (let i = 1; i <= 4; i++) {
    const z = (-depth * i) / 5
    box(g, c, 0, ceiling - 0.075, z, width, 0.16, 0.205)
    box(g, c, right - 0.05, 0.55, z, 0.135, 1.1, 0.15)
    box(g, ivory, right - 0.07, ceiling * 0.56, z, 0.1, scale * 1.93, scale * 1.63)
    const a = group(g, right - 0.14, ceiling * 0.56, z, -half)
    a.scale.setScalar(scale)
    box(a, trim[id], 0, 0, 0, 1.41, 1.73, 0.045)
    cyl(a, i % 2 ? gold : '#e5ac9f', -0.19, 0.28, 0.039, 0.33, 0.025, half)
    for (const s of pair) box(a, ivory, s * 0.167, -0.16, 0.051, 0.35, 0.77, 0.012, 0, 0, s * 0.53)
    box(a, gold, 0, -0.689, 0.052, 0.91, 0.04, 0.02)
  }
  for (const x of [-0.25, 0.25]) {
    cyl(g, c, x * width, ceiling - 0.13, -depth * 0.46, 0.54, 0.17)
    cyl(g, lamp, x * width, ceiling - 0.235, -depth * 0.46, 0.46, 0.06)
  }
}

export function buildFacade(g, v, wall, ceiling, solid) {
  const {
    plot: { w, d, h },
    id,
    width,
  } = v
  const c = trim[id]
  const inner = 3.35,
    outer = width / 2 - 0.76,
    span = outer - inner
  const sill = id === 'restaurant' ? 0.49 : 0.89
  const top = 3.52
  box(g, wall, 0, (ceiling + doorHeight) / 2, 0, doorHalf * 2, ceiling - doorHeight, 0.32)
  box(g, c, 0, doorHeight + 0.1, 0, doorHalf * 2 + 0.55, 0.2, 0.45)
  for (const s of pair) {
    const mid = (s * (inner + outer)) / 2
    box(g, wall, (s * (doorHalf + inner)) / 2, ceiling / 2, 0, inner - doorHalf, ceiling, 0.32)
    box(g, wall, (s * (w / 2 + outer)) / 2, ceiling / 2, 0, w / 2 - outer, ceiling, 0.32)
    box(g, wall, mid, sill / 2, 0, span, sill, 0.32)
    box(g, wall, mid, (ceiling + top) / 2, 0, span, ceiling - top, 0.32)
    box(g, c, s * (doorHalf + 0.1), doorHeight / 2, 0, 0.2, doorHeight, 0.45)
    sash(g, mid, (sill + top) / 2, 0.015, span, top - sill, c, true)
    box(g, c, (s * (w / 2 + doorHalf)) / 2, 0.14, 0, w / 2 - doorHalf, 0.28, 0.41)
    const side = group(g, (s * w) / 2, 0, -d / 2, s * half)
    const bays = Math.round(d / 4.6)
    for (let i = 0; i < bays; i++) {
      const dx = d * ((i + 0.5) / bays - 0.5)
      sash(side, dx, 2.18, 0.047, 2.18, 2.59, c)
      sash(side, dx, h - 2.05, 0.047, 2.04, 2.21, c)
    }
    box(side, c, 0, h - 0.12, 0, d, 0.3, 0.45)
  }
  const back = group(g, 0, 0, -d, PI)
  const n = Math.floor(w / 4.5)
  for (let i = 0; i < n; i++) {
    const dx = w * ((i + 0.5) / n - 0.5)
    for (const y of [2.39, h - 2]) sash(back, dx, y, 0.055, 2.78, 2.16, c)
  }
  if (id === 'home') cottage(g, v.plot, solid)
  else if (id === 'restaurant') restaurant(g, v.plot, solid)
  else musicHall(g, v.plot, solid)
}

function cottage(g, { w, h, d }, solid) {
  // Cross gables and emerald shutters above a brick-red garden porch.
  gable(g, -w / 2, h, -d / 2, d + 0.8, 3.3, w, tile, '#ffdbac', -half)
  box(g, walnut, 0, h - 0.17, -d / 2, w + 0.5, 0.36, d + 0.54)
  box(g, '#ffe6bb', 0, 6.25, 0.24, 5.97, 3.5, 0.59)
  gable(g, 0, h, 0.57, 6, 3.14, 6.5, '#a44d40', '#ffdda9')
  cyl(g, ivory, 0, 9, 0.69, 0.84, 0.25, half)
  cyl(g, pine, 0, 9, 0.84, 0.7, 0.15, half)
  for (const a of [0, half]) box(g, ivory, 0, 9, 0.93, 1.34, 0.083, 0.07, 0, 0, a)
  box(g, '#af6152', -5.8, 10.29, -8, 1.31, 5.3, 1.34)
  for (const y of [12.49, 12.89]) box(g, ivory, -5.8, y, -8, 1.6, 0.18, 1.61)
  sash(g, 0, 6.54, 0.59, 2.9, 1.93, pine)
  box(g, pine, 0, 4.51, 0.06, w + 0.22, 0.24, 0.32)
  for (const s of pair) {
    sash(g, s * 5.45, 6.38, 0.05, 2.72, 2.18, walnut)
    for (const t of pair) {
      const x = s * 5.45 + t * 1.93
      box(g, pine, x, 6.38, 0.14, 0.87, 2.26, 0.21)
      for (let j = -3; j <= 3; j++) box(g, '#78aa93', x, 6.38 + j * 0.26, 0.26, 0.74, 0.063, 0.052)
    }
    flowers(g, s * 5.45, 4.96, 0.36, 3.22)
    flowers(g, s * 5.25, 0.57, 0.43, 4.13)
    solid(s * 5.25, 0.435, 4.21, 0.71, 0, 1.37)
    box(g, walnut, s * 2.34, 2.06, 1.88, 0.27, 4.12, 0.27)
    solid(s * 2.34, 1.88, 0.38, 0.38, 0, 4.11)
    rod(g, walnut, s * 2.34, 3.26, 1.88, s * 1.61, 4.12, 1.88, 0.11)
    cyl(g, lamp, s * 1.99, 3.18, 0.32, 0.167, 0.54)
    for (const y of [2.87, 3.49]) cyl(g, walnut, s * 1.99, y, 0.32, 0.23, 0.108)
    for (let j = 0; j < 10; j++) {
      const x = s * (3.74 + 0.578 * j)
      box(g, ivory, x, 0.59, 3.8, 0.35, 1.18, 0.127)
      box(g, ivory, x, 1.147, 3.8, 0.24, 0.24, 0.117, 0, 0, PI / 4)
    }
    for (const y of [0.33, 0.91]) box(g, ivory, s * 6.34, y, 3.73, 5.75, 0.13, 0.14)
    solid(s * 6.34, 3.8, 5.72, 0.21, 0, 1.32)
    flowers(g, s * 6.35, 0.32, 3.24, 4.82)
    solid(s * 6.34, 3.24, 4.85, 0.61, 0, 1.11)
  }
  gable(g, 0, 4.1, 2.07, 5.8, 1.34, 1.65, tile, '#ffdfb0')
  solid(0, 1.03, 6.7, 3.12, 3.86, 5.64)
  box(g, walnut, 0, 4.1, 2.15, 5.82, 0.27, 0.14)
  board(g, 0, 4.42, 2.27, 2.49, 0.88, '阿布家', ivory, pine)
  box(g, walnut, -3.35, 0.77, 4, 0.17, 1.54, 0.18)
  box(g, pine, -3.35, 1.46, 4, 0.89, 0.64, 0.66)
  box(g, gold, -3.35, 1.49, 4.35, 0.59, 0.071, 0.058)
  box(g, ivory, -3.35, 1.86, 4, 1.01, 0.13, 0.82)
  solid(-3.35, 4, 0.92, 0.71, 0, 1.94)
}

function restaurant(g, { w, d, h }, solid) {
  const c = trim.restaurant
  // A cornice, a glazed shopfront, and canvas awnings with a scalloped valance.
  box(g, c, 0, h, -d / 2, w + 0.84, 0.54, d + 0.72)
  box(g, apricot, 0, h + 0.39, -d / 2, w + 0.53, 0.28, d + 0.52)
  box(g, ivory, 0, h + 0.61, -d / 2, w + 0.98, 0.16, d + 0.88)
  for (const s of pair) {
    for (const x of [4.91, 8.48, 12.08]) sash(g, s * x, 6.51, 0.14, 2.48, 1.95, c)
    for (const x of [9.41, 13.92]) {
      box(g, c, s * x, 2.34, 0.16, 0.81, 4.68, 0.53)
      for (const y of [0.33, 4.53]) box(g, ivory, s * x, y, 0.22, 1.01, 0.35, 0.77)
    }
    sash(g, s * 11.67, 2.14, 0.28, 3.26, 2.75, walnut)
    flowers(g, s * 11.67, 0.51, 0.61, 3.41)
    solid(s * 11.67, 0.61, 3.5, 0.64, 0, 1.19)
    for (let k = 0; k < 3; k++) {
      const x = s * (4.31 + k * 1.76)
      rod(g, walnut, x, 4.69, 1.33, x, 3.57, 1.33, 0.026)
      ball(g, lamp, x, 3.58, 1.33, 0.32, 0.46, 0.32)
      cyl(g, c, x, 3.81, 1.33, 0.156, 0.14)
    }
    const x = s * 7.55
    cyl(g, walnut, x, 0.49, 3.63, 0.092, 0.98)
    cyl(g, ivory, x, 1.02, 3.63, 0.87, 0.13)
    cyl(g, c, x, 1.158, 3.63, 0.17, 0.23)
    for (const t of pair) {
      const u = x + t * 1.27
      cyl(g, c, u, 0.61, 3.63, 0.424, 0.154)
      cyl(g, walnut, u, 0.29, 3.63, 0.12, 0.58)
      box(g, walnut, u + t * 0.35, 0.94, 3.63, 0.11, 0.67, 0.67)
    }
    solid(x, 3.63, 3.47, 1.78, 0, 1.46)
    for (const y of [0.4, 1]) box(g, '#a6a378', s * 11.92, y, 3.17, 3.61, 0.11, 0.132)
    for (const u of [10.32, 13.54]) box(g, walnut, s * u, 0.5, 3.17, 0.14, 1, 0.14)
    solid(s * 11.92, 3.17, 3.61, 0.15, 0, 1.14)
  }
  for (let i = -17; i <= 17; i++) {
    const x = i * 0.786,
      color = i % 2 ? ivory : apricot
    box(g, color, x, 4.65, 1.22, 0.787, 0.156, 2.54, 0.32)
    box(g, color, x, 4.05, 2.419, 0.787, 0.35, 0.12)
    cyl(g, color, x, 3.912, 2.421, 0.393, 0.116, half)
  }
  solid(0, 1.17, 27.59, 2.69, 3.49, 5.28)
  box(g, c, 0, 6.28, 0.25, 7.65, 2.19, 0.47)
  board(g, 0, 6.28, 0.51, 7.38, 1.94, '千咲家 · 家庭餐厅', ivory, c)
  cyl(g, c, 0, 8.46, 0.53, 1.57, 0.41, half)
  cyl(g, ivory, 0, 8.46, 0.77, 1.38, 0.16, half)
  // Steaming soup bowl in relief.
  form(g, new T.CircleGeometry(0.91, 20, PI, PI), c, 0, 8.412, 0.88, 1, 0.74, 1, 0, 0, 0)
  box(g, c, 0, 7.75, 0.907, 1, 0.124, 0.08)
  for (const x of [-0.42, 0, 0.42]) {
    rod(g, apricot, x, 8.6, 0.899, x - 0.13, 8.92, 0.899, 0.057)
    rod(g, apricot, x - 0.13, 8.91, 0.899, x, 9.22, 0.899, 0.057)
  }
  const menu = group(g, 3.47, 0, 2.93, -0.23)
  box(menu, walnut, 0, 1.02, 0, 1.35, 2.04, 0.16)
  box(menu, pine, 0, 1.14, 0.091, 1.15, 1.54, 0.041)
  board(menu, 0, 1.62, 0.127, 1.07, 0.45, '今日特供', ivory, pine)
  for (let j = 0; j < 4; j++) box(menu, ivory, 0, 0.61 + 0.18 * j, 0.131, 0.87 - 0.11 * (j % 2), 0.036, 0.023)
  solid(3.47, 2.93, 1.38, 0.51, 0, 2.07)
}

function musicHall(g, { w, d, h }, solid) {
  // A concert shell in three descending arcs, with a brass-edged fan window.
  const night = '#465574',
    roof = '#436681'
  solid(0, 0.58, 18.8, 2, 6.2, h + 0.55)
  for (const side of pair) {
    solid(side * 16, 0.31, 10.4, 0.68, 1.06, 16.18)
    solid(side * 2.47, 0.32, 1.25, 0.48, 1.08, 3.84)
  }
  box(g, indigo, 0, h - 0.13, -d / 2, w + 0.9, 0.48, d + 0.57)
  box(g, gold, 0, h + 0.26, -d / 2, w + 0.92, 0.22, d + 0.59)
  for (let k = 0; k < 3; k++) {
    const z = -d + 4.39 + k * 8.66
    const rad = 19.79 - k * 1.43
    const tube = new T.CylinderGeometry(rad, rad, 8.92, 44, 1, false, half, PI)
    const arch = new T.TorusGeometry(rad, 0.153, 6, 48, PI)
    form(g, tube, [roof, '#5b8293', '#759ba4'][k], 0, h + 0.21, z, 1, 1, 0.48, half)
    form(g, arch, gold, 0, h + 0.21, z + 4.46, 1, 0.48, 1)
  }
  // Brass ribs over the glazed end of the barrel roof.
  for (const r of [6, 12]) form(g, new T.TorusGeometry(r, 0.102, 6, 46, PI), gold, 0, h + 0.21, 0.38, 1, 0.48, 1)
  for (let j = 1; j < 12; j++) {
    const a = (j * PI) / 12
    rod(g, gold, 0, h + 0.22, 0.36, 16.83 * Math.cos(a), h + 0.21 + 8.06 * Math.sin(a), 0.36, 0.068)
  }
  for (const s of pair) {
    for (let i = 0; i < 4; i++) {
      const x = s * (12.46 + i * 2.57)
      box(g, night, x, 8.59, 0.27, 2.18, 14.91, 0.24)
      for (const y of [4.13, 6.04, 11.26, 14.48]) box(g, gold, x, y, 0.42, 2.16, 0.11, 0.185)
      box(g, '#bac8c9', x, 8.59, 0.48, 0.166, 14.8, 0.21)
    }
    for (let i = 0; i < 3; i++) {
      const height = h + 1.59 - i * 1.7
      const x = s * (10.64 - i * 0.72)
      box(g, ivory, x, height / 2, 0.43 + i * 0.21, 0.62, height, 0.81)
      box(g, gold, x, height, 0.43 + i * 0.21, 0.71, 0.21, 0.94)
      solid(x, 0.43 + i * 0.21, 0.64, 0.82, 0, height)
    }
    for (const x of [5.38, 7.75]) {
      cyl(g, ivory, s * x, 2.78, 3.25, 0.366, 5.56)
      for (const y of [0.34, 5.22]) cyl(g, gold, s * x, y, 3.25, 0.48, 0.57)
      solid(s * x, 3.25, 0.96, 0.96, 0, 5.6)
    }
    const poster = group(g, s * 2.47, 2.45, 0.31)
    box(poster, gold, 0, 0, 0, 1.24, 2.61, 0.17)
    box(poster, night, 0, 0, 0.11, 1.11, 2.49, 0.08)
    for (let j = 0; j < 7; j++)
      box(poster, j % 2 ? ivory : gold, (j - 3) * 0.13, 0.27, 0.18, 0.065, 1.27 - 0.21 * Math.abs(j - 3), 0.06)
    board(poster, 0, -0.745, 0.167, 1.06, 0.5, s < 0 ? '春之声' : '合奏会', ivory, night)
  }
  box(g, night, 0, 10.66, 0.22, 18.5, 11.81, 0.4)
  for (let i = -9; i <= 9; i++) {
    const height = 10.27 - 0.61 * Math.abs(i)
    box(g, '#93afbc', i * 0.925, height / 2 + 6.15, 0.54, 0.49, height, 0.38)
  }
  for (const r of [8.23, 8.73]) form(g, new T.TorusGeometry(r, 0.142, 8, 48, PI), gold, 0, 7.53, 0.898, 1, 1.07, 1)
  cyl(g, indigo, 0, 11.49, 1.02, 3.94, 0.57, half)
  band(g, gold, 0, 11.49, 1.33, 8.16, 0, 0)
  for (const s of pair) {
    const x = s * 0.974
    box(g, gold, x + 0.48, 11.23 + 0.206 * s, 1.43, 0.211, 3.35, 0.194)
    ball(g, gold, x, 9.63 + 0.206 * s, 1.49, 1.3, 0.924, 0.34, 0, 0, 0.38)
  }
  box(g, gold, 0.48, 12.81, 1.46, 2.178, 0.72, 0.221, 0, 0, 0.199)
  box(g, indigo, 0, 5.83, 2.12, 17.59, 0.738, 4.47)
  for (const y of [5.47, 6.21]) box(g, gold, 0, y, 2.14, 17.86, 0.14, 4.51)
  for (let i = -12; i <= 12; i++) ball(g, lamp, i * 0.66, 5.36, 3.87, 0.168)
  board(g, 0, 5.86, 4.427, 8.8, 1.29, '管弦乐排练室', ivory, indigo)
  solid(0, 2.12, 17.94, 4.68, 5.15, 6.6)
}
