import { freshLife } from './activities.js'
import { clock, stamp, dates, goods, item, places, friends, names, anchor, weather, rain, slotLabel } from './coast.js'

const profiles = {
  abu: { money: 60, weekly: 40, wish: 'lamp', work: '照料屋子', place: 'home', x: 1.99, z: 0.66, defaultPlan: 'rest' },
  chisa: {
    money: 42,
    weekly: 30,
    wish: 'wheel',
    work: '调试送餐宝',
    place: 'cafe',
    x: 2,
    z: 1.64,
    defaultPlan: 'shift',
  },
  summer: { money: 30, weekly: 30, wish: 'score', work: '练琴', place: 'hall', x: 0.75, z: 0.61, defaultPlan: 'shift' },
}
export function initialPeople() {
  return Object.fromEntries(
    friends.map(id => {
      const { money, wish, work, place, x, z } = profiles[id]
      return [
        id,
        {
          id,
          money,
          paidThrough: 0,
          wish,
          work,
          place,
          x,
          z,
          status: work,
          life: freshLife(),
          memory: [],
          owned: {},
          ledger: [],
          routine: null,
          uses: 0,
          read: 0,
          checked: 0,
        },
      ]
    }),
  )
}

export function record(s, text, delta = 0) {
  s.diary.push({ day: s.day, time: s.time, text, delta })
}
export function remember(s, p, text) {
  p.memory.push('3/' + s.day + ' ' + clock(s.time) + ' ' + text)
}
export function post(s, p, delta, text) {
  if (p.money + delta < 0) throw Error('同伴的钱不够')
  p.money += delta
  p.ledger.push({ day: s.day, time: s.time, text, delta })
  remember(s, p, text)
}
// The prototype counts school days from 3/18. Only enter a new week once,
// whether reached via a normal morning or a restored game.
export function payWeek(s) {
  if (s.scene !== 'play' || s.day < 18) return
  const monday = 18 + 7 * Math.floor((s.day - 18) / 7)
  for (const p of Object.values(s.people)) {
    if (p.paidThrough >= monday) continue
    const { money, weekly } = profiles[p.id]
    if (!p.paidThrough) {
      // Reconcile old opening balances without undoing a shift, purchase or trip.
      const starting = p.money - p.ledger.reduce((sum, r) => sum + r.delta, 0)
      if (starting < money) post(s, p, money - starting, '补齐开学生活费 ' + (money - starting) + ' 枚。')
    }
    post(s, p, weekly, '当周生活费到账 ' + weekly + ' 枚。')
    p.paidThrough = monday
    if (p.wish && p.money >= goods[p.wish][1]) p.routine = null
  }
}
export function progress(s, p, key, partner) {
  const g = p.life.goal
  if (!g || g.key !== key || (g.partner && g.partner !== partner?.id)) return
  if (++g.progress < g.count) return
  p.life.log.push({ day: s.day, time: s.time, kind: 'complete', ...g })
  remember(s, p, '达到了自己设的行动条件，共 ' + g.count + ' 次。愿望原文「' + g.title + '」。')
  p.life.goal = null
  p.life.plan = null
}
function idle(p) {
  delete p.site
  const { place, x, z } = profiles[p.id]
  Object.assign(p, { place, x, z, status: p.work })
}
async function observe(s, p, ask) {
  if (p.place === 'home' && s.display.cookie && !p.noticed) {
    p.noticed = true
    remember(s, p, '餐桌上放着一盒咖啡饼干。')
  }
  if (p.id === 'chisa' && p.place === 'cafe' && p.checked < s.feedback.length) {
    const incoming = s.feedback.slice(p.checked).filter(text => !text.startsWith(names[p.id] + ' · '))
    for (const text of incoming) remember(s, p, '读到吧台反馈单 ' + text)
    p.checked = s.feedback.length
    if (!incoming.length) return
    const result = await decide(
      s,
      p,
      'feedback',
      '读到了新的署名反馈。现在有一次试机的空档。',
      {
        try: '按收到的反馈试机，留下完成记录',
        later: '暂时保留单子，继续手头的事',
      },
      'try',
      ask,
    )
    if (result.action === 'try') {
      s.tested = p.checked
      p.status = '照反馈单试机'
      remember(s, p, '按反馈单做过复试。')
    }
  }
  if (p.id !== 'summer' || p.place !== 'hall') return
  // Only the noticeboard and notes that were actually read can prompt a follow-up.
  let trace = false
  for (const n of s.notes) {
    if (n.seen) continue
    n.seen = true
    remember(s, p, '读了琴盒便签 ' + n.text + (n.map ? '，附有听位草图' : ''))
    trace ||= n.map
  }
  if (s.day >= 20 && s.posts.length > p.read) {
    for (const post of s.posts.slice(p.read)) remember(s, p, '在招新帖读到 ' + post.author + '：' + post.text)
    trace ||= s.posts.slice(p.read).some(post => post.map)
    p.read = s.posts.length
  }
  if (trace && !s.checkedSeat) {
    const result = await decide(
      s,
      p,
      'seat',
      '读到了带后排视线图的留言。怎么用现在这个空档？',
      {
        check: '参考草图在后排复查，调整谱架，留下复查记录',
        later: '继续自己的练习，先不挪谱架',
      },
      'check',
      ask,
    )
    if (result.action !== 'check') return
    s.checkedSeat = true
    s.seat = '侧过的谱架'
    p.status = '拿着草图复查后排'
    remember(s, p, '参考署名草图，把谱架转向侧面，在后排复查过。')
    s.follow = { day: s.day, time: s.time, text: '夏空 · 已按草图侧过谱架，在后排复查。' }
    if (s.day >= 20 && s.posts.some(t => t.map))
      s.posts.push({ day: s.day, author: '夏空 · 听位记录', text: '附图的位置已复查，谱架侧转。', time: s.time })
  }
}
// The prompt is built from the given person's own receipts, never the save or player journal.
export function viewpoint(s, p) {
  return {
    ...(p.life?.log.length ? { 个人愿望: p.life.goal ?? '暂无', 相处经历: p.life.ties } : {}),
    日期: stamp(s.day) + ' ' + clock(s.time),
    天气: weather(s),
    地点: places[p.place],
    手边: p.status,
    可用徽记: p.money,
    随身: Object.keys(p.owned).map(item),
    打算: p.wish ? '想添置' + item(p.wish) + '，标价' + goods[p.wish][1] : '已经购得想要的东西，可以拿来用',
    日常: p.work,
    开学回忆: s.opening[p.id] || [],
    亲历: p.memory,
    已确认: s.dates.filter(a => a.who === p.id && a.status === 'booked').map(slotLabel),
  }
}
export async function decide(s, p, kind, question, options, defaultAction, ask, extra = {}) {
  if (!s.ai || !ask) return { action: defaultAction }
  // Host evidence is read synchronously. A failed read must abort this step,
  // while a rejected model request may fall back to the ordinary routine.
  const input = { kind, question, options, context: viewpoint(s, p), ...extra }
  const request = ask.prepare ? await ask.prepare(p.id, input) : input
  const pending = ask(p.id, request)
  s.stats.calls++
  try {
    const answer = await pending
    if (
      !Object.hasOwn(options, answer.action) ||
      typeof answer.text !== 'string' ||
      answer.text.length > 360 ||
      (kind === 'talk' && !answer.text.trim())
    )
      throw Error('内容格式不符')
    return answer
  } catch (error) {
    s.stats.misses++
    s.ai = false
    const cause = error?.name === 'TimeoutError' ? '本机模型超时' : '本机模型没有完成回应'
    s.warning = cause + '，已切回免模型日程。可在背包里重新开启。'
    return { action: defaultAction }
  }
}
export function moveHome(s) {
  for (const p of Object.values(s.people)) idle(p)
  s.people.abu.status = '整理早餐桌'
  if (s.day >= 23) s.people.summer.status = '整理手稿'
  const end = s.diary.filter(n => n.day === s.day - 1).at(-1)
  s.morning =
    (rain(s.day) ? '雨把花圃浇透了。' : '今天适合把窗户打开。') +
    (s.display.cookie ? '餐桌上多了一盒饼干。' : s.display.frame ? '窗边相框还在。' : '钥匙放在老地方。')
  if (end) s.yesterday = end.text
  else s.yesterday = ''
}
const atShift = (p, i) => Object.assign(p, { place: 'lane', x: 13.32 + i * 1.08, z: 3.56, status: '外联短班' })
function fare(s, p) {
  return s.dates.filter(a => a.who === p.id && a.status === 'booked').reduce((sum, a) => sum + a.fee, 0)
}
// The eligibility signal is a per-character fact. A new goal, purchase,
// sold-out notice or fare shortfall invalidates yesterday's route.
export function condition(s, p) {
  if (!s.afternoon || s.afternoon.evening || reserved(s, p)) return 'closed'
  if (p.money < fare(s, p) && s.day <= 22) return 'fare'
  if (p.wish === 'score' && !s.stock) return 'sold-out'
  if (p.wish && s.day < 23 && p.money < goods[p.wish][1]) return 'saving-' + p.wish
  return p.wish ? 'choosing-' + p.wish : 'using-' + profiles[p.id].wish
}
const workSpot = { abu: 'radio', summer: 'piano', chisa: 'drink' }
export function destination(id, action) {
  return action === 'shift' ? 'location:lane' : 'location:spot-' + (action === 'walk' ? 'seat' : workSpot[id])
}
function beginSlot(s) {
  for (const p of Object.values(s.people)) {
    if (reserved(s, p)) continue
    idle(p)
    if (p.wish === 'score' && !s.stock && !p.soldOut) {
      remember(s, p, '查过柜台的价签，限定谱集已经售罄。')
      p.soldOut = true
    }
  }
}

export async function afternoon(s, ask, arrivals = new Map()) {
  const choices = []
  for (const [i, p] of Object.values(s.people).entries()) {
    if (reserved(s, p)) continue
    const key = condition(s, p)
    const saving = key.startsWith('saving-')
    const work = p.owned.score ? '翻练限定谱集' : p.owned.wheel ? '试用静音轮' : p.owned.lamp ? '在暖灯下看书' : p.work
    const route = arrivals.get(p.id)
    let action = route
    if (!route && key === 'fare') {
      const choice = await decide(
        s,
        p,
        'plan',
        '周末约见还差车费，今天 17 点只有一个空档。',
        {
          shift: '做一班外联补 18 枚车费',
          free: '改为与对方在近岸免费散步，留出日常时间',
        },
        'shift',
        ask,
      )
      if (choice.action === 'free') {
        for (const a of s.dates)
          if (a.who === p.id && a.status === 'booked' && a.fee) {
            a.fee = 0
            record(s, names[p.id] + '发来改约消息，采风改为免费沿岸散步。')
          }
        action = 'work'
      } else action = 'shift'
    } else if (!route && s.ai && ask) {
      const options = {
        work: work + '，情况相同的下午也沿用',
        today: work + '，仅今天',
        walk: '沿海散步，以后同样情形也沿用',
        stroll: '今天单独出去走走',
      }
      if (s.day <= 22) {
        options.once = '今天做一班外联，17:45 收入 18 枚'
        if (saving) options.shift = '为目前愿望做短班，攒够、售罄或周五结束就停止'
      }
      if (ask.life) {
        const tasks = ask.activityMenu(s, p)
        delete tasks.shift
        Object.assign(options, tasks)
      }
      const reply = await decide(
        s,
        p,
        'plan',
        '17:00 空档仅够一项。' +
          (key === 'sold-out' ? '柜台已经售罄。' : '') +
          '标明沿用的安排可形成习惯，由你决定重复还是只做一次。',
        options,
        saving ? 'once' : 'today',
        ask,
      )
      if (ask.life && !['work', 'today', 'walk', 'stroll', 'shift', 'once'].includes(reply.action)) {
        ask.doActivity(s, p, reply.action)
        continue
      }
      action = { today: 'work', once: 'shift', stroll: 'walk' }[reply.action] ?? reply.action
      if (s.ai && ['work', 'shift', 'walk'].includes(reply.action)) {
        const text = '3/' + s.day + ' 17:00 我选择了' + options[reply.action] + '。'
        p.memory.push(text)
        choices.push({ id: p.id, key, action, text, summary: options[reply.action] })
      }
    } else if (!route) {
      action = saving ? profiles[p.id].defaultPlan : 'work'
    }
    if (action === 'shift') atShift(p, i)
    else if (action === 'walk')
      Object.assign(p, { place: 'lane', site: 'seat', x: 4.29 + i * 0.57, z: 6.22, status: '沿海散步' })
    else {
      p.site = workSpot[p.id]
      Object.assign(p, anchor(p.place, p.site).aim, { status: work })
      if (!p.wish) p.uses++
    }
    if (action === 'work' && p.owned.score) progress(s, p, 'solo')
    if (action === 'work' && p.owned.lamp) progress(s, p, 'albumRead')
    if (route) remember(s, p, '今天照常' + p.status + '。')
  }
  return choices
}
async function settle(s, p, ask) {
  if (p.status === '外联短班') {
    post(s, p, 18, '完成一班外联短班，收入 18 枚。')
    progress(s, p, 'shift')
    p.life.picked.work = s.day
    idle(p)
  }
  const k = p.wish
  if (!k || p.money - fare(s, p) < goods[k][1] || p.defer === s.day) return
  if (k === 'score' && !s.stock) {
    p.routine = null
    return
  }
  const { action } = await decide(
    s,
    p,
    'goal',
    '柜台现在有' + item(k) + '。手头够了，接下来呢？',
    {
      take: '按标价购入，结束为它接的短班，之后可以使用',
      later: '先留着徽记，今天不买',
    },
    'take',
    ask,
  )
  p.routine = null
  if (action === 'later') {
    p.defer = s.day
    return
  }
  if (k === 'score') s.stock = false
  post(s, p, -goods[k][1], '买下' + item(k) + '。')
  p.wish = null
  p.owned[k] = 1
  delete p.site
  Object.assign(p, { place: 'lane', x: 8.18 + friends.indexOf(p.id) * 1.03, z: 3.22, status: '刚买到' + item(k) })
}
export function reserved(s, p) {
  return s.dates.find(
    a => a.who === p.id && a.day === s.day && a.status === 'booked' && s.time >= a.hour && s.time <= a.hour + 30,
  )
}
// Cross every boundary once, even when the player goes straight to bed.
export async function advance(s, to, ask) {
  if (to < s.time || to > 1320) throw Error('这个时段不能再安排了')
  const times = new Set([480, 540, 840, 960, 1020, 1065, 1110, 1155, 1170, 1260, 1320, to])
  for (const a of s.dates) if (a.day === s.day && a.status === 'booked') times.add(a.hour + 31)
  for (const t of [...times].sort((a, b) => a - b)) {
    if (t <= s.time || t > to) continue
    s.time = t
    for (const a of s.dates) {
      if (a.status === 'booked' && a.day === s.day && t > a.hour + 30) {
        a.status = 'missed'
        const p = s.people[a.who]
        remember(s, p, '今天的约见没有碰上。')
        record(s, '错过了和' + names[p.id] + '的约见，没有扣费。')
        idle(p)
      }
    }
    if (t === 960 && s.day === 23) {
      idle(s.people.summer)
      s.people.summer.status = '公开练习'
      s.arrangement = s.seat
    }
    if (t === 1110 && s.ai && ask?.life) {
      s.afternoon = { to, evening: true }
      return
    }
    if (t === 1020) {
      beginSlot(s)
      s.afternoon = { to }
      if (s.ai && ask) return
      await afternoon(s, ask)
      s.afternoon = null
    }
    for (const p of Object.values(s.people)) {
      if (reserved(s, p)) {
        idle(p)
        if (p.id === 'summer') Object.assign(p, { place: 'lane', x: -2.72, z: 9.42 })
        p.status = '赴约中'
        continue
      }
      if (t === 960 && s.day < 23) idle(p)
      if (t === 1065) await settle(s, p, ask)
      if (t === 1155 && p.life.shiftDay === s.day) {
        delete p.life.shiftDay
        post(s, p, 18, '完成晚间外联短班，收入 18 枚。')
        progress(s, p, 'shift')
        idle(p)
      }
      if (t === 1110) {
        idle(p)
        if (p.id === 'abu' && !rain(s.day)) Object.assign(p, { place: 'lane', x: 4.29, z: 6.22, status: '沿海散步' })
        if (p.owned.score) {
          p.status = '翻练限定谱集'
          p.uses++
        }
        if (p.owned.wheel) {
          p.status = '试用静音轮'
          p.uses++
        }
        await observe(s, p, ask)
      }
      if (t === 1170 || t === 1260) {
        idle(p)
        await observe(s, p, ask)
      }
      if (t === 1320) idle(p)
    }
  }
}
export async function invite(s, who, day, ask) {
  const p = s.people[who],
    kind = dates[who]
  const a = { day, who, hour: kind.hour, status: 'booked', fee: kind.fee }
  const options = { yes: '确认这次约见', no: '这次不赴约' }
  if (kind.fee) options.free = '同一时间改为免费沿岸散步'
  const canEarn = s.day < 22 || (s.day === 22 && s.time < 1020)
  const fallback = kind.fee > p.money && !canEarn ? 'free' : 'yes'
  const response = await decide(
    s,
    p,
    'invite',
    '漂泊者用飞讯提议 ' + slotLabel(a) + '，每人各付 ' + a.fee + ' 枚。',
    options,
    fallback,
    ask,
  )
  if (response.action === 'no') a.status = 'declined'
  if (response.action === 'free' || (a.fee > p.money && !canEarn)) a.fee = 0
  if (response.text) a.reply = response.text
  const old = s.dates.find(x => x.who === who && x.status === 'booked')
  if (old && a.status === 'booked') old.status = 'changed'
  s.dates.push(a)
  const msg =
    slotLabel(a) +
    (a.status === 'declined' ? ' · 未约成' : (old ? ' · 已改约' : ' · 已确认') + (a.fee ? ' · 各付 12 枚' : ' · 免费'))
  remember(s, p, msg)
  return names[who] + ' · ' + msg
}
export function shared(s, p, text, fee) {
  if (fee) post(s, p, -fee, '采风车票 12 枚')
  remember(s, p, '和漂泊者一起，' + text)
}
export function publicPerson(p) {
  const { id, place, x, z, status } = p
  return { id, place, x, z, status }
}
