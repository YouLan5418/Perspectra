import * as THREE from 'three'

export const EXPRESSIONS = ['idle', 'happy', 'surprised', 'focus', 'sleepy']

const ink = '#583c45'

function oval(c, x, y, rx, ry, fill, tilt = 0) {
  c.fillStyle = fill
  c.beginPath()
  c.ellipse(x, y, rx, ry, tilt, 0, Math.PI * 2)
  c.fill()
}

function arc(c, x, y, cx, cy, endX, endY, width, color = ink) {
  c.beginPath()
  c.moveTo(x, y)
  c.quadraticCurveTo(cx, cy, endX, endY)
  c.lineWidth = width
  c.strokeStyle = color
  c.stroke()
}

function sparkle(c, x, y, w, h, color) {
  c.beginPath()
  c.moveTo(x, y - h)
  c.quadraticCurveTo(x + w * 0.13, y - h * 0.13, x + w, y)
  c.quadraticCurveTo(x + w * 0.13, y + h * 0.13, x, y + h)
  c.quadraticCurveTo(x - w * 0.13, y + h * 0.13, x - w, y)
  c.quadraticCurveTo(x - w * 0.13, y - h * 0.13, x, y - h)
  c.fillStyle = color
  c.fill()
}

// Face 的 UV 是正视投影。一像素对应模型的一毫米，换发型时眼距和瞳孔不随经线拉伸。
function eye(c, spec, side, expression, blink) {
  const { id } = spec
  const happy = expression === 'happy'
  const focus = expression === 'focus'
  const sleepy = expression === 'sleepy'
  const surprised = expression === 'surprised'
  const phoenix = id === 'changli'
  const cool = id === 'galbrena'
  const cat = id === 'abu'
  const cart = id === 'cart'
  const color = (side < 0 ? spec.eyeLeft : spec.eyeRight) || '#dca534'
  const warm =
    ['rover-m', 'rover-f', 'verina', 'changli', 'buling'].includes(id) || ((cat || id === 'roccia') && side < 0)
  const shadow = cart ? '#25476f' : warm ? '#483033' : '#33283f'
  c.save()
  c.translate(400 + side * (cat ? 174 : cart ? 146 : 162), cat ? 304 : 338)
  c.scale(side, 1)

  c.save()
  c.translate(75, 62)
  c.scale(happy ? 106 : 94, happy ? 56 : 48)
  const blush = c.createRadialGradient(0, 0, 0, 0, 0, 1)
  blush.addColorStop(0, happy ? '#fa7286af' : '#ff8b9196')
  blush.addColorStop(0.47, '#ff929656')
  blush.addColorStop(1, '#ff929600')
  oval(c, 0, 0, 1, 1, blush)
  c.restore()
  if (cat) {
    oval(c, 102, -60, 13, 22, '#ed6955', -0.32)
    oval(c, 108, 51, 21, 11, '#fd8872', -0.16)
  }
  if (blink || (happy && !['summer', 'abu', 'buling'].includes(id))) {
    arc(c, -60, 15, 0, blink ? 55 : -94, 61, 12, 15, shadow)
    if (!blink) arc(c, 47, -2, 61, 8, 73, -6, 7, shadow)
    c.restore()
    return
  }

  if (phoenix || cool) c.rotate(phoenix ? -0.14 : -0.08)
  const w = surprised ? 82 : cat ? 88 : cart ? 63 : phoenix || cool ? 77 : 69
  const h = surprised ? 118 : cat ? 94 : cart ? 104 : phoenix || cool ? 90 : 111
  const lid = sleepy ? -0.04 : focus ? -0.51 : !surprised && (phoenix || cool) ? -0.54 : -1
  const left = focus ? lid + 0.23 : lid
  const right = focus ? lid - 0.22 : lid
  const curve = sleepy ? 0.1 : -0.21
  c.save()
  c.scale(w, h)
  if (lid > -1) {
    c.beginPath()
    c.moveTo(-1, left)
    c.quadraticCurveTo(0, lid + curve, 1, right)
    c.lineTo(1, 1)
    c.lineTo(-1, 1)
    c.clip()
  }
  if (happy) {
    c.beginPath()
    c.moveTo(-1, 1)
    c.quadraticCurveTo(0, -0.04, 1, 1)
    c.lineTo(1, -1)
    c.lineTo(-1, -1)
    c.clip()
  }
  c.beginPath()
  c.ellipse(0, 0, 1, 1, 0, 0, Math.PI * 2)
  c.clip()
  const iris = c.createLinearGradient(0, -1, 0, 1)
  iris.addColorStop(0, shadow)
  iris.addColorStop(0.3, cart ? '#4276a8' : warm ? '#5f402f' : '#433551')
  iris.addColorStop(0.45, cart ? '#589acf' : new THREE.Color(shadow).lerp(new THREE.Color(color), 0.17).getStyle())
  iris.addColorStop(0.85, cart ? '#96d4ff' : color)
  iris.addColorStop(
    1,
    cart ? '#c5e8ff' : warm ? '#ffcf6f' : new THREE.Color(color).lerp(new THREE.Color('#c9f8ff'), 0.42).getStyle(),
  )
  c.fillStyle = iris
  c.fillRect(-1, -1, 2, 2)

  // 下沿是有色的玻璃反光。明暗交界保持柔和，不给虹膜另套一圈黑线。
  const gleam = warm ? '#ffdf82' : '#c5faff'
  const pool = c.createRadialGradient(0, 0.78, 0.06, 0, 0.92, 0.93)
  pool.addColorStop(0, gleam + '7d')
  pool.addColorStop(0.76, gleam + '32')
  pool.addColorStop(1, gleam + '00')
  oval(c, 0, 1, 0.9, 0.66, pool)
  const rim = c.createRadialGradient(0, 0, 0.74, 0, 0, 1)
  rim.addColorStop(0, shadow + '00')
  rim.addColorStop(0.91, shadow + '23')
  rim.addColorStop(1, shadow + '6e')
  oval(c, 0, 0, 1, 1, rim)
  c.scale(1 / w, 1 / h)
  if (id === 'summer' || id === 'roccia') {
    sparkle(c, 0, -3, 35, 53, id === 'summer' ? '#ffdd45' : side < 0 ? '#fff6a6' : '#ffcae9')
    sparkle(c, 0, -3, 16, 28, '#fff9ea')
  } else if (cart) {
    sparkle(c, 0, 16, 40, 73, '#4e94ba')
    sparkle(c, 0, 16, 35, 67, '#ffefb2')
    sparkle(c, 0, 14, 16, 39, '#fffaea')
  } else if (cat) sparkle(c, 0, 16, 16, 31, shadow + 'ba')
  if (surprised) oval(c, 0, -11, 15, 34, shadow + 'b9')
  // 两眼的反射来自同一扇窗，不能随镜像跑到相反方向。
  const shineY = sleepy ? 29 : focus ? -10 : cart ? -51 : lid > -1 ? -25 : -34
  const shine = sleepy ? 11 : lid > -1 ? 18 : 21
  oval(c, -side * (cart ? 24 : 28), shineY, shine, shine * 0.96, '#fffdfa')
  if (id !== 'rover-m' && !cart && !sleepy) oval(c, side * 33, 31, 7, 7, '#ffffffde')
  c.restore()
  if (lid > -1) {
    const lx = focus ? 0.92 : 0.88
    const rx = focus ? 0.74 : 0.9
    arc(c, -w * lx, left * h, 0, (lid + curve) * h, w * rx, right * h, 9, shadow)
    if (phoenix || cool) arc(c, w * 0.63, right * h - 4, w * 0.95, right * h, w * 1.11, right * h - 13, 6, shadow)
  }
  if (focus) arc(c, -w * 0.78, -h * 0.62, 0, -h * 0.73, w * 0.71, -h * 1.06, 8, ink)
  if (surprised) arc(c, -33, -h - 18, 0, -h - 41, 33, -h - 18, 6, ink)
  c.restore()
}

function mouth(c, { id }, expression) {
  c.save()
  c.translate(400, id === 'abu' ? 399 : 434)
  if (expression === 'surprised') {
    oval(c, 0, 0, 18, 23, '#83464b')
    oval(c, 0, 10, 12, 9, '#ffa3a0')
  } else if (expression === 'focus') arc(c, -16, 4, 0, -6, 16, 4, 6, ink)
  else if (expression === 'sleepy') arc(c, -12, 3, 0, 7, 12, 3, 5, ink)
  else if (id === 'abu' || id === 'buling') {
    if (id === 'abu') oval(c, 0, -19, 10, 6, '#75413b')
    if (expression === 'happy') {
      oval(c, 0, 12, 17, 17, '#8b4452')
      oval(c, 0, 19, 13, 9, '#ff9999')
    }
    for (const d of [-1, 1]) arc(c, 0, -5, d * 17, 15, d * 34, -6, 6, ink)
  } else if (expression === 'idle' && id === 'cart') {
    oval(c, 0, 0, 13, 17, '#ab6962')
    oval(c, 0, 1, 9, 13, '#ffc9bd')
  } else if (expression === 'happy') {
    c.beginPath()
    c.moveTo(-41, -13)
    c.quadraticCurveTo(0, -4, 41, -13)
    c.bezierCurveTo(33, 46, -33, 46, -41, -13)
    c.fillStyle = '#8a444e'
    c.fill()
    c.clip()
    oval(c, 0, 26, 34, 19, '#ff9591')
  } else {
    const calm = ['rover-m', 'roccia', 'galbrena'].includes(id)
    const w = calm ? 14 : 22
    arc(c, -w, 0, 0, calm ? 4 : 14, w, 0, calm ? 4 : 5, calm ? '#a852547a' : '#8c5154db')
  }
  c.restore()
}

export function createFaceTexture(charSpec, expression = 'idle', { blink = false } = {}) {
  if (typeof document === 'undefined') return new THREE.Texture()
  const canvas = document.createElement('canvas')
  canvas.width = 800
  canvas.height = 560
  const c = canvas.getContext('2d')
  if (!c) return new THREE.Texture()
  c.lineCap = 'round'
  for (const side of [-1, 1]) eye(c, charSpec, side, expression, blink)
  if (charSpec.id === 'abu') {
    sparkle(c, 400, 101, 34, 63, '#cf4334')
    sparkle(c, 400, 101, 8, 15, '#ffcb7f')
  }
  if (charSpec.id === 'cart') {
    arc(c, 400, 114, 400, 153, 400, 194, 1.65, '#794645')
    for (const [y, w, h] of [
      [121, 3.5, 6],
      [134, 7, 9],
      [154, 13, 16],
      [174, 6, 9],
      [187, 3, 5],
    ])
      sparkle(c, 400, y, w, h, '#573338')
    sparkle(c, 400, 154, 3.5, 5, '#f6cc87')
  }
  mouth(c, charSpec, expression)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 4
  return map
}

export function createFaceMaterial(charSpec) {
  const mat = new THREE.MeshBasicMaterial({
    map: createFaceTexture(charSpec, charSpec.defaultExpression || 'idle'),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    toneMapped: false,
  })
  mat.name = 'Face'
  return mat
}
