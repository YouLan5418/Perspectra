import { createPinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { it, expect, vi } from 'vitest'
import { useLauncherStore } from '../stores/launcher.ts'
import ModelSettingsDialog from './ModelSettingsDialog.vue'
import type { ModelConnection } from '../core-types.ts'

it.each(['auto', 'native_multi', 'batch_single', 'legacy_single'] as const)(
  'D1: selects, saves and reopens %s in the connection editor',
  async mode => {
    const pinia = createPinia()
    const store = useLauncherStore(pinia)
    const saved = vi.spyOn(store, 'saveConnection').mockResolvedValue(true)
    vi.spyOn(store, 'refreshModels').mockResolvedValue(undefined)
    const render = async (connection?: ModelConnection, play = true) => {
      const app = createSSRApp(ModelSettingsDialog, { open: true, play }).use(pinia).provide('launcher-embedded', true)
      let editor!: {
        draft: Partial<ModelConnection>
        save: () => Promise<void>
        startEdit: (c: ModelConnection) => void
      }
      app.mixin({
        serverPrefetch() {
          if (this.$parent) return
          editor = Reflect.get(this.$, 'setupState')
          if (connection) editor.startEdit(connection)
        },
      })
      const html = await renderToString(app)
      return { editor, html }
    }
    const { editor, html } = await render()
    expect(html).toContain('id="connection-tool-protocol"')
    for (const value of ['auto', 'native_multi', 'batch_single', 'legacy_single'])
      expect(html).toContain('value="' + value + '"')
    Object.assign(editor.draft, { name: 'Test', endpoint: 'http://localhost/v1', toolProtocolMode: mode })
    await editor.save()
    const connection = saved.mock.calls[0]![0]
    if (mode === 'auto') expect(connection).not.toHaveProperty('toolProtocolMode')
    else expect(connection.toolProtocolMode).toBe(mode)
    expect((await render(connection)).editor.draft.toolProtocolMode).toBe(mode)
    const embedding = await render({ ...connection, endpoint: 'http://localhost/v1/embeddings' }, false)
    expect(embedding.html).not.toContain('id="connection-tool-protocol"')
    await embedding.editor.save()
    expect(saved.mock.calls).toHaveLength(2)
    expect(saved.mock.calls[1]![0]).not.toHaveProperty('toolProtocolMode')
  },
)
