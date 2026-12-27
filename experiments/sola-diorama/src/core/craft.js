import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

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
  oval: new T.SphereGeometry(0.5, 28, 20),
  fruit: new T.SphereGeometry(0.5, 9, 7),
  stone: new T.DodecahedronGeometry(0.5, 0),
  cap: new T.CylinderGeometry(0.5, 0.5, 1, 16),
  pot: new T.CylinderGeometry(0.5, 0.36, 1, 16),
  cone: new T.ConeGeometry(0.5, 1, 20),
  post: new T.CylinderGeometry(0.5, 0.5, 1, 7),
  plane: new T.PlaneGeometry(),
  ring: new T.TorusGeometry(0.46, 0.04, 6, 32),
}
const shared = new WeakSet(Object.values(shapes))
const ink = new Map()

export function group(parent, x = 0, y = 0, z = 0, yaw = 0) {
  const g = new T.Group()
  g.position.set(x, y, z)
  g.rotation.y = yaw
  parent?.add(g)
  return g
}

export function material(c, opts = {}) {
  if (c?.isMaterial) return c
  const reusable = (typeof c === 'string' || typeof c === 'number') && !Object.keys(opts).length
  if (reusable && ink.has(c)) return ink.get(c)
  const basic = typeof c === 'string' && c.startsWith('!')
  const { standard, roughness, metalness, emissive, emissiveIntensity, ...params } = opts
  params.color = basic ? c.slice(1) : c
  if (params.opacity < 1) params.transparent ??= true
  if (!basic) {
    if (emissive != null) params.emissive = emissive
    if (emissiveIntensity != null) params.emissiveIntensity = emissiveIntensity
    if (standard && roughness != null) params.roughness = roughness
    if (standard && metalness != null) params.metalness = metalness
  }
  const Type = basic ? T.MeshBasicMaterial : standard ? T.MeshStandardMaterial : T.MeshLambertMaterial
  const mat = new Type(params)
  if (reusable) {
    shared.add(mat)
    ink.set(c, mat)
  }
  return mat
}

export function form(parent, shape, c, x = 0, y = 0, z = 0, w = 1, h = 1, d = 1, rx = 0, ry = 0, rz = 0) {
  const geometry = typeof shape === 'string' ? shapes[shape] : shape
  if (!geometry) throw new Error('Unknown shape: ' + shape)
  const m = new T.Mesh(geometry, material(c))
  m.position.set(x, y, z)
  m.scale.set(w, h, d)
  m.rotation.set(rx, ry, rz, 'YXZ')
  m.receiveShadow = !m.material.isMeshBasicMaterial
  m.castShadow = m.receiveShadow && !m.material.transparent
  parent?.add(m)
  return m
}

export const box = (g, ...params) => form(g, 'cube', ...params)
export const soft = (g, ...params) => form(g, 'soft', ...params)
export const ball = (g, c, x, y, z, w, h = w, d = w, ...rot) => form(g, 'puff', c, x, y, z, w, h, d, ...rot)
export const bud = (g, c, x, y, z, w, h = w, d = w, ...rot) => form(g, 'fruit', c, x, y, z, w, h, d, ...rot)
export const cyl = (g, c, x, y, z, r, h, ...rot) => form(g, 'cap', c, x, y, z, 2 * r, h, 2 * r, ...rot)
export const cone = (g, c, x, y, z, r, h, ...rot) => form(g, 'cone', c, x, y, z, 2 * r, h, 2 * r, ...rot)
export const band = (g, c, x, y, z, d, ...rot) => form(g, 'ring', c, x, y, z, d, d, d, ...rot)
export function rod(g, c, x, y, z, u, b, f, r) {
  const direction = v(u - x, b - y, f - z)
  const m = form(g, 'post', c, (u + x) / 2, (b + y) / 2, (f + z) / 2, 2 * r, direction.length(), 2 * r)
  m.quaternion.setFromUnitVectors(up, direction.normalize())
  return m
}
export function texture(w, h, draw) {
  if (typeof document === 'undefined') {
    const stub = new T.Texture({ width: w, height: h })
    stub.colorSpace = T.SRGBColorSpace
    return stub
  }
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  draw(canvas.getContext('2d'), w, h)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  texture.anisotropy = 4
  return texture
}

const halo = texture(128, 128, ctx => {
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  gradient.addColorStop(0, '#ffffffff')
  gradient.addColorStop(0.46, '#ffffff9c')
  gradient.addColorStop(0.77, '#ffffff36')
  gradient.addColorStop(1, '#ffffff00')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 128, 128)
})
const shade = material('!#392735', { map: halo, opacity: 0.48, depthWrite: false })
shared.add(halo)
shared.add(shade)

export const surface = (g, mat, x, y, z, w, d) => form(g, 'plane', mat, x, y, z, w, d, 1, -half)

export function shadow(parent, x, z, w, d, y = 0.018) {
  const m = surface(parent, shade, x, y, z, w, d)
  m.name = 'ContactShadow'
  m.userData.noOutline = true
  m.renderOrder = 1
  return m
}

export function createGlowDisc(parent, color, x, y, z, radius, opacity = 0.45) {
  const mat = new T.MeshBasicMaterial({
    color,
    map: halo,
    opacity,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  })
  const disc = surface(parent, mat, x, y, z, 2 * radius, 2 * radius)
  disc.userData.noOutline = true
  return disc
}

export function label(g, text, x, y, z, width, height, color = '#fff5d0', bg = '#275259', size = 76) {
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
  const plane = form(g, 'plane', mat, x, y, z, width, height, 1)
  plane.userData.noOutline = true
  return plane
}

// Merge split normals at coincident vertices (box edges, sphere poles and UV seams).
// Extrude in world space so a squashed sphere still receives an even ink line.
function expandedGeometry(mesh, thickness) {
  const geometry = mesh.geometry.clone()
  if (!geometry.attributes.normal) geometry.computeVertexNormals()
  const { position, normal } = geometry.attributes
  const normalTransform = new T.Matrix3().getNormalMatrix(mesh.matrixWorld)
  const toLocal = new T.Matrix3().setFromMatrix4(mesh.matrixWorld).invert()
  const directions = new Map()
  const offsets = []
  const p = v(),
    n = v()
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i)
    const key = [p.x, p.y, p.z].map(value => Math.round(value * 1e6)).join(',')
    if (!directions.has(key)) directions.set(key, v())
    offsets[i] = directions.get(key).add(n.fromBufferAttribute(normal, i))
  }
  for (const direction of directions.values()) {
    direction.applyNormalMatrix(normalTransform).multiplyScalar(thickness).applyMatrix3(toLocal)
  }
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).add(offsets[i])
    position.setXYZ(i, p.x, p.y, p.z)
  }
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

export function addToonOutline(
  root,
  { color = '#3c303a', thickness = 0.032, skipNames = ['Face', 'ContactShadow', 'HeadTopSocket'] } = {},
) {
  root.updateWorldMatrix(true, true)
  const mat = new T.MeshBasicMaterial({ color, side: T.BackSide })
  function visit(node) {
    if (node.userData.noOutline || node.userData.isOutline || skipNames.includes(node.name)) return
    for (const child of node.children) visit(child)
    if (!node.isMesh || node.children.some(child => child.userData.isOutline)) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    if (materials.some(m => m.transparent || m.isMeshBasicMaterial || m.opacity < 1)) return
    const shell = new T.Mesh(expandedGeometry(node, thickness), mat)
    shell.name = 'ToonOutline'
    shell.castShadow = shell.receiveShadow = false
    shell.userData.isOutline = true
    node.add(shell)
  }
  visit(root)
  return root
}

export function disposeObject(root) {
  const resources = new Set()
  root.traverse(node => {
    if (node.geometry && !shared.has(node.geometry)) resources.add(node.geometry)
    for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!mat || shared.has(mat)) continue
      resources.add(mat)
      for (const value of Object.values(mat)) {
        if (value?.isTexture && !shared.has(value)) resources.add(value)
      }
    }
  })
  for (const resource of resources) resource.dispose()
}
