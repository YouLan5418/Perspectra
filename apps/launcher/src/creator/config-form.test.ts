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
it.each([undefined, false, true])('可选布尔直接显示不填写、是和否，保持 %s 的原始存在性', async flag => {
  const config = { response: { ...(flag === undefined ? {} : { endTurn: flag }), fixed: false } }
  const schema = {
    type: 'object',
    required: ['response'],
    properties: {
      response: {
        type: 'object',
        properties: {
          endTurn: { type: 'boolean', description: '仅最后一项能结束。' },
          fixed: { type: 'boolean', title: '必答' },
        },
        required: ['fixed'],
      },
    },
  }
  const records = {
    player: 'player',
    characters: [],
    items: [],
    locations: [],
    hints: [{ path: ['response', 'endTurn'], title: '说完结束这次行动' }],
  }
  const before = structuredClone(config)
  const html = await renderToString(createSSRApp(ModeConfigFields, { mode: 'plugin', config, schema, records }))
  expect(html).toContain('说完结束这次行动 · 选填')
  expect(html).toContain('仅最后一项能结束。')
  const choices = html.match(/<input[^>]*type="radio"[^>]*>/gu) ?? []
  expect(choices).toHaveLength(3)
  const selected = choices.filter(row => /\bchecked\b/u.test(row))
  expect(selected).toHaveLength(1)
  expect(selected[0]).toContain('说完结束这次行动 · ' + (flag === undefined ? '不填写' : flag ? '是' : '否'))
  expect(html).toContain('必答 · 必填')
  expect(html.match(/type="checkbox"/gu)).toHaveLength(1)
  expect(config).toEqual(before)
})

it('角色自主机会的记录摘要使用真实候选名，保留状态变迁的 false、零和多条触发', async () => {
  const schema = {
    properties: {
      characters: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            characterId: { type: 'string' },
            triggers: {
              type: 'array',
              items: {
                type: 'object',
                properties: { statusKey: { type: 'string' }, definitionId: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  }
  const config = {
    characters: [
      {
        characterId: 'npc',
        triggers: [
          { statusKey: 'light', from: false, to: true },
          { statusKey: 'count', from: 0, to: 1 },
          { actionType: 'interact', definitionId: 'game:unseal' },
        ],
      },
    ],
  }
  const records = {
    player: 'p',
    items: [],
    locations: [],
    characters: [{ id: 'npc', name: '看守' }],
    statusKeys: [
      { id: 'light', name: '警灯' },
      { id: 'count', name: '通行次数' },
    ],
    operations: [{ id: 'game:unseal', name: '揭封条' }],
  }
  const before = structuredClone(config)
  const html = await renderToString(createSSRApp(ModeConfigFields, { mode: 'autonomy', schema, records, config }))
  expect(html).toContain('1 · 警灯 · 否 → 是')
  expect(html).toContain('2 · 通行次数 · 0 → 1')
  expect(html).toContain('3 · 交互 · 揭封条')
  expect(config).toEqual(before)
})

it('唤醒可选玩家专属的触发源，执行授权不提供它，失效来源保留在原交互分支', async () => {
  const ready = 'daily:claim'
  const verify = 'daily:check'
  const trigger = {
    oneOf: [
      {
        title: '说话',
        type: 'object',
        properties: { actionType: { const: 'speak' as const } },
        required: ['actionType'],
      },
      {
        title: '交互',
        type: 'object',
        properties: {
          actionType: { const: 'interact' as const },
          definitionId: { type: 'string', enum: [ready, verify] },
        },
        required: ['actionType'],
      },
    ],
  }
  const schema = {
    properties: {
      characters: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            characterId: { type: 'string' },
            triggers: { type: 'array', items: trigger },
            interactions: { type: 'array', uniqueItems: true, items: { type: 'string' } },
          },
        },
      },
    },
  }
  const records = {
    player: 'p',
    characters: [{ id: 'npc', name: '值班员' }],
    locations: [],
    items: [],
    operations: [{ id: verify, name: '核对' }],
    hints: [
      {
        path: ['characters', '*', 'triggers', '*', 'definitionId'],
        choices: { [ready]: '认领证件（仅玩家）', [verify]: '核对' },
      },
    ],
  }
  async function show(definitionId: string) {
    const config = {
      characters: [{ characterId: 'npc', triggers: [{ actionType: 'interact', definitionId }], interactions: [] }],
    }
    const html = await renderToString(
      createSSRApp(ModeConfigFields, {
        mode: 'autonomy',
        schema,
        records,
        config,
        initialPath: ['characters', '0', 'triggers', '0'],
      }),
    )
    expect(config.characters[0]?.triggers[0]?.definitionId).toEqual(definitionId)
    return html
  }
  const active = await show(ready)
  expect(active).toContain('认领证件（仅玩家）')
  expect(active).not.toContain(ready + '（待核对）')
  expect(active.match(/<option\b[^>]*value="daily:claim"/gu)).toHaveLength(1)
  expect(active).not.toMatch(/<input\b[^>]*value="daily:claim"/u)
  expect(await show('daily:old')).toContain('daily:old · 引用待核对')
})
