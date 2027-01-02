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
  expect(calls).toEqual([{ operation: 'capabilities', includeGameplayDeclarations: true, workspace: 'current' }])
})

it('shows only the Gameplay declaration projection supplied by the host', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ...book,
      gameplayModules: [
        {
          id: 'module:garden',
          version: '2',
          sourceId: 'plugin:garden-rules',
          requiredServices: ['status'],
          components: [
            {
              key: 'soil-moisture',
              label: '土壤湿度',
              scope: 'entity',
              type: 'number',
              templateIds: ['template:planter'],
              alwaysKnown: false,
              playerTruth: true,
            },
          ],
          timeHooks: [{ id: 'onTimeElapsed', title: '时间推进与到期处理' }],
          physicalEffects: {
            characters: [],
            entities: ['entity:planter-1'],
            containers: ['entity:planter-1'],
            createTemplates: ['template:planter'],
            removeEntities: [],
            removeTemplates: [],
          },
        },
      ],
    }),
  )
  const html = await renderDirectory()
  for (const value of [
    'Gameplay 模块声明 · 1',
    'module:garden',
    '土壤湿度',
    '适用模板：template:planter',
    '始终知情声明（alwaysKnown）否',
    '玩家前端可读真值 是',
    'entity:planter-1',
    '可按这些模板创建对象 template:planter',
    '时间推进与到期处理',
    'status',
  ])
    expect(html).toContain(value)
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

it('opens the selected activity, world variable, pacing entry, script, setup group and frontend editor', async () => {
  const engine = { kind: 'engine', id: 'perspectra', version: '1' } as const
  const rows = [
    ['state', 'lantern', 'rules', 'lantern', 'variable'],
    ['state', 'pass', 'interactions', 'pass', 'variables'],
    ['operation', 'daily:redeem', 'interactions', 'daily:redeem', undefined],
    ['activity', 'watch', 'activity', 'watch', undefined],
    ['activity', 'authored', 'scripts', 'activity/authored', undefined],
    ['pacing', 'gust', 'rules', 'gust', 'tempo'],
    ['setup', 'cognition', 'setup', undefined, 'cognition'],
    ['frontend', 'history', 'stage', undefined, 'style'],
    ['operation', 'listen', 'activity', 'watch', undefined],
    ['operation', 'look', 'scripts', 'activity/watch', undefined],
  ] as const
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ...book,
      entries: rows.map(([kind, key, route]) => ({
        ...base,
        source: engine,
        id: kind + '/' + key,
        kind,
        key,
        route,
        title: key,
        ...(kind === 'operation' ? { activity: 'watch' } : {}),
      })),
    }),
  )
  const page = useCapabilityDirectory('garden')
  await page.reload()
  for (const [kind, key, route, id, field] of rows) {
    page.selected.value = kind + '/' + key
    expect(page.destination.value).toBe(route)
    expect(page.destinationId.value).toBe(id)
    expect(page.destinationField.value).toBe(field)
  }
})

it('opens the pacing and world-event plugin pages on the right rule tab, including the recipe', async () => {
  const rows = [
    ['plugin', 'official-pacing', 'tempo'],
    ['plugin', 'official-world-events', 'event'],
    ['feature', 'official-world-events/scheduled-notice', 'event'],
  ] as const
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ...book,
      entries: rows.map(([kind, key]) => ({
        ...base,
        kind,
        key,
        id: kind + '/' + encodeURIComponent(key),
        title: key,
        source: { kind: 'official', id: key.split('/')[0], version: '1' },
        route: 'rules',
      })),
    }),
  )
  const page = useCapabilityDirectory('garden')
  await page.reload()
  for (const [kind, key, field] of rows) {
    page.selected.value = kind + '/' + encodeURIComponent(key)
    expect(page.destination.value).toBe('rules')
    expect(page.destinationId.value).toBeUndefined()
    expect(page.destinationField.value).toBe(field)
  }
})

it('searches definition and operation identities independently of catalog IDs and provider versions', async () => {
  const ticket = {
    id: 'character.tickets',
    version: 1,
    ref: { scope: 'character', key: 'tickets' },
    owner: 'ticket-gate',
    label: '余票',
    type: 'number',
    lifecycle: 'world',
    initial: { kind: 'literal', value: 47392 },
    read: { audience: 'self' },
    write: { via: 'status', proposers: ['gate'] },
    notice: { observation: 'none', wake: 'none' },
  } as const
  const rows = [
    { ...entries[4]!, stateDefinition: ticket },
    { ...entries[0]!, operationRef: { id: 'gate:collect', version: 3 } },
    {
      ...entries[1]!,
      operationBindings: [
        { mode: 'bind', id: 'accept', operation: { id: 'gate:collect', version: 3 }, phases: ['admission'] },
      ],
    },
  ] satisfies AuthoringCapability[]
  vi.stubGlobal('fetch', async () => Response.json({ ...book, entries: rows }))
  const page = useCapabilityDirectory('garden')
  await page.reload()
  page.query.value = 'character.tickets@1'
  expect(page.current.value?.id).toBe('state/tickets')
  expect(page.details.value.map(row => row.text)).toContain('character.tickets@1')
  expect(JSON.stringify(page.details.value)).not.toContain('47392')
  page.query.value = 'gate:collect@3'
  expect(page.matches.value.map(r => r.kind)).toEqual(['operation', 'activity'])
  page.query.value = 'gate:collect@1.1.0'
  expect(page.matches.value).toHaveLength(0)
})
it('displays the real scope, available binding modes and tool suggestion for newly declared operations', async () => {
  const row = {
    ...base,
    id: 'operation/glaze:dip',
    kind: 'operation',
    key: 'glaze:dip',
    operationKind: 'interaction',
    title: '试釉',
    operationRef: { id: 'glaze:dip', version: 1 },
    availability: { scope: 'world', access: 'assigned' },
    bindingModes: ['allow', 'bind'],
    tool: { presentation: 'native', name: 'glaze_shards' },
    parameterSummary: { count: 2, required: 1 },
  } satisfies AuthoringCapability
  vi.stubGlobal('fetch', async () => Response.json({ ...book, entries: [row] }))
  const page = useCapabilityDirectory('garden')
  await page.reload()
  expect(page.details.value).toEqual(
    expect.arrayContaining([
      { label: '授权范围', text: '普通世界 · 仅获授权角色' },
      { label: '可用绑定', text: '仅放行、绑定并追加结算' },
      { label: '工具呈现', text: '优先原生工具 · glaze_shards' },
    ]),
  )
  page.query.value = 'glaze_shards'
  expect(page.current.value?.key).toBe('glaze:dip')
})

it('工程能力里搜开场直达自动推进，普通舞台查询不改变默认目录，已移除的字段不作跳转', async () => {
  const row = {
    ...base,
    kind: 'authoring',
    id: 'authoring/stage',
    key: 'stage',
    title: '舞台与美术',
    source: { kind: 'engine', id: 'perspectra', version: '1' },
    fields: ['characters', 'autoplay'],
    route: 'stage',
  } satisfies AuthoringCapability
  vi.stubGlobal('fetch', async () => Response.json({ ...book, entries: [row] }))
  const page = useCapabilityDirectory('garden')
  await page.reload()
  for (const term of ['开场', '自动推进', 'AUTOplay']) {
    page.query.value = term
    expect(page.destination.value).toBe('stage')
    expect(page.destinationField.value).toBe('autoplay')
  }
  page.query.value = '舞台'
  expect(page.destinationField.value).toBeUndefined()
  page.query.value = '开场'
  vi.stubGlobal('fetch', async () =>
    Response.json({ ...book, entries: [{ ...row, fields: ['characters'], title: '开场' }] }),
  )
  await page.reload()
  page.query.value = '开场'
  expect(page.destinationField.value).toBeUndefined()
})
