import Ajv, { type ValidateFunction } from 'ajv'
import type { ContentGameplay, GameplayEffect } from '@perspectra/sdk'
import {
  canonicalizeWorldJson,
  STATUS_VALUE_LIMIT,
  jsonTextAt,
  type RulebookEvent,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  componentAddress,
  componentIndex,
  componentSlot,
  projectKnownComponents,
  type ComponentChange,
  type ComponentReveal,
  type ComponentTarget,
} from '@perspectra/core/store'
import { statusExact, statusObject, statusStrings } from './status-state.ts'

type Definitions = NonNullable<ContentGameplay['components']>
type ComponentEffect = Extract<GameplayEffect, { kind: 'component' }>
type Context = {
  readonly locationIds: ReadonlySet<string>
  readonly object: (id: string) => { readonly templateId?: string } | undefined
  readonly visibleTo?: (observerId: string, target: ComponentTarget) => boolean
}

export class ComponentState {
  readonly #definitions = new Map<string, Definitions[number]>()
  readonly #validators = new Map<string, ValidateFunction<WorldJsonValue>>()

  constructor(definitions: Definitions) {
    if (!Array.isArray(definitions) || definitions.length > 64) throw new TypeError('GAMEPLAY_COMPONENT_LIMIT')
    const ajv = new Ajv({ strict: true })
    for (const definition of definitions) {
      const { key, label, type, scope, schema } = definition
      statusExact(
        statusObject(definition),
        ['key', 'label', 'scope', 'type'],
        ['schema', 'entityIds', 'templateIds', 'locationIds', 'alwaysKnown', 'playerTruth'],
      )
      if (
        typeof key !== 'string' ||
        !/^[a-z][a-z0-9-]{0,40}$/u.test(key) ||
        typeof label !== 'string' ||
        !label.trim() ||
        label.length > 80 ||
        !['number', 'string', 'boolean', 'object', 'array', 'null'].includes(type) ||
        (scope !== 'entity' && scope !== 'location') ||
        (scope === 'entity'
          ? definition.locationIds !== undefined
          : definition.entityIds !== undefined || definition.templateIds !== undefined)
      )
        throw new TypeError('GAMEPLAY_COMPONENT_DEFINITION_INVALID')
      if (this.has(key)) throw new TypeError('GAMEPLAY_DUPLICATE_COMPONENT: ' + key)
      for (const field of ['entityIds', 'templateIds', 'locationIds'] as const)
        if (definition[field] !== undefined) statusStrings(definition[field], field)
      for (const field of ['alwaysKnown', 'playerTruth'] as const)
        if (definition[field] !== undefined && typeof definition[field] !== 'boolean')
          throw new TypeError('GAMEPLAY_COMPONENT_DEFINITION_INVALID')
      if (schema !== undefined && statusObject(schema).type !== undefined && schema.type !== type)
        throw new TypeError('GAMEPLAY_COMPONENT_SCHEMA_TYPE_INVALID')
      this.#validators.set(key, ajv.compile<WorldJsonValue>({ type, ...schema }))
      this.#definitions.set(key, definition)
    }
  }

  has(key: string) {
    return this.#definitions.has(key)
  }

  truth(events: readonly RulebookEvent[]): ComponentChange[] {
    const rows: ComponentChange[] = []
    for (const [slot, { value }] of componentIndex(events).latest) {
      const address = componentAddress(slot)
      if (this.has(address.key)) rows.push({ ...address, value: structuredClone(value) })
    }
    return rows
  }

  known(events: readonly RulebookEvent[], observerId: string, isTargetVisible?: (target: ComponentTarget) => boolean) {
    return projectKnownComponents(componentIndex(events), observerId, this.#definitions, isTargetVisible)
  }

  playerTruth(events: readonly RulebookEvent[]) {
    return this.truth(events).flatMap(row => {
      const definition = this.#definitions.get(row.key)!
      return definition.playerTruth ? [{ ...row, label: definition.label }] : []
    })
  }

  #address({ target, key }: Pick<ComponentChange, 'target' | 'key'>, context: Context) {
    const definition = this.#definitions.get(key)
    if (!definition) throw new TypeError('GAMEPLAY_COMPONENT_NOT_OWNED: ' + key)
    statusExact(statusObject(target), ['kind', 'id'])
    const { kind, id } = target
    jsonTextAt(id, 'component.target.id')
    if (kind !== definition.scope || id.includes('\0')) throw new TypeError('GAMEPLAY_COMPONENT_TARGET_INVALID')
    if (kind === 'location') {
      if (!context.locationIds.has(id) || (definition.locationIds && !definition.locationIds.includes(id)))
        throw new TypeError('GAMEPLAY_COMPONENT_LOCATION_INVALID')
    } else {
      const entity = context.object(id)
      if (
        !entity ||
        (definition.entityIds && !definition.entityIds.includes(id)) ||
        (definition.templateIds && (!entity.templateId || !definition.templateIds.includes(entity.templateId)))
      )
        throw new TypeError('GAMEPLAY_COMPONENT_ENTITY_INVALID')
    }
    return componentSlot({ target, key })
  }

  validateEvent(
    events: readonly RulebookEvent[],
    data: Pick<ComponentEffect, 'changes' | 'reveals' | 'description'>,
    sceneIds: readonly string[],
    context: Context,
  ): ComponentReveal[] {
    const { changes, reveals = [], description } = data
    if (
      !Array.isArray(changes) ||
      !Array.isArray(reveals) ||
      changes.length > 64 ||
      reveals.length > 64 ||
      (description !== undefined && (typeof description !== 'string' || description.length > 2000))
    )
      throw new TypeError('GAMEPLAY_COMPONENT_EVENT_INVALID')
    const { latest } = componentIndex(events)
    const pending = new Map<string, WorldJsonValue>()
    const counts = new Map<string, number>()
    for (const change of changes) {
      statusExact(statusObject(change), ['target', 'key', 'value'])
      const slot = this.#address(change, context)
      if (pending.has(slot)) throw new TypeError('GAMEPLAY_COMPONENT_CONFLICT')
      const { key, target, value } = change
      if (canonicalizeWorldJson(value).byteLength > STATUS_VALUE_LIMIT || !this.#validators.get(key)!(value))
        throw new TypeError('GAMEPLAY_COMPONENT_VALUE_INVALID: ' + key)
      if (target.kind === 'entity' && !latest.has(slot)) {
        const prefix = 'entity\0' + target.id + '\0'
        const count = counts.get(target.id) ?? [...latest.keys()].filter(k => k.startsWith(prefix)).length
        if (count >= 16) throw new RangeError('GAMEPLAY_ENTITY_COMPONENT_LIMIT')
        counts.set(target.id, count + 1)
      }
      pending.set(slot, value)
    }
    return reveals.map(reveal => {
      statusExact(statusObject(reveal), ['observerId', 'target', 'key'], ['value'])
      const slot = this.#address(reveal, context)
      if (
        !sceneIds.includes(reveal.observerId) ||
        (this.#definitions.get(reveal.key)?.alwaysKnown && !context.visibleTo?.(reveal.observerId, reveal.target))
      )
        throw new TypeError('GAMEPLAY_COMPONENT_AUDIENCE_INVALID')
      const value = pending.has(slot) ? pending.get(slot) : latest.get(slot)?.value
      if (
        value === undefined ||
        (reveal.value !== undefined &&
          !Buffer.from(canonicalizeWorldJson(value)).equals(canonicalizeWorldJson(reveal.value)))
      )
        throw new TypeError('GAMEPLAY_COMPONENT_REVEAL_INVALID')
      return { ...reveal, value: structuredClone(value) }
    })
  }
}
