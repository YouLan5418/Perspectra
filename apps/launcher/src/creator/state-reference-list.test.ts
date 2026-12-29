import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { selectEditorWorkspace } from './editor-api.ts'
import StateReferenceList from './StateReferenceList.vue'

afterEach(() => {
  vi.unstubAllGlobals()
  selectEditorWorkspace('')
})
const report = {
  defined: true,
  stateId: 'world.lamp',
  references: [],
  unresolved: [{ source: 'scripts/manual.js', reason: '动态读取' }],
  impact: { action: 'delete', blocked: false, reasons: [], requiresReview: true },
}

it('distinguishes a clean structured check from unresolved scripts without making changes', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const html = await renderToString(createSSRApp(StateReferenceList, { report, query: { kind: 'world', id: 'lamp' } }))
  expect(html).toContain('未发现结构化阻塞')
  expect(html).toContain('仍需人工核对')
  expect(html).toContain('scripts/manual.js')
  expect(fetch).not.toHaveBeenCalled()
})
it('checks a rename once, discards the response after switching workspace and never writes the draft', async () => {
  const pending = Promise.withResolvers<Response>()
  const fetch = vi.fn(() => pending.promise)
  vi.stubGlobal('fetch', fetch)
  selectEditorWorkspace('old')
  const app = createSSRApp(StateReferenceList, { report, query: { kind: 'world', id: 'lamp' } })
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      const state = Reflect.get(this.$, 'setupState')
      state.newId = 'beacon'
      const first = state.check('rename')
      await state.check('rename')
      selectEditorWorkspace('next')
      pending.resolve(
        Response.json({
          ...report,
          stateId: 'world.wrong',
          impact: { action: 'rename', blocked: true, reasons: ['过期结果'] },
        }),
      )
      await first
    },
  })
  const html = await renderToString(app)
  expect(fetch).toHaveBeenCalledOnce()
  const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
  expect(JSON.parse(String(init.body))).toEqual({
    workspace: 'old',
    operation: 'state-references',
    kind: 'world',
    id: 'lamp',
    action: 'rename',
    newId: 'beacon',
  })
  expect(html).not.toContain('过期结果')
  expect(html).not.toContain('world.wrong')
})
