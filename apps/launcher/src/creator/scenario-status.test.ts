import { expect, it } from 'vitest'
import { editStartStatus, editExpectedStatus, readStatusValue, toggleSkip } from './scenario-status.ts'
const npc = 'character:companion'
it('updates only the selected owner, pruning empty overrides and retaining nested legacy data', () => {
  const start = {
    scenes: { [npc]: 'scene:a' },
    skipAutoStart: ['old'],
    status: { public: { lamp: true }, characters: { [npc]: { memo: { x: [0, null] } } } },
  }
  const next = editStartStatus(start, npc, 'mood', ' 安静 ')
  expect(next.status?.characters?.[npc]).toEqual({ memo: { x: [0, null] }, mood: ' 安静 ' })
  expect(editStartStatus(next, npc, 'mood', undefined)).toEqual(start)
  expect(editStartStatus({ status: { public: { lamp: false } } }, '', 'lamp', undefined)).toEqual({})
  expect(toggleSkip(toggleSkip(start, 'new', true), 'new', false)).toEqual(start)
  expect(start.status.characters[npc]).not.toHaveProperty('mood')
})
it('writes flat expected status keys and keeps false, zero, null and composite siblings distinct', () => {
  const next = editExpectedStatus({ lamp: false, memo: { ok: true } }, npc, 'mood', 0)
  expect(next).toEqual({ lamp: false, memo: { ok: true }, 'character:companion.mood': 0 })
  expect(editExpectedStatus(next, '', 'lamp', null)).toEqual({ ...next, lamp: null })
  expect(editExpectedStatus({ lamp: 0 }, '', 'lamp', undefined)).toBeUndefined()
})
it('coerces only typed inputs and rejects lossy integers or a mismatched composite type', () => {
  expect(readStatusValue('string', ' false ')).toBe(' false ')
  expect(readStatusValue('boolean', 'false')).toBe(false)
  expect(readStatusValue('number', '0')).toBe(0)
  expect(readStatusValue('object', '{"log":[null,2]}')).toEqual({ log: [null, 2] })
  expect(readStatusValue('null', 'null')).toBeNull()
  for (const text of ['', '1.9', '9007199254740993']) expect(() => readStatusValue('number', text)).toThrow()
  expect(() => readStatusValue('array', '{}')).toThrow()
})
