import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { step, begin, visible, offers } from './week.js'
import { stages, anchor, port } from './coast.js'
import { notebook } from './save.mjs'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { compileWalk } from '../sola-three-walk/world.mjs'
import { doActivity } from './social.js'
import { payWeek } from './people.js'
import { readOpeningSlip } from './arrival.js'

function play(initial = begin(), ask) {
  let s = initial
  return {
    get s() {
      return s
    },
    async go(point, id, extra = {}) {
      const spot = s.people[point] || anchor(s.place, point)?.aim || s.pos
      const cmd = { point, id, x: spot.x, z: spot.z, ...extra }
      s = (await step(s, cmd, ask)).s
      payWeek(s)
      if (s.scene === 'play') readOpeningSlip(s)
      return s
    },
    async sequence(...cmds) {
      for (const cmd of cmds) {
        if (typeof cmd === 'number') await this.go('intro', cmd)
        else {
          const [point, id] = cmd.split('/')
          await this.go(point, id || 'door')
        }
      }
    },
  }
}
test('快读只保留亲历，家用款和个人钱包隔离', async () => {
  const a = play()
  await a.sequence(-1, 0)
  assert.deepEqual(a.s.bag, { ticket: 1, key: 1, card: 1 })
  assert.deepEqual(a.s.opening, {})
  assert.deepEqual(a.s.people.abu.memory, ['3/18 16:15 当周生活费到账 40 枚。'])
  for (const end of [
    [-1, 0],
    [0, 0, 0, 0],
  ]) {
    const b = play()
    await b.sequence(0, 0, 0, 0, 0, 0, 0, 0, 0, ...end)
    assert.equal(b.s.bag.cookie, end[0] === -1 ? 1 : undefined)
    assert.equal(b.s.fund, 0)
    assert.equal(b.s.money, 50)
    assert.equal(b.s.scene, 'play')
    assert.equal(b.s.time, 975)
    assert.equal(b.s.display.ticket, '窗边')
  }
})
test('所有新增点、门和原场景交互均可达', () => {
  for (const [name, stage] of Object.entries(stages)) {
    const from = name === 'lane' ? port : { x: 0, z: 3.44 }
    for (const p of stage.spots) {
      const path = stage.floor.route(from, p.aim)
      assert.ok(path.length && Math.hypot(p.x - path.at(-1).x, p.z - path.at(-1).z) <= p.reach, p.id)
    }
  }
})
test('独处一周，短班与练琴互斥，攒够购入后按新日常使用，私账不进玩家视图', async () => {
  const p = play()
  await p.sequence(-1, 0, 'day/later')
  assert.equal(p.s.people.summer.status, '外联短班')
  assert.equal(p.s.people.summer.money, 60)
  assert.equal(p.s.people.chisa.status, '调试送餐宝')
  assert.equal(p.s.people.abu.status, '照料屋子')
  for (let i = 0; i < 7; i++) await p.go('day', 'sleep')
  assert.equal(p.s.end, true)
  assert.deepEqual(
    p.s.people.summer.ledger.map(r => r.delta),
    [30, 18, -62],
  )
  assert.equal(p.s.people.summer.routine, null)
  assert.ok(p.s.people.summer.uses > 0)
  assert.equal(p.s.money, 50)
  assert.equal(p.s.stats.calls, 0)
  for (const who of visible(p.s).people) assert.ok(!('memory' in who || 'money' in who || 'owned' in who))
})
test('玩家买到最后一本谱集，同伴次日检查价签后不再为它接班', async () => {
  const p = play()
  await p.sequence(-1, 0, 'shift/shift', 'shop/buy:score', 'day/sleep', 'day/sleep', 'day/sleep')
  assert.equal(p.s.money, 6)
  assert.equal(p.s.bag.score, 1)
  assert.deepEqual(
    p.s.people.summer.ledger.map(r => r.delta),
    [30, 18],
  )
  assert.equal(p.s.people.summer.routine, null)
  await assert.rejects(p.go('shop', 'buy:score'))
})
test('七日经营、论坛、琴盒实物、转场、邀约和实际到场', async () => {
  const p = play()
  await p.sequence(-1, 0, 'shop/four:herbSeed', 'field/full:herb', 'shift/shift')
  assert.equal(p.s.money, 44)
  await assert.rejects(p.go('shift', 'shift'), /结清/)
  await p.sequence('day/sleep')
  assert.ok(p.s.plots.every(x => x.age === 1 && x.wet))
  await p.sequence('day/school')
  await p.go('jetty', 'fish', { pool: 'near', pull: 'hit' })
  await p.sequence('door:cafe', 'drink/sell:jack')
  assert.equal(p.s.money, 56)
  await assert.rejects(p.go('drink', 'sell:jack'))
  await p.sequence(
    'day/sleep',
    'exit/exit',
    'field/harvest',
    'day/school',
    'door:cafe',
    'drink/sell:herb',
    'drink/sell:herb',
    'drink/mix:soda',
    'cake/taste:soda',
  )
  assert.deepEqual([p.s.money, p.s.bag.herb, p.s.bag.soda], [72, 1, 1])
  await p.go('cake', 'feedback', { text: '气泡再细一点' })
  await p.sequence('exit/exit', 'door:hall', 'piano/view')
  await p.go('case', 'attach', { text: '第二排左边' })
  assert.ok(!p.s.follow)
  await p.go('forum', 'read')
  await p.go('forum', 'sketch', { text: '画下来了。' })
  await assert.rejects(p.go('forum', 'post', { text: '重复' }))
  await p.sequence('day/evening')
  assert.equal(p.s.seat, '侧过的谱架')
  assert.ok(p.s.notes[0].seen && p.s.follow)
  assert.equal(p.s.tested, 1)
  assert.equal(p.s.posts.at(-1).author, '夏空 · 听位记录')
  await p.sequence('day/sleep', 'day/school', 'shop/buy:frame', 'door:home', 'radio/place:frame')
  assert.equal(p.s.money, 27)
  assert.ok(p.s.display.frame)
  await p.sequence('day/sleep', 'day/school', 'phone/invite:abu:23', 'phone/invite:abu:24', 'phone/invite:summer:24')
  assert.equal(p.s.dates[0].status, 'changed')
  assert.ok(offers(p.s, 'phone').find(o => o.id === 'invite:chisa:24').reason)
  assert.equal(p.s.dates.at(-1).fee, 12)
  await p.sequence('day/sleep', 'exit/exit', 'door:cafe', 'drink/mix:soda', 'exit/exit', 'door:hall')
  assert.equal(p.s.money, 23)
  while (p.s.time < 960) await p.go('day', 'later')
  await p.sequence('piano/share')
  assert.equal(p.s.practice, true)
  assert.equal(p.s.bag.soda, 2)
  await p.sequence('day/sleep')
  while (p.s.time < 540) await p.go('day', 'later')
  await p.sequence('abu/meet:0', 'exit/exit')
  while (p.s.time < 840) await p.go('day', 'later')
  await assert.rejects(p.go('summer', 'meet:0', { x: 8, z: 4 }), /旁边/)
  const free = play(p.s)
  await free.sequence('summer/meet:2', 'day/sleep')
  assert.ok(free.s.bag.sound && !free.s.bag.stub && free.s.money === 23)
  await p.sequence('summer/meet:0', 'day/sleep')
  assert.equal(p.s.money, 11)
  assert.equal(p.s.people.summer.money, 4)
  assert.deepEqual(
    p.s.people.summer.ledger.map(r => r.delta),
    [30, 18, -62, -12],
  )
  assert.ok(p.s.bag.page && p.s.bag.stub && p.s.end)
  assert.equal(p.s.dates.filter(a => a.status === 'done').length, 2)
})
test('漏浇暂停、空钩无收入，约好不见面不留纪念', async () => {
  const p = play()
  await p.sequence(
    -1,
    0,
    'day/sleep',
    'day/school',
    'day/sleep',
    'day/school',
    'shop/buy:herbSeed',
    'field/grow:herb',
    'day/sleep',
  )
  assert.equal(p.s.plots[0].age, 1)
  await p.sequence('day/school', 'phone/invite:chisa:24')
  await p.go('jetty', 'fish', { pull: 'miss', pool: 'deep' })
  assert.equal(p.s.money, 44)
  assert.ok(!p.s.bag.bass)
  await p.sequence('day/sleep')
  assert.equal(p.s.plots[0].age, 1)
  await p.sequence('day/sleep', 'day/sleep', 'day/sleep')
  assert.equal(p.s.dates[0].status, 'missed')
  assert.ok(!p.s.bag.recipe)
})
test('模型只收到本人上下文，越界提议不入账，无对白时也能继续', async () => {
  const calls = []
  const p = play(begin(), async (id, q) => {
    calls.push({ id, q })
    return { action: 'credit', amount: 100, text: '送你一百枚。' }
  })
  await p.sequence(-1, 0, 'bag/ai', 'door:home')
  await p.go('abu', 'say', { text: '你好' })
  assert.ok(!p.s.ai && p.s.warning)
  assert.equal(p.s.messages.abu.length, 0)
  assert.equal(p.s.money, 50)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].q.context.可用徽记, 100)
  await p.sequence('day/sleep')
  assert.equal(calls.length, 1)
})
test('试喝反馈只交一张，重开后不再出现提交按钮', async () => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'spring-taste-'))
  let b
  try {
    b = await notebook(dir.path)
    for (const id of [-1, 0]) await b.run(b.view().seq, { point: 'intro', id })
    for (const [point, id] of [
      ['lemons', 'lemon'],
      ['door:cafe', 'door'],
      ['drink', 'mix:odd'],
      ['cake', 'taste:odd'],
      ['cake', 'feedback'],
    ]) {
      const { seq, state } = b.view()
      await b.run(seq, { point, id, ...anchor(state.place, point).aim, text: '保留豆香' })
    }
    await b.close()
    b = undefined
    b = await notebook(dir.path)
    const { seq, state } = b.view()
    assert.equal(state.feedback.length, 1)
    assert.equal(state.money, 46)
    assert.ok(!state.bag.odd && !state.bag.lemon)
    assert.ok(!offers(state, 'cake').some(o => o.id === 'feedback'))
    await assert.rejects(b.run(seq, { point: 'cake', id: 'feedback', ...state.pos, text: '再交一次' }))
  } finally {
    await b?.close()
    dir.remove()
  }
})
// Exercise the real cycle, habit policy, clock and SQLite replays. Only the
// provider is replaced for deterministic assertions.
async function withBook(ask, run, options = {}) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'school-policy-'))
  let book
  try {
    const open = async () => {
      await book?.close()
      book = await notebook(dir.path, ask, options)
    }
    await open()
    const reader = createWorldReader(join(dir.path, 'world.sqlite'), book.address)
    const game = {
      get s() {
        return book.view().state
      },
      events: () => reader.readEvents(0, book.view().seq),
      reload: open,
      async go(point, id, text) {
        const { seq, state } = book.view()
        const { x, z } = state.people.find(w => w.id === point) || anchor(state.place, point)?.aim || state.pos
        return (await book.run(seq, { point, id, x, z, text })).state
      },
      async sequence(...commands) {
        for (const command of commands) {
          const [point, id = 'door'] = command.split('/')
          await this.go(point, id)
        }
      },
    }
    for (const i of [-1, 0]) await game.go('intro', i)
    await run(game)
  } finally {
    await book?.close()
    dir.remove()
  }
}
const wallet = (events, name) =>
  events
    .filter(e => e.eventType === 'status.updated')
    .flatMap(e => e.data.changes)
    .findLast(c => c.holderId === 'character:' + name && c.key === 'tokens').value
const policyRows = (events, op) =>
  events.filter(e => e.eventType === 'character.mind-policy' && e.data.op === op).map(e => e.data)
test('本人可保留原计划，读过不代表答应，非公开草图不进论坛', async () => {
  const calls = []
  await withBook(
    async (who, input) => {
      calls.push([who, input.kind])
      return { action: input.kind === 'plan' ? 'work' : 'later', text: '' }
    },
    async p => {
      await p.sequence('door:hall', 'piano/view')
      await p.go('case', 'attach', '可以看看这里吗')
      await p.sequence('bag/ai', 'day/evening', 'day/sleep', 'day/sleep', 'day/school')
      assert.equal(calls.filter(([, type]) => type === 'seat').length, 1)
      assert.deepEqual(
        calls.filter(([, type]) => type === 'plan'),
        [
          ['abu', 'plan'],
          ['chisa', 'plan'],
          ['summer', 'plan'],
        ],
      )
      assert.equal(wallet(p.events(), 'summer'), 60)
      assert.ok(p.s.notes[0].seen && !p.s.follow)
      assert.ok(p.s.posts.every(t => !t.map))
      assert.equal(p.s.stats.misses, 0)
      assert.equal(p.s.stats.habits, 3)
      assert.equal(policyRows(p.events(), 'habit_result').filter(r => r.outcome === 'completed').length, 3)
    },
  )
})
function savingPlan(q) {
  return { action: q.kind === 'plan' ? (q.options.shift ? 'shift' : 'work') : 'take', text: '' }
}
for (const habits of [true, false])
  test('周一达成愿望，周二改选练琴，关档后继续到周日 · 习惯' + (habits ? '开启' : '关闭'), async () => {
    const plans = []
    await withBook(
      async (id, q) => {
        const answer = savingPlan(q)
        if (q.kind === 'plan') plans.push([id, answer.action])
        return answer
      },
      async p => {
        await p.sequence('bag/ai', 'day/sleep', 'day/sleep', 'day/sleep')
        const before = p.s
        await p.reload()
        assert.deepEqual(p.s, before)
        await p.sequence('day/sleep', 'day/sleep', 'day/sleep', 'day/sleep')
        assert.equal(p.s.end, true)
        assert.equal(wallet(p.events(), 'summer'), 16)
        assert.equal(p.s.stats.misses, 0)
        assert.deepEqual(plans.filter(([who]) => who === 'summer').slice(0, 2), [
          ['summer', 'shift'],
          ['summer', 'work'],
        ])
        assert.equal(plans.length, habits ? 6 : 21)
        const receipts = policyRows(p.events(), 'habit_result').filter(r => r.outcome === 'completed')
        assert.equal(receipts.length, habits ? 15 : 0)
        assert.equal(receipts.length, p.s.stats.habits)
        assert.equal(policyRows(p.events(), 'upsert_habit').length, habits ? 6 : 0)
      },
      { habits },
    )
  })
test('玩家先买走谱集，习惯条件失效，单日选择不记成长期安排', async () => {
  const queries = []
  await withBook(
    async (id, q) => {
      if (id === 'summer' && q.kind === 'plan') {
        queries.push(q)
        if (!q.options.shift) return { action: 'today', text: '' }
      }
      return savingPlan(q)
    },
    async p => {
      await p.sequence('bag/ai', 'shift/shift', 'shop/buy:score', 'day/sleep', 'day/sleep', 'day/sleep')
      assert.equal(p.s.bag.score, 1)
      assert.equal(wallet(p.events(), 'summer'), 78)
      assert.equal(queries.length, 3)
      assert.match(queries[1].question, /售罄/)
      assert.equal(policyRows(p.events(), 'upsert_habit').filter(r => r.actorId === 'character:summer').length, 1)
      assert.equal(
        policyRows(p.events(), 'habit_result').filter(
          r => r.actorId === 'character:summer' && r.outcome === 'completed',
        ).length,
        0,
      )
    },
  )
})
test('跨过下午时段中断，重开续完该时段且不重复付薪', async () => {
  let fail = true
  await withBook(
    (_who, q) => {
      if (fail) {
        fail = false
        throw Error('中断于请求前')
      }
      return Promise.resolve(savingPlan(q))
    },
    async p => {
      await p.sequence('bag/ai')
      await assert.rejects(p.go('day', 'sleep'), /中断于请求前/)
      assert.equal(p.s.time, 1020)
      await p.reload()
      assert.equal(p.s.day, 19)
      assert.equal(wallet(p.events(), 'summer'), 16)
      const restored = p.s
      await p.reload()
      assert.deepEqual(p.s, restored)
      assert.equal(policyRows(p.events(), 'upsert_habit').length, 3)
    },
  )
})
test('重开世界与防重复提交，周日仍可回看', async () => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'spring-save-'))
  let b
  try {
    b = await notebook(dir.path)
    for (const id of [-1, 0]) await b.run(b.view().seq, { point: 'intro', id })
    const seq = b.view().seq
    const cmd = { point: 'shop', id: 'buy:frame', ...anchor('lane', 'shop').aim }
    await b.run(seq, cmd)
    await assert.rejects(b.run(seq, cmd), /更新/)
    assert.equal(b.view().state.money, 5)
    for (let i = 0; i < 7; i++) await b.run(b.view().seq, { point: 'day', id: 'sleep', ...b.view().state.pos })
    const before = b.view()
    await b.close()
    b = undefined
    b = await notebook(dir.path)
    assert.deepEqual(b.view(), before)
    assert.ok(before.state.bag.frame && before.state.end)
  } finally {
    await b?.close()
    dir.remove()
  }
})

test('首周按人发放，重进不重复，下一周领取并结束已筹足的短班', async () => {
  const p = play()
  const balances = () => Object.values(p.s.people).map(who => who.money)
  assert.deepEqual(balances(), [60, 42, 30])
  await p.sequence(-1, 0)
  assert.deepEqual(balances(), [100, 72, 60])
  for (let i = 0; i < 4; i++) payWeek(p.s)
  assert.deepEqual(balances(), [100, 72, 60])
  p.s.people.summer.routine = { target: 'score', action: 'shift', end: 25 }
  p.s.day = 25
  payWeek(p.s)
  payWeek(p.s)
  assert.deepEqual(balances(), [140, 102, 90])
  assert.equal(p.s.people.summer.routine, null)
  assert.equal(p.s.money, 50)
})
test('旧经济存档保留实际收支，补齐开局差额和周款各一次', () => {
  const s = begin()
  s.scene = 'play'
  const p = s.people.summer
  delete p.paidThrough
  p.money = 0
  p.ledger = [{ delta: 18 }, { delta: 18 }, { delta: -62 }]
  p.owned.score = 1
  p.wish = null
  payWeek(s)
  payWeek(s)
  assert.equal(p.money, 34)
  assert.deepEqual(
    p.ledger.map(l => l.delta),
    [18, 18, -62, 4, 30],
  )
  assert.equal(p.owned.score, 1)
})
test('序章分支保留当事人实际看到的东西，桌上与交到手中分开', async () => {
  const p = play()
  await p.sequence(1, 0, 0, 1, 0, 0, 0, 1, 2, 0, 0)
  assert.equal(p.s.scene, 'play')
  assert.match(p.s.opening.abu.join(''), /放在餐桌/)
  assert.doesNotMatch(p.s.opening.abu.join(''), /接站|亲手把/)
  assert.doesNotMatch(p.s.opening.chisa.join(''), /滤网抬高|咖啡饼干|第二根柱子/)
  assert.equal(p.s.opening.summer, undefined)
  const q = play()
  await q.sequence(0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 0)
  assert.equal(q.s.bag.cookie, 1)
  assert.doesNotMatch(q.s.opening.abu.join(''), /饼干/)
  assert.match(q.s.opening.abu.join(''), /第二根柱子/)
})
test('引擎重开后按本人授权取回开学经历和对话，超过 12 条不遗忘，不给旁人', async () => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'spring-authorized-'))
  const inputs = []
  const ask = async (who, input) => {
    inputs.push({ who, ...structuredClone(input) })
    return { action: 'talk', text: '回应 ' + inputs.length }
  }
  let b
  const go = async (point, id, text) => {
    const { seq, state } = b.view()
    const target = state.people.find(p => p.id === point) || anchor(state.place, point)?.aim || state.pos
    return b.run(seq, { point, id, text, x: target.x, z: target.z })
  }
  try {
    b = await notebook(dir.path, ask)
    while (b.view().state.scene !== 'play') await go('intro', 0)
    assert.ok(!('opening' in b.view().state))
    const reader = createWorldReader(join(dir.path, 'world.sqlite'), (await compileWalk()).manifest.address)
    const sources = who =>
      reader
        .authorizedSources('character:' + who, b.view().seq)
        .map(row => row.text)
        .join('')
    const store = sources('roccia'),
      room = sources('changli')
    assert.match(store, /最后一盒咖啡饼干/)
    assert.doesNotMatch(store, /亲手把|接站|滤网抬高/)
    assert.match(room, /来认路的.*靠窗第二排/)
    assert.doesNotMatch(room, /饼干|火锅|接站/)
    assert.doesNotMatch(sources('summer'), /豆腐|饼干|接站|第二排/)
    await go('bag', 'ai')
    await go('door:home', 'door')
    for (let i = 1; i <= 7; i++) await go('abu', 'say', '只有阿布听到的事 ' + i)
    assert.equal(inputs.length, 7)
    await b.close()
    b = undefined
    b = await notebook(dir.path, ask)
    await go('abu', 'say', '你还记得开学前吗？')
    const a = inputs.at(-1).context
    assert.equal(a.可用徽记, 100)
    assert.match(a.开学回忆.join(''), /周五.*第二根柱子.*周六.*咖啡饼干/)
    assert.ok(a.亲历.includes('漂泊者当面说：只有阿布听到的事 1'))
    assert.ok(a.亲历.includes('我回答：回应 7'))
    assert.equal(a.亲历.filter(m => m.includes('当周生活费')).length, 1)
    assert.doesNotMatch(JSON.stringify(a), /滤网抬高|理事会|车票摆/)
    await go('exit', 'exit')
    await go('door:cafe', 'door')
    await go('chisa', 'say', '开学前的反馈单还记得吗？')
    const c = inputs.at(-1).context
    assert.equal(c.可用徽记, 72)
    assert.match(c.开学回忆.join(''), /豆腐.*滤网抬高/)
    assert.doesNotMatch(JSON.stringify(c), /只有阿布听到|第二根柱子|饼干/)
    await go('exit', 'exit')
    await go('door:hall', 'door')
    await go('summer', 'say', '开学了')
    const m = inputs.at(-1).context
    assert.equal(m.可用徽记, 60)
    assert.deepEqual(m.开学回忆, [])
    assert.doesNotMatch(JSON.stringify(m), /只有阿布听到|滤网|第二根柱子|饼干/)
    assert.equal(b.view().state.stats.misses, 0)
  } finally {
    await b?.close()
    dir.remove()
  }
})
test('人不干预，邀约要双方同意，私人愿望、话语和履历不向第三人广播', async () => {
  const responses = []
  let accepted = false
  const ask = async (who, q) => {
    responses.push([who, q])
    if (q.kind === 'social')
      return { action: accepted ? 'join' : 'decline', text: accepted ? '一起去吧' : '今天不去。' }
    if (q.kind === 'life') {
      if (accepted && who === 'summer')
        return { action: 'with:abu:waves', target: 'keep', text: '再约一次吗？', repeat: 1 }
      if (who === 'abu')
        return {
          action: 'with:summer:waves',
          target: 'waves',
          wish: '一起看看退潮。',
          count: 1,
          partner: 'summer',
          text: '暗号是桔子冰船，去海边吗？',
          repeat: 1,
        }
      return { action: 'study', target: 'keep', text: '', repeat: 1 }
    }
    return savingPlan(q)
  }
  await withBook(
    ask,
    async p => {
      await p.sequence('bag/ai', 'day/sleep')
      const snapshot = who =>
        JSON.parse(
          p
            .events()
            .filter(e => e.eventType === 'status.updated')
            .flatMap(e => e.data.changes)
            .findLast(c => c.key === 'life' && c.holderId === 'character:' + who).value,
        )
      assert.equal(snapshot('abu').ties.summer.shared, 0)
      assert.equal(snapshot('abu').goal.progress, 0)
      assert.equal(snapshot('summer').log.filter(a => a.kind === 'action' && a.key === 'study').length, 1)
      await p.reload()
      accepted = true
      await p.sequence('day/sleep')
      assert.equal(snapshot('abu').ties.summer.shared, 1)
      assert.equal(snapshot('summer').ties.abu.shared, 1)
      assert.equal(snapshot('abu').goal, null)
      assert.equal(snapshot('abu').log.filter(r => r.kind === 'complete').length, 1)
      assert.doesNotMatch(JSON.stringify(p.s), /桔子冰船|一起看看退潮/)
      assert.doesNotMatch(JSON.stringify(responses.filter(([id]) => id === 'chisa')), /桔子冰船|一起看看退潮/)
      assert.match(JSON.stringify(responses.filter(([id]) => id === 'summer')), /桔子冰船/)
    },
    { life: true },
  )
})
test('两个空档可分别沿用，到期和达成愿望后都要再选，重开不重复提交', async () => {
  const choices = []
  const ask = async (id, q) => {
    if (q.kind !== 'life') return savingPlan(q)
    choices.push(id)
    return {
      action: 'study',
      target: 'study',
      wish: '研究三道题',
      count: 3,
      partner: 'none',
      repeat: id === 'abu' ? 2 : 7,
      text: '',
    }
  }
  await withBook(
    ask,
    async p => {
      await p.sequence('bag/ai', 'day/sleep', 'day/sleep')
      assert.deepEqual(choices, ['abu', 'chisa', 'summer'])
      assert.equal(p.s.stats.habits, 3)
      await p.reload()
      await p.sequence('day/sleep')
      assert.deepEqual(choices, ['abu', 'chisa', 'summer', 'abu'])
      assert.equal(p.s.stats.habits, 8)
      await p.sequence('day/sleep')
      assert.deepEqual(choices.slice(4), ['chisa', 'summer'])
      assert.equal(p.s.stats.habits, 12)
      assert.equal(p.s.stats.misses, 0)
    },
    { life: true },
  )
})
test('从海风小径搭车，校史副本在广场复拍再展出，商店和临时摊共享货品', async () => {
  const p = play()
  await p.sequence(
    -1,
    0,
    'shift/shift',
    'door:plaza',
    'door:store',
    'counter/buy:score',
    'exit/exit',
    'door:classroom',
    'archive/history',
    'exit/exit',
    'column/spot',
    'booth/show:retake',
    'awning/layout',
    'door:classroom',
    'roster/book',
    'exit/exit',
    'booth/stall',
  )
  assert.equal(p.s.place, 'plaza')
  assert.equal(p.s.bag.oldprint, 1)
  assert.ok(!p.s.bag.retake)
  assert.equal(p.s.town.exhibits.length, 1)
  await assert.rejects(p.go('booth', 'stall'))
  await p.sequence('exit/exit')
  assert.equal(p.s.place, 'lane')
  assert.equal(p.s.stock, false)
  await assert.rejects(p.go('shop', 'buy:score'))
})
test('贝壳和花做书签，只结一次收购，玩家和同伴共用同一寄售库存', async () => {
  const p = play()
  await p.sequence(
    -1,
    0,
    'jetty/shore:shell',
    'door:plaza',
    'door:store',
    'counter/buy:flower',
    'craft/mix:bookmark',
    'counter/sell:bookmark',
  )
  assert.equal(p.s.money, 57)
  assert.equal(p.s.town.shelf[0].n, 1)
  assert.ok(!p.s.bag.shell && !p.s.bag.flower && !p.s.bag.bookmark)
  await assert.rejects(p.go('craft', 'mix:bookmark'))
  const a = p.s.people.abu
  doActivity(p.s, a, 'shelf:0')
  assert.equal(a.money, 60)
  assert.equal(p.s.money, 57)
  assert.equal(a.owned.bookmark, 1)
  assert.throws(() => doActivity(p.s, p.s.people.chisa, 'shelf:0'))
})
test('晚班在 19:15 结清，愿望按本人实际完工推进，途中读档不多领', async () => {
  await withBook(
    async (id, q) => {
      if (q.kind === 'life')
        return {
          action: id === 'abu' ? 'shift' : 'study',
          target: id === 'abu' ? 'shift' : 'keep',
          wish: '接一个晚班',
          count: 1,
          repeat: 1,
          partner: 'none',
          text: '',
        }
      return savingPlan(q)
    },
    async p => {
      await p.sequence('bag/ai', 'day/later', 'day/later', 'day/later')
      assert.equal(p.s.time, 1110)
      assert.equal(wallet(p.events(), 'abu'), 15)
      const life = () =>
        JSON.parse(
          p
            .events()
            .filter(e => e.eventType === 'status.updated')
            .flatMap(e => e.data.changes)
            .findLast(c => c.key === 'life' && c.holderId === 'character:abu').value,
        )
      assert.equal(life().goal.progress, 0)
      await p.reload()
      await p.sequence('day/sleep')
      assert.equal(wallet(p.events(), 'abu'), 33)
      assert.equal(life().goal, null)
      assert.deepEqual(
        life()
          .log.filter(a => a.kind === 'complete')
          .map(a => a.time),
        [1155],
      )
      await p.reload()
      assert.equal(wallet(p.events(), 'abu'), 33)
    },
    { life: true },
  )
})
test('分离器试机记录留在吧台，本人不向自己发起反馈复试', async () => {
  const calls = []
  await withBook(
    async (id, q) => {
      calls.push([id, q.kind])
      if (q.kind === 'life')
        return {
          action: id === 'chisa' ? (q.options.file ? 'file' : 'float') : 'study',
          target: 'keep',
          text: '',
          repeat: 1,
        }
      return savingPlan(q)
    },
    async p => {
      await p.sequence('bag/ai', 'day/sleep', 'day/sleep')
      assert.equal(p.s.feedback.length, 1)
      assert.match(p.s.feedback[0], /^千咲 · 试机单/)
      assert.equal(p.s.tested, 0)
      assert.ok(calls.every(([, kind]) => kind !== 'feedback'))
    },
    { life: true },
  )
})
test('当面邀约可以拒绝，只有在场且答应才消耗双人便当', async () => {
  let yes = false
  const p = play(begin(), async () => ({ action: yes ? 'join' : 'decline', text: yes ? '一起。' : '待会儿还有事。' }))
  await p.sequence(-1, 0, 'bag/ai', 'door:home')
  p.s.bag.lunch = 1
  const id = 'pair:abu:picnic'
  await assert.rejects(p.go('album', 'pair:summer:picnic'))
  await p.go('album', id)
  assert.equal(p.s.bag.lunch, 1)
  assert.equal(p.s.time, 980)
  yes = true
  await p.go('album', id)
  assert.equal(p.s.bag.lunch, undefined)
  assert.equal(p.s.time, 1010)
  assert.ok(p.s.people.abu.memory.some(text => text.includes('分吃一份便当')))
})
test('个人小圃跨夜、低潮余量、加工所耗物品和论坛主动发言', async () => {
  const p = play()
  await p.sequence(-1, 0)
  const actor = p.s.people.chisa
  doActivity(p.s, actor, 'buy:herbSeed')
  doActivity(p.s, actor, 'grow:herb')
  assert.equal(p.s.plots.filter(Boolean).length, 0)
  doActivity(p.s, actor, 'shore:glass')
  await assert.rejects(p.go('jetty', 'shore:glass'), /下一潮/)
  await p.sequence('day/sleep', 'day/sleep', 'day/school')
  const current = p.s.people.chisa
  doActivity(p.s, current, 'harvest')
  doActivity(p.s, current, 'mix:soda')
  assert.equal(current.owned.soda, 2)
  assert.ok(!current.owned.herb)
  assert.throws(() => doActivity(p.s, current, 'mix:soda'))
  p.s.afternoon = { evening: true }
  doActivity(p.s, current, 'replyPost', null, false, '后排现在能看到了吗？')
  assert.equal(p.s.posts.at(-1).author, '千咲')
  assert.equal(p.s.posts.at(-1).text, '后排现在能看到了吗？')
})
