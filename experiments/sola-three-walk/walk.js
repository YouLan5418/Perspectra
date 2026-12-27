import * as T from 'three'
import { buildLane, bridgeY, houses } from './street.js'
import { buildRoom } from './rooms.js'
import { clamp, dist } from './navigation.js'
import { placeActor, names } from './encounters.js'
import { token, waypoint } from './tokens.js'

const color = new T.Color()
const weathers = {
  sun: ['#fff6db', '#e1b1b1', '#ffedd3', '#c1e8ff', 1, 1, 1],
  eve: ['#ffcca1', '#ab7792', '#ff9e5e', '#ffc278', 0.808, 0.924, 1.16],
  rain: ['#c2d9fe', '#9b95b2', '#b0cced', '#d5ecff', 0.976, 0.381, 0.847],
}

function updateLight(s, weather, dt) {
  const [top, bottom, direct, rim, b, sun, fill] = weathers[weather]
  const amount = 1 - Math.exp(-dt * 5.5)
  const apply = (target, c) => target.lerp(color.set(c), amount)
  apply(s.day.color, top)
  apply(s.day.groundColor, bottom)
  apply(s.sunlight.color, direct)
  apply(s.rim.color, rim)
  s.day.intensity += (s.initial.day * b - s.day.intensity) * amount
  s.sunlight.intensity += (s.initial.sun * sun - s.sunlight.intensity) * amount
  s.rim.intensity += (s.initial.rim * fill - s.rim.intensity) * amount
}

const homeOf = name => houses.find(h => h.id === name)
const eye = new T.Vector3(),
  ray = new T.Raycaster()
export function createWalk(canvas, autonomous = false, buildExtra) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' })
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 125)
  renderer.localClippingEnabled = true
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.setClearColor('#48797c')
  const player = token('player'),
    destination = waypoint()
  const stages = new Map()
  const state = {
    stage: null,
    playerRoom: null,
    watching: null,
    pos: { x: 0, z: 0 },
    weather: 'sun',
    zoom: 1,
    focus: null,
    route: [],
    pending: null,
    xAxis: 0,
    zAxis: 0,
    fast: false,
    clean: false,
  }
  let currentX = 0,
    currentZ = 0,
    focusMix = 0,
    lastSubject = null
  let width = 0,
    height = 0,
    aspect = 1,
    yaw = 0,
    elapsed = 0
  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    aspect = width / height
    const ratio = Math.min(window.devicePixelRatio, 1.75, Math.sqrt(2800000 / (width * height)))
    renderer.setPixelRatio(ratio)
    renderer.setSize(width, height, false)
  }
  const cast = new Map()
  function showStage(name) {
    if (state.stage?.name === name) return
    state.stage = ensure(name)
    renderer.shadowMap.needsUpdate = true
    updateLight(state.stage, state.weather, 1)
  }
  function watch(id) {
    stop()
    state.watching = id
    const target = cast.get(id)?.person
    showStage(target?.place || state.playerRoom)
    currentX = target?.x ?? state.pos.x
    currentZ = target?.z ?? state.pos.z
    lastSubject = null
    focusMix = 0
  }
  function sync(people) {
    let changed = false
    for (const next of people) {
      const { id, place } = next
      let body = cast.get(id)
      if (!body) {
        const person = { id, text: names[id], height: 1.39, kind: 'talk', reach: 1.95 }
        body = { person, doll: token(id) }
        cast.set(id, body)
      }
      const { person, doll } = body
      if (person.place !== place) {
        if (state.pending === person) stop()
        if (stages.has(person.place)) {
          const prior = stages.get(person.place)
          prior.scene.remove(doll.base)
          prior.npcs = prior.npcs.filter(b => b !== body)
          prior.spots = prior.spots.filter(item => item !== person)
        }
        Object.assign(person, { place, x: next.x, z: next.z })
        if (stages.has(place)) attach(stages.get(place), body)
        changed = true
      }
      person.aim = { x: next.x, z: next.z }
      person.status = next.status
      person.words = next.words
      if (state.watching === id && state.stage.name !== place) watch(id)
      if (
        place !== state.stage.name ||
        state.focus === person ||
        dist(person, next) > 1.8 ||
        !state.stage.floor.visible(person, next)
      ) {
        person.x = next.x
        person.z = next.z
      }
    }
    return changed
  }
  function attach(stage, body) {
    stage.npcs.push(body)
    stage.scene.add(body.doll.base)
    stage.spots.push(body.person)
  }
  function inRange(spot, range = spot.reach) {
    if (!autonomous || spot.kind !== 'talk') return dist(state.pos, spot) <= range
    return (
      spot.place === state.playerRoom &&
      dist(state.pos, spot.aim) <= range &&
      state.stage.floor.visible(state.pos, spot.aim)
    )
  }
  function subject() {
    return cast.get(state.watching)?.person || state.pos
  }
  function ensure(name) {
    if (!stages.has(name)) {
      const s = buildExtra?.(name) ?? (name === 'lane' ? buildLane() : buildRoom(name))
      s.initial = { day: s.day.intensity, sun: s.sunlight.intensity, rim: s.rim.intensity }
      if (!autonomous) placeActor(s)
      s.npcs = s.spots
        .filter(a => a.kind === 'talk')
        .map(person => {
          const doll = token(person.id)
          s.scene.add(doll.base)
          return { person, doll }
        })
      for (const body of cast.values()) if (body.person.place === name) attach(s, body)
      stages.set(name, s)
    }
    return stages.get(name)
  }
  function stop() {
    state.xAxis = 0
    state.zAxis = 0
    state.route = []
    state.pending = null
  }
  function ground(p) {
    return state.stage.name === 'lane' ? bridgeY(p.x, p.z) : 0
  }
  function enter(name, from) {
    const s = ensure(name),
      door = homeOf(from)
    stop()
    state.watching = null
    state.playerRoom = name
    state.stage = s
    state.pos = name === 'lane' ? (door ? { x: door.x, z: 1.49 } : { x: -0.108, z: 3.568 }) : { x: 0, z: 3.44 }
    currentX = state.pos.x
    currentZ = state.pos.z
    focusMix = 0
    lastSubject = null
    state.focus = null
    s.scene.add(player.base, destination.g)
    player.face(name === 'lane' ? 0 : Math.PI)
    renderer.shadowMap.needsUpdate = true
    updateLight(s, state.weather, 1)
  }
  function nearby() {
    if (state.watching) return
    return state.stage.spots.filter(a => inRange(a)).sort((a, b) => dist(a, state.pos) - dist(b, state.pos))[0]
  }
  function go(point, spot = null) {
    const path = state.stage.floor.route(state.pos, point)
    if (!path.length) return false
    state.route = path
    state.pending = spot
    return true
  }
  function move(dt) {
    const { floor } = state.stage
    const pending = state.pending
    if (autonomous && pending?.kind === 'talk') {
      if (inRange(pending, 1.56)) {
        stop()
        destination.g.visible = false
        return pending
      }
      if (pending.place !== state.playerRoom) stop()
      else if (!state.route.length || dist(state.route.at(-1), pending.aim) > 0.38) {
        if (!go(pending.aim, pending)) stop()
      }
    }
    const end = state.route.at(-1)
    const old = state.pos
    let result = null
    const len = Math.hypot(state.xAxis, state.zAxis)
    if (len) {
      state.pending = null
      state.route = []
      const step = (dt * (state.fast ? 7.14 : 4.33)) / len
      // Keep the arrow keys parallel to the lane and to the bridge deck.
      const dx = state.xAxis * step,
        dz = state.zAxis * step
      state.pos = floor.slide(old, dx, dz)
    } else if (end) {
      let left = dt * (state.fast ? 7.66 : 5.14)
      while (left > 0 && state.route.length) {
        const target = state.route[0],
          gap = dist(target, state.pos)
        if (gap <= left) {
          state.pos = target
          state.route.shift()
          left -= gap
        } else {
          const a = left / gap
          state.pos = { x: state.pos.x + (target.x - state.pos.x) * a, z: state.pos.z + (target.z - state.pos.z) * a }
          break
        }
      }
      if (!state.route.length && state.pending) {
        if (inRange(state.pending)) result = state.pending
        state.pending = null
      }
    }
    const p = state.pos
    player.move(elapsed, dt, p, ground(p), p.x - old.x, p.z - old.z)
    if (end && state.route.length) destination.g.position.set(end.x, ground(end), end.z)
    destination.g.visible = !!state.route.length && !state.clean
    if (destination.g.visible) destination.pulse(elapsed)
    return result
  }

  function compose(dt) {
    const outside = state.stage.name === 'lane'
    const narrow = clamp((1.44 - aspect) * 1.13, 0, 1)
    const moving = 1 - Math.exp(-12.6 * dt)
    const target = subject()
    currentX += (target.x - currentX) * moving
    currentZ += (target.z - currentZ) * moving
    if (state.focus) lastSubject = state.focus
    focusMix = clamp(focusMix + (state.focus ? 1 : -1) * dt * (state.reduced ? 1000 : 2.125), 0, 1)
    const f = focusMix * focusMix * (3 - 2 * focusMix)
    // The same camera travels to the window or a prop. No background substitution.
    const near = lastSubject || state.pos
    const zoom = state.zoom
    const heightUnits = outside ? 13.8 : 12.88
    const follow = clamp(narrow + 0.226 + (zoom - 1) * 0.94, 0.21, 1)
    const baseX = outside ? currentX : currentX * follow
    const baseZ = outside
      ? clamp(currentZ - 1.392, 1.728, 10.96)
      : (currentZ - 1.27) * (0.103 + 0.54 * clamp(follow - 0.2, 0, 1))
    const basePitch = outside ? 0.734 : 0.696
    const detail = near.kind === 'item'
    const closeX = detail ? near.x : outside ? near.x * 0.83 + state.pos.x * 0.17 : near.x * 0.235
    const closeZ = detail ? near.z : outside ? near.z - 1.031 : -2.079
    const centerX = baseX * (1 - f) + f * closeX
    const centerZ = baseZ * (1 - f) + f * closeZ
    yaw = (outside ? 0.108 : 0.024) * (1 - f) + f * (detail ? -0.107 : outside ? 0.183 : 0.081)
    const pitch = basePitch * (1 - f) + f * (detail ? 0.68 : 0.455)
    const centerY = (outside ? 1.024 : 1.291) * (1 - f) + f * (detail ? near.height - 0.208 : 1.319)
    const scale =
      ((heightUnits + narrow * 1.46) / zoom) * (1 - f) +
      f * (detail ? 6.7 : outside ? 8.37 : clamp(13.74 / aspect, 6.28, 8.1))
    state.stage.frameWindow?.(pitch, yaw)
    const r = 42,
      flat = r * Math.cos(pitch)
    camera.position.set(centerX + flat * Math.sin(yaw), centerY + r * Math.sin(pitch), centerZ + flat * Math.cos(yaw))
    camera.lookAt(centerX, centerY, centerZ)
    camera.top = scale * 0.5
    camera.bottom = -camera.top
    camera.left = -camera.top * aspect
    camera.right = -camera.left
    camera.updateProjectionMatrix()
    player.marker.visible = !state.clean && !state.watching && f < 0.08
    player.base.visible = state.stage.name === state.playerRoom && f < 0.427
    for (const { doll } of state.stage.npcs) doll.base.visible = f < 0.427
  }

  function tick(dt) {
    elapsed += dt
    const { stage: s, pos, weather } = state
    const result = state.watching ? null : move(dt)
    if (state.watching) destination.g.visible = false
    for (const { person, doll } of s.npcs) {
      const fraction = 1 - Math.exp(-17 * dt)
      const dx = autonomous ? (person.aim.x - person.x) * fraction : 0
      const dz = autonomous ? (person.aim.z - person.z) * fraction : 0
      person.x += dx
      person.z += dz
      const walking = Math.hypot(dx, dz) > 0.001
      const near = s.name === state.playerRoom && dist(person, pos) < 2.57
      doll.move(
        elapsed,
        dt,
        person,
        ground(person),
        walking ? dx : pos.x - person.x,
        walking ? dz : pos.z - person.z,
        near,
        walking,
      )
    }
    compose(dt)
    updateLight(s, weather, dt)
    for (const fn of s.updates) fn(elapsed, weather)
    renderer.render(s.scene, camera)
    return result
  }
  function project(p, y) {
    eye.set(p.x, y + ground(p), p.z).project(camera)
    return { x: (eye.x * 0.5 + 0.5) * width, y: (0.5 - eye.y * 0.5) * height }
  }
  function pick(x, y) {
    ray.setFromCamera({ x: (x / width) * 2 - 1, y: 1 - (y / height) * 2 }, camera)
    const { origin, direction } = ray.ray
    const at = h => {
      const d = (h - origin.y) / direction.y
      return { x: origin.x + direction.x * d, z: origin.z + direction.z * d }
    }
    return at(ground(at(0)))
  }
  function hit(x, y) {
    for (const s of state.stage.spots) {
      const { x: u, y: v } = project(s, s.height * 0.52)
      const scale = height / (camera.top * 2)
      const rx = Math.max(19, scale * { talk: 0.665, item: 0.503, door: 0.856, exit: 1.32 }[s.kind])
      const ry = Math.max(20, scale * { talk: 0.637, item: 0.486, door: 0.942, exit: 0.43 }[s.kind])
      if (((x - u) / rx) ** 2 + ((y - v) / ry) ** 2 < 1) return s
    }
  }
  resize()
  return { state, resize, enter, tick, nearby, project, pick, hit, go, stop, sync, watch, inRange, subject }
}
