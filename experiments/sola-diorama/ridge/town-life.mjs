// This is the host of a temporary four-person Perspectra world. The renderer
// receives bodies, never the characters' private memory or unexecuted plans.
import { Scene } from 'three'
import { names, places } from '../../sola-three-walk/encounters.js'
import { Life } from '../../sola-three-walk/life.mjs'
import { retire } from './town-decisions.mjs'
import { landmark, initialNote } from '../../sola-three-walk/sites.mjs'
import { WalkWorld, compileWalk } from '../../sola-three-walk/world.mjs'
import { rooms } from './venues.js'
import { site, distance } from './region.js'
import { buildGround } from './terrain.js'
import { buildWalk } from './walk.js'
import { buildScenery } from './scenery.js'
import { spots, activities, routeTo, locationAt, availableSpot } from './town.js'
import { usageTotals } from './usage.js'

const points = {
  sites: spots,
  activities,
  spotAt: new Map(Object.keys(spots).map(k => [landmark(k), k])),
  canLink: (from, to) => from !== to && Object.hasOwn(spots, from) && Object.hasOwn(spots, to),
  describe: (id, note) => (id === 'case' ? '读到便签：' + (note || initialNote) : activities[id]),
}
const context = {
  lane: '海滨小镇街道，路通往阿布家、家庭餐厅和管弦乐排练室。',
  home: '阿布家客厅。窗边有沙发，茶几旁有书，屋里还有相册架和书桌。',
  cafe: '千咲家的家庭餐厅。进门是火锅桌、窗边卡座和点餐吧台。',
  hall: '管弦乐排练室。窗边有三角钢琴，还有指挥谱架、定音鼓和乐器箱。',
}
const town =
  '海滨小镇的南街通阿布家，北侧有千咲家的家庭餐厅，再往东是排练室，三处由街道连通。看到有人经过不代表知道其目的地。'
const reach = 1.95

// Build the very same collision buckets once, independently of the tab's camera.
// Doors automatically slide clear before a body reaches the threshold. The
// render-only meshes and scenery can be collected after we have their footprints.
export function townSpace() {
  const ground = buildGround(),
    walk = buildWalk(ground)
  const art = buildScenery(new Scene(), ground, walk, { value: 0 })
  const doors = rooms.map(v => ({ x: v.plot.x, z: v.front }))
  art.update(0, doors[0], 1, false, true, doors)
  function clear(p, q, limit) {
    const d = distance(p, q)
    if (d > limit || p.place !== q.place) return false
    const n = Math.ceil(d / 0.14)
    for (let i = 1; i < n; i++) {
      const x = p.x + ((q.x - p.x) * i) / n,
        z = p.z + ((q.z - p.z) * i) / n
      if (walk.blocked(x, z, ground.height(x, z) + 0.66, 0.07)) return false
    }
    return true
  }
  return { clear, canStand: walk.canStand }
}

export async function compileTown(portrayals) {
  const starts = { player: { place: 'lane' }, ...Object.fromEntries(rooms.map(v => [v.resident, { place: v.siteId }])) }
  return compileWalk({ starts, points: spots, portrayals })
}

export class TownLife extends Life {
  static async open(spec, space, preferences, decide, capacity) {
    const world = await WalkWorld.open(spec, points)
    const { totals, observe } = usageTotals()
    const life = new TownLife(world, (view, signal) => decide(view, signal, observe), capacity)
    life.usage = totals
    life.observeUsage = observe
    life.space = space
    life.dialogues = 0
    Object.assign(life.player, { x: site.home.x, z: site.home.z, place: 'lane' })
    try {
      for (const p of life.npcs) {
        const { first, next, repeat } = preferences[p.id]
        const target = spots[first]
        if (
          !target ||
          target.place !== world.place(p.id) ||
          !space.canStand(target.x, target.z) ||
          (next !== 'none' && !points.canLink(first, next))
        )
          throw Error('无效的个人习惯起点')
        Object.assign(p, target.aim, { place: target.place })
        await life.visit(p, { habit: next === 'none' ? 'none' : 'visit:' + next, repeat }, target)
        // Leave time to enter from the street and greet someone already at a fixture.
        p.due += distance(site[p.place], p) / 3.3
      }
      return life
    } catch (error) {
      await life.close()
      throw error
    }
  }
  visible(p) {
    return Object.values(this.people).filter(q => p !== q && this.space.clear(p, q, 10))
  }
  within(id) {
    return this.npcs.some(q => q.id === id && this.space.clear(this.player, q, reach))
  }
  nearby(p) {
    const seen = this.visible(p).map(q => {
      const detail = q === this.player ? '' : '，' + (q.goal ? '走路' : q.status === '与你交谈' ? '正在交谈' : q.status)
      return names[q.id] + '（' + (distance(p, q) <= reach ? '在身边' : '能看见') + detail + '）'
    })
    if (p.place === 'hall' && distance(p, spots.case) <= spots.case.reach)
      seen.push('乐器箱便签：' + (this.world.board.note || initialNote))
    const activity = p.id === this.focus?.id ? this.focus.before : p.status
    return '你刚才的动向：' + activity + '。' + (seen.join('，') || '没有看见其他人')
  }
  view(p) {
    const view = super.view(p)
    // Never target a hidden person or chase a bystander across the entire island.
    for (const k of Object.keys(view.options)) {
      if (k.startsWith('seek:')) delete view.options[k]
      if (k.startsWith('meet:')) {
        const q = this.people[k.slice(5)]
        if (!this.space.clear(p, q, reach)) delete view.options[k]
        else view.options[k] = '向身边的' + names[q.id] + '当面说一句话'
      }
    }
    view.options.note = '走到排练室乐器箱，留下一张有署名的公开便签'
    const near = this.visible(p).filter(
      q =>
        Object.hasOwn(view.options, 'meet:' + q.id) && !(this.focus && (q === this.player || q.id === this.focus.id)),
    )
    const partner = near.find(q => q.bubble?.to === p.id) ?? near.sort((a, b) => distance(a, p) - distance(b, p))[0]
    const here = this.world.recall(p.id).at(-1)
    const notice =
      here?.site && p.status === activities[here.site]
        ? '你已经到了' + places[here.place] + '，刚才' + here.text + '。这段活动告一段落，接下来的自由时间还没有安排。'
        : p.status === '休息'
          ? '休息时身边的情况有了变化。'
          : '刚才' + p.status + '。现在是你的自由活动时间。'
    return { ...view, town, notice, setting: context[p.place], crossRooms: true, partner: partner?.id }
  }
  surroundings(p) {
    // A passer-by is not an interruption in the middle of a street crossing.
    // Direct address pre-empts the trip in Life.command. An absorbed character
    // also notices new company, without polling the model while alone.
    return JSON.stringify([this.weather, ...(p.pendingHabit?.stay ? this.visible(p).map(q => q.id) : [])])
  }
  async visit(p, g, target) {
    if (locationAt(p) !== target.place || distance(p, target) > target.reach) throw Error('未实际抵达家具')
    await super.visit(p, g, target)
    if (!g.requiresHabit || g.habit) g.confirm?.()
    if (p.pendingHabit?.stay) p.pendingHabit.scene = this.surroundings(p)
  }
  async greet(p, g, q) {
    const previous = p.bubble
    await super.greet(p, g, q)
    if (p.bubble !== previous && p.bubble?.to === q.id) g.confirm?.()
    // Reading and replying take time. A two-person conversation never
    // needs to generate a second reply before the first line has been heard.
    if (q !== this.player && p.bubble?.to === q.id) q.due = Math.max(q.due, p.bubble.until)
  }
  async position({ x, z, weather, high }) {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(z) ||
      !['sun', 'eve'].includes(weather) ||
      !this.space.canStand(x, z, high === true)
    )
      throw Error('无效的落脚点')
    const place = locationAt({ x, z })
    if (this.focus && (place !== this.player.place || distance(this.player, { x, z }) > 0.01))
      throw Error('请先结束交谈')
    await this.world.move('player', place)
    Object.assign(this.player, { x, z, place })
    this.weather = weather
  }
  async command(op, id) {
    if (op === 'inspect') throw Error('这里没有物品交接')
    const person = op === 'focus' && this.npcs.find(q => q.id === id)
    const next =
      person?.goal?.site || (person?.pendingHabit?.from && this.world.usual(id, person.pendingHabit.from)?.to)
    const before =
      person?.status + (next ? '，本来打算去' + places[spots[next].place] + '的' + spots[next].text + '，还没到达' : '')
    const detail = await super.command(op, id)
    if (op === 'focus') Object.assign(this.focus, { before, session: Symbol() })
    return detail
  }
  beginTalk(input) {
    const meeting = super.beginTalk(input)
    const { turn } = meeting
    turn.setting = context[turn.place]
    this.dialogues++
    return meeting
  }
  async finishTalk(meeting, answer) {
    const focus = this.focus
    const result = await super.finishTalk(meeting, answer)
    // Only the committed reply can close the previous turn. Leaving drops it.
    if (focus === this.focus) answer.confirm?.()
    return result
  }
  checkChoice(view, choice) {
    if (choice.silent) return choice
    const checked = super.checkChoice(view, choice)
    if (checked.habit === choice.habit && checked.words === choice.words) {
      checked.confirm = choice.confirm
      checked.requiresHabit = choice.requiresHabit
    }
    return checked
  }
  async start(p, choice) {
    if (!choice.silent) {
      await super.start(p, choice)
      if (p.goal && choice.confirm) {
        p.goal.confirm = choice.confirm
        p.goal.requiresHabit = choice.requiresHabit
      }
      return
    }
    const { partner, lines } = choice
    if (choice.retire) {
      await retire(this.world, p.id, choice.retire)
      return this.rest(p, '休息', 9)
    }
    if (lines) {
      const words = lines
        .filter(l => l.scope !== 'self')
        .map(l => l.text)
        .join('')
      if (partner && words) {
        const q = this.people[partner]
        if (this.space.clear(p, q, reach))
          return this.greet(p, { lines, words, until: this.time, confirm: choice.confirm }, q)
        return this.rest(p, '停下脚步', 2)
      }
      await this.world.converse(
        p.id,
        undefined,
        lines.map(line => ({ actor: p.id, ...line })),
      )
      this.rest(p, '停留片刻', 9)
      return
    }
    // A deliberate silence is not a failed decision. Reuse the continuous
    // stay sensor until someone arrives, the weather changes or a note changes.
    this.rest(p, '休息', 9)
    choice.confirm?.()
    if (this.habitsEnabled && this.allowStay) {
      p.pendingHabit = { stay: true }
      if (p.place === 'hall' && distance(p, spots.case) <= spots.case.reach) p.pendingHabit.note = this.world.board.note
      p.pendingHabit.scene = this.surroundings(p)
    }
  }
  async walk(p, dt) {
    const goal = p.goal
    if (goal.person) {
      const q = this.people[goal.person]
      if (!this.space.clear(p, q, reach)) return this.missed(p)
      return this.greet(p, goal, q)
    }
    const target = spots[goal.site]
    // Pick a free place beside this fixture. Recheck when arriving if another
    // walker has already occupied it during a long journey.
    const others = Object.values(this.people).filter(q => q !== p)
    if (!p.route.length || (distance(p, goal.aim) < 2.5 && others.some(q => distance(q, goal.aim) < 1.06))) {
      const aim = availableSpot(target, others)
      if (!aim) {
        p.status = '在一旁等候'
        return
      }
      goal.aim = aim
      p.route = routeTo(p, goal, others)
      if (!p.route.length) {
        if (routeTo(p, goal).length) {
          p.status = '在等前面的人通过'
          return
        }
        await this.world.activity(p.id, '面前的路不通，停了下来')
        this.rest(p, '停下脚步', 4)
        return
      }
    }
    const next = p.route[0],
      gap = distance(p, next)
    const step = dt * (p.place === 'lane' ? 4.45 : 2.1)
    const f = gap > step ? step / gap : 1
    const x = p.x + (next.x - p.x) * f,
      z = p.z + (next.z - p.z) * f
    // Let the walker ahead clear the threshold first. Opposing traffic
    // already follows the other half of the doorway.
    for (const other of this.npcs) {
      if (other === p) continue
      const after = distance({ x, z }, other)
      if (after >= 1.22 || after >= distance(p, other)) continue
      if (!other.route.length) {
        if (after < 0.96 && p.place !== 'lane') {
          p.route = []
          p.status = '在等前面的人通过'
          return
        }
        continue
      }
      const heading = other.route[0]
      const sameDirection = (heading.x - other.x) * (x - p.x) + (heading.z - other.z) * (z - p.z) > 0
      const clearing = (heading.x - other.x) * (other.x - p.x) + (heading.z - other.z) * (other.z - p.z) >= 0
      if (clearing || (sameDirection && p.id > other.id)) {
        p.status = '在等前面的人通过'
        return
      }
    }
    if (!this.space.canStand(x, z)) throw Error('同伴的路线遇到障碍')
    const place = locationAt({ x, z })
    if (p.place !== place) await this.world.move(p.id, place)
    Object.assign(p, { x, z, place })
    p.status =
      place === 'lane' ? '走向' + places[target.place] : place !== target.place ? '走向门口' : '走向' + target.text
    if (f < 1) return
    p.route.shift()
    if (p.route.length) return
    if (distance(p, target) > target.reach || place !== target.place || this.world.place(p.id) !== place)
      throw Error('未实际抵达家具')
    if (goal.kind === 'note') {
      await this.world.activity(p.id, '写下便签「' + goal.words + '」', {
        key: 'note',
        value: names[p.id] + ' 留言　' + goal.words,
      })
      this.rest(p, '在乐器箱上留言', 8)
      goal.confirm?.()
    } else await this.visit(p, goal, target)
  }
  snapshot() {
    const data = super.snapshot()
    data.dialogues = this.dialogues
    data.usage = this.usage
    for (const q of data.people) {
      q.near = this.within(q.id)
      q.visible = this.space.clear(this.player, q, 8)
    }
    return data
  }
}
