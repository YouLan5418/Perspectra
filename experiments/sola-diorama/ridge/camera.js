import * as T from 'three'
import { clamp, mix, smooth, WIDTH, DEPTH } from './region.js'
import { onField, pitch as field } from './district.js'
import { approach, roomAt } from './venues.js'

const angleDiff = n => Math.atan2(Math.sin(n), Math.cos(n))
const damp = (k, t) => 1 - Math.exp(-k * t)
export function followCamera(ground, walk) {
  const camera = new T.PerspectiveCamera(51, 1, 0.065, 4200)
  const target = new T.Vector3(),
    arm = new T.Vector3()
  const frustum = new T.Frustum(),
    matrix = new T.Matrix4(),
    front = new T.Box3()
  // Only the south wall has a view of the street. Keep rendering the whole
  // landscape until the door and all windows have actually left the lens.
  function seesOutside(p) {
    if (aim.wide) return true
    const room = roomAt(p.x, p.z)
    if (!room || roomAt(camera.position.x, camera.position.z) !== room) return true
    const x = room.plot.x,
      z = room.front,
      y = ground.height(x, z)
    front.min.set(x - room.width / 2, y - 0.1, z - 0.35)
    front.max.set(x + room.width / 2, y + 4.0, z + 0.35)
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    return frustum.intersectsBox(front)
  }
  const aim = { yaw: 0, pitch: 0.205, range: 5.35, high: false, wide: false, orbit: -0.1, tilt: 1.065, zoom: 1 }
  let yaw = 0,
    pitch = 0,
    range = 5.35,
    manual = 0,
    landmarkPitch = false,
    reset = true
  function place(dir, tilt = 0.205) {
    yaw = aim.yaw = dir
    aim.pitch = tilt
    landmarkPitch = tilt < 0
    aim.wide = false
    manual = 0
    reset = true
  }
  function turn(dx, dy) {
    if (aim.wide) {
      aim.orbit -= dx
      aim.tilt = clamp(aim.tilt + dy, 0.31, 1.54)
    } else {
      aim.yaw -= dx
      if (dy) landmarkPitch = false
      aim.pitch = clamp(aim.pitch + dy, -0.35, 1.13)
      manual = 1.5
    }
  }
  function zoom(delta) {
    const f = Math.exp(delta * 0.001)
    if (aim.wide) aim.zoom = clamp(aim.zoom * f, 0.16, 1.5)
    else aim.range = clamp(aim.range * f, 3.1, 11)
  }
  function update(p, tour, dt, dragging, watched) {
    if (aim.wide) {
      const portrait = Math.min(1, camera.aspect)
      camera.fov = (2 * Math.atan(Math.tan((22 * Math.PI) / 180) / portrait) * 180) / Math.PI
      camera.clearViewOffset()
      const d = Math.max(1430, 1810 / Math.max(1, camera.aspect)) * aim.zoom
      // At close zoom centre the district being inspected, keeping both
      // bends visible when the runner is on the athletics track.
      const near = 1 - smooth(0.23, 1, aim.zoom)
      const focus = onField(p) ? field : p
      target.set(
        mix(WIDTH / 2, focus.x, near),
        mix(30, ground.height(focus.x, focus.z), near),
        mix(DEPTH / 2, focus.z, near),
      )
      camera.position
        .set(Math.sin(aim.orbit) * Math.cos(aim.tilt), Math.sin(aim.tilt), Math.cos(aim.orbit) * Math.cos(aim.tilt))
        .multiplyScalar(d)
        .add(target)
      camera.position.y = Math.max(camera.position.y, ground.terrain(camera.position.x, camera.position.z) + 12)
      camera.near = 2
      camera.updateProjectionMatrix()
      camera.lookAt(target)
      camera.updateMatrixWorld()
      reset = true
      return
    }
    manual = Math.max(0, manual - dt)
    const h = ground.height(p.x, p.z)
    let grade = 0
    if (watched?.walking && !dragging && !manual) {
      const look = Math.atan2(-watched.dx, -watched.dz)
      aim.yaw += clamp(angleDiff(look - aim.yaw), -dt * 3.9, dt * 3.9)
    } else if (tour.active && !dragging && !manual) {
      const q = tour.look(7)
      if (Math.hypot(p.x - q.x, p.z - q.z) > 1) {
        const look = Math.atan2(p.x - q.x, p.z - q.z)
        aim.yaw += clamp(angleDiff(look - aim.yaw), -dt * 2.5, dt * 2.5)
      }
      grade = Math.atan((ground.height(q.x, q.z) - h) / 7)
    }
    const a = reset ? 1 : damp(13, dt)
    const room = roomAt(p.x, p.z) ?? approach(p.x, p.z)
    const close = room ? smooth(5.3, 0, p.z - room.front) * smooth(3.6, 1.6, Math.abs(p.x - room.plot.x)) : 0
    const indoors = room && p.z <= room.front ? 1 : close
    // A landmark can be framed from the street with an upward view. Ease
    // back down to eye level on approach unless the player is looking around.
    if (close > 0 && landmarkPitch && !dragging) {
      aim.pitch = 0.19
      landmarkPitch = false
    }
    yaw += angleDiff(aim.yaw - yaw) * (reset ? 1 : damp(19, dt))
    pitch = mix(pitch, aim.high ? 0.82 : aim.pitch - grade * 0.58, reset ? 1 : damp(9, dt))
    const portraitFov = clamp((0.86 - camera.aspect) * 30, 0, 14)
    // Once the lens is near the ground, frame the tower with more headroom
    // instead of continuing the orbit below the pavement.
    const lookUp = clamp((-pitch - 0.09) / 0.26, 0, 1)
    camera.fov = mix(camera.fov, (aim.high ? 38 + indoors * 23 : 51 + lookUp * 13 + indoors * 16) + portraitFov, a)
    target.set(p.x, mix(target.y, h + 0.92, a), p.z)
    const desired = mix(
      aim.range * (aim.high ? 3.8 : 1),
      clamp(aim.range * (aim.high ? 0.91 : 0.73), 2.6, 5.1),
      indoors,
    )
    // Shorten the arm if a roof, slope, tree or bridge rail is in the way.
    function cast(tilt) {
      const horizontal = Math.cos(tilt)
      arm.set(Math.sin(yaw) * horizontal, Math.sin(tilt), Math.cos(yaw) * horizontal)
      return walk.cameraReach(target, arm, desired)
    }
    const tilt = Math.max(pitch, -0.09)
    let reach = cast(tilt)
    if (reach < 2.8) {
      // Keep the arm's horizontal projection inside the free space. At a
      // wall this gives a view from above without crossing the actor's hair.
      const free = Math.max(0.12, reach - 0.2) * Math.cos(tilt)
      const raised = Math.max(tilt, Math.acos(free / 2.8))
      const alternative = Math.min(2.8, cast(raised))
      if (alternative > reach) reach = alternative
      else cast(tilt)
    }
    range = reach < range || reset ? reach : mix(range, reach, damp(7, dt))
    camera.position.copy(arm).multiplyScalar(range).add(target)
    camera.near = 0.065
    const framing = aim.high ? 0.05 : 0.117 + lookUp * 0.108 * clamp((range - 2.6) / 2, 0, 1)
    camera.setViewOffset(innerWidth, innerHeight, 0, -innerHeight * framing, innerWidth, innerHeight)
    camera.lookAt(target)
    camera.updateMatrixWorld()
    reset = false
  }
  return {
    camera,
    aim,
    place,
    turn,
    zoom,
    update,
    seesOutside,
    get yaw() {
      return yaw
    },
  }
}
