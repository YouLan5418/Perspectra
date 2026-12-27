import * as T from 'three'
import { $, characters, createStage, damp, displayName, icon, pressed } from './showcase.js'
import { WorldRouter, clamp, createInteriorFloor, createZoneFloor, dist } from '../core/navigation.js'
import {
  BEACONS,
  CONNECTORS,
  INTERIORS,
  LANDMARKS,
  RIVER,
  WORLD_BOUNDS,
  ZONE_LIST,
  getBeacon,
  getInterior,
  getLandmark,
  getZone,
  listZoneLandmarks,
} from '../world/zones.js'
import { buildOutdoorTerrain, SCHEME_META as grand } from '../world/terrain.js'
import { buildHakoniwaTerrain, SCHEME_META as hakoniwa } from '../world/schemes/hakoniwa-terrain.js'
import { buildWatercolorTerrain, SCHEME_META as watercolor } from '../world/schemes/watercolor-terrain.js'
import { buildTerraceTerrain, SCHEME_META as terrace } from '../world/schemes/terrace-terrain.js'
import { buildOutdoorBuildings } from '../world/greybox-buildings.js'
import { buildInteriorDiorama } from '../world/interiors.js'
import { createBeacon, createTeleportBeam } from '../world/beacons.js'
import { createTuanzi, createWaypointRing } from '../tuanzi/builder.js'

export const notes = {
  'interior:home': {
    sofa: '沙发上还留着一个浅浅的窝，靠枕晒得暖烘烘的。',
    table: '茶几上摆着两只杯子，杯垫下面压着一张电影票根。',
    shelf: '相册里夹着一片樱花瓣。照片上的校门比现在矮了一截。',
    desk: '作业本摊在书桌上，页边画了一只长着翅膀的小团子。',
  },
  'interior:restaurant': {
    counter: '点餐台边放着一叠体验反馈单。今天的推荐是双拼锅底。',
    hotpot: '锅底还咕嘟咕嘟冒着泡，捞勺搁在一旁的小碟子上。',
    booth: '隔着玻璃能看见运河。靠窗的位子正好坐得下四个人。',
  },
  'interior:rehearsal': {
    piano: '琴盖半开。谱页的折角停在一处很长的休止符上。',
    stand: '总谱上用铅笔圈出了弦乐声部，旁边写着「再轻一点」。',
    drums: '鼓槌整齐地并排放着，鼓面映出窗边的一点天光。',
    case: '箱扣上挂着巡演行李牌，背面留着几枚褪色的贴纸。',
  },
  'interior:class': {
    board: '黑板角落还写着值日生的名字，粉笔槽里有半截蓝粉笔。',
    'left-desks': '窗边的桌角被阳光晒热了。玻璃上能看见操场的倒影。',
    'right-desks': '走廊侧的课桌里露出一角社团传单。',
    plants: '幼苗朝着窗外长，土里插着一排手写的浇水记录。',
  },
  'interior:council': {
    desk: '最上面那份申请表的标题是「放学后场地借用」。',
    chess: '棋局下到一半，轮到白棋了。',
    coffee: '滤纸还带着坚果香，玻璃壶里只剩浅浅一层咖啡。',
    files: '资料柜按学年分格，最新一格的标签还没有贴端正。',
  },
  'interior:club': {
    board: '招新海报层层叠叠，管弦乐社在角落补了一张排练时间表。',
    table: '长桌上留着裁纸垫和彩笔，一面没做完的小旗摊在中间。',
    boxes: '纸箱上写着「轻放」，缝隙里露出一截彩带。',
  },
  'interior:shop': {
    counter: '收银台旁的小罐子里插满了不同颜色的棒棒糖。',
    bread: '架子上飘着黄油香。最后一只奶油面包贴了预留的小纸条。',
    drinks: '玻璃门上凝着水珠，最上层摆着一排柑橘汽水。',
  },
  'interior:museum': {
    model: '从沙盘上看，学院、小镇和终点站被一条运河串了起来。',
    photos: '老照片里，樱花苑还是一片平坦的空地。',
    history: '展柜里陈列着早年的校徽，边缘磨得发亮。',
    rail: '旧车票的日期已经模糊了，终点站的蓝色印章依然清晰。',
  },
}

export const SCHEMES = [
  { meta: grand, build: buildOutdoorTerrain },
  { meta: hakoniwa, build: buildHakoniwaTerrain },
  { meta: watercolor, build: buildWatercolorTerrain },
  { meta: terrace, build: buildTerraceTerrain },
]

export const OUTDOOR = {
  ...grand.camera,
  closest: grand.camera.zoomMin,
  widest: grand.camera.zoomMax,
  eye: 1.15,
  yaw: 0.12,
  headroom: 0.19,
  far: 520,
  walk: 5.6,
  run: 10.5,
}
// A perspective view needs extra room for the near edge. On portrait screens
// widen the overview lens instead of moving the entire town past the far plane.
export function overviewFrame(aspect, { fov, overviewPitch } = grand.camera) {
  const { left, right, back, front } = WORLD_BOUNDS
  const w = (right - left) / 2,
    d = (front - back) / 2
  const tan = Math.tan(T.MathUtils.degToRad(fov / 2))
  const span = Math.max((w * 1.1) / aspect, (d * Math.sin(overviewPitch) + 4) * 1.36)
  const margin = d * Math.cos(overviewPitch) + 11
  const distance = Math.min(399, span / tan + margin)
  return { distance, zoom: Math.min(1, ((distance - margin) * tan) / span), pitch: overviewPitch }
}

export function intersectGround(ray, player, heightAt) {
  if (ray.direction.y >= 0) return null
  const plane = new T.Plane(new T.Vector3(0, 1, 0), -(heightAt?.(player.x, player.z) ?? 0))
  const hit = ray.intersectPlane(plane, new T.Vector3())
  if (!hit || !heightAt) return hit
  for (let i = 0; i < 5; i++) {
    const y = heightAt(hit.x, hit.z)
    if (Math.abs(y - hit.y) < 1e-6) {
      // A shallow view can converge on the far bank behind the crest.
      if (ray.direction.y < -0.4) return hit
      break
    }
    plane.constant = -y
    if (!ray.intersectPlane(plane, hit)) return null
  }
  // On a steep arch a grazing ray can oscillate between two planes. Find the
  // first crossing from the camera, then bisect its short interval in metres.
  const end = Math.min(OUTDOOR.far, -ray.origin.y / ray.direction.y)
  for (let near = 0; near < end; near += 0.01) {
    let far = Math.min(near + 0.01, end)
    ray.at(far, hit)
    if (hit.y - heightAt(hit.x, hit.z) > 1e-9) continue
    for (let i = 0; i < 8; i++) {
      const middle = (near + far) / 2
      ray.at(middle, hit)
      if (hit.y > heightAt(hit.x, hit.z)) near = middle
      else far = middle
    }
    return hit
  }
  return null
}

function followSun(scene, renderer) {
  const sun = scene.children.find(light => light.isDirectionalLight)
  const direction = sun.position.clone().normalize()
  const right = new T.Vector3().crossVectors(sun.up, direction).normalize()
  const up = new T.Vector3().crossVectors(direction, right)
  const { shadow } = sun
  scene.add(sun.target)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  sun.castShadow = true
  const size = Math.min(3072, renderer.capabilities.maxTextureSize)
  shadow.mapSize.set(size, size)
  shadow.normalBias = 0.026
  shadow.bias = -0.000075
  const lens = shadow.camera
  return (target, wide) => {
    const extent = wide ? 151 : 42
    if (lens.right !== extent) {
      lens.right = lens.top = extent
      lens.left = lens.bottom = -extent
      lens.near = 0.5
      lens.far = wide ? 435 : 205
      lens.updateProjectionMatrix()
    }
    // Snap the light-space projection, not the player's position, to whole texels.
    const at = sun.target.position.copy(target)
    const texel = (extent * 2) / size
    for (const axis of [right, up]) {
      const offset = target.dot(axis)
      at.addScaledVector(axis, Math.round(offset / texel) * texel - offset)
    }
    sun.position.copy(at).addScaledVector(direction, lens.far / 2)
  }
}

// A tree may be one mesh or several batches. Keep its palette (including
// watercolor's shader) intact for the other trees and for zone tint changes.
function clearSightline(terrain, buildings, towers) {
  const ray = new T.Ray()
  const hit = new T.Vector3()
  const parts = []
  const faded = new WeakMap()
  const originals = new Map()
  function fade(mesh) {
    const mat = mesh.material
    if (!mesh.isMesh || mat.transparent) return
    if (!faded.has(mat)) {
      const copy = mat.clone()
      copy.onBeforeCompile = mat.onBeforeCompile
      copy.transparent = true
      copy.depthWrite = false
      // Many clumps overlap in the same pixel, especially on the cherry trees.
      copy.opacity = 0.06
      mat.addEventListener('dispose', () => copy.dispose())
      faded.set(mat, copy)
    }
    originals.set(mesh, mat)
    mesh.material = faded.get(mat)
  }
  function restore() {
    for (const [mesh, mat] of originals) mesh.material = mat
    originals.clear()
  }
  const add = (node, { x, y, z }, w, d, h, tree = false) => {
    const box = new T.Box3().setFromCenterAndSize(
      new T.Vector3(x, y + h / 2, z),
      new T.Vector3(w + 1.03, h + 0.84, d + 1.03),
    )
    parts.push({ node, box, tree })
  }
  for (const tree of terrain.trees) {
    const s = tree.scale.x
    add(tree, tree.position, s * 3.97, s * 3.97, s * 4.27, true)
  }
  for (const { spec, root } of towers.values()) {
    const nexus = spec.kind === 'nexus'
    const width = nexus ? 1.86 : 0.61
    add(root, root.position, width, width, nexus ? 6.32 : 2.83)
  }
  buildings.root.updateMatrixWorld()
  for (const { spec, holder, group } of buildings.byId.values()) {
    if (spec.blocksWalk) add(holder, group.position, spec.w * 0.91, spec.d * 0.87, spec.h * 0.91)
    else
      holder.traverse(node => {
        if (node.userData.cutaway) parts.push({ node, box: new T.Box3().setFromObject(node).expandByScalar(0.48) })
      })
  }
  function update(camera, subject, wide) {
    restore()
    ray.origin.set(subject.x, (terrain.heightAt?.(subject.x, subject.z) ?? 0) + 0.56, subject.z)
    ray.direction.subVectors(camera.position, ray.origin)
    const lengthSq = ray.direction.lengthSq()
    ray.direction.normalize()
    for (const { node, box, tree } of parts) {
      const blocked = !wide && ray.intersectBox(box, hit) && hit.distanceToSquared(ray.origin) < lengthSq
      if (!tree) node.visible = !blocked
      else if (blocked) node.traverse(fade)
    }
  }
  return { update, restore }
}

const router = new WorldRouter()
const nearest = (list, pos) => list.reduce((best, p) => (!best || dist(pos, p) < dist(pos, best) ? p : best), null)
const floorOf = space => (getInterior(space) ? createInteriorFloor(space) : createZoneFloor(space))
const contains = (bounds, p) => p.x >= bounds.left && p.x <= bounds.right && p.z >= bounds.back && p.z <= bounds.front
const bridge = CONNECTORS.find(link => link.id === 'bridge')

export function companionStart(site, count) {
  return createZoneFloor(site.zone).nearest({
    x: site.approach.x + [0, 2.35, -2.25][count],
    z: site.approach.z + count * 0.5,
  })
}

// Both outdoor floors cover the centre of the bridge. Choose the same seam
// for click navigation and keyboard motion, including a change of input mid-trip.
export function outdoorZoneAt(p) {
  if (p.z > RIVER.back && p.z < RIVER.front && Math.abs(p.x - RIVER.bridgeX) > RIVER.bridgeWidth / 2) return
  const town = getZone(bridge.fromZone)
  const station = getZone(bridge.toZone)
  if (contains(town.bounds, p) && contains(station.bounds, p)) return p.z < bridge.from.z ? station : town
  return ZONE_LIST.find(zone => contains(zone.bounds, p))
}

export function nearbyLandmark(space, pos) {
  const sites = listZoneLandmarks(space)
  const door = sites.find(site => dist(site.door, pos) <= 1.9)
  if (door) return door
  const beacon = BEACONS.find(b => b.zone === space && dist(b, pos) <= 2.8)
  return beacon ? getLandmark(beacon.landmarkId) : nearest(sites, pos)
}

// The viewed space can be the overview even while the player stays indoors.
export function placeName(space, pos) {
  if (space === 'overview') return '未名之梦'
  const room = getInterior(space)
  if (room) return room.name
  const { x, z } = pos
  if (Math.abs(x - RIVER.bridgeX) <= RIVER.bridgeWidth / 2 && z >= bridge.north.z && z <= bridge.south.z)
    return bridge.name
  const site = nearbyLandmark(space, pos)
  if (space === 'town') {
    const park = getZone(space).park
    if (((x - park.x) / park.rx) ** 2 + ((z - park.z) / park.rz) ** 2 <= 1 && dist(pos, site.door) > 4.6)
      return '樱花苑'
    if (x >= 107) return '海滨漫步道'
  }
  return site.name
}

// Clip keyboard motion at the edge of each deck. Spend the rest of the step on
// the adjacent floor only after passing through the actual crossing.
export function stepAcross(space, pos, dx, dz) {
  const floor = floorOf(space)
  for (const link of CONNECTORS) {
    const forward = space === link.fromZone
    if (!forward && space !== link.toZone) continue
    const next = forward ? link.toZone : link.fromZone
    const axis = link.id === 'avenue' ? 'x' : 'z'
    const along = axis === 'x' ? 'z' : 'x'
    const delta = axis === 'x' ? dx : dz
    const edge = forward ? link.from : link.to
    if (delta * (getZone(next).center[axis] - getZone(space).center[axis]) <= 0) continue
    const fraction = (edge[axis] - pos[axis]) / delta
    if (fraction < 0 || fraction > 1) continue
    const pivot = { x: pos.x + dx * fraction, z: pos.z + dz * fraction }
    pivot[axis] = edge[axis]
    const other = createZoneFloor(next)
    if (Math.abs(pivot[along] - edge[along]) > link.width / 2 || !floor.visible(pos, pivot) || !other.open(pivot))
      continue
    return { space: next, pos: other.slide(pivot, dx * (1 - fraction), dz * (1 - fraction)) }
  }
  return { space, pos: floor.slide(pos, dx, dz) }
}

// Use exactly the router's walking links. Only the last leg is different when
// the destination is a point on the ground rather than a landmark doorstep.
export function walkRoute(space, pos, destination, goal) {
  const floor = floorOf(destination)
  if (space === destination) return floor.route(pos, goal).map(p => ({ ...p, space }))
  const site = nearest(listZoneLandmarks(destination), goal)
  if (!site || getInterior(space)) return []
  const steps = router.planNpcTrip({
    fromSpace: space,
    fromPos: pos,
    toLocationId: site.locationId,
    preferBeacon: false,
  })
  if (steps.at(-1)?.type !== 'walk') return []
  const route = []
  for (const step of steps.slice(0, -1)) {
    if (step.type === 'walk') route.push(...step.waypoints.map(p => ({ ...p, space: step.space })))
    else if (step.type === 'zone-transition') route.push({ ...step.landPos, space: step.toZone })
  }
  const last = floor.route(route.at(-1), goal)
  return last.length ? route.concat(last.map(p => ({ ...p, space: destination }))) : []
}

function followPath(actor, distance) {
  const start = actor.pos
  while (actor.path.length && distance > 0) {
    const point = actor.path[0],
      left = dist(actor.pos, point)
    if (left > distance) {
      actor.pos = {
        x: actor.pos.x + ((point.x - actor.pos.x) * distance) / left,
        z: actor.pos.z + ((point.z - actor.pos.z) * distance) / left,
      }
      break
    }
    actor.space = point.space ?? actor.space
    actor.pos = { x: point.x, z: point.z }
    actor.path.shift()
    distance -= left
  }
  actor.dx = actor.pos.x - start.x
  actor.dz = actor.pos.z - start.z
}

function createChart(player, friends, teleport) {
  const chart = $('#chart')
  const { left, right, back, front } = WORLD_BOUNDS
  const width = right - left,
    depth = front - back
  const pct = (n, span) => (n / span) * 100 + '%'
  const place = (el, p) => {
    el.style.left = pct(p.x - left, width)
    el.style.top = pct(p.z - back, depth)
  }
  // Reuse the actual ground plans, including paths, roundabouts and the beach.
  // All static marks share one metre grid. Only the actors move each frame.
  const art = document.createElement('canvas')
  art.width = width * 8
  art.height = depth * 8
  art.setAttribute('aria-hidden', 'true')
  chart.style.aspectRatio = width + ' / ' + depth
  chart.append(art)
  const c = art.getContext('2d')
  c.scale(8, 8)
  c.translate(-left, -back)
  c.imageSmoothingQuality = 'high'
  let drawn
  function paint(terrain) {
    c.clearRect(left, back, width, depth)
    for (const [zone, group] of Object.entries(terrain.zoneGroups)) {
      const { position, scale, material } = group.getObjectByName(zone + '-paving')
      c.drawImage(material.map.image, position.x - scale.x / 2, position.z - scale.y / 2, scale.x, scale.y)
    }
    c.fillStyle = '#7fcfdf'
    c.fillRect(left, RIVER.back, width, RIVER.front - RIVER.back)
    c.fillStyle = '#f9eccf'
    c.strokeStyle = '#c29d62'
    c.lineWidth = 0.47
    const bx = RIVER.bridgeX - RIVER.bridgeWidth / 2
    c.fillRect(bx, bridge.north.z, RIVER.bridgeWidth, RIVER.bridgeLength)
    c.strokeRect(bx, bridge.north.z, RIVER.bridgeWidth, RIVER.bridgeLength)
    c.strokeStyle = '#fff9df'
    c.lineWidth = 0.32
    for (const site of LANDMARKS) {
      if (!site.blocksWalk && !['station', 'field'].includes(site.id)) continue
      c.fillStyle = site.roofColor + 'c4'
      c.beginPath()
      c.roundRect(site.x - site.w / 2, site.z - site.d / 2, site.w, site.d, 1.2)
      c.fill()
      c.stroke()
    }
    for (const [x, z, s] of getZone('town').park.cherry) {
      c.beginPath()
      c.arc(x, z, 1.57 * s, 0, Math.PI * 2)
      c.fillStyle = '#f59ab3'
      c.fill()
      c.stroke()
    }
    drawn = terrain
  }
  const labels = {
    campus: { x: -61, z: -45 },
    town: { x: 62, z: 55 },
    station: { x: 92, z: -49 },
  }
  const list = $('#directory')
  for (const zone of ZONE_LIST) {
    const region = document.createElement('span')
    region.className = 'region'
    region.textContent = zone.name
    place(region, labels[zone.id])
    chart.append(region)
    const section = document.createElement('section'),
      title = document.createElement('strong')
    title.textContent = zone.name
    section.style.setProperty('--zone', zone.accentColor)
    section.append(title)
    list.append(section)
    for (const site of listZoneLandmarks(zone.id)) {
      const button = document.createElement('button')
      button.dataset.beacon = site.beaconId
      button.textContent = site.name
      button.title = site.summary
      if (site.interiorId) button.insertAdjacentHTML('beforeend', icon('door'))
      button.onclick = () => teleport(site.beaconId)
      section.append(button)
    }
  }
  for (const site of LANDMARKS) {
    const beacon = getBeacon(site.beaconId)
    const marker = document.createElement('button')
    marker.className = 'beacon-pin'
    marker.dataset.beacon = beacon.id
    marker.title = beacon.name
    marker.setAttribute('aria-label', '传送至' + beacon.name)
    marker.innerHTML =
      '<i class="beacon ' + (beacon.kind === 'nexus' ? 'nexus' : '') + '"></i><span>' + site.name + '</span>'
    marker.onclick = () => teleport(beacon.id)
    place(marker, beacon)
    chart.append(marker)
  }
  const pins = [player, ...friends].map(actor => {
    const dot = document.createElement('i')
    dot.className = actor === player ? 'dot me' : 'dot'
    chart.append(dot)
    return { actor, dot }
  })
  return terrain => {
    if (terrain !== drawn) paint(terrain)
    for (const { actor, dot } of pins) {
      const room = getInterior(actor.space)
      place(dot, room?.returnPos ?? actor.pos)
      dot.title = displayName(actor.model.spec) + (room ? ' · ' + room.name : '')
      dot.setAttribute('aria-label', dot.title)
    }
  }
}

function slotNames() {
  return new Map([
    ...characters.map(spec => ['tuanzi:' + spec.id, '团子 · ' + displayName(spec)]),
    ...LANDMARKS.map(site => [site.slotId, '地标 · ' + site.name]),
    ...INTERIORS.map(room => [room.slotId, '室内 · ' + room.name]),
    ['prop_beacon_nexus', '信标 · 共鸣中枢'],
    ['prop_beacon_small', '信标 · 小型信标（15 座）'],
  ])
}

export function start() {
  const friendsPanel = $('#friends')
  const atlas = $('#atlas')
  const stage = createStage({
    slots: slotNames(),
    onDrawer: () => {
      friendsPanel.hidden = true
      atlas.close()
    },
  })
  if (!stage) return
  const { scene, camera, canvas, registry, models, cast, toast, animate, motion } = stage
  camera.fov = OUTDOOR.fov
  camera.far = OUTDOOR.far
  const updateSun = followSun(scene, stage.renderer)
  const options = { assetRegistry: registry }
  const buildings = buildOutdoorBuildings(LANDMARKS, options)
  const outdoor = new T.Group()
  scene.add(outdoor)
  const landscape = new T.Group().add(buildings.root)
  outdoor.add(landscape)
  const towers = new Map(
    BEACONS.map(spec => {
      const tower = createBeacon(spec, options)
      outdoor.add(tower.root)
      return [spec.id, tower]
    }),
  )
  const beamLayer = new T.Group(),
    indoorBeamLayer = new T.Group()
  outdoor.add(beamLayer)
  scene.add(indoorBeamLayer)
  const beams = createTeleportBeam(beamLayer),
    indoorBeams = createTeleportBeam(indoorBeamLayer)
  const rooms = new Map()
  const ring = createWaypointRing()
  ring.root.visible = false
  scene.add(ring.root)
  const playable = characters.filter(spec => spec.playable)
  const avatars = playable.map(spec => {
    const model = createTuanzi(spec, { ...options, showMarker: true })
    scene.add(model.root)
    model.root.visible = false
    $('#player').add(new Option(displayName(spec), spec.id))
    return model
  })
  function person(model, space, pos) {
    return { model, space, pos: { ...pos }, path: [], dx: 0, dz: 0, warp: null }
  }
  const player = person(avatars[0], 'campus', getZone('campus').spawn)
  player.model.root.visible = true
  const starts = new Map()
  const friends = characters
    .filter(spec => !spec.playable)
    .map((spec, i) => {
      const model = createTuanzi(spec, options)
      const site = getLandmark(spec.initialLocation)
      const count = starts.get(site.id) ?? 0
      starts.set(site.id, count + 1)
      const pos = companionStart(site, count)
      outdoor.add(model.root)
      return { ...person(model, site.zone, pos), site, steps: [], wait: 3.5 + i * 1.26, trip: i, greet: 0 }
    })
  const actors = [player, ...friends]
  const plaza = getLandmark('plaza')
  const shadows = new Map()
  // The shared showcase only needs contact shadows. Out in the street, cast
  // the actual silhouette as well, excluding face decals and outline shells.
  for (const model of [...avatars, ...friends.map(friend => friend.model)]) {
    const shadow = model.root.children.find(child => child.name === 'ContactShadow')
    shadows.set(model, { shadow, offset: shadow.position.y })
    model.bodyPivot.traverse(part => {
      if (part.isMesh && part.material.isMeshLambertMaterial && !part.material.transparent) part.castShadow = true
    })
  }
  let tracked = null,
    overview = false,
    currentRoom = null,
    focus = null,
    snap = true
  let afterWalk = null,
    meeting = null,
    action = null
  let yaw = OUTDOOR.yaw,
    zoom = 1,
    angle = yaw,
    inclination = OUTDOOR.pitch,
    range = 0
  const keys = new Set()
  const spotLabels = []
  const picker = $('#player')
  const quick = $('#interact'),
    back = $('#return'),
    autonomy = $('#autonomy')
  const currentArea = $('#area'),
    currentPlace = $('#place')
  const compass = $('.compass i')
  const fog = new T.Fog('#def1f1', 95, 290)
  const sceneTarget = new T.Vector3(),
    wanted = new T.Vector3()
  const sky = new T.Color()
  const weatherColor = new T.Color()
  const cache = new Map()
  const anchors = [
    ...Array.from(buildings.byId.values(), entry => entry.group),
    ...Array.from(towers.values(), tower => tower.root),
  ]
  let activeTerrain, sightline
  const outdoorY = (x, z) => activeTerrain.heightAt?.(x, z) ?? 0
  function groundY(x, z) {
    return currentRoom ? 0 : outdoorY(x, z)
  }
  const up = new T.Vector3(0, 1, 0),
    normal = new T.Vector3(),
    shadowAxis = new T.Vector3(0, 0, 1)
  function groundNormal({ x, z }) {
    if (currentRoom || !activeTerrain.heightAt) return up
    return normal
      .set(groundY(x - 0.1, z) - groundY(x + 0.1, z), 0.2, groundY(x, z - 0.1) - groundY(x, z + 0.1))
      .normalize()
  }
  function outdoorZoom(value) {
    const { width, zoomMin, zoomMax } = activeTerrain.meta.camera
    return clamp(value, zoomMin / width, zoomMax / width)
  }
  function switchScheme({ meta, build }) {
    if (activeTerrain?.meta === meta) return
    if (!cache.has(meta.id)) cache.set(meta.id, { terrain: build() })
    const next = cache.get(meta.id)
    const previousY = activeTerrain ? groundY(wanted.x, wanted.z) : 0
    if (activeTerrain) {
      // Undo the old zone tint before the next scheme sees the shared GLBs.
      sightline.restore()
      activeTerrain.setFocusZone('overview')
      activeTerrain.root.removeFromParent()
    }
    activeTerrain = next.terrain
    landscape.add(activeTerrain.root)
    // Follow a change of datum immediately, then ease the lens as usual.
    sceneTarget.y += groundY(wanted.x, wanted.z) - previousY
    if (!currentRoom) {
      zoom = outdoorZoom(zoom)
      if (focus) activeTerrain.setFocusZone(focus)
    }
    // Buildings, towers and in-flight outdoor beams stay mounted even when
    // switching from inside a room. Only the visible walking surface is flat there.
    for (const { position } of [...anchors, ...beamLayer.children]) position.y = outdoorY(position.x, position.z)
    const end = ring.root.position
    if (ring.root.visible) end.y = groundY(end.x, end.z) + 0.08
    next.sightline ??= clearSightline(activeTerrain, buildings, towers)
    sightline = next.sightline
    document.body.dataset.scheme = meta.id
    for (const button of schemeButtons) pressed(button, button.dataset.scheme === meta.id)
  }
  const schemeButtons = SCHEMES.map((scheme, index) => {
    const { id, name, shortName, subtitle } = scheme.meta
    const digit = String(index + 1)
    const button = document.createElement('button')
    button.dataset.scheme = id
    button.title = name + ' · ' + subtitle
    button.setAttribute('aria-keyshortcuts', digit)
    const key = document.createElement('kbd')
    key.setAttribute('aria-hidden', 'true')
    key.textContent = digit
    button.append(key, shortName)
    button.onclick = () => switchScheme(scheme)
    $('#schemes').append(button)
    return button
  })
  const requested = new URLSearchParams(location.search).get('scheme')
  switchScheme(SCHEMES.find(({ meta }) => meta.id === requested) ?? SCHEMES[0])

  function syncView() {
    const watching = tracked ?? player
    const room = overview ? null : getInterior(watching.space)
    const next = overview ? 'overview' : watching.space
    if (focus === next) return
    focus = next
    outdoor.visible = !room
    indoorBeamLayer.visible = Boolean(room)
    if (currentRoom) currentRoom.root.visible = false
    if (room) {
      if (!rooms.has(room.id)) {
        const box = buildInteriorDiorama(room, options)
        rooms.set(room.id, box)
        scene.add(box.root)
      }
      currentRoom = rooms.get(room.id)
      currentRoom.root.visible = true
      showSpots(room)
      snap = true
    } else {
      if (currentRoom) snap = true
      currentRoom = null
      showSpots(null)
      sightline.restore()
      activeTerrain.setFocusZone(next)
      for (const entry of buildings.byId.values()) entry.setFocused(entry.spec.zone === next)
    }
    $('#position').dataset.space = next
    document.body.classList.toggle('indoors', Boolean(room))
    document.body.classList.toggle('overview', overview)
    pressed($('#overview'), overview)
    $('#overview span').textContent = overview ? '回到漫游' : '全镇总览'
  }
  function stopWalk() {
    player.path = []
    afterWalk = null
    meeting = null
    ring.root.visible = false
  }
  function watch(actor = null, wide = false) {
    if (player.warp) return
    keys.clear()
    stopWalk()
    tracked = actor
    overview = wide
    if (actor) friendsPanel.hidden = true
    syncView()
  }
  function walk(space, goal, then = null) {
    if (player.warp) return
    watch()
    const route = walkRoute(player.space, player.pos, space, goal)
    if (!route.length) return toast('这里暂时走不到')
    player.path = route
    afterWalk = then
    ring.root.visible = true
    const end = route.at(-1)
    ring.root.position.set(end.x, groundY(end.x, end.z) + 0.08, end.z)
  }
  function arrive(space, pos) {
    keys.clear()
    stopWalk()
    player.space = space
    player.pos = { ...pos }
    player.dx = player.dz = 0
    player.model.face(0)
    zoom = 1
    yaw = 0
    snap = true
    syncView()
  }
  function visit(site) {
    if (getInterior(player.space)) return openMap(site.beaconId)
    walk(site.zone, site.approach, () => {
      const room = getInterior(site.interiorId)
      if (room) arrive(room.id, room.spawn)
      else toast(site.summary)
    })
  }
  function leave(room) {
    if (dist(player.pos, room.exitDoor) <= 1.7) arrive(room.returnZone, room.returnPos)
    else walk(room.id, room.exitDoor, () => arrive(room.returnZone, room.returnPos))
  }
  function inspect(room, spot) {
    toast(spot.label + ' · ' + notes[room.id][spot.id], 4800)
    player.model.face(Math.atan2(spot.x - player.pos.x, spot.z - player.pos.z))
  }
  function chat(friend) {
    if (tracked || overview || player.warp || friend.warp) return
    if (friend.space !== player.space || dist(friend.pos, player.pos) > 2.45) {
      walk(friend.space, friend.pos, () => chat(friend))
      if (player.path.length) meeting = friend
      return
    }
    stopWalk()
    friend.greet = 2.5
    friend.model.setExpression('happy')
    friend.model.face(Math.atan2(player.pos.x - friend.pos.x, player.pos.z - friend.pos.z))
    player.model.face(Math.atan2(friend.pos.x - player.pos.x, friend.pos.z - player.pos.z))
    toast(friend.model.spec.name + ' 转过身，笑着和你打了招呼。', 2200)
  }
  function beginWarp(actor, plan) {
    actor.warp = { plan, time: 0, landed: false }
    if (actor === player) picker.disabled = true
    const indoor = getInterior(actor.space)
    if (!motion.matches) {
      const { x, z } = actor.pos
      if (indoor) indoorBeams.spawn(actor.pos)
      else beams.spawn({ x, y: outdoorY(x, z), z })
    }
    towers.get(plan.fromBeaconId)?.triggerPulse()
  }
  function updateWarp(actor, dt) {
    const w = actor.warp
    const half = motion.matches ? 0.08 : 0.52
    w.time += dt
    if (w.time >= half && !w.landed) {
      w.landed = true
      const { toZone, landPos, toBeaconId } = w.plan
      if (actor === player) {
        arrive(toZone, landPos)
        toast('已抵达 · ' + getLandmark(getBeacon(toBeaconId).landmarkId).name)
      } else {
        actor.space = toZone
        actor.pos = { ...landPos }
        if (actor === tracked) snap = true
      }
      towers.get(toBeaconId).triggerPulse()
      if (!motion.matches) {
        const { x, z } = landPos
        beams.spawn({ x, y: outdoorY(x, z), z }, getBeacon(toBeaconId).kind === 'nexus' ? '#ffe389' : '#5dedff')
      }
    }
    actor.model.setTeleportProgress(w.landed ? 'in' : 'out', motion.matches ? 1 : w.time / half - (w.landed ? 1 : 0))
    if (w.time >= half * 2) {
      actor.warp = null
      if (actor === player) picker.disabled = false
    }
  }
  function teleport(id) {
    if (player.warp) return
    const plan = router.planPlayerBeaconTeleport(player.space, id)
    if (!plan) return
    atlas.close()
    watch()
    beginWarp(player, plan)
  }
  const refreshChart = createChart(player, friends, teleport)
  function openMap(nearId = null) {
    if (player.warp || document.body.classList.contains('clean')) return
    keys.clear()
    stopWalk()
    models.open(false)
    friendsPanel.hidden = true
    const room = getInterior(player.space)
    const current = room ?? getZone(player.space)
    $('#origin').textContent = '当前位置 · ' + current.name + (nearId ? '　' + getBeacon(nearId).name : '')
    for (const button of atlas.querySelectorAll('[data-beacon]'))
      button.classList.toggle('here', button.dataset.beacon === nearId)
    refreshChart(activeTerrain)
    atlas.showModal()
    atlas.scrollTop = 0
    $('#atlas .close').focus({ preventScroll: true })
  }
  function toggleFriends() {
    if (atlas.open || document.body.classList.contains('clean')) return
    models.open(false)
    friendsPanel.hidden = !friendsPanel.hidden
    if (!friendsPanel.hidden) renderFriends()
  }
  for (const friend of friends) {
    const button = document.createElement('button')
    const dot = document.createElement('i')
    dot.style.backgroundColor = friend.model.spec.hairColor
    const name = document.createElement('strong')
    name.textContent = friend.model.spec.name
    friend.state = document.createElement('small')
    friend.follow = document.createElement('span')
    button.append(dot, name, friend.state, friend.follow)
    button.onclick = () => watch(tracked === friend ? null : friend)
    $('#friend-list').append(button)
  }
  function renderFriends() {
    for (const friend of friends) {
      const { space, site, path, warp, greet } = friend
      const status = warp
        ? '共鸣传送'
        : greet
          ? '打招呼'
          : !autonomy.checked
            ? '休息'
            : path.length
              ? site.zone !== space
                ? '前往信标'
                : '步行中'
              : '停留'
      const location = nearbyLandmark(space, friend.pos)
      const caption = location.name + ' · ' + status
      if (friend.state.textContent !== caption) friend.state.textContent = caption
      const label = friend === tracked ? '返回' : '跟随'
      if (friend.follow.textContent !== label) friend.follow.textContent = label
    }
  }
  function patrol(friend, dt) {
    if (friend.warp) return updateWarp(friend, dt)
    if (friend.greet > 0) {
      friend.greet -= dt
      if (friend.greet <= 0) friend.model.setExpression(friend.model.spec.defaultExpression)
      return
    }
    if (!autonomy.checked || meeting === friend) return
    if (friend.wait > 0) {
      friend.wait -= dt
      return
    }
    if (friend.path.length) {
      followPath(friend, 2.5 * dt)
      if (!friend.path.length && !friend.steps.length) friend.wait = 4.5 + (friend.trip % 5)
      return
    }
    if (!friend.steps.length) {
      const local = friend.trip % 2 === 0 && friend.space !== 'station'
      const choices = LANDMARKS.filter(site => site !== friend.site && (site.zone === friend.space) === local)
      friend.site = choices[(friend.trip * 7 + 3) % choices.length]
      friend.trip++
      friend.steps = router.planNpcTrip({
        fromSpace: friend.space,
        fromPos: friend.pos,
        toLocationId: friend.site.locationId,
      })
    }
    const step = friend.steps.shift()
    if (step?.type === 'walk') friend.path = step.waypoints.slice()
    else if (step?.type === 'beacon-teleport') beginWarp(friend, step)
  }

  const pinPosition = new T.Vector3()
  const actorScreen = new T.Vector3()
  const pins = $('#pins')
  function makePin(label, kind, handler) {
    const button = document.createElement('button')
    button.className = 'pin ' + kind
    button.textContent = label
    button.hidden = true
    button.onclick = handler
    pins.append(button)
    return button
  }
  const landmarks = LANDMARKS.map(site => {
    const button = makePin(site.name, site.interiorId ? 'entry' : 'site', () => visit(site))
    if (site.interiorId) {
      button.insertAdjacentHTML('afterbegin', icon('door'))
      button.title = '走到门前，进入' + getInterior(site.interiorId).name
    } else button.title = site.summary
    return { site, button }
  })
  for (const friend of friends) friend.pin = makePin(friend.model.spec.name, 'person', () => chat(friend))
  function showSpots(room) {
    for (const { button } of spotLabels) button.remove()
    spotLabels.length = 0
    if (!room) return
    for (const spot of room.spots) {
      const button = makePin(spot.label, 'fixture', () => walk(room.id, spot.aim, () => inspect(room, spot)))
      spotLabels.push({ spot, button })
    }
    spotLabels.push({ spot: room.exitDoor, button: makePin('返回室外', 'exit', () => leave(room)) })
  }
  function project(button, p, offset, visible, minY = 0) {
    let y
    if (visible) {
      pinPosition.set(p.x, groundY(p.x, p.z) + offset, p.z).project(camera)
      y = Math.round(((1 - pinPosition.y) * innerHeight) / 2)
      visible =
        y >= minY && Math.abs(pinPosition.x) < 0.95 && Math.abs(pinPosition.y) < 0.94 && Math.abs(pinPosition.z) < 1
    }
    if (button.hidden === visible) button.hidden = !visible
    if (!visible) return
    const x = Math.round(((pinPosition.x + 1) * innerWidth) / 2)
    const pixelsPerMetre = innerWidth / (activeTerrain.meta.camera.width * zoom)
    if (
      button.classList.contains('person') &&
      Math.abs(x - actorScreen.x) < pixelsPerMetre * 0.59 + 32 &&
      y > actorScreen.y &&
      y < actorScreen.y + 1.26 * pixelsPerMetre + 23
    )
      y = actorScreen.y
    button.style.transform = 'translate(' + x + 'px,' + y + 'px) translate(-50%,-100%)'
  }
  function updatePins(subject, place) {
    const { x, z } = subject.pos
    actorScreen.set(x, groundY(x, z) + OUTDOOR.eye, z).project(camera)
    actorScreen.x = Math.round(((1 + actorScreen.x) * innerWidth) / 2)
    actorScreen.y = Math.round(((1 - actorScreen.y) * innerHeight) / 2)
    for (const { site, button } of landmarks) {
      const visible =
        overview ||
        (!currentRoom &&
          !tracked &&
          (site.interiorId || site.name !== place) &&
          dist(subject.pos, site) < (site.interiorId ? 18 : 12))
      // On arrival tall rooftops can be outside the viewport or behind the
      // header. At close range pin the entrance to its own walkable door.
      const atDoor = !overview && site.interiorId && dist(subject.pos, site.door) < 12
      // The label extends about 32 px above its projected anchor.
      project(button, atDoor ? site.door : site, atDoor ? 2.25 : site.h + 1.35, visible, overview ? 0 : 118)
    }
    for (const friend of friends) {
      const visible =
        !currentRoom && !overview && (tracked === friend || (!tracked && dist(friend.pos, player.pos) < 8.5))
      project(friend.pin, friend.pos, 1.7, visible)
    }
    for (const { button, spot } of spotLabels) project(button, spot, spot.aim ? 1.65 : 0.25, true)
  }
  function interaction() {
    if (overview || tracked || player.warp) return null
    const { space, pos } = player
    const room = getInterior(space)
    if (room) {
      const spot = nearest(
        room.spots.map(item => ({ ...item.aim, item })),
        pos,
      )
      if (dist(spot, pos) < 1.6) return { title: '查看' + spot.item.label, run: () => inspect(room, spot.item) }
      if (dist(room.exitDoor, pos) <= 1.7) return { title: '返回室外', run: () => leave(room) }
      return null
    }
    const site = listZoneLandmarks(space).find(s => s.interiorId && dist(s.door, pos) <= 1.9)
    if (site) {
      const inside = getInterior(site.interiorId)
      return { title: '进入' + inside.name, run: () => arrive(inside.id, inside.spawn) }
    }
    const beacon = BEACONS.find(b => b.zone === space && dist(b, pos) <= 2.8)
    if (beacon) return { title: beacon.kind === 'nexus' ? '共鸣中枢' : '信标传送', run: () => openMap(beacon.id) }
    const friend = friends
      .filter(f => !f.warp && f.space === space && dist(f.pos, pos) < 2.45)
      .sort((a, b) => dist(a.pos, pos) - dist(b.pos, pos))[0]
    if (friend) return { title: '问候' + friend.model.spec.name, run: () => chat(friend) }
    return null
  }
  function interact() {
    const available = interaction()
    if (available) {
      stopWalk()
      available.run()
    }
  }
  function caption(node, text) {
    if (node.textContent !== text) node.textContent = text
  }
  function hud(subject) {
    const room = currentRoom?.spec
    const area = tracked
      ? '正在跟随 · ' + tracked.model.spec.name
      : overview
        ? '全镇沙盘 · 16 处地标'
        : room
          ? '室内 · ' + getZone(room.returnZone).name
          : getZone(subject.space).name
    caption(currentArea, area)
    const place = placeName(focus, subject.pos)
    caption(currentPlace, place)
    back.hidden = !room && !tracked && !overview
    if (!back.hidden) caption(back, tracked || overview ? '回到自己  Esc' : '走到门口离开')
    compass.style.transform = 'rotate(' + -angle + 'rad)'
    const next = interaction()
    if (next?.title !== action?.title) {
      quick.hidden = !next
      if (next) caption(quick.querySelector('span'), next.title)
    }
    action = next
    updatePins(subject, place)
    if (atlas.open) refreshChart(activeTerrain)
    if (!friendsPanel.hidden) renderFriends()
  }
  function switchAvatar() {
    if (player.warp) return
    const next = avatars.find(m => m.id === picker.value)
    next.face(player.model.bodyPivot.rotation.y)
    player.model.root.visible = false
    player.model = next
    watch()
    models.choose('tuanzi:' + next.id)
    picker.blur()
  }
  function goBack() {
    if (tracked || overview) watch()
    else if (currentRoom) leave(currentRoom.spec)
  }
  function overviewMode() {
    if (!atlas.open) watch(null, !overview)
  }
  picker.onchange = switchAvatar
  $('#map-open').onclick = () => openMap()
  $('#atlas .close').onclick = () => atlas.close()
  atlas.onclick = event => {
    if (event.target !== atlas) return
    const box = atlas.getBoundingClientRect()
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
      atlas.close()
  }
  $('#friends-open').onclick = toggleFriends
  $('#friends .close').onclick = toggleFriends
  $('#overview').onclick = overviewMode
  quick.onclick = interact
  back.onclick = goBack
  const movement = ['KeyW', 'KeyA', 'KeyS', 'KeyD']
  const keyControls = [...movement, 'ShiftLeft', 'ShiftRight', 'BracketLeft', 'BracketRight']
  window.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return
    const code = event.code
    if (atlas.open) {
      if (code === 'KeyM' && !event.repeat) atlas.close()
      return
    }
    if (code === 'Escape') {
      if (!friendsPanel.hidden) friendsPanel.hidden = true
      else if (tracked || overview) watch()
      else stopWalk()
      return
    }
    if (
      event.target.tagName === 'SELECT' &&
      !movement.includes(code) &&
      !['KeyM', 'KeyV', 'KeyE', 'KeyJ'].includes(code)
    )
      return
    if (keyControls.includes(code)) {
      event.preventDefault()
      if (movement.includes(code) && !event.repeat) {
        if (tracked || overview) watch()
        stopWalk()
      }
      keys.add(code)
      return
    }
    if (event.repeat) return
    if (/^Digit[1-4]$/.test(code)) {
      event.preventDefault()
      switchScheme(SCHEMES[Number(code.at(-1)) - 1])
    }
    if (code === 'KeyM') openMap()
    if (code === 'KeyJ') toggleFriends()
    if (code === 'KeyV') overviewMode()
    if (code === 'KeyE') interact()
  })
  window.addEventListener('keyup', event => keys.delete(event.code))
  window.addEventListener('blur', () => keys.clear())

  function movePlayer(dt) {
    if (player.warp) return updateWarp(player, dt)
    if (atlas.open || tracked || overview) return
    const x = Number(keys.has('KeyD')) - Number(keys.has('KeyA')),
      z = Number(keys.has('KeyS')) - Number(keys.has('KeyW'))
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight')
    const speed = currentRoom ? (sprint ? 8.2 : 4.6) : sprint ? OUTDOOR.run : OUTDOOR.walk
    if (x || z) {
      const k = (speed * dt) / Math.hypot(x, z)
      const dx = (x * Math.cos(angle) + z * Math.sin(angle)) * k
      const dz = (z * Math.cos(angle) - x * Math.sin(angle)) * k
      const next = stepAcross(player.space, player.pos, dx, dz)
      player.dx = next.pos.x - player.pos.x
      player.dz = next.pos.z - player.pos.z
      player.pos = next.pos
      player.space = next.space
    } else if (player.path.length) {
      followPath(player, speed * dt)
      if (meeting && meeting.space === player.space && dist(player.pos, meeting.pos) < 1.8) player.path = []
      if (!player.path.length) {
        const done = afterWalk
        stopWalk()
        done?.()
      }
    }
  }

  function clickGround(event) {
    if (player.warp || atlas.open) return
    if (tracked) return watch()
    const ray = cast(event)
    if (!currentRoom) {
      const roots = friends.map(f => f.model.root)
      const hit = ray.intersectObjects(roots, true).find(h => h.object.visible && h.object.name !== 'ContactShadow')
      if (hit) {
        let root = hit.object
        while (root && !roots.includes(root)) root = root.parent
        const friend = friends.find(f => f.model.root === root)
        if (friend && !overview) return chat(friend)
      }
    }
    const point = intersectGround(ray.ray, player.pos, currentRoom ? null : activeTerrain.heightAt)
    if (!point) return
    if (currentRoom) {
      const room = currentRoom.spec
      if (dist(point, room.exitDoor) < 1.25) return leave(room)
      const spot = room.spots.find(s => dist(s, point) < 1.1)
      if (spot) return walk(room.id, spot.aim, () => inspect(room, spot))
      return walk(room.id, point)
    }
    const zone = outdoorZoneAt(point)
    if (!zone) return
    const beacon = nearest(BEACONS, point)
    if (dist(point, beacon) < 1.1) return openMap(beacon.id)
    const site = LANDMARKS.find(
      l => Math.abs(l.x - point.x) < l.w / 2 && Math.abs(l.z - point.z) < l.d / 2 && l.blocksWalk,
    )
    if (site) return visit(site)
    if (getInterior(player.space)) return openMap(nearest(BEACONS, point).id)
    walk(zone.id, point)
  }
  let drag = null
  canvas.oncontextmenu = event => event.preventDefault()
  canvas.onpointerdown = event => {
    canvas.setPointerCapture(event.pointerId)
    drag = { x: event.clientX, y: event.clientY, yaw, rotate: event.button === 2 || event.pointerType === 'touch' }
  }
  canvas.onpointermove = event => {
    if (drag?.rotate) yaw = drag.yaw - (event.clientX - drag.x) * 0.005
  }
  canvas.onpointercancel = () => {
    drag = null
  }
  canvas.onpointerup = event => {
    if (drag && event.button === 0 && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) clickGround(event)
    drag = null
  }
  canvas.onwheel = event => {
    event.preventDefault()
    if (overview) return
    const next = zoom * Math.exp(event.deltaY * 0.001)
    zoom = currentRoom ? clamp(next, 0.5, 1.65) : outdoorZoom(next)
  }

  function updateCamera(subject, dt, still, weather) {
    yaw += (Number(keys.has('BracketRight')) - Number(keys.has('BracketLeft'))) * dt * 0.86
    if (currentRoom) yaw = clamp(yaw, -0.83, 0.83)
    const easing = snap || still ? 1 : damp(6.5, dt)
    const { camera: lens, sky: skies, fog: mist } = activeTerrain.meta
    camera.fov += ((currentRoom ? OUTDOOR.fov : lens.fov) - camera.fov) * easing
    const field = 2 * Math.tan(T.MathUtils.degToRad(camera.fov / 2))
    const pitch = overview ? lens.overviewPitch : currentRoom ? 0.62 : lens.pitch
    inclination += (pitch - inclination) * easing
    const turn = (overview ? 0 : yaw) - angle
    angle += Math.atan2(Math.sin(turn), Math.cos(turn)) * easing
    let desired,
      lensZoom = 1
    if (overview) {
      const { left, right, back, front } = WORLD_BOUNDS
      const x = (left + right) / 2,
        z = (back + front) / 2
      wanted.set(x, groundY(x, z), z)
      const frame = overviewFrame(camera.aspect, lens)
      desired = frame.distance
      lensZoom = frame.zoom
    } else if (currentRoom) {
      const { x, z } = subject.pos
      const follow = clamp(0.17 + (1 - zoom) * 1.4, 0.1, 0.9)
      wanted.set(x * follow, 1, z * follow)
      desired = (Math.max(13.8, 18.5 / camera.aspect) / field) * zoom
    } else {
      const { x, z } = subject.pos
      wanted.set(x, groundY(x, z) + OUTDOOR.eye, z)
      desired = (lens.width * zoom) / (field * camera.aspect)
    }
    sceneTarget.lerp(wanted, easing)
    range += (desired - range) * easing
    camera.zoom += (lensZoom - camera.zoom) * easing
    // Increase depth precision as the whole town recedes, including the waterline.
    camera.near = Math.max(0.08, range * 0.098)
    // Shift the frame up for rooflines without changing the physical pitch.
    const headroom = currentRoom
      ? 0
      : OUTDOOR.headroom *
        T.MathUtils.smoothstep(lens.overviewPitch - inclination, 0, lens.overviewPitch - lens.pitch) *
        Math.min(1, zoom)
    // setViewOffset also calls updateProjectionMatrix for fov, zoom and near.
    camera.setViewOffset(innerWidth, innerHeight, 0, -innerHeight * headroom, innerWidth, innerHeight)
    const flat = range * Math.cos(inclination)
    camera.position.set(Math.sin(angle) * flat, range * Math.sin(inclination), Math.cos(angle) * flat).add(sceneTarget)
    camera.lookAt(sceneTarget)
    camera.updateMatrixWorld()
    updateSun(sceneTarget, overview || range > 124)
    if (!currentRoom) sightline.update(camera, subject.pos, overview)
    const [color, near, far] = mist[weather]
    sky.lerp(weatherColor.set(skies[weather]), easing)
    fog.color.lerp(weatherColor.set(color), easing)
    const retreat = Math.max(0, range - 54)
    fog.near += ((overview ? range + 80 : near + retreat * 0.87) - fog.near) * easing
    fog.far += (far + retreat - fog.far) * easing
    scene.background = currentRoom ? null : sky
    scene.fog = currentRoom ? null : fog
    snap = false
  }
  syncView()
  animate((t, dt, weather, still) => {
    player.dx = player.dz = 0
    movePlayer(dt)
    for (const friend of friends) {
      friend.dx = friend.dz = 0
      patrol(friend, dt)
    }
    syncView()
    const subject = tracked ?? player
    updateCamera(subject, dt, still, weather)
    const ambient = still ? 0 : t
    if (currentRoom) currentRoom.update(ambient, dt, weather)
    else {
      activeTerrain.update(ambient, dt, weather)
      for (const tower of towers.values())
        tower.update(ambient, still ? 0 : dt, {
          near: dist(subject.pos, tower.spec) < 2.8,
          active: overview || tower.spec.kind === 'nexus' || tower.spec.zone === subject.space,
        })
    }
    beams.update(dt)
    indoorBeams.update(dt)
    player.model.root.visible = currentRoom ? player.space === currentRoom.id : !getInterior(player.space)
    for (const actor of actors) {
      const walking = Math.hypot(actor.dx, actor.dz) > 0.001
      // Hops use dt. Keeping one face clock prevents a reduced-motion stop
      // from rewinding a blink to time zero and leaving the eyes shut.
      actor.model.update(ambient, dt, {
        x: actor.pos.x,
        z: actor.pos.z,
        y: actor === player && currentRoom ? 0.07 : outdoorY(actor.pos.x, actor.pos.z),
        dx: actor.dx,
        dz: actor.dz,
        walking,
        bounceBoost: !still && actor.greet > 0 ? Math.abs(Math.sin(actor.greet * 5)) : 0,
      })
      // The plaza's tiled disk sits 66 mm above its terrain anchor. Leave the
      // anchor on the height field and lift just the pose and its contact shadow.
      const pivot = actor.model.bodyPivot
      const tile =
        !currentRoom && dist(actor.pos, plaza) < plaza.w / 2 && registry.slot(plaza.slotId).source === 'procedural'
          ? 0.066
          : 0
      const { shadow, offset } = shadows.get(actor.model)
      shadow.position.y = offset + tile
      shadow.quaternion.setFromUnitVectors(shadowAxis, groundNormal(actor.pos))
      pivot.position.y += tile
      // Looking up a little keeps the eyes below the fringe in the low tracking shot.
      if (!currentRoom && !overview && !actor.warp) {
        const lookUp = 0.34 * Math.max(0, Math.cos(pivot.rotation.y - angle))
        pivot.rotation.x = -lookUp
        pivot.position.y += 0.75 * lookUp ** 2
      }
    }
    if (ring.root.visible) {
      ring.root.quaternion.setFromUnitVectors(up, groundNormal(ring.root.position))
      ring.update(ambient)
    }
    if (!document.body.classList.contains('clean')) hud(subject)
  })
}
