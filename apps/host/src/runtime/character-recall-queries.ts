import { observationSource, type TurnQuery } from '@perspectra/core'
import type { CompiledWorldManifest } from '@perspectra/core/kernel'
import { createCharacterWorldQueries, type WorldQueryOptions } from './character-world-queries.ts'
import { CharacterViewBuilder, type WorldStore } from '@perspectra/core/store'
import {
  isJsonObject,
  type ContextSourceRef,
  type ProjectionRecord,
  type WorldAddress,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'

export { createCharacterWorldQueries }

export const recallDeclarations = Object.freeze({
  recall_observations: '回溯自己过去亲历或听到的历史观察记录（仅限本人授权记忆，按时间倒序）。',
  recall_messages: '回溯自己收发过的私信或私密/直发对话记录（仅限本人参与的私密消息，按时间倒序）。',
})

const MAX_LIMIT = 10
const DEFAULT_LIMIT = 5
const MAX_TEXT_POINTS = 240

// Character projections are ordered by observation ID. Recall uses the latest live source for each ID.
function newestFirst(observations: readonly ProjectionRecord[]) {
  return observations.toSorted((left, right) => right.sourceSeq - left.sourceSeq)
}

function clampLimit(value: WorldJsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return DEFAULT_LIMIT
  return Math.min(value, MAX_LIMIT)
}

function cleanQuery(value: WorldJsonValue | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length ? trimmed : undefined
}

function excerpt(text: string): string {
  if (text.length <= MAX_TEXT_POINTS) return text
  let offset = 0
  let count = 0
  for (const point of text) {
    if (++count === MAX_TEXT_POINTS) return offset + point.length === text.length ? text : text.slice(0, offset) + '…'
    offset += point.length
  }
  return text
}

function extractText(value: WorldJsonValue): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(extractText).filter(Boolean).join(' ')
  if (!isJsonObject(value)) return ''
  const speech = isJsonObject(value.speech) ? value.speech : undefined
  if (speech) {
    // Match the player's publication order, including legacy records with only one field.
    const narration = typeof speech.narration === 'string' ? speech.narration.trim() : ''
    const dialogue = typeof speech.text === 'string' ? speech.text.trim() : ''
    if (narration || dialogue) return [narration, dialogue].filter(Boolean).join(' ')
    if (Array.isArray(speech.segments)) {
      return speech.segments
        .map(seg => (isJsonObject(seg) && typeof seg.text === 'string' ? seg.text.trim() : ''))
        .filter(Boolean)
        .join(' ')
    }
  }
  if (typeof value.text === 'string' && value.text.trim()) return value.text.trim()
  if (typeof value.eventNotice === 'string' && value.eventNotice.trim()) return value.eventNotice.trim()
  if (typeof value.resultDescription === 'string' && value.resultDescription.trim())
    return value.resultDescription.trim()
  if (value.content !== undefined) return extractText(value.content)
  return ''
}

/**
 * 仅限角色自身未撤权历史观察与私信的只读并发查询工具。
 * 绝不跨角色读取，也绝不读取未锚定到角色本人 observation.upsert 的外部事实。
 */
export function createCharacterRecallQueries(
  store: WorldStore,
  address: WorldAddress,
  world?: WorldQueryOptions & {
    readonly manifest: Pick<CompiledWorldManifest, 'entities' | 'entityTemplates'>
    readonly gameplay?: readonly { readonly components?: readonly unknown[] }[]
  },
): ReadonlyMap<string, TurnQuery> {
  const viewBuilder = new CharacterViewBuilder(store)

  const recallObservations: TurnQuery = {
    description: recallDeclarations.recall_observations,
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        keyword: { type: 'string', minLength: 1, maxLength: 80, description: '可选：按关键词筛选历史观察' },
        fromCharacterId: {
          type: 'string',
          minLength: 1,
          maxLength: 120,
          description: '可选：仅看涉及该角色 ID 的观察',
        },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: '返回条数上限（1–10，默认 5）' },
      },
    },
    async read({ actorId, asOfWorldSeq, args, signal }) {
      signal.throwIfAborted()
      const keyword = cleanQuery(args.keyword)?.toLowerCase()
      const fromId = cleanQuery(args.fromCharacterId)
      const limit = clampLimit(args.limit)
      const history = store.readEventPrefix(address, asOfWorldSeq)
      const view = viewBuilder.readFieldsFromEvents(address, actorId, asOfWorldSeq, history)
      const items: WorldJsonObject[] = []
      const sourceRefs: ContextSourceRef[] = []

      for (const record of newestFirst(view.observations)) {
        if (items.length >= limit) break
        const value = isJsonObject(record.value) ? record.value : undefined
        const content = value && isJsonObject(value.content) ? value.content : undefined
        if (content?.contentVisibility === 'occurrence_only') continue
        const speech = content && isJsonObject(content.speech) ? content.speech : undefined
        const speakerId =
          typeof speech?.characterId === 'string'
            ? speech.characterId
            : typeof content?.actorId === 'string'
              ? content.actorId
              : undefined
        if (
          fromId &&
          speakerId !== fromId &&
          content?.actorId !== fromId &&
          !(Array.isArray(speech?.addresseeIds) && speech.addresseeIds.includes(fromId))
        )
          continue
        const text = extractText(record.value)
        if (!text) continue
        if (keyword && !text.toLowerCase().includes(keyword)) continue
        const event = history[record.sourceSeq - 1]
        if (!event || event.eventType !== 'observation.upsert') continue
        sourceRefs.push(observationSource(event))
        items.push({
          seq: record.sourceSeq,
          ...(speakerId ? { actorId: speakerId } : {}),
          ...(typeof speech?.scope === 'string' ? { scope: speech.scope } : {}),
          text: excerpt(text),
        })
      }

      return { value: { items }, sourceRefs }
    },
  }

  const recallMessages: TurnQuery = {
    description: recallDeclarations.recall_messages,
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        withCharacterId: {
          type: 'string',
          minLength: 1,
          maxLength: 120,
          description: '可选：仅看与该角色 ID 之间的私信',
        },
        keyword: { type: 'string', minLength: 1, maxLength: 80, description: '可选：按关键词筛选私信正文' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: '返回条数上限（1–10，默认 5）' },
      },
    },
    async read({ actorId, asOfWorldSeq, args, signal }) {
      signal.throwIfAborted()
      const withId = cleanQuery(args.withCharacterId)
      const keyword = cleanQuery(args.keyword)?.toLowerCase()
      const limit = clampLimit(args.limit)
      const history = store.readEventPrefix(address, asOfWorldSeq)
      const view = viewBuilder.readFieldsFromEvents(address, actorId, asOfWorldSeq, history)
      const items: WorldJsonObject[] = []
      const sourceRefs: ContextSourceRef[] = []

      for (const record of newestFirst(view.observations)) {
        if (items.length >= limit) break
        const value = isJsonObject(record.value) ? record.value : undefined
        const content = value && isJsonObject(value.content) ? value.content : undefined
        if (content?.contentVisibility === 'occurrence_only') continue
        const speech = content && isJsonObject(content.speech) ? content.speech : undefined
        const scope = typeof speech?.scope === 'string' ? speech.scope : undefined
        if (scope !== 'private' && scope !== 'direct') continue
        const senderId = typeof speech?.characterId === 'string' ? speech.characterId : undefined
        const recipients = Array.isArray(speech?.addresseeIds)
          ? speech.addresseeIds.filter((id): id is string => typeof id === 'string')
          : []
        if (withId && senderId !== withId && !recipients.includes(withId)) continue
        const text = extractText(record.value)
        if (!text) continue
        if (keyword && !text.toLowerCase().includes(keyword)) continue
        const event = history[record.sourceSeq - 1]
        if (!event || event.eventType !== 'observation.upsert') continue
        sourceRefs.push(observationSource(event))
        items.push({
          seq: record.sourceSeq,
          scope,
          ...(typeof speech?.medium === 'string' ? { medium: speech.medium } : {}),
          ...(senderId ? { from: senderId } : {}),
          to: recipients,
          text: excerpt(text),
        })
      }

      return { value: { items }, sourceRefs }
    },
  }

  const queries = {
    recall_observations: recallObservations,
    recall_messages: recallMessages,
  } satisfies Record<keyof typeof recallDeclarations, TurnQuery>
  const result = new Map(Object.entries(queries))
  // 仅由装配时的静态声明决定工具集合，不随实例增减或角色视野变化。
  if (world) {
    const { entities, entityTemplates } = world.manifest
    const containers = entities.some(row => row.access) || entityTemplates?.some(row => row.access)
    const components = world.gameplay?.some(row => row.components?.length) || world.readKnownComponents
    if (containers || components) {
      const inspect = createCharacterWorldQueries(store, address, world)
      if (containers) result.set('inspect_container', inspect.get('inspect_container')!)
      if (components) result.set('inspect_target', inspect.get('inspect_target')!)
    }
  }
  return result
}
