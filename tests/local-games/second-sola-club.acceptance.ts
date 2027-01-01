import { useModelInput } from '../support/decision-inputs.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { messageParameters, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { playSettings } from '../../apps/host/src/play-settings.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

const inputFromWire = useModelInput()

const player = 'character:player'
const cart = 'character:cartethyia'
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

// Feed the real store view through the pack's renderer. Only its visible buttons have an authored order.
function shopButtons(view: ReturnType<typeof projectPlayerView>) {
  function element() {
    const children: { textContent: string }[] = []
    return {
      children,
      textContent: '',
      hidden: false,
      dataset: {},
      classList: { toggle() {} },
      addEventListener() {},
      onclick() {},
      append(...nodes: typeof children) {
        children.push(...nodes)
      },
      replaceChildren(...nodes: typeof children) {
        children.splice(0, children.length, ...nodes)
      },
    }
  }
  const elements = new Map<string, ReturnType<typeof element>>()
  function getElementById(id: string) {
    if (!elements.has(id)) elements.set(id, element())
    return elements.get(id)!
  }
  const script = readFileSync(resolve('examples/world-packs/second-sola-club/frontend/campus.js'), 'utf8')
  runInNewContext(script, {
    document: { getElementById, createElement: element },
    drawCampus() {},
    window: { Perspectra: { ready: Promise.resolve({}), subscribe: (fn: (event: unknown) => void) => fn({ view }) } },
  })
  const choices = getElementById('introActions')
  const passage = getElementById('currentPassage')
  const notebook = view.panels?.find(p => p.id.endsWith('/notebook'))
  if (notebook?.kind !== 'property-table') throw new Error('手帐缺失')
  const pages = notebook.properties.find(p => p.key === 'passages')!.value as { text: string }[]
  for (const _ of pages.at(-1)!.text.split('\n').slice(1)) passage.onclick()
  expect(choices.hidden).toBe(false)
  expect(getElementById('phoneBtn').hidden).toBe(true)
  return choices.children.map(button => button.textContent)
}

async function school() {
  const answers: WorldJsonObject[] = []
  const contexts: { text: string; actor: string }[] = []
  const provider = await startFakeProvider('openai', async call => {
    const input = inputFromWire(call.body)
    contexts.push({ text: call.userText, actor: input.context?.character?.characterId })
    const answer = !input.continuation && input.context?.character?.characterId === cart && answers.shift()
    return { tool: answer || { decision: 'abstain' } }
  })
  cleanup.push(() => provider.close())
  // Several simulated school days can pass between requests to this short-lived loopback server.
  const fetch = globalThis.fetch
  const connection = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if ((input instanceof Request ? input.url : String(input)) !== provider.endpoint) return fetch(input, init)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set('connection', 'close')
    return fetch(input, { ...init, headers })
  })
  cleanup.push(async () => connection.mockRestore())
  const root = mkdtempSync(join(tmpdir(), 'second-sola-club-'))
  const core = await createRoleplayCore({
    packPath: resolve('examples/world-packs/second-sola-club'),
    dataDirectory: root,
    models: fakeModels(provider.endpoint, 'openai', 'fixture'),
    timeoutMs: 5_000,
    playSettings: playSettings({ maximumWaves: 1, maximumCallsPerCharacter: 1, autonomyReactionWaves: 0 }),
  })
  cleanup.push(async () => {
    await core.close()
    rmSync(root, { recursive: true, force: true })
  })
  const view = async () => projectPlayerView(await core.state())
  const option = async (label: string) => {
    const item = (await view()).actions.find(a => a.label.startsWith(label))
    expect(item, label).toBeDefined()
    return item!.action
  }
  const act = async (label: string, args?: WorldJsonObject) => {
    const action = await option(label)
    return core.perform(
      args
        ? {
            ...action,
            parameters: {
              ...action.parameters,
              arguments: { ...args, ...(action.parameters.arguments as WorldJsonObject) },
            },
          }
        : action,
    )
  }
  const panel = async () => JSON.stringify((await view()).panels)
  const read = async (titles: string[]) => {
    for (const title of titles) {
      const current = await view()
      const notebook = current.panels?.find(p => p.id.endsWith('/notebook'))
      if (notebook?.kind !== 'property-table') throw new Error('手帐缺失')
      const passages = notebook.properties.find(p => p.key === 'passages')?.value as WorldJsonObject[]
      expect(passages.at(-1)?.title).toBe(title)
      if (title === '多出来的一杯咖啡') expect(current.scene?.locationName).toBe('学院教学楼')
      if (title === '学生证上的你') expect(current.scene?.locationName).toBe('学院校门')
      expect(current.actions.some(a => a.group === '傍晚活动' || a.kind === 'move')).toBe(false)
      const offers = current.actions.filter(a => a.group === '归乡序章')
      expect(offers.map(a => a.label)).toEqual(['继续'])
      await core.perform(offers[0]!.action)
    }
  }
  const readToShop = async () => {
    await read(['列车抵达终点', '一年份的钥匙', '火锅桌边的校长', '压在零钱下的便条'])
    const shop = await view()
    const offered = shop.actions.filter(a => a.group === '归乡序章')
    expect(offered).toHaveLength(2)
    expect(
      Object.fromEntries(
        offered.map(a => [String((a.action.parameters.arguments as WorldJsonObject).choice), a.label]),
      ),
    ).toEqual({ taste: '再来一瓶', pass: '一口就够了' })
    expect(shopButtons(shop)).toEqual(['再来一瓶', '一口就够了'])
  }
  const readToFreedom = async () => {
    await read([
      '店门外的乐声',
      '最右边的那把琴',
      '还没落笔的报名簿',
      '多出来的一杯咖啡',
      '被挡住的点餐台',
      '学生证上的你',
      '原来是同班同学',
      '第一遍放学铃',
    ])
    expect((await view()).scene?.locationName).toBe('阿布家')
    expect(await panel()).toContain('3月19日 周二 · 白天')
    expect((await view()).actions.some(a => a.group === '归乡序章')).toBe(false)
    expect(contexts).toHaveLength(0)
  }
  const go = async (place: string) => {
    if ((await view()).scene?.locationName !== place) await act('前往 ' + place)
  }
  // Walk the daily offers; settling the evening makes the next day's actions available.
  const morning = async (date: number) => {
    for (let step = 0; step < 50; step++) {
      const current = await view()
      const calendar = current.panels?.find(p => p.id.endsWith('/calendar'))
      const today = calendar?.kind === 'entry-list' && calendar.entries.find(e => e.id === 'today')?.title
      if (
        today &&
        (date === 32 ? today === '两周回顾' : today.startsWith('3月' + date + '日') && today.endsWith('白天'))
      )
        return
      const next =
        current.actions.find(a => a.group === '傍晚活动') ??
        current.actions.find(a => Object.hasOwn((a.action.parameters.arguments ?? {}) as WorldJsonObject, 'from'))
      expect(next, String(today)).toBeDefined()
      await core.perform(next!.action)
    }
    throw new Error('未能走到三月 ' + date + ' 日')
  }
  return { root, view, core, option, act, panel, go, morning, readToShop, readToFreedom, answers, contexts }
}

const move = (locationId: string) => ({ decision: 'perform', actionType: 'move', parameters: { locationId } })
const invitation = (verb: string, plan: string, revision: number) => ({
  decision: 'perform',
  actionType: 'interact',
  parameters: {
    targetRef: { kind: 'character', id: player },
    bindingId: 'gameplay',
    definitionRef: { id: 'club:invitation', version: 1 },
    arguments: { verb, plan, revision },
  },
})
const signForBand = {
  decision: 'perform',
  actionType: 'interact',
  parameters: {
    targetRef: { kind: 'character', id: cart },
    bindingId: 'gameplay',
    definitionRef: { id: 'club:band-signup', version: 1 },
    arguments: {},
  },
}

it('玩家报名后换合排场地，实际到场写下的起拍在开放日展出', async () => {
  const g = await school()
  expect((await g.view()).scene?.locationName).toBe('小镇终点站')
  expect(await g.panel()).toContain('3月15日 周五 · 白天')
  const atStart = (await g.view()).actions
  expect(atStart.some(a => a.kind === 'move')).toBe(false)
  expect(atStart.some(a => (a.action.parameters.definitionRef as WorldJsonObject)?.id === 'club:advance')).toBe(false)
  expect(atStart.some(a => a.action.parameters.bindingId === 'experiment:message')).toBe(false)
  const atStation = await g.core.perform({
    actionType: 'interact',
    parameters: messageParameters(cart, '列车刚刚进站。'),
  })
  expect(atStation.transcript.some(line => line.text.includes('列车刚刚进站'))).toBe(false)
  const store = new WorldStore(join(g.root, 'world.sqlite'))
  try {
    const events = store.readEvents(g.core.address)
    expect(events.findLast(e => e.eventType === 'action.resolved')?.data).toMatchObject({
      accepted: false,
      actorId: player,
      rejection: { code: 'READING_PROLOGUE' },
    })
    expect(events.some(e => e.eventType === 'character.speak')).toBe(false)
  } finally {
    store.close()
  }
  await g.readToShop()
  expect((await g.view()).scene?.locationName).toBe('学院商店')
  const declined = await g.option('一口就够了')
  await g.act('再来一瓶')
  await g.core.perform(declined)
  expect(await g.panel()).toContain('你把空杯子推回去')
  expect(await g.panel()).not.toContain('你赶紧用手盖住杯口')
  await g.readToFreedom()
  expect(await g.panel()).toContain('长离')
  expect(await g.panel()).toContain('菲比')
  await g.act('外出')
  await g.go('学院操场')
  expect(await g.panel()).toContain('一只旧接力棒')
  await g.go('中央广场')
  await g.go('学院操场')
  expect(await g.panel()).not.toContain('一只旧接力棒')
  const training = await g.option('日常锻炼')
  await g.core.perform(training)
  expect(await g.panel()).toContain('第一次越过终点')
  const receipt = await g.panel()
  await g.core.perform(training)
  expect(await g.panel()).toBe(receipt)
  expect((await g.view()).actions.some(a => a.label === '进入次日')).toBe(false)
  expect(receipt).toContain('3月20日 周三 · 白天')
  await g.act('去社团招新')
  g.answers.push(signForBand)
  await g.core.submit('卡提希娅，你想试试报名吗？')
  const inClub = g.contexts.find(row => row.actor === cart && row.text.includes('节拍拖慢'))?.text
  expect(inClub).toContain('大提琴手代班')
  expect(inClub).not.toMatch(/你把空杯子推回去|请洛可可添了一杯|还没落笔的报名簿/)
  expect(await g.panel()).toContain('卡提希娅已经签名')
  expect(await g.panel()).not.toContain('你已在招新簿上签名')
  await g.act('在社团联合的招新簿上签名')
  await g.act('把公开合排排在学院操场')
  expect(await g.panel()).toContain('学院操场，欢迎旁听')
  const undo = await g.option('把公开合排排在管弦乐排练室')
  await g.morning(25)
  await g.act('外出')
  await g.go('三年级教室')
  await g.act('在黑板上画一道')
  await g.morning(27)
  await g.act('去公开合排')
  expect((await g.view()).scene?.locationName).toBe('学院操场')
  await g.core.perform(undo)
  expect(await g.panel()).toContain('公开合排在学院操场')
  await g.go('三年级教室')
  expect((await g.view()).actions.some(a => a.label.includes('留一个起拍'))).toBe(false)
  await g.go('学院操场')
  expect((await g.view()).scene?.visibleCharacters).toContain('卡提希娅')
  await g.act('听一听合排的起拍')
  expect((await g.view()).history.some(h => h.text.includes('长哨'))).toBe(true)
  await g.act('在合排谱上留', { text: '长哨收住再等一拍。' })
  await g.act('修改我的起拍', { text: '脚跟点两下，一起进。' })
  const stale = await g.option('修改我的起拍')
  await g.morning(28)
  await g.act('外出')
  await g.core.perform({ ...stale, parameters: { ...stale.parameters, arguments: { text: '过期留言' } } })
  await g.go('校门外的归途')
  await g.act('停下来看看')
  expect((await g.view()).history.some(h => h.text.includes('一只黑猫'))).toBe(true)
  await g.morning(29)
  await g.act('参加校园开放日')
  await g.act('翻开社团开放日')
  const program = (await g.view()).history.find(h => h.text.includes('谱架上写着本次合排'))
  expect(program?.text).toContain('学院操场')
  expect(program?.text).toContain('脚跟点两下，一起进。')
  expect(program?.text).not.toContain('过期留言')
  await g.morning(32)
  expect(await g.panel()).toContain('告一段落')
}, 90_000)

it('旁听者也可收到私人邀约，改约需双方同意且到场后才记为见面', async () => {
  const g = await school()
  await g.readToShop()
  await g.act('一口就够了')
  expect(await g.panel()).toContain('你赶紧用手盖住杯口')
  await g.readToFreedom()
  expect(await g.panel()).not.toContain('你把空杯子推回去')
  expect((await g.view()).actions.some(a => a.label === '报名加入管弦乐社')).toBe(false)
  expect(await g.panel()).not.toContain('卡提希娅已经签名')
  await g.act('外出')
  await g.go('中央广场')
  await g.morning(22)
  g.answers.push(invitation('propose', 'museum', 0))
  await g.act('外出')
  expect(await g.panel()).toContain('待答复')
  const old = await g.option('同意 · 周六上午')
  g.answers.push(invitation('accept', 'game', 2))
  await g.act('改约 · 周六下午')
  await g.core.perform(old)
  expect(await g.panel()).toContain('双方已确认')
  await g.morning(23)
  expect(await g.panel()).toContain('3月23日 周六 · 白天')
  await g.go('小镇博物馆')
  await g.act('走到骑士展')
  g.answers.push(move('location:club'))
  await g.act('进入周六傍晚')
  expect(await g.panel()).not.toContain('见面了')
  await g.go('社团活动中心')
  expect(await g.panel()).toContain('见面了')
  await g.act('看看双人冒险游戏')
  await g.morning(27)
  await g.act('去公开合排')
  expect((await g.view()).scene?.locationName).toBe('管弦乐排练室')
  await g.act('听一听合排的起拍')
  g.answers.push(signForBand)
  await g.core.submit('卡提希娅，听完这次合排以后，你想报名吗？')
  expect(await g.panel()).toContain('卡提希娅已经签名')
  expect(await g.panel()).not.toContain('你已在招新簿上签名')
  await g.morning(29)
  await g.act('参加校园开放日')
  await g.act('翻开社团开放日')
  expect((await g.view()).history.some(h => h.text.includes('常用记号'))).toBe(true)
}, 90_000)
