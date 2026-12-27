import { CatmullRomCurve3, Vector3 } from 'three'

import { district, plots, trackPoint } from './district.js'

// Metres, north is -Z. Roads use [x, z, altitude] in world space.
const start = trackPoint(0)
const { gate, avenue } = district
export const WIDTH = 1200
export const DEPTH = 900
export const SEA = [0, 1.8]
export const pierDeck = { x: 808, start: 526, width: 5.2, n: 25, step: 1.82, y: 3.23 }
export const clamp = (x, a, b) => Math.min(Math.max(x, a), b)
export const mix = (a, b, t) => a + (b - a) * t
export const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
export const nodes = {
  plaza: [414, avenue, 15],
  academic: [plots['teaching-building'].x + 11, 435, 15],
  field: [start.x, start.z, 15],
  club: [plots.club.x, 484, 15],
  town: [622, avenue, 8],
  station: [622, 311, 9],
  pier: [804, 525, 3.1],
  light: [1014, 274, 30],
  wind: [787, 213, 63],
  old: [332, 275, 54],
  stars: [158, 163, 113],
  pine: [96, 405, 54],
  mill: [235, 586, 7],
  fruit: [425, 713, 19],
  fields: [555, 598, 24],
  home: [plots.home.x, 496, 8],
  shop: [plots.shop.x, 534, 15],
  hall: [plots.rehearsal.x, 420, 8],
  cafe: [plots.restaurant.x, 408, 8],
  museum: [plots.museum.x, 492, 8],
  gate: [gate, avenue, 11.5],
  shoal: [940, 459, 0.86],
  fork: [690, 286, 30],
  pass: [538, 161, 85],
  lamp: [1045, 245, 36],
}

export const places = [
  ['plaza', '学院广场', '樱花大道', 'gate', true],
  ['academic', '学院教学楼', '钟楼前庭', 'plaza'],
  ['field', '学院操场', '400 米跑道', 'academic'],
  ['town', '海滨小镇', '河畔商街', 'cafe'],
  ['home', '阿布家', '花圃小院', 'town'],
  ['cafe', '家庭餐厅', '橙白雨棚', 'hall'],
  ['hall', '排练室', '小镇东街', 'pier'],
  ['museum', '小镇博物馆', '临海大道', 'town'],
  ['station', '跨河车站', '环湾铁路', 'town', true],
  ['pier', '海风栈桥', '近岸浅滩', 'shoal', true],
  ['light', '海岬灯塔', '东海尽头', 'lamp', true],
  ['wind', '风崖', '北岸山道', 'town'],
  ['old', '旧校舍', '西山林场', 'stars', true],
  ['stars', '山顶观测台', '西山之巅', 'town'],
  ['pine', '松林营地', '西山溪谷', 'mill'],
  ['mill', '水车坊', '镜湖东岸', 'fruit'],
  ['fruit', '香柠园', '南坡果园', 'fields', true],
  ['fields', '南坡梯田', '灌溉水渠', 'home'],
  ['shop', '学院商店', '操场旁', 'plaza'],
  ['club', '社团活动中心', '社团庭院', 'plaza'],
  ['gate', '学院校门', '放学路', 'town'],
  ['shoal', '潮间石滩', '低潮小径', 'light'],
  ['fork', '林间岔口', '北岸绿道', 'wind'],
  ['pass', '北岭垭口', '山脊步道', 'town'],
].map(([id, name, region, face, beacon = false]) => {
  const [x, z, y] = nodes[id],
    [fx, fz] = nodes[face]
  // Look at the landmark from the approach rather than framing a wall behind it.
  const [tx, tz, pitch] = {
    stars: [455, 422, 0.333],
    academic: [463, 385, -0.35],
    field: [372, 459, 0.17],
    club: [479, 462, -0.255],
    museum: [731, 466, -0.235],
    light: [1052, 235, -0.058],
    mill: [222, 576, 0.01],
    old: [328, 258, 0.015],
    station: [622, 299, 0.075],
    home: [596, 479, -0.175],
    fields: [446, 648, 0.27],
    fruit: [369, 698, 0.17],
    pine: [106, 404, 0.21],
    cafe: [666, 386, -0.145],
    shop: [466, 515, -0.11],
    hall: [731, 382, -0.23],
    pier: [920, 468, 0.175],
    shoal: [1014, 274, 0.125],
    wind: [576, 440, 0.3],
  }[id] ?? [fx, fz, 0.205]
  return { id, name, region, x, z, y, yaw: Math.atan2(x - tx, z - tz), pitch, beacon }
})
export const site = Object.fromEntries(places.map(p => [p.id, p]))
export const bridges = [
  { x: 622, z: 336, half: 18, width: 12, y: 9 },
  { x: 414, z: 336, half: 18, width: 10, y: 15 },
]

// A continuous road network. The terrain, map, collision tests and optional
// self-guided tour all read these same samples.
function road(from, to, width, controls = [], tidal = false) {
  const guide = [nodes[from], ...controls, nodes[to]].map(([x, z, y]) => new Vector3(x, y, z))
  const curve = new CatmullRomCurve3(guide)
  const samples = curve.getSpacedPoints(Math.max(8, Math.ceil(curve.getLength() / 1.25)))
  samples[0].copy(guide[0])
  samples.at(-1).copy(guide.at(-1))
  return { from, to, width, samples, tidal }
}
export const roads = [
  road('plaza', 'gate', 12, [
    [470, 422, 15],
    [510, 422, 15],
    [521, 422, 15],
  ]),
  road('gate', 'town', 12, [
    [577, 422, 8],
    [596, 422, 8],
  ]),
  road('town', 'cafe', 8, [[644, 410, 8]]),
  road('cafe', 'hall', 8, [[696, 408, 8]]),
  road('hall', 'pier', 7, [
    [753, 420, 8],
    [765, 432, 8],
    [766, 475, 8],
    [776, 508, 6.5],
    [790, 522, 3.7],
  ]),
  road(
    'pier',
    'shoal',
    5,
    [
      [825, 527, 2.8],
      [849, 525, 1.05],
      [873, 516, 0.9],
      [904, 477, 0.79],
    ],
    true,
  ),
  road(
    'shoal',
    'light',
    4.8,
    [
      [975, 449, 0.8],
      [1007, 424, 0.8],
      [996, 375, 0.92],
      [1006, 346, 3.8],
      [1036, 324, 12],
      [1042, 294, 19],
      [1031, 278, 26],
    ],
    true,
  ),
  road('light', 'wind', 6, [
    [980, 245, 34],
    [942, 244, 37],
    [917, 203, 46],
    [874, 174, 48],
    [841, 170, 49],
    [811, 185, 54],
  ]),
  road('light', 'lamp', 4, [[1033, 267, 31]]),
  road('wind', 'fork', 6, [
    [766, 241, 55],
    [728, 251, 44],
    [719, 273, 36],
  ]),
  road('fork', 'station', 7, [
    [700, 300, 23],
    [684, 316, 15],
    [661, 314, 9],
    [640, 311, 9],
  ]),
  road('station', 'town', 9, [
    [622, 318, 9],
    [622, 354, 9],
    [622, 371, 8],
    [622, 400, 8],
  ]),
  road('wind', 'pass', 4.6, [
    [751, 167, 75],
    [693, 163, 79],
    [661, 136, 88],
    [620, 142, 89],
  ]),
  road('pass', 'old', 5, [
    [475, 167, 76],
    [415, 184, 66],
    [381, 234, 61],
  ]),
  road('old', 'stars', 5, [
    [303, 278, 62],
    [247, 270, 75],
    [217, 253, 80],
    [202, 219, 86],
    [236, 185, 95],
    [212, 161, 101],
  ]),
  road('stars', 'pine', 4.7, [
    [130, 176, 111],
    [91, 237, 99],
    [119, 273, 91],
    [114, 308, 82],
    [72, 341, 73],
    [75, 378, 62],
  ]),
  road('pine', 'mill', 5, [
    [110, 445, 43],
    [158, 468, 31],
    [202, 476, 24],
    [225, 500, 17],
    [236, 537, 13],
    [248, 561, 10],
    [249, 579, 8.5],
  ]),
  road('mill', 'fruit', 6, [
    [264, 619, 9],
    [314, 634, 13],
    [336, 657, 16],
    [324, 692, 18],
    [368, 730, 21],
  ]),
  road('fruit', 'fields', 6, [
    [428, 699, 18],
    [453, 691, 17],
    [524, 693, 17],
    [559, 653, 21],
  ]),
  road('fields', 'home', 6, [
    [552, 574, 16],
    [558, 553, 10.5],
    [561, 512, 9],
    [575, 496, 8],
  ]),
  road('home', 'town', 7, [
    [616, 495, 8],
    [622, 483, 8],
    [622, 448, 8],
  ]),
  road('plaza', 'old', 8, [
    [414, 370, 15],
    [414, 354, 15],
    [414, 318, 15],
    [395, 303, 25],
    [369, 290, 38],
  ]),
  road('plaza', 'shop', 6, [
    [441, 429, 15],
    [448, 449, 15],
    [448, 516, 15],
    [451, 531, 15],
  ]),
  road('shop', 'mill', 5.5, [
    [451, 547, 15],
    [414, 557, 15],
    [333, 560, 14],
    [286, 573, 10],
  ]),
  road('shop', 'fields', 6, [
    [507, 535, 15],
    [536, 549, 13.7],
    [547, 577, 18],
  ]),
  road('fields', 'pier', 5, [
    [608, 600, 17],
    [665, 588, 12],
    [724, 565, 9],
    [759, 552, 7],
    [787, 536, 4],
  ]),
  road('town', 'hall', 9, [
    [681, 422, 8],
    [713, 420, 8],
  ]),
  road('gate', 'academic', 5, [[518, 434, 15]]),
  road('academic', 'plaza', 5, [[435, 435, 15]]),
  road('old', 'fork', 4.6, [
    [406, 249, 43],
    [478, 241, 40],
    [553, 241, 33],
    [629, 251, 27],
  ]),
]
// Secondary promenades leave the oval via its ends, never across the infield.
export const streets = [
  [
    [253, 422],
    [414, 422],
  ],
  [
    [253, 547],
    [253, 403],
    [519, 403],
    [519, 484],
    [448, 484],
  ],
  [
    [292, 394],
    [292, 403],
  ],
  [
    [365, 395],
    [365, 403],
  ],
  [
    [463, 396],
    [463, 435],
  ],
  [
    [330, 403],
    [330, 422],
    [330, 440],
  ],
  [
    [397, 422],
    [397, 440],
  ],
  [
    [414, 422],
    [414, 440],
  ],
  [
    [263, 487],
    [253, 487],
  ],
  [
    [439, 487],
    [448, 487],
  ],
  [
    [253, 547],
    [451, 547],
  ],
  [
    [479, 474],
    [479, 484],
    [479, 495],
    [448, 495],
  ],
  [
    [518, 484],
    [526, 495],
    [526, 541],
  ],
  [
    [466, 523],
    [466, 534],
  ],
  [
    [506, 525],
    [506, 535],
  ],
  [
    [560, 422],
    [560, 402],
    [622, 402],
  ],
  [
    [591, 394],
    [591, 402],
  ],
  [
    [591, 402],
    [591, 422],
    [591, 443],
    [621, 443],
  ],
  [
    [622, 444],
    [687, 444],
    [763, 444],
  ],
  [
    [666, 396],
    [666, 422],
    [666, 444],
  ],
  [
    [731, 396],
    [731, 422],
    [731, 444],
  ],
  [
    [560, 422],
    [560, 496],
  ],
  [
    [596, 487],
    [596, 496],
  ],
  [
    [622, 496],
    [654, 496],
    [695, 492],
    [731, 492],
    [766, 492],
  ],
  [
    [655, 468],
    [655, 496],
  ],
  [
    [692, 467],
    [692, 492],
  ],
  [
    [731, 479],
    [731, 492],
  ],
  [
    [706, 422],
    [706, 505],
    [710, 552],
  ],
  [
    [588, 496],
    [588, 521],
  ],
  [
    [634, 496],
    [634, 521],
  ],
  [
    [677, 494],
    [677, 521.5],
  ],
  [
    [727, 492],
    [727, 521],
  ],
  [
    [568, 509],
    [765, 509],
    [765, 553],
  ],
  [
    [594, 311],
    [648, 311],
  ],
]
export const loop = [
  'plaza',
  'gate',
  'town',
  'cafe',
  'hall',
  'pier',
  'shoal',
  'light',
  'wind',
  'pass',
  'old',
  'stars',
  'pine',
  'mill',
  'fruit',
  'fields',
  'home',
  'town',
  'gate',
  'academic',
  'plaza',
]
const highLoop = [
  'plaza',
  'gate',
  'town',
  'cafe',
  'hall',
  'pier',
  'fields',
  'home',
  'town',
  'station',
  'fork',
  'wind',
  'light',
  'wind',
  'pass',
  'old',
  'stars',
  'pine',
  'mill',
  'fruit',
  'fields',
  'shop',
  'plaza',
]
export function makeTour(high = false) {
  const route = high ? highLoop : loop
  const points = [],
    stops = []
  let length = 0
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1],
      b = route[i]
    const segment = roads.find(r => (r.from === a && r.to === b) || (r.from === b && r.to === a))
    const samples = segment.from === a ? segment.samples : segment.samples.slice().reverse()
    for (const p of samples) {
      const d = points.length ? distance(points.at(-1), p) : 0
      if (points.length && d < 0.001) continue
      length += d
      points.push({ x: p.x, z: p.z, d: length })
    }
    stops.push({ name: site[b].name, id: b, d: length })
  }
  function at(d) {
    const t = ((d % length) + length) % length
    let lo = 0,
      hi = points.length - 1
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1
      if (points[m].d > t) hi = m
      else lo = m
    }
    const a = points[lo],
      b = points[hi],
      f = (t - a.d) / (b.d - a.d)
    return { x: mix(a.x, b.x, f), z: mix(a.z, b.z, f) }
  }
  return { points, length, stops, at }
}
