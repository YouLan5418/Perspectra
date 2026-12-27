import { AsyncLocalStorage } from 'node:async_hooks'
import type { CompiledWorldPackV5, PackPluginDescriptor } from '@perspectra/world-pack'
import type { ContentGenerator } from '@perspectra/sdk'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { loadHostPlugins } from './host-plugins.ts'
import { officialPackContent, officialPackPlugins } from './official-pack-metadata.ts'
import { resolvePackPlugins } from './pack-validation.ts'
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

export type AuthoringSelection = Awaited<ReturnType<typeof resolvePackPlugins>>

/** Resolve only pure content generators from the approved installation. A rules
 * descriptor with a similarly named function is not a content registration. */
function authoringGenerators({ approved }: AuthoringSelection, requireSavedData: boolean) {
  const generators = approved.flatMap(({ manifest, descriptor }) => {
    if (!manifest.services.includes('content')) return []
    if (isGenerator(descriptor)) return [descriptor]
    if (requireSavedData)
      throw new TypeError(descriptor.id + ' 需在 packPlugin 导出纯内容生成器，才能离线核验存档数据兼容性')
    return []
  })
  return [...generators, ...remainingOfficialContent(generators)]
}

// Build every editor menu from the same approved pure generators. No Cordis installer is run.
// The caller closes the returned content after reading its own projection.
export async function loadAuthoringContent(
  root: string,
  pack: CompiledWorldPackV5,
  options: { selection?: AuthoringSelection | undefined; repairAutonomy?: boolean } = {},
) {
  const { loadPackContent } = await import('./runtime/pack-content.ts')
  const settings = authoringPlugins()
  const selected = options.selection ?? (settings.length ? await resolvePackPlugins(pack, settings) : undefined)
  const { generators, catalog } = selected
    ? { generators: authoringGenerators(selected, false), catalog: selected.content }
    : { generators: officialPackContent, catalog: officialPackPlugins }
  // The autonomy form must remain accessible to repair its own invalid configuration.
  const descriptors = options.repairAutonomy
    ? catalog.map(p => (p.id === 'official-autonomy' ? { id: p.id, version: p.version, configFile: p.configFile! } : p))
    : catalog
  return loadPackContent(root, pack, generators, descriptors)
}

/** Reconstruct the saved gameplay contract from approved pure generators. Never call a
 * plugin's Cordis installer or open a game session to export or import a save. */
export async function storyValidationComposition(root: string, settings: readonly HostPluginSettings[] = []) {
  if (!settings.length) return
  const selected = await resolvePackPlugins(manifest(root), settings)
  return assembleRoleplay({ packPlugins: selected.content, content: authoringGenerators(selected, true) })
}
