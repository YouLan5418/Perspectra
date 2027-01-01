import { configObject } from '@perspectra/world-pack/editor-config'

export function knowledgeDocuments(knowledge: unknown) {
  const { entries } = configObject(knowledge)
  if (!Array.isArray(entries)) return
  const documents = new Map<string, string>()
  for (const entry of entries) {
    const { documentId, content } = configObject(entry)
    if (
      typeof documentId !== 'string' ||
      !documentId ||
      typeof content !== 'string' ||
      !content ||
      documents.has(documentId)
    )
      return
    documents.set(documentId, content)
  }
  return documents
}

/** Evidence is attached by the renderer, never inferred from the words of a message. */
export function deliveredDocuments(input: unknown, actorId: string) {
  const context = configObject(configObject(input).context)
  if (configObject(context.character).characterId !== actorId) return
  return knowledgeDocuments(context.knowledge)
}

export function requestKnowledge(messages: unknown, actorId: string) {
  if (!Array.isArray(messages)) return
  const windows = messages.filter(row => row?.role === 'user' && row.rendered?.input)
  if (windows.length !== 1) return
  const { sections, input } = windows[0].rendered
  const { content } = windows[0]
  if (!Array.isArray(sections) || typeof content !== 'string') return
  const grants = sections.filter(s => s?.name === 'knowledge')
  if (grants.length !== 1) return
  const { start, end } = grants[0]
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > content.length)
    return
  const documents = deliveredDocuments(input, actorId)
  return documents && [...documents.keys()]
}
