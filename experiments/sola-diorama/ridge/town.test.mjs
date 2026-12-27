import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { CoreMemoryAdapter } from '@perspectra/memory-core'
import { DEFAULT_PLAY_SETTINGS } from '../../../apps/host/src/play-settings.ts'
import { Scene } from 'three'
import { characterTurnCall } from '@perspectra/providers/chat'
import { TownLife, compileTown, townSpace } from './town-life.mjs'
import { preferences, terra, openTown } from './afternoon.mjs'
import { proposedAction, townRequest, expression, retire } from './town-decisions.mjs'
import { spots, routeTo, locationAt } from './town.js'
import { rooms } from './venues.js'
import { distance, site } from './region.js'
import { buildScenery } from './scenery.js'
import { buildGround } from './terrain.js'
import { buildWalk } from './walk.js'
import { usageTotals, percentage } from './usage.js'

const spec = await compileTown()
const space = townSpace()
async function session(t, prefs = preferences, decide = () => ({ action: 'wait', words: '', silent: true })) {
  const life = await TownLife.open(spec, space, prefs, decide)
  t.after(() => life.close())
  return life
}
async function ticks(life, n) {
  for (let i = 0; i < n; i++) await life.tick(0.05)
}
async function approach(life, id) {
  const p = life.people[id]
  for (const dx of [1.18, -1.18, 0.6, -0.6]) {
    const q = { x: p.x + dx, z: p.z, weather: life.weather }
    if (space.canStand(q.x, q.z) && space.clear(p, { ...q, place: locationAt(q) }, 1.95)) {
      await life.position(q)
      return life.command('focus', id)
    }
  }
  throw Error('no approach')
}
const say = (life, text) => life.beginTalk({ actor: 'abu', kind: 'say', text })
const answer = text => ({ speech: text, lines: [{ scope: 'direct', segments: [{ type: 'speech', text }], text }] })

test('所有家具间的有向路线在两种潮位下都可走通，换楼必经室外', () => {
  let paths = 0
  for (const from of Object.values(spots))
    for (const to of Object.values(spots)) {
      if (from === to) continue
      const route = routeTo(from, to)
      assert.ok(route.length)
      let prev = from
      const seen = new Set([from.place])
      for (const q of route) {
        const steps = Math.ceil(distance(prev, q) / 0.12)
        for (let i = 1; i <= steps; i++) {
          const x = prev.x + ((q.x - prev.x) * i) / steps,
            z = prev.z + ((q.z - prev.z) * i) / steps
          assert.ok(space.canStand(x, z, false) && space.canStand(x, z, true), from.id + ' to ' + to.id)
          seen.add(locationAt({ x, z }))
        }
        prev = q
      }
      assert.ok(distance(prev, to) < 0.01)
      assert.deepEqual([...seen], from.place === to.place ? [to.place] : [from.place, 'lane', to.place])
      paths++
    }
  assert.equal(paths, 110)
})
test('独立于镜头和玩家，三栋房子的门都能被同伴打开，走后关闭', () => {
  const ground = buildGround(),
    walk = buildWalk(ground)
  const art = buildScenery(new Scene(), ground, walk, { value: 0 })
  const player = site.field
  for (const v of rooms) {
    const q = { x: v.plot.x, z: v.front }
    const pass = () => walk.canStand(q.x, q.z, false)
    assert.equal(pass(), false)
    art.update(0, player, 1, false, false, [player, q])
    assert.equal(pass(), true)
    art.update(1, player, 1, false, false, [player])
    assert.equal(pass(), false)
    assert.equal(
      space.clear({ ...q, z: q.z - 0.5, place: v.siteId }, { ...q, z: q.z + 0.5, place: 'lane' }, 1.95),
      false,
    )
  }
})
test('三人初始习惯只在实际抵达目标时记账，往返不停步且不再询问模型', async t => {
  const prefs = {
    abu: { first: 'shelf', next: 'hotpot', repeat: true },
    chisa: { first: 'counter', next: 'stand', repeat: true },
    summer: { first: 'piano', next: 'desk', repeat: true },
  }
  const life = await session(t, prefs)
  assert.equal(life.world.habitCount, 0)
  const seen = life.npcs.map(p => [p.place])
  const prev = life.npcs.map(p => ({ x: p.x, z: p.z }))
  const visits = Object.fromEntries(life.npcs.map(p => [p.id, []]))
  let count = 0
  for (let i = 0; i < 4000; i++) {
    await life.tick(0.05)
    for (const [index, p] of life.npcs.entries()) {
      assert.ok(distance(p, prev[index]) <= 0.223)
      assert.ok(space.canStand(p.x, p.z))
      assert.equal(life.world.place(p.id), p.place)
      assert.equal(locationAt(p), p.place)
      if (p.place !== seen[index].at(-1)) seen[index].push(p.place)
      prev[index] = { x: p.x, z: p.z }
      const history = life.world.history['character:' + p.id].filter(row => row.source === 'habit')
      if (history.length > visits[p.id].length) {
        const target = spots[history.at(-1).site]
        assert.ok(distance(p, target) <= target.reach)
        visits[p.id].push(target.id)
        count++
      }
    }
    assert.equal(life.world.habitCount, count)
  }
  for (const [index, p] of life.npcs.entries()) {
    const { first, next } = prefs[p.id]
    assert.deepEqual(visits[p.id].slice(0, 2), [next, first])
    assert.deepEqual(seen[index].slice(0, 5), [
      spots[first].place,
      'lane',
      spots[next].place,
      'lane',
      spots[first].place,
    ])
  }
  const events = life.world.store.readEventPrefix(life.world.context.address)
  assert.equal(
    events.filter(
      e => e.eventType === 'character.mind-policy' && e.data.op === 'habit_result' && e.data.outcome === 'completed',
    ).length,
    count,
  )
  assert.equal(life.requests, 0)
})
test('街上叫停后不补发到达回执，双方记得当面说话，远处和迟到的回复无权提交', async t => {
  const life = await session(t)
  await assert.rejects(life.command('focus', 'summer'), /靠近/)
  await ticks(life, 450)
  assert.equal(life.people.abu.place, 'lane')
  await approach(life, 'abu')
  const p = life.people.abu,
    at = { x: p.x, z: p.z }
  assert.equal(p.goal, null)
  const first = say(life, '这条散步路线叫薄荷航线')
  assert.match(first.turn.near, /还没到达/)
  await life.finishTalk(first, answer('我听到了。'))
  const secret = '薄荷航线'
  const next = say(life, '你还记得吗？')
  const request = townRequest(life, next.turn)
  assert.match(JSON.stringify(request.context.observations), /薄荷航线/)
  assert.equal(JSON.stringify(townRequest(life, life.view(life.people.chisa))).includes(secret), false)
  assert.equal(JSON.stringify(life.snapshot()).includes(secret), false)
  for (const id of ['abu', 'player']) assert.ok(life.world.recall(id).some(v => v.text.includes(secret)))
  await ticks(life, 1100)
  assert.equal(distance(at, p), 0)
  assert.ok(!life.world.recall('abu').some(v => v.source === 'habit'))
  await life.command('leave')
  await assert.rejects(life.finishTalk(next, answer('过期的答复')), /结束/)
  assert.equal(
    life.world.recall('player').some(v => v.text.includes('过期')),
    false,
  )
})
test('沉默不会伪造台词，无新情况原地休息，天气变化再唤醒', async t => {
  const life = await session(t)
  await approach(life, 'abu')
  const turn = say(life, '我要先走了')
  const result = await life.finishTalk(turn, { silent: true })
  assert.deepEqual(result, { silent: true })
  assert.equal(life.world.recall('abu').at(-1).text, '我要先走了')
  await life.command('leave')
  await ticks(life, 210)
  const p = life.people.abu
  assert.equal(p.pendingHabit?.stay, true)
  assert.equal(life.requests, 1)
  await ticks(life, 350)
  assert.equal(life.requests, 1)
  life.weather = 'eve'
  await ticks(life, 12)
  assert.ok(life.requests > 1)
})
test('停用只影响本人现行习惯，不得把意愿当作已走完', async t => {
  const life = await session(t)
  const h = life.world.active('abu')[0]
  const op = { kind: 'mind_op', op: 'retire_habit', habitId: h.habitId, expectedVersion: h.version }
  await retire(life.world, 'abu', op)
  assert.equal(life.world.active('abu').length, 0)
  assert.equal(life.world.active('chisa').length, 1)
  assert.equal(life.world.habitCount, 0)
  await assert.rejects(retire(life.world, 'chisa', op))
  assert.equal(life.world.active('chisa').length, 1)
})
test('只提交可见受众的表达，独处叙述不进入玩家的记录', async t => {
  const life = await session(t)
  const p = life.people.abu
  const segment = { type: 'narration', text: '看了看窗边的书。' }
  const message = { kind: 'express', segments: [segment], scope: 'self' }
  const choice = proposedAction(life.view(p), { ops: [message], abstain: false })
  await life.start(p, choice)
  assert.equal(life.world.recall('abu').at(-1).text, segment.text)
  assert.ok(!life.world.recall('player').some(v => v.text === segment.text))
  assert.throws(() => expression({ ...message, scope: 'direct', addresseeIds: ['character:summer'] }, 'player'), /受众/)
  assert.equal(JSON.stringify(life.snapshot()).includes(segment.text), false)
  const move = { kind: 'world_action', actionType: 'move', parameters: { locationId: 'location:spot-piano' } }
  assert.throws(() => proposedAction(life.view(p), { ops: [move, move] }), /一项行程/)
  assert.throws(
    () => proposedAction(life.view(p), { ops: [{ kind: 'mind_op', op: 'retire_habit', habitId: 'after:piano' }] }),
    /自己/,
  )
  assert.equal(life.world.habitCount, 0)
})
test('用量只按接口实际报告的 token 加权，分开统计上下文追加与缓存命中', () => {
  const { totals, observe } = usageTotals()
  const data = (inputTokens, cacheReadTokens) => ({
    usage: { inputTokens, cacheReadTokens },
    usageReported: true,
    status: 'ok',
    durationMs: 2,
  })
  observe('talk', data(200, 100))
  assert.deepEqual(totals.talk.last, { input: 200, cached: 100 })
  observe('talk', { ...data(800, 0), segments: { rotation: 'append' } })
  assert.equal(percentage(totals.talk.last), '0.0%')
  observe('talk', data(300, -5))
  observe('talk', data(300, 331))
  observe('talk', { ...data(900, 0), usageReported: false })
  observe('decision', { status: 'failed', durationMs: 1, httpAttempts: 0 })
  assert.deepEqual([totals.talk.hits, totals.talk.measured, totals.talk.input, totals.talk.appended], [1, 2, 1000, 1])
  assert.equal(percentage(totals.talk), '10.0%')
  assert.equal(totals.talk.last, null)
  assert.equal(percentage(totals.decision), '未上报')
  assert.equal(totals.decision.attempts, 0)
})

function mockReply(t, decide) {
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body)
    assert.equal(String(url), 'http://127.0.0.1:8025/v1/chat/completions')
    sent.push(body)
    const request = decide?.(sent.length)
    const move = request === 'move' || request === 'table'
    const active = JSON.parse(body.messages.find(m => m.role === 'user').content).context
    const destinations = active.affordances.find(a => a.actionType === 'move')?.destinations
    const choice = (
      request === 'table' ? destinations.find(d => d[2] === 'location:spot-table') : destinations?.[0]
    )?.[0]
    const args = move ? { choice } : { segments: [{ type: 'speech', text: '早上好。' }] }
    const call = {
      index: 0,
      id: 'call_' + sent.length,
      type: 'function',
      function: { name: move ? 'move' : 'express', arguments: JSON.stringify(args) },
    }
    const frames = [
      { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 3000,
          completion_tokens: 50,
          total_tokens: 3050,
          prompt_tokens_details: { cached_tokens: move ? 1200 : 0 },
        },
      },
    ]
    return new Response(frames.map(f => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  return sent
}
test('实发协议沿用正式契约、角色预设和原生工具，回答经过预设，缓存来自 usage', async t => {
  const sent = mockReply(t, n => (n === 2 ? 'move' : 'express'))
  const node = (id, position) => ({ id, name: id, enabled: true, role: 'system', position, content: id + ' {{char}}' })
  const role = { nodes: [node('opening', 'beforeContext'), node('closing', 'afterContext')] }
  const roles = {
    characters: {
      'character:abu': role,
      'character:summer': {},
      'character:chisa': { nodes: [node('unrelated', 'afterContext')] },
    },
  }
  const life = await openTown(spec, space, roles, terra)
  t.after(() => life.close())
  await approach(life, 'abu')
  const meeting = say(life, '确实是一个好天气')
  const check = townRequest(life, meeting.turn)
  const result = await life.channel.talk(meeting.turn, meeting.controller.signal)
  await life.finishTalk(meeting, result)
  assert.equal(result.speech, '早上好。')
  await life.command('leave')
  const view = life.view(life.people.abu)
  const plan = await life.channel.decide(view, AbortSignal.timeout(5000))
  assert.equal(plan.action, 'visit:sofa')
  assert.equal(sent.length, 2)
  for (const body of sent) {
    const fixed = characterTurnCall(
      { ...check, toolProtocolMode: 'native_multi', context: { ...check.context, actionRules: [] } },
      true,
    ).messages[0]
    assert.equal(body.messages[0].content, fixed.content)
    assert.deepEqual(
      body.messages.map(m => m.role),
      ['system', 'system', 'user', 'system'],
    )
    assert.equal(body.messages[1].content, 'opening 阿布')
    assert.equal(body.messages.at(-1).content, 'closing 阿布')
    assert.ok(!JSON.stringify(body).includes('unrelated'))
    assert.equal(body.model, terra)
    assert.equal(body.reasoning_effort, 'none')
    assert.ok(body.tools.some(t => t.function.name === 'express'))
    assert.ok(body.tools.some(t => t.function.name === 'move'))
  }
  assert.equal(life.usage.talk.input, 3000)
  assert.equal(life.usage.decision.cached, 1200)
  assert.equal(life.usage.talk.hits, 0)
  assert.equal(life.usage.decision.hits, 1)
})

test('自主唤醒只续接已抵达的行程，保留旧消息并追加最新位置和天气', async t => {
  const sent = mockReply(t, () => 'table')
  const roles = { characters: { 'character:abu': {}, 'character:chisa': {}, 'character:summer': {} } }
  const life = await openTown(spec, space, roles, terra)
  t.after(() => life.close())
  const p = life.people.abu
  const wake = async () => {
    const view = life.view(p)
    return life.checkChoice(view, await life.channel.decide(view, AbortSignal.timeout(10000)))
  }
  await wake()
  const choice = await wake()
  assert.equal(choice.action, 'visit:table')
  assert.equal(sent[1].messages.length, sent[0].messages.length)
  assert.doesNotMatch(JSON.stringify(sent[1]), /call_1/)
  await life.start(p, choice)
  for (let i = 0; p.goal && i < 500; i++) await life.walk(p, 0.05)
  assert.equal(p.goal, null)
  assert.equal(life.world.facts.location('character:abu'), 'location:spot-table')
  life.weather = 'eve'
  await wake()
  const last = sent[2].messages
  assert.equal(life.usage.decision.appended, 2)
  assert.equal(life.usage.decision.wireAppended, 1)
  assert.deepEqual(last.slice(0, -3), sent[1].messages)
  assert.equal(last.at(-3).tool_calls[0].id, 'call_2')
  assert.equal(last.at(-2).tool_call_id, 'call_2')
  const next = JSON.parse(last.at(-1).content).context
  assert.equal(next.locationId, 'location:spot-table')
  assert.equal(next.scene.locationId, next.locationId)
  assert.equal(next.stimulus[0].content.weather, '日落时分')
  assert.ok(next.deltas.length)
  assert.equal(next.history, undefined)
  assert.doesNotMatch(JSON.stringify(life.snapshot()), /call_\d|confirm/)
})

test('同一场近景只在尾部续写已提交的表达，散场、环境改变和未交付的回合都重新取景', async t => {
  const sent = mockReply(t)
  const roles = { characters: { 'character:abu': {}, 'character:chisa': {}, 'character:summer': {} } }
  const life = await openTown(spec, space, roles, terra)
  t.after(() => life.close())
  await approach(life, 'abu')
  const talk = async (text, commit = true) => {
    const meeting = say(life, text)
    const answer = await life.channel.talk(meeting.turn, meeting.controller.signal)
    if (commit) assert.deepEqual(await life.finishTalk(meeting, answer), { speech: '早上好。' })
    else meeting.controller.abort()
    return sent.at(-1).messages
  }
  const first = await talk('一阵风')
  const second = await talk('两朵云')
  const third = await talk('三片叶子')
  assert.deepEqual(second.slice(0, -3), first)
  assert.deepEqual(third.slice(0, -3), second)
  assert.deepEqual(
    second.slice(-3).map(m => m.role),
    ['assistant', 'tool', 'user'],
  )
  const call = second.at(-3).tool_calls[0]
  assert.equal(life.usage.talk.wireAppended, 2)
  assert.equal(call.id, 'call_1')
  assert.equal(call.function.name, 'express')
  assert.equal(JSON.parse(call.function.arguments).segments[0].text, '早上好。')
  assert.equal(second.at(-2).tool_call_id, call.id)
  assert.equal(JSON.parse(second.at(-2).content).status, 'accepted')
  assert.equal(third.at(-2).tool_call_id, 'call_2')
  assert.match(second.at(-1).content, /两朵云/)
  assert.doesNotMatch(second.at(-1).content, /一阵风|早上好|deltas/)
  const normal = messages => {
    assert.equal(messages.length, first.length)
    assert.doesNotMatch(JSON.stringify(messages), /call_\d|未提交的口令/)
  }
  await talk('未提交的口令', false)
  normal(await talk('换个话题'))
  life.weather = 'eve'
  const evening = await talk('太阳落山了')
  normal(evening)
  assert.match(JSON.stringify(evening), /日落时分/)
  assert.deepEqual((await talk('继续聊')).slice(0, -3), evening)
  await life.command('leave')
  await approach(life, 'abu')
  const meeting = life.beginTalk({ actor: 'abu', kind: 'meet', text: '' })
  await life.finishTalk(meeting, await life.channel.talk(meeting.turn, meeting.controller.signal))
  const greeting = sent.at(-1).messages
  normal(greeting)
  assert.deepEqual((await talk('重新打招呼')).slice(0, -3), greeting)
  assert.doesNotMatch(JSON.stringify(life.snapshot()), /call_\d|未提交的口令/)
})

test('近期原文跟随 Core 归档，跨整理阈值的一轮先交给记忆，不提前剪掉历史', async t => {
  const sent = mockReply(t)
  // Observe the real queue without launching memory model calls in an offline test.
  const queued = []
  t.mock.method(CoreMemoryAdapter.prototype, 'startPending', function () {
    queued.push(this.hasPendingCompaction)
  })
  const roles = { characters: { 'character:abu': {}, 'character:chisa': {}, 'character:summer': {} } }
  const life = await openTown(spec, space, roles, terra)
  const dir = life.world.dir.path
  t.after(async () => {
    await life.close()
    assert.equal(existsSync(dir), false)
  })
  const measurements = []
  const observe = life.observeUsage
  life.observeUsage = (kind, result) => {
    observe(kind, result)
    measurements.push(result.segments)
  }
  await approach(life, 'abu')
  for (let i = 0; i < 36; i += 4) {
    const lines = Array.from({ length: 4 }, (_, j) => ({
      actor: 'player',
      text: (i + j ? '晚风' + (i + j) : '第一条约定') + '。'.repeat(90),
    }))
    await life.world.converse('player', 'abu', lines)
  }
  const { turn, controller } = say(life, '还记得第一条吗？')
  const talk = n => life.channel.talk({ ...turn, setting: '晴'.repeat(n) }, controller.signal)
  await talk(0)
  await talk(26000)
  const { memoryTriggerTokens } = DEFAULT_PLAY_SETTINGS
  await talk(memoryTriggerTokens - measurements[0].requestTokens + 1400)
  assert.deepEqual(
    measurements.map(m => m.rotation),
    ['initial', 'append', 'append'],
  )
  assert.ok(measurements[1].requestTokens > 24000 && measurements[1].requestTokens < memoryTriggerTokens)
  assert.ok(measurements[2].requestTokens > memoryTriggerTokens)
  assert.deepEqual(queued, [false, false, true])
  for (const body of sent) {
    const { context } = JSON.parse(body.messages.find(m => m.role === 'user').content)
    assert.deepEqual(context.memories, [])
    assert.match(JSON.stringify(context.history), /第一条约定/)
    assert.equal('providerWindow' in context, false)
  }
  const memory = life.world.engine.options.scope.resolve('memory')
  const cutoff = memory.inspect('character:abu', 0, 0).maintenance.pendingPrefix
  assert.ok(cutoff > 0)
  assert.equal(memory.inspect('character:chisa', 0, 0).maintenance.pendingPrefix, null)
  const recent = townRequest(life, turn, cutoff).context
  assert.ok(recent.observations.length > 0)
  assert.ok([...recent.observations, ...recent.selfObservations].every(row => row.sourceSeq > cutoff))
  assert.doesNotMatch(JSON.stringify(townRequest(life, life.view(life.people.chisa))), /第一条约定/)
  assert.doesNotMatch(JSON.stringify(life.snapshot()), /第一条约定|providerWindow/)
})
