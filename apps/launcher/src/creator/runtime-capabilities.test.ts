import { createPinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expect, it } from 'vitest'
import { mockDebug } from './mock.ts'
import { useCreatorStore } from './store.ts'
import WorldView from './WorldView.vue'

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
