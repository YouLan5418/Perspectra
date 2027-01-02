import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId, type WorldEventDraft, type WorldJsonObject } from '@perspectra/sdk/contracts'
import * as kernel from '@perspectra/core/kernel'
import { CharacterRuntimeAvailabilityService, WorldStore, WriterLeaseService } from '@perspectra/core/store'
import {
  createCharacterRecallQueries,
  createCharacterWorldQueries,
} from '../../../../apps/host/src/runtime/character-recall-queries.ts'
import { basicInteractionPackage, frozenInteractionWorld } from '../../../../tests/fixtures/frozen-interaction-world.ts'
import { objectFact, objectPerception, worldFactIndex } from '../kernel/world-fact-index.ts'
import { CharacterTurn, type TurnQuery } from './character-turn.ts'
import { executeWorldRound } from './world-round-execution.ts'

const npc = brandId('character:npc', 'CharacterId')
const room = 'location:room'
const ground = { kind: 'location', id: room } as const
const box = 'box'
const inspect = (entityId: string) => ({ kind: 'query', tool: 'inspect_container', args: { entityId } })
const target = (targetKind: string, targetId: string) => ({
  kind: 'query',
  tool: 'inspect_target',
  args: { targetKind, targetId },
})
const empty = { status: 'accepted', value: { items: [] } }
const denied = { status: 'rejected', reason: 'query_failed' }

async function fixture(open = true, transparent = false) {
  const root = mkdtempSync(join(tmpdir(), 'read-step-'))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  const leases = new WriterLeaseService(path)
  const availability = new CharacterRuntimeAvailabilityService(path)
  onTestFinished(() => {
    vi.restoreAllMocks()
    availability.close()
    leases.close()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const world = frozenInteractionWorld()
  const { manifest } = world
  const { address } = manifest
  new kernel.WorldBootstrap(store, false, new kernel.FrozenInteractionRulebook([basicInteractionPackage])).activate(
    world,
  )
  store.takeControl(address)
  const input = { store, address, leases }
  const publish = (...events: WorldEventDraft[]) =>
    executeWorldRound({ ...input, owner: 'test:' + store.head(address).headSeq }, () => ({
      events,
      authority: { source: 'test' },
    }))
  const rows = [
    objectFact(box, '盒子', ground, { open, transparent }),
    objectFact('remote', '远处的箱子', { kind: 'location', id: 'location:next' }, { open: true, transparent: false }),
    objectFact('letter', '信件', { kind: 'entity', id: box }),
    objectFact('bag', '纸袋', { kind: 'entity', id: box }, { open: false, transparent: false }),
    objectFact('secret', '隐藏内容', { kind: 'entity', id: 'bag' }),
  ]
  await publish(
    ...rows.map(({ entityId, kind, parent, access }) => ({
      eventType: 'entity.created',
      eventVersion: 1,
      data: { entityId, templateId: 'fixture', kind, parent: { ...parent }, ...(access && { access: { ...access } }) },
    })),
  )
  // M1 尚未折叠新事件时，只补充测试对象，视野与可达性仍由真实内核计算。
  if (!worldFactIndex(store.readEventPrefix(address)).object(box)) {
    vi.spyOn(kernel, 'worldFactIndex').mockImplementation(events => {
      const facts = worldFactIndex(events)
      const objects = new Map(rows.map(row => [row.entityId, row]))
      if (events.some(event => event.eventType === 'entity.access-changed'))
        objects.set(box, objectFact(box, '盒子', ground, { open: false, transparent }))
      const object = (id: string) => objects.get(id) ?? facts.object(id)
      return {
        ...facts,
        object,
        objects: () => [...facts.objects(), ...objects.values()],
        ...objectPerception(object, facts.location),
      }
    })
  }
  const queries = new Map(createCharacterWorldQueries(store, address))
  const read = async (ops: WorldJsonObject[], between?: () => Promise<unknown>) => {
    const before = store.head(address)
    const settled = vi.fn()
    let receipts, next
    const turn = new CharacterTurn({
      ...input,
      availability,
      queries,
      rulebooks: kernel.createCoreRulebookRegistry({ interactionPackages: [basicInteractionPackage] }),
      allowUnrelatedCommits: true,
      batchEnabled: () => true,
      createDecisionHistory: () => ({ settle: settled }),
      decide: async () => ({ ops }),
      loop: {
        async run(a) {
          a.prepare({ canPerform: true, continuation: false })
          const submission = await a.submit(await a.decide())
          expect(submission).toMatchObject({ readStep: true, controlledAttempts: 0 })
          receipts = submission.receipts
          await between?.()
          next = a.prepare({ canPerform: true, continuation: true })
          return 'abstained'
        },
      },
    })
    const result = await turn.run(npc, { maxModelCalls: 2 })
    expect(result).toMatchObject({ status: 'abstained', calls: 1, controlledCommitted: false })
    expect(next).toMatchObject({ canPerform: true, context: { turnLimits: { worldActions: 1, readSteps: 1 } } })
    if (!between) expect(store.head(address)).toEqual(before)
    return { receipts, next, settled }
  }
  return { read, queries, publish, store, address, manifest }
}

it.each([
  [true, false],
  [false, true],
])('检视只读、只看直接子项，打开 %s，透明 %s', async (open, transparent) => {
  const { read } = await fixture(open, transparent)
  const { receipts, next } = await read([inspect(box), { ...inspect(box), args: { entityId: box, limit: 1 } }])
  expect(receipts).toMatchObject([
    {
      status: 'accepted',
      value: {
        items: [{ entityId: 'letter' }, { entityId: 'bag' }],
        open,
        transparent,
        reachable: open,
        ...(!open && { note: '容器透明但未打开，目前可见不可直接取用' }),
      },
    },
    { status: 'accepted', value: { items: [{ entityId: 'letter' }] } },
  ])
  expect(next).toMatchObject({ context: { operationReceipts: receipts } })
  expect(JSON.stringify(receipts)).not.toMatch(/secret|physicalProof|隐藏内容/)
})

it('关闭不透明、不可见、普通物品和不存在的容器返回同样的空命中', async () => {
  const { read } = await fixture(false)
  expect((await read([box, 'remote', 'entity:cup', 'missing'].map(inspect))).receipts).toEqual(Array(4).fill(empty))
})

it('独立拒绝伪造的可见性、容器几何、前缀和目标；普通查询不能用物理证明替代来源', async () => {
  const { read, queries } = await fixture()
  const forged: TurnQuery = {
    ...queries.get('inspect_container')!,
    async read({ asOfWorldSeq, args }) {
      return {
        value: { items: ['伪造内容'] },
        sourceRefs: [],
        physicalProof: {
          kind: 'visible-container',
          targetKind: 'entity',
          targetId: String(args.swap ?? args.entityId),
          asOfWorldSeq: args.stale ? asOfWorldSeq - 1 : asOfWorldSeq,
        },
      }
    },
  }
  queries.set('inspect_container', forged)
  const { trust: _trust, ...ordinary } = forged
  queries.set('recall_observations', ordinary)
  queries.set('no_proof', {
    ...forged,
    async read() {
      return { value: { items: ['伪造内容'] }, sourceRefs: [] }
    },
  })
  queries.set('inspect_target', {
    ...forged,
    async read({ asOfWorldSeq, args }) {
      return {
        value: { items: ['伪造内容'] },
        sourceRefs: [],
        physicalProof: {
          kind: 'known-component',
          targetKind: args.targetKind === 'location' ? 'location' : 'entity',
          targetId: String(args.targetId),
          asOfWorldSeq,
        },
      }
    },
  })
  const { receipts } = await read([
    inspect('remote'),
    inspect('bag'),
    inspect('entity:cup'),
    { ...inspect(box), args: { entityId: box, stale: true } },
    { ...inspect('remote'), args: { entityId: 'remote', swap: box } },
    { ...inspect(box), tool: 'recall_observations' },
    { ...inspect(box), tool: 'no_proof' },
    target('location', 'location:next'),
    target('entity', 'secret'),
  ])
  expect(receipts).toEqual(Array(9).fill(denied))
})

it('检视只读当前可见目标的本人最新揭示，不通过隐藏变化或其他角色的揭示刷新', async () => {
  const { read, publish, queries, store, address } = await fixture()
  const update = (id: string, value: string, observerId: string) => {
    const row = { target: { kind: id === room ? 'location' : 'entity', id }, key: 'state', value }
    return {
      eventType: 'component.updated',
      eventVersion: 1,
      data: {
        source: { kind: 'initial' },
        changes: [row],
        reveals: [{ ...row, observerId }],
      },
    }
  }
  await publish(
    update('letter', '旧值', npc),
    update('letter', '完好', npc),
    update('letter', '秘密', 'character:bob'),
    update('secret', '不可见', npc),
    update(room, '明亮', npc),
  )
  const ops = [
    target('entity', 'letter'),
    target('location', room),
    target('entity', 'secret'),
    target('location', 'location:next'),
    target('entity', 'entity:cup'),
  ]
  expect((await read(ops)).receipts).toEqual([
    { status: 'accepted', value: { items: [{ key: 'state', value: '完好' }] } },
    { status: 'accepted', value: { items: [{ key: 'state', value: '明亮' }] } },
    empty,
    empty,
    empty,
  ])
  const readKnownComponents = vi.fn(() => [{ key: 'state', value: '已确认' }])
  queries.set(
    'inspect_target',
    createCharacterWorldQueries(store, address, { readKnownComponents }).get('inspect_target')!,
  )
  expect((await read(ops.slice(1, 4))).receipts).toEqual([
    { status: 'accepted', value: { items: [{ key: 'state', value: '已确认' }] } },
    empty,
    empty,
  ])
  expect(readKnownComponents).toHaveBeenCalledTimes(1)
})

it('续步前关箱会清空旧回执和工具历史，重新准备当前候选', async () => {
  const { read, publish } = await fixture()
  const { next, settled } = await read([inspect(box)], () =>
    publish({
      eventType: 'entity.access-changed',
      eventVersion: 1,
      data: { entityId: box, fromOpen: true, toOpen: false },
    }),
  )
  expect(next).not.toHaveProperty('context.operationReceipts')
  expect(settled).toHaveBeenLastCalledWith([], true)
  expect((await read([inspect(box)])).receipts).toEqual([empty])
})

it('静态清单和玩法声明选择检视工具，默认召回集合不变', async () => {
  const { store, address, manifest } = await fixture()
  const defaults = ['recall_observations', 'recall_messages']
  expect([...createCharacterRecallQueries(store, address).keys()]).toEqual(defaults)
  expect([...createCharacterRecallQueries(store, address, { manifest }).keys()]).toEqual(defaults)
  const complex = createCharacterRecallQueries(store, address, {
    manifest: {
      entities: [],
      entityTemplates: [{ templateId: 'case', kind: 'box', access: { open: false, transparent: true } }],
    },
    gameplay: [{ components: [{ key: 'state' }] }],
  })
  expect([...complex.keys()]).toEqual([...defaults, 'inspect_container', 'inspect_target'])
})
