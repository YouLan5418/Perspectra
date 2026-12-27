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
  {
    ...base,
    kind: 'activity',
    id: 'activity/festival',
    key: 'festival',
    title: '游园会',
    phases: ['admission', 'auction'],
  },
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
function renderDirectory() {
  const app = createSSRApp(CapabilityDirectory, { packId: 'garden' })
  app.mixin({
    async serverPrefetch() {
      if (!this.$parent) await Reflect.get(Reflect.get(this.$, 'setupState'), 'reload')()
    },
  })
  return renderToString(app)
}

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
  const html = await renderDirectory()
  expect(html).not.toContain('核对报告')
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
  page.query.value = 'AUCTION'
  expect(page.current.value?.title).toBe('游园会')
  expect(page.details.value).toContainEqual({ label: '活动阶段', text: 'admission、auction' })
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

const condition = {
  ...base,
  kind: 'condition',
  id: 'condition/present',
  title: '角色在场',
  key: 'present',
  fields: ['ref', 'negate'],
  contexts: ['activity', 'autoStart', 'interaction', 'travelLock'],
  route: 'activity',
  source: { kind: 'engine', id: 'perspectra', version: '1' },
  dependencies: [],
} satisfies AuthoringCapability

it('distinguishes total, expected and shown declarations and renders the host report without inferring missing entries', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ...book,
      entries: [condition, ...entries],
      coverage: {
        total: 6,
        expected: 4,
        matched: 3,
        missing: ['node/auto'],
        issues: ['未识别的入口 <draft>'],
        counts: { condition: 1, operation: 1, activity: 1, plugin: 2, state: 1 },
      },
      dataVersions: [{ id: 'studio', version: 3, supported: [1, 3] }],
    }),
  )
  const html = await renderDirectory()
  for (const text of [
    '已登记 6 项',
    '清单已覆盖 3 / 4 项',
    '缺少 1 项',
    'node/auto',
    '1 个问题',
    '未识别的入口 &lt;draft&gt;',
    '插件 · 2',
    '当前版本 3',
    '支持版本 1、3',
    '显示 6 / 6 项声明',
    '活动流程、自动开始、日常交互、地点通行锁',
    '取反（negate）',
    '打开活动画布',
  ])
    expect(html).toContain(text)
  const page = useCapabilityDirectory('garden')
  await page.reload()
  page.toggleKind('plugin')
  expect(page.matches.value).toHaveLength(2)
  page.query.value = '骰子'
  expect(page.matches.value).toHaveLength(1)
  expect(page.categories.value.find(c => c.key === 'plugin')?.count).toBe(2)
  page.toggleKind('plugin')
  expect(page.kind.value).toBe('')
  for (const term of ['取反', 'NEGATE', '地点通行锁', 'autoStart']) {
    page.query.value = term
    expect(page.current.value).toEqual(condition)
  }
})

it('shows binding and required flags, and never offers a link to itself or a blocked or unknown page', async () => {
  const rows: AuthoringCapability[] = [
    {
      ...base,
      kind: 'external',
      key: 'voice',
      id: 'external/voice',
      title: '语音',
      required: false,
      binding: 'voice-local',
    },
    { ...base, kind: 'requirement', key: 'dice', id: 'requirement/dice', title: '投骰', required: true },
    { ...base, kind: 'state', key: 'score', id: 'state/score', title: '得分', valueType: 'number' },
    {
      ...base,
      kind: 'authoring',
      key: 'capabilities',
      id: 'authoring/capabilities',
      title: '工程能力',
      route: 'capabilities',
    },
    {
      ...base,
      kind: 'plugin',
      key: 'studio',
      id: 'plugin/studio',
      title: '节庆',
      route: 'plugins',
      reason: '配置由专页管理',
    },
    { ...base, kind: 'script', key: 'pay', id: 'script/pay', title: '支付', route: 'scripts' },
    { ...base, kind: 'page', key: 'meeting', id: 'page/meeting', title: '会面', route: 'pages' },
    { ...base, kind: 'event', key: 'win', id: 'event/win', title: '胜利', route: 'rules' },
    { ...base, kind: 'authoring', key: 'other', id: 'authoring/other', title: '其他', route: 'toString' },
  ]
  vi.stubGlobal('fetch', async () => Response.json({ ...book, entries: rows }))
  const html = await renderDirectory()
  expect(html).toContain('可选')
  expect(html).toContain('绑定目标')
  expect(html).toContain('配置由专页管理')
  expect(html).not.toContain('打开插件配置')
  const page = useCapabilityDirectory('garden')
  await page.reload()
  page.query.value = 'voice-local'
  expect(page.current.value?.key).toBe('voice')
  page.query.value = '必需'
  expect(page.current.value?.key).toBe('dice')
  page.query.value = '数值'
  expect(page.current.value?.key).toBe('score')
  page.clearFilters()
  for (const id of ['authoring/capabilities', 'plugin/studio', 'external/voice', 'authoring/other']) {
    page.selected.value = id
    expect(page.destination.value).toBeUndefined()
  }
  for (const [id, route, key] of [
    ['script/pay', 'scripts', 'ruling/pay'],
    ['page/meeting', 'pages', 'meeting'],
    ['event/win', 'rules', 'win'],
  ] as const) {
    page.selected.value = id
    expect(page.destination.value).toBe(route)
    expect(page.destinationId.value).toBe(key)
  }
})

it('leaves an empty catalog readable even without an audit report', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ...book, entries: [] }))
  const html = await renderDirectory()
  expect(html).toContain('当前工程没有可显示的能力声明。')
  expect(html).not.toContain('核对报告')
  expect(html).not.toContain('能力详情')
})
