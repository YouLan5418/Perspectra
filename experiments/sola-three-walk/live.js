import { canOffer, inReach, settle } from './encounters.js'
const by = id => document.getElementById(id)
const problems = {
  timeout: '等得有点久，试着再发一次吧。',
  model: '暂时没有收到回复。请检查本机 8025 的模型服务。',
  network: '连接已断开，请确认 AI 漫游服务仍在运行。',
}
const places = { lane: '海风小径', home: '客厅', cafe: '家庭餐厅', hall: '排练室' }
async function ask(data, signal, append) {
  const res = await fetch('/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify(data),
  })
  if (!res.ok) throw Error(res.status === 429 ? '同时对话太多，请稍后重试。' : '暂时无法交谈，请重新走近角色。')
  let rest = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    const rows = (rest + chunk).split('\n')
    rest = rows.pop()
    for (const row of rows) {
      const event = JSON.parse(row)
      if (event.problem) throw Error(problems[event.problem] || problems.network)
      if (event.delta) append(event.delta)
      if (event.done && (event.speech || event.silent)) return event
    }
  }
  throw Error(problems.network)
}

export function createLive(observe, receive, session, modelLabel = 'Gemini 3.8 Flash') {
  const line = by('line'),
    reply = by('say'),
    send = by('send'),
    status = by('ai-status'),
    retry = by('retry'),
    gift = by('offer')
  const log = by('memory'),
    list = by('log-lines')
  const past = new Map(),
    drafts = new Map()
  let focus = null,
    busy = null,
    failed = null
  const current = () => past.get(focus.actor)
  const stillHere = () => {
    const scene = observe()
    return focus && scene.place === focus.place && scene.actor === focus.actor && inReach(scene)
  }
  function tell(msg) {
    line.textContent = msg
    line.scrollTop = 0
  }
  function buttons() {
    send.disabled = (!!busy && busy.kind !== 'meet') || !reply.value.trim()
    gift.hidden = !canOffer(observe())
    gift.disabled = !!busy
    retry.hidden = !failed
    by('recall').disabled = !current().length
  }
  function abort() {
    busy?.controller.abort()
    busy = null
  }
  async function turn(kind, text = '') {
    if (!stillHere() || (busy && busy.kind !== 'meet')) return
    abort()
    const req = { kind, controller: new AbortController() }
    busy = req
    const scene = observe()
    failed = null
    const detail = { ...scene, kind, text }
    const record = current()
    buttons()
    if (kind === 'say') reply.value = ''
    tell('')
    status.textContent = kind === 'offer' ? '已递出，等待回应…' : kind === 'meet' ? '正在见面…' : '正在回应…'
    by('echo').textContent = kind === 'say' ? '你　' + text : kind === 'offer' ? '你递出了香柠苏打。' : ''
    by('page').classList.add('waiting')
    try {
      const answer = await ask({ id: session(), actor: focus.actor, kind, text }, req.controller.signal, delta => {
        if (req === busy && stillHere()) {
          by('page').classList.remove('waiting')
          line.append(delta)
        }
      })
      if (req !== busy || !stillHere()) return
      let notice = ''
      if (kind === 'offer') {
        // Only this physical offer may change the held prop. Dialogue is display-only.
        const result = settle(detail, answer.action)
        receive(answer.hand)
        detail.action = answer.action
        notice = result.note
      }
      const shown = answer.silent ? '（对方没有开口）' : answer.speech
      record.push({ ...detail, speech: shown })
      if (record.length > 10) record.shift()
      tell(shown)
      status.textContent = notice || modelLabel
    } catch (error) {
      if (req !== busy || req.controller.signal.aborted) return
      failed = { kind, text }
      if (req.kind === 'say' && !reply.value) reply.value = text
      status.textContent = '未完成'
      tell(error.name === 'Error' ? error.message : problems.network)
    } finally {
      if (req === busy) {
        busy = null
        by('page').classList.remove('waiting')
        buttons()
      }
    }
  }
  function open(scene, name, greeting) {
    focus = scene
    if (!past.has(scene.actor)) past.set(scene.actor, [])
    by('reader').classList.add('live')
    by('talk').hidden = false
    by('ai-tools').hidden = false
    reply.placeholder = '对' + name + '说点什么…'
    reply.value = drafts.get(scene.actor) || ''
    by('log-title').textContent = '和' + name + '的交谈'
    if (greeting) {
      status.textContent = '刚才对你说'
      tell(greeting)
      current().push({ ...scene, kind: 'meet', speech: greeting })
      if (current().length > 10) current().shift()
      buttons()
    } else turn('meet')
    if (matchMedia('(pointer:fine)').matches) reply.focus({ preventScroll: true })
  }
  function close() {
    if (!focus) return
    abort()
    drafts.set(focus.actor, reply.value)
    reply.blur()
    reply.value = ''
    by('reader').classList.remove('live')
    by('page').classList.remove('waiting')
    by('talk').hidden = true
    by('ai-tools').hidden = true
    by('echo').textContent = ''
    tell('')
    failed = focus = null
  }
  by('talk').onsubmit = e => {
    e.preventDefault()
    if (reply.value.trim()) turn('say', reply.value.trim())
  }
  reply.addEventListener('input', buttons)
  reply.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229 || e.repeat)) e.preventDefault()
  })
  retry.onclick = () => {
    if (failed) turn(failed.kind, failed.kind === 'say' ? reply.value.trim() || failed.text : '')
  }
  gift.onclick = () => turn('offer')
  by('recall').onclick = () => {
    list.replaceChildren()
    for (const h of current()) {
      const row = document.createElement('li')
      const title = document.createElement('small'),
        body = document.createElement('p')
      title.textContent =
        places[h.place] +
        '　' +
        (h.kind === 'say' ? '你说　' + h.text : h.kind === 'offer' ? settle(h, h.action).note : '见面')
      body.textContent = h.speech
      row.append(title, body)
      list.append(row)
    }
    log.showModal()
    list.scrollTop = list.scrollHeight
  }
  return { open, close }
}
