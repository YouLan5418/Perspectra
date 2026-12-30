import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import { it, expect } from 'vitest'
import { version } from '../../package.json'
import SettingsWindow from './SettingsWindow.vue'

it('关于页渲染实际 Launcher 包版本', async () => {
  const app = createSSRApp(SettingsWindow).use(createPinia())
  // Vitest 使用服务端模板，在渲染前将本地分类切到关于页。
  app.mixin({
    created() {
      if (!this.$parent) Reflect.set(Reflect.get(this.$, 'setupState'), 'category', 'about')
    },
  })
  const html = await renderToString(app)
  expect(html).toContain('Perspectra ' + version)
})

it('全局入口先进入模型接口，作品的运行参数不带档案标签，设置中不再提供创作入口', async () => {
  const global = await renderToString(createSSRApp(SettingsWindow).use(createPinia()))
  expect(global).toContain('适用于所有作品')
  expect(global).toContain('模型接口')
  expect(global).not.toContain('创作者工具')
  const play = await renderToString(createSSRApp(SettingsWindow, { initial: 'play' }).use(createPinia()))
  expect(play).toContain('游玩进度')
  expect(play).toContain('档案设置')
  expect(play).toContain('作品设置 · 全部档案')
  expect(play).not.toContain('档案「')
  expect(play).not.toContain('创作者工具')
  expect(play).not.toContain('编辑世界包')
  expect(play).not.toContain('玩法配置')
})
