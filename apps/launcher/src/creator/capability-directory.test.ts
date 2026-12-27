import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { AuthoringCapability } from '../../../host/src/authoring-registry.ts'
import { useCapabilityDirectory } from './capability-directory.ts'
import { selectEditorWorkspace } from './editor-api.ts'
import CapabilityDirectory from './CapabilityDirectory.vue'

const base = {
  source: { id: 'studio', kind: 'plugin', version: '1.1.0' },
  version: '1',
  dependencies: ['official-dice'],
} as const
const entries: AuthoringCapability[] = [
  {
    ...base,
    kind: 'operation',
    operationKind: 'activity',
    activity: 'festival',
    id: 'operation/festival/enter',
    key: 'enter',
    title: '进场',
  },
  { ...base, kind: 'activity', id: 'activity/festival', key: 'festival', title: '游园会' },
  { ...base, kind: 'plugin', id: 'plugin/studio', key: 'studio', title: '节庆', route: 'plugins' },
  {
    ...base,
    kind: 'plugin',
    id: 'plugin/official-dice',
    key: 'official-dice',
    title: '骰子',
    source: { kind: 'official', id: 'official-dice', version: '1' },
    route: 'tables',
    dependencies: [],
  },
  {
    ...base,
    kind: 'state',
    id: 'state/tickets',
    key: 'tickets',
    title: '剩余票数',
    owner: 'character',
    source: { kind: 'draft', id: 'studio', version: '1' },
  },
]
const book = { packId: 'garden', packHash: 'abc', warnings: ['仅供检查'], entries }
afterEach(() => {
  vi.unstubAllGlobals()
  selectEditorWorkspace('')
})

it('shows the activity, provider, version, dependency and host-assigned route with one read', async () => {
  const calls: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)))
    return Response.json(book)
  })
  selectEditorWorkspace('current')
  const app = createSSRApp(CapabilityDirectory, { packId: 'garden' })
  app.mixin({
    async serverPrefetch() {
      if (!this.$parent) await Reflect.get(Reflect.get(this.$, 'setupState'), 'reload')()
    },
  })
  const html = await renderToString(app)
  const details = html.slice(html.indexOf('<article'))
  expect(html).toContain('仅供检查')
  for (const text of ['活动操作', '游园会', '节庆', '1.1.0', '骰子', '打开插件配置']) expect(details).toContain(text)
  expect(calls).toEqual([{ operation: 'capabilities', workspace: 'current' }])
})

it('narrows by source, kind and activity, with no editor links for drafts or arbitrary plugin destinations', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ...book,
      entries: [
        ...entries,
        {
          ...base,
          kind: 'plugin',
          id: 'plugin/alien',
          key: 'alien',
          source: { ...base.source, id: 'alien' },
          title: '自定义',
          route: 'constructor',
        },
      ],
    }),
  )
  const page = useCapabilityDirectory('garden')
  await page.reload()
  page.kind.value = 'operation'
  page.query.value = '游园会'
  expect(page.matches.value.map(entry => entry.title)).toEqual(['进场'])
  expect(page.provider.value?.key).toBe('studio')
  expect(page.destination.value).toBe('plugins')
  page.source.value = 'draft'
  expect(page.current.value).toBeUndefined()
  page.clearFilters()
  page.query.value = 'TICKETS'
  expect(page.current.value?.owner).toBe('character')
  expect(page.destination.value).toBeUndefined()
  page.clearFilters()
  page.selected.value = 'plugin/official-dice'
  expect(page.destination.value).toBe('tables')
  page.selected.value = 'plugin/alien'
  expect(page.destination.value).toBeUndefined()
})

it('clears previously authorized entries before reloading and ignores late responses after switching workspaces', async () => {
  const responses = [
    Response.json(book),
    Response.json(book),
    Response.json({ error: '插件授权已撤销' }, { status: 403 }),
    Response.json(book),
  ]
  vi.stubGlobal('fetch', async () => responses.shift())
  const page = useCapabilityDirectory('garden')
  await page.reload()
  expect(page.matches.value.length).toBeGreaterThan(0)
  const superseded = page.reload()
  expect(page.matches.value).toHaveLength(0)
  const refresh = page.reload()
  await Promise.all([superseded, refresh])
  expect(page.error.value).toContain('授权已撤销')
  expect(page.destination.value).toBeUndefined()
  const switched = page.reload()
  selectEditorWorkspace('other')
  await switched
  expect(page.error.value).toContain('切换')
  expect(page.book.value).toBeUndefined()
})
