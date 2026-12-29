import { AsyncLocalStorage } from 'node:async_hooks'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { loadHostPlugins } from './host-plugins.ts'
import { officialPackContent, officialPackPlugins, remainingOfficialContent } from './official-pack-metadata.ts'
import { approvedGenerators, resolvePackPlugins, type AuthoringSnapshot } from './pack-validation.ts'
import { manifest } from './pack-source.ts'
import { assembleRoleplay } from './official-bundle.ts'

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

export type AuthoringSelection = Awaited<ReturnType<typeof resolvePackPlugins>>

/** Resolve only pure content generators from the approved installation. A rules
 * descriptor with a similarly named function is not a content registration. */
function authoringGenerators({ approved }: AuthoringSelection, requireSavedData: boolean) {
  const generators = approvedGenerators(approved, requireSavedData)
  return [...generators, ...remainingOfficialContent(generators)]
}

// Build every editor menu from the same approved pure generators. No Cordis installer is run.
// The caller closes the returned content after reading its own projection.
export async function loadAuthoringContent(
  root: string,
  pack: CompiledWorldPackV5,
  options: {
    selection?: AuthoringSelection | undefined
    snapshot?: AuthoringSnapshot | undefined
    repairAutonomy?: boolean
  } = {},
) {
  const { loadPackContent, assembleGeneratedContent } = await import('./runtime/pack-content.ts')
  if (
    options.snapshot &&
    options.snapshot.pack === pack &&
    options.snapshot.selection === options.selection &&
    !options.repairAutonomy
  )
    return assembleGeneratedContent(root, pack, options.snapshot.products)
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
