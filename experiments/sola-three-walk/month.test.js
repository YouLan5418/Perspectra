import test from 'node:test'
import assert from 'node:assert/strict'
import { available, conditions, monthProgress, monthView, monthlyOpening, reconsider } from './month.mjs'
import { GoalWake, endedReason } from './goal-wake.mjs'
import { learnedChoice, scopes } from './week-habits.mjs'
import { conflicts, objectives, pressureLevels, temporary, termMenu, termReceipt } from './month-pressure.mjs'
import { WalkWorld, compileWalk } from './world.mjs'

const row = (actor, day, action, slot = 'counter', more = {}) => ({ week: { actor, day, slot, action, ...more } })
const dawn = (actor, day) => row(actor, day, 'living', 'living', monthlyOpening(day, actor))

test('私人压力只在有现成机会且余量变紧时升档；同档、缓解与其他人的状态不会重复打断', async () => {
  const w = await WalkWorld.open(await compileWalk())
  try {
    const watch = new GoalWake(true, true)
    await watch.open(w, 29)
    const goal = { start: 29, end: 38, metric: 'earn', status: '进行中', value: 2, target: 8 }
    const levels = (day, options = { practice: 1, shift: 1 }) => pressureLevels({ 目标: goal }, day, options)
    assert.deepEqual(levels(34), [])
    assert.deepEqual(levels(35, { practice: 1 }), [])
    const rise = (day, slot = 'work') => watch.rising(w, day, slot, { abu: [], chisa: [], summer: levels(day) })
    const first = await rise(35)
    assert.equal(first.summer[0].gap, 6)
    assert.equal(first.summer[0].level, 1)
    assert.equal(conflicts(first.summer, 'practice'), true)
    assert.equal(conflicts(first.summer, 'shift'), false)
    assert.deepEqual(first.chisa, [])
    const events = w.store.readEventPrefix(w.context.address)
    assert.equal(
      watch.status.known(events, 'character:chisa').some(s => s.holderId === 'character:summer'),
      false,
    )
    assert.deepEqual((await rise(35)).summer, [])
    assert.equal((await rise(36)).summer[0].level, 2)
    assert.equal((await rise(37)).summer[0].level, 3)
    assert.deepEqual((await rise(38)).summer, [])
    goal.value = 7
    assert.deepEqual((await rise(38)).summer, [])
    const atCounter = await watch.rising(w, 38, 'counter', { summer: levels(38, { sellLemon: 1, trial: 1 }) })
    assert.equal(atCounter.summer[0].gap, 1)
    assert.equal(conflicts(atCounter.summer, 'sellLemon'), false)
    assert.deepEqual(levels(39), [])
    assert.equal(
      pressureLevels({ 练琴: { ...goal, metric: 'practice', value: 1, target: 4 } }, 35, { practice: 1 })[0].level,
      1,
    )
  } finally {
    await w.close()
  }
})

test('临时工作绑定本人、天气地点和目标批次，结束后释放，换目标与下个同名目标均不继承', () => {
  const work = { shift: '兼职', practice: '练琴' }
  const g = { metric: 'earn', start: 29, end: 38, status: '进行中', target: 8, value: 2 }
  const goals = objectives({ long: [{}, {}], short: [{}, g] }, null)
  const key = '临时到近期乙结束'
  assert.deepEqual(termMenu(goals, 35, work), { [key]: ['shift'] })
  assert.deepEqual(termMenu(goals, 38, work), {})
  assert.equal(termReceipt(key, goals, 'practice', 35).termRejected, true)
  const accepted = termReceipt(key, goals, 'shift', 35)
  const log = [row('summer', 35, 'shift', 'work', { ...accepted, scope: key, condition: '晴天长椅', source: 'model' })]
  const get = (a = 'summer', c = '晴天长椅', targets = goals, options = work) =>
    temporary(log, a, 'work', c, targets, options)
  assert.equal(get('abu'), undefined)
  assert.equal(get('summer', '雨天长椅'), undefined)
  assert.equal(get().action, 'shift')
  assert.deepEqual(get('summer', '晴天长椅', goals, { practice: 1 }), { unavailable: true })
  assert.deepEqual(get('summer', '晴天长椅', {}), { release: '35/work' })
  assert.equal(get('summer', '晴天长椅', { [key]: { ...g, start: 49, end: 58 } }).release, '35/work')
  log.push(row('summer', 36, 'practice', 'work', { condition: '晴天长椅', scope: scopes[1] }))
  assert.equal(get().action, 'shift')
  log.push(row('summer', 37, 'practice', 'work', { condition: '晴天长椅', release: '35/work' }))
  assert.equal(get(), undefined)
})

test('柜台可临时绑定同一笔回执里的新愿望，取消或改写后终止，缺货不执行，成交条件变化要重选', () => {
  const key = '临时到本次新愿望结束'
  const plan = { op: 'create', metric: 'trial', amount: 5 }
  const options = { trial: '试送', sellLemon: '卖香柠' }
  assert.deepEqual(termMenu({}, 49, options, { trial: '试送' }), { [key]: ['trial'] })
  assert.equal(termReceipt(key, {}, 'trial', 49).termRejected, true)
  assert.equal(termReceipt(key, {}, 'trial', 49, { op: 'cancel' }).termRejected, true)
  const accepted = termReceipt(key, {}, 'trial', 49, plan)
  const log = [row('chisa', 49, 'trial', 'counter', { ...accepted, scope: key, sale: '香柠', source: 'model', plan })]
  const get = (start, value = '香柠') =>
    temporary(
      log,
      'chisa',
      'counter',
      undefined,
      objectives({ long: [], short: [] }, start ? { start, metric: 'trial', progress: 1, amount: 5 } : null),
      options,
      { matches: v => v === value },
    )
  assert.equal(get(49).action, 'trial')
  assert.equal(get(49, '无').interrupt, 'sale')
  assert.equal(get(50).release, '49/counter')
  assert.equal(get(null).release, '49/counter')
  assert.equal(
    temporary(log, 'chisa', 'counter', undefined, { [accepted.term.key]: { start: 49, metric: 'trial' } }, { keep: 1 })
      .unavailable,
    true,
  )
})

test('本人实际能卖的东西变化才中断同条件习惯，三次以上照常执行，恢复原状后可继续', async () => {
  const w = await WalkWorld.open(await compileWalk())
  try {
    const watch = new GoalWake(true)
    await watch.open(w, 29)
    for (const id of ['abu', 'chisa', 'summer']) {
      await w.move(id, 'cafe')
      await w.visit(id, 'drink')
    }
    const options = { keep: '留存' }
    const menus = { abu: { sellFish: '鱼' }, chisa: { sellLemon: '香柠' }, summer: options }
    const first = await watch.counter(w, 29, menus)
    const before = w.store.head(w.context.address).headSeq
    await watch.counter(w, 30, menus)
    assert.equal(w.store.head(w.context.address).headSeq, before)
    assert.equal(first.summer.matches('无'), true)
    assert.equal(first.summer.matches(first.abu.value), false)
    const log = [48, 49, 52].map(day => row('summer', day, 'keep', 'counter', { source: 'model', sale: '无' }))
    const choose = sale => learnedChoice(log, 'summer', 'counter', undefined, menus.summer, { closed: [] }, true, sale)
    for (const day of [53, 54, 55, 56]) {
      const learned = choose(first.summer)
      assert.equal(learned.interrupt, undefined)
      assert.deepEqual(learned.evidence, ['48/counter', '49/counter', '52/counter'])
      log.push(row('summer', day, 'keep', 'counter', { source: 'learned', learned, sale: '无' }))
    }
    menus.summer = { ...options, sellLemon: '香柠' }
    const changed = await watch.counter(w, 57, menus)
    assert.equal(choose(changed.summer).interrupt, 'sale')
    assert.equal(changed.abu.matches(first.abu.value), true)
    log.push(row('summer', 57, 'sellLemon', 'counter', { source: 'model', sale: '香柠', scope: scopes[1] }))
    assert.equal(choose(changed.summer).interrupt, 'sale')
    menus.summer = options
    const again = await watch.counter(w, 58, menus)
    assert.equal(choose(again.summer).interrupt, undefined)
    log[0].week.sale = '香柠'
    assert.equal(choose(again.summer), undefined)
  } finally {
    await w.close()
  }
})

test('一次明示可续用、改用或停用，临时选择不等于确认，后续新目标结束仍会触发', () => {
  const condition = '晴天长椅'
  const options = { shift: '兼职', practice: '练琴' }
  const ended = { day: 55, actor: 'summer', metric: 'earn', status: '完成' }
  const month = { long: [], short: [ended] }
  const log = [51, 52, 55].map(day => row('summer', day, 'shift', 'work', { condition, source: 'model' }))
  const choose = () => learnedChoice(log, 'summer', 'work', condition, options, { closed: [] }, true)
  const reason = () => endedReason([ended], 'summer', choose(), month, null)
  assert.equal(reason(), ended)
  const decision = row('summer', 56, 'shift', 'work', { condition, source: 'model', scope: scopes[1] })
  log.push(decision)
  assert.equal(reason(), ended)
  decision.week.scope = scopes[0]
  assert.equal(reason(), undefined)
  assert.deepEqual(choose().evidence, ['56/work'])
  const later = { ...ended, day: 57 }
  assert.equal(endedReason([ended, later], 'summer', choose(), month, null), later)
  decision.week.action = 'practice'
  assert.equal(choose().action, 'practice')
  decision.week.scope = scopes[2]
  assert.equal(choose(), undefined)
  for (const day of [57, 58]) log.push(row('summer', day, 'shift', 'work', { condition, source: 'model' }))
  assert.equal(choose(), undefined)
  log.push(row('summer', 59, 'shift', 'work', { condition, source: 'model' }))
  assert.deepEqual(choose().evidence, ['57/work', '58/work', '59/work'])
})

test('已结束目标只打断本人对应的旧习惯，三次新的自主决定可重新养成', () => {
  const ended = { actor: 'summer', day: 54, metric: 'earn', status: '完成' }
  const old = { action: 'shift', evidence: ['51/work', '52/work', '56/work'] }
  const month = { long: [], short: [ended] }
  assert.equal(endedReason([ended], 'summer', old, month, null), ended)
  assert.equal(endedReason([ended], 'abu', old, month, null), undefined)
  assert.equal(endedReason([ended], 'summer', { ...old, action: 'study' }, month, null), undefined)
  assert.equal(endedReason([ended], 'summer', old, month, { metric: 'shift' }), undefined)
  assert.equal(
    endedReason([ended], 'summer', old, { ...month, short: [ended, { metric: 'earn', status: '进行中' }] }, null),
    undefined,
  )
  assert.equal(
    endedReason([ended], 'summer', { ...old, evidence: ['55/work', '56/work', '57/work'] }, month, null),
    undefined,
  )
  assert.equal(
    endedReason(
      [ended],
      'summer',
      { action: 'sellFish', evidence: ['54/counter', '55/counter', '56/counter'] },
      month,
      null,
    ),
    ended,
  )
})

test('重复备餐仍服务于同类自拟或长期目标时继续自动执行', () => {
  const ended = { actor: 'chisa', day: 34, metric: 'cook', status: '完成' }
  const old = { action: 'cookLemon', evidence: ['32/counter', '33/counter', '34/counter'] }
  const month = { long: [{ metric: 'cook', status: '进行中' }], short: [ended] }
  assert.equal(endedReason([ended], 'chisa', old, month, null), undefined)
  month.long[0].status = '完成'
  assert.equal(endedReason([ended], 'chisa', old, month, { metric: 'cook' }), undefined)
  assert.equal(endedReason([ended], 'chisa', old, month, { metric: 'trial' }), ended)
})

test('实际提交私人状态后触发，已完成与到期均有效，初值、同值和未告知的旧状态不会唤醒', async () => {
  const w = await WalkWorld.open(await compileWalk())
  try {
    const watch = new GoalWake()
    await watch.open(w, 29)
    assert.equal(watch.ends.length, 0)
    const log = [dawn('abu', 29), dawn('chisa', 29), dawn('summer', 29)]
    for (const d of [29, 30, 31]) log.push(row('abu', d, 'bakeStars'))
    const result = day => ({
      day,
      month: Object.fromEntries(['abu', 'chisa', 'summer'].map(a => [a, monthProgress(log, a, day, true)])),
    })
    assert.deepEqual(await watch.closeDay(w, result(31)), [
      { actor: 'abu', day: 31, key: 'short-0', metric: 'bakeStars', status: '完成' },
    ])
    const { store, address } = w.context
    const event = store.readEventPrefix(address).findLast(e => e.eventType === 'status.updated')
    assert.deepEqual(event.data.reveals, [
      { holderId: 'character:abu', observerId: 'character:abu', key: 'short-0', value: '完成' },
    ])
    assert.deepEqual(await watch.closeDay(w, result(31)), [])
    const expired = await watch.closeDay(w, result(34))
    assert.deepEqual(
      expired.map(g => [g.actor, g.status]),
      [
        ['chisa', '到期未完成'],
        ['summer', '到期未完成'],
      ],
    )
    await watch.closeDay(w, result(38))
    await watch.open(w, 39)
    log.push(dawn('abu', 39), dawn('chisa', 39), dawn('summer', 39))
    // The previous value still matches the trigger, but a private write without a reveal
    // has made the owner's knowledge stale. Never infer the missing 'from' from truth.
    await w.commit('test-private-status', (_, owner) => [
      {
        eventType: 'status.updated',
        eventVersion: 1,
        data: {
          source: { kind: 'cycle', cycleId: owner },
          changes: [{ holderId: 'character:abu', key: 'short-0', value: '进行中' }],
          reveals: [],
        },
      },
    ])
    const next = await watch.closeDay(w, result(44))
    assert.deepEqual(
      next.map(g => g.actor),
      ['chisa', 'summer'],
    )
  } finally {
    await w.close()
  }
})

test('每起停用事件只限制对应选项，首尾两天生效，恢复日放行', () => {
  for (const [from, to, slot, blocked, allowed] of [
    [29, 31, 'counter', ['trial'], ['cookLemon']],
    [30, 32, 'work', ['practice'], ['study', 'shift']],
    [30, 32, 'invite', ['abu:score', 'chisa:piano'], ['abu:album', 'chisa:cake', 'pass']],
    [39, 41, 'counter', ['sellFish', 'sellLemon'], ['cookFish', 'cookLemon']],
    [46, 48, 'work', ['shift'], ['practice', 'rest']],
    [50, 52, 'counter', ['bakeStars'], ['sellFish', 'cookFish']],
  ]) {
    const options = Object.fromEntries([...blocked, ...allowed].map(k => [k, k]))
    for (const day of [from - 1, to + 1]) assert.deepEqual(available(day, slot, { ...options }), options)
    for (let day = from; day <= to; day++) assert.deepEqual(Object.keys(available(day, slot, { ...options })), allowed)
    assert.ok(conditions(to + 1).notices.length)
  }
  assert.deepEqual(available(51, 'invite', { 'chisa:stars': '分享' }), { 'chisa:stars': '分享' })
  assert.equal(
    conditions(29).notices.some(s => s.includes('排练室')),
    false,
  )
  assert.equal(
    conditions(32).notices.some(s => s.includes('归还')),
    true,
  )
  assert.deepEqual(conditions(46).codes, ['detour', 'job'])
  assert.deepEqual(conditions(48).codes, ['job'])
  assert.equal(
    Array.from({ length: 30 }, (_, i) => conditions(i + 29).fee).reduce((a, b) => a + b),
    35,
  )
})

test('月目标只认本人的当期回执，邀请和做客均不记作请客，收入按毛额计算', () => {
  const log = [
    row('abu', 28, 'shareStars', 'meet'),
    dawn('abu', 29),
    dawn('summer', 29),
    row('summer', 29, 'share', 'meet', { other: 'abu' }),
    row('abu', 30, 'summer:stars', 'invite'),
    row('abu', 31, 'shareStars', 'meet', { other: 'summer' }),
    row('abu', 32, 'shift', 'work'),
    row('abu', 32, 'sellFish'),
    row('abu', 33, 'bakeStars'),
    row('abu', 34, 'sellLemon'),
    row('abu', 35, 'share', 'meet'),
    row('abu', 36, 'sellFish'),
  ]
  const then = monthProgress(log, 'abu', 34)
  assert.deepEqual(
    then.long.map(g => g.value),
    [1, 1],
  )
  assert.deepEqual([then.short[1].value, then.short[1].met], [9, 34])
  const later = monthProgress(log, 'abu', 36)
  assert.deepEqual(
    later.long.map(g => g.value),
    [2, 1],
  )
  assert.deepEqual([later.short[1].value, later.short[1].met], [13, 34])
  assert.equal(JSON.stringify(monthView(log, 'abu', 34)).includes('音乐交流会'), false)
})

test('截止日当天允许完成，夜间结算后不能补记，新一轮清空优先意向', () => {
  const log = [
    dawn('summer', 29),
    row('summer', 29, 'practice', 'work'),
    row('summer', 33, 'practice', 'work'),
    row('summer', 34, 'keep', 'counter', { focus: '近期甲' }),
    row('summer', 35, 'practice', 'work'),
    row('summer', 38, 'sellFish'),
    dawn('summer', 39),
  ]
  assert.equal(monthProgress(log, 'summer', 34).short[0].status, '进行中')
  assert.equal(monthProgress(log, 'summer', 34, true).short[0].status, '到期未完成')
  assert.equal(monthView(log, 'summer', 38).当前侧重, '近期甲')
  const next = monthProgress(log, 'summer', 39)
  assert.equal(next.focus, '兼顾')
  assert.equal(next.long[0].value, 3)
  assert.deepEqual(
    next.short.map(g => [g.value, g.status]),
    [
      [2, '到期未完成'],
      [4, '到期未完成'],
      [0, '进行中'],
      [0, '进行中'],
    ],
  )
  const onTime = monthProgress([...log, row('summer', 34, 'practice', 'work')], 'summer', 34, true)
  assert.equal(onTime.short[0].met, 34)
})

test('习惯在换目标、相关事件和收获不匹配时交还本人，平稳日不额外唤醒', () => {
  assert.equal(reconsider([], 'chisa', 29, 'counter'), 'period')
  assert.equal(reconsider([], 'chisa', 32, 'counter'), 'event')
  assert.equal(reconsider([], 'abu', 32, 'counter'), undefined)
  assert.equal(reconsider([], 'summer', 33, 'work'), 'event')
  assert.equal(reconsider([], 'summer', 34, 'work'), undefined)
  assert.equal(reconsider([], 'abu', 46, 'work'), 'event')
  assert.equal(reconsider([], 'abu', 48, 'counter'), 'event')
  const log = [row('abu', 37, 'pick', 'work'), row('chisa', 37, 'fish', 'work')]
  assert.equal(reconsider(log, 'abu', 37, 'counter', { action: 'sellFish' }), 'harvest')
  assert.equal(reconsider(log, 'abu', 37, 'counter', { action: 'sellLemon' }), undefined)
  assert.equal(reconsider(log, 'abu', 37, 'counter', { action: 'bakeStars' }), undefined)
})
