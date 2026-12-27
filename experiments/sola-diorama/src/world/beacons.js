import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { group, form, cyl, box, half, tau, texture, createGlowDisc } from '../core/craft.js'

const graphite = '#1c2332',
  basalt = '#3b485e',
  titanium = '#8799ac',
  pearl = '#eff5ff',
  brass = '#d8a767'
const circle = new T.TorusGeometry(1, 0.012, 5, 64)
const diamond = new T.OctahedronGeometry(1)
const beaconTip = 3.214

// 棱镜腰部交错一圈小切面，让每一侧都有冰白亮边和透蓝的背光面。
function prism() {
  const facets = [],
    colors = []
  const point = (i, y, r) => [r * Math.cos((i * tau) / 6), y, r * Math.sin((i * tau) / 6)]
  function facet(a, b, c, ca, cb, cc) {
    facets.push(...a, ...b, ...c)
    for (const color of [ca, cb, cc]) colors.push(...new T.Color(color).toArray())
  }
  for (let i = 0; i < 6; i++) {
    const upper = point(i, 0.193, 0.908),
      next = point(i + 1, 0.193, 0.908)
    const lower = point(i + 0.5, -0.151, 1),
      prev = point(i - 0.5, -0.151, 1)
    const tint = i % 2 ? '#26c5ff' : '#a0faff'
    facet(upper, [0, 1, 0], next, tint, '#faffff', '#ddffff')
    facet(upper, next, lower, '#b8fcff', tint, '#67edff')
    facet(prev, upper, lower, '#70efff', '#edffff', tint)
    facet(prev, lower, [0, -1, 0], tint, i % 2 ? '#167ccc' : '#42e0ff', '#eeffff')
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(facets, 3))
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  return geometry
}

const lens = prism()
const white = new T.Color('#ffffff')
const aura = texture(96, 96, ctx => {
  const g = ctx.createRadialGradient(48, 48, 0, 48, 48, 48)
  g.addColorStop(0, '#ffffffff')
  g.addColorStop(0.24, '#ffffff9c')
  g.addColorStop(0.58, '#ffffff36')
  g.addColorStop(1, '#ffffff00')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 96, 96)
})

function luminous(color, opacity = 1, additive = true) {
  return new T.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    toneMapped: false,
    blending: additive ? T.AdditiveBlending : T.NormalBlending,
  })
}

function glow(parent, y, size) {
  const sprite = new T.Sprite(
    new T.SpriteMaterial({
      map: aura,
      blending: T.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    }),
  )
  sprite.position.y = y
  sprite.scale.setScalar(size)
  parent.add(sprite)
  return sprite
}

// 柱底在局部原点，缩放时不离开地面。用顶点 alpha 消隐上缘，避免远景硬截断。
function columnShape() {
  const shape = new T.CylinderGeometry(0.48, 1, 1, 16, 8, true).translate(0, 0.5, 0)
  const pos = shape.attributes.position
  const colors = []
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getY(i)
    if (u === 0) pos.setXYZ(i, 0.33 * pos.getX(i), u, 0.33 * pos.getZ(i))
    colors.push(1, 1, 1, (1 - u * u) ** 2)
  }
  shape.setAttribute('color', new T.Float32BufferAttribute(colors, 4))
  return shape
}

const shaft = columnShape()
function beam(g, y, height, radius, mat) {
  mat.vertexColors = true
  return form(g, shaft, mat, 0, y, 0, radius, height, radius)
}

// 只合并不动的部件；所有小信标共享两份几何，灯带颜色由各自的激活状态控制。
const frames = new Map()
function bake(parts, paint = true) {
  parts.updateMatrixWorld(true)
  const pieces = []
  parts.traverse(m => {
    if (!m.isMesh) return
    const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()
    geo.applyMatrix4(m.matrixWorld)
    geo.deleteAttribute('uv')
    if (paint) {
      const rgb = new Float32Array(geo.attributes.position.count * 3)
      for (let i = 0; i < rgb.length; i += 3) m.material.color.toArray(rgb, i)
      geo.setAttribute('color', new T.BufferAttribute(rgb, 3))
    }
    pieces.push(geo)
  })
  return mergeGeometries(pieces)
}

function plate(parent, color, z, depth, points, bevel = 0) {
  const path = new T.Shape(points.map(([x, y]) => new T.Vector2(x, y)))
  const geo = new T.ExtrudeGeometry(path, {
    depth,
    bevelEnabled: bevel > 0,
    bevelSegments: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
  })
  return form(parent, geo, color, 0, 0, z - depth * 0.5)
}

function drum(parent, color, bottom, top, y0, y1, sides = 16) {
  const shape = new T.CylinderGeometry(top, bottom, y1 - y0, sides, 1, false, Math.PI / sides)
  return form(parent, shape, color, 0, (y0 + y1) * 0.5, 0)
}

// 用同一局部坐标排布台阶、刻度和嵌在周缘的锁扣，避免两种塔占用额外的落脚空间。
function foundation(body, light, nexus) {
  const r = nexus ? 1.44 : 0.72
  const plinth = group(body),
    etch = group(light)
  for (const part of [plinth, etch]) part.scale.set(r, nexus ? 1.26 : 0.96, r)
  const sides = nexus ? 32 : 24
  drum(plinth, graphite, 1, 1, 0, 0.053, sides)
  drum(plinth, basalt, 1, 0.95, 0.053, 0.086, sides)
  drum(plinth, titanium, 0.95, 0.941, 0.086, 0.098, sides)
  drum(plinth, graphite, 0.897, 0.897, 0.098, 0.145, sides)
  drum(plinth, basalt, 0.639, 0.57, 0.145, 0.171, sides)
  drum(plinth, graphite, 0.48, 0.48, 0.171, 0.185, sides)
  for (const [k, y, width] of [
    [0.527, 0.173, 0.01],
    [0.815, 0.147, 0.009],
    [0.89, 0.119, 0.014],
  ]) {
    const track = new T.TorusGeometry(k, width * (nexus ? 1.55 : 1), nexus ? 5 : 4, nexus ? 80 : 48)
    form(etch, track, '#ffffff', 0, y, 0, 1, 1, 1, half)
  }
  const count = nexus ? 8 : 6
  // 八段内圈和外圈刻度错半格，中间留一条深色间隔。一起烘进已有的灯带。
  if (nexus) {
    const arc = new T.TorusGeometry(0.635, 0.013, 5, 12, 0.59)
    for (let i = 0; i < count; i++) {
      const sector = group(etch, 0, 0.166, 0, (i * tau) / count)
      form(sector, arc, '#ffffff', 0, 0, 0, 1, 1, 1, half, 0, 0.096)
      form(sector, diamond, '#ffffff', 0, 0, 0.633, 0.033, 0.013, 0.052)
    }
  }
  for (let i = 0; i < count; i++) {
    const pivot = group(plinth, 0, 0, 0, ((i + 0.5) * tau) / count)
    box(pivot, basalt, 0, 0.087, 0.927, 0.182, 0.114, 0.134)
    box(pivot, pearl, 0, 0.129, 0.971, 0.157, 0.046, 0.059)
    box(pivot, brass, 0, 0.149, 0.901, 0.099, 0.014, 0.028)
    for (let j = -2; j <= 2; j++) {
      const radial = group(j === 0 ? etch : plinth, 0, 0.152, 0, pivot.rotation.y + (j * tau) / (count * 6))
      box(radial, j === 0 ? '#ffffff' : titanium, 0, 0, 0.733, j === 0 ? 0.034 : 0.015, 0.012, j === 0 ? 0.126 : 0.06)
    }
  }
}

// 双铰座撑住下半截的分体护板。中间的观察窗四面通透，上方收束成一根接收针。
function roadside(body, light) {
  drum(body, basalt, 0.316, 0.223, 0.17, 0.36, 8)
  drum(body, graphite, 0.222, 0.185, 0.36, 0.467, 12)
  cyl(body, titanium, 0, 0.475, 0, 0.199, 0.047)
  cyl(body, graphite, 0, 0.858, 0, 0.157, 0.739)
  for (const y of [0.524, 1.06, 1.291]) cyl(light, '#ffffff', 0, y, 0, y > 1.2 ? 0.188 : 0.164, 0.027)
  drum(body, basalt, 0.205, 0.18, 1.087, 1.17)
  drum(body, graphite, 0.18, 0.178, 1.17, 1.348)
  drum(body, titanium, 0.181, 0.135, 1.338, 1.392)
  cyl(body, graphite, 0, 1.42, 0, 0.14, 0.071)
  cyl(light, '#ffffff', 0, 1.46, 0, 0.105, 0.03)
  for (const sign of [-1, 1]) {
    const side = group(body, 0, 0, 0, sign > 0 ? 0 : Math.PI)
    const line = group(light, 0, 0, 0, side.rotation.y)
    // 两面可见的折叠支架和同轴铰链
    plate(
      side,
      graphite,
      0,
      0.224,
      [
        [0.109, 0.407],
        [0.216, 0.238],
        [0.37, 0.236],
        [0.345, 0.595],
        [0.287, 0.891],
        [0.201, 1.03],
        [0.132, 0.936],
      ],
      0.013,
    )
    plate(
      side,
      pearl,
      0,
      0.184,
      [
        [0.333, 0.44],
        [0.398, 0.377],
        [0.382, 0.667],
        [0.276, 0.949],
        [0.304, 0.738],
      ],
      0.008,
    )
    plate(side, basalt, 0, 0.145, [
      [0.225, 0.25],
      [0.267, 0.214],
      [0.419, 0.211],
      [0.39, 0.373],
      [0.326, 0.442],
      [0.218, 0.407],
    ])
    box(side, titanium, 0, 0.797, 0.151, 0.082, 0.469, 0.024)
    box(line, '#ffffff', 0, 0.818, 0.169, 0.026, 0.363, 0.012)
    plate(side, graphite, 0, 0.084, [
      [0.362, 0.363],
      [0.406, 0.395],
      [0.386, 0.671],
      [0.302, 0.851],
    ])
    plate(line, '#ffffff', 0, 0.029, [
      [0.38, 0.391],
      [0.411, 0.423],
      [0.389, 0.651],
      [0.33, 0.777],
    ])
    // 上半截用细长骨架留出浮核四周的负空间。
    plate(
      side,
      graphite,
      0,
      0.154,
      [
        [0.1, 1.19],
        [0.207, 1.254],
        [0.273, 1.469],
        [0.241, 2.086],
        [0.13, 2.294],
        [0.072, 2.245],
        [0.175, 2.021],
        [0.179, 1.516],
        [0.065, 1.328],
      ],
      0.009,
    )
    plate(
      side,
      pearl,
      0,
      0.136,
      [
        [0.248, 1.677],
        [0.304, 1.83],
        [0.277, 2.085],
        [0.156, 2.285],
        [0.183, 2.126],
        [0.238, 2.03],
      ],
      0.006,
    )
    plate(side, graphite, 0, 0.071, [
      [0.284, 1.829],
      [0.315, 1.864],
      [0.286, 2.078],
      [0.212, 2.188],
    ])
    plate(line, '#ffffff', 0, 0.028, [
      [0.302, 1.869],
      [0.317, 1.893],
      [0.286, 2.091],
      [0.242, 2.139],
    ])
    plate(line, '#ffffff', 0, 0.084, [
      [0.169, 1.49],
      [0.187, 1.523],
      [0.182, 2.014],
      [0.122, 2.131],
      [0.156, 1.973],
    ])
    for (const z of [-1, 1]) {
      plate(side, basalt, 0.125 * z, 0.022, [
        [0.22, 0.379],
        [0.309, 0.337],
        [0.312, 0.597],
        [0.22, 0.871],
        [0.174, 0.876],
        [0.19, 0.615],
      ])
      cyl(side, graphite, 0.264, 0.53, 0.148 * z, 0.08, 0.04, half)
      cyl(side, brass, 0.264, 0.53, 0.17 * z, 0.055, 0.023, half)
      cyl(side, basalt, 0.264, 0.53, 0.186 * z, 0.032, 0.012, half)
      box(line, '#ffffff', 0.229, 0.738, 0.146 * z, 0.022, 0.161, 0.012, 0, 0, -0.28)
      box(side, brass, 0.207, 1.455, 0.091 * z, 0.072, 0.022, 0.012)
      box(side, titanium, 0.218, 1.599, 0.091 * z, 0.034, 0.201, 0.012)
    }
  }
  drum(body, graphite, 0.116, 0.158, 2.168, 2.251)
  cyl(body, basalt, 0, 2.323, 0, 0.159, 0.152)
  cyl(light, '#ffffff', 0, 2.283, 0, 0.165, 0.031)
  drum(body, pearl, 0.158, 0.09, 2.394, 2.485)
  cyl(body, graphite, 0, 2.614, 0, 0.082, 0.27)
  cyl(body, brass, 0, 2.668, 0, 0.09, 0.032)
  drum(body, basalt, 0.046, 0.023, 2.736, beaconTip - 0.07, 8)
  cyl(light, '#ffffff', 0, beaconTip - 0.049, 0, 0.028, 0.098)
}

// 中枢的翼架向外张开再回收，装甲和内框分层，细长导光槽贯穿两侧。
function plaza(body, light) {
  drum(body, graphite, 0.626, 0.617, 0.23, 0.317, 24)
  drum(body, titanium, 0.613, 0.468, 0.317, 0.372, 24)
  drum(body, basalt, 0.406, 0.284, 0.372, 0.633, 12)
  drum(body, graphite, 0.286, 0.236, 0.633, 0.926, 12)
  cyl(body, brass, 0, 0.655, 0, 0.295, 0.038)
  cyl(light, '#ffffff', 0, 0.865, 0, 0.258, 0.046)
  drum(body, graphite, 0.261, 0.388, 0.912, 1.024)
  cyl(body, pearl, 0, 1.046, 0, 0.39, 0.049)
  drum(body, basalt, 0.392, 0.311, 1.071, 1.126)
  cyl(light, '#ffffff', 0, 1.141, 0, 0.239, 0.039)
  for (let i = 0; i < 6; i++) {
    const brace = group(body, 0, 0, 0, (tau * i) / 6)
    box(brace, basalt, 0, 0.447, 0.455, 0.167, 0.205, 0.173, -0.397)
    box(brace, pearl, 0, 0.495, 0.541, 0.13, 0.08, 0.03, -0.397)
  }
  for (const sign of [-1, 1]) {
    const side = group(body, 0, 0, 0, sign > 0 ? 0 : Math.PI)
    const line = group(light, 0, 0, 0, side.rotation.y)
    box(side, graphite, 0.87, 0.281, 0, 0.603, 0.248, 0.716)
    box(side, titanium, 0.87, 0.416, 0, 0.524, 0.045, 0.62)
    plate(
      side,
      graphite,
      0,
      0.494,
      [
        [0.612, 0.453],
        [1.079, 0.453],
        [1.103, 1.187],
        [1.227, 1.773],
        [1.237, 2.194],
        [1.023, 3.089],
        [0.608, 3.912],
        [0.414, 3.914],
        [0.472, 3.264],
        [0.794, 2.368],
        [0.798, 1.853],
        [0.604, 1.06],
      ],
      0.024,
    )
    plate(
      side,
      basalt,
      0,
      0.381,
      [
        [1.073, 0.662],
        [1.269, 1.12],
        [1.377, 1.952],
        [1.203, 2.533],
        [1.137, 1.878],
      ],
      0.018,
    )
    plate(
      side,
      pearl,
      0,
      0.32,
      [
        [1.239, 1.117],
        [1.413, 1.441],
        [1.449, 2.201],
        [1.143, 2.968],
        [1.296, 2.089],
      ],
      0.014,
    )
    plate(line, '#ffffff', 0, 0.225, [
      [0.598, 1.062],
      [0.679, 1.232],
      [0.84, 1.847],
      [0.839, 2.336],
      [0.469, 3.339],
      [0.406, 3.374],
      [0.735, 2.304],
      [0.737, 1.872],
    ])
    plate(side, graphite, 0, 0.146, [
      [1.349, 1.338],
      [1.435, 1.533],
      [1.473, 2.208],
      [1.235, 2.773],
      [1.371, 2.062],
    ])
    plate(line, '#ffffff', 0, 0.057, [
      [1.416, 1.551],
      [1.453, 1.663],
      [1.48, 2.177],
      [1.322, 2.602],
      [1.417, 2.139],
    ])
    for (let i = 0; i < 3; i++)
      box(side, titanium, 1.123 + i * 0.045, 0.859 + 0.122 * i, 0, 0.095, 0.046, 0.28, 0, 0, -0.372)
    // 从翼架上缘缩短接收天线，保留双翼间的通道。放大后塔尖约 6.32 m。
    const receiver = group(side)
    const strip = group(line)
    for (const part of [receiver, strip]) {
      part.scale.y = 0.82
      part.position.y = 3.26 * (1 - part.scale.y)
    }
    plate(
      receiver,
      graphite,
      0,
      0.333,
      [
        [0.36, 3.259],
        [0.67, 3.432],
        [0.713, 4.072],
        [0.578, 4.689],
        [0.357, 4.838],
        [0.293, 4.204],
      ],
      0.016,
    )
    plate(
      receiver,
      pearl,
      0,
      0.234,
      [
        [0.615, 3.779],
        [0.779, 3.964],
        [0.761, 4.25],
        [0.581, 4.742],
        [0.61, 4.273],
      ],
      0.011,
    )
    plate(strip, '#ffffff', 0, 0.042, [
      [0.726, 3.964],
      [0.799, 4.061],
      [0.759, 4.329],
      [0.671, 4.534],
    ])
    plate(strip, '#ffffff', 0, 0.093, [
      [0.262, 4.036],
      [0.349, 3.652],
      [0.328, 4.209],
      [0.378, 4.726],
      [0.32, 4.651],
    ])
    drum(group(receiver, 0.423, 0, 0), basalt, 0.101, 0.061, 4.746, 5.061, 8)
    cyl(receiver, brass, 0.423, 4.964, 0, 0.09, 0.041)
    cyl(receiver, graphite, 0.423, 5.119, 0, 0.049, 0.218)
    cyl(strip, '#ffffff', 0.423, 5.241, 0, 0.049, 0.13)
    for (const z of [-1, 1]) {
      plate(
        side,
        basalt,
        z * 0.27,
        0.043,
        [
          [0.664, 0.534],
          [1.029, 0.534],
          [1.065, 1.011],
          [1.18, 1.658],
          [1.042, 1.953],
          [0.807, 1.412],
          [0.665, 0.885],
        ],
        0.012,
      )
      plate(
        side,
        pearl,
        z * 0.312,
        0.039,
        [
          [0.68, 0.596],
          [0.879, 0.596],
          [0.901, 1.004],
          [0.965, 1.374],
          [0.879, 1.192],
          [0.701, 0.918],
        ],
        0.011,
      )
      plate(side, titanium, z * 0.285, 0.022, [
        [0.913, 1.876],
        [1.101, 2.016],
        [1.128, 2.481],
        [0.877, 3.191],
        [0.621, 3.504],
        [0.777, 2.994],
        [0.927, 2.387],
      ])
      plate(
        side,
        pearl,
        z * 0.304,
        0.063,
        [
          [1.071, 1.894],
          [1.27, 2.17],
          [1.249, 2.622],
          [1.016, 3.186],
          [0.647, 3.788],
          [0.761, 3.335],
          [0.993, 2.677],
          [1.102, 2.379],
        ],
        0.014,
      )
      plate(line, '#ffffff', z * 0.284, 0.029, [
        [0.78, 1.666],
        [0.879, 1.879],
        [0.871, 2.369],
        [0.462, 3.456],
        [0.564, 3.017],
        [0.774, 2.32],
      ])
      box(line, '#ffffff', 0.872, 0.498, z * 0.286, 0.376, 0.037, 0.035)
      for (let i = 0; i < 4; i++)
        box(side, titanium, 0.991 + i * 0.018, 0.704 + i * 0.095, z * 0.307, 0.105, 0.032, 0.012, 0, 0, 0.2)
      cyl(side, graphite, 1.106, 2.099, z * 0.343, 0.129, 0.069, half)
      cyl(side, brass, 1.106, 2.099, z * 0.386, 0.1, 0.039, half)
      cyl(side, basalt, 1.106, 2.099, z * 0.414, 0.073, 0.028, half)
      cyl(line, '#ffffff', 1.106, 2.099, z * 0.433, 0.042, 0.013, half)
      for (let i = 0; i < 3; i++)
        box(strip, '#ffffff', 0.415 + i * 0.012, 3.957 + i * 0.226, z * 0.193, 0.048, 0.17, 0.022, 0, 0, -0.055)
      box(receiver, brass, 0.484, 4.611, z * 0.193, 0.189, 0.051, 0.028)
    }
  }
}

// 金属外轨、断续光标和四个小菱形共用一份几何，在各自的斜面内旋转。
function makeOrbit() {
  const track = new T.Group()
  form(track, new T.TorusGeometry(1, 0.013, 5, 56), '#ffc975')
  const arc = new T.TorusGeometry(0.963, 0.02, 4, 12, 0.837)
  for (let i = 0; i < 4; i++) {
    form(track, arc, '#8aefff', 0, 0, 0, 1, 1, 1, 0, 0, i * half + 0.08)
    form(track, diamond, '#efffff', Math.cos(i * half), Math.sin(i * half), 0, 0.081, 0.046, 0.032, 0, 0, i * half)
  }
  return bake(track)
}

const orbit = makeOrbit()
const orbitMaterial = new T.MeshBasicMaterial({ vertexColors: true, toneMapped: false })

function tower(g, nexus) {
  if (!frames.has(nexus)) {
    const body = new T.Group()
    const light = new T.Group()
    foundation(body, light, nexus)
    if (nexus) plaza(body, light)
    else roadside(body, light)
    frames.set(nexus, { body: bake(body), light: bake(light, false) })
  }
  const frame = frames.get(nexus)
  const trim = new T.MeshBasicMaterial({ toneMapped: false })
  form(g, frame.body, new T.MeshPhongMaterial({ vertexColors: true, specular: '#414f64', shininess: 34 }))
  form(g, frame.light, trim)
  const core = group(g)
  const size = nexus ? 0.472 : 0.143
  const crystal = new T.MeshBasicMaterial({ vertexColors: true, toneMapped: false })
  form(core, lens, crystal, 0, 0, 0, size, size * (nexus ? 1.659 : 1.986), size)
  for (const sign of [-1, 1]) {
    form(core, diamond, trim, 0, sign * size * (nexus ? 1.85 : 2.151), 0, size * 0.187, size * 0.351, size * 0.187)
  }
  const haze = glow(core, 0, nexus ? 2.101 : 0.984)
  const light = group(g)
  const rings = nexus ? [0.643, 0.724] : [0.37]
  const gyros = rings.map((r, i) =>
    form(light, orbit, orbitMaterial, 0, 0, 0, r, r, r, half + (i ? -0.677 : 0.544), nexus ? 1.039 : 0.792),
  )
  const scan = form(light, circle, luminous('#7bfaff', 0.83, false), 0, 0, 0, 1, 1, 1, half)
  const plane = createGlowDisc(light, '#5eeaff', 0, nexus ? 0.249 : 0.198, 0, nexus ? 2.015 : 0.798)
  if (nexus) {
    const disc = luminous('#53cbff', 0.32, false)
    disc.side = T.DoubleSide
    form(light, new T.RingGeometry(0.235, 0.654, 48), disc, 0, 1.249, 0, 1, 1, 1, -half)
    form(light, circle, trim, 0, 1.249, 0, 0.654, 0.654, 0.654, half)
    form(light, circle, trim, 0, 1.202, 0, 0.524, 0.524, 0.524, half)
  }
  const y = nexus ? 1.158 : beaconTip
  const emitter = glow(light, y, nexus ? 0.91 : 0.524)
  emitter.material.color.set('#40efff')
  emitter.material.opacity = 0.63
  const ray = beam(light, y, nexus ? 8.94 : 1.324, nexus ? 0.08 : 0.032, luminous('#c1feff'))
  const veil = beam(light, y, nexus ? 8.22 : 1.103, nexus ? 0.31 : 0.107, luminous('#1acaef', 0.24, false))
  return { core, trim, crystal, haze, light, scan, plane, ray, veil, gyros }
}

export function createBeacon(spec, { assetRegistry = null } = {}) {
  const root = new T.Group()
  root.name = spec.id
  root.position.set(spec.x, 0, spec.z)
  const nexus = spec.kind === 'nexus'
  const scale = nexus ? 1.28 : 1.12
  const holder = group(root)
  let model, handle
  function buildProcedural(parent = new T.Group()) {
    // 只缩放程序化模型，外部 GLB 继续遵循清单的米制尺寸。
    parent.scale.setScalar(scale)
    model = tower(parent, nexus)
    return parent
  }
  if (assetRegistry) handle = assetRegistry.mount(spec.slotId, holder, buildProcedural)
  else buildProcedural(holder)
  const wave = form(root, circle, luminous('#71edff', 0, false), 0, 0.052, 0, 1, 1, 1, half)
  let pulse = 0,
    phase = 0
  function update(t, dt, { near = false, active = true } = {}) {
    pulse = Math.max(0, pulse - dt * 1.36)
    phase = (phase + dt * 0.61) % 1
    const u = pulse > 0 ? 1 - pulse : phase
    wave.visible = active && (pulse > 0 || near)
    const procedural = !handle || handle.source === 'procedural'
    const radius = (nexus ? 1.53 : 0.779) + u * (pulse > 0 ? 1.42 : 0.782)
    wave.scale.setScalar(radius * (procedural ? scale : 1))
    wave.material.opacity = (1 - u) ** 1.4 * (pulse > 0 ? 1 : 0.76)
    if (!model || !procedural) return
    const { core, trim, crystal, haze, light, scan, plane, ray, veil, gyros } = model
    const breathe = Math.sin(t * 2.23 + spec.x)
    const power = active ? 0.57 + 0.086 * breathe + (near ? 0.19 : 0) + pulse * 0.9 : 0
    const center = nexus ? 2.441 : 1.816
    core.position.y = center + (active ? breathe * (nexus ? 0.071 : 0.026) : 0)
    core.rotation.y += dt * (active ? (near ? 1.563 : 0.581) + pulse * 2.261 : 0.056)
    trim.color.set(active ? '#40e6ff' : '#914345')
    if (active) trim.color.lerp(white, Math.min(0.96, power * 0.38))
    crystal.color.set(active ? '#ffffff' : '#a72d23')
    if (active) crystal.color.multiplyScalar(0.917 + power * 0.244)
    haze.material.color.set(active ? '#31dfff' : '#a63326')
    haze.material.opacity = active ? Math.min(1, 0.27 + power * 0.48) : 0.235
    light.visible = active
    if (!active) return
    gyros.forEach((m, i) => {
      const direction = i ? -1 : 1
      m.position.y = core.position.y
      m.rotation.y += dt * (near ? 0.841 : 0.463)
      m.rotation.z += dt * (1.033 + pulse * 1.08) * direction
    })
    scan.position.y = center + (phase - 0.5) * (nexus ? 1.871 : 0.896)
    scan.scale.setScalar((nexus ? 1.083 : 0.412) * (0.88 + 0.13 * Math.sin(phase * Math.PI)))
    scan.material.opacity = Math.sin(phase * Math.PI) * (near ? 0.969 : 0.695)
    plane.material.opacity = 0.166 + 0.356 * power
    ray.material.opacity = Math.min(1, power * 0.807)
    veil.material.opacity = 0.101 + power * 0.26
  }
  update(0, 0)
  return {
    id: spec.id,
    spec,
    root,
    update,
    triggerPulse() {
      pulse = 1
    },
  }
}

// 把一圈频谱刻度和波峰合在同一个批次，传送时与另外两道声波错峰扩散。
function makeWaveform() {
  const pulse = new T.Group()
  form(pulse, circle, '#ffffff')
  for (let i = 0; i < 96; i++) {
    const a = (i * tau) / 96
    const amp = 0.036 + 0.176 * Math.cos(3 * a) ** 12 + 0.081 * Math.sin(7 * a) ** 8
    const r = 0.918 - 0.23 * amp
    box(pulse, '#ffffff', r * Math.cos(a), r * Math.sin(a), -0.06 * amp, amp, 0.015, 0.16 * amp, 0, 0, a)
  }
  return bake(pulse, false)
}

const waveform = makeWaveform()

export function createTeleportBeam(parent) {
  const pool = []
  const pose = new T.Object3D()
  function allocate() {
    const root = group(parent)
    const spine = beam(root, 0, 1, 1, luminous('#ffffff'))
    const mantle = beam(root, 0, 1, 1, luminous('#ffffff', 1, false))
    const fringe = beam(root, 0, 1, 1, luminous('#ffffff'))
    const glowBase = createGlowDisc(root, '#ffffff', 0, 0.073, 0, 1.54)
    const bloom = glow(root, 0.248, 2.51)
    const waves = [0, 1, 2].map(i =>
      form(root, i === 0 ? waveform : circle, luminous('#ffffff', 1, i === 1), 0, 0.067 + i * 0.007, 0, 1, 1, 1, half),
    )
    const sparks = new T.InstancedMesh(diamond, luminous('#ffffff', 1, false), 32)
    sparks.instanceMatrix.setUsage(T.DynamicDrawUsage)
    // 粒子高度随时间变化，共用整个演出范围的裁剪球。
    sparks.boundingSphere = new T.Sphere(new T.Vector3(0, 2.751, 0), 3.22)
    root.add(sparks)
    const e = { root, spine, mantle, fringe, glowBase, bloom, waves, sparks, age: 0 }
    pool.push(e)
    return e
  }
  function spawn(pos, color = '#56e5ff') {
    const e = pool.find(e => !e.root.visible) || allocate()
    e.root.position.set(pos.x, pos.y ?? 0, pos.z)
    e.root.visible = true
    e.age = 0
    for (const m of [e.mantle, e.fringe, e.glowBase, e.bloom, ...e.waves]) m.material.color.set(color)
    e.spine.material.color.set(color).lerp(white, 0.83)
    e.sparks.material.color.set(color).lerp(white, 0.554)
    animate(e, 0)
  }
  function animate(e, dt) {
    e.age += dt
    const u = e.age / 0.79
    if (u >= 1) {
      e.root.visible = false
      return
    }
    const flash = (0.42 + 0.58 * T.MathUtils.smoothstep(u, 0, 0.119)) * (1 - T.MathUtils.smoothstep(u, 0.204, 0.853))
    const height = 1.225 + 5.953 * (1 - (1 - u) ** 5)
    const width = 0.244 + 0.756 * flash
    for (const [m, r, h, alpha] of [
      [e.spine, 0.072, 1, 1],
      [e.mantle, 0.214, 0.94, 0.738],
      [e.fringe, 0.479, 0.723, 0.264],
    ]) {
      m.scale.set(width * r, height * h, width * r)
      m.material.opacity = flash * alpha
    }
    e.bloom.material.opacity = flash * 0.69
    e.glowBase.material.opacity = 0.84 * (1 - u) ** 1.52
    e.waves.forEach((wave, i) => {
      const v = Math.max(0, (u - i * 0.143) / (1 - i * 0.143))
      wave.visible = v > 0
      wave.scale.setScalar(0.209 + (2.139 - i * 0.269) * (1 - (1 - v) ** 2.156))
      wave.rotation.z = v * 1.36
      wave.material.opacity = (1 - v) ** 1.168
    })
    const sparks = e.sparks
    sparks.material.opacity = 1 - T.MathUtils.smoothstep(u, 0.581, 1)
    for (let i = 0; i < sparks.count; i++) {
      // 相位取决于高度，两列菱形在光柱外绕行，头部亮、尾部逐渐变小。
      const trail = Math.floor(i / 2) / (sparks.count / 2 - 1)
      const v = T.MathUtils.clamp(u * 1.48 - trail * 0.541, 0, 1)
      const a = (i % 2) * Math.PI + v * tau * 1.348 + u * 2.119
      const r = (0.823 - 0.391 * v) * (0.98 + 0.089 * Math.sin(v * 11))
      pose.position.set(Math.sin(a) * r, 0.117 + v * 5.024, Math.cos(a) * r)
      const size = (0.037 + 0.041 * (1 - trail)) * Math.sin(v * Math.PI) ** 0.437
      pose.scale.set(size, size * 1.997, size)
      pose.rotation.y = a
      pose.updateMatrix()
      sparks.setMatrixAt(i, pose.matrix)
    }
    sparks.instanceMatrix.needsUpdate = true
  }
  return {
    spawn,
    update(dt) {
      for (const e of pool) if (e.root.visible) animate(e, dt)
    },
  }
}
