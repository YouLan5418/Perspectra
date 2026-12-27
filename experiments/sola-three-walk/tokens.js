// Deliberately tiny location markers, not character models. Use only the pack's own
// portraits in the reader. No animation or pose here drives world or NPC decisions.
import * as T from 'three'
import { group, shadow, ball, bud, rod, batch, half, form } from './craft.js'

const tones = { player: '#397aab', abu: '#fff9e1', chisa: '#473842', summer: '#fa978f' }
export function token(id) {
  const base = new T.Group(),
    bob = group(base),
    body = group(bob)
  const art = new T.Group()
  const player = id === 'player',
    tint = tones[id]
  const shade = shadow(base, 0, 0, 1.879, 1.629, 0.058)
  shade.renderOrder = 2
  ball(art, tint, 0, 0, 0, 1.14, 0.981, 1.108)
  if (id !== 'abu') ball(art, '#fff3d5', 0, -0.028, 0.306, 0.954, 0.755, 0.583)
  for (const d of [-1, 1]) {
    const z = id === 'abu' ? 0.533 : 0.58
    ball(art, '#342832', d * 0.158, 0.028, z, 0.092, 0.156, 0.056)
    bud(art, '!#fff9df', d * 0.158 - 0.009, 0.061, z + 0.021, 0.035)
    ball(art, '#f29a83', d * 0.287, -0.078, z - 0.043, 0.121, 0.067, 0.037)
    rod(art, '#743f38', 0, -0.132, z + 0.026, d * 0.054, -0.105, z + 0.019, 0.012)
    if (player) {
      bud(art, d > 0 ? '#87bb4f' : '#51985f', d * 0.12, 0.519, 0.091, 0.315, 0.131, 0.143, -0.322, 0, d * 0.46)
    } else if (id === 'abu') {
      bud(art, tint, d * 0.257, 0.419, 0.115, 0.182, 0.326, 0.187, 0, 0, -d * 0.426)
      bud(art, '#df973e', d * 0.26, 0.481, 0.19, 0.092, 0.136, 0.061, 0, 0, -d * 0.433)
    } else {
      bud(
        art,
        id === 'chisa' ? '#f5d687' : '#fff6d5',
        0.299 + d * 0.081,
        0.351,
        0.274,
        0.197,
        0.119,
        0.142,
        0,
        0,
        d * 0.42,
      )
    }
  }
  if (id === 'abu') bud(art, '#df973e', 0, 0.308, 0.391, 0.119, 0.159, 0.069)
  if (!player && id !== 'abu') bud(art, '#bc5b45', 0.302, 0.331, 0.357, 0.1)
  // Dynamic shadows remain cheap contact patches. Static shadows are rendered just once.
  art.traverse(m => (m.castShadow = false))
  batch(art, body, false)
  body.rotation.x = -0.469
  body.scale.setScalar(player ? 1.053 : 0.965)
  const marker = player
    ? form(base, new T.ConeGeometry(0.129, 0.202, 4), '!#186280', 0, 1.488, 0, 1, 1, 1, 0, 0, Math.PI)
    : null
  let phase = 0,
    facing = 0
  function move(t, dt, position, height, dx, dz, near = false, walkingNPC = false) {
    base.position.set(position.x, height, position.z)
    const speed = Math.hypot(dx, dz)
    const walking = player ? speed > 0.001 : walkingNPC
    if (walking) phase += speed * 5.05
    if (walking) facing = Math.atan2(dx, dz)
    else if (!player) facing = near ? Math.atan2(dx, Math.max(dz, 0.492)) * 0.69 : -0.215
    const angle = facing - bob.rotation.y
    bob.rotation.y += Math.atan2(Math.sin(angle), Math.cos(angle)) * (1 - Math.exp(-16 * dt))
    const hop = walking ? Math.abs(Math.sin(phase)) : 0
    const life = Math.sin(t * 3.16 + (player ? 0 : 1.752))
    bob.position.y = 0.575 + 0.017 * life + 0.183 * hop
    bob.rotation.z = hop * Math.cos(phase) * 0.211
    bob.scale.y = 1 + 0.027 * life + 0.042 * hop
    if (marker) {
      marker.rotation.y = t * 2
      marker.position.y = 1.53 + 0.055 * Math.sin(t * 3.3) + hop * 0.096
    }
  }
  function face(angle) {
    bob.rotation.y = facing = angle
  }
  return { base, move, marker, face }
}

export function waypoint() {
  const g = new T.Group()
  const mat = new T.MeshBasicMaterial({ color: '#fffada', transparent: true, depthWrite: false })
  const m = form(g, new T.RingGeometry(0.243, 0.294, 44), mat, 0, 0.059, 0, 1, 1, 1, -half)
  m.renderOrder = 2
  return {
    g,
    pulse(t) {
      g.scale.setScalar(0.942 + 0.179 * Math.sin(t * 5.1))
    },
  }
}
