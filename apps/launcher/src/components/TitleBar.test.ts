import { expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createPinia } from 'pinia'
import TitleBar from './TitleBar.vue'
import { useLauncherStore } from '../stores/launcher.ts'

const desktop = vi.hoisted(() => ({
  onCloseRequested: vi.fn(),
  minimize: vi.fn(),
  destroy: vi.fn(),
  mounted: [] as (() => void)[],
  unmount: [] as (() => void)[],
}))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => desktop }))
vi.mock('vue', async original => ({
  ...(await original<typeof import('vue')>()),
  onMounted: (fn: () => void) => desktop.mounted.push(fn),
  onBeforeUnmount: (fn: () => void) => desktop.unmount.push(fn),
}))

it('空闲正常关窗，启动中和游玩中拦截重复的系统关闭请求，只有明确退出才销毁窗口', async () => {
  const pinia = createPinia()
  const app = createSSRApp(TitleBar).use(pinia)
  const store = useLauncherStore(pinia)
  const dialog = { open: false, showModal: vi.fn(), close: vi.fn() }
  const unlisten = vi.fn()
  desktop.onCloseRequested.mockResolvedValue(unlisten)
  let confirm!: (action: 'minimize' | 'destroy') => Promise<void>
  app.mixin({
    created() {
      if (this.$parent) return
      const state = Reflect.get(this.$, 'setupState')
      state.confirmation = dialog
      confirm = state.confirm
    },
  })
  await renderToString(app)
  desktop.mounted.forEach(fn => fn())
  const close = desktop.onCloseRequested.mock.calls[0]![0]
  const request = { preventDefault: vi.fn() }
  close(request)
  expect(request.preventDefault).not.toHaveBeenCalled()
  store.launching = true
  close(request)
  dialog.open = true
  store.core = { state: 'running', mode: 'mock', instanceId: 'test', storylineId: 'main' }
  store.launching = false
  close(request)
  expect(request.preventDefault).toHaveBeenCalledTimes(2)
  expect(dialog.showModal).toHaveBeenCalledTimes(1)
  await confirm('minimize')
  expect(desktop.minimize).toHaveBeenCalledOnce()
  expect(dialog.close).toHaveBeenCalledOnce()
  expect(desktop.destroy).not.toHaveBeenCalled()
  dialog.open = false
  close(request)
  expect(dialog.showModal).toHaveBeenCalledTimes(2)
  await confirm('destroy')
  expect(desktop.destroy).toHaveBeenCalledOnce()
  desktop.unmount.forEach(fn => fn())
  await Promise.resolve()
  expect(unlisten).toHaveBeenCalledOnce()
})
