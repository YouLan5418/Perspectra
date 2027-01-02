import { expect, it } from 'vitest'
import type { StoredWorldEvent, WorldEventDraft } from '@perspectra/sdk/contracts'
import { componentIndex, componentSlot, projectKnownComponents, type ComponentTarget } from './component-index.ts'
import { extendCommitted, withDrafts } from './event-read-scope.ts'

const entity = { kind: 'entity', id: 'x' } as const
const location = { kind: 'location', id: 'x' } as const
const key = 'temperature'
const definitions = new Map([[key, { label: '温度', alwaysKnown: true }]])
const update = (target: ComponentTarget, value: number, reveal = false): WorldEventDraft => ({
  eventType: 'component.updated',
  eventVersion: 1,
  data: {
    source: { kind: 'initial' },
    changes: [{ target, key, value }],
    reveals: reveal ? [{ observerId: 'p', target, key, value }] : [],
  },
})
const remove = { eventType: 'entity.removed', eventVersion: 1, data: { entityId: 'x', fromParent: location } }
const history = extendCommitted([], [update(entity, 1, true), update(location, 2)] as StoredWorldEvent[])
const entitySlot = componentSlot({ target: entity, key })
const locationSlot = componentSlot({ target: location, key })

it('按类型、目标和键稀疏寻址，忽略同名角色状态', () => {
  const state = componentIndex(
    withDrafts(history, [{ eventType: 'status.updated', data: { changes: [{ key, holderId: 'x', value: 10 }] } }]),
  )
  expect([...state.latest]).toEqual([
    ['entity\0x\0temperature', { value: 1, at: 0 }],
    [locationSlot, { value: 2, at: 1 }],
  ])
  expect(state.reveals.size).toBe(1)
  expect(state.reveals.get('p')?.size).toBe(1)
})

it('复用已提交前缀，草案和后续提交不会回写旧证据', () => {
  const original = componentIndex(history)
  expect(componentIndex(history)).toBe(original)
  const draft = componentIndex(withDrafts(history, [update(entity, 3, true)]))
  expect(draft.latest.get(locationSlot)).toBe(original.latest.get(locationSlot))
  expect(draft.reveals.get('p')?.get(entitySlot)).toEqual({ value: 3, at: 2 })
  const fork = componentIndex(extendCommitted(history, [update(entity, 4)] as StoredWorldEvent[]))
  expect(fork.reveals).toBe(original.reveals)
  expect(original.latest.get(entitySlot)?.value).toBe(1)
  expect(original.reveals.get('p')?.get(entitySlot)?.value).toBe(1)
})

it('失权立即降级，隐藏写入和销毁均不改变历史投影，也不产生虚假揭示', () => {
  const hidden = componentIndex(withDrafts(history, [update(entity, 9)]))
  const removed = componentIndex(withDrafts(history, [update(entity, 9), remove]))
  const past = [{ target: entity, key, label: '温度', value: 1, current: false }]
  for (const state of [componentIndex(history), hidden, removed]) {
    expect(projectKnownComponents(state, 'p', definitions, () => false)).toEqual(past)
    expect(projectKnownComponents(state, 'q', definitions, () => false)).toEqual([])
  }
  const visible = (target: ComponentTarget) => target.kind === 'entity'
  expect(projectKnownComponents(hidden, 'p', definitions, visible)).toMatchObject([{ value: 9, current: true }])
  expect(projectKnownComponents(removed, 'p', definitions, visible)).toEqual(past)
  expect(removed.latest.has(entitySlot)).toBe(false)
  expect(removed.latest.get(locationSlot)?.value).toBe(2)
  expect(componentIndex(history).latest.has(entitySlot)).toBe(true)
})
