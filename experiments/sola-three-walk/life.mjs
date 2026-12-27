import { sites, maps, initialNote } from './sites.mjs'
import { names, places, spawns, settle } from './encounters.js'
import { dist } from './navigation.js'
import { checkPlan, valid } from './gemini.mjs'

const point = (place, id) => maps[place].spots.find(p => p.id === id)
const npcIds = ['abu', 'chisa', 'summer']
const meetingPoint = place => (place === 'lane' ? { x: 1, z: 3.8 } : { x: 0, z: 2.55 })
const coords = p => ({ x: p.x, z: p.z })
const reach = 1.95
const close = (a, b, d) => a.place === b.place && dist(a, b) <= d && maps[a.place].floor.visible(a, b)
const batch = 24
const readable = entry =>
  places[entry.place] +
  ' · ' +
  names[entry.actor] +
  (entry.to ? ' 对' + names[entry.to] + '说「' + entry.text + '」' : ' ' + entry.text) +
  (entry.count > 1 ? '（这段习惯中共 ' + entry.count + ' 次）' : '')

// A session owns one world. Network completions only fill a proposal slot.
// Ticks and short rule transactions are serialized; no writer is held while waiting for a model.
export class Life {
  constructor(world, decide, capacity = () => true) {
    this.capacity = capacity
    this.world = world
    this.decide = decide
    this.time = 0
    this.weather = 'sun'
    this.remaining = batch
    this.requests = 0
    this.habitsEnabled = true
    this.allowStay = true
    this.paused = false
    this.problem = false
    this.closed = false
    this.queue = Promise.resolve()
    this.people = Object.fromEntries(
      Object.entries(spawns).map(([id, p], i) => [
        id,
        {
          ...p,
          id,
          seen: {},
          status: '休息',
          route: [],
          due: i * 0.65,
          goal: null,
          task: null,
          bubble: null,
          pendingHabit: null,
          byHabit: false,
          streak: 0,
          readNote: '',
          approaches: 0,
        },
      ]),
    )
    this.npcs = npcIds.map(id => this.people[id])
    this.player = this.people.player
    this.focus = null
  }
  run(work) {
    const task = this.queue.then(() => {
      if (this.closed) throw Error('试玩已结束')
      return work()
    })
    // The request caller owns the exception. The next request must not replay it.
    this.queue = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }
  cancel(p) {
    p.task?.controller.abort()
    p.task = null
  }
  async close() {
    this.closed = true
    for (const p of this.npcs) this.cancel(p)
    this.focus?.request?.abort()
    await this.queue
    await this.world.close()
  }
  visible(p) {
    return Object.values(this.people).filter(q => p !== q && close(p, q, p.place === 'lane' ? 10 : 8))
  }
  sense(p) {
    for (const q of this.visible(p)) p.seen[q.id] = { place: q.place, ...coords(q), at: this.time }
  }
  nearby(p) {
    const list = this.visible(p).map(q => {
      const detail =
        q.id === 'player'
          ? this.world.board.hand && '手里拿着' + this.world.board.hand
          : q.status === '与你交谈'
            ? '正在交谈'
            : q.status
      return names[q.id] + '（' + (dist(p, q) <= reach ? '在身边' : '能看见') + (detail ? '，' + detail : '') + '）'
    })
    if (p.place === 'lane') {
      list.push(p.x < 8 ? '阿布家附近' : p.x < 25 ? '家庭餐厅附近' : p.x < 33 ? '木桥上' : '排练室附近')
    }
    if (p.place === 'hall' && dist(p, sites.case) <= sites.case.reach)
      list.push('琴盒便签：' + (this.world.board.note || initialNote))
    return list.join('，') || '没有看见其他人'
  }
  view(p) {
    const { sites, activities } = this.world.map
    const options = { wait: '在原地歇一会儿' }
    for (const [id, s] of Object.entries(sites)) options['visit:' + id] = places[s.place] + ' · ' + activities[id]
    options.note = '去排练室，在琴盒上留下新的署名便签，替换旧便签'
    const sightings = []
    const visible = this.visible(p)
    for (const q of Object.values(this.people)) {
      if (q === p) continue
      if (visible.includes(q)) {
        options['meet:' + q.id] = '走近' + names[q.id] + '，可当面说一句话'
      } else {
        const seen = p.seen[q.id]
        if (seen) sightings.push(names[q.id] + '，约' + Math.ceil(this.time - seen.at) + '秒前在' + places[seen.place])
        for (const place of Object.keys(places))
          options['seek:' + q.id + ':' + place] = '去' + places[place] + '找' + names[q.id]
      }
    }
    return {
      actor: p.id,
      place: p.place,
      weather: this.weather,
      near: this.nearby(p),
      sightings,
      memory: this.world.recall(p.id).map(readable),
      ...(this.habitsEnabled ? { habits: this.world.active(p.id).map(h => h.summary), allowStay: this.allowStay } : {}),
      options,
    }
  }
  checkChoice(view, choice) {
    return checkPlan(view, choice)
  }
  ask(p) {
    const view = this.view(p)
    const controller = new AbortController()
    const task = { controller, scene: this.surroundings(p) }
    p.task = task
    p.byHabit = false
    p.streak = 0
    this.requests++
    this.remaining--
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
    Promise.resolve()
      .then(() => this.decide(view, signal))
      .then(choice => {
        if (p.task === task) task.choice = this.checkChoice(view, choice)
      })
      .catch(error => {
        if (p.task === task) task.error = error
      })
  }
  rest(p, status, duration) {
    p.goal = null
    p.pendingHabit = null
    p.byHabit = false
    p.streak = 0
    p.route = []
    p.status = status
    p.due = this.time + duration
  }
  // Only what this individual can see can interrupt a routine. Never include hidden people,
  // the contents of a distant note or a prop carried out of sight.
  surroundings(p) {
    return JSON.stringify([
      this.weather,
      ...this.visible(p).map(q => (q === this.player ? [q.id, this.world.board.hand, p.approaches] : q.id)),
    ])
  }
  mayContinue(p, routine) {
    const { sites } = this.world.map
    return (
      this.habitsEnabled &&
      routine.scene === this.surroundings(p) &&
      (routine.note === undefined || dist(p, sites.case) > sites.case.reach || routine.note === this.world.board.note)
    )
  }
  // Check the current policy again at departure and at the actual destination.
  async continueHabit(p) {
    const routine = p.pendingHabit
    p.pendingHabit = null
    const entry = this.world.usual(p.id, routine.from)
    if (!entry || entry.version !== routine.version || !this.mayContinue(p, routine)) return
    await this.start(p, { action: 'visit:' + entry.to, words: '' })
    p.goal.routine = routine
    p.byHabit = true
  }
  async visit(p, g, site) {
    const routine = g.routine
    const note = site.id === 'case' ? this.world.board.note : undefined
    const newMessage = note && p.readNote !== note && g.knownNote !== note
    let proposed = this.habitsEnabled && g.habit?.startsWith('visit:') ? g.habit.slice(6) : undefined
    if (this.habitsEnabled && g.habit === 'keep' && g.repeat === true) proposed = this.world.usual(p.id, site.id)?.to
    if (routine) {
      if (!(await this.world.arrive(p.id, routine.from, site.id, routine.version))) {
        this.rest(p, '停下脚步', 0)
        return
      }
    } else {
      await this.world.visit(p.id, site.id, proposed, g.repeat)
    }
    if (note !== undefined) p.readNote = note
    const streak = routine ? p.streak + 1 : 0
    this.rest(p, this.world.map.activities[site.id], 8)
    p.streak = streak
    p.byHabit = !!routine
    if (!this.habitsEnabled || newMessage || (!routine && (!g.habit || g.habit === 'none'))) return
    // Continuing a single activity is still just one visit. Do not mint new
    // receipts or poll the model while its owner is absorbed in the same thing.
    if (g.habit === 'stay' && this.allowStay) {
      p.pendingHabit = { stay: true, scene: this.surroundings(p), note }
      return
    }
    const accepted = this.world.usual(p.id, site.id)
    if (!accepted || (proposed && accepted.to !== proposed)) return
    // Learned links may be followed without another decision. Only an explicitly
    // requested return trip may revisit a point. Keep the trail bounded even then.
    const repeat = routine ? routine.repeat : g.repeat === true
    if (routine && repeat && accepted.to !== routine.from) return
    const trail = repeat ? [] : [...(routine?.trail || []), site.id]
    if (trail.includes(accepted.to)) return
    p.pendingHabit = {
      from: site.id,
      version: accepted.version,
      repeat,
      trail,
      scene: this.surroundings(p),
      note,
    }
  }
  async start(p, { action, words, habit, repeat }) {
    if (action === 'wait') {
      await this.world.activity(p.id, '在原地歇了一会儿')
      this.rest(p, '休息', 9)
      return
    }
    const [kind, id, place] = action.split(':')
    if (kind === 'visit' || kind === 'note') {
      const target = this.world.map.sites[kind === 'note' ? 'case' : id]
      p.goal = { kind, place: target.place, aim: target.aim, site: target.id, words, habit, repeat }
      if (habit && habit !== 'none') p.goal.scene = this.surroundings(p)
      if (target.id === 'case' && p.place === 'hall' && dist(p, target) <= target.reach)
        p.goal.knownNote = this.world.board.note
    } else {
      const seen = p.seen[id]
      const where = kind === 'meet' ? seen?.place : place
      if (!where) {
        this.rest(p, '环顾四周', 3)
        return
      }
      p.goal = {
        kind,
        person: id,
        place: where,
        aim: seen?.place === where ? coords(seen) : meetingPoint(where),
        words,
        until: this.time + 40,
      }
    }
    p.status = '走路'
    p.route = []
  }
  async greet(p, g, q) {
    if (
      (this.focus && (q === this.player || this.focus.id === q.id)) ||
      (q.bubble?.until > this.time && q.bubble.to !== p.id)
    ) {
      if (this.time < g.until && (g.wait ??= this.time + 4) > this.time) {
        p.status = '在旁等候'
        return
      }
      await this.world.activity(p.id, '遇见了' + names[q.id] + '，没能搭上话')
      this.rest(p, '停下脚步', 4)
      return
    }
    if (g.words) {
      await this.world.converse(
        p.id,
        q.id,
        g.lines?.map(line => ({ actor: p.id, ...line })) ?? [{ actor: p.id, text: g.words }],
      )
      p.bubble = { to: q.id, words: g.words, until: this.time + 7 }
      if (q !== this.player) {
        this.cancel(q)
        // A direct reply consumes this pair's previous bubble. Its lifetime is
        // a display duration, not a reason to discard an accepted response.
        if (q.bubble?.to === p.id) q.bubble = null
        this.rest(q, '听' + names[p.id] + '说话', 1.2)
      }
      this.rest(p, '和' + names[q.id] + '说话', 8)
    } else {
      await this.world.activity(p.id, '走到了' + names[q.id] + '身边')
      this.rest(p, '停在' + names[q.id] + '身边', 4)
    }
  }
  // Cross exactly one doorway at a time. A character cannot skip the street, the bridge or a closed sightline.
  async walk(p, dt) {
    const g = p.goal
    if (g.person) {
      const q = this.people[g.person]
      if (close(p, q, p.place === 'lane' ? 10 : 8)) {
        if (dist(p, q) <= 1.36) {
          return this.greet(p, g, q)
        }
        if (p.place !== g.place || dist(g.aim, q) > 0.36) {
          g.aim = coords(q)
          g.place = p.place
          p.route = []
        }
      }
      if (this.time > g.until) return this.missed(p)
    }
    const door =
      p.place === g.place ? null : p.place === 'lane' ? point('lane', 'door:' + g.place) : point(p.place, 'exit')
    let dest = door ? door.aim : g.aim
    if (!door && g.site) {
      const site = sites[g.site]
      const occupied = Object.values(this.people).filter(q => q !== p && q.place === p.place)
      const free = pos => occupied.every(q => dist(q, pos) > 1.04)
      if (!free(dest)) {
        const options = []
        for (let i = 0; i < 32; i++) {
          const angle = (i * Math.PI) / 16
          const pos = {
            x: site.x + Math.cos(angle) * (site.reach - 0.06),
            z: site.z + Math.sin(angle) * (site.reach - 0.06),
          }
          if (maps[p.place].floor.open(pos) && free(pos)) options.push(pos)
        }
        const other = options.sort((a, b) => dist(a, p) - dist(b, p))[0]
        if (other) {
          g.aim = dest = other
          p.route = []
        } else if (dist(p, dest) < 1.25) {
          await this.world.activity(p.id, '这里暂时没有空位')
          this.rest(p, '在一旁等候', 4)
          return
        }
      }
    }
    p.status = door ? '走向门口' : '走路'
    if (!p.route.length) {
      p.route = maps[p.place].floor.route(p, dest)
      if (!p.route.length) {
        await this.world.activity(p.id, '面前的路不通，停了下来')
        this.rest(p, '停下脚步', 4)
        return
      }
    }
    const next = p.route[0],
      gap = dist(p, next),
      step = dt * (p.place === 'lane' ? 3.15 : 2.45)
    if (gap > step) {
      p.x += ((next.x - p.x) * step) / gap
      p.z += ((next.z - p.z) * step) / gap
      return
    }
    Object.assign(p, coords(next))
    p.route.shift()
    if (p.route.length) return
    if (door) {
      const nextPlace = p.place === 'lane' ? g.place : 'lane'
      const arrival = nextPlace === 'lane' ? point('lane', 'door:' + p.place) : point(nextPlace, 'exit')
      await this.world.move(p.id, nextPlace)
      Object.assign(p, coords(arrival.aim), { place: this.world.place(p.id) })
      return
    }
    if (g.person) {
      if (close(p, this.people[g.person], 1.36)) return
      return this.missed(p)
    }
    const site = sites[g.site]
    if (dist(p, site) > site.reach || this.world.place(p.id) !== site.place) throw Error('尚未到达')
    if (g.kind === 'note') {
      const value = names[p.id] + ' 留言　' + g.words
      await this.world.activity(p.id, '写下便签「' + g.words + '」', { key: 'note', value })
      this.rest(p, '在琴盒上留言', 8)
    } else await this.visit(p, g, site)
  }
  async missed(p) {
    await this.world.activity(p.id, '没能找到' + names[p.goal.person])
    this.rest(p, '环顾四周', 2.5)
  }
  async tick(dt) {
    if (this.paused || this.closed) return
    this.time += dt
    for (const p of this.npcs) {
      if (p.bubble?.until <= this.time) p.bubble = null
      this.sense(p)
      if (p.id === this.focus?.id) continue
      if (p.pendingHabit && !this.mayContinue(p, p.pendingHabit)) this.rest(p, '停下脚步', 0)
      if (p.goal?.routine && !this.mayContinue(p, p.goal.routine)) this.rest(p, '停下脚步', 0)
      if (p.task?.scene && p.task.scene !== this.surroundings(p)) p.task.scene = null
      if (p.goal?.habit && p.goal.scene && p.goal.scene !== this.surroundings(p)) p.goal.habit = undefined
      if (p.pendingHabit && !p.pendingHabit.stay && this.time >= p.due) await this.continueHabit(p)
      if (p.task?.error) {
        this.cancel(p)
        this.problem = true
      }
      if (p.task?.choice) {
        const choice = p.task.choice
        if (!p.task.scene) delete choice.habit
        p.task = null
        await this.start(p, choice)
      }
      if (p.goal) await this.walk(p, dt)
    }
    if (this.problem || this.remaining <= 0 || this.npcs.filter(p => p.task).length >= 2 || !this.capacity()) return
    const ready = this.npcs
      .filter(p => !p.task && !p.goal && !p.pendingHabit && p.id !== this.focus?.id && this.time >= p.due)
      .sort((a, b) => a.due - b.due)
    if (ready[0]) this.ask(ready[0])
  }
  async advance(elapsed) {
    // A background tab, slow renderer or disconnected page never advances a backlog of calls.
    for (let t = Math.min(0.5, elapsed); t > 0.00001; t -= 0.05) await this.tick(Math.min(t, 0.05))
  }
  async position({ place, x, z, weather }) {
    if (
      !Object.hasOwn(maps, place) ||
      !Number.isFinite(x) ||
      !Number.isFinite(z) ||
      !maps[place].floor.open({ x, z }) ||
      !['sun', 'rain', 'eve'].includes(weather)
    )
      throw Error('玩家位置无效')
    if (this.focus && (place !== this.player.place || dist(this.player, { x, z }) > 0.01)) throw Error('请先结束交谈')
    await this.world.move('player', place)
    // Only crossing conversational distance because the player moved is a new
    // stimulus. Walking past someone already in sight is not a new encounter.
    for (const p of this.npcs) {
      if (close(p, this.player, reach) !== close(p, { place, x, z }, reach)) p.approaches++
    }
    Object.assign(this.player, { place: this.world.place('player'), x, z })
    this.weather = weather
  }
  within(id) {
    const p = this.people[id]
    return npcIds.includes(id) && close(p, this.player, reach)
  }
  async command(op, id) {
    if (op === 'habits') {
      if (typeof id !== 'boolean') throw Error('习惯开关无效')
      this.habitsEnabled = id
      if (!id)
        for (const p of this.npcs) {
          p.pendingHabit = null
          p.streak = 0
          p.byHabit = false
          if (p.task) p.task.scene = null
          if (p.goal?.routine) this.rest(p, '停下脚步', 0)
          else if (p.goal) p.goal.habit = undefined
        }
    } else if (op === 'extend') {
      if (this.remaining === 0) this.remaining = batch
      this.problem = false
      this.paused = false
    } else if (op === 'pause' || op === 'resume') {
      this.paused = op === 'pause'
      if (this.paused) {
        for (const p of this.npcs) this.cancel(p)
      } else {
        this.problem = false
      }
    } else if (op === 'focus') {
      if (this.focus || !this.within(id)) throw Error('请再靠近一点')
      const p = this.people[id]
      this.cancel(p)
      this.focus = { id }
      p.bubble = null
      this.rest(p, '与你交谈', 0)
    } else if (op === 'leave') {
      if (this.focus) {
        this.focus.request?.abort()
        this.rest(this.people[this.focus.id], '停下脚步', 0.7)
        this.focus = null
      }
    } else if (op === 'inspect') {
      const points = this.world.map.sites
      const site = Object.hasOwn(points, id) && points[id]
      if (this.focus || !site || this.player.place !== site.place || dist(this.player, site) > site.reach)
        throw Error('请走近一些')
      const hand = this.world.board.hand
      if (id === 'lemons' && !hand) await this.world.activity('player', '拿起了香柠', { key: 'hand', value: '香柠' })
      if (id === 'drink' && (hand === '' || hand === '香柠'))
        await this.world.activity('player', '拿起了香柠苏打', { key: 'hand', value: '香柠苏打' })
      if (id === 'case') return { note: this.world.board.note || initialNote }
    } else if (op !== 'sync') throw Error('未知指令')
    return {}
  }
  beginTalk({ actor, kind, text }) {
    const focus = this.focus
    if (!focus || actor !== focus.id || !this.within(actor)) throw Error('不在对话范围内')
    const p = this.people[actor]
    const turn = {
      actor,
      kind,
      text,
      place: p.place,
      person: { id: actor, place: p.place, ...coords(p) },
      ...coords(this.player),
      weather: this.weather,
      hand: this.world.board.hand,
      past: [],
      near: this.nearby(p),
      memory: this.world.recall(actor).map(readable),
    }
    if (!valid(turn)) throw Error('无效对话')
    focus.request?.abort()
    const controller = new AbortController()
    focus.request = controller
    return { turn, controller }
  }
  async finishTalk({ turn, controller }, answer) {
    if (this.focus?.request !== controller || controller.signal.aborted || !this.within(turn.actor))
      throw Error('对话已经结束')
    const gift = turn.kind === 'offer' ? settle(turn, answer.action) : null
    const lines =
      turn.kind === 'say'
        ? [
            {
              actor: 'player',
              text: turn.text,
              ...(turn.setting ? { segments: [{ type: 'speech', text: turn.text }] } : {}),
            },
          ]
        : []
    if (answer.lines) lines.push(...answer.lines.map(line => ({ actor: turn.actor, ...line })))
    else if (!answer.silent) lines.push({ actor: turn.actor, text: answer.speech })
    if (lines.length) await this.world.converse(turn.actor, 'player', lines, gift)
    this.focus.request = null
    return {
      ...(answer.silent ? { silent: true } : { speech: answer.speech }),
      ...(gift ? { action: answer.action, hand: this.world.board.hand } : {}),
    }
  }
  snapshot() {
    return {
      paused: this.paused,
      remaining: this.remaining,
      habits: { enabled: this.habitsEnabled, requests: this.requests, completed: this.world.habitCount },
      problem: this.problem,
      hand: this.world.board.hand,
      people: this.npcs.map(p => {
        const spoken = p.bubble?.to === 'player' && this.within(p.id)
        const status = p.task ? '想事情' : p.status
        return {
          id: p.id,
          place: p.place,
          ...coords(p),
          status,
          moving: !!p.route.length,
          byHabit: p.byHabit,
          absorbed: !!p.pendingHabit?.stay,
          streak: p.streak,
          ...(spoken ? { words: p.bubble.words } : {}),
        }
      }),
    }
  }
}
