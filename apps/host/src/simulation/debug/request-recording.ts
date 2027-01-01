import { isJsonObject, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { ChatCall } from '@perspectra/providers/chat'

type Mark = {
  kind: string
  start: number
  end: number
  id: string
  actor?: string
  activity?: WorldJsonObject
  ref?: WorldJsonObject
}

// Locate engine coordinates during rendering. Never search for a string value in author prose.
function markers(input: WorldJsonObject, reflection: boolean, rendered?: ChatCall['rendered']) {
  const marks: Mark[] = []
  const context = isJsonObject(input.context) ? input.context : {}
  const targets = new Map<object, { kind: string; key: string }>()
  function target(row: unknown, kind: string, key = 'id') {
    if (isJsonObject(row) && typeof row[key] === 'string') targets.set(row, { kind, key })
  }
  function metadata(value: unknown) {
    if (!isJsonObject(value)) return
    if (isJsonObject(value.source) && value.source.kind === 'cycle') target(value.source, 'cycle', 'cycleId')
    if (isJsonObject(value.resultMetadata)) target(value.resultMetadata.activity, 'activity')
  }
  if (reflection) {
    if (Array.isArray(input.evidence))
      for (const row of input.evidence) if (isJsonObject(row) && row.kind === 'observation') target(row, 'observation')
  } else {
    target(context.activity, 'activity')
    if (Array.isArray(context.stimulus))
      for (const item of context.stimulus) if (isJsonObject(item)) metadata(item.content)
    if (Array.isArray(context.history))
      for (const row of context.history)
        if (isJsonObject(row) && row.kind === 'observed' && isJsonObject(row.content)) metadata(row.content.content)
    const result = input.result
    if (
      input.continuation === true &&
      isJsonObject(result) &&
      result.status === 'accepted' &&
      isJsonObject(result.action) &&
      result.action.actionType === 'interact'
    )
      target(result.action.parameters, 'binding', 'bindingId')
  }
  if (!targets.size) return marks
  function visit(value: unknown, offset: number): number {
    if (!Array.isArray(value) && !isJsonObject(value)) return offset + JSON.stringify(value).length
    const marker = targets.get(value)
    let cursor = offset + 1
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue
      if (cursor !== offset + 1) cursor++
      if (!Array.isArray(value)) cursor += JSON.stringify(key).length + 1
      const start = cursor
      cursor = visit(child, cursor)
      if (marker?.key === key && typeof child === 'string') {
        const mark: Mark = { kind: marker.kind, start, end: cursor, id: child }
        if (marker.kind === 'binding') {
          if (
            !isJsonObject(context.character) ||
            typeof context.character.characterId !== 'string' ||
            !isJsonObject(context.activity) ||
            !isJsonObject(value) ||
            !isJsonObject(value.definitionRef)
          )
            continue
          mark.actor = context.character.characterId
          mark.activity = { id: context.activity.id!, revision: context.activity.revision! }
          if (typeof value.definitionRef.id !== 'string' || typeof value.definitionRef.version !== 'number') continue
          mark.ref = { id: value.definitionRef.id, version: value.definitionRef.version }
        }
        marks.push(mark)
      }
    }
    return cursor + 1
  }
  if (reflection) visit(input, 0)
  else
    for (const { name, start } of rendered?.sections ?? []) {
      if (name === 'activity' && context.activity) visit(context.activity, start)
      if (name === 'result' && input.result) visit(input.result, start)
      if (name === 'history' || name === 'stimulus') {
        const list = context[name]
        if (!Array.isArray(list)) continue
        for (const [i, offset] of (rendered?.rows?.[name] ?? []).entries()) {
          const row = list[i]
          if (isJsonObject(row) && (name === 'stimulus' || (row.kind === 'observed' && row.content !== undefined)))
            visit(name === 'history' ? row.content : row, offset)
        }
      }
    }
  return marks
}

/** Only the recording gets these ranges. The environment and model keep the exact wire messages. */
export function recordMessages(
  messages: WorldJsonValue,
  index: number | undefined,
  rendered?: ChatCall['rendered'],
  reflection?: WorldJsonObject,
): WorldJsonValue {
  if (!Array.isArray(messages)) return messages
  return messages.map((message, i) => {
    if (!isJsonObject(message) || message.role !== 'user') return message
    const input = reflection ?? rendered?.input
    return {
      ...message,
      rendered:
        i === index && input
          ? {
              sections: rendered?.sections ?? [],
              marks: markers(input, !!reflection, rendered),
              ...(rendered && { notes: rendered.notes ?? [] }),
            }
          : { sections: [] },
    }
  })
}
