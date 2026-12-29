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

export function decisionEnvelope(row: unknown) {
  const message = configObject(row)
  if (message.role !== 'user' || typeof message.content !== 'string') return
  try {
    const value = configObject(JSON.parse(message.content))
    if (!Object.hasOwn(value, 'context')) return
    if (Object.hasOwn(value, 'toolProtocolMode')) return value
    // The single-action continuation omits the tool protocol. Require the
    // complete runtime envelope, never infer a request from a 'context' field.
    if (
      typeof value.continuation === 'boolean' &&
      typeof value.canPerform === 'boolean' &&
      typeof value.canExpressBeforeAction === 'boolean' &&
      typeof value.turnInstructions === 'string' &&
      Array.isArray(configObject(value.context).history)
    )
      return value
  } catch {
    // Ordinary dialogue can also occupy a user message.
  }
}

/** Read only the actor's actual decision envelope. A missing or ambiguous
 * knowledge channel cannot prove absence. Never search dialogue for a grant. */
export function requestKnowledge(messages: unknown, actorId: string): string[] | undefined {
  if (!Array.isArray(messages)) return
  let documents: string[] | undefined
  for (const row of messages) {
    const value = decisionEnvelope(row)
    if (!value) continue
    const context = configObject(value.context)
    if (documents || configObject(context.character).characterId !== actorId) return
    const entries = knowledgeDocuments(context.knowledge)
    if (!entries) return
    documents = [...entries.keys()]
  }
  return documents
}
