import { AsyncLocalStorage } from 'node:async_hooks'
import type { CompiledWorldPackV5, PackPluginDescriptor } from '@perspectra/world-pack'
import type { ContentGenerator } from '@perspectra/sdk'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { loadHostPlugins } from './host-plugins.ts'
import { officialPackPlugins } from './official-pack-metadata.ts'
import { packValidationCatalog, resolvePackPlugins } from './pack-validation.ts'
import { manifest } from './pack-source.ts'
import { assembleRoleplay, remainingOfficialContent } from './official-bundle.ts'

// One command can traverse several authoring catalogs and a temporary export. Keep the
// operator's choice with that command, never on the pack, request body or a shared global.
const installation = new AsyncLocalStorage<readonly HostPluginSettings[]>()

export function withAuthoringPlugins<T>(settings: readonly HostPluginSettings[], run: () => T): T {
  return installation.run(settings, run)
}

export function authoringPlugins(): readonly HostPluginSettings[] {
  return installation.getStore() ?? []
}

/** Pure validation descriptors only. Authoring never activates a provider to populate a menu. */
export async function authoringCatalog(pack: CompiledWorldPackV5) {
  const settings = authoringPlugins()
  return settings.length ? packValidationCatalog(pack, settings) : officialPackPlugins
}

/** A separate installer per scripted run. Never activate the user's other Host modules,
 * supply their credentials or allow a selected module to replace the scripted model. */
export async function loadAuthoringGameplay(pack: CompiledWorldPackV5) {
  const settings = authoringPlugins()
  if (!settings.length) return
  const { approved, gameplayIds } = await resolvePackPlugins(pack, settings)
  if (!approved.length) return
  for (const { manifest } of approved) {
    if (
      manifest.services.some(service =>
        ['llm', 'memory', 'frontendServices', 'playerFeed', 'capabilities'].includes(service),
      )
    )
      throw new TypeError(manifest.id + ' 含模型、记忆或外围服务，请将玩法拆为独立插件后再做离线推演')
  }
  return loadHostPlugins(
    approved.map(({ setting }) => setting),
    {},
    {},
    { gameplayIds },
  )
}

function isGenerator(descriptor: PackPluginDescriptor): descriptor is ContentGenerator {
  return (
    typeof descriptor.configFile === 'string' && 'generate' in descriptor && typeof descriptor.generate === 'function'
  )
}

/** Reconstruct the saved gameplay contract from approved pure generators. Never call a
 * plugin's Cordis installer or open a game session to export or import a save. */
export async function storyValidationComposition(root: string, settings: readonly HostPluginSettings[] = []) {
  if (!settings.length) return
  const { content, approved } = await resolvePackPlugins(manifest(root), settings)
  const generators = approved.flatMap(({ manifest, descriptor }) => {
    if (!manifest.services.includes('content')) return []
    if (!isGenerator(descriptor))
      throw new TypeError(descriptor.id + ' 需在 packPlugin 导出纯内容生成器，才能离线核验存档数据兼容性')
    return [descriptor]
  })
  return assembleRoleplay({ packPlugins: content, content: [...generators, ...remainingOfficialContent(generators)] })
}
