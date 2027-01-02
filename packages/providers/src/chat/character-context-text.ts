import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { characterActionExplanations } from './character-action-explanations.ts'
import { formatExecutionResult } from './character-execution-result.ts'
import { renderRequest } from './wire.ts'

function isObject(value: WorldJsonValue | undefined): value is WorldJsonObject {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value)
}
// Only the option envelope is private. Authored arguments, schemas and evidence can use the same keys.
function visibleAffordances(value: WorldJsonValue) {
  if (!Array.isArray(value)) return value
  return value.map(group => {
    if (!isObject(group) || group.actionType !== 'interact' || !Array.isArray(group.interactions)) return group
    const interactions = group.interactions.map(row => {
      if (!isObject(row)) return row
      const {
        offerId: _offer,
        activityBinding: _activity,
        toolProjection: _tool,
        sourceBinding: _source,
        ...option
      } = row
      return option
    })
    return { ...group, interactions }
  })
}

// These are host bookkeeping fields in authorized evidence, not action parameters.
// Never apply this list to scene objects, affordances, Activity or creator variables.
const evidenceMetadata = new Set([
  'actionId',
  'observationId',
  'observerId',
  'sourceSeq',
  'worldSeq',
  'sourceId',
  'sourceIds',
  'sourceHash',
  'sourceMaxSeq',
  'sourceFactIds',
  'worldAddress',
  'asOfWorldSeq',
  'bundleHash',
  'operationId',
  'eventRefs',
  'validFromSeq',
  'validToSeq',
  'sourceSpans',
])
function evidence(value: WorldJsonValue): WorldJsonValue {
  if (Array.isArray(value)) return value.map(evidence)
  if (!isObject(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !evidenceMetadata.has(key))
      .map(([key, item]) => [key, key === 'parameters' || key === 'arguments' ? item : evidence(item)]),
  )
}

// The status already records success. Only omit the host fallback in action
// envelopes, never in quoted text, memories, parameters or authored metadata.
const genericSuccess = formatExecutionResult({ status: 'accepted', reason: null }).description
function observation(value: WorldJsonValue): WorldJsonValue {
  if (isObject(value) && isObject(value.content)) {
    const content = value.content
    if (
      typeof content.actionType === 'string' &&
      content.status === 'accepted' &&
      content.resultDescription === genericSuccess
    ) {
      const { resultDescription: _caption, ...facts } = content
      return evidence({ ...value, content: facts })
    }
  }
  return evidence(value)
}

function recentExecutions(value: WorldJsonValue) {
  if (!isObject(value) || !Array.isArray(value.items)) return evidence(value)
  const items = value.items.map(row => {
    if (
      isObject(row) &&
      row.evidenceKind === 'actual_execution' &&
      row.result === 'accepted' &&
      row.description === genericSuccess
    ) {
      const { description: _caption, ...facts } = row
      return facts
    }
    return row
  })
  return evidence({ ...value, items })
}

function cognitionText(cognition: WorldJsonObject): WorldJsonObject {
  return Object.fromEntries(
    Object.entries(cognition)
      .filter(([key]) => !['address', 'characterId', 'asOfWorldSeq', 'bundleHash'].includes(key))
      .map(([key, value]) => [
        key,
        Array.isArray(value)
          ? value.map(row => {
              if (!isObject(row) || !isObject(row.value)) return evidence(row)
              const { id: _id, characterId: _owner, ...rest } = row
              return evidence(rest)
            })
          : evidence(value),
      ]),
  )
}
/** Presentation of already-authorized item rows only; never query the world to fill missing items. */
function itemBoundaries(
  items: WorldJsonValue | undefined,
  actorId: WorldJsonValue | undefined,
): WorldJsonValue | undefined {
  if (
    !isObject(items) ||
    typeof actorId !== 'string' ||
    !Array.isArray(items.current) ||
    !Array.isArray(items.lastObserved)
  )
    return items
  const custody = items.current.length
    ? 'current 中 holderId 等于你的 characterId 才由你保管，无需一直握着。其他物品不能写成已从自己口袋取出。' +
      '取得、转交或解除保管须交互成功，触碰、临时托起查看不改变保管。'
    : ''
  const past = items.lastObserved.length ? 'lastObserved 只代表上次所见，当前归属与位置未确认。' : ''
  return {
    ...items,
    narrativeBoundaryNote:
      custody + past + '未列出的物品不代表你已知其归属或位置。你仍可误认、说谎、回忆、假设或尝试。',
    current: items.current.map(row => {
      if (
        !isObject(row) ||
        typeof row.entityId !== 'string' ||
        (typeof row.holderId !== 'string' && row.holderId !== null)
      )
        return row
      return {
        ...row,
        narrativeBoundary: row.holderId === actorId ? '当前由你保管' : '当前不由你保管',
      }
    }),
    lastObserved: items.lastObserved.map(row =>
      isObject(row) && typeof row.entityId === 'string' ? { ...row, narrativeBoundary: '当前归属与位置未确认' } : row,
    ),
  }
}
/** Final model-only presentation. Host requests, memory evidence and commits retain their original fields. */
export function characterRequest(
  request: {
    readonly context: WorldJsonObject
    readonly decisionId?: string
    readonly canPerform?: boolean
    readonly continuation?: boolean
    readonly toolProtocolMode?: string
  },
  turnInstructions?: string,
  historySeqs?: number[],
  notes?: [number, string][],
): WorldJsonObject & { context: WorldJsonObject } {
  const { character, observations, selfObservations, cognition, memories, focusObservationSeq, ...dynamic } =
    request.context
  const profile = isObject(character)
    ? Object.fromEntries(Object.entries(character).filter(([key]) => key !== 'locationId'))
    : character
  const history: { seq: number; observer: unknown; entry: WorldJsonObject }[] = []
  const append = (records: WorldJsonValue | undefined, kind: string) => {
    if (!Array.isArray(records)) return
    for (const record of records) {
      if (!isObject(record)) continue
      // Sequence identifies and orders authorized evidence without exposing storage IDs to the model.
      const seq = typeof record.sourceSeq === 'number' ? record.sourceSeq : Number.MAX_SAFE_INTEGER
      const payload = kind === 'observed' ? record.value : record.content
      const { id: _id, observationId: _observationId, sourceSeq: _seq, ...fallback } = record
      history.push({
        seq,
        observer: kind === 'observed' && isObject(payload) ? payload.observerId : undefined,
        entry: {
          kind,
          content: kind === 'observed' ? observation(payload ?? fallback) : evidence(payload ?? fallback),
        },
      })
    }
  }
  append(observations, 'observed')
  append(selfObservations, 'self')
  history.sort((left, right) => left.seq - right.seq)
  if (historySeqs) historySeqs.push(...history.map(row => row.seq))
  // Pending activity notices already in the actor's history are not new stimuli.
  // Keep the focused wake verbatim, including when its original row has left the window.
  const actor = isObject(character) ? character.characterId : undefined
  const stimulus = Array.isArray(dynamic.stimulus)
    ? dynamic.stimulus.flatMap((item): WorldJsonValue[] => {
        const full = observation(item)
        if (
          !isObject(item) ||
          typeof actor !== 'string' ||
          item.observerId !== actor ||
          typeof item.sourceSeq !== 'number' ||
          !isObject(item.content) ||
          typeof item.content.eventNotice !== 'string' ||
          dynamic.history !== undefined
        )
          return [full]
        const index = history.findIndex(
          row =>
            row.seq === item.sourceSeq &&
            row.observer === actor &&
            JSON.stringify(row.entry.content) === JSON.stringify(full),
        )
        if (index < 0) return [full]
        const content = item.content
        if (
          !historySeqs &&
          dynamic.activity !== undefined &&
          focusObservationSeq !== item.sourceSeq &&
          isObject(full) &&
          Object.keys(full).length === 1 &&
          Object.keys(content).every(
            k =>
              k === 'eventNotice' ||
              (k === 'externalObservationType' && typeof content.externalObservationType === 'string'),
          )
        )
          return []
        notes?.push([index, item.content.eventNotice])
        return [full]
      })
    : dynamic.stimulus === undefined
      ? undefined
      : observation(dynamic.stimulus)
  const context: WorldJsonObject = {
    ...(profile === undefined ? {} : { character: profile }),
    history: history.map(row => row.entry),
    ...(memories === undefined
      ? {}
      : {
          memories: Array.isArray(memories)
            ? memories.map(row => {
                if (!isObject(row)) return evidence(row)
                const { id: _id, memoryId: _memoryId, projectionId: _projectionId, ...rest } = row
                return evidence(rest)
              })
            : evidence(memories),
        }),
    ...(isObject(cognition) ? { cognition: cognitionText(cognition) } : {}),
    ...dynamic,
    ...(dynamic.affordances === undefined ? {} : { affordances: visibleAffordances(dynamic.affordances) }),
    ...(dynamic.items === undefined
      ? {}
      : { items: itemBoundaries(dynamic.items, isObject(character) ? character.characterId : undefined)! }),
    ...(dynamic.recentExecutionEvidence === undefined
      ? {}
      : { recentExecutionEvidence: recentExecutions(dynamic.recentExecutionEvidence) }),
    ...(stimulus === undefined ? {} : { stimulus }),
    ...(isObject(character) && character.locationId !== undefined ? { locationId: character.locationId } : {}),
  }
  // Only the host's top-level correlation ID belongs to the inspector. Authored fields keep their names.
  const { context: _context, decisionId: _decisionId, ...stage } = request
  const explanations =
    !Array.isArray(context.actionRules) && (request.canPerform ?? !request.continuation)
      ? characterActionExplanations(context, request.toolProtocolMode === 'native_multi')
      : []
  const result = (stage as WorldJsonObject).result
  const moved =
    isObject(result) && result.status === 'accepted' && isObject(result.action) && result.action.actionType === 'move'
  return {
    context: { ...context, ...(explanations.length ? { actionExplanations: explanations } : {}) },
    ...stage,
    ...(!isObject(result)
      ? {}
      : {
          result: Object.fromEntries(
            Object.entries(result).filter(
              ([key, value]) =>
                !['operationId', 'eventRefs'].includes(key) &&
                !(key === 'description' && result.status === 'accepted' && value === genericSuccess),
            ),
          ),
        }),
    ...(moved
      ? {
          currentSceneAfterMove: {
            locationId: context.locationId ?? null,
            people: isObject(context.scene) ? (context.scene.people ?? []) : [],
            instruction:
              '这是移动成功后的当前授权场景。离开不等于别人与你同行；不在此名单的人不能被描写成已经在身旁。历史谈话对象不代表现在在场。',
          },
        }
      : {}),
    // Last, after every flag, so what changes between steps never precedes the reusable context.
    ...(turnInstructions ? { turnInstructions } : {}),
  }
}
export function characterRequestText(...args: Parameters<typeof characterRequest>) {
  return renderRequest(characterRequest(...args)).content
}
