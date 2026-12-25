// Second-week activities consume the same time slots as other choices.
import { names } from './encounters.js'

export const toolsByOwner = {
  abu: '星星饼干模具',
  chisa: '送餐宝静音轮组',
  summer: '限定谱集《海风小品》',
}

export function itemActions(bag) {
  if (bag.item === toolsByOwner.abu && bag.money >= 2)
    return { bakeStars: '用模具烤一盘双人星星饼干，面团费2枚，留给以后分享' }
  if (bag.item === toolsByOwner.chisa)
    return bag.installed
      ? { trial: '用已安装静音轮的送餐宝在餐厅完成一趟试送' }
      : { install: '把静音轮组装到送餐宝上，安装后可以试送' }
  if (bag.item === toolsByOwner.summer) return { practice: '带《海风小品》去排练室练琴一次，练过后可约人合奏这本谱集' }
  return {}
}

export const meetingSites = { cake: 'cake', piano: 'piano', album: 'album', stars: 'cake', score: 'piano' }
export const meetingActions = {
  cake: 'share',
  piano: 'together',
  album: 'together',
  stars: 'shareStars',
  score: 'playScore',
}
export const meetingText = {
  cake: '吃了一份双人餐',
  piano: '合奏',
  album: '看相册',
  stars: '分享了一盘星星饼干',
  score: '用《海风小品》合奏',
}

// The character writes the wish. Its measurable part must be expressible using real receipts.
export function milestones(actor, bag) {
  const list = {
    pick: '采摘',
    fish: '钓鱼',
    shift: '兼职',
    rest: '休息',
    cook: '做餐',
    meal: '与人共餐',
    duet: '与人合奏',
  }
  for (const other of ['abu', 'chisa', 'summer'])
    if (other !== actor) list['with_' + other] = '和' + names[other] + '一起参加任意晚间活动'
  if (bag.item === toolsByOwner.abu) Object.assign(list, { bakeStars: '烤星星饼干', shareStars: '请人吃星星饼干' })
  if (bag.item === toolsByOwner.chisa) list.trial = '用静音轮实际试送'
  if (bag.item === toolsByOwner.summer)
    Object.assign(list, { study: '在长椅读谱', practice: '用谱集独自练琴', playScore: '用自己的谱集约人合奏成功' })
  return list
}

function counts(metric, row, owner) {
  if (metric === 'cook') return ['cookFish', 'cookLemon'].includes(row.action)
  if (metric === 'duet') return row.slot === 'meet' && row.site === 'piano'
  if (metric === 'meal') return row.slot === 'meet' && row.site === 'cake'
  if (metric.startsWith('with_')) return row.slot === 'meet' && [row.actor, row.other].includes(metric.slice(5))
  return row.actor === owner && row.action === metric
}

// Only observations delivered to this actor enter the projection. Settle the old
// goal first, then apply any proposal for the future. No retroactive credit.
export function aspirations(log, actor) {
  let active = null
  const closed = []
  for (const { week: r } of log) {
    if (r.day <= 7) continue
    if (active && counts(active.metric, r, actor)) {
      active.progress++
      if (active.progress === active.amount) {
        closed.push({ ...active, end: r.day, status: 'fulfilled', slot: r.slot })
        active = null
      }
    }
    if (!r.plan || r.actor !== actor) continue
    const { op, metric, amount, title } = r.plan
    const carry = active?.metric === metric ? active.progress : 0
    if (active) closed.push({ ...active, end: r.day, status: op === 'cancel' ? 'cancelled' : 'revised' })
    active = op === 'cancel' ? null : { start: r.day, metric, amount, title, progress: carry }
  }
  return { active, closed }
}

export function planMenu(log, actor, bag, editable) {
  const { active, closed } = aspirations(log, actor)
  const canChange = !!active && editable
  return { active, recent: closed.slice(-2), canChange, metrics: active && !editable ? null : milestones(actor, bag) }
}

export function planSchema(plan) {
  return {
    type: 'array',
    maxItems: 1,
    items: {
      type: 'object',
      required: ['title', 'metric', 'amount'],
      additionalProperties: false,
      properties: {
        title: { type: 'string' },
        metric: { type: 'string', enum: [...Object.keys(plan.metrics), ...(plan.canChange ? ['cancel'] : [])] },
        amount: { type: 'integer', minimum: 1, maximum: 7 },
      },
    },
  }
}

export function planResult(log, actor, bag, editable, receipt, proposal) {
  const { active, canChange, metrics } = planMenu(log, actor, bag, editable)
  if (Array.isArray(proposal) && !proposal.length) return {}
  if (!metrics) return { planRejected: 'locked' }
  if (!Array.isArray(proposal) || proposal.length !== 1 || !proposal[0]) return { planRejected: 'format' }
  if (active && counts(active.metric, receipt, actor) && active.progress + 1 === active.amount)
    return { planRejected: 'already-fulfilled' }
  const { title, metric, amount } = proposal[0]
  if (metric === 'cancel' && canChange) return { plan: { op: 'cancel' } }
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 80 ||
    typeof metric !== 'string' ||
    !Object.hasOwn(metrics, metric) ||
    !Number.isInteger(amount) ||
    amount < 1 ||
    amount > 7
  )
    return { planRejected: 'invalid' }
  if (active?.metric === metric) {
    if (active.amount === amount) return { planRejected: 'unchanged' }
    if (amount <= active.progress + Number(counts(metric, receipt, actor))) return { planRejected: 'already-met' }
  }
  return { plan: { op: active ? 'revise' : 'create', title: title.trim(), metric, amount } }
}
