import { createRequire } from 'node:module'
import type { ContentGameplay } from '@perspectra/sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ScenarioEditor from './ScenarioEditor.vue'

afterEach(() => vi.unstubAllGlobals())

// Use the public Field Study operation itself instead of copying its schema into this test.
const investigation: ContentGameplay = createRequire(import.meta.url)('../../../../examples/gameplay/investigation.cjs')
async function render(tab = '步骤编辑', fixture: { step?: unknown; candidates?: Record<string, unknown> } = {}) {
  const id = 'investigation:set-enabled'
  const book = {
    candidates: {
      characters: [{ id: 'character:cheng', name: '澄' }],
      locations: [],
      items: [],
      scenes: [],
      activities: [],
      publicKeys: [],
      characterKeys: [],
      statuses: [],
      interactions: [id],
      interactionParameters: investigation.operations.map(op => ({
        id: op.id,
        label: op.ui?.label,
        schema: op.argumentSchema,
      })),
      ...fixture.candidates,
    },
    cases: [
      {
        id: 'case',
        base: 'hash',
        scenario: {
          title: '暂停搜查',
          steps: [fixture.step ?? { interact: id, arguments: { enabled: false } }],
          npcPlans: { 'character:cheng': [{ kind: 'perform', interact: id, arguments: { enabled: true } }] },
        },
      },
    ],
  }
  const fetch = vi.fn(async () => Response.json(book))
  vi.stubGlobal('fetch', fetch)
  const app = createSSRApp(ScenarioEditor, { report: undefined, stale: false, testing: false })
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      const state = Reflect.get(this.$, 'setupState')
      await Reflect.get(state, 'load')()
      Reflect.set(state, 'tab', tab)
    },
  })
  const html = await renderToString(app)
  expect(fetch).toHaveBeenCalledOnce()
  return html
}

it('exposes the operation boolean as a field for the player, preserving an explicit false', async () => {
  const html = await render()
  const controls = html.match(/<input [^>]*aria-label="允许搜查"[^>]*>/g) ?? []
  expect(controls).toHaveLength(1)
  expect(controls[0]).toContain('type="checkbox"')
  expect(controls[0]).not.toContain('checked')
})

it('reuses the same schema for NPC plans without sharing the player value', async () => {
  const html = await render('NPC 计划')
  const npc = html.slice(0, html.indexOf('步骤检查器'))
  expect(npc).toContain('追加计划')
  expect(npc.match(/<input [^>]*aria-label="允许搜查"[^>]*>/)?.[0]).toContain('checked')
})

it('uses the selected activity schema only, keeping numeric zero and unlisted arguments', async () => {
  const schema = {
    type: 'object',
    properties: { tickets: { type: 'integer', title: '票数', minimum: 0, maximum: 8 } },
  }
  const html = await render('步骤编辑', {
    step: { activity: 'gate', operation: 'admit', parameters: { tickets: 0, memo: [false, 0, null] } },
    candidates: {
      activities: [
        { key: 'wrong', operations: ['admit'], parameters: [{ id: 'admit', schema: {} }] },
        { key: 'gate', operations: ['admit'], parameters: [{ id: 'admit', schema }] },
      ],
    },
  })
  expect(html).toContain('活动参数 · admit')
  const input = html.match(/<input [^>]*aria-label="票数"[^>]*>/)?.[0]
  for (const attr of ['min="0"', 'max="8"', 'value="0"']) expect(input).toContain(attr)
  expect(html).toContain('原样保留')
  expect(html).toContain('&quot;memo&quot;')
})

it('shows the declared character picker without silently filling an omitted argument', async () => {
  const id = 'league:invite'
  const html = await render('步骤编辑', {
    step: { interact: id, arguments: { guest: 'character:cheng' } },
    candidates: {
      interactionParameters: [
        {
          id,
          label: '邀请',
          schema: { type: 'object', properties: { guest: { type: 'string' }, count: { type: 'number', default: 0 } } },
          hints: [{ path: ['guest'], reference: 'character' }],
        },
      ],
    },
  })
  expect(html).toMatch(/<select [^>]*aria-label="guest"[^>]*>[^]*澄 · character:cheng/)
  expect(html).toContain('设置参数 count')
  expect(html).not.toContain('aria-label="count"')
})

it.each([
  ['missing:operation', '没有可用的参数声明'],
  ['investigation:set-enabled', '无法用表单完整表示'],
])('retains raw arguments when %s cannot be rendered faithfully', async (id, reason) => {
  const html = await render('步骤编辑', {
    step: { interact: id, arguments: { enabled: 'old' } },
  })
  expect(html).toContain(reason)
  expect(html).toContain('&quot;enabled&quot;: &quot;old&quot;')
  expect(html).toContain('打开原始 JSON')
  expect(html).not.toContain('aria-label="允许搜查"')
})

it('distinguishes dynamic keys from a truly empty parameter declaration', async () => {
  const id = 'league:flags'
  const schema = {
    type: 'object',
    additionalProperties: false,
    patternProperties: { '^flag_': { type: 'boolean' } },
  }
  const html = await render('步骤编辑', {
    step: { interact: id },
    candidates: { interactionParameters: [{ id, label: '标记', schema }] },
  })
  expect(html.includes('此操作没有需要填写的参数')).toBe(false)
  expect(html).toContain('无法用表单完整表示')
  expect(html).toContain('打开原始 JSON')
})
