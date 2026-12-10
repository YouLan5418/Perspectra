import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import Ajv, { type ValidateFunction } from 'ajv'
import type { KnowledgeContent } from '@perspectra/sdk'
import { knownStatusView, mergeKnownStatus, type KnownStatusEntry } from '@perspectra/sdk/contracts'

/** Sized for imported Tavern lorebooks: hundreds of entries, long keyword lists, and entries near 40k characters. */
const MAX_ENTRIES = 4096,
  MAX_KEYWORDS = 256,
  MAX_KEYWORD_LENGTH = 512,
  MAX_CHARACTERS = 65536
interface KnowledgeEntry {
  documentId: string
  keywords: string[]
  constant: boolean
  priority: number
  when?: WorldJsonObject
}
/** Author knowledge is separate from lived memory. Conditions read only the receiver's authorized context. */
export class KnowledgeSelection {
  private constructor(
    readonly content: KnowledgeContent,
    readonly entries: readonly KnowledgeEntry[],
    readonly maximumCharacters: number,
    readonly conditions: ReadonlyMap<string, ValidateFunction>,
  ) {}
  static parse(value: unknown, content: KnowledgeContent): KnowledgeSelection {
    const root = value as { maximumCharacters: number; entries: KnowledgeEntry[] }
    if (
      !root ||
      typeof root !== 'object' ||
      Object.keys(root).sort().join(',') !== 'entries,maximumCharacters' ||
      !Number.isSafeInteger(root.maximumCharacters) ||
      root.maximumCharacters < 100 ||
      root.maximumCharacters > MAX_CHARACTERS ||
      !Array.isArray(root.entries) ||
      root.entries.length > MAX_ENTRIES
    )
      throw new TypeError('知识配置无效')
    const ajv = new Ajv({ strict: true, allErrors: false }),
      conditions = new Map<string, ValidateFunction>()
    for (const entry of root.entries) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        Object.keys(entry).some(key => !['documentId', 'keywords', 'constant', 'priority', 'when'].includes(key)) ||
        typeof entry.documentId !== 'string' ||
        typeof entry.constant !== 'boolean' ||
        !Number.isSafeInteger(entry.priority) ||
        !Array.isArray(entry.keywords) ||
        entry.keywords.length > MAX_KEYWORDS ||
        entry.keywords.some(key => typeof key !== 'string' || !key.trim() || key.length > MAX_KEYWORD_LENGTH) ||
        (!entry.constant && !entry.keywords.length)
      )
        throw new TypeError('知识条目无效')
      const document = content.documents.find(row => row.documentId === entry.documentId)
      if (
        !document ||
        !['world_context', 'portrayal'].includes(document.usage) ||
        !['public', 'character_private'].includes(document.audience)
      )
        throw new TypeError('知识只能引用公开或角色私有的设定文档')
      if (Object.hasOwn(entry, 'when')) {
        if (
          !entry.when ||
          typeof entry.when !== 'object' ||
          Array.isArray(entry.when) ||
          entry.when.type !== 'object'
        ) {
          throw new TypeError('知识条件必须是授权上下文视图的对象 schema')
        }
        conditions.set(entry.documentId, ajv.compile(entry.when))
      }
    }
    if (new Set(root.entries.map(row => row.documentId)).size !== root.entries.length)
      throw new TypeError('知识条目重复')
    // select() injects whole entries only, so one longer than the per-turn budget would never be injected.
    // Refuse it here rather than drop it silently at every turn.
    for (const entry of root.entries) {
      const document = content.documents.find(row => row.documentId === entry.documentId)!
      const length = content.markdown.find(row => row.path === document.contentRef)?.text.length ?? 0
      if (length > root.maximumCharacters)
        throw new TypeError(
          `知识条目 ${entry.documentId} 有 ${length} 字符，超过每轮上限 maximumCharacters ${root.maximumCharacters}，永远不会被注入。请拆成多条带关键词的条目，或调高 maximumCharacters（最多 ${MAX_CHARACTERS}）。`,
        )
    }
    return new KnowledgeSelection(content, root.entries, root.maximumCharacters, conditions)
  }
  select(context: WorldJsonObject): WorldJsonObject {
    const actor = String((context.character as WorldJsonObject).characterId)
    const gameplayKnown = Array.isArray(context.gameplay)
      ? (context.gameplay as readonly { known?: readonly KnownStatusEntry[] }[]).flatMap(mod =>
          Array.isArray(mod?.known) ? mod.known : [],
        )
      : []
    const legacyKnown = Array.isArray(context.knownStatus)
      ? (context.knownStatus as unknown as readonly KnownStatusEntry[])
      : []
    const knownStatus = mergeKnownStatus(legacyKnown, gameplayKnown)
    // Explicit fields only: never spread the request, world truth or previously injected knowledge.
    const conditionView = {
      ...knownStatusView(knownStatus, actor),
      characterId: actor,
      locationId: (context.character as WorldJsonObject).locationId ?? null,
      scene: context.scene ?? { people: [] },
      items: context.items ?? { current: [], lastObserved: [] },
      activity: context.activity ?? null,
      stimulus: context.stimulus ?? [],
      knownStatus,
    }
    // No global transcript, other characters' cognition, or previous injected knowledge in scan text.
    const scan = JSON.stringify({
      character: context.character,
      scene: context.scene,
      locationId: context.locationId,
      observations: context.observations,
      selfObservations: context.selfObservations,
      stimulus: context.stimulus,
      memories: context.memories,
      recallEvidence: context.recallEvidence,
    }).toLocaleLowerCase()
    let remaining = this.maximumCharacters
    const entries: WorldJsonObject[] = []
    for (const entry of [...this.entries].sort(
      (a, b) => b.priority - a.priority || a.documentId.localeCompare(b.documentId),
    )) {
      const document = this.content.documents.find(row => row.documentId === entry.documentId)!
      if (document.audience !== 'public' && !document.characterIds.some(id => id === actor)) continue
      if (this.conditions.has(entry.documentId) && !this.conditions.get(entry.documentId)!(conditionView)) continue
      if (!entry.constant && !entry.keywords.some(key => scan.includes(key.toLocaleLowerCase()))) continue
      const text = this.content.markdown.find(row => row.path === document.contentRef)!.text
      // Whole entries only: do not silently turn a truncated rule or secret into different content.
      if (text.length > remaining) continue
      entries.push({ documentId: document.documentId, content: text })
      remaining -= text.length
    }
    return {
      source: 'author_setting',
      instruction:
        '这些是作者提供且你有权获知的设定，不是你新近亲历的事件。结合人设、已有记忆和对话历史自主理解与表达，不预先规定你的情绪、态度或行动；重要状态仍以实际执行结果为准。',
      entries,
    }
  }
}
