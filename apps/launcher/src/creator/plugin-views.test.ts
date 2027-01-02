import { createPinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expect, it } from 'vitest'
import { mockDebug } from './mock.ts'
import { useCreatorStore } from './store.ts'
import PluginEditorView from './PluginEditorView.vue'
import PluginDebugView from './PluginDebugView.vue'
import StatusView from './StatusView.vue'

it('renders grouped controls from the schema, escapes labels and allows fields outside the layout', async () => {
  const app = createSSRApp(PluginEditorView, {
    view: {
      title: '夜巡',
      groups: [
        {
          title: '<script>值班</script>',
          fields: [
            { key: 'power', control: 'slider' },
            { key: 'rank', control: 'radio' },
          ],
        },
        { title: '说明', fields: [{ key: 'note', control: 'multiline', help: '请保持简短' }] },
      ],
    },
    schema: {
      type: 'object',
      properties: {
        power: { type: 'integer', minimum: 1, maximum: 7, title: '体力' },
        rank: { type: 'string', enum: ['regular', 'special'] },
        note: { type: 'string', title: '备注' },
        more: { type: 'string' },
      },
      required: ['power', 'rank'],
    },
    config: { power: 4, rank: 'special', note: '<img src=x>', more: 'EXTENSION' },
    records: {
      characters: [],
      locations: [],
      items: [],
      player: '',
      hints: [{ path: ['rank'], choices: { regular: '普通', special: '特别' } }],
    },
  })
  const html = await renderToString(app)
  for (const value of [
    '夜巡',
    '&lt;script&gt;',
    '设置备注',
    '请保持简短',
    'type="range"',
    'max="7"',
    'type="radio"',
    '特别',
    '<textarea',
    '&lt;img',
    '另有 1 个',
  ])
    expect(html).toContain(value)
  expect(html).not.toMatch(/<script>|<img|EXTENSION/)
})

it('uses exact state keys and the declared owner and does not interpret debug content as HTML', async () => {
  const app = createSSRApp(PluginDebugView, {
    view: {
      pluginId: 'patrol',
      title: '进度',
      fields: [
        { key: 'level', label: '进度', owner: 'public', display: 'meter', max: 20 },
        { key: 'badge', label: '称号', owner: 'character', display: 'badge' },
        { key: 'nested.title', label: '不支持路径', owner: 'public', display: 'value' },
      ],
    },
    truth: {
      public: { level: 0, badge: 'WRONG_OWNER', nested: { title: 'NESTED' } },
      characters: { id: { badge: '<img>徽章', level: 'WRONG_OWNER' } },
    },
    label: () => '青',
  })
  const html = await renderToString(app)
  expect(html).toContain('青 · 称号')
  expect(html).toContain('&lt;img&gt;徽章')
  expect(html).toContain('<meter')
  expect(html).toContain('value="0"')
  expect(html).not.toMatch(/<img>|NESTED|WRONG_OWNER|不支持路径/)
})

it('shows the contributed panel only on a successful creator snapshot', async () => {
  async function render(stale: boolean) {
    const pinia = createPinia()
    const app = createSSRApp(StatusView).use(pinia)
    const store = useCreatorStore(pinia)
    store.world = {
      ...mockDebug(),
      statusTruth: { public: { score: 1 }, characters: {} },
      pluginDebugViews: [
        {
          pluginId: 'patrol',
          title: '当前进度',
          fields: [{ key: 'score', label: '读数', display: 'value', owner: 'public' }],
        },
      ],
    }
    store.pollError = stale ? '同步中断' : ''
    return renderToString(app)
  }
  expect(await render(false)).toContain('当前进度')
  expect(await render(true)).not.toContain('当前进度')
})

it('shows every pending external action without assigning an actor kind or exposing receipts and parameters', async () => {
  async function render(actions: unknown[]) {
    const pinia = createPinia()
    const app = createSSRApp(StatusView).use(pinia)
    const store = useCreatorStore(pinia)
    store.world = {
      ...mockDebug(),
      pendingExternalActions: actions,
    } as typeof store.world
    return renderToString(app)
  }
  const html = await render([
    {
      actionId: 'action:mail-1',
      actorId: 'character:lin',
      operation: 'message:send',
      capability: 'carrier-mail',
      dispatch: 'queued',
      settlement: 'pending',
      attempt: 2,
      conflictResources: ['inbox:front-desk'],
      parameters: { privateValue: 'PARAMETER_SECRET' },
      receipt: { privateValue: 'RECEIPT_SECRET' },
    },
    {
      actionId: 'action:walk-2',
      actorId: 'character:player',
      operation: 'walk:leave',
      capability: 'world-movement',
      dispatch: 'terminal',
      settlement: 'failed',
      attempt: 1,
    },
  ])
  for (const value of [
    '未决外部行动 · 2',
    '林澄',
    '玩家',
    'message:send',
    'carrier-mail',
    '已排队',
    '待结算',
    '尝试次数',
    '2',
    'inbox:front-desk',
    '终态',
    '结算失败',
    '角色类型未作推断',
  ])
    expect(html).toContain(value)
  expect(html).not.toContain('PARAMETER_SECRET')
  expect(html).not.toContain('RECEIPT_SECRET')
  expect(await render([])).not.toContain('未决外部行动')
})
