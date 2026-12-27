import * as T from 'three'
import { places, site, distance, clamp } from './region.js'
import { buildGround } from './terrain.js'
import { buildWalk, createTour } from './walk.js'
import { terrainMesh, weather } from './land.js'
import { buildScenery } from './scenery.js'
import { followCamera } from './camera.js'
import { createCast } from './cast.js'
import { el, setupHud, buildAtlas } from './atlas.js'
import { roomAt } from './venues.js'
import { createResidents } from './residents.js'

function start() {
  const canvas = el('stage')
  const gl = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' })
  if (!gl) {
    el('loadingText').textContent = '需要 WebGL 2，请在启用图形加速的浏览器中打开。'
    return
  }
  const renderer = new T.WebGLRenderer({ canvas, context: gl, antialias: true })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const scene = new T.Scene()
  const clay = { value: 0 }
  const g = buildGround(),
    walk = buildWalk(g),
    tour = createTour()
  const outdoors = new T.Group()
  scene.add(outdoors)
  terrainMesh(outdoors, g, clay)
  const art = buildScenery(outdoors, g, walk, clay, scene)
  const light = weather(scene, g)
  const view = followCamera(g, walk)
  const { aim, camera } = view
  const cast = createCast(scene, g, walk, import.meta.live)
  const p = { x: 0, z: 0 },
    delta = { x: 0, z: 0 }
  const chart = buildAtlas(g, art, tour, go)
  let high = false,
    evening = false,
    sunset = 0,
    runTouch = false,
    drag = null,
    noticeTimer
  let previous = 0,
    time = 0,
    uiDirty = true
  const held = new Set(),
    stick = { x: 0, z: 0 },
    dialog = el('atlas')
  const velocityKeys = ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
  let residents, ownView
  function watch(person) {
    release()
    tour.stop()
    if (person) {
      ownView ??= { yaw: aim.yaw, pitch: aim.pitch, high: aim.high }
      const yaw = person.walking ? Math.atan2(-person.dx, -person.dz) : 0
      view.place(yaw, 0.24)
      aim.high = false
    } else if (ownView) {
      view.place(ownView.yaw, ownView.pitch)
      aim.high = ownView.high
      ownView = null
    }
    updateUi()
  }
  function resize() {
    const scale = Math.min(devicePixelRatio, 1.6, Math.sqrt(2400000 / (innerWidth * innerHeight)))
    renderer.setPixelRatio(scale)
    renderer.setSize(innerWidth, innerHeight, false)
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
  }
  function notify(text) {
    clearTimeout(noticeTimer)
    el('notice').textContent = text
    el('notice').hidden = false
    noticeTimer = setTimeout(() => (el('notice').hidden = true), 2500)
  }
  function release() {
    if (document.pointerLockElement === canvas) document.exitPointerLock()
    drag = null
    held.clear()
    resetStick()
  }
  function updateUi() {
    const wide = aim.wide
    el('tour').querySelector('span').textContent = tour.active
      ? tour.runningLap
        ? '暂停跑圈'
        : '暂停环游'
      : '自动环游'
    el('tour').setAttribute('aria-pressed', String(tour.active))
    el('overview').setAttribute('aria-pressed', String(wide))
    el('overview').querySelector('span').textContent = wide ? '返回' : '鸟瞰'
    el('time').querySelector('span').textContent = evening ? '暮色' : '晴昼'
    el('tide').querySelector('span').textContent = high ? '涨潮' : '低潮'
    el('clay').querySelector('span').textContent = clay.value ? '素白' : '分色'
    el('sprint').setAttribute('aria-pressed', String(runTouch))
    document.querySelector('.journey').hidden = !tour.active
    const hints = wide
      ? [
          ['拖动', '旋转'],
          ['滚轮', '拉近所在区域'],
          ['V', '返回'],
          ['H', '隐藏'],
        ]
      : tour.active
        ? [
            ['WASD', '接管'],
            ['Shift', '加速'],
            ['R', '暂停'],
            ['H', '隐藏'],
          ]
        : [
            ['WASD', '移动'],
            ['Shift', '奔跑'],
            ['右键', '环视'],
            ['F', '鼠标'],
            ['C', '视角'],
            ['H', '隐藏'],
          ]
    el('keys').replaceChildren(
      ...hints.map(([key, action]) => {
        const label = document.createElement('span'),
          kbd = document.createElement('kbd')
        kbd.textContent = key
        label.append(kbd, action)
        return label
      }),
    )
    uiDirty = true
  }
  function clean() {
    el('hud').hidden = !el('hud').hidden
    el('restore').hidden = !el('hud').hidden
    el('notice').hidden = true
    uiDirty = true
  }
  function go(place) {
    residents?.back()
    if (!walk.canStand(place.x, place.z, high)) return notify('这里已被潮水淹没')
    release()
    tour.stop()
    if (dialog.open) dialog.close()
    p.x = place.x
    p.z = place.z
    view.place(place.yaw, place.pitch)
    cast.face(place.yaw)
    updateUi()
  }
  function openMap() {
    residents?.back()
    if (dialog.open) {
      dialog.close()
      return
    }
    release()
    chart.draw(p, view.yaw, high)
    dialog.showModal()
  }
  function orbit() {
    residents?.back()
    release()
    aim.wide = !aim.wide
    updateUi()
  }
  function toggleTour() {
    residents?.back()
    if (tour.active) tour.stop()
    else {
      release()
      const jump = tour.begin(p, high)
      const f = tour.look()
      const dir = Math.atan2(p.x - f.x, p.z - f.z)
      view.place(dir)
      cast.face(dir)
      if (jump) notify(tour.runningLap ? '已从内圈跑道出发' : '已回到附近的环游路线')
    }
    updateUi()
  }
  function changeTide() {
    if (tour.active) tour.stop()
    high = !high
    if (!walk.canStand(p.x, p.z, high)) {
      const dry = places.filter(q => walk.canStand(q.x, q.z, high))
      const shore = dry.reduce((a, b) => (distance(p, a) < distance(p, b) ? a : b))
      go(shore)
      notify('涨潮了，已回到' + shore.name)
    } else notify(high ? '涨潮 · 去灯塔请绕行风崖' : '低潮 · 栈桥外的石路露出了水面')
    updateUi()
  }
  function changeCamera() {
    if (aim.wide) orbit()
    else aim.high = !aim.high
  }
  function lock() {
    if (aim.wide) return
    if (document.pointerLockElement === canvas) {
      release()
      return
    }
    if (!canvas.requestPointerLock) return notify('按住右键拖动镜头')
    const request = canvas.requestPointerLock()
    request?.catch(() => notify('浏览器没有锁定指针，请按住右键拖动'))
  }
  const actions = {
    map: openMap,
    radar: openMap,
    tour: toggleTour,
    overview: orbit,
    restore: clean,
    lens: changeCamera,
    close: () => dialog.close(),
    sprint: () => {
      runTouch = !runTouch
      updateUi()
    },
    tide: changeTide,
    clay: () => {
      clay.value = 1 - clay.value
      updateUi()
    },
    time: () => {
      evening = !evening
      updateUi()
    },
  }
  for (const [id, fn] of Object.entries(actions)) el(id).onclick = fn
  el('avatar').onchange = event => {
    cast.switchTo(event.target.value, view.yaw)
    event.target.blur()
  }
  const shortcuts = {
    KeyR: toggleTour,
    KeyF: lock,
    KeyV: orbit,
    KeyC: changeCamera,
    KeyM: openMap,
    KeyT: actions.time,
    KeyQ: changeTide,
    KeyH: clean,
    KeyP: actions.clay,
    Digit0: () => go(site.plaza),
  }
  window.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return
    if (residents?.busy) return
    if (dialog.open) {
      if (!e.repeat && e.code === 'KeyM') dialog.close()
      return
    }
    if (e.target === el('avatar') && e.code.startsWith('Arrow')) return
    if (residents && !e.repeat && e.code === 'KeyJ') return residents.toggle()
    if (residents && !e.repeat && e.code === 'KeyE') return residents.talk()
    if (residents?.watching && (velocityKeys.includes(e.code) || e.code === 'Escape')) {
      residents.back()
      if (e.code === 'Escape') return
    }
    if (!e.repeat && e.code === 'Escape') {
      residents?.cancel()
      if (aim.wide) orbit()
      else if (el('hud').hidden) clean()
      else if (tour.active) toggleTour()
    }
    if (velocityKeys.includes(e.code)) {
      residents?.cancel()
      if (aim.wide) orbit()
      if (tour.active) toggleTour()
      e.preventDefault()
    }
    if (!e.repeat && Object.hasOwn(shortcuts, e.code)) {
      e.preventDefault()
      shortcuts[e.code]()
    }
    held.add(e.code)
  })
  window.addEventListener('keyup', e => held.delete(e.code))
  window.addEventListener('blur', release)
  document.addEventListener('visibilitychange', () => {
    previous = 0
    if (document.hidden) release()
  })
  document.addEventListener('pointerlockchange', () => {
    drag = null
    if (document.pointerLockElement === canvas) notify('鼠标环视 · Esc 释放')
  })
  document.addEventListener('mousemove', e => {
    if (document.pointerLockElement === canvas) view.turn(e.movementX * 0.0027, e.movementY * 0.0024)
  })
  canvas.oncontextmenu = e => e.preventDefault()
  canvas.onpointerdown = e => {
    if (document.pointerLockElement || drag) return
    canvas.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
  }
  canvas.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return
    view.turn((e.clientX - drag.x) * 0.005, (e.clientY - drag.y) * 0.0037)
    drag.x = e.clientX
    drag.y = e.clientY
  }
  canvas.onpointerup =
    canvas.onpointercancel =
    canvas.onlostpointercapture =
      e => {
        if (e.pointerId === drag?.id) drag = null
      }
  canvas.onwheel = e => {
    e.preventDefault()
    view.zoom(e.deltaY)
  }
  function resetStick() {
    stick.x = stick.z = 0
    el('stick').firstElementChild.style.transform = ''
  }
  function pointer(e) {
    const node = el('stick')
    if (!node.hasPointerCapture(e.pointerId)) return
    const rect = node.getBoundingClientRect()
    const x = e.clientX - rect.left - rect.width / 2,
      z = e.clientY - rect.top - rect.height / 2
    const l = Math.max(34, Math.hypot(x, z))
    stick.x = x / l
    stick.z = z / l
    node.firstElementChild.style.transform = 'translate(' + stick.x * 32 + 'px,' + stick.z * 32 + 'px)'
  }
  el('stick').onpointerdown = e => {
    residents?.back()
    if (tour.active) toggleTour()
    if (aim.wide) orbit()
    el('stick').setPointerCapture(e.pointerId)
    pointer(e)
  }
  el('stick').onpointermove = pointer
  el('stick').onpointerup = el('stick').onpointercancel = el('stick').onlostpointercapture = resetStick
  dialog.onclick = e => {
    if (e.target !== dialog) return
    const b = dialog.getBoundingClientRect()
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) dialog.close()
  }
  dialog.onclose = () => {
    previous = 0
    uiDirty = true
  }
  function move(dt) {
    const x = p.x,
      z = p.z
    const sprint = held.has('ShiftLeft') || held.has('ShiftRight') || runTouch
    if (!aim.wide) {
      residents?.approach(dt, walk, high)
      if (tour.active) {
        if (tour.advance(p, dt * (sprint ? 19 : 10.5))) {
          notify(tour.runningLap ? '跑完一圈 · 400 米' : '环游完成 · 已回到起点')
          updateUi()
        }
      } else {
        const a =
          +held.has('KeyD') - held.has('KeyA') + Number(held.has('ArrowRight')) - held.has('ArrowLeft') + stick.x
        const b = +held.has('KeyS') - held.has('KeyW') + Number(held.has('ArrowDown')) - held.has('ArrowUp') + stick.z
        if (a || b) {
          const indoor = roomAt(p.x, p.z)
          const pace = indoor ? (sprint ? 6.4 : 3.3) : sprint ? 10.5 : 5.6
          const speed = (pace * dt) / Math.max(1, Math.hypot(a, b))
          const c = Math.cos(view.yaw),
            s = Math.sin(view.yaw)
          walk.move(p, (a * c + b * s) * speed, (b * c - a * s) * speed, high)
        }
      }
    }
    delta.x = p.x - x
    delta.z = p.z - z
  }
  function render(now) {
    if (dialog.open || document.hidden) return
    const dt = previous ? clamp((now - previous) * 0.001, 0, 0.12) : 0
    previous = now
    time += dt
    sunset += ((evening ? 1 : 0) - sunset) * (1 - Math.exp(-dt * 3.5))
    if (!residents?.busy && !residents?.watching) move(dt)
    else delta.x = delta.z = 0
    const watched = residents?.update(now, dt, !aim.wide && !tour.active && !el('hud').hidden)
    const here = watched ?? p
    art.update(time, here, dt, evening, aim.wide, residents ? [p, ...residents.bodies.values()] : undefined)
    view.update(here, tour, dt, drag, watched)
    outdoors.visible = view.seesOutside(here)
    light(camera, here, time, sunset, high, aim.wide)
    cast.update(p, delta, time, dt, camera, aim.wide, residents?.bodies, here)
    if (!el('hud').hidden) chart.update(here, view.yaw, high, time, uiDirty, residents?.bodies)
    uiDirty = false
    renderer.render(scene, camera)
    if (!el('loading').hidden) el('loading').hidden = true
  }
  setupHud()
  window.addEventListener('resize', resize)
  resize()
  const params = new URLSearchParams(location.search)
  const spawn = Object.hasOwn(site, params.get('at'))
    ? site[params.get('at')]
    : import.meta.live
      ? site.home
      : site.plaza
  go(spawn)
  if (import.meta.live)
    residents = createResidents({
      player: p,
      position: () => ({ x: p.x, z: p.z, high, weather: evening ? 'eve' : 'sun' }),
      notify,
      watch,
      release,
    })
  if (params.has('wide')) orbit()
  renderer.setAnimationLoop(render)
}
start()
