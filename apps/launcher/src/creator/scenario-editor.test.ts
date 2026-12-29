import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ScenarioEditor from './ScenarioEditor.vue'

afterEach(() => vi.unstubAllGlobals())

it('previews the selected operation declaration and supplied arguments without writing a test', async () => {
  const id = 'investigation:set-enabled'
  const book = {
    candidates: {
      characters: [],
      locations: [],
      items: [],
      scenes: [],
      activities: [],
      publicKeys: [],
      characterKeys: [],
      statuses: [],
      interactions: [id],
      interactionParameters: [
        { id: 'other', label: '其他操作', schema: {} },
        {
          id,
          label: '调整搜查方式',
          schema: {
            type: 'object',
            properties: { enabled: { type: 'boolean', title: '允许搜查' } },
            required: ['enabled'],
            additionalProperties: false,
          },
        },
      ],
    },
    cases: [
      {
        id: 'case',
        base: 'hash',
        scenario: { title: '暂停搜查', steps: [{ interact: id, arguments: { enabled: false } }] },
      },
    ],
  }
  const fetch = vi.fn(async () => Response.json(book))
  vi.stubGlobal('fetch', fetch)
  const app = createSSRApp(ScenarioEditor, { report: undefined, stale: false, testing: false })
  app.mixin({
    async serverPrefetch() {
      if (!this.$parent) await Reflect.get(Reflect.get(this.$, 'setupState'), 'load')()
    },
  })
  const html = await renderToString(app)
  expect(html).toContain('交互参数 · 调整搜查方式')
  expect(html).toContain('允许搜查（enabled） · 必填')
  expect(html).toContain('当前参数')
  expect(html).toContain('&quot;enabled&quot;: false')
  expect(html).not.toContain('其他操作')
  expect(fetch).toHaveBeenCalledOnce()
})
