import * as T from 'three'
import roster from '../assets/roster.json' with { type: 'json' }
import { createTuanzi } from '../src/tuanzi/builder.js'
import { distance, site } from './region.js'
import { el } from './atlas.js'
import { rooms, roomAt, floorLift } from './venues.js'

// These are scale references in a terrain demo. No character state is read
// from, or written to, the school simulation.
export const companions = {
  ...Object.fromEntries(rooms.map(r => [r.resident, r.seat])),
  cart: [site.plaza.x + 5, site.plaza.z + 1.4],
  changli: [site.academic.x - 3, site.academic.z - 5],
  roccia: [site.shop.x + 2.3, site.shop.z - 3],
  xiangliyao: [161.6, 161.4],
  verina: [421.6, 709.9],
  galbrena: [site.station.x + 2, site.station.z - 2],
  phoebe: [807.3, 521],
  buling: [333, 272],
}
const up = new T.Vector3(0, 1, 0)
export function createCast(scene, ground, walk, live = false) {
  const actors = new Map()
  const names = new Map()
  const axis = new T.Vector3(),
    pin = new T.Vector3()
  const selector = el('avatar')
  let hero = 'rover-m'
  for (const spec of roster.characters) {
    if (!live || !rooms.some(v => v.resident === spec.id))
      selector.add(
        new Option(spec.playable ? spec.name + (spec.id === 'rover-m' ? ' · 男' : ' · 女') : spec.name, spec.id),
      )
    if (!spec.playable) {
      const label = document.createElement('span')
      label.hidden = true
      label.textContent = spec.name
      el('names').append(label)
      names.set(spec.id, label)
    }
  }
  function actor(id) {
    if (!actors.has(id)) {
      const model = createTuanzi(roster.characters.find(s => s.id === id))
      model.shadow = model.root.getObjectByName('ContactShadow')
      model.flatShadow = model.shadow.quaternion.clone()
      model.root.traverse(part => {
        if (part.isMesh && part.material.isMeshLambertMaterial && !part.material.transparent) part.castShadow = true
      })
      scene.add(model.root)
      actors.set(id, model)
    }
    return actors.get(id)
  }
  function face(yaw) {
    actor(hero).face(yaw + Math.PI)
  }
  function alignShadow(model, x, z) {
    const H = ground.height
    axis.set(H(x - 0.23, z) - H(x + 0.23, z), 0.46, H(x, z - 0.23) - H(x, z + 0.23)).normalize()
    model.shadow.quaternion.setFromUnitVectors(up, axis).multiply(model.flatShadow)
  }
  function switchTo(id, yaw) {
    actor(hero).root.visible = false
    hero = id
    face(yaw)
  }
  function update(p, delta, t, dt, camera, wide, bodies, here = p) {
    const H = (x, z) => ground.height(x, z) + (roomAt(x, z) ? floorLift : 0)
    const player = actor(hero)
    player.root.visible = !wide
    if (!wide) {
      const { x, z } = p
      player.update(t, dt, {
        x,
        z,
        y: H(x, z),
        dx: delta.x,
        dz: delta.z,
        walking: Math.hypot(delta.x, delta.z) > 0.0001,
      })
      alignShadow(player, x, z)
    }
    for (const [id, tag] of names) {
      const body = bodies?.get(id)
      const [x, z] = body ? [body.x, body.z] : companions[id]
      const d = distance(here, { x, z })
      if (id === hero || wide || d > 38 || (live && !body && rooms.some(v => v.resident === id))) {
        if (actors.has(id) && id !== hero) actors.get(id).root.visible = false
        tag.hidden = true
        continue
      }
      const friend = actor(id),
        y = H(x, z)
      friend.root.visible = true
      friend.update(t, dt, {
        x,
        y,
        z,
        dx: body?.dx,
        dz: body?.dz,
        walking: body?.walking,
        lookAt: body ? (!body.walking && body.near ? p : null) : distance(p, { x, z }) < 12 ? p : null,
      })
      alignShadow(friend, x, z)
      pin.set(x, y + 1.25, z)
      const range = axis.subVectors(camera.position, pin).length()
      const hidden = body === here || d > 10 || walk.cameraReach(pin, axis.normalize(), range) < range - 0.3
      pin.project(camera)
      tag.hidden = hidden || Math.abs(pin.x) > 0.94 || Math.abs(pin.y) > 0.89 || Math.abs(pin.z) > 1
      if (!tag.hidden)
        tag.style.transform =
          'translate(' +
          Math.round(((1 + pin.x) * innerWidth) / 2) +
          'px,' +
          Math.round(((1 - pin.y) * innerHeight) / 2) +
          'px) translate(-50%,-100%)'
    }
  }
  return { face, switchTo, update }
}
