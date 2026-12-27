import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'
import { Life } from './life.mjs'
import { layout } from './layout.js'
import { dist } from './navigation.js'
import { checkPlan, planRequest } from './gemini.mjs'
import { names, places } from './encounters.js'

// Same engine bundle and SQLite transactions as the local server. No live model or personal world pack required.
const dir = mkdtempDisposableSync(join(import.meta.dirname, '.walk-test-'))
after(() => dir.remove())
const outfile = join(dir.path, 'world.mjs')
await build({
  ...backendBundleOptions,
  entryPoints: [join(import.meta.dirname, 'world.mjs')],
  outfile,
  tsconfig: join(import.meta.dirname, '../../tsconfig.json'),
})
const { compileWalk, WalkWorld } = await import(pathToFileURL(outfile).href)
const spec = await compileWalk()
async function session(t, decide) {
  const life = new Life(await WalkWorld.open(spec), decide)
  t.after(() => life.close())
  if (!decide) life.remaining = 0
  return life
}
const tick = async (life, n) => {
  for (let i = 0; i < n; i++) await life.tick(0.05)
}
const pos = (place, x, z) => ({ place, x, z, weather: 'sun' })
const command = (action, words = '') => ({ action, words })

test('slow providers: each actor gets only one pending request; two slots total; pause cancels and invalidates old results', async t => {
  const pending = []
  const life = await session(
    t,
    (view, signal) => new Promise(resolve => pending.push({ actor: view.actor, signal, resolve })),
  )
  await tick(life, 160)
  assert.deepEqual(
    pending.map(p => p.actor),
    ['abu', 'chisa'],
  )
  assert.equal(life.remaining, 22)
  const time = life.time
  await life.command('pause')
  for (const p of pending) {
    assert.equal(p.signal.aborted, true)
    p.resolve(command('visit:piano'))
  }
  await tick(life, 120)
  assert.equal(life.time, time)
  assert.equal(pending.length, 2)
  await life.command('resume')
  await tick(life, 10)
  assert.equal(pending.length, 4)
  assert.equal(life.people.abu.goal, null)
  assert.equal(life.remaining, 20)
})
test('autonomy budget never replenishes on pause or retry; invalid answers stop further requests', async t => {
  let count = 0
  const life = await session(t, () => {
    count++
    return command('wait')
  })
  await tick(life, 1800)
  assert.equal(count, 24)
  assert.equal(life.remaining, 0)
  await life.command('pause')
  await life.command('resume')
  await tick(life, 200)
  assert.equal(count, 24)
  life.decide = () => {
    count++
    return command('teleport')
  }
  await life.command('extend')
  await tick(life, 400)
  assert.equal(life.problem, true)
  assert.ok(count >= 25 && count <= 26)
  assert.equal(life.people.abu.place, 'lane')
})
test('every interaction point is reachable; a real NPC goes through the doors and crosses the bridge, nobody teleports', async t => {
  for (const place of Object.keys(places)) {
    const { floor, spots } = layout(place)
    for (const item of spots) {
      const route = floor.route({ x: 0, z: 3.44 }, item.aim)
      assert.ok(route.length)
      assert.ok(dist(route.at(-1), item) <= item.reach)
    }
  }
  const life = await session(t)
  const p = life.people.chisa
  await life.start(p, command('visit:piano'))
  const path = ['cafe']
  let bridge = false
  const floors = Object.fromEntries(Object.keys(places).map(k => [k, layout(k).floor]))
  for (let i = 0; i < 500 && p.goal; i++) {
    const previous = { ...p }
    await life.tick(0.05)
    assert.equal(life.world.place(p.id), p.place)
    assert.ok(floors[p.place].open(p))
    if (previous.place !== p.place) path.push(p.place)
    else {
      assert.ok(dist(p, previous) < 0.16)
      assert.ok(floors[p.place].visible(previous, p))
    }
    if (p.place === 'lane' && p.x > 25.4 && p.x < 32.6) {
      bridge = true
      assert.ok(p.z > 3.18 && p.z < 5.47)
    }
  }
  assert.equal(bridge, true)
  assert.deepEqual(path, ['cafe', 'lane', 'hall'])
  assert.equal(p.status, '在钢琴前读谱')
  assert.equal(life.snapshot().people.length, 3)
  assert.equal(life.world.memory(p.id).at(-1).place, 'hall')
})
test('a lost target is sought at the last sighting; a different room and an occluded position are not revealed', async t => {
  const life = await session(t)
  const p = life.people.abu
  await life.position(pos('lane', 4, 3.84))
  life.sense(p)
  await life.start(p, command('meet:player', '有人吗？'))
  await life.position(pos('hall', 0, 3.44))
  await tick(life, 75)
  assert.equal(p.place, 'lane')
  assert.ok(dist(p, { x: 4, z: 3.84 }) < 0.01)
  assert.match(life.world.memory('abu').at(-1).text, /没能找到/)
  assert.equal(life.world.memory('player').length, 0)
  assert.doesNotMatch(life.view(p).sightings.join(), /排练室/)
  await life.position(pos('lane', -5.4, 2.5))
  life.sense(p)
  assert.equal(p.seen.player.x, 4)
})
test('a face-to-face interruption cancels an in-flight decision; conversation belongs only to the two participants', async t => {
  const pending = []
  const life = await session(t, (view, signal) => new Promise(resolve => pending.push({ view, resolve, signal })))
  await tick(life, 18)
  await life.command('focus', 'abu')
  assert.equal(pending[0].signal.aborted, true)
  pending[0].resolve(command('visit:piano'))
  const chat = life.beginTalk({ actor: 'abu', kind: 'say', text: '记住绰号「纸船」' })
  await life.finishTalk(chat, { speech: '纸船，我知道了。' })
  await life.command('leave')
  await tick(life, 35)
  const again = pending.find((p, i) => i > 0 && p.view.actor === 'abu')
  assert.match(JSON.stringify(again.view.memory), /纸船/)
  assert.equal(life.people.abu.goal, null)
  assert.doesNotMatch(JSON.stringify(life.view(life.people.chisa)), /纸船/)
  assert.doesNotMatch(JSON.stringify(life.snapshot()), /纸船/)
  assert.equal(life.world.memory('player').length, 2)
  assert.throws(() => life.beginTalk({ actor: 'chisa', kind: 'meet' }))
})
test('a directed NPC exchange is not projected as public dialogue; public choices have no access to other role presets', async t => {
  const life = await session(t)
  const p = life.people.abu
  await life.start(p, command('seek:chisa:cafe', '今天吃什么？'))
  await tick(life, 220)
  assert.match(JSON.stringify(life.world.memory('chisa')), /今天吃什么/)
  assert.doesNotMatch(JSON.stringify(life.snapshot()), /今天吃什么/)
  const cast = Object.fromEntries(Object.keys(names).map(id => [id, { name: names[id], voice: 'voice-' + id }]))
  const view = life.view(life.people.summer)
  const body = JSON.stringify(planRequest(cast, view))
  assert.doesNotMatch(body, /今天吃什么|voice-chisa|voice-abu/)
  assert.match(body, /voice-summer/)
  assert.throws(() => checkPlan(view, command('move:home')))
  assert.deepEqual(checkPlan(view, command('visit:cake', '移走物品')), command('visit:cake'))
})
test('a signed note appears only after arrival, other characters find it at the case; no scripted handoff', async t => {
  const life = await session(t)
  const p = life.people.summer
  await life.start(p, command('note', '窗边留了空位。'))
  assert.equal(life.world.board.note, '')
  await assert.rejects(life.command('inspect', 'case'))
  await tick(life, 120)
  assert.match(life.world.board.note, /夏空.*空位/)
  assert.doesNotMatch(JSON.stringify(life.view(life.people.chisa)), /空位/)
  await life.position(pos('hall', -4.157, 2.28))
  assert.match((await life.command('inspect', 'case')).note, /空位/)
  await life.start(life.people.chisa, command('visit:case'))
  await tick(life, 460)
  assert.match(JSON.stringify(life.world.memory('chisa')), /空位/)
  assert.ok(dist(p, life.people.chisa) > 1)
})
test('nearby gift is committed with speech; leaving the conversation before it completes changes neither', async t => {
  const life = await session(t)
  await assert.rejects(life.command('inspect', 'drink'))
  await life.position(pos('cafe', 1.42, -0.018))
  await life.command('inspect', 'drink')
  await life.position(pos('hall', 0, 1.4))
  await life.command('focus', 'summer')
  const cancelled = life.beginTalk({ kind: 'offer', actor: 'summer' })
  await life.command('leave')
  await assert.rejects(life.finishTalk(cancelled, { speech: '收到了', action: 'accept' }))
  assert.equal(life.world.board.hand, '香柠苏打')
  assert.equal(life.world.memory('summer').length, 0)
  await life.command('focus', 'summer')
  const live = life.beginTalk({ kind: 'offer', actor: 'summer' })
  await life.finishTalk(live, { speech: '拿着这枚书签吧。', action: 'exchange' })
  assert.equal(life.world.board.hand, '干花书签')
  assert.match(JSON.stringify(life.world.memory('player')), /拿着这枚书签/)
  assert.throws(() => life.beginTalk({ kind: 'offer', actor: 'summer' }))
})

// Same ten actions in both branches, based on the first live sample. The decision callback
// is a deterministic stand-in so endpoint latency cannot lower the number of requests.
test('paired replay: the same ten completed actions cost ten decisions without habits and eight with them', async t => {
  const plans = {
    abu: ['meet:player', 'visit:cake', 'visit:drink'],
    chisa: ['visit:drink', 'visit:cake', 'visit:lemons', 'meet:player'],
    summer: ['visit:piano', 'visit:case', 'seek:player:lane'],
  }
  async function play(enabled) {
    let calls = 0
    const requests = []
    const game = await session(t, view => {
      calls++
      requests.push(view.actor)
      const index = game.world.memory(view.actor).filter(m => m.actor === view.actor).length
      const action = plans[view.actor][index]
      assert.ok(action && Object.hasOwn(view.options, action))
      return {
        action,
        words: action.startsWith('visit:') ? '' : '你好。',
        habit: index === 0 && view.actor !== 'abu' ? plans[view.actor][1] : 'none',
      }
    })
    await game.command('habits', enabled)
    const done = id => game.world.memory(id).filter(m => m.actor === id)
    for (let i = 0; i < 1400; i++) {
      await game.tick(0.05)
      for (const p of game.npcs) if (done(p.id).length === plans[p.id].length) p.due = Infinity
      if (game.problem || game.npcs.every(p => p.due === Infinity)) break
    }
    const actions = game.npcs.flatMap(({ id }) =>
      done(id).map(({ site, place, text, to }) => [id, place, site, to, text]),
    )
    assert.equal(game.problem, false, JSON.stringify(requests))
    assert.equal(actions.length, 10)
    assert.equal(calls, game.snapshot().habits.requests)
    assert.equal(game.remaining, 24 - calls)
    return { actions, calls, hits: game.snapshot().habits.completed }
  }
  const before = await play(false),
    after = await play(true)
  assert.deepEqual(after.actions, before.actions)
  assert.deepEqual([before.calls, before.hits, after.calls, after.hits], [10, 0, 8, 2])
})

const readThenCase = { ...command('visit:piano'), habit: 'visit:case' }
async function until(life, ready) {
  for (let i = 0; i < 550 && !ready(); i++) await life.tick(0.05)
  assert.ok(ready(), 'condition not reached within the simulated interval')
}
test('only the actor can adopt a same-room routine, backed by personal evidence; the habit commits at the destination', async t => {
  const life = await session(t)
  const p = life.people.summer
  await life.start(p, readThenCase)
  assert.deepEqual(life.world.active('summer'), [])
  await until(life, () => !!p.pendingHabit)
  assert.equal(life.world.active('summer').length, 1)
  assert.equal(life.world.usual('summer', 'piano').to, 'case')
  assert.deepEqual(life.world.active('abu'), [])
  assert.deepEqual(life.view(life.people.chisa).habits, [])
  assert.doesNotMatch(JSON.stringify(life.snapshot()), /读谱后|after:piano/)
  assert.equal(await life.world.arrive('summer', 'piano', 'cake'), false)
  await until(life, () => !!p.goal?.routine)
  assert.equal(life.world.habitCount, 0)
  assert.equal(life.world.memory('summer').length, 1)
  const frozen = { x: p.x, z: p.z }
  await life.command('pause')
  await tick(life, 100)
  assert.equal(dist(frozen, p), 0)
  await life.command('resume')
  await until(life, () => life.world.habitCount === 1)
  assert.equal(life.world.clock.stats.habitCommits, 1)
  assert.match(life.world.memory('summer').at(-1).text, /读到便签/)
  assert.equal(life.world.memory('summer').at(-1).source, 'habit')
  assert.equal(life.world.memory('abu').length, 0)
  // With no further budget there are no free loops.
  await tick(life, 600)
  assert.equal(life.world.habitCount, 1)
  await life.start(p, { ...readThenCase, habit: 'keep' })
  await until(life, () => life.world.habitCount === 2)
  assert.equal(life.world.active('summer')[0].version, 1)
  await life.start(p, { ...readThenCase, habit: 'none' })
  await tick(life, 280)
  assert.equal(life.world.habitCount, 2)
  assert.equal(p.status, '在钢琴前读谱')
})
test('a real stimulus preempts a habit: a nearby player, weather or a conversation requires a fresh decision', async t => {
  const life = await session(t)
  const p = life.people.summer
  await life.start(p, readThenCase)
  await until(life, () => !!p.pendingHabit)
  await life.position(pos('hall', 0, 2))
  await tick(life, 200)
  assert.equal(p.pendingHabit, null)
  assert.equal(life.world.habitCount, 0)
  await life.start(p, { ...readThenCase, habit: 'keep' })
  await until(life, () => !!p.pendingHabit)
  await life.position({ ...pos('hall', 0, 2), weather: 'rain' })
  await tick(life, 210)
  assert.equal(life.world.habitCount, 0)
  await life.position(pos('hall', -1.85, 1.12))
  await life.start(p, readThenCase)
  await until(life, () => !!p.goal?.routine)
  await life.command('focus', 'summer')
  const interrupt = life.beginTalk({ kind: 'say', actor: 'summer', text: '等我一下。' })
  await life.finishTalk(interrupt, { speech: '好。' })
  await life.command('leave')
  let view
  life.npcs
    .filter(q => q !== p)
    .forEach(q => {
      q.due = Infinity
    })
  life.decide = input => {
    view = input
    return command('wait')
  }
  life.remaining = 1
  await tick(life, 60)
  assert.equal(life.world.habitCount, 0)
  assert.equal(life.snapshot().habits.requests, 1)
  assert.equal(view.actor, 'summer')
  assert.match(JSON.stringify(view.memory), /等我一下/)
  assert.equal(life.world.memory('chisa').length, 0)
})
test('switching off cancels a pending walk, and disabling during an in-flight proposal discards only the preference', async t => {
  const pending = []
  const life = await session(t, () => new Promise(resolve => pending.push(resolve)))
  const p = life.people.summer
  life.npcs
    .filter(q => q !== p)
    .forEach(q => {
      q.due = Infinity
    })
  await until(life, () => pending.length === 1)
  await life.command('habits', false)
  await life.command('habits', true)
  pending[0](readThenCase)
  await until(life, () => p.status === '在钢琴前读谱')
  assert.equal(life.world.active('summer').length, 0)
  await life.start(p, readThenCase)
  await until(life, () => !!p.goal?.routine)
  await life.command('habits', false)
  assert.equal(p.goal, null)
  await tick(life, 40)
  assert.equal(life.world.habitCount, 0)
  assert.equal(pending.length, 2)
  assert.equal(life.view(p).habits, undefined)
  assert.equal(life.remaining, 22)
})
test('no offscreen knowledge: a change in another room does not interrupt an undisturbed habit', async t => {
  const life = await session(t)
  const p = life.people.summer
  await life.start(p, readThenCase)
  await until(life, () => !!p.pendingHabit)
  await life.position(pos('cafe', 1.42, -0.018))
  await life.command('inspect', 'drink')
  await until(life, () => life.world.habitCount === 1)
  assert.doesNotMatch(JSON.stringify(life.view(p).memory), /苏打/)
})
test('only valid same-room visits can be habits; no social, writing, self or cross-room template', async t => {
  const life = await session(t)
  const view = life.view(life.people.summer)
  for (const habit of ['visit:piano', 'visit:drink', 'visit:constructor', 'meet:player', 'note', 'wait', 1, null]) {
    assert.equal(checkPlan(view, { ...readThenCase, habit }).habit, 'none')
  }
  assert.deepEqual(checkPlan(view, readThenCase), readThenCase)
  assert.equal(checkPlan(view, { ...readThenCase, action: 'note', words: '单次' }).habit, undefined)
  const cast = { summer: { name: '夏空', voice: '测试' } }
  const schema = v => planRequest(cast, v).response_format.json_schema.schema
  assert.ok(schema(view).required.includes('habit'))
  assert.ok(!schema(view).properties.habit.enum.includes('note'))
  await life.command('habits', false)
  assert.equal(schema(life.view(life.people.summer)).properties.habit, undefined)
})
test('revising a routine supersedes its old destination without activating either for another character', async t => {
  const life = await session(t)
  const p = life.people.abu
  await life.start(p, { ...command('visit:lemons'), habit: 'visit:seat' })
  await until(life, () => !!p.pendingHabit)
  assert.equal(life.world.usual('abu', 'lemons').to, 'seat')
  await life.command('habits', false)
  await life.command('habits', true)
  await life.start(p, { ...command('visit:lemons'), habit: 'visit:jetty' })
  await until(life, () => !!p.pendingHabit)
  const current = life.world.usual('abu', 'lemons')
  assert.equal(current.version, 2)
  assert.equal(current.to, 'jetty')
  assert.equal(life.world.usual('chisa', 'lemons'), undefined)
  assert.equal(await life.world.arrive('abu', 'lemons', 'seat'), false)
})
test('reading a new signed note leaves the next decision to its reader', async t => {
  const life = await session(t)
  const author = life.people.summer,
    reader = life.people.chisa
  await life.start(author, command('note', '今天早点集合。'))
  await until(life, () => !!life.world.board.note)
  assert.doesNotMatch(JSON.stringify(life.view(reader)), /早点集合/)
  await life.start(reader, { ...command('visit:case'), habit: 'visit:piano' })
  await until(life, () => reader.status === '看琴盒上的便签')
  assert.match(JSON.stringify(life.view(reader)), /早点集合/)
  assert.equal(reader.pendingHabit, null)
  assert.equal(life.world.habitCount, 0)
})

const rehearsal = { ...readThenCase, repeat: true }
function solo(life, id = 'summer') {
  for (const other of life.npcs) if (other.id !== id) other.due = Infinity
  return life.people[id]
}

test('continuous routine runs through real arrival receipts without model calls, even on the last request', async t => {
  const life = await session(t, () => rehearsal)
  const p = solo(life)
  life.remaining = 1
  for (let n = 1; n <= 8; n++) {
    await until(life, () => life.world.habitCount === n)
    assert.equal(p.streak, n)
    assert.equal(life.world.memory(p.id).at(-1).site, n % 2 ? 'case' : 'piano')
    assert.equal(life.world.clock.stats.habitCommits, n)
    assert.equal(life.requests, 1)
    assert.equal(life.remaining, 0)
  }
  assert.equal(life.world.active(p.id).length, 2)
  assert.equal(life.world.active('abu').length, 0)
  assert.equal(life.snapshot().people.find(q => q.id === p.id).streak, 8)
  assert.equal(life.world.memory(p.id).length, 9)
  assert.equal(life.world.memory('player').length, 0)
  assert.equal(life.problem, false)
  await life.command('pause')
  await tick(life, 400)
  assert.equal(life.world.habitCount, 8)
  await life.command('resume')
  await until(life, () => !!p.goal?.routine)
  await life.command('habits', false)
  await tick(life, 400)
  assert.equal(life.world.habitCount, 8)
  assert.equal(p.streak, 0)
  assert.equal(life.requests, 1)
})

test('learned links chain across three points but a cycle not chosen by its owner stops before the return', async t => {
  const life = await session(t)
  const p = solo(life, 'abu')
  await life.position(pos('hall', 0, 2))
  for (const [site, next] of [
    ['jetty', 'lemons'],
    ['seat', 'jetty'],
  ]) {
    await life.start(p, { ...command('visit:' + site), habit: 'visit:' + next })
    await until(life, () => !!p.pendingHabit)
    await life.command('habits', false)
    await life.command('habits', true)
  }
  await life.start(p, { ...command('visit:lemons'), habit: 'visit:seat' })
  await until(life, () => life.world.habitCount === 1)
  await until(life, () => life.world.habitCount === 2)
  assert.deepEqual(
    life.world
      .memory('abu')
      .slice(-3)
      .map(m => m.site),
    ['lemons', 'seat', 'jetty'],
  )
  assert.equal(p.pendingHabit, null)
  await tick(life, 540)
  assert.equal(life.world.habitCount, 2)
  assert.equal(life.world.clock.stats.habitCommits, 2)
  assert.equal(life.requests, 0)
})

test('only explicit consent can keep a pair going, even after the return was learned before', async t => {
  const life = await session(t)
  const p = solo(life)
  const view = life.view(p)
  assert.deepEqual(checkPlan(view, rehearsal), rehearsal)
  for (const repeat of ['true', 1, {}, null, false]) {
    assert.deepEqual(checkPlan(view, { ...rehearsal, repeat }), readThenCase)
  }
  for (const habit of ['visit:piano', 'visit:drink', 'meet:abu', 'note', 'none']) {
    assert.equal(checkPlan(view, { ...rehearsal, habit }).repeat, undefined)
  }
  await life.start(p, rehearsal)
  await until(life, () => life.world.habitCount === 2)
  await life.command('habits', false)
  await life.command('habits', true)
  await life.start(p, { ...readThenCase, habit: 'keep' })
  await until(life, () => life.world.habitCount === 3)
  assert.equal(p.pendingHabit, null)
  await tick(life, 560)
  assert.equal(life.world.habitCount, 3)
  await life.start(p, { ...readThenCase, habit: 'none' })
  await tick(life, 560)
  assert.equal(life.world.habitCount, 3)
})

test('a change of weather during a later leg makes exactly one fresh request with no false arrival', async t => {
  const views = []
  const life = await session(t, v => {
    views.push(v)
    return views.length === 1 ? rehearsal : command('wait')
  })
  const p = solo(life)
  await until(life, () => p.streak === 2)
  await until(life, () => !!p.goal?.routine)
  assert.equal(views.length, 1)
  await life.position({ ...pos('lane', -0.108, 3.568), weather: 'rain' })
  await until(life, () => views.length === 2)
  assert.equal(views[1].weather, 'rain')
  assert.equal(views[1].memory.length, 3)
  assert.equal(p.goal, null)
  assert.equal(p.streak, 0)
  assert.equal(life.requests, 2)
  assert.equal(life.world.habitCount, 2)
  assert.equal(life.world.clock.stats.habitCommits, 2)
})

test('a stationary observer does not interrupt repeat walks; approaching or speaking to the actor does', async t => {
  const life = await session(t)
  const p = solo(life)
  await life.position(pos('hall', -1.85, 1.12))
  await life.start(p, rehearsal)
  await until(life, () => p.streak === 2)
  assert.ok(life.within('summer'))
  await life.position(pos('hall', 0, 2))
  await tick(life, 1)
  assert.equal(p.pendingHabit, null)
  assert.equal(p.streak, 0)
  await life.start(p, rehearsal)
  await until(life, () => p.streak === 2)
  await life.position(pos('hall', -1.85, 1.12))
  await tick(life, 1)
  assert.equal(p.pendingHabit, null)
  assert.equal(life.world.habitCount, 4)
  await life.start(p, rehearsal)
  await until(life, () => p.streak === 2)
  await life.command('focus', 'summer')
  await tick(life, 400)
  assert.equal(p.pendingHabit, null)
  assert.equal(life.world.habitCount, 6)
  assert.equal(life.focus.id, 'summer')
})

test('a newly discovered note ends the series; the same message is familiar on a later visit', async t => {
  const life = await session(t)
  const author = life.people.chisa
  const reader = life.people.summer
  await life.start(author, command('note', '改到明天。'))
  await until(life, () => !!life.world.board.note)
  await life.start(author, command('visit:drink'))
  await until(life, () => author.status === '到吧台看饮料')
  assert.doesNotMatch(JSON.stringify(life.view(reader)), /改到明天/)
  await life.start(reader, rehearsal)
  await until(life, () => life.world.habitCount === 1)
  assert.equal(reader.pendingHabit, null)
  assert.match(life.world.memory('summer').at(-1).text, /改到明天/)
  assert.doesNotMatch(JSON.stringify(life.view(life.people.abu)), /改到明天/)
  await life.start(reader, { ...rehearsal, habit: 'keep' })
  await until(life, () => life.world.habitCount === 2)
  assert.ok(reader.pendingHabit)
  await until(life, () => life.world.habitCount === 3)
  assert.equal(reader.streak, 2)
})

test('a long habit run keeps earlier conversation in the owner context without rewriting history', async t => {
  const life = await session(t)
  const p = solo(life, 'abu')
  await life.command('focus', 'abu')
  const talk = life.beginTalk({ actor: 'abu', kind: 'say', text: '叫这条路蓝莓小径好吗？' })
  await life.finishTalk(talk, { speech: '好。' })
  await life.command('leave')
  await life.position(pos('home', 0, 2.55))
  await life.start(p, { ...command('visit:lemons'), habit: 'visit:seat', repeat: true })
  for (let i = 1; i <= 20; i++) await until(life, () => p.streak === i)
  assert.equal(life.world.habitCount, 20)
  const raw = life.world.memory('abu')
  assert.equal(raw.length, 16)
  assert.ok(raw.every(m => m.source === 'habit' && !m.count))
  const view = life.view(p)
  assert.equal(view.memory.length, 5)
  assert.match(view.memory[0], /蓝莓小径/)
  assert.match(view.memory.at(-1), /共 10 次/)
  assert.doesNotMatch(JSON.stringify(life.view(life.people.chisa)), /蓝莓小径/)
  assert.deepEqual(life.view(p).memory, view.memory)
  await life.position(pos('lane', p.x, p.z))
  await life.command('focus', 'abu')
  const next = life.beginTalk({ actor: 'abu', kind: 'meet' })
  assert.deepEqual(next.turn.memory, view.memory)
  assert.ok(life.world.memory('abu').every(m => !m.count))
})

test('choosing to keep working does not poll, pad receipts or ignore a real change', async t => {
  const asked = []
  const focus = { ...command('visit:piano'), habit: 'stay' }
  const life = await session(t, view => {
    asked.push(view)
    return requested(view)
  })
  const p = solo(life)
  function requested(view) {
    return view.weather === 'sun' ? focus : command('wait')
  }
  assert.deepEqual(checkPlan(life.view(p), { ...focus, repeat: true }), focus)
  assert.equal(checkPlan(life.view(p), { ...command('note', '答应你'), habit: 'stay' }).habit, undefined)
  await until(life, () => p.pendingHabit?.stay)
  await tick(life, 1200)
  assert.equal(life.world.memory('summer').length, 1)
  assert.equal(life.requests, 1)
  assert.equal(life.world.habitCount, 0)
  const shown = life.snapshot().people.find(actor => actor.id === p.id)
  assert.equal(shown.absorbed, true)
  assert.equal(shown.byHabit, false)
  assert.equal(shown.streak, 0)
  await life.position(pos('cafe', 1.42, -0.018))
  await life.command('inspect', 'drink')
  await tick(life, 300)
  assert.equal(life.requests, 1)
  await life.position({ ...pos('cafe', 1.42, -0.018), weather: 'rain' })
  await until(life, () => asked.length === 2)
  assert.equal(asked[1].weather, 'rain')
  assert.doesNotMatch(JSON.stringify(asked[1]), /手里拿着香柠苏打/)
  assert.equal(p.pendingHabit, null)
  assert.equal(life.world.habitCount, 0)
  await life.position(pos('lane', -0.108, 3.568))
  await until(life, () => p.pendingHabit?.stay)
  await tick(life, 300)
  assert.equal(life.requests, 3)
  await life.command('habits', false)
  await until(life, () => life.requests === 4)
  assert.equal(p.pendingHabit, null)
  assert.equal(life.view(p).habits, undefined)
})

test('a stimulus noticed during a slow model reply or an ordinary walk prevents stale continued work', async t => {
  const resolve = []
  const life = await session(t, () => new Promise(done => resolve.push(done)))
  const p = solo(life)
  await until(life, () => resolve.length === 1)
  await life.position({ ...pos('lane', -0.108, 3.568), weather: 'rain' })
  await tick(life, 1)
  await life.position(pos('lane', -0.108, 3.568))
  resolve[0]({ ...command('visit:piano'), habit: 'stay' })
  await until(life, () => p.status === '在钢琴前读谱')
  assert.equal(p.pendingHabit, null)
  await until(life, () => resolve.length === 2)
  resolve[1]({ ...command('visit:case'), habit: 'stay' })
  await until(life, () => !!p.goal)
  await life.position(pos('hall', 0, 2))
  await until(life, () => p.status === '看琴盒上的便签')
  assert.equal(p.pendingHabit, null)
  assert.equal(life.world.habitCount, 0)
  assert.equal(life.world.active('summer').length, 0)
})

test('walk-only comparison keeps the same movement choices but excludes prolonged focus throughout the session', async t => {
  const life = await session(t)
  const p = solo(life)
  const cast = { summer: { name: '夏空', voice: '测试' } }
  const schema = () => planRequest(cast, life.view(p)).response_format.json_schema.schema
  assert.ok(schema().properties.habit.enum.includes('stay'))
  life.allowStay = false
  const walk = schema()
  assert.ok(!walk.properties.habit.enum.includes('stay'))
  assert.ok(walk.required.includes('repeat'))
  assert.equal(checkPlan(life.view(p), { ...rehearsal, habit: 'stay' }).habit, 'none')
  await life.command('habits', false)
  assert.equal(schema().properties.habit, undefined)
  assert.equal(schema().properties.repeat, undefined)
  await life.command('habits', true)
  assert.deepEqual(schema(), walk)
  await life.start(p, checkPlan(life.view(p), rehearsal))
  await until(life, () => p.streak === 2)
  assert.equal(life.world.clock.stats.habitCommits, 2)
})

test('a character can add the return when keeping an existing one-way preference', async t => {
  const life = await session(t)
  const p = solo(life)
  await life.start(p, readThenCase)
  await until(life, () => p.streak === 1)
  assert.equal(life.world.usual('summer', 'case'), undefined)
  await life.start(p, { ...readThenCase, habit: 'keep', repeat: true })
  await until(life, () => !!p.pendingHabit)
  assert.equal(life.world.usual('summer', 'piano').version, 1)
  assert.equal(life.world.usual('summer', 'case')?.to, 'piano')
  await until(life, () => p.streak === 2)
  assert.equal(life.world.habitCount, 3)
  assert.equal(life.requests, 0)
})
