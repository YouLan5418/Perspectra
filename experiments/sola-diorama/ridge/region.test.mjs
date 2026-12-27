import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Raycaster, Scene, Vector3 } from 'three'
import roster from '../assets/roster.json' with { type: 'json' }
import { companions } from './cast.js'
import { followCamera } from './camera.js'
import { buildGround } from './terrain.js'
import { buildScenery } from './scenery.js'
import { buildWalk, createTour } from './walk.js'
import { bridges, pierDeck, places, roads, streets, site, distance, makeTour } from './region.js'
import { plots, pitch, track, bendX, laneRadius, outerRadius, trackPoint, onField } from './district.js'
import { rooms, venues, roomAt } from './venues.js'

const ground = buildGround()
const walk = buildWalk(ground)
const scene = new Scene()
buildScenery(scene, ground, walk, { value: 0 })
scene.updateMatrixWorld()

test('所有落点与原有团子均在可站立地面，涨潮只关闭潮间石滩', () => {
  for (const place of places) {
    assert.ok(walk.canStand(place.x, place.z, false), place.name)
    assert.equal(walk.canStand(place.x, place.z, true), place.id !== 'shoal', place.name)
    assert.ok(Math.abs(ground.height(place.x, place.z) - place.y) < 0.5, place.name)
  }
  for (const actor of roster.characters.filter(a => !a.playable)) {
    const [x, z] = companions[actor.id]
    assert.ok(walk.canStand(x, z, true), actor.name)
  }
})

test('所有主路和支路的中心线都能用手动移动的同一套碰撞逻辑双向通过', () => {
  for (const road of roads) {
    for (const order of [road.samples, road.samples.slice().reverse()]) {
      const p = { x: order[0].x, z: order[0].z }
      for (const q of order.slice(1)) {
        walk.move(p, q.x - p.x, q.z - p.z, !road.tidal)
        assert.ok(distance(p, q) < 0.001, road.from + ' / ' + road.to + ' @ ' + q.x.toFixed(1) + ',' + q.z.toFixed(1))
      }
    }
  }
})

test('能从水面上方过两座桥和栈桥，冲刺不会穿过护栏、房屋或落入深水', () => {
  for (const b of bridges) {
    assert.ok(ground.terrain(b.x, b.z) < 0)
    assert.equal(ground.height(b.x, b.z), b.y)
    const p = { x: b.x, z: b.z }
    walk.move(p, b.width, 0, true)
    assert.ok(p.x > b.x + 2 && p.x < b.x + b.width / 2)
  }
  const home = { x: site.home.x, z: site.home.z }
  walk.move(home, 0, -18, false)
  const wall = plots.home.z + plots.home.d / 2
  assert.ok(home.z > wall && home.z < wall + 1)
  const b = pierDeck,
    end = b.start + b.step * b.n
  const pier = { x: b.x, z: b.start - 1 }
  walk.move(pier, 0, 60, true)
  assert.ok(pier.z > end - 1 && pier.z <= end)
  assert.equal(ground.height(pier.x, pier.z), b.y)
  assert.ok(!walk.canStand(b.x, end + 2))
})

for (const high of [false, true]) {
  test((high ? '涨潮绕行' : '低潮踏石') + '环线中央及左右各 1.3 米全程可通行', () => {
    const track = makeTour(high)
    assert.equal(
      track.stops.some(s => s.id === 'shoal'),
      !high,
    )
    assert.equal(
      track.stops.some(s => s.id === 'station'),
      high,
    )
    for (let d = 0; d < track.length; d += 0.19) {
      const p = track.at(d),
        q = track.at(d + 0.1)
      const a = Math.atan2(q.z - p.z, q.x - p.x)
      for (const offset of [-1.3, 0, 1.3]) {
        const x = p.x + offset * Math.sin(a),
          z = p.z - offset * Math.cos(a)
        if (!walk.canStand(x, z, high)) assert.fail('环线 ' + d.toFixed(1) + 'm，偏移 ' + offset + 'm')
      }
    }
  })
}

test('从途中出发，暂停与续跑不丢进度，跑完一圈停在原出发点', () => {
  const tour = createTour()
  const p = { ...site.wind }
  assert.equal(tour.begin(p, false), false)
  tour.advance(p, 245)
  const left = tour.left
  tour.stop()
  tour.advance(p, 100)
  assert.equal(tour.left, left)
  tour.begin(p, false)
  assert.equal(tour.left, left)
  assert.equal(tour.advance(p, left + 5), true)
  assert.ok(!tour.active && tour.progress === 1 && distance(p, site.wind) < 0.001)
})

test('主楼、店铺和住宅整片地基平整，街巷都能走到门前', () => {
  const blocks = Object.values(plots)
  for (const { id, x, z, w, d } of blocks) {
    const y = ground.height(x, z)
    for (let dx = -w / 2; dx <= w / 2; dx += 0.5) {
      for (let dz = -d / 2; dz <= d / 2; dz += 0.5) {
        if (Math.abs(ground.height(x + dx, z + dz) - y) > 0.01) assert.fail('地基不平 ' + id)
      }
    }
    assert.ok(walk.canStand(x, z + d / 2 + 1, true), id)
  }
  for (const street of streets) {
    const p = { x: street[0][0], z: street[0][1] }
    assert.ok(walk.canStand(p.x, p.z, true))
    for (const [x, z] of street.slice(1)) {
      walk.move(p, x - p.x, z - p.z, true)
      assert.ok(distance(p, { x, z }) < 0.001, '街巷受阻 ' + street[0] + ' → ' + [x, z])
    }
  }
  assert.ok(plots['teaching-building'].h >= 24 && plots['teaching-building'].floors === 6)
  assert.ok(plots.rehearsal.h > plots.home.h * 2)
  assert.ok(distance(site.plaza, site.town) > 200)
})

test('球场、八条跑道和弯道都在同一平面，第一道实测一圈 400 米', () => {
  assert.deepEqual([pitch.length, pitch.width, track.lanes], [105, 68, 8])
  for (let x = -52; x <= 52; x++)
    for (let z = -34; z <= 34; z++) {
      assert.ok(walk.canStand(pitch.x + x, pitch.z + z, true))
      assert.equal(ground.height(pitch.x + x, pitch.z + z), pitch.y)
    }
  // Sample every lane independently from the tour's distance counter.
  for (let i = 0; i < track.lanes; i++) {
    let last,
      measured = 0
    for (let d = 0; d <= 400; d += 0.25) {
      const p = trackPoint(d)
      const cx = pitch.x + Math.min(bendX, Math.max(-bendX, p.x - pitch.x))
      const x = p.x + ((p.x - cx) * i * track.lane) / laneRadius
      const z = p.z + ((p.z - pitch.z) * i * track.lane) / laneRadius
      assert.ok(onField({ x, z }) && walk.canStand(x, z, true))
      assert.equal(ground.height(x, z), pitch.y)
      if (last) measured += distance(last, { x, z })
      last = { x, z }
    }
    assert.ok(Math.abs(measured - (400 + 2 * Math.PI * i * track.lane)) < 0.01, '跑道 ' + (i + 1))
  }
})

test('操场环游沿第一道，暂停续跑后返回起跑线，出场后可继续全图环游', () => {
  const p = { ...site.field },
    tour = createTour()
  assert.ok(!tour.begin(p, false))
  assert.ok(tour.runningLap)
  assert.equal(tour.left, 400)
  const foot = { ...p }
  for (let d = 1; d <= 400; d++) {
    if (d === 99) {
      tour.stop()
      tour.begin(p, false)
      assert.equal(tour.left, 302)
    }
    assert.equal(tour.advance(p, 1), d === 400)
    walk.move(foot, p.x - foot.x, p.z - foot.z, false)
    assert.ok(distance(foot, p) < 0.001)
  }
  assert.ok(distance(p, site.field) < 0.001 && !tour.active)
  Object.assign(p, site.plaza)
  tour.begin(p, true)
  assert.ok(!tour.runningLap)
  assert.equal(tour.left, makeTour(true).length)
})

test('跟随镜头两圈均在地面上且不穿建筑，贴墙时仍然看得到团子', () => {
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 720
  const cam = followCamera(ground, walk),
    tour = createTour()
  cam.camera.aspect = innerWidth / innerHeight
  for (const high of [false, true]) {
    const p = { ...site.plaza }
    tour.begin(p, high)
    cam.place(p.yaw)
    while (tour.active) {
      tour.advance(p, 0.95)
      cam.update(p, tour, 0.05)
      const { x, y, z } = cam.camera.position
      assert.ok(y > ground.height(x, z) + 0.1)
      assert.ok(!walk.blocked(x, z, y, 0.075, true))
    }
  }
  const p = { x: plots.home.x, z: plots.home.z + plots.home.d / 2 + 0.56 }
  cam.place(Math.PI)
  cam.update(p, tour, 1 / 60)
  const head = new Vector3(p.x, ground.height(p.x, p.z) + 0.92, p.z)
  assert.ok(cam.camera.position.distanceTo(head) > 2.4)
  assert.ok(Math.abs(head.project(cam.camera).y) < 0.5)
})

test('背靠门廊、站棚和校门时，实际绘制的几何体不会截断镜头到团子的视线', () => {
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 720
  const cam = followCamera(ground, walk),
    tour = createTour()
  cam.camera.aspect = innerWidth / innerHeight
  // Test against rendered meshes independently of the collision boxes.
  for (const [name, x, z, high] of [
    ['阿布家', plots.home.x, plots.home.z + plots.home.d / 2 + 0.56, false],
    ['家庭餐厅', plots.restaurant.x, plots.restaurant.z + plots.restaurant.d / 2 + 0.6, false],
    ['学院商店', plots.shop.x, plots.shop.z + plots.shop.d / 2 + 0.6, false],
    ['排练室', plots.rehearsal.x, plots.rehearsal.z + plots.rehearsal.d / 2 + 0.6, true],
    [
      '教学楼',
      plots['teaching-building'].x,
      plots['teaching-building'].z + plots['teaching-building'].d / 2 + 0.6,
      true,
    ],
    ['跨河车站', site.station.x, site.station.z - 3.4, true],
    ['学院校门', site.gate.x, site.gate.z, true],
  ]) {
    assert.ok(walk.canStand(x, z), name)
    cam.place(Math.PI)
    cam.aim.high = high
    cam.update({ x, z }, tour, 1 / 60)
    const eye = cam.camera.position
    const toHero = new Vector3(x, ground.height(x, z) + 0.56, z).sub(eye)
    const ray = new Raycaster(eye, toHero.clone().normalize(), 0, toHero.length())
    ray.camera = cam.camera
    const hits = ray.intersectObjects(scene.children)
    assert.equal(hits.length, 0, name)
  }
})

test('在操场拉近鸟瞰图后，横屏和竖屏都能看到两端弯道', () => {
  for (const [w, h] of [
    [1280, 720],
    [390, 844],
  ]) {
    const view = followCamera(ground, walk)
    view.camera.aspect = w / h
    view.aim.wide = true
    view.zoom(-4000)
    view.update(site.field, createTour(), 1 / 60)
    const mid = new Vector3(pitch.x, pitch.y, pitch.z).project(view.camera)
    assert.ok(Math.hypot(mid.x, mid.y) < 0.001)
    for (const end of [-1, 1]) {
      for (let i = -90; i <= 90; i += 5) {
        const a = (i * Math.PI) / 180
        const x = pitch.x + end * (bendX + outerRadius * Math.cos(a))
        const z = pitch.z + outerRadius * Math.sin(a)
        const ndc = new Vector3(x, pitch.y, z).project(view.camera)
        assert.ok(Math.abs(ndc.x) < 0.99 && Math.abs(ndc.y) < 0.99)
      }
    }
  }
})

function doorFixture() {
  const space = new Scene()
  const foot = buildWalk(ground)
  const art = buildScenery(space, ground, foot, { value: 0 })
  const tick = (p, seconds = 1) => {
    art.update(1, p, seconds, false, false)
    space.updateMatrixWorld()
  }
  return { space, foot, tick }
}

test('三处门都能从街道步行和冲刺进出，门板的位置与其阻挡范围一致', () => {
  const { space, foot, tick } = doorFixture()
  for (const room of rooms) {
    const {
      siteId,
      id,
      plot: { x },
      front,
    } = room
    const sitePos = site[siteId]
    const entry = { x, z: front + 2 }
    tick(site.plaza)
    assert.equal(space.getObjectByName(room.spec.id), undefined)
    // Recreate the same time steps, speed and collision order as the browser.
    for (const [dt, speed] of [
      [1 / 60, 5.6],
      [0.12, 10.5],
    ]) {
      const p = { x: sitePos.x, z: sitePos.z }
      tick(p)
      assert.ok(!foot.canStand(x, front))
      const first = space.getObjectByName(room.spec.id)
      const left = space.getObjectByName('house:' + id).getObjectByName('door:-1')
      const closed = left.position.x
      tick(entry, 0.095)
      assert.ok(left.position.x < closed)
      assert.ok(foot.canStand(x, front))
      assert.ok(!foot.canStand(x + 1.05, front))
      tick(p)
      for (const sign of [-1, 1]) {
        const goal = sign < 0 ? front - 3 : sitePos.z
        for (let n = 0; n < 600 && (goal - p.z) * sign > 1e-6; n++) {
          const step = Math.min(speed * dt, Math.abs(goal - p.z))
          foot.move(p, 0, sign * step, true)
          tick(p, dt)
        }
        assert.ok(Math.abs(p.z - goal) < 1e-5, id + ' ' + sign)
        assert.equal(roomAt(p.x, p.z), sign < 0 ? room : undefined)
      }
      tick(p)
      assert.equal(left.position.x, closed)
      assert.ok(!foot.canStand(x, front))
      assert.equal(first, space.getObjectByName(room.spec.id))
    }
    tick({ x: x + 4.5, z: front + 1 })
    const beside = { x: x + 4.5, z: front + 1 }
    foot.move(beside, 0, -7, false)
    assert.ok(beside.z > front)
  }
})

test('同一房间里每件家具可绕行到原互动点，无法从后墙、侧墙或窗户穿出去', () => {
  const { foot, tick } = doorFixture()
  for (const v of rooms) {
    const { spec, scale, plot, front, center, width, depth } = v
    const world = p => ({ x: plot.x + p.x * scale, z: center + p.z * scale })
    const start = world(spec.spawn)
    tick(start)
    assert.ok(foot.canStand(...v.seat))
    assert.equal(roomAt(...v.seat), v)
    for (const o of spec.obstacles) {
      const p = world(o)
      assert.ok(!foot.canStand(p.x, p.z), o.label)
    }
    const resolution = 0.2
    const queue = [start],
      reached = new Set()
    for (let i = 0; i < queue.length; i++) {
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const p = { x: queue[i].x + dx * resolution, z: queue[i].z + dz * resolution }
        const key = p.x.toFixed(1) + ',' + p.z.toFixed(1)
        if (reached.has(key) || p.z >= front || !foot.canStand(p.x, p.z)) continue
        assert.ok(p.z > front - depth - 0.2 && Math.abs(p.x - plot.x) < width / 2, spec.name)
        reached.add(key)
        queue.push(p)
      }
    }
    for (const spot of spec.spots)
      assert.ok(
        queue.some(q => distance(world(spot.aim), q) < 0.22),
        spot.label,
      )
  }
})

test('屋内回头能看街道，转向室内可以剔除门窗外的地形，吊灯及音乐厅立柱不会挡住团子', () => {
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 720
  const { space, foot, tick } = doorFixture()
  const view = followCamera(ground, foot),
    tour = createTour()
  const camera = view.camera
  camera.aspect = innerWidth / innerHeight
  for (const v of rooms) {
    // Test the clear entrance aisle. At the geometric centre of the
    // rehearsal room the music stand forces the lens to look down.
    const p = { x: v.plot.x, z: v.front - 5.15 }
    tick(p)
    view.place(0)
    view.update(p, tour, 1 / 60)
    assert.equal(view.seesOutside(p), false)
    view.place(Math.PI)
    view.update(p, tour, 1 / 60)
    assert.equal(view.seesOutside(p), true)
    view.aim.wide = true
    assert.equal(view.seesOutside(p), true)
  }
  for (const [id, x, z, yaw] of [
    ['home', 0, 0.1, 0],
    ['restaurant', -7.72, -9.23, 0.628],
    ['restaurant', 5.72, -9.23, 0],
    ['rehearsal', -9.4, 2.24, 4.398],
    ['rehearsal', -0.44, 1.18, 4.398],
    ['rehearsal', 9.64, 3.3, 1.885],
  ]) {
    const v = venues[id],
      p = { x: v.plot.x + x, z: v.front + z }
    tick(p)
    assert.ok(foot.canStand(p.x, p.z))
    for (const high of [true, false]) {
      view.aim.high = high
      view.place(yaw)
      view.update(p, tour, 0.016)
      const eye = camera.position
      const dir = new Vector3(p.x, ground.height(p.x, p.z) + 0.56, p.z).sub(eye)
      assert.ok(dir.length() > 1.8)
      const ray = new Raycaster(eye, dir.clone().normalize(), 0.02, dir.length())
      ray.camera = camera
      const hits = ray.intersectObject(space.getObjectByName('house:' + id))
      assert.ok(
        hits.every(hit => hit.object.material.transparent || !hit.object.parent.visible),
        id + ' ' + x,
      )
    }
  }
})
