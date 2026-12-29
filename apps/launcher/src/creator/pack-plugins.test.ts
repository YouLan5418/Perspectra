import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { PluginConfigBook } from '../../../host/src/editor/plugin-config.ts'
import { selectEditorWorkspace } from './editor-api.ts'
import PackPlugins from './PackPlugins.vue'
import { usePackPlugins } from './pack-plugins.ts'

function fixture(): PluginConfigBook {
  return {
    packId: 'garden' as PluginConfigBook['packId'],
    packHash: 'sha256:first',
    entries: [
      {
        id: 'visitor',
        title: '来客',
        path: 'visitor.json',
        text: JSON.stringify({ level: 3, extra: { nested: [false, 0, null] } }),
        schema: { type: 'object', properties: { level: { type: 'integer' } }, required: ['level'] },
        hints: [{ path: ['level'], title: '来客等级' }],
      },
      {
        id: 'scripts/gameplay',
        title: '包内玩法脚本 · lottery',
        path: 'worldpack.source.json#/scripts/gameplay/config',
        text: JSON.stringify({ prize: '扇子' }),
        schema: { type: 'object', properties: { prize: { anyOf: [{ type: 'string' }, { type: 'number' }] } } },
        hints: [],
      },
    ],
    dedicated: [{ id: 'official-rpg', section: 'gameplay', title: 'RPG 玩法' }],
    selectedPlugins: ['official-rpg', 'visitor', 'no-config'],
    unavailable: { 'no-config': '未声明配置文件' },
    validation: '',
    characters: [],
    locations: [],
    items: [],
    player: '',
  }
}

function editor(...responses: Response[]) {
  const requests: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return responses.shift()
  })
  selectEditorWorkspace('project')
  return { ...usePackPlugins('garden'), requests }
}

afterEach(() => {
  selectEditorWorkspace('')
  vi.unstubAllGlobals()
})

it('renders plugin fields from hints, links dedicated pages once, and explains unconfigured plugins', async () => {
  editor(Response.json(fixture()))
  const app = createSSRApp(PackPlugins, { packId: 'garden' })
  app.mixin({
    async serverPrefetch() {
      if (!this.$parent) await Reflect.get(Reflect.get(this.$, 'setupState'), 'reload')()
    },
  })
  const html = await renderToString(app)
  expect(html).toContain('来客等级')
  expect(html).toContain('value="3"')
  expect(html).toContain('包内玩法脚本')
  expect(html.match(/RPG 玩法/g)).toHaveLength(1)
  expect(html).toContain('未提供通用配置的插件（1）')
  expect(html).toContain('no-config · 未声明配置文件')
})

it('saves on plugin switch and workbench exit, retaining hidden fields and the new pack hash', async () => {
  const next = { ...fixture(), packHash: 'sha256:second' }
  const plugin = editor(Response.json(fixture()), Response.json(next), Response.json(next))
  await plugin.reload()
  expect(plugin.source.value).toBe(false)
  plugin.text.value = JSON.stringify({ ...plugin.value.value, level: 4 })
  await plugin.select('scripts/gameplay')
  expect(plugin.source.value).toBe(true)
  expect(plugin.canUseForm.value).toBe(false)
  plugin.text.value = '{"prize":12}'
  await plugin.flush()
  expect(plugin.dirty.value).toBe(false)
  expect(plugin.requests).toEqual([
    { operation: 'plugin-configs', workspace: 'project' },
    {
      operation: 'plugin-config-save',
      workspace: 'project',
      id: 'visitor',
      packHash: 'sha256:first',
      value: { level: 4, extra: { nested: [false, 0, null] } },
    },
    {
      operation: 'plugin-config-save',
      workspace: 'project',
      id: 'scripts/gameplay',
      packHash: 'sha256:second',
      value: { prize: 12 },
    },
  ])
})

it('keeps malformed JSON on screen and blocks navigation until the draft is fixed', async () => {
  const plugin = editor(Response.json(fixture()))
  await plugin.reload()
  plugin.source.value = true
  plugin.text.value = '{'
  await plugin.select('scripts/gameplay')
  expect(plugin.entry.value?.id).toBe('visitor')
  await expect(plugin.flush()).rejects.toThrow('JSON 对象')
  expect(plugin.text.value).toBe('{')
  expect(plugin.requests).toHaveLength(1)
})

it('retains a conflicted draft, then clears stale entries when a confirmed reload fails', async () => {
  const plugin = editor(
    Response.json(fixture()),
    Response.json({ error: '文件已变动' }, { status: 409 }),
    Response.json({ error: '无法读取' }, { status: 403 }),
    Response.json(fixture()),
  )
  await plugin.reload()
  plugin.text.value = '{"level":42}'
  await expect(plugin.flush()).rejects.toThrow('文件已变动')
  expect(plugin.conflict.value).toBe(true)
  expect(plugin.text.value).toBe('{"level":42}')
  expect(plugin.dirty.value).toBe(true)
  await plugin.reload()
  expect(plugin.error.value).toBe('无法读取')
  expect(plugin.entry.value).toBeUndefined()
  await plugin.reload()
  expect(plugin.error.value).toBe('')
  expect(plugin.conflict.value).toBe(false)
  expect(plugin.dirty.value).toBe(false)
})

it('ignores late responses from the previous workspace and refuses to write into another project', async () => {
  const plugin = editor(Response.json(fixture()), Response.json(fixture()))
  const pending = plugin.reload()
  selectEditorWorkspace('other')
  await pending
  expect(plugin.book.value).toBeUndefined()
  selectEditorWorkspace('project')
  await plugin.reload()
  plugin.text.value = '{"level":4}'
  selectEditorWorkspace('other')
  await expect(plugin.flush()).rejects.toThrow('工程已更换')
  expect(plugin.requests).toHaveLength(2)
})

it('opens a specific plugin from the capability directory and never substitutes another after a stale link', async () => {
  const available = fixture()
  const next = { ...available, entries: [available.entries[0]!] }
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValueOnce(Response.json(available)).mockResolvedValueOnce(Response.json(next)),
  )
  const page = usePackPlugins('garden', 'scripts/gameplay')
  await page.reload()
  expect(page.entry.value?.id).toBe('scripts/gameplay')
  await page.reload()
  expect(page.entry.value).toBeUndefined()
  expect(page.error.value).toContain('已不可在此编辑')
})

it('opens the registered cards editor after explicit activation and retires the seat picker', async () => {
  const ready = fixture()
  ready.entries.push({
    ...ready.entries[0]!,
    id: 'official-cards',
    title: '纸牌',
    path: 'cards.json',
    text: JSON.stringify({ npcIds: ['a', 'b'] }),
  })
  ready.selectedPlugins.push('official-cards')
  const plugin = editor(
    Response.json(fixture()),
    Response.json({
      enabled: false,
      configExists: false,
      config: null,
      file: 'cards.json',
      characters: [],
      player: 'p',
    }),
    Response.json({}),
    Response.json(ready),
  )
  await plugin.reload()
  await plugin.prepareCards()
  plugin.seats.value = ['a', 'b']
  expect(plugin.dirty.value).toBe(true)
  await expect(plugin.flush()).rejects.toThrow('启用牌桌')
  expect(plugin.requests).toHaveLength(2)
  expect(plugin.seats.value).toEqual(['a', 'b'])
  await plugin.enableCards()
  expect(plugin.dirty.value).toBe(false)
  expect(plugin.entry.value?.id).toBe('official-cards')
  expect(plugin.cards.value).toBeUndefined()
  expect(plugin.requests).toEqual([
    { operation: 'plugin-configs', workspace: 'project' },
    { operation: 'cards', workspace: 'project' },
    { operation: 'cards-enable', workspace: 'project', npcIds: ['a', 'b'], base: null, file: 'cards.json' },
    { operation: 'plugin-configs', workspace: 'project' },
  ])
})

it('cancels an incomplete seat selection without activating the plugin or discarding the loaded book', async () => {
  const plugin = editor(
    Response.json(fixture()),
    Response.json({ enabled: false, configExists: false, file: 'cards.json', config: null }),
  )
  await plugin.reload()
  await plugin.prepareCards()
  plugin.seats.value = ['a']
  await expect(plugin.flush()).rejects.toThrow('启用牌桌')
  await plugin.cancelCards()
  expect(plugin.dirty.value).toBe(false)
  expect(plugin.cards.value).toBeUndefined()
  expect(plugin.seats.value).toEqual([])
  expect(plugin.entry.value?.id).toBe('visitor')
  expect(plugin.requests).toHaveLength(2)
})
