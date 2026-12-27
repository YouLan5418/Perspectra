/* global ART */
import {
  clock,
  stamp,
  weather,
  seeds,
  item,
  places,
  nextGate,
  friends,
  names,
  slotLabel,
  dates,
  pubTime,
  locked,
  upcoming,
} from './coast.js'
import { sceneView } from './arrival.js'
import { offers, mature, ready } from './week.js'
import { island } from './island.js'

const $ = id => document.getElementById(id)
const story = $('story'),
  mask = $('mask'),
  paper = $('paper'),
  hud = $('hud')
const esc = t =>
  String(t).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const paths = {
  day: 'M12 3a9 9 0 1 0 .01 0M12 7v5l3 2',
  forum: 'M4 4h16v13H9l-5 4V4M8 9h8M8 13h5',
  bag: 'M4 19V8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2M9 5V3h6v2M8 21v-8h8v8M9 9h6',
  phone: 'M3 12 21 3l-6 18-4-6-8-3M11 15 21 3',
  map: 'M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2V5M9 3v15m6-12v15',
  zoom: 'M10 3a7 7 0 1 0 .01 0M15 15l6 6M7 10h6M10 7v6',
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M5 12h14m-6-6 6 6-6 6',
  pin: 'M12 21s7-7 7-12A7 7 0 1 0 5 9c0 5 7 12 7 12M12 7a2 2 0 1 0 .01 0',
  diary: 'M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M8 3v18M12 8h4M12 12h3',
}
const svg = k => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[k] + '"/></svg>'
const image = (key, cls = '') => '<img class="' + cls + '" alt="" src="' + ART[key] + '">'
const go = (page, label) => '<button class="pill light" data-page="' + page + '">' + label + '</button>'
const small = t => '<p class="small">' + t + '</p>'
const tile = (i, t) => '<div class="tile">' + image(i) + '<span>' + t + '</span></div>'
const entry = (t, body, extra = '') =>
  '<div class="entry"><em>' + esc(extra) + '</em><time>' + esc(t) + '</time>' + esc(body) + '</div>'
const card = (t, body) => '<article><b>' + esc(t) + '</b>' + esc(body) + '</article>'
const dateOf = n => '3/' + n.day + (n.time != null ? ' ' + clock(n.time) : '')
const coin = n => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '')
const labels = { day: '日程', forum: '论坛', phone: '飞讯', bag: '背包', diary: '手账' }
const titles = {
  day: '今天余下的时间',
  forum: '第二索拉学院论坛',
  phone: '周末约见',
  bag: '随身物品',
  diary: '这一周的手账',
  map: '海风小镇与第二索拉学院',
  help: '在小镇生活',
  end: '一周的最后一页',
}
const mapSpots = {
  lane: [
    ['field', '门前花圃'],
    ['door:home', '阿布家'],
    ['lemons', '香柠树'],
    ['jetty', '栈桥'],
    ['seat', '海边长椅'],
    ['shop', '流动柜台'],
    ['shift', '外联短班'],
    ['door:cafe', '家庭餐厅'],
    ['door:hall', '排练室'],
  ],
  plaza: [
    ['column', '旧门柱'],
    ['awning', '喷泉与雨棚'],
    ['booth', '展示桌'],
    ['door:classroom', '教学楼'],
    ['door:store', '学院商店'],
  ],
  classroom: [
    ['archive', '校史柜'],
    ['desk', '同桌与例题'],
    ['roster', '理事会场地表'],
  ],
  store: [
    ['counter', '学院货架'],
    ['craft', '纸箱工作台'],
    ['shelf', '今日寄售架'],
  ],
  home: [
    ['album', '餐桌与相册'],
    ['radio', '布置小屋'],
  ],
  cafe: [
    ['drink', '吧台与收购'],
    ['cake', '试味桌'],
  ],
  hall: [
    ['case', '琴盒便签'],
    ['piano', '钢琴与听位'],
  ],
}
const dateState = {
  booked: '已确认',
  done: '已同行',
  missed: '错过',
  declined: '未约成',
  cancelled: '取消',
  changed: '已改约',
}
$('map').innerHTML = svg('map') + '地图'
$('zoom').innerHTML = svg('zoom')
$('zoom').onclick = () => walk?.zoom()
$('navigation').innerHTML = Object.entries(labels)
  .map(([id, name]) => '<button data-page="' + id + '">' + svg(id) + name + '</button>')
  .join('')
let seq,
  slot,
  s,
  walk,
  busy = false,
  panel = '',
  toastTimer,
  workingTimer,
  waterTimer,
  pool,
  castAt,
  slots = []
let route = null
const drafts = {}
const textField = point =>
  friends.includes(point) ? 'say' : point === 'case' ? 'note' : point === 'cake' ? 'feedback' : 'post'
function toast(text) {
  clearTimeout(toastTimer)
  $('tip').hidden = !text
  $('tip').textContent = text
  if (text) toastTimer = setTimeout(() => ($('tip').hidden = true), 3300)
}
function wait(value) {
  busy = value
  document.body.classList.toggle('busy', busy)
  clearTimeout(workingTimer)
  $('working').hidden = true
  if (busy)
    workingTimer = setTimeout(() => {
      $('working').textContent = s?.ai ? '等同伴做决定…' : '正在翻开手账…'
      $('working').hidden = false
    }, 450)
}
async function api(obj) {
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(obj),
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.error)
  return data
}
async function cover() {
  try {
    if (location.protocol === 'file:') throw Error('请双击同目录里的「启动开学第一周.cmd」打开本机试玩。')
    slots = (await api({ slot: 'list' })).all
    const last = Number(localStorage.getItem('spring.last'))
    const recent = slots.includes(last) ? last : slots[0]
    story.className = 'cover'
    story.style.backgroundImage = 'url(' + ART['street-day'] + ')'
    story.innerHTML =
      '<article><div class="eyebrow">第二索拉学院　·　春季篇</div><h1>未名之梦</h1><h2><i></i>开学第一周</h2>' +
      '<p>三月的海风，吹回了一个熟悉的人。</p><div class="row">' +
      (recent
        ? '<button class="pill gold" data-slot="' + recent + '">继续手账 ' + recent + svg('next') + '</button>'
        : '') +
      '<button class="' +
      (recent ? 'ghost' : 'pill gold') +
      '" data-slot="new">' +
      (recent ? '另起一页' : '从车站开始') +
      svg('next') +
      '</button>' +
      '<button class="ghost" data-slot="skip">从周一放学开始</button></div>' +
      (slots.length > 1
        ? '<p><select id="files" aria-label="选择手账"><option value="">换一本手账</option>' +
          slots.map(n => '<option value="' + n + '">手账 ' + n + '</option>').join('') +
          '</select></p>'
        : '') +
      '</article><footer><span>03.15 — 03.24　 /　海风小径</span><span>自动保存到本机 · 可在背包开启 Gemini</span></footer>'
    if ($('files'))
      $('files').onchange = e => {
        if (e.target.value) openBook(e.target.value)
      }
  } catch (e) {
    story.textContent = e.message
    story.style.color = 'white'
  }
}
async function openBook(value) {
  if (busy) return
  wait(true)
  try {
    slot = ['skip', 'new'].includes(value) ? (slots[0] || 0) + 1 : Number(value)
    let data = await api({ slot })
    if (value === 'skip') data = await api({ slot, seq: data.seq, cmd: { point: 'intro', id: -1 } })
    seq = data.seq
    s = data.state
    localStorage.setItem('spring.last', String(slot))
    render()
  } catch (e) {
    toast(e.message)
  } finally {
    wait(false)
  }
}
function start() {
  const page = sceneView(s)
  story.className = ''
  story.style.backgroundImage = 'url(' + ART[page.bg] + ')'
  story.innerHTML =
    (page.person ? image(page.person, 'stand') : '') +
    '<div id="chapter">' +
    page.when +
    '</div>' +
    (s.scene === 'gate'
      ? ''
      : '<button class="ghost" id="skip" data-intro="-1">快读到放学 ' + svg('next') + '</button>') +
    '<div id="scene"><h2>' +
    page.title +
    '</h2><p>' +
    esc(page.line) +
    '</p><div class="row">' +
    page.answers
      .map(
        ({ i, label }, j) =>
          '<button class="pill ' + (j ? 'light' : '') + '" data-intro="' + i + '">' + label + '</button>',
      )
      .join('') +
    '</div></div>'
}
function close() {
  clearTimeout(waterTimer)
  panel = ''
  mask.hidden = true
  paper.replaceChildren()
  document.body.classList.remove('closeup')
  hud.inert = false
  walk?.focus(null, false)
}
function render() {
  if (s.scene !== 'play') {
    start()
    return
  }
  story.hidden = true
  story.replaceChildren()
  hud.hidden = false
  if (!walk) walk = island($('world'), interact, toast)
  walk.sync(s)
  $('when').innerHTML =
    '<div><small>' +
    stamp(s.day) +
    '</small><b>' +
    clock(s.time) +
    '</b></div><div><small>' +
    weather(s) +
    ' · 徽记</small>' +
    image('coin') +
    '<b>' +
    s.money +
    '</b></div>'
  $('where').innerHTML = svg('pin') + places[s.place] + '<small>点击走动　WASD 移动　E 互动　Esc 返回</small>'
  const e = upcoming(s),
    r = $('reminder')
  const meet = s.dates.find(a => ready(s, a.who))
  const ripe = s.plots.some(mature)
  let line = meet
    ? '约见中 · ' + names[meet.who] + '在' + places[dates[meet.who].place] + '等你'
    : pubTime(s) && !s.practice
      ? '公开练习进行中 · 排练室'
      : e
        ? clock(e.at) + '　' + e.title + ' · ' + places[e.place]
        : locked(s)
          ? '清晨 · 可照料花圃或去上学'
          : s.time >= 1260
            ? '夜深了 · 回家休息'
            : ripe
              ? '门前的作物成熟了'
              : s.posts.length > s.seen
                ? '招新帖有了新消息'
                : s.day === 18
                  ? '先去种花、钓鱼，还是听听琴声？'
                  : ''
  r.hidden = !line
  r.textContent = line
  r.onclick = () =>
    openPanel(
      meet || pubTime(s) || ripe || s.day === 18
        ? 'map'
        : locked(s)
          ? 'day'
          : s.posts.length > s.seen
            ? 'forum'
            : 'day',
    )
  document.querySelector('[data-page="forum"]').classList.toggle('hot', s.posts.length > s.seen)
  if (s.end) openPanel('end')
}
function interact(spot) {
  if (busy || panel) return
  if (spot.kind === 'door' || spot.kind === 'exit') {
    submit(spot.id, spot.kind)
  } else openPanel(spot.id)
}
function travel(which) {
  close()
  route = which
  leaveForRoute()
}
function leaveForRoute() {
  if (!route) return
  if (walk.spot(route)) {
    const to = route
    route = null
    walk.to(to)
    return
  }
  const target = route.startsWith('door:')
    ? route.slice(5)
    : s.people.find(p => p.id === route)?.place ||
      Object.keys(mapSpots).find(k => mapSpots[k].some(([id]) => id === route))
  if (!target || target === s.place) {
    route = null
    toast('已抵达，看看周围吧。')
    return
  }
  walk.to(nextGate(s.place, target))
}
async function submit(point, id, extra = {}) {
  if (busy) return
  wait(true)
  try {
    const cmd = { point, id, ...walk?.pos(), ...extra }
    const data = await api({ slot, seq, cmd })
    seq = data.seq
    s = data.state
    const old = panel
    if (extra.text && (!s.warning || id !== 'say')) delete drafts[point]
    close()
    render()
    if (s.scene === 'play' && !s.end) {
      if (id === 'sleep') openPanel('morning')
      else if (id === 'read') openPanel('forum')
      else if (id === 'ai') openPanel(friends.includes(old) ? old : 'bag')
      else if (
        [
          'shop',
          'counter',
          'craft',
          'shelf',
          'archive',
          'roster',
          'booth',
          'awning',
          'column',
          'field',
          'drink',
          'cake',
          'radio',
          'forum',
          'case',
          'piano',
          'phone',
        ].includes(old)
      )
        openPanel(old)
      else if (friends.includes(old) && walk.spot(old)) openPanel(old)
      if (id === 'door' || id === 'exit') leaveForRoute()
      else route = null
    }
    toast(s.warning || data.notice)
  } catch (e) {
    route = null
    toast(e.message)
  } finally {
    wait(false)
  }
}
function action(o, extra = '') {
  const bits = [o.min ? o.min + ' 分' : '', o.price ? coin(-o.price) + ' 枚' : ''].filter(Boolean)
  const name = [o.reason, ...bits].filter(Boolean).join(' · ')
  return (
    '<button class="action ' +
    extra +
    (o.price < 0 ? ' sell' : '') +
    '" data-act="' +
    o.id +
    '" ' +
    (o.reason ? 'disabled' : '') +
    '><span>' +
    esc(o.label) +
    (o.detail ? '<small>' + esc(o.detail) + '</small>' : '') +
    '</span><span>' +
    esc(name) +
    '</span></button>'
  )
}
const actions = (list, cls = '') => '<div class="actions ' + cls + '">' + list.map(o => action(o)).join('') + '</div>'
const promptBox = (key, hint) =>
  '<textarea rows="2" id="words" maxlength="180" placeholder="' + hint + '">' + esc(drafts[key] || '') + '</textarea>'
const history = () =>
  s.diary
    .slice()
    .reverse()
    .map(n => entry(dateOf(n), n.text, n.delta ? coin(n.delta) : ''))
    .join('')
const appointments = () =>
  s.dates
    .slice()
    .reverse()
    .map(a =>
      card(
        names[a.who] + ' · ' + dateState[a.status],
        slotLabel(a) + (a.fee ? ' · 各付 ' + a.fee + ' 枚' : ' · 免费') + (a.reply ? '　' + a.reply : ''),
      ),
    )
    .join('')
function mapPanel() {
  return (
    small('点选地点自动寻路。海风小径搭巴士到广场，过门或搭车各用 5 分钟。') +
    '<h3>学院 · 经中央广场</h3><div class="actions grid">' +
    [
      ['door:plaza', '中央广场'],
      ['door:store', '学院商店'],
      ['door:classroom', '教学楼'],
      ['archive', '校史柜'],
      ['booth', '展示桌'],
      ['craft', '纸箱工作台'],
    ]
      .map(([id, name]) => '<button class="action" data-to="' + id + '">' + name + svg('next') + '</button>')
      .join('') +
    '</div><h3>海风小径与栈桥</h3>' +
    '<div class="actions grid">' +
    mapSpots.lane
      .map(([id, name]) => '<button class="action" data-to="' + id + '">' + name + svg('next') + '</button>')
      .join('') +
    '</div>' +
    (s.place === 'lane'
      ? ''
      : '<h3>就在身边</h3><div class="grid actions">' +
        mapSpots[s.place]
          .map(([id, title]) => '<button class="action" data-to="' + id + '">' + title + svg('next') + '</button>')
          .join('') +
        '</div>') +
    '<h3>同伴动向</h3><div class="actions">' +
    s.people
      .map(
        p =>
          '<button class="action" data-to="' +
          p.id +
          '"><span>' +
          image(p.id + 'Face', 'avatar') +
          names[p.id] +
          '</span>' +
          places[p.place] +
          ' · ' +
          p.status +
          svg('next') +
          '</button>',
      )
      .join('') +
    '</div>'
  )
}
function content(key, opts) {
  const money = tile('coin', '<b>' + s.money + '</b> 枚学院徽记')
  if (key === 'map') return mapPanel()
  if (key === 'day') {
    return (
      (s.dates.length ? appointments() : '') +
      card(
        '3/23 周六 16:00 · 排练室',
        '公开练习 · ' +
          (s.practice
            ? '去听过了'
            : s.day === 24 || (s.day === 23 && s.time >= 1020)
              ? '已经结束'
              : '现场可以试坐、带饮料。'),
      ) +
      small('看风景、交谈、看手机都不费时。约见当日留 30 分钟等人。') +
      small(
        s.ai ? '等到 17:00 或 18:30，再按 M 看同伴去哪儿了。' : '在背包开启 Gemini，可观察同伴 18:30 的自由活动。',
      ) +
      actions(opts) +
      '<div class="row" style="margin-top:15px">' +
      go('diary', '翻手账') +
      go('help', '怎么操作') +
      '</div>'
    )
  }
  if (key === 'diary' || key === 'end') {
    const completed = s.dates.filter(a => a.status === 'done')
    const mementos = ['stub', 'page', 'recipe', 'sound', 'photo', 'frame', 'score', 'map']
      .filter(k => s.bag[k] || s.display[k])
      .map(item)
    const changed = s.dates
      .filter(a => ['changed', 'cancelled'].includes(a.status))
      .map(a => slotLabel(a) + ' · ' + dateState[a.status])
    return (
      (key === 'end'
        ? tile('diary', '海风吹过最后一页。<br>周一的故事，先留在这里。') +
          card(
            '留在这一周的事',
            (s.practice ? '去过公开练习。' : '') +
              (s.follow ? '画下的听位有人去试了。' : '') +
              (completed.length
                ? '和' + completed.map(a => names[a.who]).join('、') + '一起度过了周末。'
                : '这个周末，时间留给了自己。'),
          )
        : '') +
      (s.end && mementos.length ? card('留在身边', mementos.join('、')) : '') +
      (s.end && changed.length ? card('改过的计划', changed.join('，')) : '') +
      money +
      small(
        '本机手账 ' +
          slot +
          ' · 每次行动后自动保存 · 引擎执行习惯 ' +
          s.stats.habits +
          ' 次，角色请求 ' +
          s.stats.calls +
          ' 次，记忆整理请求 ' +
          (s.stats.archiveCalls ?? 0) +
          ' 次，合计未完成 ' +
          (s.stats.misses + (s.stats.archiveMisses ?? 0)) +
          ' 次。',
      ) +
      '<div class="row">' +
      (s.end ? '' : go('bag', '查看背包')) +
      '<button class="pill light" data-home>回到标题</button></div>' +
      '<h3>按时间回看</h3>' +
      history()
    )
  }
  if (key === 'help')
    return (
      card(
        '走到身边',
        '点击地面或按 WASD 移动，Shift 加速，滚轮调视距。点标记会走近并互动，按 E 与附近的人或物互动，Esc 回到原处。',
      ) +
      card('今天想去哪里', 'M 地图，B 背包，F 论坛，J 手账，T 日程。地图可以自动带路，进出一扇门要 5 分钟。') +
      card(
        '本机同伴',
        '在背包里开启 Gemini 后，可走到人物身边输入对白。日常在时段切换时推进，不必一直等。模型离线时仍能经营、赠饮和约见。',
      ) +
      card('提议和赴约', '周四开放周末飞讯邀约。到当天看日程，等到碰面时间，再靠近同伴，选择一起做的事。') +
      go('day', '看今天的日程')
    )
  if (key === 'morning')
    return (
      tile('diary', s.morning) +
      (s.yesterday ? card('自己的手账 · 昨天', s.yesterday) : '') +
      small(s.plots.some(mature) ? '门前的作物可以收了。' : locked(s) ? '八点前可以照看花圃。' : '今天不用上课。') +
      appointments() +
      '<div class="row"><button class="pill" data-dismiss>先在家看看</button>' +
      go('day', locked(s) ? '准备上学' : '安排今天') +
      '</div>'
    )
  if (key === 'bag') {
    return (
      money +
      '<div class="grid">' +
      Object.entries(s.bag)
        .map(([k, n]) => entry('', item(k), '× ' + n))
        .join('') +
      '</div>' +
      '<h3>同伴决定 · ' +
      (s.ai ? 'Gemini 3.8 Flash' : '免模型日程') +
      '</h3>' +
      small(
        '17 点安排日常，18:30 自由活动，可能邀约或改愿望。开启时通过本机 8025 决策。只发送本人设定和可见经历。首次过夜会在后台整理长期记忆，手账分开计数。',
      ) +
      actions(opts) +
      '<div class="row" style="margin-top:12px">' +
      go('diary', '收支与经历') +
      go('help', '操作提示') +
      '</div>'
    )
  }
  if (key === 'phone')
    return (
      small('周四起可约周末。过了约定时间 30 分钟仍未见面就算错过。采风可当场改为免费散步。') +
      appointments() +
      actions(opts)
    )
  if (key === 'forum') {
    if (!s.posts.length) return tile('phone', '社团与演出 · 暂无新帖') + small('开学后的周三午休再来看一眼。')
    return (
      '<h3>社团与演出　/　周六的公开练习</h3>' +
      s.posts
        .map((n, i) =>
          card(i + 1 + ' 楼 · ' + n.author + '　' + dateOf(n), n.text + (n.map ? '　［附后排视线图］' : '')),
        )
        .join('') +
      (opts.length > 1
        ? promptBox(key, '写下想公开的内容…') + actions(opts.filter(o => o.id !== 'read'))
        : small('这段时间已经发过一次。换个时段再来看看吧。'))
    )
  }
  if (key === 'field') {
    return (
      '<div class="grid">' +
      s.plots
        .map((p, i) =>
          tile(
            'plant',
            p
              ? item(p.k) +
                  '<br>' +
                  (mature(p) ? '可收获' : p.age + ' / ' + seeds[p.k][2] + ' 夜 · ' + (p.wet ? '湿润' : '待浇水'))
              : '第 ' + (i + 1) + ' 格 · 空',
          ),
        )
        .join('') +
      '</div>' +
      small('雨天自动浇透。没浇水只停长一夜。种子在流动柜台买。') +
      actions(opts) +
      '<button class="pill light" data-to="shop">去买种子</button>'
    )
  }
  if (key === 'shop' || key === 'counter' || key === 'drink') {
    const sales = opts.filter(o => o.price < 0),
      buys = opts.filter(o => o.price >= 0)
    return (
      money +
      '<h3>' +
      (key === 'drink' ? '餐厅收购' : key === 'counter' ? '学院商店收购' : '交给流动柜台') +
      '</h3>' +
      small(
        key === 'drink'
          ? '草 10 · 蔬菜 15 · 香柠 9 · 海鱼 12 · 苏打 9 · 特调 17'
          : '鲜花 20 · 白贝壳 8 · 海玻璃 10 · 书签 35 · 小夜灯 32',
      ) +
      (sales.length ? actions(sales, 'grid') : small('包里还没有能交货的东西。')) +
      '<h3>' +
      (key === 'drink' ? '后厨与调饮' : '本周货架 · 与海风小径共用库存') +
      '</h3>' +
      actions(buys, 'grid')
    )
  }
  if (key === 'case') {
    return (
      card('3/23 周六 · 16:00', '管弦乐社公开练习。坐到后排的话，帮忙看看指挥的手会不会被挡住。') +
      s.notes
        .map(n => entry('3/' + n.day, n.text + (n.map ? ' ［附图］' : ''), n.seen ? '已读' : '留在琴盒旁'))
        .join('') +
      (s.follow ? entry(dateOf(s.follow), s.follow.text) : '') +
      promptBox(key, '署名便签 · 只有走到琴盒旁才能看见') +
      actions(opts)
    )
  }
  if (key === 'cake')
    return (
      tile('biscuit', '吧台反馈单 · 已复试 ' + s.tested + ' / ' + s.feedback.length) +
      s.feedback.map((f, i) => entry('#' + (i + 1), f)).join('') +
      s.town.reading
        .slice(-3)
        .map(r => entry('3/' + r.day, r.author + ' · ' + r.text))
        .join('') +
      small('在吧台调一杯，带到这里试喝。反馈会留给来读的人。') +
      (s.taste ? promptBox(key, '试完' + item(s.taste) + '，有什么想说的？') : '') +
      actions(opts)
    )
  if (key === 'radio')
    return (
      card(
        '房里留下的东西',
        Object.keys(s.display)
          .map(k => item(k) + ' · ' + s.display[k])
          .join('，') || '窗边和书架还有空位。',
      ) +
      small('车票、相框、照片、手作和周末带回来的纪念都能摆在这里。') +
      s.town.visits.map(v => entry(names[v.id], item(v.k))).join('') +
      actions(opts)
    )
  if (key === 'album')
    return (
      tile('diary', s.morning || '日历上的 5 月 23 日，被人用红笔圈了起来。') +
      (s.display.cookie ? tile('biscuit', '代买的饼干放在桌上。') : '') +
      go('diary', '翻开手账') +
      actions(opts)
    )
  if (friends.includes(key)) {
    const p = s.people.find(p => p.id === key)
    const chat = s.messages[key].slice(-3)
    const ask = opts.find(o => o.id === 'say')
    return (
      small(places[s.place] + ' · ' + p.status) +
      chat.map(m => '<p class="bubble"><b>' + esc(m.author) + '</b>' + esc(m.text) + '</p>').join('') +
      (ask
        ? promptBox(key, '想说些什么？按回车发送') + '<div class="actions">' + action(ask, 'important') + '</div>'
        : small('目前按免模型日程行动。开启后通过本机 8025 交谈、做决定和整理记忆，只发送当事人设定和可见经历。') +
          '<button class="pill light" data-enable>开启 Gemini 对话</button>') +
      (ready(s, key) ? '<h3>已经碰面 · 选一件一起做的事</h3>' : '') +
      actions(opts.filter(o => o.id.startsWith('meet'))) +
      actions(opts.filter(o => o.id !== 'say' && !o.id.startsWith('meet'))) +
      (s.day < 21 ? small('周四起可在飞讯约周末。') : '')
    )
  }
  if (key === 'shelf')
    return (
      money +
      small('作品先由柜台收购，寄售品由路过的人自费买走。') +
      (s.town.shelf.length
        ? s.town.shelf.map(r => entry(names[r.id], item(r.k), r.n ? '余 ' + r.n + ' 件' : '售罄')).join('')
        : card('今日留白', '做一盏小夜灯或一枚书签交到货架，署名就会留在这里。')) +
      actions(opts)
    )
  if (key === 'booth' || key === 'roster')
    return (
      card(
        '今日雨棚',
        s.town.canopy?.day === s.day
          ? names[s.town.canopy.id] +
              ' 登记了展位。' +
              (s.town.boothShift === s.day ? '今日空班已有人接手。' : '还有一个空班。')
          : '在喷泉旁画好动线图，到理事会登记，展台才会放出空班。',
      ) +
      (s.town.exhibits.length
        ? s.town.exhibits.map(r => entry('3/' + r.day, names[r.id] + ' · ' + item(r.k))).join('')
        : small('还没有展品。可以带来复拍的照片、动线图、练习手记或手作。')) +
      actions(opts)
    )
  const notes = {
    craft: '鲜花和贝壳可以做书签，海玻璃加灯座能做一盏小夜灯。成品可以带回家、交柜或在广场展出。',
    desk: '翻一道例题，把解法记在随身的笔记里。',
    archive: '旧照片只拍到半截门柱。带一份副本，到广场试试能不能找到当年的机位。',
    column: s.bag.oldprint
      ? '对齐旧照片，远处的树影和今天重叠了。复拍后可投稿或公开展出。'
      : '先记下机位。教学楼校史柜里有一张从这里拍下的老照片。',
    awning: '绕开喷泉，沿雨棚走到展示桌。带着动线图去教学楼登记一张桌子。',
    piano: '3/23 16:00 · 公开练习。眼前是' + s.seat + '。' + (s.follow ? '琴盒边有人留下了复查记录。' : ''),
    seat: '坐下来，留一张照片或一段海浪声。',
    lemons: '今天只能摘一枚。可带到餐厅卖掉，或做一杯豆汁特调。',
    jetty: '借竿免费。近岸与深水的鱼不一样。16:00 到 18:30 退潮时能赶海。',
    shift: '16:00 至 19:00 可接班，每天一次。当场领 18 枚，花 45 分钟。',
  }
  return small(notes[key] || '') + actions(opts)
}
function openPanel(key) {
  if (key === 'forum' && s.posts.length > s.seen && !busy) return submit('forum', 'read')
  if (s.end) key = 'end'
  const spot = walk.spot(key)
  const talk = friends.includes(key)
  if (talk && !spot) return toast('刚刚离开了。')
  const title = titles[key] || spot?.text || (key === 'morning' ? '早上好' : '')
  panel = key
  walk.focus(spot || null, true)
  mask.classList.toggle('talking', talk)
  mask.hidden = false
  hud.inert = true
  document.body.classList.toggle('closeup', true)
  $('actor').hidden = !talk
  if (talk) $('actor').src = ART[key]
  paper.classList.toggle('big', ['shop', 'counter', 'map', 'diary', 'bag', 'drink', 'end'].includes(key))
  paper.innerHTML =
    '<header><div><div class="eyebrow">' +
    stamp(s.day) +
    '　' +
    clock(s.time) +
    '　/　' +
    weather(s) +
    '</div><h2 id="heading">' +
    title +
    '</h2></div>' +
    (s.end ? '' : '<button data-dismiss aria-label="返回">' + svg('close') + '</button>') +
    '</header>' +
    content(key, offers(s, key))
  paper.scrollTop = 0
  if ($('words')) {
    $('words').oninput = e => (drafts[key] = e.target.value)
    if (talk) $('words').focus({ preventScroll: true })
  }
}
function fish(where) {
  pool = where
  if (!pool) {
    paper.innerHTML =
      '<header><h2 id="heading">选一片水纹</h2><button data-dismiss aria-label="返回">' +
      svg('close') +
      '</button></header>' +
      small('借竿免费，收竿消耗 30 分钟。等浮标连沉两次，或选择宽松收竿。') +
      '<div class="actions"><button class="action" data-water="near">近岸 · 细小的涟漪</button><button class="action" data-water="deep">深水 · 蓝色浪尖</button></div>'
    return
  }
  castAt = performance.now()
  paper.innerHTML =
    '<h2 id="heading">等一等…</h2><div class="pool"><div id="float"></div></div>' +
    '<div class="row"><button class="pill" data-pull="now">提竿</button><button class="pill light" data-pull="easy">宽松收竿</button><button class="pill light" data-dismiss>收起鱼竿</button></div>'
  waterTimer = setTimeout(() => {
    $('float').className = 'sink'
    $('heading').textContent = '浮标在下沉！'
    waterTimer = setTimeout(() => {
      $('float').className = ''
      $('heading').textContent = '水面平静了'
    }, 2100)
  }, 1400)
}
function choose(id) {
  if (id === 'sleep') {
    paper.innerHTML =
      '<header><h2 id="heading">' +
      (s.day === 24 ? '为这一周收尾？' : '今天就到这里？') +
      '</h2></header>' +
      small('余下时间照常推进，同伴会按自己的安排生活。' + (upcoming(s) ? '今天还有活动没有参加。' : '')) +
      '<div class="row"><button class="pill" data-rest>' +
      (s.day === 24 ? '收好手账' : '睡到明早') +
      '</button><button class="pill light" data-dismiss>再逛一会儿</button></div>'
    return
  }
  if (id === 'fish') return fish()
  const extra = ['say', 'note', 'attach', 'post', 'sketch', 'feedback'].includes(id) ? { text: $('words').value } : {}
  submit(panel, id, extra)
}
document.addEventListener('click', e => {
  const b = e.target.closest('button')
  if (busy) return
  if (!b) {
    if (e.target === mask && !s.end) close()
    return
  }
  const d = b.dataset
  if (d.slot) openBook(d.slot)
  else if ('intro' in d) submit('intro', Number(d.intro))
  else if (d.page) openPanel(d.page)
  else if (d.to) travel(d.to)
  else if ('dismiss' in d) close()
  else if ('home' in d) location.reload()
  else if ('enable' in d) submit('bag', 'ai')
  else if (d.act) choose(d.act)
  else if ('rest' in d) submit(panel, 'sleep')
  else if (d.water) fish(d.water)
  else if (d.pull) {
    const delay = performance.now() - castAt
    clearTimeout(waterTimer)
    submit('jetty', 'fish', { pool, pull: d.pull === 'easy' || (delay >= 1400 && delay < 3500) ? 'hit' : 'miss' })
  }
})
addEventListener('keydown', e => {
  if (busy || e.repeat || !walk || s.end || e.isComposing || e.ctrlKey || e.metaKey) return
  if (e.key === 'Escape') {
    if (panel) close()
    else {
      route = null
      walk.focus(null, false)
    }
    return
  }
  if (e.target.id === 'words' && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    choose(textField(panel))
    return
  }
  if (panel) return
  const target = { KeyM: 'map', KeyT: 'day', KeyB: 'bag', KeyJ: 'diary', KeyF: 'forum' }[e.code]
  if (target) openPanel(target)
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) route = null
})
cover()
