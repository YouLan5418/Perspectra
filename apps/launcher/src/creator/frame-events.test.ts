import { it, expect } from 'vitest'
import type { RunEvent, RunDelivery, RunFrame } from '@perspectra/sdk/debug'
import { routeEvent, routeCheck, receiptCheck } from './frame-events.ts'

const a = 'character:a',
  b = 'character:b'
const c = {
  characters: [
    { id: a, name: '小店主' },
    { id: b, name: '小店主' },
  ],
  locations: [
    { id: 'location:hall', name: '大厅' },
    { id: 'location:side', name: '侧厅' },
  ],
  items: [{ id: 'entity:key', name: '钥匙' }],
}
const at = { unit: 'frame', ordinal: 2 } as const
const record = {
  entityId: 'entity:key',
  fromHolderId: null,
  fromLocationId: 'location:hall',
  toHolderId: a,
  toLocationId: null,
}
const event: RunEvent = {
  actorId: b,
  eventType: 'entity.transferred',
  seq: 1,
  eventHash: 'h',
  detail: { availability: 'captured', value: { ...record, interactionId: 'temporary' } },
}
const hidden = { availability: 'truncated', reason: '太长' } as const
it('保留所有空端点、同名和重复次数，不复制瞬时交互号或未完整采集的事件', () => {
  const route = routeEvent(c, event)!
  expect(route.text).toBe('钥匙 · 大厅 → 小店主 · character:a')
  expect(route.match).toEqual(record)
  const check = routeCheck([event, { ...event, seq: 2 }, { ...event, actorId: a }], event, route.match, at)
  expect(check).toEqual({ kind: 'event', type: event.eventType, actorId: b, at, count: 2, match: record })
  expect(routeEvent(c, { ...event, detail: hidden })).toBeUndefined()
  expect(
    routeEvent(c, { ...event, detail: { availability: 'captured', value: { ...record, fromHolderId: b } } }),
  ).toBeUndefined()
  expect(routeCheck([event, { ...event, detail: hidden }], event, route.match, at)).toBeUndefined()
  expect(routeCheck([event], event, route.match, { unit: 'round' })).toBeUndefined()
  const move = {
    ...event,
    eventType: 'character.moved',
    detail: {
      availability: 'captured' as const,
      value: { characterId: a, fromLocationId: 'location:side', toLocationId: 'location:hall' },
    },
  }
  expect(routeEvent(c, move)?.text).toBe('小店主 · character:a · 侧厅 → 大厅')
})
it('仅从本步同一提交中该收件人的真实投递生成原文断言，不拿发布者或相同文字替代', () => {
  const step = { branch: 'main', stepId: 'one' },
    frame = { step, headSeq: 7 } as RunFrame
  const content = { eventNotice: '灯已熄灭。' }
  const seen: RunEvent = {
    ...event,
    eventType: 'observation.upsert',
    detail: { availability: 'captured', value: { value: { observerId: a, content } } },
  }
  const d: RunDelivery = {
    actorId: a,
    step,
    asOfWorldSeq: 7,
    source: 'observation',
    evidence: { availability: 'captured', value: content },
  }
  expect(receiptCheck(seen, frame, [d], at)).toEqual({
    kind: 'received',
    actorId: a,
    source: 'observation',
    text: content.eventNotice,
    present: true,
    at,
  })
  for (const mismatch of [
    { actorId: b },
    { asOfWorldSeq: 6 },
    { asOfWorldSeq: 8 },
    { step: { ...step, branch: 'branch' } },
    { step: { ...step, stepId: 'two' } },
    { source: 'authorized' as const },
    { evidence: hidden },
    { evidence: { availability: 'captured' as const, value: { resultDescription: content.eventNotice } } },
  ]) {
    expect(receiptCheck(seen, frame, [{ ...d, ...mismatch }], at)).toBeUndefined()
  }
  expect(receiptCheck(seen, frame, [d, { ...d, asOfWorldSeq: 6, evidence: hidden }], at)).toBeUndefined()
  expect(receiptCheck({ ...seen, detail: hidden }, frame, [d], at)).toBeUndefined()
  expect(receiptCheck(seen, frame, [d], { unit: 'round' })).toBeUndefined()
})
