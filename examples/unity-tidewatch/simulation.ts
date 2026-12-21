import {
  Body,
  stationAt,
  stations,
  near,
  distance,
  walkable,
  point,
  people,
  places,
  npcs,
  obstacles,
  dayLength,
  sailing,
  dusk,
  dockedUntil,
  type Place,
  type Person,
  type Point,
  type Npc,
} from './island.ts'
import { HarborWorld, actionFor, itemName, type Action, type Notice } from './world.ts'
import { Minds, Resident, behavior, modelLimit, type Encounter, type Reply, type Task } from './mind.ts'

const labels: Record<Action, string> = {
  tea: '喝一杯热茶',
  bell: '敲响集合钟',
  light: '点亮航灯',
  remove: '取下灯芯匣',
  take: '拿取',
  unload: '卸下香橘',
  return: '放回原处',
}
export type Command = { op: string; x?: number; z?: number; run?: boolean; target?: string; text?: string }
const step = 0.05
const round = (v: number) => Math.round(v * 100) / 100
const tag = (task: Task) => (task.kind === 'visit' ? task.place + '/' + task.work : task.kind + '/' + task.label)

export class Island {
  readonly bodies: Record<Person, Body>
  readonly residents = { lin: new Resident('lin'), mai: new Resident('mai'), zhou: new Resident('zhou') }
  readonly log: { serial: number; time: number; name: string; who: string; kind: string; text: string }[] = []
  readonly #speech = new Map<Person, { until: number; text: string }>()
  readonly #world: HarborWorld
  readonly minds: Minds
  readonly stats = { meetings: 0, applied: 0, spoken: 0, exchanges: 0, attention: 0 }
  #hints = 0
  #steps: number
  #steer = { x: 0, z: 0, run: false }
  #steerUntil = 0
  #whistleAt = -15
  #saidAt = -10
  #celebrateUntil = -1
  #lastNeighborDay = -1
  #focus: Npc | undefined
  #approach: Npc | undefined
  #lastHint = ''
  #hintUntil = 0
  #lastDrank = -30
  #wakeFrom: Point | undefined
  #signalWho: Npc | undefined
  #lastBell = -1
  #tideNotified = -1
  speed = 1
  constructor(world: HarborWorld, minds: Minds) {
    this.#world = world
    this.minds = minds
    this.#steps = world.time * 20
    const body = (id: Person) => new Body(stations[world.current.place(id)])
    this.bodies = { player: body('player'), lin: body('lin'), mai: body('mai'), zhou: body('zhou') }
    this.bodies.player.z -= 1.8
    this.bodies.player.yaw = 15
    this.residents.lin.pause(this.now + 4, '擦拭灯罩')
    this.residents.mai.pause(this.now + 2, '收好茶杯')
    world.onNote = note => this.remember(note)
    world.withinReach = (a, b) => near(this.bodies[a], this.bodies[b])
  }
  get now() {
    return this.#steps * step
  }
  get player() {
    return this.bodies.player
  }
  get world() {
    return this.#world
  }
  get day() {
    return Math.floor(this.now / dayLength)
  }
  get tide() {
    return this.now % dayLength
  }
  get focus() {
    return this.#focus && near(this.player, this.bodies[this.#focus])
      ? this.#focus
      : this.neighbors('player').find((id): id is Npc => id !== 'player')
  }
  neighbors(id: Person) {
    const body = this.bodies[id]
    return people
      .filter(other => other !== id && near(body, this.bodies[other]))
      .sort((a, b) => distance(body, this.bodies[a]) - distance(body, this.bodies[b]))
  }
  private hint(text: string, duration = 3) {
    this.#lastHint = text
    this.#hintUntil = this.now + duration
  }
  private remember(note: Notice) {
    if (!note.audience.includes('player')) return
    const who = note.actor
    this.log.push({
      serial: ++this.#hints,
      time: round(this.now),
      name: this.world.names[who],
      who,
      kind: note.kind,
      text: note.text,
    })
    if (this.log.length > 28) this.log.shift()
    if (note.kind === 'say') {
      for (const id of note.audience) this.#speech.delete(id)
      this.#speech.set(who, { until: this.now + Math.max(5, Math.min(12, note.text.length / 4)), text: note.text })
    }
    if (note.kind === 'ship') this.#celebrateUntil = this.now + 7
  }
  async start() {
    if (!this.now) {
      await this.world.notice({
        actor: 'player',
        kind: 'signal',
        text: '旅人入港，风铃广场传来行李落地的声音',
        audience: ['player', 'zhou'],
      })
      this.#wakeFrom = { ...stations.square }
      this.#signalWho = 'zhou'
      await this.hear()
    }
    for (const who of npcs) this.decide(this.residents[who])
  }
  private async hear() {
    const heard = await this.world.wakeups()
    this.stats.attention += heard.length
    if (this.#wakeFrom && this.#signalWho && heard.includes(this.#signalWho)) {
      const who = this.#signalWho,
        r = this.residents[who]
      if (!this.world.current.held(who) || this.tide < sailing - 18) r.seek(this.#wakeFrom, this.now)
    }
    this.#wakeFrom = undefined
    this.#signalWho = undefined
    if (this.world.current.board.bell > this.#lastBell) {
      this.#lastBell = this.world.current.board.bell
      for (const who of npcs) {
        const r = this.residents[who]
        if (!this.world.current.held(who) && !r.intention) r.seek(stations.square, this.now)
      }
    }
    if (heard.includes('lin') && !this.world.current.board.lit && this.tide < sailing) {
      const keeper = this.residents.lin
      if (this.tide >= dusk && this.day % 2 === 1 && this.#tideNotified !== this.day) {
        this.#tideNotified = this.day
        keeper.inspectTowerUntil = this.now + 22
        keeper.missingUntil = 0
        keeper.pauseUntil = this.now
        this.ask({ who: 'lin', reason: 'storm' })
      }
    }
  }
  private ask(source: Encounter) {
    const r = this.residents[source.who]
    return this.minds.ask(this.world, source, this.neighbors(source.who), r.job.label, this.bodies[source.who])
  }
  private talkTogether(a: Npc, b: Npc) {
    // The model runs in wall time. Allow eight real seconds even at 3x
    // without suspending the island clock or the remaining residents.
    const until = this.now + Math.max(12, 8 * this.speed)
    this.residents[a].pause(until, '与' + this.world.names[b] + '交谈', b)
    this.residents[b].pause(until, '与' + this.world.names[a] + '交谈', a)
    this.decide(this.residents[a])
    this.decide(this.residents[b])
  }
  private endConversation(r: Resident) {
    if (!r.conversationWith) return
    const other = this.residents[r.conversationWith]
    r.conversationWith = undefined
    r.pauseUntil = this.now
    if (other.conversationWith !== r.who) return
    other.conversationWith = undefined
    other.pauseUntil = this.now
  }
  private async apply(reply: Reply) {
    const {
      choice,
      source: { who, other, reason },
    } = reply
    const r = this.residents[who]
    if (reason === 'neighbor' || reason === 'reply') this.endConversation(r)
    const stale =
      reply.day !== this.day ||
      this.now - reply.time > 30 ||
      this.world.revoked(reply.evidence) ||
      (choice === 'give' && (reply.hand !== this.world.current.held(who) || !other || this.world.current.held(other)))
    const connected = other !== undefined && near(this.bodies[who], this.bodies[other])
    if (stale || (other && !connected)) {
      this.minds.discarded++
      if (!this.minds.pending.has(who)) r.pauseUntil = this.now
      if (reason === 'chat') this.hint('你们已走散，这次谈话没有继续')
      return
    }
    if (choice === 'give') {
      if (!other || !reply.hand || !(await this.world.give(who, other, reply.hand, reply.speech))) {
        this.minds.discarded++
        return
      }
      this.stats.exchanges++
    } else if (reply.speech && (!other || !(await this.world.speak(who, other, reply.speech)))) {
      this.minds.discarded++
      return
    }
    if (reply.speech) this.stats.spoken++
    this.stats.applied++
    r.searchUntil = 0
    r.pause(this.now + (reason === 'meeting' ? 4 : reply.speech ? 2 : 0.2), '交谈')
    r.intention = undefined
    if (choice === 'seek' || choice === 'follow') {
      r.seek(r.lastSeen ?? stations.square, this.now)
      r.intention = { choice, until: this.now + 24 }
    } else if (choice !== 'own' && choice !== 'give') {
      r.intention = { choice, until: this.now + (choice === 'wait' ? 18 : 32) }
      if (choice === 'light' || choice === 'fruit') r.missingUntil = 0
    }
    // A meeting can prompt one response from the other resident, using only
    // their own view. A reply can't start another automatic conversation.
    if (
      reply.speech &&
      reason === 'neighbor' &&
      other &&
      other !== 'player' &&
      this.residents[other].listeningUntil <= this.now
    ) {
      if (this.ask({ who: other, reason: 'reply', other: who })) this.talkTogether(who, other)
    }
    this.decide(r)
  }
  private onArrive(who: Npc) {
    const r = this.residents[who]
    if (r.job.kind === 'visit' && this.world.current.place(who) === r.job.place && r.workingSince === undefined) {
      r.workingSince = this.now
      this.bodies[who].face(point(stations[r.job.place].x, stations[r.job.place].z + 1.7))
    }
  }
  private decide(r: Resident) {
    if (r.pauseUntil <= this.now) r.conversationWith = undefined
    if (r.intention && r.intention.until <= this.now) r.intention = undefined
    const body = this.bodies[r.who]
    if (near(body, this.player, 11)) {
      r.lastSeen = point(this.player.x, this.player.z)
      if (r.searchUntil > this.now) r.trail = r.lastSeen
    }
    const job = behavior(r, this.world, this.now)
    if (tag(job) !== tag(r.job)) {
      body.path = []
      r.workingSince = undefined
      r.visitSpot = undefined
    }
    r.job = job
    if (job.kind === 'visit') {
      // Distinct working spots keep the townsfolk legible at the same counter.
      const p = stations[job.place]
      const dx = r.who === 'lin' ? -0.86 : r.who === 'mai' ? 0.8 : 0
      r.visitSpot ??= point(p.x + dx, p.z + (r.who === 'zhou' ? -0.72 : 0))
      if (distance(body, r.visitSpot) > 0.15) body.go(r.visitSpot)
      else this.onArrive(r.who)
    } else if (job.kind === 'search') {
      if (near(body, this.player, 1.75)) {
        body.path = []
        body.face(this.player)
      } else if (distance(body, job.target) < 0.6) {
        const search: Place[] = ['square', 'tea', 'pier', 'works', 'garden', 'tower']
        r.trail = stations[search[r.trailIndex++ % search.length]!]
      } else body.go(job.target)
    }
  }
  private async arriveAtPlayer(r: Resident) {
    if (r.intention?.choice === 'follow') return
    const who = r.who
    this.bodies[who].face(this.player)
    if (!this.player.moving) this.player.face(this.bodies[who])
    r.searchUntil = 0
    r.pause(this.now + 7, '打招呼')
    this.stats.meetings++
    // Finding the player must not take focus from a conversation already in progress.
    if (!this.#focus || !near(this.player, this.bodies[this.#focus])) this.#focus = who
    await this.world.notice({
      actor: who,
      kind: 'meet',
      audience: ['player', who],
      text: this.world.names[who] + '找到了你，停下脚步',
    })
    if (r.searchingForTool && this.minds.pending.has(who)) this.minds.cancel(who)
    const chatting = this.ask({ who, reason: 'meeting', other: 'player' })
    if (chatting) r.pause(this.now + Math.max(16, 8 * this.speed), '与你交谈')
    this.decide(r)
  }
  private async work(r: Resident) {
    const { who, job } = r,
      body = this.bodies[who]
    if (job.kind === 'search' && near(body, this.player, 1.75)) {
      await this.arriveAtPlayer(r)
      return
    }
    if (job.kind !== 'visit' || r.workingSince === undefined || stationAt(body) !== job.place) return
    const time = this.now - r.workingSince
    const span =
      job.work === 'walk' ? 5 : job.work === 'rest' ? 4 : job.work === 'watch' ? 8 : job.work === 'fruit' ? 3.5 : 3
    if (time < span) return
    r.workingSince = undefined
    const { place, work } = job
    const action = actionFor(this.world.current, who, place, this.now)
    const permitted =
      work === 'light'
        ? place === 'works'
          ? 'take'
          : 'light'
        : work === 'fruit'
          ? place === 'garden'
            ? 'take'
            : 'unload'
          : work === 'rest'
            ? 'tea'
            : undefined
    if (permitted && action === permitted) {
      const accepted = await this.world.act(who, place, action, [who, ...this.neighbors(who)])
      if (accepted) {
        if (action === 'light') r.inspectTowerUntil = 0
        if (action === 'light' || action === 'unload') r.intention = undefined
        r.pause(this.now + 1, action === 'tea' ? '喝茶歇脚' : '收好工具')
      }
    } else if (permitted) {
      // Empty counter: use the last sighting or search plausible stops, with a
      // cooldown. The controller has no access to the other bodies' inventories.
      r.missingUntil = this.now + 22
      r.inspectTowerUntil = 0
      if (work === 'light' || work === 'fruit') {
        await this.world.notice({
          actor: who,
          audience: [who],
          text: this.world.labels[place] + '没有可取的' + (work === 'light' ? '灯芯匣' : '香橘筐'),
          kind: 'work',
        })
        if (!r.searchingForTool) {
          r.searchingForTool = true
          r.seek(r.lastSeen ?? stations.square, this.now)
          if (!near(body, this.player)) this.ask({ who, reason: 'missing' })
        }
      }
    }
    if (work === 'walk' || work === 'rest' || work === 'watch') {
      r.visited++
      r.pause(this.now + 3, work === 'rest' ? '歇脚' : '看海')
      if (r.intention?.choice.startsWith('go-')) r.intention = undefined
    }
    this.decide(r)
  }
  private async second() {
    const arrived: Partial<Record<Npc, Place>> = {}
    for (const who of npcs) {
      const { job, visitSpot } = this.residents[who]
      if (job.kind === 'visit' && visitSpot && distance(this.bodies[who], visitSpot) < 0.2) arrived[who] = job.place
    }
    await this.world.tick(Math.round(this.now), arrived)
    if (this.tide === 0) {
      for (const who of npcs) {
        const r = this.residents[who]
        this.minds.cancel(who)
        r.inspectTowerUntil = 0
        r.searchingForTool = false
        r.pauseUntil = this.now
        r.missingUntil = 0
        r.intention = undefined
        r.searchUntil = 0
      }
      const r = this.residents.zhou
      r.seek(r.lastSeen ?? stations.square, this.now)
    }
    const station = stationAt(this.player)
    if (station) await this.world.move('player', station)
    await this.hear()
    for (const who of npcs) {
      const r = this.residents[who]
      this.decide(r)
      if (this.#lastNeighborDay === this.day || this.tide < 24 || r.job.kind !== 'visit') continue
      const other = this.neighbors(who).find(
        (id): id is Npc => id !== 'player' && this.residents[id].job.kind === 'visit' && !this.minds.pending.has(id),
      )
      if (other && this.ask({ who, reason: 'neighbor', other })) {
        this.#lastNeighborDay = this.day
        this.bodies[who].face(this.bodies[other])
        this.bodies[other].face(this.bodies[who])
        this.talkTogether(who, other)
      }
    }
  }
  // One 50 ms step, also used by deterministic headless playtests.
  async advance() {
    if (this.speed === 0) return
    this.#steps++
    for (const { who, reason, other } of this.minds.failures.splice(0)) {
      if (!this.minds.pending.has(who)) {
        const r = this.residents[who]
        if (reason === 'meeting') r.pause(this.now + 4, '打招呼')
        else r.pauseUntil = this.now
      }
      if (other === 'player') this.hint('本次没有收到模型回复，岛上的活动继续', 4)
      if (reason === 'neighbor' || reason === 'reply') this.endConversation(this.residents[who])
    }
    for (const reply of this.minds.ready.splice(0)) await this.apply(reply)
    if (this.#approach) {
      const person = this.bodies[this.#approach]
      if (near(this.player, person, 1.95)) {
        this.#focus = this.#approach
        this.#approach = undefined
        this.player.path = []
        this.player.face(person)
      } else if (!this.player.path.length || this.#steps % 4 === 0) this.player.go(person)
    }
    const steer = this.#steer
    if (this.now < this.#steerUntil && (steer.x || steer.z)) {
      this.player.steer(steer.x, steer.z, step * (steer.run ? 7.6 : 4.65))
    } else this.player.step(step * 5.5)
    for (const who of npcs) {
      const r = this.residents[who]
      if (this.#steps % 4 === 0) this.decide(r)
      const body = this.bodies[who]
      body.step(step * (who === 'zhou' ? 2.85 : who === 'mai' ? 2.45 : 2.18))
    }
    if (this.#steps % 20 === 0) await this.second()
    if (this.#steps % 4 === 0) for (const who of npcs) await this.work(this.residents[who])
  }
  async input(c: Command) {
    if (c.op === 'speed') {
      if (c.x === 0 || c.x === 1 || c.x === 3) {
        this.speed = c.x
        this.#steerUntil = 0
      }
      return
    }
    if (!this.speed) return
    if (c.op === 'approach') {
      const target = npcs.find(id => id === c.target)
      if (!target) return
      this.#approach = target
      this.#steerUntil = 0
      this.player.path = []
      return
    }
    if (c.op === 'walk' || c.op === 'steer') {
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) return
      const p = point(c.x!, c.z!)
      if (c.op === 'walk') {
        this.#approach = undefined
        this.#steerUntil = 0
        if (walkable(p)) this.player.go(p)
        else this.hint('这里走不过去')
      } else {
        if (Math.abs(p.x) > 1.01 || Math.abs(p.z) > 1.01) return
        if (p.x || p.z) this.#approach = undefined
        this.#steer = { ...p, run: !!c.run }
        this.#steerUntil = this.now + 0.8
      }
      return
    }
    if (c.op === 'stop') {
      this.#approach = undefined
      this.#steerUntil = 0
      this.player.path = []
      return
    }
    if (c.op === 'whistle') {
      if (this.now - this.#whistleAt < 9) {
        this.hint('等哨声散去再试')
        return
      }
      const who = [...npcs].sort(
        (a, b) => distance(this.player, this.bodies[a]) - distance(this.player, this.bodies[b]),
      )[0]!
      await this.world.notice({
        actor: 'player',
        kind: 'signal',
        text: '旅人吹哨，' + this.world.names[who] + '听到了',
        audience: ['player', who],
      })
      this.#whistleAt = this.now
      this.#wakeFrom = point(this.player.x, this.player.z)
      this.#signalWho = who
      await this.hear()
      return
    }
    if (c.op === 'use') {
      const place = stationAt(this.player)
      if (!place) {
        this.hint('靠近地面的圆圈再互动')
        return
      }
      const action = actionFor(this.world.current, 'player', place, this.now)
      if (!action || (action === 'tea' && this.now - this.#lastDrank < 6)) {
        this.hint(this.stationHint(place))
        return
      }
      await this.world.move('player', place)
      if (await this.world.act('player', place, action, ['player', ...this.neighbors('player')])) {
        if (action === 'tea') this.#lastDrank = this.now
        await this.hear()
      }
      return
    }
    const target = npcs.find(id => id === c.target)
    if (!target || !near(this.player, this.bodies[target])) {
      this.hint('走到想交谈的人身旁')
      return
    }
    const r = this.residents[target]
    this.#focus = target
    if (c.op === 'hail') {
      this.#approach = undefined
      this.player.path = []
      this.player.face(this.bodies[target])
      this.bodies[target].face(this.player)
      r.listeningUntil = this.now + 45
    } else if (c.op === 'bye') {
      r.listeningUntil = 0
      if (!this.minds.pending.has(target)) r.pauseUntil = this.now
    } else if (c.op === 'chat' && typeof c.text === 'string') {
      r.listeningUntil = 0
      const text = c.text.trim()
      if (!text || text.length > 160 || this.now - this.#saidAt < 0.5) return
      if (!(await this.world.speak('player', target, text))) return
      this.#saidAt = this.now
      this.endConversation(r)
      this.minds.cancel(target)
      r.searchUntil = 0
      if (this.ask({ who: target, reason: 'chat', other: 'player' })) r.pause(this.now + 16, '听你说话')
      else {
        r.pause(this.now + 2, '点头致意')
        this.hint('当前仅运行本地行为，未请求模型')
      }
    } else if (c.op === 'give') {
      const hand = this.world.current.held('player')
      if (!hand || !(await this.world.give('player', target, hand))) {
        this.hint(hand ? '对方手里已有东西' : '手里没有可交给对方的物品')
        return
      }
      this.stats.exchanges++
      this.endConversation(r)
      this.minds.cancel(target)
      r.searchUntil = 0
      r.missingUntil = 0
      r.pause(this.now + 2, '接过' + itemName(hand))
      if (this.ask({ who: target, other: 'player', reason: 'gift' })) r.pause(this.now + 6, '接过' + itemName(hand))
    }
    this.decide(r)
  }
  private stationHint(p: Place) {
    const f = this.world.current
    const action = actionFor(f, 'player', p, this.now)
    if (action === 'take') return '拿起' + itemName(f.at(p)[0]!)
    if (action === 'tea' && this.now - this.#lastDrank < 6) return '茶还热着'
    if (action) return labels[action]
    if (f.held('player') && ['works', 'garden'].includes(p)) return '先腾出双手'
    return {
      works: '灯芯匣已被取走',
      garden: '香橘已采完',
      pier: this.tide >= sailing ? '今日收货已结束' : '把香橘筐送到这里',
      square: '钟声还在回荡',
      tea: '喝茶',
      tower: f.board.lit ? '航灯已亮' : '需要木工坊的灯芯匣',
    }[p]
  }
  layout() {
    return {
      obstacles,
      places: places.map(id => ({ id, name: this.world.labels[id], ...stations[id] })),
      dayLength,
      sailing,
      dockedUntil,
    }
  }
  frame() {
    const { world, minds } = this
    const f = world.current
    const place = stationAt(this.player)
    const path = this.player.path.at(-1)
    const bodies = people.map(id => {
      const r = id === 'player' ? undefined : this.residents[id]
      const body = this.bodies[id],
        item = f.held(id),
        speech = this.#speech.get(id)
      let task = r?.job.label ?? ''
      if (r?.workingSince !== undefined && r.job.kind === 'visit') {
        task =
          r.job.work === 'walk'
            ? '驻足看看'
            : r.job.work === 'watch'
              ? '等船'
              : {
                  works: '整理工具',
                  tower: '检查航灯',
                  pier: '清点货物',
                  tea: '喝茶',
                  garden: '采摘香橘',
                  square: '看风向标',
                }[r.job.place]
      }
      return {
        id,
        name: world.names[id],
        x: round(body.x),
        z: round(body.z),
        yaw: Math.round(body.yaw),
        moving: body.moving,
        canTalk: id !== 'player' && near(this.player, body),
        task,
        working: r?.workingSince !== undefined,
        thinking: id !== 'player' && (minds.pending.has(id) || minds.ready.some(reply => reply.source.who === id)),
        item: item ? itemName(item) : '',
        speech: speech && speech.until > this.now ? speech.text : '',
      }
    })
    return {
      time: round(this.now),
      day: this.day + 1,
      tide: round(this.tide),
      speed: this.speed,
      bodies,
      log: this.log.slice(-14),
      ...f.board,
      cargo: f.cargo,
      fruit: f.at('garden').length,
      wick: f.at('works').length > 0,
      wickAtTower: f.at('tower').length > 0,
      hint: this.#hintUntil > this.now ? this.#lastHint : '',
      toast: this.#celebrateUntil > this.now ? (this.log.findLast(l => l.kind === 'ship')?.text ?? '') : '',
      station: place ? world.labels[place] : '',
      action: place ? this.stationHint(place) : '',
      focus: this.focus ?? '',
      hasPath: !!path,
      tx: path?.x ?? 0,
      tz: path?.z ?? 0,
      whistle: Math.max(0, Math.ceil(this.#whistleAt + 9 - this.now)),
      model: minds.mode,
      calls: minds.calls,
      automatic: minds.automatic,
      ok: minds.succeeded,
      failed: minds.failed,
      cancelled: minds.cancelled,
      discarded: minds.discarded,
      limit: modelLimit,
      latency: minds.lastLatency,
      habits: world.clock.stats.habitCommits,
      ...this.stats,
    }
  }
  #closed = false
  async close() {
    if (this.#closed) return
    this.#closed = true
    this.minds.close()
    await this.world.close()
  }
}
