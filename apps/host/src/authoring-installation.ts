import { AsyncLocalStorage } from 'node:async_hooks'
import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { officialPackPlugins } from './official-pack-metadata.ts'
import { packValidationCatalog } from './pack-validation.ts'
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

/** Pure validation descriptors only. Authoring never activates a provider to populate a menu. */
export async function authoringCatalog(pack: CompiledWorldPackV5) {
  const settings = authoringPlugins()
  return settings.length ? packValidationCatalog(pack, settings) : officialPackPlugins
}

/** Transfer checks retain the existing gameplay-data compatibility gate. Load approved
 * validators only; exporting a save must never start native services or a game session. */
export async function storyValidationComposition(root: string, settings: readonly HostPluginSettings[] = []) {
  if (!settings.length) return
  return assembleRoleplay({ packPlugins: await packValidationCatalog(manifest(root), settings) })
}
