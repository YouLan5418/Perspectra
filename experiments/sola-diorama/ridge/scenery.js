import * as T from 'three'
import { seeded } from '../src/core/craft.js'
import { LANDMARKS } from '../src/world/zones.js'
import { bridges, places, roads, WIDTH, DEPTH, pierDeck } from './region.js'
import { district, inDistrict, pitch, plots } from './district.js'
import { useClay } from './land.js'
import { venues } from './venues.js'
import { buildHouse } from './houses.js'

const milk = '#fff9e9',
  chalk = '#ecefe9',
  stone = '#c8cecb',
  silver = '#a7babb',
  slate = '#587583',
  teal = '#5d9d9a',
  coral = '#d78663',
  honey = '#e4b26c',
  glass = '#9cbfc6',
  wood = '#ba9974'
const green = ['#6b9982', '#8eb69a', '#78a38d', '#a7c29d', '#92b9a0']
// Fixed landmarks use the same footprints for the visual masses and collisions.
// All static blocks are instanced in regional batches, including the tree belts.
export function buildScenery(scene, g, walk, clay, town = scene) {
  const { height: H } = g
  const random = seeded(4273)
  const pick = list => list[Math.floor(random() * list.length)]
  const shapes = {
    block: new T.BoxGeometry(),
    pole: new T.CylinderGeometry(0.5, 0.5, 1, 10),
    roof: new T.CylinderGeometry(0.32, 0.5, 1, 4, 1, false, Math.PI / 4).scale(Math.SQRT2, 1, Math.SQRT2),
    cone: new T.ConeGeometry(0.5, 1, 8),
    round: new T.DodecahedronGeometry(0.5, 0),
    dome: new T.SphereGeometry(0.5, 16, 10),
    gem: new T.OctahedronGeometry(0.5),
  }
  const batches = new Map(),
    transform = new T.Object3D(),
    c = new T.Color()
  const mat = new T.MeshLambertMaterial({ flatShading: true })
  useClay(mat, clay)
  const buildings = [],
    trees = []
  function add(kind, x, y, z, w, h, d, color, yaw = 0, tilt = 0) {
    const key = kind + '-' + Math.floor(x / 300) + '-' + Math.floor(z / 300)
    if (!batches.has(key)) batches.set(key, { shape: shapes[kind], objects: [] })
    transform.position.set(x, y + h / 2, z)
    transform.scale.set(w, h, d)
    transform.rotation.set(0, yaw, tilt, 'YXZ')
    transform.updateMatrix()
    batches.get(key).objects.push({ matrix: transform.matrix.clone(), color })
  }
  const box = (...args) => add('block', ...args)
  function post(x, y, z, w, h, color) {
    add('pole', x, y, z, w, h, w, color)
  }
  function block(x, y, z, w, h, d, color) {
    box(x, y, z, w, h, d, color)
    walk.solid(x, z, w, d, y, y + h)
  }
  function base(x, z, w, d) {
    let lo = H(x, z),
      hi = lo
    for (const i of [-0.5, 0, 0.5])
      for (const j of [-0.5, 0, 0.5]) {
        const y = H(x + w * i, z + d * j)
        lo = Math.min(lo, y)
        hi = Math.max(hi, y)
      }
    box(x, lo - 0.48, z, w + 0.35, hi - lo + 0.7, d + 0.35, stone)
    return hi + 0.22
  }
  function house(x, z, w, d, h, color, flags = '', floors = h > 7 ? 2 : 1) {
    const y = base(x, z, w, d)
    buildings.push({ x, z, w, d, h, floors, y })
    box(x, y, z, w, h, d, milk)
    walk.solid(x, z, w + 0.25, d + 0.25, -40, y + h + 2)
    const roofH = flags.includes('flat') ? 0.54 : Math.min(w * 0.17, 3.3)
    add('roof', x, y + h, z, w + 1.25, roofH, d + 1.45, color)
    walk.solid(x, z, w + 1.25, d + 1.45, y + h - 0.26, y + h + roofH, true)
    box(x, y + h - 0.26, z, w + 0.5, 0.25, d + 0.65, chalk)
    const panes = Math.max(3, Math.floor(w / (w > 24 ? 3.8 : 2.7)) | 1)
    for (let j = 0; j < floors; j++) {
      const wy = y + ((j + 0.32) * h) / floors
      for (let i = 0; i < panes; i++) {
        const dx = w * ((i + 0.5) / panes - 0.5)
        if (!j && i === panes >> 1) continue
        const display = !j && flags === 'shop'
        const sill = display ? y + 0.58 : wy
        box(
          x + dx,
          sill,
          z,
          (w / panes) * (display ? 0.77 : 0.56),
          display ? 2.6 : (h / floors) * 0.42,
          d + 0.06,
          display ? '#7da8b0' : glass,
        )
        box(x + dx, sill - 0.13, z, (w / panes) * (display ? 0.85 : 0.66), 0.14, d + 0.17, chalk)
      }
      const bays = Math.max(2, Math.round(d / 4.4))
      for (let k = 0; k < bays; k++) {
        const sideZ = z + d * ((k + 0.5) / bays - 0.5)
        box(x, wy, sideZ, w + 0.08, (h / floors) * 0.42, (d / bays) * 0.53, glass)
      }
    }
    box(x, y, z + d / 2, 1.85, Math.min(3, h * 0.67), 0.12, slate)
    // The lens may rise over the actor's head at a wall. Keep enough
    // clearance and include the canopy even though it doesn't block feet.
    const canopy = y + Math.min(3.95, h - 0.54)
    if (flags.includes('shop')) {
      const stripes = Math.floor(w * 0.68) | 1
      const span = (w * 0.78) / stripes
      for (let i = 0; i < stripes; i++) {
        box(x + (i - (stripes - 1) / 2) * span, canopy, z + d / 2 + 1.18, span, 0.57, 2.6, i % 2 ? milk : color)
      }
      walk.solid(x, z + d / 2 + 1.18, stripes * span, 2.6, canopy, canopy + 0.57, true)
    } else {
      box(x, canopy, z + d / 2 + 0.34, 2.9, 0.28, 1.22, color)
      walk.solid(x, z + d / 2 + 0.34, 2.9, 1.22, canopy, canopy + 0.28, true)
    }
    return y
  }
  function tower(x, z, y, h, s = 1) {
    const w = 5.2 * s
    box(x, y, z, w, h, w, milk)
    box(x, y + h - 5.6 * s, z, 5.7 * s, 0.45 * s, 5.7 * s, teal)
    box(x, y + h - 0.5 * s, z, 5.8 * s, 0.5 * s, 5.8 * s, chalk)
    add('cone', x, y + h, z, 8.35 * s, 6.8 * s, 8.35 * s, teal)
    post(x, y + h + 6.6 * s, z, 0.15 * s, 2.2 * s, honey)
    box(x + 0.92 * s, y + h + 7.56 * s, z, 1.83 * s, 1.08 * s, 0.14 * s, coral)
    for (let i = 0; i < 4; i++) {
      const yaw = (i * Math.PI) / 2,
        dx = Math.sin(yaw) * s,
        dz = Math.cos(yaw) * s
      add('dome', x + dx * 2.59, y + h - 4.7 * s, z + dz * 2.59, 3.55 * s, 3.55 * s, 0.38 * s, slate, yaw)
      add('dome', x + dx * 2.68, y + h - 4.5 * s, z + dz * 2.68, 3.16 * s, 3.16 * s, 0.41 * s, milk, yaw)
      box(x + dx * 2.96, y + h - 3.05 * s, z + dz * 2.96, 0.18 * s, 1.33 * s, 0.18 * s, slate)
      box(
        x + dx * 2.96 + dz * 0.46,
        y + h - 3.1 * s,
        z + dz * 2.96 - dx * 0.46,
        1.06 * s,
        0.18 * s,
        0.18 * s,
        slate,
        yaw,
      )
    }
    walk.solid(x, z, w, w, -40, y + h + 4 * s)
  }

  // The old place IDs still identify the school and town. Only the ridge map
  // uses these larger plots and a separate set of residential infill blocks.
  const addresses = new Map(LANDMARKS.map(p => [p.id, p]))
  const houses = []
  for (const plot of Object.values(plots)) {
    const { id, x, z, w, d, h, floors } = plot
    if (venues[id]) {
      buildings.push({ ...plot, y: H(x, z) })
      houses.push(buildHouse(town, g, walk, venues[id], clay))
      if (id === 'home')
        for (let i = 0; i < 3; i++)
          for (let j = 0; j < 2; j++) {
            const tx = x - 20 + 3 * i,
              tz = z + 1 + 3 * j
            box(tx, H(tx, tz), tz, 2.7, 0.19, 2.7, wood)
            for (const dx of [-0.55, 0.55])
              add('round', tx + dx, H(tx, tz) + 0.14, tz, 0.95, 0.65, 1.1, j ? green[0] : honey)
          }
      continue
    }
    const campus = addresses.get(id)?.zone === 'campus'
    const color =
      {
        shop: honey,
        museum: slate,
        'bridge-row': '#719799',
        'harbour-inn': '#c17b60',
        bakery: honey,
        cottages: coral,
        'south-row': '#819b9b',
        'garden-house': '#dea677',
        boathouse: slate,
      }[id] ?? (campus ? '#609292' : stone)
    const stall = ['shop', 'bakery', 'bridge-row'].includes(id)
    const y = house(x, z, w, d, h, color, stall ? 'shop' : '', floors)
    const front = z + d / 2
    // Cornice bands and window bays make the number of storeys legible from ground level.
    if (floors >= 2)
      for (let i = 1; i < floors; i++) {
        box(x, y + (h * i) / floors - 0.14, z, w + 0.5, 0.22, d + 0.46, i === 1 ? color : chalk)
      }
    if (w > 30) {
      for (const side of [-1, 1]) {
        const wing = x + side * (w / 2 - 2)
        box(wing, y, front, 1.2, h, 0.7, chalk)
        box(wing, y + h - 0.5, front, 1.55, 0.55, 1.15, color)
      }
    }
    if (id === 'teaching-building' || id === 'museum') {
      // Open portico and a sheltered main entrance, with a clear central aisle.
      const porch = id === 'teaching-building' ? 20 : 15
      box(x, y + 5.5, front + 1.6, porch, 0.85, 4.8, chalk)
      box(x, y + 6.3, front + 1.6, porch + 0.5, 0.3, 5.1, color)
      walk.solid(x, front + 1.6, porch + 0.5, 5.1, y + 5.5, y + 6.6, true)
      for (const u of [-0.42, -0.24, 0.24, 0.42]) {
        block(x + u * porch, y - 0.24, front + 3, 0.9, 5.8, 0.9, milk)
        box(x + u * porch, y, front + 3, 1.12, 0.54, 1.12, stone)
      }
      box(x, y, front, 6.5, 4.2, 0.32, slate)
      for (const dx of [-1.45, 0, 1.45]) box(x + dx, y + 0.3, front + 0.16, 1.25, 3.54, 0.12, glass)
      if (id === 'teaching-building') {
        box(x, y + 6.6, front, 12.8, h - 5.7, 0.45, chalk)
        for (const dx of [-3.6, 0, 3.6]) box(x + dx, y + 8.2, front + 0.2, 2.3, h - 9.4, 0.45, glass)
        box(x, y + h + 0.45, front, 13.4, 0.9, 1.4, color)
        tower(x, front - 4.5, y + h - 2.2, 14, 1.56)
      } else {
        for (let i = -3; i <= 3; i++) box(x + i * 2.6, y + 6.7, front, 1.5, h - 7.6, 0.45, glass)
        add('roof', x, y + h + 2, z, w * 0.53, 2.8, d * 0.62, glass)
      }
    }
    if (!campus && id !== 'museum') {
      for (const dx of [-0.33, 0.33]) {
        box(x + dx * w, y + h - 0.3, front + 0.35, w * 0.23, 0.24, 1.35, chalk)
        box(x + dx * w, y + h - 0.06, front + 0.86, w * 0.23, 0.28, 0.15, color)
      }
    }
  }
  // Two goals, a covered stand and four corner masts surround a clear oval.
  const { x: cx, z: cz, y: deck } = pitch
  for (const side of [-1, 1]) {
    const goal = cx + (side * pitch.length) / 2
    for (const sign of [-1, 1]) {
      const z = cz + sign * 3.66
      block(goal, deck, z, 0.14, 2.44, 0.14, milk)
      box(goal + side * 1.04, deck, z, 2.1, 0.1, 0.12, milk)
      box(goal + side * 2, deck, z, 0.1, 2.4, 0.1, milk)
      box(goal + side * 1.04, deck + 2.35, z, 2.1, 0.1, 0.1, milk)
      const x = cx + side * 72,
        lz = cz + sign * 43
      block(x, deck, lz, 0.5, 21, 0.5, slate)
      box(x, deck + 20.6, lz, 5.8, 2.4, 0.5, slate)
      for (let k = -2; k <= 2; k++)
        for (const h of [21.15, 22.15]) box(x + k * 1.07, deck + h - 0.23, lz, 0.83, 0.74, 0.6, milk)
    }
    box(goal, deck + 2.44, cz, 0.14, 0.14, 7.46, milk)
    walk.solid(goal, cz, 0.15, 7.46, deck + 2.44, deck + 2.58, true)
    for (let k = -8; k <= 8; k++) box(goal + side * 2, deck, cz + k * 0.418, 0.035, 2.4, 0.035, chalk)
    for (let k = 1; k <= 6; k++) box(goal + side * 2, deck + k * 0.39, cz, 0.03, 0.035, 7.3, chalk)
    walk.solid(goal + side * 2, cz, 0.08, 7.3, deck, deck + 2.4)
  }
  for (let i = -1; i <= 1; i++) {
    const x = cx + i * 34
    for (let k = 0; k < 6; k++) {
      box(x, deck, cz + 50 + k * 1.24, 31, 0.64 + k * 0.7, 1.25, stone)
      box(x, deck + 0.56 + k * 0.7, cz + 50 + k * 1.24, 29, 0.23, 0.9, k % 2 ? teal : chalk)
    }
    walk.solid(x, cz + 53.1, 31, 7.45, deck, deck + 4.3)
    for (const s of [-1, 1]) block(x + 13 * s, deck, cz + 56, 0.5, 8.2, 0.5, slate)
    box(x, deck + 8, cz + 52.9, 32, 0.53, 11.2, teal)
    box(x, deck + 7.85, cz + 47.38, 32, 0.32, 0.32, milk)
    walk.solid(x, cz + 52.9, 32, 11.2, deck + 7.84, deck + 8.53, true)
  }

  const gateX = district.gate,
    avenue = district.avenue,
    gate = H(gateX, avenue)
  for (const side of [-1, 1]) {
    const z = avenue + side * 9.55
    block(gateX, gate - 1, z, 2.4, 10.6, 2.5, milk)
    box(gateX, gate + 9.45, z, 3.1, 0.7, 3.3, honey)
    block(gateX, gate - 1, z + side * 8.6, 1.6, 3.15, 15, stone)
    box(gateX, gate + 2.15, z + side * 8.6, 1.9, 0.28, 15, teal)
  }
  box(gateX, gate + 9.7, avenue, 2, 1.1, 22.6, teal)
  box(gateX, gate + 10.8, avenue, 2.35, 0.31, 23, milk)
  add('gem', gateX - 1.2, gate + 8.9, avenue, 1.45, 3.3, 2.6, honey)
  walk.solid(gateX, avenue, 2.35, 23, gate + 9.7, gate + 11.11, true)
  walk.solid(gateX - 1.2, avenue, 1.45, 2.6, gate + 8.9, gate + 12.2, true)
  // Station, shelter and a massing study for the carriages.
  for (let i = 0; i < 5; i++) {
    const x = 594 + i * 11
    const y = base(x, 300, 10.85, 3.6)
    block(x, y - 0.21, 300, 10.8, 4, 3.5, milk)
    box(x, y + 1.34, 300, 10.84, 1.42, 3.58, slate)
    box(x, y + 0.8, 300, 10.84, 0.46, 3.65, coral)
    for (const d of [-4, -1, 2, 4]) box(x + d, y + 1.32, 300, 0.2, 1.47, 3.63, milk)
  }
  for (let i = 0; i < 5; i++) {
    const x = 606 + i * 8
    box(x, 14.12, 305, 7.95, 0.65, 9, teal)
    add('dome', x, 14.18, 305, 7.88, 3.12, 8.7, glass)
    walk.solid(x, 305, 7.95, 9, 14.12, 17.3, true)
    for (const z of [302, 306]) block(x - 3.78, 7.9, z, 0.4, 6.3, 0.4, stone)
  }
  // The two bridge decks are also the walking surfaces, even above deep water.
  for (const b of bridges) {
    const { x, z, width: w, half, y } = b
    box(x, y - 0.8, z, w, 0.8, 2 * half, stone)
    box(x, y - 0.09, z, w, 0.09, 2 * half, '#e5d6b7')
    for (const side of [-1, 1]) {
      const a = x + side * (w / 2 - 0.12)
      block(a, y, z, 0.23, 1.12, half * 2, slate)
      box(a, y + 1.12, z, 0.32, 0.17, half * 2, wood)
      for (let t = -half; t <= half; t += half / 4) {
        box(a, y - 0.24, z + t, 0.48, 1.78, 0.48, milk)
        box(a, y + 1.5, z + t, 0.59, 0.13, 0.59, honey)
      }
    }
    for (const dz of [-8, 8]) box(x, -4, z + dz, w - 1.4, y + 3.5, 2.1, silver)
  }
  // East coast pier, striped lighthouse, and the ridgeline wind farm.
  const pier = pierDeck
  for (let i = 0; i < pier.n; i++) {
    const z = pier.start + (i + 0.5) * pier.step
    box(pier.x, pier.y - 0.41, z, pier.width, 0.41, pier.step - 0.018, wood)
    if (i % 3 === 0) for (const dx of [-2.48, 2.48]) post(pier.x + dx, -4, z, 0.4, 7.8, chalk)
  }
  const ly = base(1052, 235, 12, 12)
  for (let i = 0; i < 6; i++) post(1052, ly + i * 3.66, 235, 10 - i * 0.8, 3.7, i === 1 || i === 4 ? coral : milk)
  walk.solid(1052, 235, 10.1, 10.1, -30, ly + 32)
  post(1052, ly + 21.9, 235, 9.2, 1.2, slate)
  post(1052, ly + 23, 235, 5.8, 4.1, '#ffd880')
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4
    post(1052 + Math.sin(a) * 2.87, ly + 23, 235 + Math.cos(a) * 2.87, 0.19, 4.2, slate)
  }
  add('cone', 1052, ly + 27, 235, 9.3, 3.5, 9.3, coral)
  post(1052, ly + 30, 235, 0.27, 2.5, slate)
  house(991, 275, 10, 7, 4.6, coral)
  const blades = []
  const towerFan = (x, z, h) => {
    const y = H(x, z)
    post(x, y - 2, z, 2.1, h + 2, milk)
    walk.solid(x, z, 2.15, 2.15, y - 2, y + h)
    add('dome', x, y + h - 1.8, z, 3.6, 3.6, 3.6, teal)
    const hub = new T.Group()
    hub.position.set(x, y + h, z + 2)
    const bladeMat = new T.MeshLambertMaterial({ color: milk })
    const geometry = new T.BoxGeometry(1.27, h * 0.45, 0.42).translate(0, h * 0.225, 0)
    for (let i = 0; i < 3; i++) {
      const blade = new T.Mesh(geometry, bladeMat)
      blade.rotation.z = (i * 2 * Math.PI) / 3
      hub.add(blade)
    }
    scene.add(hub)
    blades.push(hub)
  }
  for (const p of [
    [782, 192, 31],
    [818, 212, 38],
    [858, 140, 32],
    [918, 162, 28],
  ])
    towerFan(...p)
  // The west ridge gradually reveals the school and then the observatory.
  const oldY = house(328, 258, 22, 11, 10.8, '#888c8a')
  tower(328, 258, oldY, 17)
  for (const k of [-1, 1]) house(330 + k * 17, 248, 10, 10, 6.2, '#9c9184')
  const domeY = base(153, 152, 18, 15)
  post(153, domeY, 152, 17, 10, stone)
  post(153, domeY + 8.3, 152, 18, 1.3, slate)
  add('dome', 153, domeY + 1.7, 152, 18.5, 17, 18.5, chalk)
  add('pole', 159, domeY + 13.8, 152, 3.2, 13, 3.2, slate, 0, -0.85)
  walk.solid(153, 152, 17, 17, -20, domeY + 20)
  house(110, 402, 9, 7, 5, coral)
  for (const [x, z] of [
    [84, 408],
    [98, 394],
    [106, 389],
  ]) {
    const y = H(x, z)
    add('cone', x, y - 0.8, z, 6.5, 4.6, 6.5, honey)
    walk.solid(x, z, 3.8, 3.8, y - 2, y + 3.5)
  }
  // Low southern valley.
  house(440, 711, 13, 8, 5.6, coral)
  house(235, 574, 13, 10, 7.8, teal)
  const wheel = new T.Group()
  wheel.position.set(224, 7, 580)
  const woodMat = new T.MeshLambertMaterial({ color: wood })
  wheel.add(new T.Mesh(new T.TorusGeometry(5.9, 0.55, 6, 26), woodMat))
  const spoke = new T.BoxGeometry(0.37, 12, 1)
  for (let i = 0; i < 6; i++) {
    const part = new T.Mesh(spoke, woodMat)
    part.rotation.z = (i * Math.PI) / 6
    wheel.add(part)
  }
  scene.add(wheel)
  walk.solid(224, 580, 12.4, 1.5, -15, 14)
  house(539, 592, 9.5, 7, 5.7, honey)
  for (const p of places.filter(p => p.beacon)) {
    const x = p.x + (p.id === 'plaza' ? -5 : 5),
      z = p.z + (p.id === 'old' ? -6 : 5),
      y = H(x, z)
    if (y < 2 || g.roadDist(x, z) < 0.4) continue
    post(x, y - 0.26, z, 1.56, 0.45, stone)
    post(x, y + 0.19, z, 0.48, 1.4, slate)
    add('gem', x, y + 1.65, z, 1.02, 1.85, 1.02, '#4fc1bc')
    walk.solid(x, z, 0.74, 0.74, y - 0.5, y + 3)
  }

  function plant(x, z, h, type) {
    const y = H(x, z)
    const size = h * 0.043
    if (y < 2.3 || g.slope(x, z) > 0.75 || g.roadDist(x, z) < 1.8) return
    if (walk.blocked(x, z, y + 0.6, 1.45)) return
    // Leave the view from the summit out to the school's clock and track open.
    if (x > 154 && x < 197 && z > 162 && z < 201 && z - 163 > (x - 158) * 0.25) return
    const pine = type === 'pine',
      fruit = type === 'fruit'
    const leaf = type === 'spring' ? pick(['#edc2cb', '#f0b5ae', '#f1c5cf']) : pick(green)
    post(x, y - 0.59, z, size, h * 0.55 + 1, wood)
    if (pine) {
      add('cone', x, y + h * 0.25, z, h * 0.52, h * 0.53, h * 0.52, leaf)
      add('cone', x, y + h * 0.49, z, h * 0.43, h * 0.53, h * 0.43, leaf)
    } else {
      add('round', x, y + h * 0.42, z, h * 0.88, h * 0.65, h * 0.83, leaf, random() * 3)
      add('round', x - h * 0.21, y + h * 0.46, z + h * 0.19, h * 0.5, h * 0.41, h * 0.51, leaf)
      if (fruit)
        for (const a of [0, 2.2, 4.4])
          add('round', x + Math.sin(a) * h * 0.35, y + h * 0.61, z + Math.cos(a) * h * 0.35, 0.56, 0.56, 0.56, honey)
    }
    walk.solid(x, z, size, size, y - 0.7, y + h * 0.61)
    const span = h * (pine ? 0.52 : 0.92)
    walk.solid(x, z, span, span, y + h * (pine ? 0.25 : 0.42), y + h * 1.07, true)
    trees.push({ x, z, h })
  }
  // Long shaded avenues, a riverside row, and short groves between buildings.
  // The athletic oval stays clear, including both bends.
  const avenueTrees = [
    269, 281, 303, 316, 342, 354, 367, 380, 391, 434, 447, 479, 492, 506, 531, 565, 580, 607, 636, 650, 679, 692, 711,
    746,
  ]
  for (const x of avenueTrees)
    for (const z of [411, 433]) {
      if (x >= 431 && x <= 523 && z === 433) continue
      if (x >= 632 && z === 411) continue
      plant(x, z, 8.1 + random() * 2.6, x < 584 ? 'spring' : 'tree')
    }
  for (const x of [
    260, 275, 290, 310, 327, 347, 369, 390, 434, 455, 475, 500, 523, 543, 566, 596, 647, 666, 685, 701, 726, 747,
  ]) {
    plant(x, 363, 8 + random() * 3, 'tree')
  }
  for (const x of [327, 403, 516, 537, 607, 635, 696, 759]) {
    for (const z of [376, 390, 453, 470, 480, 503, 520, 538]) {
      if ((x < 445 && z > 420) || (x === 516 && z > 420) || (x === 696 && z > 420)) continue
      plant(x, z, 7 + random() * 3, z < 400 ? 'tree' : 'spring')
    }
  }
  for (const x of [273, 293, 311, 347, 366, 384, 403, 439, 462, 486, 517, 575, 603, 647, 673, 691, 716, 738, 752]) {
    plant(x, 551, 7 + random() * 3, 'tree')
  }
  for (const x of [577, 589, 601, 639, 650, 681, 691, 714, 749]) plant(x, 437, 7.5 + random() * 2.6, 'spring')
  for (const x of [639, 650, 668, 686, 714, 738, 752]) plant(x, 483, 6.8 + random() * 2.8, 'tree')
  for (const x of [577, 599, 638, 659, 675, 714, 739, 749]) plant(x, 516, 6.6 + random() * 1.9, 'tree')
  for (const z of [380, 395, 433, 451, 469, 490, 518, 533]) plant(246, z, 8.6 + random() * 2, 'pine')
  // Small recurring objects help read lengths on the wider avenue.
  for (const x of [274, 320, 376, 442, 476, 501, 529, 571, 598, 646, 686, 717, 747]) {
    for (const side of [-1, 1]) {
      const z = avenue + 8 * side,
        y = H(x, z)
      if (g.roadDist(x, z) < 1.35 || walk.blocked(x, z, y + 0.8, 1.2)) continue
      post(x, y - 0.1, z, 0.19, 5.1, slate)
      post(x, y - 0.12, z, 0.45, 0.72, stone)
      box(x, y + 4.82, z, 0.51, 0.72, 0.51, '#ffe2a0')
      box(x, y + 5.54, z, 0.75, 0.15, 0.75, teal)
      walk.solid(x, z, 0.35, 0.35, y - 0.15, y + 5.7)
    }
  }
  for (let j = 0; j < 6; j++) for (let i = 0; i < 8; i++) plant(355 + 11 * i, 669 + 11 * j, 4.8, 'fruit')
  for (const r of roads) {
    if (r.tidal) continue
    const s = r.samples
    for (let i = 7; i < s.length - 2; i += 11 + Math.floor(random() * 7)) {
      const p = s[i],
        a = s[i - 1]
      if (inDistrict(p.x, p.z, 12)) continue
      const off = (r.width / 2 + 3.3 + random() * 3) * (random() > 0.5 ? 1 : -1)
      const angle = Math.atan2(p.z - a.z, p.x - a.x)
      if (p.y > 4)
        plant(p.x - Math.sin(angle) * off, p.z + Math.cos(angle) * off, 5 + random() * 4.5, p.y > 32 ? 'pine' : 'tree')
    }
  }
  for (let i = 0; i < 1550; i++) {
    const x = 14 + random() * (WIDTH - 28),
      z = 16 + random() * (DEPTH - 32),
      y = H(x, z)
    if (y < 3 || y > 132 || inDistrict(x, z, 8) || (x > 318 && x < 554 && z > 527 && z < 754)) continue
    if (g.roadDist(x, z) < 5) continue
    if (i % 5 === 0 || g.slope(x, z) > 0.55) {
      const a = 2 + random() * 5
      add('round', x, y - a * 0.55, z, a * 1.35, a, a, stone, random() * 3)
      walk.solid(x, z, a * 0.78, a * 0.75, y - a * 0.55, y + a * 0.45)
    } else plant(x, z, 6 + random() * 8, y > 26 || x < 380 ? 'pine' : 'tree')
  }
  for (const { shape, objects } of batches.values()) {
    const mesh = new T.InstancedMesh(shape, mat, objects.length)
    for (const [i, o] of objects.entries()) {
      mesh.setMatrixAt(i, o.matrix)
      mesh.setColorAt(i, c.set(o.color))
    }
    mesh.castShadow = mesh.receiveShadow = true
    mesh.computeBoundingSphere()
    scene.add(mesh)
  }
  return {
    buildings,
    trees,
    update(t, p, dt, evening, wide, walkers) {
      for (const house of houses) house.update(t, p, dt, evening, wide, walkers)
      for (const hub of blades) hub.rotation.z = t * 0.31 + hub.position.x
      wheel.rotation.z = t * 0.35
    },
  }
}
