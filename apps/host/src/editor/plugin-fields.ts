import { officialPackPlugins } from '../official-pack-metadata.ts'
import type { ConfigRecords } from '@perspectra/world-pack/editor-config'

export type PluginFieldHint = NonNullable<ConfigRecords['hints']>[number]

/** A display-only projection of the selected descriptor. No changes to the validation schema or saved config. */
export function pluginFieldHints(id: string, input?: unknown): PluginFieldHint[] {
  input ??= officialPackPlugins.find(plugin => plugin.id === id)?.editorFields
  if (!Array.isArray(input)) return []
  const hints: PluginFieldHint[] = []
  for (const field of input) {
    if (!field || typeof field !== 'object') continue
    const { path, title, reference, choices } = field
    if (!Array.isArray(path) || !path.length || !path.every(p => typeof p === 'string' && p.length)) continue
    const hint: PluginFieldHint = { path: [...path] }
    if (typeof title === 'string' && title.trim()) hint.title = title.trim()
    if (reference === 'npc' || reference === 'character' || reference === 'item' || reference === 'location')
      hint.reference = reference
    if (choices && typeof choices === 'object' && !Array.isArray(choices)) {
      const names = Object.entries(choices).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim(),
      )
      if (names.length) hint.choices = Object.fromEntries(names)
    }
    if (hint.title || hint.reference || hint.choices) hints.push(hint)
  }
  return hints
}
