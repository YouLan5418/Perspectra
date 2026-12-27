import * as T from 'three'
import { group, form, soft, rod, band, cyl, ball, bud, shadow, box, seeded, PI, half, tau } from './craft.js'
import { flower, planter } from './garden.js'

const brass = '#e1aa57',
  ink = '#273e4c',
  wood = '#965536',
  paper = '#fff1ca'
function bicycle(parent, x, z) {
  const g = group(parent, x, 0, z, -0.15)
  shadow(g, 0, 0, 3.2, 1.036)
  for (const u of [-0.785, 0.785]) {
    band(g, ink, u, 0.472, 0, 1.011)
    band(g, '#e1c697', u, 0.472, 0, 0.876)
    for (let i = 0; i < 6; i++) {
      const a = (PI * i) / 6,
        x = Math.cos(a) * 0.425,
        y = Math.sin(a) * 0.425
      rod(g, '#bab9a0', u - x, 0.472 - y, 0, u + x, 0.472 + y, 0, 0.009)
    }
    cyl(g, brass, u, 0.472, 0, 0.074, 0.184, half)
  }
  const mint = '#287c81'
  const bars = [
    [-0.785, 0.472, -0.131, 0.412],
    [-0.785, 0.472, -0.266, 0.986],
    [-0.131, 0.412, -0.326, 1.132],
    [-0.284, 0.992, 0.578, 1.041],
    [-0.131, 0.412, 0.546, 0.912],
    [0.785, 0.472, 0.478, 1.273],
  ]
  for (const [a, b, u, v] of bars) rod(g, mint, a, b, 0.082, u, v, 0.083, 0.043)
  cyl(g, '#fcba6d', -0.131, 0.422, 0.122, 0.151, 0.106, half)
  rod(g, ink, -0.184, 0.266, 0.213, -0.019, 0.59, 0.213, 0.024)
  soft(g, wood, -0.356, 1.142, 0.057, 0.456, 0.112, 0.227)
  rod(g, ink, 0.478, 1.286, -0.246, 0.478, 1.286, 0.275, 0.035)
  for (const d of [-1, 1]) rod(g, wood, 0.479, 1.278, d * 0.275, 0.316, 1.302, d * 0.289, 0.042)
  rod(g, ink, -0.13, 0.398, 0, -0.21, 0.016, 0.299, 0.029)
  const basket = group(g, 0.898, 1.041, 0.027)
  form(basket, 'pot', wood, 0, 0, 0, 0.529, 0.346, 0.459)
  for (let i = 0; i < 4; i++) band(basket, brass, 0, -0.101 + i * 0.089, 0, 0.456 + i * 0.043, half)
  for (let i = 0; i < 6; i++) {
    const p = Math.cos(i * 2.39) * 0.185,
      q = Math.sin(i * 2.39) * 0.185
    rod(basket, '#4d7f52', 0, 0, 0, p, 0.356 + q * 0.45, q, 0.021)
    flower(basket, p, 0.356 + q * 0.45, q, i % 2 ? paper : '#ff926c', 0.161)
  }
}
function board(g, x, z, angle) {
  const b = group(g, x, 0, z, angle)
  shadow(b, 0, 0, 2.919, 1.297)
  for (const d of [-1, 1]) {
    soft(b, wood, d * 0.844, 1.083, 0, 0.137, 2.143, 0.169)
    soft(b, brass, d * 0.844, 0.145, 0, 0.173, 0.266, 0.205)
  }
  soft(b, wood, 0, 1.401, 0.025, 2.056, 1.425, 0.161)
  box(b, '#d5a566', 0, 1.398, 0.119, 1.901, 1.253, 0.055)
  soft(b, '#446978', 0, 2.173, 0.031, 2.291, 0.142, 0.615, -0.146)
  for (let i = 0; i < 3; i++) {
    const page = group(b, (i - 1) * 0.604, 1.429 - Math.abs(i - 1) * 0.048, 0.157)
    page.rotation.z = (i - 1) * 0.156
    box(page, i === 1 ? '#b9d6c1' : paper, 0, 0, 0, 0.546, i === 1 ? 1.02 : 0.823, 0.031)
    box(page, i === 1 ? '#326465' : '#b85943', 0, 0.245, 0.019, 0.369, 0.092, 0.022)
    cyl(page, i === 1 ? '#f4d17c' : '#81aa8d', 0, 0.02, 0.021, 0.11, 0.014, half)
    for (const h of [-0.184, -0.26]) box(page, wood, 0, h, 0.032, h > -0.2 ? 0.32 : 0.222, 0.027, 0.012)
    bud(page, '#b74138', 0, 0.374, 0.036, 0.068)
  }
  planter(b, -0.773, 0, 0.252, 0.746, '#e2a967', true)
}
function bridgePlants(g, r) {
  const leaf = new T.CylinderGeometry(0.5, 0.5, 1, 13, 1, false, 0.13, tau - 0.34)
  for (const [x, z] of [
    [26.459, 1.167],
    [27.021, -1.382],
    [31.243, 7.958],
    [31.5, -3.613],
    [31.353, -0.217],
    [26.583, 6.791],
  ]) {
    for (let i = 0; i < 6; i++) {
      const u = x + (r() - 0.5) * 0.964,
        v = z + (r() - 0.5) * 1.46,
        size = 0.397 + r() * 0.538
      form(g, leaf, i % 2 ? '#66995b' : '#93b551', u, -0.472 + i * 0.004, v, size, 0.031, size, 0, r() * tau)
      if (i % 4 === 0) flower(g, u, -0.38, v, i % 8 ? '#ffd0c3' : '#fff7d7', 0.231)
    }
    for (let i = 0; i < 7; i++) {
      const u = x < 29 ? 26.137 : 31.892,
        v = z + (r() - 0.5) * 1.203,
        w = u + (r() - 0.5) * 0.582
      rod(g, '#779b4e', u, -0.53, v, w, 0.116 + r() * 0.551, v + 0.164, 0.037)
      if (i % 3 === 0) bud(g, wood, w, 0.46, v + 0.154, 0.112, 0.395, 0.102)
    }
  }
}
function paperBoat(stage) {
  const boat = group(stage.scene, 0, -0.473, 0)
  const g = group(boat)
  const face = (a, b, c, col) => {
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute([...a, ...b, ...c], 3))
    geo.computeVertexNormals()
    form(g, geo, new T.MeshLambertMaterial({ side: T.DoubleSide, color: col }), 0, 0, 0, 1, 1, 1)
  }
  for (const d of [-1, 1]) {
    face([-0.424, 0.018, d * 0.191], [0.424, 0.018, d * 0.191], [0.842, 0.377, 0], d === 1 ? '#fdeed5' : '#ecb776')
    face([-0.424, 0.018, d * 0.191], [0.842, 0.377, 0], [-0.842, 0.377, 0], d === 1 ? '#fff6d9' : '#ffdfad')
    face([-0.517, 0.22, 0], [0.517, 0.22, 0], [0.023, 0.722, d * 0.056], d === 1 ? '#ee7a56' : '#ffb064')
  }
  const wake = new T.MeshBasicMaterial({ color: '#fff6de', transparent: true, opacity: 0.49, depthWrite: false })
  const ring = form(boat, new T.RingGeometry(0.47, 0.49, 37), wake, 0, 0.011, 0, 1.53, 0.742, 1, -half)
  stage.updates.push(t => {
    boat.position.x = -0.337 + 0.362 * Math.sin(0.674 * t)
    boat.position.z = 12.684 + 0.55 * Math.sin(0.516 * t + 0.614)
    boat.rotation.y = -0.361 + 0.223 * Math.sin(0.571 * t)
    g.position.y = 0.031 + 0.026 * Math.cos(1.872 * t)
    g.rotation.x = 0.081 * Math.sin(2.23 * t)
    g.rotation.z = 0.083 * Math.sin(1.913 * t)
    const f = (t * 0.527) % 1
    ring.scale.set(1.58 + f * 0.838, 0.568 + f * 0.889, 1)
    wake.opacity = 0.51 * Math.sin(PI * f)
  })
}

function streamers(stage) {
  const r = seeded(26)
  const b = group(stage.props, 8.91, 0, 1.877)
  for (const d of [-1, 1]) {
    cyl(b, wood, d * 2.111, 1.347, 0, 0.057, 2.694)
    ball(b, brass, d * 2.111, 2.722, 0, 0.173)
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute([-0.189, 0, 0, 0, -0.413, 0.077, 0.189, 0, 0], 3))
  geo.computeVertexNormals()
  const y = x => 2.175 + 0.099 * x * x
  for (let i = 0; i < 9; i++) {
    const x = (i - 4) * 0.465,
      q = x - 0.232,
      p = x + 0.232
    rod(b, '#936846', q, y(q), 0, p, y(p), 0, 0.022)
    const col = ['#f7946f', '#fff1ae', '#8fd5ac', '#ffca65'][i % 4]
    const flag = form(
      stage.scene,
      geo,
      new T.MeshLambertMaterial({ side: T.DoubleSide, color: col }),
      8.91 + x,
      y(x),
      1.877,
      1,
      1,
      1,
    )
    flag.castShadow = false
    flag.rotation.z = Math.atan(x * 0.198)
    const phase = r() * 0.38 + i * 0.811
    stage.updates.push(t => (flag.rotation.x = -0.383 + 0.218 * Math.sin(t * 2.37 + phase)))
  }
}
function drifting(stage) {
  const r = seeded(6249)
  const leaves = new T.InstancedMesh(new T.SphereGeometry(0.5, 6, 4), new T.MeshLambertMaterial(), 46)
  const dummy = new T.Object3D()
  const seeds = Array.from({ length: leaves.count }, (_, i) => {
    leaves.setColorAt(i, new T.Color(['#f3bf63', '#94c755', '#f7edaf', '#e8fdb8'][i % 4]))
    return { x: -12 + r() * 59, z: 1.5 + r() * 7.88, phase: r(), speed: 0.093 + r() * 0.083 }
  })
  leaves.frustumCulled = false
  stage.scene.add(leaves)
  stage.updates.push((t, sky) => {
    leaves.visible = sky !== 'rain'
    if (!leaves.visible) return
    for (const [i, a] of seeds.entries()) {
      const p = (t * a.speed + a.phase) % 1
      const k = Math.sin(p * PI)
      dummy.scale.set(0.139 * k, 0.024 * k, 0.259 * k)
      dummy.position.set(
        a.x + 3.622 * p + Math.sin(i + t * 2.496) * 0.187,
        3.847 * (1 - p),
        a.z + 0.411 * Math.sin(i + t * 1.77),
      )
      dummy.rotation.set(-p * 4.516, i + t * 1.62, p * 5.973)
      dummy.updateMatrix()
      leaves.setMatrixAt(i, dummy.matrix)
    }
    leaves.instanceMatrix.needsUpdate = true
  })
}
export function landmarks(stage) {
  const g = stage.props
  bicycle(g, 42.923, 1.511)
  board(g, 36.235, 1.188, 0.162)
  bridgePlants(g, seeded(75))
  paperBoat(stage)
  streamers(stage)
  drifting(stage)
  const stand = group(g, 12.88, 0, 7.824, -0.157)
  rod(stand, wood, 0, 0, 0, 0, 2.984, 0, 0.06)
  cyl(stand, ink, 0, 0.138, 0, 0.346, 0.222)
  for (let i = 0; i < 10; i++) {
    const c = i % 2 ? '#ffeec1' : '#dc624a'
    const segment = new T.CylinderGeometry(0.117, 1.47, 0.756, 1, 1, true, (i * tau) / 10, tau / 10)
    form(stand, segment, new T.MeshLambertMaterial({ color: c, side: T.DoubleSide }), 0, 2.659, 0, 1, 1, 1)
  }
  ball(stand, '#ffca73', 0, 3.069, 0, 0.228)
  shadow(stand, 0.18, 0, 4.311, 3.69)
}
