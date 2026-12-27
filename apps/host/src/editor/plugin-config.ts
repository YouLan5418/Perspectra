import { existsSync, realpathSync } from 'node:fs'
import { selectedPluginConfig } from '@perspectra/world-pack'
import { authoringPlugins } from '../authoring-installation.ts'
import { inspectPackConfiguration, savePackConfiguration, type PackConfigSelection } from '../pack-config.ts'
import { manifestFile, packPath } from '../pack-source.ts'
import { lockedPackAsset } from '../runtime/pack-modules.ts'
import { interactionsFile, isGeneratedGameplayScript } from './interaction-compiler.ts'
import { pluginFieldHints } from './plugin-fields.ts'

// A dedicated editor owns both the plugin and its selected file, including aliases.
const pages = [
  { id: 'official-rpg', section: 'gameplay', title: 'RPG 玩法' },
  { id: 'official-trpg', section: 'trpg', title: 'TRPG 跑团' },
  { id: 'official-communication', section: 'communication', title: '角色通讯录' },
  { id: 'official-world-events', section: 'rules', title: '变量与世界事件' },
  { id: 'official-dice', section: 'tables', title: '遭遇与委托表' },
  { id: 'official-autonomy', section: 'autonomy', title: '角色自主机会' },
] as const

function unavailableReason(root: string, { pack, catalog }: PackConfigSelection, id: string, file: string) {
  if (id === 'scripts/gameplay') {
    const script = pack.scripts?.gameplay
    if (
      !script ||
      existsSync(packPath(root, interactionsFile)) ||
      isGeneratedGameplayScript(lockedPackAsset(root, pack, script.entry))
    )
      return '此脚本由互动专页管理。'
    return ''
  }
  if (file === manifestFile) return '不能将源包清单作为插件配置。'
  if (file === 'frontend/stage.json' || file === 'frontend/components.json') return '此文件由舞台专页管理。'
  const owner = pages.find(page => {
    if (id === page.id) return true
    if (!Object.hasOwn(pack.plugins ?? {}, page.id)) return false
    const descriptor = catalog.find(plugin => plugin.id === page.id)
    return descriptor && selectedPluginConfig(pack, descriptor) === file
  })
  return owner ? '此文件由「' + owner.title + '」专页管理。' : ''
}

export async function pluginConfigBook(source: string) {
  const root = realpathSync(source)
  const selection = await inspectPackConfiguration(root, authoringPlugins())
  const { pack, catalog, document } = selection
  const selectedPlugins = Object.keys(pack.plugins ?? {})
  const dedicated = pages.filter(page => selectedPlugins.includes(page.id))
  const unavailable: Record<string, string> = {}
  for (const id of selectedPlugins) {
    if (dedicated.some(page => page.id === id) || document.entries.some(entry => entry.id === id)) continue
    const descriptor = catalog.find(plugin => plugin.id === id)
    unavailable[id] = descriptor?.configSchema ? '未指定配置文件。' : '未声明配置结构。'
  }
  const entries = document.entries
    .filter(entry => {
      if (dedicated.some(page => page.id === entry.id)) return false
      const reason = unavailableReason(root, selection, entry.id, entry.path)
      if (reason) unavailable[entry.id] = reason
      return !reason
    })
    .map(entry => {
      const descriptor = catalog.find(plugin => plugin.id === entry.id)
      const fields = descriptor && 'editorFields' in descriptor ? descriptor.editorFields : undefined
      const title = typeof entry.schema.title === 'string' ? entry.schema.title.trim() : ''
      return {
        ...entry,
        title:
          entry.id === 'official-cards'
            ? '纸牌玩法'
            : entry.id === 'scripts/gameplay'
              ? '包内玩法脚本 · ' + entry.title
              : title || entry.title,
        hints: pluginFieldHints(entry.id, fields),
      }
    })
  return {
    ...document,
    entries,
    selectedPlugins,
    dedicated,
    unavailable,
    player: pack.content.playerSlots[0]?.characterId ?? '',
    characters: pack.content.characters.map(c => ({ id: c.characterId, name: c.displayName })),
    locations: pack.content.locations.map(l => ({ id: l.locationId, name: l.name })),
    items: pack.content.entities.map(e => ({ id: e.entityId, name: e.name ?? e.entityId })),
  }
}

export type PluginConfigBook = Awaited<ReturnType<typeof pluginConfigBook>>

export async function savePluginConfig(source: string, body: Record<string, unknown>, assertWritable: () => void) {
  const root = realpathSync(source)
  const { id, packHash, value } = body
  if (typeof id !== 'string' || !id || typeof packHash !== 'string' || !packHash)
    throw new TypeError('需要插件标识和源包版本。')
  await savePackConfiguration(root, authoringPlugins(), { id, packHash, value }, assertWritable, (selection, file) => {
    const reason = unavailableReason(root, selection, id, file)
    if (reason) throw new TypeError(reason)
  })
  return pluginConfigBook(root)
}
