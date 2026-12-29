import { createPinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expect, it } from 'vitest'
import { mockDebug } from './mock.ts'
import { useCreatorStore } from './store.ts'
import WorldView from './WorldView.vue'
import CharacterObservations from './CharacterObservations.vue'
import RuntimeCapabilities from './RuntimeCapabilities.vue'

it('shows the mounted state reference alongside its capability ID without guessing a legacy address', async () => {
  const html = await renderToString(
    createSSRApp(RuntimeCapabilities, {
      entries: [
        {
          kind: 'state',
          key: 'campus-open',
          id: 'state/campus-open',
          title: '校庆开幕牌',
          owner: 'public',
          stateRef: { id: 'world.campus-open', version: 1 },
        },
        {
          kind: 'state',
          key: 'ticket',
          id: 'state/ticket',
          title: '纸票',
          owner: 'character',
          stateRef: { id: 'character.ticket', version: 1 },
        },
        { kind: 'state', key: 'legacy', id: 'state/legacy', owner: 'public', title: '旧版公告' },
      ],
    }),
  )
  for (const id of ['state/campus-open', 'world.campus-open@1', 'state/ticket', 'character.ticket@1', 'state/legacy'])
    expect(html).toContain(id)
  expect(html).toContain('角色状态')
  expect(html).toContain('公共状态')
  expect(html).not.toContain('world.legacy')
})

it('distinguishes installed versions from the current player selection in a shared operation row', async () => {
  const render = (offeredVersions: number[]) =>
    renderToString(
      createSSRApp(RuntimeCapabilities, {
        entries: [
          {
            kind: 'operation',
            key: 'base:take',
            id: 'operation/base:take',
            title: '拿取',
            operationVersions: [1, 2],
            offeredToPlayer: offeredVersions.length > 0,
            offeredVersions,
          },
        ],
      }),
    )
  expect(await render([1])).toContain('装配 v1、v2 · 玩家候选 v1')
  expect(await render([2])).toContain('装配 v1、v2 · 玩家候选 v2')
  expect(await render([])).toContain('装配 v1、v2 · 未列入候选')
})

it('keeps grant, previous candidates and successful tools separate from what this character knows', async () => {
  const pinia = createPinia()
  const world = mockDebug('character:lin'),
    character = world.character!
  const seq = character.currentView.asOfWorldSeq - 1
  const ref = { id: 'note:read', version: 2 }
  character.operationProjection = {
    generation: 7,
    sealed: true,
    registered: [
      { ...ref, route: 'gameplay', granted: true, scope: 'world', access: 'assigned' },
      { ...ref, id: 'note:write', route: 'gameplay', granted: false, scope: 'world', access: 'assigned' },
    ],
    candidates: { generation: 7, source: 'decision', asOfWorldSeq: seq, operations: [ref] },
    confirmedTools: {
      recordId: 'call',
      protocol: 'openai',
      mode: 'native_multi',
      singleDecision: true,
      asOfWorldSeq: seq,
      tools: [{ name: 'read_note', operations: [ref] }],
    },
  }
  const render = () =>
    renderToString(createSSRApp(CharacterObservations, { character, hasSavedRequest: false }).use(pinia))
  const store = useCreatorStore(pinia)
  store.world = world
  const html = await render()
  for (const expected of [
    '操作与模型工具',
    '静态授权',
    '未授权',
    'note:read@2',
    'note:write@2',
    '最近候选',
    '#' + seq,
    '当前可用性未确认',
    '实际请求',
    'read_note',
    'native_multi',
    '仅供创作者检查',
  ])
    expect(html).toContain(expected)
  character.operationProjection.confirmedTools = null
  expect(await render()).toContain('本次没有已确认的工具清单')
  store.pollError = '同步中断'
  expect(await render()).not.toContain('操作与模型工具')
})
it('shows read-only provider versions and player candidates only on the current creator snapshot', async () => {
  async function render(stale: boolean) {
    const pinia = createPinia()
    const app = createSSRApp(WorldView).use(pinia)
    const store = useCreatorStore(pinia)
    store.world = {
      ...mockDebug(),
      runtimeCapabilities: [
        {
          kind: 'service',
          key: 'status',
          id: 'service/status',
          title: '状态规则',
          providers: [{ id: 'fixture', version: '2' }],
        },
        { kind: 'operation', key: 'open', id: 'operation/open', title: '<img>开门', offeredToPlayer: true },
        { kind: 'external', key: 'bell', id: 'external/bell', title: '门铃', version: '3' },
      ],
    }
    store.pollError = stale ? '同步中断' : ''
    return renderToString(app)
  }
  const current = await render(false)
  for (const value of [
    '运行能力（3）',
    '搜索运行能力',
    'fixture · 2',
    'operation/open',
    '&lt;img&gt;开门',
    '玩家候选',
    '版本 3',
  ])
    expect(current).toContain(value)
  expect(current).not.toContain('<img>')
  expect(await render(true)).not.toContain('运行能力')
})
