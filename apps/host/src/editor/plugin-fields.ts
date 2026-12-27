import type { ConfigRecords } from '@perspectra/world-pack/editor-config'

export type PluginFieldHint = NonNullable<ConfigRecords['hints']>[number]

const cards: PluginFieldHint[] = [
  { path: ['npcIds'], title: '参与角色' },
  { path: ['npcIds', '*'], reference: 'npc', title: '参与角色' },
  { path: ['seed'], title: '随机种子' },
  { path: ['npcMode'], title: '角色决策方式', choices: { model: '模型决策', deterministic: '按规则决策' } },
  { path: ['reward'], title: '竞价奖励' },
  { path: ['reward', 'rule'], title: '奖励规则', choices: { auction: '密封竞价' } },
  { path: ['reward', 'amount'], title: '奖励积分' },
  { path: ['reward', 'minimumBid'], title: '最低出价' },
]

/** A display-only projection of the selected descriptor. No changes to the validation schema or saved config. */
export function pluginFieldHints(id: string, input?: unknown): PluginFieldHint[] {
  if (id === 'official-cards') return structuredClone(cards)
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
