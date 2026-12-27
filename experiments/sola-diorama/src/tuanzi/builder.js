import * as THREE from 'three'
import { PI, half, tau, group, form, soft, rod, band, shadow, texture, addToonOutline } from '../core/craft.js'
import { createFaceMaterial, createFaceTexture, EXPRESSIONS } from './face-texture.js'

const cream = '#fff9ee',
  gold = '#efbf61',
  black = '#252132',
  blue = '#4278c9'
const sides = [-1, 1]
const stackParents = new WeakMap()
const vec = (x, y, z) => new THREE.Vector3(x, y, z)

function mesh(g, geometry, color, name) {
  const mat = color.isMaterial ? color : new THREE.MeshLambertMaterial({ color })
  const m = new THREE.Mesh(geometry, mat)
  m.name = name
  g.add(m)
  return m
}

const { lerp, smoothstep, clamp } = THREE.MathUtils
const charcoal = '#383e45'
const snow = '#fff8ed'
const skinMat = new THREE.MeshLambertMaterial({ vertexColors: true })
const warmShadow = new THREE.Color('#f36e65')

// 软枕的水平截面、上下圆角各有一条超椭圆。用极径采样，不在平缓的正脸稀释顶点。
// Blender 的同名曲面也使用这组尺寸。底部截去 12 mm，留出平稳的小平面。
function radius(a, n) {
  return (Math.abs(Math.sin(a)) ** n + Math.abs(Math.cos(a)) ** n) ** (-1 / n)
}

function profile(a, t) {
  const r = radius(t, 2.85)
  const d = Math.sin(t) * r * radius(a, 2.45)
  return [0.49 * d * Math.sin(a), Math.max(0, 0.334 + 0.346 * r * Math.cos(t)), 0.43 * d * Math.cos(a)]
}

function paint(geometry, sample) {
  const { position } = geometry.attributes
  const rgb = new Float32Array(3 * position.count)
  for (let i = 0; i < position.count; i++) sample(i, position).toArray(rgb, 3 * i)
  geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
  geometry.computeVertexNormals()
  return geometry
}

function head(g, spec, faceMat) {
  const milk = spec.id === 'abu'
  const base = new THREE.Color(milk ? snow : spec.skin)
  const tint = new THREE.Color()
  const body = new THREE.SphereGeometry(1, 56, 20)
  const { uv } = body.attributes
  paint(body, (i, p) => {
    const point = profile((uv.getX(i) * 2 - 1) * PI, (1 - uv.getY(i)) * PI)
    p.setXYZ(i, ...point)
    const edge = 1 - smoothstep(point[1], 0, 0.15)
    return tint.copy(base).lerp(warmShadow, (milk ? 0.055 : 0.724) * edge * edge)
  })
  const complexion = new THREE.MeshLambertMaterial({
    vertexColors: true,
    color: milk ? '#9ea3ab' : '#abb0b2',
    emissive: milk ? '#d7d2c8' : '#d1ada3',
  })
  mesh(g, body, complexion, 'Body')
  // 与底层同经纬、同分段。只向前挪 4 mm，透视近看也不会让脸穿进表皮。
  const sheet = new THREE.SphereGeometry(1, 22, 10, half - (11 * PI) / 28, (22 * PI) / 28, PI * 0.3, PI * 0.5)
  const { position: p, uv: map } = sheet.attributes
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = profile(((map.getX(i) * 2 - 1) * 11 * PI) / 28, (0.8 - map.getY(i) * 0.5) * PI)
    p.setXYZ(i, x, y, z + 0.004)
    map.setXY(i, 0.5 + x / 0.8, y / 0.56)
  }
  sheet.computeVertexNormals()
  mesh(g, sheet, faceMat, 'Face').renderOrder = 2

  const cart = spec.id === 'cart'
  // 以图中两只手约占脸宽的 18% 定正面尺寸，稍加厚度让侧面也保持圆润。
  const palm = new THREE.SphereGeometry(1, 20, 14).scale(0.0863, 0.0906, 0.0937)
  const softSkin = new THREE.MeshLambertMaterial({
    vertexColors: true,
    color: '#bdb8bd',
    emissive: milk ? '#c8c5bd' : '#b99f98',
  })
  const pink = new THREE.Color(milk ? '#f3cfc4' : '#ff7968')
  const top = new THREE.Color(milk ? '#fffff9' : '#ffe7d8')
  paint(palm, (i, p) => tint.copy(top).lerp(pink, 1 - smoothstep(p.getY(i), -0.097, 0.039)))
  for (const s of sides) {
    const arm = group(g, (cart ? 0.23 : spec.id === 'rover-m' ? 0.265 : 0.277) * s, 0.105, cart ? 0.395 : 0.368)
    arm.name = s < 0 ? 'LeftArm' : 'RightArm'
    mesh(arm, palm, softSkin, 'Palm')
    ball(arm, '!#fff7f0', -0.024, 0.042, 0.083, 0.017, 0.02, 0.009, -0.35, -0.27, -0.44)
  }
}

// 同一条发亮带按方位包覆发冠和前额曲面。齿形细节只烘一次，与帽章、耳饰共用一次绘制。
const highlights = texture(1536, 256, c => {
  c.fillStyle = '#000'
  c.fillRect(0, 0, 1536, 256)
  const glow = c.createLinearGradient(0, 0, 0, 256)
  glow.addColorStop(0, '#000')
  glow.addColorStop(0.44, '#3e4143')
  glow.addColorStop(0.66, '#323538')
  glow.addColorStop(1, '#000')
  c.fillStyle = glow
  c.fillRect(0, 0, 1536, 256)
  for (let i = 0; i < 37; i++) {
    const x = i * 43 + 10 * Math.sin(i * 6.81)
    if (i % 6 === 1 || i % 13 === 0) continue
    const y = 125 + 5 * Math.cos(i * 0.82),
      w = 14 + 6 * Math.cos(i * 1.851),
      h = 13 + 6 * Math.sin(i * 2.12)
    c.fillStyle = i % 4 === 0 ? '#747579' : i % 3 === 0 ? '#525458' : '#5e6063'
    c.beginPath()
    c.moveTo(x - w, y + h * 0.8)
    c.lineTo(x - w * 0.56, y - h * 1.12)
    c.lineTo(x + w * 0.16, y - h * 0.32)
    c.lineTo(x + w * 0.7, y - h)
    c.lineTo(x + w, y + h * 0.62)
    c.lineTo(x, y + h * 0.25)
    c.closePath()
    c.fill()
  }
})
const strandMaterial = new THREE.MeshLambertMaterial({
  vertexColors: true,
  emissive: '#ffffff',
  emissiveMap: highlights,
})

// 发束使用首尾封口、周向共点的截面。收尖处没有开口或重复的接缝法线。
function lock(g, color, points, radius, flat = 0.74, tip, taper = true) {
  const path = new THREE.CatmullRomCurve3(points.map(p => vec(...p)))
  const n = Math.max(12, Math.ceil(points.length * 1.55))
  const segments = radius >= 0.065 ? 12 : 8
  const frames = path.computeFrenetFrames(n, false)
  const positions = [],
    rgb = [],
    indices = []
  const base = new THREE.Color(color),
    end = new THREE.Color(tip || color)
  const center = vec(),
    v = vec(),
    shade = new THREE.Color()
  for (let i = 0; i <= n; i++) {
    const t = i / n
    path.getPointAt(t, center)
    const fall = Math.sin(PI * (0.2 + 0.8 * t))
    const width =
      radius * (taper === 'round' ? fall ** 0.48 : taper ? fall ** 0.8 * (1 - 0.48 * smoothstep(t, 0.59, 1)) : 1)
    shade.copy(base).lerp(end, THREE.MathUtils.smoothstep(t, 0.46, 0.94))
    if (radius >= 0.056) shade.multiplyScalar(0.945 + 0.13 * Math.sin(t * PI))
    const count = taper && i === n ? 1 : segments
    for (let j = 0; j < count; j++) {
      const a = (tau * j) / segments
      v.copy(frames.normals[i]).multiplyScalar(-Math.cos(a) * width)
      v.addScaledVector(frames.binormals[i], Math.sin(a) * width)
      positions.push(center.x + v.x, center.y + v.y, center.z + v.z * flat)
      rgb.push(shade.r, shade.g, shade.b)
    }
    if (i === 0) continue
    const prev = (i - 1) * segments
    for (let j = 0; j < segments; j++) {
      const a = prev + j,
        d = prev + ((j + 1) % segments)
      if (count === 1) indices.push(a, prev + segments, d)
      else indices.push(a, a + segments, d, a + segments, d + segments, d)
    }
  }
  for (let j = 1; j < segments - 1; j++) {
    indices.push(0, j, j + 1)
    const k = n * segments
    if (!taper) indices.push(k, k + j + 1, k + j)
  }
  const geo = new THREE.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3))
  geo.computeVertexNormals()
  const curl = mesh(g, geo, skinMat, 'Strand')
  curl.userData.noOutline = radius < 0.079
  return curl
}
const bead = new THREE.SphereGeometry(0.5, 14, 10)
function ball(parent, color, x, y, z, w, h = w, d = w, ...rot) {
  return form(parent, Math.max(w, h, d) <= 0.155 ? bead : 'puff', color, x, y, z, w, h, d, ...rot)
}

const ribbonWing = new THREE.Shape()
ribbonWing.moveTo(-0.223, 0.087)
ribbonWing.bezierCurveTo(-0.064, 0.135, 0.181, 0.273, 0.214, 0.172)
ribbonWing.quadraticCurveTo(0.251, 0.013, 0.219, -0.178)
ribbonWing.bezierCurveTo(0.174, -0.254, -0.071, -0.13, -0.223, -0.072)
ribbonWing.closePath()
const ribbonShape = new THREE.ExtrudeGeometry(ribbonWing, {
  curveSegments: 4,
  depth: 0.132,
  bevelThickness: 0.013,
  bevelSize: 0.012,
  bevelSegments: 1,
}).translate(0, 0, -0.066)

function bow(g, x, y, z, size, color, trim, tilt = 0, plaid = false) {
  const b = group(g, x, y, z)
  b.userData.noOutline = true
  b.rotation.z = tilt
  b.scale.setScalar(size)
  for (const s of sides) {
    const wing = group(b, 0.26 * s, 0, 0)
    wing.rotation.z = s * 0.18
    form(wing, ribbonShape, color, 0, 0, 0, 1, 1, 1, 0, s < 0 ? PI : 0)
    soft(wing, trim, 0.139 * s, 0, 0.084, 0.028, 0.371, 0.011)
    soft(wing, trim, 0.091 * s, 0, 0.084, 0.013, 0.344, 0.011)
    if (plaid) {
      soft(wing, trim, -0.03 * s, 0, 0.098, 0.042, 0.279, 0.014)
      soft(wing, trim, 0, 0.06, 0.104, 0.44, 0.04, 0.014)
    }
    lock(
      b,
      color,
      [
        [0, 0, -0.05],
        [0.17 * s, -0.24, -0.02],
        [0.26 * s, -0.46, 0.04],
      ],
      0.095,
      0.48,
    )
  }
  soft(b, trim, 0, 0, 0.08, 0.2, 0.24, 0.17)
  ball(b, color, 0, 0, 0.155, 0.14, 0.17, 0.07)
  return b
}
function star(g, x, y, z, r, color = gold) {
  const pts = []
  for (let i = 0; i < 8; i++) {
    const a = (i * PI) / 4,
      d = i % 2 ? r * 0.3 : r
    pts.push(new THREE.Vector2(Math.cos(a) * d, Math.sin(a) * d * 1.24))
  }
  const shape = new THREE.Shape(pts)
  const m = mesh(g, new THREE.ExtrudeGeometry(shape, { depth: 0.009, bevelEnabled: false }), color, 'Star')
  m.position.set(x, y, z)
  return m
}
function flower(g, x, y, z, r, color) {
  for (let i = 0; i < 5; i++) {
    const a = (i * tau) / 5
    ball(g, color, x + r * 0.57 * Math.sin(a), y + r * 0.57 * Math.cos(a), z, r * 0.76, r, r * 0.48, 0, 0, -a)
  }
  ball(g, gold, x, y, z + r * 0.25, r * 0.72)
}
function glasses(g) {
  const frame = group(g, 0, 0.621, 0.452)
  frame.userData.noOutline = true
  frame.rotation.x = -0.582
  frame.rotation.z = -0.045
  const dark = new THREE.Color('#35222d'),
    tea = new THREE.Color('#785055'),
    tint = new THREE.Color()
  for (const s of sides) {
    // 仅镜像二维轮廓，两片镜面都朝外，镜圈和高光沿同一法线依次向前。
    const pad = group(frame, s * 0.148, 0, -0.007, s * 0.249)
    const path = new THREE.Shape()
    path.moveTo(-s * 0.084, 0.077)
    path.bezierCurveTo(-s * 0.15, 0.073, -s * 0.108, -0.07, -s * 0.039, -0.085)
    path.bezierCurveTo(s * 0.056, -0.109, s * 0.132, -0.067, s * 0.117, 0.04)
    path.bezierCurveTo(s * 0.109, 0.092, s * 0.037, 0.084, -s * 0.084, 0.077)
    const lens = new THREE.ExtrudeGeometry(path, {
      depth: 0.014,
      bevelSegments: 2,
      bevelSize: 0.004,
      bevelThickness: 0.004,
      curveSegments: 8,
    })
    form(pad, lens, '#784644', 0, 0, 0, 1.064, 1.095, 1)
    const glass = paint(lens.clone(), (i, p) => tint.copy(dark).lerp(tea, smoothstep(-p.getY(i), -0.062, 0.1)))
    form(pad, glass, skinMat, 0, 0, 0.009)
    ball(pad, '#fff4eb', -0.053, 0.038, 0.029, 0.107, 0.032, 0.006, 0, 0, 0.55)
    ball(pad, '#ffcfbd', -0.025, 0.034, 0.029, 0.051, 0.009, 0.005, 0, 0, 0.55)
    ball(pad, '#ffcf8c', s * 0.122, 0.037, 0.014, 0.027, 0.018, 0.019)
    lock(
      pad,
      '#995850',
      [
        [s * 0.121, 0.039, 0.005],
        [s * 0.18, 0.03, -0.034],
        [s * 0.278, 0.038, -0.203],
      ],
      0.009,
      1,
      undefined,
      false,
    )
  }
  lock(
    frame,
    '#e5a06d',
    [
      [-0.04, 0.024, 0.031],
      [0, 0.044, 0.045],
      [0.04, 0.024, 0.031],
    ],
    0.009,
    1,
    undefined,
    false,
  )
  rod(frame, '#693b38', -0.056, 0.06, 0.023, 0.056, 0.06, 0.023, 0.005)
}

// 上部平缓，耳后包到底，收口向内卷。前缘藏在刘海下，后缘随束发略起伏。
function cap(g, base, tip, long, id) {
  const geo = new THREE.SphereGeometry(1, 64, 18, 0, tau, 0, half)
  const { uv } = geo.attributes
  const tone = new THREE.Color(),
    root = new THREE.Color(base),
    end = new THREE.Color(tip)
  paint(geo, (i, p) => {
    const a = (uv.getX(i) * 2 - 1) * PI,
      f = 1 - uv.getY(i)
    const back = smoothstep(Math.abs(a), 0.59, 1.32)
    const comb = Math.cos(12 * a + 0.52 * Math.sin(f * 4))
    const part = id === 'cart' ? 0.185 * (1 - smoothstep(Math.abs(a), 0, 0.38)) : 0
    const edge = 1.36 - part + back * ((long ? 0.793 : 0.669) + 0.041 * comb)
    const t = f * edge,
      pulse = radius(t, 2.85)
    const fold = smoothstep(f, 0.87, 1)
    const y = 0.341 + 0.411 * pulse * Math.cos(t)
    const tucked = id === 'cart' ? 0.04 * smoothstep(y, 0.47, 0.536) : 0
    const r = radius(a, 2.45) * Math.sin(t) * pulse * (1 - tucked - 0.087 * fold + 0.007 * (1 - comb) * f)
    p.setXYZ(i, 0.553 * r * Math.sin(a), y, 0.488 * r * Math.cos(a))
    const under = id === 'galbrena' ? 0.93 : long ? 0.33 : 0.53
    return tone
      .copy(root)
      .lerp(end, under * back * smoothstep(f, 0.67, 1))
      .multiplyScalar(0.76 + 0.38 * smoothstep(y, 0.24, 0.692) + 0.024 * comb - 0.14 * fold)
  })
  mesh(g, geo, skinMat, 'HairCap').userData.sheen = true
}

function crownZ(x, y) {
  const r = Math.max(0, 1 - Math.abs((y - 0.341) / 0.411) ** 2.85) ** (1 / 2.85)
  return 0.488 * Math.max(0, r ** 2.45 - Math.abs(x / 0.553) ** 2.45) ** (1 / 2.45)
}

// 宽扁的发片沿发冠弯曲。每束单独控制分缝、弧度、梢尖和厚度，根部从冠内长出。
function bang(g, color, [start, bend, tip, low, width, layer = 0, curve = 0], end = color, blunt = false) {
  const geo = new THREE.SphereGeometry(1, 12, 16)
  const { uv } = geo.attributes
  const tint = new THREE.Color(),
    root = new THREE.Color(color),
    dye = new THREE.Color(end)
  paint(geo, (i, p) => {
    const a = (uv.getX(i) * 2 - 1) * PI,
      t = 1 - uv.getY(i)
    const v = blunt ? Math.min(1, (t * 16) / 15) : t
    const drift = blunt ? v : v ** 1.22
    const center = lerp(lerp(start, bend, drift), lerp(bend, tip, drift), drift)
    const arc = blunt
      ? Math.min(1, Math.sin(t * PI) * 3.8) ** 0.47
      : Math.sin(t ** 1.18 * PI) ** 0.91 * (1 - 0.34 * smoothstep(t, 0.58, 1))
    const x = center + width * arc * Math.sin(a)
    const y = lerp(0.688, low, v + curve * v ** 4 * (1 - v)) + (blunt ? 0.009 * Math.sin(a) * arc : 0)
    const tuck = curve ? 0.019 * (1 - smoothstep(y, 0.21, 0.436)) : 0
    const z = crownZ(x, y) - 0.024 + 0.045 * arc * Math.cos(a) + layer - tuck - 0.061 * (1 - smoothstep(t, 0.04, 0.38))
    p.setXYZ(i, x, y, z)
    return tint
      .copy(root)
      .lerp(dye, smoothstep(t, 0.62, 1))
      .multiplyScalar(0.737 + 0.334 * Math.cos(a) + 0.077 * Math.sin(t * PI) - 0.177 * v)
  })
  const m = mesh(g, geo, skinMat, 'Fringe')
  m.userData.sheen = true
  m.userData.noOutline = true
}

// 一整片金发贴着发冠铺开。仅在下缘分出长短不同的发尖，背折的一圈藏进额头。
function goldenFringe(g, hair, light) {
  const sheet = new THREE.PlaneGeometry(1, 1, 96, 20)
  const { uv } = sheet.attributes
  const base = new THREE.Color(hair),
    sun = new THREE.Color(light),
    tip = new THREE.Color('#deae65'),
    shade = new THREE.Color()
  const splits = [
    [-37, 0.012],
    [-28, 0.032],
    [-14, 0.011],
    [-7, 0.021],
    [9, 0.039],
    [17, 0.013],
    [34, 0.023],
  ]
  paint(sheet, (i, p) => {
    const u = 2 * uv.getX(i) - 1,
      row = Math.round((1 - uv.getY(i)) * 20),
      t = Math.min(1, row / 18)
    let split = 0
    for (const [column, depth] of splits) {
      split = Math.max(split, depth * Math.max(0, 1 - Math.abs(u * 48 - column) / 1.31))
    }
    const wave = Math.sin(13 * u + 0.9 * t) + 0.4 * Math.sin(27 * u - t)
    const x = u * (0.284 + 0.078 * smoothstep(t, 0, 0.72)) + 0.042 * t * t - 0.022 * t - split * 0.18 * t ** 5
    const edge = 0.327 + 0.021 * u * u + 0.004 * wave - 0.017 * Math.exp(-14 * u * u)
    const y = lerp(0.703, edge, t) + split * t ** 6 + (row === 20 ? 0.018 : row === 19 ? -0.005 : 0)
    const roll = row === 20 ? 0.117 : row === 19 ? 0.012 : 0
    const lift = 0.021 + 0.009 * Math.sin(t * PI) + wave * (0.001 + 0.003 * t ** 3)
    const z = crownZ(x, y) + lift - 0.034 * (1 - smoothstep(t, 0, 0.4)) - 0.057 * u ** 10 - roll
    p.setXYZ(i, x, y, z)
    const halo = 1 - smoothstep(Math.abs(y + 0.22 * x * x - 0.555), 0.012, 0.049)
    return shade
      .copy(base)
      .lerp(sun, 0.11 + 0.68 * halo)
      .lerp(tip, 0.43 * t ** 4 + (row > 18 ? 0.25 : 0))
      .multiplyScalar(1.024 + 0.093 * halo + wave * 0.021 - split * 2.6 * t ** 3)
  })
  const fringe = mesh(g, sheet, skinMat, 'Fringe')
  fringe.userData.sheen = true
  fringe.userData.noOutline = true
}

// 从正面看，横坐标从左到右。中央发束向眼间收尖，两侧留出上眼缘的高光。
const fringes = {
  'rover-m': [
    [-0.216, -0.35, -0.243, 0.237, 0.063, 0.002, 0.819],
    [-0.121, -0.219, -0.121, 0.27, 0.053, 0.001, 0.66],
    [0.163, 0.339, 0.254, 0.287, 0.061, 0.009, 0.78],
    [0.098, 0.225, 0.173, 0.301, 0.059, 0, 0.67],
    [-0.081, -0.198, -0.049, 0.211, 0.098, 0.005, 0.771],
    [0.046, 0.199, 0.063, 0.246, 0.078, 0.022, 0.803],
    [-0.059, -0.113, 0.073, 0.185, 0.134, 0.031, 0.911],
  ],
  'rover-f': [
    [-0.127, -0.403, -0.242, 0.234, 0.096],
    [-0.129, -0.326, -0.142, 0.304, 0.088, 0.005],
    [-0.028, 0.228, 0.327, 0.302, 0.112],
    [-0.111, -0.204, -0.024, 0.267, 0.101, 0.01],
    [-0.076, 0.069, 0.201, 0.31, 0.113, 0.013],
    [-0.106, -0.117, 0.103, 0.266, 0.124, 0.022],
  ],
  summer: [
    [-0.035, -0.414, -0.272, 0.222, 0.097],
    [0.033, 0.435, 0.268, 0.235, 0.099],
    [-0.026, -0.118, -0.249, 0.342, 0.095],
    [0.043, 0.144, 0.242, 0.353, 0.114],
    [0.04, 0.103, -0.043, 0.208, 0.121, 0.012],
    [-0.012, -0.078, -0.036, 0.252, 0.067, 0.017],
  ],
  changli: [
    [0.01, -0.178, -0.349, 0.322, 0.108],
    [0.067, 0.256, 0.342, 0.313, 0.113],
    [-0.022, -0.059, -0.217, 0.335, 0.093],
    [0.02, 0.118, 0.211, 0.339, 0.097],
    [-0.031, -0.13, 0.085, 0.231, 0.094, 0.006],
    [0.062, 0.121, -0.07, 0.233, 0.113, 0.015],
  ],
  xiangliyao: [
    [0.011, -0.409, -0.298, 0.233, 0.102],
    [0.103, 0.378, 0.282, 0.262, 0.118],
    [0.016, -0.341, -0.176, 0.321, 0.106, 0.005],
    [0.143, 0.345, 0.14, 0.312, 0.09, 0.01],
    [0.022, -0.244, -0.041, 0.276, 0.113, 0.013],
    [0.061, -0.071, 0.077, 0.273, 0.102, 0.012],
    [0.102, 0.194, 0.107, 0.336, 0.067, 0.007],
  ],
  verina: [
    [-0.106, -0.413, -0.244, 0.303, 0.11],
    [0.076, 0.419, 0.243, 0.313, 0.109],
    [-0.148, -0.236, -0.091, 0.345, 0.098],
    [0.081, 0.237, 0.107, 0.358, 0.096, 0.004],
    [-0.061, -0.147, 0.071, 0.323, 0.128, 0.013],
  ],
  galbrena: [
    [-0.164, -0.37, -0.248, 0.245, 0.091],
    [-0.047, 0.27, 0.374, 0.281, 0.115],
    [-0.143, -0.28, -0.133, 0.313, 0.094],
    [-0.083, 0.055, 0.231, 0.347, 0.105, 0.009],
    [-0.121, -0.16, -0.029, 0.26, 0.103, 0.011],
    [-0.132, -0.121, 0.135, 0.282, 0.123, 0.023],
  ],
  buling: [
    [-0.087, -0.383, -0.254, 0.258, 0.111],
    [0.073, 0.401, 0.244, 0.282, 0.117],
    [-0.128, -0.298, -0.122, 0.305, 0.098],
    [-0.013, 0.081, 0.264, 0.339, 0.113, 0.006],
    [-0.103, -0.172, 0.086, 0.267, 0.122, 0.009],
    [-0.063, 0.192, -0.049, 0.226, 0.122, 0.018],
  ],
}

// 发尾直接沿发冠的超椭圆表面生长。把经度当作横向坐标，斜视时各束仍连续覆盖后脑。
function backHair(g, hair, tip, long, flip, id) {
  const root = new THREE.Color(hair),
    dye = new THREE.Color(tip),
    tint = new THREE.Color()
  for (let j = -6; j <= 6; j++) {
    const geo = new THREE.SphereGeometry(1, 10, 13)
    const { uv } = geo.attributes
    const end = (long ? 0.036 : 0.079) + (long ? 0.012 : 0.021) * Math.sin(1.85 * j + 0.36)
    const turn = (id === 'galbrena' ? 0.155 : 0.107) * Math.cos(1.37 * j + 0.14) + 0.074 * Math.sin(j * 0.72)
    paint(geo, (i, p) => {
      const u = (uv.getX(i) * 2 - 1) * PI,
        v = 1 - uv.getY(i)
      const arc = Math.sin(PI * v ** 1.35) ** (long ? 0.54 : 0.88)
      const a = PI + j * 0.289 + turn * v * v + 0.251 * arc * Math.sin(u)
      const y = lerp(0.579 + 0.024 * Math.cos(j * 2.31), end, v)
      const crown = (1 - Math.abs((y - 0.341) / 0.411) ** 2.85) ** (1 / 2.85)
      const drift = flip ? 0.077 + 0.037 * Math.sin(j * 1.73) : long ? 0.077 : -0.025
      const curl = drift * smoothstep(v, 0.69, 1) - 0.07 * (1 - smoothstep(v, 0, 0.48))
      const d = (crown - 0.016 + curl + 0.064 * arc * Math.cos(u)) * radius(a, 2.45)
      p.setXYZ(i, 0.553 * d * Math.sin(a), y, 0.488 * d * Math.cos(a))
      return tint
        .copy(root)
        .lerp(dye, id === 'galbrena' ? smoothstep(v, 0.47, 0.883) : smoothstep(v, 0.53, 1))
        .multiplyScalar(0.725 + 0.155 * Math.cos(u) - 0.087 * v)
    })
    mesh(g, geo, skinMat, 'Strand').userData.noOutline = true
  }
}

function hair(g, spec) {
  const { id, hairSecondary: light } = spec
  if (id === 'abu') return
  const hair = id === 'rover-m' ? '#464d53' : id === 'rover-f' ? charcoal : id === 'cart' ? '#f2d8b7' : spec.hairColor
  const long = ['cart', 'chisa', 'phoebe'].includes(id)
  const bob = id === 'rover-f'
  const flip = ['rover-m', 'buling', 'galbrena', 'changli', 'xiangliyao', 'summer'].includes(id)
  const under = id === 'roccia' ? '#e778b8' : hair
  cap(g, hair, bob ? '#6a7185' : light, long, id)

  const ends = id === 'rover-m' || id === 'chisa' ? hair : id === 'galbrena' ? '#345cca' : light
  backHair(g, under, ends, long, flip, id)
  if (id === 'cart') {
    // 额心分开后整片向鬓角横扫，沿发片内弧留出星印。
    const root = new THREE.Color(hair),
      shine = new THREE.Color('#fff0d1'),
      tone = new THREE.Color()
    for (const s of sides) {
      const sweep = new THREE.SphereGeometry(1, 32, 24),
        uv = sweep.attributes.uv
      paint(sweep, (i, p) => {
        const a = (uv.getX(i) * 2 - 1) * PI,
          t = 1 - uv.getY(i)
        const arc = Math.min(1, Math.sin(t * PI) * 2.76) ** 0.53
        const x = s * lerp(-0.028, 0.489, t),
          v = 0.5 + 0.5 * s * Math.sin(a) * arc
        const low = 0.308 + 0.215 * (1 - t) ** 2.47 + 0.045 * t * t
        const y = lerp(low, 0.628 - 0.218 * t * t, v)
        p.setXYZ(i, x, y, crownZ(x, y) - 0.004 + 0.032 * arc * Math.cos(a) - 0.074 * smoothstep(y, 0.51, 0.629))
        const glint = 1 - smoothstep(Math.abs(v - 0.307), 0.012, 0.093)
        return tone
          .copy(root)
          .lerp(shine, glint * 0.78 + 0.21 * v)
          .multiplyScalar(0.71 + 0.28 * Math.cos(a) + 0.11 * v)
      })
      const fringe = mesh(g, sweep, skinMat, 'Fringe')
      fringe.userData.noOutline = true
      fringe.userData.sheen = true
    }
  } else if (id === 'phoebe') {
    goldenFringe(g, hair, light)
  } else if (id === 'chisa') {
    for (let i = -3; i <= 3; i++) {
      const x = i * 0.094
      bang(
        g,
        hair,
        [
          x * 0.68,
          x + 0.03,
          x - 0.013,
          0.313 + 0.005 * Math.sin(i * 2.4) + 0.002 * i * i,
          0.061,
          0.004 * Math.cos(i * 1.7),
        ],
        hair,
        true,
      )
    }
  } else if (id === 'roccia') {
    bang(g, hair, [-0.043, -0.376, -0.264, 0.281, 0.115], '#b75799')
    bang(g, light, [0.067, 0.367, 0.249, 0.289, 0.137], '#6f97e2')
  } else {
    const tint = ['xiangliyao', 'verina', 'changli'].includes(id) ? light : hair
    for (const strand of fringes[id] || fringes['rover-m']) bang(g, hair, strand, tint)
  }
  for (const s of sides) {
    const point = (x, y, z) => [s * x, y, z]
    const shade = id === 'galbrena' ? '#365dc3' : id === 'rover-m' ? hair : light
    if (id === 'chisa') {
      bang(g, hair, [0.228 * s, 0.455 * s, 0.404 * s, 0.19, 0.062, 0.006], light, true)
      bang(g, hair, [0.204 * s, 0.408 * s, 0.353 * s, 0.176 + 0.005 * s, 0.067, 0.013], hair, true)
    } else if (id === 'cart') {
      // 外层落在耳后，内层沿脸颊向前收尖。截面顺着鬓角转向，侧面只留薄薄一层。
      const base = new THREE.Color(hair),
        shine = new THREE.Color('#fff1cb'),
        tone = new THREE.Color()
      for (const outer of [true, false]) {
        const fall = new THREE.SphereGeometry(1, 20, 24),
          uv = fall.attributes.uv
        paint(fall, (i, p) => {
          const a = (uv.getX(i) * 2 - 1) * PI,
            t = 1 - uv.getY(i),
            arc = Math.sin(t ** 0.84 * PI) ** 0.58 * (1 - 0.31 * smoothstep(t, 0.59, 1))
          const drop = smoothstep(t, 0, 0.46)
          const x = outer ? 0.441 + 0.066 * drop + 0.046 * t ** 6 : 0.32 + 0.07 * drop - 0.092 * t ** 3 + 0.065 * t ** 9
          const y = lerp(0.561, outer ? 0.034 : 0.041, t)
          const z = outer ? 0.134 + 0.061 * drop - 0.081 * t ** 4 : 0.303 + 0.087 * drop - 0.047 * t ** 5
          const across = arc * Math.sin(a)
          p.setXYZ(
            i,
            s * x + (outer ? 0.065 : 0.051) * across,
            y,
            z + 0.036 * arc * Math.cos(a) - s * (outer ? 0.052 : 0.034) * across,
          )
          const glow = 1 - smoothstep(Math.abs(Math.sin(a) * s + 0.224), 0.039, 0.32)
          return tone
            .copy(base)
            .lerp(shine, glow * arc * 0.76 + 0.19 * t)
            .multiplyScalar(0.785 + 0.223 * Math.cos(a) - 0.047 * t)
        })
        const side = mesh(g, fall, skinMat, 'Strand')
        side.userData.noOutline = true
        side.userData.sheen = true
      }
      lock(
        g,
        '#f4d8b9',
        [
          point(0.398, 0.437, 0.261),
          point(0.409, 0.321, 0.338),
          point(0.424, 0.171, 0.325),
          point(0.373, 0.082, 0.322),
        ],
        0.022,
        0.62,
        '#ffe8bd',
      )
    } else {
      if (bob || id === 'galbrena') {
        const inner = bob ? '#8993af' : '#2447a0'
        lock(
          g,
          inner,
          [
            point(0.397, 0.415, 0.194),
            point(0.463, 0.255, 0.253),
            point(0.452, 0.148, 0.269),
            point(bob ? 0.379 : 0.539, 0.076, 0.215),
          ],
          0.084,
          0.84,
          light,
        )
        lock(
          g,
          light,
          [
            point(0.406, 0.335, 0.261),
            point(0.417, 0.223, 0.302),
            point(0.405, 0.135, 0.318),
            point(0.34, 0.062, 0.274),
          ],
          0.064,
          0.82,
          bob ? '#d5dbe9' : '#739bee',
        )
      }
      const curl = id === 'verina' || id === 'summer' || bob || id === 'roccia' || id === 'changli'
      const side = lock(
        g,
        hair,
        [
          point(0.25, 0.637, 0.218),
          point(0.365, 0.49, 0.323),
          point(0.409, 0.279, 0.323),
          point(curl ? 0.324 : 0.381, curl ? 0.205 : 0.175, 0.378),
          point(curl ? 0.274 : 0.318, curl ? 0.22 : 0.151, 0.381),
        ],
        0.112,
        0.75,
        id === 'galbrena' || bob || id === 'rover-m' ? hair : shade,
      )
      side.userData.sheen = true
      side.userData.noOutline = true
    }
    // 下缘内扣，散开的短发只在剪影处挑出。
    for (let j = 0; j < 2 && id !== 'cart'; j++) {
      const z = 0.175 - j * 0.163
      const reach = id === 'changli' || id === 'galbrena' ? 0.667 : id === 'rover-m' ? 0.616 : 0.602
      const end = flip ? reach - j * (id === 'rover-m' ? 0.127 : 0.048) : long ? 0.498 : 0.408
      const tip = long ? 0.051 : flip ? 0.259 - 0.171 * j : 0.106
      const strand = lock(
        g,
        hair,
        [
          point(0.379, 0.588, z),
          point(0.491, 0.464, z + 0.016),
          point(0.522, 0.37 - j * 0.082, z + 0.034),
          point(flip ? 0.551 - j * 0.024 : 0.514, 0.307 - j * 0.111, z + 0.044),
          point(end, tip, z + (long ? -0.074 : 0.018)),
        ],
        0.071,
        0.99,
        shade,
      )
      strand.userData.noOutline = true
      strand.userData.sheen = true
    }
    if (id === 'rover-m' || id === 'xiangliyao' || id === 'changli' || id === 'verina') {
      if (id !== 'rover-m' || s < 0)
        lock(
          g,
          hair,
          [
            point(0.392, 0.655, 0.143),
            point(0.502, 0.545, 0.143),
            point(id === 'rover-m' ? 0.607 : 0.582, 0.496, 0.138),
          ],
          0.042,
          0.75,
          shade,
        )
    }
    if (id === 'galbrena') {
      lock(
        g,
        hair,
        [
          point(0.326, 0.591, 0.212),
          point(0.448, 0.415, 0.31),
          point(0.478, 0.28, 0.324),
          point(0.528, 0.208, 0.321),
          point(0.596, 0.197, 0.274),
        ],
        0.069,
        0.75,
        '#99b1db',
      )
    } else if (id === 'changli' || id === 'verina' || id === 'xiangliyao' || bob) {
      lock(
        g,
        hair,
        [
          point(0.35, 0.582, 0.201),
          point(0.45, 0.386, 0.276),
          point(0.452, 0.264, 0.29),
          point(bob || id === 'verina' ? 0.359 : 0.555, 0.153, 0.283),
        ],
        0.071,
        0.77,
        hair,
      )
    }
    if (id === 'buling') {
      lock(
        g,
        '#b9dbea',
        [
          point(0.393, 0.348, 0.265),
          point(0.386, 0.256, 0.375),
          point(0.431, 0.192, 0.383),
          point(0.451, 0.123, 0.366),
          point(0.411, 0.071, 0.353),
        ],
        0.047,
        0.75,
        light,
      )
    }
    if (id === 'phoebe') {
      // 发筒是整片宽发绺沿竖轴绕卷。内侧、亮边都画在同一曲面上。
      const spiral = new THREE.SphereGeometry(1, 16, 56)
      const { uv } = spiral.attributes
      const inside = new THREE.Color('#c78e42'),
        blonde = new THREE.Color(hair),
        shine = new THREE.Color(light)
      const tone = new THREE.Color()
      paint(spiral, (i, p) => {
        const t = 1 - uv.getY(i),
          b = s * uv.getX(i) * tau - half,
          a = 14.2 * t - 2.15
        const emerge = smoothstep(t, 0, 0.11),
          taper = Math.sqrt(smoothstep(t, 0, 0.18)) * (1 - t ** 4)
        const r = 0.052 - 0.021 * t + taper * (0.029 * Math.sin(b) + 0.01 * Math.cos(b))
        const x = 0.342 + 0.135 * emerge - 0.037 * t - r * Math.sin(a)
        const y = 0.529 - 0.472 * t + taper * (0.069 - 0.024 * t) * Math.cos(b)
        p.setXYZ(i, s * x, y, 0.27 + 0.143 * emerge + r * Math.cos(a))
        return tone
          .copy(inside)
          .lerp(blonde, smoothstep(Math.sin(b), -0.79, 0.43))
          .lerp(shine, 0.73 * smoothstep(Math.cos(b), 0.15, 0.92))
      })
      mesh(g, spiral, skinMat, 'Strand').userData.noOutline = true
    }
    if (id === 'changli') {
      lock(
        g,
        hair,
        [point(0.296, 0.572, 0.258), point(0.426, 0.46, 0.29), point(0.535, 0.388, 0.27), point(0.629, 0.402, 0.228)],
        0.048,
        0.77,
        '#ffd5ce',
      )
      lock(
        g,
        '#f2a79e',
        [
          point(0.438, 0.419, 0.194),
          point(0.522, 0.292, 0.227),
          point(0.525, 0.198, 0.249),
          point(0.488, 0.119, 0.269),
          point(0.51, 0.085, 0.236),
        ],
        0.069,
        0.81,
        '#fff3ee',
      )
    }
    if (id === 'cart' || id === 'summer') {
      // 贴合耳廓的浅凹面，耳尖往后收，让鬓发在耳根前自然垂下。
      const ear = new THREE.SphereGeometry(1, 24, 16),
        uv = ear.attributes.uv
      const skin = new THREE.Color(spec.skin),
        rose = new THREE.Color('#e58f8b'),
        tone = new THREE.Color()
      const elf = id === 'cart'
      paint(ear, (i, p) => {
        const a = (uv.getX(i) * 2 - 1) * PI,
          t = 1 - uv.getY(i)
        const edge = Math.sin(PI * t ** 0.67) ** 1.12
        const inset =
          smoothstep(Math.cos(a - 0.14 * s), 0.69, 0.94) * smoothstep(t, 0.15, 0.37) * (1 - smoothstep(t, 0.79, 0.96))
        const center = lerp(0.326, elf ? 0.438 : 0.269, t) + (elf ? -0.016 : 0.016) * edge
        p.setXYZ(
          i,
          s * lerp(0.417, elf ? 0.719 : 0.727, t),
          center + s * (elf ? 0.071 : 0.079) * edge * Math.sin(a),
          lerp(elf ? 0.266 : 0.294, 0.18, t) + edge * (0.041 * Math.cos(a) - (elf ? 0.026 : 0.019) * inset),
        )
        return tone.copy(skin).lerp(rose, (elf ? 0.68 : 0.82) * inset)
      })
      mesh(g, ear, skinMat, 'Ear').userData.noOutline = true
    }
  }
  if (id === 'rover-m') {
    for (const s of sides) {
      lock(
        g,
        hair,
        [
          [0.412 * s, 0.346, 0.189],
          [0.425 * s, 0.191, 0.186],
          [0.396 * s, 0.103, 0.177],
          [0.453 * s, 0.08, 0.171],
        ],
        0.071,
        0.92,
        '#30333a',
      )
      const wisps = lock(
        g,
        hair,
        [
          [0.396 * s, 0.415, 0.314],
          [0.375 * s, 0.253, 0.345],
          [0.337 * s, 0.183, 0.364],
          [0.298 * s, 0.169, 0.374],
        ],
        0.036,
        0.64,
      )
      wisps.userData.sheen = true
    }
    lock(
      g,
      hair,
      [
        [-0.018, 0.723, 0.021],
        [-0.026, 0.803, 0.025],
        [0.026, 0.864, 0.017],
        [0.116, 0.865, 0.003],
      ],
      0.037,
      0.85,
      '#525c62',
    )
  } else if (bob || id === 'summer') {
    lock(
      g,
      hair,
      [
        [0.021, 0.727, -0.01],
        [-0.021, 0.802, 0.023],
        [-0.108, 0.85, 0.041],
        [-0.193, 0.805, 0.069],
      ],
      0.021,
      0.92,
    )
  } else if (id === 'xiangliyao') {
    // 分缝两侧从同一点上扬，向下收在眉心两边。浅色只落在刘海和鬓角末端。
    const part = [0.071, 0.636, 0.294]
    const pale = '#f2e9e3'
    const left = lock(
      g,
      hair,
      [
        part,
        [0.022, 0.69, 0.299],
        [-0.034, 0.635, 0.399],
        [-0.043, 0.501, 0.485],
        [-0.008, 0.345, 0.501],
        [0.092, 0.231, 0.463],
      ],
      0.081,
      0.63,
      pale,
    )
    const right = lock(
      g,
      hair,
      [part, [0.129, 0.684, 0.317], [0.175, 0.561, 0.448], [0.159, 0.413, 0.489], [0.104, 0.286, 0.477]],
      0.068,
      0.65,
      pale,
    )
    for (const strand of [left, right]) {
      strand.userData.noOutline = true
      strand.userData.sheen = true
    }
    for (const s of sides) {
      lock(
        g,
        hair,
        [
          [0.263 * s, 0.514, 0.359],
          [0.328 * s, 0.387, 0.396],
          [0.329 * s, 0.253, 0.398],
          [0.276 * s, 0.183, 0.405],
        ],
        0.052,
        0.66,
        pale,
      )
    }
    for (const [x, y, z, r] of [
      [-0.266, 0.55, 0.421, 0.017],
      [-0.176, 0.556, 0.455, 0.03],
      [-0.063, 0.56, 0.515, 0.034],
    ]) {
      const glint = star(g, x, y, z, r, '#fff5ea')
      glint.rotation.set(-0.406, x * 1.69, -0.17, 'YXZ')
    }
  } else if (id === 'galbrena') {
    // 两侧从同一处分开，宽截面向后卷进发冠，内弧直接染成钴蓝。
    const part = [-0.133, 0.641, 0.382]
    const silver = new THREE.Color(hair),
      cobalt = new THREE.Color('#24479b'),
      tone = new THREE.Color()
    for (const s of sides) {
      const sweep = new THREE.SphereGeometry(1, 24, 24)
      const { uv } = sweep.attributes
      const path = new THREE.CatmullRomCurve3(
        (s > 0
          ? [part, [-0.102, 0.728, 0.289], [0.01, 0.742, 0.251], [0.212, 0.666, 0.302], [0.408, 0.478, 0.285]]
          : [part, [-0.177, 0.685, 0.338], [-0.257, 0.637, 0.332], [-0.383, 0.453, 0.305]]
        ).map(p => vec(...p)),
      )
      const center = vec()
      paint(sweep, (i, p) => {
        const a = (uv.getX(i) * 2 - 1) * PI,
          t = 1 - uv.getY(i)
        path.getPoint(t, center)
        const span = Math.sin(PI * t ** 0.793) ** 0.67 * (s > 0 ? 1 : 0.76)
        const up = s * Math.sin(a)
        p.setXYZ(i, center.x, center.y + span * 0.081 * up, center.z + span * (0.119 * Math.cos(a) - 0.06 * up))
        return tone
          .copy(silver)
          .lerp(cobalt, (1 - smoothstep(up, -0.67, -0.32)) * (1 - smoothstep(t, 0.55, 0.94)))
          .multiplyScalar(1.045 + 0.095 * up - 0.12 * t)
      })
      mesh(g, sweep, skinMat, 'Strand').userData.noOutline = true
    }
    const flick = lock(
      g,
      '#f4f8ff',
      [
        part,
        [-0.078, 0.626, 0.426],
        [-0.01, 0.559, 0.485],
        [0.119, 0.499, 0.512],
        [0.228, 0.505, 0.471],
        [0.32, 0.557, 0.374],
      ],
      0.019,
      0.76,
      '#a2b4d6',
    )
    flick.userData.sheen = true
    const hoop = new THREE.TorusGeometry(0.032, 0.005, 8, 24)
    for (const s of sides) {
      const stud = group(g, s * 0.433, 0.235, 0.385, s * 0.456)
      ball(stud, '#425478', 0, 0, -0.011, 0.037, 0.037, 0.051)
      ball(stud, '#eff7ff', 0, 0, 0.012, 0.027)
      form(stud, hoop, '#d1e0fa', 0, -0.032, 0.012).userData.noOutline = true
    }
  } else if (id === 'verina') {
    lock(
      g,
      hair,
      [
        [-0.026, 0.613, 0.361],
        [0.026, 0.543, 0.469],
        [0.061, 0.458, 0.5],
        [0.105, 0.433, 0.488],
        [0.141, 0.453, 0.478],
      ],
      0.054,
      0.59,
      light,
    ).userData.sheen = true
  } else if (id === 'buling') {
    lock(
      g,
      hair,
      [
        [-0.017, 0.683, 0.203],
        [0.031, 0.753, 0.211],
        [0.084, 0.783, 0.223],
        [0.137, 0.778, 0.25],
        [0.2, 0.731, 0.297],
        [0.246, 0.649, 0.374],
        [0.247, 0.568, 0.429],
        [0.19, 0.511, 0.475],
        [0.153, 0.51, 0.495],
      ],
      0.052,
      0.72,
      light,
    )
  }
}

function headband(g, color, r = 0.026) {
  const hoop = new THREE.SphereGeometry(1, 20, 40)
  const { uv } = hoop.attributes
  const high = color === black,
    base = new THREE.Color(color),
    tone = new THREE.Color()
  const trim = new THREE.Color(high ? gold : color === cream ? '#8faf97' : '#3868bb')
  paint(hoop, (i, p) => {
    const a = PI * (1 - uv.getY(i)),
      b = tau * uv.getX(i) - PI,
      d = radius(a, 2.85)
    const end = Math.min(1, Math.sin(a) * 6),
      across = Math.sin(b)
    const z = (high ? 0.078 : 0.267) + 1.59 * r * across * end
    const lift = (high ? 0.026 : 0.014) * Math.cos(b) * end + 0.008 - 0.044 * (1 - end)
    const x = 0.553 * (1 - (z / 0.488) ** 2.45) ** (1 / 2.45) + lift
    const y = 0.411 * (1 - (z / 0.488) ** 2.85) ** (1 / 2.85) + lift
    p.setXYZ(i, x * d * Math.cos(a), 0.341 + y * d * Math.sin(a), z)
    return tone
      .copy(base)
      .lerp(trim, high ? smoothstep(Math.abs(across), 0.55, 0.81) : 0.6 * smoothstep(Math.abs(across), 0.79, 1))
      .multiplyScalar(0.84 + 0.2 * Math.cos(b))
  })
  mesh(g, hoop, skinMat, 'Headband').userData.noOutline = true
}

function ears(g) {
  const hoop = new THREE.TorusGeometry(0.068, 0.01, 8, 32)
  for (const s of sides) {
    const P = (x, y, z) => [s * x, y, z]
    // 上缘顺着头顶向下垂，飞羽向两侧展开。下面三片错开前后，露出圆润的梢。
    const wing = new THREE.SphereGeometry(1, 16, 24)
    const root = new THREE.Color('#fff4e1'),
      tip = new THREE.Color('#b08e82'),
      tone = new THREE.Color()
    paint(wing, (i, p) => {
      const t = (1 - p.getY(i)) * 0.5
      const x = 0.338 + 0.62 * t,
        y = 0.522 - 0.095 * Math.sin(t * PI) - 0.037 * t
      p.setXYZ(i, s * x, y + s * 0.096 * p.getX(i), 0.027 - 0.076 * t ** 3 + 0.073 * p.getZ(i))
      return tone.copy(root).lerp(tip, smoothstep(t, 0.032, 1) * 0.86)
    })
    mesh(g, wing, skinMat, 'Strand')
    for (let i = 0; i < 3; i++) {
      const z = 0.028 - i * 0.028
      lock(
        g,
        '#eee0d3',
        [
          P(0.362, 0.471, z),
          P(0.495, 0.427, z),
          P(0.643 - i * 0.064, 0.333 - i * 0.019, z + 0.021),
          P(0.743 - i * 0.106, 0.228 - i * 0.01, z + 0.034),
          P(0.824 - i * 0.136, [0.196, 0.167, 0.192][i], z + 0.037),
        ],
        0.072 - i * 0.006,
        0.94,
        '#bd9b8c',
        'round',
      )
      lock(
        g,
        snow,
        [
          P(0.275, 0.583, 0.103),
          P(0.443, 0.533 - i * 0.041, 0.131),
          P(0.553 - i * 0.029, 0.471 - i * 0.048, 0.128),
          P(0.713 - i * 0.087, 0.436 - i * 0.053, 0.094),
        ],
        0.054 - i * 0.005,
        0.94,
        '#edddcd',
      )
    }
    for (let i = 0; i < 2; i++) {
      lock(
        g,
        cream,
        [P(0.282, 0.529 - i * 0.04, 0.211), P(0.355, 0.587 - i * 0.047, 0.201), P(0.454, 0.591 - i * 0.049, 0.164)],
        0.016,
        0.92,
        '#d9bda9',
      )
      lock(
        g,
        snow,
        [
          P(0.337, 0.315, 0.231),
          P(0.413, 0.252 - i * 0.043, 0.211),
          P(0.472, 0.26 - i * 0.074, 0.182),
          P(0.52 - i * 0.019, 0.314 - i * 0.104, 0.143),
        ],
        0.052,
        0.84,
        '#eedaca',
      )
    }
    // 金环略朝前倾，顶部扣在羽毛上的铆钉，底部和流苏共用一枚金珠。
    const charm = group(g, s * 0.673, 0.259, 0.147, s * 0.5)
    const ring = form(charm, hoop, '#efb757', 0, 0, 0, 1, 1, 1, -0.28)
    ring.userData.noOutline = true
    ball(charm, '#cb8743', 0, 0.065, -0.031, 0.038, 0.036, 0.081)
    ball(charm, '#ffe28e', 0, 0.065, -0.004, 0.032)
    ball(charm, '#b27741', 0, -0.066, 0.019, 0.096)
    ball(charm, '#ffcf6b', 0, -0.06, 0.036, 0.079)
    ball(charm, snow, -0.013, -0.047, 0.07, 0.023)
    ball(charm, '#d19b52', 0, -0.119, 0.018, 0.044)
    for (let i = -1; i <= 1; i++) {
      lock(
        charm,
        cream,
        [
          P(0, -0.127, 0.019),
          P(-0.013 + i * 0.019, -0.175, 0.018 - i * 0.012),
          P(-0.05 + i * 0.027, -0.212 - i * 0.013, 0.009),
          P(-0.098 + i * 0.028, -0.21 - i * 0.024, 0.008),
        ],
        0.029,
        1.03,
        '#e9d8c4',
        'round',
      )
    }
    lock(
      g,
      snow,
      s < 0
        ? [P(0.01, 0.632, 0.085), P(0.053, 0.749, 0.11), P(-0.011, 0.894, 0.078)]
        : [P(0.006, 0.625, 0.081), P(0.074, 0.737, 0.058), P(0.192, 0.758, 0.043)],
      0.071,
      0.88,
    )
  }
}

function baseballCap(g, hair, light) {
  const hat = group(g, 0, 0.575, 0.004, 0.071)
  hat.rotation.z = -0.063
  hat.rotation.x = -0.018
  const rise = 0.261
  // 帽前是同心的球面裁片，字标和拼缝随弧度延展。
  function panel(color, a, b, h0, h1, scale) {
    const m = form(
      hat,
      new THREE.SphereGeometry(1, 32, 15, half + a, b - a, h0, h1 - h0),
      color,
      0,
      0,
      0,
      0.551 * scale,
      rise * scale,
      0.517 * scale,
    )
    m.userData.noOutline = true
    return m
  }
  panel('#c0dcff', -PI, PI, 0, 1.632, 1)
  panel('#f5f8ff', -0.81, 0.81, 0, 1.632, 1.006)
  panel('#83aade', -PI, PI, 1.581, 1.636, 1.01)
  const print = texture(480, 208, c => {
    c.font = 'italic bold 164px "Segoe Script", Georgia, serif'
    c.fillStyle = '#416da4'
    c.textAlign = 'center'
    c.fillText('Arle', 240, 163, 442)
  })
  const badge = new THREE.MeshBasicMaterial({ map: print, transparent: true, depthWrite: false, toneMapped: false })
  panel(badge, -0.387, 0.387, 0.793, 1.479, 1.016).name = 'Arle'
  for (const meridian of [-2.39, -0.81, 0.81, 2.39]) {
    const seam = []
    for (let i = 0; i <= 14; i++) {
      const a = (i * 1.59) / 14
      seam.push([
        0.554 * Math.sin(meridian) * Math.sin(a),
        (rise + 0.002) * Math.cos(a),
        0.52 * Math.cos(meridian) * Math.sin(a),
      ])
    }
    lock(hat, '#7ca5d6', seam, 0.0045, 1, undefined, false)
  }
  // 帽檐的根部沿帽圈走，前缘中央上挑、两翼下弯。上下两面在深蓝包边处合拢。
  const visor = new THREE.SphereGeometry(1, 24, 48)
  const { uv } = visor.attributes
  const pale = new THREE.Color('#ecf6ff'),
    navy = new THREE.Color('#4877b7'),
    tint = new THREE.Color()
  paint(visor, (i, p) => {
    const u = 1 - 2 * uv.getY(i),
      a = tau * uv.getX(i)
    const span = Math.cos(half * u) ** 0.49
    const reach = 0.5 * (1 + Math.cos(a)) * span
    p.setXYZ(
      i,
      0.551 * Math.sin(1.054 * u) + 0.054 * u * reach,
      -0.003 + 0.016 * Math.sin(a) * span + reach * (0.016 - 0.124 * u * u),
      0.517 * Math.cos(1.054 * u) + 0.197 * reach - 0.024,
    )
    return tint.copy(navy).lerp(pale, smoothstep(Math.sin(a), 0.13, 0.38))
  })
  mesh(hat, visor, skinMat, 'Visor').userData.noOutline = true
  soft(hat, '#7097c7', 0, -0.009, -0.514, 0.233, 0.05, 0.026)
  for (let i = -2; i <= 2; i++) ball(hat, '#dbeaff', i * 0.042, -0.009, -0.53, 0.015)
  ball(hat, '#79a7df', 0, rise, 0, 0.08, 0.032, 0.08)
  const tie = group(hat, -0.445, 0.023, -0.291, -0.27)
  ball(tie, '#fff8e5', 0, 0, 0, 0.099, 0.093, 0.088)
  for (const [lift, x, y] of [
    [0.128, -0.197, 0.099],
    [0.079, -0.249, 0.021],
    [0.045, -0.172, -0.063],
  ]) {
    lock(
      tie,
      hair,
      [
        [-0.013, 0.014, 0],
        [-0.069, lift * 0.88, 0.021],
        [-0.138, lift, 0.048],
        [x, y, 0.102],
      ],
      0.035,
      0.78,
      light,
    )
  }
}

function horns(g, hair, light) {
  const base = new THREE.Color('#34202b'),
    tip = new THREE.Color('#654752'),
    glint = new THREE.Color('#a99799')
  const tint = new THREE.Color(),
    center = vec()
  for (const s of sides) {
    const left = s < 0
    const points = left
      ? [
          [-0.22, 0.65, 0.105],
          [-0.394, 0.749, 0.117],
          [-0.409, 0.809, 0.101],
          [-0.354, 0.908, 0.067],
          [-0.323, 0.996, 0.028],
        ]
      : [
          [0.215, 0.654, 0.114],
          [0.436, 0.796, 0.109],
          [0.429, 0.868, 0.092],
          [0.312, 0.948, 0.079],
          [0.164, 1.028, 0.043],
          [0.13, 1.123, 0.001],
        ]
    // 棱光随角一起收尖，每截按弧长递减，弯折处也不会出现分离的亮线。
    const path = new THREE.CatmullRomCurve3(points.map(p => vec(...p)))
    const horn = new THREE.TubeGeometry(path, 28, 1, 16, false)
    const { uv, normal } = horn.attributes
    paint(horn, (i, p) => {
      const t = uv.getX(i),
        w = (0.063 - 0.025 * t) * (1 - smoothstep(t, 0.74, 1)) ** 0.51
      path.getPointAt(t, center)
      const x = normal.getX(i),
        y = normal.getY(i),
        z = normal.getZ(i)
      const sheen = Math.max(0, -0.24 * x + 0.56 * y + 0.79 * z) ** 9
      p.setXYZ(i, center.x + w * x, center.y + w * y, center.z + w * z)
      return tint
        .copy(base)
        .lerp(tip, t)
        .lerp(glint, sheen * 0.69)
    })
    const piece = mesh(g, horn, skinMat, 'Horn')
    piece.userData.noOutline = true
    piece.userData.fold = 'horn'
    if (!left)
      lock(
        g,
        '#49313e',
        [
          [0.271, 0.951, 0.075],
          [0.273, 1.014, 0.046],
          [0.307, 1.064, 0.032],
        ],
        0.025,
        0.95,
        '#79585e',
      ).userData.fold = 'horn'
    soft(g, '#a0214e', s * 0.578, 0.257, 0.243, 0.045, 0.031, 0.065, 0, 0, s * 0.13)
  }
  lock(
    g,
    hair,
    [
      [0, 0.707, 0.141],
      [0.017, 0.825, 0.129],
      [0.098, 0.845, 0.11],
      [0.181, 0.72, 0.062],
    ],
    0.031,
    0.94,
  )
  lock(
    g,
    '#bc3450',
    [
      [0.491, 0.392, 0.263],
      [0.481, 0.31, 0.343],
      [0.452, 0.182, 0.365],
      [0.41, 0.103, 0.374],
    ],
    0.06,
    0.72,
    hair,
  )
  for (let i = 0; i < 5; i++) {
    const x = 0.47 - 0.008 * i,
      y = 0.301 - 0.037 * i,
      z = 0.341 + 0.009 * i,
      s = i % 2 ? 1 : -1
    lock(
      g,
      i % 2 ? hair : '#ce3855',
      [
        [x - 0.024 * s, y + 0.047, z - 0.016],
        [x + 0.022 * s, y + 0.025, z],
        [x + 0.023 * s, y, z + 0.013],
        [x - 0.025 * s, y - 0.046, z + 0.019],
      ],
      0.037,
      0.88,
      i % 2 ? '#f87e77' : hair,
      'round',
    )
  }
  lock(
    g,
    hair,
    [
      [0.446, 0.154, 0.369],
      [0.419, 0.093, 0.395],
      [0.446, 0.048, 0.39],
    ],
    0.041,
    0.8,
    light,
  )
  const pin = group(g, 0.457, 0.321, 0.393, 0.423)
  flower(pin, 0, 0, 0, 0.066, '#269982')
  ball(pin, '#abf4db', 0, 0, 0.034, 0.032)
  ball(pin, '#fff9ea', -0.006, 0.007, 0.048, 0.011)
}

function beret(g) {
  // 帽围循发冠的斜截面，呢料、包边和窄金线使用连续截面。
  const rings = [
    [1, 0, cream],
    [0.988, 0.237, cream],
    [0.952, 0.463, cream],
    [0.884, 0.668, cream],
    [0.782, 0.843, cream],
    [0.654, 0.964, cream],
    [0.501, 1.039, cream],
    [0.373, 1.074, '#fff6ec'],
    [0.264, 1.07, '#f3e7dc'],
    [0.196, 1.049, '#eadbce'],
    [0.162, 1.033, '#e3cabe'],
    [0.158, 1.03, '#87533e'],
    [0.114, 1.028, '#7d473b'],
    [0.108, 1.032, '#ebae53'],
    [0.06, 1.035, '#ffe198'],
    [0.049, 1.029, '#ffcc6f'],
    [0.044, 1.025, '#754338'],
    [0.005, 1.022, '#572f2d'],
    [-0.009, 1.021, '#572f2d'],
    [-0.009, 0.937, '#502734'],
  ]
  const segments = 64
  const cloth = new THREE.CylinderGeometry(1, 1, 1, segments, rings.length - 1, true)
  // 帽布没有贴图接缝。首末列共用一个顶点，避免正后方留下竖向明暗线。
  for (let i = 0; i < cloth.index.count; i++) {
    const k = cloth.index.getX(i)
    if (k % (segments + 1) === segments) cloth.index.setX(i, k - segments)
  }
  const uv = cloth.attributes.uv,
    tint = new THREE.Color()
  paint(cloth, (i, p) => {
    const [height, width, color] = rings[Math.round((1 - uv.getY(i)) * (rings.length - 1))]
    const a = tau * uv.getX(i) - PI,
      x = Math.sin(a),
      z = Math.cos(a)
    // 前高后低。帽顶留在叠放中轴上，金边绕过侧发向耳后收拢。
    const y = 0.572 + 0.115 * x + 0.092 * z
    const r = radius(a, 2.45) * (1 - ((y - 0.341) / 0.411) ** 2.85) ** (1 / 2.85)
    const drape = Math.sin(PI * height)
    p.setXYZ(
      i,
      (0.553 * r * x - 0.021 * Math.max(0, -x)) * width - 0.038 * drape,
      lerp(y, 0.816, height) + 0.009 * drape * Math.cos(3 * a - 0.5),
      (0.488 * r * z + 0.026 * Math.max(0, z)) * width - 0.04 * drape,
    )
    return tint.set(color)
  })
  mesh(g, cloth, skinMat, 'Beret')
  const knot = group(g, -0.439, 0.47, 0.357, -0.72)
  const ribbon = '#eb1534'
  for (const loop of [
    [
      [0, 0, 0],
      [-0.089, -0.006, 0.016],
      [-0.168, -0.046, 0.019],
      [-0.171, -0.089, 0.019],
      [-0.098, -0.087, 0.021],
      [0, 0, 0.023],
    ],
    [
      [0, 0, 0],
      [0.073, -0.011, 0.014],
      [0.112, -0.071, 0.016],
      [0.098, -0.106, 0.02],
      [0.049, -0.084, 0.024],
      [0, 0, 0.021],
    ],
  ])
    lock(knot, ribbon, loop, 0.012, 0.65, '#c20a2d', false)
  lock(
    knot,
    ribbon,
    [
      [0, 0, 0],
      [-0.053, -0.12, 0.021],
      [-0.156, -0.248, -0.014],
      [-0.223, -0.335, -0.065],
    ],
    0.016,
    0.49,
    '#b80629',
    false,
  )
  lock(
    knot,
    ribbon,
    [
      [0, 0, 0],
      [0.012, -0.12, 0.037],
      [-0.037, -0.257, 0.025],
      [-0.06, -0.404, -0.01],
    ],
    0.014,
    0.55,
    '#c10b2c',
    false,
  )
  ball(knot, '#d90b2b', 0, 0, 0.025, 0.064, 0.058, 0.045)
  ball(knot, '#ff7875', -0.009, 0.008, 0.046, 0.016, 0.012, 0.007)
}
// 粉蓝共用一根螺旋截面，颜色沿截面旋转，侧视不会有两股相交形成的碎斑。
function ponytail(g, hair, light) {
  const sky = new THREE.Color(light),
    pink = new THREE.Color(hair),
    lilac = new THREE.Color('#9259ac')
  // 额卷、尾卷各按弯曲半径收细。只让色带扭转，内弯的截面不会翻折。
  function curl(points, depth, twist) {
    const path = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => vec(x, y, z)))
    const widths = new THREE.CubicInterpolant(
      points.map((_, i) => i),
      points.map(p => p[3]),
      1,
    )
    const rows = (points.length > 20 ? 3 : 5) * (points.length - 1),
      steps = 24
    const pos = [],
      rgb = [],
      idx = [],
      tone = new THREE.Color(),
      p = vec(),
      n = vec()
    let prev = 0
    for (let j = 0; j <= rows; j++) {
      const t = j / rows,
        start = pos.length / 3,
        r = widths.evaluate(t * (points.length - 1))[0]
      path.getPoint(t, p)
      path.getTangent(t, n)
      n.set(n.y, -n.x, 0).normalize()
      for (let k = 0; k < (j === 0 || j === rows ? 1 : steps); k++) {
        const a = (tau * k) / steps,
          turn = a + twist(t)
        const w = r * (1 - 0.036 * Math.cos(2 * turn)),
          d = w * Math.cos(a)
        pos.push(p.x + n.x * d, p.y + n.y * d, p.z + w * depth * Math.sin(a))
        const stripe = Math.sin(turn)
        tone
          .copy(lilac)
          .lerp(stripe > 0 ? sky : pink, smoothstep(Math.abs(stripe), 0, 0.41))
          .multiplyScalar(1 - 0.096 * Math.cos(2 * turn) + 0.046 * Math.sin(6 * turn))
        rgb.push(tone.r, tone.g, tone.b)
      }
      for (let k = 0; j && k < steps; k++) {
        const u = (k + 1) % steps
        if (j > 1) idx.push(prev + k, j === rows ? start : start + k, prev + u)
        if (j < rows) idx.push(j === 1 ? prev : prev + u, start + k, start + u)
      }
      prev = start
    }
    const geo = new THREE.BufferGeometry()
    geo.setIndex(idx)
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3))
    geo.computeVertexNormals()
    return mesh(g, geo, skinMat, 'Strand')
  }
  const tail = [
    [0.027, 0.695, 0.06, 0],
    [-0.123, 0.836, 0.015, 0.108],
    [-0.328, 0.911, -0.082, 0.135],
    [-0.534, 0.817, -0.161, 0.149],
    [-0.626, 0.624, -0.174, 0.142],
    [-0.613, 0.418, -0.118, 0.117],
  ]
  for (let i = 0; i <= 21; i++) {
    const a = (i * PI) / 8,
      r = 0.137 * Math.exp(-0.166 * a)
    tail.push([
      -0.759 + r * Math.cos(a),
      0.28 - r * Math.sin(a),
      -0.064 + 0.034 * a,
      r * 0.67 * (1 - smoothstep(i, 16, 21)),
    ])
  }
  curl(tail, 1, t => 0.38 + 1.21 * smoothstep(t, 0, 0.19) + 4.93 * smoothstep(t, 0.21, 0.93)).userData.fold = 'tail'
  const fringe = curl(
    [
      [-0.018, 0.725, 0.186, 0],
      [0.047, 0.692, 0.354, 0.079],
      [0.14, 0.614, 0.48, 0.089],
      [0.182, 0.522, 0.504, 0.088],
      [0.159, 0.434, 0.526, 0.082],
      [0.091, 0.387, 0.536, 0.073],
      [0.018, 0.396, 0.545, 0.059],
      [-0.021, 0.447, 0.553, 0.046],
      [-0.013, 0.498, 0.565, 0.029],
      [0.022, 0.519, 0.569, 0.014],
      [0.051, 0.505, 0.572, 0],
    ],
    0.72,
    t => -1.07 - 0.46 * Math.cos(t * tau),
  )
  fringe.userData.sheen = true
  fringe.userData.noOutline = true
  const ribbon = bow(g, 0.013, 0.787, 0.22, 0.587, '#212237', gold, -0.107)
  ribbon.rotation.x = -0.18
  ball(ribbon, '#2e3044', 0, 0, 0.165, 0.18, 0.21, 0.098)
  for (const s of sides) {
    lock(
      ribbon,
      '#444762',
      [
        [s * 0.063, 0, 0.082],
        [s * 0.16, 0.025, 0.082],
        [s * 0.302, 0.118, 0.082],
      ],
      0.028,
      0.41,
    )
    lock(
      ribbon,
      '#121525',
      [
        [s * 0.082, 0, 0.083],
        [s * 0.22, -0.036, 0.083],
        [s * 0.306, -0.076, 0.083],
      ],
      0.025,
      0.41,
    )
    lock(
      g,
      hair,
      [
        [s * 0.371, 0.391, 0.329],
        [s * 0.393, 0.297, 0.398],
        [s * 0.375, 0.237, 0.417],
        [s * 0.329, 0.219, 0.423],
        [s * 0.279, 0.234, 0.414],
      ],
      0.059,
      0.78,
      '#b988eb',
    )
    ball(g, '#df954a', s * 0.383, 0.347, 0.432, 0.073)
    ball(g, '#ffed9d', s * 0.383 - 0.011, 0.362, 0.461, 0.02)
  }
  ribbon.traverse(m => {
    m.userData.fold = 'bow'
  })
}

function headgear(g, spec) {
  const { id, hairColor: hair, hairSecondary: light } = spec
  if (id === 'abu') ears(g)
  if (id === 'rover-f') {
    const pin = group(g, 0.305, 0.521, 0.428)
    pin.rotation.set(-0.337, 0.46, 0.284, 'YXZ')
    for (const s of sides) rod(pin, gold, -0.129, s * 0.019, -0.013, -0.009, s * 0.019, 0, 0.006)
    star(pin, 0, 0, -0.002, 0.057)
    star(pin, 0, 0, 0.006, 0.031, '#fff7c5')
    for (const s of sides) {
      const earring = group(g, 0.436 * s, 0.226, 0.364, 0.43 * s)
      ball(earring, gold, 0, 0, -0.008, 0.024, 0.022, 0.037)
      for (const side of sides) rod(earring, gold, 0, 0, 0, 0.026 * side, -0.048, 0, 0.005)
      rod(earring, '#fce7a5', -0.029, -0.048, 0, 0.029, -0.048, 0, 0.005)
    }
    const ribbon = bow(g, 0.336, 0.615, -0.342, 0.653, '#40495f', '#96a4bc', -0.41)
    ribbon.rotation.y = PI - 0.636
    // 蝴蝶结系在耳后，正面只能看到外侧布翼的背面，格纹要延伸到两面。
    for (const s of sides) {
      const wing = group(ribbon, 0.26 * s, 0, 0)
      wing.rotation.z = s * 0.18
      soft(wing, '#94a1bb', 0.139 * s, 0, -0.084, 0.035, 0.37, 0.014)
      soft(wing, '#8894ab', 0.091 * s, 0, -0.084, 0.014, 0.344, 0.014)
      for (const face of sides) {
        soft(wing, '#283449', -0.029 * s, 0, face * 0.084, 0.045, 0.265, 0.013)
        soft(wing, '#79869e', 0.009 * s, 0.053, face * 0.088, 0.439, 0.039, 0.02)
        soft(wing, '#222e46', 0.009 * s, -0.015, face * 0.088, 0.439, 0.021, 0.02)
      }
    }
  }
  if (id === 'cart') baseballCap(g, '#f1d2a7', '#ffecce')
  if (id === 'summer') horns(g, hair, light)
  if (id === 'changli') {
    ball(g, '#c25860', 0.022, 0.761, -0.076, 0.197, 0.167, 0.204)
    lock(
      g,
      hair,
      [
        [-0.099, 0.715, -0.098],
        [-0.071, 0.792, -0.103],
        [0.037, 0.824, -0.109],
        [0.119, 0.749, -0.093],
      ],
      0.047,
      0.97,
      '#e36d72',
    )
    lock(
      g,
      '#e27675',
      [
        [0.101, 0.704, -0.088],
        [0.074, 0.784, -0.032],
        [-0.004, 0.813, -0.01],
        [-0.12, 0.737, 0.023],
      ],
      0.042,
      0.93,
      hair,
    )
    lock(
      g,
      hair,
      [
        [0.04, 0.74, 0.054],
        [-0.014, 0.784, 0.065],
        [-0.072, 0.797, 0.044],
        [-0.144, 0.783, 0.034],
      ],
      0.013,
      0.85,
    )
    glasses(g)
    for (const s of sides) {
      ball(g, '#a6362a', s * 0.446, 0.283, 0.368, 0.077)
      ball(g, '#ffc891', s * 0.446 - 0.009, 0.294, 0.401, 0.016)
      ball(g, gold, s * 0.446, 0.245, 0.369, 0.046)
      for (let j = -1; j <= 1; j++)
        lock(
          g,
          '#fff9f2',
          [
            [s * 0.446, 0.24, 0.37],
            [s * (0.453 + j * 0.013), 0.154, 0.39],
            [s * (0.465 + j * 0.022), 0.099, 0.39],
            [s * (0.449 + j * 0.036), 0.051 + 0.015 * j, 0.375],
          ],
          0.025,
          0.9,
          '#fbe3e2',
        )
    }
  }
  if (id === 'chisa') beret(g)
  if (id === 'roccia') ponytail(g, hair, light)
  if (id === 'verina') {
    headband(g, cream, 0.031)
    lock(
      g,
      hair,
      [
        [0.412, 0.365, 0.067],
        [0.518, 0.239, 0.122],
        [0.585, 0.129, 0.165],
        [0.561, 0.073, 0.215],
        [0.483, 0.067, 0.265],
      ],
      0.082,
      0.97,
      light,
    )
    lock(
      g,
      hair,
      [
        [0.499, 0.261, 0.131],
        [0.529, 0.172, 0.23],
        [0.508, 0.116, 0.254],
        [0.446, 0.109, 0.266],
      ],
      0.051,
      0.74,
      light,
    )
    const tie = group(g, 0.541, 0.241, 0.261, 0.55)
    ball(tie, '#668e78', 0, 0, -0.041, 0.1, 0.083, 0.103)
    flower(tie, 0, 0, 0, 0.059, '#a9d5b7')
    const sprout = group(g, -0.309, 0.675, 0.298, -0.38)
    for (const s of sides) {
      const leaf = group(sprout)
      leaf.rotation.z = s < 0 ? 1.442 : -0.177
      const blade = new THREE.SphereGeometry(1, 18, 16),
        uv = blade.attributes.uv
      const tone = new THREE.Color(),
        base = new THREE.Color(s < 0 ? '#32994e' : '#8ec358')
      const tip = new THREE.Color(s < 0 ? '#84f751' : '#f8ffdf')
      paint(blade, (i, p) => {
        const v = uv.getY(i),
          a = tau * uv.getX(i) - PI
        const open = Math.sin(PI * v) ** 0.59 * (0.61 + 0.62 * v)
        p.setXYZ(i, 0.084 * open * Math.sin(a), 0.255 * v, 0.032 * Math.sin(2.2 * v) + 0.033 * open * Math.cos(a))
        return tone
          .copy(base)
          .lerp(tip, smoothstep(v, 0, 0.95))
          .multiplyScalar(0.88 + 0.12 * Math.cos(a))
      })
      mesh(leaf, blade, new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.91 }), 'Leaf')
      lock(
        leaf,
        '#d7ffa2',
        [
          [0, 0.01, 0.009],
          [0, 0.083, 0.046],
          [0, 0.153, 0.063],
          [0, 0.212, 0.056],
        ],
        0.005,
        1,
      )
      ball(leaf, '#f8ffe8', -0.022, 0.161, 0.061, 0.026)
      ball(leaf, '#efffda', -0.038, 0.13, 0.051, 0.014)
    }
    ball(sprout, '#537f63', 0, 0, 0, 0.074, 0.071, 0.076)
    ball(sprout, '#e0efbf', 0, 0, 0.026, 0.062, 0.058, 0.047)
  }
  if (id === 'phoebe') {
    headband(g, '#66b2ff', 0.042)
    const pin = group(g, 0.335, 0.493, 0.417, 0.53)
    pin.rotation.x = -0.24
    pin.rotation.z = -0.407
    for (const [z, color, width] of [
      [0, '#7988a6', 0.033],
      [0.011, '#f5f9ff', 0.024],
    ]) {
      soft(pin, color, 0, 0, z, width, 0.146, 0.017)
      soft(pin, color, 0, 0.022, z, 0.111, width, 0.018)
    }
    const ribbon = bow(g, -0.481, 0.594, 0.294, 0.403, '#3878db', '#ffe195', 0.237)
    ribbon.rotation.y = -0.49
    ribbon.rotation.x = -0.095
    star(ribbon, 0, 0, 0.19, 0.11, cream)
    for (const s of sides) {
      lock(
        ribbon,
        '#8dcfff',
        [
          [0, 0, 0.089],
          [0.16 * s, 0.035, 0.089],
          [0.312 * s, 0.14, 0.089],
        ],
        0.037,
        0.31,
      )
      const end = -0.632 + 0.045 * s
      lock(
        g,
        blue,
        [
          [-0.476, 0.588, 0.278],
          [-0.558, 0.507, 0.259],
          [end + 0.044, 0.416 + 0.038 * s, 0.236],
          [end, 0.327 + 0.045 * s, 0.204],
        ],
        0.04,
        0.44,
        '#80c2f8',
      )
    }
  }
  if (id === 'buling') {
    ball(g, light, 0.35, 0.714, -0.093, 0.204, 0.185, 0.19)
    band(g, '#af7543', 0.344, 0.72, -0.084, 0.201, -0.562, 0.936)
    lock(
      g,
      hair,
      [
        [0.314, 0.722, -0.105],
        [0.423, 0.802, -0.111],
        [0.526, 0.761, -0.142],
        [0.59, 0.682, -0.152],
        [0.659, 0.677, -0.118],
        [0.708, 0.725, -0.087],
      ],
      0.084,
      0.94,
      light,
    )
    lock(
      g,
      '#f3fcff',
      [
        [0.345, 0.745, -0.069],
        [0.445, 0.808, -0.044],
        [0.528, 0.761, -0.022],
        [0.557, 0.66, -0.003],
        [0.528, 0.601, 0.008],
      ],
      0.061,
      0.82,
      light,
    )
    ball(g, '#dda34f', 0.363, 0.748, 0.016, 0.086)
    ball(g, '#fff0bf', 0.349, 0.765, 0.05, 0.027)
    headband(g, black, 0.03)
    for (const s of sides) {
      const cup = group(g, 0.569 * s, 0.356, 0.107, s * 1.209)
      soft(cup, black, 0, 0.136, 0.002, 0.109, 0.095, 0.085)
      soft(cup, gold, 0, 0.156, 0.043, 0.069, 0.029, 0.015)
      ball(cup, '#171623', 0, 0, 0, 0.306, 0.319, 0.177)
      ball(cup, gold, 0, 0, 0.071, 0.266, 0.278, 0.119)
      ball(cup, '#27283b', 0, 0, 0.107, 0.232, 0.245, 0.092)
      star(cup, 0, 0, 0.147, 0.045)
      lock(
        cup,
        '#ffe499',
        [
          [-0.069, 0, 0.143],
          [0, 0, 0.153],
          [0.069, 0, 0.143],
        ],
        0.005,
        1,
        undefined,
        false,
      )
    }
  }
}
// 只合并静态、非透明的发束和饰件。双手、贴脸曲面、帽标和叶片保持独立。
function batchDetails(details, outlines) {
  const pieces = [],
    folds = []
  let count = 0,
    indexCount = 0
  details.updateMatrixWorld(true)
  details.traverse(m => {
    if (!m.isMesh || m.material.transparent || !!m.userData.isOutline !== outlines) return
    const geo = m.geometry
    count += geo.attributes.position.count
    indexCount += geo.index?.count ?? geo.attributes.position.count
    pieces.push(m)
  })
  if (!count) return
  const positions = new Float32Array(3 * count)
  const normals = outlines ? null : new Float32Array(3 * count)
  const colors = outlines ? null : new Float32Array(3 * count)
  const sheen = outlines ? null : new Float32Array(2 * count)
  const indices = count > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount)
  let offset = 0,
    cursor = 0
  const v = vec(),
    n = new THREE.Matrix3()
  for (const m of pieces) {
    const {
      index,
      attributes: { position, normal, color },
    } = m.geometry
    const fold = (outlines ? m.parent : m).userData.fold
    if (fold) folds.push({ start: offset / 3, end: offset / 3 + position.count, fold })
    n.getNormalMatrix(m.matrixWorld)
    for (let i = 0; i < (index?.count ?? position.count); i++) {
      indices[cursor++] = offset / 3 + (index ? index.getX(i) : i)
    }
    for (let k = 0; k < position.count; k++) {
      v.fromBufferAttribute(position, k).applyMatrix4(m.matrixWorld).toArray(positions, offset)
      if (m.userData.sheen && !outlines) {
        const u = Math.atan2(v.x, Math.abs(v.z)) / PI + 0.5
        const y = v.y + 0.025 * v.x * v.x
        sheen[(offset / 3) * 2] = u
        sheen[(offset / 3) * 2 + 1] = clamp((y - 0.408) / 0.296, 0, 1)
      }
      if (!outlines) {
        const height = v.y
        v.fromBufferAttribute(normal, k).applyNormalMatrix(n).toArray(normals, offset)
        if (color) v.fromBufferAttribute(color, k).toArray(colors, offset)
        else m.material.color.toArray(colors, offset)
        // 晴天顶光下保留浅金和银发的局部层次。
        const brightest = Math.max(colors[offset], colors[offset + 1], colors[offset + 2])
        const shade = 1 - 0.276 * smoothstep(height, 0.28, 0.79) * smoothstep(brightest, 0.56, 0.95)
        for (let k = 0; k < 3; k++) colors[offset + k] *= shade
      }
      offset += 3
    }
    m.removeFromParent()
  }
  const geo = new THREE.BufferGeometry()
  geo.setIndex(new THREE.BufferAttribute(indices, 1))
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  if (folds.length) geo.userData.folds = folds
  if (outlines) {
    const shell = mesh(details, geo, pieces[0].material, 'ToonOutline')
    shell.userData.isOutline = true
  } else {
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(sheen, 2))
    mesh(details, geo, strandMaterial, 'HairAndHeadgear')
  }
}

function makeArt(spec, faceMat, outline) {
  const artRoot = group()
  artRoot.name = 'Tuanzi_' + spec.id
  head(artRoot, spec, faceMat)
  const details = group(artRoot)
  details.name = 'Crown'
  hair(details, spec)
  headgear(details, spec)
  if (outline) {
    artRoot.updateMatrixWorld(true)
    const size = vec()
    details.traverse(m => {
      if (!m.isMesh || m.name === 'HairCap' || m.name === 'Strand') return
      m.getWorldScale(size)
      const broad = Math.max(size.x, size.y, size.z) >= 0.315 && Math.min(size.x, size.y, size.z) >= 0.08
      m.userData.noOutline ||= !broad || m.name === 'Star'
    })
    addToonOutline(artRoot, { color: '#42363d', thickness: 0.0044 })
    const softInk = new THREE.MeshBasicMaterial({ color: '#9f6260', side: THREE.BackSide })
    for (const name of ['Body', 'LeftArm', 'RightArm']) {
      artRoot.getObjectByName(name).getObjectByName('ToonOutline').material = softInk
    }
    const ink = artRoot.getObjectByName('Body').getObjectByName('ToonOutline').geometry
    const p = ink.attributes.position
    for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) p.setY(i, 0)
    ink.computeBoundingBox()
    ink.computeBoundingSphere()
    batchDetails(details, true)
  }
  batchDetails(details, false)
  return artRoot
}

// 叠放时，软发梢和发饰受压让出平缓的支撑面。只改本实例的临时副本；
// 拆下还原原网格，导入模型始终使用作者自己的 HeadTopSocket。
function pressCrown(art, id) {
  const crown = art.getObjectByName('Crown')
  const top = { abu: 0.68, cart: 0.825, chisa: 0.8 }[id] ?? 0.746
  const flex = ['verina', 'buling', 'rover-f'].includes(id)
  const original = new Map()
  crown.updateWorldMatrix(true, true)
  const inverse = crown.matrixWorld.clone().invert()
  const v = vec()
  crown.traverse(m => {
    if (!m.isMesh) return
    const intoCrown = new THREE.Matrix4().multiplyMatrices(inverse, m.matrixWorld)
    const intoMesh = intoCrown.clone().invert()
    const p = m.geometry.attributes.position
    // 只让高饰件沿各自的根部弯曲，不挤压下方的整片发冠。
    let pressed
    for (const { start, end, fold } of m.geometry.userData.folds ?? []) {
      pressed ??= m.geometry.clone()
      for (let i = start; i < end; i++) {
        v.fromBufferAttribute(p, i)
        if (fold === 'horn') {
          const rise = v.y - 0.65
          v.x += Math.sign(v.x) * (0.106 + 0.661 * rise)
          v.y = 0.581 + 0.411 * rise + 0.721 * (v.z - 0.105)
          v.z = 0.105 - 0.728 * rise + 0.501 * (v.z - 0.105)
        } else if (fold === 'tail') {
          const rise = Math.max(0, v.y - 0.392)
          v.x -= rise * 0.403
          v.y -= rise * 0.477
        } else {
          v.x -= 0.134
          v.y = 0.625 + 0.644 * (v.y - 0.787)
          v.z += 0.252 + 0.314 * v.x
        }
        pressed.attributes.position.setXYZ(i, v.x, v.y, v.z)
      }
    }
    const posed = pressed?.attributes.position ?? p
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(posed, i).applyMatrix4(intoCrown)
      // 两侧的发饰顺势垂下，只有中心发冠托住上层团子。
      const side = flex ? smoothstep(Math.abs(v.x), 0.139, 0.449) : 0
      const bend = 0.006 + 0.229 * side
      const h = v.y - top + bend + 0.012 * side
      if (h <= 0) continue
      pressed ??= m.geometry.clone()
      const drop = h >= 2 * bend ? h - bend : (h * h) / (4 * bend)
      v.y -= drop
      v.x *= 1 + 0.88 * drop
      v.applyMatrix4(intoMesh)
      pressed.attributes.position.setXYZ(i, v.x, v.y, v.z)
    }
    if (!pressed) return
    original.set(m, m.geometry)
    pressed.computeVertexNormals()
    pressed.computeBoundingBox()
    pressed.computeBoundingSphere()
    m.geometry = pressed
  })
  return () => {
    for (const [m, geo] of original) {
      m.geometry.dispose()
      m.geometry = geo
    }
  }
}

function localTop(holder, model) {
  const hook = model.getObjectByName('HeadTopSocket')
  if (hook) return holder.worldToLocal(hook.getWorldPosition(vec()))
  model.updateWorldMatrix(true, true)
  const inverse = holder.matrixWorld.clone().invert(),
    matrix = new THREE.Matrix4()
  let y = 0
  const point = vec()
  model.traverse(node => {
    if (!node.isMesh) return
    const p = node.geometry.attributes.position
    matrix.multiplyMatrices(inverse, node.matrixWorld)
    for (let i = 0; i < p.count; i++) y = Math.max(y, point.fromBufferAttribute(p, i).applyMatrix4(matrix).y)
  })
  return vec(0, y || 0.68, 0)
}

export function createTuanzi(charSpec, { assetRegistry = null, outline = true, showMarker = false } = {}) {
  const root = new THREE.Group(),
    bodyPivot = group(root)
  root.name = charSpec.id
  bodyPivot.name = 'BodyPivot'
  const headTopSocket = new THREE.Group()
  headTopSocket.name = 'HeadTopSocket'
  bodyPivot.add(headTopSocket)
  const holder = group(bodyPivot)
  const shade = shadow(root, 0, 0, 1.43, 1.28)
  const marker = showMarker
    ? form(headTopSocket, new THREE.OctahedronGeometry(0.077), '!#36cfe1', 0, 0.177, 0, 1, 1.5, 1)
    : null
  if (marker) marker.name = 'PlayerMarker'
  const haloMat = new THREE.MeshBasicMaterial({
    color: '#85fff7',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const halo = ball(bodyPivot, haloMat, 0, 0.382, 0, 0)
  halo.visible = false

  const faceMat = createFaceMaterial(charSpec)
  let expression = EXPRESSIONS.includes(charSpec.defaultExpression) ? charSpec.defaultExpression : 'idle'
  let blink = false
  // 只保留当前神态的睁眼和闭眼贴图，连续试表情也不会累积十张大画布。
  let eyesOpen = faceMat.map,
    eyesShut
  function refreshFace() {
    if (blink) eyesShut ??= createFaceTexture(charSpec, expression, { blink })
    faceMat.map = blink ? eyesShut : eyesOpen
    // glTF 导出时 V 轴已翻转，SphereGeometry 则保持 Three.js 原生 UV。
    faceMat.map.repeat.y = active && active !== art ? -1 : 1
    faceMat.map.offset.y = active && active !== art ? 1 : 0
  }
  function setExpression(expr) {
    if (expr === expression || !EXPRESSIONS.includes(expr)) return
    eyesOpen.dispose()
    eyesShut?.dispose()
    eyesShut = null
    expression = expr
    eyesOpen = createFaceTexture(charSpec, expression)
    refreshFace()
  }
  let art,
    active,
    arms = [],
    manual
  function buildProceduralGroup() {
    art ??= makeArt(charSpec, faceMat, outline)
    return art
  }
  function bindModel(model) {
    if (model === active) return
    active = model
    refreshFace()
    headTopSocket.position.copy(localTop(holder, model))
    arms = ['LeftArm', 'RightArm'].map(name => {
      const arm = model.getObjectByName(name)
      if (!arm) return null
      const rest = (arm.userData.tuanziRest ??= { position: arm.position.clone(), rotation: arm.rotation.clone() })
      return { arm, ...rest }
    })
    const face = model.getObjectByName('Face')
    if (face?.isMesh) {
      face.material = faceMat
      face.castShadow = false
      face.renderOrder = 2
    }
  }
  function onUpgrade(handle) {
    manual?.removeFromParent()
    manual = null
    handle.wrapper.visible = true
    bindModel(handle.current)
  }
  const handle = assetRegistry?.mount('tuanzi:' + charSpec.id, holder, buildProceduralGroup, { onUpgrade })
  if (!handle) holder.add(buildProceduralGroup())
  bindModel(handle?.current ?? art)
  function applyGlbOverride(scene) {
    manual?.removeFromParent()
    if (handle) handle.wrapper.visible = false
    else art.removeFromParent()
    manual = scene
    holder.add(scene)
    bindModel(scene)
  }
  function resetProcedural() {
    manual?.removeFromParent()
    manual = null
    if (handle) {
      handle.restore()
      handle.wrapper.visible = true
    } else holder.add(art)
    bindModel(art)
  }
  let stacked = null,
    home = null,
    restoreCrown = null
  function stackOnTop(child) {
    child ??= null
    if (stacked === child) return
    if (child) {
      for (let p = root; p; p = p.parent) if (p === child.root) throw new Error('Cannot create a circular tuanzi stack')
    }
    if (stacked && stacked.root.parent === headTopSocket) {
      stackParents.delete(stacked.root)
      stacked.root.removeFromParent()
      home.parent?.add(stacked.root)
      stacked.root.position.copy(home.position)
      home.shadow.visible = true
    }
    if (!stacked && child) restoreCrown = pressCrown(art, charSpec.id)
    if (!child) {
      restoreCrown()
      restoreCrown = null
    }
    if (active === art) headTopSocket.position.copy(localTop(holder, art))
    stacked = child
    if (child) {
      stackParents.get(child.root)?.(null)
      stackParents.set(child.root, stackOnTop)
      home = {
        parent: child.root.parent,
        position: child.root.position.clone(),
        shadow: child.root.children.find(m => m.name === 'ContactShadow'),
      }
      headTopSocket.add(child.root)
      child.root.position.set(0, 0, 0)
      child.bodyPivot.position.y = 0
      child.bodyPivot.rotation.z = 0
      home.shadow.visible = false
    }
    if (marker) marker.visible = !child
  }
  const seed = [...charSpec.id].reduce((a, c) => a * 1.07 + c.charCodeAt(0), 0) % tau
  let step = 0,
    yaw = 0,
    facing = 0,
    nextBlink,
    blinkEnd = 0
  let lift = 0,
    spin = 0,
    stretch = 0
  function face(angle) {
    yaw = facing = angle
    bodyPivot.rotation.y = yaw + spin
  }
  function setTeleportProgress(mode, t01) {
    const t = THREE.MathUtils.clamp(t01, 0, 1)
    const p = mode === 'out' ? t : mode === 'in' ? 1 - t : 0
    const glide = p * p * (3 - 2 * p)
    const land = mode === 'in' ? Math.sin(PI * t) * Math.sin(3 * PI * t) * t : 0
    lift = glide * 0.63
    spin = (mode === 'in' ? -1 : 1) * glide * 1.04
    stretch = 0.2 * glide - land * 0.226
    halo.visible = p > 0
    halo.scale.set(p ? 1.24 : 0, p ? 0.93 : 0, p ? 1.24 : 0)
    haloMat.opacity = 0.46 * glide + 0.22 * Math.sin(PI * p)
    bodyPivot.position.y = lift
    bodyPivot.rotation.y = yaw + spin
    bodyPivot.scale.set(1 - stretch * 0.45, 1 + stretch, 1 - stretch * 0.45)
  }

  function update(t, dt, { x, y = 0, z, dx = 0, dz = 0, walking = false, lookAt = null, bounceBoost = 0 } = {}) {
    if (handle && !manual && active !== handle.current) bindModel(handle.current)
    if (root.parent?.name === 'HeadTopSocket') {
      // 已叠起的团子继承下层的起跳和回落，不在挂点上叠加第二次位移。
      walking = false
      bounceBoost = 0
    } else root.position.set(x ?? root.position.x, y, z ?? root.position.z)
    if (lookAt) {
      dx = lookAt.x - root.position.x
      dz = lookAt.z - root.position.z
    }
    if (Math.hypot(dx, dz) > 0.0001) facing = Math.atan2(dx, dz)
    yaw += Math.atan2(Math.sin(facing - yaw), Math.cos(facing - yaw)) * (1 - Math.exp(-dt * 14))
    if (walking) step += dt * 9.3
    const hop = walking ? Math.abs(Math.sin(step)) : 0
    const breathe = Math.sin(3 * t + seed)
    const jump = hop * (0.148 + 0.046 * bounceBoost)
    const squash = walking ? 0.078 * hop - 0.113 * (1 - hop) ** 4 : 0.019 * breathe
    const sy = 1 + squash + stretch
    bodyPivot.scale.set(1 / Math.sqrt(sy), sy, 1 / Math.sqrt(sy))
    bodyPivot.position.y = jump + lift + Math.max(0, bounceBoost) * 0.086
    bodyPivot.rotation.set(0, yaw + spin, 0.097 * hop * Math.cos(step), 'YXZ')
    shade.scale.set(1.43 - 0.27 * hop, 1.28 - 0.22 * hop, 1)
    const excited = expression === 'happy'
    arms.forEach((entry, i) => {
      if (!entry) return
      const { arm, position, rotation } = entry,
        side = i ? 1 : -1
      const swing = walking ? side * Math.cos(step) : 0
      const wave = excited ? 0.5 + 0.5 * Math.sin(t * 8.33 + side) : 0
      arm.position.x = position.x + side * (0.006 * breathe + 0.013 * wave)
      arm.position.y =
        position.y + 0.006 * breathe + (0.035 + 0.021 * swing) * hop + (excited ? 0.024 + 0.038 * wave : 0)
      arm.position.z = position.z + swing * 0.028 + 0.017 * wave
      arm.rotation.x = rotation.x - 0.32 * swing - 0.36 * wave
      arm.rotation.z = rotation.z + side * (0.065 * breathe + 0.24 * hop + (excited ? 0.26 + 0.33 * wave : 0))
    })
    nextBlink ??= t + 1.25 + seed * 0.41
    if (t >= nextBlink) {
      blinkEnd = t + 0.128
      nextBlink = t + 2.8 + 0.79 * Math.sin(t + seed)
    }
    const shouldBlink = t < blinkEnd
    if (blink !== shouldBlink) {
      blink = shouldBlink
      refreshFace()
    }
    if (marker) {
      marker.rotation.y = t * 2.7
      marker.position.y = 0.207 + 0.033 * Math.sin(3.8 * t)
    }
  }
  return {
    id: charSpec.id,
    spec: charSpec,
    root,
    bodyPivot,
    headTopSocket,
    setExpression,
    setTeleportProgress,
    stackOnTop,
    update,
    face,
    applyGlbOverride,
    resetProcedural,
  }
}

export function createWaypointRing() {
  const root = new THREE.Group()
  const rings = [0, 1].map(i => {
    const mat = new THREE.MeshBasicMaterial({
      color: i ? '#b3fffa' : '#47d8db',
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const ring = form(root, new THREE.RingGeometry(0.256, 0.285, 48), mat, 0, 0.036 + i * 0.002, 0, 1, 1, 1, -half)
    ring.renderOrder = 3
    return ring
  })
  function update(t) {
    rings.forEach((m, i) => {
      const wave = 0.5 + 0.5 * Math.sin(4 * t + PI * i)
      m.scale.setScalar(1 + i * 0.292 + 0.169 * wave)
      m.material.opacity = 0.37 + 0.54 * wave
    })
  }
  return { root, update }
}
