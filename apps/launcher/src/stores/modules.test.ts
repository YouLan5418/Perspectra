import { expect, it } from 'vitest'
import type { HostPluginSettings } from '@perspectra/host/plugin-settings'
import type { PluginManifestInfo } from '../core-types.ts'
import { filledPluginId, moduleRows, pickProvider } from './modules'

const manifest = (name: string, ...services: string[]) =>
  ({ manifest: { id: 'stable-id', name, version: '1.0.0', services } }) as unknown as PluginManifestInfo
const plugin = (id: string, enabled = true, nativeAllowed = true): HostPluginSettings => ({
  id,
  path: `D:/plugins/${id}.mjs`,
  nativeAllowed,
  enabled,
})
const row = (rows: ReturnType<typeof moduleRows>, seam: string) => rows.find(item => item.seam === seam)!

it('shows the official default when no plugin provides a seam', () => {
  const rows = moduleRows([plugin('tts')], { tts: manifest('语音', 'frontendServices') })
  expect(row(rows, 'scheduler')).toMatchObject({ effective: '官方默认', conflict: false, providers: [] })
  expect(row(rows, 'rules').effective).toBe('无')
  expect(row(rows, 'decisions').effective).toBe('无额外插件')
  expect(row(rows, 'scheduler').chip).toBe('official-scheduler')
  expect(row(rows, 'characterLoop').chip).toBe('official-character-loop')
  expect(row(rows, 'rules').chip).toBe('')
})

it('previews lightweight memory when selected and yields to an allowed native memory plugin', () => {
  const manifests = { memory: manifest('自定义记忆', 'memory') }
  expect(row(moduleRows([], manifests, true), 'memory')).toMatchObject({
    defaultLabel: '轻量模式（无长期记忆）',
    effective: '轻量模式（无长期记忆）',
    chip: 'official-memory-none',
  })
  expect(row(moduleRows([plugin('memory')], manifests, true), 'memory')).toMatchObject({
    effective: '自定义记忆',
    chip: 'memory',
  })
})

it('selects a character loop and excludes an entire conflicting plugin', () => {
  const plugins = [plugin('first'), plugin('second')]
  const manifests = {
    first: manifest('一次续写', 'characterLoop'),
    second: manifest('另一循环', 'characterLoop', 'rules'),
  }
  const rows = moduleRows(plugins, manifests)
  expect(row(rows, 'characterLoop')).toMatchObject({ effective: '插件冲突', conflict: true, chip: '' })
  expect(row(rows, 'rules').effective).toBe('无')
  pickProvider(plugins, row(rows, 'characterLoop'), 'second')
  expect(row(moduleRows(plugins, manifests), 'characterLoop').chip).toBe('second')
})

it('marks all conflicting providers instead of predicting a winner', () => {
  const rows = moduleRows([plugin('a', false), plugin('b'), plugin('c')], {
    a: manifest('甲', 'memory'),
    b: manifest('乙', 'memory'),
    c: manifest('丙', 'memory'),
  })
  expect(row(rows, 'memory')).toMatchObject({ effective: '插件冲突', conflict: true })
  expect(row(rows, 'memory').providers).toHaveLength(3)
  expect(row(rows, 'memory').chip).toBe('')
})

it('stacks decisions and rules without a conflict', () => {
  const rows = moduleRows([plugin('a'), plugin('b')], { a: manifest('甲', 'rules'), b: manifest('乙', 'rules') })
  expect(row(rows, 'rules')).toMatchObject({ effective: '甲、乙', conflict: false })
})

it('excludes every service of a plugin blocked by a single-provider conflict', () => {
  const rows = moduleRows([plugin('a'), plugin('b'), plugin('c')], {
    a: manifest('甲', 'scheduler'),
    b: manifest('乙', 'scheduler', 'memory', 'rules'),
    c: manifest('丙', 'memory'),
  })
  expect(row(rows, 'scheduler').effective).toBe('插件冲突')
  expect(row(rows, 'memory').effective).toBe('插件冲突')
  expect(row(rows, 'rules').effective).toBe('无')
  expect(row(rows, 'rules').conflict).toBe(true)
})

it('ignores a plugin whose manifest is missing, invalid or lacks a stable ID', () => {
  const rows = moduleRows([plugin('a'), plugin('b'), plugin('c')], {
    a: { missing: true },
    b: { error: '坏了' },
    c: { manifest: { name: '无 ID', services: ['memory'] } },
  })
  expect(row(rows, 'memory').providers).toEqual([])
})

it('never treats a selected plugin as allowed until native consent is present', () => {
  const plugins = [plugin('denied', true, false)]
  const manifests = { denied: manifest('未允许', 'memory') }
  const rows = moduleRows(plugins, manifests)
  expect(row(rows, 'memory')).toMatchObject({
    effective: '官方默认',
    conflict: false,
    chip: 'official-memory-core',
  })
  expect(row(rows, 'memory').providers[0]).toMatchObject({ enabled: true, nativeAllowed: false, effective: false })
  pickProvider(plugins, row(rows, 'memory'), 'denied')
  expect(plugins[0]).toMatchObject({ nativeAllowed: false, enabled: false })
})

it('rejects a programmatic unallowed pick without changing the current provider', () => {
  const plugins = [plugin('allowed'), plugin('denied', false, false)]
  const manifests = { allowed: manifest('已允许', 'memory'), denied: manifest('未允许', 'memory') }
  pickProvider(plugins, row(moduleRows(plugins, manifests), 'memory'), 'denied')
  expect(plugins.map(item => [item.nativeAllowed, item.enabled])).toEqual([
    [true, true],
    [false, false],
  ])
  expect(row(moduleRows(plugins, manifests), 'memory').effective).toBe('已允许')
})

it('disables the other providers when the player picks one', () => {
  const plugins = [plugin('a'), plugin('b'), plugin('tts')]
  const manifests = {
    a: manifest('甲', 'memory'),
    b: manifest('乙', 'memory'),
    tts: manifest('语音', 'frontendServices'),
  }
  pickProvider(plugins, row(moduleRows(plugins, manifests), 'memory'), 'b')
  expect(plugins.map(item => item.enabled)).toEqual([false, true, true])
  pickProvider(plugins, row(moduleRows(plugins, manifests), 'memory'), null)
  expect(plugins.map(item => item.enabled)).toEqual([false, false, true])
})

const NEW_ID = 'plugin-6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10'

it('names a plugin that was just added after its manifest', () => {
  expect(filledPluginId(NEW_ID, 'simple-llm', [])).toBe('simple-llm')
})

// Its secrets are stored under the saved id, and saving under another id deletes them.
it('leaves the id of a saved plugin alone', () => {
  expect(filledPluginId(NEW_ID, 'simple-llm', [NEW_ID])).toBe(NEW_ID)
})

it('leaves an id the player typed alone', () => {
  expect(filledPluginId('my-voice', 'simple-llm', [])).toBe('my-voice')
})

it('shows official presets for a transport and conflicts it with a full channel', () => {
  const transport = {
    manifest: { id: 'transport', name: '发送适配器', services: ['llm'], llmMode: 'transport' as const },
  }
  const rows = moduleRows([plugin('transport'), plugin('full')], { transport, full: manifest('完整通道', 'llm') })
  expect(row(moduleRows([plugin('transport')], { transport }), 'llm').effective).toBe('官方预设 + 发送适配器')
  expect(row(rows, 'llm').effective).toBe('插件冲突')
  expect(row(rows, 'llm').blocked).toEqual(['发送适配器', '完整通道'])
  const chosen = [plugin('transport'), plugin('full')]
  pickProvider(chosen, row(rows, 'llm'), 'full')
  expect(chosen.map(item => item.enabled)).toEqual([false, true])
})

it('A33 a singleton conflict blocks both providers, including the first choice', () => {
  const plugins = [plugin('a'), plugin('b')]
  const conflicts = row(
    moduleRows(plugins, { a: manifest('甲', 'scheduler'), b: manifest('乙', 'scheduler') }),
    'scheduler',
  )
  expect(conflicts.providers.filter(p => p.effective)).toEqual([])
  expect(conflicts.blocked).toEqual(['甲', '乙'])
  expect(conflicts.conflict).toBe(true)
  expect(conflicts.effective).toContain('冲突')
})
it('A33 an additive wakeup remains enabled while picking a scheduler', () => {
  const plugins = [plugin('a'), plugin('b')]
  const rows = moduleRows(plugins, {
    a: manifest('主调度', 'scheduler'),
    b: { manifest: { id: 'wakeup', name: '唤醒', services: ['scheduler'], schedulerMode: 'wakeup' } },
  })
  expect(row(rows, 'scheduler')).toMatchObject({ effective: '主调度', conflict: false })
  expect(row(rows, 'wakeups')).toMatchObject({ effective: '唤醒', single: false })
  pickProvider(plugins, row(rows, 'scheduler'), 'a')
  expect(plugins.map(p => p.enabled)).toEqual([true, true])
})
