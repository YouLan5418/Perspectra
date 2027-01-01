import { useModelInput } from '../support/decision-inputs.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { currentLocation } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

const inputFromWire = useModelInput()

const player = 'character:player'
const roccia = 'character:roccia'
const ciaccona = 'character:ciaccona'
const close: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of close.splice(0).reverse()) await fn()
})

function card(verb: string, plan: string, revision: number) {
  return {
    decision: 'perform',
    actionType: 'interact',
    parameters: {
      targetRef: { kind: 'character', id: player },
      bindingId: 'gameplay',
      definitionRef: { id: 'weekend:request', version: 1 },
      arguments: { verb, plan, revision, text: '蓝封套留给你试听。' },
    },
  }
}
async function campus() {
  const answers: (() => Promise<WorldJsonObject> | WorldJsonObject)[] = []
  const radioAnswers: typeof answers = []
  const provider = await startFakeProvider('openai', async call => {
    const input = inputFromWire(call.body)
    const actor = input.context?.character?.characterId
    const queue = actor === roccia ? answers : actor === ciaccona ? radioAnswers : undefined
    const answer = input.continuation ? undefined : queue?.shift()
    return { tool: answer ? await answer() : { decision: 'abstain' } }
  })
  close.push(() => provider.close())
  const root = mkdtempSync(join(tmpdir(), 'second-sola-'))
  const core = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-weekend'),
    dataDirectory: root,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  close.push(async () => {
    await core.close()
    rmSync(root, { recursive: true, force: true })
  })
  const view = async () => projectPlayerView(await core.state())
  const act = async (prefix: string) => {
    const option = (await view()).actions.find(a => a.label.startsWith(prefix))
    expect(option, prefix).toBeDefined()
    return core.perform(option!.action)
  }
  const events = () => {
    const store = new WorldStore(join(root, 'world.sqlite'))
    try {
      return store.readEvents(core.address)
    } finally {
      store.close()
    }
  }
  const panel = async () => JSON.stringify((await view()).panels)
  return { answers, radioAnswers, act, events, core, view, panel }
}
async function weekend() {
  const game = await campus()
  await game.act('到第一周周三')
  await game.act('到周五末节课')
  return game
}

it('洛可可跨场景发邀约，玩家改期，只有新约进入日历，实际同场后才记为见面', async () => {
  const game = await weekend()
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  game.answers.push(async () => {
    started.resolve()
    await release.promise
    return card('propose', 'market', 0)
  })
  const ringing = game.act('收好书包')
  try {
    await Promise.race([
      started.promise,
      ringing.then(() => {
        throw Error('没有唤起洛可可')
      }),
    ])
    expect(await game.core.state()).toMatchObject({ busy: true, canInterrupt: false })
  } finally {
    release.resolve()
    await ringing
  }
  expect(await game.panel()).toContain('待答复')
  const direct = game
    .events()
    .find(e => e.eventType === 'character.speak' && JSON.stringify(e.data).includes('蓝封套留给你试听'))!
  expect(direct.data).toMatchObject({ characterId: roccia, addresseeIds: [player], scope: 'direct', medium: '短信' })
  expect(
    game
      .events()
      .some(
        e =>
          e.transactionId === direct.transactionId &&
          e.eventType === 'status.updated' &&
          JSON.stringify(e.data).includes('pending'),
      ),
  ).toBe(true)
  const offer = (await game.view()).actions.find(a => a.label.startsWith('同意'))!
  expect(offer.messageAttachment).toBe(true)
  game.answers.push(() => card('accept', 'shop', 2))
  await game.act('改约')
  expect(await game.panel()).toContain('双方已确认')
  expect(await game.panel()).not.toContain('旧货集市')
  const sent = game.events().filter(e => e.eventType === 'character.speak').length
  await game.core.perform(offer.action)
  expect(game.events().filter(e => e.eventType === 'character.speak')).toHaveLength(sent)
  expect(await game.panel()).toContain('周六下午 · 学院商店')
  await game.act('回去休息')
  expect(currentLocation(game.events(), roccia)).toBe('location:rehearsal')
  game.answers.push(() => ({ decision: 'perform', actionType: 'move', parameters: { locationId: 'location:shop' } }))
  await game.act('吃过午饭')
  expect(currentLocation(game.events(), roccia)).toBe('location:shop')
  expect(await game.panel()).not.toContain('见面了')
  await game.act('前往 学院商店')
  expect(await game.panel()).toContain('见面了')
  const observations = game
    .events()
    .filter(e => e.eventType === 'observation.upsert')
    .map(e => (e.data as WorldJsonObject).value as WorldJsonObject)
  expect(observations.filter(v => v.observerId === 'character:changli').map(v => JSON.stringify(v))).not.toEqual(
    expect.arrayContaining([expect.stringContaining('蓝封套留给你试听')]),
  )
  expect(observations.some(v => v.observerId === player && JSON.stringify(v).includes('蓝封套留给你试听'))).toBe(true)
})

it('洛可可可以不邀约，文字承诺不会预订；玩家发卡后也可能被拒绝', async () => {
  const game = await weekend()
  await game.act('收好书包')
  expect(await game.panel()).toContain('周末日历空着')
  const invite = (await game.view()).actions.find(a => a.label.startsWith('邀约'))!
  await game.core.perform({
    ...invite.action,
    parameters: {
      ...invite.action.parameters,
      targetRef: { kind: 'character', id: 'character:changli' },
    },
  })
  expect(await game.panel()).toContain('周末日历空着')
  expect(game.events().some(e => e.eventType === 'character.speak')).toBe(false)
  await game.core.submit('/message ' + JSON.stringify({ recipientId: roccia, text: '那我们周六见。' }))
  expect(await game.panel()).toContain('周末日历空着')
  game.answers.push(() => card('decline', 'market', 1))
  await game.act('邀约 · 周六上午')
  expect(await game.panel()).toContain('这次没有约成')
  await game.act('回去休息')
  await game.act('前往 学院商店')
  expect(currentLocation(game.events(), player)).toBe('location:shop')
})

it('确认后两人留在不同的地方，时段结束仍然是错过', async () => {
  const game = await weekend()
  game.answers.push(() => card('propose', 'market', 0))
  await game.act('收好书包')
  await game.act('同意')
  await game.act('回去休息')
  await game.act('前往 旧货集市')
  await game.act('吃过午饭')
  expect(await game.panel()).toContain('没在约定地点碰面')
  expect(currentLocation(game.events(), roccia)).toBe('location:rehearsal')
})

it('开学可自由报到，招新后可以改点播稿，开放日节目使用最终的署名原文', async () => {
  const game = await campus()
  const labels = async () => (await game.view()).actions.map(a => a.label)
  expect(await game.panel()).toContain('第二周周五 · 校园开放日')
  expect(await labels()).not.toContain('前往 广播室')
  await game.act('翻开报到桌')
  expect((await game.view()).history.map(h => h.text).join('\n')).toContain('楼梯旁是学院商店')
  game.radioAnswers.push(() => ({
    decision: 'perform',
    actionType: 'move',
    parameters: { locationId: 'location:radio' },
  }))
  await game.act('到第一周周三')
  expect(await labels()).toContain('前往 广播室')
  expect(await labels()).not.toContain('前往 校园礼堂')
  await game.act('前往 广播室')
  game.radioAnswers.push(() => ({
    decision: 'perform',
    actionType: 'interact',
    parameters: {
      targetRef: { kind: 'character', id: ciaccona },
      bindingId: 'gameplay',
      definitionRef: { id: 'campus:dedicate', version: 1 },
      arguments: { text: '谱架翻页的声音' },
    },
  }))
  await game.core.submit('夏空，你也想给点播单留一句吗？')
  expect(await game.panel()).toContain('谱架翻页的声音')
  const post = (await game.view()).actions.find(a => a.label.startsWith('写一条'))!.action
  const send = (text: string) =>
    game.core.perform({
      ...post,
      parameters: { ...post.parameters, arguments: { text } },
    })
  await send('雨点落在谱架上')
  expect(await labels()).toContain('修改我的点播留言')
  await send('粉笔落进铁盒的声音')
  await game.act('前往 学院走廊')
  await send('离开广播室后的旧操作')
  expect(await game.panel()).toContain('粉笔落进铁盒的声音')
  expect(await game.panel()).not.toMatch(/雨点落在谱架上|离开广播室后的旧操作/)
  for (const label of [
    '到周五末节课',
    '收好书包',
    '回去休息',
    '吃过午饭',
    '收起日历',
    '过完周末',
    '到第二周周三',
    '到开放日中午',
  ])
    await game.act(label)
  await game.act('前往 校园礼堂')
  await game.act('试试礼堂的音效台')
  await game.act('到开放日下午')
  await game.act('前往 广播室')
  await send('截稿后的旧操作')
  await game.act('听开放日的点播专场')
  expect((await game.view()).history.some(h => h.text.includes('漂泊者 点播：粉笔落进铁盒的声音'))).toBe(true)
  expect((await game.view()).history.some(h => h.text.includes('夏空 点播：谱架翻页的声音'))).toBe(true)
  expect(await game.panel()).not.toContain('截稿后的旧操作')
  await game.act('前往 学院商店')
  await game.act('逛逛理事会')
  await game.act('过完开放日')
  expect(await game.panel()).toContain('开学两周结束')
  expect(await labels()).not.toContain('前往 校园礼堂')
})

it('周末的失约留在日历，第二周双方仍能另约，先到和后来会合分开记录', async () => {
  const game = await weekend()
  game.answers.push(() => card('propose', 'market', 0))
  await game.act('收好书包')
  await game.act('同意')
  for (const label of ['回去休息', '吃过午饭', '收起日历', '过完周末']) await game.act(label)
  const weekendHistory = '没在约定地点碰面'
  expect(await game.panel()).toContain(weekendHistory)
  game.answers.push(() => card('counter', 'radio', 1))
  await game.act('邀约 · 开放日中午')
  await game.act('到第二周周三')
  await game.act('同意 · 开放日下午')
  expect(await game.panel()).toContain('双方已确认')
  await game.act('到开放日中午')
  await game.act('前往 广播室')
  game.answers.push(() => ({ decision: 'perform', actionType: 'move', parameters: { locationId: 'location:radio' } }))
  await game.act('到开放日下午')
  expect(await game.panel()).toContain('见面了 · 开放日下午 · 广播室')
  expect(await game.panel()).toContain(weekendHistory)
})
