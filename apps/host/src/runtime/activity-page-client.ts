import { actionReplyOutcome } from '@perspectra/frontend'
import { pageFieldValue, pageRuleMatches } from './activity-page-rules.ts'

/** The opaque activity document receives one revocable port and a projection of its current options. */
export const ACTIVITY_PAGE_CLIENT = String.raw`
const pageOutcome = (${actionReplyOutcome.toString()})
const readPageField = (${pageFieldValue.toString()})
const matchesPageRule = (${pageRuleMatches.toString()})
let pageFrame = null, pagePort = null, pageMount = '', pageEntry = '', pageModel = '', pageBusy = false, pageTimer
let sceneStart = 0, chatLocation
function canSpeakHere() {
  return boundPage()?.sceneChat && init.capabilities.includes('speak') &&
    playerView.expression?.speech === 'free' && playerView.scene?.recipients?.length > 0
}
const pageURL = path => '/frontend/activity/' + path.split('/').map(encodeURIComponent).join('/')
function boundPage() {
  const a = playerView?.activity,
    pages = init?.activityPages
  return a?.active && a.id && a.key && pages && Object.hasOwn(pages, a.key) && playerView.status !== 'paused'
    ? pages[a.key]
    : null
}
function pageActions() {
  return (playerView?.actions || []).filter(
    o => (o.kind === 'move' && o.target?.kind === 'location') ||
      (boundPage()?.mailbox && isRemoteMessage(o)) ||
      (o.activityBinding && o.activityBinding.key === playerView.activity?.key && !isRemoteMessage(o)) ||
      (o.kind === 'interact' && o.target?.kind === 'character' && !isRemoteMessage(o) &&
        boundPage()?.sceneInteractions?.includes(o.action.parameters.definitionRef?.id) &&
        playerView.scene?.recipients?.some(recipient => recipient.id === o.target.id)) ||
      (o.kind === 'activity' && o.target?.kind === 'activity' && o.target.id === playerView.activity.key),
  )
}
function isRemoteMessage(o) {
  return o.kind === 'interact' && o.target?.kind === 'character' &&
    (o.action?.parameters?.bindingId === 'experiment:message' || o.messageAttachment === true)
}
// Resolve only names already shown to the player. Bound choices keep their fixed arguments in the Host.
function pageChoiceLabel(o) {
  const parts = [o.label]
  const name = o.target?.name
  if (name && name !== o.target.id && !o.label.includes(name)) parts.push(name)
  const recipient = o.action.parameters.arguments?.recipientId
  const who = recipient && playerView.scene?.recipients?.find(c => c.id === recipient)?.name
  if (who && who !== name && !o.label.includes(who)) parts.push('给 ' + who)
  return parts.join(' · ')
}
function pageMailbox() {
  const contacts = new Map(), messages = [], readThrough = {}, unread = new Set()
  for (const o of playerView.actions.filter(isRemoteMessage)) contacts.set(o.target.id, o.target.name)
  const read = new Set(init.readMessageIds || [])
  for (const { contactId, name, id, seq, text, outgoing, attachment } of playerView.messages || []) {
    contacts.set(contactId, name)
    messages.push({ contactId, seq, outgoing, text, ...(attachment ? { attachment } : {}) })
    if (!outgoing && !read.has(id)) unread.add(contactId)
    if (!outgoing && !unread.has(contactId)) readThrough[contactId] = seq
  }
  return { contacts: Array.from(contacts, ([id, name]) => ({id, name})), messages, readThrough }
}
function pageIdentity() {
  const a = playerView?.activity,
    tail = playerView?.tailRound
  return JSON.stringify([
    a?.key,
    a?.id,
    a?.revision,
    playerView?.scene?.locationId,
    tail?.worldVersion,
    tail?.candidateIds?.[(tail.candidateIndex ?? 1) - 1],
  ])
}

function clearPage() {
  if (!pageFrame) return
  if (currentNotice?.operation === 'activity-page') clearNotice()
  clearTimeout(pageTimer)
  pagePort?.close()
  pagePort = null
  pageFrame.remove()
  pageFrame = null
  pageMount = pageEntry = pageModel = ''
  frame.inert = false
}
function failPage() {
  stageFailed = stageSession
  stageOpen = false
  syncStage()
  setNotice('error', 'activity', '活动页面无法显示，已回到场景。')
}
function updatePage() {
  const page = boundPage()
  if (!page || !stageOpen || stageFailed === stageSession) {
    clearPage()
    return
  }
  const active = playerView.activity, entry = JSON.stringify([active.key, active.id, page.html])
  if (entry !== pageEntry) {
    clearPage()
    pageEntry = entry
    sceneStart = playerView.history?.at(-1)?.seq ?? 0
    chatLocation = playerView.scene?.locationId
    frame.inert = true
    const child = document.createElement('iframe')
    pageFrame = child
    child.id = 'activity-page'
    child.style.visibility = 'hidden'
    child.title = active.title + ' · 活动页面'
    child.setAttribute('sandbox', 'allow-scripts')
    child.referrerPolicy = 'no-referrer'
    const url = new URL(pageURL(page.html), location.origin)
    url.searchParams.set('activity', active.key)
    pageMount = crypto.randomUUID()
    url.hash = pageMount
    let loaded = false
    child.onload = () => {
      if (child !== pageFrame) return
      if (loaded) { failPage(); return }
      loaded = true
      if (child.style.visibility === 'hidden')
        pageTimer = setTimeout(() => { if (pageFrame === child && child.style.visibility === 'hidden') failPage() }, 5000)
    }
    child.src = url.href
    frame.after(child)
    return
  }
  if (!pagePort) return
  if (page.sceneChat && chatLocation !== playerView.scene?.locationId) {
    chatLocation = playerView.scene?.locationId
    sceneStart = playerView.scene?.changedAt ?? playerView.history?.at(-1)?.seq ?? 0
  }
  const elements = page.elements || []
  const view = {
    identity: pageIdentity(),
    title: active.title, phase: active.phase, public: active.public, stage: playerView.activityStage?.payload,
    disabled: pageBusy || playerView.status !== 'ready' || !init.capabilities.includes('perform'),
    ...(page.mailbox ? { mailbox: pageMailbox() } : {}),
    ...(page.sceneChat ? {
      canSpeak: Boolean(canSpeakHere()) && !pageBusy && playerView.status === 'ready',
      dialogue: init.capabilities.includes('history') ? (playerView.history || [])
        .filter(line => line.sceneSpeech && line.seq > sceneStart)
        .map(({ seq, speaker, text, player, segments }) => ({ seq, speaker, text, player, ...(segments ? { segments } : {}) })) : []
    } : {}),
    actions: pageActions().map(o => ({
      id: o.id, kind: o.kind, label: o.label,
      ...(o.activityBinding ? { choiceLabel: pageChoiceLabel(o) } : {}),
      operation: o.kind === 'move' ? 'move:' + o.target.id
        : o.activityBinding && o.activityBinding.key === active.key ? 'activity:' + o.activityBinding.id
        : o.action.parameters.definitionRef?.id,
      argumentSchema: o.argumentSchema, characterArguments: o.characterArguments,
      ...(o.kind === 'interact' && !o.activityBinding ? { parameters: o.action.parameters.arguments } : {}),
      ...(isRemoteMessage(o) ? { contactId: o.target.id } : {})
    })),
    recipients: (playerView.scene?.recipients || []).map(({ id, name }) => ({ id, name })),
    elements, css: page.css,
    matched: Object.fromEntries(elements.map(e => [e.id, (e.rules || []).map(r => matchesPageRule(r, readPageField(r.field, playerView)))]))
  }
  const signature = JSON.stringify(view)
  if (signature !== pageModel) { pageModel = signature; pagePort.postMessage({ type: 'view', view }) }
}
window.addEventListener('message', event => {
  const channel = event.ports[0]
  if (!channel || pagePort || !pageFrame || event.source !== pageFrame.contentWindow || event.origin !== 'null' ||
      event.data?.type !== 'activity-page-ready' || event.data.mount !== pageMount) return
  pagePort = channel
  channel.onmessage = async ({ data: r }) => {
    if (channel !== pagePort) return
    if (r?.type === 'rendered') {
      clearTimeout(pageTimer)
      pageFrame.style.visibility = 'visible'
      return
    }
    if (r?.type === 'markRead' && typeof r.requestId === 'string') {
      const row = (playerView.messages || []).find(line => !line.outgoing && line.contactId === r.contactId && line.seq === r.seq)
      const reply = result => { if (pagePort === channel) channel.postMessage({ type: 'result', requestId: r.requestId, ...result }) }
      if (!stageOpen || !boundPage()?.mailbox || r.identity !== pageIdentity() || !row)
        return reply({ ok: false, error: '找不到当前会话里的来信' })
      try {
        const { ids } = await publicApi('mailbox-read', { contactId: r.contactId, messageId: row.id })
        init.readMessageIds = [...new Set([...(init.readMessageIds || []), ...ids])]
        updatePage()
        reply({ ok: true })
      } catch (error) { reply({ ok: false, error: error.message }) }
      return
    }
    if (!['perform', 'speak'].includes(r?.type) || typeof r.requestId !== 'string') return
    const reply = result => { if (pagePort === channel) channel.postMessage({ type: 'result', requestId: r.requestId, ...result }) }
    const speaking = r.type === 'speak'
    const valid = speaking
      ? canSpeakHere() && typeof r.text === 'string' && r.text.trim() && r.text.length <= (playerView.settings?.inputCharacters || 2000)
      : init.capabilities.includes('perform') && pageActions().some(o => o.id === r.optionId) &&
        r.args && typeof r.args === 'object' && !Array.isArray(r.args)
    if (!stageOpen || !boundPage() || pageBusy || playerView.status !== 'ready' ||
        !valid || r.identity !== pageIdentity()) {
      reply({ ok: false, error: '请使用当前活动的可用操作' })
      return
    }
    if (currentNotice?.operation === 'activity-page') clearNotice()
    pageBusy = true
    updatePage()
    const actionId = crypto.randomUUID(), operation = speaking ? 'speak' : 'perform'
    const respond = outcome => {
      if (outcome.kind === 'acknowledged' || outcome.kind === 'confirmed') return reply({ ok: true })
      const error = outcome.reason || '操作结果尚未确认，请核对当前记录，不要重发。'
      if (channel === pagePort) setNotice('error', 'activity-page', error)
      reply({ ok: false, error })
    }
    try {
      const next = await publicApi('action', {
        requestId: crypto.randomUUID(), actionId, operation,
        payload: speaking ? { text: r.text.trim(), scope: 'scene_public' }
          : { optionId: r.optionId, ...(Object.keys(r.args).length ? { arguments: r.args } : {}) }
      })
      applyView(next)
      respond(pageOutcome(operation, next, undefined, actionId))
    } catch (error) {
      respond(pageOutcome(operation, undefined, error, actionId))
    } finally {
      pageBusy = false
      updatePage()
    }
  }
  updatePage()
})
`
