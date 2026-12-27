import { jointNames, askAtSite } from './social.js'
import {
  parentOf,
  item,
  dates,
  stamp,
  clock,
  slotLabel,
  anchor,
  stages,
  names,
  port,
  friends,
  pubTime,
  outside,
  upcoming,
  nextStop,
  locked,
} from './coast.js'
import { catalogue, applyTask, change, catchFish, growNight, ripe, springTown } from './activities.js'
import { progress } from './arrival.js'
import { advance, decide, initialPeople, invite, publicPerson, moveHome, record, shared } from './people.js'

export function begin() {
  return {
    scene: 'train',
    day: 18,
    time: 960,
    place: 'lane',
    pos: { ...port },
    money: 50,
    bag: { key: 1, ticket: 1 },
    fund: 0,
    people: initialPeople(),
    opening: {},
    afternoon: null,
    display: {},
    town: springTown(),
    plots: [null, null, null, null],
    picked: {},
    stock: true,
    feedback: [],
    tested: 0,
    dates: [],
    diary: [],
    messages: { abu: [], chisa: [], summer: [] },
    notes: [],
    posts: [],
    seen: 0,
    seat: '正对后排的谱架',
    practice: false,
    stats: { habits: 0, calls: 0, misses: 0 },
    ai: false,
    morning: '',
    yesterday: '',
    warning: '',
    end: false,
  }
}
export function visible(s) {
  const view = { ...s, people: Object.values(s.people).map(publicPerson) }
  delete view.opening
  delete view.afternoon
  return view
}
function updateBag(s, k, n) {
  change(s.bag, k, n)
}
function place(s, where) {
  s.pos = where === parentOf(s.place) && s.place !== 'lane' ? outside(s.place) : { x: 0, z: 3.44 }
  s.place = where
}
function talkable(s, who) {
  const p = s.people[who]
  return (
    p.place === s.place && Math.hypot(p.x - s.pos.x, p.z - s.pos.z) <= 1.95 && stages[s.place].floor.visible(s.pos, p)
  )
}
function possible(s, point) {
  if (['day', 'phone', 'forum', 'bag'].includes(point)) return true
  if (friends.includes(point)) return talkable(s, point)
  const spot = anchor(s.place, point)
  return spot && Math.hypot(spot.x - s.pos.x, spot.z - s.pos.z) <= spot.reach
}
export const mature = ripe
export const period = s => s.day + '-' + (s.time < 720 ? 'am' : s.time < 1080 ? 'pm' : 'eve')
export const freeSlot = (s, d, h) =>
  !s.dates.some(a => a.day === d && a.status === 'booked' && Math.abs(a.hour - h) < 135)
const threadOpen = s => s.day > 20 || (s.day === 20 && s.time >= 720)
export const ready = (s, id) =>
  s.dates.find(
    a => a.status === 'booked' && a.who === id && a.day === s.day && s.time >= a.hour && s.time <= a.hour + 30,
  )
const drinks = ['soda', 'odd']
const picnic = (s, id) => ready(s, id)?.fee || 0
// A spontaneous invitation needs an uninterrupted block outside scheduled activities.
function freeForPair(s, minutes) {
  if (locked(s)) return false
  const overlaps = (start, end) => s.time < end && s.time + minutes > start
  return !overlaps(s.day === 23 ? 960 : 1020, 1065) && !overlaps(1110, 1170)
}
export function offers(s, point) {
  if (s.scene !== 'play' || s.end) return []
  const list = []
  const { day, time, bag } = s
  const e = upcoming(s)
  const add = (id, label, min = 0, price = 0, reason = '', detail = '') => {
    if (min && id !== 'sleep' && id !== 'school' && time + min > (locked(s) ? 480 : 1320))
      reason ||= locked(s) ? '快上课了' : '已经太晚'
    if (price > s.money) reason ||= '徽记不足'
    if (
      e &&
      min &&
      e.at > time &&
      time + min > e.at &&
      !id.startsWith('meet') &&
      !['sleep', 'school', 'door', 'exit'].includes(id)
    )
      reason ||= '会越过' + clock(e.at) + '的活动'
    list.push({ id, label, min, price, reason, detail })
  }
  if (point === 'day') {
    if (locked(s)) add('school', '去上学 · 放学后坐巴士回镇上')
    const next = nextStop(s)
    if (next > time) add('later', '等到 ' + clock(next), next - time)
    if (!locked(s) && time < 1260) add('evening', '等到晚上 21:00', 1260 - time)
    add('sleep', day === 24 ? '结束这一周' : '回家休息到明早')
  }
  if (point.startsWith('door:')) add('door', '进门', 5)
  if (point === 'exit') add('exit', parentOf(s.place) === 'plaza' ? '回到广场' : '回到小径', time >= 1315 ? 0 : 5)
  if (point === 'jetty') add('fish', '借竿钓鱼', 30)
  for (const row of Object.values(catalogue(s))) {
    if (row.point !== point && !(point === 'shop' && row.point === 'counter')) continue
    add(row.key, row.label, row.min, row.price, row.reason, row.detail)
    if (s.ai && row.pair && !row.reason && freeForPair(s, row.min)) {
      for (const other of Object.values(s.people)) {
        if (other.place === s.place && !ready(s, other.id))
          add('pair:' + other.id + ':' + row.key, '邀' + names[other.id] + ' · ' + jointNames[row.key], row.min)
      }
    }
  }
  if (point === 'cake') {
    for (const k of drinks) if (bag[k]) add('taste:' + k, '试喝' + item(k), 5)
    if (s.taste) add('feedback', '交一张署名反馈单', 5)
  }
  if (point === 'album') {
    if (bag.cookie) add('table', '把代买的饼干放在桌上')
    add('sleep', day === 24 ? '结束这一周' : '休息到明早')
  }
  if (point === 'piano') {
    if (pubTime(s) && !s.practice) {
      add('listen', '旁听公开练习', 30)
      if (bag.soda) add('share', '带上苏打参加公开练习', 30)
    }
  }
  if (point === 'case') {
    add('note', '写一张署名便签', 5)
    if (bag.map) add('attach', '留便签并附视线图', 5)
  }
  if (point === 'forum' && threadOpen(s)) {
    add('read', '查看招新帖')
    if (s.sent !== period(s)) {
      add('post', '回复原帖')
      if (bag.map) add('sketch', '公开回复并附视线图')
    }
  }
  if (point === 'phone' || friends.includes(point)) {
    for (const who of friends) {
      if (point !== 'phone' && point !== who) continue
      const old = s.dates.find(a => a.who === who && a.status === 'booked')
      if (old) add('cancel:' + who, '取消 · ' + slotLabel(old))
      if (day >= 21)
        for (const d of [23, 24]) {
          const { hour, fee, name } = dates[who]
          if (day > d || (day === d && time >= hour - 15) || old?.day === d) continue
          const reason = !freeSlot(s, d, hour) ? '已经有约' : d === 23 && hour === 840 ? '与公开练习撞期' : ''
          add(
            'invite:' + who + ':' + d,
            (old ? '改约' : '约') + names[who] + ' · ' + name,
            0,
            0,
            reason,
            stamp(d) + ' ' + clock(hour) + (fee ? ' · 各付 12 或免费' : ' · 免费'),
          )
        }
    }
  }
  if (friends.includes(point)) {
    if (s.ai) add('say', '发送')
    if (point === 'abu' && bag.cookie) add('cookie', '亲手交给阿布')
    for (const k of drinks) if (bag[k]) add('give:' + k, '递一杯' + item(k))
    const a = ready(s, point)
    if (a) {
      const fee = picnic(s, point)
      dates[point].choices.forEach((line, i) => add('meet:' + i, line, 120, fee))
      if (fee) add('meet:2', '改在近岸免费散步', 120)
    }
  }
  if (point === 'bag') add('ai', s.ai ? '暂停本机模型' : '启用本机 Gemini')
  return list
}

function message(s, id, mine, theirs) {
  const p = s.people[id]
  const h = s.messages[id]
  if (mine) {
    h.push({ author: '我', text: mine })
    p.memory.push('漂泊者当面说：' + mine)
  }
  if (theirs) {
    h.push({ author: names[id], text: theirs })
    p.memory.push('我回答：' + theirs)
  }
  s.messages[id] = h.slice(-10)
}
function written(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 180) throw Error('请写下 1 至 180 个字')
  return raw.trim()
}
function openThread(s) {
  if (s.posts.length || !threadOpen(s)) return
  s.posts.push(
    {
      day: 20,
      time: 720,
      author: '管弦乐社 · 招新',
      text: '3/23 周六 16:00 开放练习，欢迎带朋友来。后排还有空位，听完也可以在琴盒边留张纸条。',
    },
    { day: 20, time: 735, author: '匿名同学', text: '坐在最后一排，能从谱架上面看见指挥的手吗？' },
  )
}
async function sleep(s, ask) {
  await advance(s, 1320, ask)
  if (s.afternoon) {
    s.afternoon.night = true
    return
  }
  finishNight(s)
}
export async function finishAfternoon(s, ask) {
  const { to, night } = s.afternoon
  s.afternoon = null
  await advance(s, to, ask)
  if (night) {
    if (s.afternoon) s.afternoon.night = true
    else finishNight(s)
  }
  openThread(s)
}
function finishNight(s) {
  place(s, 'home')
  if (s.day === 24) {
    s.end = true
    record(s, '这周的最后一页。')
    return
  }
  s.day++
  s.time = 390
  growNight(s.plots, s.day)
  for (const p of Object.values(s.people)) growNight(p.life.plots, s.day)
  moveHome(s)
}
export async function step(prev, command, ask) {
  const s = structuredClone(prev)
  const { point, id, x, z, text } = command
  s.warning = ''
  if (s.scene !== 'play') {
    if (point !== 'intro') throw Error('先回到当前故事')
    progress(s, id)
    if (s.scene === 'play') {
      await advance(s, 975, ask)
      record(s, '从校门坐车回到海风小径。')
    }
    return { s, notice: '' }
  }
  const floor = stages[s.place].floor
  if (!Number.isFinite(x) || !Number.isFinite(z) || !floor.open({ x, z })) throw Error('脚下的位置无法到达')
  s.pos = { x, z }
  if (typeof point !== 'string' || !possible(s, point)) throw Error('请先走到旁边')
  const offer = offers(s, point).find(o => o.id === id)
  if (!offer || offer.reason) throw Error(offer?.reason || '现在办不到这件事')
  const [op, k, n] = id.split(':')
  const p = s.people[point]
  let cost = offer.price,
    min = offer.min,
    notice = offer.label
  switch (op) {
    case 'ai':
      s.ai = !s.ai
      return { s, notice: s.ai ? '本机模型已启用 · 遇到新情况才会请求' : '本机模型已暂停' }
    case 'door':
      place(s, point.slice(5))
      break
    case 'exit':
      place(s, parentOf(s.place))
      break
    case 'sleep':
      await sleep(s, ask)
      openThread(s)
      return { s, notice: s.end ? '周日夜 · 已保存' : stamp(s.day) + ' 早安' }
    case 'school':
      await advance(s, 975, ask)
      s.place = 'lane'
      s.pos = { ...port }
      openThread(s)
      return { s, notice: s.day === 20 ? '午休有新的招新帖，打开校园论坛看看。' : '放学了，巴士到站。' }
    case 'later':
    case 'evening':
      notice = '时间到了 ' + clock(s.time + min)
      break
    case 'fish':
      notice = catchFish(s.bag, command.pool, command.pull)
      break
    case 'taste':
      updateBag(s, k, -1)
      s.taste = k
      notice = k === 'soda' ? '香柠草的清气先到了，接着是细细的气泡。' : '酸过以后，是一口意外的豆香。'
      break
    case 'feedback':
      s.feedback.push('漂泊者 · ' + item(s.taste) + ' · ' + written(text))
      s.taste = null
      break
    case 'cookie':
      updateBag(s, 'cookie', -1)
      p.memory.push('当面收到漂泊者代买的咖啡饼干。')
      notice = '代买的咖啡饼干已交给阿布'
      break
    case 'table':
      updateBag(s, 'cookie', -1)
      s.display.cookie = '餐桌'
      break
    case 'listen':
    case 'share':
      if (s.people.summer.place !== 'hall') throw Error('练习还没有开始')
      if (op === 'share') updateBag(s, 'soda', -1)
      s.practice = true
      notice = '和夏空同在公开练习现场 · ' + s.seat + (op === 'share' ? '，留了一杯苏打' : '')
      shared(s, s.people.summer, notice, 0)
      break
    case 'note':
    case 'attach':
      s.notes.push({ day: s.day, text: written(text), map: op === 'attach', seen: false })
      notice = op === 'attach' ? '琴盒旁留了署名便签和视线图。' : '琴盒旁留了一张便签。'
      break
    case 'read':
      s.seen = s.posts.length
      return { s, notice: '' }
    case 'post':
    case 'sketch':
      s.posts.push({ day: s.day, time: s.time, text: written(text), author: '漂泊者', map: op === 'sketch' })
      s.seen = s.posts.length
      s.sent = period(s)
      break
    case 'invite':
      notice = await invite(s, k, Number(n), ask)
      break
    case 'cancel': {
      const a = s.dates.find(v => v.who === k && v.status === 'booked')
      a.status = 'cancelled'
      notice = '取消了和' + names[k] + '的约见 · ' + slotLabel(a)
      s.people[k].memory.push(notice)
      break
    }
    case 'meet': {
      const a = ready(s, point)
      if (p.place !== dates[point].place || p.status !== '赴约中') throw Error('还没有碰面')
      a.status = 'done'
      a.fee = cost
      const gift = point === 'summer' && !cost ? 'sound' : dates[point].souvenir
      notice = '和' + names[point] + '一起' + offer.label + ' · 得到' + item(gift)
      updateBag(s, gift, 1)
      shared(s, p, offer.label, cost)
      p.status = '刚结束' + dates[point].name
      break
    }
    case 'pair': {
      const person = s.people[k],
        row = catalogue(s, null)[n]
      const result = await askAtSite(s, person, row, ask)
      if (!result?.accepted) min = 0
      notice = result?.accepted ? '和' + names[k] + '一起 · ' + jointNames[n] : names[k] + '这次没有参加'
      if (result?.text) notice += ' · ' + result.text
      break
    }
    case 'give': {
      const a = await decide(
        s,
        p,
        'gift',
        '漂泊者当面递来一杯' + item(k) + '，是否收下？',
        { yes: '收下这杯饮料', no: '这次不收' },
        'yes',
        ask,
      )
      if (a.action === 'yes') {
        updateBag(s, k, -1)
        p.owned[k] = (p.owned[k] || 0) + 1
        notice = names[point] + '收下了' + item(k)
        p.memory.push('漂泊者当面送我一杯' + item(k) + '。')
      } else notice = '饮料留在了包里'
      message(s, point, '递出' + item(k), a.text || notice)
      break
    }
    case 'say': {
      const words = written(text)
      const a = await decide(s, p, 'talk', words, { talk: '当面交谈' }, 'talk', ask)
      if (a.text) message(s, point, words, a.text)
      return { s, notice: '' }
    }
    default:
      notice = applyTask(s, null, id)
  }
  s.money -= cost
  if (s.money < 0) throw Error('余额不足')
  if (!['door', 'exit', 'later', 'evening'].includes(op)) record(s, notice, cost ? -cost : 0)
  await advance(s, s.time + min, ask)
  openThread(s)
  if (cost) notice += ' · ' + (cost < 0 ? '+' : '−') + Math.abs(cost) + ' 枚'
  if (['door', 'exit'].includes(op)) notice = ''
  return { s, notice }
}
