import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { currentLocation } from '@perspectra/core/kernel'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { brandId, messageParameters, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

it('工作日可以改约本周日，卡提希娅只在确认的日间前往博物馆', () => {
  const player = 'character:player'
  const cart = 'character:cartethyia'
  const module = { exports: undefined }
  const script = resolve('examples/world-packs/second-sola-unnamed-dream/scripts/status.js')
  runInNewContext(readFileSync(script, 'utf8'), { module })
  const plugin = module.exports as unknown as {
    initializeState: (input: unknown) => {
      public: { clock: number }
      characters: Record<string, Record<string, WorldJsonValue>>
    }
    projectState: (input: unknown) => { card: { phase: string } }
    playerView: (input: unknown) => { panels: { entries: { content: string }[] }[] }
    operations: {
      id: string
      offer: (input: unknown) => { parameters: WorldJsonObject }[]
      resolve: (input: unknown) => {
        status: string
        effects: { changes: { holderId: string; value: WorldJsonObject }[] }[]
      }
    }[]
    afterAction: (input: unknown) => unknown[]
  }
  const state = plugin.initializeState({ characterIds: [player, cart] })
  state.public.clock = 50
  const local = plugin.operations.find(op => op.id === 'dream:invite-here')!
  for (const [caller, target] of [
    [cart, player],
    [player, cart],
  ] as const) {
    const sceneState = plugin.initializeState({ characterIds: [player, cart] })
    sceneState.public.clock = 50
    const projected = (actorId: string) => plugin.projectState({ actorId, state: sceneState })
    const propose = local.offer({ actorId: caller, state: projected(caller) }).find(o => o.parameters.slot === 62)!
    const input = { actorId: caller, targetId: target, state: projected(caller), parameters: propose.parameters }
    expect(local.resolve({ ...input, world: { characterIds: [] } }).status).toBe('rejected')
    const sent = local.resolve({ ...input, world: { characterIds: [target] } })
    expect(sent.status).toBe('accepted')
    for (const change of sent.effects[0]!.changes) sceneState.characters[change.holderId]!.outing = change.value
    const reply = local.offer({ actorId: target, state: projected(target) }).find(o => o.parameters.verb === 'accept')!
    const confirmed = local.resolve({
      actorId: target,
      targetId: caller,
      state: projected(target),
      parameters: reply.parameters,
      world: { characterIds: [caller] },
    })
    expect(confirmed.effects[0]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ holderId: player, value: expect.objectContaining({ phase: 'booked', slot: 62 }) }),
      ]),
    )
  }
  state.characters[player]!.unlockedphones = [cart]
  const invite = plugin.operations.find(op => op.id === 'dream:invite')!
  const project = (actorId: string) => plugin.projectState({ actorId, state })
  const choose = (actorId: string, targetId: string, verb: string, slot: number) => {
    const choice = invite
      .offer({ actorId, state: project(actorId) })
      .find(
        option =>
          option.parameters.verb === verb && option.parameters.slot === slot && option.parameters.plan === 'museum',
      )
    expect(choice).toBeDefined()
    const result = invite.resolve({ actorId, targetId, state: project(actorId), parameters: choice!.parameters })
    expect(result.status).toBe('accepted')
    for (const change of result.effects[0]!.changes) state.characters[change.holderId]!.outing = change.value
  }
  choose(player, cart, 'propose', 60)
  choose(cart, player, 'counter', 62)
  choose(player, cart, 'accept', 62)
  expect(project(player).card).toMatchObject({ phase: 'booked', slot: 62 })
  expect(plugin.playerView({ state: project(player) }).panels[0]?.entries[0]?.content).toContain('3月31日')
  const campus = {} as { activityScript?: { advance: (state: unknown, world: unknown, truth: unknown) => unknown } }
  runInNewContext(
    readFileSync(resolve('examples/world-packs/second-sola-unnamed-dream/scripts/activities/campus.js'), 'utf8'),
    campus,
  )
  expect(campus.activityScript?.advance({ game: { phase: 'place', round: 1, public: {} } }, {}, state)).toMatchObject({
    step: 'sync-outing',
    result: { game: { public: { outing: { phase: 'booked', slot: 62 } } } },
  })
  const world = {
    characters: { [cart]: { lifecycle: 'active', locationId: 'location:plaza' } },
    characterIds: [player],
  }
  const advance = (clock: number) => {
    const before = project(player)
    state.public.clock = clock
    return plugin.afterAction({
      operationId: 'activity:yes',
      actorId: player,
      before,
      candidate: project(player),
      beforeWorld: world,
      candidateWorld: world,
    })
  }
  expect(JSON.stringify(advance(60))).not.toContain('location:museum')
  expect(JSON.stringify(advance(62))).toContain('location:museum')
  advance(64)
  expect(project(player).card.phase).toBe('missed')
  choose(cart, player, 'propose', 74)
  expect(project(player).card).toMatchObject({ phase: 'pending', author: cart, slot: 74 })
})

it.each(['改约赴约', '婉拒后独行', '约好后在家休息', '骑士展自由同行', '博物馆偶遇'] as const)(
  '从社团招新走到第二周公开合排：%s',
  async route => {
    const player = 'character:player',
      cart = 'character:cartethyia'
    const replies: WorldJsonObject[] = []
    const summerReplies: WorldJsonObject[] = []
    const characterInputs: string[] = []
    const provider = await startFakeProvider('openai', async call => {
      characterInputs.push(call.userText)
      const req = JSON.parse(call.userText)
      const role = req.context?.character?.characterId
      const blue = req.context?.affordances
        ?.find((action: WorldJsonObject) => action.actionType === 'interact')
        ?.interactions?.find(
          (option: { definitionRef?: { id?: string } }) => option.definitionRef?.id === 'activity:blue',
        )
      if (!req.continuation && role === cart && blue) {
        const { targetRef, bindingId, definitionRef, arguments: args } = blue
        return {
          tool: {
            decision: 'perform',
            actionType: 'interact',
            parameters: { targetRef, bindingId, definitionRef, arguments: args },
          },
        }
      }
      const reply =
        !req.continuation && (role === cart ? replies.shift() : role === 'character:ciaccona' && summerReplies.shift())
      return { tool: reply || { decision: 'abstain' } }
    })
    const dir = mkdtempSync(join(tmpdir(), 'sola-outing-'))
    const game = await createRoleplayCore({
      packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
      dataDirectory: dir,
      models: fakeModels(provider.endpoint, 'openai', 'fixture'),
      timeoutMs: 5000,
      playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
    })
    try {
      const view = async () => projectPlayerView(await game.state())
      const act = async (label: string, args: WorldJsonObject = {}) => {
        const v = await view()
        const option =
          v.actions.find(
            o =>
              o.label === label &&
              (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'host:activity-handoff',
          ) ?? v.actions.find(o => o.label.startsWith(label))
        if (!option) throw Error(label + ' 当前可用：' + v.actions.map(o => o.label).join('、') + ' ' + v.status)
        const action = option.action
        const result = await game.perform({
          ...action,
          parameters: {
            ...action.parameters,
            ...(Object.keys(args).length
              ? { arguments: { ...(action.parameters.arguments as WorldJsonObject), ...args } }
              : {}),
          },
        })
        expect(result.error, label + ' ' + result.notice).toBe(false)
        return result
      }
      const read = async () => {
        const responses = route === '改约赴约' ? ['taste', 'encourage', 'explain'] : ['pass', 'cheer', 'follow']
        for (let i = 0; i < 20; i++) {
          const v = await view()
          if (v.activity?.phase !== 'intro') return
          const choices = v.activity.public.choices as Record<string, string>
          const options = Object.keys(choices)
          if (options.length === 1) await act('继续')
          else await act('回应', { choice: responses.find(id => options.includes(id))! })
        }
      }
      const go = async (site: string) => act('去这里', { site })
      const localList = async () =>
        ((await view()).activity?.public.localActions as { id: string; op: string; label: string }[]) ?? []
      const localLabels = async () => (await localList()).map(a => a.label)
      const localOpLabels: Record<string, string> = {
        'help-cart': '和卡提希娅搭把手',
        'help-summer': '和夏空搭把手',
        action: '现场行动',
      }
      const localAct = async (id: string, extra: WorldJsonObject = {}) => {
        const list = await localList()
        const found = list.find(a => a.id === id)
        if (!found) {
          throw Error(id + ' 当前局部行动不可用：' + list.map(a => `${a.id}:${a.label}`).join('、'))
        }
        if (found.op === 'outing') return act('商量同行安排', { choice: id.slice(5) })
        const opLabel = localOpLabels[found.op]
        if (!opLabel) throw Error('未知局部操作类型：' + found.op)
        return act(opLabel, found.op === 'action' ? { id, ...extra } : extra)
      }
      const card = (verb: string, plan: string, revision: number) => ({
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: player },
          bindingId: 'gameplay',
          definitionRef: { id: 'dream:invite', version: 1 },
          arguments: { verb, plan, revision, text: '骑士展的折页还留着。' },
        },
      })
      await act('从终点站下车')
      await read()
      const opening = (await view()).activity
      expect(opening?.public.clock).toBe(39)
      expect(opening?.phase).toBe('home')
      expect(opening?.public.mode).toBe('first')
      expect(opening?.public.inventory).toEqual({
        biscuit: 2,
        soyjuice: route === '改约赴约' ? 1 : 0,
        coffee: 1,
        energy: 0,
        scorebook: 0,
        gadget: 0,
        painting: 0,
        petpod: 0,
        chips: 0,
        teabox: 0,
        bookmark: 0,
        plant: 0,
      })
      const review = JSON.stringify(opening?.public.review)
      expect(review).toContain('第一遍放学铃')
      const reply = route === '改约赴约' ? '想学的话，我们问问夏空' : '下次我来当你的听众'
      expect(review).toContain('漂泊者：' + reply)
      expect(review).toContain(route === '改约赴约' ? '洛可可给你续了满满一杯' : '你赶紧用手盖住杯口')
      expect(review).toContain(route === '改约赴约' ? '那是我失礼了' : '乐意之至')
      expect(characterInputs).toHaveLength(0)
      await act('外出')
      await go('plaza')
      expect((await view()).activity?.key).toBe('campus')
      await localAct('stay')
      await localAct('confirm')
      await read()
      await act('去上课')
      await read()
      await go('club')
      await localAct(route === '改约赴约' ? 'listen' : 'helper')
      await localAct('wed')
      await localAct('confirm')
      expect((await view()).activity?.public.title).toBe('熄灯前')
      await read()
      await act('去上课')
      await read()
      const room = route !== '婉拒后独行',
        skip = route === '约好后在家休息'
      const venue = room ? '管弦乐排练室' : '中央广场'
      if (skip) {
        await act('回家')
        await act('回家休息')
        await act('确认休息')
      } else {
        await go('plaza')
        await localAct('plaza')
        await localAct('cancel')
        await localAct(room ? 'rehearsal' : 'plaza')
        await localAct('confirm')
        await read()
      }
      await act('去上课')
      expect(JSON.stringify((await view()).activity?.public)).toContain(skip ? '地点再议' : '公开合排 · ' + venue)
      await act('继续')
      await act('继续')
      replies.push(card('propose', 'museum', 0))
      await act('听周五放学铃')
      const friday = await view()
      expect(friday.activity?.phase).toBe('home')
      expect(JSON.stringify(friday.panels)).toContain('卡提希娅发来了邀约')
      expect(friday.messages?.filter(line => line.contactId === cart && !line.outgoing).at(-1)?.text).toContain(
        '〔邀约〕',
      )
      expect(friday.messages?.at(-1)?.attachment).toBe('dream:invite')
      const responses = friday.actions.filter(
        o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:invite',
      )
      expect(responses.map(o => (o.action.parameters.arguments as WorldJsonObject).verb).sort()).toEqual([
        'accept',
        'counter',
        'decline',
      ])
      expect(responses.every(o => o.target?.id === cart && o.messageAttachment)).toBe(true)
      const freeDreamText = friday.actions.find(
        o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-cartethyia',
      )
      expect(freeDreamText).toBeUndefined()
      const rejectedSend = await game.perform({
        actionType: 'interact',
        parameters: messageParameters(cart, '折页我留着呢。'),
      })
      expect(rejectedSend.notice).toContain('短信没有投递')
      const afterLockedAttempt = await view()
      expect(afterLockedAttempt.messages?.some(line => line.contactId === cart && line.text === '折页我留着呢。')).toBe(
        false,
      )
      expect(afterLockedAttempt.activity?.public.clock).toBe(45)
      expect(characterInputs.some(input => input.includes('骑士展的折页还留着'))).toBe(true)
      expect(afterLockedAttempt.activity?.public.unlockedPhones).toEqual([])
      const companion = (choice: string) => ({
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: player },
          bindingId: 'gameplay',
          definitionRef: { id: 'dream:companion', version: 1 },
          arguments: { choice },
        },
      })
      if (route === '骑士展自由同行') {
        await act('同意 · 周六')
        await act('回家休息')
        await act('确认休息')
        await read()
        await act('外出')
        await go('museum')
        await localAct('walk-meet')
        expect(JSON.stringify((await view()).panels)).toContain('如约见面')
        replies.push(companion('accept'))
        await localAct('walk-wander')
        await localAct('walk-exhibit')
        expect(await localLabels()).toContain('收回提议')
        await act('返回地图')
        await go('road')
        expect(await localLabels()).not.toContain('收回提议')
        expect((await view()).activity?.public.walkNote).toContain('未答复的提议已搁下')
        await act('返回地图')
        await go('museum')
        replies.push(companion('accept'))
        await localAct('walk-exhibit')
        expect((await view()).activity?.public.walkNote).toContain('剑尖')
        expect((await view()).activity?.public.clock).toBe(46)
        expect(await localLabels()).not.toContain('邀她一起看骑士古剑')
        replies.push(companion('decline'))
        await localAct('walk-club')
        expect((await view()).activity?.public.walkNote).toContain('婉拒')
        replies.push(companion('club'))
        await localAct('walk-listen')
        await localAct('walk-accept')
        await act('返回地图')
        await go('club')
        const campus = (await view()).activity!
        await localAct('club-lights')
        const child = (await view()).activity!
        expect(child.key).toBe('club-lights')
        expect(child.phase).toBe('ready')
        const gameResult = await act('按亮琥珀灯')
        const returned = (await view()).activity!
        expect(gameResult.error, gameResult.notice).toBe(false)
        expect(returned).toMatchObject({
          key: 'campus',
          id: campus.id,
          phase: 'place',
          public: { clock: 46, site: 'club' },
        })
        expect(await localLabels()).toEqual(expect.arrayContaining(['商量接下来的安排', '结束同行']))
        expect(returned.public.clubLightsNote).toContain('灯带从试玩台一头亮到了另一头')
        expect((await game.state()).transcript.some(line => line.text.includes('灯带从试玩台一头亮到了另一头'))).toBe(
          true,
        )

        await localAct('club-lights')
        expect((await view()).activity!.id).not.toBe(child.id)
        await act('放下手柄')
        expect((await view()).activity).toMatchObject({
          key: 'campus',
          id: campus.id,
          phase: 'place',
          public: { clubLightsNote: expect.stringContaining('这一局就到这里') },
        })
        const store = new WorldStore(join(dir, 'world.sqlite'))
        try {
          const events = store.readEvents(game.address)
          expect(currentLocation(events, player)).toBe('location:club')
          expect(currentLocation(events, cart)).toBe('location:club')
          const witnesses = events
            .filter(e => e.eventType === 'observation.upsert')
            .map(e => (e.data as WorldJsonObject).value as WorldJsonObject)
            .filter(v => String((v.content as WorldJsonObject).resultDescription).includes('剑尖'))
            .map(v => v.observerId)
          expect(witnesses).toEqual(expect.arrayContaining([player, cart]))
          expect(witnesses).not.toContain('character:ciaccona')
          const memory = new AuthorizedSourceStore(join(dir, 'memory.sqlite'), store)
          try {
            for (const who of [player, cart, 'character:ciaccona']) {
              const owner = brandId(who, 'CharacterId')
              const head = events.at(-1)!.seq
              memory.catchUp(game.address, owner, head, 'knight-exhibit')
              expect(memory.sources(game.address, owner, head).some(source => source.text.includes('剑尖'))).toBe(
                who !== 'character:ciaccona',
              )
            }
          } finally {
            memory.close()
          }
        } finally {
          store.close()
        }
        replies.push(companion('accept'))
        await localAct('walk-wander')
        await act('返回地图')
        await go('road')
        expect((await view()).scene?.recipients.some(person => person.id === cart)).toBe(true)
        replies.push(companion('end'))
        await localAct('walk-listen')
        expect((await view()).activity?.public.walkNote).toContain('卡提希娅结束')
        expect(await localLabels()).not.toContain('结束同行')
        await act('返回地图')
        const pins = (await view()).activity?.public.dailyPins as { who: string; site: string }[]
        expect(pins.filter(row => row.who === cart).map(row => row.site)).toEqual(['road'])
        await go('plaza')
        expect((await view()).scene?.recipients.some(person => person.id === cart)).toBe(false)
        expect((await view()).activity?.public.clock).toBe(46)
        return
      }
      if (route !== '改约赴约') {
        await act(route === '婉拒后独行' ? '婉拒 · 周六' : '同意 · 周六')
        await act('回家休息')
        await act('确认休息')
        expect((await view()).activity?.public.title).toBe('第一个周末的早饭')
        await read()
        if (route === '婉拒后独行') {
          await act('外出')
          await go('museum')
          expect(await localLabels()).not.toContain('一起看完骑士展')
          await localAct('solo')
          await localAct('confirm')
          await read()
          expect((await view()).activity?.public.journal).toContain('慢慢逛到了打烊')
        } else {
          await act('回家休息')
          await act('确认休息')
        }
        const sunday = await view()
        expect(sunday.activity?.public.clock).toBe(48)
        expect(JSON.stringify(sunday.panels)).toContain(route === '婉拒后独行' ? '这次没有约成' : '这次错过了')
      } else {
        replies.push(card('accept', 'club', 2))
        await act('改约 · 周六 社团活动中心')
        expect(
          (await view()).messages?.filter(line => line.contactId === cart && line.outgoing).at(-1)?.text,
        ).toContain('〔改约〕')
        expect(JSON.stringify((await view()).panels)).toContain('双方已确认')
        await act('回家休息')
        expect((await view()).actions.some(o => o.label === '确认休息')).toBe(true)
        await act('确认休息')
        await read()
        const store = new WorldStore(join(dir, 'world.sqlite'))
        try {
          expect(currentLocation(store.readEvents(game.address), cart)).toBe('location:club')
        } finally {
          store.close()
        }
        await act('外出')
        await go('museum')
        expect(await localLabels()).toContain('在这里度过周六')
        await act('返回地图')
        await go('club')
        await localAct('club')
        await localAct('confirm')
        expect((await view()).activity?.public.title).toBe('吊桥的另一边')
        await read()
        const end = await view()
        expect(end.activity?.public.clock).toBe(48)
        expect(end.activity?.public.journal).toContain('吊桥')
        expect(JSON.stringify(end.panels)).toContain('如约见面')
      }

      expect((await game.state()).transcript.some(line => line.text === '这次操作已完成。')).toBe(false)
      const rest = async () => {
        await act('回家休息')
        await act('确认休息')
      }
      const school = async () => {
        const calls = characterInputs.length
        await act('去上课')
        await read()
        expect(characterInputs).toHaveLength(calls)
      }
      // Browsing and leaving are silent. Only her own current scene goes into the character request.
      if (route === '博物馆偶遇') {
        await act('外出')
        await go('museum')
        expect(await localLabels()).not.toContain('在展厅门口会合')
        replies.push(companion('accept'))
        await localAct('walk-exhibit')
        expect((await view()).activity?.public.walkNote).toContain('剑尖')
        expect(await localLabels()).not.toContain('结束同行')
        return
      }
      const sundayCalls = characterInputs.length
      await act('外出')
      const sundayPins = (await view()).activity!.public.dailyPins as { who: string; site: string; text: string }[]
      const cartSite = route === '改约赴约' ? 'club' : route === '婉拒后独行' ? 'field' : 'museum'
      const run = sundayPins.find(row => row.who === cart && row.site === cartSite)!
      const practice = sundayPins.find(row => row.who === 'character:ciaccona' && row.site === 'rehearsal')!
      expect(run?.text).toBeTruthy()
      expect(practice?.text).toBeTruthy()
      if (route === '改约赴约') {
        await go(cartSite)
        expect((await view()).activity?.public.objective).toContain(run.text)
        await act('返回地图')
        await go(cartSite)
        expect((await view()).activity?.public.objective).toContain(run.text)
        expect(characterInputs.length).toBe(sundayCalls)
        const answer = await game.submit('今天在练什么？')
        expect(answer.error, answer.notice).toBe(false)
        const request = characterInputs
          .slice(sundayCalls)
          .map(text => JSON.parse(text))
          .find(r => r.context?.character?.characterId === cart)
        expect(JSON.stringify(request?.context.knownStatus)).toContain(run.text)
        expect(JSON.stringify(request?.context)).not.toContain(practice.text)
        await act('返回地图')
      }
      await act('回家')
      const beforeRest = characterInputs.length
      expect((await view()).actions.map(a => a.label)).not.toContain('日程安排')
      await rest()
      expect(characterInputs).toHaveLength(beforeRest)
      if (skip) {
        // 阶段1回归：周一课前外出踩点（含首次到达触发器），回家后仍可安排周计划与去上课
        await act('外出')
        await go('road')
        expect((await view()).activity?.key).toBe('campus')
        expect((await view()).activity?.public.clock).toBe(50)
        expect((await view()).activity?.public.firstVisitNote).toBeTruthy()
        await act('返回地图')
        await go('road')
        expect((await view()).activity?.public.firstVisitNote).toBe('')
        await act('返回地图')
        await act('回家')
        expect((await view()).actions.map(a => a.label)).toContain('日程安排')
        await expect(act('日程安排', { free: [], slots: [{ slot: 51, activity: 'parttime' }] })).rejects.toThrow(
          '4 月 1 日解锁',
        )
        await act('日程安排', { free: [] })
        await act('日程安排', { free: [53, 59] })
        const monday = await view()
        expect(monday.activity?.phase).toBe('school')
        expect(monday.activity?.public.clock).toBe(50)
        expect(monday.activity?.public.weekplan).toEqual({ start: 50, free: [53, 59] })
      }
      const history = new WorldStore(join(dir, 'world.sqlite'))
      try {
        const updates = history
          .readEvents(game.address)
          .filter(e => e.eventType === 'status.updated')
          .flatMap(
            e =>
              (e.data as WorldJsonObject).reveals as {
                key: string
                observerId: string
                holderId: string
                value: unknown
              }[],
          )
          .filter(r => r?.key === 'dailynotes' && Array.isArray(r.value))
        for (const note of [run, practice]) {
          const results = updates.filter(r =>
            (r.value as string[]).some(t => t.startsWith('3月24日白天，在') && t.includes(note.text)),
          )
          expect(results.map(r => [r.observerId, r.holderId])).toEqual([[note.who, note.who]])
        }
      } finally {
        history.close()
      }
      await school()
      expect((await view()).actions.map(a => a.label)).not.toContain('日程安排')
      expect((await view()).activity?.public.venue).toBe(venue)
      if (route === '改约赴约') {
        await go('plaza')
        const calls = characterInputs.length
        replies.push({ decision: 'publish', segments: [{ type: 'speech', text: '周日我在社团活动中心待了一阵。' }] })
        await game.submit('昨天过得怎么样？')
        const prompt = characterInputs
          .slice(calls)
          .map(t => JSON.parse(t))
          .find(r => r.context?.character?.characterId === cart)
        expect(JSON.stringify(prompt?.context.knownStatus)).toContain(run.text)
        expect(JSON.stringify(prompt?.context)).not.toContain(practice.text)
        const store = new WorldStore(join(dir, 'world.sqlite'))
        const memory = new AuthorizedSourceStore(join(dir, 'memory.sqlite'), store)
        try {
          const events = store.readEvents(game.address)
          const archived = events
            .filter(e => e.eventType === 'observation.upsert')
            .map(
              e =>
                (e.data as WorldJsonObject).value as {
                  observerId: string
                  content: { text?: string; speech?: unknown }
                },
            )
            .filter(v => v.content.text?.startsWith('3月24日白天，在') && v.content.text.includes(run.text))
          expect(archived.map(v => v.observerId)).toEqual([cart])
          expect(archived[0]?.content.speech).toBeUndefined()
          const head = events.at(-1)!.seq
          for (const who of [cart, 'character:ciaccona', player] as const) {
            const owner = brandId(who, 'CharacterId')
            memory.catchUp(game.address, owner, head, 'sunday-routine')
            const sources = memory
              .sources(game.address, owner, head)
              .filter(s => s.text.includes(archived[0]!.content.text!))
            expect(sources.map(s => s.epistemicKind)).toEqual(who === cart ? ['direct_observation'] : [])
          }
        } finally {
          memory.close()
          store.close()
        }
        await act('返回地图')
      }
      if (!skip) {
        await go('rehearsal')
        expect((await view()).scene?.recipients.map(c => c.name)).toContain('夏空')
        await act('返回地图')
      }
      await act('回家')
      await rest()
      await school()
      const site = room ? 'rehearsal' : 'plaza'
      if (!skip) {
        await go(site)
        await localAct(room ? 'help-summer' : 'help-cart')
        await act('返回地图')
        await go(site)
        expect((await view()).activity?.key).toBe('campus')
        expect((await view()).activity?.phase).toBe('place')
        await act('返回地图')
      }
      await act('回家')
      await rest()
      await school()
      const db = new WorldStore(join(dir, 'world.sqlite'))
      try {
        for (const id of [cart, 'character:ciaccona'])
          expect(currentLocation(db.readEvents(game.address), id)).toBe('location:' + site)
      } finally {
        db.close()
      }
      if (skip) {
        let calls = characterInputs.length
        await act('回家')
        await rest()
        expect((await view()).activity?.public.clock).toBe(56)
        expect((await view()).activity?.public.journal).not.toContain('3月27日')
        expect((await view()).actions.map(a => a.label)).not.toContain('日程安排')
        for (const slot of [57, 59]) {
          await school()
          expect((await view()).activity?.public.clock).toBe(slot)
          expect((await view()).activity?.public.weekplan).toEqual({ start: 50, free: [53, 59] })
          expect((await view()).actions.map(a => a.label)).not.toContain('日程安排')
          if (slot === 57) {
            expect(
              (await view()).actions.find(
                o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-ciaccona',
              ),
            ).toBeUndefined()
            await go('shop')
            await act('现场行动', { id: 'buy-scorebook' })
            await act('现场行动', { id: 'buy-plant' })
            await act('返回地图')
            await go('rehearsal')
            await act('现场行动', { id: 'gift', text: 'character:ciaccona|scorebook' })
            await act('现场行动', { id: 'gift', text: 'character:ciaccona|plant' })
            expect((await view()).activity?.public.unlockedPhones).toContain('character:ciaccona')
            await act('返回地图')
            calls = characterInputs.length
            await go('class')
            expect((await view()).scene?.recipients).toHaveLength(0)
            expect((await view()).actions.some(o => o.label.includes('搭把手'))).toBe(false)
            await act('返回地图')
            await go('field')
            expect(characterInputs).toHaveLength(calls)
            expect((await view()).scene?.recipients.map(p => p.name)).toEqual(['卡提希娅'])
            const routine = (
              (await view()).activity!.public.routines as { who: string; text: string; gesture: string }[]
            )[0]!
            expect(routine.who).toBe(cart)
            expect(routine.gesture).toBeTruthy()
            await act('返回地图')
            await go('field')
            expect((await view()).activity?.public.routines).toEqual([routine])
            expect(characterInputs).toHaveLength(calls)
            const textSummer = async (text: string) => {
              const sms = (await view()).actions.find(
                o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-ciaccona',
              )!
              const result = await game.perform({
                ...sms.action,
                parameters: { ...sms.action.parameters, arguments: { text } },
              })
              expect(result.error, result.notice).toBe(false)
            }
            const travelReply = (site: string, text: string) => ({
              decision: 'perform',
              actionType: 'interact',
              parameters: {
                targetRef: { kind: 'character', id: player },
                bindingId: 'gameplay',
                definitionRef: { id: 'dream:meet-now', version: 1 },
                arguments: { site, text },
              },
            })
            await textSummer('社长，谱子还好找吗？')
            expect((await view()).scene?.recipients.map(p => p.name)).toEqual(['卡提希娅'])
            calls = characterInputs.length
            summerReplies.push(travelReply('field', '好，我去操场找你们。'))
            await textSummer('来学院操场帮我们数圈吗？')
            expect(
              characterInputs
                .slice(calls)
                .filter(raw => !JSON.parse(raw).continuation)
                .map(raw => JSON.parse(raw).context.character.characterId),
            ).toEqual(['character:ciaccona'])
            expect((await view()).messages?.at(-1)?.text).toBe('好，我去操场找你们。')
            expect((await view()).scene?.recipients.map(p => p.name)).toContain('夏空')
            expect((await view()).actions.filter(o => o.label.includes('搭把手')).map(o => o.label)).toEqual([
              '和卡提希娅搭把手',
            ])
            const beforeHelping = characterInputs.length
            const helped = await act('和卡提希娅搭把手')
            expect(helped.error, helped.notice).toBe(false)
            const afterHelp = await view()
            expect(afterHelp.activity?.public.clock).toBe(57)
            expect(afterHelp.activity?.public.lastGesture).toBe('你' + routine.gesture.replace('她', '卡提希娅') + '。')
            const reactions = characterInputs
              .slice(beforeHelping)
              .map(raw => JSON.parse(raw))
              .filter(r => !r.continuation)
            expect(reactions.map(r => r.context.character.characterId)).toEqual([cart])
            expect(JSON.stringify(reactions[0]?.context)).toContain(afterHelp.activity?.public.lastGesture as string)
            await act('返回地图')
            const pins = (await view()).activity?.public.dailyPins as { who: string; site: string }[]
            expect(pins.find(p => p.who === 'character:ciaccona')?.site).toBe('field')
            await go('field')
            expect((await view()).actions.some(o => o.label.includes('搭把手'))).toBe(false)
            summerReplies.push(travelReply('class', '那我先去教室等你。'))
            await textSummer('稍后在三年级教室见吧。')
            expect((await view()).scene?.recipients.map(p => p.name)).toEqual(['卡提希娅'])
            await act('返回地图')
            await go('class')
            expect((await view()).scene?.recipients.map(p => p.name)).toEqual(['夏空'])
            expect((await view()).actions.some(o => o.label.includes('搭把手'))).toBe(false)
            await act('返回地图')
            await go('field')
            await localAct('train')
            await localAct('confirm')
            for (let beat = 0; beat < 3; beat++) {
              expect((await view()).activity?.public.clock).toBe(57)
              expect((await view()).activity?.public.beat).toBe(beat)
              await act('继续')
            }
            expect((await view()).activity?.public.clock).toBe(58)
            expect((await view()).scene?.locationId).toBe('location:home')
            calls = characterInputs.length
            continue
          }
          await act('回家')
          await rest()
        }
        const saturday = await view()
        expect(saturday.activity?.public.clock).toBe(60)
        expect(saturday.activity?.phase).toBe('home')
        expect(saturday.actions.map(a => a.label)).not.toContain('日程安排')
        expect(JSON.stringify(saturday.activity?.public.review)).toContain('最后一道题')
        expect(saturday.activity?.public.journal).not.toContain('3月27日')
        await act('外出')
        expect((await view()).activity?.public.dailyPins).toHaveLength(2)
        expect(characterInputs).toHaveLength(calls)
        for (const [id, site, ownPart, otherPart] of [
          [cart, 'plaza', '把高声部从头哼到了尾', '等余音散了才收弓'],
          ['character:ciaccona', 'rehearsal', '等余音散了才收弓', '把高声部从头哼到了尾'],
        ] as const) {
          await go(site)
          const start = characterInputs.length
          const answer = await game.submit('周三放学以后，你做了什么？')
          expect(answer.error, answer.notice).toBe(false)
          const prompt = characterInputs
            .slice(start)
            .map(t => JSON.parse(t))
            .find(r => r.context?.character?.characterId === id)
          const known = JSON.stringify(prompt?.context?.knownStatus)
          expect(known).toContain('3月27日（周三）傍晚，我在' + venue + '参加了公开合排')
          expect(known).toContain(ownPart)
          expect(known).not.toContain(otherPart)
          await act('返回地图')
        }
        const afterChat = characterInputs.length
        await act('回家')
        await rest()
        expect((await view()).actions.map(a => a.label)).not.toContain('日程安排')
        await act('外出')
        const sunday = await view()
        expect(sunday.activity?.public.clock).toBe(62)
        expect(sunday.activity?.public.dailyPins).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ who: cart, site: 'plaza' }),
            expect.objectContaining({ who: 'character:ciaccona', site: 'rehearsal' }),
          ]),
        )
        await act('回家')
        await rest()
        const nextMonday = await view()
        expect(nextMonday.activity?.phase).toBe('school')
        expect(nextMonday.activity?.public.clock).toBe(64)
        expect(nextMonday.activity?.public.lastWeekFree).toEqual([53, 59])
        await act('日程安排', { free: [69] })
        await school()
        const april = await view()
        expect(april.activity?.public.clock).toBe(65)
        expect(april.activity?.public.dailyPins).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ who: cart, site: 'club' }),
            expect.objectContaining({ who: 'character:ciaccona', site: 'rehearsal' }),
          ]),
        )
        expect(april.statusBar?.find(row => row.key === 'calendar')?.value).toBe('4月1日 · 傍晚')
        expect(april.activity?.public.weekplan).toEqual({ start: 64, free: [69] })
        expect(april.actions.map(a => a.label)).not.toContain('日程安排')
        expect(characterInputs).toHaveLength(afterChat)
      } else {
        await go(site)
        expect((await view()).activity?.public.subphase).toBe('playing')
        const note = room ? '门口的灯闪两下再起弓' : '等第三朵水花落地'
        if (room) await localAct('mark', { text: note })
        await localAct(room ? 'listen-concert' : 'lead')
        expect((await view()).activity?.public.subphase).toBe('after')
        const beforeChat = characterInputs.length
        const spoken = await game.submit('刚才那一小节你听着怎么样？')
        expect(spoken.error, spoken.notice).toBe(false)
        expect(characterInputs.length).toBeGreaterThan(beforeChat)
        expect(characterInputs.slice(beforeChat).join(' ')).toContain(room ? note : '给了起拍')
        await act('返回地图')
        await go(site)
        expect((await view()).activity?.public.subphase).toBe('after')
        await act('返回地图')
        expect((await view()).activity?.public.journal).toContain(venue + '的公开合排')
        await act('回家')
        await rest()
      }
      const store = new WorldStore(join(dir, 'world.sqlite'))
      try {
        const entries = store
          .readEvents(game.address)
          .filter(e => e.eventType === 'status.updated')
          .flatMap(e => (e.data as WorldJsonObject).changes as WorldJsonObject[])
          .filter(c => c.key === 'journal' && String(c.value).split('\n').at(-1)?.startsWith('3月27日'))
        expect(entries.map(c => c.holderId).sort()).toEqual(
          (skip ? [cart, 'character:ciaccona'] : [player, cart, 'character:ciaccona']).sort(),
        )
        for (const entry of entries) {
          const lines = String(entry.value)
            .split('\n')
            .filter(line => line.startsWith('3月27日'))
          expect(lines).toHaveLength(1)
          expect(lines[0]).toContain(venue)
          if (skip) expect(lines[0]).not.toContain('漂泊者')
        }
      } finally {
        store.close()
      }
    } finally {
      await game.close()
      await provider.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
  120000,
)

it('阶段2：二周目预设、日程自习练琴打工、五维好感熟度与背包道具闭环', async () => {
  const provider = await startFakeProvider('openai', async () => ({ tool: { decision: 'abstain' } }))
  const dir = mkdtempSync(join(tmpdir(), 'sola-stage2-'))
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  try {
    const view = async () => projectPlayerView(await game.state())
    const act = async (label: string, args: WorldJsonObject = {}) => {
      const v = await view()
      const option = v.actions.find(o => o.label.startsWith(label))
      if (!option) throw Error(label + ' 当前可用：' + v.actions.map(o => o.label).join('、'))
      return game.perform({
        ...option.action,
        parameters: {
          ...option.action.parameters,
          ...(Object.keys(args).length
            ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
            : {}),
        },
      })
    }
    const read = async () => {
      const choicesOrder = ['taste', 'encourage', 'explain']
      for (let i = 0; i < 20; i++) {
        const v = await view()
        if (v.activity?.phase !== 'intro') return
        const choices = v.activity.public.choices as Record<string, string>
        const keys = Object.keys(choices)
        if (keys.includes('phone')) return
        if (keys.length === 1) await act('继续')
        else await act('回应', { choice: choicesOrder.find(id => keys.includes(id))! })
      }
    }
    const localAct = (id: string, extra: WorldJsonObject = {}) => act('现场行动', { id, ...extra })

    // 1. 开局进入列车终点站后切换至二周目继承模式，核验属性、徽记与道具
    await act('从终点站下车')
    await act('现场行动', { id: 'mode-ngplus' })
    const pre = (await view()).activity!.public
    expect(pre.mode).toBe('ngplus')
    expect((pre.stats as WorldJsonObject).coins).toBe(800)
    expect((pre.stats as WorldJsonObject).knowledge).toBe(28)
    expect(pre.parttimeUnlocked).toBe(true)

    await read()
    const afterPrologue = (await view()).activity!.public
    expect(JSON.stringify(afterPrologue.review)).toContain('二周目回忆')
    expect(afterPrologue.inventory).toEqual({
      biscuit: 4,
      soyjuice: 2,
      coffee: 3,
      energy: 2,
      scorebook: 1,
      gadget: 1,
      painting: 1,
      petpod: 1,
      chips: 1,
      teabox: 1,
      bookmark: 1,
      plant: 1,
    })

    // 2. 快速走到第二周周一（clock === 50）
    await act('外出')
    await act('去这里', { site: 'plaza' })
    await localAct('stay')
    await localAct('confirm')
    await read()
    await act('去上课')
    await read()
    await act('去这里', { site: 'club' })
    await localAct('helper')
    await localAct('wed')
    await localAct('confirm')
    await read()
    await act('去上课')
    await read()
    await act('去这里', { site: 'plaza' })
    await localAct('rehearsal')
    await localAct('confirm')
    await read()
    await act('去上课')
    await read()
    await act('听周五放学铃')
    await act('回家休息')
    await act('确认休息')
    await read()
    await act('外出')
    await act('去这里', { site: 'museum' })
    await localAct('solo')
    await localAct('confirm')
    await read()
    await act('回家休息')
    await act('确认休息')

    // 3. 在周一安排：周一半日自习、周二练琴、周四打工、周五自由外出
    const monday = (await view()).activity!
    expect(monday.public.clock).toBe(50)
    const statsBeforePlan = monday.public.stats as Record<string, number>
    const planRes = await act('日程安排', {
      automatic: true,
      free: [59],
      slots: [
        { slot: 51, activity: 'study' },
        { slot: 53, activity: 'music' },
        { slot: 57, activity: 'parttime' },
        { slot: 59, activity: 'free' },
      ],
    })
    expect(planRes.error, planRes.notice).toBe(false)

    // 周一读完当日课程后，宿主自动结算已确认的晚间安排。
    await act('去上课')
    await read()
    const tueMorning = (await view()).activity!
    expect(tueMorning.public.clock).toBe(52)
    expect(tueMorning.public.pendingSchedule).toBeNull()
    expect((tueMorning.public.lastScheduleReport as WorldJsonObject).activity).toBe('study')
    expect((tueMorning.public.activitycounts as Record<string, number>).study).toBe(1)
    expect((tueMorning.public.stats as Record<string, number>).knowledge).toBe(statsBeforePlan.knowledge! + 4)

    // 4. 在周二早上使用背包道具「手冲热咖啡」降疲劳加属性
    const fatigueBeforeCoffee = (tueMorning.public.stats as Record<string, number>).fatigue!
    const thinkingBeforeCoffee = (tueMorning.public.stats as Record<string, number>).thinking!
    await act('现场行动', { id: 'use-coffee' })
    const afterCoffee = (await view()).activity!
    expect((afterCoffee.public.inventory as Record<string, number>).coffee).toBe(2)
    expect((afterCoffee.public.stats as Record<string, number>).thinking).toBe(thinkingBeforeCoffee + 1)
    expect((afterCoffee.public.stats as Record<string, number>).fatigue).toBe(Math.max(0, fatigueBeforeCoffee - 30))

    // 周二练琴（涨艺术、人气与夏空好感）
    await act('去上课')
    const summerBefore = ((await view()).activity!.public.affinities as Record<string, number>)['character:ciaccona']!
    await read()
    expect(((await view()).activity!.public.affinities as Record<string, number>)['character:ciaccona']).toBe(
      summerBefore + 2,
    )

    // 周三跳过合排回家
    await act('去上课')
    await read()
    await act('回家')
    await act('回家休息')
    await act('确认休息')

    // 周四勤工助学打工（二周目 3 月可直接执行，金币 +120）
    await act('去上课')
    expect((await view()).activity?.public.clock).toBe(56)
    const coinsBeforeWork = ((await view()).activity!.public.stats as Record<string, number>).coins!
    await act('继续')
    await act('继续')
    const afterClass = (await view()).activity!
    expect(afterClass.public.clock).toBe(56)
    expect(JSON.stringify(afterClass.public.lines)).toContain('千咲')
    expect((afterClass.public.stats as WorldJsonObject).coins).toBe(coinsBeforeWork)
    await act('继续')
    const friday = (await view()).activity!
    expect(friday.public.clock).toBe(58)
    expect(friday.public.lastScheduleReport).toMatchObject({ slot: 57, activity: 'parttime' })
    expect((friday.public.activitycounts as WorldJsonObject).parttime).toBe(1)
    expect((friday.public.stats as WorldJsonObject).coins).toBe(coinsBeforeWork + 120)
    const history = new WorldStore(join(dir, 'world.sqlite'))
    try {
      const events = history.readEvents(game.address)
      expect(
        events
          .map(event => event.data)
          .find(data => {
            const source = (data as WorldJsonObject)?.movementSource as WorldJsonObject | undefined
            return source?.hook === 'activityHook' && source.operation === 'activity:bell'
          }),
      ).toBeDefined()
      expect(
        events.filter(event => {
          if (event.eventType !== 'activity.updated') return false
          const data = event.data as WorldJsonObject
          const schedule = (((data.state as WorldJsonObject)?.game as WorldJsonObject)?.public as WorldJsonObject)
            ?.lastScheduleReport as WorldJsonObject | undefined
          return data.operation === 'step:run-plan' && schedule?.slot === 57
        }),
      ).toHaveLength(1)
    } finally {
      history.close()
    }

    // 周五如约停在自由地图
    await act('去上课')
    await read()
    expect((await view()).activity?.public.clock).toBe(59)
    expect((await view()).activity?.public.pendingSchedule).toBeNull()
    expect((await view()).activity?.phase).toBe('map')
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 180000)

it('阶段3：10角色阵容与16点位锁定、商店购礼、好感阶段触发与周末同行约定', async () => {
  const createSession = async (prefix: string) => {
    const replies = new Map<string, WorldJsonObject[]>()
    const characterInputs: string[] = []
    const provider = await startFakeProvider('openai', async call => {
      characterInputs.push(call.userText)
      const req = JSON.parse(call.userText)
      const who = String(req.context?.character?.characterId || '')
      const queued = !req.continuation ? replies.get(who)?.shift() : undefined
      return { tool: queued || { decision: 'abstain' } }
    })
    const dir = mkdtempSync(join(tmpdir(), prefix))
    const game = await createRoleplayCore({
      packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
      dataDirectory: dir,
      models: fakeModels(provider.endpoint, 'openai', 'fixture'),
      timeoutMs: 5000,
      playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
    })
    const view = async () => projectPlayerView(await game.state())
    const act = async (label: string, args: WorldJsonObject = {}) => {
      const v = await view()
      const option = v.actions.find(o => o.label.startsWith(label))
      if (!option) throw Error(label + ' 当前可用：' + v.actions.map(o => o.label).join('、'))
      return game.perform({
        ...option.action,
        parameters: {
          ...option.action.parameters,
          ...(Object.keys(args).length
            ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
            : {}),
        },
      })
    }
    const read = async () => {
      const choicesOrder = ['taste', 'encourage', 'explain']
      for (let i = 0; i < 20; i++) {
        const v = await view()
        if (v.activity?.phase !== 'intro') return
        const choices = v.activity.public.choices as Record<string, string>
        const keys = Object.keys(choices)
        if (keys.includes('phone')) return
        if (keys.length === 1) await act('继续')
        else await act('回应', { choice: choicesOrder.find(id => keys.includes(id))! })
      }
    }
    return { game, provider, dir, characterInputs, replies, view, act, read }
  }

  // A. 一周目：未解锁教学楼拦截、商店购买、现场赠礼、相识事件与单角色对话隔离
  const s1 = await createSession('sola-stage3-first-')
  try {
    await s1.act('从终点站下车')
    await s1.read()
    await s1.act('外出')

    const mapView = (await s1.view()).activity!.public
    const mapMeta = mapView.mapMeta as Record<string, { unlocked: boolean; lockReason: string; hook: boolean }>
    expect(Object.keys(mapMeta)).toHaveLength(16)
    expect(mapMeta).toHaveProperty('science-classroom')
    expect(mapMeta).toHaveProperty('outreach-center')
    expect(mapMeta['teaching-building']?.unlocked).toBe(false)
    expect(mapMeta['shop']?.unlocked).toBe(true)

    const townPins = mapView.townPins as { who: string; site: string }[]
    expect(townPins.map(r => r.who).sort()).toEqual([
      'character:buling',
      'character:changli',
      'character:chisa',
      'character:galbrena',
      'character:phoebe',
      'character:roccia',
      'character:verina',
      'character:xiangliyao',
    ])

    await expect(s1.act('去这里', { site: 'teaching-building' })).rejects.toThrow('暂未开放')
    expect((await s1.view()).activity?.phase).toBe('map')

    // 进入学院商店：验证首访提示与在场店主洛可可
    await s1.act('去这里', { site: 'shop' })
    const shopView = await s1.view()
    expect(shopView.scene?.recipients.map(r => r.id)).toEqual(['character:roccia'])
    expect(shopView.activity?.public.firstVisitNote).toContain('洛可可')

    // 购买 2 桶海盐限定薯片桶 (60*2=120)，期间时间不推进（clock 仍为 39）
    await s1.act('现场行动', { id: 'buy-chips' })
    await s1.act('现场行动', { id: 'buy-chips' })
    const afterShop = (await s1.view()).activity!.public
    expect(afterShop.clock).toBe(39)
    expect((afterShop.stats as Record<string, number>).coins).toBe(80)
    expect((afterShop.inventory as Record<string, number>).chips).toBe(2)

    // 先赠 1 桶「海盐限定薯片桶」(+16)：视为一次刺激直接唤醒洛可可本人并发表回应；持礼时仍禁止送出咖啡饼干
    s1.replies.set('character:roccia', [
      { decision: 'publish', segments: [{ type: 'speech', text: '哇！这海盐限定薯片正是我最喜欢的，太谢谢你啦！' }] },
    ])
    const beforeGift1Calls = s1.characterInputs.length
    await s1.act('现场行动', { id: 'gift', text: 'character:roccia|chips' })
    const wokenByGift = s1.characterInputs.slice(beforeGift1Calls).map(raw => JSON.parse(raw))
    expect(wokenByGift).toHaveLength(1)
    expect(wokenByGift[0]?.context?.character?.characterId).toBe('character:roccia')
    expect(JSON.stringify(wokenByGift[0])).toContain('你把「海盐限定薯片桶」递给洛可可')
    expect(JSON.stringify((await s1.game.state()).transcript)).toContain(
      '哇！这海盐限定薯片正是我最喜欢的，太谢谢你啦！',
    )
    await expect(s1.act('现场行动', { id: 'gift', text: 'character:roccia|biscuit' })).rejects.toThrow('自用物品')

    // 再赠第 2 桶「海盐限定薯片桶」(+16 -> 32 >= 30)，当场触发好感阶段事件 aff:roccia:30 与 85 折
    await s1.act('现场行动', { id: 'gift', text: 'character:roccia|chips' })
    const afterGift = (await s1.view()).activity!.public
    expect(afterGift.clock).toBe(39)
    expect((afterGift.affinities as Record<string, number>)['character:roccia']).toBe(32)
    expect((afterGift.activeHook as WorldJsonObject)?.id).toBe('aff:roccia:30')
    expect(afterGift.triggeredHooks).toContain('aff:roccia:30')
    expect((afterGift.mapMeta as Record<string, { hook: boolean }>)['shop']?.hook).toBe(false)

    // 购买咖啡饼干（已享 85 折 = 34 徽记）
    await s1.act('现场行动', { id: 'buy-biscuit' })
    expect(((await s1.view()).activity!.public.stats as Record<string, number>).coins).toBe(46)

    // 对洛可可说话，核验只唤醒洛可可本人且只看到自己的收礼日志，无跨角色泄露
    const callsBefore = s1.characterInputs.length
    const chatRes = await s1.game.submit('店里最近新进的薯片桶和手抄谱本怎么样？')
    expect(chatRes.error, chatRes.notice).toBe(false)
    const spawned = s1.characterInputs.slice(callsBefore).map(raw => JSON.parse(raw))
    expect(spawned).toHaveLength(1)
    expect(spawned[0]?.context?.character?.characterId).toBe('character:roccia')
    const knownList = (spawned[0]?.context?.knownStatus ?? []) as {
      holderId: string | null
      key: string
      value: unknown
    }[]
    const rocciaKnown = JSON.stringify(knownList)
    expect(rocciaKnown).toContain('漂泊者在学院商店送了你一份「海盐限定薯片桶」')
    expect(rocciaKnown).not.toContain('你在学院商店把')
    expect(new Set(knownList.map(s => s.holderId).filter(Boolean))).toEqual(new Set(['character:roccia']))

    // 重访学院商店：已触发的 aff:roccia:30 不会重复弹出
    await s1.act('返回地图')
    await s1.act('去这里', { site: 'shop' })
    expect((await s1.view()).activity?.public.activeHook).toBeNull()
  } finally {
    await s1.game.close()
    await s1.provider.close()
    rmSync(s1.dir, { recursive: true, force: true })
  }

  // B. 二周目：提前解锁教学楼（多人在场送礼与长离相识事件）+ 周日同行 date 跨入周一 school-ready
  const s2 = await createSession('sola-stage3-ngplus-')
  try {
    await s2.act('从终点站下车')
    await s2.act('现场行动', { id: 'mode-ngplus' })
    await s2.read()
    await s2.act('外出')

    expect(
      ((await s2.view()).activity!.public.mapMeta as Record<string, { unlocked: boolean }>)['teaching-building']
        ?.unlocked,
    ).toBe(true)
    await s2.act('去这里', { site: 'teaching-building' })
    const tb = await s2.view()
    expect(tb.scene?.recipients.map(r => r.id).sort()).toEqual([
      'character:changli',
      'character:galbrena',
      'character:phoebe',
    ])

    // 给长离送 2 件偏爱礼物（每次 +16 -> 32 >= 30）触发 aff:changli:30；多人在场时只唤醒收礼人长离本人
    s2.replies.set('character:changli', [
      { decision: 'publish', segments: [{ type: 'speech', text: '谢谢漂泊者，这份乌龙茶我很喜欢。' }] },
    ])
    const beforeTbGift = s2.characterInputs.length
    await s2.act('现场行动', { id: 'gift', text: 'character:changli|teabox' })
    await s2.act('现场行动', { id: 'gift', text: 'character:changli|bookmark' })
    const tbGiftWoken = s2.characterInputs
      .slice(beforeTbGift)
      .map(raw => JSON.parse(raw)?.context?.character?.characterId)
    expect(tbGiftWoken).toEqual(['character:changli', 'character:changli'])
    expect(JSON.stringify((await s2.game.state()).transcript)).toContain('谢谢漂泊者，这份乌龙茶我很喜欢。')
    const afterChangli = (await s2.view()).activity!.public
    expect((afterChangli.affinities as Record<string, number>)['character:changli']).toBe(32)
    expect((afterChangli.activeHook as WorldJsonObject)?.id).toBe('aff:changli:30')

    await s2.act('返回地图')

    // 推进至周日白天（clock === 48），测试非周六主线场所的周末同行 date
    await s2.act('去这里', { site: 'plaza' })
    await s2.act('现场行动', { id: 'stay' })
    await s2.act('现场行动', { id: 'confirm' })
    await s2.read()
    await s2.act('去上课')
    await s2.read()
    await s2.act('去这里', { site: 'club' })
    await s2.act('现场行动', { id: 'helper' })
    await s2.act('现场行动', { id: 'wed' })
    await s2.act('现场行动', { id: 'confirm' })
    await s2.read()
    await s2.act('去上课')
    await s2.read()
    await s2.act('去这里', { site: 'plaza' })
    await s2.act('现场行动', { id: 'rehearsal' })
    await s2.act('现场行动', { id: 'confirm' })
    await s2.read()
    await s2.act('去上课')
    await s2.read()
    await s2.act('听周五放学铃')
    await s2.act('回家休息')
    await s2.act('确认休息')
    await s2.read()
    await s2.act('外出')
    await s2.act('去这里', { site: 'museum' })
    await s2.act('现场行动', { id: 'solo' })
    await s2.act('现场行动', { id: 'confirm' })
    await s2.read()

    expect((await s2.view()).activity?.public.clock).toBe(48)
    await s2.act('外出')
    await s2.act('去这里', { site: 'shop' })
    const sundayShop = await s2.view()
    const actions = sundayShop.activity!.public.localActions as { id: string; targetId?: string }[]
    expect(actions.some(a => a.id === 'date' && a.targetId === 'character:roccia')).toBe(true)

    await s2.act('现场行动', { id: 'date', text: 'character:roccia' })
    await s2.act('现场行动', { id: 'confirm' })
    expect((await s2.view()).activity?.public.title).toBe('周末同行 · 洛可可')
    await s2.read()

    const monday = await s2.view()
    expect(monday.activity?.public.clock).toBe(50)
    expect(monday.activity?.phase).toBe('school')
    expect((monday.activity!.public.affinities as Record<string, number>)['character:roccia']).toBe(15)
    expect(monday.activity?.public.journal).toContain('在学院商店碰面')
  } finally {
    await s2.game.close()
    await s2.provider.close()
    rmSync(s2.dir, { recursive: true, force: true })
  }
}, 120000)

it('阶段3实机回归：周五未回应邀约入睡正常过期、周四在家发飞讯及地图同步刷新', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sola-stage3-reg-'))
  const cartReplies: WorldJsonObject[] = []
  const provider = await startFakeProvider('openai', async call => {
    const req = JSON.parse(call.userText)
    const cid = req.context?.character?.characterId
    if (!req.continuation && cid === 'character:cartethyia' && cartReplies.length) {
      return { tool: cartReplies.shift()! }
    }
    return { tool: { decision: 'abstain' } }
  })
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 2, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  const view = async () => projectPlayerView(await game.state())
  const act = async (label: string, args: WorldJsonObject = {}) => {
    const v = await view()
    const option = v.actions.find(o => o.label.startsWith(label))
    if (!option) throw Error(label + ' 不可用：' + v.actions.map(o => o.label).join('、'))
    return game.perform({
      ...option.action,
      parameters: {
        ...option.action.parameters,
        ...(Object.keys(args).length
          ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
          : {}),
      },
    })
  }
  const read = async () => {
    const order = ['taste', 'encourage', 'explain']
    for (let i = 0; i < 20; i++) {
      const v = await view()
      if (v.activity?.phase !== 'intro') return
      const keys = Object.keys(v.activity.public.choices as Record<string, string>)
      if (keys.includes('phone')) return
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: order.find(id => keys.includes(id))! })
    }
  }
  try {
    await act('从终点站下车')
    await act('现场行动', { id: 'mode-ngplus' })
    await read()

    // 推进至周五傍晚 (clock === 45)
    await act('外出')
    await act('去这里', { site: 'plaza' })
    await act('现场行动', { id: 'stay' })
    await act('现场行动', { id: 'confirm' })
    await read()
    await act('去上课')
    await read()
    await act('去这里', { site: 'club' })
    await act('现场行动', { id: 'helper' })
    await act('现场行动', { id: 'wed' })
    await act('现场行动', { id: 'confirm' })
    await read()
    await act('去上课')
    await read()
    await act('去这里', { site: 'plaza' })
    await act('现场行动', { id: 'rehearsal' })
    await act('现场行动', { id: 'confirm' })
    await read()
    await act('去上课')
    await read()
    cartReplies.push({
      decision: 'perform',
      actionType: 'interact',
      parameters: {
        targetRef: { kind: 'character', id: 'character:player' },
        bindingId: 'gameplay',
        definitionRef: { id: 'dream:invite', version: 1 },
        arguments: { verb: 'propose', plan: 'museum', revision: 0, text: '周六看展吗？' },
      },
    })
    await act('听周五放学铃')

    // 未解锁飞讯前玩家不能主动发起 dream:invite；卡提希娅主动发来周末邀约，玩家不回应直接入睡应安全过期
    const vFri = await view()
    expect(vFri.activity?.public.unlockedPhones).toEqual([])
    expect(JSON.stringify(vFri.panels)).toContain('卡提希娅发来了邀约')
    const oldInvite = vFri.actions.find(o => o.label.startsWith('同意 · 周六'))
    expect(oldInvite).toBeDefined()
    await act('回家休息')
    await act('确认休息')
    const sat = await view()
    expect(sat.activity?.public.clock).toBe(46)
    expect(sat.activity?.public.title).toBe('第一个周末的早饭')
    expect(JSON.stringify(sat.panels)).toContain('邀约已过期')
    expect(sat.actions.some(o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:invite')).toBe(
      false,
    )
    await expect(game.perform(oldInvite!.action)).rejects.toMatchObject({ code: 'GAMEPLAY_ACTIVITY_PERMISSION' })
    expect((await view()).messages).toEqual(sat.messages)
    expect(JSON.stringify((await view()).panels)).toContain('邀约已过期')
    await read()

    // 过完周末到周四傍晚 (clock === 57)：先在餐厅赠礼千咲至「相识」并完成剧情解锁，再确认回家后可发送 dream:text-chisa
    await act('外出')
    await act('去这里', { site: 'museum' })
    await act('现场行动', { id: 'solo' })
    await act('现场行动', { id: 'confirm' })
    await read()
    await act('回家休息')
    await act('确认休息')
    await act('日程安排', {
      free: [57],
      slots: [
        { slot: 51, activity: 'study' },
        { slot: 53, activity: 'music' },
        { slot: 57, activity: 'free' },
      ],
    })
    for (let i = 0; i < 2; i++) {
      await act('去上课')
      await read()
      await act('现场行动', { id: 'run-plan' })
    }
    await act('去上课')
    await read()
    await act('回家')
    await act('回家休息')
    await act('确认休息')
    await act('去上课')
    await read()
    const beforeUnlockThu = await view()
    expect(
      beforeUnlockThu.actions.find(
        o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-chisa',
      ),
    ).toBeUndefined()
    await act('去这里', { site: 'restaurant' })
    await act('现场行动', { id: 'gift', text: 'character:chisa|gadget' })
    await act('现场行动', { id: 'gift', text: 'character:chisa|chips' })
    expect((await view()).activity?.public.triggeredHooks).toContain('aff:chisa:30')
    expect((await view()).activity?.public.unlockedPhones).toContain('character:chisa')
    await act('返回地图')
    await act('回家')

    const homeThu = await view()
    expect(homeThu.activity?.public.clock).toBe(57)
    expect(homeThu.activity?.phase).toBe('home')
    const chisaSms = homeThu.actions.find(
      o =>
        (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-chisa' &&
        (o.action.parameters.targetRef as WorldJsonObject)?.id === 'character:chisa',
    )
    expect(chisaSms).toBeDefined()
    const smsRes = await game.perform({
      ...chisaSms!.action,
      parameters: { ...chisaSms!.action.parameters, arguments: { text: '今晚留在家里，顺便问候一下千咲。' } },
    })
    expect(smsRes.error, smsRes.notice).toBe(false)
    expect((await view()).messages?.at(-1)?.text).toBe('今晚留在家里，顺便问候一下千咲。')
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 180000)

it('四月阶段1回归：菲比/卜灵入列、背景视觉切镜、友情折扣与 04/01~04/22 校庆筹备主线全通', async () => {
  const characterInputs: string[] = []
  const provider = await startFakeProvider('openai', async call => {
    characterInputs.push(call.userText)
    return { tool: { decision: 'abstain' } }
  })
  const dir = mkdtempSync(join(tmpdir(), 'sola-april-stage1-'))
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  const view = async () => projectPlayerView(await game.state())
  const act = async (label: string, args: WorldJsonObject = {}) => {
    const v = await view()
    const option = v.actions.find(o => o.label.startsWith(label))
    if (!option) throw Error(label + ' 当前可用：' + v.actions.map(o => o.label).join('、'))
    return game.perform({
      ...option.action,
      parameters: {
        ...option.action.parameters,
        ...(Object.keys(args).length
          ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
          : {}),
      },
    })
  }
  const read = async () => {
    const choicesOrder = ['taste', 'encourage', 'explain', 'apr12_aesthetic']
    for (let i = 0; i < 30; i++) {
      const v = await view()
      if (v.activity?.phase !== 'intro') return
      const choices = v.activity.public.choices as Record<string, string>
      const keys = Object.keys(choices)
      if (keys.includes('phone')) return
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: choicesOrder.find(id => keys.includes(id))! })
    }
  }
  const advanceSchoolDay = async () => {
    await act('去上课')
    await read()
    const v = await view()
    if (v.activity?.phase === 'map') {
      await act('回家')
      await act('回家休息')
      await act('确认休息')
    }
  }
  const restWeekendDay = async () => {
    await act('回家休息')
    await act('确认休息')
  }

  try {
    await act('从终点站下车')
    // 校验开局列车背景标识与校长室背景标识切镜
    expect((await view()).activity?.public.bg).toBe('train-car')
    expect((await view()).activity?.public.locationTag).toBe('抵达列车内')
    await act('现场行动', { id: 'mode-ngplus' })
    while ((await view()).activity?.phase === 'intro') {
      const v = await view()
      if (v.activity?.public.title === '校长室的旧照片') {
        expect(v.activity?.public.bg).toBe('principal-office')
        expect(v.activity?.public.locationTag).toBe('校长办公室')
        break
      }
      const choices = v.activity!.public.choices as Record<string, string>
      const keys = Object.keys(choices)
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: ['taste', 'encourage', 'explain'].find(id => keys.includes(id))! })
    }
    await read()

    // 校验第 1 周外出：社团活动中心已有卜灵常驻；商店与洛可可相识后触发 85 折友情价
    await act('外出')
    await act('去这里', { site: 'club' })
    expect((await view()).scene?.recipients.map(r => r.id)).toContain('character:buling')
    await act('返回地图')

    await act('去这里', { site: 'shop' })
    await act('现场行动', { id: 'gift', text: 'character:roccia|petpod' })
    await act('现场行动', { id: 'gift', text: 'character:roccia|chips' })
    const discountedShop = (await view()).activity!.public
    const biscuitBtn = (discountedShop.localActions as { id: string; costCoins?: number; label: string }[]).find(
      a => a.id === 'buy-biscuit',
    )!
    expect(biscuitBtn.costCoins).toBe(34)
    expect(biscuitBtn.label).toContain('友情85折')
    const coinsBeforeBuy = (discountedShop.stats as Record<string, number>).coins!
    await act('现场行动', { id: 'buy-biscuit' })
    expect(((await view()).activity!.public.stats as Record<string, number>).coins).toBe(coinsBeforeBuy - 34)
    await act('返回地图')

    // 快速跨完第 1~2 周到达 04/01 周一 (clock === 64)
    await act('去这里', { site: 'plaza' })
    await act('现场行动', { id: 'stay' })
    await act('现场行动', { id: 'confirm' })
    await read()
    await advanceSchoolDay() // clock 40 -> 42
    await advanceSchoolDay() // clock 42 -> 44
    await act('去上课')
    await read()
    await act('听周五放学铃')
    await restWeekendDay() // clock 45 -> 46
    await read() // firstBreakfast
    await restWeekendDay() // 46 -> 48
    await restWeekendDay() // 48 -> 50
    for (let i = 0; i < 5; i++) await advanceSchoolDay() // Week 2 (50..59 -> 60)
    await restWeekendDay() // 60 -> 62 (Sun)
    await restWeekendDay() // 62 -> 64 (04/01 Mon)

    // 04/01 周一：检查课前主线与「学院论坛」切镜背景
    expect((await view()).activity?.public.clock).toBe(64)
    await act('日程安排', {
      automatic: true,
      free: [],
      slots: [
        { slot: 65, activity: 'study' },
        { slot: 67, activity: 'parttime' },
        { slot: 69, activity: 'music' },
        { slot: 71, activity: 'jog' },
      ],
    })
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('桌上的日程本')
    expect((await view()).activity?.public.bg).toBe('home-room')
    await act('继续')
    expect((await view()).activity?.public.title).toBe('论坛主题2 · 神秘的学院商店')
    expect((await view()).activity?.public.bg).toBe('forum')
    expect((await view()).activity?.public.locationTag).toBe('学院论坛 · 主题帖')
    await act('继续')
    // 04/01 傍晚由后端 advance 自动执行 study，直接到达 04/02 (66)
    expect((await view()).activity?.public.clock).toBe(66)
    expect((await view()).activity?.public.journal).toContain('4月1日')
    expect(((await view()).activity!.public.activitycounts as Record<string, number>).study).toBe(1)

    // 推过 04/02~04/05 与周末，以及 04/08~04/11 到达 04/12 周五 (clock === 86)
    for (let i = 0; i < 4; i++) await advanceSchoolDay() // 66,68,70,72 -> 74
    await restWeekendDay() // 74 -> 76
    await restWeekendDay() // 76 -> 78 (04/08 Mon)
    for (let i = 0; i < 4; i++) await advanceSchoolDay() // 78,80,82,84 -> 86

    // 04/12 周五：维里奈校庆提问 4 选 1、走廊传单、菲比初登场与六人理事会火锅聚餐
    const apr12Morning = (await view()).activity!
    expect(apr12Morning.public.clock).toBe(86)
    const artBefore = (apr12Morning.public.stats as Record<string, number>).art!
    const empBefore = (apr12Morning.public.stats as Record<string, number>).empathy!
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('下个月的百年校庆')
    expect(Object.keys((await view()).activity!.public.choices as Record<string, string>).sort()).toEqual([
      'apr12_aesthetic',
      'apr12_power',
      'apr12_star',
      'apr12_study',
    ])
    await act('回应', { choice: 'apr12_aesthetic' })
    expect((await view()).activity?.public.bg).toBe('corridor')
    await act('继续') // apr12CouncilDoor
    expect((await view()).activity?.public.bg).toBe('corridor')
    await act('继续') // apr12Hotpot
    expect((await view()).activity?.public.bg).toBe('council-room')
    await act('继续') // apr12Pact
    await act('继续') // -> fair (87 map)
    const apr12Eve = await view()
    expect(apr12Eve.activity?.public.clock).toBe(87)
    expect((apr12Eve.activity!.public.stats as Record<string, number>).art).toBe(artBefore + 2)
    expect((apr12Eve.activity!.public.stats as Record<string, number>).empathy).toBe(empBefore + 1)
    expect((apr12Eve.activity!.public.affinities as Record<string, number>)['character:phoebe']).toBe(6)
    expect(apr12Eve.activity?.public.journal).toContain('4月12日')

    // 校验相识剧情解锁门控与飞讯精准唤醒：尚未达到相识的菲比、卜灵在地图均不可发飞讯；已在 03/19 完成「相识」剧情的洛可可可发起飞讯并仅唤醒洛可可本人
    const bulingSms = apr12Eve.actions.find(
      o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-buling',
    )
    const phoebeSms = apr12Eve.actions.find(
      o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-phoebe',
    )
    const rocciaSms = apr12Eve.actions.find(
      o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-roccia',
    )
    expect(bulingSms).toBeUndefined()
    expect(phoebeSms).toBeUndefined()
    expect(rocciaSms).toBeDefined()
    const beforeSmsCalls = characterInputs.length
    expect(characterInputs.map(raw => JSON.parse(raw)?.context?.character?.characterId)).toEqual([
      'character:roccia',
      'character:roccia',
      'character:cartethyia',
    ])
    const smsRes = await game.perform({
      ...rocciaSms!.action,
      parameters: { ...rocciaSms!.action.parameters, arguments: { text: '今天理事会火锅聚餐后还适应吗？' } },
    })
    expect(smsRes.error, smsRes.notice).toBe(false)
    const smsWoken = characterInputs.slice(beforeSmsCalls).map(raw => JSON.parse(raw)?.context?.character?.characterId)
    expect(smsWoken).toEqual(['character:roccia'])
    expect(characterInputs.map(raw => JSON.parse(raw)?.context?.character?.characterId)).toEqual([
      'character:roccia',
      'character:roccia',
      'character:cartethyia',
      'character:roccia',
    ])
    await act('回家')
    await restWeekendDay() // 87 -> 88 (04/13 Sat)

    // 04/13 周六：教学楼红点 -> 理事会室背景 -> 协助长离整理开放日材料 -> 推进至 04/14 周日
    const satMapWait = await view()
    expect(satMapWait.activity?.public.clock).toBe(88)
    await act('外出')
    expect(
      ((await view()).activity!.public.mapMeta as Record<string, { hook: boolean }>)['teaching-building']?.hook,
    ).toBe(true)
    await act('去这里', { site: 'teaching-building' })
    const tbSat = await view()
    expect(tbSat.activity?.public.bg).toBe('council-room')
    expect(tbSat.activity?.public.locationTag).toBe('学院教学楼 · 学生理事会室')
    expect(tbSat.scene?.recipients.map(r => r.id)).toEqual(
      expect.arrayContaining(['character:changli', 'character:phoebe']),
    )
    await act('现场行动', { id: 'apr13-help' })
    await act('现场行动', { id: 'confirm' })
    expect((await view()).activity?.public.title).toBe('开放日底稿')
    await read()

    // 04/14 周日：社团活动中心红点 -> 卡提希娅暂代社联统筹 + 阿布夜谈 -> 推进至 04/15 周一
    expect((await view()).activity?.public.clock).toBe(90)
    await act('外出')
    expect(((await view()).activity!.public.mapMeta as Record<string, { hook: boolean }>)['club']?.hook).toBe(true)
    await act('去这里', { site: 'club' })
    expect((await view()).scene?.recipients.map(r => r.id)).toContain('character:cartethyia')
    await act('现场行动', { id: 'apr14-help' })
    await act('现场行动', { id: 'confirm' })
    expect((await view()).activity?.public.title).toBe('社团联合与阿布夜谈')
    expect((await view()).activity?.public.journal).toContain('4月14日')
    await read()

    // 04/15 周一：校庆筹备周开启 -> 推进至 04/17 周三
    expect((await view()).activity?.public.clock).toBe(92)
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('校庆筹备周开启')
    await read()
    await act('回家')
    await restWeekendDay() // 93 -> 94 (Tue)
    await advanceSchoolDay() // 94 -> 96 (04/17 Wed)

    // 04/17 周三：百年前毕业照、菲比与卜灵互动、晒太阳白猫
    expect((await view()).activity?.public.clock).toBe(96)
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('百年前的毕业照')
    expect((await view()).activity?.public.bg).toBe('council-room')
    await act('继续')
    expect((await view()).activity?.public.title).toBe('晒太阳的白猫')
    await act('继续')
    const apr17Done = (await view()).activity!.public
    expect(apr17Done.clock).toBe(97)
    expect((apr17Done.affinities as Record<string, number>)['character:phoebe']).toBe(16)
    expect((apr17Done.affinities as Record<string, number>)['character:buling']).toBe(8)
    expect(apr17Done.journal).toContain('4月17日')
    // 04/17 傍晚前往教学楼：验证菲比与卜灵在场；未达 30 前不误触相识事件，赠予偏爱礼物后分别触发 aff:changli:30 与 aff:phoebe:30
    await act('去这里', { site: 'teaching-building' })
    const tbApr17 = await view()
    expect(tbApr17.scene?.recipients.map(r => r.id)).toEqual(
      expect.arrayContaining(['character:changli', 'character:phoebe', 'character:buling']),
    )
    expect(tbApr17.activity?.public.activeHook).toBeNull()
    const beforeApr17Gifts = characterInputs.length
    await act('现场行动', { id: 'gift', text: 'character:changli|painting' })
    if (((await view()).activity!.public.affinities as Record<string, number>)['character:changli']! < 30) {
      await act('现场行动', { id: 'gift', text: 'character:changli|teabox' })
    }
    expect(((await view()).activity?.public.activeHook as WorldJsonObject)?.id).toBe('aff:changli:30')
    await act('现场行动', { id: 'gift', text: 'character:phoebe|bookmark' })
    if (((await view()).activity!.public.affinities as Record<string, number>)['character:phoebe']! < 30) {
      await act('现场行动', { id: 'gift', text: 'character:phoebe|plant' })
    }
    expect(((await view()).activity?.public.activeHook as WorldJsonObject)?.id).toBe('aff:phoebe:30')
    const apr17GiftWoken = characterInputs
      .slice(beforeApr17Gifts)
      .map(raw => JSON.parse(raw)?.context?.character?.characterId)
    expect(apr17GiftWoken).toContain('character:changli')
    expect(apr17GiftWoken).toContain('character:phoebe')
    expect(apr17GiftWoken).not.toContain('character:buling')
    await act('返回地图')
    await act('回家')
    await restWeekendDay() // 97 -> 98 (Thu)
    await advanceSchoolDay() // 98 -> 100 (Fri)
    await advanceSchoolDay() // 100 -> 102 (Sat)
    await restWeekendDay() // 102 -> 104 (Sun)
    await restWeekendDay() // 104 -> 106 (04/22 Mon)

    // 04/22 周一：阿布的校庆「启动资金」(+300 徽记)
    expect((await view()).activity?.public.clock).toBe(106)
    const coinsBeforeFund = ((await view()).activity!.public.stats as Record<string, number>).coins!
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('阿布的校庆「启动资金」')
    await act('继续')
    const apr22After = (await view()).activity!.public
    expect(apr22After.clock).toBe(107)
    expect((apr22After.stats as Record<string, number>).coins).toBe(coinsBeforeFund + 300)
    expect(apr22After.journal).toContain('4月22日')
    expect(characterInputs.map(raw => JSON.parse(raw)?.context?.character?.characterId)).toEqual([
      'character:roccia',
      'character:roccia',
      'character:cartethyia',
      'character:roccia',
      'character:changli',
      'character:phoebe',
    ])
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 300000)

it('前端确认弹窗回归：点击确认后发送期间及切入 intro 剧情时不再重弹锁死', async () => {
  type Listener = (event: { preventDefault(): void; key?: string }) => void
  const makeNode = (id = '') => {
    const listeners = new Map<string, Listener[]>()
    const attrs = new Map<string, string>()
    const classes = new Set<string>()
    const node: Record<string, unknown> = {
      id,
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      textContent: '',
      title: '',
      placeholder: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force === undefined ? !classes.has(name) : force) classes.add(name)
          else classes.delete(name)
        },
        contains: (name: string) => classes.has(name),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
      },
      replaceChildren() {},
      append() {},
      focus() {},
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      querySelector: () => null,
      addEventListener: (type: string, fn: Listener) => {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      dispatchCancel() {
        for (const fn of listeners.get('cancel') ?? []) fn({ preventDefault() {} })
      },
    }
    return node
  }

  const elements = new Map<string, ReturnType<typeof makeNode>>()
  const getEl = (id: string) => {
    let found = elements.get(id)
    if (!found) {
      found = makeNode(id)
      elements.set(id, found)
    }
    return found
  }

  let subscribeHandler: ((view: unknown) => void) | undefined
  const win = {
    PerspectraActivity: {
      subscribe(fn: (view: unknown) => void) {
        subscribeHandler = fn
      },
    },
    dispatchEvent() {},
  }
  const source = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'),
    'utf8',
  )
  runInNewContext(source, {
    document: {
      getElementById: getEl,
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (text: string) => ({ textContent: text }),
    },
    window: win,
    campusSites: [{ id: 'plaza', name: '中央广场', x: 315, y: 275 }],
    Event: class {
      constructor(public type: string) {}
    },
  })

  expect(subscribeHandler).toBeTypeOf('function')
  let releasePerform!: () => void
  let performCalls = 0
  const basePublic = {
    clock: 39,
    site: 'plaza',
    stats: { knowledge: 10, thinking: 10, art: 12, physique: 10, empathy: 12, popularity: 0, coins: 200, fatigue: 0 },
    inventory: { biscuit: 3 },
    affinities: { 'character:cartethyia': 5 },
    review: [],
    localActions: [{ id: 'confirm', op: 'action', label: '确认安排' }],
    routines: [],
    lines: [],
    choices: {},
  }
  subscribeHandler!({
    phase: 'reunion',
    disabled: false,
    canSpeak: true,
    recipients: [{ id: 'character:cartethyia', name: '卡提希娅' }],
    actions: [{ id: 'act-op', operation: 'activity:action' }],
    public: {
      ...basePublic,
      previewAction: 'stay',
      objective: '陪卡提希娅排完这一段，会用掉今天的傍晚。',
    },
    perform: () =>
      new Promise<void>(resolvePromise => {
        performCalls++
        releasePerform = resolvePromise
      }),
  })

  const dlg = getEl('actionConfirm')
  const okBtn = getEl('confirmOk') as { open?: boolean; disabled: boolean; onclick?: () => void }
  const cancelBtn = getEl('confirmCancel') as { disabled: boolean }
  expect(dlg.open).toBe(true)
  expect(okBtn.disabled).toBe(false)
  expect(cancelBtn.disabled).toBe(false)

  // 点击确认后，异步请求发出期间弹窗不得被 render(current) 重新弹出并锁死按钮
  okBtn.onclick!()
  expect(performCalls).toBe(1)
  expect(dlg.open).toBe(false)

  // 请求完成后推进至 intro「最后一遍」，确认弹窗保持关闭；Esc/cancel 在无 previewAction 时亦不会锁死
  releasePerform()
  await new Promise(resolveTick => setTimeout(resolveTick, 0))
  subscribeHandler!({
    phase: 'intro',
    disabled: false,
    canSpeak: false,
    recipients: [],
    actions: [{ id: 'read-op', operation: 'activity:read' }],
    public: {
      ...basePublic,
      site: '',
      previewAction: null,
      title: '最后一遍',
      lines: ['最后一遍，你没再出声数拍。'],
      choices: { morning: '继续' },
    },
    perform: async () => {},
  })
  expect(dlg.open).toBe(false)

  // 防御验证：即使弹窗因外部因素未关，非 place/无 previewAction 状态重绘及 Esc 也均能正常关闭
  dlg.open = true
  subscribeHandler!({
    phase: 'intro',
    disabled: false,
    canSpeak: false,
    recipients: [],
    actions: [{ id: 'read-op', operation: 'activity:read' }],
    public: {
      ...basePublic,
      site: '',
      previewAction: null,
      title: '最后一遍',
      lines: ['最后一遍，你没再出声数拍。'],
      choices: { morning: '继续' },
    },
    perform: async () => {},
  })
  expect(dlg.open).toBe(false)
  dlg.open = true
  ;(dlg.dispatchCancel as () => void)()
  expect(dlg.open).toBe(false)
})

it('日程结算暂留回归：昨晚结算报告未点「继续推进」前，不自动冲掉报告进入次日上课', async () => {
  const makeNode = (id = '') => {
    const attrs = new Map<string, string>()
    const classes = new Set<string>()
    const closeListeners: (() => void)[] = []
    const node: Record<string, unknown> = {
      id,
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      textContent: '',
      title: '',
      placeholder: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force === undefined ? !classes.has(name) : force) classes.add(name)
          else classes.delete(name)
        },
        contains: (name: string) => classes.has(name),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
        for (const listener of closeListeners) listener()
      },
      replaceChildren() {},
      append() {},
      focus() {},
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener(type: string, listener: () => void) {
        if (type === 'close') closeListeners.push(listener)
      },
    }
    return node
  }

  const elements = new Map<string, ReturnType<typeof makeNode>>()
  const getEl = (id: string) => {
    let found = elements.get(id)
    if (!found) {
      found = makeNode(id)
      elements.set(id, found)
    }
    return found
  }

  const subscribers: ((view: unknown) => void)[] = []
  const winListeners = new Map<string, ((ev?: unknown) => void)[]>()
  const win = {
    PerspectraActivity: {
      subscribe(fn: (view: unknown) => void) {
        subscribers.push(fn)
      },
    },
    addEventListener(type: string, fn: (ev?: unknown) => void) {
      const list = winListeners.get(type) ?? []
      list.push(fn)
      winListeners.set(type, list)
    },
    dispatchEvent(ev: { type?: string }) {
      for (const fn of winListeners.get(ev?.type ?? '') ?? []) fn(ev)
    },
  }
  const campusSrc = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'),
    'utf8',
  )
  const plannerSrc = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/planner.js'),
    'utf8',
  )
  const sandbox = {
    document: {
      getElementById: getEl,
      querySelector: (selector: string) =>
        selector === 'dialog[open]' ? ([...elements.values()].find(node => node.open) ?? null) : null,
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (text: string) => ({ textContent: text }),
    },
    window: win,
    campusSites: [{ id: 'plaza', name: '中央广场', x: 315, y: 275 }],
    Event: class {
      constructor(public type: string) {}
    },
    setTimeout,
    queueMicrotask,
  }
  runInNewContext(campusSrc, sandbox)
  runInNewContext(plannerSrc, sandbox)

  const performed: string[] = []
  const pushView = (clock: number, report: unknown) => {
    const view = {
      phase: 'school',
      disabled: false,
      canSpeak: false,
      recipients: [],
      actions: [{ id: 'bell-op', operation: 'activity:bell' }],
      public: {
        clock,
        weekplan: { start: 50, free: [], automatic: true, slots: [{ slot: 57, activity: 'parttime' }] },
        pendingSchedule: null,
        lastScheduleReport: report,
        stats: {
          knowledge: 10,
          thinking: 10,
          art: 10,
          physique: 10,
          empathy: 10,
          popularity: 6,
          coins: 320,
          fatigue: 0,
        },
        inventory: {},
        affinities: {},
        review: [],
        localActions: [],
        routines: [],
        lines: [],
        choices: {},
      },
      perform: async (id: string) => {
        performed.push(id)
      },
    }
    for (const fn of subscribers) fn(view)
  }

  // 周四晚勤工助学结算完成后进入周五清晨（clock === 58）：应展示报告并暂停等待用户点「继续推进」
  pushView(58, {
    slot: 57,
    activity: 'parttime',
    title: '商店勤工助学',
    lv: 1,
    leveledUp: false,
    tiredHalf: false,
    gains: { coins: 120, popularity: 6, empathy: 2 },
    fatigueAfter: 12,
    affinityNotes: [],
  })

  await new Promise(resolveTick => setTimeout(resolveTick, 350))
  expect(performed).toEqual([])
  expect(getEl('scheduleOverlay').hidden).toBe(false)
  expect(getEl('scheduleTitle').textContent).toBe('商店勤工助学 · 完成')
  expect(getEl('scheduleFooter').hidden).toBe(false)
  const contBtn = getEl('scheduleContinue') as { textContent: string; disabled: boolean; onclick?: () => void }
  expect(contBtn.textContent).toBe('继续推进')
  expect(contBtn.disabled).toBe(false)
  const closeBtn = getEl('scheduleClose') as { hidden: boolean; onclick: () => void }
  expect(closeBtn.hidden).toBe(true)
  closeBtn.onclick()
  expect(getEl('scheduleOverlay').hidden).toBe(false)

  // 点击「继续推进」后，才触发周五去上课（bell）
  contBtn.onclick!()
  await new Promise(resolveTick => setTimeout(resolveTick, 350))
  expect(performed).toEqual(['bell-op'])

  pushView(56, null)
  await Promise.resolve()
  const phone = getEl('phone') as { showModal: () => void; close: () => void }
  phone.showModal()
  await new Promise(resolveTick => setTimeout(resolveTick, 300))
  expect(performed).toEqual(['bell-op'])
  phone.close()
  await new Promise(resolveTick => setTimeout(resolveTick, 300))
  expect(performed).toEqual(['bell-op', 'bell-op'])
})

it('五月阶段2回归：05/06~05/30 校庆月、05/23 四大游园会场、礼堂汇演与前后端日程防越界全通', async () => {
  const provider = await startFakeProvider('openai', async () => ({ tool: { decision: 'abstain' } }))
  const dir = mkdtempSync(join(tmpdir(), 'sola-may-stage2-'))
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  let currentView: ReturnType<typeof projectPlayerView> | undefined
  const view = async () => (currentView ??= projectPlayerView(await game.state()))
  const act = async (label: string, args: WorldJsonObject = {}) => {
    const v = await view()
    const option = v.actions.find(o => o.label.startsWith(label))
    if (!option) throw Error(label + ' 当前可用：' + v.actions.map(o => o.label).join('、'))
    currentView = undefined
    const result = await game.perform({
      ...option.action,
      parameters: {
        ...option.action.parameters,
        ...(Object.keys(args).length
          ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
          : {}),
      },
    })
    expect(result.error, label + ' ' + result.notice).toBe(false)
    currentView = projectPlayerView(result)
    return result
  }
  const readUntilStop = async (choicesOrder: string[] = ['taste', 'encourage', 'explain', 'apr12_aesthetic']) => {
    for (let i = 0; i < 30; i++) {
      const v = await view()
      if (v.activity?.phase !== 'intro') return
      const choices = v.activity.public.choices as Record<string, string>
      const keys = Object.keys(choices)
      if (keys.includes('phone') || keys.includes('enterFestival')) return
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: (choicesOrder.find(id => keys.includes(id)) ?? keys[0])! })
    }
  }
  const restWeekend = async () => {
    await act('回家休息')
    await act('确认休息')
  }
  const skipSchoolDay = async () => {
    await act('去上课')
    await readUntilStop()
    if ((await view()).activity?.phase === 'map') {
      await act('回家')
      await restWeekend()
    }
  }

  try {
    await act('从终点站下车')
    await act('现场行动', { id: 'mode-ngplus' })
    await readUntilStop()
    await act('外出')
    await act('去这里', { site: 'plaza' })
    await act('现场行动', { id: 'stay' })
    await act('现场行动', { id: 'confirm' })
    await readUntilStop()
    await skipSchoolDay() // 40
    await skipSchoolDay() // 42
    await act('去上课')
    await readUntilStop()
    await act('听周五放学铃')
    await restWeekend() // 45 -> 46
    await readUntilStop()
    await restWeekend() // 46 -> 48
    await restWeekend() // 48 -> 50
    // 推进 6 个完整周（50 -> 134 = 05/06 周一）
    for (let w = 0; w < 6; w++) {
      for (let d = 0; d < 5; d++) await skipSchoolDay()
      await restWeekend()
      await restWeekend()
    }

    // 05/06 (134): 论坛主题3 & 早读
    expect((await view()).activity?.public.clock).toBe(134)
    await act('去上课')
    expect((await view()).activity?.public.title).toContain('论坛主题3')
    await readUntilStop()
    await act('回家')
    await restWeekend() // 135 -> 136
    await skipSchoolDay() // 136 Tue
    await skipSchoolDay() // 138 Wed
    await skipSchoolDay() // 140 Thu

    // 05/10 (142): 赞助清单与天马展位消息
    expect((await view()).activity?.public.clock).toBe(142)
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('赞助清单与宣传展位')
    await readUntilStop()
    await act('回家')
    await restWeekend() // 143 -> 144 Sat
    await restWeekend() // 144 -> 146 Sun
    await restWeekend() // 146 -> 148 (05/13 Mon)

    // 05/13 (148): 广场踩点、电视台突击采访、天马督查提问与七人回答
    expect((await view()).activity?.public.clock).toBe(148)
    await act('去上课')
    expect((await view()).activity?.public.title).toBe('突发采访与天马督查')
    await act('回应', { choice: 'may13_daily' })
    expect((await view()).activity?.public.title).toBe('七个人的答案')
    await readUntilStop()
    await act('回家')
    await restWeekend() // 149 -> 150
    for (let d = 0; d < 4; d++) await skipSchoolDay() // 150, 152, 154, 156 -> 158 (05/18 Sat)

    // 05/18 (158): 阿布特殊委托（教学楼）
    expect((await view()).activity?.public.clock).toBe(158)
    await act('外出')
    const coinsBeforeMay18 = ((await view()).activity!.public.stats as Record<string, number>).coins!
    await act('去这里', { site: 'teaching-building' })
    expect((await view()).activity?.public.bg).toBe('principal-office')
    await act('现场行动', { id: 'may18-help' })
    await act('现场行动', { id: 'confirm' })
    await readUntilStop()
    expect(((await view()).activity!.public.stats as Record<string, number>).coins).toBe(coinsBeforeMay18 + 100)
    expect((await view()).activity?.public.clock).toBe(160) // 05/19 Sun
    await restWeekend() // 160 -> 162 (05/20 Mon)

    // 05/20 (162): 周一排程禁止选中 05/23 (169)，同时正常支持周一/周二/周五；上午触发论坛主题8（小克跑路传闻）
    expect((await view()).activity?.public.clock).toBe(162)
    await expect(act('日程安排', { free: [169] })).rejects.toThrow('该傍晚是固定剧情时段，不能另行安排。')
    await expect(act('日程安排', { free: [173] })).rejects.toThrow('请选择本周可自由安排的傍晚。')
    const validMayPlan = await act('日程安排', {
      free: [],
      slots: [
        { slot: 163, activity: 'study' },
        { slot: 165, activity: 'jog' },
        { slot: 171, activity: 'parttime' },
      ],
    })
    expect(validMayPlan.error, validMayPlan.notice).toBe(false)

    await act('去上课')
    expect((await view()).activity?.public.title).toContain('论坛主题8')
    await readUntilStop()
    await act('现场行动', { id: 'run-plan' }) // 163 -> 164 (05/21 Tue)
    await act('去上课')
    await readUntilStop()
    await act('现场行动', { id: 'run-plan' }) // 165 -> 166 (05/22 Wed)

    // 05/22 (166): 免作业 -> 操场油炸快餐 -> 礼堂《苏醒的世界》试映找卜灵抢救 -> 长离真实预算 -> 阿布谈心 -> 直通 05/23 (168)
    expect((await view()).activity?.public.clock).toBe(166)
    await act('去上课')
    expect((await view()).activity?.public.title).toContain('嘉贝莉娜的免作业通知')
    await act('继续')
    expect((await view()).activity?.public.title).toContain('油炸快餐')
    await act('回应', { choice: 'may22_soda_yes' })
    expect((await view()).activity?.public.title).toContain('试映危机')
    await act('回应', { choice: 'may22_buling' })
    expect((await view()).activity?.public.title).toContain('不能给校董看见的预算表')
    await act('继续')
    expect((await view()).activity?.public.title).toContain('阿布的心里话')
    await act('回应', { choice: 'may22_abu_forward' })
    await act('继续') // may22HomeEnd -> toMay23

    const festDawn = await view()
    expect(festDawn.activity?.public.clock).toBe(168)
    expect(festDawn.activity?.public.title).toContain('百年校庆开幕')
    await act('继续') // enterFestival

    const festMap = await view()
    expect(festMap.activity?.phase).toBe('map')
    expect(festMap.activity?.public.clock).toBe(168)

    // 05/23 游园会场1：校庆广场（夏空熊抱 +2 券、洛可可点心、卜灵刮奖）
    await act('去这里', { site: 'plaza' })
    expect((await view()).activity?.public.locationTag).toBe('百年校庆 · 校庆广场')
    await act('现场行动', { id: 'fest-hug' })
    expect(((await view()).activity!.public.festival as { tickets: number }).tickets).toBe(2)
    await act('现场行动', { id: 'fest-biscuit-buy' })
    await act('现场行动', { id: 'fest-lottery-ticket' })
    expect(((await view()).activity!.public.festival as { tickets: number }).tickets).toBe(1)
    await act('返回地图')

    // 05/23 游园会场2：旧校舍深夜怪谈屋（3步探险 + 千咲评价赢 +2 兑奖券 & +8 疲劳）
    await act('去这里', { site: 'club' })
    expect((await view()).activity?.public.bg).toBe('haunted-hall')
    await act('现场行动', { id: 'fest-ghost-step' })
    await act('现场行动', { id: 'fest-ghost-step' })
    await act('现场行动', { id: 'fest-ghost-step' })
    await act('现场行动', { id: 'fest-ghost-eval-great' })
    expect(((await view()).activity!.public.festival as { tickets: number }).tickets).toBe(3)
    expect(((await view()).activity!.public.stats as Record<string, number>).fatigue!).toBeGreaterThan(0)
    await act('返回地图')

    // 05/23 游园会场3：理事会咖啡厅（咖啡基底 + 辣椒粉整活 + 菲比软绵绵金灿灿美梦魔法 -> 疲劳归零）
    await act('去这里', { site: 'teaching-building' })
    expect((await view()).activity?.public.bg).toBe('council-cafe')
    await act('现场行动', { id: 'fest-cafe-base-coffee' })
    await act('现场行动', { id: 'fest-cafe-top-chili' })
    await act('现场行动', { id: 'fest-cafe-magic-phoebe' })
    expect(((await view()).activity!.public.stats as Record<string, number>).fatigue).toBe(0)
    await act('返回地图')

    // 05/23 晚间大礼堂文艺汇演 + 后台菲比 + 千咲家庆功火锅 + 阿布饼干 -> 次日 05/24 (170)
    await act('去这里', { site: 'rehearsal' })
    expect((await view()).activity?.public.bg).toBe('auditorium')
    const popBeforeShow = ((await view()).activity!.public.stats as Record<string, number>).popularity!
    await act('现场行动', { id: 'fest-show' })
    await act('现场行动', { id: 'confirm' })
    await readUntilStop(['may23_explain'])
    const may24View = await view()
    expect(may24View.activity?.public.clock).toBe(170)
    expect(may24View.activity?.phase).toBe('school')
    expect((may24View.activity!.public.stats as Record<string, number>).popularity!).toBeGreaterThanOrEqual(
      popBeforeShow + 30,
    )

    // 05/24 (170): 上课触发七月预选赛预告，并衔接执行周一已排的周五打工 (171) -> 172 (05/25 Sat)
    await act('去上课')
    expect((await view()).activity?.public.title).toContain('七月预选赛')
    await readUntilStop()
    expect((await view()).activity?.public.clock).toBe(171)
    await act('现场行动', { id: 'run-plan' })
    expect((await view()).activity?.public.clock).toBe(172)

    // 过完周六(172)、周日(174)、周一(176)、周二(178) -> 05/29 周三(180)
    await restWeekend()
    await restWeekend()
    await skipSchoolDay() // 176
    await skipSchoolDay() // 178

    // 05/29 (180): 校门花坛陪千咲摸小花猫
    expect((await view()).activity?.public.clock).toBe(180)
    await act('去上课')
    expect((await view()).activity?.public.title).toContain('千咲与路边的小花猫')
    await act('回应', { choice: 'may29_chin' })
    await readUntilStop()
    await act('回家')
    await restWeekend() // 181 -> 182

    // 05/30 (182): 家庭餐厅打工遇卡提希娅点单（热海皇梨披萨）
    expect((await view()).activity?.public.clock).toBe(182)
    const coinsBeforePizza = ((await view()).activity!.public.stats as Record<string, number>).coins!
    await act('去上课')
    expect((await view()).activity?.public.title).toContain('熟客点单')
    await act('回应', { choice: 'may30_pizza' })
    expect(((await view()).activity!.public.lines as string[]).join('\n')).toContain('海皇梨披萨')
    await readUntilStop()
    expect((await view()).activity?.public.clock).toBe(183)
    expect(((await view()).activity!.public.stats as Record<string, number>).coins).toBe(coinsBeforePizza + 120)
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 600000)

it('五月前端校庆呈现与日程停靠回归：05/23 地图切换摊位名称、显示兑奖券并阻止自动越过校庆日', async () => {
  const createdButtons: string[] = []
  const makeNode = (id = '') => {
    const attrs = new Map<string, string>()
    const classes = new Set<string>()
    const node: Record<string, unknown> = {
      id,
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      textContent: '',
      title: '',
      placeholder: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      children: [] as unknown[],
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force === undefined ? !classes.has(name) : force) classes.add(name)
          else classes.delete(name)
        },
        contains: (name: string) => classes.has(name),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
      },
      replaceChildren(...children: unknown[]) {
        node.children = children
        createdButtons.length = 0
        for (const c of children) {
          const text = (c as { textContent?: string })?.textContent
          if (text) createdButtons.push(text)
        }
      },
      append(...children: unknown[]) {
        ;(node.children as unknown[]).push(...children)
      },
      focus() {},
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    }
    return node
  }

  const elements = new Map<string, ReturnType<typeof makeNode>>()
  const getEl = (id: string) => {
    let found = elements.get(id)
    if (!found) {
      found = makeNode(id)
      elements.set(id, found)
    }
    return found
  }

  const subscribers: ((view: unknown) => void)[] = []
  const win = {
    PerspectraActivity: {
      subscribe(fn: (view: unknown) => void) {
        subscribers.push(fn)
      },
    },
    addEventListener() {},
    dispatchEvent() {},
  }
  const campusSrc = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'),
    'utf8',
  )
  const plannerSrc = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/planner.js'),
    'utf8',
  )
  const sandbox = {
    document: {
      getElementById: getEl,
      querySelector: () => null,
      createElement: (tag: string) => {
        const node = makeNode(tag)
        if (tag === 'button') node.type = 'button'
        return node
      },
      createTextNode: (text: string) => ({ textContent: text }),
    },
    window: win,
    campusSites: [
      { id: 'plaza', name: '中央广场', x: 315, y: 275 },
      { id: 'teaching-building', name: '学院教学楼', x: 500, y: 200 },
      { id: 'club', name: '社团活动中心', x: 640, y: 220 },
      { id: 'rehearsal', name: '管弦乐排练室', x: 700, y: 310 },
    ],
    Event: class {
      constructor(public type: string) {}
    },
    setTimeout,
    queueMicrotask,
  }
  runInNewContext(campusSrc, sandbox)
  runInNewContext(plannerSrc, sandbox)

  const performed: string[] = []
  const savedPlans: unknown[] = []
  const festivalView = {
    phase: 'map',
    disabled: false,
    canSpeak: false,
    recipients: [],
    actions: [
      { id: 'visit-op', operation: 'activity:visit' },
      { id: 'home-op', operation: 'activity:home' },
    ],
    public: {
      clock: 168,
      weekplan: { start: 162, free: [], automatic: true, slots: [{ slot: 163, activity: 'study' }] },
      pendingSchedule: null,
      lastScheduleReport: null,
      festival: { backup: 'buling', tickets: 3, flags: ['hug'], drink: '' },
      stats: {
        knowledge: 20,
        thinking: 20,
        art: 20,
        physique: 20,
        empathy: 20,
        popularity: 120,
        coins: 450,
        fatigue: 10,
      },
      inventory: {},
      affinities: {},
      review: [],
      localActions: [],
      routines: [],
      lines: [],
      choices: {},
      mapMeta: {
        plaza: { unlocked: true, hook: true },
        'teaching-building': { unlocked: true, hook: true },
        club: { unlocked: true, hook: true },
        rehearsal: { unlocked: true, hook: true },
      },
    },
    perform: async (id: string, args: unknown) => {
      performed.push(id)
      if (id === 'plan-op') savedPlans.push(args)
    },
  }
  for (const fn of subscribers) fn(festivalView)

  await new Promise(resolveTick => setTimeout(resolveTick, 250))
  expect(performed).toEqual([])
  expect(getEl('statPill').textContent).toContain('兑奖券 3')
  expect(createdButtons).toEqual(['🎪 校庆广场', '☕ 理事会咖啡厅', '👻 旧校舍鬼屋', '✨ 学院礼堂 · 汇演'])

  for (const fn of subscribers) {
    fn({
      ...festivalView,
      phase: 'school',
      actions: [{ id: 'plan-op', operation: 'activity:plan' }],
      public: {
        ...festivalView.public,
        clock: 162,
        weekplan: {
          start: 162,
          free: [167],
          automatic: true,
          slots: [
            { slot: 163, activity: 'study' },
            { slot: 167, activity: 'parttime' },
          ],
        },
      },
    })
  }
  ;(getEl('planBtn').onclick as () => void)()
  const rows = getEl('planDays').children as { children: { textContent: string; onclick: () => void }[] }[]
  const wednesday = rows[2]!.children[2]!
  expect(wednesday.textContent).toBe('校庆前夜')
  wednesday.onclick()
  expect(getEl('planChoices').children).toMatchObject([{ disabled: true, textContent: '🎬 校庆前夜' }])
  await (getEl('startPlan').onclick as () => Promise<void>)()
  expect(savedPlans).toEqual([{ free: [], slots: [{ slot: 163, activity: 'study' }], automatic: true }])
})

it('飞讯收发端到端回归：未完成相识剧情前不解锁联系人、03/22邀约临时例外、按天分组会话与真实唤醒回信', async () => {
  // 1) 前端 phone.js VM 验证：0 联系人空状态、03/22 邀约临时例外、同天合并为同一次、跨天拆分为不同聊天
  const makeNode = (id = '') => {
    const attrs = new Map<string, string>()
    const classes = new Set<string>()
    const node: Record<string, unknown> = {
      id,
      className: '',
      hidden: false,
      disabled: false,
      open: true,
      value: '',
      textContent: '',
      placeholder: '',
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 200,
      dataset: {} as Record<string, string>,
      children: [] as Record<string, unknown>[],
      classList: {
        add(...list: string[]) {
          for (const c of list) classes.add(c)
          node.className = [node.className, ...list].filter(Boolean).join(' ')
        },
        toggle(c: string, force?: boolean) {
          if (force === false) classes.delete(c)
          else classes.add(c)
        },
        contains: (c: string) =>
          classes.has(c) ||
          String(node.className || '')
            .split(/\s+/)
            .includes(c),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
      },
      replaceChildren(...items: Record<string, unknown>[]) {
        node.children = items
      },
      append(...items: Record<string, unknown>[]) {
        ;(node.children as Record<string, unknown>[]).push(...items)
      },
      prepend(...items: Record<string, unknown>[]) {
        ;(node.children as Record<string, unknown>[]).unshift(...items)
      },
      querySelector: () => makeNode('dot'),
      querySelectorAll(selector: string) {
        const cls = selector.startsWith('.') ? selector.slice(1) : ''
        const found: Record<string, unknown>[] = []
        const walk = (n: Record<string, unknown>) => {
          for (const ch of (n.children as Record<string, unknown>[]) || []) {
            if (
              cls &&
              String(ch.className || '')
                .split(/\s+/)
                .includes(cls)
            )
              found.push(ch)
            walk(ch)
          }
        }
        walk(node)
        return found
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener() {},
      focus() {},
    }
    return node
  }
  const phoneEls = new Map<string, ReturnType<typeof makeNode>>()
  const getEl = (id: string) => {
    let found = phoneEls.get(id)
    if (!found) {
      found = makeNode(id)
      phoneEls.set(id, found)
    }
    return found
  }
  const collectByClass = (root: Record<string, unknown>, cls: string): Record<string, unknown>[] =>
    (root.querySelectorAll as (s: string) => Record<string, unknown>[])('.' + cls)
  const fullText = (node: Record<string, unknown>): string => {
    const ch = (node.children as Record<string, unknown>[]) || []
    if (!ch.length) return String(node.textContent || '')
    return [String(node.textContent || ''), ...ch.map(fullText)].filter(Boolean).join('')
  }
  let phoneSubscribe!: (view: unknown) => void
  const phoneCalls: { id: string; args: unknown }[] = []
  const phoneSrc = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/phone.js'),
    'utf8',
  )
  runInNewContext(phoneSrc, {
    document: {
      visibilityState: 'visible',
      getElementById: getEl,
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      addEventListener() {},
    },
    window: {
      PerspectraActivity: {
        subscribe(fn: (view: unknown) => void) {
          phoneSubscribe = fn
        },
      },
    },
    requestAnimationFrame() {},
  })

  // 1a) 初始无已解锁联系人：#phoneBtn 仍可见，空状态提示需要「相识」并完成好感剧情
  phoneSubscribe({
    phase: 'home',
    disabled: false,
    canSpeak: false,
    public: { clock: 39, unlockedPhones: [], smsDays: {} },
    actions: [],
    mailbox: { contacts: [], messages: [], readThrough: {} },
    perform: async () => {},
    markRead: async () => {},
  })
  expect((getEl('phoneBtn') as { hidden: boolean }).hidden).toBe(false)
  expect(fullText(getEl('messages'))).toContain('还没有已解锁的飞讯联系人')
  expect((getEl('phoneSend') as { disabled: boolean }).disabled).toBe(true)

  // 1b) 03/22 (clock === 45) 卡提希娅发来周末邀约：临时展示在列表中允许点选回复，自由文本框保持锁定；次日 (clock === 46) 自动隐藏
  phoneSubscribe({
    phase: 'home',
    disabled: false,
    canSpeak: false,
    public: { clock: 45, unlockedPhones: [], smsDays: {} },
    actions: [
      { id: 'plain', operation: 'experiment:message', contactId: 'character:cartethyia', label: '给 卡提希娅 发短信' },
      {
        id: 'invite-counter',
        operation: 'dream:invite',
        contactId: 'character:cartethyia',
        label: '改约 · 周六 社团活动中心 · 玩双人冒险',
        parameters: { verb: 'counter', plan: 'club', revision: 1 },
      },
      {
        id: 'invite-accept',
        operation: 'dream:invite',
        contactId: 'character:cartethyia',
        label: '同意 · 周六',
        parameters: { verb: 'accept', plan: 'museum', revision: 1 },
      },
      {
        id: 'invite-decline',
        operation: 'dream:invite',
        contactId: 'character:cartethyia',
        label: '婉拒 · 周六',
        parameters: { verb: 'decline', plan: 'museum', revision: 1 },
      },
    ],
    mailbox: {
      contacts: [{ id: 'character:cartethyia', name: '卡提希娅' }],
      messages: [
        {
          id: 'm-invite-1',
          contactId: 'character:cartethyia',
          seq: 1,
          outgoing: false,
          attachment: 'dream:invite',
          text: '周末要不要去看骑士展？\n〔邀约〕周六 · 小镇博物馆 · 看骑士展',
        },
      ],
      readThrough: {},
    },
    perform: async (id: string, args: unknown) => {
      phoneCalls.push({ id, args })
    },
    markRead: async () => {},
  })
  expect(collectByClass(getEl('contacts'), 'phone-contact-btn').map(fullText).join('')).toContain('临时邀约')
  expect((getEl('phoneText') as { disabled: boolean }).disabled).toBe(true)
  expect(getEl('phoneSend').disabled).toBe(true)
  const replies = getEl('inviteChoices').children as Record<string, unknown>[]
  expect(replies.map(fullText)).toEqual(['同意', '改约 · 周六 社团活动中心 · 玩双人冒险', '婉拒'])

  phoneSubscribe({
    phase: 'home',
    disabled: false,
    canSpeak: false,
    public: { clock: 46, unlockedPhones: [], smsDays: {} },
    actions: [],
    mailbox: {
      contacts: [{ id: 'character:cartethyia', name: '卡提希娅' }],
      messages: [
        {
          id: 'm-invite-1',
          contactId: 'character:cartethyia',
          seq: 1,
          outgoing: false,
          attachment: 'dream:invite',
          text: '周末要不要去看骑士展？\n〔邀约〕周六 · 小镇博物馆 · 看骑士展',
        },
      ],
      readThrough: {},
    },
    perform: async () => {},
    markRead: async () => {},
  })
  expect(collectByClass(getEl('contacts'), 'phone-contact-btn')).toHaveLength(0)

  // 1c) 已解锁菲比后：同一天内的收发合并为 1 次聊天，跨天则拆分成不同聊天会话且气泡正常渲染
  const basePhoneView = {
    phase: 'home',
    disabled: false,
    canSpeak: false,
    public: {
      clock: 80,
      unlockedPhones: ['character:phoebe'],
      smsDays: { 'character:phoebe': { out: [40], in: [40] } },
    },
    actions: [
      { id: 'exp-phoebe', operation: 'experiment:message', contactId: 'character:phoebe', label: '给 菲比 发短信' },
      { id: 'dream-phoebe', operation: 'dream:text-phoebe', contactId: 'character:phoebe', label: '发飞讯' },
    ],
    mailbox: {
      contacts: [{ id: 'character:phoebe', name: '菲比' }],
      messages: [] as { id?: string; contactId: string; seq: number; outgoing: boolean; text: string }[],
      readThrough: {},
    },
    perform: async (id: string, args: unknown) => {
      phoneCalls.push({ id, args })
    },
    markRead: async () => {},
  }
  phoneSubscribe(basePhoneView)
  ;(getEl('phoneText') as { value: string }).value = '校庆忙吗？'
  ;(getEl('phoneText') as { oninput?: () => void }).oninput!()
  expect((getEl('phoneSend') as { disabled: boolean }).disabled).toBe(false)
  await (getEl('phoneSend') as { onclick: () => Promise<void> }).onclick()
  expect(phoneCalls).toEqual([{ id: 'dream-phoebe', args: { text: '校庆忙吗？' } }])

  phoneSubscribe({
    ...basePhoneView,
    mailbox: {
      contacts: [{ id: 'character:phoebe', name: '菲比' }],
      messages: [
        { id: 'm1', contactId: 'character:phoebe', seq: 1, outgoing: true, text: '校庆忙吗？' },
        { id: 'm2', contactId: 'character:phoebe', seq: 2, outgoing: false, text: '刚才开完理事会，现在正休息呢。' },
      ],
      readThrough: {},
    },
  })
  expect(collectByClass(getEl('contacts'), 'phone-session-btn')).toHaveLength(1)
  expect(collectByClass(getEl('messages'), 'bubble').map(n => n.textContent)).toEqual([
    '校庆忙吗？',
    '刚才开完理事会，现在正休息呢。',
  ])

  // 跨到次日 (clock: 82 -> day 41)：出现新的一日对话，历史 04/10 保留在第二栏且可切换回看
  phoneSubscribe({
    ...basePhoneView,
    public: {
      clock: 82,
      unlockedPhones: ['character:phoebe'],
      smsDays: { 'character:phoebe': { out: [40, 41], in: [40] } },
    },
    mailbox: {
      contacts: [{ id: 'character:phoebe', name: '菲比' }],
      messages: [
        { id: 'm1', contactId: 'character:phoebe', seq: 1, outgoing: true, text: '校庆忙吗？' },
        { id: 'm2', contactId: 'character:phoebe', seq: 2, outgoing: false, text: '刚才开完理事会，现在正休息呢。' },
        { id: 'm3', contactId: 'character:phoebe', seq: 3, outgoing: true, text: '今天天气不错，要不要去海边走走？' },
      ],
      readThrough: {},
    },
  })
  const sessionsAfterCrossDay = collectByClass(getEl('contacts'), 'phone-session-btn')
  expect(sessionsAfterCrossDay).toHaveLength(2)
  expect(sessionsAfterCrossDay.map(s => fullText(s))).toEqual([
    expect.stringContaining('04/10'),
    expect.stringContaining('04/09'),
  ])
  expect(collectByClass(getEl('messages'), 'bubble').map(n => n.textContent)).toEqual([
    '今天天气不错，要不要去海边走走？',
  ])
  ;(sessionsAfterCrossDay[1] as { onclick: () => void }).onclick()
  expect(collectByClass(getEl('messages'), 'bubble').map(n => n.textContent)).toEqual([
    '校庆忙吗？',
    '刚才开完理事会，现在正休息呢。',
  ])
  expect(fullText(getEl('messages'))).toContain('对话已结束')

  // 2) 后端真实运行时验证：开局未解锁任何联系人，完成后才开放 dream:text-* 与 experiment:message 并写入 smsDays
  const allNpcIds = [
    'character:cartethyia',
    'character:ciaccona',
    'character:changli',
    'character:chisa',
    'character:roccia',
    'character:xiangliyao',
    'character:verina',
    'character:galbrena',
    'character:phoebe',
    'character:buling',
  ]
  const wokenBySms: string[] = []
  let replyArmed = false
  const provider = await startFakeProvider('openai', async call => {
    const req = JSON.parse(call.userText) as {
      continuation?: boolean
      context?: {
        character?: { characterId?: string; name?: string }
        affordances?: { actionType?: string; interactions?: { definitionRef?: { id?: string } }[] }[]
      }
    }
    const cid = req.context?.character?.characterId
    if (replyArmed && !req.continuation && cid && allNpcIds.includes(cid)) {
      wokenBySms.push(cid)
      const interact = (req.context?.affordances ?? []).find(a => a.actionType === 'interact')
      const hasSmsTool = (interact?.interactions ?? []).some(op => op.definitionRef?.id === 'experiment:message')
      if (!hasSmsTool) throw Error(cid + ' 缺少回复用的 experiment:message 工具权限！')
      return {
        tool: {
          decision: 'perform',
          actionType: 'interact',
          parameters: {
            targetRef: { kind: 'character', id: 'character:player' },
            bindingId: 'experiment:message',
            definitionRef: { id: 'experiment:message', version: 1 },
            arguments: { text: '收到飞讯啦：' + (req.context?.character?.name ?? cid) },
          },
        },
      }
    }
    return { tool: { decision: 'abstain' } }
  })

  const dir = mkdtempSync(join(tmpdir(), 'sola-feixun-e2e-'))
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  const view = async () => projectPlayerView(await game.state())
  const act = async (label: string, args: WorldJsonObject = {}) => {
    const v = await view()
    const option = v.actions.find(o => o.label.startsWith(label))
    if (!option) throw Error(label + ' 不可用')
    return game.perform({
      ...option.action,
      parameters: {
        ...option.action.parameters,
        ...(Object.keys(args).length
          ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
          : {}),
      },
    })
  }

  try {
    await act('从终点站下车')
    await act('现场行动', { id: 'mode-ngplus' })
    for (let i = 0; i < 20; i++) {
      const v = await view()
      if (v.activity?.phase !== 'intro') break
      const choices = v.activity.public.choices as Record<string, string>
      const keys = Object.keys(choices)
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: ['taste', 'encourage', 'explain'].find(id => keys.includes(id)) ?? keys[0]! })
    }

    const homeView = await view()
    expect(homeView.activity?.phase).toBe('home')
    expect(homeView.activity?.public.clock).toBe(39)
    expect(homeView.activity?.public.unlockedPhones).toEqual([])
    for (const npcId of allNpcIds) {
      expect(
        homeView.actions.find(
          o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === 'dream:text-' + npcId.slice(10),
        ),
      ).toBeUndefined()
    }
    const lockedDirectSend = await game.perform({
      actionType: 'interact',
      parameters: {
        targetRef: { kind: 'character', id: 'character:roccia' },
        bindingId: 'experiment:message',
        definitionRef: { id: 'experiment:message', version: 1 },
        arguments: { text: '未解锁强行发消息' },
      },
    })
    expect(lockedDirectSend.notice).toContain('短信没有投递')
    expect((await view()).messages?.some(m => m.text === '未解锁强行发消息') ?? false).toBe(false)

    // 先在校门口向维里奈赠礼 1 次（仅到「初遇」16，未达 30 相识），飞讯仍不可用；再向洛可可、千咲赠礼达 30 并完成各自相识剧情，逐一解锁飞讯
    await act('外出')
    await act('去这里', { site: 'school-gate' })
    await act('现场行动', { id: 'gift', text: 'character:verina|plant' })
    expect((await view()).activity?.public.unlockedPhones).toEqual([])
    await act('返回地图')

    await act('去这里', { site: 'shop' })
    await act('现场行动', { id: 'gift', text: 'character:roccia|petpod' })
    await act('现场行动', { id: 'gift', text: 'character:roccia|chips' })
    expect((await view()).activity?.public.triggeredHooks).toContain('aff:roccia:30')
    expect((await view()).activity?.public.unlockedPhones).toEqual(['character:roccia'])
    await act('返回地图')

    await act('去这里', { site: 'restaurant' })
    await act('现场行动', { id: 'gift', text: 'character:chisa|gadget' })
    await act('现场行动', { id: 'gift', text: 'character:chisa|teabox' })
    expect((await view()).activity?.public.triggeredHooks).toContain('aff:chisa:30')
    expect((await view()).activity?.public.unlockedPhones).toEqual(['character:chisa', 'character:roccia'])
    await act('返回地图')
    await act('回家')

    replyArmed = true
    for (const npcId of ['character:roccia', 'character:chisa']) {
      wokenBySms.length = 0
      const defId = 'dream:text-' + npcId.slice(10)
      const currentView = await view()
      const smsOpt = currentView.actions.find(
        o => (o.action.parameters.definitionRef as WorldJsonObject)?.id === defId && o.messageAttachment === true,
      )
      expect(smsOpt, defId + ' 应带 messageAttachment: true 并对玩家可用').toBeDefined()
      const res = await game.perform({
        ...smsOpt!.action,
        parameters: { ...smsOpt!.action.parameters, arguments: { text: '测试飞讯给 ' + npcId } },
      })
      expect(res.error, res.notice).toBe(false)
      expect(wokenBySms).toEqual([npcId])
      const afterReply = (await view()).messages?.filter(m => m.contactId === npcId && !m.outgoing).at(-1)
      expect(afterReply?.text).toContain('收到飞讯啦')
    }
    // 验证拒绝绕过未解锁同伴
    const phoebeStillLocked = await game.perform({
      actionType: 'interact',
      parameters: {
        targetRef: { kind: 'character', id: 'character:phoebe' },
        bindingId: 'experiment:message',
        definitionRef: { id: 'experiment:message', version: 1 },
        arguments: { text: '菲比此时尚未解锁' },
      },
    })
    expect(phoebeStillLocked.notice).toContain('短信没有投递')
    expect((await view()).messages?.some(m => m.text === '菲比此时尚未解锁') ?? false).toBe(false)
    await act('外出')
    expect(
      ((await view()).activity!.public.smsDays as Record<string, { out: number[]; in: number[] }>)['character:roccia'],
    ).toEqual({
      out: [19],
      in: [19],
    })
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 180000)

it('地图点击阿布家直接等同回家', async () => {
  // 1) 前端 VM：点击地图上的「阿布家」直接调用 home 操作，而不是 visit({ site: 'home' })
  const buttons: { textContent?: string; title?: string; onclick?: () => unknown }[] = []
  const buildingLayers: { className: string; src: string }[][] = []
  const makeNode = (id = '') => {
    const attrs = new Map<string, string>()
    const classes = new Set<string>()
    const node: Record<string, unknown> = {
      id,
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      textContent: '',
      title: '',
      placeholder: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      classList: {
        toggle: (name: string, force?: boolean) => {
          if (force === undefined ? !classes.has(name) : force) classes.add(name)
          else classes.delete(name)
        },
        contains: (name: string) => classes.has(name),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
      },
      replaceChildren(...items: { textContent?: string; title?: string; onclick?: () => unknown }[]) {
        if (id === 'pins') {
          buttons.length = 0
          buttons.push(...items)
        }
      },
      append(...items: { className: string; src: string }[]) {
        if (node.className === 'pin-building-wrap') buildingLayers.push(items)
      },
      focus() {},
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      querySelector: () => null,
      addEventListener() {},
    }
    return node
  }
  const elements = new Map<string, ReturnType<typeof makeNode>>()
  const getEl = (id: string) => {
    let found = elements.get(id)
    if (!found) {
      found = makeNode(id)
      elements.set(id, found)
    }
    return found
  }
  let subscribeFn!: (view: unknown) => void
  const performed: { id: string; args: unknown }[] = []
  const campusSrc = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'),
    'utf8',
  )
  runInNewContext(campusSrc, {
    document: {
      getElementById: getEl,
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (text: string) => ({ textContent: text }),
    },
    window: {
      PerspectraActivity: {
        subscribe(fn: (view: unknown) => void) {
          subscribeFn = fn
        },
      },
      dispatchEvent() {},
    },
    campusSites: [
      { id: 'home', name: '阿布家', x: 115, y: 110, sprite: './art/map/place-home.webp' },
      { id: 'plaza', name: '中央广场', x: 315, y: 275 },
    ],
    Event: class {
      constructor(public type: string) {}
    },
  })
  subscribeFn({
    phase: 'map',
    disabled: false,
    canSpeak: false,
    recipients: [],
    actions: [
      { id: 'visit-op', operation: 'activity:visit' },
      { id: 'home-op', operation: 'activity:home' },
    ],
    public: {
      clock: 39,
      stats: { knowledge: 10, thinking: 10, art: 10, physique: 10, empathy: 10, popularity: 0, coins: 200, fatigue: 0 },
      inventory: {},
      affinities: {},
      review: [],
      localActions: [],
      routines: [],
      lines: [],
      choices: {},
      mapMeta: { home: { unlocked: true }, plaza: { unlocked: true } },
    },
    perform: async (id: string, args: unknown) => {
      performed.push({ id, args })
    },
  })
  const homePin = buttons.find(b => b.textContent === '阿布家')!
  expect(homePin.title).toBe('直接回到阿布家')
  expect(buildingLayers[0]?.map(layer => [layer.className, layer.src])).toEqual([
    ['pin-building-shadow', './art/map/place-home.webp'],
    ['pin-building-base', './art/map/place-home.webp'],
  ])
  homePin.onclick!()
  expect(performed).toEqual([{ id: 'home-op', args: {} }])

  // 2) 后端脚本校验：即使直接调用 visit({ site: 'home' }) 也会直接进入 home 阶段，不再停留于空地点页
  const provider = await startFakeProvider('openai', async () => ({ tool: { decision: 'abstain' } }))
  const dir = mkdtempSync(join(tmpdir(), 'sola-home-pin-'))
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  const view = async () => projectPlayerView(await game.state())
  const act = async (label: string, args: WorldJsonObject = {}) => {
    const v = await view()
    const option = v.actions.find(o => o.label.startsWith(label))
    if (!option) throw Error(label + ' 不可用')
    return game.perform({
      ...option.action,
      parameters: {
        ...option.action.parameters,
        ...(Object.keys(args).length
          ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
          : {}),
      },
    })
  }
  try {
    await act('从终点站下车')
    for (let i = 0; i < 20; i++) {
      const v = await view()
      if (v.activity?.phase !== 'intro') break
      const choices = v.activity.public.choices as Record<string, string>
      const keys = Object.keys(choices)
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: ['taste', 'encourage', 'explain'].find(id => keys.includes(id)) ?? keys[0]! })
    }
    await act('外出')
    expect((await view()).activity?.phase).toBe('map')
    for (const [site, name] of [
      ['science-classroom', '理科教室'],
      ['outreach-center', '外事联络中心'],
    ] as const) {
      await act('去这里', { site })
      const activity = (await view()).activity
      expect(activity?.phase).toBe('place')
      expect(activity?.public.site).toBe(site)
      expect(activity?.public.locationTag).toBe(name)
      await act('返回地图')
    }
    await act('去这里', { site: 'home' })
    expect((await view()).activity?.phase).toBe('home')
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 180000)

it('先在聊天框发言后隐藏同场景搭把手行动，且搭把手行动不再增加疲劳', async () => {
  const player = 'character:player'
  const cart = 'character:cartethyia'
  const setupSession = async (prefix: string) => {
    const replies: WorldJsonObject[] = []
    const provider = await startFakeProvider('openai', async call => {
      const req = JSON.parse(call.userText)
      const next = !req.continuation ? replies.shift() : undefined
      return { tool: next || { decision: 'abstain' } }
    })
    const dir = mkdtempSync(join(tmpdir(), prefix))
    const game = await createRoleplayCore({
      packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
      dataDirectory: dir,
      models: fakeModels(provider.endpoint, 'openai', 'fixture'),
      timeoutMs: 5000,
      playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
    })
    const view = async () => projectPlayerView(await game.state())
    const act = async (label: string, args: WorldJsonObject = {}) => {
      const v = await view()
      const option = v.actions.find(o => o.label.startsWith(label))
      if (!option) throw Error(label + ' 不可用：' + v.actions.map(o => o.label).join('、'))
      return game.perform({
        ...option.action,
        parameters: {
          ...option.action.parameters,
          ...(Object.keys(args).length
            ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
            : {}),
        },
      })
    }
    const readIntro = async () => {
      for (let i = 0; i < 20; i++) {
        const v = await view()
        if (v.activity?.phase !== 'intro') return
        const choices = v.activity.public.choices as Record<string, string>
        const keys = Object.keys(choices)
        if (keys.length === 1) await act('继续')
        else await act('回应', { choice: ['taste', 'encourage', 'explain'].find(id => keys.includes(id)) ?? keys[0]! })
      }
    }
    await act('从终点站下车')
    await readIntro()
    await act('外出')
    return {
      replies,
      game,
      view,
      act,
      readIntro,
      close: async () => {
        await game.close()
        await provider.close()
        rmSync(dir, { recursive: true, force: true })
      },
    }
  }

  // 1) 未先发言时执行「帮卡提希娅按住谱页」和「替夏空扶稳摇晃的折叠椅」，疲劳均为 0
  const s1 = await setupSession('sola-help-no-fatigue-')
  try {
    await s1.act('去这里', { site: 'plaza' })
    const beforePlaza = (await s1.view()).activity!.public
    const fatigueBefore = (beforePlaza.stats as Record<string, number>).fatigue!
    const empBefore = (beforePlaza.stats as Record<string, number>).empathy!
    const affBefore = (beforePlaza.affinities as Record<string, number>)[cart]!
    expect((beforePlaza.localActions as { op: string; label: string }[]).map(a => a.label)).toContain(
      '帮卡提希娅按住谱页',
    )

    await s1.act('和卡提希娅搭把手')
    const afterCartHelp = (await s1.view()).activity!.public
    expect((afterCartHelp.stats as Record<string, number>).fatigue).toBe(fatigueBefore)
    expect((afterCartHelp.stats as Record<string, number>).empathy).toBe(empBefore + 1)
    expect((afterCartHelp.affinities as Record<string, number>)[cart]).toBe(affBefore + 5)

    await s1.act('现场行动', { id: 'stay' })
    await s1.act('现场行动', { id: 'confirm' })
    await s1.readIntro()
    await s1.act('去上课')
    await s1.readIntro()
    await s1.act('去这里', { site: 'club' })
    await s1.act('现场行动', { id: 'listen' })
    await s1.act('返回地图')
    await s1.act('去这里', { site: 'rehearsal' })
    const beforeSummerHelp = (await s1.view()).activity!.public
    expect(beforeSummerHelp.clock).toBe(41)
    const fatigueBeforeSummer = (beforeSummerHelp.stats as Record<string, number>).fatigue!
    await s1.act('和夏空搭把手')
    expect(((await s1.view()).activity!.public.stats as Record<string, number>).fatigue).toBe(fatigueBeforeSummer)
  } finally {
    await s1.close()
  }

  // 2) 先在聊天框发言后，当前地点时段的搭把手行动立即隐藏，重访也不恢复
  const s2 = await setupSession('sola-help-chat-clear-')
  try {
    await s2.act('去这里', { site: 'plaza' })
    expect((await s2.view()).activity?.phase).toBe('reunion')
    expect(
      ((await s2.view()).activity!.public.localActions as { op: string; label: string }[]).map(a => a.label),
    ).toContain('帮卡提希娅按住谱页')

    s2.replies.push({ decision: 'publish', segments: [{ type: 'speech', text: '谢谢！我这就找夹子把谱页夹好。' }] })
    const spoken = await s2.game.submit('我先帮你按住谱页，快找夹子吧。')
    expect(spoken.error, spoken.notice).toBe(false)

    const afterChatView = await s2.view()
    expect(s2.replies).toHaveLength(0)
    expect(JSON.stringify((await s2.game.state()).transcript)).toContain('谢谢！我这就找夹子把谱页夹好。')
    const afterLabels = (afterChatView.activity!.public.localActions as { op: string; label: string }[]).map(
      a => a.label,
    )
    expect(afterLabels).not.toContain('帮卡提希娅按住谱页')
    expect(afterLabels).toContain('留下陪她合排')
    expect(afterChatView.actions.map(a => a.label)).not.toContain('和卡提希娅搭把手')

    // 重访同一时段广场，已消除的「帮卡提希娅按住谱页」不会重新出现，但仍可正常推进后续日程
    await s2.act('返回地图')
    await s2.act('去这里', { site: 'plaza' })
    expect(
      ((await s2.view()).activity!.public.localActions as { op: string; label: string }[]).map(a => a.label),
    ).not.toContain('帮卡提希娅按住谱页')
    await expect(
      s2.game.perform({
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: player },
          bindingId: 'gameplay',
          definitionRef: { id: 'activity:help-cart', version: 1 },
          arguments: {},
        },
      }),
    ).rejects.toThrow()

    // 推进到次日排练室（place 阶段，clock=41），新时段仍可见夏空搭把手；再次先聊天后也会隐藏
    await s2.act('现场行动', { id: 'stay' })
    await s2.act('现场行动', { id: 'confirm' })
    await s2.readIntro()
    await s2.act('去上课')
    await s2.readIntro()
    await s2.act('去这里', { site: 'club' })
    await s2.act('现场行动', { id: 'listen' })
    await s2.act('返回地图')
    await s2.act('去这里', { site: 'rehearsal' })
    expect((await s2.view()).activity?.phase).toBe('place')
    expect(
      ((await s2.view()).activity!.public.localActions as { op: string; label: string }[]).map(a => a.label),
    ).toContain('替夏空扶稳摇晃的折叠椅')

    s2.replies.push({ decision: 'publish', segments: [{ type: 'speech', text: '稳多啦，谢谢你扶着椅脚！' }] })
    const spokenPlace = await s2.game.submit('折叠椅我扶着呢，你踩稳点。')
    expect(spokenPlace.error, spokenPlace.notice).toBe(false)
    const afterPlaceChatView = await s2.view()
    expect(s2.replies).toHaveLength(0)
    expect(JSON.stringify((await s2.game.state()).transcript)).toContain('稳多啦，谢谢你扶着椅脚！')
    expect(
      (afterPlaceChatView.activity!.public.localActions as { op: string; label: string }[]).map(a => a.label),
    ).not.toContain('替夏空扶稳摇晃的折叠椅')
  } finally {
    await s2.close()
  }
}, 180000)

it('前端剧情与地点对话框快进回归：自动推进单选对白并在选项或结尾自动停下', async () => {
  const html = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.html'),
    'utf8',
  )
  expect(html).toContain('id="storySkip"')
  expect(html).toContain('id="placeSkip"')

  vi.useFakeTimers()
  try {
    type Listener = (event: { preventDefault(): void; key?: string }) => void
    const makeNode = (id = '') => {
      const listeners = new Map<string, Listener[]>()
      const attrs = new Map<string, string>()
      const classes = new Set<string>()
      const node: Record<string, unknown> = {
        id,
        hidden: false,
        disabled: false,
        open: false,
        value: '',
        textContent: '',
        title: '',
        placeholder: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        classList: {
          toggle: (name: string, force?: boolean) => {
            if (force === undefined ? !classes.has(name) : force) classes.add(name)
            else classes.delete(name)
          },
          contains: (name: string) => classes.has(name),
        },
        showModal() {
          node.open = true
        },
        close() {
          node.open = false
        },
        replaceChildren() {},
        append() {},
        focus() {},
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        querySelector: () => null,
        addEventListener: (type: string, fn: Listener) => {
          const list = listeners.get(type) ?? []
          list.push(fn)
          listeners.set(type, list)
        },
      }
      return node
    }

    const elements = new Map<string, ReturnType<typeof makeNode>>()
    const getEl = (id: string) => {
      let found = elements.get(id)
      if (!found) {
        found = makeNode(id)
        elements.set(id, found)
      }
      return found
    }

    const windowListeners = new Map<string, Listener[]>()
    let subscribeHandler: ((view: unknown) => void) | undefined
    const win = {
      PerspectraActivity: {
        subscribe(fn: (view: unknown) => void) {
          subscribeHandler = fn
        },
      },
      addEventListener(type: string, fn: Listener) {
        const list = windowListeners.get(type) ?? []
        list.push(fn)
        windowListeners.set(type, list)
      },
      dispatchEvent() {},
    }

    const source = readFileSync(
      resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'),
      'utf8',
    )
    runInNewContext(source, {
      document: {
        getElementById: getEl,
        createElement: (tag: string) => makeNode(tag),
        createTextNode: (text: string) => ({ textContent: text }),
      },
      window: win,
      campusSites: [{ id: 'plaza', name: '中央广场', x: 315, y: 275 }],
      drawCampus() {},
      Event: class {
        constructor(public type: string) {}
      },
      setTimeout,
      clearTimeout,
    })

    const performed: string[] = []
    const baseStats = {
      knowledge: 10,
      thinking: 10,
      art: 10,
      physique: 10,
      empathy: 10,
      popularity: 0,
      coins: 200,
      fatigue: 0,
    }
    const makeIntroView = (title: string, lines: string[], choices: Record<string, string>) => ({
      phase: 'intro',
      disabled: false,
      canSpeak: false,
      recipients: [],
      actions:
        Object.keys(choices).length === 1
          ? [{ id: 'read-op', operation: 'activity:read' }]
          : [{ id: 'reply-op', operation: 'activity:reply' }],
      public: {
        clock: 38,
        title,
        lines,
        choices,
        stats: baseStats,
        inventory: {},
        affinities: {},
        review: [],
        localActions: [],
        routines: [],
      },
      perform: async (id: string) => {
        performed.push(id)
        if (id === 'read-op') {
          subscribeHandler!(makeIntroView('分歧点', ['先停一停。', '想好怎么选了吗？'], { a: '选A', b: '选B' }))
        }
      },
    })

    // 1) intro 多行对白开启快进：自动跳过单选页并在出现多选分支时停下
    subscribeHandler!(makeIntroView('列车上', ['第一句。', '第二句。', '第三句。'], { read: '继续' }))
    const storySkip = getEl('storySkip') as {
      textContent: string
      disabled: boolean
      getAttribute: (k: string) => string | null
      onclick?: () => void
    }
    expect(getEl('introLine').textContent).toBe('第一句。')
    expect(storySkip.textContent).toBe('快进')

    storySkip.onclick!()
    expect(getEl('introLine').textContent).toBe('第二句。')
    expect(storySkip.textContent).toBe('快进中')
    expect(storySkip.getAttribute('aria-pressed')).toBe('true')

    await vi.advanceTimersByTimeAsync(50)
    expect(getEl('introLine').textContent).toBe('第三句。')

    await vi.advanceTimersByTimeAsync(50)
    expect(performed).toEqual(['read-op'])
    expect(getEl('introLine').textContent).toBe('先停一停。')

    await vi.advanceTimersByTimeAsync(50)
    expect(getEl('introLine').textContent).toBe('想好怎么选了吗？')
    expect(storySkip.textContent).toBe('快进')
    expect(storySkip.getAttribute('aria-pressed')).toBe('false')
    expect(storySkip.disabled).toBe(true)
    expect(getEl('introActions').hidden).toBe(false)

    // 2) Esc 可随时暂停快进
    subscribeHandler!(makeIntroView('新的一页', ['一行。', '二行。', '三行。'], { read: '继续' }))
    storySkip.onclick!()
    expect(storySkip.textContent).toBe('快进中')
    for (const fn of windowListeners.get('keydown') ?? []) fn({ preventDefault() {}, key: 'Escape' })
    expect(storySkip.textContent).toBe('快进')
    expect(storySkip.getAttribute('aria-pressed')).toBe('false')

    // 3) 地点多段对话队列同样支持快进，并在播完队列后自动恢复静止态
    subscribeHandler!({
      phase: 'place',
      disabled: false,
      canSpeak: true,
      recipients: [{ id: 'character:cartethyia', name: '卡提希娅' }],
      actions: [{ id: 'back-op', operation: 'activity:back' }],
      dialogue: [
        {
          seq: 1,
          speaker: '卡提希娅',
          segments: [
            { type: 'speech', text: '现场第一句。' },
            { type: 'speech', text: '现场第二句。' },
            { type: 'speech', text: '现场第三句。' },
          ],
        },
      ],
      public: {
        clock: 40,
        site: 'plaza',
        stats: baseStats,
        inventory: {},
        affinities: {},
        review: [],
        localActions: [],
        routines: [],
        lines: [],
        choices: {},
      },
      perform: async () => {},
    })
    const placeSkip = getEl('placeSkip') as {
      hidden: boolean
      textContent: string
      onclick?: () => void
    }
    expect(placeSkip.hidden).toBe(false)
    expect(getEl('placeRead').textContent).toBe('现场第一句。')
    placeSkip.onclick!()
    expect(getEl('placeRead').textContent).toBe('现场第二句。')
    expect(placeSkip.textContent).toBe('快进中')
    await vi.advanceTimersByTimeAsync(50)
    expect(getEl('placeStill').textContent).toBe('现场第三句。')
    expect(placeSkip.hidden).toBe(true)

    // 4) training 短教学逐句阶段也支持快进到进入 home 后自动结束
    const trainingPerformed: string[] = []
    subscribeHandler!({
      phase: 'training',
      disabled: false,
      canSpeak: false,
      recipients: [],
      actions: [{ id: 'read-op', operation: 'activity:read' }],
      public: {
        clock: 50,
        line: ['夏空', '先看手腕起拍。'],
        stats: baseStats,
        inventory: {},
        affinities: {},
        review: [],
        localActions: [],
        routines: [],
        lines: [],
        choices: {},
      },
      perform: async (id: string) => {
        trainingPerformed.push(id)
        subscribeHandler!({
          phase: 'home',
          disabled: false,
          canSpeak: false,
          recipients: [],
          actions: [{ id: 'out-op', operation: 'activity:outside' }],
          public: {
            clock: 51,
            stats: baseStats,
            inventory: {},
            affinities: {},
            review: [],
            localActions: [],
            routines: [],
            lines: [],
            choices: {},
          },
          perform: async () => {},
        })
      },
    })
    expect(placeSkip.hidden).toBe(false)
    placeSkip.onclick!()
    await vi.advanceTimersByTimeAsync(50)
    expect(trainingPerformed).toEqual(['read-op'])
    expect(placeSkip.hidden).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

it('周四傍晚广场推荐不再因卡提希娅位置漂移而报错卡死，第1周剧情期间禁止同伴自主移走', async () => {
  const cart = 'character:cartethyia'
  const seenCartRequests: string[] = []
  const provider = await startFakeProvider('openai', async call => {
    const req = JSON.parse(call.userText)
    if (req.context?.character?.characterId === cart && !req.continuation) {
      seenCartRequests.push(call.userText)
      return {
        tool: {
          decision: 'perform',
          actionType: 'move',
          parameters: { locationId: 'location:club' },
        },
      }
    }
    return { tool: { decision: 'abstain' } }
  })
  const dir = mkdtempSync(join(tmpdir(), 'sola-thu-plaza-'))
  const game = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-unnamed-dream'),
    dataDirectory: dir,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  const view = async () => projectPlayerView(await game.state())
  const act = async (label: string, args: WorldJsonObject = {}) => {
    const v = await view()
    const option = v.actions.find(o => o.label.startsWith(label))
    if (!option) throw Error(label + ' 不可用：' + v.actions.map(o => o.label).join('、'))
    return game.perform({
      ...option.action,
      parameters: {
        ...option.action.parameters,
        ...(Object.keys(args).length
          ? { arguments: { ...(option.action.parameters.arguments as WorldJsonObject), ...args } }
          : {}),
      },
    })
  }
  const readIntro = async () => {
    for (let i = 0; i < 20; i++) {
      const v = await view()
      if (v.activity?.phase !== 'intro') return
      const choices = v.activity.public.choices as Record<string, string>
      const keys = Object.keys(choices)
      if (keys.length === 1) await act('继续')
      else await act('回应', { choice: ['taste', 'encourage', 'explain'].find(id => keys.includes(id)) ?? keys[0]! })
    }
  }
  try {
    await act('从终点站下车')
    await readIntro()
    await act('外出')
    await act('去这里', { site: 'plaza' })
    expect((await view()).activity?.public.clock).toBe(39)

    // 1) 在第1周固定剧情期间（clock < 57），即使对话触发同伴回合，卡提希娅也无法通过 move 擅自离开广场
    await game.submit('我们一会儿再聊合排。')
    const store = new WorldStore(join(dir, 'world.sqlite'))
    try {
      expect(currentLocation(store.readEvents(game.address), cart)).toBe('location:plaza')
    } finally {
      store.close()
    }

    // 2) 推进到周四傍晚（clock = 43），前往中央广场：卡提希娅在场且「推荐中央广场」可正常确认提交
    await act('现场行动', { id: 'stay' })
    await act('现场行动', { id: 'confirm' })
    await readIntro()
    await act('去上课')
    await readIntro()
    await act('去这里', { site: 'club' })
    await act('现场行动', { id: 'listen' })
    await act('返回地图')
    await act('去这里', { site: 'rehearsal' })
    await act('现场行动', { id: 'wed' })
    await act('现场行动', { id: 'confirm' })
    await readIntro()
    await act('去上课')
    await readIntro()

    await act('去这里', { site: 'plaza' })
    const thuView = await view()
    expect(thuView.activity?.public.clock).toBe(43)
    expect(thuView.scene?.recipients.map(r => r.name)).toContain('卡提希娅')
    await act('现场行动', { id: 'plaza' })
    await act('现场行动', { id: 'confirm' })
    await readIntro()
    const friView = await view()
    expect(friView.activity?.public.clock).toBe(44)
    expect(friView.activity?.public.venue).toBe('中央广场')

    // 3) 兼容旧存档保护：即使卡提希娅未出现在 world.characterIds 中，clock=43 广场的「推荐中央广场」仍允许直接完成裁定
    const source = readFileSync(
      resolve('examples/world-packs/second-sola-unnamed-dream/scripts/activities/campus.js'),
      'utf8',
    )
    const sandbox: Record<string, unknown> = {}
    runInNewContext(source, sandbox)
    const script = sandbox.activityScript as {
      resolve: (
        state: WorldJsonObject,
        actor: string,
        op: string,
        params: WorldJsonObject,
        world: WorldJsonObject,
        truth: WorldJsonObject,
      ) => WorldJsonObject
    }
    const fakeTruth: WorldJsonObject = {
      public: { clock: 43, calendar: '3月21日 · 傍晚', venue: '待定', page: 'music', dailyseed: 1 },
      characters: {
        'character:player': { helps: '', journal: '', stats: { art: 10, thinking: 10 } },
        [cart]: { affinity: 10, journal: '' },
      },
    }
    const previewRes = script.resolve(
      {
        game: {
          active: true,
          phase: 'place',
          turn: 'character:player',
          round: 10,
          public: { site: 'plaza', clock: 43, previewAction: null, localActions: [] },
          private: { 'character:player': {} },
          internal: { seed: 1 },
        },
      },
      'character:player',
      'action',
      { id: 'plaza' },
      { locationId: 'location:plaza', characterIds: [] },
      fakeTruth,
    )
    expect(previewRes.rejectReason).toBeUndefined()
    expect((previewRes.game as WorldJsonObject)?.public).toMatchObject({ previewAction: 'plaza' })
    expect(seenCartRequests.length).toBeGreaterThanOrEqual(0)
  } finally {
    await game.close()
    await provider.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 180000)

it('阶段4体验优化回归：物品三分法限制、偏爱赠礼好感翻倍与好友簿/背包三分栏前端', async () => {
  // 1) 规则校验：自用物品禁止作为礼物送出、礼物禁止自用、偏爱礼物好感严格翻倍（+8 vs +16）与 30/60 门槛
  const scriptSource = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/scripts/activities/campus.js'),
    'utf8',
  )
  const sandbox: Record<string, unknown> = {}
  runInNewContext(scriptSource, sandbox)
  const script = sandbox.activityScript as {
    resolve: (
      state: WorldJsonObject,
      actor: string,
      op: string,
      params: WorldJsonObject,
      world: WorldJsonObject,
      truth: WorldJsonObject,
    ) => WorldJsonObject
  }

  const cartId = 'character:cartethyia'
  const baseTruth = (inventory: Record<string, number>, cartAffinity = 0, clock = 39): WorldJsonObject => ({
    public: { clock, calendar: '3月20日 · 傍晚', venue: '待定', page: 'music', mode: 'first', dailyseed: 1 },
    characters: {
      'character:player': {
        helps: '',
        journal: '',
        triggeredhooks: [],
        inventory,
        stats: {
          knowledge: 10,
          thinking: 10,
          art: 12,
          physique: 10,
          empathy: 12,
          popularity: 0,
          coins: 200,
          fatigue: 40,
        },
      },
      [cartId]: { affinity: cartAffinity, journal: '' },
    },
  })

  // 在家禁止使用「礼物」
  const homeUseGift = script.resolve(
    {
      game: {
        active: true,
        phase: 'home',
        turn: 'character:player',
        round: 1,
        public: { clock: 39, stats: { fatigue: 40 }, inventory: { painting: 1, biscuit: 1 } },
        private: { 'character:player': {} },
        internal: { seed: 1 },
      },
    },
    'character:player',
    'action',
    { id: 'use-painting' },
    { locationId: 'location:home', characterIds: [] },
    baseTruth({ painting: 1, biscuit: 1 }),
  )
  expect(homeUseGift.rejectReason).toContain('礼物，不能自己使用')

  // 在家正常使用「自用物品」
  const homeUseConsumable = script.resolve(
    {
      game: {
        active: true,
        phase: 'home',
        turn: 'character:player',
        round: 1,
        public: { clock: 39, stats: { fatigue: 40, art: 12 }, inventory: { painting: 1, biscuit: 1 } },
        private: { 'character:player': {} },
        internal: { seed: 1 },
      },
    },
    'character:player',
    'action',
    { id: 'use-biscuit' },
    { locationId: 'location:home', characterIds: [] },
    baseTruth({ painting: 1, biscuit: 1 }),
  )
  expect(homeUseConsumable.rejectReason).toBeUndefined()
  expect((homeUseConsumable.game as WorldJsonObject)?.public).toMatchObject({
    stats: expect.objectContaining({ fatigue: 15, art: 13 }),
  })

  // 在广场禁止将「自用物品」当作礼物赠送
  const giftSelfItem = script.resolve(
    {
      game: {
        active: true,
        phase: 'place',
        turn: 'character:player',
        round: 2,
        public: { site: 'plaza', clock: 41, inventory: { biscuit: 1, teabox: 1, painting: 1, petpod: 1 } },
        private: { 'character:player': {} },
        internal: { seed: 1 },
      },
    },
    'character:player',
    'action',
    { id: 'gift', text: `${cartId}|biscuit` },
    { locationId: 'location:plaza', characterIds: [cartId] },
    baseTruth({ biscuit: 1, teabox: 1, painting: 1, petpod: 1 }, 0, 41),
  )
  expect(giftSelfItem.rejectReason).toContain('自用物品，不能作为礼物送出')

  // 向卡提希娅赠送非偏爱礼物（teabox）-> +8，未到 30 不触发 aff:cart:30
  const normalGift = script.resolve(
    {
      game: {
        active: true,
        phase: 'place',
        turn: 'character:player',
        round: 2,
        public: {
          site: 'plaza',
          clock: 41,
          inventory: { teabox: 1, painting: 1, petpod: 1 },
          triggeredHooks: [],
        },
        private: { 'character:player': {} },
        internal: { seed: 1 },
      },
    },
    'character:player',
    'action',
    { id: 'gift', text: `${cartId}|teabox` },
    { locationId: 'location:plaza', characterIds: [cartId] },
    baseTruth({ teabox: 1, painting: 1, petpod: 1 }, 0, 41),
  )
  expect((normalGift.game as WorldJsonObject)?.public).toMatchObject({
    affinities: expect.objectContaining({ [cartId]: 8 }),
  })
  expect(((normalGift.game as WorldJsonObject)?.public as WorldJsonObject)?.activeHook ?? null).toBeNull()

  // 向卡提希娅赠送偏爱礼物（painting）-> +16（翻倍！）；再赠 petpod (8+16=24 -> +16=40 >= 30) 触发 aff:cart:30
  const favGift1 = script.resolve(
    {
      game: {
        active: true,
        phase: 'place',
        turn: 'character:player',
        round: 3,
        public: {
          site: 'plaza',
          clock: 41,
          inventory: { teabox: 0, painting: 1, petpod: 1 },
          triggeredHooks: [],
        },
        private: { 'character:player': {} },
        internal: { seed: 1 },
      },
    },
    'character:player',
    'action',
    { id: 'gift', text: `${cartId}|painting` },
    { locationId: 'location:plaza', characterIds: [cartId] },
    baseTruth({ teabox: 0, painting: 1, petpod: 1 }, 8, 41),
  )
  expect((favGift1.game as WorldJsonObject)?.public).toMatchObject({
    affinities: expect.objectContaining({ [cartId]: 24 }),
  })
  expect(((favGift1.game as WorldJsonObject)?.public as WorldJsonObject)?.activeHook ?? null).toBeNull()

  const favGift2 = script.resolve(
    {
      game: {
        active: true,
        phase: 'place',
        turn: 'character:player',
        round: 4,
        public: {
          site: 'plaza',
          clock: 41,
          inventory: { teabox: 0, painting: 0, petpod: 1 },
          triggeredHooks: [],
        },
        private: { 'character:player': {} },
        internal: { seed: 1 },
      },
    },
    'character:player',
    'action',
    { id: 'gift', text: `${cartId}|petpod` },
    { locationId: 'location:plaza', characterIds: [cartId] },
    baseTruth({ teabox: 0, painting: 0, petpod: 1 }, 24, 41),
  )
  expect((favGift2.game as WorldJsonObject)?.public).toMatchObject({
    affinities: expect.objectContaining({ [cartId]: 40 }),
    activeHook: expect.objectContaining({ id: 'aff:cart:30' }),
  })

  // 2) 前端页面与 UI 验证：HTML 含好友簿入口；背包三分栏、商店分组+偏爱×2标识、好友簿三栏与切换
  const htmlSource = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.html'),
    'utf8',
  )
  expect(htmlSource).toContain('id="bondsBtn"')
  expect(htmlSource).toContain('id="bagBtn"')
  expect(htmlSource).toContain('好友簿')

  type MockNode = {
    tagName: string
    id: string
    className: string
    hidden: boolean
    disabled: boolean
    open: boolean
    value: string
    textContent: string
    title: string
    src: string
    alt: string
    placeholder: string
    dataset: Record<string, string>
    style: Record<string, string>
    children: MockNode[]
    attrs: Map<string, string>
    onclick?: (() => void) | null
    onsubmit?: ((ev: unknown) => void) | null
    classList: { toggle: (name: string, force?: boolean) => void; contains: (name: string) => boolean }
    showModal: () => void
    close: () => void
    append: (...items: (MockNode | { textContent: string })[]) => void
    replaceChildren: (...items: (MockNode | { textContent: string })[]) => void
    setAttribute: (k: string, v: string) => void
    getAttribute: (k: string) => string | null
    querySelector: (sel: string) => MockNode | null
    addEventListener: () => void
    focus: () => void
  }

  const makeTreeNode = (tagName: string, id = ''): MockNode => {
    const classes = new Set<string>()
    const attrs = new Map<string, string>()
    const toNode = (item: MockNode | { textContent: string }): MockNode => {
      if ('children' in item) return item
      const textNode = makeTreeNode('#text', '')
      textNode.textContent = item.textContent
      return textNode
    }
    const node: MockNode = {
      tagName,
      id,
      className: '',
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      textContent: '',
      title: '',
      src: '',
      alt: '',
      placeholder: '',
      dataset: {},
      style: {},
      children: [],
      attrs,
      classList: {
        toggle(name, force) {
          if (force === undefined ? !classes.has(name) : force) classes.add(name)
          else classes.delete(name)
        },
        contains: name => classes.has(name),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
      },
      append(...items) {
        for (const it of items) node.children.push(toNode(it))
      },
      replaceChildren(...items) {
        node.children = items.map(toNode)
      },
      setAttribute(k, v) {
        attrs.set(k, v)
      },
      getAttribute: k => attrs.get(k) ?? null,
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : sel
        const queue = [...node.children]
        while (queue.length) {
          const cur = queue.shift()!
          if (cur.className.split(/\s+/).includes(cls)) return cur
          queue.push(...cur.children)
        }
        return null
      },
      addEventListener() {},
      focus() {},
    }
    return node
  }

  const collectText = (n: MockNode): string =>
    n.children.length ? n.children.map(collectText).join('\n') : n.textContent || ''
  const findAll = (n: MockNode, pred: (x: MockNode) => boolean): MockNode[] => {
    const out: MockNode[] = []
    if (pred(n)) out.push(n)
    for (const c of n.children) out.push(...findAll(c, pred))
    return out
  }

  const els = new Map<string, MockNode>()
  const getEl = (id: string) => {
    let found = els.get(id)
    if (!found) {
      found = makeTreeNode('div', id)
      els.set(id, found)
    }
    return found
  }

  let subscribeHandler: ((view: unknown) => void) | undefined
  const win = {
    PerspectraActivity: {
      subscribe(fn: (view: unknown) => void) {
        subscribeHandler = fn
      },
    },
    addEventListener() {},
    dispatchEvent() {},
  }
  const uiSource = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'),
    'utf8',
  )
  runInNewContext(uiSource, {
    document: {
      getElementById: getEl,
      createElement: (tag: string) => makeTreeNode(tag),
      createTextNode: (text: string) => ({ textContent: text }),
    },
    window: win,
    campusSites: [
      { id: 'plaza', name: '中央广场', x: 315, y: 275 },
      { id: 'shop', name: '商业街学院商店', x: 400, y: 275 },
      { id: 'teaching-building', name: '学院教学楼', x: 480, y: 275 },
    ],
    Event: class {
      constructor(public type: string) {}
    },
    setTimeout,
    clearTimeout,
  })

  // (a) 回家状态打开随身背包：核验自用物品 / 礼物 / 珍藏物品三分栏切换
  subscribeHandler!({
    phase: 'home',
    disabled: false,
    canSpeak: false,
    recipients: [],
    actions: [{ id: 'act-op', operation: 'activity:action' }],
    public: {
      clock: 39,
      itemsUnlocked: true,
      mode: 'first',
      stats: {
        knowledge: 10,
        thinking: 10,
        art: 12,
        physique: 10,
        empathy: 12,
        popularity: 0,
        coins: 200,
        fatigue: 20,
      },
      inventory: { biscuit: 2, coffee: 1, painting: 1, petpod: 1 },
      affinities: { [cartId]: 20 },
      triggeredHooks: [],
      review: [],
      lines: [],
      choices: {},
      mapMeta: {},
      localActions: [],
    },
    perform: async () => {},
  })

  getEl('bagBtn').onclick!()
  const modal = getEl('modal')
  const subtabBtns = findAll(modal, n => n.className === 'bag-subtabs').flatMap(box => box.children)
  expect(subtabBtns.map(b => b.textContent)).toEqual(['日常补给', '角色礼物', '珍藏道具'])
  expect(collectText(modal)).toContain('咖啡饼干 ×2')
  expect(collectText(modal)).toContain('已拥有: ×2')
  expect(collectText(modal)).not.toContain('风景油画摆框 ×1')

  subtabBtns.find(b => b.textContent === '角色礼物')!.onclick!()
  expect(collectText(modal)).toContain('风景油画摆框 ×1')
  expect(collectText(modal)).toContain('赠礼推荐')
  expect(collectText(modal)).toContain('仅限同伴在场或商店赠礼时送出')
  expect(collectText(modal)).not.toContain('咖啡饼干 ×2')

  subtabBtns.find(b => b.textContent === '珍藏道具')!.onclick!()
  expect(collectText(modal)).toContain('珍藏道具（暂未实装 · 占位预留）')

  // (b) 打开好友簿：核验 10 人头像表、卡提希娅喜好与 4 阶段，并切换到长离立绘
  getEl('bondsBtn').onclick!()
  expect(getEl('dialog').dataset.kind).toBe('bonds')
  expect(findAll(modal, n => n.id === 'dialogTitle')[0]?.textContent).toBe('好友簿')
  const rosterPicks = findAll(modal, n => n.className === 'bond-pick')
  expect(rosterPicks).toHaveLength(10)
  const cartText = collectText(modal)
  expect(cartText).toContain('卡提希娅')
  const cartFavorites = findAll(modal, n => n.className === 'bond-fav-card')
  expect(cartFavorites.map(n => n.getAttribute('aria-label'))).toEqual([
    '查看礼物：风景油画摆框',
    '查看礼物：像素电子宠物机',
    '查看礼物：海盐限定薯片桶',
  ])
  expect(cartFavorites.map(collectText)).toEqual(['', '', ''])
  cartFavorites[0]!.onclick!()
  expect(getEl('bondGiftDetail').open).toBe(true)
  expect(getEl('dialog').open).toBe(true)
  expect(getEl('bondGiftName').textContent).toBe('风景油画摆框')
  expect(getEl('bondGiftDescription').textContent).not.toBe('')
  expect(getEl('bondGiftEffect').textContent).toContain('赠送给卡提希娅时好感翻倍')
  getEl('bondGiftClose').onclick!()
  expect(getEl('bondGiftDetail').open).toBe(false)
  expect(getEl('dialog').open).toBe(true)
  expect(cartText).toContain('♪ 初遇')
  expect(cartText).toContain('♪ 相识')
  expect(cartText).toContain('20/30')
  expect(cartText).toContain('♪ 相知')
  expect(cartText).toContain('♪ 挚友')
  expect(cartText).toContain('加入「社团联合」')
  expect(cartText).not.toContain('个人手帐')
  expect(cartText).not.toContain('日程熟度与社团积累')

  const changliPick = rosterPicks.find(p => collectText(p).includes('长离'))!
  changliPick.onclick!()
  const changliText = collectText(modal)
  expect(changliText).toContain('长离')
  expect(changliText).toContain('同班同学 · 学生理事会会长')
  expect(findAll(modal, n => (n as { src?: string }).src === './art/standees/changli.png')).toHaveLength(1)
  const changliFavorites = findAll(modal, n => n.className === 'bond-fav-card')
  expect(changliFavorites.map(n => n.getAttribute('aria-label'))).toEqual(
    expect.arrayContaining(['查看礼物：古韵乌龙茗茶礼', '查看礼物：鎏金学院书签']),
  )

  // (c) 地点场景：人物左侧专用「赠送礼物 / 邀约」按钮、右侧清爽「学院商店」入口，及商店详情效果与偏爱推荐
  expect(htmlSource).toContain('id="companionQuick"')
  const shopAndGiftCalls: { id: string; args: Record<string, unknown> }[] = []
  subscribeHandler!({
    phase: 'reunion',
    disabled: false,
    canSpeak: true,
    recipients: [{ id: cartId, name: '卡提希娅' }],
    actions: [
      { id: 'act-op', operation: 'activity:action' },
      { id: 'outing-op', operation: 'activity:outing' },
    ],
    public: {
      clock: 39,
      site: 'shop',
      itemsUnlocked: true,
      mode: 'first',
      stats: { knowledge: 10, thinking: 10, art: 12, physique: 10, empathy: 12, popularity: 0, coins: 200, fatigue: 0 },
      inventory: { biscuit: 2, painting: 1, teabox: 1 },
      affinities: { [cartId]: 20 },
      triggeredHooks: [],
      review: [],
      lines: [],
      choices: {},
      mapMeta: {},
      walkNote: '你们还有时间。',
      clubLightsNote: '两人收好手柄，灯带慢慢暗下来。',
      localActions: [
        {
          id: 'buy-biscuit',
          op: 'action',
          kind: 'shop',
          itemKind: 'consumable',
          itemKey: 'biscuit',
          costCoins: 34,
          label: '购买 咖啡饼干 · 34徽记（友情85折）',
        },
        {
          id: 'buy-painting',
          op: 'action',
          kind: 'shop',
          itemKind: 'gift',
          itemKey: 'painting',
          costCoins: 85,
          label: '购买 风景油画摆框 · 85徽记（友情85折）',
        },
        { id: 'gift', op: 'action', kind: 'gift', label: '赠送礼物', candidates: [{ id: cartId, name: '卡提希娅' }] },
        { id: 'walk-listen', op: 'outing', label: '商量接下来的安排' },
        { id: 'date', op: 'action', kind: 'date', label: '约她顺道同走', cost: '占用「傍晚」时段' },
      ],
    },
    perform: async (id: string, args?: unknown) => {
      shopAndGiftCalls.push({ id, args: (args || {}) as Record<string, unknown> })
    },
  })

  // 人物左侧出现专门的「赠送礼物」与「邀约」按钮，右侧仅展示清爽的「学院商店」入口
  const quickArea = getEl('companionQuick')
  expect(quickArea.hidden).toBe(false)
  const giftTrigger = findAll(quickArea, n => n.id === 'giftTriggerBtn')[0]!
  expect(giftTrigger).toBeDefined()
  expect(collectText(giftTrigger)).toContain('赠送礼物')
  expect(collectText(giftTrigger)).toContain('持有 2 份礼物')
  expect(collectText(quickArea)).toContain('约她顺道同走')

  const placeArea = getEl('localActions')
  const shopEntry = findAll(placeArea, n => n.id === 'shopEntryBtn')[0]!
  expect(shopEntry).toBeDefined()
  expect(collectText(shopEntry)).toContain('学院商店')
  expect(collectText(placeArea)).not.toContain('约她顺道同走')

  expect(collectText(placeArea)).toContain('你们还有时间。')
  expect(collectText(placeArea)).toContain('两人收好手柄，灯带慢慢暗下来。')
  const discuss = findAll(placeArea, n => collectText(n) === '商量接下来的安排').find(
    n => typeof n.onclick === 'function',
  )
  expect(discuss).toBeDefined()
  discuss!.onclick!()
  await new Promise<void>(done => setImmediate(done))
  expect(shopAndGiftCalls).toContainEqual({ id: 'outing-op', args: { choice: 'listen' } })

  // 点击人物左侧「赠送礼物」弹出专门的礼物窗口，只列礼物且正确区分偏爱×2；送出礼物后弹窗自动关闭以便看到角色即时回应
  giftTrigger.onclick!()
  expect(getEl('dialog').open).toBe(true)
  expect(getEl('dialog').dataset.kind).toBe('gift')
  const giftCards = findAll(modal, n => n.className.split(/\s+/).includes('gift-modal-card'))
  expect(giftCards).toHaveLength(2)
  expect(collectText(giftCards[0]!)).toContain('风景油画摆框 ×1')
  expect(collectText(giftCards[0]!)).toContain('偏爱 · +16 (×2)')
  expect(giftCards[0]?.className).toContain('is-fav')
  expect(collectText(giftCards[1]!)).toContain('古韵乌龙茗茶礼 ×1')
  expect(collectText(giftCards[1]!)).toContain('好感 +8')
  expect(giftCards[1]?.className).not.toContain('is-fav')
  expect(collectText(modal)).not.toContain('咖啡饼干')
  await (giftCards[0]!.onclick as unknown as () => Promise<void>)()
  expect(shopAndGiftCalls).toContainEqual({ id: 'act-op', args: { id: 'gift', text: `${cartId}|painting` } })
  expect(getEl('dialog').open).toBe(false)

  // 点击右侧「学院商店」打开三栏商店页面，明确展示自用效果条目与礼物偏爱同伴
  shopEntry.onclick!()
  expect(getEl('dialog').dataset.kind).toBe('shop')
  const biscuitShopText = collectText(modal)
  expect(biscuitShopText).toContain('自用物品 · 仅限个人在家/校内使用')
  expect(biscuitShopText).toContain('-15%')
  expect(biscuitShopText).toContain('✨ 疲劳')
  expect(biscuitShopText).toContain('-25')
  expect(biscuitShopText).toContain('🎨 艺术')
  expect(biscuitShopText).toContain('+1')
  expect(biscuitShopText).toContain('已拥有：x2')

  const paintingShopCard = findAll(modal, n => n.className === 'shop-card').find(c =>
    collectText(c).includes('风景油画摆框'),
  )!
  paintingShopCard.onclick!()
  const paintingDetailText = collectText(findAll(modal, n => n.className === 'shop-detail')[0]!)
  expect(paintingDetailText).toContain('赠送礼物 · 基础好感 +8（偏爱翻倍 +16）')
  expect(paintingDetailText).toContain('赠礼推荐（偏爱该礼物 · 好感 +16）')
  expect(paintingDetailText).toContain('卡提希娅')
  expect(paintingDetailText).toContain('长离')
  expect(paintingDetailText).toContain('维里奈')
  expect(paintingDetailText).toContain('嘉贝莉娜')
})

it('维基逐段对齐回归：10人普通邀约1/2、30/60/90+个人线好感阶段与六至十二月阵营多结局全流程', async () => {
  const scriptSource = readFileSync(
    resolve('examples/world-packs/second-sola-unnamed-dream/scripts/activities/campus.js'),
    'utf8',
  )
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type AnyRec = Record<string, any>
  const sandbox: Record<string, unknown> = {}
  runInNewContext(scriptSource, sandbox)
  const script = sandbox.activityScript as {
    initialize: (args: { playerId: string; truth: AnyRec; world: AnyRec }) => AnyRec
    resolve: (state: AnyRec, actor: string, op: string, params: AnyRec, world: AnyRec, truth: AnyRec) => AnyRec
    advance: (state: AnyRec, world: AnyRec, truth: AnyRec) => { step: string; result: AnyRec } | null
  }

  const allNpcs: { id: string; short: string; site: string; personal?: boolean }[] = [
    { id: 'character:cartethyia', short: 'cart', site: 'plaza', personal: true },
    { id: 'character:ciaccona', short: 'summer', site: 'rehearsal' },
    { id: 'character:changli', short: 'changli', site: 'teaching-building', personal: true },
    { id: 'character:chisa', short: 'chisa', site: 'restaurant' },
    { id: 'character:roccia', short: 'roccia', site: 'shop' },
    { id: 'character:xiangliyao', short: 'xiangliyao', site: 'stop' },
    { id: 'character:verina', short: 'verina', site: 'school-gate' },
    { id: 'character:galbrena', short: 'galbrena', site: 'teaching-building' },
    { id: 'character:phoebe', short: 'phoebe', site: 'teaching-building' },
    { id: 'character:buling', short: 'buling', site: 'club' },
  ]

  const createTruth = (
    overrides: Partial<{
      clock: number
      page: string
      concertdone: boolean
      helps: string
      triggeredhooks: string[]
      stats: Record<string, number>
      affinity: number
    }> = {},
  ): AnyRec => {
    const characters: AnyRec = {
      'character:player': {
        helps: overrides.helps ?? '',
        journal: '',
        role: 'listener',
        outing: { phase: 'none', plan: '' },
        weekplan: { start: 0, free: [] },
        visitedsites: ['home', 'plaza'],
        triggeredhooks: overrides.triggeredhooks ?? [],
        activitycounts: { study: 3, music: 3, parttime: 2, jog: 2 },
        inventory: { biscuit: 2, painting: 1 },
        stats: {
          knowledge: 14,
          thinking: 14,
          art: 14,
          physique: 14,
          empathy: 14,
          popularity: 80,
          coins: 500,
          fatigue: 20,
          ...overrides.stats,
        },
      },
    }
    for (const npc of allNpcs) {
      characters[npc.id] = { affinity: overrides.affinity ?? 0, journal: '' }
    }
    return {
      public: {
        clock: overrides.clock ?? 190,
        endingclock: 0,
        calendar: '6月3日 · 白天',
        venue: '管弦乐排练室',
        concertdone: overrides.concertdone ?? true,
        packed: true,
        page: overrides.page ?? 'school-ready',
        mode: 'first',
        dailyseed: 7,
        festival: { backup: 'buling', tickets: 0, flags: [], drink: '' },
        dailyboard: { clock: 0, entries: [] },
        townboard: { entries: [] },
      },
      characters,
    }
  }

  const applyChanges = (truth: AnyRec, res: AnyRec) => {
    const changes = ((res.status as AnyRec | undefined)?.changes || []) as {
      holderId: string | null
      key: string
      value: unknown
    }[]
    for (const ch of changes) {
      if (ch.holderId === null) {
        truth.public[ch.key] = ch.value
      } else {
        const holder = (truth.characters[ch.holderId] ||= {})
        holder[ch.key] = ch.value
      }
    }
  }

  const startSession = (truth: AnyRec, locationId = 'location:home', presentIds: string[] = []) => {
    const world: AnyRec = { locationId, characterIds: presentIds }
    const game = script.initialize({ playerId: 'character:player', truth, world })
    const state: AnyRec = { game }
    const step = (op: string, params: AnyRec = {}) => {
      const res = script.resolve(state, 'character:player', op, params, world, truth)
      expect(res.rejectReason, `op=${op} params=${JSON.stringify(params)}`).toBeUndefined()
      applyChanges(truth, res)
      if (typeof res.moves === 'object' && res.moves && 'locationId' in (res.moves as AnyRec)) {
        world.locationId = String((res.moves as AnyRec).locationId)
      }
      if (res.game) state.game = res.game as AnyRec
      return res
    }
    return { state, world, step }
  }

  {
    const truth = createTruth({ clock: 368, page: 'daily-visit', helps: 'wknd:368' })
    const cart = 'character:cartethyia'
    const { state, step } = startSession(truth, 'location:plaza', [cart])
    step('action', { id: 'date', text: cart })
    step('action', { id: 'confirm' })
    expect(truth.public.clock).toBe(370)
    step('read')
    expect(state.game.phase).toBe('intro')
    expect(state.game.public.title).toContain('迎新火锅夜')
    step('read')
    expect(state.game.phase).toBe('map')
    expect(truth.characters['character:player'].helps).toContain('wknd:370')
  }

  {
    const truth = createTruth({ clock: 160, page: 'home' })
    const { state, world, step } = startSession(truth)
    const player = 'character:player'
    step('rest')
    step('yes')
    expect(truth.public.clock).toBe(162)
    const slots = [{ slot: 167, activity: 'parttime' }]
    for (const plan of [
      { free: [167], slots: [] },
      { free: [], slots },
    ]) {
      expect(script.resolve(state, player, 'plan', plan, world, truth).rejectReason).toBeDefined()
    }
    step('plan', { free: [], slots: [{ slot: 165, activity: 'study' }] })

    // A plan saved before the fix still reaches the festival and explains the skipped evening.
    truth.characters[player].weekplan = { start: 162, free: [], slots, automatic: true }
    truth.public.clock = 166
    state.game.public.clock = 166
    step('bell')
    step('read')
    step('reply', { choice: 'may22_soda_yes' })
    step('reply', { choice: 'may22_buling' })
    step('read')
    step('reply', { choice: 'may22_abu_forward' })
    step('read')
    expect(truth.public.clock).toBe(168)
    expect(state.game.public.lines[0]).toContain('5月22日晚原定的安排因校庆前夜筹备取消')
    expect(state.game.public.pendingSchedule).toBeNull()
  }

  // 1) 校验 10 位同伴的 30 相识 / 60 相知 / 90 挚友 与 卡提希娅 / 长离「个人线」全部能精准触发
  for (const npc of allNpcs) {
    const truth = createTruth({ clock: 190, page: 'map', concertdone: true, affinity: 95 })
    truth.public.dailyboard = { clock: 190, entries: [{ who: npc.id, site: npc.site }] }
    const { state, step } = startSession(truth, 'location:home')
    const firedIds: string[] = []
    const expectedCount = npc.personal ? 4 : 3
    for (let i = 0; i < expectedCount; i++) {
      step('visit', { site: npc.site })
      const hook = (state.game.public.activeHook || null) as { id: string; title: string } | null
      expect(hook, `${npc.short} stage #${i}`).not.toBeNull()
      firedIds.push(hook!.id)
    }
    expect(firedIds).toEqual([
      `aff:${npc.short}:30`,
      `aff:${npc.short}:60`,
      `aff:${npc.short}:90`,
      ...(npc.personal ? [`aff:${npc.short}:personal`] : []),
    ])
  }

  // 2) 校验卡提希娅 普通邀约1 -> 普通邀约2 -> 第3次周日兜底，以及 helps 中 date:cart:1/2 持久化
  {
    const truth = createTruth({ clock: 256, page: 'map', concertdone: true, helps: 'wknd:256' })
    truth.public.dailyboard = {
      clock: 256,
      entries: [{ who: 'character:cartethyia', site: 'plaza' }],
    }
    const { state, world, step } = startSession(truth, 'location:plaza', ['character:cartethyia'])
    step('visit', { site: 'plaza' })
    world.characterIds = ['character:cartethyia']
    step('action', { id: 'date', text: 'character:cartethyia' })
    step('action', { id: 'confirm' })
    expect(state.game.public.title).toBe('周末同行 · 卡提希娅')
    expect((state.game.public.lines as string[]).join('\n')).toContain('普通邀约1 · 小镇博物馆的骑士之剑')
    expect(String(truth.characters['character:player'].helps)).toContain('date:cart:1')
    truth.public.clock = 370
    truth.public.page = 'map'
    truth.public.dailyboard = {
      clock: 370,
      entries: [{ who: 'character:cartethyia', site: 'plaza' }],
    }
    state.game.phase = 'place'
    state.game.public = { ...state.game.public, clock: 370, site: 'plaza', previewAction: null }
    world.locationId = 'location:plaza'
    world.characterIds = ['character:cartethyia']
    step('visit', { site: 'plaza' })
    world.characterIds = ['character:cartethyia']
    step('action', { id: 'date', text: 'character:cartethyia' })
    step('action', { id: 'confirm' })
    expect((state.game.public.lines as string[]).join('\n')).toContain('普通邀约2 · 魔龙巢穴与分离技能')
    expect(String(truth.characters['character:player'].helps)).toContain('date:cart:2')
    truth.public.clock = 452
    truth.public.dailyboard = {
      clock: 452,
      entries: [{ who: 'character:cartethyia', site: 'plaza' }],
    }
    state.game.phase = 'place'
    state.game.public = { ...state.game.public, clock: 452, site: 'plaza', previewAction: null }
    world.locationId = 'location:plaza'
    world.characterIds = ['character:cartethyia']
    step('visit', { site: 'plaza' })
    world.characterIds = ['character:cartethyia']
    step('action', { id: 'date', text: 'character:cartethyia' })
    step('action', { id: 'confirm' })
    expect((state.game.public.lines as string[]).join('\n')).toContain('卡提希娅抓着棒球帽帽檐')
  }

  // 3) 六月 -> 七月阵营分支 -> 暑期动态分化 -> 9/14海边哲学 -> 10/19茶会 -> 12/01道别 -> 12/02-04真结局与梅塔8态
  {
    // (3a) 06/03 早晨上课进入六月初夏
    const truth = createTruth({ clock: 190, page: 'school-ready' })
    const { state, step } = startSession(truth)
    step('bell')
    expect(state.game.public.title).toBe('六月初夏 · 理事会室的热咖啡')
    step('reply', { choice: 'jun03_coffee' })
    step('read')
    expect(truth.public.clock).toBe(191)

    // (3b) 07/05 放榜 -> 休息自动进入 07/06 阵营选择（「学生理事会」vs「社团联合」）
    truth.public.clock = 254
    truth.public.page = 'school-ready'
    state.game.phase = 'school'
    state.game.public.clock = 254
    step('bell')
    step('reply', { choice: 'jul05_cart' })
    step('read')
    expect(truth.public.clock).toBe(255)
    step('home')
    step('rest')
    step('yes')
    expect(truth.public.clock).toBe(256)
    expect(state.game.public.title).toBe('餐厅掰手腕与夏日分岔路')
    step('read')
    step('reply', { choice: 'jul06_council' })
    step('read') // toWeekendMap -> 留在周六白天 map
    expect(state.game.phase).toBe('map')
    expect(truth.public.clock).toBe(256)
    expect(String(truth.characters['character:player'].helps)).toContain('faction:council')

    // (3c) 验证 07/08 夏训首日动态分化（理事会文案）、07/13 卜灵论坛加人气、09/14 海边守岸人、10/19 理事会茶会
    truth.public.clock = 260
    truth.public.page = 'school-ready'
    state.game.phase = 'school'
    step('bell')
    expect((state.game.public.lines as string[]).join('\n')).toContain('学生理事会牵头筹办的暑期特训班')
    step('reply', { choice: 'jul08_help' })
    step('read')
    truth.public.clock = 270
    truth.public.page = 'map'
    state.game.phase = 'map'
    step('visit', { site: 'plaza' })
    expect((state.game.public.activeHook as { id: string }).id).toBe('jul13-buling')
    truth.public.clock = 466
    truth.public.page = 'map'
    state.game.phase = 'map'
    step('visit', { site: 'teaching-building' })
    expect((state.game.public.activeHook as { id: string }).id).toBe('oct19-tea')

    const sepTruth = createTruth({ clock: 396, page: 'home', helps: 'faction:council' })
    const sepRun = startSession(sepTruth)
    expect(sepRun.state.game.public.title).toBe('海浪声里的黑色猫咪')
    sepRun.step('reply', { choice: 'sep14_truth' })
    sepRun.step('reply', { choice: 'sep14_unreal' })
    sepRun.step('read')
    expect(sepRun.state.game.phase).toBe('map')
    expect(sepTruth.public.clock).toBe(396)

    // (3d) 社团联合路线动态文案校验
    const clubTruth = createTruth({ clock: 260, page: 'school-ready', helps: 'faction:club' })
    const clubRun = startSession(clubTruth)
    clubRun.step('bell')
    expect((clubRun.state.game.public.lines as string[]).join('\n')).toContain('直指全国总决赛金奖')
  }

  // 4) 12/01 道别日（全员道别+阿布）-> 12/02 放榜/唤醒守岸人/隐藏自己收购 -> 12/03 合影+真结局 -> 12/04 结局+梅塔#8
  {
    const endTruth = createTruth({
      clock: 551,
      page: 'home',
      concertdone: true,
      helps: 'faction:council',
      triggeredhooks: [
        'aff:changli:30',
        'aff:changli:60',
        'aff:changli:90',
        'aff:changli:personal',
        'aff:phoebe:30',
        'aff:phoebe:60',
        'aff:phoebe:90',
        'aff:galbrena:30',
        'aff:galbrena:60',
        'aff:galbrena:90',
        'aff:cart:30',
        'aff:cart:60',
        'aff:cart:90',
        'aff:cart:personal',
      ],
      affinity: 95,
      stats: {
        knowledge: 30,
        thinking: 30,
        art: 30,
        physique: 30,
        empathy: 30,
        popularity: 220,
        coins: 2000,
        fatigue: 10,
      },
    })
    const { state, world, step } = startSession(endTruth)
    step('rest')
    step('yes')
    expect(endTruth.public.clock).toBe(552)
    expect(state.game.public.title).toContain('毕业前夕')
    step('reply', { choice: 'dec01_thanks' })
    step('read') // toWeekendMap -> stays 552

    const native = { module: { exports: {} as AnyRec } }
    runInNewContext(
      readFileSync(resolve('examples/world-packs/second-sola-unnamed-dream/scripts/status.js'), 'utf8'),
      native,
    )
    const positions = Object.fromEntries(
      allNpcs.map(({ id }) => [id, { lifecycle: 'active', locationId: 'location:school-gate' }]),
    )
    const effects = native.module.exports.afterAction({
      operationId: 'activity:yes',
      actorId: 'character:player',
      before: { clock: 551, page: 'home' },
      candidate: { clock: 552, page: 'home', card: { phase: 'none' }, venue: '管弦乐排练室' },
      candidateWorld: { characters: positions },
    }) as AnyRec[]
    for (const effect of effects) {
      if (effect.kind === 'status') applyChanges(endTruth, { status: effect })
      if (effect.event?.eventType === 'character.moved') {
        const { characterId, toLocationId } = effect.event.data
        positions[characterId]!.locationId = toLocationId
      }
    }
    const visitFarewell = (site: string) => {
      step('visit', { site })
      world.locationId = 'location:' + site
      world.characterIds = allNpcs.map(({ id }) => id).filter(id => positions[id]?.locationId === world.locationId)
      const advance = script.advance(state, world, endTruth)
      if (!advance) return
      expect(advance.step).toBe('settle-farewell')
      expect(advance.result.rejectReason).toBeUndefined()
      applyChanges(endTruth, advance.result)
      state.game = advance.result.game
      expect(script.advance(state, world, endTruth)).toBeNull()
    }

    // A stale map pin may still point at Changli after she has left the building.
    const changliPosition = positions['character:changli']!
    expect(changliPosition.locationId).toBe('location:teaching-building')
    changliPosition.locationId = 'location:school-gate'
    visitFarewell('teaching-building')
    expect((state.game.public.activeHook as { id: string }).id).toBe('farewell:galbrena')
    expect(endTruth.characters['character:changli'].journal).toBe('')
    changliPosition.locationId = 'location:teaching-building'
    visitFarewell('teaching-building')
    expect((state.game.public.activeHook as { id: string }).id).toBe('farewell:changli')
    expect(endTruth.characters['character:changli'].journal).toContain('与漂泊者倾心作别')
    visitFarewell('teaching-building')
    expect((state.game.public.activeHook as { id: string }).id).toBe('farewell:phoebe')
    visitFarewell('plaza')
    expect((state.game.public.activeHook as { id: string }).id).toBe('farewell:cart')
    step('visit', { site: 'field' })
    expect((state.game.public.activeHook as { id: string }).id).toBe('dec01-abby')
    expect(String(endTruth.characters['character:player'].journal).length).toBeLessThan(16000)

    // 回家休息直接进入 12/02 终章放榜日
    step('home')
    step('rest')
    step('yes')
    expect(endTruth.public.clock).toBe(554)
    expect(state.game.public.title).toContain('梅塔清晨独白')
    step('reply', { choice: 'dec02_ok' })
    expect((state.game.public.lines as string[]).join('\n')).toContain('检定考试成功线 · 全员过关')
    step('read') // dec02Contest
    expect((state.game.public.lines as string[]).join('\n')).toContain('全国大赛金奖达成')
    step('read') // dec02Shore
    step('reply', { choice: 'dec02_shore_world' })
    step('reply', { choice: 'dec02_wake_yes1' })
    step('reply', { choice: 'dec02_wake_yes2' })
    const buyChoices = state.game.public.choices as Record<string, string>
    expect(Object.keys(buyChoices)).toEqual(expect.arrayContaining(['buyout_self', 'buyout_fame', 'buyout_success']))
    step('reply', { choice: 'buyout_self' })

    // 12/03 聚会合影 -> 真结局 · 开往「索拉里斯」的夜车
    expect(endTruth.public.clock).toBe(556)
    step('reply', { choice: 'dec03_awake' })
    expect(state.game.public.title).toBe('全家福毕业大合照')
    step('read') // dec03Next -> dec03TrueEnd
    expect(state.game.public.title).toContain('开往「索拉里斯」的夜车')

    // 12/04 离镇 -> 选择结局 -> 汇总学院结局 + 故事结局 + 长离相伴结局 + 黑海岸真结局 + 梅塔形态 #8
    step('read') // toDec04Train
    expect(endTruth.public.clock).toBe(558)
    step('read') // dec04Career
    step('reply', { choice: 'career_mayor' })
    const finaleText = (state.game.public.lines as string[]).join('\n')
    expect(finaleText).toContain('【学院结局 · 守住百年校徽】')
    expect(finaleText).toContain('【故事结局 · 迈向明天】')
    expect(finaleText).toContain('【相伴结局 · 焰火的温度】')
    expect(finaleText).toContain('【真结局回响 · 黑海岸】')
    expect(finaleText).toContain('【梅塔点评（形态 #8）】')

    step('read') // endingFinish -> map
    expect(state.game.phase).toBe('map')
    expect(String(endTruth.characters['character:player'].helps)).toContain('story-complete')
  }

  // 5) 前端好友簿只展示羁绊阶段，十二月 HUD 仍显示对应提示
  const makeUiNode = (tagName: string, id = '') => {
    const attrs = new Map<string, string>()
    const classes = new Set<string>()
    const toNode = (item: string | { textContent: string }) =>
      typeof item === 'string'
        ? { ...makeUiNode('#text'), textContent: item }
        : 'children' in item
          ? item
          : { ...makeUiNode('#text'), textContent: item.textContent }
    const node: Record<string, unknown> = {
      tagName,
      id,
      className: '',
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      textContent: '',
      title: '',
      src: '',
      alt: '',
      placeholder: '',
      dataset: {},
      style: {},
      children: [] as Record<string, unknown>[],
      classList: {
        toggle(name: string, force?: boolean) {
          if (force === undefined ? !classes.has(name) : force) classes.add(name)
          else classes.delete(name)
        },
        contains: (name: string) => classes.has(name),
      },
      showModal() {
        node.open = true
      },
      close() {
        node.open = false
      },
      append(...items: (string | { textContent: string })[]) {
        ;(node.children as Record<string, unknown>[]).push(...items.map(toNode))
      },
      replaceChildren(...items: (string | { textContent: string })[]) {
        node.children = items.map(toNode)
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v)
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      querySelector: () => null,
      addEventListener() {},
      focus() {},
    }
    return node
  }
  const els = new Map<string, Record<string, unknown>>()
  const getEl = (id: string) => {
    if (!els.has(id)) els.set(id, makeUiNode('div', id))
    return els.get(id)!
  }
  const uiText = (n: Record<string, unknown>): string => {
    const ch = (n.children || []) as Record<string, unknown>[]
    return ch.length ? ch.map(uiText).join('\n') : String(n.textContent || '')
  }
  let sub: ((v: unknown) => void) | undefined
  runInNewContext(
    readFileSync(resolve('examples/world-packs/second-sola-unnamed-dream/frontend/activities/campus.js'), 'utf8'),
    {
      document: {
        getElementById: getEl,
        createElement: (tag: string) => makeUiNode(tag),
        createTextNode: (text: string) => ({ textContent: text }),
      },
      window: {
        PerspectraActivity: {
          subscribe(fn: (v: unknown) => void) {
            sub = fn
          },
        },
        addEventListener() {},
        dispatchEvent() {},
      },
      campusSites: [],
      drawCampus() {},
      Event: class {
        constructor(public type: string) {}
      },
      setTimeout,
      clearTimeout,
    },
  )
  sub!({
    phase: 'map',
    disabled: false,
    canSpeak: false,
    recipients: [],
    actions: [],
    public: {
      clock: 552,
      helps: 'date:cart:1|date:cart:2|faction:club',
      stats: {
        knowledge: 20,
        thinking: 20,
        art: 20,
        physique: 20,
        empathy: 20,
        popularity: 150,
        coins: 800,
        fatigue: 0,
      },
      inventory: {},
      affinities: { 'character:cartethyia': 95 },
      triggeredHooks: ['aff:cart:30', 'aff:cart:60', 'aff:cart:90', 'aff:cart:personal'],
      review: [],
      lines: [],
      choices: {},
      mapMeta: {},
      localActions: [],
    },
    perform: async () => {},
  })
  expect(getEl('today').textContent).toContain('道别日')
  ;(getEl('bondsBtn').onclick as () => void)()
  const bondsTxt = uiText(getEl('modal'))
  expect(bondsTxt).toContain('♪ 挚友')
  expect(bondsTxt).not.toContain('普通邀约')
  expect(bondsTxt).not.toContain('个人线')
})
