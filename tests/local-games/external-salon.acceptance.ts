import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { WorldStore } from '@perspectra/core/store'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { HostCapabilities } from '../../apps/host/src/host-capabilities.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'

const player = 'character:player',
  guest = 'character:companion',
  friend = 'character:friend'
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function openSalon() {
  const root = mkdtempSync(join(tmpdir(), 'external-salon-test-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const context = new Context()
  cleanup.push(async () => {
    await context.fiber.dispose()
  })
  const catalog = new HostCapabilities(context)
  const plugin = await import(pathToFileURL(resolve('examples/host-plugins/external-salon.mjs')).href)
  await context.plugin(plugin.default)
  const model = await startDecisionStub()
  cleanup.push(() => model.close())
  const runtime = await WorldHostRuntime.create({
    packPath: resolve('examples/world-packs/external-salon'),
    dataDirectory: root,
    capabilities: catalog,
    models: model.models,
    timeoutMs: 5000,
  })
  cleanup.push(() => runtime.close())
  const options = async () => projectPlayerView(await runtime.state()).actions
  const choice = async (label: string) => {
    const actions = await options()
    const row = actions.find(a => a.label === label)
    expect(row, label + ' / ' + actions.map(a => a.label).join(',')).toBeDefined()
    return row!.action
  }
  function sources(id: string) {
    const store = new WorldStore(join(runtime.dataDirectory, 'world.sqlite'))
    const memory = new AuthorizedSourceStore(join(runtime.dataDirectory, 'memory.sqlite'), store)
    try {
      const head = store.head(runtime.address).headSeq
      const character = brandId(id, 'CharacterId')
      memory.catchUp(runtime.address, character, head)
      return memory
        .sources(runtime.address, character, head)
        .map(source => source.text)
        .join('\n')
    } finally {
      memory.close()
      store.close()
    }
  }
  return {
    runtime,
    model,
    options,
    choice,
    sources,
    act: async (label: string) => runtime.perform(await choice(label)),
  }
}

it('keeps the subtitle player running after leaving and rechecks a previously offered control', async () => {
  const f = await openSalon()
  const oldPause = await f.choice('暂停字幕电台')
  await f.act('播放字幕电台')
  const move = async (locationId: string) => {
    const row = (await f.options()).find(a => a.kind === 'move' && a.action.parameters.locationId === locationId)
    expect(row).toBeDefined()
    await f.runtime.perform(row!.action)
  }
  await move('location:back-room')
  expect((await f.options()).some(a => a.label === '暂停字幕电台')).toBe(false)
  await expect(f.runtime.perform(oldPause)).rejects.toThrow()
  await delay(1100)
  await move('location:front-room')
  const prior = f.sources(player)
  await f.act('查看电台字幕')
  expect(f.sources(player).slice(prior.length)).toMatch(/播放中，第[1-9]\d*秒/)

  expect(f.sources(friend)).not.toContain('字幕《')
  await f.act('暂停字幕电台')
  expect(f.sources(player)).toContain('已暂停')
  expect(f.runtime.supportsHistoryRestore()).toBe(false)
}, 90_000)

it('schedules the external next seat, reads private cards, settles and captures seat-scoped Sources', async () => {
  const f = await openSalon()
  const start = () =>
    f.runtime.activityAction({
      activityKey: 'cards',
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: crypto.randomUUID(),
    })
  await start()
  await f.act('请牌桌发牌')
  await f.act('查看自己的两张底牌')
  const playerHand = /底牌是左\d+、右\d+/.exec(f.sources(player))![0]
  let guestHand = '',
    opportunities = 0
  const requests: { actor: string; view: string }[] = []
  f.model.decide = (actor, input) => {
    const view = JSON.stringify(input)
    requests.push({ actor, view })
    if (actor !== guest) return { decision: 'abstain' }
    const seen = /底牌是左\d+、右\d+/.exec(view)
    if (seen) guestHand = seen[0]
    if (!view.includes('status:salon-left') || input.canPerform === false) return { decision: 'abstain' }
    opportunities++
    return {
      decision: 'perform',
      actionType: 'interact',
      parameters: {
        bindingId: 'status',
        targetRef: { kind: 'character', id: guest },
        definitionRef: { id: guestHand ? 'status:salon-left' : 'status:salon-hand', version: 1 },
        arguments: {},
      },
    } as WorldJsonObject
  }
  await f.act('暗放右边的牌')
  expect((await f.runtime.state()).activity?.game).toMatchObject({ active: false, phase: 'finished' })
  expect(opportunities).toBeGreaterThanOrEqual(2)
  expect(guestHand).not.toBe('')
  await f.runtime.submit(
    '/act speak ' + JSON.stringify({ text: '旁观者，一起喝杯茶吗？', scope: 'direct', addresseeIds: [friend] }),
  )
  expect(requests.some(request => request.actor === friend)).toBe(true)
  for (const { actor, view } of requests) {
    expect(view).not.toContain(playerHand)
    if (actor !== guest) expect(view).not.toContain(guestHand)
  }
  expect(f.sources(guest)).toContain(guestHand)
  expect(f.sources(player)).not.toContain(guestHand)
  expect(f.sources(friend)).not.toContain('底牌是左')
  for (const actor of [player, guest]) expect(f.sources(actor)).toContain('赢了本局')
  expect(f.sources(friend)).not.toContain('赢了本局')
  await start()
  await f.act('请牌桌发牌')
  expect((await f.options()).some(a => a.label === '暗放左边的牌')).toBe(true)
}, 120_000)
