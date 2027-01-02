import { isDeepStrictEqual } from 'node:util'
import type { Message, AssistantMessage } from '@earendil-works/pi-ai'
import type { ChatMessage, RenderedRequest } from '../chat/wire.ts'
import { renderRequest } from '../chat/wire.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { CommittedTurn } from '../chat/turn-proposal.ts'
import { objectValue, textValue } from '../chat/value.ts'

// An explicit conversation ends when the player leaves, even if the same
// actor, scene, tools and wording are used again immediately afterwards.
export interface DialogueTurn {
  session: symbol
  openingFor?: string
}

export interface DialogueHistory {
  outcome: CommittedTurn
  session: symbol | undefined
  envelope: string
  partner: string | undefined
  speech: WorldJsonObject | undefined
  messages: readonly ChatMessage[]
  tail: Message[]
}

// A receipt closes a tool call. The current grant must independently contain
// its published speech. Do not replay private thoughts or a superseded reply.
function exchange(last: DialogueHistory, additions: WorldJsonObject[]) {
  const ops = last.outcome.calls
  if (!ops) return
  if (last.speech) {
    const receipt = additions.shift()
    const accepted = objectValue(objectValue(receipt?.content)?.content)
    if (
      receipt?.kind !== 'observed' ||
      accepted?.status !== 'accepted' ||
      accepted.actionType !== 'speak' ||
      accepted.actorId !== last.partner ||
      !isDeepStrictEqual(accepted.speech, last.speech)
    )
      return
  }
  if (last.session && (!ops.length || ops.length !== additions.length)) return
  const replies = additions.filter(row => row.kind === 'self' && objectValue(row.content)?.actionType === 'speak')
  const calls = []
  for (const { id, name, args } of ops) {
    if (!textValue(id)) return
    if (name === 'express') {
      const self = objectValue(replies.shift()?.content)
      if (
        args.scope === 'self' ||
        Object.keys(args).some(k => !['segments', 'scope', 'addresseeIds', 'endTurn'].includes(k)) ||
        !Array.isArray(self?.segments) ||
        !isDeepStrictEqual(args.segments, self.segments)
      )
        return
    } else if (last.session) return // Only verified world actions can accompany speech outside a direct dialogue.
    calls.push({ id, type: 'toolCall' as const, name, arguments: args })
  }
  const reply: AssistantMessage = {
    role: 'assistant',
    ...(last.outcome.origin ?? { api: 'openai-completions', provider: 'openai', model: 'committed' }),
    timestamp: 0,
    stopReason: calls.length ? 'toolUse' : 'stop',
    usage: {
      input: 0,
      output: 0,
      totalTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
    },
    content: calls.length ? calls : [{ type: 'text', text: 'abstain' }],
  }
  return [
    reply,
    ...calls.map(
      (call): Message => ({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: 'text', text: '{"status":"accepted"}' }],
        isError: false,
        timestamp: 0,
      }),
    ),
  ]
}

export function dialogueHistory(
  outcome: CommittedTurn,
  turn: DialogueTurn | undefined,
  last: DialogueHistory | undefined,
  messages: readonly ChatMessage[],
  index: number,
  actor: string,
  digest: (value: unknown) => string,
  request: RenderedRequest['input'],
  additions: WorldJsonObject[],
): DialogueHistory | undefined {
  if (messages[index]?.role !== 'user' || messages.some((m, i) => i !== index && m.role !== 'system')) return
  const { context, ...stage } = request
  const { stimulus, history: _history, ...fixed } = context
  const activity = objectValue(fixed.activity)
  if (
    stage.continuation ||
    stage.afterPublication ||
    stage.result ||
    stage.toolProtocolMode !== 'native_multi' ||
    (fixed.activity !== undefined && (turn || !textValue(activity?.id) || !Number.isSafeInteger(activity?.revision))) ||
    fixed.operationReceipts
  )
    return
  const input = Array.isArray(stimulus) ? objectValue(objectValue(stimulus[0])?.content) : undefined
  const speech = turn ? objectValue(input?.speech) : undefined
  const partner = turn?.openingFor ?? textValue(speech?.characterId)
  if (turn) {
    if (
      !stage.expressionOnly ||
      stage.canPerform ||
      !Array.isArray(stimulus) ||
      stimulus.length !== 1 ||
      !partner ||
      (turn.openingFor
        ? speech || !textValue(input?.eventNotice)
        : speech?.scope !== 'direct' || !isDeepStrictEqual(speech.addresseeIds, [actor])) ||
      (Array.isArray(fixed.affordances) && fixed.affordances.length) ||
      (Array.isArray(fixed.memories) && fixed.memories.length)
    )
      return
  } else if (!fixed.scene || (!activity && (stage.expressionOnly || stage.canPerform === false))) return

  // The earlier authorized history must be an exact prefix. Everything else, including presets
  // after the user block, must still be granted and byte-identical on this turn.
  // When the same public menu still lists both positions, only the actor's
  // own position can change. Never carry a withdrawn target, scene detail
  // or audience into a later frame.
  const { locationId, scene, ...rest } = fixed
  const publicPosition =
    !turn &&
    !activity &&
    typeof locationId === 'string' &&
    objectValue(scene)?.locationId === locationId &&
    Array.isArray(fixed.affordances) &&
    fixed.affordances.some(
      offer =>
        objectValue(offer)?.actionType === 'move' &&
        Array.isArray(objectValue(offer)?.destinations) &&
        (objectValue(offer)!.destinations as WorldJsonObject[]).some(
          target => (Array.isArray(target) ? target[2] : objectValue(target)?.locationId) === locationId,
        ),
    )
  const stable = publicPosition ? { ...rest, scene: { ...objectValue(scene), locationId: null } } : fixed
  const envelope = digest(messages.map((m, i) => (i === index ? { fixed: stable, stage } : m)))
  const frame = { outcome, session: turn?.session, envelope, partner, speech }
  if (
    last &&
    last.session === turn?.session &&
    envelope === last.envelope &&
    partner === last.partner &&
    (!turn || speech)
  ) {
    const tail = exchange(last, additions.slice())
    if (tail) {
      const next: WorldJsonObject = {
        ...(turn
          ? {}
          : {
              history: additions,
              ...(publicPosition ? { locationId: locationId!, scene: scene! } : {}),
              ...(fixed.turnLimits !== undefined ? { turnLimits: fixed.turnLimits } : {}),
            }),
        ...(stimulus !== undefined ? { stimulus } : {}),
      }
      const { content } = renderRequest({ context: next }, [], true)
      return {
        ...frame,
        messages: last.messages,
        tail: [...last.tail, ...tail, { role: 'user', content, timestamp: 0 }],
      }
    }
  }
  return { ...frame, messages, tail: [] }
}
