import { randomUUID } from 'node:crypto'
import Ajv, { type ValidateFunction } from 'ajv'
import type {
  CapabilityContextActivity,
  CapabilityContextProof,
  CapabilityContextSnapshot,
  CapabilityWorld,
} from '@perspectra/sdk'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

type Frame = Record<string, unknown>
type Entry = { proof: CapabilityContextProof; expires: number; value?: WorldJsonObject }
const limit = 16 * 1024

/** This is connection-local; a new socket or mounted activity receives a fresh table and high-water marks. */
export class CarrierContext {
  readonly #generation = randomUUID()
  // Only the per-mount token crosses the wire. The transport proof stays private.
  #wireGeneration: string | null = null
  readonly #schemas = new Map<string, ValidateFunction>()
  #activity: CapabilityContextActivity | undefined
  #entries = new Map<string, Entry>()
  constructor(
    readonly world: CapabilityWorld,
    readonly clock: () => number = () => performance.now(),
  ) {
    const ajv = new Ajv({ strict: true })
    for (const slot of world.contextSlots ?? []) this.#schemas.set(slot.key, ajv.compile(slot.schema))
  }
  get contextGeneration() {
    this.sweep()
    return this.#wireGeneration
  }
  sweep() {
    const now = this.world.contextActivity?.()
    if (this.#activity?.id !== now?.id || this.#activity?.epoch !== now?.epoch) {
      this.#entries.clear()
      this.#wireGeneration = now ? randomUUID() : null
    }
    this.#activity = now
    const time = this.clock()
    for (const entry of this.#entries.values()) if (entry.expires <= time) delete entry.value
    return now
  }
  put(frame: Frame): 'accepted' | 'stale' | 'unavailable' {
    const { key, characterId, revision, value, contextGeneration, expectedActivityId } = frame
    const activity = this.sweep()
    if (
      !activity ||
      typeof contextGeneration !== 'string' ||
      !contextGeneration ||
      (expectedActivityId !== undefined && typeof expectedActivityId !== 'string') ||
      typeof key !== 'string' ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      Object.keys(frame).some(
        k =>
          ![
            'type',
            'id',
            'capabilityId',
            'version',
            'deviceScope',
            'contextGeneration',
            'expectedActivityId',
            'key',
            'characterId',
            'revision',
            'value',
          ].includes(k),
      )
    )
      return 'unavailable'
    if (
      contextGeneration !== this.#wireGeneration ||
      (expectedActivityId !== undefined && expectedActivityId !== activity.id)
    )
      return 'stale'
    const slot = this.world.contextSlots?.find(row => row.key === key)
    if (
      !slot ||
      (slot.scope === 'character'
        ? typeof characterId !== 'string' ||
          !slot.characters.includes(characterId) ||
          !activity.participants.includes(characterId)
        : characterId !== undefined || !activity.participants.some(id => slot.characters.includes(id)))
    )
      return 'unavailable'
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Buffer.byteLength(JSON.stringify(value)) > limit ||
      !this.#schemas.get(key)?.(value)
    )
      return 'unavailable'
    const mapKey = this.#key(key, characterId as string | undefined)
    const previous = this.#entries.get(mapKey)
    if (previous && revision <= previous.proof.revision) return 'stale'
    if (!previous && this.#entries.size >= 128) return 'unavailable'
    this.#entries.set(mapKey, {
      proof: {
        key,
        activityId: activity.id,
        activityEpoch: activity.epoch,
        revision,
        generation: this.#generation,
        ...(typeof characterId === 'string' ? { characterId } : {}),
      },
      value: structuredClone(value) as WorldJsonObject,
      expires: this.clock() + slot.maxAgeMs,
    })
    return 'accepted'
  }
  read(key: string, actorId: string, activityId: string): CapabilityContextSnapshot | undefined {
    const activity = this.sweep()
    const slot = this.world.contextSlots?.find(row => row.key === key)
    if (
      !activity ||
      activity.id !== activityId ||
      !slot?.characters.includes(actorId) ||
      !activity.participants.includes(actorId)
    )
      return
    const entry = this.#entries.get(this.#key(key, slot.scope === 'character' ? actorId : undefined))
    if (entry?.value) return { proof: { ...entry.proof }, value: structuredClone(entry.value) }
  }
  remaining(proof: CapabilityContextProof): number {
    this.sweep()
    const entry = this.#entries.get(this.#key(proof.key, proof.characterId))
    return entry?.value !== undefined &&
      entry.proof.generation === proof.generation &&
      entry.proof.activityEpoch === proof.activityEpoch &&
      entry.proof.activityId === proof.activityId &&
      entry.proof.revision === proof.revision
      ? Math.floor(entry.expires - this.clock())
      : 0
  }
  #key(key: string, actor?: string) {
    return JSON.stringify([key, actor])
  }
}
