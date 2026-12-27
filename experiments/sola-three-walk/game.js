/* global PORTRAITS */
import { createWalk } from './walk.js'
import { clamp } from './navigation.js'
import { houses } from './street.js'
import { sample } from './sample.js'
import { createLive } from './live.js'
import { company } from './company.js'

const by = id => document.getElementById(id)
const play = by('play'),
  canvas = by('world'),
  hud = by('hud'),
  reader = by('reader'),
  portrait = by('portrait')
const info = by('line'),
  options = by('choices'),
  advance = by('advance'),
  use = by('use')
const wet = { sun: '晴朗的午后', eve: '日落时分', rain: '阵雨' }
const destinations = ['lane', 'home', 'cafe', 'hall']
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const blurValues = [
  ['轻', 2.5],
  ['中', 5],
  ['深', 9],
]

function notice(label) {
  const box = by('loading')
  box.classList.remove('gone')
  box.querySelector('p').textContent = label
}
function icon(name) {
  return '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>'
}
async function start() {
  const autonomous = !!document.documentElement.dataset.live
  const walk = createWalk(canvas, autonomous)
  const s = walk.state
  let busy = false,
    last = performance.now(),
    closeTimer = 0
  const keys = new Set()
  let marks = [],
    hint = null,
    story = null,
    bag = '',
    blurLevel = 1
  let line = '',
    shown = 0,
    started = 0,
    choice = false,
    readPage = 0
  let zoom = 1,
    clean = false
  const observe = () => ({
    place: s.stage.name,
    actor: s.focus?.id,
    person:
      s.focus?.kind === 'talk'
        ? { id: s.focus.id, place: s.focus.place, x: s.focus.aim.x, z: s.focus.aim.z }
        : undefined,
    x: s.pos.x,
    z: s.pos.z,
    weather: s.weather,
    hand: bag,
  })
  const residents = autonomous
    ? company(
        () => ({ place: s.playerRoom, x: s.pos.x, z: s.pos.z, weather: s.weather }),
        data => {
          if (bag !== data.hand) keep(data.hand)
          if (walk.sync(data.people)) drawMarks()
        },
        id => {
          stop()
          hideTip()
          walk.watch(id)
          play.classList.toggle('watching', !!id)
          drawMarks()
        },
        toast,
      )
    : null
  const live = residents ? createLive(observe, keep, residents.session) : null
  const habits = new URLSearchParams(location.search).get('habits')
  const edition = habits === 'walk' ? ' · 连续走动' : ' · 连续习惯漫游'
  if (live) {
    document.querySelector('#help .note').textContent =
      '按 J 看同伴动向，点名字旁观，Esc 回到自己。走近同伴按 E，打字后回车发送。离开近景后，同伴会自己决定下一步。绿标显示连续完成次数或「专注中」。遇到新情况，或没有合适的习惯时，同伴再做决定。面板可开关习惯。每轮 24 次自主请求，可暂停或追加。近景交谈单独调用本机 8025。刷新重开，不写入学年日历存档。'
    by('when').textContent = wet[s.weather] + edition
  }
  const modal = () => document.querySelector('dialog[open]')
  const paused = () => busy || modal()
  s.reduced = reduced.matches
  reduced.addEventListener('change', () => (s.reduced = reduced.matches))
  function toast(msg) {
    clearTimeout(closeTimer)
    const el = by('toast')
    el.textContent = msg
    el.hidden = !msg
    if (msg) closeTimer = setTimeout(() => (el.hidden = true), 2660)
  }
  function hideTip() {
    by('tip').classList.add('faded')
  }
  function setClean(value) {
    s.clean = clean = value
    play.classList.toggle('clean', clean)
    if (clean) toast('')
    hud.inert = clean || !!story
    reader.inert = !story || clean
  }
  function changeWeather() {
    const next = { sun: 'eve', eve: 'rain', rain: 'sun' }[s.weather]
    s.weather = next
    by('when').textContent = wet[next] + (live ? edition : '')
    for (const svg of document.querySelectorAll('.weather')) {
      svg.querySelector('use').setAttribute('href', '#i-' + next)
      svg.dataset.mode = next
    }
  }
  function magnify(change) {
    zoom = change === 0 ? 1 : clamp(Math.round((zoom + change) * 100) / 100, 0.81, 1.68)
    by('zoom').querySelector('[data-action=reset]').textContent = Math.round(zoom * 100) + '%'
    document.querySelector('[data-action=out]').disabled = zoom <= 0.81
    document.querySelector('[data-action=in]').disabled = zoom >= 1.68
  }
  function stop() {
    keys.clear()
    walk.stop()
    canvas.classList.remove('target')
  }
  function setRoom(name, from) {
    walk.enter(name, from)
    drawMarks()
    walk.tick(0.016)
    markers()
  }
  function drawMarks() {
    const name = s.stage.name
    hint = null
    use.hidden = true
    const parent = by('markers')
    parent.replaceChildren()
    marks = s.stage.spots.map(spot => {
      const btn = document.createElement('button')
      btn.className = 'mark ' + spot.kind
      btn.dataset.id = spot.id
      btn.title = spot.kind === 'talk' ? '和' + spot.text + '说话' : spot.text
      btn.setAttribute('aria-label', btn.title)
      btn.innerHTML = icon({ item: 'spark', exit: 'door', door: 'door', talk: 'talk' }[spot.kind])
      if (spot.kind === 'talk') btn.append(spot.text)
      btn.onclick = () => approach(spot)
      parent.append(btn)
      return [spot, btn]
    })
    for (const row of document.querySelectorAll('[data-jump]')) {
      if (row.dataset.jump === name) row.setAttribute('aria-current', 'location')
      else row.removeAttribute('aria-current')
    }
    by('where').textContent = houses.find(h => h.id === name)?.title || '海风小径'
  }
  function travel(name) {
    if (busy) return
    if (s.watching) residents.follow(null)
    stop()
    hideTip()
    toast('')
    setClean(false)
    if (modal()) modal().close()
    busy = true
    const curtain = by('curtain')
    curtain.classList.add('down')
    const old = s.stage.name
    const swap = () => {
      try {
        setRoom(name, old)
        requestAnimationFrame(() => {
          curtain.classList.remove('down')
          busy = false
          last = performance.now()
        })
      } catch (error) {
        notice('地点载入失败。请重新打开完整的夏日漫游文件。')
        throw error
      }
    }
    const fade = curtain.getAnimations()[0]
    if (fade) fade.finished.then(swap)
    else requestAnimationFrame(swap)
  }
  function markers() {
    if (clean || story || modal()) return
    if (s.stage.name === 'lane') {
      const x = walk.subject().x
      const at = houses.find(h => Math.abs(x - h.x) < 5.57)
      const place =
        walk.subject().z > 8.72 ? '海边栈桥' : x > 25 && x < 33 ? '木拱桥' : at ? at.title + '门前' : '海风小径'
      if (by('where').textContent !== place) by('where').textContent = place
    }
    const head = walk.project(s.pos, 0.76)
    const labels = []
    for (const [spot, btn] of marks) {
      const point = walk.project(spot, spot.height)
      const x = point.x
      let y = Math.abs(point.x - head.x) < 42 && Math.abs(point.y - 21 - head.y) < 39 ? head.y - 49 : point.y
      if (autonomous && spot.kind === 'talk') {
        for (const prior of labels) if (Math.abs(x - prior.x) < 92 && Math.abs(y - prior.y) < 40) y = prior.y - 40
        labels.push({ x, y })
        const speech = btn.querySelector('.speech')
        if (spot.words) {
          if (!speech) {
            const bubble = document.createElement('span')
            bubble.className = 'speech'
            bubble.textContent = spot.words
            btn.append(bubble)
          } else if (speech.textContent !== spot.words) speech.textContent = spot.words
        } else if (speech) speech.remove()
      }
      const out = x < -17 || x > innerWidth + 17 || y < 49 || y > innerHeight + 23
      if (out !== btn.hidden) btn.hidden = out
      if (!out)
        btn.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0) translate(-50%,-100%)'
    }
    const closest = walk.nearby()
    if (closest === hint) return
    hint = closest
    use.hidden = !hint
    if (hint) use.querySelector('span').textContent = hint.kind === 'talk' ? '和' + hint.text + '说话' : hint.text
  }
  function approach(spot) {
    if (paused() || story || s.watching) return
    hideTip()
    stop()
    if (walk.inRange(spot)) activate(spot)
    else if (!walk.go(spot.aim, spot)) toast('这里走不过去，试试从另一侧靠近。')
  }
  async function activate(spot) {
    if (!spot || busy || story || s.watching) return
    stop()
    hideTip()
    if (spot.kind === 'door') return travel(spot.id.slice(5))
    if (spot.kind === 'exit') return travel('lane')
    toast('')
    const greeting = spot.words
    const before = bag
    let detail
    if (residents) {
      busy = true
      try {
        detail = await residents.send(spot.kind === 'talk' ? 'focus' : 'inspect', spot.id)
      } catch (error) {
        toast(error.name === 'Error' ? error.message : '没有连上本机漫游服务。')
        return
      } finally {
        busy = false
      }
    }
    story =
      live && spot.kind === 'talk'
        ? { name: spot.text, portrait: spot.id, live: true }
        : sample(spot, s.stage.name, before, s.weather)
    if (detail?.note) story.lines = [detail.note]
    s.focus = spot
    by('speaker').textContent = story.name
    const id = story.portrait
    portrait.hidden = !id
    reader.querySelector('[data-action=blur]').hidden = !id
    if (id) {
      portrait.dataset.id = id
      portrait.src = PORTRAITS[id]
      portrait.alt = story.name
    }
    canvas.classList.toggle('detail', !id)
    play.classList.add('reading')
    setClean(false)
    readPage = 0
    if (story.live) {
      line = ''
      shown = 0
      choice = false
      options.replaceChildren()
      advance.hidden = true
      live.open(observe(), spot.text, greeting)
      return
    }
    if (story.take && !residents) keep(story.take)
    showLine(story.lines[0])
  }
  function keep(value) {
    bag = value
    by('pocket').hidden = !value
    by('pocket').querySelector('span').textContent = value
  }
  function leave() {
    if (!story) return
    stop()
    if (story.live) {
      live.close()
      residents.send('leave').catch(() => toast('对话连接已中断，请刷新重开。'))
    }
    const message = story.take
    story = null
    s.focus = null
    setClean(false)
    play.classList.remove('reading')
    if (message) toast('已收好' + message)
    markers()
  }
  function showLine(str) {
    options.replaceChildren()
    line = str
    choice = false
    shown = 0
    started = performance.now()
    info.textContent = ''
    advance.hidden = false
    if (s.reduced) finishLine()
  }
  function finishLine() {
    shown = line.length
    info.textContent = line
    if (!story.choices || readPage !== story.lines.length - 1) return
    advance.hidden = true
    choice = true
    for (const [i, response] of story.choices.entries()) {
      const b = document.createElement('button')
      b.className = 'paper'
      const k = document.createElement('kbd')
      k.textContent = String(i + 1)
      b.append(k, response[0])
      b.onclick = () => answer(i)
      options.append(b)
    }
  }
  function answer(i) {
    if (!choice || !story.choices?.[i]) return
    const [, response, gift] = story.choices[i]
    story.choices = null
    if (gift) {
      keep(gift)
      story.take = gift
    }
    showLine(response)
  }
  function next() {
    if (!story || choice || story.live) return
    if (shown < line.length) return finishLine()
    if (++readPage >= story.lines.length) leave()
    else showLine(story.lines[readPage])
  }
  function keyUse() {
    if (s.watching) return residents.follow(null)
    hideTip()
    if (story) {
      next()
      return
    }
    const closest = walk.nearby()
    if (closest) activate(closest)
    else toast('走近一点，或直接点同伴、门和亮点。')
  }

  function sheet(id) {
    stop()
    hideTip()
    by(id).showModal()
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close()
    })
  }
  async function full() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch (error) {
      toast('浏览器暂时无法切换全屏。')
      console.warn('Fullscreen unavailable', error)
    }
  }
  const actions = {
    map: () => sheet('map'),
    help: () => sheet('help'),
    close: () => modal()?.close(),
    back: leave,
    weather: changeWeather,
    clean: () => setClean(!clean),
    fullscreen: full,
    in: () => magnify(0.12),
    out: () => magnify(-0.12),
    reset: () => magnify(0),
    pocket: () =>
      toast(
        {
          香柠: '去家庭餐厅，点吧台上的香柠苏打。',
          香柠苏打: '把它带到排练室，和夏空聊聊。',
          干花书签: '回阿布家，翻翻茶几上的相册。',
        }[bag],
      ),
    blur: () => {
      blurLevel = (blurLevel + 1) % blurValues.length
      const [label, value] = blurValues[blurLevel]
      document.documentElement.style.setProperty('--blur', value + 'px')
      by('blur-label').textContent = '虚化 · ' + label
    },
  }
  by('use').onclick = keyUse
  for (const b of document.querySelectorAll('[data-action]')) {
    b.onclick = () => {
      if (!busy) actions[b.dataset.action]()
    }
  }
  for (const b of document.querySelectorAll('[data-jump]')) b.onclick = () => travel(b.dataset.jump)
  reader.onclick = e => {
    if (e.target.closest('button') && e.target.closest('button') !== advance) return
    next()
  }
  canvas.addEventListener('click', e => {
    if (paused()) return
    if (clean) return setClean(false)
    if (story || s.watching) return
    hideTip()
    stop()
    const spot = walk.hit(e.clientX, e.clientY)
    if (spot) return approach(spot)
    if (!walk.go(walk.pick(e.clientX, e.clientY))) toast('这边走不通，换个方向试试。')
  })
  canvas.addEventListener('pointermove', e => {
    if (clean || story || s.watching || paused() || e.pointerType !== 'mouse') return
    canvas.classList.toggle('target', !!walk.hit(e.clientX, e.clientY))
  })
  canvas.addEventListener(
    'wheel',
    e => {
      e.preventDefault()
      if (!paused() && !story && e.deltaY !== 0) magnify(Math.sign(-e.deltaY) * 0.08)
    },
    { passive: false },
  )
  const walkKeys = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']
  const pressed = (...names) => (names.some(k => keys.has(k)) ? 1 : 0)
  window.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing || busy) return
    const key = e.key.toLowerCase()
    if (modal()) {
      if (key === 'm' || key === '?') modal().close()
      else if (modal().id === 'map' && /^[0-3]$/.test(key)) travel(destinations[Number(key)])
      return
    }
    if (key === 'tab') return
    if (e.target === by('say')) {
      if (key === 'escape') {
        e.preventDefault()
        leave()
      }
      return
    }
    if (story?.live && key === 'enter' && !e.target.closest?.('button')) {
      e.preventDefault()
      by('say').focus()
      return
    }
    if (
      (key === ' ' || key === 'enter') &&
      e.target.closest?.('button:focus-visible') &&
      e.target.matches(':focus-visible')
    )
      return
    if (key === 'h' || (key === 'escape' && clean)) {
      if (!e.repeat) setClean(!clean)
      return
    }
    if (clean && story) return
    if (!story && residents && key === 'j' && !e.repeat) {
      residents.toggle()
      return
    }
    if (s.watching && (key === 'escape' || walkKeys.includes(key))) {
      residents.follow(null)
      if (key === 'escape') return
    }
    if (!story && walkKeys.includes(key)) {
      e.preventDefault()
      hideTip()
      keys.add(key)
      return
    }
    if (e.repeat) return
    if (key === 'escape') {
      if (story) leave()
      else stop()
    } else if (['e', ' ', 'enter'].includes(key)) {
      e.preventDefault()
      keyUse()
    } else if (key === 't') changeWeather()
    else if (key === 'f') full()
    else if (story) {
      if (key === 'b' && story.portrait) actions.blur()
      if (key === '1' || key === '2') answer(Number(key) - 1)
    } else if (key === 'm') sheet('map')
    else if (key === '?' || key === '/') sheet('help')
    else if (key === '=' || key === '+') magnify(0.12)
    else if (key === '-') magnify(-0.12)
    else if (/^[0-3]$/.test(key)) travel(destinations[Number(key)])
  })
  window.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()))
  window.addEventListener('blur', stop)
  window.addEventListener('resize', walk.resize)
  document.addEventListener('visibilitychange', () => {
    last = performance.now()
    stop()
  })
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault()
    busy = true
    notice('图形设备暂停，正在等待恢复…')
  })
  canvas.addEventListener('webglcontextrestored', () => {
    busy = false
    by('loading').classList.add('gone')
    walk.resize()
  })
  function loop(t) {
    const dt = clamp((t - last) * 0.001, 0, 0.09)
    last = t
    if (!busy && !document.hidden) {
      residents?.pulse(t)
      const canWalk = !story && !modal() && !s.watching
      s.xAxis = canWalk ? pressed('d', 'arrowright') - pressed('a', 'arrowleft') : 0
      s.zAxis = canWalk ? pressed('s', 'arrowdown') - pressed('w', 'arrowup') : 0
      s.fast = keys.has('shift')
      s.zoom += (zoom - s.zoom) * (1 - Math.exp(-12 * dt))
      const arrived = walk.tick(dt)
      if (arrived) activate(arrived)
      markers()
      if (story && !story.live && shown < line.length) {
        const n = Math.floor((t - started) / 36)
        if (n >= line.length) finishLine()
        else if (n > shown) info.textContent = line.slice(0, (shown = n))
      }
    }
    requestAnimationFrame(loop)
  }
  setRoom('lane')
  if (residents) {
    try {
      await residents.send('start', habits === 'walk' ? 'walk' : habits !== 'off')
    } catch (error) {
      notice('本机漫游服务还没就绪。请检查启动窗口，然后刷新页面。')
      console.error(error)
      return
    }
    by('tip').textContent = '点同伴交谈，或按 J 旁观他们的日常'
  }
  by('loading').classList.add('gone')
  for (const src of Object.values(PORTRAITS)) new Image().src = src
  setTimeout(hideTip, 9250)
  requestAnimationFrame(loop)
}
start().catch(error => {
  notice('暂时无法绘制三维场景。请用支持 WebGL 2 的新版 Edge 或 Chrome 打开，确认硬件加速已启用。')
  throw error
})
