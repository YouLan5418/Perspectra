import { parseExpressionSegments } from '@perspectra/sdk/contracts'
import {
  compareWorldText,
  type PlayerActionInput,
  type RulebookEvent,
  type RulebookResolution,
  type WorldEventDraft,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { currentSceneDecisionStates, sceneObserverIds } from './scene-state.ts'
import { manifestUsesFrozenInteractions, type CompiledWorldManifest } from './world-spec.ts'

export type { PlayerActionInput, RulebookEvent, RulebookResolution } from '@perspectra/sdk/contracts'

/** Revalidate a durable Inbox payload before it reaches any deterministic Rulebook. */
export function parsePlayerActionInput(value: WorldJsonValue): PlayerActionInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError('claimed player action must be an object')
  const action = value as Record<string, WorldJsonValue>
  const keys = Object.keys(action).sort(compareWorldText)
  if (keys.join(',') !== 'actionType,parameters' || typeof action.actionType !== 'string') {
    throw new TypeError('claimed player action has an invalid shape')
  }
  return { actionType: action.actionType, parameters: action.parameters! }
}

export function worldJsonObject(value: WorldJsonValue): Record<string, WorldJsonValue> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, WorldJsonValue>)
    : undefined
}

export function currentLocation(events: readonly RulebookEvent[], characterId: string): string | undefined {
  let locationId: string | undefined
  for (const event of events) {
    const data = worldJsonObject(event.data)
    if (data?.characterId !== characterId) continue
    if (
      (event.eventType === 'character.upsert' || event.eventType === 'character.created') &&
      typeof data.locationId === 'string'
    )
      locationId = data.locationId
    if (event.eventType === 'character.moved' && typeof data.toLocationId === 'string') locationId = data.toLocationId
  }
  return locationId
}

// This reserved location.upsert field is written only by a committed Director lifecycle batch.
export function closedDirectorLocations(events: readonly RulebookEvent[]): ReadonlySet<string> {
  const closed = new Set<string>()
  for (const event of events) {
    if (event.eventType !== 'location.upsert') continue
    const value = worldJsonObject(event.data)
    if (value?.directorAccess === 'closed' && typeof value.locationId === 'string') closed.add(value.locationId)
  }
  return closed
}

export interface EntityState extends WorldJsonObject {
  readonly entityId: string
  readonly locationId: string | null
  /** Current custody/carrying assignment, not hand contact or legal ownership. */
  readonly holderId: string | null
  readonly kind: string
}

/** Rebuild one entity's authoritative location/holder state from the exact Event prefix. */
export function currentEntityState(events: readonly RulebookEvent[], entityId: string): EntityState | undefined {
  let state: EntityState | undefined
  for (const event of events) {
    const data = worldJsonObject(event.data)
    if (data?.entityId !== entityId) continue
    if (event.eventType === 'entity.upsert') {
      // A held item keeps its holder when its kind changes: then the upsert names the holder and no location.
      const held = typeof data.holderId === 'string'
      if (typeof data.kind !== 'string' || (held ? data.locationId !== null : typeof data.locationId !== 'string')) {
        throw new TypeError(`entity.upsert for ${entityId} is malformed`)
      }
      state = {
        entityId,
        locationId: held ? null : (data.locationId as string),
        holderId: held ? (data.holderId as string) : null,
        kind: data.kind,
      }
    }
    if (event.eventType === 'entity.transferred') {
      if (
        state === undefined ||
        state.locationId !== data.fromLocationId ||
        state.holderId !== data.fromHolderId ||
        typeof data.characterId !== 'string' ||
        typeof data.interactionId !== 'string' ||
        !(
          (typeof data.toLocationId === 'string' && data.toHolderId === null) ||
          (data.toLocationId === null && typeof data.toHolderId === 'string')
        )
      ) {
        throw new TypeError(`entity.transferred for ${entityId} violates the entity event prefix`)
      }
      state = { ...state, locationId: data.toLocationId as string | null, holderId: data.toHolderId as string | null }
    }
    if (event.eventType === 'entity.taken') {
      if (
        state === undefined ||
        typeof data.characterId !== 'string' ||
        typeof data.fromLocationId !== 'string' ||
        state.holderId !== null ||
        state.locationId !== data.fromLocationId
      ) {
        throw new TypeError(`entity.taken for ${entityId} violates the entity event prefix`)
      }
      state = { ...state, locationId: null, holderId: data.characterId }
    }
  }
  return state
}

export function currentCharacterLifecycle(
  events: readonly RulebookEvent[],
  characterId: string,
): 'active' | 'incapacitated' | 'dead' | 'departed' | undefined {
  let state: 'active' | 'incapacitated' | 'dead' | 'departed' | undefined
  for (const event of events) {
    const data = worldJsonObject(event.data)
    if (data?.characterId !== characterId) continue
    if (event.eventType === 'character.upsert' || event.eventType === 'character.created') state ??= 'active'
    if (
      event.eventType === 'character.lifecycle-changed' &&
      (data.lifecycleState === 'active' ||
        data.lifecycleState === 'incapacitated' ||
        data.lifecycleState === 'dead' ||
        data.lifecycleState === 'departed')
    )
      state = data.lifecycleState
  }
  return state
}

export function rejectRulebookResolution(characterId: string, actionType: string, reason: string): RulebookResolution {
  return {
    status: 'rejected',
    reason,
    events: [{ eventType: 'action.rejected', eventVersion: 1, data: { characterId, actionType, reason } }],
  }
}

function resolveSpeech(
  manifest: CompiledWorldManifest,
  events: readonly RulebookEvent[],
  characterId: string,
  parameters: Record<string, WorldJsonValue> | undefined,
  maximumCharacters = 2000,
): RulebookResolution {
  let segments
  if (parameters?.segments !== undefined) {
    try {
      segments = parseExpressionSegments(parameters.segments, maximumCharacters)
    } catch {
      return rejectRulebookResolution(characterId, 'speak', 'invalid expression segments')
    }
    if (parameters.text !== undefined || parameters.narration !== undefined) {
      return rejectRulebookResolution(characterId, 'speak', 'mixed expression representations')
    }
  }
  const text = parameters?.text
  const narration = parameters?.narration
  const scope = parameters?.scope ?? 'scene_public'
  const addresseeIds = parameters?.addresseeIds ?? []
  const recipients = Array.isArray(addresseeIds) ? addresseeIds : []
  const replyTo = parameters?.replyTo ?? null
  const declaredSpeechAct = parameters?.declaredSpeechAct ?? null
  // Publishing expression proves only that this character communicated it. Narrative
  // content is never interpreted as a state patch or a successful interaction.
  // Only the named publication fields below are emitted; extra model annotations
  // have no effect and need not discard an otherwise valid expression.
  const validNarration = narration === undefined || typeof narration === 'string'
  const validText =
    typeof text === 'string' &&
    (text.trim().length > 0 || (typeof narration === 'string' && narration.trim().length > 0))
  const validScope = scope === 'scene_public' || scope === 'direct' || scope === 'private' || scope === 'self'
  const validAddressees =
    Array.isArray(addresseeIds) &&
    addresseeIds.every(
      value =>
        typeof value === 'string' &&
        value !== characterId &&
        manifest.characters.some(character => character.characterId === value),
    ) &&
    new Set(addresseeIds).size === addresseeIds.length
  const validAddressing = scope === 'direct' || scope === 'private' ? recipients.length > 0 : recipients.length === 0
  const validOptionalText = (value: WorldJsonValue): boolean =>
    value === null || (typeof value === 'string' && value.length > 0 && value.trim() === value)
  if (
    (segments === undefined && (!validText || !validNarration)) ||
    !validScope ||
    !validAddressees ||
    !validAddressing ||
    !validOptionalText(replyTo) ||
    !validOptionalText(declaredSpeechAct)
  ) {
    return rejectRulebookResolution(characterId, 'speak', 'speak parameters are invalid')
  }
  if (scope === 'direct' || scope === 'private') {
    const scene = currentSceneDecisionStates(events).find(
      value => value.lifecycle === 'active' && value.participantIds.some(id => id === characterId),
    )
    const present = new Set<string>(scene === undefined ? [] : sceneObserverIds(events, scene))
    if (recipients.some(id => typeof id !== 'string' || !present.has(id))) {
      return {
        ...rejectRulebookResolution(characterId, 'speak', 'SPEECH_RECIPIENT_UNREACHABLE'),
        observationScope: { scope: 'self' },
      }
    }
  }
  return {
    status: 'accepted',
    events: [
      {
        eventType: 'character.speak',
        eventVersion: 1,
        data: {
          characterId,
          ...(segments === undefined
            ? { text: text!, ...(narration === undefined ? {} : { narration }) }
            : { segments }),
          addresseeIds: recipients,
          scope,
          replyTo,
          declaredSpeechAct,
        },
      },
    ],
    observationScope: {
      scope,
      ...(scope === 'direct' || scope === 'private' ? { recipientIds: recipients as readonly string[] } : {}),
    },
  }
}

/** Shared deterministic speech and movement rules for Manifest v10. */
export class SpeakMoveRulebook {
  resolveSupported(
    manifest: CompiledWorldManifest,
    events: readonly RulebookEvent[],
    characterId: string,
    action: PlayerActionInput,
    maximumCharacters = 2000,
  ): RulebookResolution | undefined {
    if (!manifestUsesFrozenInteractions(manifest)) {
      return rejectRulebookResolution(characterId, action.actionType, 'the shared Rulebook only serves Manifest v10')
    }
    const lifecycle = currentCharacterLifecycle(events, characterId)
    if (lifecycle !== 'active')
      return rejectRulebookResolution(
        characterId,
        action.actionType,
        `character lifecycle ${lifecycle ?? 'missing'} cannot act`,
      )
    if (action.actionType === 'interact' || action.actionType === 'take') {
      return rejectRulebookResolution(
        characterId,
        action.actionType,
        'Manifest v10 resolves interact and take through the frozen interaction path',
      )
    }
    const parameters = worldJsonObject(action.parameters)
    if (action.actionType === 'speak') {
      return resolveSpeech(manifest, events, characterId, parameters, maximumCharacters)
    }
    if (action.actionType === 'move') {
      const target = parameters?.locationId
      if (typeof target !== 'string' || !manifest.locations.some(location => location.locationId === target)) {
        return rejectRulebookResolution(characterId, action.actionType, 'move target is not a manifest location')
      }
      if (closedDirectorLocations(events).has(target))
        return rejectRulebookResolution(characterId, action.actionType, 'DIRECTOR_LOCATION_CLOSED')
      const from = currentLocation(events, characterId)
      if (from === target)
        return rejectRulebookResolution(characterId, action.actionType, 'character is already at the target location')
      const moveEvent: WorldEventDraft = {
        eventType: 'character.moved',
        eventVersion: 1,
        data: {
          characterId,
          fromLocationId: from ?? null,
          toLocationId: target,
          movementSource: { kind: 'move', rule: 'builtin:speak-move/v2' },
        },
      }
      return {
        status: 'accepted',
        events: [moveEvent],
      }
    }
    return undefined
  }

  resolve(
    manifest: CompiledWorldManifest,
    events: readonly RulebookEvent[],
    characterId: string,
    action: PlayerActionInput,
    maximumCharacters = 2000,
  ): RulebookResolution {
    return (
      this.resolveSupported(manifest, events, characterId, action, maximumCharacters) ??
      rejectRulebookResolution(characterId, action.actionType, 'action type is not afforded by the V0 Rulebook')
    )
  }
}
