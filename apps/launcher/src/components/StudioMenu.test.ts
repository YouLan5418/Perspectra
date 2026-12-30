import { createPinia } from 'pinia'
import { createSSRApp, h, type SetupContext } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expect, it, vi } from 'vitest'
import { useLauncherStore } from '../stores/launcher.ts'
import TitleBar from './TitleBar.vue'

// 在服务端渲染中展开菜单并留在当前树内，直接检查标题栏里可用的操作。
vi.mock('reka-ui', async original => {
  const ui = await original<typeof import('reka-ui')>()
  return {
    ...ui,
    DropdownMenuRoot: (_: unknown, { slots }: SetupContext) => h(ui.DropdownMenuRoot, { open: true }, slots),
    DropdownMenuPortal: (_: unknown, { slots }: SetupContext) => slots.default?.(),
  }
})

it('标题栏只有一个 Studio 入口，按空库、选中作品和运行中切换操作', async () => {
  const pinia = createPinia()
  const store = useLauncherStore(pinia)
  const render = async () => {
    const html = await renderToString(createSSRApp(TitleBar).use(pinia))
    expect(html.match(/Perspectra Studio/g)).toHaveLength(1)
    return html
  }
  const selected = await render()
  expect(selected).toContain('编辑当前作品')
  expect(selected).toContain('玩法配置')
  expect(selected).toContain('保存会修改世界包源文件')
  expect(selected).toContain('新建或打开作品')
  expect(selected).not.toContain('运行调试')
  store.core = { state: 'running', mode: 'mock', instanceId: 'test', storylineId: 'main' }
  const live = await render()
  expect(live).toContain('运行调试')
  expect(live).toContain('可能剧透')
  expect(live).not.toMatch(/编辑当前作品|玩法配置|新建或打开作品/)
  store.core = { state: 'idle', mode: 'mock' }
  store.packages = []
  const empty = await render()
  expect(empty).toContain('新建或打开作品')
  expect(empty).not.toMatch(/编辑当前作品|玩法配置|运行调试/)
})
