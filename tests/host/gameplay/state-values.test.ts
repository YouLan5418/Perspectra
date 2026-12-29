import { expect, it } from 'vitest'
import { StatusState } from '../../../apps/host/src/gameplay/status-state.ts'

const day = {
  key: 'day',
  owner: 'public',
  type: 'number',
  label: '营业日',
  alwaysKnown: true,
  schema: { type: 'number', minimum: 1, maximum: 7 },
}
const stock = {
  key: 'stock',
  owner: 'character',
  type: 'string',
  label: '商品',
  schema: { type: 'string', enum: ['tea', 'cake'] },
}
const open = (extra: object = {}) =>
  new StatusState({ statuses: [{ ...day, ...extra }, stock], operations: [] }, ['mia', 'wen'], [])

it('validates proposals with the owner schema and holder checks before an event is constructed', () => {
  const state = open()
  expect(() => state.validateValue('day', 0)).toThrow(/day/)
  expect(() => state.validateValue('missing', 0)).toThrow(/missing/)
  expect(() => state.validateValue('stock', 'water')).toThrow(/stock/)
  expect(state.propose({ scope: 'world', key: 'day' }, 3)).toEqual({ holderId: null, key: 'day', value: 3 })
  expect(state.propose({ scope: 'character', holderId: 'mia', key: 'stock' }, 'tea')).toEqual({
    holderId: 'mia',
    key: 'stock',
    value: 'tea',
  })
  expect(() => state.propose({ scope: 'character', holderId: 'lost', key: 'stock' }, 'tea')).toThrow(/stock/)
  expect(() => state.propose({ scope: 'world', key: 'stock' }, 'tea')).toThrow(/stock/)
  expect(() => state.propose({ scope: 'world', key: 'day' }, 8)).toThrow(/day/)
})
it('keeps cross-module proposals opt-in, structurally checked, and independent per world', () => {
  const owner = open({ proposers: ['pack-interactions'] })
  expect(owner.statuses[0]?.proposers).toEqual(['pack-interactions'])
  expect(open().statuses[0]).not.toHaveProperty('proposers')
  expect(() => open({ proposers: ['twice', 'twice'] })).toThrow(/proposers/)
  expect(() => open({ proposers: [''] })).toThrow(/proposers/)
  expect(() => open({ proposers: ['mis spelled'] })).toThrow(/proposers/)
})
