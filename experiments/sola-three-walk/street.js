import * as T from 'three'
import { houses, trees, fences, lampXs, benches } from './layout.js'
export { houses } from './layout.js'
import { landmarks } from './landmarks.js'
import {
  group,
  form,
  box,
  soft,
  bud,
  ball,
  cyl,
  rod,
  shadow,
  label,
  pick,
  glow,
  surface,
  texture,
  half,
  PI,
  tau,
  seeded,
  newStage,
} from './craft.js'
import { bench, flower, planter, shrub, fence, tree, lamp, fireflies, rain } from './garden.js'

const pathZ = x => 4.35 + Math.sin(x * 0.27) * 0.35
export const bridgeY = (x, z) =>
  z > 8.72 && x > -3.91 && x < -1.55
    ? 0.082
    : Math.abs(x - 29) < 4 && z > 2.45 && z < 6.4
      ? 0.055 + 0.33 * (1 - ((x - 29) / 4) ** 2)
      : 0
function soil(r) {
  return texture(4096, 1536, (c, w, h) => {
    c.scale(w / 80, h / 30)
    c.translate(20, 15)
    c.fillStyle = '#9bc96a'
    c.fillRect(-20, -15, 80, 30)
    for (let j = 0; j < 1200; j++) {
      c.fillStyle = pick(r, ['#77ac4d21', '#b7db674a', '#c5db6745', '#739e4623'])
      c.beginPath()
      c.ellipse(r() * 80 - 20, r() * 30 - 15, r() * 1.8 + 0.1, 0.1 + r() * 0.82, r() * 1.4, 0, tau)
      c.fill()
    }
    for (let j = 0; j < 13000; j++) {
      const x = r() * 80 - 20,
        z = r() * 30 - 15
      c.fillStyle = pick(r, ['#e9e9845c', '#ffffff3d', '#478c4454', '#52874259'])
      c.beginPath()
      c.moveTo(x, z)
      const dx = 0.05 + r() * 0.11
      c.lineTo(x + dx, z - 0.05 - r() * 0.13)
      c.lineTo(x + 2 * dx, z)
      c.fill()
    }
    for (const [width, co] of [
      [3.7, '#88b255'],
      [3.53, '#e4b979'],
      [3.36, '#f0cf94'],
    ]) {
      c.lineWidth = width
      c.strokeStyle = co
      c.lineCap = 'round'
      c.lineJoin = 'round'
      c.beginPath()
      c.moveTo(-20, pathZ(-20))
      for (let i = -19; i < 62; i += 0.5) c.lineTo(i, pathZ(i))
      for (const house of houses) {
        c.moveTo(house.x, pathZ(house.x))
        c.lineTo(house.x, -0.3)
      }
      c.moveTo(2.3, 4.9)
      c.quadraticCurveTo(0.8, 5.3, -0.8, 7.2)
      c.lineTo(-3.1, 10)
      c.stroke()
    }
    for (let i = 0; i < 4600; i++) {
      const x = r() * 69 - 14,
        y = pathZ(x) + (r() - 0.5) * 3.28
      c.fillStyle = pick(r, ['#ffeac15e', '#dda96954', '#f7dda454'])
      c.beginPath()
      c.ellipse(x, y, 0.04 + r() * 0.18, 0.03 + r() * 0.09, r() - 0.5, 0, tau)
      c.fill()
    }
    for (let i = 0; i < 3000; i++) {
      const x = r() * 69 - 14,
        y = pathZ(x) + (r() > 0.5 ? 1 : -1) * (1.6 + 0.4 * r())
      c.fillStyle = pick(r, ['#84af5a', '#b8d86f', '#e4c17d', '#f3d39b'])
      c.beginPath()
      c.arc(x, y, 0.018 + r() * 0.085, 0, tau)
      c.fill()
    }
  })
}

function shoreline(stage, r) {
  const g = stage.props
  const land = new T.MeshLambertMaterial({ map: soil(r) })
  const water = new T.ShaderMaterial({
    uniforms: { time: { value: 0 }, tint: { value: new T.Color('#63d9d2') } },
    vertexShader: `varying vec3 w; void main(){vec4 p=modelMatrix*vec4(position,1.); w=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`,
    fragmentShader: `uniform float time;uniform vec3 tint;varying vec3 w;
    void main(){
      float n=sin(w.z*3.3+sin(w.x*1.73+time*1.3)*.55+time*1.7)*.5+.5;
      float light=sin(w.z*14.0+sin(w.x*2.4+time)*.63+time*1.13)*.5+.5;
      float shine=smoothstep(.95,1.,light)*smoothstep(.55,.99,sin(w.z*9.5+w.x*3.+time));
      float bank=min(abs(w.z-9.65),max(9.65-w.z,0.)>0.?abs(abs(w.x-29.)-2.88):abs(w.z-9.65));
      float foam=1.-smoothstep(.08,.57,bank+n*.18);
      gl_FragColor=vec4(mix(tint*mix(.61,1.09,n*.41+light*.28),vec3(1.),shine*.52+foam*.45),1.);
      #include <colorspace_fragment>
    }`,
  })
  surface(stage.scene, water, 19, -0.49, 2, 130, 96).castShadow = false
  const target = new T.Color()
  stage.updates.push((t, sky) => {
    water.uniforms.time.value = t
    target.set(sky === 'sun' ? '#66d9d5' : sky === 'rain' ? '#689bb8' : '#ecaa86')
    water.uniforms.tint.value.lerp(target, 0.1)
  })
  for (const [l, h] of [
    [-20, 26.1],
    [31.9, 60],
  ]) {
    const geo = new T.PlaneGeometry(h - l, 24.6)
    const uv = geo.getAttribute('uv')
    for (let j = 0; j < uv.count; j++) uv.setXY(j, (l + 20 + uv.getX(j) * (h - l)) / 80, 0.18 + 0.82 * uv.getY(j))
    const ground = form(stage.scene, geo, land, (h + l) / 2, 0, -2.7, 1, 1, 1, -half)
    ground.castShadow = false
    box(g, '#c68a55', (h + l) / 2, -0.43, -2.7, h - l, 0.84, 24.6)
    for (let i = l + 0.1; i < h; i += 0.6) {
      soft(g, '#86ad55', i, -0.075, 9.53, 0.8, 0.175, 0.42)
      if (r() < 0.54) form(g, 'stone', '#bda288', i, -0.41, 9.75, 0.74 + r() * 0.4, 0.45 + r() * 0.48, 0.69, 0, i)
    }
  }
  for (let z = -14; z < 9.2; z += 0.68)
    for (const dir of [-1, 1]) {
      const x = 29 + dir * 2.94
      soft(g, '#7bac4a', x, -0.084, z, 0.49, 0.17, 0.9)
      form(
        g,
        'stone',
        pick(r, ['#a39987', '#ad9f89', '#bfb29c', '#b6a58e']),
        x - dir * 0.13,
        -0.41,
        z,
        0.77,
        0.72 + r() * 0.44,
        0.91 + r() * 0.27,
        0,
        z,
      )
      if (r() < 0.45 && (z < 2.1 || z > 6.72)) shrub(g, r, x + dir * 0.25, z, 0.58 + r() * 0.2)
    }
  for (let i = 0; i < 26; i++) {
    const x = 29 - 3.86 + (i * 7.72) / 25
    const h = bridgeY(x, 4.4)
    soft(g, i % 2 ? '#c88752' : '#da985c', x, h - 0.091, 4.4, 0.299, 0.17, 3.62, 0, 0, -0.037 * (x - 29))
    for (const z of [2.94, 5.87]) cyl(g, '#674739', x, h, z, 0.033, 0.016)
  }
  for (const z of [2.75, 6.05]) {
    let prev
    for (let i = 0; i <= 6; i++) {
      const x = 25.3 + (7.4 * i) / 6,
        y = bridgeY(x, z)
      soft(g, '#97543a', x, y + 0.31, z, 0.21, 1.4, 0.21)
      soft(g, '#f2c77c', x, y + 1.08, z, 0.27, 0.15, 0.27)
      if (prev) {
        rod(g, '#964a35', prev.x, prev.y + 0.95, z, x, y + 0.95, z, 0.084)
        rod(g, '#c77748', prev.x, prev.y + 0.53, z, x, y + 0.53, z, 0.044)
      }
      prev = { x, y }
    }
  }
}
function roof(g, r, w, d, h, y, palette, trim) {
  const span = Math.hypot(h, d * 0.5)
  for (const sign of [1, -1]) {
    const face = group(g, 0, y + h, 0, sign < 0 ? PI : 0)
    face.rotation.order = 'YXZ'
    face.rotation.x = Math.atan2(h, d * 0.5)
    box(face, palette[0], 0, -0.105, span / 2, w, 0.24, span)
    const n = Math.ceil(w / 0.75),
      m = Math.ceil(span / 0.495)
    for (let j = 0; j < m; j++) {
      const shift = (j % 2) * 0.5
      for (let k = 0; k < n + (j % 2); k++) {
        const cut = j % 2 === 1 && (k === 0 || k === n)
        let x = -w / 2 + ((k + 0.5 - shift) * w) / n
        if (cut) x += k === 0 ? (0.25 * w) / n : (-0.25 * w) / n
        soft(
          face,
          pick(r, palette),
          x,
          0.066,
          ((j + 0.51) * span) / m,
          (w / n) * (cut ? 0.5 : 1),
          0.138,
          span / m + 0.112,
          -0.097,
        )
      }
    }
    for (const p of [-1, 1]) soft(face, trim, p * (w / 2 + 0.01), 0.022, span / 2, 0.165, 0.205, span + 0.23)
    soft(face, trim, 0, -0.059, span, w + 0.15, 0.245, 0.18)
  }
  soft(g, palette[0], 0, y + h + 0.08, 0, w + 0.26, 0.22, 0.31)
}

function windowBox(g, x, y, w, h, trim, frame, r, flowers = true) {
  const q = group(g, x, y, 0.025)
  soft(q, frame, 0, 0, 0, w + 0.34, h + 0.34, 0.12)
  box(q, trim, 0, 0, 0.071, w + 0.19, h + 0.19, 0.076)
  box(q, '#537878', 0, 0, 0.12, w, h, 0.05)
  for (const i of [-1, 1])
    for (const j of [-1, 1]) {
      box(q, j > 0 ? '!#fff3b3' : '!#ffcd80', i * w * 0.244, j * h * 0.24, 0.153, w * 0.436, h * 0.433, 0.04)
    }
  for (const i of [-1, 1]) {
    box(q, trim, i * w * 0.4, 0, 0.19, w * 0.12, h, 0.05)
    box(q, trim, 0, i * (h * 0.5 + 0.04), 0.12, w + 0.44, 0.095, 0.35)
  }
  box(q, frame, 0, 0, 0.172, w, 0.07, 0.065)
  box(q, frame, 0, 0, 0.172, 0.07, h, 0.06)
  if (!flowers) return
  soft(q, frame, 0, -h / 2 - 0.11, 0.33, w + 0.39, 0.35, 0.47)
  soft(q, trim, 0, -h / 2 + 0.035, 0.33, w + 0.45, 0.072, 0.53)
  for (let i = 0; i < 9; i++) {
    const u = ((i - 4) * w) / 8
    bud(q, pick(r, ['#659337', '#87b759', '#6a9844']), u, -h / 2 + 0.14, 0.34, 0.39, 0.26 + r() * 0.3, 0.38)
    flower(q, u, -h / 2 + 0.36 + r() * 0.11, 0.38, pick(r, ['#ff7267', '#ffd044', '#fff6d5']), 0.146)
  }
}

function door(g, house) {
  const { timber, door: c, trim } = house
  soft(g, timber, 0, 1.21, 0.046, 2.04, 2.61, 0.28)
  soft(g, trim, 0, 1.23, 0.18, 1.83, 2.49, 0.22)
  soft(g, c, 0, 1.17, 0.302, 1.58, 2.37, 0.071)
  for (const side of [-1, 1]) {
    soft(g, '#213e4a', side * 0.34, 0.58, 0.341, 0.57, 0.79, 0.07)
    soft(g, c, side * 0.34, 0.58, 0.38, 0.478, 0.686, 0.054)
  }
  soft(g, '#ffc777', 0, 1.67, 0.357, 1.18, 0.99, 0.048)
  box(g, '!#fff1ba', 0, 1.67, 0.395, 1.07, 0.87, 0.03)
  box(g, c, 0, 1.67, 0.405, 1.15, 0.077, 0.044)
  box(g, c, 0, 1.67, 0.405, 0.074, 0.92, 0.043)
  ball(g, '#f1b346', 0.57, 1.02, 0.421, 0.173)
  soft(g, '#c99b6c', 0, 0.061, 0.45, 2.5, 0.12, 0.99)
  soft(g, '#ead1a2', 0, 0.03, 0.91, 2.79, 0.074, 0.49)
  for (let i = 0; i < 5; i++)
    soft(g, '#f1dfa7', 0, 0.01, 1.43 + i * 0.49, 1.66 - (i % 2) * 0.12, 0.043, 0.419, 0, 0.04 * Math.sin(i))
}
function house(stage, r, h) {
  const { facade, timber, width: w, trim, door: color, x, id } = h
  const hall = id === 'hall',
    cafe = id === 'cafe'
  const height = hall ? 3.69 : 3.05
  const g = group(stage.props, x, 0, 0)
  box(g, facade, 0, height * 0.5, -2.79, w, height, 5.58)
  soft(g, timber, 0, 0.27, -2.78, w + 0.17, 0.5, 5.73)
  for (let j = 0; j < Math.floor(w / 0.69); j++)
    box(g, j % 2 ? '#ae7851' : '#c98b5d', -w / 2 + 0.35 + j * 0.697, 0.244, 0.103, 0.647, 0.315, 0.12)
  box(g, trim, 0, 0.54, -2.78, w + 0.26, 0.149, 5.86)
  for (let j = 0; j < 12; j++) {
    const bx = (r() - 0.5) * w * 0.87
    const by = 0.64 + r() * (height - 1.15)
    box(g, hall ? '#c47753' : '#f3c78e', bx, by, 0.005, 0.42, 0.12, 0.02)
  }
  for (const dir of [-1, 1]) {
    for (const k of [1.22, w / 2 - 0.14]) {
      soft(g, hall ? trim : timber, k * dir, height / 2, 0, 0.224, height, 0.25)
      soft(g, trim, k * dir, 0.37, 0.04, 0.31, 0.78, 0.31)
    }
    windowBox(g, dir * (w / 4 + 0.56), hall ? 1.99 : 1.62, w / 2 - 2.16, hall ? 2.24 : 1.44, trim, timber, r, !cafe)
    const e = group(g, (w / 2) * dir, 0, -2.68, dir * half)
    windowBox(e, 0, 1.62, 1.84, 1.48, trim, timber, r)
    planter(g, (w / 2) * dir, 0, 0.53, 0.97, '#cb6746', true)
    const f = glow(stage.scene, '#ffb739', x + dir * 1.247, 2.25, 0.542, 1.33)
    stage.updates.push((t, sky) => {
      f.material.opacity = sky === 'sun' ? 0.2 : 0.63 + 0.065 * Math.sin(t * 4)
    })
    cyl(g, timber, dir * 1.226, 2.23, 0.27, 0.13, 0.475)
    cyl(g, '!#ffdd8e', dir * 1.226, 2.23, 0.311, 0.142, 0.347)
    form(g, 'cone', color, dir * 1.226, 2.472, 0.31, 0.39, 0.167, 0.39)
  }
  box(g, trim, 0, height - 0.18, -2.8, w + 0.22, 0.23, 5.96)
  const ridge = hall ? 1.94 : 1.77
  roof(group(g, 0, 0, -2.78), r, w + 0.79, 6.59, ridge, height, h.roof, trim)
  for (const dir of [-1, 1]) {
    const side = group(g, dir * (w / 2 - 0.11), height, -2.78, dir * half)
    for (let i = 0; i < 11; i++) box(side, facade, 0, (i * ridge) / 11, 0, 5.65 * (1 - i / 11), ridge / 11 + 0.02, 0.18)
  }
  if (!hall) {
    soft(g, '#ae5a46', w * 0.31, 4.47, -3.5, 0.82, 1.77, 0.88)
    for (let j = 0; j < 3; j++) box(g, '#f09d6e', w * 0.31, 4.79 + j * 0.2, -3.5, 0.86, 0.058, 0.92)
    soft(g, '#e2bb90', w * 0.31, 5.39, -3.5, 1.05, 0.21, 1.11)
  }
  door(g, h)
  if (cafe) {
    // Scalloped canvas awning, shop sign and two tables along the street.
    for (let i = 0; i < 19; i++) {
      const col = i % 2 ? '#fff4cd' : '#e86243'
      soft(g, col, (i - 9) * 0.54, 2.875, 0.713, 0.55, 0.093, 1.65, 0.34)
      soft(g, col, (i - 9) * 0.54, 2.511, 1.47, 0.55, 0.34, 0.094)
      bud(g, col, (i - 9) * 0.54, 2.38, 1.469, 0.536, 0.25, 0.096)
    }
    for (const dir of [-1, 1]) {
      cyl(g, '#91432e', dir * 4.97, 1.24, 1.31, 0.053, 2.49)
      const q = group(g, dir * 3.43, 0, 1.96)
      shadow(q, 0, 0, 2.57, 1.7)
      cyl(q, timber, 0, 0.42, 0, 0.12, 0.78)
      cyl(q, '#a25736', 0, 0.79, 0, 0.632, 0.104)
      cyl(q, '#ffe8b2', 0, 0.86, 0, 0.627, 0.086)
      cyl(q, '#f7edd1', -0.21, 0.953, 0.16, 0.117, 0.148)
      cyl(q, '#814c35', -0.21, 1.032, 0.16, 0.099, 0.011)
      planter(q, 0.28, 0.91, -0.13, 0.341, '#be6640', true)
      for (const side of [-1, 1]) {
        cyl(q, '#326861', side * 0.987, 0.257, 0, 0.077, 0.514)
        cyl(q, '#ef9764', side * 0.987, 0.496, 0, 0.336, 0.106)
        soft(q, '#468c7d', side * 1.25, 0.784, 0, 0.132, 0.56, 0.627)
      }
    }
    soft(g, '#7c4630', 0, 4.09, 0.235, 4, 1.035, 0.3)
    label(g, '家 庭 餐 厅', 0, 4.09, 0.39, 3.81, 0.92, '#fff5d4', '#27584f', 77)
    for (const dir of [-1, 1]) rod(g, '#704b2c', dir * 1.4, 3.36, 0.18, dir * 1.4, 4.16, 0.18, 0.06)
  } else if (hall) {
    const tower = group(g, 0, 0, -0.875)
    soft(tower, trim, 0, 4.62, 0, 2.48, 3.33, 2.53)
    soft(tower, timber, 0, 4.39, 1.262, 2.185, 1.86, 0.122)
    const clock = group(tower, 0, 0.079, 0.172)
    cyl(clock, '#995931', 0, 4.48, 1.38, 0.856, 0.14, half)
    cyl(clock, '!#fff3cf', 0, 4.48, 1.466, 0.776, 0.08, half)
    for (let i = 0; i < 12; i++) {
      const a = (i * tau) / 12
      box(clock, '#784c38', Math.sin(a) * 0.64, 4.48 + Math.cos(a) * 0.64, 1.524, 0.053, 0.119, 0.022, 0, 0, -a)
    }
    rod(clock, '#634133', 0, 4.48, 1.55, -0.264, 4.71, 1.55, 0.033)
    rod(clock, '#634133', 0, 4.48, 1.56, 0.44, 4.635, 1.56, 0.031)
    soft(tower, timber, 0, 5.885, 0, 2.67, 0.255, 2.7)
    const cone = new T.ConeGeometry(2.14, 1.64, 4)
    form(tower, cone, h.roof[0], 0, 6.795, 0, 1, 1, 1, 0, PI / 4)
    ball(tower, '#ffc76c', 0, 7.64, 0, 0.229)
    soft(tower, trim, 0, 3.027, 1.424, 3.88, 0.18, 1.12)
    label(tower, '管 弦 乐 社', 0, 3.103, 2.019, 2.54, 0.538)
    for (const d of [-1, 1]) {
      cyl(tower, trim, 1.67 * d, 1.59, 1.76, 0.131, 2.79)
      cyl(tower, trim, 1.67 * d, 0.245, 1.76, 0.225, 0.49)
      cyl(tower, '#e8b56b', 1.67 * d, 2.8, 1.76, 0.218, 0.18)
    }
  } else {
    const cabin = group(g, 0, 0, -0.62)
    for (let i = 0; i < 9; i++) box(cabin, trim, 0, 3.04 + i * 0.122, 0.62, 3.11 - i * 0.315, 0.15, 0.16)
    for (const dir of [-1, 1]) {
      const sh = group(cabin, 0, 4.239, 0)
      sh.rotation.z = -dir * 0.64
      soft(sh, timber, dir * 1.022, 0, 0, 2.28, 0.19, 2.51)
      for (let i = 0; i < 5; i++)
        for (let j = 0; j < 5; j++)
          soft(sh, pick(r, h.roof), dir * (0.21 + i * 0.448), 0.109, (j - 2) * 0.496, 0.49, 0.174, 0.5)
      soft(sh, trim, dir * 1.022, 0, 1.263, 2.28, 0.17, 0.12)
    }
    cyl(cabin, timber, 0, 3.46, 0.89, 0.477, 0.36, half)
    cyl(cabin, '!#ffd779', 0, 3.46, 1.087, 0.393, 0.085, half)
    box(cabin, timber, 0, 3.46, 1.143, 0.765, 0.077, 0.06)
    box(cabin, timber, 0, 3.46, 1.143, 0.076, 0.783, 0.06)
    soft(g, timber, -1.94, 1.11, 1.05, 0.127, 1.28, 0.127)
    soft(g, '#c54942', -1.94, 1.388, 1.08, 0.618, 0.452, 0.537)
    soft(g, '#8e3b34', -1.94, 1.65, 1.08, 0.714, 0.122, 0.632)
    soft(g, '#ffe6a0', -1.94, 1.465, 1.37, 0.391, 0.055, 0.04)
  }
}

function extras(s, r) {
  const g = s.props
  for (const [x, z, d] of trees) {
    tree(g, r, x, z, d)
  }
  // The fruit tree and the wooden harvest box are usable.
  tree(g, r, -4.48, 1.98, 0.85, true)
  const boxRoot = group(g, -3.36, 0, 2.51, -0.22)
  soft(boxRoot, '#b77b40', 0, 0.244, 0, 0.946, 0.438, 0.733)
  for (let i = 0; i < 3; i++) box(boxRoot, '#e9b16a', 0, 0.124 + i * 0.163, 0.369, 0.982, 0.102, 0.054)
  for (let j = 0; j < 7; j++) bud(boxRoot, '#f9b331', ((j % 3) - 1) * 0.26, 0.539, r() * 0.36 - 0.18, 0.244)
  for (let x = -18; x < 59; x += 2.24) {
    if (x > 26 && x < 32) continue
    tree(g, r, x, -8 + r() * 1.6, 1.14 + r() * 0.53)
    if (Math.min(...houses.map(k => Math.abs(k.x - x))) > 5.4) tree(g, r, x + 0.12, -3, 0.87 + r() * 0.56)
  }
  for (const [a, b] of fences) {
    fence(g, a, b, 1.84)
    for (let x = a; x < b; x += 0.86) shrub(g, r, x, 1.26, 0.72, r() < 0.6)
  }
  for (const x of lampXs) {
    lamp(s, x, 2.45)
  }
  for (const [x, z] of benches) {
    bench(g, x, z, PI)
  }
  for (let x = -13; x < 53; x += 1.12) {
    if ((x < 26 || x > 32) && (x < -4.6 || x > -0.3)) {
      shrub(g, r, x, 9.62, 0.74 + r() * 0.36, r() < 0.32)
    }
  }
  for (let i = 0; i < 269; i++) {
    const x = r() * 61 - 11,
      z = pathZ(x) + (r() < 0.5 ? -1 : 1) * (1.97 + r() * 1.33)
    if ((x > 25 && x < 33) || houses.some(h => Math.abs(x - h.x) < 1.97)) continue
    for (let j = 0; j < 3; j++)
      bud(
        g,
        pick(r, ['#679948', '#76a638', '#c4d455']),
        x + j * 0.072,
        0.075,
        z,
        0.099,
        0.204,
        0.082,
        0,
        0,
        0.43 - j * 0.42,
      )
    if (i % 3 === 0) flower(g, x, 0.161, z, pick(r, ['#ffedb8', '#fff3e7', '#ff9d45', '#f38869']), 0.123)
  }
  const jetty = group(g, -2.73, 0, 10.36)
  for (let i = 0; i < 11; i++) soft(jetty, i % 2 ? '#aa6a40' : '#c38b54', 0, 0.029, (i - 5) * 0.32, 2.38, 0.091, 0.306)
  for (const dir of [-1, 1])
    for (const z of [-1.49, 1.49]) {
      cyl(jetty, '#81583c', dir * 1.085, -0.09, z, 0.122, 0.813)
      cyl(jetty, '#e2c088', dir * 1.085, 0.254, z, 0.138, 0.139)
    }
  for (let i = 0; i < 9; i++) {
    const t = seeded(i + 211)
    const bird = group(s.scene)
    const wings = []
    for (const dir of [-1, 1]) {
      const hinge = group(bird)
      bud(hinge, i % 2 ? '!#ffbe54' : '!#fff9d2', dir * 0.074, 0, 0, 0.153, 0.022, 0.19, 0.2, dir * 0.37)
      wings.push(hinge)
    }
    const x = t() * 53 - 7,
      z = t() * 4.6 + 1.87
    s.updates.push((u, sky) => {
      bird.visible = sky !== 'rain'
      bird.position.set(
        x + Math.sin(u * 0.64 + i) * 1.47,
        0.72 + 0.27 * Math.sin(u * 2.55 + i),
        z + 1.25 * Math.sin(u * 0.81 + i),
      )
      wings[0].rotation.z = Math.sin(u * 17 + i) * 1.04
      wings[1].rotation.z = -wings[0].rotation.z
    })
  }
}
export function buildLane() {
  const s = newStage('lane'),
    r = seeded(2407)
  shoreline(s, r)
  for (const h of houses) house(s, r, h)
  extras(s, r)
  landmarks(s)
  fireflies(s)
  rain(s)
  s.finish()
  return s
}
