import { layout, houses } from '../sola-three-walk/layout.js'
import { names, places as town } from '../sola-three-walk/encounters.js'
import { Floor } from '../sola-three-walk/navigation.js'
export { names, houses }
export const places = { ...town, plaza: '中央广场', store: '洛可可学院商店', classroom: '教学楼与理事会室' }
export const weekdays = '一二三四五六日'
export const stamp = d => '3/' + d + ' 周' + weekdays[d - 18]
export const clock = t => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0')
export const rain = d => d === 19 || d === 22
export const weather = s => (rain(s.day) ? '雨' : s.time >= 1110 ? '暮色' : '晴')
export const seeds = { herb: ['香柠草', 6, 2], veg: ['早春鲜蔬', 8, 3], flower: ['春日鲜花', 10, 4] }
// name, shelf price, trade-in, counter
export const goods = {
  herb: ['香柠草', 16, 10, 'drink'],
  veg: ['早春鲜蔬', 24, 15, 'drink'],
  flower: ['春日鲜花', 28, 20, 'shop'],
  lemon: ['鲜香柠', 15, 9, 'drink'],
  bass: ['鲈鱼', 20, 12, 'drink'],
  jack: ['竹荚鱼', 20, 12, 'drink'],
  shell: ['白贝壳', 12, 8, 'shop'],
  glass: ['海玻璃', 20, 10, 'shop'],
  soda: ['香柠苏打', 0, 9, 'drink'],
  odd: ['豆汁特调', 0, 17, 'drink'],
  frame: ['旧相框', 45],
  score: ['限定谱集', 62],
  lamp: ['暖灯', 85],
  wheel: ['静音轮', 60],
  lunch: ['香柠寿喜便当', 0, 38, 'drink'],
  pie: ['春蔬小饼', 0, 25, 'shop'],
  bookmark: ['干花贝壳书签', 0, 35, 'shop'],
  nightlight: ['海玻璃小夜灯', 0, 32, 'shop'],
  oldprint: ['校史照片副本'],
  retake: ['今昔对照照片'],
  lesson: ['例题笔记'],
  sketch: ['雨棚动线图'],
  study: ['海风练习手记'],
  slip: ['浮沫分离器试机单'],
  cookie: ['代买的咖啡饼干'],
  ticket: ['返乡车票'],
  key: ['家门钥匙'],
  card: ['学生证'],
  sound: ['海浪采样'],
  photo: ['海边照片'],
  map: ['后排视线图'],
  recipe: ['做法卡'],
  stub: ['采风票根'],
  page: ['早餐手记'],
}
for (const [k, [name, price]] of Object.entries(seeds)) goods[k + 'Seed'] = [name + '种子', price]
export const item = k => goods[k][0]
export const friends = ['abu', 'chisa', 'summer']
export const dates = {
  abu: {
    name: '在家吃早餐',
    place: 'home',
    hour: 540,
    fee: 0,
    souvenir: 'page',
    choices: ['在窗边并排摆两副碗筷', '把小桌移到朝海的一边'],
  },
  chisa: {
    name: '后厨试味',
    place: 'cafe',
    hour: 840,
    fee: 0,
    souvenir: 'recipe',
    choices: ['先试不加糖的这一杯', '试试把柠皮揉进糖里'],
  },
  summer: {
    name: '栈桥采风',
    place: 'lane',
    hour: 840,
    fee: 12,
    souvenir: 'stub',
    choices: ['录下桥下的回响', '等一声远处的汽笛'],
  },
}
export const focus = {
  lane: { lemons: '香柠树', seat: '海边长椅', jetty: '栈桥垂钓' },
  home: { album: '餐桌与相册', radio: '布置小屋' },
  cafe: { drink: '吧台与收购', cake: '试味桌' },
  hall: { piano: '钢琴与听位', case: '琴盒便签' },
  plaza: { column: '旧门柱', awning: '喷泉与雨棚', booth: '展示桌' },
  classroom: { desk: '同桌与例题', archive: '校史柜', roster: '理事会场地表' },
  store: { counter: '学院货架', craft: '纸箱工作台', shelf: '今日寄售架' },
}
export const extras = [
  ['field', '门前花圃', -5.12, 5.32, -3.78, 5.33, 0.68],
  ['shop', '流动柜台', 9.17, 2.1, 9.17, 3.4, 1.62],
  ['shift', '外联短班', 14.55, 2.04, 14.55, 3.2, 1.36],
]
export const campusRoom = p => p === 'store' || p === 'classroom'
export const parentOf = p => (campusRoom(p) ? 'plaza' : 'lane')
export function nextGate(from, to) {
  if (from === to) return
  if (from === 'lane') return 'door:' + (campusRoom(to) ? 'plaza' : to)
  if (from === 'plaza' && campusRoom(to)) return 'door:' + to
  return 'exit'
}
// Both Three.js and the authority use the same layout and landing points.
export function campusPlan(name) {
  const floor = new Floor(-7.62, 7.62, -4.74, 5.12),
    spots = []
  const spot = (id, text, x, z, more) =>
    spots.push({ id, text, x, z, height: 1.62, reach: 1.75, aim: { x, z: z + 1.4 }, kind: 'item', ...more })
  const block = (...args) => floor.block(...args)
  spot('exit', name === 'plaza' ? '巴士 · 海风小径' : '回到中央广场', 0, 5.15, {
    kind: 'exit',
    height: 0.5,
    aim: { x: 0, z: 4.66 },
  })
  if (name === 'plaza') {
    for (const [id, x] of [
      ['store', -4.45],
      ['classroom', 4.45],
    ]) {
      block(x, -4.38, 5.6, 1.73)
      spot('door:' + id, places[id], x, -3.47, { kind: 'door', height: 1.5, aim: { x, z: -2.41 } })
    }
    block(0, -1.1, 2.24, 2.24)
    block(-5.1, 1, 1.35, 1.32)
    block(5.15, 1, 2.9, 1.32)
    spot('column', '旧门柱', -5.1, 1)
    spot('booth', '展示桌', 5.15, 1)
    spot('awning', '喷泉与雨棚', 0, -1.1, { aim: { x: 0, z: 0.55 } })
  } else {
    for (const [id, x, z] of name === 'store'
      ? [
          ['counter', -4, -1.9],
          ['craft', 3.9, -1.9],
          ['shelf', -3.7, 1.82],
        ]
      : [
          ['archive', -4, -1.9],
          ['roster', 3.9, -1.9],
          ['desk', -3.7, 1.82],
        ]) {
      block(x, z, 3.38, 1.16)
      spot(id, focus[name][id], x, z)
    }
    block(5.2, 2, 2.4, 1.25)
    block(0, -4.5, 16, 1)
  }
  return { name, floor, spots, spot, block }
}
export function outfit(s) {
  for (const spot of s.spots) spot.text = focus[s.name][spot.id] || spot.text
  if (s.name === 'lane')
    s.spot('door:plaza', '巴士 · 中央广场', 22.9, 4.85, {
      kind: 'door',
      height: 1.88,
      reach: 1.5,
      aim: { x: 22.9, z: 5.82 },
    })
  if (s.name === 'lane')
    for (const [id, title, x, z, u, v, height] of extras) {
      s.block(x, z, id === 'field' ? 1.44 : 1.18, id === 'field' ? 1.65 : 0.8)
      s.spot(id, title, x, z, { kind: 'item', reach: 1.8, height, aim: { x: u, z: v } })
    }
}
export const stages = Object.fromEntries(
  Object.keys(places).map(name => {
    const stage = town[name] ? { ...layout(name), name } : campusPlan(name)
    outfit(stage)
    return [name, stage]
  }),
)
export const anchor = (place, id) => stages[place].spots.find(p => p.id === id)
export const outside = place =>
  place === 'plaza'
    ? { x: 22.9, z: 5.82 }
    : campusRoom(place)
      ? { ...anchor('plaza', 'door:' + place).aim }
      : { x: houses.find(h => h.id === place).x, z: 1.49 }
export const port = { x: 6.78, z: 4.2 }
export const slotLabel = a => stamp(a.day) + ' ' + clock(a.hour) + ' · ' + dates[a.who].name

export function upcoming(s) {
  const slots = s.dates
    .filter(a => a.day === s.day && a.status === 'booked')
    .map(a => ({ at: a.hour, title: dates[a.who].name, place: dates[a.who].place }))
  if (s.day === 23 && !s.practice) slots.push({ at: 960, title: '公开练习', place: 'hall' })
  return slots.filter(e => e.at >= s.time).sort((a, b) => a.at - b.at)[0]
}
export function nextStop(s) {
  const e = upcoming(s)
  if (e && e.at > s.time) {
    const leave = e.at - (s.place === e.place ? 0 : s.place === 'lane' || e.place === 'lane' ? 5 : 10)
    if (leave > s.time) return leave
    return e.at
  }
  return [480, 960, 1020, 1065, 1110, 1170, 1260, 1320].find(t => t > s.time) ?? 1320
}
export const pubTime = s => s.day === 23 && s.time >= 960 && s.time < 1020
export const locked = s => s.day < 23 && s.time < 960
