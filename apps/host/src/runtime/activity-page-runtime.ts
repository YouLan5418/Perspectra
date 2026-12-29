/** Runs inside the opaque activity frame. Only the Host owns the game API and checks submissions. */
export const ACTIVITY_PAGE_RUNTIME = String.raw`(() => {
'use strict'
const doc = document
const mount = location.hash.slice(1)
const pageURL = path => '/frontend/activity/' + path.split('/').map(encodeURIComponent).join('/')
const listeners = new Set(), requests = new Map()
let port, state, identityNow, bound = false, matched = {}, model = ''
let firstView
const ready = new Promise(resolve => { firstView = resolve })
window.PerspectraActivity = Object.freeze({
  ready,
  get view() { return state },
  subscribe(fn) {
    listeners.add(fn)
    if (state) fn(state)
    return () => listeners.delete(fn)
  }
})
let pageParts = []
function applyStylesheet(css) {
  if (!css) return
  const href = new URL(pageURL(css), document.URL).href
  if (Array.from(doc.querySelectorAll('link[rel~=stylesheet]')).some(link => link.href === href)) return
  const link = doc.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  return new Promise(resolve => {
    link.onload = link.onerror = resolve
    doc.head.append(link)
  })
}
function bindPageElements(doc, page) {
  pageParts = (page.elements || []).flatMap(row => {
    const el = doc.getElementById(row.id)
    if (!el || !el.style) return []
    const rules = row.rules || []
    const classes = new Set(Array.from(el.classList))
    const background = el.style.getPropertyValue('background-image'),
      priority = el.style.getPropertyPriority('background-image')
    const display = el.style.display === 'none' ? '' : el.style.display,
      displayPriority = el.style.getPropertyPriority('display')
    const src = el.getAttribute('src'),
      srcset = el.getAttribute('srcset')
    const part = {
      el,
      row,
      form: null,
      refresh() {
        const matching = rules.filter((_, i) => matched[row.id]?.[i])
        for (const r of rules)
          if (r.effect.kind === 'class')
            el.classList.toggle(
              r.effect.value,
              classes.has(r.effect.value) ||
                matching.some(m => m.effect.kind === 'class' && m.effect.value === r.effect.value),
            )
        const show = rules.filter(r => r.effect.kind === 'show')
        if (show.length) {
          const visible = show.every(r => matching.includes(r))
          el.hidden = !visible
          el.style.setProperty('display', visible ? display : 'none', visible ? displayPriority : 'important')
          if (visible && doc.defaultView.getComputedStyle(el).display === 'none')
            el.style.setProperty('display', 'revert', 'important')
          if (part.form) part.form.hidden = !visible
        }
        if (!rules.some(r => r.effect.kind === 'image')) return
        const image = matching.findLast(r => r.effect.kind === 'image')
        if (el.tagName === 'IMG') {
          const set = (key, val) => {
            if (val === null) el.removeAttribute(key)
            else if (el.getAttribute(key) !== val) el.setAttribute(key, val)
          }
          set('srcset', image ? null : srcset)
          set('src', image ? pageURL(image.effect.value) : src)
        } else
          el.style.setProperty(
            'background-image',
            image ? 'url("' + pageURL(image.effect.value) + '")' : background,
            image ? 'important' : priority,
          )
      },
    }
    if (row.operation && el.tagName === 'BUTTON') el.setAttribute('data-activity-operation', row.operation)
    return [part]
  })
}

function render(data) {
  const { actions, disabled } = data
  matched = data.matched
  if (!bound) {
    bindPageElements(doc, { elements: data.elements })
    bound = true
  }
  for (const part of pageParts) part.refresh()
  const signature = JSON.stringify([data.identity, actions, disabled, data.recipients])
  for (const el of doc.querySelectorAll('[data-activity-title]')) el.textContent = data.title
  for (const el of doc.querySelectorAll('[data-activity-phase]')) el.textContent = data.phase
  for (const el of doc.querySelectorAll('[data-activity-field],[data-stage-field]')) {
    const pub = el.hasAttribute('data-activity-field'), key = el.getAttribute(pub ? 'data-activity-field' : 'data-stage-field')
    const source = pub ? data.public : data.stage
    const val = source && Object.hasOwn(source, key) ? source[key] : null
    el.textContent = val == null ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val)
  }
  if (model === signature) return
  model = signature
  const current = state
  function setup(button, option, controls) {
    button.disabled = disabled || !option
    button.onclick = e => {
      e.preventDefault()
      if (!option || button.disabled) return
      const args = Object.create(null)
      for (const [key, input, choices] of controls) {
        if (!input.reportValidity()) return
        if (input.value === '') continue
        if (input.tagName === 'TEXTAREA') {
          try {
            args[key] = JSON.parse(input.value)
          } catch {
            input.setCustomValidity('请输入有效的 JSON')
            input.reportValidity()
            return
          }
        } else if (choices) args[key] = choices[Number(input.value)].value
        else if (input.type === 'number') args[key] = input.valueAsNumber
        else args[key] = input.value
      }
      void current.perform(option.id, args).catch(() => {})
    }
  }
  function controlsFor(option, group) {
    const schema = option.argumentSchema || {},
      fields = []
    for (const [key, s] of Object.entries(schema.properties || {})) {
      let choices
      if (option.characterArguments?.includes(key))
        choices = state.recipients.map(c => ({ value: c.id, label: c.name }))
      else if (Array.isArray(s.enum))
        choices = s.enum.map(value => ({
          value,
          label: typeof value === 'object' ? JSON.stringify(value) : String(value),
        }))
      else if (Array.isArray(s.oneOf) && s.oneOf.every(v => v && Object.hasOwn(v, 'const')))
        choices = s.oneOf.map(v => ({ value: v.const, label: v.title || String(v.const) }))
      else if (s.type === 'boolean')
        choices = [
          { value: true, label: '是' },
          { value: false, label: '否' },
        ]
      const label = doc.createElement('label')
      label.textContent = s.title || key
      const scalar = ['string', 'number', 'integer'].includes(s.type)
      const input = doc.createElement(choices ? 'select' : scalar ? 'input' : 'textarea')
      if (choices) {
        input.append(doc.createElement('option'))
        for (const [i, c] of choices.entries()) {
          const el = doc.createElement('option')
          el.value = String(i)
          el.textContent = c.label
          input.append(el)
        }
      } else if (scalar) {
        input.type = s.type === 'string' ? 'text' : 'number'
        if (input.type === 'number') input.step = s.type === 'integer' ? '1' : 'any'
      } else {
        input.placeholder = '填写 JSON'
        input.oninput = () => input.setCustomValidity('')
      }
      if (s.default !== undefined) {
        if (choices) {
          const selected = choices.findIndex(c => JSON.stringify(c.value) === JSON.stringify(s.default))
          if (selected >= 0) input.value = String(selected)
        } else input.value = scalar ? String(s.default) : JSON.stringify(s.default)
      }
      if (s.type === 'string' && s.maxLength !== undefined) input.maxLength = s.maxLength
      if (s.type === 'string' && s.minLength !== undefined) input.minLength = s.minLength
      if (s.minimum !== undefined) input.min = s.minimum
      if (s.maximum !== undefined) input.max = s.maximum
      input.disabled = disabled
      input.required = (schema.required || []).includes(key)
      input.name = key
      label.append(input)
      group.append(label)
      fields.push([key, input, choices])
    }
    return fields
  }
  for (const group of doc.querySelectorAll('[data-activity-actions]')) {
    group.replaceChildren()
    for (const option of actions) {
      if (option.kind === 'move') continue
      const row = doc.createElement('div'),
        btn = doc.createElement('button')
      btn.type = 'button'
      btn.textContent = option.choiceLabel || option.label
      setup(btn, option, controlsFor(option, row))
      row.append(btn)
      group.append(row)
    }
  }
  for (const btn of doc.querySelectorAll('button[data-activity-operation]')) {
    const op = btn.getAttribute('data-activity-operation')
    const matches = actions.filter(o => o.operation === op)
    const option = matches.length === 1 ? matches[0] : null
    const args = option?.argumentSchema?.properties
    // Editor-bound buttons get controls for the arguments on the currently offered operation.
    const part = pageParts.find(p => p.el === btn && p.row.operation)
    if (part?.form) {
      part.form.remove()
      part.form = null
    }
    if (part && matches.length > 1) {
      const form = doc.createElement('div'), label = doc.createElement('label'),
        picker = doc.createElement('select'), fields = doc.createElement('div')
      part.form = form
      form.hidden = btn.hidden
      label.textContent = '选择操作对象'
      picker.disabled = disabled
      const empty = doc.createElement('option')
      empty.value = ''
      empty.textContent = '请选择'
      picker.append(empty)
      for (const choice of matches) {
        const entry = doc.createElement('option')
        entry.value = choice.id
        entry.textContent = choice.choiceLabel || choice.label
        picker.append(entry)
      }
      label.append(picker)
      form.append(label, fields)
      btn.before(form)
      setup(btn, null, [])
      picker.onchange = () => {
        if (part.form !== form) return
        const selected = matches.find(choice => choice.id === picker.value)
        fields.replaceChildren()
        setup(btn, selected, selected ? controlsFor(selected, fields) : [])
      }
    } else if (part && option && args && Object.keys(args).length) {
      part.form = doc.createElement('div')
      part.form.hidden = btn.hidden
      btn.before(part.form)
      setup(btn, option, controlsFor(option, part.form))
    } else setup(btn, option && (!args || !Object.keys(args).length) ? option : null, [])
  }
}
function update(data) {
  const { identity, elements, matched, css, ...view } = data
  identityNow = identity
  state = Object.freeze({ ...view, ...(Array.isArray(view.dialogue) ? { speak(text) {
    if (!state.canSpeak || identity !== identityNow)
      return Promise.reject(new Error('此刻不能当面发言'))
    const requestId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      requests.set(requestId, { resolve, reject })
      port.postMessage({ type: 'speak', identity, requestId, text })
    })
  }} : {}), ...(view.mailbox ? { markRead(contactId, seq) {
    const requestId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      requests.set(requestId, { resolve, reject })
      port.postMessage({ type: 'markRead', identity, requestId, contactId, seq })
    })
  }} : {}), perform(optionId, args = {}) {
    if (state.disabled || identity !== identityNow || !state.actions.some(o => o.id === optionId))
      return Promise.reject(new Error('请使用当前活动的可用操作'))
    const requestId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      requests.set(requestId, { resolve, reject })
      try { port.postMessage({ type: 'perform', identity, requestId, optionId, args }) }
      catch (error) { requests.delete(requestId); reject(error) }
    })
  }})
  render(data)
  firstView(state)
  for (const fn of listeners) {
    try { fn(state) } catch (error) { console.error(error) }
  }
}
function connect() {
  if (parent === window) return
  const channel = new MessageChannel()
  port = channel.port1
  let styleReady, latest
  port.onmessage = async ({ data }) => {
    if (data?.type === 'view') {
      latest = data.view
      styleReady ??= Promise.resolve(applyStylesheet(data.view.css))
      await styleReady
      if (latest !== data.view) return
      const first = !bound
      update(data.view)
      if (first) port.postMessage({ type: 'rendered' })
    }
    if (data?.type === 'result') {
      const pending = requests.get(data.requestId)
      requests.delete(data.requestId)
      if (pending) data.ok ? pending.resolve() : pending.reject(new Error(data.error))
    }
  }
  parent.postMessage({ type: 'activity-page-ready', mount }, new URL(document.URL).origin, [channel.port2])
}
doc.addEventListener('submit', event => event.preventDefault())
doc.addEventListener('click', event => { if (event.target.closest?.('a')) event.preventDefault() })
doc.addEventListener('DOMContentLoaded', connect, { once: true })
})()
`
