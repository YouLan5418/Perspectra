// Personal defaults for this scenario. No fictional work, possessions or encounters are created.
import { observation } from './world.mjs'

const favorite = { abu: 'jetty', chisa: 'lemons', summer: 'seat' }
const work = {
  晴天香柠树: 'pick',
  晴天栈桥: 'fish',
  晴天长椅: 'rest',
  雨天香柠树: 'pick',
  雨天长椅: 'rest',
}
const places = { lemons: '香柠树', jetty: '栈桥', seat: '长椅' }
const tasks = { pick: '采香柠', fish: '钓鱼', shift: '兼职', rest: '休息' }
const choices = {
  晴天去处: Object.keys(places),
  ...Object.fromEntries(
    Object.entries(work).map(([key, action]) => [
      key,
      action === 'rest' ? ['shift', 'rest'] : [action, 'shift', 'rest'],
    ]),
  ),
}
const labels = { ...places, ...tasks, ask: '每次自己决定' }
const readingChoices = {
  ...choices,
  晴天长椅: [...choices.晴天长椅, 'study'],
  雨天长椅: [...choices.雨天长椅, 'study'],
}
const morningChoices = Object.fromEntries(
  Object.entries(readingChoices).map(([key, opts]) => [key, key === '晴天去处' ? opts : [...opts, 'practice']]),
)

// An old work preference predates the new, competing morning activity. Retain
// the original receipt, but let its owner decide under the new timetable.
export function workKey(site, sky) {
  return (sky === '晴' ? '晴天' : '雨天') + places[site]
}

function currentMenu(world, actor, reading, morning) {
  const current = preferences(world, actor)
  if (morning)
    for (const key of Object.keys(work)) {
      if (current[key].since < 15) current[key] = { action: '待重选', previous: current[key].action }
    }
  return { current, available: morning ? morningChoices : reading ? readingChoices : choices }
}

export const scopes = ['今后同条件沿用本次选择', '仅此一次', '停用旧习惯']

// An express decision has its own evidence. A one-off never counts as consent,
// and retirement discards all pre-retirement evidence. Replaying earlier weeks
// still uses the historical two-use review.
export function learnedChoice(log, actor, slot, condition, options, progress, conditional = false, sale) {
  if (slot !== 'counter' && slot !== 'work') return
  const rows = log
    .map(r => r.week)
    .filter(r => r.actor === actor && r.slot === slot && (slot === 'work' ? r.condition === condition : r.day >= 8))
  const model = rows.filter(r => r.source === 'model')
  const decision = conditional && model.findLast(r => r.scope && r.scope !== scopes[1])
  const votes = model.filter(r => !r.scope && (!decision || r.day > decision.day)).slice(-3)
  const last = decision && decision.scope === scopes[0] && votes.length < 3 ? [decision] : votes
  const tail = last.at(-1)
  if (
    !tail ||
    (last.length !== 3 && tail !== decision) ||
    !last.every(r => r.action === tail.action) ||
    !Object.hasOwn(options, tail.action)
  )
    return
  const evidence = last.map(eventRef)
  const result = { action: tail.action, evidence }
  if (conditional && slot === 'counter') {
    const values = last.map(r => r.sale ?? sale.past(r))
    if (!values.every(v => v === values[0])) return
    result.sale = values[0]
    if (!sale.matches(result.sale)) return { ...result, interrupt: 'sale' }
  }
  if (!conditional && rows.filter(r => r.day > tail.day && r.source === 'learned').length >= 2)
    return { ...result, interrupt: 'review' }
  if (
    slot === 'counter' &&
    progress.closed.some(
      g => g.status === 'fulfilled' && (g.end > tail.day || (g.end === tail.day && g.slot !== 'work')),
    )
  )
    return { ...result, interrupt: 'fulfilled' }
  if (
    log.some(
      ({ week: r }) =>
        r.actor === actor && r.plan && (r.day > tail.day || (r.day === tail.day && (slot === 'work' || !tail.scope))),
    )
  )
    return { ...result, interrupt: 'goal' }
  return result
}

export async function openHabits(world, actors, wishes) {
  await world.commit('opening', (_, owner) =>
    actors.flatMap((actor, i) => {
      if (world.history['character:' + actor].some(r => r.initialHabits)) throw Error('不能重新覆盖个人习惯')
      return observation(owner, i, actor, [actor], {
        actor,
        place: world.place(actor),
        text: '自己的日常习惯',
        initialHabits: { 晴天去处: favorite[actor], ...work },
        ...(wishes && { wish: wishes[actor] }),
      })
    }),
  )
}

export function personalWish(world, actor) {
  return world.history['character:' + actor].find(r => r.wish)?.wish
}

export function preferences(world, actor) {
  const current = {}
  for (const { initialHabits, week } of world.history['character:' + actor]) {
    if (initialHabits) for (const [key, action] of Object.entries(initialHabits)) current[key] = { action, since: 0 }
    if (week?.actor === actor && week.change) {
      current[week.change.key] = { action: week.change.next, since: week.day }
    }
  }
  return current
}

export function usualChoice(world, actor, slot, site, sky, changed) {
  if (slot !== 'work' && slot !== 'route') return
  if (slot === 'route' && (changed || sky !== '晴')) return
  const key = slot === 'route' ? '晴天去处' : workKey(site, sky)
  const pref = preferences(world, actor)[key]
  if (pref && pref.action !== 'ask') return { key, ...pref }
}

export const eventRef = r => r.day + '/' + r.slot

// An optional edit piggybacks on an ordinary counter decision. No separate reflection request.
export function adjustmentMenu(world, actor, reading = false, morning = false) {
  const { current, available } = currentMenu(world, actor, reading, morning)
  return {
    含义: reading
      ? { ...labels, study: '用自己的谱集在长椅读谱', ...(morning && { practice: '去排练室独自练琴' }) }
      : labels,
    本人习惯: Object.fromEntries(
      Object.entries(current).map(([key, pref]) => [
        key,
        {
          当前: pref.action,
          ...(pref.previous && { 旧安排: pref.previous }),
          可改为: [...available[key], 'ask'].filter(k => k !== pref.action),
        },
      ]),
    ),
  }
}

export function adjustmentResult(world, actor, edits, seen, reading = false, morning = false) {
  if (Array.isArray(edits) && !edits.length) return {}
  if (!Array.isArray(edits) || edits.length !== 1 || !edits[0]) return { rejected: 'format' }
  const { key, next, event, purpose } = edits[0]
  const { current, available } = currentMenu(world, actor, reading, morning)
  if (typeof key !== 'string' || !Object.hasOwn(available, key) || !(next === 'ask' || available[key].includes(next)))
    return { rejected: 'choice' }
  const before = preferences(world, actor)[key]
  if (next === current[key].action) return { rejected: 'unchanged' }
  if (!seen.some(r => eventRef(r.week) === event)) return { rejected: 'evidence' }
  const reportPurpose = !!personalWish(world, actor)
  if (reportPurpose && !['wish', 'other'].includes(purpose)) return { rejected: 'purpose' }
  return {
    change: {
      key,
      previous: before.action,
      previousSince: before.since,
      next,
      event,
      ...(reportPurpose && { purpose }),
    },
  }
}

export function editSchema(view) {
  return {
    type: 'array',
    maxItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['key', 'next', 'event', ...(view.wish ? ['purpose'] : [])],
      properties: {
        key: { type: 'string', enum: Object.keys(choices) },
        next: { type: 'string', enum: Object.keys(view.adjust.含义) },
        event: { type: 'string', enum: view.history.map(h => h.编号) },
        ...(view.wish && { purpose: { type: 'string', enum: ['other', 'wish'] } }),
      },
    },
  }
}
