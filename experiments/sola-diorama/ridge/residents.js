import { company } from '../../sola-three-walk/company.js'
import { createLive } from '../../sola-three-walk/live.js'
import { names, places } from '../../sola-three-walk/encounters.js'
import { roomAt } from './venues.js'
import { distance } from './region.js'
import { el } from './atlas.js'
import { approachInRoom } from './town.js'
import { percentage } from './usage.js'

export function createResidents({ player, position, notify, watch, release }) {
  const bodies = new Map()
  const reader = el('reader'),
    memory = el('memory'),
    prompt = el('approach')
  let target = null,
    focus = null,
    selected = null,
    waiting = false,
    approaching = null
  const observe = () => {
    const q = bodies.get(focus)
    if (!q) return {}
    return {
      actor: q.id,
      person: { id: q.id, place: q.place, x: q.x, z: q.z },
      ...position(),
      place: roomAt(player.x, player.z)?.siteId ?? 'lane',
      hand: '',
    }
  }
  const panel = company(
    position,
    receive,
    id => {
      approaching = null
      target = id
      watch(id ? bodies.get(id) : null)
    },
    notify,
  )
  const live = createLive(observe, () => {}, panel.session, reader.dataset.model)
  const closeTo = q =>
    q.near && distance(player, q) <= 1.95 && (roomAt(player.x, player.z)?.siteId ?? 'lane') === q.place
  function receive(data) {
    if (!focus) el('startup').hidden = true
    el('dialogues').textContent = '交谈 ' + data.dialogues + ' 次'
    const { decision, talk } = data.usage
    el('cache-rate').textContent = percentage({
      input: decision.input + talk.input,
      cached: decision.cached + talk.cached,
      finished: decision.finished + talk.finished,
    })
    for (const [row, id, title] of [
      [decision, 'cache-decisions', '自主'],
      [talk, 'cache-talk', '交谈'],
    ]) {
      const amount = row.measured ? row.cached + ' / ' + row.input + ' · ' : ''
      const last = row.last ? row.last.cached + ' / ' + row.last.input + ' · ' + percentage(row.last) : '未上报'
      const wait = row.finished ? ' · 平均 ' + (row.elapsed / row.finished / 1000).toFixed(1) + ' 秒' : ''
      el(id).textContent =
        title +
        '　' +
        amount +
        percentage(row) +
        (row.finished ? '\n最近　' + last : '') +
        '\n命中 ' +
        row.hits +
        ' / ' +
        row.measured +
        ' 次' +
        wait +
        '\n消息追加 ' +
        row.wireAppended +
        ' · 窗口复用 ' +
        row.appended +
        ' · 请求 ' +
        row.attempts +
        ' 次' +
        (row.failed ? ' · 失败 ' + row.failed : '')
    }
    for (const q of data.people) {
      const body = bodies.get(q.id)
      if (!body) bodies.set(q.id, { ...q, dx: 0, dz: 0, to: q })
      else {
        // Only ease the drawn body. Never extrapolate a position for a talk or a door receipt.
        body.to = q
        body.status = q.status
        body.near = q.near
        body.visible = q.visible
        body.words = q.words
        body.place = q.place
        if (q.id === focus) Object.assign(body, { x: q.x, z: q.z, dx: 0, dz: 0 })
      }
    }
  }
  function chooseNearby() {
    const near = [...bodies.values()]
      .filter(q => closeTo(q) || (q.visible && q.place !== 'lane' && roomAt(player.x, player.z)?.siteId === q.place))
      .sort((a, b) => distance(player, a) - distance(player, b))
    const key = near.map(q => q.id + closeTo(q) + (q.words || '')).join('|')
    if (key !== prompt.dataset.key) {
      prompt.dataset.key = key
      prompt.replaceChildren(
        ...near.map((q, i) => {
          const b = document.createElement('button')
          if (i === 0) {
            const k = document.createElement('kbd')
            k.textContent = 'E'
            b.append(k)
          }
          b.append(
            !closeTo(q)
              ? '走近' + names[q.id] + '交谈'
              : q.words
                ? names[q.id] + '「' + q.words + '」'
                : '与' + names[q.id] + '交谈',
          )
          b.onclick = () => talk(q.id)
          return b
        }),
      )
    }
    selected = near[0]?.id
    prompt.hidden = !selected
  }
  function update(t, dt, canTalk) {
    panel.pulse(t)
    const a = 1 - Math.exp(-dt * 18)
    for (const q of bodies.values()) {
      q.dx = (q.to.x - q.x) * a
      q.dz = (q.to.z - q.z) * a
      q.x += q.dx
      q.z += q.dz
      q.walking = Math.hypot(q.dx, q.dz) > 0.0008
    }
    if (canTalk && !focus && !waiting && !target && !approaching) chooseNearby()
    else {
      selected = null
      prompt.hidden = true
    }
    return bodies.get(target)
  }
  function approach(dt, walk, high) {
    if (!approaching) return
    const q = bodies.get(approaching.id)
    if (closeTo(q)) {
      approaching = null
      void talk(q.id)
      return
    }
    if ((approaching.left -= dt) <= 0 || roomAt(player.x, player.z)?.siteId !== q.place || distance(player, q) > 10) {
      approaching = null
      return notify('对方走远了')
    }
    // Use exactly the player's normal walking speed and collision checks.
    // The host verifies distance and sight again after the last step.
    if (distance(player, q) < 1.32) return
    const next = approachInRoom(player, q)[0]
    if (!next) {
      approaching = null
      return notify('请先绕到对方身边')
    }
    const before = { x: player.x, z: player.z }
    const k = Math.min(1, (dt * 3.3) / Math.max(distance(player, next), 0.001))
    walk.move(player, (next.x - player.x) * k, (next.z - player.z) * k, high)
    if (dt > 0 && distance(player, before) < 0.0001) {
      approaching = null
      notify('请先绕到对方身边')
    }
  }
  async function talk(id = selected) {
    if (target || focus || waiting || !id) return
    release()
    if (!closeTo(bodies.get(id))) {
      if (bodies.get(id).visible) approaching = { id, left: 6 }
      return
    }
    waiting = true
    const words = bodies.get(id).words
    try {
      await panel.send('focus', id)
      focus = id
      const q = bodies.get(id)
      el('speaker').textContent = names[id]
      el('meeting-place').textContent = places[q.place]
      for (const img of reader.querySelectorAll('img')) img.hidden = img.dataset.actor !== id
      document.documentElement.classList.add('conversation')
      reader.showModal()
      live.open(observe(), names[id], words)
    } catch (error) {
      if (focus) await leave()
      notify(error.message)
    } finally {
      waiting = false
    }
  }
  async function leave() {
    if (!focus) return
    live.close()
    if (memory.open) memory.close()
    reader.close()
    document.documentElement.classList.remove('conversation')
    waiting = true
    try {
      await panel.send('leave')
      focus = null
      el('startup').hidden = true
      el('startup').onclick = null
    } catch (error) {
      // Keep an explicit retry path if the host has not acknowledged release.
      notify(error.message)
      el('startup').textContent = '离开交谈失败，点这里重试'
      el('startup').hidden = false
      el('startup').onclick = leave
    } finally {
      waiting = false
    }
  }
  el('hide-log').onclick = () => memory.close()
  el('back').onclick = leave
  reader.oncancel = e => {
    e.preventDefault()
    leave()
  }
  const params = new URLSearchParams(location.search)
  panel.send('start', params.get('habits') === 'off' ? false : undefined).catch(error => {
    el('startup').textContent =
      location.protocol === 'file:' ? '请用「启动同伴漫游」进入本机试玩' : '连接同伴失败，点这里刷新重试'
    el('startup').title = error.message
    el('startup').onclick = () => location.reload()
  })
  return {
    bodies,
    update,
    talk,
    approach,
    toggle: panel.toggle,
    cancel() {
      approaching = null
    },
    get busy() {
      return !!focus || waiting
    },
    get watching() {
      return !!target
    },
    back() {
      approaching = null
      if (target) panel.follow(null)
    },
  }
}
