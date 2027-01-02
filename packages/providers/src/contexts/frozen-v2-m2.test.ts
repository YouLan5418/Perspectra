import { expect, it } from 'vitest'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { worldQueryDeclarations } from '../../../../apps/host/src/runtime/character-world-queries.ts'
import { prepareToolCall } from '../chat/character-turn-call.ts'
import { estimateRequestTokens } from '../chat/request-inspector.ts'
import { ChoiceSequence } from '../chat/tool-catalog.ts'
import { FrozenContext } from './frozen.ts'

const actor = 'town-npc'
const character = { characterId: actor }
const turnQueries = Object.entries(worldQueryDeclarations).map(([name, declaration]) => ({ name, ...declaration }))

function windowFor(limit = 20000) {
  const sources: ContextSourceRef[] = []
  const frozen = new FrozenContext({
    softLimitTokens: limit,
    read: () => ({
      scope: actor,
      sources: [...sources],
      activeHabits: [],
      activeSentinels: [],
      changes: [],
      valid: () => true,
      invalidated: false,
    }),
  })
  return (through: number, local: WorldJsonObject, texts = ['经历-' + through]) => {
    const seqs = texts.map((_, index) => through - texts.length + index + 1)
    const history = texts.map(text => ({ kind: 'observed', content: { content: { text } } }))
    for (const sourceSeq of seqs) sources.push({ sourceSeq } as ContextSourceRef)
    const context = { character, history, locationId: 'town', turnQueries, ...local }
    const messages = [
      { role: 'system', content: 'rules' },
      { role: 'user', content: '' },
    ]
    const plan = frozen.prepare(messages, { input: { context }, sections: [] }, 1, actor, through, seqs, turnQueries)
    const frame = plan.preflight({ messages: plan.initial.messages, tools: turnQueries })
    expect(frame.segments.requestTokens).toBe(
      estimateRequestTokens(JSON.stringify({ messages: frame.messages, tools: turnQueries })),
    )
    frame.commit()
    return { wire: frame.messages[1]!.content, context: frame.rendered.input.context, segments: frame.segments }
  }
}

const town = (open: boolean, value: string) => ({
  items: { current: [{ entityId: 'box', access: { open, transparent: false } }], lastObserved: [] },
  knownComponents: [{ target: { kind: 'location', id: 'town' }, key: 'weather', value }],
})

it('远方变更只推进前缀，城镇角色的本地投影仍可复用到新增经历之前', () => {
  const send = windowFor()
  const first = send(1, town(false, '晴'))
  // 远处开箱和组件变更不进入该角色的授权投影，只有下一次本地观察进入经历。
  const later = send(4, town(false, '晴'))
  expect(later.segments).toMatchObject({ rotation: 'append', epoch: 1, baselineSeq: 1 })
  expect(later.wire.startsWith(first.wire.split('可用查询')[0]!)).toBe(true)
  expect(later.wire).toMatch(/已知对象与地点属性.*晴.*box.*经历-4/s)
})

it.each(['container', 'component'])('现场变化立即停止复用旧处境（%s）', change => {
  const send = windowFor()
  send(1, town(false, '晴'))
  const local = change === 'container' ? town(true, '晴') : town(false, '雨')
  const later = send(2, local)
  expect(later.wire).toMatch(/经历-2.*已知对象与地点属性.*box/s)
  if (change === 'container') {
    expect(later.wire).toContain('"open":true')
    expect(later.wire).not.toContain('"open":false')
  } else {
    expect(later.wire).toContain('雨')
    expect(later.wire).not.toContain('晴')
  }
})

const inventory = {
  current: [
    ...Array.from({ length: 100 }, (_, i) => ({ entityId: 'paper-' + i, kind: '纸张'.repeat(20) })),
    { entityId: 'box', access: { open: true, transparent: false } },
    { entityId: 'key', holderId: actor },
  ],
  lastObserved: Array.from({ length: 60 }, (_, i) => ({ entityId: 'old-' + i })),
}

it('预算先压缩动态物品，末尾的直接持有物、容器和历史均保留', () => {
  const result = windowFor(1250)(2, { items: inventory }, ['早期回忆'.repeat(30), '新近见闻'])
  expect(result.segments.requestTokens).toBeLessThanOrEqual(1250)
  expect(result.context.history).toHaveLength(2)
  expect(result.wire).toMatch(/早期回忆.*新近见闻.*key.*box.*截断.*inspect_container/s)
  expect(result.wire).not.toMatch(/paper-99|old-59/)
  expect(inventory.current).toHaveLength(102)
  expect(inventory.lastObserved).toHaveLength(60)
})

it('物品精简后仍超限才裁剪历史，历史重建不会重新放回完整物品表', () => {
  const result = windowFor(1250)(2, { items: inventory }, ['旧'.repeat(3000), '最新'])
  expect(result.segments.requestTokens).toBeLessThanOrEqual(1250)
  expect(result.context.history).toHaveLength(1)
  expect(result.wire).toMatch(/最新.*key.*截断/s)
  expect(result.wire).not.toMatch(/旧旧|paper-99|old-59/)
})

it('连续两次超量清单仍先保留已冻结的授权经历和相同的场景前缀', () => {
  const send = windowFor(1250)
  const first = send(1, { items: inventory })
  const second = send(2, { items: inventory })
  expect(second.context.history).toHaveLength(2)
  expect(second.segments).toMatchObject({ rotation: 'append', epoch: 1 })
  expect(second.wire.startsWith(first.wire.split('可用查询')[0]!)).toBe(true)
})

it('动态实体增减只改变 S4 编号绑定，S0 原生检视工具定义保持一致', () => {
  const sequence = new ChoiceSequence()
  const prepare = (ids: string[]) =>
    prepareToolCall(
      {
        continuation: false,
        toolProtocolMode: 'native_multi',
        context: {
          character,
          turnQueries,
          items: { current: ids.map(entityId => ({ entityId })), lastObserved: [] },
          affordances: [
            {
              actionType: 'interact',
              interactions: ids.map(id => ({
                label: '拿取',
                bindingId: 'take-' + id,
                definitionRef: { id: 'take', version: 1 },
                targetRef: { kind: 'entity', id },
                arguments: {},
              })),
            },
          ],
        },
      },
      sequence,
    )
  const first = prepare(['dynamic-a'])
  const expanded = prepare(['dynamic-a', 'dynamic-b'])
  const closed = prepare(['dynamic-b'])
  expect(first.tools).toEqual(expect.arrayContaining(turnQueries))
  expect(expanded.tools).toEqual(first.tools)
  expect(closed.tools).toEqual(first.tools)
  expect(JSON.stringify(first.tools)).not.toContain('dynamic-')
  expect(Object.keys(first.catalog!.bindings!)).toEqual(['1'])
  expect(Object.keys(expanded.catalog!.bindings!)).toEqual(['1', '2'])
  expect(Object.keys(closed.catalog!.bindings!)).toEqual(['2'])
})
