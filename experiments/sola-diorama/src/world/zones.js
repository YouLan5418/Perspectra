// World-space metres. Positive Z points toward the front of each diorama.
export const WORLD_BOUNDS = { left: -124, right: 124, back: -62, front: 62 }
const point = (x, z) => ({ x, z })
const rect = (x, z, w, d) => ({ x, z, w, d })

// Only the bridge overlaps the two riverfront floors. Its ends extend onto both quays.
export const RIVER = {
  left: WORLD_BOUNDS.left,
  right: WORLD_BOUNDS.right,
  back: -37,
  front: -26,
  bridgeX: 22,
  bridgeWidth: 7.6,
  bridgeLength: 14,
}
const bridgeZ = (RIVER.back + RIVER.front) / 2
const plaza = point(-58, 12)
const avenueZ = plaza.z
// Planting positions also define the walkable gaps between the trunks.
const row = (x, z, count, dx, dz) => Array.from({ length: count }, (_, i) => point(x + i * dx, z + i * dz))
export const ZONES = {
  campus: {
    id: 'campus',
    name: '第二索拉学院',
    subtitle: '钟楼、社团与放学后的操场',
    bounds: { left: -118, right: -4, back: RIVER.front, front: 56 },
    center: point(-61, 15),
    spawn: point(plaza.x - 2.43, plaza.z + 5.1),
    accentColor: '#348984',
    deckColor: '#aad6a7',
    trees: [
      ...Array.from({ length: 12 }, (_, i) => {
        // Keep the southern approach open for the low arrival camera.
        const a = ((i + 0.5) * Math.PI) / 6 + (i === 2 ? -0.206 : i === 3 ? 0.206 : 0)
        return point(plaza.x + 12.55 * Math.cos(a), plaza.z + 12.55 * Math.sin(a))
      }),
      ...row(-112, -16, 9, 0, 8),
      ...row(-83, -19, 4, 0, 7),
      ...row(-83, 20, 5, 0, 7),
      ...row(-35, -19, 4, 0, 7),
      ...row(-35, 20, 5, 0, 7),
      ...row(-21, 23, 4, 0, 8),
      ...row(-103, 18, 3, 7, 0),
      ...row(-28, 18, 3, 7, 0),
    ],
  },
  town: {
    id: 'town',
    name: '海滨小镇与樱花苑',
    subtitle: '沿着街灯，走过餐厅与樱花树',
    bounds: { left: -4, right: 118, back: -32, front: 48 },
    center: point(57, 8),
    spawn: point(RIVER.bridgeX, avenueZ),
    accentColor: '#d57578',
    deckColor: '#edd3aa',
    circles: [point(RIVER.bridgeX, -18.8), point(RIVER.bridgeX, avenueZ)],
    park: {
      x: 69,
      z: 16,
      rx: 18,
      rz: 11,
      cherry: [
        [55.6, 7.25, 1.36],
        [61, 8, 1.69],
        [66.5, 6.8, 1.18],
        [73, 7.6, 1.52],
        [78.5, 9, 1.31],
        [83.5, 12.2, 1.61],
        [85, 17.8, 1.24],
        [79.7, 22.9, 1.46],
        [75, 24.5, 1.15],
        [68.5, 25.2, 1.64],
        [62, 24.8, 1.25],
        [56.2, 22.4, 1.5],
        [72.25, 12.9, 1.36],
        [74, 19.9, 1.03],
      ],
      benches: [point(69.5, 13.4), point(63.5, 22.7), point(79.5, 13), point(78, 21.1)],
    },
    palms: [...row(110, -19, 3, 1.1, 6), ...row(113, 6, 6, -0.45, 7.2)],
    trees: [
      ...row(4, -16, 4, 0, 7),
      ...row(14.4, -10, 3, 0, 7.1),
      ...row(29.6, -10, 3, 0, 7.1),
      ...row(4, 21, 3, 0, 6),
      ...row(14.2, 21, 4, 0.45, 6.9),
      ...row(32.4, 19.3, 4, 6.2, 0),
      ...row(33, 44, 8, 7, 0),
      ...row(54, -11, 3, 0, 6),
      ...row(89, -12, 3, 0, 6),
      ...row(94, 14, 3, 0, 5),
    ],
  },
  station: {
    id: 'station',
    name: '跨河终点站',
    subtitle: '铁轨的尽头，故事的起点',
    bounds: { left: -4, right: 66, back: -62, front: RIVER.front },
    center: point(31, -44),
    spawn: point(RIVER.bridgeX, -40.5),
    accentColor: '#547da2',
    deckColor: '#c3d9cf',
    trees: [...row(0, -42.5, 2, 5, 0), ...row(43, -42.5, 4, 6.2, 0), ...row(40, -59, 4, 6.2, 0)],
  },
}
export const ZONE_LIST = Object.values(ZONES)

export const CONNECTORS = [
  {
    id: 'avenue',
    name: '中轴大道过街口',
    fromZone: 'campus',
    toZone: 'town',
    from: point(ZONES.campus.bounds.right, avenueZ),
    to: point(ZONES.town.bounds.left, avenueZ),
    width: 11,
  },
  {
    id: 'bridge',
    name: '跨河大桥',
    fromZone: 'town',
    toZone: 'station',
    from: point(RIVER.bridgeX, bridgeZ),
    to: point(RIVER.bridgeX, bridgeZ),
    south: point(RIVER.bridgeX, bridgeZ + RIVER.bridgeLength / 2),
    north: point(RIVER.bridgeX, bridgeZ - RIVER.bridgeLength / 2),
    width: RIVER.bridgeWidth,
  },
]

const rooms = {
  home: '阿布家客厅',
  restaurant: '千咲家的家庭餐厅',
  rehearsal: '管弦乐排练室',
  class: '三年级文科教室',
  council: '学生理事会室',
  club: '社团活动中心',
  shop: '学院商店',
  museum: '小镇博物馆展厅',
}
function site(id, name, atlasName, zone, slotId, footprint, h, colors, summary, openArea) {
  const { x, z, d } = footprint
  const room = id === 'teaching-building' ? 'council' : id
  const [roofColor, wallColor, accentColor] = colors
  // Door is the walkable doorstep, not the centre of the wall.
  const step = openArea?.step ?? z + d / 2 + 0.85
  return {
    id,
    locationId: 'location:' + id,
    name,
    atlasName,
    zone,
    ...footprint,
    h,
    blocksWalk: !openArea,
    obstacles: openArea?.obstacles ?? [footprint],
    door: point(x, step),
    approach: point(x, step + 1),
    facing: 0,
    slotId,
    interiorId: rooms[room] ? 'interior:' + room : null,
    beaconId: 'beacon:' + id,
    roofColor,
    wallColor,
    accentColor,
    summary,
  }
}

// atlas.js labels are intentionally distinct from the world pack's location names.
export const LANDMARKS = [
  site(
    'plaza',
    '中央广场',
    '中央广场',
    'campus',
    'bldg_plaza',
    rect(plaza.x, plaza.z, 18, 18),
    6.6,
    ['#8ac9c3', '#fff5d7', '#e5ae4e'],
    '环形广场中央，共鸣中枢照亮学院的四条林荫大道。',
    {
      step: plaza.z + 2.65,
      obstacles: [-1, 1].flatMap(side => [
        rect(plaza.x + side * 5.3, plaza.z - 4.35, 4.96, 4.5),
        rect(plaza.x + side * 5.4, plaza.z + 3.85, 4.3, 2.2),
        rect(plaza.x + side * 7.45, plaza.z + 0.6, 0.7, 0.7),
      ]),
    },
  ),
  site(
    'teaching-building',
    '学院教学楼',
    '学生理事会',
    'campus',
    'bldg_teaching',
    rect(-96, -17.5, 18, 9.3),
    10.5,
    ['#507d91', '#ffebca', '#e5a459'],
    '钟楼下是教学楼正门，学生理事会室就在楼内。',
  ),
  site(
    'science-classroom',
    '理科教室',
    '理科教室',
    'campus',
    'bldg_science',
    rect(-58, -17.5, 14.6, 8.5),
    8.8,
    ['#4b9297', '#f7f2d9', '#76bfd1'],
    '朝南的实验台能望见广场的圆环。',
  ),
  site(
    'class',
    '三年级教室',
    '文科教室',
    'campus',
    'bldg_class',
    rect(-21.5, -17.5, 13, 8.3),
    6.8,
    ['#6785ac', '#fff0d4', '#e1a462'],
    '窗边的一排幼苗陪三年级学生上课。',
  ),
  site(
    'outreach-center',
    '外事联络中心',
    '外事联络中心',
    'campus',
    'bldg_outreach',
    rect(-21.5, 2, 11.4, 7.5),
    10.4,
    ['#ce8071', '#ffefd9', '#72bba8'],
    '连接学院与小镇的联络窗口。',
  ),
  site(
    'club',
    '社团活动中心',
    '社团联合',
    'campus',
    'bldg_club',
    rect(-96, 2, 14.4, 8.2),
    6.55,
    ['#b27070', '#fff1cc', '#61b4a6'],
    '招新海报贴满了社团联合的公告栏。',
  ),
  site(
    'shop',
    '学院商店',
    '学院商店',
    'campus',
    'bldg_shop',
    rect(-96, 39, 10.8, 7.2),
    5.05,
    ['#d67991', '#fff2d2', '#edba64'],
    '洛可可看店的小铺，放学后来挑点心吧。',
  ),
  site(
    'field',
    '学院操场',
    '操场',
    'campus',
    'bldg_field',
    rect(-56, 42, 32, 18),
    6.3,
    ['#ce8769', '#94c985', '#fff2c8'],
    '沿着跑道散步，或在看台边等朋友。',
    {
      step: 49.4,
      obstacles: [rect(-56, 34.4, 18, 2.1), rect(-69.65, 42.7, 0.9, 3.7), rect(-42.35, 42.7, 0.9, 3.7)],
    },
  ),
  site(
    'restaurant',
    '千咲家的家庭餐厅',
    '家庭餐厅',
    'town',
    'bldg_restaurant',
    rect(40, -7.4, 13.1, 7.4),
    6,
    ['#c85d4e', '#ffedcc', '#f4b84f'],
    '临河的家庭餐厅，热锅旁放着体验反馈单。',
  ),
  site(
    'rehearsal',
    '管弦乐排练室',
    '礼堂',
    'town',
    'bldg_rehearsal',
    rect(71, -7.5, 15.5, 9),
    9.5,
    ['#786994', '#ffefda', '#d8a94f'],
    '隔着礼堂的窗户，偶尔能听见合奏声。',
  ),
  site(
    'home',
    '阿布家',
    '家',
    'town',
    'bldg_home',
    rect(40, 31, 12.4, 9.2),
    7,
    ['#b97458', '#fff0d3', '#7cb6a3'],
    '樱花树下亮着暖灯的家。',
  ),
  site(
    'school-gate',
    '学院校门',
    '街道',
    'town',
    'bldg_gate',
    rect(60, 14, 12.6, 3.6),
    6.66,
    ['#49827c', '#fff0cb', '#e5af59'],
    '花坛与门柱之间是宽阔的通学路。',
    {
      step: 15.35,
      obstacles: [
        rect(54.6, 14, 1.8, 3.6),
        rect(65.4, 14, 1.8, 3.6),
        rect(63.7, 13.56, 1.47, 1.2),
        rect(56.2, 13.58, 1.41, 0.19),
      ],
    },
  ),
  site(
    'stop',
    '通学巴士站',
    '海滨',
    'town',
    'bldg_stop',
    rect(103, -1, 8.4, 4.2),
    4,
    ['#498d9e', '#f8eed6', '#e79b56'],
    '海风穿过候车亭，沿路就是老钟表铺。',
    {
      step: 0.45,
      obstacles: [
        rect(100.81, -2.22, 2.76, 1.29),
        rect(104.44, -2.72, 5.1, 0.18),
        rect(104.4, -0.35, 1.25, 1.5),
        rect(96.4, -2.38, 2.9, 1.14),
        rect(98.68, -1.5, 0.15, 0.15),
      ],
    },
  ),
  site(
    'museum',
    '小镇博物馆',
    '小镇博物馆',
    'town',
    'bldg_museum',
    rect(92, 32, 15.6, 10.5),
    11,
    ['#587298', '#fff4dd', '#d5a65e'],
    '展厅里留着老街和学院的旧日照片。',
  ),
  site(
    'road',
    '校门外的归途',
    '校门外的归途',
    'town',
    'prop_road',
    rect(8, 39.5, 10.8, 5.4),
    4.45,
    ['#b89075', '#e9cd9f', '#ed9e96'],
    '放学后绕过樱花树，沿这条小径回家。',
    {
      step: 39.5,
      obstacles: [rect(8, 37.94, 2.85, 0.86), rect(8, 43.91, 10.47, 0.32)],
    },
  ),
  site(
    'station',
    '小镇终点站',
    '小镇终点站',
    'station',
    'bldg_station',
    rect(RIVER.bridgeX, -50.5, 32, 15),
    7.8,
    ['#636e92', '#ffedcf', '#e5a052'],
    '列车停在河对岸，穿过站台就能走上大桥。',
    {
      step: -45.7,
      obstacles: [
        rect(RIVER.bridgeX, -52.5, 32, 4.9),
        rect(RIVER.bridgeX - 10.5, -44.5, 4.5, 1.77),
        rect(RIVER.bridgeX + 6.2, -44.6, 0.35, 0.24),
        rect(RIVER.bridgeX + 12.2, -44.65, 4.1, 0.41),
        ...[-57.5, -46.7].flatMap(z => row(RIVER.bridgeX - 15.75, z, 6, 6.3, 0).map(p => rect(p.x, z, 0.39, 0.39))),
      ],
    },
  ),
]

export const BEACONS = LANDMARKS.map(site => {
  const nexus = site.id === 'plaza'
  const x = nexus ? site.x : site.x - (site.id === 'station' ? 4.9 : 3.2)
  const z = nexus ? site.z : site.door.z + (site.blocksWalk ? 0.5 : 0.85)
  const landPos = nexus ? point(x + 1.65, z + 1.95) : site.id === 'road' ? point(x + 1.3, z) : point(x, z + 1.55)
  return {
    id: site.beaconId,
    locationId: site.locationId,
    landmarkId: site.id,
    name: site.name + (nexus ? ' · 共鸣中枢' : ' · 共鸣信标'),
    zone: site.zone,
    kind: nexus ? 'nexus' : 'beacon',
    x,
    z,
    landPos,
    slotId: nexus ? 'prop_beacon_nexus' : 'prop_beacon_small',
  }
})

export const getZone = id => ZONES[id]
export const getLandmark = id => LANDMARKS.find(l => l.id === id || l.locationId === id)
export const getBeacon = id => BEACONS.find(b => b.id === id || b.locationId === id || b.landmarkId === id)
export const listZoneLandmarks = id => LANDMARKS.filter(l => l.zone === id)
export const listZoneBeacons = id => BEACONS.filter(b => b.zone === id)

// Furniture footprints and points of interest share a centre. Aim is the free standing position.
function furniture(id, label, x, z, w, d, aimX = x, aimZ = z + d / 2 + 0.95) {
  return { obstacle: { ...rect(x, z, w, d), label }, spot: { id, label, x, z, aim: point(aimX, aimZ) } }
}
function room(key, colors, fixtures) {
  const id = 'interior:' + key
  const site = LANDMARKS.find(l => l.interiorId === id)
  const [floor, wall, trim, accent, windowSky] = colors
  return {
    id,
    locationId: site.locationId,
    landmarkId: site.id,
    name: rooms[key],
    slotId: 'interior_' + key,
    returnZone: site.zone,
    returnPos: { ...site.approach },
    width: 16,
    depth: 11,
    bounds: { left: -7.4, right: 7.4, back: -4.8, front: 4.8 },
    spawn: point(0, 3.7),
    exitDoor: point(0, 4.9),
    obstacles: fixtures.map(f => f.obstacle),
    spots: fixtures.map(f => f.spot),
    palette: { floor, wall, trim, accent, windowSky },
  }
}
export const INTERIORS = [
  room(
    'home',
    ['#e1b281', '#ffefce', '#946245', '#d97962', '#bae4ef'],
    [
      furniture('sofa', '客厅沙发', -4, -2.6, 4.6, 1.7),
      furniture('table', '茶几', -4, 0.5, 2.8, 1.4),
      furniture('shelf', '相册架', 1.2, -3.9, 3.5, 1.1),
      furniture('desk', '书桌', 5, -1.4, 3, 1.7),
    ],
  ),
  room(
    'restaurant',
    ['#e6c195', '#fff0d5', '#924f41', '#cd5545', '#ffe0ab'],
    [
      furniture('counter', '点餐台', 0, -3.2, 8, 1.6),
      furniture('hotpot', '火锅桌', -4.6, 0.6, 3, 2.5),
      furniture('booth', '窗边卡座', 4.6, 0.6, 3, 2.5),
    ],
  ),
  room(
    'rehearsal',
    ['#c6976c', '#f9e5cd', '#604863', '#9c5668', '#c7d6fc'],
    [
      furniture('piano', '三角钢琴', -4.6, -2, 3.6, 3),
      furniture('stand', '指挥谱架', 0, -1.8, 1.4, 1),
      furniture('drums', '定音鼓', 4.7, -2.5, 3, 2),
      furniture('case', '乐器箱', 5, 1.5, 2.6, 1.2),
    ],
  ),
  room(
    'class',
    ['#dcc29b', '#fff8e5', '#678c80', '#3e8175', '#ace0f9'],
    [
      furniture('board', '黑板与讲台', 0, -3.4, 4, 1.5),
      furniture('left-desks', '窗边课桌', -3.5, 0.3, 4.2, 3.3),
      furniture('right-desks', '走廊侧课桌', 3.5, 0.3, 4.2, 3.3),
      furniture('plants', '窗台幼苗', -6, -3.7, 2, 1),
    ],
  ),
  room(
    'council',
    ['#c89c79', '#faead3', '#795142', '#927253', '#c6e1ec'],
    [
      furniture('desk', '会长办公桌', 0, -3, 4.8, 1.6),
      furniture('chess', '棋桌', -4.4, 0.6, 2.7, 2),
      furniture('coffee', '手冲咖啡台', 5.4, -2.8, 2.8, 1.6),
      furniture('files', '档案柜', 6, 1.2, 1.6, 2.6, 4.2, 1.2),
    ],
  ),
  room(
    'club',
    ['#e0bc92', '#fff0db', '#618481', '#de8465', '#ace0e6'],
    [
      furniture('board', '招新公告栏', 0, -4, 5.6, 0.8),
      furniture('table', '社团长桌', -2.5, 0, 5.6, 2.6),
      furniture('boxes', '活动道具箱', 5, -1.8, 3, 2.6),
    ],
  ),
  room(
    'shop',
    ['#f2d8b5', '#fff4db', '#ad735f', '#db7996', '#ffe6ac'],
    [
      furniture('counter', '收银柜台', 0, -3, 5.8, 1.6),
      furniture('bread', '糕点架', -4.6, 0.5, 2.4, 3.6, -2.4, 0.5),
      furniture('drinks', '饮品柜', 4.6, 0.5, 2.4, 3.6, 2.4, 0.5),
    ],
  ),
  room(
    'museum',
    ['#d5c8b9', '#faf3e2', '#536986', '#c29a53', '#c0dcf5'],
    [
      furniture('model', '小镇沙盘', 0, -0.4, 4.8, 2.8),
      furniture('photos', '老街照片墙', 0, -4.2, 6, 0.6, 0, -2.9),
      furniture('history', '校史展柜', -5.4, -1, 2, 3),
      furniture('rail', '旧车站展柜', 5.4, -1, 2, 3),
    ],
  ),
]
export const INTERIOR_BY_ID = Object.fromEntries(INTERIORS.map(i => [i.id, i]))
export const getInterior = id => INTERIOR_BY_ID[id] ?? INTERIORS.find(i => i.locationId === id || i.landmarkId === id)
