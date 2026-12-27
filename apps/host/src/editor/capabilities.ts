import { realpathSync } from 'node:fs'
import type { AuthoringCapability } from '../authoring-registry.ts'
import { capabilityContent } from './capability-content.ts'
import { pluginEditor } from './plugin-config.ts'

export interface ProjectCapabilities {
  packId: string
  packHash: string
  entries: AuthoringCapability[]
  warnings: string[]
}

/** Only authoring declarations leave the host. No config values, callbacks or installed host settings. */
export async function projectCapabilities(source: string): Promise<ProjectCapabilities> {
  const root = realpathSync(source)
  const { pack, selection, registry, warnings } = await capabilityContent(root)
  const context = { pack, catalog: selection.content }
  const entries = registry
    .list()
    .map(entry => (entry.kind === 'plugin' ? { ...entry, ...pluginEditor(root, context, entry.key) } : entry))
  return { packId: pack.packId, packHash: pack.packHash, entries, warnings }
}

export async function queryCapabilities(root: string, id: unknown) {
  if (id !== undefined && (typeof id !== 'string' || !id)) throw new TypeError('需要完整的工程能力标识。')
  const catalog = await projectCapabilities(root)
  if (id === undefined) return catalog
  const entry = catalog.entries.find(e => e.id === id)
  if (!entry) throw new TypeError('当前工程没有这项能力：' + id)
  return { ...catalog, entries: [entry] }
}
