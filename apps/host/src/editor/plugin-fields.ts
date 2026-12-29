import { officialPackPlugins } from '../official-pack-metadata.ts'
import type { ConfigRecords } from '@perspectra/world-pack/editor-config'

type DeclaredHint = NonNullable<ConfigRecords['hints']>[number]
export type PluginFieldHint = { -readonly [K in keyof DeclaredHint]: DeclaredHint[K] }
// Reject unknown hint names from untyped plugins before forwarding them to a browser.
const pluginReferences: Record<NonNullable<PluginFieldHint['reference']>, true> = {
  character: true,
  npc: true,
  item: true,
  location: true,
  state: true,
  operation: true,
}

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
    if (typeof reference === 'string' && Object.hasOwn(pluginReferences, reference))
      hint.reference = reference as keyof typeof pluginReferences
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

/** Resolve display paths only after the Host has rejected an actual import.
 * An opaque generator may construct its own key. Never guess a path in that case. */
export function stateFieldPath(hints: readonly PluginFieldHint[], config: unknown, key: string) {
  const matches = new Set<string>()
  function visit(value: unknown, parts: readonly string[], path: string) {
    if (!parts.length) {
      if (value === key) matches.add(path)
      return
    }
    if (!value || typeof value !== 'object') return
    const [first, ...rest] = parts
    for (const segment of first === '*' ? Object.keys(value) : [first!])
      if (Object.hasOwn(value, segment))
        visit(
          (value as Record<string, unknown>)[segment],
          rest,
          path + '/' + segment.replaceAll('~', '~0').replaceAll('/', '~1'),
        )
  }
  for (const hint of hints) if (hint.reference === 'state') visit(config, hint.path, '')
  return matches.size === 1 ? [...matches][0]! : ''
}

export function referenceIssues(descriptor: { id: string }, config: unknown, key: string, message: string) {
  const hints = pluginFieldHints(descriptor.id, 'editorFields' in descriptor ? descriptor.editorFields : undefined)
  return [{ path: stateFieldPath(hints, config, key), message }]
}
