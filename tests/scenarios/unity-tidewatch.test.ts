import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { expect, it, onTestFinished } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { isJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import {
  Body,
  dayLength,
  distance,
  items,
  near,
  npcs,
  people,
  point,
  route,
  sailing,
  stations,
  walkable,
  type Point,
  type Place,
} from '../../examples/unity-tidewatch/island.ts'
import { Minds, modelLimit, type Model } from '../../examples/unity-tidewatch/mind.ts'
import { Island } from '../../examples/unity-tidewatch/simulation.ts'
import { HarborWorld, facts } from '../../examples/unity-tidewatch/world.ts'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'

it('starts a portable host when the system temp directory is missing and removes only its session', async () => {
  const outputDirectory = join(process.cwd(), 'examples', 'unity-tidewatch', 'build')
  mkdirSync(outputDirectory, { recursive: true })
  const root = mkdtempSync(join(outputDirectory, 'test-portable-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const assets = join(root, 'Tidewatch_Data', 'StreamingAssets', 'Tidewatch')
  const program = join(assets, 'host.mjs')
  await build({
    ...backendBundleOptions,
    entryPoints: ['examples/unity-tidewatch/host.ts'],
    outfile: program,
    minify: true,
  })
  cpSync('examples/unity-tidewatch/pack', join(assets, 'pack'), { recursive: true })
  const missing = join(root, 'unavailable')
  mkdirSync(join(root, 'Sessions', 'Tidewatch-other'), { recursive: true })
  const output = execFileSync(process.execPath, [program, '--smoke'], {
    encoding: 'utf8',
    cwd: root,
    windowsHide: true,
    env: { ...process.env, TMP: missing, TEMP: missing, TMPDIR: missing },
  })
  expect(output.trim()).toBe('TIDEWATCH_CORE_OK')
  expect(readdirSync(join(root, 'Sessions'))).toEqual(['Tidewatch-other'])
})

async function fixture(model?: Model) {
  const root = mkdtempSync(join(tmpdir(), 'tidewatch-test-'))
  const world = await HarborWorld.open(root)
  const game = new Island(world, model ? new Minds('test', () => model) : new Minds('offline'))
  onTestFinished(async () => {
    await game.close()
    rmSync(root, { recursive: true, force: true })
  })
  const advance = (seconds: number) =>
    WorldStore.withEventReadCache(async () => {
      for (let i = 0; i < Math.round(seconds * 20); i++) await game.advance()
    })
  const walk = async (destination: Place | Point) => {
    const goal = typeof destination === 'string' ? stations[destination] : destination
    await game.input({ op: 'walk', ...goal })
    await WorldStore.withEventReadCache(async () => {
      for (let i = 0; i < 260 && distance(game.player, goal) > 0.05; i++) await game.advance()
    })
    expect(distance(game.player, goal)).toBeLessThan(0.06)
  }
  await game.start()
  return { root, world, game, walk, advance }
}

it('walks the same connected island in both directions without entering the scenery or falling off the pier', () => {
  const destinations = [...Object.values(stations), point(5, -17), point(-17, -11), point(17, 12)]
  for (const a of destinations)
    for (const b of destinations) {
      const body = new Body(a)
      body.go(b)
      expect(body.path.length).toBeGreaterThan(0)
      let valid = true
      for (let i = 0; i < 520 && body.path.length; i++) {
        body.step(0.115)
        if (!walkable(body)) valid = false
      }
      expect(valid).toBe(true)
      expect(distance(body, b)).toBeLessThan(0.001)
    }
  expect(route(stations.square, point(-12, 7))).toEqual([])
  expect(walkable(point(-2, -16))).toBe(false)
  const walker = new Body(point(5, -17))
  for (let i = 0; i < 20; i++) walker.steer(0, -1, 0.3)
  expect(walker.z).toBeGreaterThanOrEqual(-17.4)
})

it('without any player action, searches, works, ships twice, relights after a storm and preserves the log on reopen', async () => {
  const { game, world, advance, root } = await fixture()
  const original = { x: game.player.x, z: game.player.z }
  expect(world.goals('lin')[0]).toContain('灯火')
  expect(world.mind('mai').activeHabits).toHaveLength(4)
  await advance(4)
  expect(game.stats.meetings).toBe(1)
  expect(near(game.player, game.bodies.zhou)).toBe(true)
  expect(game.frame().log.some(e => e.kind === 'meet')).toBe(true)
  await advance(dayLength + 72 - 4)
  expect(world.current.board.lit).toBe(false)
  expect(world.current.at('tower')).toContain('wick')
  expect(world.current.board).toMatchObject({ ships: 1, shipped: 2, missed: 0 })
  await advance(sailing - 72)
  expect(game.player).toMatchObject(original)
  expect(world.current.board).toMatchObject({ lit: true, ships: 2, shipped: 4, missed: 0 })
  expect(world.clock.stats.habitCommits).toBeGreaterThan(10)
  expect(
    world.events.some(
      e => e.eventType === 'character.mind-policy' && isJsonObject(e.data) && e.data.outcome === 'blocked',
    ),
  ).toBe(false)
  for (const who of npcs)
    expect(
      world.events.some(
        e => e.eventType === 'character.moved' && isJsonObject(e.data) && e.data.characterId === 'character:' + who,
      ),
    ).toBe(true)
  expect(game.minds.calls).toBe(0)
  expect(JSON.stringify(game.frame())).not.toMatch(/sourceRefs|contextReceipt|habitId|自己安排|initial-attention/)
  const before = world.events.length
  await game.close()
  const same = await HarborWorld.open(root)
  try {
    expect(same.current.board).toMatchObject({ lit: true, ships: 2, shipped: 4 })
    expect(same.events).toHaveLength(before)
    expect(same.time).toBe(dayLength + sailing)
  } finally {
    await same.close()
  }
})

it('lets the player keep the only wick, forcing a missed boat even with all the oranges on the pier', async () => {
  const { world, game, advance, walk } = await fixture()
  await game.input({ op: 'use', target: 'works' })
  expect(world.current.held('player')).toBeUndefined()
  await walk('works')
  await game.input({ op: 'use' })
  expect(world.current.held('player')).toBe('wick')
  await walk('tea')
  await advance(98)
  expect(world.current.board).toMatchObject({ ships: 0, shipped: 0, missed: 1, lit: false })
  expect(world.current.cargo).toBe(2)
  expect(world.current.held('player')).toBe('wick')
  expect(game.stats.meetings).toBeGreaterThan(0)
  expect(
    world.events.filter(
      e => e.eventType === 'entity.transferred' && isJsonObject(e.data) && e.data.entityId === 'entity:wick',
    ),
  ).toHaveLength(1)
  await advance(dayLength + 1 - game.now)
  expect(world.current.held('player')).toBe('wick')
  expect(world.current.cargo).toBe(2)
})

it('commits lamp placement and light as one physical transaction and never hands an item to a distant character', async () => {
  const { world, game, walk, advance } = await fixture()
  await walk('works')
  await game.input({ op: 'use' })
  await game.input({ op: 'give', target: 'mai' })
  expect(world.current.held('player')).toBe('wick')
  await walk('tower')
  await game.input({ op: 'use' })
  const on = world.events.find(
    e => e.eventType === 'status.updated' && JSON.stringify(e.data).includes('"operation":"light"'),
  )!
  const batch = world.events.filter(e => e.transactionId === on.transactionId)
  expect(batch.filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
  expect(world.current.held('player')).toBeUndefined()
  expect(world.current.board.lit).toBe(true)
  await advance(99)
  expect(world.current.board).toMatchObject({ ships: 1, missed: 0, shipped: 2 })
  const snapshot = facts(world.events)
  for (const item of items) {
    const owners = people.filter(id => snapshot.held(id) === item).length
    const spots = Object.keys(stations).filter(k => snapshot.at(k as Place).includes(item)).length
    expect(owners + spots).toBe(1)
  }
})

it('keeps walking during a slow decision, discards a remote reply, and limits direct text to its two witnesses', async () => {
  const response = Promise.withResolvers<WorldJsonValue>()
  const requests: string[] = []
  const { world, game, walk, advance } = await fixture({
    decide: async call => {
      requests.push(JSON.stringify(call.messages))
      return response.promise
    },
  })
  await advance(4)
  expect(requests).toHaveLength(1)
  await game.input({ op: 'chat', target: 'zhou', text: '只告诉阿舟：蓝信封放在邮局。' })
  expect(requests).toHaveLength(2)
  expect(requests[1]).toContain('蓝信封')
  expect(requests[1]).not.toContain('擦拭灯罩')
  for (const who of ['lin', 'mai'] as const) expect(JSON.stringify(world.view(who))).not.toContain('蓝信封')
  await walk('garden')
  await advance(10)
  expect(world.current.held('mai')).toBe('fruit1')
  response.resolve({ choice: 'follow', speech: '这一句太迟了' })
  await advance(1)
  expect(game.minds.discarded).toBe(1)
  expect(JSON.stringify(world.events)).not.toContain('这一句太迟了')
  expect(game.stats.applied).toBe(0)
  expect(game.minds.calls).toBe(2)
  expect(game.frame()).toMatchObject({ cancelled: 1, failed: 0, discarded: 1, ok: 1 })
})

it('a role can redirect its actual body to another destination, but unsupported model outputs cannot update the board', async () => {
  let choice: WorldJsonValue = { choice: 'go-tower', speech: '一起走吧。' }
  const { game, world, advance } = await fixture({ decide: async () => choice })
  await advance(4)
  expect(game.stats.spoken).toBe(1)
  expect(world.current.place('zhou')).toBe('pier')
  expect(game.log.some(e => e.text === '一起走吧。')).toBe(true)
  await advance(10)
  expect(world.current.place('zhou')).toBe('tower')
  expect(near(game.bodies.zhou, stations.tower, 1.5)).toBe(true)
  expect(world.current.board.lit).toBe(false)
  choice = { choice: 'give', speech: '已经点亮', lit: true, shipped: 999 }
  game.minds.ask(world, { who: 'lin', reason: 'missing' }, [], '找灯芯', game.bodies.lin)
  await advance(0.5)
  expect(game.minds.failed).toBe(1)
  expect(world.current.board.lit).toBe(false)
  expect(world.current.board.shipped).toBe(0)
  expect(JSON.stringify(world.events)).not.toContain('已经点亮')
})

it('hands off a real item to the approaching keeper, then draws the messenger to a moving whistle', async () => {
  const { game, world, walk, advance } = await fixture()
  await walk('works')
  await game.input({ op: 'use' })
  await advance(14.4 - game.now)
  expect(game.focus).toBe('lin')
  await game.input({ op: 'give', target: 'lin' })
  expect(world.current.held('lin')).toBe('wick')
  expect(world.current.held('player')).toBeUndefined()
  await advance(17)
  expect(world.current.board.lit).toBe(true)
  expect(world.current.at('tower')).toEqual(['wick'])
  expect(game.log.some(e => e.who === 'lin' && e.text.includes('点亮'))).toBe(true)
  const meetings = game.stats.meetings
  await game.input({ op: 'whistle' })
  await game.input({ op: 'whistle' })
  expect(game.log.filter(e => e.text.includes('吹哨'))).toHaveLength(1)
  expect(game.residents.zhou.searchUntil).toBeGreaterThan(game.now)
  for (const id of ['lin', 'mai'] as const) expect(JSON.stringify(world.view(id))).not.toContain('吹哨')
  await walk('tea')
  await advance(3.5)
  expect(game.stats.meetings).toBe(meetings + 1)
  expect(near(game.player, game.bodies.zhou)).toBe(true)
  expect(world.current.place('player')).toBe('tea')
})

it('keeps a resident in earshot while the player is typing and adjudicates an offered return of the actual wick', async () => {
  const calls: string[] = []
  const { game, world, walk, advance } = await fixture({
    decide: async call => {
      const content = JSON.stringify(call.messages)
      calls.push(content)
      return content.includes('请先还给我') ? { choice: 'give', speech: '接好。' } : { choice: 'own', speech: '' }
    },
  })
  await walk('works')
  await game.input({ op: 'use' })
  await advance(14.4 - game.now)
  await game.input({ op: 'give', target: 'lin' })
  await game.input({ op: 'hail', target: 'lin' })
  await advance(7)
  expect(world.current.held('lin')).toBe('wick')
  expect(game.residents.lin.job.label).toBe('听你说话')
  expect(calls[0]).toContain('当地时间')
  expect(calls[0]).toContain('木工坊附近')
  await game.input({ op: 'chat', target: 'lin', text: '灯芯匣请先还给我。' })
  await advance(0.5)
  expect(world.current.held('player')).toBe('wick')
  expect(world.current.held('lin')).toBeUndefined()
  expect(game.stats.exchanges).toBe(2)
  const handover = world.events.find(
    e => e.eventType === 'character.speak' && isJsonObject(e.data) && e.data.text === '接好。',
  )!
  expect(
    world.events.some(e => e.eventType === 'entity.transferred' && e.transactionId === handover.transactionId),
  ).toBe(true)
  expect(await world.give('lin', 'player', 'wick', '再给你一个。')).toBe(false)
  expect(JSON.stringify(world.events)).not.toContain('再给你一个。')
  expect(world.current.board.lit).toBe(false)
})

it('presents the newest authorized memories in island time order, including the actual last question', async () => {
  const requests: string[][] = []
  const { game, world, advance } = await fixture({
    decide: async call => {
      const context = JSON.parse(String(call.messages[1]!.content)) as { 最近亲历: string[] }
      requests.push(context.最近亲历)
      return { choice: 'wait', speech: '' }
    },
  })
  await advance(4)
  for (let i = 1; i <= 15; i++) {
    expect(await world.speak('player', 'zhou', '船票编号' + String(i).padStart(2, '0'))).toBe(true)
    await advance(0.6)
  }
  await game.input({ op: 'chat', target: 'zhou', text: '最后那张船票归谁？' })
  await advance(0.2)
  const latest = requests.at(-1)!
  expect(latest).toHaveLength(12)
  expect(latest.at(-1)).toContain('最后那张船票归谁？')
  for (let i = 0; i < 11; i++) expect(latest[i]).toContain('船票编号' + String(i + 5).padStart(2, '0'))
  expect(requests[0]?.at(-2)).toContain('第1天 06:00 旅人入港')
  expect(requests[0]?.at(-1)).toContain('第1天 06:21 与旅人碰面')
  expect(latest.at(-1)).toContain('第1天 07:34 旅人对阿舟说')
  expect(JSON.stringify(world.view('mai'))).not.toContain('船票')
})

it('allows neighbors to respond once from separate observations, without broadcasting their exchange', async () => {
  const heard: string[] = []
  const { game, world, advance } = await fixture({
    decide: async call => {
      const request = JSON.stringify(call.messages)
      if (request.includes('路上遇到了熟悉的邻居')) return { choice: 'own', speech: '我捡到一张蓝船票。' }
      if (request.includes('身边的邻居刚对你说话')) {
        heard.push(request)
        return { choice: 'own', speech: '我会留意失主。' }
      }
      return { choice: 'own', speech: '' }
    },
  })
  await advance(68)
  expect(heard).toHaveLength(1)
  expect(heard[0]).toContain('蓝船票')
  expect(game.stats.spoken).toBe(2)
  expect(JSON.stringify(world.view('player'))).not.toMatch(/蓝船票|留意失主/)
  expect(JSON.stringify(game.frame())).not.toMatch(/蓝船票|留意失主/)
})

it('releases a failed meeting without a retry or invented speech, and reserves player dialogue beyond the autonomous budget', async () => {
  const { game, advance, world } = await fixture({
    decide: async () => {
      throw new Error('unavailable')
    },
  })
  await advance(5)
  expect(game.minds.calls).toBe(1)
  expect(game.minds.failed).toBe(1)
  expect(game.log.some(e => e.kind === 'say')).toBe(false)
  expect(game.residents.zhou.job.label).toBe('打招呼')
  expect(game.focus).toBe('zhou')
  game.minds.automatic = modelLimit
  expect(game.minds.ask(world, { who: 'mai', reason: 'missing' }, [], '采摘香橘', game.bodies.mai)).toBe(false)
  await game.input({ op: 'chat', text: '你好', target: 'zhou' })
  await advance(0.5)
  expect(game.minds.calls).toBe(2)
  expect(game.minds.automatic).toBe(modelLimit)
  expect(game.minds.failed).toBe(2)
  expect(game.frame().hint).toContain('没有收到模型回复')
  await advance(10)
  expect(near(game.player, game.bodies.zhou)).toBe(false)
  expect(game.minds.calls).toBe(2)
  expect(world.current.held('mai')).toBe('fruit1')
})

it('adjudicates proximity again inside the same round as private speech, including physical occlusion', async () => {
  const { game, world, advance } = await fixture()
  const before = world.events.length
  expect(await world.speak('player', 'zhou', '越过码头')).toBe(false)
  expect(world.events).toHaveLength(before)
  await advance(4)
  await game.input({ op: 'chat', target: 'zhou', text: '只有你我知道。' })
  const entry = world.events.find(e => e.eventType === 'character.speak')!
  const events = world.events.filter(e => e.transactionId === entry.transactionId)
  expect(events.filter(e => e.eventType === 'scene.member_joined')).toHaveLength(2)
  expect(events.filter(e => e.eventType === 'scene.closed')).toHaveLength(1)
  // The planter is between these points, although Euclidean distance is 2.2.
  Object.assign(game.player, point(5.3, -0.25))
  Object.assign(game.bodies.zhou, point(5.3, -2.45))
  expect(distance(game.player, game.bodies.zhou)).toBeLessThan(3)
  expect(near(game.player, game.bodies.zhou)).toBe(false)
  expect(await world.speak('zhou', 'player', '隔着花坛')).toBe(false)
  expect(JSON.stringify(world.events)).not.toContain('隔着花坛')
})

it('approaches a moving resident instead of the spot they already left and yields to steering', async () => {
  const { game, advance } = await fixture()
  await advance(4.4)
  const start = point(game.bodies.mai.x, game.bodies.mai.z)
  expect(game.bodies.mai.moving).toBe(true)
  await game.input({ op: 'approach', target: 'mai' })
  for (let n = 0; n < 130; n++) {
    await advance(0.05)
    if (!game.player.path.length && game.focus === 'mai') break
  }
  expect(distance(start, game.bodies.mai)).toBeGreaterThan(1)
  expect(near(game.player, game.bodies.mai, 2.3)).toBe(true)
  expect(game.frame().bodies.find(b => b.id === 'mai')?.canTalk).toBe(true)
  await game.input({ op: 'approach', target: 'lin' })
  await advance(0.2)
  expect(game.frame().hasPath).toBe(true)
  await game.input({ op: 'steer', x: 0, z: -1 })
  await advance(0.5)
  await game.input({ op: 'steer', x: 0, z: 0 })
  await advance(1)
  expect(game.frame().hasPath).toBe(false)
})

it('keeps a two-way encounter within earshot through a six-second reply at 3x while other work continues', async () => {
  const delayed = Promise.withResolvers<WorldJsonValue>()
  let responding = false
  const { game, advance, world } = await fixture({
    decide: async call => {
      const prompt = JSON.stringify(call.messages)
      if (prompt.includes('路上遇到了熟悉的邻居')) return { choice: 'own', speech: '今天的浪不小。' }
      if (prompt.includes('身边的邻居刚对你说话')) {
        responding = true
        return delayed.promise
      }
      return { choice: 'own', speech: '' }
    },
  })
  await game.input({ op: 'speed', x: 3 })
  for (let i = 0; !responding && i < 70; i++) await advance(1)
  expect(responding).toBe(true)
  const start = game.now
  const otherWork = point(game.bodies.mai.x, game.bodies.mai.z)
  await advance(9)
  expect(distance(game.bodies.mai, otherWork)).toBeGreaterThan(1)
  await advance(9)
  expect(world.current.held('mai')).toBe('fruit2')
  expect(game.now).toBeCloseTo(start + 18)
  delayed.resolve({ choice: 'own', speech: '我会看好缆绳。' })
  await advance(0.5)
  expect(game.minds.discarded).toBe(0)
  expect(game.stats.spoken).toBe(2)
  expect(game.residents.lin.job.kind).toBe('visit')
  expect(game.residents.zhou.conversationWith).toBeUndefined()
  expect(JSON.stringify(world.view('player'))).not.toContain('缆绳')
})
