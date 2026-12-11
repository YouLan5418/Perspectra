import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { committedStatusTruth } from '@perspectra/core'
import { currentEntityState } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { brandId, isJsonObject } from '@perspectra/sdk/contracts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { startDirectorPhase2Lab } from '../../examples/runtime-creation/phase2-demo.ts'
import { greenhouseKeyItem, greenhouseNpc } from '../../examples/runtime-creation/greenhouse.ts'
import {
  front,
  greenhousePhase3Batch,
  makeGreenhousePhase3Pack,
  openingLine,
  scenes,
  seedTag,
} from '../../examples/runtime-creation/greenhouse-festival.ts'
import { carrierClient } from '../support/carrier-client.ts'

type Lab = Awaited<ReturnType<typeof startDirectorPhase2Lab>>
const player = 'character:player'
const friend = 'character:friend'
const pointIds = [
  'greenhouse-opening-record',
  'greenhouse-key-witnessed',
  'greenhouse-water-restored',
  'greenhouse-seed-exchange',
  'greenhouse-festival-award',
]
const stepsBeforeTrade = [
  '前往 旧温室',
  '开始 园艺值班簿',
  '阅读线索',
  '快进到两天后的深夜',
  '前往 后室',
  '找出水阀钥匙',
  '前往 旧温室',
  '开始 物证登记',
  '核对随身物证',
  '开始 温室委托',
  '抽取候选',
  '接受委托',
  '交付委托',
  '离开',
  '前往 前室',
]
const stepsTrade = ['开始 前室兑换', '交还物件并兑换', '前往 旧温室', '开始 温室里程碑', '领取里程碑']
function call(origin: string, token: string, endpoint: string, body?: object) {
  return fetch(origin + endpoint, {
    headers: { 'x-playtest-token': token, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
}
function actions(lab: Pick<Lab, 'playerOrigin' | 'token' | 'frontend'>) {
  const view = () => lab.frontend.view()
  return {
    view,
    async send(optionId: string, args?: object) {
      return call(lab.playerOrigin, lab.token, '/frontend-api/v1/action', {
        actionId: randomUUID(),
        requestId: randomUUID(),
        operation: 'perform',
        payload: { optionId, ...(args ? { arguments: args } : {}) },
      })
    },
    async step(label: string, args?: object) {
      const options = (await view()).actions
      const choice = options.find(option => option.label === label)
      expect(choice, options.map(o => o.label).join(' / ')).toBeDefined()
      const response = await this.send(choice!.id, args)
      expect(response.ok, label + ': ' + (await response.text()).slice(0, 350)).toBe(true)
      return choice!.id
    },
    async no(label: string) {
      expect(
        (await view()).actions.some(a => a.label === label),
        label,
      ).toBe(false)
    },
  }
}
function hostReview(lab: Lab, operation: string, body: object) {
  return fetch(lab.review.origin + '/review/v1/' + operation, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + lab.ownerToken, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
async function publish(lab: Lab, proposal: object) {
  const drafted = await hostReview(lab, 'prepare', { proposal })
  const draft = await drafted.json()
  expect(drafted.ok, JSON.stringify(draft)).toBe(true)
  const committed = await hostReview(lab, 'confirm', { ticket: draft.ticket })
  const result = await committed.json()
  expect(committed.ok, JSON.stringify(result)).toBe(true)
  expect(result.status).toBe('loaded')
  return result
}
function read<T>(data: string, work: (store: WorldStore) => T): T {
  const store = new WorldStore(join(data, 'world.sqlite'))
  try {
    return work(store)
  } finally {
    store.close()
  }
}
const resultPoint = (data: unknown) => {
  if (
    !isJsonObject(data) ||
    !isJsonObject(data.state) ||
    !isJsonObject(data.state.game) ||
    !isJsonObject(data.state.game.internal) ||
    !isJsonObject(data.state.game.internal.directorResult)
  )
    return
  return data.state.game.internal.directorResult.point
}
async function mounted(dataDirectory: string, lab: Lab) {
  const runtime = await WorldHostRuntime.create({ ...lab.options, dataDirectory })
  const frontend = new FrontendActions(runtime)
  const server = createHostServer(runtime, lab.token, undefined, undefined, { frontendActions: frontend })
  const playerOrigin = 'http://127.0.0.1:' + (await listenOnSafePort(server))
  return {
    runtime,
    frontend,
    playerOrigin,
    token: lab.token,
    async close() {
      server.closeAllConnections()
      await new Promise<void>(done => server.close(() => done()))
      await runtime.close()
    },
  }
}

it('rejects invalid reference order, template mismatches and extra fields atomically; exact receipt survives remount', async () => {
  const lab = await startDirectorPhase2Lab(undefined, makeGreenhousePhase3Pack)
  try {
    const old = (await carrierClient(lab.grant, lab.carrierToken))!
    await old.wait('view.snapshot')
    const begin = read(lab.options.dataDirectory, db => db.head(lab.runtime.address))
    const ops = greenhousePhase3Batch.operations
    for (const illegal of [
      [...ops.slice(0, 3), ops[4], ops[3], ...ops.slice(5)],
      [...ops.slice(0, 6), { ...scenes[2], after: ['director-greenhouse-quest', 'director-key-witness'] }, ops[7]],
      [...ops.slice(0, 7), { ...scenes[3], locationId: front }],
      [...ops.slice(0, 7), { ...scenes[3], text: '不能由提案改写作者演出' }],
      [...ops.slice(0, 7), { ...scenes[3], template: 'scripted-scene/v999' }],
    ]) {
      expect(
        (await hostReview(lab, 'prepare', { proposal: { ...greenhousePhase3Batch, operations: illegal } })).status,
      ).toBe(409)
      expect(read(lab.options.dataDirectory, db => db.head(lab.runtime.address))).toEqual(begin)
    }
    expect(read(lab.options.dataDirectory, db => db.runtimeContent(lab.runtime.address))).toEqual([])
    await actions(lab).no('前往 旧温室')
    const receipts = await publish(lab, greenhousePhase3Batch)
    const repeat = await (await hostReview(lab, 'prepare', { proposal: greenhousePhase3Batch })).json()
    expect(repeat.result).toEqual(receipts)
    expect(
      (await hostReview(lab, 'prepare', { proposal: { ...greenhousePhase3Batch, operations: ops.slice(0, 3) } }))
        .status,
    ).toBe(409)
    await old.close
    const next = (await carrierClient(lab.grant, lab.carrierToken))!
    expect(JSON.stringify((await next.wait('view.snapshot')).view)).toContain('前往 旧温室')
    expect(next.frames.some(row => String(row.type).startsWith('presentation.'))).toBe(false)
  } finally {
    await lab.close()
  }
}, 60_000)

it('plays the composed festival through player HTTP, with real custody, private delivery, sibling independence and no duplicate reward', async () => {
  const lab = await startDirectorPhase2Lab(undefined, makeGreenhousePhase3Pack)
  let reopened: Awaited<ReturnType<typeof mounted>> | undefined,
    sibling: Awaited<ReturnType<typeof mounted>> | undefined
  try {
    const opts = greenhousePhase3Batch.operations
    const base = { ...greenhousePhase3Batch, id: 'festival-opening-pack', operations: opts.slice(0, 6) }
    const follow = { ...greenhousePhase3Batch, id: 'festival-redeem-pack', operations: opts.slice(6) }
    await publish(lab, base)
    await publish(lab, follow)
    const play = actions(lab)
    await play.no('开始 前室兑换')
    await play.step(stepsBeforeTrade[0]!)
    await play.no('开始 物证登记')
    await play.no('开始 温室委托')
    await play.step('开始 园艺值班簿')
    await play.step('离开（不结算）')
    expect((await play.view()).history.some(row => row.text.includes(openingLine))).toBe(false)
    for (const label of stepsBeforeTrade.slice(1)) await play.step(label)
    await play.step('开始 前室兑换')
    await play.step('离开（不结算）')
    function verifyBefore(archive: string, runtime: typeof lab.runtime) {
      return read(archive, db => {
        const facts = db.readEvents(runtime.address)
        const truth = committedStatusTruth(facts).public
        expect(truth).toMatchObject({
          day: 3,
          'festival-read': true,
          'festival-verified': true,
          'greenhouse-unlocked': true,
          'garden-stamps': 1,
          'festival-traded': false,
          'festival-earned': false,
          'festival-badges': 0,
        })
        expect(currentEntityState(facts, greenhouseKeyItem)?.holderId).toBe(player)
        expect(currentEntityState(facts, seedTag)).toMatchObject({ holderId: null, locationId: front })
      })
    }
    verifyBefore(lab.options.dataDirectory, lab.runtime)
    const before = await lab.runtime.saveNode('兑换之前')
    let awardOld: string | undefined
    for (const label of stepsTrade) awardOld = await play.step(label)
    function verifyAfter(archive: string, runtime: typeof lab.runtime) {
      return read(archive, db => {
        const facts = db.readEvents(runtime.address)
        expect(committedStatusTruth(facts).public).toMatchObject({
          'festival-traded': true,
          'festival-earned': true,
          'festival-badges': 1,
          'garden-stamps': 1,
        })
        expect(currentEntityState(facts, greenhouseKeyItem)).toMatchObject({ holderId: null, locationId: front })
        expect(currentEntityState(facts, seedTag)?.holderId).toBe(player)
        const settled = facts.filter(
          row =>
            row.eventType === 'activity.updated' &&
            typeof resultPoint(row.data) === 'string' &&
            isJsonObject(row.data) &&
            (row.data.operation === 'complete' || row.data.operation === 'claim'),
        )
        expect(settled.map(row => resultPoint(row.data))).toEqual(pointIds)
        const trade = facts.filter(
          row => row.transactionId === settled.find(row => resultPoint(row.data) === pointIds[3])!.transactionId,
        )
        expect(trade.filter(row => row.eventType === 'entity.transferred')).toHaveLength(2)
        expect(trade.filter(row => row.eventType === 'status.updated')).toHaveLength(1)
        const memory = new AuthorizedSourceStore(join(archive, 'memory.sqlite'), db)
        try {
          const known = (actor: string) =>
            JSON.stringify(memory.sources(runtime.address, brandId(actor, 'CharacterId'), facts.at(-1)!.seq))
          expect(known(greenhouseNpc)).toContain(openingLine)
          expect(known(friend)).not.toContain(openingLine)
          expect(known(friend)).not.toContain('从陈列台取走种子牌')
          expect(known(greenhouseNpc)).not.toContain('发放一枚夏日祭徽章')
        } finally {
          memory.close()
        }
      })
    }
    verifyAfter(lab.options.dataDirectory, lab.runtime)
    await lab.runtime.close()
    reopened = await mounted(lab.options.dataDirectory, lab)
    const recovered = actions(reopened)
    await recovered.no('开始 温室里程碑')
    expect((await recovered.send(awardOld!)).status).toBe(400)
    await recovered.step('快进到两天后的深夜')
    verifyAfter(lab.options.dataDirectory, reopened.runtime)
    const fork = join(lab.root, 'before-trade')
    restoreStoryNode(lab.options.dataDirectory, before.id, fork, before.packHash)
    sibling = await mounted(fork, lab)
    verifyBefore(fork, sibling.runtime)
    for (const label of stepsTrade) await actions(sibling).step(label)
    verifyAfter(fork, sibling.runtime)
    verifyAfter(lab.options.dataDirectory, reopened.runtime)
  } finally {
    await sibling?.close()
    await reopened?.close()
    await lab.close()
  }
}, 120_000)

it('does not interpret a bare author flag as a played scene and does not pay again after an existing reward flag is reset', async () => {
  const lab = await startDirectorPhase2Lab(undefined, path => makeGreenhousePhase3Pack(path, true))
  try {
    await publish(lab, greenhousePhase3Batch)
    const play = actions(lab)
    await play.step('前往 后室')
    await play.step('找出水阀钥匙')
    await play.step('前往 旧温室')
    const flag = (key: string, value: boolean) => play.step('测试作者旗标', { key, value })
    await flag('festival-read', true)
    await play.no('开始 物证登记')
    await flag('festival-read', false)
    for (const label of [
      '开始 园艺值班簿',
      '阅读线索',
      '快进到两天后的深夜',
      '开始 物证登记',
      '核对随身物证',
      '开始 温室委托',
      '抽取候选',
      '接受委托',
      '交付委托',
      '离开',
      '前往 前室',
      ...stepsTrade,
    ])
      await play.step(label)
    await flag('festival-earned', false)
    await play.no('开始 温室里程碑')
    expect((await play.view()).statusBar?.find(row => row.key === 'festival-badges')?.value).toBe(1)
  } finally {
    await lab.close()
  }
}, 100_000)
