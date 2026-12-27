// Real-model idle player benchmark. The only inputs after school entry are
// the AI switch and neutral clock advances. Never open a player's own book.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { readCast, model } from '../sola-three-walk/gemini.mjs'
import { notebook } from './save.mjs'
import { schoolModel, utilityCounts } from './minds.mjs'
import { friends } from './coast.js'

const [out, pack, arm = 'expanded'] = process.argv.slice(2)
if (!out || !pack || !['baseline', 'expanded', 'repeat'].includes(arm))
  throw Error('指定独立测试目录、日历包目录及 baseline 或 expanded')
const root = resolve(out),
  seed = join(root, 'monday'),
  dir = join(root, arm)
if (existsSync(dir)) throw Error('请换用新目录，不能覆盖已有实验')
mkdirSync(root, { recursive: true })
if (!existsSync(seed)) {
  const start = await notebook(seed)
  try {
    for (const id of [-1, 0]) await start.run(start.view().seq, { point: 'intro', id })
    assert.equal(start.view().state.scene, 'play')
    assert.equal(start.view().state.time, 975)
  } finally {
    await start.close()
  }
}
cpSync(seed, dir, { recursive: true, errorOnExist: true, force: false })
const cast = await readCast(resolve(pack))
let book, day
const days = []
const observe = r => {
  if (day) day.events.push(r)
}
const modelAsk = schoolModel(cast, observe)
const ask = async (id, q) => {
  const answer = await modelAsk(id, q).catch(e => {
    console.error('provider failure', day.day, id, q.kind, e.name, e.code, day.events.at(-1))
    throw e
  })
  day.decisions.push({ id, kind: q.kind, ...answer })
  return answer
}
async function open() {
  book = await notebook(dir, ask, { memory: true, life: arm !== 'baseline', observe })
}
await open()
const reader = createWorldReader(join(dir, 'world.sqlite'), book.address)
const state = () => book.view().state
async function tick(point, id) {
  const { seq, state: s } = book.view()
  const next = await book.run(seq, { point, id, ...s.pos })
  if (next.state.warning)
    console.error(
      'incomplete',
      day.day,
      day.events.at(-1),
      day.decisions.map(x => [x.id, x.kind, x.action]),
    )
  assert.ok(!next.state.warning, next.state.warning)
  assert.equal(next.state.ai, true)
}
const origin = book.view().seq
let reloaded = false
try {
  for (let date = 18; date <= 24; date++) {
    if (date === 22) {
      const before = book.view()
      await book.close()
      await open()
      assert.deepEqual(book.view(), before)
      reloaded = true
    }
    assert.equal(state().day, date)
    const from = book.view().seq
    const prev = utilityCounts(dir)
    day = { day: date, decisions: [], events: [] }
    if (date === 18) await tick('bag', 'ai')
    for (const [key, time] of [
      ['afternoon', 1020],
      ['evening', 1110],
    ]) {
      if (key === 'afternoon' && date > 18 && date < 23) await tick('day', 'school')
      while (state().time < time) await tick('day', 'later')
      assert.equal(state().time, time)
      day[key] = state().people.map(p => [p.id, p.place, p.status])
    }
    await tick('day', 'sleep')
    const bg = await book.waitMemory()
    if (date === 18) {
      assert.equal(bg.completed, 3)
      assert.equal(bg.failed, 0)
    }
    const end = book.view().seq
    const hist = reader
      .readEvents(0, end)
      .filter(e => e.eventType === 'status.updated')
      .flatMap(e => e.data.changes)
    const people = JSON.parse(hist.findLast(c => c.key === 'spring.people').value)
    const at = reader.readEvents(from, end)
    const policy = at.filter(e => e.eventType === 'character.mind-policy').map(e => e.data)
    day.repeats = policy
      .filter(d => d.op === 'habit_result' && d.outcome === 'completed')
      .map(x => [x.actorId, x.habitId])
    day.formed = policy.filter(d => d.op === 'upsert_habit').map(x => [x.actorId, x.habitId, x.summary])
    day.actors = {}
    for (const id of friends) {
      const p = people[id]
      const token = hist.findLast(c => c.holderId === 'character:' + id && c.key === 'tokens').value
      const personal = hist.findLast(c => c.holderId === 'character:' + id && c.key === 'life')
      const life = personal ? JSON.parse(personal.value) : p.life
      day.actors[id] = {
        money: token,
        owned: p.owned,
        ledger: p.ledger.filter(l => l.day === date),
        wish: p.wish,
        goal: life?.goal,
        actions: life?.log?.filter(l => l.day === date),
        ties: life?.ties,
      }
      assert.equal(token, { abu: 60, chisa: 42, summer: 30 }[id] + p.ledger.reduce((v, r) => v + r.delta, 0))
      assert.ok(token >= 0)
    }
    day.requests = day.events.filter(e => e.event === 'provider').reduce((n, r) => n + r.httpAttempts, 0)
    day.memory = utilityCounts(dir).attempts - prev.attempts
    day.forum = state().posts.filter(p => p.day === date)
    assert.equal(state().money, 50)
    assert.deepEqual(state().bag, { ticket: 1, key: 1, card: 1 })
    assert.ok(Object.values(state().messages).every(a => !a.length) && !state().dates.length)
    days.push(day)
    const requests = days.reduce((n, d) => n + d.requests, 0)
    const memory = utilityCounts(dir)
    const result = {
      arm,
      model,
      origin,
      end: state().end,
      reloaded,
      requests,
      memory,
      total: requests + memory.attempts,
      stats: state().stats,
      byKind: {},
      days,
    }
    for (const d of days) for (const { kind } of d.decisions) result.byKind[kind] = (result.byKind[kind] || 0) + 1
    writeFileSync(join(root, arm + '.json'), JSON.stringify(result, null, 2))
    console.log(
      arm,
      date,
      'calls',
      day.requests,
      day.memory,
      'habit',
      day.repeats.length,
      'total',
      result.total,
      day.decisions.map(r => [r.id, r.kind, r.action]),
    )
  }
  assert.ok(state().end)
  assert.equal(state().stats.habits, days.flatMap(d => d.repeats).length)
  assert.equal(state().stats.misses, 0)
  assert.equal(
    state().stats.calls,
    days.reduce((n, d) => n + d.requests, 0),
  )
  assert.equal(utilityCounts(dir).failures, 0)
} finally {
  await book.close()
}
