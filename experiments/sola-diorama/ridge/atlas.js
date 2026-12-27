import { WIDTH, DEPTH, places, site, distance, SEA, bridges, pierDeck } from './region.js'
import { district, inDistrict, onField, pitch } from './district.js'
import { paintLandscape } from './land.js'
import { approach, rooms, roomAt, doorHalf } from './venues.js'
export const el = id => document.getElementById(id)

export function setupHud() {
  const paths = {
    door: 'M3 21h18M6 21V3h12v18M6 3l8 3v15M11 12v1',
    atlas: 'M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3zM9 3v15M15 6v15',
    view: 'M2 7V3h5m10 0h5v4M2 17v4h5m10 0h5v-4M3 15l5-6 4 5 4-8 5 9z',
    face: 'M12 6C1 6-1 19 8 19h8c9 0 7-13-4-13ZM9 12v1m6-1v1M12 6c0-3-2-4-4-3',
    walk: 'M14 3a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0ZM5 11l3-4 5 1 3 5h5M13 8l-3 6 5 2 1 6M10 14l-3 5H2',
    sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
    wave: 'M2 6q2 3 5 0t5 0t5 0t5 0M2 12q2 3 5 0t5 0t5 0t5 0M2 18q2 3 5 0t5 0t5 0t5 0',
    block: 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
    down: 'M5 9l7 7 7-7',
    close: 'M5 5l14 14M19 5L5 19',
  }
  for (const icon of document.querySelectorAll('[data-icon]'))
    icon.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
      paths[icon.dataset.icon] +
      '"/></svg>'
}
function route(ctx, track, width) {
  ctx.beginPath()
  for (let i = 0; i < track.points.length; i += 2) ctx.lineTo(track.points[i].x, track.points[i].z)
  ctx.closePath()
  ctx.lineJoin = 'round'
  ctx.lineWidth = width + 2
  ctx.strokeStyle = '#ffffe7d0'
  ctx.stroke()
  ctx.lineWidth = width
  ctx.strokeStyle = '#157c75'
  ctx.stroke()
}
function terrainMap(ground, art, high) {
  const map = paintLandscape(ground, SEA[+high])
  const ctx = map.getContext('2d')
  ctx.fillStyle = '#517e6670'
  for (const { x, z, h } of art.trees) {
    ctx.beginPath()
    ctx.arc(x, z, h * 0.35, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = '#876d58'
  for (const { x, z, w, d } of art.buildings) ctx.fillRect(x - w / 2, z - d / 2, w, d)
  const b = pierDeck
  ctx.fillRect(b.x - b.width / 2, b.start, b.width, b.n * b.step)
  ctx.fillStyle = '#f5eee0'
  for (const b of bridges) ctx.fillRect(b.x - b.width / 2, b.z - b.half, b.width, b.half * 2)
  return map
}
function locate(p) {
  const { x, z } = p
  const entrance = approach(x, z)
  if (entrance) return site[entrance.siteId]
  const near = places.reduce((a, b) => (distance(p, a) < distance(p, b) ? a : b))
  if (onField(p)) return site.field
  const inside = inDistrict(x, z)
  if (bridges.some(b => Math.abs(b.x - x) < b.width / 2 && Math.abs(b.z - z) < b.half))
    return { name: '跨河大桥', region: '两岸之间' }
  if (near.id !== 'field' && distance(near, p) < (inside || near.id === 'station' ? 19 : 33)) return near
  let name = '海滨小镇'
  if (inside) name = x < district.gate ? '第二索拉学院' : '海滨小镇'
  else if (x > 830 && z >= 347) name = '潮间石滩'
  else if (x > 728 && z > 365) name = '海风小径'
  else if (z < 175 || (z < 348 && x > 410)) name = x > 747 ? '风崖山道' : '北岭山道'
  else if (z > 493 && x < 308) name = '镜湖溪谷'
  else if (z > 493) name = '南坡田野'
  else if (x < 449) name = '西山林场'
  else if (x < district.gate) name = '第二索拉学院'
  return { name, region: '近 ' + near.name }
}
function marker(ctx, x, z, r) {
  ctx.save()
  ctx.translate(x, z)
  ctx.rotate(Math.PI / 4)
  ctx.lineWidth = Math.max(1.5, r * 0.28)
  ctx.strokeStyle = '#fffaf2'
  ctx.fillStyle = '#bc863e'
  ctx.fillRect(-r, -r, r * 2, r * 2)
  ctx.strokeRect(-r, -r, r * 2, r * 2)
  ctx.restore()
}
function hero(ctx, x, z, yaw, r) {
  ctx.save()
  ctx.translate(x, z)
  ctx.rotate(-yaw)
  ctx.scale(r, r)
  ctx.fillStyle = '#bd5436'
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 0.22
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(0, -1.55)
  ctx.lineTo(0.91, 0.99)
  ctx.lineTo(0, 0.59)
  ctx.lineTo(-0.91, 0.99)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}
export function buildAtlas(ground, art, tour, warp) {
  const maps = []
  const map = high => (maps[+high] ??= terrainMap(ground, art, high))
  const chart = el('chart').getContext('2d')
  const mini = el('mini').getContext('2d')
  const buttons = []
  const add = (host, p) => {
    const b = document.createElement('button')
    b.textContent = p.name
    if (rooms.some(v => v.siteId === p.id)) {
      const icon = document.createElement('i')
      icon.dataset.icon = 'door'
      b.append(icon)
      b.title = '前往' + p.name + '门前，靠近正门自动开门'
    }
    b.dataset.site = p.id
    b.onclick = () => warp(p)
    if (host === 'pins') {
      b.style.left = (p.x * 100) / WIDTH + '%'
      b.style.top = (p.z * 100) / DEPTH + 1.6 + '%'
    }
    el(host).append(b)
    buttons.push(b)
  }
  for (const p of places) {
    add('destinations', p)
    if (
      [
        'plaza',
        'field',
        'town',
        'station',
        'light',
        'stars',
        'fruit',
        'wind',
        'mill',
        'old',
        'pine',
        'pier',
        'fields',
        'pass',
        'shoal',
      ].includes(p.id)
    )
      add('pins', p)
  }
  function draw(p, yaw, high) {
    chart.setTransform(1.5, 0, 0, 1.5, 0, 0)
    chart.drawImage(map(high), 0, 0, WIDTH, DEPTH)
    const track = tour.track(high, p)
    route(chart, track, 5)
    for (const stop of places) if (stop.beacon) marker(chart, stop.x, stop.z, 8)
    hero(chart, p.x, p.z, yaw, 14)
    const inside = roomAt(p.x, p.z)
    for (const b of buttons) {
      b.disabled = high && b.dataset.site === 'shoal'
      b.classList.toggle('current', inside ? inside.siteId === b.dataset.site : distance(p, site[b.dataset.site]) < 6)
    }
    el('mapcaption').textContent = onField(p)
      ? '学院操场 · 内圈 400 米'
      : (high ? '涨潮 · 石路淹没' : '低潮 · 石路可走') + '　全程 ' + (track.length / 1000).toFixed(2) + ' 公里'
  }
  const label = (key, value) => {
    const t = el(key)
    if (t.textContent !== value) t.textContent = value
  }
  function drawRoom(v, p, yaw, bodies) {
    const { spec, scale, center, plot } = v
    const u = (p.x - plot.x) / scale,
      k = (p.z - center) / scale
    const local = spec.spots.find(s => Math.hypot(s.aim.x - u, s.aim.z - k) < 1.6)
    label('region', '海滨小镇 · 室内')
    label('place', spec.name)
    label('height', local?.label ?? '向南走出正门')
    mini.setTransform(1, 0, 0, 1, 0, 0)
    mini.fillStyle = '#55837b'
    mini.fillRect(0, 0, 320, 320)
    mini.setTransform(15.3, 0, 0, 15.3, 160, 152)
    mini.fillStyle = '#f5e7c4'
    mini.fillRect(-spec.width / 2, -spec.depth / 2, spec.width, spec.depth)
    for (const o of spec.obstacles) {
      mini.fillStyle = spec.palette.trim
      mini.fillRect(o.x - o.w / 2, o.z - o.d / 2, o.w, o.d)
    }
    mini.fillStyle = '#ffdf91'
    mini.fillRect(-doorHalf / scale, spec.depth / 2, (2 * doorHalf) / scale, 1.16)
    mini.setTransform(1, 0, 0, 1, 0, 0)
    mini.fillStyle = '#fff8e2'
    mini.font = 'bold 24px sans-serif'
    mini.textAlign = 'center'
    mini.fillText('出口', 160, 286)
    for (const q of bodies?.values() ?? [])
      if (q !== p && roomAt(q.x, q.z) === v)
        marker(mini, 160 + ((q.x - plot.x) * 15.3) / scale, 152 + ((q.z - center) * 15.3) / scale, 9)
    hero(mini, 160 + u * 15.3, 152 + k * 15.3, yaw, 13)
  }
  let last = -1
  function update(p, yaw, high, t, fast = false, bodies) {
    if (!fast && t - last < 0.085) return
    last = t
    const inside = roomAt(p.x, p.z)
    if (inside) return drawRoom(inside, p, yaw, bodies)
    const here = locate(p)
    label('region', here.region)
    label('place', here.name)
    label(
      'height',
      !tour.active && approach(p.x, p.z) ? '靠近正门自动开门' : '海拔 ' + Math.round(ground.height(p.x, p.z)) + ' m',
    )
    mini.setTransform(1, 0, 0, 1, 0, 0)
    mini.fillStyle = '#78b0c0'
    mini.fillRect(0, 0, 320, 320)
    const field = onField(p)
    const aim = field ? pitch : p,
      scale = field ? 1.55 : 1.62
    mini.setTransform(scale, 0, 0, scale, 160 - aim.x * scale, 160 - aim.z * scale)
    if (!tour.active) {
      const button = el('tour').querySelector('span')
      const text = field ? '跑道一圈' : '自动环游'
      if (button.textContent !== text) button.textContent = text
    }
    mini.drawImage(map(high), 0, 0, WIDTH, DEPTH)
    if (tour.active) route(mini, tour.track(high), 2.9)
    for (const q of places) if (q.beacon && distance(q, p) < 84) marker(mini, q.x, q.z, 3.9)
    for (const q of bodies?.values() ?? []) if (q !== p && distance(q, p) < 84) marker(mini, q.x, q.z, 4.8)
    hero(mini, p.x, p.z, yaw, 9)
    if (tour.active) {
      label('destination', tour.runningLap ? '操场 · 400 米' : '前往 ' + tour.next)
      label(
        'distance',
        '剩余 ' + (tour.runningLap ? Math.ceil(tour.left) + ' m' : (tour.left / 1000).toFixed(2) + ' km'),
      )
      el('bar').style.transform = 'scaleX(' + tour.progress + ')'
    }
  }
  return { update, draw }
}
