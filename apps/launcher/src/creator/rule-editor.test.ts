import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import RuleEditor from './RuleEditor.vue'

// Run just the editor's mounted read in the server renderer. Keep the request pending
// until navigation has called flush, as it does when the author immediately switches pages.
const hooks = vi.hoisted(() => ({ mounted: [] as (() => void)[] }))
vi.mock('vue', async original => ({
  ...(await original<typeof import('vue')>()),
  onMounted: (fn: () => void) => hooks.mounted.push(fn),
}))
afterEach(() => {
  hooks.mounted.length = 0
  vi.unstubAllGlobals()
})

it('waits for the initial rule read on immediate navigation without saving a default rule', async () => {
  const response = Promise.withResolvers<Response>()
  const fetch = vi.fn(() => response.promise)
  vi.stubGlobal('fetch', fetch)
  const app = createSSRApp(RuleEditor, { records: [] })
  let navigation: Promise<void> | undefined
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      navigation = Reflect.get(this.$, 'exposed').flush()
      response.resolve(Response.json({ rules: { variables: [], events: [], pacing: [] } }))
      await Promise.allSettled([navigation])
    },
  })
  await renderToString(app)
  await expect(navigation).resolves.toBeUndefined()
  expect(fetch).toHaveBeenCalledOnce()
})

it('waits for the rule save and its reference refresh if the user immediately exports', async () => {
  const pending = Promise.withResolvers<Response>()
  const requested = Promise.withResolvers<void>()
  const data = {
    key: 'lamp',
    label: '灯',
    type: 'boolean',
    initial: false,
    readable: true,
    writable: true,
    editable: true,
  }
  const rules = { variables: [data], events: [], pacing: [] }
  const report = { defined: true, stateId: 'world.lamp', references: [], unresolved: [] }
  const sent: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    sent.push(body.operation)
    if (body.operation === 'open') return Response.json({ rules })
    if (body.operation === 'rule-save') return Response.json({ ...rules, variables: [{ ...data, ...body.row }] })
    if (body.operation === 'state-references') {
      expect(body.action).toBeUndefined()
      if (sent.includes('rule-save')) {
        requested.resolve()
        return pending.promise
      }
      return Response.json(report)
    }
    throw Error('unexpected: ' + body.operation)
  })
  const app = createSSRApp(RuleEditor, { records: [] })
  let navigation: Promise<void> | undefined
  app.mixin({
    async serverPrefetch() {
      if (this.$parent) return
      hooks.mounted[0]!()
      const handle = Reflect.get(this.$, 'exposed')
      await handle.flush()
      const state = Reflect.get(this.$, 'setupState')
      state.variable.label = '门廊灯'
      const save = state.run(state.save)
      await requested.promise
      navigation = handle.flush()
      pending.resolve(Response.json(report))
      await Promise.allSettled([save, navigation])
    },
  })
  await renderToString(app)
  await expect(navigation).resolves.toBeUndefined()
  expect(sent).toEqual(['open', 'state-references', 'rule-save', 'state-references'])
})
