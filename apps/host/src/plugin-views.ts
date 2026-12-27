import type { PackPluginDescriptor } from '@perspectra/world-pack'
import type { ConfigField } from '@perspectra/world-pack/editor-config'

export interface PluginEditorField {
  key: string
  control: 'auto' | 'radio' | 'slider' | 'multiline'
  help?: string
}
export interface PluginEditorView {
  title: string
  groups: { title: string; fields: PluginEditorField[] }[]
}
interface DebugField {
  key: string
  label: string
  display: 'value' | 'badge' | 'meter'
  max?: number
}
export interface PluginDebugView {
  pluginId: string
  title: string
  fields: (DebugField & { owner: 'public' | 'character' })[]
}

export const cardPluginViews = {
  editorView: {
    title: '牌桌设置',
    groups: [
      {
        title: '座次与出牌',
        fields: [
          { key: 'npcIds', help: '按入座顺序选择参与者，玩家自动入座。' },
          { key: 'npcMode', control: 'radio' },
        ],
      },
      {
        title: '竞价与复盘',
        fields: [
          { key: 'reward', help: '启用后可在运行观察的「状态」页查看纸灯积分。' },
          { key: 'seed', help: '填写同一随机种子可复现开局发牌。' },
        ],
      },
    ],
  },
  debugView: { title: '牌桌积分', fields: [{ key: 'cards-credit', label: '纸灯积分', display: 'badge' }] },
} as const

type Descriptor = Pick<PackPluginDescriptor, 'id' | 'configSchema'>
interface Views {
  editor?: PluginEditorView
  debug?: { title: string; fields: DebugField[] }
  warnings: string[]
}

// Rebuild a bounded data-only description. Neither getters nor callbacks become UI controls.
function invalid(): never {
  throw new TypeError('无效的插件视图声明')
}
function data(input: object, key: string) {
  const prop = Object.getOwnPropertyDescriptor(input, key)
  if (prop && !('value' in prop)) invalid()
  return prop?.value as unknown
}
function record(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid()
  if (Reflect.ownKeys(input).some(key => typeof key !== 'string' || !keys.includes(key))) invalid()
  return Object.fromEntries(keys.map(key => [key, data(input, key)]))
}
function list(input: unknown, max: number) {
  if (!Array.isArray(input) || !input.length || input.length > max) invalid()
  return Array.from({ length: input.length }, (_, i) => data(input, String(i)))
}
function text(input: unknown, limit = 80) {
  if (typeof input !== 'string' || !input.trim() || input.length > limit) invalid()
  return input.trim()
}
function unique(input: unknown, keys: Set<string>) {
  const key = text(input, 128)
  if (key !== input || keys.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) invalid()
  keys.add(key)
  return key
}

function editorView(raw: unknown, descriptor: Descriptor): PluginEditorView {
  const schema = descriptor.configSchema as ConfigField | undefined
  if (schema?.type !== 'object' || !schema.properties) invalid()
  const properties = schema.properties
  const view = record(raw, ['title', 'groups'])
  const keys = new Set<string>()
  const groups = list(view.groups, 16).map(item => {
    const group = record(item, ['title', 'fields'])
    const fields = list(group.fields, 32).map((value): PluginEditorField => {
      const spec = record(value, ['key', 'control', 'help'])
      const key = unique(spec.key, keys)
      if (!Object.hasOwn(properties, key)) invalid()
      const field = properties[key]!
      const control = spec.control === undefined ? 'auto' : spec.control
      if (control !== 'auto' && control !== 'radio' && control !== 'slider' && control !== 'multiline') invalid()
      if (control !== 'auto' && (field.const !== undefined || field.oneOf || field.anyOf)) invalid()
      if (control === 'radio' && (!Array.isArray(field.enum) || !field.enum.length || field.enum.length > 12)) invalid()
      if (control === 'multiline' && (field.type !== 'string' || field.enum)) invalid()
      if (
        control === 'slider' &&
        (field.enum ||
          field.type !== 'integer' ||
          !Number.isSafeInteger(field.minimum) ||
          !Number.isSafeInteger(field.maximum) ||
          field.minimum! >= field.maximum!)
      )
        invalid()
      return { key, control, ...(spec.help === undefined ? {} : { help: text(spec.help, 240) }) }
    })
    return { title: text(group.title), fields }
  })
  return { title: text(view.title), groups }
}

function debugView(raw: unknown): NonNullable<Views['debug']> {
  const view = record(raw, ['title', 'fields'])
  const keys = new Set<string>()
  const fields = list(view.fields, 32).map((item): DebugField => {
    const spec = record(item, ['key', 'label', 'display', 'max'])
    const key = unique(spec.key, keys)
    const display = spec.display === undefined ? 'value' : spec.display
    if (display !== 'value' && display !== 'badge' && display !== 'meter') invalid()
    const max = spec.max
    if (display === 'meter' ? typeof max !== 'number' || !Number.isFinite(max) || max <= 0 : max !== undefined)
      invalid()
    return { key, label: text(spec.label), display, ...(typeof max === 'number' ? { max } : {}) }
  })
  return { title: text(view.title), fields }
}

/** Invalid presentation must not block repairing the config or loading a playable world. */
export function pluginViews<T extends Descriptor>(descriptor: T): Views {
  const views: Views = { warnings: [] }
  for (const key of ['editorView', 'debugView'] as const) {
    try {
      const input = data(descriptor, key)
      if (input === undefined) continue
      if (key === 'editorView') views.editor = editorView(input, descriptor)
      else views.debug = debugView(input)
    } catch (e) {
      if (!(e instanceof TypeError)) throw e
      views.warnings.push(
        key === 'editorView'
          ? '插件专用编辑面板声明无效，请使用字段表单或完整 JSON。'
          : '插件调试视图声明无效，已停用该视图。',
      )
    }
  }
  return views
}

/** Resolve against this generator's actual products only. Scope comes from the host, never the plugin's layout. */
export function bindDebugView(
  descriptor: Descriptor,
  statuses: readonly { key: string; type: string; owner: string }[],
): PluginDebugView | undefined {
  const { debug } = pluginViews(descriptor)
  if (!debug) return
  const fields: PluginDebugView['fields'] = []
  for (const field of debug.fields) {
    const state = statuses.find(s => s.key === field.key)
    if (!state || (state.owner !== 'public' && state.owner !== 'character')) continue
    if (field.display === 'meter' && state.type !== 'number') continue
    fields.push({ ...field, owner: state.owner })
  }
  return fields.length ? { pluginId: descriptor.id, title: debug.title, fields } : undefined
}
