import * as T from 'three'
import {
  group,
  box,
  soft,
  ball,
  bud,
  form,
  cyl,
  band,
  rod,
  surface,
  createGlowDisc,
  texture,
  half,
  tau,
  PI,
  seeded,
  pick,
} from '../core/craft.js'
import { batchPaint } from './greybox-buildings.js'

const cream = '#fff1d5',
  stone = '#dacbb6',
  dark = '#584032',
  walnut = '#996041',
  honey = '#d7a366',
  bronze = '#c39248',
  slate = '#344354',
  sage = '#82ae85',
  orange = '#d36c48',
  blue = '#608bb2',
  chalk = '#254947'
const pairs = [-1, 1]
const paper = ['#f4daa8', '#da956c', '#759999', '#efd2bc', '#ae6a59', '#6592ae']

// Canvas paint stays on the model. A swatch is also available to the headless Blender exporter.
function painted(width, height, color, draw) {
  const map = texture(width, height, (c, w, h) => {
    c.fillStyle = color
    c.fillRect(0, 0, w, h)
    draw(c, w, h)
  })
  const mat = new T.MeshLambertMaterial({ map })
  mat.userData.swatch = color
  return mat
}
function type(c, text, x, y, size, color, maxWidth, face = '"Microsoft YaHei"') {
  c.font = 'bold ' + size + 'px ' + face + ', sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillStyle = color
  c.fillText(text, x, y, maxWidth)
}
function card(text, bg = cream, fg = dark) {
  return painted(256, 96, bg, (c, w, h) => {
    c.strokeStyle = fg
    c.lineWidth = 3
    c.strokeRect(7, 7, w - 14, h - 14)
    type(c, text, w / 2, h / 2, 51, fg, w - 33)
  })
}
function tube(g, color, points, radius) {
  const curve = new T.CatmullRomCurve3(points.map(p => new T.Vector3(...p)))
  return form(g, new T.TubeGeometry(curve, 4 * points.length, radius, 6), color)
}
function glass(color = '#a3e1ec', opacity = 0.15) {
  return new T.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
}

// Draw the woven rugs into the floor itself so feet and contact shadows share one datum.
function floorboards(g, spec, r, walkThrough) {
  const { width: w, depth: d, palette: p } = spec
  const key = spec.id.split(':')[1]
  const tile = key === 'council'
  const shop = key === 'shop'
  const color =
    {
      shop: '#b4a699',
      council: '#9d8f88',
      class: '#ccad87',
      restaurant: '#b59370',
      rehearsal: '#cd9f79',
      home: '#ccab87',
    }[key] ?? p.floor
  const mat = painted(1024, 704, color, (c, W, H) => {
    const stride = tile ? 80 : shop ? 46 : 31
    const length = tile ? 80 : shop ? 358 : 203
    c.save()
    if (shop) {
      c.translate(W, 0)
      c.rotate(half)
    }
    for (let j = 0; j < (shop ? W : H); j += stride)
      for (let i = tile ? 0 : -r() * length; i < (shop ? H : W); i += length) {
        c.fillStyle = pick(r, ['#ffefcb21', '#743e2412', '#fffffa29', '#66362613'])
        c.fillRect(i, j, length - 1, stride - 1)
        c.strokeStyle = tile ? '#fff8df4d' : shop ? '#66423372' : '#66432742'
        c.lineWidth = shop ? 1.65 : 1
        c.strokeRect(i, j, length, stride)
        c.fillStyle = '#fffdec36'
        c.fillRect(i + 1, j + 1, length - 2, 1.3)
        if (!tile) {
          for (let k = 0; k < 10; k++) {
            const x = i + r() * (length - 132),
              y = j + r() * (stride - 6) + 3
            c.strokeStyle = k % 2 ? '#6e452218' : '#fff7da26'
            c.beginPath()
            c.moveTo(x, y)
            c.bezierCurveTo(x + 40, y + 4, x + 93, y - 4, x + 91 + 39 * r(), y)
            c.stroke()
          }
          if (r() < 0.22) {
            c.beginPath()
            c.ellipse(i + 30 + r() * 117, j + 18, 8 + r() * 12, 1.6, 0, 0, tau)
            c.strokeStyle = '#82533536'
            c.stroke()
          }
        }
      }
    c.restore()
    c.translate(W / 2, H / 2)
    c.scale(W / w, H / d)
    function rug(x, z, width, depth, color, trim) {
      const a = x - width / 2,
        b = z - depth / 2
      c.fillStyle = color
      c.fillRect(a, b, width, depth)
      c.strokeStyle = trim
      for (const offset of [0.108, 0.239]) {
        c.lineWidth = offset * 0.344
        c.strokeRect(a + offset, b + offset, width - 2 * offset, depth - 2 * offset)
      }
      c.globalAlpha = 0.21
      c.lineWidth = 0.022
      for (let i = 0.15; i < depth; i += 0.106) {
        c.beginPath()
        c.moveTo(a, b + i)
        c.lineTo(a + width, b + i)
        c.stroke()
      }
      c.globalAlpha = 1
      for (const sx of pairs)
        for (const sz of pairs) {
          c.save()
          c.translate(x + sx * (width / 2 - 0.33), z + sz * (depth / 2 - 0.33))
          c.rotate(PI / 4)
          c.fillStyle = trim
          c.fillRect(-0.107, -0.107, 0.214, 0.214)
          c.restore()
        }
    }
    if (key === 'home') rug(-4, -0.45, 5.69, 4.83, '#87a2ab', '#f1dfbc')
    if (key === 'restaurant') for (const s of pairs) rug(s * 4.6, 0.6, 4.2, 3.67, '#aa5543', '#e5bf80')
    if (key === 'rehearsal') rug(-4.51, -1.92, 4.71, 4.42, '#904855', '#edc782')
    if (key === 'council') rug(-4.4, 0.6, 4.06, 3.325, '#54717b', '#c4b49b')
    if (key === 'club') rug(-2.5, 0, 6.334, 3.441, '#629c95', '#f7e6b6')
    if (key === 'museum') {
      c.strokeStyle = '#946740'
      c.lineWidth = 0.149
      c.strokeRect(-7.21, -4.73, 14.42, 9.21)
      c.strokeStyle = '#f7ca83'
      c.lineWidth = 0.053
      c.strokeRect(-7.08, -4.6, 14.16, 8.95)
      rug(0, -0.385, 6.72, 4.159, '#9f6151', '#eac481')
    }
    for (const [dx, dz] of [
      [2.2, 0],
      [0, 2.1],
    ]) {
      const grad = c.createLinearGradient(-w / 2, -d / 2, -w / 2 + dx, -d / 2 + dz)
      grad.addColorStop(0, '#472739b0')
      grad.addColorStop(0.37, '#4e354338')
      grad.addColorStop(1, '#56374500')
      c.fillStyle = grad
      c.fillRect(-w / 2, -d / 2, w, d)
    }
    // A soft ambient contact remains when overcast skies remove directional shadows.
    for (const o of spec.obstacles) {
      c.save()
      c.translate(o.x, o.z)
      c.scale(o.w * 0.761, o.d * 0.817)
      const shade = c.createRadialGradient(0, 0, 0.17, 0, 0, 1)
      shade.addColorStop(0, '#392b4154')
      shade.addColorStop(0.6, '#3126362c')
      shade.addColorStop(1, '#392b4100')
      c.fillStyle = shade
      c.fillRect(-1, -1, 2, 2)
      c.restore()
    }
    const wash = c.createLinearGradient(-w / 2, 0, w / 2, d / 2)
    wash.addColorStop(0, '#ffe6c708')
    wash.addColorStop(0.75, '#4937532c')
    wash.addColorStop(1, '#59405015')
    c.fillStyle = wash
    c.fillRect(-w / 2, -d / 2, w, d)
  })
  const floor = surface(g, mat, 0, 0, 0, w, d)
  floor.name = 'Floorboards'
  floor.castShadow = false
  if (walkThrough) return
  box(g, dark, 0, -0.432, 0, w + 0.58, 0.741, d + 0.58)
  box(g, p.trim, 0, -0.467, 0, w + 0.616, 0.3, d + 0.616)
  box(g, honey, 0, -0.149, 0, w + 0.641, 0.125, d + 0.641)
  box(g, cream, 0, -0.072, 0, w + 0.609, 0.122, d + 0.613)
  for (const s of pairs) {
    for (const x of [1.89, 5.94, 7.92]) cyl(g, bronze, x * s, -0.46, d / 2 + 0.321, 0.069, 0.055, half)
  }
}

// A window and the light entering through it use the same sill, mullions and span.
// Values are measured in the window's own coordinates, looking out from the room.
function openings(spec, key, height) {
  const { width: w, depth: d } = spec
  const shop = key === 'shop',
    tall = key === 'museum' || key === 'council'
  const sill = shop ? 0.16 : tall ? 0.39 : 0.73
  const windows = [
    {
      x: -w / 2 - 0.02,
      z: -0.23,
      w: d - 1.54,
      sill,
      h: height - 0.46 - sill,
      yaw: half,
      panes: shop ? 4 : key === 'rehearsal' ? 6 : 7,
      bars: shop ? [] : tall ? [0.31, 0.81] : [0.67],
    },
  ]
  const back = { restaurant: [0, 8.8, 0.51, 7], council: [0, w - 1.06, 0.39, 9] }[key]
  if (back) {
    const [x, span, bottom, panes] = back
    windows.push({
      x,
      z: -d / 2 - 0.02,
      w: span,
      sill: bottom,
      h: height - 0.46 - bottom,
      yaw: 0,
      panes,
      bars: [0.25, 0.81],
    })
  }
  return windows
}

// The stage has no shadow map. Project the actual furniture once when building the room.
// Drawing a single opaque mask prevents individual slats, leaves or legs darkening each other.
function castSilhouettes(c, fixtures, dx, dz) {
  const matrix = new T.Matrix4(),
    v = new T.Vector3()
  const cross = (a, b, p) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)
  function silhouette(geom, m) {
    const pts = []
    function push() {
      v.applyMatrix4(m)
      pts.push({ x: v.x + v.y * dx, z: v.z + v.y * dz })
    }
    // Project the rim and profile of turned furniture rather than a rectangular proxy.
    if (geom.type === 'CylinderGeometry' || geom.type === 'LatheGeometry') {
      const pos = geom.attributes.position
      const n =
        geom.type === 'CylinderGeometry'
          ? (geom.parameters.radialSegments + 1) * (geom.parameters.heightSegments + 1)
          : pos.count
      for (let j = 0; j < n; j++) {
        v.fromBufferAttribute(pos, j)
        push()
      }
    } else if (geom.type === 'ExtrudeGeometry') {
      const { shapes, options } = geom.parameters
      for (const p of shapes.getPoints(12))
        for (const z of [0, options.depth]) {
          v.set(p.x, p.y, z)
          push()
        }
    } else {
      if (!geom.boundingBox) geom.computeBoundingBox()
      const { min, max } = geom.boundingBox
      for (const x of [min.x, max.x])
        for (const y of [min.y, max.y])
          for (const z of [min.z, max.z]) {
            v.set(x, y, z)
            push()
          }
    }
    pts.sort((a, b) => a.x - b.x || a.z - b.z)
    if (pts.at(-1).x - pts[0].x < 0.035) return
    const hull = []
    for (let i = 0; i < 2; i++) {
      const start = hull.length
      for (const p of pts) {
        while (hull.length > start + 1 && cross(hull.at(-2), hull.at(-1), p) <= 0) hull.pop()
        hull.push(p)
      }
      hull.pop()
      pts.reverse()
    }
    c.beginPath()
    for (const p of hull) c.lineTo(p.x, p.z)
    c.closePath()
    c.fill()
  }
  c.fillStyle = '#342738'
  for (const fixture of fixtures) {
    fixture.updateWorldMatrix(true, true)
    fixture.traverse(mesh => {
      if (!mesh.isMesh || !mesh.castShadow) return
      const geom = mesh.geometry
      if (!mesh.isInstancedMesh) return silhouette(geom, mesh.matrixWorld)
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix)
        silhouette(geom, matrix.premultiply(mesh.matrixWorld))
      }
    })
  }
}
function windowLight(g, spec, windows, fixtures, light) {
  const { width: w, depth: d } = spec
  const back = ['interior:council', 'interior:restaurant'].includes(spec.id)
  const win = windows[back ? 1 : 0]
  const lighting = []
  const mirror = ['interior:class', 'interior:home'].includes(spec.id)
  for (const eve of [false, true]) {
    const reach = eve ? (mirror ? -2.62 : 2.62) : 1.69
    const drift = eve ? 0.84 : 0.53
    const dx = back ? -drift : reach,
      dz = back ? reach : drift
    const map = texture(1024, 704, (c, W, H) => {
      const mask = document.createElement('canvas')
      mask.width = W
      mask.height = H
      const s = mask.getContext('2d')
      s.translate(W / 2, H / 2)
      s.scale(W / w, H / d)
      castSilhouettes(s, fixtures, dx, dz)
      c.save()
      c.translate(W / 2, H / 2)
      c.scale(W / w, H / d)
      c.translate(reach < 0 ? -win.x : win.x, win.z)
      // X is window height projected onto the floor. Y follows the sill.
      if (back) c.transform(dx, dz, 1, 0, 0, 0)
      else c.transform(dx, dz, 0, 1, 0, 0)
      const beam = c.createLinearGradient(win.sill, 0, win.sill + win.h, 0)
      beam.addColorStop(0, eve ? '#ffbc6990' : '#fff3bf96')
      beam.addColorStop(0.47, eve ? '#ffbc77ce' : '#ffefb6b8')
      beam.addColorStop(1, eve ? '#ff96547f' : '#fff4c46d')
      c.fillStyle = beam
      const bars = [0, ...win.bars, 1]
      const step = win.w / win.panes
      for (let i = 0; i < win.panes; i++)
        for (let j = 0; j < bars.length - 1; j++) {
          c.fillRect(
            win.sill + bars[j] * win.h + 0.054,
            i * step - win.w / 2 + 0.062,
            (bars[j + 1] - bars[j]) * win.h - 0.108,
            step - 0.124,
          )
        }
      c.restore()
      c.filter = 'blur(3px)'
      c.globalCompositeOperation = 'destination-out'
      c.drawImage(mask, 0, 0)
      c.globalCompositeOperation = 'source-over'
      c.globalAlpha = eve ? 0.41 : 0.34
      c.drawImage(mask, 0, 0)
    })
    const mat = new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false, opacity: eve ? 0 : 0.86 })
    const patch = surface(g, mat, 0, eve ? 0.009 : 0.006, 0, w, d)
    patch.name = eve ? 'Sunset' : 'Sunlight'
    patch.renderOrder = -1
    light[eve ? 'eve' : 'sun'] = mat
    lighting.push(new T.Vector2(reach, back ? -drift : drift))
  }
  projectPanes(g, win, back, lighting, light)
  const veil = texture(192, 256, (c, w, h) => {
    const beam = c.createLinearGradient(0, 0, 0, h)
    beam.addColorStop(0, '#fffaede8')
    beam.addColorStop(0.48, '#fff2bca3')
    beam.addColorStop(1, '#ffecbd00')
    c.fillStyle = beam
    c.fillRect(0, 0, w, h)
    c.globalCompositeOperation = 'destination-in'
    const feather = c.createLinearGradient(0, 0, w, 0)
    for (const [p, color] of [
      [0, '#fff0'],
      [0.31, '#ffff'],
      [0.57, '#fffe'],
      [1, '#fff0'],
    ])
      feather.addColorStop(p, color)
    c.fillStyle = feather
    c.fillRect(0, 0, w, h)
  })
  const sun = new T.MeshBasicMaterial({
    map: veil,
    color: '#fff1c4',
    transparent: true,
    opacity: 0.12,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
  })
  sun.forceSinglePass = true
  light.rays.push(sun)
  const rays = group(g)
  if (mirror) light.reversible = rays
  for (const i of [0.15, 0.42, 0.71]) {
    const a = (i - 0.5) * win.w,
      h = win.h + win.sill - 0.18
    const geo = new T.PlaneGeometry()
    const pos = geo.attributes.position
    for (let j = 0; j < 4; j++) {
      const t = j < 2 ? 0 : 1,
        b = ((j % 2) - 0.5) * (1.31 + t * 1.4)
      pos.setXYZ(
        j,
        win.x + (back ? a + b - 1.84 * t : 0.22 + t * 7.1),
        h * (1 - t) + 0.06,
        win.z + (back ? 0.23 + t * 7.18 : a + b + 1.92 * t),
      )
    }
    const ray = form(rays, geo, sun)
    ray.name = 'WindowLight'
    ray.renderOrder = 2
  }
}

// Carry the same window pattern up the furniture and plaster. The stage uses
// shared craft materials, so the shader change is confined to local copies.
function projectPanes(model, win, back, [day, dusk], light) {
  const uniforms = {
    worldToRoom: { value: light.worldToRoom },
    aperture: { value: new T.Vector4(win.x, win.z, win.w, win.sill) },
    glazing: { value: new T.Vector4(win.h, win.panes, win.bars[0] ?? -1, win.bars[1] ?? -1) },
    sunlight: { value: new T.Vector4(day.x, day.y, dusk.x, dusk.y) },
    daylight: { value: light.strength },
    rearWindow: { value: back ? 1 : 0 },
  }
  const materials = new Map()
  model.traverse(node => {
    const mat = node.material
    if (!node.isMesh || !mat.isMeshLambertMaterial || mat.transparent || node.name === 'Floorboards') return
    if (!materials.has(mat)) {
      const local = mat.clone()
      local.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, uniforms)
        shader.fragmentShader =
          `
          uniform mat4 worldToRoom;
          uniform vec4 aperture, glazing, sunlight;
          uniform vec2 daylight;
          uniform float rearWindow;
          float paneLight(vec3 point, vec2 ray) {
            vec2 offset = point.xz - vec2(aperture.x * sign(ray.x), aperture.y);
            float height = mix(offset.x, offset.y, rearWindow) / ray.x;
            float u = mix(offset.y, offset.x, rearWindow) - height * ray.y + aperture.z * 0.5;
            float v = point.y + height - aperture.w;
            float stride = aperture.z / glazing.y;
            float bar = min(abs(v - glazing.z * glazing.x), abs(v - glazing.w * glazing.x));
            float edge = min(min(u, aperture.z - u), min(v, glazing.x - v));
            float upright = abs(fract(u / stride + 0.5) - 0.5) * stride;
            return smoothstep(0.008, 0.156, min(edge, min(bar, upright))) * smoothstep(0.0, 0.33, min(height, point.y));
          }
        ` +
          shader.fragmentShader.replace(
            '#include <color_fragment>',
            `
          #include <color_fragment>
          vec3 point = (worldToRoom * vec4(cameraPosition - vViewPosition * mat3(viewMatrix), 1.0)).xyz;
          float sun = daylight.x * paneLight(point, sunlight.xy);
          float eve = daylight.y * paneLight(point, sunlight.zw);
          vec3 bounce = mix(vec3(0.63,0.60,0.68),vec3(0.94,0.94,1.0),smoothstep(0.0,2.3,point.y));
          diffuseColor.rgb *= bounce + sun * vec3(0.54,0.42,0.22) + eve * vec3(1.19,0.67,0.25);
        `,
          )
      }
      materials.set(mat, local)
    }
    node.material = materials.get(mat)
  })
}

// Local glow is drawn at the lens and on the receiving surface, without adding a scene light.
function lampGlow(g, light, x, y, z, size, base) {
  light.sources.push({ g, x, y, z, size, base })
}
function placeGlows(model, light) {
  for (const { g, x, y, z, size, base } of light.sources) {
    const hit = g.localToWorld(new T.Vector3(x, base + 0.012, z))
    const radius = Math.min(size * 1.02, light.extent.x - Math.abs(hit.x), light.extent.y - Math.abs(hit.z))
    const disc = createGlowDisc(model, '#ffb354', hit.x, hit.y, hit.z, radius, 0.16)
    const glow = new T.Sprite(
      new T.SpriteMaterial({
        color: '#ffca7e',
        map: disc.material.map,
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
        opacity: 0.22,
      }),
    )
    glow.scale.setScalar(size * 1.64)
    glow.position.copy(g.localToWorld(new T.Vector3(x, y, z)))
    glow.renderOrder = 3
    model.add(glow)
    disc.name = glow.name = 'LampGlow'
    light.lamps.push(disc.material, glow.material)
  }
  light.sources.length = 0
}
function curtain(win, s, w, h) {
  const cloth = new T.PlaneGeometry(1, 1, 48, 14)
  const pos = cloth.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) + 0.5,
      t = 0.5 - pos.getY(i)
    const gather = Math.sin(PI * t)
    const wave = Math.sin(u * 34.5 + 0.58 * gather)
    const x = s * (w / 2 + 0.14 - u * (1.08 - 0.56 * gather + 0.23 * t))
    const y = (0.5 - t) * (h + 0.39) + (0.042 * wave + 0.036 * Math.sin(u * 7.3)) * t * t
    pos.setXYZ(i, x, y, 0.32 + 0.061 * wave + 0.079 * gather)
  }
  cloth.computeVertexNormals()
  const voile = new T.MeshLambertMaterial({
    color: '#fffcf1',
    side: T.DoubleSide,
    transparent: true,
    opacity: 0.84,
    depthWrite: false,
  })
  voile.forceSinglePass = true
  form(win, cloth, voile)
  for (let k = 0; k < 6; k++) band(win, bronze, s * (w / 2 + 0.09 - k * 0.198), h / 2 + 0.151, 0.32, 0.139, 0, half)
  soft(win, '#d9b784', s * (w / 2 - 0.188), -0.12, 0.409, 0.739, 0.121, 0.167, 0, 0, 0.08 * s)
}
function vista(g, opening, key, palette, r, light) {
  const { x, z, w, h, yaw, sill, panes, bars } = opening
  const win = group(g, x, sill + h / 2, z, yaw)
  const city = key === 'council'
  const shop = key === 'shop'
  const map = texture(1024, 448, (c, W, H) => {
    const sky = c.createLinearGradient(0, 0, 0, H)
    sky.addColorStop(0, city ? '#a5c1df' : shop ? '#bbe5f0' : palette.windowSky)
    sky.addColorStop(0.52, city ? '#f9ddcf' : '#fff9e9')
    sky.addColorStop(1, city ? '#efbfad' : '#bed9b8')
    c.fillStyle = sky
    c.fillRect(0, 0, W, H)
    const bloom = ['rehearsal', 'club', 'home', 'restaurant'].includes(key)
    function cloud(x, y, rx, ry, color) {
      c.fillStyle = color
      c.beginPath()
      c.ellipse(x, y, rx, ry, 0, 0, tau)
      c.fill()
    }
    for (let j = 0; j < 38; j++) {
      cloud(r() * W, r() * H * 0.41, 33 + r() * 113, 4 + r() * 8, city ? '#ffede670' : '#fffdf39e')
    }
    const sun = c.createRadialGradient(0.23 * W, 0.32 * H, 5, 0.23 * W, 0.32 * H, 0.32 * H)
    sun.addColorStop(0, '#fffcee')
    sun.addColorStop(0.2, '#fff7d596')
    sun.addColorStop(1, '#fff4bb00')
    c.fillStyle = sun
    c.fillRect(0, 0, W, H)
    for (let row = 0; row < 2; row++)
      for (let x = -14; x < W; x += 44 + r() * 28) {
        const y = H * ((city ? 0.19 : 0.54) + row * 0.123 + r() * 0.32)
        const width = 39 + r() * 71
        c.fillStyle = city
          ? pick(r, ['#c594a599', '#df99947f', '#f2b491ae'])
          : pick(r, ['#d2d4c5', '#abbaad', '#ced8d6'])
        c.fillRect(x, y, width, H)
        c.fillStyle = city ? '#aa788257' : '#8bafc566'
        c.fillRect(x + width * 0.68, y, width * 0.322, H)
        for (let j = y + 7; j < H; j += 14) {
          c.fillStyle = city ? '#fff0c093' : '#d9ebf3'
          c.fillRect(x + 6, j, width * 0.514, 4)
        }
      }
    if (!city) {
      const petals = bloom ? ['#ae757c', '#e69ca4', '#f5bebb', '#ffe3df'] : ['#629785', '#7faf82', '#afd691', '#e3eeb2']
      for (let i = 0; i < 9; i++) {
        const x = ((i + 0.25) * W) / 9,
          y = H * ((shop ? 0.61 : 0.4) + r() * 0.38)
        c.strokeStyle = '#755f54a6'
        c.lineWidth = 8
        c.beginPath()
        c.moveTo(x + 14, H)
        c.quadraticCurveTo(x - 9, y + 42, x + 48, y - 32)
        c.stroke()
        for (let k = 0; k < 7; k++) {
          const bx = x + 67 * Math.sin(k * 5.3),
            by = y + 51 * Math.cos(k * 5.3)
          cloud(bx, by + 21, 62, 49, petals[0])
          for (let n = 0; n < 30; n++) {
            const a = r() * tau,
              s = Math.sqrt(r())
            cloud(
              bx + 67 * s * Math.cos(a),
              by + 49 * s * Math.sin(a),
              5 + r() * 19,
              4 + r() * 15,
              petals[1 + Math.floor(r() * 3)],
            )
          }
        }
      }
      if (shop || key === 'restaurant') {
        const ground = H * 0.79
        c.fillStyle = shop ? '#dbd4cd' : '#89c7d3'
        c.fillRect(0, ground, W, H - ground)
        for (let j = 0; j < 35; j++) {
          c.fillStyle = '#fff7de99'
          c.fillRect(r() * W, ground + r() * (H - ground), r() * 74 + 19, 3)
        }
        for (let i = 0; i < 8; i++) {
          c.fillStyle = '#58717f'
          c.fillRect(i * 150, ground - 50, 6, 79)
        }
        c.fillRect(0, ground - 51, W, 7)
      }
      for (let j = 0; j < 118; j++) cloud(r() * W, r() * H, 1 + r() * 5, 1 + r() * 3, '#fff9d5ac')
    }
    const wash = c.createLinearGradient(0, 0, 0, H)
    wash.addColorStop(0, '#fff4ed1a')
    wash.addColorStop(1, city ? '#ffdbab64' : '#fffce582')
    c.fillStyle = wash
    c.fillRect(0, 0, W, H)
    c.fillStyle = '#ffffff33'
    for (let j = 0; j < 6; j++) {
      c.beginPath()
      const x = j * 191 + 25
      c.moveTo(x, 0)
      c.lineTo(x + 47, 0)
      c.lineTo(x - 87, H)
      c.lineTo(x - 134, H)
      c.fill()
    }
  })
  const mat = new T.MeshBasicMaterial({ map })
  mat.userData.swatch = shop ? '#bee0df' : palette.windowSky
  light.skies.push(mat)
  form(win, 'plane', mat, 0, 0, -0.133, w + 0.048, h + 0.048, 1).name = 'WindowView'
  const wood = city ? '#42475c' : shop ? '#b08f8c' : key === 'rehearsal' ? '#96674d' : dark
  for (let j = 0; j <= panes; j++) {
    const a = (w * j) / panes - w / 2
    box(win, wood, a, 0, 0.023, shop ? 0.158 : 0.098, h + 0.1, 0.303)
    box(win, city ? '#77768a' : shop ? '#e6ceca' : honey, a - 0.03, 0, 0.179, 0.019, h - 0.08, 0.025)
  }
  for (const v of [0, ...bars, 1]) box(win, wood, 0, h * (v - 0.5), 0.047, w + 0.18, 0.107, 0.291)
  box(win, wood, 0, -h / 2 - 0.016, 0.083, w + 0.26, 0.161, 0.436)
  box(win, shop ? '#efd7cb' : honey, 0, -h / 2 + 0.046, 0.122, w + 0.32, 0.059, 0.458)
  if (['home', 'class', 'rehearsal', 'restaurant'].includes(key) && sill > 0.3) {
    rod(win, bronze, -w / 2 - 0.213, h / 2 + 0.17, 0.32, w / 2 + 0.213, h / 2 + 0.17, 0.32, 0.032)
    for (const side of pairs) curtain(win, side, w, h)
  } else if (city || key === 'club') {
    for (let j = 0; j < 4; j++)
      box(win, city ? '#b4b8c9' : '#ffe2bc', 0, h / 2 - 0.07 - 0.111 * j, 0.206, w, 0.037, 0.146, 0.61)
    for (const side of pairs) cyl(win, cream, side * (w / 2 - 0.54), h / 2 - 0.222, 0.229, 0.011, 0.45)
  }
}
function shell(g, spec, key, r, light) {
  const { palette: p, width: w, depth: d } = spec
  const h = key === 'museum' ? 5.21 : 4.6
  floorboards(g, spec, r, light.walkThrough)
  const windows = openings(spec, key, h)
  const darkPanel = key === 'restaurant' || key === 'museum'
  const wall =
    { shop: '#d9b8ba', rehearsal: '#eee8cd', class: '#edeadf', club: '#e0e1c6', council: '#a7b6c5' }[key] ??
    (darkPanel ? '#744933' : p.wall)
  const trim = { shop: '#a38580', rehearsal: '#967158', council: '#5b5964' }[key] ?? p.trim
  const cap = key === 'shop' ? '#795652' : key === 'council' ? '#464554' : dark
  for (const side of [true, false]) {
    const frame = group(g, side ? -w / 2 : 0, 0, side ? 0 : -d / 2, side ? half : 0)
    const span = side ? d : w
    const win = windows[side ? 0 : 1]
    if (win) {
      const mid = side ? -win.z : win.x
      for (const s of pairs) {
        const length = (span - win.w) / 2 - s * mid
        box(frame, wall, (s * (span - length)) / 2, h / 2, !side && key === 'restaurant' ? -0.22 : 0, length, h, 0.246)
      }
      const top = win.sill + win.h
      box(frame, wall, mid, win.sill / 2, 0, win.w, win.sill, 0.246)
      box(frame, wall, mid, (h + top) / 2, 0, win.w, h - top, 0.246)
      vista(g, win, key, p, r, light)
    } else {
      const recess = { shop: 0.423, rehearsal: 0.252, home: 0.36, club: 0.266, museum: 0.326, class: 0.224 }[key] ?? 0
      box(frame, wall, 0, h / 2, -recess, span, h, 0.246)
      if (recess) {
        box(frame, cap, 0, h, -0.375, span + 0.141, 0.197, 0.374)
        for (const s of pairs) box(frame, trim, s * (span / 2 - 0.077), h / 2, -0.29, 0.16, h, 0.517)
      }
      if (['rehearsal', 'club', 'shop'].includes(key)) {
        const spacing = key === 'shop' ? 2.26 : 1.14
        for (let x = 0; x < span / 2 - 0.36; x += spacing)
          for (const s of x ? [1, -1] : [1]) {
            box(
              frame,
              key === 'shop' ? '#c99fa5' : '#cfcbb4',
              x * s,
              h / 2,
              0.133 - recess,
              key === 'shop' ? 0.035 : 0.123,
              h - 0.25,
              0.021,
            )
            box(
              frame,
              key === 'shop' ? '#f1d0cb' : '#f7f1da',
              x * s + 0.069,
              h / 2,
              0.145 - recess,
              0.029,
              h - 0.27,
              0.011,
            )
          }
      }
    }
    box(frame, cap, 0, h, 0, span + 0.26, 0.197, 0.376)
    // Tuck all trim ends into the corner posts without sharing an exposed end face.
    box(frame, trim, 0, h - 0.156, 0.13, span - 0.272, 0.154, 0.166)
    box(frame, honey, 0, h - 0.243, 0.158, span - 0.312, 0.042, 0.119)
    const base = win && win.sill < 0.3 ? 0.11 : 0.33
    box(frame, trim, 0, base / 2, 0.16, span - 0.272, base, 0.109)
    box(frame, cap, 0, 0.044, 0.184, span - 0.228, 0.089, 0.158)
    box(frame, honey, 0, base, 0.18, span - 0.312, 0.05, 0.112)
  }
  for (const [x, z] of [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [-w / 2, d / 2],
  ]) {
    box(g, cap, x, h / 2, z, 0.417, h + 0.23, 0.419)
    for (const v of [0.22, h - 0.32]) {
      box(g, bronze, x, v, z, 0.456, 0.063, 0.456)
      box(g, trim, x, v + 0.096, z, 0.448, 0.126, 0.451)
    }
  }
  if (light.walkThrough) return windows
  for (const { length, x, z, yaw } of [
    { length: w, x: 0, z: d / 2, yaw: 0 },
    { length: d, x: w / 2, z: 0, yaw: half },
  ]) {
    const edge = group(g, x, 0, z, yaw)
    // The two open edges meet inside the brass end cap, without coplanar faces.
    const offset = yaw ? 0.095 : -0.095
    box(edge, trim, offset, 0.042, 0.059, length + 0.06, 0.107, 0.237)
    box(edge, honey, offset, 0.106, 0.067, length + 0.07, 0.025, 0.188)
  }
  box(g, bronze, w / 2 + 0.056, 0.062, d / 2 + 0.056, 0.259, 0.146, 0.259)
  cyl(g, cream, w / 2 + 0.056, 0.138, d / 2 + 0.056, 0.056, 0.017)
  for (const s of pairs) box(g, bronze, spec.exitDoor.x + s * 1.321, 0.103, d / 2 + 0.062, 0.092, 0.04, 0.252)
  return windows
}

function desk(g, x, z, w, d, h = 0.88, c = honey) {
  box(g, c, x, h - 0.066, z, w, 0.132, d)
  for (const i of pairs)
    for (const j of pairs)
      box(g, dark, x + i * (w / 2 - 0.1), h / 2 - 0.05, z + j * (d / 2 - 0.09), 0.085, h - 0.1, 0.085)
}
function chair(g, x, z, c, yaw = 0) {
  const p = group(g, x, 0, z, yaw)
  soft(p, c, 0, 0.48, 0, 0.61, 0.124, 0.53)
  soft(p, c, 0, 0.88, -0.228, 0.61, 0.53, 0.09, -0.13)
  for (const i of pairs) for (const j of pairs) cyl(p, slate, 0.226 * i, 0.237, 0.18 * j, 0.026, 0.46)
  for (const i of pairs) cyl(p, slate, i * 0.24, 0.65, -0.19, 0.027, 0.45)
}
function couch(g, x, z, w, d, c) {
  const p = group(g, x, 0, z)
  soft(p, bark, 0, 0.138, 0, w - 0.13, 0.276, d - 0.122)
  soft(p, c, 0, 0.458, 0, w, 0.572, d - 0.172)
  for (const i of pairs) {
    soft(p, c, i * (w / 2 - 0.183), 0.741, 0.032, 0.365, 0.812, d - 0.071)
    soft(p, c, (i * (w - 0.714)) / 4, 0.739, 0.117, w / 2 - 0.373, 0.211, d * 0.671)
    soft(p, c, (i * (w - 0.643)) / 4, 1.102, -d * 0.35, w / 2 - 0.331, 1.08, d * 0.237, -0.071)
  }
}
function pillowShape() {
  const shape = new T.SphereGeometry(0.5, 20, 14)
  const p = shape.attributes.position
  const curve = x => 0.5 * Math.sign(x) * Math.pow(2 * Math.abs(x), 0.54)
  for (let j = 0; j < p.count; j++) p.setXYZ(j, curve(p.getX(j)), curve(p.getY(j)), curve(p.getZ(j)))
  shape.computeVertexNormals()
  return shape
}
function livingSofa(g, w, d) {
  couch(g, 0, 0, w, d, '#f0e4d1')
  const pillow = pillowShape()
  for (const [x, y, z, c, a, size] of [
    [-1.19, 1.253, -0.108, '#486789', -0.25, 0.946],
    [-1.629, 1.119, 0.271, '#7492b3', 0.18, 0.665],
    [1.597, 1.193, -0.128, '#6081a8', 0.29, 0.77],
    [1.04, 1.201, -0.036, '#dda368', 0.044, 0.794],
  ])
    form(g, pillow, c, x, y, z, size, size * 0.94, 0.326, -0.286, 0.214 * x, a)
  form(g, pillow, '#f8f4ed', 0.221, 1.115, 0.074, 1.051, 0.572, 0.352, -0.33, 0.14, 0.018)
  const cloth = painted(256, 256, '#dbc597', (c, W, H) => {
    for (let j = 0; j < W; j += 42) {
      c.fillStyle = '#4362879c'
      c.fillRect(j, 0, 11, H)
      c.fillRect(0, j, W, 11)
      c.fillStyle = '#92673d'
      c.fillRect(j + 23, 0, 2, H)
      c.fillRect(0, j + 23, W, 2)
    }
  })
  const spread = new T.PlaneGeometry(1, 1, 24, 24)
  const pos = spread.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i),
      v = 0.5 - pos.getY(i)
    const droop = Math.max(0, v - 0.59),
      ripple = 0.024 * Math.sin(26 * u + 2.54 * v)
    const z = -0.157 + Math.min(v, 0.59) * 1.615 + 0.111 * Math.sin(3.78 * droop)
    pos.setXYZ(i, -1.083 + 1.586 * u + 0.057 * Math.sin(5 * v), 0.891 - 1.347 * droop + ripple, z + ripple)
  }
  spread.computeVertexNormals()
  cloth.side = T.DoubleSide
  form(g, spread, cloth)
  for (let i = -7; i <= 7; i++) {
    const x = -1.143 + i * 0.107
    rod(g, cream, x, 0.369, 0.914, x + 0.009, 0.251 + 0.022 * Math.sin(i * 3), 0.933, 0.012)
  }
}
function lowTable(g, w, d) {
  desk(g, 0, 0, w, d, 0.63, '#86563f')
  box(g, bark, 0, 0.199, 0, w - 0.226, 0.087, d - 0.185)
  note(g, -0.706, 0.242, 0.31, blue, 0.132)
  stack(g, 0.226, 0.63, 0.118, 2)
  surface(g, card('晚场', '#ffda99'), -0.906, 0.643, -0.118, 0.441, 0.183).rotation.y = 0.17
  cyl(g, '#b77842', -1.081, 0.662, -0.228, 0.207, 0.027)
  mug(g, -1.081, 0.676, -0.228, '#263858')
  mug(g, 0.931, 0.63, 0.339, '#96b7b4')
  const remote = group(g, -0.559, 0.647, 0.259, -0.336)
  soft(remote, slate, 0, 0.028, 0, 0.167, 0.074, 0.562)
  for (let j = 0; j < 4; j++)
    for (const i of pairs) cyl(remote, j === 0 ? orange : stone, i * 0.034, 0.071, -0.173 + j * 0.101, 0.019, 0.019)
  soft(g, '#a4b8c3', 0.994, 0.749, -0.206, 0.551, 0.238, 0.357)
  box(g, slate, 0.997, 0.874, -0.211, 0.322, 0.015, 0.052)
  for (const i of pairs)
    box(g, '#f9fbf9', 0.994 + i * 0.056, 0.959, -0.213, 0.177, 0.169, 0.033, 0.34, i * 0.228, i * 0.227)
  bud(g, '#b0c1d2', 0.408, 0.816, -0.417, 0.233, 0.384, 0.233)
  cyl(g, '#b0c1d2', 0.408, 1.005, -0.417, 0.064, 0.093)
  for (let j = -1; j <= 1; j++) {
    rod(g, walnut, 0.408, 1.031, -0.417, 0.408 + j * 0.151, 1.413 - 0.067 * j, -0.419, 0.009)
    for (let i = 0; i < 3; i++)
      bud(g, sage, 0.408 + j * 0.044 * (i + 1), 1.176 + 0.075 * i, -0.419, 0.067, 0.109, 0.035, 0, 0, -0.566 * j)
  }
}
function foliage(g, x, y, z, s = 1) {
  const p = group(g, x, y, z)
  p.scale.setScalar(s)
  form(p, 'pot', cream, 0, 0.26, 0, 0.63, 0.51, 0.63)
  for (let j = 0; j < 8; j++) {
    const a = j * 2.4
    bud(
      p,
      j % 2 ? '#699965' : '#8cb277',
      0.21 * Math.sin(a),
      0.83 + 0.19 * Math.cos(a),
      0.21 * Math.cos(a),
      0.29,
      0.99,
      0.18,
      0.56,
      a,
    )
  }
}
function standingLamp(g, x, z, h = 2.73, y = 0) {
  cyl(g, bronze, x, y + 0.055, z, 0.29, 0.103)
  cyl(g, bronze, x, y + h / 2, z, 0.041, h)
  form(g, new T.CylinderGeometry(0.21, 0.39, 0.42, 12), '!#ffe296', x, y + h, z, 1, 1, 1)
  ball(g, bronze, x, y + h + 0.26, z, 0.127)
}
function shelf(g, x, z, w, h, n, r, wood = walnut) {
  const p = group(g, x, 0, z)
  box(p, wood, 0, h / 2, -0.355, w, h, 0.097)
  for (const i of pairs) box(p, wood, i * (w / 2 - 0.057), h / 2, 0, 0.114, h, 0.79)
  for (let j = 0; j <= n; j++) {
    box(p, wood, 0, 0.09 + (j * (h - 0.14)) / n, 0, w, 0.11, 0.79)
    if (j === n) continue
    for (let k = -w / 2 + 0.26; k < w / 2 - 0.21; k += 0.22) {
      const a = ((h - 0.14) / n) * (0.47 + r() * 0.24)
      if (r() < 0.13) continue
      box(p, pick(r, paper), k, 0.15 + (j * (h - 0.14)) / n + a / 2, 0, 0.186, a, 0.49, 0, 0, r() * 0.082)
    }
  }
}
function note(g, x, y, z, c = cream, yaw = 0) {
  box(g, c, x, y + 0.023, z, 0.52, 0.043, 0.38, 0, yaw)
}
function mug(g, x, y, z, color = cream) {
  cyl(g, color, x, y + 0.132, z, 0.134, 0.261)
  cyl(g, dark, x, y + 0.269, z, 0.106, 0.018)
  band(g, color, x + 0.143, y + 0.15, z, 0.179)
}
function stack(g, x, y, z, n = 3) {
  for (let i = 0; i < n; i++) {
    const book = group(g, x, y + i * 0.091, z, 0.193 * Math.cos(i * 4))
    box(book, paper[(i + 2) % paper.length], 0, 0.043, 0, 0.653, 0.085, 0.448)
    box(book, cream, 0, 0.043, 0.022, 0.616, 0.054, 0.429)
  }
}
// Small original watercolours for albums, posters and the museum's sepia prints.
function picture(g, x, y, z, w, h, theme = 0, sepia = false) {
  const frame = group(g, x, y, z)
  box(frame, sepia ? bronze : walnut, 0, 0, 0, w, h, 0.062)
  box(frame, cream, 0, 0, 0.037, w * 0.932, h * 0.946, 0.037)
  const random = seeded(theme + 101)
  const print = painted(288, 284, sepia ? '#ead1a6' : ['#a7d2e2', '#f3b298', '#a6b9d8'][theme % 3], (c, W, H) => {
    if (theme > 4) {
      c.fillStyle = '#f4dec7'
      c.fillRect(0, 0, W, H)
      for (const [a, b, r, color] of [
        [98, 152, 78, '#82948b'],
        [201, 72, 49, '#c9714f'],
        [158, 233, 86, '#d6ac68'],
      ]) {
        c.fillStyle = color
        c.beginPath()
        c.arc(theme % 2 ? a : W - a, b, r, 0, tau)
        c.fill()
      }
      c.strokeStyle = '#5e5247'
      c.lineWidth = 5
      c.beginPath()
      c.moveTo(47, 236)
      c.bezierCurveTo(11, 49, 196, 198, 231, 18)
      c.stroke()
      return
    }
    const distant = sepia ? '#b3936f' : '#76a6ae',
      ink = sepia ? '#674c38' : '#48526a'
    const roof = sepia ? '#95613e' : theme % 2 ? '#6e8193' : '#c0614b'
    c.fillStyle = '#fff4ca'
    c.beginPath()
    c.arc(theme % 2 ? 79 : 207, 64, 34, 0, tau)
    c.fill()
    c.fillStyle = distant
    c.beginPath()
    c.moveTo(0, 142)
    for (let i = 0; i <= 12; i++) c.lineTo(i * 24, 89 + random() * 64)
    c.lineTo(W, H)
    c.lineTo(0, H)
    c.fill()
    c.fillStyle = sepia ? '#caac7a' : '#689798'
    c.fillRect(0, 187, W, 97)
    for (let i = 0; i < 4; i++) {
      if (sepia && theme === 2 && (i === 1 || i === 2)) continue
      const a = -8 + i * 76,
        b = 159 - random() * 57
      c.fillStyle = sepia ? '#f4e0bd' : pick(random, ['#fad7ae', '#fff2ce', '#ecc1a4'])
      c.fillRect(a, b, 69, 207 - b)
      c.fillStyle = roof
      c.beginPath()
      c.moveTo(a - 5, b + 2)
      c.lineTo(a + 34, b - 41)
      c.lineTo(a + 73, b + 2)
      c.fill()
      c.fillStyle = ink
      for (let j = 0; j < 3; j++) c.fillRect(a + 8 + j * 19, b + 16, 12, 22)
      c.fillRect(a + 32, 181, 17, 26)
    }
    c.fillStyle = ink
    c.fillRect(0, 204, W, 7)
    for (let j = 0; j < 16; j++) {
      c.fillStyle = '#fff2c997'
      c.fillRect(random() * W, 218 + random() * 66, random() * 69 + 7, 2 + random() * 4)
    }
    if (sepia && theme === 2) {
      c.fillStyle = '#d3be90'
      c.fillRect(59, 185, 171, 97)
      c.fillStyle = '#b19870'
      for (let j = 0; j < 26; j++) c.fillRect(69 + random() * 132, 191 + random() * 74, 3 + random() * 9, 2)
    }
    const side = theme % 2 ? 0 : W
    c.fillStyle = ink
    c.fillRect(side ? W - 23 : 9, 0, 15, 236)
    for (let i = 0; i < 42; i++) {
      c.fillStyle = sepia
        ? pick(random, ['#9e7457', '#684431', '#d1a879'])
        : pick(random, ['#418171', '#78a272', '#f6b3ab'])
      c.beginPath()
      c.arc(side + random() * 131 - 65, 136 * random() - 26, 9 + random() * 18, 0, tau)
      c.fill()
    }
  })
  form(frame, 'plane', print, 0, h * 0.024, 0.061, w * 0.824, h * 0.778)
  return frame
}
function paperwork(g, x, y, z, title, yaw = 0) {
  const page = group(g, x, y, z, yaw)
  box(page, cream, 0, 0.023, 0, 0.562, 0.046, 0.43)
  const print = painted(384, 288, '#fff4da', (c, w, h) => {
    type(c, title, w / 2, 53, 42, slate, w - 33)
    for (let j = 0; j < 6; j++) {
      c.fillStyle = j === 2 ? '#a86858' : '#998a77'
      c.fillRect(28, 114 + j * 23, 251 + 48 * Math.sin(11 * j), 6)
    }
    if (title === '文科作业') {
      c.strokeStyle = slate
      c.lineWidth = 5
      c.beginPath()
      c.moveTo(302, 221)
      c.quadraticCurveTo(278, 162, 267, 211)
      c.quadraticCurveTo(246, 227, 293, 231)
      c.moveTo(329, 206)
      c.quadraticCurveTo(375, 167, 365, 219)
      c.quadraticCurveTo(375, 244, 333, 233)
      c.stroke()
      c.beginPath()
      c.ellipse(314, 222, 32, 28, -0.28, 0, tau)
      c.fillStyle = '#f4c682'
      c.fill()
      c.stroke()
      c.fillStyle = slate
      for (const x of [303, 325]) c.fillRect(x, 214, 5, 11)
    } else {
      c.strokeStyle = '#c66b50'
      c.lineWidth = 4
      c.beginPath()
      c.arc(313, h - 49, 29, 0, tau)
      c.stroke()
    }
  })
  surface(page, print, 0, 0.052, 0, 0.546, 0.413)
}
function deskLamp(g, x, z, y, lights) {
  cyl(g, bronze, x, y + 0.043, z, 0.231, 0.081)
  rod(g, slate, x, y, z, x - 0.12, y + 0.82, z, 0.037)
  rod(g, bronze, x - 0.12, y + 0.82, z, x + 0.351, y + 0.639, z + 0.088, 0.041)
  form(g, 'pot', bronze, x + 0.358, y + 0.583, z + 0.088, 0.372, 0.282, 0.364, PI, 0, 0.28)
  ball(g, '!#ffe7a8', x + 0.387, y + 0.461, z + 0.091, 0.193)
  lampGlow(g, lights, x + 0.387, y + 0.442, z + 0.091, 0.692, y)
}
function coffee(g, x, y, z) {
  soft(g, slate, x, y + 0.39, z, 0.97, 0.78, 0.61)
  box(g, dark, x, y + 0.4, z + 0.29, 0.78, 0.52, 0.14)
  box(g, bronze, x, y + 0.62, z + 0.43, 0.77, 0.09, 0.23)
  cyl(g, cream, x, y + 0.27, z + 0.43, 0.14, 0.22)
  band(g, cream, x + 0.14, y + 0.29, z + 0.43, 0.137)
  for (const i of pairs) {
    cyl(g, stone, x + 0.268 * i, y + 0.707, z + 0.332, 0.055, 0.061, half)
    cyl(g, dark, x + i * 0.235, y + 0.939, z, 0.174, 0.334)
    cyl(g, bronze, x + i * 0.235, y + 1.13, z, 0.186, 0.064)
  }
}
function screen(g, x, y, z, home) {
  const monitor = group(g, x, y, z)
  soft(monitor, slate, 0, 0.028, 0, 0.426, 0.056, 0.256)
  box(monitor, slate, 0, 0.194, -0.01, 0.081, 0.336, 0.083)
  soft(monitor, slate, 0, 0.71, 0, 1.36, 0.84, 0.124)
  const display = painted(512, 288, home ? '#63a7ae' : '#35566d', (c, w, h) => {
    c.fillStyle = '#ffefd4'
    c.fillRect(36, 27, 442, 235)
    c.fillStyle = home ? '#446488' : '#618886'
    c.fillRect(36, 27, 118, 235)
    for (let j = 0; j < 5; j++) {
      c.fillStyle = '#b7e4d7'
      c.fillRect(53, 54 + j * 39, 61 + 12 * Math.sin(j * 3), 9)
      c.fillStyle = '#a59989'
      c.fillRect(185, 112 + j * 27, 156 + 117 * Math.cos(j * 5), 7)
    }
    type(c, home ? '放学后 · 随记' : '学生理事会 · 日程', 316, 69, 33, slate, w - 236)
    c.fillStyle = orange
    c.beginPath()
    c.arc(422, h - 77, 18, 0, tau)
    c.fill()
  })
  form(monitor, 'plane', display, 0, 0.71, 0.067, 1.221, 0.696)
  bud(monitor, '!#8ff9bf', 0.533, 0.33, 0.065, 0.019)
  box(monitor, slate, 0, 0.029, 0.477, 0.895, 0.058, 0.277)
  for (let i = -5; i <= 5; i++)
    for (let j = 0; j < 3; j++)
      box(monitor, i === 5 ? blue : '#93a5ae', 0.076 * i, 0.065, 0.394 + j * 0.063, 0.064, 0.024, 0.047)
  box(monitor, '#aab6bd', 0, 0.065, 0.58, 0.373, 0.024, 0.038)
  bud(monitor, '#9ba4ae', 0.563, 0.047, 0.476, 0.129, 0.113, 0.201)
}
function board(g, x, y, z, w, h, posters = false) {
  box(g, walnut, x, y, z, w, h, 0.137)
  box(g, chalk, x, y, z + 0.086, w - 0.14, h - 0.14, 0.073)
  box(g, honey, x, y - h / 2, z + 0.142, w - 0.047, 0.11, 0.321)
  const art = painted(1024, 496, posters ? '#305054' : '#1e4244', (c, W, H) => {
    const r = seeded(502)
    for (let i = 0; i < 4800; i++) {
      c.fillStyle = i % 2 ? '#ffffff16' : '#1533351c'
      c.fillRect(r() * W, r() * H, 1 + r() * 5, 1 + r() * 2)
    }
    const ivory = '#f9edd0'
    const yellow = '#f8d074'
    function chalkText(text, x, y, size, color = ivory) {
      type(c, text, x, y, size, color, W - 44, '"KaiTi","Microsoft YaHei"')
    }
    c.lineWidth = 5
    c.lineCap = 'round'
    if (posters) {
      chalkText('社 团 招 新', W / 2, 69, 68, ivory)
      c.strokeStyle = yellow
      for (const s of pairs) {
        c.beginPath()
        for (let i = 0; i <= 10; i++) {
          const a = (i * PI) / 5 - half,
            rad = i % 2 ? 17 : 39
          c.lineTo(W / 2 + 246 * s + rad * Math.cos(a), 65 + rad * Math.sin(a))
        }
        c.stroke()
      }
      for (const [idx, [title, color, tag]] of [
        ['管弦乐社', '#e3b16e', '排练安排'],
        ['戏剧社', '#d4796a', '舞台招募'],
        ['美术社', '#88abb6', '春日写生'],
        ['摄影社', '#81a886', '小镇取景'],
      ].entries()) {
        c.save()
        c.translate(148 + 241 * idx, 292 + Math.cos(idx * 4) * 25)
        c.rotate((idx % 2 ? 1 : -1) * 0.08)
        c.fillStyle = ivory
        c.fillRect(-102, -143, 204, 286)
        c.fillStyle = color
        c.fillRect(-93, -132, 186, 188)
        type(c, title, 0, -99, 38, '#342f39', 174)
        c.strokeStyle = ivory
        c.lineWidth = 9
        if (idx === 0) {
          c.beginPath()
          c.ellipse(-26, 17, 21, 12, -0.38, 0, tau)
          c.fillStyle = ivory
          c.fill()
          c.beginPath()
          c.moveTo(-8, 14)
          c.lineTo(-8, -54)
          c.lineTo(37, -36)
          c.stroke()
        } else if (idx === 1) {
          c.beginPath()
          c.moveTo(-54, -48)
          c.lineTo(54, -48)
          c.lineTo(0, 39)
          c.closePath()
          c.stroke()
        } else if (idx === 2) {
          for (const [j, a] of ['#e6b35e', '#cb6462', '#8eb273'].entries()) {
            c.beginPath()
            c.arc((j - 1) * 35, -15 + 16 * Math.cos(j * 3), 29, 0, tau)
            c.fillStyle = a
            c.fill()
          }
        } else {
          c.strokeRect(-51, -45, 102, 73)
          c.beginPath()
          c.arc(0, -9, 21, 0, tau)
          c.stroke()
        }
        type(c, tag, 0, 87, 28, '#5f4840', 165)
        c.fillStyle = '#826654'
        c.fillRect(-65, 111, 130, 3)
        c.fillStyle = '#fff6c7a3'
        c.fillRect(-32, -156, 64, 29)
        c.restore()
      }
    } else {
      chalkText('三年级 · 文科', 307, 87, 68, yellow)
      c.strokeStyle = '#8ebbb6'
      c.beginPath()
      c.moveTo(73, 141)
      c.quadraticCurveTo(313, 132, 573, 146)
      c.stroke()
      chalkText('写作练习', 206, 207, 54)
      chalkText('放学后的风景', 333, 298, 67)
      chalkText('观察  ·  记录  ·  分享', 318, 396, 39, '#b6d3cd')
      c.strokeStyle = ivory
      c.lineWidth = 4
      c.strokeRect(673, 61, 295, 313)
      c.beginPath()
      c.moveTo(675, 168)
      c.lineTo(965, 168)
      c.stroke()
      chalkText('值日生', 821, 114, 52, yellow)
      chalkText('千  咲', 819, 227, 48)
      chalkText('夏  空', 820, 311, 48)
      chalkText('记得浇水', 818, 428, 38, '#92c9ad')
    }
  })
  form(g, 'plane', art, x, y, z + 0.132, w - 0.195, h - 0.191)
  if (!posters) {
    box(g, cream, x + 0.781, y - h / 2 + 0.081, z + 0.242, 0.23, 0.063, 0.054)
    box(g, '#62a6dd', x - 0.876, y - h / 2 + 0.081, z + 0.241, 0.263, 0.051, 0.052)
    box(g, bark, x + 1.243, y - h / 2 + 0.101, z + 0.199, 0.407, 0.117, 0.157)
  }
}
function schoolDesks(g, w, d, aisle, r) {
  const metal = '#858b91'
  const seat = '#c68b4c'
  const schoolwork = painted(256, 156, '#f9edcf', (c, W, H) => {
    c.fillStyle = '#c5a88a'
    for (let j = 0; j < 6; j++) {
      c.fillRect(17, 29 + j * 18, 88, 3)
      c.fillRect(146, 29 + j * 18, 88, 3)
    }
    c.fillRect(126, 0, 4, H)
  })
  for (const i of pairs)
    for (let j = -1; j <= 1; j++) {
      const p = group(g, (i * w) / 4, 0, (j * d) / 3)
      soft(p, '#d89c55', 0, 0.829, -0.226, 1.814, 0.101, 0.626)
      box(p, '#bdc0bb', 0, 0.643, -0.223, 1.662, 0.268, 0.506)
      box(p, '#424c57', 0, 0.647, 0.033, 1.513, 0.167, 0.026)
      for (const a of pairs) {
        for (const b of pairs) {
          cyl(p, metal, a * 0.779, 0.41, -0.226 + b * 0.206, 0.029, 0.792)
          cyl(p, slate, a * 0.779, 0.041, -0.226 + b * 0.206, 0.037, 0.077)
          cyl(p, metal, a * 0.276, 0.235, 0.276 + b * 0.177, 0.028, 0.467)
        }
        rod(p, metal, a * 0.779, 0.136, -0.432, a * 0.779, 0.136, -0.024, 0.021)
        rod(p, metal, a * 0.265, 0.399, 0.448, a * 0.265, 1.109, 0.478, 0.024)
      }
      rod(p, metal, -0.779, 0.134, -0.441, 0.779, 0.134, -0.441, 0.023)
      soft(p, seat, 0, 0.49, 0.281, 0.694, 0.086, 0.421)
      soft(p, '#d19b5c', 0, 0.989, 0.467, 0.748, 0.353, 0.099, 0.106)
      if (j === i && aisle) {
        const flyer = group(p, 0.361, 0.594, 0.079, -0.116)
        box(flyer, '#f8d27f', 0, 0, 0, 0.443, 0.041, 0.217)
        surface(flyer, card('社团招新', '#ffde95', '#954142'), 0, 0.026, 0.038, 0.411, 0.117)
      }
      if (j === 0 || i === j) {
        const book = group(p, i * 0.297, 0.888, -0.215, i * 0.09)
        box(book, pick(r, paper), 0, 0.029, 0, 0.628, 0.049, 0.407)
        surface(book, schoolwork, 0, 0.06, 0, 0.611, 0.383)
        rod(book, blue, -0.452, 0.026, -0.133, -0.43, 0.026, 0.141, 0.018)
      } else if (i < 0) note(p, 0.279, 0.88, -0.213, pick(r, paper), 0.056)
    }
}
function classroom(g, spec) {
  const z = spec.bounds.back - 0.566
  const flush = group(g, 0, 0, z)
  box(flush, slate, 0, 2.527, -0.064, 9.462, 2.68, 0.147)
  box(flush, chalk, 0, 2.527, 0.026, 9.382, 2.576, 0.064)
  const timetable = painted(384, 296, '#ecdfbc', (c, w) => {
    type(c, '本周课表', w / 2, 45, 41, slate, w - 36)
    c.fillStyle = '#738888'
    for (let i = 0; i <= 5; i++) c.fillRect(22 + i * 68, 88, 3, 182)
    for (let i = 0; i <= 6; i++) c.fillRect(22, 88 + i * 30, 341, 3)
    for (let i = 0; i < 25; i++)
      c.fillRect(33 + (i % 5) * 68, 101 + Math.floor(i / 5) * 30, 21 + 14 * Math.cos(i * 5), 4)
  })
  form(flush, 'plane', timetable, 3.353, 2.907, 0.081, 1.828, 1.324)
  const chalkmarks = painted(258, 300, chalk, c => {
    c.strokeStyle = '#c7dfcf'
    c.lineWidth = 4
    c.beginPath()
    c.moveTo(25, 236)
    c.lineTo(184, 82)
    c.lineTo(213, 236)
    c.closePath()
    c.moveTo(25, 236)
    c.lineTo(119, 75)
    c.lineTo(184, 82)
    c.stroke()
    c.beginPath()
    c.arc(121, 86, 48, 0, tau)
    c.stroke()
    type(c, '构图', 94, 265, 28, '#fbe4ae', 120)
  })
  form(flush, 'plane', chalkmarks, -3.372, 2.603, 0.079, 1.671, 1.862)
  for (let i = 0; i < 3; i++) {
    const x = 5.468 + 0.818 * i
    box(flush, '#c5beb0', x, 1.527, 0, 0.799, 3.046, 0.404)
    box(flush, slate, x + 0.221, 1.441, 0.214, 0.061, 0.313, 0.038)
    for (let j = 0; j < 4; j++) box(flush, '#857f76', x, 2.371 + j * 0.102, 0.21, 0.497, 0.033, 0.032)
  }
  box(flush, walnut, -5.983, 1.93, 0.017, 1.901, 1.958, 0.102)
  box(flush, '#b7936c', -5.983, 1.93, 0.077, 1.757, 1.817, 0.038)
  for (let i = 0; i < 3; i++) {
    const page = group(flush, -6.412 + 0.437 * i, 0, 0.118 + i * 0.017)
    box(page, i === 1 ? '#fff1c4' : cream, 0, i === 1 ? 1.603 : 2.231, 0, 0.593, 0.916, 0.015)
    for (let j = 0; j < 6; j++)
      box(page, '#a2a69d', 0, (i === 1 ? 1.844 : 2.483) - 0.093 * j, 0.015, 0.409, 0.023, 0.017)
    bud(page, orange, 0, i === 1 ? 2.005 : 2.634, 0.027, 0.072)
  }
  const clock = group(flush, -5.936, 3.628, 0.085)
  cyl(clock, dark, 0, 0, 0, 0.523, 0.148, half)
  cyl(clock, cream, 0, 0, 0.091, 0.474, 0.044, half)
  for (let i = 0; i < 12; i++) {
    const a = (tau * i) / 12
    box(clock, slate, 0.393 * Math.sin(a), 0.393 * Math.cos(a), 0.128, 0.018, 0.063, 0.015, 0, 0, -a)
  }
  rod(clock, slate, 0, 0, 0.146, 0.207, -0.069, 0.146, 0.022)
  rod(clock, slate, 0, 0, 0.148, 0.311, 0.166, 0.148, 0.015)
}
function carton(g, x, y, z, s, open = false) {
  box(g, '#bd8651', x, y + s / 2, z, s, s, s)
  if (open) {
    box(g, dark, x, y + s, z, s * 0.96, 0.032, s * 0.96)
    for (const i of pairs) box(g, honey, x + i * s * 0.57, y + s * 1.17, z, s * 0.39, 0.032, s, 0, 0, i * 1.1)
  } else box(g, '#e8bb77', x, y + s * 0.518, z, 0.16, s * 1.004, s * 1.02)
  box(g, cream, x, y + s * 0.48, z + s * 0.51, s * 0.51, s * 0.23, 0.03)
}
const ebony = '#211f29'
// A decorative staff and a rehearsal annotation. No score is loaded from the archive.
function score(marked = false) {
  return painted(384, 408, '#fff2d8', (c, w, h) => {
    type(c, marked ? '弦乐合奏' : '总谱', w / 2, 38, 28, '#534341', w - 44)
    c.strokeStyle = '#625951'
    c.lineWidth = 2
    for (let y = 88; y < h - 19; y += 83) {
      for (let line = 0; line < 5; line++) c.fillRect(29, y + line * 9, w - 58, 1.9)
      for (let j = 0; j < 4; j++) c.fillRect(29 + j * 108, y, 2, 36)
      c.fillRect(71, y + 18, 28, 7)
      c.fillRect(181, y + 12, 26, 7)
      c.fillRect(282, y + 18, 28, 7)
    }
    if (marked) {
      c.strokeStyle = '#b54d4c'
      c.lineWidth = 4
      c.beginPath()
      c.ellipse(191, 194, 64, 39, -0.17, 0, tau)
      c.stroke()
      type(c, '再轻一点', 277, 235, 25, '#b44548', 163, '"KaiTi"')
    }
  })
}
function grandPiano(g) {
  const shape = new T.Shape()
  shape.moveTo(-1.657, 0.42)
  shape.lineTo(-1.657, -0.913)
  shape.bezierCurveTo(-1.657, -1.522, -0.672, -1.589, -0.25, -1.302)
  shape.bezierCurveTo(0.09, -1.049, 0.118, -0.629, 0.872, -0.57)
  shape.bezierCurveTo(1.435, -0.544, 1.657, -0.332, 1.657, 0.109)
  shape.lineTo(1.657, 0.42)
  shape.closePath()
  const shell = new T.ExtrudeGeometry(shape, {
    depth: 0.349,
    curveSegments: 14,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.022,
    bevelSegments: 2,
  })
  const varnish = new T.MeshPhongMaterial({ color: '#1b1b24', specular: '#827786', shininess: 29 })
  form(g, shell, varnish, 0, 1.296, 0, 1, 1, 1, half)
  form(g, shell, bronze, 0, 1.343, 0, 0.931, 0.925, 0.117, half)
  form(g, shell, '#845042', 0, 1.358, -0.01, 0.866, 0.881, 0.045, half)
  for (let j = -12; j <= 12; j++) {
    const x = j * 0.105
    const length = j < -3 ? 1.37 : j < 2 ? 1.03 : 0.658
    rod(g, '#ddb365', x, 1.387, 0.278, x - 0.084, 1.387, 0.278 - length, 0.008)
  }
  for (let j = -1; j < 2; j++)
    rod(
      g,
      bronze,
      -1.344 + 0.987 * (j + 1),
      1.414,
      j === -1 ? -1.019 : -0.413,
      -0.724 + 0.986 * (j + 1),
      1.414,
      0.292,
      0.036,
    )
  // Pivot the lid at the long straight side. The end of the prop is in lid space.
  const hinge = -1.644,
    angle = 0.53
  const lid = group(g, hinge, 1.37, 0)
  lid.rotation.z = angle
  form(lid, shell, varnish, -hinge, 0.112, 0, 1, 0.979, 0.246, half)
  form(lid, shell, '#383445', -hinge, 0.128, 0, 0.979, 0.969, 0.049, half)
  rod(g, ebony, 1.452, 1.326, 0.261, hinge + 2.87 * Math.cos(angle), 1.395 + 2.87 * Math.sin(angle), 0.228, 0.043)
  for (const z of [-0.763, -0.118, 0.296]) cyl(g, bronze, hinge, 1.343, z, 0.046, 0.191, half)
  for (const [x, z] of [
    [-1.397, 0.518],
    [1.397, 0.518],
    [-0.943, -1.085],
  ]) {
    form(g, 'pot', ebony, x, 0.547, z, 0.221, 0.872, 0.214)
    box(g, ebony, x, 0.879, z, 0.274, 0.181, 0.25)
    cyl(g, bronze, x, 0.159, z, 0.097, 0.083)
    cyl(g, '#9e7239', x, 0.073, z, 0.071, 0.107, half)
  }
  box(g, ebony, 0, 0.928, 0.614, 3.331, 0.198, 0.69)
  box(g, ebony, 0, 1.209, 0.407, 3.309, 0.236, 0.131)
  for (const s of pairs) soft(g, ebony, 1.586 * s, 1.064, 0.686, 0.178, 0.226, 0.547)
  box(g, '#9a4847', 0, 1.085, 0.491, 3.036, 0.061, 0.056)
  const width = 2.914 / 52
  for (let i = 0; i < 52; i++) {
    const x = (i - 25.5) * width
    box(g, '#fff7dd', x, 1.079, 0.709, width - 0.003, 0.097, 0.394)
    if (i < 51 && i % 7 !== 1 && i % 7 !== 4) box(g, '#181823', x + width / 2, 1.165, 0.62, 0.034, 0.074, 0.219)
  }
  box(g, bronze, 0, 1.241, 0.477, 0.441, 0.045, 0.016)
  const rack = group(g, 0, 1.578, 0.498)
  rack.rotation.x = -0.18
  box(rack, ebony, 0, 0, 0, 1.312, 0.557, 0.059)
  const music = score()
  for (const s of pairs) form(rack, 'plane', music, s * 0.273, 0.028, 0.051, 0.529, 0.511, 1, 0, 0.05 * s)
  for (const s of pairs) box(g, ebony, s * 0.211, 0.542, 0.559, 0.072, 0.694, 0.083)
  box(g, ebony, 0, 0.194, 0.602, 0.519, 0.114, 0.155)
  for (let i = -1; i <= 1; i++) soft(g, bronze, 0.131 * i, 0.188, 0.754, 0.08, 0.052, 0.352, -0.142)
  desk(g, 0, 1.26, 1.23, 0.432, 0.548, ebony)
  soft(g, '#513641', 0, 0.606, 1.264, 1.238, 0.16, 0.453)
  for (let i = -2; i <= 2; i++) cyl(g, '#9e6b5a', 0.212 * i, 0.688, 1.262, 0.018, 0.014)
}
function conductor(g, w, d) {
  box(g, '#714c3a', 0, 0.083, 0, w, 0.166, d)
  box(g, '#d2a475', 0, 0.176, 0, w - 0.017, 0.036, d - 0.017)
  box(g, '#925b48', 0, 0.199, 0, w - 0.136, 0.016, d - 0.136)
  for (let j = 0; j < 3; j++) {
    const a = (j * tau) / 3
    rod(g, ebony, 0, 0.671, 0, 0.396 * Math.sin(a), 0.221, 0.396 * Math.cos(a), 0.026)
  }
  cyl(g, ebony, 0, 0.862, 0, 0.036, 1.126)
  for (const y of [0.674, 1.162]) cyl(g, '#6c5d51', 0, y, 0, 0.053, 0.079)
  const rack = group(g, 0, 1.689, -0.053)
  rack.rotation.x = -0.398
  const sheet = score(true)
  for (const s of pairs) {
    box(rack, ebony, 0, 0.372 * s, 0, 1.364, 0.057, 0.038)
    box(rack, ebony, 0.655 * s, 0, 0, 0.059, 0.724, 0.038)
    for (const i of pairs) rod(rack, ebony, s * 0.043, i * 0.353, 0, s * 0.632, -i * 0.353, 0, 0.019)
    form(rack, 'plane', sheet, s * 0.319, 0.033, -0.03, 0.53, 0.725, 1, 0, 0, -0.021 * s)
  }
  box(rack, ebony, 0, 0, 0, 0.074, 0.737, 0.049)
  box(rack, ebony, 0, -0.393, 0.046, 1.345, 0.051, 0.197)
  cyl(rack, bronze, 0, -0.22, 0.035, 0.041, 0.065, half)
  rod(rack, cream, -0.521, -0.344, 0.107, 0.093, -0.34, 0.087, 0.012)
}
function timpani(g) {
  const bowl = new T.LatheGeometry(
    [
      [0, 0.292],
      [0.238, 0.337],
      [0.453, 0.446],
      [0.572, 0.575],
      [0.648, 0.762],
      [0.655, 1.107],
    ].map(([x, y]) => new T.Vector2(x, y)),
    32,
  )
  for (const s of pairs) {
    const p = group(g, 0.718 * s, 0, 0.142 * s)
    p.scale.setScalar(s > 0 ? 1 : 0.92)
    form(p, bowl, '#ad563a')
    cyl(p, '#5f3b34', 0, 1.124, 0, 0.661, 0.162)
    cyl(p, bronze, 0, 1.24, 0, 0.684, 0.105)
    cyl(p, '#f6e2c2', 0, 1.305, 0, 0.631, 0.049)
    for (let i = 0; i < 8; i++) {
      const t = (i * tau) / 8
      const leg = group(p, 0, 0, 0, t)
      box(leg, slate, 0, 1.03, 0.66, 0.078, 0.439, 0.061)
      cyl(leg, steel, 0, 1.25, 0.661, 0.044, 0.088)
      if (i % 2 === 1) rod(leg, slate, 0, 0.006, 0.757, 0, 0.912, 0.655, 0.038)
    }
    for (const i of pairs) {
      rod(p, walnut, 0.17 * i + 0.091, 1.365, 0.389, 0.17 * i - 0.087, 1.396, -0.269, 0.027)
      bud(p, cream, 0.17 * i - 0.1, 1.401, -0.31, 0.158)
    }
  }
}
function touringCase(g, w, d) {
  desk(g, 0, 0, w - 0.034, d - 0.023, 0.584, walnut)
  soft(g, '#293647', 0, 0.824, 0, 2.48, 0.482, 1.048)
  box(g, bronze, 0, 1.039, 0, 2.436, 0.044, 1.062)
  soft(g, '#39536b', 0, 1.139, 0, 2.473, 0.177, 1.058)
  const print = painted(640, 262, '#39536b', c => {
    for (const [x, y, angle, text, color] of [
      [106, 139, -0.23, 'TOUR', '#ac5a40'],
      [291, 88, 0.134, '海滨', '#528f83'],
      [456, 156, -0.36, 'SOLA', '#a77e4f'],
    ]) {
      c.save()
      c.translate(x, y)
      c.rotate(angle)
      c.fillStyle = cream
      c.fillRect(-82, -44, 164, 88)
      c.fillStyle = color
      c.fillRect(-76, -38, 152, 76)
      type(c, text, 0, 0, 43, cream, 121)
      c.restore()
    }
  })
  surface(g, print, -0.011, 1.234, 0, 2.018, 0.81)
  for (const s of pairs) {
    box(g, bronze, s * 0.894, 1.061, 0.536, 0.152, 0.217, 0.054)
    box(g, bronze, s * 0.278, 0.919, 0.551, 0.061, 0.089, 0.092)
    for (const side of pairs) soft(g, bronze, s * 1.147, 0.723, side * 0.452, 0.181, 0.152, 0.159)
  }
  soft(g, ebony, 0, 0.914, 0.598, 0.631, 0.075, 0.077)
  rod(g, bronze, 0.89, 1.077, 0.551, 0.793, 0.945, 0.578, 0.013)
  form(g, 'plane', card('巡演', '#f8b055', dark), 0.746, 0.857, 0.581, 0.354, 0.187, 1, 0, 0, -0.334)
}

// The archived cello stands against the rear wall. Keep its endpin, bow and strings
// in the wall reveal so that no extra obstacle is needed in the percussion aisle.
function cello(g, x, z) {
  const body = group(g, x, 0.372, z)
  box(g, walnut, x + 0.284, 0.183, z, 2.269, 0.366, 0.459)
  body.rotation.z = -0.095
  const outline = new T.Shape()
  outline.moveTo(0, 0.251)
  outline.bezierCurveTo(-0.489, 0.251, -0.822, 0.501, -0.714, 0.997)
  outline.quadraticCurveTo(-0.679, 1.183, -0.578, 1.216)
  outline.bezierCurveTo(-0.381, 1.218, -0.335, 1.657, -0.566, 1.682)
  outline.bezierCurveTo(-0.634, 2.151, -0.389, 2.451, 0, 2.451)
  outline.bezierCurveTo(0.389, 2.451, 0.634, 2.151, 0.566, 1.682)
  outline.bezierCurveTo(0.335, 1.657, 0.381, 1.218, 0.578, 1.216)
  outline.quadraticCurveTo(0.679, 1.183, 0.714, 0.997)
  outline.bezierCurveTo(0.822, 0.501, 0.489, 0.251, 0, 0.251)
  const shell = new T.ExtrudeGeometry(outline, {
    depth: 0.197,
    curveSegments: 13,
    bevelThickness: 0.022,
    bevelSize: 0.021,
    bevelSegments: 2,
  })
  form(body, shell, '#65352a', 0, 0, -0.091)
  form(body, new T.ShapeGeometry(outline, 16), '#c97949', 0, 0.046, 0.134, 0.959, 0.964, 1)
  cyl(body, bronze, 0, 0.151, 0, 0.043, 0.289)
  box(body, '#8d4835', 0, 2.871, 0.017, 0.151, 1.297, 0.161)
  box(body, ebony, 0, 2.576, 0.149, 0.16, 1.882, 0.064)
  form(body, 'pot', ebony, 0, 0.581, 0.169, 0.285, 0.607, 0.051)
  soft(body, '#e6b975', 0, 1.132, 0.19, 0.421, 0.129, 0.088)
  for (const s of pairs) {
    const curve = [
      [-0.031, 1.51],
      [0.028, 1.557],
      [0.079, 1.497],
      [-0.019, 1.217],
      [-0.048, 0.986],
      [0.066, 0.907],
      [0.082, 0.992],
    ]
    tube(
      body,
      '#42231f',
      curve.map(([u, y]) => [s * (0.258 + u), y, 0.157]),
      0.024,
    )
    for (const y of [3.585, 3.766]) {
      rod(body, ebony, 0, y, 0, 0.222 * s, y - 0.036, 0, 0.029)
      bud(body, bark, 0.213 * s, y - 0.042, 0, 0.126, 0.096, 0.114)
    }
  }
  for (let j = -1.5; j <= 1.5; j++) {
    rod(body, '#ffdfa1', 0.044 * j, 0.835, 0.201, 0.055 * j, 1.139, 0.242, 0.006)
    rod(body, cream, 0.055 * j, 1.139, 0.242, 0.034 * j, 3.491, 0.18, 0.006)
  }
  soft(body, '#b27548', 0, 3.699, 0.044, 0.21, 0.438, 0.159)
  cyl(body, bronze, 0, 3.938, 0.023, 0.126, 0.241, 0, 0, half)
  cyl(body, bark, 0, 3.938, 0.028, 0.065, 0.249, 0, 0, half)
  const bow = group(g, x + 1.18, 0.34, z + 0.013)
  bow.rotation.z = -0.076
  rod(bow, bark, 0, 0.048, 0, 0, 3.422, 0, 0.024)
  rod(bow, cream, -0.067, 0.287, 0, -0.067, 3.409, 0, 0.011)
  box(bow, ebony, -0.035, 0.223, 0, 0.117, 0.322, 0.072)
  box(bow, bronze, -0.029, 3.402, 0, 0.114, 0.05, 0.048)
}
function musicWall(g, spec) {
  const z = spec.bounds.back - 0.491
  cello(g, 2.122, z - 0.191)
  const print = painted(512, 596, '#fbeed7', c => {
    c.fillStyle = '#93b6b8'
    c.beginPath()
    c.moveTo(0, 334)
    c.lineTo(261, 596)
    c.lineTo(0, 596)
    c.fill()
    c.strokeStyle = '#9a7764'
    c.lineWidth = 5
    for (let j = 0; j < 5; j++) {
      c.beginPath()
      c.moveTo(0, 39 + j * 45)
      c.bezierCurveTo(254, 88 + j * 44, 162, 301 + j * 40, 512, 374 + j * 44)
      c.stroke()
    }
    type(c, '春 日 合 奏', 359, 85, 39, '#643f35', 253)
    type(c, 'O R C H E S T R A', 363, 134, 18, '#906d59', 233)
    c.fillStyle = '#594739'
    c.fillRect(261, 217, 155, 25)
    for (let i = 0; i < 2; i++) {
      c.fillRect(263 + i * 143, 232, 11, 134)
      c.beginPath()
      c.ellipse(240 + i * 143, 358, 36, 23, -0.46, 0, tau)
      c.fill()
    }
  })
  box(g, walnut, -0.008, 2.813, z - 0.065, 2.372, 2.705, 0.158)
  box(g, honey, 0, 2.813, z + 0.025, 2.235, 2.587, 0.052)
  form(g, 'plane', print, 0, 2.813, z + 0.056, 2.132, 2.455)
  const stacks = group(g, -5.085, 0, z - 0.154)
  stacks.scale.z = 0.631
  shelf(stacks, 0, 0, 4.243, 1.636, 2, seeded(95))
  for (const s of pairs) {
    const disc = group(g, -5.056 + s * 0.954, 2.994, z)
    box(disc, bark, 0, 0, -0.114, 1.496, 1.659, 0.13)
    box(disc, s < 0 ? '#9daf9b' : '#d89771', 0, 0, -0.042, 1.381, 1.551, 0.032)
    cyl(disc, ebony, 0, 0.143, 0, 0.517, 0.068, half)
    cyl(disc, s < 0 ? '#d49c58' : '#d98d98', 0, 0.143, 0.044, 0.197, 0.051, half)
    cyl(disc, cream, 0, 0.143, 0.08, 0.034, 0.023, half)
    box(disc, cream, 0, -0.556, 0, 0.801, 0.109, 0.031)
  }
  // Flush slatted acoustic panels and a row of stored parts above the drums.
  box(g, walnut, 5.748, 2.689, z - 0.181, 3.241, 2.182, 0.135)
  for (let j = -8; j <= 8; j++) box(g, '#cc9263', 5.748 + j * 0.181, 2.689, z - 0.084, 0.117, 2.037, 0.091)
  box(g, bark, 5.733, 1.445, z - 0.067, 3.483, 0.135, 0.405)
  for (let j = 0; j < 3; j++) stack(g, 4.628 + j * 0.917, 1.515, z - 0.061, 2 + (j % 2))
}

// MindShop is a packed atlas. The register is laid out sideways there. Its display
// must face the staff aisle (-Z) while the hinged support faces the customers.
const colaRed = '#b52c36',
  bark = '#62413b',
  steel = '#b6b8ba'
function soda(g, x, y, z) {
  const can = group(g, x, y, z)
  cyl(can, colaRed, 0, 0.225, 0, 0.17, 0.414)
  for (const h of [0.025, 0.437]) cyl(can, steel, 0, h, 0, 0.174, 0.035)
  cyl(can, '#737580', 0, 0.455, 0, 0.133, 0.008)
  soft(can, cream, 0, 0.465, 0.004, 0.064, 0.013, 0.127)
  for (const s of pairs) {
    const front = group(can, 0, 0, 0, s === 1 ? 0 : PI)
    bud(front, '#fdf1d6', 0, 0.249, 0.16, 0.252, 0.137, 0.038, 0, 0, 0.38)
    bud(front, colaRed, 0.009, 0.251, 0.181, 0.119, 0.082, 0.021, 0, 0, 0.36)
    box(front, cream, 0, 0.115, 0.17, 0.132, 0.018, 0.011)
  }
}
function candyJar(g, x, y, z) {
  const cat = group(g, x, y, z, 0.13)
  const ink = '#302a34',
    gold = '#ffce77'
  ball(cat, ink, 0, 0.264, 0, 0.815, 0.579, 0.638)
  cyl(cat, ink, 0, 0.065, 0, 0.275, 0.118)
  cyl(cat, ink, 0, 0.474, 0, 0.284, 0.09)
  for (const s of pairs) {
    form(cat, 'cone', ink, s * 0.296, 0.464, 0.094, 0.222, 0.316, 0.197, 0, 0, -s * 0.22)
    bud(cat, gold, s * 0.123, 0.315, 0.305, 0.042, 0.113, 0.037)
    for (let j = -1; j <= 1; j++)
      rod(cat, gold, s * 0.209, 0.246 + j * 0.046, 0.27, s * 0.347, 0.246 + j * 0.088, 0.208, 0.012)
  }
  bud(cat, '#f79e8a', 0, 0.253, 0.319, 0.058, 0.041, 0.03)
  for (const [i, color] of ['#7abaf5', '#ffab33', '#fc878b', '#e57caa'].entries()) {
    const side = i - 1.5,
      h = 1.042 - 0.158 * Math.abs(side)
    const candy = group(cat, side * 0.368, h, i % 2 ? 0.068 : -0.051, side * 0.17)
    rod(cat, cream, side * 0.092, 0.471, 0, side * 0.368, h, candy.position.z, 0.023)
    cyl(candy, cream, 0, 0, 0, 0.211, 0.091, half)
    for (const s of pairs) {
      form(candy, 'cone', color, s * 0.137, 0.156, 0, 0.134, 0.143, 0.094, 0, 0, -s * 0.44)
      bud(candy, color, s * 0.071, -0.245, 0, 0.161, 0.091, 0.083, 0, 0, s * 0.31)
    }
    const spiral = painted(128, 128, color, (c, w, h) => {
      c.strokeStyle = '#fff4c8'
      c.lineWidth = 7
      c.lineCap = 'round'
      c.beginPath()
      for (let a = 0; a < 14.18; a += 0.11) c.lineTo(w / 2 + 3.99 * a * Math.cos(a), h / 2 + 3.99 * a * Math.sin(a))
      c.stroke()
    })
    cyl(candy, spiral, 0, 0, 0.049, 0.193, 0.012, half)
  }
}
function register(g, x, z) {
  const till = group(g, x, 1.24, z, -0.19)
  const ink = '#3b3540'
  soft(till, ink, 0, 0.094, 0, 1.19, 0.188, 0.721)
  box(till, '#786670', 0, 0.079, 0.353, 1.062, 0.042, 0.039)
  box(till, ink, 0, 0.363, 0.068, 0.186, 0.479, 0.18)
  const face = group(till, 0, 0.701, 0.01)
  face.rotation.x = 0.43
  soft(face, ink, 0, 0, 0, 1.23, 0.826, 0.127)
  soft(face, '#504851', 0, 0, 0.077, 0.932, 0.587, 0.063)
  for (let i = 0; i < 6; i++) box(face, '#292834', -0.307 + i * 0.122, 0.191, 0.114, 0.073, 0.024, 0.014)
  cyl(face, ink, 0, 0, 0.162, 0.1, 0.31, 0, 0, half)
  box(face, '!#83cfce', 0, 0, -0.067, 1.082, 0.672, 0.017)
  for (let j = 0; j < 4; j++) box(face, cream, -0.122, 0.191 - j * 0.119, -0.083, 0.63 - j * 0.052, 0.035, 0.014)
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 2; j++)
      box(till, i === 3 ? '#ecada6' : '#918289', -0.346 + i * 0.225, 0.2, -0.139 - j * 0.129, 0.186, 0.032, 0.092)
}
function checkout(g, w, d) {
  const oak = '#77554e'
  box(g, bark, 0, 0.083, 0, w - 0.15, 0.166, d - 0.14)
  box(g, oak, 0, 0.626, -0.616, w - 0.14, 0.966, 0.206)
  box(g, oak, -1.131, 0.613, 0, 3.381, 0.984, d - 0.21)
  box(g, oak, 2.534, 0.613, 0, 0.556, 0.984, d - 0.21)
  box(g, bark, 1.401, 0.581, -0.503, 1.71, 0.919, 0.062)
  for (const x of [-2.721, -1.133, 0.482, 2.342, 2.747]) {
    box(g, '#ac7c70', x, 0.611, 0.722, 0.121, 0.954, 0.091)
    box(g, '#dab087', x, 0.602, 0.77, 0.033, 0.862, 0.018)
  }
  box(g, bark, 0, 1.078, 0, w - 0.114, 0.13, d - 0.048)
  box(g, '#88635b', 0, 1.166, 0, w, 0.148, d)
  box(g, '#ba9180', 0, 1.154, 0.805, w - 0.083, 0.039, 0.018)
  // A folded carton tucked into the open bay, with the two eyes on its dark label.
  const crate = group(g, 1.385, 0.168, 0.136, -0.047)
  box(crate, '#bd845a', 0, 0.308, 0, 1.216, 0.612, 0.978)
  box(crate, '#513749', 0, 0.613, 0, 1.16, 0.02, 0.893)
  for (const i of pairs) {
    box(crate, '#d5a270', 0, 0.685, i * 0.491, 1.217, 0.036, 0.161, -1.14 * i)
    box(crate, '#deb17a', i * 0.621, 0.704, 0, 0.218, 0.042, 0.943, 0, 0, 1.18 * i)
  }
  box(crate, '#674457', 0, 0.338, 0.498, 0.846, 0.371, 0.028)
  for (const s of pairs) {
    bud(crate, '!#ffd391', s * 0.162, 0.361, 0.523, 0.089, 0.154, 0.036)
    bud(crate, '#ef94ac', s * 0.268, 0.271, 0.521, 0.115, 0.043, 0.025)
  }
  register(g, -0.778, -0.083)
  candyJar(g, -2.161, 1.24, 0.148)
  for (let j = 0; j < 3; j++) soda(g, 0.382 + j * 0.412, 1.24, 0.262)
  box(g, '#e6c1a1', 2.041, 1.291, 0.146, 1.06, 0.099, 0.761)
  for (const i of pairs) {
    const bag = group(g, 2.041 + i * 0.23, 1.604, 0.15, i * 0.092)
    bag.rotation.x = -0.29
    const base = i < 0 ? '#ffc934' : '#ffa976'
    soft(bag, base, 0, 0, 0, 0.424, 0.548, 0.178)
    for (const s of pairs) box(bag, base, 0, s * 0.265, 0, 0.434, 0.057, 0.111)
    box(bag, i < 0 ? bark : cream, 0, 0.12, 0.091, 0.323, 0.123, 0.021)
    for (let j = -1; j <= 1; j++) box(bag, base, j * 0.069, 0.121, 0.106, 0.031, 0.063, 0.012, 0, 0, -0.31)
    for (let j = 0; j < 3; j++)
      bud(bag, i < 0 ? cream : '#b6769c', (j - 1) * 0.066, -0.082, 0.099, 0.113, 0.166, 0.028, 0, 0, j * 1.32)
  }
}
function shopWall(g, spec, lighting) {
  const back = spec.bounds.back - 0.42
  const shelf = group(g, 0, 0, back - 0.276)
  const wood = '#b78370'
  box(shelf, '#805a56', 0, 2.959, -0.183, 7.666, 2.131, 0.081)
  for (const s of pairs) box(shelf, wood, s * 3.812, 2.956, 0, 0.149, 2.292, 0.541)
  for (let j = 0; j < 3; j++) {
    const y = 1.877 + j * 1.046
    box(shelf, wood, 0, y, 0, 7.647, 0.121, 0.546)
    box(shelf, '#edbe9a', 0, y + 0.026, 0.267, 7.644, 0.052, 0.018)
    if (j === 2) continue
    for (let k = -5; k <= 5; k++) {
      const jar = group(shelf, k * 0.66, y + 0.061, 0.059)
      const tint = (k + j * 2) % 3 === 0 ? '#fff0ca' : '#edb185'
      const label = tint === '#fff0ca' ? '#cc8851' : '#fff2d0'
      cyl(jar, tint, 0, 0.337, 0, 0.211, 0.666)
      for (const a of [0.094, 0.55]) cyl(jar, label, 0, a, 0, 0.216, 0.035)
      cyl(jar, j ? '#e98d51' : '#f4c385', 0, 0.694, 0, 0.224, 0.075)
      cyl(jar, label, 0, 0.338, 0.206, 0.132, 0.026, half)
      for (const s of pairs) bud(jar, tint, s * 0.045, 0.338, 0.224, 0.073, 0.123, 0.016, 0, 0, -s * 0.619)
    }
  }
  const hot = group(g, -5.797, 0, back - 0.301)
  box(hot, bark, 0, 0.56, 0, 2.737, 1.12, 0.52)
  box(hot, '#836058', 0, 1.119, 0, 2.836, 0.178, 0.591)
  for (const s of pairs) {
    box(hot, '#936e64', s * 0.656, 0.56, 0.247, 1.211, 0.86, 0.038)
    box(hot, bronze, s * 0.187, 0.78, 0.278, 0.192, 0.047, 0.026)
  }
  const warmer = group(hot, 0.072, 1.208, 0)
  box(warmer, '#6c6363', 0, 0.218, 0, 2.043, 0.432, 0.585)
  box(warmer, '#cb756b', 0, 0.21, 0.289, 1.982, 0.189, 0.016)
  box(warmer, cream, 0, 0.215, 0.303, 1.973, 0.05, 0.017)
  for (const s of pairs) cyl(warmer, s > 0 ? '!#ffde74' : steel, s * 0.82, 0.318, 0.311, 0.049, 0.027, half)
  box(warmer, steel, 0, 0.439, 0, 2.08, 0.059, 0.602)
  for (let j = 0; j < 4; j++) cyl(warmer, '#aea39a', 0, 0.5, (j - 1.5) * 0.131, 0.057, 1.924, 0, 0, half)
  for (const s of pairs) {
    const dog = group(warmer, s * 0.446, 0.629, s * 0.069)
    cyl(dog, '#de7549', 0, 0, 0, 0.106, 0.677, 0, 0, half)
    for (const end of pairs) bud(dog, '#de7549', end * 0.333, 0, 0, 0.148, 0.211, 0.211)
    for (let j = -1; j <= 1; j++)
      rod(dog, '#ffa873', j * 0.163 - 0.044, 0.106, 0, j * 0.163 + 0.037, 0.049, 0.096, 0.013)
  }
  box(warmer, glass('#b0ebff', 0.12), 0, 0.972, 0, 2.027, 0.978, 0.553)
  for (const side of pairs)
    for (const s of pairs) {
      box(warmer, cream, side * 1.017, 0.963, s * 0.279, 0.033, 1.039, 0.033)
      box(warmer, cream, 0, side > 0 ? 1.47 : 0.49, s * 0.282, 2.052, 0.026, 0.028)
    }
  box(warmer, '!#ffe1a3', 0, 1.44, 0, 1.971, 0.049, 0.486)
  for (const x of [-0.816, -0.699])
    box(warmer, glass('#ffffff', 0.64), x, 1.084, 0.287, 0.037, 0.512, 0.007, 0, 0, -0.32)
  lampGlow(warmer, lighting, 0, 1.19, 0.08, 0.758, 0.482)
  // The open shelf on the other side holds wrapped loaves and the small hanging sign.
  const sign = group(g, 5.742, 2.89, back - 0.046)
  for (const s of pairs) rod(sign, bark, 0, 1.169, -0.088, s * 1.025, 0.516, 0, 0.02)
  cyl(sign, bronze, 0, 1.142, -0.049, 0.072, 0.121, half)
  soft(sign, bark, 0, 0, -0.075, 2.853, 1.273, 0.131)
  form(sign, 'plane', card('学院商店', '#347b80', '#ffe3bf'), 0, 0, 0, 2.688, 1.093)
  box(sign, wood, 0, -0.866, -0.219, 3.018, 0.118, 0.516)
  for (let j = 0; j < 4; j++)
    soft(sign, j % 2 ? '#ffe1a1' : '#f1ab73', -1.103 + j * 0.473, -0.542, -0.18, 0.42, 0.531, 0.304)
  foliage(sign, 0.989, -0.804, -0.241, 0.553)
}

// Both displays face the central aisle. The end bays also read from the entry camera.
function marketDisplay(g, drinks, w, d) {
  const p = group(g, 0, 0, 0, drinks ? -half : half)
  const frame = drinks ? '#427d82' : '#965e41',
    trim = drinks ? '#a5cdd1' : '#f0c177'
  const height = drinks ? 2.51 : 1.92
  box(p, frame, 0, 0.126, 0, d, 0.252, w)
  box(p, drinks ? '#bedce3' : '#9d673f', 0, height / 2, 0, d - 0.07, height, 0.104)
  const pane = glass()
  const canned = ['#e77a42', '#4ead9b', '#f2cd66', '#bc5454', '#e8847d']
  for (const s of pairs) {
    const row = group(p, 0, 0, 0, s === 1 ? 0 : PI)
    for (let j = 0; j < 3; j++) {
      const y = 0.31 + (j * (height - 0.32)) / 3
      box(row, drinks ? '#e0efee' : '#e8bd87', 0, y, 0.559, d - 0.123, 0.093, 1.033)
      box(row, frame, 0, y - 0.018, 1.072, d - 0.121, 0.124, 0.061)
      for (let k = -2; k <= 2; k++) {
        const x = k * 0.632
        box(row, cream, x, y, 1.112, 0.213, 0.078, 0.022)
        if (drinks) {
          const c = j === 2 ? '#f6ad44' : canned[(j + k + 2) % 5]
          for (const z of [0.351, 0.844]) {
            cyl(row, c, x, y + 0.247, z, 0.161, 0.399)
            cyl(row, cream, x, y + 0.223, z, 0.163, 0.127)
            form(row, 'post', j === 2 ? '#f47738' : frame, x, y + 0.479, z, 0.149, 0.084, 0.149)
          }
        } else {
          const pastry = group(row, x, y + 0.061, 0.685)
          if (j === 0) {
            soft(pastry, '#be693e', 0, 0.161, 0, 0.493, 0.309, 0.711)
            for (let a = -1; a <= 1; a++) bud(pastry, '#edab61', 0, 0.286, a * 0.201, 0.473, 0.147, 0.246)
          } else if (j === 1) {
            bud(pastry, '#d98543', 0, 0.154, 0, 0.556, 0.31, 0.656)
            for (let a = -1; a <= 1; a++) box(pastry, '#ffe09d', 0, 0.29, a * 0.111, 0.281, 0.022, 0.038, 0, 0.297)
          } else {
            form(pastry, 'pot', '#b86a48', 0, 0.104, 0, 0.432, 0.204, 0.494)
            bud(pastry, cream, 0, 0.23, 0, 0.417, 0.195, 0.471)
            bud(pastry, '#da5058', 0, 0.369, 0, 0.125, 0.126, 0.128)
          }
        }
      }
    }
    for (const x of [-1.722, 0, 1.722]) box(row, frame, x, height / 2, 1.142, 0.091, height, 0.092)
    box(row, pane, 0, height / 2 + 0.054, 1.137, d - 0.16, height - 0.271, 0.023)
    if (drinks) for (const i of pairs) box(row, cream, i * 0.132, 1.21, 1.166, 0.048, 0.428, 0.063)
    box(row, pane, 1.709, height / 2 + 0.037, 0, 0.013, height - 0.24, w - 0.115)
    box(row, trim, 0, height - 0.063, 1.134, d - 0.099, 0.152, 0.097)
  }
  box(p, frame, 0, height + 0.102, 0, d, 0.212, w)
  box(p, trim, 0, height + 0.211, 0, d - 0.15, 0.035, w - 0.114)
  for (const i of pairs) {
    const header = group(g, 0, height + 0.303, i * 1.518, i < 0 ? PI : 0)
    soft(header, frame, 0, 0.126, 0, 2.181, 0.538, 0.104)
    form(
      header,
      'plane',
      drinks ? card('柑橘汽水', '#418486', '#fbefbf') : card('今日烘焙', '#ad5e40', '#fff3d1'),
      0,
      0.126,
      0.061,
      1.82,
      0.468,
    )
  }
  if (!drinks) {
    for (let k = -1; k <= 1; k++) {
      const tray = group(g, 0, height + 0.283, k * 0.776)
      box(tray, bark, 0, 0, 0, 2.11, 0.091, 0.684)
      for (let j = -2; j <= 2; j++) {
        const x = j * 0.393
        bud(tray, '#cb7842', x, 0.148, 0, 0.362, 0.202, 0.562)
        for (const a of [-1, 0, 1]) box(tray, '#ffcd87', x, 0.241, a * 0.121, 0.182, 0.026, 0.047, 0, 0.31)
      }
    }
    rod(g, bronze, 0.678, height + 0.307, 0.875, 0.678, height + 0.713, 0.834, 0.019)
    form(g, 'plane', card('预留'), 0.678, height + 0.69, 0.884, 0.501, 0.224, 1, -0.436, -0.08)
  } else {
    for (let k = -2; k <= 2; k++) box(g, '#70a8ae', 0, height + 0.245, 0.182 * k, 1.423, 0.03, 0.09)
    // A few bright beads along the chilled door.
    for (let k = 0; k < 15; k++)
      bud(g, '#d5f4f5', -1.159, 0.519 + 0.092 * k, 0.33 + 0.829 * Math.sin(67 * k), 0.024, 0.053, 0.031)
  }
}

// Wheel-thrown profiles for bowls, pots, carafes and the restaurant's copper chimney.
function lathe(g, color, x, y, z, profile, n = 20) {
  return form(
    g,
    new T.LatheGeometry(
      profile.map(([r, h]) => new T.Vector2(r, h)),
      n,
    ),
    color,
    x,
    y,
    z,
  )
}
function teapot(g, x, y, z, s = 1) {
  const pot = group(g, x, y, z)
  pot.scale.setScalar(s)
  ball(pot, cream, 0, 0.268, 0, 0.544, 0.487, 0.532)
  cyl(pot, bronze, 0, 0.052, 0, 0.177, 0.05)
  cyl(pot, bronze, 0, 0.477, 0, 0.182, 0.033)
  bud(pot, cream, 0, 0.501, 0, 0.352, 0.132, 0.342)
  bud(pot, bronze, 0, 0.592, 0, 0.081)
  band(pot, cream, 0.266, 0.322, 0, 0.344)
  tube(
    pot,
    cream,
    [
      [-0.173, 0.194, 0],
      [-0.306, 0.273, 0],
      [-0.391, 0.438, 0],
      [-0.461, 0.475, 0],
    ],
    0.052,
  )
}
function teacup(g, x, y, z, color = cream) {
  cyl(g, cream, x, y + 0.023, z, 0.213, 0.044)
  form(g, 'pot', color, x, y + 0.137, z, 0.263, 0.184, 0.263)
  cyl(g, '#a15b36', x, y + 0.234, z, 0.112, 0.011)
  band(g, color, x + 0.138, y + 0.145, z, 0.123)
}
function cafeChair(g, x, z, yaw) {
  const p = group(g, x, 0, z, yaw)
  const green = '#8ca36a'
  soft(p, green, 0, 0.487, 0, 0.598, 0.123, 0.482)
  for (const s of pairs) {
    for (const j of pairs) rod(p, green, s * 0.279, 0.015, j * 0.246, s * 0.207, 0.521, j * 0.173, 0.022)
    rod(p, green, s * 0.232, 0.468, -0.192, s * 0.184, 1.159, -0.252, 0.024)
    rod(p, green, s * 0.202, 0.548, 0.185, s * 0.224, 0.892, -0.194, 0.023)
  }
  bud(p, '#a5b777', 0, 1.024, -0.243, 0.547, 0.659, 0.123, -0.116)
  for (const i of pairs) rod(p, green, 0.201 * i, 0.575, -0.178, -i * 0.175, 0.84, -0.235, 0.023)
}
function hotpot(g) {
  desk(g, 0, 0, 2.947, 1.372, 0.933, '#ba7947')
  for (const i of pairs) for (const x of [-0.959, 0, 0.959]) cafeChair(g, x, i * 0.963, i > 0 ? PI : 0)
  const copper = '#bf7939'
  const pot = group(g, 0, 0.935, 0)
  cyl(pot, dark, 0, 0.049, 0, 0.412, 0.098)
  lathe(
    pot,
    copper,
    0,
    0,
    0,
    [
      [0.38, 0.069],
      [0.293, 0.179],
      [0.378, 0.208],
      [0.481, 0.309],
      [0.541, 0.496],
      [0.537, 0.538],
    ],
    32,
  )
  cyl(pot, '#e8b05d', 0, 0.519, 0, 0.552, 0.035)
  for (const s of pairs) {
    form(
      pot,
      new T.CircleGeometry(0.51, 24, s < 0 ? half : -half, PI),
      s < 0 ? '#bd3729' : '#ead497',
      0,
      0.543,
      0,
      1,
      1,
      1,
      -half,
    )
    band(pot, bronze, 0.533 * s, 0.374, 0, 0.212, half)
  }
  box(pot, bronze, 0, 0.537, 0, 0.026, 0.049, 1.023)
  lathe(
    pot,
    '#c88845',
    0,
    0,
    0,
    [
      [0.191, 0.513],
      [0.129, 0.681],
      [0.099, 0.897],
      [0.118, 0.963],
    ],
    24,
  )
  cyl(pot, dark, 0, 0.962, 0, 0.106, 0.014)
  for (let i = 0; i < 16; i++) {
    const a = 0.135 + (i * tau) / 16
    const x = Math.cos(a) * 0.352,
      z = Math.sin(a) * 0.352
    if (i % 3 === 0) box(pot, '#fff0b8', x, 0.586, z, 0.129, 0.091, 0.138, 0, a)
    else bud(pot, [sage, cream, orange, '#78a456'][i % 4], x, 0.575, z, 0.131, 0.122, 0.176, 0, a)
  }
  for (const s of pairs) {
    const x = s * 0.952
    box(g, cream, x, 0.966, 0.003, 0.439, 0.065, 0.731)
    for (let j = -2; j <= 2; j++) {
      cyl(g, s < 0 ? '#cf5148' : sage, x, 1.046, 0.127 * j, 0.059, 0.288, 0, 0, half)
      if (s < 0) cyl(g, '#f6b695', x + 0.058, 1.046, 0.127 * j, 0.062, 0.044, 0, 0, half)
    }
    for (const i of pairs) {
      lathe(
        g,
        cream,
        1.27 * s,
        0.939,
        0.489 * i,
        [
          [0.085, 0],
          [0.143, 0.069],
          [0.159, 0.154],
          [0.14, 0.158],
          [0.121, 0.068],
          [0, 0.044],
        ],
        14,
      )
      for (const k of pairs)
        rod(g, bark, x - 0.171, 0.954, i * 0.509 + k * 0.034, x + 0.171, 0.954, i * 0.509 + k * 0.034, 0.013)
    }
  }
  cyl(g, '#efb34c', 1.32, 1.113, 0.01, 0.094, 0.346)
  cyl(g, cream, -1.323, 0.954, 0.021, 0.11, 0.041)
  bud(g, steel, -1.324, 1.014, 0.01, 0.146, 0.064, 0.133)
  rod(g, steel, -1.324, 1.019, 0.013, -1.371, 1.067, 0.324, 0.018)
}
function cafeCounter(g, w, d) {
  const front = 0.157
  box(g, walnut, 0, 0.523, -0.316, w - 0.152, 1.046, d - 0.744)
  for (let i = -8; i <= 8; i++) box(g, '#cf9764', 0.451 * i, 0.561, front - 0.037, 0.429, 0.953, 0.081)
  for (const y of [0.109, 1.046]) box(g, '#ac724d', 0, y, front + 0.018, w - 0.133, 0.102, 0.097)
  soft(g, cream, 0, 1.127, -0.291, w, 0.166, d - 0.582)
  coffee(g, 2.432, 1.21, -0.392)
  foliage(g, -3.296, 1.21, -0.317, 0.782)
  for (let j = 0; j < 3; j++)
    bud(g, '#fff8ef', -3.296 + 0.155 * Math.cos(j * 2), 2.09 + 0.104 * Math.sin(2 * j), -0.317, 0.144, 0.184, 0.156)
  paperwork(g, -0.531, 1.21, -0.19, '体验反馈', -0.074)
  teacup(g, 0.727, 1.21, -0.262)
  teapot(g, 1.393, 1.21, -0.289, 0.83)
  const menu = group(g, -1.988, 1.628, -0.263, 0.102)
  menu.rotation.x = -0.2
  box(menu, bark, 0, 0, 0, 0.893, 0.838, 0.082)
  form(menu, 'plane', card('双拼锅底', '#894634', '#ffdf92'), 0, 0.16, 0.05, 0.796, 0.349)
  for (let j = 0; j < 3; j++) box(menu, cream, 0, -0.109 - j * 0.083, 0.049, 0.534 - 0.061 * j, 0.024, 0.019)
  for (const x of [-1.477, 0, 1.477]) {
    cyl(g, dark, x, 0.713, 0.482, 0.289, 0.104)
    band(g, bronze, x, 0.304, 0.481, 0.427, half)
    for (const s of pairs) {
      for (const j of pairs)
        rod(g, walnut, x + 0.193 * s, 0.017, 0.477 + 0.21 * j, x + 0.152 * s, 0.722, 0.477 + 0.153 * j, 0.031)
      cyl(g, walnut, x + s * 0.186, 0.928, 0.701, 0.028, 0.424)
    }
    box(g, walnut, x, 1.139, 0.707, 0.481, 0.144, 0.08)
  }
}
function booth(g, w) {
  couch(g, 0, -0.622, w, 1.194, '#bf5b43')
  for (const s of pairs)
    soft(g, s < 0 ? '#df944f' : '#e9c28b', s * 0.883, 1.131, -0.641, 0.662, 0.603, 0.227, -0.309, 0, 0.08 * s)
  desk(g, 0, 0.673, w * 0.796, 0.968, 0.821, walnut)
  teapot(g, 0, 0.821, 0.534, 0.862)
  for (const x of [-0.862, 0.862]) for (const z of [0.411, 0.921]) teacup(g, x, 0.821, z)
  surface(g, card('菜单', '#fbdd9d'), 0.134, 0.831, 0.941, 0.474, 0.212)
}
function councilTable(g, w, d) {
  const table = group(g, 0, 0.804, 0)
  form(table, 'cap', walnut, 0, 0, 0, w, 0.118, d)
  form(table, 'cap', bronze, 0, -0.065, 0, w - 0.048, 0.041, d - 0.048)
  lathe(g, dark, 0, 0, 0, [
    [0.528, 0],
    [0.503, 0.078],
    [0.231, 0.169],
    [0.153, 0.291],
    [0.143, 0.586],
    [0.441, 0.746],
  ])
  const game = group(g, -0.252, 0.868, -0.039, -0.071)
  box(game, bark, 0, 0.037, 0, 1.218, 0.074, 1.218)
  const checker = painted(512, 512, '#f4dfb9', c => {
    c.fillStyle = '#80513a'
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if ((i + j) % 2) c.fillRect(i * 64, j * 64, 64, 64)
  })
  surface(game, checker, 0, 0.079, 0, 1.142, 1.142)
  function piece(i, j, color, kind) {
    const man = group(game, (i - 3.5) * 0.1427, 0.082, (j - 3.5) * 0.1427)
    const h = kind === 'p' ? 0.109 : kind === 'k' ? 0.231 : 0.171
    form(man, 'post', color, 0, 0.019, 0, 0.116, 0.038, 0.116)
    form(man, 'pot', color, 0, h / 2 + 0.025, 0, 0.076, h, 0.076, PI)
    if (kind === 'r') form(man, 'post', color, 0, h + 0.013, 0, 0.108, 0.065, 0.109)
    else if (kind === 'n') soft(man, color, 0.016, h + 0.019, 0, 0.097, 0.081, 0.061, 0, 0, -0.326)
    else bud(man, color, 0, h + 0.019, 0, 0.094, 0.105, 0.094)
    if (kind === 'k') {
      box(man, color, 0, h + 0.101, 0, 0.024, 0.102, 0.023)
      box(man, color, 0, h + 0.106, 0, 0.087, 0.023, 0.023)
    }
    if (kind === 'q') form(man, 'pot', bronze, 0, h + 0.077, 0, 0.11, 0.054, 0.11)
  }
  for (const side of pairs) {
    const c = side < 0 ? ebony : cream
    for (let i = 0; i < 8; i++) {
      const kind = 'rnbqkbnr'[i]
      if (i !== 2) piece(i, side < 0 ? 0 : 7, c, kind)
      if (i !== 3 && i !== 5) piece(i, side < 0 ? 1 : 6, c, 'p')
    }
    piece(side < 0 ? 3 : 4, side < 0 ? 3 : 4, c, 'p')
    piece(side < 0 ? 2 : 5, side < 0 ? 2 : 5, c, 'b')
  }
  const sweets = group(g, 0.752, 0.867, -0.183)
  cyl(sweets, bronze, 0, 0.411, 0, 0.028, 0.814)
  band(sweets, bronze, 0, 0.868, 0, 0.124)
  for (let j = 0; j < 2; j++) {
    const y = 0.097 + j * 0.398,
      r = 0.349 - j * 0.079
    cyl(sweets, bronze, 0, y, 0, r, 0.042)
    cyl(sweets, cream, 0, y + 0.027, 0, r - 0.017, 0.028)
    for (let i = 0; i < 5; i++) {
      const a = (i * tau) / 5,
        x = (r - 0.108) * Math.cos(a),
        z = (r - 0.108) * Math.sin(a)
      if (i % 2) {
        box(sweets, '#f2c178', x, y + 0.111, z, 0.134, 0.129, 0.137, 0, a)
        bud(sweets, colaRed, x, y + 0.203, z, 0.077)
      } else {
        cyl(sweets, cream, x, y + 0.096, z, 0.077, 0.062)
        for (const s of pairs) cyl(sweets, i === 2 ? sage : '#e88998', x, y + 0.092 + 0.037 * s, z, 0.086, 0.044)
      }
    }
  }
  teapot(g, 0.627, 0.867, 0.416, 0.671)
  for (const z of [-0.272, 0.231]) teacup(g, -1.047, 0.867, z)
}
function pourOver(g, w, d) {
  desk(g, 0, 0, w, d, 1.09, dark)
  const set = group(g, 0, 1.091, 0)
  // Glass server, the shallow coffee line, paper filter and a fluted ceramic cone.
  cyl(set, bark, -0.327, 0.044, 0.018, 0.352, 0.088)
  const jug = group(set, -0.327, 0.089, 0.018)
  lathe(jug, glass('#c1effa', 0.29), 0, 0, 0, [
    [0.194, 0.013],
    [0.252, 0.069],
    [0.256, 0.202],
    [0.161, 0.39],
    [0.168, 0.438],
  ])
  cyl(jug, '#633524', 0, 0.081, 0, 0.237, 0.127)
  cyl(jug, slate, 0, 0.429, 0, 0.19, 0.079)
  band(jug, slate, 0.213, 0.298, 0, 0.299)
  cyl(jug, cream, 0, 0.496, 0, 0.236, 0.056)
  lathe(
    jug,
    '#e7dfc9',
    0,
    0,
    0,
    [
      [0.066, 0.509],
      [0.309, 0.841],
      [0.29, 0.856],
      [0.042, 0.529],
    ],
    24,
  )
  lathe(jug, cream, 0, 0, 0, [
    [0.224, 0.799],
    [0.309, 0.936],
    [0.292, 0.932],
    [0.184, 0.749],
  ])
  cyl(jug, '#74402c', 0, 0.837, 0, 0.241, 0.029)
  for (let j = 0; j < 12; j++) {
    const a = (j * tau) / 12
    rod(
      jug,
      stone,
      0.089 * Math.cos(a),
      0.542,
      0.089 * Math.sin(a),
      0.297 * Math.cos(a),
      0.817,
      0.297 * Math.sin(a),
      0.012,
    )
  }
  const kettle = group(set, 0.737, 0, -0.138)
  lathe(kettle, slate, 0, 0, 0, [
    [0.241, 0.012],
    [0.283, 0.092],
    [0.27, 0.303],
    [0.186, 0.491],
    [0.111, 0.526],
  ])
  cyl(kettle, bronze, 0, 0.503, 0, 0.192, 0.041)
  bud(kettle, bark, 0, 0.558, 0, 0.104)
  tube(
    kettle,
    slate,
    [
      [-0.193, 0.138, 0],
      [-0.391, 0.182, 0],
      [-0.501, 0.497, 0],
      [-0.604, 0.575, 0],
      [-0.693, 0.544, 0],
    ],
    0.032,
  )
  tube(
    kettle,
    walnut,
    [
      [0.167, 0.432, 0],
      [0.383, 0.443, 0],
      [0.439, 0.179, 0],
      [0.238, 0.116, 0],
    ],
    0.037,
  )
  for (let i = 0; i < 2; i++) {
    const z = -0.497 + i * 0.438
    cyl(set, i === 0 ? '#36594f' : '#c89264', -1.078, 0.29, z, 0.185, 0.572)
    cyl(set, bronze, -1.078, 0.594, z, 0.195, 0.063)
    box(set, cream, -1.078, 0.286, z + 0.179, 0.203, 0.169, 0.022)
  }
  teacup(set, -0.949, 0, 0.479)
  teacup(set, 0.877, 0, 0.434, '#8da6ba')
}
function records(g, w, d) {
  box(g, slate, 0, 1.036, 0, w - 0.066, 2.072, d - 0.138)
  for (let row = 0; row < 4; row++) {
    const y = 0.268 + 0.509 * row
    for (const side of pairs) {
      box(g, '#ada79e', side * 0.378, y, d / 2 - 0.064, 0.72, 0.461, 0.067)
      box(g, bark, side * 0.378, y - 0.073, d / 2 - 0.021, 0.217, 0.048, 0.042)
      box(g, stone, -w / 2 + 0.038, y, side * 0.606, 0.063, 0.466, 1.161)
      box(g, dark, -w / 2 + 0.013, y - 0.096, side * 0.606, 0.043, 0.058, 0.366)
    }
    const label = card(['入学', '一年级', '二年级', '三年级'][row], cream, slate)
    for (const s of pairs) {
      form(
        g,
        'plane',
        label,
        s * 0.378,
        y + 0.083,
        d / 2 - 0.019,
        0.403,
        0.126,
        1,
        0,
        0,
        row === 3 && s > 0 ? 0.117 : 0,
      )
      form(g, 'plane', label, -w / 2 - 0.005, y + 0.067, s * 0.606, 0.452, 0.135, 1, 0, -half)
    }
  }
  box(g, walnut, 0, 2.113, 0, w, 0.083, d)
  stack(g, -0.356, 2.159, 0.404, 4)
  foliage(g, 0.32, 2.159, -0.667, 0.734)
  for (let i = 0; i < 4; i++) {
    box(g, paper[i], -0.412, 2.481, -0.384 - i * 0.168, 0.442, 0.644, 0.143)
    box(g, cream, -0.639, 2.496, -0.384 - i * 0.168, 0.021, 0.202, 0.112)
  }
}

// The workshop sign and the roll of pink paper are separate pieces in DirectWork.
function toolSign(g, x, y, z) {
  const sign = group(g, x, y, z)
  box(sign, ebony, 0, 0, 0, 1.078, 0.689, 0.088)
  const paint = painted(432, 280, '#f9d670', (c, w, h) => {
    c.strokeStyle = '#363240'
    c.lineWidth = 27
    for (let i = -300; i < w; i += 82) {
      c.beginPath()
      c.moveTo(i, h)
      c.lineTo(i + h, 0)
      c.stroke()
    }
    c.fillStyle = '#f3cc5d'
    c.fillRect(59, 52, 314, 176)
    c.lineWidth = 10
    c.strokeRect(59, 52, 314, 176)
    c.translate(w / 2, h / 2)
    c.rotate(-0.87)
    c.fillStyle = '#9f663e'
    c.fillRect(-9, -31, 18, 122)
    c.strokeRect(-9, -31, 18, 122)
    c.fillStyle = '#eee1c0'
    c.fillRect(-63, -53, 126, 43)
    c.strokeRect(-63, -53, 126, 43)
  })
  form(sign, 'plane', paint, 0, 0, 0.051, 1.044, 0.656)
  for (const i of pairs) for (const j of pairs) cyl(sign, steel, 0.463 * i, 0.277 * j, 0.06, 0.024, 0.035, half)
}
function clubTable(g, lights) {
  for (const i of pairs) {
    desk(g, i * 1.398, 0, 2.771, 1.456)
    for (const j of pairs) chair(g, i * 1.425, j * 0.986, i * j < 0 ? sage : '#54938f', j > 0 ? PI : 0)
    paperwork(g, i * 1.398, 0.88, -0.351, '活动分工', PI + i * 0.073)
    paperwork(g, i * 1.398, 0.88, 0.338, i > 0 ? '道具清单' : '舞台草图', i * 0.128)
    for (let j = 0; j < 2; j++)
      box(g, j ? '#dfa449' : '#adcb5c', 1.703 * i, 0.941, 0.278 + 0.124 * j, 0.139, 0.018, 0.082)
  }
  stack(g, -2.268, 0.88, -0.322, 3)
  const mat = painted(640, 384, '#39756e', (c, w, h) => {
    c.strokeStyle = '#9ac6ab'
    for (let i = 0; i <= w; i += 32) {
      c.lineWidth = i % 160 ? 1.5 : 3
      c.beginPath()
      c.moveTo(i, 0)
      c.lineTo(i, h)
      c.moveTo(0, i)
      c.lineTo(w, i)
      c.stroke()
    }
    c.strokeStyle = '#cee4bf'
    c.lineWidth = 4
    c.strokeRect(14, 14, w - 28, h - 28)
    c.beginPath()
    c.moveTo(w, 0)
    c.lineTo(0, h)
    c.stroke()
  })
  box(g, '#2f5955', 0, 0.898, 0, 1.894, 0.036, 1.219)
  surface(g, mat, 0, 0.922, 0, 1.881, 1.205)
  const flag = group(g, -0.318, 0.935, 0.058, -0.214)
  rod(flag, honey, -0.302, 0, -0.481, -0.302, 0, 0.463, 0.023)
  const shape = new T.Shape()
  shape.moveTo(-0.295, 0.403)
  shape.lineTo(0.548, 0.093)
  shape.lineTo(-0.295, -0.227)
  shape.closePath()
  form(flag, new T.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: false }), '#dd6651', 0, 0, 0, 1, 1, 1, -half)
  for (let k = 0; k < 3; k++) box(flag, cream, -0.184 + 0.122 * k, 0.022, -0.093, 0.071, 0.009, 0.069 + k * 0.066)
  for (let j = 0; j < 4; j++) {
    const pen = group(g, 0.447 + j * 0.095, 0.961, 0.168, 0.202)
    cyl(pen, [blue, orange, sage, '#e6ba54'][j], 0, 0, 0, 0.034, 0.503, half)
    form(pen, 'cone', honey, 0, 0, -0.301, 0.065, 0.112, 0.065, -half)
  }
  box(g, '#9acada', 0.51, 0.944, -0.436, 0.77, 0.028, 0.132)
  for (let i = 0; i < 14; i++) box(g, slate, 0.165 + 0.051 * i, 0.964, -0.476, 0.009, 0.012, i % 5 ? 0.047 : 0.088)
  deskLamp(g, -1.837, -0.287, 0.88, lights)
  mug(g, -2.299, 0.88, 0.324)
  const foam = []
  for (let j = 0; j <= 16; j++) {
    const a = 0.596 * j,
      r = 0.008 + 0.0046 * j
    foam.push([-2.299 + r * Math.cos(a), 1.161, 0.324 + r * Math.sin(a)])
  }
  tube(g, '#f8dbb4', foam, 0.008)
  const cup = group(g, 2.239, 0.881, -0.368)
  form(cup, 'pot', '#62c6b9', 0, 0.197, 0, 0.338, 0.393, 0.338)
  form(cup, 'pot', '#805241', 0, 0.197, 0, 0.346, 0.203, 0.346)
  cyl(cup, cream, 0, 0.404, 0, 0.182, 0.052)
  bud(cup, '#ebc58e', 0, 0.441, 0, 0.317, 0.264, 0.317)
  rod(cup, '#fbebb3', 0, 0.519, 0, 0.081, 0.714, 0.053, 0.021)
  box(g, '#695a83', 2.193, 1.025, 0.411, 0.839, 0.291, 0.044)
  form(g, 'plane', card('卜 灵', '#675584', cream), 2.193, 1.025, 0.439, 0.816, 0.27)
  for (const i of pairs) box(g, walnut, 2.193 + i * 0.302, 0.908, 0.411, 0.128, 0.056, 0.268)
}
function clubWall(g, spec, lights) {
  const z = spec.bounds.back - 0.532
  const flag = new T.Shape()
  flag.moveTo(-0.301, 0)
  flag.lineTo(0, -0.45)
  flag.lineTo(0.301, 0)
  flag.closePath()
  const pennant = new T.ExtrudeGeometry(flag, { depth: 0.022, bevelEnabled: false })
  for (const side of pairs) {
    const strand = group(g, side * 3.791, 0, z + 0.174)
    const height = x => 3.89 + 0.028 * x * x
    const colors = ['#e87e58', '#73b7b3', '#f6c253', '#c2a4cc', '#f3c2ad']
    for (let j = -4; j <= 4; j++) {
      const x = j * 0.824,
        y = height(x)
      rod(strand, walnut, x - 0.412, height(x - 0.412), 0, x + 0.412, height(x + 0.412), 0, 0.018)
      form(strand, pennant, colors[(j + 5 + side) % 5], x, y, 0, 1, 1, 1, 0, 0, Math.atan(0.056 * x))
      bud(strand, '!#ffeab1', x + 0.41, height(x + 0.41) - 0.059, 0.013, 0.119)
      if (j % 3 === 0) lampGlow(strand, lights, x + 0.41, height(x + 0.41) - 0.059, 0.035, 0.394, 0.013)
    }
  }
  for (let j = 0; j < 3; j++) picture(g, -6.867 + j * 1.339, 2.337, z, 1.135, 1.581, j)
  box(g, walnut, -5.494, 1.441, z - 0.043, 4.146, 0.108, 0.421)
  for (const s of pairs) {
    foliage(g, -5.432 + 1.472 * s, 1.498, z - 0.02, 0.634)
    stack(g, -5.432 + 0.492 * s, 1.498, z - 0.035, s < 0 ? 3 : 2)
  }
  const board = group(g, 5.337, 2.213, z - 0.012)
  box(board, honey, 0, 0, 0, 4.258, 2.131, 0.105)
  box(board, '#437474', 0, 0, 0.065, 4.091, 1.982, 0.05)
  for (let j = 0; j < 7; j++) {
    const x = 0.498 * (j - 3)
    cyl(board, bronze, x, 0.753, 0.129, 0.037, 0.126, half)
    const roll = group(board, x, -0.034, 0.202, 0)
    roll.rotation.z = 0.043 * Math.sin(j)
    cyl(roll, j === 4 ? '#ef93b9' : paper[j % 6], 0, 0, 0, 0.161, 1.361)
    cyl(roll, cream, 0, 0.686, 0, 0.147, 0.028)
    cyl(roll, bark, 0, 0.707, 0, 0.121, 0.018)
    cyl(roll, bronze, 0, 0.059, 0, 0.169, 0.091)
    rod(roll, honey, 0, 0.669, -0.123, 0, 0.796, -0.064, 0.027)
  }
}
// Reuse the same rolling stock on the layout and under the station vitrine.
function railcar(g, x, y, z, scale, yaw = 0) {
  const car = group(g, x, y, z, yaw)
  car.scale.setScalar(scale)
  box(car, bark, 0, 0.077, 0, 0.62, 0.116, 1.946)
  soft(car, '#f6e8ce', 0, 0.397, 0, 0.763, 0.561, 2.088)
  soft(car, '#35696d', 0, 0.677, 0, 0.829, 0.149, 2.156)
  for (const s of pairs) {
    for (let j = -2; j <= 2; j++) box(car, slate, s * 0.382, 0.484, j * 0.384, 0.021, 0.215, 0.292)
    box(car, orange, s * 0.385, 0.248, 0, 0.028, 0.129, 2.022)
    box(car, orange, 0, 0.252, s * 1.043, 0.721, 0.127, 0.029)
    box(car, slate, 0, 0.473, s * 1.049, 0.627, 0.241, 0.026)
    box(car, cream, 0, 0.473, s * 1.068, 0.042, 0.249, 0.016)
    for (const end of pairs) {
      cyl(car, ebony, s * 0.284, 0.061, 0.689 * end, 0.115, 0.094, 0, 0, half)
      cyl(car, bronze, s * 0.347, 0.061, 0.689 * end, 0.067, 0.039, 0, 0, half)
      cyl(car, '!#ffdd8e', s * 0.234, 0.249, end * 1.067, 0.058, 0.035, half)
    }
  }
  for (const s of pairs) box(car, steel, 0, 0.767, 0.447 * s, 0.267, 0.055, 0.314)
}
function townModel(g, w, d) {
  soft(g, dark, 0, 0.163, 0, w - 0.108, 0.326, d - 0.109)
  soft(g, walnut, 0, 0.651, 0, w - 0.239, 0.947, d - 0.253)
  soft(g, bronze, 0, 0.928, 0, w - 0.132, 0.114, d - 0.1)
  soft(g, cream, 0, 1.072, 0, w, 0.191, d)
  for (let j = -5; j <= 5; j++) box(g, honey, 0.397 * j, 0.608, 1.267, 0.042, 0.531, 0.049)
  box(g, bronze, 0, 0.614, 1.286, 1.739, 0.463, 0.079)
  form(g, 'plane', card('学院 · 小镇 · 终点站', dark, cream), 0, 0.614, 1.333, 1.654, 0.399)
  const map = group(g, 0, 1.179, 0)
  const river = x => 0.129 - 0.157 * Math.sin(2.133 * x)
  const bank = painted(896, 488, '#aec08f', (c, W, H) => {
    c.translate(W / 2, H / 2)
    c.scale(200, 200)
    c.fillStyle = '#e5c79f'
    c.fillRect(-2.24, 0.697, 4.48, 0.536)
    c.fillStyle = '#d4d7a4'
    c.fillRect(-2.24, -0.433, 4.48, 0.196)
    c.strokeStyle = '#f2daaf'
    c.lineWidth = 0.117
    c.beginPath()
    c.arc(0, -0.653, 0.427, 0, tau)
    c.stroke()
    for (const [color, weight] of [
      ['#89755b', 0.333],
      ['#f1d5aa', 0.301],
      ['#5597a8', 0.229],
      ['#75bfc6', 0.191],
    ]) {
      c.strokeStyle = color
      c.lineWidth = weight
      c.beginPath()
      for (let i = 0; i <= 90; i++) {
        const x = (i - 45) * 0.05
        c.lineTo(x, river(x))
      }
      c.stroke()
    }
    c.fillStyle = '#caebe1'
    for (let i = -20; i <= 20; i++) {
      const x = i * 0.11
      c.fillRect(x, river(x) + 0.06 * Math.sin(i * 30), 0.086, 0.009)
    }
  })
  surface(map, bank, 0, 0, 0, 4.48, 2.44)
  function building(x, z, width, h, roof) {
    const p = group(map, x, 0, z)
    box(p, cream, 0, h / 2, 0, width, h, 0.309)
    for (const s of pairs) {
      box(p, roof, s * width * 0.25, h + 0.059, 0, width * 0.658, 0.049, 0.394, 0, 0, -s * 0.541)
      box(p, slate, s * width * 0.234, h * 0.601, 0.158, width * 0.179, 0.103, 0.026)
    }
    box(p, walnut, 0, h * 0.194, 0.161, width * 0.191, h * 0.413, 0.027)
  }
  for (const s of pairs) {
    for (let j = 0; j < 3; j++)
      building(
        s * (0.973 + j * 0.467),
        -0.779 + 0.098 * Math.sin(j * 3 + s),
        0.358,
        0.254 + 0.062 * (j % 2),
        j === 2 ? walnut : orange,
      )
    box(map, stone, s * 0.404, 0.196, -0.695, 0.456, 0.389, 0.319)
    box(map, slate, s * 0.404, 0.407, -0.692, 0.477, 0.059, 0.373)
    for (let j = 0; j < 3; j++) box(map, blue, s * (0.251 + 0.149 * j), 0.193, -0.525, 0.094, 0.19, 0.02)
    for (let j = 0; j < 4; j++) {
      const x = s * (0.584 + j * 0.43),
        z = river(x) - 0.256
      cyl(map, bark, x, 0.087, z, 0.028, 0.172)
      bud(map, j % 2 ? '#668e61' : '#e39ca1', x, 0.224, z, 0.22, 0.253, 0.234)
    }
  }
  box(map, '#fff3ce', 0, 0.333, -0.656, 0.338, 0.669, 0.361)
  form(map, new T.ConeGeometry(0.311, 0.312, 4, 1, false, PI / 4), slate, 0, 0.817, -0.656)
  cyl(map, bronze, 0, 0.501, -0.468, 0.131, 0.053, half)
  cyl(map, cream, 0, 0.501, -0.432, 0.099, 0.021, half)
  rod(map, dark, 0, 0.502, -0.412, -0.013, 0.577, -0.412, 0.009)
  rod(map, dark, 0, 0.502, -0.412, 0.062, 0.484, -0.412, 0.009)
  box(map, bark, 0, 0.121, -0.457, 0.15, 0.243, 0.025)
  for (const x of [-1.135, 0.258]) {
    const crossing = group(map, x, 0, river(x))
    for (let i = -2; i <= 2; i++) {
      const h = 0.102 - 0.017 * i * i
      box(crossing, stone, 0, h, i * 0.102, 0.29, 0.055, 0.113, 0.298 * i)
      for (const s of pairs) cyl(crossing, walnut, s * 0.129, h + 0.053, i * 0.102, 0.011, 0.113)
    }
    for (const s of pairs)
      tube(
        crossing,
        bronze,
        [-2, 0, 2].map(j => [s * 0.129, 0.206 - 0.017 * j * j, j * 0.103]),
        0.016,
      )
  }
  for (const s of pairs) box(map, slate, 0, 0.018, 0.934 + s * 0.096, 4.339, 0.036, 0.031)
  for (let k = -2; k <= 0; k++) railcar(map, 0.141 + 0.669 * k, 0.052, 0.934, 0.287, half)
  for (let j = 0; j < 4; j++) {
    const x = 0.731 + j * 0.43
    for (const s of pairs) cyl(map, walnut, x, 0.199, 0.913 + s * 0.211, 0.023, 0.398)
    rod(map, bronze, x, 0.391, 0.701, x, 0.391, 1.122, 0.022)
  }
  for (const s of pairs) box(map, '#467c7c', 1.385, 0.442, 0.91 + s * 0.126, 1.507, 0.054, 0.287, s * 0.371)
  railcar(map, 1.234, 0.052, 0.931, 0.29, half)
  building(-1.969, 0.457, 0.301, 0.249, orange)
  for (const x of [-1.541, -0.658, -0.281, 0.856, 1.341, 1.923]) {
    const z = river(x) + 0.279
    cyl(map, walnut, x, 0.091, z, 0.021, 0.172)
    bud(map, '#ebadb0', x, 0.217, z, 0.232, 0.248, 0.225)
  }
}
function displays(g, id, w, d, lights) {
  const history = id === 'history'
  box(g, dark, 0, 0.526, 0, w - 0.052, 1.052, d - 0.048)
  box(g, bronze, 0, 1.083, 0, w, 0.081, d)
  box(g, '#33565b', 0, 1.129, 0, w - 0.089, 0.031, d - 0.091)
  box(g, glass('#9bcfdd', 0.118), 0, 1.748, 0, w - 0.039, 1.193, d - 0.054)
  for (const i of pairs)
    for (const j of pairs) box(g, bronze, i * (w / 2 - 0.039), 1.732, j * (d / 2 - 0.041), 0.061, 1.259, 0.063)
  for (const s of pairs) {
    box(g, bronze, 0, 2.364, s * (d / 2 - 0.047), w, 0.073, 0.094)
    box(g, bronze, s * (w / 2 - 0.05), 2.364, 0, 0.099, 0.073, d - 0.188)
    box(g, '!#ffe7b6', 0, 2.317, s * (d / 2 - 0.079), w - 0.195, 0.033, 0.055)
    lampGlow(g, lights, 0, 2.299, s * (d / 2 - 0.114), 0.471, 1.148)
  }
  box(g, walnut, 0, 0.561, d / 2 - 0.014, w - 0.177, 0.792, 0.047)
  box(g, bronze, 0, 0.62, d / 2 + 0.019, 1.522, 0.422, 0.048)
  form(g, 'plane', card(history ? '创校纪念章' : '终点站旧藏', bark, cream), 0, 0.621, d / 2 + 0.051, 1.449, 0.367)
  if (history) {
    const badge = group(g, 0, 1.699, -0.294)
    badge.rotation.x = -0.462
    cyl(badge, bronze, 0, 0, 0, 0.607, 0.153, half)
    cyl(badge, '#334760', 0, 0, 0.087, 0.549, 0.053, half)
    band(badge, '#ffe097', 0, 0, 0.129, 1.07)
    for (const s of pairs) {
      box(badge, cream, s * 0.137, -0.126, 0.149, 0.272, 0.166, 0.043, 0, 0, 0.154 * s)
      for (let j = 0; j < 4; j++) {
        const a = j * 0.381 - 0.796
        bud(badge, bronze, s * 0.372 * Math.cos(a), 0.411 * Math.sin(a), 0.151, 0.068, 0.154, 0.049, 0, 0, -s * 0.661)
      }
    }
    for (let j = 0; j < 4; j++) box(badge, '#ffdb79', 0, 0.158, 0.15, 0.041, 0.322, 0.046, 0, 0, (j * PI) / 4)
    stack(g, -0.388, 1.147, 0.893, 3)
    paperwork(g, 0.361, 1.147, 0.887, '校史摘录', -0.157)
  } else {
    for (let k = 0; k < 10; k++) box(g, walnut, 0, 1.167, -1.259 + k * 0.187, 0.792, 0.044, 0.082)
    for (const s of pairs) box(g, steel, s * 0.223, 1.207, -0.414, 0.052, 0.043, 1.901)
    railcar(g, 0, 1.271, -0.406, 0.862)
    const ticket = painted(482, 234, '#f4d7a4', (c, W) => {
      type(c, '单程车票', W / 2, 47, 39, dark, 241)
      type(c, '小镇    →    终点站', 195, 122, 43, bark, 326)
      type(c, 'No. 0173     ·    11 /   ‒ ', 161, 186, 29, '#b88f70', 261)
      c.strokeStyle = '#365387'
      c.lineWidth = 7
      c.translate(382, 144)
      c.rotate(-0.231)
      c.beginPath()
      c.arc(0, 0, 76, 0, tau)
      c.stroke()
      type(c, '终点站', 0, 2, 37, '#365387', 133)
      c.fillStyle = '#365387'
      for (const s of pairs) c.fillRect(-46, s * 32, 92, 5)
    })
    const stand = group(g, 0, 1.302, 0.981, 0.084)
    stand.rotation.x = -1.197
    box(stand, bark, 0, 0, 0, 1.314, 0.696, 0.081)
    form(stand, 'plane', ticket, 0, 0, 0.046, 1.245, 0.623)
  }
}
function fixture(g, key, id, w, d, r, lights) {
  switch (id) {
    case 'sofa':
      livingSofa(g, w, d)
      break
    case 'table':
      if (key === 'club') clubTable(g, lights)
      else lowTable(g, w, d)
      break
    case 'shelf':
      shelf(g, 0, -0.083, w, 3.326, 4, r, honey)
      for (const i of pairs) {
        box(g, walnut, i * 0.823, 0.491, 0.312, 1.596, 0.646, 0.097)
        box(g, honey, i * 0.824, 0.491, 0.369, 1.476, 0.551, 0.038)
        box(g, bronze, i * 0.212, 0.467, 0.407, 0.046, 0.258, 0.062)
        picture(g, i * 0.963, 3.714, 0, 0.866, 0.762, i + 1).rotation.y = -0.134 * i
      }
      foliage(g, 0, 3.343, 0, 0.526)
      picture(g, 0.35, 2.181, 0.277, 0.728, 0.622, 2)
      for (const i of pairs) bud(g, '#f7a5a1', 0.573 + i * 0.024, 1.994, 0.347, 0.069, 0.139, 0.026, 0, 0, -0.407 * i)
      break
    case 'desk':
      desk(g, 0, -0.23, w, d - 0.56, 0.96, key === 'council' ? dark : honey)
      screen(g, key === 'home' ? -0.19 : -0.31, 0.96, -0.558, key === 'home')
      paperwork(g, 0.764, 0.96, 0.053, key === 'home' ? '文科作业' : '放学后场地借用', -0.164)
      deskLamp(g, -w / 2 + (key === 'home' ? 0.29 : 0.388), key === 'home' ? -0.118 : -0.375, 0.96, lights)
      if (key === 'home') stack(g, 1.05, 0.96, -0.493, 3)
      if (key === 'council') {
        box(g, '#826755', 0, 1.397, -0.774, w - 0.144, 0.966, 0.073)
        for (const side of pairs) box(g, '#aa8968', side * (w / 2 - 0.097), 1.343, -0.447, 0.06, 0.763, 0.647)
        for (let j = 0; j < 3; j++) {
          box(g, paper[j], 1.83 + j * 0.151, 1.289, -0.436, 0.131, 0.651, 0.394)
          box(g, cream, 1.83 + j * 0.151, 1.281, -0.231, 0.071, 0.258, 0.019)
        }
        box(g, dark, w / 2 - 0.42, 0.46, 0.13, 0.84, 0.92, 1.29)
        cyl(g, slate, 0, 0.33, 0.48, 0.061, 0.65)
        soft(g, '#f6c139', 0, 0.62, 0.47, 0.93, 0.16, 0.61)
        soft(g, '#f6c139', 0, 1.064, 0.699, 0.983, 0.997, 0.191, 0.21)
        for (const s of pairs) soft(g, '#f8b927', s * 0.456, 0.85, 0.511, 0.164, 0.408, 0.561, -0.081)
        stack(g, 1.349, 0.96, -0.372, 4)
        foliage(g, -1.326, 0.96, -0.33, 0.487)
        for (let j = 0; j < 3; j++) {
          box(g, walnut, w / 2 - 0.42, 0.158 + j * 0.29, 0.794, 0.749, 0.247, 0.052)
          box(g, bronze, w / 2 - 0.42, 0.183 + j * 0.29, 0.84, 0.249, 0.039, 0.073)
        }
        for (let j = 0; j < 5; j++) box(group(g, 0, 0, 0.43, (j * tau) / 5), slate, 0, 0.09, 0.18, 0.063, 0.083, 0.39)
      } else chair(g, 0, 0.55, blue, PI)
      break
    case 'counter':
      if (key === 'shop') checkout(g, w, d)
      else cafeCounter(g, w, d)
      break
    case 'hotpot':
      hotpot(g)
      break
    case 'booth':
      booth(g, w)
      break
    case 'piano':
      grandPiano(g)
      break
    case 'stand':
      conductor(g, w, d)
      break
    case 'drums':
      timpani(g)
      break
    case 'case':
      touringCase(g, w, d)
      break
    case 'board':
      board(g, 0, 2.19, -d / 2 + 0.11, w, 2.29, key === 'club')
      if (key === 'class') {
        desk(g, 0, 0.25, 2.947, 0.91, 1.19, walnut)
        box(g, honey, 0, 0.621, 0.629, 2.551, 1.074, 0.112)
        stack(g, -0.763, 1.19, 0.243, 2)
        note(g, 0.276, 1.19, 0.169)
        for (const s of pairs) box(g, walnut, s * 1.77, 0.54, -0.602, 0.111, 1.079, 0.142)
      } else
        for (const i of pairs) {
          box(g, walnut, i * 2.43, 0.616, -0.26, 0.14, 1.142, 0.14)
          box(g, dark, i * 2.43, 0.061, 0, 0.184, 0.122, d - 0.026)
          rod(g, bronze, i * 2.43, 0.491, -0.213, i * 2.43, 0.109, 0.286, 0.034)
        }
      break
    case 'left-desks':
    case 'right-desks':
      schoolDesks(g, w, d, id === 'right-desks', r)
      break
    case 'plants':
      desk(g, 0, 0, w, d, 0.71)
      for (let i = -1; i <= 1; i++) {
        const x = i * 0.611
        form(g, 'pot', '#b8734a', x, 0.907, -0.092, 0.447, 0.391, 0.447)
        cyl(g, bark, x, 1.107, -0.092, 0.198, 0.027)
        rod(g, '#5a834d', x, 1.109, -0.092, x - 0.126, 1.699 + i * 0.142, -0.097, 0.019)
        for (let j = 0; j < 4; j++) {
          const s = j % 2 ? 1 : -1
          bud(
            g,
            j % 2 ? sage : '#649953',
            x - 0.031 * j + 0.109 * s,
            1.227 + 0.121 * j + i * 0.031,
            -0.102,
            0.298,
            0.119,
            0.076,
            0,
            0,
            0.472 * s,
          )
        }
        form(g, 'plane', card(['周一', '周三', '周五'][i + 1]), x, 1.168, 0.171, 0.303, 0.147)
        cyl(g, bronze, x, 1.061, 0.154, 0.014, 0.207)
      }
      break
    case 'chess':
      councilTable(g, w, d)
      break
    case 'coffee':
      pourOver(g, w, d)
      break
    case 'files':
      records(g, w, d)
      break
    case 'boxes':
      for (const i of pairs) for (const s of pairs) box(g, slate, i * 1.34, 1.19, -0.58 + s * 0.61, 0.066, 2.37, 0.066)
      for (let j = 0; j < 2; j++) {
        box(g, slate, 0, 0.15 + 1.13 * j, -0.58, 2.87, 0.102, 1.32)
        for (const i of pairs) carton(g, i * 0.64, 0.21 + 1.13 * j, -0.59, 0.89)
      }
      carton(g, 0.64, 0, 0.77, 0.98)
      carton(g, -0.591, 0, 0.731, 0.846, true)
      form(g, 'plane', card('轻 放', '#fff3dd', '#a54c39'), 0.64, 0.472, 1.293, 0.487, 0.207)
      tube(
        g,
        '#ea7180',
        [
          [0.641, 0.994, 0.59],
          [0.419, 1.016, 0.778],
          [0.45, 1.004, 1.198],
          [0.413, 0.901, 1.286],
          [0.341, 0.682, 1.303],
        ],
        0.041,
      )
      for (let j = -2; j <= 2; j++) {
        const n = 1.624 + 0.099 * Math.cos(j * 3)
        const roll = group(g, -0.573 + 0.099 * j, 0.914, 0.721 + (j % 2) * 0.127)
        roll.rotation.z = -0.131 * j
        cyl(roll, j === 2 ? '#f6b4ca' : paper[j + 2], 0, 0, 0, 0.081, n - 0.414)
        cyl(roll, bark, 0, (n - 0.407) / 2, 0, 0.058, 0.013)
        cyl(roll, bronze, 0, 0.181, 0, 0.087, 0.084)
      }
      box(g, slate, 0, 2.416, -0.58, 2.918, 0.101, 1.351)
      stack(g, -0.982, 2.467, -0.59, 4)
      toolSign(g, 0, 2.809, -0.393)
      foliage(g, 0.802, 2.469, -0.629, 0.75)
      break
    case 'bread':
    case 'drinks':
      marketDisplay(g, id === 'drinks', w, d)
      break
    case 'model':
      townModel(g, w, d)
      break
    case 'photos': {
      box(g, dark, 0, 1.772, -0.092, w, 3.544, d - 0.212)
      box(g, '#52706b', 0, 1.936, 0.103, w - 0.161, 2.979, 0.042)
      box(g, bronze, 0, 3.477, -0.01, w - 0.049, 0.093, d - 0.037)
      form(g, 'plane', card('运河沿岸 · 老街留影', dark, cream), 0, 3.035, 0.147, 2.48, 0.417)
      for (const [j, label] of ['学院旧门', '沿河街', '樱花苑旧址', '码头', '终点站'].entries()) {
        const x = (j - 2) * 1.12
        picture(g, x, 1.962, 0.164, 1.012, 1.163, j, true)
        form(g, 'plane', card(label), x, 1.094, 0.146, 0.874, 0.259)
      }
      break
    }
    case 'history':
    case 'rail':
      displays(g, id, w, d, lights)
      break
    default:
      throw new Error('Unknown furnishing ' + id)
  }
}

function accents(g, key, r, spec, lighting) {
  // Floor-standing decor either sits on a fixture or in the strip beyond the walk bounds.
  switch (key) {
    case 'home': {
      const z = spec.bounds.back - 0.559
      const side = group(g, -4.401, 0, z - 0.106)
      box(side, walnut, 0, 0.958, 0, 3.42, 1.91, 0.486)
      box(side, honey, 0, 1.931, 0, 3.582, 0.104, 0.504)
      for (const s of pairs) {
        box(side, '#875334', s * 0.788, 1.487, 0.238, 1.431, 0.491, 0.045)
        for (let j = -6; j <= 6; j++) box(side, '#d39b61', s * 0.788 + j * 0.098, 1.493, 0.269, 0.043, 0.377, 0.023)
      }
      stack(side, -1.09, 1.992, 0, 3)
      for (let j = 0; j < 3; j++) foliage(side, 0.619 + j * 0.362, 1.993, 0, 0.358)
      standingLamp(side, -0.257, 0, 0.732, 1.991)
      lampGlow(side, lighting, -0.257, 2.596, 0.19, 0.998, 1.995)
      box(side, honey, 0, 3.339, 0, 3.164, 0.106, 0.46)
      for (const s of pairs) {
        picture(side, s * 1.071, 3.763, 0, 0.679, 0.716, s + 1)
        rod(side, walnut, s * 1.319, 2.991, -0.254, s * 1.319, 3.311, 0.221, 0.036)
      }
      for (let i = -2; i <= 2; i++)
        box(side, paper[i + 2], i * 0.179, 3.658, 0, 0.142, 0.54 + 0.072 * Math.sin(i), 0.338, 0, 0, 0.052 * i)
      box(g, walnut, -1.533, 3.463, z, 1.893, 0.179, 0.163)
      for (let k = -1; k <= 1; k++) cyl(g, bronze, -1.535 + k * 0.576, 3.413, z + 0.111, 0.063, 0.188, half)
      soft(g, '#596871', -1.504, 2.476, z + 0.079, 0.686, 1.743, 0.194, 0, 0, -0.084)
      for (const i of pairs)
        soft(g, '#647681', -1.564 + i * 0.318, 2.579, z + 0.09, 0.226, 1.309, 0.214, 0, 0, i * 0.179)
      for (const i of pairs) picture(g, 5.498 + i * 0.924, 2.934, z, 1.577, 1.807, i < 0 ? 5 : 6)
      box(g, walnut, 5.507, 1.712, z - 0.082, 3.918, 0.136, 0.431)
      stack(g, 5.373, 1.787, z - 0.079, 2)
      foliage(g, 6.941, 1.783, z - 0.121, 0.542)
      const lamp = group(g, -7.705, 0, -2.374)
      cyl(lamp, bronze, 0, 0.076, 0, 0.238, 0.152)
      cyl(lamp, bronze, 0, 1.322, 0, 0.039, 2.617)
      rod(lamp, bronze, -0.062, 2.566, 0, 0.986, 3.013, 0.055, 0.041)
      ball(lamp, bronze, 0, 2.622, 0, 0.152)
      form(lamp, 'pot', bronze, 0.89, 2.822, 0.068, 0.552, 0.414, 0.492, PI, 0, 0.42)
      ball(lamp, '!#ffe8a2', 0.983, 2.664, 0.059, 0.283)
      lampGlow(lamp, lighting, 1.036, 2.577, 0.127, 1.123, 0.015)
      break
    }
    case 'restaurant':
      for (const s of pairs) {
        const x = s * 6.103
        const z = spec.bounds.back - 0.558
        const pantry = group(g, x, 0, z)
        box(pantry, '#603d32', 0, 2.253, -0.194, 2.912, 3.251, 0.142)
        for (const side of pairs) box(pantry, walnut, side * 1.399, 2.264, -0.068, 0.126, 3.351, 0.447)
        for (let j = 0; j < 4; j++) {
          const y = 0.702 + j * 1.062
          box(pantry, walnut, 0, y, -0.046, 2.849, 0.119, 0.48)
          box(pantry, bronze, 0, y, 0.19, 2.735, 0.05, 0.033)
          if (j === 3) continue
          for (let k = -2; k <= 2; k++) {
            const tint = paper[(j + k + 3) % 6]
            if (j === 1 && s < 0) mug(pantry, 0.488 * k, y + 0.063, 0, tint)
            else {
              cyl(pantry, tint, k * 0.474, y + 0.301, -0.019, 0.151, 0.472)
              cyl(pantry, cream, k * 0.474, y + 0.292, -0.019, 0.157, 0.166)
              cyl(pantry, bronze, k * 0.474, y + 0.587, -0.019, 0.087, 0.125)
            }
          }
        }
        // Short cantilevers leave the food and the players visible from the default camera.
        const table = spec.spots.find(p => p.id === (s < 0 ? 'hotpot' : 'booth'))
        const lamp = group(g, table.x, 0, table.z - 0.51)
        box(lamp, dark, 0, 4.492, -2.623, 0.14, 0.133, 5.717)
        cyl(lamp, bronze, 0, 4.034, 0, 0.034, 0.923)
        for (let j = 0; j < 6; j++) {
          const a = (j * tau) / 6
          const petal = group(lamp, 0, 3.61, 0, a)
          rod(petal, bronze, 0, 0, 0, 0, 0.118, 0.424, 0.026)
          cyl(petal, bronze, 0, 0.013, 0.42, 0.059, 0.193)
          ball(petal, '!#ffe4aa', 0, -0.158, 0.419, 0.34, 0.283, 0.413)
          bud(petal, '!#fff2cf', 0, -0.254, 0.418, 0.231, 0.183, 0.255)
        }
        cyl(lamp, bronze, 0, 3.632, 0, 0.191, 0.169)
        lampGlow(lamp, lighting, 0, 3.337, 0.033, 1.486, s < 0 ? 0.938 : 0.83)
      }
      break
    case 'rehearsal':
    case 'class': {
      const music = key === 'rehearsal'
      if (music) musicWall(g, spec)
      else classroom(g, spec)
      for (const x of music ? [-5.049, 5.743] : [-2.242, 2.242]) {
        const arm = group(g, x, 4.114, spec.bounds.back - 0.076)
        for (const s of pairs) rod(arm, bronze, s * 0.788, 0.036, -0.774, s * 0.788, 0, 0, 0.029)
        cyl(arm, music ? bronze : slate, 0, 0, 0, 0.106, music ? 2.462 : 3.693, 0, 0, half)
        box(arm, '!#ffe8b4', 0, -0.091, 0.045, music ? 2.383 : 3.559, 0.048, 0.113)
        for (const s of pairs) lampGlow(arm, lighting, s * 0.661, -0.151, 0.051, 0.682, 0.011)
      }
      break
    }
    case 'council':
      for (const i of pairs) {
        box(g, slate, i * 3.84, 3.959, -2.26, 5.64, 0.132, 0.32)
        box(g, '!#ffdfa6', i * 3.84, 3.879, -2.26, 5.54, 0.073, 0.25)
        lampGlow(g, lighting, i * 3.84, 3.801, -2.26, 1.31, 0.011)
        for (const s of pairs) {
          const x = i * 3.84 + s * 2.08
          cyl(g, slate, x, 4.29, -2.26, 0.025, 0.64)
          box(g, slate, x, 4.6, -3.88, 0.067, 0.083, 3.336)
        }
      }
      break
    case 'club':
      clubWall(g, spec, lighting)
      break
    case 'shop':
      shopWall(g, spec, lighting)
      break
    case 'museum':
      {
        const wall = group(g, 0, 0, spec.bounds.back - 0.601)
        wall.scale.z = 0.698
        for (const s of pairs) shelf(wall, s * 5.46, 0, 4.59, 4.86, 6, r, dark)
        shelf(wall, 0, 0, 6.14, 4.854, 6, r, dark)
        for (const s of pairs) {
          const post = group(wall, s * 3.12, 0, 0.371)
          box(post, walnut, 0, 2.418, 0, 0.189, 4.834, 0.251)
          box(post, bronze, 0, 2.393, 0.138, 0.066, 4.761, 0.06)
          for (let j = 0; j < 5; j++) box(post, honey, 0, 0.459 + j * 1.048, 0, 0.244, 0.073, 0.338)
          const plant = group(g, -7.611, 0, s < 0 ? -3.875 : 4.645)
          plant.scale.set(0.362, 1.671, 1.201)
          foliage(plant, 0, 0, 0)
        }
        box(g, walnut, 0, 3.856, -4.728, 15.482, 0.251, 1.094)
        box(g, bronze, 0, 3.864, -4.168, 15.437, 0.055, 0.047)
        for (const y of [4.216, 4.681]) box(g, y > 4.3 ? cream : bronze, 0, y, -4.298, 15.431, 0.078, 0.089)
        for (let j = -7; j <= 7; j++) {
          const x = j * 1.072
          cyl(g, bronze, x, 4.316, -4.299, 0.044, 0.761)
          bud(g, cream, x, 4.789, -4.299, 0.147)
          if (j % 2 !== 0) continue
          cyl(g, bark, x, 3.713, -4.617, 0.194, 0.073)
          cyl(g, '!#fff0bd', x, 3.664, -4.617, 0.154, 0.042)
          lampGlow(g, lighting, x, 3.613, -4.606, 0.736, 0.018)
        }
      }
      // Window seat in the reveal, kept entirely to the left of the walkable rectangle.
      soft(g, orange, -7.615, 0.382, 2.253, 0.399, 0.692, 3.671)
      soft(g, '#ba5539', -7.722, 0.931, 2.253, 0.161, 0.774, 3.534)
      for (const s of pairs) {
        soft(g, '#ed8957', -7.563, 0.777, 2.253 + s * 0.793, 0.291, 0.171, 1.503)
        soft(g, orange, -7.618, 0.813, 2.253 + s * 1.677, 0.391, 0.741, 0.292)
        soft(g, s < 0 ? '#f1ba76' : '#ffdfb8', -7.585, 1.081, 2.253 + s * 1.163, 0.193, 0.461, 0.511, 0.175 * s)
      }
      break
  }
}
export function buildInteriorDiorama(spec, { assetRegistry = null, walkThrough = false } = {}) {
  const root = new T.Group()
  root.name = spec.id
  const key = spec.id.split(':')[1]
  const light = {
    walkThrough,
    worldToRoom: new T.Matrix4(),
    skies: [],
    rays: [],
    lamps: [],
    sources: [],
    extent: new T.Vector2(spec.width / 2, spec.depth / 2),
    strength: new T.Vector2(0.87, 0),
  }
  const holder = group(root)
  function buildProcedural() {
    const model = new T.Group(),
      r = seeded(8847 + key.length)
    const walls = group(model)
    walls.name = 'Cutaway'
    // Canvas callbacks do not run during headless Blender export. They need their own RNG.
    const windows = shell(walls, spec, key, seeded(8847 + key.length), light)
    accents(walls, key, r, spec, light)
    batchPaint(walls)
    const fixtures = []
    for (const spot of spec.spots) {
      const { x, z, w, d } = spec.obstacles.find(o => o.x === spot.x && o.z === spot.z)
      const obj = group(model)
      fixture(obj, key, spot.id, w, d, r, light)
      batchPaint(obj)
      // Handles and angled backs stay inside the obstacle, centred on the interaction point.
      const { min, max } = new T.Box3().setFromObject(obj)
      obj.scale.set(Math.min(1, w / (2 * Math.max(-min.x, max.x))), 1, Math.min(1, d / (2 * Math.max(-min.z, max.z))))
      obj.position.set(x, 0, z)
      obj.name = spot.id
      fixtures.push(obj)
    }
    windowLight(model, spec, windows, fixtures, light)
    placeGlows(model, light)
    const door = group(model, spec.exitDoor.x, 0, spec.exitDoor.z)
    door.name = 'DoorAnchor'
    return model
  }
  if (assetRegistry) assetRegistry.mount(spec.slotId, holder, buildProcedural)
  else holder.add(buildProcedural())
  let arrow
  if (!walkThrough) {
    const exit = group(root, spec.exitDoor.x, 0, spec.exitDoor.z)
    box(exit, dark, 0, 0.024, 0, 2.52, 0.047, 1.12)
    box(exit, '#48a397', 0, 0.056, 0, 2.36, 0.038, 1)
    arrow = new T.MeshBasicMaterial({ color: '#fff2c4' })
    for (const i of pairs) rod(exit, arrow, 0, 0.104, 0.31, i * 0.53, 0.104, -0.17, 0.073)
  }
  const target = new T.Color()
  function update(t, dt, weather) {
    const rain = weather === 'rain',
      eve = weather === 'eve'
    const mix = 1 - Math.exp(-dt * 3.2)
    target.set(rain ? '#a5bbd1' : eve ? '#ffad82' : '#ffffff')
    for (const mat of light.skies) mat.color.lerp(target, mix)
    light.sun.opacity += ((rain || eve ? 0 : 0.87) - light.sun.opacity) * mix
    light.eve.opacity += ((eve ? 0.96 : 0) - light.eve.opacity) * mix
    light.strength.set(light.sun.opacity, light.eve.opacity)
    if (light.reversible) light.reversible.scale.x = light.eve.opacity > light.sun.opacity ? -1 : 1
    for (const mat of light.lamps) mat.opacity += ((eve ? 0.58 : rain ? 0.42 : 0.19) - mat.opacity) * mix
    for (const mat of light.rays) {
      mat.opacity += ((rain ? 0 : eve ? 0.173 : 0.104) - mat.opacity) * mix
      mat.color.lerp(target, mix)
    }
    if (arrow) arrow.color.setScalar(0.84 + 0.15 * Math.sin(3.14 * t))
    // Window masks and projected furniture shadows are authored in the room's own space.
    root.updateWorldMatrix(true, false)
    light.worldToRoom.copy(root.matrixWorld).invert()
  }
  return { id: spec.id, spec, root, update }
}
