import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { ConfigRecords, FormKind } from '@perspectra/world-pack/editor-config'
import { autonomyReview, linkedRole, roleTarget, triggerIndex } from './role-config.ts'
import ModeConfigFields from './ModeConfigFields.vue'

const records: ConfigRecords = {
  player: 'p',
  characters: [{ id: 'a', name: '甲' }],
  locations: [{ id: 'hall', name: '前厅' }],
  items: [],
  operations: [{ id: 'check', name: '检查' }],
  hints: [
    { path: ['rows', '*', 'who'], title: '值班人', reference: 'npc' },
    { path: ['rows', '*', 'conditions', '*', 'site'], title: '所在', reference: 'location' },
    { path: ['rows', '*', 'conditions', '*', 'source'], title: '来源', choices: { in: '室内', out: '室外' } },
    { path: ['rows', '*', 'conditions', '*', 'next', 'action'], title: '动作', reference: 'operation' },
  ],
}
const conditions = [
  { site: 'hall', source: 'in', next: { action: 'check' } },
  { source: 'out', next: { action: 'check' } },
  {},
]
const config = { rows: [{ who: 'a', conditions }, { label: '自定义', who: 'a' }, { who: '' }] }
const schema = {
  type: 'object',
  required: ['rows'],
  properties: {
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          conditions: { type: 'array', items: { type: 'object', properties: {} } },
        },
      },
    },
  },
}
const labels = async (mode: FormKind) => {
  const text = await renderToString(createSSRApp(ModeConfigFields, { mode, records, schema, config }))
  return [...text.matchAll(/<option[^>]*>(\d+ · [^<]*)<\/option>/gu)].map(m => m[1])
}

it('names plugin rows and their nested choices from registered references without replacing authored labels', async () => {
  const before = structuredClone(config)
  const names = await labels('plugin')
  expect(names.slice(0, 3)).toEqual(['1 · 值班人 甲', '2 · 自定义', '3 · 记录'])
  expect(names.slice(3)).toEqual(['1 · 所在 前厅 / 来源 室内 / 动作 检查', '2 · 来源 室外 / 动作 检查', '3 · 记录'])
  expect(config).toEqual(before)
})
it('does not change non-plugin lists', async () => {
  expect(await labels('autonomy')).toEqual(['1 · 记录', '2 · 自定义', '3 · 记录', '1 · 记录', '2 · 记录', '3 · 记录'])
})

// Links from an NPC card and from a trigger reference use different selectors.
it('opens a matching NPC and never falls through to the first role for a missing one', () => {
  const book = {
    ...records,
    characters: [
      { id: 'p', name: '玩家' },
      { id: 'a', name: '甲' },
      { id: 'b', name: '乙' },
      { id: 'c', name: '丙' },
    ],
    config: { characters: [{ characterId: 'a' }, { characterId: 'b' }] },
  }
  const before = structuredClone(book)
  expect(roleTarget(book, 'b', 'triggers/1')).toEqual({ path: ['characters', '1', 'triggers', '1'] })
  expect(roleTarget(book, 'c')).toEqual({ missing: { id: 'c', name: '丙' } })
  expect(roleTarget(book, 'p')).toEqual({})
  expect(roleTarget(book, 'location:hall')).toEqual({})
  expect(book).toEqual(before)
})
it('reviews only the selected unsaved role, keeping player triggers and NPC grants separate', () => {
  const book: ConfigRecords = {
    ...records,
    locations: [...records.locations, { id: 'pier', name: '北堤' }, { id: 'east', name: '北堤' }],
    hints: [{ path: ['characters', '*', 'triggers', '*', 'definitionId'], choices: { claim: '领取（仅玩家）' } }],
  }
  const role = {
    characterId: 'a',
    locationIds: ['pier'],
    triggers: [{ actionType: 'interact', definitionId: 'claim' }],
    interactions: ['check'],
    targetIds: ['a'],
  }
  const draft = { characters: [{}, role] }
  const before = JSON.stringify(draft)
  expect(autonomyReview(book, draft, role, 'hall')).toEqual({
    start: '前厅',
    outside: true,
    locations: '北堤 · pier',
    triggers: '交互 · 领取（仅玩家）',
    operations: '检查',
    targets: '甲',
  })
  expect(autonomyReview(book, draft, { ...role }, 'hall')).toBeUndefined()
  expect(JSON.stringify(draft)).toBe(before)
  role.locationIds.push('hall')
  role.interactions[0] = 'claim'
  expect(autonomyReview(book, draft, role, 'hall')).toMatchObject({ outside: false, operations: 'claim（待核对）' })
})
it('opens the first explicit trigger for a role while keeping trigger-index links intact', () => {
  const triggers = [{ actors: 'witnesses' as const }, { actors: ['b', 'c'] }]
  expect(triggerIndex(triggers, 'a')).toBe(-1)
  expect(triggerIndex(triggers, 'b')).toBe(1)
  expect(triggerIndex(triggers, '0')).toBe(0)
  expect(triggerIndex(triggers, '1')).toBe(1)
  expect(triggerIndex(triggers, '2')).toBe(-1)
  expect(triggerIndex(triggers)).toBe(0)
})
it('lists selectable autonomy references by name and protects empty or unresolved choices', async () => {
  const ids = { type: 'array', items: { type: 'string' }, uniqueItems: true }
  const shape = {
    type: 'object',
    properties: {
      characters: {
        type: 'array',
        items: {
          type: 'object',
          required: ['interactions', 'locationIds'],
          properties: { interactions: ids, locationIds: { ...ids, minItems: 1 } },
        },
      },
    },
  }
  const local = { characters: [{ interactions: [], locationIds: ['hall', 'absent', 'hall'] }] }
  const before = structuredClone(local)
  const html = await renderToString(
    createSSRApp(ModeConfigFields, {
      mode: 'autonomy',
      schema: shape,
      config: local,
      records: { ...records, operations: [], locations: [...records.locations, { id: 'gallery', name: '画廊' }] },
    }),
  )
  expect(html).toContain('允许的交互 · 可留空')
  expect(html).toContain('可活动地点 · 至少选择 1 项')
  expect(html).toContain('暂无可选')
  expect(html).not.toContain('添加允许的交互')
  expect(html).not.toContain('添加可活动地点')
  expect(html).toMatch(/type="checkbox"[^>]*checked[^>]*>[^<>]*前厅/u)
  expect(html).toContain('画廊')
  expect(html).toContain('失效引用')
  expect(html).toContain('absent')
  expect(html).toContain('重复')
  expect(local).toEqual(before)
})
it('关联入口按当前行选择角色，缺项、已删除的角色或玩家不能落到另一行', () => {
  const book = {
    player: 'p',
    characters: [
      { id: 'p', name: '玩家' },
      { id: 'a', name: '甲' },
      { id: 'b', name: '乙' },
    ],
  }
  expect(linkedRole(book, { key: 'characters', value: { characterId: 'b' } }, 'a')?.name).toBe('乙')
  expect(linkedRole(book, { key: 'characters', value: { characterId: 'a' } }, 'b')?.name).toBe('甲')
  expect(linkedRole(book, undefined, 'b')?.name).toBe('乙')
  expect(linkedRole(book, { key: 'characters', value: { characterId: 'p' } }, 'b')).toBeUndefined()
  expect(linkedRole(book, { key: 'characters', value: { characterId: 'x' } }, 'b')).toBeUndefined()
  expect(linkedRole(book, { key: 'characters', value: undefined }, 'a')).toBeUndefined()
  expect(linkedRole(book, { key: 'other', value: { characterId: 'b' } }, 'a')).toBeUndefined()
})
