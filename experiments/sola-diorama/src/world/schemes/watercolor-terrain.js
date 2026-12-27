import * as T from 'three'
import { box, bud, cyl, form, group, half, pick, rod, seeded, surface, tau, texture } from '../../core/craft.js'
import { batchPaint } from '../greybox-buildings.js'
import { CONNECTORS, LANDMARKS, RIVER, ZONES, getLandmark } from '../zones.js'

export const SCHEME_META = {
  id: 'watercolor',
  name: '方案 C · 原作水彩立体绘本',
  shortName: '水彩绘本',
  subtitle: '复刻官方 AL/AR 水彩纸纹、点阵网格、蓝箭主路与立体书地台',
  camera: { fov: 26, pitch: 0.52, width: 21, zoomMin: 10, zoomMax: 46, overviewPitch: 0.84 },
  sky: { sun: '#f5f5ee', eve: '#f7e6dc', rain: '#e3ecee' },
  fog: { sun: ['#f5f5ee', 130, 380], eve: ['#f7e6dc', 120, 360], rain: ['#e3ecee', 110, 340] },
  buildingStyle: 'popup-ink',
}

const bridge = CONNECTORS.find(link => link.id === 'bridge')
const avenue = CONNECTORS.find(link => link.id === 'avenue')
const plaza = getLandmark('plaza')
const { park, circles } = ZONES.town
const decks = {
  campus: ZONES.campus.bounds,
  town: { ...ZONES.town.bounds, back: RIVER.front },
  station: { ...ZONES.station.bounds, front: RIVER.back },
}
const linen = '#fffdf4'
const lagoon = '#509ba5'
const gold = '#e7b361'

// Lay out the drawing once in metres. The three map canvases, the strip across
// the bridge and the margins of the book all use the same registration marks.
function baseOf({ id, x, z, w, d }) {
  if (id === 'road') return { x, z: z + 0.95, w: w + 1.55, d: d + 3.05, r: 1.17 }
  if (id === 'stop') return { x: x - 1.3, z, w: w + 4.38, d: d + 1.84, r: 1.27 }
  if (id === 'plaza') return { x, z, w: w + 1.64, d: d + 1.64, r: w / 2 + 0.82 }
  return { x, z, w: w + 1.95, d: d + 1.84, r: id === 'field' ? 2.19 : 1.18 }
}

function chart(c, outside) {
  const random = seeded(61931)
  c.lineCap = c.lineJoin = 'round'
  function gradient(x, z, u, v, ...colors) {
    const g = c.createLinearGradient(x, z, u, v)
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color))
    return g
  }
  function ellipse(x, z, rx, rz = rx) {
    const path = new Path2D()
    path.ellipse(x, z, rx, rz, 0, 0, tau)
    return path
  }
  function ink(path, color, width = 0) {
    const line = typeof path === 'string' ? new Path2D(path) : path
    if (width) {
      c.strokeStyle = color
      c.lineWidth = width
      c.stroke(line)
    } else {
      c.fillStyle = color
      c.fill(line)
    }
  }
  function road(path, width, color = '#fcf9e9') {
    ink(path, '#a6bb9eaf', width + 0.4)
    ink(path, color, width)
  }
  function lettering(x, z, angle, words, size, color) {
    c.save()
    c.translate(x, z)
    c.rotate(angle)
    c.font = '600 ' + size * 100 + 'px Georgia, "Microsoft YaHei", serif'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.scale(0.01, 0.01)
    c.fillStyle = color
    c.fillText(words, 0, 0)
    c.restore()
  }

  ink('M-220 -140H220V140H-220Z', gradient(0, -70, 0, 85, '#f0edef', '#f6f6e9', '#eff4c8'))
  // The capes widen beyond the playable banks. Clear paper here exposes the
  // animated wash in the fragment shader, including the inlet east of the palms.
  if (outside) {
    c.globalCompositeOperation = 'destination-out'
    ink(
      'M -205 -62 Q -145 -38 -116 -37 H 65 C 115 -36 147 -30 199 -83 V 112 Q 143 61 120 48 C 116 24 126 -12 118 -22 Q 115 -26 106 -26 H -116 Q -152 -25 -205 10 Z',
      '#fff',
    )
    c.globalCompositeOperation = 'source-over'
    // A small compass, printed beneath the translucent paper of the north bank.
    c.save()
    c.translate(-117, -53)
    const blue = '#589aa9'
    ink(ellipse(0, 0, 6.35), blue, 0.18)
    ink(ellipse(0, 0, 5.78), blue, 0.069)
    for (let i = 0; i < 8; i++) {
      const l = i % 2 ? 4.1 : 7.5
      ink('M0 0 L0 -' + l + ' L1.14 -1.14 Z', i % 2 ? '#bb9e70' : blue)
      ink('M0 -' + l + ' L-1.14 -1.14 L0 0', '#6ca2a8', 0.1)
      c.rotate(tau / 8)
    }
    ink(ellipse(0, 0, 0.79), linen)
    ink(ellipse(0, 0, 0.45), blue)
    lettering(0, -9.2, 0, 'N', 2.48, blue)
    c.restore()
  }

  // Hand-drawn contours, tapering at the corners instead of a rectangular mat.
  const campus = 'M-116 -12 Q-114 -22 -104 -22 L-7 -21 L-6 47 Q-8 51 -22 51 L-76 54 L-109 49 Q-117 41 -116 -12 Z'
  const town = 'M-2 -20 L25 -17 Q86 -17 106 -6 L111 9 Q111 31 105 41 L53 45 L-2 46 Z'
  const station = 'M-3 -39 L4 -60 L55 -61 Q60 -58 65 -40 L38 -38 Z'
  const districts = new Path2D()
  for (const [path, color] of [
    [campus, gradient(-72, -27, -58, 56, '#d9edd6', '#cbe3ce', '#d4e1d5')],
    [town, gradient(13, -16, 79, 47, '#e0edd2', '#d4e5cd', '#e1e5cc')],
    [station, gradient(12, -37, 35, -60, '#d6e8d9', '#dce6d4')],
  ]) {
    ink(path, color)
    districts.addPath(new Path2D(path))
    ink(path, '#baceb2', 0.25)
  }
  c.save()
  c.clip(districts)
  for (let i = 0; i < 680; i++) {
    const x = random() * 232 - 116,
      z = random() * 116 - 61,
      radius = 2 + random() * 8
    const wash = c.createRadialGradient(x, z, 0, x, z, radius)
    wash.addColorStop(0, pick(random, ['#b1ce7932', '#7cb6b22d', '#f9f5be46', '#fafcf444']))
    wash.addColorStop(0.82, '#e1f0ce11')
    wash.addColorStop(1, '#acc8a400')
    ink(ellipse(x, z, radius), wash)
  }
  c.restore()
  const walks = [
    ['M-170 20 C-128 15 -95 12 -58 12 H22 Q35 12 50 14 C63 16 76 16 95 6 Q103 4 115 4', 4.25],
    ['M-109 -22 Q-110 3 -108 13 L-106 47 Q-105 52 -103 56', 2.85],
    ['M-110 -6 C-91 -8 -67 -9 -10 -7', 3.24],
    ['M-78 -24 Q-80 -3 -78 12 L-76 37 L-76 54', 3.3],
    ['M-39 -23 Q-37 -4 -39 13 L-38 53', 2.96],
    ['M-58 -14 V-2 M-58 26 V32', 3.26],
    ['M-8 -22 Q-11 10 -9 47 Q-9 51 -15 51', 2.66],
    ['M-107 30 Q-91 28 -77 29 Q-55 31 -39 29 Q-19 27 -9 27', 3.44],
    ['M-105 52 Q-58 55 -37 53 L-15 51', 2.6],
    ['M-96 42 V51 M-96 6 V11 M-96 -13 V-8 M-21.5 -14 L-21.5 -7 M-21.5 5 L-21.5 12', 2.22],
    ['M9 -18 Q8 -3 9 13 L8 38', 2.95],
    ['M9 33 H24 M26 39 Q46 38 63 38 L105 40', 3.52],
    ['M25 2 Q57 2 76 2 Q93 2 108 -8', 3.44],
    ['M49 -15 Q48 4 49 16 Q49 29 60 42 L66 49', 3.42],
    ['M86 -14 Q85 0 91 8 L105 28 L106 40', 3.28],
    ['M40 -4 V2 M71 -4 V2 M40 34 V39 M92 37 V39', 2.26],
    ['M21 -39 C38 -39 54 -38 66 -40 M40 -40 L41 -61', 2.63],
  ]
  // Draw the outlines first so every street junction is open.
  for (const [path, width] of walks) ink(path, '#b9cbae', width + 0.44)
  for (const [path, width] of walks) ink(path, '#fdf9e9', width)

  const lawn = ellipse(plaza.x, plaza.z, 15.2)
  road(lawn, 3.4)
  ink(ellipse(plaza.x, plaza.z, 13.58), gradient(-64, 3, -49, 23, '#cfe692', '#bed986', '#b7d692'))
  ink(ellipse(plaza.x, plaza.z, 13.58), '#99bf87', 0.19)
  for (const d of ['M-58 -2 V5 M-58 20 V26', 'M-73 12 H-66 M-50 12 H-44']) ink(d, '#faf6df', 2.37)

  const garden = 'M52 7 C57 2 72 3 81 7 Q89 11 87 20 C85 29 70 29 62 27 Q53 25 51 17 Q49 11 52 7 Z'
  road(garden, 2.8)
  ink(garden, gradient(54, 8, 80, 24, '#d9e891', '#c3dc90', '#d6e49d'))
  ink(garden, '#a4c286', 0.2)
  ink('M50 14 C58 14 61 14 68 16 Q79 19 88 16 M69 16 Q72 20 67 28', '#fff5df', 2.06)
  ink('M59 16 Q57 20 67 21 L78 22', '#f8edcf', 1.31)
  for (const path of [
    'M-112 -16 L-112 32',
    'M-83 -19 L-83 2 M-83 20 L-83 48',
    'M-35 -19 L-35 2 M-35 20 L-35 48',
    'M-21 23 L-21 47',
    'M4 -16 L4 5 M4 21 V33',
    'M14 -10 V4 M14 21 L15.5 42',
    'M29.6 -10 V4 M32 19 H45',
    'M54 -11 V1 M89 -12 V0',
    'M94 14 V24',
    'M33 44 H82',
    'M43 -42.5 H62',
  ])
    ink(path, '#91c67887', 2.32)

  // The beach runs along the actual row of palm trunks.
  ink(
    'M107 -22 C110 -8 107 1 109 13 L106 43 Q112 47 121 49 C118 29 127 -10 118 -22 Z',
    gradient(106, 0, 120, 0, '#f4e6b9', '#f7d599', '#fff1cf'),
  )
  ink('M110 -23 Q115 7 109 44', '#fff7de', 1.23)
  ink('M116 -20 Q120 -16 118 1 T117 23 T116 46', '#ffffffc0', 0.37)
  // Dilute ochre flecks, shell prints and trailing foam at the edge of the bay.
  for (let i = 0; i < 670; i++) {
    const x = 111.5 + random() * 6.36,
      z = -21 + 65.6 * random()
    const size = 0.024 + random() ** 3 * 0.135
    ink(ellipse(x, z, size, 0.62 * size), pick(random, ['#bf8a4948', '#efaf6f68', '#fffbdfd9', '#f9f7ca']))
  }
  for (const { x, z } of ZONES.town.palms) {
    ink(ellipse(x + 0.29, z - 0.22, 1.52, 0.72), '#c3965e46')
    for (let i = 0; i < 4; i++) {
      const u = x + 0.75 * random() - 0.33,
        v = z + 0.62 * random() - 0.31
      ink(ellipse(u, v, 0.16, 0.12), '#cd9e77a8')
      ink(ellipse(u - 0.042, v + 0.046, 0.123, 0.078), '#ffebbb')
    }
  }

  // Pressed grass, small flower heads, windblown petals & translucent tree prints.
  for (const { trees } of Object.values(ZONES)) {
    for (const { x, z } of trees) {
      ink(ellipse(x + 0.42, z - 0.28, 1.82, 1.26), '#4986682f')
      ink(ellipse(x, z, 0.73, 0.56), '#43755d49')
      for (let k = 0; k < 19; k++) {
        const a = random() * tau,
          l = 0.47 + random() * 1.32
        ink(
          ellipse(x + l * Math.cos(a), z + l * Math.sin(a), 0.046 + random() * 0.114, 0.054),
          pick(random, ['#fff9d8', '#f8db91', '#74ad768c', '#6c9e7596']),
        )
      }
    }
  }
  for (const [x, z, size] of park.cherry) {
    ink(ellipse(x + 0.48, z - 0.46, size * 1.69, size * 1.24), '#98676926')
    for (let i = 0; i < 61; i++) {
      const a = random() * tau,
        l = size * (0.42 + 2.32 * random())
      const petal = new Path2D()
      petal.ellipse(x + l * Math.cos(a), z + l * Math.sin(a), 0.116, 0.053, random() * tau, 0, tau)
      ink(petal, pick(random, ['#fff4e8', '#ffb8c0', '#ed9fb4', '#fdd4cf']))
    }
  }
  for (const p of LANDMARKS) {
    const { x, z, w, d, r } = baseOf(p)
    for (let i = 1; i <= 4; i++) {
      const card = new Path2D()
      card.roundRect(x - w / 2 + 0.09 * i, z - d / 2 - 0.158 * i, w + 0.17 * i, d + 0.2 * i, r + 0.1 * i)
      ink(card, '#4b776c16')
    }
  }

  // A continuous pair of brushstrokes. The northern one bends around the
  // western end of the station canopy, leaving the train and ticket gates clear.
  const coast =
    'M-161 -11 C-145 -19 -126 -24 -111 -24 C-63 -24.7 -41 -24.7 -20 -23 C-1 -21.6 6 -19.3 22 -18.8 C59 -17.6 77 -18.2 101 -12.8'
  const spine =
    'M37 92 C29 66 22 38 22 12 C21.2 0 21.2 -8 22 -18.8 V-36.5 C22 -40.9 12 -39.1 6 -40.1 Q3 -40.3 2.5 -43.1 C1 -50 -3.8 -57 -0.25 -70.5'
  const azure = gradient(0, -79, 0, 89, '#a7cfdc', '#8cc4d4', '#70bcd0', '#43b6c8', '#33afc5', '#63c2d2', '#92d2d400')
  const coastInk = gradient(-159, 0, 111, 0, '#96c6d200', '#9fc9d5', '#89c3d3', '#71bcd0', '#53b9ca')
  ink(coast, gradient(-157, 0, -118, 0, '#fffdf400', linen), 5.64)
  ink(spine, gradient(0, 55, 0, 89, linen, '#ffffed00'), 6.58)
  for (const { x, z } of circles) ink(ellipse(x, z, 6.98), linen)
  ink(coast, coastInk, 3.87)
  ink(spine, azure, 4.44)
  function arrow(x, z, angle, dye) {
    const head = new Path2D(
      'M2 0 L-0.4 -5.8 Q-0.68 -6.55 0.32 -6.18 L11.5 -0.45 Q12.25 0 11.5 0.45 L0.32 6.18 Q-0.68 6.55 -0.4 5.8 Z',
    )
    const path = new Path2D()
    path.addPath(head, new DOMMatrix().translate(x, z).rotate(T.MathUtils.radToDeg(angle)))
    ink(path, dye)
  }
  arrow(98.3, -13.38, 0.22, coastInk)
  arrow(-0.68, -68.6, -1.24, azure)
  for (const { x, z } of circles) {
    ink(ellipse(x, z, 6.16), azure)
    ink(ellipse(x, z, 2.96), linen)
  }
  lettering(21.48, -3.3, -half + 0.018, 'S O L A   ✧   A V E N U E', 1.19, '#fffdf0')
  lettering(-30, 12, 0, 'CAMPUS   WALK', 1.01, '#729881a6')
  lettering(67, 2, 0, 'S A K U R A    G A R D E N', 0.89, '#759c8ea8')
  lettering(-93, 29.34, -0.08, 'S C H O O L    L A N E', 0.89, '#729881a6')
  lettering(41, 38.7, -0.04, 'S E A S I D E', 1.0, '#729881a6')
}

// One repeatable noise tile, sampled at different scales. Mipmaps filter the
// paper tooth independently of the much larger pools of settling pigment.
function paperGrain() {
  const random = seeded(3837)
  const bytes = new Uint8Array(256 * 256 * 4)
  for (let i = 0; i < bytes.length; i++) bytes[i] = 256 * random()
  const grain = new T.DataTexture(bytes, 256, 256)
  grain.wrapS = grain.wrapT = T.RepeatWrapping
  grain.magFilter = T.LinearFilter
  grain.minFilter = T.LinearMipmapLinearFilter
  grain.generateMipmaps = grain.needsUpdate = true
  return grain
}

const paperVertex = `
  #include <common>
  #include <fog_pars_vertex>
  #include <shadowmap_pars_vertex>
  varying vec2 p;
  varying vec2 st;
  uniform vec2 center;
  uniform vec2 pageSize;
  #ifdef USE_COLOR
    varying vec3 cutInk;
  #endif
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.);
    vec4 mvPosition = viewMatrix * worldPosition;
    vec3 transformedNormal = normalMatrix * normal;
    p = worldPosition.xz;
    st = vec2(1.,-1.) * (p - center) / pageSize + .5;
    #ifdef USE_COLOR
      cutInk = color;
    #endif
    gl_Position = projectionMatrix * mvPosition;
    #include <shadowmap_vertex>
    #include <fog_vertex>
  }
`

const paperFragment = `
  #include <common>
  #include <packing>
  #include <bsdfs>
  #include <lights_pars_begin>
  #include <shadowmap_pars_fragment>
  #include <shadowmask_pars_fragment>
  #include <fog_pars_fragment>
  varying vec2 p;
  varying vec2 st;
  #ifdef USE_COLOR
    varying vec3 cutInk;
  #endif
  uniform sampler2D pigment;
  uniform sampler2D grain;
  uniform vec2 pageSize;
  uniform vec2 weather;
  uniform float time;
  uniform float distanceWash;
  uniform vec3 margin;

  vec3 tide(vec3 wash, float tooth) {
    // Rows of nearly parallel pen strokes. The changing phase, feathering
    // and occasional opaque white caps are independent of the paper grain.
    float drift = time * .41;
    float bend = .134 * sin(1.42*p.x - drift + .34*sin(.67*p.y))
               + .023 * sin(2.6*p.x + .72*drift)
               + .017 * sin(4.7*p.y + .61*p.x + drift);
    float y = (p.y + bend + .035*tooth) * 1.32;
    float footprint = max(fwidth(y), .001);
    float d = abs(fract(y) - .5);
    float feather = max(.012, .58*footprint);
    float wave = 1. - smoothstep(.058 - feather, .058 + feather, d);
    wave *= 1.-smoothstep(.4, 1., footprint);
    float flicker = sin(1.55*p.x + 1.9*p.y - .8*drift) + sin(.59*p.x - 4.5*p.y + drift);
    float caps = smoothstep(1.45, 1.92, flicker);
    float bank = max(0., min(p.y + 37., -26. - p.y)) * (1.-smoothstep(100., 134., abs(p.x)));
    vec3 sea = mix(vec3(.47,.76,.779), vec3(.36,.669,.753), smoothstep(.3, 5., bank));
    sea += wash * vec3(.21,.16,.115);
    sea = mix(sea, vec3(.91,.783,.682) + .1*wash, .67*weather.x);
    sea = mix(sea, vec3(.302,.539,.634) + .17*wash, .63*weather.y);
    if(weather.y > .002) {
      // Rain dissolves into thin, staggered rings between the painted rows.
      vec2 tile = p*vec2(.36,.43);
      vec3 drop = texture2D(grain,(floor(tile)+.5)/256.).rgb;
      float age = fract(.64*time+drop.z);
      float radius = length(fract(tile)-.5-.31*(drop.xy-.5));
      float blur = .009+length(fwidth(tile));
      float circle = 1.-smoothstep(.003,blur,abs(radius-.286*age));
      sea = mix(sea,vec3(.94,.985,1.),circle*weather.y*(1.-age)*.48*(1.-smoothstep(.025,.11,blur)));
    }
    float edge = (1.-smoothstep(0., .55, bank)) * (1.-smoothstep(92.,117.,abs(p.x)));
    sea = mix(sea, vec3(.89,.957,.89), edge*.57);
    float surf = p.x-120.7 - 1.15*sin((p.y+7.)*.127) + .53*sin(.46*p.y-drift) + .12*tooth;
    float roll = 1.-smoothstep(.08,.32+fwidth(surf),abs(surf-.67*sin(.61*drift)));
    roll += .56*(1.-smoothstep(.03,.23+fwidth(surf),abs(surf-1.05-.52*sin(.74*drift))));
    sea = mix(sea,vec3(1.,.986,.93),roll*smoothstep(-26.,-13.,p.y)*(1.-smoothstep(34.,47.,p.y))*.79);
    sea *= 1. - .092 * (1.-smoothstep(.055,.145+feather,abs(fract(y+.083)-.5))) * (1.-smoothstep(.35,.8,footprint));
    return mix(sea, vec3(1.,1.,.988), wave * (.59 + .41*caps));
  }

  void main() {
    vec4 tooth = texture2D(grain, p*.138) - .5;
    vec3 fibers = texture2D(grain, p*vec2(.053,.094)).rgb - .5;
    vec3 stain = texture2D(grain, p*.00039).rgb - .5;
    vec3 pool = texture2D(grain, p*.0027 + .013*stain.rg).rgb - .5;
    vec3 wash = .67*stain + .53*pool + .31*(texture2D(grain, p*.013).rgb - .5);
    vec2 bleed = .036*pool.rg + .019*fibers.rg + .013*tooth.ba;
    vec4 color = texture2D(pigment, st + bleed/pageSize);
    vec3 ink = color.rgb;
    #ifdef USE_COLOR
      ink = mix(ink, cutInk, .62);
    #endif
    float blue = smoothstep(.11,.32,ink.g-ink.r) * smoothstep(.055,.23,ink.b-ink.r);
    float depth = smoothstep(.015,.23,1.-ink.r);
    ink += (wash.rrg * .066 + wash.brr * .044) * (.61+.47*depth);
    ink = mix(ink, ink * vec3(1.09,.846,.764) + vec3(.022,.012,.018), weather.x * (1.-.72*blue));
    ink = mix(ink, ink * vec3(.788,.914,.981) + vec3(.013,.023,.034), weather.y);
    vec2 inset = (.5-abs(st-.5))*pageSize;
    vec3 paper = mix(ink, margin, distanceWash * smoothstep(0.,8.,min(inset.x,inset.y)));
    #ifdef BAY
      paper = mix(tide(wash, tooth.x), ink, color.a);
    #endif
    // Antialias the drafting dots in page coordinates; the grid never slides
    // from one sheet to the next, even at the ends of the viaduct.
    vec2 grid = (p + vec2(.57,.22)) / 2.68;
    float pixel = max(length(fwidth(grid)), .0001);
    float radius = .038 + .042*smoothstep(.012,.095,pixel);
    float dotInk = 1.-smoothstep(radius-.45*pixel,radius+.45*pixel,length(fract(grid)-.5));
    dotInk *= (1.-smoothstep(.18,.6,pixel)) * (.325-.185*depth) * (.32+.68*color.a);
    paper = mix(paper, vec3(.226,.39,.585), dotInk);
    // Granulation is fixed to the fibres. Let the printed edges breathe.
    paper *= 1. + .088*tooth.x + .051*(tooth.y-tooth.z) + .071*fibers.r;
    paper *= mix(vec3(.766,.804,.831),vec3(1.),getShadowMask());
    float extent = max(abs(p.x)/190., abs(p.y)/111.);
    float fade = smoothstep(.64, .995, extent + .044*stain.r);
    gl_FragColor = vec4(mix(paper, margin, fade), 1.);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`

// Cut interlocking holes for the three playable sheets. All four pieces lie
// at y=0 so neither an overlapping ground nor a step crosses the blue route.
function pageMargin() {
  const { campus, town, station } = decks
  const point = (x, z) => new T.Vector2(x, -z)
  const page = new T.Shape([point(-540, -540), point(540, -540), point(540, 540), point(-540, 540)])
  page.holes.push(
    new T.Path([
      point(campus.left, campus.back),
      point(campus.left, campus.front),
      point(campus.right, campus.front),
      point(town.left, town.front),
      point(town.right, town.front),
      point(town.right, town.back),
    ]),
    new T.Path([
      point(station.left, station.back),
      point(station.left, station.front),
      point(station.right, station.front),
      point(station.right, station.back),
    ]),
  )
  return new T.ShapeGeometry(page)
}

function paintSheets(root, zones, bridgeGroup, grain) {
  const frame = { left: -192, right: 192, back: -112, front: 112 }
  const time = { value: 0 }
  const weather = { value: new T.Vector2() }
  const margin = { value: new T.Color(SCHEME_META.sky.sun) }
  const sky = Object.fromEntries(Object.entries(SCHEME_META.sky).map(([name, hex]) => [name, new T.Color(hex)]))
  const focus = {}
  function sheet(parent, name, { left, right, back, front }, y, density) {
    const x = (left + right) * 0.5,
      z = (back + front) * 0.5
    const w = right - left,
      d = front - back
    const outside = name === 'Bay'
    const map = texture(Math.round(w * density), Math.round(d * density), (c, width, height) => {
      c.scale(width / w, height / d)
      c.translate(-left, -back)
      chart(c, outside)
    })
    const distanceWash = { value: 0 }
    const mat = new T.ShaderMaterial({
      lights: true,
      fog: true,
      defines: outside ? { BAY: 1 } : {},
      uniforms: {
        ...T.UniformsUtils.merge([T.UniformsLib.lights, T.UniformsLib.fog]),
        time,
        weather,
        margin,
        distanceWash,
        pageSize: { value: new T.Vector2(w, d) },
        center: { value: new T.Vector2(x, z) },
        pigment: { value: map },
        grain: { value: grain },
      },
      vertexShader: paperVertex,
      fragmentShader: paperFragment,
    })
    // createChart reads the original canvas. craft.disposeObject walks the
    // material's own textures, including those also bound through uniforms.
    mat.map = map
    mat.grain = grain
    const mesh = outside
      ? form(parent, pageMargin(), mat, 0, 0, 0, 1, 1, 1, -half)
      : surface(parent, mat, x, y, z, w, d)
    mesh.castShadow = false
    mesh.name = name
    if (outside) {
      outskirts(
        root,
        new T.ShaderMaterial({
          lights: true,
          fog: true,
          vertexColors: true,
          side: T.DoubleSide,
          uniforms: mat.uniforms,
          vertexShader: paperVertex,
          fragmentShader: paperFragment,
        }),
      )
    }
    return distanceWash
  }
  sheet(root, 'Bay', frame, 0, 8)
  for (const [id, bounds] of Object.entries(decks)) {
    focus[id] = sheet(zones[id], id + '-paving', bounds, 0, 18)
  }
  sheet(
    bridgeGroup,
    'Bridge-ribbon',
    {
      left: bridge.from.x - bridge.width / 2,
      right: bridge.from.x + bridge.width / 2,
      back: bridge.north.z,
      front: bridge.south.z,
    },
    0.014,
    18,
  )
  return (t, ease, mode, id) => {
    time.value = t
    const mix = weather.value
    mix.x += (Number(mode === 'eve') - mix.x) * ease
    mix.y += (Number(mode === 'rain') - mix.y) * ease
    margin.value.lerp(sky[mode] ?? sky.sun, ease)
    for (const key of Object.keys(focus)) {
      const dest = !zones[id] || key === id ? 0 : 0.18
      focus[key].value += (dest - focus[key].value) * ease
    }
  }
}

// Folded paper faces with a separate ink colour on either side of a crease.
// The rim and its inset share vertices in the XZ plane, never coplanar decals.
function folds() {
  const positions = [],
    colors = []
  const dye = new T.Color()
  function triangle(a, b, c, color) {
    positions.push(...a, ...b, ...c)
    dye.set(color)
    for (let i = 0; i < 3; i++) colors.push(dye.r, dye.g, dye.b)
  }
  function quad(a, b, c, d, color) {
    triangle(a, b, c, color)
    triangle(c, d, a, color)
  }
  function border(a, b, color) {
    for (let i = 0; i < a.length; i++) {
      const next = (i + 1) % a.length
      quad(a[i], b[i], b[next], a[next], color)
    }
  }
  function fill(center, edge, color) {
    edge.forEach((p, i) => triangle(center, edge[(i + 1) % edge.length], p, color))
  }
  function geometry() {
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
    geo.computeVertexNormals()
    return geo
  }
  return { triangle, quad, border, fill, geometry }
}

function paperStock() {
  return new T.MeshLambertMaterial({ vertexColors: true, color: '#edf6ff', side: T.DoubleSide })
}

function pedestal(parent, site, stock) {
  const { x, z, w, d, r } = baseOf(site)
  const piece = folds()
  const rim = site.zone === 'town' ? '#8b8675' : '#57928b'
  function edge(inset, y) {
    const path = []
    const segments = site.id === 'plaza' ? 22 : 8
    for (let i = 0; i < 4; i++) {
      const a = i * half
      for (let n = 0; n <= segments; n++) {
        const angle = a + (n * half) / segments
        path.push([
          (i === 0 || i === 3 ? 1 : -1) * (w / 2 - r) + Math.cos(angle) * (r - inset),
          y,
          (i < 2 ? 1 : -1) * (d / 2 - r) + Math.sin(angle) * (r - inset),
        ])
      }
    }
    return path
  }
  let prev = edge(0, 0)
  for (const [distance, color] of [
    [0, '#aca393'],
    [0.224, linen],
    [0.351, rim],
    [0.633, '#fff6e5'],
    [0.68, '#d3b899'],
  ]) {
    const ring = edge(distance, 0.03)
    piece.border(prev, ring, color)
    prev = ring
  }
  piece.fill([0, 0.03, 0], prev, site.id === 'road' ? '#ecd5b7' : '#f3eada')
  const card = form(parent, piece.geometry(), stock, x, 0, z)
  card.name = 'PaperBase-' + site.id
  card.castShadow = false
}

function outskirts(root, stock) {
  const district = group(root)
  district.name = 'CoastalDistricts'
  const r = seeded(9018)
  const sheet = folds()
  // Adjoining skewed rows leave negative space for the blue strokes. The
  // outer sheets dissolve to unprinted stock before reaching the horizon.
  function row(a, b) {
    for (let i = 1; i < a.length; i++) {
      const poly = [a[i - 1], a[i], b[i], b[i - 1]]
      const x = poly.reduce((v, p) => v + 0.25 * p[0], 0)
      const z = poly.reduce((v, p) => v + 0.25 * p[1], 0)
      const y = 0.15 + 0.34 * r()
      const edge = (inset, height) =>
        poly.map(([u, v]) => {
          const k = 1 - inset / Math.hypot(u - x, v - z)
          return [x + (u - x) * k, height, z + (v - z) * k]
        })
      const pale = z < 0 ? ['#edf1e8', '#eef1ea', '#e5efdf'] : ['#e9efce', '#e6eccc', '#eef0d5']
      const base = edge(1.66, 0),
        lip = edge(1.66, y)
      const line = edge(1.96, y),
        top = edge(2.26, y)
      sheet.border(base, lip, '#d7dbcc')
      sheet.border(lip, line, '#fffef6')
      sheet.border(line, top, '#c1d5bc')
      sheet.fill([x, y, z], top, pick(r, pale))
    }
  }
  const north = [
    [-158, -72],
    [-108, -67],
    [-80, -64],
    [-51, -61],
    [-19, -65],
    [-10, -65],
  ]
  row(
    [
      [-172, -92],
      [-129, -93],
      [-90, -99],
      [-65, -91],
      [-28, -94],
      [-6, -93],
    ],
    north,
  )
  row(north, [
    [-143, -42],
    [-92, -38],
    [-65, -38],
    [-40, -38],
    [-13, -38],
    [-5, -38],
  ])
  row(
    [
      [26, -96],
      [59, -93],
      [92, -83],
      [120, -80],
      [147, -90],
    ],
    [
      [13, -65],
      [42, -65],
      [78, -61],
      [108, -58],
      [134, -63],
    ],
  )
  row(
    [
      [67, -62],
      [82, -60],
      [108, -57],
      [144, -64],
    ],
    [
      [67, -38],
      [96, -37],
      [122, -37],
      [156, -46],
    ],
  )
  const south = [
    [-154, 85],
    [-112, 83],
    [-90, 79],
    [-64, 81],
    [-40, 78],
    [-19, 73],
    [1, 75],
    [31, 77],
  ]
  row(
    [
      [-146, 57],
      [-117, 56],
      [-103, 56],
      [-76, 56],
      [-39, 56],
      [-22, 56],
      [-4, 55],
      [23, 49],
    ],
    south,
  )
  row(south, [
    [-167, 104],
    [-105, 105],
    [-76, 99],
    [-57, 107],
    [-27, 101],
    [-4, 99],
    [13, 102],
    [42, 104],
  ])
  const town = [
    [42, 77],
    [64, 76],
    [83, 77],
    [121, 79],
    [139, 84],
  ]
  row(
    [
      [29, 49],
      [53, 49],
      [72, 49],
      [99, 49],
      [118, 49],
    ],
    town,
  )
  row(town, [
    [49, 101],
    [77, 102],
    [96, 99],
    [132, 101],
    [157, 103],
  ])
  row(
    [
      [-158, -6],
      [-119, -20],
    ],
    [
      [-164, 16],
      [-119, 11],
    ],
  )
  row(
    [
      [-164, 21],
      [-118, 15],
    ],
    [
      [-157, 53],
      [-118, 53],
    ],
  )
  const mass = form(district, sheet.geometry(), stock)
  mass.name = 'FoldedBlocks'
  mass.castShadow = false
}

function furniture(zones, bridgeGroup, random) {
  const { town, campus, station } = zones
  const x0 = bridge.from.x,
    z0 = bridge.from.z
  const span = RIVER.bridgeLength,
    w = bridge.width
  bridgeGroup.name = 'CanalBridge'
  const warm = '#ab7552',
    green = '#47767c'
  function lamp(g, x, z, height) {
    cyl(g, green, x, height * 0.48, z, 0.075, height * 0.96)
    cyl(g, green, x, 0.31, z, 0.137, 0.62)
    for (const y of [0.59, height - 0.39, height + 0.29]) cyl(g, gold, x, y, z, 0.158, 0.084)
    form(g, 'pot', '#ffe7aa', x, height - 0.04, z, 0.45, 0.61, 0.45)
    form(g, 'cone', green, x, height + 0.36, z, 0.73, 0.36, 0.73)
    bud(g, gold, x, height + 0.55, z, 0.146)
  }

  for (const side of [-1, 1]) {
    const x = x0 + side * (w / 2 - 0.106)
    const arch = z => 0.82 + 0.47 * (1 - (z / (span * 0.5)) ** 2)
    box(bridgeGroup, lagoon, x, 0.05, z0, 0.263, 0.25, span)
    box(bridgeGroup, '#e3bd7e', x - side * 0.66, 0.025, z0, 0.082, 0.011, span)
    for (let j = 0; j <= 16; j++) {
      const seg = span / 16,
        z = j * seg - span / 2,
        h = arch(z)
      box(bridgeGroup, j % 4 ? linen : green, x, h / 2, z0 + z, 0.135, h, 0.132)
      if (!(j % 4)) bud(bridgeGroup, gold, x, h + 0.075, z0 + z, 0.23)
      if (j === 16) continue
      for (const k of [1, 0.49])
        rod(
          bridgeGroup,
          k === 1 ? green : lagoon,
          x,
          h * k,
          z0 + z,
          x,
          arch(z + seg) * k,
          z0 + z + seg,
          k * 0.059 + 0.029,
        )
      const mid = z0 + z + seg * 0.5
      box(bridgeGroup, gold, x, h * 0.75, mid, 0.068, 0.176, 0.176, 0.785)
    }
    for (const sign of [-1, 1]) {
      const z = z0 + sign * (span * 0.5 - 0.19)
      box(bridgeGroup, linen, x, 0.427, z, 0.56, 0.873, 0.55)
      box(bridgeGroup, lagoon, x, 0.849, z, 0.62, 0.138, 0.615)
      lamp(bridgeGroup, x, z, 2.65)
    }
  }
  // Mooring bollards mark the river edge without hiding the strokes on it.
  for (const [id, { left, right, back, front }] of Object.entries(decks)) {
    const g = zones[id]
    const bank = id === 'station' ? front : back
    const inland = id === 'station' ? -1 : 1
    for (let x = left + 1.1; x < right - 0.65; x += 5.3) {
      if (Math.abs(x - x0) < w / 2 + 1.1) continue
      const z = bank + inland * 0.14
      cyl(g, '#f7f0d6', x, 0.256, z, 0.125, 0.534)
      cyl(g, lagoon, x, 0.42, z, 0.143, 0.147)
      cyl(g, '#fff6d8', x, 0.55, z, 0.164, 0.109)
    }
  }

  // Draw the break in the hedge at the actual campus crossing.
  const edge = avenue.from.x
  for (const [from, to] of [
    [RIVER.front, avenue.from.z - avenue.width / 2],
    [avenue.from.z + avenue.width / 2, decks.town.front],
  ]) {
    box(campus, '#ede2bf', edge, 0.194, (from + to) / 2, 0.4, 0.385, to - from)
    const north = from === RIVER.front
    const first = from + (north ? 0.47 : 0.98)
    const last = to - (north ? 0.98 : 0.47)
    const intervals = Math.ceil((last - first) / 0.72)
    for (let i = 0; i <= intervals; i++) {
      const z = T.MathUtils.lerp(first, last, i / intervals)
      bud(campus, pick(random, ['#7fb48b', '#9bc47a', '#84b387']), edge, 0.5, z, 0.64, 0.56 + random() * 0.36, 1.14)
      bud(campus, pick(random, ['#ffe2aa', '#fefbe9', '#c1dd8f']), edge + 0.08, 0.78, z, 0.158, 0.128, 0.18)
    }
    const opening = north ? to - 0.273 : from + 0.273
    box(campus, linen, edge, 0.615, opening, 0.62, 1.23, 0.62)
    box(campus, lagoon, edge, 1.24, opening, 0.69, 0.18, 0.69)
    lamp(campus, edge, opening, 2.52)
  }
  function bench(g, x, z) {
    for (const side of [-1, 1]) {
      box(g, green, x + side * 0.92, 0.288, z, 0.109, 0.56, 0.57)
      box(g, green, x + side * 0.92, 0.64, z - 0.274, 0.112, 0.91, 0.087, -0.13)
      box(g, gold, x + side * 0.92, 0.71, z, 0.126, 0.076, 0.643)
    }
    for (let i = 0; i < 3; i++) {
      box(g, i === 1 ? '#e0b47b' : warm, x, 0.49, z + i * 0.222 - 0.187, 2.48, 0.105, 0.199)
      box(g, i === 0 ? warm : '#e9bb81', x, 0.7 + i * 0.178, z - 0.301 - i * 0.023, 2.5, 0.151, 0.082, -0.13)
    }
  }
  for (const p of park.benches) bench(town, p.x, p.z)
  const kiosk = getLandmark('stop').obstacles[3]
  bench(town, kiosk.x, kiosk.z)
  for (const side of [-1, 1]) cyl(town, green, kiosk.x + side * 1.33, 1.465, kiosk.z - 0.42, 0.068, 2.934)
  for (let i = -4; i <= 4; i++)
    box(town, i % 2 ? '#61abb4' : linen, kiosk.x + 0.348 * i, 3.02, kiosk.z, 0.351, 0.157, 1.95, 0.15)

  const rail = getLandmark('station').obstacles[0]
  const start = rail.x + rail.w / 2
  for (let i = 0; i < 34; i++) box(station, '#ba9879', start + 0.45 + i * 0.775, 0.099, rail.z, 0.29, 0.108, 2.71)
  for (const s of [-1, 1]) box(station, '#73888e', start + 13.3, 0.201, rail.z + s * 0.785, 26.6, 0.126, 0.129)
  for (const g of Object.values(zones)) batchPaint(g)
}

// Smooth, scalloped tufts have a cooler underwash and a dry-brush highlight
// on top. Share the finished geometries, but keep every tree independently
// removable by the page's follow-camera sightline test.
function crown(random, cherry) {
  const pos = [],
    rgb = [],
    indices = []
  const dye = new T.Color()
  const palette = cherry
    ? ['#bb6684', '#dc7796', '#ef93a6', '#f9abba', '#ffc7ca', '#ffe1db', '#fff1e3']
    : ['#357c72', '#478d75', '#62a175', '#87b765', '#a5cb6b', '#c4dc7c', '#ddeb99']
  function vertex(x, y, z, color) {
    pos.push(x, y, z)
    rgb.push(color.r, color.g, color.b)
    return pos.length / 3 - 1
  }
  function ringJoin(base, n) {
    for (let j = 0; j < n; j++) {
      const a = base + j,
        b = base + ((j + 1) % n)
      indices.push(a, a + n, b, b, a + n, b + n)
    }
  }
  function limb(x, y, z, u, v, w, r0, r1) {
    const base = pos.length / 3
    for (const end of [0, 1])
      for (let i = 0; i < 8; i++) {
        const a = (i * tau) / 8,
          radius = end ? r1 : r0
        dye.set(cherry ? '#906153' : '#9e7454').multiplyScalar(1.1 + 0.23 * Math.cos(a * 3))
        vertex((end ? u : x) + Math.cos(a) * radius, end ? v : y, (end ? w : z) + Math.sin(a) * radius, dye)
      }
    ringJoin(base, 8)
  }
  function tuft(x, y, z, rx, ry, rz, shade, n) {
    const start = pos.length / 3,
      twist = random() * tau
    const dark = new T.Color(palette[shade]),
      light = new T.Color(palette[shade + 2])
    const height = n / 2
    for (let i = 0; i <= height; i++) {
      const a = (Math.PI * i) / height - half,
        s = Math.sin(a),
        t = Math.cos(a)
      for (let j = 0; j < n; j++) {
        const b = (j * tau) / n
        const w = t * (1 + 0.087 * Math.sin(b * 4 + twist + 1.49 * a) + 0.055 * Math.sin(7 * b - a))
        const u = Math.cos(b) * w,
          v = Math.sin(b) * w
        dye.lerpColors(
          dark,
          light,
          T.MathUtils.clamp(0.49 + s * 0.56 - u * 0.17 + 0.11 * Math.sin(3 * b + twist) * t, 0, 1),
        )
        vertex(x + rx * u, y + ry * (s + 0.073 * t * Math.cos(5 * b + twist)), z + rz * v, dye)
      }
      if (i) ringJoin(start + (i - 1) * n, n)
    }
  }
  function floret(x, y, z, angle, tilt, radius) {
    const c = Math.cos(angle),
      s = Math.sin(angle),
      t = Math.cos(tilt),
      h = Math.sin(tilt)
    const center = vertex(x, y, z, dye.set('#e5916e'))
    const ink = pick(random, ['#fff2e9', '#fff8ef', '#ffdee7', '#e7889e'])
    // Five rounded petals, each with the small notch of a cherry blossom.
    const petal = [0.28, 0.74, 1, 0.9, 1, 0.74]
    for (let j = 0; j <= 30; j++) {
      const a = (j * tau) / 30 + angle
      const u = radius * Math.cos(a) * petal[j % 6],
        v = radius * Math.sin(a) * petal[j % 6]
      vertex(x - s * u - h * c * v, y + v * t, z + c * u - h * s * v, dye.set(ink))
      if (j) indices.push(center, center + j + 1, center + j)
    }
  }
  limb(0, 0, 0, 0.032, 1.3, -0.02, 0.195, 0.136)
  limb(0.032, 1.3, -0.02, -0.035, 2.62, 0.12, 0.142, 0.071)
  const count = cherry ? 8 : 6
  for (let j = 0; j < count; j++) {
    const a = ((j + random() * 0.29) * tau) / count
    const x = Math.cos(a),
      z = Math.sin(a)
    const distance = (cherry ? 0.975 : 0.708) * (0.78 + 0.34 * random())
    const h = (cherry ? 2.31 : 2.13) + 0.72 * random(),
      width = (cherry ? 0.79 : 0.71) + random() * 0.18
    limb(0.021, 0.82 + 0.39 * random(), 0, x * distance, h, z * distance, 0.084, 0.048)
    tuft(x * distance, h, z * distance, width, width * (cherry ? 0.91 : 1.05), width, j % 2, 12)
    for (let i = 0; i < 3; i++) {
      const b = a + (i - 1) * 1.1,
        u = Math.cos(b),
        v = Math.sin(b)
      const tint = (i + j) % 3
      const lx = x * distance + u * width * 0.7,
        lz = z * distance + v * width * 0.7
      const ly = h + (0.49 - 0.15 * i) * width
      tuft(lx, ly, lz, width * 0.44, width * 0.51, width * 0.45, tint + 1, 8)
      if (cherry) {
        for (let k = 0; k < 5; k++) {
          const theta = random() * tau,
            pitch = random() * 2.02 - 0.56
          const span = width * 0.492 * Math.cos(pitch)
          floret(
            lx + span * Math.cos(theta),
            ly + width * 0.54 * Math.sin(pitch),
            lz + span * Math.sin(theta),
            theta,
            pitch,
            0.087 + random() * 0.104,
          )
        }
      }
    }
  }
  for (let j = 0; j < 6; j++) {
    const a = (j * tau) / 5,
      r = j === 5 ? 0 : cherry ? 0.631 : 0.451
    const w = 0.56 + random() * 0.3,
      h = (cherry ? 3.08 : 3.1) + (j === 5 ? 0.46 : random() * 0.36)
    const x = r * Math.cos(a),
      z = r * Math.sin(a)
    tuft(x, h, z, w, w * (cherry ? 0.89 : 1.2), w, j === 5 ? 4 : 2 + (j % 2), 12)
    for (let i = 0; i < 3; i++) {
      const b = a + (i - 1) * 0.87
      tuft(
        x + 0.63 * w * Math.cos(b),
        h + w * (0.31 + random() * 0.31),
        z + 0.63 * w * Math.sin(b),
        0.34,
        0.342,
        0.34,
        3 + (i % 2),
        8,
      )
    }
    if (cherry)
      for (let i = 0; i < 15; i++) {
        const b = random() * tau,
          pitch = random() * 1.54
        floret(
          x + w * Math.cos(b) * Math.cos(pitch),
          h + w * 0.927 * Math.sin(pitch),
          z + w * Math.sin(b) * Math.cos(pitch),
          b,
          pitch,
          0.116 + random() * 0.087,
        )
      }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(rgb, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function palm(random) {
  const paper = folds()
  const top = 3.57
  const trunk = (t, r) =>
    Array.from({ length: 8 }, (_, i) => [
      r * Math.cos((i * tau) / 8) + 0.29 * t * t,
      top * t,
      r * Math.sin((i * tau) / 8),
    ])
  for (let i = 0; i < 14; i++) {
    const s = i / 14,
      t = (i + 1) / 14
    paper.border(trunk(s, 0.179 - 0.077 * s), trunk(t, 0.155 - 0.077 * t), i % 3 === 0 ? '#bd8b60' : '#c79769')
  }
  for (let i = 0; i < 13; i++) {
    const a = i * 2.399,
      c = Math.cos(a),
      s = Math.sin(a)
    const span = i < 8 ? 1.68 + random() * 0.49 : 0.96 + random() * 0.55
    const rise = i < 8 ? 0.36 + random() * 0.51 : 1.08 + random() * 0.29
    const mid = t => [
      0.29 + span * c * t,
      top + rise * Math.sin(t * 2.62) - 0.71 * t * t + (i < 8 ? -0.24 : 0.43) * t,
      span * s * t,
    ]
    const edge = (t, direction, notch) => {
      const [x, y, z] = mid(t)
      const w = Math.sin(t * Math.PI) * 0.34 * (notch ? 0.65 : 1)
      return [x + s * w * direction, y - w * 0.48, z - c * w * direction]
    }
    for (const side of [-1, 1]) {
      const color = side > 0 ? (i % 3 === 0 ? '#529871' : '#71ac65') : i % 2 ? '#add466' : '#98ca67'
      for (let j = 0; j < 10; j++) {
        const t = j / 10,
          next = (j + 1) / 10
        paper.quad(mid(t), edge(t, side, j % 2), edge(next, side, (j + 1) % 2), mid(next), color)
      }
    }
  }
  return paper.geometry()
}

function plantTrees(zones, random, grain) {
  const trees = []
  const palette = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide, emissive: '#282526' })
  // Keep the Lambert lighting and shadow pass used by the rest of the scene.
  // A little pigment collects along the contour of each overlapping tuft.
  palette.onBeforeCompile = shader => {
    shader.uniforms.tooth = { value: grain }
    shader.vertexShader =
      'varying vec3 leaf;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nleaf = position;')
    shader.fragmentShader =
      'uniform sampler2D tooth;\nvarying vec3 leaf;\n' +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
      vec2 at = leaf.xz + vec2(-.57,.79)*leaf.y;
      vec3 glaze = texture2D(tooth,at*.018).rgb-.5;
      vec3 dab = texture2D(tooth,at*.046+.004*glaze.xy).rgb-.5;
      float dust = texture2D(tooth,at*.203).g-.5;
      float ndv = abs(dot(normal,normalize(vViewPosition)));
      float contour = 1.-smoothstep(.0,.31,ndv+.08*dab.b);
      outgoingLight *= (1.+.18*glaze.g+.235*dab.b+.15*dust);
      outgoingLight += smoothstep(.22,.44,dab.g+.35*glaze.g)*vec3(.069,.077,.048);
      outgoingLight = mix(outgoingLight, outgoingLight*vec3(.42,.61,.64), contour*.83);
      #include <opaque_fragment>
    `,
      )
  }
  const leaf = Array.from({ length: 4 }, () => crown(random, false))
  const flower = Array.from({ length: 3 }, () => crown(random, true))
  const frond = Array.from({ length: 2 }, () => palm(random))
  function plant(g, shapes, x, z, size, name) {
    const mesh = form(g, pick(random, shapes), palette, x, 0, z, size, size, size, 0, random() * tau)
    mesh.name = name
    trees.push(mesh)
    return mesh
  }
  for (const [key, g] of Object.entries(zones)) {
    for (const { x, z } of ZONES[key].trees) {
      const ring = key === 'campus' && Math.hypot(x - plaza.x, z - plaza.z) < 13
      plant(g, leaf, x, z, (ring ? 0.79 : 0.89) + random() * 0.31, 'AvenueTree')
    }
  }
  const gate = getLandmark('school-gate')
  for (const [x, z, size] of park.cherry) {
    const tree = plant(zones.town, flower, x, z, size, 'Sakura')
    // Keep the roots on their collision points. Prune just the spreading
    // crown nearest the wisteria, including its lanterns and trailing flowers.
    const gap = Math.hypot(
      Math.max(0, Math.abs(x - gate.x) - gate.w / 2),
      Math.max(0, Math.abs(z - gate.z) - gate.d / 2),
    )
    // Preserve the X scale used by clearSightline to estimate the tree height.
    if (gap < size * 2.29 + 0.44) {
      tree.rotation.y = 0
      tree.scale.z = (gap - 0.44) / 2.29
    }
  }
  const cape = group(zones.town)
  cape.name = 'EastCape'
  for (const { x, z } of ZONES.town.palms) plant(cape, frond, x, z, 1.06 + random() * 0.39, 'Palm')
  return trees
}

function blossomDrift(town, random) {
  const petals = new T.InstancedMesh(
    new T.SphereGeometry(1, 5, 3),
    new T.MeshLambertMaterial({ color: '#ffe2e4', emissive: '#6d3946' }),
    148,
  )
  petals.name = 'FallingPetals'
  petals.instanceMatrix.setUsage(T.DynamicDrawUsage)
  petals.boundingSphere = new T.Sphere(new T.Vector3(park.x, 3, park.z), 24)
  town.add(petals)
  const starts = Array.from({ length: petals.count }, (_, i) => {
    const [x, z, size] = park.cherry[i % park.cherry.length]
    return {
      x: x + (random() - 0.5) * 4,
      z: z + (random() - 0.5) * 4,
      h: size * (2.5 + random()),
      phase: random(),
      speed: 0.111 + 0.089 * random(),
    }
  })
  const petal = new T.Object3D()
  return t => {
    starts.forEach(({ x, z, h, phase, speed }, i) => {
      const age = (speed * t + phase) % 1,
        tilt = t * 1.21 + i
      petal.position.set(x + age * 2.7 + 0.42 * Math.sin(tilt), 0.06 + h * (1 - age), z + 0.74 * Math.sin(tilt * 0.87))
      petal.scale.set(0.098, 0.014, 0.056).multiplyScalar(Math.min(1, age * 12, (1 - age) * 12))
      petal.rotation.set(tilt * 0.79, tilt * 1.87, tilt * 0.32)
      petal.updateMatrix()
      petals.setMatrixAt(i, petal.matrix)
    })
    petals.instanceMatrix.needsUpdate = true
  }
}

function flotilla(root, stock) {
  const shape = folds()
  // The mainsail and jib each fold along their own ridge. A small opening at
  // the mast keeps the two triangles readable even in a town-wide view.
  const mast = [-0.29, 3.61, 0],
    clew = [1.57, 0.63, 0],
    tack = [-0.222, 0.76, 0],
    ridge = [0.47, 0.688, 0.29]
  shape.triangle(mast, tack, ridge, '#ecfbff')
  shape.triangle(mast, ridge, clew, '#fffdf4')
  shape.triangle(mast, [-0.242, 3.64, 0], clew, '#629bb2')
  const jib = [-0.417, 3.15, 0],
    fold = [-0.83, 0.736, 0.176]
  shape.triangle(jib, [-0.432, 0.79, 0.017], fold, '#b4dbe6')
  shape.triangle(jib, fold, [-1.472, 0.66, 0], '#fafbfc')
  shape.triangle([-0.32, 3.44, 0], [-0.32, 3.75, 0], [-1.04, 3.55, 0.03], '#e59359')
  for (const side of [-1, 1]) {
    const bow = [1.75, 0.47, 0],
      stern = [-1.61, 0.465, 0]
    const a = [-1.1, 0.017, 0.22 * side],
      b = [0.96, 0.013, 0.23 * side],
      mid = [-0.19, 0.384, 0.53 * side]
    shape.triangle(stern, a, mid, '#4599b4')
    shape.triangle(b, mid, a, '#42799c')
    shape.triangle(b, bow, mid, '#74b6c0')
    shape.triangle(stern, mid, bow, '#f5cc8b')
    shape.triangle(stern, [-0.19, 0.53, 0.53 * side], mid, '#fcfbf0')
    shape.triangle(bow, [-0.19, 0.53, 0.53 * side], mid, '#fbf3e8')
    shape.quad(
      [-0.38, 0.37, -0.025 * side],
      [-0.33, 3.78, -0.025 * side],
      [-0.29, 3.78, 0.025 * side],
      [-0.295, 0.37, 0.025 * side],
      '#4c7783',
    )
  }
  const boat = shape.geometry()
  const wakes = new T.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    opacity: 0.88,
    map: texture(512, 192, (c, w, h) => {
      c.scale(w / 8, h / 3)
      c.translate(4, 1.5)
      c.lineCap = 'round'
      const shadow = c.createRadialGradient(0, 0, 0, 0, 0, 1.78)
      shadow.addColorStop(0, '#367a85a6')
      shadow.addColorStop(1, '#367a8500')
      c.scale(1.38, 0.48)
      c.fillStyle = shadow
      c.fillRect(-2, -2, 4, 4)
      c.scale(1 / 1.38, 1 / 0.48)
      c.strokeStyle = linen
      c.lineWidth = 0.065
      for (const side of [-1, 1]) {
        c.save()
        c.scale(1, side)
        c.stroke(
          new Path2D(
            'M -3.68 1.07 Q -3 .68 -2.42 .83 T-1.21 .62 M-.98 .54 Q.49 .87 1.99 .19 M.49 1 Q.98 1.06 1.47 .83',
          ),
        )
        c.restore()
      }
    }),
  })
  const sailboats = [
    [-82, -31.42, -0.19, 1.54],
    [6, -30.89, -0.29, 0.86],
    [55, -31.39, 0.22, 1.56],
    [133, 7, -0.91, 1.42],
  ].map(([x, z, angle, size]) => {
    const g = group(root, x, 0, z, angle)
    g.scale.setScalar(size)
    g.name = 'PaperSailboat'
    const hull = form(g, boat, stock)
    surface(g, wakes, -0.51, 0.023, 0, 8, 3)
    return { g, hull, x }
  })
  return t =>
    sailboats.forEach(({ g, hull, x }, i) => {
      g.position.x = x + 3.91 * Math.sin(0.092 * t + 1.94 * i)
      hull.position.y = 0.032 + 0.027 * Math.cos(1.22 * t + i)
      hull.rotation.set(0.057 * Math.cos(t * 1.04 + i), 0, 0.034 * Math.sin(t * 1.29 + i))
    })
}

// An open, unboxed cartographic key like the marginal annotations on the
// school map. Each callout grows from the pin at its own world-space anchor.
function cartouche(parent, id, caption, subtitle, x, z, west = false) {
  const anchor = west ? 748 : 36
  const map = texture(1024, 320, c => {
    const tone = '#319bb9'
    const ox = west ? 43 : 245
    c.lineCap = c.lineJoin = 'round'
    const line = new Path2D(west ? 'M748 288 H573 L504 203' : 'M36 288 L126 144 H211')
    line.moveTo(anchor + 7, 288)
    line.arc(anchor, 288, 7, 0, tau)
    function keyline(p, width = 7) {
      c.strokeStyle = '#fffdf1dc'
      c.lineWidth = width + 6
      c.stroke(p)
      c.strokeStyle = tone
      c.lineWidth = width
      c.stroke(p)
    }
    keyline(line, 6)
    c.translate(ox, 40)
    const ring = new Path2D()
    ring.arc(98, 99, 88, 0, tau)
    c.fillStyle = '#fffbecba'
    c.fill(ring)
    keyline(ring)
    c.fillStyle = tone
    if (id === 'campus') {
      c.fill(new Path2D('M23 80 L98 42 174 80 98 119 Z M54 108 L98 130 142 108 V137 Q98 162 54 137 Z'))
      c.fillRect(34, 84, 6, 44)
      c.fillRect(31, 120, 12, 16)
    } else if (id === 'town') {
      c.fill(new Path2D('M42 144 H151 V150 H42 Z M52 144 V49 H100 V144 Z M103 144 V84 L142 96 V144 Z'))
      c.fillStyle = linen
      for (const u of [62, 82, 114]) for (const y of [61, 88, 115]) if (u < 105 || y > 90) c.fillRect(u, y, 9, 16)
    } else {
      const cab = new Path2D()
      cab.roundRect(49, 41, 98, 93, 17)
      c.fill(cab)
      c.fill(new Path2D('M62 124 L42 154 H59 L75 127 Z M133 124 L154 154 H137 L120 127 Z'))
      c.fillStyle = linen
      c.fillRect(63, 61, 33, 34)
      c.fillRect(101, 61, 33, 34)
      c.fillRect(81, 48, 34, 6)
      for (const u of [66, 119]) c.fillRect(u, 112, 10, 9)
    }
    for (const [text, style, y] of [
      [caption, 'bold 96px "Microsoft YaHei", sans-serif', 100],
      [subtitle, '600 39px Georgia, serif', 159],
    ]) {
      c.font = style
      c.fillStyle = tone
      c.lineWidth = 8
      c.strokeStyle = '#fffcf0e0'
      c.strokeText(text, 215, y)
      c.fillText(text, 215, y)
    }
  })
  const pin = new T.Sprite(new T.SpriteMaterial({ map, depthWrite: false }))
  pin.name = 'AtlasLabel-' + id
  pin.center.set(anchor / 1024, 0.1)
  pin.position.set(x, 0.128, z)
  pin.scale.set(35, (35 * 320) / 1024, 1)
  // Fade annotations during the transition to the walking lens, before the
  // camera could end up behind the type or have a word fill the whole screen.
  const view = new T.Vector3()
  const viewport = new T.Vector2()
  pin.onBeforeRender = (renderer, _scene, camera) => {
    const d = -view.setFromMatrixPosition(pin.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z
    pin.material.opacity = T.MathUtils.smoothstep(d, 112, 207)
    // Allow a larger print on narrow viewports, within the west margin.
    const pixels = renderer.getSize(viewport).x
    const width = T.MathUtils.clamp((2 * 145 * d) / (pixels * camera.projectionMatrix.elements[0]), 35, 47)
    if (width !== pin.scale.x) {
      pin.scale.set(width, (width * 320) / 1024, 1)
      pin.updateMatrixWorld()
    }
  }
  parent.add(pin)
}

export function buildWatercolorTerrain() {
  const root = new T.Group()
  root.name = 'WatercolorAtlas'
  root.userData.noOutline = true
  const zoneGroups = { campus: group(root), town: group(root), station: group(root) }
  const { campus, town, station } = zoneGroups
  for (const [id, g] of Object.entries(zoneGroups)) g.name = id
  const stock = paperStock()
  const random = seeded(38477)
  const bridgeGroup = group(station)
  const grain = paperGrain()
  const paint = paintSheets(root, zoneGroups, bridgeGroup, grain)
  for (const site of LANDMARKS) pedestal(zoneGroups[site.zone], site, stock)
  furniture(zoneGroups, bridgeGroup, random)
  const trees = plantTrees(zoneGroups, random, grain)
  const petals = blossomDrift(town, random)
  const boats = flotilla(root, stock)
  cartouche(campus, 'campus', '学院区', 'SOLA  ACADEMY', -111.1, 23, true)
  cartouche(town, 'town', '海滨小镇', 'SEASIDE  TOWN', 60, 60.5)
  cartouche(station, 'station', '小镇终点站', 'TOWN  TERMINUS', 40, -65.8)
  let focus = 'overview'
  function setFocusZone(mode) {
    focus = mode
  }
  function update(t, dt, weather) {
    paint(t, 1 - Math.exp(-dt * 2.65), weather, focus)
    boats(t)
    petals(t)
  }
  update(0, 0, 'sun')
  return { root, zoneGroups, trees, update, setFocusZone, meta: SCHEME_META }
}
