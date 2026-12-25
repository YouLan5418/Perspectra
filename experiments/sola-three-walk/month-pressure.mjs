// A goal is identified by the owner's own dated receipt, not its display text.
// Changing a wish, even to the same metric, starts a different commitment.
import { credit } from './month.mjs'
import { eventRef, scopes } from './week-habits.mjs'

const freshWish = '临时到本次新愿望结束'
export const ordinary = '本次正常决定'

export function objectives(month, active) {
  const result = {}
  const labels = ['本月第一项', '本月第二项', '近期甲', '近期乙']
  const current = [...month.long, ...month.short.slice(-2)]
  current.forEach((g, i) => {
    if (g.status === '进行中') result['临时到' + labels[i] + '结束'] = g
  })
  if (active) result['临时到当前自拟愿望结束'] = { ...active, value: active.progress, target: active.amount }
  return result
}

function advances(goal, action) {
  return credit(goal.metric, { action }) > 0
}

// This is a rough opportunity cost, never a forecast of future openings.
// Only actions on the current personal menu can justify interrupting a slot.
export function pressureLevels(goals, day, options) {
  const levels = []
  for (const [key, g] of Object.entries(goals)) {
    if (!g.end || day > g.end || !Object.keys(options).some(a => advances(g, a))) continue
    const gap = g.target - g.value
    const days = g.end - day + 1
    const slack = days - Math.ceil(gap / (g.metric === 'earn' ? 2 : 1))
    if (slack <= 1 && gap > 0) {
      levels.push({ key, start: g.start, metric: g.metric, gap, days, level: slack === 1 ? 1 : slack === 0 ? 2 : 3 })
    }
  }
  return levels
}

export const band = levels => Object.fromEntries(levels.map(g => [g.key + '/' + g.start, g.level]))

export function increased(levels, previous) {
  return levels.filter(g => g.level > (previous[g.key + '/' + g.start] ?? 0))
}

export const conflicts = (alerts, action) => alerts?.some(g => !advances(g, action))

// Only propose a repeat if at least one more earning/doing opportunity is
// needed after today's receipt. Social invitations always require a decision.
export function termMenu(goals, day, options, metrics) {
  const choices = {}
  for (const [key, g] of Object.entries(goals)) {
    if (g.end && g.end <= day) continue
    const compatible = Object.keys(options).filter(
      a => advances(g, a) && g.value + credit(g.metric, { action: a }) < g.target,
    )
    if (compatible.length) choices[key] = compatible
  }
  if (metrics) {
    const sameDay = Object.keys(options).filter(a => Object.keys(metrics).some(metric => advances({ metric }, a)))
    if (sameDay.length) choices[freshWish] = sameDay
  }
  return choices
}

// Bind only to a validated goal. New wishes begin after today's action.
export function termReceipt(scope, goals, action, day, plan) {
  if (!scope?.startsWith('临时到')) return {}
  let key = scope
  let goal = goals[key]
  if (key === freshWish) {
    key = '临时到当前自拟愿望结束'
    goal = plan && plan.op !== 'cancel' ? { start: day, metric: plan.metric } : undefined
  } else if (goal && !goal.end && plan) goal = undefined
  if (
    !goal ||
    !advances(goal, action) ||
    (goal.end && day >= goal.end) ||
    (scope !== freshWish && goal.value + credit(goal.metric, { action }) >= goal.target)
  ) {
    return { termRejected: true }
  }
  return { term: { key, start: goal.start, metric: goal.metric, ...(goal.end && { end: goal.end }) } }
}

export function temporary(log, actor, slot, condition, goals, options, sale) {
  const row = log.findLast(
    ({ week: r }) =>
      r.actor === actor &&
      ((condition && r.change?.key === condition) ||
        (r.slot === slot &&
          r.condition === condition &&
          (r.term || r.release || r.scope === scopes[0] || r.scope === scopes[2]))),
  )?.week
  if (!row?.term) return
  const { term, action } = row
  const goal = goals[term.key]
  const evidence = [eventRef(row)]
  if (!goal || goal.start !== term.start || goal.metric !== term.metric || goal.end !== term.end)
    return { release: evidence[0] }
  if (!Object.hasOwn(options, action)) return { unavailable: true }
  return {
    action,
    term,
    evidence,
    ...(sale && { sale: row.sale, ...(!sale.matches(row.sale) && { interrupt: 'sale' }) }),
  }
}
