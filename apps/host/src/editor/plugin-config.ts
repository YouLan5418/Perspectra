import { officialPackPlugins } from '../official-pack-metadata.ts'
import { projectRegistry } from '../authoring-registry.ts'
import { existsSync, realpathSync } from 'node:fs'
import { selectedPluginConfig } from '@perspectra/world-pack'
import { authoringPlugins } from '../authoring-installation.ts'
import { inspectPackConfiguration, savePackConfiguration, type PackConfigSelection } from '../pack-config.ts'
import { manifestFile, packPath } from '../pack-source.ts'
import { lockedPackAsset } from '../runtime/pack-modules.ts'
import { interactionsFile, isGeneratedGameplayScript } from './interaction-compiler.ts'
import { pluginViews } from '../plugin-views.ts'
import { pluginFieldHints } from './plugin-fields.ts'

// A dedicated editor owns both the plugin and its selected file, including aliases.
const pages = officialPackPlugins.flatMap(({ id, title, section }) => (section ? [{ id, title, section }] : []))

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

// Saving rechecks ownership against the staged source. Listing never grants permission to write.
export function pluginEditor(root: string, selection: PackConfigSelection, id: string) {
  const page = pages.find(p => p.id === id)
  if (page) return { route: page.section }
  const descriptor = selection.catalog.find(p => p.id === id)
  const script = id === 'scripts/gameplay'
  if (!script && !descriptor?.configSchema) return { reason: '未声明配置结构。' }
  const file = script ? manifestFile : selectedPluginConfig(selection.pack, descriptor!)
  if (!file) return { reason: '未指定配置文件。' }
  const reason = unavailableReason(root, selection, id, file)
  return reason ? { reason } : { route: 'plugins' as const }
}

export async function pluginConfigBook(source: string) {
  const root = realpathSync(source)
  const selection = await inspectPackConfiguration(root, authoringPlugins())
  const { pack, catalog, document, scriptInfo } = selection
  // Listing remains available for invalid configs. Generating playable content would block repairs.
  const registry = projectRegistry(pack, { content: catalog }, scriptInfo)
  const plugins = registry.list('plugin')
  const selectedPlugins = plugins.filter(p => p.source.kind !== 'script').map(p => p.key)
  const dedicated = pages.filter(page => selectedPlugins.includes(page.id))
  const editors = new Map(plugins.map(p => [p.key, pluginEditor(root, selection, p.key)]))
  const unavailable: Record<string, string> = Object.fromEntries(
    [...editors].flatMap(([id, editor]) => (editor.reason ? [[id, editor.reason]] : [])),
  )
  const entries = document.entries
    .filter(entry => editors.get(entry.id)?.route === 'plugins')
    .map(entry => {
      const descriptor = catalog.find(plugin => plugin.id === entry.id)
      const fields = descriptor && 'editorFields' in descriptor ? descriptor.editorFields : undefined
      const views = descriptor ? pluginViews(descriptor) : undefined
      return {
        ...entry,
        title: registry.get('plugin', entry.id)!.title,
        hints: pluginFieldHints(entry.id, fields),
        ...(views?.editor ? { editorView: views.editor } : {}),
        ...(views?.warnings.length ? { viewWarnings: views.warnings } : {}),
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
