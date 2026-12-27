import * as T from 'three'
import { group, form, soft, bud, ball, cyl, rod, shadow, pick, glow, texture, tau, half, seeded, PI } from './craft.js'

const greens = ['#618f51', '#91b859', '#689e54', '#aacd60', '#6da657']
const petals = ['#fdedc5', '#f99073', '#ffcc45', '#fffdee', '#ec998f']
export function flower(g, x, y, z, col, size = 0.2) {
  const angle = Math.sin(32 * x + z)
  for (let i = 0; i < 5; i++) {
    const a = (i * tau) / 5 + angle
    bud(
      g,
      col,
      x + size * 0.46 * Math.cos(a),
      y + size * 0.11 * Math.sin(a),
      z + size * 0.46 * Math.sin(a),
      size * 0.75,
      size * 0.44,
      size * 0.77,
    )
  }
  bud(g, '#f5b335', x, y + size * 0.23, z, size * 0.66, size * 0.45, size * 0.66)
}
export function planter(parent, x, y, z, s = 1, c = '#e38c5f', bloom = false) {
  const g = group(parent, x, y, z)
  g.scale.setScalar(s)
  shadow(g, 0, 0, 1.1, 0.96, 0.017)
  form(g, 'pot', c, 0, 0.28, 0, 0.64, 0.52, 0.64)
  cyl(g, c, 0, 0.51, 0, 0.36, 0.1)
  cyl(g, '#784830', 0, 0.57, 0, 0.3, 0.025)
  for (let i = 0; i < 12; i++) {
    const a = i * 2.4,
      t = (i % 5) / 5
    const node = group(g, 0, 0, 0, a)
    bud(node, greens[i % 5], 0, 0.74 + 0.16 * t, 0.24 - t * 0.15, 0.215, 0.13, 0.63 + 0.29 * t, 0.25 + t * 1.5)
    if (bloom && i % 2 === 0) flower(node, 0.09, 0.92 + 0.24 * t, 0.26, petals[i % 5], 0.155)
  }
  return g
}

export function shrub(g, r, x, z, s, flowering = false, y = 0) {
  shadow(g, x, z, s * 2.4, s * 1.82, y + 0.024)
  const h = group(g, x, y, z)
  h.scale.setScalar(s)
  for (let i = 0; i < 8; i++) {
    const a = i * 2.4,
      f = i / 8
    bud(
      h,
      i < 3 ? '#44814a' : pick(r, greens),
      Math.cos(a) * 0.52 * (1 - f * 0.43),
      0.24 + f * 0.38,
      Math.sin(a) * 0.39,
      0.88,
      0.69 + r() * 0.22,
      0.81,
    )
    if (flowering && i >= 4) flower(h, Math.cos(a) * 0.51, 0.62 + f * 0.31, Math.sin(a) * 0.41, pick(r, petals), 0.16)
  }
}
export function tree(parent, r, x, z, size = 1, fruit = false, y = 0) {
  const g = group(parent, x, y, z)
  g.scale.setScalar(size)
  shadow(g, 0, 0.08, 4.8, 3.85)
  shadow(g, 0, 0.08, 1.9, 1.5, 0.022)
  form(g, 'cone', '#92603c', 0, 0.88, 0, 0.75, 1.76, 0.75)
  for (let i = 0; i < 5; i++) {
    const a = (i * tau) / 5 + 0.21
    const q = group(g, 0, 0, 0, a)
    rod(q, '#996542', 0, 0.3, 0, 0, 0.015, 0.57, 0.12)
    rod(q, '#a96b40', 0, 0.72, 0, 0, 1.77, 0.92, 0.12)
  }
  const palette = pick(r, [
    ['#417f46', '#609f4b', '#87bb55', '#a5cb5a'],
    ['#3b805b', '#529960', '#6dad56', '#a0c765'],
    ['#467e49', '#639f48', '#7eae46', '#afcd53'],
  ])
  for (let tier = 0; tier < 3; tier++) {
    const n = [7, 6, 3][tier]
    const radius = [0.87, 0.68, 0.33][tier]
    for (let i = 0; i < n; i++) {
      const a = (i * tau) / n + tier * 0.64,
        d = 1.55 + r() * 0.37
      const xx = Math.sin(a) * radius,
        zz = Math.cos(a) * radius,
        yy = 1.96 + tier * 0.58 + r() * 0.24
      bud(g, palette[tier + (i % 2)], xx, yy, zz, d, 1.35 + r() * 0.36, d, 0.02, a)
    }
  }
  for (let i = 0; i < 33; i++) {
    const a = tau * r(),
      tier = r(),
      radius = 1.6 - 0.83 * tier * tier
    const node = group(g, Math.sin(a) * radius, 2.45 + 1.23 * tier, Math.cos(a) * radius, a + r() * 0.7)
    bud(node, palette[(i % 2) + 2], 0, 0, 0, 0.2, 0.098, 0.36, 0.37, 0.2, 0.4)
  }
  if (fruit)
    for (const [x, y, z] of [
      [-0.52, 2.45, 1.62],
      [0.61, 2.11, 1.58],
      [1.04, 2.64, 1.21],
      [-1.15, 2.32, 1.12],
      [0.16, 3.21, 1.3],
      [-1.35, 2, -0.76],
      [1.55, 2.3, -0.15],
      [-1, 3, 0.79],
    ]) {
      ball(g, '#ffb420', x, y, z, 0.385, 0.43, 0.36)
      bud(g, '#ffe384', x - 0.07, y + 0.095, z + 0.122, 0.114, 0.11, 0.08)
      bud(g, '#3b7940', x + 0.1, y + 0.22, z, 0.34, 0.09, 0.16, 0, 0.2, 0.31)
    }
}
export function fence(g, x1, x2, z, shade = '#fff2cc') {
  const n = Math.ceil((x2 - x1) / 0.56)
  shadow(g, (x1 + x2) / 2, z, x2 - x1 + 0.5, 0.7)
  for (const y of [0.28, 0.57]) soft(g, shade, (x1 + x2) / 2, y, z - 0.065, x2 - x1, 0.14, 0.11)
  for (let i = 0; i <= n; i++) {
    const h = i === 0 || i === n ? 0.98 : 0.79
    const x = x1 + (i * (x2 - x1)) / n
    soft(g, shade, x, h / 2, z, 0.26, h, 0.18)
    soft(g, shade, x, h - 0.02, z, 0.188, 0.188, 0.17, 0, 0, PI / 4)
    bud(g, '#dcab74', x, 0.57, z + 0.091, 0.052)
  }
}
export function bench(g, x, z, yaw = 0) {
  const b = group(g, x, 0, z, yaw)
  shadow(b, 0, 0, 3.4, 1.54)
  for (const d of [-1, 1]) {
    for (const j of [-1, 1]) rod(b, '#315555', d, 0.05, j * 0.34, d, 0.54, j * 0.27, 0.067)
    rod(b, '#315555', d, 0.33, -0.25, d, 1.15, -0.45, 0.063)
    soft(b, '#356369', d, 0.7, 0, 0.12, 0.11, 0.8)
    cyl(b, '#315555', d, 0.55, 0.31, 0.055, 0.25)
  }
  for (let j = -1; j < 2; j++) soft(b, '#c88148', 0, 0.5, j * 0.252, 2.23, 0.11, 0.232)
  for (let j = 0; j < 2; j++) soft(b, '#de9b55', 0, 0.81 + j * 0.24, -0.335 - j * 0.061, 2.25, 0.222, 0.11, -0.235)
}
export function lamp(stage, x, z) {
  const g = group(stage.props, x, 0, z)
  shadow(g, 0, 0, 1.2, 0.8)
  cyl(g, '#2a4c4c', 0, 0.17, 0, 0.21, 0.34)
  cyl(g, '#366060', 0, 1.44, 0, 0.077, 2.53)
  for (const y of [0.42, 2.12, 2.37]) cyl(g, '#d3954f', 0, y, 0, 0.105, 0.095)
  cyl(g, '#2a5252', 0, 2.49, 0, 0.25, 0.12)
  form(g, 'pot', '!#fff3b5', 0, 2.81, 0, 0.46, 0.6, 0.46)
  for (let i = 0; i < 4; i++) {
    const k = group(g, 0, 0, 0, PI * 0.25 + i * half)
    rod(k, '#2c4a44', 0, 2.51, 0.155, 0, 3.15, 0.236, 0.022)
  }
  form(g, 'cone', '#365757', 0, 3.17, 0, 0.69, 0.28, 0.69)
  ball(g, '#ce9351', 0, 3.35, 0, 0.15)
  const flare = glow(stage.scene, '#ffb553', x, 2.76, z + 0.18, 2)
  stage.updates.push((t, sky) => {
    flare.material.opacity = sky === 'sun' ? 0.13 : 0.5 + Math.sin(t * 3) * 0.04
  })
}
export function fireflies(stage, inside = false) {
  const n = inside ? 52 : 138
  const r = seeded(681)
  const a = new Float32Array(n * 3)
  const geom = new T.BufferGeometry()
  const attr = new T.BufferAttribute(a, 3)
  geom.setAttribute('position', attr)
  const base = Array.from(a, () => r())
  const dot = texture(32, 32, c => {
    const g = c.createRadialGradient(16, 16, 0, 16, 16, 16)
    g.addColorStop(0, '#ffffffff')
    g.addColorStop(0.36, '#ffffeca9')
    g.addColorStop(1, '#fff4b900')
    c.fillStyle = g
    c.fillRect(0, 0, 32, 32)
  })
  const m = new T.PointsMaterial({
    map: dot,
    color: 0xfff2b4,
    size: inside ? 5 : 6,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
    blending: T.AdditiveBlending,
    sizeAttenuation: false,
  })
  const pts = new T.Points(geom, m)
  pts.frustumCulled = false
  stage.scene.add(pts)
  stage.updates.push((t, sky) => {
    pts.visible = sky !== 'rain' || inside
    for (let i = 0; i < n; i++) {
      const j = i * 3
      a[j] = base[j] * (inside ? 16 : 62) - (inside ? 8 : 11) + Math.sin(i + t * 0.48) * 0.38
      a[j + 1] = 0.17 + 3.9 * ((base[j + 1] + t * 0.042) % 1)
      a[j + 2] = base[j + 2] * (inside ? 9 : 13) - (inside ? 5 : 4) + Math.sin(t * 0.25 + i)
    }
    attr.needsUpdate = true
  })
}
export function rain(stage, inside = false, clippingPlanes = null) {
  const r = seeded(812)
  const n = inside ? 300 : 1140,
    a = new Float32Array(n * 6)
  const base = Array.from(a, () => r())
  const geom = new T.BufferGeometry()
  const attr = new T.BufferAttribute(a, 3)
  geom.setAttribute('position', attr)
  const m = new T.LineBasicMaterial({
    color: '#d7edff',
    clippingPlanes,
    transparent: true,
    opacity: 0.59,
    depthWrite: false,
  })
  const lines = new T.LineSegments(geom, m)
  lines.visible = false
  lines.frustumCulled = false
  stage.scene.add(lines)
  stage.updates.push((t, sky) => {
    lines.visible = sky === 'rain'
    if (!lines.visible) return
    for (let i = 0; i < n; i++) {
      const j = i * 6,
        fall = (base[j + 1] + t * (1.04 + base[j + 2] * 0.6)) % 1
      a[j] = base[j] * (inside ? 19 : 70) - (inside ? 9.5 : 16) - fall * 1.2
      a[j + 1] = (1 - fall) * (inside ? 6 : 9)
      a[j + 2] = inside ? -5.92 - base[j + 2] * 1.7 : base[j + 2] * 23 - 10
      a[j + 3] = a[j] + 0.06
      a[j + 4] = a[j + 1] + 0.29
      a[j + 5] = a[j + 2]
    }
    attr.needsUpdate = true
  })
}
export function curtain(g, x, z, top, width, h, col) {
  for (let i = 0; i < 6; i++) {
    const base = x + ((i - 2.5) * width) / 6
    const deep = (i % 2) * 0.065
    soft(g, col, base, top - h / 2, z + deep, width * 0.236, h + 0.09 * Math.sin(i), 0.125)
  }
  soft(g, '#d7a358', x, top - h * 0.62, z + 0.091, width + 0.02, 0.13, 0.13)
}
export function steam(stage, x, y, z) {
  const swirl = texture(32, 32, c => {
    const mist = c.createRadialGradient(16, 16, 0, 16, 16, 16)
    mist.addColorStop(0, '#fffbd9c8')
    mist.addColorStop(1, '#fffbd900')
    c.fillStyle = mist
    c.fillRect(0, 0, 32, 32)
  })
  for (let i = 0; i < 7; i++) {
    const puff = new T.Sprite(new T.SpriteMaterial({ map: swirl, depthWrite: false, transparent: true }))
    stage.scene.add(puff)
    stage.updates.push(t => {
      const p = (t * 0.65 + i * 0.143) % 1
      puff.position.set(x + Math.sin(7 * p + t * 3) * 0.065, y + 0.62 * p, z + 0.05 * Math.sin(p * 6))
      puff.material.opacity = (1 - p) * 0.6
      puff.scale.set(0.2 + 0.2 * p, 0.31 + 0.25 * p, 1)
    })
  }
}
