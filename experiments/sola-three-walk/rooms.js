import * as T from 'three'
import { tables, seats } from './layout.js'
import {
  group,
  form,
  box,
  soft,
  bud,
  ball,
  cyl,
  rod,
  band,
  label,
  shadow,
  pick,
  glow,
  surface,
  texture,
  half,
  PI,
  tau,
  seeded,
  newStage,
  batch,
} from './craft.js'
import { curtain, fireflies, planter, rain, steam, tree } from './garden.js'

const cream = '#fff0cb',
  oak = '#aa693f',
  walnut = '#643b32',
  honey = '#dc9956',
  ink = '#253c49',
  gold = '#dda258'
const W = 16.4,
  D = 11.4
function boards(r, cafe, hall) {
  return texture(2048, 1424, (c, w, h) => {
    c.fillStyle = '#825033'
    c.fillRect(0, 0, w, h)
    const tone = hall
      ? ['#be7847', '#bb7443', '#c58150', '#d38a55', '#b96e45']
      : ['#df9e60', '#e9b579', '#e3ac70', '#eab679', '#e6b173']
    if (cafe) {
      for (let row = 0; row < 14; row++)
        for (let i = 0; i < 20; i++) {
          c.fillStyle = (row + i) % 2 === 0 ? '#edcd9a' : '#fff0cd'
          c.fillRect((w * i) / 20, (h * row) / 14, w / 20 - 0.95, h / 14 - 0.95)
          c.save()
          c.translate((w * i) / 20, (h * row) / 14)
          c.rotate(PI / 4)
          c.fillStyle = '#a06645'
          c.fillRect(-10, -10, 20, 20)
          c.restore()
        }
    } else {
      for (let j = 0; j < 22; j++) {
        const b = h / 22,
          y = j * b
        for (let x = -Math.floor(r() * 395); x < w; ) {
          const len = 235 + Math.floor(r() * 237)
          c.fillStyle = pick(r, tone)
          c.fillRect(x + 1, y + 1, len - 1, b - 1.1)
          c.fillStyle = '#fff0bf6e'
          c.fillRect(x + 2, y + 1, len - 4, 2)
          for (let k = 0; k < 9; k++) {
            const start = x + len * r() * 0.75,
              end = Math.min(x + len, start + r() * 183)
            const yy = y + 5 + r() * (b - 10)
            c.lineWidth = 1.5 + r() * 2
            c.strokeStyle = k % 2 ? '#73411414' : '#fff1cd1e'
            c.beginPath()
            c.moveTo(start, yy)
            c.bezierCurveTo(start + 36, yy - 5, end - 54, yy + 6, end, yy)
            c.stroke()
          }
          x += len
        }
      }
    }
    for (const [x, y, u, v] of [
      [0, 0, 175, 0],
      [w, 0, w - 175, 0],
      [0, 0, 0, 184],
      [0, h, 0, h - 86],
    ]) {
      const sh = c.createLinearGradient(x, y, u, v)
      sh.addColorStop(0, '#40272866')
      sh.addColorStop(1, '#4e321900')
      c.fillStyle = sh
      c.fillRect(0, 0, w, h)
    }
  })
}

function carpet(g, x, z, w, d, bg, edge, circle = false, angle = 0) {
  const r = seeded(1)
  const mat = new T.MeshLambertMaterial({
    map: texture(1024, 768, (c, width, height) => {
      if (circle) {
        c.beginPath()
        c.ellipse(512, 384, 508, 380, 0, 0, tau)
        c.clip()
      }
      c.fillStyle = bg
      c.fillRect(0, 0, width, height)
      c.strokeStyle = edge
      for (const [pad, thick] of [
        [12, 11],
        [31, 4],
        [63, 4],
        [75, 8],
      ]) {
        c.lineWidth = thick
        c.beginPath()
        if (circle) c.ellipse(512, 384, 512 - pad, 384 - pad * 0.75, 0, 0, tau)
        else c.roundRect(pad, pad, width - 2 * pad, height - 2 * pad, 13)
        c.stroke()
      }
      c.fillStyle = edge
      if (!circle)
        for (const [x, z] of [
          [1, 0],
          [-1, 768],
        ]) {
          for (let i = 0; i < 25; i++) {
            c.save()
            c.translate(71 + 36 * i, z + 47 * x)
            c.rotate(PI / 4)
            c.fillRect(-6, -6, 12, 12)
            c.restore()
          }
        }
      c.globalAlpha = 0.45
      for (let i = 0; i < 24; i++) {
        c.save()
        c.translate(512, 384)
        c.scale(1, 0.75)
        c.rotate((i * tau) / 24)
        c.beginPath()
        c.moveTo(0, 235)
        c.lineTo(-19, 302)
        c.lineTo(0, 363)
        c.lineTo(19, 302)
        c.fill()
        c.restore()
      }
      c.globalAlpha = 0.105
      for (let i = 0; i < 6200; i++) {
        c.fillStyle = i % 2 ? '#2a201b' : '#fff7de'
        c.fillRect(r() * width, r() * height, 2 + 6 * r(), 2)
      }
    }),
    alphaTest: 0.38,
  })
  const rug = surface(g, mat, x, 0.023, z, w, d)
  rug.rotation.order = 'YXZ'
  rug.rotation.y = angle
  rug.castShadow = false
}
function daylight(stage, x, w, tone, r) {
  const g = stage.props
  box(g, tone, x, 0.374, -5.65, w, 0.75, 0.28)
  box(g, tone, x, 4.037, -5.65, w, 0.49, 0.28)
  const skyline = new T.Plane()
  const trimPoint = new T.Vector3(x, 4.19, -5.65)
  stage.frameWindow = (pitch, yaw) => {
    const normal = skyline.normal.set(0, -1, Math.tan(pitch) / Math.cos(yaw)).normalize()
    skyline.setFromNormalAndCoplanarPoint(normal, trimPoint)
  }
  const sky = new T.MeshBasicMaterial({ color: '#b8ebeb', clippingPlanes: [skyline] })
  const pane = form(stage.scene, 'plane', sky, x, 1.95, -8.15, w + 3, 6.33, 1)
  pane.castShadow = false
  const light = new T.Color()
  const shaft = texture(256, 400, (c, cw, ch) => {
    const grad = c.createLinearGradient(0, 0, 0, ch)
    grad.addColorStop(0, '#fffde44d')
    grad.addColorStop(0.6, '#fff4b430')
    grad.addColorStop(1, '#ffe2b000')
    c.fillStyle = grad
    c.fillRect(0, 0, cw, ch)
    for (let i = 0; i < 30; i++) {
      c.fillStyle = '#fffbe00d'
      c.fillRect(r() * cw, 0, 3 + r() * 12, ch)
    }
  })
  const sh = new T.MeshBasicMaterial({
    map: shaft,
    transparent: true,
    side: T.DoubleSide,
    depthWrite: false,
    blending: T.AdditiveBlending,
  })
  const geo = new T.PlaneGeometry(w * 0.85, 6)
  const pos = geo.getAttribute('position')
  for (let i = 0; i < 4; i++) if (pos.getY(i) < 0) pos.setX(i, pos.getX(i) + 2.65)
  const sun = form(stage.scene, geo, sh, x - 0.17, 2.037, -3.32, 1, 1, 1, -0.796)
  sun.renderOrder = 3
  stage.updates.push((t, mode) => {
    sky.color.lerp(light.set(mode === 'rain' ? '#a6bccd' : mode === 'eve' ? '#ffc397' : '#adede6'), 0.1)
    sh.opacity = mode === 'rain' ? 0.03 : 0.58 + 0.09 * Math.sin(0.57 * t)
  })
  const grove = new T.Group(),
    trees = new T.Group()
  for (let i = 0; i < 3; i++) tree(grove, r, x + (i - 1) * 2, -7.76, 0.79 + r() * 0.32, false, -0.78 - r() * 1.12)
  batch(grove, trees, false)
  // Clip the exterior grove at the top of the cutaway wall, including during a dolly.
  for (const mesh of trees.children) {
    mesh.material = mesh.material.clone()
    mesh.material.clippingPlanes = [skyline]
  }
  stage.scene.add(trees)
  rain(stage, true, [skyline])
  stage.updates.push(t => {
    trees.rotation.z = 0.007 * Math.sin(t * 0.97)
  })
  for (const dir of [-1, 1]) {
    box(g, walnut, x + dir * w * 0.5, 2.25, -5.5, 0.189, 4.1, 0.235)
    box(g, cream, x, 2.27 + dir * 1.524, -5.465, w + 0.33, 0.14, 0.38)
    box(g, oak, x, 2.27 + dir * 1.47, -5.49, w, 0.09, 0.16)
  }
  box(g, oak, x, 2.92, -5.481, w, 0.091, 0.152)
  for (let i = 1; i < 4; i++) box(g, oak, x - w * 0.5 + i * w * 0.25, 2.25, -5.47, 0.095, 3.02, 0.116)
  soft(g, honey, x, 0.754, -5.37, w + 0.38, 0.1, 0.534)
}

function shell(stage, r) {
  const g = stage.props,
    cafe = stage.name === 'cafe',
    hall = stage.name === 'hall'
  const wcolor = cafe ? '#6c9582' : hall ? '#8cafad' : '#ffedc2'
  const trim = cafe ? '#744432' : hall ? '#784434' : '#b2764b'
  // Cutaway room with a real view of the trees through the window openings.
  stage.sunlight.position.set(-9, 14, -14)
  stage.sunlight.intensity = 2.28
  stage.rim.intensity = 0.952
  stage.day.intensity = 2.4
  const bg = new T.MeshBasicMaterial({
    map: texture(512, 512, (c, w, h) => {
      const grad = c.createRadialGradient(256, 256, 48, 256, 256, 328)
      grad.addColorStop(0, '#518087')
      grad.addColorStop(0.59, '#345965')
      grad.addColorStop(1, '#183343')
      c.fillStyle = grad
      c.fillRect(0, 0, w, h)
    }),
  })
  surface(stage.scene, bg, 0, -1.14, -1, 46, 40)
  box(g, '#513333', 0, -0.34, 0, W + 0.61, 0.52, D + 0.66)
  soft(g, '#ad7250', 0, -0.093, 0, W + 0.62, 0.175, D + 0.64)
  const floor = surface(stage.scene, new T.MeshLambertMaterial({ map: boards(r, cafe, hall) }), 0, 0.005, 0, W, D)
  floor.castShadow = false
  const win = cafe ? [-3.49, 5.75] : hall ? [-2.98, 6.5] : [0, 5.55]
  daylight(stage, win[0], win[1], wcolor, r)
  for (const d of [-1, 1]) {
    const edge = win[0] + (d * win[1]) / 2,
      end = (d * W) / 2
    box(g, wcolor, (end + edge) / 2, 2.12, -5.65, Math.abs(edge - end), 4.24, 0.27)
    for (let x = Math.min(end, edge); x < Math.max(end, edge) - 0.15; x += 0.57) {
      box(g, trim, x + 0.15, 0.623, -5.47, 0.543, 1.28, 0.121)
    }
    const dx = d * (W / 2 + 0.04)
    const q = group(g, dx, 0, 0, -half * d)
    box(q, wcolor, 0, 2.08, -0.105, D + 0.21, 4.21, 0.27)
    box(q, trim, 0, 0.638, 0.011, D + 0.19, 1.32, 0.18)
    for (let j = 0; j < 20; j++) box(q, honey, j * 0.56 - 5.36, 0.656, 0.11, 0.034, 1.25, 0.04)
    box(q, trim, 0, 1.353, 0.074, D + 0.22, 0.13, 0.25)
    box(q, honey, 0, 3.86, 0.025, D + 0.19, 0.122, 0.16)
    soft(q, walnut, 0, 4.24, 0, D + 0.57, 0.2, 0.46)
    for (const side of [-1, 1]) soft(q, trim, side * D * 0.5, 2.096, 0.03, 0.37, 4.268, 0.39)
    soft(q, cream, d * D * 0.5, 2.096, 0.03, 0.155, 4.256, 0.42)
    box(g, trim, (end + edge) / 2, 1.271, -5.392, Math.abs(edge - end), 0.114, 0.236)
    box(g, walnut, d * 4.94, 0.164, 5.702, 6.52, 0.349, 0.296)
    box(g, honey, d * 4.94, 0.337, 5.662, 6.59, 0.076, 0.338)
    soft(g, trim, d * 1.665, 0.297, 5.633, 0.29, 0.6, 0.39)
    planter(g, 7.14 * d, 0.023, 4.66, 1.36, d > 0 ? '#83ad96' : '#e8915b', true)
    curtain(
      g,
      win[0] + d * (win[1] * 0.5 - 0.33),
      -5.16,
      3.913,
      0.85,
      3.15,
      cafe ? '#f6c679' : hall ? '#ac4849' : '#76aaa7',
    )
  }
  box(g, walnut, 0, 4.22, -5.67, W + 0.78, 0.21, 0.53)
  box(g, honey, 0, 4.035, -5.44, W + 0.04, 0.116, 0.138)
  box(g, trim, 0, 0.12, -5.397, W, 0.22, 0.25)
  carpet(g, 0, 4.899, 2.78, 1.063, '#397681', '#ffdfa3')
  // Tiny embroidered arrow, pointing at the walk-out threshold.
  for (const d of [-1, 1]) rod(g, cream, d * 0.247, 0.056, 4.77, 0, 0.056, 5.014, 0.043)
  fireflies(stage, true)
}

const spines = ['#7c4842', '#598174', '#edc375', '#b65f4b', '#324b59', '#e69f54', '#e3d6a0', '#678dab']
function bookshelf(g, r, x, z, yaw = 0, width = 2.74, levels = 4) {
  const b = group(g, x, 0, z, yaw),
    h = 0.715 * levels + 0.32
  shadow(b, 0, 0, width * 1.65, 1.735)
  soft(b, walnut, 0, h / 2, -0.32, width, h, 0.175)
  for (const d of [-1, 1]) soft(b, oak, d * (width / 2 - 0.073), h / 2, 0, 0.16, h, 0.82)
  for (let row = 0; row <= levels; row++) {
    const y = 0.21 + row * 0.715
    soft(b, row === levels ? honey : oak, 0, y, 0, width + (row === levels ? 0.22 : 0.06), 0.137, 0.87)
    if (row === levels) break
    for (let p = -width / 2 + 0.18; p < width / 2 - 0.37; ) {
      if (r() > 0.79 && p < width / 2 - 0.98) {
        soft(b, r() > 0.5 ? '#c28253' : '#dbc8a4', p + 0.357, y + 0.297, 0.09, 0.68, 0.46, 0.56)
        soft(b, walnut, p + 0.357, y + 0.309, 0.39, 0.227, 0.086, 0.017)
        p += 0.74
      } else {
        const w = 0.065 + r() * 0.144,
          h = 0.31 + r() * 0.245
        box(b, pick(r, spines), p + w / 2, y + 0.072 + h / 2, 0.073, w, h, 0.453)
        box(b, cream, p + w / 2, y + 0.072 + h * 0.72, 0.303, w * 0.78, 0.038, 0.01)
        p += w + 0.02
      }
    }
  }
  return b
}
function mug(g, x, y, z, c) {
  cyl(g, cream, x, y + 0.023, z, 0.243, 0.042)
  cyl(g, c, x, y + 0.16, z, 0.159, 0.244)
  cyl(g, '#6e3730', x, y + 0.283, z, 0.131, 0.008)
  band(g, c, x + 0.146, y + 0.18, z, 0.168)
}
function littleBook(g, x, y, z, col, a = 0) {
  const b = group(g, x, y, z, a)
  soft(b, cream, 0, 0.068, 0, 0.573, 0.091, 0.465)
  for (const q of [0, 0.122]) box(b, col, 0, q, 0, 0.61, 0.035, 0.502)
  box(b, col, -0.293, 0.07, 0, 0.034, 0.123, 0.495)
  box(b, '#ffe0a6', 0, 0.141, -0.041, 0.28, 0.01, 0.099)
}
function picture(g, x, y, z, s, yaw = 0) {
  const p = group(g, x, y, z, yaw)
  p.scale.setScalar(s)
  soft(p, walnut, 0, 0, 0, 2.065, 1.547, 0.119)
  box(p, cream, 0, 0, 0.062, 1.96, 1.428, 0.04)
  box(p, '#8ad0d0', 0, 0, 0.084, 1.758, 1.22, 0.019)
  cyl(p, '!#ffdb85', 0.379, 0.232, 0.1, 0.221, 0.021, half)
  box(p, '#3d94a2', 0, -0.322, 0.117, 1.76, 0.574, 0.021)
  for (let i = 0; i < 3; i++) {
    const x = 0.199 + i * 0.186
    box(p, '#e9e0b0', x, -0.158 - i * 0.125, 0.134, 0.34 - i * 0.058, 0.033, 0.018)
  }
  for (let i = 0; i < 2; i++)
    bud(
      p,
      i ? '#719659' : '#4e804e',
      -0.567 + i * 0.385,
      -0.316 - i * 0.13,
      0.132,
      0.612 + i * 0.181,
      0.49 - i * 0.21,
      0.052,
    )
  for (const dx of [-0.704, -0.427]) {
    form(p, 'cone', '#345a4e', dx, -0.023, 0.16, 0.221, 0.484, 0.056)
    box(p, walnut, dx, -0.273, 0.16, 0.041, 0.142, 0.024)
  }
}
function clock(g, x, y, z, s = 1) {
  const b = group(g, x, y, z)
  b.scale.setScalar(s)
  cyl(b, walnut, 0, 0, 0.01, 0.589, 0.154, half)
  cyl(b, cream, 0, 0, 0.099, 0.51, 0.062, half)
  for (let i = 0; i < 12; i++)
    box(
      b,
      oak,
      Math.cos((i * PI) / 6) * 0.438,
      Math.sin((i * PI) / 6) * 0.438,
      0.144,
      0.073,
      0.031,
      0.026,
      0,
      0,
      (i * PI) / 6,
    )
  rod(b, walnut, 0, 0, 0.15, -0.183, 0.127, 0.15, 0.041)
  rod(b, ink, 0, 0, 0.16, 0.215, 0.276, 0.16, 0.028)
  cyl(b, honey, 0, 0, 0.178, 0.06, 0.035, half)
}
function lamp(stage, x, z) {
  const b = group(stage.props, x, 0, z)
  cyl(b, walnut, 0, 0.102, 0, 0.427, 0.169)
  cyl(b, gold, 0, 1.03, 0, 0.06, 2.016)
  form(b, 'cone', '#ffd787', 0, 2.094, 0, 1.171, 0.712, 1.171)
  cyl(b, '!#ffe184', 0, 1.745, 0, 0.574, 0.055)
  ball(b, '!#fff9bc', 0, 1.73, 0, 0.298)
  glow(stage.scene, '#ffb851', x, 1.687, z, 1.79, 0.57)
}
function sofa(g, x, z, yaw, w, tone, accents) {
  const b = group(g, x, 0, z, yaw)
  shadow(b, 0, 0, w * 1.49, 3.78, 0.046)
  for (const side of [-1, 1]) {
    for (const ends of [-1, 1]) cyl(b, walnut, side * (w * 0.5 - 0.31), 0.16, ends * 0.63, 0.104, 0.32)
    soft(b, tone, side * (w * 0.5 - 0.235), 0.748, 0, 0.491, 0.951, 1.906)
  }
  soft(b, '#a76b44', 0, 0.311, 0, w - 0.14, 0.254, 1.89)
  soft(b, tone, 0, 0.543, 0.01, w - 0.217, 0.461, 1.858)
  soft(b, tone, 0, 1.072, -0.725, w, 1.44, 0.554, -0.115)
  const n = w > 3 ? 3 : 1,
    len = (w - 1.043) / n
  for (let i = 0; i < n; i++) {
    const p = (i - (n - 1) * 0.5) * len
    soft(b, tone, p, 0.814, 0.217, len - 0.017, 0.31, 1.384)
    soft(b, tone, p, 1.328, -0.447, len - 0.017, 0.982, 0.387, -0.16)
    for (const d of [-1, 1]) ball(b, '#e1b68d', p + 0.287 * d, 1.437, -0.224, 0.058)
  }
  for (const [i, c] of accents.entries()) {
    const side = i ? -1 : 1,
      pos = side * (w / 2 - 0.908)
    const p = group(b, pos, 1.261, 0.038, -side * 0.311)
    p.rotation.z = -side * 0.214
    p.rotation.x = -0.247
    soft(p, c, 0, 0, 0, 0.749, 0.707, 0.379)
    soft(p, '#fff2c6', 0, 0, 0.193, 0.248, 0.248, 0.018, 0, 0, PI / 4)
    soft(p, c, 0, 0, 0.208, 0.142, 0.142, 0.015, 0, 0, PI / 4)
  }
}
function table(g, x, z, w, d, h, top = honey) {
  const t = group(g, x, 0, z)
  shadow(t, 0, 0, w * 1.58, d * 1.78, 0.04)
  for (const a of [-1, 1])
    for (const b of [-1, 1]) {
      const u = a * (w / 2 - 0.185),
        v = b * (d / 2 - 0.189)
      rod(t, oak, u, 0.027, v, u * 0.87, h - 0.136, v * 0.82, 0.083)
    }
  soft(t, oak, 0, h - 0.171, 0, w - 0.24, 0.205, d - 0.24)
  soft(t, top, 0, h - 0.075, 0, w, 0.15, d)
  return t
}
function livingRoom(stage, r) {
  const g = stage.props
  carpet(g, -0.38, -0.325, 7.012, 5.687, '#548c91', '#ffe8ad')
  sofa(g, 0, -3.33, 0, 4.89, '#ffe9be', ['#cc6254', '#3e827f'])
  sofa(g, -4.476, -0.52, half + 0.274, 2.47, '#dfa464', ['#ffedc0'])
  const coffee = table(g, -0.332, -0.692, 3.17, 1.572, 0.845)
  littleBook(coffee, -0.737, 0.852, 0.011, '#2e6676', -0.29)
  littleBook(coffee, -0.774, 0.991, 0.133, '#cd5248', 0.097)
  mug(coffee, 0.847, 0.848, -0.218, '#629d94')
  steam(stage, 0.515, 1.13, -0.91)
  cyl(coffee, cream, 0.22, 0.875, 0.264, 0.33, 0.041)
  for (let i = 0; i < 3; i++)
    bud(
      coffee,
      i === 1 ? '#ffcf47' : '#f58e32',
      0.092 + 0.138 * i,
      1.016,
      0.268 + (i % 2 ? 0.11 : -0.052),
      0.298,
      0.263,
      0.298,
    )
  const book = bookshelf(g, r, -5.56, -4.825, 0, 3.21)
  planter(book, 1.05, 3.144, 0, 0.665, '#6ab6b8', true)
  lamp(stage, -3.004, -3.478)
  planter(g, 3.338, 0, -3.566, 1.618, '#b36642')
  picture(g, 5.783, 2.832, -5.41, 1.223)
  picture(g, -7.99, 2.614, -1.72, 0.975, half)
  clock(g, 3.519, 2.919, -5.388, 0.842)
  for (const d of [-1, 1]) planter(g, d * 1.613, 0.806, -5.211, 0.592, d > 0 ? '#e7ae57' : '#97c5b2', d > 0)
  const drawers = table(g, 5.984, -4.32, 3.194, 1.263, 1.27)
  for (const d of [-1, 1]) {
    soft(drawers, oak, d * 0.743, 0.69, 0, 1.46, 0.964, 1.164)
    soft(drawers, '#d79657', d * 0.748, 0.647, 0.581, 1.317, 0.76, 0.055)
    ball(drawers, walnut, d * 0.327, 0.751, 0.638, 0.149)
  }
  planter(drawers, -1.012, 1.28, 0, 0.834, '#729b8d', true)
  littleBook(drawers, 0.912, 1.277, 0, '#396575', -0.15)
  // A compact brass radio with an analogue dial and a row of vents.
  soft(drawers, '#9b5033', 0.079, 1.648, -0.035, 1.078, 0.736, 0.602)
  soft(drawers, '#fff2bc', 0.079, 1.648, 0.257, 0.962, 0.631, 0.073)
  for (let i = 0; i < 5; i++) box(drawers, oak, -0.305 + i * 0.081, 1.648, 0.299, 0.04, 0.458, 0.02)
  for (const d of [-1, 1]) cyl(drawers, '#45656a', 0.33, 1.651 + d * 0.142, 0.306, 0.101, 0.069, half)
  rod(drawers, ink, 0.38, 1.988, -0.129, 0.573, 2.437, -0.112, 0.021)
  const basket = group(g, 6.21, 0, 0.766)
  shadow(basket, 0, 0, 2.77, 2.643)
  form(basket, 'pot', '#bf7947', 0, 0.461, 0, 1.53, 0.919, 1.53)
  for (let i = 1; i <= 5; i++) band(basket, honey, 0, 0.161 * i, 0, 1.175 + i * 0.093, half)
  for (let i = 0; i < 5; i++) {
    const x = Math.cos(i * 2.4) * 0.379,
      z = Math.sin(i * 2.4) * 0.379
    ball(basket, pick(r, spines), x, 1.035 + z * 0.4, z, 0.594)
  }
}

function chair(g, x, z, yaw, c = '#ab4943') {
  const b = group(g, x, 0, z, yaw)
  shadow(b, 0, 0, 1.792, 1.622, 0.042)
  for (const i of [-1, 1])
    for (const k of [-1, 1]) {
      rod(b, walnut, i * 0.374, 0.033, k * 0.377, i * 0.302, 0.623, k * 0.295, 0.065)
      if (k === -1) rod(b, walnut, i * 0.32, 0.598, -0.315, i * 0.346, 1.407, -0.433, 0.055)
    }
  soft(b, walnut, 0, 0.57, 0, 0.962, 0.166, 0.928)
  soft(b, c, 0, 0.687, 0, 0.92, 0.157, 0.87)
  soft(b, c, 0, 1.276, -0.431, 0.95, 0.419, 0.16, -0.16)
  box(b, gold, 0, 1.458, -0.431, 0.936, 0.054, 0.171, -0.16)
}
function pastry(g, x, y, z, variant = 0) {
  const b = group(g, x, y, z)
  cyl(b, cream, 0, 0.031, 0, 0.362, 0.049)
  if (variant === 2) {
    for (const d of [-1, 1]) {
      cyl(b, d === 1 ? '#cf7149' : '#f3a648', 0, 0.207 + d * 0.061, 0, 0.294, 0.132)
      cyl(b, cream, 0, 0.272 + d * 0.056, 0, 0.294, 0.044)
    }
    for (const x of [-0.118, 0.126]) bud(b, '#d84937', x, 0.406, 0.016, 0.209, 0.201, 0.201)
    return
  }
  for (let i = -2; i <= 2; i++) {
    bud(
      b,
      i % 2 ? '#ea9043' : '#efa64f',
      i * 0.116,
      0.16,
      0.04 * i * i - 0.042,
      0.206,
      0.249 - i * i * 0.023,
      0.383 - 0.039 * i * i,
      0,
      -i * 0.279,
    )
  }
}
function drink(g, x, y, z, c) {
  cyl(g, '#e3c28c', x, y + 0.018, z, 0.247, 0.026)
  form(g, 'pot', c, x, y + 0.244, z, 0.39, 0.431, 0.39)
  cyl(g, '#ffcf68', x, y + 0.459, z, 0.197, 0.035)
  rod(g, '#3a706f', x, y + 0.424, z, x + 0.089, y + 0.74, z + 0.05, 0.023)
  cyl(g, '#ffec8f', x - 0.137, y + 0.469, z, 0.127, 0.033, half, 0, -0.345)
}
function pendant(stage, x, z, off) {
  const b = group(stage.props, x, 0, z)
  cyl(b, walnut, 0, 4.17, 0, 0.177, 0.158)
  cyl(b, '#424338', 0, 3.65 + off * 0.5, 0, 0.031, 1.087 - off)
  form(b, 'cone', '#1f5c59', 0, 3.053 + off, 0, 1.027, 0.419, 1.027)
  cyl(b, gold, 0, 2.867 + off, 0, 0.54, 0.066)
  cyl(b, '!#ffdb84', 0, 2.832 + off, 0, 0.508, 0.026)
  ball(b, '!#fff7b9', 0, 2.79 + off, 0, 0.373, 0.463, 0.373)
  glow(stage.scene, '#ffe285', x, 2.693 + off, z + 0.08, 1.885, 0.632)
}
function cafe(stage, r) {
  const g = stage.props,
    mint = '#407568',
    brick = '#b94e3e'
  for (const [x, z] of tables) {
    const t = table(g, x, z, 2.38, 1.72, 1.083)
    for (let i = -2; i <= 2; i++) box(t, i % 2 === 0 ? cream : brick, 0.147 * i, 1.097, 0, 0.147, 0.026, 1.683)
    box(t, brick, 0, 0.933, 0.854, 0.729, 0.311, 0.021)
    planter(t, 0, 1.121, -0.186, 0.594, mint, true)
    for (const d of [-1, 1]) {
      const p = x + d * 1.656
      chair(g, p, z, -d * half, brick)
    }
    if (z > 0) {
      mug(t, -0.768, 1.096, -0.072, cream)
      pastry(t, 0.711, 1.099, 0.171, 2)
      steam(stage, x - 0.768, 1.377, z - 0.072)
    } else {
      drink(t, 0.723, 1.101, 0, '#ffd467')
      pastry(t, -0.681, 1.104, 0.128)
    }
  }
  // Copper rail, shelves of cups, coffee grinder, and the handwritten menu.
  const service = group(g, 3.919, 0, -4.724)
  soft(service, oak, 0, 0.679, 0, 7.551, 1.358, 1.161)
  soft(service, honey, 0, 1.382, 0, 7.685, 0.111, 1.211)
  const menu = new T.MeshBasicMaterial({
    map: texture(640, 343, (c, w, h) => {
      c.fillStyle = '#244f49'
      c.fillRect(0, 0, w, h)
      c.strokeStyle = '#f6d694'
      c.lineWidth = 3
      c.strokeRect(13, 13, w - 26, h - 26)
      c.textAlign = 'center'
      c.fillStyle = '#ffdb8b'
      c.font = 'bold 45px Microsoft YaHei UI'
      c.fillText('今 日 推 荐', 320, 78)
      c.strokeStyle = '#fff8d5'
      c.setLineDash([6, 10])
      c.beginPath()
      c.moveTo(55, 107)
      c.lineTo(585, 107)
      c.stroke()
      c.font = '34px Microsoft YaHei UI'
      c.fillStyle = '#fff5d9'
      for (const [i, t] of ['香柠苏打', '海盐可颂', '草莓蛋糕'].entries()) {
        c.textAlign = 'left'
        c.fillText(t, 86, 169 + i * 62)
        c.textAlign = 'right'
        c.fillText(['12', '16', '24'][i], 554, 169 + i * 62)
      }
    }),
  })
  soft(g, oak, 3.683, 2.803, -5.367, 3.879, 2.143, 0.163)
  form(g, 'plane', menu, 3.683, 2.803, -5.279, 3.706, 1.953, 1)
  for (const x of [0.61, 6.782]) {
    for (const y of [2.249, 3.115]) {
      soft(g, honey, x, y, -5.171, 1.867, 0.116, 0.486)
      for (let i = -1; i <= 1; i++) {
        const p = x + 0.555 * i
        if (y < 3) {
          cyl(g, pick(r, [brick, cream, mint]), p, y + 0.294, -5.135, 0.173, 0.458)
          cyl(g, walnut, p, y + 0.527, -5.135, 0.193, 0.061)
          cyl(g, cream, p, y + 0.294, -5.135, 0.179, 0.123)
        } else mug(g, p, y + 0.075, -5.109, cream)
      }
    }
  }
  const machine = group(g, 6.24, 1.436, -4.621)
  soft(machine, '#b34532', 0, 0.533, 0, 1.411, 1.066, 0.748)
  soft(machine, ink, 0, 0.394, 0.254, 1.161, 0.624, 0.412)
  soft(machine, '#f6dcab', 0, 0.832, 0.291, 1.282, 0.293, 0.411)
  for (const d of [-1, 1]) {
    cyl(machine, gold, d * 0.394, 0.836, 0.507, 0.097, 0.115, half)
    mug(machine, d * 0.267, 0.104, 0.504, cream)
  }
  planter(g, 0.53, 1.453, -4.657, 0.872, '#e2a466', true)
  const b = group(g, 3.969, 0, -1.585)
  shadow(b, 0, 0, 10.19, 3.12)
  soft(b, walnut, 0, 0.719, 0, 6.938, 1.438, 1.395)
  for (let i = -7; i <= 7; i++) soft(b, i % 2 ? '#a96037' : '#a75b36', 0.449 * i, 0.799, 0.702, 0.425, 1.225, 0.053)
  for (const h of [0.187, 1.319]) box(b, walnut, 0, h, 0.706, 6.927, 0.122, 0.134)
  soft(b, honey, 0, 1.463, 0, 7.187, 0.165, 1.649)
  rod(b, gold, -3.432, 0.357, 0.961, 3.432, 0.357, 0.961, 0.047)
  for (const d of [-1, 1]) rod(b, gold, d * 3.409, 0.356, 0.952, d * 3.409, 0.181, 0.688, 0.051)
  for (let i = 0; i < 3; i++) {
    const x = 3.478 + i * 1.563
    cyl(g, walnut, x, 0.122, 0.06, 0.411, 0.144)
    cyl(g, walnut, x, 0.517, 0.06, 0.078, 0.81)
    band(g, gold, x, 0.437, 0.06, 0.602, half)
    cyl(g, walnut, x, 0.961, 0.06, 0.457, 0.163)
    cyl(g, brick, x, 1.055, 0.06, 0.423, 0.112)
  }
  for (const d of [-1, 0, 1]) pendant(stage, 3.952 + 2.374 * d, -1.863, d === 0 ? 0.153 : 0)
  drink(b, -2.629, 1.542, 0.374, '#eda54a')
  drink(b, -1.955, 1.542, 0.267, '#eca197')
  mug(b, -0.845, 1.542, -0.087, cream)
  steam(stage, 3.124, 1.83, -1.672)
  planter(b, 3.113, 1.544, 0.107, 0.752, mint)
  const casebox = group(b, 1.396, 1.548, 0)
  for (const y of [0.024, 0.544, 1.065]) soft(casebox, y > 0.7 ? walnut : oak, 0, y, 0, 2.315, 0.081, 1.151)
  for (const x of [-1.081, 1.081]) for (const z of [-0.494, 0.494]) cyl(casebox, gold, x, 0.53, z, 0.037, 0.991)
  for (let i = -1; i <= 1; i++) {
    pastry(casebox, i * 0.679, 0.069, 0)
    pastry(casebox, i * 0.679, 0.589, 0, 2)
  }
  const glass = new T.MeshBasicMaterial({ color: '#cafffc', transparent: true, opacity: 0.18, depthWrite: false })
  box(casebox, glass, 0, 0.551, 0.518, 2.175, 0.995, 0.042)
  picture(g, -7.996, 2.601, 0.947, 1.097, half)
  clock(g, -7.194, 2.892, -5.378, 0.981)
  planter(g, -7.138, 0, -0.514, 1.311, '#b97142')
}

function grand(g, x, z) {
  const p = group(g, x, 0, z, -0.091)
  const lacquer = '#262b3b',
    rim = '#4a3740'
  shadow(p, 0, 0, 6.67, 5.754, 0.039)
  for (const [u, v] of [
    [-1.573, 1.315],
    [1.573, 1.315],
    [-0.891, -1.323],
  ]) {
    form(p, 'pot', lacquer, u, 0.573, v, 0.243, 1.066, 0.243)
    cyl(p, gold, u, 0.085, v, 0.145, 0.123)
    cyl(p, rim, u, 1.061, v, 0.188, 0.224)
  }
  const outline = new T.Shape()
  outline.moveTo(-1.845, 1.284)
  outline.lineTo(-1.845, -1.132)
  outline.bezierCurveTo(-1.845, -2.524, -0.192, -2.566, 0.247, -1.419)
  outline.bezierCurveTo(0.657, -0.514, 1.754, -0.968, 1.845, -0.054)
  outline.lineTo(1.845, 1.284)
  outline.closePath()
  const body = new T.ExtrudeGeometry(outline, {
    depth: 0.41,
    bevelSegments: 2,
    bevelSize: 0.039,
    bevelThickness: 0.026,
    curveSegments: 22,
  })
  form(p, body, lacquer, 0, 1.155, 0, 1, 1, 1, half)
  form(p, body, gold, 0, 1.443, 0, 0.942, 0.217, 0.954, half)
  for (let i = 0; i < 30; i++) {
    const x = -1.58 + i * 0.097,
      end = 1.174
    const start = -0.125 - 1.866 * Math.exp(-Math.pow((x + 0.932) / 0.851, 2))
    rod(p, '#af7146', x, 1.451, start, x, 1.451, end, 0.01)
  }
  for (let i = 0; i < 4; i++) {
    const x = -1.552 + i * 0.961
    rod(p, walnut, x, 1.479, x < 0 ? -1.397 : -0.103, x + 0.141, 1.479, 1.281, 0.035)
  }
  // A thin, bevelled lid hinges along the long left side of the case.
  const hinge = group(p, -1.859, 1.541, 0.013)
  hinge.rotation.z = 0.47
  form(hinge, body, rim, 1.859, 0, 0, 1, 0.151, 1, half)
  form(hinge, body, lacquer, 1.859, 0.034, 0, 0.986, 0.062, 0.993, half)
  rod(p, gold, 1.43, 1.483, 0.577, 1.146, 3.039, 0.622, 0.041)
  box(p, lacquer, 0, 1.051, 1.508, 3.734, 0.181, 0.755)
  box(p, lacquer, 0, 1.312, 1.275, 3.74, 0.456, 0.159)
  for (const d of [-1, 1]) soft(p, lacquer, 1.789 * d, 1.204, 1.499, 0.186, 0.263, 0.76)
  for (let i = 0; i < 32; i++) {
    const x = (i - 15.5) * 0.105
    box(p, cream, x, 1.187, 1.576, 0.101, 0.092, 0.562)
    if (i !== 31 && ![2, 6].includes(i % 7)) box(p, ink, x + 0.05, 1.253, 1.461, 0.061, 0.098, 0.315)
  }
  for (const d of [-1, 0, 1]) {
    rod(p, walnut, d * 0.148, 1.184, 1.08, d * 0.148, 0.23, 1.08, 0.047)
    soft(p, gold, d * 0.148, 0.195, 1.171, 0.138, 0.082, 0.326)
  }
  const seat = table(p, 0, 2.546, 1.804, 0.809, 0.594, lacquer)
  soft(seat, '#793f39', 0, 0.624, 0, 1.859, 0.181, 0.884)
  for (const d of [-1, 0, 1]) cyl(seat, gold, d * 0.58, 0.718, 0, 0.029, 0.011)
}
function stand(g, x, z, yaw) {
  const b = group(g, x, 0, z, yaw)
  for (let i = 0; i < 3; i++)
    rod(b, ink, 0, 0.44, 0, 0.401 * Math.sin(2.094 * i), 0.032, 0.401 * Math.cos(2.094 * i), 0.025)
  cyl(b, ink, 0, 0.907, 0, 0.037, 1.476)
  cyl(b, gold, 0, 1.174, 0, 0.061, 0.119)
  const board = group(b, 0, 1.627, 0)
  board.rotation.x = -0.583
  soft(board, ink, 0, 0, 0, 1.19, 0.811, 0.059)
  for (const d of [-1, 1]) {
    const page = group(board, d * 0.254, 0.013, 0.078, -d * 0.135)
    box(page, cream, 0, 0, 0, 0.498, 0.662, 0.012)
    box(page, '#c69973', 0, 0.202, 0.012, 0.271, 0.021, 0.017)
    box(page, '#e2b78a', 0, 0.105, 0.012, 0.371, 0.018, 0.017)
    box(page, '#e2b78a', 0, 0.045, 0.012, 0.351, 0.018, 0.017)
  }
  box(board, ink, 0, -0.398, 0.049, 1.176, 0.042, 0.151)
}
function cello(g, x, z, angle = 0) {
  const b = group(g, x, 0, z, angle)
  shadow(b, 0, 0, 2, 1.522, 0.031)
  const f = group(b, 0, 0.091, 0)
  f.rotation.x = -0.143
  rod(f, ink, 0, 0.02, 0, 0, 0.383, 0, 0.048)
  const colors = ['#783627', '#a84c2d', '#da7f35']
  for (const [i, c] of colors.entries()) {
    const size = 1 - i * 0.061
    for (const [h, w, q] of [
      [0.776, 1.126, 1.189],
      [1.318, 0.772, 0.899],
      [1.694, 0.957, 0.99],
    ]) {
      ball(f, c, 0, h, 0.096 * i, w * size, q * size, 0.428 - 0.081 * i)
    }
  }
  for (const d of [-1, 1]) {
    rod(f, walnut, d * 0.211, 1.211, 0.32, d * 0.281, 1.556, 0.32, 0.019)
    for (let i = 0; i < 2; i++) ball(f, walnut, d * (0.211 + i * 0.07), 1.211 + i * 0.345, 0.322, 0.071)
    for (let i = 0; i < 2; i++) ball(f, walnut, d * 0.135, 2.919 + i * 0.143, 0.101, 0.205, 0.086, 0.075)
  }
  soft(f, walnut, 0, 2.369, 0.096, 0.151, 1.551, 0.158)
  soft(f, ink, 0, 2.209, 0.255, 0.196, 1.387, 0.084)
  soft(f, ink, 0, 0.668, 0.337, 0.219, 0.431, 0.095)
  soft(f, cream, 0, 1.092, 0.341, 0.298, 0.071, 0.148)
  for (let i = 0; i < 4; i++) rod(f, '#f8d68d', (i - 1.5) * 0.048, 0.78, 0.381, (i - 1.5) * 0.038, 2.933, 0.307, 0.007)
  ball(f, oak, 0, 3.224, 0.136, 0.212, 0.298, 0.28)
  rod(b, oak, 0.672, 0.141, 0.316, 0.962, 2.623, -0.219, 0.039)
  rod(b, cream, 0.728, 0.141, 0.316, 1.025, 2.623, -0.219, 0.018)
}
function hall(stage, r) {
  const g = stage.props
  carpet(g, -3.751, -1.35, 6.72, 6.01, '#9c403d', '#efb562', true)
  grand(g, -3.768, -2.091)
  const board = group(g, 3.443, 2.574, -5.372)
  soft(board, walnut, 0, 0, 0, 5.12, 2.312, 0.21)
  box(board, '#2e625b', 0, 0, 0.108, 4.913, 2.112, 0.057)
  box(board, honey, 0, -1.06, 0.18, 5.155, 0.089, 0.277)
  label(board, '合 奏 排 练', -0.939, 0.49, 0.156, 2.248, 0.623, '#ffedbb', '#2d6053', 86)
  for (let i = 0; i < 3; i++) {
    box(board, cream, -1.06, -0.157 - i * 0.231, 0.147, 1.832 - i * 0.284, 0.026, 0.027)
    const note = group(board, 0.521 + 0.611 * i, 0.339 - 0.327 * (i % 2), 0.158)
    note.rotation.z = (r() - 0.5) * 0.35
    box(note, i === 1 ? '#edb782' : cream, 0, 0, 0, 0.541, 0.843, 0.021)
    for (let k = 0; k < 4; k++) box(note, oak, 0, 0.21 - k * 0.122, 0.015, 0.363 - 0.02 * k, 0.027, 0.021)
    ball(note, ink, 0, 0.391, 0.026, 0.062)
  }
  const shelf = bookshelf(g, r, 6.923, -4.871, 0, 1.932, 4)
  planter(shelf, -0.395, 3.144, 0, 0.744, '#d18a55')
  clock(g, -7.195, 2.691, -5.367, 0.934)
  for (const [x, z, a] of seats) {
    chair(g, x, z, a, '#69383b')
    const px = x + Math.sin(a) * 0.963,
      pz = z + Math.cos(a) * 0.963
    stand(g, px, pz, a + PI)
  }
  cello(g, 6.635, -1.817, -0.353)
  cello(g, 6.633, 1.431, -0.431)
  const caseG = group(g, -4.157, 0, 3.422, -0.12)
  shadow(caseG, 0, 0, 4.71, 1.941)
  for (let i = 0; i < 3; i++) {
    soft(
      caseG,
      i === 1 ? gold : '#493834',
      0,
      0.184 + i * 0.136,
      0,
      3.31 - i * 0.057,
      i === 1 ? 0.07 : 0.253,
      1.074 - i * 0.032,
    )
  }
  for (const d of [-1, 1]) box(caseG, gold, d * 1.107, 0.302, 0.528, 0.162, 0.159, 0.067)
  soft(caseG, walnut, 0, 0.29, 0.578, 0.664, 0.093, 0.14)
  littleBook(caseG, -0.819, 0.587, 0, '#a44e43', 0.284)
}
export function buildRoom(name) {
  const stage = newStage(name)
  const r = seeded(216)
  shell(stage, r)
  const arrange = { home: livingRoom, cafe, hall }
  arrange[name](stage, r)
  stage.finish()
  return stage
}
