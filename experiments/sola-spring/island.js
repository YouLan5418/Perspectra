import { campusScene } from './campus.js'
import { createWalk } from '../sola-three-walk/walk.js'
import { box, form, group, label } from '../sola-three-walk/craft.js'
import { outfit, rain } from './coast.js'
import { mature } from './week.js'

function props(stage) {
  const root = group(stage.scene)
  if (stage.name === 'lane') {
    const stop = group(root, 22.9, 0, 4.85)
    box(stop, '#65452b', 0, 0.94, 0, 0.12, 1.88, 0.12)
    box(stop, '#f5c570', 0, 1.71, 0, 1.78, 0.81, 0.14)
    label(stop, '学院巴士', 0, 1.72, 0.08, 1.62, 0.65)
    const shop = group(root, 9.17, 0, 2.1)
    box(shop, '#af6f48', 0, 0.53, 0, 1.91, 0.95, 0.85)
    for (let i = -1; i <= 1; i += 2) {
      box(shop, '#f8d397', 0.83 * i, 1.16, 0, 0.09, 1.92, 0.1)
      form(shop, 'cap', '#553d34', 0.74 * i, 0.32, 0.52, 0.55, 0.16, 0.55, Math.PI / 2)
    }
    box(shop, '#fff1cd', 0, 1, 0, 2.12, 0.13, 1)
    for (let i = -3; i <= 3; i++) {
      const c = i % 2 ? '#e67953' : '#ffeebe'
      box(shop, c, i * 0.32, 2.05, 0, 0.32, 0.12, 1.36, 0.15)
      form(shop, 'soft', c, i * 0.32, 1.86, 0.62, 0.32, 0.26, 0.12)
      form(shop, 'fruit', i % 2 ? '#ffbe40' : '#e78338', i * 0.22, 1.18, 0.2, 0.26, 0.28, 0.26)
    }
    const sign = group(root, 14.55, 0, 2.04)
    box(sign, '#815232', 0, 0.79, 0, 0.12, 1.52, 0.14)
    box(sign, '#77462f', 0, 1.32, 0, 1.66, 1.12, 0.19)
    box(sign, '#469084', 0, 1.32, 0.1, 1.49, 0.95, 0.02)
    for (let i = -1; i < 2; i++) box(sign, '#fff0bf', i * 0.42, 1.3, 0.13, 0.35, 0.58, 0.02, 0, 0, i * 0.1)
    const plot = group(root, -5.12, 0, 5.32)
    box(plot, '#a4613d', 0, 0.09, 0, 1.92, 0.2, 2.12)
    const crops = Array.from({ length: 6 }, (_, i) => {
      const g = group(plot, i % 2 ? 0.45 : -0.45, 0.21, i > 1 ? 0.49 : -0.49)
      const dirt = box(g, '#784c39', 0, 0, 0, 0.81, 0.07, 0.9)
      const water = box(g, '#493537', 0, 0.04, 0, 0.8, 0.025, 0.89)
      const plant = group(g)
      for (let j = -1; j <= 1; j++)
        form(plant, 'puff', j ? '#78a844' : '#b2d54c', j * 0.15, 0.23, 0, 0.32, 0.62, 0.28, 0, 0, -j * 0.7)
      const bloom = form(plant, 'fruit', '#ffdb66', 0, 0.56, 0, 0.33, 0.33, 0.33)
      return { g, dirt, water, plant, bloom }
    })
    return s =>
      crops.forEach((c, i) => {
        const p = s.plots[i]
        c.g.visible = i < s.plots.length
        c.g.scale.z = s.plots.length === 6 ? 0.68 : 1
        c.g.position.z = s.plots.length === 6 ? (Math.floor(i / 2) - 1) * 0.67 : i > 1 ? 0.49 : -0.49
        c.water.visible = !!p?.wet
        c.plant.visible = !!p
        c.bloom.visible = !!mature(p)
        c.plant.scale.setScalar(p?.age ? 1 : 0.56)
      })
  }
  if (stage.name === 'home') {
    const frame = group(root, 5.47, 1.52, -3.95)
    box(frame, '#a14f33', 0, 0, 0, 0.85, 0.68, 0.12)
    box(frame, '#fff0c4', 0, 0, 0.07, 0.68, 0.51, 0.04)
    box(frame, '#57afa9', 0, 0, 0.1, 0.59, 0.42, 0.03)
    const card = box(root, '#ffe398', 0.33, 1.04, -0.48, 0.52, 0.045, 0.27, 0, 0.25)
    return s => {
      frame.visible = !!s.display.frame
      frame.rotation.y = s.display.frame === '面向餐桌' ? 0.48 : 0
      card.visible = !!(s.display.ticket || s.display.stub || s.display.recipe || s.display.page)
    }
  }
  if (stage.name === 'hall') {
    const stand = group(root, -2.18, 0, -1.37)
    box(stand, '#5c4437', 0, 0.77, 0, 0.07, 1.47, 0.07)
    box(stand, '#85533f', 0, 1.48, 0, 0.92, 0.62, 0.1, -0.3)
    box(stand, '#fff1c9', 0, 1.51, 0.07, 0.78, 0.52, 0.04, -0.3)
    return s => {
      stand.rotation.y = s.seat === '侧过的谱架' ? 1.28 : 0
    }
  }
  return () => {}
}

export function island(canvas, interact, toast) {
  const walk = createWalk(canvas, true, campusScene),
    w = walk.state
  const keys = new Set(),
    renderers = new Map()
  const markers = document.getElementById('markers')
  const use = document.getElementById('use')
  let signs = [],
    frozen = false,
    stamp = 0,
    near = null
  w.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  function halt() {
    walk.stop()
    keys.clear()
  }
  function approach(spot) {
    if (!spot) return toast('这处现在过不去。')
    if (walk.inRange(spot)) {
      halt()
      interact(spot)
      return
    }
    if (!walk.go(spot.aim, spot)) toast('换个位置再走走看。')
  }
  function marks() {
    markers.replaceChildren()
    signs = w.stage.spots.map(spot => {
      const b = document.createElement('button')
      b.className = 'mark ' + spot.kind
      b.dataset.id = spot.id
      b.title = spot.text
      b.setAttribute('aria-label', spot.text)
      if (spot.kind === 'talk') {
        const img = document.createElement('img')
        img.src = ART[spot.id + 'Face']
        img.alt = ''
        b.append(img)
      }
      b.append(spot.text)
      b.onclick = () => approach(spot)
      markers.append(b)
      return [b, spot]
    })
  }
  function sync(s) {
    const change = w.playerRoom !== s.place
    w.weather = rain(s.day) ? 'rain' : s.time >= 1110 ? 'eve' : 'sun'
    if (change) {
      walk.enter(s.place, w.playerRoom)
      if (!renderers.has(s.place)) {
        outfit(w.stage)
        renderers.set(s.place, props(w.stage))
      }
      w.pos = { ...s.pos }
      walk.watch(null)
    }
    renderers.get(s.place)(s)
    if (walk.sync(s.people) || change) marks()
  }
  function show(dt) {
    if (!w.stage) return
    const held = (a, b) => Number(keys.has(a) || keys.has(b))
    w.xAxis = held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft')
    w.zAxis = held('KeyS', 'ArrowDown') - held('KeyW', 'ArrowUp')
    w.fast = !!held('ShiftLeft', 'ShiftRight') || !!w.pending
    const arrived = walk.tick(dt)
    if (!frozen) {
      near = walk.nearby()
      use.hidden = !near
      if (near && use.dataset.id !== near.id) {
        use.dataset.id = near.id
        use.textContent = 'E　' + near.text
      }
      for (const [button, spot] of signs) {
        const p = walk.project(spot, spot.height + 0.35)
        button.hidden = p.x < 0 || p.x > innerWidth || p.y < 25 || p.y > innerHeight
        if (!button.hidden) {
          const margin = spot.kind === 'talk' ? 49 : 15 + spot.text.length * 7
          const x = Math.min(innerWidth - margin, Math.max(margin, p.x))
          button.style.transform =
            'translate3d(' + Math.round(x) + 'px,' + Math.round(p.y) + 'px,0) translate(-50%,-100%)'
        }
      }
      if (arrived) interact(arrived)
    }
  }
  function frame(t) {
    if (!document.hidden && w.stage) {
      const diff = t - stamp
      if (diff >= (frozen ? 41 : 15)) {
        show(Math.min(diff / 1000, 0.1))
        stamp = t
      }
    }
    requestAnimationFrame(frame)
  }
  addEventListener('resize', walk.resize)
  addEventListener('blur', halt)
  addEventListener('keydown', e => {
    if (frozen || !w.stage || e.ctrlKey || e.metaKey) return
    if (e.code === 'KeyE' && near && !e.repeat) {
      interact(near)
      return
    }
    keys.add(e.code)
  })
  addEventListener('keyup', e => keys.delete(e.code))
  canvas.addEventListener('wheel', e => {
    if (!frozen) w.zoom = Math.max(0.82, Math.min(1.56, w.zoom - e.deltaY * 0.001))
  })
  canvas.addEventListener('click', e => {
    if (frozen || !w.stage) return
    const spot = walk.hit(e.clientX, e.clientY)
    if (spot) approach(spot)
    else if (!walk.go(walk.pick(e.clientX, e.clientY))) toast('这里走不过去。')
  })
  use.onclick = () => {
    if (near) interact(near)
  }
  requestAnimationFrame(frame)
  return {
    sync,
    pos: () => w.pos,
    spot: id => w.stage.spots.find(p => p.id === id),
    focus(spot, paused) {
      halt()
      w.focus = spot
      frozen = paused
    },
    to(id) {
      approach(w.stage.spots.find(p => p.id === id))
    },
    zoom() {
      w.zoom = w.zoom > 1 ? 0.86 : w.zoom < 1 ? 1 : 1.28
    },
  }
}
