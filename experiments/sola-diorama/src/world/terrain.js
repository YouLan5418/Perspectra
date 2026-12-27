import * as T from 'three'
import {
  group,
  form,
  box,
  soft,
  ball,
  bud,
  cyl,
  rod,
  surface,
  texture,
  seeded,
  pick,
  shadow,
  half,
  tau,
} from '../core/craft.js'
import { ZONES, RIVER, CONNECTORS, LANDMARKS, getLandmark } from './zones.js'
import { batchPaint } from './greybox-buildings.js'

export const SCHEME_META = {
  id: 'grand',
  name: '方案 A · 海滨学院大城镇',
  shortName: '大城镇',
  subtitle: '滨海学院、林荫大道与远处的灯塔群岛',
  camera: { fov: 28, pitch: 0.45, width: 18.4, zoomMin: 9, zoomMax: 36, overviewPitch: 1.035 },
  sky: { sun: '#d2edf5', eve: '#f8c1aa', rain: '#aec6d8' },
  fog: { sun: ['#def1f1', 95, 290], eve: ['#fcd1bd', 90, 275], rain: ['#c7d8e4', 82, 250] },
  buildingStyle: 'standard',
}

const lawns = { campus: '#a9cc8d', town: '#d4d5a8', station: '#c8d6ce' }
const decks = {
  campus: ZONES.campus.bounds,
  town: { ...ZONES.town.bounds, back: RIVER.front },
  station: { ...ZONES.station.bounds, front: RIVER.back, left: ZONES.campus.bounds.right },
}
const crossing = CONNECTORS.find(c => c.id === 'avenue').from.z
const { cherry } = ZONES.town.park
const stone = '#eee3cd',
  seaBlue = '#4599b6',
  brass = '#a98454'
const waterline = -0.79

function canal(root) {
  const uniforms = {
    time: { value: 0 },
    tint: { value: new T.Color('#7ecddd') },
    banks: {
      value: Object.values(decks).map(
        ({ left, right, back, front }) =>
          new T.Vector4((left + right) / 2, (back + front) / 2, (right - left) / 2, (front - back) / 2),
      ),
    },
  }
  const mat = new T.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec2 p;
    void main(){
      vec4 world=modelMatrix*vec4(position,1.);
      p=world.xz;
      gl_Position=projectionMatrix*viewMatrix*world;
    }`,
    fragmentShader: `varying vec2 p;
    uniform vec4 banks[3];
    uniform vec3 tint;
    uniform float time;
    void main(){
      float d=1000.;
      for(int i=0;i<3;i++){
        vec4 r=banks[i];
        d=min(d,length(max(abs(p-r.xy)-r.zw,vec2(0.))));
      }
      // The bay has broad pools of colour. Only the broken highlights move quickly.
      float swell = sin(p.x*.094+p.y*.22+time*.28) + sin(p.x*.18-p.y*.13-time*.17);
      float bend = sin(p.x*.52+time*.59)+.45*sin(p.x*.88-time*.91);
      float ripple = sin(p.y*2.48+bend+time*1.09);
      float edge = d+.064*ripple+.036*sin(7.4*p.y+2.6*p.x-time*1.8);
      float foam = 1.-smoothstep(.04,.32,edge);
      foam += .31*(1.-smoothstep(.022,.12,abs(edge-.62-.09*bend)));
      float shallows = exp(-d*.31);
      vec3 sea = tint * mix(vec3(.66,.86,1.),vec3(1.04,1.2,1.06),shallows);
      sea *= 1.+.037*swell+.026*ripple+.013*sin(p.y*6.+bend-time);
      sea *= 1.-.29*exp(-max(edge,0.)*2.3);
      // Stagger the wave crests, leaving broad patches of quiet water between them.
      vec2 uv=vec2(p.x*.46+time*.14,p.y*1.59+.18*bend-time*.22);
      uv.x+=fract(floor(uv.y)*.618)+.24*swell;
      vec2 cell=floor(uv);
      float h=fract(sin(dot(cell,vec2(17.13,43.59)))*1789.53);
      vec2 q=fract(uv)-.5+(fract(h*vec2(31.,57.))-.5)*vec2(.31,.49);
      float sparkle=smoothstep(-1.5,1.55,swell+.5*ripple);
      float px=fwidth(uv.y);
      float glint=1.-smoothstep(.035,.109+min(.13,px),abs(q.y));
      glint*= (1.-smoothstep(.035,.12+.22*fract(h*8.),abs(q.x)))*smoothstep(.81-.23*sparkle,1.,h);
      glint*= (1.-smoothstep(.23,.6,px))*(.33+.84*sparkle);
      glint*= .66+.34*sin(12.*h+time*2.4);
      sea=mix(sea,vec3(.98,1.,.96),clamp(glint*.88+foam*.74,0.,1.));
      gl_FragColor=vec4(mix(sea,vec3(.86,.93,.95),.75*smoothstep(3.,42.,d)),1.);
      #include <colorspace_fragment>
    }`,
  })
  const water = surface(root, mat, 0, waterline, 0, 900, 800)
  water.castShadow = false
  water.name = 'Bay'
  const target = new T.Color()
  return (t, dt, weather) => {
    uniforms.time.value = t
    target.set(weather === 'rain' ? '#719bbe' : weather === 'eve' ? '#e4a7ab' : '#7ecddd')
    uniforms.tint.value.lerp(target, 1 - Math.exp(-dt * 2.4))
  }
}

function paper(zone, r) {
  const { left, right, back, front } = decks[zone]
  const w = right - left,
    d = front - back
  return texture(Math.ceil(w * 30), Math.ceil(d * 30), (c, width, height) => {
    c.scale(width / w, height / d)
    c.translate(-left, -back)
    c.fillStyle = lawns[zone]
    c.fillRect(left, back, w, d)
    // Paint both halves in the same world coordinates. The street and zebra
    // crossing below run uninterrupted over the opening in the limestone kerb.
    if (zone !== 'station') {
      const x = decks.campus.right
      const verge = c.createLinearGradient(x - 3, 0, x + 3, 0)
      verge.addColorStop(0, lawns.campus)
      verge.addColorStop(0.5, '#9ebe80')
      verge.addColorStop(1, lawns.town)
      c.fillStyle = verge
      c.fillRect(x - 3, back, 6, decks.town.front - back)
      for (let z = back; z < decks.town.front; z++) {
        if (Math.abs(z + 0.5 - crossing) < 6) continue
        c.fillStyle = '#9a956f'
        c.fillRect(x - 0.41, z, 0.82, 1)
        c.fillStyle = z % 3 ? '#eee2c1' : '#faf1d9'
        c.fillRect(x - 0.31, z, 0.62, 0.94)
      }
    }
    c.lineCap = c.lineJoin = 'round'
    function oval(x, z, rx, rz, color) {
      c.beginPath()
      c.ellipse(x, z, rx, rz, 0, 0, tau)
      c.fillStyle = color
      c.fill()
    }
    function stroke(color, size) {
      c.strokeStyle = color
      c.lineWidth = size
      c.stroke()
    }
    function line(points, color, size) {
      c.beginPath()
      for (const [x, z] of points) c.lineTo(x, z)
      stroke(color, size)
    }
    function ring(x, z, rx, rz, color, size) {
      c.beginPath()
      c.ellipse(x, z, rx, rz, 0, 0, tau)
      stroke(color, size)
    }
    function walk(points, size = 3.2) {
      line(points, '#bbaa91', size + 0.29)
      line(points, '#f6edd6', size)
      if (size < 4.5) return
      line(points, '#deccb0', size - 0.64)
      line(points, '#f3e5c9', size - 0.86)
    }
    function zebra(x, z, yaw = 0) {
      c.save()
      c.translate(x, z)
      c.rotate(yaw)
      c.fillStyle = '#fffdf1'
      for (let i = -4; i <= 4; i++) c.fillRect(i * 0.605 - 0.174, -1.43, 0.348, 2.86)
      c.restore()
    }
    function roundabout({ x, z }) {
      oval(x, z, 7, 7, '#fff7df')
      oval(x, z, 6.58, 6.58, seaBlue)
      ring(x, z, 6.16, 6.16, '#cceced', 0.097)
      oval(x, z, 3.07, 3.07, '#f5eed9')
      ring(x, z, 3.32, 3.32, '#fff5c6', 0.126)
      ring(x, z, 2.77, 2.77, '#c19757', 0.127)
      c.save()
      c.translate(x, z)
      for (let n = 0; n < 8; n++) {
        c.rotate(tau / 8)
        if (n % 2)
          line(
            [
              [-0.62, -4.18],
              [0.18, -4.76],
              [-0.62, -5.34],
            ],
            '#fff9da',
            0.216,
          )
        c.beginPath()
        c.moveTo(0, -0.27)
        c.lineTo(-0.39, -0.83)
        c.lineTo(0, n % 2 ? -2.48 : -1.74)
        c.lineTo(0.39, -0.83)
        c.closePath()
        c.fillStyle = n % 2 ? seaBlue : '#d2ab6a'
        c.fill()
      }
      c.restore()
      oval(x, z, 0.61, 0.61, '#d2a865')
      oval(x, z, 0.42, 0.42, '#fff5ca')
    }
    function avenue(path) {
      line(path, '#efe3ca', 11.3)
      line(path, '#dfcaa5', 8.22)
      line(path, '#fffcf0', 7.79)
      line(path, seaBlue, 6.56)
      line(path, '#61acbf', 5.48)
      c.setLineDash([1.43, 1.65])
      line(path, '#d5f2ef', 0.114)
      c.setLineDash([])
    }
    function plazaTile(size) {
      c.strokeStyle = '#75635423'
      c.lineWidth = 0.037
      c.beginPath()
      for (let z = back; z <= front; z += size) {
        c.moveTo(left, z)
        c.lineTo(right, z)
      }
      for (let x = left; x <= right; x += size * 1.5) {
        c.moveTo(x, back)
        c.lineTo(x, front)
      }
      c.stroke()
    }

    if (zone === 'campus') {
      const { x, z } = getLandmark('plaza')
      for (const cx of [-108, -78, -40, -8.7])
        walk(
          [
            [cx, back + 2],
            [cx, front - 2.5],
          ],
          4.68,
        )
      for (const cz of [-23.8, -7.6, 27.9, 53.1])
        walk(
          [
            [left + 1.5, cz],
            [right - 3.2, cz],
          ],
          cz === -7.6 ? 6.3 : 3.58,
        )
      for (const site of LANDMARKS.filter(s => s.zone === zone && s.blocksWalk)) {
        const { x, z } = site.door
        const end = z < 0 ? -7.6 : z < 20 ? crossing : 49.2
        walk(
          [
            [x, z - 2],
            [x, end],
          ],
          6.24,
        )
      }
      walk([
        [-108, 49.2],
        [-77.5, 49.2],
      ])
      walk(
        [
          [-97, 27.9],
          [-97, 34.8],
        ],
        5.3,
      )
      oval(x, z, 19.4, 19.4, '#b6ae8d')
      oval(x, z, 19.18, 19.18, '#fcf0d9')
      ring(x, z, 18.6, 18.6, '#deba7f', 0.157)
      ring(x, z, 16.5, 16.5, '#e8d7b6', 2.86)
      oval(x, z, 14, 14, '#90bd78')
      ring(x, z, 13.73, 13.73, '#b6d78c', 0.39)
      c.lineCap = 'butt'
      walk(
        [
          [left, crossing],
          [x - 16.5, crossing],
        ],
        9.7,
      )
      walk(
        [
          [x + 16.5, crossing],
          [right, crossing],
        ],
        9.7,
      )
      walk(
        [
          [x, -10],
          [x, z - 16.4],
        ],
        6.7,
      )
      walk(
        [
          [x, z + 16.4],
          [x, 32.4],
        ],
        6.7,
      )
      for (let i = 0; i < 4; i++) {
        const a = half * i
        walk(
          [
            [x, z],
            [x + 16.6 * Math.cos(a), z + 16.6 * Math.sin(a)],
          ],
          4.64,
        )
      }
      c.lineCap = 'round'
      line(
        [
          [right - 4.23, crossing],
          [right, crossing],
        ],
        '#8b9fa5',
        9.47,
      )
      zebra(right - 1.94, crossing, half)
    } else if (zone === 'town') {
      const { circles, park } = ZONES.town
      const { x, z, rx, rz } = park
      for (const [cx, cz, sx, sz] of [
        [8, 0, 8.1, 8.05],
        [40, 30, 11, 8.5],
        [38, -7, 12.5, 6.5],
        [69, -6, 14.1, 7.3],
        [91, 31, 12, 10.1],
      ]) {
        oval(cx, cz, sx, sz, '#adca8f')
        ring(cx, cz, sx, sz, '#ffefd0', 0.28)
      }
      for (const cx of [0.8, 49.2, 89.2, 103])
        walk(
          [
            [cx, -16],
            [cx, 44.8],
          ],
          3.8,
        )
      for (const cz of [3.2, crossing, 38.9, 45.4])
        walk(
          [
            [left, cz],
            [105.6, cz],
          ],
          cz === crossing ? 9.7 : 4.02,
        )
      for (const [cx, cz] of [
        [40, -4],
        [71, -3],
        [92, 34],
        [40, 34],
      ])
        walk(
          [
            [cx, cz],
            [cx, cz < 0 ? 3.2 : 39.3],
          ],
          6.3,
        )
      const axis = [
        [RIVER.bridgeX, back],
        [RIVER.bridgeX, crossing],
        [23, 26],
        [28, front],
      ]
      const coast = [
        [left + 3, circles[0].z],
        [RIVER.bridgeX, circles[0].z],
        [58, -19.8],
        [83, -18.3],
        [94, -14.8],
        [103, -7],
      ]
      avenue(axis)
      avenue(coast)
      for (const p of circles) roundabout(p)
      for (const zz of [-9, 2.7, 21.7]) zebra(RIVER.bridgeX, zz)
      zebra(50, -19.5, half)
      line(
        [
          [left, crossing],
          [left + 4.23, crossing],
        ],
        '#8b9fa5',
        9.47,
      )
      zebra(left + 1.94, crossing, half)
      for (const [cx, cz, a] of [
        [26.7, 44, -0.22],
        [97, -12.7, -0.94],
        [22, -2, Math.PI],
      ]) {
        c.save()
        c.translate(cx, cz)
        c.rotate(a)
        line(
          [
            [0, -1.44],
            [0, 1.43],
          ],
          '#fff6de',
          0.32,
        )
        line(
          [
            [-0.91, 0.37],
            [0, 1.43],
            [0.91, 0.37],
          ],
          '#fff6de',
          0.35,
        )
        c.restore()
      }
      oval(x, z, rx + 3.8, rz + 3.8, '#fcf2da')
      ring(x, z, rx + 3.65, rz + 3.65, '#c6b497', 0.19)
      ring(x, z, rx + 1.9, rz + 1.9, '#ddc9a6', 0.153)
      oval(x, z, rx, rz, '#accc86')
      ring(x, z, rx - 0.5, rz - 0.5, '#91b879', 0.17)
      c.beginPath()
      c.moveTo(x - rx - 1.7, crossing)
      c.bezierCurveTo(58, 10, 54, 20.8, 63, 19.6)
      c.bezierCurveTo(70, 19.4, 68, 14.3, 75, 15.7)
      c.bezierCurveTo(83, 18.6, 83, 14.6, 89, 15)
      stroke('#d9bc98', 3.27)
      stroke('#f9edce', 2.93)
      c.beginPath()
      c.moveTo(61, 6)
      c.bezierCurveTo(58, 13, 59.5, 21, 69, 19)
      c.bezierCurveTo(77, 17, 84, 27, 88, 30)
      stroke('#ffefd6', 1.66)
      for (const [cx, cz, s] of park.cherry) {
        oval(cx, cz, 2.26 * s, 1.63 * s, '#8fa87963')
        for (let j = 0; j < 116; j++) {
          const a = tau * r(),
            rad = Math.sqrt(r()) * 3.6
          oval(cx + rad * Math.sin(a), cz + rad * Math.cos(a), 0.078, 0.046, pick(r, ['#fff5ea', '#ffc7d6', '#ed9fba']))
        }
      }
      const sand = c.createLinearGradient(101, 0, right, 0)
      sand.addColorStop(0, '#fff0c000')
      sand.addColorStop(0.3, '#ebd8b0')
      sand.addColorStop(0.78, '#fff0ca')
      sand.addColorStop(1, '#fff8dd')
      c.fillStyle = sand
      c.fillRect(101, back, right - 101, d)
      for (let j = 0; j < 1100; j++)
        oval(106 + r() * 12, back + r() * d, 0.034 + r() * 0.183, 0.041, pick(r, ['#efd6aa', '#fffae5']))
      line(
        [
          [107.9, back],
          [107.9, front],
        ],
        '#ba9a73',
        4.23,
      )
      for (let j = back; j < front; j += 0.57) {
        c.fillStyle = pick(r, ['#e9cb9c', '#e8c49b', '#f1d5a6'])
        c.fillRect(106.02, j, 3.76, 0.53)
      }
      for (const rx of [106.23, 109.58])
        line(
          [
            [rx, back],
            [rx, front],
          ],
          '#fff1cd',
          0.084,
        )
    } else {
      plazaTile(1.12)
      walk(
        [
          [left, -40.94],
          [right, -40.94],
        ],
        5.49,
      )
      walk(
        [
          [left + 1.25, -59.98],
          [right - 1.25, -59.98],
        ],
        3.44,
      )
      c.lineCap = 'butt'
      line(
        [
          [RIVER.bridgeX, front],
          [RIVER.bridgeX, -43.59],
        ],
        seaBlue,
        5.48,
      )
      for (let i = -3; i <= 3; i++) {
        c.fillStyle = '#f4e5c9'
        c.fillRect(RIVER.bridgeX + i * 0.724 - 0.19, -42.76, 0.38, 1.55)
      }
      line(
        [
          [RIVER.bridgeX - 2.74, -40.52],
          [RIVER.bridgeX + 2.74, -40.52],
        ],
        '#fff9d9',
        0.139,
      )
      const rail = getLandmark('station').obstacles[0]
      line(
        [
          [left, rail.z],
          [right, rail.z],
        ],
        '#baa88e',
        rail.d,
      )
      for (const side of [-1, 1])
        line(
          [
            [left, rail.z + side * 2.61],
            [right, rail.z + side * 2.61],
          ],
          '#efc767',
          0.31,
        )
    }
    for (const { x, z } of ZONES[zone].trees) {
      oval(x, z, 1.52, 1.31, '#92b175')
      oval(x, z, 0.95, 0.86, '#7e9f67')
    }
    // Flecks of grass and flecks of warm limestone break up flat areas in close-ups.
    for (let i = 0; i < w * d * 1.96; i++) {
      const sx = 0.032 + 0.56 * r() ** 3
      oval(
        left + r() * w,
        back + r() * d,
        sx,
        0.019 + sx * 0.41,
        pick(r, ['#fff5b728', '#4b799113', '#ffffff20', '#99732e10']),
      )
    }
  })
}

function base(zone, g, r) {
  const { left, right, back, front } = decks[zone]
  const w = right - left,
    d = front - back,
    x = (left + right) / 2,
    z = (back + front) / 2
  // The city continues beyond the playable boundary. Only the quays have vertical edges.
  const rim = group(g, x, 0, zone === 'station' ? front : back)
  const n = Math.ceil(w / 1.31)
  box(rim, '#8c8e8c', 0, -0.493, 0, w, 0.979, 0.096)
  box(rim, '#6a898b', 0, -0.724, 0, w, 0.204, 0.185)
  box(rim, '#857f79', 0, -0.165, 0, w, 0.109, 0.156)
  for (let j = 0; j < n; j++) {
    const at = ((j + 0.5) * w) / n - w / 2
    box(rim, pick(r, ['#d6c5ad', '#c9b9a1', '#d7cbb6', '#cfbdab']), at, -0.423, 0, w / n - 0.026, 0.432, 0.15)
    box(rim, pick(r, ['#fff3d8', '#f4e8cd']), at, -0.064, 0, w / n - 0.018, 0.111, 0.245)
  }
  const paving = new T.MeshLambertMaterial({ map: paper(zone, r), polygonOffset: true, polygonOffsetUnits: 1 })
  const top = surface(g, paving, x, 0, z, w, d)
  top.castShadow = false
  top.name = zone + '-paving'
}
const petalsShape = new T.Shape()
for (let i = 0; i < 5; i++) {
  const a = (i * tau) / 5,
    next = a + tau / 5
  if (i === 0) petalsShape.moveTo(0.21, 0)
  petalsShape.bezierCurveTo(
    0.64 * Math.cos(a + 0.05),
    0.64 * Math.sin(a + 0.05),
    0.64 * Math.cos(next - 0.05),
    0.64 * Math.sin(next - 0.05),
    0.21 * Math.cos(next),
    0.21 * Math.sin(next),
  )
}
const blossom = new T.ShapeGeometry(petalsShape, 5)

function tree(g, r, x, z, size, flower = false) {
  const p = group(g, x, 0, z, r() * tau)
  p.scale.setScalar(size)
  shadow(p, 0, 0, 4.15, 3.4)
  form(p, 'pot', '#895f47', 0, 0.99, 0, 0.438, 1.98, 0.438, Math.PI)
  for (let j = 0; j < 3; j++) {
    const a = j * 2.09
    rod(p, '#94694b', 0, 0.44, 0, 0.32 * Math.sin(a), 0.034, 0.32 * Math.cos(a), 0.082)
  }
  const palette = flower ? ['#e58ca6', '#f39fb5', '#ffbfcc', '#ffe2dd'] : ['#578f68', '#7dae60', '#99c66b', '#bdd773']
  for (let j = 0; j < 9; j++) {
    const a = j * 2.4,
      l = j < 6 ? 1 : 0.49
    const u = Math.cos(a) * l,
      b = Math.sin(a) * l,
      h = j < 6 ? 2.34 : 3.07
    if (j < 6) rod(p, '#976248', 0, 0.97, 0, u, h, b, 0.075)
    const height = h + r() * 0.4
    const size = 1.61 + r() * 0.46
    bud(p, palette[(j < 6 ? 0 : 2) + (j % 2)], u, height, b, size, size * 0.87, size * 0.93)
    // Break the outline with overlapping sprays, keeping the underside open.
    for (let k = 0; k < 3; k++) {
      const angle = ((k + r() * 0.59) * tau) / 3
      const t = 0.13 + r() * 0.51
      const rad = 0.395 * size * Math.sqrt(1 - t * t)
      const span = 0.74 + r() * 0.53
      bud(
        p,
        palette[j < 6 ? (k % 2) + 1 : 3],
        u + rad * Math.cos(angle),
        height + 0.39 * size * t,
        b + rad * Math.sin(angle) * 0.93,
        span,
        span * 0.68,
        span * 0.88,
      )
    }
    if (!flower) continue
    // A few five-petalled flowers face outwards on each spray. All flowers
    // on the same tree share geometry and are submitted in one draw.
    for (let k = 0; k < 17; k++) {
      const yaw = (k + r()) * 2.4
      const tilt = r() * 1.65 - 0.74
      const radius = Math.cos(tilt) * size * 0.501
      const width = 0.124 + r() * 0.177
      form(
        p,
        blossom,
        pick(r, ['#ffebe4', '#fff9e6', '#f07898']),
        u + radius * Math.sin(yaw),
        height + size * 0.437 * Math.sin(tilt),
        b + radius * 0.93 * Math.cos(yaw),
        width,
        width,
        1,
        -tilt,
        yaw,
        r() * tau,
      )
    }
  }
  return batchPaint(p)
}
function palm(g, x, z, size, yaw) {
  const trunk = group(g, x, 0, z, yaw)
  trunk.scale.setScalar(size)
  shadow(trunk, 0.4, 0, 3.6, 2.73)
  for (let j = 0; j < 8; j++) {
    const a = j / 8,
      b = (j + 1) / 8
    rod(trunk, j % 2 ? brass : '#b89560', a * a * 0.74, a * 4, 0, b * b * 0.74, b * 4, 0, 0.176 - 0.057 * a)
  }
  for (let j = 0; j < 9; j++) {
    const p = group(trunk, 0.74, 3.94, 0, (j * tau) / 9)
    p.rotation.x = (j % 3) * 0.17 - 0.17
    const color = ['#458666', '#72b888', '#97c977'][j % 3]
    // Tapered pairs of leaflets follow the droop of the stem.
    for (let k = 0; k < 5; k++) {
      const t = k / 5
      const span = 0.34 + 0.33 * Math.sin(t * Math.PI)
      bud(p, color, 0, 0.1 + 1.35 * t - 1.68 * t * t, 0.18 + t * 2.31, span, 0.16, 0.87, 1.27 * t - 0.51)
    }
    if (j % 3 === 1) bud(p, '#cd8e45', 0, -0.05, 0.25, 0.39, 0.53, 0.39)
  }
}
function fence(g, x1, x2, z) {
  for (const y of [0.39, 0.82]) box(g, seaBlue, (x1 + x2) / 2, y, z, x2 - x1, 0.07, 0.092)
  const n = Math.ceil((x2 - x1) / 2.03)
  for (let j = 0; j <= n; j++) {
    const x = x1 + ((x2 - x1) * j) / n
    box(g, stone, x, 0.46, z, 0.174, 0.91, 0.17)
    box(g, '#c9b89a', x, 0.105, z, 0.29, 0.21, 0.27)
    box(g, '#f2d695', x, 0.94, z, 0.26, 0.084, 0.25)
  }
}
function borderFlowers(g, r, x, z, angle, scale, pink = false) {
  const bed = group(g, x, 0, z, angle)
  bed.scale.set(scale, 0.9, scale)
  soft(bed, stone, 0, 0.099, 0, 2.14, 0.19, 0.78)
  for (let i = -2; i <= 2; i++) {
    const bx = i * 0.383
    const h = 0.34 + 0.13 * r()
    bud(bed, i % 2 ? '#72a563' : '#8eb557', bx, h * 0.55 + 0.12, 0, 0.62, h, 0.62)
    for (let k = 0; k < 3; k++) {
      const color = pink ? ['#eda2bd', '#fff5da', '#ceabbc'] : ['#f3ba7c', '#fff8d5', '#f4d787']
      form(bed, 'stone', color[k], bx + r() * 0.29 - 0.15, h + 0.115 + r() * 0.08, r() * 0.39 - 0.2, 0.19, 0.16, 0.18)
    }
  }
}
function viaduct(g) {
  const { bridgeX, bridgeWidth: w, back, front } = RIVER
  const p = group(g, bridgeX, 0, (back + front) / 2)
  const span = RIVER.bridgeLength
  p.name = 'CanalBridge'
  box(p, stone, 0, -0.078, 0, w, 0.172, span)
  box(p, seaBlue, 0, 0.021, 0, 5.48, 0.026, span)
  for (let j = -6; j <= 6; j++) {
    box(p, '#83c2cb', 0, 0.037, j, 5.46, 0.008, 0.029)
    if (j % 2 === 0) box(p, '#d7ece5', 0, 0.04, j, 0.11, 0.012, 0.92)
  }
  const rise = z => 0.63 * (1 - ((2 * z) / span) ** 2)
  const arch = new T.Shape()
  arch.moveTo(-span / 2, -0.133)
  arch.lineTo(span / 2, -0.133)
  arch.lineTo(span / 2, -1.43)
  arch.quadraticCurveTo(0, 0.99, -span / 2, -1.43)
  arch.closePath()
  const underside = new T.ExtrudeGeometry(arch, { depth: 0.278, bevelEnabled: false })
  for (const s of [-1, 1]) {
    const x = s * (w / 2 - 0.103)
    form(p, underside, '#c3ab94', x + 0.139, 0, 0, 1, 1, 1, 0, -half)
    box(p, '#fff5d9', s * 2.83, 0.024, 0, 0.135, 0.019, span)
    box(p, '#c1955c', s * 3.12, 0.029, 0, 0.059, 0.018, span)
    for (let i = 0; i <= 20; i++) {
      const z = -span / 2 + (i * span) / 20
      const height = 0.89 + rise(z) * 0.72
      if (i % 2 === 0) box(p, stone, x, height / 2, z, 0.14, height, 0.15)
      if (i % 2 === 1) {
        box(p, seaBlue, x, height / 2, z, 0.083, height, 0.084)
        ball(p, brass, x, height + 0.044, z, 0.174)
      }
      if (i === 20) continue
      const b = z + span / 20
      rod(p, brass, x, height, z, x, 0.89 + rise(b) * 0.72, b, 0.071)
      rod(p, stone, x + s * 0.14, -0.774 + rise(z), z, x + s * 0.14, -0.774 + rise(b), b, 0.104)
      rod(p, seaBlue, x, height * 0.55, z, x, (0.89 + rise(b) * 0.72) * 0.55, b, 0.04)
    }
    for (const i of [-1, 1]) {
      const z = (i * span) / 2
      box(p, '#b09b84', x, -0.322, z, 0.54, 1.13, 0.68)
      const footing = i * ((front - back) / 2 - 0.67)
      box(p, stone, x, -0.46, footing, 0.87, 0.92, 1.14)
      for (const y of [-0.73, -0.13]) box(p, '#a48a70', x, y, footing, 0.971, 0.165, 1.251)
      for (const k of [-1, 1]) {
        cyl(p, '#3c6979', x + k * 0.164, 2.718, z, 0.024, 0.537)
        cyl(p, '#3c6979', x, 2.718, z + k * 0.17, 0.024, 0.537)
      }
      box(p, stone, x, 0.164, z, 0.57, 0.19, 0.73)
      cyl(p, '#495767', x, 1.35, z, 0.088, 2.71)
      cyl(p, brass, x, 2.37, z, 0.215, 0.11)
      ball(p, '!#ffedb3', x, 2.71, z, 0.41, 0.59, 0.41)
      form(p, 'cone', '#3c6979', x, 3.09, z, 0.66, 0.33, 0.66)
      ball(p, brass, x, 3.29, z, 0.113)
    }
  }
}
function sailboat(g, x, yaw, z = (RIVER.back + RIVER.front) / 2) {
  const p = group(g, x, waterline, z, yaw)
  const hull = form(p, 'pot', stone, 0, 0.086, 0, 2.95, 0.51, 1.12)
  hull.castShadow = false
  form(p, 'pot', seaBlue, 0, 0.199, 0, 2.97, 0.137, 1.128)
  form(p, 'cap', '#c69669', 0, 0.349, 0, 2.52, 0.047, 0.796)
  cyl(p, brass, 0, 1.55, 0, 0.038, 3.02)
  for (const s of [-1, 1]) {
    const shape = new T.Shape()
    shape.moveTo(s * 0.083, 0.47)
    shape.lineTo(s * 0.083, s > 0 ? 2.78 : 2.19)
    shape.quadraticCurveTo(s * 0.52, 1.35, s * 1.23, 0.47)
    shape.closePath()
    form(
      p,
      new T.ShapeGeometry(shape),
      new T.MeshLambertMaterial({ color: s > 0 ? '#fffbe6' : '#f0b680', side: T.DoubleSide }),
    )
    rod(p, brass, 0, 0.443, 0, s * 1.27, 0.443, 0, 0.024)
  }
  const flag = new T.Shape()
  flag.moveTo(0, 3.07)
  flag.lineTo(-0.69, 2.985)
  flag.lineTo(0, 2.81)
  flag.closePath()
  form(p, new T.ShapeGeometry(flag), new T.MeshLambertMaterial({ color: '#df6657', side: T.DoubleSide }))
  return p
}

// These streets continue the grid past the playable quays. Each district has
// its own batches so the camera can cull blocks on the other side of town.
function outskirts(root, r) {
  const district = group(root)
  district.name = 'CoastalDistricts'
  const eaves = ['#c7ad94', '#8eb3b8', '#b5adab', '#93a9b6', '#b7b19b']
  const walls = ['#e3ded1', '#efe3cb', '#c9d8d3', '#e5d1c3', '#c7d8df']
  const leaves = ['#91b394', '#9ebf96', '#adbf88', '#97b8aa']
  const gable = new T.CylinderGeometry(0.095, 1, 1, 4, 1, false, Math.PI / 4).toNonIndexed()
  gable.computeVertexNormals()
  const triangle = new T.Shape()
  triangle.moveTo(-0.5, 0)
  triangle.lineTo(0, 1)
  triangle.lineTo(0.5, 0)
  triangle.closePath()
  const attic = new T.ExtrudeGeometry(triangle, { depth: 1, bevelEnabled: false })
  function sapling(g, x, z, k) {
    const h = 2.98 * k
    box(g, '#a18b73', x, h * 0.4, z, 0.3, h * 0.8, 0.3)
    form(g, 'stone', pick(r, leaves), x, h, z, 3.85 * k, 4.26 * k, 3.8 * k)
    form(g, 'stone', '#bad19e', x - 0.67 * k, h * 1.36, z, 2.52 * k, 2.29 * k, 2.59 * k)
  }
  function house(g, x, z, far) {
    // Mix low dormitories, hipped villas and stepped apartment terraces.
    const type = Math.floor(r() * 3)
    const w = 6.4 + r() * 5.85,
      d = 5.9 + r() * 4.31,
      h = (3.86 + r() * 4.59) * (far ? 1.55 : 1)
    const roof = pick(r, eaves),
      wall = pick(r, walls)
    box(g, wall, x, h / 2, z, w, h, d)
    box(g, '#d9cbb6', x, 0.22, z, w + 0.55, 0.45, d + 0.55)
    box(g, '#f3ebd7', x, h, z, w + 0.33, 0.29, d + 0.48)
    if (type === 0) {
      form(g, gable, roof, x, h + 1.27, z, w * 0.777, 2.52, d * 0.781)
      box(g, '#d5c2b1', x + w * 0.31, h + 1.28, z - 1, 0.83, 2.65, 0.86)
    } else if (type === 1) {
      const rise = 1.76 + r() * 1.37
      form(g, attic, wall, x, h, z - d / 2, w, rise, d)
      const slope = Math.atan2(rise, w / 2)
      for (const side of [-1, 1]) {
        box(
          g,
          roof,
          x + (side * w) / 4,
          h + rise / 2 + 0.04,
          z,
          Math.hypot(w / 2, rise) + 0.76,
          0.25,
          d + 0.84,
          0,
          0,
          -side * slope,
        )
        box(g, '#c4d1c9', x + (side * w) / 2, h * 0.39, z, 0.79, 0.31, d * 0.82)
      }
      box(g, '#eddbc0', x, h + rise + 0.14, z, 0.27, 0.19, d + 0.94)
      box(g, '#adc2c3', x, h + rise * 0.31, z + d / 2, 1.22, 0.74, 0.21)
    } else {
      box(g, roof, x, h + 0.24, z, w - 0.39, 0.18, d - 0.46)
      box(g, '#daded6', x - w * 0.21, h + 0.73, z - d * 0.16, 2.54, 1.2, 2.2)
      box(g, wall, x + w * 0.43, h * 0.26, z + d * 0.16, w * 0.54, h * 0.52, d * 0.78)
      box(g, roof, x + w * 0.43, h * 0.52, z + d * 0.16, w * 0.57, 0.31, d * 0.83)
    }
    const storeys = Math.max(2, Math.round(h / 3.25))
    for (let k = 0; k < storeys; k++) {
      const y = (h * (k + 0.6)) / storeys
      for (const s of [-1, 1]) {
        box(g, '#93afbb', x, y, z + (s * d) / 2, w - 1.36, 1.07, 0.077)
        box(g, '#b2bfbe', x + (s * w) / 2, y, z, 0.083, 1.02, d - 1.44)
      }
    }
    for (let j = -1; j <= 1; j++)
      for (const s of [-1, 1]) box(g, '#e5dfd1', x + w * 0.237 * j, h / 2, z + (s * d) / 2, 0.38, h, 0.12)
    if (far) return
    const entry = z + d / 2
    box(g, '#77969e', x, 1.19, entry + 0.12, 1.59, 2.38, 0.22)
    box(g, roof, x, 2.54, entry + 0.51, 3.9, 0.18, 1.44, 0.13)
    for (const side of [-1, 1]) box(g, '#e6ddc8', x + side * 1.69, 1.22, entry + 0.88, 0.18, 2.44, 0.18)
  }
  function street(x1, x2, z1, z2) {
    const g = group(district)
    const w = x2 - x1,
      d = z2 - z1,
      cx = (x1 + x2) / 2,
      cz = (z1 + z2) / 2
    const nx = Math.max(1, Math.round(w / 23)),
      nz = Math.max(1, Math.round(d / 22))
    const sx = w / nx,
      sz = d / nz
    box(g, '#d0dbcc', cx, -0.534, cz, w, 1.06, d)
    for (let i = 0; i <= nx; i++) {
      const x = x1 + sx * i
      if (i > 0 && i < nx) {
        box(g, '#f2e8d4', x, 0.014, cz, 6, 0.028, d)
        box(g, '#b4bebe', x, 0.033, cz, 3.78, 0.024, d)
      }
    }
    for (let j = 0; j < nz; j++) {
      const z = z1 + (j + 0.5) * sz
      if (j > 0) {
        box(g, '#f2e8d4', cx, 0.052, z - sz / 2, w, 0.028, 6.25)
        box(g, '#b4bebe', cx, 0.074, z - sz / 2, w, 0.024, 3.76)
      }
      for (let i = 0; i < nx; i++) {
        const x = x1 + (i + 0.5) * sx
        const far = x < -151 || z > 90 || z < -87
        box(g, pick(r, ['#bfd2a8', '#d0d9b7', '#cdd5b3']), x, 0.046, z, sx - 6, 0.11, sz - 6.1)
        const parkway = j === 0 && (z1 === decks.campus.front || z1 === decks.town.front)
        if (parkway) {
          box(g, '#b1cc91', x, 0.18, z, sx - 7.2, 0.24, sz - 7.3)
          box(g, '#eee2ce', x, 0.321, z, sx - 6.3, 0.05, 2.78)
          for (let k = -1; k <= 1; k++) sapling(g, x + k * 4.35, z - 4.23, 0.59 + r() * 0.25)
          for (const side of [-1, 1]) {
            box(g, '#d0ae87', x + side * 4.69, 0.77, z + 2.29, 2.3, 0.83, 0.65)
            form(g, 'stone', pick(r, leaves), x + side * 6.79, 0.61, z + 2.56, 1.97, 1.21, 2.26)
          }
        } else if (r() > 0.17) {
          house(g, x - 1.5 + r() * 2.4, z - 1.9 + r() * 1.87, far)
        } else {
          for (let k = 0; k < 7; k++) sapling(g, x + r() * 10 - 5, z + r() * 7 - 4, 0.78 + r() * 0.81)
        }
        for (let k = -1; k <= 1; k++) {
          if (k === 0 && !parkway && r() < 0.49) continue
          sapling(g, x + k * 5.42 + r() * 1.43 - 0.72, z + sz / 2 - 4.27 + r() * 0.79, 0.72 + r() * 0.67)
        }
        if (!far && r() < 0.77) sapling(g, x - sx * 0.33, z - 1.1, 0.78 + r() * 0.59)
      }
    }
    batchPaint(g)
    g.traverse(node => {
      if (node.isMesh) node.castShadow = false
    })
  }
  const { campus, town, station } = decks
  street(-222, campus.left, campus.back, 53)
  street(-222, campus.left, 53, 159)
  street(campus.left, campus.right, campus.front, 159)
  street(town.left, 97, town.front, 159)
  street(-222, -118, -163, RIVER.back)
  street(-118, station.left, -163, RIVER.back)
  street(station.left, station.right, -163, station.back)
  street(station.right, 91, -163, RIVER.back)
  // Beyond the low roofs, spaced multi-storey silhouettes fade into the sea haze.
  const horizon = group(district)
  // On tall screens the atlas sees over the last street. Keep the skyline
  // grounded all the way to the green belt on the far side of the valley.
  box(horizon, '#b7cfbe', -67, -0.56, -188, 310, 1.1, 50)
  box(horizon, '#ccd4c5', -67, 0.04, -165.91, 310, 0.12, 3.9)
  for (let i = 0; i < 17; i++) {
    const x = -211 + i * 18
    form(
      horizon,
      'fruit',
      pick(r, ['#a7c5bc', '#b4cec5', '#b0d1c3']),
      x,
      0,
      -208 + r() * 5,
      38 + r() * 18,
      10 + r() * 21,
      36,
    )
  }
  for (let i = 0; i < 26; i++) {
    const x = -210 + i * 11.41,
      z = -175 - r() * 23,
      h = 11 + r() * 19
    const w = 6 + r() * 4
    box(horizon, pick(r, ['#a1bcc7', '#bfd0d5', '#bdc8c5']), x, h / 2, z, w, h, 9)
    box(horizon, '#e0e2da', x + 0.7, h + 0.71, z, w * 0.6, 1.42, 5.3)
    for (let y = 5; y < h - 1; y += 3.2) box(horizon, '#94b5c5', x, y, z + 4.55, w - 1.18, 1.58, 0.12)
  }
  for (let i = 0; i < 57; i++) {
    const x = -212 + i * 5.28
    sapling(horizon, x, -168.37 - r() * 2, 1.31 + r() * 1.14)
    if (x < 96) sapling(horizon, x, 157 + r() * 1.4, 1.01 + r() * 1.03)
  }
  batchPaint(horizon)
  horizon.traverse(node => {
    if (node.isMesh) node.castShadow = false
  })
}

function cape(root, r) {
  const g = group(root)
  g.name = 'EastCape'
  const { right, back, front } = decks.town
  // Continue the sand beyond the straight collision boundary in a shallow curved spit.
  const beach = new T.Shape()
  beach.moveTo(right, -back)
  beach.bezierCurveTo(122, 24, 119, 17, 124, 9)
  beach.bezierCurveTo(130, -4, 119, -10, 122, -23)
  beach.bezierCurveTo(123, -39, 119, -55, 97, -72)
  beach.lineTo(97, -front)
  beach.lineTo(right, -front)
  beach.closePath()
  form(g, new T.ShapeGeometry(beach), '#fff7dc', 0, -0.01, 0, 1, 1, 1, -half).castShadow = false
  for (const [x, z, size] of [
    [143, -33, 0.98],
    [175, -4, 0.77],
    [166, 47, 1.26],
    [111, -77, 1.34],
    [191, -74, 1.63],
  ]) {
    const isle = group(g, x, waterline, z)
    isle.scale.setScalar(size)
    form(isle, 'cap', '#f2d9aa', 0, 0.18, 0, 19, 0.59, 13)
    for (let j = 0; j < 16; j++) {
      const a = r() * tau,
        dx = Math.cos(a) * 7,
        dz = Math.sin(a) * 4.72
      const s = 1.6 + r() * 3.52
      form(isle, 'stone', pick(r, ['#799696', '#93a49a', '#afafa1']), dx, 0.22, dz, s, r() * 2.34 + 1.6, s)
    }
    form(isle, 'puff', '#91b878', 0, 0.74, 0, 16.3, 3.67, 9.68)
    for (let j = -2; j <= 2; j++) form(isle, 'stone', '#6e9c81', j * 2.4, 1.91, -1.27, 3.66, 3.22 + r() * 3.21, 3.93)
    if (x !== 143) continue
    const tower = group(isle, 2.27, 1.67, 1.34)
    for (let j = 0; j < 4; j++)
      form(
        tower,
        new T.CylinderGeometry(1.42 - 0.12 * j, 1.54 - 0.12 * j, 2.24, 16),
        j % 2 ? '#eb775d' : '#fff7df',
        0,
        1.12 + j * 2.24,
        0,
      )
    for (const h of [8.99, 10.85]) cyl(tower, '#46596a', 0, h, 0, 1.63, 0.24)
    cyl(tower, '!#ffebad', 0, 9.94, 0, 1.01, 1.82)
    for (let i = 0; i < 8; i++)
      cyl(tower, '#486572', 1.13 * Math.cos((i * tau) / 8), 9.92, 1.13 * Math.sin((i * tau) / 8), 0.08, 1.81)
    form(tower, 'cone', '#bd5847', 0, 11.72, 0, 3.21, 1.71, 3.21)
    cyl(tower, brass, 0, 12.67, 0, 0.07, 1.02)
  }
  for (let i = 0; i < 25; i++) {
    const x = 117.98 + r() * 3.19,
      z = back + 2 + r() * (front - back - 5)
    form(g, 'stone', '#d2cbc0', x, -0.113, z, 1.44 * r() + 0.79, 0.64 + r() * 0.92, 1.47)
  }
  batchPaint(g)
}
function parkBench(g, x, z) {
  const p = group(g, x, 0, z)
  for (const side of [-1, 1]) {
    box(p, '#4e6264', side * 0.92, 0.31, 0, 0.124, 0.62, 0.6)
    box(p, '#4e6264', side * 0.92, 0.84, -0.321, 0.12, 0.84, 0.118, -0.094)
    box(p, '#4e6264', side * 1.19, 0.807, 0, 0.097, 0.086, 0.61)
    box(p, '#4e6264', side * 1.19, 0.54, 0.251, 0.097, 0.574, 0.089)
  }
  for (let i = 0; i < 3; i++) {
    box(p, '#be885d', 0, 0.603, -0.184 + i * 0.195, 2.58, 0.089, 0.182)
    box(p, '#ae7753', 0, 0.87 + i * 0.149, -0.286 - i * 0.022, 2.59, 0.126, 0.09, -0.095)
  }
}
function promenade(g, r) {
  const avenue = CONNECTORS.find(c => c.id === 'avenue')
  for (const [z1, z2] of [
    [RIVER.front, crossing - avenue.width / 2],
    [crossing + avenue.width / 2, decks.town.front],
  ]) {
    const x = avenue.from.x
    box(g, '#ebdebf', x, 0.175, (z1 + z2) / 2, 0.506, 0.35, z2 - z1)
    box(g, '#7cab6b', x, 0.571, (z1 + z2) / 2, 0.714, 0.51, z2 - z1)
    for (let z = z1 + 0.36; z < z2; z += 1.18)
      bud(g, pick(r, ['#80aa65', '#9bc877', '#85b66b']), x, 0.79, z, 0.852, 0.52, 1.41)
    for (const z of [z1 + 0.347, z2 - 0.347]) {
      box(g, stone, x, 0.929, z, 0.683, 1.838, 0.708)
      box(g, brass, x, 1.83, z, 0.777, 0.116, 0.811)
      form(g, 'cone', '#618992', x, 2.103, z, 0.919, 0.47, 0.89)
    }
  }
  for (const p of ZONES.town.park.benches) parkBench(g, p.x, p.z)
  for (const { x, z } of ZONES.town.palms) {
    palm(g, x, z, 1.16 + r() * 0.54, r() * tau)
    for (let i = 0; i < 5; i++)
      form(
        g,
        'stone',
        pick(r, ['#e3c7a1', '#e7dfc4', '#d2c8bb']),
        x + r() * 1.29 - 0.64,
        0.082,
        z + r() * 1.54 - 0.77,
        0.53,
        0.31,
        0.38,
      )
  }
  // Roadside shelter on the inland side of the seafront stop.
  const stop = getLandmark('stop').obstacles[3]
  const shelter = group(g, stop.x, 0, stop.z - 0.37)
  parkBench(shelter, 0, 0.39)
  const glass = new T.MeshPhongMaterial({ color: '#8ec7d3', opacity: 0.52, transparent: true, depthWrite: false })
  box(shelter, glass, 0, 1.8, 0, 2.54, 3.07, 0.072)
  box(shelter, '#e7b04b', 0, 1.78, 0.048, 2.5, 0.076, 0.038)
  for (let j = -4; j <= 4; j++) box(shelter, '#edc363', j * 0.371, 0.029, 1.99, 0.337, 0.048, 0.356)
  for (const side of [-1, 1]) {
    box(shelter, '#416572', side * 1.27, 1.81, 0, 0.121, 3.62, 0.16)
    rod(shelter, '#416572', side * 1.27, 2.88, 0, side * 1.27, 3.59, 1.19, 0.081)
  }
  box(shelter, '#477888', 0, 3.67, 0.55, 3.62, 0.164, 2.36, 0.11)
  for (let j = -4; j <= 4; j++) box(shelter, '#88acaf', j * 0.37, 3.778, 0.55, 0.052, 0.059, 2.34, 0.11)
}

function blossomRain(g, r) {
  const petals = new T.InstancedMesh(
    new T.SphereGeometry(0.063, 5, 3),
    new T.MeshBasicMaterial({ color: '#ffd4e3' }),
    330,
  )
  const park = ZONES.town.park
  petals.boundingSphere = new T.Sphere(new T.Vector3(park.x, 3, park.z), 24)
  petals.instanceMatrix.setUsage(T.DynamicDrawUsage)
  const m = new T.Object3D()
  const seeds = Array.from({ length: petals.count }, (_, i) => {
    const [x, z, size] = cherry[i % cherry.length]
    return { x: x + r() * 4.8 - 2.4, z: z + r() * 4.8 - 2.4, t: r() * 5, h: size * 3.1 }
  })
  g.add(petals)
  return t => {
    seeds.forEach((p, i) => {
      const u = (p.t + t * 0.67) % 5
      m.position.set(p.x + 0.32 * u + 0.48 * Math.sin(t + p.t), p.h * (1 - u / 5), p.z + Math.cos(p.t + t))
      m.rotation.set(t + i, t, p.t + u)
      m.scale.set(1.52, 0.27, 0.88)
      m.updateMatrix()
      petals.setMatrixAt(i, m.matrix)
    })
    petals.instanceMatrix.needsUpdate = true
  }
}
export function buildOutdoorTerrain() {
  const root = new T.Group(),
    r = seeded(37019)
  const water = canal(root)
  const campus = group(root),
    town = group(root),
    station = group(root)
  const zoneGroups = { campus, town, station }
  for (const [zone, g] of Object.entries(zoneGroups)) {
    g.name = zone
    base(zone, g, r)
  }
  const plaza = getLandmark('plaza')
  for (let i = 0; i < 12; i++) {
    const trunk = ZONES.campus.trees[i]
    const a = Math.atan2(trunk.z - plaza.z, trunk.x - plaza.x)
    const x = trunk.x - 1.04 * Math.cos(a),
      z = trunk.z - 1.04 * Math.sin(a)
    borderFlowers(campus, r, x, z, half - a, 1.27, i % 3 === 0)
  }
  promenade(town, r)
  const west = RIVER.bridgeX - RIVER.bridgeWidth / 2,
    east = RIVER.bridgeX + RIVER.bridgeWidth / 2
  fence(campus, decks.campus.left, decks.campus.right, RIVER.front + 0.124)
  for (const [g, deck, bank] of [
    [town, decks.town, RIVER.front + 0.124],
    [station, decks.station, RIVER.back - 0.124],
  ]) {
    fence(g, deck.left, west, bank)
    fence(g, east, deck.right, bank)
  }
  viaduct(station)
  const rail = getLandmark('station').obstacles[0]
  for (const [start, end] of [
    [decks.station.left, rail.x - rail.w / 2],
    [rail.x + rail.w / 2, decks.station.right],
  ]) {
    const mid = (start + end) / 2
    for (let x = start + 0.32; x < end; x += 0.775) box(station, '#97755e', x, 0.099, rail.z, 0.29, 0.108, 2.71)
    for (const s of [-1, 1]) box(station, '#576073', mid, 0.201, rail.z + s * 0.785, end - start, 0.126, 0.129)
  }
  for (const g of Object.values(zoneGroups)) batchPaint(g)
  // Keep the individual crowns cullable when the low camera looks through
  // a tree. The repeated twigs and leaves are still instanced inside each tree.
  const trees = []
  for (const [id, g] of Object.entries(zoneGroups)) {
    for (const { x, z } of ZONES[id].trees) trees.push(tree(g, r, x, z, 1.03 + r() * 0.46))
  }
  for (const [x, z, size] of cherry) trees.push(tree(town, r, x, z, size, true))
  outskirts(root, r)
  cape(root, r)
  const petals = blossomRain(town, r)
  const boats = [
    [-94, -0.16],
    [-39, 0.27],
    [5, -0.21],
    [45, 0.25],
    [81, -0.38],
    [112, -0.72, -42],
    [139, 0.37, 9],
    [155, -0.63, 31],
    [119, -0.34, -61],
  ].map(([x, yaw, z], i) => {
    const boat = sailboat(root, x, yaw, z)
    boat.scale.setScalar(1.17 + (i % 3) * 0.19)
    batchPaint(boat)
    return { boat, x }
  })
  const wash = new T.Color('#c5dce6')
  const original = new WeakMap()
  const watched = new WeakSet()
  let focus = 'overview'
  const distant = zone => focus !== 'overview' && zone !== focus

  // The craft palette and GLB templates can be shared. Wash a visible copy and
  // release just that copy when this zone comes forward or the model is removed.
  function shadeZone(node, far) {
    const variants = new Map()
    const retired = new Set()
    function mist(mat) {
      if (!far && original.has(mat)) {
        retired.add(mat)
        return original.get(mat)
      }
      if (!far || !mat.emissive || mat.transparent || original.has(mat)) return mat
      if (!variants.has(mat)) {
        const copy = mat.clone()
        copy.color.multiplyScalar(0.86)
        copy.emissive.lerp(wash, 0.14)
        original.set(copy, mat)
        variants.set(mat, copy)
      }
      return variants.get(mat)
    }
    node.traverse(part => {
      if (!part.isMesh) return
      part.material = Array.isArray(part.material) ? part.material.map(mist) : mist(part.material)
    })
    for (const mat of retired) mat.dispose()
  }
  function update(t, dt, weather) {
    water(t, dt, weather)
    petals(t)
    boats.forEach(({ boat: b, x }, i) => {
      b.position.x = x + 6.37 * Math.sin(t * 0.105 + i * 1.52)
      b.position.y = waterline + 0.061 * Math.sin(t * 1.37 + i * 3)
      b.rotation.z = 0.058 * Math.sin(t * 1.41 + i)
      b.rotation.x = 0.082 * Math.cos(t * 1.27 + i)
    })
  }
  function setFocusZone(mode) {
    focus = mode
    for (const [id, g] of Object.entries(zoneGroups)) shadeZone(g, distant(id))
    // Buildings are mounted separately so that page picking and replacement stay local.
    root.parent?.traverse(node => {
      const zone = node.userData.landmarkZone
      if (!zone) return
      shadeZone(node, distant(zone))
      if (!watched.has(node)) {
        watched.add(node)
        node.addEventListener('childadded', ({ child }) => shadeZone(child, distant(zone)))
        node.addEventListener('childremoved', ({ child }) => shadeZone(child, false))
      }
    })
  }
  update(0, 0, 'sun')
  return { root, zoneGroups, trees, update, setFocusZone, meta: SCHEME_META }
}
