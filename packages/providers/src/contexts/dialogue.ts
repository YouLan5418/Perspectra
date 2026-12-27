import { isDeepStrictEqual } from 'node:util'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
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
  offset: number
  messages: readonly unknown[]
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
    } else if (last.session || (name !== 'move' && name !== 'interact')) return
    calls.push({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
  }
  if (!calls.length) return [{ role: 'assistant', content: 'abstain' }]
  return [
    { role: 'assistant', content: '', tool_calls: calls },
    ...calls.map(call => ({ role: 'tool', tool_call_id: call.id, content: '{"status":"accepted"}' })),
  ]
}

export function dialogueHistory(
  outcome: CommittedTurn,
  turn: DialogueTurn | undefined,
  last: DialogueHistory | undefined,
  payload: Record<string, unknown>,
  index: number,
  actor: string,
  digest: (value: unknown) => string,
  originalStimulus: WorldJsonValue | undefined,
): DialogueHistory | undefined {
  const messages = payload.messages
  if (
    !Array.isArray(messages) ||
    messages[index]?.role !== 'user' ||
    messages.some((m, i) => (i !== index && m.role !== 'system') || typeof m.content !== 'string')
  )
    return
  const { context, ...stage } = JSON.parse(messages[index].content)
  const { stimulus, deltas, ...fixed } = context
  if (
    stage.continuation ||
    stage.afterPublication ||
    stage.result ||
    stage.toolProtocolMode !== 'native_multi' ||
    fixed.activity ||
    fixed.operationReceipts
  )
    return
  const input = stimulus?.[0]?.content
  const speech = turn ? objectValue(input?.speech) : undefined
  const partner = turn?.openingFor ?? textValue(speech?.characterId)
  if (turn) {
    if (
      !stage.expressionOnly ||
      stage.canPerform ||
      stimulus?.length !== 1 ||
      !partner ||
      (turn.openingFor
        ? speech || !textValue(input?.eventNotice)
        : speech?.scope !== 'direct' || !isDeepStrictEqual(speech.addresseeIds, [actor])) ||
      fixed.affordances?.length ||
      fixed.memories?.length
    )
      return
  } else if (stage.expressionOnly || stage.canPerform === false || !fixed.scene) return

  // Epoch appends keep earlier deltas immutable. Everything else, including presets
  // after the user block, must still be granted and byte-identical on this turn.
  // When the same public menu still lists both positions, only the actor's
  // own position can change. Never carry a withdrawn target, scene detail
  // or audience into a later frame.
  const { locationId, scene, ...rest } = fixed
  const publicPosition =
    !turn &&
    typeof locationId === 'string' &&
    scene.locationId === locationId &&
    Array.isArray(fixed.affordances) &&
    fixed.affordances.some(
      (offer: WorldJsonObject) =>
        offer.actionType === 'move' &&
        Array.isArray(offer.destinations) &&
        offer.destinations.some(
          target => (Array.isArray(target) ? target[2] : objectValue(target)?.locationId) === locationId,
        ),
    )
  const stable = publicPosition ? { ...rest, scene: { ...scene, locationId: null } } : fixed
  const envelope = digest({
    ...payload,
    messages: messages.map((m, i) => (i === index ? { fixed: stable, stage } : m)),
  })
  const frame = { outcome, session: turn?.session, envelope, partner, speech, offset: deltas.length }
  if (
    last &&
    last.session === frame.session &&
    envelope === last.envelope &&
    partner === last.partner &&
    (!turn || speech)
  ) {
    const additions = deltas.slice(last.offset)
    const tail = exchange(last, additions)
    if (tail) {
      // A stimulus pointing into the entire frozen window would be ambiguous
      // in a suffix. Use the original authorized body in the new user message.
      const next = turn
        ? { context: { stimulus } }
        : {
            context: {
              character: { characterId: actor },
              deltas: additions,
              ...(publicPosition ? { locationId, scene } : {}),
              stimulus: originalStimulus,
              turnLimits: fixed.turnLimits,
            },
          }
      return {
        ...frame,
        messages: [...last.messages, ...tail, { role: 'user', content: JSON.stringify(next) }],
      }
    }
  }
  return { ...frame, messages }
}
