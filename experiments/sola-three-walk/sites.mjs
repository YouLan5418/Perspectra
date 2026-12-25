// Physical landmarks shared by the walk, the world manifest and the decision menu.
import { layout } from './layout.js'
import { places } from './encounters.js'

export const maps = Object.fromEntries(Object.keys(places).map(place => [place, layout(place)]))
export const activities = {
  lemons: '整理香柠果箱',
  seat: '坐在长椅上看海',
  jetty: '去栈桥看浪',
  album: '翻看相册',
  radio: '调试收音机',
  cake: '看看窗边的蛋糕',
  drink: '到吧台看饮料',
  piano: '在钢琴前读谱',
  case: '看琴盒上的便签',
}
export const sites = {}
for (const [place, m] of Object.entries(maps))
  for (const p of m.spots) if (p.kind === 'item') sites[p.id] = { ...p, place }

export const initialNote = '「下次合奏前，记得把靠窗的椅子往前挪一点。」纸角画着一朵小花。'
export const landmark = id => 'location:spot-' + id
export const spotAt = new Map(Object.keys(sites).map(id => [landmark(id), id]))

export function localVisit(from, to) {
  return from !== to && Object.hasOwn(sites, from) && Object.hasOwn(sites, to) && sites[from].place === sites[to].place
}
export function describe(site, note) {
  return site === 'case' ? '读到便签：' + (note || initialNote) : activities[site]
}
