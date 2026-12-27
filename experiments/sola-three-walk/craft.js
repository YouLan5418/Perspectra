import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { layout } from './layout.js'

export const PI = Math.PI,
  half = PI / 2,
  tau = PI * 2
export function seeded(seed) {
  let s = seed
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}
export const pick = (r, list) => list[Math.floor(r() * list.length)]
export const v = (x, y, z) => new T.Vector3(x, y, z)
const up = v(0, 1, 0)
const shapes = {
  cube: new T.BoxGeometry(),
  soft: new RoundedBoxGeometry(1, 1, 1, 1, 0.12),
  puff: new T.SphereGeometry(0.5, 16, 12),
  fruit: new T.SphereGeometry(0.5, 9, 7),
  stone: new T.DodecahedronGeometry(0.5, 0),
  cap: new T.CylinderGeometry(0.5, 0.5, 1, 16),
  pot: new T.CylinderGeometry(0.5, 0.36, 1, 16),
  cone: new T.CylinderGeometry(0.22, 0.5, 1, 16),
  post: new T.CylinderGeometry(0.5, 0.5, 1, 7),
  plane: new T.PlaneGeometry(),
  ring: new T.TorusGeometry(0.46, 0.04, 6, 32),
}
const paint = new T.MeshLambertMaterial()
const luminous = new T.MeshBasicMaterial()
const ink = new Map()
export function group(parent, x = 0, y = 0, z = 0, yaw = 0) {
  const g = new T.Group()
  g.position.set(x, y, z)
  g.rotation.y = yaw
  parent.add(g)
  return g
}
function material(c) {
  if (c.isMaterial) return c
  if (!ink.has(c)) {
    const light = typeof c === 'string' && c[0] === '!'
    const color = light ? c.slice(1) : c
    const mat = light ? new T.MeshBasicMaterial({ color }) : new T.MeshLambertMaterial({ color })
    mat.userData.batch = light ? luminous : paint
    ink.set(c, mat)
  }
  return ink.get(c)
}
export function form(g, shape, c, x, y, z, w, h, d, rx = 0, ry = 0, rz = 0) {
  const m = new T.Mesh(typeof shape === 'string' ? shapes[shape] : shape, material(c))
  m.position.set(x, y, z)
  m.scale.set(w, h, d)
  m.rotation.set(rx, ry, rz, 'YXZ')
  m.receiveShadow = true
  m.castShadow = m.material.isMeshLambertMaterial === true
  g.add(m)
  return m
}
export const box = (g, ...params) => form(g, 'cube', ...params)
export const soft = (g, ...params) => form(g, 'soft', ...params)
export const ball = (g, c, x, y, z, w, h = w, d = w, ...rot) => form(g, 'puff', c, x, y, z, w, h, d, ...rot)
export const bud = (g, c, x, y, z, w, h = w, d = w, ...rot) => form(g, 'fruit', c, x, y, z, w, h, d, ...rot)
export const cyl = (g, c, x, y, z, r, h, ...rot) => form(g, 'cap', c, x, y, z, 2 * r, h, 2 * r, ...rot)
export const band = (g, c, x, y, z, d, ...rot) => form(g, 'ring', c, x, y, z, d, d, d, ...rot)
export function rod(g, c, x, y, z, u, b, f, r) {
  const direction = v(u - x, b - y, f - z)
  const m = form(g, 'post', c, (u + x) / 2, (b + y) / 2, (f + z) / 2, 2 * r, direction.length(), 2 * r)
  m.quaternion.setFromUnitVectors(up, direction.normalize())
  return m
}
export function texture(w, h, draw) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  draw(canvas.getContext('2d'), w, h)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}
const shade = new T.MeshBasicMaterial({
  map: texture(128, 128, c => {
    const a = c.createRadialGradient(64, 64, 0, 64, 64, 64)
    a.addColorStop(0, '#39232391')
    a.addColorStop(0.47, '#36222462')
    a.addColorStop(0.72, '#47323730')
    a.addColorStop(1, '#26182900')
    c.fillStyle = a
    c.fillRect(0, 0, 128, 128)
  }),
  depthWrite: false,
  transparent: true,
})
export function shadow(g, x, z, w, d, y = 0.018) {
  const m = form(g, 'plane', shade, x, y, z, w, d, 1, -half)
  m.renderOrder = 1
  return m
}
export const surface = (g, mat, x, y, z, w, d) => form(g, 'plane', mat, x, y, z, w, d, 1, -half)
export function label(g, text, x, y, z, width, height, color = '#fff5d0', bg = '#275259', size = 82) {
  const mat = new T.MeshBasicMaterial({
    map: texture(512, 160, (c, w, h) => {
      c.fillStyle = bg
      c.fillRect(0, 0, w, h)
      c.strokeStyle = color
      c.lineWidth = 3
      c.strokeRect(9, 9, w - 18, h - 18)
      c.fillStyle = color
      c.font = 'bold ' + size + 'px "Microsoft YaHei UI","Noto Sans SC",sans-serif'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.fillText(text, w / 2, h * 0.52, w - 46)
    }),
  })
  return form(g, 'plane', mat, x, y, z, width, height, 1)
}
export function glow(g, color, x, y, z, w, opacity = 0.55) {
  const mat = new T.SpriteMaterial({
    map: halo,
    color,
    transparent: true,
    opacity,
    blending: T.AdditiveBlending,
    depthWrite: false,
  })
  const sprite = new T.Sprite(mat)
  sprite.position.set(x, y, z)
  sprite.scale.set(w, w, 1)
  g.add(sprite)
  return sprite
}
const halo = texture(64, 64, c => {
  const a = c.createRadialGradient(32, 32, 0, 32, 32, 32)
  a.addColorStop(0, '#ffffffdd')
  a.addColorStop(0.35, '#ffffff58')
  a.addColorStop(1, '#ffffff00')
  c.fillStyle = a
  c.fillRect(0, 0, 64, 64)
})

// Bake the hand-placed pieces into spatial batches. Animated pieces live separately.
export function batch(root, output, large) {
  root.updateMatrixWorld(true)
  const buckets = new Map()
  root.traverse(part => {
    if (!part.isMesh) return
    const mat = part.material.userData.batch || part.material
    const { elements: e } = part.matrixWorld
    const tile = large ? Math.floor((e[12] + 6) / 12) : 0
    const key = [tile, part.geometry.id, mat.id, +part.castShadow].join(':')
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(part)
  })
  const tmp = new T.Color()
  for (const parts of buckets.values()) {
    const sample = parts[0]
    const mat = sample.material.userData.batch || sample.material
    const mesh = new T.InstancedMesh(sample.geometry, mat, parts.length)
    mesh.castShadow = sample.castShadow
    mesh.receiveShadow = sample.receiveShadow
    mesh.renderOrder = sample.renderOrder
    for (const [i, part] of parts.entries()) {
      mesh.setMatrixAt(i, part.matrixWorld)
      if (part.material.userData.batch) mesh.setColorAt(i, tmp.copy(part.material.color))
    }
    mesh.computeBoundingSphere()
    output.add(mesh)
  }
  root.clear()
}
export function newStage(name, plan = layout(name)) {
  const scene = new T.Scene()
  const props = new T.Group()
  const updates = []
  const day = new T.HemisphereLight(0xfff6db, 0xe1b1b1, 2.04)
  const sunlight = new T.DirectionalLight(0xffedd3, 2.15)
  const rim = new T.DirectionalLight(0xc1e8ff, 0.56)
  rim.position.set(4, 2, 5)
  sunlight.castShadow = true
  const outside = name === 'lane'
  const span = outside ? 39 : 13
  const center = outside ? 19 : 0
  sunlight.position.set(center - 18, 26, outside ? 12 : 8)
  sunlight.target.position.set(center, 0, 0)
  Object.assign(sunlight.shadow.camera, {
    left: -span,
    right: span,
    top: span * 0.65,
    bottom: -span * 0.65,
    near: 0.5,
    far: 86,
  })
  sunlight.shadow.camera.updateProjectionMatrix()
  sunlight.shadow.mapSize.set(outside ? 3072 : 1536, outside ? 2048 : 1280)
  sunlight.shadow.bias = -0.00028
  sunlight.shadow.normalBias = 0.027
  sunlight.shadow.radius = 3
  scene.add(day, sunlight, sunlight.target, rim)
  return {
    name,
    scene,
    ...plan,
    props,
    updates,
    day,
    sunlight,
    rim,
    finish() {
      batch(props, scene, outside)
    },
  }
}
