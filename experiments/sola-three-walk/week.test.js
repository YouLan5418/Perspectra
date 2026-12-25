import test from 'node:test'
import assert from 'node:assert/strict'
import { compileWalk, WalkWorld } from './world.mjs'
import {
  actors,
  continueWeek,
  fourthWeek,
  modes,
  probeWork,
  replayDecision,
  reviewWeek,
  runWeek,
  thirdWeek,
} from './week.mjs'
import { editSchema, learnedChoice, preferences } from './week-habits.mjs'
import { aspirations, itemActions, planMenu, planResult, planSchema, toolsByOwner } from './week-progress.mjs'

const spec = await compileWalk()
async function session(t) {
  const world = await WalkWorld.open(spec)
  t.after(() => world.close())
  return world
}

test('回放只以本人当天该时段的有效模型决定为输入，不把习惯执行当作再次授权', () => {
  const view = { day: 29, actor: 'summer', slot: 'counter' }
  const row = { actor: view.actor, slot: view.slot, source: 'model', action: 'sellLemon', purchase: { price: 17 } }
  const actions = [
    { ...row, actor: 'abu' },
    { ...row, slot: 'work' },
    { ...row, source: 'habit' },
    { ...row, source: 'learned' },
  ]
  const days = [
    { day: 28, actions: [row] },
    { day: view.day, actions },
  ]
  assert.throws(() => replayDecision(days, view), /无法复原已存决定/)
  for (const flag of ['rejected', 'planRejected']) {
    assert.throws(() => replayDecision([{ day: view.day, actions: [{ ...row, [flag]: true }] }], view), /无法复原/)
  }
  actions.push(row)
  assert.equal(replayDecision(days, view).action, 'sellLemon+order')
})

test('same plans, same receipts across all arms, with weather and stock interruptions', async t => {
  for (const mode of modes) {
    const w = await session(t)
    const calls = []
    const days = await runWeek(w, mode, view => {
      const { day, slot, options } = view
      calls.push(slot)
      if (day === 4 && slot === 'route') assert.ok(!('jetty' in options))
      const action = {
        route: day === 4 ? 'lemons' : 'jetty',
        work: day === 4 ? 'pick' : 'fish',
        counter: day === 4 ? 'sellLemon' : 'sellFish',
        invite: day === 1 ? 'chisa:album' : day === 2 ? 'abu:piano' : 'pass',
        reply: 'accept',
      }[slot]
      return { action, repeat: true }
    })
    const events = days.flatMap(d => d.actions)
    assert.equal(calls.length, { off: 72, route: 60, life: 36, return: 33 }[mode])
    assert.equal(events.filter(e => e.slot === 'meet').length, 2)
    assert.equal(w.habitCount, mode === 'off' ? 0 : 12)
    assert.equal(events.filter(e => e.wake === 'weather').length, mode === 'off' ? 0 : 6)
    assert.equal(events.filter(e => e.wake === 'conditions').length, { off: 0, route: 0, life: 12, return: 6 }[mode])
    for (const id of actors) assert.deepEqual(days.at(-1).bags[id], { money: 29, fish: 0, lemon: 0, meal: 0 })
  }
})

test('a private meal consumes only the host’s portion on attendance. Declining consumes nothing', async t => {
  const w = await session(t)
  const days = await runWeek(w, 'life', ({ actor, slot, day, history, options }) => {
    if (actor === 'summer') assert.doesNotMatch(JSON.stringify(history), /两人的暗号/)
    if (day === 2 && slot === 'reply') assert.match(JSON.stringify(history), /两人的暗号/)
    if (day === 3 && slot === 'counter') assert.ok(!('buy' in options))
    const action = {
      route: 'lemons',
      work: 'pick',
      counter: day === 1 ? 'sellLemon' : day === 2 ? 'buy' : 'cookLemon',
      invite: day === 2 ? 'abu:cake' : day === 3 ? 'chisa:cake' : 'pass',
      reply: day === 2 ? 'accept' : 'decline',
    }[slot]
    return { action, repeat: day > 1, words: day === 2 ? '两人的暗号' : '' }
  })
  assert.equal(days[1].bags.chisa.meal, 0)
  assert.equal(days[1].bags.abu.meal, 1)
  assert.equal(days[2].bags.summer.meal, 2)
  assert.equal(days[2].bags.summer.money, 0)
  assert.equal(days[2].actions.filter(a => a.wake === 'conditions').length, 3)
  assert.equal(days.flatMap(d => d.actions).filter(a => a.action === 'share').length, 1)
  assert.equal(w.history['character:player'].filter(r => r.week).length, 0)
  assert.doesNotMatch(JSON.stringify(days), /两人的暗号/)
})

test('consent alone cannot settle a meal when a guest did not arrive', async t => {
  const w = await session(t)
  const visit = w.visit.bind(w)
  w.visit = (actor, site, ...args) => {
    if (actor !== 'summer' || site !== 'cake') return visit(actor, site, ...args)
  }
  await assert.rejects(
    runWeek(w, 'life', ({ slot }) => ({
      action: { route: 'lemons', work: 'pick', counter: 'cookLemon', invite: 'summer:cake', reply: 'accept' }[slot],
    })),
    /行动没有通过裁定/,
  )
  for (const id of ['abu', 'summer']) {
    const seen = w.history['character:' + id].filter(r => r.week)
    assert.equal(seen.at(-1).week.action, 'accept')
    assert.equal(seen.filter(r => r.week.action === 'share').length, 0)
  }
})

test('return preference is personal, survives an intervening trip and is scoped to the same weather', async () => {
  const days = [1, 2, 3, 4, 5].map(day => ({
    day,
    bags: Object.fromEntries(actors.map(actor => [actor, { money: 2, fish: 0, lemon: 0, meal: 0 }])),
    actions: actors.map(actor => ({ actor, slot: 'route', action: day === 2 ? 'jetty' : 'lemons' })),
  }))
  const rows = await probeWork(days, ({ actor, site }) => ({
    action: site === 'jetty' ? 'fish' : 'pick',
    repeat: actor === 'abu',
  }))
  assert.deepEqual(
    rows.filter(r => r.source === 'routine').map(r => [r.day, r.actor]),
    [
      [3, 'abu'],
      [5, 'abu'],
    ],
  )
  assert.equal(days[0].actions.length, 3)
})

test('initial preferences run from day one, personal edits replace or disable them only on later eligible days', async t => {
  const w = await session(t)
  const requests = []
  const days = await runWeek(w, 'seeded', view => {
    const { day, actor, slot, options, adjust } = view
    requests.push([day, actor, slot])
    if (slot === 'invite') return { action: day === 1 ? 'chisa:piano' : 'pass' }
    if (slot === 'reply') return { action: 'accept' }
    if (slot === 'route') return { action: 'seat' }
    assert.equal(slot, 'counter')
    const fields = editSchema(view).items.properties
    assert.ok(fields.event.enum.includes(day + '/work'))
    assert.ok(fields.key.enum.includes('晴天去处'))
    assert.ok(fields.next.enum.includes('ask'))
    const edit = (key, next, event) => ({ action: 'keep', edits: [{ key, next, event }] })
    if (day === 1 && actor === 'abu') return edit('晴天去处', 'ask', '1/work')
    if (day === 1 && actor === 'summer') return edit('晴天去处', 'jetty', '1/work')
    if (day === 2 && actor === 'abu') {
      assert.equal(adjust.本人习惯.晴天去处.当前, 'ask')
      return edit('晴天去处', 'lemons', '2/route')
    }
    if (day === 2 && actor === 'chisa') return edit('晴天香柠树', 'shift', '1/meet')
    assert.ok(options.keep)
    return { action: 'keep', edits: [] }
  })
  const act = (day, actor, slot) => days[day - 1].actions.find(a => a.actor === actor && a.slot === slot)
  assert.deepEqual(
    requests.filter(([, , s]) => s === 'route' || s === 'work').filter(([day]) => day !== 4 && day !== 5),
    [[2, 'abu', 'route']],
  )
  assert.equal(act(1, 'abu', 'route').action, 'jetty')
  assert.equal(act(2, 'abu', 'route').source, 'model')
  assert.equal(act(3, 'abu', 'route').action, 'lemons')
  assert.equal(act(3, 'abu', 'route').preference.since, 2)
  assert.equal(act(1, 'summer', 'work').action, 'rest')
  assert.equal(act(2, 'summer', 'work').action, 'fish')
  assert.equal(act(2, 'chisa', 'work').action, 'pick')
  assert.equal(act(3, 'chisa', 'work').action, 'shift')
  assert.equal(days[2].bags.chisa.money, 4)
  assert.equal(act(4, 'chisa', 'route').wake, 'weather')
  assert.equal(act(5, 'chisa', 'route').wake, 'weather')
  assert.equal(act(6, 'chisa', 'work').action, 'shift')
  assert.equal(act(6, 'abu', 'work').action, 'pick')
  assert.equal(act(6, 'summer', 'route').preference.since, 1)
  assert.ok(w.history['character:player'].every(r => !r.initialHabits && !r.week))
})

test('private evidence, legal actions and one edit per counter are enforced without dropping valid transactions', async t => {
  const w = await session(t)
  const days = await runWeek(w, 'seeded', ({ day, actor, slot, history, options }) => {
    if (slot === 'invite') return { action: day === 1 ? 'chisa:piano' : 'pass' }
    if (slot === 'reply') return { action: 'accept' }
    if (slot === 'route') return { action: 'lemons' }
    assert.equal(slot, 'counter')
    const action = Object.keys(options).find(k => k.startsWith('sell')) ?? 'keep'
    const edit = { key: '晴天去处', next: 'ask', event: '1/meet' }
    if (day === 2 && actor === 'summer') {
      assert.ok(history.every(h => h.编号 !== '1/meet'))
      return { action, edits: [edit] }
    }
    if (day === 2 && actor === 'chisa') return { action, edits: [{ ...edit, key: '晴天香柠树', next: 'fish' }] }
    if (day === 2 && actor === 'abu') return { action, edits: [edit, edit] }
    return { action, edits: [] }
  })
  assert.deepEqual(
    days[1].actions.filter(a => a.rejected).map(a => a.rejected),
    ['format', 'choice', 'evidence'],
  )
  assert.equal(days[1].bags.abu.money, 10)
  assert.equal(days[1].bags.chisa.money, 8)
  assert.deepEqual(days[6].opening, days[0].opening)
  assert.equal(days.flatMap(d => d.actions).filter(r => r.preference).length, 36)
  assert.equal(w.habitCount, 10)
  const reviews = await reviewWeek(w, ({ actor, history }) => {
    const attended = history.some(r => r.编号 === '1/meet')
    assert.equal(attended, actor !== 'summer')
    if (actor === 'chisa') return { action: 'keep', edits: [] }
    return { action: 'change', edits: [{ key: '晴天去处', next: 'ask', event: '1/meet' }] }
  })
  assert.equal(reviews[0].change.next, 'ask')
  assert.deepEqual(reviews[1], { actor: 'chisa', action: 'keep' })
  assert.equal(reviews[2].rejected, 'evidence')
  assert.deepEqual(preferences(w, 'abu'), days[0].opening.abu)
})

test('personal wishes can motivate a lasting change, but only an explicit affordable order spends badges', async t => {
  const w = await session(t)
  const items = { abu: '星星饼干模具', chisa: '送餐宝静音轮组', summer: '限定谱集《海风小品》' }
  const days = await runWeek(w, 'wishes', view => {
    const { actor, day, slot, options, bag, wish } = view
    assert.equal(wish.item, items[actor])
    for (const other of actors.filter(id => id !== actor)) assert.ok(!JSON.stringify(view).includes(items[other]))
    if (slot === 'route') return { action: day === 4 ? 'lemons' : actor === 'summer' ? 'seat' : 'lemons' }
    if (slot === 'invite') return { action: 'pass' }
    assert.equal(slot, 'counter')
    const orderable = Object.keys(options).filter(k => k.endsWith('+order'))
    if (day === 1 || bag.item) assert.deepEqual(orderable, [])
    if (actor === 'summer' && day === 1) {
      assert.deepEqual(editSchema(view).items.properties.purpose.enum, ['other', 'wish'])
      return { action: 'keep', edits: [{ key: '晴天长椅', next: 'shift', purpose: 'wish', event: '1/work' }] }
    }
    if (actor === 'abu' && day === 4) {
      assert.equal(bag.money, 14)
      assert.deepEqual(orderable, ['sellLemon+order'])
      return { action: 'sellLemon+order', edits: [] }
    }
    if (actor === 'summer' && day === 7) {
      assert.equal(bag.money, 15)
      assert.ok(options['keep+order'])
      assert.ok(!options['buy+order'])
      return { action: 'keep+order', edits: [] }
    }
    return { action: Object.keys(options).find(k => k.startsWith('sell')) ?? 'keep', edits: [] }
  })
  const rows = days.flatMap(d => d.actions)
  assert.equal(rows.find(r => r.change).change.purpose, 'wish')
  assert.equal(rows.filter(r => r.actor === 'summer' && r.action === 'shift' && r.preference.since === 1).length, 5)
  assert.deepEqual(
    rows.filter(r => r.purchase).map(r => [r.day, r.actor, r.purchase.price]),
    [
      [4, 'abu', 15],
      [7, 'summer', 15],
    ],
  )
  assert.equal(days[3].bags.abu.money, 2)
  assert.equal(days.at(-1).bags.summer.money, 0)
  assert.equal(days.at(-1).bags.summer.item, items.summer)
  assert.equal(days.at(-1).bags.chisa.money, 23)
  assert.equal(days.at(-1).bags.chisa.item, undefined)
  assert.ok(w.history['character:player'].every(r => !r.wish && !r.week))
})

test('a forged early purchase cannot settle even the sale portion', async t => {
  const w = await session(t)
  await assert.rejects(
    runWeek(w, 'wishes', ({ actor }) => ({ action: actor === 'abu' ? 'sellFish+order' : 'keep', edits: [] })),
    /无效行动/,
  )
  assert.ok(w.history['character:abu'].every(r => r.week?.slot !== 'counter'))
})

test('a goal is optional, scoped to owned items and measurable only after creation', () => {
  const bag = { item: toolsByOwner.summer }
  const row = (day, action = 'practice') => ({ actor: 'summer', day, slot: 'counter', action })
  const log = []
  const propose = (receipt, metric, amount, editable = true) =>
    planResult(log, 'summer', bag, editable, receipt, [{ metric, amount, title: '个人心愿' }])
  const commit = (r, plan) => log.push({ week: { ...r, ...plan } })
  assert.deepEqual(itemActions({ money: 1, item: toolsByOwner.abu }), {})
  assert.deepEqual(itemActions({ money: 100 }), {})
  assert.deepEqual(planResult(log, 'summer', bag, true, row(8), []), {})
  assert.equal(propose(row(8), 'trial', 1).planRejected, 'invalid')
  assert.equal(propose(row(8), 'practice', 8).planRejected, 'invalid')
  assert.equal(propose(row(8), 'cancel', 1).planRejected, 'invalid')
  commit(row(8), propose(row(8), 'practice', 4))
  const state = () => aspirations(log, 'summer')
  assert.equal(state().active.progress, 0)
  assert.equal(planMenu(log, 'summer', bag, false).metrics, null)
  assert.ok(planSchema(planMenu(log, 'summer', bag, true)).items.properties.metric.enum.includes('cancel'))
  assert.equal(propose(row(9), 'practice', 2, false).planRejected, 'locked')
  assert.equal(propose(row(9), 'practice', 1).planRejected, 'already-met')
  commit(row(9), propose(row(9), 'practice', 3))
  assert.equal(state().active.progress, 1)
  assert.equal(state().closed[0].status, 'revised')
  commit(row(10), propose(row(10), 'duet', 2))
  assert.equal(state().active.progress, 0)
  assert.equal(state().closed.at(-1).progress, 2)
  commit(row(11), propose(row(11), 'cancel', 1))
  assert.equal(state().active, null)
  assert.equal(state().closed.at(-1).status, 'cancelled')
  commit(row(12), propose(row(12), 'practice', 1, false))
  const result = propose(row(13), 'shift', 2)
  assert.equal(result.planRejected, 'already-fulfilled')
  commit(row(13), result)
  assert.equal(state().active, null)
  assert.equal(state().closed.at(-1).status, 'fulfilled')
  assert.equal(propose(row(14), 'shift', 3, false).plan.op, 'create')
})

async function purchasedWeek(t) {
  const first = await session(t)
  const days = await runWeek(first, 'wishes', ({ actor, day, slot, options }) => {
    if (slot === 'route') return { action: day === 4 ? 'lemons' : 'seat' }
    if (slot === 'invite') return { action: 'pass' }
    assert.equal(slot, 'counter')
    const action =
      Object.keys(options).find(k => k.endsWith('+order')) ??
      Object.keys(options).find(k => k.startsWith('sell')) ??
      'keep'
    const edits =
      actor === 'summer' && day === 1 ? [{ key: '晴天长椅', next: 'shift', event: '1/work', purpose: 'wish' }] : []
    return { action, edits }
  })
  for (const actor of actors) assert.equal(days[6].bags[actor].item, toolsByOwner[actor])
  return { mode: 'wishes', days }
}

test('week two replays purchases and preferences, then counts uses and actual shared visits in private', async t => {
  const prior = await purchasedWeek(t)
  const { days } = prior
  const second = await session(t)
  const rows = await continueWeek(
    second,
    prior,
    view => {
      const { actor, day, slot, options, goals, history } = view
      assert.ok(day >= 8)
      if (slot === 'route') return { action: 'seat' }
      if (slot === 'invite') {
        if (day === 9) assert.ok(!('chisa:score' in options))
        return { action: { 9: 'chisa:piano', 10: 'chisa:stars', 12: 'chisa:score', 13: 'chisa:stars' }[day] ?? 'pass' }
      }
      if (slot === 'reply') return { action: day === 10 ? 'decline' : 'accept' }
      assert.equal(slot, 'counter')
      const canRead = editSchema(view).items.properties.next.enum.includes('study')
      assert.equal(canRead, actor === 'summer')
      if (actor !== 'summer') assert.doesNotMatch(JSON.stringify({ goals, history }), /自己的新谱愿望/)
      const plans = []
      const edits = []
      if (day === 8) {
        if (actor === 'summer') {
          plans.push({ title: '自己的新谱愿望', metric: 'playScore', amount: 1 })
          edits.push({ key: '晴天长椅', next: 'study', event: '8/work', purpose: 'wish' })
        }
        if (actor === 'chisa') plans.push({ title: '试送', metric: 'trial', amount: 3 })
        if (actor === 'abu') plans.push({ title: '分享饼干', metric: 'shareStars', amount: 1 })
      }
      if (actor === 'chisa' && day === 9) plans.push({ title: '两趟试送', metric: 'trial', amount: 2 })
      if (actor === 'chisa' && day === 11) plans.push({ title: '找阿布', metric: 'with_abu', amount: 1 })
      const action = {
        abu: day === 8 ? 'bakeStars' : 'keep',
        chisa: day === 8 ? 'install' : 'trial',
        summer: day === 10 ? 'practice' : 'keep',
      }[actor]
      return { action, edits, plans }
    },
    true,
  )
  const at = day => rows[day - 8]
  const work = day => at(day).actions.find(a => a.slot === 'work' && a.actor === 'summer')
  assert.equal(work(8).action, 'shift')
  assert.equal(work(8).preference.since, 1)
  assert.equal(work(9).action, 'study')
  assert.equal(work(9).preference.since, 8)
  assert.equal(work(11).action, 'rest')
  assert.equal(at(8).bags.abu.money, days[6].bags.abu.money - 2)
  assert.equal(at(10).bags.abu.stars, 1)
  assert.equal(at(10).progress.abu.active.progress, 0)
  assert.equal(at(13).bags.abu.stars, 0)
  assert.equal(at(13).progress.abu.closed[0].end, 13)
  assert.equal(at(8).bags.chisa.installed, 1)
  assert.equal(at(9).progress.chisa.active.progress, 1)
  assert.equal(at(10).bags.chisa.trials, 2)
  assert.equal(at(10).progress.chisa.closed.at(-1).status, 'fulfilled')
  assert.equal(at(12).progress.chisa.active.progress, 0)
  assert.equal(at(13).progress.chisa.closed.at(-1).end, 13)
  assert.equal(at(10).actions.find(a => a.action === 'practice').site, 'piano')
  assert.equal(at(9).progress.summer.active.progress, 0)
  assert.equal(at(12).bags.summer.duets, 1)
  assert.equal(at(12).progress.summer.closed[0].end, 12)
  assert.ok(second.history['character:player'].every(r => !r.wish && !r.week))
  const tampered = structuredClone(prior)
  tampered.days[3].bags.abu.money += 1
  await assert.rejects(
    continueWeek(await session(t), tampered, () => assert.fail('must stop before model call'), false),
    /首周重放不一致/,
  )
})

test('automatic repetition needs three personal model decisions, available stock and a stable goal', () => {
  const action = (day, patch = {}) => ({
    week: { actor: 'abu', slot: 'counter', day, source: 'model', action: 'sellFish', ...patch },
  })
  const log = [action(12), action(13)]
  const predict = (options = { sellFish: '卖鱼' }, closed = []) =>
    learnedChoice(log, 'abu', 'counter', undefined, options, { closed })
  assert.equal(predict(), undefined)
  log.push(action(14, { actor: 'chisa' }), action(14, { source: 'routine' }))
  assert.equal(predict(), undefined)
  log.push(action(15))
  assert.deepEqual(predict(), { action: 'sellFish', evidence: ['12/counter', '13/counter', '15/counter'] })
  assert.equal(predict({ keep: '保留' }), undefined)
  assert.equal(predict(undefined, [{ status: 'fulfilled', end: 15, slot: 'meet' }]).interrupt, 'fulfilled')
  assert.equal(learnedChoice(log, 'abu', 'invite', undefined, { sellFish: '卖鱼' }, { closed: [] }), undefined)
  log.push(action(16, { source: 'learned' }), action(17, { source: 'learned' }))
  assert.equal(predict().interrupt, 'review')
  assert.deepEqual(predict().evidence, ['12/counter', '13/counter', '15/counter'])
  log.push(action(18, { plan: { op: 'create' } }))
  assert.equal(predict().interrupt, 'goal')
  log.push(action(19, { action: 'keep' }))
  assert.equal(predict(), undefined)
})

test('the shared morning slot needs a fresh choice, then only matching mornings can repeat', async t => {
  const prior = await purchasedWeek(t)
  const week = await continueWeek(
    await session(t),
    prior,
    ({ slot, actor, day, options }) => {
      if (slot === 'invite') return { action: 'pass' }
      if (slot === 'route') return { action: day === 11 ? 'lemons' : 'jetty' }
      const action = {
        abu: options.sellFish ? 'sellFish' : 'keep',
        summer: 'practice',
        chisa: day === 8 ? 'install' : 'trial',
      }[actor]
      const plans = actor === 'chisa' && day === 11 ? [{ metric: 'trial', amount: 3, title: '试送' }] : []
      return { action, edits: [], plans }
    },
    true,
  )
  const choose = ({ actor, slot, options, day, adjust, pastActivities }) => {
    if (slot === 'route') return { action: day === 18 ? 'lemons' : 'seat' }
    if (slot === 'invite') return { action: day === 15 ? 'abu:score' : 'pass' }
    if (slot === 'reply') return { action: 'accept' }
    if (slot === 'work') {
      assert.equal(actor, 'summer')
      assert.ok(options.practice && options.shift)
      assert.equal(pastActivities.length, 14)
      return { action: day === 18 || day === 21 ? 'shift' : 'practice' }
    }
    assert.equal(slot, 'counter')
    assert.ok(!options.practice && !options.shift)
    if (actor === 'summer') assert.ok(adjust.本人习惯.晴天长椅.可改为.includes('practice'))
    return { action: actor === 'abu' && options.sellFish ? 'sellFish' : 'keep', edits: [], plans: [] }
  }
  const auto = await thirdWeek(await session(t), prior, week, choose, true)
  const control = await thirdWeek(await session(t), prior, week, choose, false)
  const work = auto.map(d => d.actions.find(a => a.actor === 'summer' && a.slot === 'work'))
  assert.deepEqual(
    work.map(a => a.source),
    ['model', 'model', 'model', 'model', 'learned', 'learned', 'model'],
  )
  assert.equal(work[3].condition, '雨天香柠树')
  assert.equal(work[4].site, 'piano')
  assert.equal(work[4].from, 'seat')
  assert.deepEqual(work[4].learned.evidence, ['15/work', '16/work', '17/work'])
  assert.equal(work[6].wake, 'review')
  assert.equal(auto[0].actions.find(a => a.actor === 'chisa' && a.slot === 'counter').wake, 'fulfilled')
  assert.equal(auto[0].actions.find(a => a.actor === 'abu' && a.slot === 'counter').source, 'learned')
  assert.ok(
    auto
      .flatMap(d => d.actions)
      .filter(a => a.slot === 'invite' || a.slot === 'reply')
      .every(a => a.source === 'model'),
  )
  assert.equal(auto.at(-1).bags.summer.practice, week[6].bags.summer.practice + 5)
  assert.equal(auto.at(-1).bags.summer.money, week[6].bags.summer.money + 4)
  assert.deepEqual(
    auto.map(d => d.bags),
    control.map(d => d.bags),
  )
  const count = (days, source) => days.flatMap(d => d.actions).filter(a => a.source === source).length
  assert.equal(count(control, 'learned'), 0)
  assert.equal(count(control, 'model') - count(auto, 'model'), count(auto, 'learned'))
})

test('a private second purchase settles after sales and living charges without overwriting the first item', async t => {
  const first = await purchasedWeek(t)
  const choose = ({ slot, actor, day }) => {
    if (slot === 'route') return { action: day === 11 ? 'lemons' : 'seat' }
    if (slot === 'invite') return { action: 'pass' }
    if (slot === 'work') return { action: 'practice' }
    return { action: actor === 'summer' && day < 15 ? 'practice' : 'keep', plans: [], edits: [] }
  }
  const second = await continueWeek(await session(t), first, choose, true)
  const third = await thirdWeek(await session(t), first, second, choose, true)
  assert.equal(third[6].bags.summer.money, 12)
  assert.equal(third[6].bags.summer.lemon, 1)
  const w = await session(t)
  const days = await fourthWeek(
    w,
    first,
    second,
    third,
    view => {
      const { actor, slot, day, options, economy, bag } = view
      assert.equal(economy.remaining, 28 - day)
      const orders = Object.keys(options).filter(k => k.endsWith('+order'))
      if (actor !== 'summer') {
        assert.equal(economy.offer, undefined)
        assert.doesNotMatch(JSON.stringify(view), /录音笔/)
        assert.deepEqual(orders, [])
        if (slot === 'work') {
          assert.equal(bag.money, 0)
          assert.equal(options.practice, undefined)
          return { action: 'shift' }
        }
        return choose(view)
      }
      assert.equal(economy.offer.price, 17)
      if (slot === 'work') return { action: day === 24 ? 'practice' : 'shift' }
      if (slot === 'counter' && day === 23) {
        assert.equal(bag.money, 14)
        assert.deepEqual(orders, ['sellLemon+order'])
        return { action: 'sellLemon+order', edits: [], plans: [] }
      }
      assert.deepEqual(orders, [])
      return choose(view)
    },
    1,
  )
  for (const d of days) {
    for (const actor of actors) {
      const charges = d.actions.filter(r => r.slot === 'living' && r.actor === actor)
      assert.equal(charges.length, 1)
      assert.equal(charges[0].fee, 1)
      assert.ok(d.bags[actor].money >= 0)
    }
  }
  assert.equal(days[0].bags.summer.money, 13)
  assert.equal(days[1].bags.summer.money, 0)
  assert.equal(days[1].bags.summer.lemon, 0)
  assert.equal(days[1].bags.summer.item, toolsByOwner.summer)
  assert.equal(days[1].bags.summer.recorder, '海风便携录音笔')
  assert.equal(days[2].bags.summer.due, 1)
  assert.equal(days[2].bags.summer.takes, 1)
  assert.equal(days[3].bags.summer.due, 0)
  assert.equal(days[3].bags.summer.money, 0)
  const purchases = days.flatMap(d => d.actions).filter(a => a.purchase)
  assert.equal(purchases.length, 1)
  assert.equal(purchases[0].source, 'model')
  for (const id of ['abu', 'chisa', 'player']) assert.ok(w.history['character:' + id].every(r => !r.week?.offer))
})
