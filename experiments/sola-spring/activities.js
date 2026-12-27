import { goods, item, names, seeds, rain } from './coast.js'

const recipes = {
  soda: ['drink', 'cafe', 20, 4, { herb: 1 }, 2],
  odd: ['drink', 'cafe', 20, 4, { lemon: 1 }, 1],
  lunch: ['drink', 'cafe', 30, 4, { veg: 1, fish: 1 }, 1],
  pie: ['drink', 'cafe', 25, 4, { veg: 1 }, 1],
  bookmark: ['craft', 'store', 25, 0, { flower: 1, shell: 1 }, 1],
  nightlight: ['craft', 'store', 25, 14, { glass: 1 }, 1],
}
export function freshLife() {
  return { goal: null, plan: null, log: [], ties: {}, plots: [null, null, null, null], picked: {}, display: {} }
}
export const springTown = () => ({ shelf: [], canopy: null, board: [], visits: [], exhibits: [], reading: [] })
export function change(bag, key, n) {
  const next = (bag[key] || 0) + n
  if (next < 0) throw Error('缺少' + item(key))
  if (next) bag[key] = next
  else delete bag[key]
}
export const ripe = q => q && q.age >= seeds[q.k][2]
export function growNight(plots, day) {
  for (const q of plots)
    if (q) {
      if (q.wet && !ripe(q)) q.age++
      q.wet = rain(day)
    }
}
const privateWallet = (s, p) =>
  p ? p.money - s.dates.filter(a => a.who === p.id && a.status === 'booked').reduce((v, a) => v + a.fee, 0) : s.money
// Prices, ingredients and availability are calculated here for both clients.
// A menu is a quote. Stock and funds are checked again at the actual action.
export function catalogue(s, p) {
  const town = s.town,
    person = p ? p.life : s,
    bag = p ? p.owned : s.bag,
    id = p?.id || 'player',
    name = names[id],
    now = s.day,
    book = {}
  const { plots, picked, display } = person
  const publicLine = (arr, text) => arr.push({ day: now, time: s.time, author: name, text })
  function add(key, place, point, label, min, price, effect, options = {}) {
    const reason = options.reason || (price > 0 && price > privateWallet(s, p) ? '徽记不足' : '')
    book[key] = { key, place, point, label, min, price, effect, ...options, reason }
  }
  function take(k) {
    change(bag, k, 1)
  }
  const mature = plots.filter(ripe)
  if (mature.length)
    add('harvest', 'lane', 'field', '采收所有成熟作物', 5, 0, () => {
      for (const [i, q] of plots.entries())
        if (ripe(q)) {
          take(q.k)
          plots[i] = null
        }
      return '收获了 ' + mature.map(q => item(q.k)).join('、')
    })
  if (plots.some(q => q && !ripe(q) && !q.wet))
    add('water', 'lane', 'field', '浇遍花圃', 5, 0, () => {
      for (const q of plots) if (q) q.wet = true
    })
  if (plots.length === 4) add('expand', 'lane', 'field', '扩建到六格', 20, 24, () => plots.push(null, null))
  for (const k of Object.keys(seeds)) {
    const n = Math.min(bag[k + 'Seed'] || 0, plots.filter(q => !q).length)
    for (const count of n > 1 ? [1, n] : n ? [1] : [])
      add(
        (count === 1 ? 'grow:' : 'full:') + k,
        'lane',
        'field',
        '种下 ' + count + ' 格' + item(k) + '并浇水',
        10,
        0,
        () => {
          for (let i = 0; i < count; i++) plots[plots.indexOf(null)] = { k, age: 0, wet: true }
          change(bag, k + 'Seed', -count)
        },
      )
  }
  add(
    'lemon',
    'lane',
    'lemons',
    '摘一枚鲜香柠',
    15,
    0,
    () => {
      s.picked.lemon = now
      take('lemon')
    },
    { reason: s.picked.lemon === now ? '今天已经摘过了' : '' },
  )
  if (s.time >= 960 && s.time < 1110)
    for (const k of ['shell', 'glass'])
      add(
        'shore:' + k,
        'lane',
        'jetty',
        '低潮拾取' + item(k),
        20,
        0,
        () => {
          s.picked[k] = now
          take(k)
        },
        { reason: s.picked[k] === now ? '等下一潮' : '' },
      )
  for (const k of ['photo', 'sound'])
    if (!bag[k]) add('keep:' + k, 'lane', 'seat', k === 'photo' ? '拍张海边照片' : '采一段海浪声', 15, 0, () => take(k))
  add('waves', 'lane', 'seat', '去长椅坐坐，听海浪', 15, 0, () => {}, { pair: true })
  if (p)
    for (const pool of ['near', 'deep'])
      add(
        'fish:' + pool,
        'lane',
        'jetty',
        pool === 'near' ? '钓竹荚鱼' : '钓鲈鱼',
        30,
        0,
        () => catchFish(bag, pool, 'hit'),
        { pair: true },
      )
  add(
    'shift',
    'lane',
    'shift',
    '做一次外联短班',
    45,
    -18,
    () => {
      picked.work = now
    },
    { reason: picked.work === now ? '今天已结清' : s.time < 960 || s.time > 1140 ? '16:00 – 19:00 接班' : '' },
  )
  add('albumRead', 'home', 'album', bag.lamp ? '在暖灯下读书' : '在餐桌边翻相册', 30, 0, () => {}, { pair: true })
  if (bag.lunch)
    add('picnic', 'home', 'album', '享用双人便当', 30, 0, () => change(bag, 'lunch', -1), { pair: true, meal: true })
  for (const k of [
    'ticket',
    'frame',
    'stub',
    'page',
    'recipe',
    'photo',
    'retake',
    'nightlight',
    'bookmark',
    'flower',
    'study',
  ]) {
    if (bag[k] && !display[k])
      add('place:' + k, 'home', 'radio', '摆出' + item(k), 5, 0, () => {
        change(bag, k, -1)
        display[k] = '窗边'
        if (p) town.visits.push({ id, k })
      })
    if (display[k])
      add('take:' + k, 'home', 'radio', '收起' + item(k), 0, 0, () => {
        take(k)
        delete display[k]
        if (p) town.visits = town.visits.filter(x => x.id !== id || x.k !== k)
      })
  }
  if (Object.keys(display).length)
    add('rotate', 'home', 'radio', '给陈列架换方向', 5, 0, () => {
      for (const k of Object.keys(display)) if (k !== 'cookie') display[k] = display[k] === '窗边' ? '面向餐桌' : '窗边'
    })
  for (const [k, n] of Object.entries(bag)) {
    const [, , unit, point] = goods[k]
    if (!point) continue
    for (const qty of n > 1 ? [1, n] : [1])
      add(
        (qty === 1 ? 'sell:' : 'batch:') + k,
        point === 'shop' ? 'store' : 'cafe',
        point === 'shop' ? 'counter' : point,
        (qty === 1 ? '卖一份' : '全卖 · ') + item(k) + (qty === 1 ? '' : ' × ' + qty),
        5,
        -unit * qty,
        () => {
          change(bag, k, -qty)
          if (['bookmark', 'nightlight', 'pie'].includes(k))
            town.shelf.push({ k, id, n: qty, price: unit + 5, day: now })
        },
      )
  }
  for (const [k, [point, place, min, cost, recipe, count]] of Object.entries(recipes)) {
    const need = Object.entries(recipe).map(([key, n]) => [key === 'fish' ? (bag.jack ? 'jack' : 'bass') : key, n])
    const missing = need.filter(([key, n]) => !(bag[key] >= n))
    add(
      'mix:' + k,
      place,
      point,
      '制作' + item(k) + ' × ' + count,
      min,
      cost,
      () => {
        for (const [key, n] of need) change(bag, key, -n)
        change(bag, k, count)
        return '做好了' + item(k) + ' × ' + count
      },
      {
        reason: missing.length ? '缺' + missing.map(([key]) => (key === 'bass' ? '海鱼' : item(key))).join('、') : '',
        detail: need.map(([key]) => (key === 'bass' ? '海鱼' : item(key))).join(' + '),
      },
    )
  }
  for (const k of [
    ...Object.keys(seeds).map(k => k + 'Seed'),
    'frame',
    'score',
    'herb',
    'lemon',
    'veg',
    'flower',
    'bass',
    'shell',
    'glass',
  ]) {
    if (p && k === 'score' && p.wish === 'score') continue
    if (k === 'frame' && (bag.frame || display.frame)) continue
    for (const qty of k.endsWith('Seed') ? [1, 4] : [1])
      add(
        (qty === 1 ? 'buy:' : 'four:') + k,
        'store',
        'counter',
        '买' + item(k) + (qty === 1 ? '' : ' × 4'),
        5,
        goods[k][1] * qty,
        () => {
          if (k === 'score') s.stock = false
          change(bag, k, qty)
        },
        {
          reason: k === 'score' && !s.stock ? '已售罄' : '',
          detail: k.endsWith('Seed') ? seeds[k.slice(0, -4)][2] + ' 夜成熟' : '',
        },
      )
  }
  for (const [i, row] of town.shelf.entries())
    if (row.id !== id && row.n)
      add('shelf:' + i, 'store', 'shelf', '买' + names[row.id] + '做的' + item(row.k), 5, row.price, () => {
        row.n--
        take(row.k)
      })
  if (p && s.afternoon?.evening) {
    add(
      'leaveNote',
      'hall',
      'case',
      '到琴盒旁看便签',
      5,
      0,
      words => {
        if (!words) return '翻看了琴盒旁的便签'
        s.notes.push({ day: now, text: name + ' · ' + words, map: false, seen: id === 'summer' })
        return '我在琴盒旁留言：' + words
      },
      { oneOff: true, prompt: '，可用 text 署名留一张' },
    )
    if (s.posts.length)
      add(
        'replyPost',
        'plaza',
        'booth',
        '到展台读招新帖',
        5,
        0,
        words => {
          if (!words) return '看了论坛招新帖'
          publicLine(s.posts, words)
          return '我公开发帖：' + words
        },
        { oneOff: true, prompt: '，可用 text 公开回复' },
      )
  }
  add('browse', 'store', 'shelf', '看看今天的手作和寄售', 15, 0, () => {}, { pair: true })
  add(
    'float',
    'cafe',
    'cake',
    '试机 · 抬高滤网，复查托盘',
    20,
    0,
    () => {
      bag.slip = 1
      publicLine(town.reading, '实测浮沫分离器，抬高滤网后豆腐留在锅中。')
    },
    { pair: true },
  )
  if (bag.slip)
    add('file', 'cafe', 'cake', '提交本次试机记录', 5, 0, () => {
      change(bag, 'slip', -1)
      s.feedback.push(name + ' · 试机单 · 抬高滤网后豆腐留在锅中。')
    })
  add('tea', 'cafe', 'cake', '餐厅坐坐，喝杯麦茶', 20, 0, () => {}, { pair: true })
  add('solo', 'hall', 'piano', bag.score ? '用限定谱集练习' : '用公用谱页练习', 30, 0, () => {}, { pair: true })
  add('turn', 'hall', 'piano', '转动公用谱架', 5, 0, () => {
    s.seat = s.seat === '侧过的谱架' ? '正对后排的谱架' : '侧过的谱架'
    return s.seat
  })
  add('view', 'hall', 'piano', '试坐后排，画下视线', 10, 0, () => {
    bag.map = 1
    return s.seat === '侧过的谱架' ? '能看见指挥的手了。已画下视线。' : '谱架挡住了左手。已画下视线。'
  })
  if (bag.sound)
    add(
      'compose',
      'hall',
      'piano',
      '听海浪采样，整理练习手记',
      30,
      0,
      () => {
        bag.study = 1
      },
      { pair: true },
    )
  add(
    'study',
    'classroom',
    'desk',
    '研究今天的例题',
    15,
    0,
    () => {
      bag.lesson = 1
    },
    { pair: true },
  )
  add(
    'history',
    'classroom',
    'archive',
    '翻校史柜，借一张旧门柱照片副本',
    25,
    0,
    () => {
      bag.oldprint = 1
    },
    { pair: true },
  )
  add(
    'spot',
    'plaza',
    'column',
    bag.oldprint ? '对准老照片复拍旧门柱' : '记下门柱机位，拍一张照片',
    10,
    0,
    () => {
      bag[bag.oldprint ? 'retake' : 'photo'] = 1
    },
    { pair: true },
  )
  add(
    'layout',
    'plaza',
    'awning',
    '走一趟雨棚送货线，画下动线图',
    20,
    0,
    () => {
      bag.sketch = 1
    },
    { pair: true },
  )
  if (bag.sketch)
    add(
      'book',
      'classroom',
      'roster',
      '登记广场展台，保留过道',
      15,
      0,
      () => {
        town.canopy = { id, day: now }
      },
      { reason: town.canopy?.day === now ? '今天已有登记' : '' },
    )
  for (const k of ['retake', 'study', 'bookmark', 'nightlight', 'sketch'])
    if (bag[k] && !town.exhibits.some(x => x.id === id && x.k === k)) {
      add('show:' + k, 'plaza', 'booth', '展出' + item(k), 15, 0, () => {
        town.exhibits.push({ id, k, day: now })
        change(bag, k, -1)
      })
    }
  add('visit', 'plaza', 'booth', '看展板和春季招新公告', 15, 0, () => {}, { pair: true })
  add(
    'stall',
    'plaza',
    'booth',
    '替展台接一个空班',
    30,
    -10,
    () => {
      town.boothShift = now
    },
    { reason: town.canopy?.day !== now ? '今天尚未登记' : town.boothShift === now ? '本日已交班' : '' },
  )
  if (s.posts.length && bag.retake && !town.board.some(x => x.id === id))
    add('publish', 'plaza', 'column', '公开今昔照片，在论坛求证', 5, 0, () => {
      town.board.push({ id, day: now })
      publicLine(s.posts, '我按旧照复拍了广场门柱，欢迎来展台一起对照。')
    })
  return book
}
export function catchFish(bag, pool, pull) {
  if (!['deep', 'near'].includes(pool) || !['hit', 'miss'].includes(pull)) throw Error('先选好水纹再收竿')
  const fish = pool === 'deep' ? 'bass' : 'jack'
  if (pull === 'hit') {
    change(bag, fish, 1)
    return '钓到一条' + item(fish)
  }
  return '浮标晃了一下，鱼溜走了。'
}
export function applyTask(s, p, key, words = '') {
  const row = catalogue(s, p)[key]
  if (!row || row.reason) throw Error(row?.reason || '该活动已经不可用')
  const detail = row.effect(words.trim().slice(0, 160))
  return typeof detail === 'string' ? detail : row.label
}
