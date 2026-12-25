// A read-only experiment. The controller supplies the menu *actually offered*
// and the unmodified model choice. Without both, an agent action is ambiguous.
import { hashWorldJson } from '@perspectra/sdk/contracts'
import { currentLocation } from '@perspectra/core/kernel'

function condition({ actorId, origin, slot, options, known, goal }) {
  const menu = [...new Set(options)].filter(id => id !== origin).sort()
  if (menu.length < 2 || !actorId || !origin || !slot) return
  if (goal && !activeProject(goal)) return
  const project = goal
    ? { id: goal.id, batch: goal.batch, metric: goal.metric, until: goal.until, target: goal.target ?? null }
    : null
  return hashWorldJson('trial-route-condition', { actorId, origin, slot, menu, known, goal: project })
}

export function activeProject(goal) {
  return !!(
    goal.id &&
    goal.batch &&
    goal.metric &&
    Number.isSafeInteger(goal.until) &&
    goal.active === true &&
    Number.isSafeInteger(goal.now) &&
    goal.now < goal.until &&
    (goal.target === undefined ||
      (Number.isFinite(goal.target) && Number.isFinite(goal.progress) && goal.progress < goal.target))
  )
}

function observation({ store, address }, events, opportunity, revoked) {
  const { noticeSeq, known, actorId, goal } = opportunity
  const row = events[noticeSeq - 1]
  if (row?.eventType !== 'observation.upsert' || revoked.has(noticeSeq)) return
  const now = store.logicalTime(address, events.at(-1).seq)
  if (row.data.id !== 'notice-' + now || (goal && goal.now !== now)) return
  const { observerId, content } = row.data.value
  if (
    observerId !== actorId ||
    content?.eventNotice !== known ||
    hashWorldJson('project', content.goal ?? null) !== hashWorldJson('project', goal ?? null)
  )
    return
  return row
}

export function choiceReceipt({ store, address }, opportunity, decision) {
  const { actorId, origin, options } = opportunity
  const { before, source, choice, attempts, oneOff } = decision
  const key = condition(opportunity)
  if (
    !key ||
    opportunity.changed ||
    oneOff ||
    source !== 'model' ||
    attempts !== 1 ||
    !options.includes(choice) ||
    choice === origin ||
    !Number.isSafeInteger(before) ||
    before < 1
  )
    return
  const events = store.readEvents(address)
  const notice = observation({ store, address }, events.slice(0, before), opportunity, store.revokedSources(address))
  if (!notice) return
  if (currentLocation(events.slice(0, before), actorId) !== origin) return
  const round = events.slice(before)
  const resolved = round.filter(r => r.eventType === 'action.resolved')
  if (resolved.length !== 1 || round.some(r => r.transactionId !== resolved[0].transactionId)) return
  const { data, transactionId } = resolved[0]
  if (data.sourceRole !== 'agent' || data.actorId !== actorId || data.actionType !== 'move' || data.accepted !== true)
    return
  const authority = store.readRoundAuthority(address, transactionId)?.authority
  if (
    !authority ||
    authority.source === 'habit' ||
    authority.actorId !== actorId ||
    authority.actionId !== data.actionId ||
    authority.status !== 'accepted' ||
    authority.action?.actionType !== 'move' ||
    authority.action.parameters?.locationId !== choice
  )
    return
  // Neither a habit result nor a reservation start/finish can be a fresh vote.
  if (round.some(r => r.eventType === 'world.deferred-work' || r.eventType === 'character.mind-policy')) return
  const moves = round.filter(r => r.eventType === 'character.moved')
  const matches = m => m?.characterId === actorId && m.fromLocationId === origin && m.toLocationId === choice
  if (moves.length !== 1 || !matches(moves[0].data) || currentLocation(events, actorId) !== choice) return
  const own = round.find(r => {
    if (r.eventType !== 'observation.upsert') return false
    const v = r.data.value
    return (
      v.observerId === actorId &&
      v.actionId === data.actionId &&
      v.content.actorId === actorId &&
      v.content.actionType === 'move' &&
      v.content.status === 'accepted' &&
      matches(v.content.movement)
    )
  })
  if (!own || store.revokedSources(address).has(own.seq)) return
  return {
    key,
    actorId,
    origin,
    to: choice,
    seq: own.seq,
    hash: own.eventHash,
    noticeSeq: notice.seq,
    noticeHash: notice.eventHash,
  }
}

// Call before revealing the answer for this opportunity. A fork inherits only
// matching event hashes from the common prefix. Never return raw authority.
export function predictRoute({ store, address }, opportunity, receipts, through = store.head(address).headSeq) {
  const { actorId, origin, changed } = opportunity
  const key = condition(opportunity)
  if (!key || changed) return {}
  const events = store.readEventPrefix(address, through)
  if (currentLocation(events, actorId) !== origin) return {}
  const revoked = store.revokedSources(address)
  if (!observation({ store, address }, events, opportunity, revoked)) return {}
  const priorRoutes = new Set()
  for (const row of events) {
    if (row.eventType !== 'character.mind-policy' || row.data.actorId !== actorId) continue
    const policy = row.data
    if (policy.op === 'upsert_habit' && policy.actionTemplate.kind === 'move' && policy.trigger.locationId === origin)
      priorRoutes.add(policy.actionTemplate.locationId)
  }
  const votes = new Map()
  for (const r of receipts) {
    if (
      r.key !== key ||
      r.actorId !== actorId ||
      revoked.has(r.seq) ||
      revoked.has(r.noticeSeq) ||
      events[r.noticeSeq - 1]?.eventHash !== r.noticeHash
    )
      continue
    const row = events[r.seq - 1]
    if (
      row?.eventType !== 'observation.upsert' ||
      row.eventHash !== r.hash ||
      row.data.value.observerId !== actorId ||
      row.data.value.content?.movement?.toLocationId !== r.to
    )
      continue
    votes.set(row.data.value.actionId, r)
  }
  const tail = [...votes.values()].sort((a, b) => a.seq - b.seq).slice(-3)
  const last = tail.at(-1)?.to
  if (!last || priorRoutes.has(last)) return {}
  if (tail.length !== 3 || !tail.every(r => r.to === last)) return { last }
  return {
    last,
    candidate: { actorId, origin, to: last, seqs: tail.map(r => r.seq), notices: tail.map(r => r.noticeSeq) },
  }
}
