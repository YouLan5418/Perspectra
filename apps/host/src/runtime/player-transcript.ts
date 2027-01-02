import { publicationSegments, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { brandId, compareWorldText, type CharacterId, type CharacterView } from '@perspectra/sdk/contracts'
import type { CompiledWorldManifest } from '@perspectra/core/kernel'
import type { HostState } from './http-server.ts'
import type { StoredWorldEvent } from '@perspectra/sdk/contracts'
import { gameplayReceiptId } from '../gameplay/gameplay-contract.ts'

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function manifestationText(value: unknown): string | undefined {
  const manifestation = object(value)
  if (typeof manifestation?.description === 'string' && manifestation.description.length > 0) {
    return manifestation.description
  }
  if (!Array.isArray(manifestation?.cues)) return undefined
  const descriptions = manifestation.cues.flatMap(cue => {
    const description = object(cue)?.description
    return typeof description === 'string' && description.length > 0 ? [description] : []
  })
  return descriptions.length === 0 ? undefined : descriptions.join('，')
}

export function modelCharacters(
  manifest: CompiledWorldManifest,
  playerId: CharacterId,
): readonly { readonly actorId: CharacterId; readonly name: string }[] {
  return manifest.characters
    .filter(character => character.characterId !== playerId)
    .filter(character => !('lifecycle' in character) || character.lifecycle === 'active')
    .filter(character => !('controllerClass' in character) || character.controllerClass !== 'manual')
    .sort((left, right) => compareWorldText(left.characterId, right.characterId))
    .map(character => ({
      actorId: character.characterId,
      name: character.name,
    }))
}

export interface PlayerTranscriptLabels {
  readonly entityNames?: ReadonlyMap<string, string>
  readonly locationNames?: ReadonlyMap<string, string>
  readonly activityTransitionReceipts?: ReadonlyMap<string, string>
  readonly playerActivityActions?: ReadonlySet<string>
  readonly onTransition?: (actionId: string) => void
}

const MAX_MAIL_ROWS = 256
const MAX_MAIL_BYTES = 128 * 1024
type Mailbox = NonNullable<HostState['messages']>

/** Outbox entries are the player's own publications. Inbox entries require actual private delivery. */
export function playerMessages(
  view: Pick<CharacterView, 'observations' | 'characterId'>,
  names: ReadonlyMap<string, string>,
  playerId: CharacterId,
  events: readonly StoredWorldEvent[],
  previous?: Mailbox,
) {
  const messages: NonNullable<HostState['messages']> = []
  if (view.characterId !== playerId) return messages
  function add(raw: unknown, outgoing: boolean, id: string, seq: number) {
    const speech = object(raw)
    if (
      speech?.scope !== 'direct' ||
      typeof speech.medium !== 'string' ||
      typeof speech.text !== 'string' ||
      !Array.isArray(speech.addresseeIds) ||
      speech.addresseeIds.length !== 1
    )
      return
    const to = speech.addresseeIds[0]
    if (outgoing ? speech.characterId !== playerId : to !== playerId || speech.characterId === playerId) return
    const contactId = outgoing ? to : speech.characterId
    if (typeof contactId === 'string')
      messages.push({
        id,
        seq,
        contactId,
        name: names.get(contactId) ?? contactId,
        outgoing,
        text: speech.text,
        ...(typeof speech.messageAttachment === 'string' ? { attachment: speech.messageAttachment } : {}),
      })
  }
  for (const event of events) {
    if (event.eventType === 'character.speak') add(event.data, true, event.eventHash, event.seq)
  }
  for (const observation of view.observations) {
    const envelope = object(observation.value),
      content = object(envelope?.content)
    if (envelope?.observerId === playerId && typeof envelope.actionId === 'string' && content?.status === 'accepted')
      add(content.speech, false, envelope.actionId, observation.sourceSeq)
  }
  if (!messages.length && previous) return previous
  messages.sort((a, b) => a.seq - b.seq)
  const all = previous ? previous.concat(messages) : messages
  // Never split a publication. Count the UTF-8 JSON array including separators.
  let bytes = 2
  let start = all.length
  while (start > 0 && all.length - start < MAX_MAIL_ROWS) {
    const row = all[start - 1]!
    bytes += Buffer.byteLength(JSON.stringify(row)) + (start === all.length ? 0 : 1)
    if (bytes > MAX_MAIL_BYTES) break
    Object.freeze(row)
    start--
  }
  const recent = all.slice(start)
  Object.freeze(recent)
  return recent
}

/** Only use action identities to label visible observations. Never project an activity's private state. */
export function activityReceiptLabels(playerId: CharacterId, events: readonly { eventType: string; data: unknown }[]) {
  const activityTransitionReceipts = new Map<string, string>()
  const playerActivityActions = new Set<string>()
  for (const event of events) {
    if (event.eventType !== 'activity.updated') continue
    const data = object(event.data)
    if (!data || typeof data.actionId !== 'string' || typeof data.description !== 'string') continue
    if (data.operation === 'start' || (data.operation === 'resume' && data.requestId === undefined))
      activityTransitionReceipts.set(data.actionId, data.description)
    // Immediate player controls commit their result without the activity metadata of scheduled actions.
    if (data.actorId === playerId && data.operationRef === undefined) playerActivityActions.add(data.actionId)
  }
  return { activityTransitionReceipts, playerActivityActions }
}

function isGameplayReceipt(content: Record<string, unknown> | undefined): content is {
  actorId: string
  operationId: string
  resultDescription: string
} {
  return (
    content?.status === 'accepted' &&
    typeof content.operationId === 'string' &&
    typeof content.actorId === 'string' &&
    !content.actionType &&
    typeof content.resultDescription === 'string' &&
    !!content.resultDescription.trim()
  )
}

export function playerTranscript(
  view: Pick<CharacterView, 'observations' | 'characterId'>,
  names: ReadonlyMap<string, string>,
  playerId: CharacterId,
  labels: PlayerTranscriptLabels = {},
  onCustodyLine?: (itemId: string, seq: number, pickedUpByPlayer: boolean) => void,
): HostState['transcript'] {
  // Both observations commit together, but the player's view can list them in either order.
  // Only a result actually delivered to this player can replace the ordinary interaction feedback.
  const receipts = new Map<string, string>()
  for (const { id, value } of view.observations) {
    const envelope = object(value)
    if (envelope?.observerId !== playerId) continue
    const content = object(envelope.content)
    if (isGameplayReceipt(content)) receipts.set(id, content.actorId)
  }
  return view.observations
    .flatMap(observation => {
      const envelope = object(observation.value)
      const content = object(envelope?.content)
      const speech = object(content?.speech)
      const stage =
        typeof speech?.narration === 'string' && speech.narration.length > 0
          ? speech.narration
          : manifestationText(content?.manifestation)
      // Something that happened around the player: nobody here did it.
      if (typeof content?.eventNotice === 'string')
        return [
          {
            seq: observation.sourceSeq,
            speaker:
              content.externalObservationType === 'perspectra.action-receipt@1'
                ? '外部回执'
                : typeof content.externalObservationType === 'string'
                  ? '外部消息'
                  : '旁白',
            text: content.eventNotice,
            player: false,
            sceneNotice: true as const,
          },
        ]
      if (content?.status !== 'accepted') return []
      const activity = object(content.activity) ?? object(object(content.resultMetadata)?.activity)
      if (
        (activity?.lifecycle === 'started' || activity?.lifecycle === 'resumed') &&
        !speech &&
        typeof content.resultDescription === 'string'
      ) {
        if (typeof envelope?.actionId === 'string') labels.onTransition?.(envelope.actionId)
        const text = content.resultDescription
        if (
          !text.trim() ||
          (typeof envelope?.actionId === 'string' && text === labels.activityTransitionReceipts?.get(envelope.actionId))
        )
          return []
        if (activity.lifecycle === 'started')
          return [{ seq: observation.sourceSeq, speaker: '旁白', text, player: false, sceneNotice: true as const }]
      }
      // Common-script results are projected separately for each recipient by the rulebook.
      if (isGameplayReceipt(content))
        return [
          {
            seq: observation.sourceSeq,
            speaker: '活动结果',
            sceneNotice: true as const,
            text: content.resultDescription,
            player: false,
            ...(content.actorId === playerId ? { interactionReceipt: true as const } : {}),
          },
        ]
      if (
        typeof speech?.characterId !== 'string' ||
        (typeof speech.text !== 'string' && speech.segments === undefined)
      ) {
        if (content?.actionType === 'interact' && typeof content.actorId === 'string') {
          const transfer = object(content.interaction)
          if (typeof transfer?.entityId !== 'string') {
            if (
              !activity &&
              envelope?.observerId === playerId &&
              typeof envelope.actionId === 'string' &&
              receipts.get(gameplayReceiptId(envelope.actionId, playerId)) === content.actorId
            )
              return []
            const activityResult =
              activity ||
              (content.actorId === playerId &&
                envelope?.observerId === playerId &&
                typeof envelope.actionId === 'string' &&
                labels.playerActivityActions?.has(envelope.actionId))
            return typeof content.resultDescription === 'string' && content.resultDescription.trim()
              ? [
                  {
                    seq: observation.sourceSeq,
                    speaker: activityResult ? '活动结果' : (names.get(content.actorId) ?? content.actorId),
                    ...(activityResult
                      ? { sceneNotice: true as const }
                      : { speakerId: brandId(content.actorId, 'CharacterId') }),
                    text: content.resultDescription,
                    ...(content.actorId === playerId && !activity ? { interactionReceipt: true as const } : {}),
                    player: false,
                  },
                ]
              : []
          }
          // The row and its optional backpack navigation share this committed, visible observation.
          // Other transfers supersede the earlier pickup, including an item later given back to the player.
          const ownPickup =
            view.characterId === playerId &&
            envelope?.observerId === playerId &&
            typeof envelope.actionId === 'string' &&
            envelope.actionId.length > 0 &&
            content.contentVisibility !== 'occurrence_only' &&
            content.actorId === playerId &&
            transfer.characterId === playerId &&
            transfer.fromHolderId === null &&
            typeof transfer.fromLocationId === 'string' &&
            transfer.toHolderId === playerId &&
            transfer.toLocationId === null
          onCustodyLine?.(transfer.entityId, observation.sourceSeq, ownPickup)
          // The player reads a label, not the runtime identity of the entity.
          const item = labels.entityNames?.get(transfer.entityId) ?? transfer.entityId
          const destination =
            transfer.toHolderId === null
              ? '解除个人保管，留在当前场所'
              : `交由${names.get(String(transfer.toHolderId)) ?? transfer.toHolderId}保管`
          return [
            {
              seq: observation.sourceSeq,
              speaker: names.get(content.actorId) ?? content.actorId,
              speakerId: brandId(content.actorId, 'CharacterId'),
              text: `${item} 已${destination}。`,
              player: content.actorId === playerId,
            },
          ]
        }
        if ((content?.actionType !== 'move' && content?.actionType !== 'take') || typeof content.actorId !== 'string')
          return []
        const movement = object(content.movement)
        const movedTo =
          typeof movement?.toLocationId === 'string'
            ? (labels.locationNames?.get(movement.toLocationId) ?? movement.toLocationId)
            : undefined
        // Third-person stage text, so a committed action never reads as the character's own line.
        const actor = names.get(content.actorId) ?? content.actorId
        const actionText =
          content.actionType === 'move'
            ? movedTo === undefined
              ? `（${actor}离开了。）`
              : `（${actor}去了${movedTo}。）`
            : `（${actor}拿取了一个物品。）`
        return [
          {
            seq: observation.sourceSeq,
            speaker: names.get(content.actorId) ?? content.actorId,
            speakerId: brandId(content.actorId, 'CharacterId'),
            text: stage === undefined ? actionText : `（${stage}）\n${actionText}`,
            ...(content.actionType === 'move' ? { sceneNotice: true as const } : {}),
            player: content.actorId === playerId,
          },
        ]
      }
      const segments =
        speech.segments === undefined
          ? undefined
          : publicationSegments(speech as WorldJsonObject).filter(segment => segment.text.trim())
      return [
        {
          seq: observation.sourceSeq,
          speaker:
            (names.get(speech.characterId) ?? speech.characterId) +
            (typeof speech.medium === 'string' ? `（${speech.medium}）` : ''),
          speakerId: brandId(speech.characterId, 'CharacterId'),
          ...(speech.medium === undefined && { sceneSpeech: true as const }),
          ...(segments === undefined ? {} : { segments }),
          text:
            segments !== undefined
              ? segments
                  .map(segment => (segment.type === 'narration' ? `（${segment.text}）` : segment.text))
                  .join('\n')
              : stage === undefined
                ? (speech.text as string)
                : [`（${stage}）`, speech.text].filter(Boolean).join('\n'),
          player: speech.characterId === playerId,
        },
      ]
    })
    .sort((left, right) => left.seq - right.seq)
}

/** The seq of the latest event that changed the player's place or who shares it. The stage shows the new
 * place and people once the reader reaches this point, not before. Only arrivals and departures count. */
export function sceneChangedAt(events: readonly SceneEvent[], playerId: string): number {
  return advanceScene(events, playerId).changedAt
}
type SceneEvent = { seq: number; eventType: string; data: unknown }
export class SceneClock {
  #last: SceneEvent | undefined
  #player?: string
  #state?: ReturnType<typeof advanceScene>
  read(events: readonly SceneEvent[], playerId: string) {
    const last = this.#last
    const reuse = last && this.#player === playerId && events[last.seq - 1] === last && Object.isFrozen(last)
    this.#state = advanceScene(events, playerId, reuse ? this.#state : undefined, reuse ? last.seq : 0)
    this.#last = events.at(-1)
    this.#player = playerId
    return this.#state.changedAt
  }
}
function advanceScene(
  events: readonly SceneEvent[],
  playerId: string,
  state = { where: new Map<string, string>(), key: '', changedAt: 0 },
  start = 0,
) {
  const { where } = state
  let { key, changedAt } = state
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    const data = object(event.data)
    const id = data?.characterId
    if (typeof id !== 'string') continue
    const to =
      (event.eventType === 'character.upsert' || event.eventType === 'character.created') &&
      typeof data?.locationId === 'string'
        ? data.locationId
        : event.eventType === 'character.moved' && typeof data?.toLocationId === 'string'
          ? data.toLocationId
          : undefined
    if (to === undefined) continue
    where.set(id, to)
    const here = where.get(playerId)
    const next =
      (here ?? '') +
      '|' +
      [...where]
        .filter(([other, place]) => other !== playerId && place === here)
        .map(([other]) => other)
        .sort()
        .join(',')
    if (next !== key) {
      key = next
      changedAt = event.seq
    }
  }
  return { where, key, changedAt }
}

export function defaultGameDirectory(): string {
  const configured = process.env.HCW_PLAYTEST_DATA_DIRECTORY?.trim()
  if (configured) return resolve(configured)
  let candidate: string
  do {
    candidate = resolve(
      '.tmp',
      `web-playtest-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}`,
    )
  } while (existsSync(candidate))
  return candidate
}
