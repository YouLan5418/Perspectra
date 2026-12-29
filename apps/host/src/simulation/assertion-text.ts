import { decisionEnvelope } from './knowledge-delivery.ts'

export function includesText(value: unknown, text: string, includeKeys = false): boolean {
  if (typeof value === 'string') return value.includes(text)
  if (value === null || typeof value !== 'object') return false
  // Parameter names belong to the schema on the wire. Array indices and
  // transport metadata on a message are not part of its text.
  if (includeKeys && !Array.isArray(value) && Object.keys(value).some(key => key.includes(text))) return true
  return Object.values(value).some(child => includesText(child, text, includeKeys))
}

/** The transport can contain JSON inside an actual decision message.
 * Only decode the model protocol wrapper, never arbitrary player prose. */
export function requestIncludes(messages: unknown, text: string) {
  return (
    includesText(messages, text) ||
    (Array.isArray(messages) && messages.some(row => includesText(decisionEnvelope(row), text)))
  )
}
