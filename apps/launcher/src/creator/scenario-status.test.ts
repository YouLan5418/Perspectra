import { expect, it } from 'vitest'
import { editStartStatus, editExpectedStatus, readStatusValue, toggleSkip } from './scenario-status.ts'
import ScenarioStatus from './ScenarioStatus.vue'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { TestBook } from './scenario-model.ts'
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

it('独立玩法提供的状态仅用于断言，旧起点保留问题输入和移除入口', async () => {
  const candidates = {
    characters: [],
    statuses: [
      { key: 'lamp', label: '灯', type: 'boolean', owner: 'public' },
      { key: 'tickets', label: '独立票', owner: 'public', type: 'number', opening: false },
    ],
  } as unknown as TestBook['candidates']
  const render = (mode: '起点' | '断言', start = {}) =>
    renderToString(createSSRApp(ScenarioStatus, { candidates, mode, start }))
  const opening = await render('起点')
  expect(opening).toContain('灯 · lamp')
  expect(opening).not.toContain('独立票 · tickets')
  expect(opening).toContain('不支持起点改写')
  expect(await render('断言')).toContain('独立票 · tickets')
  expect(await render('起点', { status: { public: { tickets: 7 } } })).toContain('tickets = 7')
})
