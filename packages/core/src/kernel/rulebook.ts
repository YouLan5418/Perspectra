import { worldFactIndex, worldJsonObject, type ActorFact, type ObjectFact } from './world-fact-index.ts'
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

export { worldJsonObject }

export function currentLocation(events: readonly RulebookEvent[], characterId: string): string | undefined {
  return worldFactIndex(events).location(characterId)
}

export function currentCharacterLifecycle(
  events: readonly RulebookEvent[],
  characterId: string,
): ActorFact['lifecycle'] {
  return worldFactIndex(events).lifecycle(characterId)
}

export interface EntityState extends WorldJsonObject {
  readonly entityId: string
  readonly locationId: string | null
  /** Current custody/carrying assignment, not hand contact or legal ownership. */
  readonly holderId: string | null
  readonly kind: string
}

// 保持旧入口的返回形状和独立副本，不把父指针传给旧规则。
function entityState(fact: ObjectFact | undefined): EntityState | undefined {
  if (!fact) return undefined
  const { entityId, locationId, holderId, kind } = fact
  return { entityId, locationId, holderId, kind }
}

export function currentEntityState(events: readonly RulebookEvent[], entityId: string): EntityState | undefined {
  return entityState(worldFactIndex(events).object(entityId))
}

export function interactionFacts(events: readonly RulebookEvent[]) {
  const facts = worldFactIndex(events)
  facts.assertValid()
  return {
    location: facts.location,
    lifecycle: facts.lifecycle,
    entity: (id: string) => entityState(facts.object(id)),
  }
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
  // Batch the same v10 move checks over known manifest locations, once per actor.
  destinations(manifest: CompiledWorldManifest, events: readonly RulebookEvent[], characterId: string) {
    if (!manifestUsesFrozenInteractions(manifest)) return []
    const state = interactionFacts(events)
    if (state.lifecycle(characterId) !== 'active') return []
    const from = state.location(characterId)
    const exits = manifest.locations.find(location => location.locationId === from)?.exits
    return manifest.locations
      .filter(({ locationId }) => locationId !== from && (exits === undefined || exits.includes(locationId)))
      .map(({ locationId, name }) => ({ locationId, name }))
  }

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
      const from = currentLocation(events, characterId)
      if (from === target)
        return rejectRulebookResolution(characterId, action.actionType, 'character is already at the target location')
      const exits = manifest.locations.find(location => location.locationId === from)?.exits
      if (exits !== undefined && !exits.includes(target))
        return rejectRulebookResolution(characterId, action.actionType, 'LOCATION_EXIT_UNREACHABLE')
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
