import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as T from 'three'
import roster from '../assets/roster.json' with { type: 'json' }
import manifest from '../assets/manifest.json' with { type: 'json' }
import { AssetRegistry, normalizeGlbScene } from '../src/core/asset-loader.js'
import {
  Floor,
  createInteriorFloor,
  createOverviewFloor,
  createZoneFloor,
  dist,
  WorldRouter,
} from '../src/core/navigation.js'
import { createTuanzi, createWaypointRing } from '../src/tuanzi/builder.js'
import { EXPRESSIONS, createFaceTexture } from '../src/tuanzi/face-texture.js'
import { buildOutdoorTerrain, SCHEME_META as grand } from '../src/world/terrain.js'
import { buildHakoniwaTerrain, SCHEME_META as hakoniwa } from '../src/world/schemes/hakoniwa-terrain.js'
import { buildWatercolorTerrain, SCHEME_META as watercolor } from '../src/world/schemes/watercolor-terrain.js'
import { buildTerraceTerrain, heightAt, SCHEME_META as terrace } from '../src/world/schemes/terrace-terrain.js'
import { buildOutdoorBuildings } from '../src/world/greybox-buildings.js'
import { buildInteriorDiorama } from '../src/world/interiors.js'
import { createBeacon, createTeleportBeam } from '../src/world/beacons.js'
import { groupPose } from '../src/pages/showcase.js'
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
  listZoneBeacons,
  listZoneLandmarks,
} from '../src/world/zones.js'
import {
  OUTDOOR,
  SCHEMES,
  companionStart,
  intersectGround,
  nearbyLandmark,
  notes,
  outdoorZoneAt,
  overviewFrame,
  placeName,
  stepAcross,
  walkRoute,
} from '../src/pages/world-app.js'

const router = new WorldRouter()
const localFile = path => fileURLToPath(new URL(path, import.meta.url))
const ids = items => items.map(item => item.id)
const xy = p => ({ x: p.x, z: p.z })
const characters = roster.characters
const names = [
  '漂泊者',
  '漂泊者',
  '阿布',
  '卡提希娅',
  '夏空',
  '长离',
  '千咲',
  '洛可可',
  '相里要',
  '维里奈',
  '嘉贝莉娜',
  '菲比',
  '卜灵',
]

test('13 位团子含男女漂泊者和 11 位同伴，每个角色有可达的初始地标', () => {
  assert.equal(T.REVISION, '180')
  assert.deepEqual(
    characters.map(c => c.name),
    names,
  )
  assert.equal(new Set(ids(characters)).size, 13)
  assert.deepEqual(ids(characters.filter(s => s.playable)), ['rover-m', 'rover-f'])
  for (const spec of characters) {
    assert.ok(spec.tags.length && spec.role && spec.shortName)
    assert.ok(EXPRESSIONS.includes(spec.defaultExpression))
    const site = getLandmark(spec.initialLocation)
    assert.equal(site.zone, spec.initialZone)
    assert.ok(createZoneFloor(site.zone).open(site.approach))
  }
})

test('39 个独立模型槽位覆盖 13 团子、16 地标、8 室内和两种信标', () => {
  const slots = Object.entries(manifest.slots)
  assert.equal(slots.length, 39)
  assert.equal(new Set(slots.map(([, slot]) => slot.glbUrl)).size, 39)
  const expected = [
    ...characters.map(spec => 'tuanzi:' + spec.id),
    ...[...LANDMARKS, ...INTERIORS].map(spec => spec.slotId),
    'prop_beacon_nexus',
    'prop_beacon_small',
  ]
  assert.deepEqual(Object.keys(manifest.slots).sort(), expected.sort())
  for (const [id, slot] of slots) {
    assert.match(slot.glbUrl, /^assets\/models\/[\w-]+\/[\w-]+\.glb$/)
    if (id.startsWith('tuanzi:')) assert.equal(slot.kind, 'tuanzi')
  }
  for (const site of [...LANDMARKS, ...INTERIORS]) assert.equal(manifest.slots[site.slotId].locationId, site.locationId)
})

test('3 个区域、16 地标的 ID 和名称与世界包 locations.json 逐项一致', async t => {
  assert.deepEqual(ids(ZONE_LIST), ['campus', 'town', 'station'])
  assert.equal(LANDMARKS.length, 16)
  const path =
    process.env.SOLA_LOCATIONS ??
    localFile('../../../examples/world-packs/second-sola-unnamed-dream-native/locations.json')
  // The world pack is gitignored. Keep the reference snapshot for an isolated checkout.
  const expected = {
    station: '小镇终点站',
    home: '阿布家',
    restaurant: '千咲家的家庭餐厅',
    'teaching-building': '学院教学楼',
    'school-gate': '学院校门',
    stop: '通学巴士站',
    shop: '学院商店',
    plaza: '中央广场',
    class: '三年级教室',
    club: '社团活动中心',
    rehearsal: '管弦乐排练室',
    field: '学院操场',
    museum: '小镇博物馆',
    'science-classroom': '理科教室',
    'outreach-center': '外事联络中心',
    road: '校门外的归途',
  }
  const reference = Object.entries(expected)
    .map(([id, name]) => ['location:' + id, name])
    .sort()
  assert.deepEqual(LANDMARKS.map(l => [l.locationId, l.name]).sort(), reference)
  if (existsSync(path) || process.env.SOLA_LOCATIONS) {
    const { locations } = JSON.parse(await readFile(path, 'utf8'))
    assert.deepEqual(locations.map(l => [l.locationId, l.name]).sort(), reference)
    t.diagnostic('已核对本地原始 locations.json')
  } else t.diagnostic('未安装本地世界包，仅核对内置 locations.json 基准快照')
})

test('1 个中央中枢 + 15 个小信标一一对应地标，落点在可行走面内', () => {
  assert.equal(BEACONS.length, 16)
  assert.equal(new Set(ids(BEACONS)).size, 16)
  assert.deepEqual(ids(BEACONS.filter(s => s.kind === 'nexus')), ['beacon:plaza'])
  assert.equal(BEACONS.filter(s => s.kind === 'beacon').length, 15)
  for (const site of LANDMARKS) {
    const b = getBeacon(site.beaconId)
    assert.equal(b.landmarkId, site.id)
    assert.equal(b.zone, site.zone)
    assert.equal(b.locationId, site.locationId)
    assert.equal(b.slotId, b.kind === 'nexus' ? 'prop_beacon_nexus' : 'prop_beacon_small')
    assert.ok(!createZoneFloor(site.zone).open(b))
    assert.ok(createZoneFloor(site.zone).open(b.landPos))
    assert.ok(dist(b, b.landPos) <= 2.8)
    assert.equal(nearbyLandmark(b.zone, b.landPos).id, site.id)
    assert.equal(nearbyLandmark(site.zone, site.approach).id, site.id)
  }
})

function verifyPath(floor, from, path, to) {
  assert.ok(path.length, '缺少通路 ' + JSON.stringify([from, to]))
  for (const point of path) {
    assert.ok(floor.open(point) && floor.visible(from, point), '路线穿过障碍 ' + JSON.stringify([from, point]))
    from = point
  }
  assert.deepEqual(xy(from), xy(to))
}
function allPairs(floor, points) {
  for (const from of points) {
    assert.ok(floor.open(from), JSON.stringify(from))
    for (const to of points) verifyPath(floor, from, floor.route(from, to), to)
  }
}
function outdoorPoints(id) {
  return [
    getZone(id).spawn,
    ...listZoneLandmarks(id).flatMap(s => [s.door, s.approach]),
    ...listZoneBeacons(id).map(b => b.landPos),
    ...INTERIORS.filter(room => room.returnZone === id).map(room => room.returnPos),
    ...CONNECTORS.filter(c => c.id === 'bridge' && [c.fromZone, c.toZone].includes(id)).map(c =>
      c.fromZone === id ? c.south : c.north,
    ),
    ...CONNECTORS.filter(c => [c.fromZone, c.toZone].includes(id)).map(c => (c.fromZone === id ? c.from : c.to)),
  ]
}

test('全部室外 Floor 的站位两两连通，沙盘内可跨区，河道仅能过桥', t => {
  for (const zone of ZONE_LIST) allPairs(createZoneFloor(zone.id), outdoorPoints(zone.id))
  const floor = createOverviewFloor()
  const combined = ZONE_LIST.flatMap(zone => outdoorPoints(zone.id))
  const distinct = new Set(combined.map(({ x, z }) => x + ',' + z))
  assert.equal(distinct.size, 55)
  t.diagnostic('55 处不重复的室外站位，另核验 8 处返回点及两侧接缝')
  allPairs(floor, combined)
  const { north, south } = CONNECTORS.find(c => c.id === 'bridge')
  assert.ok(floor.visible(north, south))
  const water = { x: RIVER.bridgeX + RIVER.bridgeWidth, z: (RIVER.front + RIVER.back) / 2 }
  assert.equal(floor.open(water), false)
  assert.equal(floor.visible({ ...water, z: north.z }, { ...water, z: south.z }), false)
})

test('同伴同地标起步不挤在一起，门柱与樱花树冠之间留有 3.5 米', t => {
  const gate = getLandmark('school-gate')
  for (const [x, z, scale] of getZone('town').park.cherry) {
    for (const pillar of gate.obstacles.slice(0, 2)) {
      // Use the widest paper crown as the clearance envelope.
      assert.ok(dist(pillar, { x, z }) - scale * 2.29 >= 3.5, JSON.stringify({ pillar, x, z }))
    }
  }
  const starts = new Map()
  const unique = new Set()
  for (const { id } of ZONE_LIST) for (const { x, z } of outdoorPoints(id)) unique.add([x, z].join(','))
  for (const spec of characters.filter(c => !c.playable)) {
    const site = getLandmark(spec.initialLocation)
    const group = starts.get(site.id) ?? []
    const point = companionStart(site, group.length)
    const floor = createZoneFloor(site.zone)
    assert.ok(floor.open(point), spec.name)
    assert.ok(
      group.every(other => dist(point, other) >= 2.25),
      spec.name,
    )
    verifyPath(floor, point, floor.route(point, site.approach), site.approach)
    group.push(point)
    starts.set(site.id, group)
    unique.add([point.x, point.z].join(','))
  }
  for (const room of INTERIORS) {
    for (const p of [room.spawn, room.exitDoor, ...room.spots.map(s => s.aim)])
      unique.add([room.id, p.x, p.z].join(','))
  }
  assert.ok(unique.size > 100)
  t.diagnostic(unique.size + ' 处跨空间不重复站位，含同伴、门口、信标和室内观察点')
})

test('扩容后的主要地标保留通道，外围街区与非桥面水域不可达', () => {
  assert.deepEqual(WORLD_BOUNDS, { left: -124, right: 124, back: -62, front: 62 })
  assert.equal(RIVER.front - RIVER.back, 11)
  const bridge = CONNECTORS.find(link => link.id === 'bridge')
  assert.equal(dist(bridge.north, bridge.south), 14)
  assert.equal(bridge.width, 7.6)
  const floor = createOverviewFloor()
  for (const x of [-116, -61, -7, 0, 7, 16, 28, 60, 108]) {
    const p = { x, z: bridge.from.z }
    assert.equal(floor.open(p), false)
    for (const z of ZONE_LIST) assert.equal(createZoneFloor(z.id).open(p), false)
  }
  for (const p of [
    { x: -122, z: 13 },
    { x: 119, z: 16 },
    { x: 0, z: 57 },
    { x: -62, z: -48 },
    { x: 81, z: -45 },
  ]) {
    assert.equal(floor.open(p), false)
    assert.equal(outdoorZoneAt(p), undefined)
  }
  const { park, circles } = getZone('town')
  assert.deepEqual([2 * park.rx, 2 * park.rz], [36, 22])
  assert.equal(circles.length, 2)
  for (const circle of circles) {
    assert.equal(circle.x, RIVER.bridgeX)
    assert.ok(floor.open(circle))
  }
  for (const [x, z] of park.cherry) {
    assert.equal(createZoneFloor('town').open({ x, z }), false)
    assert.equal(floor.open({ x, z }), false)
  }
  const campus = listZoneLandmarks('campus')
  for (const [i, a] of campus.entries()) {
    for (const b of campus.slice(i + 1)) {
      const dx = Math.max(0, Math.abs(a.x - b.x) - (a.w + b.w) / 2)
      const dz = Math.max(0, Math.abs(a.z - b.z) - (a.d + b.d) / 2)
      assert.ok(Math.hypot(dx, dz) >= 10, a.id + ' → ' + b.id)
    }
  }
  for (const zone of ZONE_LIST) {
    const local = createZoneFloor(zone.id)
    for (const p of [...zone.trees, ...(zone.palms ?? []), ...(zone.park?.benches ?? [])]) {
      assert.equal(local.open(p), false)
      assert.equal(floor.open(p), false)
    }
  }
})

test('从西翼教学楼步行到电车站与博物馆各需 25 至 40 秒，途中没有传送', t => {
  const start = getLandmark('teaching-building')
  for (const id of ['station', 'museum']) {
    const end = getLandmark(id)
    const route = walkRoute(start.zone, start.approach, end.zone, end.approach)
    let metres = 0,
      last = start.approach
    for (const point of route) {
      assert.ok(createZoneFloor(point.space).visible(last, point))
      metres += dist(last, point)
      last = point
    }
    assert.deepEqual(xy(last), end.approach)
    const seconds = metres / OUTDOOR.walk
    assert.ok(seconds >= 25 && seconds <= 40, id + ' ' + seconds)
    assert.ok(metres / OUTDOOR.run < seconds * 0.6)
    t.diagnostic(end.name + ' ' + metres.toFixed(1) + ' m，步行 ' + seconds.toFixed(1) + ' s')
  }
})

test('室内切到总览时按镜头空间取地名，桥上、公园和海滨优先显示当前地貌', () => {
  for (const room of INTERIORS) {
    assert.equal(placeName(room.id, room.spawn), room.name)
    assert.equal(placeName('overview', room.spawn), '未名之梦')
  }
  for (const b of BEACONS) assert.equal(placeName(b.zone, b.landPos), getLandmark(b.landmarkId).name)
  const bridge = CONNECTORS.find(link => link.id === 'bridge')
  for (const side of [bridge.fromZone, bridge.toZone]) assert.equal(placeName(side, bridge.from), bridge.name)
  assert.equal(placeName('town', getZone('town').park), '樱花苑')
  assert.equal(placeName('town', { x: 108, z: 17 }), '海滨漫步道')
})

test('四套总览在竖屏、方屏和宽屏内均容纳全镇边界及 11 米屋顶', () => {
  const { left, right, back, front } = WORLD_BOUNDS
  for (const { meta } of SCHEMES) {
    const middle = meta.hasElevation ? heightAt(0, 0) : 0
    for (const aspect of [9 / 19.5, 1, 16 / 9, 21 / 9, 32 / 9]) {
      const { distance, zoom, pitch } = overviewFrame(aspect, meta.camera)
      const camera = new T.PerspectiveCamera(meta.camera.fov, aspect, distance * 0.098, OUTDOOR.far)
      camera.zoom = zoom
      camera.position.set(0, middle + distance * Math.sin(pitch), distance * Math.cos(pitch))
      camera.lookAt(0, middle, 0)
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
      for (const x of [left, right])
        for (const z of [back, front])
          for (const y of meta.hasElevation ? [0, 11, 13.8] : [0, 11]) {
            const ndc = new T.Vector3(x, y, z).project(camera)
            assert.ok(
              Math.abs(ndc.x) < 0.95 && Math.abs(ndc.y) < 0.94 && Math.abs(ndc.z) < 1,
              JSON.stringify({ scheme: meta.id, aspect, x, y, z, ndc }),
            )
          }
    }
  }
})

test('寻路拒绝贴角、贴边、横穿和零长墙内线段，也允许掠过墙角的斜线', () => {
  const floor = new Floor(-10, 10, -10, 10, 0)
  floor.block(1, 2, 4, 2)
  for (const [a, b, clear] of [
    [[-2, 2], [0, 0], false],
    [[-2, 1], [4, 1], false],
    [[-3, 0], [4, 4], false],
    [[-2, 1.99], [0, 0], true],
    [[2, 2], [2, 2], false],
    [[4, 1], [4, 1], true],
    [[3.1, 1], [3.1, 3], true],
    [[3, 0], [3, 5], false],
  ]) {
    const p = { x: a[0], z: a[1] },
      q = { x: b[0], z: b[1] }
    assert.equal(floor.visible(p, q), clear)
    assert.equal(floor.visible(q, p), clear)
  }
})

test('8 间室内、29 处家具均可达，描述、门口和返回位置对齐', () => {
  assert.equal(INTERIORS.length, 8)
  assert.equal(INTERIORS.flatMap(r => r.spots).length, 29)
  assert.deepEqual(Object.keys(notes).sort(), ids(INTERIORS).sort())
  for (const room of INTERIORS) {
    const site = getLandmark(room.locationId)
    assert.equal(getInterior(site.interiorId), room)
    assert.equal(room.returnZone, site.zone)
    assert.deepEqual(room.returnPos, site.approach)
    const floor = createInteriorFloor(room.id)
    assert.deepEqual(ids(room.spots).sort(), Object.keys(notes[room.id]).sort())
    for (const spot of room.spots) {
      assert.ok(notes[room.id][spot.id].trim())
      assert.equal(floor.open(spot), false)
    }
    const door = floor.nearest(room.exitDoor)
    assert.ok(dist(door, room.exitDoor) < 1.7)
    allPairs(floor, [room.spawn, door, ...room.spots.map(s => s.aim)])
    verifyPath(floor, room.spawn, floor.route(room.spawn, room.exitDoor), door)
  }
})

test('玩家可从每个室内、室外与总览直传任意信标，非法来源或目的地被拒绝', () => {
  for (const from of [...ids(INTERIORS), ...ids(ZONE_LIST), 'overview']) {
    for (const beacon of BEACONS) {
      const plan = router.planPlayerBeaconTeleport(from, beacon.id)
      assert.deepEqual(plan, {
        kind: 'teleport',
        fromSpace: from,
        toZone: beacon.zone,
        toBeaconId: beacon.id,
        landPos: beacon.landPos,
      })
      assert.notEqual(plan.landPos, beacon.landPos)
      assert.ok(createZoneFloor(plan.toZone).open(plan.landPos))
    }
  }
  assert.equal(router.planPlayerBeaconTeleport('unknown', 'beacon:plaza'), null)
  assert.equal(router.planPlayerBeaconTeleport('campus', 'beacon:unknown'), null)
})

test('键盘走过两处接缝可双向切区，非路口和运河不能越界', () => {
  for (const link of CONNECTORS) {
    for (const direction of [1, -1]) {
      const space = direction === 1 ? link.fromZone : link.toZone
      const target = direction === 1 ? link.toZone : link.fromZone
      const dx = link.id === 'avenue' ? 0.6 * direction : 0
      const dz = link.id === 'bridge' ? -0.6 * direction : 0
      const start = { x: link.from.x - dx / 2, z: link.from.z - dz / 2 }
      const next = stepAcross(space, start, dx, dz)
      assert.equal(next.space, target)
      assert.ok(dist(next.pos, { x: start.x + dx, z: start.z + dz }) < 1e-6)
      assert.ok(createZoneFloor(target).open(next.pos))
    }
  }
  const seam = CONNECTORS.find(link => link.id === 'avenue')
  const offRoad = { x: seam.from.x - 0.7, z: seam.from.z - seam.width }
  assert.ok(createZoneFloor('campus').open(offRoad))
  assert.deepEqual(stepAcross('campus', offRoad, 1, 0), { space: 'campus', pos: offRoad })
  for (const side of [-1, 1]) {
    const bank = { x: RIVER.bridgeX + side * RIVER.bridgeWidth, z: RIVER.front + 0.55 }
    assert.ok(createZoneFloor('town').open(bank))
    assert.deepEqual(stepAcross('town', bank, 0, -0.8), { space: 'town', pos: bank })
  }
})

test('点击两侧楼面重叠的桥面后，键盘可以沿原方向继续过桥', () => {
  const link = CONNECTORS.find(c => c.id === 'bridge')
  for (const direction of [-1, 1]) {
    const from = direction < 0 ? 'town' : 'station'
    const to = direction < 0 ? 'station' : 'town'
    const goal = { x: link.from.x, z: link.from.z + direction * 0.45 }
    const zone = outdoorZoneAt(goal)
    assert.equal(zone.id, to)
    const end = walkRoute(from, getZone(from).spawn, zone.id, goal).at(-1)
    assert.deepEqual(xy(end), goal)
    const step = stepAcross(end.space, end, 0, direction * 0.4)
    assert.equal(step.space, to)
    assert.equal(step.pos.z, goal.z + direction * 0.4)
  }
})

test('点地寻路从三大区域分别走向 16 处地标，每一段都在正确的楼面内', () => {
  for (const zone of ZONE_LIST)
    for (const site of LANDMARKS) {
      const path = walkRoute(zone.id, zone.spawn, site.zone, site.approach)
      let pos = zone.spawn,
        space = zone.id
      for (const step of path) {
        if (step.space !== space) {
          assert.ok(
            CONNECTORS.some(
              link =>
                [link.fromZone, link.toZone].includes(space) &&
                [link.fromZone, link.toZone].includes(step.space) &&
                dist(link.from, pos) === 0,
            ),
          )
          assert.equal(dist(pos, step), 0)
          space = step.space
        }
        assert.ok(createZoneFloor(space).visible(pos, step))
        pos = step
      }
      assert.equal(space, site.zone)
      assert.deepEqual(xy(pos), site.approach)
    }
})

test('11 位同伴 × 16 地标，区内步行，跨区就近找信标、落地再步行', () => {
  for (const person of characters.filter(c => !c.playable))
    for (const site of LANDMARKS) {
      const start = getLandmark(person.initialLocation)
      const args = { fromSpace: start.zone, fromPos: start.approach, toLocationId: site.locationId }
      const trip = router.planNpcTrip(args)
      if (start.zone === site.zone) {
        assert.deepEqual(
          trip.map(s => s.type),
          ['walk'],
        )
        verifyPath(createZoneFloor(start.zone), start.approach, trip[0].waypoints, site.approach)
      } else {
        assert.deepEqual(
          trip.map(s => s.type),
          ['walk', 'beacon-teleport', 'walk'],
        )
        const [before, warp, after] = trip
        const source = getBeacon(warp.fromBeaconId),
          dest = getBeacon(site.beaconId)
        assert.equal(before.space, start.zone)
        assert.equal(source.zone, start.zone)
        assert.equal(
          dist(source.landPos, start.approach),
          Math.min(...listZoneBeacons(start.zone).map(b => dist(b.landPos, start.approach))),
        )
        assert.equal(warp.toBeaconId, site.beaconId)
        assert.equal(warp.toZone, site.zone)
        assert.deepEqual(warp.landPos, dest.landPos)
        assert.equal(after.space, site.zone)
        verifyPath(createZoneFloor(start.zone), start.approach, before.waypoints, source.landPos)
        verifyPath(createZoneFloor(site.zone), warp.landPos, after.waypoints, site.approach)
      }
      const walking = router.planNpcTrip({ ...args, preferBeacon: false })
      assert.ok(walking.length && walking.every(s => ['walk', 'zone-transition'].includes(s.type)))
      assert.deepEqual(walking.at(-1).waypoints.at(-1), site.approach)
    }
})

function geometryCheck(root) {
  root.updateWorldMatrix(true, true)
  const bounds = new T.Box3().setFromObject(root)
  assert.ok(!bounds.isEmpty())
  assert.ok([...bounds.min, ...bounds.max].every(Number.isFinite))
  root.traverse(node => assert.ok(node.matrixWorld.elements.every(Number.isFinite), node.name))
}

test('四套地形的元数据、工厂与无 DOM 绘制契约一致，切区和三种天气可循环更新', () => {
  assert.equal(typeof document, 'undefined')
  assert.deepEqual(
    SCHEMES.map(s => s.meta.id),
    ['grand', 'hakoniwa', 'watercolor', 'terrace'],
  )
  assert.deepEqual(
    SCHEMES.map(s => s.meta),
    [grand, hakoniwa, watercolor, terrace],
  )
  assert.deepEqual(
    SCHEMES.map(s => s.build),
    [buildOutdoorTerrain, buildHakoniwaTerrain, buildWatercolorTerrain, buildTerraceTerrain],
  )
  assert.deepEqual(
    SCHEMES.map(s => s.meta.shortName),
    ['大城镇', '浮空箱庭', '水彩绘本', '阶梯山城'],
  )
  for (const { meta, build } of SCHEMES) {
    const terrain = build()
    assert.equal(terrain.meta, meta)
    assert.equal(terrain.heightAt, meta === terrace ? heightAt : undefined)
    assert.ok(terrain.root.isGroup && terrain.trees.length > 0)
    assert.ok(meta.name && meta.subtitle && meta.buildingStyle)
    const { width, zoomMin, zoomMax, pitch, overviewPitch, fov } = meta.camera
    assert.ok(zoomMin < width && width < zoomMax && pitch < overviewPitch && fov > 0)
    for (const zone of ZONE_LIST) {
      const deck = terrain.zoneGroups[zone.id]
      const paving = deck.getObjectByName(zone.id + '-paving')
      assert.ok(paving.material.map.isTexture && paving.scale.x > 1 && paving.scale.y > 1, meta.id)
    }
    for (const zone of [...ids(ZONE_LIST), 'overview', 'campus']) {
      terrain.setFocusZone(zone)
      for (const weather of ['sun', 'eve', 'rain']) {
        const [color, near, far] = meta.fog[weather]
        assert.ok(meta.sky[weather] && color && near < far)
        terrain.update(3, 1 / 60, weather)
      }
      assert.ok(Object.values(terrain.zoneGroups).every(g => g.visible))
    }
    geometryCheck(terrain.root)
  }
})

test('阶梯山城 16 地标完整占地高差不超过 1 厘米，门口、信标和落点与地基齐平', t => {
  let max = 0
  for (const site of LANDMARKS) {
    const heights = []
    for (let i = -8; i <= 8; i++)
      for (let j = -8; j <= 8; j++) heights.push(heightAt(site.x + (site.w * i) / 16, site.z + (site.d * j) / 16))
    const beacon = getBeacon(site.id)
    for (const p of [site.door, site.approach, beacon, beacon.landPos]) heights.push(heightAt(p.x, p.z))
    const spread = Math.max(...heights) - Math.min(...heights)
    assert.ok(spread <= 0.01, site.id + ' ' + spread)
    max = Math.max(max, spread)
  }
  t.diagnostic('每处地基 17 × 17 个采样点，最大高差 ' + max + ' 米')
  assert.equal(heightAt(-58, 12), 2.8)
  assert.equal(heightAt(4, 12), 1.2)
  assert.equal(heightAt(RIVER.bridgeX, (RIVER.front + RIVER.back) / 2), 2.6)
  assert.equal(heightAt(RIVER.bridgeX, -40.5), 1.6)
})

function walkingCamera(lens, player, y, yaw = OUTDOOR.yaw) {
  const { fov, pitch, width } = lens
  const camera = new T.PerspectiveCamera(fov, 1280 / 784, 0.08, OUTDOOR.far)
  const range = width / (2 * Math.tan(T.MathUtils.degToRad(fov / 2)) * camera.aspect)
  const target = new T.Vector3(player.x, y + OUTDOOR.eye, player.z)
  const flat = range * Math.cos(pitch)
  camera.position.set(Math.sin(yaw) * flat, range * Math.sin(pitch), Math.cos(yaw) * flat).add(target)
  camera.lookAt(target)
  camera.setViewOffset(1280, 784, 0, -784 * OUTDOOR.headroom, 1280, 784)
  camera.updateMatrixWorld()
  return camera
}

test('四种出生镜头在 1280 × 784 下给中枢天线与顶部导航留出空间', () => {
  const spawn = getZone('campus').spawn
  const nexus = getBeacon('plaza')
  for (const { meta } of SCHEMES) {
    const base = meta.hasElevation ? heightAt(spawn.x, spawn.z) : 0
    const camera = walkingCamera(meta.camera, spawn, base)
    for (const side of [-1, 1]) {
      const tip = new T.Vector3(nexus.x + side * 0.5, base + 6.321, nexus.z).project(camera)
      assert.ok(Math.abs(tip.x) < 1 && (1 - tip.y) * 392 > 80 && tip.y > 0, meta.id)
    }
  }
})

test('地面拾取从屏幕反投影到学院、双向斜坡和拱桥可见面，误差小于 1 厘米', t => {
  const picker = new T.Raycaster()
  let count = 0,
    max = 0
  function check(camera, player, x, z, height) {
    const target = new T.Vector3(x, height?.(x, z) ?? 0, z)
    const ndc = target.clone().project(camera)
    assert.ok(Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1, JSON.stringify({ player, x, z, ndc }))
    picker.setFromCamera(ndc, camera)
    const hit = intersectGround(picker.ray, player, height)
    assert.ok(hit)
    const error = hit.distanceTo(target)
    assert.ok(error < 0.01, JSON.stringify({ player, x, z, hit, error }))
    max = Math.max(max, error)
    count++
  }
  const spawn = getZone('campus').spawn
  for (const { meta } of SCHEMES) {
    const height = meta.hasElevation ? heightAt : undefined
    check(walkingCamera(meta.camera, spawn, height?.(spawn.x, spawn.z) ?? 0), spawn, -64, 19, height)
  }
  for (const sign of [-1, 1]) {
    const player = { x: -3 - sign * 6, z: 12 }
    const camera = walkingCamera(terrace.camera, player, heightAt(player.x, player.z), (-sign * Math.PI) / 2)
    for (let i = 0; i <= 120; i++) check(camera, player, -9 + i / 10, 12, heightAt)
    const source = { x: RIVER.bridgeX, z: sign === 1 ? -24 : -39 }
    const view = walkingCamera(terrace.camera, source, heightAt(source.x, source.z), sign === 1 ? 0 : Math.PI)
    for (let i = 0; i <= 55; i++)
      check(view, source, source.x, (RIVER.front + RIVER.back) / 2 + (sign * i) / 10, heightAt)
  }
  // The same pixel can also meet the far bank. The player sees the near crown.
  const north = { x: RIVER.bridgeX, z: -40 }
  check(walkingCamera(terrace.camera, north, 1.6, Math.PI), north, north.x, -29.4, heightAt)
  assert.equal(intersectGround(new T.Ray(new T.Vector3(0, 3, 0), new T.Vector3(1, 0, 0)), north, heightAt), null)
  t.diagnostic(count + ' 条射线，最大三维误差 ' + (max * 1000).toFixed(3) + ' 毫米')
})

test('合影两排各自居中，挥手时相邻团子的耳尖、发饰和描边仍有净空', t => {
  const dolls = characters.map(spec => createTuanzi(spec))
  const rows = [[], []]
  for (const [i, doll] of dolls.entries()) {
    const { x, y, z, yaw } = groupPose(i)
    doll.root.position.set(x, y, z)
    doll.face(yaw)
    const bounds = new T.Box3()
    for (const time of [0, 0.125, 0.25, 0.375, 0.5]) {
      if (time > 0) doll.setExpression('happy')
      doll.update(time, 0.125, { y, bounceBoost: 1.6 * Math.abs(Math.sin(time * Math.PI * 2)) })
      doll.root.updateMatrixWorld()
      bounds.expandByObject(doll.bodyPivot, true)
    }
    rows[y > 0 ? 0 : 1].push({ id: doll.id, x, bounds })
  }
  assert.deepEqual(
    rows.map(row => row.length),
    [7, 6],
  )
  let gap = Infinity
  for (const row of rows) {
    for (const [i, doll] of row.entries()) {
      assert.ok(Math.abs(doll.x + row.at(-1 - i).x) < 1e-6)
      if (!i) continue
      const previous = row[i - 1]
      const clearance = doll.bounds.min.x - previous.bounds.max.x
      assert.ok(clearance > 0.08, previous.id + ' / ' + doll.id + ' ' + clearance)
      gap = Math.min(gap, clearance)
    }
  }
  assert.ok(Math.max(...rows[0].map(d => d.bounds.max.z)) < Math.min(...rows[1].map(d => d.bounds.min.z)))
  t.diagnostic('最小横向净空 ' + (gap * 100).toFixed(1) + ' 厘米')
})

test('终点站十二根柱脚的金边外挑，基座、金边与钢柱沿高度依次相接', () => {
  const spec = getLandmark('station')
  const { root } = buildOutdoorBuildings([spec])
  root.updateMatrixWorld()
  const boxes = []
  const matrix = new T.Matrix4()
  root.traverse(node => {
    if (!node.isInstancedMesh || node.geometry.type !== 'BoxGeometry') return
    for (let i = 0; i < node.count; i++) {
      node.getMatrixAt(i, matrix)
      matrix.premultiply(node.matrixWorld)
      const center = new T.Vector3().setFromMatrixPosition(matrix)
      const size = new T.Vector3().setFromMatrixScale(matrix)
      boxes.push({ center, size })
    }
  })
  const posts = spec.obstacles.slice(4)
  assert.equal(posts.length, 12)
  for (const post of posts) {
    const parts = boxes.filter(b => dist(b.center, post) < 1e-5).sort((a, b) => a.center.y - b.center.y)
    assert.equal(parts.length, 3)
    const [foot, trim, shaft] = parts
    for (const [below, above] of [
      [foot, trim],
      [trim, shaft],
    ]) {
      assert.ok(Math.abs(below.center.y + below.size.y / 2 - (above.center.y - above.size.y / 2)) < 1e-5)
    }
    for (const axis of ['x', 'z']) assert.ok(trim.size[axis] > foot.size[axis] && foot.size[axis] > shaft.size[axis])
  }
})

test('Node 无 DOM 构造并更新全部模型、表情、光柱、巡游光环和五层团子塔', () => {
  assert.equal(typeof document, 'undefined')
  assert.deepEqual(EXPRESSIONS, ['idle', 'happy', 'surprised', 'focus', 'sleepy'])
  const registry = new AssetRegistry(manifest, { enableRemoteGlb: false })
  const options = { assetRegistry: registry }
  const scene = new T.Scene()
  const dolls = characters.map(spec => {
    const doll = createTuanzi(spec, { ...options, showMarker: spec.playable })
    scene.add(doll.root)
    assert.ok(doll.headTopSocket.position.y > 0)
    assert.ok(doll.root.getObjectByName('Face'))
    assert.ok(doll.root.getObjectByName('ToonOutline'))
    for (const expression of EXPRESSIONS) {
      assert.ok(createFaceTexture(spec, expression).isTexture)
      doll.setExpression(expression)
      doll.update(1, 1 / 60, { walking: true, dx: 1 })
    }
    doll.face(0.5)
    doll.setTeleportProgress('out', 0.7)
    assert.ok(doll.bodyPivot.position.y > 0)
    doll.setTeleportProgress('in', 1)
    geometryCheck(doll.root)
    return doll
  })
  for (let i = 1; i < 5; i++) {
    dolls[i - 1].stackOnTop(dolls[i])
    assert.equal(dolls[i].root.parent, dolls[i - 1].headTopSocket)
    assert.ok(!dolls[i].root.getObjectByName('ContactShadow').visible)
    dolls[i].update(2, 1 / 60, { x: 42, z: 64 })
    assert.deepEqual(dolls[i].root.position.toArray(), [0, 0, 0])
  }
  assert.throws(() => dolls[4].stackOnTop(dolls[0]), /circular/i)
  for (let i = 3; i >= 0; i--) {
    dolls[i].stackOnTop(null)
    assert.equal(dolls[i + 1].root.parent, scene)
  }
  const ring = createWaypointRing()
  ring.update(3)
  geometryCheck(ring.root)
  const effects = new T.Group(),
    beam = createTeleportBeam(effects)
  beam.spawn({ x: 1, z: 2 })
  beam.spawn({ x: 3, z: 4 }, '#ffeabe')
  beam.update(0.2)
  geometryCheck(effects)
  assert.ok(effects.children.some(child => child.visible))
  beam.update(2)
  assert.ok(effects.children.every(child => !child.visible))

  const terrain = buildOutdoorTerrain(),
    buildings = buildOutdoorBuildings(LANDMARKS, options)
  assert.equal(buildings.byId.size, 16)
  for (const name of ['CanalBridge', 'EastCape', 'CoastalDistricts']) assert.ok(terrain.root.getObjectByName(name))
  buildings.root.updateMatrixWorld()
  for (const { spec, holder } of buildings.byId.values()) {
    const anchor = holder.getObjectByName('DoorAnchor').getWorldPosition(new T.Vector3())
    assert.ok(dist(anchor, spec.door) < 1e-5, spec.id)
    const bounds = new T.Box3().setFromObject(holder)
    assert.ok(Math.abs(bounds.max.y - spec.h) < 0.15, spec.id + ' ' + bounds.max.y)
  }
  const roof = buildings.byId.get('station').holder.getObjectByName('StationCanopy')
  const bays = roof.children.filter(child => child.name.startsWith('StationBay-'))
  assert.equal(bays.length, 5)
  assert.ok(
    bays.every(bay =>
      bay.children.some(part => part.isMesh && part.material.transparent && part.geometry.type === 'CylinderGeometry'),
    ),
  )
  assert.ok(new T.Box3().setFromObject(roof).getSize(new T.Vector3()).x >= 31.5)
  for (const zone of [...ids(ZONE_LIST), 'overview']) {
    terrain.setFocusZone(zone)
    for (const group of Object.values(terrain.zoneGroups)) assert.ok(group.visible)
    for (const item of buildings.byId.values()) item.setFocused(item.spec.zone === zone)
  }
  for (const theme of ['sun', 'eve', 'rain']) terrain.update(3, 1 / 60, theme)
  geometryCheck(terrain.root)
  geometryCheck(buildings.root)
  for (const spec of INTERIORS) {
    const room = buildInteriorDiorama(spec, options)
    for (const theme of ['sun', 'eve', 'rain']) room.update(2, 1 / 60, theme)
    assert.ok(room.root.getObjectByName('DoorAnchor'))
    for (const spot of spec.spots) assert.ok(room.root.getObjectByName(spot.id))
    geometryCheck(room.root)
  }
  for (const spec of BEACONS) {
    const beacon = createBeacon(spec, options)
    beacon.triggerPulse()
    beacon.update(1, 1 / 60, { near: true })
    beacon.update(2, 0.1, { active: false })
    geometryCheck(beacon.root)
  }
  for (const slot of registry.getStatus()) {
    assert.equal(slot.source, 'procedural')
    assert.equal(slot.mountedCount, slot.slotId === 'prop_beacon_small' ? 15 : 1)
  }
})

test('GLB 场景标准化和热换保留挂点，同槽多实例、恢复和导入失败互不污染', async () => {
  const model = new T.Group()
  for (const key of ['Face', 'DoorAnchor', 'HeadTopSocket']) {
    const child = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ color: '#ffeecc' }))
    child.name = key
    model.add(child)
  }
  const scene = normalizeGlbScene(model, { scale: 2, yOffset: 0.5, rotationY: 1, stylize: 'lambert' })
  assert.ok(scene.hooks.face.material.isMeshLambertMaterial)
  assert.equal(scene.hooks.headTopSocket.name, 'HeadTopSocket')
  assert.equal(scene.hooks.doorAnchor.name, 'DoorAnchor')
  assert.equal(scene.position.y, 0.5)
  assert.equal(scene.rotation.y, 1)
  assert.equal(scene.scale.x, 2)
  const registry = new AssetRegistry(manifest, { enableRemoteGlb: false })
  const slot = 'prop_beacon_small'
  const handles = [0, 1].map(() => registry.mount(slot, new T.Group(), () => new T.Group()))
  const original = handles.map(h => h.current)
  const file = new Blob([
    JSON.stringify({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'HeadTopSocket' }],
    }),
  ])
  const swap = await registry.swapFromFile(slot, file)
  assert.ok(swap.ok)
  assert.equal(swap.count, 2)
  assert.notEqual(handles[0].current, handles[1].current)
  assert.ok(handles.every(h => h.source === 'file' && h.hooks.headTopSocket))
  await assert.rejects(() => registry.swapFromFile(slot, new Blob(['bad gltf'])))
  assert.ok(handles.every(h => h.source === 'file'))
  registry.resetSlot(slot)
  for (const [i, h] of handles.entries()) {
    assert.equal(h.source, 'procedural')
    assert.equal(h.current, original[i])
  }
})

test('Python 编译两个 Blender 模板，不导入 bpy 或生成缓存文件', () => {
  const files = ['generate_tuanzi_template.py', 'generate_building_template.py'].map(name =>
    localFile('../blender/' + name),
  )
  execFileSync(
    process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    [
      '-B',
      '-c',
      'import pathlib,sys\nfor path in sys.argv[1:]: compile(pathlib.Path(path).read_bytes(), path, "exec")',
      ...files,
    ],
    { windowsHide: true },
  )
})

test('回环服务提供自包含双页、静态文件和 HEAD，拒绝越界路径、其他主机名与写入', { timeout: 30000 }, async t => {
  const server = spawn(process.execPath, [localFile('../server.mjs')], {
    env: { ...process.env, SOLA_DIORAMA_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const closed = once(server, 'close')
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill()
    await closed
  })
  let port
  for await (const line of createInterface({ input: server.stdout })) {
    const match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(line)
    if (match) {
      port = Number(match[1])
      break
    }
  }
  assert.ok(port)
  function query(path, method = 'GET', headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, response => {
        const data = []
        response.on('data', part => data.push(part))
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            body: Buffer.concat(data).toString(),
            type: response.headers['content-type'],
          }),
        )
        response.on('error', reject)
      })
      req.on('error', reject)
      req.end()
    })
  }
  assert.equal((await query('/ready')).body, 'sola-diorama')
  for (const [path, filename] of [
    ['/', 'index.html'],
    ['/showcase', 'showcase.html'],
  ]) {
    const page = await query(path)
    assert.equal(page.status, 200)
    assert.match(page.type, /text\/html/)
    assert.match(page.body, /<html lang="zh-CN" data-models="[^"]*">/)
    assert.equal((await query('/' + filename)).body, page.body)
    const offline = await readFile(localFile('../dist/' + filename), 'utf8')
    assert.match(offline, /<style>/)
    assert.match(offline, /<script>/)
    assert.match(offline, /Three.js r180/)
    if (filename === 'index.html') {
      assert.match(offline, /id="schemes"/)
      for (const { meta } of SCHEMES) assert.ok(offline.includes(meta.name), meta.id)
      for (const room of INTERIORS) assert.ok(offline.includes(room.name), room.id)
    }
    for (const spec of characters) assert.ok(offline.includes(spec.name), spec.id)
    assert.doesNotMatch(offline, /<script\s+src=|<link\s+rel="stylesheet"|<!--(?:STYLE|CODE)-->/)
  }
  const json = await query('/assets/manifest.json?v=1')
  assert.match(json.type, /application\/json/)
  assert.deepEqual(JSON.parse(json.body), manifest)
  const head = await query('/assets/roster.json', 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.body, '')
  for (const path of [
    '/assets/../package.json',
    '/assets/%2e%2e%2fpackage.json',
    '/assets/%2e.%5cpackage.json',
    '/assets/C%3A/other.json',
    '/assets/%00.glb',
    '/assets/nonexistent.glb',
    '/src/pages/world-app.js',
  ]) {
    assert.equal((await query(path)).status, 404, path)
  }
  assert.equal((await query('/assets/%ff.json')).status, 400)
  assert.equal((await query('/', 'GET', { Host: 'not-loopback.invalid' })).status, 403)
  assert.equal((await query('/assets/manifest.json', 'POST')).status, 405)
})
