import { places, names, friends, clock, anchor, stages, item } from './coast.js'
import { catalogue, applyTask } from './activities.js'
import { remember, post, decide, reserved, progress } from './people.js'

// A private goal has a free-form title and a verifiable success condition.
// No model response can assert that somebody accepted or an item exists.
export const jointNames = {
  albumRead: '在家一起翻相册、聊旧照片',
  waves: '在长椅听海，说说近况',
  tea: '喝麦茶聊天',
  solo: '合排，互听一段练习',
  float: '分工试机，一人抬滤网、一人看豆腐',
  layout: '从两头试走雨棚路线',
  study: '对照各自的解题方法',
  history: '一起查旧照片出处',
  spot: '对照门柱互相拍照',
  visit: '一起逛招新展台',
  browse: '逛寄售架、挑手信',
  picnic: '在家分吃一份便当',
  compose: '一起听采样、整理练习手记',
  'fish:near': '结伴在近岸钓鱼',
  'fish:deep': '相约栈桥钓鱼',
}
function history(s, p, kind, detail) {
  p.life.log.push({ day: s.day, time: s.time, kind, ...detail })
}
function tie(p, other) {
  return (p.life.ties[other.id] ??= { name: names[other.id], sent: 0, received: 0, shared: 0, days: [], last: '' })
}
function updateGoal(s, p, a, targets) {
  if (a.target === 'keep' || !a.target) return
  const life = p.life
  if (a.target !== 'drop' && (!Object.hasOwn(targets, a.target) || !a.wish?.trim())) return
  if (life.goal) {
    history(s, p, 'retire', { ...life.goal })
    remember(s, p, '我放下了之前的愿望「' + life.goal.title + '」。')
    life.goal = null
  }
  life.plan = null
  if (a.target === 'drop') return
  const partner = friends.includes(a.partner) && a.partner !== p.id && targets[a.target].pair ? a.partner : null
  life.goal = {
    title: a.wish.trim().slice(0, 70),
    key: a.target,
    partner,
    count: [1, 2, 3, 4, 5].includes(a.count) ? a.count : 1,
    progress: 0,
    since: s.day,
  }
  history(s, p, 'wish', { ...life.goal })
  remember(s, p, '我给自己定了新愿望「' + life.goal.title + '」。')
}
function reach(s, p, row) {
  const spot = anchor(row.place, row.point)
  const floor = stages[row.place].floor
  const approach = { ...spot.aim }
  // Offset co-located actors on walkable floor, within reach of the same prop.
  const target =
    [0, -0.76, 0.76, -0.48, 0.48]
      .map(dx => ({ x: approach.x + dx, z: approach.z }))
      .find(
        pos =>
          floor.open(pos) &&
          Math.hypot(pos.x - spot.x, pos.z - spot.z) <= spot.reach &&
          !Object.values(s.people).some(
            other =>
              other.id !== p.id && other.place === row.place && Math.hypot(other.x - pos.x, other.z - pos.z) < 0.59,
          ),
      ) ?? approach
  if (!floor.open(target) || Math.hypot(target.x - spot.x, target.z - spot.z) > spot.reach)
    throw Error('到不了活动位置')
  delete p.site
  Object.assign(p, target, { place: row.place, status: row.label })
}
function experience(s, p, row, detail, other, automatic) {
  const place = places[row.place]
  const line = '在' + place + '，' + (other ? '和' + names[other.id] + '一起' : '') + detail
  history(s, p, 'action', { key: row.key, place: row.place, other: other?.id ?? null, automatic, detail })
  remember(s, p, line)
  if (other) {
    const bond = tie(p, other)
    bond.shared++
    if (!bond.days.includes(s.day)) bond.days.push(s.day)
    bond.last = '3/' + s.day + ' ' + line
  }
  if (row.key !== 'shift') progress(s, p, row.key, other)
}
export async function askAtSite(s, p, row, ask) {
  const answer = await decide(
    s,
    p,
    'pair',
    '漂泊者就在旁边，想邀请你现在一起' + jointNames[row.key] + '，占用 ' + row.min + ' 分钟。',
    { join: '一起参加', decline: '这次不参加' },
    'decline',
    ask,
  )
  if (!s.ai) return null
  if (answer.action === 'decline') {
    remember(s, p, '我谢绝了漂泊者关于' + jointNames[row.key] + '的邀请。')
    return { accepted: false, text: answer.text }
  }
  if (p.place !== row.place || s.place !== row.place || reserved(s, p)) throw Error('这次没能碰面')
  applyTask(s, null, row.key)
  if (['study', 'history', 'spot', 'layout', 'solo'].includes(row.key)) applyTask(s, p, row.key)
  reach(s, p, row)
  p.status = '和漂泊者一起 · ' + jointNames[row.key]
  remember(s, p, p.status)
  return { accepted: true, text: answer.text }
}
// Returns no text or metadata from a bystander's private history.
function localTraces(s, p) {
  const t = s.town
  switch (p.place) {
    case 'home':
      return [...Object.keys(s.display).map(item), ...t.visits.map(x => names[x.id] + '摆出的' + item(x.k))]
    case 'cafe':
      return [...s.feedback, ...t.reading.map(x => x.author + '：' + x.text)]
    case 'plaza':
      return t.exhibits.map(x => names[x.id] + '展出的' + item(x.k))
    case 'classroom':
      return t.canopy?.day === s.day ? [names[t.canopy.id] + '今天登记了雨棚展台'] : []
    case 'store':
      return t.shelf.filter(x => x.n).map(x => names[x.id] + '寄售的' + item(x.k))
    case 'hall':
      return s.notes.map(x => x.text)
    default:
      return []
  }
}
export function doActivity(s, p, key, other = null, automatic = false, words = '') {
  const row = catalogue(s, p)[key]
  if (!row || row.reason || reserved(s, p) || (other && (!row.pair || other === p || reserved(s, other))))
    throw Error('此时无法安排这项活动')
  reach(s, p, row)
  if (other) reach(s, other, row)
  const result = applyTask(s, p, key, words)
  const detail = other ? jointNames[key] : result
  if (key === 'shift') p.life.shiftDay = s.day
  else if (row.price)
    post(s, p, -row.price, row.label + (row.price < 0 ? ' 收入 ' : ' 支出 ') + Math.abs(row.price) + ' 枚')
  if ((key === 'solo' && p.owned.score) || (key === 'albumRead' && p.owned.lamp)) p.uses++
  if (other) {
    // The inviter supplies a shared meal or recording. Separate rods and
    // notebooks give each participant their own outcome.
    if (['study', 'history', 'spot', 'layout', 'solo', 'fish:near', 'fish:deep'].includes(key)) {
      const own = catalogue(s, other)[key]
      applyTask(s, other, key)
      other.status = '和' + names[p.id] + '一起 · ' + detail
      experience(s, other, own, detail, p, false)
    } else {
      other.status = '和' + names[p.id] + '一起 · ' + detail
      experience(s, other, row, detail, p, false)
    }
    p.status = '和' + names[other.id] + '一起 · ' + detail
  }
  experience(s, p, row, detail, other, automatic)
  for (const a of other ? [p, other] : [p]) {
    const seen = localTraces(s, a).slice(-3)
    if (seen.length) remember(s, a, '现场见到：' + seen.join('；'))
  }
  return row
}
export function eveningCondition(s, p) {
  if (!s.afternoon?.evening || reserved(s, p)) return 'closed'
  const plan = p.life.plan
  if (!plan || s.day > plan.until) return 'open'
  const row = catalogue(s, p)[plan.key]
  return row && !row.reason ? plan.trigger : 'blocked'
}
export function activityMenu(s, p) {
  const rows = Object.values(catalogue(s, p)).filter(r => !r.reason)
  return Object.fromEntries(
    rows.map(r => [
      r.key,
      places[r.place] +
        ' · ' +
        r.label +
        (r.prompt || '') +
        (r.price ? '（' + (r.price < 0 ? '+' : '−') + Math.abs(r.price) + '枚）' : ''),
    ]),
  )
}
async function contact(s, p, other, row, invitation, ask) {
  const line = invitation.text.trim().slice(0, 160)
  const proposal =
    names[p.id] +
    '通过飞讯约你现在去' +
    places[row.place] +
    '，' +
    jointNames[row.key] +
    '。' +
    (line ? '对方留言「' + line + '」。' : '') +
    '只占今晚空档，不扣你的徽记。'
  const reply = await decide(
    s,
    other,
    'social',
    proposal,
    { join: '同意并亲自到场', decline: '婉拒，保留自己的时间' },
    'decline',
    ask,
  )
  if (!s.ai) return null
  const accepted = reply.action === 'join'
  const answer = reply.text.trim().slice(0, 160)
  tie(p, other).sent++
  tie(other, p).received++
  for (const who of [p, other]) {
    const out = who === p
    const peer = out ? other : p
    const impression = (out ? invitation : reply).impression
    if (typeof impression === 'string' && impression.trim()) {
      tie(who, peer).impression = impression.trim().slice(0, 120)
      remember(s, who, '关于' + names[peer.id] + '，我的个人印象：' + tie(who, peer).impression)
    }
    const title = out ? '我邀请' + names[peer.id] : names[peer.id] + '邀请我'
    const text =
      title +
      '去' +
      places[row.place] +
      '，' +
      jointNames[row.key] +
      '。' +
      names[p.id] +
      '说「' +
      line +
      '」。' +
      names[other.id] +
      (accepted ? '同意' : '拒绝') +
      '，回复「' +
      answer +
      '」。'
    remember(s, who, text)
    history(s, who, out ? 'invite' : 'reply', { other: peer.id, key: row.key, accepted, message: out ? line : answer })
  }
  return accepted ? other : null
}
export async function freeEvening(s, ask, arrivals) {
  const choices = []
  const free = new Set(friends.filter(id => !reserved(s, s.people[id])))
  for (const [id, key] of arrivals) {
    if (!free.delete(id) || eveningCondition(s, s.people[id]) !== s.people[id].life.plan?.trigger)
      throw Error('晚间习惯与个人条件不符')
    doActivity(s, s.people[id], key, null, true)
  }
  const order = friends.map((_, i) => friends[(s.day - 18 + i) % friends.length])
  for (const id of order) {
    if (!s.ai) break
    if (!free.delete(id)) continue
    const p = s.people[id],
      life = p.life
    life.plan = null
    const menu = activityMenu(s, p)
    const targets = catalogue(s, p)
    const contacts = [...free]
    const otherIds = friends.filter(k => k !== id)
    const joint = {}
    for (const peer of contacts) {
      for (const row of Object.values(targets)) {
        if (!row.pair || row.reason) continue
        const choice = 'with:' + peer + ':' + row.key
        menu[choice] = '发飞讯约' + names[peer] + ' · ' + jointNames[row.key]
        joint[choice] = { peer, row }
      }
    }
    // Planning can refer to an unavailable future action, execution cannot.
    for (const [key, label] of Object.entries({
      'show:retake': '在展台公开今昔照片（先查校史，再复拍）',
      book: '登记雨棚（先画动线图）',
      compose: '整理手记（先去长椅采样）',
      file: '提交记录（先试机）',
      'show:sketch': '展出动线图（先试走）',
      'place:nightlight': '把做好的海玻璃灯摆在家里',
      picnic: '在家吃双人便当（先备料做饭）',
    })) {
      targets[key] ??= { key, label, reason: '尚待准备', pair: !!jointNames[key] }
    }
    const goals = Object.values(targets).filter(
      a => !a.oneOff && !a.key.startsWith('batch:') && !a.key.startsWith('shelf:'),
    )
    const context = {
      晚间空档: '18:30–19:30，任选一件事，可乘车往返学院。',
      联系人: otherIds.map(k => [k, names[k]]),
      今晚可联系的人: contacts.map(
        k => names[k] + ' · ' + { abu: '学院校长', chisa: '外联干事，家庭餐厅帮手', summer: '管弦乐社社长' }[k],
      ),
      个人愿望: life.goal,
      同行经历: life.ties,
      手头物品: Object.fromEntries(Object.entries(p.owned).map(([k, v]) => [item(k), v])),
      花圃: life.plots.filter(Boolean).map(q => item(q.k) + (q.wet ? '已浇水' : '待照料') + '，生长' + q.age + '夜'),
      可筹备目标: goals.filter(r => r.reason).map(r => [r.key, r.label, r.reason]),
      论坛: s.posts.slice(-3).map(r => r.author + '：' + r.text),
    }
    const a = await decide(
      s,
      p,
      'life',
      '今晚你最想做什么？with: 开头的选项会给指定的人发一条飞讯，选了就用 text 写邀请，对方有权拒绝，届时你可以独自进行原活动。leaveNote 或 replyPost 可以用 text 写下愿意公开给现场或论坛读者的内容。其他选项是独自行动。想让熟悉的安排成为习惯可以用 repeat 选天数。接下来几天，自己有什么想实现的事或想多了解的人？可先筹备后完成，可持续几次，可保留、改写或放下。只想做今晚的事就让 target 为 keep，愿望不能凭空授予物品和成果。',
      menu,
      'waves',
      ask,
      { extraContext: context, lifeSchema: { others: otherIds, targets: goals.map(a => a.key) } },
    )
    if (!s.ai) break
    updateGoal(s, p, a, targets)
    const pair = joint[a.action]
    const row = pair?.row ?? targets[a.action]
    let partner = null
    if (pair && free.has(pair.peer)) {
      partner = await contact(s, p, s.people[pair.peer], row, a, ask)
      if (partner) free.delete(partner.id)
    }
    if (!s.ai) break
    const goal = life.goal
    doActivity(s, p, row.key, partner, false, a.text)
    if (!pair && !row.oneOff && a.repeat > 1 && goal === life.goal && s.day < 24) {
      const until = Math.min(s.day + Math.min(7, a.repeat) - 1, 24)
      if (Number.isInteger(until)) {
        const trigger = 'free-' + s.day + '-' + row.key
        const text =
          '3/' + s.day + ' ' + clock(s.time) + ' 我选了' + menu[row.key] + '，在条件允许时沿用到 3/' + until + '。'
        life.plan = { trigger, key: row.key, place: row.place, until }
        p.memory.push(text)
        choices.push({ id, key: trigger, action: row.key, place: row.place, text, summary: row.label + '至3/' + until })
      }
    }
  }
  return choices
}
