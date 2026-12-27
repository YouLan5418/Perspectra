import { readFile } from 'node:fs/promises'
import type { PluginManifest } from '@perspectra/sdk'
import { parsePluginManifest, pluginManifestPath } from './host-plugin-manifest.ts'

export const PACK_PLUGIN_MANIFEST_ID_REQUIRED = '世界包入口需要有稳定 ID 的静态插件清单'

/** Reads `<entry>.plugin.json` without importing the plugin. The caller decides whether a manifest is required. */
export async function readPluginManifest(entry: string): Promise<PluginManifest | undefined> {
  let text: string
  try {
    text = await readFile(pluginManifestPath(entry), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new TypeError('插件清单无法读取。')
  }
  if (text.length > 65536) throw new TypeError('插件清单超过 64 KiB。')
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new TypeError('插件清单不是有效的 JSON。')
  }
  return parsePluginManifest(data)
}
