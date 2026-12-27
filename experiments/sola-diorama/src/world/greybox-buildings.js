import * as T from 'three'
import {
  group,
  form,
  box,
  soft,
  ball,
  bud,
  cyl,
  band,
  rod,
  surface,
  shadow,
  texture,
  seeded,
  half,
  tau,
  PI,
} from '../core/craft.js'

const milk = '#fff4d9',
  stone = '#ddcdb6',
  slate = '#434e66',
  blue = '#4b8fc0',
  glass = '#8abfda',
  wood = '#ad704b',
  gold = '#e7b652',
  coral = '#d58063',
  leaf = '#72ad73'
const both = [-1, 1]
const point = new T.ConeGeometry(1, 1, 8)
const star = new T.OctahedronGeometry(1)
// Open sites retain a walkable centre. Anchor every ground support to its actual obstacle,
// in metres. Only the ten solid buildings use the common 8 × 6 modelling grid.
function support(g, spec, index) {
  const { x, z, w, d } = spec.obstacles[index]
  const p = group(g, (x - spec.x) / g.scale.x, 0, (z - spec.z) / g.scale.z)
  p.name = spec.id + '-' + index
  return { p, w: w / g.scale.x, d: d / g.scale.z }
}
function print(g, x, y, z, w, h, draw) {
  const map = texture(384, Math.max(96, Math.round((384 * h) / w)), draw)
  return form(g, 'plane', new T.MeshLambertMaterial({ map }), x, y, z, w, h, 1)
}
function plant(g, x, z, y = 0, bloom = false) {
  soft(g, '#8bb665', x, y + 0.25, z, 1.2, 0.48, 0.59)
  for (let i = 0; i < 5; i++)
    bud(
      g,
      bloom ? ['#eaaabf', '#bab4ea', milk][i % 3] : leaf,
      x - 0.45 + 0.22 * i,
      y + 0.49,
      z + 0.09 * Math.sin(i * 2),
      0.29,
    )
}
// Shared across the plaza and courtyard trees. Dapple the light on each
// cluster, keeping the underside cool even on a sunny afternoon.
const foliage = new T.IcosahedronGeometry(0.5, 1)
const leafPaint = new T.MeshLambertMaterial({
  map: texture(256, 128, (c, w, h) => {
    const r = seeded(732)
    const wash = c.createLinearGradient(0, 0, 0, h)
    wash.addColorStop(0, '#ffffec')
    wash.addColorStop(0.45, '#f4f9f0')
    wash.addColorStop(1, '#80b4bf')
    c.fillStyle = wash
    c.fillRect(0, 0, w, h)
    for (let i = 0; i < 580; i++) {
      c.fillStyle = i % 3 ? '#5374642b' : '#fffabb6b'
      c.beginPath()
      c.ellipse(r() * w, r() * h, 3 + r() * 6, 1 + r() * 2, r() * PI, 0, tau)
      c.fill()
    }
  }),
})
function tree(g, x, z, s = 1) {
  const p = group(g, x, 0, z)
  p.scale.setScalar(s)
  shadow(p, 0, 0, 2.7, 2.2, 0.075)
  // The lip stays inside the plaza's 70 cm square even at its 1.59 scale.
  cyl(p, '#d5b995', 0, 0.066, 0, 0.203, 0.132)
  cyl(p, '#ffedca', 0, 0.158, 0, 0.22, 0.052)
  cyl(p, '#91b663', 0, 0.193, 0, 0.169, 0.018)
  form(p, 'pot', '#956342', 0, 0.69, 0, 0.234, 1.03, 0.234, PI)
  rod(p, wood, 0, 1.09, 0, -0.08, 2.28, 0.04, 0.085)

  // Stagger the shaded skirt, sunlit shoulders and three small tips.
  const crown = new T.InstancedMesh(foliage, leafPaint, 14)
  crown.castShadow = crown.receiveShadow = true
  p.add(crown)
  const palette = ['#61a476', '#79b165', '#93be64', '#aed16e', '#c2d978', '#d9e685']
  const turn = (x || g.position.x) * 1.37
  for (let i = 0; i < crown.count; i++) {
    const tier = i < 6 ? 0 : i < 11 ? 1 : 2
    const angle = turn + (i * tau) / [6, 5, 3][tier] + tier * 0.49
    const reach = [0.53, 0.43, 0.21][tier]
    const u = Math.sin(angle) * reach,
      v = Math.cos(angle) * reach
    const h = [1.94, 2.37, 2.75][tier] + 0.118 * Math.sin(i * 4.12)
    const size = [1.05, 0.97, 0.74][tier] + 0.085 * Math.cos(i * 2.65)
    if (!tier) {
      rod(p, '#986544', 0, 0.81 + 0.072 * i, 0, u * 0.67, 1.47, v * 0.67, 0.065)
      rod(p, wood, u * 0.67, 1.45, v * 0.67, u, h, v, 0.047)
    }
    const spray = group(p, u, h, v, angle)
    const shade = tier * 2 + (i % 2)
    spray.scale.set(size, size * 0.94, size * 0.92)
    spray.updateMatrix()
    crown.setMatrixAt(i, spray.matrix)
    crown.setColorAt(i, new T.Color(palette[shade]))
    for (let k = 0; k < 7; k++) {
      const a = k * 2.4 + i
      const y = 0.085 + k * 0.058
      const r = Math.sqrt(0.48 ** 2 - y * y)
      const tint = palette[Math.min(5, shade + 1 + (k % 2))]
      form(spray, 'stone', tint, r * Math.sin(a), y, r * Math.cos(a), 0.13, 0.065, 0.25, -0.45, a, k)
    }
    if (i % 3 === 2) continue
    const bloom = group(spray, 0, 0.18, 0.463)
    bloom.rotation.x = -0.42
    for (let k = 0; k < 5; k++) {
      const a = (k * tau) / 5
      bud(bloom, milk, Math.cos(a) * 0.036, Math.sin(a) * 0.036, 0, 0.059, 0.059, 0.046)
    }
    bud(bloom, '#ffcc62', 0, 0, 0.024, 0.049)
  }
}
function lamp(g, x, z, y = 0, s = 1) {
  const p = group(g, x, y, z)
  p.scale.setScalar(s)
  cyl(p, slate, 0, 1.15, 0, 0.062, 2.3)
  cyl(p, slate, 0, 0.18, 0, 0.14, 0.36)
  cyl(p, gold, 0, 2.1, 0, 0.18, 0.09)
  soft(p, '!#ffe79c', 0, 2.36, 0, 0.39, 0.47, 0.39)
  form(p, point, slate, 0, 2.73, 0, 0.35, 0.32, 0.35)
  for (const i of both) box(p, slate, i * 0.186, 2.36, 0.16, 0.033, 0.5, 0.04)
}
function bench(g, x, z, yaw = 0) {
  const p = group(g, x, 0, z, yaw)
  for (const i of both) box(p, slate, i * 0.67, 0.29, 0, 0.11, 0.52, 0.49)
  for (let i = 0; i < 3; i++) box(p, wood, 0, 0.54, -0.18 + i * 0.18, 1.9, 0.086, 0.16)
  box(p, wood, 0, 0.83, -0.22, 1.9, 0.38, 0.09, -0.11)
}
function pane(g, x, y, z, w, h, arch = false) {
  const p = group(g, x, y, z)
  box(p, milk, 0, 0, 0, w + 0.16, h + 0.16, 0.12)
  box(p, '#517e9d', 0, 0, 0.07, w, h, 0.067)
  box(p, glass, 0, -h * 0.086, 0.106, w - 0.042, h * 0.77, 0.032)
  box(p, '#cce7ed', -w * 0.21, -h * 0.044, 0.132, Math.min(0.108, w * 0.094), h * 0.55, 0.018, 0, 0, -0.37)
  if (arch) {
    cyl(p, milk, 0, h / 2, -0.012, w / 2 + 0.08, 0.114, half)
    cyl(p, '#668fa7', 0, h / 2, 0.063, w / 2, 0.068, half)
  }
  box(p, slate, 0, arch ? w / 4 : 0, 0.12, 0.054, arch ? h + w / 2 : h, 0.06)
  box(p, slate, 0, arch ? h / 2 : h / 5, 0.12, w, 0.056, 0.055)
  // Recess the glass behind a projecting lintel and a two-course masonry sill.
  for (const side of both) {
    box(p, '#f2e6cc', side * (w / 2 + 0.041), 0, 0.113, 0.078, h + 0.15, 0.179)
    if (w > 1.95) box(p, '#638092', side * w * 0.265, 0, 0.138, 0.047, h, 0.074)
  }
  if (!arch) box(p, milk, 0, h / 2 + 0.039, 0.09, w + 0.2, 0.093, 0.23)
  box(p, stone, 0, -h / 2, 0.09, w + 0.29, 0.11, 0.19)
  box(p, milk, 0, -h / 2 + 0.027, 0.129, w + 0.31, 0.066, 0.237)
}
function entrance(g, z, w = 1.52, arch = false) {
  pane(g, 0, 1.1, z, w, 1.68, arch)
  for (const i of both) {
    box(g, stone, i * (w / 2 + 0.13), 1.03, z + 0.08, 0.18, 2.06, 0.25)
    box(g, gold, i * 0.11, 0.99, z + 0.188, 0.05, 0.37, 0.05)
    for (const h of [0.32, 1.97]) {
      box(g, milk, i * (w / 2 + 0.13), h, z + 0.09, 0.273, 0.128, 0.318)
      box(g, '#bd945f', i * (w / 2 + 0.13), h + 0.073, z + 0.09, 0.246, 0.035, 0.283)
    }
  }
  for (let i = 0; i < 3; i++) box(g, stone, 0, 0.075 + i * 0.082, z + 0.65 - 0.24 * i, w + 0.65 - i * 0.1, 0.11, 0.37)
}
function crest(g, x, y, z, s = 1) {
  const p = group(g, x, y, z)
  p.scale.setScalar(s)
  band(p, gold, 0, 0, 0, 1.05)
  cyl(p, blue, 0, 0, -0.055, 0.47, 0.09, half)
  for (let i = 0; i < 4; i++) form(p, star, milk, 0, 0, 0.05, 0.082, i % 2 ? 0.32 : 0.58, 0.06, 0, 0, (i * PI) / 4)
}
// Ridge runs along local Z. The solid gable closes both ends under the two tiled planes.
function roof(g, x, y, z, w, d, h, color, yaw = 0) {
  const p = group(g, x, y, z, yaw)
  const shape = new T.Shape()
  shape.moveTo(-w / 2, 0)
  shape.lineTo(0, h)
  shape.lineTo(w / 2, 0)
  shape.closePath()
  form(p, new T.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false }), milk, 0, 0, -d / 2, 1, 1, 1)
  const span = Math.hypot(w / 2, h),
    a = Math.atan2(h, w / 2)
  for (const i of both) {
    box(p, color, (i * w) / 4, h / 2, 0, span + 0.34, 0.16, d + 0.36, 0, 0, -i * a)
    box(p, stone, (i * w) / 4, h / 2 - 0.04, d / 2 + 0.19, span + 0.32, 0.14, 0.05, 0, 0, -i * a)
    // Stagger the seams on each course instead of laying one coplanar roof decal.
    const joint = new T.Color(color).multiplyScalar(0.74)
    const rows = Math.max(2, Math.round(span / 0.55))
    for (let j = 0; j < rows; j++) {
      const t = (j + 0.5) / rows
      const y = h * (1 - t) + 0.087 / Math.cos(a)
      const x = (i * w * t) / 2
      box(p, joint, x + (i * w) / (rows * 4), y - h / (rows * 2), 0, 0.038, 0.033, d + 0.26, 0, 0, -i * a)
      for (let offset = -d / 2 + 0.26 + (j % 2) * 0.36; offset < d / 2; offset += 0.79) {
        box(p, joint, x, y, offset, span / rows - 0.022, 0.027, 0.017, 0, 0, -i * a)
      }
    }
  }
  cyl(p, color, 0, h + 0.08, 0, 0.115, d + 0.44, half)
  for (const s of both) {
    cyl(p, stone, 0, h + 0.083, s * (d / 2 + 0.207), 0.119, 0.06, half)
    box(p, '#ad8b72', s * (w / 2 + 0.094), -0.088, 0, 0.097, 0.102, d + 0.36)
  }
}
function vending(g, x, z, c) {
  soft(g, c, x, 0.99, z, 0.96, 1.95, 0.74)
  box(g, '#ebf6f9', x, 1.35, z + 0.38, 0.8, 0.82, 0.04)
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 2; j++)
      cyl(g, [blue, coral, gold, leaf][(i + j) % 4], x - 0.29 + i * 0.19, 1.18 + 0.35 * j, z + 0.42, 0.065, 0.25)
  box(g, slate, x, 0.49, z + 0.38, 0.61, 0.19, 0.06)
}
function cafe(g, x, z, umbrella = false) {
  cyl(g, wood, x, 0.83, z, 0.72, 0.12)
  cyl(g, slate, x, 0.45, z, 0.083, 0.85)
  for (const s of both) {
    cyl(g, wood, x + s * 0.96, 0.46, z, 0.32, 0.12)
    cyl(g, slate, x + s * 0.96, 0.25, z, 0.057, 0.49)
    box(g, wood, x + s * 1.2, 0.78, z, 0.08, 0.56, 0.5)
  }
  if (umbrella) parasol(g, x, z, blue)
}
function parasol(g, x, z, c) {
  cyl(g, wood, x, 1.26, z, 0.047, 2.5)
  for (let j = 0; j < 10; j++) {
    const panel = new T.ConeGeometry(1.43, 0.74, 2, 1, true, (tau * j) / 10, tau / 10)
    form(g, panel, new T.MeshLambertMaterial({ color: j % 2 ? milk : c, side: T.DoubleSide }), x, 2.31, z, 1, 1, 1)
  }
  ball(g, gold, x, 2.72, z, 0.15)
}
function plaza(g, spec) {
  const radius = spec.w / 2
  const disk = form(g, new T.CylinderGeometry(radius, radius, 0.066, 96, 1, true), stone, 0, 0.033, 0)
  disk.castShadow = false
  const plazaMap = texture(1536, 1536, (c, W, H) => {
    c.scale(W / spec.w, H / spec.d)
    c.translate(radius, radius)
    const r = seeded(1711)
    for (let i = -9; i < 9; i++)
      for (let j = -9; j < 9; j++) {
        c.fillStyle = ['#f2e4ce', '#eee0ce', '#f6e9d6', '#edddcb'][Math.floor(r() * 4)]
        c.fillRect(i, j, 1, 1)
        c.strokeStyle = '#c4b3a0'
        c.lineWidth = 0.017
        c.strokeRect(i, j, 1, 1)
      }
    for (const [radius, width, color] of [
      [8.82, 0.29, '#dfc198'],
      [8.58, 0.076, '#b88b5b'],
      [8.39, 0.14, '#fff7e8'],
      [6.75, 0.49, '#e8d6b4'],
      [6.48, 0.057, '#c8a369'],
      [6.23, 0.08, '#fffced'],
      [4.3, 0.25, '#97bfbe'],
      [4.07, 0.084, '#518791'],
      [3.14, 0.11, '#d5b075'],
      [2.25, 0.33, '#a1cbc1'],
      [1.99, 0.093, '#fef3d1'],
    ]) {
      c.beginPath()
      c.arc(0, 0, radius, 0, tau)
      c.strokeStyle = color
      c.lineWidth = width
      c.stroke()
    }
    for (let j = 0; j < 64; j++) {
      c.rotate(tau / 64)
      c.fillStyle = j % 4 ? '#8fb0ab' : '#d3a457'
      c.fillRect(-0.035, 4.51, 0.07, j % 4 ? 0.14 : 0.38)
      if (j % 8) continue
      c.beginPath()
      c.moveTo(0, 5.04)
      c.lineTo(0.21, 5.59)
      c.lineTo(0, 6.16)
      c.lineTo(-0.21, 5.59)
      c.fill()
      c.beginPath()
      c.moveTo(0, 2.47)
      c.lineTo(0.24, 3)
      c.lineTo(0, 3.96)
      c.lineTo(-0.24, 3)
      c.fillStyle = '#5a989e'
      c.fill()
    }
  })
  form(
    g,
    new T.CircleGeometry(radius, 96),
    new T.MeshLambertMaterial({ map: plazaMap }),
    0,
    0.066,
    0,
    1,
    1,
    1,
    -half,
  ).castShadow = false
  for (const i of both) {
    const index = i < 0 ? 0 : 3
    const { p, w, d } = support(g, spec, index)
    const h = i > 0 ? 6.35 : 5.04
    box(p, milk, 0, h / 2, 0, w - 0.16, h, d - 0.16)
    for (const j of [0, 1]) {
      const y = ((j + 0.5) * h) / 2
      pane(p, 0, y, d / 2 - 0.084, w - 0.52, h / 2 - 0.37)
      for (const side of both) pane(group(p, 0, 0, 0, side * half), 0, y, w / 2 - 0.084, d - 0.49, h / 2 - 0.37)
    }
    const entranceBay = group(p, 0, 0, d / 2)
    box(entranceBay, '#638896', 0, 1.15, 0.083, 1.76, 2.28, 0.25)
    for (const k of both) {
      box(entranceBay, '#b2d4dd', k * 0.414, 1.254, 0.227, 0.75, 1.86, 0.059)
      box(entranceBay, gold, k * 0.117, 1.065, 0.28, 0.05, 0.47, 0.064)
      box(p, '#d6b47a', k * (w / 2 - 0.31), h / 2, d / 2 + 0.086, 0.105, h, 0.16)
    }
    box(entranceBay, '#4e8187', 0, 2.38, 0.36, 2.52, 0.126, 1.11, 0.14)
    box(entranceBay, gold, 0, 2.312, 0.916, 2.53, 0.069, 0.061)
    box(p, '#dfc8b3', 0, h, 0, w, 0.16, d)
    for (const j of both) {
      box(p, milk, 0, h + 0.12, j * (d / 2 - 0.071), w - 0.01, 0.13, 0.133)
      box(p, milk, j * (w / 2 - 0.07), h + 0.12, 0, 0.13, 0.126, d - 0.27)
    }
    if (i < 0) {
      box(p, milk, 0, h + 0.42, -0.46, 2.15, 0.73, 1.55)
      box(p, stone, 0, h + 0.824, -0.46, 2.24, 0.09, 1.67)
    }
    batchPaint(p).userData.cutaway = true
    const seats = support(g, spec, index + 1).p
    seats.scale.setScalar(1.4)
    bench(seats, -i * 0.38, 0, -i * 0.24)
    lamp(seats, i * 1.096, 0.21, 0, 1.08)
    plant(seats, -i * 0.51, -0.53, 0.053, true)
    tree(support(g, spec, index + 2).p, 0, 0, 1.59)
  }
}
function teaching(g) {
  box(g, '#e8cb9e', 0, 1.8, -0.94, 6.84, 3.6, 3.2)
  roof(g, 0, 3.6, -0.94, 3.2, 6.84, 1.36, slate, half)
  box(g, milk, 0, 1.85, -0.34, 2.98, 3.7, 4.37)
  roof(g, 0, 3.7, -0.34, 3.02, 4.37, 1.62, slate)
  for (const i of both) {
    pane(g, i * 2.46, 1.96, 0.68, 1.52, 2.63)
    roof(g, i * 2.36, 4.02, 0.19, 0.82, 0.82, 0.43, slate)
    pane(g, i * 2.36, 3.91, 0.63, 0.47, 0.45)
  }
  pane(g, 0, 2.93, 1.86, 2.45, 1.13)
  entrance(g, 1.87)
  box(g, slate, 0, 2.21, 2.13, 2.61, 0.15, 0.97, 0.15)
  // A clock set into the illustrated pediment, below the flag and skylight.
  cyl(g, gold, 0, 4.21, 1.911, 0.54, 0.097, half)
  cyl(g, '#fff4db', 0, 4.21, 1.973, 0.466, 0.056, half)
  for (let j = 0; j < 12; j++) {
    const a = (tau * j) / 12
    box(g, slate, 0.376 * Math.sin(a), 4.21 + 0.376 * Math.cos(a), 2.012, 0.032, 0.094, 0.031, 0, 0, -a)
  }
  rod(g, slate, 0, 4.21, 2.04, -0.192, 4.335, 2.04, 0.034)
  rod(g, slate, 0, 4.21, 2.05, 0.105, 4.51, 2.05, 0.026)
  ball(g, gold, 0, 4.21, 2.087, 0.12)
  const sky = group(g, 0.762, 4.701, -0.44)
  sky.rotation.z = -Math.atan2(1.62, 1.51)
  box(sky, milk, 0, 0, 0, 0.94, 0.13, 1.25)
  box(sky, glass, 0, 0.083, 0, 0.76, 0.065, 1.063)
  box(sky, milk, 0, 0.124, 0, 0.78, 0.059, 0.069)
  for (const s of both) pane(group(g, 0, 0, -0.91, half * s), 0, 1.91, 3.43, 2.12, 2.23)
  cyl(g, gold, 0, 5.92, -1.12, 0.043, 1.98)
  ball(g, gold, 0, 6.913, -1.12, 0.17)
  for (let i = 0; i < 7; i++) {
    const x = 0.093 + i * 0.184
    box(
      g,
      i > 4 ? '#9661b0' : '#a479cd',
      x,
      6.44 + 0.053 * Math.cos(i),
      -1.12 + 0.105 * Math.sin(i),
      0.21,
      0.67,
      0.065,
      0,
      -0.5 * Math.cos(i),
    )
  }
  form(g, star, milk, 0.38, 6.435, -0.965, 0.103, 0.235, 0.027)
  for (const side of both) {
    box(g, milk, side * 1.047, 1.12, 2.447, 0.119, 2.11, 0.143)
    box(g, gold, side * 1.047, 2.09, 2.447, 0.185, 0.102, 0.198)
    box(g, stone, side * 1.047, 0.299, 2.447, 0.21, 0.59, 0.216)
  }
  for (const s of both) box(g, wood, -2.35 + 0.81 * s, 0.77, 1.87, 0.12, 1.48, 0.12)
  box(g, wood, -2.35, 1.21, 1.87, 1.94, 1.03, 0.18)
  box(g, milk, -2.35, 1.21, 1.98, 1.72, 0.81, 0.06)
  for (let j = -1; j <= 1; j++)
    box(g, [glass, milk, gold][j + 1], -2.36 + j * 0.47, 1.243, 2.022, 0.386, 0.61, 0.029, 0, 0, 0.09 * j)
  plant(g, 2.37, 1.54, 0, true)
  tree(g, 3.31, 2.08, 0.62)
}
function science(g) {
  soft(g, milk, 0, 1.97, -0.39, 6.88, 3.94, 4.3)
  for (const y of [1.14, 3.02]) {
    soft(g, glass, 0, y, -0.39, 6.97, 1.41, 4.37)
    for (let i = -3; i <= 3; i++) box(g, milk, 0.91 * i, y, 1.81, 0.075, 1.54, 0.085)
  }
  for (const [y, c] of [
    [1.96, gold],
    [2.17, milk],
    [3.92, milk],
  ])
    soft(g, c, 0, y, -0.39, 7.15, 0.23, 4.55)
  cyl(g, gold, 1.49, 4.24, -0.81, 1, 0.44)
  cyl(g, blue, 1.49, 4.79, -0.81, 0.94, 0.74)
  const dome = new T.SphereGeometry(1, 16, 7, 0, tau, 0, half)
  form(g, dome, milk, 1.49, 5.14, -0.81, 1, 0.89, 1)
  const rib = new T.TorusGeometry(1.008, 0.021, 5, 24, PI)
  for (let i = 0; i < 5; i++) form(g, rib, '#6690ae', 1.49, 5.14, -0.81, 1, 0.887, 1, 0, (i * PI) / 5)
  for (const y of [5.22, 5.62]) {
    const r = Math.sqrt(1 - ((y - 5.14) / 0.89) ** 2)
    form(g, new T.TorusGeometry(r, 0.02, 5, 32), '#7594a9', 1.49, y, -0.81, 1, 1, 1, half)
  }
  for (const side of both) {
    box(g, milk, side * 3.434, 4.14, -0.39, 0.13, 0.28, 4.229)
    box(g, milk, 0, 4.14, -0.39 + side * 2.14, 6.89, 0.28, 0.117)
    for (const y of [1.14, 3.02])
      for (let j = -2; j <= 2; j++) {
        box(g, milk, side * 3.495, y, -0.38 + j * 0.671, 0.07, 1.48, 0.062)
      }
  }
  for (let j = 0; j < 2; j++) {
    cyl(g, stone, -0.9 - j * 0.56, 4.262, 1.039, 0.199, 0.43)
    cyl(g, milk, -0.9 - j * 0.56, 4.506, 1.039, 0.216, 0.062)
  }
  cyl(g, slate, -1.98, 4.42, 0, 0.07, 0.78)
  const dish = group(g, -1.98, 4.82, 0, 0.4)
  dish.rotation.z = -0.95
  dish.rotation.x = 0.68
  form(dish, dome, new T.MeshLambertMaterial({ color: milk, side: T.DoubleSide }), 0, 0, 0, 0.69, 0.31, 0.69, PI)
  cyl(dish, slate, 0, 0.13, 0, 0.03, 0.86)
  for (const s of both) rod(dish, slate, s * 0.616, 0, 0, 0, 0.48, 0, 0.022)
  ball(dish, blue, 0, 0.58, 0, 0.16)
  entrance(g, 1.84)
  soft(g, gold, 0, 2.94, 2.05, 2.35, 1.906, 0.29)
  soft(g, milk, 0, 2.94, 2.162, 2.21, 1.78, 0.172)
  print(g, 0, 2.94, 2.262, 1.76, 1.54, (c, w, h) => {
    c.fillStyle = milk
    c.fillRect(0, 0, w, h)
    c.scale(w / 160, h / 140)
    c.beginPath()
    c.moveTo(65, 16)
    c.lineTo(69, 20)
    c.lineTo(69, 52)
    c.lineTo(30, 110)
    c.quadraticCurveTo(25, 122, 39, 122)
    c.lineTo(121, 122)
    c.quadraticCurveTo(135, 122, 130, 110)
    c.lineTo(91, 52)
    c.lineTo(91, 20)
    c.lineTo(95, 16)
    c.closePath()
    c.strokeStyle = slate
    c.lineWidth = 5
    c.stroke()
    c.clip()
    c.fillStyle = '#a5e2f2'
    c.fillRect(0, 0, 160, 140)
    c.fillStyle = '#3d87bd'
    c.beginPath()
    c.moveTo(0, 70)
    c.bezierCurveTo(78, 85, 98, 50, 160, 68)
    c.lineTo(160, 140)
    c.lineTo(0, 140)
    c.fill()
    c.fillStyle = '#f7fbff'
    for (const [x, y, r] of [
      [94, 82, 6],
      [62, 106, 4],
      [77, 60, 4],
    ]) {
      c.beginPath()
      c.arc(x, y, r, 0, tau)
      c.fill()
    }
  })
  box(g, milk, 0, 2.03, 2.272, 2.11, 0.116, 1.14, 0.126)
  for (const i of both) plant(g, 2.65 * i, 2.21)
}
function schoolClass(g) {
  for (const [y, w, d, z] of [
    [1.04, 7.26, 4.26, -0.42],
    [3.08, 5.25, 3.4, -0.79],
  ]) {
    box(g, '#c57c63', 0, y, z, w, 2.08, d)
    box(g, milk, 0, y + 1.04, z, w + 0.17, 0.19, d + 0.19)
    for (const i of both) {
      box(g, stone, 0, y + 1.24, z + (i * d) / 2, w, 0.34, 0.115)
      box(g, stone, w * i * 0.49, y + 1.24, z, 0.137, 0.33, d)
      box(g, milk, w * i * 0.49, y + 1.45, z, 0.176, 0.085, d + 0.08)
      const end = group(g, 0, 0, z, i * half)
      for (const j of both) pane(end, j * d * 0.21, y - 0.14, w / 2, 0.68, 1.11, true)
    }
    for (const i of both) {
      for (const j of [0.52, 0.84]) pane(g, (w * i * j) / 2, y - 0.14, z + d / 2, 0.57, 1.1, true)
      box(g, milk, w * i * 0.49, y + 1.28, z + d / 2, 0.19, 0.54, 0.22)
    }
  }
  box(g, '#c57c63', 0, 1.57, 0.97, 2.61, 3.14, 1.91)
  entrance(g, 1.96, 1.49, true)
  form(g, new T.TorusGeometry(1.19, 0.116, 7, 32, PI), milk, 0, 2.95, 2, 1, 0.74, 1)
  for (const i of both) {
    box(g, milk, i * 1.21, 1.55, 1.937, 0.176, 3.096, 0.193)
    box(g, milk, i * 1.21, 3.027, 1.937, 0.287, 0.13, 0.31)
    form(g, 'pot', slate, i * 3.11, 2.39, 0.85, 0.48, 0.46, 0.48)
    bud(g, leaf, i * 3.11, 2.834, 0.85, 0.594, 0.654, 0.594)
    box(g, milk, i * 0.41, 3.16, 2.05, 0.84, 0.68, 0.16, 0, 0, i * 0.21)
    box(g, gold, i * 0.41, 2.83, 2.05, 0.87, 0.065, 0.19, 0, 0, i * 0.21)
    for (let k = 0; k < 3; k++) box(g, '#be9569', i * 0.41, 3.035 + k * 0.124, 2.147, 0.5, 0.029, 0.018, 0, 0, i * 0.21)
    bench(g, i * 2.64, 2.46)
  }
}
function outreach(g) {
  box(g, milk, 0, 1.58, -0.8, 6.96, 3.16, 3.47)
  for (const s of both) {
    pane(g, 2.44 * s, 1.63, 0.96, 1.35, 2.49)
    box(g, gold, 2.45 * s, 3.15, -0.8, 2.19, 0.12, 3.6)
    cyl(g, gold, s * 3.12, 1.24, 2.13, 0.035, 2.41)
    box(g, blue, s * 3.12, 1.75, 2.14, 0.71, 1.21, 0.06)
    form(g, star, milk, s * 3.12, 1.8, 2.2, 0.29, 0.41, 0.07)
    plant(g, s * 2.07, 1.56)
  }
  for (const s of both) {
    pane(group(g, 0, 0, -0.83, s * half), 0, 1.56, 3.483, 2.602, 1.954)
    box(g, milk, s * 2.46, 3.33, -0.8, 2.05, 0.25, 3.48)
    box(g, '#84adc4', s * 2.46, 3.477, -0.8, 1.719, 0.071, 3.12)
    box(g, milk, s * 1.29, 2.22, 1.974, 0.3, 4.44, 0.31)
    box(g, stone, s * 1.29, 0.36, 1.974, 0.43, 0.72, 0.48)
    box(g, gold, s * 1.29, 4.11, 1.974, 0.43, 0.18, 0.43)
    box(g, milk, s * 0.665, 4.65, 2.01, 1.839, 0.217, 0.266, 0, 0, -s * 0.695)
    form(g, 'cone', leaf, s * 1.69, 0.896, 2.11, 0.71, 1.72, 0.735)
  }
  for (let j = 0; j < 3; j++) {
    const w = 2.94 - j * 0.78,
      h = j ? 0.65 : 4.3,
      y = j ? 3.975 + j * 0.65 : 2.15
    box(g, milk, 0, y, 0, w, h, w + 0.84)
    box(g, blue, 0, y + h / 2, 0, w + 0.21, 0.16, w + 1.05)
  }
  box(g, blue, 0, 2.27, 1.92, 2.14, 3.81, 0.13)
  entrance(g, 2)
  crest(g, 0, 3.15, 2.04, 1.27)
  form(g, point, gold, 0, 6.46, 0, 0.61, 1.71, 0.61)
  ball(g, gold, 0, 7.36, 0, 0.116)
}
function club(g) {
  box(g, glass, 0, 1.72, -0.39, 6.6, 3.44, 4.33)
  for (let j = -4; j <= 4; j++) box(g, milk, j * 0.81, 1.75, 1.8, 0.08, 3.51, 0.08)
  for (const i of both) box(g, milk, 3.31 * i, 1.72, -0.39, 0.12, 0.19, 4.33)
  box(g, milk, 1.86, 1.99, -0.27, 2.53, 3.98, 4.43)
  box(g, '#78adab', 0, 3.84, -0.32, 7.3, 0.32, 4.98, 0, 0, 0.116)
  for (let j = -5; j <= 5; j++) box(g, '#639795', j * 0.61, 4.02 + j * 0.071, -0.32, 0.045, 0.046, 4.9)
  for (const s of both) {
    for (let j = -2; j <= 2; j++) box(g, milk, 3.335 * s, 1.75, j * 0.795 - 0.39, 0.077, 3.43, 0.088)
    box(g, milk, 3.336 * s, 2.68, -0.38, 0.071, 0.079, 4.16)
  }
  box(g, '#507e81', 2.563, 2.21, -0.371, 0.399, 4.42, 5.027)
  box(g, '#82b4b2', 2.563, 4.425, -0.371, 0.46, 0.113, 5.09)
  crest(g, 1.69, 2.55, 2, 1.25)
  for (const s of both)
    form(g, new T.TorusGeometry(0.93, 0.041, 5, 32), '#5c96bf', 1.69, 2.55, 2.081, 1, 0.42, 1, 0, 0, s * 0.489)
  tree(g, 3.51, 2.46, 0.46)
  entrance(g, 1.84)
  box(g, '#79bdaa', 0, 2.12, 2.09, 2.36, 0.15, 1.02)
  for (const i of both) plant(g, i * 2.7, 2.34, 0, true)
}

function shop(g) {
  soft(g, milk, 0, 1.44, -0.72, 6.5, 2.88, 3.94)
  for (const s of both) pane(g, 1.93 * s, 1.09, 1.27, 1.45, 1.69)
  entrance(g, 1.29)
  soft(g, blue, 0, 2.38, -0.72, 6.62, 0.38, 4.08)
  soft(g, milk, 0, 2.9, -0.72, 6.69, 0.26, 4.11)
  soft(g, '#7ab9ab', 0, 2.129, -0.719, 6.578, 0.159, 4.05)
  soft(g, '#f0c8b4', 0, 3.054, -0.72, 6.24, 0.074, 3.65)
  for (const s of both) {
    soft(g, milk, s * 3.207, 3.109, -0.72, 0.233, 0.32, 3.92)
    soft(g, milk, 0, 3.114, -0.72 + s * 1.916, 6.483, 0.314, 0.239)
    form(g, 'pot', wood, s * 2.517, 0.343, 1.632, 0.538, 0.629, 0.538)
    cyl(g, wood, s * 2.517, 0.985, 1.632, 0.061, 0.87)
    for (let j = 0; j < 2; j++) bud(g, leaf, s * 2.517, 0.855 + j * 0.6, 1.632, 0.667 - j * 0.073, 0.483, 0.64)
  }
  soft(g, milk, 0, 2.81, 1.48, 3.49, 1.15, 0.34)
  soft(g, blue, 0, 2.81, 1.68, 3.2, 0.89, 0.17)
  for (let j = -2; j <= 2; j++) {
    for (let k = 0; k < 4; k++)
      bud(
        g,
        k % 2 ? leaf : '#9fbf63',
        2.54 + 0.29 * j + 0.06 * Math.sin(k),
        3.08 - k * (0.24 + 0.08 * Math.sin(j)),
        1.32,
        0.42,
        0.46,
        0.41,
      )
  }
  print(g, 0, 2.813, 1.873, 2.851, 0.712, (c, w, h) => {
    c.fillStyle = '#4688ae'
    c.fillRect(0, 0, w, h)
    c.fillStyle = '#ffd1cb'
    c.font = 'bold 71px "Microsoft YaHei", sans-serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('学院商店', w / 2, h * 0.52)
  })
  vending(g, -3.25, 1.47, coral)
  const terrace = group(g, -1.947, 0, 2.185)
  terrace.scale.setScalar(0.77)
  cafe(terrace, 0, 0)
  for (let j = 0; j < 3; j++) {
    const x = 1.53 + j * 0.84
    for (const i of both) cyl(g, slate, x + i * 0.34, 0.4, 2.59, 0.041, 0.78)
    box(g, slate, x, 0.79, 2.59, 0.75, 0.081, 0.081)
  }
}
function field(g, spec) {
  const { w, d } = spec
  const gx = spec.obstacles[2].x - spec.x,
    gz = spec.obstacles[2].z - spec.z
  const turf = texture(1536, 768, (c, W, H) => {
    c.scale(W / w, H / d)
    c.translate(w / 2, d / 2)
    c.fillStyle = '#e4cda9'
    c.fillRect(-w / 2, -d / 2, w, d)
    c.fillStyle = '#c97c64'
    c.beginPath()
    c.roundRect(-w / 2 + 0.15, -d / 2 + 0.15, w - 0.3, d - 0.3, 3.18)
    c.fill()
    c.save()
    c.translate(0, gz)
    c.strokeStyle = '#ffe7cf'
    for (const margin of [0.25, 0.83, 1.41]) {
      c.lineWidth = 0.066
      c.beginPath()
      c.roundRect(-14.12 - margin, -6.28 - margin, 28.24 + 2 * margin, 12.56 + 2 * margin, 1.35 + margin)
      c.stroke()
    }
    c.beginPath()
    c.roundRect(-14.18, -6.36, 28.36, 12.72, 1.11)
    c.clip()
    c.fillStyle = '#6dae70'
    c.fillRect(-15, -7, 30, 14)
    for (let i = -6; i < 6; i += 2) {
      c.fillStyle = '#84bd75'
      c.fillRect(i * 2.37, -7, 2.37, 14)
    }
    const r = seeded(218)
    for (let i = 0; i < 6900; i++) {
      c.fillStyle = i % 2 ? '#477d4917' : '#fffcb326'
      c.fillRect(r() * 28.4 - 14.2, r() * 13 - 6.5, 0.056 + r() * 0.23, 0.071)
    }
    const line = gx - spec.obstacles[2].w / 2 + 0.045
    c.strokeStyle = '#fffef1'
    c.lineWidth = 0.112
    c.strokeRect(-line, -5.88, 2 * line, 11.76)
    c.beginPath()
    c.arc(0, 0, 2.11, 0, tau)
    c.moveTo(0, -5.88)
    c.lineTo(0, 5.88)
    c.stroke()
    for (const s of both) {
      c.save()
      c.scale(s, 1)
      c.strokeRect(line - 3.07, -3.75, 3.07, 7.5)
      c.strokeRect(line - 1.28, -2.09, 1.28, 4.18)
      c.beginPath()
      c.arc(line - 2.2, 0, 1.71, PI - 1.01, PI + 1.01)
      c.stroke()
      c.fillStyle = '#ffffea'
      c.beginPath()
      c.arc(line - 2.2, 0, 0.145, 0, tau)
      c.fill()
      c.restore()
    }
    c.restore()
  })
  surface(g, new T.MeshLambertMaterial({ map: turf }), 0, 0.064, 0, w - 0.05, d - 0.04).castShadow = false
  const stand = support(g, spec, 0)
  for (let j = 0; j < 3; j++) {
    const z = 0.7 - j * 0.7,
      y = 0.34 + j * 0.42
    box(stand.p, stone, 0, y / 2, z, stand.w, y, 0.7)
    for (let i = -10; i <= 10; i++) {
      if (i % 6 === 0) continue
      const x = i * 0.735
      box(stand.p, blue, x, y + 0.1, z, 0.673, 0.16, 0.53)
      box(stand.p, '#437eae', x, y + 0.305, z - 0.229, 0.685, 0.51, 0.114, -0.105)
    }
  }
  for (const s of both) {
    const { p, w, d } = support(g, spec, s < 0 ? 1 : 2)
    const post = w / 2 - 0.045
    for (const k of both) {
      cyl(p, milk, -s * post, 1.09, k * (d / 2 - 0.044), 0.057, 2.05)
      rod(p, milk, -s * post, 2.11, k * (d / 2 - 0.044), s * post, 0.106, k * (d / 2 - 0.044), 0.041)
    }
    box(p, milk, -s * post, 2.11, 0, 0.11, 0.11, d)
    for (let j = -8; j <= 8; j++) rod(p, '#dfede4', -s * post, 2.08, j * 0.214, s * post, 0.103, j * 0.214, 0.015)
    for (let j = 0; j <= 9; j++) box(p, '#dfede4', s * post * (1 - j / 5), 0.114 + j * 0.196, 0, 0.021, 0.021, d - 0.06)
    const mast = group(stand.p, (stand.w / 2 - 0.48) * s, 0, -0.116)
    mast.scale.setScalar(1.36)
    cyl(mast, slate, 0, 2.04, 0, 0.085, 4.08)
    cyl(mast, stone, 0, 0.357, 0, 0.239, 0.685)
    box(mast, slate, 0, 4.138, 0, 1.069, 1.017, 0.181, -0.196)
    for (const j of both)
      for (const k of both) {
        cyl(mast, '#ede6b8', j * 0.238, 4.13 + k * 0.239, 0.126 - 0.034 * k, 0.211, 0.093, half - 0.2)
        cyl(mast, '!#fffcc9', j * 0.238, 4.118 + k * 0.239, 0.188 - 0.034 * k, 0.165, 0.061, half - 0.2)
      }
  }
  ball(g, milk, 2.49, 0.305, 2.437, 0.465)
  for (let j = 0; j < 5; j++) {
    const a = (j * tau) / 5
    bud(g, slate, 2.49 + 0.189 * Math.sin(a), 0.305 + 0.184 * Math.cos(a), 2.552, 0.123)
  }
}
function restaurant(g) {
  box(g, milk, 0, 1.24, -0.84, 6.51, 2.48, 3.49)
  roof(g, 0, 2.48, -0.84, 3.53, 6.53, 1.43, '#c56c5e', half)
  box(g, milk, 0, 1.3, 1, 2.9, 2.6, 1.63)
  roof(g, 0, 2.6, 0.83, 3, 2.32, 1.12, '#d9866e')
  entrance(g, 1.84, 1.81)
  for (const i of both) {
    pane(g, i * 2.3, 1.24, 0.94, 1.4, 1.65)
    const side = group(g, i * 3.26, 0, -0.71, i * half)
    pane(side, 0, 1.21, 0, 1.91, 1.47)
    for (let k = -3; k <= 3; k++)
      box(side, k % 2 ? milk : '#e89763', k * 0.31, 2.159, 0.302, 0.304, 0.093, 0.767, 0.413)
    for (let k = -1; k <= 1; k++) box(g, wood, i * 2.31 + k * 0.507, 1.234, 1.089, 0.046, 1.671, 0.082)
  }
  plant(g, 3.43, 0.84, 0, true)
  tree(g, -3.64, -2.29, 0.34)
  for (let i = -4; i <= 4; i++) {
    box(g, i % 2 ? milk : '#f0a574', i * 0.322, 2.27, 2.19, 0.323, 0.125, 0.9, 0.39)
    soft(g, i % 2 ? milk : '#f0a574', i * 0.322, 2.06, 2.56, 0.32, 0.32, 0.11)
  }
  cyl(g, milk, 0, 2.98, 2.06, 0.55, 0.13, half)
  for (const i of both) box(g, wood, i * 0.126, 2.97, 2.16, 0.065, 0.67, 0.068)
  ball(g, wood, 0.13, 3.12, 2.17, 0.17, 0.31, 0.07)
  for (let i = -1; i <= 1; i++) box(g, wood, -0.13 + i * 0.077, 3.18, 2.17, 0.034, 0.24, 0.06)
  const terrace = group(g, -2.547, 0, 1.962)
  terrace.scale.set(0.947, 1, 0.715)
  cafe(terrace, 0, 0, true)
  box(g, wood, 2.75, 0.69, 2.21, 1.03, 1.45, 0.15, -0.2)
  box(g, '#365953', 2.75, 0.75, 2.31, 0.88, 1.15, 0.08, -0.2)
  box(g, wood, 2.75, 0.675, 1.944, 0.926, 1.362, 0.109, 0.249)
  for (let j = 0; j < 3; j++) box(g, milk, 2.75, 0.57 + j * 0.2, 2.41 - j * 0.04, 0.52 - j * 0.08, 0.023, 0.032)
}
function rehearsal(g) {
  // A fluted arch behind the acoustic shell carries the outer glass fins.
  for (const [r, z] of [
    [3.69, -1.98],
    [3.77, -1.37],
    [3.85, -0.76],
  ]) {
    form(g, new T.TorusGeometry(r, 0.105, 8, 48, PI), '#fff1d9', 0, 0.45, z, 1, 1.439, 1)
    for (let j = 1; j < 12; j++) {
      const a = (j * PI) / 12
      box(g, '#ad7774', r * Math.cos(a), 0.45 + 1.439 * r * Math.sin(a), z + 0.27, 0.102, 0.146, 0.57, 0, 0, a)
    }
  }
  const back = new T.MeshLambertMaterial({ color: '#344579', side: T.DoubleSide })
  form(g, new T.CircleGeometry(3.23, 44, 0, PI), back, 0, 0.39, -2.29, 1, 1.22, 1)
  box(g, back, 0, 0.47, -2.31, 6.47, 0.86, 0.16)
  // Three continuous acoustic shells open toward the audience. Their lips overlap only
  // in depth, so a high camera sees a complete roof instead of disconnected hoops.
  for (let i = 0; i < 3; i++) {
    const z = -1.83 + i * 1.064,
      radius = 3.09 + i * 0.19
    const barrel = new T.CylinderGeometry(radius + 0.116, radius - 0.078, 1.077, 42, 1, true, half, PI)
    form(
      g,
      barrel,
      new T.MeshLambertMaterial({ color: ['#dfa896', '#edc9b0', '#f7d6c2'][i], side: T.DoubleSide }),
      0,
      0.43,
      z,
      1,
      1,
      1.23,
      half,
    )
    form(g, new T.TorusGeometry(radius + 0.09, 0.164, 7, 42, PI), milk, 0, 0.43, z + 0.539, 1, 1.23, 1)
    for (let j = 0; j < 9; j++) {
      const a = (j * PI) / 8
      rod(
        g,
        '#cf9d92',
        (radius - 0.062) * Math.cos(a),
        0.43 + (radius - 0.062) * 1.23 * Math.sin(a),
        z - 0.529,
        (radius + 0.126) * Math.cos(a),
        0.43 + (radius + 0.126) * 1.23 * Math.sin(a),
        z + 0.531,
        0.019,
      )
    }
  }
  form(g, new T.TorusGeometry(3.23, 0.108, 8, 48, PI), '#b87864', 0, 0.41, 0.801, 1, 1.231, 1)
  for (let i = 0; i < 19; i++) {
    const a = ((i + 0.5) * PI) / 19
    bud(g, '#fff7b0', 3.235 * Math.cos(a), 0.41 + 3.979 * Math.sin(a), 0.929, 0.138)
  }
  box(g, slate, 0, 1.759, -1.937, 4.64, 2.67, 0.16)
  print(g, 0, 1.764, -1.837, 4.464, 2.512, (c, w, h) => {
    const gradient = c.createLinearGradient(0, 0, 0, h)
    gradient.addColorStop(0, '#4f598e')
    gradient.addColorStop(0.58, '#bba3d5')
    gradient.addColorStop(1, '#f8c0b3')
    c.fillStyle = gradient
    c.fillRect(0, 0, w, h)
    c.fillStyle = '#fff8ce'
    const r = seeded(906)
    for (let i = 0; i < 127; i++) {
      const x = r() * w,
        y = r() * h,
        s = r() ** 4 * 4.5 + 0.84
      c.fillRect(x - s, y - 0.69, s * 2, 1.39)
      c.fillRect(x - 0.68, y - s, 1.38, s * 2)
    }
  })
  const cone = new T.CylinderGeometry(0.072, 0.807, 1, 16, 1, true)
  const tint = []
  for (let j = 0; j < cone.attributes.position.count; j++)
    tint.push(1, 0.92, 0.7, cone.attributes.position.getY(j) > 0.05 ? 0.31 : 0.032)
  cone.setAttribute('color', new T.Float32BufferAttribute(tint, 4))
  const beam = new T.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  })
  for (let i = -1; i <= 1; i++) {
    const x = 1.439 * i,
      h = 4.193 - 0.465 * Math.abs(i)
    cyl(g, slate, x, h, -0.074, 0.187, 0.391, -0.269)
    cyl(g, '!#fff1ba', x, h - 0.219, -0.013, 0.154, 0.069, -0.269)
    form(g, cone, beam, x * 0.82, (h + 0.23) / 2, 0.173, 1, h - 0.65, 1, -0.169, 0, -i * 0.154).castShadow = false
    const lamp = group(g, i * 1.59, 0.467, 1.793 - 0.248 * Math.abs(i))
    box(lamp, slate, 0, 0.092, 0, 0.49, 0.183, 0.422)
    cyl(lamp, slate, 0, 0.318, 0, 0.189, 0.538, -0.888)
    cyl(lamp, '!#ffebc4', 0, 0.499, -0.225, 0.159, 0.062, -0.888)
  }
  const deck = cyl(g, stone, 0, 0.23, 0, 3.75, 0.41)
  deck.scale.z = 5.61
  form(g, 'cap', '#f7d9bc', 0, 0.442, 0, 6.651, 0.052, 4.344)
  const rail = new T.CylinderGeometry(3.66, 3.66, 0.64, 36, 1, true, -1.32, 2.64)
  form(
    g,
    rail,
    new T.MeshLambertMaterial({ color: glass, side: T.DoubleSide, transparent: true, opacity: 0.69 }),
    0,
    0.78,
    0,
    1,
    1,
    0.76,
  )
  for (let i = -5; i <= 5; i++) cyl(g, gold, 3.66 * Math.sin(i * 0.26), 0.79, 2.78 * Math.cos(i * 0.26), 0.044, 0.76)
}
function home(g) {
  box(g, milk, 0, 1.52, -0.67, 5.36, 3.04, 3.78)
  roof(g, 0, 3.04, -0.67, 3.82, 5.38, 1.51, '#b76e51', half)
  box(g, milk, 1.19, 1.54, 1.09, 2.15, 3.08, 1.33)
  roof(g, 1.19, 3.08, 0.63, 2.16, 2.39, 1.33, coral)
  roof(g, -1.33, 3.45, 0.74, 1.12, 1.18, 0.59, coral)
  box(g, milk, -1.33, 3.213, 1.02, 0.959, 0.451, 0.69)
  pane(g, -1.33, 3.39, 1.38, 0.67, 0.62)
  pane(g, 1.19, 3.09, 1.78, 0.71, 0.79)
  pane(g, 1.19, 1.29, 1.78, 1.09, 1.11)
  box(g, coral, 1.19, 2.019, 2.073, 1.673, 0.145, 0.726, 0.231)
  for (const side of both) pane(group(g, side * 2.69, 0, -0.6, side * half), 0, 1.377, 0, 1.2, 1.27)
  const door = group(g, -0.78, 0, 0)
  entrance(door, 1.26, 1.15)
  box(door, '#b77b53', 0, 1.03, 1.448, 1.17, 1.75, 0.131)
  box(door, glass, 0, 1.525, 1.544, 0.91, 0.543, 0.057)
  for (const s of both) box(door, '#d59e6a', s * 0.254, 0.754, 1.537, 0.43, 0.742, 0.074)
  ball(door, gold, 0.425, 1.001, 1.597, 0.142)
  box(g, '#bb8061', -1.799, 3.976, -1.68, 0.594, 1.37, 0.648)
  box(g, '#9c6953', -1.799, 4.654, -1.68, 0.767, 0.199, 0.838)
  box(g, coral, -0.78, 2.17, 1.54, 1.54, 0.14, 0.81, 0.28)
  for (const s of both) {
    tree(g, 3.26 * s, 1.97, 0.65)
    for (let j = 0; j < 10; j++) box(g, milk, 3.77 * s, 0.39, -2.61 + j * 0.58, 0.14, 0.78, 0.17)
    box(g, milk, 3.77 * s, 0.44, 0, 0.088, 0.126, 5.51)
    box(g, milk, s * 2.33, 0.41, 2.67, 2.98, 0.13, 0.11)
    for (let j = 0; j < 7; j++) box(g, milk, s * (0.94 + j * 0.47), 0.39, 2.67, 0.17, 0.78, 0.16)
  }
  cyl(g, slate, -1.44, 0.54, 2.47, 0.075, 1.05)
  soft(g, blue, -1.44, 1.16, 2.47, 0.61, 0.59, 0.74)
  box(g, slate, -1.44, 1.21, 2.86, 0.39, 0.066, 0.032)
  box(g, '#e36d55', -1.759, 1.38, 2.368, 0.071, 0.379, 0.237)
  plant(g, 2.48, 2.154, 0, true)
}
function gate(g, spec) {
  const road = texture(768, 288, (c, w, h) => {
    c.fillStyle = '#647189'
    c.fillRect(0, 0, w, h)
    c.fillStyle = '#fffae9'
    for (let j = -3; j <= 3; j++) c.fillRect(w / 2 + j * 82 - 24, 44, 48, 199)
  })
  surface(g, new T.MeshLambertMaterial({ map: road }), 0, 0.044, 0, 5.998, 2.398).castShadow = false
  for (const s of both) {
    const { p, w, d } = support(g, spec, s < 0 ? 0 : 1)
    box(p, '#e5d3bb', 0, 1.287, 0, w, 2.474, d)
    box(p, milk, 0, 2.607, 0, w, 0.158, d)
    for (let j = 0; j < 5; j++) box(p, '#c6ac97', 0, 0.53 + j * 0.421, 0.001, w + 0.028, 0.039, d + 0.015)
    for (let j = -2; j <= 2; j++) bud(p, leaf, 0, 2.816, j * 0.435, 1.316, 0.745, 0.829)
    lamp(p, -s * 0.206, 0.759, 2.57, 0.647)
  }
  // Leave a clear tunnel through the blossom canopy, including the two side signs.
  const r = seeded(3201)
  box(g, '#786455', 0, 3.449, -0.757, 7.421, 0.15, 0.255)
  for (let j = 0; j < 23; j++) {
    const x = -3.472 + j * 0.315
    const z = -0.786 + 0.155 * Math.sin(j * 2.39)
    const span = (0.684 + r() * 0.782) * (Math.abs(x) < 1.54 ? 0.604 : 1)
    bud(g, j % 2 ? '#66885b' : '#91ae66', x, 3.576 + r() * 0.173, z, 0.788, 0.546, 0.777)
    for (let k = 0; k <= 6; k++) {
      const slice = 1 - k * 0.111
      form(
        g,
        'stone',
        ['#9679c7', '#b595d9', '#c8a3ed', '#ccabef', '#d1a6e9', '#e0b9ef', '#e8c9ff'][k],
        x + 0.076 * Math.sin(2 * k + j),
        3.47 - (span * k) / 6,
        z + 0.25 + 0.072 * Math.cos(j - k),
        slice * 0.464,
        0.295,
        slice * 0.516,
      )
    }
  }
  // Recessed lattice and a second row of trailing flowers at the street entrance.
  for (const x of [-3.55, -3.24, 3.24, 3.55]) {
    box(g, '#ab9475', x, 3.07, 0, 0.094, 0.108, 2.2)
    for (let j = 0; j < 6; j++) {
      const z = -1 + j * 0.39
      bud(g, leaf, x, 3.13, z, 0.57, 0.43, 0.5)
      bud(g, j % 2 ? '#dfbef0' : '#c697da', x, 2.803, z, 0.228, 0.58 + r() * 0.38, 0.247)
    }
  }
  const machine = support(g, spec, 2)
  machine.p.scale.set(machine.w / 0.98, 1, machine.d / 0.9)
  vending(machine.p, 0, -0.049, blue)
  const chalk = support(g, spec, 3)
  box(chalk.p, coral, 0, 0.714, 0, chalk.w, 1.403, 0.068)
  box(chalk.p, '#ffd4d5', 0, 0.739, 0.039, 0.821, 1.219, 0.013)
  for (let j = 0; j < 3; j++) box(chalk.p, milk, 0, 0.64 + 0.191 * j, 0.048, 0.487 - 0.074 * j, 0.043, 0.004)
}
function stop(g, spec) {
  // Continue the timber walk up to the kiosk. The actual sea lies past the sand.
  for (let i = 0; i < 10; i++) box(g, i % 2 ? '#e3bf91' : '#eccda1', -2.68 + i * 0.48, 0.009, -0.58, 0.466, 0.052, 1.86)
  const { p: hut, w, d } = support(g, spec, 0)
  box(hut, milk, 0, 1.014, 0, w, 1.963, d)
  roof(hut, 0, 1.995, 0, d, w, 0.466, blue, half)
  for (let j = -3; j <= 3; j++) box(hut, blue, j * 0.266, 0.992, d / 2 + 0.023, 0.131, 1.875, 0.045)
  const { p: busSign } = support(g, spec, 4)
  cyl(busSign, slate, 0, 1.12, 0, 0.042, 2.22)
  print(busSign, 0, 2.09, 0.058, 0.96, 0.516, (c, W, H) => {
    c.fillStyle = '#206783'
    c.fillRect(0, 0, W, H)
    c.fillStyle = milk
    c.font = 'bold 91px sans-serif'
    c.fillText('海滨站', 42, 99)
    c.font = 'bold 48px sans-serif'
    c.fillText('BAY    02  →', 41, 168)
  })
  const line = group(hut, -0.348, 0, d / 2 + 0.044)
  pane(line, 0, 1.23, 0, 0.61, 0.659)
  band(line, '#e46d56', 0.85, 1.18, 0.061, 0.693)
  for (let k = 0; k < 4; k++)
    box(
      line,
      milk,
      0.85 + 0.314 * Math.cos(k * half),
      1.18 + 0.314 * Math.sin(k * half),
      0.064,
      0.08,
      0.119,
      0.094,
      0,
      0,
      k * half,
    )
  const { p: rail, w: len } = support(g, spec, 1)
  box(rail, blue, 0, 0.9, 0, len, 0.093, 0.119)
  for (let j = -2; j <= 2; j++) cyl(rail, blue, ((len - 0.128) * j) / 4, 0.504, 0, 0.056, 0.989)
  for (const i of both) {
    const surf = group(rail, 1.157 + i * 0.259, 1.318, 0.032)
    surf.rotation.z = -i * 0.154 - 0.084
    ball(surf, i < 0 ? '#5c84bb' : '#efa64d', 0, 0, 0, 0.478, 2.578, 0.108)
    for (const s of both) box(surf, milk, 0, s * 0.433, 0.052, 0.389, 0.113, 0.025, 0, 0, 0.369)
    box(surf, milk, 0, 0, 0.059, 0.031, 1.677, 0.018)
  }
  const { p: shade } = support(g, spec, 2)
  const umbrella = group(shade, -0.257, 0, 0.037)
  umbrella.scale.setScalar(0.848)
  parasol(umbrella, 0, 0, '#ed8e42')
  for (let j = -2; j <= 2; j++) box(shade, j % 2 ? milk : blue, j * 0.122, 0.433, 0.059, 0.119, 0.103, 0.875, 0.359)
  for (const i of both)
    for (const j of both) box(shade, wood, i * 0.291, 0.218, j * 0.228, 0.043, 0.478, 0.057, 0.32 * j)
  ball(shade, milk, -0.218, 0.718, 0.236, 0.339)
  band(shade, coral, -0.218, 0.718, 0.236, 0.371, 0.519)
}
function museum(g) {
  box(g, '#e9cfad', 0, 1.97, -0.41, 6.82, 3.94, 4.28)
  for (const y of [1.02, 2.93]) {
    for (const s of both) {
      const wall = group(g, 0, 0, -0.41, s * half)
      for (const x of [-1.31, 0, 1.31]) pane(wall, x, y, 3.42, 0.72, 1.04, true)
      for (const x of [1.67, 2.64]) pane(g, s * x, y, 1.74, 0.61, 1.11, true)
    }
    box(g, milk, 0, y + 0.97, -0.41, 7.09, 0.16, 4.57)
  }
  const copper = '#53958b'
  form(g, new T.CylinderGeometry(0.68, 1, 1, 4, 1, false, PI / 4), copper, 0, 4.66, -0.41, 5.17, 1.36, 3.44)
  box(g, '#346d70', 0, 4.006, -0.41, 7.36, 0.13, 4.883)
  box(g, '#77aea0', 0, 5.36, -0.41, 5.12, 0.15, 3.498)
  for (const s of both) {
    box(g, stone, 0, 5.507, -0.41 + s * 1.596, 4.92, 0.18, 0.134)
    box(g, stone, s * 2.417, 5.506, -0.41, 0.14, 0.18, 3.153)
    box(g, milk, s * 3.257, 1.994, 1.82, 0.231, 3.989, 0.27)
    box(g, milk, s * 1.256, 2.113, 1.833, 0.286, 4.226, 0.309)
    for (let i = -6; i <= 6; i++)
      rod(g, '#357278', i * 0.597, 4.087, -0.41 + s * 2.408, i * 0.403, 5.361, -0.41 + s * 1.671, 0.022)
    for (let i = -3; i <= 3; i++)
      rod(g, '#357278', s * 3.658, 4.087, -0.41 + i * 0.689, s * 2.493, 5.347, -0.41 + i * 0.469, 0.023)
    const dormer = group(g, s * 2.16, 4.037, 1.528)
    box(dormer, milk, 0, 0.39, 0, 0.706, 0.784, 0.982)
    roof(dormer, 0, 0.781, 0, 0.703, 1.033, 0.338, copper)
    pane(dormer, 0, 0.326, 0.49, 0.352, 0.412, true)
  }
  cyl(g, copper, 0, 4.011, 1.468, 1.279, 1.476, half)
  cyl(g, stone, 0, 4.011, 2.213, 1.18, 0.1, half)
  box(g, '#eed6b6', 0, 3.536, 2.228, 2.358, 1.17, 0.115)
  cyl(g, slate, 0, 4.463, 2.315, 0.416, 0.119, half)
  band(g, gold, 0, 4.463, 2.393, 0.886)
  for (let k = 0; k < 4; k++) box(g, stone, 0, 4.463, 2.399, 0.028, 0.731, 0.051, 0, 0, (k * PI) / 4)
  ball(g, gold, 0, 4.463, 2.431, 0.101)
  for (let i = -1; i <= 1; i++) pane(g, i * 0.638, 3.423, 2.307, 0.396, 0.751, true)
  form(g, new T.CylinderGeometry(0.92, 0.92, 1, 8), milk, 0, 5.84, -0.41, 1, 1, 1)
  for (let i = 0; i < 8; i++) box(group(g, 0, 5.86, -0.41, (i * PI) / 4), slate, 0, 0, 0.895, 0.33, 0.59, 0.068)
  form(g, new T.SphereGeometry(1, 8, 5, 0, tau, 0, half), copper, 0, 6.29, -0.41, 1.08, 0.98, 1.08)
  cyl(g, gold, 0, 7.33, -0.41, 0.054, 0.59)
  for (let k = 0; k < 4; k++)
    form(g, new T.TorusGeometry(1.086, 0.032, 5, 24, PI), '#397370', 0, 6.287, -0.41, 1, 0.916, 1, 0, (k * PI) / 4)
  ball(g, gold, 0, 7.618, -0.41, 0.151)
  entrance(g, 2.028, 1.42, true)
  box(g, milk, 0, 2.724, 2.042, 2.799, 0.203, 0.926)
  box(g, stone, 0, 2.904, 2.073, 2.551, 0.138, 0.772)
  for (const s of both) {
    box(g, slate, s * 1.19, 1.08, 1.91, 0.13, 0.12, 0.39)
    lamp(g, s * 1.19, 2.06, 1.03, 0.44)
    plant(g, 2.52 * s, 2.45, 0, true)
  }
  const banner = group(g, 2.19, 0, 2.289)
  box(banner, gold, 0, 4.008, 0, 1.574, 0.095, 0.147)
  for (const s of both) {
    ball(banner, gold, s * 0.83, 4.008, 0, 0.174)
    box(banner, gold, s * 0.647, 2.81, 0.012, 0.056, 2.269, 0.061)
    box(banner, '#315881', s * 0.319, 1.724, 0.018, 0.763, 0.333, 0.05, 0, 0, -s * 0.409)
    box(banner, gold, s * 0.319, 1.562, 0.066, 0.734, 0.058, 0.066, 0, 0, -s * 0.409)
  }
  box(banner, '#315881', 0, 2.881, 0, 1.29, 2.172, 0.056)
  crest(banner, 0, 3.071, 0.087, 1.04)
  for (let k = 0; k < 2; k++)
    for (let j = -2; j <= 2; j++) {
      box(
        banner,
        '#9bc0d6',
        j * 0.232,
        2.053 + k * 0.19 + 0.053 * Math.sin(j * 2),
        0.049,
        0.253,
        0.057,
        0.033,
        0,
        0,
        0.29 * Math.cos(j * 2),
      )
    }
  tree(g, -3.48, 2.49, 0.46)
}
function road(g, spec) {
  const { p: seat, w, d } = support(g, spec, 0)
  seat.scale.set(w / 1.9, 1, d / 0.566)
  bench(seat, 0, 0)
  for (const x of [-0.86, 0.86]) {
    box(seat, slate, x, 0.69, 0, 0.057, 0.051, 0.538)
    box(seat, slate, x, 0.52, 0.244, 0.052, 0.339, 0.05)
  }
  soft(seat, '#b36558', 0.54, 0.871, 0.018, 0.524, 0.584, 0.333)
  box(seat, '#f6b876', 0.54, 0.968, 0.223, 0.39, 0.104, 0.061)
  const { p: rail, w: len } = support(g, spec, 1)
  for (let j = -4; j <= 4; j++) {
    const x = (j * (len - 0.176)) / 8
    box(rail, stone, x, 0.481, 0, 0.176, 0.956, 0.198)
    box(rail, slate, x, 0.891, 0, 0.201, 0.111, 0.21)
  }
  for (const y of [0.456, 0.97]) box(rail, milk, 0, y, 0, len, 0.098, 0.141)
  const sign = group(rail, 2.401, 0, 0)
  cyl(sign, slate, 0, 1.217, 0, 0.064, 2.42)
  cyl(sign, blue, 0, 2.44, 0, 0.527, 0.148, half)
  for (const s of both) box(sign, milk, -0.121, 2.44 + s * 0.133, 0.083, 0.394, 0.119, 0.031, 0, 0, s * 0.72)
  box(sign, milk, 0.14, 2.44, 0.084, 0.367, 0.11, 0.04)
  const r = seeded(237)
  for (let i = 0; i < 74; i++)
    bud(
      g,
      i % 2 ? '#ef9daf' : '#fbc9d4',
      r() * 6.55 - 3.276,
      0.074,
      r() * 3.168 - 1.586,
      0.139,
      0.017,
      0.072,
      0,
      tau * r(),
    )
}
function carriage(p, x) {
  const train = group(p, x, 0, 0)
  train.scale.set(1, 1.18, 1.16)
  soft(train, slate, 0, 0.576, 0, 12.86, 0.536, 1.99)
  soft(train, '#fff4dd', 0, 1.726, 0, 13.806, 2.143, 2.554)
  soft(train, '#f47442', 0, 1.097, 0, 13.967, 0.394, 2.613)
  soft(train, '#ef7848', 0, 2.497, 0, 13.889, 0.194, 2.579)
  soft(train, '#f2cda8', 0, 2.809, 0, 13.274, 0.116, 2.009)
  for (const i of both) {
    const cab = group(train, 6.873 * i, 0, 0, i * half)
    soft(cab, slate, 0, 1.967, 0, 2.015, 1.012, 0.211)
    soft(cab, glass, 0, 1.877, 0.133, 1.794, 0.684, 0.103)
    for (let j = -2; j <= 2; j++) box(cab, '!#fff0b2', j * 0.167, 2.33, 0.129, 0.117, 0.078, 0.056)
    for (const j of both) {
      soft(cab, '!#ffeed1', j * 0.806, 1.127, 0.163, 0.369, 0.274, 0.096)
      box(cab, slate, j * 0.694, 0.666, 0.057, 0.247, 0.32, 0.25)
    }
    for (let j = -4; j <= 4; j++) {
      const door = Math.abs(j) === 3
      const pane = group(train, j * 1.435, 0, i * 1.281, i > 0 ? 0 : PI)
      box(pane, door ? '#7f99a8' : slate, 0, door ? 1.579 : 1.906, 0, 1.189, door ? 1.709 : 0.911, 0.087)
      box(pane, glass, 0, 1.906, 0.066, 1.046, 0.763, 0.056)
      box(pane, '#dcf0ed', -0.193, 1.89, 0.113, 0.124, 0.692, 0.024, 0, 0, -0.588)
      if (door) {
        box(pane, milk, 0, 1.233, 0.082, 1.119, 0.471, 0.04)
        box(pane, slate, 0, 1.58, 0.123, 0.055, 1.596, 0.044)
      }
    }
    soft(train, '#dd794e', 3.512 * i, 2.976, 0, 2.573, 0.23, 1.428)
    soft(train, milk, 3.512 * i, 3.119, 0, 2.282, 0.087, 1.198)
    for (let j = -3; j <= 3; j++) box(train, '#bba38c', 3.512 * i + j * 0.247, 3.184, 0, 0.106, 0.053, 0.827)
    for (const k of both)
      for (const end of both) rod(train, slate, k * 0.821, 3.296, i * 0.416, 0, 3.296 + end * 0.386, i * 0.416, 0.044)
  }
  box(train, slate, 0, 3.715, 0, 0.241, 0.076, 1.394)
  box(train, slate, 0, 2.908, 0, 0.356, 0.12, 1.219)
  for (const k of [-5.25, -4.14, 4.14, 5.25]) {
    cyl(train, slate, k, 0.46, 0, 0.29, 2.19, half)
    for (const side of both) cyl(train, stone, k, 0.46, side * 1.11, 0.183, 0.053, half)
  }
}

function trainShed(g, spec) {
  const steel = '#487286',
    edge = '#d3e7e5'
  const posts = spec.obstacles.slice(4)
  const z = (posts[0].z + posts.at(-1).z) / 2 - spec.z
  const depth = posts.at(-1).z - posts[0].z + 0.6
  const bay = posts[1].x - posts[0].x,
    radius = bay / 2,
    height = 5.12
  const footHeight = 1.02,
    trimHeight = 0.105,
    shaftBase = footHeight + trimHeight
  // The translucent barrels share six lines of steel columns on each platform.
  for (const { x, z, w } of posts) {
    const pillar = group(g, x - spec.x, 0, z - spec.z)
    box(pillar, edge, 0, footHeight / 2, 0, w, footHeight, w)
    box(pillar, gold, 0, footHeight + trimHeight / 2, 0, w + 0.036, trimHeight, w + 0.036)
    box(pillar, steel, 0, (height + shaftBase) / 2, 0, w - 0.094, height - shaftBase, 0.31)
    for (const side of both) rod(pillar, steel, 0, 3.98, 0, 0, height, side * 0.96, 0.074)
  }
  const canopy = group(g)
  canopy.name = 'StationCanopy'
  const arch = new T.TorusGeometry(radius, 0.115, 7, 28, PI)
  const sheet = new T.CylinderGeometry(radius, radius, depth, 28, 1, true, half, PI)
  const glazing = new T.MeshPhongMaterial({
    color: '#93ced9',
    specular: '#bff4ff',
    shininess: 42,
    side: T.DoubleSide,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  })
  for (let i = 0; i < 5; i++) {
    const x = posts[i].x - spec.x + radius
    const roof = group(canopy, x, height, z)
    roof.name = 'StationBay-' + (i + 1)
    const panel = form(roof, sheet, glazing, 0, 0, 0, 1, 1, 0.795, half)
    panel.castShadow = false
    for (const end of [-1, -0.34, 0.34, 1]) {
      const outer = Math.abs(end) === 1
      const rib = form(roof, arch, outer ? edge : steel, 0, 0, (end * depth) / 2, 1, 0.795, outer ? 1.3 : 0.61)
      if (outer) rib.name = 'StationRib'
    }
    for (let bar = 0; bar < 6; bar++) {
      const a = (bar * PI) / 6
      box(
        roof,
        bar === 0 ? steel : edge,
        radius * Math.cos(a),
        radius * 0.795 * Math.sin(a),
        0,
        bar === 0 ? 0.31 : 0.069,
        bar === 0 ? 0.33 : 0.079,
        depth + 0.12,
      )
    }
    for (const side of both) {
      const face = (side * depth) / 2
      box(roof, steel, 0, 0, face, bay, 0.23, 0.31)
      box(roof, gold, 0, -0.1515, face, bay, 0.073, 0.283)
      for (const k of both) rod(roof, steel, k * radius, 0, face, k * 1.78, 2.01, face, 0.068)
      box(roof, '!#fff3c9', 0, -0.231, face - side * 0.095, 2.76, 0.086, 0.12)
    }
  }
  box(canopy, steel, posts[0].x - spec.x, height, z, 0.31, 0.33, depth + 0.12)
  const sign = group(canopy, 0, height - 0.36, z + depth / 2 + 0.23)
  box(sign, steel, 0, 0, 0, 5.24, 1.05, 0.17)
  print(sign, 0, 0, 0.095, 5.1, 0.943, (c, w, h) => {
    c.fillStyle = '#325c6e'
    c.fillRect(0, 0, w, h)
    c.fillStyle = '#ffe4a6'
    c.fillRect(5, 5, 65, h - 10)
    c.fillStyle = '#325569'
    c.textAlign = 'center'
    c.font = 'bold 52px sans-serif'
    c.fillText('01', 37, h * 0.72)
    c.font = 'bold 46px sans-serif'
    c.fillStyle = '#fff9e8'
    c.fillText('小镇终点站', 222, h * 0.59)
    c.font = '20px sans-serif'
    c.fillText('S O L A    T E R M I N A L', 222, h * 0.879)
  })
  batchPaint(canopy).userData.cutaway = true
}
function station(g, spec) {
  const { w, d, p } = support(g, spec, 0)
  box(p, '#baab97', 0, 0.022, 0, w, 0.043, d)
  for (let j = -20; j <= 20; j++) box(p, wood, j * 0.775, 0.099, 0, 0.29, 0.108, 2.71)
  const platform = texture(3072, 384, (c, W, H) => {
    c.fillStyle = '#e3e1d6'
    c.fillRect(0, 0, W, H)
    c.strokeStyle = '#a4ada9'
    c.lineWidth = 1.4
    for (let x = 0; x < W; x += 96) for (let y = 0; y < H; y += 96) c.strokeRect(x, y, 96, 96)
    c.fillStyle = '#9dabab'
    c.fillRect(0, 0, W, 66)
    c.fillStyle = '#ffe196'
    c.fillRect(0, 23, W, 5)
    c.fillStyle = '#eeb54c'
    c.fillRect(0, 66, W, 45)
    for (let j = 0; j < W; j += 12) {
      for (let k = 0; k < 4; k++) {
        c.fillStyle = '#bb8036'
        c.fillRect(j, 70 + 10 * k, 5, 5)
        c.fillStyle = '#ffdb79'
        c.fillRect(j, 69 + 10 * k, 5, 4)
      }
    }
    for (let x = 0; x < W; x += 144) {
      c.fillStyle = '#324659'
      c.fillRect(x, 0, 91, 9)
      c.fillStyle = '#f9c751'
      for (let k = 0; k < 4; k++) c.fillRect(x + 6 + 23 * k, 0, 12, 9)
    }
  })
  const tile = new T.MeshLambertMaterial({ map: platform })
  for (const side of both) {
    box(p, slate, 0, 0.201, side * 0.785, w, 0.126, 0.129)
    box(p, stone, 0, 0.036, side * 2.061, w, 0.073, 0.71)
    const strip = surface(p, tile, 0, 0.071, side * 3.89, w, 4.4)
    if (side < 0) strip.rotation.z = PI
    strip.castShadow = false
  }
  const train = group(p)
  carriage(train, -7.15)
  carriage(train, 7.15)
  batchPaint(train).userData.cutaway = true
  trainShed(g, spec)
  const { p: gates, w: gw } = support(g, spec, 1)
  gates.scale.setScalar(1.5)
  for (const j of [-1, 0, 1]) {
    const x = j * (gw / 3 - 0.273)
    soft(gates, '#627687', x, 0.631, 0, 0.432, 1.162, 1.143)
    soft(gates, milk, x, 1.221, 0, 0.445, 0.135, 1.163)
    box(gates, '!#4cded4', x, 1.307, 0.269, 0.307, 0.051, 0.293)
    box(gates, '#325972', x, 0.868, 0.572, 0.264, 0.305, 0.031)
    box(gates, '!#66ffbe', x, 0.876, 0.594, 0.143, 0.056, 0.019)
  }
  // The awning is cantilevered from the rear edge of the turnstile footprint.
  for (const s of both) {
    cyl(gates, slate, s * 1.328, 1.614, -0.489, 0.082, 3.114)
    rod(gates, slate, s * 1.328, 2.298, -0.493, s * 1.328, 3.193, 0.698, 0.053)
  }
  box(gates, blue, 0, 3.247, 0.043, 4.164, 0.157, 2.244, -0.083)
  for (let j = -3; j <= 3; j++)
    box(gates, j % 2 ? '#b5dad9' : '#fdf0d2', j * 0.574, 3.361, 0.043, 0.532, 0.083, 2.147, -0.083)
  box(gates, milk, 0, 3.331, 1.167, 4.246, 0.226, 0.124)
  const { p: sign } = support(g, spec, 2)
  sign.scale.setScalar(1.45)
  cyl(sign, slate, 0, 1.413, 0, 0.059, 2.826)
  for (const j of both) {
    box(sign, blue, j * 0.195, 2.48 + j * 0.236, 0, 2.476, 0.407, 0.122)
    box(sign, milk, j * 0.248, 2.48 + j * 0.236, 0.081, 1.517, 0.068, 0.043)
    for (const k of both)
      box(sign, milk, j * 0.94, 2.48 + j * 0.236 + k * 0.092, 0.083, 0.272, 0.065, 0.041, 0, 0, -j * k * 0.812)
  }
  const { p: poster, w: pw } = support(g, spec, 3)
  poster.scale.set(1, 1.42, 1.42)
  box(poster, slate, 0, 1.413, 0, pw, 2.696, 0.21)
  box(poster, glass, 0, 1.421, 0.116, pw - 0.233, 2.42, 0.074)
  cyl(poster, '!#ffe0a3', 0.461, 1.903, 0.179, 0.319, 0.033, half)
  for (const s of both)
    form(poster, point, s > 0 ? leaf : blue, s * 0.436, 1.062, 0.184, 0.641, 0.893 + s * 0.264, 0.047)
  box(poster, milk, 0, 0.468, 0.175, 2.389, 0.444, 0.047)
  for (let j = -2; j <= 2; j++) cyl(poster, j === 0 ? coral : blue, 0.439 * j, 0.47, 0.211, 0.091, 0.049, half)
}
const builders = {
  plaza,
  'teaching-building': teaching,
  'science-classroom': science,
  class: schoolClass,
  'outreach-center': outreach,
  club,
  shop,
  field,
  restaurant,
  rehearsal,
  home,
  'school-gate': gate,
  stop,
  museum,
  road,
  station,
}

// Keep each asset independently replaceable. Batch only untextured, opaque paint within that asset.
export function batchPaint(root) {
  root.updateWorldMatrix(true, true)
  const inverse = root.matrixWorld.clone().invert()
  const sets = new Map()
  function collect(node) {
    if (node !== root && node.userData.cutaway) return
    for (const child of node.children) collect(child)
    const mat = node.material
    if (
      !node.isMesh ||
      node.isInstancedMesh ||
      !mat.isMeshLambertMaterial ||
      mat.map ||
      mat.transparent ||
      mat.side !== T.FrontSide ||
      mat.emissive.getHex() !== 0
    )
      return
    if (!sets.has(node.geometry)) sets.set(node.geometry, [])
    sets.get(node.geometry).push(node)
  }
  collect(root)
  const matrix = new T.Matrix4()
  const paint = new T.MeshLambertMaterial()
  for (const [geometry, parts] of sets) {
    if (parts.length < 3) continue
    const batch = new T.InstancedMesh(geometry, paint, parts.length)
    batch.castShadow = batch.receiveShadow = true
    parts.forEach((part, i) => {
      batch.setMatrixAt(i, matrix.multiplyMatrices(inverse, part.matrixWorld))
      batch.setColorAt(i, part.material.color)
      part.removeFromParent()
    })
    root.add(batch)
  }
  return root
}

export function buildOutdoorBuildings(landmarks, { assetRegistry = null } = {}) {
  const forecourt = new T.MeshLambertMaterial({
    map: texture(512, 384, (c, w, h) => {
      c.fillStyle = '#eddcca'
      c.fillRect(0, 0, w, h)
      c.fillStyle = '#a2c47b'
      c.fillRect(6, 6, w - 12, h - 12)
      c.fillStyle = '#f4e6d4'
      c.fillRect(w * 0.34, h * 0.63, w * 0.32, h * 0.37)
      c.fillRect(36, h * 0.72, w - 72, h * 0.197)
      c.strokeStyle = '#b9ac9473'
      c.lineWidth = 1.4
      for (let i = 0; i < w; i += 32) for (let j = 0; j < h; j += 32) c.strokeRect(i, j, 32, 32)
    }),
  })
  const root = new T.Group(),
    byId = new Map()
  for (const spec of landmarks) {
    const site = group(root, spec.x, 0, spec.z, spec.facing)
    site.name = spec.id
    const holder = group(site)
    function buildProcedural() {
      const model = new T.Group()
      const block = group(model)
      const scale = ['school-gate', 'stop', 'road'].includes(spec.id) ? 1.5 : 1
      const width = spec.blocksWalk ? 8 : spec.w / scale
      const depth = spec.blocksWalk ? 6 : spec.d / scale
      const height = { 'teaching-building': 1.5, 'outreach-center': 1.4, museum: 1.43, rehearsal: 1.55, shop: 1.5 }
      block.scale.set(spec.w / width, spec.blocksWalk ? (height[spec.id] ?? 1.46) : scale, spec.d / depth)
      if (spec.blocksWalk) {
        box(block, stone, 0, 0.006, 0, width - 0.024, 0.055, depth - 0.024)
        surface(block, forecourt, 0, 0.035, 0, width - 0.022, depth - 0.022).castShadow = false
      }
      builders[spec.id](block, spec)
      if (spec.blocksWalk) {
        // The shared page can run without a shadow map. Ground the model independently.
        shadow(block, 0.19, -0.17, 9.31, 7.13, 0.076)
      }
      const anchor = group(model, 0, 0, spec.door.z - spec.z)
      anchor.name = 'DoorAnchor'
      return batchPaint(model)
    }
    const mount = assetRegistry
      ? assetRegistry.mount(spec.slotId, holder, buildProcedural).wrapper
      : holder.add(buildProcedural())
    mount.userData.landmarkZone = spec.zone
    const entry = new T.MeshBasicMaterial({ color: '#fff4c8', transparent: true, opacity: 0.42, depthWrite: false })
    if (spec.interiorId) surface(site, entry, 0, 0.034, spec.door.z - spec.z, 2.2, 1.08)
    const glow = surface(
      site,
      new T.MeshBasicMaterial({ color: '#fffada', transparent: true, opacity: 0.09, depthWrite: false }),
      0,
      0.019,
      0,
      spec.w + 0.65,
      spec.d + 0.65,
    )
    glow.visible = false
    byId.set(spec.id, {
      spec,
      group: site,
      holder,
      setFocused(active) {
        glow.visible = active
        entry.opacity = active ? 0.82 : 0.42
      },
    })
  }
  return { root, byId }
}
