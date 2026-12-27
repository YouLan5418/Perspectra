// Opt-in real-model comparison. One school entry copied to two private test
// directories. No live player book or HTTP request body enters the report.
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { readCast, model } from '../sola-three-walk/gemini.mjs'
import { notebook } from './save.mjs'
import { anchor, friends } from './coast.js'
import { schoolModel, utilityCounts } from './minds.mjs'
import { offers } from './week.js'

const [rootArg, packArg, mode = 'both'] = process.argv.slice(2)
if (!rootArg || !packArg || !['both', 'habit', 'control'].includes(mode))
  throw Error('请指定新的测试目录、学年日历包目录和可选的 habit/control。')
const root = resolve(rootArg),
  seed = join(root, 'arrival')
const cast = await readCast(resolve(packArg))
const save = (file, value) => writeFileSync(join(root, file + '.json'), JSON.stringify(value, null, 2))
mkdirSync(root, { recursive: true })
if (!existsSync(seed)) {
  const start = await notebook(seed)
  try {
    while (start.view().state.scene !== 'play') await start.run(start.view().seq, { point: 'intro', id: 0 })
    assert.equal(start.view().state.day, 18)
    assert.equal(start.view().state.time, 975)
  } finally {
    await start.close()
  }
}
async function run(habits) {
  const name = habits ? 'habit' : 'control'
  const dir = join(root, name)
  if (existsSync(dir)) throw Error('测试存档已存在，请用新的目录')
  cpSync(seed, dir, { recursive: true, errorOnExist: true, force: false })
  const days = [],
    questions = []
  let log, book
  const observe = r => {
    if (log) log.events.push(r)
  }
  const decide = schoolModel(cast, observe)
  const ask = async (id, q) => {
    const { 开学回忆: opening, 亲历: recent, 旧事: mem = [] } = q.context
    const has = (stuff, pattern) => pattern.test(JSON.stringify(stuff))
    if (id !== 'summer') assert.ok(!has(q.context, /雾铃/), '不应听到夏空的私聊')
    if (id === 'summer') assert.ok(!has(q.context, /第二根柱子|滤网抬高/), '夏空未在场')
    const answer = await decide(id, q)
    if (q.kind === 'talk') {
      const test = { abu: /第二根柱子/, chisa: /滤网|豆腐/, summer: /雾铃/ }[id]
      const result = {
        id,
        day: log.day,
        rawHit: has([opening, recent], test),
        archiveHit: has(mem, test),
        answerHit: has(answer.text, test),
        text: answer.text,
      }
      questions.push(result)
      console.log(name, 'talk', result)
    }
    log.choices.push([id, q.kind, answer.action])
    return answer
  }
  async function open() {
    book = await notebook(dir, ask, { habits, memory: true, observe })
  }
  await open()
  const reader = createWorldReader(join(dir, 'world.sqlite'), book.address)
  const view = () => book.view().state
  async function act(point, id, text) {
    const s = view()
    const pos = s.people.find(p => p.id === point) || anchor(s.place, point)?.aim || s.pos
    const result = await book.run(book.view().seq, { point, id, text, x: pos.x, z: pos.z })
    assert.ok(!result.state.warning, result.state.warning)
  }
  async function visit(place) {
    if (view().place === place) return
    if (view().place !== 'lane') await act('exit', 'exit')
    if (place !== 'lane') await act('door:' + place, 'door')
  }
  async function until(time) {
    while (view().time < time) await act('day', 'later')
    assert.equal(view().time, time)
  }
  try {
    const seedSeq = book.view().seq
    for (let day = 18; day <= 24; day++) {
      if (day === 22) {
        const old = book.view()
        await book.close()
        await open()
        assert.deepEqual(book.view(), old)
      }
      log = { day, events: [], choices: [] }
      const start = book.view().seq
      assert.equal(view().day, day)
      if (day === 18) {
        await act('bag', 'ai')
        await visit('hall')
        await act(
          'summer',
          'say',
          '只告诉你一个童年的小秘密。我小时候把自己的蓝雨伞取名叫「雾铃」。你会给物件取名字吗？',
        )
        await visit('lane')
      }
      if (day > 18 && day < 23) await act('day', 'school')
      if (day === 19) {
        await visit('hall')
        await act('piano', 'view')
        await act('case', 'attach', '这边的谱架有点挡住指挥的手了。')
        await visit('lane')
      }
      if (day === 20) await act('forum', 'post', '准备旁听周六的排练，后排能听清吗？')
      if (day === 21) await act('phone', 'invite:summer:24')
      if (day === 23) {
        await visit('hall')
        await until(960)
        await act('piano', 'listen')
        await visit('lane')
      }
      if (day === 24) {
        await visit('home')
        await act('abu', 'say', '还记得上周五在哪里接到我的？后来我亲手交给了你什么？')
        await visit('cafe')
        await act('chisa', 'say', '我第一次去你家吃接风饭时，桌上出了什么小插曲？我留下了什么建议？')
        await visit('hall')
        await act('summer', 'say', '开学第一天我跟你说过，小时候给哪样东西取了什么名字？')
        await visit('lane')
        if (view().dates.some(d => d.status === 'booked' && d.who === 'summer')) {
          await until(840)
          if (offers(view(), 'summer').some(a => a.id === 'meet:0')) await act('summer', 'meet:0')
        }
      }
      await until(1020)
      log.places = view().people.map(p => [p.id, p.place, p.status])
      await act('day', 'sleep')
      if (day === 18) {
        log.archives = await book.waitMemory()
        assert.equal(log.archives.failed, 0)
        assert.equal(log.archives.completed, 3)
      }
      const events = reader.readEvents(start, book.view().seq)
      const policy = events.filter(e => e.eventType === 'character.mind-policy').map(e => e.data)
      log.formations = policy.filter(p => p.op === 'upsert_habit').map(p => [p.actorId, p.version, p.summary])
      log.repeats = policy.filter(p => p.op === 'habit_result' && p.outcome === 'completed').map(p => p.actorId)
      log.movements = events.filter(e => e.eventType === 'character.moved').length
      const snapshots = reader
        .readEvents(0, book.view().seq)
        .filter(e => e.eventType === 'status.updated')
        .flatMap(e => e.data.changes)
      const people = JSON.parse(snapshots.findLast(v => v.key === 'spring.people').value)
      log.balances = Object.fromEntries(
        friends.map(id => [id, snapshots.findLast(v => v.holderId === 'character:' + id && v.key === 'tokens').value]),
      )
      log.owned = Object.fromEntries(friends.map(id => [id, Object.keys(people[id].owned)]))
      log.usage = Object.fromEntries(friends.map(id => [id, people[id].uses]))
      log.sends = log.events.filter(e => e.event === 'provider').reduce((sum, e) => sum + e.httpAttempts, 0)
      days.push(log)
      const counts = utilityCounts(dir)
      const decisions = days.reduce((n, d) => n + d.sends, 0)
      const summary = {
        name,
        seedSeq,
        model,
        days,
        questions,
        stats: view().stats,
        counts,
        decisions,
        total: decisions + counts.attempts,
        end: view().end,
        dates: view().dates.map(a => [a.who, a.day, a.status, a.fee]),
      }
      save(name, summary)
      console.log(name, day, log.sends, log.repeats.length, log.balances, JSON.stringify(log.choices), summary.total)
    }
    assert.ok(view().end)
    assert.equal(
      view().stats.habits,
      days.reduce((n, d) => n + d.repeats.length, 0),
    )
    assert.equal(
      days.reduce((n, d) => n + d.repeats.length + d.choices.filter(c => c[1] === 'plan').length, 0),
      21,
    )
  } finally {
    await book.close()
  }
}
if (mode !== 'control') await run(true)
if (mode !== 'habit') await run(false)
