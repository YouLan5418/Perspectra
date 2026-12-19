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
