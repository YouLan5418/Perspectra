import {
  ACTIVITY_MANAGEMENT_OPERATIONS,
  activityOperationId,
  hashWorldJson,
  statusOperationId,
  worldAddressKey,
  type AutonomousRole,
  type WorldAddress,
  type StoredWorldEvent,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import {
  currentCharacterLifecycle,
  currentLocation,
  RulebookRegistry,
  type ActionAffordance,
  type RulebookResolver,
} from '@perspectra/core/kernel'
import { autonomousActionAllowed, validateAutonomyRoles } from '../gameplay/autonomy-state.ts'
import { statusData } from '../gameplay/status-state.ts'
import type { WorldStore } from '@perspectra/core/store'
import {
  matchesAutonomyStatus,
  type AutonomyAction,
  type AutonomyInstance,
  type AutonomySource,
  type AutonomyStatusTransition,
} from '@perspectra/sdk'
import type { StatusRuntime } from './status-runtime.ts'
const management = ACTIVITY_MANAGEMENT_OPERATIONS
function object(value: unknown): WorldJsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('自主配置需要对象')
  return value as WorldJsonObject
}
/** Extract committed action metadata; the selected policy decides frequency, never writes facts. */
export class AutonomyRuntime {
  readonly roles: readonly AutonomousRole[]
  readonly #definitionTypes = new Set<string>()
  #history:
    | {
        store: WorldStore
        address: string
        playerId: string
        through: number
        hash: string
        actions: AutonomyAction[]
      }
    | undefined
  constructor(
    readonly mechanism: AutonomyInstance,
    source: AutonomySource,
    playerId: string,
  ) {
    this.roles = validateAutonomyRoles(mechanism.roles, source, playerId)
    for (const role of this.roles)
      for (const trigger of role.triggers)
        if ('definitionId' in trigger && trigger.definitionId !== undefined)
          this.#definitionTypes.add(trigger.actionType)
  }
  get instruction() {
    return this.mechanism.instruction
  }
  get hasStatusTriggers() {
    return this.roles.some(role => role.triggers.some(trigger => 'statusKey' in trigger))
  }
  /** Match committed changes, and authorize both sides independently from each role's known view. */
  dueForStatus(
    store: WorldStore,
    address: WorldAddress,
    afterSeq: number,
    status: Pick<StatusRuntime, 'known'>,
  ): AutonomousRole[] {
    const events = store.readEvents(address)
    const roles = this.roles.filter(
      role =>
        role.triggers.some(trigger => 'statusKey' in trigger) &&
        currentCharacterLifecycle(events, role.characterId) === 'active' &&
        role.locationIds.includes(currentLocation(events, role.characterId) ?? ''),
    )
    if (!roles.length) return []
    const keys = new Set(
      roles.flatMap(role => role.triggers.flatMap(trigger => ('statusKey' in trigger ? [trigger.statusKey] : []))),
    )
    const statusTransitions: AutonomyStatusTransition[] = []
    const previousValues = new Map<string, WorldJsonValue>()
    const equals = (a: WorldJsonValue, b: WorldJsonValue) =>
      hashWorldJson('autonomy-status', a) === hashWorldJson('autonomy-status', b)
    for (const [index, event] of events.entries()) {
      if (event.eventType !== 'status.updated') continue
      const data = statusData(event)
      for (const change of data.changes) {
        if (!keys.has(change.key)) continue
        const slot = JSON.stringify([change.holderId, change.key])
        const previous = previousValues.get(slot)
        previousValues.set(slot, change.value)
        if (
          event.seq <= afterSeq ||
          data.source.kind === 'initial' ||
          (previous !== undefined && equals(previous, change.value))
        )
          continue
        for (const role of roles) {
          const id = role.characterId
          if (change.holderId !== null && change.holderId !== id) continue
          const triggers = role.triggers.filter(
            trigger =>
              'statusKey' in trigger &&
              trigger.statusKey === change.key &&
              (trigger.to === undefined || equals(trigger.to, change.value)) &&
              (trigger.from === undefined || (previous !== undefined && equals(trigger.from, previous))),
          )
          if (!triggers.length) continue
          const matchesKey = (entry: { holderId: string | null; key: string; current: boolean }) =>
            entry.holderId === change.holderId && entry.key === change.key && entry.current
          const to = status.known(events.slice(0, index + 1), id).find(matchesKey)
          if (!to || !equals(to.value, change.value)) continue
          const from = status.known(events.slice(0, index), id).find(matchesKey)
          const transition: AutonomyStatusTransition = {
            characterId: id,
            seq: event.seq,
            statusKey: change.key,
            ...(from && previous !== undefined && equals(from.value, previous) ? { from: from.value } : {}),
            to: to.value,
          }
          if (!triggers.some(trigger => 'statusKey' in trigger && matchesAutonomyStatus(trigger, transition))) continue
          statusTransitions.push(transition)
        }
      }
    }
    if (!statusTransitions.length) return []
    const selected = this.mechanism.due({ actions: [], afterSeq, statusTransitions })
    return roles.filter(
      role =>
        selected.includes(role.characterId) &&
        statusTransitions.some(change => change.characterId === role.characterId),
    )
  }
  /** Cache just the committed action summaries consumed by this policy. Parameters and authority stay local
   * to this read. An as-of prefix may even end inside an activity handoff transaction. */
  #actions(
    store: WorldStore,
    address: WorldAddress,
    playerId: string,
    history: readonly StoredWorldEvent[],
  ): AutonomyAction[] {
    const key = worldAddressKey(address)
    const prior = this.#history
    const cached =
      prior &&
      // Event hashes do not cover separately stored action parameters.
      prior.store === store &&
      prior.address === key &&
      prior.playerId === playerId &&
      history[prior.through - 1]?.eventHash === prior.hash &&
      history[prior.through]?.transactionId !== history[prior.through - 1]?.transactionId
        ? prior
        : undefined
    const events = history.slice(cached?.through ?? 0)
    // A round the player let pass is their turn too, whatever the role's triggers: it is how they yield time.
    const pause = (e: StoredWorldEvent) =>
      e.eventType === 'status.updated' &&
      object(object(e.data).source).kind === 'round' &&
      object(object(e.data).source).pause === true
    const actions = events.filter(
      e =>
        pause(e) ||
        (e.eventType === 'action.resolved' &&
          object(e.data).sourceRole === 'player' &&
          object(e.data).actorId === playerId &&
          object(e.data).accepted === true),
    )
    const activities = new Map<string, Map<string, WorldJsonObject>>()
    for (const event of events) {
      if (event.eventType !== 'activity.updated') continue
      const data = object(event.data)
      let transaction = activities.get(event.transactionId)
      if (!transaction) activities.set(event.transactionId, (transaction = new Map()))
      transaction.set(String(data.actionId), data)
    }
    const authority = new Map<string, WorldJsonObject>()
    const parameters = (event: StoredWorldEvent): WorldJsonObject => {
      let record = authority.get(event.transactionId)
      if (!record) {
        record = store.readRoundAuthority(address, event.transactionId)?.authority
        if (!record) throw new Error('自主计数缺少已提交行动记录')
        authority.set(event.transactionId, record)
      }
      if (Array.isArray(record.actions)) {
        const action = record.actions.map(object).find(a => a.actionId === object(event.data).actionId)
        if (!action) throw new Error('自主计数找不到玩家行动')
        return object(action.parameters)
      }
      // A player's status operation records its operation name, the definition being status:<operation>.
      // A player's SMS records only its action, with no request.
      const request = record.request === undefined ? {} : object(record.request)
      if (record.action === undefined && typeof request.operation === 'string')
        return { definitionRef: { id: statusOperationId(request.operation) } }
      return record.action === undefined ? {} : object(object(record.action).parameters)
    }
    const added = actions.flatMap<AutonomyAction>(event => {
      if (pause(event)) return [{ transactionId: event.transactionId, seq: event.seq, pause: true }]
      // A single transaction may finish a normal operation and start a successor.
      // Match the update belonging to this specific player action before filtering management.
      const data = object(event.data),
        update = activities.get(event.transactionId)?.get(String(data.actionId)),
        operation = update?.operation
      if (typeof operation === 'string' && management.has(operation)) return []
      const definitionId =
        update && typeof operation === 'string'
          ? activityOperationId(operation)
          : this.#definitionTypes.has(String(data.actionType))
            ? (parameters(event).definitionRef as WorldJsonObject | undefined)?.id
            : undefined
      return [
        {
          transactionId: event.transactionId,
          seq: event.seq,
          pause: false,
          actionType: String(data.actionType),
          ...(typeof definitionId === 'string' ? { definitionId } : {}),
          ...(update ? { activityKey: String(update.activityKey ?? 'default') } : {}),
          ...(typeof operation === 'string' ? { operation } : {}),
        },
      ]
    })
    const summaries = cached?.actions ?? []
    for (const summary of added) summaries.push(summary)
    const last = history.at(-1)
    if (last)
      this.#history = {
        store,
        address: key,
        playerId,
        through: history.length,
        hash: last.eventHash,
        actions: summaries,
      }
    else this.#history = undefined
    // Keep plugin input owned by this call, including for a custom policy.
    return summaries.map(summary => ({ ...summary }))
  }
  /** Count each matching player transaction once; agent ticks, failed actions and management do not count.
   * Deriving from the committed prefix gives nodes/replays the same frequency without extra storage. */
  due(
    store: WorldStore,
    address: WorldAddress,
    playerId: string,
    afterSeq: number,
    beforeSeq: number,
    resume?: (id: string) => boolean,
  ): AutonomousRole[] {
    if (!this.roles.some(role => role.triggers.some(trigger => !('statusKey' in trigger)))) return []
    const events = store.readEventPrefix(address, beforeSeq)
    const records = this.#actions(store, address, playerId, events)
    const selected = this.mechanism.due({ actions: records, afterSeq })
    if (
      !Array.isArray(selected) ||
      new Set(selected).size !== selected.length ||
      selected.some(id => !this.roles.some(role => role.characterId === id))
    )
      throw new TypeError('自主机制选择了未声明角色')
    // An interrupted opportunity may resume once. Fresh nominations subsume it,
    // and both paths must still pass the same lifecycle and location gates.
    return this.roles.flatMap(role => {
      const id = role.characterId
      const due = selected.includes(id)
      if (!due && !resume?.(id)) return []
      if (
        currentCharacterLifecycle(events, id) !== 'active' ||
        !role.locationIds.includes(currentLocation(events, id) ?? '')
      )
        return []
      return [due ? role : { ...role, opportunities: 1 }]
    })
  }
  /** A role restriction applies independently of why the scheduler offered an opportunity. */
  rulebooks(base: RulebookResolver): RulebookRegistry {
    const forRole = (actor: string) => this.roles.find(r => r.characterId === actor)
    const allowed = (
      role: AutonomousRole,
      events: Parameters<RulebookResolver['resolve']>[0]['events'],
      actionType: string,
      parameters: WorldJsonObject,
    ) => {
      const locationId = currentLocation(events, role.characterId) ?? null
      return (
        autonomousActionAllowed(role, locationId, actionType, parameters) &&
        this.mechanism.permits({ characterId: role.characterId, locationId, actionType, parameters })
      )
    }
    const resolver: RulebookResolver = {
      affordances: context => {
        const role = forRole(context.characterId)
        if (!role) return base.affordances(context)
        const inRange = role.locationIds.includes(currentLocation(context.events, context.characterId) ?? '')
        return base.affordances(context).flatMap((action): ActionAffordance[] => {
          if (action.actionType === 'speak') return allowed(role, context.events, 'speak', {}) ? [action] : []
          if (!inRange) return []
          if (action.actionType === 'move') {
            const destinations = (action.destinations ?? []).filter(d =>
              allowed(role, context.events, 'move', { locationId: d.locationId }),
            )
            return destinations.length ? [{ ...action, destinations }] : []
          }
          if (action.actionType === 'interact') {
            const interactions = (action.interactions ?? []).filter(option =>
              allowed(role, context.events, 'interact', option),
            )
            return interactions.length ? [{ ...action, interactions }] : []
          }
          return []
        })
      },
      resolve: context => {
        const role = forRole(context.characterId),
          action = context.action
        if (!role) return base.resolve(context)
        if (
          !allowed(
            role,
            context.events,
            action.actionType,
            action.actionType === 'speak' ? {} : object(action.parameters),
          )
        )
          return { status: 'rejected', reason: '本次自主处理不允许此交互、目标或地点', events: [] }
        const result = base.resolve(context)
        if (result.status === 'accepted' && action.actionType !== 'speak') {
          const outside = result.events.some(
            event =>
              event.eventType === 'character.moved' &&
              object(event.data).characterId === role.characterId &&
              !role.locationIds.includes(String(object(event.data).toLocationId)),
          )
          const targetOutside =
            role.targetIds !== undefined &&
            Object.values(result.resolvedRoles ?? {}).some(
              target =>
                target.id !== role.characterId &&
                ['character', 'entity', 'relation'].includes(target.kind) &&
                !role.targetIds!.includes(target.id),
            )
          if (outside || targetOutside)
            return { status: 'rejected', reason: '本次自主交互的结果超出允许范围', events: [] }
        }
        return result
      },
    }
    const registry = new RulebookRegistry()
    registry.register('builtin:speak-move', 2, resolver)
    return registry
  }
}
