import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ModeConfigFields from './ModeConfigFields.vue'
import { pluginFormSupported } from './config-form.ts'

it('renders a plugin-named field, schema titles and distinct non-player choices in nested lists', async () => {
  const schema = {
    type: 'object',
    properties: {
      plugin: {
        type: 'array',
        title: '围棋选手',
        uniqueItems: true,
        minItems: 2,
        maxItems: 8,
        items: { type: 'string' },
      },
    },
    required: ['plugin'],
  }
  const records = {
    player: 'p',
    items: [],
    locations: [],
    characters: [
      { id: 'p', name: '玩家' },
      { id: 'a', name: '阿林' },
      { id: 'b', name: '阿南' },
    ],
    hints: [
      { path: ['plugin'], title: '标题后备' },
      { path: ['plugin', '*'], reference: 'npc', title: '参赛者' },
    ],
  }
  const app = createSSRApp(ModeConfigFields, { mode: 'plugin', schema, records, config: { plugin: ['a', 'b'] } })
  const html = await renderToString(app)
  expect(html).toContain('围棋选手 · 必填')
  expect(html).not.toContain('标题后备')
  expect(html).toContain('至少 2 项，最多 8 项，仅限非玩家角色，不可重复')
  expect(html).toContain('aria-label="参赛者"')
  expect(html).toContain('阿林 · a')
  expect(html).not.toContain('玩家 · p')
  expect(html).not.toContain('阿南 · b')
  expect(html).toMatch(/disabled[^>]*>\s*添加围棋选手/)
})

it('preserves unknown values and falls back to source for unsupported or mismatched shapes', () => {
  const wrap = (field: unknown) => ({ type: 'object', properties: { part: field } })
  const list = wrap({ type: 'array', items: { type: 'integer' } })
  expect(pluginFormSupported(list, { part: [0, 1], other: { untouched: true } })).toBe(true)
  expect(pluginFormSupported(list, { part: [''] })).toBe(true)
  expect(pluginFormSupported(list, { part: [false] })).toBe(false)
  expect(pluginFormSupported(list, { part: {} })).toBe(false)
  expect(pluginFormSupported({ type: 'object', additionalProperties: { type: 'string' } })).toBe(false)
  expect(pluginFormSupported({ type: 'object', properties: {} })).toBe(false)
  expect(pluginFormSupported(wrap({ oneOf: [{ type: 'string' }, { type: 'boolean' }] }))).toBe(false)
  expect(pluginFormSupported(wrap({ enum: ['1', 1] }))).toBe(false)
  expect(
    pluginFormSupported(wrap({ type: 'object', properties: { a: { type: 'string' } }, required: ['unknown'] })),
  ).toBe(false)
})

it('shows the role interval as required for actions and optional for status-only roles', async () => {
  const properties = {
    everyPlayerTurns: { type: 'integer', requiredForActionTriggers: true },
    waitForDecision: { type: 'boolean', title: '等待角色决定后再开放输入' },
  }
  const render = (trigger: object) =>
    renderToString(
      createSSRApp(ModeConfigFields, {
        mode: 'autonomy',
        schema: { properties: { characters: { type: 'array', items: { type: 'object', properties } } } },
        config: { characters: [{ triggers: [trigger] }] },
        records: { player: 'p', characters: [], locations: [], items: [] },
      }),
    )
  const action = await render({ actionType: 'move' })
  expect(action).toContain('每几次触发分配机会 · 必填')
  expect(action).toContain('等待角色决定后再开放输入 · 选填')
  expect(action).not.toContain('waitForDecision')
  const status = await render({ statusKey: '班次' })
  expect(status).toContain('每几次触发分配机会 · 选填')
  expect(status).not.toContain('每几次触发分配机会 · 必填')
})

it('opens the requested role and trigger, without changing the configuration', async () => {
  const config = {
    characters: [
      { triggers: [{ note: '第一位的默认触发' }] },
      { triggers: [{ note: '第二位的默认触发' }, { note: '目标触发' }] },
    ],
  }
  const before = structuredClone(config)
  const triggers = {
    type: 'array',
    items: { type: 'object', required: ['note'], properties: { note: { type: 'string' } } },
  }
  const schema = {
    type: 'object',
    properties: {
      version: { type: 'number' },
      characters: {
        type: 'array',
        items: { type: 'object', required: ['triggers'], properties: { triggers } },
      },
    },
    required: ['characters'],
  }
  const app = createSSRApp(ModeConfigFields, {
    mode: 'autonomy',
    schema,
    records: { player: 'p', items: [], locations: [], characters: [] },
    config,
    initialPath: ['characters', '1', 'triggers', '1'],
  })
  const html = await renderToString(app)
  expect(html).toContain('value="目标触发"')
  expect(html).not.toContain('value="第二位的默认触发"')
  expect(config).toEqual(before)
})
