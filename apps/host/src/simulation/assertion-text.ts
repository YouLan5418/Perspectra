export function includesText(value: unknown, text: string, includeKeys = false): boolean {
  if (typeof value === 'string') return value.includes(text)
  if (value === null || typeof value !== 'object') return false
  // Parameter names belong to the schema on the wire. Array indices and
  // transport metadata on a message are not part of its text.
  if (includeKeys && !Array.isArray(value) && Object.keys(value).some(key => key.includes(text))) return true
  return Object.values(value).some(child => includesText(child, text, includeKeys))
}

/** Check the exact sent text, including the escaping of a quoted excerpt. */
export function requestIncludes(messages: unknown, text: string) {
  return (
    Array.isArray(messages) &&
    messages.some(
      ({ content }) => includesText(content, text) || includesText(content, JSON.stringify(text).slice(1, -1)),
    )
  )
}
