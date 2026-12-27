import { names, places } from './encounters.js'
const by = id => document.getElementById(id)
const headers = { 'Content-Type': 'application/json' }

// Sync only while the page is visible. Commands share this queue with the latest position.
export function company(player, update, watch, toast) {
  const control = by('company'),
    panel = by('roster'),
    pause = by('pause-ai'),
    habits = by('habits')
  const rows = new Map()
  let id,
    latest,
    pending = 0,
    next = 0,
    following = null,
    offline = false,
    queue = Promise.resolve()
  function toggle(open = panel.hidden) {
    panel.hidden = !open
    control.setAttribute('aria-expanded', String(open))
  }
  function follow(actor) {
    following = actor
    watch(actor)
    by('return').hidden = !actor
    by('return').textContent = actor ? '旁观 ' + names[actor] + '　·　回到自己  Esc' : ''
    for (const [key, row] of rows) {
      row.button.setAttribute('aria-pressed', String(actor === key))
      row.badge.textContent = actor === key ? '返回' : '旁观'
    }
    if (innerWidth < 760) toggle(false)
  }
  const text = (node, value) => {
    if (node.textContent !== value) node.textContent = value
  }
  function render(data) {
    latest = data
    update(data)
    const idle = data.paused || data.problem || !data.remaining
    control.classList.toggle('idle', idle)
    text(
      control.querySelector('span'),
      data.problem ? 'AI 待重试' : data.paused ? '已暂停' : !data.remaining ? '补充次数' : '同伴动向',
    )
    const stats = data.habits
    habits.setAttribute('aria-pressed', String(stats.enabled))
    text(by('decisions'), (data.usage ? '自主 ' : '模型 ') + stats.requests + ' 次 · 习惯 ' + stats.completed + ' 次')
    text(by('budget'), data.problem ? '检查本机 8025' : '剩余请求 ' + data.remaining + ' 次')
    text(pause, data.problem ? '重试' : data.paused ? '继续' : '暂停')
    by('extend').hidden = data.remaining !== 0
    for (const p of data.people) {
      if (!rows.has(p.id)) {
        const button = document.createElement('button')
        const label = document.createElement('span'),
          tag = document.createElement('em'),
          detail = document.createElement('small'),
          badge = document.createElement('b')
        label.append(names[p.id], tag, detail)
        badge.textContent = '旁观'
        button.append(label, badge)
        button.dataset.person = p.id
        button.title = '只移动镜头，漂泊者留在原地'
        button.setAttribute('aria-pressed', 'false')
        button.onclick = () => follow(following === p.id ? null : p.id)
        by('friends').append(button)
        rows.set(p.id, { button, detail, badge, tag })
      }
      const row = rows.get(p.id)
      row.tag.hidden = !p.byHabit && !p.absorbed
      text(row.tag, p.absorbed ? '专注中' : p.streak > 1 ? '习惯 · 连续 ' + p.streak + ' 次' : '习惯')
      text(row.detail, places[p.place] + ' · ' + p.status)
    }
    for (const entry of document.querySelectorAll('[data-jump]')) {
      const at = data.people.filter(p => p.place === entry.dataset.jump).map(p => names[p.id])
      const detail = entry.querySelector('small')
      if (detail) text(detail, at.join('、') || '暂时没人')
    }
  }
  async function post(op, target) {
    const response = await fetch('/world', {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ op, id, target, player: player() }),
    })
    if (response.status === 410) throw Error('这次漫游已结束，请刷新重开。')
    if (!response.ok) throw Error(op === 'focus' ? '对方走远了，再靠近一点。' : '没有完成操作，请稍后再试。')
    const data = await response.json()
    if (op === 'start') {
      id = data.id
      by('companions').hidden = false
      toggle(innerWidth >= 1060 && innerHeight >= 640)
    }
    render(data)
    return data
  }
  function send(op, target) {
    pending++
    const result = queue
      .then(() => post(op, target))
      .finally(() => {
        pending--
      })
    queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
  function pulse(t) {
    if (pending || !id || t < next || document.hidden) return
    next = t + 130
    send('sync')
      .then(() => {
        offline = false
      })
      .catch(error => {
        if (!offline) toast(error.name === 'Error' ? error.message : '与漫游服务断开，正在重连。')
        offline = true
        next = performance.now() + 3000
      })
  }
  control.onclick = () => toggle()
  by('return').onclick = () => follow(null)
  habits.onclick = async () => {
    habits.disabled = true
    try {
      const data = await send('habits', !latest.habits.enabled)
      toast(data.habits.enabled ? '已开启连续习惯，遇到新情况再决定。' : '已关闭习惯，每次自主决定都询问模型。')
    } catch {
      toast('没有连上本机漫游服务。')
    } finally {
      habits.disabled = false
    }
  }
  pause.onclick = async () => {
    pause.disabled = true
    try {
      await send(latest.paused || latest.problem ? 'resume' : 'pause')
    } catch {
      toast('没有连上本机漫游服务。')
    } finally {
      pause.disabled = false
    }
  }
  by('extend').onclick = () => send('extend').catch(() => toast('没有连上本机漫游服务。'))
  window.addEventListener('pagehide', e => {
    if (id && !e.persisted)
      navigator.sendBeacon('/world', new Blob([JSON.stringify({ op: 'close', id })], { type: 'application/json' }))
  })
  return { send, pulse, toggle, follow, session: () => id }
}
