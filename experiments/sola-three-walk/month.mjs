// Days 29–58. Aspirations and obstacles are authored. Choices and outcomes are not.
const ambitions = {
  abu: ['把海风餐桌办成常来常往的小聚', ['host', 5], ['shareStars', 2]],
  chisa: ['把送餐宝用到家庭餐厅的日常备餐里', ['trial', 10], ['cook', 5]],
  summer: ['为月底的音乐交流会做好准备', ['practice', 10], ['playScore', 4]],
}
const periods = {
  abu: [
    [
      ['bakeStars', 3],
      ['earn', 8],
    ],
    [
      ['earn', 12],
      ['cook', 4],
    ],
    [
      ['bakeStars', 3],
      ['shareStars', 2],
    ],
  ],
  chisa: [
    [
      ['trial', 3],
      ['cook', 3],
    ],
    [
      ['earn', 9],
      ['trial', 5],
    ],
    [
      ['cook', 3],
      ['trial', 5],
    ],
  ],
  summer: [
    [
      ['practice', 3],
      ['earn', 8],
    ],
    [
      ['earn', 10],
      ['practice', 5],
    ],
    [
      ['playScore', 2],
      ['earn', 10],
    ],
  ],
}
const labels = {
  earn: '靠劳动或卖货获得徽记（枚，扣费前）',
  host: '自己请客且双方共餐',
  shareStars: '请人吃星星饼干',
  bakeStars: '烤星星饼干',
  cook: '用鲜货做双人餐',
  trial: '送餐宝试送',
  practice: '独自练琴',
  playScore: '用自己的谱集邀人合奏并到场',
}

// No forecasts before a notice. Restrictions are checked again at commit by the same menu.
const events = [
  ['cart', 29, 31, '送餐宝轮组返厂检查，不能试送'],
  ['hall', 30, 32, '排练室整修，暂停独奏、合奏，长椅读谱仍可用'],
  ['market', 39, 41, '餐厅收购柜检修，暂停收鱼和香柠，备餐照常'],
  ['detour', 43, 47, '通勤改道，生活费临时涨到每天2枚'],
  ['job', 46, 48, '小径摊主外出，暂停兼职'],
  ['oven', 50, 52, '烤箱停用，不能烤新饼干，旧存货可分享'],
]
export function conditions(day) {
  const active = events.filter(([, start, end]) => day >= start && day <= end)
  const codes = active.map(([code]) => code)
  const notices = active.map(([, , end, label]) => label + '，至第' + end + '天（含）')
  const reopened = events.filter(([, , end]) => day === end + 1).map(([code]) => code)
  const restored = {
    cart: '送餐宝归还',
    hall: '排练室重新开放',
    market: '餐厅恢复收购',
    detour: '通勤恢复原价',
    job: '小径恢复兼职',
    oven: '烤箱恢复',
  }
  return {
    codes,
    fee: codes.includes('detour') ? 2 : 1,
    notices: [...notices, ...reopened.map(code => restored[code])],
    changes: [...active.filter(([, start]) => day === start).map(([code]) => code), ...reopened],
  }
}

export function available(day, slot, options) {
  if (day < 29) return options
  const { codes } = conditions(day)
  if (slot === 'work') {
    if (codes.includes('job')) delete options.shift
    if (codes.includes('hall')) delete options.practice
  }
  if (slot === 'invite' && codes.includes('hall')) {
    for (const key of Object.keys(options)) if (key.endsWith(':score') || key.endsWith(':piano')) delete options[key]
  }
  if (slot === 'counter') {
    if (codes.includes('market')) {
      delete options.sellFish
      delete options.sellLemon
    }
    if (codes.includes('cart')) delete options.trial
    if (codes.includes('oven')) delete options.bakeStars
  }
  return options
}

export function monthlyOpening(day, actor) {
  const { notices } = conditions(day)
  const offset = day - 29
  return {
    ...(day === 29 && { ambition: ambitions[actor] }),
    ...(offset % 10 === 0 && { short: periods[actor][offset / 10] }),
    ...(notices.length && { notices }),
  }
}

export function credit(metric, r) {
  if (metric === 'earn') return { sellLemon: 3, sellFish: 4, shift: 2 }[r.action] ?? 0
  if (metric === 'cook') return Number(r.action === 'cookLemon' || r.action === 'cookFish')
  if (metric === 'host') return Number(r.slot === 'meet' && ['share', 'shareStars'].includes(r.action))
  return Number(r.action === metric)
}

export const focuses = ['兼顾', '长远', '近期甲', '近期乙', '自拟愿望', '生活周转']

export function monthProgress(log, actor, day, night = false) {
  const rows = log.map(r => r.week).filter(r => r.actor === actor && r.day >= 29 && r.day <= day)
  const [title, ...parts] = rows.find(r => r.ambition).ambition
  function measure([metric, target], start, end) {
    let value = 0,
      met
    for (const r of rows) {
      if (r.day < start || r.day > end) continue
      value += credit(metric, r)
      if (value >= target && !met) met = r.day
    }
    const status = met ? '完成' : day > end || (night && day === end) ? '到期未完成' : '进行中'
    return { metric, label: labels[metric], start, end, target, value, status, ...(met && { met }) }
  }
  const long = parts.map(p => measure(p, 29, 58))
  const short = rows.filter(r => r.short).flatMap(r => r.short.map((p, i) => measure(p, r.day, r.day + (i ? 9 : 5))))
  const start = short.at(-1).start
  const focus = rows.findLast(r => r.day >= start && r.focus)?.focus ?? '兼顾'
  return { title, long, short, focus }
}

export function monthView(log, actor, day) {
  const { title, long, short, focus } = monthProgress(log, actor, day)
  const line = g => g.label + ' ' + g.value + '/' + g.target + '，第' + g.end + '天截止，' + g.status
  return {
    长远: title,
    本月累计: long.map(line),
    近期甲: line(short.at(-2)),
    近期乙: line(short.at(-1)),
    当前侧重: focus,
    今日公告: conditions(day).notices,
  }
}

export function reconsider(log, actor, day, slot, learned) {
  if (day < 29) return
  const { changes } = conditions(day)
  if (slot === 'counter') {
    if ((day - 29) % 10 === 0) return 'period'
    if (
      changes.some(
        code =>
          ['market', 'detour'].includes(code) ||
          (code === 'cart' && actor === 'chisa') ||
          (code === 'oven' && actor === 'abu'),
      )
    )
      return 'event'
    if (learned && ['sellFish', 'sellLemon'].includes(learned.action)) {
      const work = log.findLast(r => r.week.actor === actor && r.week.slot === 'work')?.week.action
      if (work !== (learned.action === 'sellFish' ? 'fish' : 'pick')) return 'harvest'
    }
  }
  if (
    slot === 'work' &&
    (changes.includes('detour') || changes.includes('job') || (actor === 'summer' && changes.includes('hall')))
  )
    return 'event'
}
