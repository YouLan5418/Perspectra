import type { CharacterId, WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { currentEntityState, type CompiledWorldManifest, type RulebookEvent } from '@perspectra/core/kernel'

const object = (value: WorldJsonValue | undefined): WorldJsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as WorldJsonObject) : undefined

export interface ExecutionResultInput {
  readonly manifest: CompiledWorldManifest
  readonly events: readonly RulebookEvent[]
  readonly actorId: CharacterId
  /** Omitted when the actor is reading its own result. */
  readonly observerId?: CharacterId
  readonly action: { readonly actionType: string; readonly parameters: WorldJsonValue }
  readonly status: string
  readonly reason: string | null
}
export type ExecutionResult = (
  input: ExecutionResultInput,
) => WorldJsonObject & { readonly observationMetadata?: WorldJsonObject }
export const statusOnly: ExecutionResult = ({ status }) => ({ status })

export function executionFacts(input: ExecutionResultInput) {
  const { status, reason } = input
  const parameters = object(input.action.parameters)
  const target = object(parameters?.targetRef)
  if (status === 'accepted') {
    // The character reads a label when the author declared one; entityId stays the fallback for unnamed targets.
    const entityId = target?.kind === 'entity' && typeof target.id === 'string' ? target.id : undefined
    const entityLabel =
      entityId === undefined
        ? undefined
        : (input.manifest.entities.find(entity => entity.entityId === entityId)?.name ?? entityId)
    const state = entityId === undefined ? undefined : currentEntityState(input.events, entityId)
    if (state && entityLabel !== undefined) return { status, reason, entity: { label: entityLabel, kind: state.kind } }
    return { status, reason }
  }
  if (target?.kind === 'entity' && typeof target.id === 'string') {
    const state = currentEntityState(input.events, target.id)
    const lastChange = input.events.findLastIndex(
      event =>
        (event.eventType === 'entity.transferred' ||
          event.eventType === 'entity.upsert' ||
          event.eventType === 'entity.taken') &&
        object(event.data)?.entityId === target.id,
    )
    // Possession must be known through this character's own observation, not a global state lookup alone.
    const knowsHolder = input.events.some((event, index) => {
      const value = object(object(event.data)?.value)
      const transfer = object(object(value?.content)?.interaction)
      return (
        index > lastChange &&
        event.eventType === 'observation.upsert' &&
        value?.observerId === (input.observerId ?? input.actorId) &&
        transfer?.entityId === target.id &&
        transfer?.toHolderId === state?.holderId
      )
    })
    if (
      (reason === 'PARTICIPANT_NOT_AUTHORIZED' || reason === 'ITEM_NOT_AVAILABLE') &&
      state?.holderId !== null &&
      state?.holderId !== undefined &&
      knowsHolder
    ) {
      const holder = input.manifest.characters.find(character => character.characterId === state.holderId)
      return { status, reason, knownHolder: { name: holder?.name } }
    }
  }
  return { status, reason }
}
